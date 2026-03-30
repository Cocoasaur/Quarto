/**
 * payment-status-engine.js
 * Simplified shared status utilities for the flat payment model.
 */

(function () {
    if (window.QuartoPaymentStatus) return;

    const DEFAULT_TIME_ZONE = 'Asia/Manila';

    function normalizeText(value) {
        return String(value || '').trim();
    }

    function toNumber(value, fallback = 0) {
        const parsed = Number(String(value ?? '').replace(/,/g, '').trim());
        return Number.isFinite(parsed) ? parsed : fallback;
    }

    function roundMoney(value) {
        return Number(Math.max(0, toNumber(value, 0)).toFixed(2));
    }

    function getCurrentYmdInTimezone(timeZone = DEFAULT_TIME_ZONE) {
        const formatter = new Intl.DateTimeFormat('en-CA', {
            timeZone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
        });
        const parts = formatter.formatToParts(new Date());
        const year = parts.find((item) => item.type === 'year')?.value || '1970';
        const month = parts.find((item) => item.type === 'month')?.value || '01';
        const day = parts.find((item) => item.type === 'day')?.value || '01';
        return `${year}-${month}-${day}`;
    }

    function toYmd(value, timeZone = DEFAULT_TIME_ZONE) {
        if (!value) return '';

        if (typeof value === 'object' && typeof value.toDate === 'function') {
            const fromTimestamp = value.toDate();
            if (!Number.isNaN(fromTimestamp.getTime())) {
                return getCurrentYmdFromDate(fromTimestamp, timeZone);
            }
        }

        if (typeof value === 'object' && typeof value.seconds === 'number') {
            const fromSeconds = new Date(value.seconds * 1000);
            if (!Number.isNaN(fromSeconds.getTime())) {
                return getCurrentYmdFromDate(fromSeconds, timeZone);
            }
        }

        const raw = normalizeText(value);
        if (!raw) return '';

        const ymdMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (ymdMatch) return `${ymdMatch[1]}-${ymdMatch[2]}-${ymdMatch[3]}`;

        const parsed = new Date(raw);
        if (Number.isNaN(parsed.getTime())) return '';
        return getCurrentYmdFromDate(parsed, timeZone);
    }

    function getCurrentYmdFromDate(dateObj, timeZone = DEFAULT_TIME_ZONE) {
        const formatter = new Intl.DateTimeFormat('en-CA', {
            timeZone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
        });
        const parts = formatter.formatToParts(dateObj);
        const year = parts.find((item) => item.type === 'year')?.value || '1970';
        const month = parts.find((item) => item.type === 'month')?.value || '01';
        const day = parts.find((item) => item.type === 'day')?.value || '01';
        return `${year}-${month}-${day}`;
    }

    /**
     * Derive payment status from a flat payment record.
     */
    function derivePaymentStatus(payment, todayYmd = '', timeZone = DEFAULT_TIME_ZONE) {
        const status = normalizeText(payment?.status).toLowerCase();
        if (status === 'paid') return 'Paid';
        if (status === 'no status' || status === 'no_status' || status === 'no-status') return 'No Status';

        const dueDate = toYmd(payment?.dueDate, timeZone);
        const today = todayYmd || getCurrentYmdInTimezone(timeZone);

        if (dueDate && dueDate < today) return 'Overdue';
        return 'Pending';
    }

    /**
     * Summarize a tenant's payments from the flat model.
     * Computes next due date based on the tenant's check-in date and last paid rent.
     */
    function summarizeTenantPayments(payments, tenantCheckinYmd = '', todayYmd = '', timeZone = DEFAULT_TIME_ZONE) {
        const list = Array.isArray(payments) ? payments : [];
        if (list.length === 0) {
            return {
                paymentStatus: 'No Status',
                status: 'No Status',
                totalBalance: 0,
                nextDueDate: '',
                nearestOpenDueDate: '',
                openCount: 0,
                lastPaidOn: ''
            };
        }

        const today = todayYmd || getCurrentYmdInTimezone(timeZone);

        const unpaid = list.filter((p) => derivePaymentStatus(p, today, timeZone) !== 'Paid');
        const paid = list.filter((p) => derivePaymentStatus(p, today, timeZone) === 'Paid');

        const totalBalance = unpaid.reduce((sum, p) => sum + roundMoney(p?.amount), 0);

        let nextDueDate = '';

        // If check-in date is provided, use the new rule: Next Due Date = Last Paid Rent Date + 1 Month (on check-in day)
        if (tenantCheckinYmd) {
            const checkinYmd = toYmd(tenantCheckinYmd, timeZone);
            if (checkinYmd) {
                const checkinDay = parseInt(checkinYmd.split('-')[2], 10);

                if (paid.length > 0) {
                    // Find the latest paid payment by due date (or paidOn if dueDate is missing)
                    const latestPaid = [...paid].sort((a, b) => {
                        const dateA = toYmd(a.dueDate || a.paidOn, timeZone);
                        const dateB = toYmd(b.dueDate || b.paidOn, timeZone);
                        return dateB.localeCompare(dateA); // Descending
                    })[0];

                    const lastCoveredDate = toYmd(latestPaid.dueDate || latestPaid.paidOn, timeZone) || checkinYmd;
                    const parts = lastCoveredDate.split('-');
                    let year = parseInt(parts[0], 10);
                    let month = parseInt(parts[1], 10);

                    // Advance by 1 month
                    month += 1;
                    if (month > 12) {
                        month = 1;
                        year += 1;
                    }

                    // Construct next due date, clamping to the max days in the month
                    const maxDaysInNextMonth = new Date(year, month, 0).getDate();
                    const targetDay = Math.min(checkinDay, maxDaysInNextMonth);

                    nextDueDate = `${year}-${String(month).padStart(2, '0')}-${String(targetDay).padStart(2, '0')}`;
                } else {
                    // If no payments have been made, the first due date is the check-in date
                    nextDueDate = checkinYmd;
                }
            }
        }

        if (!nextDueDate) {
            // Fallback to old behavior if no checkin date is provided or parsing fails
            const nextDuePayment = [...unpaid]
                .filter((p) => toYmd(p?.dueDate, timeZone))
                .sort((a, b) => toYmd(a.dueDate, timeZone).localeCompare(toYmd(b.dueDate, timeZone)))[0];
            nextDueDate = nextDuePayment ? toYmd(nextDuePayment.dueDate, timeZone) : '';
        }

        let paymentStatus = 'Paid';
        if (unpaid.some((p) => derivePaymentStatus(p, today, timeZone) === 'Overdue')) {
            paymentStatus = 'Overdue';
        } else if (unpaid.length > 0) {
            paymentStatus = 'Pending';
        }

        return {
            paymentStatus,
            status: paymentStatus,
            totalBalance: roundMoney(totalBalance),
            nextDueDate,
            nearestOpenDueDate: nextDueDate, // For backward compatibility
            openCount: unpaid.length,
            lastPaidOn: paid.length > 0 ? [...paid].sort((a, b) => String(b.paidOn).localeCompare(String(a.paidOn)))[0].paidOn : ''
        };
    }

    // Backward compat — these can be called by consumer files
    function deriveTenantBillingSnapshot(tenant, payments, todayYmd = '', timeZone = DEFAULT_TIME_ZONE) {
        return summarizeTenantPayments(payments, tenant?.checkin || tenant?.moveInDate || '', todayYmd, timeZone);
    }

    function deriveTenantStatus(payments, todayYmd = '', timeZone = DEFAULT_TIME_ZONE) {
        return summarizeTenantPayments(payments, '', todayYmd, timeZone).paymentStatus;
    }

    window.QuartoPaymentStatus = {
        TIME_ZONE: DEFAULT_TIME_ZONE,
        normalizeText,
        toNumber,
        roundMoney,
        toYmd,
        getCurrentYmdInTimezone,
        derivePaymentStatus,
        summarizeTenantPayments,
        // Backward compatibility
        deriveTenantBillingSnapshot,
        deriveTenantStatus,
    };
})();
