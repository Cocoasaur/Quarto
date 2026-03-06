/**
 * edit-tenant.js
 * Edit tenant modal with readonly registration fields.
 */

const tenantState = window.QuartoState || null;

function normalizeTenantStatusValue(value) {
    if (tenantState?.normalizeTenantStatus) {
        return tenantState.normalizeTenantStatus(value);
    }

    const normalized = String(value || '').trim().toLowerCase();
    if (normalized === 'paid' || normalized === 'active') return 'Paid';
    if (normalized === 'overdue') return 'Overdue';
    return 'Unpaid';
}

function escapeAttr(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function calculateLeaseDurationDays(checkinDate, leaseEndDate) {
    if (!checkinDate || !leaseEndDate) return '';

    const checkin = new Date(checkinDate);
    const leaseEnd = new Date(leaseEndDate);

    if (Number.isNaN(checkin.getTime()) || Number.isNaN(leaseEnd.getTime())) {
        return '';
    }

    if (leaseEnd <= checkin) return '';

    const diffMs = leaseEnd - checkin;
    const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
    return `${diffDays} Days`;
}

function saveEditedTenant(updatedTenant) {
    const tenants = tenantState?.getTenants ? tenantState.getTenants() : (JSON.parse(localStorage.getItem('quarto_tenants')) || []);
    const index = tenants.findIndex(item => String(item.id) === String(updatedTenant.id));
    if (index < 0) return;

    tenants[index] = {
        ...tenants[index],
        room: updatedTenant.room,
        checkin: updatedTenant.checkin,
        leaseEnd: updatedTenant.leaseEnd,
        duration: updatedTenant.duration,
        status: updatedTenant.status,
        paymentStatus: updatedTenant.status
    };

    tenantState?.saveTenants?.(tenants);
    window.tenants = tenants;

    syncTenantStatusToPayments(tenants[index]);

    if (typeof window.reloadTenantsTable === 'function') {
        window.reloadTenantsTable();
    } else if (typeof window.renderTenantsTable === 'function') {
        window.renderTenantsTable();
    }

    if (typeof window.showNotification === 'function') {
        window.showNotification('Tenant updated successfully!', 'success');
    }
}

function syncTenantStatusToPayments(tenant) {
    const tenantStatus = normalizeTenantStatusValue(tenant?.status);
    const normalizedEmail = tenantState?.normalizeEmail
        ? tenantState.normalizeEmail(tenant?.email)
        : String(tenant?.email || '').trim().toLowerCase();

    const payments = tenantState?.getPayments ? tenantState.getPayments() : (JSON.parse(localStorage.getItem('quarto_payments')) || []);

    const nextPayments = payments.map(payment => {
        const byTenantId = String(payment?.tenantId || '') === String(tenant?.id || '');
        const byEmail = normalizedEmail
            && (tenantState?.normalizeEmail ? tenantState.normalizeEmail(payment?.tenantEmail) : String(payment?.tenantEmail || '').toLowerCase()) === normalizedEmail;

        if (!(byTenantId || byEmail)) return payment;

        const paymentType = String(payment?.type || '').trim().toLowerCase();
        const isInitialRecord = paymentType === 'downpayment' || String(payment?.notes || '').toLowerCase().includes('auto-created on tenant registration');
        if (!isInitialRecord) return payment;

        return {
            ...payment,
            status: tenantStatus === 'Unpaid' ? 'Pending' : tenantStatus,
            paidOn: tenantStatus === 'Paid' ? (payment.paidOn || tenant.checkin || new Date().toISOString().split('T')[0]) : ''
        };
    });

    tenantState?.savePayments?.(nextPayments);
}

window.openEditTenantModal = function (tenantData) {
    const tenantStatus = normalizeTenantStatusValue(tenantData?.status || tenantData?.paymentStatus);

    const formHtml = `
        <form id="editTenantForm" autocomplete="off" class="tenant-edit-form">
            <div class="modal-form-section">
                <div class="read-only-note">Filled in by tenant during registration.</div>

                <div class="modal-form-row">
                    <div class="modal-form-group">
                        <label>First Name</label>
                        <input type="text" value="${escapeAttr(tenantData.firstName || '')}" readonly class="read-only-field" aria-readonly="true">
                    </div>
                    <div class="modal-form-group">
                        <label>Last Name</label>
                        <input type="text" value="${escapeAttr(tenantData.lastName || '')}" readonly class="read-only-field" aria-readonly="true">
                    </div>
                </div>

                <div class="modal-form-group">
                    <label>Email Address</label>
                    <input type="email" value="${escapeAttr(tenantData.email || '')}" readonly class="read-only-field" aria-readonly="true">
                </div>

                <div class="modal-form-group">
                    <label>Phone Number</label>
                    <input type="text" value="${escapeAttr(tenantData.phone || '')}" readonly class="read-only-field" aria-readonly="true">
                </div>

                <div class="modal-form-row">
                    <div class="modal-form-group">
                        <label>Room Number</label>
                        <input type="text" name="room" id="editRoomInput" value="${escapeAttr(tenantData.room || '')}" placeholder="Select or Type Room..." autocomplete="off">
                    </div>
                    <div class="modal-form-group">
                        <label>Check-in Date</label>
                        <input type="date" name="checkin" id="editCheckinDate" value="${escapeAttr(tenantData.checkin || '')}">
                    </div>
                </div>

                <div class="modal-form-row">
                    <div class="modal-form-group">
                        <label>Lease End <span class="optional-note">(Optional)</span></label>
                        <input type="date" name="leaseEnd" id="editLeaseEndDate" value="${escapeAttr(tenantData.leaseEnd || '')}">
                    </div>
                    <div class="modal-form-group">
                        <label>Lease Duration</label>
                        <input type="text" name="duration" id="editLeaseDuration" value="${escapeAttr(tenantData.duration || '')}" placeholder="[(Days)]" readonly class="read-only-field" aria-readonly="true">
                    </div>
                </div>

                <div class="modal-form-group">
                    <label>Payment Status</label>
                    <select name="paymentStatus" id="editPaymentStatus" required>
                        <option value="Paid" ${tenantStatus === 'Paid' ? 'selected' : ''}>Paid</option>
                        <option value="Unpaid" ${tenantStatus === 'Unpaid' ? 'selected' : ''}>Unpaid</option>
                        <option value="Overdue" ${tenantStatus === 'Overdue' ? 'selected' : ''}>Overdue</option>
                    </select>
                </div>
            </div>
        </form>
    `;

    const modal = new Modal({
        title: 'Edit Tenant',
        content: formHtml,
        width: 'medium',
        confirmText: 'Save Changes',
        cancelText: 'Cancel',
        onConfirm: () => {
            const form = document.getElementById('editTenantForm');
            if (form) form.requestSubmit();
        }
    });

    modal.open();

    const overlay = modal.overlay;
    const checkinInput = overlay.querySelector('#editCheckinDate');
    const leaseEndInput = overlay.querySelector('#editLeaseEndDate');
    const durationInput = overlay.querySelector('#editLeaseDuration');

    function refreshDuration() {
        const nextDuration = calculateLeaseDurationDays(checkinInput?.value, leaseEndInput?.value);
        if (durationInput) durationInput.value = nextDuration;
    }

    checkinInput?.addEventListener('change', refreshDuration);
    leaseEndInput?.addEventListener('change', refreshDuration);

    const form = overlay.querySelector('#editTenantForm');
    form?.addEventListener('submit', (event) => {
        event.preventDefault();

        const formData = new FormData(form);
        const room = String(formData.get('room') || '').trim();
        const checkin = String(formData.get('checkin') || '').trim();
        const leaseEnd = String(formData.get('leaseEnd') || '').trim();
        const paymentStatus = normalizeTenantStatusValue(formData.get('paymentStatus'));
        const duration = calculateLeaseDurationDays(checkin, leaseEnd);

        if (leaseEnd && checkin && !duration) {
            if (typeof window.showNotification === 'function') {
                window.showNotification('Lease end must be after check-in date.', 'error');
            }
            return;
        }

        saveEditedTenant({
            id: tenantData.id,
            room,
            checkin,
            leaseEnd,
            duration,
            status: paymentStatus
        });

        modal.close();
    });
};

window.editTenant = function (row) {
    const tenantId = row?.getAttribute('data-id');
    const tenantList = window.tenants || (tenantState?.getTenants ? tenantState.getTenants() : []);
    const tenantData = tenantList.find(item => String(item.id) === String(tenantId));
    if (tenantData) {
        window.openEditTenantModal(tenantData);
    }
};
