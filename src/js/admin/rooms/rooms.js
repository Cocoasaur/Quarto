/**
 * rooms.js
 * Rooms source of truth:
 * - Firestore collection: rooms
 * - Local cache fallback: localStorage quarto_rooms
 */

(function () {
    const ROOMS_COLLECTION = 'rooms';
    const ROOMS_CACHE_KEY = 'quarto_rooms';
    let roomsRefreshPromise = null;
    let manualRefreshPromise = null;

    window.rooms = [];

    function normalizeAvailability(value) {
        const raw = String(value || '').trim().toLowerCase();
        if (raw === 'occupied') return 'Occupied';
        if (raw === 'maintenance') return 'Maintenance';
        if (raw === 'vacant' || raw === 'available') return 'Vacant';
        return 'Vacant';
    }

    function normalizeRoomType(value) {
        const raw = String(value || '').trim().toLowerCase();
        if (raw === 'bedspacer' || raw === 'bed spacer') return 'bedspacer';
        return 'single';
    }

    function roomTypeToDisplay(value) {
        return normalizeRoomType(value) === 'bedspacer' ? 'Bedspacer' : 'Single';
    }

    function normalizeRoomNumber(value) {
        const numeric = Number(value);
        if (Number.isFinite(numeric) && numeric > 0) return numeric;

        const digitsOnly = String(value || '').replace(/[^\d]/g, '');
        if (!digitsOnly) return 0;

        const parsed = Number(digitsOnly);
        return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    }

    function normalizeRoomRecord(data, id) {
        const roomNumber = normalizeRoomNumber(data?.roomNumber ?? data?.number);
        const roomType = normalizeRoomType(data?.roomType ?? data?.type);
        const availability = normalizeAvailability(data?.availability ?? data?.status);
        const amenities = Array.isArray(data?.amenities)
            ? data.amenities.map((item) => String(item || '').trim()).filter(Boolean)
            : [];

        const safeId = String(id || data?.id || Date.now()).trim();

        return {
            id: safeId,
            roomNumber,
            roomType,
            floor: String(data?.floor || '').trim(),
            amenities,
            availability,

            // Legacy aliases used by existing cards/details scripts
            number: String(roomNumber),
            type: roomTypeToDisplay(roomType),
            status: availability
        };
    }

    function roomToFirestorePayload(room) {
        return {
            roomNumber: normalizeRoomNumber(room?.roomNumber ?? room?.number),
            roomType: normalizeRoomType(room?.roomType ?? room?.type),
            floor: String(room?.floor || '').trim(),
            amenities: Array.isArray(room?.amenities)
                ? room.amenities.map((item) => String(item || '').trim()).filter(Boolean)
                : [],
            availability: normalizeAvailability(room?.availability ?? room?.status),
            updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        };
    }

    function setCachedRooms(rooms) {
        try {
            const payload = (rooms || []).map((room) => ({
                id: room.id,
                roomNumber: room.roomNumber,
                roomType: room.roomType,
                floor: room.floor,
                amenities: room.amenities,
                availability: room.availability,
                // Backward-compatible aliases for existing readers (e.g., dashboard stats).
                number: String(room.roomNumber),
                type: roomTypeToDisplay(room.roomType),
                status: room.availability
            }));
            localStorage.setItem(ROOMS_CACHE_KEY, JSON.stringify(payload));
        } catch (error) {
            console.warn('Failed to cache rooms locally:', error);
        }
    }

    function getCachedRooms() {
        try {
            const cached = JSON.parse(localStorage.getItem(ROOMS_CACHE_KEY) || '[]');
            if (!Array.isArray(cached)) return [];
            return cached.map((room) => normalizeRoomRecord(room, room.id));
        } catch (error) {
            console.warn('Failed to parse room cache:', error);
            return [];
        }
    }

    function sortRoomsByNumber(rooms) {
        rooms.sort((a, b) => {
            const aNum = Number(a?.roomNumber || 0);
            const bNum = Number(b?.roomNumber || 0);
            if (aNum === bNum) {
                return String(a?.id || '').localeCompare(String(b?.id || ''));
            }
            return aNum - bNum;
        });
    }

    function getActiveSearchTerm() {
        return String(document.getElementById('searchRooms')?.value || '');
    }

    function getActiveFilterStatus() {
        return String(document.getElementById('filterStatus')?.value || 'all');
    }

    function renderRoomsUI() {
        if (typeof window.renderRoomCards === 'function') {
            window.renderRoomCards(getActiveSearchTerm(), getActiveFilterStatus());
        }
        if (typeof window.updateRealStats === 'function') {
            window.updateRealStats(window.rooms);
        }
    }

    function invalidateRoomsCache() {
        window.QuartoDataStore?.invalidate?.(ROOMS_COLLECTION);
    }

    function setRefreshButtonState(isLoading) {
        const refreshBtn = document.getElementById('refreshRoomsBtn');
        if (!refreshBtn) return;

        refreshBtn.disabled = Boolean(isLoading);
        refreshBtn.classList.toggle('spinning', Boolean(isLoading));
        refreshBtn.classList.toggle('is-loading', Boolean(isLoading));
        refreshBtn.textContent = isLoading ? 'Refreshing...' : 'Refresh';
    }

    async function loadRoomsFromFirestore(options = {}) {
        if (!window.db) return false;

        try {
            const force = Boolean(options?.force);
            const ds = window.QuartoDataStore;
            let loadedRooms = [];

            if (force) {
                invalidateRoomsCache();
            }

            if (ds?.fetchWithTTL) {
                const rows = await ds.fetchWithTTL(ROOMS_COLLECTION);
                loadedRooms = (rows || []).map((row) => normalizeRoomRecord(row, row.id));
            } else {
                const snapshot = await window.db.collection(ROOMS_COLLECTION).orderBy('roomNumber', 'asc').limit(20).get();
                loadedRooms = snapshot.docs.map((doc) => normalizeRoomRecord(doc.data(), doc.id));
            }

            sortRoomsByNumber(loadedRooms);
            window.rooms = loadedRooms;
            setCachedRooms(loadedRooms);
            return true;
        } catch (error) {
            console.error('Failed to load rooms from Firestore:', error);
            return false;
        }
    }

    async function refreshRoomsData(options = {}) {
        if (roomsRefreshPromise) return roomsRefreshPromise;

        roomsRefreshPromise = (async () => {
            const loadedFromFirestore = await loadRoomsFromFirestore(options);
            if (!loadedFromFirestore) {
                window.rooms = getCachedRooms();
                sortRoomsByNumber(window.rooms);
            }

            if (options?.includeTenants && typeof window.refreshRoomTenants === 'function') {
                await window.refreshRoomTenants({ force: Boolean(options?.force) });
            }

            renderRoomsUI();
            return window.rooms;
        })();

        try {
            return await roomsRefreshPromise;
        } finally {
            roomsRefreshPromise = null;
        }
    }

    window.RoomsData = {
        collection: ROOMS_COLLECTION,
        normalizeAvailability,
        normalizeRoomType,
        roomTypeToDisplay,
        normalizeRoomNumber,
        normalizeRoomRecord,
        roomToFirestorePayload,
        setCachedRooms,
        getCachedRooms
    };

    window.invalidateRoomsCache = invalidateRoomsCache;
    window.refreshRoomsData = refreshRoomsData;
    window.refreshRooms = async function () {
        if (manualRefreshPromise) return manualRefreshPromise;

        manualRefreshPromise = (async () => {
            setRefreshButtonState(true);
            try {
                if (roomsRefreshPromise) {
                    await roomsRefreshPromise;
                }
                await refreshRoomsData({ force: true, includeTenants: true });
            } catch (error) {
                console.error('Failed to refresh rooms data:', error);
                if (typeof window.showNotification === 'function') {
                    window.showNotification('Could not refresh rooms right now.', 'error');
                }
            } finally {
                setRefreshButtonState(false);
            }
        })();

        try {
            return await manualRefreshPromise;
        } finally {
            manualRefreshPromise = null;
        }
    };
    window.renderRoomsTable = function () {
        renderRoomsUI();
    };

    window.upsertRoomInMemory = function (roomLike, roomId) {
        const normalized = normalizeRoomRecord(roomLike, roomId || roomLike?.id);
        const idx = window.rooms.findIndex((room) => String(room.id) === String(normalized.id));
        if (idx === -1) {
            window.rooms.push(normalized);
        } else {
            window.rooms[idx] = normalized;
        }
        sortRoomsByNumber(window.rooms);
        setCachedRooms(window.rooms);
        renderRoomsUI();
        return normalized;
    };

    window.removeRoomInMemory = function (roomId) {
        window.rooms = window.rooms.filter((room) => String(room.id) !== String(roomId));
        setCachedRooms(window.rooms);
        renderRoomsUI();
    };

    document.addEventListener('DOMContentLoaded', () => {
        document.getElementById('addRoomBtn')?.addEventListener('click', window.showAddRoomModal);
        document.getElementById('refreshRoomsBtn')?.addEventListener('click', () => {
            void window.refreshRooms();
        });

        document.getElementById('searchRooms')?.addEventListener('input', () => {
            renderRoomsUI();
        });

        document.getElementById('filterStatus')?.addEventListener('change', () => {
            renderRoomsUI();
        });

        refreshRoomsData({ includeTenants: true });
    });
})();
