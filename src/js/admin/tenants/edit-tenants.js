/**
 * edit-tenant.js
 * Handles the editing of tenant information with a confirmation step.
 */

window.openEditTenantModal = function (tenantData) {
    // 1. Lock background
    document.body.style.overflow = 'hidden';

    const modalOverlay = document.createElement('div');
    modalOverlay.className = 'view-modal-overlay';
    modalOverlay.id = 'editTenantModal';

    modalOverlay.innerHTML = `
        <div class="view-modal-container">
            <div class="view-modal-header">
                <h2>Edit Tenant Information</h2>
                <button class="view-close-btn" id="closeEditModal">&times;</button>
            </div>
            
            <form id="editTenantForm" class="view-modal-body">
                <div class="view-modal-col">
                    <div class="info-card personal-bg">
                        <h3>Personal Information</h3>
                        <div class="edit-row">
                            <label>Full Name</label>
                            <input type="text" name="fullName" value="${tenantData.fullName}" required>
                        </div>
                        <div class="edit-row">
                            <label>Email Address</label>
                            <input type="email" name="email" value="${tenantData.email || ''}">
                        </div>
                        <div class="edit-row">
                            <label>Phone Number</label>
                            <input type="text" name="phone" value="${tenantData.phone || ''}">
                        </div>
                    </div>
                </div>

                <div class="view-modal-col">
                    <div class="info-card rental-bg">
                        <h3>Rental Details</h3>
                        <div class="edit-row">
                            <label>Room Number</label>
                            <input type="text" name="room" value="${tenantData.room || ''}">
                        </div>
                        <div class="edit-row">
                            <label>Monthly Rent (₱)</label>
                            <input type="number" name="rent" value="${tenantData.rent}" step="0.01" required>
                        </div>
                        <div class="edit-row">
                            <label>Check-in Date</label>
                            <input type="date" name="checkin" value="${tenantData.checkin || ''}">
                        </div>
                        <div class="edit-row">
                            <label>Lease End</label>
                            <input type="date" name="leaseEnd" value="${tenantData.leaseEnd || ''}">
                        </div>
                        <div class="edit-row">
                            <label>Status</label>
                            <select name="status" required>
                                <option value="Active" ${tenantData.status === 'Active' ? 'selected' : ''}>Active</option>
                                <option value="Pending" ${tenantData.status === 'Pending' ? 'selected' : ''}>Pending</option>
                                <option value="Overdue" ${tenantData.status === 'Overdue' ? 'selected' : ''}>Overdue</option>
                            </select>
                        </div>
                    </div>

                    <div class="edit-actions">
                        <button type="button" class="v-btn btn-cancel" id="cancelEdit">Cancel</button>
                        <button type="submit" class="v-btn btn-record">Save Changes</button>
                    </div>
                </div>
            </form>
        </div>
    `;

    document.body.appendChild(modalOverlay);

    // Event Listeners
    const closeModal = () => {
        modalOverlay.remove();
        document.body.style.overflow = '';
    };

    modalOverlay.querySelector('#closeEditModal').addEventListener('click', closeModal);
    modalOverlay.querySelector('#cancelEdit').addEventListener('click', closeModal);

    // Handle Form Submission
    const form = modalOverlay.querySelector('#editTenantForm');
    form.addEventListener('submit', (e) => {
        e.preventDefault();

        const formData = new FormData(form);

        // Create updated data object with ALL fields preserved
        const updatedData = {
            id: tenantData.id, // CRITICAL: Preserve the ID
            fullName: formData.get('fullName').trim(),
            email: formData.get('email').trim(),
            phone: formData.get('phone').trim(),
            room: formData.get('room').trim(),
            rent: formData.get('rent'),
            checkin: formData.get('checkin'),
            leaseEnd: formData.get('leaseEnd'),
            status: formData.get('status'),
            // Preserve any other fields that might exist
            duration: tenantData.duration || ''
        };

        // Trigger Confirmation Dialog
        if (window.showTenantConfirmationModal) {
            window.showTenantConfirmationModal(
                'Confirm Changes',
                `Are you sure you want to save the changes for ${updatedData.fullName}?`,
                () => {
                    saveTenantChanges(updatedData);
                    closeModal();
                }
            );
        } else {
            // Fallback if confirmation modal doesn't exist
            if (confirm("Save changes?")) {
                saveTenantChanges(updatedData);
                closeModal();
            }
        }
    });
};

function saveTenantChanges(updatedTenant) {
    console.log('Saving tenant changes:', updatedTenant); // Debug log

    // 1. Retrieve the latest list from LocalStorage
    let tenants = JSON.parse(localStorage.getItem('quarto_tenants')) || [];

    console.log('Current tenants:', tenants); // Debug log
    console.log('Looking for tenant ID:', updatedTenant.id); // Debug log

    // 2. Find the index of the tenant being edited
    const index = tenants.findIndex(t => t.id == updatedTenant.id);

    console.log('Found tenant at index:', index); // Debug log

    if (index !== -1) {
        // 3. Update the array with new data - COMPLETELY REPLACE the object
        tenants[index] = updatedTenant;

        // 4. Save to LocalStorage
        localStorage.setItem('quarto_tenants', JSON.stringify(tenants));

        console.log('Updated tenants array:', tenants); // Debug log
        console.log('Updated tenant:', tenants[index]); // Debug log

        // 5. Refresh the table list immediately
        if (typeof window.renderTenantsTable === 'function') {
            // Force refresh the global tenants array
            if (typeof window.tenants !== 'undefined') {
                window.tenants = tenants;
            }
            window.renderTenantsTable();
            console.log('Table refreshed'); // Debug log
        } else {
            console.error('renderTenantsTable function not found'); // Debug log
            // Force page reload as fallback
            location.reload();
        }

        // 6. Show success notification
        if (typeof window.showNotification === 'function') {
            window.showNotification("Tenant updated successfully!", "success");
        } else {
            alert("Tenant updated successfully!");
        }
    } else {
        console.error('Tenant not found with ID:', updatedTenant.id); // Debug log
        if (typeof window.showNotification === 'function') {
            window.showNotification("Error: Tenant not found!", "error");
        } else {
            alert("Error: Tenant not found!");
        }
    }
}