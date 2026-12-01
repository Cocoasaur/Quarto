/**
 * add-payment.js
 * Spark-compatible V2 flows (no deployed Functions required):
 *  - Record Payment (client transaction)
 *  - Generate Monthly Charges (client writes)
 */

(function () {
    const state = window.QuartoPaymentsV2 = window.QuartoPaymentsV2 || {};
    const TIME_ZONE = 'Asia/Manila';

    function normalizeText(value) {
        return String(value || '').trim();
    }

    function getRoomReceiptHelper() {
        return window.QuartoRoomReceiptTransition || null;
    }

    function escapeAddPaymentHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function normalizeEmail(value) {
        return String(value || '').trim().toLowerCase();
    }

    function toNumber(value, fallback = 0) {
        const parsed = Number(String(value ?? '').replace(/,/g, '').trim());
        return Number.isFinite(parsed) ? parsed : fallback;
    }

    function roundMoney(value) {
        return Number(Math.max(0, toNumber(value, 0)).toFixed(2));
    }

    function formatMoney(value) {
        return Number(value || 0).toLocaleString('en-PH', {
            style: 'currency',
            currency: 'PHP',
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
        });
    }

    function getDeleteFieldValue() {
        if (typeof firebase !== 'undefined' && firebase?.firestore?.FieldValue?.delete) {
            return firebase.firestore.FieldValue.delete();
        }
        return null;
    }

    function logRecentActivity(entry) {
        window.QuartoState?.pushAdminRecentActivity?.(entry);
    }

    function getCurrentMonthPeriod() {
        const now = new Date();
        const year = now.getFullYear();
        const month = String(now.getMonth() + 1).padStart(2, '0');
        return `${year}-${month}`;
    }

    function getCurrentYmdInTimezone(timeZone = TIME_ZONE) {
        const formatter = new Intl.DateTimeFormat('en-CA', {
            timeZone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
        });
        const parts = formatter.formatToParts(new Date());
        const year = parts.find((item) => item.type === 'year')?.value || '1970';
        const month = parts.find((item) => item.type === 'month')?.value || '01';
        const day = parts.find((item) => item.type === 'day')?.value || '01';
        return `${year}-${month}-${day}`;
    }

    function getTodayYmd() {
        return getCurrentYmdInTimezone();
    }

    function normalizeYmd(value) {
        if (!value) return '';

        if (typeof value === 'object' && typeof value.toDate === 'function') {
            const fromTimestamp = value.toDate();
            if (!Number.isNaN(fromTimestamp.getTime())) {
                return fromTimestamp.toISOString().split('T')[0];
            }
        }

        if (typeof value === 'object' && typeof value.seconds === 'number') {
            const fromSeconds = new Date(value.seconds * 1000);
            if (!Number.isNaN(fromSeconds.getTime())) {
                return fromSeconds.toISOString().split('T')[0];
            }
        }

        const raw = normalizeText(value);
        if (!raw) return '';

        const ymdMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (ymdMatch) return `${ymdMatch[1]}-${ymdMatch[2]}-${ymdMatch[3]}`;

        const parsed = new Date(raw);
        if (Number.isNaN(parsed.getTime())) return '';
        return parsed.toISOString().split('T')[0];
    }

    function compareYmd(a, b) {
        const left = normalizeYmd(a);
        const right = normalizeYmd(b);
        if (!left && !right) return 0;
        if (!left) return 1;
        if (!right) return -1;
        return left.localeCompare(right);
    }

    function normalizeBillingPeriod(value) {
        const raw = normalizeText(value);
        if (!raw) return '';

        const direct = raw.match(/^(\d{4})-(\d{2})$/);
        if (direct) return `${direct[1]}-${direct[2]}`;

        const ymd = normalizeYmd(raw);
        if (!ymd) return '';
        return ymd.slice(0, 7);
    }

    function computeDueDateFromPeriod(billingPeriod, dueDay) {
        const [yearStr, monthStr] = String(billingPeriod || '').split('-');
        const year = Number(yearStr);
        const month = Number(monthStr);
        if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) return '';

        const safeDay = Math.min(Math.max(1, Number(dueDay) || 1), 31);
        const monthEnd = new Date(Date.UTC(year, month, 0)).getUTCDate();
        const day = String(Math.min(monthEnd, safeDay)).padStart(2, '0');
        return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${day}`;
    }

    function toSafeDocPart(value) {
        return String(value || '')
            .trim()
            .replace(/[^\w-]/g, '_')
            .slice(0, 120);
    }

    function buildChargeId(tenantUid, chargeType, billingPeriod) {
        return `${toSafeDocPart(tenantUid)}_${toSafeDocPart(chargeType)}_${toSafeDocPart(billingPeriod)}`;
    }

    function normalizePaymentMethod(value) {
        const raw = normalizeText(value);
        const lower = raw.toLowerCase();
        if (lower === 'cash') return 'Cash';
        if (lower === 'gcash') return 'GCash';
        if (lower === 'bank') return 'Bank';
        return 'Other';
    }

    function isVoidStatus(status) {
        return String(status || '').trim().toLowerCase() === 'voided';
    }

    function deriveChargeStatus({ status, balance, amountDue, amountPaid, dueDate, todayYmd }) {
        const shared = window.QuartoPaymentStatus;
        if (shared?.deriveChargeStatus) {
            return shared.deriveChargeStatus({
                status,
                balance,
                amountDue,
                amountPaid,
                dueDate,
                todayYmd,
                timeZone: TIME_ZONE,
            });
        }

        if (isVoidStatus(status)) return 'Voided';

        const safeDue = normalizeYmd(dueDate);
        const safeToday = normalizeYmd(todayYmd) || getCurrentYmdInTimezone();
        const safeAmountDue = roundMoney(amountDue);
        const safeAmountPaid = roundMoney(amountPaid);
        const safeBalance = roundMoney(balance ?? (safeAmountDue - safeAmountPaid));

        if (safeBalance <= 0) return 'Paid';
        if (safeDue && safeDue < safeToday) return 'Overdue';
        if (safeAmountPaid > 0 && safeAmountPaid < safeAmountDue) return 'Partially Paid';
        return 'Pending';
    }

    function normalizeChargeType(value) {
        return normalizeText(value).toLowerCase().replace(/\s+/g, '_');
    }

    function isDepositCharge(charge) {
        return normalizeChargeType(charge?.chargeType) === 'deposit';
    }

    function isDownpaymentExempt(tenant) {
        const value = tenant?.downpaymentExempt;
        if (typeof value === 'boolean') return value;
        const lowered = normalizeText(value).toLowerCase();
        return lowered === 'true' || lowered === '1' || lowered === 'yes';
    }

    function deriveTenantBillingSnapshot(tenant, charges, todayYmd = '') {
        const shared = window.QuartoPaymentStatus;
        if (shared?.deriveTenantBillingSnapshot) {
            return shared.deriveTenantBillingSnapshot(
                tenant || {},
                Array.isArray(charges) ? charges : [],
                todayYmd,
                TIME_ZONE
            );
        }

        const list = Array.isArray(charges) ? charges : [];
        const safeToday = normalizeYmd(todayYmd) || getCurrentYmdInTimezone();
        const downpaymentRequired = !isDownpaymentExempt(tenant);

        const activeCharges = list
            .filter((charge) => !isVoidStatus(charge?.status))
            .map((charge) => {
                const amountDue = roundMoney(charge?.amountDue);
                const amountPaid = roundMoney(charge?.amountPaid);
                const balance = roundMoney(charge?.balance ?? (amountDue - amountPaid));
                const dueDate = normalizeYmd(charge?.dueDate);
                const runtimeStatus = deriveChargeStatus({
                    status: charge?.status,
                    amountDue,
                    amountPaid,
                    balance,
                    dueDate,
                    todayYmd: safeToday,
                });
                return { ...charge, amountDue, amountPaid, balance, dueDate, runtimeStatus };
            });

        const openCharges = activeCharges.filter((charge) => charge.balance > 0);
        const nearestOpenDueDate = [...openCharges]
            .filter((charge) => charge.dueDate)
            .sort((a, b) => compareYmd(a.dueDate, b.dueDate))[0]?.dueDate || '';

        const depositCharges = activeCharges.filter((charge) => isDepositCharge(charge));
        const openDepositCharges = depositCharges.filter((charge) => charge.balance > 0);

        let downpaymentState = 'Paid';
        if (!downpaymentRequired) {
            downpaymentState = 'Exempt';
        } else if (!depositCharges.length) {
            downpaymentState = 'Missing';
        } else if (!openDepositCharges.length) {
            downpaymentState = 'Paid';
        } else if (openDepositCharges.some((charge) => charge.runtimeStatus === 'Overdue')) {
            downpaymentState = 'Overdue';
        } else if (openDepositCharges.some((charge) => charge.runtimeStatus === 'Partially Paid' || charge.amountPaid > 0)) {
            downpaymentState = 'Partially Paid';
        } else {
            downpaymentState = 'Pending';
        }

        let paymentStatus = 'Paid';
        if (openCharges.some((charge) => charge.runtimeStatus === 'Overdue')) {
            paymentStatus = 'Overdue';
        } else if (openCharges.some((charge) => charge.runtimeStatus === 'Partially Paid')) {
            paymentStatus = 'Partially Paid';
        } else if (openCharges.length > 0) {
            paymentStatus = 'Pending';
        } else if (downpaymentRequired && downpaymentState !== 'Paid') {
            if (downpaymentState === 'Overdue') paymentStatus = 'Overdue';
            else if (downpaymentState === 'Partially Paid') paymentStatus = 'Partially Paid';
            else paymentStatus = 'Pending';
        }

        return {
            paymentStatus,
            status: paymentStatus,
            downpaymentState,
            downpaymentRequired,
            nextDueDate: nearestOpenDueDate,
            nearestOpenDueDate,
            openCount: openCharges.length,
            totalBalance: roundMoney(openCharges.reduce((sum, charge) => sum + charge.balance, 0)),
        };
    }

    function deriveTenantPaymentStatusFromCharges(charges, todayYmd = '', tenant = null) {
        const snapshot = deriveTenantBillingSnapshot(tenant, charges, todayYmd);
        return snapshot.paymentStatus || 'Pending';
    }

    function buildManagedTenantStatusPayload(tenantUid, billingSnapshot, actorUid, extra = {}) {
        const uid = normalizeText(tenantUid);
        const status = normalizeText(billingSnapshot?.paymentStatus || billingSnapshot?.status) || 'Pending';
        return {
            uid,
            status,
            paymentStatus: status,
            downpaymentState: normalizeText(billingSnapshot?.downpaymentState),
            nextDueDate: normalizeYmd(billingSnapshot?.nextDueDate || billingSnapshot?.nearestOpenDueDate),
            updatedAt: getServerTimestampValue(),
            updatedBy: normalizeText(actorUid),
            ...extra,
        };
    }

    function isTenantActiveForBilling(tenant) {
        const uid = normalizeText(tenant?.uid);
        if (!uid) return false;
        const status = normalizeText(tenant?.status || tenant?.paymentStatus).toLowerCase();
        return status !== 'past' && status !== 'inactive' && status !== 'deleted' && status !== 'rejected';
    }

    function composeTenantDisplayName(tenant = {}) {
        const fromParts = [tenant?.firstName, tenant?.lastName]
            .map((part) => normalizeText(part))
            .filter(Boolean)
            .join(' ');
        if (fromParts) return fromParts;
        return normalizeText(tenant?.fullName);
    }

    function getServerTimestampValue() {
        if (typeof firebase !== 'undefined' && firebase?.firestore?.FieldValue?.serverTimestamp) {
            return firebase.firestore.FieldValue.serverTimestamp();
        }
        return new Date().toISOString();
    }

    function notify(message, type = 'success') {
        if (typeof window.showNotification === 'function') {
            window.showNotification(message, type);
            return;
        }
        console.log(String(message || 'Action completed.'));
    }

    function getErrorMessage(error) {
        if (typeof window.getFriendlyErrorMessage === 'function') {
            return window.getFriendlyErrorMessage(error, 'An unexpected error occurred. Please try again.');
        }
        return 'An unexpected error occurred. Please try again.';
    }

    async function requireAdminActor() {
        if (!window.auth || !window.db) {
            throw new Error('Firebase is not initialized.');
        }

        const actorUid = normalizeText(window.auth.currentUser?.uid);
        if (!actorUid) {
            throw new Error('You must be signed in as admin.');
        }

        const adminSnap = await window.db.collection('admins').doc(actorUid).get();
        if (!adminSnap.exists) {
            throw new Error('Admin access required.');
        }

        return actorUid;
    }

    async function getPaymentDueDaySetting() {
        if (!window.db) return 1;

        try {
            const snap = await window.db.collection('settings').doc('payment').get();
            if (snap.exists) {
                const data = snap.data() || {};
                const dueDay = toNumber(data.dueDate ?? data.dueDay, 1);
                if (dueDay >= 1 && dueDay <= 31) return Math.floor(dueDay);
            }
        } catch (_) {
            // fallback below
        }

        try {
            const cached = JSON.parse(localStorage.getItem('quarto_payment_settings') || '{}');
            const dueDay = toNumber(cached?.dueDate ?? cached?.dueDay, 1);
            if (dueDay >= 1 && dueDay <= 31) return Math.floor(dueDay);
        } catch (_) {
            // ignore cache parse error
        }

        return 1;
    }

    async function resolveManagedTenantByUid(tenantUid) {
        const uid = normalizeText(tenantUid);
        if (!uid || !window.db) return null;

        const byUidSnap = await window.db.collection('managed_tenants').where('uid', '==', uid).limit(1).get();
        if (!byUidSnap.empty) {
            const doc = byUidSnap.docs[0];
            return { _docId: doc.id, ...(doc.data() || {}) };
        }

        const directSnap = await window.db.collection('managed_tenants').doc(uid).get();
        if (directSnap.exists) {
            return { _docId: directSnap.id, ...(directSnap.data() || {}) };
        }

        return null;
    }

    async function resolveTenantReceiptContext(tenantUid, fallback = {}, managedDocs = []) {
        const uid = normalizeText(tenantUid);
        if (!uid || !window.db?.collection) {
            return {
                tenantRef: null,
                managedRefs: [],
                transition: null,
                liveRoom: normalizeText(fallback?.room),
            };
        }

        const tenantRef = window.db.collection('tenants').doc(uid);
        let tenantData = {};
        let tenantExists = false;

        try {
            const tenantSnap = await tenantRef.get();
            tenantExists = tenantSnap.exists;
            tenantData = tenantSnap.exists ? (tenantSnap.data() || {}) : {};
        } catch (error) {
            console.warn('Failed to load tenant receipt context from tenants collection:', error);
        }

        let resolvedManagedDocs = Array.isArray(managedDocs) ? managedDocs.filter(Boolean) : [];
        let managedRefs = resolvedManagedDocs
            .map((doc) => {
                const docId = normalizeText(doc?._docId);
                return docId ? window.db.collection('managed_tenants').doc(docId) : null;
            })
            .filter(Boolean);

        if (!managedRefs.length) {
            try {
                const managedSnap = await window.db.collection('managed_tenants').where('uid', '==', uid).limit(5).get();
                resolvedManagedDocs = managedSnap.docs.map((doc) => ({ _docId: doc.id, ...(doc.data() || {}) }));
                managedRefs = managedSnap.docs.map((doc) => doc.ref);
            } catch (error) {
                console.warn('Failed to load managed tenant receipt context:', error);
            }
        }

        const managedData = resolvedManagedDocs[0] || {};
        const helper = getRoomReceiptHelper();
        const transition = typeof helper?.normalizeTransition === 'function'
            ? helper.normalizeTransition(tenantData?.roomReceiptTransition || managedData?.roomReceiptTransition)
            : (tenantData?.roomReceiptTransition || managedData?.roomReceiptTransition || null);
        const liveRoom = normalizeText(
            tenantData?.room
            || tenantData?.roomNumber
            || managedData?.room
            || managedData?.roomNumber
            || fallback?.room
        );

        return {
            tenantRef: tenantExists ? tenantRef : null,
            managedRefs,
            transition,
            liveRoom,
        };
    }

    function buildRoomSnapshotForPayment({ transition, liveRoom, paymentType, chargeTypes } = {}) {
        const helper = getRoomReceiptHelper();
        if (typeof helper?.buildPaymentRoomSnapshot === 'function') {
            return helper.buildPaymentRoomSnapshot({
                paymentType,
                chargeTypes,
                liveRoom,
                transition,
            });
        }

        return {
            room: normalizeText(liveRoom),
            roomReassignmentFrom: '',
            roomReassignmentNote: '',
            consumeTransition: false,
        };
    }

    function buildTransitionClearPayload(roomSnapshot) {
        if (!roomSnapshot?.consumeTransition) return null;
        const clearedTransitionValue = getDeleteFieldValue();
        return clearedTransitionValue === null
            ? { roomReceiptTransition: null }
            : { roomReceiptTransition: clearedTransitionValue };
    }

    async function setManagedTenantStatusByUid(tenantUid, statusOrSnapshot, actorUid, extraFields = {}) {
        const uid = normalizeText(tenantUid);
        if (!uid || !window.db) return;

        const snapshot = typeof statusOrSnapshot === 'string'
            ? { paymentStatus: statusOrSnapshot }
            : (statusOrSnapshot || {});
        const payload = buildManagedTenantStatusPayload(uid, snapshot, actorUid, extraFields);

        const snap = await window.db.collection('managed_tenants').where('uid', '==', uid).limit(5).get();
        if (snap.empty) {
            await window.db.collection('managed_tenants').doc(uid).set(payload, { merge: true });
            return;
        }

        await Promise.all(snap.docs.map((doc) => doc.ref.set(payload, { merge: true })));
    }

    async function recomputeTenantPaymentStatusByUid(tenantUid, actorUid, todayYmd = '') {
        if (!window.db) return 'Pending';
        const uid = normalizeText(tenantUid);
        if (!uid) return 'Pending';

        const safeToday = normalizeYmd(todayYmd) || getCurrentYmdInTimezone();
        const [chargeSnap, tenantProfile] = await Promise.all([
            window.db.collection('charges')
                .where('tenantUid', '==', uid)
                .orderBy('createdAt', 'desc')
                .limit(20)
                .get(),
            resolveManagedTenantByUid(uid),
        ]);

        const charges = chargeSnap.docs.map((doc) => ({ id: doc.id, ...(doc.data() || {}) }));
        const billingSnapshot = deriveTenantBillingSnapshot(tenantProfile, charges, safeToday);
        await setManagedTenantStatusByUid(uid, billingSnapshot, actorUid, {
            downpaymentExempt: Boolean(isDownpaymentExempt(tenantProfile)),
        });
        return billingSnapshot.paymentStatus || 'Pending';
    }

    async function generateMonthlyChargesClient(payload) {
        if (!window.db) {
            throw new Error('Firestore is not initialized.');
        }

        const actorUid = await requireAdminActor();
        const todayYmd = getCurrentYmdInTimezone();
        const billingPeriod = normalizeBillingPeriod(payload?.billingPeriod || todayYmd);
        if (!billingPeriod) {
            throw new Error('billingPeriod must be in YYYY-MM format.');
        }

        const dueDay = await getPaymentDueDaySetting();
        const dueDate = computeDueDateFromPeriod(billingPeriod, dueDay);
        if (!dueDate) {
            throw new Error('Could not compute due date for the billing period.');
        }

        const pageSize = window.QuartoDataStore?.DEFAULT_PAGE_SIZE || 20;
        const docIdField = firebase?.firestore?.FieldPath?.documentId
            ? firebase.firestore.FieldPath.documentId()
            : null;

        async function fetchAllDocsCapped(collectionName, maxDocs) {
            const docs = [];
            let cursor = null;
            let hasMore = true;

            while (hasMore && docs.length < maxDocs) {
                let query = window.db.collection(collectionName);
                if (docIdField) {
                    query = query.orderBy(docIdField, 'asc');
                }
                query = query.limit(pageSize + 1);
                if (cursor) {
                    query = query.startAfter(cursor);
                }

                const snap = await query.get();
                const batch = snap?.docs || [];
                hasMore = batch.length > pageSize;
                const visible = hasMore ? batch.slice(0, pageSize) : batch;
                if (visible.length === 0) break;

                visible.forEach((doc) => docs.push(doc));
                cursor = visible[visible.length - 1];
            }

            return { docs, capped: hasMore };
        }

        const [tenantsBatch, chargesBatch] = await Promise.all([
            fetchAllDocsCapped('managed_tenants', 2000),
            fetchAllDocsCapped('charges', 5000),
        ]);

        const warnings = [];
        if (tenantsBatch.capped) {
            warnings.push('Managed tenants read capped at 2000 docs to prevent unbounded reads. Narrow the dataset or adjust backend batching.');
        }
        if (chargesBatch.capped) {
            warnings.push('Charges read capped at 5000 docs to prevent unbounded reads. Narrow the dataset or adjust backend batching.');
        }

        const candidates = (tenantsBatch.docs || []).map((doc) => ({ _docId: doc.id, ...(doc.data() || {}) }));
        const activeTenants = candidates.filter((tenant) => isTenantActiveForBilling(tenant));
        const chargesByTenantUid = new Map();
        const existingChargeIds = new Set();

        (chargesBatch.docs || []).forEach((doc) => {
            const row = { id: doc.id, ...(doc.data() || {}) };
            const tenantUid = normalizeText(row.tenantUid);
            if (!tenantUid) return;

            if (!chargesByTenantUid.has(tenantUid)) {
                chargesByTenantUid.set(tenantUid, []);
            }
            chargesByTenantUid.get(tenantUid).push(row);
            existingChargeIds.add(String(row.id || doc.id));
        });

        let created = 0;
        let skipped = 0;
        let audited = 0;
        for (const tenant of activeTenants) {
            const tenantUid = normalizeText(tenant.uid);
            try {
                const amountDue = roundMoney(tenant.rent);
                if (!tenantUid || amountDue <= 0) {
                    skipped += 1;
                    continue;
                }

                const tenantCharges = chargesByTenantUid.get(tenantUid) || [];
                const billingSnapshot = deriveTenantBillingSnapshot(tenant, tenantCharges, todayYmd);
                const gateOpen = isDownpaymentExempt(tenant) || billingSnapshot.downpaymentState === 'Paid' || billingSnapshot.downpaymentState === 'Exempt';
                if (!gateOpen) {
                    skipped += 1;
                    warnings.push(`${composeTenantDisplayName(tenant) || tenantUid}: skipped monthly charge (downpayment ${billingSnapshot.downpaymentState || 'Missing'}).`);
                    await setManagedTenantStatusByUid(tenantUid, billingSnapshot, actorUid, {
                        downpaymentExempt: Boolean(isDownpaymentExempt(tenant)),
                    });
                    continue;
                }

                const chargeType = 'monthly_rent';
                const chargeId = buildChargeId(tenantUid, chargeType, billingPeriod);
                if (existingChargeIds.has(chargeId)) {
                    skipped += 1;
                    continue;
                }

                const chargeRef = window.db.collection('charges').doc(chargeId);

                const chargePayload = {
                    id: chargeId,
                    tenantUid,
                    tenantId: normalizeText(tenant.id, 80),
                    tenantEmail: normalizeEmail(tenant.email),
                    tenantName: composeTenantDisplayName(tenant),
                    room: normalizeText(tenant.room),
                    chargeType,
                    billingPeriod,
                    dueDate,
                    amountDue,
                    amountPaid: 0,
                    balance: amountDue,
                    status: deriveChargeStatus({
                        balance: amountDue,
                        amountDue,
                        amountPaid: 0,
                        dueDate,
                        todayYmd,
                    }),
                    source: 'system_generated',
                    createdAt: getServerTimestampValue(),
                    updatedAt: getServerTimestampValue(),
                    createdBy: actorUid,
                    updatedBy: actorUid,
                    voidedAt: null,
                    voidedBy: '',
                    voidReason: '',
                };

                await chargeRef.set(chargePayload, { merge: false });

                const auditRef = window.db.collection('payment_audit').doc();
                await auditRef.set({
                    id: auditRef.id,
                    action: 'CREATE_CHARGE',
                    entityType: 'charge',
                    entityId: chargeId,
                    tenantUid,
                    actorUid,
                    reason: 'generateMonthlyChargesV2_client',
                    before: null,
                    after: {
                        id: chargeId,
                        tenantUid,
                        chargeType,
                        billingPeriod,
                        dueDate,
                        amountDue,
                        amountPaid: 0,
                        balance: amountDue,
                        status: chargePayload.status,
                    },
                    createdAt: getServerTimestampValue(),
                });

                created += 1;
                audited += 1;
                existingChargeIds.add(chargeId);
                tenantCharges.push(chargePayload);
                chargesByTenantUid.set(tenantUid, tenantCharges);

                const nextSnapshot = deriveTenantBillingSnapshot(tenant, tenantCharges, todayYmd);
                await setManagedTenantStatusByUid(tenantUid, nextSnapshot, actorUid, {
                    downpaymentExempt: Boolean(isDownpaymentExempt(tenant)),
                });
            } catch (error) {
                skipped += 1;
                const tenantKey = tenantUid || normalizeText(tenant?._docId || tenant?.id) || 'unknown';
                warnings.push(`Tenant ${tenantKey}: ${getErrorMessage(error)}`);
            }
        }

        return {
            ok: true,
            billingPeriod,
            dueDate,
            created,
            skipped,
            audited,
            warnings: warnings.slice(0, 30),
        };
    }

    function sortOpenChargesForAllocation(charges, depositFirst = false) {
        return [...(charges || [])].sort((a, b) => {
            if (depositFirst) {
                const aPriority = isDepositCharge(a) ? 0 : 1;
                const bPriority = isDepositCharge(b) ? 0 : 1;
                if (aPriority !== bPriority) return aPriority - bPriority;
            }

            const byDate = compareYmd(a.dueDate, b.dueDate);
            if (byDate !== 0) return byDate;
            return String(a.id || '').localeCompare(String(b.id || ''));
        });
    }

    async function createInitialChargeClient(payload) {
        if (!window.db) {
            throw new Error('Firestore is not initialized.');
        }

        const actorUid = await requireAdminActor();
        const tenantUid = normalizeText(payload?.tenantUid);
        if (!tenantUid) throw new Error('tenantUid is required.');

        const todayYmd = getCurrentYmdInTimezone();
        const dueDate = normalizeYmd(payload?.dueDate) || todayYmd;
        const downpaymentExempt = Boolean(payload?.downpaymentExempt);
        const markAsPaidNow = Boolean(payload?.markAsPaidNow) && !downpaymentExempt;

        const depositAmountRaw = toNumber(payload?.depositAmount, NaN);
        const depositAmount = roundMoney(Number.isFinite(depositAmountRaw) ? depositAmountRaw : 0);
        if (!downpaymentExempt && depositAmount <= 0) {
            throw new Error('Deposit amount must be greater than zero when tenant is not exempt.');
        }

        const initialPaymentRaw = toNumber(payload?.initialPaymentAmount, NaN);
        const initialPaymentAmount = roundMoney(
            Number.isFinite(initialPaymentRaw) && initialPaymentRaw > 0
                ? initialPaymentRaw
                : (markAsPaidNow ? depositAmount : 0)
        );
        if (markAsPaidNow && initialPaymentAmount <= 0) {
            throw new Error('Initial payment amount must be greater than zero.');
        }

        const paidOn = normalizeYmd(payload?.paidOn) || todayYmd;
        const method = normalizePaymentMethod(payload?.method);
        const referenceNumber = normalizeText(payload?.referenceNumber).slice(0, 120);
        const notes = normalizeText(payload?.notes).slice(0, 500);

        const tenantProfile = await resolveManagedTenantByUid(tenantUid);
        const tenantName = composeTenantDisplayName(tenantProfile || {});
        const tenantEmail = normalizeEmail(tenantProfile?.email || payload?.tenantEmail || '');
        const tenantId = tenantProfile?.id ?? payload?.tenantId ?? '';

        const managedRefSnap = await window.db.collection('managed_tenants').where('uid', '==', tenantUid).limit(5).get();
        const managedDocs = managedRefSnap.docs.map((doc) => ({ _docId: doc.id, ...(doc.data() || {}) }));
        const managedDocIds = managedDocs.map((doc) => String(doc._docId));
        const receiptContext = await resolveTenantReceiptContext(tenantUid, { room: payload?.room }, managedDocs);
        const room = normalizeText(receiptContext.liveRoom || tenantProfile?.room || payload?.room);
        const profileForStatus = { ...(tenantProfile || {}), ...(managedDocs[0] || {}), downpaymentExempt, room };

        const tenantChargesSnap = await window.db.collection('charges')
            .where('tenantUid', '==', tenantUid)
            .orderBy('createdAt', 'desc')
            .limit(20)
            .get();
        const depositChargeId = buildChargeId(tenantUid, 'deposit', 'onboarding');
        const tenantChargeRows = tenantChargesSnap.docs.map((doc) => ({ id: doc.id, ...(doc.data() || {}) }));
        const tenantChargeIds = tenantChargeRows.map((doc) => String(doc.id));
        if (!tenantChargeIds.includes(depositChargeId)) {
            tenantChargeIds.push(depositChargeId);
        }

        const existingOnboardingDeposit = tenantChargeRows.find((charge) =>
            String(charge.id || '').trim() === depositChargeId
            || (normalizeChargeType(charge?.chargeType) === 'deposit'
                && normalizeText(charge?.billingPeriod).toLowerCase() === 'onboarding')
        );

        if (!downpaymentExempt && existingOnboardingDeposit) {
            const alreadyPaid = roundMoney(existingOnboardingDeposit.amountPaid);
            if (depositAmount + 0.0001 < alreadyPaid) {
                throw new Error(
                    `Deposit amount (${formatMoney(depositAmount)}) cannot be lower than already paid amount (${formatMoney(alreadyPaid)}).`
                );
            }
        }

        let resultPayload = null;

        await window.db.runTransaction(async (tx) => {
            const charges = [];
            const nextById = new Map();

            for (const chargeId of tenantChargeIds) {
                const chargeRef = window.db.collection('charges').doc(chargeId);
                const chargeSnap = await tx.get(chargeRef);
                if (!chargeSnap.exists) continue;

                const row = { id: chargeSnap.id, ...(chargeSnap.data() || {}) };
                charges.push(row);
                nextById.set(row.id, row);
            }

            let depositChargeBefore = null;
            if (!downpaymentExempt) {
                const depositRef = window.db.collection('charges').doc(depositChargeId);
                const existingDeposit = nextById.get(depositChargeId);
                if (existingDeposit) {
                    depositChargeBefore = { ...existingDeposit };
                }

                const amountPaid = roundMoney(existingDeposit?.amountPaid);
                if (depositAmount + 0.0001 < amountPaid) {
                    throw new Error(
                        `Deposit amount (${formatMoney(depositAmount)}) cannot be lower than already paid amount (${formatMoney(amountPaid)}).`
                    );
                }
                const balance = roundMoney(Math.max(0, depositAmount - amountPaid));
                const nextStatus = deriveChargeStatus({
                    status: existingDeposit?.status,
                    amountDue: depositAmount,
                    amountPaid,
                    balance,
                    dueDate,
                    todayYmd,
                });

                const depositPayload = {
                    id: depositChargeId,
                    tenantUid,
                    tenantId,
                    tenantEmail,
                    tenantName,
                    room,
                    chargeType: 'deposit',
                    billingPeriod: 'onboarding',
                    dueDate,
                    amountDue: depositAmount,
                    amountPaid,
                    balance,
                    status: nextStatus,
                    source: 'admin_created',
                    updatedAt: getServerTimestampValue(),
                    updatedBy: actorUid,
                    voidedAt: null,
                    voidedBy: '',
                    voidReason: '',
                };

                if (!existingDeposit) {
                    depositPayload.createdAt = getServerTimestampValue();
                    depositPayload.createdBy = actorUid;
                }

                tx.set(depositRef, depositPayload, { merge: true });
                nextById.set(depositChargeId, { ...(existingDeposit || {}), ...depositPayload });

                const chargeAuditRef = window.db.collection('payment_audit').doc();
                tx.set(chargeAuditRef, {
                    id: chargeAuditRef.id,
                    action: 'CREATE_CHARGE',
                    entityType: 'charge',
                    entityId: depositChargeId,
                    tenantUid,
                    actorUid,
                    reason: 'createInitialCharge_client',
                    before: depositChargeBefore,
                    after: {
                        id: depositChargeId,
                        tenantUid,
                        chargeType: 'deposit',
                        billingPeriod: 'onboarding',
                        dueDate,
                        amountDue: depositAmount,
                        amountPaid,
                        balance,
                        status: nextStatus,
                    },
                    createdAt: getServerTimestampValue(),
                });
            } else {
                const depositsToVoid = [...nextById.values()].filter((charge) => {
                    const isOnboardingDeposit = normalizeChargeType(charge?.chargeType) === 'deposit'
                        && normalizeText(charge?.billingPeriod).toLowerCase() === 'onboarding';
                    if (!isOnboardingDeposit || isVoidStatus(charge?.status)) return false;
                    const balance = roundMoney(charge?.balance ?? (roundMoney(charge?.amountDue) - roundMoney(charge?.amountPaid)));
                    return balance > 0;
                });

                for (const existingDeposit of depositsToVoid) {
                    const entityId = normalizeText(existingDeposit?.id || depositChargeId);
                    const depositRef = window.db.collection('charges').doc(entityId);
                    const voidReason = 'Downpayment exempted during initial setup';
                    const existingBalance = roundMoney(existingDeposit?.balance ?? (roundMoney(existingDeposit?.amountDue) - roundMoney(existingDeposit?.amountPaid)));
                    tx.set(depositRef, {
                        status: 'Voided',
                        updatedAt: getServerTimestampValue(),
                        updatedBy: actorUid,
                        voidedAt: getServerTimestampValue(),
                        voidedBy: actorUid,
                        voidReason,
                    }, { merge: true });

                    nextById.set(entityId, {
                        ...existingDeposit,
                        status: 'Voided',
                        voidReason,
                    });

                    const voidAuditRef = window.db.collection('payment_audit').doc();
                    tx.set(voidAuditRef, {
                        id: voidAuditRef.id,
                        action: 'VOID_CHARGE',
                        entityType: 'charge',
                        entityId,
                        tenantUid,
                        actorUid,
                        reason: voidReason,
                        before: {
                            id: existingDeposit.id,
                            tenantUid: existingDeposit.tenantUid,
                            chargeType: existingDeposit.chargeType,
                            billingPeriod: existingDeposit.billingPeriod,
                            amountDue: roundMoney(existingDeposit.amountDue),
                            amountPaid: roundMoney(existingDeposit.amountPaid),
                            balance: existingBalance,
                            status: existingDeposit.status || 'Pending',
                        },
                        after: {
                            id: entityId,
                            tenantUid: existingDeposit.tenantUid,
                            chargeType: existingDeposit.chargeType,
                            billingPeriod: existingDeposit.billingPeriod,
                            amountDue: roundMoney(existingDeposit.amountDue),
                            amountPaid: roundMoney(existingDeposit.amountPaid),
                            balance: existingBalance,
                            status: 'Voided',
                            voidReason,
                        },
                        createdAt: getServerTimestampValue(),
                    });
                }
            }

            let postedPayment = null;
            let transitionClearPayload = null;
            if (markAsPaidNow) {
                let remaining = initialPaymentAmount;
                const openCharges = sortOpenChargesForAllocation(
                    [...nextById.values()]
                        .filter((charge) => !isVoidStatus(charge?.status))
                        .map((charge) => {
                            const amountDue = roundMoney(charge?.amountDue);
                            const amountPaid = roundMoney(charge?.amountPaid);
                            const balance = roundMoney(charge?.balance ?? (amountDue - amountPaid));
                            return { ...charge, amountDue, amountPaid, balance };
                        })
                        .filter((charge) => charge.balance > 0),
                    true
                );

                const allocations = [];
                openCharges.forEach((charge) => {
                    if (remaining <= 0) return;

                    const appliedAmount = roundMoney(Math.min(charge.balance, remaining));
                    if (appliedAmount <= 0) return;

                    remaining = roundMoney(remaining - appliedAmount);
                    const nextAmountPaid = roundMoney(charge.amountPaid + appliedAmount);
                    const nextBalance = roundMoney(Math.max(0, charge.amountDue - nextAmountPaid));
                    const nextStatus = deriveChargeStatus({
                        status: charge.status,
                        amountDue: charge.amountDue,
                        amountPaid: nextAmountPaid,
                        balance: nextBalance,
                        dueDate: charge.dueDate,
                        todayYmd,
                    });

                    const chargeRef = window.db.collection('charges').doc(String(charge.id));
                    tx.set(chargeRef, {
                        amountPaid: nextAmountPaid,
                        balance: nextBalance,
                        status: nextStatus,
                        updatedAt: getServerTimestampValue(),
                        updatedBy: actorUid,
                    }, { merge: true });

                    allocations.push({ chargeId: charge.id, appliedAmount });
                    nextById.set(charge.id, {
                        ...charge,
                        amountPaid: nextAmountPaid,
                        balance: nextBalance,
                        status: nextStatus,
                    });
                });

                if (allocations.length === 0) {
                    throw new Error('No open balances available for initial payment allocation.');
                }

                const allocatedAmount = roundMoney(initialPaymentAmount - remaining);
                const paymentRef = window.db.collection('payments').doc();
                const roomSnapshot = buildRoomSnapshotForPayment({
                    paymentType: 'Deposit',
                    liveRoom: room,
                    transition: receiptContext.transition,
                });
                transitionClearPayload = buildTransitionClearPayload(roomSnapshot);
                const paymentPayload = {
                    id: paymentRef.id,
                    tenantUid,
                    tenantId,
                    tenantEmail,
                    tenantName,
                    room: normalizeText(roomSnapshot.room || room),
                    roomReassignmentFrom: normalizeText(roomSnapshot.roomReassignmentFrom),
                    roomReassignmentNote: normalizeText(roomSnapshot.roomReassignmentNote),
                    totalAmount: initialPaymentAmount,
                    allocatedAmount,
                    unappliedAmount: roundMoney(Math.max(0, remaining)),
                    method,
                    referenceNumber,
                    paidOn,
                    status: 'Posted',
                    allocations,
                    notes,
                    createdAt: getServerTimestampValue(),
                    updatedAt: getServerTimestampValue(),
                    createdBy: actorUid,
                    updatedBy: actorUid,
                    voidedAt: null,
                    voidedBy: '',
                    voidReason: '',
                };
                tx.set(paymentRef, paymentPayload, { merge: false });

                const paymentAuditRef = window.db.collection('payment_audit').doc();
                tx.set(paymentAuditRef, {
                    id: paymentAuditRef.id,
                    action: 'POST_PAYMENT',
                    entityType: 'payment',
                    entityId: paymentRef.id,
                    tenantUid,
                    actorUid,
                    reason: 'initialDownpaymentSetup_client',
                    before: null,
                    after: {
                        id: paymentRef.id,
                        tenantUid,
                        totalAmount: paymentPayload.totalAmount,
                        allocatedAmount,
                        unappliedAmount: paymentPayload.unappliedAmount,
                        status: 'Posted',
                        paidOn,
                        allocations,
                    },
                    createdAt: getServerTimestampValue(),
                });

                postedPayment = {
                    paymentId: paymentRef.id,
                    allocatedAmount,
                    unappliedAmount: paymentPayload.unappliedAmount,
                };
            }

            const finalCharges = [...nextById.values()];
            const billingSnapshot = deriveTenantBillingSnapshot(profileForStatus, finalCharges, todayYmd);
            const statusPayload = buildManagedTenantStatusPayload(tenantUid, billingSnapshot, actorUid, {
                downpaymentExempt,
                downpaymentExemptUpdatedAt: getServerTimestampValue(),
                downpaymentExemptUpdatedBy: actorUid,
            });
            const tenantProfileRef = window.db.collection('tenants').doc(tenantUid);
            tx.set(tenantProfileRef, {
                uid: tenantUid,
                downpaymentExempt,
                updatedAt: getServerTimestampValue(),
                updatedBy: actorUid,
                ...(postedPayment?.paymentId && transitionClearPayload ? transitionClearPayload : {}),
            }, { merge: true });

            if (managedDocIds.length === 0) {
                tx.set(
                    window.db.collection('managed_tenants').doc(tenantUid),
                    postedPayment?.paymentId && transitionClearPayload ? { ...statusPayload, ...transitionClearPayload } : statusPayload,
                    { merge: true }
                );
            } else {
                managedDocIds.forEach((docId) => {
                    const ref = window.db.collection('managed_tenants').doc(String(docId));
                    tx.set(
                        ref,
                        postedPayment?.paymentId && transitionClearPayload ? { ...statusPayload, ...transitionClearPayload } : statusPayload,
                        { merge: true }
                    );
                });
            }

            resultPayload = {
                tenantUid,
                downpaymentExempt,
                downpaymentState: billingSnapshot.downpaymentState || '',
                tenantStatus: billingSnapshot.paymentStatus || 'Pending',
                depositChargeId: downpaymentExempt ? '' : depositChargeId,
                paymentId: postedPayment?.paymentId || '',
                allocatedAmount: postedPayment?.allocatedAmount || 0,
                unappliedAmount: postedPayment?.unappliedAmount || 0,
            };
        });

        return {
            ok: true,
            ...resultPayload,
        };
    }

    async function recordPaymentClient(payload) {
        if (!window.db) {
            throw new Error('Firestore is not initialized.');
        }

        const actorUid = await requireAdminActor();
        const tenantUid = normalizeText(payload?.tenantUid);
        if (!tenantUid) throw new Error('tenantUid is required.');

        const totalAmountRaw = toNumber(payload?.totalAmount, NaN);
        if (!Number.isFinite(totalAmountRaw) || totalAmountRaw <= 0) {
            throw new Error('totalAmount must be greater than 0.');
        }

        const totalAmount = roundMoney(totalAmountRaw);
        const method = normalizePaymentMethod(payload?.method);
        const referenceNumber = normalizeText(payload?.referenceNumber).slice(0, 120);
        const notes = normalizeText(payload?.notes).slice(0, 500);
        const todayYmd = getCurrentYmdInTimezone();
        const paidOn = normalizeYmd(payload?.paidOn) || todayYmd;

        const tenantProfile = await resolveManagedTenantByUid(tenantUid);
        const tenantName = composeTenantDisplayName(tenantProfile || {});
        const tenantEmail = normalizeEmail(tenantProfile?.email || payload?.tenantEmail || '');
        const tenantId = tenantProfile?.id ?? payload?.tenantId ?? '';

        const chargeRefSnap = await window.db.collection('charges')
            .where('tenantUid', '==', tenantUid)
            .orderBy('createdAt', 'desc')
            .limit(20)
            .get();
        if (chargeRefSnap.empty) {
            throw new Error('No charges found for this tenant.');
        }
        const chargeIds = chargeRefSnap.docs.map((doc) => String(doc.id));

        const managedRefSnap = await window.db.collection('managed_tenants').where('uid', '==', tenantUid).limit(5).get();
        const managedDocs = managedRefSnap.docs.map((doc) => ({ _docId: doc.id, ...(doc.data() || {}) }));
        const managedDocIds = managedDocs.map((doc) => String(doc._docId));
        const receiptContext = await resolveTenantReceiptContext(tenantUid, { room: payload?.room }, managedDocs);
        const room = normalizeText(receiptContext.liveRoom || tenantProfile?.room || payload?.room);
        const statusTenantProfile = { ...(managedDocs[0] || {}), ...(tenantProfile || {}), room };

        let resultPayload = null;

        await window.db.runTransaction(async (tx) => {
            const chargeDocs = [];
            for (const chargeId of chargeIds) {
                const chargeRef = window.db.collection('charges').doc(String(chargeId));
                const snap = await tx.get(chargeRef);
                if (!snap.exists) continue;
                chargeDocs.push({ id: snap.id, ...(snap.data() || {}) });
            }

            if (chargeDocs.length === 0) {
                throw new Error('No charges found for this tenant.');
            }

            const charges = chargeDocs;
            const openCharges = charges
                .filter((charge) => !isVoidStatus(charge.status))
                .map((charge) => {
                    const amountDue = roundMoney(charge.amountDue);
                    const amountPaid = roundMoney(charge.amountPaid);
                    const balance = roundMoney(charge.balance ?? (amountDue - amountPaid));
                    return { ...charge, amountDue, amountPaid, balance };
                })
                .filter((charge) => charge.balance > 0)
                .sort((a, b) => {
                    const byDate = compareYmd(a.dueDate, b.dueDate);
                    if (byDate !== 0) return byDate;
                    return String(a.id || '').localeCompare(String(b.id || ''));
                });

            if (openCharges.length === 0) {
                throw new Error('There are no open balances for this tenant.');
            }

            let remaining = totalAmount;
            const allocations = [];
            const nextById = new Map(charges.map((charge) => [charge.id, { ...charge }]));

            openCharges.forEach((charge) => {
                if (remaining <= 0) return;

                const appliedAmount = roundMoney(Math.min(charge.balance, remaining));
                if (appliedAmount <= 0) return;

                remaining = roundMoney(remaining - appliedAmount);
                const nextAmountPaid = roundMoney(charge.amountPaid + appliedAmount);
                const nextBalance = roundMoney(Math.max(0, charge.amountDue - nextAmountPaid));
                const nextStatus = deriveChargeStatus({
                    amountDue: charge.amountDue,
                    amountPaid: nextAmountPaid,
                    balance: nextBalance,
                    dueDate: charge.dueDate,
                    todayYmd,
                });

                const chargeRef = window.db.collection('charges').doc(String(charge.id));
                tx.set(chargeRef, {
                    amountPaid: nextAmountPaid,
                    balance: nextBalance,
                    status: nextStatus,
                    updatedAt: getServerTimestampValue(),
                    updatedBy: actorUid,
                }, { merge: true });

                allocations.push({ chargeId: charge.id, appliedAmount });
                nextById.set(charge.id, {
                    ...charge,
                    amountPaid: nextAmountPaid,
                    balance: nextBalance,
                    status: nextStatus,
                });
            });

            if (allocations.length === 0) {
                throw new Error('Could not allocate payment to open charges.');
            }

            const paymentRef = window.db.collection('payments').doc();
            const allocatedAmount = roundMoney(totalAmount - remaining);
            const allocationChargeTypes = allocations
                .map((allocation) => normalizeChargeType(nextById.get(allocation.chargeId)?.chargeType))
                .filter(Boolean);
            const roomSnapshot = buildRoomSnapshotForPayment({
                chargeTypes: allocationChargeTypes,
                liveRoom: room,
                transition: receiptContext.transition,
            });
            const transitionClearPayload = buildTransitionClearPayload(roomSnapshot);
            const paymentPayload = {
                id: paymentRef.id,
                tenantUid,
                tenantId,
                tenantEmail,
                tenantName,
                room: normalizeText(roomSnapshot.room || room),
                roomReassignmentFrom: normalizeText(roomSnapshot.roomReassignmentFrom),
                roomReassignmentNote: normalizeText(roomSnapshot.roomReassignmentNote),
                totalAmount,
                allocatedAmount,
                unappliedAmount: roundMoney(Math.max(0, remaining)),
                method,
                referenceNumber,
                paidOn,
                status: 'Posted',
                allocations,
                notes,
                createdAt: getServerTimestampValue(),
                updatedAt: getServerTimestampValue(),
                createdBy: actorUid,
                updatedBy: actorUid,
                voidedAt: null,
                voidedBy: '',
                voidReason: '',
            };
            tx.set(paymentRef, paymentPayload, { merge: false });
            if (transitionClearPayload && receiptContext?.tenantRef) {
                tx.set(receiptContext.tenantRef, transitionClearPayload, { merge: true });
            }

            const auditRef = window.db.collection('payment_audit').doc();
            tx.set(auditRef, {
                id: auditRef.id,
                action: 'POST_PAYMENT',
                entityType: 'payment',
                entityId: paymentRef.id,
                tenantUid,
                actorUid,
                reason: 'recordPaymentV2_client',
                before: null,
                after: {
                    id: paymentRef.id,
                    tenantUid,
                    totalAmount: paymentPayload.totalAmount,
                    allocatedAmount,
                    unappliedAmount: paymentPayload.unappliedAmount,
                    status: 'Posted',
                    paidOn,
                    allocations,
                },
                createdAt: getServerTimestampValue(),
            });

            const billingSnapshot = deriveTenantBillingSnapshot(statusTenantProfile, [...nextById.values()], todayYmd);
            const tenantStatus = billingSnapshot.paymentStatus || 'Pending';
            const statusPayload = buildManagedTenantStatusPayload(tenantUid, billingSnapshot, actorUid, {
                downpaymentExempt: Boolean(isDownpaymentExempt(statusTenantProfile)),
            });

            if (managedDocIds.length === 0) {
                tx.set(
                    window.db.collection('managed_tenants').doc(tenantUid),
                    transitionClearPayload ? { ...statusPayload, ...transitionClearPayload } : statusPayload,
                    { merge: true }
                );
            } else {
                managedDocIds.forEach((docId) => {
                    const ref = window.db.collection('managed_tenants').doc(String(docId));
                    tx.set(
                        ref,
                        transitionClearPayload ? { ...statusPayload, ...transitionClearPayload } : statusPayload,
                        { merge: true }
                    );
                });
            }

            resultPayload = {
                paymentId: paymentRef.id,
                tenantUid,
                totalAmount: paymentPayload.totalAmount,
                allocatedAmount,
                unappliedAmount: paymentPayload.unappliedAmount,
                allocations,
                tenantStatus,
                downpaymentState: billingSnapshot.downpaymentState || '',
            };
        });

        return {
            ok: true,
            ...resultPayload,
        };
    }

    async function callRecordPayment(payload) {
        return recordPaymentClient(payload);
    }

    async function callGenerateMonthlyCharges(payload) {
        return generateMonthlyChargesClient(payload);
    }

    async function callCreateInitialCharge(payload) {
        return createInitialChargeClient(payload);
    }

    state.recordPaymentSpark = recordPaymentClient;
    state.generateMonthlyChargesSpark = generateMonthlyChargesClient;
    state.createInitialChargeSpark = createInitialChargeClient;

    async function loadTenantOptions() {
        const fromFirestore = [];

        if (window.db) {
            try {
                const ds = window.QuartoDataStore;
                if (ds?.fetchWithTTL) {
                    const rows = await ds.fetchWithTTL('managed_tenants');
                    (rows || []).forEach((data) => {
                        data = data || {};
                        const uid = normalizeText(data.uid);
                        if (!uid) return;

                        const firstName = normalizeText(data.firstName);
                        const lastName = normalizeText(data.lastName);
                        const fullName = [firstName, lastName].filter(Boolean).join(' ') || normalizeText(data.fullName);
                        const rent = toNumber(data.rent, 0);

                        fromFirestore.push({
                            _docId: data.id || '',
                            uid,
                            id: data.id ?? '',
                            email: normalizeEmail(data.email),
                            room: normalizeText(data.room),
                            name: fullName || uid,
                            rent,
                            status: normalizeText(data.status || data.paymentStatus || 'Pending'),
                            downpaymentExempt: Boolean(isDownpaymentExempt(data)),
                        });
                    });
                } else {
                    const snap = await window.db.collection('managed_tenants').where('isDeleted', '==', false).orderBy('updatedAt', 'desc').limit(20).get();
                    snap.docs.forEach((doc) => {
                        const data = doc.data() || {};
                    const uid = normalizeText(data.uid);
                    if (!uid) return;

                    const firstName = normalizeText(data.firstName);
                    const lastName = normalizeText(data.lastName);
                    const fullName = [firstName, lastName].filter(Boolean).join(' ') || normalizeText(data.fullName);
                    const rent = toNumber(data.rent, 0);

                    fromFirestore.push({
                        _docId: doc.id,
                        uid,
                        id: data.id ?? '',
                        email: normalizeEmail(data.email),
                        room: normalizeText(data.room),
                        name: fullName || uid,
                        rent,
                        status: normalizeText(data.status || data.paymentStatus || 'Pending'),
                        downpaymentExempt: Boolean(isDownpaymentExempt(data)),
                    });
                });
                }
            } catch (error) {
                console.warn('Could not load managed tenants for payment modal:', error);
            }
        }

        if (fromFirestore.length > 0) {
            return fromFirestore.sort((a, b) => a.name.localeCompare(b.name));
        }

        const fallback = JSON.parse(localStorage.getItem('quarto_tenants') || '[]');
        return (Array.isArray(fallback) ? fallback : [])
            .map((tenant) => {
                const uid = normalizeText(tenant.uid);
                if (!uid) return null;
                const firstName = normalizeText(tenant.firstName);
                const lastName = normalizeText(tenant.lastName);
                const fullName = [firstName, lastName].filter(Boolean).join(' ') || normalizeText(tenant.fullName);
                return {
                    uid,
                    id: tenant.id ?? '',
                    email: normalizeEmail(tenant.email),
                    room: normalizeText(tenant.room),
                    name: fullName || uid,
                    rent: toNumber(tenant.rent, 0),
                    status: normalizeText(tenant.status || tenant.paymentStatus || 'Pending'),
                    downpaymentExempt: Boolean(isDownpaymentExempt(tenant)),
                };
            })
            .filter(Boolean)
            .sort((a, b) => a.name.localeCompare(b.name));
    }

    async function loadChargesByTenantUid() {
        const grouped = new Map();
        if (!window.db) return grouped;

        try {
            const snap = await window.db.collection('charges').orderBy('createdAt', 'desc').limit(20).get();
            snap.docs.forEach((doc) => {
                const row = { id: doc.id, ...(doc.data() || {}) };
                const tenantUid = normalizeText(row.tenantUid);
                if (!tenantUid) return;
                if (!grouped.has(tenantUid)) grouped.set(tenantUid, []);
                grouped.get(tenantUid).push(row);
            });
        } catch (error) {
            console.warn('Could not load charges for setup modal:', error);
        }

        return grouped;
    }

    function hasDownpaymentSetup(charges) {
        return (Array.isArray(charges) ? charges : []).some((charge) => !isVoidStatus(charge?.status) && isDepositCharge(charge));
    }

    async function openInitialChargeModal(options = {}) {
        const guidedBackfillOnly = Boolean(options?.guidedBackfillOnly);
        const [tenantOptions, chargesByTenantUid] = await Promise.all([
            loadTenantOptions(),
            loadChargesByTenantUid(),
        ]);

        const activeTenants = tenantOptions.filter((tenant) => isTenantActiveForBilling(tenant));
        const selectableTenants = guidedBackfillOnly
            ? activeTenants.filter((tenant) => !tenant.downpaymentExempt && !hasDownpaymentSetup(chargesByTenantUid.get(tenant.uid)))
            : activeTenants;

        if (!selectableTenants.length) {
            notify(
                guidedBackfillOnly
                    ? 'No tenants need downpayment setup backfill.'
                    : 'No active tenant records found.',
                guidedBackfillOnly ? 'success' : 'error'
            );
            return;
        }

        const modal = new Modal({
            title: guidedBackfillOnly ? 'Guided Downpayment Backfill' : 'Create Initial Charge',
            width: 'medium',
            content: `
                <form id="initialChargeForm" autocomplete="off" style="display:grid; gap:12px;">
                    <div>
                        <label for="initialChargeTenant" style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Tenant</label>
                        <select id="initialChargeTenant" required style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;">
                            <option value="">Select tenant...</option>
                            ${selectableTenants.map((tenant) => `<option value="${escapeAddPaymentHtml(tenant.uid)}">${escapeAddPaymentHtml(tenant.name)} ${tenant.room ? `• Room ${escapeAddPaymentHtml(tenant.room)}` : ''}</option>`).join('')}
                        </select>
                    </div>

                    <div style="display:grid; grid-template-columns: 1fr 1fr; gap:10px;">
                        <div>
                            <label for="initialDepositAmount" style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Deposit Amount</label>
                            <input type="number" id="initialDepositAmount" min="0" step="0.01" inputmode="decimal" data-nonnegative="1" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                        </div>
                        <div>
                            <label for="initialDepositDueDate" style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Deposit Due Date</label>
                            <input type="date" id="initialDepositDueDate" value="${getTodayYmd()}" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                        </div>
                    </div>

                    <label style="display:flex; align-items:center; gap:8px; font-size:13px; color:#334155;">
                        <input type="checkbox" id="initialExemptToggle" />
                        Mark tenant as downpayment exempt
                    </label>

                    <label style="display:flex; align-items:center; gap:8px; font-size:13px; color:#334155;">
                        <input type="checkbox" id="initialPaidNowToggle" />
                        Mark as paid now
                    </label>

                    <div id="initialPaidNowFields" style="display:none; gap:10px;">
                        <div style="display:grid; grid-template-columns: 1fr 1fr; gap:10px;">
                            <div>
                                <label for="initialPaidAmount" style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Amount Received</label>
                                <input type="number" id="initialPaidAmount" min="0" step="0.01" inputmode="decimal" data-nonnegative="1" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                            </div>
                            <div>
                                <label for="initialPaidOn" style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Paid On</label>
                                <input type="date" id="initialPaidOn" value="${getTodayYmd()}" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                            </div>
                        </div>
                        <div style="display:grid; grid-template-columns: 1fr 1fr; gap:10px;">
                            <div>
                                <label for="initialPaymentMethod" style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Method</label>
                                <select id="initialPaymentMethod" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;">
                                    <option value="Cash">Cash</option>
                                    <option value="GCash">GCash</option>
                                    <option value="Bank">Bank</option>
                                    <option value="Other">Other</option>
                                </select>
                            </div>
                            <div>
                                <label for="initialPaymentReference" style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Reference Number</label>
                                <input type="text" id="initialPaymentReference" placeholder="Optional" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                            </div>
                        </div>
                        <div>
                            <label for="initialPaymentNotes" style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Notes</label>
                            <textarea id="initialPaymentNotes" rows="2" placeholder="Optional note" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px; resize: vertical; min-width:100%; max-width:100%;"></textarea>
                        </div>
                    </div>

                    <div id="initialChargeHint" style="font-size:12px; color:#64748b;"></div>
                </form>
            `,
            confirmText: guidedBackfillOnly ? 'Apply Setup' : 'Save Initial Setup',
            cancelText: 'Cancel',
            onConfirm: async () => {
                const tenantUid = normalizeText(document.getElementById('initialChargeTenant')?.value);
                const depositAmount = toNumber(document.getElementById('initialDepositAmount')?.value, 0);
                const dueDate = normalizeText(document.getElementById('initialDepositDueDate')?.value);
                const downpaymentExempt = Boolean(document.getElementById('initialExemptToggle')?.checked);
                const markAsPaidNow = Boolean(document.getElementById('initialPaidNowToggle')?.checked);

                const initialPaymentAmount = toNumber(document.getElementById('initialPaidAmount')?.value, 0);
                const paidOn = normalizeText(document.getElementById('initialPaidOn')?.value);
                const method = normalizeText(document.getElementById('initialPaymentMethod')?.value) || 'Cash';
                const referenceNumber = normalizeText(document.getElementById('initialPaymentReference')?.value);
                const notes = normalizeText(document.getElementById('initialPaymentNotes')?.value);

                if (!tenantUid) {
                    notify('Please select a tenant.', 'error');
                    return;
                }

                if (!downpaymentExempt && depositAmount <= 0) {
                    notify('Deposit amount must be greater than zero.', 'error');
                    return;
                }

                if (!downpaymentExempt) {
                    const tenantCharges = chargesByTenantUid.get(tenantUid) || [];
                    const maxAlreadyPaid = tenantCharges
                        .filter((charge) => normalizeChargeType(charge?.chargeType) === 'deposit')
                        .filter((charge) => normalizeText(charge?.billingPeriod).toLowerCase() === 'onboarding')
                        .reduce((max, charge) => Math.max(max, roundMoney(charge?.amountPaid)), 0);

                    if (depositAmount + 0.0001 < maxAlreadyPaid) {
                        notify(
                            `Deposit amount cannot be lower than already paid onboarding deposit (${formatMoney(maxAlreadyPaid)}).`,
                            'error'
                        );
                        return;
                    }
                }

                if (markAsPaidNow && initialPaymentAmount <= 0) {
                    notify('Initial payment amount must be greater than zero.', 'error');
                    return;
                }

                const confirmBtn = modal.overlay?.querySelector('.confirm-action');
                if (confirmBtn) {
                    confirmBtn.disabled = true;
                    confirmBtn.textContent = 'Saving...';
                }

                try {
                    const selectedTenant = selectableTenants.find((tenant) => tenant.uid === tenantUid) || {};
                    const result = await callCreateInitialCharge({
                        tenantUid,
                        tenantId: selectedTenant.id ?? '',
                        tenantEmail: selectedTenant.email || '',
                        room: selectedTenant.room || '',
                        depositAmount,
                        dueDate,
                        downpaymentExempt,
                        markAsPaidNow,
                        initialPaymentAmount,
                        paidOn,
                        method,
                        referenceNumber,
                        notes,
                    });

                    const tenantName = composeTenantDisplayName(selectedTenant) || 'Tenant';
                    logRecentActivity({
                        type: 'payment_initial_setup_saved',
                        icon: '🧾',
                        text: `Saved initial payment setup for ${tenantName}${result.paymentId ? ` and posted ${formatMoney(result.allocatedAmount || 0)}` : ''}`,
                    });
                    modal.close();
                    const paidLine = result.paymentId
                        ? ` Payment posted: ${formatMoney(result.allocatedAmount || 0)}${(result.unappliedAmount || 0) > 0 ? `, Unapplied: ${formatMoney(result.unappliedAmount || 0)}` : ''}.`
                        : '';
                    notify(
                        `Initial setup saved. Downpayment: ${result.downpaymentState || 'Pending'}. Tenant status: ${result.tenantStatus || 'Pending'}.${paidLine}`,
                        'success'
                    );

                    if (typeof state.refresh === 'function') {
                        await state.refresh();
                    }
                } catch (error) {
                    console.error('createInitialCharge client flow failed:', error);
                    notify(getErrorMessage(error), 'error');
                } finally {
                    if (confirmBtn) {
                        confirmBtn.disabled = false;
                        confirmBtn.textContent = guidedBackfillOnly ? 'Apply Setup' : 'Save Initial Setup';
                    }
                }
            },
        });

        modal.open();

        const tenantSelect = document.getElementById('initialChargeTenant');
        const depositAmountInput = document.getElementById('initialDepositAmount');
        const exemptToggle = document.getElementById('initialExemptToggle');
        const paidNowToggle = document.getElementById('initialPaidNowToggle');
        const paidNowFields = document.getElementById('initialPaidNowFields');
        const paidAmountInput = document.getElementById('initialPaidAmount');
        const hint = document.getElementById('initialChargeHint');

        const syncFieldStates = () => {
            const isExempt = Boolean(exemptToggle?.checked);
            const paidNow = Boolean(paidNowToggle?.checked);

            if (depositAmountInput) {
                depositAmountInput.disabled = isExempt;
            }
            if (paidNowToggle) {
                paidNowToggle.disabled = isExempt;
                if (isExempt) paidNowToggle.checked = false;
            }
            if (paidNowFields) {
                paidNowFields.style.display = !isExempt && paidNowToggle?.checked ? 'grid' : 'none';
            }
        };

        const renderHint = () => {
            const selectedUid = normalizeText(tenantSelect?.value);
            const selected = selectableTenants.find((tenant) => tenant.uid === selectedUid);

            if (!selected) {
                if (hint) hint.textContent = '';
                return;
            }

            if (exemptToggle) {
                exemptToggle.checked = Boolean(selected.downpaymentExempt);
            }

            const tenantCharges = chargesByTenantUid.get(selected.uid) || [];
            const summary = deriveTenantBillingSnapshot(selected, tenantCharges, getTodayYmd());
            const openDeposit = (tenantCharges || [])
                .filter((charge) => !isVoidStatus(charge?.status) && isDepositCharge(charge))
                .reduce((sum, charge) => {
                    const amountDue = roundMoney(charge?.amountDue);
                    const amountPaid = roundMoney(charge?.amountPaid);
                    const balance = roundMoney(charge?.balance ?? (amountDue - amountPaid));
                    return sum + Math.max(0, balance);
                }, 0);

            if (hint) {
                hint.textContent = `Room: ${selected.room || 'N/A'} • Email: ${selected.email || 'N/A'} • Downpayment: ${summary.downpaymentState || 'Missing'} • Open Deposit Balance: ${formatMoney(openDeposit)}`;
            }

            const existingDeposit = (tenantCharges || [])
                .filter((charge) => !isVoidStatus(charge?.status) && isDepositCharge(charge))
                .sort((a, b) => compareYmd(a.dueDate, b.dueDate))[0] || null;

            if (depositAmountInput) {
                const currentAmount = toNumber(depositAmountInput.value, 0);
                if (currentAmount <= 0) {
                    const seededAmount = roundMoney(existingDeposit?.amountDue || selected.rent || 0);
                    if (seededAmount > 0) {
                        depositAmountInput.value = String(seededAmount.toFixed(2));
                    }
                }
            }

            if (paidAmountInput && (!paidAmountInput.value || toNumber(paidAmountInput.value, 0) <= 0)) {
                paidAmountInput.value = depositAmountInput?.value || '';
            }

            syncFieldStates();
        };

        tenantSelect?.addEventListener('change', renderHint);
        exemptToggle?.addEventListener('change', syncFieldStates);
        paidNowToggle?.addEventListener('change', syncFieldStates);
        depositAmountInput?.addEventListener('input', () => {
            if (paidAmountInput && (!paidAmountInput.value || toNumber(paidAmountInput.value, 0) <= 0)) {
                paidAmountInput.value = depositAmountInput.value;
            }
        });

        renderHint();
    }

    async function openRecordPaymentModal() {
        const tenants = await loadTenantOptions();
        if (tenants.length === 0) {
            notify('No tenant records found. Please complete tenant setup first.', 'error');
            return;
        }

        const modal = new Modal({
            title: 'Record Payment',
            width: 'medium',
            content: `
                <form id="recordPaymentForm" autocomplete="off" style="display:grid; gap:12px;">
                    <div>
                        <label for="paymentTenant" style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Tenant</label>
                        <select id="paymentTenant" required style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;">
                            <option value="">Select tenant...</option>
                            ${tenants.map((tenant) => `<option value="${escapeAddPaymentHtml(tenant.uid)}">${escapeAddPaymentHtml(tenant.name)} ${tenant.room ? `• Room ${escapeAddPaymentHtml(tenant.room)}` : ''}</option>`).join('')}
                        </select>
                    </div>

                    <div style="display:grid; grid-template-columns: 1fr 1fr; gap:10px;">
                        <div>
                            <label for="paymentAmount" style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Amount Received</label>
                            <input type="number" id="paymentAmount" min="0" step="0.01" inputmode="decimal" data-nonnegative="1" required style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                        </div>
                        <div>
                            <label for="paymentDate" style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Paid On</label>
                            <input type="date" id="paymentDate" value="${getTodayYmd()}" required style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                        </div>
                    </div>

                    <div style="display:grid; grid-template-columns: 1fr 1fr; gap:10px;">
                        <div>
                            <label for="paymentMethod" style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Method</label>
                            <select id="paymentMethod" required style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;">
                                <option value="Cash">Cash</option>
                                <option value="GCash">GCash</option>
                                <option value="Bank">Bank</option>
                                <option value="Other">Other</option>
                            </select>
                        </div>
                        <div>
                            <label for="paymentReference" style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Reference Number</label>
                            <input type="text" id="paymentReference" placeholder="Optional" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                        </div>
                    </div>

                    <div>
                        <label for="paymentNotes" style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Notes</label>
                        <textarea id="paymentNotes" rows="3" placeholder="Optional note" style="resize: vertical; width:100%; min-width:100%; max-width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;"></textarea>
                    </div>

                    <div id="tenantHint" style="font-size:12px; color:#64748b;"></div>
                </form>
            `,
            confirmText: 'Post Payment',
            cancelText: 'Cancel',
            onConfirm: async () => {
                const tenantUid = normalizeText(document.getElementById('paymentTenant')?.value);
                const totalAmount = toNumber(document.getElementById('paymentAmount')?.value, 0);
                const paidOn = normalizeText(document.getElementById('paymentDate')?.value);
                const method = normalizeText(document.getElementById('paymentMethod')?.value) || 'Cash';
                const referenceNumber = normalizeText(document.getElementById('paymentReference')?.value);
                const notes = normalizeText(document.getElementById('paymentNotes')?.value);

                if (!tenantUid) {
                    notify('Please select a tenant.', 'error');
                    return;
                }
                if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
                    notify('Amount must be greater than zero.', 'error');
                    return;
                }

                const confirmBtn = modal.overlay?.querySelector('.confirm-action');
                if (confirmBtn) {
                    confirmBtn.disabled = true;
                    confirmBtn.textContent = 'Posting...';
                }

                try {
                    const selectedTenant = tenants.find((tenant) => tenant.uid === tenantUid) || null;
                    const result = await callRecordPayment({
                        tenantUid,
                        totalAmount,
                        method,
                        referenceNumber,
                        paidOn,
                        notes,
                        tenantEmail: selectedTenant?.email || '',
                        tenantId: selectedTenant?.id ?? '',
                        room: selectedTenant?.room || '',
                    });

                    const tenantName = composeTenantDisplayName(selectedTenant || {}) || 'Tenant';
                    logRecentActivity({
                        type: 'payment_posted',
                        icon: '💵',
                        text: `Posted payment for ${tenantName} (${formatMoney(result.allocatedAmount || totalAmount)})`,
                    });
                    modal.close();
                    notify(
                        `Payment posted. Allocated: ${formatMoney(result.allocatedAmount || 0)}${(result.unappliedAmount || 0) > 0 ? `, Unapplied: ${formatMoney(result.unappliedAmount || 0)}` : ''}`,
                        'success'
                    );

                    // Semi-automated payment notification (fire-and-forget)
                    if (window.functions && result.paymentId) {
                        try {
                            const notifSettings = JSON.parse(localStorage.getItem('quarto_notification_settings') || '{}');
                            if (notifSettings.autoNotifyOnPayment !== false) {
                                const sendNotif = window.functions.httpsCallable('sendPaymentNotification');
                                sendNotif({
                                    tenantUid,
                                    paymentId: result.paymentId,
                                    totalAmount: result.allocatedAmount || totalAmount,
                                    method,
                                    paidOn,
                                    remainingBalance: result.unappliedAmount || 0,
                                    tenantStatus: result.tenantStatus || 'Pending',
                                    tenantEmail: selectedTenant?.email || '',
                                }).then((notifResult) => {
                                    if (notifResult?.data?.emailSent) {
                                        console.info('Payment notification email sent to tenant.');
                                    }
                                }).catch((notifError) => {
                                    console.warn('Payment notification failed (non-critical):', notifError?.message || notifError);
                                });
                            }
                        } catch (notifError) {
                            console.warn('Could not send payment notification:', notifError);
                        }
                    }

                    if (typeof state.refresh === 'function') {
                        await state.refresh();
                    }
                } catch (error) {
                    console.error('recordPayment client flow failed:', error);
                    notify(`Failed to record payment: ${getErrorMessage(error)}`, 'error');
                } finally {
                    if (confirmBtn) {
                        confirmBtn.disabled = false;
                        confirmBtn.textContent = 'Post Payment';
                    }
                }
            },
        });

        modal.open();

        const tenantSelect = document.getElementById('paymentTenant');
        const tenantHint = document.getElementById('tenantHint');
        const amountInput = document.getElementById('paymentAmount');

        const renderHint = () => {
            const uid = normalizeText(tenantSelect?.value);
            const selected = tenants.find((tenant) => tenant.uid === uid);
            if (!selected) {
                if (tenantHint) tenantHint.textContent = '';
                return;
            }

            if (tenantHint) {
                tenantHint.textContent = `Room: ${selected.room || 'N/A'} • Email: ${selected.email || 'N/A'} • Suggested rent: ${formatMoney(selected.rent || 0)}`;
            }

            if (amountInput && (!amountInput.value || Number(amountInput.value) <= 0) && selected.rent > 0) {
                amountInput.value = String(Number(selected.rent).toFixed(2));
            }
        };

        tenantSelect?.addEventListener('change', renderHint);
        renderHint();
    }

    function openGenerateChargesModal() {
        const modal = new Modal({
            title: 'Generate Monthly Charges',
            width: 'small',
            content: `
                <div style="display:grid; gap:12px;">
                    <p style="margin:0; color:#374151;">Generate idempotent monthly rent charges for all active tenants whose downpayment is settled or exempt.</p>
                    <div>
                        <label for="billingPeriodInput" style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Billing Period</label>
                        <input id="billingPeriodInput" type="month" value="${getCurrentMonthPeriod()}" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                    </div>
                </div>
            `,
            confirmText: 'Generate',
            cancelText: 'Cancel',
            onConfirm: async () => {
                const period = normalizeBillingPeriod(document.getElementById('billingPeriodInput')?.value);
                if (!period) {
                    notify('Billing period is required (YYYY-MM).', 'error');
                    return;
                }

                const confirmBtn = modal.overlay?.querySelector('.confirm-action');
                if (confirmBtn) {
                    confirmBtn.disabled = true;
                    confirmBtn.textContent = 'Generating...';
                }

                try {
                    const result = await callGenerateMonthlyCharges({ billingPeriod: period });
                    logRecentActivity({
                        type: 'monthly_charges_generated',
                        icon: '📆',
                        text: `Generated monthly charges for ${period} (Created: ${result.created || 0}, Skipped: ${result.skipped || 0})`,
                    });
                    modal.close();
                    const warnings = Array.isArray(result?.warnings) ? result.warnings : [];
                    notify(
                        `Monthly charges generated. Created: ${result.created || 0}, Skipped: ${result.skipped || 0}${warnings.length ? `, Warnings: ${warnings.length}` : ''}`,
                        'success'
                    );
                    if (warnings.length > 0) {
                        console.warn('generateMonthlyCharges warnings:', warnings);
                    }
                    if (typeof state.refresh === 'function') {
                        await state.refresh();
                    }
                } catch (error) {
                    console.error('generateMonthlyCharges client flow failed:', error);
                    notify(`Failed to generate charges: ${getErrorMessage(error)}`, 'error');
                } finally {
                    if (confirmBtn) {
                        confirmBtn.disabled = false;
                        confirmBtn.textContent = 'Generate';
                    }
                }
            },
        });

        modal.open();
    }

    document.addEventListener('DOMContentLoaded', () => {
        document.getElementById('recordPaymentBtn')?.addEventListener('click', openRecordPaymentModal);
        document.getElementById('generateChargesBtn')?.addEventListener('click', openGenerateChargesModal);
        document.getElementById('createInitialChargeBtn')?.addEventListener('click', () => {
            void openInitialChargeModal({ guidedBackfillOnly: false });
        });
        document.getElementById('guidedBackfillBtn')?.addEventListener('click', () => {
            void openInitialChargeModal({ guidedBackfillOnly: true });
        });
    });
})();
