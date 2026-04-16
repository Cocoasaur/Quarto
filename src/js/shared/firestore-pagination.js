/**
 * firestore-pagination.js
 * Cursor-based pagination helper for Firestore compat SDK.
 *
 * Policy guardrails:
 * - Always use `.limit(pageSize + 1)` and `startAfter(lastVisible)` for next pages.
 * - Avoid onSnapshot for unbounded lists; prefer paged `.get()` reads.
 */

(function () {
    if (window.QuartoFirestorePager) return;

    function normalizeText(value) {
        return String(value || '').trim();
    }

    function ensureFirestoreReady() {
        if (window.db?.collection) return Promise.resolve(true);
        return new Promise((resolve) => {
            window.addEventListener('firebase-ready', () => resolve(true), { once: true });
        });
    }

    function serializeDocs(snapshot) {
        return (snapshot?.docs || []).map((doc) => ({ id: doc.id, ...(doc.data() || {}) }));
    }

    async function fetchPage({
        collectionName,
        baseQueryBuilder,
        orderByField = 'createdAt',
        orderDirection = 'desc',
        pageSize = 20,
        startAfterDoc = null,
    }) {
        await ensureFirestoreReady();
        if (!window.db?.collection) {
            return { rows: [], lastVisible: null, hasMore: false };
        }

        const safeCollection = normalizeText(collectionName);
        if (!safeCollection) {
            return { rows: [], lastVisible: null, hasMore: false };
        }

        const safeSize = Math.min(Math.max(Number(pageSize) || 20, 1), 100);
        const ref = window.db.collection(safeCollection);
        const base = typeof baseQueryBuilder === 'function' ? baseQueryBuilder(ref) : ref;
        let query = base.orderBy(orderByField, orderDirection).limit(safeSize + 1);

        if (startAfterDoc) {
            query = query.startAfter(startAfterDoc);
        }

        const snapshot = await query.get();
        const docs = snapshot?.docs || [];
        const hasMore = docs.length > safeSize;
        const visibleDocs = hasMore ? docs.slice(0, safeSize) : docs;

        return {
            rows: visibleDocs.map((doc) => ({ id: doc.id, ...(doc.data() || {}) })),
            lastVisible: visibleDocs[visibleDocs.length - 1] || null,
            hasMore,
        };
    }

    window.QuartoFirestorePager = {
        ensureFirestoreReady,
        serializeDocs,
        fetchPage,
    };
})();

