/**
 * room-card.js
 * Renders room cards and room stats.
 */

(function () {
    const TENANTS_COLLECTION = 'managed_tenants';
    const TENANTS_CACHE_KEY = 'quarto_tenants';
    let tenantLoadPromise = null;
    let latestRenderRequest = 0;
    window.roomTenants = Array.isArray(window.roomTenants) ? window.roomTenants : [];

    function availabilityToClass(value) {
        const raw = String(value || '').trim().toLowerCase();
        if (raw === 'occupied') return 'occupied';
        if (raw === 'maintenance') return 'maintenance';
        return 'available';
    }

    function roomTypeToDisplay(value) {
        const raw = String(value || '').trim().toLowerCase();
        return raw === 'bedspacer' ? 'Bedspacer' : 'Single';
    }

    function normalizeAvailability(value) {
        const raw = String(value || '').trim().toLowerCase();
        if (raw === 'occupied') return 'Occupied';
        if (raw === 'maintenance') return 'Maintenance';
        return 'Vacant';
    }

    function getRoomNumberText(value) {
        const roomNumber = Number(value);
        if (Number.isFinite(roomNumber) && roomNumber > 0) {
            return String(roomNumber);
        }
        return String(value || '').trim() || 'N/A';
    }

    function normalizeRoomKey(value) {
        return String(value || '').trim().toLowerCase();
    }

    function normalizeTenantRecord(raw, fallbackId = '') {
        return {
            ...raw,
            _docId: String(raw?._docId || fallbackId || '').trim(),
            room: String(raw?.room ?? raw?.roomNumber ?? '').trim(),
            status: String(raw?.status || raw?.paymentStatus || '').trim(),
            firstName: String(raw?.firstName || '').trim(),
            lastName: String(raw?.lastName || '').trim(),
            fullName: String(raw?.fullName || '').trim(),
            email: String(raw?.email || '').trim()
        };
    }

    function getCachedRoomTenants() {
        try {
            const parsed = JSON.parse(localStorage.getItem(TENANTS_CACHE_KEY) || '[]');
            if (!Array.isArray(parsed)) return [];
            return parsed.map((tenant, idx) => normalizeTenantRecord(tenant, String(idx)));
        } catch {
            return [];
        }
    }

    function setCachedRoomTenants(tenants) {
        try {
            localStorage.setItem(TENANTS_CACHE_KEY, JSON.stringify(Array.isArray(tenants) ? tenants : []));
        } catch (error) {
            console.warn('Failed to cache room tenants:', error);
        }
    }

    function invalidateRoomTenantCache() {
        window.QuartoDataStore?.invalidate?.(TENANTS_COLLECTION);
    }

    async function ensureRoomTenantsLoaded(options = {}) {
        const force = Boolean(options?.force);

        if (!force && Array.isArray(window.roomTenants) && window.roomTenants.length > 0) {
            return window.roomTenants;
        }

        if (tenantLoadPromise) return tenantLoadPromise;

        tenantLoadPromise = (async () => {
            let resolved = Array.isArray(window.roomTenants) && window.roomTenants.length > 0
                ? window.roomTenants.map((tenant, idx) => normalizeTenantRecord(tenant, String(idx)))
                : getCachedRoomTenants();

            if (force) {
                invalidateRoomTenantCache();
            }

            if (window.db?.collection) {
                try {
                    const ds = window.QuartoDataStore;
                    let firestoreTenants = [];

                    if (ds?.fetchWithTTL) {
                        const rows = await ds.fetchWithTTL(TENANTS_COLLECTION);
                        firestoreTenants = (rows || []).map((row) => normalizeTenantRecord(row || {}, row?.id));
                    } else {
                        const snapshot = await window.db.collection(TENANTS_COLLECTION).where('isDeleted', '==', false).orderBy('updatedAt', 'desc').limit(20).get();
                        firestoreTenants = snapshot.docs.map((doc) => normalizeTenantRecord(doc.data() || {}, doc.id));
                    }

                    resolved = firestoreTenants;
                    setCachedRoomTenants(firestoreTenants);
                } catch (error) {
                    console.warn('Failed to load tenants from managed_tenants for rooms display.', error);
                }
            }

            window.roomTenants = resolved;
            return resolved;
        })();

        try {
            return await tenantLoadPromise;
        } finally {
            tenantLoadPromise = null;
        }
    }

    window.refreshRoomTenants = function (options = {}) {
        return ensureRoomTenantsLoaded({ force: Boolean(options?.force) });
    };

    function isCurrentTenantAssignment(tenant) {
        const tenantStatus = String(tenant?.status || tenant?.paymentStatus || '').trim().toLowerCase();
        return tenantStatus !== 'past' && tenantStatus !== 'inactive' && tenantStatus !== 'deleted';
    }

    function escapeRoomCardHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function getTenantDisplayName(tenant) {
        const fullName = String(tenant?.fullName || '').trim();
        if (fullName) return fullName;

        const firstName = String(tenant?.firstName || '').trim();
        const lastName = String(tenant?.lastName || '').trim();
        const composed = `${firstName} ${lastName}`.trim();
        if (composed) return composed;

        return String(tenant?.email || '').trim() || 'Unknown Tenant';
    }

    function getTenantsInRoom(roomNumber, tenants) {
        const normalizedRoom = String(getRoomNumberText(roomNumber)).trim().toLowerCase();
        if (!normalizedRoom) return [];

        return (tenants || []).filter((tenant) => {
            const tenantRoom = normalizeRoomKey(tenant?.room);
            return tenantRoom === normalizedRoom && isCurrentTenantAssignment(tenant);
        });
    }

    function getTenantLabel(roomTenants) {
        const names = (roomTenants || []).map(getTenantDisplayName).filter(Boolean);
        if (names.length === 0) return 'Vacant';
        if (names.length === 1) return names[0];
        if (names.length === 2) return `${names[0]}, ${names[1]}`;
        return `${names[0]} +${names.length - 1}`;
    }

    function createAmenitiesHTML(room) {
        if (Array.isArray(room?.amenities) && room.amenities.length > 0) {
            const visible = room.amenities.slice(0, 3);
            const tags = visible.map((amenity) => `<span class="amenity-pill-text">${amenity}</span>`).join('');
            const overflow = room.amenities.length > 3
                ? `<span class="amenity-pill-text">+${room.amenities.length - 3}</span>`
                : '';
            return `<div class="amenity-pills-container">${tags}${overflow}</div>`;
        }

        return '<div class="amenity-pills-container"><span class="amenity-pill"></span><span class="amenity-pill"></span><span class="amenity-pill"></span></div>';
    }

    function createRoomCardElement(room, roomTenants) {
        const roomNumberText = getRoomNumberText(room?.roomNumber ?? room?.number);
        const availability = normalizeAvailability(room?.availability ?? room?.status);
        const statusClass = availabilityToClass(availability);
        const roomType = roomTypeToDisplay(room?.roomType ?? room?.type);
        const floor = String(room?.floor || '').trim() || 'N/A';
        const amenitiesHtml = createAmenitiesHTML(room);
        const tenantCount = Array.isArray(roomTenants) ? roomTenants.length : 0;
        const tenantLabel = getTenantLabel(roomTenants);

        const card = document.createElement('div');
        card.className = 'room-card';
        card.innerHTML = `
            <div class="room-card-header">
                <span class="room-number">Room ${roomNumberText}</span>
                <span class="room-status-badge ${statusClass}">${availability}</span>
            </div>

            <div class="room-card-body">
                <div class="room-info-row">
                    <span class="room-info-label">Type:</span>
                    <span class="room-info-value">${roomType}</span>
                </div>
                <div class="room-info-row">
                    <span class="room-info-label">Floor:</span>
                    <span class="room-info-value">${floor}</span>
                </div>
                <div class="room-info-row">
                    <span class="room-info-label">Tenant:</span>
                    <span class="room-info-value" title="${escapeRoomCardHtml(tenantLabel)}">${escapeRoomCardHtml(tenantLabel)}</span>
                </div>
                <div class="room-info-row">
                    <span class="room-info-label">Tenant Count:</span>
                    <span class="room-info-value">${tenantCount}</span>
                </div>

                <div class="room-amenities-section">
                    <span class="room-amenities-label">Amenities:</span>
                    ${amenitiesHtml}
                </div>
            </div>

            <div class="room-card-actions">
                <button class="btn-card-action btn-view" title="View Details" onclick="viewRoomDetails('${room.id}')">View</button>
                <button class="btn-card-action btn-edit" title="Edit Room" onclick="window.editRoom('${room.id}')">Edit</button>
                <button class="btn-card-action btn-delete" title="Delete Room" onclick="window.deleteRoom('${room.id}')">Delete</button>
            </div>
        `;

        return card;
    }

    window.renderRoomCards = async function (searchTerm = '', filterStatus = 'all') {
        const requestId = ++latestRenderRequest;
        const container = document.getElementById('roomsGrid');
        if (!container) return;

        const rooms = Array.isArray(window.rooms) ? [...window.rooms] : [];
        const tenants = await ensureRoomTenantsLoaded();
        if (requestId !== latestRenderRequest) return;
        const search = String(searchTerm || '').trim().toLowerCase();
        const filter = String(filterStatus || 'all').trim().toLowerCase();

        const filtered = rooms
            .map((room) => {
                const roomTenants = getTenantsInRoom(room?.roomNumber ?? room?.number, tenants);
                const tenantNames = roomTenants.map((tenant) => getTenantDisplayName(tenant).toLowerCase()).join(' ');
                return { room, roomTenants, tenantNames };
            })
            .filter(({ room, tenantNames }) => {
                const roomNumberText = getRoomNumberText(room?.roomNumber ?? room?.number).toLowerCase();
                const availability = normalizeAvailability(room?.availability ?? room?.status).toLowerCase();
                const amenitiesText = Array.isArray(room?.amenities)
                    ? room.amenities.map((amenity) => String(amenity || '').trim().toLowerCase()).filter(Boolean).join(' ')
                    : '';
                const matchesSearch = !search
                    || roomNumberText.includes(search)
                    || availability.includes(search)
                    || amenitiesText.includes(search)
                    || tenantNames.includes(search);
                const matchesFilter = filter === 'all' || availability === filter;
                return matchesSearch && matchesFilter;
            })
            .sort((a, b) => Number(a?.room?.roomNumber || 0) - Number(b?.room?.roomNumber || 0));

        container.innerHTML = '';

        if (filtered.length === 0) {
            container.innerHTML = '<div style="color: white; text-align: center; grid-column: 1/-1;">No results found.</div>';
            window.updateRealStats(rooms);
            return;
        }

        filtered.forEach(({ room, roomTenants }) => {
            container.appendChild(createRoomCardElement(room, roomTenants));
        });

        window.updateRealStats(rooms);
    };

    window.updateRealStats = function (rooms) {
        const currentStats = {
            total: (rooms || []).length,
            occupied: (rooms || []).filter((room) => normalizeAvailability(room?.availability ?? room?.status) === 'Occupied').length,
            available: (rooms || []).filter((room) => normalizeAvailability(room?.availability ?? room?.status) === 'Vacant').length,
            maintenance: (rooms || []).filter((room) => normalizeAvailability(room?.availability ?? room?.status) === 'Maintenance').length
        };

        const setText = (id, val) => {
            const el = document.getElementById(id);
            if (el) el.textContent = val;
        };

        setText('statTotalRooms', currentStats.total);
        setText('statOccupied', currentStats.occupied);
        setText('statAvailable', currentStats.available);
        setText('statMaintenance', currentStats.maintenance);

        const hideBadge = (id) => {
            const el = document.getElementById(id);
            if (!el) return;
            el.textContent = '';
            el.style.display = 'none';
        };

        hideBadge('statBadgeTotal');
        hideBadge('statBadgeOccupied');
        hideBadge('statBadgeAvailable');
        hideBadge('statBadgeMaintenance');
    };
})();
