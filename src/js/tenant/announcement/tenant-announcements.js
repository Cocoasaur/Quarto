/**
 * tenant-announcements.js
 * Renders tenant inbox announcements from localStorage with tab/search/priority filters.
 */

let currentTypeFilter = 'general';
let activeAnnouncementId = null;
let tenantAnnouncementContext = null;
let tenantAnnouncementContextLoading = false;

const VALID_ANNOUNCEMENT_TABS = new Set(['payment', 'maintenance', 'general']);
const announcementState = window.QuartoAnnouncements || null;

function safeText(value, fallback = 'N/A') {
    const text = String(value ?? '').trim();
    return text || fallback;
}

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function toMillis(value) {
    return announcementState?.toMillis ? announcementState.toMillis(value) : 0;
}

function formatDateTime(value) {
    const millis = toMillis(value);
    if (!millis) return 'N/A';

    try {
        return new Date(millis).toLocaleString('en-PH', {
            year: 'numeric',
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
        });
    } catch (error) {
        console.warn('Tenant announcement date formatting failed:', error);
        return 'N/A';
    }
}

function truncateText(value, maxLength = 170) {
    const text = String(value || '').trim();
    if (!text) return '';
    if (text.length <= maxLength) return text;
    return `${text.slice(0, maxLength).trim()}...`;
}

function normalizePriority(priority) {
    const key = String(priority || 'low').trim().toLowerCase();
    if (['high', 'medium', 'low'].includes(key)) return key;
    return 'low';
}

function formatPriority(priority) {
    const key = normalizePriority(priority);
    return `${key.charAt(0).toUpperCase()}${key.slice(1)}`;
}

function getAnnouncementType(announcement) {
    const rawType = String(announcement.noticeType || announcement.category || 'general').trim().toLowerCase();
    if (rawType.includes('payment') || rawType.includes('lease')) return 'payment';
    if (rawType.includes('maintenance')) return 'maintenance';
    return 'general';
}

function setActiveAnnouncementButton(filterType) {
    const target = String(filterType || '').toLowerCase();
    document.querySelectorAll('.tab-btn').forEach((btn) => {
        const buttonType = btn.textContent.trim().toLowerCase();
        btn.classList.toggle('active', buttonType === target);
    });
}

function applyFilterFromHash() {
    const hash = window.location.hash.replace('#', '').trim().toLowerCase();
    if (!VALID_ANNOUNCEMENT_TABS.has(hash)) return;

    currentTypeFilter = hash;
    setActiveAnnouncementButton(hash);
}

async function ensureTenantAnnouncementContext() {
    if (!announcementState?.ensureTenantContextLoaded) return null;
    tenantAnnouncementContextLoading = true;

    try {
        tenantAnnouncementContext = await announcementState.ensureTenantContextLoaded();
        return tenantAnnouncementContext;
    } finally {
        tenantAnnouncementContextLoading = false;
    }
}

function getTenantAnnouncements() {
    const announcements = announcementState?.getCachedAnnouncements
        ? announcementState.getCachedAnnouncements()
        : (JSON.parse(localStorage.getItem('quarto_announcements')) || []);
    const deletedAnnouncements = JSON.parse(localStorage.getItem('quarto_tenant_deleted_announcements')) || [];
    const deletedSet = new Set(deletedAnnouncements.map((id) => String(id)));
    const visibleAnnouncements = announcementState?.getVisibleAnnouncementsForTenant
        ? announcementState.getVisibleAnnouncementsForTenant({
            announcements,
            tenantContext: tenantAnnouncementContext,
        })
        : [];

    return visibleAnnouncements.filter((announcement) => !deletedSet.has(String(announcement.id)));
}

function getAnnouncementById(id) {
    return getTenantAnnouncements().find((announcement) => String(announcement.id) === String(id));
}

function syncBodyModalState() {
    const hasActiveModal = Boolean(document.querySelector('.request-details-modal.active'));
    document.body.classList.toggle('modal-open', hasActiveModal);
}

function openTenantAnnouncementModal(id) {
    const announcement = getAnnouncementById(id);
    const modal = document.getElementById('tenantAnnouncementDetailsModal');
    if (!announcement || !modal) return;

    activeAnnouncementId = String(id);

    const category = safeText(announcement.category || announcement.noticeType || 'General', 'General');

    document.getElementById('tenantAnnouncementModalSubject').textContent = safeText(announcement.subject, 'Untitled');
    document.getElementById('tenantAnnouncementModalCategory').textContent = category;
    document.getElementById('tenantAnnouncementModalPriority').textContent = safeText(announcement.priority, 'Low');
    document.getElementById('tenantAnnouncementModalPostedDate').textContent = formatDateTime(announcement.timestamp || announcement.id);
    document.getElementById('tenantAnnouncementModalSender').textContent = safeText(announcement.postedByName, 'Admin');
    document.getElementById('tenantAnnouncementModalRecipient').textContent = safeText(announcement.recipient, '@all');
    document.getElementById('tenantAnnouncementModalMessage').textContent = safeText(announcement.message, 'N/A');

    modal.classList.add('active');
    syncBodyModalState();
}

function closeTenantAnnouncementModal() {
    const modal = document.getElementById('tenantAnnouncementDetailsModal');
    if (!modal) return;

    activeAnnouncementId = null;
    modal.classList.remove('active');
    syncBodyModalState();
}

function executeDelete(id) {
    const deletedAnnouncements = JSON.parse(localStorage.getItem('quarto_tenant_deleted_announcements')) || [];
    const deletedSet = new Set(deletedAnnouncements.map((value) => String(value)));

    deletedSet.add(String(id));
    localStorage.setItem('quarto_tenant_deleted_announcements', JSON.stringify([...deletedSet]));

    if (String(activeAnnouncementId) === String(id)) {
        closeTenantAnnouncementModal();
    }

    renderTenantAnnouncements();
    showNotificationOrAlert('Announcement deleted from your inbox.', 'success');
}

async function confirmDelete(id) {
    if (typeof window.showGlobalConfirmationAsync === 'function') {
        const shouldDelete = await window.showGlobalConfirmationAsync(
            'Delete Announcement',
            'Remove this announcement from your inbox view?',
            {
                confirmText: 'Delete',
                cancelText: 'Cancel',
                confirmVariant: 'danger',
            }
        );
        if (shouldDelete) {
            executeDelete(id);
        }
        return;
    }

    if (typeof Modal !== 'undefined') {
        const confirmModal = new Modal({
            title: 'Delete Announcement',
            content: '<p style="margin: 0; color: #374151;">Remove this announcement from your inbox view?</p>',
            width: 'small',
            showCloseButton: false,
            confirmText: 'Delete',
            cancelText: 'Cancel',
            onConfirm: () => {
                executeDelete(id);
                confirmModal.close();
            },
        });

        setTimeout(() => {
            const confirmBtn = confirmModal.overlay.querySelector('.confirm-action');
            if (confirmBtn) confirmBtn.style.backgroundColor = '#ef4444';
        }, 0);

        confirmModal.open();
        return;
    }

    showNotificationOrAlert('Unable to open confirmation dialog right now.', 'error');
}

function buildAnnouncementCard(announcement) {
    const id = String(announcement.id);
    const category = safeText(announcement.category || announcement.noticeType || 'General', 'General');
    const priority = normalizePriority(announcement.priority);
    const postedDate = formatDateTime(announcement.timestamp || announcement.id);
    const preview = truncateText(announcement.message, 170);

    return `
        <article class="inbox-card inbox-card-announcement" data-id="${escapeHtml(id)}">
            <div class="inbox-card-header">
                <h3 class="inbox-card-title">${escapeHtml(safeText(announcement.subject, 'Untitled'))}</h3>
                <div class="inbox-badges">
                    <span class="inbox-pill inbox-pill-category">${escapeHtml(category)}</span>
                    <span class="inbox-pill inbox-pill-priority ${escapeHtml(priority)}">${escapeHtml(formatPriority(priority))}</span>
                </div>
            </div>

            <p class="inbox-card-message">${escapeHtml(preview)}</p>

            <div class="inbox-card-meta">
                <span><strong>Posted:</strong> ${escapeHtml(postedDate)}</span>
                <span><strong>From:</strong> ${escapeHtml(safeText(announcement.postedByName, 'Admin'))}</span>
            </div>

            <div class="inbox-card-actions">
                <button class="btn-card btn-card-secondary" data-action="view-announcement" data-id="${escapeHtml(id)}">View</button>
                <button class="btn-card btn-card-danger" data-action="delete-announcement" data-id="${escapeHtml(id)}">Delete</button>
            </div>
        </article>
    `;
}

window.switchAnnouncementTab = function (type, activeBtn) {
    document.querySelectorAll('.tab-btn').forEach((btn) => btn.classList.remove('active'));
    if (activeBtn) activeBtn.classList.add('active');

    currentTypeFilter = type;
    window.location.hash = type;
    renderTenantAnnouncements();
};

window.renderTenantAnnouncements = function () {
    const listContainer = document.getElementById('tenantAnnouncementsList');
    if (!listContainer) return;

    if (tenantAnnouncementContextLoading) {
        listContainer.innerHTML = '<p class="inbox-empty-state">Loading announcements...</p>';
        return;
    }

    const searchText = (document.getElementById('searchAnnouncements')?.value || '').trim().toLowerCase();
    const priorityFilter = String(document.getElementById('filterPriority')?.value || 'all').toLowerCase();

    let filtered = getTenantAnnouncements();

    filtered = filtered.filter((announcement) => getAnnouncementType(announcement) === currentTypeFilter);

    if (priorityFilter !== 'all') {
        filtered = filtered.filter((announcement) => normalizePriority(announcement.priority) === priorityFilter);
    }

    if (searchText) {
        filtered = filtered.filter((announcement) => {
            const haystack = [
                announcement.subject,
                announcement.message,
                announcement.category,
                announcement.priority,
                announcement.noticeType,
            ]
                .map((value) => String(value || '').toLowerCase())
                .join(' ');

            return haystack.includes(searchText);
        });
    }

    filtered.sort((a, b) => toMillis(b.timestamp || b.createdAt || b.id) - toMillis(a.timestamp || a.createdAt || a.id));

    if (filtered.length === 0) {
        listContainer.innerHTML = '<p class="inbox-empty-state">No announcements at this time.</p>';
        return;
    }

    listContainer.innerHTML = filtered.map((announcement) => buildAnnouncementCard(announcement)).join('');
};

window.deleteTenantAnnouncement = function (id) {
    confirmDelete(id);
};

function showNotificationOrAlert(message, type = 'success') {
    if (typeof window.showNotification === 'function') {
        window.showNotification(message, type);
        return;
    }
    console.log(String(message || ''));
}

function bindTenantAnnouncementEvents() {
    document.getElementById('searchAnnouncements')?.addEventListener('input', renderTenantAnnouncements);
    document.getElementById('filterPriority')?.addEventListener('change', renderTenantAnnouncements);

    document.getElementById('tenantAnnouncementsList')?.addEventListener('click', (event) => {
        const viewBtn = event.target.closest('[data-action="view-announcement"]');
        if (viewBtn) {
            openTenantAnnouncementModal(viewBtn.dataset.id);
            return;
        }

        const deleteBtn = event.target.closest('[data-action="delete-announcement"]');
        if (deleteBtn) {
            confirmDelete(deleteBtn.dataset.id);
        }
    });

    document.getElementById('tenantAnnouncementModalXBtn')?.addEventListener('click', closeTenantAnnouncementModal);
    document.getElementById('tenantAnnouncementModalCloseBtn')?.addEventListener('click', closeTenantAnnouncementModal);

    const detailsModal = document.getElementById('tenantAnnouncementDetailsModal');
    detailsModal?.addEventListener('click', (event) => {
        if (event.target === detailsModal) closeTenantAnnouncementModal();
    });

    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && activeAnnouncementId) {
            closeTenantAnnouncementModal();
        }
    });

    window.addEventListener('storage', (event) => {
        if (event.key === 'quarto_announcements' || event.key === 'quarto_tenant_deleted_announcements') {
            renderTenantAnnouncements();
        }
    });

    if (announcementState?.UPDATE_EVENT) {
        window.addEventListener(announcementState.UPDATE_EVENT, renderTenantAnnouncements);
    }

    if (announcementState?.TENANT_CONTEXT_EVENT) {
        window.addEventListener(announcementState.TENANT_CONTEXT_EVENT, async () => {
            await ensureTenantAnnouncementContext();
            renderTenantAnnouncements();
        });
    }

    window.addEventListener('hashchange', () => {
        applyFilterFromHash();
        renderTenantAnnouncements();
    });
}

document.addEventListener('DOMContentLoaded', async () => {
    applyFilterFromHash();
    setActiveAnnouncementButton(currentTypeFilter);
    bindTenantAnnouncementEvents();
    renderTenantAnnouncements();
    await ensureTenantAnnouncementContext();
    renderTenantAnnouncements();
});
