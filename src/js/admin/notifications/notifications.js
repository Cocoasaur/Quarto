/* ============================================
   QUARTO - NOTIFICATIONS MANAGEMENT
   Ready for backend integration
   ============================================ */



function switchTab(tabName) {
    // Remove active class from all tabs and content
    document.querySelectorAll('.tab-btn').forEach(btn => btn.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach(content => content.classList.remove('active'));

    // Add active class to clicked tab and corresponding content
    if (event) event.target.classList.add('active');
    document.getElementById(`${tabName}-tab`).classList.add('active');
}

// Render Announcements from localStorage
window.renderAnnouncements = function () {
    const listContainer = document.querySelector('#announcement-tab .notifications-list');
    if (!listContainer) return;

    const announcements = JSON.parse(localStorage.getItem('quarto_announcements')) || [];

    if (announcements.length === 0) {
        listContainer.innerHTML = '<p style="text-align: center; padding: 40px; color: #6b7280;">No announcement at this time</p>';
        return;
    }

    listContainer.innerHTML = announcements.map(ann => `
        <div class="notification-item ${ann.priority.toLowerCase()}">
            <div class="notification-info">
                <div class="notification-header">
                    <span class="type-badge ${ann.noticeType.toLowerCase()}">${ann.noticeType}</span>
                    <span class="priority-label">${ann.priority} Priority</span>
                </div>
                <h3>${ann.subject}</h3>
                <p>${ann.message}</p>
                <div class="notification-meta">
                    <span>To: ${ann.recipient}</span> • 
                    <span>Method: ${ann.deliveryMethod}</span> • 
                    <span>Scheduled: ${ann.scheduleDate}</span>
                </div>
            </div>
            <div class="notification-actions">
                <button class="btn-icon" onclick="deleteAnnouncement(${ann.id})">🗑️</button>
            </div>
        </div>
    `).join('');
};

window.deleteAnnouncement = function (id) {
    if (confirm('Are you sure you want to delete this announcement?')) {
        let announcements = JSON.parse(localStorage.getItem('quarto_announcements')) || [];
        announcements = announcements.filter(a => a.id !== id);
        localStorage.setItem('quarto_announcements', JSON.stringify(announcements));
        window.renderAnnouncements();
    }
};

// INITIALIZE
document.addEventListener('DOMContentLoaded', () => {
    window.renderAnnouncements();
});


