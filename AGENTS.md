# AGENTS.md — Sunaar The Jeweller ERP

> This file is the **constitution** for any AI coding tool (Claude Code,
> Codex, Cursor, Copilot, ChatGPT) working on this repo. Read it first.
> Read the linked design-system docs **before** any UI change.

---

## 0. What this project is

**Sunaar — The Jeweller** is an **enterprise ERP** for jewellery houses
(stock, sales, payments, organisation, reports). It is **not** a marketing
site, not a consumer app, not a portfolio.

**Implications:**
- Optimize for **task completion speed**, **information density**, and
  **workflow efficiency** — not for hero sections or scroll-stoppers.
- Users are showroom owners, branch managers, RSOs. They repeat the same
  flows daily. Save them clicks, not pixels.
- Beautiful but slow > ugly and fast is **wrong here**. We aim for **fast
  AND quietly beautiful** (restrained Anvatrix surface).

---

## 1. The non-negotiable workflow

For any task larger than a one-line tweak, follow the **5-step workflow**:

1. **Audit** — list affected files, current state, problems. No code yet.
2. **Plan** — files to create / modify / delete, approach, risks.
3. **Confirm** — wait for explicit user "go ahead" unless they have
   pre-authorised the scope or said "no clarifying questions."
4. **Implement** — only the agreed scope. Phased. Small verification
   after each file.
5. **Report** — Task Completion Report (see
   [TASK_COMPLETION_RULES](docs/design-system/AI_EXECUTION_RULES.md#task-completion-report)).

Skipping to step 4 is the most common AI failure on this repo. Don't.

---

## 2. Required reading before any UI change

| File | Read when |
|---|---|
| [docs/design-system/VISION.md](docs/design-system/VISION.md) | Once per session |
| [docs/design-system/AI_EXECUTION_RULES.md](docs/design-system/AI_EXECUTION_RULES.md) | Every task |
| [docs/design-system/ANTI_PATTERNS.md](docs/design-system/ANTI_PATTERNS.md) | Every task |
| [docs/design-system/DESIGN_SYSTEM.md](docs/design-system/DESIGN_SYSTEM.md) | Any visual change |
| [docs/design-system/RESPONSIVE_RULES.md](docs/design-system/RESPONSIVE_RULES.md) | Any layout change |
| [docs/design-system/COMPONENT_RULES.md](docs/design-system/COMPONENT_RULES.md) | Any component change |
| [docs/design-system/LAYOUT_ENGINE.md](docs/design-system/LAYOUT_ENGINE.md) | Any page-level layout |
| [docs/design-system/STATE_PATTERNS.md](docs/design-system/STATE_PATTERNS.md) | Any data-fetching UI |
| [docs/design-system/UX_RULES.md](docs/design-system/UX_RULES.md) | Any flow / interaction change |
| [docs/design-system/MOTION_SYSTEM.md](docs/design-system/MOTION_SYSTEM.md) | Any animation |
| [docs/design-system/ACCESSIBILITY.md](docs/design-system/ACCESSIBILITY.md) | Any interactive control |
| [docs/design-system/COPY_GUIDELINES.md](docs/design-system/COPY_GUIDELINES.md) | Any user-facing text |

If a rule in this AGENTS.md conflicts with a rule in a linked file, the
**linked file wins** (it's more specific). If two linked files conflict,
flag it to the user — don't pick silently.

---

## 3. Hard rules (one-line each, expanded in linked files)

### Design
1. **Roboto Condensed is the only font.** Self-hosted from the Anvatrix layer. No Oswald, Italiana, Cormorant, Manrope, Inter, or system UI stacks on product screens.
2. **Tokens only.** Never invent spacing, font-size, radius, color, or shadow. Use the CSS vars in [`web/src/anvatrix/design/tokens.css`](web/src/anvatrix/design/tokens.css) (and the Anvatrix layer). Light / dark / AI themes live on `data-theme`.
3. **Anvatrix surface.** Page ground with the three glows; cards are `surface`, 12px radius, `shadow-sm`. No Pearl/Platinum glass restyle, no ornate / editorial / heritage motifs, no gems, no diamond icons, no big animated wordmarks, no grain, no decorative corners.
4. **No invented logo.** Shell and client brand render as **"Sunaar The Jeweller"** typography only — no monogram, S-tile, or glyph. Sign-in may use the supplied Anvatrix app icon from [`web/src/anvatrix/brand/`](web/src/anvatrix/brand/); do not put that icon in the product side nav.
5. **Accent is the action colour.** Primary buttons and focus rings use the Anvatrix accent. It is not a sales head and not a page wash. Old gold is not a design source.

### Components
6. **Anvatrix UI only for new work.** Screens use `Surface`, `PageHeader`, `Tools`, `RecordList`, `Stat`, `FieldGrid`, `TextField` / `SelectField` / `SearchField` / `MultiSelect` / `DateField`, `Button`, `Pager`, `Banner`, `EmptyState`, `SkeletonRows`, `Drawer`, `Focus`, `BootSplash` / `Splash`. Do not restyle legacy `AppButton` / `AppDataTable` as the migration path. No native `<select>`, no chip filters.
7. **Extend, don't fork.** A new variant = a new prop on the existing Anvatrix component. **Never** create `OrderButton.jsx` or `SalesDropdown.jsx`.
8. **All states defined.** Every data-fetching component handles loading / empty / error. Missing values are words (`No data`, `Target not set`, `Not available for your role`) — never `0`, `₹0`, or a dash that looks like a figure.

### Layout & responsive
9. **Mobile is a redesign, not a compressed desktop.** Vertical flow, thumb zones, filters in a sheet (not stacked chips), sticky primary action where the design requires it.
10. **Desktop is dense, not whitespace-bloated.** Enterprise users want more visible data per viewport, not Stripe-marketing-page padding.
11. **Test order: 360 → 905 → 1240** (and light / dark / AI). Every UI change.
12. **Lists have stable height.** Loading / empty / error render **inside** the same container. No layout jumps. Skeleton rows during loading.

### Behavior
13. **Pagination uses the Anvatrix `Pager` at 50.** Operational lists show `Total pages: N | Records: N | 50 per page` on the left and first / previous / `Page N` / next / last on the right, attached below the data. Never numbered / ellipsis pagination or a page-size selector. Lookup / dropdown results and intentional top-N analytics are excluded.
14. **Large numbers are abbreviated.** `1.23M` in the cell, full value in tooltip. Use `Intl.NumberFormat` / `toLocaleString()` — never manual string math.
15. **Predict intent.** Smart defaults, remembered filters, auto-suggest. Every click that can be eliminated, must be. Collections of records are `RecordList` rows; target / norm / scoring editors stay `FieldGrid`.

### Architecture
16. **Read before write.** Never re-implement logic that exists. Search first.
17. **Smallest safe change.** One task = one concern. Don't touch unrelated files.
18. **Preserve business logic.** A UI refactor must not change API calls, state shape, or business rules.
19. **No silent dependencies.** Ask before installing any npm package.
20. **No full rewrites.** Phased migration only.

### Database (PostgreSQL)
21. **`public` schema is OFF-LIMITS for business tables.** Every table lives in a logical schema. Current homes:
    - `identity` → admins, password_resets, anything auth/account
    - `core`     → branches, categories, shared master data
    - `hr`       → employees, payroll, roles
    - `audit`    → login_audit, change logs
    - `inventory`→ stock_*, stock_norm_*
    - `sales`    → transactions, sync_log, branch_day_sync, rso_*
    - `payments` → collections, sync_log, branch_*
22. **Ask before creating ANY new table.** Stop and ask which schema it belongs to — never default to `public`, never invent a schema. If none of the existing schemas fit, propose a new schema name and wait for confirmation before creating it.
23. **Schema-qualify all DDL** (`CREATE TABLE schema.name`, `REFERENCES schema.name(col)`, `ALTER TABLE schema.name`, `CREATE INDEX … ON schema.name`). App-layer DML (`SELECT … FROM tbl`) can stay unqualified because the pool's `search_path` is set in [`backend/src/config/db.js`](backend/src/config/db.js) — but DDL must be explicit so it never lands in the wrong schema based on path order.
24. **Schema additions go in [`backend/db/00-schemas.sql`](backend/db/00-schemas.sql)** (the move/create script that runs first), with a matching entry in the `search_path` in [`backend/src/config/db.js`](backend/src/config/db.js).
25. **`information_schema` / `pg_*` lookups must hardcode the schema** (`table_schema = 'inventory'`, not `current_schema()`). `current_schema()` returns the first path entry, not the table's actual home.

### Branch roster (added 2026-08-19 after the N18 incident)

A branch is registered in `core.branches` first and starts trading weeks
later — N18 by 21 days, JMI by 51. In that gap, and often long after it, the
branch went missing from ~20 screens and was invisible to 6 of its own
healers. These seven rules exist so that never happens again, and they are
checked in review. Helper: [`branchRoster.service.js`](backend/src/services/branchRoster.service.js).

26. **ONE SOURCE.** Any list, count, grid, dropdown, filter or expected-set of branches MUST come from `core.v_active_branches` (`is_active = TRUE`) — never `DISTINCT _branch_id` over a fact table, never a config table (`store_targets`, `stock_norm_values`, `hr.employees`), never a literal in code. **New literal branch maps are rejected in review.**
27. **NEVER DROP.** A branch in the roster but absent from the data MUST render as a row with `coverage:false` — never omitted from the list, never omitted from the record or branch count.
28. **MISSING IS NOT ZERO.** Absent data renders as "no data" / "not set". `?? 0` or `|| 0` on a per-branch metric is a bug. A branch with `coverage:false` is excluded from AVG / % denominators, not counted as 0.
29. **RESPECT `active_since`.** Never queue, compare, chart or flag a branch for a date earlier than its `active_since`. `active_since IS NULL` means "registered, not yet trading" — a valid third state, not an error. **`created_at` is NOT an opening date** (it is a migration seed on every pre-2026-05 branch).
30. **COMPARE LIKE FOR LIKE.** Any period-over-period growth figure MUST be computed over branches present in BOTH periods, or be labelled as not.
31. **FAIL LOUD, NOT SILENT.** A pipeline that built fewer branches than the roster MUST persist the missing branch ids to its `sync_log` and queue them. `console.warn` is not a signal. "success" with a branch missing is a bug.
32. **NO MANUAL STEP.** Adding a row to `core.branches` — via the API or directly in SQL — must be sufficient. If a code edit, redeploy, script run or human data entry is needed before the branch appears correctly, the change is not done.

Diagnostics: `node backend/scripts/check-heal-detectors.mjs` (read-only) proves no detector is queuing pre-opening cells; `node backend/scripts/check-branch-data.mjs <CODE>` shows a branch's coverage across every pipeline; `node backend/scripts/check-stock-capacity.mjs --branch <CODE>` (read-only: one REPEATABLE READ READ ONLY transaction, always rolled back) audits a newly opened showroom's stock ordering readiness: master id and opening date, today's source proof state, stored rows, unlinked source rows, staff counts by role, open orders, outstanding commitments, legacy dispositions, norms and the heal queue. Omit `--branch` for every active branch. **Caution:** this script loads `backend/.env`, the PRODUCTION database (run it from `backend/` as `node scripts/check-stock-capacity.mjs`, since `.env` is read from the working directory). Only an operator runs it, deliberately. Agents and tests must never run it; `stockBranchCoverage.postgres` covers it locally.

### AI behavior
21. **Read existing code before proposing changes.** Use Grep / Glob / Read.
22. **Never claim "done" without a Task Completion Report.** See [AI_EXECUTION_RULES.md](docs/design-system/AI_EXECUTION_RULES.md#task-completion-report).
23. **If unsure, ask.** Better one clarifying question than 200 lines of wrong code.
24. **If user says "no clarifying questions," make the reasonable call** and continue. They will redirect.

---

## 4. Anti-patterns (stop if you catch yourself)

See [ANTI_PATTERNS.md](docs/design-system/ANTI_PATTERNS.md) for the full list. The top offenders:

- "Let me rewrite the whole app to fix this" → **STOP**, propose phased plan.
- "I'll create a Button just for this page" → **STOP**, extend Anvatrix `Button`.
- Hardcoded `#c8a15a` / `padding: 12px` / `font-size: 17px` → **STOP**, use Anvatrix tokens.
- Vertical filter stack on mobile → **STOP**, move to sheet / tools row.
- Numbered / ellipsis pagination, a page-size selector, or a pager
  detached from its data → **STOP**, use Anvatrix `Pager` at 50 per page.
- Claiming "task complete" with no verification steps → **STOP**, fill the report.
- Inventing a logo / monogram / icon mark → **STOP**, typography only.
- Adding Oswald / Italiana / Cormorant / Manrope → **STOP**, Roboto Condensed only.
- Restyling `AppDataTable` instead of `RecordList` for a record collection → **STOP**.
- `CREATE TABLE new_table (...)` (bare, no schema) → **STOP**, ask which schema. Never land in `public`.
- `CREATE TABLE public.anything` → **STOP**, `public` is reserved empty.

---

## 5. Stack reference (do not change without permission)

| Layer | Tech |
|---|---|
| Frontend | React 18 + Vite + plain CSS + Framer Motion |
| Routing | react-router-dom 6 |
| HTTP | axios |
| Toast | react-hot-toast |
| Backend | Node + Express + PostgreSQL + Nodemailer |
| Mobile | Capacitor (Android APK) |
| Fonts | Roboto Condensed (variable, Anvatrix layer) |

No Tailwind. No styled-components. No CSS-in-JS. Plain CSS + CSS vars.

---

## 6. Reference psychology (what to copy, what NOT to copy)

When in doubt about *how something should feel*, study these — copy
**interaction quality**, not visuals:

| Reference | What to learn |
|---|---|
| **Linear** | Speed, keyboard-first, ruthless hierarchy |
| **Stripe** | Trust, spacing rhythm, restraint |
| **Notion** | Flexibility without chaos |
| **Figma** | Collaborative density |
| **ClickUp** | Dense productivity UX |
| **Apple Wallet / Settings** | Calm depth, clarity of hierarchy — not glass as a product look |

Do **not** copy:
- Their brand colors
- Their illustration style
- Their marketing pages

We are an ERP. Their dashboards are the reference, not their landings.

---

## 7. Validation checklist (run before saying "done")

```
[ ] Used shared components only (no page-level forks)
[ ] All values from tokens (spacing / font / radius / color / shadow)
[ ] Tested at 360, 905, 1240 in light / dark / AI
[ ] Loading / empty / error states render inside same container
[ ] Touch targets ≥ 44px on mobile
[ ] Focus ring visible on all interactive controls
[ ] No horizontal scroll on mobile (except scoped table containers)
[ ] Long titles truncate or line-clamp — no overlap
[ ] Numbers abbreviate, full value in tooltip
[ ] Operational lists use Anvatrix `Pager` at 50 records per page
[ ] Roboto Condensed everywhere on product screens — no Oswald / other UI stacks
[ ] Record collections use `RecordList` (not `AppDataTable`); editors use `FieldGrid`
[ ] No new npm packages installed without asking
[ ] Business logic / API calls untouched
[ ] No new table created in `public` — every new table lives in identity/core/hr/audit/inventory/sales/payments (or a schema confirmed with user)
[ ] Any branch list / count / dropdown reads `core.v_active_branches`, not a fact table, config table or literal
[ ] A branch with no data renders "no data" / "not set" — never `0`, never omitted
[ ] Nothing is queued, charted or compared for a date before the branch's `active_since`
[ ] Task Completion Report filled with file paths + verify steps
```

If any box is unchecked, **don't claim done** — finish or flag.
