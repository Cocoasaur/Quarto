/**
 * rooms.js
 * Logic for managing rooms and handling the "Add Room" modal.
 */

// 1. DATA INITIALIZATION
window.rooms = JSON.parse(localStorage.getItem('quarto_rooms')) || [];

document.addEventListener('DOMContentLoaded', () => {
    window.renderRoomCards();
    window.updateRealStats && window.updateRealStats(window.rooms); // Use real stats from room-card.js if available
    document.getElementById('addRoomBtn')?.addEventListener('click', showAddRoomModal);

    // Filter listeners
    document.getElementById('searchRooms')?.addEventListener('input', (e) => {
        window.renderRoomCards(e.target.value, document.getElementById('filterStatus').value);
    });
    document.getElementById('filterStatus')?.addEventListener('change', (e) => {
        window.renderRoomCards(document.getElementById('searchRooms').value, e.target.value);
    });
});

// 2. TABLE RENDERING
// 2. CARD RENDERING (Replaces Table)
// Table rendering logic removed as we moved to Grid View in room-card.js
window.renderRoomsTable = window.renderRoomCards; // Bridge for any legacy calls

window.updateRoomStats = function () {
    const total = window.rooms.length;
    const occupied = window.rooms.filter(r => r.status === 'Occupied').length;
    const available = window.rooms.filter(r => r.status === 'Available').length;
    const maintenance = window.rooms.filter(r => r.status === 'Maintenance').length;

    if (document.getElementById('statTotalRooms')) document.getElementById('statTotalRooms').textContent = total;
    if (document.getElementById('statOccupied')) document.getElementById('statOccupied').textContent = occupied;
    if (document.getElementById('statAvailable')) document.getElementById('statAvailable').textContent = available;
    if (document.getElementById('statMaintenance')) document.getElementById('statMaintenance').textContent = maintenance;
};

function updateBadge(badgeId, current, previous) {
    const badge = document.getElementById(badgeId);
    if (!badge) return;

    if (previous === 0 && current === 0) {
        badge.textContent = 'No change';
        return;
    }

    let percent = 0;
    if (previous === 0) {
        percent = 100; // From 0 to something is 100% increase effectively for display
    } else {
        percent = ((current - previous) / previous) * 100;
    }

    const absPercent = Math.abs(percent).toFixed(1);

    if (percent > 0) {
        badge.textContent = `Increased by ${absPercent}%`;
    } else if (percent < 0) {
        badge.textContent = `Decreased by ${absPercent}%`;
    } else {
        badge.textContent = `No change`;
    }
}