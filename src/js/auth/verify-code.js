document.addEventListener('DOMContentLoaded', () => {
    const userEmailSpan = document.getElementById('userEmailSpan');
    const verifiedBtn = document.getElementById('verifiedBtn');
    const resendBtn = document.getElementById('resendBtn');
    const resendMessage = document.getElementById('resendMessage');
    const state = window.QuartoState || null;
    const SIGNUP_DRAFT_KEY = 'quarto_signup_draft';
    const PENDING_SUBMIT_MAX_RETRIES = 3;

    function delay(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    function notifyUser(message, type = 'info') {
        if (typeof window.showNotification === 'function') {
            window.showNotification(message, type);
            return;
        }
        console.log(String(message || ''));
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

    function translateAuthError(error) {
        if (window.QuartoAuth?.getFriendlyAuthErrorMessage) {
            return window.QuartoAuth.getFriendlyAuthErrorMessage(error, 'An unexpected error occurred.');
        }
        if (!error || !error.code) return 'An unexpected error occurred.';
        switch (error.code) {
            case 'auth/user-token-expired':
                return 'Your session has expired for security reasons. Please click "Back to Sign In" to log in again.';
            case 'auth/too-many-requests':
                return 'You have requested too many emails recently. Please check your inbox or wait a few minutes before trying again.';
            case 'auth/network-request-failed':
                return 'Network error. Please check your internet connection.';
            default:
                return 'An unexpected error occurred. Please try again.';
        }
    }

    function isTerminalApprovalState(value) {
        const normalized = normalizeApprovalState(value);
        return normalized === 'approved' || normalized === 'rejected';
    }

    function buildPendingSubmissionResult(result = {}) {
        const missingProfileFields = Array.isArray(result?.missingProfileFields)
            ? result.missingProfileFields.map((field) => String(field || '').trim()).filter(Boolean)
            : [];

        return {
            ok: result?.ok !== false,
            pendingId: String(result?.pendingId || '').trim(),
            tenantUid: String(result?.tenantUid || '').trim(),
            status: normalizeApprovalState(result?.status) || 'pending',
            skipped: result?.skipped === true,
            reason: String(result?.reason || '').trim(),
            profileComplete: result?.profileComplete === true,
            missingProfileFields
        };
    }

    function getNamePartsFromProfile(profile) {
        const firstName = String(profile?.firstName || '').trim();
        const lastName = String(profile?.lastName || '').trim();
        return { firstName, lastName };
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

    function getLocalPendingProfile(uid, email) {
        const profile = state?.getTenantProfile ? (state.getTenantProfile(uid) || {}) : {};
        const pendingList = state?.getPendingApprovals ? state.getPendingApprovals() : [];
        const pendingDoc = pendingList.find((item) => {
            const sameUid = String(item?.uid || '').trim() === String(uid || '').trim();
            const sameEmail = String(item?.email || '').trim().toLowerCase() === String(email || '').trim().toLowerCase();
            return sameUid || sameEmail;
        }) || {};

        return {
            firstName: String(profile.firstName || pendingDoc.firstName || '').trim(),
            lastName: String(profile.lastName || pendingDoc.lastName || '').trim(),
            phone: String(profile.phone || pendingDoc.phone || '').trim(),
            gender: String(profile.gender || pendingDoc.gender || '').trim()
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

    const VERIFIED_BTN_COOLDOWN_MS = 8000;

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

    async function getTerminalPendingSubmissionResult(user, tenantProfile = {}) {
        const profileApproval = normalizeApprovalState(tenantProfile?.approvalState);
        if (isTerminalApprovalState(profileApproval)) {
            return buildPendingSubmissionResult({
                pendingId: user?.uid || '',
                tenantUid: user?.uid || '',
                status: profileApproval,
                skipped: true,
                reason: `tenant-already-${profileApproval}`
            });
        }

        const tenantSnap = await getTenantSnapshotByUid(user?.uid);
        const tenantData = tenantSnap.exists ? (tenantSnap.data() || {}) : {};
        const approvalState = normalizeApprovalState(tenantData.approvalState);
        if (isTerminalApprovalState(approvalState)) {
            return buildPendingSubmissionResult({
                pendingId: user?.uid || '',
                tenantUid: user?.uid || '',
                status: approvalState,
                skipped: true,
                reason: `tenant-already-${approvalState}`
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

    async function submitPendingApplicationIfNeeded(user, tenantProfile = {}) {
        if (!user?.emailVerified) {
            return buildPendingSubmissionResult({
                ok: false,
                status: 'pending',
                skipped: true,
                reason: 'email-not-verified'
            });
        }

        await user.reload();
        await user.getIdToken(true);

        const terminalResult = await getTerminalPendingSubmissionResult(user, tenantProfile);
        if (terminalResult) {
            clearSignupDraftForUser(user);
            return terminalResult;
        }

        const pendingSnap = await getPendingSnapshotByUid(user.uid);
        if (pendingSnap.exists) {
            clearSignupDraftForUser(user);
            return buildPendingSubmissionResult({
                pendingId: user.uid,
                tenantUid: user.uid,
                status: 'pending',
                skipped: true,
                reason: 'pending-application-exists'
            });
        }

        const localProfile = getLocalPendingProfile(user.uid, user.email);
        const signupDraft = getSignupDraftForUser(user);
        const displayNameParts = getNamePartsFromDisplayName(user.displayName);

        const firstName = String(
            tenantProfile?.firstName ||
            signupDraft.firstName ||
            localProfile.firstName ||
            displayNameParts.firstName ||
            ''
        ).trim();

        const lastName = String(
            tenantProfile?.lastName ||
            signupDraft.lastName ||
            localProfile.lastName ||
            displayNameParts.lastName ||
            ''
        ).trim();

        const phone = String(
            tenantProfile?.phone ||
            signupDraft.phone ||
            localProfile.phone ||
            ''
        ).trim();

        const gender = String(
            tenantProfile?.gender ||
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

        if (!window.functions || typeof window.functions.httpsCallable !== 'function') {
            const fallbackResult = await submitPendingApplicationDirectFallback(user, payload);
            clearSignupDraftForUser(user);
            return fallbackResult;
        }

        const callable = window.functions.httpsCallable('submitPendingApplication');

        try {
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
            // Retry once after forcing token refresh in case email_verified claim is stale.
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
                console.warn('Callable pending submission failed. Attempting Firestore fallback write.', secondError || firstError);
                const fallbackResult = await submitPendingApplicationDirectFallback(user, payload);
                clearSignupDraftForUser(user);
                return fallbackResult;
            }
        }
    }

    function setApprovedSession(user, primaryProfile = {}, fallbackProfile = {}) {
        const firstName = String(primaryProfile?.firstName || fallbackProfile?.firstName || '').trim();
        const lastName = String(primaryProfile?.lastName || fallbackProfile?.lastName || '').trim();

        if (state) {
            state.setApprovalState(user.uid, 'approved', user.email);
            state.setActiveSession({
                uid: user.uid,
                email: user.email,
                role: 'tenant',
                firstName,
                lastName
            });
        }
    }

    async function redirectApprovedTenant(user, fallbackProfile = {}) {
        const tenantSnap = await getTenantSnapshotByUid(user.uid);
        const tenantData = tenantSnap.exists ? (tenantSnap.data() || {}) : {};
        setApprovedSession(user, tenantData, fallbackProfile);
        window.location.href = '../tenant/tenant-dashboard.html';
    }

    async function redirectRejectedTenant(user, message = 'Your registration request was rejected by the administrator.') {
        if (state) state.setApprovalState(user.uid, 'rejected', user.email);
        if (state) state.clearActiveSession();
        await auth.signOut();
        notifyUser(message, 'error');
        window.location.href = 'sign-in.html';
    }

    // Check if user is logged in
    auth.onAuthStateChanged(async (user) => {
        if (user) {
            userEmailSpan.textContent = user.email;

            // If already verified, redirect immediately
            if (user.emailVerified) {
                await redirectUser(user);
            }
        } else {
            // If no user, redirect back to sign in
            window.location.href = 'sign-in.html';
        }
    });

    // Handle "I've Verified" button — prevent repeated clicks/spam
    verifiedBtn.addEventListener('click', async () => {
        if (!verifiedBtn || verifiedBtn.disabled) return;

        const originalText = String(verifiedBtn.textContent || "I've Verified My Email");
        const user = auth.currentUser;
        if (!user) {
            window.location.href = 'sign-in.html';
            return;
        }

        try {
            verifiedBtn.disabled = true;
            verifiedBtn.classList.add('is-loading');
            verifiedBtn.textContent = 'Checking...';

            await user.reload();
            if (user.emailVerified) {
                await redirectUser(user);
            } else {
                notifyUser('Email not yet verified. Please check your inbox.', 'warning');
                setTimeout(() => {
                    verifiedBtn.disabled = false;
                    verifiedBtn.classList.remove('is-loading');
                    verifiedBtn.textContent = originalText;
                }, VERIFIED_BTN_COOLDOWN_MS);
            }
        } catch (error) {
            notifyUser(translateAuthError(error), 'error');
            setTimeout(() => {
                verifiedBtn.disabled = false;
                verifiedBtn.classList.remove('is-loading');
                verifiedBtn.textContent = originalText;
            }, VERIFIED_BTN_COOLDOWN_MS);
        }
    });

    // Handle Resend
    resendBtn.addEventListener('click', async () => {
        const user = auth.currentUser;
        if (user) {
            try {
                await user.sendEmailVerification();
                resendMessage.style.color = 'var(--success)';
                resendMessage.textContent = 'Verification email sent!';
                resendMessage.classList.add('show');

                // Disable button temporarily
                resendBtn.disabled = true;
                setTimeout(() => {
                    resendBtn.disabled = false;
                    resendMessage.classList.remove('show');
                }, 5000); // 5 sec cooldown

            } catch (error) {
                resendMessage.style.color = 'var(--error)';
                resendMessage.textContent = translateAuthError(error);
                resendMessage.classList.add('show');
            }
        }
    });

    async function redirectUser(user) {
        try {
            // Check 'admins' collection first
            const adminDoc = await window.db.collection('admins').doc(user.uid).get();
            if (adminDoc.exists) {
                const { firstName, lastName } = getNamePartsFromProfile(adminDoc.data());
                if (state) {
                    state.setActiveSession({
                        uid: user.uid,
                        email: user.email,
                        role: 'admin',
                        firstName,
                        lastName
                    });
                }
                window.location.href = '../admin/dashboard.html';
                return;
            }

            // Check existing tenant doc
            const tenantDoc = await window.db.collection('tenants').doc(user.uid).get();
            const tenantData = tenantDoc.exists ? (tenantDoc.data() || {}) : {};

            // Security Lockdown check: if user is deleted, block access immediately
            if (tenantData.isDeleted === true) {
                await redirectRejectedTenant(user, 'This account has been deactivated. Please contact support.');
                return;
            }

            const approvalStateFromDoc = normalizeApprovalState(tenantData.approvalState);

            if (approvalStateFromDoc === 'approved') {
                await redirectApprovedTenant(user, tenantData);
                return;
            }

            if (approvalStateFromDoc === 'rejected') {
                await redirectRejectedTenant(user);
                return;
            }

            // Ensure pending application exists after email verification
            let pendingSubmitError = null;
            let pendingSubmitResult = buildPendingSubmissionResult({
                pendingId: user.uid,
                tenantUid: user.uid,
                status: 'pending',
                skipped: true,
                reason: 'pending-submit-not-started'
            });
            try {
                pendingSubmitResult = await submitPendingApplicationIfNeeded(user, tenantData);
            } catch (error) {
                pendingSubmitError = error;
                console.error('Pending application submit failed:', error);
            }

            if (pendingSubmitResult?.status === 'approved') {
                await redirectApprovedTenant(user, tenantData);
                return;
            }

            if (pendingSubmitResult?.status === 'rejected') {
                await redirectRejectedTenant(user);
                return;
            }

            // Check pending application doc
            const pendingDoc = await getPendingSnapshotByUid(user.uid);
            if (pendingDoc.exists || approvalStateFromDoc === 'pending' || pendingSubmitResult?.status === 'pending') {
                const pendingData = pendingDoc.exists ? (pendingDoc.data() || {}) : {};
                const firstName = String(pendingData.firstName || tenantData.firstName || '').trim();
                const lastName = String(pendingData.lastName || tenantData.lastName || '').trim();

                if (state) {
                    state.setApprovalState(user.uid, 'pending', user.email);
                    state.setActiveSession({
                        uid: user.uid,
                        email: user.email,
                        role: 'tenant',
                        firstName,
                        lastName
                    });
                }
                window.location.href = './waiting-approval.html';
                return;
            }

            // If pending write is delayed, still proceed to waiting-approval page.
            if (pendingSubmitError) {
                console.warn('Proceeding to waiting-approval while pending submission retries in background.');
            }

            const localProfile = getLocalPendingProfile(user.uid, user.email);
            if (state) {
                state.setApprovalState(user.uid, 'pending', user.email);
                state.setActiveSession({
                    uid: user.uid,
                    email: user.email,
                    role: 'tenant',
                    firstName: String(tenantData.firstName || localProfile.firstName || '').trim(),
                    lastName: String(tenantData.lastName || localProfile.lastName || '').trim()
                });
            }
            window.location.href = './waiting-approval.html';
            return;

        } catch (error) {
            console.error('Error fetching user role:', error);
            if (isPermissionDeniedError(error)) {
                await redirectRejectedTenant(user, 'Access denied. Your account may be deactivated.');
                return;
            }
            notifyUser('Could not complete verification flow. Please try again.', 'error');
        }
    }
});
