document.addEventListener('DOMContentLoaded', async () => {
    const state = window.QuartoState || null;
    const VALID_GENDERS = new Set(['male', 'female', 'other', 'prefer-not-to-say']);
    const TRACKED_PROFILE_FIELDS = ['firstName', 'lastName', 'phone', 'gender'];

    const form = document.getElementById('profileForm');
    const firstNameInput = document.getElementById('firstName');
    const lastNameInput = document.getElementById('lastName');
    const genderInput = document.getElementById('gender');
    const emailInput = document.getElementById('email');
    const phoneInput = document.getElementById('phone');
    const clearButton = document.getElementById('clearProfileChangesBtn');
    const submitButton = form?.querySelector('button[type="submit"]') || null;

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

    emailInput.readOnly = true;
    emailInput.setAttribute('readonly', 'true');
    emailInput.setAttribute('aria-readonly', 'true');

    function notify(message, type = 'info') {
        if (typeof window.showNotification === 'function') {
            window.showNotification(message, type);
            return;
        }

        console.log(String(message || ''));
    }

    function normalizeEmail(value) {
        return state?.normalizeEmail ? state.normalizeEmail(value) : String(value || '').trim().toLowerCase();
    }

    function formatPhone(value) {
        return window.QuartoPhone?.formatPhone?.(value) || String(value || '').trim();
    }

    function isValidPhone(value) {
        if (window.QuartoPhone?.isValidPhone) {
            return window.QuartoPhone.isValidPhone(value);
        }
        const digits = String(value || '').replace(/\D/g, '');
        return digits.length === 12 && digits.startsWith('639');
    }

    function getSafeEmail(profile = {}) {
        return String(profile.email || session.email || '').trim();
    }

    function readRegistrationSnapshot() {
        const uid = String(session.uid || '').trim();
        const email = normalizeEmail(session.email);

        const pendingApprovals = state?.getPendingApprovals ? state.getPendingApprovals() : [];
        const pending = pendingApprovals.find((item) => {
            const sameUid = uid && String(item?.uid || '').trim() === uid;
            const sameEmail = email && normalizeEmail(item?.email) === email;
            return sameUid || sameEmail;
        });

        if (pending) {
            return {
                firstName: String(pending.firstName || '').trim(),
                lastName: String(pending.lastName || '').trim(),
                email: String(pending.email || session.email || '').trim(),
                phone: formatPhone(pending.phone),
                gender: String(pending.gender || '').trim()
            };
        }

        const tenants = state?.getTenants ? state.getTenants() : [];
        const managed = tenants.find((item) => {
            const sameUid = uid && String(item?.uid || '').trim() === uid;
            const sameEmail = email && normalizeEmail(item?.email) === email;
            return sameUid || sameEmail;
        });

        if (managed) {
            return {
                firstName: String(managed.firstName || '').trim(),
                lastName: String(managed.lastName || '').trim(),
                email: String(managed.email || session.email || '').trim(),
                phone: formatPhone(managed.phone),
                gender: String(managed.gender || '').trim()
            };
        }

        return {
            firstName: String(session.firstName || '').trim(),
            lastName: String(session.lastName || '').trim(),
            email: String(session.email || '').trim(),
            phone: '',
            gender: ''
        };
    }

    async function readFirestoreProfile() {
        if (!window.db?.collection) return null;

        try {
            const tenantSnap = await window.db.collection('tenants').doc(String(session.uid || '').trim()).get();
            if (!tenantSnap.exists) return null;

            const tenantData = tenantSnap.data() || {};
            return {
                firstName: String(tenantData.firstName || '').trim(),
                lastName: String(tenantData.lastName || '').trim(),
                email: String(tenantData.email || session.email || '').trim(),
                phone: formatPhone(tenantData.phone),
                gender: String(tenantData.gender || '').trim()
            };
        } catch (error) {
            console.warn('Could not load tenant profile from Firestore:', error);
            return null;
        }
    }

    function populateForm(profile) {
        firstNameInput.value = profile.firstName || '';
        lastNameInput.value = profile.lastName || '';
        emailInput.value = getSafeEmail(profile);
        phoneInput.value = formatPhone(profile.phone || '');
        window.QuartoPhone?.applyPhoneInput?.(phoneInput);
        genderInput.value = profile.gender || '';
    }

    function updateTopbarCache(profile) {
        const cached = state?.parseJSON ? state.parseJSON(localStorage.getItem('quartoUserParams'), {}) : {};
        const next = {
            ...cached,
            firstName: profile.firstName || session.firstName || '',
            lastName: profile.lastName || session.lastName || '',
            email: getSafeEmail(profile)
        };
        localStorage.setItem('quartoUserParams', JSON.stringify(next));
    }

    function setSubmitState(active) {
        if (!submitButton) return;
        submitButton.disabled = Boolean(active);
        submitButton.textContent = active ? 'Saving...' : 'Update Profile';
        if (clearButton) {
            clearButton.disabled = Boolean(active);
        }
    }

    function getTrackedProfileChanges(previousProfile, nextProfile) {
        return TRACKED_PROFILE_FIELDS.filter((field) => String(previousProfile?.[field] || '') !== String(nextProfile?.[field] || ''));
    }

    function readFormProfile() {
        return {
            firstName: String(firstNameInput.value || '').trim(),
            lastName: String(lastNameInput.value || '').trim(),
            email: getSafeEmail(currentProfile),
            phone: formatPhone(phoneInput.value),
            gender: String(genderInput.value || '').trim()
        };
    }

    function syncClearButtonVisibility() {
        if (!clearButton) return;
        const changedFields = getTrackedProfileChanges(currentProfile, readFormProfile());
        clearButton.hidden = changedFields.length === 0;
    }

    const existingProfile = state?.getTenantProfile ? state.getTenantProfile(session.uid) : null;
    const registrationProfile = readRegistrationSnapshot();

    let currentProfile = {
        firstName: existingProfile?.firstName || registrationProfile.firstName || '',
        lastName: existingProfile?.lastName || registrationProfile.lastName || '',
        email: existingProfile?.email || registrationProfile.email || session.email || '',
        phone: formatPhone(existingProfile?.phone || registrationProfile.phone || ''),
        gender: existingProfile?.gender || registrationProfile.gender || ''
    };

    populateForm(currentProfile);
    syncClearButtonVisibility();
    state?.upsertTenantProfile?.(session.uid, currentProfile);

    const firestoreProfile = await readFirestoreProfile();
    if (firestoreProfile) {
        currentProfile = {
            firstName: firestoreProfile.firstName || currentProfile.firstName || '',
            lastName: firestoreProfile.lastName || currentProfile.lastName || '',
            email: firestoreProfile.email || currentProfile.email || session.email || '',
            phone: formatPhone(firestoreProfile.phone || currentProfile.phone || ''),
            gender: firestoreProfile.gender || currentProfile.gender || ''
        };

        populateForm(currentProfile);
        syncClearButtonVisibility();
        state?.upsertTenantProfile?.(session.uid, currentProfile);
    }

    [firstNameInput, lastNameInput, genderInput, phoneInput].forEach((field) => {
        field.addEventListener('input', syncClearButtonVisibility);
        field.addEventListener('change', syncClearButtonVisibility);
    });

    clearButton?.addEventListener('click', () => {
        populateForm(currentProfile);
        syncClearButtonVisibility();
        firstNameInput.focus();
    });

    form.addEventListener('submit', async (event) => {
        event.preventDefault();

        const nextProfile = readFormProfile();

        if (!nextProfile.firstName || !nextProfile.lastName || !nextProfile.email || !nextProfile.phone) {
            notify('Please complete all required profile fields.', 'warning');
            return;
        }

        if (!VALID_GENDERS.has(nextProfile.gender)) {
            notify('Please select a valid gender option.', 'warning');
            return;
        }

        if (!isValidPhone(nextProfile.phone)) {
            notify('Phone number must be in format +63 912 345 6789.', 'warning');
            return;
        }

        if (!window.db?.collection) {
            notify('Profile updates are unavailable right now. Please try again.', 'error');
            return;
        }

        const changedFields = getTrackedProfileChanges(currentProfile, nextProfile);
        if (changedFields.length === 0) {
            notify('No profile changes to save.', 'info');
            return;
        }

        setSubmitState(true);

        try {
            const tenantUid = String(session.uid || '').trim();
            const tenantRef = window.db.collection('tenants').doc(tenantUid);
            const notificationRef = window.db.collection('admin_notifications').doc();
            const batch = window.db.batch();

            batch.set(tenantRef, {
                firstName: nextProfile.firstName,
                lastName: nextProfile.lastName,
                phone: nextProfile.phone,
                gender: nextProfile.gender,
                updatedAt: firebase.firestore.FieldValue.serverTimestamp()
            }, { merge: true });

            batch.set(notificationRef, {
                type: 'tenant_profile_updated',
                tenantUid,
                tenantEmail: nextProfile.email,
                tenantName: [nextProfile.firstName, nextProfile.lastName].filter(Boolean).join(' ').trim(),
                changedFields,
                createdAt: firebase.firestore.FieldValue.serverTimestamp(),
                createdBy: tenantUid
            });

            await batch.commit();

            const tenantName = [nextProfile.firstName, nextProfile.lastName].filter(Boolean).join(' ').trim() || nextProfile.email || 'Tenant';
            state?.recordAuditLog?.({
                action: 'tenant_profile_updated',
                icon: '👤',
                summaryText: `${tenantName} updated profile information`,
                details: `Updated tenant profile fields: ${changedFields.join(', ')}.`,
                targetType: 'tenant',
                targetId: tenantUid,
                targetLabel: tenantName,
                actorRole: 'tenant',
                actorUid: tenantUid,
                actorName: tenantName,
                before: currentProfile,
                after: nextProfile,
            }, {
                role: 'tenant',
                uid: tenantUid,
                actorName: tenantName,
            });

            currentProfile = { ...nextProfile };
            state?.upsertTenantProfile?.(session.uid, currentProfile);
            state?.setActiveSession?.({
                ...session,
                firstName: nextProfile.firstName,
                lastName: nextProfile.lastName,
                email: nextProfile.email,
                role: 'tenant'
            });

            updateTopbarCache(currentProfile);
            populateForm(currentProfile);
            syncClearButtonVisibility();
            notify('Profile updated successfully.', 'success');
        } catch (error) {
            console.error('Failed to save tenant profile:', error);
            const msg = typeof window.getFriendlyErrorMessage === 'function'
                ? window.getFriendlyErrorMessage(error, 'Failed to update profile. Please try again.')
                : 'Failed to update profile. Please try again.';
            notify(msg, 'error');
        } finally {
            setSubmitState(false);
        }
    });
});
