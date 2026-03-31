/**
 * send-notice.js
 * Handles the Send Notice modal for tenants.
 * Called from the View Tenant modal's "Send Notice" button.
 */

window.showSendNoticeModal = function (tenantData) {
    const contactInfo = tenantData.email || tenantData.phone || 'No contact info available';

    const formHtml = `
        <form id="sendNoticeForm" autocomplete="off">
            <div class="modal-form-section">
                <!-- To Field -->
                <div class="modal-form-group">
                    <label>To</label>
                    <input type="text" name="toInfo" value="${contactInfo} - auto-filled" readonly class="input-readonly">
                </div>
                
                <!-- Subject -->
                <div class="modal-form-group">
                    <label>Subject</label>
                    <input type="text" name="subject" placeholder="Subject" required>
                </div>

                <!-- Notice Type -->
                <div class="modal-form-group">
                    <label>Notice Type</label>
                    <div class="select-wrapper">
                        <select name="noticeType" required>
                            <option value="" disabled selected>Payment, Lease, Maintenance, General</option>
                            <option value="Payment">Payment Reminder</option>
                            <option value="Lease">Lease Update</option>
                            <option value="Maintenance">Maintenance Alert</option>
                            <option value="General">General Announcement</option>
                        </select>
                        <span class="select-arrow">▼</span>
                    </div>
                </div>

                <!-- Message Content -->
                <div class="modal-form-group">
                    <label>Message Content</label>
                    <textarea name="message" rows="5" placeholder="Message here..." required></textarea>
                </div>

                <!-- Schedule Send -->
                <div class="modal-form-group">
                    <label>Schedule Send</label>
                    <input type="date" name="scheduleDate">
                </div>

                <!-- Delivery Method -->
                <div class="modal-form-group">
                    <label>Delivery Method:</label>
                    <div class="delivery-method-toggle">
                        <button type="button" class="method-btn active" data-method="Email">Email</button>
                        <button type="button" class="method-btn" data-method="SMS">SMS</button>
                        <button type="button" class="method-btn" data-method="Both">Both</button>
                    </div>
                    <input type="hidden" name="deliveryMethod" value="Email">
                </div>
            </div>
        </form>
    `;

    const modal = new Modal({
        title: 'Send Notice',
        content: formHtml,
        width: 'medium',
        showCloseButton: false, // Hidden as per design (image doesn't show X, but we usually have one. Assuming no X based on payment modal discussion, but can enable if needed. Design implies minimal header.)
        // Actually the provided image DOES NOT show an X button in the corner, similar to delete modal request.
        confirmText: 'Send',
        cancelText: 'Cancel',
        onConfirm: () => {
            const form = document.getElementById('sendNoticeForm');
            if (form) form.requestSubmit();
        }
    });

    modal.open();
    const overlay = modal.overlay;

    // Delivery Method Toggle Logic
    const methodBtns = overlay.querySelectorAll('.method-btn');
    const methodInput = overlay.querySelector('input[name="deliveryMethod"]');

    methodBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            methodBtns.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            methodInput.value = btn.dataset.method;
        });
    });

    // Form Submission
    overlay.querySelector('#sendNoticeForm').addEventListener('submit', (e) => {
        e.preventDefault();

        const formData = new FormData(e.target);

        // Mock sending notice
        const noticeData = {
            id: Date.now(),
            tenantId: tenantData.id,
            to: formData.get('toInfo'),
            subject: formData.get('subject'),
            type: formData.get('noticeType'),
            message: formData.get('message'),
            scheduleDate: formData.get('scheduleDate'),
            method: formData.get('deliveryMethod'),
            status: 'Sent' // or Scheduled
        };

        console.log('Sending notice:', noticeData);

        modal.close();

        const tenantLabel = [tenantData.firstName, tenantData.lastName].filter(Boolean).join(' ') || tenantData.fullName || 'Tenant';
        const auditEntry = {
            action: 'tenant_notice_sent',
            icon: '📣',
            summaryText: `Sent ${noticeData.type || 'General'} notice to ${tenantLabel} via ${noticeData.method}`,
            details: `Sent a ${noticeData.type || 'General'} notice through ${noticeData.method}.`,
            targetType: 'tenant',
            targetId: String(tenantData.uid || tenantData.id || ''),
            targetLabel: tenantLabel,
            before: null,
            after: {
                subject: noticeData.subject,
                type: noticeData.type,
                method: noticeData.method,
                scheduleDate: noticeData.scheduleDate,
            },
        };
        if (typeof window.QuartoState?.recordAuditLog === 'function') {
            window.QuartoState.recordAuditLog(auditEntry);
        } else {
            window.QuartoState?.pushAdminRecentActivity?.(auditEntry);
        }

        // Show success notification
        if (window.showNotification) {
            window.showNotification(`Notice sent to ${tenantLabel} via ${noticeData.method}!`, 'success');
        } else {
            console.log(`Notice sent to ${tenantLabel} via ${noticeData.method}!`);
        }
    });
};
