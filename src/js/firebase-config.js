// Firebase Configuration
// TODO: Replace with your project's config object from Firebase Console Settings > General > Your apps > SDK setup and configuration
const firebaseConfig = {
    apiKey: "AIzaSyC0bLk9EwE54WvR3fQhs2Vrm33BK_1DW3I",
    authDomain: "quarto-4d613.firebaseapp.com",
    projectId: "quarto-4d613",
    storageBucket: "quarto-4d613.firebasestorage.app",
    messagingSenderId: "146891261282",
    appId: "1:146891261282:web:7558a0f0bff08ce075183b",
    measurementId: "G-MEQECP9KSK"
};

// Initialize Firebase
firebase.initializeApp(firebaseConfig);
const auth = firebase.auth();
const db = firebase.firestore();

// Export for other files to use if using modules, but since we are using CDN links in HTML,
// these variables will be available globally. We can attach them to window to be explicit.
window.auth = auth;
window.db = db;
