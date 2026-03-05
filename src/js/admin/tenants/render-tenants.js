/**
 * render-tenants.js
 * Renders the tenants table in the tenants.html.
 */

// 1. DATA INITIALIZATION
window.tenants = [];

async function loadTenantsData() {
    // Prefer Firestore as the source of truth.
    if (window.db) {
        try {
            const snapshot = await window.db.collection('managed_tenants').get();
            const firestoreTenants = snapshot.docs.map(doc => ({ ...doc.data(), _docId: doc.id }));

            // Keep newest first for duplicate records.
            firestoreTenants.sort((a, b) => (Number(b.id) || 0) - (Number(a.id) || 0));
            window.tenants = firestoreTenants;
            localStorage.setItem('quarto_tenants', JSON.stringify(firestoreTenants));
            return;
        } catch (err) {
            console.error('Failed to load tenants from Firestore. Falling back to localStorage.', err);
            if (typeof window.showNotification === 'function') {
                window.showNotification('Could not load tenants from Firestore. Showing local cache.', 'error');
            }
        }
    }

    window.tenants = JSON.parse(localStorage.getItem('quarto_tenants')) || [];
}

// 2. TABLE RENDERING
window.renderTenantsTable = function () {
    const tableBody = document.getElementById('tenantsTableBody');
    if (!tableBody) return;

    tableBody.innerHTML = '';

    if (window.tenants.length === 0) {
        tableBody.innerHTML = '<tr><td colspan="5" style="text-align: center;">No tenants found.</td></tr>';
        return;
    }

    // Sort tenants by ID in descending order (newest first)
    window.tenants.sort((a, b) => b.id - a.id);

    // Get all payments to lookup due dates
    const payments = JSON.parse(localStorage.getItem('quarto_payments')) || [];

    window.tenants.forEach((tenant) => {
        const row = document.createElement('tr');
        row.setAttribute('data-id', tenant.id);

        const formattedRent = parseFloat(tenant.rent).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

        // Find current pending/overdue payment for this tenant to show due date
        const currentPayment = payments.find(p => p.tenantId == tenant.id && (p.status === 'Pending' || p.status === 'Overdue'));
        const dueDateDisplay = currentPayment && currentPayment.dueDate ? currentPayment.dueDate : '—';

        row.innerHTML = `
            <td>${tenant.fullName}</td>
            <td>${tenant.room || 'N/A'}</td>
            <td>₱${formattedRent}</td>
            <td>${dueDateDisplay}</td>
            <td><span class="status-badge ${tenant.status.toLowerCase()}">${tenant.status}</span></td>
            <td>
                <div class="actions">
                    <button class="btn-action view" onclick="viewTenant(this.closest('tr'))" title="View">👁️</button>
                    <button class="btn-action edit" onclick="editTenant(this.closest('tr'))" title="Edit">✏️</button>
                    <button class="btn-action delete" onclick="deleteTenant(this.closest('tr'))" title="Delete">🗑️</button>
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
