// ==========================================
// 1. DATA INITIALIZATION & TABLE RENDERING
// ==========================================

// Initialize data from LocalStorage or use empty array - MAKE IT GLOBAL
window.tenants = JSON.parse(localStorage.getItem('quarto_tenants')) || [];

document.addEventListener('DOMContentLoaded', () => {
    renderTenantsTable();
    // Attach listener to main "Add Tenant" button
    document.querySelector('.btn-primary')?.addEventListener('click', showAddTenantModal);
});

// Function to render the table rows from the stored data - MAKE IT GLOBAL
window.renderTenantsTable = function () {
    const tableBody = document.getElementById('tenantsTableBody');
    if (!tableBody) {
        console.error('Table body not found');
        return;
    }

    // Refresh tenants from localStorage to ensure we have latest data
    window.tenants = JSON.parse(localStorage.getItem('quarto_tenants')) || [];

    tableBody.innerHTML = ''; // Clear existing rows

    console.log('Rendering tenants:', window.tenants); // Debug log

    window.tenants.forEach((tenant) => {
        const row = document.createElement('tr');
        row.setAttribute('data-id', tenant.id);

        row.innerHTML = `
            <td>${tenant.fullName}</td>
            <td>${tenant.room || 'N/A'}</td>
            <td>₱${parseFloat(tenant.rent).toLocaleString(undefined, { minimumFractionDigits: 2 })}</td>
            <td><span class="status-badge ${tenant.status.toLowerCase()}">${tenant.status}</span></td>
            <td>
                <div class="action-buttons">
                    <button class="action-btn view" title="View">👁</button>
                    <button class="action-btn edit" title="Edit">✏️</button>
                    <button class="action-btn delete" title="Delete">🗑️</button>
                </div>
            </td>
        `;

        // Attach event listeners to the new buttons
        row.querySelector('.view').addEventListener('click', () => viewTenant(row));
        row.querySelector('.edit').addEventListener('click', () => editTenant(row));
        row.querySelector('.delete').addEventListener('click', () => deleteTenant(row));

        tableBody.appendChild(row);
    });
};

// ==========================================
// 2. ADD TENANT FUNCTIONALITY
// ==========================================

function showAddTenantModal() {
    const modal = document.createElement('div');
    modal.className = 'tenant-modal-overlay';
    modal.id = 'addTenantModalOverlay';

    modal.innerHTML = `
        <div class="tenant-modal-content">
            <div class="tenant-modal-header">
                <h2>Add New Tenant</h2>
            </div>
            <form id="addTenantForm" class="tenant-modal-form">
                <div class="tenant-form-group">
                    <label>Full Name (Surname, First Name, MI)</label>
                    <input type="text" id="tenantFullName" required placeholder="Full Name">
                </div>
                
                <div class="tenant-form-group">
                    <label>Email Address</label>
                    <input type="email" id="tenantEmail" required placeholder="Email Address">
                </div>

                <div class="tenant-form-row-2col">
                    <div class="tenant-form-group">
                        <label>Phone Number</label>
                        <input type="tel" id="tenantPhone" required placeholder="Phone Number">
                    </div>
                    <div class="tenant-form-group">
                        <label>Room Number <span class="info-icon" title="Select room number">ℹ</span></label>
                        <select id="tenantRoom">
                            <option value="">Select Room</option>
                        </select>
                    </div>
                </div>

                <div class="tenant-form-row-3col">
                    <div class="tenant-form-group">
                        <label>Check-in Date</label>
                        <input type="text" id="tenantCheckin" placeholder="mm/dd/yyyy" onfocus="(this.type='date')">
                    </div>
                    <div class="tenant-form-group">
                        <label>Lease End</label>
                        <input type="text" id="tenantLeaseEnd" placeholder="mm/dd/yyyy" onfocus="(this.type='date')">
                    </div>
                    <div class="tenant-form-group">
                        <label>Lease Duration</label>
                        <input type="text" id="tenantDuration" placeholder="[(Days)]">
                    </div>
                </div>

                <div class="tenant-form-group">
                    <label>Status</label>
                    <select id="tenantStatus" required>
                        <option value="">Select Status</option>
                        <option value="Active">Active</option>
                        <option value="Pending">Pending</option>
                        <option value="Overdue">Overdue</option>
                    </select>
                </div>

                <div class="tenant-form-group">
                    <label>Monthly Rent (auto decimal)</label>
                    <input type="number" id="tenantRent" step="0.01" placeholder="₱ Monthly Rent">
                </div>

                <div class="tenant-modal-actions">
                    <button type="button" class="tenant-btn-cancel" onclick="closeTenantModal()">Cancel</button>
                    <button type="submit" class="tenant-btn-submit">Add Tenant</button>
                </div>
            </form>
        </div>
    `;
    document.body.appendChild(modal);

    document.getElementById('addTenantForm').addEventListener('submit', handleAddTenant);
}

function handleAddTenant(e) {
    e.preventDefault();

    // Capture form data
    const newTenantData = {
        id: Date.now(), // Unique ID
        fullName: document.getElementById('tenantFullName').value.trim(),
        email: document.getElementById('tenantEmail').value.trim(),
        phone: document.getElementById('tenantPhone').value.trim(),
        room: document.getElementById('tenantRoom').value.trim(),
        checkin: document.getElementById('tenantCheckin').value,
        leaseEnd: document.getElementById('tenantLeaseEnd').value,
        duration: document.getElementById('tenantDuration').value.trim(),
        status: document.getElementById('tenantStatus').value,
        rent: document.getElementById('tenantRent').value
    };

    // Show confirmation modal
    showTenantConfirmationModal(
        'Add Tenant',
        'Are you sure you want to add this tenant?',
        () => {
            // Add to array
            window.tenants.push(newTenantData);

            // Save to LocalStorage
            localStorage.setItem('quarto_tenants', JSON.stringify(window.tenants));

            // Refresh the table UI
            window.renderTenantsTable();

            // Show success message
            showNotification('Tenant added successfully!', 'success');

            // Close the form modal
            closeTenantModal();
        }
    );
}

// ==========================================
// 3. CONFIRMATION MODAL
// ==========================================

window.showTenantConfirmationModal = function (title, message, onConfirm) {
    const confirmModal = document.createElement('div');
    confirmModal.className = 'tenant-confirmation-overlay';
    confirmModal.style.zIndex = '10000';

    confirmModal.innerHTML = `
        <div class="tenant-confirmation-modal">
            <div class="tenant-confirmation-header">
                <h3>${title}</h3>
            </div>
            <div class="tenant-confirmation-body">
                <p>${message}</p>
            </div>
            <div class="tenant-confirmation-actions">
                <button type="button" class="tenant-btn-cancel-confirm" id="btnCancel">Cancel</button>
                <button type="button" class="tenant-btn-confirm" id="btnConfirm">Confirm</button>
            </div>
        </div>
    `;

    document.body.appendChild(confirmModal);

    const confirmBtn = confirmModal.querySelector('#btnConfirm');
    const cancelBtn = confirmModal.querySelector('#btnCancel');

    confirmBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();

        if (typeof onConfirm === 'function') {
            onConfirm();
        }

        confirmModal.remove();
    });

    cancelBtn.addEventListener('click', (e) => {
        e.preventDefault();
        confirmModal.remove();
    });
};

// ==========================================
// 4. HELPER FUNCTIONS
// ==========================================

function closeTenantModal() {
    const modals = document.querySelectorAll('.tenant-modal-overlay');
    modals.forEach(modal => modal.remove());
}

window.showNotification = function (message, type = 'info') {
    const notification = document.createElement('div');
    notification.className = `notification notification-${type}`;
    notification.textContent = message;

    notification.style.cssText = `
        position: fixed;
        top: 20px;
        right: 20px;
        padding: 15px 25px;
        background: ${type === 'success' ? '#10b981' : type === 'error' ? '#dc2626' : '#3b82f6'};
        color: white;
        border-radius: 8px;
        box-shadow: 0 4px 12px rgba(0,0,0,0.15);
        z-index: 10001;
        font-family: sans-serif;
        font-size: 14px;
        animation: fadeIn 0.3s ease;
    `;

    document.body.appendChild(notification);
    setTimeout(() => notification.remove(), 3000);
};

// Edit Tenant - Now properly calls the edit modal
function editTenant(row) {
    const tenantId = row.getAttribute('data-id');
    const tenantData = window.tenants.find(t => t.id == tenantId);

    if (tenantData && typeof window.openEditTenantModal === 'function') {
        window.openEditTenantModal(tenantData);
    } else {
        alert("Edit function not available");
    }
}

// Delete Tenant Logic
function deleteTenant(row) {
    const tenantId = row.getAttribute('data-id');
    const tenantName = row.cells[0].textContent;

    showTenantConfirmationModal(
        'Delete Tenant',
        `Are you sure you want to delete ${tenantName}?`,
        () => {
            window.tenants = window.tenants.filter(t => t.id != tenantId);
            localStorage.setItem('quarto_tenants', JSON.stringify(window.tenants));
            window.renderTenantsTable();
            showNotification('Tenant deleted successfully!', 'success');
        }
    );
}