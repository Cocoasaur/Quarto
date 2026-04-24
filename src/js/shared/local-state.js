(function () {
    const KEYS = {
        PENDING_APPROVALS: 'quarto_pending_approvals',
        TENANT_APPROVAL_STATE: 'quarto_tenant_approval_state',
        ACTIVE_SESSION: 'quarto_active_session',
        TENANT_PROFILES: 'quarto_tenant_profiles',
        TENANTS: 'quarto_tenants',
        PAYMENTS: 'quarto_payments',
        ADMIN_RECENT_ACTIVITY: 'quarto_admin_audit_feed',
        ADMIN_RECENT_ACTIVITY_MIGRATED: 'quarto_admin_recent_activity_migrated',
        ADMIN_HIDDEN_AUDIT_LOGS: 'quarto_admin_hidden_audit_logs',
        DISMISSED_DASHBOARD_ANNOUNCEMENTS: 'quarto_tenant_dismissed_dashboard_announcements',
        DISMISSED_DASHBOARD_PAYMENTS: 'quarto_tenant_dismissed_dashboard_payments'
    };
    const ADMIN_RECENT_ACTIVITY_LIMIT = 20;
    const ADMIN_RECENT_ACTIVITY_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
    const ADMIN_RECENT_ACTIVITY_EVENT = 'quarto:admin-recent-activity-updated';
    const AUDIT_LOGS_PAGE_SIZE = 20;
    const AUDIT_LOGS_DEFAULT_RANGE_DAYS = 7;
    const AUDIT_LOGS_MAX_RANGE_DAYS = 30;
    let adminRecentActivitySubscriptionCount = 0;
    let adminRecentActivityLiveUnsubscribe = null;
    let adminRecentActivityInitPromise = null;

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

    function toStartOfDay(dateObj) {
        const d = new Date(dateObj);
        d.setHours(0, 0, 0, 0);
        return d;
    }

    function toEndOfDay(dateObj) {
        const d = new Date(dateObj);
        d.setHours(23, 59, 59, 999);
        return d;
    }

    function parseYmdToDate(ymd) {
        const raw = String(ymd || '').trim();
        if (!raw) return null;
        const d = new Date(`${raw}T00:00:00`);
        return Number.isNaN(d.getTime()) ? null : d;
    }

    function clampAuditLogRange({ fromDate, toDate }) {
        const safeFrom = fromDate ? toStartOfDay(fromDate) : null;
        const safeTo = toDate ? toEndOfDay(toDate) : null;

        if (!safeFrom || !safeTo) {
            const now = new Date();
            const defaultTo = toEndOfDay(now);
            const defaultFrom = toStartOfDay(new Date(now.getTime() - (AUDIT_LOGS_DEFAULT_RANGE_DAYS - 1) * 24 * 60 * 60 * 1000));
            return { from: defaultFrom, to: defaultTo, clamped: false };
        }

        if (safeFrom > safeTo) {
            return { from: safeFrom, to: safeFrom, clamped: true };
        }

        const maxMs = Math.max(0, AUDIT_LOGS_MAX_RANGE_DAYS - 1) * 24 * 60 * 60 * 1000;
        if (safeTo.getTime() - safeFrom.getTime() > maxMs) {
            return { from: safeFrom, to: toEndOfDay(new Date(safeFrom.getTime() + maxMs)), clamped: true };
        }

        return { from: safeFrom, to: safeTo, clamped: false };
    }

    function waitForFirebaseReady() {
        if (window.db?.collection) return Promise.resolve(true);
        return new Promise((resolve) => {
            const handler = () => resolve(true);
            window.addEventListener('firebase-ready', handler, { once: true });
        });
    }

    function normalizeEmail(value) {
        return String(value || '').trim().toLowerCase();
    }

    function normalizeTenantStatus(value) {
        const normalized = String(value || '').trim().toLowerCase();
        if (normalized === 'no status' || normalized === 'no_status' || normalized === 'no-status') return 'No Status';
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

    function wait(ms) {
        return new Promise((resolve) => window.setTimeout(resolve, Number(ms) || 0));
    }

    function buildDisplayName(record) {
        const firstName = String(record?.firstName || '').trim();
        const lastName = String(record?.lastName || '').trim();
        const fromParts = [firstName, lastName].filter(Boolean).join(' ').trim();
        return fromParts
            || String(record?.actorName || record?.fullName || record?.name || '').trim()
            || '';
    }

    function getServerTimestampValue() {
        if (typeof firebase !== 'undefined' && firebase?.firestore?.FieldValue?.serverTimestamp) {
            return firebase.firestore.FieldValue.serverTimestamp();
        }
        return new Date();
    }

    function normalizeAuditAction(value) {
        return String(value || '')
            .trim()
            .toLowerCase()
            .replace(/[^\w\s-]/g, '')
            .replace(/[\s-]+/g, '_');
    }

    function formatAuditActionLabel(value) {
        const action = normalizeAuditAction(value);
        if (!action) return 'Activity Logged';
        return action
            .split('_')
            .filter(Boolean)
            .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
            .join(' ');
    }

    function inferAuditTargetType(entry, action) {
        const explicit = String(entry?.targetType || '').trim().toLowerCase();
        if (explicit) return explicit;

        const normalizedAction = normalizeAuditAction(action);
        if (normalizedAction.startsWith('room_')) return 'room';
        if (normalizedAction.startsWith('tenant_')) return 'tenant';
        if (normalizedAction.startsWith('payment_') || normalizedAction.includes('charge')) return 'payment';
        if (normalizedAction.startsWith('support_ticket')) return 'support_ticket';
        if (normalizedAction.startsWith('promissory')) return 'promissory_request';
        if (normalizedAction.startsWith('announcement')) return 'announcement';
        if (normalizedAction.startsWith('settings_')) return 'settings';
        return 'system';
    }

    function readAuditSnapshotValue(source, path) {
        if (!isPlainObject(source)) return '';

        const parts = String(path || '').split('.').filter(Boolean);
        let current = source;

        for (const part of parts) {
            if (!isPlainObject(current) && !Array.isArray(current)) return '';
            current = current?.[part];
            if (current === undefined || current === null) return '';
        }

        if (typeof current === 'string') return current.trim();
        if (typeof current === 'number' || typeof current === 'boolean') return String(current);
        return '';
    }

    function getAuditSnapshotCandidateValue(entry, candidatePaths) {
        const sources = [entry?.after, entry?.before, entry];
        for (const source of sources) {
            for (const path of candidatePaths) {
                const value = readAuditSnapshotValue(source, path);
                if (value) return value;
            }
        }
        return '';
    }

    function formatRoomTargetLabel(entry) {
        const explicit = String(entry?.targetLabel || '').trim();
        if (/^room\s+/i.test(explicit)) return explicit;

        const roomNumber = getAuditSnapshotCandidateValue(entry, [
            'roomNumber',
            'number',
            'room',
        ]) || String(entry?.targetId || '').trim();

        return roomNumber ? `Room ${roomNumber}` : 'Room';
    }

    function resolveAuditTargetLabel(entry, action, targetType) {
        const explicit = String(entry?.targetLabel || '').trim();
        const normalizedAction = normalizeAuditAction(action);
        const normalizedTargetType = String(targetType || '').trim().toLowerCase();

        if (normalizedAction.startsWith('announcement') || normalizedTargetType === 'announcement') {
            return 'Announcement';
        }

        if (normalizedAction.startsWith('support_ticket') || normalizedTargetType === 'support_ticket') {
            return 'Ticket';
        }

        if (normalizedAction.startsWith('promissory') || normalizedTargetType === 'promissory_request') {
            return 'Promissory Note';
        }

        if (normalizedAction === 'tenant_profile_updated') return 'Tenant Profile';
        if (normalizedAction.startsWith('tenant_room_')) return 'Room Assignment';
        if (normalizedAction.startsWith('tenant_application_')) return 'Tenant Application';
        if (normalizedAction === 'tenant_notice_sent') return 'Tenant Notice';
        if (normalizedAction.startsWith('tenant_') || normalizedTargetType === 'tenant') return 'Tenant Record';

        if (normalizedAction.startsWith('payment_')
            || normalizedAction.includes('charge')
            || normalizedTargetType === 'payment') {
            return 'Payment';
        }

        if (normalizedAction.startsWith('room_') || normalizedTargetType === 'room') {
            return formatRoomTargetLabel(entry);
        }

        if (normalizedAction.startsWith('settings_') || normalizedTargetType === 'settings') {
            if (normalizedAction.includes('property')) return 'Property Information';
            if (normalizedAction.includes('payment')) return 'Payment Settings';
            return explicit || 'Settings';
        }

        if (explicit) return explicit;
        if (normalizedTargetType) return formatAuditActionLabel(normalizedTargetType);
        return 'System Record';
    }

    function normalizeDateToIso(value) {
        if (!value) return new Date().toISOString();

        if (value instanceof Date) {
            return Number.isNaN(value.getTime()) ? new Date().toISOString() : value.toISOString();
        }

        if (typeof value === 'object' && typeof value.toDate === 'function') {
            const dateObj = value.toDate();
            return Number.isNaN(dateObj?.getTime?.()) ? new Date().toISOString() : dateObj.toISOString();
        }

        if (typeof value === 'object' && typeof value.seconds === 'number') {
            const dateObj = new Date((value.seconds * 1000) + Math.floor(Number(value.nanoseconds || 0) / 1000000));
            return Number.isNaN(dateObj.getTime()) ? new Date().toISOString() : dateObj.toISOString();
        }

        const parsed = new Date(String(value || '').trim());
        return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
    }

    function normalizeAuditSnapshotValue(value) {
        if (value === null || value === undefined) return null;

        if (value instanceof Date
            || (typeof value === 'object' && typeof value.toDate === 'function')
            || (typeof value === 'object' && typeof value.seconds === 'number')) {
            return normalizeDateToIso(value);
        }

        if (Array.isArray(value)) {
            return value.map((item) => normalizeAuditSnapshotValue(item));
        }

        if (isPlainObject(value)) {
            const next = {};
            Object.keys(value).forEach((key) => {
                next[key] = normalizeAuditSnapshotValue(value[key]);
            });
            return next;
        }

        return value;
    }

    function getAuditActorKey(actor) {
        const actorInfo = resolveAuditActor(actor);
        if (actorInfo.uid) return `uid:${actorInfo.uid}`;
        if (actorInfo.email) return `email:${actorInfo.email}`;
        return '';
    }

    function getHiddenAuditLogMap() {
        return getObjectStorage(KEYS.ADMIN_HIDDEN_AUDIT_LOGS);
    }

    function saveHiddenAuditLogMap(map) {
        setObjectStorage(KEYS.ADMIN_HIDDEN_AUDIT_LOGS, map);
    }

    function resolveAuditActor(actor) {
        const actorData = isPlainObject(actor) ? actor : {};
        const activeSession = getActiveSession();
        const authUser = window.auth?.currentUser || null;
        const uid = String(
            actorData?.actorUid
            || actorData?.uid
            || authUser?.uid
            || activeSession?.uid
            || ''
        ).trim();
        const email = normalizeEmail(
            actorData?.email
            || actorData?.actorEmail
            || authUser?.email
            || activeSession?.email
        );
        const role = String(
            actorData?.actorRole
            || actorData?.role
            || activeSession?.role
            || ''
        ).trim().toLowerCase();
        const actorName = String(
            actorData?.actorName
            || actorData?.name
            || buildDisplayName(actorData)
            || buildDisplayName(activeSession)
            || ''
        ).trim() || email || 'Unknown User';

        return {
            uid,
            email,
            role,
            actorName
        };
    }

    function getHiddenAuditLogSet(actor) {
        const actorKey = getAuditActorKey(actor);
        if (!actorKey) return new Set();
        const map = getHiddenAuditLogMap();
        const list = Array.isArray(map[actorKey]) ? map[actorKey] : [];
        return new Set(list.map((item) => String(item)));
    }

    function saveHiddenAuditLogSet(actor, values) {
        const actorKey = getAuditActorKey(actor);
        if (!actorKey) return;
        const map = getHiddenAuditLogMap();
        map[actorKey] = [...new Set((values || []).map((item) => String(item)))];
        saveHiddenAuditLogMap(map);
    }

    function buildAuditSummary(entry, action, actorInfo, targetLabelOverride = '') {
        const explicit = String(entry?.summaryText || entry?.text || '').trim();
        if (explicit) return explicit;

        const targetLabel = String(targetLabelOverride || entry?.targetLabel || '').trim();
        const details = String(entry?.details || '').trim();
        const actionLabel = formatAuditActionLabel(action);
        const actorLabel = String(actorInfo?.actorName || '').trim();

        if (targetLabel && actorLabel) return `${actionLabel} by ${actorLabel} on ${targetLabel}`;
        if (targetLabel) return `${actionLabel} on ${targetLabel}`;
        if (details) return `${actionLabel}: ${details}`;
        return actionLabel;
    }

    function normalizeAuditLogEntry(entry, actor) {
        const entryData = isPlainObject(entry) ? entry : {};
        const actorInfo = resolveAuditActor({
            ...actor,
            actorUid: entryData.actorUid,
            actorName: entryData.actorName,
            actorRole: entryData.actorRole
        });
        const action = normalizeAuditAction(entryData.action || entryData.type || 'activity_logged');
        const createdAt = normalizeDateToIso(entryData.createdAt);
        const targetType = inferAuditTargetType(entryData, action);
        const details = String(entryData.details || entryData.text || '').trim();
        const targetLabel = resolveAuditTargetLabel(entryData, action, targetType);
        const summaryText = buildAuditSummary(entryData, action, actorInfo, targetLabel);

        return {
            id: String(entryData.id || `audit_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`).trim(),
            createdAt,
            action,
            actorUid: String(entryData.actorUid || actorInfo.uid || '').trim(),
            actorName: String(entryData.actorName || actorInfo.actorName || '').trim() || 'Unknown User',
            actorRole: String(entryData.actorRole || actorInfo.role || 'admin').trim().toLowerCase(),
            targetType,
            targetId: String(entryData.targetId || '').trim(),
            targetLabel,
            details,
            before: normalizeAuditSnapshotValue(entryData.before),
            after: normalizeAuditSnapshotValue(entryData.after),
            summaryText,
            icon: String(entryData.icon || '📝').trim() || '📝'
        };
    }

    function sortAuditLogEntries(entries) {
        return [...entries].sort((left, right) => {
            const leftMillis = Date.parse(String(left?.createdAt || '')) || 0;
            const rightMillis = Date.parse(String(right?.createdAt || '')) || 0;
            return rightMillis - leftMillis;
        });
    }

    function sanitizeAuditLogEntries(entries, limit = null) {
        const seenIds = new Set();
        const normalized = sortAuditLogEntries(
            (Array.isArray(entries) ? entries : [])
                .map((entry) => normalizeAuditLogEntry(entry))
                .filter((entry) => entry.id && entry.summaryText)
                .filter((entry) => {
                    if (seenIds.has(entry.id)) return false;
                    seenIds.add(entry.id);
                    return true;
                })
        );

        return Number.isFinite(limit) && limit > 0 ? normalized.slice(0, limit) : normalized;
    }

    function getAuditFeedCache() {
        const rows = getArrayStorage(KEYS.ADMIN_RECENT_ACTIVITY);
        const normalized = sanitizeAuditLogEntries(rows, ADMIN_RECENT_ACTIVITY_LIMIT);

        if (JSON.stringify(rows) !== JSON.stringify(normalized)) {
            setArrayStorage(KEYS.ADMIN_RECENT_ACTIVITY, normalized);
        }

        return normalized;
    }

    function emitAdminRecentActivityUpdate(items = []) {
        window.dispatchEvent(new CustomEvent(ADMIN_RECENT_ACTIVITY_EVENT, {
            detail: {
                storageKey: KEYS.ADMIN_RECENT_ACTIVITY,
                count: Array.isArray(items) ? items.length : 0
            }
        }));
    }

    function toDashboardActivityRow(entry) {
        const normalized = normalizeAuditLogEntry(entry);
        return {
            id: normalized.id,
            type: normalized.action,
            icon: normalized.icon,
            text: normalized.summaryText,
            summaryText: normalized.summaryText,
            createdAt: normalized.createdAt,
            actorName: normalized.actorName,
            actorRole: normalized.actorRole,
            action: normalized.action,
            details: normalized.details,
            targetType: normalized.targetType,
            targetId: normalized.targetId,
            targetLabel: normalized.targetLabel,
            before: normalized.before,
            after: normalized.after
        };
    }

    function getAdminRecentActivity(actor) {
        const hiddenIds = getHiddenAuditLogSet(actor);
        return getAuditFeedCache()
            .filter((entry) => !hiddenIds.has(String(entry.id)))
            .map(toDashboardActivityRow);
    }

    function saveAdminRecentActivity(actor, entries) {
        const normalized = sanitizeAuditLogEntries(entries, ADMIN_RECENT_ACTIVITY_LIMIT);
        setArrayStorage(KEYS.ADMIN_RECENT_ACTIVITY, normalized);
        emitAdminRecentActivityUpdate(getAdminRecentActivity(actor));
        return getAdminRecentActivity(actor);
    }

    function buildFirestoreAuditPayload(entry) {
        return {
            id: entry.id,
            createdAt: getServerTimestampValue(),
            action: entry.action,
            actorUid: entry.actorUid,
            actorName: entry.actorName,
            actorRole: entry.actorRole,
            targetType: entry.targetType,
            targetId: entry.targetId,
            targetLabel: entry.targetLabel,
            details: entry.details,
            before: entry.before,
            after: entry.after,
            summaryText: entry.summaryText,
            icon: entry.icon
        };
    }

    async function waitForAuditLogFirestoreContext(actor, { requireAdmin = false } = {}) {
        await waitForFirebaseReady();

        const actorInfo = resolveAuditActor(actor);
        if (requireAdmin && actorInfo.role && actorInfo.role !== 'admin') return null;

        const auth = window.auth || null;
        const hasAuth = Boolean(auth);
        const authUser = auth?.currentUser || null;

        if (!window.db?.collection) return null;
        if (!authUser && !(!hasAuth && (actorInfo.uid || actorInfo.email))) return null;

        return {
            actor: actorInfo,
            collectionRef: window.db.collection('audit_logs')
        };
    }

    async function writeAuditLogToFirestore(entry, actor) {
        const normalized = normalizeAuditLogEntry(entry, actor);
        const context = await waitForAuditLogFirestoreContext(actor, {
            requireAdmin: normalized.actorRole === 'admin'
        });

        if (!context?.collectionRef) return normalized;

        await context.collectionRef.doc(normalized.id).set(buildFirestoreAuditPayload(normalized));
        return normalized;
    }

    function upsertRecentAuditFeedRow(entry) {
        const current = getAuditFeedCache();
        const normalizedEntry = normalizeAuditLogEntry(entry);
        const next = [
            normalizedEntry,
            ...current.filter((item) => String(item?.id || '') !== normalizedEntry.id)
        ];
        setArrayStorage(KEYS.ADMIN_RECENT_ACTIVITY, sanitizeAuditLogEntries(next, ADMIN_RECENT_ACTIVITY_LIMIT));
    }

    function recordAuditLog(entry, actor) {
        const normalized = normalizeAuditLogEntry(entry, actor);

        if (normalized.actorRole === 'admin') {
            upsertRecentAuditFeedRow(normalized);
            emitAdminRecentActivityUpdate(getAdminRecentActivity(actor));
        }

        void writeAuditLogToFirestore(normalized, actor).catch((error) => {
            console.warn('Could not write audit log to Firestore:', error);
        });

        return normalized;
    }

    function pushAdminRecentActivity(entry, actor) {
        recordAuditLog({
            ...entry,
            action: entry?.action || entry?.type || 'activity_logged',
            details: entry?.details || entry?.text || '',
            summaryText: entry?.summaryText || entry?.text || entry?.details || ''
        }, actor);
        return getAdminRecentActivity(actor);
    }

    function dismissAdminRecentActivity(activityId, actor) {
        const activityKey = String(activityId || '').trim();
        if (!activityKey) return getAdminRecentActivity(actor);

        const hiddenSet = getHiddenAuditLogSet(actor);
        hiddenSet.add(activityKey);
        saveHiddenAuditLogSet(actor, [...hiddenSet]);
        emitAdminRecentActivityUpdate(getAdminRecentActivity(actor));
        return getAdminRecentActivity(actor);
    }

    function stopAdminRecentActivitySubscription() {
        if (typeof adminRecentActivityLiveUnsubscribe === 'function') {
            adminRecentActivityLiveUnsubscribe();
        }
        adminRecentActivityLiveUnsubscribe = null;
    }

    function ensureAdminRecentActivitySubscription(actor) {
        if (adminRecentActivityLiveUnsubscribe) {
            return Promise.resolve();
        }
        if (adminRecentActivityInitPromise) {
            return adminRecentActivityInitPromise;
        }

        adminRecentActivityInitPromise = (async () => {
            const context = await waitForAuditLogFirestoreContext(actor, { requireAdmin: true });
            if (!context?.collectionRef || adminRecentActivitySubscriptionCount <= 0) return;

            const snap = await context.collectionRef
                .orderBy('createdAt', 'desc')
                .limit(ADMIN_RECENT_ACTIVITY_LIMIT)
                .get();

            const rows = snap.docs.map((doc) => normalizeAuditLogEntry({
                id: doc.id,
                ...(doc.data() || {})
            }));
            saveAdminRecentActivity(actor, rows);
            
            // Return a no-op unsubscribe
            adminRecentActivityLiveUnsubscribe = () => {};
        })().catch((error) => {
            console.warn('Could not initialize audit-log subscription:', error);
        }).finally(() => {
            adminRecentActivityInitPromise = null;
        });

        return adminRecentActivityInitPromise;
    }

    function subscribeAdminRecentActivity(actor) {
        let disposed = false;
        adminRecentActivitySubscriptionCount += 1;
        void ensureAdminRecentActivitySubscription(actor);

        return () => {
            if (disposed) return;
            disposed = true;
            adminRecentActivitySubscriptionCount = Math.max(0, adminRecentActivitySubscriptionCount - 1);
            if (adminRecentActivitySubscriptionCount === 0) {
                stopAdminRecentActivitySubscription();
            }
        };
    }

    async function fetchAuditLogPage(options = {}) {
        const actor = options?.actor || null;
        const limit = Math.min(Math.max(Number(options?.limit) || AUDIT_LOGS_PAGE_SIZE, 1), 100);
        const startAfterDoc = options?.startAfterDoc || null;
        const requestedFrom = parseYmdToDate(options?.dateFrom);
        const requestedTo = parseYmdToDate(options?.dateTo);
        const range = clampAuditLogRange({ fromDate: requestedFrom, toDate: requestedTo });
        const context = await waitForAuditLogFirestoreContext(actor, { requireAdmin: true });

        if (!context?.collectionRef) {
            return { rows: [], lastVisible: null, hasMore: false, dateFrom: null, dateTo: null, clamped: false };
        }

        const timestamp = window.firebase?.firestore?.Timestamp;
        const fromTs = timestamp ? timestamp.fromDate(range.from) : range.from;
        const toTs = timestamp ? timestamp.fromDate(range.to) : range.to;

        let query = context.collectionRef
            .where('createdAt', '>=', fromTs)
            .where('createdAt', '<=', toTs)
            .orderBy('createdAt', 'desc')
            .limit(limit + 1);

        if (startAfterDoc) {
            query = query.startAfter(startAfterDoc);
        }

        const snapshot = await query.get();
        const hasMore = snapshot.docs.length > limit;
        const visibleDocs = hasMore ? snapshot.docs.slice(0, limit) : snapshot.docs;

        return {
            rows: visibleDocs.map((doc) => normalizeAuditLogEntry({
                id: doc.id,
                ...(doc.data() || {})
            })),
            lastVisible: visibleDocs[visibleDocs.length - 1] || null,
            hasMore,
            dateFrom: range.from.toISOString().split('T')[0],
            dateTo: range.to.toISOString().split('T')[0],
            clamped: range.clamped
        };
    }

    function pad2(value) {
        return String(value).padStart(2, '0');
    }

    function getAuditLogMonthRange(year, month) {
        const now = new Date();
        const fallbackYear = now.getFullYear();
        const fallbackMonth = now.getMonth() + 1;
        const parsedYear = Number(year);
        const parsedMonth = Number(month);
        const safeYear = Number.isFinite(parsedYear) && parsedYear >= 2000 && parsedYear <= 9999
            ? Math.trunc(parsedYear)
            : fallbackYear;
        const safeMonth = Number.isFinite(parsedMonth) && parsedMonth >= 1 && parsedMonth <= 12
            ? Math.trunc(parsedMonth)
            : fallbackMonth;
        const anchor = new Date(safeYear, safeMonth - 1, 1, 12, 0, 0, 0);
        const from = toStartOfDay(new Date(safeYear, safeMonth - 1, 1));
        const to = toEndOfDay(new Date(safeYear, safeMonth, 0));

        return {
            year: safeYear,
            month: safeMonth,
            from,
            to,
            periodKey: `${safeYear}-${pad2(safeMonth)}`,
            periodLabel: new Intl.DateTimeFormat('en-US', {
                month: 'long',
                year: 'numeric'
            }).format(anchor)
        };
    }

    async function fetchAuditLogMonthRows(options = {}) {
        const actor = options?.actor || null;
        const pageSize = Math.min(Math.max(Number(options?.pageSize) || 100, 1), 100);
        const monthRange = getAuditLogMonthRange(options?.year, options?.month);
        const context = await waitForAuditLogFirestoreContext(actor, { requireAdmin: true });

        if (!context?.collectionRef) {
            return {
                rows: [],
                dateFrom: monthRange.from.toISOString().split('T')[0],
                dateTo: monthRange.to.toISOString().split('T')[0],
                periodKey: monthRange.periodKey,
                periodLabel: monthRange.periodLabel
            };
        }

        const timestamp = window.firebase?.firestore?.Timestamp;
        const fromTs = timestamp ? timestamp.fromDate(monthRange.from) : monthRange.from;
        const toTs = timestamp ? timestamp.fromDate(monthRange.to) : monthRange.to;
        const rows = [];
        const seenIds = new Set();
        let lastVisible = null;
        let hasMore = true;

        while (hasMore) {
            let query = context.collectionRef
                .where('createdAt', '>=', fromTs)
                .where('createdAt', '<=', toTs)
                .orderBy('createdAt', 'desc')
                .limit(pageSize + 1);

            if (lastVisible) {
                query = query.startAfter(lastVisible);
            }

            const snapshot = await query.get();
            const docs = Array.isArray(snapshot?.docs) ? snapshot.docs : [];
            const pageHasMore = docs.length > pageSize;
            const visibleDocs = pageHasMore ? docs.slice(0, pageSize) : docs;

            visibleDocs.forEach((doc) => {
                const normalized = normalizeAuditLogEntry({
                    id: doc.id,
                    ...(doc.data() || {})
                });

                if (!normalized.id || seenIds.has(normalized.id)) return;
                seenIds.add(normalized.id);
                rows.push(normalized);
            });

            lastVisible = visibleDocs.length ? visibleDocs[visibleDocs.length - 1] : null;
            hasMore = pageHasMore && Boolean(lastVisible);
        }

        return {
            rows,
            dateFrom: monthRange.from.toISOString().split('T')[0],
            dateTo: monthRange.to.toISOString().split('T')[0],
            periodKey: monthRange.periodKey,
            periodLabel: monthRange.periodLabel
        };
    }

    function getTenantDisplayNameFromRegistration(record) {
        if (!record) return '';

        const firstName = String(record.firstName || '').trim();
        const lastName = String(record.lastName || '').trim();
        const fromParts = `${firstName} ${lastName}`.trim();
        if (fromParts) return fromParts;

        return String(record.fullName || '').trim();
    }

    function getTenantDisplayName(record, fallback = '') {
        if (!record) return String(fallback || '').trim();

        const firstName = String(record.firstName || '').trim();
        const lastName = String(record.lastName || '').trim();
        const fromParts = [firstName, lastName].filter(Boolean).join(' ').trim();
        if (fromParts) return fromParts;

        const fullName = String(record.fullName || record.tenantName || record.name || record.actorName || '').trim();
        if (fullName) return fullName;

        const email = String(record.email || record.tenantEmail || '').trim();
        if (email) return email;

        return String(fallback || '').trim();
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
        ADMIN_RECENT_ACTIVITY_EVENT,
        ADMIN_RECENT_ACTIVITY_LIMIT,
        ADMIN_RECENT_ACTIVITY_RETENTION_MS,
        AUDIT_LOGS_PAGE_SIZE,
        getAdminRecentActivity,
        saveAdminRecentActivity,
        pushAdminRecentActivity,
        dismissAdminRecentActivity,
        subscribeAdminRecentActivity,
        recordAuditLog,
        fetchAuditLogPage,
        fetchAuditLogMonthRows,
        formatAuditActionLabel,
        getTenantDisplayNameFromRegistration,
        getTenantDisplayName
    };
})();
