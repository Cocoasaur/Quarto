(function () {
    function initUserProfile() {
        // UI Elements
        const userNameEl = document.querySelector('.user-name');
        const userEmailEl = document.querySelector('.user-email');
        const userAvatarEl = document.querySelector('.user-profile img');

        // CACHE HANDLING: Load from storage immediately
        const cachedUser = localStorage.getItem('quartoUserParams');
        if (cachedUser) {
            try {
                const user = JSON.parse(cachedUser);
                if (userNameEl) userNameEl.textContent = user.fullName;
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
                    let doc = await db.collection('admins').doc(user.uid).get();
                    let role = 'admin';

                    if (!doc.exists) {
                        // Try 'tenants'
                        doc = await db.collection('tenants').doc(user.uid).get();
                        if (doc.exists) {
                            role = 'tenant';
                        }
                    }

                    if (doc.exists) {
                        const userData = doc.data();

                        // Update Name
                        if (userData && userNameEl) {
                            const firstName = userData.firstName || '';
                            const lastName = userData.lastName || '';
                            const fullName = `${firstName} ${lastName}`.trim() || user.email;

                            userNameEl.textContent = fullName;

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
                                fullName: fullName,
                                email: user.email,
                                avatarSrc: avatarSrc,
                                role: role
                            }));
                        }
                    } else {
                        console.log("User document not found in admins or tenants collection.");
                    }

                } catch (error) {
                    console.error("Error fetching user profile:", error);
                }

            } else {
                // No user is signed in. Redirect to login.
                console.log("No user signed in.");
                // If we are on a protected page, redirect
                if (!window.location.href.includes('auth/')) {
                    window.location.href = '../auth/sign-in.html';
                }
            }
        });

        if (logoutBtn) {
            logoutBtn.addEventListener('click', (e) => {
                e.preventDefault();
                // Clear cache on logout
                localStorage.removeItem('quartoUserParams');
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
                // Determine if we are on mobile (using the CSS breakpoint as reference usually < 768px)
                // But functionally we can just toggle the class. The CSS rules will decide if it does anything.
                // However, we probably don't want this behavior on desktop if it clashes with hover or navigation.
                // The requirements say "on mobile... can also be clickable".
                // Since the dropdown is absolute positioned in our new CSS only for max-width 768px,
                // toggling this class on desktop shouldn't hurt, but good to be clean.

                if (window.innerWidth <= 768) {
                    // Prevent closing if clicking inside the dropdown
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
