/**
 * render-tenants.js
 * Renders the tenants table in tenants.html.
 */

const tenantStateStore = window.QuartoState || null;
window.tenants = [];

function normalizeTenantStatus(value) {
    if (tenantStateStore?.normalizeTenantStatus) {
        return tenantStateStore.normalizeTenantStatus(value);
    }

    const normalized = String(value || '').trim().toLowerCase();
    if (normalized === 'paid' || normalized === 'active') return 'Paid';
    if (normalized === 'overdue') return 'Overdue';
    return 'Unpaid';
}

function getStatusClass(value) {
    return String(normalizeTenantStatus(value)).toLowerCase();
}

function normalizePaymentStatus(value) {
    const normalized = String(value || '').trim().toLowerCase();
    if (normalized === 'paid') return 'Paid';
    if (normalized === 'overdue') return 'Overdue';
    return 'Pending';
}

if (typeof window.showNotification !== 'function') {
    window.showNotification = function (message, type = 'success') {
        const notification = document.createElement('div');
        const bg = type === 'error' ? '#dc2626' : type === 'info' ? '#0ea5e9' : '#10b981';

        notification.style.cssText = `
            position: fixed;
            top: 20px;
            right: 20px;
            padding: 12px 18px;
            background: ${bg};
            color: #fff;
            border-radius: 8px;
            z-index: 10050;
            box-shadow: 0 6px 16px rgba(0, 0, 0, 0.2);
            font-size: 14px;
            font-weight: 600;
        `;

        notification.textContent = message;
        document.body.appendChild(notification);
        setTimeout(() => notification.remove(), 2600);
    };
}

async function loadTenantsData() {
    const cachedTenants = tenantStateStore?.getTenants ? tenantStateStore.getTenants() : (JSON.parse(localStorage.getItem('quarto_tenants')) || []);

    if (cachedTenants.length > 0) {
        window.tenants = cachedTenants.map(tenant => ({
            ...tenant,
            status: normalizeTenantStatus(tenant.status || tenant.paymentStatus)
        }));

        tenantStateStore?.saveTenants?.(window.tenants);
        return;
    }

    if (window.db) {
        try {
            const snapshot = await window.db.collection('managed_tenants').get();
            const firestoreTenants = snapshot.docs.map(doc => ({
                ...doc.data(),
                _docId: doc.id,
                status: normalizeTenantStatus(doc.data().status || doc.data().paymentStatus)
            }));

            firestoreTenants.sort((a, b) => (Number(b.id) || 0) - (Number(a.id) || 0));
            window.tenants = firestoreTenants;
            tenantStateStore?.saveTenants?.(firestoreTenants);
            return;
        } catch (error) {
            console.error('Failed to load tenants from Firestore. Showing local cache.', error);
            window.showNotification('Could not load tenants from Firestore. Showing local cache.', 'error');
        }
    }

    window.tenants = [];
}

window.renderTenantsTable = function () {
    const tableBody = document.getElementById('tenantsTableBody');
    if (!tableBody) return;

    tableBody.innerHTML = '';

    if (!Array.isArray(window.tenants) || window.tenants.length === 0) {
        tableBody.innerHTML = '<tr><td colspan="6" style="text-align:center;">No tenants found.</td></tr>';
        return;
    }

    window.tenants.sort((a, b) => (Number(b.id) || 0) - (Number(a.id) || 0));

    const payments = tenantStateStore?.getPayments ? tenantStateStore.getPayments() : (JSON.parse(localStorage.getItem('quarto_payments')) || []);

    window.tenants.forEach((tenant) => {
        const row = document.createElement('tr');
        row.setAttribute('data-id', tenant.id);

        const safeStatus = normalizeTenantStatus(tenant.status || tenant.paymentStatus);
        const statusClass = getStatusClass(safeStatus);

        const rentNumber = Number(tenant.rent || 0);
        const formattedRent = Number.isFinite(rentNumber)
            ? rentNumber.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
            : '0.00';

        const currentPayment = payments.find(payment => {
            return String(payment?.tenantId || '') === String(tenant.id)
                && ['pending', 'overdue'].includes(normalizePaymentStatus(payment.status).toLowerCase());
        });

        const dueDateDisplay = currentPayment?.dueDate || '—';

        row.innerHTML = `
            <td>${[tenant.firstName, tenant.lastName].filter(Boolean).join(' ') || tenant.fullName || 'N/A'}</td>
            <td>${tenant.room || 'N/A'}</td>
            <td>₱${formattedRent}</td>
            <td>${dueDateDisplay}</td>
            <td><span class="status-badge ${statusClass}">${safeStatus}</span></td>
            <td>
                <div class="actions">
                    <button class="btn-action view" onclick="viewTenant(this.closest('tr'))" title="View Tenant" aria-label="View Tenant">👁️</button>
                    <button class="btn-action edit" onclick="editTenant(this.closest('tr'))" title="Edit Tenant" aria-label="Edit Tenant">✏️</button>
                    <button class="btn-action delete" onclick="deleteTenant(this.closest('tr'))" title="Delete Tenant" aria-label="Delete Tenant">🗑️</button>
                </div>
            </td>
        `;

        tableBody.appendChild(row);
    });
};

window.reloadTenantsTable = async function () {
    await loadTenantsData();
    window.renderTenantsTable();
};

document.addEventListener('DOMContentLoaded', async () => {
    await window.reloadTenantsTable();
});
