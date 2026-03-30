(function () {
    if (window.QuartoAnnouncements) return;

    const STORAGE_KEY = 'quarto_announcements';
    const UPDATE_EVENT = 'quarto:announcements-updated';
    const TENANT_CONTEXT_EVENT = 'quarto:announcement-tenant-context-updated';
    const TENANT_CONTEXT_CACHE_PREFIX = 'quarto_tenant_announcement_context_';
    const PUBLIC_VISIBILITY = 'public';
    const PRIVATE_VISIBILITY = 'private';

    let tenantContextPromise = null;
    let tenantContextPromiseKey = '';

    function parseJSON(rawValue, fallback) {
        if (!rawValue) return fallback;

        try {
            const parsed = JSON.parse(rawValue);
            return parsed ?? fallback;
        } catch (error) {
            console.warn('Failed to parse announcements helper JSON:', error);
            return fallback;
        }
    }

    function normalizeEmail(value) {
        return String(value || '').trim().toLowerCase();
    }

    function normalizeText(value) {
        return String(value || '').trim();
    }

    function normalizeRecipientLookupValue(value) {
        let normalized = normalizeText(value).toLowerCase();
        if (normalized.startsWith('@')) {
            normalized = normalized.slice(1);
        }
        return normalized.trim();
    }

    function isPublicRecipientValue(value) {
        const normalized = normalizeRecipientLookupValue(value);
        return !normalized || normalized === 'all';
    }

    function toMillis(value) {
        if (!value) return 0;

        if (typeof value === 'object' && typeof value.toDate === 'function') {
            const dateObj = value.toDate();
            return Number.isNaN(dateObj.getTime()) ? 0 : dateObj.getTime();
        }

        if (typeof value === 'number') {
            return Number.isFinite(value) ? value : 0;
        }

        const dateObj = new Date(value);
        return Number.isNaN(dateObj.getTime()) ? 0 : dateObj.getTime();
    }

    function getAnnouncementId(raw, fallbackId = '') {
        const candidate = raw?.id ?? fallbackId;
        if (candidate === null || candidate === undefined || candidate === '') {
            return String(Date.now());
        }
        return candidate;
    }

    function getPostedAtMillis(announcement) {
        return toMillis(
            announcement?.timestamp
            || announcement?.createdAt
            || announcement?.postedAt
            || announcement?.id
        );
    }

    function normalizeVisibility(value, announcement = null) {
        const normalized = normalizeText(value).toLowerCase();
        if (normalized === PUBLIC_VISIBILITY || normalized === PRIVATE_VISIBILITY) {
            return normalized;
        }

        const recipientTenantUid = normalizeText(announcement?.recipientTenantUid);
        const recipientTenantEmail = normalizeEmail(announcement?.recipientTenantEmail);
        if (recipientTenantUid || recipientTenantEmail) {
            return PRIVATE_VISIBILITY;
        }

        return isPublicRecipientValue(announcement?.recipient)
            ? PUBLIC_VISIBILITY
            : PRIVATE_VISIBILITY;
    }

    function mergeTenantRecords(baseTenant = null, nextTenant = null) {
        return {
            ...(baseTenant || {}),
            ...(nextTenant || {}),
        };
    }

    function getKnownTenants(extraTenants = []) {
        const stateTenants = window.QuartoState?.getTenants?.()
            || parseJSON(localStorage.getItem('quarto_tenants'), []);
        const merged = new Map();

        [...(Array.isArray(stateTenants) ? stateTenants : []), ...(Array.isArray(extraTenants) ? extraTenants : [])]
            .forEach((tenant) => {
                const uid = normalizeText(tenant?.uid);
                const email = normalizeEmail(tenant?.email || tenant?.tenantEmail);
                const fullName = normalizeText(
                    tenant?.fullName
                    || [tenant?.firstName, tenant?.lastName].filter(Boolean).join(' ')
                );
                const firstAvailableKey = uid || email || fullName.toLowerCase();
                if (!firstAvailableKey) return;

                const current = merged.get(firstAvailableKey) || null;
                merged.set(firstAvailableKey, mergeTenantRecords(current, tenant));
            });

        return Array.from(merged.values());
    }

    function getTenantIdentityRecord(tenant) {
        const uid = normalizeText(tenant?.uid);
        const email = normalizeEmail(tenant?.email || tenant?.tenantEmail);
        const firstName = normalizeText(tenant?.firstName);
        const lastName = normalizeText(tenant?.lastName);
        const fullName = normalizeText(
            tenant?.fullName
            || [firstName, lastName].filter(Boolean).join(' ')
        );
        const normalizedFullName = fullName.toLowerCase();

        return {
            tenant,
            uid,
            email,
            fullName: normalizedFullName,
            underscoredFullName: normalizedFullName.replace(/\s+/g, '_'),
        };
    }

    function resolveTenantRecipient(recipient, options = {}) {
        const recipientLabel = normalizeText(recipient);
        if (isPublicRecipientValue(recipientLabel)) {
            return {
                ok: true,
                visibility: PUBLIC_VISIBILITY,
                recipient: '@all',
                recipientTenantUid: '',
                recipientTenantEmail: '',
                matchedTenant: null,
                matchedBy: 'all',
            };
        }

        const lookupValue = normalizeRecipientLookupValue(recipientLabel);
        const tenants = getKnownTenants(options.tenants).map((tenant) => getTenantIdentityRecord(tenant));
        const matchOrder = ['uid', 'email', 'fullName', 'underscoredFullName'];

        for (const matchKey of matchOrder) {
            const matches = tenants.filter((tenant) => tenant[matchKey] && tenant[matchKey] === lookupValue);
            if (matches.length === 1) {
                const [match] = matches;
                return {
                    ok: true,
                    visibility: PRIVATE_VISIBILITY,
                    recipient: recipientLabel,
                    recipientTenantUid: match.uid,
                    recipientTenantEmail: match.email,
                    matchedTenant: match.tenant,
                    matchedBy: matchKey,
                };
            }

            if (matches.length > 1) {
                return {
                    ok: false,
                    error: 'ambiguous',
                    recipient: recipientLabel,
                    matches: matches.map((item) => item.tenant),
                    matchedBy: matchKey,
                };
            }
        }

        return {
            ok: false,
            error: 'not-found',
            recipient: recipientLabel,
            matches: [],
        };
    }

    function normalizeAnnouncement(raw, fallbackId = '') {
        const id = getAnnouncementId(raw, fallbackId);
        const noticeType = normalizeText(raw?.noticeType || raw?.category || 'General') || 'General';
        const category = normalizeText(raw?.category || raw?.noticeType || 'General') || 'General';
        const timestamp = raw?.timestamp || raw?.createdAt || null;
        const createdAt = raw?.createdAt || raw?.timestamp || null;
        const recipient = normalizeText(raw?.recipient);
        const visibility = normalizeVisibility(raw?.visibility, raw);
        const recipientTenantUid = visibility === PRIVATE_VISIBILITY
            ? normalizeText(raw?.recipientTenantUid)
            : '';
        const recipientTenantEmail = visibility === PRIVATE_VISIBILITY
            ? normalizeEmail(raw?.recipientTenantEmail)
            : '';

        return {
            ...(raw || {}),
            id,
            visibility,
            recipient: visibility === PUBLIC_VISIBILITY ? (recipient || '@all') : recipient,
            recipientTenantUid,
            recipientTenantEmail,
            needsRecipientReview: Boolean(raw?.needsRecipientReview),
            recipientReviewStatus: normalizeText(raw?.recipientReviewStatus),
            subject: normalizeText(raw?.subject),
            message: String(raw?.message || ''),
            noticeType,
            category,
            priority: normalizeText(raw?.priority || 'Low') || 'Low',
            scheduleDate: raw?.scheduleDate || '',
            timestamp,
            createdAt,
            postedByName: normalizeText(raw?.postedByName || 'Admin') || 'Admin',
            postedAtMillis: getPostedAtMillis({
                ...(raw || {}),
                id,
                timestamp,
                createdAt,
            }),
        };
    }

    function sortAnnouncementsNewestFirst(rows) {
        return [...(Array.isArray(rows) ? rows : [])].sort((a, b) => {
            const sortDiff = getPostedAtMillis(b) - getPostedAtMillis(a);
            if (sortDiff !== 0) return sortDiff;
            return String(b?.id || '').localeCompare(String(a?.id || ''));
        });
    }

    function normalizeAnnouncements(rows) {
        return sortAnnouncementsNewestFirst(
            (Array.isArray(rows) ? rows : []).map((row, index) => normalizeAnnouncement(row, `announcement-${index}`))
        );
    }

    function mergeAnnouncementRowsById(...groups) {
        const merged = new Map();

        groups
            .flatMap((group) => Array.isArray(group) ? group : [])
            .forEach((row, index) => {
                const normalized = normalizeAnnouncement(row, `announcement-merge-${index}`);
                const current = merged.get(String(normalized.id)) || null;
                merged.set(String(normalized.id), current ? { ...current, ...normalized } : normalized);
            });

        return sortAnnouncementsNewestFirst(Array.from(merged.values()));
    }

    function dispatchUpdate(eventName, detail = {}) {
        window.dispatchEvent(new CustomEvent(eventName, { detail }));
    }

    function getCachedAnnouncements() {
        return normalizeAnnouncements(parseJSON(localStorage.getItem(STORAGE_KEY), []));
    }

    function setCachedAnnouncements(rows, detail = {}) {
        const normalized = normalizeAnnouncements(rows);

        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
        } catch (error) {
            console.warn('Could not cache announcements locally:', error);
        }

        dispatchUpdate(UPDATE_EVENT, {
            count: normalized.length,
            storageKey: STORAGE_KEY,
            ...detail,
        });

        return normalized;
    }

    function removeCachedAnnouncement(announcementId, detail = {}) {
        const nextRows = getCachedAnnouncements().filter((item) => String(item.id) !== String(announcementId));
        return setCachedAnnouncements(nextRows, detail);
    }

    function getActiveSession() {
        return window.QuartoState?.getActiveSession?.() || null;
    }

    function getTenantContextCacheKey({ uid = '', email = '' } = {}) {
        const normalizedUid = normalizeText(uid);
        const normalizedEmail = normalizeEmail(email);

        if (normalizedUid) return `${TENANT_CONTEXT_CACHE_PREFIX}${normalizedUid}`;
        if (normalizedEmail) return `${TENANT_CONTEXT_CACHE_PREFIX}email:${normalizedEmail}`;
        return '';
    }

    function readCachedTenantContext({ user = null, session = null } = {}) {
        const activeUser = user || window.auth?.currentUser || null;
        const activeSession = session || getActiveSession();
        const cacheKey = getTenantContextCacheKey({
            uid: activeUser?.uid || activeSession?.uid,
            email: activeUser?.email || activeSession?.email,
        });
        if (!cacheKey) return null;

        const cached = parseJSON(localStorage.getItem(cacheKey), null);
        return cached && typeof cached === 'object' ? cached : null;
    }

    function buildTenantContext({
        tenantRecord = null,
        managedRecord = null,
        baseRecord = null,
        stateRecord = null,
        user = null,
        session = null,
    } = {}) {
        const merged = {
            ...(stateRecord || {}),
            ...(baseRecord || {}),
            ...(managedRecord || {}),
            ...(tenantRecord || {}),
        };

        const uid = normalizeText(merged.uid || user?.uid || session?.uid);
        const email = normalizeEmail(merged.email || user?.email || session?.email);
        const firstName = normalizeText(merged.firstName || session?.firstName);
        const lastName = normalizeText(merged.lastName || session?.lastName);
        const registrationDate = merged.registrationDate || merged.createdAt || null;

        return {
            uid,
            email,
            firstName,
            lastName,
            fullName: normalizeText([firstName, lastName].filter(Boolean).join(' ')),
            registrationDate,
            registrationMillis: toMillis(registrationDate),
        };
    }

    function setCachedTenantContext(context, detail = {}) {
        if (!context || !context.registrationMillis) return null;

        const cacheKey = getTenantContextCacheKey(context);
        if (!cacheKey) return null;

        try {
            localStorage.setItem(cacheKey, JSON.stringify(context));
        } catch (error) {
            console.warn('Could not cache tenant announcement context:', error);
        }

        dispatchUpdate(TENANT_CONTEXT_EVENT, {
            cacheKey,
            context,
            ...detail,
        });

        return context;
    }

    function getStateTenantRecord({ user = null, session = null } = {}) {
        const uid = normalizeText(user?.uid || session?.uid);
        const email = normalizeEmail(user?.email || session?.email);

        const tenants = window.QuartoState?.getTenants?.()
            || parseJSON(localStorage.getItem('quarto_tenants'), []);

        return (Array.isArray(tenants) ? tenants : []).find((tenant) => {
            const tenantUid = normalizeText(tenant?.uid);
            const tenantEmail = normalizeEmail(tenant?.email);
            return (uid && tenantUid === uid) || (email && tenantEmail === email);
        }) || null;
    }

    function isPermissionDeniedError(error) {
        const code = normalizeText(error?.code).toLowerCase();
        const message = normalizeText(error?.message).toLowerCase();

        return code.includes('permission-denied')
            || message.includes('permission denied')
            || message.includes('insufficient permissions');
    }

    function isTenantContextRequest({ session = null } = {}) {
        const role = normalizeText(session?.role).toLowerCase();
        if (role === 'tenant') return true;

        const pathname = String(window.location.pathname || '').toLowerCase();
        return pathname.includes('/tenant/');
    }

    function waitForAuthenticatedUser({ uid = '', email = '', timeoutMs = 2000 } = {}) {
        if (!window.auth?.onAuthStateChanged) {
            return Promise.resolve(window.auth?.currentUser || null);
        }

        const normalizedUid = normalizeText(uid);
        const normalizedEmail = normalizeEmail(email);
        const currentUser = window.auth.currentUser || null;
        const currentMatches = currentUser
            && (!normalizedUid || normalizeText(currentUser.uid) === normalizedUid)
            && (!normalizedEmail || normalizeEmail(currentUser.email) === normalizedEmail);

        if (currentMatches || (!normalizedUid && !normalizedEmail)) {
            return Promise.resolve(currentUser);
        }

        return new Promise((resolve) => {
            let unsubscribe = null;
            let settled = false;

            const finish = (nextUser) => {
                if (settled) return;
                settled = true;
                if (typeof unsubscribe === 'function') unsubscribe();
                resolve(nextUser || null);
            };

            const timerId = window.setTimeout(() => {
                finish(window.auth?.currentUser || null);
            }, timeoutMs);

            unsubscribe = window.auth.onAuthStateChanged((nextUser) => {
                const matchesUser = nextUser
                    && (!normalizedUid || normalizeText(nextUser.uid) === normalizedUid)
                    && (!normalizedEmail || normalizeEmail(nextUser.email) === normalizedEmail);

                if (!normalizedUid && !normalizedEmail) {
                    window.clearTimeout(timerId);
                    finish(nextUser || null);
                    return;
                }

                if (matchesUser) {
                    window.clearTimeout(timerId);
                    finish(nextUser);
                }
            });
        });
    }

    async function fetchReadableTenantRecord(uid) {
        if (!uid || !window.db?.collection) return null;

        try {
            const tenantSnap = await window.db.collection('tenants').doc(uid).get();
            return tenantSnap.exists ? { uid, ...(tenantSnap.data() || {}) } : null;
        } catch (error) {
            if (!isPermissionDeniedError(error)) {
                console.warn('Failed to load tenant announcement context from tenants:', error);
            }
            return null;
        }
    }

    async function fetchManagedTenantRecord(uid) {
        if (!uid || !window.db?.collection) return null;

        try {
            const directSnap = await window.db.collection('managed_tenants').doc(uid).get();
            if (directSnap.exists) {
                return { uid, ...(directSnap.data() || {}) };
            }
        } catch (error) {
            if (!isPermissionDeniedError(error)) {
                console.warn('Failed to load tenant announcement context from managed_tenants doc:', error);
            }
        }

        try {
            const byUidSnap = await window.db
                .collection('managed_tenants')
                .where('uid', '==', uid)
                .limit(1)
                .get();

            if (!byUidSnap.empty) {
                return { uid, ...(byUidSnap.docs[0].data() || {}) };
            }
        } catch (error) {
            if (!isPermissionDeniedError(error)) {
                console.warn('Failed to query tenant announcement context from managed_tenants:', error);
            }
        }

        return null;
    }

    async function fetchTenantContext({ user = null, session = null, tenantRecord = null } = {}) {
        const activeSession = session || getActiveSession();
        let activeUser = user || window.auth?.currentUser || null;
        const uid = normalizeText(activeUser?.uid || activeSession?.uid || tenantRecord?.uid);
        const email = normalizeEmail(activeUser?.email || activeSession?.email || tenantRecord?.email);

        if (!activeUser && uid && window.auth?.onAuthStateChanged) {
            activeUser = await waitForAuthenticatedUser({ uid, email });
        }

        const stateRecord = getStateTenantRecord({ user: activeUser, session: activeSession });
        let managedRecord = null;
        let baseRecord = null;

        if (uid && window.db?.collection) {
            baseRecord = await fetchReadableTenantRecord(uid);

            if (!isTenantContextRequest({ session: activeSession })) {
                managedRecord = await fetchManagedTenantRecord(uid);
            }
        }

        const context = buildTenantContext({
            tenantRecord,
            managedRecord,
            baseRecord,
            stateRecord,
            user: activeUser,
            session: activeSession,
        });

        if (context.registrationMillis) {
            setCachedTenantContext(context, {
                source: baseRecord || managedRecord ? 'firestore' : 'local-fallback',
            });
            return context;
        }

        const cached = readCachedTenantContext({ user: activeUser, session: activeSession });
        if (cached?.registrationMillis) return cached;

        return context;
    }

    function ensureTenantContextLoaded(options = {}) {
        const activeUser = options.user || window.auth?.currentUser || null;
        const activeSession = options.session || getActiveSession();
        const cacheKey = getTenantContextCacheKey({
            uid: activeUser?.uid || activeSession?.uid || options.tenantRecord?.uid,
            email: activeUser?.email || activeSession?.email || options.tenantRecord?.email,
        });

        const cached = readCachedTenantContext({
            user: activeUser,
            session: activeSession,
        });

        if (cached?.registrationMillis) {
            return Promise.resolve(cached);
        }

        if (tenantContextPromise && tenantContextPromiseKey === cacheKey) {
            return tenantContextPromise;
        }

        tenantContextPromiseKey = cacheKey;
        tenantContextPromise = fetchTenantContext(options)
            .finally(() => {
                tenantContextPromise = null;
                tenantContextPromiseKey = '';
            });

        return tenantContextPromise;
    }

    function hasUsableTenantContext(context) {
        return Boolean(context && Number(context.registrationMillis) > 0);
    }

    function buildAudienceTokens({ user = null, session = null, tenantContext = null } = {}) {
        const activeUser = user || window.auth?.currentUser || null;
        const activeSession = session || getActiveSession();
        const context = tenantContext || null;
        const tokenSet = new Set();

        const pushToken = (value) => {
            const raw = String(value || '').trim().toLowerCase();
            if (!raw) return;
            tokenSet.add(raw);
        };

        pushToken(activeUser?.uid);
        pushToken(activeSession?.uid);
        pushToken(context?.uid);
        pushToken(normalizeEmail(activeUser?.email));
        pushToken(normalizeEmail(activeSession?.email));
        pushToken(normalizeEmail(context?.email));

        const displayNames = [
            activeUser?.displayName,
            context?.fullName,
            [activeSession?.firstName, activeSession?.lastName].filter(Boolean).join(' '),
            [context?.firstName, context?.lastName].filter(Boolean).join(' '),
        ];

        displayNames.forEach((name) => {
            const normalized = normalizeText(name).toLowerCase();
            if (!normalized) return;
            pushToken(normalized);
            pushToken(normalized.replace(/\s+/g, '_'));
        });

        return Array.from(tokenSet);
    }

    function isAnnouncementPublic(announcement) {
        return normalizeVisibility(announcement?.visibility, announcement) === PUBLIC_VISIBILITY;
    }

    function isAnnouncementForTenant(announcement, audienceTokens = [], options = {}) {
        const visibility = normalizeVisibility(announcement?.visibility, announcement);
        if (visibility === PUBLIC_VISIBILITY) return true;

        const activeUser = options.user || window.auth?.currentUser || null;
        const activeSession = options.session || getActiveSession();
        const context = options.tenantContext || null;
        const audience = Array.isArray(audienceTokens) ? audienceTokens : [];

        const tenantUid = normalizeText(context?.uid || activeUser?.uid || activeSession?.uid);
        const tenantEmail = normalizeEmail(context?.email || activeUser?.email || activeSession?.email);
        const recipientTenantUid = normalizeText(announcement?.recipientTenantUid);
        const recipientTenantEmail = normalizeEmail(announcement?.recipientTenantEmail);

        if (recipientTenantUid && tenantUid) {
            return recipientTenantUid === tenantUid;
        }

        if (recipientTenantEmail && tenantEmail) {
            return recipientTenantEmail === tenantEmail;
        }

        return audience.some((token) => token && (
            token === recipientTenantUid
            || token === recipientTenantEmail
        ));
    }

    function buildAnnouncementBackfillPayload(announcement, options = {}) {
        const normalized = normalizeAnnouncement(announcement);
        const hasCanonicalPrivateTarget = Boolean(normalized.recipientTenantUid || normalized.recipientTenantEmail);
        let resolution = null;
        let nextVisibility = normalized.visibility;
        let nextRecipient = normalized.recipient;
        let nextRecipientTenantUid = normalized.recipientTenantUid;
        let nextRecipientTenantEmail = normalized.recipientTenantEmail;

        if (normalized.visibility === PUBLIC_VISIBILITY) {
            nextRecipient = '@all';
            nextRecipientTenantUid = '';
            nextRecipientTenantEmail = '';
            resolution = {
                ok: true,
                visibility: PUBLIC_VISIBILITY,
                recipient: nextRecipient,
            };
        } else if (normalized.recipientTenantUid || normalized.recipientTenantEmail) {
            resolution = resolveTenantRecipient(
                normalized.recipientTenantUid || normalized.recipientTenantEmail || normalized.recipient,
                options
            );

            if (resolution.ok && resolution.visibility === PRIVATE_VISIBILITY) {
                nextRecipientTenantUid = resolution.recipientTenantUid || normalized.recipientTenantUid;
                nextRecipientTenantEmail = resolution.recipientTenantEmail || normalized.recipientTenantEmail;
            }
        } else {
            resolution = resolveTenantRecipient(normalized.recipient, options);

            if (resolution.ok) {
                nextVisibility = resolution.visibility;
                nextRecipient = resolution.recipient;
                nextRecipientTenantUid = resolution.recipientTenantUid;
                nextRecipientTenantEmail = resolution.recipientTenantEmail;
            } else {
                nextVisibility = PRIVATE_VISIBILITY;
                nextRecipientTenantUid = '';
                nextRecipientTenantEmail = '';
            }
        }

        const needsRecipientReview = nextVisibility === PRIVATE_VISIBILITY
            && !hasCanonicalPrivateTarget
            && !(resolution && resolution.ok);
        const recipientReviewStatus = needsRecipientReview ? 'needs-review' : '';

        const patch = {};

        if (normalized.visibility !== nextVisibility) {
            patch.visibility = nextVisibility;
        }

        if (normalized.recipient !== nextRecipient) {
            patch.recipient = nextRecipient;
        }

        if (normalizeText(normalized.recipientTenantUid) !== nextRecipientTenantUid) {
            patch.recipientTenantUid = nextRecipientTenantUid;
        }

        if (normalizeEmail(normalized.recipientTenantEmail) !== nextRecipientTenantEmail) {
            patch.recipientTenantEmail = nextRecipientTenantEmail;
        }

        if (Boolean(normalized.needsRecipientReview) !== needsRecipientReview) {
            patch.needsRecipientReview = needsRecipientReview;
        }

        if (normalizeText(normalized.recipientReviewStatus) !== recipientReviewStatus) {
            patch.recipientReviewStatus = recipientReviewStatus;
        }

        return {
            shouldUpdate: Object.keys(patch).length > 0,
            data: patch,
            resolution,
        };
    }

    function getVisibleAnnouncementsForTenant({ announcements = null, user = null, session = null, tenantContext = null } = {}) {
        const activeUser = user || window.auth?.currentUser || null;
        const activeSession = session || getActiveSession();
        const sourceRows = announcements || getCachedAnnouncements();
        const rows = normalizeAnnouncements(sourceRows);
        const context = tenantContext || readCachedTenantContext({ user: activeUser, session: activeSession });
        if (!hasUsableTenantContext(context)) return [];

        const cutoffMillis = Number(context.registrationMillis || 0);
        const audienceTokens = buildAudienceTokens({ user: activeUser, session: activeSession, tenantContext: context });

        return rows.filter((announcement) => {
            const postedAtMillis = getPostedAtMillis(announcement);
            if (!postedAtMillis || postedAtMillis < cutoffMillis) return false;
            return isAnnouncementForTenant(announcement, audienceTokens, {
                user: activeUser,
                session: activeSession,
                tenantContext: context,
            });
        });
    }

    window.QuartoAnnouncements = {
        STORAGE_KEY,
        PUBLIC_VISIBILITY,
        PRIVATE_VISIBILITY,
        UPDATE_EVENT,
        TENANT_CONTEXT_EVENT,
        buildAnnouncementBackfillPayload,
        buildAudienceTokens,
        getKnownTenants,
        isAnnouncementPublic,
        isPublicRecipientValue,
        mergeAnnouncementRowsById,
        normalizeRecipientLookupValue,
        normalizeVisibility,
        resolveTenantRecipient,
        buildTenantContext,
        ensureTenantContextLoaded,
        fetchTenantContext,
        getCachedAnnouncements,
        getCachedTenantContext: readCachedTenantContext,
        getPostedAtMillis,
        getVisibleAnnouncementsForTenant,
        hasUsableTenantContext,
        isAnnouncementForTenant,
        normalizeAnnouncement,
        normalizeAnnouncements,
        removeCachedAnnouncement,
        setCachedAnnouncements,
        sortAnnouncementsNewestFirst,
        toMillis,
    };
})();
