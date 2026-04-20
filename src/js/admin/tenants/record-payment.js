/**
 * record-payment.js
 * Simplified record payment modal for tenant context.
 * Writes a flat payment doc to managed_payments.
 */

(function () {
    function normalizeText(value) {
        return String(value || '').trim();
    }

    function normalizeEmail(value) {
        return String(value || '').trim().toLowerCase();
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

    function getDeleteFieldValue() {
        if (typeof firebase !== 'undefined' && firebase?.firestore?.FieldValue?.delete) {
            return firebase.firestore.FieldValue.delete();
        }
        return null;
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

    function composeTenantName(record, fallback = 'Tenant') {
        const firstName = normalizeText(record?.firstName);
        const lastName = normalizeText(record?.lastName);
        const fromParts = [firstName, lastName].filter(Boolean).join(' ').trim();
        return fromParts || normalizeText(record?.fullName || record?.tenantName || record?.name) || fallback;
    }

    function getRoomReceiptHelper() {
        return window.QuartoRoomReceiptTransition || null;
    }

    async function resolveManagedTenantDocRefs(tenantUid) {
        if (!tenantUid || !window.db?.collection) return [];

        try {
            const snap = await window.db.collection('managed_tenants')
                .where('uid', '==', tenantUid)
                .limit(5)
                .get();

            return snap.docs.map((doc) => doc.ref);
        } catch (error) {
            console.warn('Failed to resolve managed tenant refs for tenant-side payment entry:', error);
            return [];
        }
    }

    async function resolveTenantPaymentSnapshot(tenantUid, fallback = {}) {
        if (!tenantUid || !window.db?.collection) {
            throw new Error('Tenant UID is required.');
        }

        const tenantRef = window.db.collection('tenants').doc(tenantUid);
        const managedRefs = await resolveManagedTenantDocRefs(tenantUid);

        let tenantData = {};
        let managedData = {};

        try {
            const [tenantSnap, managedSnaps] = await Promise.all([
                tenantRef.get(),
                Promise.all(managedRefs.map((ref) => ref.get())),
            ]);

            tenantData = tenantSnap.exists ? (tenantSnap.data() || {}) : {};
            managedData = managedSnaps.find((snap) => snap?.exists)?.data() || {};
            const merged = {
                ...managedData,
                ...tenantData,
                uid: tenantUid,
            };
            const existingManagedRefs = managedRefs.filter((ref, index) => managedSnaps[index]?.exists && ref);
            const helper = getRoomReceiptHelper();

            return {
                tenantRef: tenantSnap.exists ? tenantRef : null,
                managedRefs: existingManagedRefs,
                tenantName: composeTenantName(merged, normalizeText(fallback.tenantName) || 'Tenant'),
                tenantEmail: normalizeEmail(merged.email || fallback.tenantEmail),
                liveRoom: normalizeText(merged.room || merged.roomNumber || fallback.room),
                transition: typeof helper?.normalizeTransition === 'function'
                    ? helper.normalizeTransition(tenantData?.roomReceiptTransition || managedData?.roomReceiptTransition)
                    : (tenantData?.roomReceiptTransition || managedData?.roomReceiptTransition || null),
            };
        } catch (error) {
            console.warn('Failed to load tenant payment snapshot for record-payment modal:', error);
            throw new Error('Could not load the latest tenant room assignment. Please try again.');
        }
    }

    async function createManagedPaymentEntry(payload = {}) {
        if (!window.db?.collection) {
            throw new Error('Firestore is not initialized.');
        }

        const tenantUid = normalizeText(payload?.tenantUid);
        if (!tenantUid) {
            throw new Error('Tenant UID is required.');
        }

        const helper = getRoomReceiptHelper();
        const tenantSnapshot = await resolveTenantPaymentSnapshot(tenantUid, payload);
        const roomSnapshot = typeof helper?.buildPaymentRoomSnapshot === 'function'
            ? helper.buildPaymentRoomSnapshot({
                paymentType: payload?.type,
                liveRoom: tenantSnapshot.liveRoom,
                transition: tenantSnapshot.transition,
            })
            : {
                room: tenantSnapshot.liveRoom,
                roomReassignmentFrom: '',
                roomReassignmentNote: '',
                consumeTransition: false,
            };

        const docRef = window.db.collection('managed_payments').doc();
        const batch = window.db.batch();

        batch.set(docRef, {
            id: docRef.id,
            tenantUid,
            tenantName: normalizeText(tenantSnapshot.tenantName),
            tenantEmail: normalizeEmail(tenantSnapshot.tenantEmail),
            room: normalizeText(roomSnapshot.room),
            roomReassignmentFrom: normalizeText(roomSnapshot.roomReassignmentFrom),
            roomReassignmentNote: normalizeText(roomSnapshot.roomReassignmentNote),
            type: normalizeText(payload?.type) || 'Monthly Rent',
            amount: roundMoney(payload?.amount),
            dueDate: normalizeText(payload?.dueDate),
            paidOn: normalizeText(payload?.paidOn),
            status: normalizeText(payload?.status) || 'Pending',
            method: normalizeText(payload?.method) || 'Cash',
            referenceNumber: normalizeText(payload?.referenceNumber),
            notes: normalizeText(payload?.notes),
            createdAt: getServerTimestamp(),
            updatedAt: getServerTimestamp(),
        }, { merge: false });

        if (roomSnapshot.consumeTransition) {
            const clearedTransitionValue = getDeleteFieldValue();
            const clearPayload = clearedTransitionValue === null
                ? { roomReceiptTransition: null }
                : { roomReceiptTransition: clearedTransitionValue };

            if (tenantSnapshot.tenantRef) {
                batch.set(tenantSnapshot.tenantRef, clearPayload, { merge: true });
            }
            tenantSnapshot.managedRefs.forEach((ref) => {
                batch.set(ref, clearPayload, { merge: true });
            });
        }

        await batch.commit();
        return {
            id: docRef.id,
            tenantUid,
            tenantName: normalizeText(tenantSnapshot.tenantName),
            tenantEmail: normalizeEmail(tenantSnapshot.tenantEmail),
            room: normalizeText(roomSnapshot.room),
            roomReassignmentFrom: normalizeText(roomSnapshot.roomReassignmentFrom),
            roomReassignmentNote: normalizeText(roomSnapshot.roomReassignmentNote),
            type: normalizeText(payload?.type) || 'Monthly Rent',
            amount: roundMoney(payload?.amount),
            dueDate: normalizeText(payload?.dueDate),
            paidOn: normalizeText(payload?.paidOn),
            status: normalizeText(payload?.status) || 'Pending',
            method: normalizeText(payload?.method) || 'Cash',
            referenceNumber: normalizeText(payload?.referenceNumber),
            notes: normalizeText(payload?.notes),
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
    }

    window.showRecordPaymentModal = function (tenantData) {
        const tenantUid = normalizeText(tenantData?.uid);
        if (!tenantUid) {
            notify('Tenant account information is incomplete.', 'error');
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
                            <input type="number" id="tenantPaymentAmount" min="0" step="0.01" inputmode="decimal" data-nonnegative="1" required style="width:100%; border:1px solid #d1d5db; border-radius:8px; padding:10px;" />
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
                    const today = getCurrentYmd();

                    const createdPayment = await createManagedPaymentEntry({
                        tenantUid,
                        tenantName: normalizeText(tenantName),
                        tenantEmail: normalizeText(tenantData?.email) || '',
                        room,
                        type,
                        amount,
                        dueDate: dueDate || today,
                        paidOn: today,
                        status: 'Paid',
                        method,
                        referenceNumber: '',
                        notes,
                    });

                    modal.close();
                    const auditEntry = {
                        action: 'payment_recorded',
                        icon: '💵',
                        summaryText: `Recorded payment for ${normalizeText(tenantName)} (${formatCurrency(roundMoney(amount))})`,
                        details: `Recorded a ${type} payment via ${method}.`,
                        targetType: 'payment',
                        targetId: createdPayment?.id || '',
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

                    if (typeof window.injectAdminPaymentLocally === 'function' && createdPayment) {
                        window.injectAdminPaymentLocally(createdPayment);
                    }
                    if (typeof window.injectTenantPaymentChargeLocally === 'function' && createdPayment) {
                        window.injectTenantPaymentChargeLocally(createdPayment);
                    }
                } catch (error) {
                    console.error('Record payment failed:', error);
                    const safeMessage = typeof window.getFriendlyErrorMessage === 'function'
                        ? window.getFriendlyErrorMessage(error, 'Failed to post payment. Please try again.')
                        : 'Failed to post payment. Please try again.';
                    notify(safeMessage, 'error');
                } finally {
                    if (confirmBtn) { confirmBtn.disabled = false; confirmBtn.textContent = 'Post Payment'; }
                }
            },
        });

        modal.open();
    };
})();
