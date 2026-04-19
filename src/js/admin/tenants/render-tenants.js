/**
 * render-tenants.js
 * Firestore-first, realtime tenants table:
 * - Due date based on tenant check-in day (next upcoming cycle)
 */

const tenantStateStore = window.QuartoState || null;
const paymentStatusEngine = window.QuartoPaymentStatus || null;
const TENANT_TIME_ZONE = 'Asia/Manila';

window.tenants = [];

const tenantsRealtimeState = {
    rawTenants: [],
    rawTenantProfiles: [],
    charges: [],
    unsubTenants: null,
    unsubTenantProfiles: null,
    unsubCharges: null,
    usingFallback: false,
    bootstrapRetryHandler: null,
};

function normalizeText(value) {
    return String(value || '').trim();
}

function normalizeEmail(value) {
    return String(value || '').trim().toLowerCase();
}

function toNumber(value, fallback = 0) {
    const parsed = Number(String(value ?? '').replace(/,/g, '').trim());
    return Number.isFinite(parsed) ? parsed : fallback;
}

function normalizeChargeStatus(value) {
    const normalized = String(value || '').trim().toLowerCase();
    if (normalized === 'paid') return 'Paid';
    if (normalized === 'partially paid' || normalized === 'partially_paid' || normalized === 'partially-paid') return 'Partially Paid';
    if (normalized === 'overdue') return 'Overdue';
    if (normalized === 'voided') return 'Voided';
    return 'Pending';
}

function normalizeTenantStatus(value) {
    const normalized = String(value || '').trim().toLowerCase();
    if (normalized === 'no status' || normalized === 'no_status' || normalized === 'no-status') return 'No Status';
    if (normalized === 'unpaid') return 'Unpaid';
    if (normalized === 'paid' || normalized === 'active') return 'Paid';
    if (normalized === 'partially paid' || normalized === 'partially_paid') return 'Partially Paid';
    if (normalized === 'overdue') return 'Overdue';
    if (tenantStateStore?.normalizeTenantStatus) {
        return tenantStateStore.normalizeTenantStatus(value);
    }
    return 'Pending';
}

function getStatusClass(value) {
    const normalized = String(value || '')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, '-');
    return normalized === 'unpaid' ? 'pending' : normalized;
}

function toYmd(value) {
    if (paymentStatusEngine?.toYmd) {
        return paymentStatusEngine.toYmd(value, TENANT_TIME_ZONE);
    }

    const raw = normalizeText(value);
    if (!raw) return '';
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) return '';
    return parsed.toISOString().split('T')[0];
}

function getTodayYmd() {
    if (paymentStatusEngine?.getCurrentYmdInTimezone) {
        return paymentStatusEngine.getCurrentYmdInTimezone(TENANT_TIME_ZONE);
    }
    return toYmd(new Date());
}

function pad2(value) {
    return String(value).padStart(2, '0');
}

function getNextDueDateFromCheckin(checkinValue, todayYmd = '') {
    const checkinYmd = toYmd(checkinValue);
    const safeToday = toYmd(todayYmd) || getTodayYmd();
    if (!checkinYmd || !safeToday) return '';

    const checkinDay = Number(checkinYmd.split('-')[2] || 0);
    if (!Number.isFinite(checkinDay) || checkinDay < 1) return '';

    const [todayYearRaw, todayMonthRaw] = safeToday.split('-');
    let dueYear = Number(todayYearRaw);
    let dueMonth = Number(todayMonthRaw);
    if (!Number.isFinite(dueYear) || !Number.isFinite(dueMonth)) return '';

    const buildDueDate = (year, month, day) => {
        const monthEnd = new Date(Date.UTC(year, month, 0)).getUTCDate();
        const safeDay = Math.min(Math.max(1, day), monthEnd);
        return `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(safeDay)}`;
    };

    let dueYmd = buildDueDate(dueYear, dueMonth, checkinDay);
    if (dueYmd < safeToday) {
        dueMonth += 1;
        if (dueMonth > 12) {
            dueMonth = 1;
            dueYear += 1;
        }
        dueYmd = buildDueDate(dueYear, dueMonth, checkinDay);
    }

    return dueYmd;
}

function formatDateShort(value) {
    const ymd = toYmd(value);
    if (!ymd) return '—';

    const dateObj = new Date(`${ymd}T00:00:00`);
    if (Number.isNaN(dateObj.getTime())) return '—';

    try {
        return dateObj.toLocaleDateString('en-US', {
            year: 'numeric',
            month: 'short',
            day: 'numeric',
        });
    } catch {
        return '—';
    }
}

function isOpenCharge(charge) {
    if (paymentStatusEngine?.isOpenCharge) {
        return paymentStatusEngine.isOpenCharge(charge);
    }

    const status = normalizeChargeStatus(charge?.status).toLowerCase();
    if (status === 'voided') return false;
    const amountDue = Math.max(0, toNumber(charge?.amountDue, 0));
    const amountPaid = Math.max(0, toNumber(charge?.amountPaid, 0));
    const balance = Math.max(0, toNumber(charge?.balance, amountDue - amountPaid));
    return balance > 0;
}

function deriveTenantStatusFromCharges(charges, todayYmd = '') {
    const summary = deriveTenantBillingSnapshotFromCharges({}, charges, todayYmd);
    return summary.paymentStatus;
}

function deriveTenantBillingSnapshotFromCharges(tenant, charges, todayYmd = '') {
    if (paymentStatusEngine?.deriveTenantBillingSnapshot) {
        return paymentStatusEngine.deriveTenantBillingSnapshot(tenant || {}, charges || [], todayYmd, TENANT_TIME_ZONE);
    }

    const list = Array.isArray(charges) ? charges : [];
    const open = list.filter((charge) => isOpenCharge(charge));
    let paymentStatus = 'Paid';

    const hasOverdue = open.some((charge) => {
        const dueDate = toYmd(charge?.dueDate);
        return dueDate && dueDate < (todayYmd || getTodayYmd());
    });
    if (hasOverdue) paymentStatus = 'Overdue';

    const hasPartial = open.some((charge) => {
        const amountDue = Math.max(0, toNumber(charge?.amountDue, 0));
        const amountPaid = Math.max(0, toNumber(charge?.amountPaid, 0));
        return amountPaid > 0 && amountPaid < amountDue;
    });
    if (paymentStatus === 'Paid' && hasPartial) paymentStatus = 'Partially Paid';
    if (paymentStatus === 'Paid' && open.length > 0) paymentStatus = 'Pending';

    const downpaymentState = 'N/A';
    const nextDueDate = getNearestOpenDueDate(charges, todayYmd);
    return {
        paymentStatus,
        downpaymentState,
        nextDueDate,
        nearestOpenDueDate: nextDueDate,
    };
}

function getNearestOpenDueDate(charges, todayYmd = '') {
    if (paymentStatusEngine?.getNearestOpenDueDate) {
        return paymentStatusEngine.getNearestOpenDueDate(charges, todayYmd, TENANT_TIME_ZONE);
    }

    const open = (Array.isArray(charges) ? charges : [])
        .filter((charge) => isOpenCharge(charge))
        .map((charge) => ({ ...charge, _due: toYmd(charge?.dueDate) }))
        .filter((charge) => charge._due)
        .sort((a, b) => a._due.localeCompare(b._due));

    return open[0]?._due || '';
}

function normalizeTenantDoc(raw, docId = '') {
    return {
        ...(raw || {}),
        _docId: String(docId || raw?._docId || '').trim(),
        uid: normalizeText(raw?.uid),
        email: normalizeEmail(raw?.email),
        room: normalizeText(raw?.room),
        firstName: normalizeText(raw?.firstName),
        lastName: normalizeText(raw?.lastName),
        fullName: normalizeText(raw?.fullName),
        phone: normalizeText(raw?.phone),
        gender: normalizeText(raw?.gender),
        registrationDate: raw?.registrationDate || raw?.createdAt || null,
        createdAt: raw?.createdAt || null,
        status: normalizeTenantStatus(raw?.status || raw?.paymentStatus),
        paymentStatus: normalizeTenantStatus(raw?.paymentStatus || raw?.status),
    };
}

function getTenantProfileLookupKeys(tenant) {
    const keys = [];
    const uid = normalizeText(tenant?.uid);
    const email = normalizeEmail(tenant?.email);

    if (uid) keys.push(`uid:${uid}`);
    if (email) keys.push(`email:${email}`);
    return keys;
}

function mergeManagedTenantsWithProfiles(managedTenants, tenantProfiles) {
    const profileByKey = new Map();
    const managedList = Array.isArray(managedTenants) ? managedTenants : [];
    const profileList = Array.isArray(tenantProfiles) ? tenantProfiles : [];

    profileList.forEach((tenantProfile) => {
        const normalizedProfile = normalizeTenantDoc(tenantProfile, tenantProfile?._docId || '');
        getTenantProfileLookupKeys(normalizedProfile).forEach((key) => {
            if (!key || profileByKey.has(key)) return;
            profileByKey.set(key, normalizedProfile);
        });
    });

    return managedList.map((managedTenant) => {
        const normalizedManagedTenant = normalizeTenantDoc(managedTenant, managedTenant?._docId || '');
        const matchingProfile = getTenantProfileLookupKeys(normalizedManagedTenant)
            .map((key) => profileByKey.get(key))
            .find(Boolean);

        if (!matchingProfile) {
            return normalizedManagedTenant;
        }

        return {
            ...normalizedManagedTenant,
            uid: normalizeText(matchingProfile.uid || normalizedManagedTenant.uid),
            firstName: normalizeText(matchingProfile.firstName || normalizedManagedTenant.firstName),
            lastName: normalizeText(matchingProfile.lastName || normalizedManagedTenant.lastName),
            email: normalizeEmail(matchingProfile.email || normalizedManagedTenant.email),
            phone: normalizeText(matchingProfile.phone || normalizedManagedTenant.phone),
            gender: normalizeText(matchingProfile.gender || normalizedManagedTenant.gender),
            registrationDate: normalizedManagedTenant.registrationDate
                || matchingProfile.registrationDate
                || matchingProfile.createdAt
                || null,
            createdAt: matchingProfile.createdAt || normalizedManagedTenant.createdAt || null,
        };
    });
}

function getTenantMatchKeys(tenant) {
    const keys = new Set();
    const uid = normalizeText(tenant?.uid);
    const id = String(tenant?.id ?? '').trim();
    const email = normalizeEmail(tenant?.email);

    if (uid) keys.add(`uid:${uid}`);
    if (id) keys.add(`id:${id}`);
    if (email) keys.add(`email:${email}`);
    return keys;
}

function chargeMatchesTenant(charge, tenantKeys) {
    if (!tenantKeys || tenantKeys.size === 0) return false;

    const chargeUid = normalizeText(charge?.tenantUid);
    const chargeId = String(charge?.tenantId ?? '').trim();
    const chargeEmail = normalizeEmail(charge?.tenantEmail);

    return tenantKeys.has(`uid:${chargeUid}`)
        || tenantKeys.has(`id:${chargeId}`)
        || tenantKeys.has(`email:${chargeEmail}`);
}

function buildDisplayTenants(rawTenants, charges) {
    const todayYmd = getTodayYmd();
    const list = Array.isArray(rawTenants) ? rawTenants : [];
    const chargeList = Array.isArray(charges) ? charges : [];

    const mapped = list.map((tenant) => {
        const tenantKeys = getTenantMatchKeys(tenant);
        const tenantCharges = chargeList.filter((charge) => chargeMatchesTenant(charge, tenantKeys));
        const hasBillingRecords = tenantCharges.length > 0;
        const billingSnapshot = deriveTenantBillingSnapshotFromCharges(tenant, tenantCharges, todayYmd);
        const storedStatus = normalizeTenantStatus(tenant.paymentStatus || tenant.status || 'No Status');
        const derivedStatus = normalizeTenantStatus(billingSnapshot?.paymentStatus || deriveTenantStatusFromCharges(tenantCharges, todayYmd));
        const effectiveStatus = hasBillingRecords ? derivedStatus : storedStatus;
        const dueDateFromCheckin = getNextDueDateFromCheckin(
            tenant.checkin || tenant.checkIn || tenant.moveInDate,
            todayYmd
        );
        const nearestOpenDueDate = dueDateFromCheckin
            || billingSnapshot?.nextDueDate
            || getNearestOpenDueDate(tenantCharges, todayYmd);
        const downpaymentState = normalizeText(billingSnapshot?.downpaymentState || 'Missing');

        return {
            ...tenant,
            status: effectiveStatus,
            paymentStatus: effectiveStatus,
            _nearestOpenDueDate: nearestOpenDueDate,
            _downpaymentState: downpaymentState,
        };
    });

    mapped.sort((a, b) => {
        const aScore = Number(a.id);
        const bScore = Number(b.id);
        if (Number.isFinite(aScore) && Number.isFinite(bScore)) {
            return bScore - aScore;
        }

        return String(b._docId || b.id || '').localeCompare(String(a._docId || a.id || ''));
    });

    return mapped;
}

function persistTableCaches() {
    try {
        tenantStateStore?.saveTenants?.(window.tenants);
    } catch (error) {
        console.warn('Failed to persist tenants cache:', error);
    }

    try {
        localStorage.setItem('quarto_charges_v2', JSON.stringify(tenantsRealtimeState.charges || []));
    } catch (error) {
        console.warn('Failed to persist charges cache:', error);
    }
}

function setFallbackIndicator(active, reasonText = '') {
    tenantsRealtimeState.usingFallback = Boolean(active);

    const subtitle = document.querySelector('.page-subtitle');
    if (!subtitle) return;

    const baseText = 'Your tenant list at a glance, check rooms, rent, and due dates anytime.';
    if (active) {
        const suffix = reasonText ? ` (${reasonText})` : '';
        subtitle.textContent = `${baseText} Showing cached data.${suffix}`;
        subtitle.style.color = '#b45309';
        return;
    }

    subtitle.textContent = baseText;
    subtitle.style.color = '';
}

function updateTenantFilters() {
    if (typeof window.updateRoomFilterOptions === 'function') {
        window.updateRoomFilterOptions();
    }

    if (typeof window.filterTenants === 'function') {
        window.filterTenants();
    }
}

function updatePaginationLabel(count) {
    const label = document.getElementById('tenantsPaginationLabel');
    if (!label) return;

    if (!Number.isFinite(count) || count <= 0) {
        label.textContent = 'No tenants';
        return;
    }

    label.textContent = `Showing ${count} tenant${count === 1 ? '' : 's'}`;
}

function renderTenantsTableNow() {
    const tableBody = document.getElementById('tenantsTableBody');
    if (!tableBody) return;

    tableBody.innerHTML = '';

    if (!Array.isArray(window.tenants) || window.tenants.length === 0) {
        tableBody.innerHTML = '<tr><td colspan="5" style="text-align:center;">No tenants found.</td></tr>';
        updatePaginationLabel(0);
        updateTenantFilters();
        return;
    }

    window.tenants.forEach((tenant) => {
        const row = document.createElement('tr');
        const rowId = String(tenant.id || tenant._docId || '').trim();
        row.setAttribute('data-id', rowId);

        const rentNumber = Number(tenant.rent || 0);
        const formattedRent = Number.isFinite(rentNumber)
            ? rentNumber.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
            : '0.00';

        const dueDateDisplay = formatDateShort(tenant._nearestOpenDueDate);

        row.innerHTML = `
            <td>${[tenant.firstName, tenant.lastName].filter(Boolean).join(' ') || tenant.fullName || 'N/A'}</td>
            <td>${tenant.room || 'N/A'}</td>
            <td>₱${formattedRent}</td>
            <td>${dueDateDisplay}</td>
            <td>
                <div class="actions">
                    <button class="btn-action view" onclick="viewTenant(this.closest('tr'))" title="View Tenant" aria-label="View Tenant">View</button>
                    <button class="btn-action edit" onclick="editTenant(this.closest('tr'))" title="Edit Tenant" aria-label="Edit Tenant">Edit</button>
                    <button class="btn-action delete" onclick="deleteTenant(this.closest('tr'))" title="Delete Tenant" aria-label="Delete Tenant">Delete</button>
                </div>
            </td>
        `;

        tableBody.appendChild(row);
    });

    updatePaginationLabel(window.tenants.length);
    updateTenantFilters();
}

function rerenderFromRealtimeState() {
    const mergedTenants = mergeManagedTenantsWithProfiles(
        tenantsRealtimeState.rawTenants,
        tenantsRealtimeState.rawTenantProfiles
    );

    window.tenants = buildDisplayTenants(mergedTenants, tenantsRealtimeState.charges);
    persistTableCaches();
    renderTenantsTableNow();
}

function detachRealtimeListeners() {
    if (typeof tenantsRealtimeState.unsubTenants === 'function') {
        tenantsRealtimeState.unsubTenants();
    }
    if (typeof tenantsRealtimeState.unsubTenantProfiles === 'function') {
        tenantsRealtimeState.unsubTenantProfiles();
    }
    if (typeof tenantsRealtimeState.unsubCharges === 'function') {
        tenantsRealtimeState.unsubCharges();
    }
    tenantsRealtimeState.unsubTenants = null;
    tenantsRealtimeState.unsubTenantProfiles = null;
    tenantsRealtimeState.unsubCharges = null;
}

function hasReadyDataStore() {
    const ds = window.QuartoDataStore;
    return Boolean(ds && typeof ds.getData === 'function' && typeof ds.subscribe === 'function' && typeof ds.fetchWithTTL === 'function');
}

function clearBootstrapRetry() {
    if (typeof tenantsRealtimeState.bootstrapRetryHandler !== 'function') {
        return;
    }

    window.removeEventListener('datastore-ready', tenantsRealtimeState.bootstrapRetryHandler);
    window.removeEventListener('firebase-ready', tenantsRealtimeState.bootstrapRetryHandler);
    tenantsRealtimeState.bootstrapRetryHandler = null;
}

function scheduleBootstrapRetry() {
    if (typeof tenantsRealtimeState.bootstrapRetryHandler === 'function') {
        return;
    }

    tenantsRealtimeState.bootstrapRetryHandler = function retry() {
        clearBootstrapRetry();
        void window.reloadTenantsTable();
    };

    window.addEventListener('datastore-ready', tenantsRealtimeState.bootstrapRetryHandler);
    window.addEventListener('firebase-ready', tenantsRealtimeState.bootstrapRetryHandler);
}

function loadCacheFallback(reason = '') {
    const cachedTenants = tenantStateStore?.getTenants
        ? tenantStateStore.getTenants()
        : (JSON.parse(localStorage.getItem('quarto_tenants') || '[]'));
    const cachedCharges = JSON.parse(localStorage.getItem('quarto_charges_v2') || '[]');

    tenantsRealtimeState.rawTenants = (Array.isArray(cachedTenants) ? cachedTenants : []).map((tenant) => normalizeTenantDoc(tenant));
    tenantsRealtimeState.rawTenantProfiles = [];
    tenantsRealtimeState.charges = Array.isArray(cachedCharges) ? cachedCharges : [];

    setFallbackIndicator(true, reason || 'Firestore unavailable');
    rerenderFromRealtimeState();
}

async function loadPagedFirestoreFallback() {
    if (!window.db?.collection) {
        loadCacheFallback('Firestore unavailable');
        scheduleBootstrapRetry();
        return;
    }

    try {
        const [managedTenantsSnap, tenantProfilesSnap, chargesSnap] = await Promise.all([
            window.db.collection('managed_tenants').where('isDeleted', '==', false).orderBy('updatedAt', 'desc').limit(20).get(),
            window.db.collection('tenants').where('isDeleted', '==', false).orderBy('updatedAt', 'desc').limit(20).get(),
            window.db.collection('managed_payments').orderBy('dueDate', 'desc').limit(20).get(),
        ]);

        tenantsRealtimeState.rawTenants = managedTenantsSnap.docs.map((doc) => normalizeTenantDoc(doc.data(), doc.id));
        tenantsRealtimeState.rawTenantProfiles = tenantProfilesSnap.docs.map((doc) => normalizeTenantDoc(doc.data(), doc.id));
        tenantsRealtimeState.charges = chargesSnap.docs.map((doc) => ({ id: doc.id, ...(doc.data() || {}) }));
        setFallbackIndicator(false);
        rerenderFromRealtimeState();
    } catch (error) {
        console.error('Could not load tenant table without QuartoDataStore. Falling back to cache.', error);
        loadCacheFallback('Using cached tenant data');
    }
}

async function subscribeRealtimeTenantsTable() {
    const ds = hasReadyDataStore() ? window.QuartoDataStore : null;

    detachRealtimeListeners();
    clearBootstrapRetry();
    setFallbackIndicator(false);

    // QuartoDataStore is the only source allowed to coordinate Firestore access for this page.
    // Heavy admin lists are loaded via bounded paged gets; we only subscribe to datastore cache events.
    if (ds) {
        // Seed with cached data immediately
        const cachedManagedTenants = ds.getData('managed_tenants');
        if (cachedManagedTenants.length > 0) {
            tenantsRealtimeState.rawTenants = cachedManagedTenants.map((row) => normalizeTenantDoc(row, row.id));
        }
        const cachedTenantProfiles = ds.getData('tenants');
        if (cachedTenantProfiles.length > 0) {
            tenantsRealtimeState.rawTenantProfiles = cachedTenantProfiles.map((row) => normalizeTenantDoc(row, row.id));
        }
        const cachedPayments = ds.getData('managed_payments');
        if (cachedPayments.length > 0) {
            tenantsRealtimeState.charges = cachedPayments;
        }
        rerenderFromRealtimeState();

        // Data is fetched once with a 2-minute cache. Background listeners are disabled to reduce reads.
        rerenderFromRealtimeState();

        try {
            const [managedRows, profileRows, paymentRows] = await Promise.all([
                ds.fetchWithTTL('managed_tenants'),
                ds.fetchWithTTL('tenants'),
                ds.fetchWithTTL('managed_payments'),
            ]);

            tenantsRealtimeState.rawTenants = managedRows.map((row) => normalizeTenantDoc(row, row.id));
            tenantsRealtimeState.rawTenantProfiles = profileRows.map((row) => normalizeTenantDoc(row, row.id));
            tenantsRealtimeState.charges = paymentRows;

            rerenderFromRealtimeState();
        } catch (error) {
            console.warn('Could not refresh tenant table data via QuartoDataStore.', error);
            if (!tenantsRealtimeState.rawTenants.length && !tenantsRealtimeState.rawTenantProfiles.length && !tenantsRealtimeState.charges.length) {
                loadCacheFallback('Using cached tenant data');
            } else {
                setFallbackIndicator(true, 'Using cached tenant data');
            }
        }

        return;
    }

    if (window.db?.collection) {
        await loadPagedFirestoreFallback();
        return;
    }

    loadCacheFallback('Firestore unavailable');
    scheduleBootstrapRetry();
}

window.renderTenantsTable = function () {
    renderTenantsTableNow();
};

/**
 * Inject a freshly-approved tenant into the local render state so the UI
 * updates instantly after approval — zero extra Firestore reads.
 * The live onSnapshot listener will eventually deliver the server-confirmed
 * version and rerenderFromRealtimeState() will run again with authoritative data.
 */
window.injectApprovedTenantLocally = function (record) {
    if (!record) return;

    const tenantUid = String(record.uid || record.id || '').trim();
    if (!tenantUid) return;

    // Check if this tenant already exists in the local state
    const alreadyExists = tenantsRealtimeState.rawTenants.some((t) => {
        const existingUid = normalizeText(t.uid);
        const existingEmail = normalizeEmail(t.email);
        return (existingUid && existingUid === tenantUid)
            || (existingEmail && existingEmail === normalizeEmail(record.email));
    });

    if (!alreadyExists) {
        // Build a local stub from the pending record that matches the
        // shape normalizeTenantDoc() expects.
        const localStub = normalizeTenantDoc({
            uid: tenantUid,
            email: String(record.email || '').trim().toLowerCase(),
            firstName: String(record.firstName || '').trim() || 'Tenant',
            lastName: String(record.lastName || '').trim(),
            phone: String(record.phone || '').trim(),
            gender: String(record.gender || '').trim(),
            room: '',
            rent: 0,
            status: 'No Status',
            paymentStatus: 'No Status',
            registrationDate: record.createdAt || new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            id: Date.now(),
        }, tenantUid);

        tenantsRealtimeState.rawTenants.unshift(localStub);
    }

    rerenderFromRealtimeState();
};

window.reloadTenantsTable = async function () {
    await subscribeRealtimeTenantsTable();
};

window.refreshTenants = async function () {
    const refreshBtn = document.getElementById('refreshTenantsBtn');
    if (refreshBtn) {
        refreshBtn.classList.add('spinning');
        refreshBtn.disabled = true;
    }

    try {
        if (window.QuartoDataStore?.invalidate) {
            window.QuartoDataStore.invalidate('managed_tenants');
            window.QuartoDataStore.invalidate('tenants');
            window.QuartoDataStore.invalidate('managed_payments');
        }
        await window.reloadTenantsTable();
        
        // Also refresh archived tenants table
        if (window.refreshArchivedTenants) {
            await window.refreshArchivedTenants();
        }
    } catch (error) {
        console.error('Failed to refresh tenant data:', error);
    } finally {
        if (refreshBtn) {
            refreshBtn.classList.remove('spinning');
            refreshBtn.disabled = false;
        }
    }
};

document.addEventListener('DOMContentLoaded', async () => {
    await window.reloadTenantsTable();
});

window.addEventListener('online', () => {
    if (tenantsRealtimeState.usingFallback) {
        void window.reloadTenantsTable();
    }
});

window.addEventListener('beforeunload', () => {
    clearBootstrapRetry();
    detachRealtimeListeners();
});

window.addEventListener('pagehide', () => {
    clearBootstrapRetry();
    detachRealtimeListeners();
});

window.addEventListener('pageshow', (event) => {
    if (event.persisted) {
        void window.reloadTenantsTable();
    }
});
