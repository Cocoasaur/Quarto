/**
 * add-room.js
 * Logic for the "Add New Room" modal and its amenities management.
 */

window.showAddRoomModal = function () {
    function logRecentActivity(entry) {
        if (typeof window.QuartoState?.recordAuditLog === 'function') {
            window.QuartoState.recordAuditLog(entry);
            return;
        }
        window.QuartoState?.pushAdminRecentActivity?.(entry);
    }

    // 1. Load available amenities from localStorage or use defaults
    let availableAmenities = JSON.parse(localStorage.getItem('quarto_amenities')) || [
        'AC', 'Gym Access', 'Parking', 'Balcony',
        'Shared Kitchen', 'WiFi', 'Furnished', 'Security',
        'Laundry', 'Study Area', 'Private Bath', 'Cable TV'
    ];

    // Build the form HTML
    const formHtml = `
        <form id="addRoomForm" autocomplete="off">
            <div class="modal-form-section">
                <!-- Row 1 -->
                <div class="modal-form-row">
                    <div class="modal-form-group">
                        <label>Room Number</label>
                        <input type="number" name="roomNumber" placeholder="Room No. (e.g., 101)" min="1" step="1" required>
                    </div>
                    <div class="modal-form-group">
                        <label>Room Type</label>
                        <select name="roomType" required>
                            <option value="single">Single</option>
                            <option value="bedspacer">Bedspacer</option>
                        </select>
                    </div>
                </div>

                <!-- Row 2 -->
                <div class="modal-form-row">
                    <div class="modal-form-group">
                        <label>Floor</label>
                        <input type="text" name="floor" placeholder="Floor (e.g., 1st Floor)" required>
                    </div>
                </div>

                <!-- Amenities Section -->
                <div class="amenities-section-header">
                    <label>Amenities</label>
                    <button type="button" class="btn-icon-small" id="editAmenitiesBtn" title="Edit Amenities List">
                        Manage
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

                <!-- Status -->
                <div class="modal-form-group">
                    <label>Status</label>
                    <select name="availability" required>
                        <option value="Vacant">Vacant</option>
                        <option value="Occupied">Occupied</option>
                        <option value="Maintenance">Maintenance</option>
                    </select>
                </div>
            </div>
        </form>
    `;

    // 2. Create and Open Modal
    const modal = new Modal({
        title: 'Add New Room',
        content: formHtml,
        width: 'medium', // Use standard width
        showCloseButton: false, // Design shows no X in header (image 2)
        confirmText: 'Add Room',
        cancelText: 'Cancel',
        onConfirm: () => {
            document.getElementById('addRoomForm').requestSubmit();
        }
    });

    modal.open();
    const overlay = modal.overlay;

    // 3. Render Amenities Checkboxes Function
    const renderAmenities = () => {
        const grid = overlay.querySelector('#amenitiesGrid');
        grid.innerHTML = '';
        availableAmenities.forEach(amenity => {
            const label = document.createElement('label');
            label.className = 'amenity-checkbox-item';
            label.innerHTML = `
                <input type="checkbox" name="amenities" value="${amenity}">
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


    // 5. Handle "Edit Amenities" Click
    overlay.querySelector('#editAmenitiesBtn').addEventListener('click', () => {
        showAmenitiesManagerModal(availableAmenities, (updatedList) => {
            availableAmenities = updatedList;
            localStorage.setItem('quarto_amenities', JSON.stringify(availableAmenities));
            renderAmenities(); // Re-render checkboxes in main modal
            updateSelectedDisplay(); // Clear or re-validate selected
        });
    });


    // 6. Form Submission
    let isSubmitting = false;
    overlay.querySelector('#addRoomForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        if (isSubmitting) return;
        isSubmitting = true;
        const formData = new FormData(e.target);

        // Collect checked amenities
        const selectedAmenities = [];
        overlay.querySelectorAll('input[name="amenities"]:checked').forEach(cb => {
            selectedAmenities.push(cb.value);
        });

        const roomNumber = window.RoomsData?.normalizeRoomNumber
            ? window.RoomsData.normalizeRoomNumber(formData.get('roomNumber'))
            : Number(formData.get('roomNumber'));

        if (!Number.isFinite(roomNumber) || roomNumber <= 0) {
            if (window.showNotification) window.showNotification('Room number must be a valid number.', 'error');
            isSubmitting = false;
            return;
        }

        // VALIDATION: Check if room already exists
        const existingRooms = Array.isArray(window.rooms) ? window.rooms : [];
        const isDuplicate = existingRooms.some(r => Number(r.roomNumber) === Number(roomNumber));

        if (isDuplicate) {
            const roomInput = overlay.querySelector('input[name="roomNumber"]');

            // Apply Error Styling
            roomInput.classList.add('input-error');

            // Check for existing error message
            let errorMsg = roomInput.nextElementSibling;
            if (!errorMsg || !errorMsg.classList.contains('input-error-message')) {
                errorMsg = document.createElement('span');
                errorMsg.className = 'input-error-message';
                errorMsg.textContent = `Room ${roomNumber} already exists!`;
                roomInput.parentNode.appendChild(errorMsg);
            }

            // Remove error on input
            roomInput.addEventListener('input', function () {
                this.classList.remove('input-error');
                const msg = this.parentNode.querySelector('.input-error-message');
                if (msg) msg.remove();
            }, { once: true });

            isSubmitting = false;
            return; // Stop submission
        }

        const roomPayload = {
            roomNumber,
            roomType: String(formData.get('roomType') || 'single').trim().toLowerCase(),
            floor: String(formData.get('floor') || '').trim(),
            amenities: selectedAmenities,
            availability: window.RoomsData?.normalizeAvailability
                ? window.RoomsData.normalizeAvailability(formData.get('availability'))
                : String(formData.get('availability') || 'Vacant').trim()
        };

	        try {
	            if (window.db) {
                const now = firebase.firestore.FieldValue.serverTimestamp();
                const ref = window.db.collection('rooms').doc();
                await ref.set({
                    ...roomPayload,
                    createdAt: now,
                    updatedAt: now
                });

                window.invalidateRoomsCache?.();

                if (typeof window.upsertRoomInMemory === 'function') {
                    window.upsertRoomInMemory(roomPayload, ref.id);
                } else if (typeof window.refreshRoomsData === 'function') {
                    await window.refreshRoomsData({ force: true });
                }
            } else if (typeof window.upsertRoomInMemory === 'function') {
                window.upsertRoomInMemory(roomPayload, Date.now());
            } else {
	                const rooms = JSON.parse(localStorage.getItem('quarto_rooms') || '[]');
	                rooms.push({ ...roomPayload, id: Date.now() });
	                localStorage.setItem('quarto_rooms', JSON.stringify(rooms));
	            }

                logRecentActivity({
                    action: 'room_added',
                    icon: '🚪',
                    summaryText: `Added Room ${roomPayload.roomNumber} (${roomPayload.availability})`,
                    details: `Added Room ${roomPayload.roomNumber} on ${roomPayload.floor || 'unspecified floor'} with ${roomPayload.availability} status.`,
                    targetType: 'room',
                    targetId: String(roomPayload.roomNumber),
                    targetLabel: `Room ${roomPayload.roomNumber}`,
                    before: null,
                    after: roomPayload,
                });

	            modal.close();
	            if (window.showNotification) window.showNotification("Room added successfully!", "success");
        } catch (error) {
            console.error('Failed to add room:', error);
            if (window.showNotification) window.showNotification('Failed to add room. Please try again.', 'error');
            isSubmitting = false;
        }
    });
};


/**
 * Inner Modal: Amenities Manager
 * Allows adding/removing global amenity options.
 */
function showAmenitiesManagerModal(currentList, onSave) {
    let tempList = [...currentList]; // Working copy

    const contentHtml = `
        <div class="amenities-manager-body">
            <div class="modal-form-group">
                <label>Add Amenities</label>
                <input type="text" id="newAmenityInput" placeholder="Amenities">
            </div>
            
            <div class="amenities-tags-grid" id="managerTagsGrid">
                <!-- Tags generated here -->
            </div>
        </div>
    `;

    const managerModal = new Modal({
        title: 'Amenities',
        content: contentHtml,
        width: 'small',
        showFooter: true,
        cancelText: 'Close'
    });

    managerModal.open();
    // Increase z-index to be above the Add Room modal
    managerModal.overlay.style.zIndex = '10010';

    const renderTags = () => {
        const grid = managerModal.overlay.querySelector('#managerTagsGrid');
        grid.innerHTML = '';
        tempList.forEach((amenity, index) => {
            const tag = document.createElement('div');
            tag.className = 'amenity-manage-tag';
            tag.innerHTML = `
                <span>${amenity}</span>
                <span class="remove-tag-btn" data-index="${index}">✕</span>
            `;
            grid.appendChild(tag);
        });

        // Bind remove events
        managerModal.overlay.querySelectorAll('.remove-tag-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const idx = parseInt(e.target.dataset.index);
                tempList.splice(idx, 1);
                renderTags();
            });
        });
    };

    renderTags();

    // Input Enter Listener
    const input = managerModal.overlay.querySelector('#newAmenityInput');
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            const val = input.value.trim();
            if (val && !tempList.includes(val)) {
                tempList.push(val);
                input.value = '';
                renderTags();
            }
        }
    });


    const originalCloseBtn = managerModal.overlay.querySelector('.close-action');
    const newCloseBtn = originalCloseBtn.cloneNode(true);
    originalCloseBtn.parentNode.replaceChild(newCloseBtn, originalCloseBtn);

    const attemptClose = () => {
        // Compare changes
        const isChanged = JSON.stringify(tempList) !== JSON.stringify(currentList);

        if (isChanged) {
            // Show Confirmation Modal (Image 3)
            showSaveConfirmation(
                // On Don't Save
                () => {
                    managerModal.close();
                },
                // On Save Changes
                () => {
                    onSave(tempList);
                    managerModal.close();
                }
            );
        } else {
            managerModal.close();
        }
    };

    newCloseBtn.addEventListener('click', attemptClose);

}

function showSaveConfirmation(onDontSave, onSave) {
    // This matches Image 3 exactly
    const content = `
        <div style="text-align: left; padding: 10px 0;">
            <p style="font-size: 1.1rem; color: #1f2937;">Do you want to save changes?</p>
        </div>
        <div style="display: flex; gap: 10px; justify-content: flex-end; margin-top: 20px;">
            <button id="btnDontSave" style="
                background-color: #dc2626; 
                color: white; 
                border: none; 
                padding: 10px 20px; 
                border-radius: 6px; 
                font-weight: 600; 
                cursor: pointer;">
                Don't Save
            </button>
            <button id="btnSaveChanges" style="
                background-color: #4ade80; 
                color: white; /* Image buttons look solid */
                border: none; 
                padding: 10px 20px; 
                border-radius: 6px; 
                font-weight: 600; 
                background-color: #22c55e; /* Green-500 equivalent */
                cursor: pointer;">
                Save Changes
            </button>
        </div>
    `;

    const confirmModal = new Modal({
        title: 'Confirmation',
        content: content,
        width: 'small',
        showCloseButton: false, // Image seemingly has no close button in header, standard modal does.
        showFooter: false // Custom footer buttons in content
    });

    confirmModal.open();
    confirmModal.overlay.style.zIndex = '10020'; // Highest

    confirmModal.overlay.querySelector('#btnDontSave').addEventListener('click', () => {
        confirmModal.close();
        onDontSave();
    });

    confirmModal.overlay.querySelector('#btnSaveChanges').addEventListener('click', () => {
        confirmModal.close();
        onSave();
    });
}

window.showAmenitiesManagerModal = showAmenitiesManagerModal;
