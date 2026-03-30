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

    async function getPropertyInfoForReceipt() {
        const cached = (() => {
            try {
                const parsed = JSON.parse(localStorage.getItem('quarto_property_info') || '{}');
                if (parsed && typeof parsed === 'object') {
                    return {
                        propertyName: normalizeText(parsed.propertyName),
                        address: normalizeText(parsed.address),
                    };
                }
            } catch (_) {
                // ignore cache parse errors
            }
            return { propertyName: '', address: '' };
        })();

        if (!window.db?.collection) return cached;

        try {
            const snap = await window.db.collection('public_settings').doc('property').get();
            if (!snap.exists) return cached;

            const remote = snap.data() || {};
            const resolved = {
                propertyName: normalizeText(remote.propertyName),
                address: normalizeText(remote.address),
            };

            if (resolved.propertyName || resolved.address) {
                localStorage.setItem('quarto_property_info', JSON.stringify(resolved));
                return resolved;
            }
        } catch (error) {
            console.warn('Could not load property info for receipt:', error);
        }

        return cached;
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
                    ? `<button class="action-print-btn" type="button" onclick="window.printTenantPaymentReceipt('${payment.id}')">Print Receipt</button>`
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

        const propertyInfoPromise = getPropertyInfoForReceipt();

        const printedOn = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
        const tenantName = payment.tenantName || 'Tenant';
        const tenantRoom = payment.room || 'N/A';
        const tenantEmail = pageState.tenantData?.email || 'N/A';
        const checkinYmd = pageState.tenantData?.checkinYmd || '';

        // Use ALL payments for this tenant (pageState.payments is already filtered by tenantUid)
        const allPayments = [...pageState.payments].sort((a, b) =>
            String(a.dueDate || '9999-12-31').localeCompare(String(b.dueDate || '9999-12-31'))
        );

        // Build table rows
        const tableRows = allPayments.map((p, i) => `
            <tr>
                <td>${i + 1}</td>
                <td>${escapeHtml(p.type || 'N/A')}</td>
                <td>${formatCurrency(p.amount)}</td>
                <td>${escapeHtml(formatDate(p.dueDate))}</td>
                <td>${escapeHtml(p.paidOn ? formatDate(p.paidOn) : '—')}</td>
                <td>${escapeHtml(p.method || 'Cash')}</td>
                <td class="status-${(p.status || '').toLowerCase()}">${escapeHtml(p.status)}</td>
            </tr>`).join('');

        const totalPaid = allPayments.filter((p) => p.status === 'Paid').reduce((s, p) => s + p.amount, 0);

        Promise.resolve(propertyInfoPromise).then((propertyInfo) => {
            const propertyName = normalizeText(propertyInfo?.propertyName) || 'Boarding House';
            const propertyAddress = normalizeText(propertyInfo?.address);

        const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Payment Receipt — ${escapeHtml(tenantName)}</title>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>
body { font-family: 'Inter', sans-serif; color: #1e293b; padding: 40px; max-width: 850px; margin: 0 auto; line-height: 1.5; }
.header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 50px; }
.header-left { display: flex; flex-direction: column; gap: 4px; }
.logo { font-size: 28px; font-weight: 800; display: flex; align-items: center; letter-spacing: -0.5px; }
.q-dark { color: #1e3a8a; }
.q-light { color: #3b82f6; }
.q-sub { font-size: 15px; font-weight: 500; color: #64748b; margin-left: 10px; letter-spacing: 0; position: relative; top: 1px; }
.property-address { font-size: 12px; color: #94a3b8; max-width: 360px; }

.header-right { text-align: right; }
.doc-title { font-size: 16px; font-weight: 700; color: #0f172a; margin-bottom: 4px; }
.printed-date { font-size: 13px; color: #64748b; }

.section-title { font-size: 12px; font-weight: 700; color: #64748b; letter-spacing: 1px; text-transform: uppercase; margin-bottom: 16px; }
.info-box { background: #f8fafc; border-radius: 12px; padding: 24px 30px; display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 24px 16px; margin-bottom: 40px; }
.info-group { display: flex; flex-direction: column; gap: 4px; }
.info-label { font-size: 10px; font-weight: 600; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.5px; }
.info-value { font-size: 14px; font-weight: 700; color: #0f172a; }

.table-container { margin-bottom: 24px; }
table { width: 100%; border-collapse: collapse; text-align: left; }
th, td { padding: 14px 16px; font-size: 14px; }
th { background: #1e3a8a; color: white; font-size: 13px; font-weight: 600; }
th:first-child { border-top-left-radius: 8px; border-bottom-left-radius: 8px; width: 40px; }
th:last-child { border-top-right-radius: 8px; border-bottom-right-radius: 8px; }
td { border-bottom: 1px solid #e2e8f0; font-weight: 500; color: #334155; }

.status-paid { color: #059669 !important; font-weight: 600; }
.status-pending { color: #ea580c !important; font-weight: 600; }
.status-overdue { color: #dc2626 !important; font-weight: 600; }

.totals-wrapper { display: flex; justify-content: flex-end; margin-bottom: 60px; }
.totals-box { background: #f0fdf4; border-radius: 8px; padding: 16px 24px; min-width: 220px; text-align: center; }
.totals-label { font-size: 12px; font-weight: 500; color: #64748b; margin-bottom: 4px; }
.totals-amount { font-size: 24px; font-weight: 800; color: #059669; }

.footer { border-top: 1px solid #e2e8f0; padding-top: 24px; font-size: 12px; color: #94a3b8; text-align: center; }

@media print {
    body { padding: 0; margin: 0; }
    .info-box { background: #f8fafc !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    th { background: #1e3a8a !important; color: white !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .totals-box { background: #f0fdf4 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .q-dark { color: #1e3a8a !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .q-light { color: #3b82f6 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .status-paid { color: #059669 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .status-pending { color: #ea580c !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}
</style>
</head>
<body>

<div class="header">
    <div class="header-left">
        <div class="logo">
            <span class="q-dark">Quar</span><span class="q-light">to</span>
            <span class="q-sub">${escapeHtml(propertyName)}</span>
        </div>
        ${propertyAddress ? `<div class="property-address">${escapeHtml(propertyAddress)}</div>` : ''}
    </div>
    <div class="header-right">
        <div class="doc-title">Payment Receipt</div>
        <div class="printed-date">Printed: ${escapeHtml(printedOn)}</div>
    </div>
</div>

<div class="section-title">TENANT INFORMATION</div>
<div class="info-box">
    <div class="info-group">
        <span class="info-label">FULL NAME</span>
        <span class="info-value">${escapeHtml(tenantName)}</span>
    </div>
    <div class="info-group">
        <span class="info-label">ROOM</span>
        <span class="info-value">${escapeHtml(tenantRoom)}</span>
    </div>
    <div class="info-group">
        <span class="info-label">EMAIL</span>
        <span class="info-value">${escapeHtml(tenantEmail)}</span>
    </div>
    <div class="info-group">
        <span class="info-label">CHECK-IN DATE</span>
        <span class="info-value">${checkinYmd ? escapeHtml(formatDate(checkinYmd)) : 'N/A'}</span>
    </div>
</div>

<div class="section-title">PAYMENT HISTORY</div>
<div class="table-container">
    <table>
        <thead>
            <tr>
                <th>#</th>
                <th>Type</th>
                <th>Amount</th>
                <th>Due Date</th>
                <th>Paid On</th>
                <th>Method</th>
                <th>Status</th>
            </tr>
        </thead>
        <tbody>
            ${tableRows}
        </tbody>
    </table>
</div>

<div class="totals-wrapper">
    <div class="totals-box">
        <div class="totals-label">Total Amount Paid</div>
        <div class="totals-amount">${formatCurrency(totalPaid)}</div>
    </div>
</div>

<div class="footer">
    This is an auto-generated payment receipt from the Quarto Boarding House Management System. For inquiries, please contact the management office.
</div>

<script>window.onload = function() { window.print(); };</script>
</body>
</html>`;

        const printWindow = window.open('', '_blank', 'width=900,height=800');
        if (!printWindow) return;
        printWindow.document.write(html);
        printWindow.document.close();
        });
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
