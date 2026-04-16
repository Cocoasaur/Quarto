/**
 * form-validation.js
 * Lightweight, shared form validation:
 * - Adds `.form-error` class to invalid fields (visual cue)
 * - Shows `<span class="error-text">` below invalid fields
 * - Validates on blur (capture) and on submit (capture)
 *
 * Opt-outs:
 * - Add `data-no-validate="1"` to fields you don't want validated
 * - Add `data-no-validate="1"` to a <form> to skip submit handling
 *
 * Custom rules:
 * - data-match="#otherId" to require equality (e.g., confirm password)
 * - data-match-message="..." to override mismatch message
 * - data-required-message="..." to override required message
 * - data-invalid-message="..." to override generic invalid message
 */

(function () {
    if (window.QuartoFormValidation?.__initialized) return;

    const ERROR_CLASS = 'form-error';
    const ERROR_TEXT_CLASS = 'error-text';
    const SHOW_CLASS = 'show';

    function isFieldLike(el) {
        if (!el) return false;
        const tag = String(el.tagName || '').toLowerCase();
        return tag === 'input' || tag === 'select' || tag === 'textarea';
    }

    function isSkippableField(el) {
        if (!isFieldLike(el)) return true;
        if (el.disabled) return true;
        if (String(el.type || '').toLowerCase() === 'hidden') return true;
        if (el.closest('[data-no-validate="1"]')) return true;
        return false;
    }

    function getFieldKey(el) {
        const id = String(el.id || '').trim();
        if (id) return id;
        const name = String(el.name || '').trim();
        if (name) return name;
        return '';
    }

    function getOrCreateErrorTextEl(field) {
        if (!field) return null;

        const key = getFieldKey(field);
        const group =
            field.closest('.form-group') ||
            field.closest('.modal-form-group') ||
            field.closest('.modal-form-row') ||
            field.closest('.modal-form-section') ||
            field.parentElement ||
            field;

        const insertionTarget = field.parentElement?.classList?.contains('password-input')
            ? field.parentElement
            : field;

        // Reuse a nearby error-text node if one already exists.
        if (insertionTarget.nextElementSibling && insertionTarget.nextElementSibling.classList?.contains(ERROR_TEXT_CLASS)) {
            return insertionTarget.nextElementSibling;
        }

        if (key) {
            const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(key) : key;
            const existing = group.querySelector?.(`.${ERROR_TEXT_CLASS}[data-error-for="${escaped}"]`);
            if (existing) return existing;
        }

        const span = document.createElement('span');
        span.className = ERROR_TEXT_CLASS;
        span.setAttribute('role', 'alert');
        if (key) span.dataset.errorFor = key;

        // Insert immediately after the field (or after wrapper for password inputs, etc.).
        insertionTarget.insertAdjacentElement('afterend', span);
        return span;
    }

    function setFieldError(field, message) {
        if (!field) return;
        field.classList.add(ERROR_CLASS);
        field.setAttribute('aria-invalid', 'true');

        const errorEl = getOrCreateErrorTextEl(field);
        if (errorEl) {
            errorEl.textContent = String(message || '').trim();
            errorEl.classList.add(SHOW_CLASS);
        }
    }

    function clearFieldError(field) {
        if (!field) return;
        field.classList.remove(ERROR_CLASS);
        field.removeAttribute('aria-invalid');

        const errorEl = getOrCreateErrorTextEl(field);
        if (errorEl) {
            errorEl.textContent = '';
            errorEl.classList.remove(SHOW_CLASS);
        }
    }

    function getConstraintMessage(field) {
        const requiredMessage = field?.dataset?.requiredMessage || 'This field is required.';
        const invalidMessage = field?.dataset?.invalidMessage || 'Invalid value.';
        const matchMessage = field?.dataset?.matchMessage || 'Values do not match.';

        const value = field.value;
        const trimmed = typeof value === 'string' ? value.trim() : value;

        // Custom match rule (e.g., confirm password)
        const matchSelector = String(field?.dataset?.match || '').trim();
        if (matchSelector) {
            const other = document.querySelector(matchSelector);
            const otherVal = String(other?.value ?? '').trim();
            if (String(trimmed ?? '') !== otherVal) {
                return matchMessage;
            }
        }

        // Use HTML constraint validation when available
        if (typeof field.checkValidity === 'function') {
            const ok = field.checkValidity();
            if (ok) return '';

            const validity = field.validity || {};
            if (validity.valueMissing) return requiredMessage;
            if (validity.typeMismatch) {
                const type = String(field.type || '').toLowerCase();
                if (type === 'email') return 'Invalid email address.';
                return invalidMessage;
            }
            if (validity.patternMismatch) return field?.dataset?.patternMessage || 'Invalid format.';
            if (validity.tooShort) {
                const min = Number(field.getAttribute('minlength') || field.minLength || 0);
                return min > 0 ? `Must be at least ${min} characters.` : invalidMessage;
            }
            if (validity.tooLong) return invalidMessage;
            if (validity.rangeUnderflow || validity.rangeOverflow) return invalidMessage;
            if (validity.stepMismatch) return invalidMessage;
        } else {
            // Fallback: basic required check
            if (field.hasAttribute('required') && !String(trimmed ?? '')) return requiredMessage;
        }

        return invalidMessage;
    }

    function validateField(field) {
        if (!isFieldLike(field) || isSkippableField(field)) return true;

        const message = getConstraintMessage(field);
        if (!message) {
            clearFieldError(field);
            return true;
        }

        setFieldError(field, message);
        return false;
    }

    function getFormFields(form) {
        if (!form) return [];
        return Array.from(form.querySelectorAll('input, select, textarea'))
            .filter((field) => !isSkippableField(field));
    }

    function validateForm(form) {
        const fields = getFormFields(form);
        let firstInvalid = null;

        fields.forEach((field) => {
            const ok = validateField(field);
            if (!ok && !firstInvalid) firstInvalid = field;
        });

        if (firstInvalid) {
            try {
                firstInvalid.focus({ preventScroll: false });
                firstInvalid.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
            } catch { /* noop */ }
            return false;
        }

        return true;
    }

    function onBlurCapture(event) {
        const target = event.target;
        if (!isFieldLike(target) || isSkippableField(target)) return;
        validateField(target);
    }

    function onSubmitCapture(event) {
        const form = event.target;
        if (!form || String(form.tagName || '').toLowerCase() !== 'form') return;
        if (form.closest('[data-no-validate="1"]')) return;

        const ok = validateForm(form);
        if (!ok) {
            event.preventDefault();
            event.stopImmediatePropagation();
        }
    }

    // Event delegation (supports dynamically injected forms, e.g., modals).
    document.addEventListener('blur', onBlurCapture, true);
    document.addEventListener('submit', onSubmitCapture, true);

    window.QuartoFormValidation = {
        __initialized: true,
        validateField,
        validateForm,
        clearFieldError,
        setFieldError
    };
})();
