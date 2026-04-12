document.addEventListener('DOMContentLoaded', () => {
    initStatusPage();
});

const tenantStatusState = window.QuartoState || null;
const paymentStatusEngine = window.QuartoPaymentStatus || null;
const TENANT_TIME_ZONE = 'Asia/Manila';
let statusRealtimeUnsubs = [];

function normalizeEmail(value) {
    return String(value || '').trim().toLowerCase();
}

function normalizeText(value) {
    return String(value || '').trim();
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

async function fetchFloorByRoom(roomNumber) {
    const normalizedRoom = normalizeText(roomNumber);
    if (!normalizedRoom || !window.db) return '';

    const queries = [];
    const numericRoom = Number(normalizedRoom);

    if (Number.isFinite(numericRoom)) {
        queries.push(window.db.collection('rooms').where('roomNumber', '==', numericRoom).limit(1).get());
    }
    queries.push(window.db.collection('rooms').where('roomNumber', '==', normalizedRoom).limit(1).get());

    try {
        const snaps = await Promise.all(queries);
        for (const snap of snaps) {
            if (!snap.empty) {
                const doc = snap.docs[0];
                const floor = normalizeText(doc.data()?.floor);
                if (floor) return floor;
            }
        }
    } catch (error) {
        console.warn('Could not fetch room floor from Firestore:', error);
    }

    return '';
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
    (statusRealtimeUnsubs || []).forEach((unsubscribe) => {
        if (typeof unsubscribe === 'function') unsubscribe();
    });
    statusRealtimeUnsubs = [];
}

function subscribeTenantStatusRealtime(user) {
    const uid = normalizeText(user?.uid);

    if (!uid || !window.db?.collection) {
        renderFallbackFromCache(user);
        return;
    }

    const liveState = {
        tenantProfile: {},
        tenantExists: false,
        charges: [],
    };

    const renderLiveState = async () => {
        const roomNumber = resolveRoomNumber(null, liveState.tenantProfile);
        const floor = await fetchFloorByRoom(roomNumber);
        const moveInDate = resolveMoveInValue(null, liveState.tenantProfile);
        const todayYmd = paymentStatusEngine?.getCurrentYmdInTimezone
            ? paymentStatusEngine.getCurrentYmdInTimezone(TENANT_TIME_ZONE)
            : '';
        const billingSnapshot = paymentStatusEngine?.deriveTenantBillingSnapshot
            ? paymentStatusEngine.deriveTenantBillingSnapshot(liveState.tenantProfile || {}, liveState.charges || [], todayYmd, TENANT_TIME_ZONE)
            : { paymentStatus: derivePaymentStatusFromCharges(liveState.charges || []), downpaymentState: 'missing' };
        const paymentStatus = normalizeText(
            billingSnapshot?.paymentStatus
            || derivePaymentStatusFromCharges(liveState.charges || [])
            || 'no status'
        );
        const downpaymentStatus = normalizeText(
            billingSnapshot?.downpaymentState
            || liveState.tenantProfile?.downpaymentState
            || 'missing'
        );
        const accountStatus = normalizeText(liveState.tenantProfile?.approvalState || 'pending');

        renderStatus({
            roomNumber,
            floor,
            moveInDate,
            accountStatus,
            paymentStatus,
            downpaymentStatus,
            hasTenantRecord: Boolean(liveState.tenantExists)
        });
    };

    const tenantRef = window.db.collection('managed_tenants').doc(uid);
    const chargesByUidRef = window.db.collection('managed_payments').where('tenantUid', '==', uid).limit(200);

    let managedData = {};
    let baseData = {};

    // One-shot read for base tenant profile (layout.js already has a real-time listener on tenants/{uid})
    window.db.collection('tenants').doc(uid).get().then((snapshot) => {
        baseData = snapshot.exists ? (snapshot.data() || {}) : {};
        liveState.tenantProfile = { ...baseData, ...managedData };
        void renderLiveState();
    }).catch((error) => {
        console.warn('Base tenant profile one-shot read failed:', error);
    });

    const unsubTenant = tenantRef.onSnapshot((snapshot) => {
        liveState.tenantExists = snapshot.exists;
        managedData = snapshot.exists ? (snapshot.data() || {}) : {};
        liveState.tenantProfile = { ...baseData, ...managedData };
        void renderLiveState();
    }, (error) => {
        console.error('Managed tenant profile realtime listener failed:', error);
        renderFallbackFromCache(user);
    });

    const unsubCharges = chargesByUidRef.onSnapshot((snapshot) => {
        liveState.charges = (snapshot.docs || []).map((doc) => ({ id: doc.id, ...(doc.data() || {}) }));
        void renderLiveState();
    }, (error) => {
        console.error('Charges realtime listener failed:', error);
        renderFallbackFromCache(user);
    });

    statusRealtimeUnsubs = [unsubTenant, unsubCharges];
}

async function initStatusPage() {
    renderLoadingState();

    if (!window.auth || !window.db) {
        renderFallbackFromCache(window.auth?.currentUser || null);
        return;
    }

    window.auth.onAuthStateChanged(async (user) => {
        if (!user) {
            clearStatusSubscriptions();
            window.location.href = '../auth/sign-in.html';
            return;
        }

        try {
            clearStatusSubscriptions();
            subscribeTenantStatusRealtime(user);
        } catch (error) {
            console.error('Failed to load tenant status from Firestore:', error);
            renderFallbackFromCache(user);
        }
    });
}
