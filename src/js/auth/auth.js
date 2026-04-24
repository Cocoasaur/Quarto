/* ============================================
   QUARTO - AUTH JAVASCRIPT (Refactored)
   - Single DOMContentLoaded
   - No duplicate block-scoped declarations
   - Class-based error/success toggles (no inline styles)
   - Single shared password-toggle handler (CSS controls icons)
   - Shared phone formatting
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
        field.classList.add('form-error');
        field.classList.remove('input-success');
        if (errorEl) {
            errorEl.textContent = message || '';
            errorEl.classList.add('show');
        }
    }

    function clearError(field, errorEl) {
        if (!field) return;
        field.classList.remove('form-error');
        if (errorEl) {
            errorEl.textContent = '';
            errorEl.classList.remove('show');
        }
    }

    function setFieldSuccess(field) {
        if (!field) return;
        field.classList.remove('form-error');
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

        // Set attributes to discourage autofill
        emailInput.setAttribute('autocomplete', 'off');
        passwordInput.setAttribute('autocomplete', 'current-password');

        const LOCKOUT_KEY = 'quarto_login_lockout_time';
        const ATTEMPTS_KEY = 'quarto_login_attempts';
        const MAX_ATTEMPTS = 5;
        const LOCKOUT_DURATION_MS = 5 * 60 * 1000;

        const emailFormGroup = document.getElementById('emailFormGroup');
        const passwordFormGroup = document.getElementById('passwordFormGroup');
        const lockoutContainer = document.getElementById('lockoutContainer');
        const lockoutTimerSpan = document.getElementById('lockoutTimer');
        let lockoutInterval = null;

        function updateLockoutUI() {
            const lockoutTime = localStorage.getItem(LOCKOUT_KEY);
            if (!lockoutTime) return false;

            const timeRemaining = parseInt(lockoutTime, 10) - Date.now();
            if (timeRemaining <= 0) {
                // Lockout expired
                localStorage.removeItem(LOCKOUT_KEY);
                localStorage.removeItem(ATTEMPTS_KEY);
                if (emailFormGroup) emailFormGroup.style.display = 'block';
                if (passwordFormGroup) passwordFormGroup.style.display = 'block';
                if (lockoutContainer) lockoutContainer.style.display = 'none';
                if (signInBtn) signInBtn.disabled = false;
                if (lockoutInterval) {
                    clearInterval(lockoutInterval);
                    lockoutInterval = null;
                }
                return false;
            }

            // Still locked out
            if (emailFormGroup) emailFormGroup.style.display = 'none';
            if (passwordFormGroup) passwordFormGroup.style.display = 'none';
            if (lockoutContainer) lockoutContainer.style.display = 'block';
            if (signInBtn) signInBtn.disabled = true;

            const minutes = Math.floor(timeRemaining / 60000);
            const seconds = Math.floor((timeRemaining % 60000) / 1000);
            if (lockoutTimerSpan) {
                lockoutTimerSpan.textContent = `${minutes}m ${seconds}s`;
            }

            if (!lockoutInterval) {
                lockoutInterval = setInterval(updateLockoutUI, 1000);
            }
            return true;
        }

        updateLockoutUI();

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

            if (updateLockoutUI()) return; // Stop if locked out

            // determine active role
            const activeRole = document.querySelector('.role-btn.active')?.id;
            const selectedRole = (activeRole === 'btnAdmin') ? 'admin' : 'tenant';

            signInBtn.disabled = true;
            signInBtn.textContent = 'Signing in...';

            try {
                const email = emailInput.value.trim().toLowerCase();
                const userCredential = await auth.signInWithEmailAndPassword(email, passwordInput.value);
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
                        localStorage.removeItem(ATTEMPTS_KEY);
                        window.location.href = '../admin/dashboard.html';
                    } else {
                        const tenantProfile = doc.data() || {};
                        
                        // NEW: Strict check for isDeleted flag
                        if (tenantProfile.isDeleted === true) {
                            if (state) state.clearActiveSession();
                            await auth.signOut();
                            throw createUserFacingError('This account has been disabled. Please contact support.');
                        }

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

                        localStorage.removeItem(ATTEMPTS_KEY);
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

                const isAuthError = (error.code && error.code.startsWith('auth/')) || 
                                    (error.message === 'Invalid email or password.');

                let extraMessage = '';

                if (isAuthError) {
                    let attempts = parseInt(localStorage.getItem(ATTEMPTS_KEY) || '0', 10);
                    attempts++;
                    localStorage.setItem(ATTEMPTS_KEY, attempts);

                    if (attempts >= MAX_ATTEMPTS) {
                        localStorage.setItem(LOCKOUT_KEY, Date.now() + LOCKOUT_DURATION_MS);
                        updateLockoutUI();
                        return; // Don't show regular error, UI handles lockout
                    }

                    const left = MAX_ATTEMPTS - attempts;
                    extraMessage = ` (${left} attempt${left === 1 ? '' : 's'} left)`;
                }

                showError(emailInput, emailWarning, getSafeAuthMessage(error, 'Unable to sign in. Please try again.') + extraMessage);
            } finally {
                if (!updateLockoutUI()) {
                    signInBtn.disabled = false;
                    signInBtn.textContent = 'Sign in';
                }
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
        const LEGAL_DOCS = {
            terms: {
                title: 'Terms and Conditions',
                path: '../documentations/legal/terms-and-conditions.html'
            },
            privacy: {
                title: 'Privacy Policy',
                path: '../documentations/legal/privacy-policy.html'
            }
        };

        const firstNameInput = document.getElementById('regFirstName');
        const lastNameInput = document.getElementById('regLastName');
        const emailInput = document.getElementById('regEmail');
        const phoneInput = document.getElementById('regPhone');
        const genderInput = document.getElementById('regGender');
        const passwordInput = document.getElementById('regPassword');
        const confirmPasswordInput = document.getElementById('regConfirmPassword');
        const agreeTermsInput = document.getElementById('agreeTerms');
        const agreeTermsError = document.getElementById('agreeTermsError');
        const termsConsentGroup = document.getElementById('termsConsentGroup');
        const legalDocTriggers = Array.from(signupForm.querySelectorAll('[data-legal-doc]'));
        const legalModal = document.getElementById('legalModal');
        const legalModalDialog = legalModal?.querySelector('.legal-modal__dialog') || null;
        const legalModalTitle = document.getElementById('legalModalTitle');
        const legalModalState = document.getElementById('legalModalState');
        const legalModalContent = document.getElementById('legalModalContent');
        const legalModalCloseBtn = document.getElementById('legalModalCloseBtn');
        const legalDocCache = new Map();

        let activeLegalRequestId = 0;
        let lastLegalTrigger = null;

        // Set attributes to discourage autofill
        if (firstNameInput) firstNameInput.setAttribute('autocomplete', 'off');
        if (lastNameInput) lastNameInput.setAttribute('autocomplete', 'off');
        if (emailInput) emailInput.setAttribute('autocomplete', 'off');
        if (phoneInput) phoneInput.setAttribute('autocomplete', 'off');
        if (genderInput) genderInput.setAttribute('autocomplete', 'off');
        if (passwordInput) passwordInput.setAttribute('autocomplete', 'new-password');
        if (confirmPasswordInput) confirmPasswordInput.setAttribute('autocomplete', 'new-password');

        const firstNameError = document.getElementById('firstNameError');
        const lastNameError = document.getElementById('lastNameError');
        const emailError = document.getElementById('emailError');
        const phoneError = document.getElementById('phoneError');
        const genderError = document.getElementById('genderError');
        const passwordError = document.getElementById('passwordError');
        const confirmPasswordError = document.getElementById('confirmPasswordError');

        if (phoneInput) {
            window.QuartoPhone?.applyPhoneInput?.(phoneInput);
        }

        function setConsentError(message) {
            if (termsConsentGroup) {
                termsConsentGroup.classList.add('has-error');
            }
            if (agreeTermsInput) {
                agreeTermsInput.setAttribute('aria-invalid', 'true');
            }
            if (agreeTermsError) {
                agreeTermsError.textContent = message || 'You must agree to the Terms and Privacy Policy to continue.';
                agreeTermsError.classList.add('show');
            }
        }

        function clearConsentError() {
            if (termsConsentGroup) {
                termsConsentGroup.classList.remove('has-error');
            }
            if (agreeTermsInput) {
                agreeTermsInput.removeAttribute('aria-invalid');
            }
            if (agreeTermsError) {
                agreeTermsError.textContent = '';
                agreeTermsError.classList.remove('show');
            }
        }

        function validateConsent() {
            if (!agreeTermsInput) return true;
            if (!agreeTermsInput.checked) {
                setConsentError('You must agree to the Terms and Privacy Policy to continue.');
                return false;
            }
            clearConsentError();
            return true;
        }

        function setLegalModalState(message = '', tone = 'info') {
            if (!legalModalState) return;
            const hasMessage = Boolean(String(message || '').trim());
            legalModalState.hidden = !hasMessage;
            legalModalState.textContent = hasMessage ? String(message).trim() : '';
            legalModalState.className = `legal-modal__state${tone === 'error' ? ' is-error' : ''}`;
        }

        function getLegalDocUrl(docPath) {
            const url = new URL(docPath, window.location.href);
            url.searchParams.set('_ts', String(Date.now()));
            return url.href;
        }

        function setLegalModalContent(html = '') {
            if (!legalModalContent) return;
            legalModalContent.innerHTML = html;
            legalModalContent.scrollTop = 0;
        }

        function getLegalFocusableElements() {
            if (!legalModal) return [];
            return Array.from(
                legalModal.querySelectorAll(
                    'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
                )
            ).filter((element) => {
                if (!(element instanceof HTMLElement)) return false;
                return !element.hidden && element.offsetParent !== null;
            });
        }

        function focusLegalModalContent() {
            if (legalModalContent && typeof legalModalContent.focus === 'function') {
                legalModalContent.focus({ preventScroll: true });
                return;
            }
            if (legalModalCloseBtn && typeof legalModalCloseBtn.focus === 'function') {
                legalModalCloseBtn.focus({ preventScroll: true });
                return;
            }
            if (legalModalDialog && typeof legalModalDialog.focus === 'function') {
                legalModalDialog.focus({ preventScroll: true });
            }
        }

        function openLegalModal(trigger) {
            if (!legalModal) return;
            lastLegalTrigger = trigger || document.activeElement;
            legalModal.hidden = false;
            document.body.classList.add('legal-modal-open');
            if (legalModalCloseBtn && typeof legalModalCloseBtn.focus === 'function') {
                legalModalCloseBtn.focus({ preventScroll: true });
            } else if (legalModalDialog && typeof legalModalDialog.focus === 'function') {
                legalModalDialog.focus({ preventScroll: true });
            }
        }

        function closeLegalModal() {
            if (!legalModal || legalModal.hidden) return;
            activeLegalRequestId += 1;
            legalModal.hidden = true;
            document.body.classList.remove('legal-modal-open');
            if (legalModalDialog) {
                legalModalDialog.removeAttribute('aria-busy');
            }
            setLegalModalState('');

            if (lastLegalTrigger && typeof lastLegalTrigger.focus === 'function') {
                lastLegalTrigger.focus();
            }
            lastLegalTrigger = null;
        }

        async function openLegalDocument(docKey, trigger) {
            const documentConfig = LEGAL_DOCS[docKey];
            if (!documentConfig || !legalModal || !legalModalTitle) return;
            const requestId = ++activeLegalRequestId;

            openLegalModal(trigger);
            legalModalTitle.textContent = documentConfig.title;
            setLegalModalState('Loading document...', 'info');
            setLegalModalContent('');

            if (legalModalDialog) {
                legalModalDialog.setAttribute('aria-busy', 'true');
            }

            const cachedHtml = legalDocCache.get(docKey);
            if (cachedHtml) {
                setLegalModalState('');
                setLegalModalContent(cachedHtml);
                if (legalModalDialog) {
                    legalModalDialog.removeAttribute('aria-busy');
                }
                focusLegalModalContent();
                return;
            }

            try {
                const response = await fetch(getLegalDocUrl(documentConfig.path), { cache: 'no-store' });
                if (!response.ok) {
                    throw new Error(`Failed to load legal document: ${docKey}`);
                }

                const html = await response.text();
                legalDocCache.set(docKey, html);

                if (requestId !== activeLegalRequestId || legalModal.hidden) return;

                setLegalModalState('');
                setLegalModalContent(html);
                focusLegalModalContent();
            } catch (error) {
                if (requestId !== activeLegalRequestId || legalModal.hidden) return;
                setLegalModalContent('');
                setLegalModalState('This legal document could not be loaded right now. Please try again in a moment.', 'error');
                console.error('Failed to load legal document:', error);
                if (legalModalCloseBtn && typeof legalModalCloseBtn.focus === 'function') {
                    legalModalCloseBtn.focus({ preventScroll: true });
                }
            } finally {
                if (requestId === activeLegalRequestId && legalModalDialog && !legalModal.hidden) {
                    legalModalDialog.removeAttribute('aria-busy');
                }
            }
        }

        if (agreeTermsInput) {
            agreeTermsInput.addEventListener('change', validateConsent);
        }

        legalDocTriggers.forEach((trigger) => {
            trigger.addEventListener('click', () => {
                const docKey = String(trigger.dataset.legalDoc || '').trim().toLowerCase();
                if (!docKey) return;
                void openLegalDocument(docKey, trigger);
            });
        });

        if (legalModalCloseBtn) {
            legalModalCloseBtn.addEventListener('click', closeLegalModal);
        }

        if (legalModal) {
            legalModal.addEventListener('click', (event) => {
                if (event.target === legalModal) {
                    closeLegalModal();
                }
            });

            legalModal.addEventListener('keydown', (event) => {
                if (event.key === 'Escape') {
                    event.preventDefault();
                    closeLegalModal();
                    return;
                }

                if (event.key !== 'Tab') return;

                const focusableElements = getLegalFocusableElements();
                if (!focusableElements.length) {
                    event.preventDefault();
                    if (legalModalDialog && typeof legalModalDialog.focus === 'function') {
                        legalModalDialog.focus({ preventScroll: true });
                    }
                    return;
                }

                const first = focusableElements[0];
                const last = focusableElements[focusableElements.length - 1];
                const activeElement = document.activeElement;
                const activeIndex = focusableElements.indexOf(activeElement);

                if (activeIndex === -1) {
                    event.preventDefault();
                    (event.shiftKey ? last : first).focus();
                    return;
                }

                if (event.shiftKey) {
                    if (activeElement === first) {
                        event.preventDefault();
                        last.focus();
                    }
                    return;
                }

                if (activeElement === last) {
                    event.preventDefault();
                    first.focus();
                }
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

        /*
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
        */

        if (emailInput) {
            emailInput.addEventListener('input', () => {
                // Allow only letters, digits, "." and "@" — strip everything else
                emailInput.value = emailInput.value.replace(/[^a-zA-Z0-9.@]/g, '');

                const trimmed = emailInput.value.trim();
                if (trimmed === '') {
                    showError(emailInput, emailError, 'Email is required.');
                } else if (!/^[a-zA-Z0-9.]+@[a-zA-Z0-9.]+\.[a-zA-Z]{2,}$/.test(trimmed)) {
                    showError(emailInput, emailError, 'Please enter a valid email address.');
                } else {
                    clearError(emailInput, emailError);
                    setFieldSuccess(emailInput);
                }
            });
        }

        if (phoneInput) {
            phoneInput.addEventListener('input', () => {
                if (!window.QuartoPhone?.isValidPhone?.(phoneInput.value.trim())) {
                    showError(phoneInput, phoneError, 'Phone number must be in format +63 912 345 6789');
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

            const consentOk = validateConsent();

            // Determine if any errors are still visible
            const errorEls = [firstNameError, lastNameError, emailError, phoneError, genderError, passwordError, confirmPasswordError].filter(Boolean);
            const hasError = errorEls.some(err => err.classList.contains('show')) || !consentOk;

            if (!hasError) {
                const submitBtn = signupForm.querySelector('button[type="submit"]');
                const originalText = submitBtn.textContent;
                submitBtn.disabled = true;
                submitBtn.textContent = 'Creating Account...';

                try {
                    const email = emailInput.value.trim().toLowerCase();
                    const password = passwordInput.value;
                    const firstName = firstNameInput.value.trim();
                    const lastName = lastNameInput.value.trim();
                    const phone = window.QuartoPhone?.formatPhone?.(phoneInput.value.trim()) || phoneInput.value.trim();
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
                        termsCondition: Boolean(agreeTermsInput?.checked)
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
