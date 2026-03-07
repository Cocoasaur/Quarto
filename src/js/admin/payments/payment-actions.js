/**
 * payment-actions.js
 * Handles all payment action logic:
 *  - Auto status engine (Pending → Overdue)
 *  - Auto next-month payment generation
 *  - Mark as Paid
 *  - View Payment Details Modal
 *  - Print Payment Record (PDF)
 */

// ─────────────────────────────────────────────────────────────
// UTILITY: Add N months to a date string (YYYY-MM-DD)
// ─────────────────────────────────────────────────────────────
function addMonths(dateStr, months) {
    const d = new Date(dateStr + 'T00:00:00');
    const day = d.getDate();
    d.setMonth(d.getMonth() + months);
    // Handle month-end overflow (e.g. Jan 31 + 1 month → Feb 28)
    if (d.getDate() < day) d.setDate(0);
    return d.toISOString().split('T')[0];
}

const PAYMENT_ACTIONS_COLLECTION = 'payments';
const PAYMENT_ACTIONS_LEGACY_COLLECTION = 'managed_payments';

function syncPaymentToFirestore(payment) {
    if (!window.db || !payment) return;

    const docId = String(payment.id || '').trim();
    if (!docId) return;

    const payload = { ...payment };
    const writes = [
        window.db.collection(PAYMENT_ACTIONS_COLLECTION).doc(docId).set(payload),
        window.db.collection(PAYMENT_ACTIONS_LEGACY_COLLECTION).doc(docId).set(payload)
    ];

    Promise.all(writes).catch((err) => {
        console.error('Firestore sync error (payment upsert):', err);
    });
}

function deletePaymentFromFirestore(paymentId) {
    if (!window.db) return;

    const docId = String(paymentId || '').trim();
    if (!docId) return;

    const deletes = [
        window.db.collection(PAYMENT_ACTIONS_COLLECTION).doc(docId).delete(),
        window.db.collection(PAYMENT_ACTIONS_LEGACY_COLLECTION).doc(docId).delete()
    ];

    Promise.all(deletes).catch((err) => {
        console.error('Firestore sync error (payment delete):', err);
    });
}

// ─────────────────────────────────────────────────────────────
// AUTO STATUS ENGINE
// Runs every page load — marks overdue payments and generates
// pending monthly rent entries for active tenants.
// ─────────────────────────────────────────────────────────────
window.updatePaymentStatuses = function () {
    let payments = JSON.parse(localStorage.getItem('quarto_payments')) || [];
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    let changed = false;
    const changedPayments = [];

    payments.forEach(p => {
        if (p.status === 'Pending' && p.dueDate) {
            const due = new Date(p.dueDate + 'T00:00:00');
            // 1 day grace period: overdue only if dueDate < today
            if (due < today) {
                p.status = 'Overdue';
                changed = true;
                changedPayments.push({ ...p });
            }
        }
    });

    if (changed) {
        localStorage.setItem('quarto_payments', JSON.stringify(payments));
        changedPayments.forEach((payment) => syncPaymentToFirestore(payment));
    }
};

// ─────────────────────────────────────────────────────────────
// MARK AS PAID
// ─────────────────────────────────────────────────────────────
window.markPaymentAsPaid = function (paymentId) {
    let payments = JSON.parse(localStorage.getItem('quarto_payments')) || [];
    const idx = payments.findIndex(p => p.id == paymentId);
    if (idx === -1) return;

    const payment = payments[idx];

    // Already paid — do nothing
    if (payment.status === 'Paid') {
        if (window.showNotification) window.showNotification('This payment is already marked as Paid.', 'error');
        return;
    }

    const today = new Date().toISOString().split('T')[0];
    // Store the previous status before marking as paid
    payment.previousStatus = payment.status;
    payment.status = 'Paid';
    payment.paidOn = today;

    // ── Auto-generate next monthly rent entry ──────────────────
    // Only generate if no future pending/overdue monthly rent exists for this tenant
    const nextDueDate = addMonths(payment.dueDate, 1);

    const alreadyExists = payments.some(p =>
        p.tenantId == payment.tenantId &&
        p.dueDate === nextDueDate &&
        p.type === 'Monthly Rent'
    );

    if (!alreadyExists) {
        const nextPayment = {
            id: Date.now(),
            tenantId: payment.tenantId,
            tenant: payment.tenant,
            tenantEmail: payment.tenantEmail || '',
            room: payment.room,
            type: 'Monthly Rent',
            method: 'N/A',
            amount: payment.amount,
            dueDate: nextDueDate,
            paidOn: '',
            status: 'Pending',
            notes: 'Auto-generated monthly rent.'
        };
        payments.unshift(nextPayment);

        // Link the generated payment ID so we can undo it later
        payment.generatedNextPaymentId = nextPayment.id;

        syncPaymentToFirestore(nextPayment);
    }

    // Note: payment object is already modified in-place (it's a reference to payments[idx]),
    // so we do NOT reassign payments[idx] here — doing so after unshift would write to the wrong index.
    localStorage.setItem('quarto_payments', JSON.stringify(payments));

    // ── Update tenant status to Paid ────────────────────────────
    if (payment.tenantId) {
        let tenants = JSON.parse(localStorage.getItem('quarto_tenants')) || [];
        const tenantIdx = tenants.findIndex(t => t.id == payment.tenantId);
        if (tenantIdx !== -1 && tenants[tenantIdx].status !== 'Paid') {
            tenants[tenantIdx].status = 'Paid';
            tenants[tenantIdx].paymentStatus = 'Paid';
            localStorage.setItem('quarto_tenants', JSON.stringify(tenants));

            // Keep window.tenants in sync if it exists
            if (window.tenants) {
                const wIdx = window.tenants.findIndex(t => t.id == payment.tenantId);
                if (wIdx !== -1) {
                    window.tenants[wIdx].status = 'Paid';
                    window.tenants[wIdx].paymentStatus = 'Paid';
                }
            }

            // Sync to Firestore
            if (window.db) {
                window.db.collection('managed_tenants').doc(String(payment.tenantId)).update({ status: 'Paid', paymentStatus: 'Paid' })
                    .catch(err => console.error('Firestore sync error (tenant status):', err));
            }
        }
    }

    syncPaymentToFirestore(payment);

    if (window.renderPaymentsTable) window.renderPaymentsTable();
    // Also update tenants table if we are on the tenants page
    if (window.renderTenantsTable) window.renderTenantsTable();
    if (window.showNotification) window.showNotification('Payment marked as Paid!', 'success');
};

// ─────────────────────────────────────────────────────────────
// UNDO / UNCHECK "MARK AS PAID"
// ─────────────────────────────────────────────────────────────
window.undoPayment = function (paymentId) {
    let payments = JSON.parse(localStorage.getItem('quarto_payments')) || [];
    const idx = payments.findIndex(p => p.id == paymentId);
    if (idx === -1) return;

    const payment = payments[idx];
    if (payment.status !== 'Paid') return;

    // Restore previous status or determine based on date
    const todayStr = new Date().toISOString().split('T')[0];
    let restoredStatus = payment.previousStatus || 'Pending';

    // Re-evaluate if it should be overdue based on current date
    if (payment.dueDate && payment.dueDate < todayStr) {
        restoredStatus = 'Overdue';
    }

    payment.status = restoredStatus;
    payment.paidOn = '';

    // Remove the auto-generated next payment if it hasn't been paid yet
    if (payment.generatedNextPaymentId) {
        const nextIdx = payments.findIndex(p => p.id == payment.generatedNextPaymentId);
        if (nextIdx !== -1 && payments[nextIdx].status !== 'Paid') {
            deletePaymentFromFirestore(payment.generatedNextPaymentId);
            // Remove from local array
            payments.splice(nextIdx, 1);
        }
        delete payment.generatedNextPaymentId;
    }

    localStorage.setItem('quarto_payments', JSON.stringify(payments));

    // Sync back tenant status based on restored payment status.
    if (restoredStatus === 'Overdue' && payment.tenantId) {
        let tenants = JSON.parse(localStorage.getItem('quarto_tenants')) || [];
        const tenantIdx = tenants.findIndex(t => t.id == payment.tenantId);
        if (tenantIdx !== -1) {
            tenants[tenantIdx].status = 'Overdue';
            tenants[tenantIdx].paymentStatus = 'Overdue';
            localStorage.setItem('quarto_tenants', JSON.stringify(tenants));

            if (window.tenants) {
                const wIdx = window.tenants.findIndex(t => t.id == payment.tenantId);
                if (wIdx !== -1) {
                    window.tenants[wIdx].status = 'Overdue';
                    window.tenants[wIdx].paymentStatus = 'Overdue';
                }
            }
            if (window.db) {
                window.db.collection('managed_tenants').doc(String(payment.tenantId)).update({ status: 'Overdue', paymentStatus: 'Overdue' });
            }
        }
    } else if (payment.tenantId) {
        let tenants = JSON.parse(localStorage.getItem('quarto_tenants')) || [];
        const tenantIdx = tenants.findIndex(t => t.id == payment.tenantId);
        if (tenantIdx !== -1) {
            tenants[tenantIdx].status = 'Unpaid';
            tenants[tenantIdx].paymentStatus = 'Unpaid';
            localStorage.setItem('quarto_tenants', JSON.stringify(tenants));

            if (window.tenants) {
                const wIdx = window.tenants.findIndex(t => t.id == payment.tenantId);
                if (wIdx !== -1) {
                    window.tenants[wIdx].status = 'Unpaid';
                    window.tenants[wIdx].paymentStatus = 'Unpaid';
                }
            }
            if (window.db) {
                window.db.collection('managed_tenants').doc(String(payment.tenantId)).update({ status: 'Unpaid', paymentStatus: 'Unpaid' });
            }
        }
    }

    syncPaymentToFirestore(payment);

    if (window.renderPaymentsTable) window.renderPaymentsTable();
    // Also update tenants table if we are on the tenants page
    if (window.renderTenantsTable) window.renderTenantsTable();
    if (window.showNotification) window.showNotification('Payment marked as Unpaid (Undo).', 'info');
};

// ─────────────────────────────────────────────────────────────
// VIEW PAYMENT DETAILS MODAL
// ─────────────────────────────────────────────────────────────
window.viewPaymentDetails = function (paymentId) {
    const payments = JSON.parse(localStorage.getItem('quarto_payments')) || [];
    const p = payments.find(pay => pay.id == paymentId);
    if (!p) return;

    const statusClass = p.status === 'Paid' ? 'status-paid'
        : p.status === 'Overdue' ? 'status-overdue'
            : 'status-pending';

    const formatDate = (d) => d ? d : '—';
    const formatAmount = (a) => `₱${parseFloat(a || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

    const content = `
        <div class="payment-view-modal">
            <div class="pvm-header-row">
                <div class="pvm-info-block">
                    <span class="pvm-label">Tenant</span>
                    <span class="pvm-value pvm-name">${p.tenant || '—'}</span>
                </div>
                <span class="payment-status ${statusClass} pvm-status-badge">${p.status}</span>
            </div>

            <div class="pvm-divider"></div>

            <div class="pvm-grid">
                <div class="pvm-info-block">
                    <span class="pvm-label">Room</span>
                    <span class="pvm-value">${p.room || '—'}</span>
                </div>
                <div class="pvm-info-block">
                    <span class="pvm-label">Payment Type</span>
                    <span class="pvm-value">${p.type || '—'}</span>
                </div>
                <div class="pvm-info-block">
                    <span class="pvm-label">Amount</span>
                    <span class="pvm-value pvm-amount">${formatAmount(p.amount)}</span>
                </div>
                <div class="pvm-info-block">
                    <span class="pvm-label">Payment Method</span>
                    <span class="pvm-value">${p.method || '—'}</span>
                </div>
                <div class="pvm-info-block">
                    <span class="pvm-label">Due Date</span>
                    <span class="pvm-value">${formatDate(p.dueDate)}</span>
                </div>
                <div class="pvm-info-block">
                    <span class="pvm-label">Paid On</span>
                    <span class="pvm-value">${formatDate(p.paidOn)}</span>
                </div>
            </div>

            ${p.notes ? `
            <div class="pvm-divider"></div>
            <div class="pvm-info-block pvm-notes-block">
                <span class="pvm-label">Notes</span>
                <span class="pvm-value pvm-notes">${p.notes}</span>
            </div>` : ''}
        </div>
    `;

    const modal = new Modal({
        title: 'Payment Details',
        content: content,
        width: 'medium',
        confirmText: 'Close',
        showCancelButton: false,
        onConfirm: () => modal.close()
    });
    modal.open();
};

// ─────────────────────────────────────────────────────────────
// PRINT PAYMENT RECORD (PDF)
// Opens a styled print window showing all of the tenant's
// payment history in a table.
// ─────────────────────────────────────────────────────────────
window.printPaymentRecord = function (paymentId) {
    const payments = JSON.parse(localStorage.getItem('quarto_payments')) || [];
    const target = payments.find(p => p.id == paymentId);
    if (!target) return;

    // Get all payments for this tenant, sorted oldest→newest
    const tenantPayments = payments
        .filter(p => p.tenantId == target.tenantId)
        .sort((a, b) => new Date(a.dueDate) - new Date(b.dueDate));

    const tenants = JSON.parse(localStorage.getItem('quarto_tenants')) || [];
    const tenant = tenants.find(t => t.id == target.tenantId) || {};

    const formatAmount = (a) => `₱${parseFloat(a || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const totalPaid = tenantPayments
        .filter(p => p.status === 'Paid')
        .reduce((sum, p) => sum + parseFloat(p.amount || 0), 0);

    const rowsHtml = tenantPayments.map((p, i) => {
        const statusColor = p.status === 'Paid' ? '#059669'
            : p.status === 'Overdue' ? '#dc2626'
                : '#d97706';
        return `
            <tr style="${i % 2 === 0 ? 'background:#f9fafb;' : 'background:#fff;'}">
                <td style="padding:8px 12px; border-bottom:1px solid #e5e7eb;">${i + 1}</td>
                <td style="padding:8px 12px; border-bottom:1px solid #e5e7eb;">${p.type || '—'}</td>
                <td style="padding:8px 12px; border-bottom:1px solid #e5e7eb;">${formatAmount(p.amount)}</td>
                <td style="padding:8px 12px; border-bottom:1px solid #e5e7eb;">${p.dueDate || '—'}</td>
                <td style="padding:8px 12px; border-bottom:1px solid #e5e7eb;">${p.paidOn || '—'}</td>
                <td style="padding:8px 12px; border-bottom:1px solid #e5e7eb;">${p.method || '—'}</td>
                <td style="padding:8px 12px; border-bottom:1px solid #e5e7eb; font-weight:600; color:${statusColor};">${p.status}</td>
            </tr>
        `;
    }).join('');

    const printDate = new Date().toLocaleDateString('en-PH', { year: 'numeric', month: 'long', day: 'numeric' });

    // Fetch Property Info from settings
    const propertyInfo = JSON.parse(localStorage.getItem('quarto_property_info')) || {};
    const propertyName = propertyInfo.propertyName || 'Boarding House Management System';
    const propertyAddressHtml = propertyInfo.address ? `<div style="font-size:12px; color:#6b7280; margin-top:4px; max-width: 300px; line-height: 1.4;">${propertyInfo.address}</div>` : '';

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <title>Payment Record — ${target.tenant}</title>
    <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { font-family: 'Segoe UI', Arial, sans-serif; color: #1f2937; padding: 40px; background: #fff; }
        .header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 32px; }
        .brand { font-size: 26px; font-weight: 800; color: #1e3a5f; letter-spacing: -0.5px; }
        .brand span { color: #3b82f6; }
        .print-date { font-size: 12px; color: #6b7280; text-align: right; }
        .section-title { font-size: 13px; text-transform: uppercase; letter-spacing: 1px; color: #6b7280; font-weight: 600; margin-bottom: 10px; }
        .tenant-info { background: #f3f4f6; border-radius: 10px; padding: 20px 24px; margin-bottom: 28px; display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 16px; }
        .info-item label { display: block; font-size: 11px; color: #9ca3af; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 3px; }
        .info-item span { font-size: 14px; font-weight: 600; color: #111827; }
        table { width: 100%; border-collapse: collapse; font-size: 13px; }
        thead tr { background: #1e3a5f; color: white; }
        thead th { padding: 11px 12px; text-align: left; font-weight: 600; letter-spacing: 0.3px; }
        .summary-row { margin-top: 24px; display: flex; justify-content: flex-end; }
        .summary-box { background: #f3f4f6; border-radius: 8px; padding: 14px 24px; text-align: right; }
        .summary-box .label { font-size: 12px; color: #6b7280; }
        .summary-box .value { font-size: 20px; font-weight: 800; color: #059669; margin-top: 2px; }
        .footer { margin-top: 48px; padding-top: 16px; border-top: 1px solid #e5e7eb; font-size: 11px; color: #9ca3af; text-align: center; }
        @media print {
            body { padding: 24px; }
            @page { size: A4; margin: 20mm; }
        }
    </style>
</head>
<body>
    <div class="header">
        <div class="brand">
            Quar<span>to</span> <span style="font-size:14px; color:#6b7280; font-weight:400; margin-left: 4px;">${propertyName}</span>
            ${propertyAddressHtml}
        </div>
        <div class="print-date">
            <div style="font-weight:600; font-size:14px; color:#1f2937;">Payment Record</div>
            <div style="margin-top:4px;">Printed: ${printDate}</div>
        </div>
    </div>

    <div class="section-title">Tenant Information</div>
    <div class="tenant-info">
        <div class="info-item">
            <label>Name</label>
            <span>${target.tenant || '—'}</span>
        </div>
        <div class="info-item">
            <label>Room</label>
            <span>${target.room || '—'}</span>
        </div>
        <div class="info-item">
            <label>Email</label>
            <span>${tenant.email || '—'}</span>
        </div>
        <div class="info-item">
            <label>Phone</label>
            <span>${tenant.phone || '—'}</span>
        </div>
        <div class="info-item">
            <label>Check-in Date</label>
            <span>${tenant.checkin || '—'}</span>
        </div>
        <div class="info-item">
            <label>Monthly Rent</label>
            <span>${formatAmount(tenant.rent)}</span>
        </div>
    </div>

    <div class="section-title">Payment History</div>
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
            ${rowsHtml}
        </tbody>
    </table>

    <div class="summary-row">
        <div class="summary-box">
            <div class="label">Total Amount Paid</div>
            <div class="value">${formatAmount(totalPaid)}</div>
        </div>
    </div>

    <div class="footer">
        This is an auto-generated payment record from the Quarto Boarding House Management System.
        For inquiries, please contact the management office.
    </div>

    <script>window.onload = function() { window.print(); }<\/script>
</body>
</html>`;

    const printWindow = window.open('', '_blank', 'width=900,height=700');
    if (printWindow) {
        printWindow.document.write(html);
        printWindow.document.close();
    }
};
