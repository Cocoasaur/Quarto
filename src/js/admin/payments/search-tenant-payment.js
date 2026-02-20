/**
 * search-tenant-payment.js
 * Handles live search and status filtering for the payments table.
 */

document.addEventListener('DOMContentLoaded', () => {
    const searchInput = document.getElementById('searchPayments');
    const statusFilter = document.getElementById('filterStatus');

    if (searchInput) {
        searchInput.addEventListener('input', filterPayments);
    }
    if (statusFilter) {
        statusFilter.addEventListener('change', filterPayments);
    }
});

/**
 * Filters the payments table based on search text and status dropdown.
 */
function filterPayments() {
    const searchText = document.getElementById('searchPayments').value.toLowerCase();
    const selectedStatus = document.getElementById('filterStatus').value;
    const tableBody = document.getElementById('paymentsTableBody');
    if (!tableBody) return;

    const rows = tableBody.getElementsByTagName('tr');

    for (const row of rows) {
        // Skip any non-data rows (e.g., "No payments found")
        if (row.cells.length < 7) continue;

        const tenantName = row.cells[0].textContent.toLowerCase();
        const status = row.cells[5].textContent.toLowerCase();

        const matchesSearch = tenantName.includes(searchText);
        const matchesStatus = (selectedStatus === 'all-tenants' || status === selectedStatus);

        if (matchesSearch && matchesStatus) {
            row.style.display = '';
        } else {
            row.style.display = 'none';
        }
    }
}
