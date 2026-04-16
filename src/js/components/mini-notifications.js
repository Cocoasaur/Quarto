(function () {
    let initialized = false;
    let authStateChangeUnsubscribe = null;
    let adminPopupRefreshPromise = null;
    const realtimeDataUnsubscribers = [];
    const pendingSnapshotsByCollection = new Map();

    const ADMIN_POPUP_TTL_MS = 60000;
    const TICKETS_STORAGE_KEY = 'quarto_tickets';
    const PROMISSORY_STORAGE_KEY = 'quarto_promissory_requests';
    const ANNOUNCEMENTS_STORAGE_KEY = 'quarto_announcements';
    const PROFILE_UPDATES_STORAGE_KEY = 'quarto_admin_notifications';
    const PENDING_APPROVALS_STORAGE_KEY = 'quarto_pending_approvals';
    const ADMIN_DISMISSED_KEY = 'quarto_admin_dismissed_notifications';
    const TENANT_DISMISSED_KEY = 'quarto_tenant_dismissed_notifications';
    const SUPPORT_TICKETS_COLLECTION = 'supportTickets';
    const PROMISSORY_COLLECTION = 'promissory_request';
    const ADMIN_NOTIFICATIONS_COLLECTION = 'admin_notifications';
    const PENDING_APPROVAL_COLLECTIONS = ['pendingApproval'];
    const announcementState = window.QuartoAnnouncements || null;
    const PROFILE_UPDATE_FIELD_LABELS = {
        firstName: 'First Name',
        lastName: 'Last Name',
        phone: 'Phone',
        gender: 'Gender',
    };

    function toMillis(value) {
        if (!value) return 0;

        if (typeof value === 'object' && typeof value.toDate === 'function') {
            const dateObj = value.toDate();
            return Number.isNaN(dateObj.getTime()) ? 0 : dateObj.getTime();
        }

        if (typeof value === 'number') return Number.isFinite(value) ? value : 0;

        const dateObj = new Date(value);
        return Number.isNaN(dateObj.getTime()) ? 0 : dateObj.getTime();
    }

    function formatTimestamp(value) {
        const millis = toMillis(value);
        if (!millis) return 'N/A';

        try {
            return new Date(millis).toLocaleString('en-PH', {
                year: 'numeric',
                month: 'short',
                day: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
            });
        } catch (error) {
            console.warn('Popup timestamp format failed:', error);
            return 'N/A';
        }
    }

    function safeText(value, fallback = 'N/A') {
        const text = String(value ?? '').trim();
        return text || fallback;
    }

    function normalizeStatus(value, fallback = 'pending') {
        const normalized = String(value || '').trim().toLowerCase();
        return normalized || fallback;
    }

    function parseBooleanFlag(value, fallback = false) {
        if (typeof value === 'boolean') return value;

        const normalized = String(value ?? '').trim().toLowerCase();
        if (!normalized) return fallback;
        if (['true', '1', 'yes'].includes(normalized)) return true;
        if (['false', '0', 'no'].includes(normalized)) return false;
        return fallback;
    }

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function parseJSONArray(rawValue) {
        if (!rawValue) return [];

        try {
            const parsed = JSON.parse(rawValue);
            return Array.isArray(parsed) ? parsed : [];
        } catch (error) {
            console.warn('Failed to parse JSON array from localStorage:', error);
            return [];
        }
    }

    function normalizeChangedFields(fields) {
        return Array.isArray(fields)
            ? fields
                .map((field) => String(field || '').trim())
                .filter((field) => Object.prototype.hasOwnProperty.call(PROFILE_UPDATE_FIELD_LABELS, field))
            : [];
    }

    function formatChangedFields(fields) {
        const labels = normalizeChangedFields(fields).map((field) => PROFILE_UPDATE_FIELD_LABELS[field]);
        return labels.length > 0 ? labels.join(', ') : 'Profile';
    }

    function setLocalArrayStorage(key, rows) {
        try {
            localStorage.setItem(key, JSON.stringify(Array.isArray(rows) ? rows : []));
        } catch (error) {
            console.warn(`Could not sync ${key} in localStorage:`, error);
        }
    }

    function normalizeFirestoreValue(value) {
        if (value && typeof value.toDate === 'function') {
            const dateObj = value.toDate();
            return Number.isNaN(dateObj.getTime()) ? null : dateObj.toISOString();
        }

        if (Array.isArray(value)) {
            return value.map((entry) => normalizeFirestoreValue(entry));
        }

        if (value && typeof value === 'object') {
            const next = {};
            Object.keys(value).forEach((key) => {
                next[key] = normalizeFirestoreValue(value[key]);
            });
            return next;
        }

        return value;
    }

    function serializeSnapshotRows(snapshot) {
        return (snapshot?.docs || []).map((doc) => ({
            id: doc.id,
            ...normalizeFirestoreValue(doc.data() || {})
        }));
    }

    function getPendingRecordKey(record) {
        return String(record?.id || record?.uid || record?.email || '').trim().toLowerCase();
    }

    function normalizePendingRecord(record, sourceCollection = '') {
        return {
            id: String(record?.id || '').trim(),
            uid: String(record?.uid || record?.id || '').trim(),
            firstName: String(record?.firstName || '').trim(),
            lastName: String(record?.lastName || '').trim(),
            email: String(record?.email || '').trim(),
            phone: String(record?.phone || '').trim(),
            createdAt: record?.createdAt || record?.updatedAt || record?.registrationDate || null,
            sourceCollection: String(sourceCollection || '').trim()
        };
    }

    function mergePendingApprovalsFromSnapshots() {
        const mergedByKey = new Map();

        pendingSnapshotsByCollection.forEach((records, collectionName) => {
            records.forEach((record) => {
                const next = normalizePendingRecord(record, collectionName);
                const key = getPendingRecordKey(next);
                if (!key) return;

                const current = mergedByKey.get(key);
                if (!current) {
                    mergedByKey.set(key, next);
                    return;
                }

                const currentMillis = toMillis(current.createdAt);
                const nextMillis = toMillis(next.createdAt);
                if (nextMillis >= currentMillis) {
                    mergedByKey.set(key, {
                        ...current,
                        ...next,
                        createdAt: next.createdAt || current.createdAt
                    });
                    return;
                }

                mergedByKey.set(key, {
                    ...next,
                    ...current,
                    createdAt: current.createdAt || next.createdAt
                });
            });
        });

        return Array.from(mergedByKey.values()).sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
    }

    function syncPendingApprovalsStorageFromSnapshots() {
        const merged = mergePendingApprovalsFromSnapshots();
        setLocalArrayStorage(PENDING_APPROVALS_STORAGE_KEY, merged);
        return merged;
    }

    function pushRealtimeUnsubscriber(unsubscribe) {
        if (typeof unsubscribe === 'function') {
            realtimeDataUnsubscribers.push(unsubscribe);
        }
    }

    function stopRealtimeDataSync() {
        while (realtimeDataUnsubscribers.length > 0) {
            const unsubscribe = realtimeDataUnsubscribers.pop();
            if (typeof unsubscribe !== 'function') continue;
            try {
                unsubscribe();
            } catch (error) {
                console.warn('Failed to unsubscribe realtime notification listener:', error);
            }
        }

        pendingSnapshotsByCollection.clear();
    }

    function notifyPendingApprovalsCacheUpdated(detail = {}) {
        window.dispatchEvent(new CustomEvent('quarto:pending-approvals-updated', {
            detail: {
                storageKey: PENDING_APPROVALS_STORAGE_KEY,
                ...detail,
            }
        }));
    }

    async function refreshCollectionCacheViaDataStore({
        collectionName,
        storageKey,
        ttlMs = ADMIN_POPUP_TTL_MS,
        label = collectionName,
        transformRows = null,
    }) {
        const ds = window.QuartoDataStore;
        if (!ds?.fetchWithTTL) {
            return parseJSONArray(localStorage.getItem(storageKey));
        }

        try {
            const rows = await ds.fetchWithTTL(collectionName, ttlMs);
            const nextRows = typeof transformRows === 'function'
                ? transformRows(Array.isArray(rows) ? rows : [])
                : (Array.isArray(rows) ? rows : []);
            setLocalArrayStorage(storageKey, nextRows);
            return nextRows;
        } catch (error) {
            console.warn(`Could not refresh ${label} for admin popup:`, error);
            return parseJSONArray(localStorage.getItem(storageKey));
        }
    }

    async function refreshAdminAnnouncementsCache({ ttlMs = ADMIN_POPUP_TTL_MS } = {}) {
        const bridge = window.QuartoAdminCacheBridge;
        if (typeof bridge?.refreshAnnouncementsCache === 'function') {
            return bridge.refreshAnnouncementsCache({
                ttlMs,
                source: 'admin-popup-refresh',
            });
        }

        const ds = window.QuartoDataStore;
        if (!ds?.fetchWithTTL) {
            return announcementState?.getCachedAnnouncements
                ? announcementState.getCachedAnnouncements()
                : parseJSONArray(localStorage.getItem(ANNOUNCEMENTS_STORAGE_KEY));
        }

        try {
            const rows = await ds.fetchWithTTL('managed_announcements', ttlMs);
            if (announcementState?.setCachedAnnouncements) {
                announcementState.setCachedAnnouncements(rows || [], { source: 'admin-popup-refresh' });
            } else {
                setLocalArrayStorage(ANNOUNCEMENTS_STORAGE_KEY, rows || []);
            }
            return Array.isArray(rows) ? rows : [];
        } catch (error) {
            console.warn('Could not refresh admin announcements cache for popup:', error);
            return announcementState?.getCachedAnnouncements
                ? announcementState.getCachedAnnouncements()
                : parseJSONArray(localStorage.getItem(ANNOUNCEMENTS_STORAGE_KEY));
        }
    }

    async function refreshAdminPendingApprovalsCache({ ttlMs = ADMIN_POPUP_TTL_MS } = {}) {
        const bridge = window.QuartoAdminCacheBridge;
        if (typeof bridge?.refreshPendingApprovalsCache === 'function') {
            return bridge.refreshPendingApprovalsCache({
                ttlMs,
                source: 'admin-popup-refresh',
            });
        }

        const rows = await refreshCollectionCacheViaDataStore({
            collectionName: 'pendingApproval',
            storageKey: PENDING_APPROVALS_STORAGE_KEY,
            ttlMs,
            label: 'pending approvals',
        });
        notifyPendingApprovalsCacheUpdated({
            count: Array.isArray(rows) ? rows.length : 0,
            source: 'admin-popup-refresh',
        });
        return rows;
    }

    function refreshAdminPopupData({ ttlMs = ADMIN_POPUP_TTL_MS } = {}) {
        if (adminPopupRefreshPromise) {
            return adminPopupRefreshPromise;
        }

        adminPopupRefreshPromise = Promise.all([
            refreshCollectionCacheViaDataStore({
                collectionName: SUPPORT_TICKETS_COLLECTION,
                storageKey: TICKETS_STORAGE_KEY,
                ttlMs,
                label: 'support tickets',
            }),
            refreshCollectionCacheViaDataStore({
                collectionName: PROMISSORY_COLLECTION,
                storageKey: PROMISSORY_STORAGE_KEY,
                ttlMs,
                label: 'promissory requests',
            }),
            refreshCollectionCacheViaDataStore({
                collectionName: ADMIN_NOTIFICATIONS_COLLECTION,
                storageKey: PROFILE_UPDATES_STORAGE_KEY,
                ttlMs,
                label: 'admin notifications',
                transformRows: (rows) => rows.filter((row) => String(row?.type || '').trim() === 'tenant_profile_updated'),
            }),
            refreshAdminPendingApprovalsCache({ ttlMs }),
            refreshAdminAnnouncementsCache({ ttlMs }),
        ]).finally(() => {
            adminPopupRefreshPromise = null;
        });

        return adminPopupRefreshPromise;
    }

    function startRealtimeDataSync({ isTenant, user, render }) {
        // All Firestore listeners are now managed by QuartoDataStore (data-store.js).
        // We simply subscribe to data-store events and call render() when data changes.
        // This eliminates the duplicate onSnapshot listeners that were here before.

        stopRealtimeDataSync();
        if (!isTenant) return;

        const ds = window.QuartoDataStore;
        if (!ds) return;

        // Subscribe to the collections we care about — data-store handles
        // the actual Firestore listener; we just re-render on updates.
        pushRealtimeUnsubscriber(ds.subscribe('supportTickets', render));
        pushRealtimeUnsubscriber(ds.subscribe('promissory_request', render));
    }

    function closePopup(popup) {
        popup.classList.remove('show');
    }

    function updateBadge(notificationBtn, count) {
        let badge = notificationBtn.querySelector('.badge');
        if (!badge) {
            badge = document.createElement('span');
            badge.className = 'badge';
            notificationBtn.appendChild(badge);
        }

        if (count <= 0) {
            badge.style.display = 'none';
            return;
        }

        badge.style.display = 'block';
        badge.textContent = count > 9 ? '9+' : String(count);
    }

    function getDismissedStorageKey(isTenant) {
        return isTenant ? TENANT_DISMISSED_KEY : ADMIN_DISMISSED_KEY;
    }

    function getDismissedSet(storageKey) {
        const values = parseJSONArray(localStorage.getItem(storageKey));
        return new Set(values.map((value) => String(value)));
    }

    function setDismissedSet(storageKey, dismissedSet) {
        localStorage.setItem(storageKey, JSON.stringify([...dismissedSet]));
    }

    function getLegacyReadKey(isTenant) {
        const uid = window.auth?.currentUser?.uid || 'anonymous';
        return isTenant ? `quarto_mini_read_tenant_${uid}` : `quarto_mini_read_admin_${uid}`;
    }

    function migrateLegacyReadKeysToDismissed(isTenant) {
        const legacyReadKey = getLegacyReadKey(isTenant);
        const legacyReadValues = parseJSONArray(localStorage.getItem(legacyReadKey));

        if (legacyReadValues.length === 0) return;

        const dismissedStorageKey = getDismissedStorageKey(isTenant);
        const dismissedSet = getDismissedSet(dismissedStorageKey);

        legacyReadValues.forEach((itemKey) => {
            dismissedSet.add(String(itemKey));
        });

        setDismissedSet(dismissedStorageKey, dismissedSet);
        localStorage.removeItem(legacyReadKey);
    }

    function getCurrentTenantUid() {
        const authUid = String(window.auth?.currentUser?.uid || '').trim();
        if (authUid) return authUid;

        const sessionUid = String(window.QuartoState?.getActiveSession?.()?.uid || '').trim();
        return sessionUid;
    }

    function shouldNotifyTenantForStatus(status) {
        const normalized = normalizeStatus(status, '');
        return normalized === 'approved'
            || normalized === 'rejected'
            || normalized === 'resolved'
            || normalized === 'closed';
    }

    function isAnnouncementForTenant(announcement, tenantIdentity = {}) {
        const visibility = String(
            announcement?.visibility
            || (announcement?.recipientTenantUid || announcement?.recipientTenantEmail ? 'private' : '')
        ).trim().toLowerCase();
        const recipientRaw = safeText(announcement?.recipient, '@all').trim().toLowerCase();
        const recipientTenantUid = String(announcement?.recipientTenantUid || '').trim();
        const recipientTenantEmail = safeText(announcement?.recipientTenantEmail, '').trim().toLowerCase();
        const tenantUid = String(tenantIdentity?.uid || '').trim();
        const tenantEmail = safeText(tenantIdentity?.email, '').trim().toLowerCase();

        if (visibility === 'public' || !recipientRaw || recipientRaw === '@all') return true;
        if (recipientTenantUid && tenantUid) return recipientTenantUid === tenantUid;
        if (recipientTenantEmail && tenantEmail) return recipientTenantEmail === tenantEmail;
        return false;
    }

    function buildTenantPopupItems() {
        const announcements = announcementState?.getCachedAnnouncements
            ? announcementState.getCachedAnnouncements()
            : parseJSONArray(localStorage.getItem(ANNOUNCEMENTS_STORAGE_KEY));
        const deletedAnnouncements = parseJSONArray(localStorage.getItem('quarto_tenant_deleted_announcements'));
        const deletedSet = new Set(deletedAnnouncements.map((id) => String(id)));
        const currentUser = window.auth?.currentUser || null;
        const activeSession = window.QuartoState?.getActiveSession?.() || null;
        const tenantContext = announcementState?.getCachedTenantContext
            ? announcementState.getCachedTenantContext({ user: currentUser, session: activeSession })
            : null;
        const tenantUid = getCurrentTenantUid();
        const tickets = parseJSONArray(localStorage.getItem(TICKETS_STORAGE_KEY));
        const promissory = parseJSONArray(localStorage.getItem(PROMISSORY_STORAGE_KEY));

        const visibleAnnouncements = announcementState?.getVisibleAnnouncementsForTenant
            ? announcementState.getVisibleAnnouncementsForTenant({
                announcements,
                user: currentUser,
                session: activeSession,
                tenantContext,
            })
            : announcements.filter((announcement) => isAnnouncementForTenant(announcement, {
                uid: tenantUid,
                email: currentUser?.email || activeSession?.email,
            }));

        const announcementItems = visibleAnnouncements
            .filter((announcement) => !deletedSet.has(String(announcement.id)))
            .map((announcement) => {
                const category = safeText(announcement.category || announcement.noticeType || 'General', 'General');

                let targetTab = 'general';
                const lowerCat = category.toLowerCase();
                if (lowerCat.includes('payment') || lowerCat.includes('lease')) {
                    targetTab = 'payment';
                } else if (lowerCat.includes('maintenance')) {
                    targetTab = 'maintenance';
                }

                const reminderSubtitle = parseBooleanFlag(announcement.isAutomatedPaymentReminder, false)
                    ? `${category} · Automated payment reminder`
                    : (parseBooleanFlag(announcement.isManualPaymentReminder, false)
                        ? `${category} · Payment reminder`
                        : `${category} · New announcement from Admin`);

                return {
                    key: `announcement:${announcement.id}`,
                    title: safeText(announcement.subject, 'Announcement'),
                    subtitle: reminderSubtitle,
                    timestampValue: announcement.timestamp || announcement.createdAt || announcement.id,
                    timestampLabel: formatTimestamp(announcement.timestamp || announcement.createdAt || announcement.id),
                    link: `../tenant/inbox.html#${targetTab}`,
                };
            });

        const ticketDecisionItems = tickets
            .map((item) => {
                const id = String(item.id || '').trim();
                if (!id) return null;
                if (!tenantUid) return null;

                const ownerUid = String(item.tenantID || item.tenantId || item.uid || '').trim();
                if (tenantUid && ownerUid && ownerUid !== tenantUid) return null;

                const status = normalizeStatus(item.status);
                if (!shouldNotifyTenantForStatus(status)) return null;

                const room = safeText(item.roomNumber || item.room, 'N/A');
                return {
                    key: `tenant-ticket:${id}:${status}`,
                    title: `Ticket Update - Room ${room}`,
                    subtitle: `Your support ticket was ${status}.`,
                    timestampValue: item.reviewedAt || item.updatedAt || item.createdAt || item.timestamp,
                    timestampLabel: formatTimestamp(item.reviewedAt || item.updatedAt || item.createdAt || item.timestamp),
                    link: '../tenant/support-tickets.html#my-tickets',
                };
            })
            .filter(Boolean);

        const promissoryDecisionItems = promissory
            .map((item) => {
                const id = String(item.id || '').trim();
                if (!id) return null;
                if (!tenantUid) return null;

                const ownerUid = String(item.tenantID || item.tenantId || item.uid || '').trim();
                if (tenantUid && ownerUid && ownerUid !== tenantUid) return null;

                const status = normalizeStatus(item.status);
                if (!shouldNotifyTenantForStatus(status)) return null;

                const room = safeText(item.roomNumber || item.room, 'N/A');
                return {
                    key: `tenant-promissory:${id}:${status}`,
                    title: `Promissory Update - Room ${room}`,
                    subtitle: `Your promissory request was ${status}.`,
                    timestampValue: item.reviewedAt || item.updatedAt || item.createdAt || item.timestamp,
                    timestampLabel: formatTimestamp(item.reviewedAt || item.updatedAt || item.createdAt || item.timestamp),
                    link: '../tenant/promissory-request.html#my-requests',
                };
            })
            .filter(Boolean);

        return [...announcementItems, ...ticketDecisionItems, ...promissoryDecisionItems]
            .sort((a, b) => toMillis(b.timestampValue) - toMillis(a.timestampValue));
    }

    function getTenantMapById() {
        const tenantMap = new Map();
        const tenants = parseJSONArray(localStorage.getItem('quarto_tenants'));

        tenants.forEach((tenant) => {
            const idCandidates = [tenant.id, tenant.uid, tenant.tenantID, tenant.tenantId]
                .map((value) => String(value || '').trim())
                .filter(Boolean);

            idCandidates.forEach((id) => {
                if (!tenantMap.has(id)) tenantMap.set(id, tenant);
            });
        });

        return tenantMap;
    }

    function buildTenantName(tenantDoc, fallbackName) {
        const first = String(tenantDoc?.firstName || '').trim();
        const last = String(tenantDoc?.lastName || '').trim();
        const fullFromParts = [first, last].filter(Boolean).join(' ').trim();
        const tenantName = String(fallbackName || tenantDoc?.tenantName || '').trim();
        const legacyFullName = String(tenantDoc?.fullName || '').trim();

        return fullFromParts || tenantName || legacyFullName || 'Unknown Tenant';
    }

    function buildAdminPopupItems() {
        const tenantMap = getTenantMapById();
        const tickets = parseJSONArray(localStorage.getItem(TICKETS_STORAGE_KEY));
        const promissory = parseJSONArray(localStorage.getItem(PROMISSORY_STORAGE_KEY));
        const profileUpdates = parseJSONArray(localStorage.getItem(PROFILE_UPDATES_STORAGE_KEY));

        const ticketItems = tickets
            .map((item) => {
                const id = String(item.id || '').trim();
                if (!id) return null;
                if (normalizeStatus(item.status) !== 'pending') return null;

                const tenantDoc = tenantMap.get(String(item.tenantID || '').trim()) || {};
                const tenantName = buildTenantName(tenantDoc, item.tenantName);
                const room = safeText(item.roomNumber || tenantDoc.roomNumber || tenantDoc.room, 'N/A');

                return {
                    key: `ticket-submission:${id}`,
                    title: `${safeText(tenantName, 'Unknown Tenant')} · Room ${room}`,
                    subtitle: 'submitted a ticket',
                    timestampValue: item.createdAt || item.timestamp,
                    timestampLabel: formatTimestamp(item.createdAt || item.timestamp),
                    link: '../admin/inbox.html#tickets',
                };
            })
            .filter(Boolean);

        const promissoryItems = promissory
            .map((item) => {
                const id = String(item.id || '').trim();
                if (!id) return null;
                if (normalizeStatus(item.status) !== 'pending') return null;

                const tenantDoc = tenantMap.get(String(item.tenantID || '').trim()) || {};
                const tenantName = buildTenantName(tenantDoc, item.tenantName);
                const room = safeText(item.roomNumber || tenantDoc.roomNumber || tenantDoc.room, 'N/A');

                return {
                    key: `promissory-submission:${id}`,
                    title: `${safeText(tenantName, 'Unknown Tenant')} · Room ${room}`,
                    subtitle: 'submitted a promissory note',
                    timestampValue: item.createdAt || item.timestamp,
                    timestampLabel: formatTimestamp(item.createdAt || item.timestamp),
                    link: '../admin/inbox.html#promissory-notes',
                };
            })
            .filter(Boolean);

        // ── Section 5: Pending tenant registration notifications ──
        const pendingApprovals = parseJSONArray(localStorage.getItem(PENDING_APPROVALS_STORAGE_KEY));
        const pendingItems = pendingApprovals
            .map((item) => {
                const uid = String(item.uid || '').trim();
                const email = String(item.email || '').trim();
                const key = uid || email;
                if (!key) return null;

                const firstName = String(item.firstName || '').trim();
                const lastName = String(item.lastName || '').trim();
                const displayName = [firstName, lastName].filter(Boolean).join(' ') || item.fullName || email || 'Unknown';

                return {
                    key: `pending:${key}`,
                    title: `${displayName} is requesting access`,
                    subtitle: 'New tenant registration',
                    timestampValue: item.createdAt || item.registrationDate,
                    timestampLabel: formatTimestamp(item.createdAt || item.registrationDate),
                    link: '../admin/tenants.html',
                };
            })
            .filter(Boolean);

        const profileUpdateItems = profileUpdates
            .map((item) => {
                const id = String(item.id || '').trim();
                if (!id) return null;
                if (String(item.type || '').trim() !== 'tenant_profile_updated') return null;

                return {
                    key: `profile-update:${id}`,
                    title: `${safeText(item.tenantName, 'Unknown Tenant')} updated profile`,
                    subtitle: `Changed: ${formatChangedFields(item.changedFields)}`,
                    timestampValue: item.createdAt || item.updatedAt || item.timestamp,
                    timestampLabel: formatTimestamp(item.createdAt || item.updatedAt || item.timestamp),
                    link: '../admin/inbox.html#profile-updates',
                };
            })
            .filter(Boolean);

        return [...ticketItems, ...promissoryItems, ...pendingItems, ...profileUpdateItems]
            .sort((a, b) => toMillis(b.timestampValue) - toMillis(a.timestampValue));
    }

    function dismissNotification({ isTenant, itemKey }) {
        const storageKey = getDismissedStorageKey(isTenant);
        const dismissedSet = getDismissedSet(storageKey);
        dismissedSet.add(String(itemKey));
        setDismissedSet(storageKey, dismissedSet);
    }

    function renderPopupItems({ listContainer, notificationBtn, isTenant, popup }) {
        migrateLegacyReadKeysToDismissed(isTenant);

        const dismissedStorageKey = getDismissedStorageKey(isTenant);
        const dismissedSet = getDismissedSet(dismissedStorageKey);
        const sourceItems = isTenant ? buildTenantPopupItems() : buildAdminPopupItems();
        const visibleItems = sourceItems.filter((item) => !dismissedSet.has(item.key));

        updateBadge(notificationBtn, visibleItems.length);

        if (visibleItems.length === 0) {
            listContainer.innerHTML = '<div class="no-notifications"><p>No new notifications.</p></div>';
            return;
        }

        listContainer.innerHTML = visibleItems
            .slice(0, 5)
            .map((item) => `
                <div class="mini-notif-item mini-notif-unread" data-item-key="${escapeHtml(item.key)}" data-item-link="${escapeHtml(item.link)}">
                    <div class="mini-notif-content">
                        <div class="mini-notif-title">${escapeHtml(item.title)}</div>
                        <div class="mini-notif-subtitle">${escapeHtml(item.subtitle)}</div>
                        <div class="mini-notif-time">${escapeHtml(item.timestampLabel)}</div>
                    </div>
                    <button type="button" class="mini-notif-dismiss" data-item-key="${escapeHtml(item.key)}" aria-label="Dismiss notification">✕</button>
                </div>
            `)
            .join('');

        listContainer.querySelectorAll('.mini-notif-item').forEach((itemEl) => {
            itemEl.addEventListener('click', (event) => {
                if (event.target.closest('.mini-notif-dismiss')) return;

                const link = itemEl.getAttribute('data-item-link');
                if (!link) return;

                const itemKey = itemEl.getAttribute('data-item-key');
                if (itemKey) {
                    dismissNotification({ isTenant, itemKey });
                }
                closePopup(popup);
                window.location.href = link;
            });
        });

        listContainer.querySelectorAll('.mini-notif-dismiss').forEach((dismissBtn) => {
            dismissBtn.addEventListener('click', (event) => {
                event.preventDefault();
                event.stopPropagation();

                const itemKey = dismissBtn.getAttribute('data-item-key');
                if (!itemKey) return;

                dismissNotification({ isTenant, itemKey });
                renderPopupItems({ listContainer, notificationBtn, isTenant, popup });
            });
        });
    }

    function shouldRefreshPopupForStorageKey(storageKey, isTenant) {
        if (!storageKey) return false;

        if (storageKey === TICKETS_STORAGE_KEY || storageKey === PROMISSORY_STORAGE_KEY) return true;
        if (storageKey === PROFILE_UPDATES_STORAGE_KEY) return true;
        if (storageKey === PENDING_APPROVALS_STORAGE_KEY) return true;
        if (storageKey === getDismissedStorageKey(isTenant)) return true;
        if (storageKey === getLegacyReadKey(isTenant)) return true;

        if (storageKey === ANNOUNCEMENTS_STORAGE_KEY || storageKey === 'quarto_tenant_deleted_announcements') return true;

        return false;
    }

    async function initNotifications() {
        if (initialized) return;
        initialized = true;

        const notificationBtn = document.getElementById('notificationBtn');
        if (!notificationBtn) return;

        let popup = document.getElementById('notificationsPopup');
        if (!popup) {
            try {
                const res = await fetch('../components/mini-notifications.html');
                if (res.ok) {
                    const html = await res.text();
                    notificationBtn.parentElement.insertAdjacentHTML('beforeend', html);
                    popup = document.getElementById('notificationsPopup');
                }
            } catch (error) {
                console.error('Failed to load notifications component:', error);
            }
        }

        if (!popup) return;

        const listContainer = document.getElementById('notificationsList');
        const viewAllLink = document.getElementById('viewAllNotifications');
        const isTenant = window.location.pathname.includes('/tenant/');

        if (viewAllLink) {
            viewAllLink.href = isTenant ? '../tenant/inbox.html#general' : '../admin/inbox.html';
            viewAllLink.addEventListener('click', () => {
                closePopup(popup);
            });
        }

        const render = () => {
            if (!listContainer) return;
            renderPopupItems({ listContainer, notificationBtn, isTenant, popup });
        };

        notificationBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            popup.classList.toggle('show');
            render();

            if (!isTenant && popup.classList.contains('show')) {
                void refreshAdminPopupData().then(render);
            }

            const userProfile = document.querySelector('.user-profile');
            if (userProfile) userProfile.classList.remove('expanded');
        });

        document.addEventListener('click', (event) => {
            if (!popup.contains(event.target) && !notificationBtn.contains(event.target)) {
                closePopup(popup);
            }
        });

        window.addEventListener('storage', (event) => {
            if (shouldRefreshPopupForStorageKey(event.key, isTenant)) {
                render();
            }
        });

        if (announcementState?.UPDATE_EVENT) {
            window.addEventListener(announcementState.UPDATE_EVENT, render);
        }

        if (announcementState?.TENANT_CONTEXT_EVENT) {
            window.addEventListener(announcementState.TENANT_CONTEXT_EVENT, render);
        }

        window.addEventListener('focus', render);

        const syncRealtimeAndRender = (user) => {
            if (!isTenant) {
                stopRealtimeDataSync();
                render();
                return;
            }

            startRealtimeDataSync({ isTenant, user, render });
            if (isTenant && announcementState?.ensureTenantContextLoaded) {
                announcementState.ensureTenantContextLoaded({ user }).finally(render);
                return;
            }
            render();
        };

        syncRealtimeAndRender(window.auth?.currentUser || null);

        if (isTenant && window.auth && typeof window.auth.onAuthStateChanged === 'function') {
            authStateChangeUnsubscribe = window.auth.onAuthStateChanged((user) => {
                syncRealtimeAndRender(user || null);
            });
        }

        window.addEventListener('beforeunload', () => {
            if (typeof authStateChangeUnsubscribe === 'function') {
                authStateChangeUnsubscribe();
                authStateChangeUnsubscribe = null;
            }

            stopRealtimeDataSync();
        });

        render();
    }

    window.addEventListener('layout-ready', initNotifications);

    if (document.getElementById('notificationBtn')) {
        initNotifications();
    }
})();
