document.addEventListener('DOMContentLoaded', () => {
    initStatusPage();
});

const tenantStatusState = window.QuartoState || null;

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

function formatDate(value) {
    const millis = toMillis(value);
    if (!millis) return 'N/A';

    try {
        return new Date(millis).toLocaleDateString('en-US', {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        });
    } catch {
        return 'N/A';
    }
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

    if (key === 'paid' || key === 'active') {
        return { label: 'Paid', className: 'badge-paid' };
    }
    if (key === 'overdue') {
        return { label: 'Overdue', className: 'badge-overdue' };
    }
    if (key === 'pending') {
        return { label: 'Pending', className: 'badge-pending' };
    }
    if (key === 'unpaid' || key === 'inactive' || key === 'no active lease') {
        return { label: 'Unpaid', className: 'badge-unpaid' };
    }

    return { label: 'Unpaid', className: 'badge-unpaid' };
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
        managedTenant?.checkin ||
        tenantProfile?.checkin ||
        managedTenant?.registrationDate ||
        tenantProfile?.registrationDate ||
        tenantProfile?.createdAt ||
        managedTenant?.createdAt ||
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
    setText('moveInDate', formatDate(moveInDate), 'N/A');

    const account = mapAccountStatus(accountStatus, hasTenantRecord);
    setBadge('accountStatus', account.label, account.className);

    const payment = mapPaymentStatus(paymentStatus);
    setBadge('paymentStatus', payment.label, payment.className);
}

function renderLoadingState() {
    setText('roomNumber', '...');
    setText('floor', '...');
    setText('moveInDate', '...');
    setBadge('accountStatus', 'Loading...', 'badge-pending');
    setBadge('paymentStatus', 'Loading...', 'badge-pending');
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
        moveInDate: cachedTenant.checkin || cachedTenant.registrationDate || null,
        accountStatus: approvalState || 'pending',
        paymentStatus: cachedTenant.status || cachedTenant.paymentStatus || 'unpaid',
        hasTenantRecord: Boolean(cachedTenant.uid || cachedTenant.email)
    });
}

async function loadTenantStatusFromFirestore(user) {
    const uid = normalizeText(user?.uid);
    const email = normalizeEmail(user?.email);

    const tenantRef = window.db.collection('tenants').doc(uid);
    const managedByUidRef = window.db.collection('managed_tenants').where('uid', '==', uid).limit(3);
    const fetches = [tenantRef.get(), managedByUidRef.get()];

    if (email) {
        fetches.push(window.db.collection('managed_tenants').where('email', '==', email).limit(3).get());
    }

    const [tenantSnap, managedUidSnap, managedEmailSnap] = await Promise.all(fetches);
    const tenantProfile = tenantSnap.exists ? (tenantSnap.data() || {}) : {};

    const managedCandidates = [
        ...(managedUidSnap?.docs || []).map((doc) => ({ ...(doc.data() || {}), _docId: doc.id })),
        ...(managedEmailSnap?.docs || []).map((doc) => ({ ...(doc.data() || {}), _docId: doc.id }))
    ];
    const managedTenant = pickManagedTenantRecord(managedCandidates);

    const roomNumber = resolveRoomNumber(managedTenant, tenantProfile);
    const floor = await fetchFloorByRoom(roomNumber);
    const moveInDate = resolveMoveInValue(managedTenant, tenantProfile);
    const paymentStatus = normalizeText(managedTenant?.status || managedTenant?.paymentStatus || '');
    const accountStatus = normalizeText(tenantProfile?.approvalState || managedTenant?.approvalState || '');

    renderStatus({
        roomNumber,
        floor,
        moveInDate,
        accountStatus,
        paymentStatus,
        hasTenantRecord: tenantSnap.exists || Boolean(managedTenant)
    });
}

async function initStatusPage() {
    renderLoadingState();

    if (!window.auth || !window.db) {
        renderFallbackFromCache(window.auth?.currentUser || null);
        return;
    }

    window.auth.onAuthStateChanged(async (user) => {
        if (!user) {
            window.location.href = '../auth/sign-in.html';
            return;
        }

        try {
            await loadTenantStatusFromFirestore(user);
        } catch (error) {
            console.error('Failed to load tenant status from Firestore:', error);
            renderFallbackFromCache(user);
        }
    });
}
