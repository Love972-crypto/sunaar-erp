# Sunaar — The Jeweller   ·   ERP

> A role-aware enterprise ERP for jewellery houses.
> Auth + Reports stack: **React (Vite)** web · **PostgreSQL** · **Express** API ·
> **Capacitor** for Android APK · **Gmail SMTP** for OTPs.

The UI follows a **modern iOS-glass aesthetic** with **Oswald** as the
sole typeface and gold as a restrained accent. The full design rulebook
lives at **[`/docs/design-system/`](docs/design-system/)** — read
[AGENTS.md](AGENTS.md) and [CLAUDE.md](CLAUDE.md) before making any
UI / UX / component / layout change.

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
the backend (`requireRole(...)`). Six staff roles total:

| Tier      | role             | display          |
|-----------|------------------|------------------|
| admins    | `super_admin`    | Super Admin      |
| admins    | `admin`          | Admin            |
| employees | `branch_manager` | Branch Manager   |
| employees | `manager`        | Manager          |
| employees | `inventory`      | Inventory        |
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

* **iOS-style frosted glass auth card** on a light, low-noise background
* **Pure-typography wordmark** — "Sunaar The Jeweller" set in Oswald, no logo / monogram / glyph
* **Email + password** with inline validation and show/hide toggle
* **"Forgot password" → OTP** 3-stage flow (Email → 6-digit OTP → New password)
* **Toast notifications** with restrained styling (no editorial flourishes)
* **Resend OTP** with 45-second cooldown
* **No motion on the brand** — animation is reserved for state changes (modals, drawers, feedback), never decoration

After login, users land at `/dashboard` which adapts to their role
(KPI grid + role-scoped report from `GET /api/reports/overview`).

---

## 5.  Mobile (Android APK) — Capacitor

On Windows, install JDK 17, Android SDK Platform 34, Build Tools 34.0.0 and
Android SDK Platform-Tools. Point `ANDROID_HOME` to that SDK directory. The
native Android project and Gradle wrapper are included in `web/android`.

```powershell
cd web
npm ci
npm run cap:build:apk
```

The command builds the mobile web assets in `web/.capacitor-dist`, syncs them
into the Android app and produces a debug-signed APK at
`web/android/app/build/outputs/apk/debug/app-debug.apk`. Use
`npm run cap:open:android` to open the synced project in Android Studio.
The debug build appears as **Sunaar ERP Pilot** (`com.anvatrix.sunaar.pilot`) so
the showroom can install it alongside the existing `com.anvatrix.sunaar` app.
Release builds require the company's own signing key.

### Pointing the APK at your backend

The bundled app loads from `https://localhost` on the phone. Its API is set
at build time by `VITE_API_BASE_URL` in `web/.env.production`. To build for
an alternative test backend, provide an absolute HTTPS API URL in PowerShell
for that build. The backend must allow the app origin `https://localhost`.

```powershell
$env:VITE_API_BASE_URL = 'https://your-test-server.example/api'
npm run cap:build:apk
Remove-Item Env:VITE_API_BASE_URL
```

---

## 6.  Design system reference

The full **AI Design Operating System** lives at
[`docs/design-system/`](docs/design-system/). Required reading before
any UI change:

- [AGENTS.md](AGENTS.md) — constitution for AI coding tools
- [CLAUDE.md](CLAUDE.md) — pointer for Claude Code
- [docs/design-system/README.md](docs/design-system/README.md) — folder index
- [docs/design-system/AI_EXECUTION_RULES.md](docs/design-system/AI_EXECUTION_RULES.md) — 5-step workflow + Task Completion Report
- [docs/design-system/ANTI_PATTERNS.md](docs/design-system/ANTI_PATTERNS.md) — what never to do
- [docs/design-system/DESIGN_SYSTEM.md](docs/design-system/DESIGN_SYSTEM.md) — tokens
- [docs/design-system/COMPONENT_RULES.md](docs/design-system/COMPONENT_RULES.md) — shared component contracts
- [docs/design-system/RESPONSIVE_RULES.md](docs/design-system/RESPONSIVE_RULES.md) — breakpoints & mobile UX
- [docs/design-system/UX_RULES.md](docs/design-system/UX_RULES.md) — UX laws
- [docs/design-system/STATE_PATTERNS.md](docs/design-system/STATE_PATTERNS.md) — loading / empty / error
- [docs/design-system/LAYOUT_ENGINE.md](docs/design-system/LAYOUT_ENGINE.md) — grid, pagination, overflow
- [docs/design-system/MOTION_SYSTEM.md](docs/design-system/MOTION_SYSTEM.md) — animation
- [docs/design-system/ACCESSIBILITY.md](docs/design-system/ACCESSIBILITY.md) — a11y
- [docs/design-system/COPY_GUIDELINES.md](docs/design-system/COPY_GUIDELINES.md) — text & tone
- [docs/design-system/VISION.md](docs/design-system/VISION.md) — product philosophy

### Source of truth

Tokens live in code, not docs:

- [`web/src/styles/theme.css`](web/src/styles/theme.css) — colors, glass, fonts, radii, shadows, eases
- [`web/src/styles/responsive-system.css`](web/src/styles/responsive-system.css) — spacing, type scale, control sizes, breakpoints, z-index

Shared UI primitives:

- [`web/src/components/shared/`](web/src/components/shared) — `AppButton`, `AppInput`, `AppDropdown`, `AppDatePicker`, `AppFilterBar`, `AppPagination`, `AppDataTable`, `MobileDataCard`, `ResponsiveGrid`, `PageContainer`
- [`web/src/components/ui/`](web/src/components/ui) — `AsyncContentRegion`, `AsyncTableRegion`, `TableSkeleton`, `FormDrawer`, `ConfirmDialog`, `BulkUploadDialog`, `SearchableSelect`, `OtpInput`, `PasswordInput`, `DateDisplayField`, `Icons`

### Rules in one breath

- **Oswald only.** No Italiana / Cormorant / Manrope / Inter / system.
- **iOS glass aesthetic** — restrained, light, frosted. No heritage / editorial / gem motifs.
- **Tokens only** — `var(--*)`, never raw px / hex / font-size / shadow / radius.
- **Shared components only** — extend with props, never fork into page-level variants.
- **Test breakpoints** — 360, 390, 430, 768, 1024, 1280, 1440 for every UI change.
- **All four states** — loading, empty, error, loaded — defined per data-fetching component.

---

## 7.  Roadmap (next, when you’re ready)

- Users CRUD (Super Admin only) + role assignment
- Branches CRUD + branch-scoped reports
- Inventory · Stock · Karigar · Customers · Invoicing modules
- Refresh tokens + device-bound sessions
- Two-factor auth (Email OTP at sign-in, optional)
- iOS build via Capacitor (`npx cap add ios`)

> # ⛔ STOP — the deploy lines below are OUT OF DATE (22-Sep-2026)
>
> **Every `git pull` line in this section will break the application if it is run
> today.** They pull `main`, and `origin/main` is still at `e3b864e`
> (7-Sep-2026). It holds **19 of the 38 files** `backend/db/migrate.js` runs, its
> `backend/db/migrations/` folder holds **6 of 25**, and it carries a **16-file**
> `migrate.js` of its own — so a pull also overwrites the runner, and you would
> never even get the 38-file list to count against.
>
> `migrate.js` **skips a missing file in complete silence and still exits 0**
> (`backend/db/migrate.js:111`). So the run prints a clean success over a
> half-built database. With `session_version` missing, **nobody can log in at
> all** — `backend/src/middleware/auth.middleware.js:53` reads it on every
> single request.
>
> Two of the lines below are worse still: they begin
> `git checkout -- … package.json package-lock.json`, which **discards whatever is
> on the server** before pulling.
>
> ### What to do instead
>
> The current code is on the branch **`backup/2026-09-21-erp-rebuild`**
> (commit `88a8cc3`, private repository). Follow
> **`docs/implementation/HANDOVER_2026-09.md` § 6.5** — nineteen steps, in order,
> starting with the routed checkout in Step 1. It is the only deploy procedure
> for this application that has been checked against the tree as it stands.
>
> Whichever way the code reaches the server, do Step 2 before anything else:
> open `backend/db/migrate.js` and count the entries. **It must be 38.** If it is
> **16**, you are on `main` — stop, and go back to Step 1.
>
> The lines below are kept only as a record of how this server used to be
> updated. **Do not copy one.**

- Deploy (clean — discards local edits in BOTH backend and web, then installs any new deps before building):

  cd /opt/sunaar-erp && git checkout -- web/package-lock.json backend/package.json backend/package-lock.json && git pull && cd backend && npm install && cd .. && cd web && npm install && npm install motion && npm run build && cd .. && pm2 restart sunaar-erp-api --update-env

  Older form (web only — use if backend package.json hasn't been touched on this server):

  cd /opt/sunaar-erp && git checkout -- web/package-lock.json && git pull && cd web && npm install && npm run build && cd .. && pm2 restart sunaar-erp-api --update-env

  FOR ENV: cd /opt/sunaar-erp/backend
nano .env


Mobile APK: scp "d:\Apps\Sunaar The Jeweller ERP\web\android\app\build\outputs\apk\debug\app-debug.apk" root@***REDACTED***:/var/www/sunaar-erp-web/current/sunaar.apk





Most Imp: cd /opt/sunaar-erp && git pull && cd web && npm run build && cd .. && pm2 restart sunaar-erp-api --update-env



cd /opt/sunaar-erp && git pull && cd web && npm run build && cd .. && pm2 restart sunaar-erp-api --update-env





cd /opt/sunaar-erp && git pull && cd web && npm ci --include=dev && npm run build && npm run migrate && cd ../backend && npm ci --omit=dev && npm run migrate && cd .. && pm2 restart sunaar-erp-api --update-env


cd /opt/sunaar-erp \
&& git pull --ff-only \
&& cd backend \
&& npm ci --omit=dev \
&& npm run migrate \
&& cd ../web \
&& npm ci --include=dev \
&& npm run build \
&& cd .. \
&& pm2 restart sunaar-erp-api --update-env \
&& pm2 status \
&& pm2 logs sunaar-erp-api --lines 50 --nostream


