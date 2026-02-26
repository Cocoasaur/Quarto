/* ============================================
     SIDEBAR TOGGLE FUNCTIONALITY
     Handles collapsible sidebar with persistent state
============================================ */

(function () {
    'use strict';

    // Wait for DOM to be fully loaded
    // Wait for DOM to be fully loaded
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initializeSidebar);
    } else {
        initializeSidebar();
    }

    function initializeSidebar() {
        // Get DOM elements
        const sidebar = document.querySelector('.sidebar');
        const topBar = document.querySelector('.top-bar');
        const mainContent = document.querySelector('.main-content');
        const toggleBtn = document.querySelector('.sidebar-toggle');
        const overlay = document.querySelector('.sidebar-overlay');

        // Validate required elements
        if (!validateElements(sidebar, topBar, mainContent, toggleBtn)) {
            return;
        }

        // Load saved sidebar state
        loadSidebarState(sidebar, topBar, mainContent, toggleBtn, overlay);

        // Attach event listeners
        attachToggleListener(toggleBtn, sidebar, topBar, mainContent, overlay);
        attachResizeListener(sidebar, topBar, mainContent, toggleBtn, overlay);
        attachOutsideClickListener(sidebar, topBar, mainContent, toggleBtn, overlay);
        attachKeyboardShortcut(toggleBtn);
    }

    // Validate that all required elements exist
    function validateElements(sidebar, topBar, mainContent, toggleBtn) {
        return sidebar && topBar && mainContent && toggleBtn;
    }

    // Load sidebar state from localStorage
    function loadSidebarState(sidebar, topBar, mainContent, toggleBtn, overlay) {
        const windowWidth = window.innerWidth;
        const savedState = localStorage.getItem('sidebarCollapsed');

        if (windowWidth <= 768) {
            collapseSidebar(sidebar, topBar, mainContent, toggleBtn, overlay);
        } else if (savedState === 'true') {
            collapseSidebar(sidebar, topBar, mainContent, toggleBtn, overlay);
        } else {
            expandSidebar(sidebar, topBar, mainContent, toggleBtn, overlay);
        }
    }

    // Attach click listener to toggle button
    // Inside sidebar-toggle.js -> attachToggleListener
    function attachToggleListener(toggleBtn, sidebar, topBar, mainContent, overlay) {
        toggleBtn.addEventListener('click', function () {
            const isCollapsed = sidebar.classList.contains('collapsed');

            if (isCollapsed) {
                expandSidebar(sidebar, topBar, mainContent, toggleBtn, overlay);
            } else {
                collapseSidebar(sidebar, topBar, mainContent, toggleBtn, overlay);
            }

            // Save state only on desktop
            if (window.innerWidth > 768) {
                localStorage.setItem('sidebarCollapsed', !isCollapsed);
            }
        });
    }

    // Collapse sidebar
    function collapseSidebar(sidebar, topBar, mainContent, toggleBtn, overlay) {
        sidebar.classList.add('collapsed');
        sidebar.classList.remove('show');
        topBar.classList.add('expanded');
        mainContent.classList.add('expanded');

        if (overlay) {
            overlay.style.display = 'none';
            overlay.style.opacity = '0';
        }
    }

    // Expand sidebar
    function expandSidebar(sidebar, topBar, mainContent, toggleBtn, overlay) {
        sidebar.classList.remove('collapsed');
        topBar.classList.remove('expanded');
        mainContent.classList.remove('expanded');

        const windowWidth = window.innerWidth;
        if (windowWidth <= 768) {
            sidebar.classList.add('show');
            if (overlay) {
                overlay.style.display = 'block';
                setTimeout(() => {
                    overlay.style.opacity = '1';
                }, 10);
            }
        }
    }

    // Handle window resize
    function attachResizeListener(sidebar, topBar, mainContent, toggleBtn, overlay) {
        let resizeTimeout;

        window.addEventListener('resize', function () {
            clearTimeout(resizeTimeout);
            resizeTimeout = setTimeout(function () {
                handleResize(sidebar, topBar, mainContent, toggleBtn, overlay);
            }, 150);
        });
    }

    function handleResize(sidebar, topBar, mainContent, toggleBtn, overlay) {
        const windowWidth = window.innerWidth;

        if (windowWidth <= 768) {
            // Mobile: always collapse by default
            if (!sidebar.classList.contains('collapsed')) {
                collapseSidebar(sidebar, topBar, mainContent, toggleBtn, overlay);
            }
        } else {
            // Desktop: restore saved state
            const savedState = localStorage.getItem('sidebarCollapsed');
            if (savedState === 'true') {
                collapseSidebar(sidebar, topBar, mainContent, toggleBtn, overlay);
            } else {
                expandSidebar(sidebar, topBar, mainContent, toggleBtn, overlay);
            }
        }
    }

    // Close sidebar when clicking outside on mobile
    function attachOutsideClickListener(sidebar, topBar, mainContent, toggleBtn, overlay) {
        document.addEventListener('click', function (event) {
            const windowWidth = window.innerWidth;

            if (windowWidth <= 768 && !sidebar.classList.contains('collapsed')) {
                const isClickInsideSidebar = sidebar.contains(event.target);
                const isClickOnToggle = toggleBtn.contains(event.target);

                if (!isClickInsideSidebar && !isClickOnToggle) {
                    collapseSidebar(sidebar, topBar, mainContent, toggleBtn, overlay);
                }
            }
        });

        // Also close when clicking overlay
        if (overlay) {
            overlay.addEventListener('click', function () {
                collapseSidebar(sidebar, topBar, mainContent, toggleBtn, overlay);
            });
        }
    }

    // Keyboard shortcut: Ctrl/Cmd + B
    function attachKeyboardShortcut(toggleBtn) {
        document.addEventListener('keydown', function (event) {
            // Ctrl+B or Cmd+B
            if ((event.ctrlKey || event.metaKey) && event.key === 'b') {
                event.preventDefault();
                toggleBtn.click();
            }

            // ESC key on mobile to close sidebar
            if (event.key === 'Escape' && window.innerWidth <= 768) {
                const sidebar = document.querySelector('.sidebar');
                if (sidebar && !sidebar.classList.contains('collapsed')) {
                    toggleBtn.click();
                }
            }
        });
    }

    // Expose toggle function globally (optional)
    window.toggleSidebar = function () {
        const toggleBtn = document.querySelector('.sidebar-toggle');
        if (toggleBtn) {
            toggleBtn.click();
        }
    };

    // Debug mode (optional - remove in production)
    if (window.location.search.includes('debug=true')) {
        console.log('Sidebar toggle script loaded successfully');

        // Log state changes
        const sidebar = document.querySelector('.sidebar');
        const observer = new MutationObserver(function (mutations) {
            mutations.forEach(function (mutation) {
                if (mutation.attributeName === 'class') {
                    const isCollapsed = sidebar.classList.contains('collapsed');
                    console.log('Sidebar state changed:', isCollapsed ? 'collapsed' : 'expanded');
                }
            });
        });

        if (sidebar) {
            observer.observe(sidebar, { attributes: true });
        }
    }

})();