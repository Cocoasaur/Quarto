/* ============================================
   QUARTO - Dynamic Chart Data Processor
   Source of truth: window.dashboardData
   ============================================ */

const DASHBOARD_CHART_TIME_ZONE = 'Asia/Manila';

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

function getYmdForDate(date, timeZone = DASHBOARD_CHART_TIME_ZONE) {
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';

    try {
        const formatter = new Intl.DateTimeFormat('en-CA', {
            timeZone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
        });
        const parts = formatter.formatToParts(date);
        const year = parts.find((part) => part.type === 'year')?.value || '1970';
        const month = parts.find((part) => part.type === 'month')?.value || '01';
        const day = parts.find((part) => part.type === 'day')?.value || '01';
        return `${year}-${month}-${day}`;
    } catch {
        return date.toISOString().split('T')[0];
    }
}

function getTodayYmd(timeZone = DASHBOARD_CHART_TIME_ZONE) {
    return getYmdForDate(new Date(), timeZone);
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
        const dateObj = new Date(year, month - 1, day, 12, 0, 0, 0);
        return Number.isNaN(dateObj.getTime()) ? null : dateObj;
    }

    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function cloneDate(dateObj) {
    return new Date(dateObj.getTime());
}

function addDays(dateObj, days) {
    const next = cloneDate(dateObj);
    next.setDate(next.getDate() + Number(days || 0));
    return next;
}

function addMonths(dateObj, months) {
    const next = cloneDate(dateObj);
    next.setMonth(next.getMonth() + Number(months || 0), 1);
    next.setHours(12, 0, 0, 0);
    return next;
}

function addYears(dateObj, years) {
    const next = cloneDate(dateObj);
    next.setFullYear(next.getFullYear() + Number(years || 0), 0, 1);
    next.setHours(12, 0, 0, 0);
    return next;
}

function startOfDay(dateObj) {
    const next = cloneDate(dateObj);
    next.setHours(0, 0, 0, 0);
    return next;
}

function endOfDay(dateObj) {
    const next = cloneDate(dateObj);
    next.setHours(23, 59, 59, 999);
    return next;
}

function getReferenceDate() {
    const now = new Date();
    now.setHours(12, 0, 0, 0);
    return now;
}

function formatMonthDay(dateObj) {
    return new Intl.DateTimeFormat('en-US', {
        month: 'short',
        day: 'numeric',
    }).format(dateObj);
}

function formatMonthYear(dateObj) {
    return new Intl.DateTimeFormat('en-US', {
        month: 'long',
        year: 'numeric',
    }).format(dateObj);
}

function formatWeekRangeLabel(startDate, endDate) {
    const sameYear = startDate.getFullYear() === endDate.getFullYear();
    const sameMonth = sameYear && startDate.getMonth() === endDate.getMonth();

    if (sameMonth) {
        return `${new Intl.DateTimeFormat('en-US', { month: 'short' }).format(startDate)} ${startDate.getDate()} - ${endDate.getDate()}, ${startDate.getFullYear()}`;
    }

    if (sameYear) {
        return `${formatMonthDay(startDate)} - ${formatMonthDay(endDate)}, ${startDate.getFullYear()}`;
    }

    return `${formatMonthDay(startDate)}, ${startDate.getFullYear()} - ${formatMonthDay(endDate)}, ${endDate.getFullYear()}`;
}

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

function getWeekContext(offset) {
    const safeOffset = Math.max(0, Number(offset) || 0);
    const anchor = addDays(getReferenceDate(), safeOffset * -7);
    const start = startOfDay(addDays(anchor, -anchor.getDay()));
    const end = endOfDay(addDays(start, 6));

    return {
        period: 'week',
        offset: safeOffset,
        isCurrentPeriod: safeOffset === 0,
        start,
        end,
        labels: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
        rangeLabel: formatWeekRangeLabel(start, end),
        indexer(dateObj) {
            if (!(dateObj instanceof Date) || Number.isNaN(dateObj.getTime())) return -1;
            if (dateObj < start || dateObj > end) return -1;
            return dateObj.getDay();
        },
    };
}

function getMonthContext(offset) {
    const safeOffset = Math.max(0, Number(offset) || 0);
    const anchor = addMonths(getReferenceDate(), safeOffset * -1);
    const year = anchor.getFullYear();
    const month = anchor.getMonth();
    const weeks = getWeeksInMonth(year, month);

    return {
        period: 'month',
        offset: safeOffset,
        isCurrentPeriod: safeOffset === 0,
        year,
        month,
        start: startOfDay(new Date(year, month, 1)),
        end: endOfDay(new Date(year, month + 1, 0)),
        labels: Array.from({ length: weeks.length }, (_, idx) => `W${idx + 1}`),
        rangeLabel: formatMonthYear(anchor),
        indexer(dateObj) {
            if (!(dateObj instanceof Date) || Number.isNaN(dateObj.getTime())) return -1;
            if (dateObj.getFullYear() !== year || dateObj.getMonth() !== month) return -1;
            return Math.floor((dateObj.getDate() - 1) / 7);
        },
    };
}

function getYearContext(offset) {
    const safeOffset = Math.max(0, Number(offset) || 0);
    const anchor = addYears(getReferenceDate(), safeOffset * -1);
    const year = anchor.getFullYear();

    return {
        period: 'year',
        offset: safeOffset,
        isCurrentPeriod: safeOffset === 0,
        year,
        start: startOfDay(new Date(year, 0, 1)),
        end: endOfDay(new Date(year, 11, 31)),
        labels: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
        rangeLabel: String(year),
        indexer(dateObj) {
            if (!(dateObj instanceof Date) || Number.isNaN(dateObj.getTime())) return -1;
            if (dateObj.getFullYear() !== year) return -1;
            return dateObj.getMonth();
        },
    };
}

function getPeriodContext(period, options = {}) {
    const safePeriod = ['week', 'month', 'year'].includes(String(period || '').toLowerCase())
        ? String(period).toLowerCase()
        : 'week';
    const safeOffset = Math.max(0, Number(options?.offset) || 0);

    if (safePeriod === 'year') return getYearContext(safeOffset);
    if (safePeriod === 'month') return getMonthContext(safeOffset);
    return getWeekContext(safeOffset);
}

function getPaymentDate(payment) {
    return (
        parseDate(payment?.paidOn) ||
        parseDate(payment?.createdAtYmd) ||
        parseDate(payment?.createdAt) ||
        parseDate(payment?.updatedAt)
    );
}

function getPostedPayments(dataSource) {
    const list = Array.isArray(dataSource?.managedPayments) ? dataSource.managedPayments : [];
    return list.filter((payment) => normalizePaymentStatus(payment?.status) === 'Posted');
}

function createChartResponse(context, data) {
    return {
        labels: context.labels,
        data,
        rangeLabel: context.rangeLabel,
        allZero: data.every((value) => Number(value || 0) === 0),
    };
}

function getRevenueData(context, postedPayments) {
    const data = Array(context.labels.length).fill(0);

    postedPayments.forEach((payment) => {
        const dateObj = getPaymentDate(payment);
        const idx = context.indexer(dateObj);
        if (idx < 0 || idx >= data.length) return;
        const amount = toNumber(payment?.totalAmount, toNumber(payment?.amount, 0));
        data[idx] += amount;
    });

    return createChartResponse(context, data);
}

function getPaymentCountData(context, postedPayments) {
    const data = Array(context.labels.length).fill(0);

    postedPayments.forEach((payment) => {
        const dateObj = getPaymentDate(payment);
        const idx = context.indexer(dateObj);
        if (idx < 0 || idx >= data.length) return;
        data[idx] += 1;
    });

    return createChartResponse(context, data);
}

function isCurrentTenantAssignment(tenant) {
    const status = normalizeText(tenant?.status || tenant?.paymentStatus).toLowerCase();
    return status !== 'past' && status !== 'inactive' && status !== 'deleted';
}

function resolveTenantCheckinDate(tenant) {
    return (
        parseDate(tenant?.checkin) ||
        parseDate(tenant?.checkIn) ||
        parseDate(tenant?.checkInDate) ||
        parseDate(tenant?.registrationDate) ||
        parseDate(tenant?.createdAt)
    );
}

function resolveTenantLeaseEndDate(tenant) {
    const raw = normalizeText(tenant?.leaseEnd || tenant?.leaseEndDate);
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
        const [year, month, day] = raw.split('-').map((part) => Number(part));
        const dateObj = new Date(year, month - 1, day, 23, 59, 59, 999);
        return Number.isNaN(dateObj.getTime()) ? null : dateObj;
    }

    return parseDate(raw);
}

function isTenantOccupyingOnDate(tenant, dateObj) {
    if (!(dateObj instanceof Date) || Number.isNaN(dateObj.getTime())) return false;

    const roomKey = normalizeRoomKey(tenant?.room ?? tenant?.roomNumber ?? tenant?.roomNo);
    if (!roomKey) return false;

    const status = normalizeText(tenant?.status || tenant?.paymentStatus).toLowerCase();
    const checkin = resolveTenantCheckinDate(tenant);
    if (checkin instanceof Date && !Number.isNaN(checkin.getTime()) && checkin > dateObj) return false;

    let leaseEnd = resolveTenantLeaseEndDate(tenant);
    if (!leaseEnd && (status === 'past' || status === 'inactive' || status === 'deleted')) {
        const implicitEnd = parseDate(tenant?.updatedAt);
        if (implicitEnd instanceof Date && !Number.isNaN(implicitEnd.getTime())) {
            leaseEnd = endOfDay(implicitEnd);
        }
    }
    if (leaseEnd instanceof Date && !Number.isNaN(leaseEnd.getTime()) && leaseEnd < dateObj) return false;

    if (status === 'deleted' && !(checkin instanceof Date)) return false;

    return true;
}

function getActiveAssignedRoomSet(tenants) {
    return new Set(
        (Array.isArray(tenants) ? tenants : [])
            .filter((tenant) => isCurrentTenantAssignment(tenant))
            .map((tenant) => normalizeRoomKey(tenant?.room ?? tenant?.roomNumber ?? tenant?.roomNo))
            .filter(Boolean)
    );
}

function getOccupancySnapshotNow(dataSource) {
    const rooms = Array.isArray(dataSource?.rooms) ? dataSource.rooms : [];
    const tenants = Array.isArray(dataSource?.tenants) ? dataSource.tenants : [];
    const assignedRoomSet = getActiveAssignedRoomSet(tenants);
    const hasTenantData = tenants.length > 0;

    let occupiedRooms = 0;
    let totalRooms = 0;

    if (rooms.length > 0) {
        if (hasTenantData) {
            occupiedRooms = rooms.filter((room) =>
                assignedRoomSet.has(normalizeRoomKey(room?.roomNumber || room?.number))
            ).length;
        } else {
            occupiedRooms = rooms.filter((room) =>
                normalizeRoomAvailability(room?.availability || room?.status) === 'Occupied'
            ).length;
        }

        totalRooms = rooms.length;
    } else {
        occupiedRooms = assignedRoomSet.size;
        totalRooms = occupiedRooms;
    }

    const rate = totalRooms > 0 ? Math.min(100, (occupiedRooms / totalRooms) * 100) : 0;
    return { occupiedRooms, totalRooms, rate };
}

function getOccupancySnapshotForDate(dateObj, dataSource) {
    const rooms = Array.isArray(dataSource?.rooms) ? dataSource.rooms : [];
    const tenants = Array.isArray(dataSource?.tenants) ? dataSource.tenants : [];

    const occupiedRoomSet = new Set(
        tenants
            .filter((tenant) => isTenantOccupyingOnDate(tenant, dateObj))
            .map((tenant) => normalizeRoomKey(tenant?.room ?? tenant?.roomNumber ?? tenant?.roomNo))
            .filter(Boolean)
    );

    let occupiedRooms = 0;
    let totalRooms = 0;

    if (rooms.length > 0) {
        occupiedRooms = rooms.filter((room) =>
            occupiedRoomSet.has(normalizeRoomKey(room?.roomNumber || room?.number))
        ).length;
        totalRooms = rooms.length;
    } else {
        occupiedRooms = occupiedRoomSet.size;
        totalRooms = occupiedRooms;
    }

    const rate = totalRooms > 0 ? Math.min(100, (occupiedRooms / totalRooms) * 100) : 0;
    return { occupiedRooms, totalRooms, rate };
}

function isFutureDate(dateObj, todayYmd) {
    return getYmdForDate(dateObj) > todayYmd;
}

function getOccupancyRateForDate(dateObj, context, dataSource, todayYmd, currentSnapshot) {
    const dateYmd = getYmdForDate(dateObj);
    if (context.isCurrentPeriod && dateYmd === todayYmd) {
        return Math.max(0, Math.min(100, Number(currentSnapshot?.rate || 0)));
    }

    const snapshot = getOccupancySnapshotForDate(dateObj, dataSource);
    return Math.max(0, Math.min(100, Number(snapshot?.rate || 0)));
}

function getOccupancyData(context, dataSource) {
    const data = Array(context.labels.length).fill(0);
    const todayYmd = getTodayYmd();
    const currentSnapshot = getOccupancySnapshotNow(dataSource);

    if (context.period === 'week') {
        context.labels.forEach((_, idx) => {
            const dateObj = new Date(
                context.start.getFullYear(),
                context.start.getMonth(),
                context.start.getDate() + idx,
                12,
                0,
                0,
                0
            );

            if (context.isCurrentPeriod && isFutureDate(dateObj, todayYmd)) {
                data[idx] = 0;
                return;
            }

            data[idx] = getOccupancyRateForDate(dateObj, context, dataSource, todayYmd, currentSnapshot);
        });

        return createChartResponse(context, data);
    }

    if (context.period === 'month') {
        const lastDay = new Date(context.year, context.month + 1, 0).getDate();
        const bucketValues = Array(context.labels.length).fill(null).map(() => []);

        for (let day = 1; day <= lastDay; day += 1) {
            const dateObj = new Date(context.year, context.month, day, 12, 0, 0, 0);
            if (context.isCurrentPeriod && isFutureDate(dateObj, todayYmd)) continue;

            const idx = context.indexer(dateObj);
            if (idx < 0 || idx >= bucketValues.length) continue;

            bucketValues[idx].push(
                getOccupancyRateForDate(dateObj, context, dataSource, todayYmd, currentSnapshot)
            );
        }

        bucketValues.forEach((values, idx) => {
            if (!Array.isArray(values) || values.length === 0) {
                data[idx] = 0;
                return;
            }
            const sum = values.reduce((acc, value) => acc + Number(value || 0), 0);
            data[idx] = sum / values.length;
        });

        return createChartResponse(context, data);
    }

    const bucketValues = Array(context.labels.length).fill(null).map(() => []);

    for (let month = 0; month < 12; month += 1) {
        const monthEndDay = new Date(context.year, month + 1, 0).getDate();

        for (let day = 1; day <= monthEndDay; day += 1) {
            const dateObj = new Date(context.year, month, day, 12, 0, 0, 0);
            if (context.isCurrentPeriod && isFutureDate(dateObj, todayYmd)) continue;

            const idx = context.indexer(dateObj);
            if (idx < 0 || idx >= bucketValues.length) continue;

            bucketValues[idx].push(
                getOccupancyRateForDate(dateObj, context, dataSource, todayYmd, currentSnapshot)
            );
        }
    }

    bucketValues.forEach((values, idx) => {
        if (!Array.isArray(values) || values.length === 0) {
            data[idx] = 0;
            return;
        }
        const sum = values.reduce((acc, value) => acc + Number(value || 0), 0);
        data[idx] = sum / values.length;
    });

    return createChartResponse(context, data);
}

function getChartData(dataType, period, options = {}) {
    const context = getPeriodContext(period, options);
    const source = window.dashboardData || {};
    const postedPayments = getPostedPayments(source);

    if (dataType === 'revenue') {
        return getRevenueData(context, postedPayments);
    }

    if (dataType === 'occupancy') {
        return getOccupancyData(context, source);
    }

    return getPaymentCountData(context, postedPayments);
}
