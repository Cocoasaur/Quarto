/**
 * delete-tenant.js
 * Logic for deleting a tenant.
 */

window.deleteTenant = function (row) {
    const tenantId = row.getAttribute('data-id');
    const tenantName = row.cells[0].textContent;

    if (window.showGlobalConfirmation) {
        window.showGlobalConfirmation(
            'Delete Tenant',
            `Are you sure you want to permanently delete ${tenantName}? This action cannot be undone.`,
            () => {
                let tenants = JSON.parse(localStorage.getItem('quarto_tenants')) || [];
                tenants = tenants.filter(t => t.id != tenantId);
                localStorage.setItem('quarto_tenants', JSON.stringify(tenants));

                if (window.renderTenantsTable) {
                    // Update global state if it exists
                    window.tenants = tenants;
                    window.renderTenantsTable();
                }

                if (window.showNotification) {
                    window.showNotification(`Tenant ${tenantName} has been deleted.`, "error");
                }
            }
        );
    } else {
        // Fallback to a simple confirm dialog if the global modal isn't available
        if (confirm(`Are you sure you want to permanently delete ${tenantName}?`)) {
            let tenants = JSON.parse(localStorage.getItem('quarto_tenants')) || [];
            tenants = tenants.filter(t => t.id != tenantId);
            localStorage.setItem('quarto_tenants', JSON.stringify(tenants));

            if (window.renderTenantsTable) {
                window.tenants = tenants;
                window.renderTenantsTable();
            }
        }
    }
};
