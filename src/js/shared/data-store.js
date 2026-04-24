/**
 * data-store.js
 * Centralized Firestore data store.
 *
 * Attaches ONE onSnapshot listener per collection. All consumers subscribe
 * via window events or the .subscribe() API instead of creating their own
 * Firestore listeners.
 *
 * Usage:
 *   const store = window.QuartoDataStore;
 *   store.getData('supportTickets');                       // synchronous read
 *   store.subscribe('supportTickets', (rows) => { ... }); // returns unsubscribe fn
 */
(function () {
    'use strict';

    if (window.QuartoDataStore) return;

    // ── Constants ──────────────────────────────────────────────
    const EVENT_PREFIX = 'quarto:ds:';
    // Guardrail: bounded list reads (cursor pagination default = 20 items).
    const DEFAULT_PAGE_SIZE = 20;
    const MAX_PAGE_SIZE = 100;
    const STORAGE_KEY_MAP = {
        supportTickets: 'quarto_tickets',
        promissory_request: 'quarto_promissory_requests',
        admin_notifications: 'quarto_admin_notifications',
        pendingApproval: 'quarto_pending_approvals',
        managed_announcements: 'quarto_managed_announcements_ds',
        managed_tenants: 'quarto_managed_tenants_ds',
        tenants: 'quarto_tenant_profiles_ds',
        managed_payments: 'quarto_managed_payments_ds',
        rooms: 'quarto_rooms_ds',
    };

    // Default list ordering per collection (best-effort). Keeps reads bounded and pagination stable.
    const COLLECTION_ORDERING = {
        supportTickets: { field: 'createdAt', direction: 'desc' },
        promissory_request: { field: 'createdAt', direction: 'desc' },
        admin_notifications: { field: 'createdAt', direction: 'desc' },
        pendingApproval: { field: 'createdAt', direction: 'desc' },
        managed_announcements: { field: 'createdAt', direction: 'desc' },
        managed_tenants: { field: 'updatedAt', direction: 'desc' },
        tenants: { field: 'updatedAt', direction: 'desc' },
        managed_payments: { field: 'dueDate', direction: 'desc' },
        rooms: { field: 'roomNumber', direction: 'asc' },
    };
    const LIVE_QUERY_BUILDERS = {
        admin: {
            supportTickets: null,
            promissory_request: null,
            admin_notifications: null,
            pendingApproval: null,
            managed_tenants: function(ref) { return ref.where('isDeleted', '==', false); },
            tenants: function(ref) { return ref.where('isDeleted', '==', false); },
        },
        tenant: {
            supportTickets: function (ref, context) {
                return ref.where('tenantID', '==', context.uid).where('isDeleted', '==', false);
            },
            promissory_request: function (ref, context) {
                return ref.where('tenantID', '==', context.uid).where('isDeleted', '==', false);
            },
        },
    };

    // TTL cache for one-shot .get() reads (2 minutes), persisted across same-tab navigations.
    const TTL_CACHE_MS = 120000;
    const FRESHNESS_STORAGE_PREFIX = 'quarto_ds_fetched_at_';
    
    // PRODUCTION HARDENING: Set this to true to eliminate ALL background onSnapshot listeners.
    // This forces the entire system to use fetchWithTTL (cached one-shot reads).
    const DISABLE_REALTIME = true; 

    // ── Internal State ────────────────────────────────────────
    const dataCache = {};        // collectionName → { rows: [], fetchedAt: number }
    const listeners = {};        // collectionName → unsubscribe function
    const subscriberCount = {};  // collectionName → number of active subscribers
    const inFlightFetches = {};  // collectionName → Promise<Array>
    let currentUser = null;
    let authUnsubscribe = null;
    let authInitialized = false;
    let isTenant = false;
    let isAdmin = false;
    let initialized = false;

    // ── Helpers ────────────────────────────────────────────────
    function normalizeFirestoreValue(value) {
        if (value && typeof value.toDate === 'function') {
            const dateObj = value.toDate();
            return Number.isNaN(dateObj.getTime()) ? null : dateObj.toISOString();
        }
        if (Array.isArray(value)) {
            return value.map(normalizeFirestoreValue);
        }
        if (value && typeof value === 'object') {
            const next = {};
            Object.keys(value).forEach(function (key) {
                next[key] = normalizeFirestoreValue(value[key]);
            });
            return next;
        }
        return value;
    }

    function serializeSnapshotRows(snapshot) {
        return (snapshot && snapshot.docs ? snapshot.docs : []).map(function (doc) {
            return Object.assign({ id: doc.id }, normalizeFirestoreValue(doc.data() || {}));
        });
    }

    function clampPageSize(value) {
        var parsed = Number(value);
        if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_PAGE_SIZE;
        return Math.min(Math.max(parsed, 1), MAX_PAGE_SIZE);
    }

    function getDefaultOrdering(collectionName) {
        return COLLECTION_ORDERING[collectionName] || { field: 'createdAt', direction: 'desc' };
    }

    function isLikelyMissingIndexError(error) {
        var code = error && error.code ? String(error.code) : '';
        var message = String(error && error.message ? error.message : '');
        return code === 'failed-precondition' || /index/i.test(message);
    }

    function createPageResult(snapshot, pageSize) {
        var docs = snapshot && snapshot.docs ? snapshot.docs : [];
        var hasMore = docs.length > pageSize;
        var visibleDocs = hasMore ? docs.slice(0, pageSize) : docs;

        return {
            rows: visibleDocs.map(function (doc) {
                return Object.assign({ id: doc.id }, normalizeFirestoreValue(doc.data() || {}));
            }),
            lastVisible: visibleDocs.length ? visibleDocs[visibleDocs.length - 1] : null,
            hasMore: hasMore,
            fromCache: Boolean(snapshot && snapshot.metadata && snapshot.metadata.fromCache),
        };
    }

    /**
     * Cursor-based page fetch (compat SDK).
     * Returns { rows, lastVisible, hasMore }.
     */
    function fetchPage(options) {
        options = options || {};
        var collectionName = String(options.collectionName || '').trim();
        if (!collectionName) {
            return Promise.resolve({ rows: [], lastVisible: null, hasMore: false });
        }
        if (!window.db || !window.db.collection) {
            return Promise.resolve({ rows: [], lastVisible: null, hasMore: false });
        }

        var pageSize = clampPageSize(options.pageSize || DEFAULT_PAGE_SIZE);
        var baseQueryBuilder = typeof options.baseQueryBuilder === 'function' ? options.baseQueryBuilder : null;
        var startAfterDoc = options.startAfterDoc || null;
        var ordering = getDefaultOrdering(collectionName);
        var orderByField = String(options.orderByField || ordering.field || 'createdAt').trim();
        var orderDirection = String(options.orderDirection || ordering.direction || 'desc').trim().toLowerCase() === 'asc' ? 'asc' : 'desc';

        var ref = window.db.collection(collectionName);
        var base = baseQueryBuilder ? baseQueryBuilder(ref) : ref;

        var query = base.orderBy(orderByField, orderDirection).limit(pageSize + 1);
        if (startAfterDoc) {
            query = query.startAfter(startAfterDoc);
        }

        return query.get().then(function (snapshot) {
            return createPageResult(snapshot, pageSize);
        }).catch(function (error) {
            // If ordering causes a missing-index error, fall back to a bounded (non-ordered) query to avoid unbounded reads.
            if (!isLikelyMissingIndexError(error)) {
                throw error;
            }

            var fallbackQuery = base.limit(pageSize + 1);
            if (startAfterDoc) {
                fallbackQuery = fallbackQuery.startAfter(startAfterDoc);
            }

            return fallbackQuery.get().then(function (snapshot) {
                return createPageResult(snapshot, pageSize);
            });
        });
    }

    function saveToLocalStorage(key, rows) {
        try {
            localStorage.setItem(key, JSON.stringify(Array.isArray(rows) ? rows : []));
        } catch (error) {
            // localStorage quota exceeded — silently skip
        }
    }

    function readFromLocalStorage(key) {
        try {
            var parsed = JSON.parse(localStorage.getItem(key) || '[]');
            return Array.isArray(parsed) ? parsed : [];
        } catch (_) {
            return [];
        }
    }

    function readFetchedAt(collectionName) {
        try {
            var raw = sessionStorage.getItem(FRESHNESS_STORAGE_PREFIX + collectionName);
            var value = Number(raw || 0);
            return Number.isFinite(value) && value > 0 ? value : 0;
        } catch (_) {
            return 0;
        }
    }

    function writeFetchedAt(collectionName, fetchedAt) {
        try {
            var value = Number(fetchedAt || 0);
            if (!Number.isFinite(value) || value <= 0) {
                sessionStorage.removeItem(FRESHNESS_STORAGE_PREFIX + collectionName);
                return;
            }
            sessionStorage.setItem(FRESHNESS_STORAGE_PREFIX + collectionName, String(value));
        } catch (_) {
            // sessionStorage unavailable — silently skip
        }
    }

    function clearFetchedAt(collectionName) {
        writeFetchedAt(collectionName, 0);
    }

    function emitEvent(collectionName, rows) {
        window.dispatchEvent(new CustomEvent(EVENT_PREFIX + collectionName, {
            detail: { collection: collectionName, rows: rows }
        }));
    }

    function setCacheAndEmit(collectionName, rows, options) {
        var fetchedAt = Number(options && options.fetchedAt) || Date.now();
        dataCache[collectionName] = { rows: rows, fetchedAt: fetchedAt };
        writeFetchedAt(collectionName, fetchedAt);
        var storageKey = STORAGE_KEY_MAP[collectionName];
        if (storageKey) {
            saveToLocalStorage(storageKey, rows);
        }
        emitEvent(collectionName, rows);
    }

    function getUserContext(user) {
        return {
            uid: String(user && user.uid ? user.uid : '').trim(),
            email: String(user && user.email ? user.email : '').trim().toLowerCase(),
        };
    }

    function getRoleLiveMap() {
        if (isAdmin) return LIVE_QUERY_BUILDERS.admin;
        if (isTenant) return LIVE_QUERY_BUILDERS.tenant;
        return null;
    }

    function canAttachLiveListeners() {
        if (!window.auth || typeof window.auth.onAuthStateChanged !== 'function') {
            return true;
        }

        return authInitialized && Boolean(currentUser);
    }

    function getLiveQueryBuilder(collectionName) {
        var roleLiveMap = getRoleLiveMap();
        if (!roleLiveMap || !Object.prototype.hasOwnProperty.call(roleLiveMap, collectionName)) {
            return undefined;
        }

        if (!canAttachLiveListeners()) {
            return undefined;
        }

        var builder = roleLiveMap[collectionName];
        if (!isTenant) {
            return builder;
        }

        var context = getUserContext(currentUser);
        if (!context.uid) {
            return undefined;
        }

        if (typeof builder !== 'function') {
            return builder;
        }

        return function (ref) {
            return builder(ref, context);
        };
    }

    function syncLiveListener(collectionName) {
        if ((subscriberCount[collectionName] || 0) <= 0) {
            detachListener(collectionName);
            return;
        }

        var queryBuilder = getLiveQueryBuilder(collectionName);
        if (typeof queryBuilder === 'undefined') {
            detachListener(collectionName);
            return;
        }

        attachListener(collectionName, queryBuilder);
    }

    function syncLiveListeners() {
        var collectionMap = {};

        Object.keys(subscriberCount).forEach(function (collectionName) {
            collectionMap[collectionName] = true;
        });
        Object.keys(listeners).forEach(function (collectionName) {
            collectionMap[collectionName] = true;
        });

        Object.keys(collectionMap).forEach(syncLiveListener);
    }

    // ── Listener Management ───────────────────────────────────

    function attachListener(collectionName, queryBuilder) {
        if (DISABLE_REALTIME) {
            // Log once for awareness in development console
            if (!window.__QuartoDS_Realtime_Logged) {
                console.info('[DataStore] Real-time listeners are GLOBALLY DISABLED to save reads. Using fetchWithTTL instead.');
                window.__QuartoDS_Realtime_Logged = true;
            }
            return;
        }
        if (listeners[collectionName]) return; // already attached
        if (!window.db || !window.db.collection) return;

        var baseRef = queryBuilder
            ? queryBuilder(window.db.collection(collectionName))
            : window.db.collection(collectionName);

        // Guardrail: keep listeners bounded (first page only).
        var ordering = getDefaultOrdering(collectionName);
        var ref = baseRef.orderBy(ordering.field, ordering.direction).limit(DEFAULT_PAGE_SIZE);

        listeners[collectionName] = ref.onSnapshot(
            function (snapshot) {
                var readCount = 0;
                var isFromCache = snapshot.metadata ? snapshot.metadata.fromCache : false;

                if (typeof snapshot.docChanges === 'function') {
                    var changes = snapshot.docChanges();
                    readCount = changes.reduce(function(acc, change) {
                        return (change.type === 'added' || change.type === 'modified') ? acc + 1 : acc;
                    }, 0);
                } else if (snapshot.docs) {
                    readCount = snapshot.docs.length;
                }
                
                if (isFromCache) {
                    // Cache hits are 0 cost - no log needed for production cleanup
                } else {
                    window.__FirestoreReadCount = (window.__FirestoreReadCount || 0) + readCount;
                    // Technical log removed to clean up interface
                }

                var rows = serializeSnapshotRows(snapshot);
                setCacheAndEmit(collectionName, rows);
            },
            function (_error) {
                // On error, keep existing cache, don't crash
                if (isLikelyMissingIndexError(_error)) {
                    console.warn('[DataStore] Listener missing index for ' + collectionName + '. Falling back to bounded listener without orderBy.', _error);
                    detachListener(collectionName);
                    listeners[collectionName] = baseRef.limit(DEFAULT_PAGE_SIZE).onSnapshot(
                        function (snapshot) {
                            var rows = serializeSnapshotRows(snapshot);
                            setCacheAndEmit(collectionName, rows);
                        },
                        function (fallbackError) {
                            console.warn('[DataStore] Fallback listener error for ' + collectionName + ':', fallbackError);
                        }
                    );
                    return;
                }

                console.warn('[DataStore] Listener error for ' + collectionName + ':', _error);
            }
        );
    }

    function detachListener(collectionName) {
        if (typeof listeners[collectionName] === 'function') {
            listeners[collectionName]();
        }
        delete listeners[collectionName];
    }

    function detachAll() {
        Object.keys(listeners).forEach(detachListener);
    }

    // ── Lifecycle ─────────────────────────────────────────────
    function onAuthStateChange(user) {
        authInitialized = true;
        currentUser = user || null;

        if (!user) {
            detachAll();
            // Clear caches
            Object.keys(STORAGE_KEY_MAP).forEach(function (key) {
                dataCache[key] = { rows: [], fetchedAt: 0 };
                clearFetchedAt(key);
            });
            return;
        }

        syncLiveListeners();
    }

    function init() {
        if (initialized) return;
        initialized = true;

        isTenant = window.location.pathname.includes('/tenant/');
        isAdmin = window.location.pathname.includes('/admin/');

        // Pre-fill cache from localStorage so getData() works immediately
        Object.keys(STORAGE_KEY_MAP).forEach(function (collectionName) {
            var storageKey = STORAGE_KEY_MAP[collectionName];
            var existing = readFromLocalStorage(storageKey);
            dataCache[collectionName] = { rows: existing, fetchedAt: readFetchedAt(collectionName) };
        });

        // Wait for auth if available; otherwise attach immediately
        if (window.auth && typeof window.auth.onAuthStateChanged === 'function') {
            authUnsubscribe = window.auth.onAuthStateChanged(onAuthStateChange);
        } else {
            authInitialized = true;
            syncLiveListeners();
        }

        window.addEventListener('beforeunload', function () {
            detachAll();
            if (typeof authUnsubscribe === 'function') authUnsubscribe();
        });
    }

    // ── Public API ────────────────────────────────────────────

    /**
     * Get the current cached rows for a collection.
     * Returns an array (possibly empty). Never null.
     */
    function getData(collectionName) {
        var entry = dataCache[collectionName];
        if (entry && Array.isArray(entry.rows)) return entry.rows;
        // Fallback: try localStorage
        var storageKey = STORAGE_KEY_MAP[collectionName];
        if (storageKey) return readFromLocalStorage(storageKey);
        return [];
    }

    /**
     * Get announcements filtered for the current tenant from the cached snapshot.
     */
    function getAnnouncementsForTenant(user) {
        var allAnnouncements = getData('managed_announcements');
        var announcementState = window.QuartoAnnouncements;

        if (announcementState && typeof announcementState.getVisibleAnnouncementsForTenant === 'function') {
            var tenantContext = typeof announcementState.getCachedTenantContext === 'function'
                ? announcementState.getCachedTenantContext({ user: user || null })
                : null;

            if (!announcementState.hasUsableTenantContext || announcementState.hasUsableTenantContext(tenantContext)) {
                return announcementState.getVisibleAnnouncementsForTenant({
                    announcements: allAnnouncements,
                    user: user || null,
                    tenantContext: tenantContext || null,
                });
            }
        }

        if (!user) return [];

        var uid = String(user.uid || '').trim();
        var email = String(user.email || '').trim().toLowerCase();

        return allAnnouncements.filter(function (a) {
            var visibility = String(a.visibility || '').trim().toLowerCase();
            var recipient = String(a.recipient || '').trim().toLowerCase();
            var recipientUid = String(a.recipientTenantUid || '').trim();
            var recipientEmail = String(a.recipientTenantEmail || '').trim().toLowerCase();

            // Public announcements
            if (visibility === 'public' || recipient === '@all' || (!recipient && !recipientUid && !recipientEmail)) {
                return true;
            }
            // Private — match by UID or email
            if (recipientUid && uid && recipientUid === uid) return true;
            if (recipientEmail && email && recipientEmail === email) return true;
            return false;
        });
    }

    /**
     * Subscribe to updates for a collection.
     * Returns an unsubscribe function.
     */
    function subscribe(collectionName, callback) {
        var eventName = EVENT_PREFIX + collectionName;
        var handler = function (event) {
            var rows = (event && event.detail && event.detail.rows) || [];
            callback(rows);
        };
        window.addEventListener(eventName, handler);

        subscriberCount[collectionName] = (subscriberCount[collectionName] || 0) + 1;
        syncLiveListeners();

        return function unsubscribe() {
            window.removeEventListener(eventName, handler);
            subscriberCount[collectionName] = Math.max(0, (subscriberCount[collectionName] || 1) - 1);
            syncLiveListeners();
        };
    }

    /**
     * Check if cached data is fresh (within TTL).
     */
    function isFresh(collectionName, ttlMs) {
        var entry = dataCache[collectionName];
        if (!entry || !entry.fetchedAt) return false;
        return (Date.now() - entry.fetchedAt) < (ttlMs || TTL_CACHE_MS);
    }

    /**
     * One-shot fetch with TTL cache. Uses existing cache if fresh,
     * otherwise does a .get() and caches the result.
     * For admin pages that don't have a persistent onSnapshot.
     */
    function fetchWithTTL(collectionName, ttlMs) {
        var effectiveTtl = ttlMs || TTL_CACHE_MS;

        // If we have a live listener, always return its data
        if (listeners[collectionName]) {
            return Promise.resolve(getData(collectionName));
        }

        // If cached data is fresh, return it
        if (isFresh(collectionName, effectiveTtl)) {
            return Promise.resolve(getData(collectionName));
        }

        if (inFlightFetches[collectionName]) {
            return inFlightFetches[collectionName];
        }

        // Otherwise do a bounded, cursor-shaped page read (first page only) and cache it.
        if (!window.db || !window.db.collection) {
            return Promise.resolve(getData(collectionName));
        }

        var queryBuilder = getLiveQueryBuilder(collectionName);
        inFlightFetches[collectionName] = fetchPage({
            collectionName: collectionName,
            pageSize: DEFAULT_PAGE_SIZE,
            baseQueryBuilder: queryBuilder
        }).then(function (page) {
            var rows = page && Array.isArray(page.rows) ? page.rows : [];
            var isFromCache = Boolean(page && page.fromCache);

            if (rows.length > 0) {
                if (isFromCache) {
                    // Cache hit - 0 cost
                } else {
                    window.__FirestoreReadCount = (window.__FirestoreReadCount || 0) + rows.length;
                }
            }

            setCacheAndEmit(collectionName, rows);
            return rows;
        }).catch(function (error) {
            var isPermissionError = error && (error.code === 'permission-denied' || String(error).includes('permission'));
            if (isPermissionError) {
                console.warn('[DataStore] Permission Denied for ' + collectionName + '. Clearing cache.');
                localStorage.removeItem(COLLECTION_STORAGE_PREFIX + collectionName);
                localStorage.removeItem(FRESHNESS_STORAGE_PREFIX + collectionName);
                delete dataCache[collectionName];
                
                // Only trigger lockdown for critical auth-gate collections.
                // Non-critical collections (announcements, notifications, etc.)
                // should NOT sign the user out — they may just be a race condition
                // where the tenant doc hasn't fully propagated yet.
                var criticalCollections = ['tenants', 'admins'];
                var isCritical = criticalCollections.indexOf(collectionName) !== -1;
                if (isCritical) {
                    window.dispatchEvent(new CustomEvent('quarto:security-lockdown'));
                }
                return []; 
            }
            console.warn('[DataStore] fetchWithTTL failed for ' + collectionName + ':', error);
            return getData(collectionName); // fallback to cache for network errors
        }).finally(function () {
            delete inFlightFetches[collectionName];
        });

        return inFlightFetches[collectionName];
    }

    /**
     * Get the event name for a collection (for manual addEventListener).
     */
    function getEventName(collectionName) {
        return EVENT_PREFIX + collectionName;
    }

    // ── Export ─────────────────────────────────────────────────
    window.QuartoDataStore = {
        invalidate: function (collectionName) {
            if (!collectionName) return;
            delete dataCache[collectionName];
            delete inFlightFetches[collectionName];
            clearFetchedAt(collectionName);
            var storageKey = STORAGE_KEY_MAP[collectionName];
            if (storageKey) localStorage.removeItem(storageKey);
        },
        init: init,
        getData: getData,
        getAnnouncementsForTenant: getAnnouncementsForTenant,
        subscribe: subscribe,
        isFresh: isFresh,
        fetchWithTTL: fetchWithTTL,
        fetchPage: fetchPage,
        getEventName: getEventName,
        EVENT_PREFIX: EVENT_PREFIX,
        DEFAULT_PAGE_SIZE: DEFAULT_PAGE_SIZE,
    };

    // Auto-initialize when DOM is ready or immediately if already loaded
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    // Broadcast a readiness event so pages can avoid setInterval/setTimeout polling.
    window.dispatchEvent(new Event('datastore-ready'));

    // Ensure listeners are torn down when the page is cached/unloaded.
    window.addEventListener('pagehide', detachAll);
})();
