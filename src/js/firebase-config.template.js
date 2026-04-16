// Firebase Configuration
// TODO: Replace with your project's config object from Firebase Console Settings > General > Your apps > SDK setup and configuration
function decodeBase64(value) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    try {
        return atob(raw);
    } catch (error) {
        console.warn('Unable to decode Firebase API key.');
        return '';
    }
}

const firebaseConfig = {
    // Note: API keys are identifiers (not secrets), but we still avoid embedding the literal value
    // to reduce accidental exposure in DevTools Sources string search.
    apiKey: decodeBase64("{{FIREBASE_API_KEY_B64}}"),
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

// --------------------------------------------
// Centralized Auth Error Sanitization
// --------------------------------------------
window.QuartoAuth = window.QuartoAuth || {};

// Maps Firebase Auth error codes -> user-friendly messages.
// Restriction: never show raw `error.code` or `error.message` to users.
window.QuartoAuth.errorMap = Object.freeze({
    // Sign-in / credentials
    "auth/invalid-credential": "Invalid email or password.",
    "auth/user-not-found": "No account found with this email.",
    "auth/wrong-password": "Invalid email or password.",
    "auth/invalid-email": "Please enter a valid email address.",
    "auth/user-disabled": "This account has been disabled. Please contact support.",

    // Sign-up
    "auth/email-already-in-use": "An account already exists with this email.",
    "auth/weak-password": "Password must be at least 6 characters.",
    "auth/operation-not-allowed": "This sign-in method is currently disabled.",

    // Rate limits / networking
    "auth/too-many-requests": "Too many attempts. Please try again later.",
    "auth/network-request-failed": "Network error. Please check your connection and try again.",
    "auth/timeout": "Request timed out. Please try again.",

    // Session / state
    "auth/requires-recent-login": "Please sign in again to continue.",
    "auth/popup-closed-by-user": "Sign-in was canceled. Please try again.",
    "auth/popup-blocked": "Popup was blocked. Please allow popups and try again."
});

window.QuartoAuth.getFriendlyAuthErrorMessage = function getFriendlyAuthErrorMessage(error, fallbackMessage) {
    const fallback = String(fallbackMessage || "Something went wrong. Please try again.");

    const code = (error && typeof error.code === "string") ? error.code.trim() : "";
    if (code && window.QuartoAuth.errorMap[code]) return window.QuartoAuth.errorMap[code];

    // Some Firebase errors embed code in message; do not surface it.
    return fallback;
};

window.QuartoAuth.toUserFacingError = function toUserFacingError(error, fallbackMessage) {
    const safeMessage = window.QuartoAuth.getFriendlyAuthErrorMessage(error, fallbackMessage);
    const safeError = new Error(safeMessage);
    safeError.name = "UserFacingAuthError";
    safeError.isUserFacing = true;
    return safeError;
};

function wrapAuthMethod(authInstance, methodName, fallbackMessage) {
    if (!authInstance || typeof authInstance[methodName] !== "function") return;

    const original = authInstance[methodName].bind(authInstance);
    authInstance[methodName] = async (...args) => {
        try {
            return await original(...args);
        } catch (error) {
            throw window.QuartoAuth.toUserFacingError(error, fallbackMessage);
        }
    };
}

// Initialize Firebase
firebase.initializeApp(firebaseConfig);
const auth = firebase.auth();
const db = firebase.firestore();

// Ensure every common Auth call is sanitized consistently across the app.
wrapAuthMethod(auth, "signInWithEmailAndPassword", "Unable to sign in. Please try again.");
wrapAuthMethod(auth, "createUserWithEmailAndPassword", "Unable to create account. Please try again.");
wrapAuthMethod(auth, "sendPasswordResetEmail", "Unable to send reset email. Please try again.");
wrapAuthMethod(auth, "signOut", "Unable to sign out. Please try again.");
wrapAuthMethod(auth, "signInWithCustomToken", "Unable to sign in. Please try again.");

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

// Signal to pages that Firebase has been initialized (avoid polling loops).
window.dispatchEvent(new Event('firebase-ready'));
