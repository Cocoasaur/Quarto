/**
 * view-tenants.js
 * Handles dynamic creation and population of the Tenant Information Modal.
 * Redesigned to match updated UI with responsive layout.
 */

// Override the skeleton function from add-tenants.js
window.viewTenant = function (row) {
    const tenantId = row.getAttribute('data-id');
    const storedTenants = window.tenants || JSON.parse(localStorage.getItem('quarto_tenants')) || [];
    const tenantData = storedTenants.find(t => t.id == tenantId);

    if (tenantData) {
        showViewTenantModal(tenantData);
    } else {
        alert("Error: Tenant data not found.");
    }
};

function showViewTenantModal(data) {
    // Format Currency
    const formattedRent = parseFloat(data.rent || 0).toLocaleString(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });

    // Get payment history for this tenant (mock - you can integrate real data)
    const payments = JSON.parse(localStorage.getItem('quarto_payments')) || [];
    const tenantPayments = payments.filter(p => p.tenant === data.fullName || p.room === data.room);

    // Build payment history rows
    let paymentHistoryHtml = '';
    if (tenantPayments.length > 0) {
        tenantPayments.slice(0, 5).forEach(p => {
            const paidDate = new Date(p.paidOn || p.dueDate);
            const monthYear = paidDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
            const fullDate = p.paidOn || '--';
            const amount = parseFloat(p.amount).toLocaleString(undefined, { minimumFractionDigits: 2 });
            paymentHistoryHtml += `
                <div class="payment-history-item">
                    <div class="payment-date">
                        <span class="payment-month">${monthYear}</span>
                        <span class="payment-full-date">${fullDate}</span>
                    </div>
                    <div class="payment-amount">
                        <span>₱${amount}</span>
                        <span class="status-badge ${p.status.toLowerCase()}">${p.status}</span>
                    </div>
                </div>
            `;
        });
    } else {
        paymentHistoryHtml = '<div class="no-payment-history">No payment history available</div>';
    }

    // Build the content HTML matching the design
    const contentHtml = `
        <div class="view-tenant-grid">
            <!-- Left Column -->
            <div class="view-tenant-col">
                <!-- Personal Information Card -->
                <div class="info-card personal-info">
                    <div class="info-card-header info-card-header-blue">
                        Personal Information
                    </div>
                    <div class="info-card-body">
                        <div class="info-row">
                            <span class="info-label">Full Name:</span>
                            <span class="info-value">${data.fullName}</span>
                        </div>
                        <div class="info-row">
                            <span class="info-label">Email Address:</span>
                            <span class="info-value">${data.email || '--'}</span>
                        </div>
                        <div class="info-row">
                            <span class="info-label">Phone Number:</span>
                            <span class="info-value">${data.phone || '--'}</span>
                        </div>
                    </div>
                </div>

                <!-- Rental Information Card -->
                <div class="info-card rental-info">
                    <div class="info-card-header info-card-header-green">
                        Rental Information
                    </div>
                    <div class="info-card-body">
                        <div class="info-row">
                            <span class="info-label">Room:</span>
                            <span class="info-value">${data.room || 'N/A'}</span>
                        </div>
                        <div class="info-row">
                            <span class="info-label">Monthly Rent:</span>
                            <span class="info-value">₱${formattedRent}</span>
                        </div>
                        <div class="info-row">
                            <span class="info-label">Check-in Date:</span>
                            <span class="info-value">${data.checkin || '--'}</span>
                        </div>
                        <div class="info-row">
                            <span class="info-label">Lease End:</span>
                            <span class="info-value">${data.leaseEnd || '--'}</span>
                        </div>
                        <div class="info-row">
                            <span class="info-label">Status:</span>
                            <span class="info-value">
                                <span class="status-badge ${(data.status || 'pending').toLowerCase()}">${data.status || 'Pending'}</span>
                            </span>
                        </div>
                    </div>
                </div>
            </div>

            <!-- Right Column -->
            <div class="view-tenant-col">
                <!-- Payment History Card -->
                <div class="info-card payment-history">
                    <div class="info-card-header info-card-header-yellow">
                        Payment History
                    </div>
                    <div class="info-card-body payment-history-list">
                        ${paymentHistoryHtml}
                    </div>
                </div>

                <!-- Quick Actions Card -->
                <div class="info-card quick-actions-card">
                    <div class="info-card-header info-card-header-dark">
                        Quick Actions
                    </div>
                    <div class="info-card-body">
                        <div class="quick-actions-grid">
                            <button class="action-btn-styled action-btn-blue" id="vEditBtn">
                                Edit<br>Information
                            </button>
                            <button class="action-btn-styled action-btn-green" id="vRecordBtn">
                                Record<br>Payment
                            </button>
                        </div>
                        <button class="action-btn-styled action-btn-gold full-width" id="vNoticeBtn">
                            Send Notice
                        </button>
                    </div>
                </div>
            </div>
        </div>
    `;

    // Create custom modal with red X close button
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay view-tenant-modal';
    overlay.innerHTML = `
        <div class="modal-content modal-lg">
            <div class="modal-header view-tenant-header">
                <h2>Tenant Information</h2>
                <button class="modal-close-btn-red" id="closeViewModal">✕</button>
            </div>
            <div class="modal-body view-tenant-body">
                ${contentHtml}
            </div>
        </div>
    `;

    document.body.appendChild(overlay);
    document.body.style.overflow = 'hidden';

    // Animate in
    requestAnimationFrame(() => {
        overlay.classList.add('active');
    });

    // Close function
    const closeModal = () => {
        overlay.classList.remove('active');
        document.body.style.overflow = '';
        setTimeout(() => {
            if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        }, 300);
    };

    // Event Listeners
    overlay.querySelector('#closeViewModal').addEventListener('click', closeModal);

    // Escape key
    const escHandler = (e) => {
        if (e.key === 'Escape') {
            closeModal();
            document.removeEventListener('keydown', escHandler);
        }
    };
    document.addEventListener('keydown', escHandler);

    // Quick Action: Edit
    overlay.querySelector('#vEditBtn').addEventListener('click', () => {
        closeModal();
        if (window.openEditTenantModal) {
            window.openEditTenantModal(data);
        }
    });

    // Quick Action: Record Payment
    overlay.querySelector('#vRecordBtn').addEventListener('click', () => {
        closeModal();
        if (window.showRecordPaymentModal) {
            window.showRecordPaymentModal(data);
        }
    });

    // Quick Action: Send Notice
    overlay.querySelector('#vNoticeBtn').addEventListener('click', () => {
        closeModal();
        if (window.showSendNoticeModal) {
            window.showSendNoticeModal(data);
        }
    });
}
