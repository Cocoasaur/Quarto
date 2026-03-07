/**
 * add-payment.js
 * Logic for adding a new payment.
 * Features a modal to select an existing tenant.
 */

document.addEventListener('DOMContentLoaded', () => {
    const addPaymentBtn = document.getElementById('addPaymentBtn');
    if (addPaymentBtn) {
        addPaymentBtn.addEventListener('click', () => showAddPaymentModal());
    }

    // This is a fallback if the Modal class is not available globally.
    if (typeof Modal === 'undefined') {
        console.error("Modal class is not defined. Please ensure modal.js is loaded.");
    }
});

// To store the tenant selected for the payment
let selectedTenantForPayment = null;

const ADD_PAYMENT_COLLECTION = 'payments';
const ADD_PAYMENT_LEGACY_COLLECTION = 'managed_payments';

async function syncPaymentToFirestore(payment) {
    if (!payment) {
        throw new Error('Missing payment payload.');
    }

    if (!window.db) {
        throw new Error('Firestore is not initialized on this page.');
    }

    const docId = String(payment.id || '').trim();
    if (!docId) {
        throw new Error('Missing payment id.');
    }

    const payload = { ...payment, updatedAt: new Date().toISOString() };
    const writes = [
        window.db.collection(ADD_PAYMENT_COLLECTION).doc(docId).set(payload, { merge: true }),
        window.db.collection(ADD_PAYMENT_LEGACY_COLLECTION).doc(docId).set(payload, { merge: true })
    ];

    await Promise.all(writes);
}

/**
 * Shows the main modal for adding a new payment.
 */
window.showAddPaymentModal = function () {
    const formHtml = `
        <form id="addPaymentForm" autocomplete="off">
            <div class="modal-form-section">
                <div class="modal-form-group">
                    <label>Tenant</label>
                    <div class="tenant-selection-container" style="display: flex; align-items: center; gap: 10px;">
                        <input type="text" id="selectedTenantName" class="form-control" placeholder="No tenant selected" readonly style="flex-grow: 1; background-color: #e9ecef;">
                        <button type="button" id="selectTenantBtn" class="btn btn-primary">Select</button>
                    </div>
                </div>

                <div class="modal-form-row">
                    <div class="modal-form-group">
                        <label>Monthly Rent</label>
                        <div class="input-with-prefix">
                            <input type="text" id="monthlyRent" name="monthlyRent" readonly placeholder="₱0.00" style="background-color: #e9ecef;">
                        </div>
                    </div>
                    <div class="modal-form-group">
                        <label>Payment Type</label>
                        <select name="paymentType" id="paymentType" required>
                            <option value="">Select Type</option>
                            <option value="Monthly Rent">Monthly Rent</option>
                            <option value="Deposit">Deposit</option>
                            <option value="Utilities">Utilities</option>
                            <option value="Damages">Damages</option>
                            <option value="Other">Other</option>
                        </select>
                    </div>
                </div>

                <div class="modal-form-row">
                    <div class="modal-form-group">
                        <label>Amount Paid</label>
                        <div class="input-with-prefix">
                            <input type="number" name="amountPaid" id="amountPaid" step="0.01" placeholder="₱0.00" required>
                        </div>
                    </div>
                    <div class="modal-form-group">
                        <label>Due Date</label>
                        <input type="date" name="dueDate" id="dueDate" required>
                    </div>
                </div>

                <div class="modal-form-row">
                    <div class="modal-form-group">
                        <label>Payment Status</label>
                        <select name="paymentStatus" id="paymentStatus" required>
                            <option value="">Select Status</option>
                            <option value="Paid">Paid</option>
                            <option value="Pending">Pending</option>
                            <option value="Overdue">Overdue</option>
                        </select>
                    </div>
                </div>

                <div class="modal-form-group">
                    <label>Payment Method:</label>
                    <div id="paymentMethodToggle" style="display: flex; gap: 10px; margin-top: 5px;">
                        <button type="button" class="method-btn" data-method="Cash"
                            style="flex-grow: 1; padding: 10px 15px; border: 1px solid #ccc; border-radius: 8px; background-color: #f0f0f0; color: #333; cursor: pointer; transition: all 0.2s ease;">
                            Cash
                        </button>
                        <button type="button" class="method-btn" data-method="GCash"
                            style="flex-grow: 1; padding: 10px 15px; border: 1px solid #ccc; border-radius: 8px; background-color: #f0f0f0; color: #333; cursor: pointer; transition: all 0.2s ease;">
                            GCash
                        </button>
                    </div>
                    <input type="hidden" name="paymentMethod" id="paymentMethod" value="Cash">
                </div>

                <div class="modal-form-group">
                    <label>Notes (Optional)</label>
                    <textarea name="notes" rows="3" placeholder="e.g., Early payment for next month"></textarea>
                </div>
            </div>
        </form>
    `;

    const addPaymentModal = new Modal({
        title: 'Add New Payment',
        content: formHtml,
        width: 'medium',
        confirmText: 'Save Payment',
        cancelText: 'Cancel',
        onConfirm: () => {
            const form = document.getElementById('addPaymentForm');
            if (form) form.requestSubmit();
        }
    });

    addPaymentModal.open();

    const overlay = addPaymentModal.overlay;

    // Clear any previous error highlights when modal opens
    const highlightedElements = overlay.querySelectorAll('.error-highlight');
    highlightedElements.forEach(el => el.classList.remove('error-highlight'));

    // Set default due date to today
    overlay.querySelector('#dueDate').value = new Date().toISOString().split('T')[0];

    // Payment Method Toggle Logic
    const methodBtns = overlay.querySelectorAll('#paymentMethodToggle .method-btn');
    const methodInput = overlay.querySelector('#paymentMethod');

    // Function to apply/remove active styles
    const updateButtonStyles = () => {
        methodBtns.forEach(btn => {
            if (btn.dataset.method === methodInput.value) {
                btn.style.backgroundColor = '#007bff'; // Blue for active
                btn.style.color = '#ffffff'; // White text
                btn.style.borderColor = '#007bff';
            } else {
                btn.style.backgroundColor = '#f0f0f0'; // Default light gray
                btn.style.color = '#333'; // Default dark text
                btn.style.borderColor = '#ccc';
            }
        });
    };

    // Set initial active state style
    updateButtonStyles();

    methodBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            methodInput.value = btn.dataset.method;
            updateButtonStyles(); // Update styles after click
        });
    });

    overlay.querySelector('#selectTenantBtn').addEventListener('click', () => {
        showSelectTenantForPaymentModal();
    });

    overlay.querySelector('#addPaymentForm').addEventListener('submit', async (e) => {
        e.preventDefault();

        const formData = new FormData(e.target); // Moved formData creation up

        const tenantSelectionContainer = overlay.querySelector('.tenant-selection-container');
        if (!selectedTenantForPayment) {
            if (window.showNotification) window.showNotification("Please select a tenant.", "error");
            else alert("Please select a tenant.");
            if (tenantSelectionContainer) {
                tenantSelectionContainer.classList.add('error-highlight');
            }
            return;
        } else {
            if (tenantSelectionContainer) {
                tenantSelectionContainer.classList.remove('error-highlight');
            }
        }

        // Validate other required fields
        const paymentType = formData.get('paymentType');
        const amountPaid = formData.get('amountPaid');
        const dueDate = formData.get('dueDate');
        const paymentStatus = formData.get('paymentStatus');

        // References to form elements for highlighting
        const paymentTypeSelect = overlay.querySelector('#paymentType');
        const amountPaidInput = overlay.querySelector('#amountPaid');
        const dueDateInput = overlay.querySelector('#dueDate');
        const paymentStatusSelect = overlay.querySelector('#paymentStatus');

        // Reset highlights from previous attempts
        [paymentTypeSelect, amountPaidInput, dueDateInput, paymentStatusSelect].forEach(el => {
            if (el) el.classList.remove('error-highlight');
        });

        if (!paymentType || paymentType === "") {
            if (window.showNotification) window.showNotification("Please select a payment type.", "error");
            else alert("Please select a payment type.");
            if (paymentTypeSelect) paymentTypeSelect.classList.add('error-highlight');
            return;
        }

        if (!amountPaid || parseFloat(amountPaid) <= 0) {
            if (window.showNotification) window.showNotification("Please enter a valid amount paid.", "error");
            else alert("Please enter a valid amount paid.");
            if (amountPaidInput) amountPaidInput.classList.add('error-highlight');
            return;
        }

        if (!dueDate) {
            if (window.showNotification) window.showNotification("Please select a due date.", "error");
            else alert("Please select a due date.");
            if (dueDateInput) dueDateInput.classList.add('error-highlight');
            return;
        }

        if (!paymentStatus || paymentStatus === "") {
            if (window.showNotification) window.showNotification("Please select a payment status.", "error");
            else alert("Please select a payment status.");
            if (paymentStatusSelect) paymentStatusSelect.classList.add('error-highlight');
            return;
        }

        const newPayment = {
            id: Date.now(),
            tenantId: selectedTenantForPayment.id,
            tenant: [selectedTenantForPayment.firstName, selectedTenantForPayment.lastName].filter(Boolean).join(' ') || selectedTenantForPayment.fullName || 'N/A',
            room: selectedTenantForPayment.room,
            type: paymentType,
            method: formData.get('paymentMethod'),
            amount: parseFloat(amountPaid),
            paidOn: dueDate,
            dueDate: dueDate,
            status: paymentStatus,
            notes: formData.get('notes'),
            createdAt: new Date().toISOString()
        };

        // Sync to Firestore first so backend is source of truth.
        try {
            await syncPaymentToFirestore({
                ...newPayment,
                tenantEmail: selectedTenantForPayment.email || ''
            });
        } catch (error) {
            console.error('Failed to save payment to Firestore:', error);
            if (window.showNotification) {
                window.showNotification('Failed to save payment to Firestore. Please check admin login and Firestore rules.', 'error');
            } else {
                alert('Failed to save payment to Firestore. Please check admin login and Firestore rules.');
            }
            return;
        }

        const payments = JSON.parse(localStorage.getItem('quarto_payments')) || [];
        payments.unshift(newPayment);
        localStorage.setItem('quarto_payments', JSON.stringify(payments));

        addPaymentModal.close();

        if (window.showNotification) {
            window.showNotification(`Payment recorded for ${[selectedTenantForPayment.firstName, selectedTenantForPayment.lastName].filter(Boolean).join(' ') || selectedTenantForPayment.fullName}!`, 'success');
        }

        if (typeof window.renderPaymentsTable === 'function') {
            window.renderPaymentsTable();
        }
    });
};

/**
 * Shows a modal to search for and select a tenant.
 */
window.showSelectTenantForPaymentModal = function () {
    const tenants = JSON.parse(localStorage.getItem('quarto_tenants')) || [];

    const modalContent = `
        <div class="select-tenant-modal-content">
            <div class="modal-form-group">
                <input type="text" id="tenantSearchInput" placeholder="Search by name..." style="width: 100%; padding: 8px; border: 1px solid #ccc; border-radius: 4px;">
            </div>
            <div id="tenantListContainer" style="max-height: 300px; overflow-y: auto; margin-top: 10px; border: 1px solid #ddd; border-radius: 4px;">
                <!-- Tenant items will be injected here -->
            </div>
        </div>
    `;

    const selectTenantModal = new Modal({
        title: 'Select a Tenant',
        content: modalContent,
        width: 'small',
        showConfirmButton: false,
        cancelText: 'Close',
    });

    selectTenantModal.open();

    const overlay = selectTenantModal.overlay;
    const searchInput = overlay.querySelector('#tenantSearchInput');
    const listContainer = overlay.querySelector('#tenantListContainer');

    const renderTenantList = (filterText = '') => {
        listContainer.innerHTML = '';
        const filteredTenants = tenants.filter(tenant => {
            const displayName = [tenant.firstName, tenant.lastName].filter(Boolean).join(' ') || tenant.fullName || '';
            return displayName.toLowerCase().includes(filterText.toLowerCase());
        });

        if (filteredTenants.length === 0) {
            listContainer.innerHTML = '<div style="padding: 15px; text-align: center; color: #777;">No tenants found.</div>';
            return;
        }

        filteredTenants.forEach(tenant => {
            const tenantItem = document.createElement('div');
            tenantItem.style.cssText = 'padding: 12px 15px; border-bottom: 1px solid #eee; cursor: pointer; display: flex; justify-content: space-between; align-items: center;';
            tenantItem.innerHTML = `
                <div>
                    <div style="font-weight: bold; color: #333;">${[tenant.firstName, tenant.lastName].filter(Boolean).join(' ') || tenant.fullName || 'N/A'}</div>
                    <div style="font-size: 0.9em; color: #666;">Room: ${tenant.room || 'N/A'}</div>
                </div>
                <div style="font-size: 0.9em; color: #333;">₱${parseFloat(tenant.rent || 0).toFixed(2)}</div>
            `;

            tenantItem.addEventListener('mouseenter', () => tenantItem.style.backgroundColor = '#f9f9f9');
            tenantItem.addEventListener('mouseleave', () => tenantItem.style.backgroundColor = 'transparent');

            tenantItem.addEventListener('click', () => {
                selectedTenantForPayment = tenant;

                const tenantNameInput = document.getElementById('selectedTenantName');
                if (tenantNameInput) {
                    tenantNameInput.value = [tenant.firstName, tenant.lastName].filter(Boolean).join(' ') || tenant.fullName || '';
                    // Remove highlight from tenant selection container in main modal
                    const mainModal = document.querySelector('.modal-content'); // Assuming .modal-content is the main modal's container
                    if (mainModal) {
                        const mainModalTenantSelectionContainer = mainModal.querySelector('.tenant-selection-container');
                        if (mainModalTenantSelectionContainer) {
                            mainModalTenantSelectionContainer.classList.remove('error-highlight');
                        }
                    }
                }

                const amountInput = document.getElementById('amountPaid');
                if (amountInput && tenant.rent) {
                    amountInput.value = parseFloat(tenant.rent).toFixed(2);
                }

                // Populate Monthly Rent field
                const monthlyRentInput = document.getElementById('monthlyRent');
                if (monthlyRentInput && tenant.rent) {
                    monthlyRentInput.value = parseFloat(tenant.rent).toFixed(2);
                }

                selectTenantModal.close();
            });
            listContainer.appendChild(tenantItem);
        });
    };

    searchInput.addEventListener('input', (e) => {
        renderTenantList(e.target.value);
    });

    renderTenantList();
};
