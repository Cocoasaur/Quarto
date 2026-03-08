/**
 * search-tenant-payment.js
 * Filters the single payments table in payments.html.
 */

(function () {
    function normalize(value) {
        return String(value || '').trim().toLowerCase();
    }

    window.filterPayments = function () {
        const searchText = normalize(document.getElementById('searchPayments')?.value);
        const selectedStatus = normalize(document.getElementById('filterStatus')?.value);

        const tbody = document.getElementById('paymentsTableBody');
        if (!tbody) return;

        const rows = tbody.querySelectorAll('tr');
        rows.forEach((row) => {
            if (row.cells.length <= 1) return; // skip empty-message row

            const rowText = normalize(row.dataset.searchText || row.textContent);
            const rowStatus = normalize(row.dataset.status);

            const matchesSearch = !searchText || rowText.includes(searchText);
            const matchesStatus = !selectedStatus || selectedStatus === 'all' || rowStatus === selectedStatus;

            row.style.display = (matchesSearch && matchesStatus) ? '' : 'none';
        });
    };

    document.addEventListener('DOMContentLoaded', () => {
        document.getElementById('searchPayments')?.addEventListener('input', window.filterPayments);
        document.getElementById('filterStatus')?.addEventListener('change', window.filterPayments);
    });
})();
