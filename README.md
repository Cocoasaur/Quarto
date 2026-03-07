# Quarto - Boarding House Management System

![Quarto Logo](assets/Logo/Quarto_Logo.png)

A modern, intuitive web application designed to streamline the management of boarding houses. **Quarto** provides comprehensive tools for administrators and tenants to efficiently manage rooms, payments, tenants, and maintenance requests.

---

## 📋 Table of Contents

- [Overview](#overview)
- [Development Team](#development-team)
- [Name Origin](#name-origin)
- [Features](#features)
- [Tech Stack](#tech-stack)
- [Project Structure](#project-structure)
- [System Diagrams](#system-diagrams)
- [Installation & Setup](#installation--setup)
- [Usage Guide](#usage-guide)
- [Admin Dashboard](#admin-dashboard)
- [Tenant Dashboard](#tenant-dashboard)
- [Authentication](#authentication)
- [Future Enhancements](#future-enhancements)
- [Contributing](#contributing)
- [License](#license)

---

## 🎯 Overview

**Quarto** is a lightweight, modern system designed to simplify daily operations in apartments, boarding houses, and lodging establishments. Quarto helps you maintain efficiency, control, and organization whether you're managing a residential property or a complex of apartments.

With an intuitive user interface and powerful backend capabilities, Quarto serves two main stakeholders:
- **Administrators** - Manage the property, tenants, finances, and operations
- **Tenants** - Manage their accounts, payments, create promissory notes, and support requests

---

## 👥 Development Team

**Team Name:** Tubercode

### Team Members

| Name | Role |
|------|------|

---

## 📖 Name Origin

The name **Quarto** was inspired by the Spanish and Italian terms "quarto" (meaning "room" or "quarter"). It represents the system's primary purpose: to control rooms and their occupants efficiently.

---

## ✨ Features

### 🏢 Admin Features

#### Dashboard & Analytics
- **Real-time Dashboard** - Comprehensive overview of all operations
  - Revenue tracking with trend analysis
  - Occupancy rate monitoring
  - Payment collection statistics
  - Maintenance issue tracking
- **Interactive Charts** - Visualize data with multiple time periods
  - Revenue Trend (Week, Month, Year)
  - Occupancy Rate (Week, Month, Year)
  - Payment Collection (Week, Month, Year)
- **Quick Statistics** - Key metrics at a glance
  - Monthly Revenue
  - Rooms Occupied
  - Pending Payments
  - Maintenance Issues

#### Tenant Management
- **Comprehensive Tenant Tracking**
  - Add new tenants with detailed information
  - Edit tenant details and assignments
  - View complete tenant database
  - Track stay durations and room assignments
  - Search and filter tenants
- **Modal-Based Operations** - Quick add/edit/view functionality
- **Tenant Profiles** - Complete tenant history and information

#### Room Management
- **Room Allocation** - Monitor room availability and occupancy status
- **Room Details** - Track room information and assigned tenants
- **Occupancy Monitoring** - Real-time room status updates
- **Room Assignment** - Assign/reassign tenants to rooms

#### Billing & Payments
- **Payment Tracking** - Record and monitor all payments
- **Billing Statements** - Generate comprehensive billing reports
- **Payment History** - Complete payment records and dates
- **Due Management** - Track outstanding dues
- **Revenue Monitoring** - Monitor income streams
- **Payment Verification** - Confirm and validate payments

#### Promissory Notes Management
- **Promissory Note Creation** - Issue formal payment notes
- **Payment Arrangement Tracking** - Monitor payment obligations
- **Status Updates** - Track promissory note status
- **Tenant Requests** - Accept promissory note requests from tenants

#### Notifications System
- **Real-time Alerts** - Instant notifications for important events
- **Message Management** - Send messages to tenants
- **Badge Notifications** - Visual indicators for new messages
- **Notification History** - Review past notifications

#### Reports & Analytics
- **Comprehensive Reporting** - Generate detailed system reports
- **Data Visualization** - Charts and graphs for analysis
- **Income Reports** - Revenue summaries and trends
- **Occupancy Reports** - Occupancy statistics and history
- **Tenant Activity Reports** - Activity logs and patterns
- **Export Functionality** - Download reports in multiple formats

#### Settings & Configuration
- **System Settings** - Configure system parameters
- **Admin Preferences** - Customize dashboard appearance
- **Property Settings** - Manage property information
- **User Management** - Manage admin accounts (if multi-admin)

#### Help & Support
- **In-App Documentation** - Comprehensive help resources
- **User Guides** - Step-by-step tutorials
- **FAQs** - Frequently asked questions
- **Support Contact** - Direct support channels

---

### 👤 Tenant Features

#### Personal Dashboard
- **Account Overview** - Current status and key information
- **Room Information** - Assigned room details
- **Quick Links** - Fast access to important functions
- **Notification Center** - View latest updates

#### Payment Management
- **Payment History** - Complete record of all payments
- **View Due Dates** - Upcoming payment deadlines
- **Payment Records** - Download payment receipts
- **Outstanding Balance** - Current balance owed
- **Payment Tracking** - Monitor payment status

#### Promissory Request Submission
- **Request Submission** - Submit formal promissory notes
  - Specify amount and requested payment date
  - Provide detailed reason/explanation
  - Attach supporting documents (if needed)
- **Request Status Tracking** - Monitor request progress
- **Request History** - View past requests and outcomes
- **Negotiation Timeline** - Track admin responses

#### Support Ticket System
- **Ticket Submission** - Report issues and request assistance
  - Maintenance requests
  - Billing concerns
  - General inquiries
  - Emergency issues
- **Ticket Status Tracking** - Monitor ticket progress
- **Communication Thread** - Communicate with admin
- **Ticket History** - Review past tickets
- **Priority Levels** - Submit tickets with urgency levels

#### Account Status
- **Status Overview** - Current account status
- **Payment Status** - Outstanding payments status
- **Room Status** - Current room assignment
- **Account Activity** - Recent account activities
- **Warnings/Alerts** - Important account notifications

#### Profile Management
- **Personal Information** - Update name, contact details
- **Emergency Contacts** - Add/edit emergency contacts
- **Profile Picture** - Upload profile image
- **Account Settings** - Personal preferences
- **Password Management** - Change password securely

---

### 🔐 Security & Authentication

- **Secure Login System** - Username/email and password authentication
- **User Registration** - New account creation with validation
- **Session Management** - Secure session handling
- **Role-Based Access Control** - Admin and Tenant roles with different permissions
- **Password Security** - Secure password handling (backend-ready)
- **Session Timeout** - Automatic logout for security

---

### 📱 User Experience

- **Responsive Design** - Works on desktop, tablet, and mobile
- **Modern Interface** - Clean, intuitive design
- **Dark/Light Mode Support** - Theme-ready architecture
- **Intuitive Navigation** - Easy-to-use menus and navigation
- **Mobile-Friendly Sidebar** - Collapsible navigation for smaller screens
- **Search Functionality** - Quick search across the system
- **Badge Notifications** - Visual indicators for messages and alerts
- **Smooth Transitions** - Polished animations and transitions

---

## 🛠️ Tech Stack

### Frontend Technologies

| Technology | Purpose | Version |
|------------|---------|---------|
| **HTML5** | Semantic markup and structure | Latest |
| **CSS3** | Modern styling with variables | Latest |
| **JavaScript (ES6+)** | Dynamic interactions and logic | Latest |
| **Chart.js** | Data visualization library | 3.x+ |

### Architecture Patterns
- **Component-Based CSS** - Modular styling approach
- **MVC-Ready Structure** - Organized folder hierarchy
- **Responsive Design** - Mobile-first approach
- **CSS Variables** - Theme management and customization

### Browser Support

| Browser | Support | Notes |
|---------|---------|-------|
| Chrome | ✅ Full | Latest version recommended |
| Firefox | ✅ Full | Latest version recommended |
| Safari | ✅ Full | Latest version recommended |
| Microsoft Edge | ✅ Full | Canvas elements require explicit dimensions |

---

## 📁 Project Structure

```
Quarto/
├── src/
│   ├── admin/                          # Admin dashboard pages (HTML)
│   │   ├── dashboard.html             # Main admin overview
│   │   ├── tenants.html               # Tenant management
│   │   ├── rooms.html                 # Room management
│   │   ├── payments.html              # Payment tracking
│   │   ├── promissory.html            # Promissory notes management
│   │   ├── notifications.html         # Notifications center
│   │   ├── reports.html               # Reports & analytics
│   │   ├── settings.html              # Admin settings
│   │   └── help.html                  # Help documentation
│   │
│   ├── tenant/                         # Tenant dashboard pages (HTML)
│   │   ├── tenant-dashboard.html      # Main tenant dashboard
│   │   ├── my-payments.html           # Payment management
│   │   ├── promissory-request.html    # Promissory request submission
│   │   ├── status.html                # Account status
│   │   ├── support-tickets.html       # Support ticket management
│   │   ├── tenant-profile.html        # Profile management
│   │   └── tenant-help.html           # Tenant help resources
│   │
│   ├── auth/                           # Authentication pages (HTML)
│   │   ├── sign-in.html               # Login page
│   │   └── sign-up.html               # Registration page
│   │
│   ├── components/                     # Reusable HTML Components
│   │   ├── sidebar.html               # Dynamic sidebar structure
│   │   ├── topbar.html                # Dynamic topbar structure
│   │   └── mini-notifications.html    # Notification popup fragment
│   │
│   ├── css/                            # Stylesheets (Modular)
│   │   ├── global.css                 # Global variables & base styles
│   │   ├── components/                # Reusable UI styles (sidebar, topbar, modals)
│   │   ├── admin/                     # Admin-specific feature styles
│   │   ├── tenant/                    # Tenant-specific feature styles
│   │   └── notifications/              # Notification & Announcement styles
│   │
│   ├── js/                             # JavaScript Logic (Modular)
│   │   ├── layout.js                   # Layout injection & performance engine
│   │   ├── firebase-config.js          # Central Firebase initialization
│   │   ├── components/                 # Shared UI logic (modals, toggles)
│   │   ├── admin/                      # Admin business logic (dashboard, etc.)
│   │   ├── auth/                       # Firebase Auth handlers
│   │   ├── tenant/                     # Tenant business logic
│   │   └── notifications/              # Announcement & Notification logic
│   │
│   └── assets/                         # Static media assets (Logo, etc.)
│
├── index.html                          # Landing page / Role selection
└── README.md                           # Documentation (this file)
```

---

## 🧩 System Diagrams

The diagrams below are generated from the current codebase (`src/js/*`, `functions/index.js`, and `firestore.rules`) and provided in both PDF and SVG formats, with Mermaid source files for editing.

- Class Diagram (cleaned layout): [PDF](docs/diagrams/quarto-class-diagram.pdf) | [SVG](docs/diagrams/quarto-class-diagram.svg) | [MMD](docs/diagrams/mermaid/quarto-class-diagram.mmd)
- Use Case Diagram: [PDF](docs/diagrams/quarto-use-case-diagram.pdf) | [SVG](docs/diagrams/quarto-use-case-diagram.svg) | [MMD](docs/diagrams/mermaid/quarto-use-case-diagram.mmd)
- Activity Diagram: [PDF](docs/diagrams/quarto-activity-diagram.pdf) | [SVG](docs/diagrams/quarto-activity-diagram.svg) | [MMD](docs/diagrams/mermaid/quarto-activity-diagram.mmd)
- Sequence Diagram: [PDF](docs/diagrams/quarto-sequence-diagram.pdf) | [SVG](docs/diagrams/quarto-sequence-diagram.svg) | [MMD](docs/diagrams/mermaid/quarto-sequence-diagram.mmd)
- ERD Diagram: [PDF](docs/diagrams/quarto-erd-diagram.pdf) | [SVG](docs/diagrams/quarto-erd-diagram.svg) | [MMD](docs/diagrams/mermaid/quarto-erd-diagram.mmd)
- Data Flow Diagram (Level 1): [PDF](docs/diagrams/quarto-dfd-level-1.pdf) | [SVG](docs/diagrams/quarto-dfd-level-1.svg) | [MMD](docs/diagrams/mermaid/quarto-dfd-level-1.mmd)
- Context Diagram: [PDF](docs/diagrams/quarto-context-diagram.pdf) | [SVG](docs/diagrams/quarto-context-diagram.svg) | [MMD](docs/diagrams/mermaid/quarto-context-diagram.mmd)

---

## 🚀 Installation & Setup

### Prerequisites
- A modern web browser (Chrome, Firefox, Safari, or Edge recommended)
- A local development server (for development)
- Git (optional, for cloning the repository)

### Quick Start Guide

#### Step 1: Clone or Download the Repository
```bash
# Using Git
git clone https://github.com/yourusername/Quarto.git
cd Quarto

# Or download the ZIP file and extract it
```

#### Step 2: Start a Local Server

Choose one of the following methods based on your system:

**Using Python 3:**
```bash
python -m http.server 8000
```

**Using Python 2:**
```bash
python -m SimpleHTTPServer 8000
```

**Using Node.js (http-server):**
```bash
# Install globally (if not already installed)
npm install -g http-server

# Start the server
http-server
```

**Using Live Server (VS Code Extension):**
1. Install the "Live Server" extension
2. Right-click on `index.html`
3. Select "Open with Live Server"

#### Step 3: Access the Application
Open your web browser and navigate to:
```
http://localhost:8000
```

#### Step 4: Login
- For admin: Use admin credentials (if configured)
- For tenant: Use tenant credentials (if configured)

---

## 📖 Usage Guide

### For Administrators

#### Accessing the Admin Dashboard
1. Navigate to the application home page
2. Click on "Admin Login"
3. Enter your admin credentials
4. You'll be redirected to the admin dashboard

#### Dashboard Navigation
The admin sidebar provides quick access to all features:
- **Dashboard** - View analytics and quick stats
- **Tenants** - Manage tenant information
- **Rooms** - Monitor room occupancy
- **Payments** - Track payment collection
- **Promissory Notes** - Manage payment arrangements
- **Notifications** - Send and receive messages
- **Reports** - Generate system reports
- **Settings** - Configure system preferences
- **Help** - Access documentation

#### Key Tasks

**Adding a New Tenant:**
1. Click "Tenants" in the sidebar
2. Click "Add New Tenant" button
3. Fill in tenant information
4. Assign a room
5. Click "Save"

**Recording a Payment:**
1. Navigate to "Payments"
2. Click "Record Payment"
3. Select tenant and room
4. Enter payment amount and date
5. Submit

**Generating a Report:**
1. Go to "Reports"
2. Select report type (Income, Occupancy, Tenant Activity)
3. Choose date range
4. Click "Generate"
5. Download or print the report

### For Tenants

#### Accessing Tenant Dashboard
1. Go to the application home page
2. Click on "Tenant Login"
3. Enter your tenant credentials
4. Access your personal dashboard

#### Dashboard Features

**Checking Payment Status:**
1. Click "My Payments" in the sidebar
2. View your payment history
3. See upcoming due dates
4. Download payment receipts

**Submitting a Support Ticket:**
1. Click "Support Tickets"
2. Click "Create New Ticket"
3. Select issue type
4. Describe the issue
5. Submit

**Requesting a Promissory Note:**
1. Go to "Promissory Request"
2. Click "Submit Request"
3. Enter requested payment date
4. Provide reason
5. Submit for admin approval

---

## 📊 Admin Dashboard

The admin dashboard is the central hub for property management, featuring:

### Dashboard Sections

#### Statistics Cards
Four key metric cards display at the top:
- **Monthly Revenue** - Total income for the current month
- **Rooms Occupied** - Number of occupied vs. total rooms
- **Pending Payments** - Count of overdue or pending payments
- **Maintenance Issues** - Open maintenance requests

#### Interactive Charts
Three detailed charts for data analysis:

1. **Revenue Trend Chart**
   - View revenue over time
   - Toggle between Week, Month, Year views
   - Analyze income patterns

2. **Occupancy Rate Chart**
   - Monitor room occupancy percentage
   - Track vacancy trends
   - Plan room assignments

3. **Payment Collection Chart**
   - View payment collection trends
   - Identify payment patterns
   - Monitor collection performance

#### Dashboard Features
- **Export Report** - Download dashboard data
- **Search Bar** - Quick search tasks and tenants
- **Notifications Badge** - See new messages (3 shown)
- **Alerts** - Important system notifications
- **Recent Activity** - Timeline of recent actions
- **Due Soon** - Upcoming payment dates

---

## 👤 Tenant Dashboard

The tenant dashboard provides a personal view of account status and important information:

### Dashboard Sections

#### Account Overview
- Current room assignment
- Account status (Active, Suspended, etc.)
- Current balance information
- Account activity feed

#### Quick Access Buttons
- My Payments
- Support Tickets
- Promissory Request
- Tenant Profile

---

## 🔐 Authentication

### Login System

#### Sign In Page
- Email/Username field
- Password field
- "Remember Me" checkbox
- "Forgot Password" link (backend-ready)
- Role selection (Admin/Tenant)
- "Sign Up" link

#### Sign Up Page
- Full name field
- Email field
- Password field
- Confirm password field
- Phone number (optional)
- Role selection
- Terms acceptance checkbox
- "Sign In" link

### Security Features
- Session management (frontend-ready for backend integration)
- Role-based access control
- Secure password handling (backend-ready)
- Automatic session timeout (configurable)
- Login attempt limiting (backend-ready)

---

## 🚀 Future Enhancements

### Planned Features
- [ ] Backend API integration (Node.js/Express or similar)
- [ ] Database implementation (MongoDB/MySQL)
- [ ] Email notifications and alerts
- [ ] SMS notifications for urgent messages
- [ ] Mobile application (React Native)
- [ ] Dark mode toggle
- [ ] Multi-language support (i18n)
- [ ] Advanced analytics and reporting
- [ ] Payment gateway integration (PayMongo, Stripe)
- [ ] Document management system
- [ ] Automated billing and reminders
- [ ] Maintenance scheduling
- [ ] Tenant screening system
- [ ] Lease management
- [ ] Inventory tracking
- [ ] Multi-property support

---

## ⚠️ Known Issues & Limitations

### Current Limitations
- Backend integration required for data persistence
- Chart data currently uses placeholder values (all zeros)
- Authentication is frontend-only (no real user verification)
- No real-time updates (requires WebSocket implementation)
- No image upload functionality yet
- Limited to single property management

### Workarounds
- For testing: Update `chart-data.js` with sample values
- For authentication: Use localStorage for session simulation
- For data: Use browser console to simulate API responses

---

## 🤝 Contributing

We welcome contributions from the community! Here's how you can help:

### Getting Started

1. **Fork the Repository**
   ```bash
   # Go to GitHub and click the Fork button
   ```

2. **Clone Your Fork**
   ```bash
   git clone https://github.com/yourusername/Quarto.git
   cd Quarto
   ```

3. **Create a Feature Branch**
   ```bash
   git checkout -b feature/AmazingFeature
   ```

4. **Make Your Changes**
   - Write clean, commented code
   - Follow existing code style
   - Test your changes thoroughly

5. **Commit Your Changes**
   ```bash
   git commit -m 'Add AmazingFeature: Brief description'
   ```

6. **Push to Your Branch**
   ```bash
   git push origin feature/AmazingFeature
   ```

7. **Open a Pull Request**
   - Go to the original repository
   - Click "New Pull Request"
   - Describe your changes
   - Submit

### Contribution Guidelines

#### Code Style
- Use meaningful variable names
- Add comments for complex logic
- Follow existing naming conventions
- Keep functions small and focused

#### Commit Messages
- Use clear, descriptive messages
- Start with a verb (Add, Fix, Update, etc.)
- Reference issue numbers when applicable

#### Testing Checklist
- [ ] Code works in Chrome
- [ ] Code works in Firefox
- [ ] Code works in Safari
- [ ] Code works in Edge
- [ ] Mobile responsive
- [ ] No console errors
- [ ] No broken links

---

## 📄 License

This project is licensed under the **MIT License** - see the LICENSE file for details.

### You are free to:
- ✅ Use the software for any purpose
- ✅ Copy, modify, and distribute
- ✅ Use in commercial projects

### Conditions:
- ⚠️ Include license and copyright notice
- ⚠️ Provide a list of changes made

---

## 📞 Support & Contact

### Getting Help

1. **Check Documentation**
   - Read this README
   - Check the Help section in the app

2. **Search Issues**
   - Look for existing GitHub issues

3. **Create an Issue**
   - GitHub Issues: Report bugs or request features
   - Include browser info and steps to reproduce

4. **Contact the Team**
   - Email: [team-email]
   - Discord: [Discord invite]

---

## 📚 Additional Resources

### Documentation
- [HTML5 Documentation](https://developer.mozilla.org/en-US/docs/Web/HTML)
- [CSS3 Guide](https://developer.mozilla.org/en-US/docs/Web/CSS)
- [JavaScript Reference](https://developer.mozilla.org/en-US/docs/Web/JavaScript)
- [Chart.js Documentation](https://www.chartjs.org/docs/latest/)

---

## 🎉 Acknowledgments

### Special Thanks To:
- The Tubercode development team for building this system
- Chart.js library for visualization capabilities
- All contributors and testers
- The open-source community

---

## 📊 Project Statistics

- **Total Pages**: 20+ HTML files
- **Stylesheets**: 25+ CSS files
- **JavaScript Modules**: 10+ JS files
- **Team Size**: 4 developers
- **Frontend Status**: Complete ✅
- **Backend Status**: Ready for integration 🚀

---

**Made with ❤️ by Tubercode**

Last Updated: January 22, 2026
Version: 1.0.0

