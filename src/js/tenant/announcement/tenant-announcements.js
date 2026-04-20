/**
 * tenant-announcements.js
 * Renders tenant inbox announcements from localStorage with tab/search/priority filters.
 */

let currentTypeFilter = 'general';
let activeAnnouncementId = null;
let tenantAnnouncementContext = null;
let tenantAnnouncementContextLoading = false;
let tenantAnnouncementRefreshPromise = null;

const VALID_ANNOUNCEMENT_TABS = new Set(['payment', 'maintenance', 'general']);
const TENANT_ANNOUNCEMENT_READ_EVENT = 'quarto:tenant-announcement-read-updated';
const TENANT_INBOX_PRIORITY_ORDER = {
    high: 0,
    medium: 1,
    low: 2,
};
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

function getTenantAnnouncementReadKey(announcementId) {
    const normalizedId = String(announcementId || '').trim();
    return normalizedId ? `quarto_tenant_announcement_read_${normalizedId}` : '';
}

function dispatchTenantAnnouncementReadUpdate(storageKey) {
    if (!storageKey) return;

    window.dispatchEvent(new CustomEvent(TENANT_ANNOUNCEMENT_READ_EVENT, {
        detail: { key: storageKey },
    }));
}

function isTenantAnnouncementRead(announcementId) {
    const storageKey = getTenantAnnouncementReadKey(announcementId);
    return storageKey ? localStorage.getItem(storageKey) === 'true' : false;
}

function setTenantAnnouncementRead(announcementId, value = true) {
    const storageKey = getTenantAnnouncementReadKey(announcementId);
    if (!storageKey) return;

    if (value) {
        localStorage.setItem(storageKey, 'true');
    } else {
        localStorage.removeItem(storageKey);
    }

    dispatchTenantAnnouncementReadUpdate(storageKey);
}

function getTenantAnnouncementReadStateClass(announcement) {
    return announcement?._tenantAnnouncementRead ? 'read' : 'unread';
}

function getTenantAnnouncementCardStateClass(announcement) {
    return announcement?._tenantAnnouncementRead ? 'is-read' : 'is-unread';
}

function getTenantAnnouncementReadStateLabel(announcement) {
    return announcement?._tenantAnnouncementRead ? 'Read' : 'Unread';
}

function buildTenantAnnouncementReadPill(announcement) {
    const stateClass = getTenantAnnouncementReadStateClass(announcement);
    return `<span class="inbox-pill inbox-pill-read ${escapeHtml(stateClass)}">${escapeHtml(getTenantAnnouncementReadStateLabel(announcement))}</span>`;
}

function parseBooleanFlag(value, fallback = false) {
    if (typeof value === 'boolean') return value;

    const normalized = String(value ?? '').trim().toLowerCase();
    if (!normalized) return fallback;
    if (['true', '1', 'yes'].includes(normalized)) return true;
    if (['false', '0', 'no'].includes(normalized)) return false;
    return fallback;
}

function getCurrentYmd() {
    const formatter = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Manila',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    });
    const parts = formatter.formatToParts(new Date());
    const year = parts.find((item) => item.type === 'year')?.value || '1970';
    const month = parts.find((item) => item.type === 'month')?.value || '01';
    const day = parts.find((item) => item.type === 'day')?.value || '01';
    return `${year}-${month}-${day}`;
}

function toYmd(value) {
    if (!value) return '';

    if (typeof value === 'object' && typeof value.toDate === 'function') {
        const date = value.toDate();
        if (!Number.isNaN(date.getTime())) return date.toISOString().split('T')[0];
    }

    if (typeof value === 'object' && typeof value.seconds === 'number') {
        const date = new Date(value.seconds * 1000);
        if (!Number.isNaN(date.getTime())) return date.toISOString().split('T')[0];
    }

    const raw = String(value || '').trim();
    if (!raw) return '';

    const directYmd = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (directYmd) {
        return `${directYmd[1]}-${directYmd[2]}-${directYmd[3]}`;
    }

    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) return '';
    return parsed.toISOString().split('T')[0];
}

function createUtcDateFromYmd(ymd) {
    const safeYmd = toYmd(ymd);
    const match = safeYmd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return null;

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    return Number.isNaN(date.getTime()) ? null : date;
}

function diffDaysBetweenYmd(leftYmd, rightYmd) {
    const leftDate = createUtcDateFromYmd(leftYmd);
    const rightDate = createUtcDateFromYmd(rightYmd);
    if (!leftDate || !rightDate) return null;
    return Math.round((leftDate.getTime() - rightDate.getTime()) / 86400000);
}

function isAutomatedPaymentReminder(announcement) {
    return parseBooleanFlag(announcement?.isAutomatedPaymentReminder, false);
}

function isManualPaymentReminder(announcement) {
    return parseBooleanFlag(announcement?.isManualPaymentReminder, false);
}

function isPaymentReminderAnnouncement(announcement) {
    return isAutomatedPaymentReminder(announcement)
        || isManualPaymentReminder(announcement)
        || (String(announcement?.noticeType || announcement?.category || '').trim().toLowerCase().includes('payment')
            && Boolean(String(announcement?.paymentId || '').trim()));
}

function getReminderPriorityFromDueDate(dueDateValue) {
    const dueDate = toYmd(dueDateValue);
    const todayYmd = getCurrentYmd();
    const daysOffset = diffDaysBetweenYmd(todayYmd, dueDate);

    if (daysOffset !== null) {
        if (daysOffset > 0) return 'high';

        const daysUntilDue = Math.abs(daysOffset);
        if (daysUntilDue > 3) return 'low';
        if (daysUntilDue === 3 || daysUntilDue === 2) return 'medium';
        return 'high';
    }

    return '';
}

function getReminderPriorityFromStage(stageValue) {
    const stage = String(stageValue || '').trim().toLowerCase();
    if (stage === 'due_in_3_days') return 'medium';
    if (stage === 'due_tomorrow' || stage === 'due_today' || stage === 'overdue_day_1' || stage === 'overdue_daily') {
        return 'high';
    }
    return '';
}

function getEffectiveAnnouncementPriority(announcement) {
    const storedPriority = normalizePriority(announcement?.priority);
    if (!isPaymentReminderAnnouncement(announcement)) return storedPriority;

    const dueDatePriority = getReminderPriorityFromDueDate(announcement?.paymentDueDate || announcement?.dueDate);
    if (dueDatePriority) return dueDatePriority;

    const stage = String(announcement?.paymentReminderStage || '').trim().toLowerCase();
    const stagePriority = getReminderPriorityFromStage(stage);
    if (stagePriority) return stagePriority;

    const paymentStatusAtSend = String(announcement?.paymentStatusAtSend || '').trim().toLowerCase();
    if (paymentStatusAtSend === 'overdue') return 'high';

    return storedPriority;
}

function buildPriorityPillHtml(priority) {
    const priorityKey = normalizePriority(priority);
    return `<span class="inbox-pill inbox-pill-priority ${escapeHtml(priorityKey)}">${escapeHtml(formatPriority(priorityKey))}</span>`;
}

function buildAnnouncementSearchText(announcement) {
    const effectivePriority = getEffectiveAnnouncementPriority(announcement);
    return [
        announcement?.subject,
        announcement?.message,
        announcement?.category,
        announcement?.noticeType,
        effectivePriority,
        formatPriority(effectivePriority),
        `${formatPriority(effectivePriority)} priority`,
    ]
        .map((value) => String(value || '').toLowerCase())
        .join(' ');
}

function getPaymentReminderAccentClass(announcement) {
    const priority = getEffectiveAnnouncementPriority(announcement);
    if (priority === 'low') return 'inbox-card-reminder-green';
    if (priority === 'medium') return 'inbox-card-reminder-orange';
    if (priority === 'high') return 'inbox-card-reminder-red';
    return '';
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

function decorateTenantAnnouncements(items) {
    return (Array.isArray(items) ? items : [])
        .map((announcement) => {
            const id = String(announcement?.id || '').trim();
            const priorityKey = getEffectiveAnnouncementPriority(announcement);

            return {
                ...announcement,
                _tenantAnnouncementId: id,
                _tenantAnnouncementPriorityKey: priorityKey,
                _tenantAnnouncementRead: id ? isTenantAnnouncementRead(id) : false,
                _tenantAnnouncementSortMillis: toMillis(announcement?.timestamp || announcement?.createdAt || announcement?.id),
            };
        })
        .sort((left, right) => {
            const leftPriority = TENANT_INBOX_PRIORITY_ORDER[left?._tenantAnnouncementPriorityKey] ?? TENANT_INBOX_PRIORITY_ORDER.low;
            const rightPriority = TENANT_INBOX_PRIORITY_ORDER[right?._tenantAnnouncementPriorityKey] ?? TENANT_INBOX_PRIORITY_ORDER.low;
            if (leftPriority !== rightPriority) return leftPriority - rightPriority;

            if (Boolean(left?._tenantAnnouncementRead) !== Boolean(right?._tenantAnnouncementRead)) {
                return left?._tenantAnnouncementRead ? 1 : -1;
            }

            return (right?._tenantAnnouncementSortMillis || 0) - (left?._tenantAnnouncementSortMillis || 0);
        });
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
    setTenantAnnouncementRead(id);

    const category = safeText(announcement.category || announcement.noticeType || 'General', 'General');
    const priority = getEffectiveAnnouncementPriority(announcement);
    const priorityField = document.getElementById('tenantAnnouncementModalPriority');

    document.getElementById('tenantAnnouncementModalSubject').textContent = safeText(announcement.subject, 'Untitled');
    document.getElementById('tenantAnnouncementModalCategory').textContent = category;
    if (priorityField) {
        priorityField.innerHTML = buildPriorityPillHtml(priority);
    }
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
    setTenantAnnouncementRead(id, false);

    if (String(activeAnnouncementId) === String(id)) {
        closeTenantAnnouncementModal();
    }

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
    const id = String(announcement._tenantAnnouncementId || announcement.id);
    const category = safeText(announcement.category || announcement.noticeType || 'General', 'General');
    const priority = announcement._tenantAnnouncementPriorityKey || getEffectiveAnnouncementPriority(announcement);
    const postedDate = formatDateTime(announcement.timestamp || announcement.id);
    const preview = truncateText(announcement.message, 170);
    const automated = isAutomatedPaymentReminder(announcement);
    const isPaymentReminder = isPaymentReminderAnnouncement(announcement);
    const reminderAccentClass = isPaymentReminder ? getPaymentReminderAccentClass(announcement) : '';
    const cardClasses = [
        'inbox-card',
        'inbox-card-announcement',
        getTenantAnnouncementCardStateClass(announcement),
        isPaymentReminder ? 'inbox-card-payment-reminder' : '',
        reminderAccentClass,
    ]
        .filter(Boolean)
        .join(' ');

    return `
        <article class="${escapeHtml(cardClasses)}" data-id="${escapeHtml(id)}" data-read-state="${escapeHtml(getTenantAnnouncementReadStateClass(announcement))}">
            <div class="inbox-card-header">
                <div class="inbox-card-header-main">
                    <h3 class="inbox-card-title">${escapeHtml(safeText(announcement.subject, 'Untitled'))}</h3>
                </div>
                <div class="inbox-badges">
                    <span class="inbox-pill inbox-pill-category">${escapeHtml(category)}</span>
                    ${automated ? '<span class="inbox-pill inbox-pill-automated">Automated</span>' : ''}
                    ${buildPriorityPillHtml(priority)}
                    ${buildTenantAnnouncementReadPill(announcement)}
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

    let filtered = decorateTenantAnnouncements(getTenantAnnouncements());

    filtered = filtered.filter((announcement) => getAnnouncementType(announcement) === currentTypeFilter);

    if (priorityFilter !== 'all') {
        filtered = filtered.filter((announcement) => announcement._tenantAnnouncementPriorityKey === priorityFilter);
    }

    if (searchText) {
        filtered = filtered.filter((announcement) => buildAnnouncementSearchText(announcement).includes(searchText));
    }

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

function setTenantInboxRefreshButtonState(isLoading) {
    const refreshBtn = document.getElementById('refreshTenantInboxBtn');
    if (!refreshBtn) return;

    refreshBtn.disabled = isLoading;
    refreshBtn.classList.toggle('is-loading', isLoading);
    refreshBtn.textContent = isLoading ? 'Refreshing...' : 'Refresh';
}

async function fetchTenantAnnouncementRows(user) {
    if (!window.db?.collection || !user?.uid) {
        return announcementState?.getCachedAnnouncements
            ? announcementState.getCachedAnnouncements()
            : (JSON.parse(localStorage.getItem('quarto_announcements')) || []);
    }

    const uid = String(user.uid || '').trim();
    const email = String(user.email || '').trim().toLowerCase();
    const queries = [
        window.db.collection('managed_announcements')
            .where('visibility', '==', 'public')
            .orderBy('createdAt', 'desc')
            .limit(20)
            .get(),
        window.db.collection('managed_announcements')
            .where('recipientTenantUid', '==', uid)
            .orderBy('createdAt', 'desc')
            .limit(20)
            .get(),
    ];

    if (email) {
        queries.push(
            window.db.collection('managed_announcements')
                .where('recipientTenantEmail', '==', email)
                .orderBy('createdAt', 'desc')
                .limit(20)
                .get()
        );
    }

    const snapshots = await Promise.all(queries);
    const rows = snapshots.flatMap((snapshot) => (snapshot?.docs || []).map((doc) => ({
        id: doc.id,
        ...(doc.data() || {}),
    })));

    if (announcementState?.mergeAnnouncementRowsById) {
        return announcementState.mergeAnnouncementRowsById(rows);
    }

    const mergedById = new Map();
    rows.forEach((row) => {
        const id = String(row?.id || '').trim();
        if (!id) return;
        mergedById.set(id, row);
    });

    return Array.from(mergedById.values()).sort((left, right) => toMillis(right?.createdAt || right?.timestamp || right?.id) - toMillis(left?.createdAt || left?.timestamp || left?.id));
}

async function refreshTenantAnnouncements(options = {}) {
    const user = window.auth?.currentUser || null;
    if (!user) {
        renderTenantAnnouncements();
        return [];
    }
    if (tenantAnnouncementRefreshPromise) return tenantAnnouncementRefreshPromise;

    tenantAnnouncementRefreshPromise = (async () => {
        setTenantInboxRefreshButtonState(true);

        try {
            const rows = await fetchTenantAnnouncementRows(user);
            if (announcementState?.setCachedAnnouncements) {
                announcementState.setCachedAnnouncements(rows || [], { source: 'tenant-refresh' });
            } else {
                localStorage.setItem('quarto_announcements', JSON.stringify(Array.isArray(rows) ? rows : []));
                window.dispatchEvent(new CustomEvent('quarto:announcements-updated', {
                    detail: {
                        storageKey: 'quarto_announcements',
                        count: Array.isArray(rows) ? rows.length : 0,
                        source: 'tenant-refresh',
                    },
                }));
            }

            await ensureTenantAnnouncementContext();
            renderTenantAnnouncements();
            return rows;
        } catch (error) {
            console.error('Failed to refresh tenant announcements:', error);
            if (options?.showError !== false) {
                showNotificationOrAlert('Could not refresh inbox right now.', 'error');
            }
            renderTenantAnnouncements();
            return [];
        } finally {
            setTenantInboxRefreshButtonState(false);
            tenantAnnouncementRefreshPromise = null;
        }
    })();

    return tenantAnnouncementRefreshPromise;
}

function bindTenantAnnouncementEvents() {
    document.getElementById('searchAnnouncements')?.addEventListener('input', renderTenantAnnouncements);
    document.getElementById('filterPriority')?.addEventListener('change', renderTenantAnnouncements);
    document.getElementById('refreshTenantInboxBtn')?.addEventListener('click', () => {
        void refreshTenantAnnouncements({ showError: true });
    });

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
        if (
            event.key === 'quarto_announcements'
            || event.key === 'quarto_tenant_deleted_announcements'
            || String(event.key || '').startsWith('quarto_tenant_announcement_read_')
        ) {
            renderTenantAnnouncements();
        }
    });

    window.addEventListener(TENANT_ANNOUNCEMENT_READ_EVENT, renderTenantAnnouncements);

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
    await refreshTenantAnnouncements({ showError: false });

    if (!window.auth?.currentUser && typeof window.auth?.onAuthStateChanged === 'function') {
        const unsubscribeAuth = window.auth.onAuthStateChanged((user) => {
            if (!user) return;
            if (typeof unsubscribeAuth === 'function') {
                unsubscribeAuth();
            }
            void refreshTenantAnnouncements({ showError: false });
        });
    }
});
