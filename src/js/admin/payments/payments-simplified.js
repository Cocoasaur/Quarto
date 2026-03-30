/**
 * payments-simplified.js
 * Simplified flat payment system for admin payments page.
 * CRUD operations on the managed_payments collection.
 */

(function () {
    const TIME_ZONE = 'Asia/Manila';

    const pageState = {
        payments: [],
        tenants: [],
    };

    /* ── Helpers ─────────────────────────────────────────────────── */

    function normalizeText(value) {
        return String(value || '').trim();
    }

    function normalizeEmail(value) {
        return String(value || '').trim().toLowerCase();
    }

    function toNumber(value, fallback = 0) {
        const parsed = Number(String(value ?? '').replace(/,/g, '').trim());
        return Number.isFinite(parsed) ? parsed : fallback;
    }

    function roundMoney(value) {
        return Number(Math.max(0, toNumber(value, 0)).toFixed(2));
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

    function logRecentActivity(entry) {
        window.QuartoState?.pushAdminRecentActivity?.(entry);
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
            timeZone: TIME_ZONE,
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
        if (!ymd) return '-';
        const d = new Date(ymd + 'T00:00:00');
        if (Number.isNaN(d.getTime())) return ymd;
        return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
    }

    function getServerTimestamp() {
        if (typeof firebase !== 'undefined' && firebase?.firestore?.FieldValue?.serverTimestamp) {
            return firebase.firestore.FieldValue.serverTimestamp();
        }
        return new Date().toISOString();
    }

    function notify(message, type = 'success') {
        if (typeof window.showNotification === 'function') {
            window.showNotification(message, type);
            return;
        }
        console.log(String(message || ''));
    }

    function composeTenantName(tenant) {
        const parts = [tenant?.firstName, tenant?.lastName]
            .map((p) => normalizeText(p))
            .filter(Boolean)
            .join(' ');
        return parts || normalizeText(tenant?.fullName) || normalizeText(tenant?.name) || '';
    }

    /* ── Payment Status Derivation ───────────────────────────────── */

    function derivePaymentStatus(payment) {
        const status = normalizeText(payment?.status).toLowerCase();
        if (status === 'paid') return 'Paid';

        const dueDate = toYmd(payment?.dueDate);
        const today = getCurrentYmd();
        if (dueDate && dueDate < today) return 'Overdue';
        return 'Pending';
    }

    function getStatusClass(status) {
        const s = normalizeText(status).toLowerCase().replace(/\s+/g, '-');
        return s ? `status-${s}` : '';
    }

    /* ── Normalize Document ──────────────────────────────────────── */

    function normalizePaymentDoc(raw, docId = '') {
        const amount = roundMoney(raw?.amount);
        return {
            id: normalizeText(raw?.id || docId),
            tenantUid: normalizeText(raw?.tenantUid),
            tenantName: normalizeText(raw?.tenantName || raw?.tenant),
            tenantEmail: normalizeEmail(raw?.tenantEmail),
            room: normalizeText(raw?.room),
            type: normalizeText(raw?.type) || 'Monthly Rent',
            amount,
            dueDate: toYmd(raw?.dueDate),
            paidOn: toYmd(raw?.paidOn),
            status: normalizeText(raw?.status) || 'Pending',
            method: normalizeText(raw?.method),
            referenceNumber: normalizeText(raw?.referenceNumber),
            notes: normalizeText(raw?.notes),
            createdAt: raw?.createdAt || null,
            updatedAt: raw?.updatedAt || null,
        };
    }

    /* ── Data Loading ────────────────────────────────────────────── */

    async function loadTenants() {
        if (!window.db) return [];
        const snap = await window.db.collection('managed_tenants').get();
        return snap.docs.map((doc) => ({ _docId: doc.id, ...(doc.data() || {}) }));
    }

    async function loadPayments() {
        if (!window.db) return [];
        const snap = await window.db.collection('managed_payments').get();
        const today = getCurrentYmd();

        return snap.docs.map((doc) => {
            const payment = normalizePaymentDoc(doc.data(), doc.id);
            // Re-derive status for non-paid items
            if (payment.status !== 'Paid') {
                payment.status = derivePaymentStatus(payment);
            }
            return payment;
        }).sort((a, b) => {
            // Show by due date ascending, then by name
            const byDate = String(a.dueDate || '9999-12-31').localeCompare(String(b.dueDate || '9999-12-31'));
            if (byDate !== 0) return byDate;
            return String(a.tenantName || '').localeCompare(String(b.tenantName || ''));
        });
    }

    /* ── Rendering ───────────────────────────────────────────────── */

    function renderStats() {
        const payments = pageState.payments;
        const paid = payments.filter((p) => p.status === 'Paid');
        const pending = payments.filter((p) => p.status === 'Pending');
        const overdue = payments.filter((p) => p.status === 'Overdue');

        const totalRevenue = paid.reduce((sum, p) => sum + p.amount, 0);
        const pendingAmount = pending.reduce((sum, p) => sum + p.amount, 0);
        const overdueAmount = overdue.reduce((sum, p) => sum + p.amount, 0);

        const setText = (id, text) => {
            const el = document.getElementById(id);
            if (el) el.textContent = text;
        };

        setText('statTotalRevenue', formatCurrency(totalRevenue));
        setText('statPendingPayments', formatCurrency(pendingAmount));
        setText('statOverdueAmount', formatCurrency(overdueAmount));
        setText('statTotalTransactions', String(payments.length));

        setText('badgeTotalRevenue', `${paid.length} paid`);
        setText('badgePendingPayments', `${pending.length} pending`);
        setText('badgeOverdueAmount', `${overdue.length} overdue`);
        setText('badgeTotalTransactions', `${payments.length} records`);
    }

    function renderPaymentsTable() {
        const tbody = document.getElementById('paymentsTableBody');
        if (!tbody) return;

        tbody.innerHTML = '';

        if (!pageState.payments.length) {
            tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding:18px;">No payment records found.</td></tr>';
            return;
        }

        pageState.payments.forEach((payment) => {
            const row = document.createElement('tr');
            const sc = getStatusClass(payment.status);
            const isPaid = payment.status === 'Paid';

            row.dataset.searchText = [
                payment.tenantName,
                payment.tenantEmail,
                payment.room,
                payment.type,
                payment.status,
                payment.method,
                payment.dueDate,
                payment.paidOn,
            ].join(' ').toLowerCase();
            row.dataset.status = payment.status.toLowerCase();
            row.dataset.tenantUid = payment.tenantUid;

            row.innerHTML = `
                <td>${escapeHtml(payment.tenantName || '-')}</td>
                <td>${escapeHtml(payment.room || '-')}</td>
                <td>${escapeHtml(payment.type || '-')}</td>
                <td>${formatCurrency(payment.amount)}</td>
                <td>${payment.dueDate || '-'}</td>
                <td>${payment.paidOn || '-'}</td>
                <td><span class="payment-status ${sc}">${escapeHtml(payment.status)}</span></td>
                <td class="actions">
                    <button class="btn btn-sm btn-info" onclick="window.viewPaymentDetails('${payment.id}')" title="View">View</button>
                    <button class="btn btn-sm btn-secondary" onclick="window.printPaymentReceipt('${payment.id}')" title="Print">Print</button>
                    ${isPaid
                    ? '<button class="btn btn-sm btn-success" disabled title="Already Paid">✓</button>'
                    : `<button class="btn btn-sm btn-success" onclick="window.markPaymentAsPaid('${payment.id}')" title="Mark as Paid">✓</button>`
                }
                    <button class="btn btn-sm btn-danger" onclick="window.deletePaymentRecord('${payment.id}')" title="Delete">Delete</button>
                </td>
            `;

            tbody.appendChild(row);
        });
    }

    function renderAll() {
        renderPaymentsTable();
        renderStats();
        if (typeof window.filterPayments === 'function') {
            window.filterPayments();
        }
    }

    /* ── Refresh ─────────────────────────────────────────────────── */

    async function refresh() {
        try {
            const [payments, tenants] = await Promise.all([
                loadPayments(),
                loadTenants(),
            ]);
            pageState.payments = payments;
            pageState.tenants = tenants;
        } catch (error) {
            console.error('Failed to load payment data:', error);
            notify('Failed to load payment data.', 'error');
        }

        renderAll();
    }

    window.refreshPayments = refresh;
    window.refreshPaymentsV2 = refresh; // backward compat

    /* ── Update Tenant Status ────────────────────────────────────── */

    async function updateTenantPaymentStatus(tenantUid) {
        if (!tenantUid || !window.db) return;

        try {
            const paymentsSnap = await window.db.collection('managed_payments')
                .where('tenantUid', '==', tenantUid).get();
            const payments = paymentsSnap.docs.map((doc) => normalizePaymentDoc(doc.data(), doc.id));

            let status = 'Paid';
            const unpaid = payments.filter((p) => p.status !== 'Paid');
            if (unpaid.some((p) => derivePaymentStatus(p) === 'Overdue')) {
                status = 'Overdue';
            } else if (unpaid.length > 0) {
                status = 'Pending';
            }

            const snap = await window.db.collection('managed_tenants')
                .where('uid', '==', tenantUid).limit(5).get();
            const payload = {
                status,
                paymentStatus: status,
                updatedAt: getServerTimestamp(),
            };

            if (snap.empty) {
                await window.db.collection('managed_tenants').doc(tenantUid).set(payload, { merge: true });
            } else {
                await Promise.all(snap.docs.map((doc) => doc.ref.set(payload, { merge: true })));
            }
        } catch (error) {
            console.warn('Failed to update tenant payment status:', error);
        }
    }

    /* ── Add Payment Modal ───────────────────────────────────────── */

    window.showAddPaymentModal = function () {
        const tenantOptions = pageState.tenants
            .filter((t) => {
                const s = normalizeText(t.status || t.paymentStatus).toLowerCase();
                return s !== 'past' && s !== 'inactive' && s !== 'deleted' && s !== 'rejected';
            })
            .map((t) => {
                const name = composeTenantName(t);
                const uid = normalizeText(t.uid);
                const room = normalizeText(t.room);
                return { uid, name, room };
            })
            .filter((t) => t.uid)
            .sort((a, b) => a.name.localeCompare(b.name));

        const tenantSelectHtml = tenantOptions.map((t) =>
            `<option value="${escapeHtml(t.uid)}" data-room="${escapeHtml(t.room)}">${escapeHtml(t.name)} — Room ${escapeHtml(t.room || 'N/A')}</option>`
        ).join('');

        const modal = new Modal({
            title: '+ Add Payment',
            width: 'medium',
            content: `
                <form id="addPaymentForm" autocomplete="off" style="display:grid; gap:12px;">
                    <div>
                        <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Tenant</label>
                        <select id="addPaymentTenant" required style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;">
                            <option value="">Select a tenant...</option>
                            ${tenantSelectHtml}
                        </select>
                    </div>
                    <div style="display:grid; grid-template-columns: 1fr 1fr; gap:10px;">
                        <div>
                            <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Room</label>
                            <input type="text" id="addPaymentRoom" readonly style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px; background:#f8fafc;" />
                        </div>
                        <div>
                            <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Type</label>
                            <select id="addPaymentType" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;">
                                <option value="Monthly Rent">Monthly Rent</option>
                                <option value="Deposit">Deposit</option>
                                <option value="Utilities">Utilities</option>
                                <option value="Other">Other</option>
                            </select>
                        </div>
                    </div>
                    <div style="display:grid; grid-template-columns: 1fr 1fr; gap:10px;">
                        <div>
                            <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Amount</label>
                            <input type="number" id="addPaymentAmount" min="0.01" step="0.01" required style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                        </div>
                        <div>
                            <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Due Date</label>
                            <input type="date" id="addPaymentDueDate" value="${getCurrentYmd()}" required style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                        </div>
                    </div>
                    <div>
                        <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Reference Number</label>
                        <input type="text" id="addPaymentReference" placeholder="Optional" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                    </div>
                    <div>
                        <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Notes</label>
                        <textarea id="addPaymentNotes" rows="3" placeholder="Optional" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;"></textarea>
                    </div>
                </form>
            `,
            confirmText: 'Add Payment',
            cancelText: 'Cancel',
            onConfirm: async () => {
                const tenantSelect = document.getElementById('addPaymentTenant');
                const tenantUid = normalizeText(tenantSelect?.value);
                const tenantName = tenantSelect?.selectedOptions?.[0]?.textContent?.split(' — ')[0] || '';
                const room = normalizeText(document.getElementById('addPaymentRoom')?.value);
                const type = normalizeText(document.getElementById('addPaymentType')?.value) || 'Monthly Rent';
                const amount = toNumber(document.getElementById('addPaymentAmount')?.value, 0);
                const dueDate = normalizeText(document.getElementById('addPaymentDueDate')?.value);
                const referenceNumber = normalizeText(document.getElementById('addPaymentReference')?.value);
                const notes = normalizeText(document.getElementById('addPaymentNotes')?.value);

                if (!tenantUid) { notify('Please select a tenant.', 'error'); return; }
                if (amount <= 0) { notify('Amount must be greater than zero.', 'error'); return; }
                if (!dueDate) { notify('Due date is required.', 'error'); return; }

                const confirmBtn = modal.overlay?.querySelector('.confirm-action');
                if (confirmBtn) { confirmBtn.disabled = true; confirmBtn.textContent = 'Saving...'; }

                try {
                    const docRef = window.db.collection('managed_payments').doc();
                    const today = getCurrentYmd();
                    const status = dueDate < today ? 'Overdue' : 'Pending';

                    await docRef.set({
                        id: docRef.id,
                        tenantUid,
                        tenantName: normalizeText(tenantName),
                        tenantEmail: '',
                        room,
                        type,
                        amount: roundMoney(amount),
                        dueDate,
                        paidOn: '',
                        status,
                        referenceNumber,
                        notes,
                        createdAt: getServerTimestamp(),
                        updatedAt: getServerTimestamp(),
                    });

                    window.QuartoState?.pushAdminRecentActivity?.({
                        type: 'payment_entry_added',
                        icon: '🧾',
                        text: `Added payment entry for ${normalizeText(tenantName || 'Tenant')} (${formatCurrency(roundMoney(amount))})`,
                    });

                    await updateTenantPaymentStatus(tenantUid);
                    modal.close();
                    notify('Payment added successfully.', 'success');
                    await refresh();
                } catch (error) {
                    console.error('Failed to add payment:', error);
                    notify('Failed to add payment: ' + (error.message || 'Unknown error'), 'error');
                } finally {
                    if (confirmBtn) { confirmBtn.disabled = false; confirmBtn.textContent = 'Add Payment'; }
                }
            },
        });

        modal.open();

        // Auto-fill room when tenant is selected
        setTimeout(() => {
            const tenantSelect = document.getElementById('addPaymentTenant');
            const roomInput = document.getElementById('addPaymentRoom');
            if (tenantSelect && roomInput) {
                tenantSelect.addEventListener('change', () => {
                    const selected = tenantSelect.selectedOptions?.[0];
                    roomInput.value = selected?.dataset?.room || '';
                });
            }
        }, 100);
    };

    /* ── View Payment ────────────────────────────────────────────── */

    window.viewPaymentDetails = function (paymentId) {
        const payment = pageState.payments.find((p) => p.id === paymentId);
        if (!payment) { notify('Payment record not found.', 'error'); return; }

        const sc = getStatusClass(payment.status);

	        const modal = new Modal({
	            title: 'Payment Details',
	            width: 'medium',
	            showFooter: true,
	            cancelText: 'Close',
	            content: `
	                <div class="payment-view-modal">
	                    <div class="pvm-header-row">
                        <div class="pvm-name">${escapeHtml(payment.tenantName || 'Unknown Tenant')}</div>
                        <span class="pvm-status-badge payment-status ${sc}">${escapeHtml(payment.status)}</span>
                    </div>
                    <div class="pvm-divider"></div>
                    <div class="pvm-grid">
                        <div class="pvm-info-block"><span class="pvm-label">Room</span><span class="pvm-value">${escapeHtml(payment.room || 'N/A')}</span></div>
                        <div class="pvm-info-block"><span class="pvm-label">Type</span><span class="pvm-value">${escapeHtml(payment.type || 'N/A')}</span></div>
                        <div class="pvm-info-block"><span class="pvm-label">Amount</span><span class="pvm-amount">${formatCurrency(payment.amount)}</span></div>
                        <div class="pvm-info-block"><span class="pvm-label">Due Date</span><span class="pvm-value">${formatDate(payment.dueDate)}</span></div>
                        <div class="pvm-info-block"><span class="pvm-label">Paid On</span><span class="pvm-value">${payment.paidOn ? formatDate(payment.paidOn) : 'Not yet'}</span></div>
                        <div class="pvm-info-block"><span class="pvm-label">Method</span><span class="pvm-value">${escapeHtml(payment.method || 'N/A')}</span></div>
                        <div class="pvm-info-block"><span class="pvm-label">Reference #</span><span class="pvm-value">${escapeHtml(payment.referenceNumber || 'N/A')}</span></div>
                    </div>
                    ${payment.notes ? `
                        <div class="pvm-divider"></div>
                        <div class="pvm-notes-block">
                            <span class="pvm-label">Notes</span>
                            <p class="pvm-notes">${escapeHtml(payment.notes)}</p>
                        </div>
                    ` : ''}
                </div>
            `,
        });

        modal.open();
    };

    /* ── Print Receipt ───────────────────────────────────────────── */

    window.printPaymentReceipt = async function (paymentId) {
        const payment = pageState.payments.find((p) => p.id === paymentId);
        if (!payment) { notify('Payment record not found.', 'error'); return; }

        const tenant = pageState.tenants.find((t) => t.uid === payment.tenantUid) || {};
        const printedOn = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
        const propertyInfo = await getPropertyInfoForReceipt();
        const propertyName = normalizeText(propertyInfo?.propertyName) || 'Boarding House';
        const propertyAddress = normalizeText(propertyInfo?.address);

        // Get ALL payments for this tenant
        const tenantPayments = pageState.payments
            .filter((p) => p.tenantUid === payment.tenantUid)
            .sort((a, b) => String(a.dueDate || '9999-12-31').localeCompare(String(b.dueDate || '9999-12-31')));

        // Build table rows
        const tableRows = tenantPayments.map((p, i) => `
            <tr>
                <td>${i + 1}</td>
                <td>${escapeHtml(p.type || 'N/A')}</td>
                <td>${formatCurrency(p.amount)}</td>
                <td>${escapeHtml(formatDate(p.dueDate))}</td>
                <td>${escapeHtml(p.paidOn ? formatDate(p.paidOn) : '—')}</td>
                <td>${escapeHtml(p.method || 'N/A')}</td>
                <td class="status-${(p.status || '').toLowerCase()}">${escapeHtml(p.status)}</td>
            </tr>`).join('');

        const totalPaid = tenantPayments.filter((p) => p.status === 'Paid').reduce((s, p) => s + p.amount, 0);

        const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Payment Record — ${escapeHtml(payment.tenantName)}</title>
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
        <div class="doc-title">Payment Record</div>
        <div class="printed-date">Printed: ${escapeHtml(printedOn)}</div>
    </div>
</div>

<div class="section-title">TENANT INFORMATION</div>
<div class="info-box">
    <div class="info-group">
        <span class="info-label">FULL NAME</span>
        <span class="info-value">${escapeHtml(payment.tenantName)}</span>
    </div>
    <div class="info-group">
        <span class="info-label">ROOM</span>
        <span class="info-value">${escapeHtml(payment.room || 'N/A')}</span>
    </div>
    <div class="info-group">
        <span class="info-label">EMAIL</span>
        <span class="info-value">${escapeHtml(payment.tenantEmail || tenant.email || 'N/A')}</span>
    </div>
    <div class="info-group">
        <span class="info-label">PHONE</span>
        <span class="info-value">${escapeHtml(tenant.phone || tenant.contactNumber || 'N/A')}</span>
    </div>
    <div class="info-group">
        <span class="info-label">CHECK-IN DATE</span>
        <span class="info-value">${escapeHtml(tenant.checkInDate ? formatDate(tenant.checkInDate) : 'N/A')}</span>
    </div>
    <div class="info-group">
        <span class="info-label">MONTHLY RENT</span>
        <span class="info-value">${tenant.monthlyRent ? formatCurrency(tenant.monthlyRent) : 'N/A'}</span>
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
    This is an auto-generated payment record from the Quarto Boarding House Management System. For inquiries, please contact the management office.
</div>

<script>window.onload = function() { window.print(); };</script>
</body>
</html>`;

        const printWindow = window.open('', '_blank', 'width=900,height=800');
        if (!printWindow) return;
        printWindow.document.write(html);
        printWindow.document.close();
    };

    /* ── Mark as Paid ────────────────────────────────────────────── */

    window.markPaymentAsPaid = function (paymentId) {
        const payment = pageState.payments.find((p) => p.id === paymentId);
        if (!payment) { notify('Payment record not found.', 'error'); return; }

        if (payment.status === 'Paid') {
            notify('This payment is already marked as paid.', 'info');
            return;
        }

        const modal = new Modal({
            title: 'Mark as Paid',
            width: 'small',
            content: `
                <div style="display:grid; gap:12px;">
                    <p style="margin:0; color:#374151;">Mark <strong>${escapeHtml(payment.tenantName)}</strong>'s payment of <strong>${formatCurrency(payment.amount)}</strong> as paid?</p>
                    <div>
                        <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Paid On</label>
                        <input type="date" id="markPaidDate" value="${getCurrentYmd()}" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                    </div>
                    <div>
                        <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Method</label>
                        <select id="markPaidMethod" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;">
                            <option value="Cash" ${payment.method === 'Cash' ? 'selected' : ''}>Cash</option>
                            <option value="GCash" ${payment.method === 'GCash' ? 'selected' : ''}>GCash</option>
                            <option value="Bank" ${payment.method === 'Bank' ? 'selected' : ''}>Bank</option>
                            <option value="Other" ${payment.method === 'Other' ? 'selected' : ''}>Other</option>
                        </select>
                    </div>
                </div>
            `,
            confirmText: 'Confirm Paid',
            cancelText: 'Cancel',
            onConfirm: async () => {
                const paidOn = normalizeText(document.getElementById('markPaidDate')?.value) || getCurrentYmd();
                const method = normalizeText(document.getElementById('markPaidMethod')?.value) || 'Cash';

                const confirmBtn = modal.overlay?.querySelector('.confirm-action');
                if (confirmBtn) { confirmBtn.disabled = true; confirmBtn.textContent = 'Saving...'; }

                try {
                    await window.db.collection('managed_payments').doc(paymentId).set({
                        status: 'Paid',
                        paidOn,
                        method,
                        updatedAt: getServerTimestamp(),
                    }, { merge: true });

                    await updateTenantPaymentStatus(payment.tenantUid);
                    logRecentActivity({
                        type: 'payment_marked_paid',
                        icon: '✅',
                        text: `Marked payment as paid for ${normalizeText(payment.tenantName || 'Tenant')} (${formatCurrency(payment.amount)})`,
                    });
                    modal.close();
                    notify('Payment marked as paid.', 'success');
                    await refresh();
                } catch (error) {
                    console.error('Failed to mark as paid:', error);
                    notify('Failed to update: ' + (error.message || 'Unknown error'), 'error');
                } finally {
                    if (confirmBtn) { confirmBtn.disabled = false; confirmBtn.textContent = 'Confirm Paid'; }
                }
            },
        });

        modal.open();
    };

    /* ── Delete Payment ──────────────────────────────────────────── */

    window.deletePaymentRecord = function (paymentId) {
        const payment = pageState.payments.find((p) => p.id === paymentId);
        if (!payment) { notify('Payment record not found.', 'error'); return; }

        const modal = new Modal({
            title: 'Delete Payment',
            width: 'small',
            content: `
                <p style="margin:0; color:#374151;">Are you sure you want to delete <strong>${escapeHtml(payment.tenantName)}</strong>'s payment of <strong>${formatCurrency(payment.amount)}</strong>?</p>
                <p style="margin:8px 0 0; font-size:13px; color:#dc2626;">This action cannot be undone.</p>
            `,
            confirmText: 'Delete',
            cancelText: 'Cancel',
            onConfirm: async () => {
                const confirmBtn = modal.overlay?.querySelector('.confirm-action');
                if (confirmBtn) { confirmBtn.disabled = true; confirmBtn.textContent = 'Deleting...'; }

                try {
                    await window.db.collection('managed_payments').doc(paymentId).delete();
                    await updateTenantPaymentStatus(payment.tenantUid);
                    logRecentActivity({
                        type: 'payment_deleted',
                        icon: '🗑️',
                        text: `Deleted payment for ${normalizeText(payment.tenantName || 'Tenant')} (${formatCurrency(payment.amount)})`,
                    });
                    modal.close();
                    notify('Payment deleted.', 'success');
                    await refresh();
                } catch (error) {
                    console.error('Failed to delete payment:', error);
                    notify('Failed to delete: ' + (error.message || 'Unknown error'), 'error');
                } finally {
                    if (confirmBtn) { confirmBtn.disabled = false; confirmBtn.textContent = 'Delete'; }
                }
            },
        });

        modal.open();
    };

    /* ── Init ────────────────────────────────────────────────────── */

    document.addEventListener('DOMContentLoaded', async () => {
        await refresh();
    });
})();
