/**
 * edit-tenant.js
 * Edit tenant modal with readonly registration fields.
 */

const tenantState = window.QuartoState || null;

function escapeAttr(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function getRoomNumberValue(roomLike) {
    const direct = roomLike?.roomNumber ?? roomLike?.number ?? roomLike?.room ?? '';
    const numeric = Number(direct);
    if (Number.isFinite(numeric) && numeric > 0) return String(numeric);
    return String(direct || '').trim();
}

function getRoomOptionsFromCache() {
    const fromWindowRooms = Array.isArray(window.rooms) ? window.rooms : [];
    const fromLocalStorage = (() => {
        try {
            const parsed = JSON.parse(localStorage.getItem('quarto_rooms') || '[]');
            return Array.isArray(parsed) ? parsed : [];
        } catch {
            return [];
        }
    })();

    const merged = [...fromWindowRooms, ...fromLocalStorage];
    const unique = new Map();

    merged.forEach((room) => {
        const value = getRoomNumberValue(room);
        if (!value) return;
        if (!unique.has(value)) {
            unique.set(value, {
                value,
                availability: String(room?.availability ?? room?.status ?? '').trim()
            });
        }
    });

    return [...unique.values()];
}

async function getRoomOptions() {
    const fromFirestore = [];

    if (window.db?.collection) {
        try {
            const snapshot = await window.db.collection('rooms').get();
            snapshot.forEach((doc) => {
                const data = doc.data() || {};
                const value = getRoomNumberValue(data);
                if (!value) return;
                fromFirestore.push({
                    value,
                    availability: String(data?.availability ?? data?.status ?? '').trim()
                });
            });
        } catch (error) {
            console.warn('Failed to load rooms from Firestore for tenant edit dropdown.', error);
        }
    }

    const unique = new Map();
    [...fromFirestore, ...getRoomOptionsFromCache()].forEach((room) => {
        const key = String(room?.value || '').trim();
        if (!key || unique.has(key)) return;
        unique.set(key, room);
    });

    const options = [...unique.values()];
    options.sort((a, b) => {
        const aNum = Number(a.value);
        const bNum = Number(b.value);

        const aIsNum = Number.isFinite(aNum);
        const bIsNum = Number.isFinite(bNum);

        if (aIsNum && bIsNum) return aNum - bNum;
        if (aIsNum) return -1;
        if (bIsNum) return 1;
        return a.value.localeCompare(b.value);
    });

    return options;
}

async function populateRoomSelect(selectEl, selectedRoomValue) {
    if (!selectEl) return;

    const selected = String(selectedRoomValue || '').trim();
    selectEl.innerHTML = '<option value="">Select Room...</option>';
    selectEl.disabled = true;

    const roomOptions = await getRoomOptions();
    if (!document.body.contains(selectEl)) return;

    roomOptions.forEach((room) => {
        const rawAvailability = String(room?.availability || '').trim();
        const availability = rawAvailability
            ? `${rawAvailability.charAt(0).toUpperCase()}${rawAvailability.slice(1).toLowerCase()}`
            : '';
        const label = availability ? `${room.value} (${availability})` : room.value;
        const option = new Option(label, room.value, false, room.value === selected);
        selectEl.add(option);
    });

    if (selected && !roomOptions.some((room) => room.value === selected)) {
        const unknownOption = new Option(`${selected} (Current)`, selected, true, true);
        selectEl.add(unknownOption);
    }

    selectEl.value = selected;
    selectEl.disabled = false;
}

function calculateLeaseDurationDays(checkinDate, leaseEndDate) {
    if (!checkinDate || !leaseEndDate) return '';

    const checkin = new Date(checkinDate);
    const leaseEnd = new Date(leaseEndDate);

    if (Number.isNaN(checkin.getTime()) || Number.isNaN(leaseEnd.getTime())) {
        return '';
    }

    if (leaseEnd <= checkin) return '';

    const diffMs = leaseEnd - checkin;
    const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
    return `${diffDays} Days`;
}

function normalizeRoomKey(value) {
    return String(value || '').trim().toLowerCase();
}

function isCurrentTenantAssignment(tenant) {
    const status = String(tenant?.status || tenant?.paymentStatus || '').trim().toLowerCase();
    return status !== 'past' && status !== 'inactive' && status !== 'deleted';
}

function getServerTimestampValue() {
    if (typeof firebase !== 'undefined' && firebase?.firestore?.FieldValue?.serverTimestamp) {
        return firebase.firestore.FieldValue.serverTimestamp();
    }
    return new Date().toISOString();
}

function findRoomByNumber(roomValue) {
    const key = normalizeRoomKey(roomValue);
    if (!key) return null;

    const rooms = Array.isArray(window.rooms) ? window.rooms : [];
    return rooms.find((room) => normalizeRoomKey(getRoomNumberValue(room)) === key) || null;
}

async function updateRoomAvailability(roomValue, availabilityValue) {
    const roomRaw = String(roomValue || '').trim();
    const roomKey = normalizeRoomKey(roomRaw);
    if (!roomKey) return false;

    const availability = String(availabilityValue || '').trim().toLowerCase() === 'occupied'
        ? 'Occupied'
        : 'Vacant';

    const inMemoryRoom = findRoomByNumber(roomRaw);
    const payload = {
        availability,
        updatedAt: getServerTimestampValue()
    };

    if (window.db?.collection) {
        try {
            let updated = false;

            if (inMemoryRoom?.id) {
                await window.db.collection('rooms').doc(String(inMemoryRoom.id)).set(payload, { merge: true });
                updated = true;
            } else {
                const numericRoom = Number(roomRaw);
                const querySnapshots = [];

                if (Number.isFinite(numericRoom) && numericRoom > 0) {
                    querySnapshots.push(await window.db.collection('rooms').where('roomNumber', '==', numericRoom).limit(1).get());
                }

                querySnapshots.push(await window.db.collection('rooms').where('roomNumber', '==', roomRaw).limit(1).get());

                const matchedDoc = querySnapshots.find((snap) => !snap.empty)?.docs?.[0];
                if (matchedDoc?.ref) {
                    await matchedDoc.ref.set(payload, { merge: true });
                    updated = true;
                }
            }

            if (updated) {
                if (typeof window.refreshRoomsData === 'function') {
                    await window.refreshRoomsData();
                } else if (inMemoryRoom && typeof window.upsertRoomInMemory === 'function') {
                    window.upsertRoomInMemory({ ...inMemoryRoom, availability }, inMemoryRoom.id);
                }
                return true;
            }
        } catch (error) {
            console.warn(`Failed to update rooms availability for room ${roomKey}.`, error);
        }
    }

    if (inMemoryRoom && typeof window.upsertRoomInMemory === 'function') {
        window.upsertRoomInMemory({ ...inMemoryRoom, availability }, inMemoryRoom.id);
        return true;
    }

    return false;
}

async function syncRoomAvailabilityForTenantChange({ previousRoom, nextRoom, tenantId, tenants }) {
    const previousKey = normalizeRoomKey(previousRoom);
    const nextKey = normalizeRoomKey(nextRoom);

    if (nextKey) {
        await updateRoomAvailability(nextRoom, 'Occupied');
    }

    if (!previousKey || previousKey === nextKey) return;

    const stillAssigned = (tenants || []).some((tenant) => {
        if (String(tenant?.id || '') === String(tenantId || '')) return false;
        if (!isCurrentTenantAssignment(tenant)) return false;
        return normalizeRoomKey(tenant?.room) === previousKey;
    });

    if (!stillAssigned) {
        await updateRoomAvailability(previousRoom, 'Vacant');
    }
}

function toRentNumber(value, fallback = 0) {
    const parsed = Number(String(value ?? '').replace(/,/g, '').trim());
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;

    const fallbackParsed = Number(String(fallback ?? '').replace(/,/g, '').trim());
    if (Number.isFinite(fallbackParsed) && fallbackParsed >= 0) return fallbackParsed;

    return 0;
}

function buildTenantDisplayName(record) {
    const firstName = String(record?.firstName || '').trim();
    const lastName = String(record?.lastName || '').trim();
    const fullName = [firstName, lastName].filter(Boolean).join(' ').trim();
    return fullName || String(record?.fullName || record?.email || 'Tenant').trim() || 'Tenant';
}

function logTenantRoomRecentActivity({ tenant, previousRoom, nextRoom }) {
    if (!tenantState?.pushAdminRecentActivity) return false;

    const previous = String(previousRoom || '').trim();
    const next = String(nextRoom || '').trim();
    if (previous === next) return false;

    const tenantName = buildTenantDisplayName(tenant);

    if (!previous && next) {
        const entry = {
            action: 'tenant_room_assigned',
            icon: '🏠',
            summaryText: `Assigned ${tenantName} to Room ${next}`,
            details: `Assigned ${tenantName} to Room ${next}.`,
            targetType: 'tenant',
            targetId: String(tenant?.uid || tenant?.id || ''),
            targetLabel: tenantName,
            before: { room: previous },
            after: { room: next },
        };
        if (typeof tenantState?.recordAuditLog === 'function') tenantState.recordAuditLog(entry);
        else tenantState.pushAdminRecentActivity(entry);
        return true;
    }

    if (previous && !next) {
        const entry = {
            action: 'tenant_room_unassigned',
            icon: '🚪',
            summaryText: `Unassigned ${tenantName} from Room ${previous}`,
            details: `Unassigned ${tenantName} from Room ${previous}.`,
            targetType: 'tenant',
            targetId: String(tenant?.uid || tenant?.id || ''),
            targetLabel: tenantName,
            before: { room: previous },
            after: { room: next },
        };
        if (typeof tenantState?.recordAuditLog === 'function') tenantState.recordAuditLog(entry);
        else tenantState.pushAdminRecentActivity(entry);
        return true;
    }

    const entry = {
        action: 'tenant_room_moved',
        icon: '🔁',
        summaryText: `Moved ${tenantName} from Room ${previous} to Room ${next}`,
        details: `Moved ${tenantName} from Room ${previous} to Room ${next}.`,
        targetType: 'tenant',
        targetId: String(tenant?.uid || tenant?.id || ''),
        targetLabel: tenantName,
        before: { room: previous },
        after: { room: next },
    };
    if (typeof tenantState?.recordAuditLog === 'function') tenantState.recordAuditLog(entry);
    else tenantState.pushAdminRecentActivity(entry);
    return true;
}

async function resolveManagedTenantDocRef(tenantRecord) {
    if (!window.db?.collection) return null;

    const managedCollection = window.db.collection('managed_tenants');
    const directDocId = String(tenantRecord?._docId || '').trim();
    if (directDocId) {
        return managedCollection.doc(directDocId);
    }

    const tenantUid = String(tenantRecord?.uid || '').trim();
    if (tenantUid) {
        try {
            const byUidSnap = await managedCollection.where('uid', '==', tenantUid).limit(1).get();
            if (!byUidSnap.empty) return byUidSnap.docs[0].ref;
        } catch (error) {
            console.warn('Could not query managed_tenants by uid:', error);
        }
    }

    const tenantIdRaw = String(tenantRecord?.id || '').trim();
    const tenantIdNumeric = Number(tenantIdRaw);

    try {
        if (tenantIdRaw) {
            const byStringIdSnap = await managedCollection.where('id', '==', tenantIdRaw).limit(1).get();
            if (!byStringIdSnap.empty) return byStringIdSnap.docs[0].ref;
        }

        if (Number.isFinite(tenantIdNumeric)) {
            const byNumericIdSnap = await managedCollection.where('id', '==', tenantIdNumeric).limit(1).get();
            if (!byNumericIdSnap.empty) return byNumericIdSnap.docs[0].ref;
        }
    } catch (error) {
        console.warn('Could not query managed_tenants by id:', error);
    }

    const fallbackDocId = tenantUid || tenantIdRaw || String(Date.now());
    return managedCollection.doc(fallbackDocId);
}

async function persistTenantEditToFirestore(previousTenant, nextTenant) {
    if (!window.db?.collection) return;

    const updatedAt = getServerTimestampValue();
    const rent = toRentNumber(nextTenant?.rent, previousTenant?.rent);
    const room = String(nextTenant?.room || '').trim();
    const checkin = String(nextTenant?.checkin || nextTenant?.checkIn || '').trim();
    const leaseEnd = String(nextTenant?.leaseEnd || '').trim();
    const duration = String(nextTenant?.duration || '').trim();

    const managedPayload = {
        room,
        checkin,
        checkIn: checkin,
        leaseEnd,
        duration,
        rent,
        updatedAt
    };

    const managedRef = await resolveManagedTenantDocRef(previousTenant);
    if (managedRef) {
        await managedRef.set(managedPayload, { merge: true });
    }

    const tenantUid = String(previousTenant?.uid || '').trim();
    if (tenantUid) {
        const tenantPayload = {
            room,
            checkin,
            checkIn: checkin,
            leaseEnd,
            duration,
            rent,
            updatedAt
        };
        await window.db.collection('tenants').doc(tenantUid).set(tenantPayload, { merge: true });
    }

    if (managedRef) {
        nextTenant._docId = managedRef.id;
    }
}

async function saveEditedTenant(updatedTenant) {
    const tenants = tenantState?.getTenants ? tenantState.getTenants() : (JSON.parse(localStorage.getItem('quarto_tenants')) || []);
    const index = tenants.findIndex(item => String(item.id) === String(updatedTenant.id));
    if (index < 0) return false;

    const originalTenant = { ...tenants[index] };
    const previousRoom = String(originalTenant?.room || '').trim();
    const safeCheckin = String(updatedTenant?.checkin || updatedTenant?.checkIn || '').trim();
    const safeRent = toRentNumber(updatedTenant?.rent, originalTenant?.rent);

    const nextTenant = {
        ...originalTenant,
        room: String(updatedTenant?.room || '').trim(),
        checkin: safeCheckin,
        checkIn: safeCheckin,
        leaseEnd: String(updatedTenant?.leaseEnd || '').trim(),
        duration: String(updatedTenant?.duration || '').trim(),
        rent: safeRent
    };

    tenants[index] = nextTenant;
    tenantState?.saveTenants?.(tenants);
    window.tenants = tenants;

    try {
        await persistTenantEditToFirestore(originalTenant, nextTenant);

        await syncRoomAvailabilityForTenantChange({
            previousRoom,
            nextRoom: nextTenant.room,
            tenantId: nextTenant.id,
            tenants
        });

        syncTenantStatusToPayments(nextTenant);

        tenantState?.saveTenants?.(tenants);
        window.tenants = tenants;
    } catch (error) {
        tenants[index] = originalTenant;
        tenantState?.saveTenants?.(tenants);
        window.tenants = tenants;
        throw error;
    }

    if (typeof window.reloadTenantsTable === 'function') {
        await window.reloadTenantsTable();
    } else if (typeof window.renderTenantsTable === 'function') {
        window.renderTenantsTable();
    }

    const roomActivityLogged = logTenantRoomRecentActivity({
        tenant: nextTenant,
        previousRoom,
        nextRoom: nextTenant.room
    });

    if (!roomActivityLogged && tenantState?.pushAdminRecentActivity) {
        const auditEntry = {
            action: 'tenant_updated',
            icon: '✏️',
            summaryText: `Updated tenant ${buildTenantDisplayName(nextTenant)}`,
            details: `Updated tenant lease, room, or rent details for ${buildTenantDisplayName(nextTenant)}.`,
            targetType: 'tenant',
            targetId: String(nextTenant.uid || nextTenant.id || ''),
            targetLabel: buildTenantDisplayName(nextTenant),
            before: originalTenant,
            after: nextTenant,
        };
        if (typeof tenantState?.recordAuditLog === 'function') tenantState.recordAuditLog(auditEntry);
        else tenantState.pushAdminRecentActivity(auditEntry);
    }

    if (typeof window.showNotification === 'function') {
        window.showNotification('Tenant updated successfully!', 'success');
    }

    return true;
}

function syncTenantStatusToPayments(tenant) {
    // Payment and charge lifecycle are now derived from charge balances (V2).
    // Keep this hook as a non-mutating compatibility point for existing edit flow.
    void tenant;
}

window.openEditTenantModal = function (tenantData) {
    const tenantCheckin = String(tenantData?.checkin || tenantData?.checkIn || '').trim();
    const tenantRent = toRentNumber(tenantData?.rent, 0);

    const formHtml = `
        <form id="editTenantForm" autocomplete="off" class="tenant-edit-form">
            <div class="modal-form-section">
                <div class="read-only-note">Filled in by tenant during registration.</div>

                <div class="modal-form-row">
                    <div class="modal-form-group">
                        <label>First Name</label>
                        <input type="text" value="${escapeAttr(tenantData.firstName || '')}" readonly class="read-only-field" aria-readonly="true">
                    </div>
                    <div class="modal-form-group">
                        <label>Last Name</label>
                        <input type="text" value="${escapeAttr(tenantData.lastName || '')}" readonly class="read-only-field" aria-readonly="true">
                    </div>
                </div>

                <div class="modal-form-group">
                    <label>Email Address</label>
                    <input type="email" value="${escapeAttr(tenantData.email || '')}" readonly class="read-only-field" aria-readonly="true">
                </div>

                <div class="modal-form-group">
                    <label>Phone Number</label>
                    <input type="text" value="${escapeAttr(tenantData.phone || '')}" readonly class="read-only-field" aria-readonly="true">
                </div>

                <div class="modal-form-row">
                    <div class="modal-form-group">
                        <label>Room Number</label>
                        <select name="room" id="editRoomInput" aria-label="Room Number">
                            <option value="">Loading rooms...</option>
                        </select>
                    </div>
                    <div class="modal-form-group">
                        <label>Check-in Date</label>
                        <input type="date" name="checkin" id="editCheckinDate" value="${escapeAttr(tenantCheckin)}">
                    </div>
                </div>

                <div class="modal-form-row">
                    <div class="modal-form-group">
                        <label>Lease End <span class="optional-note">(Optional)</span></label>
                        <input type="date" name="leaseEnd" id="editLeaseEndDate" value="${escapeAttr(tenantData.leaseEnd || '')}">
                    </div>
                    <div class="modal-form-group">
                        <label>Lease Duration</label>
                        <input type="text" name="duration" id="editLeaseDuration" value="${escapeAttr(tenantData.duration || '')}" placeholder="[(Days)]" readonly class="read-only-field" aria-readonly="true">
                    </div>
                </div>

                <div class="modal-form-row">
                    <div class="modal-form-group">
                        <label>Monthly Rent</label>
                        <input type="number" name="rent" id="editRentInput" min="0" step="0.01" value="${escapeAttr(tenantRent)}" placeholder="0.00">
                    </div>
                </div>
            </div>
        </form>
    `;

    const modal = new Modal({
        title: 'Edit Tenant',
        content: formHtml,
        width: 'medium',
        confirmText: 'Save Changes',
        cancelText: 'Cancel',
        onConfirm: () => {
            const form = document.getElementById('editTenantForm');
            if (form) form.requestSubmit();
        }
    });

    modal.open();

    const overlay = modal.overlay;
    const roomSelect = overlay.querySelector('#editRoomInput');
    const checkinInput = overlay.querySelector('#editCheckinDate');
    const leaseEndInput = overlay.querySelector('#editLeaseEndDate');
    const durationInput = overlay.querySelector('#editLeaseDuration');

    populateRoomSelect(roomSelect, tenantData?.room);

    function refreshDuration() {
        const nextDuration = calculateLeaseDurationDays(checkinInput?.value, leaseEndInput?.value);
        if (durationInput) durationInput.value = nextDuration;
    }

    checkinInput?.addEventListener('change', refreshDuration);
    leaseEndInput?.addEventListener('change', refreshDuration);

    const form = overlay.querySelector('#editTenantForm');
    form?.addEventListener('submit', async (event) => {
        event.preventDefault();

        const formData = new FormData(form);
        const room = String(formData.get('room') || '').trim();
        const checkin = String(formData.get('checkin') || '').trim();
        const leaseEnd = String(formData.get('leaseEnd') || '').trim();
        const rent = toRentNumber(formData.get('rent'), tenantData?.rent);
        const duration = calculateLeaseDurationDays(checkin, leaseEnd);

        if (leaseEnd && checkin && !duration) {
            if (typeof window.showNotification === 'function') {
                window.showNotification('Lease end must be after check-in date.', 'error');
            }
            return;
        }

        try {
            const didSave = await saveEditedTenant({
                id: tenantData.id,
                room,
                checkin,
                leaseEnd,
                duration,
                rent
            });

            if (didSave) {
                modal.close();
            } else if (typeof window.showNotification === 'function') {
                window.showNotification('Tenant update failed: tenant record not found.', 'error');
            }
        } catch (error) {
            console.error('Failed to save tenant changes:', error);
            if (typeof window.showNotification === 'function') {
                window.showNotification('Failed to save tenant changes.', 'error');
            }
        }
    });
};

window.editTenant = function (row) {
    const tenantId = row?.getAttribute('data-id');
    const tenantList = window.tenants || (tenantState?.getTenants ? tenantState.getTenants() : []);
    const tenantData = tenantList.find((item) => {
        const rowId = String(tenantId || '').trim();
        return String(item?.id || '').trim() === rowId
            || String(item?._docId || '').trim() === rowId
            || String(item?.uid || '').trim() === rowId;
    });
    if (tenantData) {
        window.openEditTenantModal(tenantData);
    }
};
