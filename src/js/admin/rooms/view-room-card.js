/**
 * view-room-card.js
 * Logic for displaying the detailed "Room Details" modal.
 */

window.viewRoomDetails = function (roomId) {
    // 1. Fetch Data
    const rooms = JSON.parse(localStorage.getItem('quarto_rooms')) || [];
    const tenants = JSON.parse(localStorage.getItem('quarto_tenants')) || [];

    const room = rooms.find(r => r.id == roomId);
    if (!room) {
        alert("Room not found.");
        return;
    }

    // Filter tenants for this room
    // Assuming tenant.room matches room.number
    const roomTenants = tenants.filter(t => t.room === room.number && t.status !== 'Past'); // Show Active/Overdue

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
            const statusClass = t.status ? t.status.toLowerCase() : 'active';
            tenantListHtml += `
                <div class="tenant-detail-card">
                    <div class="tenant-card-header">
                        <span class="tenant-name">${t.fullName}</span>
                        <span class="tenant-status ${statusClass}">${t.status}</span>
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
    const rentFormatted = parseFloat(room.rate).toLocaleString('en-PH', { style: 'currency', currency: 'PHP' });

    // Mock Maintenance Data (replace with real data if available later)
    const lastMaintenance = room.lastMaintenance || "11/06/2025";
    const nextInspection = room.nextInspection || "12/06/2025";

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
                        <span class="info-value">${room.number}</span>
                    </div>
                    <div class="info-row">
                        <span class="info-label">Type:</span>
                        <span class="info-value">${room.type}</span>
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
                        <span class="status-pill ${room.status.toLowerCase()}">${room.status}</span>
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
                        <button class="action-btn btn-edit-details" onclick="editRoomFromDetails(${room.id})">
                            Edit Room Details
                        </button>
                        <button class="action-btn btn-schedule-maintenance">
                            Schedule Maintenance
                        </button>
                    </div>
                </div>
            </div>
        </div>
    `;

    // 3. Open Modal
    const modal = new Modal({
        title: `Room Details - Room ${room.number}`,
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
