/**
 * delete-tenant.js
 * Delete tenant with custom confirmation modal.
 */

const tenantDeleteState = window.QuartoState || null;

function getDeleteErrorMessage(error, fallback = 'Delete failed. Please try again.') {
    if (typeof window.getFriendlyErrorMessage === 'function') {
        return window.getFriendlyErrorMessage(error, fallback);
    }
    return fallback;
}

function escapeDeleteText(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/\"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function normalizeDeleteEmail(value) {
    if (tenantDeleteState?.normalizeEmail) {
        return tenantDeleteState.normalizeEmail(value);
    }
    return String(value || '').trim().toLowerCase();
}

function normalizeRoomNumberValue(raw) {
    const text = String(raw ?? '').trim();
    if (!text) return '';

    const numeric = Number(text);
    if (Number.isFinite(numeric) && numeric > 0) return String(numeric);

    return text;
}

function normalizeRoomKey(value) {
    return normalizeRoomNumberValue(value).toLowerCase();
}

function getTenantAssignedRoom(tenantData) {
    return normalizeRoomNumberValue(
        tenantData?.room ?? tenantData?.roomNumber ?? tenantData?.roomNo ?? ''
    );
}

function buildDeletedTenantDisplayName(tenantData, fallbackName = '') {
    const firstName = String(tenantData?.firstName || '').trim();
    const lastName = String(tenantData?.lastName || '').trim();
    const fromParts = [firstName, lastName].filter(Boolean).join(' ').trim();
    const fallback = String(fallbackName || '').trim();
    return fromParts || String(tenantData?.fullName || '').trim() || fallback || 'Tenant';
}

function isCurrentTenantAssignment(tenant) {
    const status = String(tenant?.status || tenant?.paymentStatus || '').trim().toLowerCase();
    return status !== 'past' && status !== 'inactive' && status !== 'deleted';
}

function getServerTimestampValue() {
    try {
        if (typeof firebase !== 'undefined' && firebase?.firestore?.FieldValue?.serverTimestamp) {
            return firebase.firestore.FieldValue.serverTimestamp();
        }
    } catch {
        // ignore and use ISO fallback
    }

    return new Date().toISOString();
}

function getRoomNumberValue(roomLike) {
    return normalizeRoomNumberValue(
        roomLike?.roomNumber ?? roomLike?.number ?? roomLike?.room ?? roomLike?.roomNo ?? ''
    );
}

function findRoomByNumber(roomValue) {
    const roomKey = normalizeRoomKey(roomValue);
    if (!roomKey) return null;

    const rooms = Array.isArray(window.rooms) ? window.rooms : [];
    return rooms.find((room) => normalizeRoomKey(getRoomNumberValue(room)) === roomKey) || null;
}

async function resolveManagedTenantDocRef(tenantData) {
    if (!window.db?.collection) return null;

    const managedCollection = window.db.collection('managed_tenants');
    const directDocId = String(tenantData?._docId || '').trim();

    if (directDocId) {
        try {
            const directRef = managedCollection.doc(directDocId);
            const directSnap = await directRef.get();
            if (directSnap.exists) return directRef;
        } catch (error) {
            console.warn('Could not verify managed_tenants doc by _docId:', error);
        }
    }

    const tenantUid = String(tenantData?.uid || '').trim();
    if (tenantUid) {
        try {
            const byUidSnap = await managedCollection.where('uid', '==', tenantUid).limit(1).get();
            if (!byUidSnap.empty) return byUidSnap.docs[0].ref;
        } catch (error) {
            console.warn('Could not query managed_tenants by uid:', error);
        }
    }

    const tenantIdRaw = String(tenantData?.id || '').trim();
    const tenantIdNumeric = Number(tenantIdRaw);

    if (tenantIdRaw) {
        try {
            const byStringIdSnap = await managedCollection.where('id', '==', tenantIdRaw).limit(1).get();
            if (!byStringIdSnap.empty) return byStringIdSnap.docs[0].ref;
        } catch (error) {
            console.warn('Could not query managed_tenants by string id:', error);
        }
    }

    if (tenantIdRaw && Number.isFinite(tenantIdNumeric)) {
        try {
            const byNumericIdSnap = await managedCollection.where('id', '==', tenantIdNumeric).limit(1).get();
            if (!byNumericIdSnap.empty) return byNumericIdSnap.docs[0].ref;
        } catch (error) {
            console.warn('Could not query managed_tenants by numeric id:', error);
        }
    }

    const tenantEmail = normalizeDeleteEmail(tenantData?.email);
    if (tenantEmail) {
        try {
            const byEmailSnap = await managedCollection.where('email', '==', tenantEmail).limit(1).get();
            if (!byEmailSnap.empty) return byEmailSnap.docs[0].ref;
        } catch (error) {
            console.warn('Could not query managed_tenants by email:', error);
        }
    }

    return null;
}

async function getRemainingActiveTenantsInRoom(roomValue) {
    const normalizedRoom = normalizeRoomNumberValue(roomValue);
    if (!normalizedRoom) return [];

    if (!window.db?.collection) {
        const cachedTenants = tenantDeleteState?.getTenants ? tenantDeleteState.getTenants() : [];
        return (Array.isArray(cachedTenants) ? cachedTenants : []).filter((tenant) => {
            if (!isCurrentTenantAssignment(tenant)) return false;
            return normalizeRoomKey(tenant?.room ?? tenant?.roomNumber ?? tenant?.roomNo) === normalizeRoomKey(normalizedRoom);
        });
    }

    const managedCollection = window.db.collection('managed_tenants');
    const numericRoom = Number(normalizedRoom);
    const hasNumeric = Number.isFinite(numericRoom) && numericRoom > 0;
    const queries = [];
    const addQuery = (field, value) => {
        if (value === '' || value === null || value === undefined) return;
        queries.push(managedCollection.where(field, '==', value).limit(20).get());
    };

    ['room', 'roomNumber', 'roomNo'].forEach((field) => {
        addQuery(field, normalizedRoom);
        if (hasNumeric) addQuery(field, numericRoom);
    });

    try {
        const snapshots = await Promise.all(queries);
        const docsByPath = new Map();

        snapshots.forEach((snap) => {
            (snap?.docs || []).forEach((doc) => {
                if (doc?.ref?.path) docsByPath.set(doc.ref.path, doc);
            });
        });

        return [...docsByPath.values()]
            .map((doc) => ({
                ...(doc.data() || {}),
                _docId: String(doc.id || '').trim()
            }))
            .filter((tenant) => {
                if (!isCurrentTenantAssignment(tenant)) return false;
                return normalizeRoomKey(tenant?.room ?? tenant?.roomNumber ?? tenant?.roomNo) === normalizeRoomKey(normalizedRoom);
            });
    } catch (error) {
        console.warn(`Failed to check remaining tenants for room ${normalizedRoom}.`, error);
        return null;
    }
}

async function markRoomAsVacant(roomValue) {
    const roomRaw = normalizeRoomNumberValue(roomValue);
    const roomKey = normalizeRoomKey(roomRaw);
    if (!roomKey) return false;

    const payload = {
        availability: 'Vacant',
        status: 'Vacant',
        tenantName: '',
        occupantName: '',
        updatedAt: getServerTimestampValue()
    };

    const inMemoryRoom = findRoomByNumber(roomRaw);

    if (window.db?.collection) {
        try {
            let updated = false;

            if (inMemoryRoom?.id) {
                await window.db.collection('rooms').doc(String(inMemoryRoom.id)).set(payload, { merge: true });
                updated = true;
            } else {
                const numericRoom = Number(roomRaw);
                const querySnapshots = [];

                if (Number.isFinite(numericRoom) && numericRoom > 0) {
                    querySnapshots.push(await window.db.collection('rooms').where('roomNumber', '==', numericRoom).limit(1).get());
                }

                querySnapshots.push(await window.db.collection('rooms').where('roomNumber', '==', roomRaw).limit(1).get());

                const matchedDoc = querySnapshots.find((snap) => !snap.empty)?.docs?.[0];
                if (matchedDoc?.ref) {
                    await matchedDoc.ref.set(payload, { merge: true });
                    updated = true;
                }
            }

            if (updated) {
                if (typeof window.refreshRoomsData === 'function') {
                    await window.refreshRoomsData();
                } else if (inMemoryRoom && typeof window.upsertRoomInMemory === 'function') {
                    window.upsertRoomInMemory({ ...inMemoryRoom, availability: 'Vacant', status: 'Vacant' }, inMemoryRoom.id);
                }
                return true;
            }
        } catch (error) {
            console.warn(`Failed to set room ${roomRaw} to Vacant after tenant delete.`, error);
        }
    }

    if (inMemoryRoom && typeof window.upsertRoomInMemory === 'function') {
        window.upsertRoomInMemory({ ...inMemoryRoom, availability: 'Vacant', status: 'Vacant' }, inMemoryRoom.id);
        return true;
    }

    return false;
}

async function syncAssignedRoomAfterTenantDelete(tenantData) {
    const assignedRoom = getTenantAssignedRoom(tenantData);
    if (!assignedRoom) {
        return { assignedRoom: '', roomVacated: false, roomCheckFailed: false };
    }

    const remainingTenants = await getRemainingActiveTenantsInRoom(assignedRoom);

    if (remainingTenants === null) {
        if (typeof window.renderRoomsTable === 'function') {
            window.renderRoomsTable();
        }
        return { assignedRoom, roomVacated: false, roomCheckFailed: true };
    }

    if (remainingTenants.length > 0) {
        if (typeof window.renderRoomsTable === 'function') {
            window.renderRoomsTable();
        }
        return { assignedRoom, roomVacated: false, roomCheckFailed: false };
    }

    const roomVacated = await markRoomAsVacant(assignedRoom);
    return { assignedRoom, roomVacated, roomCheckFailed: false };
}

async function deleteTenantClientSide(tenantData) {
    if (!window.db) throw new Error('Firestore not initialized.');

    const uid = String(tenantData?.uid || '').trim();
    const docId = String(tenantData?._docId || '').trim();
    const managedTenantRef = await resolveManagedTenantDocRef(tenantData);

    if (!uid && !docId && !managedTenantRef) {
        throw new Error('Tenant identifiers missing.');
    }

    const batch = window.db.batch();
    
    const deletionTimestamp = getServerTimestampValue();
    const expirationDateObj = new Date();
    expirationDateObj.setDate(expirationDateObj.getDate() + 30);
    const softDeletePayload = {
        isDeleted: true,
        deletionTimestamp,
        expirationDate: typeof firebase !== 'undefined' && firebase?.firestore?.Timestamp
            ? firebase.firestore.Timestamp.fromDate(expirationDateObj)
            : expirationDateObj.toISOString()
    };

    if (managedTenantRef) {
        batch.set(managedTenantRef, softDeletePayload, { merge: true });
    } else if (docId) {
        batch.set(window.db.collection('managed_tenants').doc(docId), softDeletePayload, { merge: true });
    }

    if (uid) {
        batch.set(window.db.collection('tenants').doc(uid), softDeletePayload, { merge: true });
        batch.set(window.db.collection('pendingApproval').doc(uid), softDeletePayload, { merge: true });

        try {
            const paymentsSnap = await window.db.collection('managed_payments').where('tenantUid', '==', uid).limit(20).get();
            paymentsSnap.forEach(doc => batch.set(doc.ref, softDeletePayload, { merge: true }));
        } catch (err) {
            console.warn("Could not fetch managed_payments for deletion:", err);
        }
    }

    await batch.commit();
    return true;
}

function removeTenantRecords(tenantData) {
    const tenantId = String(tenantData?.id || '');
    const tenantUid = String(tenantData?.uid || '').trim();
    const tenantEmail = normalizeDeleteEmail(tenantData?.email);

    const tenants = (tenantDeleteState?.getTenants ? tenantDeleteState.getTenants() : []).filter(item => {
        const byId = tenantId && String(item?.id || '') === tenantId;
        const byUid = tenantUid && String(item?.uid || '').trim() === tenantUid;
        const itemEmail = normalizeDeleteEmail(item?.email);
        const byEmail = tenantEmail && itemEmail === tenantEmail;
        return !(byId || byUid || byEmail);
    });

    tenantDeleteState?.saveTenants?.(tenants);
    window.tenants = tenants;
    window.roomTenants = tenants;

    const payments = (tenantDeleteState?.getPayments ? tenantDeleteState.getPayments() : []).filter(payment => {
        const byTenantId = tenantId && String(payment?.tenantId || '') === tenantId;
        const paymentEmail = normalizeDeleteEmail(payment?.tenantEmail);
        const byEmail = tenantEmail && paymentEmail === tenantEmail;
        return !(byTenantId || byEmail);
    });

    tenantDeleteState?.savePayments?.(payments);

    if (tenantUid) {
        tenantDeleteState?.removeTenantProfile?.(tenantUid);
        tenantDeleteState?.setApprovalState?.(tenantUid, 'rejected', tenantData?.email || '');
    }
    tenantDeleteState?.removePendingApproval?.({ uid: tenantUid, email: tenantEmail });

    const activeSession = tenantDeleteState?.getActiveSession?.();
    if (activeSession && activeSession.role === 'tenant') {
        const sameUid = tenantUid && String(activeSession.uid || '') === tenantUid;
        const sameEmail = tenantEmail
            && normalizeDeleteEmail(activeSession.email) === tenantEmail;
        if (sameUid || sameEmail) {
            tenantDeleteState.clearActiveSession();
        }
    }

    if (typeof window.renderRoomsTable === 'function') {
        window.renderRoomsTable();
    }
}

window.deleteTenant = function (row) {
    const tenantId = row?.getAttribute('data-id');
    const tenantName = row?.cells?.[0]?.textContent || 'this tenant';

    const tenants = tenantDeleteState?.getTenants ? tenantDeleteState.getTenants() : [];
    const tenantData = tenants.find((item) => {
        const rowId = String(tenantId || '').trim();
        return String(item?.id || '').trim() === rowId
            || String(item?._docId || '').trim() === rowId
            || String(item?.uid || '').trim() === rowId;
    });
    if (!tenantData) {
        if (typeof window.showNotification === 'function') {
            window.showNotification('Tenant data not found.', 'error');
        }
        return;
    }

    if (typeof window.Modal !== 'function') {
        return;
    }

    // Build the expected full name for confirmation matching
    const expectedFirstName = String(tenantData?.firstName || '').trim();
    const expectedLastName = String(tenantData?.lastName || '').trim();
    const expectedFullName = [expectedFirstName, expectedLastName].filter(Boolean).join(' ').trim()
        || String(tenantData?.fullName || '').trim()
        || tenantName.trim();

    const modal = new Modal({
        title: 'Archive Tenant',
        content: `
            <div class="delete-tenant-confirmation">
                <p style="margin-bottom: 12px;">
                    Are you sure you want to archive <strong>${escapeDeleteText(tenantName)}</strong>?
                    Their records will be hidden from the active list for 30 days before being permanently removed.
                </p>
                <p style="margin-bottom: 4px; color: #dc2626; font-weight: 600; font-size: 0.9em;">
                    ⚠️ The tenant's login access will be disabled immediately.
                </p>
                <p style="margin-bottom: 16px; font-size: 0.88em; color: #6b7280;">
                    To confirm, type the tenant's full name below:
                </p>
                <div style="margin-bottom: 8px;">
                    <label for="deleteTenantNameConfirm" style="display:block; font-size:0.85em; font-weight:600; margin-bottom:4px; color:#374151;">
                        Type: <span style="color:#dc2626;">${escapeDeleteText(expectedFullName)}</span>
                    </label>
                    <input
                        type="text"
                        id="deleteTenantNameConfirm"
                        autocomplete="off"
                        placeholder="Enter tenant's full name to confirm"
                        style="width:100%; padding:8px 12px; border:1.5px solid #d1d5db; border-radius:6px; font-size:0.95em; box-sizing:border-box;"
                    />
                    <span id="deleteNameMismatchHint" style="display:none; color:#dc2626; font-size:0.82em; margin-top:4px;">
                        Name does not match. Please type the exact full name.
                    </span>
                </div>
            </div>
        `,
        width: 'small',
        confirmText: 'Archive Tenant',
        cancelText: 'Cancel',
        showCloseButton: false,
        onConfirm: async () => {
            const confirmBtn = modal.overlay.querySelector('.confirm-action');
            if (confirmBtn?.disabled) return;

            // Final name match check before proceeding
            const nameInput = document.getElementById('deleteTenantNameConfirm');
            const typedName = String(nameInput?.value || '').trim();
            if (typedName.toLowerCase() !== expectedFullName.toLowerCase()) {
                const hint = document.getElementById('deleteNameMismatchHint');
                if (hint) {
                    hint.style.display = 'block';
                }
                if (nameInput) {
                    nameInput.style.borderColor = '#dc2626';
                    nameInput.focus();
                }
                return;
            }

            if (confirmBtn) {
                confirmBtn.disabled = true;
                confirmBtn.textContent = 'Archiving...';
            }

            try {
                let authDeleted = false;

                // Prefer Cloud Function (deletes Firebase Auth + full cascade)
                if (window.functions) {
                    try {
                        const callable = window.functions.httpsCallable('deleteTenantCascade');
                        const result = await callable({
                            tenantId: String(tenantData?.id || '').trim(),
                            uid: String(tenantData?.uid || '').trim(),
                            email: String(tenantData?.email || '').trim().toLowerCase(),
                            managedTenantDocId: String(tenantData?._docId || '').trim(),
                            requireAuthDeletion: true
                        });

                        const resultData = result?.data || {};
                        authDeleted = resultData?.authDeleted === true;

                        if (!authDeleted && resultData?.authDeleteError) {
                            console.warn('Auth deletion issue:', resultData.authDeleteError);
                        }
                    } catch (callableError) {
                        console.warn('deleteTenantCascade callable failed, falling back to client-side delete:', callableError);
                        // Fallback to client-side Firestore-only deletion
                        await deleteTenantClientSide(tenantData);
                    }
                } else {
                    // No Cloud Functions available — client-side only
                    await deleteTenantClientSide(tenantData);
                }

                removeTenantRecords(tenantData);
                const roomSync = await syncAssignedRoomAfterTenantDelete(tenantData);

                if (typeof window.reloadTenantsTable === 'function') {
                    await window.reloadTenantsTable();
                } else if (typeof window.renderTenantsTable === 'function') {
                    window.renderTenantsTable();
                }

                const deletedTenantName = buildDeletedTenantDisplayName(tenantData, tenantName);
                const auditEntry = {
                    action: 'tenant_deleted',
                    icon: '🗑️',
                    summaryText: `Deleted tenant ${deletedTenantName}`,
                    details: roomSync?.assignedRoom
                        ? `Deleted tenant ${deletedTenantName} and released Room ${roomSync.assignedRoom}.`
                        : `Deleted tenant ${deletedTenantName}.`,
                    targetType: 'tenant',
                    targetId: String(tenantData.uid || tenantData.id || ''),
                    targetLabel: deletedTenantName,
                    before: tenantData,
                    after: null,
                };
                if (typeof tenantDeleteState?.recordAuditLog === 'function') {
                    tenantDeleteState.recordAuditLog(auditEntry);
                } else {
                    tenantDeleteState?.pushAdminRecentActivity?.(auditEntry);
                }

                if (typeof window.showNotification === 'function') {
                    const authMessage = authDeleted
                        ? ' Login access has been disabled.'
                        : ' Login account status may still need manual review.';
                    const roomMessage = roomSync?.roomVacated && roomSync?.assignedRoom
                        ? ` Room ${roomSync.assignedRoom} is now set to Vacant.`
                        : roomSync?.roomCheckFailed && roomSync?.assignedRoom
                            ? ` Room ${roomSync.assignedRoom} could not be rechecked automatically, so please verify its status.`
                            : '';
                    window.showNotification(`Tenant archived.${authMessage}${roomMessage}`, 'success');
                }

                modal.close();
            } catch (error) {
                console.error('Tenant delete failed:', error);
                if (typeof window.showNotification === 'function') {
                    window.showNotification(getDeleteErrorMessage(error), 'error');
                }
                if (confirmBtn) {
                    confirmBtn.disabled = false;
                    confirmBtn.textContent = 'Archive Tenant';
                }
            }
        }
    });

    modal.open();

    // Style the confirm button as destructive and disable it initially
    const confirmBtn = modal.overlay.querySelector('.confirm-action');
    if (confirmBtn) {
        confirmBtn.style.background = '#dc2626';
        confirmBtn.style.color = '#ffffff';
        confirmBtn.disabled = true;
        confirmBtn.style.opacity = '0.5';
        confirmBtn.style.cursor = 'not-allowed';
    }

    // Enable the delete button only when the typed name matches
    const nameInput = document.getElementById('deleteTenantNameConfirm');
    if (nameInput && confirmBtn) {
        nameInput.addEventListener('input', () => {
            const typedName = String(nameInput.value || '').trim();
            const matches = typedName.toLowerCase() === expectedFullName.toLowerCase();

            confirmBtn.disabled = !matches;
            confirmBtn.style.opacity = matches ? '1' : '0.5';
            confirmBtn.style.cursor = matches ? 'pointer' : 'not-allowed';
            nameInput.style.borderColor = !typedName ? '#d1d5db' : matches ? '#16a34a' : '#dc2626';

            const hint = document.getElementById('deleteNameMismatchHint');
            if (hint) {
                hint.style.display = (typedName && !matches) ? 'block' : 'none';
            }
        });
    }
};
