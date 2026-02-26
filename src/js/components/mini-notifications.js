(function () {
    async function initNotifications() {
        const notificationBtn = document.getElementById('notificationBtn');
        if (!notificationBtn) return;

        // Create popup container if it doesn't exist
        let popup = document.getElementById('notificationsPopup');
        if (!popup) {
            try {
                const res = await fetch('../components/mini-notifications.html');
                if (res.ok) {
                    const html = await res.text();
                    // Append to the parent of the button to keep it positioned relative to top-actions
                    notificationBtn.parentElement.insertAdjacentHTML('beforeend', html);
                    popup = document.getElementById('notificationsPopup');
                }
            } catch (err) {
                console.error("Failed to load notifications component:", err);
            }
        }

        if (!popup) return;

        // Toggle popup
        notificationBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            popup.classList.toggle('show');

            // Close profile dropdown if open
            const userProfile = document.querySelector('.user-profile');
            if (userProfile) userProfile.classList.remove('expanded');
        });

        // Close on click outside
        document.addEventListener('click', (e) => {
            if (!popup.contains(e.target) && !notificationBtn.contains(e.target)) {
                popup.classList.remove('show');
            }
        });

        // Adjust "View All" link based on role
        const viewAllLink = document.getElementById('viewAllNotifications');
        if (viewAllLink) {
            const isTenant = window.location.pathname.includes('/tenant/');
            if (isTenant) {
                viewAllLink.style.display = 'none'; // Tenants might not have a full notifications page yet
                // Or link to a relevant page if available
            }
        }
    }

    // Listen for the custom 'layout-ready' event from layout.js
    window.addEventListener('layout-ready', initNotifications);

    // Also try immediate init if layout is already present (failsafe)
    if (document.getElementById('notificationBtn')) {
        initNotifications();
    }
})();
