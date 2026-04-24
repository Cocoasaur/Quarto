document.addEventListener("DOMContentLoaded", async () => {
    // Determine context (Admin or Tenant)
    const isTenant = window.location.pathname.includes('/tenant/');
    const isAdmin = window.location.pathname.includes('/admin/');
    const state = window.QuartoState || null;

    function redirect(path) {
        window.location.href = path;
    }

    function enforceTenantAccessGuard() {
        if (!isTenant) return true;

        const activeSession = state?.getActiveSession ? state.getActiveSession() : null;
        if (!activeSession || activeSession.role !== 'tenant') {
            redirect('../auth/sign-in.html');
            return false;
        }

        const approvalState = state?.getApprovalState
            ? state.getApprovalState(activeSession.uid, activeSession.email)
            : 'pending';

        if (approvalState === 'approved') {
            return true;
        }

        if (approvalState === 'rejected') {
            state?.clearActiveSession?.();
            redirect('../auth/sign-in.html');
            return false;
        }

        redirect('../auth/waiting-approval.html');
        return false;
    }

    if (!enforceTenantAccessGuard()) {
        return;
    }

    // Constants
    const LAYOUT_VERSION = '1.7'; // Increment to force cache clear
    const SB_CACHE_KEY = 'quarto_sidebar_html';
    const TB_CACHE_KEY = 'quarto_topbar_html';
    const VER_CACHE_KEY = 'quarto_layout_version';

    // Force clear old cache if version mismatch
    if (sessionStorage.getItem(VER_CACHE_KEY) !== LAYOUT_VERSION) {
        sessionStorage.removeItem(SB_CACHE_KEY);
        sessionStorage.removeItem(TB_CACHE_KEY);
        sessionStorage.setItem(VER_CACHE_KEY, LAYOUT_VERSION);
    }

    // Define Menu Structures
    const adminMenu = [
        {
            label: 'MENU',
            items: [
                { name: 'Dashboard', icon: 'dashboard', link: 'dashboard.html' },
                { name: 'Tenants', icon: 'users', link: 'tenants.html' },
                { name: 'Rooms', icon: 'home', link: 'rooms.html' },
                { name: 'Payments', icon: 'wallet', link: 'payments.html' },
                { name: 'Inbox', icon: 'inbox', link: 'inbox.html' },
                { name: 'Audit Logs', icon: 'clipboard', link: 'audit-logs.html' },
                { name: 'Reports', icon: 'document', link: 'reports.html' }
            ]
        },
        {
            label: 'GENERAL',
            items: [
                { name: 'Settings', icon: 'gear', link: 'settings.html' },
                { name: 'Help', icon: 'help', link: 'help.html' },
                { name: 'Logout', icon: 'logout', link: '/index.html' }
            ]
        }
    ];

    const tenantMenu = [
        {
            label: 'MENU',
            items: [
                { name: 'Dashboard', icon: 'dashboard', link: 'tenant-dashboard.html' },
                { name: 'My Payments', icon: 'wallet', link: 'my-payments.html' },
                { name: 'Support Tickets', icon: 'ticket', link: 'support-tickets.html' },
                { name: 'Promissory Request', icon: 'envelope', link: 'promissory-request.html' },
                { name: 'Status', icon: 'status', link: 'status.html' },
                { name: 'Inbox', icon: 'inbox', link: 'inbox.html' }
            ]
        },
        {
            label: 'GENERAL',
            items: [
                { name: 'Profile', icon: 'user', link: 'tenant-profile.html' },
                { name: 'Help', icon: 'help', link: 'tenant-help.html' },
                { name: 'Logout', icon: 'logout', link: '/index.html' }
            ]
        }
    ];

    async function getComponent(url, cacheKey) {
        const cached = sessionStorage.getItem(cacheKey);
        if (cached) return cached;

        try {
            const res = await fetch(url);
            if (!res.ok) throw new Error(`Failed to fetch ${url}`);
            const html = await res.text();
            sessionStorage.setItem(cacheKey, html);
            return html;
        } catch (e) {
            console.error(e);
            return null;
        }
    }

    // ── Data Store Bridge ──────────────────────────────────────
    // All Firestore listeners are now managed by QuartoDataStore (data-store.js).
    // These bridge functions subscribe to data-store events and update the
    // existing announcement cache system so downstream consumers keep working.

    function notifyAnnouncementCacheUpdated(detail = {}) {
        window.dispatchEvent(new CustomEvent('quarto:announcements-updated', {
            detail: {
                storageKey: 'quarto_announcements',
                ...detail,
            }
        }));
    }

    function notifyPendingApprovalsCacheUpdated(detail = {}) {
        window.dispatchEvent(new CustomEvent('quarto:pending-approvals-updated', {
            detail: {
                storageKey: 'quarto_pending_approvals',
                ...detail,
            }
        }));
    }

    const adminCacheBridge = window.QuartoAdminCacheBridge || {};
    window.QuartoAdminCacheBridge = adminCacheBridge;

    function bridgeAnnouncementsFromDataStore() {
        const ds = window.QuartoDataStore;
        if (!ds) return;

        const persistRows = (rows, detail = {}) => {
            const normalizedRows = window.QuartoAnnouncements?.mergeAnnouncementRowsById
                ? window.QuartoAnnouncements.mergeAnnouncementRowsById(rows)
                : (Array.isArray(rows) ? rows : []);

            if (window.QuartoAnnouncements?.setCachedAnnouncements) {
                window.QuartoAnnouncements.setCachedAnnouncements(normalizedRows, detail);
                return;
            }

            try {
                localStorage.setItem('quarto_announcements', JSON.stringify(normalizedRows));
            } catch (_) { /* quota */ }
            notifyAnnouncementCacheUpdated({
                count: Array.isArray(normalizedRows) ? normalizedRows.length : 0,
                ...detail,
            });
        };

        const refreshAdminAnnouncementsCache = async ({ ttlMs = 60000, source = 'datastore-admin-refresh' } = {}) => {
            if (!isAdmin) return [];

            try {
                const rows = await ds.fetchWithTTL('managed_announcements', ttlMs);
                persistRows(rows, { source });
                return Array.isArray(rows) ? rows : [];
            } catch (error) {
                console.warn('Could not refresh admin announcements cache:', error);
                const cached = ds.getData('managed_announcements');
                if (Array.isArray(cached) && cached.length > 0) {
                    persistRows(cached, { source: `${source}-fallback` });
                }
                return Array.isArray(cached) ? cached : [];
            }
        };

        adminCacheBridge.refreshAnnouncementsCache = refreshAdminAnnouncementsCache;

        if (isAdmin) {
            const initial = ds.getData('managed_announcements');
            if (initial.length > 0) {
                persistRows(initial, { source: 'datastore-admin-cache' });
            }
            return;
        }

        if (!isTenant) {
            return;
        }

        const syncTenantAnnouncements = (source = 'datastore-tenant-sync') => {
            const user = window.auth?.currentUser || null;
            const filtered = ds.getAnnouncementsForTenant(user);
            persistRows(filtered, { source });
        };

        const refreshTenantAnnouncements = async (source = 'datastore-tenant-ttl') => {
            const authNeedsUser = Boolean(window.auth && typeof window.auth.onAuthStateChanged === 'function');
            if (authNeedsUser && !window.auth.currentUser) {
                syncTenantAnnouncements('datastore-tenant-empty');
                return;
            }

            try {
                await ds.fetchWithTTL('managed_announcements');
            } catch (_) {
                // Fall back to whatever is already cached in the data-store.
            }

            syncTenantAnnouncements(source);
        };

        syncTenantAnnouncements('datastore-tenant-init');
        void refreshTenantAnnouncements();

        if (window.auth && typeof window.auth.onAuthStateChanged === 'function') {
            window.auth.onAuthStateChanged(() => {
                void refreshTenantAnnouncements('datastore-tenant-auth');
            });
        }

        window.addEventListener('online', () => {
            void refreshTenantAnnouncements('datastore-tenant-online');
        });
    }

    function bridgePendingApprovalsFromDataStore() {
        const ds = window.QuartoDataStore;
        if (!ds || !isAdmin) return;

        const toIsoDate = (value) => {
            if (value && typeof value.toDate === 'function') {
                return value.toDate().toISOString();
            }
            const dateObj = new Date(value || 0);
            if (Number.isNaN(dateObj.getTime())) return new Date().toISOString();
            return dateObj.toISOString();
        };

        const syncPending = (rows) => {
            const pendingMap = new Map();
            rows.forEach((data) => {
                const uid = String(data.uid || data.id || '').trim();
                const email = String(data.email || '').trim();
                const mapKey = `${uid.toLowerCase()}::${email.toLowerCase()}`;
                const nextItem = {
                    uid,
                    firstName: String(data.firstName || '').trim(),
                    lastName: String(data.lastName || '').trim(),
                    email,
                    phone: String(data.phone || '').trim(),
                    gender: String(data.gender || '').trim(),
                    registrationDate: toIsoDate(data.createdAt || data.updatedAt),
                };
                const currentItem = pendingMap.get(mapKey);
                if (!currentItem) {
                    pendingMap.set(mapKey, nextItem);
                    return;
                }
                const currentMillis = new Date(currentItem.registrationDate || 0).getTime();
                const nextMillis = new Date(nextItem.registrationDate || 0).getTime();
                if (nextMillis > currentMillis) {
                    pendingMap.set(mapKey, { ...currentItem, ...nextItem });
                } else {
                    pendingMap.set(mapKey, { ...nextItem, ...currentItem });
                }
            });
            const pendingList = Array.from(pendingMap.values());
            pendingList.sort((a, b) => new Date(b.registrationDate).getTime() - new Date(a.registrationDate).getTime());
            state?.savePendingApprovals?.(pendingList);
            localStorage.setItem('quarto_pending_approvals', JSON.stringify(pendingList));
            notifyPendingApprovalsCacheUpdated({
                count: pendingList.length,
                source: 'datastore-sync',
            });
        };

        const refreshAdminPendingApprovalsCache = async ({ ttlMs = 60000, source = 'datastore-admin-refresh' } = {}) => {
            if (!isAdmin) return [];

            try {
                const rows = await ds.fetchWithTTL('pendingApproval', ttlMs);
                syncPending(Array.isArray(rows) ? rows : []);
                return Array.isArray(rows) ? rows : [];
            } catch (error) {
                console.warn('Could not refresh admin pending approvals cache:', error);
                const cached = ds.getData('pendingApproval');
                if (Array.isArray(cached) && cached.length > 0) {
                    syncPending(cached);
                }
                return Array.isArray(cached) ? cached : [];
            }
        };

        adminCacheBridge.refreshPendingApprovalsCache = refreshAdminPendingApprovalsCache;

        const initial = ds.getData('pendingApproval');
        if (initial.length > 0) {
            syncPending(initial);
        }
    }

    function bindTenantRealtimeAccessGuard() {
        if (!window.db || !window.auth) return;

        let unsubscribe = null;
        let authUnsubscribe = null;
        let disposed = false;

        const cleanup = () => {
            if (disposed) return;
            disposed = true;
            if (typeof unsubscribe === 'function') {
                unsubscribe();
            }
            unsubscribe = null;
            if (typeof authUnsubscribe === 'function') {
                authUnsubscribe();
            }
            authUnsubscribe = null;
        };

        const handleLogout = () => {
            if (state?.clearActiveSession) {
                state.clearActiveSession();
            }
            window.auth.signOut().then(() => {
                redirect('../auth/sign-in.html');
            }).catch(() => {
                redirect('../auth/sign-in.html');
            });
        };

        authUnsubscribe = window.auth.onAuthStateChanged((user) => {
            if (user && user.uid) {
                // Live access guard removed to reduce background reads.
                // Access is still checked on page load and interaction.
            }
        });

        // Guardrail: always unsubscribe when the page is hidden/unloaded (bfcache-safe).
        window.addEventListener('pagehide', cleanup, { once: true });
        window.addEventListener('beforeunload', cleanup, { once: true });
    }

    try {
        // Fetch Components concurrently
        const [sidebarHtml, topbarHtml] = await Promise.all([
            getComponent('../components/sidebar.html', SB_CACHE_KEY),
            getComponent('../components/topbar.html', TB_CACHE_KEY)
        ]);

        if (!sidebarHtml || !topbarHtml) return;

        // Get Current Main Content
        const mainElement = document.querySelector('main');
        if (!mainElement) return;

        // Create Container
        const container = document.createElement('div');
        container.className = isTenant ? 'tenant-dashboard-container' : 'dashboard-container';

        // Prepare Components
        const sidebarWrapper = document.createElement('div');
        sidebarWrapper.innerHTML = sidebarHtml;

        const mainContentWrapper = document.createElement('div');
        mainContentWrapper.className = 'main-content';
        mainContentWrapper.innerHTML = topbarHtml;

        // Populate Sidebar Menu
        const menuContainer = sidebarWrapper.querySelector('#sidebar-menu-content');
        if (menuContainer) {
            const menuData = isTenant ? tenantMenu : adminMenu;
            const currentPage = window.location.pathname.split('/').pop() || 'dashboard.html';

            menuData.forEach(section => {
                const sectionDiv = document.createElement('div');
                sectionDiv.className = 'menu-section';
                sectionDiv.innerHTML = `<div class="menu-label">${section.label}</div>`;

                section.items.forEach(item => {
                    const link = document.createElement('a');
                    link.href = item.link;
                    link.className = `menu-item ${currentPage === item.link ? 'active' : ''}`;
                    link.innerHTML = `<span class="icon" aria-hidden="true"><span class="ui-icon ui-icon-${item.icon}"></span></span><span class="menu-item__label">${item.name}</span>`;

                    if (item.name === 'Logout') {
                        link.addEventListener('click', async (e) => {
                            e.preventDefault();
                            let shouldLogout = false;

                            if (typeof window.showGlobalConfirmationAsync === 'function') {
                                shouldLogout = await window.showGlobalConfirmationAsync(
                                    'Confirm Logout',
                                    'Are you sure you want to log out?',
                                    { confirmText: 'Log Out', confirmVariant: 'danger' }
                                );
                            } else {
                                shouldLogout = window.confirm('Are you sure you want to log out?');
                            }

                            if (shouldLogout) {
                                localStorage.removeItem('quartoUserParams');
                                state?.clearActiveSession?.();
                                if (window.auth) {
                                    window.auth.signOut().finally(() => {
                                        window.location.href = '../auth/sign-in.html';
                                    });
                                } else {
                                    window.location.href = '../index.html';
                                }
                            }
                        });
                    }

                    sectionDiv.appendChild(link);
                });
                menuContainer.appendChild(sectionDiv);
            });
        }

        // Final Injection - Minimize DOM operations
        while (sidebarWrapper.firstChild) {
            container.appendChild(sidebarWrapper.firstChild);
        }

        mainContentWrapper.appendChild(mainElement);
        container.appendChild(mainContentWrapper);

        // Inject dependent content styles
        const styles = [
            '../css/components/mini-notifications.css'
        ];
        styles.forEach(href => {
            if (!document.querySelector(`link[href="${href}"]`)) {
                const l = document.createElement('link');
                l.rel = 'stylesheet';
                l.href = href;
                document.head.appendChild(l);
            }
        });

        // Inject dependent scripts
        const scripts = [
            '../js/components/modal.js',
            '../js/shared/form-validation.js',
            '../js/shared/numeric-hardening.js',
            '../js/shared/firestore-pagination.js',
            '../js/shared/notification-sound.js',
            '../js/shared/announcements.js',
            '../js/components/sidebar-toggle.js',
            '../js/components/user-profile.js',
            '../js/components/mini-notifications.js'
        ];
        scripts.forEach(src => {
            if (!document.querySelector(`script[src="${src}"]`)) {
                const s = document.createElement('script');
                s.src = src;
                s.async = false;
                document.body.appendChild(s);
            }
        });

        // Atomic replace/prepend
        document.body.prepend(container);

        // ── Data Store Bridges ─────────────────────────────────
        // Pending approvals and announcements are now managed by QuartoDataStore.
        // These bridges keep the existing localStorage-based systems in sync.
        bridgeAnnouncementsFromDataStore();
        bridgePendingApprovalsFromDataStore();

        if (isTenant) {
            bindTenantRealtimeAccessGuard();
        }

        // Dispatch Event
        window.dispatchEvent(new Event('layout-ready'));

        // ── Security Lockdown Handler ──────────────────────────
        window.addEventListener('quarto:security-lockdown', () => {
            console.warn('Security lockdown triggered. Redirecting to sign-in.');
            if (state?.clearActiveSession) {
                state.clearActiveSession();
            }
            if (window.auth) {
                window.auth.signOut().finally(() => {
                    window.location.href = '../auth/sign-in.html?reason=disabled';
                });
            } else {
                window.location.href = '../auth/sign-in.html?reason=disabled';
            }
        });

    } catch (error) {
        console.error('Error initializing layout:', error);
    }
});
