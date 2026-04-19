/**
 * ARCHIVED TENANTS MANAGEMENT
 * Handles viewing and restoring soft-deleted tenants in an inline table.
 */

(function () {
    // Initialize when the DOM is ready
    document.addEventListener('DOMContentLoaded', () => {
        initArchivedTenants();
    });

    // Also export to window so it can be re-called if needed
    window.refreshArchivedTenants = initArchivedTenants;

    async function initArchivedTenants() {
        const tableBody = document.getElementById('archivedTableBody');
        if (!tableBody) return;

        try {
            // Fetch tenants where isDeleted is true
            const snapshot = await db.collection('managed_tenants')
                .where('isDeleted', '==', true)
                .orderBy('deletedAt', 'desc')
                .get();

            const archivedTenants = snapshot.docs.map(doc => ({
                id: doc.id,
                ...doc.data()
            }));

            renderArchivedTable(archivedTenants);

        } catch (error) {
            console.error('Error loading archived tenants:', error);
            tableBody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding: 40px; color:red;">Unable to load archived tenants right now.</td></tr>';
        }
    }

    function renderArchivedTable(data) {
        const tableBody = document.getElementById('archivedTableBody');
        if (!tableBody) return;

        if (data.length === 0) {
            tableBody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding: 40px; color: #64748b;">No archived tenants found.</td></tr>';
            return;
        }

        tableBody.innerHTML = data.map(tenant => {
            const deletedTs = tenant.deletedAt || tenant.deletionTimestamp;
            const expiryTs = tenant.expiresAt || tenant.expirationDate;
            const deletedDate = deletedTs ? deletedTs.toDate().toLocaleDateString() : 'N/A';
            const expiryDate = expiryTs ? expiryTs.toDate().toLocaleDateString() : 'N/A';
            
            return `
                <tr>
                    <td>
                        <div class="tenant-info">
                            <span class="tenant-name" style="display:block; font-weight:600; color:#1e293b;">${tenant.firstName} ${tenant.lastName}</span>
                            <span class="tenant-email" style="display:block; font-size:12px; color:#64748b;">${tenant.email}</span>
                        </div>
                    </td>
                    <td>${tenant.room || 'N/A'}</td>
                    <td>${deletedDate}</td>
                    <td>${expiryDate}</td>
                    <td>
                        <div style="display:flex; gap:8px;">
                            <button class="btn-restore" data-uid="${tenant.uid}" data-email="${tenant.email}" style="
                                background: #1e3a5f;
                                color: white;
                                border: none;
                                padding: 6px 12px;
                                border-radius: 6px;
                                font-size: 13px;
                                font-weight: 600;
                                cursor: pointer;
                            ">
                                Restore
                            </button>
                            <button class="btn-hard-delete" data-uid="${tenant.uid}" data-email="${tenant.email}" data-id="${tenant.id}" style="
                                background: #ef4444;
                                color: white;
                                border: none;
                                padding: 6px 12px;
                                border-radius: 6px;
                                font-size: 13px;
                                font-weight: 600;
                                cursor: pointer;
                            ">
                                Delete Permanently
                            </button>
                        </div>
                    </td>
                </tr>
            `;
        }).join('');

        // Add event listeners to restore buttons
        tableBody.querySelectorAll('.btn-restore').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                const uid = e.target.getAttribute('data-uid');
                const email = e.target.getAttribute('data-email');
                await handleRestore(uid, email, e.target);
            });
        });

        // Add event listeners to hard delete buttons
        tableBody.querySelectorAll('.btn-hard-delete').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                const uid = e.target.getAttribute('data-uid');
                const email = e.target.getAttribute('data-email');
                const id = e.target.getAttribute('data-id');
                await handlePermanentDelete(uid, email, id, e.target);
            });
        });
    }

    async function handlePermanentDelete(uid, email, id, button) {
        const confirmed = await showGlobalConfirmationAsync(
            'PERMANENT DELETION',
            `WARNING: This will permanently wipe all records for ${email}, including their payment history, profile, and active status. This CANNOT be undone. Are you absolutely sure?`,
            { confirmText: 'Yes, Delete EVERYTHING', confirmVariant: 'danger' }
        );

        if (!confirmed) return;

        const originalText = button.innerText;
        button.innerText = 'Deleting...';
        button.disabled = true;

        try {
            const functionsInstance = window.functions || firebase.functions();
            const deleteTenantCascade = functionsInstance.httpsCallable('deleteTenantCascade');
            
            const result = await deleteTenantCascade({ 
                uid: uid || '', 
                email: email || '',
                tenantId: id || '',
                permanent: true,
                requireAuthDeletion: true 
            });

            if (result.data.ok) {
                if (window.showNotification) {
                    window.showNotification('Tenant data permanently removed.', 'success');
                }
                initArchivedTenants(); // Refresh table
            } else {
                throw new Error('Permanent deletion failed on server.');
            }
        } catch (error) {
            console.error('Permanent deletion error:', error);
            const msg = typeof window.getFriendlyErrorMessage === 'function'
                ? window.getFriendlyErrorMessage(error, 'Failed to delete permanently.')
                : 'Failed to delete permanently.';
            if (window.showNotification) window.showNotification(msg, 'error');
            button.innerText = originalText;
            button.disabled = false;
        }
    }

    async function handleRestore(uid, email, button) {
        // Use the project's Modal if available, or a simple confirm
        const confirmed = await showGlobalConfirmationAsync(
            'Restore Tenant',
            `Are you sure you want to restore ${email}? Their account will be re-enabled and they can log in again.`,
            { confirmText: 'Restore Now', confirmVariant: 'success' }
        );

        if (!confirmed) return;

        const originalText = button.innerText;
        button.innerText = 'Restoring...';
        button.disabled = true;

        try {
            // Use window.functions (which is regionalized to asia-southeast1) instead of the default us-central1
            const functionsInstance = window.functions || firebase.functions();
            const restoreTenantSoftDelete = functionsInstance.httpsCallable('restoreTenantSoftDelete');
            const result = await restoreTenantSoftDelete({ tenantUid: uid, tenantEmail: email });

            if (result.data.ok) {
                if (window.showNotification) {
                    window.showNotification('Tenant successfully restored!', 'success');
                } else {
                    alert('Tenant successfully restored!');
                }
                
                // Refresh both tables
                if (window.reloadTenantsTable) await window.reloadTenantsTable();
                else if (window.renderTenantsTable) await window.renderTenantsTable();
                
                initArchivedTenants(); // Refresh the archive table itself
            } else {
                throw new Error('Restore failed on server.');
            }
        } catch (error) {
            console.error('Restore error:', error);
            const safeMessage = typeof window.getFriendlyErrorMessage === 'function'
                ? window.getFriendlyErrorMessage(error, 'Failed to restore tenant. Please try again.')
                : 'Failed to restore tenant. Please try again.';
            if (window.showNotification) {
                window.showNotification(safeMessage, 'error');
            } else {
                alert(safeMessage);
            }
            button.innerText = originalText;
            button.disabled = false;
        }
    }
})();
