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
    const LAYOUT_VERSION = '1.5'; // Increment to force cache clear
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
                { name: 'Dashboard', icon: '📊', link: 'dashboard.html' },
                { name: 'Tenants', icon: '👥', link: 'tenants.html' },
                { name: 'Rooms', icon: '🏠', link: 'rooms.html' },
                { name: 'Payments', icon: '💰', link: 'payments.html' },
                { name: 'Inbox', icon: '📥', link: 'inbox.html' },
                { name: 'Audit Logs', icon: '📜', link: 'audit-logs.html' },
                { name: 'Reports', icon: '📄', link: 'reports.html' }
            ]
        },
        {
            label: 'GENERAL',
            items: [
                { name: 'Settings', icon: '⚙️', link: 'settings.html' },
                { name: 'Help', icon: '❓', link: 'help.html' },
                { name: 'Logout', icon: '🚪', link: '/index.html' }
            ]
        }
    ];

    const tenantMenu = [
        {
            label: 'MENU',
            items: [
                { name: 'Dashboard', icon: '📊', link: 'tenant-dashboard.html' },
                { name: 'My Payments', icon: '💰', link: 'my-payments.html' },
                { name: 'Tickets', icon: '🎫', link: 'support-tickets.html' },
                { name: 'Promissory Request', icon: '✉️', link: 'promissory-request.html' },
                { name: 'Status', icon: '📝', link: 'status.html' },
                { name: 'Inbox', icon: '📥', link: 'inbox.html' }
            ]
        },
        {
            label: 'GENERAL',
            items: [
                { name: 'Profile', icon: '👤', link: 'tenant-profile.html' },
                { name: 'Help', icon: '❓', link: 'tenant-help.html' },
                { name: 'Logout', icon: '🚪', link: '/index.html' }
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

    function setLocalArrayStorage(key, rows) {
        try {
            localStorage.setItem(key, JSON.stringify(Array.isArray(rows) ? rows : []));
        } catch (error) {
            console.warn(`Could not write ${key} cache:`, error);
        }
    }

    function normalizeEmail(value) {
        return String(value || '').trim().toLowerCase();
    }

    function notifyAnnouncementCacheUpdated(detail = {}) {
        window.dispatchEvent(new CustomEvent('quarto:announcements-updated', {
            detail: {
                storageKey: 'quarto_announcements',
                ...detail,
            }
        }));
    }

    function notifyAdminCacheUpdated(key) {
        window.dispatchEvent(new CustomEvent('quarto:admin-cache-updated', {
            detail: {
                key: String(key || '').trim()
            }
        }));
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
        return snapshot.docs.map((doc) => ({
            id: doc.id,
            ...normalizeFirestoreValue(doc.data() || {})
        }));
    }

    function setAdminCacheRows(key, rows) {
        setLocalArrayStorage(key, rows);
        notifyAdminCacheUpdated(key);
    }

    function buildPendingApprovalRows(snapshot) {
        const pendingMap = new Map();

        snapshot.docs.forEach((doc) => {
            const data = doc.data() || {};
            const uid = String(data.uid || doc.id || '').trim();
            const email = String(data.email || '').trim();
            const firstName = String(data.firstName || '').trim();
            const lastName = String(data.lastName || '').trim();
            const phone = String(data.phone || '').trim();
            const gender = String(data.gender || '').trim();

            if (!uid && !email) return;

            let createdAt = null;
            if (data.createdAt && typeof data.createdAt.toDate === 'function') {
                createdAt = data.createdAt.toDate().toISOString();
            } else if (data.updatedAt && typeof data.updatedAt.toDate === 'function') {
                createdAt = data.updatedAt.toDate().toISOString();
            } else {
                const fallbackDate = new Date(data.createdAt || data.updatedAt || 0);
                createdAt = Number.isNaN(fallbackDate.getTime()) ? new Date().toISOString() : fallbackDate.toISOString();
            }

            const mapKey = `${uid.toLowerCase()}::${email.toLowerCase()}`;
            const nextItem = {
                id: String(doc.id || '').trim(),
                uid,
                firstName,
                lastName,
                email,
                phone,
                gender,
                createdAt,
                registrationDate: createdAt,
                sourceCollection: 'pendingApproval'
            };

            const currentItem = pendingMap.get(mapKey);
            if (!currentItem) {
                pendingMap.set(mapKey, nextItem);
                return;
            }

            const currentMillis = new Date(currentItem.createdAt || currentItem.registrationDate || 0).getTime();
            const nextMillis = new Date(nextItem.createdAt || nextItem.registrationDate || 0).getTime();

            if (nextMillis > currentMillis) {
                pendingMap.set(mapKey, { ...currentItem, ...nextItem });
                return;
            }

            pendingMap.set(mapKey, { ...nextItem, ...currentItem });
        });

        return Array.from(pendingMap.values())
            .sort((a, b) => new Date(b.createdAt || b.registrationDate || 0).getTime() - new Date(a.createdAt || a.registrationDate || 0).getTime());
    }

    function bindAdminInboxCollectionSync() {
        if (!window.db) return;

        const unsubscribers = [];

        unsubscribers.push(
            window.db.collection('supportTickets').onSnapshot(
                (snapshot) => {
                    setAdminCacheRows('quarto_tickets', serializeSnapshotRows(snapshot));
                },
                (error) => {
                    console.warn('Could not sync supportTickets into local cache:', error);
                }
            )
        );

        unsubscribers.push(
            window.db.collection('promissory_request').onSnapshot(
                (snapshot) => {
                    setAdminCacheRows('quarto_promissory_requests', serializeSnapshotRows(snapshot));
                },
                (error) => {
                    console.warn('Could not sync promissory_request into local cache:', error);
                }
            )
        );

        unsubscribers.push(
            window.db.collection('admin_notifications')
                .where('type', '==', 'tenant_profile_updated')
                .onSnapshot(
                    (snapshot) => {
                        setAdminCacheRows('quarto_admin_notifications', serializeSnapshotRows(snapshot));
                    },
                    (error) => {
                        console.warn('Could not sync tenant profile updates into local cache:', error);
                    }
                )
        );

        unsubscribers.push(
            window.db.collection('pendingApproval').onSnapshot(
                (snapshot) => {
                    setAdminCacheRows('quarto_pending_approvals', buildPendingApprovalRows(snapshot));
                },
                (error) => {
                    console.warn('Could not sync pending approvals into local cache:', error);
                }
            )
        );

        window.addEventListener('beforeunload', () => {
            unsubscribers.forEach((unsubscribe) => {
                if (typeof unsubscribe === 'function') unsubscribe();
            });
        });
    }

    function bindAnnouncementCollectionSync() {
        if (!window.db) return;

        const persistRows = (rows, detail = {}) => {
            const normalizedRows = window.QuartoAnnouncements?.mergeAnnouncementRowsById
                ? window.QuartoAnnouncements.mergeAnnouncementRowsById(rows)
                : (Array.isArray(rows) ? rows : []);

            if (window.QuartoAnnouncements?.setCachedAnnouncements) {
                window.QuartoAnnouncements.setCachedAnnouncements(normalizedRows, detail);
                return;
            }

            setLocalArrayStorage('quarto_announcements', normalizedRows);
            notifyAnnouncementCacheUpdated({
                count: Array.isArray(normalizedRows) ? normalizedRows.length : 0,
                ...detail,
            });
        };

        if (isAdmin) {
            const unsubscribe = window.db.collection('managed_announcements').onSnapshot(
                (snapshot) => {
                    persistRows(serializeSnapshotRows(snapshot), { source: 'firestore-sync' });
                },
                (error) => {
                    console.warn('Could not sync managed_announcements into local cache:', error);
                }
            );

            window.addEventListener('beforeunload', () => {
                if (typeof unsubscribe === 'function') unsubscribe();
            });
            return;
        }

        if (!isTenant || !window.auth) return;

        let unsubscribeAuth = null;
        let unsubscribePublic = null;
        let unsubscribeLegacyPublic = null;
        let unsubscribePrivateUid = null;
        let unsubscribePrivateEmail = null;

        let publicRows = [];
        let legacyPublicRows = [];
        let privateUidRows = [];
        let privateEmailRows = [];

        const clearAnnouncementUnsubs = () => {
            [unsubscribePublic, unsubscribeLegacyPublic, unsubscribePrivateUid, unsubscribePrivateEmail].forEach((unsubscribe) => {
                if (typeof unsubscribe === 'function') unsubscribe();
            });
            unsubscribePublic = null;
            unsubscribeLegacyPublic = null;
            unsubscribePrivateUid = null;
            unsubscribePrivateEmail = null;
        };

        const syncTenantAnnouncementCache = (source) => {
            const mergedRows = window.QuartoAnnouncements?.mergeAnnouncementRowsById
                ? window.QuartoAnnouncements.mergeAnnouncementRowsById(
                    publicRows,
                    legacyPublicRows,
                    privateUidRows,
                    privateEmailRows
                )
                : [...publicRows, ...legacyPublicRows, ...privateUidRows, ...privateEmailRows];

            persistRows(mergedRows, { source });
        };

        const attachAnnouncementListeners = (user) => {
            clearAnnouncementUnsubs();
            publicRows = [];
            legacyPublicRows = [];
            privateUidRows = [];
            privateEmailRows = [];

            if (!user?.uid) {
                persistRows([], { source: 'tenant-auth-cleared' });
                return;
            }

            const userEmail = normalizeEmail(user.email);

            unsubscribePublic = window.db.collection('managed_announcements')
                .where('visibility', '==', 'public')
                .onSnapshot(
                    (snapshot) => {
                        publicRows = serializeSnapshotRows(snapshot);
                        syncTenantAnnouncementCache('tenant-public-sync');
                    },
                    (error) => {
                        console.warn('Could not sync public announcements into tenant cache:', error);
                    }
                );

            unsubscribeLegacyPublic = window.db.collection('managed_announcements')
                .where('recipient', '==', '@all')
                .onSnapshot(
                    (snapshot) => {
                        legacyPublicRows = serializeSnapshotRows(snapshot);
                        syncTenantAnnouncementCache('tenant-legacy-public-sync');
                    },
                    (error) => {
                        console.warn('Could not sync legacy public announcements into tenant cache:', error);
                    }
                );

            unsubscribePrivateUid = window.db.collection('managed_announcements')
                .where('recipientTenantUid', '==', user.uid)
                .onSnapshot(
                    (snapshot) => {
                        privateUidRows = serializeSnapshotRows(snapshot);
                        syncTenantAnnouncementCache('tenant-private-uid-sync');
                    },
                    (error) => {
                        console.warn('Could not sync tenant-targeted announcements by UID:', error);
                    }
                );

            if (userEmail) {
                unsubscribePrivateEmail = window.db.collection('managed_announcements')
                    .where('recipientTenantEmail', '==', userEmail)
                    .onSnapshot(
                        (snapshot) => {
                            privateEmailRows = serializeSnapshotRows(snapshot);
                            syncTenantAnnouncementCache('tenant-private-email-sync');
                        },
                        (error) => {
                            console.warn('Could not sync tenant-targeted announcements by email:', error);
                        }
                    );
            }
        };

        unsubscribeAuth = window.auth.onAuthStateChanged((user) => {
            attachAnnouncementListeners(user || null);
        });

        attachAnnouncementListeners(window.auth.currentUser || null);

        window.addEventListener('beforeunload', () => {
            clearAnnouncementUnsubs();
            if (typeof unsubscribeAuth === 'function') unsubscribeAuth();
        });
    }

    function bindTenantRequestCollectionSync() {
        if (!window.db || !window.auth) return;

        let unsubscribeTickets = null;
        let unsubscribePromissory = null;

        const detach = () => {
            if (typeof unsubscribeTickets === 'function') {
                unsubscribeTickets();
                unsubscribeTickets = null;
            }

            if (typeof unsubscribePromissory === 'function') {
                unsubscribePromissory();
                unsubscribePromissory = null;
            }
        };

        const attachForUser = (user) => {
            detach();

            if (!user?.uid) {
                setLocalArrayStorage('quarto_tickets', []);
                setLocalArrayStorage('quarto_promissory_requests', []);
                return;
            }

            unsubscribeTickets = window.db
                .collection('supportTickets')
                .where('tenantID', '==', user.uid)
                .onSnapshot(
                    (snapshot) => {
                        setLocalArrayStorage('quarto_tickets', serializeSnapshotRows(snapshot));
                    },
                    (error) => {
                        console.warn('Could not sync tenant supportTickets into local cache:', error);
                    }
                );

            unsubscribePromissory = window.db
                .collection('promissory_request')
                .where('tenantID', '==', user.uid)
                .onSnapshot(
                    (snapshot) => {
                        setLocalArrayStorage('quarto_promissory_requests', serializeSnapshotRows(snapshot));
                    },
                    (error) => {
                        console.warn('Could not sync tenant promissory_request into local cache:', error);
                    }
                );
        };

        window.auth.onAuthStateChanged((user) => {
            attachForUser(user);
        });

        attachForUser(window.auth.currentUser || null);

        window.addEventListener('beforeunload', detach);
    }

    function bindTenantRealtimeAccessGuard() {
        if (!window.db || !window.auth) return;

        let unsubscribe = null;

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

        window.auth.onAuthStateChanged((user) => {
            if (unsubscribe) {
                unsubscribe();
                unsubscribe = null;
            }

            if (user && user.uid) {
                unsubscribe = window.db.collection('tenants').doc(user.uid).onSnapshot((doc) => {
                    // If the doc is deleted entirely
                    if (!doc.exists) {
                        handleLogout();
                    } else {
                        // Or if the approval state changes to rejected
                        const data = doc.data() || {};
                        if (data.approvalState === 'rejected') {
                            handleLogout();
                        }
                    }
                }, (error) => {
                    console.warn("Realtime access guard error:", error);
                    // If the user loses read access to their own doc, they are likely deleted
                    if (error.code === 'permission-denied') {
                        handleLogout();
                    }
                });
            }
        });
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
                    link.innerHTML = `<span class="icon">${item.icon}</span> ${item.name}`;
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

        if (isAdmin || isTenant) {
            bindAnnouncementCollectionSync();
        }

        if (isAdmin) {
            bindAdminInboxCollectionSync();
        }

        if (isTenant) {
            bindTenantRequestCollectionSync();
            bindTenantRealtimeAccessGuard();
        }

        // Dispatch Event
        window.dispatchEvent(new Event('layout-ready'));

    } catch (error) {
        console.error('Error initializing layout:', error);
    }
});
