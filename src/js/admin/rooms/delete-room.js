/**
 * delete-room.js
 * Logic for deleting a room.
 */

async function performRoomDelete(id) {
    try {
        if (window.db) {
            await window.db.collection('rooms').doc(String(id)).delete();
            if (typeof window.refreshRoomsData === 'function') {
                await window.refreshRoomsData();
            } else if (typeof window.removeRoomInMemory === 'function') {
                window.removeRoomInMemory(id);
            }
        } else if (typeof window.removeRoomInMemory === 'function') {
            window.removeRoomInMemory(id);
        } else {
            let rooms = JSON.parse(localStorage.getItem('quarto_rooms')) || [];
            rooms = rooms.filter(r => String(r.id) !== String(id));
            localStorage.setItem('quarto_rooms', JSON.stringify(rooms));
            if (window.renderRoomCards) {
                window.renderRoomCards();
            }
        }

        if (window.showNotification) {
            window.showNotification('Room deleted successfully.', 'success');
        }
    } catch (error) {
        console.error('Failed to delete room:', error);
        if (window.showNotification) window.showNotification('Failed to delete room.', 'error');
    }
}

window.deleteRoom = function (id) {
    const message = 'Are you sure you want to delete this room? This action cannot be undone.';

    if (typeof window.showGlobalConfirmation === 'function') {
        window.showGlobalConfirmation('Delete Room', message, () => {
            performRoomDelete(id);
        });
        return;
    }

    if (typeof window.Modal === 'function') {
        const modal = new window.Modal({
            title: 'Delete Room',
            content: `<p style="margin:0;color:#374151;">${message}</p>`,
            width: 'small',
            confirmText: 'Delete',
            cancelText: 'Cancel',
            onConfirm: async (instance) => {
                await performRoomDelete(id);
                instance.close();
            }
        });
        modal.open();
        return;
    }

    // Final fallback if modal component is unavailable.
    performRoomDelete(id);
};
