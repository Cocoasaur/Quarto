(function () {
    const TIME_ZONE = 'Asia/Manila';
    const MONTHS = [
        { value: '1', label: 'January' },
        { value: '2', label: 'February' },
        { value: '3', label: 'March' },
        { value: '4', label: 'April' },
        { value: '5', label: 'May' },
        { value: '6', label: 'June' },
        { value: '7', label: 'July' },
        { value: '8', label: 'August' },
        { value: '9', label: 'September' },
        { value: '10', label: 'October' },
        { value: '11', label: 'November' },
        { value: '12', label: 'December' },
    ];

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

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function slugify(value) {
        return normalizeText(value)
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            || 'item';
    }

    function getCurrentYmd() {
        const formatter = new Intl.DateTimeFormat('en-CA', {
            timeZone: TIME_ZONE,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
        });
        const parts = formatter.formatToParts(new Date());
        const year = parts.find((part) => part.type === 'year')?.value || '1970';
        const month = parts.find((part) => part.type === 'month')?.value || '01';
        const day = parts.find((part) => part.type === 'day')?.value || '01';
        return `${year}-${month}-${day}`;
    }

    function toYmd(value) {
        if (!value) return '';
        if (typeof value === 'object' && typeof value.toDate === 'function') {
            const dateObj = value.toDate();
            if (!Number.isNaN(dateObj.getTime())) return dateObj.toISOString().split('T')[0];
        }
        if (typeof value === 'object' && typeof value.seconds === 'number') {
            const dateObj = new Date(value.seconds * 1000);
            if (!Number.isNaN(dateObj.getTime())) return dateObj.toISOString().split('T')[0];
        }

        const raw = normalizeText(value);
        if (!raw) return '';
        if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;

        const parsed = new Date(raw);
        if (Number.isNaN(parsed.getTime())) return '';
        return parsed.toISOString().split('T')[0];
    }

    function createUtcDateFromYmd(ymd) {
        const safeYmd = toYmd(ymd);
        const match = safeYmd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (!match) return null;

        const year = Number(match[1]);
        const month = Number(match[2]);
        const day = Number(match[3]);
        const dateObj = new Date(Date.UTC(year, month - 1, day));
        return Number.isNaN(dateObj.getTime()) ? null : dateObj;
    }

    function formatCurrency(value) {
        return Number(value || 0).toLocaleString('en-PH', {
            style: 'currency',
            currency: 'PHP',
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
        });
    }

    function formatDate(value, options = {}) {
        const ymd = toYmd(value);
        if (!ymd) return options.emptyLabel || '—';

        const [year, month, day] = ymd.split('-').map(Number);
        const dateObj = new Date(Date.UTC(year, month - 1, day));
        if (Number.isNaN(dateObj.getTime())) return ymd;

        return new Intl.DateTimeFormat('en-US', {
            year: 'numeric',
            month: options.long ? 'long' : 'short',
            day: 'numeric',
            timeZone: 'UTC',
        }).format(dateObj);
    }

    function getMonthLabel(monthValue) {
        const monthNumber = Number(monthValue);
        return MONTHS.find((month) => Number(month.value) === monthNumber)?.label || '';
    }

    function deriveBillingPeriodFromYmd(ymd) {
        const safeYmd = toYmd(ymd);
        const match = safeYmd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (!match) return { year: 0, month: 0 };
        return {
            year: Number(match[1]),
            month: Number(match[2]),
        };
    }

    function getBillingPeriod(payment = {}) {
        const billingYear = toNumber(payment?.billingYear, 0);
        const billingMonth = toNumber(payment?.billingMonth, 0);
        if (billingYear > 0 && billingMonth >= 1 && billingMonth <= 12) {
            return { year: billingYear, month: billingMonth };
        }

        return deriveBillingPeriodFromYmd(
            payment?.dueDate || payment?.billingDate || payment?.paidOn || payment?.createdAt || payment?.updatedAt
        );
    }

    function formatBillingPeriodLabel(source = {}) {
        const year = toNumber(source?.year ?? source?.billingYear, 0);
        const month = toNumber(source?.month ?? source?.billingMonth, 0);
        if (year <= 0) return 'N/A';
        if (month >= 1 && month <= 12) {
            return `${getMonthLabel(month)} ${year}`;
        }
        return String(year);
    }

    function formatHistoryPeriodLabel(yearValue, monthValue) {
        const year = toNumber(yearValue, 0);
        const month = normalizeText(monthValue).toLowerCase() === 'all' ? 0 : toNumber(monthValue, 0);
        if (year <= 0) return 'All Billing Periods';
        if (month >= 1 && month <= 12) return `${getMonthLabel(month)} ${year}`;
        return `All Months of ${year}`;
    }

    function normalizeLineItems(lineItems = []) {
        if (!Array.isArray(lineItems)) return [];

        return lineItems
            .map((lineItem, index) => {
                const label = normalizeText(lineItem?.label || lineItem?.key || `Item ${index + 1}`);
                const amount = roundMoney(lineItem?.amount);
                if (!label || amount <= 0) return null;
                return {
                    key: slugify(lineItem?.key || label),
                    label,
                    amount,
                };
            })
            .filter(Boolean);
    }

    function buildFallbackLineItems(payment = {}) {
        const amount = roundMoney(payment?.amount);
        if (amount <= 0) return [];

        const paymentType = normalizeText(payment?.type) || 'Payment';
        const fallbackLabel = normalizeText(payment?.otherLabel)
            || normalizeText(payment?.customLabel)
            || paymentType;

        return [{
            key: slugify(fallbackLabel),
            label: fallbackLabel,
            amount,
        }];
    }

    function getPaymentLineItems(payment = {}) {
        const lineItems = normalizeLineItems(payment?.lineItems);
        return lineItems.length ? lineItems : buildFallbackLineItems(payment);
    }

    function getPaymentDescription(payment = {}) {
        const lineItems = getPaymentLineItems(payment);
        if (!lineItems.length) return normalizeText(payment?.type) || 'Payment';
        if (lineItems.length === 1) return lineItems[0].label;

        const labels = lineItems.map((item) => item.label);
        if (labels.length <= 3) return labels.join(', ');
        return `${labels.slice(0, 2).join(', ')} +${labels.length - 2} more`;
    }

    function collectAvailableBillingYears(payments = [], fallbackYear = '') {
        const years = new Set();
        const fallback = toNumber(fallbackYear, 0);
        if (fallback > 0) years.add(fallback);

        (Array.isArray(payments) ? payments : []).forEach((payment) => {
            const billingPeriod = getBillingPeriod(payment);
            if (billingPeriod.year > 0) years.add(billingPeriod.year);
        });

        return [...years].sort((left, right) => right - left);
    }

    function filterPaymentsByBillingPeriod(payments = [], options = {}) {
        const selectedYear = toNumber(options?.year, 0);
        const selectedMonth = normalizeText(options?.month).toLowerCase() === 'all' ? 0 : toNumber(options?.month, 0);

        return (Array.isArray(payments) ? payments : []).filter((payment) => {
            const billingPeriod = getBillingPeriod(payment);
            if (selectedYear > 0 && billingPeriod.year !== selectedYear) return false;
            if (selectedMonth > 0 && billingPeriod.month !== selectedMonth) return false;
            return true;
        });
    }

    function buildPrintStyles() {
        return `
body{margin:0;padding:24px;background:#eef3f8;color:#1e293b;font-family:'Segoe UI',system-ui,sans-serif}
.qp-shell{max-width:820px;margin:0 auto;background:#fff;border:1px solid #dbe3ee;border-radius:18px;box-shadow:0 18px 42px rgba(15,23,42,.12);padding:28px 32px}
.qp-header{display:flex;justify-content:space-between;gap:18px;align-items:flex-start;margin-bottom:20px}
.qp-brand{display:flex;flex-direction:column;gap:4px}
.qp-logo{font-size:20px;font-weight:800;letter-spacing:-.4px}
.qp-logo-dark{color:#1e3a8a}.qp-logo-light{color:#3b82f6}.qp-logo-sub{font-size:12px;font-weight:600;color:#64748b;margin-left:6px}
.qp-address{font-size:11px;color:#94a3b8;max-width:360px;line-height:1.45}
.qp-meta{font-size:12px;color:#64748b;text-align:right;line-height:1.5}
.qp-meta strong{display:block;font-size:16px;color:#0f172a}
.qp-rule{border:none;border-top:2px solid #1e3a8a;margin:16px 0 20px}
.qp-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 16px;margin-bottom:18px}
.qp-card{background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:14px 16px}
.qp-card-label{display:block;font-size:10px;font-weight:700;color:#94a3b8;text-transform:uppercase;letter-spacing:.7px;margin-bottom:6px}
.qp-card-value{display:block;font-size:14px;font-weight:700;color:#0f172a}
.qp-card-note{margin-top:6px;font-size:11px;color:#64748b;line-height:1.45}
.qp-section-title{font-size:11px;font-weight:700;color:#64748b;letter-spacing:1px;text-transform:uppercase;margin:18px 0 10px}
.qp-table-wrap{overflow:hidden;border:1px solid #dbe3ee;border-radius:14px}
.qp-table{width:100%;border-collapse:collapse;font-size:12px}
.qp-table th{background:#1e3a8a;color:#fff;padding:10px 12px;text-align:left;font-size:10px;font-weight:700;letter-spacing:.5px;text-transform:uppercase}
.qp-table td{padding:10px 12px;border-bottom:1px solid #eef2f7;color:#334155;vertical-align:top}
.qp-table tbody tr:last-child td{border-bottom:none}
.qp-table tbody tr:nth-child(even) td{background:#f8fafc}
.qp-align-right{text-align:right}
.qp-status-row{display:flex;justify-content:flex-end;margin:14px 0 0}
.qp-status-pill{display:inline-flex;align-items:center;gap:8px;padding:10px 14px;border-radius:999px;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.8px}
.qp-status-pill.status-paid{background:#d1fae5;color:#065f46}
.qp-status-pill.status-pending{background:#fef3c7;color:#92400e}
.qp-status-pill.status-overdue{background:#fee2e2;color:#991b1b}
.qp-status-pill.status-partially-paid{background:#dbeafe;color:#1d4ed8}
.qp-total-box{display:flex;justify-content:flex-end;margin-top:14px}
.qp-total-inner{min-width:220px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:12px;padding:14px 18px}
.qp-total-label{font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.7px;margin-bottom:6px}
.qp-total-value{font-size:24px;font-weight:800;color:#0f4c81}
.qp-note{margin-top:14px;padding:12px 14px;border-radius:12px;background:#eff6ff;border-left:4px solid #3b82f6;color:#334155;font-size:12px;line-height:1.55}
.qp-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-bottom:16px}
.qp-stat{background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:12px 10px;text-align:center}
.qp-stat-value{font-size:16px;font-weight:800;color:#0f4c81}
.qp-stat-label{font-size:10px;color:#64748b;text-transform:uppercase;letter-spacing:.6px;margin-top:4px}
.qp-footer{margin-top:18px;padding-top:12px;border-top:1px solid #e2e8f0;font-size:10px;color:#94a3b8;text-align:center}
@media print{
  body{padding:0;background:#fff}
  .qp-shell{box-shadow:none;border:none;border-radius:0;padding:0;max-width:none}
  .qp-card,.qp-stat,.qp-total-inner{break-inside:avoid;page-break-inside:avoid}
  .qp-table th,.qp-status-pill,.qp-total-inner,.qp-note,.qp-card,.qp-stat{-webkit-print-color-adjust:exact;print-color-adjust:exact}
  @page{size:auto;margin:12mm}
}
        `;
    }

    function buildDocumentShell(title, bodyHtml) {
        return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(title)}</title>
<style>${buildPrintStyles()}</style>
</head>
<body>
${bodyHtml}
<script>window.onload=function(){window.print();};<\/script>
</body>
</html>`;
    }

    function buildHeader(propertyInfo = {}, documentTitle = '', metaLines = []) {
        const propertyName = normalizeText(propertyInfo?.propertyName) || 'Boarding House';
        const propertyAddress = normalizeText(propertyInfo?.address);
        const safeMetaLines = (Array.isArray(metaLines) ? metaLines : []).filter(Boolean);

        return `
<div class="qp-header">
    <div class="qp-brand">
        <div class="qp-logo">
            <span class="qp-logo-dark">Quar</span><span class="qp-logo-light">to</span>
            <span class="qp-logo-sub">${escapeHtml(propertyName)}</span>
        </div>
        ${propertyAddress ? `<div class="qp-address">${escapeHtml(propertyAddress)}</div>` : ''}
    </div>
    <div class="qp-meta">
        <strong>${escapeHtml(documentTitle)}</strong>
        ${safeMetaLines.map((line) => `<div>${escapeHtml(line)}</div>`).join('')}
    </div>
</div>
<hr class="qp-rule">
        `;
    }

    function buildPaymentReceiptHtml(options = {}) {
        const payment = options?.payment || {};
        const billingPeriod = getBillingPeriod(payment);
        const lineItems = getPaymentLineItems(payment);
        const totalAmount = roundMoney(payment?.amount || lineItems.reduce((sum, item) => sum + roundMoney(item.amount), 0));
        const paymentStatus = normalizeText(payment?.status) || 'Paid';
        const statusClass = paymentStatus.toLowerCase().replace(/\s+/g, '-');
        const receiptDate = formatDate(payment?.paidOn || payment?.updatedAt || payment?.dueDate || getCurrentYmd(), { long: true, emptyLabel: 'N/A' });
        const tenantName = normalizeText(options?.tenantName || payment?.displayTenantName || payment?.tenantName) || 'Tenant';
        const tenantRoom = normalizeText(options?.room || payment?.displayRoom || payment?.room);
        const roomReassignmentNote = normalizeText(options?.roomReassignmentNote || payment?.roomReassignmentNote);
        const paymentMethod = normalizeText(payment?.method) || 'N/A';
        const referenceNumber = normalizeText(payment?.referenceNumber);
        const receivedBy = normalizeText(options?.receivedByName || payment?.receivedByName || payment?.postedByName);
        const documentTitle = normalizeText(options?.documentTitle) || 'Payment Receipt';
        const generatedOn = formatDate(getCurrentYmd(), { long: true, emptyLabel: 'N/A' });
        const receiptRows = lineItems.map((item, index) => `
            <tr>
                <td>${index + 1}. ${escapeHtml(item.label)}</td>
                <td class="qp-align-right">${formatCurrency(item.amount)}</td>
            </tr>
        `).join('');

        const paymentDetailsRows = [
            ['Amount Paid', formatCurrency(totalAmount)],
            ['Payment Method', paymentMethod],
            ['Reference Number', referenceNumber || '—'],
            ['Received By', receivedBy || '—'],
        ].map(([label, value]) => `
            <div class="qp-card">
                <span class="qp-card-label">${escapeHtml(label)}</span>
                <span class="qp-card-value">${escapeHtml(value)}</span>
            </div>
        `).join('');

        const metaLines = [
            `Generated: ${generatedOn}`,
        ];

        const bodyHtml = `
<div class="qp-shell">
    ${buildHeader(options?.propertyInfo || {}, documentTitle, metaLines)}

    <div class="qp-grid">
        <div class="qp-card">
            <span class="qp-card-label">Receipt ID</span>
            <span class="qp-card-value">${escapeHtml(normalizeText(payment?.id) || 'N/A')}</span>
        </div>
        <div class="qp-card">
            <span class="qp-card-label">Date</span>
            <span class="qp-card-value">${escapeHtml(receiptDate)}</span>
        </div>
        <div class="qp-card">
            <span class="qp-card-label">Tenant Name</span>
            <span class="qp-card-value">${escapeHtml(tenantName)}</span>
        </div>
        <div class="qp-card">
            <span class="qp-card-label">Month</span>
            <span class="qp-card-value">${escapeHtml(formatBillingPeriodLabel(billingPeriod))}</span>
        </div>
        ${tenantRoom ? `
        <div class="qp-card">
            <span class="qp-card-label">Room</span>
            <span class="qp-card-value">${escapeHtml(tenantRoom)}</span>
            ${roomReassignmentNote ? `<div class="qp-card-note">${escapeHtml(roomReassignmentNote)}</div>` : ''}
        </div>
        ` : ''}
    </div>

    <div class="qp-section-title">Description</div>
    <div class="qp-table-wrap">
        <table class="qp-table">
            <thead>
                <tr>
                    <th>Description</th>
                    <th class="qp-align-right">Amount (PHP)</th>
                </tr>
            </thead>
            <tbody>
                ${receiptRows || '<tr><td>No payment line items available.</td><td class="qp-align-right">—</td></tr>'}
            </tbody>
        </table>
    </div>

    <div class="qp-total-box">
        <div class="qp-total-inner">
            <div class="qp-total-label">Total Amount Due</div>
            <div class="qp-total-value">${formatCurrency(totalAmount)}</div>
        </div>
    </div>

    ${roundMoney(payment?.amountPaid) > 0 ? `
    <div class="qp-grid" style="margin-top: 14px;">
        <div class="qp-card">
            <span class="qp-card-label">Amount Paid So Far</span>
            <span class="qp-card-value">${formatCurrency(payment.amountPaid)}</span>
        </div>
        <div class="qp-card" style="border-color: ${roundMoney(payment.balance) > 0 ? '#f59e0b' : '#e2e8f0'}">
            <span class="qp-card-label">Remaining Balance</span>
            <span class="qp-card-value" style="color: ${roundMoney(payment.balance) > 0 ? '#d97706' : '#0f172a'}">${formatCurrency(payment.balance)}</span>
        </div>
    </div>
    ` : ''}

    <div class="qp-status-row">
        <div class="qp-status-pill status-${escapeHtml(statusClass)}">Payment Status: ${escapeHtml(paymentStatus)}</div>
    </div>

    <div class="qp-section-title">Payment Details</div>
    <div class="qp-grid">
        ${paymentDetailsRows}
    </div>

    ${roundMoney(payment?.balance) > 0 ? `
    <div class="qp-note" style="border-left-color: #f59e0b; background: #fffbeb;">
        <strong>Balance Note:</strong> This payment is not yet fully settled. A remaining balance of <strong>${formatCurrency(payment.balance)}</strong> is still outstanding for this billing period.
    </div>
    ` : ''}

    ${normalizeText(payment?.notes) ? `
    <div class="qp-note">
        <strong>Note:</strong> ${escapeHtml(normalizeText(payment?.notes))}
    </div>
    ` : ''}

    <div class="qp-footer">
        This is an auto-generated payment receipt from the Quarto Boarding House Management System.
    </div>
</div>
        `;

        return buildDocumentShell(documentTitle, bodyHtml);
    }

    function buildPaymentHistoryHtml(options = {}) {
        const payments = Array.isArray(options?.payments) ? options.payments : [];
        const showTenantColumn = Boolean(options?.showTenantColumn);
        const documentTitle = normalizeText(options?.documentTitle) || 'Payment History';
        const generatedOn = formatDate(getCurrentYmd(), { long: true, emptyLabel: 'N/A' });
        const periodLabel = normalizeText(options?.periodLabel) || 'All Billing Periods';
        const scopeLabel = normalizeText(options?.scopeLabel);
        const selectedTenantName = normalizeText(options?.selectedTenantName);

        const totalRecords = payments.length;
        const totalAmount = roundMoney(payments.reduce((sum, payment) => sum + roundMoney(payment?.amount), 0));
        const paidAmount = roundMoney(payments
            .filter((payment) => normalizeText(payment?.status).toLowerCase() === 'paid')
            .reduce((sum, payment) => sum + roundMoney(payment?.amount), 0));
        const pendingAmount = roundMoney(payments
            .filter((payment) => normalizeText(payment?.status).toLowerCase() === 'pending')
            .reduce((sum, payment) => sum + roundMoney(payment?.amount), 0));
        const overdueAmount = roundMoney(payments
            .filter((payment) => normalizeText(payment?.status).toLowerCase() === 'overdue')
            .reduce((sum, payment) => sum + roundMoney(payment?.amount), 0));

        const headers = [
            'Receipt ID',
            'Billing Period',
            ...(showTenantColumn ? ['Tenant'] : []),
            'Description',
            'Amount',
            'Due Date',
            'Paid On',
            'Status',
        ];

        const rowsHtml = payments.length ? payments.map((payment) => {
            const paymentStatus = normalizeText(payment?.status) || 'Pending';
            const statusClass = paymentStatus.toLowerCase().replace(/\s+/g, '-');
            const billingPeriod = formatBillingPeriodLabel(getBillingPeriod(payment));
            const tenantName = normalizeText(payment?.displayTenantName || payment?.tenantName) || 'Tenant';
            const description = getPaymentDescription(payment);

            return `
                <tr>
                    <td>${escapeHtml(normalizeText(payment?.id) || 'N/A')}</td>
                    <td>${escapeHtml(billingPeriod)}</td>
                    ${showTenantColumn ? `<td>${escapeHtml(tenantName)}</td>` : ''}
                    <td>${escapeHtml(description)}</td>
                    <td class="qp-align-right">${formatCurrency(payment?.amount)}</td>
                    <td>${escapeHtml(formatDate(payment?.dueDate))}</td>
                    <td>${escapeHtml(formatDate(payment?.paidOn))}</td>
                    <td><span class="qp-status-pill status-${escapeHtml(statusClass)}">${escapeHtml(paymentStatus)}</span></td>
                </tr>
            `;
        }).join('') : `
            <tr>
                <td colspan="${headers.length}" style="text-align:center;">No payment records found for this billing period.</td>
            </tr>
        `;

        const metaLines = [
            `Generated: ${generatedOn}`,
            `Period: ${periodLabel}`,
            ...(scopeLabel ? [`Scope: ${scopeLabel}`] : []),
            ...(selectedTenantName ? [`Tenant: ${selectedTenantName}`] : []),
        ];

        const bodyHtml = `
<div class="qp-shell">
    ${buildHeader(options?.propertyInfo || {}, documentTitle, metaLines)}

    <div class="qp-stats">
        <div class="qp-stat">
            <div class="qp-stat-value">${escapeHtml(String(totalRecords))}</div>
            <div class="qp-stat-label">Total Records</div>
        </div>
        <div class="qp-stat">
            <div class="qp-stat-value">${formatCurrency(totalAmount)}</div>
            <div class="qp-stat-label">Total Amount</div>
        </div>
        <div class="qp-stat">
            <div class="qp-stat-value">${formatCurrency(paidAmount)}</div>
            <div class="qp-stat-label">Paid Amount</div>
        </div>
        <div class="qp-stat">
            <div class="qp-stat-value">${formatCurrency(pendingAmount + overdueAmount)}</div>
            <div class="qp-stat-label">Outstanding</div>
        </div>
    </div>

    <div class="qp-table-wrap">
        <table class="qp-table">
            <thead>
                <tr>
                    ${headers.map((header) => `<th>${escapeHtml(header)}</th>`).join('')}
                </tr>
            </thead>
            <tbody>
                ${rowsHtml}
            </tbody>
        </table>
    </div>

    <div class="qp-footer">
        This is an auto-generated payment history document from the Quarto Boarding House Management System.
    </div>
</div>
        `;

        return buildDocumentShell(documentTitle, bodyHtml);
    }

    function summarizePaymentHistory(payments = []) {
        const safePayments = Array.isArray(payments) ? payments : [];
        return {
            totalRecords: safePayments.length,
            totalAmount: roundMoney(safePayments.reduce((sum, payment) => sum + roundMoney(payment?.amount), 0)),
            paidAmount: roundMoney(safePayments
                .filter((payment) => normalizeText(payment?.status).toLowerCase() === 'paid')
                .reduce((sum, payment) => sum + roundMoney(payment?.amount), 0)),
            pendingAmount: roundMoney(safePayments
                .filter((payment) => normalizeText(payment?.status).toLowerCase() === 'pending')
                .reduce((sum, payment) => sum + roundMoney(payment?.amount), 0)),
            overdueAmount: roundMoney(safePayments
                .filter((payment) => normalizeText(payment?.status).toLowerCase() === 'overdue')
                .reduce((sum, payment) => sum + roundMoney(payment?.amount), 0)),
        };
    }

    function formatPreviewReceiptId(value) {
        const receiptId = normalizeText(value) || 'N/A';
        if (receiptId.length <= 18) return receiptId;
        return `${receiptId.slice(0, 10)}...${receiptId.slice(-4)}`;
    }

    function buildPaymentHistoryPreviewHtml(options = {}) {
        const payments = Array.isArray(options?.payments) ? options.payments : [];
        const periodLabel = normalizeText(options?.periodLabel) || 'All Billing Periods';
        const scopeLabel = normalizeText(options?.scopeLabel);
        const selectedTenantName = normalizeText(options?.selectedTenantName);
        const showTenantColumn = Boolean(options?.showTenantColumn);
        const maxRows = Math.max(1, toNumber(options?.maxRows, 6));
        const summary = summarizePaymentHistory(payments);
        const previewRows = payments.slice(0, maxRows);

        const columns = [
            { key: 'receipt', label: 'Receipt ID', headerClass: 'history-preview-head--receipt' },
            ...(showTenantColumn ? [{ key: 'tenant', label: 'Tenant', headerClass: 'history-preview-head--tenant' }] : []),
            { key: 'description', label: 'Description', headerClass: 'history-preview-head--description' },
            { key: 'amount', label: 'Amount', headerClass: 'history-preview-head--amount history-preview-align-right' },
            { key: 'status', label: 'Status', headerClass: 'history-preview-head--status' },
        ];

        const rowsHtml = previewRows.length ? previewRows.map((payment) => {
            const paymentStatus = normalizeText(payment?.status) || 'Pending';
            const statusClass = paymentStatus.toLowerCase().replace(/\s+/g, '-');
            const receiptId = normalizeText(payment?.id) || 'N/A';
            const tenantName = normalizeText(payment?.displayTenantName || payment?.tenantName) || 'Tenant';
            const description = getPaymentDescription(payment);
            return `
                <tr>
                    <td class="history-preview-cell history-preview-cell--receipt" title="${escapeHtml(receiptId)}">
                        <span class="history-preview-cell-value">${escapeHtml(formatPreviewReceiptId(receiptId))}</span>
                    </td>
                    ${showTenantColumn ? `
                    <td class="history-preview-cell history-preview-cell--tenant" title="${escapeHtml(tenantName)}">
                        <span class="history-preview-cell-value">${escapeHtml(tenantName)}</span>
                    </td>` : ''}
                    <td class="history-preview-cell history-preview-cell--description" title="${escapeHtml(description)}">
                        <span class="history-preview-cell-value">${escapeHtml(description)}</span>
                    </td>
                    <td class="history-preview-cell history-preview-cell--amount history-preview-align-right">
                        <span class="history-preview-cell-value">${formatCurrency(payment?.amount)}</span>
                    </td>
                    <td class="history-preview-cell history-preview-cell--status">
                        <span class="history-preview-badge status-${escapeHtml(statusClass)}">${escapeHtml(paymentStatus)}</span>
                    </td>
                </tr>
            `;
        }).join('') : `
            <tr>
                <td colspan="${columns.length}" class="history-preview-empty-cell">No records match the current filters.</td>
            </tr>
        `;

        return `
            <div class="history-preview-shell">
                <div class="history-preview-meta">
                    <div class="history-preview-meta-title">Payment History Preview</div>
                    <div class="history-preview-meta-text">Period: ${escapeHtml(periodLabel)}</div>
                    ${scopeLabel ? `<div class="history-preview-meta-text">Scope: ${escapeHtml(scopeLabel)}</div>` : ''}
                    ${selectedTenantName ? `<div class="history-preview-meta-text">Tenant: ${escapeHtml(selectedTenantName)}</div>` : ''}
                </div>

                <div class="history-preview-stats">
                    <div class="history-preview-stat">
                        <span class="history-preview-stat-value">${escapeHtml(String(summary.totalRecords))}</span>
                        <span class="history-preview-stat-label">Records</span>
                    </div>
                    <div class="history-preview-stat">
                        <span class="history-preview-stat-value">${formatCurrency(summary.totalAmount)}</span>
                        <span class="history-preview-stat-label">Total</span>
                    </div>
                    <div class="history-preview-stat">
                        <span class="history-preview-stat-value">${formatCurrency(summary.paidAmount)}</span>
                        <span class="history-preview-stat-label">Paid</span>
                    </div>
                    <div class="history-preview-stat">
                        <span class="history-preview-stat-value">${formatCurrency(summary.pendingAmount + summary.overdueAmount)}</span>
                        <span class="history-preview-stat-label">Outstanding</span>
                    </div>
                </div>

                <div class="history-preview-table-wrap">
                    <table class="history-preview-table">
                        <thead>
                            <tr>
                                ${columns.map((column) => `
                                    <th class="${escapeHtml(column.headerClass || '')}">${escapeHtml(column.label)}</th>
                                `).join('')}
                            </tr>
                        </thead>
                        <tbody>
                            ${rowsHtml}
                        </tbody>
                    </table>
                </div>

                <div class="history-preview-footnote">
                    ${payments.length > maxRows
                        ? `Showing the first ${maxRows} of ${payments.length} matching records in the preview.`
                        : `The preview reflects the records that will be included in the printed document.`}
                </div>
            </div>
        `;
    }

    function printHtmlDocument(options = {}) {
        const title = normalizeText(options?.title) || 'Print Document';
        const html = normalizeText(options?.html);
        if (!html) return false;

        const width = toNumber(options?.width, 960) || 960;
        const height = toNumber(options?.height, 900) || 900;
        const printWindow = window.open('', '_blank', `width=${width},height=${height}`);
        if (!printWindow) return false;

        printWindow.document.write(html);
        printWindow.document.close();
        return true;
    }

    window.QuartoPaymentPrinting = {
        MONTHS,
        normalizeText,
        toNumber,
        roundMoney,
        escapeHtml,
        toYmd,
        getCurrentYmd,
        formatCurrency,
        formatDate,
        getBillingPeriod,
        formatBillingPeriodLabel,
        formatHistoryPeriodLabel,
        collectAvailableBillingYears,
        filterPaymentsByBillingPeriod,
        getPaymentLineItems,
        getPaymentDescription,
        summarizePaymentHistory,
        buildPaymentHistoryPreviewHtml,
        buildPaymentReceiptHtml,
        buildPaymentHistoryHtml,
        printHtmlDocument,
    };
})();
