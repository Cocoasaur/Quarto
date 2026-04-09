/**
 * payments-simplified.js
 * Simplified flat payment system for admin payments page.
 * CRUD operations on the managed_payments collection.
 */

(function () {
    const TIME_ZONE = 'Asia/Manila';
    const MANUAL_PAYMENT_REMINDER_PREFIX = 'manual_payment_reminder';
    const MANUAL_PAYMENT_REMINDER_NOTE = 'This is a system-generated payment reminder sent through Quarto after a reminder action by management. If this payment has already been settled, please disregard this message.';
    const MANUAL_PAYMENT_REMINDER_COOLDOWN_MS = 30 * 60 * 1000;
    const REMINDER_COOLDOWN_TICK_MS = 30000;
    const TENANTS_CACHE_KEY = 'quarto_tenants';
    const MANAGED_PAYMENTS_CACHE_KEY = 'quarto_managed_payments';
    const MANAGED_PAYMENTS_CACHE_META_KEY = 'quarto_managed_payments_meta';
    const MANAGED_PAYMENTS_CACHE_MAX_AGE_MS = 5 * 60 * 1000;

    const pageState = {
        payments: [],
        tenants: [],
        tenantProfiles: [],
        adminActor: null,
    };

    let reminderCooldownTicker = null;
    const roomReceiptRepairContextCache = new Map();

    /* ── Helpers ─────────────────────────────────────────────────── */

    function normalizeText(value) {
        return String(value || '').trim();
    }

    function getRoomReceiptHelper() {
        return window.QuartoRoomReceiptTransition || null;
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

    function formatCurrency(value) {
        return Number(value || 0).toLocaleString('en-PH', {
            style: 'currency',
            currency: 'PHP',
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
        });
    }

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function safeParseJSON(raw, fallback) {
        if (!raw) return fallback;
        try {
            const parsed = JSON.parse(raw);
            return parsed ?? fallback;
        } catch {
            return fallback;
        }
    }

    function readArrayCache(key) {
        const parsed = safeParseJSON(localStorage.getItem(key), []);
        return Array.isArray(parsed) ? parsed : [];
    }

    function hasArrayCache(key) {
        return localStorage.getItem(key) !== null;
    }

    function saveArrayCache(key, rows) {
        localStorage.setItem(key, JSON.stringify(Array.isArray(rows) ? rows : []));
    }

    function readObjectCache(key) {
        const parsed = safeParseJSON(localStorage.getItem(key), {});
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    }

    function saveObjectCache(key, value) {
        localStorage.setItem(key, JSON.stringify(value && typeof value === 'object' && !Array.isArray(value) ? value : {}));
    }

    function getCachedManagedPaymentsMeta() {
        return readObjectCache(MANAGED_PAYMENTS_CACHE_META_KEY);
    }

    function isManagedPaymentsCacheFresh() {
        if (!hasArrayCache(MANAGED_PAYMENTS_CACHE_KEY)) return false;
        const fetchedAt = normalizeText(getCachedManagedPaymentsMeta()?.fetchedAt);
        if (!fetchedAt) return false;

        const ageMs = Date.now() - new Date(fetchedAt).getTime();
        return Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= MANAGED_PAYMENTS_CACHE_MAX_AGE_MS;
    }

    function readCachedManagedPayments() {
        return readArrayCache(MANAGED_PAYMENTS_CACHE_KEY);
    }

    function serializeCacheDate(value) {
        if (!value) return null;
        if (typeof value === 'object' && typeof value.toDate === 'function') {
            const dateObj = value.toDate();
            return Number.isNaN(dateObj?.getTime?.()) ? null : dateObj.toISOString();
        }
        if (typeof value === 'object' && typeof value.seconds === 'number') {
            const dateObj = new Date((value.seconds * 1000) + Math.floor(Number(value.nanoseconds || 0) / 1000000));
            return Number.isNaN(dateObj.getTime()) ? null : dateObj.toISOString();
        }
        if (value instanceof Date) {
            return Number.isNaN(value.getTime()) ? null : value.toISOString();
        }

        const parsed = new Date(value);
        if (Number.isNaN(parsed.getTime())) return value;
        return parsed.toISOString();
    }

    function saveManagedPaymentsCache(rows) {
        const payload = (Array.isArray(rows) ? rows : []).map((row) => ({
            ...row,
            createdAt: serializeCacheDate(row?.createdAt),
            updatedAt: serializeCacheDate(row?.updatedAt),
            manualReminderLastSentAt: serializeCacheDate(row?.manualReminderLastSentAt),
        }));

        saveArrayCache(MANAGED_PAYMENTS_CACHE_KEY, payload);
        saveObjectCache(MANAGED_PAYMENTS_CACHE_META_KEY, {
            fetchedAt: new Date().toISOString(),
            count: payload.length,
        });
    }

    function readCachedTenantRows() {
        if (window.QuartoState?.getTenants) {
            const rows = window.QuartoState.getTenants();
            if (Array.isArray(rows)) return rows;
        }
        return readArrayCache(TENANTS_CACHE_KEY);
    }

    function logRecentActivity(entry) {
        window.QuartoState?.pushAdminRecentActivity?.(entry);
    }

    async function getPropertyInfoForReceipt() {
        const cached = (() => {
            try {
                const parsed = JSON.parse(localStorage.getItem('quarto_property_info') || '{}');
                if (parsed && typeof parsed === 'object') {
                    return {
                        propertyName: normalizeText(parsed.propertyName),
                        address: normalizeText(parsed.address),
                    };
                }
            } catch (_) {
                // ignore cache parse errors
            }
            return { propertyName: '', address: '' };
        })();

        if (!window.db?.collection) return cached;

        try {
            const snap = await window.db.collection('public_settings').doc('property').get();
            if (!snap.exists) return cached;

            const remote = snap.data() || {};
            const resolved = {
                propertyName: normalizeText(remote.propertyName),
                address: normalizeText(remote.address),
            };

            if (resolved.propertyName || resolved.address) {
                localStorage.setItem('quarto_property_info', JSON.stringify(resolved));
                return resolved;
            }
        } catch (error) {
            console.warn('Could not load property info for receipt:', error);
        }

        return cached;
    }

    function getCurrentYmd() {
        const formatter = new Intl.DateTimeFormat('en-CA', {
            timeZone: TIME_ZONE,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
        });
        const parts = formatter.formatToParts(new Date());
        const year = parts.find((p) => p.type === 'year')?.value || '1970';
        const month = parts.find((p) => p.type === 'month')?.value || '01';
        const day = parts.find((p) => p.type === 'day')?.value || '01';
        return `${year}-${month}-${day}`;
    }

    function toYmd(value) {
        if (!value) return '';
        if (typeof value === 'object' && typeof value.toDate === 'function') {
            const d = value.toDate();
            if (!Number.isNaN(d.getTime())) return d.toISOString().split('T')[0];
        }
        if (typeof value === 'object' && typeof value.seconds === 'number') {
            const d = new Date(value.seconds * 1000);
            if (!Number.isNaN(d.getTime())) return d.toISOString().split('T')[0];
        }
        const raw = normalizeText(value);
        if (!raw) return '';
        const ymd = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (ymd) return `${ymd[1]}-${ymd[2]}-${ymd[3]}`;
        const d = new Date(raw);
        if (Number.isNaN(d.getTime())) return '';
        return d.toISOString().split('T')[0];
    }

    function createUtcDateFromYmd(ymd) {
        const safeYmd = toYmd(ymd);
        const match = safeYmd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (!match) return null;

        const year = Number(match[1]);
        const month = Number(match[2]);
        const day = Number(match[3]);
        const date = new Date(Date.UTC(year, month - 1, day));
        return Number.isNaN(date.getTime()) ? null : date;
    }

    function diffDaysBetweenYmd(leftYmd, rightYmd) {
        const leftDate = createUtcDateFromYmd(leftYmd);
        const rightDate = createUtcDateFromYmd(rightYmd);
        if (!leftDate || !rightDate) return null;
        return Math.round((leftDate.getTime() - rightDate.getTime()) / 86400000);
    }

    function formatDate(value) {
        const ymd = toYmd(value);
        if (!ymd) return '-';
        const d = new Date(ymd + 'T00:00:00');
        if (Number.isNaN(d.getTime())) return ymd;
        return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
    }

    function toMillis(value) {
        if (!value) return 0;

        if (typeof value === 'number' && Number.isFinite(value)) {
            return value;
        }

        if (typeof value === 'object' && typeof value.toDate === 'function') {
            const date = value.toDate();
            return Number.isNaN(date.getTime()) ? 0 : date.getTime();
        }

        if (typeof value === 'object' && typeof value.seconds === 'number') {
            const millis = (value.seconds * 1000) + Math.floor(Number(value.nanoseconds || 0) / 1000000);
            return Number.isFinite(millis) ? millis : 0;
        }

        const parsed = new Date(value);
        return Number.isNaN(parsed.getTime()) ? 0 : parsed.getTime();
    }

    function getServerTimestamp() {
        if (typeof firebase !== 'undefined' && firebase?.firestore?.FieldValue?.serverTimestamp) {
            return firebase.firestore.FieldValue.serverTimestamp();
        }
        return new Date().toISOString();
    }

    function getDeleteFieldValue() {
        if (typeof firebase !== 'undefined' && firebase?.firestore?.FieldValue?.delete) {
            return firebase.firestore.FieldValue.delete();
        }
        return null;
    }

    function notify(message, type = 'success') {
        if (typeof window.showNotification === 'function') {
            window.showNotification(message, type);
            return;
        }
        console.log(String(message || ''));
    }

    function composeTenantName(tenant) {
        const parts = [tenant?.firstName, tenant?.lastName]
            .map((p) => normalizeText(p))
            .filter(Boolean)
            .join(' ');
        return parts || normalizeText(tenant?.fullName) || normalizeText(tenant?.name) || '';
    }

    function getTenantRecordByUid(tenantUid) {
        const uid = normalizeText(tenantUid);
        if (!uid) return null;

        return [...pageState.tenants, ...pageState.tenantProfiles].find((tenant) =>
            normalizeText(tenant?.uid || tenant?._docId) === uid
        ) || null;
    }

    function getTenantAuditTargetIds(tenantUid, snapshot = null) {
        const ids = new Set();
        const tenantRecord = getTenantRecordByUid(tenantUid);

        [
            tenantUid,
            tenantRecord?.uid,
            tenantRecord?.id,
            snapshot?.tenantData?.uid,
            snapshot?.tenantData?.id,
            snapshot?.managedData?.uid,
            snapshot?.managedData?.id,
        ].forEach((value) => {
            const normalized = normalizeText(value);
            if (normalized) ids.add(normalized);
        });

        return [...ids];
    }

    function normalizeTenantRecord(raw, docId = '') {
        const monthlyRent = roundMoney(raw?.monthlyRent ?? raw?.rent);
        return {
            ...(raw || {}),
            _docId: normalizeText(docId || raw?._docId),
            uid: normalizeText(raw?.uid || docId),
            email: normalizeEmail(raw?.email || raw?.tenantEmail),
            room: normalizeText(raw?.room || raw?.roomNumber || raw?.roomNo),
            roomNumber: normalizeText(raw?.roomNumber || raw?.room || raw?.roomNo),
            firstName: normalizeText(raw?.firstName),
            lastName: normalizeText(raw?.lastName),
            fullName: normalizeText(raw?.fullName),
            phone: normalizeText(raw?.phone || raw?.contactNumber),
            checkInDate: toYmd(raw?.checkInDate || raw?.checkin || raw?.moveInDate),
            monthlyRent: monthlyRent > 0 ? monthlyRent : 0,
            status: normalizeText(raw?.status || raw?.paymentStatus),
            paymentStatus: normalizeText(raw?.paymentStatus || raw?.status),
            roomReceiptTransition: raw?.roomReceiptTransition || null,
            name: composeTenantName(raw),
        };
    }

    function getTenantLookupKeys(tenant) {
        const keys = [];
        const uid = normalizeText(tenant?.uid || tenant?._docId);
        const email = normalizeEmail(tenant?.email || tenant?.tenantEmail);

        if (uid) keys.push(`uid:${uid}`);
        if (email) keys.push(`email:${email}`);
        return keys;
    }

    function mergeManagedTenantsWithProfiles(managedTenants, tenantProfiles) {
        const profileByKey = new Map();
        const managedList = Array.isArray(managedTenants) ? managedTenants : [];
        const profileList = Array.isArray(tenantProfiles) ? tenantProfiles : [];

        profileList.forEach((profile) => {
            const normalizedProfile = normalizeTenantRecord(profile, profile?._docId || '');
            getTenantLookupKeys(normalizedProfile).forEach((key) => {
                if (!key || profileByKey.has(key)) return;
                profileByKey.set(key, normalizedProfile);
            });
        });

        return managedList.map((managedTenant) => {
            const normalizedManagedTenant = normalizeTenantRecord(managedTenant, managedTenant?._docId || '');
            const matchingProfile = getTenantLookupKeys(normalizedManagedTenant)
                .map((key) => profileByKey.get(key))
                .find(Boolean);

            if (!matchingProfile) {
                return {
                    ...normalizedManagedTenant,
                    name: composeTenantName(normalizedManagedTenant) || normalizeText(normalizedManagedTenant.name) || normalizeText(normalizedManagedTenant.uid),
                };
            }

            const merged = {
                ...normalizedManagedTenant,
                firstName: normalizeText(matchingProfile.firstName || normalizedManagedTenant.firstName),
                lastName: normalizeText(matchingProfile.lastName || normalizedManagedTenant.lastName),
                fullName: normalizeText(matchingProfile.fullName || normalizedManagedTenant.fullName),
                email: normalizeEmail(matchingProfile.email || normalizedManagedTenant.email),
                phone: normalizeText(matchingProfile.phone || normalizedManagedTenant.phone),
                checkInDate: toYmd(matchingProfile.checkInDate || normalizedManagedTenant.checkInDate),
            };

            return {
                ...merged,
                name: composeTenantName(merged) || normalizeText(merged.name) || normalizeText(merged.uid),
            };
        });
    }

    function toSafeDocPart(value) {
        return String(value || '')
            .trim()
            .replace(/[^\w-]/g, '_')
            .slice(0, 120);
    }

    function buildReminderTenantLookups() {
        const byUid = new Map();
        const byEmail = new Map();

        [...pageState.tenantProfiles, ...pageState.tenants].forEach((tenant) => {
            const tenantRecord = tenant && typeof tenant === 'object' ? tenant : {};
            const tenantUid = normalizeText(tenantRecord?.uid || tenantRecord?._docId);
            const tenantEmail = normalizeEmail(tenantRecord?.email || tenantRecord?.tenantEmail);

            if (tenantUid) {
                byUid.set(tenantUid, {
                    ...(byUid.get(tenantUid) || {}),
                    ...tenantRecord,
                });
            }

            if (tenantEmail) {
                byEmail.set(tenantEmail, {
                    ...(byEmail.get(tenantEmail) || {}),
                    ...tenantRecord,
                });
            }
        });

        return { byUid, byEmail };
    }

    function getReminderTenantRecord(payment = {}, lookups = {}) {
        const tenantUid = normalizeText(payment?.tenantUid);
        const tenantEmail = normalizeEmail(payment?.tenantEmail);
        const byUid = tenantUid ? lookups?.byUid?.get(tenantUid) || null : null;
        const byEmail = tenantEmail ? lookups?.byEmail?.get(tenantEmail) || null : null;

        return {
            ...(byEmail || {}),
            ...(byUid || {}),
        };
    }

    function applyResolvedPaymentIdentity(payment = {}, lookups = {}) {
        const tenantRecord = getReminderTenantRecord(payment, lookups);
        const displayTenantName = composeTenantName(tenantRecord) || normalizeText(payment?.tenantName) || 'Unknown Tenant';
        const displayTenantEmail = normalizeEmail(payment?.tenantEmail || tenantRecord?.email || tenantRecord?.tenantEmail);
        const displayRoom = normalizeText(payment?.room || tenantRecord?.room || tenantRecord?.roomNumber);
        const displayPhone = normalizeText(tenantRecord?.phone || tenantRecord?.contactNumber);
        const displayCheckInDate = toYmd(tenantRecord?.checkInDate || tenantRecord?.checkin || tenantRecord?.moveInDate);
        const displayMonthlyRent = roundMoney(tenantRecord?.monthlyRent ?? tenantRecord?.rent);

        return {
            ...payment,
            displayTenantName,
            displayTenantEmail,
            displayRoom,
            displayPhone,
            displayCheckInDate,
            displayMonthlyRent,
        };
    }

    function buildPaymentReminderRecipient(tenantRecord = {}, payment = {}) {
        const displayName = composeTenantName(tenantRecord) || normalizeText(payment?.tenantName) || 'tenant';
        return `@${displayName.replace(/\s+/g, '_')}`;
    }

    function buildManualPaymentReminderMessage({ payment = {}, tenantRecord = {}, paymentStatus = 'Pending' } = {}) {
        const paymentType = normalizeText(payment?.type) || 'Payment';
        const amountText = formatCurrency(payment?.amount);
        const dueDate = toYmd(payment?.dueDate);
        const dueDateText = dueDate ? formatDate(dueDate) : 'No due date set';
        const room = normalizeText(payment?.room || tenantRecord?.room || tenantRecord?.roomNumber);
        const roomText = room ? ` for Room ${room}` : '';
        const normalizedStatus = normalizeText(paymentStatus).toLowerCase();

        let lead = `This is a reminder that your ${paymentType} payment of ${amountText}${roomText} is still pending.`;

        if (normalizedStatus === 'overdue') {
            lead = dueDate
                ? `This is a reminder that your ${paymentType} payment of ${amountText}${roomText} is overdue. The due date was ${dueDateText}.`
                : `This is a reminder that your ${paymentType} payment of ${amountText}${roomText} is overdue.`;
        } else if (dueDate) {
            lead = `This is a reminder that your ${paymentType} payment of ${amountText}${roomText} is pending and due on ${dueDateText}.`;
        }

        return `${lead}\n\n${MANUAL_PAYMENT_REMINDER_NOTE}`;
    }

    function isReminderEligibleStatus(status) {
        const normalized = normalizeText(status).toLowerCase();
        return normalized === 'pending' || normalized === 'overdue';
    }

    function getReminderPriority(payment = {}, status = 'Pending') {
        const dueDate = toYmd(payment?.dueDate);
        const daysOffset = diffDaysBetweenYmd(getCurrentYmd(), dueDate);

        if (daysOffset !== null) {
            if (daysOffset > 0) return 'High';

            const daysUntilDue = Math.abs(daysOffset);
            if (daysUntilDue > 3) return 'Low';
            if (daysUntilDue === 3 || daysUntilDue === 2) return 'Medium';
            return 'High';
        }

        return normalizeText(status).toLowerCase() === 'overdue' ? 'High' : 'Medium';
    }

    function buildManualReminderSubject(payment = {}, paymentStatus = 'Pending') {
        const paymentType = normalizeText(payment?.type) || 'Payment';
        return normalizeText(paymentStatus).toLowerCase() === 'overdue'
            ? `Payment Reminder: Overdue ${paymentType}`
            : `Payment Reminder: Pending ${paymentType}`;
    }

    function getManualReminderCooldownRemainingMs(payment = {}, nowMs = Date.now()) {
        const lastSentAtMs = toNumber(payment?.manualReminderLastSentAtMs, 0);
        if (!lastSentAtMs) return 0;
        return Math.max(0, lastSentAtMs + MANUAL_PAYMENT_REMINDER_COOLDOWN_MS - nowMs);
    }

    function formatCooldownLabel(remainingMs) {
        const minutes = Math.max(1, Math.ceil(Number(remainingMs || 0) / 60000));
        return `${minutes}m`;
    }

    function buildManualReminderId(paymentId, actorUid, sentAtMs) {
        const randomSuffix = Math.random().toString(36).slice(2, 8);
        return `${MANUAL_PAYMENT_REMINDER_PREFIX}__${toSafeDocPart(paymentId)}__${toSafeDocPart(actorUid)}__${String(sentAtMs)}_${randomSuffix}`;
    }

    async function getAdminActorInfo() {
        if (!window.auth || !window.db) {
            throw new Error('Firebase is not initialized.');
        }

        const currentUser = window.auth.currentUser;
        const actorUid = normalizeText(window.auth.currentUser?.uid);
        if (!actorUid) {
            throw new Error('You must be signed in as admin.');
        }

        if (pageState.adminActor?.uid === actorUid && pageState.adminActor?.name) {
            return pageState.adminActor;
        }

        const adminSnap = await window.db.collection('admins').doc(actorUid).get();
        if (!adminSnap.exists) {
            throw new Error('Admin access required.');
        }

        const adminData = adminSnap.data() || {};
        const displayName = [
            normalizeText(adminData?.firstName),
            normalizeText(adminData?.lastName),
        ]
            .filter(Boolean)
            .join(' ')
            || normalizeText(currentUser?.email)
            || 'Admin';

        const actor = {
            uid: actorUid,
            name: displayName,
        };

        pageState.adminActor = actor;
        return actor;
    }

    function buildManualReminderPayload({
        payment = {},
        tenantRecord = {},
        actor = {},
        paymentStatus = 'Pending',
        reminderId = '',
        nowMs = 0,
    } = {}) {
        const dueDate = toYmd(payment?.dueDate);
        const recipientTenantEmail = normalizeEmail(payment?.tenantEmail || tenantRecord?.email || tenantRecord?.tenantEmail);
        const payload = {
            id: reminderId,
            visibility: 'private',
            recipientTenantUid: normalizeText(payment?.tenantUid),
            recipient: buildPaymentReminderRecipient(tenantRecord, payment),
            category: 'Payment',
            noticeType: 'Payment',
            priority: getReminderPriority(payment, paymentStatus),
            postedByName: normalizeText(actor?.name) || 'Admin',
            timestamp: getServerTimestamp(),
            createdAt: getServerTimestamp(),
            scheduleDate: getCurrentYmd(),
            status: 'Sent',
            showInAdminInbox: false,
            isManualPaymentReminder: true,
            paymentId: normalizeText(payment?.id),
            paymentType: normalizeText(payment?.type) || 'Payment',
            paymentAmount: roundMoney(payment?.amount),
            paymentDueDate: dueDate,
            paymentStatusAtSend: normalizeText(paymentStatus) || 'Pending',
            manualReminderSentAtMs: nowMs,
            manualReminderCooldownMinutes: 30,
            triggeredByAdminUid: normalizeText(actor?.uid),
            triggeredByAdminName: normalizeText(actor?.name) || 'Admin',
            subject: buildManualReminderSubject(payment, paymentStatus),
            message: buildManualPaymentReminderMessage({
                payment: {
                    ...payment,
                    dueDate,
                },
                tenantRecord,
                paymentStatus,
            }),
        };

        if (recipientTenantEmail) {
            payload.recipientTenantEmail = recipientTenantEmail;
        }

        return payload;
    }

    async function sendManualReminderForPaymentId(paymentId) {
        if (!window.db?.collection) {
            throw new Error('Firestore is not initialized.');
        }

        const safePaymentId = normalizeText(paymentId);
        if (!safePaymentId) {
            throw new Error('Payment record not found.');
        }

        const actor = await getAdminActorInfo();
        const lookups = buildReminderTenantLookups();
        const paymentRef = window.db.collection('managed_payments').doc(safePaymentId);
        const nowMs = Date.now();
        const reminderId = buildManualReminderId(safePaymentId, actor.uid, nowMs);
        const announcementRef = window.db.collection('managed_announcements').doc(reminderId);
        let resultPayload = null;

        await window.db.runTransaction(async (tx) => {
            const paymentSnap = await tx.get(paymentRef);
            if (!paymentSnap.exists) {
                throw new Error('Payment record not found.');
            }

            const payment = hydratePaymentDoc(paymentSnap.data(), paymentSnap.id);
            const paymentStatus = normalizeText(payment?.status);
            if (!isReminderEligibleStatus(paymentStatus)) {
                throw new Error('Reminders can only be sent for pending or overdue payments.');
            }

            const remainingMs = getManualReminderCooldownRemainingMs(payment, nowMs);
            if (remainingMs > 0) {
                throw new Error(`Reminder is on cooldown for ${formatCooldownLabel(remainingMs)}.`);
            }

            const tenantRecord = getReminderTenantRecord(payment, lookups);
            const payload = buildManualReminderPayload({
                payment,
                tenantRecord,
                actor,
                paymentStatus,
                reminderId,
                nowMs,
            });

            tx.set(announcementRef, payload);
            tx.set(paymentRef, {
                manualReminderLastSentAtMs: nowMs,
                manualReminderLastSentAt: getServerTimestamp(),
                manualReminderLastSentByUid: actor.uid,
                manualReminderLastSentByName: actor.name,
                manualReminderLastAnnouncementId: reminderId,
                updatedAt: getServerTimestamp(),
            }, { merge: true });

            resultPayload = {
                reminderId,
                paymentId: safePaymentId,
                paymentStatus,
                actorName: actor.name,
            };
        });

        return resultPayload;
    }

    /* ── Payment Status Derivation ───────────────────────────────── */

    function derivePaymentStatus(payment) {
        const status = normalizeText(payment?.status).toLowerCase();
        if (status === 'paid') return 'Paid';

        const dueDate = toYmd(payment?.dueDate);
        const today = getCurrentYmd();
        if (dueDate && dueDate < today) return 'Overdue';
        return 'Pending';
    }

    function getStatusClass(status) {
        const s = normalizeText(status).toLowerCase().replace(/\s+/g, '-');
        return s ? `status-${s}` : '';
    }

    function getPaymentSortBucket(status) {
        const normalized = normalizeText(status).toLowerCase();
        if (normalized === 'overdue') return 0;
        if (normalized === 'pending') return 1;
        if (normalized === 'paid') return 2;
        return 3;
    }

    function comparePaymentRows(a, b) {
        const bucketDiff = getPaymentSortBucket(a?.status) - getPaymentSortBucket(b?.status);
        if (bucketDiff !== 0) return bucketDiff;

        const sharedBucket = getPaymentSortBucket(a?.status);
        const aDueDate = String(a?.dueDate || '').trim();
        const bDueDate = String(b?.dueDate || '').trim();

        if (sharedBucket === 0 || sharedBucket === 1) {
            const byDueAsc = String(aDueDate || '9999-12-31').localeCompare(String(bDueDate || '9999-12-31'));
            if (byDueAsc !== 0) return byDueAsc;
        } else if (sharedBucket === 2) {
            const byDueDesc = String(bDueDate || '').localeCompare(String(aDueDate || ''));
            if (byDueDesc !== 0) return byDueDesc;
        }

        const byPaidOnDesc = String(b?.paidOn || '').localeCompare(String(a?.paidOn || ''));
        if (byPaidOnDesc !== 0) return byPaidOnDesc;

        const byCreatedDesc = (toMillis(b?.createdAt) || toMillis(b?.updatedAt)) - (toMillis(a?.createdAt) || toMillis(a?.updatedAt));
        if (byCreatedDesc !== 0) return byCreatedDesc;

        const idSort = String(b?.id || '').localeCompare(String(a?.id || ''));
        if (idSort !== 0) return idSort;

        return String(a?.displayTenantName || a?.tenantName || '').localeCompare(String(b?.displayTenantName || b?.tenantName || ''));
    }

    /* ── Normalize Document ──────────────────────────────────────── */

    function normalizePaymentDoc(raw, docId = '') {
        const amount = roundMoney(raw?.amount);
        return {
            id: normalizeText(raw?.id || docId),
            tenantUid: normalizeText(raw?.tenantUid),
            tenantName: normalizeText(raw?.tenantName || raw?.tenant),
            tenantEmail: normalizeEmail(raw?.tenantEmail),
            room: normalizeText(raw?.room),
            roomReassignmentFrom: normalizeText(raw?.roomReassignmentFrom),
            roomReassignmentNote: normalizeText(raw?.roomReassignmentNote),
            type: normalizeText(raw?.type) || 'Monthly Rent',
            amount,
            dueDate: toYmd(raw?.dueDate),
            paidOn: toYmd(raw?.paidOn),
            status: normalizeText(raw?.status) || 'Pending',
            method: normalizeText(raw?.method),
            referenceNumber: normalizeText(raw?.referenceNumber),
            notes: normalizeText(raw?.notes),
            createdAt: raw?.createdAt || null,
            updatedAt: raw?.updatedAt || null,
            manualReminderLastSentAtMs: toNumber(raw?.manualReminderLastSentAtMs, 0),
            manualReminderLastSentAt: raw?.manualReminderLastSentAt || null,
            manualReminderLastSentByUid: normalizeText(raw?.manualReminderLastSentByUid),
            manualReminderLastSentByName: normalizeText(raw?.manualReminderLastSentByName),
            manualReminderLastAnnouncementId: normalizeText(raw?.manualReminderLastAnnouncementId),
        };
    }

    function hydratePaymentDoc(raw, docId = '') {
        const payment = normalizePaymentDoc(raw, docId);
        payment.status = derivePaymentStatus(payment);
        return payment;
    }

    /* ── Data Loading ────────────────────────────────────────────── */

    async function loadTenants() {
        const cachedRows = readCachedTenantRows();
        if (hasArrayCache(TENANTS_CACHE_KEY)) {
            return cachedRows.map((row) => normalizeTenantRecord(row, row?._docId || row?.id || ''));
        }

        if (!window.db) return [];
        const snap = await window.db.collection('managed_tenants').get();
        return snap.docs.map((doc) => normalizeTenantRecord(doc.data(), doc.id));
    }

    async function loadTenantProfiles() {
        if (hasArrayCache(TENANTS_CACHE_KEY)) {
            return [];
        }

        if (!window.db) return [];
        try {
            const snap = await window.db.collection('tenants').get();
            return snap.docs.map((doc) => normalizeTenantRecord(doc.data(), doc.id));
        } catch (error) {
            console.warn('Could not load tenant profiles for payment name resolution:', error);
            return [];
        }
    }

    async function loadPayments(options = {}) {
        const forceFresh = options?.forceFresh === true;

        if (!forceFresh && isManagedPaymentsCacheFresh()) {
            return readCachedManagedPayments()
                .map((row) => hydratePaymentDoc(row, row?.id || row?._docId || ''))
                .sort(comparePaymentRows);
        }

        if (!window.db) {
            return readCachedManagedPayments()
                .map((row) => hydratePaymentDoc(row, row?.id || row?._docId || ''))
                .sort(comparePaymentRows);
        }

        try {
            const snap = await window.db.collection('managed_payments').get();
            const rows = snap.docs.map((doc) => {
                return hydratePaymentDoc(doc.data(), doc.id);
            }).sort(comparePaymentRows);

            saveManagedPaymentsCache(rows);
            return rows;
        } catch (error) {
            const cachedRows = readCachedManagedPayments();
            if (cachedRows.length > 0) {
                console.warn('Using cached managed payments after Firestore load failed:', error);
                return cachedRows
                    .map((row) => hydratePaymentDoc(row, row?.id || row?._docId || ''))
                    .sort(comparePaymentRows);
            }
            throw error;
        }
    }

    /* ── Rendering ───────────────────────────────────────────────── */

    function renderStats() {
        const payments = pageState.payments;
        const paid = payments.filter((p) => p.status === 'Paid');
        const pending = payments.filter((p) => p.status === 'Pending');
        const overdue = payments.filter((p) => p.status === 'Overdue');

        const totalRevenue = paid.reduce((sum, p) => sum + p.amount, 0);
        const pendingAmount = pending.reduce((sum, p) => sum + p.amount, 0);
        const overdueAmount = overdue.reduce((sum, p) => sum + p.amount, 0);

        const setText = (id, text) => {
            const el = document.getElementById(id);
            if (el) el.textContent = text;
        };

        setText('statTotalRevenue', formatCurrency(totalRevenue));
        setText('statPendingPayments', formatCurrency(pendingAmount));
        setText('statOverdueAmount', formatCurrency(overdueAmount));
        setText('statTotalTransactions', String(payments.length));

        setText('badgeTotalRevenue', `${paid.length} paid`);
        setText('badgePendingPayments', `${pending.length} pending`);
        setText('badgeOverdueAmount', `${overdue.length} overdue`);
        setText('badgeTotalTransactions', `${payments.length} records`);
    }

    function buildManualReminderButtonHtml(payment) {
        if (!isReminderEligibleStatus(payment?.status)) {
            return '';
        }

        const hasTenantTarget = Boolean(normalizeText(payment?.tenantUid));
        const remainingMs = getManualReminderCooldownRemainingMs(payment);
        const isCoolingDown = remainingMs > 0;
        const isDisabled = !hasTenantTarget || isCoolingDown;
        const buttonLabel = isCoolingDown ? `Remind (${formatCooldownLabel(remainingMs)})` : 'Remind';
        const title = !hasTenantTarget
            ? 'Cannot send reminder without a tenant link.'
            : (isCoolingDown
                ? `Reminder available in ${formatCooldownLabel(remainingMs)}.`
                : `Send ${String(payment.status || 'payment').toLowerCase()} reminder`);
        const className = isCoolingDown || !hasTenantTarget
            ? 'btn btn-sm btn-remind-cooldown'
            : 'btn btn-sm btn-remind';

        if (isDisabled) {
            return `<button class="${className}" disabled title="${escapeHtml(title)}">${escapeHtml(buttonLabel)}</button>`;
        }

        return `<button class="${className}" onclick="window.sendManualPaymentReminder('${escapeHtml(payment.id)}')" title="${escapeHtml(title)}">${escapeHtml(buttonLabel)}</button>`;
    }

    function renderPaymentsTable() {
        const tbody = document.getElementById('paymentsTableBody');
        if (!tbody) return;

        tbody.innerHTML = '';

        if (!pageState.payments.length) {
            tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding:18px;">No payment records found.</td></tr>';
            return;
        }

        pageState.payments.forEach((payment) => {
            const row = document.createElement('tr');
            const sc = getStatusClass(payment.status);
            const isPaid = payment.status === 'Paid';

            row.dataset.searchText = [
                payment.displayTenantName,
                payment.tenantName,
                payment.displayTenantEmail,
                payment.tenantEmail,
                payment.displayRoom,
                payment.room,
                payment.type,
                payment.status,
                payment.method,
                payment.dueDate,
                payment.paidOn,
            ].join(' ').toLowerCase();
            row.dataset.status = payment.status.toLowerCase();
            row.dataset.tenantUid = payment.tenantUid;

            row.innerHTML = `
                <td>${escapeHtml(payment.displayTenantName || payment.tenantName || '-')}</td>
                <td>${escapeHtml(payment.displayRoom || payment.room || '-')}</td>
                <td>${escapeHtml(payment.type || '-')}</td>
                <td>${formatCurrency(payment.amount)}</td>
                <td>${payment.dueDate || '-'}</td>
                <td>${payment.paidOn || '-'}</td>
                <td><span class="payment-status ${sc}">${escapeHtml(payment.status)}</span></td>
                <td class="actions">
                    <button class="btn btn-sm btn-info" onclick="window.viewPaymentDetails('${payment.id}')" title="View">View</button>
                    <button class="btn btn-sm btn-secondary" onclick="window.printPaymentReceipt('${payment.id}')" title="Print">Print</button>
                    ${buildManualReminderButtonHtml(payment)}
                    ${isPaid
                    ? '<button class="btn btn-sm btn-success" disabled title="Already Paid">✓</button>'
                    : `<button class="btn btn-sm btn-success" onclick="window.markPaymentAsPaid('${payment.id}')" title="Mark as Paid">✓</button>`
                }
                    <button class="btn btn-sm btn-danger" onclick="window.deletePaymentRecord('${payment.id}')" title="Delete">Delete</button>
                </td>
            `;

            tbody.appendChild(row);
        });
    }

    function renderAll() {
        renderPaymentsTable();
        renderStats();
        if (typeof window.filterPayments === 'function') {
            window.filterPayments();
        }
    }

    /* ── Refresh ─────────────────────────────────────────────────── */

    async function refresh(options = {}) {
        const forceFresh = options?.forceFresh === true;
        try {
            const [payments, tenants, tenantProfiles] = await Promise.all([
                loadPayments({ forceFresh }),
                loadTenants(),
                loadTenantProfiles(),
            ]);
            roomReceiptRepairContextCache.clear();
            pageState.tenants = mergeManagedTenantsWithProfiles(tenants, tenantProfiles);
            pageState.tenantProfiles = tenantProfiles;
            const lookups = buildReminderTenantLookups();
            pageState.payments = payments
                .map((payment) => applyResolvedPaymentIdentity(payment, lookups))
                .sort(comparePaymentRows);
            const repaired = await repairMissingRoomReceiptSnapshots();
            if (repaired) {
                pageState.payments = [...pageState.payments].sort(comparePaymentRows);
            }
        } catch (error) {
            console.error('Failed to load payment data:', error);
            notify('Failed to load payment data.', 'error');
        }

        renderAll();
    }

    window.refreshPayments = refresh;
    window.refreshPaymentsV2 = refresh; // backward compat

    window.sendManualPaymentReminder = async function (paymentId) {
        try {
            const result = await sendManualReminderForPaymentId(paymentId);
            const payment = pageState.payments.find((item) => String(item?.id) === String(paymentId));
            await refresh({ forceFresh: true });
            if (payment) {
                logRecentActivity({
                    type: 'payment_reminder_sent',
                    icon: '🔔',
                    text: `Sent payment reminder to ${normalizeText(payment.displayTenantName || payment.tenantName || 'Tenant')} (${formatCurrency(payment.amount)})`,
                });
            }
            notify('Payment reminder sent to the tenant.', 'success');
            console.info('Manual payment reminder sent:', result);
            return result;
        } catch (error) {
            console.error('Manual payment reminder failed:', error);
            const message = error?.message || 'Unknown error';
            const type = message.toLowerCase().includes('cooldown') ? 'info' : 'error';
            notify(`Failed to send reminder: ${message}`, type);
            return null;
        }
    };

    function startReminderCooldownTicker() {
        if (reminderCooldownTicker) return;

        reminderCooldownTicker = window.setInterval(() => {
            if (document.hidden) return;
            renderAll();
        }, REMINDER_COOLDOWN_TICK_MS);
    }

    function stopReminderCooldownTicker() {
        if (!reminderCooldownTicker) return;
        window.clearInterval(reminderCooldownTicker);
        reminderCooldownTicker = null;
    }

    /* ── Update Tenant Status ────────────────────────────────────── */

    async function updateTenantPaymentStatus(tenantUid) {
        if (!tenantUid || !window.db) return;

        try {
            const paymentsSnap = await window.db.collection('managed_payments')
                .where('tenantUid', '==', tenantUid).get();
            const payments = paymentsSnap.docs.map((doc) => hydratePaymentDoc(doc.data(), doc.id));

            let status = 'Paid';
            const unpaid = payments.filter((p) => p.status !== 'Paid');
            if (unpaid.some((p) => p.status === 'Overdue')) {
                status = 'Overdue';
            } else if (unpaid.length > 0) {
                status = 'Pending';
            }

            const payload = {
                status,
                paymentStatus: status,
                updatedAt: getServerTimestamp(),
            };

            const snap = await window.db.collection('managed_tenants')
                .where('uid', '==', tenantUid).limit(5).get();

            if (snap.empty) {
                await window.db.collection('managed_tenants').doc(tenantUid).set(payload, { merge: true });
            } else {
                await Promise.all(snap.docs.map((doc) => doc.ref.set(payload, { merge: true })));
            }
        } catch (error) {
            console.warn('Failed to update tenant payment status:', error);
        }
    }

    async function resolveManagedTenantDocRefs(tenantUid) {
        if (!tenantUid || !window.db?.collection) return [];

        try {
            const snap = await window.db.collection('managed_tenants')
                .where('uid', '==', tenantUid)
                .limit(5)
                .get();

            return snap.docs.map((doc) => doc.ref);
        } catch (error) {
            console.warn('Failed to resolve managed tenant refs for payment room snapshot:', error);
            return [];
        }
    }

    async function resolveTenantPaymentSnapshot(tenantUid, fallback = {}) {
        if (!tenantUid || !window.db?.collection) {
            throw new Error('Tenant UID is required to resolve the room receipt snapshot.');
        }

        const tenantRef = window.db.collection('tenants').doc(tenantUid);
        const managedRefs = await resolveManagedTenantDocRefs(tenantUid);

        let tenantData = {};
        let managedData = {};

        try {
            const [tenantSnap, managedSnaps] = await Promise.all([
                tenantRef.get(),
                Promise.all(managedRefs.map((ref) => ref.get())),
            ]);

            tenantData = tenantSnap.exists ? (tenantSnap.data() || {}) : {};
            managedData = managedSnaps.find((snap) => snap?.exists)?.data() || {};
            const existingManagedRefs = managedRefs.filter((ref, index) => managedSnaps[index]?.exists && ref);

            return {
                tenantRef: tenantSnap.exists ? tenantRef : null,
                managedRefs: existingManagedRefs,
                tenantData,
                managedData,
                tenantName: composeTenantName(normalizeTenantRecord({
                    ...managedData,
                    ...tenantData,
                    uid: tenantUid,
                    fullName: tenantData?.fullName || managedData?.fullName || fallback.fullName,
                }, tenantUid)) || normalizeText(fallback.tenantName) || 'Tenant',
                tenantEmail: normalizeEmail(
                    normalizeTenantRecord({
                        ...managedData,
                        ...tenantData,
                        uid: tenantUid,
                    }, tenantUid).email || fallback.tenantEmail
                ),
                liveRoom: normalizeText(
                    normalizeTenantRecord({
                        ...managedData,
                        ...tenantData,
                        uid: tenantUid,
                    }, tenantUid).room || fallback.room
                ),
                transition: typeof getRoomReceiptHelper()?.normalizeTransition === 'function'
                    ? getRoomReceiptHelper().normalizeTransition(tenantData?.roomReceiptTransition || managedData?.roomReceiptTransition)
                    : (tenantData?.roomReceiptTransition || managedData?.roomReceiptTransition || null),
            };
        } catch (error) {
            console.warn('Failed to read tenant room receipt snapshot context:', error);
            throw new Error('Could not load the latest tenant room assignment. Please try again.');
        }
    }

    async function loadRoomMoveAuditRows(targetIds = []) {
        if (!window.db?.collection) return [];

        const rows = [];
        const seen = new Set();

        for (const targetId of (Array.isArray(targetIds) ? targetIds : [])) {
            const normalizedTargetId = normalizeText(targetId);
            if (!normalizedTargetId) continue;

            try {
                const snap = await window.db.collection('audit_logs')
                    .where('targetId', '==', normalizedTargetId)
                    .get();

                snap.docs.forEach((doc) => {
                    if (seen.has(doc.id)) return;

                    const row = { id: doc.id, ...(doc.data() || {}) };
                    const action = normalizeText(row?.action).toLowerCase();
                    if (action !== 'tenant_room_moved' && action !== 'tenant_room_assigned') return;

                    seen.add(doc.id);
                    rows.push(row);
                });
            } catch (error) {
                console.warn(`Failed to load room-move audit rows for target ${normalizedTargetId}:`, error);
            }
        }

        return rows;
    }

    function resolvePaymentReceiptPresentation(payment, options = {}) {
        const helper = getRoomReceiptHelper();
        if (typeof helper?.resolvePaymentRoomReceipt !== 'function') {
            return {
                room: normalizeText(payment?.room),
                roomReassignmentFrom: normalizeText(payment?.roomReassignmentFrom),
                roomReassignmentNote: normalizeText(payment?.roomReassignmentNote),
                matchedMove: null,
                needsRepair: false,
                source: normalizeText(payment?.roomReassignmentNote) ? 'saved' : 'none',
            };
        }

        return helper.resolvePaymentRoomReceipt({
            payment,
            payments: Array.isArray(options?.payments) ? options.payments : pageState.payments,
            transition: options?.transition || null,
            moveContexts: Array.isArray(options?.moveContexts) ? options.moveContexts : [],
        });
    }

    function isSameRoomMove(left, right) {
        const helper = getRoomReceiptHelper();
        const leftMove = typeof helper?.normalizeMoveContext === 'function'
            ? helper.normalizeMoveContext(left)
            : null;
        const rightMove = typeof helper?.normalizeMoveContext === 'function'
            ? helper.normalizeMoveContext(right)
            : null;

        if (!leftMove || !rightMove) return false;
        if (normalizeText(leftMove.fromRoom) !== normalizeText(rightMove.fromRoom)) return false;
        if (normalizeText(leftMove.toRoom) !== normalizeText(rightMove.toRoom)) return false;

        const leftMovedAtMs = Number(leftMove.movedAtMs || 0);
        const rightMovedAtMs = Number(rightMove.movedAtMs || 0);
        if (leftMovedAtMs > 0 && rightMovedAtMs > 0) {
            return Math.abs(leftMovedAtMs - rightMovedAtMs) < 1000;
        }

        return true;
    }

    function updateLocalPaymentRoomReceipt(paymentId, patch = {}) {
        const safePaymentId = normalizeText(paymentId);
        if (!safePaymentId) return false;

        const payment = pageState.payments.find((entry) => normalizeText(entry?.id) === safePaymentId);
        if (!payment) return false;

        Object.assign(payment, {
            room: normalizeText(patch?.room ?? payment.room),
            roomReassignmentFrom: normalizeText(patch?.roomReassignmentFrom ?? payment.roomReassignmentFrom),
            roomReassignmentNote: normalizeText(patch?.roomReassignmentNote ?? payment.roomReassignmentNote),
            updatedAt: patch?.updatedAt || payment.updatedAt,
        });
        return true;
    }

    function clearLocalTenantRoomReceiptTransition(tenantUid) {
        const normalizedTenantUid = normalizeText(tenantUid);
        if (!normalizedTenantUid) return;

        [...pageState.tenants, ...pageState.tenantProfiles].forEach((tenant) => {
            if (normalizeText(tenant?.uid || tenant?._docId) !== normalizedTenantUid) return;
            tenant.roomReceiptTransition = null;
        });
    }

    async function resolveTenantRoomReceiptRepairContext(tenantUid) {
        const normalizedTenantUid = normalizeText(tenantUid);
        if (!normalizedTenantUid) return null;

        if (roomReceiptRepairContextCache.has(normalizedTenantUid)) {
            return roomReceiptRepairContextCache.get(normalizedTenantUid);
        }

        const helper = getRoomReceiptHelper();
        const tenantSnapshot = await resolveTenantPaymentSnapshot(normalizedTenantUid, {});
        const auditRows = await loadRoomMoveAuditRows(getTenantAuditTargetIds(normalizedTenantUid, tenantSnapshot));
        const auditMoves = typeof helper?.normalizeAuditMoveContext === 'function'
            ? auditRows.map((row) => helper.normalizeAuditMoveContext(row)).filter(Boolean)
            : [];
        const moveContexts = typeof helper?.dedupeMoveContexts === 'function'
            ? helper.dedupeMoveContexts([tenantSnapshot.transition, ...auditMoves])
            : auditMoves;

        const context = {
            tenantSnapshot,
            auditRows,
            moveContexts,
        };

        roomReceiptRepairContextCache.set(normalizedTenantUid, context);
        return context;
    }

    async function repairTenantRoomReceiptSnapshots(tenantUid, payments = []) {
        const normalizedTenantUid = normalizeText(tenantUid);
        const helper = getRoomReceiptHelper();
        if (!normalizedTenantUid || !window.db?.collection) return { changed: false, context: null };
        if (typeof helper?.findFirstEligiblePaymentForMove !== 'function') {
            return { changed: false, context: null };
        }

        const tenantPayments = (Array.isArray(payments) ? payments : pageState.payments)
            .filter((entry) => normalizeText(entry?.tenantUid) === normalizedTenantUid);

        if (!tenantPayments.length) {
            return { changed: false, context: null };
        }

        const context = await resolveTenantRoomReceiptRepairContext(normalizedTenantUid);
        const moveContexts = Array.isArray(context?.moveContexts) ? context.moveContexts : [];
        if (!moveContexts.length) {
            return { changed: false, context };
        }

        const clearPayload = (() => {
            const deletedField = getDeleteFieldValue();
            return deletedField === null
                ? { roomReceiptTransition: null }
                : { roomReceiptTransition: deletedField };
        })();

        const batch = window.db.batch();
        const localPatches = [];
        let changed = false;
        let clearedTransition = false;

        moveContexts.forEach((moveContext, index) => {
            const nextMoveContext = moveContexts[index + 1] || null;
            const firstEligiblePayment = helper.findFirstEligiblePaymentForMove({
                payments: tenantPayments,
                moveContext,
                nextMoveContext,
                tenantUid: normalizedTenantUid,
            });
            if (!firstEligiblePayment?.id) return;

            const originalPayment = tenantPayments.find((entry) =>
                normalizeText(entry?.id) === normalizeText(firstEligiblePayment.id)
            );
            if (!originalPayment) return;

            const resolvedReceipt = resolvePaymentReceiptPresentation(originalPayment, {
                payments: tenantPayments,
                transition: context?.tenantSnapshot?.transition,
                moveContexts: [moveContext],
            });
            if (!normalizeText(resolvedReceipt.roomReassignmentNote)) return;

            if (!normalizeText(originalPayment.roomReassignmentNote)) {
                const paymentPatch = {
                    room: normalizeText(originalPayment.room || resolvedReceipt.room || moveContext?.toRoom),
                    roomReassignmentFrom: normalizeText(
                        originalPayment.roomReassignmentFrom
                        || resolvedReceipt.roomReassignmentFrom
                        || moveContext?.fromRoom
                    ),
                    roomReassignmentNote: normalizeText(resolvedReceipt.roomReassignmentNote),
                    updatedAt: getServerTimestamp(),
                };

                batch.set(
                    window.db.collection('managed_payments').doc(String(originalPayment.id)),
                    paymentPatch,
                    { merge: true }
                );
                localPatches.push({
                    paymentId: originalPayment.id,
                    patch: paymentPatch,
                });
                changed = true;
            }

            if (
                !clearedTransition
                && context?.tenantSnapshot?.transition
                && isSameRoomMove(moveContext, context.tenantSnapshot.transition)
            ) {
                if (context.tenantSnapshot.tenantRef) {
                    batch.set(context.tenantSnapshot.tenantRef, clearPayload, { merge: true });
                }
                context.tenantSnapshot.managedRefs.forEach((ref) => {
                    batch.set(ref, clearPayload, { merge: true });
                });
                clearedTransition = true;
                changed = true;
            }
        });

        if (!changed) {
            return { changed: false, context };
        }

        await batch.commit();

        localPatches.forEach((entry) => {
            updateLocalPaymentRoomReceipt(entry.paymentId, entry.patch);
        });

        if (clearedTransition) {
            clearLocalTenantRoomReceiptTransition(normalizedTenantUid);
            roomReceiptRepairContextCache.delete(normalizedTenantUid);
        } else {
            roomReceiptRepairContextCache.set(normalizedTenantUid, context);
        }

        return { changed: true, context };
    }

    async function repairMissingRoomReceiptSnapshots() {
        const helper = getRoomReceiptHelper();
        if (typeof helper?.normalizePaymentType !== 'function') return false;

        const candidateTenantUids = [...new Set([
            ...pageState.payments
                .filter((payment) => !normalizeText(payment?.roomReassignmentNote))
                .filter((payment) => {
                    const normalizedType = helper.normalizePaymentType(payment?.type);
                    return normalizedType === 'monthly rent' || normalizedType === 'deposit';
                })
                .map((payment) => normalizeText(payment?.tenantUid))
                .filter(Boolean),
            ...[...pageState.tenants, ...pageState.tenantProfiles]
                .filter((tenant) => typeof helper?.normalizeTransition === 'function'
                    ? helper.normalizeTransition(tenant?.roomReceiptTransition)
                    : tenant?.roomReceiptTransition)
                .map((tenant) => normalizeText(tenant?.uid || tenant?._docId))
                .filter(Boolean),
        ])];

        let changed = false;

        for (const tenantUid of candidateTenantUids) {
            try {
                const result = await repairTenantRoomReceiptSnapshots(tenantUid, pageState.payments);
                if (result?.changed) changed = true;
            } catch (error) {
                console.warn(`Failed to repair missing room receipt snapshot for tenant ${tenantUid}:`, error);
            }
        }

        return changed;
    }

    async function ensurePaymentRoomReceiptSnapshot(paymentId) {
        const safePaymentId = normalizeText(paymentId);
        let payment = pageState.payments.find((entry) => normalizeText(entry?.id) === safePaymentId) || null;
        if (!payment) {
            return { payment: null, receipt: null };
        }

        let receipt = resolvePaymentReceiptPresentation(payment);
        if (normalizeText(receipt?.roomReassignmentNote)) {
            return { payment, receipt };
        }

        const tenantUid = normalizeText(payment?.tenantUid);
        let context = null;

        if (tenantUid) {
            try {
                const repairResult = await repairTenantRoomReceiptSnapshots(tenantUid, pageState.payments);
                context = repairResult?.context || null;
            } catch (error) {
                console.warn(`Failed to repair room receipt snapshot before printing payment ${safePaymentId}:`, error);
            }
        }

        payment = pageState.payments.find((entry) => normalizeText(entry?.id) === safePaymentId) || payment;
        if (!context && tenantUid) {
            try {
                context = await resolveTenantRoomReceiptRepairContext(tenantUid);
            } catch (error) {
                console.warn(`Failed to resolve room receipt context for payment ${safePaymentId}:`, error);
            }
        }

        receipt = resolvePaymentReceiptPresentation(payment, {
            payments: pageState.payments,
            transition: context?.tenantSnapshot?.transition,
            moveContexts: context?.moveContexts,
        });

        return { payment, receipt };
    }

    async function createManagedPaymentEntry(payload = {}) {
        if (!window.db?.collection) {
            throw new Error('Firestore is not initialized.');
        }

        const tenantUid = normalizeText(payload?.tenantUid);
        if (!tenantUid) {
            throw new Error('Tenant UID is required.');
        }

        const helper = getRoomReceiptHelper();
        const tenantSnapshot = await resolveTenantPaymentSnapshot(tenantUid, payload);
        const roomSnapshot = typeof helper?.buildPaymentRoomSnapshot === 'function'
            ? helper.buildPaymentRoomSnapshot({
                paymentType: payload?.type,
                liveRoom: tenantSnapshot.liveRoom,
                transition: tenantSnapshot.transition,
            })
            : {
                room: tenantSnapshot.liveRoom,
                roomReassignmentFrom: '',
                roomReassignmentNote: '',
                consumeTransition: false,
            };

        const paymentRef = window.db.collection('managed_payments').doc();
        const batch = window.db.batch();

        batch.set(paymentRef, {
            id: paymentRef.id,
            tenantUid,
            tenantName: normalizeText(tenantSnapshot.tenantName),
            tenantEmail: normalizeEmail(tenantSnapshot.tenantEmail),
            room: normalizeText(roomSnapshot.room),
            roomReassignmentFrom: normalizeText(roomSnapshot.roomReassignmentFrom),
            roomReassignmentNote: normalizeText(roomSnapshot.roomReassignmentNote),
            type: normalizeText(payload?.type) || 'Monthly Rent',
            amount: roundMoney(payload?.amount),
            dueDate: normalizeText(payload?.dueDate),
            paidOn: normalizeText(payload?.paidOn),
            status: normalizeText(payload?.status) || 'Pending',
            method: normalizeText(payload?.method),
            referenceNumber: normalizeText(payload?.referenceNumber),
            notes: normalizeText(payload?.notes),
            createdAt: getServerTimestamp(),
            updatedAt: getServerTimestamp(),
        }, { merge: false });

        if (roomSnapshot.consumeTransition) {
            const clearedTransitionValue = getDeleteFieldValue();
            const clearPayload = clearedTransitionValue === null
                ? { roomReceiptTransition: null }
                : { roomReceiptTransition: clearedTransitionValue };

            if (tenantSnapshot.tenantRef) {
                batch.set(tenantSnapshot.tenantRef, clearPayload, { merge: true });
            }
            tenantSnapshot.managedRefs.forEach((ref) => {
                batch.set(ref, clearPayload, { merge: true });
            });
        }

        await batch.commit();

        return {
            id: paymentRef.id,
            room: normalizeText(roomSnapshot.room),
            roomReassignmentNote: normalizeText(roomSnapshot.roomReassignmentNote),
        };
    }

    /* ── Add Payment Modal ───────────────────────────────────────── */

    window.showAddPaymentModal = function () {
        const tenantOptions = pageState.tenants
            .filter((t) => {
                const s = normalizeText(t.status || t.paymentStatus).toLowerCase();
                return s !== 'past' && s !== 'inactive' && s !== 'deleted' && s !== 'rejected';
            })
            .map((t) => {
                const name = composeTenantName(t);
                const uid = normalizeText(t.uid);
                const room = normalizeText(t.room);
                return { uid, name, room };
            })
            .filter((t) => t.uid)
            .sort((a, b) => a.name.localeCompare(b.name));

        const tenantSelectHtml = tenantOptions.map((t) =>
            `<option value="${escapeHtml(t.uid)}" data-room="${escapeHtml(t.room)}">${escapeHtml(t.name)} — Room ${escapeHtml(t.room || 'N/A')}</option>`
        ).join('');

        const modal = new Modal({
            title: '+ Add Payment',
            width: 'medium',
            content: `
                <form id="addPaymentForm" autocomplete="off" style="display:grid; gap:12px;">
                    <div>
                        <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Tenant</label>
                        <select id="addPaymentTenant" required style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;">
                            <option value="">Select a tenant...</option>
                            ${tenantSelectHtml}
                        </select>
                    </div>
                    <div style="display:grid; grid-template-columns: 1fr 1fr; gap:10px;">
                        <div>
                            <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Room</label>
                            <input type="text" id="addPaymentRoom" readonly style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px; background:#f8fafc;" />
                        </div>
                        <div>
                            <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Type</label>
                            <select id="addPaymentType" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;">
                                <option value="Monthly Rent">Monthly Rent</option>
                                <option value="Deposit">Deposit</option>
                                <option value="Utilities">Utilities</option>
                                <option value="Other">Other</option>
                            </select>
                        </div>
                    </div>
                    <div style="display:grid; grid-template-columns: 1fr 1fr; gap:10px;">
                        <div>
                            <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Amount</label>
                            <input type="number" id="addPaymentAmount" min="0.01" step="0.01" required style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                        </div>
                        <div>
                            <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Due Date</label>
                            <input type="date" id="addPaymentDueDate" value="${getCurrentYmd()}" required style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                        </div>
                    </div>
                    <div>
                        <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Reference Number</label>
                        <input type="text" id="addPaymentReference" placeholder="Optional" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                    </div>
                    <div>
                        <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Notes</label>
                        <textarea id="addPaymentNotes" rows="3" placeholder="Optional" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;"></textarea>
                    </div>
                </form>
            `,
            confirmText: 'Add Payment',
            cancelText: 'Cancel',
            onConfirm: async () => {
                const tenantSelect = document.getElementById('addPaymentTenant');
                const tenantUid = normalizeText(tenantSelect?.value);
                const tenantName = tenantSelect?.selectedOptions?.[0]?.textContent?.split(' — ')[0] || '';
                const room = normalizeText(document.getElementById('addPaymentRoom')?.value);
                const type = normalizeText(document.getElementById('addPaymentType')?.value) || 'Monthly Rent';
                const amount = toNumber(document.getElementById('addPaymentAmount')?.value, 0);
                const dueDate = normalizeText(document.getElementById('addPaymentDueDate')?.value);
                const referenceNumber = normalizeText(document.getElementById('addPaymentReference')?.value);
                const notes = normalizeText(document.getElementById('addPaymentNotes')?.value);

                if (!tenantUid) { notify('Please select a tenant.', 'error'); return; }
                if (amount <= 0) { notify('Amount must be greater than zero.', 'error'); return; }
                if (!dueDate) { notify('Due date is required.', 'error'); return; }

                const confirmBtn = modal.overlay?.querySelector('.confirm-action');
                if (confirmBtn) { confirmBtn.disabled = true; confirmBtn.textContent = 'Saving...'; }

                try {
                    const today = getCurrentYmd();
                    const status = dueDate < today ? 'Overdue' : 'Pending';

                    await createManagedPaymentEntry({
                        tenantUid,
                        tenantName: normalizeText(tenantName),
                        tenantEmail: '',
                        room,
                        type,
                        amount,
                        dueDate,
                        paidOn: '',
                        status,
                        method: '',
                        referenceNumber,
                        notes,
                    });

                    window.QuartoState?.pushAdminRecentActivity?.({
                        type: 'payment_entry_added',
                        icon: '🧾',
                        text: `Added payment entry for ${normalizeText(tenantName || 'Tenant')} (${formatCurrency(roundMoney(amount))})`,
                    });

                    await updateTenantPaymentStatus(tenantUid);
                    modal.close();
                    notify('Payment added successfully.', 'success');
                    await refresh({ forceFresh: true });
                } catch (error) {
                    console.error('Failed to add payment:', error);
                    notify('Failed to add payment: ' + (error.message || 'Unknown error'), 'error');
                } finally {
                    if (confirmBtn) { confirmBtn.disabled = false; confirmBtn.textContent = 'Add Payment'; }
                }
            },
        });

        modal.open();

        // Auto-fill room when tenant is selected
        setTimeout(() => {
            const tenantSelect = document.getElementById('addPaymentTenant');
            const roomInput = document.getElementById('addPaymentRoom');
            if (tenantSelect && roomInput) {
                tenantSelect.addEventListener('change', () => {
                    const selected = tenantSelect.selectedOptions?.[0];
                    roomInput.value = selected?.dataset?.room || '';
                });
            }
        }, 100);
    };

    /* ── View Payment ────────────────────────────────────────────── */

    window.viewPaymentDetails = function (paymentId) {
        const payment = pageState.payments.find((p) => p.id === paymentId);
        if (!payment) { notify('Payment record not found.', 'error'); return; }

        const sc = getStatusClass(payment.status);

        const modal = new Modal({
            title: 'Payment Details',
            width: 'medium',
            showFooter: true,
            cancelText: 'Close',
            content: `
                <div class="payment-view-modal">
                    <div class="pvm-header-row">
                        <div class="pvm-name">${escapeHtml(payment.displayTenantName || payment.tenantName || 'Unknown Tenant')}</div>
                        <span class="pvm-status-badge payment-status ${sc}">${escapeHtml(payment.status)}</span>
                    </div>
                    <div class="pvm-divider"></div>
                    <div class="pvm-grid">
                        <div class="pvm-info-block"><span class="pvm-label">Room</span><span class="pvm-value">${escapeHtml(payment.displayRoom || payment.room || 'N/A')}</span></div>
                        <div class="pvm-info-block"><span class="pvm-label">Type</span><span class="pvm-value">${escapeHtml(payment.type || 'N/A')}</span></div>
                        <div class="pvm-info-block"><span class="pvm-label">Amount</span><span class="pvm-amount">${formatCurrency(payment.amount)}</span></div>
                        <div class="pvm-info-block"><span class="pvm-label">Due Date</span><span class="pvm-value">${formatDate(payment.dueDate)}</span></div>
                        <div class="pvm-info-block"><span class="pvm-label">Paid On</span><span class="pvm-value">${payment.paidOn ? formatDate(payment.paidOn) : 'Not yet'}</span></div>
                        <div class="pvm-info-block"><span class="pvm-label">Method</span><span class="pvm-value">${escapeHtml(payment.method || 'N/A')}</span></div>
                        <div class="pvm-info-block"><span class="pvm-label">Reference #</span><span class="pvm-value">${escapeHtml(payment.referenceNumber || 'N/A')}</span></div>
                    </div>
                    ${payment.notes ? `
                        <div class="pvm-divider"></div>
                        <div class="pvm-notes-block">
                            <span class="pvm-label">Notes</span>
                            <p class="pvm-notes">${escapeHtml(payment.notes)}</p>
                        </div>
                    ` : ''}
                </div>
            `,
        });

        modal.open();
    };

    /* ── Print Receipt ───────────────────────────────────────────── */

    window.printPaymentReceipt = async function (paymentId) {
        const ensuredReceipt = await ensurePaymentRoomReceiptSnapshot(paymentId);
        const payment = ensuredReceipt?.payment || pageState.payments.find((p) => p.id === paymentId);
        if (!payment) { notify('Payment record not found.', 'error'); return; }

        const tenantLookups = buildReminderTenantLookups();
        const tenant = getReminderTenantRecord(payment, tenantLookups);
        const tenantName = payment.displayTenantName || payment.tenantName || 'Unknown Tenant';
        const tenantEmail = payment.displayTenantEmail || payment.tenantEmail || tenant.email || 'N/A';
        const resolvedReceipt = ensuredReceipt?.receipt || resolvePaymentReceiptPresentation(payment);
        const tenantRoom = normalizeText(resolvedReceipt?.room || payment.room) || 'N/A';
        const roomReassignmentNote = normalizeText(
            resolvedReceipt?.roomReassignmentNote || payment.roomReassignmentNote
        );
        const printedOn = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
        const propertyInfo = await getPropertyInfoForReceipt();
        const propertyName = normalizeText(propertyInfo?.propertyName) || 'Boarding House';
        const propertyAddress = normalizeText(propertyInfo?.address);

        // Get ALL payments for this tenant
        const tenantPayments = pageState.payments
            .filter((p) => p.tenantUid === payment.tenantUid)
            .sort((a, b) => String(a.dueDate || '9999-12-31').localeCompare(String(b.dueDate || '9999-12-31')));

        // Build table rows
        const tableRows = tenantPayments.map((p, i) => `
            <tr>
                <td>${i + 1}</td>
                <td>${escapeHtml(p.type || 'N/A')}</td>
                <td>${formatCurrency(p.amount)}</td>
                <td>${escapeHtml(formatDate(p.dueDate))}</td>
                <td>${escapeHtml(p.paidOn ? formatDate(p.paidOn) : '—')}</td>
                <td>${escapeHtml(p.method || 'N/A')}</td>
                <td class="status-${(p.status || '').toLowerCase()}">${escapeHtml(p.status)}</td>
            </tr>`).join('');

        const totalPaid = tenantPayments.filter((p) => p.status === 'Paid').reduce((s, p) => s + p.amount, 0);

        const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Payment Record — ${escapeHtml(tenantName)}</title>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>
body { font-family: 'Inter', sans-serif; color: #1e293b; padding: 40px; max-width: 850px; margin: 0 auto; line-height: 1.5; }
.header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 50px; }
.header-left { display: flex; flex-direction: column; gap: 4px; }
.logo { font-size: 28px; font-weight: 800; display: flex; align-items: center; letter-spacing: -0.5px; }
.q-dark { color: #1e3a8a; }
.q-light { color: #3b82f6; }
.q-sub { font-size: 15px; font-weight: 500; color: #64748b; margin-left: 10px; letter-spacing: 0; position: relative; top: 1px; }
.property-address { font-size: 12px; color: #94a3b8; max-width: 360px; }

.header-right { text-align: right; }
.doc-title { font-size: 16px; font-weight: 700; color: #0f172a; margin-bottom: 4px; }
.printed-date { font-size: 13px; color: #64748b; }

.section-title { font-size: 12px; font-weight: 700; color: #64748b; letter-spacing: 1px; text-transform: uppercase; margin-bottom: 16px; }
.info-box { background: #f8fafc; border-radius: 12px; padding: 24px 30px; display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 24px 16px; margin-bottom: 40px; }
.info-group { display: flex; flex-direction: column; gap: 4px; }
.info-label { font-size: 10px; font-weight: 600; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.5px; }
.info-value { font-size: 14px; font-weight: 700; color: #0f172a; }
.info-note { font-size: 12px; color: #64748b; line-height: 1.4; margin-top: 4px; }

.table-container { margin-bottom: 24px; }
table { width: 100%; border-collapse: collapse; text-align: left; }
th, td { padding: 14px 16px; font-size: 14px; }
th { background: #1e3a8a; color: white; font-size: 13px; font-weight: 600; }
th:first-child { border-top-left-radius: 8px; border-bottom-left-radius: 8px; width: 40px; }
th:last-child { border-top-right-radius: 8px; border-bottom-right-radius: 8px; }
td { border-bottom: 1px solid #e2e8f0; font-weight: 500; color: #334155; }

.status-paid { color: #059669 !important; font-weight: 600; }
.status-pending { color: #ea580c !important; font-weight: 600; }
.status-overdue { color: #dc2626 !important; font-weight: 600; }

.totals-wrapper { display: flex; justify-content: flex-end; margin-bottom: 60px; }
.totals-box { background: #f0fdf4; border-radius: 8px; padding: 16px 24px; min-width: 220px; text-align: center; }
.totals-label { font-size: 12px; font-weight: 500; color: #64748b; margin-bottom: 4px; }
.totals-amount { font-size: 24px; font-weight: 800; color: #059669; }

.footer { border-top: 1px solid #e2e8f0; padding-top: 24px; font-size: 12px; color: #94a3b8; text-align: center; }

@media print {
    body { padding: 0; margin: 0; }
    .info-box { background: #f8fafc !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    th { background: #1e3a8a !important; color: white !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .totals-box { background: #f0fdf4 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .q-dark { color: #1e3a8a !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .q-light { color: #3b82f6 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .status-paid { color: #059669 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .status-pending { color: #ea580c !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}
</style>
</head>
<body>

<div class="header">
    <div class="header-left">
        <div class="logo">
            <span class="q-dark">Quar</span><span class="q-light">to</span>
            <span class="q-sub">${escapeHtml(propertyName)}</span>
        </div>
        ${propertyAddress ? `<div class="property-address">${escapeHtml(propertyAddress)}</div>` : ''}
    </div>
    <div class="header-right">
        <div class="doc-title">Payment Record</div>
        <div class="printed-date">Printed: ${escapeHtml(printedOn)}</div>
    </div>
</div>

<div class="section-title">TENANT INFORMATION</div>
<div class="info-box">
    <div class="info-group">
        <span class="info-label">FULL NAME</span>
        <span class="info-value">${escapeHtml(tenantName)}</span>
    </div>
    <div class="info-group">
        <span class="info-label">ROOM</span>
        <span class="info-value">${escapeHtml(tenantRoom)}</span>
        ${roomReassignmentNote ? `<span class="info-note">${escapeHtml(roomReassignmentNote)}</span>` : ''}
    </div>
    <div class="info-group">
        <span class="info-label">EMAIL</span>
        <span class="info-value">${escapeHtml(tenantEmail)}</span>
    </div>
    <div class="info-group">
        <span class="info-label">PHONE</span>
        <span class="info-value">${escapeHtml(payment.displayPhone || tenant.phone || tenant.contactNumber || 'N/A')}</span>
    </div>
    <div class="info-group">
        <span class="info-label">CHECK-IN DATE</span>
        <span class="info-value">${escapeHtml(payment.displayCheckInDate ? formatDate(payment.displayCheckInDate) : 'N/A')}</span>
    </div>
    <div class="info-group">
        <span class="info-label">MONTHLY RENT</span>
        <span class="info-value">${payment.displayMonthlyRent ? formatCurrency(payment.displayMonthlyRent) : 'N/A'}</span>
    </div>
</div>

<div class="section-title">PAYMENT HISTORY</div>
<div class="table-container">
    <table>
        <thead>
            <tr>
                <th>#</th>
                <th>Type</th>
                <th>Amount</th>
                <th>Due Date</th>
                <th>Paid On</th>
                <th>Method</th>
                <th>Status</th>
            </tr>
        </thead>
        <tbody>
            ${tableRows}
        </tbody>
    </table>
</div>

<div class="totals-wrapper">
    <div class="totals-box">
        <div class="totals-label">Total Amount Paid</div>
        <div class="totals-amount">${formatCurrency(totalPaid)}</div>
    </div>
</div>

<div class="footer">
    This is an auto-generated payment record from the Quarto Boarding House Management System. For inquiries, please contact the management office.
</div>

<script>window.onload = function() { window.print(); };</script>
</body>
</html>`;

        const printWindow = window.open('', '_blank', 'width=900,height=800');
        if (!printWindow) return;
        printWindow.document.write(html);
        printWindow.document.close();
    };

    /* ── Mark as Paid ────────────────────────────────────────────── */

    window.markPaymentAsPaid = function (paymentId) {
        const payment = pageState.payments.find((p) => p.id === paymentId);
        if (!payment) { notify('Payment record not found.', 'error'); return; }

        if (payment.status === 'Paid') {
            notify('This payment is already marked as paid.', 'info');
            return;
        }

        const modal = new Modal({
            title: 'Mark as Paid',
            width: 'small',
            content: `
                <div style="display:grid; gap:12px;">
                    <p style="margin:0; color:#374151;">Mark <strong>${escapeHtml(payment.displayTenantName || payment.tenantName)}</strong>'s payment of <strong>${formatCurrency(payment.amount)}</strong> as paid?</p>
                    <div>
                        <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Paid On</label>
                        <input type="date" id="markPaidDate" value="${getCurrentYmd()}" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                    </div>
                    <div>
                        <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Method</label>
                        <select id="markPaidMethod" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;">
                            <option value="Cash" ${payment.method === 'Cash' ? 'selected' : ''}>Cash</option>
                            <option value="GCash" ${payment.method === 'GCash' ? 'selected' : ''}>GCash</option>
                            <option value="Bank" ${payment.method === 'Bank' ? 'selected' : ''}>Bank</option>
                            <option value="Other" ${payment.method === 'Other' ? 'selected' : ''}>Other</option>
                        </select>
                    </div>
                </div>
            `,
            confirmText: 'Confirm Paid',
            cancelText: 'Cancel',
            onConfirm: async () => {
                const paidOn = normalizeText(document.getElementById('markPaidDate')?.value) || getCurrentYmd();
                const method = normalizeText(document.getElementById('markPaidMethod')?.value) || 'Cash';

                const confirmBtn = modal.overlay?.querySelector('.confirm-action');
                if (confirmBtn) { confirmBtn.disabled = true; confirmBtn.textContent = 'Saving...'; }

                try {
                    await window.db.collection('managed_payments').doc(paymentId).set({
                        status: 'Paid',
                        paidOn,
                        method,
                        updatedAt: getServerTimestamp(),
                    }, { merge: true });

                    await updateTenantPaymentStatus(payment.tenantUid);
                    logRecentActivity({
                        type: 'payment_marked_paid',
                        icon: '✅',
                        text: `Marked payment as paid for ${normalizeText(payment.displayTenantName || payment.tenantName || 'Tenant')} (${formatCurrency(payment.amount)})`,
                    });
                    modal.close();
                    notify('Payment marked as paid.', 'success');
                    await refresh({ forceFresh: true });
                } catch (error) {
                    console.error('Failed to mark as paid:', error);
                    notify('Failed to update: ' + (error.message || 'Unknown error'), 'error');
                } finally {
                    if (confirmBtn) { confirmBtn.disabled = false; confirmBtn.textContent = 'Confirm Paid'; }
                }
            },
        });

        modal.open();
    };

    /* ── Delete Payment ──────────────────────────────────────────── */

    window.deletePaymentRecord = function (paymentId) {
        const payment = pageState.payments.find((p) => p.id === paymentId);
        if (!payment) { notify('Payment record not found.', 'error'); return; }

        const modal = new Modal({
            title: 'Delete Payment',
            width: 'small',
            content: `
                <p style="margin:0; color:#374151;">Are you sure you want to delete <strong>${escapeHtml(payment.displayTenantName || payment.tenantName)}</strong>'s payment of <strong>${formatCurrency(payment.amount)}</strong>?</p>
                <p style="margin:8px 0 0; font-size:13px; color:#dc2626;">This action cannot be undone.</p>
            `,
            confirmText: 'Delete',
            cancelText: 'Cancel',
            onConfirm: async () => {
                const confirmBtn = modal.overlay?.querySelector('.confirm-action');
                if (confirmBtn) { confirmBtn.disabled = true; confirmBtn.textContent = 'Deleting...'; }

                try {
                    await window.db.collection('managed_payments').doc(paymentId).delete();
                    await updateTenantPaymentStatus(payment.tenantUid);
                    logRecentActivity({
                        type: 'payment_deleted',
                        icon: '🗑️',
                        text: `Deleted payment for ${normalizeText(payment.displayTenantName || payment.tenantName || 'Tenant')} (${formatCurrency(payment.amount)})`,
                    });
                    modal.close();
                    notify('Payment deleted.', 'success');
                    await refresh({ forceFresh: true });
                } catch (error) {
                    console.error('Failed to delete payment:', error);
                    notify('Failed to delete: ' + (error.message || 'Unknown error'), 'error');
                } finally {
                    if (confirmBtn) { confirmBtn.disabled = false; confirmBtn.textContent = 'Delete'; }
                }
            },
        });

        modal.open();
    };

    /* ── Init ────────────────────────────────────────────────────── */

    document.addEventListener('DOMContentLoaded', async () => {
        const hasPaymentsSurface = Boolean(document.getElementById('paymentsTableBody'));
        if (!hasPaymentsSurface) return;
        startReminderCooldownTicker();
        await refresh();
    });

    window.addEventListener('storage', (event) => {
        if (!event?.key) return;
        if (event.key === MANAGED_PAYMENTS_CACHE_KEY || event.key === TENANTS_CACHE_KEY) {
            void refresh();
        }
    });

    window.addEventListener('beforeunload', stopReminderCooldownTicker);
})();
