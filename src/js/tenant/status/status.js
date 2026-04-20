document.addEventListener('DOMContentLoaded', () => {
    initStatusPage();
    window.addEventListener('beforeunload', clearStatusPageSubscriptions);
    document.getElementById('refreshTenantStatusBtn')?.addEventListener('click', () => {
        const user = window.auth?.currentUser || null;
        if (!user) return;
        void refreshTenantStatusSnapshot(user, { force: true });
    });
});

const tenantStatusState = window.QuartoState || null;
const paymentStatusEngine = window.QuartoPaymentStatus || null;
const TENANT_TIME_ZONE = 'Asia/Manila';
const TENANT_SNAPSHOT_TTL_MS = 30000;
const TENANT_PROFILE_CACHE_PREFIX = 'quarto_tenant_profile_snapshot_';
const TENANT_PAYMENTS_CACHE_PREFIX = 'quarto_tenant_managed_payments_snapshot_';
const TENANT_MANAGED_PROFILE_CACHE_PREFIX = 'quarto_tenant_managed_profile_snapshot_';
const TENANT_ROOM_FLOOR_CACHE_PREFIX = 'quarto_tenant_room_floor_snapshot_';
let statusRealtimeUnsubs = [];
let statusAuthUnsubscribe = null;
let statusRefreshPromise = null;

function normalizeEmail(value) {
    return String(value || '').trim().toLowerCase();
}

function normalizeText(value) {
    return String(value || '').trim();
}

function serializeFirestoreValue(value) {
    if (value && typeof value.toDate === 'function') {
        const dateObj = value.toDate();
        return Number.isNaN(dateObj.getTime()) ? null : dateObj.toISOString();
    }

    if (Array.isArray(value)) {
        return value.map((entry) => serializeFirestoreValue(entry));
    }

    if (value && typeof value === 'object') {
        const next = {};
        Object.keys(value).forEach((key) => {
            next[key] = serializeFirestoreValue(value[key]);
        });
        return next;
    }

    return value;
}

function notifyStatus(message, type = 'info') {
    if (typeof window.showNotification === 'function') {
        window.showNotification(message, type);
        return;
    }
    console.log(String(message || ''));
}

function getSnapshotCacheKey(prefix, identity) {
    return `${prefix}${String(identity || '').trim()}`;
}

function readSnapshotCache(cacheKey, fallback) {
    if (!cacheKey) {
        return { fetchedAt: 0, value: fallback };
    }

    try {
        const parsed = JSON.parse(localStorage.getItem(cacheKey) || 'null');
        if (!parsed || typeof parsed !== 'object') {
            return { fetchedAt: 0, value: fallback };
        }
        return {
            fetchedAt: Number(parsed.fetchedAt) || 0,
            value: parsed.value === undefined ? fallback : parsed.value,
        };
    } catch {
        return { fetchedAt: 0, value: fallback };
    }
}

function isSnapshotCacheFresh(entry, ttlMs = TENANT_SNAPSHOT_TTL_MS) {
    return Boolean(entry?.fetchedAt) && (Date.now() - Number(entry.fetchedAt)) < ttlMs;
}

function saveSnapshotCache(cacheKey, value) {
    if (!cacheKey) return value;

    try {
        localStorage.setItem(cacheKey, JSON.stringify({
            fetchedAt: Date.now(),
            value,
        }));
    } catch (error) {
        console.warn(`Could not persist cache for ${cacheKey}:`, error);
    }

    return value;
}

async function fetchWithTTL({ cacheKey, fallback, fetcher, label, ttlMs = TENANT_SNAPSHOT_TTL_MS }) {
    const cached = readSnapshotCache(cacheKey, fallback);
    if (isSnapshotCacheFresh(cached, ttlMs)) {
        return cached.value;
    }

    if (typeof fetcher !== 'function') {
        return cached.value;
    }

    try {
        const value = await fetcher();
        return saveSnapshotCache(cacheKey, value ?? fallback);
    } catch (error) {
        console.warn(`Could not load ${label || cacheKey}. Using cached value if available.`, error);
        return cached.value;
    }
}

function toMillis(value) {
    if (!value) return 0;

    if (typeof value === 'object' && typeof value.toMillis === 'function') {
        return value.toMillis();
    }

    if (typeof value === 'object' && typeof value.toDate === 'function') {
        const dateObj = value.toDate();
        return Number.isNaN(dateObj.getTime()) ? 0 : dateObj.getTime();
    }

    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;

    const parsed = Date.parse(String(value));
    return Number.isNaN(parsed) ? 0 : parsed;
}

function formatDate(value, fallback = 'N/A') {
    const millis = toMillis(value);
    if (!millis) return fallback;

    try {
        return new Date(millis).toLocaleDateString('en-US', {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        });
    } catch {
        return fallback;
    }
}

function formatMoveInDate(value) {
    return formatDate(value, 'Not Set');
}

function setText(id, value, fallback = 'N/A') {
    const el = document.getElementById(id);
    if (!el) return;
    const text = normalizeText(value);
    el.textContent = text || fallback;
}

function setBadge(id, label, variant) {
    const el = document.getElementById(id);
    if (!el) return;

    el.textContent = label;
    el.className = `badge ${variant}`;
}

function mapAccountStatus(rawStatus, hasTenantRecord) {
    const key = String(rawStatus || '').trim().toLowerCase();

    if (key === 'approved' || key === 'active') {
        return { label: 'Active', className: 'badge-active' };
    }
    if (key === 'pending') {
        return { label: 'Pending', className: 'badge-pending' };
    }
    if (key === 'rejected') {
        return { label: 'Rejected', className: 'badge-rejected' };
    }

    if (hasTenantRecord) {
        return { label: 'Active', className: 'badge-active' };
    }
    return { label: 'Pending', className: 'badge-pending' };
}

function mapPaymentStatus(rawStatus) {
    const key = String(rawStatus || '').trim().toLowerCase();

    if (key === 'no status' || key === 'no_status' || key === 'no-status') {
        return { label: 'No Status', className: 'badge-no-status' };
    }
    if (key === 'paid' || key === 'active') {
        return { label: 'Paid', className: 'badge-paid' };
    }
    if (key === 'overdue') {
        return { label: 'Overdue', className: 'badge-overdue' };
    }
    if (key === 'pending') {
        return { label: 'Pending', className: 'badge-pending' };
    }
    if (key === 'partially paid' || key === 'partially_paid' || key === 'partially-paid') {
        return { label: 'Partially Paid', className: 'badge-partially-paid' };
    }
    if (key === 'unpaid' || key === 'inactive' || key === 'no active lease') {
        return { label: 'Pending', className: 'badge-pending' };
    }

    return { label: 'Pending', className: 'badge-pending' };
}

function mapDownpaymentStatus(rawStatus) {
    const key = String(rawStatus || '').trim().toLowerCase();
    if (key === 'paid' || key === 'exempt') {
        return { label: key === 'exempt' ? 'Exempt' : 'Paid', className: 'badge-paid' };
    }
    if (key === 'overdue') {
        return { label: 'Overdue', className: 'badge-overdue' };
    }
    if (key === 'partially paid' || key === 'partially_paid' || key === 'partially-paid') {
        return { label: 'Partially Paid', className: 'badge-partially-paid' };
    }
    if (key === 'missing') {
        return { label: 'Missing', className: 'badge-pending' };
    }
    return { label: 'Pending', className: 'badge-pending' };
}

function derivePaymentStatusFromCharges(rows) {
    const charges = Array.isArray(rows) ? rows : [];
    if (charges.length === 0) return 'no status';

    if (paymentStatusEngine?.deriveTenantStatus) {
        const todayYmd = paymentStatusEngine.getCurrentYmdInTimezone
            ? paymentStatusEngine.getCurrentYmdInTimezone(TENANT_TIME_ZONE)
            : '';
        return paymentStatusEngine.deriveTenantStatus(charges, todayYmd, TENANT_TIME_ZONE);
    }

    let hasOpenBalance = false;
    let hasOverdue = false;
    let hasPartial = false;

    charges.forEach((charge) => {
        const status = String(charge?.status || '').trim().toLowerCase();
        if (status === 'voided') return;

        const amountDue = Number(charge?.amountDue || 0);
        const amountPaid = Number(charge?.amountPaid || 0);
        const balance = Number(charge?.balance ?? (amountDue - amountPaid));
        if (!(balance > 0)) return;

        hasOpenBalance = true;
        if (status === 'overdue') hasOverdue = true;
        if (status === 'partially paid' || status === 'partially_paid') hasPartial = true;
    });

    if (!hasOpenBalance) return 'paid';
    if (hasOverdue) return 'overdue';
    if (hasPartial) return 'partially paid';
    return 'pending';
}

function getManagedSortScore(record) {
    if (!record) return 0;

    return Math.max(
        toMillis(record.updatedAt),
        toMillis(record.createdAt),
        toMillis(record.registrationDate),
        Number(record.id) || 0
    );
}

function pickManagedTenantRecord(rows) {
    const list = Array.isArray(rows) ? rows.filter(Boolean) : [];
    if (!list.length) return null;

    list.sort((a, b) => getManagedSortScore(b) - getManagedSortScore(a));
    return list[0] || null;
}

function resolveRoomNumber(managedTenant, tenantProfile) {
    return normalizeText(
        managedTenant?.room ||
        managedTenant?.roomNumber ||
        tenantProfile?.room ||
        tenantProfile?.roomNumber
    );
}

function resolveMoveInValue(managedTenant, tenantProfile) {
    return (
        managedTenant?.checkInDate ||
        tenantProfile?.checkInDate ||
        managedTenant?.checkIn ||
        tenantProfile?.checkIn ||
        managedTenant?.checkin ||
        tenantProfile?.checkin ||
        null
    );
}

async function fetchFloorByRoom(roomNumber, options = {}) {
    const normalizedRoom = normalizeText(roomNumber);
    if (!normalizedRoom || !window.db) return '';

    const force = options?.force === true;

    return fetchWithTTL({
        cacheKey: getSnapshotCacheKey(TENANT_ROOM_FLOOR_CACHE_PREFIX, normalizedRoom),
        fallback: '',
        label: 'room floor',
        ttlMs: force ? 0 : TENANT_SNAPSHOT_TTL_MS,
        fetcher: async () => {
            const queries = [];
            const numericRoom = Number(normalizedRoom);

            if (Number.isFinite(numericRoom)) {
                queries.push(window.db.collection('rooms').where('roomNumber', '==', numericRoom).limit(1).get());
            }
            queries.push(window.db.collection('rooms').where('roomNumber', '==', normalizedRoom).limit(1).get());

            const snaps = await Promise.all(queries);
            for (const snap of snaps) {
                if (!snap.empty) {
                    const doc = snap.docs[0];
                    const floor = normalizeText(doc.data()?.floor);
                    if (floor) return floor;
                }
            }

            return '';
        },
    });
}

function renderStatus({
    roomNumber = '',
    floor = '',
    moveInDate = null,
    accountStatus = '',
    paymentStatus = '',
    hasTenantRecord = false
}) {
    setText('roomNumber', roomNumber, 'Not Assigned');
    setText('floor', floor, 'N/A');
    setText('moveInDate', formatMoveInDate(moveInDate), 'Not Set');

    const account = mapAccountStatus(accountStatus, hasTenantRecord);
    // Suppress error if the specific element was removed natively from HTML
    const accountEl = document.getElementById('accountStatus');
    if (accountEl) setBadge('accountStatus', account.label, account.className);

    const payment = mapPaymentStatus(paymentStatus);
    setBadge('paymentStatus', payment.label, payment.className);
}

function renderLoadingState() {
    setText('roomNumber', '...');
    setText('floor', '...');
    setText('moveInDate', '...');
    const accountEl = document.getElementById('accountStatus');
    if (accountEl) setBadge('accountStatus', 'Loading...', 'badge-pending');
    setBadge('paymentStatus', 'Loading...', 'badge-pending');
    setBadge('downpaymentStatus', 'Loading...', 'badge-pending');
}

function renderFallbackFromCache(user) {
    const uid = normalizeText(user?.uid);
    const email = normalizeEmail(user?.email);
    const tenants = tenantStatusState?.getTenants ? tenantStatusState.getTenants() : [];

    const cachedTenant = tenants.find((row) => {
        const sameUid = normalizeText(row?.uid) === uid;
        const sameEmail = normalizeEmail(row?.email) === email;
        return sameUid || sameEmail;
    }) || {};

    const approvalState = tenantStatusState?.getApprovalState
        ? tenantStatusState.getApprovalState(uid, email)
        : '';

    renderStatus({
        roomNumber: cachedTenant.room || '',
        floor: '',
        moveInDate: cachedTenant.checkInDate || cachedTenant.checkIn || cachedTenant.checkin || null,
        accountStatus: approvalState || 'pending',
        paymentStatus: cachedTenant.status || cachedTenant.paymentStatus || 'no status',
        downpaymentStatus: cachedTenant.downpaymentState || 'missing',
        hasTenantRecord: Boolean(cachedTenant.uid || cachedTenant.email)
    });
}

function clearStatusSubscriptions() {
    statusRealtimeUnsubs = [];
}

function clearStatusPageSubscriptions() {
    clearStatusSubscriptions();
    if (typeof statusAuthUnsubscribe === 'function') {
        statusAuthUnsubscribe();
        statusAuthUnsubscribe = null;
    }
}

function setRefreshButtonState(isLoading) {
    const refreshBtn = document.getElementById('refreshTenantStatusBtn');
    if (!refreshBtn) return;

    refreshBtn.disabled = isLoading;
    refreshBtn.classList.toggle('is-loading', isLoading);
    refreshBtn.textContent = isLoading ? 'Refreshing...' : 'Refresh';
}

async function fetchTenantProfileSnapshot(user, options = {}) {
    const uid = normalizeText(user?.uid);
    const email = normalizeEmail(user?.email);
    const cachedProfile = tenantStatusState?.getTenantProfile?.(uid) || null;
    const session = tenantStatusState?.getActiveSession?.() || {};
    const force = options?.force === true;
    const fallback = {
        uid,
        email,
        ...(cachedProfile || {}),
        firstName: normalizeText(cachedProfile?.firstName || session?.firstName),
        lastName: normalizeText(cachedProfile?.lastName || session?.lastName),
    };

    if (!uid || !window.db?.collection) {
        return fallback;
    }

    return fetchWithTTL({
        cacheKey: getSnapshotCacheKey(TENANT_PROFILE_CACHE_PREFIX, uid),
        fallback,
        label: 'tenant profile',
        ttlMs: force ? 0 : TENANT_SNAPSHOT_TTL_MS,
        fetcher: async () => {
            const snapshot = await window.db.collection('tenants')
                .where('uid', '==', uid)
                .limit(1)
                .get();
            if (snapshot.empty) {
                return fallback;
            }

            const doc = snapshot.docs[0];

            const profile = {
                uid,
                email,
                ...serializeFirestoreValue(doc.data() || {}),
            };

            tenantStatusState?.upsertTenantProfile?.(uid, profile);
            return profile;
        },
    });
}

async function fetchManagedTenantSnapshot(uid, options = {}) {
    if (!uid || !window.db?.collection) {
        return null;
    }

    const force = options?.force === true;

    return fetchWithTTL({
        cacheKey: getSnapshotCacheKey(TENANT_MANAGED_PROFILE_CACHE_PREFIX, uid),
        fallback: null,
        label: 'managed tenant profile',
        ttlMs: force ? 0 : TENANT_SNAPSHOT_TTL_MS,
        fetcher: async () => {
            const snapshot = await window.db.collection('managed_tenants')
                .where('uid', '==', uid)
                .limit(1)
                .get();
            if (snapshot.empty) {
                return null;
            }

            const doc = snapshot.docs[0];

            return {
                id: doc.id,
                ...serializeFirestoreValue(doc.data() || {}),
            };
        },
    });
}

async function fetchManagedPaymentsSnapshot(uid, options = {}) {
    if (!uid || !window.db?.collection) {
        return [];
    }

    const force = options?.force === true;

    return fetchWithTTL({
        cacheKey: getSnapshotCacheKey(TENANT_PAYMENTS_CACHE_PREFIX, uid),
        fallback: [],
        label: 'tenant managed payments',
        ttlMs: force ? 0 : TENANT_SNAPSHOT_TTL_MS,
        fetcher: async () => {
            const snapshot = await window.db.collection('managed_payments')
                .where('tenantUid', '==', uid)
                .orderBy('dueDate', 'desc')
                .limit(20)
                .get();
            return snapshot.docs.map((doc) => ({
                id: doc.id,
                ...serializeFirestoreValue(doc.data() || {}),
            }));
        },
    });
}

async function loadTenantStatusSnapshot(user, options = {}) {
    const uid = normalizeText(user?.uid);
    if (!uid || !window.db?.collection) {
        renderFallbackFromCache(user);
        return;
    }

    const force = options?.force === true;

    const [managedData, baseData, charges] = await Promise.all([
        fetchManagedTenantSnapshot(uid, { force }),
        fetchTenantProfileSnapshot(user, { force }),
        fetchManagedPaymentsSnapshot(uid, { force }),
    ]);

    const tenantProfile = {
        ...(baseData || {}),
        ...(managedData || {}),
    };

    const roomNumber = resolveRoomNumber(managedData, tenantProfile);
    const floor = await fetchFloorByRoom(roomNumber, { force });
    const moveInDate = resolveMoveInValue(managedData, tenantProfile);
    const todayYmd = paymentStatusEngine?.getCurrentYmdInTimezone
        ? paymentStatusEngine.getCurrentYmdInTimezone(TENANT_TIME_ZONE)
        : '';
    const billingSnapshot = paymentStatusEngine?.deriveTenantBillingSnapshot
        ? paymentStatusEngine.deriveTenantBillingSnapshot(tenantProfile || {}, charges || [], todayYmd, TENANT_TIME_ZONE)
        : { paymentStatus: derivePaymentStatusFromCharges(charges || []), downpaymentState: 'missing' };
    const paymentStatus = normalizeText(
        billingSnapshot?.paymentStatus
        || derivePaymentStatusFromCharges(charges || [])
        || 'no status'
    );
    const downpaymentStatus = normalizeText(
        billingSnapshot?.downpaymentState
        || tenantProfile?.downpaymentState
        || 'missing'
    );
    const accountStatus = normalizeText(tenantProfile?.approvalState || 'pending');

    renderStatus({
        roomNumber,
        floor,
        moveInDate,
        accountStatus,
        paymentStatus,
        downpaymentStatus,
        hasTenantRecord: Boolean(managedData)
    });
}

async function refreshTenantStatusSnapshot(user, options = {}) {
    if (!user) return;
    if (statusRefreshPromise) return statusRefreshPromise;

    const force = options?.force === true;
    statusRefreshPromise = (async () => {
        setRefreshButtonState(true);

        try {
            await loadTenantStatusSnapshot(user, { force });
        } catch (error) {
            console.error('Failed to refresh tenant status:', error);
            notifyStatus('Could not refresh your status right now.', 'error');
            renderFallbackFromCache(user);
        } finally {
            setRefreshButtonState(false);
            statusRefreshPromise = null;
        }
    })();

    return statusRefreshPromise;
}

async function initStatusPage() {
    renderLoadingState();

    if (!window.auth || !window.db) {
        renderFallbackFromCache(window.auth?.currentUser || null);
        return;
    }

    statusAuthUnsubscribe = window.auth.onAuthStateChanged(async (user) => {
        if (!user) {
            clearStatusSubscriptions();
            window.location.href = '../auth/sign-in.html';
            return;
        }

        try {
            clearStatusSubscriptions();
            await refreshTenantStatusSnapshot(user);
        } catch (error) {
            console.error('Failed to load tenant status from Firestore:', error);
            renderFallbackFromCache(user);
        }
    });
}
