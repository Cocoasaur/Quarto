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

    let tenantUnsubscribe = null;
    let pendingUnsubscribe = null;
    let pendingAliasUnsubscribe = null;
    let isNavigating = false;
    let pendingSubmitAttemptedUid = '';

    function cleanupListeners() {
        if (typeof tenantUnsubscribe === 'function') {
            tenantUnsubscribe();
            tenantUnsubscribe = null;
        }
        if (typeof pendingUnsubscribe === 'function') {
            pendingUnsubscribe();
            pendingUnsubscribe = null;
        }
        if (typeof pendingAliasUnsubscribe === 'function') {
            pendingAliasUnsubscribe();
            pendingAliasUnsubscribe = null;
        }
    }

    function navigateTo(path) {
        if (isNavigating) return;
        isNavigating = true;
        cleanupListeners();
        window.location.href = path;
    }

    async function signOutToSignIn() {
        cleanupListeners();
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

    async function submitPendingApplicationDirectFallback(user, payload = {}) {
        if (!window.db || !user) {
            throw new Error('Firestore or user session is unavailable for pending fallback submission.');
        }

        await user.getIdToken(true);

        const now = firebase.firestore.FieldValue.serverTimestamp();
        const pendingPayload = {
            uid: String(user.uid || '').trim(),
            email: String(user.email || payload.email || '').trim().toLowerCase(),
            firstName: String(payload.firstName || '').trim(),
            lastName: String(payload.lastName || '').trim(),
            phone: String(payload.phone || '').trim(),
            role: 'tenant',
            status: 'pending',
            termsCondition: payload.termsCondition !== false,
            createdAt: now,
            updatedAt: now
        };

        const refs = [
            window.db.collection('pendingApplication').doc(user.uid),
            window.db.collection('pendingApprovals').doc(user.uid)
        ];

        let hasWriteSuccess = false;
        let lastError = null;

        for (const ref of refs) {
            try {
                await ref.set(pendingPayload, { merge: true });
                hasWriteSuccess = true;
            } catch (error) {
                lastError = error;
                console.warn('Pending fallback write failed:', error);
            }
        }

        if (!hasWriteSuccess) {
            throw lastError || new Error('Pending fallback write failed.');
        }
    }

    async function getPendingSnapshotByUid(uid) {
        let primarySnap = null;
        let aliasSnap = null;

        try {
            primarySnap = await window.db.collection('pendingApplication').doc(uid).get();
        } catch (error) {
            console.warn('Could not read pendingApplication doc:', error);
        }

        if (primarySnap?.exists) return primarySnap;

        try {
            aliasSnap = await window.db.collection('pendingApprovals').doc(uid).get();
        } catch (error) {
            console.warn('Could not read pendingApprovals doc:', error);
        }

        if (aliasSnap?.exists) return aliasSnap;
        return primarySnap || aliasSnap || { exists: false, data: () => ({}) };
    }

    async function submitPendingApplicationFromWaitingIfNeeded(user, tenantData = {}) {
        if (!window.functions || !user?.emailVerified) return false;
        if (pendingSubmitAttemptedUid === user.uid) return false;

        const existingPendingSnap = await getPendingSnapshotByUid(user.uid);
        if (existingPendingSnap.exists) return true;

        pendingSubmitAttemptedUid = user.uid;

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

        const callable = window.functions.httpsCallable('submitPendingApplication');
        const payload = {
            firstName,
            lastName,
            phone,
            termsCondition: signupDraft.termsCondition !== false
        };

        try {
            await user.getIdToken(true);
            await callable(payload);
        } catch (firstError) {
            try {
                await user.getIdToken(true);
                await callable(payload);
            } catch (secondError) {
                console.warn('Pending callable failed on waiting page. Attempting Firestore fallback.', secondError || firstError);
                try {
                    await submitPendingApplicationDirectFallback(user, payload);
                } catch (fallbackError) {
                    console.warn('Pending submission from waiting-approval failed:', fallbackError);
                    return false;
                }
            }
        }

        const pendingAfterSubmit = await getPendingSnapshotByUid(user.uid);
        return Boolean(pendingAfterSubmit.exists);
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
            const [adminDoc, tenantDoc, pendingDocInitial] = await Promise.all([
                window.db.collection('admins').doc(user.uid).get(),
                window.db.collection('tenants').doc(user.uid).get(),
                getPendingSnapshotByUid(user.uid)
            ]);

            if (adminDoc.exists) {
                navigateTo('../admin/dashboard.html');
                return;
            }

            const tenantData = tenantDoc.exists ? (tenantDoc.data() || {}) : {};
            const approval = String(tenantData.approvalState || '').trim().toLowerCase();
            let pendingDoc = pendingDocInitial;

            if (!pendingDoc.exists && approval !== 'pending') {
                try {
                    const submitted = await submitPendingApplicationFromWaitingIfNeeded(user, tenantData);
                    if (submitted) {
                        pendingDoc = await getPendingSnapshotByUid(user.uid);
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
            .collection('pendingApplication')
            .doc(user.uid)
            .onSnapshot(
                () => {
                    evaluateApprovalState(user);
                },
                (error) => {
                    console.error('Pending application watcher failed on waiting-approval:', error);
                }
            );

        pendingAliasUnsubscribe = window.db
            .collection('pendingApprovals')
            .doc(user.uid)
            .onSnapshot(
                () => {
                    evaluateApprovalState(user);
                },
                (error) => {
                    console.error('Pending approvals alias watcher failed on waiting-approval:', error);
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

    window.auth.onAuthStateChanged(async (user) => {
        if (!user) {
            navigateTo('./sign-in.html');
            return;
        }

        await evaluateApprovalState(user);
        startApprovalWatchers(user);
    });

    window.addEventListener('beforeunload', cleanupListeners);
    window.addEventListener('pageshow', (event) => {
        if (event.persisted && window.auth?.currentUser) {
            evaluateApprovalState(window.auth.currentUser);
        }
    });
});
