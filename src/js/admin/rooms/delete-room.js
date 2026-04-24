/**
 * delete-room.js
 * Logic for deleting a room.
 */

function normalizeRoomNumberValue(raw) {
    const text = String(raw ?? '').trim();
    if (!text) return '';

    const numeric = Number(text);
    if (Number.isFinite(numeric) && numeric > 0) return String(numeric);

    return text;
}

function getServerTimestampValue() {
    try {
        if (typeof firebase !== 'undefined' && firebase?.firestore?.FieldValue?.serverTimestamp) {
            return firebase.firestore.FieldValue.serverTimestamp();
        }
    } catch {
        // ignore - fall back to ISO timestamp
    }

    return new Date().toISOString();
}

function logRoomRecentActivity(entry) {
    if (typeof window.QuartoState?.recordAuditLog === 'function') {
        window.QuartoState.recordAuditLog(entry);
        return;
    }
    window.QuartoState?.pushAdminRecentActivity?.(entry);
}

function getRoomNumberFromMemory(roomId) {
    const idStr = String(roomId ?? '').trim();
    if (!idStr) return '';

    const rooms = Array.isArray(window.rooms) ? window.rooms : [];
    const match = rooms.find((room) => String(room?.id ?? '').trim() === idStr);
    if (!match) return '';

    return normalizeRoomNumberValue(match.roomNumber ?? match.number ?? '');
}

async function fetchRoomNumberFromFirestore(roomId) {
    const idStr = String(roomId ?? '').trim();
    if (!idStr || !window.db?.collection) return '';

    try {
        const snap = await window.db.collection('rooms').doc(idStr).get();
        if (!snap.exists) return '';
        const data = snap.data() || {};
        return normalizeRoomNumberValue(data.roomNumber ?? data.number ?? '');
    } catch (error) {
        console.warn('Could not fetch room number before delete:', error);
        return '';
    }
}

async function resolveRoomNumberForDelete(roomId) {
    const fromMemory = getRoomNumberFromMemory(roomId);
    if (fromMemory) return fromMemory;
    return fetchRoomNumberFromFirestore(roomId);
}

function updateTenantCachesForRoomUnassign(roomNumber) {
    const normalized = normalizeRoomNumberValue(roomNumber);
    if (!normalized) return 0;

    let updatedCount = 0;

    const clearRoomValue = (record) => {
        const recordRoom = normalizeRoomNumberValue(record?.room ?? record?.roomNumber ?? record?.roomNo ?? '');
        if (!recordRoom || recordRoom !== normalized) return record;
        updatedCount += 1;
        return { ...record, room: '', roomNumber: '', roomNo: '' };
    };

    try {
        const cachedTenantsRaw = JSON.parse(localStorage.getItem('quarto_tenants') || '[]');
        if (Array.isArray(cachedTenantsRaw)) {
            const next = cachedTenantsRaw.map(clearRoomValue);
            localStorage.setItem('quarto_tenants', JSON.stringify(next));
            if (window.QuartoState?.saveTenants) {
                window.QuartoState.saveTenants(next);
            }
            if (Array.isArray(window.tenants)) {
                window.tenants = window.tenants.map(clearRoomValue);
            }
            if (Array.isArray(window.roomTenants)) {
                window.roomTenants = window.roomTenants.map(clearRoomValue);
            }
        }
    } catch (error) {
        console.warn('Failed to update cached tenants after room delete:', error);
    }

    return updatedCount;
}

async function clearFirestoreTenantRoomAssignments(roomNumber) {
    const normalized = normalizeRoomNumberValue(roomNumber);
    if (!normalized || !window.db?.collection) return { managedUpdates: 0, tenantUpdates: 0 };

    const tenantCollection = window.db.collection('tenants');
    const managedCollection = window.db.collection('managed_tenants');
    const numericRoom = Number(normalized);
    const hasNumeric = Number.isFinite(numericRoom);

    const queries = [];
    const addQuery = (field, value) => {
        if (value === '' || value === null || value === undefined) return;
        queries.push(managedCollection.where(field, '==', value).limit(20).get());
    };

    // Handle both legacy and current room fields/types.
    ['room', 'roomNumber', 'roomNo'].forEach((field) => {
        addQuery(field, normalized);
        if (hasNumeric) addQuery(field, numericRoom);
    });

    let snaps = [];
    try {
        snaps = await Promise.all(queries);
    } catch (error) {
        console.warn('Failed querying tenants assigned to room:', error);
        return { managedUpdates: 0, tenantUpdates: 0 };
    }

    const managedDocsByPath = new Map();
    snaps.forEach((snap) => {
        (snap?.docs || []).forEach((doc) => {
            if (doc?.ref?.path) managedDocsByPath.set(doc.ref.path, doc);
        });
    });

    const managedDocs = [...managedDocsByPath.values()];
    if (managedDocs.length === 0) return { managedUpdates: 0, tenantUpdates: 0 };

    const timestamp = getServerTimestampValue();
    const managedPayload = { room: '', roomNumber: '', roomNo: '', updatedAt: timestamp };
    const tenantPayload = { room: '', roomNumber: '', roomNo: '', updatedAt: timestamp };

    const tenantUids = new Set();
    managedDocs.forEach((doc) => {
        const data = doc.data() || {};
        const uid = String(data?.uid || '').trim();
        if (uid) tenantUids.add(uid);
    });

    const managedWrites = managedDocs.map((doc) => ({ ref: doc.ref, payload: managedPayload, merge: true }));
    const tenantWrites = [...tenantUids].map((uid) => ({ ref: tenantCollection.doc(uid), payload: tenantPayload, merge: true }));

    const writes = [...managedWrites, ...tenantWrites];
    const chunkSize = 450;
    for (let start = 0; start < writes.length; start += chunkSize) {
        const batch = window.db.batch();
        writes.slice(start, start + chunkSize).forEach(({ ref, payload, merge }) => {
            batch.set(ref, payload, { merge });
        });
        await batch.commit();
    }

    return { managedUpdates: managedDocs.length, tenantUpdates: tenantUids.size };
}

async function performRoomDelete(id) {
    try {
        let activityRoomNumber = '';
        let activityUnassignedCount = 0;
        let successMessage = 'Room deleted successfully.';

        if (window.db) {
            const roomNumber = await resolveRoomNumberForDelete(id);
            const roomRef = window.db.collection('rooms').doc(String(id));
            activityRoomNumber = roomNumber;

            let managedUpdates = 0;
            let tenantUpdates = 0;

            if (roomNumber) {
                try {
                    const cleared = await clearFirestoreTenantRoomAssignments(roomNumber);
                    managedUpdates = cleared.managedUpdates || 0;
                    tenantUpdates = cleared.tenantUpdates || 0;
                    updateTenantCachesForRoomUnassign(roomNumber);
                } catch (error) {
                    console.error('Failed clearing tenant room assignments. Aborting room delete.', error);
                    if (window.showNotification) {
                        window.showNotification('Failed to unassign tenants from this room. Room was not deleted.', 'error');
                    }
                    return;
                }
            }

            await roomRef.delete();
            activityUnassignedCount = Math.max(managedUpdates, tenantUpdates);

            window.invalidateRoomsCache?.();
            window.QuartoDataStore?.invalidate?.('managed_tenants');
            window.QuartoDataStore?.invalidate?.('tenants');

            if (typeof window.removeRoomInMemory === 'function') {
                window.removeRoomInMemory(id);
            } else if (typeof window.refreshRoomsData === 'function') {
                await window.refreshRoomsData({ force: true, includeTenants: true });
            }

            if (roomNumber && (managedUpdates > 0 || tenantUpdates > 0)) {
                successMessage = `Room deleted. Unassigned ${managedUpdates} tenant record(s).`;
            }
        } else if (typeof window.removeRoomInMemory === 'function') {
            window.removeRoomInMemory(id);
        } else {
            let rooms = JSON.parse(localStorage.getItem('quarto_rooms')) || [];
            const deletedRoom = (Array.isArray(rooms) ? rooms : []).find((r) => String(r?.id) === String(id)) || null;
            const deletedRoomNumber = normalizeRoomNumberValue(deletedRoom?.roomNumber ?? deletedRoom?.number ?? '');
            activityRoomNumber = deletedRoomNumber;
            rooms = rooms.filter(r => String(r.id) !== String(id));
            localStorage.setItem('quarto_rooms', JSON.stringify(rooms));

            if (deletedRoomNumber) {
                updateTenantCachesForRoomUnassign(deletedRoomNumber);
            }

            if (window.renderRoomCards) {
                window.renderRoomCards();
            }
        }

        const roomLabel = activityRoomNumber || String(id);
        const unassignedPart = activityUnassignedCount > 0 ? ` and unassigned ${activityUnassignedCount} tenant record(s)` : '';
        logRoomRecentActivity({
            action: 'room_deleted',
            icon: '🗑️',
            summaryText: `Deleted Room ${roomLabel}${unassignedPart}`,
            details: activityUnassignedCount > 0
                ? `Deleted Room ${roomLabel} and cleared ${activityUnassignedCount} tenant assignment(s).`
                : `Deleted Room ${roomLabel}.`,
            targetType: 'room',
            targetId: String(id),
            targetLabel: `Room ${roomLabel}`,
            before: {
                roomNumber: activityRoomNumber || String(id),
                unassignedCount: activityUnassignedCount,
            },
            after: null,
        });

        if (window.showNotification) {
            window.showNotification(successMessage, 'success');
        }
    } catch (error) {
        console.error('Failed to delete room:', error);
        if (window.showNotification) window.showNotification('Failed to delete room.', 'error');
    }
}

window.deleteRoom = function (id) {
    const message = 'Are you sure you want to delete this room? Any tenants assigned to it will be unassigned. This action cannot be undone.';

    if (typeof window.showGlobalConfirmation === 'function') {
        window.showGlobalConfirmation('Delete Room', message, () => {
            performRoomDelete(id);
        });
        return;
    }

    if (typeof window.Modal === 'function') {
        const modal = new window.Modal({
            title: 'Delete Room',
            content: `<p style="margin:0;color:#374151;">${message}</p>`,
            width: 'small',
            confirmText: 'Delete',
            cancelText: 'Cancel',
            onConfirm: async (instance) => {
                await performRoomDelete(id);
                instance.close();
            }
        });
        modal.open();
        return;
    }

    // Final fallback if modal component is unavailable.
    performRoomDelete(id);
};
