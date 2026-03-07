/**
 * dashboard-stats.js
 * This script calculates and displays statistics on the admin dashboard.
 * It retrieves data from localStorage and updates the stat cards.
 */

document.addEventListener('DOMContentLoaded', () => {
    // A slight delay to ensure other scripts might have initialized/updated data.
    setTimeout(updateDashboardStats, 100);

    let debounceTimer;
    // Listen for storage changes to keep dashboard live
    window.addEventListener('storage', (event) => {
        if (event.key === 'quarto_tenants' || event.key === 'quarto_rooms' || event.key === 'quarto_payments') {
            clearTimeout(debounceTimer);
            debounceTimer = setTimeout(updateDashboardStats, 50); // Debounce to prevent rapid updates
        }
    });

});

/**
 * Gathers all current statistical data from localStorage.
 * @returns {object} An object containing the calculated stats.
 */
function getCurrentStats() {
    const tenants = JSON.parse(localStorage.getItem('quarto_tenants')) || [];
    const rooms = JSON.parse(localStorage.getItem('quarto_rooms')) || [];
    const payments = JSON.parse(localStorage.getItem('quarto_payments')) || [];
    const normalizeStatus = (value) => String(value || '').trim().toLowerCase();
    const normalizeTenantPaymentStatus = (value) => {
        const normalized = normalizeStatus(value);
        if (normalized === 'active' || normalized === 'paid') return 'paid';
        if (normalized === 'overdue') return 'overdue';
        return 'unpaid';
    };
    const normalizeRoom = (value) => String(value || '').trim().toLowerCase();
    const isCurrentTenantAssignment = (tenant) => {
        const tenantStatus = normalizeTenantPaymentStatus(tenant?.status || tenant?.paymentStatus);
        return tenantStatus !== 'past' && tenantStatus !== 'inactive' && tenantStatus !== 'deleted';
    };

    // Count as occupied if room status says occupied OR a current tenant is assigned there.
    let occupiedRooms = 0;
    if (rooms.length > 0) {
        const assignedRoomSet = new Set(
            tenants
                .filter(isCurrentTenantAssignment)
                .map(tenant => normalizeRoom(tenant.room))
                .filter(Boolean)
        );

        occupiedRooms = rooms.filter((room) => {
            const roomKey = normalizeRoom(room.number);
            const byRoomStatus = normalizeStatus(room.status) === 'occupied';
            const byAssignedTenant = roomKey && assignedRoomSet.has(roomKey);
            return byRoomStatus || byAssignedTenant;
        }).length;
    }

    // Fallback for old datasets where rooms are not yet present.
    if (rooms.length === 0 && tenants.length > 0) {
        const uniqueAssignedRooms = new Set(
            tenants
                .filter(isCurrentTenantAssignment)
                .map(tenant => normalizeRoom(tenant.room))
                .filter(Boolean)
        );
        occupiedRooms = uniqueAssignedRooms.size;
    }

    return {
        monthlyRevenue: tenants
            .filter(tenant => normalizeTenantPaymentStatus(tenant.status || tenant.paymentStatus) === 'paid')
            .reduce((sum, tenant) => sum + parseFloat(String(tenant.rent || '0').replace(/,/g, '')), 0),
        occupiedRooms: occupiedRooms,
        totalRooms: rooms.length > 0 ? rooms.length : occupiedRooms,
        pendingPayments: payments.filter(p => normalizeStatus(p.status) === 'pending').length,
        maintenanceIssues: rooms.filter(room => {
            const status = normalizeStatus(room.status);
            return status === 'maintenance' || status === 'under maintenance';
        }).length,
        timestamp: new Date().toISOString()
    };
}


function updateDashboardStats() {
    // Get the baseline from the last time the page was loaded.
    const previousStats = JSON.parse(localStorage.getItem('quarto_dashboard_stats')) || {};

    // Calculate the most current stats.
    const currentStats = getCurrentStats();

    updateStatCard('monthlyRevenue', `₱${currentStats.monthlyRevenue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`, calculatePercentageChange(previousStats.monthlyRevenue, currentStats.monthlyRevenue));

    const prevOccupancyRatio = (previousStats.totalRooms > 0) ? (previousStats.occupiedRooms / previousStats.totalRooms) : 0;
    const currentOccupancyRatio = (currentStats.totalRooms > 0) ? (currentStats.occupiedRooms / currentStats.totalRooms) : 0;
    updateStatCard('roomsOccupied', `${currentStats.occupiedRooms}/${currentStats.totalRooms}`, calculatePercentageChange(prevOccupancyRatio, currentOccupancyRatio, true));

    updateStatCard('pendingPayments', currentStats.pendingPayments, calculatePercentageChange(previousStats.pendingPayments, currentStats.pendingPayments));

    updateStatCard('maintenanceIssues', currentStats.maintenanceIssues, calculatePercentageChange(previousStats.maintenanceIssues, currentStats.maintenanceIssues));

    // Expose data for charts
    window.dashboardData = {
        tenants: JSON.parse(localStorage.getItem('quarto_tenants')) || [],
        rooms: JSON.parse(localStorage.getItem('quarto_rooms')) || [],
        payments: JSON.parse(localStorage.getItem('quarto_payments')) || []
    };

    // Trigger chart update if charts are initialized
    if (window.updateAllCharts) {
        window.updateAllCharts();
    }

    // Save the current stats as the new baseline for the next visit.
    localStorage.setItem('quarto_dashboard_stats', JSON.stringify(currentStats));
}

function updateStatCard(elementId, value, badgeInfo) {
    const valueEl = document.getElementById(elementId);
    const badgeEl = document.getElementById(`${elementId}Badge`);

    if (valueEl) valueEl.textContent = value;
    if (!badgeEl || !badgeInfo) return;

    const badgeText = String(badgeInfo.text || '').trim();
    if (!badgeText) {
        badgeEl.textContent = '';
        badgeEl.className = 'stat-badge';
        badgeEl.style.display = 'none';
        return;
    }

    badgeEl.style.display = '';

    badgeEl.textContent = badgeText;
    badgeEl.className = 'stat-badge'; // Reset classes

    switch (badgeInfo.direction) {
        case 'increase':
            badgeEl.classList.add('increased');
            break;
        case 'decrease':
            badgeEl.classList.add('decreased');
            break;
        default:
            badgeEl.classList.add('neutral');
            break;
    }
}

function calculatePercentageChange(previous, current, isRatio = false) {
    if (previous === undefined || previous === null || isNaN(previous)) {
        return { text: 'New data', direction: 'neutral' };
    }

    if (previous === current) {
        return { text: '', direction: 'neutral' };
    }

    if (previous === 0) {
        if (current > 0) {
            return { text: 'Increased', direction: 'increase' };
        }
        return { text: '', direction: 'neutral' };
    }

    const percentage = ((current - previous) / previous) * 100;

    if (percentage > 0) {
        return { text: `Increased by ${percentage.toFixed(1)}%`, direction: 'increase' };
    } else {
        return { text: `Decreased by ${Math.abs(percentage).toFixed(1)}%`, direction: 'decrease' };
    }
}
