/**
 * waiting-approval.js
 * Flow:
 * 1) Verified tenant lands here after verify-code.
 * 2) Stay here while application is pending.
 * 3) Redirect to tenant dashboard once approved.
 * 4) Sign out + back to sign-in when Done is clicked.
 */

document.addEventListener('DOMContentLoaded', () => {
    const doneBtn = document.getElementById('waitingDoneBtn');
    const state = window.QuartoState || null;
    const SIGNUP_DRAFT_KEY = 'quarto_signup_draft';
    const PENDING_SUBMIT_MAX_RETRIES = 3;
    const PENDING_RETRY_COOLDOWN_MS = 4000;

    let tenantUnsubscribe = null;
    let pendingUnsubscribe = null;
    let authUnsubscribe = null;
    let isNavigating = false;
    let pendingSubmitInFlight = null;
    let pendingSubmitLastFailureAt = 0;
    let hasAttemptedPendingRecoverySubmit = false;

    function delay(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    function isPermissionDeniedError(error) {
        const code = String(error?.code || '').trim().toLowerCase();
        const message = String(error?.message || '').trim().toLowerCase();
        return code.includes('permission-denied') || message.includes('permission-denied');
    }

    function normalizeApprovalState(value) {
        const normalized = String(value || '').trim().toLowerCase();
        if (normalized === 'pending' || normalized === 'approved' || normalized === 'rejected') {
            return normalized;
        }
        return '';
    }

    function isTerminalApprovalState(value) {
        const normalized = normalizeApprovalState(value);
        return normalized === 'approved' || normalized === 'rejected';
    }

    function buildPendingSubmissionResult(result = {}) {
        return {
            ok: result?.ok !== false,
            pendingId: String(result?.pendingId || '').trim(),
            tenantUid: String(result?.tenantUid || '').trim(),
            status: normalizeApprovalState(result?.status) || 'pending',
            skipped: result?.skipped === true,
            reason: String(result?.reason || '').trim()
        };
    }

    function cleanupListeners() {
        if (typeof tenantUnsubscribe === 'function') {
            tenantUnsubscribe();
            tenantUnsubscribe = null;
        }
        if (typeof pendingUnsubscribe === 'function') {
            pendingUnsubscribe();
            pendingUnsubscribe = null;
        }
    }

    function cleanupPageListeners() {
        cleanupListeners();
        if (typeof authUnsubscribe === 'function') {
            authUnsubscribe();
            authUnsubscribe = null;
        }
    }

    function navigateTo(path) {
        if (isNavigating) return;
        isNavigating = true;
        cleanupPageListeners();
        window.location.href = path;
    }

    async function signOutToSignIn() {
        cleanupPageListeners();
        state?.clearActiveSession?.();

        if (window.auth && typeof window.auth.signOut === 'function') {
            try {
                await window.auth.signOut();
            } catch (error) {
                console.error('Sign out failed on waiting approval page:', error);
            }
        }

        navigateTo('./sign-in.html');
    }

    function setPendingSession(user, profile) {
        const firstName = String(profile?.firstName || '').trim();
        const lastName = String(profile?.lastName || '').trim();

        state?.setApprovalState?.(user.uid, 'pending', user.email);
        state?.setActiveSession?.({
            uid: user.uid,
            email: user.email,
            role: 'tenant',
            firstName,
            lastName
        });
    }

    function getNamePartsFromDisplayName(displayName) {
        const raw = String(displayName || '').trim();
        if (!raw) return { firstName: '', lastName: '' };

        const parts = raw.split(/\s+/).filter(Boolean);
        if (parts.length === 0) return { firstName: '', lastName: '' };
        if (parts.length === 1) return { firstName: parts[0], lastName: '' };

        return {
            firstName: parts[0],
            lastName: parts.slice(1).join(' ')
        };
    }

    function getSignupDraftForUser(user) {
        if (!user) return {};

        try {
            const raw = localStorage.getItem(SIGNUP_DRAFT_KEY);
            if (!raw) return {};

            const draft = JSON.parse(raw) || {};
            const draftUid = String(draft.uid || '').trim();
            const draftEmail = String(draft.email || '').trim().toLowerCase();
            const uid = String(user.uid || '').trim();
            const email = String(user.email || '').trim().toLowerCase();

            const matchesUser = (draftUid && draftUid === uid) || (draftEmail && draftEmail === email);
            return matchesUser ? draft : {};
        } catch (error) {
            console.warn('Invalid signup draft JSON:', error);
            return {};
        }
    }

    function clearSignupDraftForUser(user) {
        if (!user) return;

        try {
            const raw = localStorage.getItem(SIGNUP_DRAFT_KEY);
            if (!raw) return;

            const draft = JSON.parse(raw) || {};
            const draftUid = String(draft.uid || '').trim();
            const draftEmail = String(draft.email || '').trim().toLowerCase();
            const uid = String(user.uid || '').trim();
            const email = String(user.email || '').trim().toLowerCase();
            const matchesUser = (draftUid && draftUid === uid) || (draftEmail && draftEmail === email);

            if (matchesUser) {
                localStorage.removeItem(SIGNUP_DRAFT_KEY);
            }
        } catch {
            localStorage.removeItem(SIGNUP_DRAFT_KEY);
        }
    }

    async function getTenantSnapshotByUid(uid) {
        let tenantSnap = null;

        try {
            tenantSnap = await window.db.collection('tenants').doc(uid).get();
        } catch (error) {
            console.warn('Could not read tenant doc:', error);
        }

        if (tenantSnap?.exists) return tenantSnap;
        return tenantSnap || { exists: false, data: () => ({}) };
    }

    async function getTerminalPendingSubmissionResult(user, tenantData = {}) {
        const initialApproval = normalizeApprovalState(tenantData?.approvalState);
        if (isTerminalApprovalState(initialApproval)) {
            return buildPendingSubmissionResult({
                pendingId: user?.uid || '',
                tenantUid: user?.uid || '',
                status: initialApproval,
                skipped: true,
                reason: `tenant-already-${initialApproval}`
            });
        }

        const tenantSnap = await getTenantSnapshotByUid(user?.uid);
        const latestTenantData = tenantSnap.exists ? (tenantSnap.data() || {}) : {};
        const latestApproval = normalizeApprovalState(latestTenantData.approvalState);
        if (isTerminalApprovalState(latestApproval)) {
            return buildPendingSubmissionResult({
                pendingId: user?.uid || '',
                tenantUid: user?.uid || '',
                status: latestApproval,
                skipped: true,
                reason: `tenant-already-${latestApproval}`
            });
        }

        return null;
    }

    async function submitPendingApplicationDirectFallback(user, payload = {}) {
        if (!window.db || !user) {
            throw new Error('Firestore or user session is unavailable for pending fallback submission.');
        }

        const now = firebase.firestore.FieldValue.serverTimestamp();
        const pendingPayload = {
            uid: String(user.uid || '').trim(),
            email: String(user.email || payload.email || '').trim().toLowerCase(),
            firstName: String(payload.firstName || '').trim(),
            lastName: String(payload.lastName || '').trim(),
            phone: String(payload.phone || '').trim(),
            gender: String(payload.gender || '').trim(),
            role: 'tenant',
            status: 'pending',
            termsCondition: payload.termsCondition !== false,
            createdAt: now,
            updatedAt: now
        };

        if (!pendingPayload.gender) {
            delete pendingPayload.gender;
        }

        const refs = [
            window.db.collection('pendingApproval').doc(user.uid)
        ];

        let hasWriteSuccess = false;
        let lastError = null;

        for (const ref of refs) {
            for (let attempt = 1; attempt <= PENDING_SUBMIT_MAX_RETRIES; attempt += 1) {
                try {
                    const terminalResult = await getTerminalPendingSubmissionResult(user);
                    if (terminalResult) return terminalResult;

                    await user.reload();
                    await user.getIdToken(true);
                    await ref.set(pendingPayload, { merge: true });
                    hasWriteSuccess = true;
                    break;
                } catch (error) {
                    lastError = error;
                    console.warn(`Pending fallback write failed (attempt ${attempt}/${PENDING_SUBMIT_MAX_RETRIES}):`, error);

                    const shouldRetry = attempt < PENDING_SUBMIT_MAX_RETRIES && isPermissionDeniedError(error);
                    if (!shouldRetry) break;

                    await delay(700 * attempt);
                }
            }
        }

        if (!hasWriteSuccess) {
            throw lastError || new Error('Pending fallback write failed.');
        }

        return buildPendingSubmissionResult({
            pendingId: user.uid,
            tenantUid: user.uid,
            status: 'pending',
            skipped: false,
            reason: 'pending-application-created-via-fallback'
        });
    }

    async function getPendingSnapshotByUid(uid) {
        let pendingSnap = null;

        try {
            pendingSnap = await window.db.collection('pendingApproval').doc(uid).get();
        } catch (error) {
            console.warn('Could not read pendingApproval doc:', error);
        }

        if (pendingSnap?.exists) return pendingSnap;
        return pendingSnap || { exists: false, data: () => ({}) };
    }

    async function submitPendingApplicationFromWaitingIfNeeded(user, tenantData = {}) {
        if (!user?.emailVerified) {
            return buildPendingSubmissionResult({
                ok: false,
                status: 'pending',
                skipped: true,
                reason: 'email-not-verified'
            });
        }

        const terminalResult = await getTerminalPendingSubmissionResult(user, tenantData);
        if (terminalResult) {
            clearSignupDraftForUser(user);
            return terminalResult;
        }

        const existingPendingSnap = await getPendingSnapshotByUid(user.uid);
        if (existingPendingSnap.exists) {
            clearSignupDraftForUser(user);
            return buildPendingSubmissionResult({
                pendingId: user.uid,
                tenantUid: user.uid,
                status: 'pending',
                skipped: true,
                reason: 'pending-application-exists'
            });
        }
        if (pendingSubmitInFlight) return pendingSubmitInFlight;
        if (hasAttemptedPendingRecoverySubmit) {
            return buildPendingSubmissionResult({
                pendingId: user.uid,
                tenantUid: user.uid,
                status: 'pending',
                skipped: true,
                reason: 'waiting-recovery-already-attempted'
            });
        }
        if (Date.now() - pendingSubmitLastFailureAt < PENDING_RETRY_COOLDOWN_MS) {
            return buildPendingSubmissionResult({
                pendingId: user.uid,
                tenantUid: user.uid,
                status: 'pending',
                skipped: true,
                reason: 'waiting-recovery-cooldown-active'
            });
        }

        const signupDraft = getSignupDraftForUser(user);
        const localProfile = state?.getTenantProfile?.(user.uid) || {};
        const displayName = getNamePartsFromDisplayName(user.displayName);

        const firstName = String(
            tenantData.firstName ||
            signupDraft.firstName ||
            localProfile.firstName ||
            displayName.firstName ||
            ''
        ).trim();

        const lastName = String(
            tenantData.lastName ||
            signupDraft.lastName ||
            localProfile.lastName ||
            displayName.lastName ||
            ''
        ).trim();

        const phone = String(
            tenantData.phone ||
            signupDraft.phone ||
            localProfile.phone ||
            ''
        ).trim();

        const gender = String(
            tenantData.gender ||
            signupDraft.gender ||
            localProfile.gender ||
            ''
        ).trim();

        const payload = {
            firstName,
            lastName,
            phone,
            gender,
            termsCondition: signupDraft.termsCondition !== false
        };

        pendingSubmitInFlight = (async () => {
            const [refreshedTenantSnap, refreshedPendingSnap] = await Promise.all([
                getTenantSnapshotByUid(user.uid),
                getPendingSnapshotByUid(user.uid)
            ]);
            const refreshedTenantData = refreshedTenantSnap.exists ? (refreshedTenantSnap.data() || {}) : {};
            const refreshedApproval = normalizeApprovalState(refreshedTenantData.approvalState);

            if (isTerminalApprovalState(refreshedApproval)) {
                clearSignupDraftForUser(user);
                return buildPendingSubmissionResult({
                    pendingId: user.uid,
                    tenantUid: user.uid,
                    status: refreshedApproval,
                    skipped: true,
                    reason: `tenant-already-${refreshedApproval}`
                });
            }

            if (refreshedPendingSnap.exists) {
                clearSignupDraftForUser(user);
                return buildPendingSubmissionResult({
                    pendingId: user.uid,
                    tenantUid: user.uid,
                    status: 'pending',
                    skipped: true,
                    reason: 'pending-application-exists-after-recheck'
                });
            }

            hasAttemptedPendingRecoverySubmit = true;

            if (!window.functions || typeof window.functions.httpsCallable !== 'function') {
                try {
                    const fallbackResult = await submitPendingApplicationDirectFallback(user, payload);
                    clearSignupDraftForUser(user);
                    return fallbackResult;
                } catch (fallbackError) {
                    console.warn('Pending fallback unavailable on waiting page:', fallbackError);
                    pendingSubmitLastFailureAt = Date.now();
                    return buildPendingSubmissionResult({
                        ok: false,
                        pendingId: user.uid,
                        tenantUid: user.uid,
                        status: 'pending',
                        skipped: true,
                        reason: 'waiting-recovery-fallback-failed'
                    });
                }
            }

            const callable = window.functions.httpsCallable('submitPendingApplication');

            try {
                await user.reload();
                await user.getIdToken(true);
                const callableResult = await callable(payload);
                const result = buildPendingSubmissionResult({
                    pendingId: user.uid,
                    tenantUid: user.uid,
                    status: 'pending',
                    ...(callableResult?.data || {})
                });
                clearSignupDraftForUser(user);
                return result;
            } catch (firstError) {
                try {
                    await user.reload();
                    await user.getIdToken(true);
                    const callableResult = await callable(payload);
                    const result = buildPendingSubmissionResult({
                        pendingId: user.uid,
                        tenantUid: user.uid,
                        status: 'pending',
                        ...(callableResult?.data || {})
                    });
                    clearSignupDraftForUser(user);
                    return result;
                } catch (secondError) {
                    console.warn('Pending callable failed on waiting page. Attempting Firestore fallback.', secondError || firstError);
                    try {
                        const fallbackResult = await submitPendingApplicationDirectFallback(user, payload);
                        clearSignupDraftForUser(user);
                        return fallbackResult;
                    } catch (fallbackError) {
                        console.warn('Pending submission from waiting-approval failed:', fallbackError);
                        pendingSubmitLastFailureAt = Date.now();
                        return buildPendingSubmissionResult({
                            ok: false,
                            pendingId: user.uid,
                            tenantUid: user.uid,
                            status: 'pending',
                            skipped: true,
                            reason: 'waiting-recovery-submit-failed'
                        });
                    }
                }
            }
        })();

        try {
            return await pendingSubmitInFlight;
        } finally {
            pendingSubmitInFlight = null;
        }
    }

    async function evaluateApprovalState(user) {
        if (!user) {
            navigateTo('./sign-in.html');
            return;
        }

        if (!user.emailVerified) {
            navigateTo('./verify-code.html');
            return;
        }

        try {
            // Force token refresh to ensure Firestore recognizes the email_verified claim immediately
            await user.getIdToken(true);

            const [adminDoc, tenantDoc, pendingDocInitial] = await Promise.all([
                window.db.collection('admins').doc(user.uid).get(),
                window.db.collection('tenants').doc(user.uid).get(),
                getPendingSnapshotByUid(user.uid)
            ]);

            if (adminDoc.exists) {
                navigateTo('../admin/dashboard.html');
                return;
            }

            let tenantData = tenantDoc.exists ? (tenantDoc.data() || {}) : {};
            let approval = normalizeApprovalState(tenantData.approvalState);
            let pendingDoc = pendingDocInitial;

            if (!pendingDoc.exists && approval !== 'pending') {
                try {
                    const submitted = await submitPendingApplicationFromWaitingIfNeeded(user, tenantData);
                    if (submitted?.ok !== false) {
                        const [refreshedTenantDoc, refreshedPendingDoc] = await Promise.all([
                            getTenantSnapshotByUid(user.uid),
                            getPendingSnapshotByUid(user.uid)
                        ]);
                        tenantData = refreshedTenantDoc.exists ? (refreshedTenantDoc.data() || {}) : {};
                        approval = normalizeApprovalState(tenantData.approvalState);
                        pendingDoc = refreshedPendingDoc;
                    }
                } catch (error) {
                    console.warn('Could not auto-submit pending application on waiting page:', error);
                }
            }

            const pendingData = pendingDoc.exists ? (pendingDoc.data() || {}) : {};

            if (approval === 'approved') {
                state?.setApprovalState?.(user.uid, 'approved', user.email);
                state?.setActiveSession?.({
                    uid: user.uid,
                    email: user.email,
                    role: 'tenant',
                    firstName: String(tenantData.firstName || pendingData.firstName || '').trim(),
                    lastName: String(tenantData.lastName || pendingData.lastName || '').trim()
                });
                navigateTo('../tenant/tenant-dashboard.html');
                return;
            }

            if (approval === 'rejected') {
                state?.setApprovalState?.(user.uid, 'rejected', user.email);
                await signOutToSignIn();
                return;
            }

            if (pendingDoc.exists || approval === 'pending') {
                setPendingSession(user, {
                    firstName: pendingData.firstName || tenantData.firstName || '',
                    lastName: pendingData.lastName || tenantData.lastName || ''
                });
                return;
            }

            // Keep the user on waiting page even if write is delayed.
            setPendingSession(user, {
                firstName: pendingData.firstName || tenantData.firstName || '',
                lastName: pendingData.lastName || tenantData.lastName || ''
            });
        } catch (error) {
            console.error('Failed to evaluate waiting-approval state:', error);
        }
    }

    function startApprovalWatchers(user) {
        cleanupListeners();

        tenantUnsubscribe = window.db
            .collection('tenants')
            .doc(user.uid)
            .onSnapshot(
                () => {
                    evaluateApprovalState(user);
                },
                (error) => {
                    console.error('Tenants watcher failed on waiting-approval:', error);
                }
            );

        pendingUnsubscribe = window.db
            .collection('pendingApproval')
            .doc(user.uid)
            .onSnapshot(
                () => {
                    evaluateApprovalState(user);
                },
                (error) => {
                    console.error('Pending application watcher failed on waiting-approval:', error);
                }
            );
    }

    doneBtn?.addEventListener('click', () => {
        signOutToSignIn();
    });

    if (!window.auth || !window.db) {
        console.error('Firebase not initialized on waiting-approval page.');
        navigateTo('./sign-in.html');
        return;
    }

    authUnsubscribe = window.auth.onAuthStateChanged(async (user) => {
        if (!user) {
            navigateTo('./sign-in.html');
            return;
        }

        await evaluateApprovalState(user);
        startApprovalWatchers(user);
    });

    window.addEventListener('beforeunload', cleanupPageListeners);
    window.addEventListener('pageshow', (event) => {
        if (event.persisted && window.auth?.currentUser) {
            evaluateApprovalState(window.auth.currentUser);
        }
    });
});
