(function () {
    const PENDING_APPLICATION_COLLECTIONS = ['pendingApproval'];
    const TENANTS_COLLECTION = 'tenants';
    const MANAGED_TENANTS_COLLECTION = 'managed_tenants';
    const PENDING_STORAGE_KEY = 'quarto_pending_approvals';
    const PENDING_CACHE_UPDATED_EVENT = 'quarto:pending-approvals-updated';
    const PENDING_SEEN_IDS_SESSION_KEY = 'quarto_pending_seen_submission_ids';
    const state = window.QuartoState || null;

    const pendingRecordSubscribers = new Set();

    let pendingRecords = [];
    let pendingRefreshPromise = null;
    let pendingRefreshLoading = false;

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

    function normalizePendingData(data = {}, docId = '', sourceCollection = '') {
        return {
            id: String(docId || data.id || '').trim(),
            uid: String(data.uid || docId || data.id || '').trim(),
            firstName: String(data.firstName || '').trim(),
            lastName: String(data.lastName || '').trim(),
            email: String(data.email || '').trim(),
            phone: String(data.phone || '').trim(),
            gender: String(data.gender || '').trim(),
            createdAt: data.createdAt || data.updatedAt || null,
            sourceCollection: String(sourceCollection || '').trim()
        };
    }

    function normalizePendingRecord(doc, sourceCollection = '') {
        return normalizePendingData(doc.data() || {}, doc.id || '', sourceCollection);
    }

    function getPendingKey(record) {
        return String(record?.id || record?.uid || record?.email || '').trim().toLowerCase();
    }

    function getSeenPendingSubmissionIds() {
        try {
            const parsed = JSON.parse(sessionStorage.getItem(PENDING_SEEN_IDS_SESSION_KEY) || '[]');
            return new Set(Array.isArray(parsed) ? parsed.map((value) => String(value || '').trim().toLowerCase()).filter(Boolean) : []);
        } catch (error) {
            console.warn('Could not parse seen pending approval IDs:', error);
            return new Set();
        }
    }

    function saveSeenPendingSubmissionIds(ids) {
        try {
            sessionStorage.setItem(PENDING_SEEN_IDS_SESSION_KEY, JSON.stringify(Array.from(ids)));
        } catch (error) {
            console.warn('Could not persist seen pending approval IDs:', error);
        }
    }

    function markPendingSubmissionIdsSeen(records) {
        const seenIds = getSeenPendingSubmissionIds();
        (Array.isArray(records) ? records : []).forEach((record) => {
            const key = getPendingKey(record);
            if (key) {
                seenIds.add(key);
            }
        });
        saveSeenPendingSubmissionIds(seenIds);
    }

    function maybeNotifyAboutNewPendingSubmissions(records) {
        const seenIds = getSeenPendingSubmissionIds();
        const unseenRecords = (Array.isArray(records) ? records : [])
            .filter((record) => {
                const key = getPendingKey(record);
                return key && !seenIds.has(key);
            });

        if (!unseenRecords.length) {
            return;
        }

        unseenRecords.forEach(() => {
            notify('New tenant submission received. Use Refresh in Pending Approvals to load it.', 'success');
        });

        unseenRecords.forEach((record) => {
            const key = getPendingKey(record);
            if (key) {
                seenIds.add(key);
            }
        });
        saveSeenPendingSubmissionIds(seenIds);
    }

    function setPendingRefreshButtonState(isLoading) {
        pendingRefreshLoading = Boolean(isLoading);

        const button = document.getElementById('refreshPendingApprovalsBtn');
        if (!button) return;

        button.disabled = pendingRefreshLoading;
        button.classList.toggle('spinning', pendingRefreshLoading);
        button.classList.toggle('is-loading', pendingRefreshLoading);
        button.textContent = pendingRefreshLoading ? 'Refreshing...' : 'Refresh';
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
        const refreshDisabled = pendingRefreshLoading ? 'disabled aria-disabled="true"' : '';
        const refreshLabel = pendingRefreshLoading ? 'Refreshing...' : 'Refresh';

        const toolbarHtml = `
            <div class="pending-approvals-toolbar">
                <button
                    type="button"
                    id="refreshPendingApprovalsBtn"
                    class="audit-refresh-btn"
                    data-action="refresh-pending-approvals"
                    ${refreshDisabled}
                >${escapeHtml(refreshLabel)}</button>
            </div>
        `;

        if (!records.length) {
            return `
                ${toolbarHtml}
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

        return `
            ${toolbarHtml}
            <div class="pending-approvals-list">${itemsHtml}</div>
        `;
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
            return () => { };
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

    async function fetchPendingApplications() {
        if (!window.db) {
            throw new Error('Firestore is not initialized.');
        }

        const sources = [];

        for (const collectionName of PENDING_APPLICATION_COLLECTIONS) {
            try {
                const snapshot = await window.db.collection(collectionName)
                    .where('status', '==', 'pending')
                    .orderBy('createdAt', 'desc')
                    .limit(20)
                    .get();
                sources.push({ collectionName, docs: snapshot.docs || [] });
            } catch (error) {
                console.warn(`Could not read ${collectionName}:`, error);
            }
        }

        return mergePendingRecordsFromSources(sources);
    }

    async function refreshPendingApplicationsOnce(options = {}) {
        if (pendingRefreshPromise) {
            return pendingRefreshPromise;
        }

        const showError = options?.showError === true;
        const showPrompt = options?.showPrompt === true;

        pendingRefreshPromise = (async () => {
            setPendingRefreshButtonState(true);

            try {
                const records = await fetchPendingApplications();
                const nextRecords = setPendingRecords(records);

                if (showPrompt) {
                    maybeNotifyAboutNewPendingSubmissions(nextRecords);
                } else {
                    markPendingSubmissionIdsSeen(nextRecords);
                }

                return nextRecords;
            } catch (error) {
                if (showError) {
                    notify('Could not refresh pending approvals right now.', 'error');
                }
                throw error;
            } finally {
                setPendingRefreshButtonState(false);
            }
        })();

        try {
            return await pendingRefreshPromise;
        } finally {
            pendingRefreshPromise = null;
        }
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
            } else if (email) {
                // Also check by email in case the uid field differs
                const emailSnap = await window.db
                    .collection(MANAGED_TENANTS_COLLECTION)
                    .where('email', '==', email)
                    .limit(1)
                    .get();

                if (!emailSnap.empty) {
                    const emailDoc = emailSnap.docs[0];
                    const emailData = emailDoc.data() || {};
                    managedDocId = String(emailDoc.id || '').trim();
                    managedTenantId = Number(emailData.id || managedDocId || 0) || Date.now();
                }
            }
        } catch (error) {
            console.warn('Could not query existing managed_tenants:', error);
        }

        if (!managedDocId) {
            managedTenantId = Date.now();
            managedDocId = String(managedTenantId);
        }

        const now = firebase.firestore.FieldValue.serverTimestamp();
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
            uid: tenantUid,
            updatedAt: now,
            isDeleted: false
        };

        await window.db.collection(MANAGED_TENANTS_COLLECTION).doc(managedDocId).set(payload, { merge: true });

        // Return the payload + docId so the caller can inject it into local state
        // without forcing a follow-up Firestore refresh.
        return { ...payload, _docId: managedDocId, updatedAt: new Date().toISOString() };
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
            approvedBy: String(window.auth?.currentUser?.uid || '').trim(),
            isDeleted: false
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
                console.warn(`approvePendingApplication failed: ${message}. Checking if server already approved...`);

                // ── Guard: Check if the Cloud Function ALREADY approved on the server ──
                // The function may have succeeded in Firestore but failed returning the
                // HTTP response (e.g. IAM / timeout). Don't create duplicates.
                let alreadyApproved = false;
                try {
                    const tenantUid = getTenantUidFromRecord(record);
                    if (tenantUid) {
                        const tenantSnap = await window.db.collection(TENANTS_COLLECTION).doc(tenantUid).get();
                        if (tenantSnap.exists && tenantSnap.data()?.approvalState === 'approved') {
                            alreadyApproved = true;
                        }
                    }
                } catch (checkError) {
                    console.warn('Could not verify server-side approval status:', checkError);
                }

                if (alreadyApproved) {
                    console.info('Tenant already approved on server. Skipping fallback to avoid duplicates.');
                } else {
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
        }

        await cleanupLegacyPendingCopies(record);

        if (record.uid) {
            state?.setApprovalState?.(record.uid, 'approved', record.email);
        }

        removePendingRecordLocally(record);

        // ── Inject the new tenant into local render state immediately ──
        // This gives instant UI feedback with zero extra Firestore reads.
        // A later manual refresh will reconcile the tenants table with Firestore.
        if (typeof window.injectApprovedTenantLocally === 'function') {
            window.injectApprovedTenantLocally(record);
        } else {
            // Fallback: full re-fetch if local inject is not available
            invalidateTenantsCache();
            if (typeof window.reloadTenantsTable === 'function') {
                await window.reloadTenantsTable();
            }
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

        // Do NOT create or merge a tenant document when rejecting an application.
        // Rejection should remove the pending application and (if available)
        // the callable Cloud Function will handle Auth deletion. Creating a
        // placeholder `tenants/{uid}` document for rejected users causes
        // confusing 'undefined' entries and duplicates in the tenants table.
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

            try {
                const callableResult = await callable({
                    pendingId: pendingIdForCallable,
                    uid: record.uid || '',
                    email: record.email || '',
                    requireAuthDeletion: true
                });

                const resultData = callableResult?.data || {};
                const authDeleted = resultData?.authDeleted === true;
                if (!authDeleted) {
                    const reason = String(resultData?.authDeleteError || '').trim();
                    console.warn(
                        'Application rejected but auth account was not deleted.',
                        reason ? `Reason: ${reason}` : 'Deploy latest Cloud Functions and retry.'
                    );
                }
            } catch (error) {
                const message = getCallableErrorMessage(error);
                console.warn(`rejectPendingApplication callable failed: ${message}. Falling back to direct Firestore rejection.`);

                // Fallback: reject via direct Firestore writes (skips Auth deletion).
                // Auth account cleanup will need to be done manually or on next deploy.
                try {
                    await rejectPendingDirect(record);
                    notify(
                        'Application rejected. The user account may still need manual review.',
                        'warning'
                    );
                } catch (directError) {
                    const directMessage = getCallableErrorMessage(directError);
                    throw new Error(
                        `rejectPendingApplication failed: ${message}. Direct fallback also failed: ${directMessage}.`
                    );
                }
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
            notify('Unable to open this dialog right now.', 'error');
            return;
        }

        let records = getPendingRecords();
        let unsubscribeRecordUpdates = () => { };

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

        const shouldRefreshOnOpen = records.length === 0;

        if (shouldRefreshOnOpen) {
            if (records.length === 0) {
                pendingRefreshLoading = true;
                modal.setContent(buildModalContent([]).replace(
                    '<p>No pending approvals at this time.</p>',
                    '<p>Loading pending applications...</p>'
                ));
            }
            refreshPendingApplicationsOnce({ showError: true, showPrompt: true }).catch((error) => {
                console.error('Failed to load pending applications:', error);
                if (records.length === 0) {
                    pendingRefreshLoading = false;
                    modal.setContent(buildModalContent([]).replace(
                        '<p>No pending approvals at this time.</p>',
                        '<p>Could not load pending applications.</p>'
                    ));
                }
            });
        }

        const modalBody = modal.overlay.querySelector('.modal-body');
        if (!modalBody) return;

        // Prevent rapid double actions across the modal and require confirmation
        // before approving or rejecting a pending application.
        let actionInProgress = false;

        modalBody.addEventListener('click', async (event) => {
            const actionButton = event.target.closest('[data-action]');
            if (!actionButton) return;

            const action = String(actionButton.dataset.action || '').trim();
            if (action === 'refresh-pending-approvals') {
                // Keep refresh separate and allow it when nothing else is running
                refreshPendingApplicationsOnce({ showError: true, showPrompt: true }).catch((error) => {
                    console.error('Failed to refresh pending applications:', error);
                });
                return;
            }

            const pendingId = String(actionButton.dataset.pendingId || '').trim();
            const record = findPendingRecordByKey(records, pendingId);
            if (!record) return;

            if (action === 'reject' && !isRejectActionAvailable()) {
                notify(getRejectUnavailableReason(), 'error');
                return;
            }

            if (actionInProgress) {
                notify('Another action is in progress. Please wait.', 'warning');
                return;
            }

            // Show confirmation for accept/reject
            const displayName = [record.firstName, record.lastName].filter(Boolean).join(' ') || record.email || 'Tenant';
            const title = action === 'accept' ? 'Approve Application' : 'Reject Application';
            const message = action === 'accept'
                ? `Are you sure you want to approve ${displayName}?`
                : `Are you sure you want to reject ${displayName}? This will remove the pending application and may delete the user's authentication account.`;

            const confirmed = await (typeof window.showGlobalConfirmationAsync === 'function'
                ? window.showGlobalConfirmationAsync(title, message, { confirmText: action === 'accept' ? 'Approve' : 'Reject', confirmVariant: action === 'accept' ? 'success' : 'danger' })
                : new Promise((res) => res(window.confirm(message))));

            if (!confirmed) return;

            // Lock the modal: disable all accept/reject buttons and the refresh button
            actionInProgress = true;
            const lockSelector = '.pending-approval-btn, #refreshPendingApprovalsBtn';
            const lockButtons = modalBody.querySelectorAll(lockSelector);
            lockButtons.forEach((b) => {
                try { b.disabled = true; b.setAttribute('aria-disabled', 'true'); } catch (e) { /* ignore */ }
                b.classList && b.classList.add('spinning');
            });

            try {
                if (action === 'accept') {
                    await approvePending(record);
                } else if (action === 'reject') {
                    await rejectPending(record);
                }
            } catch (error) {
                console.error('Pending approval action failed:', error);
                const msg = typeof window.getFriendlyErrorMessage === 'function'
                    ? window.getFriendlyErrorMessage(error, 'Action failed. Please try again.')
                    : 'Action failed. Please try again.';
                notify(msg, 'error');
            } finally {
                actionInProgress = false;
                // Re-enable buttons in the (potentially re-rendered) modal body
                const unlockButtons = modalBody.querySelectorAll(lockSelector);
                unlockButtons.forEach((b) => {
                    try { b.disabled = false; b.setAttribute('aria-disabled', 'false'); } catch (e) { /* ignore */ }
                    b.classList && b.classList.remove('spinning');
                });
            }
        });
    }

    document.addEventListener('DOMContentLoaded', async () => {
        const button = document.getElementById('pendingApprovalsBtn');
        button?.addEventListener('click', openPendingApprovalsModal);

        const syncPendingRecordsFromCache = () => {
            const cachedRecords = getCachedPendingRecords();
            setPendingRecords(cachedRecords, { skipCacheSync: true });
        };

        syncPendingRecordsFromCache();
        markPendingSubmissionIdsSeen(getCachedPendingRecords());
        window.addEventListener(PENDING_CACHE_UPDATED_EVENT, syncPendingRecordsFromCache);

        refreshPendingApplicationsOnce({ showPrompt: true }).catch((error) => {
            console.error('Failed to bootstrap pending approvals:', error);
        });
    });
})();
