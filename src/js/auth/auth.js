/* ============================================
   QUARTO - AUTH JAVASCRIPT (Refactored)
   - Single DOMContentLoaded
   - No duplicate block-scoped declarations
   - Class-based error/success toggles (no inline styles)
   - Single shared password-toggle handler (CSS controls icons)
   - Improved phone placeholder/prefix handling
   ============================================ */

document.addEventListener('DOMContentLoaded', () => {
    /* ===========================
       SHARED HELPERS
       =========================== */
    const state = window.QuartoState || null;
    const SIGNUP_DRAFT_KEY = 'quarto_signup_draft';
    const quartoAuth = window.QuartoAuth || null;

    function createUserFacingError(message) {
        const error = new Error(String(message || 'Something went wrong. Please try again.'));
        error.name = 'UserFacingError';
        error.isUserFacing = true;
        return error;
    }

    function getSafeAuthMessage(error, fallbackMessage) {
        const fallback = String(fallbackMessage || 'Something went wrong. Please try again.');
        if (error && error.isUserFacing && typeof error.message === 'string' && error.message.trim()) {
            return error.message;
        }
        if (quartoAuth && typeof quartoAuth.getFriendlyAuthErrorMessage === 'function') {
            return quartoAuth.getFriendlyAuthErrorMessage(error, fallback);
        }
        return fallback;
    }

    function saveSignupDraft(payload) {
        try {
            localStorage.setItem(SIGNUP_DRAFT_KEY, JSON.stringify(payload || {}));
        } catch (error) {
            console.warn('Unable to save signup draft:', error);
        }
    }

    function showError(field, errorEl, message) {
        if (!field) return;
        field.classList.add('input-error');
        field.classList.remove('input-success');
        if (errorEl) {
            errorEl.textContent = message || '';
            errorEl.classList.add('show');
        }
    }

    function clearError(field, errorEl) {
        if (!field) return;
        field.classList.remove('input-error');
        if (errorEl) {
            errorEl.textContent = '';
            errorEl.classList.remove('show');
        }
    }

    function setFieldSuccess(field) {
        if (!field) return;
        field.classList.remove('input-error');
        field.classList.add('input-success');
        setTimeout(() => field.classList.remove('input-success'), 1000);
    }

    function getNamePartsFromProfile(profile) {
        const firstName = String(profile?.firstName || '').trim();
        const lastName = String(profile?.lastName || '').trim();
        return { firstName, lastName };
    }

    function createInvalidCredentialError() {
        return createUserFacingError('Invalid email or password.');
    }

    function getTenantDestinationPath(user, tenantProfile) {
        const approvalFromDoc = String(tenantProfile?.approvalState || '').trim().toLowerCase();
        if (approvalFromDoc === 'approved') return '../tenant/tenant-dashboard.html';
        if (approvalFromDoc === 'rejected') return 'rejected';
        if (approvalFromDoc === 'pending') return './waiting-approval.html';

        if (!state) return './waiting-approval.html';

        const approval = state.getApprovalState(user?.uid, user?.email);
        if (approval === 'rejected') return 'rejected';
        if (approval === 'approved') return '../tenant/tenant-dashboard.html';
        return './waiting-approval.html';
    }

    async function getPendingSnapshotForUser(user) {
        const uid = String(user?.uid || '').trim();
        const email = String(user?.email || '').trim().toLowerCase();
        const collections = ['pendingApproval'];

        for (const collectionName of collections) {
            try {
                const byUid = await db.collection(collectionName).doc(uid).get();
                if (byUid?.exists) return byUid;
            } catch (error) {
                console.warn(`Could not read ${collectionName} doc by uid:`, error);
            }
        }

        if (uid && email) {
            for (const collectionName of collections) {
                try {
                    const byEmailAndUid = await db
                        .collection(collectionName)
                        .where('email', '==', email)
                        .where('uid', '==', uid)
                        .limit(1)
                        .get();

                    if (!byEmailAndUid.empty) {
                        return byEmailAndUid.docs[0];
                    }
                } catch (error) {
                    console.warn(`Could not query ${collectionName} by email+uid:`, error);
                }
            }
        }

        return { exists: false, data: () => ({}) };
    }

    /* ===========================
       SIGN-IN LOGIC
       =========================== */

    function initSignIn() {
        const loginForm = document.getElementById('loginForm');
        const signInBtn = document.getElementById('signInBtn');

        // support either id names (loginEmail/loginPassword or regEmail/regPassword)
        const emailInput = document.getElementById('loginEmail') || document.getElementById('regEmail');
        const passwordInput = document.getElementById('loginPassword') || document.getElementById('regPassword');

        // small/warning elements (support both id conventions)
        const emailWarning = document.getElementById('emailWarning') || document.getElementById('emailError');
        const passwordWarning = document.getElementById('passwordWarning') || document.getElementById('passwordError');

        // role buttons
        const btnTenant = document.getElementById('btnTenant');
        const btnAdmin = document.getElementById('btnAdmin');
        const forgotPasswordLink = document.getElementById('forgotPasswordLink');

        if (!loginForm || !signInBtn || !emailInput || !passwordInput) return;
        if (loginForm.dataset.quartoInit === '1') return;
        loginForm.dataset.quartoInit = '1';

        // Prevent autofill and clear inputs on load
        window.addEventListener('pageshow', () => {
            setTimeout(() => {
                emailInput.value = '';
                passwordInput.value = '';
            }, 50);
        });

        // Set attributes to discourage autofill
        emailInput.setAttribute('autocomplete', 'off');
        passwordInput.setAttribute('autocomplete', 'new-password');

        // Role toggle behavior
        function syncForgotPasswordLink(selectedRole) {
            if (!forgotPasswordLink) return;
            const isTenant = selectedRole === 'tenant';
            forgotPasswordLink.hidden = !isTenant;
            forgotPasswordLink.setAttribute('aria-hidden', isTenant ? 'false' : 'true');
            forgotPasswordLink.tabIndex = isTenant ? 0 : -1;
        }

        function setActiveRole(button) {
            if (!btnTenant || !btnAdmin) return;
            btnTenant.classList.remove('active');
            btnAdmin.classList.remove('active');
            button.classList.add('active');
            syncForgotPasswordLink(button === btnAdmin ? 'admin' : 'tenant');
        }

        if (btnTenant) btnTenant.addEventListener('click', () => setActiveRole(btnTenant));
        if (btnAdmin) btnAdmin.addEventListener('click', () => setActiveRole(btnAdmin));
        syncForgotPasswordLink(btnAdmin?.classList.contains('active') ? 'admin' : 'tenant');

        // validators
        function validateEmailLive() {
            const email = emailInput.value.trim();
            const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
            if (!email) {
                showError(emailInput, emailWarning, 'Email is required.');
                return false;
            } else if (!emailPattern.test(email)) {
                showError(emailInput, emailWarning, 'Please enter a valid email address.');
                return false;
            } else {
                clearError(emailInput, emailWarning);
                setFieldSuccess(emailInput);
                return true;
            }
        }

        function validatePasswordLive() {
            const password = passwordInput.value.trim();
            if (!password) {
                showError(passwordInput, passwordWarning, 'Password is required.');
                return false;
            } else if (password.length < 6) {
                showError(passwordInput, passwordWarning, 'Password must be at least 6 characters.');
                return false;
            } else {
                clearError(passwordInput, passwordWarning);
                setFieldSuccess(passwordInput);
                return true;
            }
        }

        emailInput.addEventListener('input', validateEmailLive);
        passwordInput.addEventListener('input', validatePasswordLive);
        emailInput.addEventListener('blur', validateEmailLive);
        passwordInput.addEventListener('blur', validatePasswordLive);

        loginForm.addEventListener('submit', async (e) => {
            e.preventDefault();

            const emailOk = validateEmailLive();
            const passOk = validatePasswordLive();

            if (!emailOk || !passOk) return;

            // determine active role
            const activeRole = document.querySelector('.role-btn.active')?.id;
            const selectedRole = (activeRole === 'btnAdmin') ? 'admin' : 'tenant';

            signInBtn.disabled = true;
            signInBtn.textContent = 'Signing in...';

            try {
                const userCredential = await auth.signInWithEmailAndPassword(emailInput.value.trim(), passwordInput.value);
                const user = userCredential.user;

                if (!user.emailVerified) {
                    window.location.href = 'verify-code.html';
                    return;
                }

                // Check role in separate collections based on selection
                let collectionName = (selectedRole === 'admin') ? 'admins' : 'tenants';

                const doc = await db.collection(collectionName).doc(user.uid).get();
                if (doc.exists) {
                    // User exists in the selected role collection
                    if (selectedRole === 'admin') {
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
                    } else {
                        const tenantProfile = doc.data() || {};
                        const destination = getTenantDestinationPath(user, tenantProfile);

                        if (destination === 'rejected') {
                            if (state) state.clearActiveSession();
                            await auth.signOut();
                            throw createInvalidCredentialError();
                        }

                        if (state) {
                            const { firstName, lastName } = getNamePartsFromProfile(tenantProfile);
                            state.setActiveSession({
                                uid: user.uid,
                                email: user.email,
                                role: 'tenant',
                                firstName,
                                lastName
                            });
                        }

                        window.location.href = destination;
                    }
                } else {
                    if (selectedRole === 'tenant') {
                        const pendingDoc = await getPendingSnapshotForUser(user);
                        if (pendingDoc.exists) {
                            const pendingData = pendingDoc.data() || {};
                            const firstName = String(pendingData.firstName || '').trim();
                            const lastName = String(pendingData.lastName || '').trim();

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
                    }

                    // User not found in the selected collection
                    // Check if they might belong to the other collection to give a better error message
                    const otherCollection = (selectedRole === 'admin') ? 'tenants' : 'admins';
                    const otherDoc = await db.collection(otherCollection).doc(user.uid).get();

                    if (otherDoc.exists) {
                        throw createUserFacingError(`You are registered as a ${otherCollection.slice(0, -1)}. Please switch roles.`);
                    } else {
                        if (selectedRole === 'tenant') {
                            if (state) {
                                state.removePendingApproval?.({ uid: user.uid, email: user.email });
                                state.clearActiveSession?.();
                            }
                            await auth.signOut();
                            throw createInvalidCredentialError();
                        }

                        throw createUserFacingError('User profile not found.');
                    }
                }
            } catch (error) {
                console.error("Login Error:", error);
                showError(emailInput, emailWarning, getSafeAuthMessage(error, 'Unable to sign in. Please try again.'));
            } finally {
                signInBtn.disabled = false;
                signInBtn.textContent = 'Sign in';
            }
        });
    }


    /* ===========================
       SIGN-UP LOGIC
       =========================== */
    function initSignUp() {
        const signupForm = document.getElementById('signupForm');
        if (!signupForm) return;
        if (signupForm.dataset.quartoInit === '1') return;
        signupForm.dataset.quartoInit = '1';

        const VALID_GENDERS = new Set(['male', 'female', 'other', 'prefer-not-to-say']);
        const firstNameInput = document.getElementById('regFirstName');
        const lastNameInput = document.getElementById('regLastName');
        const emailInput = document.getElementById('regEmail');
        const phoneEl = document.getElementById('regPhone'); // alias to avoid shadowing
        const genderInput = document.getElementById('regGender');
        const passwordInput = document.getElementById('regPassword');
        const confirmPasswordInput = document.getElementById('regConfirmPassword');

        // Prevent autofill and clear inputs on load
        window.addEventListener('pageshow', () => {
            setTimeout(() => {
                signupForm.reset();
                [firstNameInput, lastNameInput, emailInput, phoneEl, genderInput, passwordInput, confirmPasswordInput].forEach(input => {
                    if (input) input.value = '';
                });
            }, 50);
        });

        // Set attributes to discourage autofill
        [firstNameInput, lastNameInput, emailInput, phoneEl, genderInput].forEach(input => {
            if (input) input.setAttribute('autocomplete', 'off');
        });
        if (passwordInput) passwordInput.setAttribute('autocomplete', 'new-password');
        if (confirmPasswordInput) confirmPasswordInput.setAttribute('autocomplete', 'new-password');

        const firstNameError = document.getElementById('firstNameError');
        const lastNameError = document.getElementById('lastNameError');
        const emailError = document.getElementById('emailError');
        const phoneError = document.getElementById('phoneError');
        const genderError = document.getElementById('genderError');
        const passwordError = document.getElementById('passwordError');
        const confirmPasswordError = document.getElementById('confirmPasswordError');

        /* ---------------- PHONE INPUT AUTO-FORMAT (improved) ---------------- */
        const prefix = "+63-9";
        const maxDigits = 9; // local number digits (after the initial 9)
        const phoneInput = document.getElementById('regPhone');

        if (phoneInput) {
            phoneInput.placeholder = "+63-9XX-XXX-XXXX";
            phoneInput.maxLength = prefix.length + maxDigits + 2; // +2 for two dashes

            phoneInput.addEventListener('focus', () => {
                if (!phoneInput.value) {
                    phoneInput.value = prefix;
                    phoneInput.setSelectionRange(phoneInput.value.length, phoneInput.value.length);
                }
            });

            phoneInput.addEventListener('input', () => {
                // Normalize to digits only
                let raw = phoneInput.value.replace(/[^0-9]/g, "");

                // If user removed all digits, clear the field so placeholder shows again
                if (raw.length === 0 || raw === "63") {
                    phoneInput.value = "";
                    return;
                }

                // If user pasted or typed leading country codes, strip them to get the local part
                if (raw.startsWith("639")) raw = raw.slice(3);
                else if (raw.startsWith("63")) raw = raw.slice(2);
                else if (raw.startsWith("9")) raw = raw.slice(1);

                if (raw.length > maxDigits) raw = raw.slice(0, maxDigits);

                // Build formatted string: XX-XXX-XXXX
                let formatted = "";
                if (raw.length > 0) formatted += raw.slice(0, 2);
                if (raw.length > 2) formatted += "-" + raw.slice(2, 5);
                if (raw.length > 5) formatted += "-" + raw.slice(5, 9);

                phoneInput.value = prefix + formatted;
            });

            phoneInput.addEventListener('keydown', (e) => {
                const selStart = phoneInput.selectionStart;
                const selEnd = phoneInput.selectionEnd;
                // Prevent deleting the prefix with Backspace/Delete when caret is inside prefix (unless text is highlighted)
                if ((e.key === "Backspace" || e.key === "Delete") && selStart <= prefix.length && selStart === selEnd) {
                    e.preventDefault();
                    phoneInput.setSelectionRange(prefix.length, prefix.length);
                }
            });

            phoneInput.addEventListener('cut', () => {
                setTimeout(() => {
                    if (!phoneInput.value.startsWith(prefix)) {
                        phoneInput.value = prefix;
                        phoneInput.setSelectionRange(prefix.length, prefix.length);
                    }
                    // If after cut there are no remaining local digits, clear entirely
                    const rawAfterCut = phoneInput.value.replace(/[^0-9]/g, "");
                    if (rawAfterCut.length <= 3) phoneInput.value = ""; // 3 because '639' length is 3
                }, 0);
            });

            phoneInput.addEventListener('blur', () => {
                // If only prefix remains, clear value so placeholder shows again
                const rawOnBlur = phoneInput.value.replace(/[^0-9]/g, "");
                if (rawOnBlur.length <= 3) phoneInput.value = "";
            });
        }

        /* ---------------- LIVE VALIDATION ---------------- */
        if (firstNameInput) {
            firstNameInput.addEventListener('input', () => {
                // Strip out any character that is not a letter, space, hyphen, or ñ
                firstNameInput.value = firstNameInput.value.replace(/[^a-zA-Z\s\-ñÑ]/g, '');

                if (!firstNameInput.value.trim()) {
                    showError(firstNameInput, firstNameError, 'First name is required.');
                } else {
                    clearError(firstNameInput, firstNameError);
                    setFieldSuccess(firstNameInput);
                }
            });
        }

        if (lastNameInput) {
            lastNameInput.addEventListener('input', () => {
                // Strip out any character that is not a letter, space, hyphen, or ñ
                lastNameInput.value = lastNameInput.value.replace(/[^a-zA-Z\s\-ñÑ]/g, '');

                if (!lastNameInput.value.trim()) {
                    showError(lastNameInput, lastNameError, 'Last name is required.');
                } else {
                    clearError(lastNameInput, lastNameError);
                    setFieldSuccess(lastNameInput);
                }
            });
        }

        if (emailInput) {
            emailInput.addEventListener('input', () => {
                // Strip spaces
                emailInput.value = emailInput.value.replace(/\s/g, '');

                const emailPattern = /^[^\s@]+@gmail\.com$/i;
                if (!emailPattern.test(emailInput.value.trim())) {
                    showError(emailInput, emailError, 'Please enter a valid @gmail.com address.');
                } else {
                    clearError(emailInput, emailError);
                    setFieldSuccess(emailInput);
                }
            });
        }

        if (phoneInput) {
            phoneInput.addEventListener('input', () => {
                const phonePattern = /^\+63-9\d{2}-\d{3}-\d{4}$/;
                if (!phonePattern.test(phoneInput.value.trim())) {
                    showError(phoneInput, phoneError, 'Phone number must be in format +63-9XX-XXX-XXXX');
                } else {
                    clearError(phoneInput, phoneError);
                    setFieldSuccess(phoneInput);
                }
            });
        }

        if (genderInput) {
            genderInput.addEventListener('input', () => {
                const gender = String(genderInput.value || '').trim();
                if (!VALID_GENDERS.has(gender)) {
                    showError(genderInput, genderError, 'Please select your gender.');
                } else {
                    clearError(genderInput, genderError);
                    setFieldSuccess(genderInput);
                }
            });
        }

        if (passwordInput) {
            passwordInput.addEventListener('input', () => {
                const value = passwordInput.value.trim();
                if (value.length < 6) {
                    showError(passwordInput, passwordError, 'Password must be at least 6 characters.');
                } else {
                    clearError(passwordInput, passwordError);
                    setFieldSuccess(passwordInput);
                }
            });
        }

        if (confirmPasswordInput && passwordInput) {
            confirmPasswordInput.addEventListener('input', () => {
                const confirmValue = confirmPasswordInput.value.trim();
                const passwordValue = passwordInput.value.trim();
                if (confirmValue !== passwordValue) {
                    showError(confirmPasswordInput, confirmPasswordError, 'Passwords do not match.');
                } else {
                    clearError(confirmPasswordInput, confirmPasswordError);
                    setFieldSuccess(confirmPasswordInput);
                }
            });
        }

        // Also validate on blur (useful for touch/keyboard users)
        [firstNameInput, lastNameInput, emailInput, phoneInput, genderInput, passwordInput, confirmPasswordInput].forEach((el) => {
            if (!el) return;
            el.addEventListener('blur', () => el.dispatchEvent(new Event('input')));
        });

        /* ---------------- FORM VALIDATION ON SUBMIT ---------------- */
        signupForm.addEventListener('submit', async (e) => {
            e.preventDefault();

            // Trigger all live validators
            [firstNameInput, lastNameInput, emailInput, phoneInput, genderInput, passwordInput, confirmPasswordInput].forEach((el) => {
                if (!el) return;
                el.dispatchEvent(new Event('input'));
            });

            // Determine if any errors are still visible
            const errorEls = [firstNameError, lastNameError, emailError, phoneError, genderError, passwordError, confirmPasswordError].filter(Boolean);
            const hasError = errorEls.some(err => err.classList.contains('show'));

            if (!hasError) {
                const submitBtn = signupForm.querySelector('button[type="submit"]');
                const originalText = submitBtn.textContent;
                submitBtn.disabled = true;
                submitBtn.textContent = 'Creating Account...';

                try {
                    const email = emailInput.value.trim();
                    const password = passwordInput.value;
                    const firstName = firstNameInput.value.trim();
                    const lastName = lastNameInput.value.trim();
                    const phone = phoneInput.value.trim();
                    const gender = String(genderInput?.value || '').trim();
                    const nowIso = new Date().toISOString();

                    // Create User
                    const userCredential = await auth.createUserWithEmailAndPassword(email, password);
                    const user = userCredential.user;

                    // Send Verification Email
                    await user.sendEmailVerification();

                    // Tenant onboarding is now backend-driven:
                    // verify-code.js submits to pendingApproval via Cloud Function after email verification.
                    saveSignupDraft({
                        uid: user.uid,
                        email,
                        firstName,
                        lastName,
                        phone,
                        gender,
                        createdAt: nowIso,
                        termsCondition: true
                    });

                    if (state) {
                        state.upsertPendingApproval({
                            uid: user.uid,
                            firstName,
                            lastName,
                            email,
                            phone,
                            gender,
                            registrationDate: nowIso.split('T')[0],
                            createdAt: nowIso
                        });
                        state.setApprovalState(user.uid, 'pending', email);
                        state.upsertTenantProfile(user.uid, {
                            firstName,
                            lastName,
                            email,
                            phone,
                            gender
                        });
                        state.clearActiveSession();
                    }

                    // Redirect to verification page
                    window.location.href = 'verify-code.html';

                } catch (error) {
                    console.error("Signup Error:", error);
                    showError(emailInput, emailError, getSafeAuthMessage(error, 'Unable to create account. Please try again.'));
                } finally {
                    submitBtn.disabled = false;
                    submitBtn.textContent = originalText;
                }
            }
        });
    }

    // Expose init functions for optional per-page scripts, but keep auto-init for current pages.
    window.QuartoAuthUI = window.QuartoAuthUI || {};
    window.QuartoAuthUI.initSignIn = initSignIn;
    window.QuartoAuthUI.initSignUp = initSignUp;

    initSignIn();
    initSignUp();

    /* ===========================
       PASSWORD TOGGLE (single shared handler)
       - CSS controls which SVG is visible based on aria-pressed
       - JS only toggles input.type and aria attributes
       =========================== */
    (function initPasswordToggles() {
        document.querySelectorAll('.password-toggle').forEach(toggleBtn => {
            const targetId = toggleBtn.getAttribute('aria-controls');
            const input = document.getElementById(targetId);
            if (!input) return;

            // Ensure button is type=button (prevent accidental form submit)
            toggleBtn.setAttribute('type', 'button');

            // Initialize aria-pressed and aria-label to reflect current input type
            const updateButtonState = () => {
                const isVisible = input.type === 'text';
                toggleBtn.setAttribute('aria-pressed', isVisible ? 'true' : 'false');
                toggleBtn.setAttribute('aria-label', isVisible ? 'Hide password' : 'Show password');
            };

            // Toggle handler
            const toggle = () => {
                input.type = input.type === 'password' ? 'text' : 'password';
                updateButtonState();

                // keep focus and caret at end
                input.focus({ preventScroll: true });
                const len = input.value.length;
                input.setSelectionRange(len, len);
            };

            // Initialize state
            updateButtonState();

            // Events
            toggleBtn.addEventListener('click', toggle);
            toggleBtn.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    toggle();
                }
            });
        });
    })();

    /* ===========================
       END DOMContentLoaded
       =========================== */
});
