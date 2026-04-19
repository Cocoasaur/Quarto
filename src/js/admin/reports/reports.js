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
    const REPORT_TYPE_LABELS = {
        general: 'General',
        financial: 'Financial',
        occupancy: 'Occupancy',
        tenant: 'Tenant',
        maintenance: 'Maintenance',
    };
    const COMBINED_REPORT_TYPES = [
        'general',
        'financial',
        'occupancy',
        'tenant',
        'maintenance',
    ];
    const REPORT_CACHE_KEYS = {
        TENANTS: 'quarto_tenants',
        ROOMS: 'quarto_rooms',
        PAYMENTS: 'quarto_managed_payments',
        TICKETS: 'quarto_tickets',
    };
    const TICKET_STATUS_META = [
        { key: 'pending', label: 'Pending', badgeClass: 'pending', color: '#f59e0b' },
        { key: 'approved', label: 'Approved', badgeClass: 'approved', color: '#22c55e' },
        { key: 'rejected', label: 'Rejected', badgeClass: 'rejected', color: '#ef4444' },
        { key: 'open', label: 'Open', badgeClass: 'open', color: '#3b82f6' },
        { key: 'in_progress', label: 'In Progress', badgeClass: 'in-progress', color: '#2563eb' },
        { key: 'resolved', label: 'Resolved', badgeClass: 'resolved', color: '#10b981' },
        { key: 'closed', label: 'Closed', badgeClass: 'closed', color: '#16a34a' },
        { key: 'cancelled', label: 'Cancelled', badgeClass: 'cancelled', color: '#f87171' },
        { key: 'other', label: 'Other', badgeClass: 'other', color: '#94a3b8' },
    ];

    let currentReportType = null;
    let cachedData = null;
    let cachedAuditLogRows = null;
    let cachedMaintenanceEntries = null;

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

    function norm(value) {
        return normalizeText(value).toLowerCase();
    }

    // Audit-log field humanization (used when audit snapshots are rendered in reports).
    const fieldNameMap = Object.freeze({
        firstName: 'First Name',
        lastName: 'Last Name',
        roomNumber: 'Room Number',
        roomType: 'Room Type',
        availability: 'Status',
        status: 'Status',
        approvalState: 'Approval Status',
        paymentStatus: 'Payment Status',
        amountDue: 'Amount Due',
        amountPaid: 'Amount Paid',
        totalAmount: 'Total Amount',
        dueDate: 'Due Date',
        paidOn: 'Paid On',
        billingPeriod: 'Billing Period',
        contactNumber: 'Contact Number',
        detailedDescription: 'Detailed Description',
        detailedExplanation: 'Detailed Explanation',
        maintenanceNote: 'Maintenance Note',
        notes: 'Notes',
    });

    const normalizedFieldNameMap = Object.freeze(
        Object.fromEntries(Object.entries(fieldNameMap).map(([key, value]) => [String(key).toLowerCase(), value]))
    );

    function toTitleCaseWords(value) {
        return normalizeText(value)
            .replace(/[._]+/g, ' ')
            .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
            .replace(/\b\w/g, (char) => char.toUpperCase());
    }

    function formatFieldName(field) {
        const lastSegment = normalizeText(field).split('.').pop();
        if (!lastSegment) return 'Field';
        const normalizedKey = String(lastSegment).toLowerCase();
        return normalizedFieldNameMap[normalizedKey] || toTitleCaseWords(lastSegment);
    }

    function humanizeDetailsText(text) {
        const raw = normalizeText(text);
        if (!raw) return raw;
        return raw.replace(/\b([a-z]+[A-Z][a-zA-Z]*)\b/g, (match) => {
            return formatFieldName(match);
        });
    }

    function getReportTypeLabel(type, fallback = '') {
        const key = norm(type);
        return REPORT_TYPE_LABELS[key] || fallback || normalizeText(type) || 'Report';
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

    function getTicketSubmittedDate(ticket) {
        return parseDate(ticket?.createdAt)
            || parseDate(ticket?.submittedAt)
            || parseDate(ticket?.timestamp)
            || parseDate(ticket?.updatedAt);
    }

    function getTicketUpdatedDate(ticket) {
        return parseDate(ticket?.updatedAt)
            || parseDate(ticket?.reviewedAt)
            || parseDate(ticket?.modifiedAt)
            || getTicketSubmittedDate(ticket);
    }

    function formatWords(value, fallback = '') {
        const text = normalizeText(value).replace(/[_-]+/g, ' ');
        if (!text) return fallback;

        return text
            .split(/\s+/)
            .filter(Boolean)
            .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
            .join(' ');
    }

    function normalizeEmail(value) {
        return normalizeText(value).toLowerCase();
    }

    function getTenantDisplayName(record, fallback = '') {
        if (!record) return normalizeText(fallback);

        const fullFromParts = [record?.firstName, record?.lastName].map(normalizeText).filter(Boolean).join(' ').trim();
        if (fullFromParts) return fullFromParts;

        return normalizeText(
            record?.fullName ||
            record?.tenantName ||
            record?.name ||
            record?.email ||
            record?.tenantEmail ||
            record?.emailAddress ||
            fallback
        );
    }

    function getTenantRoomValue(record) {
        return normalizeText(record?.room || record?.roomNumber || record?.roomNo);
    }

    function getRoomDisplayNumber(room) {
        return normalizeText(room?.roomNumber || room?.number || room?._id);
    }

    function formatRoomType(value) {
        const raw = norm(value);
        if (raw === 'bedspacer') return 'Bedspacer';
        if (raw === 'single') return 'Single';
        return formatWords(value, '—');
    }

    function formatRoomStatusLabel(value) {
        const status = normalizeRoomStatus(value);
        if (status === 'occupied') return 'Occupied';
        if (status === 'maintenance') return 'Maintenance';
        if (status === 'vacant') return 'Vacant';
        return formatWords(value, 'Unavailable');
    }

    function getRoomStatusBadgeClass(value) {
        const status = normalizeRoomStatus(value);
        if (status === 'occupied' || status === 'maintenance' || status === 'vacant') return status;
        return 'other';
    }

    function normalizeTicketStatus(value) {
        const raw = norm(value);
        if (!raw) return 'pending';
        if (raw === 'in progress' || raw === 'in_progress') return 'in_progress';
        if (raw === 'done') return 'closed';
        if (TICKET_STATUS_META.some((item) => item.key === raw)) return raw;
        return 'other';
    }

    function getTicketStatusMeta(statusKey) {
        return TICKET_STATUS_META.find((item) => item.key === statusKey) || TICKET_STATUS_META[TICKET_STATUS_META.length - 1];
    }

    function formatTicketStatusLabel(statusKey) {
        return getTicketStatusMeta(normalizeTicketStatus(statusKey)).label;
    }

    function getTicketStatusBadgeClass(statusKey) {
        return getTicketStatusMeta(normalizeTicketStatus(statusKey)).badgeClass;
    }

    function isOpenTicketStatus(statusKey) {
        return !['rejected', 'resolved', 'closed', 'cancelled'].includes(normalizeTicketStatus(statusKey));
    }

    function normalizeTicketPriorityKey(value) {
        const raw = norm(value);
        if (raw === 'urgent') return 'urgent';
        if (raw === 'high') return 'high';
        if (raw === 'medium') return 'medium';
        if (raw === 'low') return 'low';
        return 'other';
    }

    function formatTicketPriorityLabel(priorityKey) {
        return formatWords(priorityKey, 'Other');
    }

    function formatTicketCategory(value) {
        return formatWords(value, 'Other');
    }

    function buildTenantLookupMaps(tenants) {
        const byId = new Map();
        const byEmail = new Map();

        (Array.isArray(tenants) ? tenants : []).forEach((tenant) => {
            [
                tenant?.uid,
                tenant?.userUid,
                tenant?._id,
                tenant?.id,
                tenant?.tenantID,
                tenant?.tenantId,
                tenant?.tenantUid,
                tenant?.createdBy,
            ].map(normalizeText).filter(Boolean).forEach((key) => {
                if (!byId.has(key)) byId.set(key, tenant);
            });

            [tenant?.email, tenant?.tenantEmail, tenant?.emailAddress]
                .map(normalizeEmail)
                .filter(Boolean)
                .forEach((email) => {
                    if (!byEmail.has(email)) byEmail.set(email, tenant);
                });
        });

        return { byId, byEmail };
    }

    function resolveTicketTenantRecord(ticket, lookup) {
        const safeLookup = lookup || { byId: new Map(), byEmail: new Map() };

        const idMatch = [
            ticket?.tenantID,
            ticket?.tenantId,
            ticket?.tenantUid,
            ticket?.uid,
            ticket?.createdBy,
        ].map(normalizeText).find((key) => key && safeLookup.byId.has(key));

        if (idMatch) return safeLookup.byId.get(idMatch) || null;

        const emailMatch = [
            ticket?.tenantEmail,
            ticket?.emailAddress,
            ticket?.email,
            String(ticket?.submittedBy || '').includes('@') ? ticket?.submittedBy : '',
        ].map(normalizeEmail).find((email) => email && safeLookup.byEmail.has(email));

        return emailMatch ? safeLookup.byEmail.get(emailMatch) || null : null;
    }

    function annotateSupportTicket(ticket, lookup) {
        const tenantRecord = resolveTicketTenantRecord(ticket, lookup);
        const tenantName = normalizeText(ticket?.tenantName)
            || getTenantDisplayName(tenantRecord)
            || normalizeText(ticket?.submittedBy)
            || normalizeText(ticket?.emailAddress)
            || '—';
        const roomValue = normalizeText(ticket?.roomNumber || ticket?.room || ticket?.roomNo)
            || getTenantRoomValue(tenantRecord)
            || '—';
        const statusKey = normalizeTicketStatus(ticket?.status);
        const priorityKey = normalizeTicketPriorityKey(ticket?.priority);
        const submittedDate = getTicketSubmittedDate(ticket);
        const updatedDate = getTicketUpdatedDate(ticket);

        return {
            ...ticket,
            _reportDate: submittedDate,
            _reportSubmittedDate: submittedDate,
            _reportUpdatedDate: updatedDate,
            _reportTenantName: tenantName,
            _reportRoom: roomValue,
            _reportStatus: statusKey,
            _reportStatusLabel: formatTicketStatusLabel(statusKey),
            _reportStatusBadgeClass: getTicketStatusBadgeClass(statusKey),
            _reportPriorityKey: priorityKey,
            _reportPriorityLabel: formatTicketPriorityLabel(priorityKey),
            _reportCategory: formatTicketCategory(ticket?.category),
            _reportTitle: normalizeText(ticket?.title || ticket?.subject) || '—',
        };
    }

    function normalizeSupportTickets(tickets, tenants) {
        const lookup = buildTenantLookupMaps(tenants);
        return (Array.isArray(tickets) ? tickets : []).map((ticket) => annotateSupportTicket(ticket, lookup));
    }

    function resolveTenantPeriodEndDate(tenant) {
        const explicitEnd = resolveTenantLeaseEndDate(tenant);
        if (isValidDate(explicitEnd)) return endOfDay(explicitEnd);

        const status = norm(tenant?.status || tenant?.paymentStatus);
        if (['past', 'inactive', 'deleted', 'rejected'].includes(status)) {
            const updatedAt = parseDate(tenant?.updatedAt);
            if (isValidDate(updatedAt)) {
                return endOfDay(updatedAt);
            }
        }

        return null;
    }

    function isTenantActiveDuringContext(tenant, context) {
        if (!tenant || !context) return false;

        const startDate = resolveTenantCheckinDate(tenant);
        const endDate = resolveTenantPeriodEndDate(tenant);
        const contextEnd = getContextEffectiveEndDate(context);

        if (isValidDate(startDate) && startOfDay(startDate) > contextEnd) return false;
        if (isValidDate(endDate) && endOfDay(endDate) < context.start) return false;

        if (!isValidDate(startDate) && !isValidDate(endDate)) {
            return isCurrentTenantAssignment(tenant);
        }

        return true;
    }

    function getTenantsActiveDuringContext(tenants, context) {
        return (Array.isArray(tenants) ? tenants : []).filter((tenant) => isTenantActiveDuringContext(tenant, context));
    }

    function countTenantCheckinsInContext(tenants, context) {
        return (Array.isArray(tenants) ? tenants : [])
            .filter((tenant) => isDateWithinContext(resolveTenantCheckinDate(tenant), context))
            .length;
    }

    function getTenantMatchKeys(tenant) {
        const keys = new Set();
        const uid = normalizeText(tenant?.uid || tenant?.tenantUid || tenant?.userUid || tenant?._id || tenant?.id);
        const id = String(tenant?.id ?? '').trim();
        const email = normalizeEmail(tenant?.email || tenant?.tenantEmail || tenant?.emailAddress);

        if (uid) keys.add(`uid:${uid}`);
        if (id) keys.add(`id:${id}`);
        if (email) keys.add(`email:${email}`);
        return keys;
    }

    function ticketMatchesTenant(ticket, tenantKeys) {
        if (!tenantKeys || tenantKeys.size === 0) return false;

        const ticketUid = normalizeText(ticket?.tenantUid || ticket?.tenantID || ticket?.tenantId || ticket?.tenantUid || ticket?.uid);
        const ticketId = String(ticket?.tenantId ?? ticket?.tenantID ?? '').trim();
        const ticketEmail = normalizeEmail(ticket?.tenantEmail || ticket?.emailAddress || ticket?.email);

        return tenantKeys.has(`uid:${ticketUid}`)
            || tenantKeys.has(`id:${ticketId}`)
            || tenantKeys.has(`email:${ticketEmail}`);
    }

    function paymentMatchesTenant(payment, tenantKeys) {
        if (!tenantKeys || tenantKeys.size === 0) return false;

        const paymentUid = normalizeText(payment?.tenantUid);
        const paymentId = String(payment?.tenantId ?? '').trim();
        const paymentEmail = normalizeEmail(payment?.tenantEmail);

        return tenantKeys.has(`uid:${paymentUid}`)
            || tenantKeys.has(`id:${paymentId}`)
            || tenantKeys.has(`email:${paymentEmail}`);
    }

    function buildTenantPaymentState(paymentGroups, tenant) {
        const tenantKeys = getTenantMatchKeys(tenant);
        const matchedPayments = (Array.isArray(paymentGroups?.all) ? paymentGroups.all : [])
            .filter((payment) => paymentMatchesTenant(payment, tenantKeys));

        const totals = {
            paid: 0,
            pending: 0,
            overdue: 0,
            totalRecords: matchedPayments.length,
        };

        matchedPayments.forEach((payment) => {
            const key = payment?._reportStatus;
            if (!Object.prototype.hasOwnProperty.call(totals, key)) return;
            totals[key] += Number(payment?._reportAmount || 0);
        });

        let summaryKey = 'other';
        let summaryLabel = 'No Record';

        if (totals.overdue > 0) {
            summaryKey = 'overdue';
            summaryLabel = 'Overdue';
        } else if (totals.pending > 0) {
            summaryKey = 'pending';
            summaryLabel = 'Pending';
        } else if (totals.totalRecords > 0) {
            summaryKey = 'paid';
            summaryLabel = 'Paid';
        }

        return {
            ...totals,
            summaryKey,
            summaryLabel,
        };
    }

    function formatMetricNumber(value, decimals = 1) {
        const numericValue = Number(value || 0);
        if (!Number.isFinite(numericValue)) return '0';

        const rounded = Number(numericValue.toFixed(decimals));
        return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(decimals);
    }

    function getContextEffectiveEndDate(context) {
        const todayDate = endOfDay(createDateFromYmd(todayYmd()) || new Date());
        if (context?.isCurrentPeriod && toMillis(todayDate) < toMillis(context?.end)) {
            return todayDate;
        }
        return endOfDay(context?.end || todayDate);
    }

    function getContextDatePoints(context) {
        const points = [];
        const start = startOfDay(context?.start || new Date());
        const end = getContextEffectiveEndDate(context);
        let cursor = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 12, 0, 0, 0);

        while (cursor <= end) {
            points.push(new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate(), 12, 0, 0, 0));
            cursor = addDays(cursor, 1);
        }

        if (!points.length) {
            points.push(new Date(end.getFullYear(), end.getMonth(), end.getDate(), 12, 0, 0, 0));
        }

        return points;
    }

    function getAuditSnapshotRoomStatus(snapshot) {
        if (!snapshot || typeof snapshot !== 'object') return '';
        return normalizeRoomStatus(snapshot?.availability || snapshot?.status);
    }

    function extractRoomNumberFromTargetLabel(label) {
        const text = normalizeText(label);
        return text ? text.replace(/^room\s+/i, '').trim() : '';
    }

    function buildRoomLookupMaps(rooms) {
        const byId = new Map();
        const byNumber = new Map();

        (Array.isArray(rooms) ? rooms : []).forEach((room) => {
            const id = normalizeText(room?.id || room?._id);
            const roomNumber = getRoomDisplayNumber(room);

            if (id) byId.set(id, room);
            if (roomNumber) byNumber.set(normalizeRoomKey(roomNumber), room);
        });

        return { byId, byNumber };
    }

    async function fetchAllAuditLogRows() {
        if (Array.isArray(cachedAuditLogRows)) return cachedAuditLogRows;

        const auditState = window.QuartoState || null;
        if (!auditState?.fetchAuditLogPage) {
            cachedAuditLogRows = [];
            return cachedAuditLogRows;
        }

        const rows = [];
        const seenIds = new Set();
        let lastVisible = null;
        let hasMore = true;
        let pageCount = 0;
        const MAX_PAGES = 4; // Hard cap at ~400 logs to prevent runaway read billing

        while (hasMore && pageCount < MAX_PAGES) {
            pageCount++;
            const result = await auditState.fetchAuditLogPage({
                limit: 100,
                startAfterDoc: lastVisible,
            });
            const pageRows = Array.isArray(result?.rows) ? result.rows : [];

            pageRows.forEach((row) => {
                const rowId = normalizeText(row?.id);
                if (!rowId || seenIds.has(rowId)) return;
                seenIds.add(rowId);
                rows.push(row);
            });

            if (!pageRows.length || !result?.hasMore || !result?.lastVisible) {
                hasMore = false;
            } else {
                lastVisible = result.lastVisible;
            }
        }

        cachedAuditLogRows = rows;
        return cachedAuditLogRows;
    }

    async function loadRoomMaintenanceEntries(rooms) {
        if (Array.isArray(cachedMaintenanceEntries)) return cachedMaintenanceEntries;

        const auditRows = await fetchAllAuditLogRows();
        const roomLookup = buildRoomLookupMaps(rooms);

        cachedMaintenanceEntries = auditRows
            .map((entry) => {
                const action = normalizeText(entry?.action);
                const beforeStatus = getAuditSnapshotRoomStatus(entry?.before);
                const afterStatus = getAuditSnapshotRoomStatus(entry?.after);
                const createdAt = parseDate(entry?.createdAt);

                if (!isValidDate(createdAt)) return null;

                const isMaintenanceEntry = action === 'room_added'
                    ? afterStatus === 'maintenance'
                    : action === 'room_updated'
                        ? beforeStatus !== 'maintenance' && afterStatus === 'maintenance'
                        : false;

                if (!isMaintenanceEntry) return null;

                const afterRoomNumber = normalizeText(entry?.after?.roomNumber || entry?.after?.number);
                const beforeRoomNumber = normalizeText(entry?.before?.roomNumber || entry?.before?.number);
                const targetId = normalizeText(entry?.targetId);
                const targetRoomNumber = extractRoomNumberFromTargetLabel(entry?.targetLabel);
                const roomRecord = roomLookup.byId.get(targetId)
                    || roomLookup.byNumber.get(normalizeRoomKey(afterRoomNumber || beforeRoomNumber || targetRoomNumber))
                    || null;
                const roomNumber = afterRoomNumber
                    || beforeRoomNumber
                    || getRoomDisplayNumber(roomRecord)
                    || targetRoomNumber
                    || targetId
                    || '—';
                const currentStatusLabel = roomRecord
                    ? formatRoomStatusLabel(roomRecord?.availability || roomRecord?.status)
                    : 'Unavailable';
                const currentStatusClass = roomRecord
                    ? getRoomStatusBadgeClass(roomRecord?.availability || roomRecord?.status)
                    : 'other';

                return {
                    id: normalizeText(entry?.id) || `maintenance_${targetId}_${roomNumber}_${createdAt.getTime()}`,
                    createdAt,
                    roomNumber,
                    roomType: formatRoomType(roomRecord?.roomType || roomRecord?.type || entry?.after?.roomType || entry?.before?.roomType),
                    notes: humanizeDetailsText(
                        entry?.after?.maintenanceNote ||
                        entry?.after?.notes ||
                        roomRecord?.maintenanceNote ||
                        roomRecord?.notes
                    ) || 'Under maintenance',
                    currentStatusLabel,
                    currentStatusClass,
                };
            })
            .filter(Boolean)
            .sort((left, right) => toMillis(right?.createdAt) - toMillis(left?.createdAt));

        return cachedMaintenanceEntries;
    }

    function isRoomAuditAction(action) {
        return ['room_added', 'room_updated', 'room_deleted'].includes(norm(action));
    }

    function mergeRoomSnapshotState(baseRoom, snapshot, fallbackRoomNumber = '') {
        const base = baseRoom && typeof baseRoom === 'object' ? baseRoom : {};
        const next = snapshot && typeof snapshot === 'object' ? snapshot : {};
        const roomNumber = normalizeText(
            next?.roomNumber ||
            next?.number ||
            base?.roomNumber ||
            base?.number ||
            fallbackRoomNumber
        );
        const roomType = normalizeText(next?.roomType || next?.type || base?.roomType || base?.type);
        const availability = normalizeText(next?.availability || next?.status || base?.availability || base?.status || 'Vacant');
        const notes = normalizeText(
            next?.maintenanceNote ||
            next?.notes ||
            base?.maintenanceNote ||
            base?.notes
        );

        return {
            ...base,
            ...next,
            _id: normalizeText(base?._id || base?.id || next?._id || next?.id),
            roomNumber,
            number: roomNumber,
            roomType,
            type: roomType,
            availability,
            status: availability,
            maintenanceNote: notes,
            notes,
        };
    }

    function buildRoomTimelineMap(rooms, auditRows) {
        const timelines = new Map();
        const roomAliasToKey = new Map();
        const roomIdToKey = new Map();

        function ensureTimelineForCandidates(candidates = [], currentRoom = null, roomId = '') {
            const normalizedCandidates = candidates
                .map((candidate) => normalizeRoomKey(candidate))
                .filter(Boolean);
            const normalizedRoomId = normalizeText(roomId);

            let key = normalizedRoomId && roomIdToKey.get(normalizedRoomId);
            if (!key) {
                key = normalizedCandidates
                    .map((candidate) => roomAliasToKey.get(candidate) || '')
                    .find(Boolean);
            }
            if (!key) {
                key = normalizedCandidates[0] || (normalizedRoomId ? `id:${normalizedRoomId}` : '');
            }
            if (!key) return null;

            if (!timelines.has(key)) {
                timelines.set(key, {
                    key,
                    currentRoom: null,
                    events: [],
                    aliases: new Set(),
                });
            }

            const timeline = timelines.get(key);

            if (currentRoom) {
                timeline.currentRoom = currentRoom;
            }

            normalizedCandidates.forEach((candidate) => {
                roomAliasToKey.set(candidate, key);
                timeline.aliases.add(candidate);
            });

            if (normalizedRoomId) {
                roomIdToKey.set(normalizedRoomId, key);
            }

            return timeline;
        }

        (Array.isArray(rooms) ? rooms : []).forEach((room) => {
            const roomId = normalizeText(room?._id || room?.id);
            const roomNumber = getRoomDisplayNumber(room);
            ensureTimelineForCandidates([roomNumber], room, roomId);
        });

        (Array.isArray(auditRows) ? auditRows : [])
            .filter((entry) => isRoomAuditAction(entry?.action))
            .forEach((entry) => {
                const beforeRoomNumber = normalizeText(entry?.before?.roomNumber || entry?.before?.number);
                const afterRoomNumber = normalizeText(entry?.after?.roomNumber || entry?.after?.number);
                const targetRoomNumber = extractRoomNumberFromTargetLabel(entry?.targetLabel);
                const targetId = normalizeText(entry?.targetId);
                const timeline = ensureTimelineForCandidates(
                    [afterRoomNumber, beforeRoomNumber, targetRoomNumber],
                    null,
                    targetId
                );

                if (!timeline) return;

                const createdAt = parseDate(entry?.createdAt);
                if (!isValidDate(createdAt)) return;

                timeline.events.push({
                    action: norm(entry?.action),
                    createdAt,
                    before: entry?.before && typeof entry.before === 'object' ? { ...entry.before } : null,
                    after: entry?.after && typeof entry.after === 'object' ? { ...entry.after } : null,
                });
            });

        timelines.forEach((timeline) => {
            timeline.events.sort((left, right) => toMillis(left?.createdAt) - toMillis(right?.createdAt));
        });

        return [...timelines.values()];
    }

    function resolveRoomStateAtDate(timeline, dateObj) {
        if (!timeline || !isValidDate(dateObj)) return null;

        const fallbackRoomNumber = normalizeText(timeline?.currentRoom?.roomNumber || timeline?.currentRoom?.number || [...(timeline?.aliases || [])][0] || '');
        const baseState = timeline?.currentRoom
            ? mergeRoomSnapshotState(timeline.currentRoom, null, fallbackRoomNumber)
            : null;
        const roomCreatedAt = parseDate(timeline?.currentRoom?.createdAt);
        const events = Array.isArray(timeline?.events) ? timeline.events : [];

        if (!events.length) {
            if (isValidDate(roomCreatedAt) && startOfDay(roomCreatedAt) > endOfDay(dateObj)) {
                return null;
            }
            return baseState;
        }

        let state = null;
        const targetMs = toMillis(dateObj);

        for (const event of events) {
            const eventMs = toMillis(event?.createdAt);

            if (eventMs > targetMs) {
                if (state !== null) {
                    break;
                }

                if (event?.action === 'room_added') {
                    return null;
                }

                if (event?.action === 'room_updated' || event?.action === 'room_deleted') {
                    return mergeRoomSnapshotState(
                        timeline.currentRoom,
                        event?.before,
                        beforeRoomNumberFromEvent(event) || fallbackRoomNumber
                    );
                }

                break;
            }

            if (event?.action === 'room_deleted') {
                state = null;
                continue;
            }

            if (event?.action === 'room_added' || event?.action === 'room_updated') {
                state = mergeRoomSnapshotState(
                    timeline.currentRoom,
                    event?.after,
                    afterRoomNumberFromEvent(event) || fallbackRoomNumber
                );
            }
        }

        if (state !== null) {
            return state;
        }

        const lastPastEvent = [...events].reverse().find((event) => toMillis(event?.createdAt) <= targetMs);
        if (lastPastEvent?.action === 'room_deleted') {
            return null;
        }

        if (isValidDate(roomCreatedAt) && startOfDay(roomCreatedAt) > endOfDay(dateObj)) {
            return null;
        }

        return baseState;
    }

    function beforeRoomNumberFromEvent(event) {
        return normalizeText(event?.before?.roomNumber || event?.before?.number);
    }

    function afterRoomNumberFromEvent(event) {
        return normalizeText(event?.after?.roomNumber || event?.after?.number);
    }

    function buildRoomSnapshotForDate(dateObj, roomTimelines, tenants) {
        const snapshotRooms = [];
        let occupiedRooms = 0;
        let maintenanceRooms = 0;
        let vacantRooms = 0;

        (Array.isArray(roomTimelines) ? roomTimelines : []).forEach((timeline) => {
            const roomState = resolveRoomStateAtDate(timeline, dateObj);
            if (!roomState) return;

            const roomNumber = getRoomDisplayNumber(roomState);
            const occupantList = (Array.isArray(tenants) ? tenants : [])
                .filter((tenant) =>
                    normalizeRoomKey(tenant?.room ?? tenant?.roomNumber ?? tenant?.roomNo) === normalizeRoomKey(roomNumber)
                    && isTenantOccupyingOnDate(tenant, dateObj)
                );
            const isOccupied = occupantList.length > 0;
            const rawStatus = normalizeRoomStatus(roomState?.availability || roomState?.status);
            const effectiveStatus = isOccupied ? 'occupied' : rawStatus === 'maintenance' ? 'maintenance' : 'vacant';

            if (isOccupied) occupiedRooms += 1;
            else if (rawStatus === 'maintenance') maintenanceRooms += 1;
            else vacantRooms += 1;

            snapshotRooms.push({
                ...roomState,
                roomNumber,
                _snapshotRawStatus: rawStatus,
                _snapshotStatus: effectiveStatus,
                _snapshotOccupants: occupantList,
            });
        });

        snapshotRooms.sort((left, right) => String(left?.roomNumber || '').localeCompare(String(right?.roomNumber || '')));

        const totalRooms = snapshotRooms.length;
        const rate = totalRooms > 0 ? Math.min(100, (occupiedRooms / totalRooms) * 100) : 0;

        return {
            date: dateObj,
            rooms: snapshotRooms,
            totalRooms,
            occupiedRooms,
            maintenanceRooms,
            vacantRooms,
            rate,
        };
    }

    async function buildHistoricalRoomDataset(context, rooms, tenants) {
        const auditRows = await fetchAllAuditLogRows();
        const roomTimelines = buildRoomTimelineMap(rooms, auditRows);
        const datePoints = getContextDatePoints(context);
        const dailySnapshots = datePoints.map((dateObj) => buildRoomSnapshotForDate(dateObj, roomTimelines, tenants));
        const endSnapshot = dailySnapshots[dailySnapshots.length - 1]
            || buildRoomSnapshotForDate(getContextEffectiveEndDate(context), roomTimelines, tenants);

        return {
            datePoints,
            dailySnapshots,
            endSnapshot,
        };
    }

    function averageSnapshotMetric(dailySnapshots, metricKey) {
        const values = (Array.isArray(dailySnapshots) ? dailySnapshots : [])
            .map((snapshot) => Number(snapshot?.[metricKey] || 0));

        if (!values.length) return 0;
        return values.reduce((sum, value) => sum + value, 0) / values.length;
    }

    function buildAverageRoomStatusSlices(dailySnapshots) {
        return [
            { label: 'Occupied', value: Number(averageSnapshotMetric(dailySnapshots, 'occupiedRooms').toFixed(1)), color: '#1e3a8a' },
            { label: 'Vacant', value: Number(averageSnapshotMetric(dailySnapshots, 'vacantRooms').toFixed(1)), color: '#22c55e' },
            { label: 'Maintenance', value: Number(averageSnapshotMetric(dailySnapshots, 'maintenanceRooms').toFixed(1)), color: '#f59e0b' },
        ];
    }

    async function buildPeriodDerivedData(data, periodInfo) {
        const rooms = Array.isArray(data?.rooms) ? data.rooms : [];
        const allTenants = Array.isArray(data?.tenants) ? data.tenants : [];
        const paymentGroups = getPeriodPaymentGroups(data?.payments, periodInfo);
        const historicalTenants = getTenantsActiveDuringContext(allTenants, periodInfo.context);
        const checkinsDuringPeriod = countTenantCheckinsInContext(allTenants, periodInfo.context);
        const normalizedTickets = normalizeSupportTickets(data?.tickets, allTenants);
        const filteredTickets = filterItemsByContext(
            normalizedTickets,
            (ticket) => ticket?._reportSubmittedDate,
            periodInfo.context
        );
        const historicalRooms = await buildHistoricalRoomDataset(periodInfo.context, rooms, allTenants);
        const occupancyTrend = buildBucketSeries(
            periodInfo.context,
            historicalRooms.dailySnapshots,
            (snapshot) => snapshot?.date,
            (snapshot) => snapshot?.rate,
            'average'
        );
        const maintenanceEntries = (await loadRoomMaintenanceEntries(rooms))
            .filter((entry) => isDateWithinContext(entry?.createdAt, periodInfo.context));

        return {
            paymentGroups,
            historicalTenants,
            checkinsDuringPeriod,
            historicalRooms,
            occupancyTrend,
            averageOccupiedRooms: averageSnapshotMetric(historicalRooms.dailySnapshots, 'occupiedRooms'),
            averageVacantRooms: averageSnapshotMetric(historicalRooms.dailySnapshots, 'vacantRooms'),
            averageMaintenanceRooms: averageSnapshotMetric(historicalRooms.dailySnapshots, 'maintenanceRooms'),
            averageOccupancyRate: averageSnapshotMetric(historicalRooms.dailySnapshots, 'rate'),
            averageRoomStatusSlices: buildAverageRoomStatusSlices(historicalRooms.dailySnapshots),
            filteredTickets,
            maintenanceEntries,
        };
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

    function parseStoredArray(key) {
        try {
            const parsed = JSON.parse(localStorage.getItem(key) || '[]');
            return Array.isArray(parsed) ? parsed : [];
        } catch (_) {
            return [];
        }
    }

    function mergeTicketCollectionRows(targetMap, rows) {
        (Array.isArray(rows) ? rows : []).forEach((row) => {
            const id = normalizeText(row?.id || row?._id);
            if (!id || targetMap.has(id)) return;
            targetMap.set(id, { id, ...(row || {}) });
        });
    }

    async function loadSupportTicketsForReports() {
        const merged = new Map();
        const ds = window.QuartoDataStore;

        // Use data-store TTL cache first to avoid redundant Firestore reads
        if (ds) {
            try {
                const rows = await ds.fetchWithTTL('supportTickets');
                mergeTicketCollectionRows(merged, rows || []);
            } catch (error) {
                console.warn('Could not load supportTickets via data-store:', error);
            }
        } else if (window.db?.collection) {
            try {
                const canonicalSnap = await window.db.collection('supportTickets').orderBy('createdAt', 'desc').limit(20).get();
                mergeTicketCollectionRows(
                    merged,
                    canonicalSnap.docs.map((doc) => ({ id: doc.id, ...(doc.data() || {}) }))
                );
            } catch (error) {
                console.warn('Could not load supportTickets for reports:', error);
            }
        }

        if (merged.size === 0) {
            mergeTicketCollectionRows(merged, parseStoredArray(REPORT_CACHE_KEYS.TICKETS));
        }

        return [...merged.values()];
    }

    /* ── Data Loader ──────────────────────────────────────────── */
    async function loadData() {
        if (cachedData) return cachedData;
        if (!window.db) {
            return {
                tenants: parseStoredArray(REPORT_CACHE_KEYS.TENANTS),
                rooms: parseStoredArray(REPORT_CACHE_KEYS.ROOMS),
                payments: parseStoredArray(REPORT_CACHE_KEYS.PAYMENTS),
                tickets: parseStoredArray(REPORT_CACHE_KEYS.TICKETS),
            };
        }

        const ds = window.QuartoDataStore;
        let tenantRows, roomRows, paymentRows;

        if (ds) {
            [tenantRows, roomRows, paymentRows] = await Promise.all([
                ds.fetchWithTTL('managed_tenants'),
                ds.fetchWithTTL('rooms'),
                ds.fetchWithTTL('managed_payments'),
            ]);
        } else {
            const [tenantSnap, roomSnap, paymentSnap] = await Promise.all([
                window.db.collection('managed_tenants').where('isDeleted', '==', false).orderBy('updatedAt', 'desc').limit(20).get(),
                window.db.collection('rooms').orderBy('roomNumber', 'asc').limit(20).get(),
                window.db.collection('managed_payments').orderBy('dueDate', 'desc').limit(20).get(),
            ]);
            tenantRows = tenantSnap.docs.map((doc) => ({ _id: doc.id, ...(doc.data() || {}) }));
            roomRows = roomSnap.docs.map((doc) => ({ _id: doc.id, ...(doc.data() || {}) }));
            paymentRows = paymentSnap.docs.map((doc) => ({ _id: doc.id, ...(doc.data() || {}) }));
        }

        let tickets = [];
        try {
            tickets = await loadSupportTicketsForReports();
        } catch (_) { }

        cachedData = {
            tenants: (tenantRows || []).map((r) => ({ _id: r._id || r.id, ...r })),
            rooms: (roomRows || []).map((r) => ({ _id: r._id || r.id, ...r })),
            payments: (paymentRows || []).map((r) => ({ _id: r._id || r.id, ...r })),
            tickets,
        };
        return cachedData;
    }

    async function getPropertyInfo() {
        try {
            const snap = await window.db.collection('public_settings').doc('property').get();
            if (snap.exists) return snap.data() || {};
        } catch (_) { }

        try {
            return JSON.parse(localStorage.getItem('quarto_property_info') || '{}');
        } catch (_) {
            return {};
        }
    }

    /* ── SVG Charts ───────────────────────────────────────────── */
    function svgBar(labels, values, color = '#0f4c81', title = '', options = {}) {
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
        const formatValueLabel = typeof options?.formatValueLabel === 'function'
            ? options.formatValueLabel
            : (value) => {
                const numericValue = Number(value || 0);
                if (numericValue <= 0) return '';
                return numericValue > 999 ? `${(numericValue / 1000).toFixed(1)}k` : String(numericValue);
            };
        const formatTickLabel = typeof options?.formatTickLabel === 'function'
            ? options.formatTickLabel
            : (value) => {
                const numericValue = Number(value || 0);
                return numericValue > 999 ? `${(numericValue / 1000).toFixed(1)}k` : String(numericValue);
            };

        let bars = '';
        let labelHtml = '';
        let valueHtml = '';

        safeValues.forEach((value, index) => {
            const numericValue = Number(value || 0);
            const barHeight = Math.round((numericValue / max) * innerH);
            const x = padL + index * gap + Math.floor((gap - barW) / 2);
            const y = padT + innerH - barHeight;

            bars += `<rect x="${x}" y="${y}" width="${barW}" height="${barHeight}" rx="3" fill="${color}" opacity="0.87"/>`;
            valueHtml += `<text x="${x + barW / 2}" y="${y - 4}" text-anchor="middle" font-size="8" fill="#374151">${esc(formatValueLabel(numericValue))}</text>`;
            labelHtml += `<text x="${x + barW / 2}" y="${H - padB + 12}" text-anchor="middle" font-size="8" fill="#6b7280">${esc(safeLabels[index])}</text>`;
        });

        let yTicks = '';
        [0, 0.25, 0.5, 0.75, 1].forEach((fraction) => {
            const yPos = padT + innerH - Math.round(fraction * innerH);
            const val = Math.round(fraction * max);
            yTicks += `<line x1="${padL}" x2="${W - padR}" y1="${yPos}" y2="${yPos}" stroke="#e5e7eb" stroke-width="0.8"/>`;
            yTicks += `<text x="${padL - 4}" y="${yPos + 3}" text-anchor="end" font-size="7.5" fill="#9ca3af">${esc(formatTickLabel(val))}</text>`;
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
        const viewWidth = 260;
        const viewHeight = Math.max(128, 22 + safeSlices.length * 16);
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

        return `<svg viewBox="0 0 ${viewWidth} ${viewHeight}" width="100%" style="max-width:${viewWidth}px;display:block" xmlns="http://www.w3.org/2000/svg">
  ${title ? `<text x="${viewWidth / 2}" y="9" text-anchor="middle" font-size="9" fill="#6b7280" font-weight="600">${esc(title)}</text>` : ''}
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
.rp-badge.approved,.rp-badge.resolved,.rp-badge.closed{background:#d1fae5;color:#065f46}.rp-badge.rejected,.rp-badge.cancelled{background:#fee2e2;color:#991b1b}
.rp-badge.open,.rp-badge.in-progress{background:#dbeafe;color:#1d4ed8}.rp-badge.other{background:#e5e7eb;color:#475569}
.rp-footer{margin-top:18px;padding-top:10px;border-top:1px solid #e2e8f0;font-size:8px;color:#94a3b8;text-align:center}
.rp-note{font-size:9px;color:#64748b;background:#eff6ff;border-left:3px solid #3b82f6;padding:7px 10px;border-radius:0 4px 4px 0;margin-bottom:10px}
.rp-document{display:flex;flex-direction:column;gap:18px}
.rp-page + .rp-page{page-break-before:always;break-before:page}
.rp-preview-shell{min-height:100vh;background:#e5e7eb;padding:24px}
.rp-preview-toolbar{position:sticky;top:0;z-index:10;display:flex;justify-content:space-between;align-items:center;gap:12px;margin:0 auto 18px;max-width:740px;padding:12px 16px;background:#ffffff;border:1px solid #dbe3ee;border-radius:12px;box-shadow:0 8px 24px rgba(15,23,42,.08)}
.rp-preview-toolbar-title{font-size:14px;font-weight:700;color:#0f172a}
.rp-preview-toolbar-meta{font-size:12px;color:#64748b;margin-top:2px}
.rp-preview-toolbar-actions{display:flex;gap:10px;flex-wrap:wrap}
.rp-toolbar-btn{background:#0f4c81;color:#fff;padding:10px 16px;border-radius:8px;border:none;cursor:pointer;font-size:13px;font-weight:600}
.rp-toolbar-btn.rp-toolbar-btn-secondary{background:#fff;color:#334155;border:1px solid #cbd5e1}
.rp-preview-pages{display:flex;flex-direction:column;gap:18px}
@media print{body{margin:0;padding:0;background:#fff}.rp-preview-shell{padding:0;background:#fff}.rp-preview-toolbar{display:none!important}.rp-preview-pages{gap:0}.rp-page{border:none;padding:0;max-width:100%;border-radius:0;box-shadow:none}.rp-page + .rp-page{margin-top:0;page-break-before:always;break-before:page}@page{size:short;margin:15mm 12mm}}`;
        document.head.appendChild(style);
    }

    /* ════════════════════════════════════════════════════════
       REPORT GENERATORS
    ════════════════════════════════════════════════════════ */

    async function buildGeneralReport(data, prop, periodInfo, derived) {
        const tenants = Array.isArray(data?.tenants) ? data.tenants : [];
        const rooms = Array.isArray(data?.rooms) ? data.rooms : [];
        const paymentGroups = derived?.paymentGroups || getPeriodPaymentGroups(data?.payments, periodInfo);
        const roomDataset = derived?.historicalRooms || await buildHistoricalRoomDataset(periodInfo.context, rooms, tenants);
        const averageRoomSlices = derived?.averageRoomStatusSlices || buildAverageRoomStatusSlices(roomDataset?.dailySnapshots);
        const activeTenants = Array.isArray(derived?.historicalTenants)
            ? derived.historicalTenants.length
            : getTenantsActiveDuringContext(tenants, periodInfo.context).length;
        const averageOccupied = Number(derived?.averageOccupiedRooms ?? averageSnapshotMetric(roomDataset?.dailySnapshots, 'occupiedRooms'));
        const totalRooms = Number(roomDataset?.endSnapshot?.totalRooms || rooms.length || 0);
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
                { value: activeTenants, label: 'Tenants Active During Period' },
                { value: `${formatMetricNumber(averageOccupied)}/${formatMetricNumber(totalRooms, 0)}`, label: 'Average Rooms Occupied' },
                { value: fmt(revenue), label: 'Total Revenue (Paid)' },
                { value: paymentGroups.overdue.length, label: 'Overdue Payments in Period' },
            ]) +
            `<div class="rp-section"><div class="rp-section-title">Revenue Trend</div>
<div class="rp-charts"><div class="rp-chart-box" style="flex:2">
${svgBar(periodInfo.context.labels, revenueSeries.map((value) => Math.round(value)), '#0f4c81')}
</div><div class="rp-chart-box" style="flex:1">
<div class="rp-chart-title">Average Room Status Distribution</div>
${svgDonut(averageRoomSlices)}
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

    async function buildFinancialReport(data, prop, periodInfo, derived) {
        const paymentGroups = derived?.paymentGroups || getPeriodPaymentGroups(data?.payments, periodInfo);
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

    async function buildOccupancyReport(data, prop, periodInfo, derived) {
        const rooms = Array.isArray(data?.rooms) ? data.rooms : [];
        const tenants = Array.isArray(data?.tenants) ? data.tenants : [];
        const roomDataset = derived?.historicalRooms || await buildHistoricalRoomDataset(periodInfo.context, rooms, tenants);
        const endSnapshot = roomDataset?.endSnapshot || buildRoomSnapshotForDate(getContextEffectiveEndDate(periodInfo.context), [], []);
        const averageOccupied = Number(derived?.averageOccupiedRooms ?? averageSnapshotMetric(roomDataset?.dailySnapshots, 'occupiedRooms'));
        const averageVacant = Number(derived?.averageVacantRooms ?? averageSnapshotMetric(roomDataset?.dailySnapshots, 'vacantRooms'));
        const averageMaintenance = Number(derived?.averageMaintenanceRooms ?? averageSnapshotMetric(roomDataset?.dailySnapshots, 'maintenanceRooms'));
        const averageRate = Number(derived?.averageOccupancyRate ?? averageSnapshotMetric(roomDataset?.dailySnapshots, 'rate'));
        const occupancyTrend = derived?.occupancyTrend || buildOccupancyTrendSeries(periodInfo.context, { rooms, tenants });

        const roomRows = [...(endSnapshot?.rooms || [])]
            .sort((a, b) => String(a.roomNumber || a._id).localeCompare(String(b.roomNumber || b._id)))
            .map((room) => {
                const status = normalizeRoomStatus(room?._snapshotStatus || room?.availability || room?.status);
                const roomNumber = normalizeText(room?.roomNumber || room?._id);
                const badge = status === 'occupied' ? 'occupied' : status === 'maintenance' ? 'maintenance' : 'vacant';
                const label = status === 'occupied' ? 'Occupied' : status === 'maintenance' ? 'Maintenance' : 'Vacant';
                const tenantName = (Array.isArray(room?._snapshotOccupants) ? room._snapshotOccupants : [])
                    .map((occupant) => getTenantDisplayName(occupant))
                    .filter(Boolean)
                    .join(', ') || '—';
                return [
                    esc(roomNumber || '—'),
                    esc(formatRoomType(room.type || room.roomType || '—')),
                    esc(tenantName),
                    `<span class="rp-badge ${badge}">${esc(label)}</span>`,
                ];
            });

        return reportHeader(prop, 'Occupancy Report', periodInfo) +
            statRow([
                { value: `${formatMetricNumber(averageOccupied)}/${formatMetricNumber(endSnapshot?.totalRooms || rooms.length || 0, 0)}`, label: 'Avg Rooms Occupied' },
                { value: `${formatMetricNumber(averageRate)}%`, label: 'Average Occupancy Rate' },
                { value: formatMetricNumber(averageVacant), label: 'Avg Vacant Rooms' },
                { value: formatMetricNumber(averageMaintenance), label: 'Avg Under Maintenance' },
            ]) +
            `<div class="rp-section"><div class="rp-section-title">Average Room Status Distribution</div>
<div class="rp-charts">
<div class="rp-chart-box">
${svgDonut(derived?.averageRoomStatusSlices || buildAverageRoomStatusSlices(roomDataset?.dailySnapshots))}
</div>
<div class="rp-chart-box" style="flex:2">
<div class="rp-chart-title">Occupancy Trend (%)</div>
${svgBar(periodInfo.context.labels, occupancyTrend.map((value) => Math.round(value)), '#0f4c81', '', {
                formatValueLabel: (value) => Number(value || 0) > 0 ? `${Number(value || 0)}%` : '',
                formatTickLabel: (value) => `${Number(value || 0)}%`,
            })}
</div></div></div>` +
            `<div class="rp-section"><div class="rp-section-title">Room Details at End of Period</div>` +
            table(['Room', 'Type', 'Current Tenant', 'Status'], roomRows) + '</div>' +
            `<div class="rp-footer">Auto-generated by Quarto Boarding House Management System</div>`;
    }

    async function buildTenantReport(data, prop, periodInfo, derived) {
        const paymentGroups = derived?.paymentGroups || getPeriodPaymentGroups(data?.payments, periodInfo);
        const activeTenants = Array.isArray(derived?.historicalTenants)
            ? derived.historicalTenants
            : getTenantsActiveDuringContext(data?.tenants, periodInfo.context);
        const checkinsDuringPeriod = Number(derived?.checkinsDuringPeriod ?? countTenantCheckinsInContext(data?.tenants, periodInfo.context));
        const tenantSummaries = activeTenants.map((tenant) => ({
            tenant,
            paymentState: buildTenantPaymentState(paymentGroups, tenant),
        }));
        const tenantRows = tenantSummaries.map(({ tenant, paymentState }) => {
            const badgeClass = paymentState.summaryKey === 'other' ? 'other' : paymentState.summaryKey;
            const name = `${tenant.firstName || ''} ${tenant.lastName || ''}`.trim() || tenant.fullName || tenant.name || '—';
            return [
                esc(name),
                esc(tenant.room || '—'),
                esc(tenant.email || '—'),
                esc(tenant.phone || tenant.contactNumber || '—'),
                fmtDate(resolveTenantCheckinDate(tenant)),
                `<span class="rp-badge ${esc(badgeClass)}">${esc(paymentState.summaryLabel)}</span>`,
            ];
        });

        const paidCount = tenantSummaries.filter(({ paymentState }) => paymentState.summaryKey === 'paid').length;
        const pendingCount = tenantSummaries.filter(({ paymentState }) => paymentState.summaryKey === 'pending').length;
        const overdueCount = tenantSummaries.filter(({ paymentState }) => paymentState.summaryKey === 'overdue').length;
        const noRecordCount = tenantSummaries.filter(({ paymentState }) => paymentState.summaryKey === 'other').length;

        return reportHeader(prop, 'Tenant Report', periodInfo) +
            statRow([
                { value: activeTenants.length, label: 'Tenants Active During Period' },
                { value: checkinsDuringPeriod, label: 'Check-Ins During Period' },
                { value: paidCount, label: 'Fully Paid in Period' },
                { value: overdueCount, label: 'Overdue in Period' },
            ]) +
            `<div class="rp-section"><div class="rp-section-title">Tenant Payment Summary</div>
<div class="rp-charts"><div class="rp-chart-box">
${svgDonut([
                { label: 'Paid', value: paidCount, color: '#059669' },
                { label: 'Pending', value: pendingCount, color: '#f59e0b' },
                { label: 'Overdue', value: overdueCount, color: '#ef4444' },
                { label: 'No Record', value: noRecordCount, color: '#94a3b8' },
            ].filter((slice) => slice.value > 0))}
</div><div class="rp-chart-box" style="flex:2">
${svgBar(['Fully Paid', 'Has Pending', 'Has Overdue', 'No Record'], [paidCount, pendingCount, overdueCount, noRecordCount], '#0f4c81')}
</div></div></div>` +
            `<div class="rp-section"><div class="rp-section-title">Tenant List During Period</div>` +
            table(['Name', 'Room', 'Email', 'Phone', 'Check-In', 'Payment Status'], tenantRows) + '</div>' +
            `<div class="rp-footer">Auto-generated by Quarto Boarding House Management System</div>`;
    }

    async function buildMaintenanceReport(data, prop, periodInfo, derived) {
        const rooms = Array.isArray(data?.rooms) ? data.rooms : [];
        const tenants = Array.isArray(data?.tenants) ? data.tenants : [];
        const normalizedTickets = normalizeSupportTickets(data?.tickets, tenants);
        const filteredTickets = Array.isArray(derived?.filteredTickets)
            ? derived.filteredTickets
            : filterItemsByContext(normalizedTickets, (ticket) => ticket?._reportSubmittedDate, periodInfo.context);
        const maintenanceEntries = Array.isArray(derived?.maintenanceEntries)
            ? derived.maintenanceEntries
            : (await loadRoomMaintenanceEntries(rooms))
                .filter((entry) => isDateWithinContext(entry?.createdAt, periodInfo.context));
        const openTickets = filteredTickets.filter((ticket) => isOpenTicketStatus(ticket?._reportStatus));
        const highPriority = filteredTickets.filter((ticket) => ['high', 'urgent'].includes(ticket?._reportPriorityKey));
        const ticketTrend = buildBucketSeries(
            periodInfo.context,
            filteredTickets,
            (ticket) => ticket?._reportSubmittedDate,
            () => 1
        );
        const statusSlices = TICKET_STATUS_META
            .map((statusMeta) => ({
                ...statusMeta,
                value: filteredTickets.filter((ticket) => ticket?._reportStatus === statusMeta.key).length,
            }))
            .filter((slice) => slice.value > 0);

        const ticketRows = [...filteredTickets]
            .sort((a, b) => toMillis(b?._reportSubmittedDate) - toMillis(a?._reportSubmittedDate))
            .slice(0, 15)
            .map((ticket) => {
                return [
                    esc(ticket?._reportTitle || '—'),
                    esc(ticket?._reportTenantName || '—'),
                    esc(ticket?._reportRoom || '—'),
                    esc(ticket?._reportCategory || '—'),
                    `<span class="rp-badge ${esc(ticket?._reportStatusBadgeClass || 'other')}">${esc(ticket?._reportStatusLabel || 'Other')}</span>`,
                    fmtDate(ticket?._reportSubmittedDate),
                ];
            });

        const maintenanceRows = maintenanceEntries.map((entry) => [
            esc(entry?.roomNumber || '—'),
            esc(entry?.roomType || '—'),
            esc(entry?.notes || 'Under maintenance'),
            fmtDate(entry?.createdAt),
            `<span class="rp-badge ${esc(entry?.currentStatusClass || 'other')}">${esc(entry?.currentStatusLabel || 'Unavailable')}</span>`,
        ]);

        return reportHeader(prop, 'Maintenance Report', periodInfo) +
            statRow([
                { value: maintenanceEntries.length, label: 'Rooms Marked for Maintenance' },
                { value: filteredTickets.length, label: 'Total Tickets' },
                { value: openTickets.length, label: 'Open Tickets' },
                { value: highPriority.length, label: 'High Priority' },
            ]) +
            (filteredTickets.length ? `<div class="rp-section"><div class="rp-section-title">Ticket Status Overview</div>
<div class="rp-charts"><div class="rp-chart-box" style="flex:1">
<div class="rp-chart-title">Status Distribution</div>
${svgDonut(statusSlices.map((slice) => ({
                label: slice.label,
                value: slice.value,
                color: slice.color,
            })))}
</div><div class="rp-chart-box" style="flex:2">
<div class="rp-chart-title">Ticket Trend</div>
${svgBar(periodInfo.context.labels, ticketTrend.map((value) => Math.round(value)), '#0f4c81')}
</div></div></div>` : `<div class="rp-note">No support tickets found for the selected period.</div>`) +
            `<div class="rp-section"><div class="rp-section-title">Rooms Marked for Maintenance</div>` +
            table(['Room No.', 'Type', 'Notes', 'Entered Maintenance', 'Current Status'], maintenanceRows) + '</div>' +
            `<div class="rp-section"><div class="rp-section-title">Recent Support Tickets</div>` +
            table(['Title', 'Tenant', 'Room', 'Category', 'Status', 'Date'], ticketRows) + '</div>' +
            `<div class="rp-footer">Auto-generated by Quarto Boarding House Management System</div>`;
    }

    async function buildReportContentHtml(type, data, prop, periodInfo, derived) {
        if (type === 'general') return buildGeneralReport(data, prop, periodInfo, derived);
        if (type === 'financial') return buildFinancialReport(data, prop, periodInfo, derived);
        if (type === 'occupancy') return buildOccupancyReport(data, prop, periodInfo, derived);
        if (type === 'tenant') return buildTenantReport(data, prop, periodInfo, derived);
        if (type === 'maintenance') return buildMaintenanceReport(data, prop, periodInfo, derived);
        return '';
    }

    function wrapReportPage(html) {
        return `<div class="rp-page">${html}</div>`;
    }

    async function buildReportDocument(options = {}) {
        const types = Array.isArray(options?.types) && options.types.length
            ? options.types
            : COMBINED_REPORT_TYPES;
        const safeTypes = types.filter((type) => Boolean(REPORT_TYPE_LABELS[norm(type)]));
        ensureStyles();

        const [data, prop] = await Promise.all([loadData(), getPropertyInfo()]);
        const periodInfo = getReportPeriodInfo(options?.periodKey || 'month');
        const derived = await buildPeriodDerivedData(data, periodInfo);
        const pages = [];

        for (const type of safeTypes) {
            const html = await buildReportContentHtml(type, data, prop, periodInfo, derived);
            if (html) {
                pages.push(wrapReportPage(html));
            }
        }

        return {
            data,
            prop,
            periodInfo,
            derived,
            pagesHtml: pages.join(''),
            types: safeTypes,
        };
    }

    function buildPreviewWindowHtml({ windowTitle, toolbarTitle, toolbarMeta = '', pagesHtml }) {
        const styles = document.getElementById('rp-styles')?.textContent || '';

        return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(windowTitle)}</title>
<style>${styles}</style>
</head>
<body>
<div class="rp-preview-shell">
  <div class="rp-preview-toolbar">
    <div>
      <div class="rp-preview-toolbar-title">${esc(toolbarTitle)}</div>
      ${toolbarMeta ? `<div class="rp-preview-toolbar-meta">${esc(toolbarMeta)}</div>` : ''}
    </div>
    <div class="rp-preview-toolbar-actions">
      <button type="button" class="rp-toolbar-btn" onclick="window.print()">Print / Save as PDF</button>
      <button type="button" class="rp-toolbar-btn rp-toolbar-btn-secondary" onclick="window.close()">Close</button>
    </div>
  </div>
  <div class="rp-document rp-preview-pages">${pagesHtml}</div>
</div>
</body>
</html>`;
    }

    function writePreviewWindowLoading(previewWindow, message) {
        previewWindow.document.open();
        previewWindow.document.write(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Preparing Report</title>
<style>
body{margin:0;font-family:'Segoe UI',system-ui,sans-serif;background:#e5e7eb;color:#0f172a}
.rp-loading-shell{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px}
.rp-loading-card{background:#fff;padding:22px 24px;border-radius:14px;box-shadow:0 10px 30px rgba(15,23,42,.1);border:1px solid #dbe3ee;max-width:380px;text-align:center}
.rp-loading-title{font-size:16px;font-weight:700;margin-bottom:8px}
.rp-loading-text{font-size:13px;color:#64748b;line-height:1.5}
</style>
</head>
<body>
<div class="rp-loading-shell">
  <div class="rp-loading-card">
    <div class="rp-loading-title">Preparing report preview</div>
    <div class="rp-loading-text">${esc(message || 'Loading report data...')}</div>
  </div>
</div>
</body>
</html>`);
        previewWindow.document.close();
    }

    function writePreviewWindowError(previewWindow, error) {
        previewWindow.document.open();
        previewWindow.document.write(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Report Preview Error</title>
<style>
body{margin:0;font-family:'Segoe UI',system-ui,sans-serif;background:#f8fafc;color:#0f172a;padding:32px}
.rp-error-card{max-width:560px;margin:0 auto;background:#fff;border:1px solid #fecaca;border-radius:14px;padding:24px;box-shadow:0 10px 30px rgba(15,23,42,.08)}
.rp-error-title{font-size:18px;font-weight:800;color:#b91c1c;margin-bottom:10px}
.rp-error-text{font-size:14px;color:#64748b;line-height:1.6}
</style>
</head>
<body>
<div class="rp-error-card">
  <div class="rp-error-title">Failed to prepare report preview</div>
  <div class="rp-error-text">${esc(error?.message || 'Unknown error')}</div>
</div>
</body>
</html>`);
        previewWindow.document.close();
    }

    async function previewReportDocument(options = {}) {
        ensureStyles();

        const previewWindow = window.open('', '_blank', 'width=960,height=900');
        if (!previewWindow) return null;

        writePreviewWindowLoading(previewWindow, options?.loadingMessage || 'Building printable preview...');
        cachedData = null;
        cachedAuditLogRows = null;
        cachedMaintenanceEntries = null;

        try {
            const documentData = await buildReportDocument(options);
            const isSingle = documentData.types.length === 1;
            const safeTitle = isSingle
                ? `${getReportTypeLabel(documentData.types[0], 'Report')} Report`
                : 'Combined Reports';
            const toolbarTitle = options?.toolbarTitle || safeTitle;
            const toolbarMeta = options?.toolbarMeta || `Period: ${documentData.periodInfo.label}`;

            previewWindow.document.open();
            previewWindow.document.write(buildPreviewWindowHtml({
                windowTitle: options?.windowTitle || safeTitle,
                toolbarTitle,
                toolbarMeta,
                pagesHtml: documentData.pagesHtml,
            }));
            previewWindow.document.close();
            return previewWindow;
        } catch (error) {
            console.error('Report preview generation failed:', error);
            writePreviewWindowError(previewWindow, error);
            return previewWindow;
        }
    }

    async function previewCombinedReport(options = {}) {
        const periodInfo = getReportPeriodInfo(options?.periodKey || 'month');
        return previewReportDocument({
            types: COMBINED_REPORT_TYPES,
            periodKey: periodInfo.key,
            windowTitle: `Combined Reports - ${periodInfo.label}`,
            toolbarTitle: 'Combined Reports',
            toolbarMeta: `Period: ${periodInfo.label}`,
            loadingMessage: 'Preparing the combined general, financial, occupancy, tenant, and maintenance reports...',
        });
    }

    /* ════════════════════════════════════════════════════════
       PUBLIC API
    ════════════════════════════════════════════════════════ */

    async function generateReport(type) {
        currentReportType = type;
        cachedData = null;
        cachedAuditLogRows = null;
        cachedMaintenanceEntries = null;

        const content = document.getElementById('reportContent');
        if (!content) return;

        content.innerHTML = `<p style="text-align:center;padding:60px 20px;color:#64748b;">Loading ${esc(getReportTypeLabel(type, 'Report'))} Report...</p>`;
        ensureStyles();

        try {
            const documentData = await buildReportDocument({
                types: [type],
                periodKey: document.getElementById('reportPeriod')?.value || 'month',
            });

            content.innerHTML = documentData.pagesHtml || '<p style="text-align:center;padding:60px 20px;color:#64748b;">No report data available.</p>';
        } catch (error) {
            console.error('Report generation failed:', error);
            content.innerHTML = '<p style="text-align:center;padding:60px 20px;color:#dc2626;">Unable to generate the report right now. Please try again.</p>';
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
    window.previewCombinedReport = previewCombinedReport;

    document.addEventListener('DOMContentLoaded', () => {
        const periodSelect = document.getElementById('reportPeriod');
        if (periodSelect) {
            periodSelect.addEventListener('change', () => {
                if (currentReportType) generateReport(currentReportType);
            });
        }
    });
})();
