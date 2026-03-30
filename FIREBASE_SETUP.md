# Firebase Setup Guide for Quarto

Follow these steps to configure your Firebase project and connect it to the Quarto application.

## 1. Create a Firebase Project
1. Go to the [Firebase Console](https://console.firebase.google.com/).
2. Click **"Add project"** (or "Create a project").
3. Enter a project name (e.g., `Quarto-App`).
4. (Optional) Disable Google Analytics for this project to simplify the setup, then click **"Create project"**.
5. Wait for the project to be ready and click **"Continue"**.

## 2. Register Your Web App
1. On the Project Overview page, click the **Web icon** (`</>`) under "Get started by adding Firebase to your app".
2. Enter an App nickname (e.g., `Quarto Web`).
3. Click **"Register app"**.
4. You will see a code block containing `const firebaseConfig = { ... };`.
5. **Copy the content inside the `{ ... }` brackets** (apiKey, authDomain, etc.).
6. Open your local file: `src/js/firebase-config.js`.
7. Replace the placeholder values with the real keys you just copied.

## 3. Enable Authentication
1. In the Firebase Console left sidebar, expand **build** and click **Authentication**.
2. Click **"Get started"**.
3. Select the **Sign-in method** tab.
4. Click on **Email/Password**.
5. Toggle **Enable** to ON.
6. Click **"Save"**.

## 4. Enable Firestore Database
1. In the left sidebar, click **Firestore Database**.
2. Click **"Create database"**.
3. Choose a Location (default is usually fine) and click **"Next"**.
4. **Important**: Choose **"Start in test mode"**.
   - This allows your app to read/write data easily while developing.
   - *Note: You will need to update security rules before launching properly to production.*
5. Click **"Create"**.

## 5. Verification
1. Open `src/auth/sign-up.html` in your browser.
2. Sign up with a new email address.
3. Check your Firebase Console:
   - **Authentication Tab**: You should see the new user listed.
   - **Firestore Database Tab**: You should see a `pendingApproval` collection with a document for the new user ID (status pending). After admin approval, you should see a `tenants/{uid}` document and a `managed_tenants` record.

## Deleting Tenants (Spark Plan Note)
When you delete a tenant from the Quarto admin UI, it removes the tenant’s Firestore records used for access checks (so the tenant can’t use the app anymore). However, on the **Firebase Spark plan**, the tenant’s **Firebase Authentication** user entry will still remain.

To fully remove the tenant from Authentication:
1. Go to **Firebase Console → Authentication → Users**.
2. Search for the tenant by **email**.
3. Select the user and click **Delete**.

If you want the system to delete Authentication users automatically, you’ll need a trusted server using the Firebase Admin SDK (for example Cloud Functions on the **Blaze** plan, or your own backend).
