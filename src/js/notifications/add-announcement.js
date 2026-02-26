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
            <div class="modal-form-group">
                <label>To</label>
                <input type="text" name="recipient" placeholder="Recipients; All Tenants '@all' or Tenant '@ tenantname'" required>
            </div>
            
            <div class="modal-form-group">
                <label>Subject</label>
                <input type="text" name="subject" placeholder="Subject" required>
            </div>
            
            <div class="modal-form-group">
                <label>Notice Type</label>
                <select name="noticeType" placeholder="Payment, Lease, Maintenance, General" required>
                    <option value="Payment">Payment</option>
                    <option value="Lease">Lease</option>
                    <option value="Maintenance">Maintenance</option>
                    <option value="General">General</option>
                </select>
            </div>
            
            <div class="modal-form-group">
                <label>Message Content</label>
                <textarea name="message" placeholder="Message here..." required></textarea>
            </div>
            
            <div class="modal-form-row">
                <div class="modal-form-group">
                    <label>Schedule Send</label>
                    <input type="date" name="scheduleDate" required>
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
            
            <div class="modal-form-group">
                <label>Delivery Method:</label>
                <div class="delivery-method-group">
                    <button type="button" class="delivery-btn" data-value="Email">Email</button>
                    <button type="button" class="delivery-btn" data-value="SMS">SMS</button>
                    <button type="button" class="delivery-btn active" data-value="Both">Both</button>
                </div>
                <input type="hidden" name="deliveryMethod" id="deliveryMethodInput" value="Both">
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
                handleSendAnnouncement(form, modal);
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

    const deliveryBtns = modalOverlay.querySelectorAll('.delivery-btn');
    const deliveryInput = modalOverlay.querySelector('#deliveryMethodInput');

    deliveryBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            deliveryBtns.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            deliveryInput.value = btn.getAttribute('data-value');
        });
    });
}

function handleSendAnnouncement(form, modal) {
    const formData = new FormData(form);
    const announcement = {
        id: Date.now(),
        recipient: formData.get('recipient'),
        subject: formData.get('subject'),
        noticeType: formData.get('noticeType'),
        message: formData.get('message'),
        scheduleDate: formData.get('scheduleDate'),
        priority: formData.get('priority'),
        deliveryMethod: formData.get('deliveryMethod'),
        timestamp: new Date().toISOString(),
        status: 'Scheduled'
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
    } else {
        alert('Announcement scheduled successfully!');
    }

    modal.close();

    // Refresh table if the function exists
    if (window.renderAnnouncements) {
        window.renderAnnouncements();
    }
}
