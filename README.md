# Sunaar — The Jeweller   ·   ERP

> **Heritage of Heirlooms** — a luxury, role-aware ERP for jewellery houses.
> Auth + Reports stack: **React (Vite)** web · **PostgreSQL** · **Express** API ·
> **Capacitor** for Android APK · **Gmail SMTP** for OTPs.

The login experience is designed in the **"Heritage Atelier"** aesthetic:
midnight onyx + antique gold, Italiana / Cormorant Garamond typography,
hairline gold corners, a frosted glass card and a subtle gem-pulse motif.

---

## 1.  Project layout

```
Sunaar The Jeweller ERP/
├── backend/      Node + Express + PostgreSQL + Nodemailer
│   ├── db/       schema.sql, migrate.js, seed.js
│   └── src/      config · controllers · middleware · routes · services · utils
└── web/          React + Vite + React Router + Framer + Axios
    ├── src/
    │   ├── api/         axios client + auth API
    │   ├── components/  AuthLayout, Brand, ProtectedRoute, ui/Field, ui/OtpInput
    │   ├── context/     AuthContext (token, role, me)
    │   ├── pages/       Login, ForgotPassword (3-stage OTP), Dashboard, Unauthorized
    │   └── styles/      theme.css (design tokens) + globals.css
    └── capacitor.config.json
```

---

## 2.  Roles & user storage (two tables)

The system splits users across **two tables**, by access tier:

| Table        | Roles inside                                | Identifying fields                              |
|--------------|---------------------------------------------|-------------------------------------------------|
| `admins`     | `super_admin`, `admin`                      | `email`                                         |
| `employees`  | `branch_manager`, `manager`, `user`         | `email`, `emp_code` (unique), `branch_id` (FK)  |

Login is **100% database-driven** — there are no hardcoded fallback
users anywhere in the application code.  `findAccountByIdentifier()`
(in [`backend/src/services/account.service.js`](backend/src/services/account.service.js))
is the single lookup: it queries `admins` first, then `employees`.

* Admins authenticate with their **email**.
* Employees authenticate with **email OR `emp_code`** (auto-detected by
  the presence of `@`).
* Forgot-password flow always requires an **email** (so an OTP can be
  delivered).

Roles are enforced on the frontend (`ProtectedRoute roles={…}`) and on
the backend (`requireRole(...)`). Five roles total:

| Tier      | role             | display          |
|-----------|------------------|------------------|
| admins    | `super_admin`    | Super Admin      |
| admins    | `admin`          | Admin            |
| employees | `branch_manager` | Branch Manager   |
| employees | `manager`        | Manager          |
| employees | `user`           | User             |

---

## 3.  Backend — Setup

```powershell
cd backend
npm install
# Create the schema + roles + branches
npm run migrate
# Seed demo users (one per role) — password: ***REDACTED***
npm run seed
# Start the API
npm run dev
```

Server runs on `http://localhost:5000`.

### Accounts (after seeding)

**Admins** (table: `admins`) — login by email

| Email                     | Name            | Role           | Password         |
|---------------------------|-----------------|----------------|------------------|
| admin@anvatrix.org        | Vipin Panchal   | Super Admin    | ***REDACTED***  |
| admin@sunaar.com          | Admin Demo      | Admin          | ***REDACTED***       |

**Employees** (table: `employees`) — login by email **or** emp&nbsp;code

| Emp Code | Email                | Name           | Role           | Branch | Password   |
|----------|----------------------|----------------|----------------|--------|------------|
| EMP001   | branch@sunaar.com    | Rohan Sharma   | Branch Manager | BR1    | ***REDACTED*** |
| EMP002   | manager@sunaar.com   | Anita Verma    | Manager        | BR1    | ***REDACTED*** |
| EMP003   | user@sunaar.com      | Kabir Singh    | User           | BR2    | ***REDACTED*** |

### API endpoints

```
POST  /api/auth/login              { identifier, password }       (email OR emp_code)
POST  /api/auth/forgot-password    { email }                      → OTP emailed
POST  /api/auth/verify-otp         { email, otp }                 → reset_token
POST  /api/auth/reset-password     { reset_token, new_password }
GET   /api/auth/me                 (Bearer token)
GET   /api/reports/overview        (Bearer token, role-gated)
GET   /api/health
```

### Environment (`backend/.env`)

Already filled in with the credentials you provided:

```
DB_HOST=***REDACTED***    DB_PORT=32777    DB_NAME=Sunaar The Jeweller ERP
MAIL_HOST=smtp.gmail.com   MAIL_USER=admin@anvatrix.org
JWT_SECRET=…               OTP_EXPIRES_MINUTES=10
```

> **Note**: the Gmail App Password is already configured. Rate-limits are in
> place on `/login` (10 / 15 min) and `/forgot-password` (5 / hour).

---

## 4.  Web Frontend — Setup

```powershell
cd web
npm install
npm run dev
```

Web app runs on `http://localhost:5173` and proxies `/api → :5000`
via `vite.config.js`.

### What you get on the login screen

* **Editorial split layout** — gold-accented editorial aside + frosted glass auth card
* **Branded wordmark** in `Italiana`, body in `Cormorant Garamond` + `Manrope`
* **Email + password** with inline validation and show/hide toggle
* **"Forgot password" → OTP** 3-stage flow (Email → 6-digit OTP → New password)
* **Toast notifications** (custom-styled, gold border on onyx)
* **Resend OTP** with 45-second cooldown
* **Animated gem motif**, gold shimmer on the wordmark, hairline corners

After login, users land at `/dashboard` which adapts to their role
(KPI grid + role-scoped report from `GET /api/reports/overview`).

---

## 5.  Mobile (Android APK) — Capacitor

```powershell
cd web
npm install
# 1) Build the web bundle
npm run build
# 2) Add the Android platform (once)
npx cap add android
# 3) Sync the dist/ into the Android project
npx cap sync
# 4a) Open in Android Studio
npx cap open android
# 4b) …or build a debug APK from CLI
npm run cap:build:apk
# → output: web/android/app/build/outputs/apk/debug/app-debug.apk
```

> **Prereqs**: Android Studio (Hedgehog or newer) + JDK 17 + Android SDK 34.
> For a release / signed APK, generate a keystore and follow
> https://capacitorjs.com/docs/android/deploying-to-google-play

### Pointing the APK at your backend

When packaged as an APK, the app cannot reach `localhost`. Set the API base
to your machine's LAN IP (or a deployed URL) **before** building:

```
# web/.env
VITE_API_BASE_URL=http://***REDACTED***:5000/api
```

Then `npm run cap:sync` again.

---

## 6.  Design system reference

Design tokens live in [`web/src/styles/theme.css`](web/src/styles/theme.css).
Key choices:

```
--ink-800   #0b0908       page onyx
--gold-500  #c9a961       antique gold (primary accent)
--cream-100 #f5e6d3       parchment text

font-display: Italiana          (brand wordmark)
font-serif:   Cormorant Garamond (headings, input text)
font-sans:    Manrope            (labels, body, UI)
```

Apply the theme to any new artifact with the `.atelier-stage` /
`.atelier-card` / `.btn-gold` / `.field` primitives in
[`web/src/styles/globals.css`](web/src/styles/globals.css).

---

## 7.  Roadmap (next, when you’re ready)

- Users CRUD (Super Admin only) + role assignment
- Branches CRUD + branch-scoped reports
- Inventory · Stock · Karigar · Customers · Invoicing modules
- Refresh tokens + device-bound sessions
- Two-factor auth (Email OTP at sign-in, optional)
- iOS build via Capacitor (`npx cap add ios`)

- Deploye: cd /opt/sunaar-erp && git pull && cd web && npm run build && cd .. && pm2 restart sunaar-erp-api --update-env

