/**
 * render-payments.js
 * Renders the payments table in payments.html.
 */

window.renderPaymentsTable = function () {
    const paymentsTableBody = document.getElementById('paymentsTableBody');
    if (!paymentsTableBody) {
        console.error('paymentsTableBody not found.');
        return;
    }

    paymentsTableBody.innerHTML = ''; // Clear existing rows

    const payments = JSON.parse(localStorage.getItem('quarto_payments')) || [];

    if (payments.length === 0) {
        paymentsTableBody.innerHTML = '<tr><td colspan="7" style="text-align: center; padding: 20px;">No payments recorded yet.</td></tr>';
        return;
    }

    // Sort payments by ID in descending order (newest first)
    payments.sort((a, b) => b.id - a.id);

    payments.forEach(payment => {
        const row = document.createElement('tr');

        // Determine status class for styling
        let statusClass = '';
        if (payment.status === 'Paid') {
            statusClass = 'status-paid';
        } else if (payment.status === 'Pending') {
            statusClass = 'status-pending';
        } else if (payment.status === 'Overdue') {
            statusClass = 'status-overdue';
        }

        row.innerHTML = `
            <td>${payment.tenant}</td>
            <td>${payment.room}</td>
            <td>${payment.type}</td>
            <td>₱${payment.amount ? payment.amount.toFixed(2) : '0.00'}</td>
            <td>${payment.dueDate}</td>
            <td>${payment.paidOn}</td>
            <td><span class="payment-status ${statusClass}">${payment.status}</span></td>
            <td class="actions">
                <button class="btn btn-sm btn-info view-payment-btn" data-id="${payment.id}" title="View Payment">👁️</button>
                <button class="btn btn-sm btn-secondary print-payment-btn" data-id="${payment.id}" title="Print Receipt">🖨️</button>
                <button class="btn btn-sm btn-success check-payment-btn" data-id="${payment.id}" title="Mark as Paid">✅</button>
                <button class="btn btn-sm btn-danger delete-payment-btn" data-id="${payment.id}" title="Delete Payment">🗑️</button>
            </td>
        `;
        paymentsTableBody.appendChild(row);
    });
};

// Function to delete a payment
window.deletePayment = function (buttonElement) {
    const paymentId = buttonElement.dataset.id;
    if (window.showGlobalConfirmation) {
        window.showGlobalConfirmation(
            'Delete Payment',
            `Are you sure you want to delete this payment? This action cannot be undone.`,
            () => {
                let payments = JSON.parse(localStorage.getItem('quarto_payments')) || [];
                payments = payments.filter(p => p.id != paymentId);
                localStorage.setItem('quarto_payments', JSON.stringify(payments));

                window.renderPaymentsTable(); // Re-render the table
                if (window.showNotification) {
                    window.showNotification(`Payment deleted successfully!`, 'error');
                }
            }
        );
    } else {
        if (confirm(`Are you sure you want to delete this payment? This action cannot be undone.`)) {
            let payments = JSON.parse(localStorage.getItem('quarto_payments')) || [];
            payments = payments.filter(p => p.id != paymentId);
            localStorage.setItem('quarto_payments', JSON.stringify(payments));

            window.renderPaymentsTable(); // Re-render the table
        }
    }
};

// Function to clear all payments from localStorage
window.clearAllPayments = function () {
    if (window.showGlobalConfirmation) {
        window.showGlobalConfirmation(
            'Clear All Payments',
            `Are you sure you want to delete ALL payments? This action cannot be undone.`,
            () => {
                localStorage.removeItem('quarto_payments');
                window.renderPaymentsTable(); // Re-render the table
                if (window.showNotification) {
                    window.showNotification(`All payments cleared!`, 'error');
                }
            }
        );
    } else {
        if (confirm(`Are you sure you want to delete ALL payments? This action cannot be undone.`)) {
            localStorage.removeItem('quarto_payments');
            window.renderPaymentsTable(); // Re-render the table
        }
    }
};


document.addEventListener('DOMContentLoaded', () => {
    window.renderPaymentsTable();
});

