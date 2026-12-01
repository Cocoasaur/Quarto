/**
 * render-payments.js
 * Admin payments V2 renderer.
 * Primary source: Firestore charges + payments (event records)
 * Fallback source: legacy payments + managed_payments
 */

(function () {
    const state = window.QuartoPaymentsV2 = window.QuartoPaymentsV2 || {};

    const CACHE_KEYS = {
        CHARGES: 'quarto_charges_v2',
        PAYMENT_EVENTS: 'quarto_payment_events_v2',
        LEGACY_PAYMENTS: 'quarto_payments',
    };

    function normalizeText(value) {
        return String(value || '').trim();
    }

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function normalizeEmail(value) {
        return String(value || '').trim().toLowerCase();
    }

    function toNumber(value, fallback = 0) {
        const parsed = Number(String(value ?? '').replace(/,/g, '').trim());
        return Number.isFinite(parsed) ? parsed : fallback;
    }

    function toYmd(value) {
        if (!value) return '';

        if (typeof value === 'object' && typeof value.toDate === 'function') {
            const dateObj = value.toDate();
            if (Number.isNaN(dateObj.getTime())) return '';
            return dateObj.toISOString().split('T')[0];
        }

        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return '';
        return date.toISOString().split('T')[0];
    }

    function formatCurrency(value) {
        return Number(value || 0).toLocaleString('en-PH', {
            style: 'currency',
            currency: 'PHP',
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
        });
    }

    function formatType(value) {
        const raw = String(value || '').trim();
        if (!raw) return 'Other';
        return raw
            .replace(/_/g, ' ')
            .replace(/\b\w/g, (char) => char.toUpperCase());
    }

    function getStatusClass(status) {
        if (typeof window.getPaymentStatusClass === 'function') {
            return window.getPaymentStatusClass(status);
        }
        const normalized = String(status || '').trim().toLowerCase().replace(/\s+/g, '-');
        return normalized ? `status-${normalized}` : '';
    }

    function saveArrayCache(key, value) {
        try {
            localStorage.setItem(key, JSON.stringify(Array.isArray(value) ? value : []));
        } catch (error) {
            console.warn(`Failed to save ${key} cache:`, error);
        }
    }

    function readArrayCache(key) {
        try {
            const parsed = JSON.parse(localStorage.getItem(key) || '[]');
            return Array.isArray(parsed) ? parsed : [];
        } catch {
            return [];
        }
    }

    function normalizeChargeDoc(raw, id = '') {
        const amountDue = Math.max(0, toNumber(raw?.amountDue, 0));
        const amountPaid = Math.max(0, toNumber(raw?.amountPaid, 0));
        const balance = Math.max(0, toNumber(raw?.balance, amountDue - amountPaid));

        return {
            id: normalizeText(raw?.id || id),
            tenantUid: normalizeText(raw?.tenantUid),
            tenantId: raw?.tenantId ?? '',
            tenantEmail: normalizeEmail(raw?.tenantEmail),
            tenantName: normalizeText(raw?.tenantName || raw?.tenant),
            room: normalizeText(raw?.room),
            chargeType: normalizeText(raw?.chargeType || 'other').toLowerCase(),
            billingPeriod: normalizeText(raw?.billingPeriod),
            dueDate: toYmd(raw?.dueDate),
            amountDue,
            amountPaid,
            balance,
            status: normalizeText(raw?.status || 'Pending') || 'Pending',
            source: normalizeText(raw?.source),
            createdAt: toYmd(raw?.createdAt),
            updatedAt: toYmd(raw?.updatedAt),
        };
    }

    function normalizePaymentEventDoc(raw, id = '') {
        const totalAmount = Math.max(0, toNumber(raw?.totalAmount, toNumber(raw?.amount, 0)));
        const allocatedAmount = Math.max(0, toNumber(raw?.allocatedAmount, totalAmount));
        const unappliedAmount = Math.max(0, toNumber(raw?.unappliedAmount, Math.max(0, totalAmount - allocatedAmount)));
        const allocations = Array.isArray(raw?.allocations)
            ? raw.allocations.map((entry) => ({
                chargeId: normalizeText(entry?.chargeId),
                appliedAmount: Math.max(0, toNumber(entry?.appliedAmount, 0)),
            })).filter((entry) => entry.chargeId)
            : [];

        return {
            id: normalizeText(raw?.id || id),
            tenantUid: normalizeText(raw?.tenantUid),
            tenantId: raw?.tenantId ?? '',
            tenantEmail: normalizeEmail(raw?.tenantEmail),
            tenantName: normalizeText(raw?.tenantName || raw?.tenant),
            room: normalizeText(raw?.room),
            roomReassignmentFrom: normalizeText(raw?.roomReassignmentFrom),
            roomReassignmentNote: normalizeText(raw?.roomReassignmentNote),
            totalAmount,
            allocatedAmount,
            unappliedAmount,
            method: normalizeText(raw?.method || 'Cash') || 'Cash',
            referenceNumber: normalizeText(raw?.referenceNumber),
            paidOn: toYmd(raw?.paidOn),
            status: normalizeText(raw?.status || 'Posted') || 'Posted',
            notes: normalizeText(raw?.notes),
            allocations,
            createdAt: toYmd(raw?.createdAt),
            updatedAt: toYmd(raw?.updatedAt),
            voidReason: normalizeText(raw?.voidReason),
        };
    }

    function isV2PaymentEvent(raw) {
        if (!raw || typeof raw !== 'object') return false;
        const status = String(raw.status || '').trim().toLowerCase();
        return status === 'posted' || status === 'voided' || Array.isArray(raw.allocations) || raw.totalAmount != null;
    }

    function normalizeLegacyStatus(status) {
        const raw = String(status || '').trim().toLowerCase();
        if (raw === 'overdue') return 'Overdue';
        if (raw === 'paid') return 'Paid';
        return 'Pending';
    }

    function toChargeTypeFromLegacy(type) {
        const raw = String(type || '').trim().toLowerCase();
        if (raw.includes('monthly')) return 'monthly_rent';
        if (raw.includes('util')) return 'utilities';
        if (raw.includes('deposit') || raw.includes('downpayment')) return 'deposit';
        if (raw.includes('damage')) return 'damages';
        return 'other';
    }

    function toBillingPeriodFromLegacy(record) {
        const due = toYmd(record?.dueDate || record?.paidOn || record?.createdAt);
        if (due) return due.slice(0, 7);
        const now = new Date();
        const month = String(now.getMonth() + 1).padStart(2, '0');
        return `${now.getFullYear()}-${month}`;
    }

    function sortCharges(list) {
        return [...list].sort((a, b) => {
            const dueSort = String(a.dueDate || '9999-12-31').localeCompare(String(b.dueDate || '9999-12-31'));
            if (dueSort !== 0) return dueSort;
            const tenantSort = String(a.tenantName || '').localeCompare(String(b.tenantName || ''));
            if (tenantSort !== 0) return tenantSort;
            return String(a.id || '').localeCompare(String(b.id || ''));
        });
    }

    function sortPaymentEvents(list) {
        return [...list].sort((a, b) => {
            const dateSort = String(b.paidOn || '').localeCompare(String(a.paidOn || ''));
            if (dateSort !== 0) return dateSort;
            return String(b.id || '').localeCompare(String(a.id || ''));
        });
    }

    function buildLegacyFallback(primaryRows, legacyRows) {
        const mergedLegacy = new Map();

        legacyRows.forEach((row) => {
            const id = normalizeText(row?.id);
            if (!id || isV2PaymentEvent(row)) return;
            mergedLegacy.set(id, { ...row, id, _source: 'managed_payments' });
        });

        primaryRows.forEach((row) => {
            const id = normalizeText(row?.id);
            if (!id || isV2PaymentEvent(row)) return;
            mergedLegacy.set(id, { ...row, id, _source: 'payments' });
        });

        const charges = [];
        const events = [];

        [...mergedLegacy.values()].forEach((row) => {
            const status = normalizeLegacyStatus(row.status);
            const amount = Math.max(0, toNumber(row.amount, 0));
            const billingPeriod = toBillingPeriodFromLegacy(row);
            const chargeId = `legacy_${normalizeText(row.id)}`;
            const paidOn = status === 'Paid' ? (toYmd(row.paidOn) || toYmd(row.dueDate)) : '';
            const dueDate = toYmd(row.dueDate) || paidOn;

            const amountPaid = status === 'Paid' ? amount : 0;
            const balance = Math.max(0, amount - amountPaid);

            charges.push(normalizeChargeDoc({
                id: chargeId,
                tenantUid: normalizeText(row.tenantUid),
                tenantId: row.tenantId ?? '',
                tenantEmail: normalizeEmail(row.tenantEmail),
                tenantName: normalizeText(row.tenant),
                room: normalizeText(row.room),
                chargeType: toChargeTypeFromLegacy(row.type),
                billingPeriod,
                dueDate,
                amountDue: amount,
                amountPaid,
                balance,
                status,
                source: 'migrated',
            }, chargeId));

            if (status === 'Paid') {
                const eventId = `legacy_evt_${normalizeText(row.id)}`;
                events.push(normalizePaymentEventDoc({
                    id: eventId,
                    tenantUid: normalizeText(row.tenantUid),
                    tenantId: row.tenantId ?? '',
                    tenantEmail: normalizeEmail(row.tenantEmail),
                    tenantName: normalizeText(row.tenant),
                    room: normalizeText(row.room),
                    totalAmount: amount,
                    allocatedAmount: amount,
                    unappliedAmount: 0,
                    method: normalizeText(row.method || 'Cash') || 'Cash',
                    referenceNumber: normalizeText(row.referenceNumber),
                    paidOn,
                    status: 'Posted',
                    notes: normalizeText(row.notes),
                    allocations: [{ chargeId, appliedAmount: amount }],
                }, eventId));
            }
        });

        return {
            charges: sortCharges(charges),
            paymentEvents: sortPaymentEvents(events),
        };
    }

    async function fetchV2Charges() {
        if (!window.db) return [];
        const ds = window.QuartoDataStore;
        let rows;
        if (ds) {
            rows = await ds.fetchWithTTL('charges');
        } else {
            const snap = await window.db.collection('charges').orderBy('createdAt', 'desc').limit(20).get();
            rows = snap.docs.map((doc) => ({ id: doc.id, ...(doc.data() || {}) }));
        }
        return sortCharges((rows || []).map((r) => normalizeChargeDoc(r, r.id)));
    }

    async function fetchV2PaymentEvents() {
        if (!window.db) return [];
        const ds = window.QuartoDataStore;
        let rows;
        if (ds) {
            rows = await ds.fetchWithTTL('payments');
        } else {
            const snap = await window.db.collection('payments').orderBy('paidOn', 'desc').limit(20).get();
            rows = snap.docs.map((doc) => ({ id: doc.id, ...(doc.data() || {}) }));
        }
        const events = (rows || [])
            .map((r) => normalizePaymentEventDoc(r, r.id))
            .filter((row) => {
                const status = String(row.status || '').trim().toLowerCase();
                return status === 'posted' || status === 'voided' || row.totalAmount > 0;
            });
        return sortPaymentEvents(events);
    }

    async function fetchLegacyCollections() {
        if (!window.db) return { primaryRows: [], legacyRows: [] };
        const ds = window.QuartoDataStore;
        let primaryRows, legacyRows;
        if (ds) {
            [primaryRows, legacyRows] = await Promise.all([
                ds.fetchWithTTL('payments'),
                ds.fetchWithTTL('managed_payments'),
            ]);
        } else {
            const [primarySnap, legacySnap] = await Promise.all([
                window.db.collection('payments').orderBy('paidOn', 'desc').limit(20).get().catch(() => null),
                window.db.collection('managed_payments').orderBy('dueDate', 'desc').limit(20).get().catch(() => null),
            ]);
            primaryRows = primarySnap ? primarySnap.docs.map((doc) => ({ id: doc.id, ...(doc.data() || {}) })) : [];
            legacyRows = legacySnap ? legacySnap.docs.map((doc) => ({ id: doc.id, ...(doc.data() || {}) })) : [];
        }
        return { primaryRows: primaryRows || [], legacyRows: legacyRows || [] };
    }

    function syncCompatibilityCache(charges, paymentEvents) {
        const legacyRows = [];

        (charges || []).forEach((charge) => {
            if (String(charge.status || '').toLowerCase() === 'voided') return;
            legacyRows.push({
                id: `charge:${charge.id}`,
                tenantId: charge.tenantId,
                tenantEmail: charge.tenantEmail,
                tenant: charge.tenantName,
                room: charge.room,
                type: formatType(charge.chargeType),
                amount: charge.amountDue,
                dueDate: charge.dueDate,
                paidOn: '',
                status: String(charge.status || '').toLowerCase() === 'paid' ? 'Paid' : (String(charge.status || '').toLowerCase() === 'overdue' ? 'Overdue' : 'Pending'),
                method: 'N/A',
            });
        });

        (paymentEvents || []).forEach((event) => {
            if (String(event.status || '').toLowerCase() !== 'posted') return;
            legacyRows.push({
                id: `event:${event.id}`,
                tenantId: event.tenantId,
                tenantEmail: event.tenantEmail,
                tenant: event.tenantName,
                room: event.room,
                type: 'Payment Event',
                amount: event.totalAmount,
                dueDate: event.paidOn,
                paidOn: event.paidOn,
                status: 'Paid',
                method: event.method,
            });
        });

        saveArrayCache(CACHE_KEYS.LEGACY_PAYMENTS, legacyRows);
        if (window.QuartoState?.savePayments) {
            window.QuartoState.savePayments(legacyRows);
        }
    }

    function renderChargeRows(charges) {
        const tbody = document.getElementById('chargesTableBody');
        if (!tbody) return;

        tbody.innerHTML = '';

        if (!charges.length) {
            tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding:18px;">No charge records found.</td></tr>';
            return;
        }

        charges.forEach((charge) => {
            const row = document.createElement('tr');
            const statusClass = getStatusClass(charge.status);
            row.dataset.searchText = [
                charge.tenantName,
                charge.tenantEmail,
                charge.room,
                charge.billingPeriod,
                charge.chargeType,
                charge.status,
            ].join(' ').toLowerCase();
            row.dataset.status = String(charge.status || '').toLowerCase();
            row.dataset.tableType = 'charge';

            row.innerHTML = `
                <td>${escapeHtml(charge.tenantName || '-')}</td>
                <td>${formatType(charge.chargeType)}</td>
                <td>${charge.billingPeriod || '-'}</td>
                <td>${charge.dueDate || '-'}</td>
                <td>${formatCurrency(charge.amountDue)}</td>
                <td>${formatCurrency(charge.amountPaid)}</td>
                <td>${formatCurrency(charge.balance)}</td>
                <td><span class="payment-status ${statusClass}">${charge.status || '-'}</span></td>
            `;

            tbody.appendChild(row);
        });
    }

    function renderPaymentEventRows(paymentEvents) {
        const tbody = document.getElementById('paymentEventsTableBody');
        if (!tbody) return;

        tbody.innerHTML = '';

        if (!paymentEvents.length) {
            tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding:18px;">No payment events found.</td></tr>';
            return;
        }

        paymentEvents.forEach((event) => {
            const row = document.createElement('tr');
            const statusClass = getStatusClass(event.status);
            const isVoided = String(event.status || '').toLowerCase() === 'voided';
            row.dataset.searchText = [
                event.tenantName,
                event.tenantEmail,
                event.room,
                event.method,
                event.referenceNumber,
                event.voidReason,
                event.status,
                event.paidOn,
            ].join(' ').toLowerCase();
            row.dataset.status = String(event.status || '').toLowerCase();
            row.dataset.tableType = 'event';

            const methodLine = `${event.method || '-'}${event.referenceNumber ? ` • Ref: ${event.referenceNumber}` : ''}`;
            const voidReasonLine = isVoided
                ? `<div class="void-reason">${event.voidReason ? `Reason: ${escapeHtml(event.voidReason)}` : 'Reason: N/A'}</div>`
                : '';

            row.innerHTML = `
                <td>${event.paidOn || '-'}</td>
                <td>${escapeHtml(event.tenantName || '-')}</td>
                <td>${escapeHtml(methodLine)}${voidReasonLine}</td>
                <td>${formatCurrency(event.totalAmount)}</td>
                <td>${formatCurrency(event.allocatedAmount)}</td>
                <td>${formatCurrency(event.unappliedAmount)}</td>
                <td><span class="payment-status ${statusClass}">${event.status || '-'}</span></td>
                <td class="actions">
                    <button class="btn btn-sm btn-secondary" onclick="window.printPaymentEventReceipt('${event.id}')" title="Print Receipt">Print</button>
                    ${isVoided
                    ? `<button class="btn btn-sm btn-danger" disabled title="Already Voided">Voided</button>`
                    : `<button class="btn btn-sm btn-danger" onclick="window.voidPaymentEvent('${event.id}')" title="Void Payment">Void</button>`
                }
                </td>
            `;

            tbody.appendChild(row);
        });
    }

    function renderStats(charges, paymentEvents) {
        const openCharges = (charges || []).filter((charge) => {
            const status = String(charge.status || '').toLowerCase();
            return status !== 'voided' && charge.balance > 0;
        });

        const overdueCharges = openCharges.filter((charge) => String(charge.status || '').toLowerCase() === 'overdue');
        const postedEvents = (paymentEvents || []).filter((event) => String(event.status || '').toLowerCase() === 'posted');

        const totalOutstanding = openCharges.reduce((sum, charge) => sum + Number(charge.balance || 0), 0);
        const overdueBalance = overdueCharges.reduce((sum, charge) => sum + Number(charge.balance || 0), 0);
        const collected = postedEvents.reduce((sum, event) => sum + Number(event.totalAmount || 0), 0);

        const setText = (id, text) => {
            const el = document.getElementById(id);
            if (el) el.textContent = text;
        };

        setText('statTotalOutstanding', formatCurrency(totalOutstanding));
        setText('statOverdueBalance', formatCurrency(overdueBalance));
        setText('statCollected', formatCurrency(collected));
        setText('statOpenCharges', openCharges.length);

        setText('badgeTotalOutstanding', `${openCharges.length} open`);
        setText('badgeOverdueBalance', `${overdueCharges.length} overdue`);
        setText('badgeCollected', `${postedEvents.length} posted`);
        setText('badgeOpenCharges', `${charges.length} total charges`);
    }

    function renderAll() {
        renderChargeRows(state.charges || []);
        renderPaymentEventRows(state.paymentEvents || []);
        renderStats(state.charges || [], state.paymentEvents || []);

        if (typeof window.filterPayments === 'function') {
            window.filterPayments();
        }
    }

    async function loadData() {
        try {
            const [v2Charges, v2Events] = await Promise.all([
                fetchV2Charges(),
                fetchV2PaymentEvents(),
            ]);

            let charges = v2Charges;
            let paymentEvents = v2Events;

            if (charges.length === 0 && paymentEvents.length === 0) {
                const { primaryRows, legacyRows } = await fetchLegacyCollections();
                const legacy = buildLegacyFallback(primaryRows, legacyRows);
                charges = legacy.charges;
                paymentEvents = legacy.paymentEvents;
            }

            state.charges = charges;
            state.paymentEvents = paymentEvents;

            saveArrayCache(CACHE_KEYS.CHARGES, charges);
            saveArrayCache(CACHE_KEYS.PAYMENT_EVENTS, paymentEvents);
            syncCompatibilityCache(charges, paymentEvents);
        } catch (error) {
            console.error('Failed to load payment tracking data from Firestore:', error);

            state.charges = readArrayCache(CACHE_KEYS.CHARGES);
            state.paymentEvents = readArrayCache(CACHE_KEYS.PAYMENT_EVENTS);

            if (window.showNotification) {
                window.showNotification('Unable to refresh payment data right now. Showing saved data instead.', 'warning');
            }
        }

        renderAll();
    }

    async function refresh() {
        await loadData();
    }

    state.refresh = refresh;

    window.refreshPaymentsV2 = refresh;

    document.addEventListener('DOMContentLoaded', async () => {
        await refresh();
    });
})();
