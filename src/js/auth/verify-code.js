document.addEventListener('DOMContentLoaded', () => {
    const userEmailSpan = document.getElementById('userEmailSpan');
    const verifiedBtn = document.getElementById('verifiedBtn');
    const resendBtn = document.getElementById('resendBtn');
    const resendMessage = document.getElementById('resendMessage');
    const state = window.QuartoState || null;
    const SIGNUP_DRAFT_KEY = 'quarto_signup_draft';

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
            phone: String(profile.phone || pendingDoc.phone || '').trim()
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
            db.collection('pendingApplication').doc(user.uid),
            db.collection('pendingApprovals').doc(user.uid)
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
            primarySnap = await db.collection('pendingApplication').doc(uid).get();
        } catch (error) {
            console.warn('Could not read pendingApplication doc:', error);
        }

        if (primarySnap?.exists) return primarySnap;

        try {
            aliasSnap = await db.collection('pendingApprovals').doc(uid).get();
        } catch (error) {
            console.warn('Could not read pendingApprovals doc:', error);
        }

        if (aliasSnap?.exists) return aliasSnap;
        return primarySnap || aliasSnap || { exists: false, data: () => ({}) };
    }

    async function submitPendingApplicationIfNeeded(user, tenantProfile = {}) {
        if (!window.functions || !user?.emailVerified) return;

        await user.getIdToken(true);

        const pendingSnap = await getPendingSnapshotByUid(user.uid);
        if (pendingSnap.exists) {
            clearSignupDraftForUser(user);
            return;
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

        const callable = window.functions.httpsCallable('submitPendingApplication');
        const payload = {
            firstName,
            lastName,
            phone,
            termsCondition: signupDraft.termsCondition !== false
        };

        try {
            await callable(payload);
        } catch (firstError) {
            // Retry once after forcing token refresh in case email_verified claim is stale.
            try {
                await user.getIdToken(true);
                await callable(payload);
            } catch (secondError) {
                console.warn('Callable pending submission failed. Attempting Firestore fallback write.', secondError || firstError);
                await submitPendingApplicationDirectFallback(user, payload);
            }
        }

        clearSignupDraftForUser(user);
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

    // Handle "I've Verified" button
    verifiedBtn.addEventListener('click', async () => {
        const user = auth.currentUser;
        if (user) {
            await user.reload(); // Refresh user state from Firebase
            if (user.emailVerified) {
                await redirectUser(user);
            } else {
                alert('Email not yet verified. Please check your inbox.');
            }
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
                resendMessage.textContent = error.message;
                resendMessage.classList.add('show');
            }
        }
    });

    async function redirectUser(user) {
        try {
            // Check 'admins' collection first
            const adminDoc = await db.collection('admins').doc(user.uid).get();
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
            const tenantDoc = await db.collection('tenants').doc(user.uid).get();
            const tenantData = tenantDoc.exists ? (tenantDoc.data() || {}) : {};
            const approvalStateFromDoc = String(tenantData.approvalState || '').trim().toLowerCase();

            if (approvalStateFromDoc === 'approved') {
                if (state) {
                    const { firstName, lastName } = getNamePartsFromProfile(tenantData);
                    state.setApprovalState(user.uid, 'approved', user.email);
                    state.setActiveSession({
                        uid: user.uid,
                        email: user.email,
                        role: 'tenant',
                        firstName,
                        lastName
                    });
                }
                window.location.href = '../tenant/tenant-dashboard.html';
                return;
            }

            if (approvalStateFromDoc === 'rejected') {
                if (state) state.setApprovalState(user.uid, 'rejected', user.email);
                if (state) state.clearActiveSession();
                await auth.signOut();
                alert('Your registration request was rejected by the administrator.');
                window.location.href = 'sign-in.html';
                return;
            }

            // Ensure pending application exists after email verification
            let pendingSubmitError = null;
            try {
                await submitPendingApplicationIfNeeded(user, tenantData);
            } catch (error) {
                pendingSubmitError = error;
                console.error('Pending application submit failed:', error);
            }

            // Check pending application doc (supports both collection names)
            const pendingDoc = await getPendingSnapshotByUid(user.uid);
            if (pendingDoc.exists || approvalStateFromDoc === 'pending') {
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
            alert('Could not complete verification flow. Please try again.');
        }
    }
});
