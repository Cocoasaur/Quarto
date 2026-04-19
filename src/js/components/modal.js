/**
 * modal.js
 * Reusable modal + global notification helpers.
 * Self-contained: inline styles keep behavior stable even when CSS loads late.
 */

class Modal {
    constructor(options = {}) {
        this.options = Object.assign({
            id: 'generic-modal',
            title: 'Modal Title',
            content: '',
            width: 'medium', // 'small' | 'medium' | 'large' | 'xlarge'
            onClose: null,
            onConfirm: null,
            showFooter: true,
            // Deprecated: the header close button was removed. Keep the option for backwards compatibility.
            showCloseButton: false,
            confirmText: 'Confirm',
            cancelText: 'Cancel',
        }, options);

        this._escListener = null;
        this._init();
    }

    _init() {
        this.overlay = document.createElement('div');
        this.overlay.id = this.options.id;

        Object.assign(this.overlay.style, {
            display: 'none',
            position: 'fixed',
            inset: '0',
            zIndex: '9999',
            backgroundColor: 'rgba(0, 0, 0, 0.45)',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px',
            boxSizing: 'border-box',
        });

        const widths = { small: '380px', medium: '560px', large: '780px', xlarge: '1080px' };
        const widthKey = widths[this.options.width] ? this.options.width : 'medium';
        const maxWidth = widths[widthKey];

        this.overlay.innerHTML = `
            <div class="modal-content modal-${widthKey}" data-modal-width="${widthKey}" style="
                background: #fff;
                border-radius: 12px;
                width: 100%;
                max-width: min(${maxWidth}, calc(100vw - 40px));
                box-shadow: 0 20px 60px rgba(0,0,0,0.2);
                overflow: hidden;
                display: flex;
                flex-direction: column;
            ">
                <div class="modal-header" style="
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    padding: 18px 24px;
                    border-bottom: 1px solid #e5e7eb;
                ">
                    <h2 style="margin: 0; font-size: 17px; font-weight: 600; color: #111827;">
                        ${this.options.title}
                    </h2>
                </div>

                <div class="modal-body" style="padding: 24px; overflow-y: auto; max-height: 72vh;">
                    ${this.options.content}
                </div>

                ${this.options.showFooter ? `
                <div class="modal-footer" style="
                    display: flex;
                    justify-content: flex-end;
                    gap: 10px;
                    padding: 16px 24px;
                    border-top: 1px solid #e5e7eb;
                    background: #f9fafb;
                ">
                    <button class="btn-modal close-action" style="
                        padding: 8px 18px; border-radius: 8px; cursor: pointer; font-size: 14px;
                        background: #fff; border: 1px solid #d1d5db; color: #374151;
                    ">
                        ${this.options.cancelText}
                    </button>
                    ${this.options.onConfirm ? `
                    <button class="btn-modal confirm-action" style="
                        padding: 8px 18px; border-radius: 8px; cursor: pointer; font-size: 14px;
                        background: #1e3a5f; border: none; color: #fff; font-weight: 500;
                    ">
                        ${this.options.confirmText}
                    </button>` : ''}
                </div>` : ''}
            </div>
        `;

        document.body.appendChild(this.overlay);
        this._bindEvents();
    }

    _bindEvents() {
        const cancelBtn = this.overlay.querySelector('.close-action');
        const confirmBtn = this.overlay.querySelector('.confirm-action');

        if (cancelBtn) cancelBtn.addEventListener('click', () => this.close());

        if (confirmBtn && this.options.onConfirm) {
            confirmBtn.addEventListener('click', () => this.options.onConfirm(this));
        }

        this._escListener = (event) => {
            if (event.key === 'Escape') this.close();
        };
        document.addEventListener('keydown', this._escListener);

        this._enterListener = (event) => {
            if (event.key !== 'Enter' ||
                event.defaultPrevented ||
                event.isComposing ||
                event.repeat ||
                event.altKey ||
                event.ctrlKey ||
                event.metaKey ||
                event.shiftKey) {
                return;
            }

            const target = event.target;
            if (!(target instanceof HTMLElement) || !this.overlay.contains(target)) return;

            const form = target.closest('form');
            if (!form) return;

            if (target.closest('[contenteditable="true"]')) return;
            if (target.matches('textarea, select, button, a, summary')) return;
            if (target.hasAttribute('disabled') || target.getAttribute('aria-disabled') === 'true') return;

            if (target instanceof HTMLInputElement) {
                const inputType = String(target.type || '').trim().toLowerCase();
                if (['button', 'submit', 'reset', 'checkbox', 'radio', 'file'].includes(inputType)) return;
            }

            const submitBtn = this.overlay.querySelector('.confirm-action');
            if (!(submitBtn instanceof HTMLButtonElement) || submitBtn.disabled) return;

            event.preventDefault();
            submitBtn.click();
        };
        this.overlay.addEventListener('keydown', this._enterListener);
    }

    open() {
        this.overlay.style.display = 'flex';
        document.body.style.overflow = 'hidden';
    }

    close() {
        this.overlay.style.display = 'none';
        document.body.style.overflow = '';
        document.removeEventListener('keydown', this._escListener);
        if (this._enterListener) {
            this.overlay.removeEventListener('keydown', this._enterListener);
        }

        window.setTimeout(() => {
            this.overlay?.parentNode?.removeChild(this.overlay);
            this.options.onClose?.();
        }, 150);
    }

    setContent(html) {
        const body = this.overlay.querySelector('.modal-body');
        if (body) body.innerHTML = html;
    }
}

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function getNotificationHost() {
    let host = document.getElementById('global-ui-notification-host');
    if (host) return host;

    host = document.createElement('div');
    host.id = 'global-ui-notification-host';
    host.setAttribute('aria-live', 'polite');
    host.setAttribute('aria-atomic', 'true');
    Object.assign(host.style, {
        position: 'fixed',
        top: '16px',
        right: '16px',
        zIndex: '10001',
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        pointerEvents: 'none',
        maxWidth: 'min(420px, calc(100vw - 32px))',
    });

    document.body.appendChild(host);
    return host;
}

function getNotificationTone(type) {
    const key = String(type || 'info').trim().toLowerCase();
    if (key === 'success') return { bg: '#ecfdf3', border: '#10b981', color: '#064e3b' };
    if (key === 'error' || key === 'danger') return { bg: '#fef2f2', border: '#ef4444', color: '#7f1d1d' };
    if (key === 'warning' || key === 'warn') return { bg: '#fffbeb', border: '#f59e0b', color: '#78350f' };
    return { bg: '#eff6ff', border: '#3b82f6', color: '#1e3a8a' };
}

window.Modal = Modal;

/**
 * Global toast-like UI notification.
 * @param {string} message
 * @param {string} type success | error | warning | info
 * @param {object} options
 */
window.showNotification = function (message, type = 'info', options = {}) {
    const text = String(message ?? '').trim();
    if (!text) return;

    if (!document.body) {
        console.log(text);
        return;
    }

    const host = getNotificationHost();
    const tone = getNotificationTone(type);
    const durationMs = Number(options?.durationMs);
    const autoHideMs = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 3200;

    const toast = document.createElement('div');
    toast.setAttribute('role', 'status');
    toast.style.pointerEvents = 'auto';
    toast.style.background = tone.bg;
    toast.style.color = tone.color;
    toast.style.border = `1px solid ${tone.border}`;
    toast.style.borderLeft = `4px solid ${tone.border}`;
    toast.style.borderRadius = '10px';
    toast.style.padding = '10px 12px';
    toast.style.fontSize = '13px';
    toast.style.fontWeight = '600';
    toast.style.boxShadow = '0 14px 26px rgba(15, 23, 42, 0.18)';
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(-6px)';
    toast.style.transition = 'opacity 120ms ease, transform 120ms ease';
    toast.innerHTML = `
        <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:10px;">
            <span style="line-height:1.35; word-break:break-word;">${escapeHtml(text)}</span>
            <button type="button" aria-label="Dismiss notification" style="
                border:none;
                background:transparent;
                cursor:pointer;
                color:${tone.color};
                font-size:12px;
                font-weight:700;
                line-height:1.2;
                padding:4px 0;
            ">Dismiss</button>
        </div>
    `;

    host.appendChild(toast);

    const dismiss = () => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateY(-6px)';
        window.setTimeout(() => {
            toast.remove();
        }, 150);
    };

    window.requestAnimationFrame(() => {
        toast.style.opacity = '1';
        toast.style.transform = 'translateY(0)';
    });

    const dismissBtn = toast.querySelector('button');
    dismissBtn?.addEventListener('click', dismiss);
    window.setTimeout(dismiss, autoHideMs);
};

/**
 * Maps technical Firestore/Firebase error codes to user-friendly messages.
 * @param {any} error The error object or string.
 * @param {string} fallback A fallback message if no mapping is found.
 */
window.getFriendlyErrorMessage = function (error, fallback = 'Action failed. Please try again.') {
    if (!error) return fallback;

    if (error && error.isUserFacing && typeof error.message === 'string' && error.message.trim()) {
        return error.message.trim();
    }

    // Handle strings
    if (typeof error === 'string') {
        const lower = error.toLowerCase();
        if (lower.includes('permission-denied') || lower.includes('insufficient permissions')) {
            return 'You do not have permission to perform this action.';
        }
        if (lower.includes('not-found')) {
            return 'The requested record was not found.';
        }
        if (lower.includes('already-exists')) {
            return 'This record already exists.';
        }
        if (lower.includes('unavailable')) {
            return 'The service is temporarily unavailable. Please check your connection.';
        }
        if (lower.includes('network')) {
            return 'Network error. Please check your connection and try again.';
        }
        if (lower.includes('timeout') || lower.includes('deadline-exceeded')) {
            return 'The request timed out. Please try again.';
        }
        if (lower.includes('too-many-requests')) {
            return 'Too many attempts were made. Please try again later.';
        }
        return fallback;
    }

    // Handle Firebase error objects
    const code = String(error.code || '').toLowerCase();
    const mappings = {
        'permission-denied': 'You do not have permission to perform this action.',
        'unauthenticated': 'Your session has expired. Please sign in again.',
        'already-exists': 'This record already exists.',
        'not-found': 'The requested record was not found.',
        'resource-exhausted': 'System quota exceeded. Please try again later.',
        'failed-precondition': 'The action could not be completed due to current system state.',
        'unavailable': 'The service is temporarily unavailable. Please check your connection.',
        'deadline-exceeded': 'The request timed out. Please try again.',
        'cancelled': 'The action was cancelled.',
    };

    return mappings[code] || fallback;
};

/**
 * Callback-based confirmation dialog helper.
 */
window.showGlobalConfirmation = function (title, message, onConfirm) {
    new Modal({
        title,
        content: `<p style="margin:0; color:#374151;">${escapeHtml(message)}</p>`,
        width: 'small',
        showCloseButton: false,
        confirmText: 'Yes, Proceed',
        cancelText: 'No, Cancel',
        onConfirm: (modal) => {
            onConfirm();
            modal.close();
        },
    }).open();
};

/**
 * Promise-based confirmation dialog helper.
 * Resolves true on confirm, false on close/cancel.
 */
window.showGlobalConfirmationAsync = function (title, message, options = {}) {
    return new Promise((resolve) => {
        let settled = false;
        const settle = (value) => {
            if (settled) return;
            settled = true;
            resolve(Boolean(value));
        };

        const confirmVariant = String(options?.confirmVariant || '').trim().toLowerCase();

        const confirmationModal = new Modal({
            title: title || 'Confirm Action',
            content: `<p style="margin:0; color:#374151;">${escapeHtml(message || '')}</p>`,
            width: 'small',
            showCloseButton: false,
            confirmText: options?.confirmText || 'Confirm',
            cancelText: options?.cancelText || 'Cancel',
            onClose: () => settle(false),
            onConfirm: (modalInstance) => {
                settle(true);
                modalInstance.close();
            },
        });

        confirmationModal.open();

        const confirmBtn = confirmationModal.overlay?.querySelector('.confirm-action');
        if (confirmBtn && confirmVariant === 'danger') {
            confirmBtn.style.backgroundColor = '#dc2626';
        } else if (confirmBtn && confirmVariant === 'success') {
            confirmBtn.style.backgroundColor = '#059669';
        }
    });
};
