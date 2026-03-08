/* ============================================
   QUARTO - Dynamic Chart Data Processor
   Source of truth: window.dashboardData
   ============================================ */

function normalizeText(value) {
    return String(value || '').trim();
}

function toNumber(value, fallback = 0) {
    if (value === null || value === undefined) return fallback;
    const str = String(value).replace(/,/g, '').trim();
    if (str === '') return fallback;
    const parsed = Number(str);
    return Number.isFinite(parsed) ? parsed : fallback;
}

function normalizePaymentStatus(value) {
    const raw = normalizeText(value).toLowerCase();
    if (raw === 'posted' || raw === 'paid') return 'Posted';
    if (raw === 'voided') return 'Voided';
    return raw ? raw : '';
}

function normalizeRoomAvailability(value) {
    const raw = normalizeText(value).toLowerCase();
    if (raw === 'occupied') return 'Occupied';
    if (raw === 'maintenance' || raw === 'under maintenance') return 'Maintenance';
    return 'Vacant';
}

function normalizeRoomKey(value) {
    return normalizeText(value).toLowerCase();
}

function parseDate(value) {
    if (!value) return null;

    if (typeof value === 'object' && typeof value.toDate === 'function') {
        const dateObj = value.toDate();
        return Number.isNaN(dateObj?.getTime?.()) ? null : dateObj;
    }

    if (typeof value === 'object' && typeof value.seconds === 'number') {
        const dateObj = new Date(value.seconds * 1000);
        return Number.isNaN(dateObj.getTime()) ? null : dateObj;
    }

    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? null : value;
    }

    if (typeof value === 'number' || (typeof value === 'string' && /^\d{13}$/.test(value))) {
        const dateObj = new Date(Number(value));
        return Number.isNaN(dateObj.getTime()) ? null : dateObj;
    }

    const raw = normalizeText(value);
    if (!raw) return null;

    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
        const [year, month, day] = raw.split('-').map((part) => Number(part));
        const dateObj = new Date(year, month - 1, day);
        return Number.isNaN(dateObj.getTime()) ? null : dateObj;
    }

    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function getPaymentDate(payment) {
    return (
        parseDate(payment?.paidOn) ||
        parseDate(payment?.createdAtYmd) ||
        parseDate(payment?.createdAt) ||
        parseDate(payment?.updatedAt)
    );
}

function getPeriods(period) {
    const now = new Date();

    if (period === 'year') {
        return {
            labels: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
            indexer(dateObj) {
                if (!(dateObj instanceof Date)) return -1;
                if (dateObj.getFullYear() !== now.getFullYear()) return -1;
                return dateObj.getMonth();
            },
        };
    }

    if (period === 'month') {
        const weekCount = getWeeksInMonth(now.getFullYear(), now.getMonth()).length;
        return {
            labels: Array.from({ length: weekCount }, (_, idx) => `W${idx + 1}`),
            indexer(dateObj) {
                if (!(dateObj instanceof Date)) return -1;
                if (dateObj.getFullYear() !== now.getFullYear() || dateObj.getMonth() !== now.getMonth()) return -1;
                return Math.floor((dateObj.getDate() - 1) / 7);
            },
        };
    }

    const today = now.getDay();
    const startOfWeek = new Date(now);
    startOfWeek.setDate(now.getDate() - today);
    startOfWeek.setHours(0, 0, 0, 0);

    const endOfWeek = new Date(startOfWeek);
    endOfWeek.setDate(startOfWeek.getDate() + 6);
    endOfWeek.setHours(23, 59, 59, 999);

    return {
        labels: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
        indexer(dateObj) {
            if (!(dateObj instanceof Date)) return -1;
            if (dateObj < startOfWeek || dateObj > endOfWeek) return -1;
            return dateObj.getDay();
        },
    };
}

function getPostedPayments(dataSource) {
    const list = Array.isArray(dataSource?.managedPayments) ? dataSource.managedPayments : [];
    return list.filter((payment) => normalizePaymentStatus(payment?.status) === 'Posted');
}

function getRevenueData(period, postedPayments) {
    const periods = getPeriods(period);
    const data = Array(periods.labels.length).fill(0);

    postedPayments.forEach((payment) => {
        const dateObj = getPaymentDate(payment);
        const idx = periods.indexer(dateObj);
        if (idx < 0 || idx >= data.length) return;
        const amount = toNumber(payment?.totalAmount, toNumber(payment?.amount, 0));
        data[idx] += amount;
    });

    return {
        labels: periods.labels,
        data,
        allZero: data.every((value) => value === 0),
    };
}

function getPaymentCountData(period, postedPayments) {
    const periods = getPeriods(period);
    const data = Array(periods.labels.length).fill(0);

    postedPayments.forEach((payment) => {
        const dateObj = getPaymentDate(payment);
        const idx = periods.indexer(dateObj);
        if (idx < 0 || idx >= data.length) return;
        data[idx] += 1;
    });

    return {
        labels: periods.labels,
        data,
        allZero: data.every((value) => value === 0),
    };
}

function isCurrentTenantAssignment(tenant) {
    const status = normalizeText(tenant?.status || tenant?.paymentStatus).toLowerCase();
    return status !== 'past' && status !== 'inactive' && status !== 'deleted';
}

function getOccupancyRate(dataSource) {
    const rooms = Array.isArray(dataSource?.rooms) ? dataSource.rooms : [];
    const tenants = Array.isArray(dataSource?.tenants) ? dataSource.tenants : [];

    const assignedRoomSet = new Set(
        tenants
            .filter((tenant) => isCurrentTenantAssignment(tenant))
            .map((tenant) => normalizeRoomKey(tenant?.room))
            .filter(Boolean)
    );

    if (rooms.length > 0) {
        const occupiedCount = rooms.filter((room) => {
            const byStatus = normalizeRoomAvailability(room?.availability || room?.status) === 'Occupied';
            const byAssignment = assignedRoomSet.has(normalizeRoomKey(room?.roomNumber || room?.number));
            return byStatus || byAssignment;
        }).length;

        return rooms.length > 0 ? Math.min(100, (occupiedCount / rooms.length) * 100) : 0;
    }

    const occupiedFallback = assignedRoomSet.size;
    return occupiedFallback > 0 ? 100 : 0;
}

function getOccupancyData(period, dataSource) {
    const periods = getPeriods(period);
    const occupancyRate = getOccupancyRate(dataSource);
    const data = Array(periods.labels.length).fill(occupancyRate);

    return {
        labels: periods.labels,
        data,
        allZero: data.every((value) => value === 0),
    };
}

function getChartData(dataType, period) {
    const safePeriod = ['week', 'month', 'year'].includes(String(period || '').toLowerCase())
        ? String(period).toLowerCase()
        : 'week';
    const source = window.dashboardData || {};
    const postedPayments = getPostedPayments(source);

    if (dataType === 'revenue') {
        return getRevenueData(safePeriod, postedPayments);
    }

    if (dataType === 'occupancy') {
        return getOccupancyData(safePeriod, source);
    }

    return getPaymentCountData(safePeriod, postedPayments);
}

// Helper
function getWeeksInMonth(year, month) {
    const firstDay = new Date(year, month, 1);
    const lastDay = new Date(year, month + 1, 0);
    const numDays = lastDay.getDate();
    let day = 1;
    const weeks = [];

    while (day <= numDays) {
        const weekStart = new Date(year, month, day);
        const weekEndDay = Math.min(day + 6, numDays);
        const weekEnd = new Date(year, month, weekEndDay);
        weeks.push({ start: weekStart, end: weekEnd });
        day += 7;
    }

    return weeks;
}
