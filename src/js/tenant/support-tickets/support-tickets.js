/**
 * TENANT Support Tickets (LocalStorage)
 * - Submit ticket to localStorage: quarto_tickets
 * - My Tickets: list cards where tenantID == auth.uid
 * - View Details modal
 * - Cancel updates localStorage cancellation flag (no delete)
 */

const TICKETS_STORAGE_KEY = "quarto_tickets";
const TICKET_REFRESH_INTERVAL_MS = 3000;

let myTickets = [];
let activeTicketId = null;
let activeTenantId = null;
let ticketRefreshInterval = null;
let myTicketsDateFilter = { from: "", to: "" };

/* -----------------------
   Helpers
----------------------- */

function safeText(value, fallback = "N/A") {
  const text = String(value ?? "").trim();
  return text ? text : fallback;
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

function parseDateInputToTimestamp(dateValue, endOfDay = false) {
  if (!dateValue) return null;

  const date = new Date(`${dateValue}T00:00:00`);
  if (Number.isNaN(date.getTime())) return null;

  if (endOfDay) date.setHours(23, 59, 59, 999);
  return date.getTime();
}

function isDateRangeInvalid() {
  if (!myTicketsDateFilter.from || !myTicketsDateFilter.to) return false;

  const fromTs = parseDateInputToTimestamp(myTicketsDateFilter.from);
  const toTs = parseDateInputToTimestamp(myTicketsDateFilter.to, true);
  if (fromTs === null || toTs === null) return false;
  return fromTs > toTs;
}

function getFilteredTickets() {
  const hasFrom = Boolean(myTicketsDateFilter.from);
  const hasTo = Boolean(myTicketsDateFilter.to);

  if (!hasFrom && !hasTo) return myTickets;

  const fromTs = hasFrom ? parseDateInputToTimestamp(myTicketsDateFilter.from) : null;
  const toTs = hasTo ? parseDateInputToTimestamp(myTicketsDateFilter.to, true) : null;

  return myTickets.filter((ticket) => {
    const submittedTs = getSortableTimestamp(ticket.createdAt || ticket.timestamp);
    if (!submittedTs) return false;

    if (fromTs !== null && submittedTs < fromTs) return false;
    if (toTs !== null && submittedTs > toTs) return false;
    return true;
  });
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

function getTicketReadKey(ticketId) {
  return `quarto_ticket_read_${ticketId}`;
}

function getTicketCancelledKey(ticketId) {
  return `quarto_ticket_cancelled_${ticketId}`;
}

function isStorageFlagTrue(storageKey) {
  const raw = localStorage.getItem(storageKey);
  return raw === "true";
}

function isTicketRead(ticketId) {
  return isStorageFlagTrue(getTicketReadKey(ticketId));
}

function isTicketCancelled(ticketId) {
  return isStorageFlagTrue(getTicketCancelledKey(ticketId));
}

function getEffectiveTicketStatus(ticket) {
  if (isTicketCancelled(ticket.id)) return "cancelled";
  return normalizeTicketStatus(ticket);
}

function getAllTicketsFromStorage() {
  return parseJSONArray(localStorage.getItem(TICKETS_STORAGE_KEY));
}

function setAllTicketsToStorage(tickets) {
  localStorage.setItem(TICKETS_STORAGE_KEY, JSON.stringify(tickets));
}

function generateRecordId(prefix) {
  if (window.crypto && typeof window.crypto.randomUUID === "function") {
    return window.crypto.randomUUID();
  }

  return `${prefix}_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
}

function refreshMyTicketsFromStorage() {
  if (!activeTenantId) {
    myTickets = [];
    updateTicketCount();
    renderMyTickets();
    if (activeTicketId) closeTicketDetailsModal();
    return;
  }

  myTickets = getAllTicketsFromStorage()
    .filter((ticket) => String(ticket.tenantID || "") === String(activeTenantId))
    .sort((a, b) => getSortableTimestamp(b.createdAt || b.timestamp) - getSortableTimestamp(a.createdAt || a.timestamp));

  updateTicketCount();
  renderMyTickets();

  if (!activeTicketId) return;

  const activeTicket = myTickets.find((ticket) => String(ticket.id) === String(activeTicketId));
  if (!activeTicket) {
    closeTicketDetailsModal();
    return;
  }

  updateTicketDetailsModal(activeTicket);
}

function shouldRefreshForStorageKey(storageKey) {
  if (!storageKey) return false;
  return (
    storageKey === TICKETS_STORAGE_KEY
    || storageKey.startsWith("quarto_ticket_read_")
    || storageKey.startsWith("quarto_ticket_cancelled_")
  );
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
    refreshMyTicketsFromStorage();
  }
}
window.switchTicketTab = switchTicketTab;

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

  if (isDateRangeInvalid()) {
    list.innerHTML = '<p class="empty-state">Invalid date range. \"From Date\" must be earlier than or equal to \"To Date\".</p>';
    return;
  }

  const ticketsToRender = getFilteredTickets();
  if (!ticketsToRender.length) {
    list.innerHTML = '<p class="empty-state">No tickets found for the selected date range.</p>';
    return;
  }

  list.innerHTML = ticketsToRender
    .map((ticket) => {
      const status = getEffectiveTicketStatus(ticket);
      const submittedOn = formatDateFromAny(ticket.createdAt || ticket.timestamp);
      const canCancel = status === "pending" && !isTicketRead(ticket.id);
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
            ${canCancel
              ? `<button type="button" class="btn btn-danger" data-action="cancel-ticket" data-ticket-id="${ticket.id}">Cancel Request</button>`
              : ""}
          </div>

          ${canCancel ? "" : '<p class="ticket-note">Cancellation is unavailable once admin has read/reviewed this ticket.</p>'}
        </article>
      `;
    })
    .join("");
}

function bindMyTicketDateFilter() {
  const fromInput = document.getElementById("ticketDateFrom");
  const toInput = document.getElementById("ticketDateTo");
  const clearBtn = document.getElementById("clearTicketDateFilter");

  const applyDateFilter = () => {
    myTicketsDateFilter = {
      from: fromInput?.value || "",
      to: toInput?.value || "",
    };
    renderMyTickets();
  };

  const clearDateFilter = () => {
    if (fromInput) fromInput.value = "";
    if (toInput) toInput.value = "";
    myTicketsDateFilter = { from: "", to: "" };
    renderMyTickets();
  };

  fromInput?.addEventListener("change", applyDateFilter);
  fromInput?.addEventListener("input", applyDateFilter);
  toInput?.addEventListener("change", applyDateFilter);
  toInput?.addEventListener("input", applyDateFilter);
  clearBtn?.addEventListener("click", clearDateFilter);
}

/* -----------------------
   Modal: ticket details
----------------------- */

function updateTicketDetailsModal(ticket) {
  const status = getEffectiveTicketStatus(ticket);

  const statusEl = document.getElementById("tenantTicketModalStatus");
  if (statusEl) {
    statusEl.textContent = formatTicketStatusLabel(status);
    statusEl.className = `ticket-status ${status}`;
  }

  const subjectEl = document.getElementById("tenantTicketModalSubject");
  const categoryEl = document.getElementById("tenantTicketModalCategory");
  const priorityEl = document.getElementById("tenantTicketModalPriority");
  const roomEl = document.getElementById("tenantTicketModalRoom");
  const contactEl = document.getElementById("tenantTicketModalContact");
  const emailEl = document.getElementById("tenantTicketModalEmail");
  const descriptionEl = document.getElementById("tenantTicketModalDescription");
  const submittedEl = document.getElementById("tenantTicketModalSubmittedOn");

  if (subjectEl) subjectEl.textContent = safeText(ticket.subject);
  if (categoryEl) categoryEl.textContent = safeText(ticket.category);
  if (priorityEl) priorityEl.textContent = safeText(ticket.priority);
  if (roomEl) roomEl.textContent = safeText(ticket.roomNumber);
  if (contactEl) contactEl.textContent = safeText(ticket.contactNumber);
  if (emailEl) emailEl.textContent = safeText(ticket.emailAddress);
  if (descriptionEl) descriptionEl.textContent = safeText(ticket.detailedDescription);
  if (submittedEl) submittedEl.textContent = `Submitted on ${formatDateFromAny(ticket.createdAt || ticket.timestamp)}`;
}

function openTicketDetailsModal(ticketId) {
  const ticket = myTickets.find((item) => String(item.id) === String(ticketId));
  const modal = document.getElementById("tenantTicketDetailsModal");
  if (!ticket || !modal) return;

  activeTicketId = String(ticketId);
  updateTicketDetailsModal(ticket);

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

function cancelTenantTicket(ticketId) {
  const ticket = myTickets.find((item) => String(item.id) === String(ticketId));
  if (!ticket) return;

  const status = getEffectiveTicketStatus(ticket);
  if (status !== "pending") {
    alert("You can only cancel a pending ticket.");
    return;
  }

  if (isTicketRead(ticketId)) {
    alert("Cancellation is unavailable once admin has read this ticket.");
    return;
  }

  const ok = confirm("Are you sure you want to cancel this ticket? This cannot be undone.");
  if (!ok) return;

  localStorage.setItem(getTicketCancelledKey(ticketId), "true");
  refreshMyTicketsFromStorage();

  if (activeTicketId === String(ticketId)) {
    const refreshed = myTickets.find((item) => String(item.id) === String(ticketId));
    if (refreshed) updateTicketDetailsModal(refreshed);
  }
}

function clearTicketForm() {
  document.getElementById("ticketForm")?.reset();

  const user = window.auth?.currentUser;
  if (user?.email) {
    const emailInput = document.getElementById("ticketEmailAddress");
    if (emailInput) emailInput.value = user.email;
  }
}

function initContactNumberInput() {
  const input = document.getElementById("ticketContactNumber");
  if (!input) return;

  input.addEventListener("input", () => {
    const normalized = input.value.replace(/[^\d+]/g, "");
    input.value = normalized;
  });
}

/* -----------------------
   Submit
----------------------- */

function handleTicketSubmit(event) {
  event.preventDefault();

  if (!window.auth) {
    alert("Authentication is not initialized. Check firebase-config.js");
    return;
  }

  const user = window.auth.currentUser;
  if (!user) {
    alert("You must be logged in to submit a ticket.");
    return;
  }

  const subject = document.getElementById("ticketSubject")?.value?.trim() ?? "";
  const categoryRaw = document.getElementById("ticketCategory")?.value ?? "";
  const priorityRaw = document.getElementById("ticketPriority")?.value ?? "";
  const roomNumber = document.getElementById("ticketRoomNumber")?.value?.trim() ?? "";
  const contactNumber = document.getElementById("ticketContactNumber")?.value?.trim() ?? "";
  const emailAddress = document.getElementById("ticketEmailAddress")?.value?.trim() ?? "";
  const detailedDescription = document.getElementById("ticketDetailedDescription")?.value?.trim() ?? "";

  const category = normalizeCategoryForStorage(categoryRaw);
  const priority = normalizePriorityForStorage(priorityRaw);

  if (!subject || !category || !priority || !roomNumber || !contactNumber || !emailAddress || !detailedDescription) {
    alert("Please fill in all required fields.");
    return;
  }

  const timestamp = new Date().toISOString();
  const newTicket = {
    id: generateRecordId("ticket"),
    tenantID: user.uid,
    tenantName: safeText(user.displayName, user.email || "Unknown Tenant"),
    tenantEmail: safeText(user.email, emailAddress),
    subject,
    category,
    priority,
    roomNumber,
    contactNumber,
    emailAddress,
    detailedDescription,
    status: "pending",
    createdAt: timestamp,
    timestamp,
  };

  const allTickets = getAllTicketsFromStorage();
  allTickets.push(newTicket);
  setAllTicketsToStorage(allTickets);

  clearTicketForm();
  openTicketSubmitSuccessModal();
  refreshMyTicketsFromStorage();
}

function setupReactiveTicketRefresh() {
  window.addEventListener("storage", (event) => {
    if (shouldRefreshForStorageKey(event.key)) {
      refreshMyTicketsFromStorage();
    }
  });

  window.addEventListener("focus", refreshMyTicketsFromStorage);

  if (ticketRefreshInterval) {
    clearInterval(ticketRefreshInterval);
  }

  ticketRefreshInterval = window.setInterval(refreshMyTicketsFromStorage, TICKET_REFRESH_INTERVAL_MS);

  window.addEventListener("beforeunload", () => {
    if (ticketRefreshInterval) {
      clearInterval(ticketRefreshInterval);
      ticketRefreshInterval = null;
    }
  });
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
  bindMyTicketDateFilter();
  setupReactiveTicketRefresh();

  if (window.auth && typeof window.auth.onAuthStateChanged === "function") {
    window.auth.onAuthStateChanged((user) => {
      activeTenantId = user?.uid || null;

      const emailInput = document.getElementById("ticketEmailAddress");
      if (emailInput && user?.email && !emailInput.value.trim()) {
        emailInput.value = user.email;
      }

      refreshMyTicketsFromStorage();
    });
  } else {
    console.error("Auth missing. Check that firebase-config.js loads BEFORE this script.");
    refreshMyTicketsFromStorage();
  }
});
