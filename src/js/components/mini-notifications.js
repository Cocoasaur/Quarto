(function () {
    let initialized = false;
    let popupRefreshInterval = null;

    const POPUP_REFRESH_INTERVAL_MS = 3000;
    const TICKETS_STORAGE_KEY = 'quarto_tickets';
    const PROMISSORY_STORAGE_KEY = 'quarto_promissory_requests';
    const ADMIN_DISMISSED_KEY = 'quarto_admin_dismissed_notifications';
    const TENANT_DISMISSED_KEY = 'quarto_tenant_dismissed_notifications';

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

    function getTenantAudienceTokens() {
        const currentUser = window.auth?.currentUser || null;
        const tokens = [];

        if (currentUser?.email) {
            const email = currentUser.email.trim().toLowerCase();
            tokens.push(email);
            const emailName = email.split('@')[0];
            if (emailName) tokens.push(`@${emailName}`);
        }

        if (currentUser?.displayName) {
            const display = currentUser.displayName.trim().toLowerCase();
            if (display) {
                tokens.push(display);
                tokens.push(`@${display.replace(/\s+/g, '_')}`);
            }
        }

        return tokens;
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

    function isAnnouncementForTenant(announcement, audienceTokens) {
        const recipientRaw = safeText(announcement.recipient, '@all').toLowerCase();

        if (!recipientRaw || recipientRaw.includes('@all')) return true;
        if (!recipientRaw.startsWith('@')) return true;

        if (audienceTokens.length === 0) return true;
        return audienceTokens.some((token) => recipientRaw.includes(token));
    }

    function buildTenantPopupItems() {
        const announcements = parseJSONArray(localStorage.getItem('quarto_announcements'));
        const deletedAnnouncements = parseJSONArray(localStorage.getItem('quarto_tenant_deleted_announcements'));
        const deletedSet = new Set(deletedAnnouncements.map((id) => String(id)));
        const audienceTokens = getTenantAudienceTokens();
        const tenantUid = getCurrentTenantUid();
        const tickets = parseJSONArray(localStorage.getItem(TICKETS_STORAGE_KEY));
        const promissory = parseJSONArray(localStorage.getItem(PROMISSORY_STORAGE_KEY));

        const announcementItems = announcements
            .filter((announcement) => !deletedSet.has(String(announcement.id)))
            .filter((announcement) => isAnnouncementForTenant(announcement, audienceTokens))
            .map((announcement) => {
                const category = safeText(announcement.category || announcement.noticeType || 'General', 'General');
                return {
                    key: `announcement:${announcement.id}`,
                    title: safeText(announcement.subject, 'Announcement'),
                    subtitle: `${category} · New announcement from Admin`,
                    timestampValue: announcement.timestamp || announcement.scheduleDate || announcement.id,
                    timestampLabel: formatTimestamp(announcement.timestamp || announcement.scheduleDate || announcement.id),
                    link: '../tenant/inbox.html#general',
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
        const pendingApprovals = parseJSONArray(localStorage.getItem('quarto_pending_approvals'));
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

        return [...ticketItems, ...promissoryItems, ...pendingItems].sort((a, b) => toMillis(b.timestampValue) - toMillis(a.timestampValue));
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
        if (storageKey === getDismissedStorageKey(isTenant)) return true;
        if (storageKey === getLegacyReadKey(isTenant)) return true;

        if (storageKey === 'quarto_announcements' || storageKey === 'quarto_tenant_deleted_announcements') return true;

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

        window.addEventListener('focus', render);

        if (window.auth && typeof window.auth.onAuthStateChanged === 'function') {
            window.auth.onAuthStateChanged(render);
        }

        if (popupRefreshInterval) {
            clearInterval(popupRefreshInterval);
        }

        popupRefreshInterval = window.setInterval(render, POPUP_REFRESH_INTERVAL_MS);

        window.addEventListener('beforeunload', () => {
            if (!popupRefreshInterval) return;
            clearInterval(popupRefreshInterval);
            popupRefreshInterval = null;
        });

        render();
    }

    window.addEventListener('layout-ready', initNotifications);

    if (document.getElementById('notificationBtn')) {
        initNotifications();
    }
})();
