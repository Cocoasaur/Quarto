/**
 * search-tenant.js
 * Handles live search and dynamic room filtering for the tenants table.
 */

document.addEventListener('DOMContentLoaded', () => {
    const searchInput = document.getElementById('searchTenants');
    const roomFilter = document.getElementById('filterRoom');

    // 1. Initialize the Room Filter options based on existing data
    updateRoomFilterOptions();

    // 2. Add event listeners for filtering
    searchInput?.addEventListener('input', filterTenants);
    roomFilter?.addEventListener('change', filterTenants);
});

/**
 * Dynamically populates the filterRoom dropdown with unique room numbers from the tenant list.
 */
function updateRoomFilterOptions() {
    const roomFilter = document.getElementById('filterRoom');
    if (!roomFilter) return;

    // Get current tenants from in-memory state first (synced from Firestore in render-tenants.js)
    const tenants = window.tenants || JSON.parse(localStorage.getItem('quarto_tenants')) || [];

    // Extract unique room numbers and sort them
    const uniqueRooms = [...new Set(tenants.map(t => t.room))].filter(room => room).sort();

    // Clear existing options except for "All Rooms"
    roomFilter.innerHTML = '<option value="all">All Rooms</option>';

    // Add unique rooms to the dropdown
    uniqueRooms.forEach(room => {
        const option = document.createElement('option');
        option.value = room;
        option.textContent = `Room ${room}`;
        roomFilter.appendChild(option);
    });
}

/**
 * Filters the visible table rows based on search text and selected room.
 */
function filterTenants() {
    const searchText = document.getElementById('searchTenants').value.toLowerCase();
    const selectedRoom = document.getElementById('filterRoom').value;
    const tableBody = document.getElementById('tenantsTableBody');
    const rows = tableBody.getElementsByTagName('tr');

    for (let row of rows) {
        // Skip the "No tenants found" message row if it exists
        if (row.cells.length < 6) continue;

        const tenantName = row.cells[0].textContent.toLowerCase();
        const roomNumber = row.cells[1].textContent;
        const tenantId = row.getAttribute('data-id');
        const tenant = (window.tenants || []).find((item) => {
            const rowId = String(tenantId || '').trim();
            return String(item?.id || '').trim() === rowId
                || String(item?._docId || '').trim() === rowId
                || String(item?.uid || '').trim() === rowId;
        });
        const tenantEmail = String(tenant?.email || '').toLowerCase();

        const matchesSearch = tenantName.includes(searchText) || roomNumber.includes(searchText) || tenantEmail.includes(searchText);
        const matchesRoom = (selectedRoom === 'all' || roomNumber === selectedRoom);

        if (matchesSearch && matchesRoom) {
            row.style.display = "";
        } else {
            row.style.display = "none";
        }
    }
}

// Ensure the room filter updates whenever a new tenant is added
// We override the original renderTenantsTable to include this update
const originalRenderTable = window.renderTenantsTable;
window.renderTenantsTable = function () {
    originalRenderTable(); // Call the actual renderTenantsTable
    updateRoomFilterOptions();
};
