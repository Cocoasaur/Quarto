/**
 * my-payments.js
 * Tenant payment page (simplified):
 *  - Due balance + next due date
 *  - Posted payment history from managed_payments
 *  - Printable receipt
 */

(function () {
    const TENANT_TIME_ZONE = 'Asia/Manila';
    const pageState = {
        payments: [],
        tenantData: null,
    };
    let realtimeUnsub = null;

    document.addEventListener('DOMContentLoaded', () => {
        initPage();
        document.getElementById('searchPaymentHistory')?.addEventListener('input', filterRows);
    });

    function normalizeText(value) {
        return String(value || '').trim();
    }

    function toNumber(value, fallback = 0) {
        const parsed = Number(String(value ?? '').replace(/,/g, '').trim());
        return Number.isFinite(parsed) ? parsed : fallback;
    }

    function toYmd(value) {
        if (!value) return '';
        if (typeof value === 'object' && typeof value.toDate === 'function') {
            const d = value.toDate();
            if (!Number.isNaN(d.getTime())) return d.toISOString().split('T')[0];
        }
        if (typeof value === 'object' && typeof value.seconds === 'number') {
            const d = new Date(value.seconds * 1000);
            if (!Number.isNaN(d.getTime())) return d.toISOString().split('T')[0];
        }
        const raw = normalizeText(value);
        if (!raw) return '';
        const ymd = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (ymd) return `${ymd[1]}-${ymd[2]}-${ymd[3]}`;
        const d = new Date(raw);
        if (Number.isNaN(d.getTime())) return '';
        return d.toISOString().split('T')[0];
    }

    function formatDate(value) {
        const ymd = toYmd(value);
        if (!ymd) return 'N/A';
        const d = new Date(ymd + 'T00:00:00');
        if (Number.isNaN(d.getTime())) return ymd;
        return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
    }

    function formatCurrency(value) {
        return Number(value || 0).toLocaleString('en-PH', {
            style: 'currency',
            currency: 'PHP',
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
        });
    }

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function getCurrentYmd() {
        const formatter = new Intl.DateTimeFormat('en-CA', {
            timeZone: TENANT_TIME_ZONE,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
        });
        const parts = formatter.formatToParts(new Date());
        const year = parts.find((p) => p.type === 'year')?.value || '1970';
        const month = parts.find((p) => p.type === 'month')?.value || '01';
        const day = parts.find((p) => p.type === 'day')?.value || '01';
        return `${year}-${month}-${day}`;
    }

    function normalizePaymentDoc(raw, docId = '') {
        const amount = Math.max(0, toNumber(raw?.amount, 0));
        return {
            id: normalizeText(raw?.id || docId),
            tenantUid: normalizeText(raw?.tenantUid),
            tenantName: normalizeText(raw?.tenantName || raw?.tenant),
            room: normalizeText(raw?.room),
            type: normalizeText(raw?.type) || 'Monthly Rent',
            amount,
            dueDate: toYmd(raw?.dueDate),
            paidOn: toYmd(raw?.paidOn),
            status: normalizeText(raw?.status) || 'Pending',
            method: normalizeText(raw?.method) || 'Cash',
            referenceNumber: normalizeText(raw?.referenceNumber),
            notes: normalizeText(raw?.notes),
        };
    }

    function deriveStatus(payment) {
        if (payment.status === 'Paid') return 'Paid';
        const dueDate = toYmd(payment.dueDate);
        const today = getCurrentYmd();
        if (dueDate && dueDate < today) return 'Overdue';
        return 'Pending';
    }

    function statusClass(status) {
        const s = String(status || '').trim().toLowerCase().replace(/\s+/g, '-');
        return s ? `status-${s}` : '';
    }

    /* ── Summary ─────────────────────────────────────────────────── */

    function summarizePayments(payments, checkinYmd = '') {
        const unpaid = payments.filter((p) => p.status !== 'Paid');
        const dueBalance = unpaid.reduce((sum, p) => sum + p.amount, 0);

        const paid = payments.filter((p) => p.status === 'Paid');
        const lastPaid = [...paid]
            .sort((a, b) => String(b.paidOn || '').localeCompare(String(a.paidOn || '')))[0];

        let nextDue = '';

        if (checkinYmd) {
            const checkinParts = checkinYmd.split('-');
            if (checkinParts.length === 3) {
                const checkinDay = parseInt(checkinParts[2], 10);

                if (paid.length > 0) {
                    const latestPaid = [...paid].sort((a, b) => {
                        const dateA = a.dueDate || a.paidOn;
                        const dateB = b.dueDate || b.paidOn;
                        return String(dateB).localeCompare(String(dateA));
                    })[0];

                    const lastCoveredDate = latestPaid.dueDate || latestPaid.paidOn || checkinYmd;
                    const parts = lastCoveredDate.split('-');
                    let year = parseInt(parts[0], 10);
                    let month = parseInt(parts[1], 10);

                    month += 1;
                    if (month > 12) {
                        month = 1;
                        year += 1;
                    }

                    const maxDaysInNextMonth = new Date(year, month, 0).getDate();
                    const targetDay = Math.min(checkinDay, maxDaysInNextMonth);

                    nextDue = `${year}-${String(month).padStart(2, '0')}-${String(targetDay).padStart(2, '0')}`;
                } else {
                    nextDue = checkinYmd;
                }
            }
        }

        if (!nextDue) {
            const nextDuePayment = [...unpaid]
                .filter((p) => p.dueDate)
                .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)))[0];
            nextDue = nextDuePayment?.dueDate || '';
        }

        return {
            dueBalance,
            nextDue,
            lastPaidOn: lastPaid?.paidOn || '',
        };
    }

    function renderSummary(summary) {
        const dueBalanceEl = document.getElementById('tenantDueBalance');
        const nextDueEl = document.getElementById('tenantNextPaymentDue');
        const badgeEl = document.getElementById('tenantLastPaymentBadge');

        if (dueBalanceEl) dueBalanceEl.textContent = formatCurrency(summary.dueBalance || 0);
        if (nextDueEl) nextDueEl.textContent = summary.nextDue ? formatDate(summary.nextDue) : 'No Due Date';
        if (badgeEl) {
            badgeEl.textContent = summary.lastPaidOn
                ? `Last Payment: ${formatDate(summary.lastPaidOn)}`
                : 'Last Payment: N/A';
        }
    }

    /* ── Table ────────────────────────────────────────────────────── */

    function renderHistoryRows() {
        const tbody = document.getElementById('paymentsHistoryTableBody');
        if (!tbody) return;

        tbody.innerHTML = '';

        const allPayments = pageState.payments;

        if (!allPayments.length) {
            tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:16px;">No payment records yet.</td></tr>';
            return;
        }

        // Sort: unpaid first (by dueDate asc), then paid (by paidOn desc)
        const sorted = [...allPayments].sort((a, b) => {
            const aIsPaid = a.status === 'Paid' ? 1 : 0;
            const bIsPaid = b.status === 'Paid' ? 1 : 0;
            if (aIsPaid !== bIsPaid) return aIsPaid - bIsPaid; // unpaid first
            if (aIsPaid) return String(b.paidOn || '').localeCompare(String(a.paidOn || '')); // paid: newest first
            return String(a.dueDate || '').localeCompare(String(b.dueDate || '')); // unpaid: earliest due first
        });

        sorted.forEach((payment) => {
            const row = document.createElement('tr');
            const isPaid = payment.status === 'Paid';
            const dateDisplay = isPaid ? formatDate(payment.paidOn) : formatDate(payment.dueDate);
            const dateLabel = isPaid ? dateDisplay : `Due: ${dateDisplay}`;

            row.dataset.search = [
                payment.paidOn,
                payment.dueDate,
                payment.method,
                payment.type,
                payment.status,
                payment.notes,
            ].join(' ').toLowerCase();

            row.innerHTML = `
                <td>${escapeHtml(dateLabel)}</td>
                <td>${escapeHtml(payment.type || 'Payment')} • ${escapeHtml(payment.method || 'Cash')}</td>
                <td>${formatCurrency(payment.amount)}</td>
                <td><span class="payment-status ${statusClass(payment.status)}">${escapeHtml(payment.status)}</span></td>
                <td>${isPaid
                    ? `<button class="btn-primary" style="padding:6px 10px; font-size:12px;" onclick="window.printTenantPaymentReceipt('${payment.id}')">Print</button>`
                    : '<span style="color:#94a3b8; font-size:12px;">—</span>'
                }</td>
            `;
            tbody.appendChild(row);
        });

        filterRows();
    }

    function filterRows() {
        const query = String(document.getElementById('searchPaymentHistory')?.value || '').trim().toLowerCase();
        const rows = document.querySelectorAll('#paymentsHistoryTableBody tr');
        rows.forEach((row) => {
            if (row.cells.length <= 1) return;
            const text = String(row.dataset.search || row.textContent || '').toLowerCase();
            row.style.display = !query || text.includes(query) ? '' : 'none';
        });
    }

    /* ── Print Receipt ───────────────────────────────────────────── */

    window.printTenantPaymentReceipt = function (paymentId) {
        const payment = pageState.payments.find((p) => p.id === paymentId);
        if (!payment) {
            if (window.showNotification) window.showNotification('Receipt data not found.', 'error');
            return;
        }

        const printedOn = new Date().toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' });

        const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>Payment Receipt</title>
<style>
body { font-family: Arial, sans-serif; padding: 24px; color: #0f172a; }
.header { display:flex; justify-content:space-between; margin-bottom: 18px; }
.title { font-size: 20px; font-weight: 700; }
.meta { font-size: 12px; color: #475569; }
.grid { display:grid; grid-template-columns: 1fr 1fr; gap:10px 20px; margin-bottom: 16px; }
.label { font-size: 12px; color: #64748b; }
.value { font-weight: 600; }
.amount-box { margin-top: 16px; background:#f1f5f9; border-radius:8px; padding:14px; text-align:center; }
.amount-value { font-size:22px; font-weight:700; color:#059669; }
</style>
</head>
<body>
<div class="header">
    <div class="title">Payment Receipt</div>
    <div class="meta">Printed: ${escapeHtml(printedOn)}</div>
</div>
<div class="grid">
    <div><div class="label">Payment ID</div><div class="value">${escapeHtml(payment.id)}</div></div>
    <div><div class="label">Paid On</div><div class="value">${escapeHtml(formatDate(payment.paidOn))}</div></div>
    <div><div class="label">Type</div><div class="value">${escapeHtml(payment.type || 'Payment')}</div></div>
    <div><div class="label">Method</div><div class="value">${escapeHtml(payment.method || 'Cash')}</div></div>
</div>
<div class="amount-box">
    <div class="label">Amount</div>
    <div class="amount-value">${formatCurrency(payment.amount)}</div>
</div>
${payment.notes ? `<div style="margin-top:14px;"><div class="label">Notes</div><div style="font-size:13px; color:#6b7280; font-style:italic;">${escapeHtml(payment.notes)}</div></div>` : ''}
<script>window.onload = function(){ window.print(); };<\/script>
</body>
</html>`;

        const printWindow = window.open('', '_blank', 'width=900,height=700');
        if (!printWindow) return;
        printWindow.document.write(html);
        printWindow.document.close();
    };

    /* ── Render ───────────────────────────────────────────────────── */

    function renderPageState() {
        // Re-derive status for all unpaid
        pageState.payments.forEach((p) => {
            if (p.status !== 'Paid') {
                p.status = deriveStatus(p);
            }
        });

        const checkinYmd = pageState.tenantData?.checkinYmd || '';
        const summary = summarizePayments(pageState.payments, checkinYmd);
        renderSummary(summary);
        renderHistoryRows();
    }

    /* ── Realtime ─────────────────────────────────────────────────── */

    function clearRealtimeSubscription() {
        if (typeof realtimeUnsub === 'function') realtimeUnsub();
        realtimeUnsub = null;
    }

    async function subscribeRealtime(user) {
        if (!window.db?.collection) {
            pageState.payments = [];
            renderPageState();
            return;
        }

        const ref = window.db.collection('managed_payments').where('tenantUid', '==', user.uid);

        realtimeUnsub = ref.onSnapshot((snapshot) => {
            pageState.payments = snapshot.docs.map((doc) => normalizePaymentDoc(doc.data(), doc.id));
            renderPageState();
        }, (error) => {
            console.warn('Realtime payments listener failed:', error);
            pageState.payments = [];
            renderPageState();
        });
    }

    /* ── Init ─────────────────────────────────────────────────────── */

    async function initPage() {
        if (!window.auth || !window.db) {
            if (window.showNotification) {
                window.showNotification('Firebase is not initialized.', 'error');
            }
            return;
        }

        window.auth.onAuthStateChanged(async (user) => {
            if (!user) {
                clearRealtimeSubscription();
                window.location.href = '../auth/sign-in.html';
                return;
            }

            try {
                // Fetch tenant profile to get checkin date (moveInDate)
                const doc = await window.db.collection('tenants').doc(user.uid).get();
                let checkinYmd = '';
                if (doc.exists) {
                    const data = doc.data();
                    checkinYmd = toYmd(data.moveInDate || data.checkin);
                }

                pageState.tenantData = { uid: user.uid, email: user.email || '', checkinYmd };
                clearRealtimeSubscription();
                await subscribeRealtime(user);
            } catch (error) {
                console.error('Failed to load tenant my-payments page:', error);
                if (window.showNotification) {
                    window.showNotification('Could not load payment history.', 'error');
                }
            }
        });
    }
})();
