/**
 * payment-actions.js
 * Spark-compatible V2 actions:
 *  - Print payment event receipt
 *  - Void payment event (client transaction)
 */

(function () {
    const state = window.QuartoPaymentsV2 = window.QuartoPaymentsV2 || {
        charges: [],
        paymentEvents: [],
        refresh: null,
    };

    const TIME_ZONE = 'Asia/Manila';

    function normalizeText(value) {
        return String(value || '').trim();
    }

    function toNumber(value, fallback = 0) {
        const parsed = Number(String(value ?? '').replace(/,/g, '').trim());
        return Number.isFinite(parsed) ? parsed : fallback;
    }

    function roundMoney(value) {
        return Number(Math.max(0, toNumber(value, 0)).toFixed(2));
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

    function logRecentActivity(entry) {
        window.QuartoState?.pushAdminRecentActivity?.(entry);
    }

    function getCurrentYmdInTimezone(timeZone = TIME_ZONE) {
        const formatter = new Intl.DateTimeFormat('en-CA', {
            timeZone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
        });
        const parts = formatter.formatToParts(new Date());
        const year = parts.find((item) => item.type === 'year')?.value || '1970';
        const month = parts.find((item) => item.type === 'month')?.value || '01';
        const day = parts.find((item) => item.type === 'day')?.value || '01';
        return `${year}-${month}-${day}`;
    }

    function toYmd(value) {
        if (!value) return '';
        if (typeof value === 'object' && typeof value.toDate === 'function') {
            const fromTimestamp = value.toDate();
            if (!Number.isNaN(fromTimestamp.getTime())) {
                return fromTimestamp.toISOString().split('T')[0];
            }
        }
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return '';
        return date.toISOString().split('T')[0];
    }

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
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

    function getStatusClass(status) {
        const normalized = String(status || '').trim().toLowerCase().replace(/\s+/g, '-');
        if (!normalized) return '';
        return `status-${normalized}`;
    }

    function compareYmd(a, b) {
        const left = toYmd(a);
        const right = toYmd(b);
        if (!left && !right) return 0;
        if (!left) return 1;
        if (!right) return -1;
        return left.localeCompare(right);
    }

    function isVoidStatus(status) {
        return normalizeText(status).toLowerCase() === 'voided';
    }

    function normalizeChargeType(value) {
        return normalizeText(value).toLowerCase().replace(/\s+/g, '_');
    }

    function isDownpaymentExempt(tenant) {
        const value = tenant?.downpaymentExempt;
        if (typeof value === 'boolean') return value;
        const lowered = normalizeText(value).toLowerCase();
        return lowered === 'true' || lowered === '1' || lowered === 'yes';
    }

    function deriveChargeStatus({ status, balance, amountDue, amountPaid, dueDate, todayYmd }) {
        const shared = window.QuartoPaymentStatus;
        if (shared?.deriveChargeStatus) {
            return shared.deriveChargeStatus({
                status,
                balance,
                amountDue,
                amountPaid,
                dueDate,
                todayYmd,
                timeZone: TIME_ZONE,
            });
        }

        if (isVoidStatus(status)) return 'Voided';

        const safeDue = toYmd(dueDate);
        const safeToday = toYmd(todayYmd) || getCurrentYmdInTimezone();
        const safeAmountDue = roundMoney(amountDue);
        const safeAmountPaid = roundMoney(amountPaid);
        const safeBalance = roundMoney(balance ?? (safeAmountDue - safeAmountPaid));

        if (safeBalance <= 0) return 'Paid';
        if (safeDue && safeDue < safeToday) return 'Overdue';
        if (safeAmountPaid > 0 && safeAmountPaid < safeAmountDue) return 'Partially Paid';
        return 'Pending';
    }

    function deriveTenantBillingSnapshot(tenant, charges, todayYmd = '') {
        const shared = window.QuartoPaymentStatus;
        if (shared?.deriveTenantBillingSnapshot) {
            return shared.deriveTenantBillingSnapshot(
                tenant || {},
                Array.isArray(charges) ? charges : [],
                todayYmd,
                TIME_ZONE
            );
        }

        const list = Array.isArray(charges) ? charges : [];
        const safeToday = toYmd(todayYmd) || getCurrentYmdInTimezone();
        const downpaymentRequired = !isDownpaymentExempt(tenant);

        const activeCharges = list
            .filter((charge) => !isVoidStatus(charge?.status))
            .map((charge) => {
                const amountDue = roundMoney(charge?.amountDue);
                const amountPaid = roundMoney(charge?.amountPaid);
                const balance = roundMoney(charge?.balance ?? (amountDue - amountPaid));
                const dueDate = toYmd(charge?.dueDate);
                const runtimeStatus = deriveChargeStatus({
                    status: charge?.status,
                    amountDue,
                    amountPaid,
                    balance,
                    dueDate,
                    todayYmd: safeToday,
                });
                return { ...charge, amountDue, amountPaid, balance, dueDate, runtimeStatus };
            });

        const openCharges = activeCharges.filter((charge) => charge.balance > 0);
        const nearestOpenDueDate = [...openCharges]
            .filter((charge) => charge.dueDate)
            .sort((a, b) => compareYmd(a.dueDate, b.dueDate))[0]?.dueDate || '';

        const depositCharges = activeCharges.filter((charge) => normalizeChargeType(charge.chargeType) === 'deposit');
        const openDeposits = depositCharges.filter((charge) => charge.balance > 0);

        let downpaymentState = 'Paid';
        if (!downpaymentRequired) downpaymentState = 'Exempt';
        else if (!depositCharges.length) downpaymentState = 'Missing';
        else if (!openDeposits.length) downpaymentState = 'Paid';
        else if (openDeposits.some((charge) => charge.runtimeStatus === 'Overdue')) downpaymentState = 'Overdue';
        else if (openDeposits.some((charge) => charge.runtimeStatus === 'Partially Paid' || charge.amountPaid > 0)) downpaymentState = 'Partially Paid';
        else downpaymentState = 'Pending';

        let paymentStatus = 'Paid';
        if (openCharges.some((charge) => charge.runtimeStatus === 'Overdue')) paymentStatus = 'Overdue';
        else if (openCharges.some((charge) => charge.runtimeStatus === 'Partially Paid')) paymentStatus = 'Partially Paid';
        else if (openCharges.length > 0) paymentStatus = 'Pending';
        else if (downpaymentRequired && downpaymentState !== 'Paid') {
            if (downpaymentState === 'Overdue') paymentStatus = 'Overdue';
            else if (downpaymentState === 'Partially Paid') paymentStatus = 'Partially Paid';
            else paymentStatus = 'Pending';
        }

        return {
            paymentStatus,
            downpaymentState,
            nextDueDate: nearestOpenDueDate,
        };
    }

    function buildManagedTenantStatusPayload(tenantUid, billingSnapshot, actorUid, extra = {}) {
        const status = normalizeText(billingSnapshot?.paymentStatus || billingSnapshot?.status) || 'Pending';
        return {
            uid: normalizeText(tenantUid),
            status,
            paymentStatus: status,
            downpaymentState: normalizeText(billingSnapshot?.downpaymentState),
            nextDueDate: toYmd(billingSnapshot?.nextDueDate || billingSnapshot?.nearestOpenDueDate),
            updatedAt: getServerTimestampValue(),
            updatedBy: normalizeText(actorUid),
            ...extra,
        };
    }

    function getServerTimestampValue() {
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
        console.log(String(message || 'Action completed.'));
    }

    function getErrorMessage(error) {
        const code = normalizeText(error?.code);
        const message = normalizeText(error?.message) || 'Unknown error';
        const details = (() => {
            const raw = error?.details;
            if (typeof raw === 'string') return raw.trim();
            if (raw == null) return '';
            try {
                return JSON.stringify(raw);
            } catch (_) {
                return '';
            }
        })();

        const merged = details ? `${message} | details: ${details}` : message;
        return code ? `${code}: ${merged}` : merged;
    }

    async function requireAdminActor() {
        if (!window.auth || !window.db) {
            throw new Error('Firebase is not initialized.');
        }

        const actorUid = normalizeText(window.auth.currentUser?.uid);
        if (!actorUid) throw new Error('You must be signed in as admin.');

        const adminSnap = await window.db.collection('admins').doc(actorUid).get();
        if (!adminSnap.exists) throw new Error('Admin access required.');
        return actorUid;
    }

    function findPaymentEvent(paymentId) {
        return (state.paymentEvents || []).find((event) => String(event.id) === String(paymentId));
    }

    function getChargeLookup() {
        const lookup = new Map();
        (state.charges || []).forEach((charge) => {
            lookup.set(String(charge.id), charge);
        });
        return lookup;
    }

    async function voidPaymentClient(paymentId, reason) {
        if (!window.db) throw new Error('Firestore is not initialized.');
        const actorUid = await requireAdminActor();
        const todayYmd = getCurrentYmdInTimezone();
        const paymentRef = window.db.collection('payments').doc(String(paymentId));

        const paymentPreSnap = await paymentRef.get();
        if (!paymentPreSnap.exists) throw new Error('Payment record not found.');
        const paymentPre = paymentPreSnap.data() || {};
        const tenantUidPre = normalizeText(paymentPre.tenantUid);
        if (!tenantUidPre) throw new Error('Payment record is missing tenantUid.');

        const tenantChargeRefSnap = await window.db.collection('charges')
            .where('tenantUid', '==', tenantUidPre)
            .orderBy('createdAt', 'desc')
            .limit(20)
            .get();
        const tenantChargeIds = tenantChargeRefSnap.docs.map((doc) => String(doc.id));

        const managedRefSnap = await window.db.collection('managed_tenants').where('uid', '==', tenantUidPre).limit(5).get();
        const managedDocs = managedRefSnap.docs.map((doc) => ({ _docId: doc.id, ...(doc.data() || {}) }));
        const managedDocIds = managedDocs.map((doc) => String(doc._docId));
        const statusTenantProfile = managedDocs[0] || {};

        let resultPayload = null;

        await window.db.runTransaction(async (tx) => {
            const paymentSnap = await tx.get(paymentRef);
            if (!paymentSnap.exists) throw new Error('Payment record not found.');

            const payment = paymentSnap.data() || {};
            if (normalizeText(payment.status).toLowerCase() === 'voided') {
                resultPayload = { paymentId, alreadyVoided: true };
                return;
            }

            const tenantUid = normalizeText(payment.tenantUid);
            if (!tenantUid) throw new Error('Payment record is missing tenantUid.');
            if (tenantUid !== tenantUidPre) {
                throw new Error('Payment tenant mismatch detected. Please retry.');
            }

            const allocations = Array.isArray(payment.allocations) ? payment.allocations : [];
            const allocationRefs = allocations
                .map((allocation) => ({
                    chargeId: normalizeText(allocation?.chargeId),
                    appliedAmount: roundMoney(allocation?.appliedAmount),
                }))
                .filter((allocation) => allocation.chargeId && allocation.appliedAmount > 0);

            const allChargeIds = new Set([
                ...tenantChargeIds.map((id) => String(id)),
                ...allocationRefs.map((allocation) => String(allocation.chargeId)),
            ]);
            const chargeSnapshotsById = new Map();
            for (const chargeId of allChargeIds) {
                const chargeRef = window.db.collection('charges').doc(chargeId);
                const chargeSnap = await tx.get(chargeRef);
                if (!chargeSnap.exists) continue;
                chargeSnapshotsById.set(chargeId, {
                    ref: chargeRef,
                    data: chargeSnap.data() || {},
                });
            }

            const chargeWrites = [];
            const nextChargesById = new Map();

            for (const allocation of allocationRefs) {
                const snapshotRow = chargeSnapshotsById.get(String(allocation.chargeId));
                if (!snapshotRow) continue;

                const charge = snapshotRow.data || {};
                if (isVoidStatus(charge.status)) continue;

                const amountDue = roundMoney(charge.amountDue);
                const amountPaid = roundMoney(charge.amountPaid);
                const nextAmountPaid = roundMoney(Math.max(0, amountPaid - allocation.appliedAmount));
                const nextBalance = roundMoney(Math.max(0, amountDue - nextAmountPaid));
                const nextStatus = deriveChargeStatus({
                    status: charge.status,
                    amountDue,
                    amountPaid: nextAmountPaid,
                    balance: nextBalance,
                    dueDate: charge.dueDate,
                    todayYmd,
                });

                chargeWrites.push({
                    ref: snapshotRow.ref,
                    payload: {
                        amountPaid: nextAmountPaid,
                        balance: nextBalance,
                        status: nextStatus,
                        updatedAt: getServerTimestampValue(),
                        updatedBy: actorUid,
                    },
                });

                nextChargesById.set(String(snapshotRow.ref.id), {
                    id: snapshotRow.ref.id,
                    ...charge,
                    amountDue,
                    amountPaid: nextAmountPaid,
                    balance: nextBalance,
                    status: nextStatus,
                });
            }

            for (const [chargeId, snapshotRow] of chargeSnapshotsById.entries()) {
                if (nextChargesById.has(chargeId)) continue;
                nextChargesById.set(chargeId, {
                    id: chargeId,
                    ...(snapshotRow.data || {}),
                });
            }

            const billingSnapshot = deriveTenantBillingSnapshot(statusTenantProfile, [...nextChargesById.values()], todayYmd);
            const tenantStatus = billingSnapshot.paymentStatus || 'Pending';
            const statusPayload = buildManagedTenantStatusPayload(tenantUid, billingSnapshot, actorUid, {
                downpaymentExempt: Boolean(isDownpaymentExempt(statusTenantProfile)),
            });

            chargeWrites.forEach(({ ref, payload }) => {
                tx.set(ref, payload, { merge: true });
            });

            if (managedDocIds.length === 0) {
                tx.set(window.db.collection('managed_tenants').doc(tenantUid), statusPayload, { merge: true });
            } else {
                managedDocIds.forEach((docId) => {
                    const ref = window.db.collection('managed_tenants').doc(String(docId));
                    tx.set(ref, statusPayload, { merge: true });
                });
            }

            const before = {
                id: paymentId,
                status: payment.status || 'Posted',
                totalAmount: toNumber(payment.totalAmount, 0),
                paidOn: toYmd(payment.paidOn),
                allocations: allocationRefs,
            };

            tx.set(paymentRef, {
                status: 'Voided',
                voidReason: reason,
                voidedAt: getServerTimestampValue(),
                voidedBy: actorUid,
                updatedAt: getServerTimestampValue(),
                updatedBy: actorUid,
            }, { merge: true });

            const auditRef = window.db.collection('payment_audit').doc();
            tx.set(auditRef, {
                id: auditRef.id,
                action: 'VOID_PAYMENT',
                entityType: 'payment',
                entityId: String(paymentId),
                tenantUid,
                actorUid,
                reason,
                before,
                after: {
                    ...before,
                    status: 'Voided',
                    voidReason: reason,
                },
                createdAt: getServerTimestampValue(),
            });

            resultPayload = {
                paymentId,
                alreadyVoided: false,
                tenantUid,
                tenantStatus,
            };
        });

        return {
            ok: true,
            ...resultPayload,
        };
    }

    async function callVoidPayment(paymentId, reason) {
        return voidPaymentClient(paymentId, reason);
    }

    window.getPaymentStatusClass = getStatusClass;
    window.formatPaymentCurrency = formatCurrency;

    window.voidPaymentEvent = function (paymentId) {
        const payment = findPaymentEvent(paymentId);
        if (!payment) {
            notify('Payment event not found.', 'error');
            return;
        }

        if (normalizeText(payment.status).toLowerCase() === 'voided') {
            notify('Payment is already voided.', 'info');
            return;
        }

        const modal = new Modal({
            title: 'Void Payment Event',
            content: `
                <div style="display:grid; gap:12px;">
                    <p style="margin:0; color:#374151;">Please provide a reason for voiding this payment.</p>
                    <textarea id="voidPaymentReason" rows="4" placeholder="Reason is required" style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;"></textarea>
                </div>
            `,
            width: 'small',
            confirmText: 'Void Payment',
            cancelText: 'Cancel',
            onConfirm: async () => {
                const reasonEl = document.getElementById('voidPaymentReason');
                const reason = normalizeText(reasonEl?.value);
                if (!reason) {
                    notify('A void reason is required.', 'error');
                    return;
                }

                const confirmBtn = modal.overlay?.querySelector('.confirm-action');
                if (confirmBtn) {
                    confirmBtn.disabled = true;
                    confirmBtn.textContent = 'Voiding...';
                }

                try {
                    await callVoidPayment(paymentId, reason);
                    logRecentActivity({
                        type: 'payment_voided',
                        icon: '↩️',
                        text: `Voided payment for ${normalizeText(payment.tenantName || 'Tenant')} (${formatCurrency(payment.totalAmount)})`,
                    });
                    modal.close();
                    notify('Payment voided successfully.', 'success');
                    if (typeof state.refresh === 'function') {
                        await state.refresh();
                    }
                } catch (error) {
                    console.error('Void payment client flow failed:', error);
                    notify(`Failed to void payment: ${getErrorMessage(error)}`, 'error');
                } finally {
                    if (confirmBtn) {
                        confirmBtn.disabled = false;
                        confirmBtn.textContent = 'Void Payment';
                    }
                }
            }
        });

        modal.open();
    };

    window.printPaymentEventReceipt = async function (paymentId) {
        const payment = findPaymentEvent(paymentId);
        if (!payment) {
            notify('Payment event not found.', 'error');
            return;
        }

        const propertyInfo = await getPropertyInfoForReceipt();
        const propertyName = normalizeText(propertyInfo?.propertyName) || 'Boarding House';
        const propertyAddress = normalizeText(propertyInfo?.address);

        const chargeLookup = getChargeLookup();
        const allocations = Array.isArray(payment.allocations) ? payment.allocations : [];
        const allocationRows = allocations.map((allocation, index) => {
            const charge = chargeLookup.get(String(allocation.chargeId));
            const period = charge?.billingPeriod || 'N/A';
            const type = charge?.chargeType || 'N/A';
            return `
                <tr>
                    <td style="padding:8px 10px; border-bottom:1px solid #e5e7eb;">${index + 1}</td>
                    <td style="padding:8px 10px; border-bottom:1px solid #e5e7eb;">${escapeHtml(type)}</td>
                    <td style="padding:8px 10px; border-bottom:1px solid #e5e7eb;">${escapeHtml(period)}</td>
                    <td style="padding:8px 10px; border-bottom:1px solid #e5e7eb; text-align:right;">${formatCurrency(allocation.appliedAmount)}</td>
                </tr>
            `;
        }).join('');

        const status = String(payment.status || 'Posted');
        const printedOn = new Date().toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' });
        const paidOn = toYmd(payment.paidOn) || 'N/A';
        const tenantName = escapeHtml(payment.tenantName || payment.tenant || 'N/A');
        const tenantRoom = normalizeText(payment.room) || 'N/A';
        const roomReassignmentNote = normalizeText(payment.roomReassignmentNote);

        const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Payment Receipt - ${tenantName}</title>
<style>
body { font-family: Arial, sans-serif; color: #0f172a; padding: 24px; }
.header { display:flex; justify-content:space-between; margin-bottom: 18px; }
.brand { display: flex; flex-direction: column; gap: 2px; }
.property-name { font-size: 14px; font-weight: 700; }
.property-address { font-size: 12px; color: #475569; max-width: 340px; }
.header-right { text-align: right; }
.title { font-size: 20px; font-weight: 700; }
.meta { font-size: 12px; color: #475569; }
.grid { display:grid; grid-template-columns: 1fr 1fr; gap: 8px 20px; margin-bottom: 16px; }
.label { font-size: 12px; color: #64748b; }
.value { font-weight: 600; }
.room-note { font-size: 12px; color: #64748b; margin-top: 4px; line-height: 1.4; }
table { width:100%; border-collapse: collapse; font-size: 13px; }
thead { background:#0f4c75; color:#fff; }
th { text-align:left; padding:8px 10px; }
.summary { margin-top: 16px; display:flex; justify-content:flex-end; }
.summary-box { background:#f1f5f9; border-radius:8px; padding:10px 14px; min-width:220px; }
.summary-row { display:flex; justify-content:space-between; font-size:13px; margin: 4px 0; }
.summary-row.total { font-size:15px; font-weight:700; }
</style>
</head>
<body>
<div class="header">
    <div class="brand">
        <div class="property-name">${escapeHtml(propertyName)}</div>
        ${propertyAddress ? `<div class="property-address">${escapeHtml(propertyAddress)}</div>` : ''}
    </div>
    <div class="header-right">
        <div class="title">Payment Receipt</div>
        <div class="meta">Printed: ${escapeHtml(printedOn)}</div>
    </div>
</div>
<div class="grid">
    <div><div class="label">Payment ID</div><div class="value">${escapeHtml(payment.id)}</div></div>
    <div><div class="label">Status</div><div class="value">${escapeHtml(status)}</div></div>
    <div><div class="label">Tenant</div><div class="value">${tenantName}</div></div>
    <div><div class="label">Paid On</div><div class="value">${escapeHtml(paidOn)}</div></div>
    <div><div class="label">Room</div><div class="value">${escapeHtml(tenantRoom)}</div>${roomReassignmentNote ? `<div class="room-note">${escapeHtml(roomReassignmentNote)}</div>` : ''}</div>
    <div><div class="label">Method</div><div class="value">${escapeHtml(payment.method || 'N/A')}</div></div>
    <div><div class="label">Reference Number</div><div class="value">${escapeHtml(payment.referenceNumber || 'N/A')}</div></div>
</div>
<table>
    <thead>
        <tr>
            <th>#</th>
            <th>Charge Type</th>
            <th>Billing Period</th>
            <th style="text-align:right;">Applied Amount</th>
        </tr>
    </thead>
    <tbody>
        ${allocationRows || '<tr><td colspan="4" style="padding:10px;">No allocations recorded.</td></tr>'}
    </tbody>
</table>
<div class="summary">
    <div class="summary-box">
        <div class="summary-row"><span>Total Received</span><span>${formatCurrency(payment.totalAmount || 0)}</span></div>
        <div class="summary-row"><span>Allocated</span><span>${formatCurrency(payment.allocatedAmount || 0)}</span></div>
        <div class="summary-row total"><span>Unapplied</span><span>${formatCurrency(payment.unappliedAmount || 0)}</span></div>
    </div>
</div>
<script>window.onload = function() { window.print(); };<\/script>
</body>
</html>`;

        const printWindow = window.open('', '_blank', 'width=900,height=700');
        if (!printWindow) return;
        printWindow.document.write(html);
        printWindow.document.close();
    };
})();
