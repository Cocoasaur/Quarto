/**
 * render-tenants.js
 * Renders the tenants table in the tenants.html.
 */

// 1. DATA INITIALIZATION
window.tenants = JSON.parse(localStorage.getItem('quarto_tenants')) || [];

// 2. TABLE RENDERING
window.renderTenantsTable = function () {
    const tableBody = document.getElementById('tenantsTableBody');
    if (!tableBody) return;

    window.tenants = JSON.parse(localStorage.getItem('quarto_tenants')) || [];
    tableBody.innerHTML = '';

    if (window.tenants.length === 0) {
        tableBody.innerHTML = '<tr><td colspan="5" style="text-align: center;">No tenants found.</td></tr>';
        return;
    }

    // Sort tenants by ID in descending order (newest first)
    window.tenants.sort((a, b) => b.id - a.id);

    window.tenants.forEach((tenant) => {
        const row = document.createElement('tr');
        row.setAttribute('data-id', tenant.id);

        const formattedRent = parseFloat(tenant.rent).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

        row.innerHTML = `
            <td>${tenant.fullName}</td>
            <td>${tenant.room || 'N/A'}</td>
            <td>₱${formattedRent}</td>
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

document.addEventListener('DOMContentLoaded', () => {
    window.renderTenantsTable();
});
