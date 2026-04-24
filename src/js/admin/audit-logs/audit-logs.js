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
    const EXPORT_PREVIEW_MAX_ROWS = 8;
    const EXPORT_FETCH_PAGE_SIZE = 100;
    const EXPORT_YEAR_SPAN = 10;
    const EXPORT_MONTH_OPTIONS = Object.freeze([
        { value: '01', label: 'January' },
        { value: '02', label: 'February' },
        { value: '03', label: 'March' },
        { value: '04', label: 'April' },
        { value: '05', label: 'May' },
        { value: '06', label: 'June' },
        { value: '07', label: 'July' },
        { value: '08', label: 'August' },
        { value: '09', label: 'September' },
        { value: '10', label: 'October' },
        { value: '11', label: 'November' },
        { value: '12', label: 'December' },
    ]);
    const auditExportCache = new Map();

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

    function formatDateOnly(value) {
        const raw = normalizeText(value);
        if (!raw) return 'Unknown date';

        const parsed = new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T12:00:00` : raw);
        if (Number.isNaN(parsed.getTime())) return 'Unknown date';

        return parsed.toLocaleDateString('en-PH', {
            year: 'numeric',
            month: 'short',
            day: 'numeric',
        });
    }

    function getDefaultExportSelection() {
        const now = new Date();
        return {
            year: String(now.getFullYear()),
            month: String(now.getMonth() + 1).padStart(2, '0'),
        };
    }

    function getExportYearOptions() {
        const currentYear = Number(getDefaultExportSelection().year);
        return Array.from({ length: EXPORT_YEAR_SPAN + 1 }, (_, index) => String(currentYear - index));
    }

    function formatExportPeriodLabel(year, month) {
        const parsedYear = Number(year);
        const parsedMonth = Number(month);
        if (!Number.isFinite(parsedYear) || !Number.isFinite(parsedMonth)) {
            return 'Selected Month';
        }

        const anchor = new Date(parsedYear, parsedMonth - 1, 1, 12, 0, 0, 0);
        if (Number.isNaN(anchor.getTime())) return 'Selected Month';

        return new Intl.DateTimeFormat('en-US', {
            month: 'long',
            year: 'numeric',
        }).format(anchor);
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

    function getAuditExportDisplayRow(row) {
        return {
            timestamp: formatTimestamp(row?.createdAt),
            action: formatAction(row?.action),
            actorName: normalizeText(row?.actorName) || 'Unknown User',
            roleLabel: getRoleLabel(row?.actorRole),
            roleClass: normalizeText(row?.actorRole).toLowerCase() === 'tenant'
                ? 'tenant'
                : normalizeText(row?.actorRole).toLowerCase() === 'admin'
                    ? 'admin'
                    : 'other',
            detailsText: humanizeDetailsText(row?.details || row?.summaryText) || 'No details recorded.',
            targetLabel: getTargetLabel(row) || 'No target',
        };
    }

    function summarizeAuditExportRows(rows) {
        return (Array.isArray(rows) ? rows : []).reduce((summary, row) => {
            summary.total += 1;

            const role = normalizeText(row?.actorRole).toLowerCase();
            if (role === 'tenant') {
                summary.tenantCount += 1;
            } else if (role === 'admin') {
                summary.adminCount += 1;
            } else {
                summary.otherCount += 1;
            }

            return summary;
        }, {
            total: 0,
            adminCount: 0,
            tenantCount: 0,
            otherCount: 0,
        });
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

    function getAuditExportSelection(monthSelect, yearSelect) {
        const year = normalizeText(yearSelect?.value) || getDefaultExportSelection().year;
        const month = normalizeText(monthSelect?.value) || getDefaultExportSelection().month;
        return {
            year,
            month,
            periodKey: `${year}-${month}`,
            periodLabel: formatExportPeriodLabel(year, month),
        };
    }

    function buildAuditExportPreviewPlaceholderHtml(message) {
        return `
            <div class="audit-export-placeholder">
                <div>${escapeHtml(message || 'Select a month and year, then click Load Preview to prepare the export.')}</div>
            </div>
        `;
    }

    function buildAuditExportPreviewRowsHtml(rows) {
        const previewRows = (Array.isArray(rows) ? rows : []).slice(0, EXPORT_PREVIEW_MAX_ROWS);

        if (!previewRows.length) {
            return '<tr><td colspan="6" class="audit-export-empty-cell">No audit logs found for the selected month.</td></tr>';
        }

        return previewRows.map((row) => {
            const display = getAuditExportDisplayRow(row);
            return `
                <tr>
                    <td>${escapeHtml(display.timestamp)}</td>
                    <td>${escapeHtml(display.action)}</td>
                    <td class="audit-export-name-cell">${escapeHtml(display.actorName)}</td>
                    <td class="audit-export-role-cell">${buildRoleBadgeHtml(row?.actorRole)}</td>
                    <td>${escapeHtml(display.detailsText)}</td>
                    <td>${escapeHtml(display.targetLabel)}</td>
                </tr>
            `;
        }).join('');
    }

    function buildAuditExportPreviewHtml(result, options = {}) {
        const rows = Array.isArray(result?.rows) ? result.rows : [];
        const summary = summarizeAuditExportRows(rows);

        return `
            <div class="audit-export-preview-shell">
                <div class="audit-export-preview-meta">
                    <div class="audit-export-preview-title">Audit Log Preview</div>
                    <div class="audit-export-preview-text">Period: ${escapeHtml(result?.periodLabel || 'Selected Month')}</div>
                    <div class="audit-export-preview-text">Range: ${escapeHtml(formatDateOnly(result?.dateFrom))} to ${escapeHtml(formatDateOnly(result?.dateTo))}</div>
                    ${options.fromCache ? '<div class="audit-export-preview-text">Using the cached preview loaded earlier in this session.</div>' : ''}
                </div>

                <div class="audit-export-stats">
                    <div class="audit-export-stat">
                        <span class="audit-export-stat-value">${escapeHtml(String(summary.total))}</span>
                        <span class="audit-export-stat-label">Total Logs</span>
                    </div>
                    <div class="audit-export-stat">
                        <span class="audit-export-stat-value">${escapeHtml(String(summary.adminCount))}</span>
                        <span class="audit-export-stat-label">Admin Actions</span>
                    </div>
                    <div class="audit-export-stat">
                        <span class="audit-export-stat-value">${escapeHtml(String(summary.tenantCount))}</span>
                        <span class="audit-export-stat-label">Tenant Actions</span>
                    </div>
                </div>

                <div class="audit-export-table-wrap">
                    <table class="audit-export-table">
                        <thead>
                            <tr>
                                <th>Timestamp</th>
                                <th>Action</th>
                                <th>Performed By</th>
                                <th>Role</th>
                                <th>Details</th>
                                <th>Target</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${buildAuditExportPreviewRowsHtml(rows)}
                        </tbody>
                    </table>
                </div>

                <div class="audit-export-preview-note">
                    ${rows.length > EXPORT_PREVIEW_MAX_ROWS
                        ? `Showing the first ${EXPORT_PREVIEW_MAX_ROWS} of ${rows.length} matching logs in the preview.`
                        : 'The preview reflects the audit logs that will be included in the printable export.'}
                </div>
            </div>
        `;
    }

    function setAuditExportConfirmDisabled(modal, disabled) {
        const confirmBtn = modal?.overlay ? modal.overlay.querySelector('.confirm-action') : null;
        if (!(confirmBtn instanceof HTMLButtonElement)) return;
        confirmBtn.disabled = Boolean(disabled);
        confirmBtn.setAttribute('aria-disabled', disabled ? 'true' : 'false');
    }

    function setAuditExportLoadState(controls = {}, isLoading = false) {
        if (controls.loadBtn instanceof HTMLButtonElement) {
            controls.loadBtn.disabled = Boolean(isLoading);
            controls.loadBtn.textContent = isLoading ? 'Loading Preview...' : 'Load Preview';
        }

        if (controls.monthSelect instanceof HTMLSelectElement) {
            controls.monthSelect.disabled = Boolean(isLoading);
        }

        if (controls.yearSelect instanceof HTMLSelectElement) {
            controls.yearSelect.disabled = Boolean(isLoading);
        }
    }

    function getAuditExportPropertyInfo() {
        try {
            const parsed = JSON.parse(localStorage.getItem('quarto_property_info') || '{}');
            return {
                propertyName: normalizeText(parsed?.propertyName),
                address: normalizeText(parsed?.address),
            };
        } catch (_) {
            return { propertyName: '', address: '' };
        }
    }

    function buildAuditExportWindowRowsHtml(rows) {
        if (!Array.isArray(rows) || rows.length === 0) {
            return '<tr><td colspan="6" class="ae-empty-cell">No audit logs found for the selected month.</td></tr>';
        }

        return rows.map((row) => {
            const display = getAuditExportDisplayRow(row);
            return `
                <tr>
                    <td>${escapeHtml(display.timestamp)}</td>
                    <td>${escapeHtml(display.action)}</td>
                    <td>${escapeHtml(display.actorName)}</td>
                    <td><span class="ae-badge ${escapeHtml(display.roleClass)}">${escapeHtml(display.roleLabel)}</span></td>
                    <td>${escapeHtml(display.detailsText)}</td>
                    <td>${escapeHtml(display.targetLabel)}</td>
                </tr>
            `;
        }).join('');
    }

    function buildAuditExportWindowHtml(result) {
        const rows = Array.isArray(result?.rows) ? result.rows : [];
        const summary = summarizeAuditExportRows(rows);
        const propertyInfo = getAuditExportPropertyInfo();
        const propertyName = propertyInfo.propertyName || 'Boarding House';
        const propertyAddress = propertyInfo.address;
        const generatedAt = formatTimestamp(new Date().toISOString());
        const periodLabel = result?.periodLabel || 'Selected Month';
        const rangeLabel = `${formatDateOnly(result?.dateFrom)} to ${formatDateOnly(result?.dateTo)}`;

        return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(`Audit Logs - ${periodLabel}`)}</title>
<style>
body{margin:0;font-family:'Segoe UI',system-ui,sans-serif;background:#e5e7eb;color:#0f172a}
.ae-preview-shell{min-height:100vh;background:#e5e7eb;padding:24px}
.ae-preview-toolbar{position:sticky;top:0;z-index:10;display:flex;justify-content:space-between;align-items:center;gap:12px;margin:0 auto 18px;max-width:1120px;padding:12px 16px;background:#ffffff;border:1px solid #dbe3ee;border-radius:12px;box-shadow:0 8px 24px rgba(15,23,42,.08)}
.ae-preview-toolbar-title{font-size:14px;font-weight:700;color:#0f172a}
.ae-preview-toolbar-meta{font-size:12px;color:#64748b;margin-top:2px}
.ae-preview-toolbar-actions{display:flex;gap:10px;flex-wrap:wrap}
.ae-toolbar-btn{background:#0f4c81;color:#fff;padding:10px 16px;border-radius:8px;border:none;cursor:pointer;font-size:13px;font-weight:600}
.ae-toolbar-btn.ae-toolbar-btn-secondary{background:#fff;color:#334155;border:1px solid #cbd5e1}
.ae-page{max-width:1120px;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:24px 28px;box-shadow:0 10px 28px rgba(15,23,42,.08)}
.ae-header{display:flex;justify-content:space-between;align-items:flex-start;gap:18px;flex-wrap:wrap;margin-bottom:18px;padding-bottom:14px;border-bottom:2px solid #1e3a8a}
.ae-brand{font-size:22px;font-weight:800;letter-spacing:-0.04em;color:#0f172a}
.ae-brand-sub{display:block;font-size:13px;font-weight:600;color:#0f4c81;margin-top:4px}
.ae-address{font-size:12px;color:#64748b;line-height:1.55;margin-top:8px;max-width:460px}
.ae-meta{font-size:12px;color:#64748b;line-height:1.65;text-align:right}
.ae-meta strong{display:block;font-size:16px;color:#0f172a;margin-bottom:4px}
.ae-note{font-size:12px;color:#475569;background:#eff6ff;border-left:4px solid #3b82f6;padding:10px 12px;border-radius:0 8px 8px 0;margin-bottom:18px}
.ae-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-bottom:18px}
.ae-stat{background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:14px 12px;text-align:center}
.ae-stat-value{display:block;font-size:20px;font-weight:800;color:#0f4c81}
.ae-stat-label{display:block;font-size:11px;color:#64748b;text-transform:uppercase;letter-spacing:.08em;margin-top:5px}
.ae-table-wrap{overflow:auto;border:1px solid #dbe3ee;border-radius:12px}
.ae-table{width:100%;min-width:980px;border-collapse:collapse}
.ae-table th{background:#1e3a8a;color:#fff;font-size:12px;font-weight:700;padding:10px 12px;text-align:left;text-transform:uppercase;letter-spacing:.05em;white-space:nowrap}
.ae-table td{padding:10px 12px;border-bottom:1px solid #eef2f7;font-size:13px;color:#334155;vertical-align:top;line-height:1.45;word-break:break-word}
.ae-table tbody tr:nth-child(even) td{background:#f8fafc}
.ae-table tbody tr:last-child td{border-bottom:none}
.ae-badge{display:inline-flex;align-items:center;justify-content:center;padding:4px 9px;border-radius:999px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.04em}
.ae-badge.admin{background:#e0f2fe;color:#075985}
.ae-badge.tenant{background:#dcfce7;color:#166534}
.ae-badge.other{background:#e5e7eb;color:#475569}
.ae-empty-cell{text-align:center!important;color:#64748b;padding:24px 12px}
.ae-footer{margin-top:18px;padding-top:12px;border-top:1px solid #e2e8f0;font-size:11px;color:#94a3b8;text-align:center}
@media (max-width: 900px){.ae-preview-shell{padding:16px}.ae-page{padding:20px}.ae-meta{text-align:left}}
@media print{body{background:#fff}.ae-preview-shell{padding:0;background:#fff}.ae-preview-toolbar{display:none!important}.ae-page{max-width:100%;border:none;border-radius:0;box-shadow:none;margin:0;padding:16mm 12mm}.ae-table-wrap{overflow:visible}}@page{size:auto;margin:0}
</style>
</head>
<body>
<div class="ae-preview-shell">
  <div class="ae-preview-toolbar">
    <div>
      <div class="ae-preview-toolbar-title">Audit Logs Export</div>
      <div class="ae-preview-toolbar-meta">Period: ${escapeHtml(periodLabel)}</div>
    </div>
    <div class="ae-preview-toolbar-actions">
      <button type="button" class="ae-toolbar-btn" onclick="window.print()">Print / Save as PDF</button>
      <button type="button" class="ae-toolbar-btn ae-toolbar-btn-secondary" onclick="window.close()">Close</button>
    </div>
  </div>

  <div class="ae-page">
    <div class="ae-header">
      <div>
        <div class="ae-brand">Quarto<span class="ae-brand-sub">${escapeHtml(propertyName)}</span></div>
        ${propertyAddress ? `<div class="ae-address">${escapeHtml(propertyAddress)}</div>` : ''}
      </div>
      <div class="ae-meta">
        <strong>Audit Logs Export</strong>
        <span>Generated: ${escapeHtml(generatedAt)}</span><br>
        <span>Period: ${escapeHtml(periodLabel)}</span><br>
        <span>Range: ${escapeHtml(rangeLabel)}</span>
      </div>
    </div>

    <div class="ae-note">This printable document includes all audit log entries recorded for the selected month.</div>

    <div class="ae-stats">
      <div class="ae-stat">
        <span class="ae-stat-value">${escapeHtml(String(summary.total))}</span>
        <span class="ae-stat-label">Total Logs</span>
      </div>
      <div class="ae-stat">
        <span class="ae-stat-value">${escapeHtml(String(summary.adminCount))}</span>
        <span class="ae-stat-label">Admin Actions</span>
      </div>
      <div class="ae-stat">
        <span class="ae-stat-value">${escapeHtml(String(summary.tenantCount))}</span>
        <span class="ae-stat-label">Tenant Actions</span>
      </div>
    </div>

    <div class="ae-table-wrap">
      <table class="ae-table">
        <thead>
          <tr>
            <th>Timestamp</th>
            <th>Action</th>
            <th>Performed By</th>
            <th>Role</th>
            <th>Details</th>
            <th>Target</th>
          </tr>
        </thead>
        <tbody>
          ${buildAuditExportWindowRowsHtml(rows)}
        </tbody>
      </table>
    </div>

    <div class="ae-footer">Auto-generated from the Quarto Boarding House Management System.</div>
  </div>
</div>
</body>
</html>`;
    }

    function openAuditExportPreviewWindow(result) {
        const previewWindow = window.open('', '_blank', 'width=1120,height=900');
        if (!previewWindow) return null;

        previewWindow.document.open();
        previewWindow.document.write(buildAuditExportWindowHtml(result));
        previewWindow.document.close();
        return previewWindow;
    }

    function openAuditLogExportModal() {
        if (typeof window.Modal !== 'function') return;

        const defaultSelection = getDefaultExportSelection();
        const yearOptions = getExportYearOptions();
        const modalState = {
            loadedResult: null,
            requestId: 0,
        };

        const modal = new window.Modal({
            title: 'Export Audit Logs',
            width: 'xlarge',
            confirmText: 'Print / Save as PDF',
            cancelText: 'Close',
            content: `
                <div class="audit-export-modal">
                    <div class="audit-export-modal-grid">
                        <div class="audit-export-panel">
                            <div class="audit-export-panel-title">Filter Export</div>
                            <div class="audit-export-panel-copy">Choose a month and year, then load a preview before exporting the full audit log list.</div>
                            <div class="audit-export-field-stack">
                                <div class="audit-export-field">
                                    <label for="auditLogsExportMonth">Month</label>
                                    <select id="auditLogsExportMonth" class="audit-export-select">
                                        ${EXPORT_MONTH_OPTIONS.map((month) => `
                                            <option value="${escapeHtml(month.value)}">${escapeHtml(month.label)}</option>
                                        `).join('')}
                                    </select>
                                </div>
                                <div class="audit-export-field">
                                    <label for="auditLogsExportYear">Year</label>
                                    <select id="auditLogsExportYear" class="audit-export-select">
                                        ${yearOptions.map((year) => `
                                            <option value="${escapeHtml(year)}">${escapeHtml(year)}</option>
                                        `).join('')}
                                    </select>
                                </div>
                                <button type="button" id="auditLogsLoadExportPreviewBtn" class="audit-refresh-btn audit-export-load-btn">Load Preview</button>
                            </div>
                            <div class="audit-export-helper-text">No Firestore reads happen until you click Load Preview. Exporting reuses the already loaded preview result for the selected month.</div>
                        </div>
                        <div class="audit-export-preview-panel">
                            <div id="auditLogsExportPreviewBox">
                                ${buildAuditExportPreviewPlaceholderHtml('Select a month and year, then click Load Preview to prepare the export.')}
                            </div>
                        </div>
                    </div>
                </div>
            `,
            onConfirm: () => {
                if (!modalState.loadedResult?.rows?.length) return;

                const previewWindow = openAuditExportPreviewWindow(modalState.loadedResult);
                if (!previewWindow) {
                    if (typeof window.showNotification === 'function') {
                        window.showNotification('Preview window was blocked. Please allow pop-ups and try again.', 'warning');
                    }
                    return;
                }

                modal.close();
            },
        });

        modal.open();
        setAuditExportConfirmDisabled(modal, true);

        const monthSelect = document.getElementById('auditLogsExportMonth');
        const yearSelect = document.getElementById('auditLogsExportYear');
        const loadBtn = document.getElementById('auditLogsLoadExportPreviewBtn');
        const previewBox = document.getElementById('auditLogsExportPreviewBox');

        if (!(monthSelect instanceof HTMLSelectElement)
            || !(yearSelect instanceof HTMLSelectElement)
            || !(loadBtn instanceof HTMLButtonElement)
            || !(previewBox instanceof HTMLElement)) {
            return;
        }

        monthSelect.value = defaultSelection.month;
        yearSelect.value = yearOptions.includes(defaultSelection.year) ? defaultSelection.year : yearOptions[0];

        const renderSelectionPlaceholder = () => {
            const selection = getAuditExportSelection(monthSelect, yearSelect);
            modalState.loadedResult = null;
            setAuditExportConfirmDisabled(modal, true);
            previewBox.innerHTML = buildAuditExportPreviewPlaceholderHtml(
                `Selected period: ${selection.periodLabel}. Click Load Preview to fetch the audit logs for export.`
            );
        };

        const loadPreview = async () => {
            if (!auditState?.fetchAuditLogMonthRows) {
                previewBox.innerHTML = buildAuditExportPreviewPlaceholderHtml('Audit log export is unavailable right now. Please refresh and try again.');
                if (typeof window.showNotification === 'function') {
                    window.showNotification('Audit log export is unavailable right now. Please refresh and try again.', 'error');
                }
                return;
            }

            const selection = getAuditExportSelection(monthSelect, yearSelect);
            modalState.requestId += 1;
            const requestId = modalState.requestId;

            setAuditExportLoadState({ loadBtn, monthSelect, yearSelect }, true);
            setAuditExportConfirmDisabled(modal, true);
            previewBox.innerHTML = buildAuditExportPreviewPlaceholderHtml(`Loading audit logs for ${selection.periodLabel}...`);

            try {
                const cachedResult = auditExportCache.get(selection.periodKey);
                const result = cachedResult || await auditState.fetchAuditLogMonthRows({
                    year: Number(selection.year),
                    month: Number(selection.month),
                    pageSize: EXPORT_FETCH_PAGE_SIZE,
                });

                if (!cachedResult) {
                    auditExportCache.set(result.periodKey, result);
                }

                if (!modal.overlay?.isConnected || modalState.requestId !== requestId) return;

                modalState.loadedResult = result;
                previewBox.innerHTML = buildAuditExportPreviewHtml(result, {
                    fromCache: Boolean(cachedResult),
                });
                setAuditExportConfirmDisabled(modal, !(Array.isArray(result.rows) && result.rows.length));
            } catch (error) {
                console.error('Failed to load audit log export preview:', error);
                if (!modal.overlay?.isConnected || modalState.requestId !== requestId) return;

                modalState.loadedResult = null;
                previewBox.innerHTML = buildAuditExportPreviewPlaceholderHtml(
                    `Failed to load audit logs for ${selection.periodLabel}. Please try again.`
                );

                if (typeof window.showNotification === 'function') {
                    window.showNotification('Failed to load audit log export preview. Please try again.', 'error');
                }
            } finally {
                if (!modal.overlay?.isConnected || modalState.requestId !== requestId) return;
                setAuditExportLoadState({ loadBtn, monthSelect, yearSelect }, false);
            }
        };

        monthSelect.addEventListener('change', renderSelectionPlaceholder);
        yearSelect.addEventListener('change', renderSelectionPlaceholder);
        loadBtn.addEventListener('click', () => void loadPreview());
        renderSelectionPlaceholder();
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
        const exportBtn = document.getElementById('auditLogsExportBtn');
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

        exportBtn?.addEventListener('click', openAuditLogExportModal);

        tableBody?.addEventListener('click', (event) => {
            const viewBtn = event.target.closest('[data-action="view-audit-log"]');
            if (!viewBtn) return;
            openAuditLogModal(viewBtn.getAttribute('data-audit-log-id'));
        });

        loadPage();
    });
})();
