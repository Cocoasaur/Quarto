/**
 * Promissory Request - Tenant submit + request history view.
 */

const PROMISSORY_STORAGE_KEY = 'quarto_promissory_requests';
const CONTACT_LOCAL_DIGITS = 10;

let submittedRequests = [];
let activeRequestId = null;
let pendingRequestData = null;
let isSubmitConfirmOpen = false;

function normalizeText(value) {
    return String(value || '').trim().toLowerCase();
}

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

function getCurrentUserInfo() {
    const fallback = {
        fullName: 'Tenant',
        email: 'N/A'
    };

    try {
        const cachedUser = JSON.parse(localStorage.getItem('quartoUserParams'));
        if (!cachedUser) return fallback;

        return {
            fullName: cachedUser.fullName || fallback.fullName,
            email: cachedUser.email || fallback.email
        };
    } catch (error) {
        console.error('Failed to parse cached user profile.', error);
        return fallback;
    }
}

function setRoomInputValue(roomValue) {
    const roomInput = document.getElementById('roomNumber');
    if (!roomInput) return;

    roomInput.value = roomValue || '';
    roomInput.readOnly = true;
}

function getRoomFromLocalTenantCache() {
    const roomInput = document.getElementById('roomNumber');
    if (!roomInput) return '';

    try {
        const tenants = JSON.parse(localStorage.getItem('quarto_tenants')) || [];
        if (!Array.isArray(tenants) || tenants.length === 0) return '';

        const user = getCurrentUserInfo();
        const email = normalizeText(user.email);
        const fullName = normalizeText(user.fullName);

        const matched = tenants.find((tenant) => {
            const sameEmail = email && normalizeText(tenant.email) === email;
            const sameName = fullName && normalizeText(tenant.fullName) === fullName;
            return sameEmail || sameName;
        });

        return matched?.room || matched?.roomNumber || matched?.roomNo || '';
    } catch (error) {
        console.error('Failed to resolve tenant room from local cache.', error);
        return '';
    }
}

async function getRoomFromFirestore() {
    if (!window.auth || !window.db) return '';

    const user = window.auth.currentUser;
    if (!user || !user.email) return '';

    try {
        const snapshot = await window.db.collection('managed_tenants').get();
        if (snapshot.empty) return '';

        const email = normalizeText(user.email);
        const tenants = snapshot.docs.map(doc => doc.data());
        const matched = tenants.find(tenant => normalizeText(tenant.email) === email);

        return matched?.room || matched?.roomNumber || matched?.roomNo || '';
    } catch (error) {
        console.error('Failed to resolve tenant room from Firestore.', error);
        return '';
    }
}

async function initAutoFillRoomNumber() {
    const roomInput = document.getElementById('roomNumber');
    if (!roomInput) return;

    setRoomInputValue('');

    // Fast fallback first.
    const cachedRoom = getRoomFromLocalTenantCache();
    if (cachedRoom) {
        setRoomInputValue(cachedRoom);
    }

    // Prefer managed tenant record from Firestore when available.
    const firestoreRoom = await getRoomFromFirestore();
    if (firestoreRoom) {
        setRoomInputValue(firestoreRoom);
    }

    // Handle delayed auth initialization.
    if (window.auth) {
        window.auth.onAuthStateChanged(async (user) => {
            if (!user) return;
            const latestRoom = await getRoomFromFirestore();
            if (latestRoom) {
                setRoomInputValue(latestRoom);
            }
        });
    }
}

function extractLocalContactDigits(rawValue) {
    const digits = String(rawValue || '').replace(/\D/g, '');
    if (!digits) return '';

    if (digits.startsWith('63')) {
        return digits.slice(2, 2 + CONTACT_LOCAL_DIGITS);
    }

    if (digits.startsWith('0')) {
        return digits.slice(1, 1 + CONTACT_LOCAL_DIGITS);
    }

    return digits.slice(0, CONTACT_LOCAL_DIGITS);
}

function formatContactNumber(localDigits) {
    if (!localDigits) return '';

    const part1 = localDigits.slice(0, 3);
    const part2 = localDigits.slice(3, 6);
    const part3 = localDigits.slice(6, 10);

    if (localDigits.length <= 3) return `+63-${part1}`;
    if (localDigits.length <= 6) return `+63-${part1}-${part2}`;
    return `+63-${part1}-${part2}-${part3}`;
}

function isValidContactNumber(value) {
    const localDigits = extractLocalContactDigits(value);
    return localDigits.length === CONTACT_LOCAL_DIGITS;
}

function initContactNumberInput() {
    const contactInput = document.getElementById('contactNumber');
    if (!contactInput) return;

    contactInput.addEventListener('keydown', (event) => {
        const allowedControlKeys = [
            'Backspace', 'Delete', 'Tab', 'Enter', 'ArrowLeft', 'ArrowRight', 'Home', 'End'
        ];

        if (allowedControlKeys.includes(event.key)) return;
        if (event.ctrlKey || event.metaKey) return;
        if (/^\d$/.test(event.key)) return;

        event.preventDefault();
    });

    contactInput.addEventListener('input', () => {
        const localDigits = extractLocalContactDigits(contactInput.value);
        contactInput.value = formatContactNumber(localDigits);
    });

    contactInput.addEventListener('paste', (event) => {
        event.preventDefault();
        const pastedText = event.clipboardData?.getData('text') || '';
        const localDigits = extractLocalContactDigits(pastedText);
        contactInput.value = formatContactNumber(localDigits);
    });
}

function switchPromissoryTab(tabName, evt) {
    const tabContents = document.querySelectorAll('.tab-content');
    tabContents.forEach(content => content.classList.remove('active'));

    const tabButtons = document.querySelectorAll('.tab-btn');
    tabButtons.forEach(button => button.classList.remove('active'));

    const selectedTab = document.getElementById(`${tabName}-tab`);
    if (selectedTab) {
        selectedTab.classList.add('active');
    }

    if (evt && evt.currentTarget) {
        evt.currentTarget.classList.add('active');
    }

    if (tabName === 'my-requests') {
        loadRequests();
        renderRequests();
    }
}

function resetForm() {
    const form = document.getElementById('promissoryForm');
    if (form) {
        form.reset();
    }
    initAutoFillRoomNumber();
}

function updateRequestCount() {
    const badge = document.getElementById('ticketCount');
    if (badge) {
        badge.textContent = submittedRequests.length;
    }
}

function loadRequests() {
    const normalizedRequests = getStoredRequests().map((request, index) => ({
        ...request,
        id: request.id || `PR-LEGACY-${request.timestamp || 'old'}-${index}`,
        status: request.status || 'pending'
    }));

    submittedRequests = normalizedRequests
        .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

    saveRequests(submittedRequests);
}

function createRequestCard(request) {
    return `
        <article class="request-card" data-request-id="${request.id}">
            <div class="request-card-main">
                <h3 class="request-title">Promissory Request</h3>
                <p class="request-date">Submitted ${formatDate(request.timestamp)}</p>
                <p class="request-meta"><strong>Amount:</strong> ${request.dueAmount || 'N/A'}</p>
            </div>
            <div class="request-card-side">
                <span class="request-status ${request.status}">${formatStatusLabel(request.status)}</span>
                <button type="button" class="btn-view-details" data-action="view-details" data-request-id="${request.id}">
                    View Full Details
                </button>
            </div>
        </article>
    `;
}

function renderRequests() {
    const requestsList = document.getElementById('requestsList');
    if (!requestsList) return;

    if (submittedRequests.length === 0) {
        requestsList.innerHTML = '<p class="empty-state">No promissory note requests submitted yet.</p>';
        return;
    }

    requestsList.innerHTML = submittedRequests.map(createRequestCard).join('');
}

function getRequestById(requestId) {
    return submittedRequests.find(request => request.id === requestId);
}

function openDetailsModal(requestId) {
    const request = getRequestById(requestId);
    const modal = document.getElementById('tenantRequestDetailsModal');
    if (!request || !modal) return;

    activeRequestId = requestId;

    document.getElementById('tenantModalStatus').textContent = formatStatusLabel(request.status);
    document.getElementById('tenantModalStatus').className = `request-status ${request.status}`;
    document.getElementById('tenantModalAmount').textContent = request.dueAmount || 'N/A';
    document.getElementById('tenantModalRoom').textContent = request.roomNumber || 'N/A';
    document.getElementById('tenantModalContact').textContent = request.contactNumber || 'N/A';
    document.getElementById('tenantModalReason').textContent = request.reasonCategoryLabel || request.reasonCategory || 'N/A';
    document.getElementById('tenantModalOriginalDue').textContent = formatDate(request.originalDueDate);
    document.getElementById('tenantModalProposedDate').textContent = formatDate(request.proposedDate);
    document.getElementById('tenantModalExplanation').textContent = request.explanation || 'N/A';
    document.getElementById('tenantModalSubmittedOn').textContent = `Submitted on ${formatDate(request.timestamp)}`;

    modal.classList.add('active');
    document.body.classList.add('modal-open');
}

function closeDetailsModal() {
    const modal = document.getElementById('tenantRequestDetailsModal');
    if (!modal) return;

    activeRequestId = null;
    modal.classList.remove('active');
    document.body.classList.remove('modal-open');
}

function openSubmitConfirmModal(requestData) {
    const modal = document.getElementById('submitConfirmModal');
    if (!modal) {
        // Safety fallback: don't block submission if modal markup is missing.
        pendingRequestData = requestData;
        finalizePromissorySubmission();
        return;
    }

    pendingRequestData = requestData;
    isSubmitConfirmOpen = true;

    const titleEl = document.getElementById('submitConfirmTitle');
    const messageEl = document.getElementById('submitConfirmMessage');
    const submitBtn = document.getElementById('submitConfirmSubmitBtn');
    const amountEl = document.getElementById('confirmAmount');
    const proposedEl = document.getElementById('confirmProposedDate');
    const roomEl = document.getElementById('confirmRoom');

    if (titleEl) titleEl.textContent = 'Confirm Submission';
    if (messageEl) {
        messageEl.textContent = 'You are about to submit this promissory request. Please confirm before proceeding.';
    }
    if (submitBtn) submitBtn.textContent = 'Confirm Submit';
    if (amountEl) amountEl.textContent = requestData.dueAmount || 'N/A';
    if (proposedEl) proposedEl.textContent = formatDate(requestData.proposedDate);
    if (roomEl) roomEl.textContent = requestData.roomNumber || 'N/A';

    modal.classList.add('active');
    document.body.classList.add('modal-open');
}

function closeSubmitConfirmModal() {
    const modal = document.getElementById('submitConfirmModal');
    if (!modal) return;

    isSubmitConfirmOpen = false;
    pendingRequestData = null;
    modal.classList.remove('active');
    document.body.classList.remove('modal-open');
}

function finalizePromissorySubmission() {
    if (!pendingRequestData) return;

    const requests = getStoredRequests();
    requests.push(pendingRequestData);
    saveRequests(requests);

    loadRequests();
    updateRequestCount();
    renderRequests();

    resetForm();
    closeSubmitConfirmModal();

    const myRequestsBtn = document.getElementById('myRequestsTabBtn');
    if (myRequestsBtn) {
        myRequestsBtn.click();
    }
}

function handleSubmit(e) {
    e.preventDefault();

    const dueAmount = document.getElementById('dueAmount').value.trim();
    const originalDueDate = document.getElementById('originalDueDate').value;
    const roomNumber = document.getElementById('roomNumber').value.trim();
    const proposedDate = document.getElementById('proposedDate').value;
    const reasonCategory = document.getElementById('reasonCategory').value;
    const reasonCategoryLabel = document.querySelector('#reasonCategory option:checked')?.textContent || reasonCategory;
    const explanation = document.getElementById('explanation').value.trim();
    const contactNumberInput = document.getElementById('contactNumber').value.trim();
    const contactLocalDigits = extractLocalContactDigits(contactNumberInput);
    const contactNumber = formatContactNumber(contactLocalDigits);
    const agreeTerms = document.getElementById('agreeTerms').checked;

    if (!dueAmount || !originalDueDate || !roomNumber || !proposedDate || !reasonCategory || !explanation || !contactNumber || !agreeTerms) {
        alert('Please fill in all required fields and agree to the terms.');
        return;
    }

    if (!roomNumber) {
        alert('Room number is not assigned yet. Please contact your administrator.');
        return;
    }

    if (!isValidContactNumber(contactNumber)) {
        alert('Please enter a valid contact number with exactly 10 digits after +63 (e.g., +63-912-345-6789).');
        return;
    }

    const proposedDateObj = new Date(proposedDate);
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    if (proposedDateObj <= today) {
        alert('Proposed payment date must be in the future.');
        return;
    }

    const user = getCurrentUserInfo();
    const requestData = {
        id: `PR-${Date.now()}`,
        tenantName: user.fullName,
        tenantEmail: user.email,
        dueAmount,
        originalDueDate,
        roomNumber,
        proposedDate,
        reasonCategory,
        reasonCategoryLabel,
        explanation,
        contactNumber,
        status: 'pending',
        timestamp: new Date().toISOString(),
        updatedAt: new Date().toISOString()
    };

    openSubmitConfirmModal(requestData);
}

function bindEvents() {
    const promissoryForm = document.getElementById('promissoryForm');
    if (promissoryForm) {
        promissoryForm.addEventListener('submit', handleSubmit);
    }

    const requestsList = document.getElementById('requestsList');
    if (requestsList) {
        requestsList.addEventListener('click', (event) => {
            const viewBtn = event.target.closest('[data-action="view-details"]');
            if (!viewBtn) return;
            openDetailsModal(viewBtn.dataset.requestId);
        });
    }

    const closeBtn = document.getElementById('tenantModalCloseBtn');
    const xBtn = document.getElementById('tenantModalXBtn');
    const overlay = document.getElementById('tenantRequestDetailsModal');
    const confirmOverlay = document.getElementById('submitConfirmModal');
    const confirmCancelBtn = document.getElementById('submitConfirmCancelBtn');
    const confirmSubmitBtn = document.getElementById('submitConfirmSubmitBtn');
    const confirmXBtn = document.getElementById('submitConfirmXBtn');

    if (closeBtn) closeBtn.addEventListener('click', closeDetailsModal);
    if (xBtn) xBtn.addEventListener('click', closeDetailsModal);
    if (overlay) {
        overlay.addEventListener('click', (event) => {
            if (event.target === overlay) {
                closeDetailsModal();
            }
        });
    }
    if (confirmCancelBtn) confirmCancelBtn.addEventListener('click', closeSubmitConfirmModal);
    if (confirmXBtn) confirmXBtn.addEventListener('click', closeSubmitConfirmModal);
    if (confirmSubmitBtn) confirmSubmitBtn.addEventListener('click', finalizePromissorySubmission);
    if (confirmOverlay) {
        confirmOverlay.addEventListener('click', (event) => {
            if (event.target === confirmOverlay) {
                closeSubmitConfirmModal();
            }
        });
    }

    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && activeRequestId) {
            closeDetailsModal();
        }
        if (event.key === 'Escape' && isSubmitConfirmOpen) {
            closeSubmitConfirmModal();
        }
    });
}

document.addEventListener('DOMContentLoaded', function () {
    loadRequests();
    updateRequestCount();
    renderRequests();
    bindEvents();
    initAutoFillRoomNumber();
    initContactNumberInput();

    const firstTabButton = document.getElementById('submitTabBtn');
    const firstTabContent = document.getElementById('submit-tab');
    if (firstTabButton && firstTabContent) {
        firstTabButton.classList.add('active');
        firstTabContent.classList.add('active');
    }
});

window.switchPromissoryTab = switchPromissoryTab;
window.resetForm = resetForm;
