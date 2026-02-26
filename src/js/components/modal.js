/**
 * modal.js
 * A reusable Class for managing modals across the Quarto application.
 */

class Modal {
    constructor(options = {}) {
        this.options = Object.assign({
            id: 'generic-modal',
            title: 'Modal Title',
            content: '', // HTML string
            width: 'medium', // small, medium, large
            onClose: null,
            onConfirm: null,
            showFooter: true,
            showCloseButton: true, // Show X button in header
            confirmText: 'Confirm',
            cancelText: 'Cancel'
        }, options);

        this.modalElement = null;
        this.init();
    }

    init() {
        // Create Overlay
        this.overlay = document.createElement('div');
        this.overlay.className = 'modal-overlay';
        this.overlay.id = this.options.id;

        // Size Class
        let sizeClass = '';
        if (this.options.width === 'large') sizeClass = 'modal-lg';
        if (this.options.width === 'small') sizeClass = 'modal-sm';

        // HTML Structure
        this.overlay.innerHTML = `
            <div class="modal-content ${sizeClass}">
                <div class="modal-header">
                    <h2>${this.options.title}</h2>
                    ${this.options.showCloseButton ? '<button class="modal-close-btn">&times;</button>' : ''}
                </div>
                <div class="modal-body">
                    ${this.options.content}
                </div>
                ${this.options.showFooter ? `
                <div class="modal-footer">
                    <button class="btn-modal btn-secondary close-action">${this.options.cancelText}</button>
                    ${this.options.onConfirm ? `<button class="btn-modal btn-primary confirm-action">${this.options.confirmText}</button>` : ''}
                </div>
                ` : ''}
            </div>
        `;

        document.body.appendChild(this.overlay);
        this.bindEvents();
    }

    bindEvents() {
        // Close Button (X) - only if it exists
        const closeBtn = this.overlay.querySelector('.modal-close-btn');
        if (closeBtn) closeBtn.addEventListener('click', () => this.close());

        // Footer Close Button
        const footerCloseBtn = this.overlay.querySelector('.close-action');
        if (footerCloseBtn) footerCloseBtn.addEventListener('click', () => this.close());

        // Overlay Click - DISABLED (Overlay is not clickable)
        // Background clicks are now blocked via CSS pointer-events: none

        // Confirm Button
        const confirmBtn = this.overlay.querySelector('.confirm-action');
        if (confirmBtn && this.options.onConfirm) {
            confirmBtn.addEventListener('click', () => {
                this.options.onConfirm(this);
            });
        }

        // Escape Key Listener
        this.escListener = (e) => {
            if (e.key === 'Escape') this.close();
        };
        document.addEventListener('keydown', this.escListener);
    }

    open() {
        // Force reflow to enable transition
        // setTimeout(() => this.overlay.classList.add('active'), 10);
        // Direct add class works if appended to DOM already
        requestAnimationFrame(() => {
            this.overlay.classList.add('active');
        });
        document.body.style.overflow = 'hidden'; // Prevent background scrolling
    }

    close() {
        this.overlay.classList.remove('active');
        document.body.style.overflow = '';
        document.removeEventListener('keydown', this.escListener);

        // Wait for transition to finish before removing from DOM
        setTimeout(() => {
            if (this.overlay && this.overlay.parentNode) {
                this.overlay.parentNode.removeChild(this.overlay);
            }
            if (this.options.onClose) this.options.onClose();
        }, 300); // Match CSS transition time
    }

    setContent(html) {
        const body = this.overlay.querySelector('.modal-body');
        if (body) body.innerHTML = html;
    }
}

// Global Helper for Confirmation
window.showGlobalConfirmation = function (title, message, onConfirm) {
    new Modal({
        title: title,
        content: `<div class="confirmation-content"><p>${message}</p></div>`,
        width: 'small',
        showCloseButton: false, // Hide X button for confirmation dialogs
        confirmText: 'Yes, Proceed',
        cancelText: 'No, Cancel',
        onConfirm: (modal) => {
            onConfirm();
            modal.close();
        }
    }).open();
};
