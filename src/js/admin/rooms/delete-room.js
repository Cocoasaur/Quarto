/**
 * delete-room.js
 * Logic for deleting a room.
 */

window.deleteRoom = function (id) {
    // This confirmation can be replaced with a more robust modal like showGlobalConfirmation
    if (confirm('Are you sure you want to delete this room?')) {
        let rooms = JSON.parse(localStorage.getItem('quarto_rooms')) || [];
        rooms = rooms.filter(r => r.id != id);
        localStorage.setItem('quarto_rooms', JSON.stringify(rooms));

        // renderRoomCards also updates stats, so only one call is needed.
        if (window.renderRoomCards) {
            window.renderRoomCards();
        }
    }
};
