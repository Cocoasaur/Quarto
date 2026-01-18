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

    /* ===========================
       SIGN-IN LOGIC
       =========================== */

    (function initSignIn() {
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

        if (!signInBtn || !emailInput || !passwordInput) return;

        // Role toggle behavior
        function setActiveRole(button) {
            if (!btnTenant || !btnAdmin) return;
            btnTenant.classList.remove('active');
            btnAdmin.classList.remove('active');
            button.classList.add('active');
        }

        if (btnTenant) btnTenant.addEventListener('click', () => setActiveRole(btnTenant));
        if (btnAdmin) btnAdmin.addEventListener('click', () => setActiveRole(btnAdmin));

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

        signInBtn.addEventListener('click', (e) => {
            e.preventDefault();

            const emailOk = validateEmailLive();
            const passOk = validatePasswordLive();

            if (!emailOk || !passOk) return;

            // determine active role
            const activeRole = document.querySelector('.role-btn.active')?.id;
            if (activeRole === 'btnAdmin') {
                window.location.href = '../admin/dashboard.html';
            } else if (activeRole === 'btnTenant') {
                window.location.href = '../tenant/tenant-dashboard.html';
            } else {
                // if no role selected, show error on role area (use emailWarning as fallback)
                showError(emailInput, emailWarning, 'Please select a role.');
            }
        });
    })();


    /* ===========================
       SIGN-UP LOGIC
       =========================== */
    (function initSignUp() {
        const signupForm = document.getElementById('signupForm');
        if (!signupForm) return;

        const firstNameInput = document.getElementById('regFirstName');
        const lastNameInput = document.getElementById('regLastName');
        const emailInput = document.getElementById('regEmail');
        const phoneEl = document.getElementById('regPhone'); // alias to avoid shadowing
        const passwordInput = document.getElementById('regPassword');
        const confirmPasswordInput = document.getElementById('regConfirmPassword');

        const firstNameError = document.getElementById('firstNameError');
        const lastNameError = document.getElementById('lastNameError');
        const emailError = document.getElementById('emailError');
        const phoneError = document.getElementById('phoneError');
        const passwordError = document.getElementById('passwordError');
        const confirmPasswordError = document.getElementById('confirmPasswordError');

        /* ---------------- PHONE INPUT AUTO-FORMAT (improved) ---------------- */
        const prefix = "+63-";
        const maxDigits = 10; // local number digits (without country code)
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
                if (raw.length === 0) {
                    phoneInput.value = "";
                    return;
                }

                // If user pasted or typed leading "63", strip it
                if (raw.startsWith("63")) raw = raw.slice(2);
                if (raw.length > maxDigits) raw = raw.slice(0, maxDigits);

                // Build formatted string: XXX-XXX-XXXX
                let formatted = "";
                if (raw.length > 0) formatted += raw.slice(0, 3);
                if (raw.length > 3) formatted += "-" + raw.slice(3, 6);
                if (raw.length > 6) formatted += "-" + raw.slice(6, 10);

                phoneInput.value = prefix + formatted;
            });

            phoneInput.addEventListener('keydown', (e) => {
                const selStart = phoneInput.selectionStart;
                // Prevent deleting the prefix with Backspace/Delete when caret is inside prefix
                if ((e.key === "Backspace" || e.key === "Delete") && selStart <= prefix.length) {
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
                    // If after cut there are no digits, clear to show placeholder
                    const rawAfterCut = phoneInput.value.replace(/[^0-9]/g, "");
                    if (rawAfterCut.length === 0) phoneInput.value = "";
                }, 0);
            });

            phoneInput.addEventListener('blur', () => {
                // If only prefix remains, clear value so placeholder shows again
                const rawOnBlur = phoneInput.value.replace(/[^0-9]/g, "");
                if (rawOnBlur.length === 0) phoneInput.value = "";
            });
        }

        /* ---------------- LIVE VALIDATION ---------------- */
        if (firstNameInput) {
            firstNameInput.addEventListener('input', () => {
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
                const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
                if (!emailPattern.test(emailInput.value.trim())) {
                    showError(emailInput, emailError, 'Please enter a valid email address.');
                } else {
                    clearError(emailInput, emailError);
                    setFieldSuccess(emailInput);
                }
            });
        }

        if (phoneInput) {
            phoneInput.addEventListener('input', () => {
                const phonePattern = /^\+63-\d{3}-\d{3}-\d{4}$/;
                if (!phonePattern.test(phoneInput.value.trim())) {
                    showError(phoneInput, phoneError, 'Phone number must be in format +63-123-456-7890');
                } else {
                    clearError(phoneInput, phoneError);
                    setFieldSuccess(phoneInput);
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
        [firstNameInput, lastNameInput, emailInput, phoneInput, passwordInput, confirmPasswordInput].forEach((el) => {
            if (!el) return;
            el.addEventListener('blur', () => el.dispatchEvent(new Event('input')));
        });

        /* ---------------- FORM VALIDATION ON SUBMIT ---------------- */
        signupForm.addEventListener('submit', (e) => {
            e.preventDefault();

            // Trigger all live validators
            [firstNameInput, lastNameInput, emailInput, phoneInput, passwordInput, confirmPasswordInput].forEach((el) => {
                if (!el) return;
                el.dispatchEvent(new Event('input'));
            });

            // Determine if any errors are still visible
            const errorEls = [firstNameError, lastNameError, emailError, phoneError, passwordError, confirmPasswordError].filter(Boolean);
            const hasError = errorEls.some(err => err.classList.contains('show'));

            if (!hasError) {
                console.log('Form submitted successfully!');
                // window.location.href = "welcome.html"; // redirect example
            }
        });
    })();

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
