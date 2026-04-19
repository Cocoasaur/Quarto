(function () {
    const auditState = window.QuartoState || null;
    const PAGE_SIZE = Number(auditState?.AUDIT_LOGS_PAGE_SIZE || 20);
    const pageState = {
        rows: [],
        lastVisible: null,
        hasMore: false,
        history: [],
        loading: false,
        pageNumber: 1,
        dateFrom: '',
        dateTo: '',
    };

    function getCurrentPageStartAfterDoc() {
        if (pageState.history.length === 0) return null;
        return pageState.history[pageState.history.length - 1]?.lastVisible || null;
    }

    function normalizeText(value) {
        return String(value || '').trim();
    }

    function isPlainObject(value) {
        return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
    }

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function formatAction(value) {
        if (typeof auditState?.formatAuditActionLabel === 'function') {
            return auditState.formatAuditActionLabel(value);
        }

        return normalizeText(value)
            .replace(/_/g, ' ')
            .replace(/\b\w/g, (char) => char.toUpperCase()) || 'Activity Logged';
    }

    function formatTimestamp(value) {
        if (!value) return 'Unknown time';

        let dateObj = null;
        if (typeof value === 'object' && typeof value.toDate === 'function') {
            dateObj = value.toDate();
        } else {
            const parsed = new Date(value);
            if (!Number.isNaN(parsed.getTime())) {
                dateObj = parsed;
            }
        }

        if (!dateObj || Number.isNaN(dateObj.getTime())) return 'Unknown time';

        return dateObj.toLocaleString('en-PH', {
            year: 'numeric',
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
        });
    }

    function getRoleLabel(role) {
        const normalized = normalizeText(role).toLowerCase();
        if (normalized === 'tenant') return 'Tenant';
        if (normalized === 'admin') return 'Admin';
        return normalized ? normalized.charAt(0).toUpperCase() + normalized.slice(1) : 'System';
    }

    function getRoleBadgeClass(role) {
        const normalized = normalizeText(role).toLowerCase();
        if (normalized === 'tenant') return 'audit-actor-role--tenant';
        return 'audit-actor-role--admin';
    }

    function buildRoleBadgeHtml(role) {
        return `<span class="audit-actor-role ${getRoleBadgeClass(role)}">${escapeHtml(getRoleLabel(role))}</span>`;
    }

    function getTargetLabel(row) {
        const label = normalizeText(row?.targetLabel);
        if (label) return label;

        const type = normalizeText(row?.targetType).replace(/_/g, ' ');
        if (!type) return '';
        return type.replace(/\b\w/g, (char) => char.toUpperCase());
    }

    const fieldNameMap = Object.freeze({
        room: 'Room',
        roomNumber: 'Room Number',
        roomType: 'Room Type',
        floor: 'Floor',
        availability: 'Status',
        status: 'Status',
        approvalState: 'Approval Status',
        paymentStatus: 'Payment Status',
        dueAmount: 'Due Amount',
        amount: 'Amount',
        totalAmount: 'Total Amount',
        allocatedAmount: 'Allocated Amount',
        unappliedAmount: 'Unapplied Amount',
        amountDue: 'Amount Due',
        amountPaid: 'Amount Paid',
        balance: 'Balance',
        proposedDate: 'Proposed Date',
        originalDueDate: 'Original Due Date',
        dueDate: 'Due Date',
        paidOn: 'Paid On',
        billingPeriod: 'Billing Period',
        reasonCategory: 'Reason Category',
        contactNumber: 'Contact Number',
        subject: 'Subject',
        category: 'Category',
        priority: 'Priority',
        detailedDescription: 'Detailed Description',
        detailedExplaination: 'Detailed Explanation',
        detailedExplanation: 'Detailed Explanation',
        termsCondition: 'Agreed To Terms',
        tenantName: 'Tenant Name',
        tenantEmail: 'Tenant Email',
        firstName: 'First Name',
        lastName: 'Last Name',
        phone: 'Phone',
        gender: 'Gender',
        method: 'Payment Method',
        type: 'Type',
        scheduleDate: 'Schedule Date',
        message: 'Message',
        notes: 'Notes',
        leaseEnd: 'Lease End',
        checkin: 'Check-In Date',
        checkIn: 'Check-In Date',
        duration: 'Lease Duration',
        rent: 'Monthly Rent',
        referenceNumber: 'Reference Number',
        reason: 'Reason',
        voidReason: 'Void Reason',
        downpaymentState: 'Downpayment State',
    });

    const normalizedFieldNameMap = Object.freeze(
        Object.fromEntries(
            Object.entries(fieldNameMap).map(([key, value]) => [String(key).toLowerCase(), value])
        )
    );

    const SNAPSHOT_HIDDEN_KEYS = new Set([
        'id',
        '_docid',
        'uid',
        'targetid',
        'tenantuid',
        'tenantid',
        'createdat',
        'updatedat',
        'createdby',
        'updatedby',
        'reviewedat',
        'reviewedby',
        'rejectedby',
        'voidedat',
        'voidedby',
    ]);

    const CURRENCY_KEYS = new Set([
        'amount',
        'dueamount',
        'totalamount',
        'allocatedamount',
        'unappliedamount',
        'amountdue',
        'amountpaid',
        'balance',
        'rent',
    ]);

    function toTitleCaseWords(value) {
        return normalizeText(value)
            .replace(/[._]+/g, ' ')
            .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
            .replace(/\b\w/g, (char) => char.toUpperCase());
    }

    function formatCurrency(value) {
        const amount = Number(value || 0);
        return amount.toLocaleString('en-PH', {
            style: 'currency',
            currency: 'PHP',
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
        });
    }

    function isDateLikeKey(path) {
        const lastSegment = normalizeText(path).split('.').pop().toLowerCase();
        return lastSegment.endsWith('date') || lastSegment.endsWith('at') || lastSegment === 'paidon' || lastSegment === 'checkin';
    }

    function isIsoLikeValue(value) {
        const text = normalizeText(value);
        return /^\d{4}-\d{2}-\d{2}(t.*)?$/i.test(text);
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

    function toYmd(dateObj) {
        if (!dateObj || Number.isNaN(dateObj.getTime())) return '';
        return dateObj.toISOString().split('T')[0];
    }

    function getDefaultDateRange() {
        const now = new Date();
        const to = new Date(now);
        to.setHours(23, 59, 59, 999);
        const from = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000);
        from.setHours(0, 0, 0, 0);
        return { from: toYmd(from), to: toYmd(to) };
    }

    function clampRangeTo30Days(dateFrom, dateTo) {
        const from = dateFrom ? new Date(`${dateFrom}T00:00:00`) : null;
        const to = dateTo ? new Date(`${dateTo}T00:00:00`) : null;
        if (!from || Number.isNaN(from.getTime()) || !to || Number.isNaN(to.getTime())) {
            return getDefaultDateRange();
        }

        if (from > to) {
            return { from: toYmd(from), to: toYmd(from) };
        }

        const maxMs = 29 * 24 * 60 * 60 * 1000;
        const spanMs = (to.getTime() - from.getTime());
        if (spanMs > maxMs) {
            const clampedTo = new Date(from.getTime() + maxMs);
            return { from: toYmd(from), to: toYmd(clampedTo) };
        }

        return { from: toYmd(from), to: toYmd(to) };
    }

    function formatFieldValue(path, value) {
        const lastSegment = normalizeText(path).split('.').pop().toLowerCase();

        if (value === null || value === undefined) {
            return lastSegment === 'room' ? 'Unassigned' : 'Not set';
        }

        if (Array.isArray(value)) {
            if (value.length === 0) return 'None';
            if (value.every((item) => !isPlainObject(item))) {
                return value.map((item) => formatFieldValue(path, item)).join(', ');
            }
            return `${value.length} item(s)`;
        }

        if (typeof value === 'boolean') {
            return value ? 'Yes' : 'No';
        }

        if (isPlainObject(value)) {
            const keys = Object.keys(value);
            return keys.length ? `${keys.length} field(s)` : 'Not set';
        }

        if (CURRENCY_KEYS.has(lastSegment)) {
            const parsed = Number(value);
            if (Number.isFinite(parsed)) return formatCurrency(parsed);
        }

        const text = normalizeText(value);
        if (!text) {
            return lastSegment === 'room' ? 'Unassigned' : 'Not set';
        }

        if (lastSegment === 'room' || lastSegment === 'roomnumber') {
            return /^room\s+/i.test(text) ? text : `Room ${text}`;
        }

        if (isDateLikeKey(path) || isIsoLikeValue(text)) {
            const formatted = formatTimestamp(text);
            if (formatted !== 'Unknown time') return formatted;
        }

        if (lastSegment.includes('status')
            || lastSegment === 'availability'
            || lastSegment === 'priority'
            || lastSegment === 'category'
            || lastSegment === 'reasoncategory'
            || lastSegment === 'type'
            || lastSegment === 'method'
            || lastSegment === 'gender') {
            return toTitleCaseWords(text);
        }

        return text;
    }

    function flattenSnapshot(snapshot, prefix = '') {
        if (!isPlainObject(snapshot)) return [];

        return Object.keys(snapshot).flatMap((key) => {
            const nextKey = prefix ? `${prefix}.${key}` : key;
            const value = snapshot[key];

            if (isPlainObject(value)) {
                const nested = flattenSnapshot(value, nextKey);
                return nested.length ? nested : [{ key: nextKey, value }];
            }

            return [{ key: nextKey, value }];
        });
    }

    function shouldHideSnapshotKey(path) {
        const lastSegment = normalizeText(path).split('.').pop().toLowerCase();
        return SNAPSHOT_HIDDEN_KEYS.has(lastSegment);
    }

    function buildSnapshotEntries(snapshot) {
        return flattenSnapshot(snapshot)
            .filter(({ key }) => !shouldHideSnapshotKey(key))
            .map(({ key, value }) => ({
                key,
                label: formatFieldName(key),
                rawValue: value,
                valueText: formatFieldValue(key, value),
            }))
            .filter((entry) => entry.valueText);
    }

    function serializeComparableValue(value) {
        if (Array.isArray(value)) return JSON.stringify(value);
        if (isPlainObject(value)) return JSON.stringify(value);
        return String(value ?? '');
    }

    function buildSnapshotSections(row) {
        const beforeEntries = buildSnapshotEntries(row?.before);
        const afterEntries = buildSnapshotEntries(row?.after);
        const hasComparison = beforeEntries.length > 0 && afterEntries.length > 0;

        if (hasComparison) {
            const beforeMap = new Map(beforeEntries.map((entry) => [entry.key, entry]));
            const afterMap = new Map(afterEntries.map((entry) => [entry.key, entry]));
            const changedKeys = new Set();

            beforeMap.forEach((entry, key) => {
                if (serializeComparableValue(entry.rawValue) !== serializeComparableValue(afterMap.get(key)?.rawValue)) {
                    changedKeys.add(key);
                }
            });

            afterMap.forEach((entry, key) => {
                if (serializeComparableValue(entry.rawValue) !== serializeComparableValue(beforeMap.get(key)?.rawValue)) {
                    changedKeys.add(key);
                }
            });

            const filteredBefore = beforeEntries.filter((entry) => changedKeys.has(entry.key));
            const filteredAfter = afterEntries.filter((entry) => changedKeys.has(entry.key));

            return {
                hasComparison,
                beforeEntries: filteredBefore.length ? filteredBefore : beforeEntries,
                afterEntries: filteredAfter.length ? filteredAfter : afterEntries,
            };
        }

        return {
            hasComparison,
            beforeEntries,
            afterEntries,
        };
    }

    function getSnapshotActionLabel(row, entry, section, hasComparison) {
        const action = normalizeText(row?.action).toLowerCase();
        const key = normalizeText(entry?.key).split('.').pop().toLowerCase();
        const baseLabel = normalizeText(entry?.label) || 'Value';

        if (key === 'room' || key === 'roomnumber') {
            if (action === 'tenant_room_moved') {
                return section === 'before' ? 'Previous room' : 'New room';
            }

            if (action === 'tenant_room_assigned') {
                return section === 'after' ? 'Assigned room' : 'Previous room';
            }

            if (action === 'tenant_room_unassigned') {
                return section === 'before' ? 'Assigned room' : 'Current room';
            }
        }

        if (hasComparison) return baseLabel;
        if (action === 'tenant_application_approved' && key === 'approvalstate') return 'Approval status';
        if (action === 'tenant_application_rejected' && key === 'approvalstate') return 'Approval status';
        return baseLabel;
    }

    function buildSnapshotSentence(row, entry, section, hasComparison) {
        const label = getSnapshotActionLabel(row, entry, section, hasComparison);
        const valueText = normalizeText(entry?.valueText) || 'Not set';

        if (!hasComparison) {
            return `${label}: ${valueText}`;
        }

        if (section === 'before') {
            return `${label} was ${valueText}`;
        }

        return `${label} is now ${valueText}`;
    }

    function buildSnapshotHtml(entries, emptyText, row, section, hasComparison = false) {
        if (!Array.isArray(entries) || entries.length === 0) {
            return `<p class="audit-empty-snapshot">${escapeHtml(emptyText)}</p>`;
        }

        return `
            <ul class="audit-snapshot-list">
                ${entries.map((entry) => `
                    <li class="audit-snapshot-item">
                        <span class="audit-snapshot-text">${escapeHtml(buildSnapshotSentence(row, entry, section, hasComparison))}</span>
                    </li>
                `).join('')}
            </ul>
        `;
    }

    function buildSearchText(row) {
        return [
            row?.action,
            formatAction(row?.action),
            row?.actorName,
            row?.actorRole,
            row?.details,
            row?.summaryText,
            row?.targetLabel,
            row?.targetType,
            row?.targetId,
        ].map((part) => normalizeText(part).toLowerCase()).join(' ');
    }

    function getFilteredRows() {
        const searchValue = normalizeText(document.getElementById('auditLogSearch')?.value).toLowerCase();
        if (!searchValue) return pageState.rows;
        return pageState.rows.filter((row) => buildSearchText(row).includes(searchValue));
    }

    function renderTable() {
        const body = document.getElementById('auditLogsTableBody');
        const tableContainer = document.querySelector('.audit-table-container');
        if (!body) return;

        const rows = getFilteredRows();
        if (rows.length === 0) {
            tableContainer?.classList.add('is-empty');
            body.innerHTML = `<tr><td colspan="6" class="audit-empty-cell">${pageState.rows.length === 0 ? 'No audit logs found yet.' : 'No matching logs on this page.'}</td></tr>`;
            return;
        }

        tableContainer?.classList.remove('is-empty');
        body.innerHTML = rows.map((row) => `
            <tr data-audit-log-id="${escapeHtml(row.id)}">
                <td class="audit-timestamp">${escapeHtml(formatTimestamp(row.createdAt))}</td>
                <td class="audit-action">${escapeHtml(formatAction(row.action))}</td>
                <td>
                    <div class="audit-actor">
                        <span class="audit-actor-name">${escapeHtml(normalizeText(row.actorName) || 'Unknown User')}</span>
                        ${buildRoleBadgeHtml(row.actorRole)}
                    </div>
                </td>
                <td class="audit-details">${escapeHtml(humanizeDetailsText(row.details || row.summaryText) || 'No details recorded.')}</td>
                <td class="audit-target ${getTargetLabel(row) ? '' : 'audit-target-muted'}">${escapeHtml(getTargetLabel(row) || 'No target')}</td>
                <td>
                    <button type="button" class="audit-view-btn" title="View audit log details" data-action="view-audit-log" data-audit-log-id="${escapeHtml(row.id)}" aria-label="View audit log details">View</button>
                </td>
            </tr>
        `).join('');
    }

    function renderPagination() {
        const prevBtn = document.getElementById('auditLogsPrevBtn');
        const nextBtn = document.getElementById('auditLogsNextBtn');
        const label = document.getElementById('auditLogsPaginationLabel');
        const refreshBtn = document.getElementById('auditLogsRefreshBtn');

        if (prevBtn) prevBtn.disabled = pageState.loading || pageState.history.length === 0;
        if (nextBtn) nextBtn.disabled = pageState.loading || !pageState.hasMore;
        if (refreshBtn) {
            refreshBtn.disabled = pageState.loading;
            refreshBtn.textContent = pageState.loading ? 'Refreshing...' : 'Refresh';
        }
        if (label) {
            label.textContent = pageState.loading
                ? 'Loading...'
                : `Page ${pageState.pageNumber} • ${pageState.rows.length} row${pageState.rows.length === 1 ? '' : 's'} loaded`;
        }
    }

    function openAuditLogModal(logId) {
        const row = pageState.rows.find((item) => String(item.id) === String(logId));
        if (!row || typeof window.Modal !== 'function') return;
        const snapshotSections = buildSnapshotSections(row);

        const modal = new window.Modal({
            title: 'Audit Log Details',
            width: 'large',
            cancelText: 'Close',
            showFooter: true,
            content: `
                <div class="audit-modal-grid">
                    <div class="audit-modal-field">
                        <span class="audit-modal-label">Timestamp</span>
                        <span class="audit-modal-value">${escapeHtml(formatTimestamp(row.createdAt))}</span>
                    </div>
                    <div class="audit-modal-field">
                        <span class="audit-modal-label">Action</span>
                        <span class="audit-modal-value">${escapeHtml(formatAction(row.action))}</span>
                    </div>
                    <div class="audit-modal-field">
                        <span class="audit-modal-label">Performed By</span>
                        <span class="audit-modal-value">${escapeHtml(normalizeText(row.actorName) || 'Unknown User')}</span>
                    </div>
                    <div class="audit-modal-field">
                        <span class="audit-modal-label">Actor Role</span>
                        <span class="audit-modal-value audit-modal-value-badge">${buildRoleBadgeHtml(row.actorRole)}</span>
                    </div>
                    <div class="audit-modal-field">
                        <span class="audit-modal-label">Target</span>
                        <span class="audit-modal-value">${escapeHtml(getTargetLabel(row) || 'No target')}</span>
                    </div>
                </div>
                <div class="audit-modal-section">
                    <div class="audit-modal-field">
                        <span class="audit-modal-label">Details</span>
                        <span class="audit-modal-value">${escapeHtml(humanizeDetailsText(row.details || row.summaryText) || 'No details recorded.')}</span>
                    </div>
                </div>
                <div class="audit-modal-section">
                    <span class="audit-modal-label">Before</span>
                    ${buildSnapshotHtml(snapshotSections.beforeEntries, 'No previous values recorded.', row, 'before', snapshotSections.hasComparison)}
                </div>
                <div class="audit-modal-section">
                    <span class="audit-modal-label">After</span>
                    ${buildSnapshotHtml(snapshotSections.afterEntries, 'No updated values recorded.', row, 'after', snapshotSections.hasComparison)}
                </div>
            `,
        });

        modal.open();
    }

    async function loadPage({ startAfterDoc = null, direction = 'initial' } = {}) {
        if (!auditState?.fetchAuditLogPage || pageState.loading) return;

        pageState.loading = true;
        renderPagination();

        try {
            const result = await auditState.fetchAuditLogPage({
                limit: PAGE_SIZE,
                startAfterDoc,
                dateFrom: pageState.dateFrom,
                dateTo: pageState.dateTo,
            });

            pageState.rows = Array.isArray(result?.rows) ? result.rows : [];
            pageState.lastVisible = result?.lastVisible || null;
            pageState.hasMore = Boolean(result?.hasMore);
            pageState.dateFrom = String(result?.dateFrom || pageState.dateFrom || '');
            pageState.dateTo = String(result?.dateTo || pageState.dateTo || '');

            if (direction === 'initial') {
                pageState.history = [];
                pageState.pageNumber = 1;
            } else if (direction === 'next') {
                pageState.pageNumber += 1;
            }

            renderTable();
            renderPagination();
        } catch (error) {
            console.error('Failed to load audit logs:', error);
            pageState.rows = [];
            pageState.lastVisible = null;
            pageState.hasMore = false;
            renderTable();
            renderPagination();
            if (typeof window.showNotification === 'function') {
                window.showNotification('Failed to load audit logs. Please try again.', 'error');
            }
        } finally {
            pageState.loading = false;
            renderPagination();
        }
    }

    document.addEventListener('DOMContentLoaded', () => {
        const searchInput = document.getElementById('auditLogSearch');
        const dateFromInput = document.getElementById('auditLogsDateFrom');
        const dateToInput = document.getElementById('auditLogsDateTo');
        const applyDateBtn = document.getElementById('auditLogsApplyDateBtn');
        const prevBtn = document.getElementById('auditLogsPrevBtn');
        const nextBtn = document.getElementById('auditLogsNextBtn');
        const refreshBtn = document.getElementById('auditLogsRefreshBtn');
        const tableBody = document.getElementById('auditLogsTableBody');

        searchInput?.addEventListener('input', renderTable);

        const defaults = getDefaultDateRange();
        pageState.dateFrom = defaults.from;
        pageState.dateTo = defaults.to;
        if (dateFromInput) dateFromInput.value = pageState.dateFrom;
        if (dateToInput) dateToInput.value = pageState.dateTo;

        const applyDate = async () => {
            const nextRange = clampRangeTo30Days(dateFromInput?.value, dateToInput?.value);
            pageState.dateFrom = nextRange.from;
            pageState.dateTo = nextRange.to;
            if (dateFromInput) dateFromInput.value = pageState.dateFrom;
            if (dateToInput) dateToInput.value = pageState.dateTo;

            await loadPage({ startAfterDoc: null, direction: 'initial' });
        };

        applyDateBtn?.addEventListener('click', applyDate);
        dateFromInput?.addEventListener('change', () => void applyDate());
        dateToInput?.addEventListener('change', () => void applyDate());

        prevBtn?.addEventListener('click', () => {
            const previousPage = pageState.history.pop();
            if (!previousPage) return;

            pageState.rows = previousPage.rows;
            pageState.lastVisible = previousPage.lastVisible;
            pageState.hasMore = previousPage.hasMore;
            pageState.pageNumber = Math.max(1, pageState.pageNumber - 1);
            renderTable();
            renderPagination();
        });

        nextBtn?.addEventListener('click', async () => {
            if (!pageState.hasMore || !pageState.lastVisible) return;

            pageState.history.push({
                rows: [...pageState.rows],
                lastVisible: pageState.lastVisible,
                hasMore: pageState.hasMore,
            });

            await loadPage({
                startAfterDoc: pageState.lastVisible,
                direction: 'next',
            });
        });

        refreshBtn?.addEventListener('click', async () => {
            await loadPage({
                startAfterDoc: getCurrentPageStartAfterDoc(),
                direction: 'refresh',
            });
        });

        tableBody?.addEventListener('click', (event) => {
            const viewBtn = event.target.closest('[data-action="view-audit-log"]');
            if (!viewBtn) return;
            openAuditLogModal(viewBtn.getAttribute('data-audit-log-id'));
        });

        loadPage();
    });
})();
