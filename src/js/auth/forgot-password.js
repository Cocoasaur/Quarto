document.addEventListener('DOMContentLoaded', () => {
    const form = document.getElementById('forgotPasswordForm');
    const emailInput = document.getElementById('forgotPasswordEmail');
    const emailError = document.getElementById('forgotPasswordEmailError');
    const statusEl = document.getElementById('forgotPasswordStatus');
    const submitBtn = document.getElementById('forgotPasswordSubmitBtn');
    const STRICT_SUCCESS_MESSAGE = 'If this email matches a tenant account, a reset link has been sent.';
    const FALLBACK_SUCCESS_MESSAGE = 'If this email matches an account, a reset link has been sent.';
    const RECOVERABLE_ERROR_MESSAGE = 'We could not process your request right now. Please try again.';
    const CONTINUE_URI_ERROR_MESSAGE = 'Password reset is not fully configured yet. Add this app domain to Firebase Authentication Authorized Domains.';

    if (!form || !emailInput || !emailError || !statusEl || !submitBtn) return;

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

    function setStatus(message, type) {
        statusEl.textContent = String(message || '').trim();
        statusEl.className = 'form-status show';
        statusEl.classList.add(type === 'error' ? 'form-status-error' : 'form-status-success');
    }

    function clearStatus() {
        statusEl.textContent = '';
        statusEl.className = 'form-status';
    }

    function validateEmail() {
        const email = String(emailInput.value || '').trim();
        const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

        if (!email) {
            showError(emailInput, emailError, 'Email is required.');
            return false;
        }

        if (!emailPattern.test(email)) {
            showError(emailInput, emailError, 'Please enter a valid email address.');
            return false;
        }

        clearError(emailInput, emailError);
        setFieldSuccess(emailInput);
        return true;
    }

    function isLocalDevLocation(locationLike = window.location) {
        const protocol = String(locationLike?.protocol || '').trim().toLowerCase();
        const hostname = String(locationLike?.hostname || '').trim().toLowerCase();
        return protocol === 'file:' || hostname === '127.0.0.1' || hostname === 'localhost';
    }

    function buildCanonicalContinueUrl() {
        const configuredUrl = String(window.QuartoConfig?.passwordResetContinueUrl || '').trim();
        if (configuredUrl) {
            return configuredUrl;
        }

        const authDomain = String(window.QuartoConfig?.authDomain || window.auth?.app?.options?.authDomain || '').trim();
        if (authDomain) {
            return `https://${authDomain}/auth/sign-in.html`;
        }

        return 'https://quarto-4d613.firebaseapp.com/auth/sign-in.html';
    }

    function buildSignInContinueUrl() {
        try {
            const canonicalUrl = new URL(buildCanonicalContinueUrl());
            if (canonicalUrl.protocol === 'https:' && !isLocalDevLocation(canonicalUrl)) {
                return canonicalUrl.href;
            }
        } catch (error) {
            console.warn('Could not resolve canonical password reset continue URL:', error);
        }

        return 'https://quarto-4d613.firebaseapp.com/auth/sign-in.html';
    }

    function canUseTenantEligibilityCheck() {
        return Boolean(window.functions && typeof window.functions.httpsCallable === 'function');
    }

    async function getTenantResetEligibility(email) {
        if (!canUseTenantEligibilityCheck()) {
            throw new Error('Cloud Functions are unavailable.');
        }

        const callable = window.functions.httpsCallable('requestTenantPasswordResetEligibility');
        const response = await callable({ email });
        return Boolean(response?.data?.eligible);
    }

    function isMissingUserError(error) {
        return String(error?.code || '').trim().toLowerCase() === 'auth/user-not-found';
    }

    function getResetErrorMessage(error) {
        const code = String(error?.code || '').trim().toLowerCase();

        if (code === 'auth/unauthorized-continue-uri' ||
            code === 'auth/invalid-continue-uri' ||
            code === 'auth/missing-continue-uri') {
            return CONTINUE_URI_ERROR_MESSAGE;
        }

        if (code === 'auth/network-request-failed') {
            return 'Network error. Please check your connection and try again.';
        }

        if (code === 'auth/too-many-requests') {
            return 'Too many reset attempts were made. Please wait a bit and try again.';
        }

        if (code === 'auth/invalid-email') {
            return 'Please enter a valid email address.';
        }

        return RECOVERABLE_ERROR_MESSAGE;
    }

    emailInput.addEventListener('input', () => {
        clearStatus();
        if (!emailInput.value.trim()) {
            clearError(emailInput, emailError);
            return;
        }
        validateEmail();
    });

    emailInput.addEventListener('blur', validateEmail);

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        clearStatus();

        if (!validateEmail()) return;

        const email = String(emailInput.value || '').trim().toLowerCase();
        submitBtn.disabled = true;
        submitBtn.textContent = 'Sending reset link...';
        const usingStrictEligibilityCheck = canUseTenantEligibilityCheck();
        const successMessage = usingStrictEligibilityCheck ? STRICT_SUCCESS_MESSAGE : FALLBACK_SUCCESS_MESSAGE;

        try {
            let eligible = true;

            if (usingStrictEligibilityCheck) {
                eligible = await getTenantResetEligibility(email);
            }

            if (eligible) {
                await window.auth.sendPasswordResetEmail(email, {
                    url: buildSignInContinueUrl()
                });
            }

            clearError(emailInput, emailError);
            setStatus(successMessage, 'success');
            form.reset();
        } catch (error) {
            if (!usingStrictEligibilityCheck && isMissingUserError(error)) {
                clearError(emailInput, emailError);
                setStatus(successMessage, 'success');
                form.reset();
                return;
            }

            console.error('Forgot password error:', error);
            setStatus(getResetErrorMessage(error), 'error');
        } finally {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Send reset link';
        }
    });
});
