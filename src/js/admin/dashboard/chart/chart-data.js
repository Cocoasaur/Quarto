/* ============================================
   QUARTO - DYNAMIC Chart Data Processor
   ============================================ */

function getChartData(dataType, period) {
    if (!window.dashboardData) {
        // Return empty data if stats haven't loaded yet
        return { labels: [], data: [] };
    }

    switch (dataType) {
        case 'revenue':
            return getRevenueData(period, window.dashboardData.payments);
        case 'occupancy':
            return getOccupancyData(period, window.dashboardData.tenants, window.dashboardData.rooms.length);
        case 'payment':
            // This can be customized, for now it shows count of payments
            return getPaymentCountData(period, window.dashboardData.payments);
        default:
            return { labels: [], data: [] };
    }
}

function parseDateValue(value) {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
}

function getPaymentDate(payment) {
    // Prefer explicit payment date, then due date, then id-as-timestamp fallback.
    return (
        parseDateValue(payment?.paidOn) ||
        parseDateValue(payment?.dueDate) ||
        parseDateValue(payment?.createdAt) ||
        parseDateValue(payment?.timestamp) ||
        parseDateValue(payment?.id)
    );
}

function getRevenueData(period, payments) {
    const now = new Date();
    let labels, data;
    const paymentList = Array.isArray(payments) ? payments : [];

    if (period === 'year') {
        labels = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        data = Array(12).fill(0);
        paymentList.forEach(p => {
            const paymentDate = getPaymentDate(p);
            if (!paymentDate) return;
            if (paymentDate.getFullYear() === now.getFullYear()) {
                const month = paymentDate.getMonth();
                data[month] += parseFloat(p.amount || 0);
            }
        });
    } else if (period === 'month') {
        const weeksInMonth = getWeeksInMonth(now.getFullYear(), now.getMonth());
        labels = weeksInMonth.map((_, i) => `W${i + 1}`);
        data = Array(weeksInMonth.length).fill(0);
        
        paymentList.forEach(p => {
            const paymentDate = getPaymentDate(p);
            if (!paymentDate) return;
            if (paymentDate.getFullYear() === now.getFullYear() && paymentDate.getMonth() === now.getMonth()) {
                const weekIndex = Math.floor((paymentDate.getDate() - 1) / 7);
                if(data[weekIndex] !== undefined) data[weekIndex] += parseFloat(p.amount || 0);
            }
        });

    } else { // week
        labels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        data = Array(7).fill(0);
        const today = now.getDay();
        const startOfWeek = new Date(now);
        startOfWeek.setDate(now.getDate() - today);
        startOfWeek.setHours(0, 0, 0, 0);

        const endOfWeek = new Date(startOfWeek);
        endOfWeek.setDate(startOfWeek.getDate() + 6);
        endOfWeek.setHours(23, 59, 59, 999);
        
        paymentList.forEach(p => {
            const paymentDate = getPaymentDate(p);
            if (!paymentDate) return;
            if (paymentDate >= startOfWeek && paymentDate <= endOfWeek) {
                data[paymentDate.getDay()] += parseFloat(p.amount || 0);
            }
        });
    }

    return { labels, data };
}


function getOccupancyData(period, tenants, totalRooms) {
    const normalizeStatus = (value) => String(value || '').trim().toLowerCase();
    const normalizeRoom = (value) => String(value || '').trim().toLowerCase();
    const rooms = (window.dashboardData && Array.isArray(window.dashboardData.rooms)) ? window.dashboardData.rooms : [];
    const tenantList = Array.isArray(tenants) ? tenants : [];

    let occupiedCount = 0;
    let resolvedTotalRooms = totalRooms || rooms.length || 0;

    if (rooms.length > 0) {
        const assignedRoomSet = new Set(
            tenantList
                .filter(t => {
                    const tenantStatus = normalizeStatus(t?.status);
                    return tenantStatus !== 'past' && tenantStatus !== 'inactive' && tenantStatus !== 'deleted';
                })
                .map(t => normalizeRoom(t?.room))
                .filter(Boolean)
        );

        occupiedCount = rooms.filter((room) => {
            const roomKey = normalizeRoom(room?.number);
            const byRoomStatus = normalizeStatus(room?.status) === 'occupied';
            const byAssignedTenant = roomKey && assignedRoomSet.has(roomKey);
            return byRoomStatus || byAssignedTenant;
        }).length;
        resolvedTotalRooms = rooms.length;
    } else if (tenantList.length > 0) {
        const uniqueAssignedRooms = new Set(
            tenantList
                .filter(t => {
                    const tenantStatus = normalizeStatus(t?.status);
                    return tenantStatus !== 'past' && tenantStatus !== 'inactive' && tenantStatus !== 'deleted';
                })
                .map(t => normalizeRoom(t?.room))
                .filter(Boolean)
        );
        occupiedCount = uniqueAssignedRooms.size;
        resolvedTotalRooms = Math.max(totalRooms || 0, occupiedCount);
    }

    const currentOccupancyRate = resolvedTotalRooms > 0 ? (occupiedCount / resolvedTotalRooms) * 100 : 0;
    let labels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    if (period === 'month') labels = getWeeksInMonth(new Date().getFullYear(), new Date().getMonth()).map((_, i) => `W${i + 1}`);
    if (period === 'year') labels = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    const data = Array(labels.length).fill(Math.min(currentOccupancyRate, 100));
    const allZero = data.every(item => item === 0);
    return { labels, data, allZero };
}

function getPaymentCountData(period, payments) {
    const revenueData = getRevenueData(period, payments); // It has the same structure
    const countData = { ...revenueData, data: revenueData.data.map(val => val > 0 ? 1 : 0) }; // just count if payment exists
    
    // A more accurate count
    const now = new Date();
    let labels, data;

    const paymentList = Array.isArray(payments) ? payments : [];

    if (period === 'year') {
        labels = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        data = Array(12).fill(0);
        paymentList.forEach(p => {
            const paymentDate = getPaymentDate(p);
            if (!paymentDate) return;
            if (paymentDate.getFullYear() === now.getFullYear()) {
                data[paymentDate.getMonth()]++;
            }
        });
    } else if (period === 'month') {
        const weeksInMonth = getWeeksInMonth(now.getFullYear(), now.getMonth());
        labels = weeksInMonth.map((_, i) => `W${i + 1}`);
        data = Array(weeksInMonth.length).fill(0);
        paymentList.forEach(p => {
            const paymentDate = getPaymentDate(p);
            if (!paymentDate) return;
            if (paymentDate.getFullYear() === now.getFullYear() && paymentDate.getMonth() === now.getMonth()) {
                const weekIndex = Math.floor((paymentDate.getDate() - 1) / 7);
                if(data[weekIndex] !== undefined) data[weekIndex]++;
            }
        });
    } else { // week
        labels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        data = Array(7).fill(0);
        const today = now.getDay();
        const startOfWeek = new Date(now);
        startOfWeek.setDate(now.getDate() - today);
        startOfWeek.setHours(0, 0, 0, 0);

        const endOfWeek = new Date(startOfWeek);
        endOfWeek.setDate(startOfWeek.getDate() + 6);
        endOfWeek.setHours(23, 59, 59, 999);

        paymentList.forEach(p => {
            const paymentDate = getPaymentDate(p);
            if (!paymentDate) return;
            if (paymentDate >= startOfWeek && paymentDate <= endOfWeek) {
                data[paymentDate.getDay()]++;
            }
        });
    }
    return { labels, data };
}


// Helper
function getWeeksInMonth(year, month) {
    const firstDay = new Date(year, month, 1);
    const lastDay = new Date(year, month + 1, 0);
    const numDays = lastDay.getDate();
    let day = 1;
    const weeks = [];
    while(day <= numDays){
        const weekStart = new Date(year, month, day);
        const weekEndDay = Math.min(day + 6, numDays);
        const weekEnd = new Date(year, month, weekEndDay);
        weeks.push({start: weekStart, end: weekEnd});
        day += 7;
    }
    return weeks;
}
