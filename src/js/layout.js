document.addEventListener("DOMContentLoaded", async () => {
    // Determine context (Admin or Tenant)
    const isTenant = window.location.pathname.includes('/tenant/');
    const isAdmin = window.location.pathname.includes('/admin/');

    // Constants
    const LAYOUT_VERSION = '1.2'; // Increment to force cache clear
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
                { name: 'Promissory Notes', icon: '📝', link: 'promissory.html' },
                { name: 'Notifications', icon: '🔔', link: 'notifications.html' },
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
                { name: 'Announcements', icon: '📢', link: 'announcements.html' }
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
            '../js/components/sidebar-toggle.js',
            '../js/components/user-profile.js',
            '../js/components/mini-notifications.js'
        ];
        scripts.forEach(src => {
            if (!document.querySelector(`script[src="${src}"]`)) {
                const s = document.createElement('script');
                s.src = src;
                document.body.appendChild(s);
            }
        });

        // Atomic replace/prepend
        document.body.prepend(container);

        // Dispatch Event
        window.dispatchEvent(new Event('layout-ready'));

    } catch (error) {
        console.error('Error initializing layout:', error);
    }
});
