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
                    <label>Full Name (Surname, First Name, MI)</label>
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
                        <label>Lease End</label>
                        <input type="date" name="leaseEnd" id="leaseEndDate" required>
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
        phoneInput.addEventListener('keydown', function(e) {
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
        phoneInput.addEventListener('input', function(e) {
            this.value = this.value.replace(/[^0-9]/g, ''); // Allow only digits
        });
    }

    function calculateDuration() {
        const checkin = new Date(checkinInput.value);
        const leaseEnd = new Date(leaseEndInput.value);

        if (checkinInput.value && leaseEndInput.value && leaseEnd > checkin) {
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

        window.showGlobalConfirmation(
            'Confirmation',
            'You are about to add this tenant',
            () => {
                const formData = new FormData(this);
                const newTenant = {
                    id: Date.now(),
                    fullName: formData.get('fullName'),
                    email: formData.get('email'),
                    phone: formData.get('phone'),
                    room: formData.get('room'),
                    checkin: formData.get('checkin'),
                    leaseEnd: formData.get('leaseEnd'),
                    duration: formData.get('duration'),
                    status: formData.get('status'),
                    rent: formData.get('rent')
                };

                window.tenants.push(newTenant);
                localStorage.setItem('quarto_tenants', JSON.stringify(window.tenants));

                window.renderTenantsTable();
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