/**
 * add-announcement.js
 * Logic for opening the send announcement modal and handling the form.
 */

document.addEventListener('DOMContentLoaded', () => {
    const addBtn = document.getElementById('addAnnouncementBtn');
    if (addBtn) {
        addBtn.addEventListener('click', openAnnouncementModal);
    }
});

function openAnnouncementModal() {
    const formHtml = `
        <form id="announcementForm" class="announcement-form-section">
            <div class="modal-form-group position-relative" style="position: relative;">
                <label>To <span style="font-size: 11px; color:#6b7280; font-weight:normal;">(Use @ to mention a tenant or @all)</span></label>
                <input type="text" name="recipient" id="announcementRecipient" placeholder="@all or @tenant_name" autocomplete="off" required>
                <div id="adminMentionDropdown" class="mention-dropdown" style="display:none; position: absolute; top: 100%; left: 0; right: 0; background: white; border: 1px solid #e5e7eb; border-radius: 6px; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.1); z-index: 50; max-height: 150px; overflow-y: auto;"></div>
            </div>
            
            <div class="modal-form-group">
                <label>Subject</label>
                <input type="text" name="subject" placeholder="Subject" required>
            </div>
            
            <div class="modal-form-group">
                <label>Message Content</label>
                <textarea name="message" placeholder="Message here..." required></textarea>
            </div>

            <div class="modal-form-group">
                <label>Category</label>
                <select name="noticeType" placeholder="Payment, Lease, Maintenance, General" required>
                    <option value="Payment">Payment</option>
                    <option value="Lease">Lease</option>
                    <option value="Maintenance">Maintenance</option>
                    <option value="General">General</option>
                </select>
            </div>
            
            <div class="modal-form-row">
                <div class="modal-form-group">
                    <label>Schedule Send <span style="color:#64748b;font-size:12px;">(Optional)</span></label>
                    <input type="date" name="scheduleDate">
                </div>
                <div class="modal-form-group">
                    <label>Priority</label>
                    <select name="priority" required>
                        <option value="High">High</option>
                        <option value="Medium">Medium</option>
                        <option value="Low">Low</option>
                    </select>
                </div>
            </div>
        </form>
    `;

    const modal = new Modal({
        title: 'Send Announcement',
        content: formHtml,
        width: 'medium',
        confirmText: 'Send',
        cancelText: 'Cancel',
        showCloseButton: false,
        onConfirm: () => {
            const form = document.getElementById('announcementForm');
            if (form && form.checkValidity()) {
                const recipient = form.elements['recipient'].value.trim();
                if (!recipient.startsWith('@')) {
                    if (window.showNotification) {
                        window.showNotification('Recipient must start with @', 'error');
                    } else if (typeof Modal !== 'undefined') {
                        new Modal({ title: 'Error', content: '<p style="text-align:center; padding: 20px 0;">Recipient must start with @</p>', width: 'small', cancelText: 'OK', showCloseButton: false }).open();
                    } else { console.log('Recipient must start with @'); }
                    return;
                }

                if (window.showGlobalConfirmation) {
                    window.showGlobalConfirmation('Confirm Send', 'Are you sure you want to send this announcement?', () => {
                        handleSendAnnouncement(form, modal);
                    });
                } else if (typeof Modal !== 'undefined') {
                    const sendModal = new Modal({
                        title: 'Confirm Send',
                        content: '<p style="margin: 0; color: #374151;">Are you sure you want to send this announcement?</p>',
                        width: 'small',
                        showCloseButton: false,
                        confirmText: 'Send',
                        cancelText: 'Cancel',
                        onConfirm: () => {
                            handleSendAnnouncement(form, modal);
                            sendModal.close();
                        }
                    });
                    sendModal.open();
                }
            } else {
                form.reportValidity();
            }
        }
    });

    modal.open();

    // After opening, style the cancel button and handle delivery method toggle
    const modalOverlay = modal.overlay;
    const cancelBtn = modalOverlay.querySelector('.close-action');
    if (cancelBtn) {
        cancelBtn.classList.add('cancel-announcement');
    }

    // Setup Mentions Autocomplete
    setTimeout(setupAdminMentionsAutocomplete, 100);
}

function setupAdminMentionsAutocomplete() {
    const input = document.getElementById('announcementRecipient');
    const dropdown = document.getElementById('adminMentionDropdown');
    if (!input || !dropdown) return;

    // Build lists
    const special = [{ id: 'all', name: 'All Tenants', email: 'all' }];
    const tenantsData = JSON.parse(localStorage.getItem('quarto_tenants')) || [];
    const allOptions = [...special, ...tenantsData];

    input.addEventListener('input', (e) => {
        const val = e.target.value;
        if (val.startsWith('@')) {
            const search = val.substring(1).toLowerCase();
            const matches = allOptions.filter(t =>
                (t.name && t.name.toLowerCase().includes(search)) ||
                (t.email && t.email.toLowerCase().includes(search)) ||
                (typeof t === 'string' && t.toLowerCase().includes(search)) ||
                (t.id === 'all' && 'all tenants'.includes(search))
            );

            if (matches.length > 0) {
                dropdown.innerHTML = matches.map(m => {
                    const isAll = m.id === 'all' || m.name === 'All Tenants';
                    const dispName = isAll ? 'All Tenants' : (m.fullName || m.name || [m.firstName, m.lastName].filter(Boolean).join(' ') || (typeof m === 'string' ? m : 'Unknown Tenant')).trim();
                    const mentionVal = isAll ? 'all' : dispName;
                    return `
                    <div class="mention-item" style="padding: 10px 15px; cursor: pointer; border-bottom: 1px solid #f3f4f6;" onclick="selectAdminMention('@${mentionVal}')">
                        <strong>${dispName}</strong> ${m.email && m.id !== 'all' ? `<span style="font-size:11px; color:#6b7280;">(${m.email})</span>` : ''}
                    </div>
                    `;
                }).join('');
                dropdown.style.display = 'block';
            } else {
                dropdown.style.display = 'none';
            }
        } else {
            dropdown.style.display = 'none';
        }
    });

    window.selectAdminMention = function (name) {
        input.value = name;
        dropdown.style.display = 'none';
        input.focus();
    };

    // Close on click outside
    document.addEventListener('click', (e) => {
        if (e.target !== input && !dropdown.contains(e.target)) {
            dropdown.style.display = 'none';
        }
    });
}

async function handleSendAnnouncement(form, modal) {
    const formData = new FormData(form);

    // Fetch the logged-in admin's real name from Firestore
    let postedByName = 'Admin';
    if (window.auth && window.db) {
        const user = window.auth.currentUser;
        if (user) {
            try {
                const doc = await window.db.collection('admins').doc(user.uid).get();
                if (doc.exists) {
                    const d = doc.data();
                    const full = [(d.firstName || '').trim(), (d.lastName || '').trim()].filter(Boolean).join(' ');
                    if (full) postedByName = full;
                }
            } catch (e) {
                console.warn('Could not fetch admin name:', e);
            }
        }
    }

    const selectedCategory = formData.get('noticeType') || 'General';

    const announcement = {
        id: Date.now(),
        recipient: formData.get('recipient'),
        subject: formData.get('subject'),
        category: selectedCategory,
        noticeType: selectedCategory,
        message: formData.get('message'),
        scheduleDate: formData.get('scheduleDate'),
        priority: formData.get('priority'),
        timestamp: new Date().toISOString(),
        status: 'Scheduled',
        postedByName
    };

    // Store in localStorage for now
    const announcements = JSON.parse(localStorage.getItem('quarto_announcements')) || [];
    announcements.unshift(announcement);
    localStorage.setItem('quarto_announcements', JSON.stringify(announcements));

    // Sync to Firestore for tenant dashboard access
    if (window.db) {
        window.db.collection('managed_announcements').doc(String(announcement.id)).set(announcement)
            .catch(err => console.error('Firestore sync error (add announcement):', err));
    }

    // Show confirmation and close
    if (window.showNotification) {
        window.showNotification('Announcement scheduled successfully!', 'success');
    } else if (typeof Modal !== 'undefined') {
        new Modal({
            title: 'Success',
            content: '<p style="text-align:center; padding: 20px 0;">Announcement scheduled successfully!</p>',
            width: 'small',
            cancelText: 'OK',
            showCloseButton: false
        }).open();
    } else {
        // Fallback for absolutely no modal system
        console.log('Announcement scheduled successfully');
    }

    modal.close();

    // Refresh admin Inbox announcements if the renderer is available.
    if (window.renderAnnouncements) {
        window.renderAnnouncements();
    }
}
