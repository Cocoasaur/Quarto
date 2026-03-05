/**
 * add-tenants.js
 * Logic for adding new tenants and handling the add tenant form
 * Refactored to use shared Modal component.
 */

document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('addNewTenantBtn')?.addEventListener('click', showAddTenantModal);
});


// SHOW ADD TENANT MODAL
window.showAddTenantModal = function () {
    const formHtml = `
        <form id="addTenantForm" autocomplete="off">
            <div class="modal-form-section">
                <div class="modal-form-group">
                    <label>Full Name (First Name, MI, Surname)</label>
                    <input type="text" name="fullName" placeholder="Full Name" required>
                </div>
                <div class="modal-form-group">
                    <label>Email Address</label>
                    <input type="email" name="email" placeholder="Email Address">
                </div>
                <div class="modal-form-row">
                    <div class="modal-form-group">
                        <label>Phone Number</label>
                        <input type="tel" name="phone" placeholder="Phone Number" required maxlength="11" pattern="[0-9]{11}" title="Phone number must be 11 digits">
                    </div>
                    <div class="modal-form-group">
                        <label>Room Number</label>
                        <div class="room-autocomplete-wrapper">
                            <input type="text" name="room" id="roomInput" placeholder="Select or Type Room..." autocomplete="off" required>
                            <div class="room-autocomplete-list" id="roomAutocompleteList"></div>
                        </div>
                    </div>
                </div>
                <div class="modal-form-row">
                    <div class="modal-form-group">
                        <label>Check-in Date</label>
                        <input type="date" name="checkin" id="checkinDate" required>
                    </div>
                    <div class="modal-form-group">
                        <label>Lease End <span style="color:#64748b;font-size:12px;">(Optional)</span></label>
                        <input type="date" name="leaseEnd" id="leaseEndDate">
                    </div>
                    <div class="modal-form-group">
                        <label>Lease Duration</label>
                        <input type="text" name="duration" id="leaseDuration" placeholder="[(Days)]" readonly>
                    </div>
                </div>
                <div class="modal-form-group">
                    <label>Status</label>
                    <select name="status" required>
                        <option value="">Select Status</option>
                        <option value="Active">Active</option>
                        <option value="Pending">Pending</option>
                        <option value="Overdue">Overdue</option>
                    </select>
                </div>
                <div class="modal-form-group">
                    <label>Monthly Rent (auto decimal)</label>
                    <input type="text" name="rent" id="monthlyRent" placeholder="₱ Monthly Rent" required>
                </div>
            </div>
        </form>
    `;

    const modal = new Modal({
        title: 'Add New Tenant',
        content: formHtml,
        width: 'medium',
        confirmText: 'Add Tenant',
        cancelText: 'Cancel',
        showCloseButton: false,
        onConfirm: () => {
            const form = document.getElementById('addTenantForm');
            if (form) form.requestSubmit();
        }
    });

    modal.open();

    // --- Automated Logic ---
    const modalOverlay = modal.overlay;

    // --- Autocomplete Logic ---
    const roomsFromStorage = JSON.parse(localStorage.getItem('quarto_rooms')) || [];
    const roomInput = modalOverlay.querySelector('#roomInput');
    const roomList = modalOverlay.querySelector('#roomAutocompleteList');

    if (roomInput && roomList) {

        const renderList = (filterText = '') => {
            roomList.innerHTML = '';
            const filtered = roomsFromStorage.filter(r =>
                r.number.toLowerCase().includes(filterText.toLowerCase())
            );

            if (filtered.length === 0) {
                const noResult = document.createElement('div');
                noResult.className = 'room-option';
                noResult.style.color = '#9ca3af';
                noResult.style.cursor = 'default';
                noResult.textContent = 'No matching rooms';
                roomList.appendChild(noResult);
            } else {
                filtered.forEach(room => {
                    const option = document.createElement('div');
                    option.className = 'room-option';
                    option.innerHTML = `<span>Room ${room.number}</span> <span class="room-status">(${room.status})</span>`;

                    option.addEventListener('click', () => {
                        roomInput.value = room.number; // Set only number
                        roomList.classList.remove('visible');
                    });

                    roomList.appendChild(option);
                });
            }
        };

        // Event Listeners
        roomInput.addEventListener('focus', () => {
            renderList(roomInput.value);
            roomList.classList.add('visible');
        });

        roomInput.addEventListener('input', (e) => {
            renderList(e.target.value);
            roomList.classList.add('visible');
        });

        // Click outside to close
        document.addEventListener('click', function closeList(e) {
            if (!roomInput.contains(e.target) && !roomList.contains(e.target)) {
                roomList.classList.remove('visible');
            }
        });

        // Initial clean check if modal closed? 
        // We rely on modal recreation for cleanup, but document listener might persist if not careful.
        // Ideally we should remove the document listener on modal close, but Modal class handles DOM removal.
        // Just ensures we don't leak too much memory if many modals opened.
        // A better way is sticking the listener on the modal overlay if possible, or using {once} and re-adding.
        // For simplicity in this structure:
        modalOverlay.addEventListener('click', (e) => {
            if (!roomInput.contains(e.target) && !roomList.contains(e.target)) {
                roomList.classList.remove('visible');
            }
        });
    }

    const checkinInput = modalOverlay.querySelector('#checkinDate');
    const leaseEndInput = modalOverlay.querySelector('#leaseEndDate');
    const durationInput = modalOverlay.querySelector('#leaseDuration');
    const rentInput = modalOverlay.querySelector('#monthlyRent');
    const phoneInput = modalOverlay.querySelector('input[name="phone"]'); // Get phone input

    // Phone number input filtering
    if (phoneInput) {
        phoneInput.addEventListener('keydown', function (e) {
            // Allow: backspace, delete, tab, escape, enter, arrow keys, home, end
            if (['Backspace', 'Delete', 'Tab', 'Escape', 'Enter', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key) ||
                // Allow Ctrl+A, Ctrl+C, Ctrl+X, Ctrl+Z
                (e.ctrlKey === true && ['a', 'c', 'x', 'z'].includes(e.key)) ||
                // Allow Command+A, Command+C, Command+X, Command+Z (for Mac)
                (e.metaKey === true && ['a', 'c', 'x', 'z'].includes(e.key))) {
                return; // let it happen, don't do anything
            }
            // Ensure that it is a number and stop the keypress
            if (!/^\d$/.test(e.key)) {
                e.preventDefault();
            }
        });
        phoneInput.addEventListener('input', function (e) {
            this.value = this.value.replace(/[^0-9]/g, ''); // Allow only digits
        });
    }

    function calculateDuration() {
        if (!checkinInput.value || !leaseEndInput.value) {
            durationInput.value = '';
            return;
        }

        const checkin = new Date(checkinInput.value);
        const leaseEnd = new Date(leaseEndInput.value);

        if (leaseEnd > checkin) {
            const diffTime = Math.abs(leaseEnd - checkin);
            const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
            durationInput.value = `${diffDays} Days`;
        } else {
            durationInput.value = '';
        }
    }

    checkinInput.addEventListener('change', calculateDuration);
    leaseEndInput.addEventListener('change', calculateDuration);

    rentInput.addEventListener('blur', function () {
        let value = this.value.replace(/[^0-9.]/g, '');
        if (value) {
            this.value = parseFloat(value).toFixed(2);
        }
    });
    rentInput.addEventListener('focus', function () {
        this.value = this.value.replace(/[^0-9.]/g, '');
    });

    // --- Form Submission ---
    const form = modalOverlay.querySelector('#addTenantForm');
    form.addEventListener('submit', function (e) {
        e.preventDefault();

        // Validate phone number
        if (phoneInput && phoneInput.value.length !== 11) {
            if (window.showNotification) window.showNotification("Phone number must be exactly 11 digits.", "error");
            else alert("Phone number must be exactly 11 digits.");
            phoneInput.classList.add('error-highlight'); // Assuming an error-highlight class exists
            return;
        } else {
            phoneInput.classList.remove('error-highlight');
        }

        // Lease end is optional, but if provided it must be after check-in.
        if (leaseEndInput.value && checkinInput.value) {
            const checkinDate = new Date(checkinInput.value);
            const leaseEndDate = new Date(leaseEndInput.value);
            if (leaseEndDate <= checkinDate) {
                if (window.showNotification) window.showNotification("Lease end must be after check-in date.", "error");
                else alert("Lease end must be after check-in date.");
                leaseEndInput.classList.add('error-highlight');
                return;
            } else {
                leaseEndInput.classList.remove('error-highlight');
            }
        } else {
            leaseEndInput.classList.remove('error-highlight');
        }

        window.showGlobalConfirmation(
            'Confirmation',
            'You are about to add this tenant',
            () => {
                const formData = new FormData(this);
                const tenantStatus = formData.get('status');
                const newTenant = {
                    id: Date.now(),
                    fullName: formData.get('fullName'),
                    email: formData.get('email'),
                    phone: formData.get('phone'),
                    room: formData.get('room'),
                    checkin: formData.get('checkin'),
                    leaseEnd: formData.get('leaseEnd'),
                    duration: formData.get('duration'),
                    status: tenantStatus,
                    rent: formData.get('rent')
                };

                window.tenants.push(newTenant);
                localStorage.setItem('quarto_tenants', JSON.stringify(window.tenants));

                // Create an initial downpayment entry for the new tenant.
                // Always starts as Pending — admin marks it paid via the ✅ button,
                // which then auto-generates the first Monthly Rent entry.
                // Map tenant status to payment status
                const isPaidStatus = tenantStatus === 'Active';
                const todayStr = new Date().toISOString().split('T')[0];
                const paymentStatusStr = isPaidStatus ? 'Paid' : tenantStatus;

                const initialPayment = {
                    id: newTenant.id + 1,
                    tenantId: newTenant.id,
                    tenant: newTenant.fullName,
                    tenantEmail: newTenant.email || '',
                    room: newTenant.room,
                    type: 'Downpayment',
                    method: 'N/A',
                    amount: parseFloat(newTenant.rent || 0),
                    dueDate: newTenant.checkin || todayStr,
                    paidOn: isPaidStatus ? todayStr : '',
                    status: paymentStatusStr,
                    notes: 'Auto-created on tenant registration.'
                };

                const payments = JSON.parse(localStorage.getItem('quarto_payments')) || [];
                payments.unshift(initialPayment);

                // If marked Active (Paid) immediately, generate the next month's rent as Pending
                let nextPayment = null;
                if (isPaidStatus) {
                    const checkinDateObj = new Date((newTenant.checkin || todayStr) + 'T00:00:00');
                    // Add 1 month logic (like in payment-actions.js)
                    const day = checkinDateObj.getDate();
                    checkinDateObj.setMonth(checkinDateObj.getMonth() + 1);
                    if (checkinDateObj.getDate() < day) checkinDateObj.setDate(0);

                    nextPayment = {
                        id: newTenant.id + 2,
                        tenantId: newTenant.id,
                        tenant: newTenant.fullName,
                        tenantEmail: newTenant.email || '',
                        room: newTenant.room,
                        type: 'Monthly Rent',
                        method: 'N/A',
                        amount: parseFloat(newTenant.rent || 0),
                        dueDate: checkinDateObj.toISOString().split('T')[0],
                        paidOn: '',
                        status: 'Pending',
                        notes: 'Auto-generated monthly rent.'
                    };
                    payments.unshift(nextPayment);
                }
                localStorage.setItem('quarto_payments', JSON.stringify(payments));

                // Sync to Firestore for tenant dashboard access
                if (window.db) {
                    window.db.collection('managed_tenants').doc(String(newTenant.id)).set(newTenant)
                        .catch(err => console.error('Firestore sync error (add tenant):', err));

                    window.db.collection('managed_payments').doc(String(initialPayment.id)).set(initialPayment)
                        .catch(err => console.error('Firestore sync error (initial payment):', err));

                    if (nextPayment) {
                        window.db.collection('managed_payments').doc(String(nextPayment.id)).set(nextPayment)
                            .catch(err => console.error('Firestore sync error (next payment):', err));
                    }
                }

                if (typeof window.reloadTenantsTable === 'function') {
                    window.reloadTenantsTable();
                } else {
                    window.renderTenantsTable();
                }
                modal.close();
                if (window.showNotification) window.showNotification("Tenant added successfully!", "success");
            }
        );
    });
};

// ACTION HANDLERS
function editTenant(row) {
    const tenantId = row.getAttribute('data-id');
    const tenantData = window.tenants.find(t => t.id == tenantId);
    if (tenantData && window.openEditTenantModal) {
        window.openEditTenantModal(tenantData);
    }
}

// GLOBAL NOTIFICATION HELPER
window.showNotification = function (message, type = 'success') {
    const notification = document.createElement('div');
    notification.style.cssText = `
        position: fixed;
        top: 20px;
        right: 20px;
        padding: 15px 25px;
        background: ${type === 'success' ? '#10b981' : '#dc2626'};
        color: white;
        border-radius: 8px;
        z-index: 10001;
        box-shadow: 0 4px 12px rgba(0,0,0,0.15);
        animation: fadeIn 0.3s ease;
    `;
    notification.textContent = message;
    document.body.appendChild(notification);
    setTimeout(() => notification.remove(), 3000);
};
