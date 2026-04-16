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
    bindDashboardDismissActions();
    window.addEventListener('beforeunload', cleanupTenantDashboardLifecycle);

    if (window.auth && window.db) {
        initTenantDashboard();
        return;
    }

    dashboardBootstrapIntervalId = window.setInterval(() => {
        if (window.auth && window.db) {
            clearDashboardBootstrapWaiters();
            initTenantDashboard();
        }
    }, 100);

    dashboardBootstrapTimeoutId = window.setTimeout(clearDashboardBootstrapWaiters, 10000);
});

const dashboardState = window.QuartoState || null;
const paymentStatusEngine = window.QuartoPaymentStatus || null;
const announcementState = window.QuartoAnnouncements || null;
const TENANT_TIME_ZONE = 'Asia/Manila';
const DISMISSED_ANNOUNCEMENTS_KEY = 'quarto_tenant_dismissed_dashboard_announcements';
const DISMISSED_PAYMENTS_KEY = 'quarto_tenant_dismissed_dashboard_payments';
const TENANT_SNAPSHOT_TTL_MS = 60000;
const TENANT_PROFILE_CACHE_PREFIX = 'quarto_tenant_profile_snapshot_';
const TENANT_PAYMENTS_CACHE_PREFIX = 'quarto_tenant_managed_payments_snapshot_';
const TENANT_NOTIFICATIONS_CACHE_PREFIX = 'quarto_tenant_notifications_snapshot_';

let currentTenantSession = null;
let cachedPayments = [];
let cachedFlatPayments = [];
let cachedAnnouncements = [];
let billingRealtimeUnsubs = [];
let dashboardInitialized = false;
let dashboardAuthUnsubscribe = null;
let dashboardBootstrapIntervalId = null;
let dashboardBootstrapTimeoutId = null;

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

function clearDashboardBootstrapWaiters() {
    if (dashboardBootstrapIntervalId) {
        window.clearInterval(dashboardBootstrapIntervalId);
        dashboardBootstrapIntervalId = null;
    }
    if (dashboardBootstrapTimeoutId) {
        window.clearTimeout(dashboardBootstrapTimeoutId);
        dashboardBootstrapTimeoutId = null;
    }
}

function cleanupTenantDashboardLifecycle() {
    clearDashboardBootstrapWaiters();
    clearBillingSubscriptions();
    clearNotificationSubscription();
    currentTenantSession = null;

    if (typeof dashboardAuthUnsubscribe === 'function') {
        dashboardAuthUnsubscribe();
        dashboardAuthUnsubscribe = null;
    }
}

function initTenantDashboard() {
    if (dashboardInitialized || !window.auth?.onAuthStateChanged) return;
    dashboardInitialized = true;

    dashboardAuthUnsubscribe = window.auth.onAuthStateChanged(async (user) => {
        if (!user) {
            clearBillingSubscriptions();
            clearNotificationSubscription();
            dashboardState?.clearActiveSession?.();
            window.location.href = '../auth/sign-in.html';
            return;
        }

        clearBillingSubscriptions();
        clearNotificationSubscription();

        currentTenantSession = {
            uid: user.uid,
            email: user.email,
        };

        const approval = dashboardState?.getApprovalState
            ? dashboardState.getApprovalState(user.uid, user.email)
            : 'pending';

        if (approval === 'rejected') {
            dashboardState?.clearActiveSession?.();
            window.auth.signOut().finally(() => {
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

            await Promise.all([
                loadBillingSnapshot(user, tenantData),
                loadNotificationSnapshot(user),
            ]);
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
    const cachedProfile = dashboardState?.getTenantProfile?.(uid) || null;
    const cachedSession = dashboardState?.getActiveSession?.() || {};
    const fallback = {
        uid,
        email,
        ...(cachedProfile || {}),
        firstName: String(cachedProfile?.firstName || cachedSession.firstName || '').trim(),
        lastName: String(cachedProfile?.lastName || cachedSession.lastName || '').trim(),
    };

    if (!uid) {
        return email ? fallback : null;
    }

    return fetchWithTTL({
        cacheKey: getSnapshotCacheKey(TENANT_PROFILE_CACHE_PREFIX, uid),
        fallback,
        label: 'tenant profile',
        fetcher: async () => {
            const tenantSnap = await db.collection('tenants').doc(uid).get();
            if (!tenantSnap.exists) {
                return fallback;
            }

            const profile = {
                uid,
                email,
                ...serializeFirestoreValue(tenantSnap.data() || {}),
            };

            dashboardState?.upsertTenantProfile?.(uid, profile);
            return profile;
        },
    });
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

    const rows = await fetchWithTTL({
        cacheKey: getSnapshotCacheKey(TENANT_PAYMENTS_CACHE_PREFIX, user.uid),
        fallback: [],
        label: 'tenant managed payments',
        fetcher: async () => {
            const snap = await db.collection('managed_payments').where('tenantUid', '==', user.uid).get();
            return snap.docs.map((doc) => ({
                id: doc.id,
                ...serializeFirestoreValue(doc.data() || {}),
            }));
        },
    });

    return (Array.isArray(rows) ? rows : []).map((row) => normalizeFlatPaymentDoc(row, row.id));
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
    billingRealtimeUnsubs = [];
    cachedFlatPayments = [];
    cachedPayments = [];
}

// =============================================
// TENANT NOTIFICATIONS
// =============================================

let cachedNotifications = [];
let notifUnsubscribe = null;

function clearNotificationSubscription() {
    notifUnsubscribe = null;
    cachedNotifications = [];
}

async function loadNotificationSnapshot(user) {
    if (!window.db?.collection || !user?.uid) return;

    clearNotificationSubscription();
    const rows = await fetchWithTTL({
        cacheKey: getSnapshotCacheKey(TENANT_NOTIFICATIONS_CACHE_PREFIX, user.uid),
        fallback: [],
        label: 'tenant notifications',
        fetcher: async () => {
            const snapshot = await window.db.collection('tenant_notifications')
                .where('tenantUid', '==', user.uid)
                .orderBy('createdAt', 'desc')
                .limit(20)
                .get();

            return snapshot.docs.map((doc) => ({
                id: doc.id,
                ...serializeFirestoreValue(doc.data() || {}),
            }));
        },
    });

    cachedNotifications = Array.isArray(rows) ? rows : [];
    populateNotifications();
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
            const previousNotifications = cachedNotifications.map((notif) => ({ ...notif }));
            el.classList.remove('notif-unread');
            el.classList.add('notif-read');
            cachedNotifications = cachedNotifications.map((notif) => {
                if (String(notif?.id) !== String(notifId)) return notif;
                return {
                    ...notif,
                    read: true,
                    readAt: new Date().toISOString(),
                };
            });
            if (currentTenantSession?.uid) {
                saveSnapshotCache(
                    getSnapshotCacheKey(TENANT_NOTIFICATIONS_CACHE_PREFIX, currentTenantSession.uid),
                    cachedNotifications
                );
            }
            populateNotifications();

            // Mark read via Firestore directly (tenant has update permission for read/readAt)
            if (window.db) {
                window.db.collection('tenant_notifications').doc(notifId).update({
                    read: true,
                    readAt: firebase.firestore.FieldValue.serverTimestamp(),
                }).catch((err) => {
                    console.warn('Could not mark notification read:', err);
                    cachedNotifications = previousNotifications;
                    if (currentTenantSession?.uid) {
                        saveSnapshotCache(
                            getSnapshotCacheKey(TENANT_NOTIFICATIONS_CACHE_PREFIX, currentTenantSession.uid),
                            cachedNotifications
                        );
                    }
                    populateNotifications();
                });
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

async function loadBillingSnapshot(user, tenantData) {
    const flatPayments = await fetchFlatPayments(user, tenantData);
    cachedFlatPayments = Array.isArray(flatPayments) ? flatPayments : [];
    cachedPayments = buildRecentPayments(cachedFlatPayments);
    renderBillingView(tenantData);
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
