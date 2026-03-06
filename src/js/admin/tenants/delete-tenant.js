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

function removeTenantRecords(tenantData) {
    const tenantId = String(tenantData?.id || '');
    const tenantUid = String(tenantData?.uid || '').trim();
    const tenantEmail = tenantDeleteState?.normalizeEmail
        ? tenantDeleteState.normalizeEmail(tenantData?.email)
        : String(tenantData?.email || '').trim().toLowerCase();

    const tenants = (tenantDeleteState?.getTenants ? tenantDeleteState.getTenants() : []).filter(item => {
        const byId = tenantId && String(item?.id || '') === tenantId;
        const byUid = tenantUid && String(item?.uid || '').trim() === tenantUid;
        const itemEmail = tenantDeleteState?.normalizeEmail
            ? tenantDeleteState.normalizeEmail(item?.email)
            : String(item?.email || '').trim().toLowerCase();
        const byEmail = tenantEmail && itemEmail === tenantEmail;
        return !(byId || byUid || byEmail);
    });

    tenantDeleteState?.saveTenants?.(tenants);
    window.tenants = tenants;

    const payments = (tenantDeleteState?.getPayments ? tenantDeleteState.getPayments() : []).filter(payment => {
        const byTenantId = tenantId && String(payment?.tenantId || '') === tenantId;
        const paymentEmail = tenantDeleteState?.normalizeEmail
            ? tenantDeleteState.normalizeEmail(payment?.tenantEmail)
            : String(payment?.tenantEmail || '').trim().toLowerCase();
        const byEmail = tenantEmail && paymentEmail === tenantEmail;
        return !(byTenantId || byEmail);
    });

    tenantDeleteState?.savePayments?.(payments);

    if (tenantUid) {
        tenantDeleteState?.removeTenantProfile?.(tenantUid);
        tenantDeleteState?.setApprovalState?.(tenantUid, 'rejected', tenantData?.email || '');
    }

    const activeSession = tenantDeleteState?.getActiveSession?.();
    if (activeSession && activeSession.role === 'tenant') {
        const sameUid = tenantUid && String(activeSession.uid || '') === tenantUid;
        const sameEmail = tenantEmail
            && (tenantDeleteState?.normalizeEmail ? tenantDeleteState.normalizeEmail(activeSession.email) : String(activeSession.email || '').toLowerCase()) === tenantEmail;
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
        onConfirm: () => {
            removeTenantRecords(tenantData);

            if (typeof window.reloadTenantsTable === 'function') {
                window.reloadTenantsTable();
            } else if (typeof window.renderTenantsTable === 'function') {
                window.renderTenantsTable();
            }

            if (typeof window.showNotification === 'function') {
                window.showNotification(`Tenant ${tenantName} has been deleted.`, 'error');
            }

            modal.close();
        }
    });

    modal.open();

    const confirmBtn = modal.overlay.querySelector('.confirm-action');
    if (confirmBtn) {
        confirmBtn.style.background = '#dc2626';
        confirmBtn.style.color = '#ffffff';
    }
};
