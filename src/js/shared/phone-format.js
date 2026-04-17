(function () {
    'use strict';

    if (window.QuartoPhone) return;

    var DISPLAY_PREFIX = '+63 ';
    var PLACEHOLDER = '+63 912 345 6789';
    var VALID_PATTERN = /^\+63 9\d{2} \d{3} \d{4}$/;
    var MAX_DIGITS = 12; // 63 + 10 mobile digits

    function getDigits(value) {
        return String(value || '').replace(/\D/g, '');
    }

    function normalizeDigits(value) {
        var digits = getDigits(value);
        if (!digits) return '';

        if (digits.indexOf('639') === 0) {
            return digits.slice(0, MAX_DIGITS);
        }

        if (digits.indexOf('63') === 0) {
            var localDigits = digits.slice(2);
            if (localDigits.indexOf('0') === 0 && localDigits.length > 1) {
                localDigits = localDigits.slice(1);
            }
            return ('63' + localDigits).slice(0, MAX_DIGITS);
        }

        if (digits.indexOf('09') === 0) {
            return ('63' + digits.slice(1)).slice(0, MAX_DIGITS);
        }

        if (digits.indexOf('9') === 0) {
            return ('63' + digits).slice(0, MAX_DIGITS);
        }

        return ('63' + digits).slice(0, MAX_DIGITS);
    }

    function formatDigits(digits) {
        var normalized = normalizeDigits(digits);
        if (!normalized) return '';

        var localDigits = normalized.slice(2);
        var formatted = '+63';

        if (localDigits.length > 0) {
            formatted += ' ' + localDigits.slice(0, 3);
        }
        if (localDigits.length > 3) {
            formatted += ' ' + localDigits.slice(3, 6);
        }
        if (localDigits.length > 6) {
            formatted += ' ' + localDigits.slice(6, 10);
        }

        return formatted.trim();
    }

    function formatPhone(value) {
        return formatDigits(value);
    }

    function isValidPhone(value) {
        var formatted = formatPhone(value);
        var digits = normalizeDigits(value);
        return digits.length === MAX_DIGITS && digits.indexOf('639') === 0 && VALID_PATTERN.test(formatted);
    }

    function setCaretToEnd(input) {
        if (!input || typeof input.setSelectionRange !== 'function') return;
        var length = String(input.value || '').length;
        input.setSelectionRange(length, length);
    }

    function syncInputValue(input) {
        var digits = normalizeDigits(input && input.value);
        if (!digits || digits === '63') {
            input.value = '';
            return;
        }

        input.value = formatDigits(digits);
    }

    function applyPhoneInput(input) {
        if (!input || input.dataset.quartoPhoneInit === '1') return input;

        input.dataset.quartoPhoneInit = '1';
        input.setAttribute('inputmode', 'tel');
        input.setAttribute('placeholder', PLACEHOLDER);
        input.setAttribute('pattern', '\\+63 9\\d{2} \\d{3} \\d{4}');
        input.setAttribute('maxlength', '16');

        syncInputValue(input);

        input.addEventListener('focus', function () {
            if (!String(input.value || '').trim()) {
                input.value = DISPLAY_PREFIX;
            }
            setCaretToEnd(input);
        });

        input.addEventListener('input', function () {
            syncInputValue(input);
            setCaretToEnd(input);
        });

        input.addEventListener('keydown', function (event) {
            var start = Number(input.selectionStart || 0);
            var end = Number(input.selectionEnd || 0);
            var hasSelection = start !== end;
            if (!hasSelection && (event.key === 'Backspace' || event.key === 'Delete') && start <= DISPLAY_PREFIX.length) {
                event.preventDefault();
                setCaretToEnd(input);
            }
        });

        input.addEventListener('blur', function () {
            syncInputValue(input);
        });

        return input;
    }

    function bindPhoneInputs(root) {
        var scope = root && typeof root.querySelectorAll === 'function' ? root : document;
        Array.prototype.forEach.call(scope.querySelectorAll('input[type="tel"]'), function (input) {
            applyPhoneInput(input);
        });
    }

    window.QuartoPhone = {
        DISPLAY_PREFIX: DISPLAY_PREFIX,
        PLACEHOLDER: PLACEHOLDER,
        normalizeDigits: normalizeDigits,
        formatPhone: formatPhone,
        isValidPhone: isValidPhone,
        applyPhoneInput: applyPhoneInput,
        bindPhoneInputs: bindPhoneInputs,
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () {
            bindPhoneInputs(document);
        });
    } else {
        bindPhoneInputs(document);
    }
})();
