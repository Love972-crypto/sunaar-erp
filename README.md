# Sunaar ERP

**The operating system of a jewellery showroom chain.** One web app (and Android app) where owners,
branch managers, sales staff (RSOs) and outside vendors see live stock, sales, targets, customers,
vendor orders and training — each person seeing only what their role allows.

![Node.js](https://img.shields.io/badge/Node.js-Express-339933?logo=node.js&logoColor=white)
![React](https://img.shields.io/badge/React_18-Vite_5-61DAFB?logo=react&logoColor=black)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-main_DB-4169E1?logo=postgresql&logoColor=white)
![SQL Server](https://img.shields.io/badge/SQL_Server-report_DB-CC2927?logo=microsoftsqlserver&logoColor=white)
![Capacitor](https://img.shields.io/badge/Capacitor_6-Android-119EFF?logo=capacitor&logoColor=white)

> **Note on secrets.** This is the full source code, including the full git history. Passwords,
> keys, staff personal email addresses and server addresses were replaced with `***REDACTED***`
> before publishing. You must supply your own values in `.env` files (see [Setup](#5-run-it-locally)).

---

## Contents

1. [What problem it solves](#1-what-problem-it-solves)
2. [Who uses it](#2-who-uses-it)
3. [What it can do (modules)](#3-what-it-can-do-modules)
4. [How it works](#4-how-it-works)
5. [Run it locally](#5-run-it-locally)
6. [Configuration (.env)](#6-configuration-env)
7. [Tests](#7-tests)
8. [Deploying to a server](#8-deploying-to-a-server)
9. [Folder map](#9-folder-map)
10. [Branches in this repository](#10-branches-in-this-repository)
11. [Good to know](#11-good-to-know)

---

## 1. What problem it solves

A jewellery chain already has a billing / stock system at every counter (here: an in-house
**SQL Server database called JewelDB**). That system is good at billing, but bad at answering
everyday management questions:

- *Which showroom is short of 5–10 g gold rings right now?*
- *How is each salesperson doing against this month's target, and what incentive have they earned?*
- *Which customers have a birthday this week, and did anyone actually call them?*
- *Which vendor orders are late?*

Sunaar ERP **pulls the numbers out of JewelDB on a schedule, stores them in its own PostgreSQL
database, adds everything JewelDB does not have** (targets, CRM calling, vendors, training,
floor management…) and shows it all in one role-aware app.

## 2. Who uses it

There are three kinds of account. Every API call is checked against the account's role, and
non-admin users only ever receive data for their own branch.

| Account type | Roles | Signs in with |
|---|---|---|
| **Admin** | `super_admin`, `admin` | email + password |
| **Employee** | `branch_manager`, `manager`, `floor_manager`, `inventory`, `user` (RSO / sales staff), `other_staff` | email **or** employee code + password |
| **Vendor** | vendor account (outside supplier) | vendor portal login |

Forgotten passwords are reset with a one-time code (OTP) sent by email.

## 3. What it can do (modules)

| Module | What it does |
|---|---|
| **Dashboard** | Home page that changes with the user's role. |
| **Stock** | Live stock by category; daily stock snapshots; a *Daily Stock Movement Ledger*; **stock norms** (target number of pieces per product × weight slab × branch), category norms and norm coverage — so you can see what each showroom is short of. |
| **Sales** | Sales dashboard with drill-down by branch, RSO and category; sales audit; report-sync health; vendor turn; **"What Is Sold"** — a next-day replenishment list with piece photos. |
| **Targets & incentives** | Showroom and RSO targets, kitty (savings) scheme targets, RSO and staff incentive plans with gates and scoring, manual scores and payout workbooks. |
| **Kitty & collections** | Savings-scheme (kitty) and collection figures, synced from the report database. |
| **Payments** | Analytics by payment method (super admin only). |
| **CRM** | Conversion / non-conversion / returns; monthly scheme-calling register; customer follow-ups (tasks and calls); data fill-rate; Customer MIS, customer directory and **Customer 360**; **Celebrations** (birthday / anniversary wishes with photo proof); walk-in register import (xlsx / xls / csv). |
| **Customer references & Google reviews** | Registers for references and reviews (reviews can arrive from an n8n automation or an Excel import). |
| **Floor management** | The showroom-gate **"walking wheel"**: hands each walk-in customer to the next salesperson in turn, and records the result. Visits that end without a purchase can be sent as leads to Sunaar CRM through a signed webhook. |
| **Advance orders & fulfilment** | Customer orders with up to 5 photos, a fulfilment state machine and reminders. |
| **Vendors** | Staff side: vendor approval, capacity review, product review, vendor orders, exceptions, PDF / Excel exports. **Vendor portal**: suppliers manage their own products, orders and advance orders. |
| **Organisation** | Branches, users, admins, staff, categories, activity history, and the WhatsApp Business (Meta Cloud API) integration. |
| **Reports** | Reports that run SQL Server stored procedures directly (super admin only). |
| **Training & resources** | Training library, management and reports, with a built-in PDF / video viewer. Media is streamed from public Google Drive links (no Drive API key needed); viewing time is tracked by heartbeats. |
| **Realtime notifications** | Pages update live (new vendor orders, approvals…) using Server-Sent Events. |

## 4. How it works

### The big picture

```mermaid
flowchart LR
    subgraph Showrooms
      POS[(JewelDB<br/>SQL Server<br/>billing & stock)]
    end
    subgraph "Sunaar ERP server"
      CRON[Scheduled sync jobs<br/>node-cron]
      API[Express API<br/>backend/]
      PG[(PostgreSQL<br/>main ERP database)]
    end
    WEB[React web app<br/>web/]
    APK[Android app<br/>Capacitor]
    VEND[Vendor portal]
    MAIL[Gmail SMTP<br/>OTP & alerts]
    WA[WhatsApp Business]
    CRM[Sunaar CRM]

    POS -- stored procedures --> CRON --> PG
    POS -- live reports --> API
    API <--> PG
    WEB & APK & VEND -- HTTPS + JWT --> API
    API -- Server-Sent Events --> WEB
    API --> MAIL
    API <--> WA
    API -- no-purchase leads webhook --> CRM
```

### Step by step

1. **Data comes in from JewelDB.** Background jobs in `backend/src/cron/` call JewelDB stored
   procedures (for example `SP_StockReportsAllBranchsInHo` for stock and `SP_RSO_Daily_Performance`
   for sales) on a schedule and write the results into PostgreSQL. Each area (stock, sales,
   payments, CRM, ledger, collections, kitty, scheme calling) has a **daily job** and a
   **"healing" job** that re-fetches days that failed or changed. A PostgreSQL advisory lock makes
   sure only one server process runs the jobs. JewelDB is only read, never written.
2. **The ERP adds its own data.** Targets, CRM calls, vendors, orders, training, floor-wheel turns
   and so on live only in PostgreSQL. Tables are grouped into schemas (`identity`, `core`, `hr`,
   `audit`, `inventory`, `sales`, `payments`, `crm`, `vendors`, …).
3. **The API serves it.** `backend/server.js` starts an Express app. Each request goes
   *route → controller → service*; pure business rules live in `*.rules.js` files so they can be
   unit-tested. `auth.middleware.js` checks the JWT on every request and reloads the account, and
   `requireRole(...)` decides who may call each route.
4. **The web app shows it.** `web/` is a React + Vite single-page app. It calls the API with axios
   and caches results with TanStack React Query. Live updates arrive through `EventSource`
   (Server-Sent Events at `/api/events`).
5. **Android.** The same web app is wrapped as an Android app with Capacitor (`web/android`).

### Tech stack

| Layer | Technology |
|---|---|
| API | Node.js, Express (ES modules), helmet, compression, CORS, express-rate-limit, morgan |
| Auth | JWT (`jsonwebtoken`) + `bcryptjs`, email OTP for password reset |
| Main database | PostgreSQL (`pg`) |
| Report database | Microsoft SQL Server (`mssql`), read-only stored procedures |
| Jobs | `node-cron` with a PostgreSQL advisory lock |
| Files | `multer` uploads, `sharp` (WebP images), `pdfkit` (PDFs), `xlsx` (Excel), `archiver` (zip) |
| Email | `nodemailer` over Gmail SMTP |
| Realtime | Server-Sent Events |
| Web | React 18, Vite 5, React Router 6, TanStack React Query, axios, react-hot-toast, pdf.js |
| Design | Plain CSS with design tokens (`web/src/anvatrix/design/tokens.css`), rules in `DESIGN.md` and `docs/design-system/` |
| Mobile | Capacitor 6 (Android, minSdk 22, targetSdk 34) |

## 5. Run it locally

### What you need

- **Node.js 20 or newer** and npm
- **PostgreSQL** (any recent version)
- *Optional:* access to a **SQL Server JewelDB** with the same stored procedures. Without it the app
  still starts, but stock / sales / report numbers stay empty — turn the sync jobs off with
  `DISABLE_CRONS=1`.
- *Optional:* a Gmail account with an **App Password** for OTP emails.

### Steps

```bash
# 1. Get the code
git clone https://github.com/Love972-crypto/sunaar-erp.git
cd sunaar-erp

# 2. Backend
cd backend
npm install
cp .env.example .env          # then open .env and fill in your own values (see section 6)
npm run migrate               # creates all schemas and tables in PostgreSQL
npm run seed                  # optional: demo admin / employee accounts
npm run dev                   # API on http://localhost:5000  (health check: /api/health)

# 3. Web app (new terminal)
cd web
npm install
npm run dev                   # http://localhost:5173  (proxies /api to localhost:5000)
```

> **Seed passwords.** The demo passwords in `backend/db/seed.js` were replaced with
> `***REDACTED***`. Put your own passwords there before running `npm run seed`.

### Android app

```bash
cd web
npm run build
npm run cap:sync
npm run cap:open:android      # opens Android Studio; or  npm run cap:build:apk  (Windows)
```

## 6. Configuration (.env)

`backend/.env.example` lists every setting. The important ones:

| Group | Variables | Meaning |
|---|---|---|
| Server | `PORT`, `NODE_ENV`, `CORS_ORIGIN` | API port (default 5000), environment, allowed web origins in production |
| PostgreSQL | `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_SSL`, `PG_POOL_MAX` | Main database connection |
| Login | `JWT_SECRET` (**required, 32+ random characters**), `JWT_EXPIRES_IN` | Signs login tokens. The server refuses to start with a weak secret. |
| Email | `MAIL_HOST`, `MAIL_PORT`, `MAIL_USER`, `MAIL_PASSWORD`, `MAIL_FROM_NAME`, `MAIL_FROM_EMAIL`, `ALERT_EMAIL` | OTP mails and sync-failure alerts |
| Vendor email *(optional)* | `VENDOR_MAIL_*`, `APP_URL` | Separate sender for vendor order mails |
| OTP | `OTP_LENGTH`, `OTP_EXPIRES_MINUTES`, `OTP_MAX_ATTEMPTS` | Password-reset codes |
| JewelDB | `SQL_SERVER`, `SQL_PORT`, `SQL_DATABASE`, `SQL_USER`, `SQL_PASSWORD`, `SQL_ENCRYPT`, `SQL_TRUST_CERT`, `SQL_REQUEST_TIMEOUT_MS`, `REPORT_STOCK_CACHE_MS` | Report database connection |
| WhatsApp *(optional)* | `WHATSAPP_CREDENTIALS_KEY`, `WHATSAPP_PUBLIC_BASE_URL` | Encryption key for stored Meta credentials (must differ from `JWT_SECRET`) |
| CRM leads *(optional)* | `ERP_CRM_NP_WEBHOOK_URL`, `ERP_CRM_NP_WEBHOOK_SECRET`, `ERP_CRM_NP_WEBHOOK_ORIGIN` | Where no-purchase walk-ins are sent, signed with HMAC |
| Training *(optional)* | `TRAINING_MEDIA_TOKEN_SECRET` | Key for short-lived video tickets |
| Uploads | `UPLOAD_ROOT`, `UPLOAD_FALLBACK_URL` | Where old uploaded files live |
| Jobs | `DISABLE_CRONS=1`, and per-job `DISABLE_*`, `*_CRON_*`, `*_HEAL_*` | Turn sync jobs off or change their timing |

Web app (`web/.env`): `VITE_API_BASE_URL` (API address), `VITE_APP_NAME`, and optional
`VITE_PROXY_TARGET` for the dev proxy. **Point these at your own server** before building.

## 7. Tests

```bash
cd backend && npm test        # ~75 test files (node:test runner)
cd web && npm test            # unit tests
cd web && npm run test:browser   # Playwright checks (needs Playwright installed separately)
```

The backend test runner is deliberately strict: it only runs when `DB_HOST` points at your own
machine (loopback) and blocks network access, so tests can never touch a live database. Files named
`*.postgres.test.js` need a local PostgreSQL; without one they are skipped.

## 8. Deploying to a server

Production runs on a Linux VPS:

- **API**: `backend/` run by **PM2** (process name `sunaar-erp-api`).
- **Web**: `web/dist` (built with `vite build`) served by **nginx**, which also proxies `/api` and
  `/uploads` to the API.
- **Typical release**: `git pull --ff-only` → `npx vite build --outDir dist-new` → swap `dist` /
  `dist-old` → `pm2 restart sunaar-erp-api --update-env`. Roll back by restoring `dist-old`.
- **nginx settings that matter**: `proxy_read_timeout` ≥ 660 s (some JewelDB reports take up to
  10 minutes), `client_max_body_size 50m`, and `/uploads` must go to Node (never served straight
  from disk — vendor photos are served only through signed links).

Dated, step-by-step release notes are in `docs/deploy/`.

## 9. Folder map

```
sunaar-erp/
├── backend/                 Express API
│   ├── server.js            entry point (middleware, routes, health check, cron start)
│   ├── src/
│   │   ├── routes/          URL → controller
│   │   ├── controllers/     request / response handling
│   │   ├── services/        business logic (+ *.rules.js pure rules)
│   │   ├── middleware/      auth, roles, export policy, rate limits
│   │   ├── cron/            JewelDB sync, healing, reminders, clean-up jobs
│   │   ├── realtime/        Server-Sent Events bus
│   │   ├── config/          PostgreSQL, SQL Server and mailer connections
│   │   └── lib/, utils/
│   ├── db/                  schema SQL, 40+ migrations, migrate.js, seed.js
│   ├── scripts/             one-off backfill / check / verify scripts (read production .env – run with care)
│   ├── integrations/n8n/    report-sync alert validator
│   └── test/                backend test suite
├── web/                     React + Vite app
│   ├── src/pages/           one folder per module (stock, sales, crm, vendors, training, …)
│   ├── src/anvatrix/        design-system components and tokens
│   ├── src/api/             axios client + one file per domain
│   ├── src/context/, hooks/, realtime/, styles/, utils/
│   └── android/             Capacitor Android project
├── docs/                    specs, design system, deploy runbooks, audits, handover notes
├── tools/
│   ├── stock-site/          standalone live-stock website (also published as sunaar-stock-site)
│   ├── merch-norms/         offline merchandise-norms site
│   ├── training-video/      narrated training-video pipeline (Remotion + Playwright)
│   ├── celebrations-video/  same, for celebrations
│   └── perf-probe.mjs       times live API endpoints
├── stock-mapping/           gold / bangle category-code mapping data + Python resolvers
├── fine-register/           Google Apps Script code for staff fine registers in Google Sheets
├── DESIGN.md, AGENTS.md     UI rules and engineering rules (read before changing the UI)
└── *.md                     planning documents (Customer 360, Stock + Norms, ERP redesign, …)
```

## 10. Branches in this repository

| Branch | What it is |
|---|---|
| **`latest-working-copy`** (default) | The newest code, including work that was not yet committed when this repository was published. **Start here.** |
| `codex/…`, `feature/…`, `backup/…` and others | The original development branches, with their full history. |
| `stash-1`, `stash-2` | Two sets of saved-but-unfinished changes, kept as branches so nothing is lost. |

Tags from the original repository are kept as well. The original project README is in
[`docs/README-original.md`](docs/README-original.md).

## 11. Good to know

- **Removed before publishing:** all real `.env` files, passwords, API keys, staff personal email
  addresses, server IP addresses / host names, and three fine-register Excel sheets containing staff
  data. Anything that looked like `***REDACTED***` was a secret.
- **The app depends on JewelDB.** Stock, sales, payments, kitty and collections all come from its
  stored procedures. If you connect a different billing system, these are the places to change:
  `backend/src/config/mssql.js` and the sync services under `backend/src/cron/` and
  `backend/src/services/`.
- **Missing data shows as "no data", never as zero**, and every branch list comes from
  `core.v_active_branches` (see `AGENTS.md`).
- **There is no CI in this repository**; run the tests locally before a release.
- **Node version** is not pinned; Node 20 LTS or newer works.
