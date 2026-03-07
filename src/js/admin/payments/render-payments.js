/**
 * render-payments.js
 * Renders the payments table in payments.html and wires up action buttons.
 * Firestore primary collection: payments
 */

const PAYMENT_STORAGE_KEY = 'quarto_payments';
const RENDER_PAYMENTS_COLLECTION = 'payments';
const RENDER_LEGACY_PAYMENTS_COLLECTION = 'managed_payments';

let unsubscribePaymentsSync = null;

function getPaymentsFromStorage() {
    return JSON.parse(localStorage.getItem(PAYMENT_STORAGE_KEY) || '[]');
}

function setPaymentsToStorage(payments) {
    const safe = Array.isArray(payments) ? payments : [];
    localStorage.setItem(PAYMENT_STORAGE_KEY, JSON.stringify(safe));

    if (window.QuartoState?.savePayments) {
        window.QuartoState.savePayments(safe);
    }
}

function toDateValue(value) {
    if (!value) return null;

    if (typeof value === 'object' && typeof value.toDate === 'function') {
        const dateObj = value.toDate();
        return Number.isNaN(dateObj.getTime()) ? null : dateObj;
    }

    const dateObj = new Date(value);
    return Number.isNaN(dateObj.getTime()) ? null : dateObj;
}

function toYmd(value) {
    const dateObj = toDateValue(value);
    if (!dateObj) return '';
    return dateObj.toISOString().split('T')[0];
}

function normalizeStatus(value) {
    const raw = String(value || '').trim().toLowerCase();
    if (raw === 'paid') return 'Paid';
    if (raw === 'overdue') return 'Overdue';
    return 'Pending';
}

function normalizePaymentRecord(raw, fallbackId = '') {
    const amount = Number(raw?.amount);
    const idRaw = raw?.id ?? fallbackId ?? Date.now();

    return {
        id: idRaw,
        tenantId: raw?.tenantId ?? '',
        tenant: raw?.tenant ?? '',
        tenantEmail: raw?.tenantEmail ?? '',
        room: raw?.room ?? '',
        type: raw?.type ?? '',
        method: raw?.method ?? '',
        amount: Number.isFinite(amount) ? amount : 0,
        dueDate: toYmd(raw?.dueDate),
        paidOn: toYmd(raw?.paidOn),
        status: normalizeStatus(raw?.status),
        notes: raw?.notes ?? '',
        previousStatus: raw?.previousStatus,
        generatedNextPaymentId: raw?.generatedNextPaymentId
    };
}

function sortPaymentsByDueDesc(payments) {
    return [...payments].sort((a, b) => {
        const aTime = toDateValue(a?.dueDate)?.getTime() || 0;
        const bTime = toDateValue(b?.dueDate)?.getTime() || 0;
        return bTime - aTime;
    });
}

async function readPaymentsFromCollection(collectionName) {
    if (!window.db) return [];

    try {
        const snapshot = await window.db.collection(collectionName).get();
        return snapshot.docs.map((doc) => normalizePaymentRecord(doc.data(), doc.id));
    } catch (error) {
        console.warn(`Could not read ${collectionName}:`, error);
        return [];
    }
}

async function migrateLegacyPaymentsToPrimary(legacyPayments) {
    if (!window.db || !Array.isArray(legacyPayments) || legacyPayments.length === 0) return;

    const writes = legacyPayments
        .map((payment) => {
            const docId = String(payment?.id || '').trim();
            if (!docId) return null;
            return window.db.collection(RENDER_PAYMENTS_COLLECTION).doc(docId).set(payment, { merge: true });
        })
        .filter(Boolean);

    if (writes.length === 0) return;

    try {
        await Promise.all(writes);
    } catch (error) {
        console.warn('Could not migrate legacy managed_payments into payments:', error);
    }
}

async function hydratePaymentsFromFirestore() {
    if (!window.db) return;

    const primaryPayments = await readPaymentsFromCollection(RENDER_PAYMENTS_COLLECTION);
    if (primaryPayments.length > 0) {
        setPaymentsToStorage(sortPaymentsByDueDesc(primaryPayments));
        return;
    }

    const legacyPayments = await readPaymentsFromCollection(RENDER_LEGACY_PAYMENTS_COLLECTION);
    if (legacyPayments.length > 0) {
        const normalizedLegacy = sortPaymentsByDueDesc(legacyPayments);
        setPaymentsToStorage(normalizedLegacy);
        await migrateLegacyPaymentsToPrimary(normalizedLegacy);
    }
}

function startPaymentsRealtimeSync() {
    if (!window.db) return;

    if (typeof unsubscribePaymentsSync === 'function') {
        unsubscribePaymentsSync();
        unsubscribePaymentsSync = null;
    }

    unsubscribePaymentsSync = window.db.collection(RENDER_PAYMENTS_COLLECTION).onSnapshot(
        (snapshot) => {
            const payments = snapshot.docs.map((doc) => normalizePaymentRecord(doc.data(), doc.id));
            setPaymentsToStorage(sortPaymentsByDueDesc(payments));
            if (typeof window.renderPaymentsTable === 'function') {
                window.renderPaymentsTable();
            }
        },
        (error) => {
            console.warn('Realtime sync failed for payments collection:', error);
        }
    );
}

window.renderPaymentsTable = function () {
    if (window.updatePaymentStatuses) window.updatePaymentStatuses();

    const paymentsTableBody = document.getElementById('paymentsTableBody');
    if (!paymentsTableBody) {
        console.error('paymentsTableBody not found.');
        return;
    }

    paymentsTableBody.innerHTML = '';

    const payments = sortPaymentsByDueDesc(getPaymentsFromStorage());

    if (payments.length === 0) {
        paymentsTableBody.innerHTML = '<tr><td colspan="8" style="text-align: center; padding: 20px;">No payments recorded yet.</td></tr>';
        return;
    }

    payments.forEach((payment) => {
        const row = document.createElement('tr');

        let statusClass = '';
        if (payment.status === 'Paid') statusClass = 'status-paid';
        else if (payment.status === 'Pending') statusClass = 'status-pending';
        else if (payment.status === 'Overdue') statusClass = 'status-overdue';

        const paidOnDisplay = payment.paidOn ? payment.paidOn : '<span style="color:#9ca3af;">-</span>';
        const isPaid = payment.status === 'Paid';

        const checkBtnHtml = isPaid
            ? `<button class="btn btn-sm btn-warning undo-payment-btn" onclick="window.undoPayment('${payment.id}')" title="Undo Mark as Paid">↩</button>`
            : `<button class="btn btn-sm btn-success check-payment-btn" onclick="window.markPaymentAsPaid('${payment.id}')" title="Mark as Paid">✓</button>`;

        row.innerHTML = `
            <td>${payment.tenant || '-'}</td>
            <td>${payment.room || '-'}</td>
            <td>${payment.type || '-'}</td>
            <td>PHP ${parseFloat(payment.amount || 0).toFixed(2)}</td>
            <td>${payment.dueDate || '-'}</td>
            <td>${paidOnDisplay}</td>
            <td><span class="payment-status ${statusClass}">${payment.status}</span></td>
            <td class="actions">
                <button class="btn btn-sm btn-info view-payment-btn" onclick="window.viewPaymentDetails('${payment.id}')" title="View Details">View</button>
                <button class="btn btn-sm btn-secondary print-payment-btn" onclick="window.printPaymentRecord('${payment.id}')" title="Print Record">Print</button>
                ${checkBtnHtml}
                <button class="btn btn-sm btn-danger delete-payment-btn" onclick="window.deletePayment('${payment.id}')" title="Delete Record">Delete</button>
            </td>
        `;

        paymentsTableBody.appendChild(row);
    });

    if (window.updatePaymentStats) window.updatePaymentStats();
};

window.deletePayment = function (paymentId) {
    const executeDelete = async () => {
        let payments = getPaymentsFromStorage();
        payments = payments.filter((p) => String(p.id) !== String(paymentId));
        setPaymentsToStorage(payments);

        if (window.db) {
            const docId = String(paymentId);
            const deletes = [
                window.db.collection(RENDER_PAYMENTS_COLLECTION).doc(docId).delete().catch(() => { }),
                window.db.collection(RENDER_LEGACY_PAYMENTS_COLLECTION).doc(docId).delete().catch(() => { }),
            ];
            await Promise.all(deletes);
        }

        window.renderPaymentsTable();
        if (window.showNotification) window.showNotification('Payment record deleted.', 'error');
    };

    const runDelete = () => {
        executeDelete().catch((error) => {
            console.error('Delete payment failed:', error);
            if (window.showNotification) window.showNotification('Delete failed. Please try again.', 'error');
        });
    };

    if (window.showGlobalConfirmation) {
        window.showGlobalConfirmation(
            'Delete Payment Record',
            'This will permanently remove this payment record. This action cannot be undone.',
            runDelete
        );
        return;
    }

    if (confirm('This will permanently remove this payment record. Continue?')) {
        runDelete();
    }
};

window.updatePaymentStats = function () {
    const payments = getPaymentsFromStorage();

    const fmt = (value) => `PHP ${value.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const setText = (id, text) => {
        const el = document.getElementById(id);
        if (el) el.textContent = text;
    };

    const paidPayments = payments.filter((p) => p.status === 'Paid');
    const pendingPayments = payments.filter((p) => p.status === 'Pending');
    const overduePayments = payments.filter((p) => p.status === 'Overdue');

    const totalRevenue = paidPayments.reduce((sum, p) => sum + parseFloat(p.amount || 0), 0);
    const pendingAmount = pendingPayments.reduce((sum, p) => sum + parseFloat(p.amount || 0), 0);
    const overdueAmount = overduePayments.reduce((sum, p) => sum + parseFloat(p.amount || 0), 0);

    setText('statTotalRevenue', fmt(totalRevenue));
    setText('statPendingPayments', fmt(pendingAmount));
    setText('statOverdueAmount', fmt(overdueAmount));
    setText('statTotalTransactions', payments.length);

    setText('badgeTotalRevenue', `${paidPayments.length} paid`);
    setText('badgePendingPayments', `${pendingPayments.length} pending`);
    setText('badgeOverdueAmount', `${overduePayments.length} overdue`);
    setText('badgeTotalTransactions', `${payments.length} records`);
};

document.addEventListener('DOMContentLoaded', async () => {
    window.renderPaymentsTable();
    window.updatePaymentStats();

    await hydratePaymentsFromFirestore();
    window.renderPaymentsTable();
    window.updatePaymentStats();
    startPaymentsRealtimeSync();

    window.addEventListener('beforeunload', () => {
        if (typeof unsubscribePaymentsSync === 'function') {
            unsubscribePaymentsSync();
            unsubscribePaymentsSync = null;
        }
    });
});
