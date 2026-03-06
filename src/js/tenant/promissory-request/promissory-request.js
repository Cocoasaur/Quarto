/**
 * TENANT Promissory Request (LocalStorage)
 * - Submit request to localStorage: quarto_promissory_requests
 * - My Requests: list cards where tenantID == auth.uid
 * - View Details modal
 * - Cancel updates localStorage cancellation flag (no delete)
 */

const PROMISSORY_STORAGE_KEY = "quarto_promissory_requests";
const PROMISSORY_REFRESH_INTERVAL_MS = 3000;

let myRequests = [];
let activeRequestId = null;
let activeTenantId = null;
let promissoryRefreshInterval = null;
let myRequestsDateFilter = { from: "", to: "" };

/* -----------------------
   Helpers
----------------------- */

function safeText(v, fallback = "N/A") {
  const s = String(v ?? "").trim();
  return s ? s : fallback;
}

function parseJSONArray(rawValue) {
  if (!rawValue) return [];

  try {
    const parsed = JSON.parse(rawValue);
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    console.warn("Failed to parse JSON array from localStorage:", error);
    return [];
  }
}

function formatDateFromAny(value) {
  if (!value) return "N/A";

  if (typeof value === "object" && value !== null && typeof value.toDate === "function") {
    const d = value.toDate();
    return Number.isNaN(d.getTime()) ? "N/A" : d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
  }

  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "N/A" : d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

function normalizeStatus(s) {
  return String(s || "pending").toLowerCase();
}

function getSortableTimestamp(value) {
  if (!value) return 0;

  if (typeof value === "object" && value !== null && typeof value.toDate === "function") {
    const d = value.toDate();
    return Number.isNaN(d.getTime()) ? 0 : d.getTime();
  }

  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? 0 : d.getTime();
}

function parseDateInputToTimestamp(dateValue, endOfDay = false) {
  if (!dateValue) return null;

  const d = new Date(`${dateValue}T00:00:00`);
  if (Number.isNaN(d.getTime())) return null;

  if (endOfDay) d.setHours(23, 59, 59, 999);
  return d.getTime();
}

function isDateRangeInvalid() {
  if (!myRequestsDateFilter.from || !myRequestsDateFilter.to) return false;

  const fromTs = parseDateInputToTimestamp(myRequestsDateFilter.from);
  const toTs = parseDateInputToTimestamp(myRequestsDateFilter.to, true);
  if (fromTs === null || toTs === null) return false;

  return fromTs > toTs;
}

function formatDateFilterRangeLabel() {
  const from = myRequestsDateFilter.from ? formatDateFromAny(myRequestsDateFilter.from) : "";
  const to = myRequestsDateFilter.to ? formatDateFromAny(myRequestsDateFilter.to) : "";

  if (from && to) return `from ${from} to ${to}`;
  if (from) return `from ${from}`;
  if (to) return `up to ${to}`;
  return "";
}

function normalizeReasonCategoryForStorage(reasonRaw) {
  const key = String(reasonRaw || "").trim().toLowerCase();
  const labels = {
    financial: "Financial Difficulty",
    medical: "Medical Emergency",
    family: "Family Emergency",
    employment: "Employment Issue",
    other: "Other",
    "financial difficulty": "Financial Difficulty",
    "medical emergency": "Medical Emergency",
    "family emergency": "Family Emergency",
    "employment issue": "Employment Issue",
  };

  return labels[key] || "";
}

function getPromissoryReadKey(noteId) {
  return `quarto_promissory_read_${noteId}`;
}

function getPromissoryCancelledKey(noteId) {
  return `quarto_promissory_cancelled_${noteId}`;
}

function isStorageFlagTrue(storageKey) {
  const raw = localStorage.getItem(storageKey);
  return raw === "true";
}

function isPromissoryRead(noteId) {
  return isStorageFlagTrue(getPromissoryReadKey(noteId));
}

function isPromissoryCancelled(noteId) {
  return isStorageFlagTrue(getPromissoryCancelledKey(noteId));
}

function getEffectivePromissoryStatus(request) {
  if (isPromissoryCancelled(request.id)) return "cancelled";
  return normalizeStatus(request.status);
}

function getAllPromissoryFromStorage() {
  return parseJSONArray(localStorage.getItem(PROMISSORY_STORAGE_KEY));
}

function setAllPromissoryToStorage(requests) {
  localStorage.setItem(PROMISSORY_STORAGE_KEY, JSON.stringify(requests));
}

function generateRecordId(prefix) {
  if (window.crypto && typeof window.crypto.randomUUID === "function") {
    return window.crypto.randomUUID();
  }

  return `${prefix}_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
}

function refreshMyRequestsFromStorage() {
  if (!activeTenantId) {
    myRequests = [];
    updateMyRequestBadge();
    renderMyRequests();
    if (activeRequestId) closeTenantDetailsModal();
    return;
  }

  myRequests = getAllPromissoryFromStorage()
    .filter((request) => String(request.tenantID || "") === String(activeTenantId))
    .sort((a, b) => getSortableTimestamp(b.createdAt || b.timestamp) - getSortableTimestamp(a.createdAt || a.timestamp));

  updateMyRequestBadge();
  renderMyRequests();

  if (!activeRequestId) return;

  const activeRequest = myRequests.find((request) => String(request.id) === String(activeRequestId));
  if (!activeRequest) {
    closeTenantDetailsModal();
    return;
  }

  updateTenantRequestModal(activeRequest);
}

function shouldRefreshForStorageKey(storageKey) {
  if (!storageKey) return false;
  return (
    storageKey === PROMISSORY_STORAGE_KEY
    || storageKey.startsWith("quarto_promissory_read_")
    || storageKey.startsWith("quarto_promissory_cancelled_")
  );
}

function getFilteredMyRequests() {
  const hasFrom = Boolean(myRequestsDateFilter.from);
  const hasTo = Boolean(myRequestsDateFilter.to);

  if (!hasFrom && !hasTo) return myRequests;

  const fromTs = hasFrom ? parseDateInputToTimestamp(myRequestsDateFilter.from) : null;
  const toTs = hasTo ? parseDateInputToTimestamp(myRequestsDateFilter.to, true) : null;

  return myRequests.filter((request) => {
    const submittedTs = getSortableTimestamp(request.createdAt || request.timestamp);
    if (!submittedTs) return false;

    if (fromTs !== null && submittedTs < fromTs) return false;
    if (toTs !== null && submittedTs > toTs) return false;
    return true;
  });
}

/* -----------------------
   Tabs
----------------------- */

function switchPromissoryTab(tabName, evt) {
  document.querySelectorAll(".tab-content").forEach((c) => c.classList.remove("active"));
  document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));

  const selectedTab = document.getElementById(`${tabName}-tab`);
  if (!selectedTab) {
    console.error("Tab not found:", `${tabName}-tab`);
    return;
  }
  selectedTab.classList.add("active");

  if (evt?.currentTarget) evt.currentTarget.classList.add("active");

  if (tabName === "my-requests") {
    refreshMyRequestsFromStorage();
  }
}
window.switchPromissoryTab = switchPromissoryTab;

/* -----------------------
   Contact input (simple)
----------------------- */

function initContactNumberInput() {
  const input = document.getElementById("contactNumber");
  if (!input) return;

  input.addEventListener("input", () => {
    const raw = input.value.replace(/[^\d+]/g, "");
    input.value = raw;
  });
}

/* -----------------------
   UI: badge + render cards
----------------------- */

function updateMyRequestBadge() {
  const badge = document.getElementById("ticketCount");
  if (badge) badge.textContent = String(myRequests.length);
}

function renderMyRequests() {
  const list = document.getElementById("requestsList");
  if (!list) return;

  if (!Array.isArray(myRequests) || myRequests.length === 0) {
    list.innerHTML = `<p class="empty-state">No promissory note requests submitted yet.</p>`;
    return;
  }

  if (isDateRangeInvalid()) {
    list.innerHTML = `<p class="empty-state">Invalid date range. "From Date" must be earlier than or equal to "To Date".</p>`;
    return;
  }

  const requestsToRender = getFilteredMyRequests();

  if (requestsToRender.length === 0) {
    const rangeLabel = formatDateFilterRangeLabel();
    list.innerHTML = `<p class="empty-state">No promissory requests found ${rangeLabel ? `${rangeLabel}.` : "for the selected date."}</p>`;
    return;
  }

  list.innerHTML = requestsToRender
    .map((request) => {
      const status = getEffectivePromissoryStatus(request);
      const submittedOn = formatDateFromAny(request.createdAt || request.timestamp);

      const proposed = formatDateFromAny(request.proposedDate);
      const room = safeText(request.roomNumber);
      const canCancel = status === "pending" && !isPromissoryRead(request.id);

      return `
        <article class="request-card" data-request-id="${request.id}">
          <div class="request-header">
            <div>
              <p class="request-title">Promissory Request - ₱${safeText(request.dueAmount, "")}</p>
              <p class="request-date">Submitted ${submittedOn}</p>
            </div>
            <span class="request-status ${status}">
              ${status === "pending" ? "Pending" : status.charAt(0).toUpperCase() + status.slice(1)}
            </span>
          </div>

          <p class="request-details">
            <strong>Room:</strong> ${room}<br>
            <strong>Reason:</strong> ${safeText(request.reasonCategory)}<br>
            <strong>Proposed Date:</strong> ${proposed}
          </p>

          <div class="request-actions">
            <button type="button" class="btn-view-details"
              data-action="view-details" data-request-id="${request.id}">
              View Full Details
            </button>

            ${canCancel
              ? `<button type="button" class="btn btn-danger" data-action="cancel-request" data-request-id="${request.id}">Cancel Request</button>`
              : ""}
          </div>
        </article>
      `;
    })
    .join("");
}

function bindMyRequestDateFilter() {
  const fromInput = document.getElementById("requestDateFrom");
  const toInput = document.getElementById("requestDateTo");
  const clearBtn = document.getElementById("clearRequestDateFilter");

  const applyMyRequestDateFilterFromUI = () => {
    myRequestsDateFilter = {
      from: fromInput?.value || "",
      to: toInput?.value || "",
    };

    renderMyRequests();
  };

  const clearMyRequestDateFilter = () => {
    if (fromInput) fromInput.value = "";
    if (toInput) toInput.value = "";

    myRequestsDateFilter = { from: "", to: "" };
    renderMyRequests();
  };

  fromInput?.addEventListener("change", applyMyRequestDateFilterFromUI);
  fromInput?.addEventListener("input", applyMyRequestDateFilterFromUI);
  toInput?.addEventListener("change", applyMyRequestDateFilterFromUI);
  toInput?.addEventListener("input", applyMyRequestDateFilterFromUI);
  clearBtn?.addEventListener("click", clearMyRequestDateFilter);
}

/* -----------------------
   Modal: open/close
----------------------- */

function updateTenantRequestModal(request) {
  const status = getEffectivePromissoryStatus(request);

  const statusEl = document.getElementById("tenantModalStatus");
  if (statusEl) {
    statusEl.textContent = status === "pending" ? "Pending Review" : status.charAt(0).toUpperCase() + status.slice(1);
    statusEl.className = `request-status ${status}`;
  }

  const amountEl = document.getElementById("tenantModalAmount");
  const roomEl = document.getElementById("tenantModalRoom");
  const contactEl = document.getElementById("tenantModalContact");
  const reasonEl = document.getElementById("tenantModalReason");
  const originalDueEl = document.getElementById("tenantModalOriginalDue");
  const proposedEl = document.getElementById("tenantModalProposedDate");
  const explanationEl = document.getElementById("tenantModalExplanation");
  const submittedEl = document.getElementById("tenantModalSubmittedOn");

  if (amountEl) amountEl.textContent = safeText(request.dueAmount);
  if (roomEl) roomEl.textContent = safeText(request.roomNumber);
  if (contactEl) contactEl.textContent = safeText(request.contactNumber);
  if (reasonEl) reasonEl.textContent = safeText(request.reasonCategory);
  if (originalDueEl) originalDueEl.textContent = formatDateFromAny(request.originalDueDate);
  if (proposedEl) proposedEl.textContent = formatDateFromAny(request.proposedDate);

  const explanation = request.detailedExplaination || request.detailedExplanation || request.explanation || "N/A";
  if (explanationEl) explanationEl.textContent = safeText(explanation);
  if (submittedEl) submittedEl.textContent = `Submitted on ${formatDateFromAny(request.createdAt || request.timestamp)}`;
}

function openTenantDetailsModal(requestId) {
  const request = myRequests.find((item) => String(item.id) === String(requestId));
  const modal = document.getElementById("tenantRequestDetailsModal");
  if (!request || !modal) return;

  activeRequestId = String(requestId);
  updateTenantRequestModal(request);

  modal.classList.add("active");
  document.body.classList.add("modal-open");
}

function closeTenantDetailsModal() {
  const modal = document.getElementById("tenantRequestDetailsModal");
  if (!modal) return;

  activeRequestId = null;
  modal.classList.remove("active");
  document.body.classList.remove("modal-open");
}

function openSubmitSuccessModal() {
  const modal = document.getElementById("submitSuccessModal");
  if (!modal) {
    document.getElementById("myRequestsTabBtn")?.click();
    return;
  }

  modal.classList.add("active");
  document.body.classList.add("modal-open");
}

function closeSubmitSuccessModal() {
  const modal = document.getElementById("submitSuccessModal");
  if (modal) {
    modal.classList.remove("active");
  }
  document.body.classList.remove("modal-open");
  document.getElementById("myRequestsTabBtn")?.click();
}

/* -----------------------
   Cancel request
----------------------- */

function cancelTenantRequest(requestId) {
  const request = myRequests.find((item) => String(item.id) === String(requestId));
  if (!request) return;

  const status = getEffectivePromissoryStatus(request);
  if (status !== "pending") {
    alert("You can only cancel a pending request.");
    return;
  }

  if (isPromissoryRead(requestId)) {
    alert("Cancellation is unavailable once admin has read this request.");
    return;
  }

  const ok = confirm("Are you sure you want to cancel this promissory request? This cannot be undone.");
  if (!ok) return;

  localStorage.setItem(getPromissoryCancelledKey(requestId), "true");
  refreshMyRequestsFromStorage();

  if (activeRequestId === String(requestId)) {
    const refreshed = myRequests.find((item) => String(item.id) === String(requestId));
    if (refreshed) updateTenantRequestModal(refreshed);
  }
}

/* -----------------------
   Submit (tenant)
----------------------- */

function handleSubmit(event) {
  event.preventDefault();

  if (!window.auth) {
    alert("Authentication is not initialized. Check firebase-config.js");
    return;
  }

  const user = window.auth.currentUser;
  if (!user) {
    alert("You must be logged in to submit a promissory request.");
    return;
  }

  const dueAmountRaw = document.getElementById("dueAmount")?.value?.trim() ?? "";
  const originalDueDateRaw = document.getElementById("originalDueDate")?.value ?? "";
  const roomNumber = document.getElementById("roomNumber")?.value?.trim() ?? "";
  const proposedDateRaw = document.getElementById("proposedDate")?.value ?? "";
  const reasonCategoryRaw = document.getElementById("reasonCategory")?.value ?? "";
  const reasonCategory = normalizeReasonCategoryForStorage(reasonCategoryRaw);
  const explanation = document.getElementById("explanation")?.value?.trim() ?? "";
  const contactNumber = document.getElementById("contactNumber")?.value?.trim() ?? "";
  const agreeTerms = document.getElementById("agreeTerms")?.checked ?? false;

  if (!dueAmountRaw || !originalDueDateRaw || !roomNumber || !proposedDateRaw || !reasonCategory || !explanation || !contactNumber || !agreeTerms) {
    alert("Please fill in all required fields and agree to the terms.");
    return;
  }

  const dueAmount = Number(dueAmountRaw);
  if (!Number.isFinite(dueAmount) || dueAmount <= 0) {
    alert("Please enter a valid due amount.");
    return;
  }

  const proposedDate = new Date(proposedDateRaw);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (proposedDate <= today) {
    alert("Proposed payment date must be in the future.");
    return;
  }

  const timestamp = new Date().toISOString();
  const newRequest = {
    id: generateRecordId("promissory"),
    tenantID: user.uid,
    tenantName: safeText(user.displayName, user.email || "Unknown Tenant"),
    tenantEmail: safeText(user.email, "N/A"),
    dueAmount,
    originalDueDate: originalDueDateRaw,
    proposedDate: proposedDateRaw,
    roomNumber,
    reasonCategory,
    contactNumber,
    termsCondition: Boolean(agreeTerms),
    detailedExplaination: explanation,
    status: "pending",
    createdAt: timestamp,
    timestamp,
  };

  const allRequests = getAllPromissoryFromStorage();
  allRequests.push(newRequest);
  setAllPromissoryToStorage(allRequests);

  document.getElementById("promissoryForm")?.reset();
  openSubmitSuccessModal();
  refreshMyRequestsFromStorage();
}

function setupReactivePromissoryRefresh() {
  window.addEventListener("storage", (event) => {
    if (shouldRefreshForStorageKey(event.key)) {
      refreshMyRequestsFromStorage();
    }
  });

  window.addEventListener("focus", refreshMyRequestsFromStorage);

  if (promissoryRefreshInterval) {
    clearInterval(promissoryRefreshInterval);
  }

  promissoryRefreshInterval = window.setInterval(refreshMyRequestsFromStorage, PROMISSORY_REFRESH_INTERVAL_MS);

  window.addEventListener("beforeunload", () => {
    if (promissoryRefreshInterval) {
      clearInterval(promissoryRefreshInterval);
      promissoryRefreshInterval = null;
    }
  });
}

/* -----------------------
   Init
----------------------- */

document.addEventListener("DOMContentLoaded", () => {
  document.getElementById("promissoryForm")?.addEventListener("submit", handleSubmit);

  initContactNumberInput();
  bindMyRequestDateFilter();
  setupReactivePromissoryRefresh();

  document.getElementById("requestsList")?.addEventListener("click", (event) => {
    const viewBtn = event.target.closest('[data-action="view-details"]');
    if (viewBtn) {
      openTenantDetailsModal(viewBtn.dataset.requestId);
      return;
    }

    const cancelBtn = event.target.closest('[data-action="cancel-request"]');
    if (cancelBtn) {
      cancelTenantRequest(cancelBtn.dataset.requestId);
    }
  });

  document.getElementById("tenantModalCloseBtn")?.addEventListener("click", closeTenantDetailsModal);
  document.getElementById("tenantModalXBtn")?.addEventListener("click", closeTenantDetailsModal);
  document.getElementById("submitSuccessContinueBtn")?.addEventListener("click", closeSubmitSuccessModal);

  const detailsOverlay = document.getElementById("tenantRequestDetailsModal");
  detailsOverlay?.addEventListener("click", (event) => {
    if (event.target === detailsOverlay) closeTenantDetailsModal();
  });

  const submitSuccessOverlay = document.getElementById("submitSuccessModal");
  submitSuccessOverlay?.addEventListener("click", (event) => {
    if (event.target === submitSuccessOverlay) closeSubmitSuccessModal();
  });

  if (window.auth && typeof window.auth.onAuthStateChanged === "function") {
    window.auth.onAuthStateChanged((user) => {
      activeTenantId = user?.uid || null;
      refreshMyRequestsFromStorage();
    });
  } else {
    console.error("Auth missing. Check that firebase-config.js loads BEFORE this script.");
    refreshMyRequestsFromStorage();
  }
});
