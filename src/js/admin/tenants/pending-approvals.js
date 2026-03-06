(function () {
    const state = window.QuartoState || null;

    function notify(message, type = 'success') {
        if (typeof window.showNotification === 'function') {
            window.showNotification(message, type);
            return;
        }
        if (type === 'error') {
            alert(message);
        }
    }

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function formatRegistrationDate(value) {
        if (!value) return 'N/A';
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return String(value);
        return date.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
    }

    function getNextTenantId(tenants) {
        const allIds = (Array.isArray(tenants) ? tenants : [])
            .map(item => Number(item?.id))
            .filter(id => Number.isFinite(id));
        if (allIds.length === 0) return Date.now();
        return Math.max(...allIds) + 1;
    }

    function getPendingApprovals() {
        return state?.getPendingApprovals ? state.getPendingApprovals() : [];
    }

    function getPendingKey(record) {
        const uid = String(record?.uid || '').trim();
        if (uid) return uid;
        return String(record?.email || '').trim().toLowerCase();
    }

    function makeTenantFromPending(record) {
        const existingTenants = state?.getTenants ? state.getTenants() : [];
        const id = getNextTenantId(existingTenants);

        return {
            id,
            uid: String(record?.uid || '').trim(),
            firstName: String(record?.firstName || '').trim(),
            lastName: String(record?.lastName || '').trim(),
            email: String(record?.email || '').trim(),
            phone: String(record?.phone || '').trim(),
            room: '',
            checkin: '',
            leaseEnd: '',
            duration: '',
            rent: 0,
            status: 'Unpaid',
            paymentStatus: 'Unpaid',
            registrationDate: record?.registrationDate || record?.createdAt || new Date().toISOString()
        };
    }

    function upsertManagedTenant(tenantRecord) {
        const tenants = state?.getTenants ? state.getTenants() : [];
        const email = state?.normalizeEmail ? state.normalizeEmail(tenantRecord.email) : String(tenantRecord.email || '').toLowerCase();

        const index = tenants.findIndex(item => {
            const sameUid = tenantRecord.uid && String(item?.uid || '') === tenantRecord.uid;
            const sameEmail = email && (state?.normalizeEmail ? state.normalizeEmail(item?.email) : String(item?.email || '').toLowerCase()) === email;
            return sameUid || sameEmail;
        });

        if (index >= 0) {
            tenants[index] = {
                ...tenants[index],
                ...tenantRecord,
                id: tenants[index].id || tenantRecord.id
            };
        } else {
            tenants.unshift(tenantRecord);
        }

        state?.saveTenants?.(tenants);
        window.tenants = tenants;
    }

    function removeTenantAndRelatedData(target) {
        const uid = String(target?.uid || '').trim();
        const email = state?.normalizeEmail ? state.normalizeEmail(target?.email) : String(target?.email || '').toLowerCase();

        const tenants = (state?.getTenants ? state.getTenants() : []).filter(item => {
            const sameUid = uid && String(item?.uid || '').trim() === uid;
            const itemEmail = state?.normalizeEmail ? state.normalizeEmail(item?.email) : String(item?.email || '').toLowerCase();
            const sameEmail = email && itemEmail === email;
            return !(sameUid || sameEmail);
        });

        const removedTenantIds = new Set(
            (state?.getTenants ? state.getTenants() : [])
                .filter(item => {
                    const sameUid = uid && String(item?.uid || '').trim() === uid;
                    const itemEmail = state?.normalizeEmail ? state.normalizeEmail(item?.email) : String(item?.email || '').toLowerCase();
                    const sameEmail = email && itemEmail === email;
                    return sameUid || sameEmail;
                })
                .map(item => String(item.id))
        );

        state?.saveTenants?.(tenants);
        window.tenants = tenants;

        const payments = (state?.getPayments ? state.getPayments() : []).filter(payment => {
            const byTenantId = removedTenantIds.has(String(payment?.tenantId || ''));
            const paymentEmail = state?.normalizeEmail ? state.normalizeEmail(payment?.tenantEmail) : String(payment?.tenantEmail || '').toLowerCase();
            const byEmail = email && paymentEmail === email;
            return !(byTenantId || byEmail);
        });
        state?.savePayments?.(payments);
    }

    /**
     * Scaffold: send approval email to tenant.
     * TODO: Wire to an actual email service (e.g. Firebase Cloud Functions + SendGrid).
     */
    function sendApprovalEmail(tenant) {
        const tenantName = [tenant?.firstName, tenant?.lastName].filter(Boolean).join(' ') || 'Tenant';
        const tenantEmail = tenant?.email || '';
        console.log(`[sendApprovalEmail] Would send "Your Quarto Account Has Been Approved" to ${tenantName} <${tenantEmail}>`);
        // TODO: Replace with actual email API call
    }

    async function acceptPending(record) {
        const tenantRecord = makeTenantFromPending(record);
        upsertManagedTenant(tenantRecord);

        // Firestore synchronization
        if (window.db) {
            try {
                // Ensure managed_tenants is updated so admin sees them on another device
                await window.db.collection('managed_tenants').doc(String(tenantRecord.id)).set(tenantRecord);

                if (record.uid) {
                    await window.db.collection('tenants').doc(record.uid).update({ approvalState: 'approved' });
                }
            } catch (err) {
                console.error("Failed to sync approved tenant to Firestore:", err);
            }
        }

        state?.removePendingApproval?.({ uid: record.uid, email: record.email });
        state?.setApprovalState?.(record.uid, 'approved', record.email);

        state?.upsertTenantProfile?.(record.uid, {
            firstName: tenantRecord.firstName,
            lastName: tenantRecord.lastName,
            email: record.email,
            phone: record.phone,
            gender: ''
        });

        sendApprovalEmail(tenantRecord);

        if (typeof window.reloadTenantsTable === 'function') {
            window.reloadTenantsTable();
        } else if (typeof window.renderTenantsTable === 'function') {
            window.renderTenantsTable();
        }

        const displayName = [tenantRecord.firstName, tenantRecord.lastName].filter(Boolean).join(' ') || 'Tenant';
        notify(`${displayName} approved.`, 'success');
    }

    async function rejectPending(record) {
        const displayName = state?.getTenantDisplayNameFromRegistration
            ? state.getTenantDisplayNameFromRegistration(record)
            : [record?.firstName, record?.lastName].filter(Boolean).join(' ');

        state?.removePendingApproval?.({ uid: record.uid, email: record.email });
        state?.setApprovalState?.(record.uid, 'rejected', record.email);

        if (window.db && record.uid) {
            try {
                await window.db.collection('tenants').doc(record.uid).update({ approvalState: 'rejected' });
            } catch (err) {
                console.error("Failed to sync rejected status to Firestore:", err);
            }
        }

        removeTenantAndRelatedData(record);
        if (record?.uid) {
            state?.removeTenantProfile?.(record.uid);
        }

        const activeSession = state?.getActiveSession?.();
        if (activeSession && activeSession.role === 'tenant' && String(activeSession.uid) === String(record?.uid || '')) {
            state.clearActiveSession();
        }

        if (typeof window.reloadTenantsTable === 'function') {
            window.reloadTenantsTable();
        } else if (typeof window.renderTenantsTable === 'function') {
            window.renderTenantsTable();
        }

        notify(`${displayName || 'Tenant'} rejected and removed.`, 'error');
    }

    function buildModalContent(records) {
        if (!records.length) {
            return `
                <div class="pending-approvals-empty">
                    <p>No pending approvals at this time.</p>
                </div>
            `;
        }

        const itemsHtml = records.map(record => {
            const key = getPendingKey(record);
            const displayName = state?.getTenantDisplayNameFromRegistration
                ? state.getTenantDisplayNameFromRegistration(record)
                : [record?.firstName, record?.lastName].filter(Boolean).join(' ');
            const safeName = escapeHtml(displayName || 'N/A');
            const safeEmail = escapeHtml(record?.email || 'N/A');
            const safePhone = escapeHtml(record?.phone || 'N/A');
            const safeDate = escapeHtml(formatRegistrationDate(record?.registrationDate || record?.createdAt));

            return `
                <article class="pending-approval-item" data-pending-id="${escapeHtml(key)}">
                    <div class="pending-approval-main">
                        <h4>${safeName}</h4>
                        <p><strong>Email Address:</strong> ${safeEmail}</p>
                        <p><strong>Phone Number:</strong> ${safePhone}</p>
                        <p><strong>Registration Date:</strong> ${safeDate}</p>
                    </div>
                    <div class="pending-approval-actions">
                        <button type="button" class="pending-approval-btn accept" data-action="accept" data-pending-id="${escapeHtml(key)}">Accept</button>
                        <button type="button" class="pending-approval-btn reject" data-action="reject" data-pending-id="${escapeHtml(key)}">Reject</button>
                    </div>
                </article>
            `;
        }).join('');

        return `<div class="pending-approvals-list">${itemsHtml}</div>`;
    }

    function findPendingRecordByKey(key) {
        return getPendingApprovals().find(record => getPendingKey(record) === key) || null;
    }

    function openPendingApprovalsModal() {
        if (typeof window.Modal !== 'function') {
            notify('Modal component not available.', 'error');
            return;
        }

        const modal = new Modal({
            title: 'Pending Approvals',
            content: buildModalContent(getPendingApprovals()),
            width: 'large',
            showFooter: false,
            cancelText: 'Close'
        });

        modal.open();

        const modalBody = modal.overlay.querySelector('.modal-body');
        if (!modalBody) return;

        modalBody.addEventListener('click', (event) => {
            const actionButton = event.target.closest('[data-action]');
            if (!actionButton) return;

            const action = actionButton.dataset.action;
            const pendingId = actionButton.dataset.pendingId;
            const record = findPendingRecordByKey(String(pendingId || ''));
            if (!record) return;

            if (action === 'accept') {
                acceptPending(record);
            }

            if (action === 'reject') {
                rejectPending(record);
            }

            modal.setContent(buildModalContent(getPendingApprovals()));
        });
    }

    document.addEventListener('DOMContentLoaded', () => {
        const button = document.getElementById('pendingApprovalsBtn');
        button?.addEventListener('click', openPendingApprovalsModal);
    });
})();
