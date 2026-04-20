(function () {
    const ADMIN_CACHE_UPDATE_EVENT = 'quarto_admin_cache_update';
    const VALID_TABS = new Set(['announcements', 'profile-updates', 'tickets', 'promissory-notes']);
    const ADMIN_ANNOUNCEMENTS_TTL_MS = 60000;
    const TICKETS_STORAGE_KEY = 'quarto_tickets';
    const PROMISSORY_STORAGE_KEY = 'quarto_promissory_requests';
    const PROFILE_UPDATES_STORAGE_KEY = 'quarto_admin_notifications';
    const SUPPORT_TICKETS_COLLECTION = 'supportTickets';
    const PROMISSORY_COLLECTION = 'promissory_request';
    const TENANTS_COLLECTION = 'tenants';
    const ADMIN_NOTIFICATIONS_COLLECTION = 'admin_notifications';
    const INBOX_PRIORITY_ORDER = {
        high: 0,
        medium: 1,
        low: 2,
    };
    const announcementState = window.QuartoAnnouncements || null;
    const PROFILE_UPDATE_FIELD_LABELS = {
        firstName: 'First Name',
        lastName: 'Last Name',
        phone: 'Phone',
        gender: 'Gender',
    };

    const state = {
        activeTab: 'announcements',
        profileUpdates: [],
        tickets: [],
        promissory: [],
        firestoreProfileUpdates: [],
        firestoreTickets: [],
        firestorePromissory: [],
        firestoreTenantMap: new Map(),
        firestoreTenantEmailMap: new Map(),
        hasLoadedFirestoreProfileUpdates: false,
        hasLoadedFirestoreTickets: false,
        hasLoadedFirestorePromissory: false,
        hasLoadedFirestoreTenants: false,
        unsubscribeProfileUpdates: null,
        unsubscribeSupportTickets: null,
        unsubscribePromissory: null,
        unsubscribeTenants: null,
        ticketsRefreshPromise: null,
        promissoryRefreshPromise: null,
        announcementsRefreshPromise: null,
        activePromissoryId: null,
        activeAnnouncementId: null,
        activeTicketId: null,
        pendingActionConfirm: null,
        announcementBackfillInFlightIds: new Set(),
    };

    function logRecentActivity(entry) {
        if (typeof window.QuartoState?.recordAuditLog === 'function') {
            window.QuartoState.recordAuditLog(entry);
            return;
        }
        window.QuartoState?.pushAdminRecentActivity?.(entry);
    }

    function safeText(value, fallback = 'N/A') {
        const text = String(value ?? '').trim();
        return text || fallback;
    }

    function getInboxTenantLabel(item, fallback = 'Unknown Tenant') {
        return safeText(item?.tenantName || item?.submittedBy || item?.tenantEmail || item?.emailAddress, fallback);
    }

    function normalizeEmail(value) {
        return String(value || '').trim().toLowerCase();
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

    function formatDate(value) {
        const millis = toMillis(value);
        if (!millis) return 'N/A';

        try {
            return new Date(millis).toLocaleDateString('en-PH', {
                year: 'numeric',
                month: 'short',
                day: 'numeric',
            });
        } catch (error) {
            console.warn('Date formatting failed:', error);
            return 'N/A';
        }
    }

    function formatDateTime(value) {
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
            console.warn('Date-time formatting failed:', error);
            return 'N/A';
        }
    }

    function parseAmount(value) {
        if (value === null || value === undefined) return 0;
        if (typeof value === 'number') return Number.isFinite(value) ? value : 0;

        const normalized = String(value).replace(/[^\d.-]/g, '');
        const amount = Number(normalized);
        return Number.isFinite(amount) ? amount : 0;
    }

    function formatCurrency(amount) {
        const safeAmount = Number.isFinite(amount) ? amount : 0;
        return `₱${safeAmount.toLocaleString('en-US', {
            minimumFractionDigits: 0,
            maximumFractionDigits: 0,
        })}`;
    }

    function truncateText(value, maxLength = 180) {
        const text = String(value || '').trim();
        if (!text) return '';
        if (text.length <= maxLength) return text;
        return `${text.slice(0, maxLength).trim()}...`;
    }

    function normalizeStatus(status) {
        return String(status || 'pending').trim().toLowerCase();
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

    function formatStatusLabel(status) {
        const key = normalizeStatus(status);
        const labels = {
            pending: 'Pending',
            approved: 'Approved',
            rejected: 'Rejected',
            read: 'Read by Admin',
            in_progress: 'In Progress',
            resolved: 'Resolved',
            cancelled: 'Cancelled',
            closed: 'Closed',
            open: 'Open',
        };

        return labels[key] || (key ? `${key.charAt(0).toUpperCase()}${key.slice(1)}` : 'Pending');
    }

    function normalizePriority(priority) {
        const key = String(priority || 'low').trim().toLowerCase();
        if (['high', 'medium', 'low'].includes(key)) return key;
        return 'low';
    }

    function formatPriority(priority) {
        const key = normalizePriority(priority);
        return `${key.charAt(0).toUpperCase()}${key.slice(1)}`;
    }

    function getAnnouncementReadKey(announcementId) {
        return `quarto_announcement_read_${announcementId}`;
    }

    function getProfileUpdateReadKey(notificationId) {
        return `quarto_profile_update_read_${notificationId}`;
    }

    function getInboxReadKey(type, itemId) {
        const normalizedId = String(itemId || '').trim();
        if (!normalizedId) return '';

        if (type === 'announcements') return getAnnouncementReadKey(normalizedId);
        if (type === 'profile-updates') return getProfileUpdateReadKey(normalizedId);
        if (type === 'tickets') return getTicketReadKey(normalizedId);
        if (type === 'promissory-notes') return getPromissoryReadKey(normalizedId);
        return '';
    }

    function dispatchInboxStorageUpdate(storageKey) {
        if (!storageKey) return;

        window.dispatchEvent(new CustomEvent(ADMIN_CACHE_UPDATE_EVENT, {
            detail: { key: storageKey },
        }));
    }

    function isInboxItemRead(type, itemId) {
        const storageKey = getInboxReadKey(type, itemId);
        return storageKey ? isStorageFlagTrue(storageKey) : false;
    }

    function setInboxItemRead(type, itemId, value = true) {
        const storageKey = getInboxReadKey(type, itemId);
        if (!storageKey) return;

        if (value) {
            localStorage.setItem(storageKey, 'true');
        } else {
            localStorage.removeItem(storageKey);
        }

        dispatchInboxStorageUpdate(storageKey);
    }

    function getInboxPriorityKey(type, item) {
        if (type === 'profile-updates') return 'medium';
        if (type === 'promissory-notes') return 'high';
        return normalizePriority(item?.priority);
    }

    function getInboxSortMillis(type, item) {
        if (type === 'announcements') {
            return announcementState?.getPostedAtMillis
                ? announcementState.getPostedAtMillis(item)
                : toMillis(item?.timestamp || item?.createdAt || item?.id);
        }

        return toMillis(item?.createdAt || item?.timestamp || item?.id);
    }

    function decorateInboxItems(type, items) {
        return (Array.isArray(items) ? items : [])
            .map((item) => {
                const id = String(item?.id || '').trim();
                const priorityKey = getInboxPriorityKey(type, item);

                return {
                    ...item,
                    _inboxId: id,
                    _inboxPriorityKey: priorityKey,
                    _inboxRead: id ? isInboxItemRead(type, id) : false,
                    _inboxSortMillis: getInboxSortMillis(type, item),
                };
            })
            .sort((left, right) => {
                const leftPriority = INBOX_PRIORITY_ORDER[left?._inboxPriorityKey] ?? INBOX_PRIORITY_ORDER.low;
                const rightPriority = INBOX_PRIORITY_ORDER[right?._inboxPriorityKey] ?? INBOX_PRIORITY_ORDER.low;
                if (leftPriority !== rightPriority) return leftPriority - rightPriority;

                if (Boolean(left?._inboxRead) !== Boolean(right?._inboxRead)) {
                    return left?._inboxRead ? 1 : -1;
                }

                return (right?._inboxSortMillis || 0) - (left?._inboxSortMillis || 0);
            });
    }

    function getInboxReadStateClass(item) {
        return item?._inboxRead ? 'read' : 'unread';
    }

    function getInboxCardStateClass(item) {
        return item?._inboxRead ? 'is-read' : 'is-unread';
    }

    function getInboxReadStateLabel(item) {
        return item?._inboxRead ? 'Read' : 'Unread';
    }

    function buildInboxReadPill(item) {
        const stateClass = getInboxReadStateClass(item);
        return `<span class="inbox-pill inbox-pill-read ${escapeHtml(stateClass)}">${escapeHtml(getInboxReadStateLabel(item))}</span>`;
    }

    function buildInboxPriorityPill(priorityKey) {
        const normalizedPriority = normalizePriority(priorityKey);
        return `<span class="inbox-pill inbox-pill-priority ${escapeHtml(normalizedPriority)}">${escapeHtml(formatPriority(normalizedPriority))}</span>`;
    }

    function buildInboxTitleHtml(title) {
        return `
            <div class="inbox-card-header-main">
                <h3 class="inbox-card-title">${escapeHtml(title)}</h3>
            </div>
        `;
    }

    function normalizeBoolean(value, fallback = false) {
        if (typeof value === 'boolean') return value;

        const normalized = String(value ?? '').trim().toLowerCase();
        if (!normalized) return fallback;
        if (['true', '1', 'yes'].includes(normalized)) return true;
        if (['false', '0', 'no'].includes(normalized)) return false;
        return fallback;
    }

    function shouldShowAnnouncementInAdminInbox(item) {
        return normalizeBoolean(item?.showInAdminInbox, true);
    }

    function buildTenantName(tenantDoc, fallbackName) {
        const first = String(tenantDoc?.firstName || '').trim();
        const last = String(tenantDoc?.lastName || '').trim();
        const fullFromParts = [first, last].filter(Boolean).join(' ').trim();
        const fullName = String(tenantDoc?.fullName || '').trim();
        const tenantName = String(fallbackName || tenantDoc?.tenantName || '').trim();

        return fullFromParts || fullName || tenantName || 'Unknown Tenant';
    }

    function getSearchText() {
        return (document.getElementById('searchInbox')?.value || '').trim().toLowerCase();
    }

    function normalizePriorityFilterValue(value) {
        const normalized = String(value || 'all').trim().toLowerCase();
        return ['high', 'medium', 'low'].includes(normalized) ? normalized : 'all';
    }

    function getSelectedInboxPriorityFilter() {
        return normalizePriorityFilterValue(document.getElementById('filterInboxPriority')?.value || 'all');
    }

    function filterDecoratedInboxItemsByPriority(items) {
        const priorityFilter = getSelectedInboxPriorityFilter();
        if (priorityFilter === 'all') return Array.isArray(items) ? items : [];

        return (Array.isArray(items) ? items : [])
            .filter((item) => (item?._inboxPriorityKey || 'low') === priorityFilter);
    }

    function syncBodyModalState() {
        const hasActiveModal = Boolean(document.querySelector('.request-details-modal.active'));
        document.body.classList.toggle('modal-open', hasActiveModal);
    }

    function openOverlayModal(modalId) {
        const modal = document.getElementById(modalId);
        if (!modal) return;
        modal.classList.add('active');
        syncBodyModalState();
    }

    function closeOverlayModal(modalId) {
        const modal = document.getElementById(modalId);
        if (!modal) return;
        modal.classList.remove('active');
        syncBodyModalState();
    }

    function getTicketReadKey(ticketId) {
        return `quarto_ticket_read_${ticketId}`;
    }

    function getTicketCancelledKey(ticketId) {
        return `quarto_ticket_cancelled_${ticketId}`;
    }

    function getPromissoryReadKey(noteId) {
        return `quarto_promissory_read_${noteId}`;
    }

    function getPromissoryCancelledKey(noteId) {
        return `quarto_promissory_cancelled_${noteId}`;
    }

    function isStorageFlagTrue(storageKey) {
        return localStorage.getItem(storageKey) === 'true';
    }

    function getAllTicketsFromStorage() {
        return parseJSONArray(localStorage.getItem(TICKETS_STORAGE_KEY));
    }

    function setAllTicketsToStorage(tickets) {
        localStorage.setItem(TICKETS_STORAGE_KEY, JSON.stringify(tickets));
    }

    function getAllPromissoryFromStorage() {
        return parseJSONArray(localStorage.getItem(PROMISSORY_STORAGE_KEY));
    }

    function setAllPromissoryToStorage(requests) {
        localStorage.setItem(PROMISSORY_STORAGE_KEY, JSON.stringify(requests));
    }

    function getAllProfileUpdatesFromStorage() {
        return parseJSONArray(localStorage.getItem(PROFILE_UPDATES_STORAGE_KEY));
    }

    function setAllProfileUpdatesToStorage(notifications) {
        localStorage.setItem(PROFILE_UPDATES_STORAGE_KEY, JSON.stringify(notifications));
    }

    function getTenantMapById() {
        const tenants = parseJSONArray(localStorage.getItem('quarto_tenants'));
        const tenantMap = new Map();

        tenants.forEach((tenant) => {
            const idCandidates = [tenant.id, tenant.uid, tenant.tenantID, tenant.tenantId]
                .map((value) => String(value || '').trim())
                .filter(Boolean);

            idCandidates.forEach((id) => {
                if (!tenantMap.has(id)) {
                    tenantMap.set(id, tenant);
                }
            });
        });

        return tenantMap;
    }

    function getMergedTenantMap() {
        const tenantMap = getTenantMapById();
        state.firestoreTenantMap.forEach((tenantDoc, key) => {
            tenantMap.set(key, tenantDoc);
        });
        return tenantMap;
    }

    function getAnnouncementBackfillTenants() {
        const merged = [];
        const seen = new Set();

        const pushTenant = (tenant) => {
            const uid = String(tenant?.uid || '').trim();
            const email = normalizeEmail(tenant?.email || tenant?.tenantEmail);
            const key = uid || email;
            if (!key || seen.has(key)) return;
            seen.add(key);
            merged.push(tenant);
        };

        parseJSONArray(localStorage.getItem('quarto_tenants')).forEach(pushTenant);
        state.firestoreTenantMap.forEach((tenant) => pushTenant(tenant));

        return merged;
    }

    function getAnnouncementRecipientDisplay(item) {
        const baseRecipient = safeText(item?.recipient, '@all');
        return item?.needsRecipientReview
            ? `Review Needed (${baseRecipient})`
            : baseRecipient;
    }

    function getTenantDocForRecord(record, tenantMap) {
        const tenantId = String(record?.tenantID || record?.tenantId || '').trim();
        if (tenantId && tenantMap.has(tenantId)) {
            return tenantMap.get(tenantId) || {};
        }

        const email = normalizeEmail(record?.tenantEmail || record?.emailAddress || record?.email);
        if (email && state.firestoreTenantEmailMap.has(email)) {
            return state.firestoreTenantEmailMap.get(email) || {};
        }

        return {};
    }

    function buildFirestoreTenantMaps(snapshot) {
        const idMap = new Map();
        const emailMap = new Map();

        snapshot.docs.forEach((doc) => {
            const tenant = {
                uid: String(doc.data()?.uid || doc.id || '').trim(),
                ...(doc.data() || {}),
            };
            const idCandidates = [doc.id, tenant.uid, tenant.tenantID, tenant.tenantId]
                .map((value) => String(value || '').trim())
                .filter(Boolean);

            idCandidates.forEach((id) => {
                idMap.set(id, tenant);
            });

            const email = normalizeEmail(tenant.email || tenant.tenantEmail);
            if (email) {
                emailMap.set(email, tenant);
            }
        });

        return { idMap, emailMap };
    }

    function setInboxRefreshButtonState(buttonId, isLoading) {
        const button = document.getElementById(buttonId);
        if (!button) return;

        button.disabled = Boolean(isLoading);
        button.classList.toggle('spinning', Boolean(isLoading));
        button.classList.toggle('is-loading', Boolean(isLoading));
        button.textContent = isLoading ? 'Refreshing...' : 'Refresh';
    }

    function applyFirestoreTenantRows(rows = [], { rerender = true } = {}) {
        const snapshot = { docs: (Array.isArray(rows) ? rows : []).map((row) => ({ id: row.id, data: () => row })) };
        const { idMap, emailMap } = buildFirestoreTenantMaps(snapshot);
        state.firestoreTenantMap = idMap;
        state.firestoreTenantEmailMap = emailMap;
        state.hasLoadedFirestoreTenants = true;

        if (rerender) {
            refreshInboxData();
        }
        void maybeBackfillAnnouncementAudience();
    }

    function setProfileUpdatesRows(rows = [], { rerender = true } = {}) {
        state.firestoreProfileUpdates = (Array.isArray(rows) ? rows : [])
            .filter((row) => String(row?.type || '').trim() === 'tenant_profile_updated');
        state.hasLoadedFirestoreProfileUpdates = true;
        setAllProfileUpdatesToStorage(state.firestoreProfileUpdates);

        if (rerender) {
            refreshInboxData();
        }
    }

    function setTicketRows(rows = [], { rerender = true } = {}) {
        state.firestoreTickets = Array.isArray(rows) ? rows : [];
        state.hasLoadedFirestoreTickets = true;
        setAllTicketsToStorage(state.firestoreTickets);

        if (rerender) {
            refreshInboxData();
        }
    }

    function setPromissoryRows(rows = [], { rerender = true } = {}) {
        state.firestorePromissory = Array.isArray(rows) ? rows : [];
        state.hasLoadedFirestorePromissory = true;
        setAllPromissoryToStorage(state.firestorePromissory);

        if (rerender) {
            refreshInboxData();
        }
    }

    function upsertInboxRow(rows, nextRow) {
        const rowId = String(nextRow?.id || '').trim();
        if (!rowId) return Array.isArray(rows) ? rows : [];

        const nextRows = Array.isArray(rows) ? [...rows] : [];
        const index = nextRows.findIndex((row) => String(row?.id || '').trim() === rowId);

        if (index >= 0) {
            nextRows[index] = {
                ...nextRows[index],
                ...nextRow,
            };
        } else {
            nextRows.unshift(nextRow);
        }

        return nextRows;
    }

    function removeInboxRow(rows, targetId) {
        return (Array.isArray(rows) ? rows : [])
            .filter((row) => String(row?.id || '').trim() !== String(targetId || '').trim());
    }

    function stopFirestoreInboxListeners() {
        if (typeof state.unsubscribeProfileUpdates === 'function') {
            state.unsubscribeProfileUpdates();
            state.unsubscribeProfileUpdates = null;
        }

        if (typeof state.unsubscribeSupportTickets === 'function') {
            state.unsubscribeSupportTickets();
            state.unsubscribeSupportTickets = null;
        }

        if (typeof state.unsubscribePromissory === 'function') {
            state.unsubscribePromissory();
            state.unsubscribePromissory = null;
        }

        if (typeof state.unsubscribeTenants === 'function') {
            state.unsubscribeTenants();
            state.unsubscribeTenants = null;
        }
    }

    async function startFirestoreInboxListeners() {
        stopFirestoreInboxListeners();

        if (!window.db?.collection) {
            refreshInboxData();
            return;
        }

        const sharedRefreshes = await Promise.allSettled([
            refreshAdminProfileUpdates({ rerender: false }),
            refreshAdminTenantDirectory({ rerender: false }),
        ]);
        const tableRefreshes = await Promise.allSettled([
            refreshAdminTickets({ rerender: false }),
            refreshAdminPromissory({ rerender: false }),
        ]);
        const refreshes = [...sharedRefreshes, ...tableRefreshes];

        const failedRefresh = refreshes.find((result) => result.status === 'rejected');
        if (failedRefresh) {
            console.warn('Could not fully refresh Admin Inbox data:', failedRefresh.reason);
        }

        refreshInboxData();
    }

    async function refreshAdminProfileUpdates({ rerender = true } = {}) {
        if (!window.db?.collection) {
            if (rerender) {
                refreshInboxData();
            }
            return getAllProfileUpdatesFromStorage();
        }

        try {
            const snapshot = await window.db.collection(ADMIN_NOTIFICATIONS_COLLECTION)
                .where('type', '==', 'tenant_profile_updated')
                .orderBy('createdAt', 'desc')
                .limit(20)
                .get();
            const rows = snapshot.docs.map((doc) => ({
                id: doc.id,
                ...normalizeFirestoreValue(doc.data() || {}),
            }));
            setProfileUpdatesRows(rows, { rerender });
            return rows;
        } catch (error) {
            console.warn('Could not refresh admin profile updates:', error);
            if (rerender) {
                refreshInboxData();
            }
            return getAllProfileUpdatesFromStorage();
        }
    }

    async function refreshAdminTenantDirectory({ rerender = true } = {}) {
        if (!window.db?.collection) {
            if (rerender) {
                refreshInboxData();
            }
            return [];
        }

        try {
            const snapshot = await window.db.collection(TENANTS_COLLECTION)
                .where('isDeleted', '==', false)
                .orderBy('updatedAt', 'desc')
                .limit(20)
                .get();
            const rows = snapshot.docs.map((doc) => ({
                id: doc.id,
                uid: String(doc.data()?.uid || doc.id || '').trim(),
                ...normalizeFirestoreValue(doc.data() || {}),
            }));
            applyFirestoreTenantRows(rows, { rerender });
            return rows;
        } catch (error) {
            console.warn('Could not refresh tenant directory for admin inbox:', error);
            if (rerender) {
                refreshInboxData();
            }
            return [];
        }
    }

    async function fetchAdminTicketRows() {
        const snapshot = await window.db.collection(SUPPORT_TICKETS_COLLECTION)
            .where('isDeleted', '==', false)
            .orderBy('createdAt', 'desc')
            .limit(20)
            .get();
        return snapshot.docs.map((doc) => ({
            id: doc.id,
            ...normalizeFirestoreValue(doc.data() || {}),
        }));
    }

    async function refreshAdminTickets({ rerender = true, showError = false } = {}) {
        if (state.ticketsRefreshPromise) {
            return state.ticketsRefreshPromise;
        }

        state.ticketsRefreshPromise = (async () => {
            setInboxRefreshButtonState('refreshAdminTicketsBtn', true);

            try {
                if (!state.hasLoadedFirestoreTenants) {
                    await refreshAdminTenantDirectory({ rerender: false });
                }
                const rows = window.db?.collection ? await fetchAdminTicketRows() : getAllTicketsFromStorage();
                setTicketRows(rows, { rerender });
                return rows;
            } catch (error) {
                console.warn('Could not refresh admin tickets:', error);
                if (showError && typeof window.showNotification === 'function') {
                    window.showNotification('Could not refresh tickets right now.', 'error');
                }
                if (rerender) {
                    refreshInboxData();
                }
                throw error;
            } finally {
                setInboxRefreshButtonState('refreshAdminTicketsBtn', false);
            }
        })();

        try {
            return await state.ticketsRefreshPromise;
        } finally {
            state.ticketsRefreshPromise = null;
        }
    }

    async function fetchAdminPromissoryRows() {
        const snapshot = await window.db.collection(PROMISSORY_COLLECTION)
            .where('isDeleted', '==', false)
            .orderBy('createdAt', 'desc')
            .limit(20)
            .get();
        return snapshot.docs.map((doc) => ({
            id: doc.id,
            ...normalizeFirestoreValue(doc.data() || {}),
        }));
    }

    async function refreshAdminPromissory({ rerender = true, showError = false } = {}) {
        if (state.promissoryRefreshPromise) {
            return state.promissoryRefreshPromise;
        }

        state.promissoryRefreshPromise = (async () => {
            setInboxRefreshButtonState('refreshAdminPromissoryBtn', true);

            try {
                if (!state.hasLoadedFirestoreTenants) {
                    await refreshAdminTenantDirectory({ rerender: false });
                }
                const rows = window.db?.collection ? await fetchAdminPromissoryRows() : getAllPromissoryFromStorage();
                setPromissoryRows(rows, { rerender });
                return rows;
            } catch (error) {
                console.warn('Could not refresh admin promissory requests:', error);
                if (showError && typeof window.showNotification === 'function') {
                    window.showNotification('Could not refresh promissory requests right now.', 'error');
                }
                if (rerender) {
                    refreshInboxData();
                }
                throw error;
            } finally {
                setInboxRefreshButtonState('refreshAdminPromissoryBtn', false);
            }
        })();

        try {
            return await state.promissoryRefreshPromise;
        } finally {
            state.promissoryRefreshPromise = null;
        }
    }

    async function refreshAdminAnnouncements({ rerender = true, showError = false } = {}) {
        if (state.announcementsRefreshPromise) return state.announcementsRefreshPromise;

        state.announcementsRefreshPromise = (async () => {
            setInboxRefreshButtonState('refreshAdminInboxBtn', true);

            try {
                await refreshAdminAnnouncementsCache({ ttlMs: ADMIN_ANNOUNCEMENTS_TTL_MS, rerender });
                return true;
            } catch (error) {
                console.warn('Could not refresh admin announcements:', error);
                if (showError && typeof window.showNotification === 'function') {
                    window.showNotification('Could not refresh announcements right now.', 'error');
                }
                if (rerender) {
                    renderAnnouncementsTab();
                }
                throw error;
            } finally {
                setInboxRefreshButtonState('refreshAdminInboxBtn', false);
            }
        })();

        try {
            return await state.announcementsRefreshPromise;
        } finally {
            state.announcementsRefreshPromise = null;
        }
    }

    function resolveTicketStatus(ticket) {
        if (isStorageFlagTrue(getTicketCancelledKey(ticket.id))) return 'cancelled';
        return normalizeStatus(ticket.status);
    }

    function resolvePromissoryStatus(request) {
        if (isStorageFlagTrue(getPromissoryCancelledKey(request.id))) return 'cancelled';
        return normalizeStatus(request.status);
    }

    function loadTicketsIntoState() {
        const tenantMap = getMergedTenantMap();
        const sourceTickets = state.hasLoadedFirestoreTickets ? state.firestoreTickets : getAllTicketsFromStorage();

        state.tickets = sourceTickets
            .map((ticket) => {
                const id = String(ticket.id || '').trim();
                if (!id) return null;

                const tenantDoc = getTenantDocForRecord(ticket, tenantMap);
                const resolvedStatus = resolveTicketStatus({ ...ticket, id });

                return {
                    ...ticket,
                    id,
                    status: resolvedStatus,
                    tenantName: buildTenantName(tenantDoc, ticket.tenantName),
                    tenantEmail: safeText(ticket.tenantEmail || tenantDoc.email, 'N/A'),
                    roomNumber: safeText(ticket.roomNumber || tenantDoc.roomNumber || tenantDoc.room, 'N/A'),
                };
            })
            .filter(Boolean)
            .sort((a, b) => toMillis(b.createdAt || b.timestamp) - toMillis(a.createdAt || a.timestamp));
    }

    function loadProfileUpdatesIntoState() {
        const sourceUpdates = state.hasLoadedFirestoreProfileUpdates
            ? state.firestoreProfileUpdates
            : getAllProfileUpdatesFromStorage();

        state.profileUpdates = sourceUpdates
            .map((notification) => {
                const id = String(notification.id || '').trim();
                if (!id) return null;
                if (String(notification.type || '').trim() !== 'tenant_profile_updated') return null;

                const changedFields = normalizeChangedFields(notification.changedFields);

                return {
                    ...notification,
                    id,
                    tenantUid: String(notification.tenantUid || notification.createdBy || '').trim(),
                    tenantName: safeText(notification.tenantName, 'Unknown Tenant'),
                    tenantEmail: safeText(notification.tenantEmail, 'N/A'),
                    changedFields,
                    changedFieldsLabel: formatChangedFields(changedFields),
                };
            })
            .filter(Boolean)
            .sort((a, b) => toMillis(b.createdAt || b.timestamp) - toMillis(a.createdAt || a.timestamp));
    }

    function loadPromissoryIntoState() {
        const tenantMap = getMergedTenantMap();
        const sourcePromissory = state.hasLoadedFirestorePromissory ? state.firestorePromissory : getAllPromissoryFromStorage();

        state.promissory = sourcePromissory
            .map((request) => {
                const id = String(request.id || '').trim();
                if (!id) return null;

                const tenantDoc = getTenantDocForRecord(request, tenantMap);
                const resolvedStatus = resolvePromissoryStatus({ ...request, id });

                return {
                    ...request,
                    id,
                    status: resolvedStatus,
                    tenantName: buildTenantName(tenantDoc, request.tenantName),
                    tenantEmail: safeText(request.tenantEmail || tenantDoc.email, 'N/A'),
                    roomNumber: safeText(request.roomNumber || tenantDoc.roomNumber || tenantDoc.room, 'N/A'),
                };
            })
            .filter(Boolean)
            .sort((a, b) => toMillis(b.createdAt || b.timestamp) - toMillis(a.createdAt || a.timestamp));
    }

    function refreshInboxData({ rerender = true } = {}) {
        loadProfileUpdatesIntoState();
        loadTicketsIntoState();
        loadPromissoryIntoState();

        if (state.activeTicketId) {
            const activeTicket = getTicketById(state.activeTicketId);
            if (activeTicket) {
                populateTicketModal(activeTicket);
            } else {
                closeTicketDetails();
            }
        }

        if (state.activePromissoryId) {
            const activeRequest = getPromissoryById(state.activePromissoryId);
            if (activeRequest) {
                populatePromissoryModal(activeRequest);
            } else {
                closePromissoryDetails();
            }
        }

        if (rerender) {
            renderActiveTab();
        }
    }

    function shouldRefreshInboxForStorageKey(storageKey) {
        if (!storageKey) return false;

        return (
            storageKey === PROFILE_UPDATES_STORAGE_KEY
            ||
            storageKey === TICKETS_STORAGE_KEY
            || storageKey === PROMISSORY_STORAGE_KEY
            || storageKey.startsWith('quarto_announcement_read_')
            || storageKey.startsWith('quarto_profile_update_read_')
            || storageKey.startsWith('quarto_ticket_read_')
            || storageKey.startsWith('quarto_ticket_cancelled_')
            || storageKey.startsWith('quarto_promissory_read_')
            || storageKey.startsWith('quarto_promissory_cancelled_')
        );
    }

    function getAnnouncementSourceRows() {
        const announcements = announcementState?.getCachedAnnouncements
            ? announcementState.getCachedAnnouncements()
            : parseJSONArray(localStorage.getItem('quarto_announcements'));

        return decorateInboxItems('announcements', announcements
            .filter((item) => shouldShowAnnouncementInAdminInbox(item)));
    }

    async function refreshAdminAnnouncementsCache({ ttlMs = ADMIN_ANNOUNCEMENTS_TTL_MS, rerender = true } = {}) {
        try {
            const bridge = window.QuartoAdminCacheBridge;
            if (typeof bridge?.refreshAnnouncementsCache === 'function') {
                await bridge.refreshAnnouncementsCache({
                    ttlMs,
                    source: 'admin-inbox-refresh',
                });
            } else {
                const ds = window.QuartoDataStore;
                if (ds?.fetchWithTTL) {
                    const rows = await ds.fetchWithTTL('managed_announcements', ttlMs);
                    if (announcementState?.setCachedAnnouncements) {
                        announcementState.setCachedAnnouncements(rows || [], { source: 'admin-inbox-refresh' });
                    } else {
                        localStorage.setItem('quarto_announcements', JSON.stringify(Array.isArray(rows) ? rows : []));
                    }
                }
            }
        } catch (error) {
            console.warn('Could not refresh admin announcements cache:', error);
        }

        if (rerender) {
            renderAnnouncementsTab();
        }
    }

    function getAnnouncementRows() {
        const searchText = getSearchText();
        const rows = getAnnouncementSourceRows()
            .filter((item) => {
                if (!searchText) return true;

                const haystack = [
                    item.subject,
                    item.message,
                    item.recipient,
                    item.category,
                    item.noticeType,
                    item.priority,
                ]
                    .map((value) => String(value || '').toLowerCase())
                    .join(' ');

                return haystack.includes(searchText);
            });

        return filterDecoratedInboxItemsByPriority(rows);
    }

    async function maybeBackfillAnnouncementAudience() {
        if (!window.db?.collection || !announcementState?.buildAnnouncementBackfillPayload) return;

        const tenants = getAnnouncementBackfillTenants();
        if (tenants.length === 0) return;

        const rows = announcementState?.getCachedAnnouncements
            ? announcementState.getCachedAnnouncements()
            : parseJSONArray(localStorage.getItem('quarto_announcements'));

        const pendingUpdates = rows
            .map((item) => {
                const normalizedId = String(item?.id || '').trim();
                if (!normalizedId || state.announcementBackfillInFlightIds.has(normalizedId)) return null;

                const payload = announcementState.buildAnnouncementBackfillPayload(item, { tenants });
                if (!payload?.shouldUpdate) return null;

                return {
                    id: normalizedId,
                    data: payload.data,
                };
            })
            .filter(Boolean);

        if (pendingUpdates.length === 0) return;

        pendingUpdates.forEach((item) => state.announcementBackfillInFlightIds.add(item.id));

        try {
            for (const item of pendingUpdates) {
                await window.db.collection('managed_announcements').doc(item.id).set(item.data, { merge: true });
            }
        } catch (error) {
            console.error('Failed to backfill announcement audience fields:', error);
        } finally {
            pendingUpdates.forEach((item) => state.announcementBackfillInFlightIds.delete(item.id));
        }
    }

    function renderAnnouncementsTab() {
        const cardsContainer = document.getElementById('announcementsCards');
        const empty = document.getElementById('announcementsEmpty');
        if (!cardsContainer || !empty) return;

        const rows = getAnnouncementRows();

        if (rows.length === 0) {
            cardsContainer.innerHTML = '';
            empty.style.display = 'block';
            return;
        }

        empty.style.display = 'none';
        cardsContainer.innerHTML = rows
            .map((item) => {
                const category = safeText(item.category || item.noticeType || 'General', 'General');
                const priorityKey = item._inboxPriorityKey || normalizePriority(item.priority);
                const postedDate = formatDateTime(item.timestamp || item.id);
                const scheduledDate = item.scheduleDate ? formatDate(item.scheduleDate) : 'Not scheduled';
                const subject = safeText(item.subject, 'Untitled');
                const message = safeText(item.message, 'N/A');
                const preview = truncateText(message, 170);

                return `
                    <article class="inbox-card inbox-card-announcement ${escapeHtml(getInboxCardStateClass(item))}" data-id="${escapeHtml(String(item.id))}" data-read-state="${escapeHtml(getInboxReadStateClass(item))}">
                        <div class="inbox-card-header">
                            ${buildInboxTitleHtml(subject)}
                            <div class="inbox-badges">
                                <span class="inbox-pill inbox-pill-category">${escapeHtml(category)}</span>
                                ${buildInboxPriorityPill(priorityKey)}
                                ${buildInboxReadPill(item)}
                            </div>
                        </div>

                        <p class="inbox-card-message">${escapeHtml(preview)}</p>

                        <div class="inbox-card-meta">
                            <span><strong>To:</strong> ${escapeHtml(getAnnouncementRecipientDisplay(item))}</span>
                            <span><strong>Scheduled:</strong> ${escapeHtml(scheduledDate)}</span>
                            <span><strong>Posted:</strong> ${escapeHtml(postedDate)}</span>
                        </div>

                        <div class="inbox-card-actions">
                            <button class="btn-card btn-card-secondary" data-action="view-announcement" data-id="${escapeHtml(String(item.id))}">View</button>
                            <button class="btn-card btn-card-danger" data-action="delete-announcement" data-id="${escapeHtml(String(item.id))}">Delete</button>
                        </div>
                    </article>
                `;
            })
            .join('');
    }

    function renderProfileUpdatesTab() {
        const cardsContainer = document.getElementById('profileUpdatesCards');
        const empty = document.getElementById('profileUpdatesEmpty');
        if (!cardsContainer || !empty) return;

        const filtered = filterDecoratedInboxItemsByPriority(decorateInboxItems('profile-updates', filterBySearch(state.profileUpdates, [
            'tenantName',
            'tenantEmail',
            'changedFieldsLabel',
        ])));

        if (filtered.length === 0) {
            cardsContainer.innerHTML = '';
            empty.style.display = 'block';
            return;
        }

        empty.style.display = 'none';
        cardsContainer.innerHTML = filtered
            .map((item) => `
                <article class="inbox-card inbox-card-profile-update ${escapeHtml(getInboxCardStateClass(item))}" data-id="${escapeHtml(item.id)}" data-read-state="${escapeHtml(getInboxReadStateClass(item))}">
                    <div class="inbox-card-header">
                        ${buildInboxTitleHtml(`${safeText(item.tenantName, 'Unknown Tenant')} updated profile`)}
                        <div class="inbox-badges">
                            <span class="inbox-pill inbox-pill-category">Profile Update</span>
                            ${buildInboxPriorityPill(item._inboxPriorityKey || 'medium')}
                            ${buildInboxReadPill(item)}
                        </div>
                    </div>

                    <div class="inbox-card-meta">
                        <span><strong>Email:</strong> ${escapeHtml(safeText(item.tenantEmail, 'N/A'))}</span>
                        <span><strong>Changed:</strong> ${escapeHtml(item.changedFieldsLabel)}</span>
                        <span><strong>Updated:</strong> ${escapeHtml(formatDateTime(item.createdAt || item.timestamp))}</span>
                    </div>

                    <div class="inbox-card-actions">
                        <a class="btn-card btn-card-secondary" href="../admin/tenants.html" data-action="view-profile-update" data-id="${escapeHtml(item.id)}">View Tenant</a>
                        <button class="btn-card btn-card-danger" data-action="delete-profile-update" data-id="${escapeHtml(item.id)}">Delete</button>
                    </div>
                </article>
            `)
            .join('');
    }

    function filterBySearch(items, fields) {
        const searchText = getSearchText();
        if (!searchText) return items;

        return items.filter((item) => {
            const haystack = fields.map((field) => String(item[field] || '').toLowerCase()).join(' ');
            return haystack.includes(searchText);
        });
    }

    function renderTicketsTab() {
        const cardsContainer = document.getElementById('ticketsCards');
        const empty = document.getElementById('ticketsEmpty');
        if (!cardsContainer || !empty) return;

        const filtered = filterDecoratedInboxItemsByPriority(decorateInboxItems('tickets', filterBySearch(state.tickets, [
            'tenantName',
            'tenantEmail',
            'roomNumber',
            'subject',
            'category',
            'status',
            'priority',
            'detailedDescription',
        ])));

        if (filtered.length === 0) {
            cardsContainer.innerHTML = '';
            empty.style.display = 'block';
            return;
        }

        empty.style.display = 'none';
        cardsContainer.innerHTML = filtered
            .map((ticket) => {
                const status = normalizeStatus(ticket.status);
                const priority = ticket._inboxPriorityKey || normalizePriority(ticket.priority);

                return `
                    <article class="inbox-card inbox-card-ticket ${escapeHtml(getInboxCardStateClass(ticket))}" data-id="${escapeHtml(ticket.id)}" data-read-state="${escapeHtml(getInboxReadStateClass(ticket))}">
                        <div class="inbox-card-header">
                            ${buildInboxTitleHtml(safeText(ticket.subject, 'Untitled Ticket'))}
                            <div class="inbox-badges">
                                <span class="inbox-pill inbox-pill-category">${escapeHtml(safeText(ticket.category, 'N/A'))}</span>
                                ${buildInboxPriorityPill(priority)}
                                <span class="inbox-pill inbox-pill-status ${escapeHtml(status)}">${escapeHtml(formatStatusLabel(status))}</span>
                                ${buildInboxReadPill(ticket)}
                            </div>
                        </div>

                        <div class="inbox-card-meta">
                            <span><strong>Tenant:</strong> ${escapeHtml(safeText(ticket.tenantName, 'Unknown Tenant'))}</span>
                            <span><strong>Room:</strong> ${escapeHtml(safeText(ticket.roomNumber))}</span>
                            <span><strong>Submitted:</strong> ${escapeHtml(formatDateTime(ticket.createdAt || ticket.timestamp))}</span>
                        </div>

                        <div class="inbox-card-actions">
                            <button class="btn-card btn-card-secondary" data-action="view-ticket" data-id="${escapeHtml(ticket.id)}">View</button>
                            <button class="btn-card btn-card-danger" data-action="delete-ticket" data-id="${escapeHtml(ticket.id)}">Delete</button>
                        </div>
                    </article>
                `;
            })
            .join('');
    }

    function renderPromissoryTab() {
        const cardsContainer = document.getElementById('promissoryCards');
        const empty = document.getElementById('promissoryEmpty');
        if (!cardsContainer || !empty) return;

        const filtered = filterDecoratedInboxItemsByPriority(decorateInboxItems('promissory-notes', filterBySearch(state.promissory, [
            'tenantName',
            'tenantEmail',
            'roomNumber',
            'dueAmount',
            'status',
            'reasonCategory',
            'detailedExplanation',
            'detailedExplaination',
        ])));

        if (filtered.length === 0) {
            cardsContainer.innerHTML = '';
            empty.style.display = 'block';
            return;
        }

        empty.style.display = 'none';
        cardsContainer.innerHTML = filtered
            .map((request) => {
                const status = normalizeStatus(request.status);

                return `
                    <article class="inbox-card inbox-card-promissory ${escapeHtml(getInboxCardStateClass(request))}" data-id="${escapeHtml(request.id)}" data-read-state="${escapeHtml(getInboxReadStateClass(request))}">
                        <div class="inbox-card-header">
                            ${buildInboxTitleHtml(`${safeText(request.tenantName, 'Unknown Tenant')} · Room ${safeText(request.roomNumber, 'N/A')}`)}
                            <div class="inbox-badges">
                                ${buildInboxPriorityPill(request._inboxPriorityKey || 'high')}
                                <span class="inbox-pill inbox-pill-status ${escapeHtml(status)}">${escapeHtml(formatStatusLabel(status))}</span>
                                ${buildInboxReadPill(request)}
                            </div>
                        </div>

                        <div class="inbox-card-meta">
                            <span><strong>Current Due Amount:</strong> ${escapeHtml(formatCurrency(parseAmount(request.dueAmount)))}</span>
                            <span><strong>Original Due Date:</strong> ${escapeHtml(formatDate(request.originalDueDate))}</span>
                            <span><strong>Proposed Payment Date:</strong> ${escapeHtml(formatDate(request.proposedDate))}</span>
                            <span><strong>Reason:</strong> ${escapeHtml(safeText(request.reasonCategory, 'N/A'))}</span>
                            <span><strong>Submitted:</strong> ${escapeHtml(formatDateTime(request.createdAt || request.timestamp))}</span>
                        </div>

                        <div class="inbox-card-actions">
                            <button class="btn-card btn-card-secondary" data-action="view-promissory" data-id="${escapeHtml(request.id)}">View</button>
                            <button class="btn-card btn-card-danger" data-action="delete-promissory" data-id="${escapeHtml(request.id)}">Delete</button>
                        </div>
                    </article>
                `;
            })
            .join('');
    }

    function setActiveTabClasses() {
        document.querySelectorAll('.tab-btn').forEach((btn) => btn.classList.remove('active'));
        document.querySelectorAll('.tab-content').forEach((content) => content.classList.remove('active'));

        const tabIndex = ['announcements', 'profile-updates', 'tickets', 'promissory-notes'].indexOf(state.activeTab);
        const tabBtn = document.querySelectorAll('.tabs-header .tab-btn')[tabIndex];
        if (tabBtn) tabBtn.classList.add('active');

        const tabContent = document.getElementById(`${state.activeTab}-tab`);
        if (tabContent) tabContent.classList.add('active');
    }

    function renderActiveTab() {
        if (state.activeTab === 'announcements') {
            renderAnnouncementsTab();
            return;
        }

        if (state.activeTab === 'tickets') {
            renderTicketsTab();
            return;
        }

        if (state.activeTab === 'profile-updates') {
            renderProfileUpdatesTab();
            return;
        }

        renderPromissoryTab();
    }

    function switchInboxTab(tabName, evt) {
        if (!VALID_TABS.has(tabName)) return;

        state.activeTab = tabName;
        setActiveTabClasses();

        if (evt?.currentTarget) {
            document.querySelectorAll('.tabs-header .tab-btn').forEach((btn) => btn.classList.remove('active'));
            evt.currentTarget.classList.add('active');
        }

        window.location.hash = tabName;
        renderActiveTab();
    }
    window.switchInboxTab = switchInboxTab;

    function initTabFromHash() {
        const hash = window.location.hash.replace('#', '');
        state.activeTab = VALID_TABS.has(hash) ? hash : 'announcements';
        setActiveTabClasses();
    }

    function getAnnouncementById(announcementId) {
        return getAnnouncementSourceRows().find((item) => String(item.id) === String(announcementId));
    }

    function removeAnnouncementFromLocal(announcementId, detail = {}) {
        if (announcementState?.removeCachedAnnouncement) {
            announcementState.removeCachedAnnouncement(announcementId, detail);
            return;
        }

        const all = parseJSONArray(localStorage.getItem('quarto_announcements'));
        const next = all.filter((item) => String(item.id) !== String(announcementId));
        localStorage.setItem('quarto_announcements', JSON.stringify(next));
        window.dispatchEvent(new CustomEvent('quarto:announcements-updated', {
            detail: {
                storageKey: 'quarto_announcements',
                count: next.length,
                ...detail,
            }
        }));
    }

    async function deleteAnnouncementEverywhere(announcementId) {
        const announcement = getAnnouncementById(announcementId);
        if (window.db) {
            await window.db.collection('managed_announcements').doc(String(announcementId)).delete();
        }

        setInboxItemRead('announcements', announcementId, false);
        removeAnnouncementFromLocal(announcementId, { source: 'admin-delete' });
        renderAnnouncementsTab();
        logRecentActivity({
            action: 'announcement_deleted',
            icon: '📢',
            summaryText: `Deleted announcement "${safeText(announcement?.subject, 'Untitled')}"`,
            details: 'Deleted an announcement from the admin inbox.',
            targetType: 'announcement',
            targetId: String(announcementId),
            targetLabel: safeText(announcement?.subject, 'Untitled'),
            before: announcement || null,
            after: null,
        });
    }

    function openAnnouncementDetails(announcementId) {
        const item = getAnnouncementById(announcementId);
        if (!item) return;

        state.activeAnnouncementId = String(announcementId);
        setInboxItemRead('announcements', announcementId);

        document.getElementById('adminAnnouncementModalSubject').textContent = safeText(item.subject, 'Untitled');
        document.getElementById('adminAnnouncementModalRecipient').textContent = getAnnouncementRecipientDisplay(item);
        document.getElementById('adminAnnouncementModalCategory').textContent = safeText(item.category || item.noticeType || 'General', 'General');
        document.getElementById('adminAnnouncementModalPriority').textContent = safeText(item.priority, 'Low');
        document.getElementById('adminAnnouncementModalSchedule').textContent = item.scheduleDate ? formatDate(item.scheduleDate) : 'Not scheduled';
        document.getElementById('adminAnnouncementModalPosted').textContent = formatDateTime(item.timestamp || item.id);
        document.getElementById('adminAnnouncementModalMessage').textContent = safeText(item.message, 'N/A');

        renderAnnouncementsTab();
        openOverlayModal('adminAnnouncementDetailsModal');
    }

    function closeAnnouncementDetails() {
        state.activeAnnouncementId = null;
        closeOverlayModal('adminAnnouncementDetailsModal');
    }

    function getTicketById(ticketId) {
        return state.tickets.find((item) => String(item.id) === String(ticketId));
    }

    function populateTicketModal(ticket) {
        const detailedDescription = ticket.detailedDescription || ticket.description || 'N/A';
        const status = normalizeStatus(ticket.status);
        const statusEl = document.getElementById('adminTicketModalStatus');

        document.getElementById('adminTicketModalTenantName').textContent = safeText(ticket.tenantName, 'Unknown Tenant');
        document.getElementById('adminTicketModalRoom').textContent = safeText(ticket.roomNumber, 'N/A');
        document.getElementById('adminTicketModalSubject').textContent = safeText(ticket.subject, 'Untitled');
        document.getElementById('adminTicketModalCategory').textContent = safeText(ticket.category, 'N/A');
        document.getElementById('adminTicketModalPriority').textContent = safeText(ticket.priority, 'Low');
        if (statusEl) {
            statusEl.textContent = formatStatusLabel(status);
            statusEl.className = `request-status ${status}`;
        }
        document.getElementById('adminTicketModalSubmittedDate').textContent = formatDateTime(ticket.createdAt || ticket.timestamp);
        document.getElementById('adminTicketModalContact').textContent = safeText(ticket.contactNumber || ticket.phoneNumber, 'N/A');
        document.getElementById('adminTicketModalEmail').textContent = safeText(ticket.emailAddress || ticket.email, 'N/A');
        document.getElementById('adminTicketModalDescription').textContent = safeText(detailedDescription, 'N/A');

        const rejectBtn = document.getElementById('adminTicketModalRejectBtn');
        const approveBtn = document.getElementById('adminTicketModalApproveBtn');
        const isCancelled = status === 'cancelled';

        if (approveBtn) approveBtn.disabled = status === 'approved' || isCancelled;
        if (rejectBtn) rejectBtn.disabled = status === 'rejected' || isCancelled;
    }

    function openTicketDetails(ticketId) {
        const ticket = getTicketById(ticketId);
        if (!ticket) return;

        state.activeTicketId = String(ticketId);
        setInboxItemRead('tickets', ticketId);
        populateTicketModal(ticket);
        openOverlayModal('adminTicketDetailsModal');
        renderTicketsTab();
    }

    function closeTicketDetails() {
        state.activeTicketId = null;
        closeOverlayModal('adminTicketDetailsModal');
    }

    async function deleteTicket(ticketId) {
        const ticket = getTicketById(ticketId);
        if (window.db) {
            await window.db.collection(SUPPORT_TICKETS_COLLECTION).doc(String(ticketId)).delete();
        }

        setTicketRows(removeInboxRow(state.hasLoadedFirestoreTickets ? state.firestoreTickets : getAllTicketsFromStorage(), ticketId));

        setInboxItemRead('tickets', ticketId, false);
        localStorage.removeItem(getTicketCancelledKey(ticketId));
        logRecentActivity({
            action: 'support_ticket_deleted',
            icon: '🗑️',
            summaryText: `Deleted support ticket "${safeText(ticket?.subject, 'Untitled')}" from ${getInboxTenantLabel(ticket)}`,
            details: 'Deleted a support ticket from the inbox.',
            targetType: 'support_ticket',
            targetId: String(ticketId),
            targetLabel: safeText(ticket?.subject, 'Untitled'),
            before: ticket || null,
            after: null,
        });
    }

    async function updateTicketStatus(ticketId, nextStatus) {
        const ticket = getTicketById(ticketId);
        const normalizedNextStatus = normalizeStatus(nextStatus);
        const reviewedAt = new Date().toISOString();
        if (window.db) {
            await window.db.collection(SUPPORT_TICKETS_COLLECTION).doc(String(ticketId)).update({
                status: normalizedNextStatus,
                reviewedAt: firebase.firestore.FieldValue.serverTimestamp(),
            });
        }

        setTicketRows(upsertInboxRow(
            state.hasLoadedFirestoreTickets ? state.firestoreTickets : getAllTicketsFromStorage(),
            {
                ...(ticket || {}),
                id: String(ticketId),
                status: normalizedNextStatus,
                reviewedAt,
            }
        ));

        setInboxItemRead('tickets', ticketId);
        logRecentActivity({
            action: `support_ticket_${normalizedNextStatus}`,
            icon: normalizedNextStatus === 'approved' ? '✅' : '❌',
            summaryText: `${formatStatusLabel(normalizedNextStatus)} support ticket "${safeText(ticket?.subject, 'Untitled')}" from ${getInboxTenantLabel(ticket)}`,
            details: `Changed support ticket status to ${formatStatusLabel(normalizedNextStatus)}.`,
            targetType: 'support_ticket',
            targetId: String(ticketId),
            targetLabel: safeText(ticket?.subject, 'Untitled'),
            before: ticket || null,
            after: {
                ...(ticket || {}),
                status: normalizedNextStatus,
                reviewedAt,
            },
        });
    }

    async function updatePromissoryStatus(requestId, nextStatus) {
        const request = getPromissoryById(requestId);
        const normalizedNextStatus = normalizeStatus(nextStatus);
        const reviewedAt = new Date().toISOString();
        if (window.db) {
            await window.db.collection(PROMISSORY_COLLECTION).doc(String(requestId)).update({
                status: normalizedNextStatus,
                reviewedAt: firebase.firestore.FieldValue.serverTimestamp(),
            });
        }

        setPromissoryRows(upsertInboxRow(
            state.hasLoadedFirestorePromissory ? state.firestorePromissory : getAllPromissoryFromStorage(),
            {
                ...(request || {}),
                id: String(requestId),
                status: normalizedNextStatus,
                reviewedAt,
            }
        ));

        setInboxItemRead('promissory-notes', requestId);
        logRecentActivity({
            action: `promissory_${normalizedNextStatus}`,
            icon: normalizedNextStatus === 'approved' ? '✅' : '❌',
            summaryText: `${formatStatusLabel(normalizedNextStatus)} promissory request for ${getInboxTenantLabel(request)}`,
            details: `Changed promissory request status to ${formatStatusLabel(normalizedNextStatus)}.`,
            targetType: 'promissory_request',
            targetId: String(requestId),
            targetLabel: getInboxTenantLabel(request),
            before: request || null,
            after: {
                ...(request || {}),
                status: normalizedNextStatus,
                reviewedAt,
            },
        });
    }

    async function deletePromissoryRequest(requestId) {
        const request = getPromissoryById(requestId);
        if (window.db) {
            await window.db.collection(PROMISSORY_COLLECTION).doc(String(requestId)).delete();
        }

        setPromissoryRows(removeInboxRow(
            state.hasLoadedFirestorePromissory ? state.firestorePromissory : getAllPromissoryFromStorage(),
            requestId
        ));

        setInboxItemRead('promissory-notes', requestId, false);
        localStorage.removeItem(getPromissoryCancelledKey(requestId));
        logRecentActivity({
            action: 'promissory_deleted',
            icon: '🗑️',
            summaryText: `Deleted promissory request for ${getInboxTenantLabel(request)}`,
            details: 'Deleted a promissory request from the inbox.',
            targetType: 'promissory_request',
            targetId: String(requestId),
            targetLabel: getInboxTenantLabel(request),
            before: request || null,
            after: null,
        });
    }

    async function deleteProfileUpdate(notificationId) {
        setInboxItemRead('profile-updates', notificationId, false);

        if (window.db) {
            await window.db.collection(ADMIN_NOTIFICATIONS_COLLECTION).doc(String(notificationId)).delete();
        }

        setProfileUpdatesRows(removeInboxRow(
            state.hasLoadedFirestoreProfileUpdates ? state.firestoreProfileUpdates : getAllProfileUpdatesFromStorage(),
            notificationId
        ));
    }

    function getPromissoryById(requestId) {
        return state.promissory.find((item) => String(item.id) === String(requestId));
    }

    function populatePromissoryModal(request) {
        const status = normalizeStatus(request.status);
        const statusEl = document.getElementById('adminModalStatus');
        if (statusEl) {
            statusEl.textContent = formatStatusLabel(status);
            statusEl.className = `request-status ${status}`;
        }

        const explanation = request.detailedExplanation || request.detailedExplaination || request.explanation || 'N/A';

        document.getElementById('adminModalTenantName').textContent = safeText(request.tenantName, 'Unknown Tenant');
        document.getElementById('adminModalTenantEmail').textContent = safeText(request.tenantEmail, 'N/A');
        document.getElementById('adminModalRoom').textContent = safeText(request.roomNumber, 'N/A');
        document.getElementById('adminModalContact').textContent = safeText(request.contactNumber, 'N/A');
        document.getElementById('adminModalAmount').textContent = formatCurrency(parseAmount(request.dueAmount));
        document.getElementById('adminModalReason').textContent = safeText(request.reasonCategory, 'N/A');
        document.getElementById('adminModalOriginalDue').textContent = formatDate(request.originalDueDate);
        document.getElementById('adminModalProposedDate').textContent = formatDate(request.proposedDate);

        const acceptedTerms = request.termsCondition === true || ['true', 'yes', 'agreed'].includes(String(request.termsCondition || '').toLowerCase());
        document.getElementById('adminModalTermsCondition').textContent = acceptedTerms ? 'Agreed' : 'Not Agreed';
        document.getElementById('adminModalExplanation').textContent = safeText(explanation, 'N/A');
        document.getElementById('adminModalSubmittedOn').textContent = `Submitted on ${formatDateTime(request.createdAt || request.timestamp)}`;

        const rejectBtn = document.getElementById('adminModalRejectBtn');
        const approveBtn = document.getElementById('adminModalApproveBtn');

        const isCancelled = status === 'cancelled';

        if (approveBtn) approveBtn.disabled = status === 'approved' || isCancelled;
        if (rejectBtn) rejectBtn.disabled = status === 'rejected' || isCancelled;
    }

    function openPromissoryDetails(requestId) {
        const request = getPromissoryById(requestId);
        if (!request) return;

        state.activePromissoryId = String(requestId);
        setInboxItemRead('promissory-notes', requestId);
        populatePromissoryModal(request);
        openOverlayModal('adminRequestDetailsModal');
        renderPromissoryTab();
    }

    function closePromissoryDetails() {
        state.activePromissoryId = null;
        closeOverlayModal('adminRequestDetailsModal');
    }

    function openActionConfirmModal({ title, message, confirmText, confirmKind = 'danger', onConfirm }) {
        const modal = document.getElementById('adminActionConfirmModal');
        if (!modal) {
            onConfirm();
            return;
        }

        state.pendingActionConfirm = onConfirm;

        document.getElementById('adminConfirmTitle').textContent = title;
        document.getElementById('adminConfirmMessage').textContent = message;

        const submitBtn = document.getElementById('adminConfirmSubmitBtn');
        if (submitBtn) {
            submitBtn.textContent = confirmText;
            submitBtn.classList.toggle('btn-success', confirmKind === 'success');
            submitBtn.classList.toggle('btn-danger', confirmKind !== 'success');
        }

        openOverlayModal('adminActionConfirmModal');
    }

    function closeActionConfirmModal() {
        state.pendingActionConfirm = null;
        closeOverlayModal('adminActionConfirmModal');
    }

    async function finalizeActionConfirm() {
        try {
            if (typeof state.pendingActionConfirm === 'function') {
                await state.pendingActionConfirm();
            }
        } catch (error) {
            console.error('Action failed:', error);
            if (typeof window.showNotification === 'function') {
                window.showNotification('Action failed. Please try again.', 'error');
            } else {
                console.log('Action failed. Please try again.');
            }
        } finally {
            closeActionConfirmModal();
        }
    }

    function bindEvents() {
        document.getElementById('searchInbox')?.addEventListener('input', renderActiveTab);
        document.getElementById('filterInboxPriority')?.addEventListener('change', renderActiveTab);
        document.getElementById('refreshAdminTicketsBtn')?.addEventListener('click', () => {
            refreshAdminTickets({ showError: true }).catch((error) => {
                console.error('Failed to refresh admin tickets:', error);
            });
        });
        document.getElementById('refreshAdminInboxBtn')?.addEventListener('click', () => {
            refreshAdminAnnouncements({ showError: true }).catch((error) => {
                console.error('Failed to refresh admin announcements:', error);
            });
        });
        document.getElementById('refreshAdminPromissoryBtn')?.addEventListener('click', () => {
            refreshAdminPromissory({ showError: true }).catch((error) => {
                console.error('Failed to refresh admin promissory requests:', error);
            });
        });

        document.getElementById('announcementsCards')?.addEventListener('click', (event) => {
            const viewBtn = event.target.closest('[data-action="view-announcement"]');
            if (viewBtn) {
                openAnnouncementDetails(viewBtn.dataset.id);
                return;
            }

            const deleteBtn = event.target.closest('[data-action="delete-announcement"]');
            if (!deleteBtn) return;

            const id = deleteBtn.dataset.id;
            openActionConfirmModal({
                title: 'Delete Announcement',
                message: 'Delete this announcement from admin and tenant inbox views?',
                confirmText: 'Delete',
                confirmKind: 'danger',
                onConfirm: async () => {
                    await deleteAnnouncementEverywhere(id);
                    closeAnnouncementDetails();
                },
            });
        });

        document.getElementById('profileUpdatesCards')?.addEventListener('click', (event) => {
            const viewLink = event.target.closest('[data-action="view-profile-update"]');
            if (viewLink) {
                setInboxItemRead('profile-updates', viewLink.dataset.id);
                return;
            }

            const deleteBtn = event.target.closest('[data-action="delete-profile-update"]');
            if (!deleteBtn) return;

            const id = deleteBtn.dataset.id;
            openActionConfirmModal({
                title: 'Delete Profile Update',
                message: 'Remove this tenant profile update notification from the admin inbox?',
                confirmText: 'Delete',
                confirmKind: 'danger',
                onConfirm: async () => {
                    await deleteProfileUpdate(id);
                },
            });
        });

        document.getElementById('ticketsCards')?.addEventListener('click', (event) => {
            const viewBtn = event.target.closest('[data-action="view-ticket"]');
            if (viewBtn) {
                openTicketDetails(viewBtn.dataset.id);
                return;
            }

            const deleteBtn = event.target.closest('[data-action="delete-ticket"]');
            if (!deleteBtn) return;

            const id = deleteBtn.dataset.id;
            openActionConfirmModal({
                title: 'Delete Ticket',
                message: 'This will permanently remove the ticket. Continue?',
                confirmText: 'Delete Ticket',
                confirmKind: 'danger',
                onConfirm: async () => {
                    await deleteTicket(id);
                    closeTicketDetails();
                },
            });
        });

        document.getElementById('promissoryCards')?.addEventListener('click', (event) => {
            const viewBtn = event.target.closest('[data-action="view-promissory"]');
            if (viewBtn) {
                openPromissoryDetails(viewBtn.dataset.id);
                return;
            }

            const deleteBtn = event.target.closest('[data-action="delete-promissory"]');
            if (!deleteBtn) return;

            const id = deleteBtn.dataset.id;
            openActionConfirmModal({
                title: 'Delete Request',
                message: 'This will permanently remove this promissory request. Continue?',
                confirmText: 'Delete Request',
                confirmKind: 'danger',
                onConfirm: async () => {
                    await deletePromissoryRequest(id);
                    closePromissoryDetails();
                },
            });
        });

        document.getElementById('adminAnnouncementModalXBtn')?.addEventListener('click', closeAnnouncementDetails);
        document.getElementById('adminAnnouncementModalCloseBtn')?.addEventListener('click', closeAnnouncementDetails);

        document.getElementById('adminTicketModalXBtn')?.addEventListener('click', closeTicketDetails);
        document.getElementById('adminTicketModalCloseBtn')?.addEventListener('click', closeTicketDetails);
        document.getElementById('adminTicketModalDeleteBtn')?.addEventListener('click', () => {
            const id = state.activeTicketId;
            if (!id) return;

            openActionConfirmModal({
                title: 'Delete Ticket',
                message: 'This will permanently remove the ticket. Continue?',
                confirmText: 'Delete Ticket',
                confirmKind: 'danger',
                onConfirm: async () => {
                    await deleteTicket(id);
                    closeTicketDetails();
                },
            });
        });
        document.getElementById('adminTicketModalRejectBtn')?.addEventListener('click', () => {
            const id = state.activeTicketId;
            if (!id) return;

            openActionConfirmModal({
                title: 'Reject Ticket',
                message: 'Are you sure you want to reject this support ticket?',
                confirmText: 'Reject',
                confirmKind: 'danger',
                onConfirm: async () => {
                    await updateTicketStatus(id, 'rejected');
                    closeTicketDetails();
                },
            });
        });
        document.getElementById('adminTicketModalApproveBtn')?.addEventListener('click', () => {
            const id = state.activeTicketId;
            if (!id) return;

            openActionConfirmModal({
                title: 'Approve Ticket',
                message: 'Are you sure you want to approve this support ticket?',
                confirmText: 'Approve',
                confirmKind: 'success',
                onConfirm: async () => {
                    await updateTicketStatus(id, 'approved');
                    closeTicketDetails();
                },
            });
        });

        document.getElementById('adminModalXBtn')?.addEventListener('click', closePromissoryDetails);
        document.getElementById('adminModalCloseBtn')?.addEventListener('click', closePromissoryDetails);
        document.getElementById('adminModalRejectBtn')?.addEventListener('click', () => {
            const id = state.activePromissoryId;
            if (!id) return;

            openActionConfirmModal({
                title: 'Reject Request',
                message: 'Are you sure you want to reject this promissory request?',
                confirmText: 'Reject',
                confirmKind: 'danger',
                onConfirm: async () => {
                    await updatePromissoryStatus(id, 'rejected');
                    closePromissoryDetails();
                },
            });
        });

        document.getElementById('adminModalApproveBtn')?.addEventListener('click', () => {
            const id = state.activePromissoryId;
            if (!id) return;

            openActionConfirmModal({
                title: 'Approve Request',
                message: 'Are you sure you want to approve this promissory request?',
                confirmText: 'Approve',
                confirmKind: 'success',
                onConfirm: async () => {
                    await updatePromissoryStatus(id, 'approved');
                    closePromissoryDetails();
                },
            });
        });

        document.getElementById('adminModalDeleteBtn')?.addEventListener('click', () => {
            const id = state.activePromissoryId;
            if (!id) return;

            openActionConfirmModal({
                title: 'Delete Request',
                message: 'This will permanently remove this request. Continue?',
                confirmText: 'Delete Request',
                confirmKind: 'danger',
                onConfirm: async () => {
                    await deletePromissoryRequest(id);
                    closePromissoryDetails();
                },
            });
        });

        document.getElementById('adminConfirmCancelBtn')?.addEventListener('click', closeActionConfirmModal);
        document.getElementById('adminConfirmXBtn')?.addEventListener('click', closeActionConfirmModal);
        document.getElementById('adminConfirmSubmitBtn')?.addEventListener('click', finalizeActionConfirm);

        const announcementOverlay = document.getElementById('adminAnnouncementDetailsModal');
        announcementOverlay?.addEventListener('click', (event) => {
            if (event.target === announcementOverlay) closeAnnouncementDetails();
        });

        const ticketOverlay = document.getElementById('adminTicketDetailsModal');
        ticketOverlay?.addEventListener('click', (event) => {
            if (event.target === ticketOverlay) closeTicketDetails();
        });

        const promissoryOverlay = document.getElementById('adminRequestDetailsModal');
        promissoryOverlay?.addEventListener('click', (event) => {
            if (event.target === promissoryOverlay) closePromissoryDetails();
        });

        const confirmOverlay = document.getElementById('adminActionConfirmModal');
        confirmOverlay?.addEventListener('click', (event) => {
            if (event.target === confirmOverlay) closeActionConfirmModal();
        });

        window.addEventListener('hashchange', () => {
            const hash = window.location.hash.replace('#', '');
            if (VALID_TABS.has(hash)) {
                state.activeTab = hash;
                setActiveTabClasses();
                renderActiveTab();
                if (hash === 'announcements') {
                    void refreshAdminAnnouncementsCache();
                }
            }
        });

        window.addEventListener('storage', (event) => {
            if (event.key === 'quarto_announcements') {
                renderAnnouncementsTab();
                return;
            }

            if (shouldRefreshInboxForStorageKey(event.key)) {
                refreshInboxData();
            }
        });

        if (announcementState?.UPDATE_EVENT) {
            window.addEventListener(announcementState.UPDATE_EVENT, () => {
                void maybeBackfillAnnouncementAudience();
                renderAnnouncementsTab();
            });
        }

        window.addEventListener('focus', () => {
            refreshInboxData();
            if (state.activeTab === 'announcements') {
                void refreshAdminAnnouncementsCache();
                return;
            }
            renderAnnouncementsTab();
        });

        document.addEventListener('keydown', (event) => {
            if (event.key !== 'Escape') return;
            if (state.pendingActionConfirm) {
                closeActionConfirmModal();
                return;
            }
            if (state.activeTicketId) {
                closeTicketDetails();
                return;
            }
            if (state.activeAnnouncementId) {
                closeAnnouncementDetails();
                return;
            }
            if (state.activePromissoryId) {
                closePromissoryDetails();
            }
        });
    }

    function init() {
        initTabFromHash();
        bindEvents();
        startFirestoreInboxListeners();

        window.addEventListener('beforeunload', stopFirestoreInboxListeners);
        window.addEventListener('pagehide', stopFirestoreInboxListeners);
        window.addEventListener('pageshow', (event) => {
            if (!event.persisted) return;
            startFirestoreInboxListeners();
        });

        void refreshAdminAnnouncementsCache({ rerender: false }).then(() => {
            void maybeBackfillAnnouncementAudience();
            renderAnnouncementsTab();
        });
        renderAnnouncementsTab();
        refreshInboxData({ rerender: false });
        renderActiveTab();
    }

    window.renderAnnouncements = renderAnnouncementsTab;
    document.addEventListener('DOMContentLoaded', init);
})();
