// Optional page-specific script for sign-in pages.
// Safe by default: never display raw Firebase error codes/messages.
document.addEventListener('DOMContentLoaded', () => {
    if (window.QuartoAuthUI && typeof window.QuartoAuthUI.initSignIn === 'function') {
        window.QuartoAuthUI.initSignIn();
    }
});

