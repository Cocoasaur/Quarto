/**
 * settings.js
 * Handles saving and retrieving property information and payment settings.
 */

document.addEventListener('DOMContentLoaded', () => {
    loadSettings();

    const propertyForm = document.getElementById('propertyForm');
    if (propertyForm) {
        propertyForm.addEventListener('submit', handlePropertySave);
    }

    const paymentSettingsForm = document.getElementById('paymentSettingsForm');
    if (paymentSettingsForm) {
        paymentSettingsForm.addEventListener('submit', handlePaymentSettingsSave);
    }
});

function loadSettings() {
    // Property Info
    const propertyInfo = JSON.parse(localStorage.getItem('quarto_property_info')) || {
        propertyName: '',
        address: ''
    };
    const nameInput = document.getElementById('propertyName');
    const addressInput = document.getElementById('address');

    if (nameInput) nameInput.value = propertyInfo.propertyName;
    if (addressInput) addressInput.value = propertyInfo.address;

    // Add Edit/Clear functionality buttons if they don't exist
    const propertyForm = document.getElementById('propertyForm');
    if (propertyForm && !document.getElementById('editPropertyBtn')) {
        const btnGroup = document.createElement('div');
        btnGroup.style.display = 'flex';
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
        clearBtn.onclick = () => {
            if (confirm('Are you sure you want to clear the property information?')) {
                nameInput.value = '';
                addressInput.value = '';
            }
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
}

function handlePropertySave(e) {
    e.preventDefault();
    const propertyInfo = {
        propertyName: document.getElementById('propertyName').value.trim(),
        address: document.getElementById('address').value.trim()
    };
    localStorage.setItem('quarto_property_info', JSON.stringify(propertyInfo));
    if (window.showNotification) window.showNotification('Property information saved successfully!', 'success');
}

function handlePaymentSettingsSave(e) {
    e.preventDefault();
    const paymentSettings = {
        dueDate: document.getElementById('dueDate').value
    };
    localStorage.setItem('quarto_payment_settings', JSON.stringify(paymentSettings));
    if (window.showNotification) window.showNotification('Payment settings saved successfully!', 'success');
}
