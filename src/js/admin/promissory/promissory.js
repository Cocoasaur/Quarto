/**
 * Admin Promissory Requests module.
 */

const PROMISSORY_STORAGE_KEY = 'quarto_promissory_requests';

let allRequests = [];
let filteredRequests = [];
let activeRequestId = null;
let pendingActionConfirm = null;

function formatDate(dateString) {
    if (!dateString) return 'N/A';
    const date = new Date(dateString);
    if (Number.isNaN(date.getTime())) return 'N/A';
    return date.toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'short',
        day: 'numeric'
    });
}

function formatStatusLabel(status) {
    const labels = {
        pending: 'Pending Review',
        approved: 'Approved',
        rejected: 'Rejected'
    };
    return labels[status] || 'Pending Review';
}

function parseAmount(amountRaw) {
    if (!amountRaw) return 0;
    const normalized = String(amountRaw).replace(/[^\d.-]/g, '');
    const amount = Number(normalized);
    return Number.isFinite(amount) ? amount : 0;
}

function formatCurrency(amount) {
    return `₱${amount.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
}

function getStoredRequests() {
    try {
        const requests = JSON.parse(localStorage.getItem(PROMISSORY_STORAGE_KEY)) || [];
        return Array.isArray(requests) ? requests : [];
    } catch (error) {
        console.error('Failed to parse promissory requests from storage.', error);
        return [];
    }
}

function saveRequests(requests) {
    localStorage.setItem(PROMISSORY_STORAGE_KEY, JSON.stringify(requests));
}

function loadRequests() {
    const normalizedRequests = getStoredRequests().map((request, index) => ({
        ...request,
        id: request.id || `PR-LEGACY-${request.timestamp || 'old'}-${index}`,
        status: request.status || 'pending'
    }));

    allRequests = normalizedRequests
        .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

    saveRequests(allRequests);
}

function updateStats() {
    const pending = allRequests.filter(request => request.status === 'pending').length;
    const approved = allRequests.filter(request => request.status === 'approved').length;
    const rejected = allRequests.filter(request => request.status === 'rejected').length;

    const totalAmount = allRequests.reduce((sum, request) => {
        if (request.status !== 'approved') return sum;
        return sum + parseAmount(request.dueAmount);
    }, 0);

    const pendingEl = document.getElementById('pendingCount');
    const approvedEl = document.getElementById('approvedCount');
    const rejectedEl = document.getElementById('rejectedCount');
    const totalAmountEl = document.getElementById('totalAmount');

    if (pendingEl) pendingEl.textContent = pending;
    if (approvedEl) approvedEl.textContent = approved;
    if (rejectedEl) rejectedEl.textContent = rejected;
    if (totalAmountEl) totalAmountEl.textContent = formatCurrency(totalAmount);
}

function createRequestCard(request) {
    return `
        <article class="admin-request-card" data-request-id="${request.id}">
            <div class="tenant-pill">${(request.tenantName || 'T').charAt(0).toUpperCase()}</div>

            <div class="admin-request-main">
                <h3 class="tenant-name">${request.tenantName || 'Unknown Tenant'}</h3>
                <p class="tenant-email">${request.tenantEmail || 'N/A'}</p>
            </div>

            <div class="admin-request-meta">
                <p><span>Room:</span> ${request.roomNumber || 'N/A'}</p>
                <p><span>Submitted:</span> ${formatDate(request.timestamp)}</p>
            </div>

            <div class="admin-request-status-wrap">
                <span class="request-status ${request.status}">${formatStatusLabel(request.status)}</span>
            </div>

            <div class="admin-request-actions">
                <button type="button" class="btn-view-details" data-action="view-details" data-request-id="${request.id}">View Full Details</button>
                <button type="button" class="btn-admin-delete" data-action="delete-request" data-request-id="${request.id}">Delete</button>
            </div>
        </article>
    `;
}

function renderRequests() {
    const list = document.getElementById('adminPromissoryList');
    const empty = document.getElementById('adminPromissoryEmpty');
    const container = document.querySelector('.promissory-requests-container');

    if (!list || !empty || !container) return;

    if (filteredRequests.length === 0) {
        list.innerHTML = '';
        empty.style.display = 'block';
        container.classList.remove('has-content');
        return;
    }

    list.innerHTML = filteredRequests.map(createRequestCard).join('');
    empty.style.display = 'none';
    container.classList.add('has-content');
}

function applyFilters() {
    const query = (document.getElementById('searchRequests')?.value || '').trim().toLowerCase();
    const statusFilter = document.getElementById('filterStatus')?.value || 'all';

    filteredRequests = allRequests.filter((request) => {
        const matchesStatus = statusFilter === 'all' || request.status === statusFilter;

        if (!matchesStatus) return false;

        if (!query) return true;

        const haystack = [
            request.tenantName,
            request.tenantEmail,
            request.roomNumber
        ].join(' ').toLowerCase();

        return haystack.includes(query);
    });

    renderRequests();
}

function getRequestById(requestId) {
    return allRequests.find(request => request.id === requestId);
}

function openDetailsModal(requestId) {
    const request = getRequestById(requestId);
    const modal = document.getElementById('adminRequestDetailsModal');
    if (!request || !modal) return;

    activeRequestId = requestId;

    document.getElementById('adminModalTenantName').textContent = request.tenantName || 'Unknown Tenant';
    document.getElementById('adminModalTenantEmail').textContent = request.tenantEmail || 'N/A';

    const statusEl = document.getElementById('adminModalStatus');
    statusEl.textContent = formatStatusLabel(request.status);
    statusEl.className = `request-status ${request.status}`;

    document.getElementById('adminModalRoom').textContent = request.roomNumber || 'N/A';
    document.getElementById('adminModalContact').textContent = request.contactNumber || 'N/A';
    document.getElementById('adminModalAmount').textContent = request.dueAmount || 'N/A';
    document.getElementById('adminModalReason').textContent = request.reasonCategoryLabel || request.reasonCategory || 'N/A';
    document.getElementById('adminModalOriginalDue').textContent = formatDate(request.originalDueDate);
    document.getElementById('adminModalProposedDate').textContent = formatDate(request.proposedDate);
    document.getElementById('adminModalExplanation').textContent = request.explanation || 'N/A';
    document.getElementById('adminModalSubmittedOn').textContent = `Submitted on ${formatDate(request.timestamp)}`;

    const rejectBtn = document.getElementById('adminModalRejectBtn');
    const approveBtn = document.getElementById('adminModalApproveBtn');

    if (request.status === 'approved') {
        approveBtn.disabled = true;
        rejectBtn.disabled = false;
    } else if (request.status === 'rejected') {
        rejectBtn.disabled = true;
        approveBtn.disabled = false;
    } else {
        rejectBtn.disabled = false;
        approveBtn.disabled = false;
    }

    modal.classList.add('active');
    document.body.classList.add('modal-open');
}

function closeDetailsModal() {
    const modal = document.getElementById('adminRequestDetailsModal');
    if (!modal) return;

    activeRequestId = null;
    modal.classList.remove('active');
    document.body.classList.remove('modal-open');
}

function updateRequestStatus(nextStatus) {
    if (!activeRequestId) return;

    const requestIndex = allRequests.findIndex(request => request.id === activeRequestId);
    if (requestIndex < 0) return;

    allRequests[requestIndex] = {
        ...allRequests[requestIndex],
        status: nextStatus,
        reviewedAt: new Date().toISOString()
    };

    saveRequests(allRequests);
    updateStats();
    applyFilters();
    openDetailsModal(activeRequestId);
}

function deleteRequest(requestId) {
    const requestIndex = allRequests.findIndex(request => request.id === requestId);
    if (requestIndex < 0) return;

    allRequests.splice(requestIndex, 1);
    saveRequests(allRequests);
    updateStats();
    applyFilters();

    if (activeRequestId === requestId) {
        closeDetailsModal();
    }
}

function openActionConfirmModal({ title, message, confirmText, onConfirm }) {
    const modal = document.getElementById('adminActionConfirmModal');
    if (!modal) {
        // Safe fallback for environments with stale HTML.
        onConfirm();
        return;
    }

    pendingActionConfirm = onConfirm;

    const titleEl = document.getElementById('adminConfirmTitle');
    const messageEl = document.getElementById('adminConfirmMessage');
    const confirmBtn = document.getElementById('adminConfirmSubmitBtn');

    if (titleEl) titleEl.textContent = title;
    if (messageEl) messageEl.textContent = message;
    if (confirmBtn) confirmBtn.textContent = confirmText;

    modal.classList.add('active');
    document.body.classList.add('modal-open');
}

function closeActionConfirmModal() {
    const modal = document.getElementById('adminActionConfirmModal');
    if (!modal) return;

    pendingActionConfirm = null;
    modal.classList.remove('active');
    document.body.classList.remove('modal-open');
}

function finalizeActionConfirm() {
    if (typeof pendingActionConfirm === 'function') {
        pendingActionConfirm();
    }
    closeActionConfirmModal();
}

function refreshRequestsFromStorage() {
    const previousActiveRequestId = activeRequestId;
    loadRequests();
    updateStats();
    applyFilters();

    if (!previousActiveRequestId) return;

    const stillExists = getRequestById(previousActiveRequestId);
    if (stillExists) {
        openDetailsModal(previousActiveRequestId);
    } else {
        closeDetailsModal();
    }
}

function bindEvents() {
    const list = document.getElementById('adminPromissoryList');
    if (list) {
        list.addEventListener('click', (event) => {
            const button = event.target.closest('[data-action="view-details"]');
            if (button) {
                openDetailsModal(button.dataset.requestId);
                return;
            }

            const deleteButton = event.target.closest('[data-action="delete-request"]');
            if (deleteButton) {
                const requestId = deleteButton.dataset.requestId;
                openActionConfirmModal({
                    title: 'Delete Request',
                    message: 'This will permanently remove the promissory request record. Continue?',
                    confirmText: 'Delete Request',
                    onConfirm: () => deleteRequest(requestId)
                });
            }
        });
    }

    const searchInput = document.getElementById('searchRequests');
    const statusSelect = document.getElementById('filterStatus');

    if (searchInput) searchInput.addEventListener('input', applyFilters);
    if (statusSelect) statusSelect.addEventListener('change', applyFilters);

    const closeBtn = document.getElementById('adminModalCloseBtn');
    const xBtn = document.getElementById('adminModalXBtn');
    const rejectBtn = document.getElementById('adminModalRejectBtn');
    const approveBtn = document.getElementById('adminModalApproveBtn');
    const deleteBtn = document.getElementById('adminModalDeleteBtn');
    const overlay = document.getElementById('adminRequestDetailsModal');
    const confirmOverlay = document.getElementById('adminActionConfirmModal');
    const confirmCancelBtn = document.getElementById('adminConfirmCancelBtn');
    const confirmSubmitBtn = document.getElementById('adminConfirmSubmitBtn');
    const confirmXBtn = document.getElementById('adminConfirmXBtn');

    if (closeBtn) closeBtn.addEventListener('click', closeDetailsModal);
    if (xBtn) xBtn.addEventListener('click', closeDetailsModal);
    if (rejectBtn) {
        rejectBtn.addEventListener('click', () => {
            const requestId = activeRequestId;
            if (!requestId) return;
            openActionConfirmModal({
                title: 'Reject Request',
                message: 'Are you sure you want to reject this promissory request?',
                confirmText: 'Reject',
                onConfirm: () => {
                    activeRequestId = requestId;
                    updateRequestStatus('rejected');
                }
            });
        });
    }
    if (approveBtn) {
        approveBtn.addEventListener('click', () => {
            const requestId = activeRequestId;
            if (!requestId) return;
            openActionConfirmModal({
                title: 'Approve Request',
                message: 'Are you sure you want to approve this promissory request?',
                confirmText: 'Approve',
                onConfirm: () => {
                    activeRequestId = requestId;
                    updateRequestStatus('approved');
                }
            });
        });
    }
    if (deleteBtn) {
        deleteBtn.addEventListener('click', () => {
            const requestId = activeRequestId;
            if (!requestId) return;
            openActionConfirmModal({
                title: 'Delete Request',
                message: 'This will permanently remove this request. Continue?',
                confirmText: 'Delete Request',
                onConfirm: () => deleteRequest(requestId)
            });
        });
    }

    if (overlay) {
        overlay.addEventListener('click', (event) => {
            if (event.target === overlay) {
                closeDetailsModal();
            }
        });
    }
    if (confirmCancelBtn) confirmCancelBtn.addEventListener('click', closeActionConfirmModal);
    if (confirmXBtn) confirmXBtn.addEventListener('click', closeActionConfirmModal);
    if (confirmSubmitBtn) confirmSubmitBtn.addEventListener('click', finalizeActionConfirm);
    if (confirmOverlay) {
        confirmOverlay.addEventListener('click', (event) => {
            if (event.target === confirmOverlay) {
                closeActionConfirmModal();
            }
        });
    }

    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && activeRequestId) {
            closeDetailsModal();
        }
        if (event.key === 'Escape' && pendingActionConfirm) {
            closeActionConfirmModal();
        }
    });
}

function init() {
    loadRequests();
    filteredRequests = [...allRequests];
    updateStats();
    renderRequests();
    bindEvents();

    window.addEventListener('storage', (event) => {
        if (event.key === PROMISSORY_STORAGE_KEY) {
            refreshRequestsFromStorage();
        }
    });

    window.addEventListener('focus', refreshRequestsFromStorage);
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
            refreshRequestsFromStorage();
        }
    });
}

document.addEventListener('DOMContentLoaded', init);
