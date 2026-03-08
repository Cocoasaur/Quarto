/**
 * delete-tenant.js
 * Delete tenant with custom confirmation modal.
 */

const tenantDeleteState = window.QuartoState || null;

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


async function deleteTenantClientSide(tenantData) {
    if (!window.db) throw new Error('Firestore not initialized.');

    const uid = String(tenantData?.uid || '').trim();
    const docId = String(tenantData?._docId || '').trim();

    if (!uid && !docId) {
        throw new Error('Tenant identifiers missing.');
    }

    const batch = window.db.batch();

    if (docId) {
        batch.delete(window.db.collection('managed_tenants').doc(docId));
    }

    if (uid) {
        batch.delete(window.db.collection('tenants').doc(uid));
        batch.delete(window.db.collection('pendingApproval').doc(uid));

        try {
            const paymentsSnap = await window.db.collection('managed_payments').where('tenantUid', '==', uid).get();
            paymentsSnap.forEach(doc => batch.delete(doc.ref));
        } catch (err) {
            console.warn("Could not fetch managed_payments for deletion:", err);
        }
    }

    await batch.commit();
    return true;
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
    const tenantData = tenants.find((item) => {
        const rowId = String(tenantId || '').trim();
        return String(item?.id || '').trim() === rowId
            || String(item?._docId || '').trim() === rowId
            || String(item?.uid || '').trim() === rowId;
    });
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
                await deleteTenantClientSide(tenantData);

                removeTenantRecords(tenantData);

                if (typeof window.reloadTenantsTable === 'function') {
                    await window.reloadTenantsTable();
                } else if (typeof window.renderTenantsTable === 'function') {
                    window.renderTenantsTable();
                }

                if (typeof window.showNotification === 'function') {
                    window.showNotification('Tenant deleted successfully. (Auth account will remain but cannot log in).', 'success');
                }

                modal.close();
            } catch (error) {
                console.error('Tenant delete failed:', error);
                const message = error?.message || 'Unknown error occurred';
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
