(function () {
    function initUserProfile() {
        const state = window.QuartoState || null;
        // UI Elements
        const userNameEl = document.querySelector('.user-name');
        const userEmailEl = document.querySelector('.user-email');
        const userAvatarEl = document.querySelector('.user-profile img');
        const logoutBtn = document.getElementById('logoutBtn');

        function isPermissionDeniedError(error) {
            const code = String(error?.code || '').trim().toLowerCase();
            const message = String(error?.message || '').trim().toLowerCase();
            return code.includes('permission-denied') || message.includes('permission-denied');
        }

        // CACHE HANDLING: Load from storage immediately
        const cachedUser = localStorage.getItem('quartoUserParams');
        if (cachedUser) {
            try {
                const user = JSON.parse(cachedUser);
                if (userNameEl) {
                    const displayName = `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.fullName || user.email;
                    userNameEl.textContent = displayName;
                }
                if (userEmailEl) userEmailEl.textContent = user.email;
                if (userAvatarEl && user.avatarSrc) userAvatarEl.src = user.avatarSrc;
            } catch (e) {
                console.error('Error parsing cached user data', e);
            }
        }

        // Ensure auth is available
        const auth = window.auth || (window.firebase && firebase.auth());
        const db = window.db || (window.firebase && firebase.firestore());

        if (!auth || !db) {
            console.warn('Firebase Auth or Firestore not initialized yet in user-profile.js');
            return;
        }

        // Initialize Firebase Auth Listener
        auth.onAuthStateChanged(async (user) => {
            if (user) {
                // User is signed in.
                // Update email immediately as we have it
                if (userEmailEl) userEmailEl.textContent = user.email;

                try {
                    // Try to find user in 'admins' first
                    let doc = null;
                    try {
                        doc = await db.collection('admins').doc(user.uid).get();
                    } catch (adminError) {
                        // Ignore permission-denied for admins collection check
                        // This is expected for tenants.
                        console.log("Admin collection check skipped (likely tenant role)");
                    }

                    let role = 'admin';

                    if (!doc || !doc.exists) {
                        // Try 'tenants'
                        doc = await db.collection('tenants').doc(user.uid).get();
                        if (doc && doc.exists) {
                            role = 'tenant';
                        }
                    }

                    if (doc.exists) {
                        const userData = doc.data();

                        // Update Name
                        if (userData && userNameEl) {
                            const firstName = userData.firstName || '';
                            const lastName = userData.lastName || '';
                            let displayName = `${firstName} ${lastName}`.trim() || user.email;

                            if (role === 'tenant' && state?.getTenantProfile) {
                                const tenantProfile = state.getTenantProfile(user.uid);
                                const profileFirst = String(tenantProfile?.firstName || '').trim();
                                const profileLast = String(tenantProfile?.lastName || '').trim();
                                const profileDisplay = `${profileFirst} ${profileLast}`.trim();
                                if (profileDisplay) {
                                    displayName = profileDisplay;
                                }
                            }

                            userNameEl.textContent = displayName;

                            // Update Avatar with Initials
                            let initials = '';
                            if (firstName) initials += firstName.charAt(0);
                            if (lastName) initials += lastName.charAt(0);
                            if (!initials && user.email) initials = user.email.charAt(0);
                            initials = initials.toUpperCase();

                            let avatarSrc = '';
                            if (userAvatarEl) {
                                // Generate SVG data URI for avatar
                                const svg = `
                            <svg xmlns='http://www.w3.org/2000/svg' width='40' height='40'>
                                <rect fill='#0f4c81' width='40' height='40' rx='20'/>
                                <text x='50%' y='50%' text-anchor='middle' dy='.35em' fill='white' font-size='18' font-weight='600'>${initials}</text>
                            </svg>`;
                                avatarSrc = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.trim())}`;
                                userAvatarEl.src = avatarSrc;
                            }

                            // CACHE: Save to localStorage
                            localStorage.setItem('quartoUserParams', JSON.stringify({
                                firstName: firstName,
                                lastName: lastName,
                                email: user.email,
                                avatarSrc: avatarSrc,
                                role: role
                            }));

                            state?.setActiveSession?.({
                                uid: user.uid,
                                email: user.email,
                                role,
                                firstName,
                                lastName
                            });
                        }
                    } else {
                        console.log("User document not found in admins or tenants collection.");
                    }

                } catch (error) {
                    console.error("Error fetching user profile:", error);
                    // Only trigger lockdown if we definitely have a permission issue on the user's own data
                    // and we haven't already identified them as a valid user.
                    if (isPermissionDeniedError(error)) {
                        // Retry once after token refresh — newly approved tenants
                        // may hit this before their auth token has propagated.
                        let retryOk = false;
                        try {
                            await user.getIdToken(true);
                            await new Promise(r => setTimeout(r, 1500));
                            const retrySnap = await db.collection('tenants').doc(user.uid).get();
                            if (retrySnap.exists && retrySnap.data()?.approvalState === 'approved') {
                                retryOk = true;
                                console.info("Retry succeeded — tenant is approved. Reloading page.");
                                window.location.reload();
                            }
                        } catch (retryErr) {
                            console.warn("Profile retry also failed:", retryErr);
                        }
                        if (!retryOk) {
                            console.warn("Permission denied for user profile. Triggering security lockdown.");
                            window.dispatchEvent(new Event('quarto:security-lockdown'));
                        }
                    }
                }

            } else {
                // No user is signed in. Redirect to login.
                console.log("No user signed in.");
                state?.clearActiveSession?.();
                // If we are on a protected page, redirect
                if (!window.location.href.includes('auth/')) {
                    window.location.href = '../auth/sign-in.html';
                }
            }
        });

        if (logoutBtn) {
            logoutBtn.addEventListener('click', async (e) => {
                e.preventDefault();
                
                if (typeof window.showGlobalConfirmationAsync === 'function') {
                    const confirmLogout = await window.showGlobalConfirmationAsync(
                        'Confirm Logout',
                        'Are you sure you want to log out?',
                        { confirmText: 'Log Out', confirmVariant: 'danger' }
                    );
                    if (!confirmLogout) return;
                } else {
                    if (!window.confirm('Are you sure you want to log out?')) return;
                }

                // Clear cache on logout
                localStorage.removeItem('quartoUserParams');
                state?.clearActiveSession?.();
                if (auth) {
                    auth.signOut().then(() => {
                        window.location.href = '../auth/sign-in.html';
                    });
                } else {
                    window.location.href = '../index.html';
                }
            });
        }

        // Mobile Profile Toggle
        const userProfile = document.querySelector('.user-profile');
        if (userProfile) {
            userProfile.addEventListener('click', (e) => {
                if (window.innerWidth <= 768) {
                    e.stopPropagation();
                    userProfile.classList.toggle('expanded');
                }
            });

            // Close when clicking outside
            document.addEventListener('click', (e) => {
                if (!userProfile.contains(e.target)) {
                    userProfile.classList.remove('expanded');
                }
            });
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initUserProfile);
    } else {
        initUserProfile();
    }
})();
