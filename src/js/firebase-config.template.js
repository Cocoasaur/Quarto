// Firebase Configuration
// TODO: Replace with your project's config object from Firebase Console Settings > General > Your apps > SDK setup and configuration
const firebaseConfig = {
    apiKey: "{{FIREBASE_API_KEY}}",
    authDomain: "{{FIREBASE_AUTH_DOMAIN}}",
    projectId: "{{FIREBASE_PROJECT_ID}}",
    storageBucket: "{{FIREBASE_STORAGE_BUCKET}}",
    messagingSenderId: "{{FIREBASE_MESSAGING_SENDER_ID}}",
    appId: "{{FIREBASE_APP_ID}}",
    measurementId: "{{FIREBASE_MEASUREMENT_ID}}"
};

// Cloud Functions (callable) require the Blaze plan. Keep this disabled on Spark to avoid
// cloudfunctions.net calls (which surface as CORS/preflight failures when functions aren't deployed).
// This project now relies on callable Functions for auth and tenant management flows.
const ENABLE_CLOUD_FUNCTIONS = true;

// Initialize Firebase
firebase.initializeApp(firebaseConfig);
const auth = firebase.auth();
const db = firebase.firestore();

// Enable offline persistence to drastically reduce reads across page loads
db.enablePersistence({ synchronizeTabs: true }).catch((err) => {
    if (err.code === 'failed-precondition') {
        console.warn('Multiple tabs open or persistence issue.');
    } else if (err.code === 'unimplemented') {
        console.warn('Browser does not support persistence.');
    }
});
const functions = ENABLE_CLOUD_FUNCTIONS && typeof firebase.functions === "function"
    ? firebase.app().functions("asia-southeast1")
    : null;

// Export for other files to use if using modules, but since we are using CDN links in HTML,
// these variables will be available globally. We can attach them to window to be explicit.
window.auth = auth;
window.db = db;
window.functions = functions;
