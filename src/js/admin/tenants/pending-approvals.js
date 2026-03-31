(function () {
    const PENDING_APPLICATION_COLLECTIONS = ['pendingApproval'];
    const TENANTS_COLLECTION = 'tenants';
    const MANAGED_TENANTS_COLLECTION = 'managed_tenants';
    const PENDING_STORAGE_KEY = 'quarto_pending_approvals';
    const state = window.QuartoState || null;

    const realtimeSnapshotDocsByCollection = new Map();
    const realtimeListenerErrors = new Set();
    const realtimeUnsubscribers = [];
    const pendingRecordSubscribers = new Set();

    let hasAnyRealtimeListener = false;
    let pendingRecords = [];

    function notify(message, type = 'success') {
        if (typeof window.showNotification === 'function') {
            window.showNotification(message, type);
            return;
        }
        console.log(String(message || ''));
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
            gender: String(data.gender || '').trim(),
            createdAt: data.createdAt || data.updatedAt || null,
            sourceCollection: String(sourceCollection || '').trim()
        };
    }

    function getPendingKey(record) {
        return String(record?.id || record?.uid || record?.email || '').trim().toLowerCase();
    }

    function mergePendingRecordsFromSources(sources) {
        const mergedByKey = new Map();

        sources.forEach(({ collectionName, docs }) => {
            (docs || []).forEach((doc) => {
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

    function isAdminSession() {
        const session = typeof state?.getActiveSession === 'function' ? state.getActiveSession() : null;
        return String(session?.role || '').trim().toLowerCase() === 'admin';
    }

    function isRejectActionAvailable() {
        // Spark-friendly: rejection is a Firestore write/delete, so we only need Firestore + an admin session.
        return Boolean(window.db) && isAdminSession();
    }

    function getRejectUnavailableReason() {
        return 'Reject requires admin access.';
    }

    function buildModalContent(records) {
        const rejectAvailable = isRejectActionAvailable();
        const rejectTitle = rejectAvailable ? 'Reject application' : getRejectUnavailableReason();
        const rejectLabel = rejectAvailable ? 'Reject' : 'Reject (admin required)';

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
                        <button
                            type="button"
                            class="pending-approval-btn reject"
                            data-action="reject"
                            data-pending-id="${escapeHtml(key)}"
                            ${rejectAvailable ? '' : 'disabled aria-disabled="true"'}
                            title="${escapeHtml(rejectTitle)}"
                        >${escapeHtml(rejectLabel)}</button>
                    </div>
                </article>
            `;
        }).join('');

        return `<div class="pending-approvals-list">${itemsHtml}</div>`;
    }

    function parseJSONArray(rawValue) {
        if (!rawValue) return [];

        try {
            const parsed = JSON.parse(rawValue);
            return Array.isArray(parsed) ? parsed : [];
        } catch (error) {
            console.warn('Could not parse pending approvals cache:', error);
            return [];
        }
    }

    function getCachedPendingRecords() {
        const fromState = state?.getPendingApprovals?.();
        if (Array.isArray(fromState)) {
            return fromState;
        }

        return parseJSONArray(localStorage.getItem(PENDING_STORAGE_KEY));
    }

    function syncPendingApprovalsCache(records) {
        const safeRecords = Array.isArray(records) ? records : [];

        if (typeof state?.savePendingApprovals === 'function') {
            state.savePendingApprovals(safeRecords);
            return;
        }

        try {
            localStorage.setItem(PENDING_STORAGE_KEY, JSON.stringify(safeRecords));
        } catch (error) {
            console.warn('Could not sync pending approvals cache:', error);
        }
    }

    function renderPendingApprovalsBadge(count) {
        const button = document.getElementById('pendingApprovalsBtn');
        const badge = document.getElementById('pendingApprovalsBadge');
        if (!button || !badge) return;

        const safeCount = Number.isFinite(count) ? Math.max(0, count) : 0;
        if (safeCount <= 0) {
            badge.textContent = '0';
            badge.hidden = true;
            button.setAttribute('aria-label', 'Pending Approvals');
            return;
        }

        badge.hidden = false;
        badge.textContent = safeCount > 99 ? '99+' : String(safeCount);
        button.setAttribute('aria-label', `Pending Approvals (${safeCount} waiting)`);
    }

    function notifyPendingRecordSubscribers(records) {
        pendingRecordSubscribers.forEach((subscriber) => {
            try {
                subscriber([...records]);
            } catch (error) {
                console.warn('Pending approvals subscriber callback failed:', error);
            }
        });
    }

    function setPendingRecords(nextRecords, options = {}) {
        pendingRecords = Array.isArray(nextRecords) ? [...nextRecords] : [];

        renderPendingApprovalsBadge(pendingRecords.length);

        if (!options.skipCacheSync) {
            syncPendingApprovalsCache(pendingRecords);
        }

        notifyPendingRecordSubscribers(pendingRecords);
        return [...pendingRecords];
    }

    function getPendingRecords() {
        return [...pendingRecords];
    }

    function subscribePendingRecords(callback) {
        if (typeof callback !== 'function') {
            return () => {};
        }

        pendingRecordSubscribers.add(callback);

        try {
            callback(getPendingRecords());
        } catch (error) {
            console.warn('Pending approvals initial callback failed:', error);
        }

        return () => {
            pendingRecordSubscribers.delete(callback);
        };
    }

    function getRealtimeSourceEntries() {
        const entries = [];

        realtimeSnapshotDocsByCollection.forEach((docs, collectionName) => {
            entries.push({ collectionName, docs });
        });

        return entries;
    }

    function hasUsableRealtimeSource() {
        if (!hasAnyRealtimeListener) return false;

        if (realtimeSnapshotDocsByCollection.size > 0) {
            return true;
        }

        return realtimeListenerErrors.size < PENDING_APPLICATION_COLLECTIONS.length;
    }

    function refreshPendingRecordsFromRealtimeSnapshots() {
        const records = mergePendingRecordsFromSources(getRealtimeSourceEntries());
        setPendingRecords(records);
    }

    function startPendingRealtimeSync() {
        if (!window.db) {
            return false;
        }

        PENDING_APPLICATION_COLLECTIONS.forEach((collectionName) => {
            try {
                const unsubscribe = window.db.collection(collectionName).onSnapshot(
                    (snapshot) => {
                        realtimeListenerErrors.delete(collectionName);
                        realtimeSnapshotDocsByCollection.set(collectionName, snapshot.docs || []);
                        refreshPendingRecordsFromRealtimeSnapshots();
                    },
                    (error) => {
                        realtimeListenerErrors.add(collectionName);
                        realtimeSnapshotDocsByCollection.delete(collectionName);
                        console.warn(`Realtime pending listener failed for ${collectionName}:`, error);
                        refreshPendingRecordsFromRealtimeSnapshots();
                    }
                );

                hasAnyRealtimeListener = true;
                realtimeUnsubscribers.push(unsubscribe);
            } catch (error) {
                realtimeListenerErrors.add(collectionName);
                console.warn(`Could not attach realtime pending listener for ${collectionName}:`, error);
            }
        });

        return hasAnyRealtimeListener;
    }

    function stopPendingRealtimeSync() {
        while (realtimeUnsubscribers.length > 0) {
            const unsubscribe = realtimeUnsubscribers.pop();
            if (typeof unsubscribe !== 'function') continue;

            try {
                unsubscribe();
            } catch (error) {
                console.warn('Error while unsubscribing pending listener:', error);
            }
        }
    }

    async function fetchPendingApplications() {
        if (!window.db) {
            throw new Error('Firestore is not initialized.');
        }

        const sources = [];

        for (const collectionName of PENDING_APPLICATION_COLLECTIONS) {
            try {
                const snapshot = await window.db.collection(collectionName).get();
                sources.push({ collectionName, docs: snapshot.docs || [] });
            } catch (error) {
                console.warn(`Could not read ${collectionName}:`, error);
            }
        }

        return mergePendingRecordsFromSources(sources);
    }

    async function refreshPendingApplicationsOnce() {
        const records = await fetchPendingApplications();
        return setPendingRecords(records);
    }

    function removePendingRecordLocally(record) {
        const targetKey = getPendingKey(record);
        if (!targetKey) return;

        const nextRecords = getPendingRecords().filter((item) => getPendingKey(item) !== targetKey);
        setPendingRecords(nextRecords);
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

    function buildPendingPayload(record) {
        const now = firebase.firestore.FieldValue.serverTimestamp();
        const fallbackUid = String(record?.uid || record?.id || '').trim();
        const email = String(record?.email || '').trim().toLowerCase();

        const payload = {
            uid: fallbackUid,
            email,
            firstName: String(record?.firstName || '').trim(),
            lastName: String(record?.lastName || '').trim(),
            phone: String(record?.phone || '').trim(),
            gender: String(record?.gender || '').trim(),
            role: 'tenant',
            status: 'pending',
            termsCondition: true,
            createdAt: record?.createdAt || now,
            updatedAt: now
        };

        if (!payload.gender) {
            delete payload.gender;
        }

        return payload;
    }

    async function getExistingCallablePendingId(record) {
        if (!window.db) {
            throw new Error('Firestore is not initialized.');
        }

        const idCandidates = getPendingDocIdCandidates(record);
        for (const id of idCandidates) {
            const pendingSnap = await window.db.collection('pendingApproval').doc(id).get();
            if (pendingSnap.exists) return id;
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
        await window.db.collection('pendingApproval').doc(fallbackId).set(payload, { merge: true });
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
        const gender = String(record?.gender || '').trim();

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
            gender,
            id: managedTenantId,
            lastName,
            leaseEnd: '',
            paymentStatus: 'No Status',
            phone,
            registrationDate,
            rent: 0,
            room: '',
            status: 'No Status',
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
            gender: String(record?.gender || '').trim(),
            role: 'tenant',
            approvalState: 'approved',
            createdAt: record?.createdAt || now,
            updatedAt: now,
            approvedAt: now,
            approvedBy: String(window.auth?.currentUser?.uid || '').trim()
        };

        const tenantRef = window.db.collection(TENANTS_COLLECTION).doc(tenantUid);
        await tenantRef.set(payload, { merge: true });

        await upsertManagedTenantFromPending(record, tenantUid);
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

        removePendingRecordLocally(record);

        invalidateTenantsCache();
        if (typeof window.reloadTenantsTable === 'function') {
            await window.reloadTenantsTable();
        }

        const displayName = [record.firstName, record.lastName].filter(Boolean).join(' ') || record.email || 'Tenant';
        const approvedEntry = {
            action: 'tenant_application_approved',
            icon: '✅',
            summaryText: `Approved application for ${displayName}`,
            details: `Approved a pending tenant application for ${displayName}.`,
            targetType: 'tenant',
            targetId: String(record.uid || ''),
            targetLabel: displayName,
            before: record,
            after: {
                ...record,
                approvalState: 'approved',
            },
        };
        if (typeof state?.recordAuditLog === 'function') {
            state.recordAuditLog(approvedEntry);
        } else {
            state?.pushAdminRecentActivity?.(approvedEntry);
        }
        notify(`${displayName} approved.`, 'success');
    }

    async function rejectPendingDirect(record) {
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
            gender: String(record?.gender || '').trim(),
            role: 'tenant',
            approvalState: 'rejected',
            createdAt: record?.createdAt || now,
            updatedAt: now,
            rejectedAt: now,
            rejectedBy: String(window.auth?.currentUser?.uid || '').trim()
        };

        const tenantRef = window.db.collection(TENANTS_COLLECTION).doc(tenantUid);
        await tenantRef.set(payload, { merge: true });

        await deletePendingEverywhere(record);
    }

    async function rejectPending(record) {
        if (!window.functions) {
            await rejectPendingDirect(record);
        } else {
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
                throw new Error(
                    `rejectPendingApplication failed: ${message}. ` +
                    'No fallback was used because authentication deletion is required.'
                );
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
        }

        await cleanupLegacyPendingCopies(record);

        if (record.uid) {
            state?.setApprovalState?.(record.uid, 'rejected', record.email);
        }

        removePendingRecordLocally(record);

        const displayName = [record.firstName, record.lastName].filter(Boolean).join(' ') || record.email || 'Tenant';
        const rejectedEntry = {
            action: 'tenant_application_rejected',
            icon: '❌',
            summaryText: `Rejected application for ${displayName}`,
            details: `Rejected a pending tenant application for ${displayName}.`,
            targetType: 'tenant',
            targetId: String(record.uid || ''),
            targetLabel: displayName,
            before: record,
            after: {
                ...record,
                approvalState: 'rejected',
            },
        };
        if (typeof state?.recordAuditLog === 'function') {
            state.recordAuditLog(rejectedEntry);
        } else {
            state?.pushAdminRecentActivity?.(rejectedEntry);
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

        let records = getPendingRecords();
        let unsubscribeRecordUpdates = () => {};

        const modal = new Modal({
            title: 'Pending Approvals',
            content: buildModalContent(records),
            width: 'large',
            showFooter: true,
            cancelText: 'Close',
            onClose: () => {
                unsubscribeRecordUpdates();
            }
        });

        modal.open();

        unsubscribeRecordUpdates = subscribePendingRecords((nextRecords) => {
            records = Array.isArray(nextRecords) ? [...nextRecords] : [];
            modal.setContent(buildModalContent(records));
        });

        if (!hasUsableRealtimeSource() && records.length === 0) {
            modal.setContent('<div class="pending-approvals-empty"><p>Loading pending applications...</p></div>');
            refreshPendingApplicationsOnce().catch((error) => {
                console.error('Failed to load pending applications:', error);
                modal.setContent('<div class="pending-approvals-empty"><p>Could not load pending applications.</p></div>');
            });
        }

        const modalBody = modal.overlay.querySelector('.modal-body');
        if (!modalBody) return;

        modalBody.addEventListener('click', async (event) => {
            const actionButton = event.target.closest('[data-action]');
            if (!actionButton) return;

            const action = actionButton.dataset.action;
            const pendingId = actionButton.dataset.pendingId;
            const record = findPendingRecordByKey(records, pendingId);
            if (!record) return;

            if (action === 'reject' && !isRejectActionAvailable()) {
                notify(getRejectUnavailableReason(), 'error');
                return;
            }

            actionButton.disabled = true;

            try {
                if (action === 'accept') {
                    await approvePending(record);
                } else if (action === 'reject') {
                    await rejectPending(record);
                }

                if (!hasUsableRealtimeSource()) {
                    await refreshPendingApplicationsOnce();
                }
            } catch (error) {
                console.error('Pending approval action failed:', error);
                notify(String(error?.message || 'Action failed. Check console for details.'), 'error');
            } finally {
                actionButton.disabled = false;
            }
        });
    }

    document.addEventListener('DOMContentLoaded', async () => {
        const button = document.getElementById('pendingApprovalsBtn');
        button?.addEventListener('click', openPendingApprovalsModal);

        const cachedRecords = getCachedPendingRecords();
        setPendingRecords(cachedRecords, { skipCacheSync: true });

        const realtimeStarted = startPendingRealtimeSync();
        if (!realtimeStarted) {
            try {
                await refreshPendingApplicationsOnce();
            } catch (error) {
                console.warn('Could not initialize pending approvals from Firestore:', error);
            }
        }

        window.addEventListener('beforeunload', stopPendingRealtimeSync);
    });
})();
