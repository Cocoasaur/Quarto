document.addEventListener('DOMContentLoaded', () => {
    const state = window.QuartoState || null;

    const form = document.getElementById('profileForm');
    const firstNameInput = document.getElementById('firstName');
    const lastNameInput = document.getElementById('lastName');
    const genderInput = document.getElementById('gender');
    const emailInput = document.getElementById('email');
    const phoneInput = document.getElementById('phone');

    if (!form || !firstNameInput || !lastNameInput || !genderInput || !emailInput || !phoneInput) return;

    const session = state?.getActiveSession ? state.getActiveSession() : null;
    if (!session || session.role !== 'tenant') {
        window.location.href = '../auth/sign-in.html';
        return;
    }

    const approval = state?.getApprovalState ? state.getApprovalState(session.uid, session.email) : 'pending';
    if (approval !== 'approved') {
        window.location.href = '../auth/waiting-approval.html';
        return;
    }

    function normalizeEmail(value) {
        return state?.normalizeEmail ? state.normalizeEmail(value) : String(value || '').trim().toLowerCase();
    }

    function readRegistrationSnapshot() {
        const uid = String(session.uid || '').trim();
        const email = normalizeEmail(session.email);

        const pendingApprovals = state?.getPendingApprovals ? state.getPendingApprovals() : [];
        const pending = pendingApprovals.find(item => {
            const sameUid = uid && String(item?.uid || '').trim() === uid;
            const sameEmail = email && normalizeEmail(item?.email) === email;
            return sameUid || sameEmail;
        });

        if (pending) {
            return {
                firstName: String(pending.firstName || '').trim(),
                lastName: String(pending.lastName || '').trim(),
                email: String(pending.email || session.email || '').trim(),
                phone: String(pending.phone || '').trim()
            };
        }

        const tenants = state?.getTenants ? state.getTenants() : [];
        const managed = tenants.find(item => {
            const sameUid = uid && String(item?.uid || '').trim() === uid;
            const sameEmail = email && normalizeEmail(item?.email) === email;
            return sameUid || sameEmail;
        });

        if (managed) {
            return {
                firstName: String(managed.firstName || '').trim(),
                lastName: String(managed.lastName || '').trim(),
                email: String(managed.email || session.email || '').trim(),
                phone: String(managed.phone || '').trim()
            };
        }

        return {
            firstName: String(session.firstName || '').trim(),
            lastName: String(session.lastName || '').trim(),
            email: String(session.email || '').trim(),
            phone: ''
        };
    }

    function populateForm(profile) {
        firstNameInput.value = profile.firstName || '';
        lastNameInput.value = profile.lastName || '';
        emailInput.value = profile.email || '';
        phoneInput.value = profile.phone || '';
        genderInput.value = profile.gender || '';
    }

    function updateTopbarCache(profile) {
        const cached = state?.parseJSON ? state.parseJSON(localStorage.getItem('quartoUserParams'), {}) : {};
        const next = {
            ...cached,
            firstName: profile.firstName || session.firstName || '',
            lastName: profile.lastName || session.lastName || '',
            email: profile.email || session.email || ''
        };
        localStorage.setItem('quartoUserParams', JSON.stringify(next));
    }

    function showSavedMessage() {
        if (typeof window.showNotification === 'function') {
            window.showNotification('Profile updated successfully.', 'success');
            return;
        }

        const toast = document.createElement('div');
        toast.textContent = 'Profile updated successfully.';
        toast.style.cssText = 'position:fixed;top:20px;right:20px;padding:10px 14px;background:#10b981;color:#fff;border-radius:8px;z-index:10050;font-size:13px;font-weight:600;';
        document.body.appendChild(toast);
        setTimeout(() => toast.remove(), 2200);
    }

    const existingProfile = state?.getTenantProfile ? state.getTenantProfile(session.uid) : null;
    const registrationProfile = readRegistrationSnapshot();

    const initialProfile = {
        firstName: existingProfile?.firstName || registrationProfile.firstName || '',
        lastName: existingProfile?.lastName || registrationProfile.lastName || '',
        email: existingProfile?.email || registrationProfile.email || session.email || '',
        phone: existingProfile?.phone || registrationProfile.phone || '',
        gender: existingProfile?.gender || ''
    };

    populateForm(initialProfile);
    state?.upsertTenantProfile?.(session.uid, initialProfile);

    form.addEventListener('submit', (event) => {
        event.preventDefault();

        const nextProfile = {
            firstName: String(firstNameInput.value || '').trim(),
            lastName: String(lastNameInput.value || '').trim(),
            email: String(emailInput.value || '').trim(),
            phone: String(phoneInput.value || '').trim(),
            gender: String(genderInput.value || '').trim()
        };

        if (!nextProfile.firstName || !nextProfile.lastName || !nextProfile.email || !nextProfile.phone) {
            return;
        }

        state?.upsertTenantProfile?.(session.uid, nextProfile);
        state?.setActiveSession?.({
            ...session,
            firstName: nextProfile.firstName,
            lastName: nextProfile.lastName,
            email: nextProfile.email,
            role: 'tenant'
        });

        updateTopbarCache(nextProfile);
        showSavedMessage();
    });
});
