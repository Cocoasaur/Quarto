/* ============================================
   QUARTO - NOTIFICATIONS MANAGEMENT
   Ready for backend integration
   ============================================ */

let notifications = [];

function notify(message, type = 'info') {
    if (typeof window.showNotification === 'function') {
        window.showNotification(message, type);
        return;
    }
    console.log(String(message || ''));
}

document.addEventListener('DOMContentLoaded', () => {
    loadNotifications();
    setupEventListeners();
});

function setupEventListeners() {
    const notificationForm = document.getElementById('notificationForm');
    if (notificationForm) {
        notificationForm.addEventListener('submit', handleNotificationSubmit);
    }
}

async function loadNotifications() {
    try {
        // TODO: Replace with actual API call
        // const response = await apiRequest('/notifications', 'GET');
        // notifications = response.data;

        // Mock data
        notifications = [
            {
                id: 1,
                title: 'Payment Reminder',
                message: 'Monthly rent is due on January 1st',
                recipients: 'all',
                date: '2024-01-01',
                createdBy: 'Admin'
            },
            {
                id: 2,
                title: 'Maintenance Schedule',
                message: 'Water system maintenance on January 5th',
                recipients: 'all',
                date: '2024-01-02',
                createdBy: 'Admin'
            }
        ];

        renderNotifications();
    } catch (error) {
        console.error('Failed to load notifications:', error);
    }
}

function renderNotifications() {
    const list = document.getElementById('notificationsList');
    if (!list) return;

    if (notifications.length === 0) {
        list.innerHTML = '<p class="no-data">No notifications yet</p>';
        return;
    }

    list.innerHTML = notifications.map(notif => `
        <div class="notification-item">
            <div class="notification-header">
                <div class="notification-title">${notif.title}</div>
                <div class="notification-date">${formatDate(notif.date)}</div>
            </div>
            <div class="notification-message">${notif.message}</div>
            <div class="notification-recipients">
                Recipients: ${notif.recipients === 'all' ? 'All Tenants' : 'Specific Tenants'}
            </div>
        </div>
    `).join('');
}

function openNotificationModal() {
    const modal = document.getElementById('notificationModal');
    const form = document.getElementById('notificationForm');

    form.reset();
    modal.classList.add('active');
    modal.style.display = 'flex';
}

function closeNotificationModal() {
    const modal = document.getElementById('notificationModal');
    modal.classList.remove('active');
    modal.style.display = 'none';
}

async function handleNotificationSubmit(e) {
    e.preventDefault();

    const notificationData = {
        title: document.getElementById('title').value,
        message: document.getElementById('message').value,
        recipients: document.getElementById('recipients').value,
        date: new Date().toISOString()
    };

    try {
        // TODO: Send notification via API
        // await apiRequest('/notifications', 'POST', notificationData);
        console.log('Send notification:', notificationData);

        notify('Notification sent successfully', 'success');
        closeNotificationModal();
        loadNotifications();
    } catch (error) {
        console.error('Failed to send notification:', error);
        notify('Failed to send notification', 'error');
    }
}

function formatDate(dateString) {
    const date = new Date(dateString);
    return date.toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' });
}

function switchTab(tabName) {
    // Remove active class from all tabs and content
    document.querySelectorAll('.tab-btn').forEach(btn => btn.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach(content => content.classList.remove('active'));

    // Add active class to clicked tab and corresponding content
    event.target.classList.add('active');
    document.getElementById(`${tabName}-tab`).classList.add('active');
}
