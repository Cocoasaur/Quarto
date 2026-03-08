/**
 * view-room-card.js
 * Logic for displaying the detailed "Room Details" modal.
 */

function normalizeRoomKeyForDetails(value) {
    return String(value || '').trim().toLowerCase();
}

function getTenantNameForDetails(tenant) {
    const fullName = String(tenant?.fullName || '').trim();
    if (fullName) return fullName;

    const firstName = String(tenant?.firstName || '').trim();
    const lastName = String(tenant?.lastName || '').trim();
    const composed = `${firstName} ${lastName}`.trim();
    if (composed) return composed;

    return String(tenant?.email || '').trim() || 'Unknown Tenant';
}

window.viewRoomDetails = function (roomId) {
    // 1. Fetch Data
    const rooms = Array.isArray(window.rooms) ? window.rooms : [];
    const tenants = (Array.isArray(window.roomTenants) && window.roomTenants.length > 0)
        ? window.roomTenants
        : (JSON.parse(localStorage.getItem('quarto_tenants')) || []);

    const room = rooms.find(r => String(r.id) === String(roomId));
    if (!room) {
        if (typeof window.showNotification === 'function') {
            window.showNotification('Room not found.', 'error');
        } else {
            console.log('Room not found.');
        }
        return;
    }

    // Filter tenants for this room
    // Assuming tenant.room matches room.number
    const roomNumberText = String(room.roomNumber || room.number || '');
    const roomKey = normalizeRoomKeyForDetails(roomNumberText);
    const roomTenants = tenants.filter((t) => {
        const tenantRoom = normalizeRoomKeyForDetails(t.room);
        const tenantStatus = String(t.status || t.paymentStatus || '').trim().toLowerCase();
        const isCurrentAssignment = tenantStatus !== 'past' && tenantStatus !== 'inactive' && tenantStatus !== 'deleted';
        return tenantRoom === roomKey && isCurrentAssignment;
    });

    // 2. Build HTML Components

    // Amenities HTML
    let amenitiesHtml = '';
    if (room.amenities && room.amenities.length > 0) {
        room.amenities.forEach(am => {
            amenitiesHtml += `<span class="amenity-tag">${am}</span>`;
        });
    } else {
        amenitiesHtml = '<div style="color: #6b7280; font-style: italic;">No amenities listed.</div>';
    }

    // Tenant List HTML
    let tenantListHtml = '';
    if (roomTenants.length === 0) {
        tenantListHtml = '<div class="no-tenants-msg">No active tenants.</div>';
    } else {
        roomTenants.forEach(t => {
            const statusValue = String(t.status || t.paymentStatus || 'active');
            const statusClass = statusValue.toLowerCase();
            const tenantName = getTenantNameForDetails(t);
            tenantListHtml += `
                <div class="tenant-detail-card">
                    <div class="tenant-card-header">
                        <span class="tenant-name">${tenantName}</span>
                        <span class="tenant-status ${statusClass}">${statusValue}</span>
                    </div>
                    <div class="tenant-info-grid">
                        <div class="tenant-label">Email Address:</div>
                        <div class="tenant-value">${t.email || '-'}</div>
                        <div class="tenant-label">Phone Number:</div>
                        <div class="tenant-value">${t.phone || '-'}</div>
                        <div class="tenant-label">Check-in:</div>
                        <div class="tenant-value">${t.checkin || '-'}</div>
                        <div class="tenant-label">Lease End:</div>
                        <div class="tenant-value">${t.leaseEnd || '-'}</div>
                    </div>
                </div>
            `;
        });
    }

    // Format Currency
    const monthlyRent = Number(room.rate || 0);
    const rentFormatted = monthlyRent.toLocaleString('en-PH', { style: 'currency', currency: 'PHP' });

    // Mock Maintenance Data (replace with real data if available later)
    const lastMaintenance = room.lastMaintenance || "11/06/2025";
    const nextInspection = room.nextInspection || "12/06/2025";

    const availability = String(room.availability || room.status || 'Vacant');
    const availabilityRaw = availability.toLowerCase();
    const statusClass = availabilityRaw === 'occupied'
        ? 'occupied'
        : (availabilityRaw === 'maintenance' ? 'maintenance' : 'available');
    const roomType = String(room.roomType || room.type || 'single').toLowerCase() === 'bedspacer' ? 'Bedspacer' : 'Single';

    const safeRoomId = String(room.id || '').replace(/'/g, "\\'");

    // Main Layout HTML
    const contentHtml = `
        <div class="room-details-grid">
            <!-- Left Column -->
            <div class="details-column">
                <!-- Room Info Card (Blue) -->
                <div class="info-card card-blue">
                    <div class="card-title">Room Information</div>
                    <div class="info-row">
                        <span class="info-label">Room Number:</span>
                        <span class="info-value">${roomNumberText}</span>
                    </div>
                    <div class="info-row">
                        <span class="info-label">Type:</span>
                        <span class="info-value">${roomType}</span>
                    </div>
                    <div class="info-row">
                        <span class="info-label">Floor:</span>
                        <span class="info-value">${room.floor || 'N/A'}</span>
                    </div>
                    <div class="info-row">
                        <span class="info-label">Monthly Rent:</span>
                        <span class="info-value green-text">${rentFormatted}</span>
                    </div>
                    <div class="info-row">
                        <span class="info-label">Status:</span>
                        <span class="status-pill ${statusClass}">${availability}</span>
                    </div>
                </div>

                <!-- Amenities Card (Purple) -->
                <div class="info-card card-purple">
                    <div class="card-title">Amenities</div>
                    <div class="amenities-container">
                        ${amenitiesHtml}
                    </div>
                </div>
            </div>

            <!-- Middle Column -->
            <div class="details-column middle-column">
                <!-- Tenants Card (Light Green) -->
                <div class="info-card card-light-green full-height">
                    <div class="card-title">Current Tenants (${roomTenants.length})</div>
                    <div class="tenant-list-scrollable">
                        ${tenantListHtml}
                    </div>
                </div>
            </div>

            <!-- Right Column -->
            <div class="details-column">
                <!-- Maintenance Card (Pink) -->
                <div class="info-card card-pink">
                    <div class="card-title">Maintenance Information</div>
                    <div class="info-row">
                        <span class="info-label">Last Maintenance:</span>
                        <span class="info-value">${lastMaintenance}</span>
                    </div>
                    <div class="info-row">
                        <span class="info-label">Next Inspection:</span>
                        <span class="info-value">${nextInspection}</span>
                    </div>
                </div>

                <!-- Quick Actions (Yellow) -->
                <div class="info-card card-yellow">
                    <div class="card-title">Quick Actions</div>
                    <div class="quick-actions-row">
                        <button class="action-btn btn-edit-details" onclick="editRoomFromDetails('${safeRoomId}')">
                            Edit Room Details
                        </button>
                    </div>
                </div>
            </div>
        </div>
    `;

    // 3. Open Modal
    const modal = new Modal({
        title: `Room Details - Room ${roomNumberText}`,
        content: contentHtml,
        width: 'large', // Need a wider modal for this layout
        showCloseButton: true,
        showFooter: false // No footer actions, buttons are inside
    });

    modal.open();

    // Wire up Edit Button Bridge
    window.editRoomFromDetails = function (id) {
        modal.close();
        if (window.editRoom) {
            window.editRoom(id);
        }
    };
};
