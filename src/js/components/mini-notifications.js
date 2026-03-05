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
        const isTenant = window.location.pathname.includes('/tenant/');

        if (viewAllLink) {
            if (isTenant) {
                viewAllLink.style.display = 'block';
                viewAllLink.href = '../tenant/announcements.html';
            } else {
                viewAllLink.href = '../admin/notifications.html';
            }
        }

        // Render notifications list
        function renderMiniNotifs() {
            const listContainer = document.getElementById('notificationsList');
            if (!listContainer) return;

            const hiddenNotifs = JSON.parse(localStorage.getItem('quarto_hidden_mini_notifs')) || [];
            let items = [];

            if (isTenant) {
                items = JSON.parse(localStorage.getItem('quarto_announcements')) || [];
            } else {
                items = JSON.parse(localStorage.getItem('quarto_admin_messages')) || [];
            }

            // Filter out hidden ones
            items = items.filter(item => !hiddenNotifs.includes(item.id));

            if (items.length === 0) {
                listContainer.innerHTML = '<div class="no-notifications" style="padding: 20px; text-align: center; color: #6b7280; font-size: 13px;"><p>No new notifications</p></div>';
                const badge = notificationBtn.querySelector('.badge');
                if (badge) badge.style.display = 'none';
                return;
            }

            // Sort by newest
            items.sort((a, b) => (b.id || 0) - (a.id || 0));

            listContainer.innerHTML = items.slice(0, 5).map(item => `
                <div class="mini-notif-item" style="padding: 12px 15px; border-bottom: 1px solid #f3f4f6; position: relative;">
                    <div style="font-size: 13px; font-weight: 600; color: #1f2937; padding-right: 20px;">${item.subject || item.title || 'Notification'}</div>
                    <div style="font-size: 12px; color: #6b7280; margin-top: 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${item.message || ''}</div>
                    <button class="dismiss-mini-notif" data-id="${item.id}" style="position: absolute; right: 10px; top: 12px; background: none; border: none; font-size: 16px; cursor: pointer; color: #9ca3af; transition: color 0.2s;" onmouseover="this.style.color='#ef4444'" onmouseout="this.style.color='#9ca3af'">&times;</button>
                </div>
            `).join('');

            // update badge
            let badge = notificationBtn.querySelector('.badge');
            if (!badge) {
                badge = document.createElement('span');
                badge.className = 'badge';
                badge.style.position = 'absolute';
                badge.style.top = '-5px';
                badge.style.right = '-5px';
                badge.style.background = '#ef4444';
                badge.style.color = 'white';
                badge.style.borderRadius = '50%';
                badge.style.padding = '2px 5px';
                badge.style.fontSize = '10px';
                badge.style.fontWeight = 'bold';
                badge.style.minWidth = '16px';
                badge.style.textAlign = 'center';
                notificationBtn.style.position = 'relative';
                notificationBtn.appendChild(badge);
            }
            badge.style.display = 'block';
            badge.textContent = items.length > 9 ? '9+' : items.length;

            // Attach dismiss events
            listContainer.querySelectorAll('.dismiss-mini-notif').forEach(btn => {
                btn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const id = parseInt(e.target.getAttribute('data-id'));
                    const hidden = JSON.parse(localStorage.getItem('quarto_hidden_mini_notifs')) || [];
                    hidden.push(id);
                    localStorage.setItem('quarto_hidden_mini_notifs', JSON.stringify(hidden));
                    renderMiniNotifs();
                });
            });
        }

        renderMiniNotifs();

        // Listen for storage changes to update instantly across tabs or same page interactions
        window.addEventListener('storage', (e) => {
            if (e.key === 'quarto_announcements' || e.key === 'quarto_admin_messages') {
                renderMiniNotifs();
            }
        });
    }

    // Listen for the custom 'layout-ready' event from layout.js
    window.addEventListener('layout-ready', initNotifications);

    // Also try immediate init if layout is already present (failsafe)
    if (document.getElementById('notificationBtn')) {
        initNotifications();
    }
})();
