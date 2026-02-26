/**
 * Support Tickets - Tab Switching Functionality
 */

let submittedTickets = [];

/**
 * Switch between tabs
 * @param {string} tabName - The name of the tab to switch to
 */
function switchTab(tabName) {
    // Hide all tab contents
    const tabContents = document.querySelectorAll('.tab-content');
    tabContents.forEach(content => {
        content.classList.remove('active');
    });

    // Remove active class from all tab buttons
    const tabButtons = document.querySelectorAll('.tab-btn');
    tabButtons.forEach(button => {
        button.classList.remove('active');
    });

    // Show the selected tab content
    const selectedTab = document.getElementById(`${tabName}-tab`);
    if (selectedTab) {
        selectedTab.classList.add('active');
    }

    // Add active class to the clicked button
    event.target.closest('.tab-btn').classList.add('active');
}

/**
 * Update ticket count badge
 */
function updateTicketCount() {
    const badge = document.getElementById('ticketCount');
    if (badge) {
        badge.textContent = submittedTickets.length;
    }
}

/**
 * Render tickets in My Tickets tab
 */
function renderTickets() {
    const ticketsList = document.querySelector('.tickets-list');
    if (!ticketsList) return;

    if (submittedTickets.length === 0) {
        ticketsList.innerHTML = '<p style="text-align: center; padding: 40px; color: #6b7280;">No tickets submitted at this time</p>';
        return;
    }

    ticketsList.innerHTML = submittedTickets.map((ticket, index) => `
        <div class="ticket-card">
            <div class="ticket-header">
                <div>
                    <div class="ticket-title">${ticket.subject}</div>
                    <div class="ticket-date">Submitted on ${new Date(ticket.timestamp).toLocaleDateString()}</div>
                </div>
                <span class="ticket-status ${ticket.priority === 'high' ? 'open' : 'closed'}">${ticket.priority.toUpperCase()}</span>
            </div>
            <p style="color: #6b7280; font-size: 14px; margin-top: 8px;">Category: <strong>${ticket.category}</strong> | Room: <strong>${ticket.room}</strong></p>
        </div>
    `).join('');
}

/**
 * Handle form submission for new ticket
 */
document.addEventListener('DOMContentLoaded', function () {
    const ticketForm = document.getElementById('ticketForm');
    if (ticketForm) {
        ticketForm.addEventListener('submit', function (e) {
            e.preventDefault();

            // Get form data
            const subject = document.querySelector('input[placeholder="Brief description of your concern"]').value;
            const category = document.querySelectorAll('select')[0].value;
            const priority = document.querySelectorAll('select')[1].value;
            const room = document.querySelector('input[placeholder="Room number"]').value;
            const contact = document.querySelector('input[type="tel"]').value;
            const email = document.querySelector('input[type="email"]').value;
            const description = document.querySelector('textarea').value;

            const ticketData = {
                subject: subject,
                category: category,
                priority: priority,
                room: room,
                contact: contact,
                email: email,
                description: description,
                timestamp: new Date().toISOString()
            };

            // Add to submitted tickets
            submittedTickets.push(ticketData);

            // Log ticket data (replace with actual API call)
            console.log('New Ticket Submitted:', ticketData);

            // Update badge count
            updateTicketCount();

            // Update tickets list
            renderTickets();

            // Show success message
            alert('Ticket submitted successfully!');

            // Reset form
            ticketForm.reset();
        });
    }

    // Initialize first tab as active
    const firstTabButton = document.querySelector('.tab-btn');
    const firstTabContent = document.querySelector('.tab-content');
    if (firstTabButton && firstTabContent) {
        firstTabButton.classList.add('active');
        firstTabContent.classList.add('active');
    }

    // Initialize ticket count
    updateTicketCount();
});
