(function () {
    const KEYS = {
        PENDING_APPROVALS: 'quarto_pending_approvals',
        TENANT_APPROVAL_STATE: 'quarto_tenant_approval_state',
        ACTIVE_SESSION: 'quarto_active_session',
        TENANT_PROFILES: 'quarto_tenant_profiles',
        TENANTS: 'quarto_tenants',
        PAYMENTS: 'quarto_payments',
        DISMISSED_DASHBOARD_ANNOUNCEMENTS: 'quarto_tenant_dismissed_dashboard_announcements',
        DISMISSED_DASHBOARD_PAYMENTS: 'quarto_tenant_dismissed_dashboard_payments'
    };

    function parseJSON(raw, fallback) {
        if (!raw) return fallback;
        try {
            const parsed = JSON.parse(raw);
            return parsed ?? fallback;
        } catch {
            return fallback;
        }
    }

    function isPlainObject(value) {
        return value && typeof value === 'object' && !Array.isArray(value);
    }

    function normalizeEmail(value) {
        return String(value || '').trim().toLowerCase();
    }

    function normalizeTenantStatus(value) {
        const normalized = String(value || '').trim().toLowerCase();
        if (normalized === 'paid' || normalized === 'active') return 'Paid';
        if (normalized === 'partially paid' || normalized === 'partially_paid' || normalized === 'partially-paid') return 'Partially Paid';
        if (normalized === 'unpaid') return 'Unpaid';
        if (normalized === 'pending' || normalized === 'inactive' || normalized === 'no active lease') return 'Pending';
        if (normalized === 'overdue') return 'Overdue';
        return 'Pending';
    }

    function getObjectStorage(key) {
        const parsed = parseJSON(localStorage.getItem(key), {});
        return isPlainObject(parsed) ? parsed : {};
    }

    function setObjectStorage(key, value) {
        localStorage.setItem(key, JSON.stringify(isPlainObject(value) ? value : {}));
    }

    function getArrayStorage(key) {
        const parsed = parseJSON(localStorage.getItem(key), []);
        return Array.isArray(parsed) ? parsed : [];
    }

    function setArrayStorage(key, value) {
        localStorage.setItem(key, JSON.stringify(Array.isArray(value) ? value : []));
    }

    function getTenants() {
        return getArrayStorage(KEYS.TENANTS);
    }

    function saveTenants(tenants) {
        setArrayStorage(KEYS.TENANTS, tenants);
    }

    function getPayments() {
        return getArrayStorage(KEYS.PAYMENTS);
    }

    function savePayments(payments) {
        setArrayStorage(KEYS.PAYMENTS, payments);
    }

    function getPendingApprovals() {
        return getArrayStorage(KEYS.PENDING_APPROVALS);
    }

    function savePendingApprovals(items) {
        setArrayStorage(KEYS.PENDING_APPROVALS, items);
    }

    function upsertPendingApproval(entry) {
        const list = getPendingApprovals();
        const uid = String(entry?.uid || '').trim();
        const email = normalizeEmail(entry?.email);
        const index = list.findIndex(item => {
            const itemUid = String(item?.uid || '').trim();
            const itemEmail = normalizeEmail(item?.email);
            return (uid && itemUid === uid) || (email && itemEmail === email);
        });

        if (index >= 0) {
            list[index] = { ...list[index], ...entry };
        } else {
            list.push(entry);
        }

        savePendingApprovals(list);
        return list;
    }

    function removePendingApproval(matcher) {
        const uid = String(matcher?.uid || '').trim();
        const email = normalizeEmail(matcher?.email);

        const next = getPendingApprovals().filter(item => {
            const itemUid = String(item?.uid || '').trim();
            const itemEmail = normalizeEmail(item?.email);
            const isMatch = (uid && itemUid === uid) || (email && itemEmail === email);
            return !isMatch;
        });

        savePendingApprovals(next);
        return next;
    }

    function getApprovalStateMap() {
        return getObjectStorage(KEYS.TENANT_APPROVAL_STATE);
    }

    function saveApprovalStateMap(map) {
        setObjectStorage(KEYS.TENANT_APPROVAL_STATE, map);
    }

    function setApprovalState(uid, status, email) {
        const map = getApprovalStateMap();
        const safeStatus = String(status || '').trim().toLowerCase();
        const now = new Date().toISOString();
        const normalizedUid = String(uid || '').trim();
        const normalizedEmail = normalizeEmail(email);

        const payload = {
            status: safeStatus,
            updatedAt: now
        };

        if (normalizedUid) map[normalizedUid] = payload;
        if (normalizedEmail) map[`email:${normalizedEmail}`] = payload;

        saveApprovalStateMap(map);
        return payload;
    }

    function getApprovalState(uid, email) {
        const map = getApprovalStateMap();
        const normalizedUid = String(uid || '').trim();
        const normalizedEmail = normalizeEmail(email);

        if (normalizedUid && map[normalizedUid]?.status) {
            return String(map[normalizedUid].status).toLowerCase();
        }

        if (normalizedEmail && map[`email:${normalizedEmail}`]?.status) {
            return String(map[`email:${normalizedEmail}`].status).toLowerCase();
        }

        const pending = getPendingApprovals().some(item => {
            const itemUid = String(item?.uid || '').trim();
            const itemEmail = normalizeEmail(item?.email);
            return (normalizedUid && itemUid === normalizedUid) || (normalizedEmail && itemEmail === normalizedEmail);
        });

        if (pending) return 'pending';

        const existsInManagedTenants = getTenants().some(item => {
            const itemUid = String(item?.uid || '').trim();
            const itemEmail = normalizeEmail(item?.email);
            return (normalizedUid && itemUid === normalizedUid) || (normalizedEmail && itemEmail === normalizedEmail);
        });

        if (existsInManagedTenants) return 'approved';

        return '';
    }

    function getActiveSession() {
        const session = parseJSON(localStorage.getItem(KEYS.ACTIVE_SESSION), null);
        return isPlainObject(session) ? session : null;
    }

    function setActiveSession(session) {
        const payload = {
            uid: String(session?.uid || '').trim(),
            email: normalizeEmail(session?.email),
            role: String(session?.role || '').trim().toLowerCase(),
            firstName: String(session?.firstName || '').trim(),
            lastName: String(session?.lastName || '').trim(),
            loginAt: session?.loginAt || new Date().toISOString()
        };

        localStorage.setItem(KEYS.ACTIVE_SESSION, JSON.stringify(payload));
        return payload;
    }

    function clearActiveSession() {
        localStorage.removeItem(KEYS.ACTIVE_SESSION);
    }

    function getTenantProfiles() {
        return getObjectStorage(KEYS.TENANT_PROFILES);
    }

    function saveTenantProfiles(map) {
        setObjectStorage(KEYS.TENANT_PROFILES, map);
    }

    function getTenantProfile(uid) {
        const key = String(uid || '').trim();
        if (!key) return null;
        const profiles = getTenantProfiles();
        return profiles[key] || null;
    }

    function upsertTenantProfile(uid, profile) {
        const key = String(uid || '').trim();
        if (!key) return null;

        const profiles = getTenantProfiles();
        const now = new Date().toISOString();
        const merged = {
            ...(profiles[key] || {}),
            ...profile,
            uid: key,
            updatedAt: now
        };

        if (!profiles[key]) {
            merged.createdAt = now;
        }

        profiles[key] = merged;
        saveTenantProfiles(profiles);
        return merged;
    }

    function removeTenantProfile(uid) {
        const key = String(uid || '').trim();
        if (!key) return;
        const profiles = getTenantProfiles();
        delete profiles[key];
        saveTenantProfiles(profiles);
    }

    function getTenantDismissMap(storageKey) {
        return getObjectStorage(storageKey);
    }

    function getTenantDismissedSet(storageKey, tenantKey) {
        const key = String(tenantKey || '').trim();
        if (!key) return new Set();
        const map = getTenantDismissMap(storageKey);
        const list = Array.isArray(map[key]) ? map[key] : [];
        return new Set(list.map(item => String(item)));
    }

    function saveTenantDismissedSet(storageKey, tenantKey, values) {
        const key = String(tenantKey || '').trim();
        if (!key) return;
        const map = getTenantDismissMap(storageKey);
        map[key] = [...new Set((values || []).map(item => String(item)))];
        setObjectStorage(storageKey, map);
    }

    function getTenantDisplayNameFromRegistration(record) {
        if (!record) return '';

        const firstName = String(record.firstName || '').trim();
        const lastName = String(record.lastName || '').trim();
        const fromParts = `${firstName} ${lastName}`.trim();
        if (fromParts) return fromParts;

        return String(record.fullName || '').trim();
    }

    window.QuartoState = {
        KEYS,
        parseJSON,
        normalizeEmail,
        normalizeTenantStatus,
        getTenants,
        saveTenants,
        getPayments,
        savePayments,
        getPendingApprovals,
        savePendingApprovals,
        upsertPendingApproval,
        removePendingApproval,
        getApprovalStateMap,
        saveApprovalStateMap,
        setApprovalState,
        getApprovalState,
        getActiveSession,
        setActiveSession,
        clearActiveSession,
        getTenantProfiles,
        saveTenantProfiles,
        getTenantProfile,
        upsertTenantProfile,
        removeTenantProfile,
        getTenantDismissedSet,
        saveTenantDismissedSet,
        getTenantDisplayNameFromRegistration
    };
})();
