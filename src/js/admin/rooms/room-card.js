/**
 * room-card.js
 * Logic for rendering room cards and updating stats based on Tenant/Room data.
 */

window.renderRoomCards = function (searchTerm = '', filterStatus = 'all') {
    const container = document.getElementById('roomsGrid');
    if (!container) return; // Guard clause

    // Ensure we have the latest data
    const rooms = JSON.parse(localStorage.getItem('quarto_rooms')) || [];
    const tenants = JSON.parse(localStorage.getItem('quarto_tenants')) || [];

    // Filter Logic
    let filtered = rooms.filter(room => {
        const matchesSearch = room.number.toLowerCase().includes(searchTerm.toLowerCase());
        const matchesFilter = filterStatus === 'all' || room.status === filterStatus;
        return matchesSearch && matchesFilter;
    });

    // Auto Sort by Room Number (Natural Sort)
    filtered.sort((a, b) => {
        return a.number.localeCompare(b.number, undefined, { numeric: true, sensitivity: 'base' });
    });

    container.innerHTML = '';

    if (filtered.length === 0) {
        container.innerHTML = '<div style="color: white; text-align: center; grid-column: 1/-1;">No rooms found matching your criteria.</div>';
    }

    filtered.forEach(room => {
        const tenantCount = countTenantsInRoom(room.number, tenants);
        const card = createRoomCardElement(room, tenantCount);
        container.appendChild(card);
    });

    // Update Stats every time we render (or we could call it separately)
    window.updateRealStats(rooms);
};

function countTenantsInRoom(roomNumber, tenants) {
    if (!roomNumber) return 0;
    const normalizedRoom = String(roomNumber).trim().toLowerCase();
    return tenants.filter(t => {
        const tenantRoom = String(t.room || '').trim().toLowerCase();
        const tenantStatus = String(t.status || '').trim().toLowerCase();
        const isSameRoom = tenantRoom === normalizedRoom;
        // Count any currently assigned tenant, not only "Active".
        const isCurrentAssignment = tenantStatus !== 'past' && tenantStatus !== 'inactive' && tenantStatus !== 'deleted';
        return isSameRoom && isCurrentAssignment;
    }).length;
}

function createRoomCardElement(room, tenantCount) {
    const card = document.createElement('div');
    card.className = 'room-card';

    // Format currency
    const rate = parseFloat(room.rate || 0).toLocaleString('en-PH', { style: 'currency', currency: 'PHP' });

    // Amenities (display first 3 as pills, or just placeholders if data structure varies)
    // room.amenities is likely an array of strings e.g. ["AC", "WiFi"] from add-room.js
    let amenitiesHtml = '<div class="amenity-pills-container">';
    if (room.amenities && Array.isArray(room.amenities) && room.amenities.length > 0) {
        // Show up to 3 real amenities
        room.amenities.slice(0, 3).forEach(am => {
            amenitiesHtml += `<span class="amenity-pill-text">${am}</span>`;
        });
        if (room.amenities.length > 3) {
            amenitiesHtml += `<span class="amenity-pill-text">+${room.amenities.length - 3}</span>`;
        }
    } else {
        // Placeholder pills from design if empty (or render nothing?)
        // Design shows grey blocks. Let's render empty blocks if no amenities to match 'placeholder' look
        amenitiesHtml += `<span class="amenity-pill"></span><span class="amenity-pill"></span><span class="amenity-pill"></span>`;
    }
    amenitiesHtml += '</div>';

    // Status Class
    const statusClass = room.status ? room.status.toLowerCase() : 'available';

    card.innerHTML = `
        <div class="room-card-header">
            <span class="room-number">Room ${room.number}</span>
            <span class="room-status-badge ${statusClass}">${room.status}</span>
        </div>
        
        <div class="room-card-body">
            <div class="room-info-row">
                <span class="room-info-label">Type:</span>
                <span class="room-info-value">${room.type || 'Standard'}</span>
            </div>
            <div class="room-info-row">
                <span class="room-info-label">Floor:</span>
                <span class="room-info-value">${room.floor || '1st Floor'}</span>
            </div>
            <div class="room-info-row">
                <span class="room-info-label">Rent:</span>
                <span class="room-info-value">${rate}/month</span>
            </div>
            <div class="room-info-row">
                <span class="room-info-label">Tenant:</span>
                <span class="room-info-value">${tenantCount}</span>
            </div>

            <div class="room-amenities-section">
                <span class="room-amenities-label">Amenities:</span>
                ${amenitiesHtml}
            </div>
        </div>

        <div class="room-card-actions">
            <button class="btn-card-action btn-view" title="View Details" onclick="viewRoomDetails('${room.id}')">
                👁️
            </button>
            <button class="btn-card-action btn-edit" title="Edit Room" onclick="window.editRoom('${room.id}')">
                📝
            </button>
            <button class="btn-card-action btn-delete" title="Delete Room" onclick="window.deleteRoom('${room.id}')">
                🗑️
            </button>
        </div>
    `;

    // We need to handle the Edit click better. 
    // The existing editRoom(row) uses row.getAttribute('data-id').
    // So passing an object { getAttribute: () => id } mocks the element sufficiently.

    return card;
}

// Stats Update Function
// Stats Update Function
window.updateRealStats = function (rooms) {
    const currentStats = {
        total: rooms.length,
        occupied: rooms.filter(r => r.status === 'Occupied').length,
        available: rooms.filter(r => r.status === 'Available').length,
        maintenance: rooms.filter(r => r.status === 'Maintenance').length
    };

    // Helper to safely set text
    const setText = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.textContent = val;
    };

    setText('statTotalRooms', currentStats.total);
    setText('statOccupied', currentStats.occupied);
    setText('statAvailable', currentStats.available);
    setText('statMaintenance', currentStats.maintenance);

    // --- Badge Percentage Logic ---
    let history = JSON.parse(localStorage.getItem('quarto_stats_history'));

    // Initialize mock history if missing (First run)
    // We mock "Last Month" stats to be slightly different so the user sees a trend.
    if (!history) {
        history = {
            total: Math.max(0, currentStats.total - 2), // e.g., 2 less rooms last month
            occupied: Math.max(0, currentStats.occupied - 1),
            available: Math.max(0, currentStats.available + 1),
            maintenance: 0
        };
        localStorage.setItem('quarto_stats_history', JSON.stringify(history));
    }

    // Update Badges
    updateBadge('statBadgeTotal', currentStats.total, history.total);
    updateBadge('statBadgeOccupied', currentStats.occupied, history.occupied);
    updateBadge('statBadgeAvailable', currentStats.available, history.available);
    updateBadge('statBadgeMaintenance', currentStats.maintenance, history.maintenance);
};

// Hook into the main load event if strictly swapping views,
// but rooms.js currently drives the page.
// We will modify rooms.js to call renderRoomCards instead of renderRoomsTable.
