/**
 * tenant-dashboard.js
 * Populates the tenant dashboard with real data from Firestore.
 * 
 * Data flow:
 * 1. Get logged-in user's email from Firebase Auth
 * 2. Query Firestore 'managed_tenants' where email matches → tenant record
 * 3. Query Firestore 'managed_payments' where tenantEmail matches → payment history
 * 4. Query Firestore 'managed_announcements' → all announcements
 * 5. Populate dashboard cards and sections
 */

document.addEventListener('DOMContentLoaded', () => {
    // Wait for Firebase to be initialized
    const checkFirebase = setInterval(() => {
        if (window.auth && window.db) {
            clearInterval(checkFirebase);
            initTenantDashboard();
        }
    }, 100);

    // Timeout after 10 seconds
    setTimeout(() => clearInterval(checkFirebase), 10000);
});

function initTenantDashboard() {
    auth.onAuthStateChanged(async (user) => {
        if (!user) {
            console.warn('No user logged in. Redirecting to sign-in.');
            window.location.href = '../auth/sign-in.html';
            return;
        }

        const userEmail = user.email;
        if (!userEmail) {
            console.error('User has no email address.');
            showEmptyStates();
            return;
        }

        try {
            // Show loading states
            showLoadingStates();

            // Fetch tenant data and announcements first
            const [tenantData, announcements] = await Promise.all([
                fetchTenantData(userEmail),
                fetchAnnouncements()
            ]);

            // Then fetch payments using robust tenant matching
            const payments = await fetchPayments(userEmail, tenantData);

            // Populate the dashboard
            populateRoomNumber(tenantData);
            populatePaymentStatus(tenantData, payments);
            populateNextDue(tenantData, payments);
            populateRecentPayments(payments);
            populateAnnouncements(announcements);

        } catch (error) {
            console.error('Error loading tenant dashboard:', error);
            showEmptyStates();
        }
    });
}

// =============================================
// DATA FETCHING
// =============================================

/**
 * Fetch tenant record from Firestore by email match.
 * Returns the first tenant record whose email matches the logged-in user.
 */
async function fetchTenantData(email) {
    const snapshot = await db.collection('managed_tenants').get();
    if (snapshot.empty) {
        console.warn('No tenant record found for email:', email);
        return null;
    }

    const normalizedEmail = normalizeEmail(email);
    const tenants = snapshot.docs.map(doc => ({ ...doc.data(), _docId: doc.id }));
    const matched = tenants.filter(tenant => normalizeEmail(tenant.email) === normalizedEmail);

    if (matched.length === 0) {
        console.warn('No tenant record found for email:', email);
        return null;
    }

    // If duplicates exist, pick the newest record.
    matched.sort((a, b) => getRecordSortValue(b) - getRecordSortValue(a));
    return matched[0];
}

/**
 * Fetch payments from Firestore for this tenant's email.
 * Returns an array of payment objects sorted by date (newest first).
 */
async function fetchPayments(email, tenantData) {
    // No active managed tenant profile -> do not show stale/orphaned payments.
    if (!tenantData) return [];

    const snapshot = await db.collection('managed_payments').get();
    if (snapshot.empty) return [];

    const normalizedEmail = normalizeEmail(email);
    const tenantId = tenantData && tenantData.id != null ? String(tenantData.id).trim() : '';
    const tenantName = normalizeText(tenantData?.fullName);
    const tenantRoom = normalizeText(tenantData?.room);

    const payments = snapshot.docs
        .map(doc => doc.data())
        .filter(payment => {
            const byEmail = normalizedEmail && normalizeEmail(payment.tenantEmail) === normalizedEmail;
            const byTenantId = tenantId && String(payment.tenantId ?? '').trim() === tenantId;
            const byNameAndRoom = tenantName && tenantRoom &&
                normalizeText(payment.tenant) === tenantName &&
                normalizeText(payment.room) === tenantRoom;
            return Boolean(byEmail || byTenantId || byNameAndRoom);
        });

    // Sort newest first by payment date, then id.
    return payments.sort((a, b) => getPaymentSortValue(b) - getPaymentSortValue(a));
}

/**
 * Fetch all announcements from Firestore.
 * Returns an array of announcement objects sorted by newest first.
 */
async function fetchAnnouncements() {
    const snapshot = await db.collection('managed_announcements')
        .get();

    // Sort client-side by id descending (newest first)
    return snapshot.docs.map(doc => doc.data()).sort((a, b) => (b.id || 0) - (a.id || 0));
}

// =============================================
// DASHBOARD POPULATION
// =============================================

/**
 * Populate the Room Number stat card.
 */
function populateRoomNumber(tenantData) {
    const el = document.getElementById('tenantRoomNumber');
    if (!el) return;

    const roomValue = tenantData?.room ?? tenantData?.roomNumber ?? tenantData?.roomNo ?? '';
    if (roomValue) {
        el.textContent = roomValue;
    } else {
        el.textContent = 'Not Assigned';
    }
}

/**
 * Populate the Payment Status stat card.
 * Shows the tenant's current status and last payment date.
 */
function populatePaymentStatus(tenantData, payments) {
    const statusEl = document.getElementById('tenantPaymentStatus');
    const badgeEl = document.getElementById('tenantLastPayment');
    if (!statusEl) return;

    // Admin tenant status is authoritative for the dashboard payment status card.
    if (tenantData && tenantData.status) {
        statusEl.textContent = tenantData.status;
        if (badgeEl) {
            if (payments && payments.length > 0) {
                const latestPayment = payments[0];
                const lastDate = latestPayment.paidOn || latestPayment.dueDate;
                badgeEl.textContent = `Last Payment: ${formatDate(lastDate)}`;
            } else {
                badgeEl.textContent = 'Last Payment: N/A';
            }
        }
    } else if (payments && payments.length > 0) {
        const latestPayment = payments[0];
        statusEl.textContent = latestPayment.status || 'Paid';
        if (badgeEl) {
            const lastDate = latestPayment.paidOn || latestPayment.dueDate;
            badgeEl.textContent = `Last Payment: ${formatDate(lastDate)}`;
        }
    } else {
        statusEl.textContent = 'No Active Lease';
        if (badgeEl) {
            badgeEl.textContent = 'Last Payment: N/A';
        }
    }
}

/**
 * Populate the Next Due stat card.
 * Calculates next due from the last payment date + 1 month.
 */
function populateNextDue(tenantData, payments) {
    const dueEl = document.getElementById('tenantNextDue');
    const badgeEl = document.getElementById('tenantNextDueLastPayment');
    if (!dueEl) return;

    if (payments && payments.length > 0) {
        const latestPayment = payments[0];
        const lastDate = latestPayment.paidOn || latestPayment.dueDate;

        // Calculate next due: last payment date + 1 month
        const nextDueDate = calculateNextDue(lastDate);
        dueEl.textContent = formatDate(nextDueDate);

        if (badgeEl) {
            badgeEl.textContent = `Last Payment: ${formatDate(lastDate)}`;
        }
    } else if (tenantData && tenantData.checkin) {
        // If no payments, use check-in date + 1 month as first due
        const nextDueDate = calculateNextDue(tenantData.checkin);
        dueEl.textContent = formatDate(nextDueDate);
        if (badgeEl) {
            badgeEl.textContent = `Move-in: ${formatDate(tenantData.checkin)}`;
        }
    } else {
        dueEl.textContent = 'No Due Date';
        if (badgeEl) {
            badgeEl.textContent = 'Last Payment: N/A';
        }
    }
}

/**
 * Populate the Recent Payments list.
 * Shows up to 5 recent payments.
 */
function populateRecentPayments(payments) {
    const container = document.getElementById('recentPayments');
    if (!container) return;

    if (!payments || payments.length === 0) {
        container.innerHTML = `
            <div class="empty-state">
                <span class="empty-icon">💳</span>
                <p>No payments recorded yet.</p>
            </div>
        `;
        return;
    }

    // Show at most 5 recent payments
    const recentPayments = payments.slice(0, 5);

    container.innerHTML = recentPayments.map(payment => {
        const statusClass = (payment.status || '').toLowerCase();
        const isPositiveStatus = statusClass === 'paid' || statusClass === 'active';
        const amount = parseFloat(payment.amount || 0).toLocaleString('en-PH', {
            style: 'currency',
            currency: 'PHP'
        });
        const date = formatDate(payment.paidOn || payment.dueDate);
        const method = payment.method || 'Cash';

        return `
            <div class="payment-item">
                <div class="payment-item-left">
                    <div class="payment-item-icon ${statusClass}">
                        ${isPositiveStatus ? '✅' : payment.status === 'Pending' ? '⏳' : '⚠️'}
                    </div>
                    <div class="payment-item-details">
                        <span class="payment-item-type">${payment.type || 'Monthly Rent'}</span>
                        <span class="payment-item-date">${date} • ${method}</span>
                    </div>
                </div>
                <div class="payment-item-right">
                    <span class="payment-item-amount">${amount}</span>
                    <span class="payment-item-status ${statusClass}">${payment.status || 'Paid'}</span>
                </div>
            </div>
        `;
    }).join('');
}

/**
 * Populate the Announcements section.
 * Shows up to 5 recent announcements.
 */
function populateAnnouncements(announcements) {
    const container = document.getElementById('announcements');
    if (!container) return;

    if (!announcements || announcements.length === 0) {
        container.innerHTML = `
            <div class="empty-state">
                <span class="empty-icon">📢</span>
                <p>No announcements at this time.</p>
            </div>
        `;
        return;
    }

    // Show at most 5 recent announcements
    const recentAnnouncements = announcements.slice(0, 5);

    container.innerHTML = recentAnnouncements.map(ann => {
        const priorityClass = (ann.priority || '').toLowerCase();
        const typeClass = (ann.noticeType || '').toLowerCase();
        const date = formatDate(ann.scheduleDate || ann.timestamp);

        return `
            <div class="announcement-item ${priorityClass}">
                <div class="announcement-item-header">
                    <span class="announcement-type-badge ${typeClass}">${ann.noticeType || 'General'}</span>
                    <span class="announcement-date">${date}</span>
                </div>
                <h4 class="announcement-subject">${ann.subject || 'Announcement'}</h4>
                <p class="announcement-message">${ann.message || ''}</p>
            </div>
        `;
    }).join('');
}

// =============================================
// UTILITY FUNCTIONS
// =============================================

/**
 * Format a date string to a user-friendly format (MM/DD/YYYY).
 */
function formatDate(dateStr) {
    if (!dateStr) return 'N/A';

    try {
        const date = new Date(dateStr);
        if (isNaN(date.getTime())) return dateStr; // Return as-is if invalid

        const month = String(date.getMonth() + 1).padStart(2, '0');
        const day = String(date.getDate()).padStart(2, '0');
        const year = date.getFullYear();
        return `${month}/${day}/${year}`;
    } catch {
        return dateStr;
    }
}

/**
 * Calculate next due date: given date + 1 month.
 */
function calculateNextDue(dateStr) {
    if (!dateStr) return null;

    try {
        const date = new Date(dateStr);
        if (isNaN(date.getTime())) return null;

        date.setMonth(date.getMonth() + 1);
        return date.toISOString().split('T')[0];
    } catch {
        return null;
    }
}

function normalizeEmail(value) {
    return String(value || '').trim().toLowerCase();
}

function normalizeText(value) {
    return String(value || '').trim().toLowerCase();
}

function getRecordSortValue(record) {
    if (!record) return 0;

    if (record.updatedAt && typeof record.updatedAt.toMillis === 'function') {
        return record.updatedAt.toMillis();
    }

    if (record.createdAt && typeof record.createdAt.toMillis === 'function') {
        return record.createdAt.toMillis();
    }

    if (typeof record.id === 'number') return record.id;
    if (typeof record.id === 'string') {
        const parsedId = Number(record.id);
        if (!Number.isNaN(parsedId)) return parsedId;
    }

    return 0;
}

function getPaymentSortValue(payment) {
    if (!payment) return 0;

    const dateValue = payment.paidOn || payment.dueDate;
    const parsedDate = Date.parse(dateValue);
    if (!Number.isNaN(parsedDate)) return parsedDate;

    if (typeof payment.id === 'number') return payment.id;
    if (typeof payment.id === 'string') {
        const parsedId = Number(payment.id);
        if (!Number.isNaN(parsedId)) return parsedId;
    }

    return 0;
}

/**
 * Show loading states for all dashboard elements.
 */
function showLoadingStates() {
    const roomEl = document.getElementById('tenantRoomNumber');
    const statusEl = document.getElementById('tenantPaymentStatus');
    const dueEl = document.getElementById('tenantNextDue');
    const paymentsContainer = document.getElementById('recentPayments');
    const announcementsContainer = document.getElementById('announcements');

    if (roomEl) roomEl.textContent = '...';
    if (statusEl) statusEl.textContent = '...';
    if (dueEl) dueEl.textContent = '...';

    const loadingHtml = `
        <div class="loading-state">
            <div class="loading-spinner"></div>
            <p>Loading...</p>
        </div>
    `;

    if (paymentsContainer) paymentsContainer.innerHTML = loadingHtml;
    if (announcementsContainer) announcementsContainer.innerHTML = loadingHtml;
}

/**
 * Show empty states when no data is available or an error occurs.
 */
function showEmptyStates() {
    const roomEl = document.getElementById('tenantRoomNumber');
    const statusEl = document.getElementById('tenantPaymentStatus');
    const dueEl = document.getElementById('tenantNextDue');
    const lastPaymentEl = document.getElementById('tenantLastPayment');
    const lastPaymentDueEl = document.getElementById('tenantNextDueLastPayment');

    if (roomEl) roomEl.textContent = 'No Active Lease';
    if (statusEl) statusEl.textContent = 'No Active Lease';
    if (dueEl) dueEl.textContent = 'No Due Date';
    if (lastPaymentEl) lastPaymentEl.textContent = 'Last Payment: N/A';
    if (lastPaymentDueEl) lastPaymentDueEl.textContent = 'Last Payment: N/A';

    const paymentsContainer = document.getElementById('recentPayments');
    const announcementsContainer = document.getElementById('announcements');

    if (paymentsContainer) {
        paymentsContainer.innerHTML = `
            <div class="empty-state">
                <span class="empty-icon">💳</span>
                <p>No payments recorded yet.</p>
            </div>
        `;
    }

    if (announcementsContainer) {
        announcementsContainer.innerHTML = `
            <div class="empty-state">
                <span class="empty-icon">📢</span>
                <p>No announcements at this time.</p>
            </div>
        `;
    }
}
