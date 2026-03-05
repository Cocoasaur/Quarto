/* ============================================
   QUARTO - NOTIFICATIONS MANAGEMENT
   Ready for backend integration
   ============================================ */

// Module-level cache for the logged-in admin's real name
let currentAdminName = null;

async function fetchAndCacheAdminName() {
    if (currentAdminName) return currentAdminName;
    if (!window.auth || !window.db) return null;
    const user = window.auth.currentUser;
    if (!user) return null;
    try {
        const doc = await window.db.collection('admins').doc(user.uid).get();
        if (doc.exists) {
            const d = doc.data();
            const full = [(d.firstName || '').trim(), (d.lastName || '').trim()].filter(Boolean).join(' ');
            if (full) currentAdminName = full;
        }
    } catch (e) {
        console.warn('Could not fetch admin name:', e);
    }
    return currentAdminName;
}

function switchTab(tabName) {
    // Remove active class from all tabs and content
    document.querySelectorAll('.tab-btn').forEach(btn => btn.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach(content => content.classList.remove('active'));

    // Add active class to clicked tab and corresponding content
    if (event) event.target.classList.add('active');
    document.getElementById(`${tabName}-tab`).classList.add('active');
}

// --- Unified Render Logic ---
function generateItemHTML(item, isTenant) {
    if (isTenant) {
        const typeCls = (item.noticeType || 'general').toLowerCase();
        const displayType = item.noticeType || 'Message';
        return `
        <div class="notification-item low">
            <div class="notification-info">
                <div class="notification-header">
                    <span class="type-badge ${typeCls}">${displayType}</span>
                    <span style="font-size: 11px; color: #6b7280;">${formatDate((item.timestamp || '').split('T')[0])}</span>
                </div>
                <h3>${item.subject}</h3>
                <p>${item.message}</p>
                <div class="notification-meta" style="justify-content: space-between; align-items: center; display: flex;">
                    <div>
                        <span style="display:block; margin-bottom: 4px; font-weight: 500; color: #4b5563;">From: ${item.senderName || item.sender || 'Tenant'} (Tenant)</span>
                    </div>
                </div>
            </div>
            <div class="notification-actions">
                <button class="btn-icon" onclick="deleteAdminMessage(${item.id})">🗑️</button>
            </div>
        </div>
        <!-- Replies Container -->
        <div class="replies-container" style="padding: 16px 20px; background: #fafafa; border-radius: 0 0 12px 12px; border: 1px solid #e5e7eb; border-top: none;">
            ${renderReplies(item.id)}
            <div style="margin-top: 12px;">
                <button class="btn-primary" style="padding: 6px 12px; font-size: 13px;" onclick="openAdminReplyModal(${item.id}, '${(item.subject || '').replace(/'/g, "\\'").replace(/"/g, '&quot;')}')">Reply</button>
            </div>
        </div>
        </div>`;
    } else {
        const prioCls = (item.priority || 'low').toLowerCase();
        const typeCls = (item.noticeType || 'general').toLowerCase();
        const displayType = item.noticeType || 'General';
        const displayPrio = item.priority || 'Low';
        return `
        <div class="notification-item ${prioCls}">
            <div class="notification-info">
                <div class="notification-header">
                    <span class="type-badge ${typeCls}">${displayType}</span>
                    <span class="priority-label">${displayPrio} Priority</span>
                </div>
                <h3>${item.subject}</h3>
                <p>${item.message}</p>
                <div class="notification-meta">
                    <span>To: ${item.recipient}</span> • 
                    <span>Scheduled: ${item.scheduleDate ? formatDate(item.scheduleDate) : 'Not Set'}</span>
                </div>
            </div>
            <div class="notification-actions">
                <button class="btn-icon" onclick="deleteAnnouncement(${item.id})">🗑️</button>
            </div>
        </div>
        <!-- Replies Container -->
        <div class="replies-container" style="padding: 16px 20px; background: #fafafa; border-radius: 0 0 12px 12px; border: 1px solid #e5e7eb; border-top: none;">
            ${renderReplies(item.id)}
            <div style="margin-top: 12px;">
                <button class="btn-primary" style="padding: 6px 12px; font-size: 13px;" onclick="openAdminReplyModal(${item.id}, '${(item.subject || '').replace(/'/g, "\\'").replace(/"/g, '&quot;')}')">Reply</button>
            </div>
        </div>
        </div>`;
    }
}

function renderReplies(parentId) {
    const replies = JSON.parse(localStorage.getItem('quarto_replies')) || [];
    const thread = replies.filter(r => r.parentId === parentId).sort((a, b) => a.id - b.id);

    if (thread.length === 0) return '';

    return thread.map(r => {
        const isAdmin = r.senderRole === 'Admin';
        const bg = isAdmin ? '#eff6ff' : '#ffffff';
        const border = isAdmin ? '#3b82f6' : '#d1d5db';
        const text = isAdmin ? '#1d4ed8' : '#374151';
        const displayName = isAdmin
            ? `${r.senderName || 'Admin'} (Admin)`
            : `${r.senderName || r.sender || 'Tenant'} (Tenant)`;
        return `
        <div class="reply-item" style="margin-left: 20px; padding: 12px; background: ${bg}; border-radius: 8px; margin-bottom: 8px; border-left: 3px solid ${border}; box-shadow: 0 1px 2px rgba(0,0,0,0.05);">
            <div style="display: flex; justify-content: space-between; margin-bottom: 6px;">
                <strong style="font-size: 13px; color: ${text};">${displayName}</strong>
                <span style="font-size: 11px; color: #9ca3af;">${formatDateString(r.timestamp)}</span>
            </div>
            <p style="font-size: 13px; color: #4b5563; margin: 0 0 8px 0;">${r.message}</p>
            <div style="display: flex; justify-content: flex-end; gap: 8px;">
                ${isAdmin ?
                `<button style="font-size: 11px; padding: 4px 8px; border: none; background: #ef4444; color: white; border-radius: 4px; cursor: pointer;" onclick="deleteReply(${r.id})">Delete</button>`
                : ''}
            </div>
        </div>
    `}).join('');
}

window.deleteReply = function (replyId) {
    if (typeof Modal === 'undefined') return;

    const confirmModal = new Modal({
        title: 'Delete Reply',
        content: '<p style="margin: 0; color: #374151;">Are you sure you want to delete this reply?</p>',
        width: 'small',
        showCloseButton: false,
        confirmText: 'Delete',
        cancelText: 'Cancel',
        onConfirm: () => {
            let replies = JSON.parse(localStorage.getItem('quarto_replies')) || [];
            replies = replies.filter(r => r.id !== replyId);
            localStorage.setItem('quarto_replies', JSON.stringify(replies));
            renderAllTabs();
            confirmModal.close();
        }
    });

    // Style confirm button as danger
    setTimeout(() => {
        const confirmBtn = confirmModal.overlay.querySelector('.confirm-action');
        if (confirmBtn) confirmBtn.style.backgroundColor = '#ef4444';
    }, 0);

    confirmModal.open();
};

window.openAdminReplyModal = function (parentId, subject) {
    if (typeof Modal === 'undefined') return;

    const safeSubject = subject.replace(/"/g, '&quot;');
    const modal = new Modal({
        title: 'Reply',
        content: `
            <form id="adminReplyForm" class="announcement-form-section">
                <div class="modal-form-group">
                    <label>Replying to</label>
                    <input type="text" value="${safeSubject}" disabled style="background:#f3f4f6;">
                </div>
                <div class="modal-form-group">
                    <label>Message</label>
                    <textarea name="replyMessage" placeholder="Type your reply here..." required rows="4"></textarea>
                </div>
            </form>`,
        width: 'medium',
        showCloseButton: false,
        confirmText: 'Send Reply',
        cancelText: 'Cancel',
        onConfirm: async () => {
            const form = document.getElementById('adminReplyForm');
            if (form && form.checkValidity()) {
                // Fetch admin name (uses cache after first call)
                await fetchAndCacheAdminName();
                const reply = {
                    id: Date.now(),
                    parentId: parentId,
                    subject: `Re: ${subject}`,
                    message: form.elements['replyMessage'].value,
                    sender: 'Admin',
                    senderName: currentAdminName || 'Admin',
                    senderRole: 'Admin',
                    timestamp: new Date().toISOString()
                };
                const replies = JSON.parse(localStorage.getItem('quarto_replies')) || [];
                replies.push(reply);
                localStorage.setItem('quarto_replies', JSON.stringify(replies));

                if (typeof window.showNotification === 'function') {
                    window.showNotification('Reply posted successfully!', 'success');
                } else if (typeof window.showNotificationOrAlert === 'function') {
                    window.showNotificationOrAlert('Reply posted successfully!', 'success');
                }

                renderAllTabs();
                modal.close();
            } else {
                form.reportValidity();
            }
        }
    });
    modal.open();
};

function formatDateString(iso) {
    try {
        const options = { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' };
        return new Date(iso).toLocaleString('en-US', options);
    } catch (e) { return iso; }
}

window.renderAllTabs = function () {
    const announcements = JSON.parse(localStorage.getItem('quarto_announcements')) || [];
    const messages = JSON.parse(localStorage.getItem('quarto_admin_messages')) || [];

    const isIssue = type => ['maintenance', 'issue'].includes((type || '').toLowerCase());
    const isBilling = type => (type || '').toLowerCase() === 'payment';
    const isOther = type => !isIssue(type) && !isBilling(type);

    const annGeneral = [...announcements].sort((a, b) => (b.id || 0) - (a.id || 0));
    const msgGeneral = messages.filter(m => isOther(m.noticeType));

    const annIssues = announcements.filter(a => isIssue(a.noticeType));
    const msgIssues = messages.filter(m => isIssue(m.noticeType));

    const annBilling = announcements.filter(a => isBilling(a.noticeType));
    const msgBilling = messages.filter(m => isBilling(m.noticeType));

    const issuesCombined = [
        ...annIssues.map(a => ({ ...a, _isTenant: false })),
        ...msgIssues.map(m => ({ ...m, _isTenant: true }))
    ].sort((a, b) => (b.id || 0) - (a.id || 0));

    const billingCombined = [
        ...annBilling.map(a => ({ ...a, _isTenant: false })),
        ...msgBilling.map(m => ({ ...m, _isTenant: true }))
    ].sort((a, b) => (b.id || 0) - (a.id || 0));

    const renderToContainer = (selector, list, emptyMsg, isTenantOnly = null) => {
        const container = document.querySelector(selector);
        if (!container) return;
        if (list.length === 0) {
            container.innerHTML = `<p style="text-align: center; padding: 40px; color: #6b7280;">${emptyMsg}</p>`;
            return;
        }
        container.innerHTML = list.map(item => {
            const isTenant = isTenantOnly !== null ? isTenantOnly : item._isTenant;
            return generateItemHTML(item, isTenant);
        }).join('');
    };

    renderToContainer('#announcement-tab .notifications-list', annGeneral, 'No announcement at this time', false);
    renderToContainer('#messages-tab .notifications-list', msgGeneral, 'No messages at this time', true);
    renderToContainer('#issues-tab .notifications-list', issuesCombined, 'No issue reports at this time', null);
    renderToContainer('#billing-tab .notifications-list', billingCombined, 'No billing notices at this time', null);
};

// Aliases for compatibility with other scripts
window.renderAnnouncements = window.renderAllTabs;
window.renderAdminMessages = window.renderAllTabs;

window.deleteAnnouncement = function (id) {
    if (typeof Modal === 'undefined') return;

    const confirmModal = new Modal({
        title: 'Delete Announcement',
        content: '<p style="margin: 0; color: #374151;">Are you sure you want to delete this announcement? This action cannot be undone.</p>',
        width: 'small',
        showCloseButton: false,
        confirmText: 'Delete',
        cancelText: 'Cancel',
        onConfirm: () => {
            let announcements = JSON.parse(localStorage.getItem('quarto_announcements')) || [];
            announcements = announcements.filter(a => a.id !== id);
            localStorage.setItem('quarto_announcements', JSON.stringify(announcements));
            window.renderAllTabs();
            confirmModal.close();
        }
    });

    // Style confirm button as danger
    setTimeout(() => {
        const confirmBtn = confirmModal.overlay.querySelector('.confirm-action');
        if (confirmBtn) confirmBtn.style.backgroundColor = '#ef4444';
    }, 0);

    confirmModal.open();
};

window.deleteAdminMessage = function (id) {
    if (typeof Modal === 'undefined') return;

    const confirmModal = new Modal({
        title: 'Delete Message',
        content: '<p style="margin: 0; color: #374151;">Are you sure you want to delete this message? This action cannot be undone.</p>',
        width: 'small',
        showCloseButton: false,
        confirmText: 'Delete',
        cancelText: 'Cancel',
        onConfirm: () => {
            let messages = JSON.parse(localStorage.getItem('quarto_admin_messages')) || [];
            messages = messages.filter(m => m.id !== id);
            localStorage.setItem('quarto_admin_messages', JSON.stringify(messages));
            window.renderAllTabs();
            confirmModal.close();
        }
    });

    // Style confirm button as danger
    setTimeout(() => {
        const confirmBtn = confirmModal.overlay.querySelector('.confirm-action');
        if (confirmBtn) confirmBtn.style.backgroundColor = '#ef4444';
    }, 0);

    confirmModal.open();
};

function formatDate(dateString) {
    try {
        const d = new Date(dateString + 'T00:00:00');
        if (isNaN(d.getTime())) return dateString;
        return d.toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' });
    } catch (e) {
        return dateString;
    }
}

// INITIALIZE
document.addEventListener('DOMContentLoaded', async () => {
    // Pre-fetch admin name so it's ready before the first reply is sent
    if (window.auth) {
        window.auth.onAuthStateChanged(async (user) => {
            if (user) await fetchAndCacheAdminName();
            window.renderAllTabs();
        });
    } else {
        window.renderAllTabs();
    }
});


