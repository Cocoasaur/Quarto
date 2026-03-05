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
 * Column layout: [0]Tenant [1]Room [2]Type [3]Amount [4]Due Date [5]Paid On [6]Status [7]Actions
 */
function filterPayments() {
    const searchText = document.getElementById('searchPayments').value.toLowerCase();
    const selectedStatus = document.getElementById('filterStatus').value;
    const tableBody = document.getElementById('paymentsTableBody');
    if (!tableBody) return;

    const rows = tableBody.getElementsByTagName('tr');

    for (const row of rows) {
        // Skip any non-data rows (e.g., "No payments found" colspan row)
        if (row.cells.length < 8) continue;

        const tenantName = row.cells[0].textContent.toLowerCase();
        const roomName = row.cells[1].textContent.toLowerCase();
        const statusText = row.cells[6].textContent.trim().toLowerCase();

        const matchesSearch = tenantName.includes(searchText) || roomName.includes(searchText);
        const matchesStatus = (selectedStatus === 'all-tenants' || statusText === selectedStatus);

        row.style.display = (matchesSearch && matchesStatus) ? '' : 'none';
    }
}
