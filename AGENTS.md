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
  AND quietly beautiful** (restrained iOS glass).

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
1. **Oswald is the only font.** No Italiana, Cormorant, Manrope, Inter, system. See [DESIGN_SYSTEM.md](docs/design-system/DESIGN_SYSTEM.md#typography).
2. **Tokens only.** Never invent spacing, font-size, radius, color, or shadow. Use the CSS vars in [`web/src/styles/theme.css`](web/src/styles/theme.css) and [`web/src/styles/responsive-system.css`](web/src/styles/responsive-system.css).
3. **iOS glass aesthetic.** Restrained, light, frosted. No ornate / editorial / heritage motifs. No gems, no diamond icons, no big animated wordmarks, no grain, no decorative corners.
4. **No invented logo.** Brand renders as **"Sunaar The Jeweller"** typography only. No monogram, no S-tile, no glyph.
5. **Gold is an accent, not the aesthetic.** Use sparingly for primary buttons, focus rings, hairlines.

### Components
6. **Shared UI only.** All pages use `AppButton`, `AppInput`, `AppDropdown`, `AppDatePicker`, `AppFilterBar`, `AppPagination`, `AppDataTable`, `MobileDataCard`, `ResponsiveGrid`, `PageContainer`. No inline `<button>`, raw `<select>`, one-off pagination. See [COMPONENT_RULES.md](docs/design-system/COMPONENT_RULES.md).
7. **Extend, don't fork.** A new variant = a new prop on the existing shared component. **Never** create `OrderButton.jsx` or `SalesDropdown.jsx`.
8. **All states defined.** Every data-fetching component handles loading / empty / error. See [STATE_PATTERNS.md](docs/design-system/STATE_PATTERNS.md).

### Layout & responsive
9. **Mobile is a redesign, not a compressed desktop.** Vertical flow, thumb zones, filter drawer (not stacked filters), sticky primary action. See [RESPONSIVE_RULES.md](docs/design-system/RESPONSIVE_RULES.md).
10. **Desktop is dense, not whitespace-bloated.** Enterprise users want more visible data per viewport, not Stripe-marketing-page padding.
11. **Test order: 360 → 390 → 430 → 768 → 1024 → 1280 → 1440.** Every UI change.
12. **Tables have stable height.** Loading / empty / error render **inside** the same container. No layout jumps. Skeleton rows during loading.

### Behavior
13. **Pagination uses the canonical fixed-15 footer.** Operational
    lists show `Total pages: N | Records: N` on the left and first /
    previous / `Page N` / next / last controls on the right, attached
    below the data. Never render numbered / ellipsis pagination or a
    page-size selector. Lookup / dropdown results and intentional top-N
    analytics are excluded.
14. **Large numbers are abbreviated.** `1.23M` in the cell, full value in tooltip. Use `Intl.NumberFormat` / `toLocaleString()` — never manual string math.
15. **Predict intent.** Smart defaults, remembered filters, auto-suggest. Every click that can be eliminated, must be.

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

### AI behavior
21. **Read existing code before proposing changes.** Use Grep / Glob / Read.
22. **Never claim "done" without a Task Completion Report.** See [AI_EXECUTION_RULES.md](docs/design-system/AI_EXECUTION_RULES.md#task-completion-report).
23. **If unsure, ask.** Better one clarifying question than 200 lines of wrong code.
24. **If user says "no clarifying questions," make the reasonable call** and continue. They will redirect.

---

## 4. Anti-patterns (stop if you catch yourself)

See [ANTI_PATTERNS.md](docs/design-system/ANTI_PATTERNS.md) for the full list. The top offenders:

- "Let me rewrite the whole app to fix this" → **STOP**, propose phased plan.
- "I'll create a Button just for this page" → **STOP**, extend `AppButton`.
- Hardcoded `#c8a15a` / `padding: 12px` / `font-size: 17px` → **STOP**, use tokens.
- Vertical filter stack on mobile → **STOP**, move to drawer.
- Numbered / ellipsis pagination, a page-size selector, or a pager
  detached from its data → **STOP**, use the canonical attached footer
  with 15 records per page.
- Claiming "task complete" with no verification steps → **STOP**, fill the report.
- Inventing a logo / monogram / icon mark → **STOP**, typography only.
- Adding Italiana / Cormorant / Manrope → **STOP**, Oswald only.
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
| Fonts | Oswald (variable, self-hosted at `/fonts/oswald/`) |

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
| **Apple Wallet / Settings** | iOS glass, depth without noise |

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
[ ] Tested at 360, 768, 1024, 1440
[ ] Loading / empty / error states render inside same container
[ ] Touch targets ≥ 44px on mobile
[ ] Focus ring visible on all interactive controls
[ ] No horizontal scroll on mobile (except scoped table containers)
[ ] Long titles truncate or line-clamp — no overlap
[ ] Numbers abbreviate, full value in tooltip
[ ] Operational lists use the canonical attached pagination footer at 15 records per page
[ ] Oswald everywhere — no other font family
[ ] No new npm packages installed without asking
[ ] Business logic / API calls untouched
[ ] No new table created in `public` — every new table lives in identity/core/hr/audit/inventory/sales/payments (or a schema confirmed with user)
[ ] Task Completion Report filled with file paths + verify steps
```

If any box is unchecked, **don't claim done** — finish or flag.
