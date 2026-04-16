/**
 * edit-room.js
 * Logic for the "Edit Room" modal.
 */

function normalizeEditRoomNumberValue(raw) {
    const text = String(raw ?? '').trim();
    if (!text) return '';

    const numeric = Number(text);
    if (Number.isFinite(numeric) && numeric > 0) return String(numeric);

    return text;
}

function normalizeEditRoomKey(value) {
    return normalizeEditRoomNumberValue(value).toLowerCase();
}

function normalizeEditRoomType(value) {
    if (window.RoomsData?.normalizeRoomType) {
        return window.RoomsData.normalizeRoomType(value);
    }

    const raw = String(value || '').trim().toLowerCase();
    return raw === 'bedspacer' || raw === 'bed spacer' ? 'bedspacer' : 'single';
}

function isActiveEditRoomTenantAssignment(tenant) {
    const status = String(tenant?.status || tenant?.paymentStatus || '').trim().toLowerCase();
    return status !== 'past' && status !== 'inactive' && status !== 'deleted';
}

function getEditRoomTenantAssignedRoom(tenant) {
    return normalizeEditRoomNumberValue(
        tenant?.room ?? tenant?.roomNumber ?? tenant?.roomNo ?? ''
    );
}

function normalizeEditRoomTenantRecord(raw, fallbackId = '') {
    return {
        ...(raw || {}),
        _docId: String(raw?._docId || fallbackId || '').trim(),
        uid: String(raw?.uid || '').trim(),
        id: String(raw?.id || '').trim(),
        email: String(raw?.email || '').trim().toLowerCase(),
        room: getEditRoomTenantAssignedRoom(raw),
        status: String(raw?.status || raw?.paymentStatus || '').trim().toLowerCase()
    };
}

function getCachedEditRoomTenants() {
    const sources = [];

    if (Array.isArray(window.roomTenants)) sources.push(...window.roomTenants);
    if (Array.isArray(window.tenants)) sources.push(...window.tenants);

    if (typeof window.QuartoState?.getTenants === 'function') {
        const stateTenants = window.QuartoState.getTenants();
        if (Array.isArray(stateTenants)) sources.push(...stateTenants);
    }

    try {
        const cached = JSON.parse(localStorage.getItem('quarto_tenants') || '[]');
        if (Array.isArray(cached)) sources.push(...cached);
    } catch {
        // Ignore localStorage parse errors and rely on in-memory data.
    }

    const deduped = new Map();

    sources.forEach((tenant, index) => {
        const normalized = normalizeEditRoomTenantRecord(tenant, `cached-${index}`);
        const key = normalized._docId || normalized.uid || normalized.id || normalized.email || `tenant-${index}`;
        if (!deduped.has(key)) deduped.set(key, normalized);
    });

    return [...deduped.values()];
}

async function getActiveTenantsAssignedToEditRoom(roomValues = []) {
    const normalizedRoomValues = [...new Set(
        (Array.isArray(roomValues) ? roomValues : [])
            .map((value) => normalizeEditRoomNumberValue(value))
            .filter(Boolean)
    )];
    const roomKeys = new Set(normalizedRoomValues.map((value) => normalizeEditRoomKey(value)).filter(Boolean));

    if (roomKeys.size === 0) return [];

    if (window.db?.collection) {
        const queryMap = new Map();
        const managedCollection = window.db.collection('managed_tenants');
        const addQuery = (field, value) => {
            if (value === '' || value === null || value === undefined) return;
            const queryKey = `${field}:${String(value)}`;
            if (queryMap.has(queryKey)) return;
            queryMap.set(queryKey, managedCollection.where(field, '==', value).limit(20).get());
        };

        normalizedRoomValues.forEach((roomValue) => {
            const numericRoom = Number(roomValue);
            ['room', 'roomNumber', 'roomNo'].forEach((field) => {
                addQuery(field, roomValue);
                if (Number.isFinite(numericRoom) && numericRoom > 0) addQuery(field, numericRoom);
            });
        });

        try {
            const snapshots = await Promise.all(queryMap.values());
            const docsByPath = new Map();

            snapshots.forEach((snap) => {
                (snap?.docs || []).forEach((doc) => {
                    if (doc?.ref?.path) docsByPath.set(doc.ref.path, doc);
                });
            });

            return [...docsByPath.values()]
                .map((doc) => normalizeEditRoomTenantRecord(doc.data() || {}, doc.id))
                .filter((tenant) => {
                    if (!isActiveEditRoomTenantAssignment(tenant)) return false;
                    return roomKeys.has(normalizeEditRoomKey(getEditRoomTenantAssignedRoom(tenant)));
                });
        } catch (error) {
            console.warn('Failed to load active tenants for room edit status sync.', error);
        }
    }

    return getCachedEditRoomTenants().filter((tenant) => {
        if (!isActiveEditRoomTenantAssignment(tenant)) return false;
        return roomKeys.has(normalizeEditRoomKey(getEditRoomTenantAssignedRoom(tenant)));
    });
}

window.editRoom = function (roomId) {
    function logRecentActivity(entry) {
        if (typeof window.QuartoState?.recordAuditLog === 'function') {
            window.QuartoState.recordAuditLog(entry);
            return;
        }
        window.QuartoState?.pushAdminRecentActivity?.(entry);
    }

    const rooms = Array.isArray(window.rooms) ? window.rooms : [];
    const room = rooms.find(r => String(r.id) === String(roomId));

    if (!room) {
        console.error("Room not found for editing:", roomId);
        if (window.showNotification) window.showNotification("Could not find room to edit.", "error");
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
                        <input type="number" name="roomNumber" value="${room.roomNumber || room.number || ''}" min="1" step="1" required>
                    </div>
                    <div class="modal-form-group">
                        <label>Room Type</label>
                        <select name="roomType" required>
                            <option value="single" ${String(room.roomType || room.type || '').toLowerCase() === 'single' ? 'selected' : ''}>Single</option>
                            <option value="bedspacer" ${String(room.roomType || room.type || '').toLowerCase() === 'bedspacer' ? 'selected' : ''}>Bedspacer</option>
                        </select>
                    </div>
                </div>

                <!-- Row 2 -->
                <div class="modal-form-row">
                    <div class="modal-form-group">
                        <label>Floor</label>
                        <input type="text" name="floor" value="${room.floor || ''}" required>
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

                <!-- Status -->
                <div class="modal-form-group">
                    <label>Status</label>
                    <select name="availability" required>
                        <option value="Vacant" ${String(room.availability || room.status || '').toLowerCase() === 'vacant' ? 'selected' : ''}>Vacant</option>
                        <option value="Occupied" ${String(room.availability || room.status || '').toLowerCase() === 'occupied' ? 'selected' : ''}>Occupied</option>
                        <option value="Maintenance" ${String(room.availability || room.status || '').toLowerCase() === 'maintenance' ? 'selected' : ''}>Maintenance</option>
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
    overlay.querySelector('#editRoomForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const formData = new FormData(e.target);
        const roomNumber = window.RoomsData?.normalizeRoomNumber
            ? window.RoomsData.normalizeRoomNumber(formData.get('roomNumber'))
            : Number(formData.get('roomNumber'));

        if (!Number.isFinite(roomNumber) || roomNumber <= 0) {
            if (window.showNotification) window.showNotification('Room number must be a valid number.', 'error');
            return;
        }

        // VALIDATION: Check if room number is changed to one that already exists
        const existingRooms = Array.isArray(window.rooms) ? window.rooms : [];
        const isDuplicate = existingRooms.some(r =>
            String(r.id) !== String(roomId) && Number(r.roomNumber) === Number(roomNumber)
        );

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
            roomInput.addEventListener('input', function () {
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

        const currentRoomValue = normalizeEditRoomNumberValue(room.roomNumber || room.number || '');
        const nextRoomValue = normalizeEditRoomNumberValue(roomNumber);
        const roomType = normalizeEditRoomType(formData.get('roomType') || 'single');
        const selectedAvailability = window.RoomsData?.normalizeAvailability
            ? window.RoomsData.normalizeAvailability(formData.get('availability'))
            : String(formData.get('availability') || 'Vacant').trim();
        const activeAssignedTenants = await getActiveTenantsAssignedToEditRoom([currentRoomValue, nextRoomValue]);
        const effectiveAvailability = roomType === 'single' && activeAssignedTenants.length > 0
            ? 'Occupied'
            : selectedAvailability;

        const updatedRoom = {
            ...room,
            roomNumber,
            roomType,
            floor: String(formData.get('floor') || '').trim(),
            availability: effectiveAvailability,
            amenities: selectedAmenities
        };

	        try {
	            if (window.db) {
                await window.db.collection('rooms').doc(String(roomId)).set({
                    ...window.RoomsData.roomToFirestorePayload(updatedRoom),
                    updatedAt: firebase.firestore.FieldValue.serverTimestamp()
                }, { merge: true });

                if (typeof window.refreshRoomsData === 'function') {
                    await window.refreshRoomsData();
                } else if (typeof window.upsertRoomInMemory === 'function') {
                    window.upsertRoomInMemory(updatedRoom, roomId);
                }
            } else if (typeof window.upsertRoomInMemory === 'function') {
                window.upsertRoomInMemory(updatedRoom, roomId);
            } else {
                const cached = JSON.parse(localStorage.getItem('quarto_rooms') || '[]');
                const idx = cached.findIndex((r) => String(r.id) === String(roomId));
                if (idx >= 0) {
	                    cached[idx] = { ...cached[idx], ...updatedRoom, id: roomId };
	                    localStorage.setItem('quarto_rooms', JSON.stringify(cached));
	                }
	            }

                const previousRoomNumber = String(room.roomNumber || room.number || roomId).trim();
                const nextRoomNumber = String(updatedRoom.roomNumber || roomId).trim();
                const roomLabel = previousRoomNumber && previousRoomNumber !== nextRoomNumber
                    ? `Room ${previousRoomNumber} to Room ${nextRoomNumber}`
                    : `Room ${nextRoomNumber}`;
                logRecentActivity({
                    action: 'room_updated',
                    icon: '🛠️',
                    summaryText: `Updated ${roomLabel} (${updatedRoom.availability})`,
                    details: `Updated ${roomLabel} and set status to ${updatedRoom.availability}.`,
                    targetType: 'room',
                    targetId: String(roomId),
                    targetLabel: `Room ${nextRoomNumber}`,
                    before: {
                        roomNumber: room.roomNumber,
                        roomType: room.roomType,
                        floor: room.floor,
                        amenities: room.amenities,
                        availability: room.availability,
                    },
                    after: updatedRoom,
                });

	            modal.close();
	            if (window.showNotification) window.showNotification("Room updated successfully!", "success");
        } catch (error) {
            console.error('Failed to update room:', error);
            if (window.showNotification) window.showNotification("Failed to update room. Check Firestore rules.", "error");
        }
    });
};
