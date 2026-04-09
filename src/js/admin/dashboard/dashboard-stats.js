/**
 * dashboard-stats.js
 * Firestore-first admin dashboard loader:
 * - Stats cards
 * - Recent Activity
 * - Due Soon
 * - window.dashboardData for charts
 */

(function () {
    const TIME_ZONE = 'Asia/Manila';
    const DASHBOARD_CACHE_KEY = 'quarto_dashboard_v2_snapshot';
    const DASHBOARD_BASELINE_KEY = 'quarto_dashboard_stats';
    const RECENT_ACTIVITY_LIMIT = 20;
    const DUE_SOON_LIMIT = 12;
    const DUE_SOON_DAYS = 30;
    const REFRESH_INTERVAL_MS = 60000;
    const SNAPSHOT_MAX_AGE_MS = 5 * 60 * 1000;
    const TENANTS_CACHE_KEY = 'quarto_tenants';
    const TENANTS_CACHE_META_KEY = 'quarto_tenants_meta';
    const ROOMS_CACHE_KEY = 'quarto_rooms';
    const ROOMS_CACHE_META_KEY = 'quarto_rooms_meta';
    const MANAGED_PAYMENTS_CACHE_KEY = 'quarto_managed_payments';
    const MANAGED_PAYMENTS_CACHE_META_KEY = 'quarto_managed_payments_meta';
    const recentActivityState = window.QuartoState || null;
    const ADMIN_RECENT_ACTIVITY_KEY = recentActivityState?.KEYS?.ADMIN_RECENT_ACTIVITY || 'quarto_admin_recent_activity';
    const HIDDEN_AUDIT_LOGS_KEY = recentActivityState?.KEYS?.ADMIN_HIDDEN_AUDIT_LOGS || 'quarto_admin_hidden_audit_logs';

    let refreshPromise = null;
    let unsubscribeRecentActivity = null;

    function normalizeText(value) {
        return String(value || '').trim();
    }

    function normalizeEmail(value) {
        return normalizeText(value).toLowerCase();
    }

    function isPlainObject(value) {
        return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
    }

    function toNumber(value, fallback = 0) {
        const parsed = Number(String(value ?? '').replace(/,/g, '').trim());
        return Number.isFinite(parsed) ? parsed : fallback;
    }

    function pad2(value) {
        return String(value).padStart(2, '0');
    }

    function safeParseJSON(raw, fallback) {
        try {
            const parsed = JSON.parse(raw);
            return parsed ?? fallback;
        } catch {
            return fallback;
        }
    }

    function getYmdForDate(date, timeZone = TIME_ZONE) {
        if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
        const formatter = new Intl.DateTimeFormat('en-CA', {
            timeZone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
        });
        const parts = formatter.formatToParts(date);
        const year = parts.find((part) => part.type === 'year')?.value || '1970';
        const month = parts.find((part) => part.type === 'month')?.value || '01';
        const day = parts.find((part) => part.type === 'day')?.value || '01';
        return `${year}-${month}-${day}`;
    }

    function getCurrentYmdInTimezone() {
        return getYmdForDate(new Date(), TIME_ZONE);
    }

    function parseDate(value) {
        if (!value) return null;

        if (typeof value === 'object' && typeof value.toDate === 'function') {
            const dateObj = value.toDate();
            return Number.isNaN(dateObj?.getTime?.()) ? null : dateObj;
        }

        if (typeof value === 'object' && typeof value.seconds === 'number') {
            const dateObj = new Date(value.seconds * 1000);
            return Number.isNaN(dateObj.getTime()) ? null : dateObj;
        }

        if (value instanceof Date) {
            return Number.isNaN(value.getTime()) ? null : value;
        }

        const raw = normalizeText(value);
        if (!raw) return null;

        if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
            const [year, month, day] = raw.split('-').map((part) => Number(part));
            const dateObj = new Date(Date.UTC(year, month - 1, day));
            return Number.isNaN(dateObj.getTime()) ? null : dateObj;
        }

        const parsed = new Date(raw);
        return Number.isNaN(parsed.getTime()) ? null : parsed;
    }

    async function waitForAuthReady(timeoutMs = 4000) {
        if (!window.auth || typeof window.auth.onAuthStateChanged !== 'function') {
            return;
        }

        if (window.auth.currentUser) return;

        await new Promise((resolve) => {
            let settled = false;
            const finish = () => {
                if (settled) return;
                settled = true;
                resolve();
            };

            const timer = window.setTimeout(() => {
                if (typeof unsubscribe === 'function') unsubscribe();
                finish();
            }, timeoutMs);

            const unsubscribe = window.auth.onAuthStateChanged((user) => {
                if (user) {
                    window.clearTimeout(timer);
                    if (typeof unsubscribe === 'function') unsubscribe();
                    finish();
                }
            });
        });
    }

    function toMillis(value) {
        if (!value) return 0;

        if (typeof value === 'object' && typeof value.toMillis === 'function') {
            return value.toMillis();
        }

        const dateObj = parseDate(value);
        if (!dateObj) return 0;
        return dateObj.getTime();
    }

    function toYmd(value) {
        const dateObj = parseDate(value);
        if (!dateObj) return '';
        return getYmdForDate(dateObj, TIME_ZONE);
    }

    function addDaysToYmd(ymd, days) {
        const match = normalizeText(ymd).match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (!match) return '';
        const year = Number(match[1]);
        const month = Number(match[2]);
        const day = Number(match[3]);
        const dateObj = new Date(Date.UTC(year, month - 1, day));
        dateObj.setUTCDate(dateObj.getUTCDate() + Number(days || 0));
        return `${dateObj.getUTCFullYear()}-${pad2(dateObj.getUTCMonth() + 1)}-${pad2(dateObj.getUTCDate())}`;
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

    function formatDateShort(ymd) {
        const match = normalizeText(ymd).match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (!match) return 'No due date';
        const dateObj = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
        return new Intl.DateTimeFormat('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
            timeZone: 'UTC',
        }).format(dateObj);
    }

    function formatRelativeTime(msValue) {
        const millis = Number(msValue || 0);
        if (!Number.isFinite(millis) || millis <= 0) return 'Just now';

        const diffMs = Date.now() - millis;
        if (diffMs < 0) return 'Just now';

        const minutes = Math.floor(diffMs / 60000);
        if (minutes < 1) return 'Just now';
        if (minutes < 60) return `${minutes} min ago`;

        const hours = Math.floor(minutes / 60);
        if (hours < 24) return `${hours} hr ago`;

        const days = Math.floor(hours / 24);
        if (days < 7) return `${days} day${days > 1 ? 's' : ''} ago`;

        return formatDateShort(toYmd(new Date(millis)));
    }

    function toTitleCaseWords(value) {
        return normalizeText(value)
            .replace(/_/g, ' ')
            .toLowerCase()
            .replace(/\b\w/g, (ch) => ch.toUpperCase());
    }

    function normalizeRoomAvailability(value) {
        const raw = normalizeText(value).toLowerCase();
        if (raw === 'occupied') return 'Occupied';
        if (raw === 'maintenance' || raw === 'under maintenance') return 'Maintenance';
        if (raw === 'vacant' || raw === 'available') return 'Vacant';
        return 'Vacant';
    }

    function normalizeChargeStatus(value) {
        const raw = normalizeText(value).toLowerCase();
        if (raw === 'voided') return 'Voided';
        if (raw === 'paid') return 'Paid';
        if (raw === 'overdue') return 'Overdue';
        if (raw === 'partially paid' || raw === 'partially_paid') return 'Partially Paid';
        return 'Pending';
    }

    function normalizePaymentStatus(value) {
        const raw = normalizeText(value).toLowerCase();
        if (raw === 'voided') return 'Voided';
        if (raw === 'posted' || raw === 'paid') return 'Posted';
        return toTitleCaseWords(raw || 'posted');
    }

    function normalizeRoomKey(value) {
        return normalizeText(value).toLowerCase();
    }

    function normalizeTenantStatus(value) {
        const raw = normalizeText(value).toLowerCase();
        if (raw === 'active' || raw === 'approved' || raw === 'current') return 'Active';
        if (raw === 'inactive' || raw === 'past' || raw === 'deleted' || raw === 'moved_out') return 'Inactive';
        if (raw === 'pending') return 'Pending';
        return 'Active';
    }

    function normalizeTenantDoc(raw, id = '') {
        const data = isPlainObject(raw) ? raw : {};
        return {
            _docId: normalizeText(id),
            id: data.id ?? '',
            uid: normalizeText(data.uid),
            email: normalizeEmail(data.email),
            room: normalizeText(data.room || data.roomNumber),
            rent: toNumber(data.rent, 0),
            status: normalizeTenantStatus(data.status),
            paymentStatus: normalizePaymentStatus(data.paymentStatus),
            firstName: normalizeText(data.firstName),
            lastName: normalizeText(data.lastName),
            fullName: normalizeText(data.fullName),
            checkin: normalizeText(data.checkin || data.moveInDate).split('T')[0]
        };
    }

    function normalizeRoomDoc(raw, id = '') {
        const data = isPlainObject(raw) ? raw : {};
        const roomNumber = normalizeText(data.roomNumber ?? data.number);
        return {
            _docId: normalizeText(id),
            id: normalizeText(data.id || id),
            roomNumber: roomNumber || normalizeText(id),
            availability: normalizeRoomAvailability(data.availability ?? data.status),
            status: normalizeRoomAvailability(data.availability ?? data.status),
        };
    }

    function normalizeManagedPaymentDoc(raw, id = '') {
        const data = isPlainObject(raw) ? raw : {};
        const amount = Math.max(0, toNumber(data.amount, 0));
        return {
            _docId: normalizeText(id),
            id: normalizeText(data.id || id),
            tenantUid: normalizeText(data.tenantUid),
            tenantName: normalizeText(data.tenantName || data.tenant),
            tenantEmail: normalizeEmail(data.tenantEmail),
            room: normalizeText(data.room),
            type: normalizeText(data.type || 'Monthly Rent'),
            amount,
            dueDate: toYmd(data.dueDate),
            paidOn: toYmd(data.paidOn),
            status: normalizeText(data.status) || 'Pending',
            method: normalizeText(data.method || 'Cash'),
            createdAtMillis: toMillis(data.createdAt),
            updatedAtMillis: toMillis(data.updatedAt),
        };
    }

    function normalizePaymentDoc(raw, id = '') {
        const data = isPlainObject(raw) ? raw : {};
        const totalAmount = Math.max(0, toNumber(data.totalAmount, toNumber(data.amount, 0)));
        const paidOn = toYmd(data.paidOn || data.createdAt || data.updatedAt);
        const createdAtMillis = toMillis(data.createdAt);
        const updatedAtMillis = toMillis(data.updatedAt);
        const paidOnMillis = toMillis(data.paidOn);

        return {
            _docId: normalizeText(id),
            id: normalizeText(data.id || id),
            tenantUid: normalizeText(data.tenantUid),
            tenantId: data.tenantId ?? '',
            tenantName: normalizeText(data.tenantName || data.tenant),
            tenantEmail: normalizeEmail(data.tenantEmail),
            room: normalizeText(data.room),
            totalAmount,
            amount: totalAmount,
            paidOn,
            status: normalizePaymentStatus(data.status),
            method: normalizeText(data.method || 'Cash') || 'Cash',
            referenceNumber: normalizeText(data.referenceNumber),
            notes: normalizeText(data.notes),
            createdAtYmd: toYmd(data.createdAt),
            createdAtMillis,
            updatedAtMillis,
            sortMillis: paidOnMillis || updatedAtMillis || createdAtMillis || 0,
        };
    }

    function normalizeAuditDoc(raw, id = '') {
        const data = isPlainObject(raw) ? raw : {};
        return {
            _docId: normalizeText(id),
            id: normalizeText(data.id || id),
            action: normalizeText(data.action).toUpperCase(),
            entityType: normalizeText(data.entityType).toLowerCase(),
            entityId: normalizeText(data.entityId),
            actorUid: normalizeText(data.actorUid),
            tenantUid: normalizeText(data.tenantUid),
            reason: normalizeText(data.reason),
            before: isPlainObject(data.before) ? data.before : null,
            after: isPlainObject(data.after) ? data.after : null,
            createdAtMillis: toMillis(data.createdAt || data.updatedAt),
        };
    }

    function createEmptySnapshot() {
        return {
            tenants: [],
            rooms: [],
            managedPayments: [],
            payments: [],
            paymentAudit: [],
            fetchedAt: new Date().toISOString(),
        };
    }

    function normalizeSnapshot(raw) {
        const source = isPlainObject(raw) ? raw : {};
        return {
            tenants: Array.isArray(source.tenants) ? source.tenants.map((item, idx) => normalizeTenantDoc(item, String(item?._docId || idx))) : [],
            rooms: Array.isArray(source.rooms) ? source.rooms.map((item, idx) => normalizeRoomDoc(item, String(item?._docId || idx))) : [],
            managedPayments: Array.isArray(source.managedPayments) ? source.managedPayments.map((item, idx) => normalizeManagedPaymentDoc(item, String(item?._docId || idx))) : [],
            payments: Array.isArray(source.payments) ? source.payments.map((item, idx) => normalizePaymentDoc(item, String(item?._docId || idx))) : [],
            paymentAudit: Array.isArray(source.paymentAudit) ? source.paymentAudit.map((item, idx) => normalizeAuditDoc(item, String(item?._docId || idx))) : [],
            fetchedAt: normalizeText(source.fetchedAt) || new Date().toISOString(),
        };
    }

    function saveSnapshotToCache(snapshot) {
        try {
            localStorage.setItem(DASHBOARD_CACHE_KEY, JSON.stringify(snapshot));
        } catch (error) {
            console.warn('Failed to save dashboard snapshot cache:', error);
        }
    }

    function readSnapshotFromCache() {
        const raw = safeParseJSON(localStorage.getItem(DASHBOARD_CACHE_KEY), null);
        if (!raw) return null;
        return normalizeSnapshot(raw);
    }

    function readArrayCache(key) {
        const raw = safeParseJSON(localStorage.getItem(key), []);
        return Array.isArray(raw) ? raw : [];
    }

    function hasArrayCache(key) {
        return localStorage.getItem(key) !== null;
    }

    function getCacheAgeMs(metaKey) {
        const meta = safeParseJSON(localStorage.getItem(metaKey), {});
        const fetchedAt = normalizeText(meta?.fetchedAt);
        if (!fetchedAt) return Number.POSITIVE_INFINITY;
        const ageMs = Date.now() - new Date(fetchedAt).getTime();
        return Number.isFinite(ageMs) && ageMs >= 0 ? ageMs : Number.POSITIVE_INFINITY;
    }

    function sortManagedPayments(list) {
        list.sort((a, b) => {
            const left = normalizeText(a.dueDate || '9999-12-31');
            const right = normalizeText(b.dueDate || '9999-12-31');
            if (left !== right) return left.localeCompare(right);
            return normalizeText(a.id).localeCompare(normalizeText(b.id));
        });
    }

    function buildSnapshotFromArrayCaches(fetchedAt = '') {
        if (!hasArrayCache(TENANTS_CACHE_KEY) || !hasArrayCache(ROOMS_CACHE_KEY) || !hasArrayCache(MANAGED_PAYMENTS_CACHE_KEY)) {
            return null;
        }

        const snapshot = normalizeSnapshot({
            tenants: readArrayCache(TENANTS_CACHE_KEY),
            rooms: readArrayCache(ROOMS_CACHE_KEY),
            managedPayments: readArrayCache(MANAGED_PAYMENTS_CACHE_KEY),
            fetchedAt: normalizeText(fetchedAt) || new Date().toISOString(),
        });
        sortManagedPayments(snapshot.managedPayments);
        return snapshot;
    }

    function getSnapshotAgeMs(snapshot) {
        const fetchedAt = normalizeText(snapshot?.fetchedAt);
        if (!fetchedAt) return Number.POSITIVE_INFINITY;
        const ageMs = Date.now() - new Date(fetchedAt).getTime();
        return Number.isFinite(ageMs) && ageMs >= 0 ? ageMs : Number.POSITIVE_INFINITY;
    }

    function isSnapshotFresh(snapshot) {
        return getSnapshotAgeMs(snapshot) <= SNAPSHOT_MAX_AGE_MS;
    }

    function areSourceCachesFresh() {
        return getCacheAgeMs(TENANTS_CACHE_META_KEY) <= SNAPSHOT_MAX_AGE_MS
            && getCacheAgeMs(ROOMS_CACHE_META_KEY) <= SNAPSHOT_MAX_AGE_MS
            && getCacheAgeMs(MANAGED_PAYMENTS_CACHE_META_KEY) <= SNAPSHOT_MAX_AGE_MS;
    }

    function syncSnapshotFromArrayCaches() {
        const snapshot = buildSnapshotFromArrayCaches(new Date().toISOString());
        if (!snapshot) return false;
        saveSnapshotToCache(snapshot);
        return true;
    }

    async function fetchSnapshotFromFirestore() {
        if (!window.db) {
            throw new Error('Firestore is not initialized.');
        }

        await waitForAuthReady();

        const [tenantsSnap, roomsSnap, managedPaymentsSnap] = await Promise.all([
            window.db.collection('managed_tenants').get(),
            window.db.collection('rooms').get(),
            window.db.collection('managed_payments').get(),
        ]);

        const snapshot = normalizeSnapshot({
            tenants: tenantsSnap.docs.map((doc) => ({ _docId: doc.id, ...(doc.data() || {}) })),
            rooms: roomsSnap.docs.map((doc) => ({ _docId: doc.id, ...(doc.data() || {}) })),
            managedPayments: managedPaymentsSnap.docs.map((doc) => ({ _docId: doc.id, ...(doc.data() || {}) })),
            fetchedAt: new Date().toISOString(),
        });
        sortManagedPayments(snapshot.managedPayments);

        return snapshot;
    }

    async function loadDashboardSnapshot() {
        const cached = readSnapshotFromCache();

        if (cached && isSnapshotFresh(cached)) {
            return { snapshot: cached, source: 'cache', error: null };
        }

        if (!cached || areSourceCachesFresh()) {
            const cacheOnlySnapshot = buildSnapshotFromArrayCaches(new Date().toISOString());
            if (cacheOnlySnapshot) {
                saveSnapshotToCache(cacheOnlySnapshot);
                return { snapshot: cacheOnlySnapshot, source: 'cache', error: null };
            }
        }

        try {
            const snapshot = await fetchSnapshotFromFirestore();
            saveSnapshotToCache(snapshot);
            return { snapshot, source: 'firestore', error: null };
        } catch (error) {
            console.warn('Dashboard Firestore load failed. Using cache fallback if available.', error);
            const cacheOnlySnapshot = buildSnapshotFromArrayCaches(new Date().toISOString());
            if (cacheOnlySnapshot) {
                saveSnapshotToCache(cacheOnlySnapshot);
                return { snapshot: cacheOnlySnapshot, source: 'cache', error };
            }
            if (cached) return { snapshot: cached, source: 'cache', error };
            return { snapshot: createEmptySnapshot(), source: 'empty', error };
        }
    }

    function isCurrentTenantAssignment(tenant) {
        const normalized = normalizeText(tenant?.status || tenant?.paymentStatus).toLowerCase();
        return normalized !== 'past' && normalized !== 'inactive' && normalized !== 'deleted';
    }

    function isPostedPayment(payment) {
        const status = normalizeText(payment?.status).toLowerCase();
        return status === 'posted' || status === 'paid';
    }

    function isUnpaidManagedPayment(payment) {
        const status = normalizeText(payment?.status).toLowerCase();
        return status !== 'paid';
    }

    function computeCurrentStats(snapshot) {
        const tenants = Array.isArray(snapshot?.tenants) ? snapshot.tenants : [];
        const rooms = Array.isArray(snapshot?.rooms) ? snapshot.rooms : [];
        const managedPayments = Array.isArray(snapshot?.managedPayments) ? snapshot.managedPayments : [];
        const payments = Array.isArray(snapshot?.payments) ? snapshot.payments : [];
        const todayYmd = getCurrentYmdInTimezone();
        const monthKey = todayYmd.slice(0, 7);

        const activeTenantRoomSet = new Set(
            tenants
                .filter((tenant) => isCurrentTenantAssignment(tenant))
                .map((tenant) => normalizeRoomKey(tenant.room))
                .filter(Boolean)
        );

        let occupiedRooms = 0;
        let totalRooms = 0;

        if (rooms.length > 0) {
            occupiedRooms = rooms.filter((room) => {
                const byStatus = normalizeText(room.availability || room.status).toLowerCase() === 'occupied';
                const byAssignedTenant = activeTenantRoomSet.has(normalizeRoomKey(room.roomNumber));
                return byStatus || byAssignedTenant;
            }).length;
            totalRooms = rooms.length;
        } else {
            occupiedRooms = activeTenantRoomSet.size;
            totalRooms = occupiedRooms;
        }

        // Revenue from managed_payments that are paid this month
        const monthlyRevenue = managedPayments
            .filter((p) => normalizeText(p.status).toLowerCase() === 'paid')
            .filter((p) => {
                const month = normalizeText(p.paidOn).slice(0, 7);
                return month === monthKey;
            })
            .reduce((sum, p) => sum + toNumber(p.amount, 0), 0);

        const pendingPayments = managedPayments.filter((p) => isUnpaidManagedPayment(p)).length;
        const maintenanceIssues = rooms.filter((room) => {
            const status = normalizeText(room.availability || room.status).toLowerCase();
            return status === 'maintenance' || status === 'under maintenance';
        }).length;

        return {
            monthlyRevenue,
            occupiedRooms,
            totalRooms,
            pendingPayments,
            maintenanceIssues,
            timestamp: new Date().toISOString(),
        };
    }

    function calculatePercentageChange(previous, current) {
        if (previous === undefined || previous === null || Number.isNaN(Number(previous))) {
            return { text: 'New data', direction: 'neutral' };
        }

        if (Number(previous) === Number(current)) {
            return { text: '', direction: 'neutral' };
        }

        if (Number(previous) === 0) {
            if (Number(current) > 0) return { text: 'Increased', direction: 'increase' };
            return { text: '', direction: 'neutral' };
        }

        const percentage = ((Number(current) - Number(previous)) / Number(previous)) * 100;
        if (percentage > 0) {
            return { text: `Increased by ${percentage.toFixed(1)}%`, direction: 'increase' };
        }
        return { text: `Decreased by ${Math.abs(percentage).toFixed(1)}%`, direction: 'decrease' };
    }

    function updateStatCard(elementId, value, badgeInfo) {
        const valueEl = document.getElementById(elementId);
        const badgeEl = document.getElementById(`${elementId}Badge`);

        if (valueEl) valueEl.textContent = value;
        if (!badgeEl || !badgeInfo) return;

        const badgeText = normalizeText(badgeInfo.text);
        if (!badgeText) {
            badgeEl.textContent = '';
            badgeEl.className = 'stat-badge';
            badgeEl.style.display = 'none';
            return;
        }

        badgeEl.style.display = '';
        badgeEl.textContent = badgeText;
        badgeEl.className = 'stat-badge';

        if (badgeInfo.direction === 'increase') {
            badgeEl.classList.add('increased');
            return;
        }
        if (badgeInfo.direction === 'decrease') {
            badgeEl.classList.add('decreased');
            return;
        }
        badgeEl.classList.add('neutral');
    }

    function getTenantDisplayName(record) {
        const directName = normalizeText(record?.tenantName || record?.fullName);
        if (directName) return directName;

        const first = normalizeText(record?.firstName);
        const last = normalizeText(record?.lastName);
        const fromParts = `${first} ${last}`.trim();
        if (fromParts) return fromParts;

        const fromEmail = normalizeEmail(record?.tenantEmail || record?.email);
        if (fromEmail) return fromEmail;

        return 'Unknown Tenant';
    }

    function getActivityLabel(entry, paymentMap, chargeMap) {
        const action = normalizeText(entry?.action).toUpperCase();
        const payment = paymentMap.get(normalizeText(entry?.entityId));
        const charge = chargeMap.get(normalizeText(entry?.entityId));

        const tenantName = getTenantDisplayName(
            payment || charge || entry?.after || entry?.before || {}
        );
        const paymentAmount = toNumber(payment?.totalAmount, toNumber(entry?.after?.totalAmount, 0));
        const chargeAmount = toNumber(charge?.amountDue, toNumber(entry?.after?.amountDue, 0));
        const chargeDueDate = normalizeText(charge?.dueDate || entry?.after?.dueDate);
        const reason = normalizeText(entry?.reason || payment?.voidReason || charge?.voidReason);

        if (action === 'POST_PAYMENT') {
            return {
                icon: '💵',
                text: `Posted payment for ${tenantName} (${formatCurrency(paymentAmount)})`,
            };
        }

        if (action === 'VOID_PAYMENT') {
            const reasonPart = reason ? ` • Reason: ${reason}` : '';
            return {
                icon: '↩️',
                text: `Voided payment for ${tenantName}${reasonPart}`,
            };
        }

        if (action === 'CREATE_CHARGE') {
            const duePart = chargeDueDate ? ` • Due ${formatDateShort(chargeDueDate)}` : '';
            return {
                icon: '🧾',
                text: `Created charge for ${tenantName} (${formatCurrency(chargeAmount)})${duePart}`,
            };
        }

        if (action === 'VOID_CHARGE') {
            const reasonPart = reason ? ` • Reason: ${reason}` : '';
            return {
                icon: '🧹',
                text: `Voided charge for ${tenantName}${reasonPart}`,
            };
        }

        if (action === 'MIGRATION_WRITE') {
            return {
                icon: '🔁',
                text: `Migration write recorded for ${tenantName}`,
            };
        }

        return {
            icon: '📝',
            text: `${toTitleCaseWords(action || 'system_update')} for ${tenantName}`,
        };
    }

    function getRecentActivityRows() {
        const rows = recentActivityState?.getAdminRecentActivity
            ? recentActivityState.getAdminRecentActivity()
            : [];

        return (Array.isArray(rows) ? rows : [])
            .slice(0, RECENT_ACTIVITY_LIMIT)
            .map((entry) => ({
                id: normalizeText(entry?.id),
                icon: normalizeText(entry?.icon) || '📝',
                text: normalizeText(entry?.text) || 'Recent activity',
                time: formatRelativeTime(toMillis(entry?.createdAt)),
            }))
            .filter((entry) => entry.id && entry.text);
    }

    function renderRecentActivity() {
        const container = document.getElementById('recentActivityList');
        if (!container) return;

        const rows = getRecentActivityRows();

        if (rows.length === 0) {
            container.innerHTML = '<p class="activity-time">No recent activity yet.</p>';
            return;
        }

        container.innerHTML = rows.map((row) => `
            <div class="activity-item" data-activity-id="${escapeHtml(row.id)}">
                <div class="activity-icon">${escapeHtml(row.icon)}</div>
                <div class="activity-body">
                    <p class="activity-text">${escapeHtml(row.text)}</p>
                    <span class="activity-time">${escapeHtml(row.time)}</span>
                </div>
                <button type="button" class="activity-dismiss" data-activity-id="${escapeHtml(row.id)}" aria-label="Dismiss recent activity">&times;</button>
            </div>
        `).join('');
    }

    function getDueSoonBadgeClass(status) {
        const raw = normalizeText(status).toLowerCase();
        if (raw === 'overdue') return 'overdue';
        return 'pending';
    }

    function getInitials(name) {
        const parts = normalizeText(name).split(/\s+/).filter(Boolean);
        if (parts.length === 0) return '?';
        if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
        return `${parts[0][0] || ''}${parts[1][0] || ''}`.toUpperCase();
    }

    function formatChargeType(value) {
        return toTitleCaseWords(value || 'other');
    }

    function renderDueSoon(snapshot, todayYmd) {
        const container = document.getElementById('dueSoonList');
        if (!container) return;

        const horizonYmd = addDaysToYmd(todayYmd, DUE_SOON_DAYS);

        const rows = (snapshot.managedPayments || [])
            .filter((p) => isUnpaidManagedPayment(p))
            .filter((p) => normalizeText(p.dueDate))
            .filter((p) => normalizeText(p.dueDate) <= horizonYmd)
            .sort((a, b) => {
                const dueSort = normalizeText(a.dueDate).localeCompare(normalizeText(b.dueDate));
                if (dueSort !== 0) return dueSort;
                return normalizeText(a.id).localeCompare(normalizeText(b.id));
            })
            .slice(0, DUE_SOON_LIMIT);

        if (rows.length === 0) {
            container.innerHTML = '<p class="activity-time">No due-soon payments in the next 30 days.</p>';
            return;
        }

        container.innerHTML = rows.map((payment) => {
            const tenantName = getTenantDisplayName(payment);
            const amount = formatCurrency(toNumber(payment.amount, 0));
            const dueDateLabel = formatDateShort(payment.dueDate);
            const roomLabel = normalizeText(payment.room) ? ` • Room ${normalizeText(payment.room)}` : '';
            const sub = `${toTitleCaseWords(payment.type || 'Payment')} • Due ${dueDateLabel}${roomLabel}`;
            const dueDate = toYmd(payment.dueDate);
            const statusLabel = dueDate && dueDate < todayYmd ? 'Overdue' : 'Pending';
            const badgeClass = getDueSoonBadgeClass(statusLabel);

            return `
                <div class="due-item">
                    <div class="due-main">
                        <div class="due-avatar">${escapeHtml(getInitials(tenantName))}</div>
                        <div>
                            <p class="due-name">${escapeHtml(tenantName)}</p>
                            <p class="due-sub">${escapeHtml(sub)}</p>
                        </div>
                    </div>
                    <div class="due-status">
                        <span class="amount">${escapeHtml(amount)}</span>
                        <span class="status-badge ${escapeHtml(badgeClass)}">${escapeHtml(statusLabel)}</span>
                    </div>
                </div>
            `;
        }).join('');
    }

    function notifyDashboardExport(message, type = 'warning') {
        if (typeof window.showNotification === 'function') {
            window.showNotification(message, type);
            return;
        }

        console.warn(message);
    }

    async function handleDashboardExportReport() {
        const exportBtn = document.getElementById('dashboardExportReportBtn');
        const periodSelect = document.getElementById('dashboardReportPeriod');
        const periodKey = normalizeText(periodSelect?.value).toLowerCase() || 'month';

        if (typeof window.previewCombinedReport !== 'function') {
            notifyDashboardExport('Report preview is unavailable right now. Please refresh and try again.', 'error');
            return;
        }

        const originalText = exportBtn?.textContent || '';

        if (exportBtn) {
            exportBtn.disabled = true;
            exportBtn.textContent = 'Preparing...';
        }

        try {
            const previewWindow = await window.previewCombinedReport({ periodKey });
            if (!previewWindow) {
                notifyDashboardExport('Preview window was blocked. Please allow pop-ups and try again.', 'warning');
            }
        } catch (error) {
            console.error('Dashboard combined report preview failed:', error);
            notifyDashboardExport('Failed to prepare the combined report preview. Please try again.', 'error');
        } finally {
            if (exportBtn) {
                exportBtn.disabled = false;
                exportBtn.textContent = originalText || '⬇ Export Report';
            }
        }
    }

    function renderStatCards(currentStats, previousStats) {
        updateStatCard(
            'monthlyRevenue',
            formatCurrency(currentStats.monthlyRevenue),
            calculatePercentageChange(previousStats.monthlyRevenue, currentStats.monthlyRevenue)
        );

        const previousRatio = Number(previousStats.totalRooms || 0) > 0
            ? Number(previousStats.occupiedRooms || 0) / Number(previousStats.totalRooms || 1)
            : 0;
        const currentRatio = Number(currentStats.totalRooms || 0) > 0
            ? Number(currentStats.occupiedRooms || 0) / Number(currentStats.totalRooms || 1)
            : 0;

        updateStatCard(
            'roomsOccupied',
            `${currentStats.occupiedRooms}/${currentStats.totalRooms}`,
            calculatePercentageChange(previousRatio, currentRatio)
        );

        updateStatCard(
            'pendingPayments',
            String(currentStats.pendingPayments),
            calculatePercentageChange(previousStats.pendingPayments, currentStats.pendingPayments)
        );

        updateStatCard(
            'maintenanceIssues',
            String(currentStats.maintenanceIssues),
            calculatePercentageChange(previousStats.maintenanceIssues, currentStats.maintenanceIssues)
        );
    }

    async function updateDashboardStats() {
        const previousStats = safeParseJSON(localStorage.getItem(DASHBOARD_BASELINE_KEY), {}) || {};
        const { snapshot, source, error } = await loadDashboardSnapshot();
        const todayYmd = getCurrentYmdInTimezone();
        const currentStats = computeCurrentStats(snapshot);

        renderStatCards(currentStats, previousStats);
        renderRecentActivity();
        renderDueSoon(snapshot, todayYmd);

        window.dashboardData = {
            tenants: snapshot.tenants,
            rooms: snapshot.rooms,
            managedPayments: snapshot.managedPayments,
            payments: snapshot.payments,
            paymentAudit: snapshot.paymentAudit,
            source,
            fetchedAt: snapshot.fetchedAt,
        };

        if (typeof window.updateAllCharts === 'function') {
            window.updateAllCharts();
        }

        localStorage.setItem(DASHBOARD_BASELINE_KEY, JSON.stringify(currentStats));

        if (source !== 'firestore' && error) {
            console.warn('Dashboard rendered from cache/empty fallback due to Firestore error:', error);
        }
    }

    function refreshDashboard() {
        if (refreshPromise) return refreshPromise;

        const timeoutPromise = new Promise((_, reject) => {
            setTimeout(() => reject(new Error('TIMEOUT: updateDashboardStats took longer than 5 seconds! (Likely Firebase Auth or Firestore hung indefinitely)')), 5000);
        });

        refreshPromise = Promise.race([updateDashboardStats(), timeoutPromise])
            .catch((error) => {
                console.error('Failed to refresh dashboard stats:', error);
                const msg = document.createElement('div');
                msg.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(255,0,0,0.9);color:white;z-index:99999;padding:50px;font-size:18px;overflow:auto;';
                msg.innerHTML = `<h2>Dashboard Error Intercepted!</h2><p>${error.message}</p><pre>${error.stack}</pre>`;
                document.body.appendChild(msg);
            })
            .finally(() => {
                refreshPromise = null;
            });

        return refreshPromise;
    }

    window.updateDashboardStats = refreshDashboard;

    document.addEventListener('DOMContentLoaded', () => {
        if (recentActivityState?.subscribeAdminRecentActivity) {
            unsubscribeRecentActivity = recentActivityState.subscribeAdminRecentActivity();
        }

        document.getElementById('dashboardExportReportBtn')?.addEventListener('click', handleDashboardExportReport);

        document.getElementById('recentActivityList')?.addEventListener('click', (event) => {
            const dismissBtn = event.target.closest('.activity-dismiss');
            if (!dismissBtn) return;

            const activityId = dismissBtn.getAttribute('data-activity-id');
            if (!activityId || !recentActivityState?.dismissAdminRecentActivity) return;

            recentActivityState.dismissAdminRecentActivity(activityId);
            renderRecentActivity();
        });

        refreshDashboard();

        window.addEventListener('focus', () => {
            refreshDashboard();
        });

        window.addEventListener('storage', (event) => {
            if (event.key === ADMIN_RECENT_ACTIVITY_KEY || event.key === HIDDEN_AUDIT_LOGS_KEY) {
                renderRecentActivity();
                return;
            }

            if (event.key === TENANTS_CACHE_KEY || event.key === ROOMS_CACHE_KEY || event.key === MANAGED_PAYMENTS_CACHE_KEY) {
                if (syncSnapshotFromArrayCaches()) {
                    refreshDashboard();
                    return;
                }
            }

            if (event.key === DASHBOARD_CACHE_KEY || event.key === MANAGED_PAYMENTS_CACHE_KEY || event.key === 'quarto_payments') {
                refreshDashboard();
            }
        });

        if (recentActivityState?.ADMIN_RECENT_ACTIVITY_EVENT) {
            window.addEventListener(recentActivityState.ADMIN_RECENT_ACTIVITY_EVENT, renderRecentActivity);
        }

        window.addEventListener('beforeunload', () => {
            if (typeof unsubscribeRecentActivity === 'function') {
                unsubscribeRecentActivity();
                unsubscribeRecentActivity = null;
            }
        });

        window.setInterval(() => {
            refreshDashboard();
        }, REFRESH_INTERVAL_MS);
    });
})();
