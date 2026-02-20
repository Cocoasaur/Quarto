/**
 * edit-room.js
 * Logic for the "Edit Room" modal.
 */

window.editRoom = function (roomId) {
    const rooms = window.rooms || JSON.parse(localStorage.getItem('quarto_rooms')) || [];
    const room = rooms.find(r => r.id == roomId);

    if (!room) {
        console.error("Room not found for editing:", roomId);
        if(window.showNotification) window.showNotification("Could not find room to edit.", "error");
        return;
    }

    // 1. Load available amenities from localStorage or use defaults
    let availableAmenities = JSON.parse(localStorage.getItem('quarto_amenities')) || [
        'AC', 'Gym Access', 'Parking', 'Balcony',
        'Shared Kitchen', 'WiFi', 'Furnished', 'Security',
        'Laundry', 'Study Area', 'Private Bath', 'Cable TV'
    ];

    // Build the form HTML
    const formHtml = `
        <form id="editRoomForm" autocomplete="off">
            <div class="modal-form-section">
                <!-- Row 1 -->
                <div class="modal-form-row">
                    <div class="modal-form-group">
                        <label>Room Number</label>
                        <input type="text" name="roomNumber" value="${room.number}" required>
                    </div>
                    <div class="modal-form-group">
                        <label>Room Type</label>
                        <select name="roomType" required>
                            <option value="Single" ${room.type === 'Single' ? 'selected' : ''}>Single</option>
                            <option value="Double" ${room.type === 'Double' ? 'selected' : ''}>Double</option>
                            <option value="Shared" ${room.type === 'Shared' ? 'selected' : ''}>Shared</option>
                            <option value="Suite" ${room.type === 'Suite' ? 'selected' : ''}>Suite</option>
                        </select>
                    </div>
                </div>

                <!-- Row 2 -->
                <div class="modal-form-row">
                    <div class="modal-form-group">
                        <label>Floor</label>
                        <input type="text" name="floor" value="${room.floor || ''}" required>
                    </div>
                    <div class="modal-form-group">
                        <label>Monthly Rent (auto decimal)</label>
                        <div class="input-with-prefix">
                            <span class="input-prefix">₱</span>
                            <input type="number" name="monthlyRent" value="${room.rate}" step="0.01" required>
                        </div>
                    </div>
                </div>

                <!-- Amenities Section -->
                <div class="amenities-section-header">
                    <label>Amenities</label>
                    <button type="button" class="btn-icon-small" id="editAmenitiesBtn" title="Edit Amenities List">
                        ✏️
                    </button>
                </div>

                <div class="amenities-checkbox-grid" id="amenitiesGrid">
                    <!-- Checkboxes generated dynamically -->
                </div>

                <div class="selected-amenities-area">
                    <label>Selected Amenities:</label>
                    <div class="selected-amenities-tags" id="selectedAmenitiesDisplay">
                        <!-- Blue badges appear here -->
                    </div>
                </div>

                <!-- Availability -->
                <div class="modal-form-group">
                    <label>Status</label>
                    <select name="status" required>
                        <option value="Available" ${room.status === 'Available' ? 'selected' : ''}>Available</option>
                        <option value="Occupied" ${room.status === 'Occupied' ? 'selected' : ''}>Occupied</option>
                        <option value="Maintenance" ${room.status === 'Maintenance' ? 'selected' : ''}>Maintenance</option>
                    </select>
                </div>
            </div>
        </form>
    `;

    // 2. Create and Open Modal
    const modal = new Modal({
        title: 'Edit Room',
        content: formHtml,
        width: 'medium',
        confirmText: 'Save Changes',
        cancelText: 'Cancel',
        onConfirm: () => {
            document.getElementById('editRoomForm').requestSubmit();
        }
    });

    modal.open();
    const overlay = modal.overlay;

    // 3. Render Amenities Checkboxes and pre-select them
    const renderAmenities = () => {
        const grid = overlay.querySelector('#amenitiesGrid');
        grid.innerHTML = '';
        availableAmenities.forEach(amenity => {
            const isChecked = room.amenities && room.amenities.includes(amenity);
            const label = document.createElement('label');
            label.className = 'amenity-checkbox-item';
            label.innerHTML = `
                <input type="checkbox" name="amenities" value="${amenity}" ${isChecked ? 'checked' : ''}>
                <span>${amenity}</span>
            `;
            grid.appendChild(label);
        });
        bindCheckboxEvents();
    };

    // 4. Update Selected Amenities Display Function
    const updateSelectedDisplay = () => {
        const display = overlay.querySelector('#selectedAmenitiesDisplay');
        const checkboxes = overlay.querySelectorAll('input[name="amenities"]:checked');
        display.innerHTML = '';

        checkboxes.forEach(cb => {
            const tag = document.createElement('span');
            tag.className = 'amenity-badge-blue';
            tag.textContent = cb.value;
            display.appendChild(tag);
        });
    };

    const bindCheckboxEvents = () => {
        const checkboxes = overlay.querySelectorAll('input[name="amenities"]');
        checkboxes.forEach(cb => {
            cb.addEventListener('change', updateSelectedDisplay);
        });
    };

    // Initial Render
    renderAmenities();
    updateSelectedDisplay();

    // 5. Handle "Edit Amenities" Click (reusing logic from add-room.js)
    if (window.showAmenitiesManagerModal) {
        overlay.querySelector('#editAmenitiesBtn').addEventListener('click', () => {
            showAmenitiesManagerModal(availableAmenities, (updatedList) => {
                availableAmenities = updatedList;
                localStorage.setItem('quarto_amenities', JSON.stringify(availableAmenities));
                renderAmenities();
                updateSelectedDisplay();
            });
        });
    }

    // 6. Form Submission
    overlay.querySelector('#editRoomForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const formData = new FormData(e.target);
        const roomNumber = formData.get('roomNumber').trim();

        // VALIDATION: Check if room number is changed to one that already exists
        const existingRooms = window.rooms || JSON.parse(localStorage.getItem('quarto_rooms')) || [];
        const isDuplicate = existingRooms.some(r => r.id != roomId && r.number.toLowerCase() === roomNumber.toLowerCase());

        if (isDuplicate) {
            const roomInput = overlay.querySelector('input[name="roomNumber"]');
            roomInput.classList.add('input-error');
            let errorMsg = roomInput.nextElementSibling;
            if (!errorMsg || !errorMsg.classList.contains('input-error-message')) {
                errorMsg = document.createElement('span');
                errorMsg.className = 'input-error-message';
                errorMsg.textContent = `Room ${roomNumber} already exists!`;
                roomInput.parentNode.appendChild(errorMsg);
            }
            roomInput.addEventListener('input', function() {
                this.classList.remove('input-error');
                const msg = this.parentNode.querySelector('.input-error-message');
                if (msg) msg.remove();
            }, { once: true });
            return;
        }

        const selectedAmenities = [];
        overlay.querySelectorAll('input[name="amenities"]:checked').forEach(cb => {
            selectedAmenities.push(cb.value);
        });

        const updatedRoom = {
            ...room, // Preserve other properties like ID
            number: roomNumber,
            type: formData.get('roomType'),
            floor: formData.get('floor'),
            rate: formData.get('monthlyRent'),
            status: formData.get('status'),
            amenities: selectedAmenities,
            capacity: room.capacity || 1 // Preserve capacity or default
        };
        
        // Find index and update
        const idx = window.rooms.findIndex(r => r.id == roomId);
        if (idx !== -1) {
            window.rooms[idx] = updatedRoom;
            localStorage.setItem('quarto_rooms', JSON.stringify(window.rooms));
            if (window.renderRoomCards) window.renderRoomCards();
            if (window.updateRealStats) window.updateRealStats(window.rooms);
        }

        modal.close();
        if (window.showNotification) window.showNotification("Room updated successfully!", "success");
    });
};
