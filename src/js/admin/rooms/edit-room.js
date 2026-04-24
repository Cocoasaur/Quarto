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

function getEditRoomServerTimestampValue() {
    try {
        if (typeof firebase !== 'undefined' && firebase?.firestore?.FieldValue?.serverTimestamp) {
            return firebase.firestore.FieldValue.serverTimestamp();
        }
    } catch {
        // ignore and fall back to ISO string
    }

    return new Date().toISOString();
}

function buildEditRoomTenantAssignmentPayload(roomValue) {
    const normalizedRoom = normalizeEditRoomNumberValue(roomValue);
    const numericRoom = Number(normalizedRoom);

    return {
        room: normalizedRoom,
        roomNumber: Number.isFinite(numericRoom) && numericRoom > 0 ? numericRoom : normalizedRoom,
        roomNo: normalizedRoom,
        updatedAt: getEditRoomServerTimestampValue()
    };
}

async function getManagedTenantDocsForRoomEditSync(roomValue) {
    const normalizedRoom = normalizeEditRoomNumberValue(roomValue);
    if (!normalizedRoom || !window.db?.collection) return [];

    const queryMap = new Map();
    const managedCollection = window.db.collection('managed_tenants');
    const numericRoom = Number(normalizedRoom);

    const addQuery = (field, value) => {
        if (value === '' || value === null || value === undefined) return;
        const queryKey = `${field}:${String(value)}`;
        if (queryMap.has(queryKey)) return;
        queryMap.set(queryKey, managedCollection.where(field, '==', value).limit(50).get());
    };

    ['room', 'roomNumber', 'roomNo'].forEach((field) => {
        addQuery(field, normalizedRoom);
        if (Number.isFinite(numericRoom) && numericRoom > 0) addQuery(field, numericRoom);
    });

    try {
        const snapshots = await Promise.all(queryMap.values());
        const docsByPath = new Map();

        snapshots.forEach((snap) => {
            (snap?.docs || []).forEach((doc) => {
                if (doc?.ref?.path) docsByPath.set(doc.ref.path, doc);
            });
        });

        return [...docsByPath.values()].filter((doc) => {
            const tenant = normalizeEditRoomTenantRecord(doc.data() || {}, doc.id);
            if (!isActiveEditRoomTenantAssignment(tenant)) return false;
            return normalizeEditRoomKey(getEditRoomTenantAssignedRoom(tenant)) === normalizeEditRoomKey(normalizedRoom);
        });
    } catch (error) {
        console.warn('Failed to query tenant room assignments during room edit sync.', error);
        return [];
    }
}

function updateEditRoomTenantCaches(previousRoomValue, nextRoomValue) {
    const previousRoom = normalizeEditRoomNumberValue(previousRoomValue);
    const nextRoom = normalizeEditRoomNumberValue(nextRoomValue);
    const previousKey = normalizeEditRoomKey(previousRoom);
    const nextKey = normalizeEditRoomKey(nextRoom);

    if (!previousKey || !nextKey || previousKey === nextKey) return 0;

    const updatedTenantKeys = new Set();
    const payload = buildEditRoomTenantAssignmentPayload(nextRoom);

    const applyRoomUpdate = (record, fallbackKey = '') => {
        const tenant = normalizeEditRoomTenantRecord(record, fallbackKey);
        if (!isActiveEditRoomTenantAssignment(tenant)) return record;
        if (normalizeEditRoomKey(getEditRoomTenantAssignedRoom(tenant)) !== previousKey) return record;

        const tenantKey = tenant._docId || tenant.uid || tenant.id || tenant.email || fallbackKey;
        if (tenantKey) updatedTenantKeys.add(String(tenantKey));

        return {
            ...(record || {}),
            room: payload.room,
            roomNumber: payload.roomNumber,
            roomNo: payload.roomNo
        };
    };

    try {
        const cachedTenantsRaw = JSON.parse(localStorage.getItem('quarto_tenants') || '[]');
        if (Array.isArray(cachedTenantsRaw)) {
            const nextCachedTenants = cachedTenantsRaw.map((record, index) => applyRoomUpdate(record, `cached-${index}`));
            localStorage.setItem('quarto_tenants', JSON.stringify(nextCachedTenants));

            if (window.QuartoState?.saveTenants) {
                window.QuartoState.saveTenants(nextCachedTenants);
            }
        }
    } catch (error) {
        console.warn('Failed updating cached tenant assignments after room edit.', error);
    }

    if (Array.isArray(window.tenants)) {
        window.tenants = window.tenants.map((record, index) => applyRoomUpdate(record, `memory-${index}`));
    }

    if (Array.isArray(window.roomTenants)) {
        window.roomTenants = window.roomTenants.map((record, index) => applyRoomUpdate(record, `room-memory-${index}`));
    }

    return updatedTenantKeys.size;
}

async function persistEditedRoomChange(roomId, updatedRoom, previousRoomValue, nextRoomValue) {
    if (!window.db?.collection) return { managedUpdates: 0, tenantUpdates: 0 };

    const roomRef = window.db.collection('rooms').doc(String(roomId));
    const roomPayload = {
        ...window.RoomsData.roomToFirestorePayload(updatedRoom),
        updatedAt: getEditRoomServerTimestampValue()
    };
    const previousKey = normalizeEditRoomKey(previousRoomValue);
    const nextKey = normalizeEditRoomKey(nextRoomValue);

    if (!previousKey || !nextKey || previousKey === nextKey) {
        await roomRef.set(roomPayload, { merge: true });
        return { managedUpdates: 0, tenantUpdates: 0 };
    }

    const managedDocs = await getManagedTenantDocsForRoomEditSync(previousRoomValue);
    const tenantPayload = buildEditRoomTenantAssignmentPayload(nextRoomValue);
    const tenantUids = new Set();

    managedDocs.forEach((doc) => {
        const data = doc.data() || {};
        const uid = String(data?.uid || '').trim();
        if (uid) tenantUids.add(uid);
    });

    const writes = [
        { ref: roomRef, payload: roomPayload, merge: true },
        ...managedDocs.map((doc) => ({ ref: doc.ref, payload: tenantPayload, merge: true })),
        ...[...tenantUids].map((uid) => ({ ref: window.db.collection('tenants').doc(uid), payload: tenantPayload, merge: true }))
    ];
    const chunkSize = 450;

    for (let start = 0; start < writes.length; start += chunkSize) {
        const batch = window.db.batch();
        writes.slice(start, start + chunkSize).forEach(({ ref, payload, merge }) => {
            batch.set(ref, payload, { merge });
        });
        await batch.commit();
    }

    return {
        managedUpdates: managedDocs.length,
        tenantUpdates: tenantUids.size
    };
}

function invalidateRoomEditCaches() {
    window.invalidateRoomsCache?.();
    window.QuartoDataStore?.invalidate?.('managed_tenants');
    window.QuartoDataStore?.invalidate?.('tenants');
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
    let isSubmitting = false;
    overlay.querySelector('#editRoomForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        if (isSubmitting) return;
        isSubmitting = true;

        const formData = new FormData(e.target);
        const roomNumber = window.RoomsData?.normalizeRoomNumber
            ? window.RoomsData.normalizeRoomNumber(formData.get('roomNumber'))
            : Number(formData.get('roomNumber'));

        if (!Number.isFinite(roomNumber) || roomNumber <= 0) {
            if (window.showNotification) window.showNotification('Room number must be a valid number.', 'error');
            isSubmitting = false;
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
            isSubmitting = false;
            return;
        }

        const selectedAmenities = [];
        overlay.querySelectorAll('input[name="amenities"]:checked').forEach(cb => {
            selectedAmenities.push(cb.value);
        });

        try {
            const currentRoomValue = normalizeEditRoomNumberValue(room.roomNumber || room.number || '');
            const nextRoomValue = normalizeEditRoomNumberValue(roomNumber);
            const roomNumberChanged = normalizeEditRoomKey(currentRoomValue) !== normalizeEditRoomKey(nextRoomValue);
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

	            if (window.db) {
                await persistEditedRoomChange(roomId, updatedRoom, currentRoomValue, nextRoomValue);
                if (roomNumberChanged) {
                    updateEditRoomTenantCaches(currentRoomValue, nextRoomValue);
                }

                invalidateRoomEditCaches();

                if (typeof window.upsertRoomInMemory === 'function') {
                    window.upsertRoomInMemory(updatedRoom, roomId);
                } else if (typeof window.refreshRoomsData === 'function') {
                    await window.refreshRoomsData({ force: true, includeTenants: true });
                }
            } else if (typeof window.upsertRoomInMemory === 'function') {
                if (roomNumberChanged) {
                    updateEditRoomTenantCaches(currentRoomValue, nextRoomValue);
                }
                window.upsertRoomInMemory(updatedRoom, roomId);
            } else {
                const cached = JSON.parse(localStorage.getItem('quarto_rooms') || '[]');
                const idx = cached.findIndex((r) => String(r.id) === String(roomId));
                if (idx >= 0) {
	                    cached[idx] = { ...cached[idx], ...updatedRoom, id: roomId };
	                    localStorage.setItem('quarto_rooms', JSON.stringify(cached));
	                }
                if (roomNumberChanged) {
                    updateEditRoomTenantCaches(currentRoomValue, nextRoomValue);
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
            if (window.showNotification) window.showNotification("Failed to update room. Please try again.", "error");
            isSubmitting = false;
        }
    });
};
