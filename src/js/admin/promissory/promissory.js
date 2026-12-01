/**
 * Admin Promissory Requests (Firestore)
 *
 * Requires:
 *  - firebase compat scripts loaded
 *  - ../js/firebase-config.js sets:
 *      window.auth = firebase.auth();
 *      window.db   = firebase.firestore();
 *
 * Collections:
 *  - promissory_request
 *  - tenants (doc id = tenant uid)
 */

let allRequests = [];
let filteredRequests = [];
let activeRequestId = null;
let pendingActionConfirm = null;
const tenantInfoCache = new Map();

/* --------------------------
   Helpers
-------------------------- */

function formatDateFromAny(value) {
  if (!value) return "N/A";

  // Firestore Timestamp
  if (value && typeof value.toDate === "function") {
    return value.toDate().toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
  }

  // ISO string / date string
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "N/A";
  return d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

function toMillis(value) {
  if (!value) return 0;

  if (value && typeof value.toDate === "function") {
    const dateObj = value.toDate();
    return Number.isNaN(dateObj.getTime()) ? 0 : dateObj.getTime();
  }

  const dateObj = new Date(value);
  return Number.isNaN(dateObj.getTime()) ? 0 : dateObj.getTime();
}

function formatStatusLabel(status) {
  const labels = { pending: "Pending Review", approved: "Approved", rejected: "Rejected" };
  return labels[status] || "Pending Review";
}

function parseAmount(amountRaw) {
  if (amountRaw === null || amountRaw === undefined) return 0;
  if (typeof amountRaw === "number") return Number.isFinite(amountRaw) ? amountRaw : 0;
  const normalized = String(amountRaw).replace(/[^\d.-]/g, "");
  const amount = Number(normalized);
  return Number.isFinite(amount) ? amount : 0;
}

function formatCurrency(amount) {
  const n = Number.isFinite(amount) ? amount : 0;
  return `₱${n.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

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

function formatReasonCategory(reasonRaw) {
  const reason = String(reasonRaw || "").trim().toLowerCase();
  const labels = {
    financial: "Financial Difficulty",
    medical: "Medical Emergency",
    family: "Family Emergency",
    employment: "Employment Issue",
    other: "Other"
  };

  if (labels[reason]) return labels[reason];
  return safeText(reasonRaw, "N/A");
}

function formatTermsAcknowledgement(termsCondition) {
  if (termsCondition === true) return "Agreed";
  if (termsCondition === false) return "Not Agreed";
  return "N/A";
}

/* --------------------------
   Firestore: fetch tenants for display
-------------------------- */

async function attachTenantInfoToRequests(requests) {
  // collect unique tenantIDs
  const ids = [...new Set(requests.map(r => String(r.tenantID || "").trim()).filter(Boolean))];
  if (ids.length === 0) return requests;

  const missingIds = ids.filter((uid) => !tenantInfoCache.has(uid));

  await Promise.all(missingIds.map(async (uid) => {
    try {
      const snap = await window.db.collection("tenants").doc(uid).get();
      tenantInfoCache.set(uid, snap.exists ? (snap.data() || {}) : {});
    } catch (e) {
      console.warn("Tenant fetch failed for uid:", uid, e);
      tenantInfoCache.set(uid, {});
    }
  }));

  return requests.map(r => {
    const t = tenantInfoCache.get(String(r.tenantID || "").trim()) || {};
    // adapt to your tenant field names
    const fullName =
      t.fullName ||
      [t.firstName, t.lastName].filter(Boolean).join(" ") ||
      t.name ||
      "";

    return {
      ...r,
      tenantName: fullName || r.tenantName || "Unknown Tenant",
      tenantEmail: t.email || r.tenantEmail || "N/A",
    };
  });
}

function normalizeRequestRow(row = {}, fallbackId = "") {
  return {
    ...row,
    id: String(row.id || fallbackId || "").trim(),
    status: String(row.status || "pending").trim().toLowerCase(),
  };
}

function sortRequestsNewestFirst(requests) {
  return [...requests].sort((left, right) => {
    const leftMillis = toMillis(left.createdAt || left.timestamp);
    const rightMillis = toMillis(right.createdAt || right.timestamp);
    return rightMillis - leftMillis;
  });
}

async function setPromissoryRequests(requests) {
  const normalized = sortRequestsNewestFirst(
    (Array.isArray(requests) ? requests : []).map((row) => normalizeRequestRow(row, row?.id))
  );
  const withTenants = await attachTenantInfoToRequests(normalized);

  allRequests = withTenants;

  if (activeRequestId && !getRequestById(activeRequestId)) {
    closeDetailsModal();
  }

  updateStats();
  applyFilters();
}

function updateRequestLocally(requestId, patch = {}) {
  let found = false;

  const nextRequests = allRequests.map((request) => {
    if (String(request.id) !== String(requestId)) {
      return request;
    }

    found = true;
    return normalizeRequestRow({
      ...request,
      ...patch,
    }, requestId);
  });

  if (!found) return false;

  allRequests = sortRequestsNewestFirst(nextRequests);
  updateStats();
  applyFilters();
  return true;
}

function removeRequestLocally(requestId) {
  const nextRequests = allRequests.filter((request) => String(request.id) !== String(requestId));
  if (nextRequests.length === allRequests.length) {
    return false;
  }

  allRequests = nextRequests;
  if (activeRequestId === requestId) {
    closeDetailsModal();
  }
  updateStats();
  applyFilters();
  return true;
}

/* --------------------------
   UI: stats, rendering, filtering
-------------------------- */

function updateStats() {
  const pending = allRequests.filter(r => r.status === "pending").length;
  const approved = allRequests.filter(r => r.status === "approved").length;
  const rejected = allRequests.filter(r => r.status === "rejected").length;

  const totalAmount = allRequests.reduce((sum, r) => {
    if (r.status !== "approved") return sum;
    return sum + parseAmount(r.dueAmount);
  }, 0);

  document.getElementById("pendingCount").textContent = String(pending);
  document.getElementById("approvedCount").textContent = String(approved);
  document.getElementById("rejectedCount").textContent = String(rejected);
  document.getElementById("totalAmount").textContent = formatCurrency(totalAmount);
}

function createRequestCard(request) {
  return `
    <article class="admin-request-card" data-request-id="${escapeHtml(request.id)}">
      <div class="tenant-pill">${escapeHtml(safeText(request.tenantName, "T").charAt(0).toUpperCase())}</div>

      <div class="admin-request-main">
        <h3 class="tenant-name">${escapeHtml(safeText(request.tenantName, "Unknown Tenant"))}</h3>
        <p class="tenant-email">${escapeHtml(safeText(request.tenantEmail, "N/A"))}</p>
      </div>

      <div class="admin-request-meta">
        <p><span>Room:</span> ${escapeHtml(safeText(request.roomNumber, "N/A"))}</p>
        <p><span>Submitted:</span> ${escapeHtml(formatDateFromAny(request.createdAt || request.timestamp))}</p>
      </div>

      <div class="admin-request-status-wrap">
        <span class="request-status ${escapeHtml(request.status)}">${formatStatusLabel(request.status)}</span>
      </div>

      <div class="admin-request-actions">
        <button type="button" class="btn-view-details" data-action="view-details" data-request-id="${escapeHtml(request.id)}">
          View Full Details
        </button>
        <button type="button" class="btn-admin-delete" data-action="delete-request" data-request-id="${escapeHtml(request.id)}">
          Delete
        </button>
      </div>
    </article>
  `;
}

function renderRequests() {
  const list = document.getElementById("adminPromissoryList");
  const empty = document.getElementById("adminPromissoryEmpty");
  const container = document.querySelector(".promissory-requests-container");
  if (!list || !empty || !container) return;

  if (filteredRequests.length === 0) {
    list.innerHTML = "";
    empty.style.display = "block";
    container.classList.remove("has-content");
    return;
  }

  list.innerHTML = filteredRequests.map(createRequestCard).join("");
  empty.style.display = "none";
  container.classList.add("has-content");
}

function applyFilters() {
  const q = (document.getElementById("searchRequests")?.value || "").trim().toLowerCase();
  const statusFilter = document.getElementById("filterStatus")?.value || "all";

  filteredRequests = allRequests.filter((r) => {
    const matchesStatus = statusFilter === "all" || r.status === statusFilter;
    if (!matchesStatus) return false;

    if (!q) return true;

    const haystack = [
      r.tenantName,
      r.tenantEmail,
      r.roomNumber,
      r.reasonCategory,
      r.status
    ].join(" ").toLowerCase();

    return haystack.includes(q);
  });

  renderRequests();
}

function getRequestById(id) {
  return allRequests.find(r => r.id === id);
}

/* --------------------------
   Modal open/close
-------------------------- */

function openDetailsModal(requestId) {
  const request = getRequestById(requestId);
  const modal = document.getElementById("adminRequestDetailsModal");
  if (!request || !modal) return;

  activeRequestId = requestId;

  document.getElementById("adminModalTenantName").textContent = safeText(request.tenantName, "Unknown Tenant");
  document.getElementById("adminModalTenantEmail").textContent = safeText(request.tenantEmail, "N/A");

  const statusEl = document.getElementById("adminModalStatus");
  statusEl.textContent = formatStatusLabel(request.status);
  statusEl.className = `request-status ${request.status}`;

  document.getElementById("adminModalRoom").textContent = safeText(request.roomNumber, "N/A");
  document.getElementById("adminModalContact").textContent = safeText(request.contactNumber, "N/A");
  document.getElementById("adminModalAmount").textContent = request.dueAmount ?? "N/A";
  document.getElementById("adminModalReason").textContent =
    formatReasonCategory(request.reasonCategoryLabel || request.reasonCategory);
  document.getElementById("adminModalTermsCondition").textContent =
    formatTermsAcknowledgement(request.termsCondition);

  document.getElementById("adminModalOriginalDue").textContent = formatDateFromAny(request.originalDueDate);
  document.getElementById("adminModalProposedDate").textContent = formatDateFromAny(request.proposedDate);

  // You used both spellings earlier; support both:
  const explanation =
    request.detailedExplanation ||
    request.detailedExplaination ||
    request.explanation ||
    "N/A";

  document.getElementById("adminModalExplanation").textContent = safeText(explanation, "N/A");

  const submittedOn = request.createdAt || request.timestamp || "";
  document.getElementById("adminModalSubmittedOn").textContent =
    `Submitted on ${formatDateFromAny(submittedOn)}`;

  // disable buttons based on status
  const rejectBtn = document.getElementById("adminModalRejectBtn");
  const approveBtn = document.getElementById("adminModalApproveBtn");

  if (request.status === "approved") {
    approveBtn.disabled = true;
    rejectBtn.disabled = false;
  } else if (request.status === "rejected") {
    rejectBtn.disabled = true;
    approveBtn.disabled = false;
  } else {
    rejectBtn.disabled = false;
    approveBtn.disabled = false;
  }

  modal.classList.add("active");
  document.body.classList.add("modal-open");
}

function closeDetailsModal() {
  const modal = document.getElementById("adminRequestDetailsModal");
  if (!modal) return;

  activeRequestId = null;
  modal.classList.remove("active");
  document.body.classList.remove("modal-open");
}

/* --------------------------
   Firestore writes: approve/reject/delete
-------------------------- */

async function updateRequestStatusFirestore(requestId, nextStatus) {
  await window.db.collection("promissory_request").doc(requestId).update({
    status: nextStatus,
    reviewedAt: firebase.firestore.FieldValue.serverTimestamp(),
  });
}

async function deleteRequestFirestore(requestId) {
  await window.db.collection("promissory_request").doc(requestId).delete();
}

function openActionConfirmModal({ title, message, confirmText, onConfirm }) {
  const modal = document.getElementById("adminActionConfirmModal");
  if (!modal) {
    onConfirm();
    return;
  }

  pendingActionConfirm = onConfirm;

  document.getElementById("adminConfirmTitle").textContent = title;
  document.getElementById("adminConfirmMessage").textContent = message;
  document.getElementById("adminConfirmSubmitBtn").textContent = confirmText;

  modal.classList.add("active");
  document.body.classList.add("modal-open");
}

function closeActionConfirmModal() {
  const modal = document.getElementById("adminActionConfirmModal");
  if (!modal) return;

  pendingActionConfirm = null;
  modal.classList.remove("active");
  document.body.classList.remove("modal-open");
}

async function finalizeActionConfirm() {
  try {
    if (typeof pendingActionConfirm === "function") {
      await pendingActionConfirm();
    }
  } catch (e) {
    console.error("Action failed:", e);
    notifyUser("Action failed. Check console + Firestore rules.", "error");
  } finally {
    closeActionConfirmModal();
  }
}

/* --------------------------
   Snapshot Loading
-------------------------- */

async function loadPromissoryRequests() {
  try {
    const ds = window.QuartoDataStore;
    let rows = [];

    if (ds?.fetchWithTTL) {
      rows = await ds.fetchWithTTL("promissory_request");
    } else {
      const snap = await window.db.collection("promissory_request").orderBy("createdAt", "desc").limit(20).get();
      rows = snap.docs.map((doc) => ({
        id: doc.id,
        ...(doc.data() || {}),
      }));
    }

    await setPromissoryRequests(rows);
  } catch (err) {
    console.error("Promissory snapshot load failed:", err);
    notifyUser("Failed to load promissory requests. Check console + Firestore rules.", "error");
  }
}

/* --------------------------
   Events
-------------------------- */

function bindEvents() {
  const list = document.getElementById("adminPromissoryList");
  if (list) {
    list.addEventListener("click", (event) => {
      const viewBtn = event.target.closest('[data-action="view-details"]');
      if (viewBtn) {
        openDetailsModal(viewBtn.dataset.requestId);
        return;
      }

      const deleteBtn = event.target.closest('[data-action="delete-request"]');
      if (deleteBtn) {
        const requestId = deleteBtn.dataset.requestId;
        openActionConfirmModal({
          title: "Delete Request",
          message: "This will permanently remove the promissory request record. Continue?",
          confirmText: "Delete Request",
          onConfirm: async () => {
            await deleteRequestFirestore(requestId);
            if (!removeRequestLocally(requestId)) {
              await loadPromissoryRequests();
            }
          }
        });
      }
    });
  }

  document.getElementById("searchRequests")?.addEventListener("input", applyFilters);
  document.getElementById("filterStatus")?.addEventListener("change", applyFilters);

  document.getElementById("adminModalXBtn")?.addEventListener("click", closeDetailsModal);

  const overlay = document.getElementById("adminRequestDetailsModal");
  overlay?.addEventListener("click", (e) => { if (e.target === overlay) closeDetailsModal(); });

  // Approve/Reject/Delete in modal
  document.getElementById("adminModalRejectBtn")?.addEventListener("click", () => {
    const id = activeRequestId;
    if (!id) return;

    openActionConfirmModal({
      title: "Reject Request",
      message: "Are you sure you want to reject this promissory request?",
      confirmText: "Reject",
      onConfirm: async () => {
        await updateRequestStatusFirestore(id, "rejected");
        if (!updateRequestLocally(id, {
          status: "rejected",
          reviewedAt: new Date().toISOString(),
        })) {
          await loadPromissoryRequests();
        }
        openDetailsModal(id);
      }
    });
  });

  document.getElementById("adminModalApproveBtn")?.addEventListener("click", () => {
    const id = activeRequestId;
    if (!id) return;

    openActionConfirmModal({
      title: "Approve Request",
      message: "Are you sure you want to approve this promissory request?",
      confirmText: "Approve",
      onConfirm: async () => {
        await updateRequestStatusFirestore(id, "approved");
        if (!updateRequestLocally(id, {
          status: "approved",
          reviewedAt: new Date().toISOString(),
        })) {
          await loadPromissoryRequests();
        }
        closeDetailsModal();
      }
    });
  });

  document.getElementById("adminModalDeleteBtn")?.addEventListener("click", () => {
    const id = activeRequestId;
    if (!id) return;

    openActionConfirmModal({
      title: "Delete Request",
      message: "This will permanently remove this request. Continue?",
      confirmText: "Delete Request",
      onConfirm: async () => {
        await deleteRequestFirestore(id);
        if (!removeRequestLocally(id)) {
          await loadPromissoryRequests();
        }
      }
    });
  });

  // confirm modal buttons
  document.getElementById("adminConfirmCancelBtn")?.addEventListener("click", closeActionConfirmModal);
  document.getElementById("adminConfirmXBtn")?.addEventListener("click", closeActionConfirmModal);
  document.getElementById("adminConfirmSubmitBtn")?.addEventListener("click", finalizeActionConfirm);

  const confirmOverlay = document.getElementById("adminActionConfirmModal");
  confirmOverlay?.addEventListener("click", (e) => { if (e.target === confirmOverlay) closeActionConfirmModal(); });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && activeRequestId) closeDetailsModal();
    if (event.key === "Escape" && pendingActionConfirm) closeActionConfirmModal();
  });
}

/* --------------------------
   Init
-------------------------- */

function init() {
  if (!window.db) {
    console.error("window.db missing. Check firebase-config.js");
    notifyUser("Promissory requests are unavailable right now. Please try again.", "error");
    return;
  }

  bindEvents();
  filteredRequests = [];
  renderRequests();

  void loadPromissoryRequests();
}

document.addEventListener("DOMContentLoaded", init);
