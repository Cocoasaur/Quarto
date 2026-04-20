/**
 * TENANT Promissory Request
 * - Submit request to Firestore: promissory_request
 * - My Requests: list cards from Firestore where tenantID == auth.uid
 * - View Details modal
 * - Cancel (delete) only if status == "pending"
 *
 * Requires:
 *  - firebase compat scripts loaded
 *  - ../js/firebase-config.js sets:
 *      window.auth = firebase.auth();
 *      window.db = firebase.firestore();
 */

const PROMISSORY_STORAGE_KEY = "quarto_promissory_requests";
let myRequests = [];
let unsubscribeMyRequests = null;
let activeRequestId = null;
let usingFallbackMyRequestsQuery = false;
let myRequestsDateFilter = { from: "", to: "" };
let cachedAssignedRoomNumber = "";
let cachedTenantProfile = null;
let authStateUnsubscribe = null;
let promissoryRefreshPromise = null;

/* -----------------------
   Helpers
----------------------- */

function safeText(v, fallback = "N/A") {
  const s = String(v ?? "").trim();
  return s ? s : fallback;
}

function notifyUser(message, type = "info") {
  if (typeof window.showNotification === "function") {
    window.showNotification(message, type);
    return;
  }
  console.log(String(message || ""));
}

function getErrorMessage(error, fallback = "An unexpected error occurred.") {
  if (typeof window.getFriendlyErrorMessage === "function") {
    return window.getFriendlyErrorMessage(error, fallback);
  }
  return fallback;
}

function getTenantAuditActor(user) {
  const state = window.QuartoState || null;
  const session = state?.getActiveSession ? state.getActiveSession() : {};
  const tenantName = [session?.firstName, session?.lastName].filter(Boolean).join(" ").trim()
    || String(cachedTenantProfile?.fullName || cachedTenantProfile?.tenantName || "").trim()
    || user?.displayName
    || user?.email
    || "Tenant";

  return {
    uid: String(user?.uid || session?.uid || "").trim(),
    actorName: tenantName,
    role: "tenant",
  };
}

async function requestConfirmation(message, options = {}) {
  if (typeof window.showGlobalConfirmationAsync === "function") {
    return window.showGlobalConfirmationAsync(
      options.title || "Confirm Action",
      message,
      {
        confirmText: options.confirmText || "Confirm",
        cancelText: options.cancelText || "Cancel",
        confirmVariant: options.confirmVariant || "danger",
      }
    );
  }
  return false;
}

function formatDateFromAny(value) {
  if (!value) return "N/A";

  // Firestore Timestamp
  if (typeof value === "object" && value !== null && typeof value.toDate === "function") {
    const d = value.toDate();
    return Number.isNaN(d.getTime()) ? "N/A" : d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
  }

  // ISO/string
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "N/A" : d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

function normalizeStatus(s) {
  return String(s || "pending").toLowerCase();
}

function formatPromissoryStatusLabel(status) {
  const labels = {
    pending: "Pending",
    approved: "Approved",
    rejected: "Rejected",
    cancelled: "Cancelled",
    closed: "Closed",
  };

  if (labels[status]) return labels[status];
  if (!status) return "Pending";
  return status.charAt(0).toUpperCase() + status.slice(1).replace(/_/g, " ");
}

function getRequestExplanationText(request) {
  return safeText(
    request?.detailedExplaination ||
    request?.detailedExplanation ||
    request?.explanation,
    "No explanation provided."
  );
}

function truncateText(value, maxLength = 140) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(0, maxLength - 1)).trimEnd()}...`;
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

function parseStoredRequests() {
  try {
    const parsed = JSON.parse(localStorage.getItem(PROMISSORY_STORAGE_KEY) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    console.warn("Could not parse stored promissory requests:", error);
    return [];
  }
}

function saveStoredRequests(rows) {
  try {
    localStorage.setItem(PROMISSORY_STORAGE_KEY, JSON.stringify(Array.isArray(rows) ? rows : []));
  } catch (error) {
    console.warn("Could not persist promissory requests:", error);
  }
}

function applyRequestRows(rows, options = {}) {
  myRequests = (Array.isArray(rows) ? rows : [])
    .map((row) => ({ id: row.id, ...row }))
    .sort((a, b) => getSortableTimestamp(b.createdAt || b.timestamp) - getSortableTimestamp(a.createdAt || a.timestamp));

  if (!options.skipStorageSync) {
    saveStoredRequests(myRequests);
  }

  updateMyRequestBadge();
  renderMyRequests();
}

function setPromissoryRefreshButtonState(isLoading) {
  const refreshBtn = document.getElementById("refreshTenantPromissoryBtn");
  if (!refreshBtn) return;

  refreshBtn.disabled = isLoading;
  refreshBtn.classList.toggle("is-loading", isLoading);
  refreshBtn.textContent = isLoading ? "Refreshing..." : "Refresh";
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

function getFilteredMyRequests() {
  const hasFrom = Boolean(myRequestsDateFilter.from);
  const hasTo = Boolean(myRequestsDateFilter.to);

  if (!hasFrom && !hasTo) return myRequests;

  const fromTs = hasFrom ? parseDateInputToTimestamp(myRequestsDateFilter.from) : null;
  const toTs = hasTo ? parseDateInputToTimestamp(myRequestsDateFilter.to, true) : null;

  return myRequests.filter((r) => {
    const submittedTs = getSortableTimestamp(r.createdAt || r.timestamp);
    if (!submittedTs) return false;

    if (fromTs !== null && submittedTs < fromTs) return false;
    if (toTs !== null && submittedTs > toTs) return false;
    return true;
  });
}

function formatDateFilterRangeLabel() {
  const from = myRequestsDateFilter.from ? formatDateFromAny(myRequestsDateFilter.from) : "";
  const to = myRequestsDateFilter.to ? formatDateFromAny(myRequestsDateFilter.to) : "";

  if (from && to) return `from ${from} to ${to}`;
  if (from) return `from ${from}`;
  if (to) return `up to ${to}`;
  return "";
}

function applyMyRequestDateFilterFromUI() {
  const fromInput = document.getElementById("requestDateFrom");
  const toInput = document.getElementById("requestDateTo");

  myRequestsDateFilter = {
    from: fromInput?.value || "",
    to: toInput?.value || "",
  };

  renderMyRequests();
}

function clearMyRequestDateFilter() {
  const fromInput = document.getElementById("requestDateFrom");
  const toInput = document.getElementById("requestDateTo");

  if (fromInput) fromInput.value = "";
  if (toInput) toInput.value = "";

  myRequestsDateFilter = { from: "", to: "" };
  renderMyRequests();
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
    "employment issue": "Employment Issue"
  };

  return labels[key] || "";
}

function normalizeRoomNumberValue(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return "";

  const numeric = Number(text);
  if (Number.isFinite(numeric) && numeric > 0) return String(numeric);

  return text;
}

function setPromissoryRoomInput(roomNumber) {
  const roomInput = document.getElementById("roomNumber");
  if (!roomInput) return;

  roomInput.readOnly = true;
  roomInput.value = normalizeRoomNumberValue(roomNumber);

  if (!roomInput.value) {
    roomInput.placeholder = "No assigned room yet";
  }
}

async function fetchAssignedRoomForUser(user) {
  if (!user || !window.db) return "";

  const readRoomFromRecord = (record) =>
    normalizeRoomNumberValue(record?.room ?? record?.roomNumber ?? record?.roomNo ?? "");

  try {
    const tenantSnap = await window.db.collection("tenants").doc(user.uid).get();
    if (tenantSnap.exists) {
      const data = tenantSnap.data() || {};
      cachedTenantProfile = data;
      const room = readRoomFromRecord(data);
      if (room) return room;
    }
  } catch (error) {
    console.warn("Could not fetch assigned room from tenants:", error);
  }

  return "";
}

async function populateAssignedRoomForPromissory(user) {
  cachedAssignedRoomNumber = await fetchAssignedRoomForUser(user);
  setPromissoryRoomInput(cachedAssignedRoomNumber);
}

function resetForm() {
  document.getElementById("promissoryForm")?.reset();

  const user = window.auth?.currentUser;
  if (user) {
    populateAssignedRoomForPromissory(user);
  } else {
    setPromissoryRoomInput("");
  }
}
window.resetForm = resetForm;

/* -----------------------
   Tabs
----------------------- */

function switchPromissoryTab(tabName, evt) {
  // Hide all tab contents
  document.querySelectorAll(".tab-content").forEach((c) => c.classList.remove("active"));
  // Remove active class from all tab buttons
  document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));

  // Show selected tab
  const selectedTab = document.getElementById(`${tabName}-tab`);
  if (!selectedTab) {
    console.error("Tab not found:", `${tabName}-tab`);
    return;
  }
  selectedTab.classList.add("active");

  // Button active
  if (evt && evt.currentTarget) evt.currentTarget.classList.add("active");

  // Render when opening My Requests
  if (tabName === "my-requests") {
    renderMyRequests();
    updateMyRequestBadge();
  }
}
window.switchPromissoryTab = switchPromissoryTab;

/* -----------------------
   Contact input (simple)
----------------------- */

function initContactNumberInput() {
  const input = document.getElementById("contactNumber");
  if (!input) return;

  window.QuartoPhone?.applyPhoneInput?.(input);
}

/* -----------------------
   Firestore: listener
----------------------- */

function startMyRequestsListener(user) {
  if (!window.db) return;
  void refreshMyRequests(user, { showError: true });
}

async function fetchMyRequestsOnce(user) {
  if (!window.db || !user?.uid) {
    return [];
  }

  const snapshot = await window.db
    .collection("promissory_request")
    .where("tenantID", "==", user.uid)
    .where("isDeleted", "==", false)
    .orderBy("createdAt", "desc")
    .limit(20)
    .get();

  return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
}

async function refreshMyRequests(user, options = {}) {
  if (!user?.uid) return [];
  if (promissoryRefreshPromise) return promissoryRefreshPromise;

  promissoryRefreshPromise = (async () => {
    setPromissoryRefreshButtonState(true);

    try {
      const rows = await fetchMyRequestsOnce(user);
      applyRequestRows(rows);
      return rows;
    } catch (err) {
      console.error("My Requests fetch error:", err);
      const cachedRows = parseStoredRequests();
      applyRequestRows(cachedRows, { skipStorageSync: true });

      if (options?.showError !== false) {
        notifyUser(getErrorMessage(err, "Failed to load My Requests."), "error");
      }
      return cachedRows;
    } finally {
      setPromissoryRefreshButtonState(false);
      promissoryRefreshPromise = null;
    }
  })();

  return promissoryRefreshPromise;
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
    .map((r) => {
      const status = normalizeStatus(r.status);
      const submittedOn = formatDateFromAny(r.createdAt || r.timestamp);
      const proposed = formatDateFromAny(r.proposedDate);
      const room = safeText(r.roomNumber);
      const canCancel = status === "pending";
      const statusLabel = formatPromissoryStatusLabel(status);
      const explanationPreview = truncateText(getRequestExplanationText(r), 150);
      const amountLabel = safeText(r.dueAmount, "N/A");

      return `
        <article class="request-card" data-request-id="${r.id}">
          <div class="request-header">
            <div>
              <p class="request-title">Promissory Request - ₱${amountLabel}</p>
              <p class="request-date">Submitted ${submittedOn}</p>
            </div>
            <span class="request-status ${status}">
              ${statusLabel}
            </span>
          </div>

          <p class="request-meta">
            <strong>Room:</strong> ${room} |
            <strong>Reason:</strong> ${safeText(r.reasonCategory)} |
            <strong>Proposed Date:</strong> ${proposed}
          </p>

          <p class="request-description-preview">${explanationPreview}</p>

          <div class="request-actions">
            <button type="button" class="btn-view-details"
              data-action="view-details" data-request-id="${r.id}">
              View Full Details
            </button>

            <button type="button" class="btn btn-danger"
              data-action="cancel-request" data-request-id="${r.id}"
              ${canCancel ? "" : "disabled"}>
              Cancel Request
            </button>
          </div>

          ${canCancel ? "" : '<p class="request-note">Cancellation is unavailable once admin has reviewed or resolved this request.</p>'}
        </article>
      `;
    })
    .join("");
}

function bindMyRequestDateFilter() {
  const fromInput = document.getElementById("requestDateFrom");
  const toInput = document.getElementById("requestDateTo");
  const clearBtn = document.getElementById("clearRequestDateFilter");

  fromInput?.addEventListener("change", applyMyRequestDateFilterFromUI);
  fromInput?.addEventListener("input", applyMyRequestDateFilterFromUI);
  toInput?.addEventListener("change", applyMyRequestDateFilterFromUI);
  toInput?.addEventListener("input", applyMyRequestDateFilterFromUI);
  clearBtn?.addEventListener("click", clearMyRequestDateFilter);
}

/* -----------------------
   Modal: open/close
----------------------- */

function openTenantDetailsModal(requestId) {
  const r = myRequests.find((x) => x.id === requestId);
  const modal = document.getElementById("tenantRequestDetailsModal");
  if (!r || !modal) return;

  activeRequestId = requestId;

  const status = normalizeStatus(r.status);

  const statusEl = document.getElementById("tenantModalStatus");
  statusEl.textContent =
    status === "pending" ? "Pending Review" : formatPromissoryStatusLabel(status);
  statusEl.className = `request-status ${status}`;

  document.getElementById("tenantModalAmount").textContent = safeText(r.dueAmount);
  document.getElementById("tenantModalRoom").textContent = safeText(r.roomNumber);
  document.getElementById("tenantModalContact").textContent = safeText(r.contactNumber);
  document.getElementById("tenantModalReason").textContent = safeText(r.reasonCategory);

  document.getElementById("tenantModalOriginalDue").textContent = formatDateFromAny(r.originalDueDate);
  document.getElementById("tenantModalProposedDate").textContent = formatDateFromAny(r.proposedDate);

  document.getElementById("tenantModalExplanation").textContent = getRequestExplanationText(r);

  document.getElementById("tenantModalSubmittedOn").textContent =
    `Submitted on ${formatDateFromAny(r.createdAt || r.timestamp)}`;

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
   Cancel request (delete if pending)
----------------------- */

async function cancelTenantRequest(requestId) {
  const r = myRequests.find((x) => x.id === requestId);
  if (!r) return;

  const status = normalizeStatus(r.status);
  if (status !== "pending") {
    notifyUser("You can only cancel a pending request. Approved requests cannot be cancelled.", "error");
    return;
  }

  const ok = await requestConfirmation("Cancel this request? This will delete it.", {
    title: "Cancel Request",
    confirmText: "Cancel Request",
    cancelText: "Keep Request",
    confirmVariant: "danger",
  });
  if (!ok) return;

  try {
    await window.db.collection("promissory_request").doc(requestId).delete();
    const actor = getTenantAuditActor(window.auth?.currentUser || null);
    window.QuartoState?.recordAuditLog?.({
      action: "promissory_cancelled",
      icon: "🧾",
      summaryText: `Cancelled promissory request for ${safeText(r.dueAmount, "N/A")}`,
      details: "Cancelled a pending promissory request.",
      targetType: "promissory_request",
      targetId: String(requestId),
      targetLabel: safeText(r.tenantName || actor.actorName, actor.actorName),
      actorRole: "tenant",
      actorUid: actor.uid,
      actorName: actor.actorName,
      before: r,
      after: null,
    }, actor);
    applyRequestRows(myRequests.filter((item) => item.id !== requestId));
    notifyUser("Request cancelled.", "success");
    if (activeRequestId === requestId) closeTenantDetailsModal();
  } catch (err) {
    console.error("Cancel failed:", err);
    notifyUser(getErrorMessage(err, "Cancel failed. Please check your connection."), "error");
  }
}

/* -----------------------
   Submit (tenant)
----------------------- */

async function handleSubmit(e) {
  e.preventDefault();

  if (!window.auth || !window.db) {
    notifyUser("Promissory requests are unavailable right now. Please try again.", "error");
    return;
  }

  const user = window.auth.currentUser;
  if (!user) {
    notifyUser("You must be logged in to submit a promissory request.", "error");
    return;
  }

  const dueAmountRaw = document.getElementById("dueAmount")?.value?.trim() ?? "";
  const originalDueDateRaw = document.getElementById("originalDueDate")?.value ?? "";
  const roomNumberInput = document.getElementById("roomNumber")?.value?.trim() ?? "";
  const roomNumber = normalizeRoomNumberValue(roomNumberInput || cachedAssignedRoomNumber);
  const proposedDateRaw = document.getElementById("proposedDate")?.value ?? "";
  const reasonCategoryRaw = document.getElementById("reasonCategory")?.value ?? "";
  const reasonCategory = normalizeReasonCategoryForStorage(reasonCategoryRaw);
  const explanation = document.getElementById("explanation")?.value?.trim() ?? "";
  const rawContactNumber = document.getElementById("contactNumber")?.value?.trim() ?? "";
  const contactNumber = window.QuartoPhone?.formatPhone?.(rawContactNumber) || rawContactNumber;
  const agreeTerms = document.getElementById("agreeTerms")?.checked ?? false;

  if (!dueAmountRaw || !originalDueDateRaw || !roomNumber || !proposedDateRaw || !reasonCategory || !explanation || !contactNumber || !agreeTerms) {
    if (!roomNumber) {
      notifyUser("No room assigned yet. Please contact admin to assign your room before submitting.", "error");
      return;
    }
    notifyUser("Please fill in all required fields and agree to the terms.", "error");
    return;
  }

  const dueAmount = Number(dueAmountRaw);
  if (!Number.isFinite(dueAmount) || dueAmount <= 0) {
    notifyUser("Please enter a valid due amount.", "error");
    return;
  }

  // Validate contact number: must be +63 + 10 digits
  if (!window.QuartoPhone?.isValidPhone?.(contactNumber)) {
    notifyUser("Contact number must be in format +63 912 345 6789.", "error");
    return;
  }

  // Proposed date must be in the future
  const proposed = new Date(proposedDateRaw);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (proposed <= today) {
    notifyUser("Proposed payment date must be in the future.", "error");
    return;
  }

  try {
    const tName = cachedTenantProfile ? (cachedTenantProfile.fullName || cachedTenantProfile.tenantName || [cachedTenantProfile.firstName, cachedTenantProfile.lastName].filter(Boolean).join(" ")) : "Unknown Tenant";
    const tEmail = cachedTenantProfile ? (cachedTenantProfile.email || cachedTenantProfile.emailAddress) : user.email;
    const requestPayload = {
      tenantID: user.uid, // ✅ Approach A: string UID
      tenantName: tName || "Unknown Tenant",
      tenantEmail: tEmail || "N/A",
      dueAmount,
      originalDueDate: firebase.firestore.Timestamp.fromDate(new Date(originalDueDateRaw)),
      proposedDate: firebase.firestore.Timestamp.fromDate(new Date(proposedDateRaw)),
      roomNumber,
      reasonCategory,
      contactNumber,
      termsCondition: Boolean(agreeTerms),

      // Keep spelling that matches your existing collection:
      detailedExplaination: explanation,

      status: "pending",
      isDeleted: false,
      createdAt: firebase.firestore.FieldValue.serverTimestamp(),
    };

    const docRef = await window.db.collection("promissory_request").add(requestPayload);
    const localRequest = {
      id: docRef.id,
      ...requestPayload,
      originalDueDate: originalDueDateRaw,
      proposedDate: proposedDateRaw,
      createdAt: new Date().toISOString(),
    };
    const actor = getTenantAuditActor(user);
    window.QuartoState?.recordAuditLog?.({
      action: "promissory_submitted",
      icon: "✉️",
      summaryText: `Submitted promissory request for ${safeText(tName || actor.actorName, actor.actorName)}`,
      details: `Submitted a promissory request with proposed date ${proposedDateRaw}.`,
      targetType: "promissory_request",
      targetId: docRef.id,
      targetLabel: safeText(tName || actor.actorName, actor.actorName),
      actorRole: "tenant",
      actorUid: actor.uid,
      actorName: actor.actorName,
      before: null,
      after: {
        ...localRequest,
      },
    }, actor);

    applyRequestRows([localRequest, ...myRequests]);
    resetForm();
    openSubmitSuccessModal();
  } catch (err) {
    console.error("Submit failed:", err);
    notifyUser(getErrorMessage(err, "Submit failed. Please try again."), "error");
  }
}

/* -----------------------
   Init
----------------------- */

document.addEventListener("DOMContentLoaded", function () {
  applyRequestRows(parseStoredRequests(), { skipStorageSync: true });
  // Wire submit
  document.getElementById("promissoryForm")?.addEventListener("submit", handleSubmit);

  setPromissoryRoomInput(cachedAssignedRoomNumber);
  initContactNumberInput();
  bindMyRequestDateFilter();
  document.getElementById("refreshTenantPromissoryBtn")?.addEventListener("click", () => {
    const user = window.auth?.currentUser || null;
    if (!user) return;
    void refreshMyRequests(user, { showError: true });
  });

  // Wire My Requests click handlers (View/Cancel)
  document.getElementById("requestsList")?.addEventListener("click", (e) => {
    const viewBtn = e.target.closest('[data-action="view-details"]');
    if (viewBtn) {
      openTenantDetailsModal(viewBtn.dataset.requestId);
      return;
    }

    const cancelBtn = e.target.closest('[data-action="cancel-request"]');
    if (cancelBtn) {
      cancelTenantRequest(cancelBtn.dataset.requestId);
      return;
    }
  });

  // Modal close
  document.getElementById("tenantModalCloseBtn")?.addEventListener("click", closeTenantDetailsModal);
  document.getElementById("tenantModalXBtn")?.addEventListener("click", closeTenantDetailsModal);
  document.getElementById("submitSuccessContinueBtn")?.addEventListener("click", closeSubmitSuccessModal);

  const overlay = document.getElementById("tenantRequestDetailsModal");
  overlay?.addEventListener("click", (evt) => {
    if (evt.target === overlay) closeTenantDetailsModal();
  });

  // Auth
  if (window.auth && window.db) {
    authStateUnsubscribe = window.auth.onAuthStateChanged((user) => {
      if (user) {
        startMyRequestsListener(user);
        populateAssignedRoomForPromissory(user);
      } else {
        myRequests = [];
        updateMyRequestBadge();
        renderMyRequests();
        cachedAssignedRoomNumber = "";
        setPromissoryRoomInput("");
      }
    });
  } else {
    console.error("Firebase missing. Check that firebase-config.js loads BEFORE this script.");
  }

  const cleanupRealtimePromissory = () => {
    if (typeof authStateUnsubscribe === "function") {
      authStateUnsubscribe();
      authStateUnsubscribe = null;
    }
  };

  window.addEventListener("beforeunload", cleanupRealtimePromissory);
  window.addEventListener("pagehide", cleanupRealtimePromissory);
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted || !window.auth?.currentUser) return;
    startMyRequestsListener(window.auth.currentUser);
    populateAssignedRoomForPromissory(window.auth.currentUser);
  });
});
