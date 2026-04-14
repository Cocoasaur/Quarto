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
    const STORAGE_KEY_MAP = {
        supportTickets: 'quarto_tickets',
        promissory_request: 'quarto_promissory_requests',
        admin_notifications: 'quarto_admin_notifications',
        pendingApproval: 'quarto_pending_approvals',
        managed_announcements: 'quarto_announcements',
        managed_tenants: 'quarto_managed_tenants_ds',
        tenants: 'quarto_tenant_profiles_ds',
        managed_payments: 'quarto_managed_payments_ds',
        rooms: 'quarto_rooms_ds',
    };

    // TTL cache for one-shot .get() reads (30 seconds)
    const TTL_CACHE_MS = 30000;

    // ── Internal State ────────────────────────────────────────
    const dataCache = {};        // collectionName → { rows: [], fetchedAt: number }
    const listeners = {};        // collectionName → unsubscribe function
    const subscriberCount = {};  // collectionName → number of active subscribers
    let currentUser = null;
    let authUnsubscribe = null;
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

    function emitEvent(collectionName, rows) {
        window.dispatchEvent(new CustomEvent(EVENT_PREFIX + collectionName, {
            detail: { collection: collectionName, rows: rows }
        }));
    }

    function setCacheAndEmit(collectionName, rows) {
        dataCache[collectionName] = { rows: rows, fetchedAt: Date.now() };
        var storageKey = STORAGE_KEY_MAP[collectionName];
        if (storageKey) {
            saveToLocalStorage(storageKey, rows);
        }
        emitEvent(collectionName, rows);
    }

    // ── Listener Management ───────────────────────────────────

    function attachListener(collectionName, queryBuilder) {
        if (listeners[collectionName]) return; // already attached
        if (!window.db || !window.db.collection) return;

        var ref = queryBuilder
            ? queryBuilder(window.db.collection(collectionName))
            : window.db.collection(collectionName);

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
                    if (readCount > 0) {
                        console.log('%c[Local Cache] %cResolved ' + readCount + ' docs from memory (0 cost) %col: ' + collectionName, 'color: #4caf50; font-weight: bold;', 'color: #888;', 'color: #9c27b0;');
                    }
                } else {
                    window.__FirestoreReadCount = (window.__FirestoreReadCount || 0) + readCount;
                    if (readCount > 0) {
                        console.log('%c[Firestore Read] %c+' + readCount + ' %c(Total: ' + window.__FirestoreReadCount + ') %col: ' + collectionName + ' %c[onSnapshot]', 'color: #ff9800; font-weight: bold;', 'color: #f44336; font-weight: bold;', 'color: #2196f3;', 'color: #9c27b0;', 'color: #4caf50;');
                    }
                }

                var rows = serializeSnapshotRows(snapshot);
                setCacheAndEmit(collectionName, rows);
            },
            function (_error) {
                // On error, keep existing cache, don't crash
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

    // ── Admin Listeners ───────────────────────────────────────
    function attachAdminListeners() {
        // These were previously duplicated across layout.js, mini-notifications.js,
        // and notifications.js — now only ONE listener each.
        attachListener('supportTickets');
        attachListener('promissory_request');
        attachListener('admin_notifications');
        attachListener('pendingApproval');
        attachListener('managed_announcements');
        // Previously duplicated across render-tenants.js and notifications.js
        attachListener('managed_tenants');
        attachListener('tenants');
        attachListener('managed_payments');
    }

    // ── Tenant Listeners ──────────────────────────────────────
    function attachTenantListeners(user) {
        if (!user || !user.uid) return;

        var uid = String(user.uid).trim();
        var email = String(user.email || '').trim().toLowerCase();

        // Filtered by tenant UID — replaces 2 duplicates each
        attachListener('supportTickets', function (ref) {
            return ref.where('tenantID', '==', uid);
        });
        attachListener('promissory_request', function (ref) {
            return ref.where('tenantID', '==', uid);
        });

        // Single listener for ALL announcements — replaces 4 separate queries.
        // Client-side filtering applied on read via getAnnouncementsForTenant().
        attachListener('managed_announcements');
    }

    // ── Lifecycle ─────────────────────────────────────────────
    function onAuthStateChange(user) {
        currentUser = user || null;

        if (!user) {
            detachAll();
            // Clear caches
            Object.keys(STORAGE_KEY_MAP).forEach(function (key) {
                dataCache[key] = { rows: [], fetchedAt: 0 };
            });
            return;
        }

        if (isAdmin) {
            attachAdminListeners();
        } else if (isTenant) {
            attachTenantListeners(user);
        }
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
            dataCache[collectionName] = { rows: existing, fetchedAt: 0 };
        });

        // Wait for auth if available; otherwise attach immediately
        if (window.auth && typeof window.auth.onAuthStateChanged === 'function') {
            authUnsubscribe = window.auth.onAuthStateChanged(onAuthStateChange);
        } else {
            // No auth — try attaching anyway (for admin pages that may not need auth gating)
            if (isAdmin) attachAdminListeners();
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
     * Get announcements filtered for the current tenant.
     * Replaces the 4-query approach with 1 listener + client-side filter.
     */
    function getAnnouncementsForTenant(user) {
        var allAnnouncements = getData('managed_announcements');
        if (!user) return allAnnouncements;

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

        return function unsubscribe() {
            window.removeEventListener(eventName, handler);
            subscriberCount[collectionName] = Math.max(0, (subscriberCount[collectionName] || 1) - 1);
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

        // Otherwise do a one-shot .get()
        if (!window.db || !window.db.collection) {
            return Promise.resolve(getData(collectionName));
        }

        return window.db.collection(collectionName).get().then(function (snapshot) {
            var readCount = snapshot.empty ? 0 : (snapshot.docs ? snapshot.docs.length : 0);
            var isFromCache = snapshot.metadata ? snapshot.metadata.fromCache : false;

            if (isFromCache) {
                if (readCount > 0) {
                    console.log('%c[Local Cache] %cResolved ' + readCount + ' docs from memory (0 cost) %col: ' + collectionName, 'color: #4caf50; font-weight: bold;', 'color: #888;', 'color: #9c27b0;');
                }
            } else {
                window.__FirestoreReadCount = (window.__FirestoreReadCount || 0) + readCount;
                if (readCount > 0) {
                    console.log('%c[Firestore Read] %c+' + readCount + ' %c(Total: ' + window.__FirestoreReadCount + ') %col: ' + collectionName + ' %c[get()]', 'color: #ff9800; font-weight: bold;', 'color: #f44336; font-weight: bold;', 'color: #2196f3;', 'color: #9c27b0;', 'color: #4caf50;');
                }
            }

            var rows = serializeSnapshotRows(snapshot);
            setCacheAndEmit(collectionName, rows);
            return rows;
        }).catch(function (error) {
            console.warn('[DataStore] fetchWithTTL failed for ' + collectionName + ':', error);
            return getData(collectionName); // fallback to cache
        });
    }

    /**
     * Get the event name for a collection (for manual addEventListener).
     */
    function getEventName(collectionName) {
        return EVENT_PREFIX + collectionName;
    }

    // ── Export ─────────────────────────────────────────────────
    window.QuartoDataStore = {
        init: init,
        getData: getData,
        getAnnouncementsForTenant: getAnnouncementsForTenant,
        subscribe: subscribe,
        isFresh: isFresh,
        fetchWithTTL: fetchWithTTL,
        getEventName: getEventName,
        EVENT_PREFIX: EVENT_PREFIX,
    };

    // Auto-initialize when DOM is ready or immediately if already loaded
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
