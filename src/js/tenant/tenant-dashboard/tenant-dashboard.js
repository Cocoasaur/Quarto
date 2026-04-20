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
    window.addEventListener('pagehide', cleanupTenantDashboardLifecycle);

    // Refresh tenant snapshot when returning to the page (visibility/focus).
    // This avoids realtime listeners and polling while ensuring updates
    // made by admins become visible quickly when the tenant interacts.
    (function setupVisibilityRefresh() {
        let pending = false;

        async function refreshNow() {
            if (!dashboardInitialized || !currentTenantSession) return;
            const uid = String(currentTenantSession.uid || '').trim();
            if (!uid) return;
            // Invalidate local snapshot cache for this tenant profile
            try { localStorage.removeItem(getSnapshotCacheKey(TENANT_PROFILE_CACHE_PREFIX, uid)); } catch (e) { }

            try {
                const tenantData = await fetchTenantData({ uid: uid, email: currentTenantSession.email });
                if (tenantData) {
                    populateRoomNumber(tenantData);
                    // Refresh billing snapshot and announcements to keep dashboard consistent.
                    try { await loadBillingSnapshot(currentTenantSession, tenantData); } catch (e) { }
                    try { const announcements = await fetchAnnouncements({ user: currentTenantSession, tenantData }); cachedAnnouncements = Array.isArray(announcements) ? announcements : []; populateAnnouncements(); } catch (e) { }
                }
            } catch (error) {
                console.warn('Visibility refresh failed:', error);
            }
        }

        function scheduleRefresh() {
            if (pending) return;
            pending = true;
            setTimeout(async () => {
                pending = false;
                await refreshNow();
            }, 500);
        }

        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') scheduleRefresh();
        });

        window.addEventListener('focus', () => {
            scheduleRefresh();
        });
    })();

    waitForFirebaseReady().then(() => {
        initTenantDashboard();
    });
});

const dashboardState = window.QuartoState || null;
const paymentStatusEngine = window.QuartoPaymentStatus || null;
const announcementState = window.QuartoAnnouncements || null;
const TENANT_TIME_ZONE = 'Asia/Manila';
const DISMISSED_ANNOUNCEMENTS_KEY = 'quarto_tenant_dismissed_dashboard_announcements';
const DISMISSED_PAYMENTS_KEY = 'quarto_tenant_dismissed_dashboard_payments';
const TENANT_SNAPSHOT_TTL_MS = 30000;
const TENANT_PROFILE_CACHE_PREFIX = 'quarto_tenant_profile_snapshot_';
const TENANT_PAYMENTS_CACHE_PREFIX = 'quarto_tenant_managed_payments_snapshot_';

let currentTenantSession = null;
let cachedPayments = [];
let cachedFlatPayments = [];
let cachedAnnouncements = [];
let billingRealtimeUnsubs = [];
let dashboardInitialized = false;
let dashboardAuthUnsubscribe = null;

function waitForFirebaseReady() {
    if (window.auth && window.db) return Promise.resolve(true);
    return new Promise((resolve) => {
        window.addEventListener('firebase-ready', () => resolve(true), { once: true });
    });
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

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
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
        const isPermissionError = error && (error.code === 'permission-denied' || String(error).includes('permission'));
        if (isPermissionError) {
            console.warn(`Permission denied for ${label || cacheKey}. Clearing cache.`);
            localStorage.removeItem(cacheKey);
            // Only trigger lockdown for the tenant profile itself (critical).
            // Non-critical fetches (payments, announcements) should not sign out.
            const isCritical = (label || '').includes('tenant profile');
            if (isCritical) {
                window.dispatchEvent(new CustomEvent('quarto:security-lockdown'));
            }
            throw error;
        }
        console.warn(`Could not load ${label || cacheKey}. Using cached value if available.`, error);
        return cached.value;
    }
}

function cleanupTenantDashboardLifecycle() {
    clearBillingSubscriptions();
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

            const profileData = tenantSnap.data() || {};
            if (profileData.isDeleted === true) {
                console.warn('Tenant account is archived/deleted. Revoking access.');
                if (window.QuartoState?.clearActiveSession) {
                    window.QuartoState.clearActiveSession();
                }
                window.auth.signOut().finally(() => {
                    window.location.href = '../auth/sign-in.html?reason=disabled';
                });
                return null;
            }

            const profile = {
                uid,
                email,
                ...serializeFirestoreValue(profileData),
            };

            dashboardState?.upsertTenantProfile?.(uid, profile);
            return profile;
        },
    });
}

function normalizeFlatPaymentDoc(raw, id = '') {
    const amount = Math.max(0, Number(raw?.amount || 0));
    const amountPaid = Math.max(0, Number(raw?.amountPaid ?? (String(raw?.status).toLowerCase() === 'paid' ? amount : 0)));
    const balance = Math.max(0, Number(raw?.balance ?? (amount - amountPaid)));

    const payment = {
        id: String(raw?.id || id || '').trim(),
        tenantUid: String(raw?.tenantUid || '').trim(),
        tenantEmail: normalizeEmail(raw?.tenantEmail),
        tenantName: String(raw?.tenantName || raw?.tenant || '').trim(),
        room: String(raw?.room || '').trim(),
        amount,
        amountPaid,
        balance,
        totalAmount: amount,
        dueDate: toYmd(raw?.dueDate),
        paidOn: toYmd(raw?.paidOn),
        status: String(raw?.status || 'Pending').trim() || 'Pending',
        type: String(raw?.type || '').trim(),
        method: String(raw?.method || 'Cash').trim() || 'Cash',
        referenceNumber: String(raw?.referenceNumber || '').trim(),
        notes: String(raw?.notes || '').trim(),
    };

    if (payment.status !== 'Paid' && payment.balance <= 0) {
        payment.status = 'Paid';
    }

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
            const status = String(payment?.status || '').toLowerCase();
            const hasPaidAmount = Number(payment?.amountPaid || 0) > 0;
            return (status === 'paid' || hasPaidAmount);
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
            const snap = await db.collection('managed_payments')
                .where('tenantUid', '==', user.uid)
                .orderBy('dueDate', 'desc')
                .limit(20)
                .get();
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
        const amount = Number(payment.amountPaid > 0 ? payment.amountPaid : payment.amount).toLocaleString('en-PH', {
            style: 'currency',
            currency: 'PHP'
        });
        const date = formatDate(payment.paidOn || payment.updatedAt || payment.createdAt);
        const method = payment.method || 'Cash';
        const isPartial = payment.status !== 'Paid' && payment.amountPaid > 0;
        const statusLabel = isPartial ? `${payment.status} (Partial)` : (payment.status || 'Paid');
        const statusClass = String(payment.status || '').toLowerCase().replace(/\s+/g, '-');

        return `
            <div class="payment-item">
                <div class="payment-item-left">
                    <div class="payment-item-icon ${statusClass}">✅</div>
                    <div class="payment-item-details">
                        <span class="payment-item-type">Payment Received ${isPartial ? '<span style="font-size:10px; color:#0369a1; font-weight:800; margin-left:4px;">(PARTIAL)</span>' : ''}</span>
                        <span class="payment-item-date">${date} • ${method}</span>
                    </div>
                </div>
                <div class="payment-item-right">
                    <span class="payment-item-amount">${amount}</span>
                    <span class="payment-item-status ${statusClass}">${escapeHtml(statusLabel)}</span>
                </div>
                <button type="button" class="dismiss-item-btn" data-action="dismiss-payment" data-item-id="${getPaymentDismissId(payment)}" aria-label="Dismiss payment entry">Dismiss</button>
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
                <button type="button" class="dismiss-item-btn" data-action="dismiss-announcement" data-item-id="${getAnnouncementDismissId(ann)}" aria-label="Dismiss announcement">Dismiss</button>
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
