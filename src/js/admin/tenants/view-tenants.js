/**
 * view-tenants.js
 * Handles dynamic creation and population of the Tenant Information Modal.
 */

// Override the skeleton function from add-tenants.js
window.viewTenant = function (row) {
    const tenantId = row.getAttribute('data-id');
    const storedTenants = JSON.parse(localStorage.getItem('quarto_tenants')) || [];
    const tenantData = storedTenants.find(t => t.id == tenantId);

    if (tenantData) {
        showViewTenantModal(tenantData);
    } else {
        alert("Error: Tenant data not found.");
    }
};

function showViewTenantModal(data) {
    // 1. Create the Modal Overlay
    const modalOverlay = document.createElement('div');
    modalOverlay.className = 'view-modal-overlay';
    modalOverlay.id = 'dynamicViewModal';

    // 2. Format Currency and Dates
    const formattedRent = parseFloat(data.rent || 0).toLocaleString(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });

    // 3. Inject the HTML Structure (based on your image)
    modalOverlay.innerHTML = `
        <div class="view-modal-container">
            <div class="view-modal-header">
                <h2>Tenant Information</h2>
                <button class="view-close-btn" id="closeViewModal">&times;</button>
            </div>
            
            <div class="view-modal-body">
                <div class="view-modal-col">
                    <div class="info-card personal-bg">
                        <h3>Personal Information</h3>
                        <div class="info-row"><span class="label">Full Name:</span> <span class="value">${data.fullName}</span></div>
                        <div class="info-row"><span class="label">Email Address:</span> <span class="value">${data.email}</span></div>
                        <div class="info-row"><span class="label">Phone Number:</span> <span class="value">${data.phone}</span></div>
                    </div>

                    <div class="info-card rental-bg">
                        <h3>Rental Information</h3>
                        <div class="info-row"><span class="label">Room:</span> <span class="value">${data.room || 'N/A'}</span></div>
                        <div class="info-row"><span class="label">Monthly Rent:</span> <span class="value rent-text">₱${formattedRent}</span></div>
                        <div class="info-row"><span class="label">Check-in Date:</span> <span class="value">${data.checkin || '--'}</span></div>
                        <div class="info-row"><span class="label">Lease End:</span> <span class="value">${data.leaseEnd || '--'}</span></div>
                        <div class="info-row">
                            <span class="label">Status:</span> 
                            <span class="view-status-badge ${data.status.toLowerCase()}">${data.status}</span>
                        </div>
                    </div>
                </div>

                <div class="view-modal-col">
                    <div class="info-card payment-bg">
                        <h3>Payment History</h3>
                        <div class="payment-list">
                            <p style="color: #888; font-size: 14px; text-align: center; padding: 20px 0;">No payment history available</p>
                        </div>
                    </div>

                    <div class="info-card actions-bg">
                        <h3>Quick Actions</h3>
                        <div class="view-actions-grid">
                            <button class="v-btn btn-edit" id="vEditBtn">Edit Information</button>
                            <button class="v-btn btn-record" id="vRecordBtn">Record Payment</button>
                            <button class="v-btn btn-notice" id="vNoticeBtn">Send Notice</button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `;

    document.body.appendChild(modalOverlay);

    // --- Event Listeners for the Dynamic Modal ---

    // Close Modal
    const closeBtn = modalOverlay.querySelector('#closeViewModal');
    closeBtn.addEventListener('click', () => modalOverlay.remove());

    // Quick Action: Edit
    modalOverlay.querySelector('#vEditBtn').addEventListener('click', () => {
        modalOverlay.remove(); // Close View modal
        if (window.openEditTenantModal) {
            window.openEditTenantModal(data); // Open Edit modal with tenant data
        }
    })

    // Quick Action: Record Payment
    modalOverlay.querySelector('#vRecordBtn').addEventListener('click', () => {
        alert(`Opening Payment Recorder for ${data.fullName}`);
    });

    // Quick Action: Send Notice
    modalOverlay.querySelector('#vNoticeBtn').addEventListener('click', () => {
        alert(`Preparing notice for Room ${data.room}`);
    });
}