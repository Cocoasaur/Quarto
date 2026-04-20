/**
 * TENANT Support Tickets
 * - Submit ticket to Firestore: supportTickets
 * - My Tickets: list cards where tenantID == auth.uid
 * - View Details modal
 * - Cancel (delete) only when status == "pending"
 */

const SUPPORT_TICKETS_COLLECTION = "supportTickets";
const TICKETS_STORAGE_KEY = "quarto_tickets";

let myTickets = [];
let unsubscribeMyTickets = null;
let activeTicketId = null;
let usingFallbackMyTicketsQuery = false;
let cachedAssignedRoomNumber = "";
let authStateUnsubscribe = null;
let ticketRefreshPromise = null;

/* -----------------------
   Helpers
----------------------- */

function safeText(value, fallback = "N/A") {
  const text = String(value ?? "").trim();
  return text ? text : fallback;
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
  const session = window.QuartoState?.getActiveSession?.() || {};
  const tenantName = [session.firstName, session.lastName].filter(Boolean).join(" ").trim()
    || user?.displayName
    || user?.email
    || "Tenant";

  return {
    uid: String(user?.uid || session.uid || "").trim(),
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

  if (typeof value === "object" && value !== null && typeof value.toDate === "function") {
    const dateFromTimestamp = value.toDate();
    return Number.isNaN(dateFromTimestamp.getTime())
      ? "N/A"
      : dateFromTimestamp.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
  }

  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? "N/A"
    : parsed.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

function getSortableTimestamp(value) {
  if (!value) return 0;
  if (typeof value === "object" && value !== null && typeof value.toDate === "function") {
    const dateFromTimestamp = value.toDate();
    return Number.isNaN(dateFromTimestamp.getTime()) ? 0 : dateFromTimestamp.getTime();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? 0 : parsed.getTime();
}

function parseStoredTickets() {
  try {
    const parsed = JSON.parse(localStorage.getItem(TICKETS_STORAGE_KEY) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    console.warn("Could not parse stored tenant tickets:", error);
    return [];
  }
}

function saveStoredTickets(rows) {
  try {
    localStorage.setItem(TICKETS_STORAGE_KEY, JSON.stringify(Array.isArray(rows) ? rows : []));
  } catch (error) {
    console.warn("Could not persist tenant tickets:", error);
  }
}

function applyTicketRows(rows, options = {}) {
  myTickets = (Array.isArray(rows) ? rows : [])
    .map((row) => ({ id: row.id, ...row }))
    .sort((a, b) => getSortableTimestamp(b.createdAt || b.timestamp) - getSortableTimestamp(a.createdAt || a.timestamp));

  if (!options.skipStorageSync) {
    saveStoredTickets(myTickets);
  }

  updateTicketCount();
  renderMyTickets();
}

function setTicketRefreshButtonState(isLoading) {
  const refreshBtn = document.getElementById("refreshTenantTicketsBtn");
  if (!refreshBtn) return;

  refreshBtn.disabled = isLoading;
  refreshBtn.classList.toggle("is-loading", isLoading);
  refreshBtn.textContent = isLoading ? "Refreshing..." : "Refresh";
}

function normalizeTicketStatus(ticket) {
  const status = String(ticket?.status || "").trim().toLowerCase();
  if (status) return status;

  if (ticket?.isRead === true || ticket?.read === true) return "read";
  return "pending";
}

function formatTicketStatusLabel(status) {
  const labels = {
    pending: "Pending",
    approved: "Approved",
    rejected: "Rejected",
    read: "Read by Admin",
    in_progress: "In Progress",
    resolved: "Resolved",
    cancelled: "Cancelled",
    closed: "Closed",
  };

  if (labels[status]) return labels[status];
  if (!status) return "Pending";
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function normalizeCategoryForStorage(raw) {
  const key = String(raw || "").trim().toLowerCase();
  const labels = {
    maintenance: "Maintenance",
    electrical: "Electrical",
    plumbing: "Plumbing",
    other: "Other",
  };

  return labels[key] || safeText(raw, "");
}

function normalizePriorityForStorage(raw) {
  const key = String(raw || "").trim().toLowerCase();
  const labels = {
    low: "Low",
    medium: "Medium",
    high: "High",
  };

  return labels[key] || safeText(raw, "");
}

function normalizeRoomNumberValue(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return "";

  const numeric = Number(text);
  if (Number.isFinite(numeric) && numeric > 0) return String(numeric);

  return text;
}

function setTicketRoomInput(roomNumber) {
  const roomInput = document.getElementById("ticketRoomNumber");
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
      const room = readRoomFromRecord(tenantSnap.data() || {});
      if (room) return room;
    }
  } catch (error) {
    console.warn("Could not fetch assigned room from tenants:", error);
  }

  return "";
}

async function populateAssignedRoomForTicket(user) {
  cachedAssignedRoomNumber = await fetchAssignedRoomForUser(user);
  setTicketRoomInput(cachedAssignedRoomNumber);
}

/* -----------------------
   Tabs
----------------------- */

function switchTicketTab(tabName, evt) {
  document.querySelectorAll(".tab-content").forEach((content) => content.classList.remove("active"));
  document.querySelectorAll(".tab-btn").forEach((button) => button.classList.remove("active"));

  const selectedTab = document.getElementById(`${tabName}-tab`);
  if (!selectedTab) {
    console.error("Ticket tab not found:", `${tabName}-tab`);
    return;
  }
  selectedTab.classList.add("active");

  if (evt?.currentTarget) {
    evt.currentTarget.classList.add("active");
  } else {
    const fallbackBtn = tabName === "submit"
      ? document.getElementById("submitTicketTabBtn")
      : document.getElementById("myTicketsTabBtn");
    fallbackBtn?.classList.add("active");
  }

  if (tabName === "my-tickets") {
    renderMyTickets();
    updateTicketCount();
  }
}
window.switchTicketTab = switchTicketTab;

/* -----------------------
   Firestore: listener
----------------------- */

function startMyTicketsListener(user) {
  if (!window.db) return;
  void refreshMyTickets(user, { showError: true });
}

async function fetchMyTicketsOnce(user) {
  if (!window.db || !user?.uid) {
    return [];
  }

  const snapshot = await window.db
    .collection(SUPPORT_TICKETS_COLLECTION)
    .where("tenantID", "==", user.uid)
    .where("isDeleted", "==", false)
    .orderBy("createdAt", "desc")
    .limit(20)
    .get();

  return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
}

async function refreshMyTickets(user, options = {}) {
  if (!user?.uid) return [];
  if (ticketRefreshPromise) return ticketRefreshPromise;

  ticketRefreshPromise = (async () => {
    setTicketRefreshButtonState(true);

    try {
      const rows = await fetchMyTicketsOnce(user);
      applyTicketRows(rows);
      return rows;
    } catch (err) {
      console.error("My Tickets fetch error:", err);
      const cachedRows = parseStoredTickets();
      applyTicketRows(cachedRows, { skipStorageSync: true });

      if (options?.showError !== false) {
        notifyUser(getErrorMessage(err, "Failed to load My Tickets."), "error");
      }
      return cachedRows;
    } finally {
      setTicketRefreshButtonState(false);
      ticketRefreshPromise = null;
    }
  })();

  return ticketRefreshPromise;
}

/* -----------------------
   UI: badge + cards
----------------------- */

function updateTicketCount() {
  const badge = document.getElementById("ticketCount");
  if (badge) badge.textContent = String(myTickets.length);
}

function renderMyTickets() {
  const list = document.getElementById("ticketsList");
  if (!list) return;

  if (!Array.isArray(myTickets) || myTickets.length === 0) {
    list.innerHTML = '<p class="empty-state">No tickets submitted at this time.</p>';
    return;
  }

  list.innerHTML = myTickets
    .map((ticket) => {
      const status = normalizeTicketStatus(ticket);
      const submittedOn = formatDateFromAny(ticket.createdAt || ticket.timestamp);
      const canCancel = status === "pending";
      const statusLabel = formatTicketStatusLabel(status);

      return `
        <article class="ticket-card" data-ticket-id="${ticket.id}">
          <div class="ticket-header">
            <div>
              <p class="ticket-title">${safeText(ticket.subject, "Untitled Ticket")}</p>
              <p class="ticket-date">Submitted ${submittedOn}</p>
            </div>
            <span class="ticket-status ${status}">${statusLabel}</span>
          </div>

          <p class="ticket-meta">
            <strong>Category:</strong> ${safeText(ticket.category)} |
            <strong>Room:</strong> ${safeText(ticket.roomNumber)}
          </p>
          <p class="ticket-description-preview">${safeText(ticket.detailedDescription)}</p>

          <div class="ticket-actions">
            <button type="button" class="btn-view-details" data-action="view-ticket-details" data-ticket-id="${ticket.id}">
              View Full Details
            </button>
            <button type="button" class="btn btn-danger" data-action="cancel-ticket" data-ticket-id="${ticket.id}" ${canCancel ? "" : "disabled"}>
              Cancel Ticket
            </button>
          </div>

          ${canCancel ? "" : '<p class="ticket-note">Cancellation is unavailable once admin has read/reviewed this ticket.</p>'}
        </article>
      `;
    })
    .join("");
}

/* -----------------------
   Modal: ticket details
----------------------- */

function openTicketDetailsModal(ticketId) {
  const ticket = myTickets.find((item) => item.id === ticketId);
  const modal = document.getElementById("tenantTicketDetailsModal");
  if (!ticket || !modal) return;

  activeTicketId = ticketId;
  const status = normalizeTicketStatus(ticket);

  const statusEl = document.getElementById("tenantTicketModalStatus");
  statusEl.textContent = formatTicketStatusLabel(status);
  statusEl.className = `ticket-status ${status}`;

  document.getElementById("tenantTicketModalSubject").textContent = safeText(ticket.subject);
  document.getElementById("tenantTicketModalCategory").textContent = safeText(ticket.category);
  document.getElementById("tenantTicketModalPriority").textContent = safeText(ticket.priority);
  document.getElementById("tenantTicketModalRoom").textContent = safeText(ticket.roomNumber);
  document.getElementById("tenantTicketModalContact").textContent = safeText(ticket.contactNumber);
  document.getElementById("tenantTicketModalEmail").textContent = safeText(ticket.emailAddress);
  document.getElementById("tenantTicketModalDescription").textContent = safeText(ticket.detailedDescription);
  document.getElementById("tenantTicketModalSubmittedOn").textContent =
    `Submitted on ${formatDateFromAny(ticket.createdAt || ticket.timestamp)}`;

  modal.classList.add("active");
  document.body.classList.add("modal-open");
}

function closeTicketDetailsModal() {
  const modal = document.getElementById("tenantTicketDetailsModal");
  if (!modal) return;

  activeTicketId = null;
  modal.classList.remove("active");
  document.body.classList.remove("modal-open");
}

/* -----------------------
   Modal: submit success
----------------------- */

function openTicketSubmitSuccessModal() {
  const modal = document.getElementById("ticketSubmitSuccessModal");
  if (!modal) {
    switchTicketTab("my-tickets");
    return;
  }

  modal.classList.add("active");
  document.body.classList.add("modal-open");
}

function closeTicketSubmitSuccessModal() {
  const modal = document.getElementById("ticketSubmitSuccessModal");
  if (modal) {
    modal.classList.remove("active");
  }
  document.body.classList.remove("modal-open");
  switchTicketTab("my-tickets");
}

/* -----------------------
   Ticket actions
----------------------- */

async function cancelTenantTicket(ticketId) {
  const ticket = myTickets.find((item) => item.id === ticketId);
  if (!ticket) return;

  const status = normalizeTicketStatus(ticket);
  if (status !== "pending") {
    notifyUser("You can only cancel a pending ticket.", "error");
    return;
  }

  const ok = await requestConfirmation("Cancel this ticket? This will delete it.", {
    title: "Cancel Ticket",
    confirmText: "Cancel Ticket",
    cancelText: "Keep Ticket",
    confirmVariant: "danger",
  });
  if (!ok) return;

  try {
    await window.db.collection(SUPPORT_TICKETS_COLLECTION).doc(ticketId).delete();
    const actor = getTenantAuditActor(window.auth?.currentUser || null);
    window.QuartoState?.recordAuditLog?.({
      action: "support_ticket_cancelled",
      icon: "🧾",
      summaryText: `Cancelled support ticket "${safeText(ticket.subject, "Untitled Ticket")}"`,
      details: "Cancelled a pending support ticket.",
      targetType: "support_ticket",
      targetId: String(ticketId),
      targetLabel: safeText(ticket.subject, "Untitled Ticket"),
      actorRole: "tenant",
      actorUid: actor.uid,
      actorName: actor.actorName,
      before: ticket,
      after: null,
    }, actor);
    applyTicketRows(myTickets.filter((item) => item.id !== ticketId));
    notifyUser("Ticket cancelled.", "success");
    if (activeTicketId === ticketId) closeTicketDetailsModal();
  } catch (err) {
    console.error("Ticket cancellation failed:", err);
    notifyUser(getErrorMessage(err, "Ticket cancellation failed."), "error");
  }
}

async function clearTicketForm() {
  document.getElementById("ticketForm")?.reset();

  const user = window.auth?.currentUser;
  if (user?.email) {
    const emailInput = document.getElementById("ticketEmailAddress");
    if (emailInput) emailInput.value = user.email;
  }

  if (user) {
    await populateAssignedRoomForTicket(user);
  } else {
    setTicketRoomInput("");
  }
}

function initContactNumberInput() {
  const input = document.getElementById("ticketContactNumber");
  if (!input) return;

  window.QuartoPhone?.applyPhoneInput?.(input);
}

/* -----------------------
   Submit
----------------------- */

async function handleTicketSubmit(event) {
  event.preventDefault();

  if (!window.auth || !window.db) {
    notifyUser("Support tickets are unavailable right now. Please try again.", "error");
    return;
  }

  const user = window.auth.currentUser;
  if (!user) {
    notifyUser("You must be logged in to submit a ticket.", "error");
    return;
  }

  const subject = document.getElementById("ticketSubject")?.value?.trim() ?? "";
  const categoryRaw = document.getElementById("ticketCategory")?.value ?? "";
  const priorityRaw = document.getElementById("ticketPriority")?.value ?? "";
  const roomNumberInput = document.getElementById("ticketRoomNumber")?.value?.trim() ?? "";
  const roomNumber = normalizeRoomNumberValue(roomNumberInput || cachedAssignedRoomNumber);
  const rawContactNumber = document.getElementById("ticketContactNumber")?.value?.trim() ?? "";
  const contactNumber = window.QuartoPhone?.formatPhone?.(rawContactNumber) || rawContactNumber;
  const emailAddress = document.getElementById("ticketEmailAddress")?.value?.trim() ?? "";
  const detailedDescription = document.getElementById("ticketDetailedDescription")?.value?.trim() ?? "";

  const category = normalizeCategoryForStorage(categoryRaw);
  const priority = normalizePriorityForStorage(priorityRaw);

  if (!subject || !category || !priority || !roomNumber || !contactNumber || !emailAddress || !detailedDescription) {
    if (!roomNumber) {
      notifyUser("No room assigned yet. Please contact admin to assign your room before submitting.", "error");
      return;
    }
    notifyUser("Please fill in all required fields.", "error");
    return;
  }

  // Validate contact number: must be +63 + 10 digits
  if (!window.QuartoPhone?.isValidPhone?.(contactNumber)) {
    notifyUser("Contact number must be in format +63 912 345 6789.", "error");
    return;
  }

  try {
    const ticketPayload = {
      tenantID: user.uid,
      subject,
      category,
      priority,
      roomNumber,
      contactNumber,
      emailAddress,
      detailedDescription,
      status: "pending",
      isDeleted: false,
      createdAt: firebase.firestore.FieldValue.serverTimestamp(),
    };

    const docRef = await window.db.collection(SUPPORT_TICKETS_COLLECTION).add(ticketPayload);
    const localTicket = {
      id: docRef.id,
      ...ticketPayload,
      createdAt: new Date().toISOString(),
    };
    const actor = getTenantAuditActor(user);
    window.QuartoState?.recordAuditLog?.({
      action: "support_ticket_submitted",
      icon: "🎫",
      summaryText: `Submitted support ticket "${subject}"`,
      details: `Submitted a ${priority} priority ${category} ticket.`,
      targetType: "support_ticket",
      targetId: docRef.id,
      targetLabel: subject,
      actorRole: "tenant",
      actorUid: actor.uid,
      actorName: actor.actorName,
      before: null,
      after: {
        ...localTicket,
      },
    }, actor);

    applyTicketRows([localTicket, ...myTickets]);
    await clearTicketForm();
    openTicketSubmitSuccessModal();
  } catch (err) {
    console.error("Ticket submit failed:", err);
    notifyUser(getErrorMessage(err, "Ticket submit failed. Please try again."), "error");
  }
}

/* -----------------------
   Init
----------------------- */

document.addEventListener("DOMContentLoaded", () => {
  applyTicketRows(parseStoredTickets(), { skipStorageSync: true });
  document.getElementById("ticketForm")?.addEventListener("submit", handleTicketSubmit);
  document.getElementById("clearTicketFormBtn")?.addEventListener("click", clearTicketForm);
  document.getElementById("ticketModalCloseBtn")?.addEventListener("click", closeTicketDetailsModal);
  document.getElementById("ticketModalXBtn")?.addEventListener("click", closeTicketDetailsModal);
  document.getElementById("ticketSubmitSuccessContinueBtn")?.addEventListener("click", closeTicketSubmitSuccessModal);
  document.getElementById("refreshTenantTicketsBtn")?.addEventListener("click", () => {
    const user = window.auth?.currentUser || null;
    if (!user) return;
    void refreshMyTickets(user, { showError: true });
  });
  setTicketRoomInput(cachedAssignedRoomNumber);

  document.getElementById("ticketsList")?.addEventListener("click", (event) => {
    const viewBtn = event.target.closest('[data-action="view-ticket-details"]');
    if (viewBtn) {
      openTicketDetailsModal(viewBtn.dataset.ticketId);
      return;
    }

    const cancelBtn = event.target.closest('[data-action="cancel-ticket"]');
    if (cancelBtn) {
      cancelTenantTicket(cancelBtn.dataset.ticketId);
    }
  });

  const detailsOverlay = document.getElementById("tenantTicketDetailsModal");
  detailsOverlay?.addEventListener("click", (event) => {
    if (event.target === detailsOverlay) closeTicketDetailsModal();
  });

  const submitSuccessOverlay = document.getElementById("ticketSubmitSuccessModal");
  submitSuccessOverlay?.addEventListener("click", (event) => {
    if (event.target === submitSuccessOverlay) closeTicketSubmitSuccessModal();
  });

  initContactNumberInput();

  if (window.auth && window.db) {
    authStateUnsubscribe = window.auth.onAuthStateChanged((user) => {
      if (user) {
        const emailInput = document.getElementById("ticketEmailAddress");
        if (emailInput && !emailInput.value.trim()) {
          emailInput.value = user.email || "";
        }
        populateAssignedRoomForTicket(user);
        startMyTicketsListener(user);
      } else {
        myTickets = [];
        updateTicketCount();
        renderMyTickets();
        cachedAssignedRoomNumber = "";
        setTicketRoomInput("");
      }
    });
  } else {
    console.error("Firebase missing. Check that firebase-config.js loads BEFORE this script.");
  }

  const cleanupRealtimeTickets = () => {
    if (typeof authStateUnsubscribe === "function") {
      authStateUnsubscribe();
      authStateUnsubscribe = null;
    }
  };

  window.addEventListener("beforeunload", cleanupRealtimeTickets);
  window.addEventListener("pagehide", cleanupRealtimeTickets);
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted || !window.auth?.currentUser) return;
    populateAssignedRoomForTicket(window.auth.currentUser);
    startMyTicketsListener(window.auth.currentUser);
  });
});
