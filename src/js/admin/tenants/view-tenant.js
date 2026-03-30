/**
 * view-tenant.js
 * Read-only tenant details modal.
 */

const tenantViewState = window.QuartoState || null;

function escapeTenantView(value, fallback = 'N/A') {
    const text = String(value ?? '').trim();
    const safe = text || fallback;
    return safe
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function formatRegistrationDate(value) {
    if (!value) return 'N/A';
    if (typeof value === 'object' && typeof value.toDate === 'function') {
        const dateFromTimestamp = value.toDate();
        if (!Number.isNaN(dateFromTimestamp.getTime())) {
            return dateFromTimestamp.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
        }
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

function formatGenderLabel(value) {
    const normalized = String(value || '').trim().toLowerCase();
    if (!normalized) return 'N/A';
    if (normalized === 'prefer-not-to-say') return 'Prefer not to say';
    return normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

window.viewTenant = function (row) {
    const tenantId = row?.getAttribute('data-id');
    const storedTenants = window.tenants || (tenantViewState?.getTenants ? tenantViewState.getTenants() : []);
    const tenant = storedTenants.find((item) => {
        const rowId = String(tenantId || '').trim();
        return String(item?.id || '').trim() === rowId
            || String(item?._docId || '').trim() === rowId
            || String(item?.uid || '').trim() === rowId;
    });

    if (!tenant) {
        if (typeof window.showNotification === 'function') {
            window.showNotification('Tenant data not found.', 'error');
        }
        return;
    }

    const statusLabel = tenantViewState?.normalizeTenantStatus
        ? tenantViewState.normalizeTenantStatus(tenant.status || tenant.paymentStatus)
        : String(tenant.status || tenant.paymentStatus || 'Pending');
    const statusClass = statusLabel.toLowerCase().replace(/\s+/g, '-');

    const contentHtml = `
        <div class="view-tenant-grid">
            <div class="view-tenant-col">
                <div class="info-card personal-info">
                    <div class="info-card-header info-card-header-blue">Registration Information</div>
                    <div class="info-card-body">
                        <div class="info-row">
                            <span class="info-label">First Name:</span>
                            <span class="info-value">${escapeTenantView(tenant.firstName)}</span>
                        </div>
                        <div class="info-row">
                            <span class="info-label">Last Name:</span>
                            <span class="info-value">${escapeTenantView(tenant.lastName)}</span>
                        </div>
                        <div class="info-row">
                            <span class="info-label">Email Address:</span>
                            <span class="info-value">${escapeTenantView(tenant.email)}</span>
                        </div>
                        <div class="info-row">
                            <span class="info-label">Phone Number:</span>
                            <span class="info-value">${escapeTenantView(tenant.phone)}</span>
                        </div>
                        <div class="info-row">
                            <span class="info-label">Gender:</span>
                            <span class="info-value">${escapeTenantView(formatGenderLabel(tenant.gender))}</span>
                        </div>
                        <div class="info-row">
                            <span class="info-label">Registration Date:</span>
                            <span class="info-value">${escapeTenantView(formatRegistrationDate(tenant.registrationDate || tenant.createdAt))}</span>
                        </div>
                    </div>
                </div>
            </div>

            <div class="view-tenant-col">
                <div class="info-card rental-info">
                    <div class="info-card-header info-card-header-green">Tenancy Information</div>
                    <div class="info-card-body">
                        <div class="info-row">
                            <span class="info-label">Room Number:</span>
                            <span class="info-value">${escapeTenantView(tenant.room || 'Not Assigned')}</span>
                        </div>
                        <div class="info-row">
                            <span class="info-label">Check-in Date:</span>
                            <span class="info-value">${escapeTenantView(tenant.checkin || 'N/A')}</span>
                        </div>
                        <div class="info-row">
                            <span class="info-label">Lease End:</span>
                            <span class="info-value">${escapeTenantView(tenant.leaseEnd || 'N/A')}</span>
                        </div>
                        <div class="info-row">
                            <span class="info-label">Lease Duration:</span>
                            <span class="info-value">${escapeTenantView(tenant.duration || 'N/A')}</span>
                        </div>
                        <div class="info-row">
                            <span class="info-label">Payment Status:</span>
                            <span class="info-value"><span class="status-badge ${escapeTenantView(statusClass)}">${escapeTenantView(statusLabel)}</span></span>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `;

    const modal = new Modal({
        title: 'Tenant Information',
        content: contentHtml,
        width: 'large',
        showFooter: true,
        cancelText: 'Close'
    });

    modal.open();
};
