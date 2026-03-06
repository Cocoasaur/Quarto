document.addEventListener('DOMContentLoaded', () => {
    const userEmailSpan = document.getElementById('userEmailSpan');
    const verifiedBtn = document.getElementById('verifiedBtn');
    const resendBtn = document.getElementById('resendBtn');
    const resendMessage = document.getElementById('resendMessage');
    const state = window.QuartoState || null;

    function getNamePartsFromProfile(profile) {
        const firstName = String(profile?.firstName || '').trim();
        const lastName = String(profile?.lastName || '').trim();
        return { firstName, lastName };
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
        // Check 'admins' collection first
        try {
            let doc = await db.collection('admins').doc(user.uid).get();
            if (doc.exists) {
                const { firstName, lastName } = getNamePartsFromProfile(doc.data());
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

            // Check 'tenants' collection
            doc = await db.collection('tenants').doc(user.uid).get();
            const approval = state ? state.getApprovalState(user.uid, user.email) : 'pending';

            if (doc.exists) {
                const tenantData = doc.data() || {};

                if (approval === 'rejected') {
                    if (state) state.clearActiveSession();
                    await auth.signOut();
                    alert('Your registration request was rejected by the administrator.');
                    window.location.href = 'sign-in.html';
                    return;
                }

                if (state) {
                    const { firstName, lastName } = getNamePartsFromProfile(tenantData);
                    state.setActiveSession({
                        uid: user.uid,
                        email: user.email,
                        role: 'tenant',
                        firstName,
                        lastName
                    });
                }

                if (approval === 'approved') {
                    window.location.href = '../tenant/tenant-dashboard.html';
                } else {
                    window.location.href = './waiting-approval.html';
                }
                return;
            }

            // User is not in admins or tenants. But they might be a new pending registration!
            if (approval === 'pending') {
                if (state) {
                    // Try to extract their name from pending approvals
                    const pendingList = state.getPendingApprovals ? state.getPendingApprovals() : [];
                    const pendingDoc = pendingList.find(p => p.uid === user.uid || (p.email && p.email.toLowerCase() === user.email.toLowerCase()));
                    const firstName = pendingDoc ? pendingDoc.firstName : '';
                    const lastName = pendingDoc ? pendingDoc.lastName : '';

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

            // If found in neither and not pending
            console.error("User profile not found in admins or tenants.");
            window.location.href = 'sign-in.html';

        } catch (error) {
            console.error("Error fetching user role:", error);
            // Fallback
            window.location.href = 'sign-in.html';
        }
    }
});
