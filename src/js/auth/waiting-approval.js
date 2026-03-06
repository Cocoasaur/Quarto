/**
 * waiting-approval.js
 * Controls the Waiting for Approval page.
 *
 * Sections covered:
 *  3 — "Done" button redirects to sign-in
 *  4 — Persistent approval gate (popstate / pageshow protection)
 */

document.addEventListener('DOMContentLoaded', () => {
    const doneBtn = document.getElementById('waitingDoneBtn');
    const state = window.QuartoState || null;

    const session = state?.getActiveSession ? state.getActiveSession() : null;
    if (!session || session.role !== 'tenant') {
        window.location.href = './sign-in.html';
        return;
    }

    // ── Section 4: Check current approval status ──────────────────
    function checkApproval() {
        return state?.getApprovalState
            ? state.getApprovalState(session.uid, session.email)
            : 'pending';
    }

    function enforceApprovalState() {
        const approval = checkApproval();

        if (approval === 'approved') {
            window.location.href = '../tenant/tenant-dashboard.html';
            return;
        }

        if (approval === 'rejected') {
            state?.clearActiveSession?.();
            if (window.auth && typeof window.auth.signOut === 'function') {
                window.auth.signOut().finally(() => {
                    window.location.href = './sign-in.html';
                });
            } else {
                window.location.href = './sign-in.html';
            }
        }
    }

    enforceApprovalState();

    // ── Section 4: Back-navigation protection ─────────────────────
    window.addEventListener('popstate', () => {
        enforceApprovalState();
    });

    window.addEventListener('pageshow', (event) => {
        if (event.persisted) {
            enforceApprovalState();
        }
    });

    // ── Section 3: Done button — redirect to sign-in ──────────────
    doneBtn?.addEventListener('click', () => {
        state?.clearActiveSession?.();
        if (window.auth && typeof window.auth.signOut === 'function') {
            window.auth.signOut().finally(() => {
                window.location.href = './sign-in.html';
            });
        } else {
            window.location.href = './sign-in.html';
        }
    });
});
