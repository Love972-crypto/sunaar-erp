# Target vs Achievement — Design & Build Plan

> Status: **DESIGN (Phase 1 not yet started)** · Kickoff 2026-06-06 · Spec captured 2026-06-07
> Related: [[AGENTS.md]] schema governance · `sales.transactions` is the achievement source.
>
> **Superseded formulas (15-Sep-2026, W4-07):** §2, §3c, §4 and §10 Q-3 keep their original June 2026 text as history. Each superseded line is marked **[Superseded: S-n]** and the notes S-1 to S-4 give the running formula. The complete, current definitions are in [`implementation/metric-dictionary.md`](implementation/metric-dictionary.md). The markers change no business rule.

---

## 0. Phasing (locked)

| Phase | Scope | Builds on |
|------|-------|-----------|
| **Phase 1** | Sidebar group + **Targets** (store + RSO, all heads, Excel upload + in-app grid + copy-last-month) + **Achievement dashboard** (target vs actual, %) | — |
| **Phase 2** | **Incentive engine** — slab rules + modifiers, per-staff payout calculation | Phase 1 targets |
| **Phase 3** | **Scoring** | Phase 1 + 2 |

Target input method = **BOTH** Excel/CSV upload (bulk) **and** in-app inline grid with "copy last month".

---

## 1. Core problem & the solution

The owner's note: *"har mahine target, target dene ka pattern, incentive slab, aur scoring — sab badalta hai."*
If any of these are hardcoded, every month needs a developer. So:

### Solution A — "Monthly Scheme" (versioned config per month)
Each month = one self-contained **Scheme** record bundling **{targets + incentive rules + scoring rules}**.
Admin **copies last month → tweaks → Locks**. Dashboard / payout / scoring all read the *locked scheme for the
selected month*. Next month's changes = data edits, **zero code**. Each month's snapshot = built-in audit/history.

### Solution B — separate the 3 layers (the key modeling insight)
The spec mixes three different things. Keep them as **independent layers** so each can change on its own:

| Layer | What it is | Changes how often | Phase |
|-------|-----------|-------------------|-------|
| **1. Targets** | the numbers (per store, per RSO, per head) | every month (values + *method*) | 1 |
| **2. Achievement** | the actuals, computed from data | continuously (live) | 1 |
| **3. Incentive** | slab rules → payout per staff | every month (slabs + modifiers) | 2 |

Achievement % = `actual / target`. Incentive reads achievement + slab rules. Clean seams = manageable monthly churn.

---

## 2. Target "heads" (the streams we set targets on)

These are **not** the canonical category slugs — they are business heads:

| Head | Achievement source | Category mapping | Notes |
|------|-------------------|------------------|-------|
| **Sale** (total) | `sales.transactions` | ALL categories | `SUM(qty * finalsalepricewithtax)`; target is **₹ only** **[Superseded: S-1]** |
| **Diamond** | `sales.transactions` | `_main_category = 'diamond-jewellery'` ✅ | ₹ or % of total sale; multiple tiers allowed |
| **Antique / PJWS** | `sales.transactions` | `_main_category = 'pjws'` ✅ (owner: "Antique hi PJWS hain") | ₹ or % of total sale; multiple tiers allowed |
| **Kitty** (saving scheme collection) | ⚠️ **source TBD** | not a sale category | target enterable now; achievement pending owner's source **[Superseded: S-2]** |

> **Owner refinement (2026-06-07):** Sale target = **₹ only**. Diamond / Antique-PJWS / Kitty targets can each be **₹ OR % of total sale**, and a head may carry **multiple entries (tiers)** — e.g. Diamond 9% / 10% / 12.5%. Incentive (the ₹/% payout at each tier) is a **separate** layer (Phase 2) — not captured during target-setting. `targets.store_targets` therefore has a `tier` column and UNIQUE (scheme, branch, head, **tier**).

> **S-1 — Superseded (W4-07, 15-Sep-2026): Sale formula.** The running formula is the signed `SUM(finalsalepricewithtax)` with **no `qty` factor**. Return lines already carry a negative price, so `qty × price` would turn a return into a positive sale. The dashboards read it null-strict (one unknown line amount makes the figure unknown) through `branchHeadActuals` over `sales.v_transactions`, for the target month's actual window (the 1st through the month end, or today in IST), for active roster showrooms on or after their opening date, as the whole showroom's total. Incentive and payout keep `storeAchievement`: `COALESCE(SUM(finalsalepricewithtax), 0)` over `sales.transactions` for the whole calendar month. Dictionary rows: `total_sales`, `diamond`, `antique_pjws`.
>
> **S-2 — Superseded (W4-07, 15-Sep-2026): Kitty source.** Kitty achievement comes from `kitty.monthly_performance.new_value_total`, the gross new Kitty value (owner rule 2026-06-09; confirmed as the Kitty headline by owner decision OQ-13 on 14-Sep-2026). Pre-matured value does not reduce it, and it is never added to Total Sales. The legacy `collections.daily_performance.new_enrollment` is read only while the Kitty table does not exist. Dictionary rows: `kitty_gross_new`, `kitty_pre_matured`, `kitty_net`, `kitty_collection`.

Heads kept in a small config table so new heads (e.g. gold-plain target) can be added without code.

---

## 3. Layer 1 — Targets

### 3a. Definition *methods* (this is "the pattern that changes")
A target row stores **method + param → resolved value**:

| Method | Example | Used by |
|--------|---------|---------|
| `absolute` | ₹16 CR | Store Sale, Store Kitty |
| `ratio_of_total_sale` | Diamond ≥ 9% of total sale | Store Diamond, Store Antique |
| `salary_multiple` | salary × 6 | RSO Sale / Diamond / Antique |

### 3b. STORE targets — **this month** (example captured from owner)

**Sale target (absolute):**

| Store | Sale target |
|-------|------------|
| Sector 22 | ₹16 CR |
| Manimajra | ₹8 CR |
| Lajpat | ₹8 CR |
| Pittampura | ₹8 CR |
| Rajouri | ₹8 CR |

**Kitty target (absolute):**

| Store | Kitty target |
|-------|------------|
| Sector 22 | ₹35 lac |
| Manimajra | ₹15 lac |
| Lajpat | ₹10 lac |
| Pittampura | ₹15 lac |
| Rajouri | ₹15 lac |

**Diamond / Antique (ratio of total sale)** — these are measured as a % of the store's total sale
(slab thresholds live in the incentive layer, §5).

### 3c. RSO targets — formulas (salary-driven)

| Head | Formula | Per-store multiple |
|------|---------|--------------------|
| **Sale** | salary × 6 | same for all stores |
| **Diamond** | salary × M | S22=60 · MMK=54 · Lajpat=33 · Pittampura=25 · Rajouri=24 |
| **Antique** | salary × M | S22=167 · MMK=152 · Lajpat=76 · Pittampura=68 · Rajouri=67 |
| **Kitty collection** | (target value TBD) | achievement slabs only given (90%→1000, 100%→1500) **[Superseded: S-3]** |

> **Salary gap:** `hr.employees` has **no salary** column. Recommended (Open Q-1): capture **monthly RSO salary
> inside the RSO-target grid** (columns: RSO · salary · sale-mult · diamond-mult · antique-mult → auto-computes
> targets). Avoids payroll integration and keeps the salary *used that month* pinned to the scheme.

> **S-3 — Superseded (W4-07, 15-Sep-2026): RSO Kitty collection target.** Set RSO Targets now stores a Kitty and a Collection target for each RSO, as salary × multiple (rounded to paise) or an absolute ₹. Collection achievement is `collections.daily_performance.collection_value` (COLLECTION − NEW_ENROLLMENT) for the month, summed by emp code across showrooms. The business meaning of that field is still an open owner question, so screens show its JewelDB source name. Dictionary rows: `rso_target`, `rso_achievement`, `kitty_collection`.

---

## 4. Layer 2 — Achievement (data + formulas)

| Metric | Formula (from `sales.transactions`) |
|--------|-------------------------------------|
| Store/RSO **Sale** | `SUM(qty * finalsalepricewithtax)` over scope + month **[Superseded: S-1]** |
| **Diamond** | same, filtered `_main_category='diamond-jewellery'` |
| **Antique** | same, filtered by antique rule (Open Q-2) **[Superseded: Q-2 resolved, `_main_category = 'pjws'`, see §10]** |
| **Diamond/Antique mix %** (store) | diamond(or antique) sale ÷ total sale |
| **tag ≤ 40000** (for RSO bonus) | per-line-item: rows where `tagid <= 40000` (the numeric TAG ID, not the sale value); bonus = bonus_pct of those rows' `finalsalepricewithtax` |
| **Kitty collection** | from kitty source (Open Q-3) **[Superseded: S-2]** |

Scope filters reuse `salesInsights.service.js` → `buildWhere(user, from, to, cat)` / `branchScope()`. **[Superseded: S-4]**
RSO identity = `rsoname` + emp_code parser regex `(?:[\s,/_\-]+|^)(\d+)\s*$`.

> **S-4 — Superseded (W4-07, 15-Sep-2026): scope and dashboard formulas.** Dashboard store actuals use `reportingWhere`: the date window, active roster showrooms on or after their opening date, and the resolved showroom selection (empty = all authorized; one unknown code denies the set). Store actuals are read as the whole showroom (`showroom_total`) for every role. RSO rows stay emp-code keyed across all showrooms for the whole month. On the dashboards a ratio target is `ROUND(param × showroom sale actual ÷ 100, 0)` in SQL; the saved `resolved_value` used by the editor and incentive layer is `ROUND(sale target × param ÷ 100, 2)`. Overall achievement is Σ actual ÷ Σ base (first) tier target, never an average of percentages (owner decision OQ-13). Incentive math keeps `storeAchievement` / `rsoAchievement`. Dictionary rows: `target_ratio`, `target_tier`, `overall_achievement`, `scope_label`.

---

## 5. Layer 3 — Incentive engine (Phase 2 — captured now so nothing is lost)

### 5a. Staff "role classes"
`sale_staff` (RSO) · `other_staff` (non-sale) · `floor_manager` · `store_manager`.
Floor/store multipliers **differ per head** — so they live in config, never hardcoded.

### 5b. SHOWROOM incentive slabs (this month)

**Sale — other_staff** (flat ₹): 80%→1000 · 100%→2000 · 125%→3000. **Floor mgr = 1.5×** · **Store mgr = 2×**.

**Diamond — measured as % of total sale:**
- other_staff (flat ₹): 9%→1000 · 10%→2000 · 12.5%→3000
- store_manager (% of diamond value): 9%→0.025% · 10%→0.05% · 11%→0.10% · 12.5%→0.20%
- floor_manager = ½ of store_manager
- **Modifier:** if store *total sale* achievement < 80% → **one slab down** in diamond incentive

**Antique — measured as % of total sale:**
- other_staff (flat ₹): 27%→700 · 28.5%→1000 · 30%→2000
- store_manager (% of antique value): 27%→0.015% · 28.5%→0.025% · 30%→0.05% · 33%→0.10%
- floor_manager = ½ of store_manager
- **Modifier:** if store total sale achievement < 80% → **one slab down** in antique incentive

**Kitty — other_staff** (flat ₹) + store_manager (% of collection):
- 80%→1000 (store mgr 0.25%) · 100%→2000 (0.50%) · 125%→3000 (0.75%) · 150%→3500 (1%)
- floor_manager = 1.5×

### 5c. RSO incentive

**Kitty incentive (% of collection):** below→3% · 100%→5% · 150%→8% · 350%→9% · 500%→10%
- if kitty achievement < 80% of store kitty target → **one slab down**
- if 75% collection target not achieved → **one slab down**
- gates carry a **direction** (owner 2026-07-05): `down` = metric **below** threshold →
  slabs down (the rules above); `up` = metric **at/above** threshold → slabs **UP**
  (e.g. Collection ≥ 100% → +1 slab; capped at the top slab; strongest single rule
  per side, net shift = earned slab − down + up). No up-rows are seeded — the owner
  adds them per month in Set RSO Incentive → Gates. In periods mode (K ≥ 2) the
  shift applies to **every window together** (3 hain to 3'no me, 2 hain to dono me).
- after premature → incentive on net value at current slab
- base = net value after refund, all saving schemes, from 6th instalment

**Kitty — dynamic periods (owner 2026-07-05, live from Jul 2026):**
`targets.incentive_settings.kitty_periods_count` (K, per month — set via Set
RSO Incentive **or** the RSO-targets Excel template's "Kitty Periods
(1=month)" column, first filled cell wins; default **1** = the monthly
behaviour above, exactly). For K ≥ 2:
- the month splits into K consecutive day-windows — `floor(days/K)` days each,
  remainder days +1 on the LAST windows (July K=3 → 1–10, 11–20, 21–31);
- each window's target = **monthly kitty target ÷ K** (equal ₹ split; last
  window absorbs paise rounding so Σ = monthly). The monthly target itself is
  still whatever Set RSO Targets resolves (salary × multiple) — dashboards
  and Set Targets are untouched by K;
- each window picks its OWN slab from the SAME ladder on its own **GROSS**
  ach%; payout = window **NET** × rate; a negative window pays 0 and takes
  the negative-cut deduction (per window — see the basis rule below);
- the month-level gates above (collection <75% only when the RSO has a
  collection target; showroom kitty <80%) are evaluated **once** and demote
  **every** window's slab together;
- data = `kitty.period_performance` (same SP per window; synced by the kitty
  cron — intraday keeps the current window fresh, midnight resyncs all; if
  stored windows don't match the configured K yet, the engine falls back to
  the monthly path with a `periods_stale` flag until the sync catches up);
- **RSO only** — SM/FM/Other staff kitty stays monthly.

**Kitty — negative-window cut basis (owner 2026-07-31, K ≥ 2 only):**
`targets.incentive_settings.kitty_negative_basis`, per month, on Set RSO
Incentive → "Negative cut basis":
- `fixed_pct` (**default**, the old behaviour) — every negative window is cut
  at `kitty_negative_deduct_pct` × |net|;
- `prev_period_slab` — a negative window is cut at the rate of the nearest
  **earlier window that actually paid**, i.e. the slab he had already earned
  is what gets taken back. Example (Jul 2026, K=3): 1–10 earns 8%, 11–20 goes
  net ₹−84,000 → cut = 8% × 84,000 = **₹6,720** (not 10% = ₹8,400).
  - the rate used is the one **actually paid** — i.e. after any gate shift.
    If a gate demoted that window 8% → 5%, the cut is at 5%;
  - a window that paid **₹0** (no business, or net exactly 0) is **not** an
    achieved slab — keep walking back. "0 ka 3% 0 hi hota hai";
  - nothing found (the first window itself is negative, or every earlier
    window was zero/negative) → `kitty_negative_deduct_pct` is the fallback.
    That field stays admin/super-admin editable per month for exactly this;
  - **same month only** — no carry-over from the previous month's last window;
  - no cap: the cut can exceed the month's kitty pay and leave the head
    negative, exactly as before.
- K = 1 (monthly) and SM/FM/Other are **unchanged** — no "previous period"
  exists there, so they always use `kitty_negative_deduct_pct`.
- Payout rows carry `cut_rate` and `cut_from_period` per window so the
  Incentive Payout screen can show `cut −₹6,720 @8% (P1 slab)`.

**Diamond (% of diamond sale value):** < target→0.25% · 50%→0.50% · 100%→1%
- **+0.50%** extra if tag < 40000
- if store total sale achievement < 80% → one slab down

**Antique (% of antique sale value):** < target→0.10% · 50%→0.20% · 100%→0.35% · 150%→0.50%
- **+0.25%** extra (each tier) if tag < 40000
- if store total sale achievement < 80% → one slab down

**Kitty collection (flat ₹):** 90%→1000 · 100%→1500

### 5d. Modifier types the engine must support
1. `slab_down_if` — gate on another metric (store sale <80%, kitty <80% of store, collection <75%)
2. `tag_value_bonus` — extra % (of the line-item's final sale price) when the line-item's TAG ID ≤ threshold (40000)
3. `role_multiplier` — floor=1.5× / store=2× / floor=½×store (per head)
4. `premature_handling` — net-value at current slab

> Incentive calc is **two-pass**: pass 1 computes all achievements + the store-sale gate; pass 2 applies slab + modifiers.

---

## 6. Layer / Phase 3 — Scoring
Placeholder — definition pending. Will be per-month config (weights × metrics) read from the scheme.

---

## 7. Database — new `targets` schema (Phase 1 tables)

> Not server-fed (it's user-entered) → the 7-table pipeline-parity pattern is **not** needed here.

- `targets.schemes` — one row per (month, …); `status` draft|locked; copy-from source.
- `targets.heads` — sale | diamond | antique | kitty + how achievement is measured.
- `targets.store_targets` — (scheme_id, branch_id, head, method, param, resolved_value).
- `targets.rso_targets` — (scheme_id, branch_id, rso_key, salary, head, multiple, resolved_value).
- *(Phase 2)* `targets.incentive_slabs`, `targets.incentive_modifiers`, `targets.payouts`.

All in `targets` schema (never `public`). DDL → `backend/db/targets-schema.sql` (added to `db/migrate.js` list + `00-schemas.sql` + db.js `search_path`), so `npm run migrate` applies it idempotently.

---

## 8. Permissions (locked earlier)
- **SET:** admin/super_admin → all · branch_manager/manager → own branch(es) · user → no · vendor → no
- **VIEW:** admin → all · branch_manager → whole branch · user → own figures in full plus their showroom's total, labelled "Showroom total" (OQ-13); never other showrooms or other RSOs · vendor → no
- **Update (15-Sep-2026, owner decision OQ-13):** a `user` (RSO) sees their own figures in full plus their showroom's total, labelled "Showroom total" (the dashboard payload labels it "Showroom total (all RSOs)"). They never see other showrooms or other RSOs. Target actuals are always the whole showroom (`storeScope.scope = 'showroom_total'`).
- Reuse `requireRole`, `seesAllBranches()`, `user.branch_ids[]`, `ProtectedRoute`, Sidebar `rolesOnly`.

---

## 9. UI / pages
- Sidebar group **"Target vs Achievement"**: Dashboard · **Set Showroom Targets** · **Set RSO Targets** (split, owner request) · Incentive (P2) · Scoring (P3).
- **Set Showroom Targets**: per-branch blocks — Sale (₹) + Diamond/Antique-PJWS/Kitty multi-tier (₹/% toggle, auto ₹) · copy-last-month · lock · **Excel template + import**.
- **Set RSO Targets**: **employee-driven, paginated** grid (RSO · emp code · branch · salary · Sale/Diamond/Antique ×, Kitty ₹) · ⚠️ **missing-emp-code alert** (sales RSOs without a code) · copy-last-month · lock · **Excel template + import**.
- **Dashboard**: store (multi-tier) + RSO, per head, target vs actual + achievement % (role-scoped). iOS-glass, Oswald, tokens only.

### RSO identity & tracking (owner-locked 2026-06-07)
- **Identity = emp code** (digits in `NAME-EMPCODE`, parser handles `- / _ space ,`). `targets.rso_salary`/`rso_targets` keyed by `rso_key='E:<code>'`, UNIQUE per scheme (NOT per branch).
- **Branch comes from the employee/user record** (`hr.employees.branch_id`) — RSO shown only under their assigned branch; the Set-RSO grid is driven by `hr.employees` (created users), not sales names.
- **Achievement is summed by emp code across ALL branches** (RSO may move showroom mid-month) — `rsoAchievement` is not branch-scoped; row visibility is enforced by the assigned branch.
- **Moved mid-month (owner, 1-Oct-2026):** an RSO who SOLD in two or more showrooms that month (`rsoShowroomSpread`, from sales only) also has the showroom-level checks read across all of them. The store gates (store sale, showroom Kitty, store category sale) and the scorecard's store target are pooled (sales summed ÷ targets summed), and manual scores are averaged. A pre-matured Kitty or an instalment paid at an old showroom does not count as working there. The payout row lists the showrooms with their dates. Store inputs are read for every showroom, so a manager who sees one of them still sees the figure Finalize saves.
- **Paid by role (owner, 1-Oct-2026):** until a month is finalized, its payout follows each person's role as it is now (`currentRoles`). The owner's rule: "finalize karne se pehle pehle hona chahiye, finalize ke baad hua to change nahi hoga". A finalized month is a frozen snapshot that a later role change never touches; only an admin's Re-finalize recomputes it, with the roles of that moment. A saved RSO target counts only for an RSO (`role='user'`). A key with no login and no staff record is an imported RSO and still counts. Anyone else leaves the RSO side, target and all. They are left off the RSO payout, RSO dashboard and scoring, and the payout lists them in `not_rso`. Set RSO Targets no longer shows them, and Copy last month does not copy their RSO salary or targets. The Showroom Manager, Floor Manager and Other Staff rosters read today's `hr.employees` and `hr.staff`. A **greeter** is paid as Other Staff.
- **Other Staff is a Users role (owner, 1-Oct-2026):** `hr.employees.role = 'other_staff'`, one showroom, and the only role that may have no email (then no password and no sign-in; `employees_login_check`). With an email and a password they sign in to Training and their own incentive: the payout route admits them for `staff_class=other_staff` only, and the service keeps only the row with their own emp code. Branch Manager and Manager may add and edit them; Floor Manager may not. Org → Staff → **Move Other Staff to Users** moves every active Other Staff record across once, audited both ways: same emp code, name and showroom, no email. An emp code that already has a login is never duplicated. An **inventory or branch-manager** login can carry `other_staff_branch_id` ("Count in Other Staff incentive", one of its own showrooms), which pays it as that showroom's Other Staff and nowhere else; the move sets this for such a login when the Staff showroom is one of its own (Shubham Saini, 36, at DLK). Finalized months are snapshots and do not move.
- **No emp code → can't track.** Such sales RSOs are surfaced in the missing-emp-code alert so ops fixes the POS name.
- Excel: backend (`xlsx` dep) generates templates + parses uploads (`multer` memory) → routes through the same `saveStoreTargets`/`saveRsoTargets` validators.

---

## 10. Open questions — RESOLVED (2026-06-07)
- **Q-1 RSO salary source** → ✅ **enter in the monthly RSO-target grid.** No payroll integration; salary is pinned per scheme. `targets.rso_salary(scheme_id, branch_id, rso_key, rso_name, salary)`.
- **Q-2 Antique identification** → ✅ **Antique = PJWS** (owner). Counted via `_main_category = 'pjws'` (config `targets.heads.category_filter = {"_main_category":"pjws"}`). (Superseded the earlier mastercat guess.)
- **Q-3 Kitty collection source** → ⏳ **owner will provide later.** Phase 1 still lets kitty **targets** be entered; kitty **achievement** stays "pending source" (manual/Excel) until the feed is defined. Sale / Diamond / Antique are fully live from `sales.transactions`. **[Superseded: S-2 — Kitty achievement is live from `kitty.monthly_performance.new_value_total`; see the metric dictionary.]**

## 11. Phase 1 task list (after Q-1..3 answered)
1. Migration `2026_06_07_targets.sql` (schemes, heads, store_targets, rso_targets).
2. Backend: `targets.service.js` + routes (CRUD, copy-last-month, Excel parse, achievement compute).
3. Frontend: Sidebar group; Set-Targets page (grids + upload + lock); Dashboard.
4. Verify against AGENTS.md checklist + design-system docs.
