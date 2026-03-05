/**
 * render-payments.js
 * Renders the payments table in payments.html and wires up action buttons.
 */

window.renderPaymentsTable = function () {
    // Run auto-status engine first (Pending → Overdue)
    if (window.updatePaymentStatuses) window.updatePaymentStatuses();

    const paymentsTableBody = document.getElementById('paymentsTableBody');
    if (!paymentsTableBody) {
        console.error('paymentsTableBody not found.');
        return;
    }

    paymentsTableBody.innerHTML = '';

    const payments = JSON.parse(localStorage.getItem('quarto_payments')) || [];

    if (payments.length === 0) {
        paymentsTableBody.innerHTML = '<tr><td colspan="8" style="text-align: center; padding: 20px;">No payments recorded yet.</td></tr>';
        return;
    }

    // Sort: newest due date first
    payments.sort((a, b) => new Date(b.dueDate) - new Date(a.dueDate));

    payments.forEach(payment => {
        const row = document.createElement('tr');

        let statusClass = '';
        if (payment.status === 'Paid') statusClass = 'status-paid';
        else if (payment.status === 'Pending') statusClass = 'status-pending';
        else if (payment.status === 'Overdue') statusClass = 'status-overdue';

        const paidOnDisplay = payment.paidOn ? payment.paidOn : '<span style="color:#9ca3af;">—</span>';

        // Mark as Paid or Undo Paid
        const isPaid = payment.status === 'Paid';
        let checkBtnHtml = '';
        if (isPaid) {
            checkBtnHtml = `<button class="btn btn-sm btn-warning undo-payment-btn"
                onclick="window.undoPayment('${payment.id}')"
                title="Undo 'Mark as Paid'">↩️</button>`;
        } else {
            checkBtnHtml = `<button class="btn btn-sm btn-success check-payment-btn"
                onclick="window.markPaymentAsPaid('${payment.id}')"
                title="Mark as Paid">✅</button>`;
        }

        row.innerHTML = `
            <td>${payment.tenant || '—'}</td>
            <td>${payment.room || '—'}</td>
            <td>${payment.type || '—'}</td>
            <td>₱${parseFloat(payment.amount || 0).toFixed(2)}</td>
            <td>${payment.dueDate || '—'}</td>
            <td>${paidOnDisplay}</td>
            <td><span class="payment-status ${statusClass}">${payment.status}</span></td>
            <td class="actions">
                <button class="btn btn-sm btn-info view-payment-btn"
                    onclick="window.viewPaymentDetails('${payment.id}')"
                    title="View Details">👁️</button>
                <button class="btn btn-sm btn-secondary print-payment-btn"
                    onclick="window.printPaymentRecord('${payment.id}')"
                    title="Print Record">🖨️</button>
                ${checkBtnHtml}
                <button class="btn btn-sm btn-danger delete-payment-btn"
                    onclick="window.deletePayment('${payment.id}')"
                    title="Delete Record">🗑️</button>
            </td>
        `;
        paymentsTableBody.appendChild(row);
    });

    // Update stats cards after rendering
    if (window.updatePaymentStats) window.updatePaymentStats();
};

// ─────────────────────────────────────────────────────────────
// DELETE PAYMENT (with confirmation)
// ─────────────────────────────────────────────────────────────
window.deletePayment = function (paymentId) {
    const doDelete = () => {
        let payments = JSON.parse(localStorage.getItem('quarto_payments')) || [];
        payments = payments.filter(p => p.id != paymentId);
        localStorage.setItem('quarto_payments', JSON.stringify(payments));
        window.renderPaymentsTable();
        if (window.showNotification) window.showNotification('Payment record deleted.', 'error');
    };

    if (window.showGlobalConfirmation) {
        window.showGlobalConfirmation(
            'Delete Payment Record',
            'This will permanently remove this payment record. This action cannot be undone.',
            doDelete
        );
    } else {
        if (confirm('This will permanently remove this payment record. Continue?')) {
            doDelete();
        }
    }
};

// ─────────────────────────────────────────────────────────────
// UPDATE PAYMENT STATS CARDS
// ─────────────────────────────────────────────────────────────
window.updatePaymentStats = function () {
    const payments = JSON.parse(localStorage.getItem('quarto_payments')) || [];

    const fmt = (val) => `₱${val.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const setText = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };

    const paidPayments = payments.filter(p => p.status === 'Paid');
    const pendingPayments = payments.filter(p => p.status === 'Pending');
    const overduePayments = payments.filter(p => p.status === 'Overdue');

    const totalRevenue = paidPayments.reduce((sum, p) => sum + parseFloat(p.amount || 0), 0);
    const pendingAmount = pendingPayments.reduce((sum, p) => sum + parseFloat(p.amount || 0), 0);
    const overdueAmount = overduePayments.reduce((sum, p) => sum + parseFloat(p.amount || 0), 0);

    setText('statTotalRevenue', fmt(totalRevenue));
    setText('statPendingPayments', fmt(pendingAmount));
    setText('statOverdueAmount', fmt(overdueAmount));
    setText('statTotalTransactions', payments.length);

    // Badges: show record counts
    setText('badgeTotalRevenue', `${paidPayments.length} paid`);
    setText('badgePendingPayments', `${pendingPayments.length} pending`);
    setText('badgeOverdueAmount', `${overduePayments.length} overdue`);
    setText('badgeTotalTransactions', `${payments.length} records`);
};

document.addEventListener('DOMContentLoaded', () => {
    window.renderPaymentsTable();
    window.updatePaymentStats();
});
