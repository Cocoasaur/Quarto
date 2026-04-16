/**
 * TENANT Support Tickets
 * - Submit ticket to Firestore: supportTickets
 * - My Tickets: list cards where tenantID == auth.uid
 * - View Details modal
 * - Cancel (delete) only when status == "pending"
 */

const SUPPORT_TICKETS_COLLECTION = "supportTickets";

let myTickets = [];
let unsubscribeMyTickets = null;
let activeTicketId = null;
let usingFallbackMyTicketsQuery = false;
let cachedAssignedRoomNumber = "";
let authStateUnsubscribe = null;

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

  if (typeof unsubscribeMyTickets === "function") {
    unsubscribeMyTickets();
    unsubscribeMyTickets = null;
  }

  const dataStore = window.QuartoDataStore;
  const applyTicketRows = (rows) => {
    myTickets = (Array.isArray(rows) ? rows : [])
      .map((row) => ({ id: row.id, ...row }))
      .sort((a, b) => getSortableTimestamp(b.createdAt || b.timestamp) - getSortableTimestamp(a.createdAt || a.timestamp));
    updateTicketCount();
    renderMyTickets();
  };

  if (dataStore?.subscribe && dataStore?.getData) {
    usingFallbackMyTicketsQuery = false;
    applyTicketRows(dataStore.getData(SUPPORT_TICKETS_COLLECTION));
    unsubscribeMyTickets = dataStore.subscribe(SUPPORT_TICKETS_COLLECTION, applyTicketRows);
    return;
  }

  const bindSortedQuery = () =>
    window.db
      .collection(SUPPORT_TICKETS_COLLECTION)
      .where("tenantID", "==", user.uid)
      .orderBy("createdAt", "desc")
      .onSnapshot(
        (snap) => {
          myTickets = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
          updateTicketCount();
          renderMyTickets();
        },
        (err) => {
          const isMissingIndex =
            err?.code === "failed-precondition" || /index/i.test(String(err?.message || ""));
          if (isMissingIndex && !usingFallbackMyTicketsQuery) {
            usingFallbackMyTicketsQuery = true;
            console.warn("Missing composite index for My Tickets query. Falling back to client-side sort.", err);
            if (typeof unsubscribeMyTickets === "function") {
              unsubscribeMyTickets();
            }
            unsubscribeMyTickets = bindFallbackQuery();
            return;
          }
          console.error("My Tickets listener error:", err);
          notifyUser("Failed to load My Tickets. Check console (F12) for Firestore index/rules error.", "error");
        }
      );

  const bindFallbackQuery = () =>
    window.db
      .collection(SUPPORT_TICKETS_COLLECTION)
      .where("tenantID", "==", user.uid)
      .onSnapshot(
        (snap) => {
          myTickets = snap.docs
            .map((doc) => ({ id: doc.id, ...doc.data() }))
            .sort((a, b) => getSortableTimestamp(b.createdAt || b.timestamp) - getSortableTimestamp(a.createdAt || a.timestamp));
          updateTicketCount();
          renderMyTickets();
        },
        (err) => {
          console.error("My Tickets fallback listener error:", err);
          notifyUser("Failed to load My Tickets. Check console (F12) for Firestore rules error.", "error");
        }
      );

  usingFallbackMyTicketsQuery = false;
  unsubscribeMyTickets = bindSortedQuery();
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
    notifyUser("Ticket cancelled.", "success");
    if (activeTicketId === ticketId) closeTicketDetailsModal();
  } catch (err) {
    console.error("Ticket cancellation failed:", err);
    notifyUser("Ticket cancellation failed. Check Firestore rules.", "error");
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
   Submit
----------------------- */

async function handleTicketSubmit(event) {
  event.preventDefault();

  if (!window.auth || !window.db) {
    notifyUser("Firebase not initialized. Check firebase-config.js", "error");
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
  const contactNumber = document.getElementById("ticketContactNumber")?.value?.trim() ?? "";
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
  const rawContact = contactNumber.replace(/[^0-9]/g, "");
  if (rawContact.length !== 12 || !rawContact.startsWith("63")) {
    notifyUser("Contact number must be a valid Philippine number (+63 followed by 10 digits).", "error");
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
      createdAt: firebase.firestore.FieldValue.serverTimestamp(),
    };

    const docRef = await window.db.collection(SUPPORT_TICKETS_COLLECTION).add(ticketPayload);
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
        ...ticketPayload,
        createdAt: new Date().toISOString(),
      },
    }, actor);

    await clearTicketForm();
    openTicketSubmitSuccessModal();
  } catch (err) {
    console.error("Ticket submit failed:", err);
    notifyUser("Ticket submit failed. Check console (F12) for Firestore rules/index errors.", "error");
  }
}

/* -----------------------
   Init
----------------------- */

document.addEventListener("DOMContentLoaded", () => {
  document.getElementById("ticketForm")?.addEventListener("submit", handleTicketSubmit);
  document.getElementById("clearTicketFormBtn")?.addEventListener("click", clearTicketForm);
  document.getElementById("ticketModalCloseBtn")?.addEventListener("click", closeTicketDetailsModal);
  document.getElementById("ticketModalXBtn")?.addEventListener("click", closeTicketDetailsModal);
  document.getElementById("ticketSubmitSuccessContinueBtn")?.addEventListener("click", closeTicketSubmitSuccessModal);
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
        if (typeof unsubscribeMyTickets === "function") {
          unsubscribeMyTickets();
          unsubscribeMyTickets = null;
        }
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

  window.addEventListener("beforeunload", () => {
    if (typeof unsubscribeMyTickets === "function") {
      unsubscribeMyTickets();
      unsubscribeMyTickets = null;
    }
    if (typeof authStateUnsubscribe === "function") {
      authStateUnsubscribe();
      authStateUnsubscribe = null;
    }
  });
});
