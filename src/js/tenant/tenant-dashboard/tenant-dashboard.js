/**
 * tenant-dashboard.js
 * Active data flow:
 * 1) Auth user + approval check
 * 2) tenants/{uid} -> tenant profile
 * 3) managed_payments (tenantUid) -> derived payment status + admin-set next due
 * 4) managed_payments (tenantUid, Paid) -> recent payments
 * 5) announcements cache -> dashboard feed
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
const announcementState = window.QuartoAnnouncements || null;
const TENANT_TIME_ZONE = 'Asia/Manila';
const DISMISSED_ANNOUNCEMENTS_KEY = 'quarto_tenant_dismissed_dashboard_announcements';
const DISMISSED_PAYMENTS_KEY = 'quarto_tenant_dismissed_dashboard_payments';

let currentTenantSession = null;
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

            const tenantData = await fetchTenantData(user);

            dashboardState?.setActiveSession?.({
                uid: user.uid,
                email: user.email,
                role: 'tenant',
                firstName: tenantData?.firstName || '',
                lastName: tenantData?.lastName || '',
            });

            const announcements = await fetchAnnouncements({ user, tenantData });
            cachedAnnouncements = Array.isArray(announcements) ? announcements : [];

            populateRoomNumber(tenantData);
            populateAnnouncements();

            await subscribeRealtimeBilling(user, tenantData);
            subscribeToNotifications(user);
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

function normalizeFlatPaymentDoc(raw, id = '') {
    const amount = Math.max(0, Number(raw?.amount || 0));
    const payment = {
        id: String(raw?.id || id || '').trim(),
        tenantUid: String(raw?.tenantUid || '').trim(),
        tenantEmail: normalizeEmail(raw?.tenantEmail),
        tenantName: String(raw?.tenantName || raw?.tenant || '').trim(),
        room: String(raw?.room || '').trim(),
        amount,
        totalAmount: amount,
        dueDate: toYmd(raw?.dueDate),
        paidOn: toYmd(raw?.paidOn),
        status: String(raw?.status || 'Pending').trim() || 'Pending',
        type: String(raw?.type || '').trim(),
        method: String(raw?.method || 'Cash').trim() || 'Cash',
        referenceNumber: String(raw?.referenceNumber || '').trim(),
        notes: String(raw?.notes || '').trim(),
    };

    if (payment.status !== 'Paid' && typeof paymentStatusEngine?.derivePaymentStatus === 'function') {
        const todayYmd = typeof paymentStatusEngine?.getCurrentYmdInTimezone === 'function'
            ? paymentStatusEngine.getCurrentYmdInTimezone(TENANT_TIME_ZONE)
            : '';
        payment.status = paymentStatusEngine.derivePaymentStatus(payment, todayYmd, TENANT_TIME_ZONE);
    }

    return payment;
}

function buildRecentPayments(payments) {
    return sortPayments(
        (payments || []).filter((payment) => {
            return String(payment?.status || '').toLowerCase() === 'paid' && Boolean(payment?.paidOn);
        })
    );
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

async function fetchAnnouncements({ user = null, tenantData = null } = {}) {
    if (!announcementState?.getVisibleAnnouncementsForTenant) {
        return [];
    }

    const tenantContext = await announcementState.ensureTenantContextLoaded({
        user,
        tenantRecord: tenantData,
    });

    return announcementState.getVisibleAnnouncementsForTenant({
        announcements: announcementState.getCachedAnnouncements(),
        user,
        tenantContext,
    });
}

function clearBillingSubscriptions() {
    (billingRealtimeUnsubs || []).forEach((unsubscribe) => {
        if (typeof unsubscribe === 'function') unsubscribe();
    });
    billingRealtimeUnsubs = [];
}

// =============================================
// TENANT NOTIFICATIONS
// =============================================

let cachedNotifications = [];
let notifUnsubscribe = null;

function subscribeToNotifications(user) {
    if (!window.db?.collection || !user?.uid) return;

    if (typeof notifUnsubscribe === 'function') {
        notifUnsubscribe();
        notifUnsubscribe = null;
    }

    const notifRef = window.db.collection('tenant_notifications')
        .where('tenantUid', '==', user.uid)
        .orderBy('createdAt', 'desc')
        .limit(20);

    notifUnsubscribe = notifRef.onSnapshot((snapshot) => {
        cachedNotifications = snapshot.docs.map((doc) => {
            const data = doc.data() || {};
            return {
                id: doc.id,
                ...data,
                createdAt: data.createdAt?.toDate?.() ? data.createdAt.toDate().toISOString() : data.createdAt,
            };
        });
        populateNotifications();
    }, (error) => {
        console.warn('Tenant notifications listener failed:', error);
        cachedNotifications = [];
        populateNotifications();
    });
}

function getNotificationIcon(type) {
    const icons = {
        payment_confirmed: '✅',
        due_reminder: '⏰',
        overdue_notice: '🚨',
        general: '📢',
    };
    return icons[type] || '🔔';
}

function getNotificationTypeLabel(type) {
    const labels = {
        payment_confirmed: 'Payment Confirmed',
        due_reminder: 'Due Reminder',
        overdue_notice: 'Overdue Notice',
        general: 'General',
    };
    return labels[type] || 'Notification';
}

function getNotificationTypeClass(type) {
    const classes = {
        payment_confirmed: 'notif-payment',
        due_reminder: 'notif-reminder',
        overdue_notice: 'notif-overdue',
        general: 'notif-general',
    };
    return classes[type] || 'notif-general';
}

function populateNotifications() {
    const container = document.getElementById('tenantNotifications');
    const badge = document.getElementById('tenantNotifBadge');
    if (!container) return;

    const unreadCount = cachedNotifications.filter((n) => !n.read).length;
    if (badge) {
        badge.textContent = String(unreadCount);
        badge.style.display = unreadCount > 0 ? 'inline-flex' : 'none';
    }

    if (cachedNotifications.length === 0) {
        container.innerHTML = `
            <div class="empty-state">
                <span class="empty-icon">🔔</span>
                <p>No notifications at this time.</p>
            </div>
        `;
        return;
    }

    container.innerHTML = cachedNotifications.slice(0, 10).map((notif) => {
        const typeClass = getNotificationTypeClass(notif.type);
        const icon = getNotificationIcon(notif.type);
        const typeLabel = getNotificationTypeLabel(notif.type);
        const readClass = notif.read ? 'notif-read' : 'notif-unread';
        const date = formatDate(notif.createdAt);
        const emailBadge = notif.emailSent ? '<span class="notif-email-badge" title="Email sent">📧</span>' : '';

        return `
            <div class="notification-item ${typeClass} ${readClass}" data-notif-id="${notif.id}" data-notif-read="${notif.read}">
                <div class="notification-item-icon">${icon}</div>
                <div class="notification-item-content">
                    <div class="notification-item-header">
                        <span class="notification-type-badge ${typeClass}">${typeLabel}</span>
                        <span class="notification-date">${date}</span>
                        ${emailBadge}
                    </div>
                    <h4 class="notification-title">${notif.title || 'Notification'}</h4>
                    <p class="notification-message">${notif.message || ''}</p>
                </div>
            </div>
        `;
    }).join('');

    // Mark unread notifications as read on click
    container.querySelectorAll('.notif-unread').forEach((el) => {
        el.addEventListener('click', () => {
            const notifId = el.dataset.notifId;
            if (!notifId) return;
            el.classList.remove('notif-unread');
            el.classList.add('notif-read');

            // Mark read via Firestore directly (tenant has update permission for read/readAt)
            if (window.db) {
                window.db.collection('tenant_notifications').doc(notifId).update({
                    read: true,
                    readAt: firebase.firestore.FieldValue.serverTimestamp(),
                }).catch((err) => console.warn('Could not mark notification read:', err));
            }
        });
    });
}

function renderBillingView(tenantData) {
    const summary = summarizeFlatPayments(cachedFlatPayments);
    populateRoomNumber(tenantData);
    populatePaymentStatus(summary);
    populateNextDue(summary);
    populateRecentPayments();
}

async function subscribeRealtimeBilling(user, tenantData) {
    if (!window.db?.collection) {
        const flatPayments = await fetchFlatPayments(user, tenantData);
        cachedFlatPayments = Array.isArray(flatPayments) ? flatPayments : [];
        cachedPayments = buildRecentPayments(cachedFlatPayments);
        renderBillingView(tenantData);
        return;
    }

    const flatPaymentsRef = window.db.collection('managed_payments').where('tenantUid', '==', user.uid);

    const unsubFlatPayments = flatPaymentsRef.onSnapshot((snapshot) => {
        cachedFlatPayments = snapshot.docs.map((doc) => normalizeFlatPaymentDoc(doc.data(), doc.id));
        cachedPayments = buildRecentPayments(cachedFlatPayments);
        renderBillingView(tenantData);
    }, (error) => {
        console.warn('Tenant dashboard flat payments realtime listener failed:', error);
        cachedFlatPayments = [];
        cachedPayments = [];
        renderBillingView(tenantData);
    });

    billingRealtimeUnsubs = [unsubFlatPayments];
}

// =============================================
// DASHBOARD POPULATION
// =============================================

function populateRoomNumber(tenantData) {
    const el = document.getElementById('tenantRoomNumber');
    if (!el) return;

    const roomFromTenant = tenantData?.room ?? tenantData?.roomNumber ?? tenantData?.roomNo ?? '';
    const roomValue = String(roomFromTenant || '').trim();
    el.textContent = roomValue || 'Not Assigned';
}

function applyPaymentStatusCardTone(status) {
    const card = document.getElementById('tenantPaymentStatusCard');
    if (!card) return;

    const normalizedStatus = String(status || '').trim().toLowerCase();
    card.classList.remove('green', 'yellow', 'red');

    if (normalizedStatus === 'pending') {
        card.classList.add('yellow');
        return;
    }

    if (normalizedStatus === 'overdue') {
        card.classList.add('red');
        return;
    }

    card.classList.add('green');
}

function summarizeFlatPayments(flatPayments) {
    const rows = Array.isArray(flatPayments) ? flatPayments : [];
    if (rows.length === 0) {
        return {
            status: 'No Status',
            nextDue: '',
            lastPaidOn: '',
            openCount: 0,
        };
    }

    const todayYmd = paymentStatusEngine?.getCurrentYmdInTimezone
        ? paymentStatusEngine.getCurrentYmdInTimezone(TENANT_TIME_ZONE)
        : '';

    const unpaid = rows.filter((row) => String(row?.status || '').toLowerCase() !== 'paid');
    const paid = rows.filter((row) => String(row?.status || '').toLowerCase() === 'paid');
    const nextDue = [...unpaid]
        .filter((row) => row?.dueDate)
        .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)))[0]?.dueDate || '';
    const lastPaidOn = [...paid]
        .filter((row) => row?.paidOn)
        .sort((a, b) => String(b.paidOn).localeCompare(String(a.paidOn)))[0]?.paidOn || '';

    const hasOverdue = unpaid.some((row) => {
        const dueDate = String(row?.dueDate || '').trim();
        return dueDate && todayYmd && dueDate < todayYmd;
    });

    return {
        status: hasOverdue ? 'Overdue' : (unpaid.length > 0 ? 'Pending' : 'Paid'),
        nextDue,
        openCount: unpaid.length,
        lastPaidOn,
    };
}

function populatePaymentStatus(summary) {
    const statusEl = document.getElementById('tenantPaymentStatus');
    const statusText = summary?.status || 'No Status';

    if (statusEl) {
        statusEl.textContent = statusText;
    }

    applyPaymentStatusCardTone(statusText);
}

function populateNextDue(summary) {
    const dueEl = document.getElementById('tenantNextDue');
    const badgeEl = document.getElementById('tenantNextDueLastPayment');
    if (!dueEl) return;

    if (summary?.nextDue) {
        dueEl.textContent = formatDateLikeMyPayments(summary.nextDue);
    } else {
        dueEl.textContent = 'No due date set';
    }

    const lastPaidOn = summary?.lastPaidOn || '';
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
                    <span class="payment-item-status ${statusClass}">${payment.status || 'Paid'}</span>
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

    if (announcementState?.UPDATE_EVENT) {
        window.addEventListener(announcementState.UPDATE_EVENT, async () => {
            if (!currentTenantSession) return;
            cachedAnnouncements = await fetchAnnouncements({
                user: {
                    uid: currentTenantSession.uid,
                    email: currentTenantSession.email,
                },
            });
            populateAnnouncements();
        });
    }

    if (announcementState?.TENANT_CONTEXT_EVENT) {
        window.addEventListener(announcementState.TENANT_CONTEXT_EVENT, async () => {
            if (!currentTenantSession) return;
            cachedAnnouncements = await fetchAnnouncements({
                user: {
                    uid: currentTenantSession.uid,
                    email: currentTenantSession.email,
                },
            });
            populateAnnouncements();
        });
    }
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
    applyPaymentStatusCardTone('Paid');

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
    if (dueEl) dueEl.textContent = 'No due date set';
    if (lastPaymentDueEl) lastPaymentDueEl.textContent = 'Last Payment: N/A';
    applyPaymentStatusCardTone('No Active Lease');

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
