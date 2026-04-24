(function () {
    "use strict";

    const MODULE_CATALOG = {
        admin: [
            { id: "dashboard", title: "Dashboard", description: "Read key metrics, chart trends, and export a quick overview report.", icon: "DB", docPath: "../documentations/admin/dashboard.html" },
            { id: "tenants", title: "Tenants", description: "Manage active tenants, approvals, archived records, and tenant actions.", icon: "TN", docPath: "../documentations/admin/tenants.html" },
            { id: "rooms", title: "Rooms", description: "Track room availability, room cards, statuses, and room maintenance states.", icon: "RM", docPath: "../documentations/admin/rooms.html" },
            { id: "payments", title: "Payments", description: "Record payments, monitor balances, filter records, and print history.", icon: "PM", docPath: "../documentations/admin/payments.html" },
            { id: "inbox", title: "Inbox", description: "Review announcements, profile updates, tickets, and promissory requests.", icon: "IB", docPath: "../documentations/admin/inbox.html" },
            { id: "audit-logs", title: "Audit Logs", description: "Search activity history, narrow by date, and review log entries.", icon: "AL", docPath: "../documentations/admin/audit-logs.html" },
            { id: "reports", title: "Reports", description: "Generate report previews, switch periods, export PDFs, and print.", icon: "RP", docPath: "../documentations/admin/reports.html" },
            { id: "settings", title: "Settings", description: "Update property details, payment defaults, and notification rules.", icon: "ST", docPath: "../documentations/admin/settings.html" }
        ],
        tenant: [
            { id: "dashboard", title: "Dashboard", description: "Check your room details, payment status, recent payments, and announcements.", icon: "DB", docPath: "../documentations/tenant/dashboard.html" },
            { id: "my-payments", title: "My Payments", description: "Review balances, search payment history, and print your records.", icon: "PY", docPath: "../documentations/tenant/my-payments.html" },
            { id: "support-tickets", title: "Support Tickets", description: "Submit new concerns, filter past tickets, and review ticket details.", icon: "TK", docPath: "../documentations/tenant/support-tickets.html" },
            { id: "promissory-request", title: "Promissory Request", description: "Request a payment extension and track your request history.", icon: "PR", docPath: "../documentations/tenant/promissory-request.html" },
            { id: "status", title: "Status", description: "See your room information, payment status, and refresh the latest account view.", icon: "ST", docPath: "../documentations/tenant/status.html" },
            { id: "inbox", title: "Inbox", description: "Read admin announcements, filter categories, and open message details.", icon: "IB", docPath: "../documentations/tenant/inbox.html" },
            { id: "tenant-profile", title: "My Profile", description: "Update your personal details and confirm which fields are editable.", icon: "PF", docPath: "../documentations/tenant/tenant-profile.html" }
        ]
    };

    const FALLBACK_PLACEHOLDER_IMAGE = "data:image/svg+xml;charset=UTF-8," + encodeURIComponent(`
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900" role="img" aria-label="Replace with screenshot">
            <defs>
                <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0%" stop-color="#ffffff"/>
                    <stop offset="100%" stop-color="#e7f0f8"/>
                </linearGradient>
            </defs>
            <rect width="1600" height="900" rx="42" fill="url(#bg)"/>
            <rect x="96" y="72" width="1408" height="756" rx="36" fill="#f8fbfe" stroke="#b7cee2" stroke-width="8"/>
            <rect x="96" y="72" width="1408" height="18" rx="9" fill="#0f4c81"/>
            <rect x="330" y="190" width="940" height="340" rx="28" fill="#eef5fb" stroke="#b7cee2" stroke-width="6"/>
            <path d="M430 470 L640 300 L800 438 L980 256 L1180 470" fill="none" stroke="#4d759c" stroke-width="18" stroke-linecap="round" stroke-linejoin="round"/>
            <circle cx="1070" cy="300" r="38" fill="#f0bc46"/>
            <rect x="420" y="584" width="760" height="16" rx="8" fill="#d8e5f0"/>
            <rect x="420" y="630" width="690" height="16" rx="8" fill="#d8e5f0"/>
            <rect x="420" y="676" width="730" height="16" rx="8" fill="#d8e5f0"/>
            <text x="800" y="720" text-anchor="middle" font-family="Arial, sans-serif" font-size="74" font-weight="700" fill="#0f4c81" letter-spacing="2">REPLACE WITH SCREENSHOT</text>
        </svg>
    `);

    let modal = null;
    let modalBody = null;
    let modalState = null;
    let modalTitle = null;
    let modalEyebrow = null;
    let closeButton = null;
    let lastTrigger = null;
    let activeRequestId = 0;

    function getRoleLabel(role) {
        return role === "tenant" ? "Tenant Module Help" : "Admin Module Help";
    }

    function setModalState(message, tone) {
        if (!modalState) return;
        modalState.hidden = false;
        modalState.textContent = message;
        modalState.className = "help-modal__state" + (tone === "error" ? " is-error" : "");
    }

    function clearModalState() {
        if (!modalState) return;
        modalState.hidden = true;
        modalState.textContent = "";
        modalState.className = "help-modal__state";
    }

    function openModal(trigger) {
        if (!modal) return;
        lastTrigger = trigger || document.activeElement;
        modal.hidden = false;
        document.body.classList.add("help-modal-open");
        closeButton?.focus();
    }

    function closeModal() {
        if (!modal || modal.hidden) return;
        activeRequestId += 1;
        modal.hidden = true;
        document.body.classList.remove("help-modal-open");
        clearModalState();
        if (modalBody) {
            modalBody.innerHTML = "";
        }

        if (lastTrigger && typeof lastTrigger.focus === "function") {
            lastTrigger.focus();
        }
        lastTrigger = null;
    }

    function getFreshDocUrl(docPath) {
        const url = new URL(docPath, window.location.href);
        url.searchParams.set("_ts", String(Date.now()));
        return url.href;
    }

    function wirePlaceholderImages(container) {
        if (!container) return;

        container.querySelectorAll(".help-doc__placeholder-image").forEach((image) => {
            image.decoding = "async";
            image.addEventListener("error", () => {
                if (image.dataset.fallbackApplied === "true") return;
                image.dataset.fallbackApplied = "true";
                image.src = FALLBACK_PLACEHOLDER_IMAGE;
            }, { once: true });
        });
    }

    async function fetchDocContent(docPath) {
        const response = await fetch(getFreshDocUrl(docPath), { cache: "no-store" });
        if (!response.ok) {
            throw new Error("Could not load help documentation.");
        }

        return response.text();
    }

    async function openModuleDoc(module, role, trigger) {
        if (!modalBody || !modalTitle || !modalEyebrow) return;
        const requestId = activeRequestId + 1;
        activeRequestId = requestId;

        modalTitle.textContent = module.title;
        modalEyebrow.textContent = getRoleLabel(role);
        modalBody.innerHTML = "";
        setModalState("Loading documentation...", "info");
        openModal(trigger);

        try {
            const html = await fetchDocContent(module.docPath);
            if (requestId !== activeRequestId) return;
            clearModalState();
            modalBody.innerHTML = html;
            wirePlaceholderImages(modalBody);
            modalBody.focus();
        } catch (error) {
            if (requestId !== activeRequestId) return;
            modalBody.innerHTML = "";
            setModalState("The documentation for this module could not be loaded. Check that the HTML partial exists and try again.", "error");
            console.error(error);
        }
    }

    function createHelpCard(module) {
        const card = document.createElement("button");
        card.type = "button";
        card.className = "help-card";
        card.dataset.moduleId = module.id;
        card.setAttribute("aria-label", "Open help for " + module.title);

        const icon = document.createElement("span");
        icon.className = "help-card__icon";
        icon.setAttribute("aria-hidden", "true");
        icon.textContent = module.icon;

        const content = document.createElement("span");
        content.className = "help-card__content";

        const title = document.createElement("span");
        title.className = "help-card__title";
        title.textContent = module.title;

        const description = document.createElement("span");
        description.className = "help-card__description";
        description.textContent = module.description;

        content.appendChild(title);
        content.appendChild(description);
        card.appendChild(icon);
        card.appendChild(content);

        return card;
    }

    function renderHelpCards(role) {
        const grid = document.getElementById("helpModuleGrid");
        const modules = MODULE_CATALOG[role];

        if (!grid) return;

        if (!Array.isArray(modules) || modules.length === 0) {
            const emptyState = document.createElement("p");
            emptyState.className = "help-empty-state";
            emptyState.textContent = "No documentation modules are configured for this page.";
            grid.replaceChildren(emptyState);
            return;
        }

        const fragment = document.createDocumentFragment();
        modules.forEach((module) => {
            const card = createHelpCard(module);
            card.addEventListener("click", () => {
                void openModuleDoc(module, role, card);
            });
            fragment.appendChild(card);
        });

        grid.replaceChildren(fragment);
    }

    function bindModalEvents() {
        if (!modal || !closeButton) return;

        closeButton.addEventListener("click", closeModal);

        modal.addEventListener("click", (event) => {
            if (event.target === modal) {
                closeModal();
            }
        });

        document.addEventListener("keydown", (event) => {
            if (event.key === "Escape" && modal && !modal.hidden) {
                closeModal();
            }
        });
    }

    function init() {
        const role = document.body?.dataset?.helpRole || "";
        if (!MODULE_CATALOG[role]) {
            return;
        }

        modal = document.getElementById("helpDocModal");
        modalBody = document.getElementById("helpDocModalBody");
        modalState = document.getElementById("helpDocModalState");
        modalTitle = document.getElementById("helpDocModalTitle");
        closeButton = document.getElementById("helpDocModalCloseBtn");
        modalEyebrow = modal?.querySelector(".help-modal__eyebrow") || null;

        renderHelpCards(role);
        bindModalEvents();
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }
})();
