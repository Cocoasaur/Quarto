// Optional page-specific script for sign-up pages.
// Safe by default: never display raw Firebase error codes/messages.
document.addEventListener('DOMContentLoaded', () => {
    if (window.QuartoAuthUI && typeof window.QuartoAuthUI.initSignUp === 'function') {
        window.QuartoAuthUI.initSignUp();
    }
});

