/**
 * delete-tenant.js
 * Delete tenant with custom confirmation modal.
 */

const tenantDeleteState = window.QuartoState || null;
const PENDING_COLLECTIONS = ['pendingApplication', 'pendingApprovals', 'pendingApproval'];

function escapeDeleteText(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/\"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function normalizeDeleteEmail(value) {
    if (tenantDeleteState?.normalizeEmail) {
        return tenantDeleteState.normalizeEmail(value);
    }
    return String(value || '').trim().toLowerCase();
}

function uniqueNonEmpty(values) {
    return [...new Set((values || []).map((value) => String(value || '').trim()).filter(Boolean))];
}

function getCallableErrorMessage(error) {
    const code = String(error?.code || '').trim();
    const message = String(error?.message || '').trim() || 'Unknown error';
    let details = '';

    try {
        const raw = error?.details;
        if (typeof raw === 'string') {
            details = raw.trim();
        } else if (raw != null) {
            details = JSON.stringify(raw);
        }
    } catch (_) {
        details = '';
    }

    const merged = details ? `${message} | details: ${details}` : message;
    return code ? `${code}: ${merged}` : merged;
}

async function deleteTenantCascadeViaFunction(tenantData) {
    if (!window.functions) {
        throw new Error('Cloud Functions is not initialized.');
    }

    const callable = window.functions.httpsCallable('deleteTenantCascade');
    const payload = {
        tenantId: String(tenantData?.id || '').trim(),
        uid: String(tenantData?.uid || '').trim(),
        email: normalizeDeleteEmail(tenantData?.email),
        managedTenantDocId: String(tenantData?._docId || '').trim(),
        requireAuthDeletion: true
    };

    const response = await callable(payload);
    const data = response?.data || {};

    if (data?.authDeleted !== true) {
        const reason = String(data?.authDeleteError || '').trim();
        throw new Error(reason ? `Authentication deletion failed: ${reason}` : 'Authentication deletion could not be confirmed.');
    }

    return data;
}

async function addQueryRefs(targetMap, collectionName, field, values) {
    if (!window.db) return;

    for (const value of values) {
        if (value === null || value === undefined || value === '') continue;
        try {
            const snap = await window.db.collection(collectionName).where(field, '==', value).get();
            snap.docs.forEach((doc) => {
                targetMap.set(doc.ref.path, doc.ref);
            });
        } catch (error) {
            console.warn(`Could not query ${collectionName} by ${field}=${value}:`, error);
        }
    }
}

async function deleteTenantDataDirectFallback(tenantData) {
    if (!window.db) {
        throw new Error('Firestore is not initialized.');
    }

    const tenantIdRaw = String(tenantData?.id || '').trim();
    const tenantUid = String(tenantData?.uid || '').trim();
    const tenantEmail = normalizeDeleteEmail(tenantData?.email);
    const managedDocId = String(tenantData?._docId || '').trim();

    const refs = new Map();
    const addRef = (ref) => {
        if (!ref?.path) return;
        refs.set(ref.path, ref);
    };

    uniqueNonEmpty([tenantUid]).forEach((uid) => addRef(window.db.collection('tenants').doc(uid)));
    uniqueNonEmpty([managedDocId, tenantIdRaw, tenantUid]).forEach((docId) => addRef(window.db.collection('managed_tenants').doc(docId)));

    const tenantIdNum = Number(tenantIdRaw);
    const tenantIdNumberValues = Number.isFinite(tenantIdNum) ? [tenantIdNum] : [];
    const tenantIdStringValues = uniqueNonEmpty([tenantIdRaw]);
    const uidValues = uniqueNonEmpty([tenantUid]);
    const emailValues = uniqueNonEmpty([tenantEmail]);

    await addQueryRefs(refs, 'managed_tenants', 'uid', uidValues);
    await addQueryRefs(refs, 'managed_tenants', 'email', emailValues);
    await addQueryRefs(refs, 'managed_tenants', 'id', tenantIdStringValues);
    await addQueryRefs(refs, 'managed_tenants', 'id', tenantIdNumberValues);

    for (const pendingCollection of PENDING_COLLECTIONS) {
        uniqueNonEmpty([tenantUid, tenantIdRaw]).forEach((docId) => addRef(window.db.collection(pendingCollection).doc(docId)));
        await addQueryRefs(refs, pendingCollection, 'uid', uidValues);
        await addQueryRefs(refs, pendingCollection, 'email', emailValues);
    }

    await addQueryRefs(refs, 'payments', 'tenantEmail', emailValues);
    await addQueryRefs(refs, 'managed_payments', 'tenantEmail', emailValues);
    await addQueryRefs(refs, 'payments', 'tenantId', tenantIdStringValues);
    await addQueryRefs(refs, 'managed_payments', 'tenantId', tenantIdStringValues);
    await addQueryRefs(refs, 'payments', 'tenantId', tenantIdNumberValues);
    await addQueryRefs(refs, 'managed_payments', 'tenantId', tenantIdNumberValues);

    await addQueryRefs(refs, 'supportTickets', 'tenantID', uidValues);
    await addQueryRefs(refs, 'supportTickets', 'emailAddress', emailValues);
    await addQueryRefs(refs, 'promissory_request', 'tenantID', uidValues);
    await addQueryRefs(refs, 'promissory_request', 'emailAddress', emailValues);

    const deleteTasks = [...refs.values()].map((ref) => ref.delete().catch((error) => {
        console.warn(`Failed to delete ${ref.path}:`, error);
    }));
    await Promise.all(deleteTasks);

    const assignedRoom = String(tenantData?.room || '').trim();
    if (assignedRoom) {
        try {
            const assignedSnap = await window.db.collection('managed_tenants').where('room', '==', assignedRoom).get();
            const hasActiveOccupant = assignedSnap.docs.some((doc) => {
                const data = doc.data() || {};
                const status = String(data.status || data.paymentStatus || '').trim().toLowerCase();
                return status !== 'past' && status !== 'inactive' && status !== 'deleted';
            });

            if (!hasActiveOccupant) {
                const roomNumber = Number(assignedRoom);
                const roomQueries = [window.db.collection('rooms').where('roomNumber', '==', assignedRoom).get()];
                if (Number.isFinite(roomNumber)) {
                    roomQueries.push(window.db.collection('rooms').where('roomNumber', '==', roomNumber).get());
                }

                const roomSnaps = await Promise.all(roomQueries);
                const roomUpdates = [];
                roomSnaps.forEach((snap) => {
                    snap.docs.forEach((doc) => {
                        roomUpdates.push(
                            doc.ref.set({
                                availability: 'Vacant',
                                status: 'Vacant',
                                tenantName: '',
                                occupantName: ''
                            }, { merge: true })
                        );
                    });
                });

                if (roomUpdates.length > 0) {
                    await Promise.all(roomUpdates);
                }
            }
        } catch (error) {
            console.warn('Could not release room occupancy during fallback tenant delete:', error);
        }
    }
}

function removeTenantRecords(tenantData) {
    const tenantId = String(tenantData?.id || '');
    const tenantUid = String(tenantData?.uid || '').trim();
    const tenantEmail = normalizeDeleteEmail(tenantData?.email);

    const tenants = (tenantDeleteState?.getTenants ? tenantDeleteState.getTenants() : []).filter(item => {
        const byId = tenantId && String(item?.id || '') === tenantId;
        const byUid = tenantUid && String(item?.uid || '').trim() === tenantUid;
        const itemEmail = normalizeDeleteEmail(item?.email);
        const byEmail = tenantEmail && itemEmail === tenantEmail;
        return !(byId || byUid || byEmail);
    });

    tenantDeleteState?.saveTenants?.(tenants);
    window.tenants = tenants;

    const payments = (tenantDeleteState?.getPayments ? tenantDeleteState.getPayments() : []).filter(payment => {
        const byTenantId = tenantId && String(payment?.tenantId || '') === tenantId;
        const paymentEmail = normalizeDeleteEmail(payment?.tenantEmail);
        const byEmail = tenantEmail && paymentEmail === tenantEmail;
        return !(byTenantId || byEmail);
    });

    tenantDeleteState?.savePayments?.(payments);

    if (tenantUid) {
        tenantDeleteState?.removeTenantProfile?.(tenantUid);
        tenantDeleteState?.setApprovalState?.(tenantUid, 'rejected', tenantData?.email || '');
    }
    tenantDeleteState?.removePendingApproval?.({ uid: tenantUid, email: tenantEmail });

    const activeSession = tenantDeleteState?.getActiveSession?.();
    if (activeSession && activeSession.role === 'tenant') {
        const sameUid = tenantUid && String(activeSession.uid || '') === tenantUid;
        const sameEmail = tenantEmail
            && normalizeDeleteEmail(activeSession.email) === tenantEmail;
        if (sameUid || sameEmail) {
            tenantDeleteState.clearActiveSession();
        }
    }
}

window.deleteTenant = function (row) {
    const tenantId = row?.getAttribute('data-id');
    const tenantName = row?.cells?.[0]?.textContent || 'this tenant';

    const tenants = tenantDeleteState?.getTenants ? tenantDeleteState.getTenants() : [];
    const tenantData = tenants.find(item => String(item.id) === String(tenantId));
    if (!tenantData) {
        if (typeof window.showNotification === 'function') {
            window.showNotification('Tenant data not found.', 'error');
        }
        return;
    }

    if (typeof window.Modal !== 'function') {
        return;
    }

    const modal = new Modal({
        title: 'Delete Tenant',
        content: `<p class="delete-tenant-confirmation">Are you sure you want to delete <strong>${escapeDeleteText(tenantName)}</strong>? This action is permanent and cannot be undone. The tenant will lose all access to the system.</p>`,
        width: 'small',
        confirmText: 'Yes, Delete',
        cancelText: 'Cancel',
        showCloseButton: false,
        onConfirm: async () => {
            const confirmBtn = modal.overlay.querySelector('.confirm-action');
            if (confirmBtn?.disabled) return;
            if (confirmBtn) {
                confirmBtn.disabled = true;
                confirmBtn.textContent = 'Deleting...';
            }

            try {
                let usedFallback = false;

                try {
                    await deleteTenantCascadeViaFunction(tenantData);
                } catch (error) {
                    usedFallback = true;
                    console.warn('deleteTenantCascade callable failed. Falling back to direct Firestore delete.', error);
                    await deleteTenantDataDirectFallback(tenantData);
                }

                removeTenantRecords(tenantData);

                if (typeof window.reloadTenantsTable === 'function') {
                    await window.reloadTenantsTable();
                } else if (typeof window.renderTenantsTable === 'function') {
                    window.renderTenantsTable();
                }

                if (typeof window.showNotification === 'function') {
                    if (usedFallback) {
                        window.showNotification('Tenant deleted. Authentication cleanup may still be required in Firebase Authentication.', 'error');
                    } else {
                        window.showNotification('Tenant deleted successfully.', 'success');
                    }
                }

                modal.close();
            } catch (error) {
                console.error('Tenant delete failed:', error);
                const message = getCallableErrorMessage(error);
                if (typeof window.showNotification === 'function') {
                    window.showNotification(`Delete failed: ${message}`, 'error');
                }
                if (confirmBtn) {
                    confirmBtn.disabled = false;
                    confirmBtn.textContent = 'Yes, Delete';
                }
            }
        }
    });

    modal.open();

    const confirmBtn = modal.overlay.querySelector('.confirm-action');
    if (confirmBtn) {
        confirmBtn.style.background = '#dc2626';
        confirmBtn.style.color = '#ffffff';
    }
};
