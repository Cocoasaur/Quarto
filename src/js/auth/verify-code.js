document.addEventListener('DOMContentLoaded', () => {
    const userEmailSpan = document.getElementById('userEmailSpan');
    const verifiedBtn = document.getElementById('verifiedBtn');
    const resendBtn = document.getElementById('resendBtn');
    const resendMessage = document.getElementById('resendMessage');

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
                window.location.href = '../admin/dashboard.html';
                return;
            }

            // Check 'tenants' collection
            doc = await db.collection('tenants').doc(user.uid).get();
            if (doc.exists) {
                window.location.href = '../tenant/tenant-dashboard.html';
                return;
            }

            // If found in neither (shouldn't happen for valid users)
            console.error("User profile not found in admins or tenants.");
            window.location.href = '../tenant/tenant-dashboard.html';

        } catch (error) {
            console.error("Error fetching user role:", error);
            // Fallback
            window.location.href = '../tenant/tenant-dashboard.html';
        }
    }
});
