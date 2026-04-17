/**
 * settings.js
 * Handles saving and retrieving property information and payment settings.
 */

document.addEventListener('DOMContentLoaded', () => {
    loadSettings().catch((error) => {
        console.warn('Settings load fallback to local cache only:', error);
    });

    const propertyForm = document.getElementById('propertyForm');
    if (propertyForm) {
        propertyForm.addEventListener('submit', handlePropertySave);
    }

    const paymentSettingsForm = document.getElementById('paymentSettingsForm');
    if (paymentSettingsForm) {
        paymentSettingsForm.addEventListener('submit', handlePaymentSettingsSave);
    }

    const notificationSettingsForm = document.getElementById('notificationSettingsForm');
    if (notificationSettingsForm) {
        notificationSettingsForm.addEventListener('submit', handleNotificationSettingsSave);
    }

    document.getElementById('dueReminderEnabled')?.addEventListener('change', syncNotificationFieldStates);
    document.getElementById('lateFeeEnabled')?.addEventListener('change', syncNotificationFieldStates);
    syncNotificationFieldStates();
});

function notify(message, type = 'info') {
    if (typeof window.showNotification === 'function') {
        window.showNotification(message, type);
        return;
    }
    console.log(String(message || ''));
}

function logRecentActivity(entry) {
    if (typeof window.QuartoState?.recordAuditLog === 'function') {
        window.QuartoState.recordAuditLog(entry);
        return;
    }
    window.QuartoState?.pushAdminRecentActivity?.(entry);
}

async function confirmAction(title, message, options = {}) {
    if (typeof window.showGlobalConfirmationAsync === 'function') {
        return window.showGlobalConfirmationAsync(title, message, options);
    }
    return false;
}

function getDefaultNotificationSettings() {
    return {
        emailEnabled: true,
        autoNotifyOnPayment: true,
        dueReminderEnabled: true,
        dueReminderDays: 3,
        dueReminderTime: 23,
        overdueReminderEnabled: true,
        lateFeeEnabled: false,
        lateFeeMode: 'flat_once',
        lateFeeValue: 0,
        lateFeeGraceDays: 0,
    };
}

function normalizeNotificationSettings(raw = {}) {
    const defaults = getDefaultNotificationSettings();
    const lateFeeMode = String(raw?.lateFeeMode || defaults.lateFeeMode).trim();
    const safeLateFeeMode = ['flat_once', 'daily_flat', 'percent_once'].includes(lateFeeMode)
        ? lateFeeMode
        : defaults.lateFeeMode;

    return {
        emailEnabled: raw?.emailEnabled !== false,
        autoNotifyOnPayment: raw?.autoNotifyOnPayment !== false,
        dueReminderEnabled: raw?.dueReminderEnabled !== false,
        dueReminderDays: Math.min(14, Math.max(1, Number(raw?.dueReminderDays) || defaults.dueReminderDays)),
        dueReminderTime: Math.min(23, Math.max(0, Number(raw?.dueReminderTime) || defaults.dueReminderTime)),
        overdueReminderEnabled: raw?.overdueReminderEnabled !== false,
        lateFeeEnabled: raw?.lateFeeEnabled === true,
        lateFeeMode: safeLateFeeMode,
        lateFeeValue: Math.max(0, Number(raw?.lateFeeValue) || 0),
        lateFeeGraceDays: Math.min(60, Math.max(0, Math.floor(Number(raw?.lateFeeGraceDays) || 0))),
    };
}

function syncNotificationFieldStates() {
    const dueReminderEnabled = document.getElementById('dueReminderEnabled')?.checked !== false;
    const lateFeeEnabled = document.getElementById('lateFeeEnabled')?.checked === true;
    const dueReminderDaysEl = document.getElementById('dueReminderDays');
    const dueReminderTimeEl = document.getElementById('dueReminderTime');
    const lateFeeModeEl = document.getElementById('lateFeeMode');
    const lateFeeValueEl = document.getElementById('lateFeeValue');
    const lateFeeGraceDaysEl = document.getElementById('lateFeeGraceDays');

    if (dueReminderDaysEl) dueReminderDaysEl.disabled = !dueReminderEnabled;
    if (dueReminderTimeEl) dueReminderTimeEl.disabled = !dueReminderEnabled;
    if (lateFeeModeEl) lateFeeModeEl.disabled = !lateFeeEnabled;
    if (lateFeeValueEl) lateFeeValueEl.disabled = !lateFeeEnabled;
    if (lateFeeGraceDaysEl) lateFeeGraceDaysEl.disabled = !lateFeeEnabled;
}

async function loadSettings() {
    // Property Info
    const nameInput = document.getElementById('propertyName');
    const addressInput = document.getElementById('address');

    const cachedPropertyInfo = (() => {
        try {
            const parsed = JSON.parse(localStorage.getItem('quarto_property_info') || '{}');
            if (parsed && typeof parsed === 'object') {
                return {
                    propertyName: String(parsed.propertyName || '').trim(),
                    address: String(parsed.address || '').trim(),
                };
            }
        } catch (_) {
            // ignore cache parse errors
        }
        return { propertyName: '', address: '' };
    })();

    let propertyInfo = { ...cachedPropertyInfo };

    if (window.db) {
        try {
            const propertySnap = await window.db.collection('public_settings').doc('property').get();
            if (propertySnap.exists) {
                const remote = propertySnap.data() || {};
                const remoteName = String(remote.propertyName || '').trim();
                const remoteAddress = String(remote.address || '').trim();
                propertyInfo = { propertyName: remoteName, address: remoteAddress };
                localStorage.setItem('quarto_property_info', JSON.stringify(propertyInfo));
            } else if (cachedPropertyInfo.propertyName || cachedPropertyInfo.address) {
                window.db.collection('public_settings').doc('property').set({
                    propertyName: cachedPropertyInfo.propertyName,
                    address: cachedPropertyInfo.address,
                    updatedAt: new Date().toISOString(),
                }, { merge: true }).catch((error) => {
                    console.warn('Could not bootstrap property info to Firestore:', error);
                });
            }
        } catch (error) {
            console.warn('Could not load property info from Firestore:', error);
        }
    }

    if (nameInput) nameInput.value = propertyInfo.propertyName;
    if (addressInput) addressInput.value = propertyInfo.address;

    // Add Edit/Clear functionality buttons if they don't exist
    const propertyForm = document.getElementById('propertyForm');
    if (propertyForm && !document.getElementById('editPropertyBtn')) {
        const btnGroup = document.createElement('div');
        btnGroup.style.display = 'flex';
        btnGroup.style.flexWrap = 'wrap';
        btnGroup.style.gap = '10px';
        btnGroup.style.marginTop = '15px';

        // Move Save Changes inside the group
        const saveBtn = propertyForm.querySelector('button[type="submit"]');
        if (saveBtn) btnGroup.appendChild(saveBtn);

        // Edit Button
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.id = 'editPropertyBtn';
        editBtn.className = 'btn-secondary';
        editBtn.textContent = 'Edit';
        editBtn.onclick = () => {
            nameInput.focus();
        };
        btnGroup.appendChild(editBtn);

        // Clear Button
        const clearBtn = document.createElement('button');
        clearBtn.type = 'button';
        clearBtn.id = 'clearPropertyBtn';
        clearBtn.className = 'btn-danger';
        clearBtn.textContent = 'Clear Form';
        clearBtn.onclick = async () => {
            const shouldClear = await confirmAction(
                'Clear Property Form',
                'Are you sure you want to clear the property information?',
                {
                    confirmText: 'Clear Form',
                    cancelText: 'Cancel',
                    confirmVariant: 'danger'
                }
            );
            if (!shouldClear) return;

            nameInput.value = '';
            addressInput.value = '';
            notify('Property form cleared.', 'info');
        };
        btnGroup.appendChild(clearBtn);

        propertyForm.appendChild(btnGroup);
    }

    // Payment Settings
    const paymentSettings = JSON.parse(localStorage.getItem('quarto_payment_settings')) || {
        dueDate: '1'
    };
    const dueDateSelect = document.getElementById('dueDate');
    if (dueDateSelect) dueDateSelect.value = paymentSettings.dueDate;

    if (window.db && dueDateSelect) {
        try {
            const paymentSnap = await window.db.collection('settings').doc('payment').get();
            if (paymentSnap.exists) {
                const remote = paymentSnap.data() || {};
                const remoteDueDay = String(remote.dueDate ?? remote.dueDay ?? '').trim();
                if (remoteDueDay) {
                    dueDateSelect.value = remoteDueDay;
                    localStorage.setItem('quarto_payment_settings', JSON.stringify({ dueDate: remoteDueDay }));
                }
            }
        } catch (error) {
            console.warn('Could not load payment settings from Firestore:', error);
        }
    }

    // Notification Settings
    const emailEnabledEl = document.getElementById('emailEnabled');
    const autoNotifyEl = document.getElementById('autoNotifyOnPayment');
    const dueReminderEnabledEl = document.getElementById('dueReminderEnabled');
    const dueReminderDaysEl = document.getElementById('dueReminderDays');
    const dueReminderTimeEl = document.getElementById('dueReminderTime');
    const overdueReminderEnabledEl = document.getElementById('overdueReminderEnabled');
    const lateFeeEnabledEl = document.getElementById('lateFeeEnabled');
    const lateFeeModeEl = document.getElementById('lateFeeMode');
    const lateFeeValueEl = document.getElementById('lateFeeValue');
    const lateFeeGraceDaysEl = document.getElementById('lateFeeGraceDays');

    const cachedNotifSettings = (() => {
        try {
            return normalizeNotificationSettings(JSON.parse(localStorage.getItem('quarto_notification_settings') || '{}') || {});
        } catch {
            return getDefaultNotificationSettings();
        }
    })();

    if (emailEnabledEl) emailEnabledEl.checked = cachedNotifSettings.emailEnabled;
    if (autoNotifyEl) autoNotifyEl.checked = cachedNotifSettings.autoNotifyOnPayment;
    if (dueReminderEnabledEl) dueReminderEnabledEl.checked = cachedNotifSettings.dueReminderEnabled;
    if (dueReminderDaysEl) dueReminderDaysEl.value = String(cachedNotifSettings.dueReminderDays);
    if (dueReminderTimeEl) dueReminderTimeEl.value = String(cachedNotifSettings.dueReminderTime);
    if (overdueReminderEnabledEl) overdueReminderEnabledEl.checked = cachedNotifSettings.overdueReminderEnabled;
    if (lateFeeEnabledEl) lateFeeEnabledEl.checked = cachedNotifSettings.lateFeeEnabled;
    if (lateFeeModeEl) lateFeeModeEl.value = cachedNotifSettings.lateFeeMode;
    if (lateFeeValueEl) lateFeeValueEl.value = String(cachedNotifSettings.lateFeeValue || 0);
    if (lateFeeGraceDaysEl) lateFeeGraceDaysEl.value = String(cachedNotifSettings.lateFeeGraceDays || 0);
    syncNotificationFieldStates();

    if (window.db) {
        try {
            const notifSnap = await window.db.collection('settings').doc('notifications').get();
            if (notifSnap.exists) {
                const remote = normalizeNotificationSettings(notifSnap.data() || {});
                if (emailEnabledEl) emailEnabledEl.checked = remote.emailEnabled;
                if (autoNotifyEl) autoNotifyEl.checked = remote.autoNotifyOnPayment;
                if (dueReminderEnabledEl) dueReminderEnabledEl.checked = remote.dueReminderEnabled;
                if (dueReminderDaysEl) dueReminderDaysEl.value = String(remote.dueReminderDays);
                if (dueReminderTimeEl) dueReminderTimeEl.value = String(remote.dueReminderTime);
                if (overdueReminderEnabledEl) overdueReminderEnabledEl.checked = remote.overdueReminderEnabled;
                if (lateFeeEnabledEl) lateFeeEnabledEl.checked = remote.lateFeeEnabled;
                if (lateFeeModeEl) lateFeeModeEl.value = remote.lateFeeMode;
                if (lateFeeValueEl) lateFeeValueEl.value = String(remote.lateFeeValue || 0);
                if (lateFeeGraceDaysEl) lateFeeGraceDaysEl.value = String(remote.lateFeeGraceDays || 0);
                localStorage.setItem('quarto_notification_settings', JSON.stringify(remote));
                syncNotificationFieldStates();
            }
        } catch (error) {
            console.warn('Could not load notification settings from Firestore:', error);
        }
    }
}

function handlePropertySave(e) {
    e.preventDefault();
    const previousPropertyInfo = (() => {
        try {
            return JSON.parse(localStorage.getItem('quarto_property_info') || '{}') || {};
        } catch {
            return {};
        }
    })();
    const propertyInfo = {
        propertyName: document.getElementById('propertyName').value.trim(),
        address: document.getElementById('address').value.trim()
    };
    localStorage.setItem('quarto_property_info', JSON.stringify(propertyInfo));
    if (window.db) {
        window.db.collection('public_settings').doc('property').set({
            propertyName: propertyInfo.propertyName,
            address: propertyInfo.address,
            updatedAt: new Date().toISOString()
        }, { merge: true }).catch((error) => {
            console.warn('Could not sync property info to Firestore:', error);
        });
    }
    logRecentActivity({
        action: 'settings_property_saved',
        icon: '🏢',
        summaryText: `Updated property information${propertyInfo.propertyName ? ` for ${propertyInfo.propertyName}` : ''}`,
        details: `Saved property information${propertyInfo.propertyName ? ` for ${propertyInfo.propertyName}` : ''}.`,
        targetType: 'settings',
        targetId: 'property',
        targetLabel: propertyInfo.propertyName || 'Property Information',
        before: previousPropertyInfo,
        after: propertyInfo,
    });
    notify('Property information saved successfully!', 'success');
}

function handlePaymentSettingsSave(e) {
    e.preventDefault();
    const previousPaymentSettings = (() => {
        try {
            return JSON.parse(localStorage.getItem('quarto_payment_settings') || '{}') || {};
        } catch {
            return {};
        }
    })();
    const paymentSettings = {
        dueDate: document.getElementById('dueDate').value
    };
    localStorage.setItem('quarto_payment_settings', JSON.stringify(paymentSettings));

    if (window.db) {
        window.db.collection('settings').doc('payment').set({
            dueDate: paymentSettings.dueDate,
            dueDay: Number(paymentSettings.dueDate),
            updatedAt: new Date().toISOString()
        }, { merge: true }).catch((error) => {
            console.warn('Could not sync payment settings to Firestore:', error);
        });
    }

    logRecentActivity({
        action: 'settings_payment_saved',
        icon: '⚙️',
        summaryText: `Updated payment settings (due day: ${paymentSettings.dueDate})`,
        details: `Updated payment due day to ${paymentSettings.dueDate}.`,
        targetType: 'settings',
        targetId: 'payment',
        targetLabel: 'Payment Settings',
        before: previousPaymentSettings,
        after: paymentSettings,
    });
    notify('Payment settings saved successfully!', 'success');
}

function handleNotificationSettingsSave(e) {
    e.preventDefault();
    const previousNotifSettings = (() => {
        try {
            return normalizeNotificationSettings(JSON.parse(localStorage.getItem('quarto_notification_settings') || '{}') || {});
        } catch {
            return getDefaultNotificationSettings();
        }
    })();

    const notifSettings = normalizeNotificationSettings({
        emailEnabled: document.getElementById('emailEnabled')?.checked ?? true,
        autoNotifyOnPayment: document.getElementById('autoNotifyOnPayment')?.checked ?? true,
        dueReminderEnabled: document.getElementById('dueReminderEnabled')?.checked ?? true,
        dueReminderDays: Number(document.getElementById('dueReminderDays')?.value || 3),
        dueReminderTime: Number(document.getElementById('dueReminderTime')?.value ?? 23),
        overdueReminderEnabled: document.getElementById('overdueReminderEnabled')?.checked ?? true,
        lateFeeEnabled: document.getElementById('lateFeeEnabled')?.checked ?? false,
        lateFeeMode: document.getElementById('lateFeeMode')?.value || 'flat_once',
        lateFeeValue: Number(document.getElementById('lateFeeValue')?.value || 0),
        lateFeeGraceDays: Number(document.getElementById('lateFeeGraceDays')?.value || 0),
    });

    localStorage.setItem('quarto_notification_settings', JSON.stringify(notifSettings));

    if (window.db) {
        window.db.collection('settings').doc('notifications').set({
            ...notifSettings,
            updatedAt: new Date().toISOString(),
        }, { merge: true }).catch((error) => {
            console.warn('Could not sync notification settings to Firestore:', error);
        });
    }

    logRecentActivity({
        action: 'settings_notifications_saved',
        icon: '🔔',
        summaryText: `Updated notification settings`,
        details: `Updated notification settings: Email ${notifSettings.emailEnabled ? 'enabled' : 'disabled'}, Auto-notify ${notifSettings.autoNotifyOnPayment ? 'on' : 'off'}, Due reminders ${notifSettings.dueReminderEnabled ? 'on' : 'off'} (${notifSettings.dueReminderDays} days, hour ${notifSettings.dueReminderTime}), Overdue notices ${notifSettings.overdueReminderEnabled ? 'on' : 'off'}, Late fees ${notifSettings.lateFeeEnabled ? `${notifSettings.lateFeeMode} (${notifSettings.lateFeeValue}, grace ${notifSettings.lateFeeGraceDays} day(s))` : 'off'}.`,
        targetType: 'settings',
        targetId: 'notifications',
        targetLabel: 'Notification Settings',
        before: previousNotifSettings,
        after: notifSettings,
    });
    notify('Notification settings saved successfully!', 'success');
}
