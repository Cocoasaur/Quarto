/**
 * Promissory Request - Tab Switching and Form Functionality
 */

let submittedRequests = [];

/**
 * Switch between promissory tabs
 * @param {string} tabName - The name of the tab to switch to ('submit' or 'my-requests')
 */
function switchPromissoryTab(tabName) {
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

    // Render requests if switching to my-requests tab
    if (tabName === 'my-requests') {
        renderRequests();
    }
}

/**
 * Reset the form fields
 */
function resetForm() {
    const form = document.getElementById('promissoryForm');
    if (form) {
        form.reset();
    }
}

/**
 * Update request count badge
 */
function updateRequestCount() {
    const badge = document.getElementById('ticketCount');
    if (badge) {
        badge.textContent = submittedRequests.length;
    }
}

/**
 * Render requests in My Requests tab
 */
function renderRequests() {
    const requestsList = document.getElementById('requestsList');
    if (!requestsList) return;

    if (submittedRequests.length === 0) {
        requestsList.innerHTML = '<p class="empty-state">No promissory note requests submitted yet.</p>';
        return;
    }

    requestsList.innerHTML = submittedRequests.map((request, index) => {
        const submitDate = new Date(request.timestamp);
        const formattedDate = submitDate.toLocaleDateString('en-US', {
            year: 'numeric',
            month: 'long',
            day: 'numeric'
        });

        const proposedDate = new Date(request.proposedDate).toLocaleDateString('en-US', {
            year: 'numeric',
            month: 'long',
            day: 'numeric'
        });

        return `
            <div class="request-card">
                <div class="request-header">
                    <div>
                        <p class="request-title">Extension Request - ${request.dueAmount}</p>
                        <p class="request-date">Submitted on ${formattedDate}</p>
                    </div>
                    <span class="request-status ${request.status}">${request.status.charAt(0).toUpperCase() + request.status.slice(1)}</span>
                </div>
                <p class="request-details">
                    <strong>Reason:</strong> ${request.reasonCategory}<br>
                    <strong>Proposed Payment Date:</strong> ${proposedDate}<br>
                    <strong>Contact:</strong> ${request.contactNumber}
                </p>
            </div>
        `;
    }).join('');
}

/**
 * Handle form submission
 */
document.addEventListener('DOMContentLoaded', function () {
    const promissoryForm = document.getElementById('promissoryForm');
    if (promissoryForm) {
        promissoryForm.addEventListener('submit', function (e) {
            e.preventDefault();

            // Get form data
            const dueAmount = document.getElementById('dueAmount').value;
            const proposedDate = document.getElementById('proposedDate').value;
            const reasonCategory = document.getElementById('reasonCategory').value;
            const explanation = document.getElementById('explanation').value;
            const contactNumber = document.getElementById('contactNumber').value;
            const agreeTerms = document.getElementById('agreeTerms').checked;

            // Validate form
            if (!proposedDate || !reasonCategory || !explanation || !contactNumber || !agreeTerms) {
                alert('Please fill in all required fields and agree to the terms.');
                return;
            }

            // Validate proposed date is in the future
            const proposedDateObj = new Date(proposedDate);
            const today = new Date();
            today.setHours(0, 0, 0, 0);

            if (proposedDateObj <= today) {
                alert('Proposed payment date must be in the future.');
                return;
            }

            // Create request object
            const requestData = {
                dueAmount: dueAmount,
                proposedDate: proposedDate,
                reasonCategory: reasonCategory,
                explanation: explanation,
                contactNumber: contactNumber,
                status: 'pending',
                timestamp: new Date().toISOString()
            };

            // Add to submitted requests
            submittedRequests.push(requestData);

            // Log request data (replace with actual API call)
            console.log('Promissory Request Submitted:', requestData);

            // Update badge count
            updateRequestCount();

            // Show success message
            alert('Promissory note request submitted successfully! Your request is now pending review.');

            // Reset form
            promissoryForm.reset();

            // Switch to My Requests tab to show the new request
            setTimeout(() => {
                const myRequestsBtn = document.querySelector('.tab-btn:nth-child(2)');
                if (myRequestsBtn) {
                    myRequestsBtn.click();
                }
            }, 100);
        });
    }

    // Initialize first tab as active
    const firstTabButton = document.querySelector('.tab-btn');
    const firstTabContent = document.querySelector('.tab-content');
    if (firstTabButton && firstTabContent) {
        firstTabButton.classList.add('active');
        firstTabContent.classList.add('active');
    }

    // Initialize request count
    updateRequestCount();

    // Render initial empty state
    renderRequests();
});
