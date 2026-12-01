<p align="center">
  <img src="src/assets/Logo/Quarto_Logo.png" alt="Quarto logo" width="120">
</p>

<h1 align="center">Quarto</h1>

<p align="center">A web-based boarding house management system for administrators and tenants.</p>

## Overview

Quarto handles the day-to-day operations of boarding houses and small rental properties: tenant onboarding, room assignments, billing, payments, and tenant requests. Administrators manage the property from a dashboard, while tenants get their own portal to track payments and submit requests.

The name comes from the Spanish and Italian word *quarto*, meaning "room."

## Features

**Administrators**
- Dashboard with revenue, occupancy, and collection charts
- Tenant applications, approvals, and records, with archive and restore
- Room management and tenant assignment
- Charges and payments: monthly charge generation, recording, voiding, and printable receipts
- Promissory request review
- Support ticket inbox and announcements
- Reports and audit logs, both exportable
- Property and email settings

**Tenants**
- Personal dashboard and payment history
- Promissory requests and support tickets
- Announcements and notifications
- Profile management
- Email confirmations and due-date reminders

## Tech Stack

- **Frontend:** HTML, CSS, vanilla JavaScript, Chart.js
- **Backend:** Firebase Authentication, Cloud Firestore, Cloud Functions (Node.js 22, Nodemailer)
- **Hosting:** Firebase Hosting

## Project Structure

```
Quarto/
├── src/                  # Static site served by Firebase Hosting
│   ├── admin/            # Admin pages
│   ├── tenant/           # Tenant pages
│   ├── auth/             # Sign-in, sign-up, verification
│   ├── js/               # Page logic and shared modules
│   ├── css/              # Stylesheets
│   └── assets/           # Logo and media
├── functions/            # Cloud Functions (approvals, billing, payments, email)
├── docs/diagrams/        # System diagrams (PDF, SVG, Mermaid)
├── firestore.rules       # Firestore security rules
├── firebase.json         # Firebase configuration
└── build_config.py       # Generates src/js/firebase-config.js from .env
```

## Getting Started

**Prerequisites:** Node.js 22, Python 3, the [Firebase CLI](https://firebase.google.com/docs/cli), and a Firebase project with Authentication (email/password), Firestore, and Functions enabled.

1. Clone the repository and install function dependencies:
   ```bash
   git clone https://github.com/Cocoasaur/Quarto.git
   cd Quarto/functions && npm install && cd ..
   ```
2. Copy `.env.example` to `.env` and fill in your Firebase web app config.
3. Generate the client config:
   ```bash
   python3 build_config.py
   ```
4. Point the CLI at your project (`firebase use <project-id>`), then run locally or deploy:
   ```bash
   firebase emulators:start   # local
   firebase deploy            # production
   ```

**First administrator:** sign up through the app, then create a document at `admins/{uid}` in the Firestore console. Clients cannot create admin accounts by design.

**Email:** configure SMTP credentials in the `settings/email` Firestore document or through the `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, and `SMTP_PASS` function environment variables.

## Security

The Firebase web config in `src/js/firebase-config.js` is public by design. Access control is enforced by `firestore.rules` and server-side role checks in Cloud Functions. If you find a vulnerability, please report it privately to the maintainers rather than opening a public issue.

## Documentation

Class, use case, activity, sequence, ERD, data flow, and context diagrams are available in [`docs/diagrams`](docs/diagrams).

## License

Released under the [MIT License](LICENSE). Built by Tubercode.
