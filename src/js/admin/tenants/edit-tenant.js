/**
 * edit-tenants.js
 * Logic for editing tenants.
 * Refactored to use shared Modal component.
 */

window.openEditTenantModal = function (tenantData) {
    const formHtml = `
        <form id="editTenantForm" autocomplete="off">
            <div class="modal-form-section">
                <div class="modal-form-group">
                    <label>Full Name (Surname, First Name, MI)</label>
                    <input type="text" name="fullName" value="${tenantData.fullName}" required>
                </div>
                
                <div class="modal-form-group">
                    <label>Email Address</label>
                    <input type="email" name="email" value="${tenantData.email || ''}">
                </div>

                <div class="modal-form-row">
                    <div class="modal-form-group">
                        <label>Phone Number</label>
                        <input type="tel" name="phone" value="${tenantData.phone || ''}" required maxlength="11" pattern="[0-9]{11}" title="Phone number must be 11 digits">
                    </div>
                    <div class="modal-form-group">
                        <label>Room Number</label>
                        <div class="room-autocomplete-wrapper">
                            <input type="text" name="room" id="editRoomInput" value="${tenantData.room || ''}" placeholder="Select or Type Room..." autocomplete="off" required>
                            <div class="room-autocomplete-list" id="editRoomAutocompleteList"></div>
                        </div>
                    </div>
                </div>

                <div class="modal-form-row">
                    <div class="modal-form-group">
                        <label>Check-in Date</label>
                        <input type="date" name="checkin" id="editCheckinDate" value="${tenantData.checkin}" required>
                    </div>
                    <div class="modal-form-group">
                        <label>Lease End <span style="color:#64748b;font-size:12px;">(Optional)</span></label>
                        <input type="date" name="leaseEnd" id="editLeaseEndDate" value="${tenantData.leaseEnd}">
                    </div>
                    <div class="modal-form-group">
                        <label>Lease Duration</label>
                        <input type="text" name="duration" id="editLeaseDuration" value="${tenantData.duration || ''}" readonly>
                    </div>
                </div>

                <div class="modal-form-group">
                    <label>Status</label>
                    <select name="status" required>
                        <option value="Active" ${tenantData.status === 'Active' ? 'selected' : ''}>Active</option>
                        <option value="Pending" ${tenantData.status === 'Pending' ? 'selected' : ''}>Pending</option>
                        <option value="Overdue" ${tenantData.status === 'Overdue' ? 'selected' : ''}>Overdue</option>
                    </select>
                </div>

                <div class="modal-form-group">
                    <label>Monthly Rent (auto decimal)</label>
                    <input type="text" name="rent" id="editMonthlyRent" value="${tenantData.rent}" required>
                </div>
            </div>
        </form>
    `;

    const modal = new Modal({
        title: 'Edit Tenant',
        content: formHtml,
        width: 'medium',
        confirmText: 'Save Changes',
        cancelText: 'Cancel',
        onConfirm: () => {
            const form = document.getElementById('editTenantForm');
            if (form) form.requestSubmit();
        }
    });

    modal.open();

    // --- Automated Logic ---
    const modalOverlay = modal.overlay;
    const checkinInput = modalOverlay.querySelector('#editCheckinDate');
    const leaseEndInput = modalOverlay.querySelector('#editLeaseEndDate');
    const durationInput = modalOverlay.querySelector('#editLeaseDuration');
    const rentInput = modalOverlay.querySelector('#editMonthlyRent');
    const phoneInput = modalOverlay.querySelector('input[name="phone"]'); // Get phone input
    const roomInput = modalOverlay.querySelector('#editRoomInput');
    const roomList = modalOverlay.querySelector('#editRoomAutocompleteList');

    // Dynamic room list from created rooms (rooms module/localStorage)
    const roomsFromStorage = window.rooms || JSON.parse(localStorage.getItem('quarto_rooms')) || [];
    if (roomInput && roomList) {
        const renderRoomList = (filterText = '') => {
            roomList.innerHTML = '';
            const filtered = roomsFromStorage.filter(r =>
                String(r.number || '').toLowerCase().includes(String(filterText).toLowerCase())
            );

            if (filtered.length === 0) {
                const noResult = document.createElement('div');
                noResult.className = 'room-option';
                noResult.style.color = '#9ca3af';
                noResult.style.cursor = 'default';
                noResult.textContent = 'No matching rooms';
                roomList.appendChild(noResult);
                return;
            }

            filtered.forEach(room => {
                const option = document.createElement('div');
                option.className = 'room-option';
                option.innerHTML = `<span>Room ${room.number}</span> <span class="room-status">(${room.status || 'Unknown'})</span>`;
                option.addEventListener('click', () => {
                    roomInput.value = room.number; // Persist only room number
                    roomList.classList.remove('visible');
                });
                roomList.appendChild(option);
            });
        };

        roomInput.addEventListener('focus', () => {
            renderRoomList(roomInput.value);
            roomList.classList.add('visible');
        });

        roomInput.addEventListener('input', (e) => {
            renderRoomList(e.target.value);
            roomList.classList.add('visible');
        });

        modalOverlay.addEventListener('click', (e) => {
            if (!roomInput.contains(e.target) && !roomList.contains(e.target)) {
                roomList.classList.remove('visible');
            }
        });
    }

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
            if (!/^[0-9]$/.test(e.key)) {
                e.preventDefault();
            }
        });
        phoneInput.addEventListener('input', function (e) {
            this.value = this.value.replace(/[^0-9]/g, ''); // Allow only digits
        });
    }

    function calculateDuration() {
        const checkin = new Date(checkinInput.value);
        const leaseEnd = new Date(leaseEndInput.value);
        if (checkinInput.value && leaseEndInput.value && leaseEnd > checkin) {
            const diffDays = Math.ceil(Math.abs(leaseEnd - checkin) / (1000 * 60 * 60 * 24));
            durationInput.value = `${diffDays} Days`;
        } else {
            durationInput.value = '';
        }
    }

    checkinInput.addEventListener('change', calculateDuration);
    leaseEndInput.addEventListener('change', calculateDuration);

    rentInput.addEventListener('blur', function () {
        let val = this.value.replace(/[^0-9.]/g, '');
        if (val) this.value = parseFloat(val).toFixed(2);
    });

    // --- Handle Form Submit ---
    const form = modalOverlay.querySelector('#editTenantForm');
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

        const performSave = () => {
            const formData = new FormData(this);
            const updatedTenant = {
                id: tenantData.id,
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
            saveTenantChanges(updatedTenant);
            modal.close();
        };

        window.showGlobalConfirmation('Confirm Update', `Save changes for ${tenantData.fullName}?`, performSave);
    });
};

function saveTenantChanges(updatedTenant) {
    let tenants = JSON.parse(localStorage.getItem('quarto_tenants')) || [];
    const index = tenants.findIndex(t => t.id == updatedTenant.id);

    if (index !== -1) {
        tenants[index] = updatedTenant;
        localStorage.setItem('quarto_tenants', JSON.stringify(tenants));

        // Sync to Firestore for tenant dashboard access
        if (window.db) {
            window.db.collection('managed_tenants').doc(String(updatedTenant.id)).set(updatedTenant)
                .catch(err => console.error('Firestore sync error (edit tenant):', err));
        }

        syncTenantStatusToPayments(updatedTenant);

        // Refresh Table
        if (typeof window.reloadTenantsTable === 'function') {
            window.reloadTenantsTable();
        } else if (typeof window.renderTenantsTable === 'function') {
            window.tenants = tenants;
            window.renderTenantsTable();
        }

        // Notification
        if (typeof window.showNotification === 'function') {
            window.showNotification("Tenant updated successfully!", "success");
        }
    }
}

function syncTenantStatusToPayments(updatedTenant) {
    const normalizedEmail = String(updatedTenant.email || '').trim().toLowerCase();
    const normalizedName = String(updatedTenant.fullName || '').trim().toLowerCase();
    const normalizedRoom = String(updatedTenant.room || '').trim().toLowerCase();

    // LocalStorage sync
    const payments = JSON.parse(localStorage.getItem('quarto_payments')) || [];
    let touchedLocal = false;

    const updatedPayments = payments.map(payment => {
        const byTenantId = String(payment.tenantId ?? '') === String(updatedTenant.id);
        const byEmail = normalizedEmail && String(payment.tenantEmail || '').trim().toLowerCase() === normalizedEmail;
        const byNameRoom = normalizedName && normalizedRoom &&
            String(payment.tenant || '').trim().toLowerCase() === normalizedName &&
            String(payment.room || '').trim().toLowerCase() === normalizedRoom;

        const isMatchingTenantPayment = byTenantId || byEmail || byNameRoom;
        const isDownpayment = String(payment.type || '').trim().toLowerCase() === 'downpayment';
        const isAutoSeeded = String(payment.notes || '').toLowerCase().includes('auto-created on tenant registration');

        if (isMatchingTenantPayment && (isDownpayment || isAutoSeeded)) {
            touchedLocal = true;
            const newPaymentStatus = updatedTenant.status === 'Active' ? 'Paid' : updatedTenant.status;

            return {
                ...payment,
                status: newPaymentStatus,
                paidOn: updatedTenant.status === 'Active' ? (payment.paidOn || updatedTenant.checkin || new Date().toISOString().split('T')[0]) : ''
            };
        }

        return payment;
    });

    if (touchedLocal) {
        localStorage.setItem('quarto_payments', JSON.stringify(updatedPayments));
    }

    // Firestore sync
    if (!window.db) return;
    window.db.collection('managed_payments').get()
        .then(snapshot => {
            const updateTasks = [];
            snapshot.docs.forEach(doc => {
                const payment = doc.data() || {};
                const byTenantId = String(payment.tenantId ?? '') === String(updatedTenant.id);
                const byEmail = normalizedEmail && String(payment.tenantEmail || '').trim().toLowerCase() === normalizedEmail;
                const byNameRoom = normalizedName && normalizedRoom &&
                    String(payment.tenant || '').trim().toLowerCase() === normalizedName &&
                    String(payment.room || '').trim().toLowerCase() === normalizedRoom;
                const isMatchingTenantPayment = byTenantId || byEmail || byNameRoom;
                const isDownpayment = String(payment.type || '').trim().toLowerCase() === 'downpayment';
                const isAutoSeeded = String(payment.notes || '').toLowerCase().includes('auto-created on tenant registration');

                if (isMatchingTenantPayment && (isDownpayment || isAutoSeeded)) {
                    const newPaymentStatus = updatedTenant.status === 'Active' ? 'Paid' : updatedTenant.status;
                    updateTasks.push(
                        doc.ref.set({
                            ...payment,
                            status: newPaymentStatus,
                            paidOn: updatedTenant.status === 'Active' ? (payment.paidOn || updatedTenant.checkin || new Date().toISOString().split('T')[0]) : ''
                        })
                    );
                }
            });
            return Promise.all(updateTasks);
        })
        .catch(err => console.error('Firestore sync error (status->payments):', err));
}
