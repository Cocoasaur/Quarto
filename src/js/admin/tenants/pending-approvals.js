(function () {
    const PENDING_APPLICATION_COLLECTIONS = ['pendingApproval', 'pendingApprovals', 'pendingApplication'];
    const TENANTS_COLLECTION = 'tenants';
    const MANAGED_TENANTS_COLLECTION = 'managed_tenants';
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

    function toMillis(value) {
        if (!value) return 0;

        if (typeof value === 'object' && typeof value.toDate === 'function') {
            const dateObj = value.toDate();
            return Number.isNaN(dateObj.getTime()) ? 0 : dateObj.getTime();
        }

        if (typeof value === 'number') return Number.isFinite(value) ? value : 0;

        const dateObj = new Date(value);
        return Number.isNaN(dateObj.getTime()) ? 0 : dateObj.getTime();
    }

    function formatRegistrationDate(value) {
        const millis = toMillis(value);
        if (!millis) return 'N/A';
        return new Date(millis).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
    }

    function normalizePendingRecord(doc, sourceCollection = '') {
        const data = doc.data() || {};

        return {
            id: String(doc.id || '').trim(),
            uid: String(data.uid || doc.id || '').trim(),
            firstName: String(data.firstName || '').trim(),
            lastName: String(data.lastName || '').trim(),
            email: String(data.email || '').trim(),
            phone: String(data.phone || '').trim(),
            createdAt: data.createdAt || data.updatedAt || null,
            sourceCollection: String(sourceCollection || '').trim()
        };
    }

    function getPendingKey(record) {
        return String(record?.id || record?.uid || record?.email || '').trim().toLowerCase();
    }

    function buildModalContent(records) {
        if (!records.length) {
            return `
                <div class="pending-approvals-empty">
                    <p>No pending approvals at this time.</p>
                </div>
            `;
        }

        const itemsHtml = records.map((record) => {
            const key = getPendingKey(record);
            const displayName = [record.firstName, record.lastName].filter(Boolean).join(' ') || record.email || 'Unknown';

            return `
                <article class="pending-approval-item" data-pending-id="${escapeHtml(key)}">
                    <div class="pending-approval-main">
                        <h4>${escapeHtml(displayName)}</h4>
                        <p><strong>Email Address:</strong> ${escapeHtml(record.email || 'N/A')}</p>
                        <p><strong>Phone Number:</strong> ${escapeHtml(record.phone || 'N/A')}</p>
                        <p><strong>Application Date:</strong> ${escapeHtml(formatRegistrationDate(record.createdAt))}</p>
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

    async function fetchPendingApplications() {
        if (!window.db) {
            throw new Error('Firestore is not initialized.');
        }

        const snapshots = [];
        for (const collectionName of PENDING_APPLICATION_COLLECTIONS) {
            try {
                const snap = await window.db.collection(collectionName).get();
                snapshots.push({ collectionName, snap });
            } catch (error) {
                console.warn(`Could not read ${collectionName}:`, error);
            }
        }

        const mergedByKey = new Map();

        snapshots.forEach(({ collectionName, snap }) => {
            snap.docs.forEach((doc) => {
                const nextRecord = normalizePendingRecord(doc, collectionName);
                const key = getPendingKey(nextRecord);
                if (!key) return;

                const currentRecord = mergedByKey.get(key);
                if (!currentRecord) {
                    mergedByKey.set(key, nextRecord);
                    return;
                }

                const currentMillis = toMillis(currentRecord.createdAt);
                const nextMillis = toMillis(nextRecord.createdAt);

                if (nextMillis > currentMillis) {
                    mergedByKey.set(key, {
                        ...currentRecord,
                        ...nextRecord,
                        createdAt: nextRecord.createdAt || currentRecord.createdAt
                    });
                    return;
                }

                mergedByKey.set(key, {
                    ...nextRecord,
                    ...currentRecord,
                    createdAt: currentRecord.createdAt || nextRecord.createdAt
                });
            });
        });

        const records = Array.from(mergedByKey.values());
        records.sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
        return records;
    }

    function getPendingDocIdCandidates(record) {
        const ids = [
            String(record?.id || '').trim(),
            String(record?.uid || '').trim()
        ].filter(Boolean);
        return [...new Set(ids)];
    }

    function getCallableErrorMessage(error) {
        const code = String(error?.code || '').trim();
        const message = String(error?.message || '').trim() || 'Unknown error';
        let details = '';
        try {
            const rawDetails = error?.details;
            if (typeof rawDetails === 'string') {
                details = rawDetails.trim();
            } else if (rawDetails != null) {
                details = JSON.stringify(rawDetails);
            }
        } catch (_) {
            details = '';
        }
        const merged = details ? `${message} | details: ${details}` : message;
        if (!code) return merged;
        return `${code}: ${merged}`;
    }

    function isInternalCallableError(error) {
        const code = String(error?.code || '').trim().toLowerCase();
        const message = String(error?.message || '').trim().toLowerCase();
        return code.includes('internal') || message.includes('internal');
    }

    function buildPendingPayload(record) {
        const now = firebase.firestore.FieldValue.serverTimestamp();
        const fallbackUid = String(record?.uid || record?.id || '').trim();
        const email = String(record?.email || '').trim().toLowerCase();

        return {
            uid: fallbackUid,
            email,
            firstName: String(record?.firstName || '').trim(),
            lastName: String(record?.lastName || '').trim(),
            phone: String(record?.phone || '').trim(),
            role: 'tenant',
            status: 'pending',
            termsCondition: true,
            createdAt: record?.createdAt || now,
            updatedAt: now
        };
    }

    async function getExistingCallablePendingId(record) {
        if (!window.db) {
            throw new Error('Firestore is not initialized.');
        }

        const idCandidates = getPendingDocIdCandidates(record);
        for (const id of idCandidates) {
            const [pendingLegacySnap, pendingSnap, pendingAliasSnap] = await Promise.all([
                window.db.collection('pendingApproval').doc(id).get(),
                window.db.collection('pendingApplication').doc(id).get(),
                window.db.collection('pendingApprovals').doc(id).get()
            ]);
            if (pendingLegacySnap.exists || pendingSnap.exists || pendingAliasSnap.exists) {
                return id;
            }
        }

        return '';
    }

    async function mirrorPendingToCallableCollections(record) {
        if (!window.db) {
            throw new Error('Firestore is not initialized.');
        }

        const fallbackId = String(record?.uid || record?.id || '').trim();
        if (!fallbackId) {
            throw new Error('Pending record has no resolvable identifier.');
        }

        const payload = buildPendingPayload(record);
        await Promise.all([
            window.db.collection('pendingApplication').doc(fallbackId).set(payload, { merge: true }),
            window.db.collection('pendingApprovals').doc(fallbackId).set(payload, { merge: true })
        ]);
        return fallbackId;
    }

    async function cleanupLegacyPendingCopies(record) {
        if (!window.db) return;

        const ids = getPendingDocIdCandidates(record);
        if (!ids.length) return;

        await Promise.all(ids.map((docId) =>
            window.db.collection('pendingApproval').doc(docId).delete().catch((error) => {
                console.warn(`Could not delete pendingApproval/${docId}:`, error);
            })
        ));
    }

    async function deletePendingEverywhere(record) {
        if (!window.db) {
            throw new Error('Firestore is not initialized.');
        }

        const ids = getPendingDocIdCandidates(record);
        if (!ids.length) return;

        const tasks = [];
        PENDING_APPLICATION_COLLECTIONS.forEach((collectionName) => {
            ids.forEach((docId) => {
                tasks.push(
                    window.db.collection(collectionName).doc(docId).delete().catch((error) => {
                        console.warn(`Could not delete ${collectionName}/${docId}:`, error);
                    })
                );
            });
        });

        await Promise.all(tasks);
    }

    function getTenantUidFromRecord(record) {
        return String(record?.uid || record?.id || '').trim();
    }

    function toISOStringFromAny(value) {
        if (!value) return new Date().toISOString();

        if (typeof value === 'object' && typeof value.toDate === 'function') {
            const dateObj = value.toDate();
            if (!Number.isNaN(dateObj.getTime())) {
                return dateObj.toISOString();
            }
        }

        const dateObj = new Date(value);
        if (Number.isNaN(dateObj.getTime())) return new Date().toISOString();
        return dateObj.toISOString();
    }

    async function upsertManagedTenantFromPending(record, tenantUid) {
        if (!window.db) {
            throw new Error('Firestore is not initialized.');
        }

        const registrationDate = toISOStringFromAny(record?.createdAt);
        const firstName = String(record?.firstName || '').trim() || 'Tenant';
        const lastName = String(record?.lastName || '').trim();
        const email = String(record?.email || '').trim().toLowerCase();
        const phone = String(record?.phone || '').trim();

        let managedDocId = '';
        let managedTenantId = 0;

        try {
            const existingSnap = await window.db
                .collection(MANAGED_TENANTS_COLLECTION)
                .where('uid', '==', tenantUid)
                .limit(1)
                .get();

            if (!existingSnap.empty) {
                const existingDoc = existingSnap.docs[0];
                const existingData = existingDoc.data() || {};
                managedDocId = String(existingDoc.id || '').trim();
                managedTenantId = Number(existingData.id || managedDocId || 0) || Date.now();
            }
        } catch (error) {
            console.warn('Could not query existing managed_tenants by uid:', error);
        }

        if (!managedDocId) {
            managedTenantId = Date.now();
            managedDocId = String(managedTenantId);
        }

        const payload = {
            checkin: '',
            duration: '',
            email,
            firstName,
            id: managedTenantId,
            lastName,
            leaseEnd: '',
            paymentStatus: 'Unpaid',
            phone,
            registrationDate,
            rent: 0,
            room: '',
            status: 'Unpaid',
            uid: tenantUid
        };

        await window.db.collection(MANAGED_TENANTS_COLLECTION).doc(managedDocId).set(payload, { merge: true });
    }

    function invalidateTenantsCache() {
        try {
            localStorage.removeItem('quarto_tenants');
        } catch (error) {
            console.warn('Could not clear quarto_tenants cache:', error);
        }
        state?.saveTenants?.([]);
    }

    async function approvePendingDirect(record) {
        if (!window.db) {
            throw new Error('Firestore is not initialized.');
        }

        const tenantUid = getTenantUidFromRecord(record);
        if (!tenantUid) {
            throw new Error('Pending record has no tenant UID.');
        }

        const now = firebase.firestore.FieldValue.serverTimestamp();
        const payload = {
            uid: tenantUid,
            firstName: String(record?.firstName || '').trim() || 'Tenant',
            lastName: String(record?.lastName || '').trim(),
            email: String(record?.email || '').trim().toLowerCase(),
            phone: String(record?.phone || '').trim(),
            role: 'tenant',
            approvalState: 'approved',
            createdAt: record?.createdAt || now,
            updatedAt: now,
            approvedAt: now,
            approvedBy: String(window.auth?.currentUser?.uid || '').trim()
        };

        const tenantRef = window.db.collection(TENANTS_COLLECTION).doc(tenantUid);
        const tenantSnap = await tenantRef.get();
        if (tenantSnap.exists) {
            await tenantRef.set(payload, { merge: true });
        } else {
            await tenantRef.set(payload, { merge: true });
        }

        await upsertManagedTenantFromPending(record, tenantUid);
        await deletePendingEverywhere(record);
    }

    async function rejectPendingDirect(record) {
        await deletePendingEverywhere(record);
    }

    async function approvePending(record) {
        if (!window.functions) {
            await approvePendingDirect(record);
        } else {
            const callable = window.functions.httpsCallable('approvePendingApplication');
            let pendingIdForCallable = await getExistingCallablePendingId(record);
            if (!pendingIdForCallable) {
                pendingIdForCallable = await mirrorPendingToCallableCollections(record);
            }

            try {
                await callable({
                    pendingId: pendingIdForCallable,
                    uid: record.uid || '',
                    email: record.email || ''
                });
            } catch (error) {
                const message = getCallableErrorMessage(error);
                console.warn(`approvePendingApplication failed: ${message}. Falling back to direct Firestore flow.`);
                try {
                    await approvePendingDirect(record);
                } catch (directError) {
                    const directMessage = getCallableErrorMessage(directError);
                    throw new Error(
                        `approvePendingApplication failed: ${message}. Direct fallback failed: ${directMessage}. ` +
                        'If this is permission-denied, allow admin create on /tenants/{tenantId} in Firestore rules.'
                    );
                }
            }
        }

        await cleanupLegacyPendingCopies(record);

        if (record.uid) {
            state?.setApprovalState?.(record.uid, 'approved', record.email);
        }

        invalidateTenantsCache();
        if (typeof window.reloadTenantsTable === 'function') {
            await window.reloadTenantsTable();
        }

        const displayName = [record.firstName, record.lastName].filter(Boolean).join(' ') || record.email || 'Tenant';
        notify(`${displayName} approved.`, 'success');
    }

    async function rejectPending(record) {
        if (!window.functions) {
            throw new Error('Cloud Functions is required to reject applications and remove Firebase Authentication accounts.');
        }

        const callable = window.functions.httpsCallable('rejectPendingApplication');
        let pendingIdForCallable = await getExistingCallablePendingId(record);
        if (!pendingIdForCallable) {
            pendingIdForCallable = await mirrorPendingToCallableCollections(record);
        }

        let callableResult;
        try {
            callableResult = await callable({
                pendingId: pendingIdForCallable,
                uid: record.uid || '',
                email: record.email || '',
                requireAuthDeletion: true
            });
        } catch (error) {
            const message = getCallableErrorMessage(error);
            if (!isInternalCallableError(error)) {
                throw new Error(
                    `rejectPendingApplication failed: ${message}. ` +
                    'No fallback was used because authentication deletion is required.'
                );
            }

            // Emergency fallback: still allow removing stuck pending applications from Firestore.
            // Auth deletion is not possible client-side and must be retried via Cloud Function.
            console.warn(`rejectPendingApplication failed with internal error (${message}). Falling back to direct Firestore rejection.`);
            await rejectPendingDirect(record);

            await cleanupLegacyPendingCopies(record);

            if (record.uid) {
                state?.setApprovalState?.(record.uid, 'rejected', record.email);
            }

            notify('Application Rejected', 'error');
            return;
        }

        const resultData = callableResult?.data || {};
        const authDeleted = resultData?.authDeleted === true;
        if (!authDeleted) {
            const reason = String(resultData?.authDeleteError || '').trim();
            if (reason) {
                throw new Error(`Application was rejected, but auth account was not deleted: ${reason}`);
            }
            throw new Error(
                'Application was rejected, but auth account deletion could not be confirmed. ' +
                'Deploy latest Cloud Functions and retry.'
            );
        }

        await cleanupLegacyPendingCopies(record);

        if (record.uid) {
            state?.setApprovalState?.(record.uid, 'rejected', record.email);
        }

        notify('Application Rejected', 'error');
    }

    function findPendingRecordByKey(records, key) {
        const lookup = String(key || '').trim().toLowerCase();
        return records.find((record) => getPendingKey(record) === lookup) || null;
    }

    function openPendingApprovalsModal() {
        if (typeof window.Modal !== 'function') {
            notify('Modal component not available.', 'error');
            return;
        }

        const modal = new Modal({
            title: 'Pending Approvals',
            content: '<div class="pending-approvals-empty"><p>Loading pending applications...</p></div>',
            width: 'large',
            showFooter: false,
            cancelText: 'Close'
        });

        modal.open();

        let records = [];

        const render = async () => {
            records = await fetchPendingApplications();
            modal.setContent(buildModalContent(records));
        };

        render().catch((error) => {
            console.error('Failed to load pending applications:', error);
            modal.setContent('<div class="pending-approvals-empty"><p>Could not load pending applications.</p></div>');
        });

        const modalBody = modal.overlay.querySelector('.modal-body');
        if (!modalBody) return;

        modalBody.addEventListener('click', async (event) => {
            const actionButton = event.target.closest('[data-action]');
            if (!actionButton) return;

            const action = actionButton.dataset.action;
            const pendingId = actionButton.dataset.pendingId;
            const record = findPendingRecordByKey(records, pendingId);
            if (!record) return;

            actionButton.disabled = true;

            try {
                if (action === 'accept') {
                    await approvePending(record);
                } else if (action === 'reject') {
                    await rejectPending(record);
                }

                await render();
            } catch (error) {
                console.error('Pending approval action failed:', error);
                notify(String(error?.message || 'Action failed. Check console for details.'), 'error');
            } finally {
                actionButton.disabled = false;
            }
        });
    }

    document.addEventListener('DOMContentLoaded', () => {
        const button = document.getElementById('pendingApprovalsBtn');
        button?.addEventListener('click', openPendingApprovalsModal);
    });
})();
