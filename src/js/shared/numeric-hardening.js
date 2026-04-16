/**
 * numeric-hardening.js
 * Prevent negative values for money-like numeric inputs by stripping `-` on input.
 *
 * Applies to:
 * - Fields with `data-nonnegative="1"`
 * - Numeric inputs where `min` is >= 0
 */

(function () {
    if (window.QuartoNumericHardening?.__initialized) return;

    function toMinNumber(el) {
        const raw = el?.getAttribute?.('min');
        if (raw == null || raw === '') return null;
        const parsed = Number(raw);
        return Number.isFinite(parsed) ? parsed : null;
    }

    function isNonNegativeField(el) {
        if (!el || el.disabled) return false;
        const tag = String(el.tagName || '').toLowerCase();
        if (tag !== 'input') return false;

        if (String(el.dataset?.nonnegative || '') === '1') return true;

        const type = String(el.type || '').toLowerCase();
        if (type !== 'number') return false;

        const minVal = toMinNumber(el);
        return minVal != null && minVal >= 0;
    }

    function stripNegativeSigns(el) {
        if (!el) return;
        const next = String(el.value ?? '');
        if (!next.includes('-')) return;
        el.value = next.replace(/-/g, '');
    }

    function onKeyDownCapture(event) {
        const target = event.target;
        if (!isNonNegativeField(target)) return;
        if (event.key === '-') {
            event.preventDefault();
        }
    }

    function onInputCapture(event) {
        const target = event.target;
        if (!isNonNegativeField(target)) return;
        stripNegativeSigns(target);
    }

    document.addEventListener('keydown', onKeyDownCapture, true);
    document.addEventListener('input', onInputCapture, true);

    window.QuartoNumericHardening = {
        __initialized: true,
        stripNegativeSigns
    };
})();

