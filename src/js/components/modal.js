/**
 * modal.js
 * A reusable class for managing modals across the Quarto application.
 * Self-contained: includes inline base styles so it works regardless of CSS load order.
 */

class Modal {
    constructor(options = {}) {
        this.options = Object.assign({
            id: 'generic-modal',
            title: 'Modal Title',
            content: '',
            width: 'medium',         // 'small' | 'medium' | 'large'
            onClose: null,
            onConfirm: null,
            showFooter: true,
            showCloseButton: true,
            confirmText: 'Confirm',
            cancelText: 'Cancel',
        }, options);

        this._escListener = null;
        this._init();
    }

    // ─── Private ──────────────────────────────────────────────────────────────

    _init() {
        this.overlay = document.createElement('div');
        this.overlay.id = this.options.id;

        // Inline base styles — ensures the overlay is always visible even if
        // the external stylesheet hasn't loaded or is missing the active rule.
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

        // Width map
        const widths = { small: '380px', medium: '560px', large: '780px' };
        const maxWidth = widths[this.options.width] || widths.medium;

        this.overlay.innerHTML = `
            <div class="modal-content" style="
                background: #fff;
                border-radius: 12px;
                width: 100%;
                max-width: ${maxWidth};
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
                    ${this.options.showCloseButton
                ? `<button class="modal-close-btn" style="
                            background: none; border: none; cursor: pointer;
                            font-size: 22px; color: #6b7280; line-height: 1;
                            padding: 0 4px;">
                            &times;
                           </button>`
                : ''}
                </div>

                <div class="modal-body" style="padding: 24px; overflow-y: auto; max-height: 60vh;">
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
                        background: #fff; border: 1px solid #d1d5db; color: #374151;">
                        ${this.options.cancelText}
                    </button>
                    ${this.options.onConfirm ? `
                    <button class="btn-modal confirm-action" style="
                        padding: 8px 18px; border-radius: 8px; cursor: pointer; font-size: 14px;
                        background: #1e3a5f; border: none; color: #fff; font-weight: 500;">
                        ${this.options.confirmText}
                    </button>` : ''}
                </div>` : ''}
            </div>
        `;

        document.body.appendChild(this.overlay);
        this._bindEvents();
    }

    _bindEvents() {
        const closeBtn = this.overlay.querySelector('.modal-close-btn');
        const cancelBtn = this.overlay.querySelector('.close-action');
        const confirmBtn = this.overlay.querySelector('.confirm-action');

        if (closeBtn) closeBtn.addEventListener('click', () => this.close());
        if (cancelBtn) cancelBtn.addEventListener('click', () => this.close());

        if (confirmBtn && this.options.onConfirm) {
            confirmBtn.addEventListener('click', () => this.options.onConfirm(this));
        }

        this._escListener = (e) => { if (e.key === 'Escape') this.close(); };
        document.addEventListener('keydown', this._escListener);
    }

    // ─── Public API ───────────────────────────────────────────────────────────

    open() {
        this.overlay.style.display = 'flex';
        document.body.style.overflow = 'hidden';
    }

    close() {
        this.overlay.style.display = 'none';
        document.body.style.overflow = '';
        document.removeEventListener('keydown', this._escListener);

        setTimeout(() => {
            this.overlay?.parentNode?.removeChild(this.overlay);
            this.options.onClose?.();
        }, 150);
    }

    /** Replace the modal body HTML at runtime. */
    setContent(html) {
        const body = this.overlay.querySelector('.modal-body');
        if (body) body.innerHTML = html;
    }
}

// ─── Global exposure ──────────────────────────────────────────────────────────

window.Modal = Modal;

/**
 * Quick confirmation dialog helper.
 * @param {string}   title
 * @param {string}   message
 * @param {Function} onConfirm
 */
window.showGlobalConfirmation = function (title, message, onConfirm) {
    new Modal({
        title,
        content: `<p style="margin:0; color:#374151;">${message}</p>`,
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