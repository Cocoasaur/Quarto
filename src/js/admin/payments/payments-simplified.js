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
    const paymentPrinting = window.QuartoPaymentPrinting || null;
    const PAYMENT_TYPE_OPTIONS = ['Monthly Rent', 'Deposit', 'Utilities', 'Other'];

    const pageState = {
        payments: [],
        tenants: [],
        tenantProfiles: [],
        adminActor: null,
    };

    const roomReceiptRepairContextCache = new Map();

    function normalizeStoredLineItems(lineItems = []) {
        if (!Array.isArray(lineItems)) return [];

        return lineItems
            .map((lineItem, index) => {
                const label = normalizeText(lineItem?.label || lineItem?.key || `Item ${index + 1}`);
                const amount = roundMoney(lineItem?.amount);
                if (!label || amount <= 0) return null;
                return {
                    key: normalizeText(lineItem?.key || label).toLowerCase().replace(/[^a-z0-9]+/g, '-') || `item-${index + 1}`,
                    label,
                    amount,
                };
            })
            .filter(Boolean);
    }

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
        if (typeof paymentPrinting?.getCurrentYmd === 'function') {
            return paymentPrinting.getCurrentYmd();
        }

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
        if (typeof paymentPrinting?.toYmd === 'function') {
            return paymentPrinting.toYmd(value);
        }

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
        if (typeof paymentPrinting?.formatDate === 'function') {
            return paymentPrinting.formatDate(value, { emptyLabel: '-' });
        }

        const ymd = toYmd(value);
        if (!ymd) return '-';
        const d = new Date(ymd + 'T00:00:00');
        if (Number.isNaN(d.getTime())) return ymd;
        return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
    }

    function getBillingPeriod(payment = {}) {
        if (typeof paymentPrinting?.getBillingPeriod === 'function') {
            return paymentPrinting.getBillingPeriod(payment);
        }

        const billingYear = toNumber(payment?.billingYear, 0);
        const billingMonth = toNumber(payment?.billingMonth, 0);
        if (billingYear > 0 && billingMonth >= 1 && billingMonth <= 12) {
            return { year: billingYear, month: billingMonth };
        }

        const ymd = toYmd(payment?.dueDate || payment?.paidOn || payment?.createdAt || payment?.updatedAt);
        const match = ymd.match(/^(\d{4})-(\d{2})-/);
        return {
            year: match ? Number(match[1]) : 0,
            month: match ? Number(match[2]) : 0,
        };
    }

    function buildSingleLineItem(label, amount) {
        const safeLabel = normalizeText(label) || 'Payment';
        const safeAmount = roundMoney(amount);
        if (safeAmount <= 0) return [];

        return [{
            key: safeLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'payment',
            label: safeLabel,
            amount: safeAmount,
        }];
    }

    function buildPaymentMetadataForCreate(payload = {}) {
        const type = normalizeText(payload?.type) || 'Monthly Rent';
        const normalizedType = type.toLowerCase();
        let lineItems = normalizeStoredLineItems(payload?.lineItems);
        let amount = roundMoney(payload?.amount);
        const otherLabel = normalizeText(payload?.otherLabel);

        if (!lineItems.length) {
            if (normalizedType === 'other') {
                lineItems = buildSingleLineItem(otherLabel || 'Other', amount);
            } else {
                lineItems = buildSingleLineItem(type, amount);
            }
        }

        if (amount <= 0) {
            amount = roundMoney(lineItems.reduce((sum, item) => sum + roundMoney(item.amount), 0));
        }

        const billingPeriod = getBillingPeriod({
            billingYear: payload?.billingYear,
            billingMonth: payload?.billingMonth,
            dueDate: payload?.dueDate,
            paidOn: payload?.paidOn,
        });

        return {
            amount,
            lineItems,
            otherLabel,
            billingYear: billingPeriod.year,
            billingMonth: billingPeriod.month,
        };
    }

    function getPaymentDescription(payment = {}) {
        if (typeof paymentPrinting?.getPaymentDescription === 'function') {
            return paymentPrinting.getPaymentDescription(payment);
        }

        const items = Array.isArray(payment?.lineItems) ? payment.lineItems : [];
        return normalizeText(items[0]?.label || payment?.otherLabel || payment?.type) || 'Payment';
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

    function getErrorMessage(error) {
        if (typeof window.getFriendlyErrorMessage === 'function') {
            return window.getFriendlyErrorMessage(error, 'An unexpected error occurred. Please try again.');
        }
        return 'An unexpected error occurred. Please try again.';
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

    function getCachedAnnouncementRows() {
        const announcementState = window.QuartoAnnouncements || null;
        if (announcementState?.getCachedAnnouncements) {
            return announcementState.getCachedAnnouncements();
        }

        try {
            const parsed = JSON.parse(localStorage.getItem('quarto_announcements') || '[]');
            return Array.isArray(parsed) ? parsed : [];
        } catch (error) {
            console.warn('Could not read cached announcements:', error);
            return [];
        }
    }

    function setCachedAnnouncementRows(rows, detail = {}) {
        const announcementState = window.QuartoAnnouncements || null;
        const nextRows = Array.isArray(rows) ? rows : [];

        if (announcementState?.setCachedAnnouncements) {
            announcementState.setCachedAnnouncements(nextRows, detail);
            return nextRows;
        }

        try {
            localStorage.setItem('quarto_announcements', JSON.stringify(nextRows));
        } catch (error) {
            console.warn('Could not cache announcements locally:', error);
        }

        window.dispatchEvent(new CustomEvent('quarto:announcements-updated', {
            detail: {
                storageKey: 'quarto_announcements',
                count: nextRows.length,
                ...detail,
            },
        }));

        return nextRows;
    }

    function buildManualReminderCacheEntry(payload = {}, nowMs = Date.now()) {
        const timestampIso = new Date(nowMs).toISOString();
        return {
            ...payload,
            timestamp: timestampIso,
            createdAt: timestampIso,
        };
    }

    function cacheManualReminderAnnouncement(announcement = null) {
        const reminderId = normalizeText(announcement?.id);
        if (!reminderId) return;

        const announcementState = window.QuartoAnnouncements || null;
        const cached = getCachedAnnouncementRows();
        const nextRows = announcementState?.mergeAnnouncementRowsById
            ? announcementState.mergeAnnouncementRowsById([announcement], cached)
            : [announcement, ...cached.filter((item) => String(item?.id || '').trim() !== reminderId)];

        setCachedAnnouncementRows(nextRows, {
            source: 'admin-payment-reminder',
        });

        window.QuartoDataStore?.invalidate?.('managed_announcements');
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
            isAutomatedPaymentReminder: true,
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
                announcement: buildManualReminderCacheEntry(payload, nowMs),
            };
        });

        if (resultPayload?.announcement) {
            cacheManualReminderAnnouncement(resultPayload.announcement);
        }

        return resultPayload;
    }

    /* ── Payment Status Derivation ───────────────────────────────── */

    function derivePaymentStatus(payment) {
        const amountPaid = toNumber(payment?.amountPaid, 0);
        const amount = toNumber(payment?.amount, 0);
        const balance = Math.max(0, amount - amountPaid);
        const status = normalizeText(payment?.status).toLowerCase();

        if (status === 'paid' || balance <= 0) return 'Paid';

        const dueDate = toYmd(payment?.dueDate);
        const today = getCurrentYmd();
        const isOverdue = dueDate && dueDate < today;

        if (amountPaid > 0) {
            return isOverdue ? 'Overdue' : 'Pending';
        }

        return isOverdue ? 'Overdue' : 'Pending';
    }

    function getStatusLabel(payment) {
        const status = derivePaymentStatus(payment);
        const amountPaid = toNumber(payment?.amountPaid, 0);
        const amount = toNumber(payment?.amount, 0);
        const balance = Math.max(0, amount - amountPaid);

        if (status !== 'Paid' && amountPaid > 0) {
            return `${status} (Partial)`;
        }
        return status;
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
        const amountPaid = roundMoney(raw?.amountPaid ?? (normalizeText(raw?.status).toLowerCase() === 'paid' ? amount : 0));
        const balance = roundMoney(raw?.balance ?? Math.max(0, amount - amountPaid));

        const payment = {
            id: normalizeText(raw?.id || docId),
            tenantUid: normalizeText(raw?.tenantUid),
            tenantName: normalizeText(raw?.tenantName || raw?.tenant),
            tenantEmail: normalizeEmail(raw?.tenantEmail),
            room: normalizeText(raw?.room),
            roomReassignmentFrom: normalizeText(raw?.roomReassignmentFrom),
            roomReassignmentNote: normalizeText(raw?.roomReassignmentNote),
            type: normalizeText(raw?.type) || 'Monthly Rent',
            amount,
            amountPaid,
            balance,
            dueDate: toYmd(raw?.dueDate),
            paidOn: toYmd(raw?.paidOn),
            status: normalizeText(raw?.status) || 'Pending',
            method: normalizeText(raw?.method),
            referenceNumber: normalizeText(raw?.referenceNumber),
            notes: normalizeText(raw?.notes),
            lineItems: normalizeStoredLineItems(raw?.lineItems),
            otherLabel: normalizeText(raw?.otherLabel),
            billingYear: toNumber(raw?.billingYear, 0),
            billingMonth: toNumber(raw?.billingMonth, 0),
            receivedByUid: normalizeText(raw?.receivedByUid),
            receivedByName: normalizeText(raw?.receivedByName),
            createdAt: raw?.createdAt || null,
            updatedAt: raw?.updatedAt || null,
            manualReminderLastSentAtMs: toNumber(raw?.manualReminderLastSentAtMs, 0),
            manualReminderLastSentAt: raw?.manualReminderLastSentAt || null,
            manualReminderLastSentByUid: normalizeText(raw?.manualReminderLastSentByUid),
            manualReminderLastSentByName: normalizeText(raw?.manualReminderLastSentByName),
            manualReminderLastAnnouncementId: normalizeText(raw?.manualReminderLastAnnouncementId),
        };

        const billingPeriod = getBillingPeriod(payment);
        payment.billingYear = billingPeriod.year;
        payment.billingMonth = billingPeriod.month;
        return payment;
    }

    function hydratePaymentDoc(raw, docId = '') {
        const payment = normalizePaymentDoc(raw, docId);
        payment.status = derivePaymentStatus(payment);
        return payment;
    }

    function setAdminPaymentsLocalRows(rows) {
        pageState.payments = (Array.isArray(rows) ? rows : []).sort(comparePaymentRows);
        renderAll();
    }

    function insertOrReplaceAdminPaymentLocally(rawPayment = {}) {
        const paymentId = normalizeText(rawPayment?.id);
        if (!paymentId) return null;

        const hydrated = hydratePaymentDoc(rawPayment, paymentId);
        const lookups = buildReminderTenantLookups();
        const resolved = applyResolvedPaymentIdentity(hydrated, lookups);
        const existingIndex = pageState.payments.findIndex((payment) => String(payment?.id) === paymentId);
        const nextRows = [...pageState.payments];

        if (existingIndex >= 0) {
            nextRows[existingIndex] = {
                ...nextRows[existingIndex],
                ...resolved,
            };
        } else {
            nextRows.unshift(resolved);
        }

        setAdminPaymentsLocalRows(nextRows);
        return resolved;
    }

    /* ── Data Loading ────────────────────────────────────────────── */

    async function loadTenants() {
        if (!window.db) return [];
        const snap = await window.db.collection('managed_tenants').where('isDeleted', '==', false).orderBy('updatedAt', 'desc').limit(20).get();
        return snap.docs.map((doc) => normalizeTenantRecord(doc.data(), doc.id));
    }

    async function loadTenantProfiles() {
        if (!window.db) return [];
        try {
            const snap = await window.db.collection('tenants').where('isDeleted', '==', false).orderBy('updatedAt', 'desc').limit(20).get();
            return snap.docs.map((doc) => normalizeTenantRecord(doc.data(), doc.id));
        } catch (error) {
            console.warn('Could not load tenant profiles for payment name resolution:', error);
            return [];
        }
    }

    async function loadPayments() {
        if (!window.db) return [];
        const snap = await window.db.collection('managed_payments')
            .where('dueDate', '>=', '0000-01-01')
            .orderBy('dueDate', 'desc')
            .limit(20)
            .get();

        return snap.docs.map((doc) => {
            return hydratePaymentDoc(doc.data(), doc.id);
        }).sort(comparePaymentRows);
    }

    /* ── Rendering ───────────────────────────────────────────────── */

    function renderStats() {
        const payments = pageState.payments;
        const paid = payments.filter((p) => p.status === 'Paid');
        const pending = payments.filter((p) => p.status === 'Pending');
        const overdue = payments.filter((p) => p.status === 'Overdue');

        const totalRevenue = payments.reduce((sum, p) => sum + toNumber(p.amountPaid, 0), 0);
        const pendingAmount = pending.reduce((sum, p) => sum + toNumber(p.balance, 0), 0);
        const overdueAmount = overdue.reduce((sum, p) => sum + toNumber(p.balance, 0), 0);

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
            return `<button type="button" class="${className}" disabled title="${escapeHtml(title)}">${escapeHtml(buttonLabel)}</button>`;
        }

        return `<button type="button" class="${className}" onclick="window.sendManualPaymentReminder('${escapeHtml(payment.id)}')" title="${escapeHtml(title)}">${escapeHtml(buttonLabel)}</button>`;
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
                getPaymentDescription(payment),
                payment.type,
                payment.otherLabel,
                payment.status,
                payment.method,
                payment.dueDate,
                payment.paidOn,
            ].join(' ').toLowerCase();
            row.dataset.status = payment.status.toLowerCase();
            row.dataset.tenantUid = payment.tenantUid;

            const amountDisplay = payment.amountPaid > 0
                ? `<div style="font-size:13px; font-weight:600;">${formatCurrency(payment.amountPaid)} <span style="color:#64748b; font-weight:400; font-size:11px;">/ ${formatCurrency(payment.amount)}</span></div>`
                : formatCurrency(payment.amount);

            const statusLabel = getStatusLabel(payment);
            const statusTag = (payment.status !== 'Paid' && payment.amountPaid > 0)
                ? `<div style="font-size:10px; color:#0369a1; font-weight:700; text-transform:uppercase; margin-top:2px;">Initial Payment</div>`
                : '';

            row.innerHTML = `
                <td>${escapeHtml(payment.displayTenantName || payment.tenantName || '-')}</td>
                <td>${escapeHtml(payment.displayRoom || payment.room || '-')}</td>
                <td>${escapeHtml(getPaymentDescription(payment) || payment.type || '-')}</td>
                <td>${amountDisplay}</td>
                <td>${payment.dueDate || '-'}</td>
                <td>${payment.paidOn || '-'}</td>
                <td>
                    <span class="payment-status ${sc}">${escapeHtml(statusLabel)}</span>
                    ${statusTag}
                </td>
                <td class="actions">
                    <button class="btn btn-sm btn-info" onclick="window.viewPaymentDetails('${payment.id}')" title="View">View</button>
                    ${isPaid
                    ? `<button class="btn btn-sm btn-secondary" onclick="window.printPaymentReceipt('${payment.id}')" title="Print Receipt">Print Receipt</button>`
                    : '<button class="btn btn-sm btn-secondary" disabled title="Available after full payment is recorded">Print Receipt</button>'
                }
                    ${buildManualReminderButtonHtml(payment)}
                    ${isPaid
                    ? '<button class="btn btn-sm btn-success" disabled title="Already Paid">Paid</button>'
                    : `<button class="btn btn-sm btn-success" onclick="window.recordPaymentForCharge('${payment.id}')" title="Record Payment">Record Payment</button>`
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

    function bindAdminHistoryControls() {
        const printButton = document.getElementById('adminPrintPaymentHistoryBtn');

        if (printButton && !printButton.dataset.bound) {
            printButton.addEventListener('click', window.showAdminPaymentHistoryModal);
            printButton.dataset.bound = 'true';
        }
    }

    function getAdminHistoryTenantOptions() {
        return [...new Map(pageState.payments
            .map((payment) => [
                normalizeText(payment?.tenantUid),
                {
                    uid: normalizeText(payment?.tenantUid),
                    name: normalizeText(payment?.displayTenantName || payment?.tenantName) || 'Tenant',
                },
            ])
            .filter(([uid]) => uid)
        ).values()]
            .sort((left, right) => left.name.localeCompare(right.name));
    }

    function getAdminHistoryDefaultSelection() {
        const currentYear = Number(getCurrentYmd().slice(0, 4));
        const currentMonth = String(Number(getCurrentYmd().slice(5, 7)));
        const availableYears = typeof paymentPrinting?.collectAvailableBillingYears === 'function'
            ? paymentPrinting.collectAvailableBillingYears(pageState.payments, currentYear)
            : [currentYear];

        return {
            scope: 'all',
            tenantUid: '',
            year: String(availableYears[0] || currentYear),
            month: currentMonth,
        };
    }

    function getAdminHistoryPayments(selection = {}) {
        const filteredByPeriod = typeof paymentPrinting?.filterPaymentsByBillingPeriod === 'function'
            ? paymentPrinting.filterPaymentsByBillingPeriod(pageState.payments, selection)
            : [...pageState.payments];

        if (normalizeText(selection?.scope).toLowerCase() !== 'tenant') {
            return filteredByPeriod;
        }

        const tenantUid = normalizeText(selection?.tenantUid);
        return filteredByPeriod.filter((payment) => normalizeText(payment?.tenantUid) === tenantUid);
    }

    function buildAdminHistoryPreview(selection = {}) {
        const payments = getAdminHistoryPayments(selection).sort(comparePaymentRows);
        const selectedTenant = normalizeText(selection?.scope).toLowerCase() === 'tenant'
            ? getAdminHistoryTenantOptions().find((tenant) => tenant.uid === normalizeText(selection?.tenantUid)) || null
            : null;

        return {
            payments,
            periodLabel: paymentPrinting?.formatHistoryPeriodLabel
                ? paymentPrinting.formatHistoryPeriodLabel(selection.year, selection.month)
                : 'Selected Period',
            scopeLabel: normalizeText(selection?.scope).toLowerCase() === 'tenant' ? 'Selected Tenant' : 'All Tenants',
            selectedTenantName: selectedTenant?.name || '',
        };
    }

    window.showAdminPaymentHistoryModal = function () {
        if (!paymentPrinting) {
            notify('Printing is not available right now.', 'error');
            return;
        }
        if (typeof window.Modal !== 'function') {
            window.printAdminPaymentHistory();
            return;
        }

        const defaultSelection = getAdminHistoryDefaultSelection();
        const tenantOptions = getAdminHistoryTenantOptions();
        const currentYear = Number(getCurrentYmd().slice(0, 4));
        const availableYears = typeof paymentPrinting.collectAvailableBillingYears === 'function'
            ? paymentPrinting.collectAvailableBillingYears(pageState.payments, currentYear)
            : [currentYear];

        const modal = new Modal({
            title: 'Print Payment History',
            width: 'xlarge',
            confirmText: 'Print Payment History',
            cancelText: 'Cancel',
            content: `
                <div class="history-print-modal">
                    <div class="history-print-modal-grid">
                        <div class="history-print-form-panel">
                            <div class="history-print-panel-title">Filter Printed History</div>
                            <div class="history-print-panel-copy">Choose the billing scope and period, then review the preview before printing the payment history.</div>
                            <div class="history-print-field-stack">
                                <div class="history-print-field">
                                    <label for="adminHistoryModalScope">Scope</label>
                                    <select id="adminHistoryModalScope" class="history-filter-select">
                                        <option value="all">All Tenants</option>
                                        <option value="tenant">Selected Tenant</option>
                                    </select>
                                </div>
                                <div class="history-print-field" id="adminHistoryModalTenantField">
                                    <label for="adminHistoryModalTenant">Tenant</label>
                                    <select id="adminHistoryModalTenant" class="history-filter-select"></select>
                                </div>
                                <div class="history-print-field">
                                    <label for="adminHistoryModalYear">Billing Year</label>
                                    <select id="adminHistoryModalYear" class="history-filter-select"></select>
                                </div>
                                <div class="history-print-field">
                                    <label for="adminHistoryModalMonth">Billing Month</label>
                                    <select id="adminHistoryModalMonth" class="history-filter-select"></select>
                                </div>
                            </div>
                            <div class="history-print-helper-text">The preview updates automatically and shows the records that will be included in the printed history document.</div>
                        </div>
                        <div class="history-preview-panel">
                            <div id="adminHistoryPreviewBox"></div>
                        </div>
                    </div>
                </div>
            `,
            onConfirm: async () => {
                const selection = {
                    scope: normalizeText(document.getElementById('adminHistoryModalScope')?.value).toLowerCase() || 'all',
                    tenantUid: normalizeText(document.getElementById('adminHistoryModalTenant')?.value),
                    year: normalizeText(document.getElementById('adminHistoryModalYear')?.value) || defaultSelection.year,
                    month: normalizeText(document.getElementById('adminHistoryModalMonth')?.value) || 'all',
                };
                const preview = buildAdminHistoryPreview(selection);
                if (selection.scope === 'tenant' && !selection.tenantUid) {
                    notify('Please select a tenant before printing payment history.', 'warning');
                    return;
                }
                if (!preview.payments.length) {
                    notify('No payment history found for the selected filters.', 'warning');
                    return;
                }

                modal.close();
                await window.printAdminPaymentHistory(selection);
            },
        });

        modal.open();

        const scopeSelect = document.getElementById('adminHistoryModalScope');
        const tenantSelect = document.getElementById('adminHistoryModalTenant');
        const tenantField = document.getElementById('adminHistoryModalTenantField');
        const yearSelect = document.getElementById('adminHistoryModalYear');
        const monthSelect = document.getElementById('adminHistoryModalMonth');
        const previewBox = document.getElementById('adminHistoryPreviewBox');
        if (!scopeSelect || !tenantSelect || !tenantField || !yearSelect || !monthSelect || !previewBox) return;

        scopeSelect.value = defaultSelection.scope;
        yearSelect.innerHTML = availableYears
            .map((year) => `<option value="${escapeHtml(String(year))}">${escapeHtml(String(year))}</option>`)
            .join('');
        yearSelect.value = defaultSelection.year;

        monthSelect.innerHTML = `
            <option value="all">All Months</option>
            ${(paymentPrinting.MONTHS || []).map((month) =>
            `<option value="${escapeHtml(month.value)}">${escapeHtml(month.label)}</option>`
        ).join('')}
        `;
        monthSelect.value = defaultSelection.month;

        tenantSelect.innerHTML = `
            <option value="">Select tenant</option>
            ${tenantOptions.map((tenant) =>
            `<option value="${escapeHtml(tenant.uid)}">${escapeHtml(tenant.name)}</option>`
        ).join('')}
        `;

        const renderPreview = () => {
            const selection = {
                scope: normalizeText(scopeSelect.value).toLowerCase() || 'all',
                tenantUid: normalizeText(tenantSelect.value),
                year: normalizeText(yearSelect.value) || defaultSelection.year,
                month: normalizeText(monthSelect.value) || 'all',
            };
            tenantField.classList.toggle('is-hidden', selection.scope !== 'tenant');

            const preview = buildAdminHistoryPreview(selection);
            previewBox.innerHTML = paymentPrinting.buildPaymentHistoryPreviewHtml({
                payments: preview.payments,
                periodLabel: preview.periodLabel,
                scopeLabel: preview.scopeLabel,
                selectedTenantName: preview.selectedTenantName,
                showTenantColumn: selection.scope !== 'tenant',
                maxRows: 6,
            });
        };

        scopeSelect.addEventListener('change', renderPreview);
        tenantSelect.addEventListener('change', renderPreview);
        yearSelect.addEventListener('change', renderPreview);
        monthSelect.addEventListener('change', renderPreview);
        renderPreview();
    };

    window.printAdminPaymentHistory = async function (selection = getAdminHistoryDefaultSelection()) {
        if (!paymentPrinting) {
            notify('Printing is not available right now.', 'error');
            return;
        }

        if (selection.scope === 'tenant' && !selection.tenantUid) {
            notify('Please select a tenant before printing payment history.', 'warning');
            return;
        }

        const paymentsToPrint = getAdminHistoryPayments(selection).sort(comparePaymentRows);
        if (!paymentsToPrint.length) {
            notify('No payment history found for the selected filters.', 'warning');
            return;
        }

        const propertyInfo = await getPropertyInfoForReceipt();
        const preview = buildAdminHistoryPreview(selection);

        const html = paymentPrinting.buildPaymentHistoryHtml({
            payments: paymentsToPrint,
            propertyInfo,
            documentTitle: 'Payment History',
            periodLabel: preview.periodLabel,
            scopeLabel: preview.scopeLabel,
            selectedTenantName: preview.selectedTenantName,
            showTenantColumn: selection.scope !== 'tenant',
        });

        paymentPrinting.printHtmlDocument({
            title: 'Payment History',
            html,
            width: 980,
            height: 920,
        });
    };

    /* ── Refresh ─────────────────────────────────────────────────── */

    function setPaymentsRefreshButtonState(isLoading) {
        const refreshBtn = document.getElementById('refreshPaymentsBtn');
        if (!refreshBtn) return;

        refreshBtn.disabled = Boolean(isLoading);
        refreshBtn.classList.toggle('spinning', Boolean(isLoading));
        refreshBtn.classList.toggle('is-loading', Boolean(isLoading));
        refreshBtn.textContent = isLoading ? 'Refreshing...' : 'Refresh';
    }

    async function refresh() {
        setPaymentsRefreshButtonState(true);

        try {
            const [payments, tenants, tenantProfiles] = await Promise.all([
                loadPayments(),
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
            renderAll();
        } catch (error) {
            console.error('Failed to load payment data:', error);
            notify('Failed to load payment data.', 'error');
        } finally {
            setPaymentsRefreshButtonState(false);
        }
    }

    window.refreshPayments = refresh;
    window.refreshPaymentsV2 = refresh; // backward compat

    window.sendManualPaymentReminder = async function (paymentId) {
        try {
            const result = await sendManualReminderForPaymentId(paymentId);
            const payment = pageState.payments.find((item) => String(item?.id) === String(paymentId));
            
            if (payment) {
                payment.manualReminderLastSentAtMs = Date.now();
            }
            
            if (window.QuartoDataStore?.invalidate) {
                window.QuartoDataStore.invalidate('managed_payments');
            }
            
            renderAll();
            if (payment) {
                logRecentActivity({
                    type: 'payment_reminder_sent',
                    icon: '🔔',
                    text: `Sent payment reminder to ${normalizeText(payment.displayTenantName || payment.tenantName || 'Tenant')} (${formatCurrency(payment.amount)})`,
                });
            }
            void window.QuartoNotificationSound?.playPing?.({
                minIntervalMs: 250,
            });
            notify('Payment reminder sent to the tenant.', 'success');
            console.info('Manual payment reminder sent:', result);
            return result;
        } catch (error) {
            console.error('Manual payment reminder failed:', error);
            const rawMessage = String(error?.message || '').toLowerCase();
            const isCooldown = rawMessage.includes('cooldown');
            const safeMessage = isCooldown
                ? 'A reminder was already sent recently. Please wait before sending another one.'
                : getErrorMessage(error);
            notify(safeMessage, isCooldown ? 'info' : 'error');
            return null;
        }
    };

    /* ── Update Tenant Status ────────────────────────────────────── */

    async function updateTenantPaymentStatus(tenantUid) {
        if (!tenantUid || !window.db) return;

        try {
            // Guardrail: avoid unbounded reads. Determine status via bounded existence checks.
            let status = 'Paid';

            const overdueSnap = await window.db.collection('managed_payments')
                .where('tenantUid', '==', tenantUid)
                .where('status', '==', 'Overdue')
                .limit(1)
                .get();

            if (!overdueSnap.empty) {
                status = 'Overdue';
            } else {
                const pendingSnap = await window.db.collection('managed_payments')
                    .where('tenantUid', '==', tenantUid)
                    .where('status', '==', 'Pending')
                    .limit(1)
                    .get();

                if (!pendingSnap.empty) {
                    status = 'Pending';
                }
            }

            const snap = await window.db.collection('managed_tenants')
                .where('uid', '==', tenantUid).limit(5).get();
            const payload = {
                status,
                paymentStatus: status,
                updatedAt: getServerTimestamp(),
            };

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
        const paymentMetadata = buildPaymentMetadataForCreate(payload);

        batch.set(paymentRef, {
            id: paymentRef.id,
            tenantUid,
            tenantName: normalizeText(tenantSnapshot.tenantName),
            tenantEmail: normalizeEmail(tenantSnapshot.tenantEmail),
            room: normalizeText(roomSnapshot.room),
            roomReassignmentFrom: normalizeText(roomSnapshot.roomReassignmentFrom),
            roomReassignmentNote: normalizeText(roomSnapshot.roomReassignmentNote),
            type: normalizeText(payload?.type) || 'Monthly Rent',
            amount: paymentMetadata.amount,
            dueDate: normalizeText(payload?.dueDate),
            paidOn: normalizeText(payload?.paidOn),
            status: normalizeText(payload?.status) || 'Pending',
            method: normalizeText(payload?.method),
            referenceNumber: normalizeText(payload?.referenceNumber),
            notes: normalizeText(payload?.notes),
            lineItems: paymentMetadata.lineItems,
            otherLabel: paymentMetadata.otherLabel,
            billingYear: paymentMetadata.billingYear,
            billingMonth: paymentMetadata.billingMonth,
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
            amount: paymentMetadata.amount,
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

        function buildDynamicFieldsHtml(typeValue) {
            const normalizedType = normalizeText(typeValue).toLowerCase() || 'monthly rent';

            if (normalizedType === 'utilities') {
                return `
                    <div style="display:grid; gap:12px;">
                        <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
                            <div>
                                <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Room Rent</label>
                                <input type="number" id="addPaymentUtilityRoomRent" min="0" step="0.01" inputmode="decimal" data-nonnegative="1" value="0" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                            </div>
                            <div>
                                <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Water Service</label>
                                <input type="number" id="addPaymentUtilityWater" min="0" step="0.01" inputmode="decimal" data-nonnegative="1" value="0" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                            </div>
                        </div>
                        <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
                            <div>
                                <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Electricity Service</label>
                                <input type="number" id="addPaymentUtilityElectricity" min="0" step="0.01" inputmode="decimal" data-nonnegative="1" value="0" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                            </div>
                            <div>
                                <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Miscellaneous (Optional)</label>
                                <input type="number" id="addPaymentUtilityMisc" min="0" step="0.01" inputmode="decimal" data-nonnegative="1" value="0" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                            </div>
                        </div>
                        <div>
                            <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Total Amount</label>
                            <input type="text" id="addPaymentComputedAmount" readonly value="${formatCurrency(0)}" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px; background:#f8fafc; font-weight:700; color:#0f4c75;" />
                        </div>
                    </div>
                `;
            }

            if (normalizedType === 'other') {
                return `
                    <div style="display:grid; grid-template-columns:1.3fr 1fr; gap:10px;">
                        <div>
                            <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Description Label</label>
                            <input type="text" id="addPaymentOtherLabel" placeholder="e.g. Appliance Fee" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                        </div>
                        <div>
                            <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Amount</label>
                            <input type="number" id="addPaymentTypeAmount" min="0" step="0.01" inputmode="decimal" data-nonnegative="1" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                        </div>
                    </div>
                `;
            }

            const label = normalizedType === 'deposit' ? 'Deposit Amount' : 'Amount';
            return `
                <div>
                    <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">${escapeHtml(label)}</label>
                    <input type="number" id="addPaymentTypeAmount" min="0" step="0.01" inputmode="decimal" data-nonnegative="1" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                </div>
            `;
        }

        function syncUtilityTotal() {
            const total = roundMoney(
                toNumber(document.getElementById('addPaymentUtilityRoomRent')?.value, 0)
                + toNumber(document.getElementById('addPaymentUtilityWater')?.value, 0)
                + toNumber(document.getElementById('addPaymentUtilityElectricity')?.value, 0)
                + toNumber(document.getElementById('addPaymentUtilityMisc')?.value, 0)
            );
            const totalInput = document.getElementById('addPaymentComputedAmount');
            if (totalInput) totalInput.value = formatCurrency(total);
            return total;
        }

        function renderDynamicFields(typeValue) {
            const container = document.getElementById('addPaymentDynamicFields');
            if (!container) return;

            container.innerHTML = buildDynamicFieldsHtml(typeValue);
            if (normalizeText(typeValue).toLowerCase() === 'utilities') {
                [
                    'addPaymentUtilityRoomRent',
                    'addPaymentUtilityWater',
                    'addPaymentUtilityElectricity',
                    'addPaymentUtilityMisc',
                ].forEach((fieldId) => {
                    document.getElementById(fieldId)?.addEventListener('input', syncUtilityTotal);
                });
                syncUtilityTotal();
            }
        }

        function buildPaymentDraft() {
            const type = normalizeText(document.getElementById('addPaymentType')?.value) || 'Monthly Rent';
            const normalizedType = type.toLowerCase();

            if (normalizedType === 'utilities') {
                const roomRent = roundMoney(document.getElementById('addPaymentUtilityRoomRent')?.value);
                const water = roundMoney(document.getElementById('addPaymentUtilityWater')?.value);
                const electricity = roundMoney(document.getElementById('addPaymentUtilityElectricity')?.value);
                const misc = roundMoney(document.getElementById('addPaymentUtilityMisc')?.value);
                const lineItems = [
                    { key: 'room-rent', label: 'Room Rent', amount: roomRent },
                    { key: 'water-service', label: 'Water Service', amount: water },
                    { key: 'electricity-service', label: 'Electricity Service', amount: electricity },
                    { key: 'miscellaneous', label: 'Miscellaneous', amount: misc },
                ].filter((lineItem) => lineItem.amount > 0);

                if (!lineItems.length) {
                    notify('Enter at least one utility amount greater than zero.', 'error');
                    return null;
                }

                return {
                    type,
                    amount: roundMoney(lineItems.reduce((sum, item) => sum + item.amount, 0)),
                    lineItems,
                    otherLabel: '',
                };
            }

            if (normalizedType === 'other') {
                const otherLabel = normalizeText(document.getElementById('addPaymentOtherLabel')?.value);
                const amount = roundMoney(document.getElementById('addPaymentTypeAmount')?.value);

                if (!otherLabel) {
                    notify('Please enter a description label for Other payments.', 'error');
                    return null;
                }
                if (amount <= 0) {
                    notify('Amount must be greater than zero.', 'error');
                    return null;
                }

                return {
                    type,
                    amount,
                    lineItems: [{ key: 'other', label: otherLabel, amount }],
                    otherLabel,
                };
            }

            const amount = roundMoney(document.getElementById('addPaymentTypeAmount')?.value);
            if (amount <= 0) {
                notify('Amount must be greater than zero.', 'error');
                return null;
            }

            return {
                type,
                amount,
                lineItems: [{ key: type.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'payment', label: type, amount }],
                otherLabel: '',
            };
        }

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
                                ${PAYMENT_TYPE_OPTIONS.map((type) => `<option value="${escapeHtml(type)}">${escapeHtml(type)}</option>`).join('')}
                            </select>
                        </div>
                    </div>
                    <div id="addPaymentDynamicFields" style="display:grid; gap:12px;"></div>
                    <div>
                        <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Due Date</label>
                        <input type="date" id="addPaymentDueDate" value="${getCurrentYmd()}" required style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                    </div>
                    <div>
                        <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Notes</label>
                        <textarea id="addPaymentNotes" rows="3" placeholder="Optional — for admin reference only" style="width:100%; min-width:100%; max-width:100%; resize:vertical; border:1px solid #d1d5db; border-radius:8px; padding:10px;"></textarea>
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
                const dueDate = normalizeText(document.getElementById('addPaymentDueDate')?.value);
                const notes = normalizeText(document.getElementById('addPaymentNotes')?.value);
                const paymentDraft = buildPaymentDraft();

                if (!tenantUid) { notify('Please select a tenant.', 'error'); return; }
                if (!dueDate) { notify('Due date is required.', 'error'); return; }
                if (!paymentDraft) return;

                const confirmBtn = modal.overlay?.querySelector('.confirm-action');
                if (confirmBtn) { confirmBtn.disabled = true; confirmBtn.textContent = 'Saving...'; }

                try {
                    const today = getCurrentYmd();
                    const status = dueDate < today ? 'Overdue' : 'Pending';

                    const createdPayment = await createManagedPaymentEntry({
                        tenantUid,
                        tenantName: normalizeText(tenantName),
                        tenantEmail: '',
                        room,
                        type: paymentDraft.type,
                        amount: paymentDraft.amount,
                        dueDate,
                        paidOn: '',
                        status,
                        method: '',
                        referenceNumber: '',
                        notes,
                        lineItems: paymentDraft.lineItems,
                        otherLabel: paymentDraft.otherLabel,
                    });

                    window.QuartoState?.pushAdminRecentActivity?.({
                        type: 'payment_entry_added',
                        icon: '🧾',
                        text: `Added payment entry for ${normalizeText(tenantName || 'Tenant')} (${formatCurrency(roundMoney(createdPayment?.amount ?? paymentDraft.amount))})`,
                    });

                    await updateTenantPaymentStatus(tenantUid);
                    modal.close();
                    notify('Payment added successfully.', 'success');
                    if (createdPayment) {
                        insertOrReplaceAdminPaymentLocally({
                            ...createdPayment,
                            tenantUid,
                            tenantName: normalizeText(tenantName),
                            dueDate,
                            status,
                            lineItems: paymentDraft.lineItems,
                            otherLabel: paymentDraft.otherLabel,
                            updatedAt: new Date().toISOString(),
                        });
                    }

                    if (window.QuartoDataStore?.invalidate) {
                        window.QuartoDataStore.invalidate('managed_payments');
                        window.QuartoDataStore.invalidate('managed_tenants');
                    }

                } catch (error) {
                    console.error('Failed to add payment:', error);
                    notify(getErrorMessage(error), 'error');
                } finally {
                    if (confirmBtn) { confirmBtn.disabled = false; confirmBtn.textContent = 'Add Payment'; }
                }
            },
        });

        modal.open();
        renderDynamicFields('Monthly Rent');

        const tenantSelect = document.getElementById('addPaymentTenant');
        const roomInput = document.getElementById('addPaymentRoom');
        const typeSelect = document.getElementById('addPaymentType');

        if (tenantSelect && roomInput) {
            tenantSelect.addEventListener('change', () => {
                const selected = tenantSelect.selectedOptions?.[0];
                roomInput.value = selected?.dataset?.room || '';
            });
        }

        if (typeSelect) {
            typeSelect.addEventListener('change', () => {
                renderDynamicFields(typeSelect.value);
            });
        }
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
                        <div class="pvm-info-block" style="grid-column: span 2;"><span class="pvm-label">Total Amount Due</span><span class="pvm-amount" style="color:#0f172a;">${formatCurrency(payment.amount)}</span></div>
                        <div class="pvm-info-block"><span class="pvm-label">Amount Paid</span><span class="pvm-amount" style="color:#059669;">${formatCurrency(payment.amountPaid)}</span></div>
                        <div class="pvm-info-block"><span class="pvm-label">Remaining Balance</span><span class="pvm-amount" style="color:${payment.balance > 0 ? '#d97706' : '#059669'};">${formatCurrency(payment.balance)}</span></div>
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
        if (!paymentPrinting) {
            notify('Printing is not available right now.', 'error');
            return;
        }

        const ensuredReceipt = await ensurePaymentRoomReceiptSnapshot(paymentId);
        const payment = ensuredReceipt?.payment || pageState.payments.find((p) => p.id === paymentId);
        if (!payment) { notify('Payment record not found.', 'error'); return; }
        if (payment.status !== 'Paid') {
            notify('Receipt printing is only available for paid transactions.', 'warning');
            return;
        }

        const resolvedReceipt = ensuredReceipt?.receipt || resolvePaymentReceiptPresentation(payment);
        const propertyInfo = await getPropertyInfoForReceipt();
        const actor = payment.receivedByName
            ? { name: payment.receivedByName }
            : await getAdminActorInfo().catch(() => ({ name: '' }));
        const tenantName = payment.displayTenantName || payment.tenantName || 'Unknown Tenant';
        const html = paymentPrinting.buildPaymentReceiptHtml({
            payment,
            propertyInfo,
            tenantName,
            room: normalizeText(resolvedReceipt?.room || payment.room) || 'N/A',
            roomReassignmentNote: normalizeText(resolvedReceipt?.roomReassignmentNote || payment.roomReassignmentNote),
            receivedByName: normalizeText(payment.receivedByName || actor?.name),
            documentTitle: 'Payment Receipt',
        });

        paymentPrinting.printHtmlDocument({
            title: `Payment Receipt - ${tenantName}`,
            html,
            width: 920,
            height: 900,
        });
    };

    /* ── Record Payment ──────────────────────────────────────────── */

    window.recordPaymentForCharge = function (paymentId) {
        const payment = pageState.payments.find((p) => p.id === paymentId);
        if (!payment) { notify('Payment record not found.', 'error'); return; }

        if (payment.status === 'Paid') {
            notify('This payment is already paid.', 'info');
            return;
        }

        const modal = new Modal({
            title: 'Record Payment',
            width: 'small',
            content: `
                <div style="display:grid; gap:12px;">
                    <p style="margin:0; color:#374151;">Recording payment for <strong>${escapeHtml(payment.displayTenantName || payment.tenantName)}</strong>.</p>
                    <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:10px; display:grid; grid-template-columns:1fr 1fr; gap:8px;">
                        <div>
                            <label style="display:block; font-size:10px; color:#64748b; text-transform:uppercase; font-weight:700;">Total Due</label>
                            <div style="font-weight:700; color:#1e293b;">${formatCurrency(payment.amount)}</div>
                        </div>
                        <div>
                            <label style="display:block; font-size:10px; color:#64748b; text-transform:uppercase; font-weight:700;">Balance</label>
                            <div style="font-weight:700; color:#d97706;">${formatCurrency(payment.balance)}</div>
                        </div>
                    </div>
                    <div>
                        <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Amount Received</label>
                        <input type="number" id="markPaidAmount" value="${payment.balance}" min="0.01" max="${payment.balance}" step="0.01" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px; font-weight:700; font-size:16px;" />
                        <p style="margin:6px 0 0; font-size:12px; color:#64748b;">Enter the amount received. This can be full or partial payment.</p>
                    </div>
                    <div>
                        <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Paid On</label>
                        <input type="date" id="markPaidDate" value="${getCurrentYmd()}" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                    </div>
                    <div style="display:grid; grid-template-columns: 1fr 1fr; gap:10px;">
                        <div>
                            <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Method</label>
                            <select id="markPaidMethod" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;">
                                <option value="Cash" ${payment.method === 'Cash' ? 'selected' : ''}>Cash</option>
                                <option value="GCash" ${payment.method === 'GCash' ? 'selected' : ''}>GCash</option>
                                <option value="Bank" ${payment.method === 'Bank' ? 'selected' : ''}>Bank</option>
                                <option value="Other" ${payment.method === 'Other' ? 'selected' : ''}>Other</option>
                            </select>
                        </div>
                        <div>
                            <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Reference Number</label>
                            <input type="text" id="markPaidReferenceNumber" placeholder="Optional" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                        </div>
                    </div>
                    <div>
                        <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Note</label>
                        <textarea id="markPaidNote" rows="2" placeholder="Optional — will appear on the payment receipt" style="width:100%; min-width:100%; max-width:100%; resize:vertical; border:1px solid #d1d5db; border-radius:8px; padding:10px;"></textarea>
                    </div>
                </div>
            `,
            confirmText: 'Record Payment',
            cancelText: 'Cancel',
            onConfirm: async () => {
                const inputAmount = toNumber(document.getElementById('markPaidAmount')?.value, 0);
                const paidOn = normalizeText(document.getElementById('markPaidDate')?.value) || getCurrentYmd();
                const method = normalizeText(document.getElementById('markPaidMethod')?.value) || 'Cash';
                const referenceNumber = normalizeText(document.getElementById('markPaidReferenceNumber')?.value);
                const recordNote = normalizeText(document.getElementById('markPaidNote')?.value);
                const actor = await getAdminActorInfo().catch(() => ({ uid: '', name: '' }));

                if (inputAmount <= 0) { notify('Please enter a valid amount.', 'error'); return; }
                if (inputAmount > payment.balance + 0.01) { notify('Amount exceeds remaining balance.', 'error'); return; }

                const newAmountPaid = roundMoney(payment.amountPaid + inputAmount);
                const newBalance = roundMoney(payment.amount - newAmountPaid);
                const newStatus = newBalance <= 0 ? 'Paid' : 'Pending'; // User requested "still pending"

                const confirmBtn = modal.overlay?.querySelector('.confirm-action');
                if (confirmBtn) { confirmBtn.disabled = true; confirmBtn.textContent = 'Recording...'; }

                try {
                    const recordPaymentPayload = {
                        status: newStatus,
                        amountPaid: newAmountPaid,
                        balance: newBalance,
                        paidOn,
                        method,
                        receivedByUid: normalizeText(actor?.uid),
                        receivedByName: normalizeText(actor?.name),
                        updatedAt: getServerTimestamp(),
                    };
                    if (referenceNumber) { recordPaymentPayload.referenceNumber = referenceNumber; }
                    if (recordNote) { recordPaymentPayload.recordNote = recordNote; }

                    await window.db.collection('managed_payments').doc(paymentId).set(recordPaymentPayload, { merge: true });

                    await updateTenantPaymentStatus(payment.tenantUid);
                    logRecentActivity({
                        type: 'payment_marked_paid',
                        icon: '✅',
                        text: `Recorded payment of ${formatCurrency(inputAmount)} for ${normalizeText(payment.displayTenantName || payment.tenantName || 'Tenant')}. Remaining: ${formatCurrency(newBalance)}`,
                    });
                    modal.close();
                    notify('Payment recorded.', 'success');

                    // Semi-automated payment notification (fire-and-forget)
                    if (window.functions && paymentId) {
                        try {
                            const notifSettings = JSON.parse(localStorage.getItem('quarto_notification_settings') || '{}');
                            if (notifSettings.autoNotifyOnPayment !== false) {
                                const sendNotif = window.functions.httpsCallable('sendPaymentNotification');
                                sendNotif({
                                    tenantUid: payment.tenantUid,
                                    paymentId: paymentId,
                                    totalAmount: payment.amount,
                                    amountPaid: inputAmount,
                                    newTotalPaid: newAmountPaid,
                                    method: method,
                                    paidOn: paidOn,
                                    remainingBalance: newBalance,
                                    tenantStatus: newStatus,
                                    tenantEmail: payment.tenantEmail || '',
                                    referenceNumber: referenceNumber,
                                    recordNote: recordNote,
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

                    // Local state update for instant UI feedback
                    payment.amountPaid = newAmountPaid;
                    payment.balance = newBalance;
                    payment.status = newStatus;
                    payment.paidOn = paidOn;
                    payment.method = method;
                    payment.receivedByUid = normalizeText(actor?.uid);
                    payment.receivedByName = normalizeText(actor?.name);
                    if (referenceNumber) { payment.referenceNumber = referenceNumber; }
                    if (recordNote) { payment.recordNote = recordNote; }

                    if (window.QuartoDataStore?.invalidate) {
                        window.QuartoDataStore.invalidate('managed_payments');
                        window.QuartoDataStore.invalidate('managed_tenants');
                    }
                    renderAll();

                } catch (error) {
                    console.error('Failed to record payment:', error);
                    notify(getErrorMessage(error), 'error');
                } finally {
                    if (confirmBtn) { confirmBtn.disabled = false; confirmBtn.textContent = 'Record Payment'; }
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
                    // Local state update for instant UI feedback
                    pageState.payments = pageState.payments.filter((p) => p.id !== paymentId);

                    if (window.QuartoDataStore?.invalidate) {
                        window.QuartoDataStore.invalidate('managed_payments');
                        window.QuartoDataStore.invalidate('managed_tenants');
                    }
                    renderAll();

                } catch (error) {
                    console.error('Failed to delete payment:', error);
                    notify(getErrorMessage(error), 'error');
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
        bindAdminHistoryControls();
        await getAdminActorInfo().catch(() => null);
        await refresh();
    });

    window.injectAdminPaymentLocally = function (payment) {
        return insertOrReplaceAdminPaymentLocally(payment);
    };
})();
