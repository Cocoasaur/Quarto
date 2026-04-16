/**
 * my-payments.js
 * Tenant payment page:
 *  - Due balance + admin-set next due date
 *  - Posted payment history from managed_payments
 *  - Single-payment receipts
 *  - Billing-period payment history printing
 */

(function () {
    const TENANT_TIME_ZONE = 'Asia/Manila';
    const TENANT_SNAPSHOT_TTL_MS = 60000;
    const TENANT_PROFILE_CACHE_PREFIX = 'quarto_tenant_profile_snapshot_';
    const TENANT_PAYMENTS_CACHE_PREFIX = 'quarto_tenant_managed_payments_snapshot_';
    const sharedState = window.QuartoState || null;
    const roomReceiptHelper = window.QuartoRoomReceiptTransition || null;
    const paymentPrinting = window.QuartoPaymentPrinting || null;
    const pageState = {
        payments: [],
        tenantData: null,
    };
    let authUnsub = null;

    document.addEventListener('DOMContentLoaded', () => {
        initPage();
        window.addEventListener('beforeunload', clearPageSubscriptions);
        document.getElementById('searchPaymentHistory')?.addEventListener('input', filterRows);
        document.getElementById('tenantPrintPaymentHistoryBtn')?.addEventListener('click', showTenantPaymentHistoryModal);
    });

    function normalizeText(value) {
        return String(value || '').trim();
    }

    function toNumber(value, fallback = 0) {
        const parsed = Number(String(value ?? '').replace(/,/g, '').trim());
        return Number.isFinite(parsed) ? parsed : fallback;
    }

    function toYmd(value) {
        if (typeof paymentPrinting?.toYmd === 'function') {
            return paymentPrinting.toYmd(value);
        }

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
        if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
        const d = new Date(raw);
        if (Number.isNaN(d.getTime())) return '';
        return d.toISOString().split('T')[0];
    }

    function formatDate(value, options = {}) {
        if (typeof paymentPrinting?.formatDate === 'function') {
            return paymentPrinting.formatDate(value, options);
        }

        const ymd = toYmd(value);
        if (!ymd) return options.emptyLabel || 'N/A';
        const d = new Date(ymd + 'T00:00:00');
        if (Number.isNaN(d.getTime())) return ymd;
        return d.toLocaleDateString('en-US', {
            year: 'numeric',
            month: options.long ? 'long' : 'short',
            day: 'numeric',
        });
    }

    function formatCurrency(value) {
        if (typeof paymentPrinting?.formatCurrency === 'function') {
            return paymentPrinting.formatCurrency(value);
        }

        return Number(value || 0).toLocaleString('en-PH', {
            style: 'currency',
            currency: 'PHP',
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
        });
    }

    function escapeHtml(value) {
        if (typeof paymentPrinting?.escapeHtml === 'function') {
            return paymentPrinting.escapeHtml(value);
        }

        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function serializeFirestoreValue(value) {
        if (value && typeof value.toDate === 'function') {
            const dateObj = value.toDate();
            return Number.isNaN(dateObj.getTime()) ? null : dateObj.toISOString();
        }

        if (Array.isArray(value)) {
            return value.map((entry) => serializeFirestoreValue(entry));
        }

        if (value && typeof value === 'object') {
            const next = {};
            Object.keys(value).forEach((key) => {
                next[key] = serializeFirestoreValue(value[key]);
            });
            return next;
        }

        return value;
    }

    function getSnapshotCacheKey(prefix, identity) {
        return `${prefix}${String(identity || '').trim()}`;
    }

    function readSnapshotCache(cacheKey, fallback) {
        if (!cacheKey) {
            return { fetchedAt: 0, value: fallback };
        }

        try {
            const parsed = JSON.parse(localStorage.getItem(cacheKey) || 'null');
            if (!parsed || typeof parsed !== 'object') {
                return { fetchedAt: 0, value: fallback };
            }
            return {
                fetchedAt: Number(parsed.fetchedAt) || 0,
                value: parsed.value === undefined ? fallback : parsed.value,
            };
        } catch {
            return { fetchedAt: 0, value: fallback };
        }
    }

    function isSnapshotCacheFresh(entry, ttlMs = TENANT_SNAPSHOT_TTL_MS) {
        return Boolean(entry?.fetchedAt) && (Date.now() - Number(entry.fetchedAt)) < ttlMs;
    }

    function saveSnapshotCache(cacheKey, value) {
        if (!cacheKey) return value;

        try {
            localStorage.setItem(cacheKey, JSON.stringify({
                fetchedAt: Date.now(),
                value,
            }));
        } catch (error) {
            console.warn(`Could not persist cache for ${cacheKey}:`, error);
        }

        return value;
    }

    async function fetchWithTTL({ cacheKey, fallback, fetcher, label, ttlMs = TENANT_SNAPSHOT_TTL_MS }) {
        const cached = readSnapshotCache(cacheKey, fallback);
        if (isSnapshotCacheFresh(cached, ttlMs)) {
            return cached.value;
        }

        if (typeof fetcher !== 'function') {
            return cached.value;
        }

        try {
            const value = await fetcher();
            return saveSnapshotCache(cacheKey, value ?? fallback);
        } catch (error) {
            console.warn(`Could not load ${label || cacheKey}. Using cached value if available.`, error);
            return cached.value;
        }
    }

    function notify(message, type = 'info') {
        if (typeof window.showNotification === 'function') {
            window.showNotification(message, type);
            return;
        }
        console.log(String(message || ''));
    }

    function getCurrentYmd() {
        if (typeof paymentPrinting?.getCurrentYmd === 'function') {
            return paymentPrinting.getCurrentYmd();
        }

        const formatter = new Intl.DateTimeFormat('en-CA', {
            timeZone: TENANT_TIME_ZONE,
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

    function getTenantDisplayName(record, fallback = '') {
        if (typeof sharedState?.getTenantDisplayName === 'function') {
            return sharedState.getTenantDisplayName(record, fallback);
        }

        const firstName = normalizeText(record?.firstName);
        const lastName = normalizeText(record?.lastName);
        const fromParts = [firstName, lastName].filter(Boolean).join(' ').trim();
        if (fromParts) return fromParts;

        return normalizeText(record?.fullName || record?.tenantName || record?.name || record?.email) || normalizeText(fallback);
    }

    function normalizeStoredLineItems(lineItems = []) {
        if (!Array.isArray(lineItems)) return [];

        return lineItems
            .map((lineItem, index) => {
                const label = normalizeText(lineItem?.label || lineItem?.key || `Item ${index + 1}`);
                const amount = Math.max(0, toNumber(lineItem?.amount, 0));
                if (!label || amount <= 0) return null;
                return {
                    key: normalizeText(lineItem?.key || label).toLowerCase().replace(/[^a-z0-9]+/g, '-') || `item-${index + 1}`,
                    label,
                    amount,
                };
            })
            .filter(Boolean);
    }

    function getBillingPeriod(payment) {
        if (typeof paymentPrinting?.getBillingPeriod === 'function') {
            return paymentPrinting.getBillingPeriod(payment);
        }

        const billingYear = toNumber(payment?.billingYear, 0);
        const billingMonth = toNumber(payment?.billingMonth, 0);
        if (billingYear > 0 && billingMonth >= 1 && billingMonth <= 12) {
            return { year: billingYear, month: billingMonth };
        }

        const ymd = toYmd(payment?.dueDate || payment?.paidOn);
        const match = ymd.match(/^(\d{4})-(\d{2})-/);
        return {
            year: match ? Number(match[1]) : 0,
            month: match ? Number(match[2]) : 0,
        };
    }

    function getPaymentDescription(payment) {
        if (typeof paymentPrinting?.getPaymentDescription === 'function') {
            return paymentPrinting.getPaymentDescription(payment);
        }

        return normalizeText(payment?.type) || 'Payment';
    }

    function buildTenantPageIdentity(user, tenantDoc = {}) {
        const session = sharedState?.getActiveSession?.() || {};
        const cachedProfile = sharedState?.getTenantProfile?.(String(user?.uid || '').trim()) || {};
        const merged = {
            uid: String(user?.uid || tenantDoc?.uid || session?.uid || '').trim(),
            email: normalizeText(tenantDoc?.email || user?.email || session?.email || cachedProfile?.email),
            firstName: normalizeText(tenantDoc?.firstName || cachedProfile?.firstName || session?.firstName),
            lastName: normalizeText(tenantDoc?.lastName || cachedProfile?.lastName || session?.lastName),
            fullName: normalizeText(tenantDoc?.fullName || cachedProfile?.fullName),
            checkinYmd: toYmd(tenantDoc?.moveInDate || tenantDoc?.checkin),
            roomReceiptTransition: tenantDoc?.roomReceiptTransition || cachedProfile?.roomReceiptTransition || null,
        };

        return {
            ...merged,
            displayName: getTenantDisplayName(merged, 'Tenant') || 'Tenant',
        };
    }

    function getReceiptTenantName(payment) {
        return getTenantDisplayName(pageState.tenantData, normalizeText(payment?.tenantName) || 'Tenant') || 'Tenant';
    }

    function resolveTenantReceiptPresentation(payment) {
        if (typeof roomReceiptHelper?.resolvePaymentRoomReceipt !== 'function') {
            return {
                room: normalizeText(payment?.room),
                roomReassignmentNote: normalizeText(payment?.roomReassignmentNote),
            };
        }

        return roomReceiptHelper.resolvePaymentRoomReceipt({
            payment,
            payments: pageState.payments,
            transition: pageState.tenantData?.roomReceiptTransition || null,
            moveContexts: [],
        });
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

    function normalizePaymentDoc(raw, docId = '') {
        const amount = Math.max(0, toNumber(raw?.amount, 0));
        const payment = {
            id: normalizeText(raw?.id || docId),
            tenantUid: normalizeText(raw?.tenantUid),
            tenantName: normalizeText(raw?.tenantName || raw?.tenant),
            room: normalizeText(raw?.room),
            roomReassignmentFrom: normalizeText(raw?.roomReassignmentFrom),
            roomReassignmentNote: normalizeText(raw?.roomReassignmentNote),
            type: normalizeText(raw?.type) || 'Monthly Rent',
            amount,
            dueDate: toYmd(raw?.dueDate),
            paidOn: toYmd(raw?.paidOn),
            status: normalizeText(raw?.status) || 'Pending',
            method: normalizeText(raw?.method) || 'Cash',
            referenceNumber: normalizeText(raw?.referenceNumber),
            notes: normalizeText(raw?.notes),
            billingYear: toNumber(raw?.billingYear, 0),
            billingMonth: toNumber(raw?.billingMonth, 0),
            lineItems: normalizeStoredLineItems(raw?.lineItems),
            otherLabel: normalizeText(raw?.otherLabel),
            receivedByUid: normalizeText(raw?.receivedByUid),
            receivedByName: normalizeText(raw?.receivedByName),
        };

        const derivedBillingPeriod = getBillingPeriod(payment);
        payment.billingYear = derivedBillingPeriod.year;
        payment.billingMonth = derivedBillingPeriod.month;
        return payment;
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

    function getPaymentSortBucket(status) {
        const normalized = normalizeText(status).toLowerCase();
        if (normalized === 'overdue') return 0;
        if (normalized === 'pending') return 1;
        if (normalized === 'paid') return 2;
        return 3;
    }

    function comparePaymentRows(a, b) {
        const bucketDiff = getPaymentSortBucket(a?.status) - getPaymentSortBucket(b?.status);
        if (bucketDiff !== 0) return bucketDiff;

        const sharedBucket = getPaymentSortBucket(a?.status);
        const aDueDate = String(a?.dueDate || '').trim();
        const bDueDate = String(b?.dueDate || '').trim();

        if (sharedBucket === 0 || sharedBucket === 1) {
            const byDueAsc = String(aDueDate || '9999-12-31').localeCompare(String(bDueDate || '9999-12-31'));
            if (byDueAsc !== 0) return byDueAsc;
        } else if (sharedBucket === 2) {
            const byDueDesc = String(bDueDate || '').localeCompare(String(aDueDate || ''));
            if (byDueDesc !== 0) return byDueDesc;
        }

        const byPaidOnDesc = String(b?.paidOn || '').localeCompare(String(a?.paidOn || ''));
        if (byPaidOnDesc !== 0) return byPaidOnDesc;

        const idSort = String(b?.id || '').localeCompare(String(a?.id || ''));
        if (idSort !== 0) return idSort;

        return String(a?.type || '').localeCompare(String(b?.type || ''));
    }

    function summarizePayments(payments) {
        const unpaid = payments.filter((payment) => payment.status !== 'Paid');
        const dueBalance = unpaid.reduce((sum, payment) => sum + payment.amount, 0);

        const paid = payments.filter((payment) => payment.status === 'Paid');
        const lastPaid = [...paid]
            .sort((left, right) => String(right.paidOn || '').localeCompare(String(left.paidOn || '')))[0];

        const nextDuePayment = [...unpaid]
            .filter((payment) => payment.dueDate)
            .sort((left, right) => String(left.dueDate).localeCompare(String(right.dueDate)))[0];
        const nextDue = nextDuePayment?.dueDate || '';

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
        if (nextDueEl) nextDueEl.textContent = summary.nextDue ? formatDate(summary.nextDue) : 'No due date set';
        if (badgeEl) {
            badgeEl.textContent = summary.lastPaidOn
                ? `Last Payment: ${formatDate(summary.lastPaidOn)}`
                : 'Last Payment: N/A';
        }
    }

    function getPaymentTableDescription(payment) {
        const description = getPaymentDescription(payment);
        const method = normalizeText(payment?.method);
        return method ? `${description} • ${method}` : description;
    }

    function renderHistoryRows() {
        const tbody = document.getElementById('paymentsHistoryTableBody');
        if (!tbody) return;

        tbody.innerHTML = '';

        if (!pageState.payments.length) {
            tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:16px;">No payment records yet.</td></tr>';
            return;
        }

        const sorted = [...pageState.payments].sort(comparePaymentRows);

        sorted.forEach((payment) => {
            const row = document.createElement('tr');
            const isPaid = payment.status === 'Paid';
            const dateDisplay = isPaid ? formatDate(payment.paidOn) : formatDate(payment.dueDate);
            const dateLabel = isPaid ? dateDisplay : `Due: ${dateDisplay}`;
            const description = getPaymentTableDescription(payment);

            row.dataset.search = [
                payment.id,
                payment.paidOn,
                payment.dueDate,
                payment.method,
                payment.type,
                payment.status,
                payment.room,
                payment.roomReassignmentNote,
                payment.notes,
                description,
            ].join(' ').toLowerCase();

            row.innerHTML = `
                <td>${escapeHtml(dateLabel)}</td>
                <td>${escapeHtml(description)}</td>
                <td>${formatCurrency(payment.amount)}</td>
                <td><span class="payment-status ${statusClass(payment.status)}">${escapeHtml(payment.status)}</span></td>
                <td>${isPaid
                    ? `<button class="action-print-btn" type="button" onclick="window.printTenantPaymentReceipt('${payment.id}')">Print Receipt</button>`
                    : '<span style="color:#94a3b8; font-size:12px;">Available after payment is marked paid</span>'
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

    function getTenantHistoryDefaultSelection() {
        const currentYear = Number(getCurrentYmd().slice(0, 4));
        const currentMonth = String(Number(getCurrentYmd().slice(5, 7)));
        const availableYears = typeof paymentPrinting?.collectAvailableBillingYears === 'function'
            ? paymentPrinting.collectAvailableBillingYears(pageState.payments, currentYear)
            : [currentYear];

        return {
            year: String(availableYears[0] || currentYear),
            month: currentMonth,
        };
    }

    function getTenantHistoryPayments(selection = {}) {
        if (typeof paymentPrinting?.filterPaymentsByBillingPeriod === 'function') {
            return paymentPrinting.filterPaymentsByBillingPeriod(pageState.payments, selection);
        }

        return [...pageState.payments];
    }

    function buildTenantHistoryPreview(selection = {}) {
        const payments = getTenantHistoryPayments(selection).sort(comparePaymentRows);
        return {
            payments,
            periodLabel: paymentPrinting?.formatHistoryPeriodLabel
                ? paymentPrinting.formatHistoryPeriodLabel(selection.year, selection.month)
                : 'Selected Period',
        };
    }

    function showTenantPaymentHistoryModal() {
        if (!paymentPrinting) {
            notify('Payment printing helper is not available.', 'error');
            return;
        }
        if (typeof window.Modal !== 'function') {
            printTenantPaymentHistory();
            return;
        }

        const defaultSelection = getTenantHistoryDefaultSelection();
        const currentYear = Number(getCurrentYmd().slice(0, 4));
        const availableYears = typeof paymentPrinting.collectAvailableBillingYears === 'function'
            ? paymentPrinting.collectAvailableBillingYears(pageState.payments, currentYear)
            : [currentYear];

        const modal = new Modal({
            title: 'Print Payment History',
            width: 'xlarge',
            confirmText: 'Print Payment History',
            cancelText: 'Cancel',
            content: `
                <div class="history-print-modal">
                    <div class="history-print-modal-grid">
                        <div class="history-print-form-panel">
                            <div class="history-print-panel-title">Filter Printed History</div>
                            <div class="history-print-panel-copy">Choose the billing period to include in the printed payment history, then review the preview before printing.</div>
                            <div class="history-print-field-stack">
                                <div class="history-print-field">
                                    <label for="tenantHistoryModalYear">Billing Year</label>
                                    <select id="tenantHistoryModalYear" class="history-filter-select"></select>
                                </div>
                                <div class="history-print-field">
                                    <label for="tenantHistoryModalMonth">Billing Month</label>
                                    <select id="tenantHistoryModalMonth" class="history-filter-select"></select>
                                </div>
                            </div>
                            <div class="history-print-helper-text">The preview updates automatically and the printed document will include all matching records for the selected billing period.</div>
                        </div>
                        <div class="history-preview-panel">
                            <div id="tenantHistoryPreviewBox"></div>
                        </div>
                    </div>
                </div>
            `,
            onConfirm: async () => {
                const selection = {
                    year: normalizeText(document.getElementById('tenantHistoryModalYear')?.value) || defaultSelection.year,
                    month: normalizeText(document.getElementById('tenantHistoryModalMonth')?.value) || 'all',
                };
                const preview = buildTenantHistoryPreview(selection);
                if (!preview.payments.length) {
                    notify('No payment history found for the selected billing period.', 'warning');
                    return;
                }

                modal.close();
                await printTenantPaymentHistory(selection);
            },
        });

        modal.open();

        const yearSelect = document.getElementById('tenantHistoryModalYear');
        const monthSelect = document.getElementById('tenantHistoryModalMonth');
        const previewBox = document.getElementById('tenantHistoryPreviewBox');
        if (!yearSelect || !monthSelect || !previewBox) return;

        yearSelect.innerHTML = availableYears
            .map((year) => `<option value="${escapeHtml(String(year))}">${escapeHtml(String(year))}</option>`)
            .join('');
        yearSelect.value = defaultSelection.year;

        monthSelect.innerHTML = `
            <option value="all">All Months</option>
            ${(paymentPrinting.MONTHS || []).map((month) =>
                `<option value="${escapeHtml(month.value)}">${escapeHtml(month.label)}</option>`
            ).join('')}
        `;
        monthSelect.value = defaultSelection.month;

        const renderPreview = () => {
            const selection = {
                year: normalizeText(yearSelect.value) || defaultSelection.year,
                month: normalizeText(monthSelect.value) || 'all',
            };
            const preview = buildTenantHistoryPreview(selection);
            previewBox.innerHTML = paymentPrinting.buildPaymentHistoryPreviewHtml({
                payments: preview.payments,
                periodLabel: preview.periodLabel,
                scopeLabel: 'Tenant Account',
                selectedTenantName: getTenantDisplayName(pageState.tenantData, 'Tenant'),
                showTenantColumn: false,
                maxRows: 6,
            });
        };

        yearSelect.addEventListener('change', renderPreview);
        monthSelect.addEventListener('change', renderPreview);
        renderPreview();
    }

    async function printTenantPaymentHistory(selection = getTenantHistoryDefaultSelection()) {
        if (!paymentPrinting) {
            notify('Payment printing helper is not available.', 'error');
            return;
        }

        const paymentsToPrint = getTenantHistoryPayments(selection).sort(comparePaymentRows);
        if (!paymentsToPrint.length) {
            notify('No payment history found for the selected billing period.', 'warning');
            return;
        }

        const propertyInfo = await getPropertyInfoForReceipt();
        const html = paymentPrinting.buildPaymentHistoryHtml({
            payments: paymentsToPrint,
            propertyInfo,
            documentTitle: 'Payment History',
            periodLabel: paymentPrinting.formatHistoryPeriodLabel(selection.year, selection.month),
            scopeLabel: 'Tenant Account',
            selectedTenantName: getTenantDisplayName(pageState.tenantData, 'Tenant'),
            showTenantColumn: false,
        });

        paymentPrinting.printHtmlDocument({
            title: 'Payment History',
            html,
            width: 960,
            height: 900,
        });
    }

    window.printTenantPaymentReceipt = async function (paymentId) {
        if (!paymentPrinting) {
            notify('Payment printing helper is not available.', 'error');
            return;
        }

        const payment = pageState.payments.find((entry) => entry.id === paymentId);
        if (!payment) {
            notify('Receipt data not found.', 'error');
            return;
        }
        if (payment.status !== 'Paid') {
            notify('Receipt printing is only available for paid transactions.', 'warning');
            return;
        }

        const propertyInfo = await getPropertyInfoForReceipt();
        const resolvedReceipt = resolveTenantReceiptPresentation(payment);
        const html = paymentPrinting.buildPaymentReceiptHtml({
            payment,
            propertyInfo,
            tenantName: getReceiptTenantName(payment),
            room: normalizeText(resolvedReceipt?.room || payment.room) || 'N/A',
            roomReassignmentNote: normalizeText(resolvedReceipt?.roomReassignmentNote || payment.roomReassignmentNote),
            receivedByName: normalizeText(payment?.receivedByName),
            documentTitle: 'Payment Receipt',
        });

        paymentPrinting.printHtmlDocument({
            title: `Payment Receipt - ${getReceiptTenantName(payment)}`,
            html,
            width: 920,
            height: 900,
        });
    };

    function renderPageState() {
        pageState.payments.forEach((payment) => {
            if (payment.status !== 'Paid') {
                payment.status = deriveStatus(payment);
            }
        });

        const summary = summarizePayments(pageState.payments);
        renderSummary(summary);
        renderHistoryRows();
    }

    function clearPageSubscriptions() {
        if (typeof authUnsub === 'function') authUnsub();
        authUnsub = null;
    }

    async function fetchTenantProfileSnapshot(user) {
        const uid = normalizeText(user?.uid);
        const email = normalizeText(user?.email);
        const cachedProfile = sharedState?.getTenantProfile?.(uid) || null;
        const session = sharedState?.getActiveSession?.() || {};
        const fallback = {
            uid,
            email,
            ...(cachedProfile || {}),
            firstName: normalizeText(cachedProfile?.firstName || session?.firstName),
            lastName: normalizeText(cachedProfile?.lastName || session?.lastName),
        };

        if (!uid || !window.db?.collection) {
            return fallback;
        }

        return fetchWithTTL({
            cacheKey: getSnapshotCacheKey(TENANT_PROFILE_CACHE_PREFIX, uid),
            fallback,
            label: 'tenant profile',
            fetcher: async () => {
                const doc = await window.db.collection('tenants').doc(uid).get();
                if (!doc.exists) {
                    return fallback;
                }

                const profile = {
                    uid,
                    email,
                    ...serializeFirestoreValue(doc.data() || {}),
                };

                sharedState?.upsertTenantProfile?.(uid, profile);
                return profile;
            },
        });
    }

    async function loadPaymentsSnapshot(user) {
        if (!window.db?.collection) {
            pageState.payments = [];
            renderPageState();
            return;
        }

        const rows = await fetchWithTTL({
            cacheKey: getSnapshotCacheKey(TENANT_PAYMENTS_CACHE_PREFIX, user.uid),
            fallback: [],
            label: 'tenant managed payments',
            fetcher: async () => {
                const snapshot = await window.db.collection('managed_payments')
                    .where('tenantUid', '==', user.uid)
                    .orderBy('dueDate', 'desc')
                    .limit(20)
                    .get();
                return snapshot.docs.map((doc) => ({
                    id: doc.id,
                    ...serializeFirestoreValue(doc.data() || {}),
                }));
            },
        });

        pageState.payments = (Array.isArray(rows) ? rows : []).map((row) => normalizePaymentDoc(row, row.id));
        renderPageState();
    }

    async function initPage() {
        if (!window.auth || !window.db) {
            notify('Firebase is not initialized.', 'error');
            return;
        }

        authUnsub = window.auth.onAuthStateChanged(async (user) => {
            if (!user) {
                pageState.payments = [];
                window.location.href = '../auth/sign-in.html';
                return;
            }

            pageState.tenantData = buildTenantPageIdentity(user);

            try {
                const profile = await fetchTenantProfileSnapshot(user);
                pageState.tenantData = buildTenantPageIdentity(user, profile || {});
                await loadPaymentsSnapshot(user);
            } catch (error) {
                console.error('Failed to load tenant profile for my-payments page:', error);
                await loadPaymentsSnapshot(user);
                notify('Loaded payment history with cached tenant profile details.', 'info');
            }
        });
    }
})();
