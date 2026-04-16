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

let myRequests = [];
let unsubscribeMyRequests = null;
let activeRequestId = null;
let usingFallbackMyRequestsQuery = false;
let myRequestsDateFilter = { from: "", to: "" };
let cachedAssignedRoomNumber = "";
let cachedTenantProfile = null;
let authStateUnsubscribe = null;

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

  // Initial setting
  if (!input.value) {
    input.value = "+63 ";
  } else if (!input.value.startsWith("+63 ")) {
    input.value = "+63 " + input.value.replace(/[^0-9]/g, "");
  }

  input.addEventListener("input", (e) => {
    let raw = input.value.replace(/[^0-9]/g, "");

    // If user deleted the +63 prefix, restore it
    if (!raw.startsWith("63")) {
      if (raw.startsWith("0")) {
        raw = "63" + raw.substring(1); // convert 09... to 639...
      } else {
        raw = "63" + raw;
      }
    }

    // Limit to 12 digits (63 + 10 digits)
    if (raw.length > 12) {
      raw = raw.substring(0, 12);
    }

    // Format display
    input.value = "+" + raw.substring(0, 2) + " " + raw.substring(2);
  });

  input.addEventListener("keydown", (e) => {
    // Prevent deleting the '+63 ' prefix
    if ((e.key === 'Backspace' || e.key === 'Delete') && input.selectionStart <= 4 && input.selectionEnd <= 4) {
      e.preventDefault();
    }
  });
}

/* -----------------------
   Firestore: listener
----------------------- */

function startMyRequestsListener(user) {
  if (!window.db) return;

  if (typeof unsubscribeMyRequests === "function") {
    unsubscribeMyRequests();
    unsubscribeMyRequests = null;
  }

  const dataStore = window.QuartoDataStore;
  const applyRequestRows = (rows) => {
    myRequests = (Array.isArray(rows) ? rows : [])
      .map((row) => ({ id: row.id, ...row }))
      .sort((a, b) => getSortableTimestamp(b.createdAt || b.timestamp) - getSortableTimestamp(a.createdAt || a.timestamp));
    updateMyRequestBadge();
    renderMyRequests();
  };

  if (dataStore?.subscribe && dataStore?.getData) {
    usingFallbackMyRequestsQuery = false;
    applyRequestRows(dataStore.getData("promissory_request"));
    unsubscribeMyRequests = dataStore.subscribe("promissory_request", applyRequestRows);
    return;
  }

  const bindSortedQuery = () =>
    window.db
      .collection("promissory_request")
      .where("tenantID", "==", user.uid)
      .orderBy("createdAt", "desc")
      .onSnapshot(
        (snap) => {
          myRequests = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          updateMyRequestBadge();
          renderMyRequests();
        },
        (err) => {
          const isMissingIndex = err?.code === "failed-precondition";
          if (isMissingIndex && !usingFallbackMyRequestsQuery) {
            usingFallbackMyRequestsQuery = true;
            console.warn("Missing composite index for My Requests query. Falling back to client-side sort.", err);
            if (typeof unsubscribeMyRequests === "function") {
              unsubscribeMyRequests();
            }
            unsubscribeMyRequests = bindFallbackQuery();
            return;
          }
          console.error("My Requests listener error:", err);
          notifyUser("Failed to load My Requests. Check console (F12) for Firestore index/rules error.", "error");
        }
      );

  const bindFallbackQuery = () =>
    window.db
      .collection("promissory_request")
      .where("tenantID", "==", user.uid)
      .onSnapshot(
        (snap) => {
          myRequests = snap.docs
            .map((d) => ({ id: d.id, ...d.data() }))
            .sort((a, b) => getSortableTimestamp(b.createdAt || b.timestamp) - getSortableTimestamp(a.createdAt || a.timestamp));
          updateMyRequestBadge();
          renderMyRequests();
        },
        (err) => {
          console.error("My Requests fallback listener error:", err);
          notifyUser("Failed to load My Requests. Check console (F12) for Firestore rules error.", "error");
        }
      );

  usingFallbackMyRequestsQuery = false;
  unsubscribeMyRequests = bindSortedQuery();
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
    notifyUser("Request cancelled.", "success");
    if (activeRequestId === requestId) closeTenantDetailsModal();
  } catch (err) {
    console.error("Cancel failed:", err);
    notifyUser("Cancel failed. Check Firestore rules (delete allowed only when status is pending).", "error");
  }
}

/* -----------------------
   Submit (tenant)
----------------------- */

async function handleSubmit(e) {
  e.preventDefault();

  if (!window.auth || !window.db) {
    notifyUser("Firebase not initialized. Check firebase-config.js", "error");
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
  const contactNumber = document.getElementById("contactNumber")?.value?.trim() ?? "";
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
  const rawContact = contactNumber.replace(/[^0-9]/g, "");
  if (rawContact.length !== 12 || !rawContact.startsWith("63")) {
    notifyUser("Contact number must be a valid Philippine number (+63 followed by 10 digits).", "error");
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
      createdAt: firebase.firestore.FieldValue.serverTimestamp(),
    };

    const docRef = await window.db.collection("promissory_request").add(requestPayload);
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
        ...requestPayload,
        originalDueDate: originalDueDateRaw,
        proposedDate: proposedDateRaw,
        createdAt: new Date().toISOString(),
      },
    }, actor);

    resetForm();
    openSubmitSuccessModal();
  } catch (err) {
    console.error("Submit failed:", err);
    notifyUser("Submit failed. Check console (F12) for Firestore rules/index errors.", "error");
  }
}

/* -----------------------
   Init
----------------------- */

document.addEventListener("DOMContentLoaded", function () {
  // Wire submit
  document.getElementById("promissoryForm")?.addEventListener("submit", handleSubmit);

  setPromissoryRoomInput(cachedAssignedRoomNumber);
  initContactNumberInput();
  bindMyRequestDateFilter();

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
        if (typeof unsubscribeMyRequests === "function") {
          unsubscribeMyRequests();
          unsubscribeMyRequests = null;
        }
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

  window.addEventListener("beforeunload", () => {
    if (typeof unsubscribeMyRequests === "function") {
      unsubscribeMyRequests();
      unsubscribeMyRequests = null;
    }
    if (typeof authStateUnsubscribe === "function") {
      authStateUnsubscribe();
      authStateUnsubscribe = null;
    }
  });
});
