/**
 * reports.js
 * Admin report generation: renders preview inside #reportContent
 * and opens a printable bond-paper window via exportReport() / printReport().
 */
(function () {
    'use strict';

    const TIME_ZONE = 'Asia/Manila';
    const PERIOD_LABELS = {
        week: 'This Week',
        month: 'This Month',
        year: 'This Year',
    };
    const REPORT_CACHE_KEYS = {
        TENANTS: 'quarto_tenants',
        ROOMS: 'quarto_rooms',
        PAYMENTS: 'quarto_managed_payments',
        TICKETS: 'quarto_tickets',
    };

    let currentReportType = null;
    let cachedData = null;

    /* ── Helpers ──────────────────────────────────────────────── */
    function esc(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function fmt(value) {
        return Number(value || 0).toLocaleString('en-PH', {
            style: 'currency',
            currency: 'PHP',
            minimumFractionDigits: 2,
        });
    }

    function toNumber(value, fallback = 0) {
        const parsed = Number(String(value ?? '').replace(/,/g, '').trim());
        return Number.isFinite(parsed) ? parsed : fallback;
    }

    function normalizeText(value) {
        return String(value || '').trim();
    }

    function safeParseJSON(raw, fallback) {
        if (!raw) return fallback;
        try {
            const parsed = JSON.parse(raw);
            return parsed ?? fallback;
        } catch {
            return fallback;
        }
    }

    function readCachedArray(key) {
        const parsed = safeParseJSON(localStorage.getItem(key), []);
        return Array.isArray(parsed) ? parsed : [];
    }

    function hasCachedArray(key) {
        return localStorage.getItem(key) !== null;
    }

    function norm(value) {
        return normalizeText(value).toLowerCase();
    }

    function pad2(value) {
        return String(value).padStart(2, '0');
    }

    function isValidDate(dateObj) {
        return dateObj instanceof Date && !Number.isNaN(dateObj.getTime());
    }

    function getYmdForDate(dateObj, timeZone = TIME_ZONE) {
        if (!isValidDate(dateObj)) return '';

        try {
            const formatter = new Intl.DateTimeFormat('en-CA', {
                timeZone,
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
            });
            const parts = formatter.formatToParts(dateObj);
            const year = parts.find((part) => part.type === 'year')?.value || '1970';
            const month = parts.find((part) => part.type === 'month')?.value || '01';
            const day = parts.find((part) => part.type === 'day')?.value || '01';
            return `${year}-${month}-${day}`;
        } catch (_) {
            return '';
        }
    }

    function createDateFromYmd(ymd) {
        const match = normalizeText(ymd).match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (!match) return null;
        const year = Number(match[1]);
        const month = Number(match[2]);
        const day = Number(match[3]);
        const dateObj = new Date(year, month - 1, day, 12, 0, 0, 0);
        return isValidDate(dateObj) ? dateObj : null;
    }

    function parseDate(value) {
        if (!value) return null;

        if (typeof value === 'object' && typeof value.toDate === 'function') {
            const dateObj = value.toDate();
            return isValidDate(dateObj) ? dateObj : null;
        }

        if (typeof value === 'object' && typeof value.seconds === 'number') {
            const dateObj = new Date(value.seconds * 1000);
            return isValidDate(dateObj) ? dateObj : null;
        }

        if (value instanceof Date) {
            return isValidDate(value) ? value : null;
        }

        if (typeof value === 'number' || (typeof value === 'string' && /^\d{13}$/.test(value))) {
            const dateObj = new Date(Number(value));
            return isValidDate(dateObj) ? dateObj : null;
        }

        const raw = normalizeText(value);
        if (!raw) return null;

        if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
            const [year, month, day] = raw.split('-').map(Number);
            const dateObj = new Date(year, month - 1, day, 12, 0, 0, 0);
            return isValidDate(dateObj) ? dateObj : null;
        }

        const parsed = new Date(raw);
        return isValidDate(parsed) ? parsed : null;
    }

    function toYmd(value) {
        const dateObj = parseDate(value);
        if (dateObj) return getYmdForDate(dateObj);

        const raw = normalizeText(value);
        return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : '';
    }

    function fmtDate(value) {
        const ymd = toYmd(value);
        if (!ymd) return '—';
        const [year, month, day] = ymd.split('-').map(Number);
        const dateObj = new Date(Date.UTC(year, month - 1, day));
        return new Intl.DateTimeFormat('en-US', {
            year: 'numeric',
            month: 'short',
            day: 'numeric',
            timeZone: 'UTC',
        }).format(dateObj);
    }

    function formatGeneratedDate() {
        return new Intl.DateTimeFormat('en-US', {
            timeZone: TIME_ZONE,
            year: 'numeric',
            month: 'long',
            day: 'numeric',
        }).format(new Date());
    }

    function todayYmd() {
        return getYmdForDate(new Date(), TIME_ZONE);
    }

    function toMillis(value) {
        const dateObj = value instanceof Date ? value : parseDate(value);
        return isValidDate(dateObj) ? dateObj.getTime() : 0;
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
        const fallback = new Date();
        fallback.setHours(12, 0, 0, 0);
        return createDateFromYmd(todayYmd()) || fallback;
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
        const lastDay = new Date(year, month + 1, 0).getDate();
        const weeks = [];

        for (let day = 1; day <= lastDay; day += 7) {
            const start = new Date(year, month, day, 12, 0, 0, 0);
            const end = new Date(year, month, Math.min(day + 6, lastDay), 12, 0, 0, 0);
            weeks.push({ start, end });
        }

        return weeks;
    }

    function getWeekContext() {
        const anchor = getReferenceDate();
        const start = startOfDay(addDays(anchor, -anchor.getDay()));
        const end = endOfDay(addDays(start, 6));

        return {
            period: 'week',
            isCurrentPeriod: true,
            start,
            end,
            labels: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
            rangeLabel: formatWeekRangeLabel(start, end),
            indexer(dateObj) {
                const ymd = getYmdForDate(dateObj);
                if (!ymd || ymd < getYmdForDate(start) || ymd > getYmdForDate(end)) return -1;
                return createDateFromYmd(ymd)?.getDay?.() ?? -1;
            },
        };
    }

    function getMonthContext() {
        const anchor = getReferenceDate();
        const year = anchor.getFullYear();
        const month = anchor.getMonth();
        const weeks = getWeeksInMonth(year, month);

        return {
            period: 'month',
            isCurrentPeriod: true,
            year,
            month,
            start: startOfDay(new Date(year, month, 1)),
            end: endOfDay(new Date(year, month + 1, 0)),
            labels: Array.from({ length: weeks.length }, (_, idx) => `W${idx + 1}`),
            rangeLabel: formatMonthYear(anchor),
            indexer(dateObj) {
                const ymd = getYmdForDate(dateObj);
                const match = ymd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
                if (!match) return -1;
                if (Number(match[1]) !== year || Number(match[2]) !== month + 1) return -1;
                return Math.floor((Number(match[3]) - 1) / 7);
            },
        };
    }

    function getYearContext() {
        const anchor = addYears(getReferenceDate(), 0);
        const year = anchor.getFullYear();

        return {
            period: 'year',
            isCurrentPeriod: true,
            year,
            start: startOfDay(new Date(year, 0, 1)),
            end: endOfDay(new Date(year, 11, 31)),
            labels: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
            rangeLabel: String(year),
            indexer(dateObj) {
                const ymd = getYmdForDate(dateObj);
                const match = ymd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
                if (!match || Number(match[1]) !== year) return -1;
                return Number(match[2]) - 1;
            },
        };
    }

    function getPeriodContext(periodKey) {
        const safeKey = ['week', 'month', 'year'].includes(norm(periodKey)) ? norm(periodKey) : 'month';
        if (safeKey === 'week') return getWeekContext();
        if (safeKey === 'year') return getYearContext();
        return getMonthContext();
    }

    function getReportPeriodInfo(periodKey) {
        const safeKey = ['week', 'month', 'year'].includes(norm(periodKey)) ? norm(periodKey) : 'month';
        return {
            key: safeKey,
            label: PERIOD_LABELS[safeKey] || '',
            context: getPeriodContext(safeKey),
        };
    }

    function isDateWithinContext(dateObj, context) {
        const ymd = getYmdForDate(dateObj);
        if (!ymd) return false;
        return ymd >= getYmdForDate(context.start) && ymd <= getYmdForDate(context.end);
    }

    function filterItemsByContext(items, getDate, context) {
        return (Array.isArray(items) ? items : []).filter((item) => isDateWithinContext(getDate(item), context));
    }

    function buildBucketSeries(context, items, getDate, getValue, aggregate = 'sum') {
        const buckets = Array.from({ length: context.labels.length }, () => []);

        (Array.isArray(items) ? items : []).forEach((item) => {
            const idx = context.indexer(getDate(item));
            if (idx < 0 || idx >= buckets.length) return;
            buckets[idx].push(Number(getValue(item) || 0));
        });

        return buckets.map((values) => {
            if (!values.length) return 0;
            const sum = values.reduce((acc, value) => acc + Number(value || 0), 0);
            return aggregate === 'average' ? sum / values.length : sum;
        });
    }

    function normalizeRoomStatus(value) {
        const raw = norm(value);
        if (raw === 'occupied') return 'occupied';
        if (raw === 'maintenance' || raw === 'under maintenance') return 'maintenance';
        return 'vacant';
    }

    function normalizeRoomKey(value) {
        return normalizeText(value).toLowerCase();
    }

    function isCurrentTenantAssignment(tenant) {
        const status = norm(tenant?.status || tenant?.paymentStatus);
        return !['past', 'inactive', 'deleted', 'rejected'].includes(status);
    }

    function resolveTenantCheckinDate(tenant) {
        return (
            parseDate(tenant?.checkin) ||
            parseDate(tenant?.checkIn) ||
            parseDate(tenant?.checkInDate) ||
            parseDate(tenant?.moveInDate) ||
            parseDate(tenant?.registrationDate) ||
            parseDate(tenant?.createdAt)
        );
    }

    function resolveTenantLeaseEndDate(tenant) {
        return parseDate(tenant?.leaseEnd) || parseDate(tenant?.leaseEndDate);
    }

    function isTenantOccupyingOnDate(tenant, dateObj) {
        if (!isValidDate(dateObj)) return false;

        const roomKey = normalizeRoomKey(tenant?.room ?? tenant?.roomNumber ?? tenant?.roomNo);
        if (!roomKey) return false;

        const status = norm(tenant?.status || tenant?.paymentStatus);
        if (status === 'rejected') return false;

        const checkin = resolveTenantCheckinDate(tenant);
        if (isValidDate(checkin) && checkin > dateObj) return false;

        let leaseEnd = resolveTenantLeaseEndDate(tenant);
        if (!leaseEnd && ['past', 'inactive', 'deleted'].includes(status)) {
            const implicitEnd = parseDate(tenant?.updatedAt);
            if (isValidDate(implicitEnd)) {
                leaseEnd = endOfDay(implicitEnd);
            }
        }

        if (isValidDate(leaseEnd) && leaseEnd < dateObj) return false;
        if (status === 'deleted' && !isValidDate(checkin)) return false;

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
                    assignedRoomSet.has(normalizeRoomKey(room?.roomNumber || room?.number || room?._id))
                ).length;
            } else {
                occupiedRooms = rooms.filter((room) =>
                    normalizeRoomStatus(room?.availability || room?.status) === 'occupied'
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
                occupiedRoomSet.has(normalizeRoomKey(room?.roomNumber || room?.number || room?._id))
            ).length;
            totalRooms = rooms.length;
        } else {
            occupiedRooms = occupiedRoomSet.size;
            totalRooms = occupiedRooms;
        }

        const rate = totalRooms > 0 ? Math.min(100, (occupiedRooms / totalRooms) * 100) : 0;
        return { occupiedRooms, totalRooms, rate };
    }

    function isFutureDate(dateObj, today) {
        return getYmdForDate(dateObj) > today;
    }

    function getOccupancyRateForDate(dateObj, context, dataSource, today, currentSnapshot) {
        const dateYmd = getYmdForDate(dateObj);
        if (context.isCurrentPeriod && dateYmd === today) {
            return Math.max(0, Math.min(100, Number(currentSnapshot?.rate || 0)));
        }

        const snapshot = getOccupancySnapshotForDate(dateObj, dataSource);
        return Math.max(0, Math.min(100, Number(snapshot?.rate || 0)));
    }

    function buildOccupancyTrendSeries(context, dataSource) {
        const data = Array(context.labels.length).fill(0);
        const today = todayYmd();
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

                if (context.isCurrentPeriod && isFutureDate(dateObj, today)) {
                    data[idx] = 0;
                    return;
                }

                data[idx] = getOccupancyRateForDate(dateObj, context, dataSource, today, currentSnapshot);
            });

            return data;
        }

        if (context.period === 'month') {
            const lastDay = new Date(context.year, context.month + 1, 0).getDate();
            const bucketValues = Array.from({ length: context.labels.length }, () => []);

            for (let day = 1; day <= lastDay; day += 1) {
                const dateObj = new Date(context.year, context.month, day, 12, 0, 0, 0);
                if (context.isCurrentPeriod && isFutureDate(dateObj, today)) continue;

                const idx = context.indexer(dateObj);
                if (idx < 0 || idx >= bucketValues.length) continue;
                bucketValues[idx].push(
                    getOccupancyRateForDate(dateObj, context, dataSource, today, currentSnapshot)
                );
            }

            bucketValues.forEach((values, idx) => {
                if (!values.length) return;
                const sum = values.reduce((acc, value) => acc + Number(value || 0), 0);
                data[idx] = sum / values.length;
            });

            return data;
        }

        const bucketValues = Array.from({ length: context.labels.length }, () => []);

        for (let month = 0; month < 12; month += 1) {
            const monthEndDay = new Date(context.year, month + 1, 0).getDate();
            for (let day = 1; day <= monthEndDay; day += 1) {
                const dateObj = new Date(context.year, month, day, 12, 0, 0, 0);
                if (context.isCurrentPeriod && isFutureDate(dateObj, today)) continue;

                const idx = context.indexer(dateObj);
                if (idx < 0 || idx >= bucketValues.length) continue;
                bucketValues[idx].push(
                    getOccupancyRateForDate(dateObj, context, dataSource, today, currentSnapshot)
                );
            }
        }

        bucketValues.forEach((values, idx) => {
            if (!values.length) return;
            const sum = values.reduce((acc, value) => acc + Number(value || 0), 0);
            data[idx] = sum / values.length;
        });

        return data;
    }

    function normalizePaymentStatusKey(value) {
        const raw = norm(value);
        if (raw === 'posted' || raw === 'paid') return 'paid';
        if (raw === 'voided') return 'voided';
        if (raw === 'overdue') return 'overdue';
        return raw || 'pending';
    }

    function getPaymentEffectiveStatus(payment, today = todayYmd()) {
        const rawStatus = normalizePaymentStatusKey(payment?.status);
        if (rawStatus === 'voided') return 'voided';
        if (rawStatus === 'paid') return 'paid';

        const dueYmd = toYmd(payment?.dueDate);
        if (rawStatus === 'overdue') return 'overdue';
        if (dueYmd && dueYmd < today) return 'overdue';
        return 'pending';
    }

    function getPaymentReportDate(payment, status) {
        if (status === 'paid') {
            return parseDate(payment?.paidOn) || parseDate(payment?.createdAt) || parseDate(payment?.updatedAt);
        }

        return parseDate(payment?.dueDate) || parseDate(payment?.createdAt) || parseDate(payment?.updatedAt);
    }

    function getPaymentAmount(payment) {
        return toNumber(payment?.amount, toNumber(payment?.totalAmount, 0));
    }

    function annotatePayment(payment, today = todayYmd()) {
        const status = getPaymentEffectiveStatus(payment, today);
        const reportDate = getPaymentReportDate(payment, status);
        return {
            ...payment,
            _reportStatus: status,
            _reportDate: reportDate,
            _reportYmd: getYmdForDate(reportDate),
            _reportAmount: getPaymentAmount(payment),
        };
    }

    function getPeriodPaymentGroups(payments, periodInfo) {
        const today = todayYmd();
        const annotated = (Array.isArray(payments) ? payments : [])
            .map((payment) => annotatePayment(payment, today))
            .filter((payment) => payment._reportStatus !== 'voided')
            .filter((payment) => isDateWithinContext(payment._reportDate, periodInfo.context));

        return {
            all: annotated,
            paid: annotated.filter((payment) => payment._reportStatus === 'paid'),
            pending: annotated.filter((payment) => payment._reportStatus === 'pending'),
            overdue: annotated.filter((payment) => payment._reportStatus === 'overdue'),
        };
    }

    function getTicketDate(ticket) {
        return parseDate(ticket?.createdAt) || parseDate(ticket?.timestamp) || parseDate(ticket?.updatedAt);
    }

    function getPaymentTypeBreakdown(payments) {
        const typeMap = {};
        (Array.isArray(payments) ? payments : []).forEach((payment) => {
            const type = normalizeText(payment?.type) || 'Monthly Rent';
            typeMap[type] = (typeMap[type] || 0) + Number(payment?._reportAmount || 0);
        });
        const labels = Object.keys(typeMap);
        return {
            labels,
            values: labels.map((label) => Math.round(typeMap[label])),
        };
    }

    /* ── Data Loader ──────────────────────────────────────────── */
    async function fetchCollectionRows(collectionName) {
        if (!window.db) return [];
        const snap = await window.db.collection(collectionName).get();
        return snap.docs.map((doc) => ({ _id: doc.id, ...(doc.data() || {}) }));
    }

    async function loadData() {
        if (cachedData) return cachedData;
        const cacheBackedData = {
            tenants: hasCachedArray(REPORT_CACHE_KEYS.TENANTS) ? readCachedArray(REPORT_CACHE_KEYS.TENANTS) : null,
            rooms: hasCachedArray(REPORT_CACHE_KEYS.ROOMS) ? readCachedArray(REPORT_CACHE_KEYS.ROOMS) : null,
            payments: hasCachedArray(REPORT_CACHE_KEYS.PAYMENTS) ? readCachedArray(REPORT_CACHE_KEYS.PAYMENTS) : null,
            tickets: hasCachedArray(REPORT_CACHE_KEYS.TICKETS) ? readCachedArray(REPORT_CACHE_KEYS.TICKETS) : null,
        };

        const needTenants = cacheBackedData.tenants === null;
        const needRooms = cacheBackedData.rooms === null;
        const needPayments = cacheBackedData.payments === null;
        const needTickets = cacheBackedData.tickets === null;

        if (!window.db && (needTenants || needRooms || needPayments || needTickets)) {
            cachedData = {
                tenants: cacheBackedData.tenants || [],
                rooms: cacheBackedData.rooms || [],
                payments: cacheBackedData.payments || [],
                tickets: cacheBackedData.tickets || [],
            };
            return cachedData;
        }

        const [tenants, rooms, payments, tickets] = await Promise.all([
            needTenants ? fetchCollectionRows('managed_tenants').catch(() => []) : Promise.resolve(cacheBackedData.tenants || []),
            needRooms ? fetchCollectionRows('rooms').catch(() => []) : Promise.resolve(cacheBackedData.rooms || []),
            needPayments ? fetchCollectionRows('managed_payments').catch(() => []) : Promise.resolve(cacheBackedData.payments || []),
            needTickets ? fetchCollectionRows('supportTickets').catch(() => []) : Promise.resolve(cacheBackedData.tickets || []),
        ]);

        cachedData = {
            tenants,
            rooms,
            payments,
            tickets,
        };
        return cachedData;
    }

    async function getPropertyInfo() {
        try {
            const snap = await window.db.collection('public_settings').doc('property').get();
            if (snap.exists) return snap.data() || {};
        } catch (_) {}

        try {
            return JSON.parse(localStorage.getItem('quarto_property_info') || '{}');
        } catch (_) {
            return {};
        }
    }

    /* ── SVG Charts ───────────────────────────────────────────── */
    function svgBar(labels, values, color = '#0f4c81', title = '') {
        const W = 520;
        const H = 160;
        const padL = 52;
        const padB = 32;
        const padT = 18;
        const padR = 16;
        const innerW = W - padL - padR;
        const innerH = H - padT - padB;
        const safeLabels = Array.isArray(labels) && labels.length ? labels : ['No Data'];
        const safeValues = Array.isArray(values) && values.length ? values : [0];
        const max = Math.max(...safeValues, 1);
        const barW = Math.max(8, Math.floor(innerW / safeLabels.length) - 6);
        const gap = Math.floor(innerW / safeLabels.length);

        let bars = '';
        let labelHtml = '';
        let valueHtml = '';

        safeValues.forEach((value, index) => {
            const numericValue = Number(value || 0);
            const barHeight = Math.round((numericValue / max) * innerH);
            const x = padL + index * gap + Math.floor((gap - barW) / 2);
            const y = padT + innerH - barHeight;

            bars += `<rect x="${x}" y="${y}" width="${barW}" height="${barHeight}" rx="3" fill="${color}" opacity="0.87"/>`;
            valueHtml += `<text x="${x + barW / 2}" y="${y - 4}" text-anchor="middle" font-size="8" fill="#374151">${numericValue > 0 ? (numericValue > 999 ? `${(numericValue / 1000).toFixed(1)}k` : numericValue) : ''}</text>`;
            labelHtml += `<text x="${x + barW / 2}" y="${H - padB + 12}" text-anchor="middle" font-size="8" fill="#6b7280">${esc(safeLabels[index])}</text>`;
        });

        let yTicks = '';
        [0, 0.25, 0.5, 0.75, 1].forEach((fraction) => {
            const yPos = padT + innerH - Math.round(fraction * innerH);
            const val = Math.round(fraction * max);
            yTicks += `<line x1="${padL}" x2="${W - padR}" y1="${yPos}" y2="${yPos}" stroke="#e5e7eb" stroke-width="0.8"/>`;
            yTicks += `<text x="${padL - 4}" y="${yPos + 3}" text-anchor="end" font-size="7.5" fill="#9ca3af">${val > 999 ? `${(val / 1000).toFixed(1)}k` : val}</text>`;
        });

        return `<svg viewBox="0 0 ${W} ${H}" width="100%" style="display:block;max-width:${W}px" xmlns="http://www.w3.org/2000/svg">
  ${title ? `<text x="${W / 2}" y="12" text-anchor="middle" font-size="9" fill="#6b7280" font-weight="600">${esc(title)}</text>` : ''}
  ${yTicks}${bars}${valueHtml}${labelHtml}
</svg>`;
    }

    function svgDonut(slices, title = '') {
        const safeSlices = Array.isArray(slices) ? slices : [];
        const total = safeSlices.reduce((sum, slice) => sum + Number(slice?.value || 0), 0);
        const nonZeroSlices = safeSlices.filter((slice) => Number(slice?.value || 0) > 0);
        const cx = 60;
        const cy = 60;
        const radius = 38;
        const circumference = 2 * Math.PI * radius;
        const strokeWidth = 20;

        let segments = '';
        let legend = '';

        if (total > 0 && nonZeroSlices.length === 1) {
            const onlySlice = nonZeroSlices[0];
            segments = `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="none" stroke="${onlySlice.color}" stroke-width="${strokeWidth}" transform="rotate(-90 ${cx} ${cy})"/>`;
        } else if (total > 0) {
            let offset = 0;
            safeSlices.forEach((slice) => {
                const value = Number(slice?.value || 0);
                if (value <= 0) return;

                const segmentLength = (value / total) * circumference;
                segments += `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="none" stroke="${slice.color}" stroke-width="${strokeWidth}" stroke-linecap="butt" stroke-dasharray="${segmentLength} ${circumference - segmentLength}" stroke-dashoffset="${-offset}" transform="rotate(-90 ${cx} ${cy})"/>`;
                offset += segmentLength;
            });
        }

        safeSlices.forEach((slice, index) => {
            legend += `<rect x="128" y="${8 + index * 16}" width="10" height="10" rx="2" fill="${slice.color}"/>
<text x="142" y="${17 + index * 16}" font-size="8.5" fill="#374151">${esc(slice.label)} (${Number(slice.value || 0)})</text>`;
        });

        return `<svg viewBox="0 0 220 128" width="100%" style="max-width:220px;display:block" xmlns="http://www.w3.org/2000/svg">
  ${title ? `<text x="110" y="9" text-anchor="middle" font-size="9" fill="#6b7280" font-weight="600">${esc(title)}</text>` : ''}
  <circle cx="${cx}" cy="${cy}" r="${radius}" fill="none" stroke="#e2e8f0" stroke-width="${strokeWidth}"/>
  ${segments}
  <text x="${cx}" y="${cy + 3}" text-anchor="middle" font-size="10" font-weight="700" fill="#1f2937">${total}</text>
  <text x="${cx}" y="${cy + 13}" text-anchor="middle" font-size="7" fill="#6b7280">total</text>
  ${legend}
</svg>`;
    }

    /* ── Report Header (shared) ───────────────────────────────── */
    function reportHeader(prop, reportTitle, periodInfo) {
        return `<div class="rp-header">
  <div class="rp-logo"><span class="rpl-dark">Quar</span><span class="rpl-light">to</span> <span class="rpl-sub">${esc(prop.propertyName || 'Boarding House')}</span></div>
  ${prop.address ? `<div class="rp-addr">${esc(prop.address)}</div>` : ''}
  <div class="rp-meta"><strong>${esc(reportTitle)}</strong><br><span>Generated: ${esc(formatGeneratedDate())}</span>${periodInfo?.label ? `<br><span>Period: ${esc(periodInfo.label)}</span>` : ''}
  </div>
</div><hr class="rp-rule">`;
    }

    function statRow(stats) {
        return `<div class="rp-stats">${stats.map((stat) => `<div class="rp-stat">
  <div class="rp-stat-val">${esc(stat.value)}</div>
  <div class="rp-stat-lbl">${esc(stat.label)}</div>
</div>`).join('')}</div>`;
    }

    function table(headers, rows, caption = '') {
        const headHtml = headers.map((header) => `<th>${esc(header)}</th>`).join('');
        const rowHtml = rows.length
            ? rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')
            : `<tr><td colspan="${headers.length}" style="text-align:center;color:#9ca3af;padding:12px">No data available</td></tr>`;

        return `${caption ? `<p class="rp-caption">${esc(caption)}</p>` : ''}
<div class="rp-table-wrap"><table class="rp-table"><thead><tr>${headHtml}</tr></thead><tbody>${rowHtml}</tbody></table></div>`;
    }

    /* ── Shared styles injected once ─────────────────────────── */
    function ensureStyles() {
        if (document.getElementById('rp-styles')) return;

        const style = document.createElement('style');
        style.id = 'rp-styles';
        style.textContent = `
.rp-page{font-family:'Segoe UI',system-ui,sans-serif;font-size:11px;color:#1e293b;padding:24px 28px;max-width:740px;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:8px}
.rp-header{display:flex;flex-direction:column;gap:2px;margin-bottom:8px}
.rp-logo{font-size:17px;font-weight:800;letter-spacing:-0.5px}
.rpl-dark{color:#1e3a8a}.rpl-light{color:#3b82f6}.rpl-sub{font-size:11px;font-weight:500;color:#64748b;margin-left:6px}
.rp-addr{font-size:9px;color:#94a3b8}
.rp-meta{margin-top:4px;font-size:9px;color:#64748b;line-height:1.6}
.rp-meta strong{font-size:13px;color:#0f172a}
.rp-rule{border:none;border-top:2px solid #1e3a8a;margin:8px 0 14px}
.rp-stats{display:flex;gap:8px;margin-bottom:14px}
.rp-stat{flex:1;background:#f8fafc;border-radius:6px;padding:10px 8px;text-align:center;border:1px solid #e2e8f0}
.rp-stat-val{font-size:15px;font-weight:800;color:#0f4c81}
.rp-stat-lbl{font-size:8px;color:#64748b;margin-top:2px;text-transform:uppercase;letter-spacing:.4px}
.rp-section{margin-bottom:16px}
.rp-section-title{font-size:9px;font-weight:700;color:#64748b;letter-spacing:1px;text-transform:uppercase;margin-bottom:8px;padding-bottom:3px;border-bottom:1px solid #e2e8f0}
.rp-table-wrap{overflow-x:auto}
.rp-table{width:100%;border-collapse:collapse;font-size:9.5px}
.rp-table th{background:#1e3a8a;color:#fff;padding:6px 8px;text-align:left;font-weight:600;font-size:8.5px}
.rp-table td{padding:5px 8px;border-bottom:1px solid #f1f5f9;color:#334155;vertical-align:top}
.rp-table tr:nth-child(even) td{background:#f8fafc}
.rp-caption{font-size:8.5px;color:#94a3b8;margin-bottom:4px;font-style:italic}
.rp-charts{display:flex;gap:16px;margin-bottom:14px;align-items:flex-start;flex-wrap:wrap}
.rp-chart-box{flex:1;min-width:180px;background:#f8fafc;border-radius:6px;padding:10px;border:1px solid #e2e8f0}
.rp-chart-title{font-size:8.5px;font-weight:600;color:#64748b;margin-bottom:6px;text-transform:uppercase;letter-spacing:.5px}
.rp-badge{display:inline-block;padding:1px 6px;border-radius:10px;font-size:8px;font-weight:600}
.rp-badge.paid{background:#d1fae5;color:#065f46}.rp-badge.pending{background:#fef3c7;color:#92400e}.rp-badge.overdue{background:#fee2e2;color:#991b1b}
.rp-badge.occupied{background:#dbeafe;color:#1e40af}.rp-badge.vacant{background:#d1fae5;color:#065f46}.rp-badge.maintenance{background:#fef3c7;color:#92400e}
.rp-footer{margin-top:18px;padding-top:10px;border-top:1px solid #e2e8f0;font-size:8px;color:#94a3b8;text-align:center}
.rp-note{font-size:9px;color:#64748b;background:#eff6ff;border-left:3px solid #3b82f6;padding:7px 10px;border-radius:0 4px 4px 0;margin-bottom:10px}
@media print{.rp-page{border:none;padding:0;max-width:100%}@page{size:short;margin:15mm 12mm}}`;
        document.head.appendChild(style);
    }

    /* ════════════════════════════════════════════════════════
       REPORT GENERATORS
    ════════════════════════════════════════════════════════ */

    async function buildGeneralReport(data, prop, periodInfo) {
        const tenants = Array.isArray(data?.tenants) ? data.tenants : [];
        const rooms = Array.isArray(data?.rooms) ? data.rooms : [];
        const paymentGroups = getPeriodPaymentGroups(data?.payments, periodInfo);

        const activeTenants = tenants.filter((tenant) => isCurrentTenantAssignment(tenant)).length;
        const totalRooms = rooms.length;
        const occupied = rooms.filter((room) => normalizeRoomStatus(room?.availability || room?.status) === 'occupied').length;
        const vacant = rooms.filter((room) => normalizeRoomStatus(room?.availability || room?.status) === 'vacant').length;
        const maintenance = rooms.filter((room) => normalizeRoomStatus(room?.availability || room?.status) === 'maintenance').length;
        const revenue = paymentGroups.paid.reduce((sum, payment) => sum + Number(payment._reportAmount || 0), 0);
        const revenueSeries = buildBucketSeries(
            periodInfo.context,
            paymentGroups.paid,
            (payment) => payment._reportDate,
            (payment) => payment._reportAmount,
            'sum'
        );
        const overdueRows = [...paymentGroups.overdue]
            .sort((a, b) => toMillis(b._reportDate) - toMillis(a._reportDate))
            .slice(0, 10);

        return reportHeader(prop, 'General Summary Report', periodInfo) +
        statRow([
            { value: activeTenants, label: 'Active Tenants' },
            { value: `${occupied}/${totalRooms}`, label: 'Rooms Occupied' },
            { value: fmt(revenue), label: 'Total Revenue (Paid)' },
            { value: paymentGroups.overdue.length, label: 'Overdue Payments' },
        ]) +
        `<div class="rp-section"><div class="rp-section-title">Revenue Trend</div>
<div class="rp-charts"><div class="rp-chart-box" style="flex:2">
${svgBar(periodInfo.context.labels, revenueSeries.map((value) => Math.round(value)), '#0f4c81')}
</div><div class="rp-chart-box" style="flex:1">
<div class="rp-chart-title">Room Status</div>
${svgDonut([
            { label: 'Occupied', value: occupied, color: '#1e3a8a' },
            { label: 'Vacant', value: vacant, color: '#22c55e' },
            { label: 'Maintenance', value: maintenance, color: '#f59e0b' },
        ])}
</div></div></div>` +
        `<div class="rp-section"><div class="rp-section-title">Payment Overview</div>
<div class="rp-charts"><div class="rp-chart-box" style="flex:1">
<div class="rp-chart-title">Payment Status Distribution</div>
${svgDonut([
            { label: 'Paid', value: paymentGroups.paid.length, color: '#059669' },
            { label: 'Pending', value: paymentGroups.pending.length, color: '#f59e0b' },
            { label: 'Overdue', value: paymentGroups.overdue.length, color: '#ef4444' },
        ])}</div>
<div class="rp-chart-box" style="flex:2">
${svgBar(
            ['Paid', 'Pending', 'Overdue'],
            [paymentGroups.paid.length, paymentGroups.pending.length, paymentGroups.overdue.length],
            '#0f4c81'
        )}
</div></div></div>` +
        (paymentGroups.overdue.length ? `<div class="rp-section"><div class="rp-section-title">Overdue Payments Summary</div>` +
        table(
            ['Tenant', 'Room', 'Amount', 'Due Date'],
            overdueRows.map((payment) => [
                esc(payment.tenantName || '—'),
                esc(payment.room || '—'),
                fmt(payment._reportAmount),
                fmtDate(payment._reportDate || payment.dueDate),
            ]),
            paymentGroups.overdue.length > overdueRows.length ? `Showing ${overdueRows.length} of ${paymentGroups.overdue.length} overdue records` : ''
        ) + '</div>' : '') +
        `<div class="rp-footer">Auto-generated by Quarto Boarding House Management System</div>`;
    }

    async function buildFinancialReport(data, prop, periodInfo) {
        const paymentGroups = getPeriodPaymentGroups(data?.payments, periodInfo);
        const totalRevenue = paymentGroups.paid.reduce((sum, payment) => sum + Number(payment._reportAmount || 0), 0);
        const pendingAmount = paymentGroups.pending.reduce((sum, payment) => sum + Number(payment._reportAmount || 0), 0);
        const overdueAmount = paymentGroups.overdue.reduce((sum, payment) => sum + Number(payment._reportAmount || 0), 0);
        const revenueSeries = buildBucketSeries(
            periodInfo.context,
            paymentGroups.paid,
            (payment) => payment._reportDate,
            (payment) => payment._reportAmount,
            'sum'
        );
        const typeBreakdown = getPaymentTypeBreakdown(paymentGroups.paid);
        const recentPaid = [...paymentGroups.paid]
            .sort((a, b) => toMillis(b._reportDate) - toMillis(a._reportDate))
            .slice(0, 15);
        const pendingAndOverdue = [...paymentGroups.overdue, ...paymentGroups.pending]
            .sort((a, b) => toMillis(a._reportDate) - toMillis(b._reportDate))
            .slice(0, 12);

        return reportHeader(prop, 'Financial Report', periodInfo) +
        statRow([
            { value: fmt(totalRevenue), label: 'Total Revenue' },
            { value: fmt(pendingAmount), label: 'Pending Amount' },
            { value: fmt(overdueAmount), label: 'Overdue Amount' },
            { value: paymentGroups.paid.length, label: 'Paid Transactions' },
        ]) +
        `<div class="rp-section"><div class="rp-section-title">Revenue Trend</div>
${svgBar(periodInfo.context.labels, revenueSeries.map((value) => Math.round(value)), '#0f4c81')}</div>` +
        (typeBreakdown.labels.length ? `<div class="rp-section"><div class="rp-section-title">Revenue by Payment Type</div>
${svgBar(typeBreakdown.labels, typeBreakdown.values, '#3b82f6')}</div>` : '') +
        `<div class="rp-section"><div class="rp-section-title">Recent Paid Transactions</div>` +
        table(
            ['Tenant', 'Room', 'Type', 'Amount', 'Paid On', 'Method'],
            recentPaid.map((payment) => [
                esc(payment.tenantName || '—'),
                esc(payment.room || '—'),
                esc(payment.type || '—'),
                fmt(payment._reportAmount),
                fmtDate(payment._reportDate || payment.paidOn || payment.createdAt),
                esc(payment.method || '—'),
            ])
        ) + '</div>' +
        `<div class="rp-section"><div class="rp-section-title">Pending & Overdue</div>` +
        table(
            ['Tenant', 'Room', 'Amount', 'Due Date', 'Status'],
            pendingAndOverdue.map((payment) => [
                esc(payment.tenantName || '—'),
                esc(payment.room || '—'),
                fmt(payment._reportAmount),
                fmtDate(payment._reportDate || payment.dueDate),
                `<span class="rp-badge ${payment._reportStatus}">${esc(payment._reportStatus.charAt(0).toUpperCase() + payment._reportStatus.slice(1))}</span>`,
            ])
        ) + '</div>' +
        `<div class="rp-footer">Auto-generated by Quarto Boarding House Management System</div>`;
    }

    async function buildOccupancyReport(data, prop, periodInfo) {
        const rooms = Array.isArray(data?.rooms) ? data.rooms : [];
        const tenants = Array.isArray(data?.tenants) ? data.tenants : [];
        const occupied = rooms.filter((room) => normalizeRoomStatus(room?.availability || room?.status) === 'occupied').length;
        const vacant = rooms.filter((room) => normalizeRoomStatus(room?.availability || room?.status) === 'vacant').length;
        const maintenance = rooms.filter((room) => normalizeRoomStatus(room?.availability || room?.status) === 'maintenance').length;
        const rate = rooms.length ? ((occupied / rooms.length) * 100).toFixed(1) : '0.0';
        const occupancyTrend = buildOccupancyTrendSeries(periodInfo.context, { rooms, tenants });

        const roomRows = [...rooms]
            .sort((a, b) => String(a.roomNumber || a._id).localeCompare(String(b.roomNumber || b._id)))
            .map((room) => {
                const status = normalizeRoomStatus(room?.availability || room?.status);
                const roomNumber = normalizeText(room?.roomNumber || room?._id);
                const badge = status === 'occupied' ? 'occupied' : status === 'maintenance' ? 'maintenance' : 'vacant';
                const label = status === 'occupied' ? 'Occupied' : status === 'maintenance' ? 'Maintenance' : 'Vacant';
                const tenant = tenants.find((item) =>
                    normalizeRoomKey(item?.room) === normalizeRoomKey(roomNumber) && isCurrentTenantAssignment(item)
                );
                const tenantName = tenant ? `${tenant.firstName || ''} ${tenant.lastName || ''}`.trim() || tenant.fullName || tenant.name || '—' : '—';
                const rent = room?.monthlyRent || room?.rent ? fmt(room.monthlyRent || room.rent) : '—';
                return [
                    esc(roomNumber || '—'),
                    esc(room.type || room.roomType || '—'),
                    rent,
                    esc(tenantName),
                    `<span class="rp-badge ${badge}">${esc(label)}</span>`,
                ];
            });

        return reportHeader(prop, 'Occupancy Report', periodInfo) +
        statRow([
            { value: `${occupied}/${rooms.length}`, label: 'Rooms Occupied' },
            { value: `${rate}%`, label: 'Occupancy Rate' },
            { value: vacant, label: 'Vacant Rooms' },
            { value: maintenance, label: 'Under Maintenance' },
        ]) +
        `<div class="rp-section"><div class="rp-section-title">Room Status Distribution</div>
<div class="rp-charts">
<div class="rp-chart-box">
${svgDonut([
            { label: 'Occupied', value: occupied, color: '#1e3a8a' },
            { label: 'Vacant', value: vacant, color: '#22c55e' },
            { label: 'Maintenance', value: maintenance, color: '#f59e0b' },
        ])}
</div>
<div class="rp-chart-box" style="flex:2">
<div class="rp-chart-title">Occupancy Trend</div>
${svgBar(periodInfo.context.labels, occupancyTrend.map((value) => Math.round(value)), '#0f4c81')}
</div></div></div>` +
        `<div class="rp-section"><div class="rp-section-title">Room Details</div>` +
        table(['Room', 'Type', 'Monthly Rent', 'Current Tenant', 'Status'], roomRows) + '</div>' +
        `<div class="rp-footer">Auto-generated by Quarto Boarding House Management System</div>`;
    }

    async function buildTenantReport(data, prop, periodInfo) {
        const tenants = Array.isArray(data?.tenants) ? data.tenants : [];
        const activeTenants = tenants.filter((tenant) => isCurrentTenantAssignment(tenant));
        const inactiveTenants = tenants.filter((tenant) => !isCurrentTenantAssignment(tenant));
        const paymentGroups = getPeriodPaymentGroups(data?.payments, periodInfo);
        const payMap = {};

        paymentGroups.all.forEach((payment) => {
            const uid = normalizeText(payment.tenantUid || payment.tenantId || payment._id);
            if (!uid) return;
            if (!payMap[uid]) payMap[uid] = { paid: 0, pending: 0, overdue: 0 };
            payMap[uid][payment._reportStatus] += Number(payment._reportAmount || 0);
        });

        const tenantRows = activeTenants.map((tenant) => {
            const uid = normalizeText(tenant.uid || tenant._id);
            const paymentState = payMap[uid] || { paid: 0, pending: 0, overdue: 0 };
            const badge = paymentState.overdue > 0
                ? `<span class="rp-badge overdue">Overdue</span>`
                : paymentState.pending > 0
                    ? `<span class="rp-badge pending">Pending</span>`
                    : `<span class="rp-badge paid">Paid</span>`;
            const name = `${tenant.firstName || ''} ${tenant.lastName || ''}`.trim() || tenant.fullName || tenant.name || '—';
            return [
                esc(name),
                esc(tenant.room || '—'),
                esc(tenant.email || '—'),
                esc(tenant.phone || tenant.contactNumber || '—'),
                fmtDate(tenant.checkInDate || tenant.checkin || tenant.moveInDate || ''),
                badge,
            ];
        });

        const paidCount = activeTenants.filter((tenant) => {
            const paymentState = payMap[normalizeText(tenant.uid || tenant._id)];
            return !paymentState || (paymentState.overdue === 0 && paymentState.pending === 0);
        }).length;
        const pendingCount = activeTenants.filter((tenant) => {
            const paymentState = payMap[normalizeText(tenant.uid || tenant._id)];
            return paymentState && paymentState.overdue === 0 && paymentState.pending > 0;
        }).length;
        const overdueCount = activeTenants.filter((tenant) => {
            const paymentState = payMap[normalizeText(tenant.uid || tenant._id)];
            return paymentState && paymentState.overdue > 0;
        }).length;

        return reportHeader(prop, 'Tenant Report', periodInfo) +
        statRow([
            { value: activeTenants.length, label: 'Active Tenants' },
            { value: inactiveTenants.length, label: 'Past Tenants' },
            { value: paidCount, label: 'Fully Paid' },
            { value: overdueCount, label: 'Overdue' },
        ]) +
        `<div class="rp-section"><div class="rp-section-title">Tenant Payment Summary</div>
<div class="rp-charts"><div class="rp-chart-box">
${svgDonut([
            { label: 'Paid', value: paidCount, color: '#059669' },
            { label: 'Pending', value: pendingCount, color: '#f59e0b' },
            { label: 'Overdue', value: overdueCount, color: '#ef4444' },
        ])}
</div><div class="rp-chart-box" style="flex:2">
${svgBar(['Fully Paid', 'Has Pending', 'Has Overdue'], [paidCount, pendingCount, overdueCount], '#0f4c81')}
</div></div></div>` +
        `<div class="rp-section"><div class="rp-section-title">Active Tenant List</div>` +
        table(['Name', 'Room', 'Email', 'Phone', 'Check-In', 'Payment Status'], tenantRows) + '</div>' +
        `<div class="rp-footer">Auto-generated by Quarto Boarding House Management System</div>`;
    }

    async function buildMaintenanceReport(data, prop, periodInfo) {
        const rooms = Array.isArray(data?.rooms) ? data.rooms : [];
        const maintenanceRooms = rooms.filter((room) => normalizeRoomStatus(room?.availability || room?.status) === 'maintenance');
        const filteredTickets = filterItemsByContext(data?.tickets, getTicketDate, periodInfo.context);
        const openTickets = filteredTickets.filter((ticket) => ['open', 'pending', 'in progress'].includes(norm(ticket?.status)));
        const closedTickets = filteredTickets.filter((ticket) => ['resolved', 'closed', 'done'].includes(norm(ticket?.status)));
        const highPriority = filteredTickets.filter((ticket) => ['high', 'urgent'].includes(norm(ticket?.priority)));
        const statusCounts = {};

        filteredTickets.forEach((ticket) => {
            const status = norm(ticket?.status) || 'open';
            statusCounts[status] = (statusCounts[status] || 0) + 1;
        });

        const statusLabels = Object.keys(statusCounts).map((status) => status.charAt(0).toUpperCase() + status.slice(1));
        const statusValues = Object.values(statusCounts);
        const ticketRows = [...filteredTickets]
            .sort((a, b) => toMillis(getTicketDate(b)) - toMillis(getTicketDate(a)))
            .slice(0, 15)
            .map((ticket) => {
                const status = norm(ticket?.status) || 'open';
                const badge = ['resolved', 'closed', 'done'].includes(status)
                    ? `<span class="rp-badge paid">Closed</span>`
                    : `<span class="rp-badge pending">Open</span>`;
                return [
                    esc(ticket.title || ticket.subject || '—'),
                    esc(ticket.tenantName || ticket.submittedBy || '—'),
                    esc(ticket.room || '—'),
                    esc(ticket.category || '—'),
                    badge,
                    fmtDate(getTicketDate(ticket)),
                ];
            });

        const maintenanceRows = maintenanceRooms.map((room) => [
            esc(room.roomNumber || room._id || '—'),
            esc(room.type || room.roomType || '—'),
            esc(room.maintenanceNote || room.notes || 'Under maintenance'),
            `<span class="rp-badge maintenance">Maintenance</span>`,
        ]);

        return reportHeader(prop, 'Maintenance Report', periodInfo) +
        statRow([
            { value: maintenanceRooms.length, label: 'Rooms in Maintenance' },
            { value: filteredTickets.length, label: 'Total Tickets' },
            { value: openTickets.length, label: 'Open Tickets' },
            { value: highPriority.length, label: 'High Priority' },
        ]) +
        (filteredTickets.length ? `<div class="rp-section"><div class="rp-section-title">Ticket Status Overview</div>
<div class="rp-charts"><div class="rp-chart-box" style="flex:1">
${svgDonut([
            { label: 'Open', value: openTickets.length, color: '#f59e0b' },
            { label: 'Closed', value: closedTickets.length, color: '#22c55e' },
        ])}
</div><div class="rp-chart-box" style="flex:2">
${svgBar(statusLabels, statusValues, '#0f4c81')}
</div></div></div>` : `<div class="rp-note">No support tickets found for the selected period.</div>`) +
        (maintenanceRooms.length ? `<div class="rp-section"><div class="rp-section-title">Rooms Under Maintenance</div>` +
        table(['Room No.', 'Type', 'Notes', 'Status'], maintenanceRows) + '</div>' : '') +
        `<div class="rp-section"><div class="rp-section-title">Recent Support Tickets</div>` +
        table(['Title', 'Tenant', 'Room', 'Category', 'Status', 'Date'], ticketRows) + '</div>' +
        `<div class="rp-footer">Auto-generated by Quarto Boarding House Management System</div>`;
    }

    /* ════════════════════════════════════════════════════════
       PUBLIC API
    ════════════════════════════════════════════════════════ */

    async function generateReport(type) {
        currentReportType = type;
        cachedData = null;

        const content = document.getElementById('reportContent');
        if (!content) return;

        const labels = {
            general: 'General',
            financial: 'Financial',
            occupancy: 'Occupancy',
            tenant: 'Tenant',
            maintenance: 'Maintenance',
        };

        content.innerHTML = `<p style="text-align:center;padding:60px 20px;color:#64748b;">Loading ${labels[type] || type} Report...</p>`;
        ensureStyles();

        try {
            const [data, prop] = await Promise.all([loadData(), getPropertyInfo()]);
            const periodInfo = getReportPeriodInfo(document.getElementById('reportPeriod')?.value || 'month');

            let html = '';
            if (type === 'general') html = await buildGeneralReport(data, prop, periodInfo);
            else if (type === 'financial') html = await buildFinancialReport(data, prop, periodInfo);
            else if (type === 'occupancy') html = await buildOccupancyReport(data, prop, periodInfo);
            else if (type === 'tenant') html = await buildTenantReport(data, prop, periodInfo);
            else if (type === 'maintenance') html = await buildMaintenanceReport(data, prop, periodInfo);

            content.innerHTML = `<div class="rp-page">${html}</div>`;
        } catch (error) {
            console.error('Report generation failed:', error);
            content.innerHTML = `<p style="text-align:center;padding:60px 20px;color:#dc2626;">Failed to generate report: ${esc(error.message)}</p>`;
        }
    }

    async function printReport() {
        if (!currentReportType) {
            if (window.showNotification) {
                window.showNotification('Please generate a report first.', 'warning');
            } else {
                alert('Please generate a report first.');
            }
            return;
        }

        const page = document.querySelector('.rp-page');
        if (!page) return;

        const printWindow = window.open('', '_blank', 'width=800,height=900');
        if (!printWindow) return;

        const styles = document.getElementById('rp-styles')?.textContent || '';
        printWindow.document.write(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Report</title>
<style>${styles}body{margin:0;padding:14px}@page{size:215.9mm 279.4mm;margin:10mm}</style>
</head><body>${page.outerHTML}<script>window.onload=function(){window.print();}<\/script></body></html>`);
        printWindow.document.close();
    }

    async function exportReport() {
        printReport();
    }

    window.generateReport = generateReport;
    window.printReport = printReport;
    window.exportReport = exportReport;

    document.addEventListener('DOMContentLoaded', () => {
        const periodSelect = document.getElementById('reportPeriod');
        if (periodSelect) {
            periodSelect.addEventListener('change', () => {
                if (currentReportType) generateReport(currentReportType);
            });
        }
    });
})();
