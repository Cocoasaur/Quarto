/**
 * tenant-announcements.js
 * Renders announcements from localStorage (posted by admin) in a read-only view
 * with search and priority/type filtering for the tenant side.
 */

// ─── State ────────────────────────────────────────────────────────────────────

let currentTypeFilter = 'all';
let currentTenantName = null; // Populated from Firestore on auth state change

// ─── Tab Switching ────────────────────────────────────────────────────────────

/**
 * Switch the active announcement type tab.
 * @param {string} type  - 'all' | 'payment' | 'maintenance' | 'general'
 * @param {HTMLElement} activeBtn - The clicked button element
 */
window.switchAnnouncementTab = function (type, activeBtn) {
    document.querySelectorAll('.tab-btn').forEach(btn => btn.classList.remove('active'));
    if (activeBtn) activeBtn.classList.add('active');

    currentTypeFilter = type;
    renderTenantAnnouncements();
};

// ─── Rendering ────────────────────────────────────────────────────────────────

window.renderTenantAnnouncements = function () {
    const listContainer = document.getElementById('tenantAnnouncementsList');
    if (!listContainer) return;

    const announcements = JSON.parse(localStorage.getItem('quarto_announcements')) || [];
    const deletedAnnouncements = JSON.parse(localStorage.getItem('quarto_tenant_deleted_announcements')) || [];
    const searchText = (document.getElementById('searchAnnouncements')?.value || '').toLowerCase();
    const priorityFilter = document.getElementById('filterPriority')?.value || 'all';

    const tenantMessagesAdmin = JSON.parse(localStorage.getItem('quarto_admin_messages')) || [];
    const tenantMessagesOthers = JSON.parse(localStorage.getItem('quarto_tenant_to_tenant_messages')) || [];

    // Combine everything visible to this tenant
    const combinedList = [
        ...announcements,
        ...tenantMessagesAdmin.filter(m => m.sender === 'Tenant'), // In a real app, filter by actual tenant ID
        ...tenantMessagesOthers.filter(m => m.sender === 'Tenant' || m.recipient === '@tenant')
    ];

    let filtered = combinedList.filter(a => !deletedAnnouncements.includes(a.id));

    if (currentTypeFilter !== 'all') {
        filtered = filtered.filter(a =>
            (a.noticeType || '').toLowerCase() === currentTypeFilter
        );
    }

    if (priorityFilter !== 'all') {
        filtered = filtered.filter(a =>
            (a.priority || '').toLowerCase() === priorityFilter
        );
    }

    if (searchText) {
        filtered = filtered.filter(a =>
            (a.subject || '').toLowerCase().includes(searchText) ||
            (a.message || '').toLowerCase().includes(searchText)
        );
    }

    filtered.sort((a, b) => (b.id || 0) - (a.id || 0));

    if (filtered.length === 0) {
        listContainer.innerHTML = `
            <p style="text-align:center; padding:40px; color:#6b7280;">
                No announcements or messages at this time.
            </p>`;
        return;
    }

    listContainer.innerHTML = filtered.map(item => buildAnnouncementCard(item)).join('');
};

function buildAnnouncementCard(ann) {
    const priorityClass = (ann.priority || 'low').toLowerCase();
    const typeClass = (ann.noticeType || 'general').toLowerCase();

    let dateDisplay = ann.scheduleDate || '';
    if (dateDisplay) {
        try {
            dateDisplay = new Date(`${dateDisplay}T00:00:00`)
                .toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' });
        } catch (_) { /* keep raw */ }
    }

    // Safely escape subject for use in an inline attribute
    const safeSubject = (ann.subject || 'Untitled').replace(/'/g, "\\'").replace(/"/g, '&quot;');

    return `
        <div class="notification-item ${priorityClass}">
            <div class="notification-info">
                <div class="notification-header">
                    <span class="type-badge ${typeClass}">${ann.noticeType || 'General'}</span>
                    <span class="priority-label">${ann.priority || 'Low'} Priority</span>
                    ${dateDisplay
            ? `<span style="margin-left:auto; font-size:12px; color:#9ca3af;">📅 ${dateDisplay}</span>`
            : ''}
                </div>

                <h3>${ann.subject || 'Untitled'}</h3>
                <p>${ann.message || ''}</p>

                <div class="notification-meta" style="display:flex; justify-content:space-between; align-items:center;">
                    <div>
                        <span style="display:block; margin-bottom:4px; font-weight:500; color:#4b5563;">
                            From: ${ann.sender === 'Tenant'
            ? `${ann.senderName || ann.sender} (Tenant)`
            : `${ann.postedByName || 'Admin'} (Admin)`}
                        </span>
                        <span>To: ${ann.recipient || 'All Tenants'}</span>
                    </div>
                    <div style="display:flex; gap:8px;">
                        ${ann.sender === 'Tenant' ?
            `<button
                            style="padding:6px 12px; font-size:13px; background-color:#ef4444; color:white; border:none; border-radius:6px; cursor:pointer;"
                            onclick="permanentDeleteTenantMessage(${ann.id}, '${ann.recipient}')">
                            Delete
                        </button>` : ''}
                        <button
                            class="btn-primary"
                            style="padding:6px 12px; font-size:13px;"
                            onclick="openReplyModal(${ann.id}, '${safeSubject}')">
                            Reply
                        </button>
                        ${ann.sender !== 'Tenant' ?
            `<button
                            style="padding:6px 12px; font-size:13px; background-color:#ef4444; color:white; border:none; border-radius:6px; cursor:pointer;"
                            onclick="deleteTenantAnnouncement(${ann.id})">
                            Delete
                        </button>` : ''}
                    </div>
                </div>
                <!-- Replies Container inside Card -->
                <div class="replies-container" style="margin-top: 16px; padding-top: 16px; border-top: 1px solid #e5e7eb;">
                    ${renderReplies(ann.id)}
                </div>
            </div>
        </div>
    `;
}

window.permanentDeleteTenantMessage = function (id, recipient) {
    if (typeof Modal === 'undefined') return;

    const confirmModal = new Modal({
        title: 'Delete Message',
        content: '<p style="margin: 0; color: #374151;">Are you sure you want to permanently delete this message? This action cannot be undone.</p>',
        width: 'small',
        showCloseButton: false,
        confirmText: 'Delete',
        cancelText: 'Cancel',
        onConfirm: () => {
            const storageKey = (recipient || '').toLowerCase() === '@admin'
                ? 'quarto_admin_messages'
                : 'quarto_tenant_to_tenant_messages';

            let messages = JSON.parse(localStorage.getItem(storageKey)) || [];
            messages = messages.filter(m => m.id !== id);
            localStorage.setItem(storageKey, JSON.stringify(messages));

            // Also delete replies linked to this message
            let replies = JSON.parse(localStorage.getItem('quarto_replies')) || [];
            replies = replies.filter(r => r.parentId !== id);
            localStorage.setItem('quarto_replies', JSON.stringify(replies));

            renderTenantAnnouncements();
            showNotificationOrAlert('Message deleted.', 'success');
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

function renderReplies(parentId) {
    const replies = JSON.parse(localStorage.getItem('quarto_replies')) || [];
    const thread = replies.filter(r => r.parentId === parentId).sort((a, b) => a.id - b.id);

    if (thread.length === 0) return '';

    return thread.map(r => {
        const isAdmin = r.senderRole === 'Admin' || r.sender === 'Admin';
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
                ${!isAdmin ?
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
            renderTenantAnnouncements();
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

function formatDateString(iso) {
    try {
        const options = { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' };
        return new Date(iso).toLocaleString('en-US', options);
    } catch (e) { return iso; }
}

window.deleteTenantAnnouncement = function (id) {
    if (typeof Modal !== 'undefined') {
        const confirmModal = new Modal({
            title: 'Delete Announcement',
            content: '<p style="margin: 0; color: #374151;">Are you sure you want to delete this announcement from your view? This action cannot be undone.</p>',
            width: 'small',
            showCloseButton: false,
            confirmText: 'Delete',
            cancelText: 'Cancel',
            onConfirm: () => {
                executeDelete(id);
                confirmModal.close();
            }
        });

        // Add danger styling to the confirm button after modal is constructed
        setTimeout(() => {
            const confirmBtn = confirmModal.overlay.querySelector('.confirm-action');
            if (confirmBtn) {
                confirmBtn.style.backgroundColor = '#ef4444';
            }
        }, 0);

        confirmModal.open();
    } else {
        // Fallback if modal is not loaded
        executeDelete(id);
    }

    function executeDelete(annId) {
        const deletedAnnouncements = JSON.parse(localStorage.getItem('quarto_tenant_deleted_announcements')) || [];
        if (!deletedAnnouncements.includes(annId)) {
            deletedAnnouncements.push(annId);
            localStorage.setItem('quarto_tenant_deleted_announcements', JSON.stringify(deletedAnnouncements));
        }
        renderTenantAnnouncements();
        showNotificationOrAlert('Announcement deleted.', 'success');
    }
};

// ─── Create Message Modal (Tenant → Anyone) ───────────────────────────────────

window.openCreateMessageModal = function () {
    if (typeof Modal === 'undefined') {
        console.error('Modal component is not loaded.');
        return;
    }

    const modal = new Modal({
        title: 'Create a Message',
        content: buildCreateMessageForm(),
        width: 'medium',
        showCloseButton: false,
        confirmText: 'Send',
        cancelText: 'Cancel',
        onConfirm: () => handleCreateMessageSubmit(modal),
    });

    modal.open();
    setTimeout(setupMentionsAutocomplete, 100);
};

function buildCreateMessageForm() {
    return `
        <form id="createMessageForm" class="announcement-form-section">
            <div class="modal-form-group" style="position:relative;">
                <label>
                    To
                    <span style="font-size:11px; color:#6b7280; font-weight:normal;">
                        (Use @ to mention Admin or other tenants)
                    </span>
                </label>
                <input
                    type="text"
                    name="recipient"
                    id="msgRecipient"
                    placeholder="@admin or @tenant_name"
                    autocomplete="off"
                    required>
                <div
                    id="mentionDropdown"
                    style="display:none; position:absolute; top:100%; left:0; right:0;
                           background:#fff; border:1px solid #e5e7eb; border-radius:6px;
                           box-shadow:0 4px 6px -1px rgba(0,0,0,.1); z-index:9999;
                           max-height:150px; overflow-y:auto;">
                </div>
            </div>

            <div class="modal-form-group">
                <label>Message Type</label>
                <select name="messageType" required>
                    <option value="" disabled selected>Select a category</option>
                    <option value="General">General</option>
                    <option value="Maintenance">Maintenance</option>
                    <option value="Payment">Payment</option>
                    <option value="Issue">Issue</option>
                </select>
            </div>

            <div class="modal-form-group">
                <label>Priority</label>
                <select name="priority" required>
                    <option value="Low" selected>Low</option>
                    <option value="Medium">Medium</option>
                    <option value="High">High</option>
                </select>
            </div>

            <div class="modal-form-group">
                <label>Subject</label>
                <input type="text" name="subject" placeholder="Subject" required>
            </div>

            <div class="modal-form-group">
                <label>Message</label>
                <textarea name="message" placeholder="Type your message here..." required rows="4"></textarea>
            </div>
        </form>
    `;
}

function handleCreateMessageSubmit(modal) {
    const form = document.getElementById('createMessageForm');
    if (!form) return;

    if (!form.checkValidity()) {
        form.reportValidity();
        return;
    }

    const recipient = form.elements['recipient'].value.trim();
    const type = form.elements['messageType'].value;
    const priority = form.elements['priority'].value;
    const subject = form.elements['subject'].value.trim();
    const message = form.elements['message'].value.trim();

    if (!recipient.startsWith('@')) {
        showNotificationOrAlert('Recipient must start with @', 'error');
        return;
    }

    sendMessage(recipient, type, priority, subject, message, modal);
}

// ─── Mentions Autocomplete ────────────────────────────────────────────────────

function setupMentionsAutocomplete() {
    const input = document.getElementById('msgRecipient');
    const dropdown = document.getElementById('mentionDropdown');
    if (!input || !dropdown) return;

    const admins = [{ id: 'admin', name: 'Admin', email: 'admin' }];
    const tenants = JSON.parse(localStorage.getItem('quarto_tenants')) || [];
    const allOptions = [...admins, ...tenants];

    input.addEventListener('input', () => {
        const val = input.value;

        if (!val.startsWith('@')) {
            dropdown.style.display = 'none';
            return;
        }

        const search = val.substring(1).toLowerCase();
        const matches = allOptions.filter(t =>
            (t.name && t.name.toLowerCase().includes(search)) ||
            (t.email && t.email.toLowerCase().includes(search))
        );

        if (matches.length === 0) {
            dropdown.style.display = 'none';
            return;
        }

        dropdown.innerHTML = matches.map(m => `
            <div
                class="mention-item"
                style="padding:10px 15px; cursor:pointer; border-bottom:1px solid #f3f4f6;"
                onmousedown="event.preventDefault(); selectMention('@${m.name}')">
                <strong>${m.name}</strong>
                ${m.id !== 'admin'
                ? `<span style="font-size:11px; color:#6b7280;">(${m.email})</span>`
                : ''}
            </div>
        `).join('');

        dropdown.style.display = 'block';
    });

    window.selectMention = function (name) {
        input.value = name;
        dropdown.style.display = 'none';
        input.focus();
    };

    document.addEventListener('click', (e) => {
        if (e.target !== input && !dropdown.contains(e.target)) {
            dropdown.style.display = 'none';
        }
    }, { once: false });
}

// ─── Send Message ─────────────────────────────────────────────────────────────

function sendMessage(recipient, type, priority, subject, message, modalInstance) {
    const payload = {
        id: Date.now(),
        recipient,
        noticeType: type,
        priority: priority,
        subject,
        message,
        sender: 'Tenant',
        senderName: currentTenantName || 'Tenant',
        timestamp: new Date().toISOString(),
        isRead: false,
    };

    const storageKey = recipient.toLowerCase() === '@admin'
        ? 'quarto_admin_messages'
        : 'quarto_tenant_to_tenant_messages';

    const messages = JSON.parse(localStorage.getItem(storageKey)) || [];
    messages.unshift(payload);
    localStorage.setItem(storageKey, JSON.stringify(messages));

    showNotificationOrAlert('Message sent successfully!', 'success');
    modalInstance.close();
}

// ─── Reply Modal (Tenant → Admin) ─────────────────────────────────────────────

window.openReplyModal = function (announcementId, subject) {
    if (typeof Modal === 'undefined') {
        console.error('Modal component is not loaded.');
        return;
    }

    const modal = new Modal({
        title: 'Reply to Announcement',
        content: buildReplyForm(subject),
        width: 'medium',
        showCloseButton: false,
        confirmText: 'Send Reply',
        cancelText: 'Cancel',
        onConfirm: () => handleReplySubmit(announcementId, subject, modal),
    });

    modal.open();
};

function buildReplyForm(subject) {
    const safeSubject = subject.replace(/"/g, '&quot;');
    return `
        <form id="replyAnnouncementForm" class="announcement-form-section">
            <div class="modal-form-group">
                <label>Replying to</label>
                <input type="text" value="${safeSubject}" disabled style="background:#f3f4f6;">
            </div>
            <div class="modal-form-group">
                <label>Message</label>
                <textarea
                    name="replyMessage"
                    placeholder="Type your message to the admin here..."
                    required
                    rows="4"></textarea>
            </div>
        </form>
    `;
}

function handleReplySubmit(announcementId, subject, modal) {
    const form = document.getElementById('replyAnnouncementForm');
    if (!form) return;

    if (!form.checkValidity()) {
        form.reportValidity();
        return;
    }

    sendReplyAsTenant(announcementId, subject, form.elements['replyMessage'].value, modal);
}

function sendReplyAsTenant(parentId, subject, message, modalInstance) {
    const reply = {
        id: Date.now(),
        parentId: parentId,
        subject: `Re: ${subject}`,
        message,
        sender: currentTenantName || 'Tenant',
        senderName: currentTenantName || 'Tenant',
        senderRole: 'Tenant',
        timestamp: new Date().toISOString(),
    };

    const replies = JSON.parse(localStorage.getItem('quarto_replies')) || [];
    replies.push(reply);
    localStorage.setItem('quarto_replies', JSON.stringify(replies));


    renderTenantAnnouncements();
    modalInstance.close();
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Use app-level notification if available, otherwise fall back to alert. */
function showNotificationOrAlert(msg, type = 'success') {
    if (typeof window.showNotification === 'function') {
        window.showNotification(msg, type);
    } else {
        alert(msg);
    }
}

// ─── Event Listeners ──────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', () => {
    // Fetch the logged-in tenant's name from Firestore and cache it
    if (typeof auth !== 'undefined' && typeof db !== 'undefined') {
        auth.onAuthStateChanged(async (user) => {
            if (user) {
                try {
                    const doc = await db.collection('tenants').doc(user.uid).get();
                    if (doc.exists) {
                        const data = doc.data();
                        const first = (data.firstName || '').trim();
                        const last = (data.lastName || '').trim();
                        currentTenantName = [first, last].filter(Boolean).join(' ') || null;
                    }
                } catch (err) {
                    console.warn('Could not fetch tenant name from Firestore:', err);
                }
            }
            renderTenantAnnouncements();
        });
    } else {
        renderTenantAnnouncements();
    }

    document.getElementById('searchAnnouncements')
        ?.addEventListener('input', renderTenantAnnouncements);

    document.getElementById('filterPriority')
        ?.addEventListener('change', renderTenantAnnouncements);

    document.getElementById('createMessageBtn')
        ?.addEventListener('click', openCreateMessageModal);
});