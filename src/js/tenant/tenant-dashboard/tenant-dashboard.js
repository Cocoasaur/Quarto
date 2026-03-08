/**
 * tenant-dashboard.js
 * V2 data flow:
 * 1) Auth user + approval check
 * 2) tenants/{uid} -> tenant profile
 * 3) charges (tenantUid) -> derived payment status + next due
 * 4) payments (tenantUid, Posted) -> recent payment events
 * 5) managed_payments (tenantUid) -> next due parity with My Payments page
 * 6) announcements cache -> dashboard feed
 */

document.addEventListener('DOMContentLoaded', () => {
    const checkFirebase = setInterval(() => {
        if (window.auth && window.db) {
            clearInterval(checkFirebase);
            initTenantDashboard();
        }
    }, 100);

    setTimeout(() => clearInterval(checkFirebase), 10000);
    bindDashboardDismissActions();
});

const dashboardState = window.QuartoState || null;
const paymentStatusEngine = window.QuartoPaymentStatus || null;
const TENANT_TIME_ZONE = 'Asia/Manila';
const DISMISSED_ANNOUNCEMENTS_KEY = 'quarto_tenant_dismissed_dashboard_announcements';
const DISMISSED_PAYMENTS_KEY = 'quarto_tenant_dismissed_dashboard_payments';

let currentTenantSession = null;
let cachedCharges = [];
let cachedPayments = [];
let cachedFlatPayments = [];
let cachedAnnouncements = [];
let billingRealtimeUnsubs = [];

function initTenantDashboard() {
    auth.onAuthStateChanged(async (user) => {
        if (!user) {
            clearBillingSubscriptions();
            dashboardState?.clearActiveSession?.();
            window.location.href = '../auth/sign-in.html';
            return;
        }

        clearBillingSubscriptions();

        currentTenantSession = {
            uid: user.uid,
            email: user.email,
        };

        const approval = dashboardState?.getApprovalState
            ? dashboardState.getApprovalState(user.uid, user.email)
            : 'pending';

        if (approval === 'rejected') {
            dashboardState?.clearActiveSession?.();
            auth.signOut().finally(() => {
                window.location.href = '../auth/sign-in.html';
            });
            return;
        }

        if (approval !== 'approved') {
            window.location.href = '../auth/waiting-approval.html';
            return;
        }

        if (!user.email) {
            showEmptyStates();
            return;
        }

        try {
            showLoadingStates();

            const [tenantData, announcements] = await Promise.all([
                fetchTenantData(user),
                fetchAnnouncements(),
            ]);

            dashboardState?.setActiveSession?.({
                uid: user.uid,
                email: user.email,
                role: 'tenant',
                firstName: tenantData?.firstName || '',
                lastName: tenantData?.lastName || '',
            });

            cachedAnnouncements = Array.isArray(announcements) ? announcements : [];

            populateRoomNumber(tenantData);
            populateAnnouncements();

            await subscribeRealtimeBilling(user, tenantData);
        } catch (error) {
            console.error('Error loading tenant dashboard:', error);
            showEmptyStates();
        }
    });
}

// =============================================
// DATA FETCHING
// =============================================

async function fetchTenantData(user) {
    const uid = String(user?.uid || '').trim();
    const email = normalizeEmail(user?.email);

    if (!uid) {
        return email ? { uid: '', email } : null;
    }

    try {
        const tenantSnap = await db.collection('tenants').doc(uid).get();
        if (tenantSnap.exists) {
            return {
                uid,
                email,
                ...(tenantSnap.data() || {}),
            };
        }
    } catch (error) {
        console.warn('Could not read tenant profile from tenants collection:', error);
    }

    const cachedSession = dashboardState?.getActiveSession?.() || {};
    return {
        uid,
        email,
        firstName: String(cachedSession.firstName || '').trim(),
        lastName: String(cachedSession.lastName || '').trim(),
    };
}

function normalizeChargeDoc(raw, id = '') {
    const amountDue = Math.max(0, Number(raw?.amountDue || 0));
    const amountPaid = Math.max(0, Number(raw?.amountPaid || 0));
    const balance = Math.max(0, Number(raw?.balance ?? (amountDue - amountPaid)));

    return {
        id: String(raw?.id || id || '').trim(),
        tenantUid: String(raw?.tenantUid || '').trim(),
        tenantId: raw?.tenantId ?? '',
        tenantEmail: normalizeEmail(raw?.tenantEmail),
        tenantName: String(raw?.tenantName || raw?.tenant || '').trim(),
        room: String(raw?.room || '').trim(),
        chargeType: String(raw?.chargeType || 'other').trim().toLowerCase(),
        billingPeriod: String(raw?.billingPeriod || '').trim(),
        dueDate: toYmd(raw?.dueDate),
        amountDue,
        amountPaid,
        balance,
        status: String(raw?.status || 'Pending').trim() || 'Pending',
    };
}

function normalizePaymentEventDoc(raw, id = '') {
    const totalAmount = Math.max(0, Number(raw?.totalAmount || raw?.amount || 0));
    const allocatedAmount = Math.max(0, Number(raw?.allocatedAmount ?? totalAmount));
    const unappliedAmount = Math.max(0, Number(raw?.unappliedAmount ?? (totalAmount - allocatedAmount)));

    return {
        id: String(raw?.id || id || '').trim(),
        tenantUid: String(raw?.tenantUid || '').trim(),
        tenantId: raw?.tenantId ?? '',
        tenantEmail: normalizeEmail(raw?.tenantEmail),
        tenantName: String(raw?.tenantName || raw?.tenant || '').trim(),
        room: String(raw?.room || '').trim(),
        totalAmount,
        allocatedAmount,
        unappliedAmount,
        method: String(raw?.method || 'Cash').trim() || 'Cash',
        referenceNumber: String(raw?.referenceNumber || '').trim(),
        paidOn: toYmd(raw?.paidOn),
        status: String(raw?.status || 'Posted').trim() || 'Posted',
        notes: String(raw?.notes || '').trim(),
        allocations: Array.isArray(raw?.allocations) ? raw.allocations : [],
    };
}

function normalizeFlatPaymentDoc(raw, id = '') {
    return {
        id: String(raw?.id || id || '').trim(),
        tenantUid: String(raw?.tenantUid || '').trim(),
        amount: Math.max(0, Number(raw?.amount || 0)),
        dueDate: toYmd(raw?.dueDate),
        paidOn: toYmd(raw?.paidOn),
        status: String(raw?.status || 'Pending').trim() || 'Pending',
        type: String(raw?.type || '').trim(),
        method: String(raw?.method || 'Cash').trim() || 'Cash',
    };
}

async function fetchCharges(user, tenantData) {
    if (!tenantData) return [];

    try {
        const snap = await db.collection('charges').where('tenantUid', '==', user.uid).get();
        const rows = snap.docs.map((doc) => normalizeChargeDoc(doc.data(), doc.id));
        return sortCharges(rows);
    } catch (error) {
        console.warn('Could not read charges for tenant dashboard:', error);
        return [];
    }
}

async function fetchPaymentEvents(user, tenantData) {
    if (!tenantData) return [];

    try {
        const snap = await db.collection('payments').where('tenantUid', '==', user.uid).get();
        const events = snap.docs
            .map((doc) => normalizePaymentEventDoc(doc.data(), doc.id))
            .filter((event) => String(event.status || '').toLowerCase() === 'posted');
        return sortPayments(events);
    } catch (error) {
        console.warn('Could not read payment events for tenant dashboard:', error);
        return [];
    }
}

async function fetchFlatPayments(user, tenantData) {
    if (!tenantData) return [];

    try {
        const snap = await db.collection('managed_payments').where('tenantUid', '==', user.uid).get();
        return snap.docs.map((doc) => normalizeFlatPaymentDoc(doc.data(), doc.id));
    } catch (error) {
        console.warn('Could not read flat payments for tenant dashboard:', error);
        return [];
    }
}

async function fetchAnnouncements() {
    const announcements = dashboardState?.parseJSON
        ? dashboardState.parseJSON(localStorage.getItem('quarto_announcements'), [])
        : (JSON.parse(localStorage.getItem('quarto_announcements')) || []);

    const user = window.auth?.currentUser;
    let tenantFullName = "";
    let tenantEmail = user?.email ? user.email.toLowerCase() : "";

    if (dashboardState?.getActiveSession) {
        const activeSession = dashboardState.getActiveSession() || {};
        tenantFullName = [activeSession.firstName, activeSession.lastName].filter(Boolean).join(' ').toLowerCase();
        if (!tenantEmail && activeSession.email) tenantEmail = activeSession.email.toLowerCase();
    }

    const filtered = (Array.isArray(announcements) ? announcements : []).filter((announcement) => {
        const recipient = String(announcement.recipient || '').toLowerCase();
        if (recipient.includes('@all')) return true;
        if (tenantFullName && recipient.includes(tenantFullName)) return true;
        if (tenantEmail && recipient.includes(tenantEmail)) return true;
        return false;
    });

    return filtered.sort((a, b) => (b.id || 0) - (a.id || 0));
}

function clearBillingSubscriptions() {
    (billingRealtimeUnsubs || []).forEach((unsubscribe) => {
        if (typeof unsubscribe === 'function') unsubscribe();
    });
    billingRealtimeUnsubs = [];
}

function renderBillingView(tenantData) {
    const summary = summarizeCharges(tenantData, cachedCharges, cachedFlatPayments);
    populateRoomNumber(tenantData, cachedCharges);
    populatePaymentStatus(summary, cachedPayments);
    populateNextDue(tenantData, summary, cachedPayments);
    populateRecentPayments();
}

async function subscribeRealtimeBilling(user, tenantData) {
    if (!window.db?.collection) {
        const [charges, paymentEvents, flatPayments] = await Promise.all([
            fetchCharges(user, tenantData),
            fetchPaymentEvents(user, tenantData),
            fetchFlatPayments(user, tenantData),
        ]);
        cachedCharges = Array.isArray(charges) ? charges : [];
        cachedPayments = Array.isArray(paymentEvents) ? paymentEvents : [];
        cachedFlatPayments = Array.isArray(flatPayments) ? flatPayments : [];
        renderBillingView(tenantData);
        return;
    }

    let chargesReady = false;
    let paymentsReady = false;
    let flatPaymentsReady = false;
    const maybeRender = () => {
        if (!chargesReady || !paymentsReady || !flatPaymentsReady) return;
        renderBillingView(tenantData);
    };

    const chargesRef = window.db.collection('charges').where('tenantUid', '==', user.uid);
    const paymentsRef = window.db.collection('payments').where('tenantUid', '==', user.uid);
    const flatPaymentsRef = window.db.collection('managed_payments').where('tenantUid', '==', user.uid);

    const unsubCharges = chargesRef.onSnapshot((snapshot) => {
        const rows = snapshot.docs.map((doc) => normalizeChargeDoc(doc.data(), doc.id));
        cachedCharges = sortCharges(rows);
        chargesReady = true;
        maybeRender();
    }, (error) => {
        console.warn('Tenant dashboard charges realtime listener failed:', error);
        cachedCharges = [];
        chargesReady = true;
        maybeRender();
    });

    const unsubPayments = paymentsRef.onSnapshot((snapshot) => {
        const events = snapshot.docs
            .map((doc) => normalizePaymentEventDoc(doc.data(), doc.id))
            .filter((event) => String(event.status || '').toLowerCase() === 'posted');
        cachedPayments = sortPayments(events);
        paymentsReady = true;
        maybeRender();
    }, (error) => {
        console.warn('Tenant dashboard payments realtime listener failed:', error);
        cachedPayments = [];
        paymentsReady = true;
        maybeRender();
    });

    const unsubFlatPayments = flatPaymentsRef.onSnapshot((snapshot) => {
        cachedFlatPayments = snapshot.docs.map((doc) => normalizeFlatPaymentDoc(doc.data(), doc.id));
        flatPaymentsReady = true;
        maybeRender();
    }, (error) => {
        console.warn('Tenant dashboard flat payments realtime listener failed:', error);
        cachedFlatPayments = [];
        flatPaymentsReady = true;
        maybeRender();
    });

    billingRealtimeUnsubs = [unsubCharges, unsubPayments, unsubFlatPayments];
}

// =============================================
// DASHBOARD POPULATION
// =============================================

function populateRoomNumber(tenantData, charges = []) {
    const el = document.getElementById('tenantRoomNumber');
    if (!el) return;

    const roomFromTenant = tenantData?.room ?? tenantData?.roomNumber ?? tenantData?.roomNo ?? '';
    const roomFromCharges = (Array.isArray(charges) ? charges : [])
        .map((charge) => String(charge?.room || '').trim())
        .find(Boolean) || '';
    const roomValue = roomFromTenant || roomFromCharges;
    el.textContent = roomValue || 'Not Assigned';
}

function summarizeFlatPayments(tenantData, flatPayments) {
    const rows = Array.isArray(flatPayments) ? flatPayments : [];
    const todayYmd = paymentStatusEngine?.getCurrentYmdInTimezone
        ? paymentStatusEngine.getCurrentYmdInTimezone(TENANT_TIME_ZONE)
        : '';

    if (paymentStatusEngine?.summarizeTenantPayments) {
        const summary = paymentStatusEngine.summarizeTenantPayments(
            rows,
            tenantData?.checkin || tenantData?.moveInDate || '',
            todayYmd,
            TENANT_TIME_ZONE
        );
        return {
            nextDue: summary?.nextDueDate || summary?.nearestOpenDueDate || '',
            lastPaidOn: summary?.lastPaidOn || '',
        };
    }

    const unpaid = rows.filter((row) => String(row?.status || '').toLowerCase() !== 'paid');
    const paid = rows.filter((row) => String(row?.status || '').toLowerCase() === 'paid');
    const nextDue = [...unpaid]
        .filter((row) => row?.dueDate)
        .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)))[0]?.dueDate || '';
    const lastPaidOn = [...paid]
        .filter((row) => row?.paidOn)
        .sort((a, b) => String(b.paidOn).localeCompare(String(a.paidOn)))[0]?.paidOn || '';

    return { nextDue, lastPaidOn };
}

function summarizeCharges(tenantData, charges, flatPayments = []) {
    const rows = Array.isArray(charges) ? charges : [];
    const flatSummary = summarizeFlatPayments(tenantData, flatPayments);
    if (paymentStatusEngine?.deriveTenantBillingSnapshot) {
        const todayYmd = paymentStatusEngine.getCurrentYmdInTimezone
            ? paymentStatusEngine.getCurrentYmdInTimezone(TENANT_TIME_ZONE)
            : '';
        const summary = paymentStatusEngine.deriveTenantBillingSnapshot(tenantData || {}, rows, todayYmd, TENANT_TIME_ZONE);
        const chargeNextDue = summary?.nextDueDate || summary?.nearestOpenDueDate || '';
        return {
            status: summary?.paymentStatus || summary?.status || 'Pending',
            downpaymentState: summary?.downpaymentState || 'Missing',
            nextDue: flatSummary.nextDue || chargeNextDue,
            openCount: Number(summary?.openCount || 0),
            lastPaidOn: flatSummary.lastPaidOn || '',
        };
    }

    const open = rows
        .filter((charge) => String(charge.status || '').toLowerCase() !== 'voided')
        .filter((charge) => Number(charge.balance || 0) > 0);

    const sortedOpen = [...open].sort((a, b) => String(a.dueDate || '9999-12-31').localeCompare(String(b.dueDate || '9999-12-31')));

    return {
        status: open.length > 0 ? 'Pending' : 'Paid',
        downpaymentState: open.length > 0 ? 'Pending' : 'Missing',
        nextDue: flatSummary.nextDue || sortedOpen[0]?.dueDate || '',
        openCount: open.length,
        lastPaidOn: flatSummary.lastPaidOn || '',
    };
}

function populatePaymentStatus(summary, paymentEvents) {
    const statusEl = document.getElementById('tenantPaymentStatus');

    if (statusEl) {
        statusEl.textContent = summary?.status || 'Pending';
    }
}

function populateNextDue(tenantData, summary, paymentEvents) {
    const dueEl = document.getElementById('tenantNextDue');
    const badgeEl = document.getElementById('tenantNextDueLastPayment');
    if (!dueEl) return;

    if (summary?.nextDue) {
        dueEl.textContent = formatDateLikeMyPayments(summary.nextDue);
    } else {
        dueEl.textContent = 'No Due Date';
    }

    const lastPaidOn = summary?.lastPaidOn || ((paymentEvents && paymentEvents.length > 0) ? paymentEvents[0].paidOn : '');
    if (badgeEl) {
        badgeEl.textContent = lastPaidOn
            ? `Last Payment: ${formatDate(lastPaidOn)}`
            : 'Last Payment: N/A';
    }
}

function getTenantDismissedSet(storageKey) {
    const tenantKey = String(currentTenantSession?.uid || currentTenantSession?.email || '').trim();
    if (!tenantKey || !dashboardState?.getTenantDismissedSet) return new Set();
    return dashboardState.getTenantDismissedSet(storageKey, tenantKey);
}

function saveTenantDismissedSet(storageKey, values) {
    const tenantKey = String(currentTenantSession?.uid || currentTenantSession?.email || '').trim();
    if (!tenantKey || !dashboardState?.saveTenantDismissedSet) return;
    dashboardState.saveTenantDismissedSet(storageKey, tenantKey, [...values]);
}

function getPaymentDismissId(payment) {
    if (payment?.id != null) return `payment:${payment.id}`;
    return `payment:${payment?.paidOn || payment?.tenantEmail || ''}`;
}

function getAnnouncementDismissId(announcement) {
    if (announcement?.id != null) return `announcement:${announcement.id}`;
    return `announcement:${announcement?.subject || ''}:${announcement?.scheduleDate || announcement?.timestamp || ''}`;
}

function populateRecentPayments() {
    const container = document.getElementById('recentPayments');
    if (!container) return;

    const dismissedSet = getTenantDismissedSet(DISMISSED_PAYMENTS_KEY);
    const visiblePayments = (cachedPayments || [])
        .filter((payment) => !dismissedSet.has(getPaymentDismissId(payment)))
        .slice(0, 5);

    if (visiblePayments.length === 0) {
        container.innerHTML = `
            <div class="empty-state">
                <span class="empty-icon">💳</span>
                <p>No recent payments to show.</p>
            </div>
        `;
        return;
    }

    container.innerHTML = visiblePayments.map((payment) => {
        const statusClass = String(payment.status || '').toLowerCase();
        const amount = Number(payment.totalAmount || 0).toLocaleString('en-PH', {
            style: 'currency',
            currency: 'PHP'
        });
        const date = formatDate(payment.paidOn);
        const method = payment.method || 'Cash';

        return `
            <div class="payment-item">
                <div class="payment-item-left">
                    <div class="payment-item-icon ${statusClass}">✅</div>
                    <div class="payment-item-details">
                        <span class="payment-item-type">Payment Received</span>
                        <span class="payment-item-date">${date} • ${method}</span>
                    </div>
                </div>
                <div class="payment-item-right">
                    <span class="payment-item-amount">${amount}</span>
                    <span class="payment-item-status ${statusClass}">${payment.status || 'Posted'}</span>
                </div>
                <button type="button" class="dismiss-item-btn" data-action="dismiss-payment" data-item-id="${getPaymentDismissId(payment)}" aria-label="Dismiss payment entry">✕</button>
            </div>
        `;
    }).join('');
}

function populateAnnouncements() {
    const container = document.getElementById('announcements');
    if (!container) return;

    const dismissedSet = getTenantDismissedSet(DISMISSED_ANNOUNCEMENTS_KEY);
    const visibleAnnouncements = (cachedAnnouncements || [])
        .filter((ann) => !dismissedSet.has(getAnnouncementDismissId(ann)))
        .slice(0, 5);

    if (visibleAnnouncements.length === 0) {
        container.innerHTML = `
            <div class="empty-state">
                <span class="empty-icon">📢</span>
                <p>No announcements at this time.</p>
            </div>
        `;
        return;
    }

    container.innerHTML = visibleAnnouncements.map((ann) => {
        const priorityClass = (ann.priority || '').toLowerCase();
        const typeClass = (ann.noticeType || '').toLowerCase();
        const date = formatDate(ann.scheduleDate || ann.timestamp);

        return `
            <div class="announcement-item ${priorityClass}">
                <button type="button" class="dismiss-item-btn" data-action="dismiss-announcement" data-item-id="${getAnnouncementDismissId(ann)}" aria-label="Dismiss announcement">✕</button>
                <div class="announcement-item-header">
                    <span class="announcement-type-badge ${typeClass}">${ann.noticeType || 'General'}</span>
                    <span class="announcement-date">${date}</span>
                </div>
                <h4 class="announcement-subject">${ann.subject || 'Announcement'}</h4>
                <p class="announcement-message">${ann.message || ''}</p>
            </div>
        `;
    }).join('');
}

function dismissDashboardItem(storageKey, itemId) {
    if (!itemId) return;
    const dismissedSet = getTenantDismissedSet(storageKey);
    dismissedSet.add(String(itemId));
    saveTenantDismissedSet(storageKey, dismissedSet);
}

function bindDashboardDismissActions() {
    const paymentsContainer = document.getElementById('recentPayments');
    const announcementsContainer = document.getElementById('announcements');

    paymentsContainer?.addEventListener('click', (event) => {
        const button = event.target.closest('[data-action="dismiss-payment"]');
        if (!button) return;

        dismissDashboardItem(DISMISSED_PAYMENTS_KEY, button.dataset.itemId);
        populateRecentPayments();
    });

    announcementsContainer?.addEventListener('click', (event) => {
        const button = event.target.closest('[data-action="dismiss-announcement"]');
        if (!button) return;

        dismissDashboardItem(DISMISSED_ANNOUNCEMENTS_KEY, button.dataset.itemId);
        populateAnnouncements();
    });
}

// =============================================
// UTILITIES
// =============================================

function formatDate(dateStr) {
    if (!dateStr) return 'N/A';

    const date = new Date(dateStr);
    if (Number.isNaN(date.getTime())) return dateStr;

    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const year = date.getFullYear();
    return `${month}/${day}/${year}`;
}

function formatDateLikeMyPayments(value) {
    const ymd = toYmd(value);
    if (!ymd) return 'N/A';

    const dateObj = new Date(`${ymd}T00:00:00`);
    if (Number.isNaN(dateObj.getTime())) return ymd;

    return dateObj.toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
    });
}

function normalizeEmail(value) {
    return String(value || '').trim().toLowerCase();
}

function toYmd(value) {
    if (!value) return '';

    if (typeof value === 'object' && typeof value.toDate === 'function') {
        const dateObj = value.toDate();
        if (Number.isNaN(dateObj.getTime())) return '';
        return dateObj.toISOString().split('T')[0];
    }

    const dateObj = new Date(value);
    if (Number.isNaN(dateObj.getTime())) return '';
    return dateObj.toISOString().split('T')[0];
}

function sortCharges(charges) {
    return [...(charges || [])].sort((a, b) => {
        const dueSort = String(a.dueDate || '9999-12-31').localeCompare(String(b.dueDate || '9999-12-31'));
        if (dueSort !== 0) return dueSort;
        return String(a.id || '').localeCompare(String(b.id || ''));
    });
}

function sortPayments(payments) {
    return [...(payments || [])].sort((a, b) => {
        const dateSort = String(b.paidOn || '').localeCompare(String(a.paidOn || ''));
        if (dateSort !== 0) return dateSort;
        return String(b.id || '').localeCompare(String(a.id || ''));
    });
}

function showLoadingStates() {
    const roomEl = document.getElementById('tenantRoomNumber');
    const statusEl = document.getElementById('tenantPaymentStatus');
    const dueEl = document.getElementById('tenantNextDue');
    const paymentsContainer = document.getElementById('recentPayments');
    const announcementsContainer = document.getElementById('announcements');

    if (roomEl) roomEl.textContent = '...';
    if (statusEl) statusEl.textContent = '...';
    if (dueEl) dueEl.textContent = '...';

    const loadingHtml = `
        <div class="loading-state">
            <div class="loading-spinner"></div>
            <p>Loading...</p>
        </div>
    `;

    if (paymentsContainer) paymentsContainer.innerHTML = loadingHtml;
    if (announcementsContainer) announcementsContainer.innerHTML = loadingHtml;
}

function showEmptyStates() {
    const roomEl = document.getElementById('tenantRoomNumber');
    const statusEl = document.getElementById('tenantPaymentStatus');
    const dueEl = document.getElementById('tenantNextDue');
    const lastPaymentDueEl = document.getElementById('tenantNextDueLastPayment');

    if (roomEl) roomEl.textContent = 'No Active Lease';
    if (statusEl) statusEl.textContent = 'No Active Lease';
    if (dueEl) dueEl.textContent = 'No Due Date';
    if (lastPaymentDueEl) lastPaymentDueEl.textContent = 'Last Payment: N/A';

    const paymentsContainer = document.getElementById('recentPayments');
    const announcementsContainer = document.getElementById('announcements');

    if (paymentsContainer) {
        paymentsContainer.innerHTML = `
            <div class="empty-state">
                <span class="empty-icon">💳</span>
                <p>No payments recorded yet.</p>
            </div>
        `;
    }

    if (announcementsContainer) {
        announcementsContainer.innerHTML = `
            <div class="empty-state">
                <span class="empty-icon">📢</span>
                <p>No announcements at this time.</p>
            </div>
        `;
    }
}
