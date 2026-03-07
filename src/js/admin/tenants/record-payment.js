/**
 * record-payment.js
 * Handles the Record Payment modal for tenants.
 * Called from the View Tenant modal's "Record Payment" button.
 */

const TENANT_RECORD_PAYMENT_COLLECTION = 'payments';
const TENANT_RECORD_LEGACY_PAYMENT_COLLECTION = 'managed_payments';

function syncRecordedPaymentToFirestore(payment) {
    if (!window.db || !payment) return;

    const docId = String(payment.id || '').trim();
    if (!docId) return;

    const writes = [
        window.db.collection(TENANT_RECORD_PAYMENT_COLLECTION).doc(docId).set(payment),
        window.db.collection(TENANT_RECORD_LEGACY_PAYMENT_COLLECTION).doc(docId).set(payment)
    ];

    Promise.all(writes).catch((err) => {
        console.error('Firestore sync error (record payment):', err);
    });
}

window.showRecordPaymentModal = function (tenantData) {
    const formHtml = `
        <form id="recordPaymentForm" autocomplete="off">
            <div class="modal-form-section">
                <!-- Tenant Info (Auto-filled, readonly) -->
                <div class="modal-form-group">
                    <label>Tenant Name</label>
                    <input type="text" name="tenantName" value="${tenantData.fullName} - auto-filled" readonly class="input-readonly">
                </div>
                
                <div class="modal-form-group">
                    <label>Room Number</label>
                    <input type="text" name="roomNumber" value="${tenantData.room || 'N/A'}" readonly class="input-readonly">
                </div>

                <!-- Payment Details Section -->
                <div class="payment-details-header">Payment Details:</div>
                
                <div class="modal-form-row">
                    <div class="modal-form-group">
                        <label>Amount Paid</label>
                        <div class="input-with-prefix">
                            <span class="input-prefix">₱</span>
                            <input type="number" name="amountPaid" step="0.01" placeholder="0.00" required>
                        </div>
                    </div>
                    <div class="modal-form-group">
                        <label>Payment Date</label>
                        <input type="date" name="paymentDate" required>
                    </div>
                </div>

                <div class="modal-form-row">
                    <div class="modal-form-group">
                        <label>Payment Method:</label>
                        <div class="payment-method-toggle">
                            <button type="button" class="method-btn active" data-method="Cash">Cash</button>
                            <button type="button" class="method-btn" data-method="GCash">
                                <span class="gcash-icon">G</span> GCash
                            </button>
                        </div>
                        <input type="hidden" name="paymentMethod" value="Cash">
                    </div>
                    <div class="modal-form-group">
                        <label>Reference Number</label>
                        <input type="text" name="referenceNumber" placeholder="Optional">
                    </div>
                </div>

                <div class="modal-form-group">
                    <label>Notes:</label>
                    <textarea name="notes" rows="3" placeholder="Leave a note..."></textarea>
                </div>
            </div>
        </form>
    `;

    const modal = new Modal({
        title: 'Record Payment',
        content: formHtml,
        width: 'medium',
        showCloseButton: false,
        confirmText: 'Save Payment',
        cancelText: 'Cancel',
        onConfirm: () => {
            const form = document.getElementById('recordPaymentForm');
            if (form) form.requestSubmit();
        }
    });

    modal.open();

    const overlay = modal.overlay;

    // Set default payment date to today
    const today = new Date().toISOString().split('T')[0];
    overlay.querySelector('input[name="paymentDate"]').value = today;

    // Payment Method Toggle Logic
    const methodBtns = overlay.querySelectorAll('.method-btn');
    const methodInput = overlay.querySelector('input[name="paymentMethod"]');

    methodBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            methodBtns.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            methodInput.value = btn.dataset.method;
        });
    });

    // Form Submission
    overlay.querySelector('#recordPaymentForm').addEventListener('submit', (e) => {
        e.preventDefault();

        const formData = new FormData(e.target);

        const newPayment = {
            id: Date.now(),
            tenant: tenantData.fullName,
            room: tenantData.room,
            type: 'Monthly Rent',
            amount: parseFloat(formData.get('amountPaid')),
            dueDate: formData.get('paymentDate'), // Using payment date as due date for simplicity
            paidOn: formData.get('paymentDate'),
            status: 'Paid',
            method: formData.get('paymentMethod'),
            referenceNumber: formData.get('referenceNumber'),
            notes: formData.get('notes')
        };

        // Save to localStorage
        let payments = JSON.parse(localStorage.getItem('quarto_payments')) || [];
        payments.unshift(newPayment); // Add to beginning
        localStorage.setItem('quarto_payments', JSON.stringify(payments));

        // Sync to Firestore (new primary collection: payments)
        syncRecordedPaymentToFirestore({
            ...newPayment,
            tenantEmail: tenantData.email || ''
        });

        modal.close();

        // Show success notification
        if (window.showNotification) {
            window.showNotification(`Payment of ₱${newPayment.amount.toLocaleString(undefined, { minimumFractionDigits: 2 })} recorded for ${tenantData.fullName}!`, 'success');
        }

        // Refresh payments table if we're on the payments page
        if (typeof window.renderPaymentsTable === 'function') {
            window.renderPaymentsTable();
        }
    });
};
