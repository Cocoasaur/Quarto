/**
 * delete-tenant.js
 * Logic for deleting a tenant.
 */

window.deleteTenant = function (row) {
    const tenantId = row.getAttribute('data-id');
    const tenantName = row.cells[0].textContent;
    const allTenants = JSON.parse(localStorage.getItem('quarto_tenants')) || [];
    const tenantToDelete = allTenants.find(t => String(t.id) === String(tenantId));

    async function syncDeleteFromFirestore(tenantIdValue, tenantData) {
        if (!window.db) return;

        try {
            // Delete main tenant document by id (legacy path).
            await window.db.collection('managed_tenants').doc(String(tenantIdValue)).delete().catch(() => {});

            // Delete any duplicate tenant docs that still match this tenant profile.
            const tenantsSnapshot = await window.db.collection('managed_tenants').get();
            const email = String(tenantData?.email || '').trim().toLowerCase();
            const fullName = String(tenantData?.fullName || '').trim().toLowerCase();
            const room = String(tenantData?.room || '').trim().toLowerCase();

            const tenantDeleteTasks = tenantsSnapshot.docs
                .filter(doc => {
                    const data = doc.data() || {};
                    const sameId = String(data.id ?? '') === String(tenantIdValue);
                    const sameEmail = email && String(data.email || '').trim().toLowerCase() === email;
                    const sameNameRoom = fullName && room &&
                        String(data.fullName || '').trim().toLowerCase() === fullName &&
                        String(data.room || '').trim().toLowerCase() === room;
                    return sameId || sameEmail || sameNameRoom;
                })
                .map(doc => doc.ref.delete());

            // Delete related payment docs so tenant dashboard does not show stale payment status/history.
            const paymentsSnapshot = await window.db.collection('managed_payments').get();
            const paymentDeleteTasks = paymentsSnapshot.docs
                .filter(doc => {
                    const data = doc.data() || {};
                    const byTenantId = String(data.tenantId ?? '') === String(tenantIdValue);
                    const byEmail = email && String(data.tenantEmail || '').trim().toLowerCase() === email;
                    const byNameRoom = fullName && room &&
                        String(data.tenant || '').trim().toLowerCase() === fullName &&
                        String(data.room || '').trim().toLowerCase() === room;
                    return byTenantId || byEmail || byNameRoom;
                })
                .map(doc => doc.ref.delete());

            await Promise.all([...tenantDeleteTasks, ...paymentDeleteTasks]);
        } catch (err) {
            console.error('Firestore sync error (delete tenant):', err);
        }
    }

    function deleteFromLocalStorage(tenantIdValue, tenantData) {
        // Remove tenant from tenant list.
        let tenants = JSON.parse(localStorage.getItem('quarto_tenants')) || [];
        tenants = tenants.filter(t => String(t.id) !== String(tenantIdValue));
        localStorage.setItem('quarto_tenants', JSON.stringify(tenants));

        // Remove all payments linked to this tenant.
        const email = String(tenantData?.email || '').trim().toLowerCase();
        const fullName = String(tenantData?.fullName || '').trim().toLowerCase();
        const room = String(tenantData?.room || '').trim().toLowerCase();

        let payments = JSON.parse(localStorage.getItem('quarto_payments')) || [];
        payments = payments.filter(p => {
            const byTenantId = String(p.tenantId ?? '') === String(tenantIdValue);
            const byEmail = email && String(p.tenantEmail || '').trim().toLowerCase() === email;
            const byNameRoom = fullName && room &&
                String(p.tenant || '').trim().toLowerCase() === fullName &&
                String(p.room || '').trim().toLowerCase() === room;
            return !(byTenantId || byEmail || byNameRoom);
        });
        localStorage.setItem('quarto_payments', JSON.stringify(payments));

        return tenants;
    }

    if (window.showGlobalConfirmation) {
        window.showGlobalConfirmation(
            'Delete Tenant',
            `Are you sure you want to permanently delete ${tenantName}? This action cannot be undone.`,
            async () => {
                const tenants = deleteFromLocalStorage(tenantId, tenantToDelete);
                await syncDeleteFromFirestore(tenantId, tenantToDelete);

                if (typeof window.reloadTenantsTable === 'function') {
                    await window.reloadTenantsTable();
                } else if (window.renderTenantsTable) {
                    // Update global state if it exists
                    window.tenants = tenants;
                    window.renderTenantsTable();
                }

                if (window.showNotification) {
                    window.showNotification(`Tenant ${tenantName} has been deleted.`, "error");
                }
            }
        );
    } else {
        // Fallback to a simple confirm dialog if the global modal isn't available
        if (confirm(`Are you sure you want to permanently delete ${tenantName}?`)) {
            const tenants = deleteFromLocalStorage(tenantId, tenantToDelete);
            syncDeleteFromFirestore(tenantId, tenantToDelete);

            if (typeof window.reloadTenantsTable === 'function') {
                window.reloadTenantsTable();
            } else if (window.renderTenantsTable) {
                window.tenants = tenants;
                window.renderTenantsTable();
            }
        }
    }
};
