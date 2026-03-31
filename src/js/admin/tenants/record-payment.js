/**
 * record-payment.js
 * Simplified record payment modal for tenant context.
 * Writes a flat payment doc to managed_payments.
 */

(function () {
    function normalizeText(value) {
        return String(value || '').trim();
    }

    function notify(message, type = 'success') {
        if (typeof window.showNotification === 'function') {
            window.showNotification(message, type);
            return;
        }
        console.log(String(message || 'Action completed.'));
    }

    function getCurrentYmd() {
        const formatter = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Manila',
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

    function getServerTimestamp() {
        if (typeof firebase !== 'undefined' && firebase?.firestore?.FieldValue?.serverTimestamp) {
            return firebase.firestore.FieldValue.serverTimestamp();
        }
        return new Date().toISOString();
    }

    function roundMoney(value) {
        const parsed = Number(String(value ?? '').replace(/,/g, '').trim());
        return Number(Math.max(0, Number.isFinite(parsed) ? parsed : 0).toFixed(2));
    }

    function formatCurrency(value) {
        return Number(value || 0).toLocaleString('en-PH', {
            style: 'currency',
            currency: 'PHP',
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
        });
    }

    window.showRecordPaymentModal = function (tenantData) {
        const tenantUid = normalizeText(tenantData?.uid);
        if (!tenantUid) {
            notify('Tenant UID is required before recording payments.', 'error');
            return;
        }

        const tenantName = [tenantData?.firstName, tenantData?.lastName].filter(Boolean).join(' ') || tenantData?.fullName || 'Tenant';
        const room = normalizeText(tenantData?.room);

        const modal = new Modal({
            title: 'Record Payment',
            width: 'medium',
            content: `
                <form id="tenantRecordPaymentForm" autocomplete="off" style="display:grid; gap:12px;">
                    <div>
                        <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Tenant</label>
                        <input type="text" value="${tenantName}" readonly class="input-readonly" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px; background:#f8fafc;" />
                    </div>
                    <div style="display:grid; grid-template-columns: 1fr 1fr; gap:10px;">
                        <div>
                            <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Amount</label>
                            <input type="number" id="tenantPaymentAmount" min="0.01" step="0.01" required style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                        </div>
                        <div>
                            <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Due Date</label>
                            <input type="date" id="tenantPaymentDueDate" value="${getCurrentYmd()}" required style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
                        </div>
                    </div>
                    <div style="display:grid; grid-template-columns: 1fr 1fr; gap:10px;">
                        <div>
                            <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Method</label>
                            <select id="tenantPaymentMethod" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;">
                                <option value="Cash">Cash</option>
                                <option value="GCash">GCash</option>
                                <option value="Bank">Bank</option>
                                <option value="Other">Other</option>
                            </select>
                        </div>
                        <div>
                            <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Type</label>
                            <select id="tenantPaymentType" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;">
                                <option value="Monthly Rent">Monthly Rent</option>
                                <option value="Deposit">Deposit</option>
                                <option value="Utilities">Utilities</option>
                                <option value="Other">Other</option>
                            </select>
                        </div>
                    </div>
                    <div>
                        <label style="display:block; font-size:12px; color:#64748b; margin-bottom:6px;">Notes</label>
                        <textarea id="tenantPaymentNotes" rows="3" placeholder="Optional" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;"></textarea>
                    </div>
                </form>
            `,
            confirmText: 'Post Payment',
            cancelText: 'Cancel',
            onConfirm: async () => {
                const amount = Number(document.getElementById('tenantPaymentAmount')?.value || 0);
                const dueDate = normalizeText(document.getElementById('tenantPaymentDueDate')?.value);
                const method = normalizeText(document.getElementById('tenantPaymentMethod')?.value) || 'Cash';
                const type = normalizeText(document.getElementById('tenantPaymentType')?.value) || 'Monthly Rent';
                const notes = normalizeText(document.getElementById('tenantPaymentNotes')?.value);

                if (!Number.isFinite(amount) || amount <= 0) {
                    notify('Amount must be greater than zero.', 'error');
                    return;
                }

                const confirmBtn = modal.overlay?.querySelector('.confirm-action');
                if (confirmBtn) { confirmBtn.disabled = true; confirmBtn.textContent = 'Posting...'; }

                try {
                    const docRef = window.db.collection('managed_payments').doc();
                    const today = getCurrentYmd();

                    await docRef.set({
                        id: docRef.id,
                        tenantUid,
                        tenantName: normalizeText(tenantName),
                        tenantEmail: normalizeText(tenantData?.email) || '',
                        room,
                        type,
                        amount: roundMoney(amount),
                        dueDate: dueDate || today,
                        paidOn: today,
                        status: 'Paid',
                        method,
                        referenceNumber: '',
                        notes,
                        createdAt: getServerTimestamp(),
                        updatedAt: getServerTimestamp(),
                    });

                    modal.close();
                    const auditEntry = {
                        action: 'payment_recorded',
                        icon: '💵',
                        summaryText: `Recorded payment for ${normalizeText(tenantName)} (${formatCurrency(roundMoney(amount))})`,
                        details: `Recorded a ${type} payment via ${method}.`,
                        targetType: 'payment',
                        targetId: docRef.id,
                        targetLabel: normalizeText(tenantName) || 'Tenant Payment',
                        before: null,
                        after: {
                            amount: roundMoney(amount),
                            dueDate: dueDate || today,
                            method,
                            type,
                            notes,
                            tenantUid,
                        },
                    };
                    if (typeof window.QuartoState?.recordAuditLog === 'function') {
                        window.QuartoState.recordAuditLog(auditEntry);
                    } else {
                        window.QuartoState?.pushAdminRecentActivity?.(auditEntry);
                    }
                    notify('Payment posted successfully.', 'success');

                    // Update tenant status
                    try {
                        const snap = await window.db.collection('managed_tenants')
                            .where('uid', '==', tenantUid).limit(5).get();
                        const statusPayload = {
                            status: 'Paid',
                            paymentStatus: 'Paid',
                            updatedAt: getServerTimestamp(),
                        };
                        if (snap.empty) {
                            await window.db.collection('managed_tenants').doc(tenantUid).set(statusPayload, { merge: true });
                        } else {
                            await Promise.all(snap.docs.map((doc) => doc.ref.set(statusPayload, { merge: true })));
                        }
                    } catch (_) { /* status update is best-effort */ }

                    if (typeof window.refreshPayments === 'function') {
                        await window.refreshPayments();
                    } else if (typeof window.refreshPaymentsV2 === 'function') {
                        await window.refreshPaymentsV2();
                    }
                } catch (error) {
                    console.error('Record payment failed:', error);
                    notify('Failed to post payment: ' + (error.message || 'Unknown error'), 'error');
                } finally {
                    if (confirmBtn) { confirmBtn.disabled = false; confirmBtn.textContent = 'Post Payment'; }
                }
            },
        });

        modal.open();
    };
})();
