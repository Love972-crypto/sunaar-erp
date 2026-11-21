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

> **S-5 — Showroom sale scope (owner decision, Nov 2026).** From **November 2026**, a showroom's Target vs Achievement **Sale** counts only Gold Plain (`gold-plain`), Diamond (`diamond-jewellery`) and Antique / PJWS (`pjws`) lines, read through the **Categories master** (`core.categories`): a line the sale data tags Others still counts when the master names its category (SP master category first, then category, then product category; trimmed, case-insensitive) under one of those three heads — e.g. STUDED SOLITARE → Diamond Jewellery. Other lines are **not** counted unless the master names them an Others category and the month's scheme lists that name in `targets.schemes.sale_included_others` (`TEXT[]`, trimmed upper case, empty by default). A sold category the master does not know (no main category) never counts. Months up to **October 2026 are unchanged** (all lines). Everything built on the showroom Sale follows the scoped figure: achievement %, the "% of sale" ratio targets (Diamond / Antique), the store incentive slabs and the payout (`storeAchievement`). The Diamond, Antique and Kitty actuals and RSO achievement are not changed. Rule module: `backend/src/services/showroomSaleScope.rules.js`.
>
> - `GET /api/targets/sale-scope?month=YYYY-MM` (view): `{ applies, included, options, countedByMaster, notInMaster }`. `options` are the Others categories of the Categories master (plus any included name no longer there), each with its 12-month sold lines and value. `countedByMaster` lists Others-tagged sale categories the master puts under a counted head. `notInMaster` lists sold categories missing from the master, to be added on **Organisation → Categories**.
> - `PUT /api/targets/sale-scope` (admin): `{ month, others: [...], reason? }`. Each name must be an active Others category of the Categories master (`SALE_SCOPE_NOT_IN_MASTER`); an already-included name may stay. A reason is required when the month is locked. Months before Nov 2026 are refused (`SALE_SCOPE_NOT_APPLICABLE`). The change is written to the targets change log.
> - The admin ticks the list under **Set targets → Showrooms → Sale counts**. Nothing is ticked by default. The list is not copied when a scheme is copied to the next month.
> - `GET /api/targets/dashboard` returns `metadata.storeSaleScope = { from: '2026-11', applied, heads, includedOthers }`. The dashboards print the rule under the table. When the previous month predates the rule, they also say the month-on-month comparison is not like for like.
> - Migration: `backend/db/migrations/2026_11_03_showroom_sale_scope.sql`.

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
- the period figures come from `kitty.period_performance`. At midnight IST
  on its first day, a cycle with no report yet shows **Sync pending**.
  Earlier confirmed incentives stay visible and count toward the subtotal.
  A pending cycle contributes no payout or deduction until the source reports
  it. A confirmed zero is shown as ₹0.
- a stored split with conflicting dates, or a closed month with no period
  evidence at all, retains the monthly estimate (`periods_stale`).
  Finalize waits for all started cycles needed for the payout.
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
- `carry_next_period` (owner 16-Oct-2026; on the screen "Carry to next
  cycle, cut on last", named "No cut, carry to next cycle" until batch 30)
  — a negative window before the last pays 0, is not cut and is carried
  into the next window of the same month; the **last** window's negative
  Final Value is cut at `kitty_negative_deduct_pct`. A window that has not
  started (IST) is not computed. The rule in full is the next block.
- K = 1 (monthly) and SM/FM/Other are **unchanged** — no "previous period"
  exists there, so they always use `kitty_negative_deduct_pct`. (16-Oct-2026:
  this holds for an RSO month on `carry_next_period` too, where the one
  cycle is the last one. The morning build of batch 28 had such a month pay
  0 with no cut; batch 30 replaced that. SM/FM/Other never read the basis.)
- Payout rows carry `cut_rate` and `cut_from_period` per window so the
  Incentive Payout screen can show `cut −₹6,720 @8% (P1 slab)`.

**Kitty — "Carry to next cycle, cut on last" (formerly "No cut, carry to
next cycle"; owner 16-Oct-2026, RSO only; OWNER_DECISIONS batches 28 and
30):** the third value of `kitty_negative_basis`, `carry_next_period`,
chosen per month on Set RSO Incentive → "Kitty — negative cut & periods" →
"Negative cut basis" → "Carry to next cycle, cut on last" (on it the summary
tile "Negative cut" shows the saved Deduct %, e.g. "10%", with the caption
"Last cycle only"). The owner sent an image of
two tables for one RSO (salary ₹20,000, Kitty target ₹1,20,000, 3 cycles of
₹40,000): Table 1 is how the Kitty is paid today, Table 2 how it is to be
paid, and the message ends "only RSO". `fixed_pct` stays the default and
`fixed_pct` / `prev_period_slab` are not touched, so a month saved on
either, every older month and every stored snapshot pays what it paid. A
month moves only when it is saved on the new basis.

*Two rules added later the same day (batch 30).* The basis was built and
published in the morning (batch 28, commit `cd23813`) with the last
cycle's negative dropped uncut (answer 2, "Mahine ke saath khatam"). At
09:05 the owner replaced that: **the last cycle's negative Final Value is
cut at the Deduct %** ("last wale me to cut krna he hame", "% cut hona
chaiye"; choice "Final Value par: −₹900"). At 09:45 the owner added: **a
cycle that has not started is not shown or computed** ("ek baat or jab tak
cyce start na ho tab tak prematur value us cycle me mt dikana na he uski
clauclation . esa na ho ki cyclce 11-20 me -1000 h wo cycle me 21 se 31 me
bhi dikha di or value bhi - me ho rhe ho"). This block gives the rules as
they are now; where the morning build differed, the text says "until batch
30". Answer 1 (slab by New Value ÷ Target) is unchanged, and nothing
crosses a month.
- **K ≥ 2, period data not stale.** The windows, their targets (monthly ÷ K,
  the last absorbing the paise) and the month-level gates are the ones
  above. The windows are walked in order with a carry that starts at 0 for
  every RSO:
  - **Old Cycle Premature** (`carry_in`) = what the window before carried,
    0 or negative; 0 on P1, and never anything from last month;
  - **Final Value** = the window's NET (New Value − its own PreMature) + its
    Old Cycle Premature;
  - Final Value **below 0** on a window **before the last** → the window
    pays 0, nothing is cut, and the Final Value becomes the next window's
    Old Cycle Premature;
  - Final Value **below 0** on the **last** window → it pays 0 and is cut
    `kitty_negative_deduct_pct` of its **whole** Final Value, the carried
    negative included: `negative_cut` = |Final Value| × Deduct % ÷ 100, in
    paise, and the window's total is −`negative_cut` (owner 16-Oct-2026,
    09:05, batch 30). The rate is the field as saved ("yaha jitna likha ho
    utna samje"): 10 cuts 10%, 12.5 cuts 12.5%, 0 cuts nothing. Until batch
    30 this negative was dropped with no cut;
  - negative or not is read on the paise the window shows (`r2(final) <
    0`): a Final Value of about −1e-13 after paise NETs is ₹0, is paid at its
    slab, carries nothing and is cut nothing, the last window included;
  - Final Value **0 or more** → the window pays Final Value × its slab rate
    and carries nothing on (exactly 0 pays 0 and carries nothing); on the
    last window it is cut nothing;
  - the slab is still picked by the window's own **New Value ÷ its target**
    (the GROSS ach % above; owner's answer 1, "New Value ÷ Target"), with the
    month's gate shift on every paid window, the index clamped to the ladder
    and the rate floored at 0, exactly as the K ≥ 2 path picks it. The
    image's "Ach %" column (Final Value ÷ Target) does not pick the slab;
    the gates never move the cut;
  - the Kitty head = Σ window pay − the last window's cut, **not capped**:
    it may go below 0, as a `fixed_pct` head already can (the owner's Table
    1 is −₹300). The negative left after the last window does not reach
    next month, which starts from 0;
  - a window that **has not started** is not computed, and nothing is
    carried into it or cut (the sub-block "A cycle that has not started"
    below).
- **Worked example, the owner's Table 2** (the October 2026 Kitty ladder:
  below target 3%, 100% → 5%):

  | Cycle | Target | New Value | Old Cycle Premature | PreMature | Final Value | New ÷ Target | Slab | Pay |
  |---|---|---|---|---|---|---|---|---|
  | 1–10 | 40,000 | 10,000 | 0 | 12,000 | −2,000 | 25% | none (negative) | 0 |
  | 11–20 | 40,000 | 12,000 | −2,000 | 16,000 | −6,000 | 30% | none (negative) | 0 |
  | 21–31 | 40,000 | 10,000 | −6,000 | 0 | 4,000 | 25% | 3% | 120 |

  Kitty head = 0 + 0 + ₹120 = **₹120**: the last cycle is positive, so
  nothing is cut (at any Deduct %). The
  same RSO on `fixed_pct` at 10% (Table 1, the rule until now): pay 10,000 ×
  3% = ₹300, cut 200 + 400 = ₹600, head **−₹300**. The image's own Ach %
  column reads −5% / −15% / 10% (Final ÷ Target); it is not shown or used.
- **Worked example, the owner's last-cycle cut** (batch 30, the question
  the owner answered "Final Value par: −₹900"; Deduct % of negative 10):
  P1 and P2 as in Table 2, P3 with New Value 2,000 and PreMature 5,000.

  | Cycle | Target | New Value | Old Cycle Premature | PreMature | Final Value | New ÷ Target | Slab | Pay / cut |
  |---|---|---|---|---|---|---|---|---|
  | 1–10 | 40,000 | 10,000 | 0 | 12,000 | −2,000 | 25% | none (negative) | 0, carried |
  | 11–20 | 40,000 | 12,000 | −2,000 | 16,000 | −6,000 | 30% | none (negative) | 0, carried |
  | 21–31 | 40,000 | 2,000 | −6,000 | 5,000 | −9,000 | 5% | none (negative) | cut 10% × 9,000 = −900 |

  Kitty head = 0 + 0 − 900 = **−₹900** (`pay` 0, `negative_cut` 900,
  `carry_dropped` −9,000). The cut is on the whole Final Value, the
  carried −6,000 included: not on P3's own −3,000 (that would be −₹300),
  and not "no cut" (the morning's rule). At 12.5% the same cycle is cut
  ₹1,125.
- **Slab by New Value even when the Final Value is small** (the point of
  answer 1): P1 net −30,000 pays 0 and carries; P2 New Value 40,000, no
  PreMature → Final Value 10,000. 40,000 ÷ 40,000 = 100% → 5% → **₹500**
  (Final ÷ Target, 25%, would have picked 3% and ₹300).
- **Month end** (the example of answer 2, now under batch 30): P1 +10,000
  is paid 3% = ₹300; P2 net −5,000 pays 0 and carries; P3 net 3,000 →
  Final Value −2,000 → pays 0 and is cut 10% = ₹200 (`carry_dropped`
  −2,000, the amount the cut was taken on). Head ₹300 − ₹200 = **₹100**.
  November's P1 starts from 0. Until batch 30 the −2,000 was dropped with
  no cut and the head was ₹300.
- **Gates** stay month-level and shift every paid window together, as
  above. They are worked out for every RSO, so the "−1 slab" badge and the
  gate notes can show on a head whose windows were all negative and paid 0.
- **K = 1, or K ≥ 2 while the stored windows are stale** (the monthly
  fallback with `periods_stale`): the month is one cycle and there is no
  next cycle inside it, so that one cycle is the last. A negative month net
  is cut at the Deduct % exactly as `fixed_pct` cuts it; a positive month is
  paid exactly as it is today. Nothing is carried. The one cycle starts on
  the 1st, so the "not started" rule below does not read today here. Until
  batch 30 such a negative month paid 0 with no cut.
- **A cycle that has not started** (owner 16-Oct-2026, 09:45, batch 30:
  "ek baat or jab tak cyce start na ho tab tak prematur value us cycle me
  mt dikana na he uski clauclation . esa na ho ki cyclce 11-20 me -1000 h
  wo cycle me 21 se 31 me bhi dikha di or value bhi - me ho rhe ho"):
  - a window has **started** when its start date (`from`, e.g.
    `2026-10-21`) is on or before **today's date in IST** (Asia/Kolkata).
    The engine reads it with `istTodayYmd` in `targets.service.js`, the
    rule the dashboard's actuals window already used and the same as
    `kitty.service.js`'s `istYmd`. 21 Oct starts at 00:00 IST
    (2026-10-20T18:30Z), not at midnight UTC;
  - a window that has not started, and every window after it, is
    `not_started`: no slab, no pay, no cut, **nothing carried into it**
    (`carry_in` 0) and **no Final Value** (`final_value` null). Its own New
    Value, NET and PreMature are returned as the data holds them (normally
    0) and still count in the head's `actual` and `net_value`, so the
    month-table `reconcile` check is the same one;
  - the window before it is unchanged and still reads its own negative
    Final Value "→ carried to P3": that is where the negative goes;
  - the head's `pay`, `negative_cut` and `total` count only the windows
    that have started, and `carry_dropped` is 0 until the last window has
    started, so **the last-cycle cut is never taken before the last cycle
    starts**;
  - **on the start day the carry applies at once**, even before that cycle
    has any business: Old Cycle Premature = the carried negative, the Final
    Value with it, and on the last cycle the cut. That is the owner's rule
    ("jab tak start na ho"); the cycle's business then changes the figures
    as it comes in;
  - the owner's example: P1 New Value 12,000, PreMature 2,000 → Final
    Value 10,000 → 3% = ₹300; P2 (11–20) New Value 5,000, PreMature 6,000 →
    −1,000. **On 16 Oct** P2 reads "Final Value −₹1,000 → carried to P3"
    with ₹0, P3 (21–31) reads "target ₹40,000 · starts 21 Oct" with "—",
    and the head is ₹300 with no cut. **From 21 Oct** P3 reads Old Cycle
    Premature −₹1,000, Final Value −₹1,000 → cut −₹100 @10% (last cycle),
    and the head is pay ₹300 − cut ₹100 = **₹200**, until P3's own
    business moves it;
  - a past month: every window has started, and the result is the one the
    rule gives without a date. A month still ahead: none has, and the head
    is ₹0. A `today` that is missing or not a `YYYY-MM-DD` is read as "every
    window has started";
  - only the live computation reads the date: `computeIncentive({ month,
    user, today })`, with `today` defaulting to the IST date; Finalize and
    the payout read pass nothing, so they use the real IST date, and no
    request can set it. `fixed_pct`, `prev_period_slab`, K = 1 and the
    stale fallback never read it;
  - a Finalize done before the last window starts stores that window as
    not started (builder decision; Finalize is meant for after the month
    ends, and Re-finalize after it replaces it);
  - until batch 30 such a window read New Value 0 and PreMature 0, showed
    the carried negative as its Old Cycle Premature and Final Value, and on
    the last cycle "→ not carried (month ends)" (batch 28, found row 4):
    exactly what the owner's 09:45 message stopped.
- **RSO only.** SM / FM / Other staff Kitty stays monthly and reads neither
  the basis nor the deduct %. Kitty on bill, the other heads, the scorecard
  payout % on the RSO total and finalized snapshots (a stored snapshot is
  shown as stored) are untouched.
- **Payout fields.** A Kitty head on this basis carries
  `negative_basis: 'carry_next_period'`. On K ≥ 2: `actual` = Σ window New
  Value, `net_value` = Σ window NET (so the `reconcile` self-check is the
  same one), `pay` = Σ window pay, `negative_cut` = the last window's cut
  (0 when none), `total` = `pay` − `negative_cut` (uncapped), and
  `carry_dropped` = the negative Final Value left after the last window,
  which is also what the cut was taken on (0 when none, and 0 while the
  last window has not started; never carried into next month). Each window
  carries today's fields (`no, from, to, days, target, actual, net_value,
  achievement_pct, slab_rate, pay, negative_cut, total`) plus `carry_in`,
  `premature` (New Value − NET) and `final_value`; `slab_rate` is null
  exactly when the Final Value is below 0 (or the window has not started).
  - A window before the last: `negative_cut` 0, `total` = `pay`, no
    `cut_rate`.
  - The last window, started, Final Value below 0: `pay` 0, `negative_cut`
    = r2(|Final Value| × Deduct % ÷ 100), `cut_rate` = the Deduct % as a
    number (e.g. 10), `total` = −`negative_cut`. Owner's example:
    `carry_in` −6,000, `final_value` −9,000, `negative_cut` 900,
    `cut_rate` 10, `total` −900. A Deduct % of 0: `negative_cut` 0,
    `cut_rate` 0, `total` 0. No window has `cut_from_period`.
  - A window that has not started: `not_started: true`, `slab_rate` null,
    `pay` 0, `negative_cut` 0, `carry_in` 0, `final_value` null, `total` 0,
    no `cut_rate`; `actual`, `net_value`, `achievement_pct` and `premature`
    as the data says. The key exists only on such windows.
  K = 1 and the stale fallback give `fixed_pct`'s head plus
  `negative_basis` (no `carry_dropped`, no windows). The RSO row's
  `base_incentive` includes the Kitty total; a negative base is recovered
  in full and the scorecard payout % does not scale it (owner 1-Oct-2026).
  A head without `negative_basis` (every other month and every older
  snapshot) is byte-for-byte as before, which a comparison of 224 old-basis
  cases against the released engine confirmed; batch 30 changed no line of
  the `fixed_pct` / `prev_period_slab` calculation. Neither a Σ Final Value
  (Table 2's −4,000) nor the image's Final ÷ Target % is emitted.
- **On Incentive (₹)** each window of such a head reads in the owner's
  column words and in full rupees, for example "P2 · 11–20 Oct · target
  ₹40,000 · New Value ₹12,000 (30%) · Old Cycle Premature −₹2,000 ·
  PreMature ₹16,000 · Final Value −₹6,000 → carried to P3" with ₹0 beside
  it; a paid window ends "→ slab 3%". "PreMature" is the sheet's "Current
  Cycle PreMature Value".
  - A cut last window ends "Final Value −₹9,000 → cut −₹900 @10% (last
    cycle)" with **−₹900** beside it, and the head line names the cut as
    every other head does: "… · net ₹-9k · pay ₹0 − cut ₹900", head amount
    ₹-900. Only that window names a cut.
  - A negative last window **with no cut on it** (a snapshot finalized
    before batch 30, or a Deduct % of 0) still reads "→ not carried (month
    ends)" with ₹0, as before.
  - A window that has not started reads only "P3 · 21–31 Oct · target
    ₹40,000 · starts 21 Oct" with **"—"** as its amount: no New Value, Old
    Cycle Premature, PreMature, Final Value or cut words, whatever figures
    it holds. The month name is the app's own ("Sep", never "Sept"); a
    window with no start date reads "not started yet". The page reads the
    key strictly (`not_started === true`); a window without it, every
    snapshot finalized before the rule, reads exactly as before.
  The head line drops "← paid on this" after the month's net when the head
  has windows (pay is worked out per window on its Final Value).
  `carry_dropped` is not shown as a figure. The CSV prints only the Kitty
  head total (Table 2: 120; the owner's cut example: −900); it has no cut
  column.
- **On Set RSO Incentive** the option reads "Carry to next cycle, cut on
  last" (it fits the select at 360 px: 168 px of text in a 220 px box). The
  "Deduct % of negative" field stays (required, as before) and under this
  basis its hint reads "Cut on the last cycle's negative Final Value" (one
  line at 1440 and 360 px). The tile "Negative cut" shows the saved %, e.g.
  "10%", with the caption "Last cycle only" (`NEG_BASIS_SHORT`); a blank %
  shows as missing, as under `fixed_pct`. On `fixed_pct` /
  `prev_period_slab` the tile is unchanged: the % with "Fixed %" /
  "Previous slab %". "How negative cuts and periods work" explains the
  basis in the owner's words: cycles before the last are not cut and carry
  as Old Cycle Premature, the last cycle's Final Value × Deduct % is cut,
  with the −9,000 → −₹900 example; it does not describe the "not started"
  rule, which shows on the payout card. Until batch 30 the option read "No
  cut, carry to next cycle", the hint "Not used: a negative cycle carries
  to the next", and the tile "No cut" over "Carry forward".
- **Storage.** The CHECK on `targets.incentive_settings.kitty_negative_basis`
  allows `fixed_pct`, `prev_period_slab` and `carry_next_period`. A database
  built before 16-Oct-2026 has the two-value CHECK, which
  `migrations/2026_10_16_kitty_carry_next_period.sql` (in `migrate.js` right
  after `targets-schema.sql`) widens; it changes no row. Until it is applied
  a save on this basis violates that CHECK: the save is rolled back and the
  API answers 409 `STORAGE_NOT_CONFIGURED`, `"Carry to next cycle, cut on
  last" cannot be saved yet: the database update for it has not been
  applied. Nothing was saved.` (until batch 30 the message named "No cut,
  carry to next cycle"), with nothing written; every other save and every
  payout read work as before. A column added by the runtime `ALTER TABLE …
  ADD COLUMN IF NOT EXISTS` (`ensureIncentive`) has no CHECK at all: there a
  save on this basis works before the migration, and the migration adds
  `incentive_settings_kitty_negative_basis_check` with the three values,
  which every stored row passes because a save writes only those three. Any
  other value sent is saved as `fixed_pct`, as before. Batch 30 adds no
  migration and changes no stored value: the stored basis stays
  `carry_next_period` and the cut reads `kitty_negative_deduct_pct`, which
  every month already holds; `targets-schema.sql`, the migration file and
  `migrate.js` changed only in comments.
- **A page loaded before this basis existed** (a tab left open over the
  publish, or the installed Android app until a new APK is installed) shows
  a month on it as "Fixed % (below)" and sends `fixed_pct` back with any
  save. The page now sends `kittyNegativeBases` (the three values) with
  every save. A payload whose `kittyNegativeBases` does not list
  `carry_next_period`, and which does not send that basis itself, is refused
  with 422 `CONFIG_NOT_LOADED` ("Load the saved configuration before
  saving.") wherever the month's effective basis is `carry_next_period`: its
  own stored plan, else last month's when the month has none, else
  `fixed_pct`. It is refused whoever sends it, before the Kitty on bill 403
  and with nothing written; refreshing the page is the fix. On a month on
  `fixed_pct` or `prev_period_slab` such a payload saves as before, and a
  page that sends the list moves a month off `carry_next_period` normally.
- Status (16-Oct-2026, about 10:30 IST): the morning build (batch 28,
  with Undo finalize of batch 29) was committed and published by the owner
  as `cd23813`, and October 2026 is saved on this basis. The last-cycle cut
  and the "not started" rule (batch 30) are built and tested locally on
  synthetic rows only (PostgreSQL parts on PGlite); not published
  (`docs/deploy/PUBLISH_STEPS_2026-10-16b.md`); nothing checked on real
  data. Until that publish the live October figures still follow the
  morning's rule: no cut on the last cycle, and P3 (21–31) shows P2's
  carried negative before it has started.
- **A page loaded before batch 30** reads the new fields in the older
  words until it is refreshed: a cut last window reads "→ not carried
  (month ends)" (with ₹-900 as its amount and no cut on the head line), and
  a window that has not started reads New Value ₹0, Old Cycle Premature ₹0
  and "Final Value not reported → not carried (month ends)" with ₹0. The
  rupees of every head on it are right.
  Read from the released code, not tried in a browser.

**Diamond (% of diamond sale value):** < target→0.25% · 50%→0.50% · 100%→1%
- **+0.50%** extra if tag < 40000
- if store total sale achievement < 80% → one slab down

**Antique (% of antique sale value):** < target→0.10% · 50%→0.20% · 100%→0.35% · 150%→0.50%
- **+0.25%** extra (each tier) if tag < 40000
- if store total sale achievement < 80% → one slab down

**Kitty collection (flat ₹):** 90%→1000 · 100%→1500

**October 2026 plan (owner 9-Oct-2026, OWNER_DECISIONS batch 27):** the owner's
plan for October 2026 needed two things the engine could not do. Both were
added as options that are **saved per month** on Set RSO Incentive, and both
default to the old behaviour: a month that does not choose them is worked out
exactly as before. The ladders and rules above stay as history and as the
built-in template. No ladder, %, amount or choice below is a constant in the
code; each is typed for the month and stored. The owner answered more
questions the same afternoon (batch 27, second round), and this block gives
the rules after both rounds: where the second round changed a rule, the text
says "second round". One second-round rule is not about the two options and
reaches every month, older ones included: which months count as having a
saved plan, and that Finalize needs one (the sub-block before "Tag bonus
wording" below). A third round followed on the morning of 10-Oct-2026: what
the Kitty on bill share is measured against became a choice saved with the
month's rule ("Bill value from" under "Kitty on bill" below; the text says
"third round"). A fourth round followed at midday on 10-Oct-2026: which bill
earns the Kitty on bill amount was redefined ("Kitty on bill by upsell"
below; the text says "fourth round"). A fifth round followed that afternoon:
the same upsell rule is now entered, stored, tested and shown as an upsell %,
and a bill is one showroom code + bill number ("Kitty on bill by upsell %:
the rules as they are now" below; the text says "fifth round"). Status when
this block was last changed (10-Oct-2026, late afternoon): the rules of the
two 9-Oct rounds were published by the owner on the evening of 9-Oct-2026
(commit `86e945a`). The third round was committed and pushed by the owner at
about midday on 10-Oct-2026 (commit `5c6769d`); its local checks are recorded
in the implementation log (entry of 10 October 2026). The fourth round was
committed by the owner as `faca49e` and pushed at about 15:00 IST the same
day; its local checks are in the implementation log (entry of 10 October
2026, afternoon). The fifth round is implemented and not published. It was
tested locally on synthetic rows only, and its results are the lead's to
record in the implementation log (entry of 10 October 2026, late afternoon).
Nothing here was checked on real data by a query: the only real figures seen
are two printed invoices and one row of the sales report (batch 27, third
round) and ten rows of the Payment-Wise Collection report (fourth round), all
sent by the owner. The fifth round saw no new real figure.

*The plan's ladders (values typed for October 2026):*
- **Kitty** (slab on gross achievement %, paid on net, as before):
  below target→3% · 100%→5% · 175%→8.5% · 300%→10%
  - Kitty below 80% of the store Kitty target → one slab down; 100% → one slab up
  - collection target below 75% → one slab down; 90% → one slab up
  - negative Kitty → flat 10% deduction (16-Oct-2026: the owner replaced
    this with "No cut, carry to next cycle" from the moment October is
    saved on it; later the same day that basis became "Carry to next
    cycle, cut on last", where the 10% cuts only the last cycle's negative
    Final Value; see "Kitty — Carry to next cycle, cut on last" above)
- **Diamond** (% of the RSO's own diamond sale; slab picked by **showroom share**):
  flat→0.25% · 9%→0.40% · 10%→0.80% · 11%→1% · 12%→1.25%
  - **+0.50%** extra on tag numbers up to 70000, tag 70000 included, on every
    slab: "From slab number" 1 (owner, second round)
  - store total sale below 80% of its target → one slab down
- **Antique** (% of the RSO's own antique sale; slab picked by **showroom share**):
  flat→0.10% · 27%→0.20% · 28.5%→0.35% · 30%→0.50% · 33%→0.60%
  - **+0.25%** extra on tag numbers up to 70000, tag 70000 included, on every
    slab: "From slab number" 1 (owner, second round)
  - store total sale below 80% of its target → one slab down
- **Kitty on bill** (flat ₹ per qualifying sale bill): Gold Plain ₹25 ·
  Antique ₹50 · Diamond ₹100, when the Kitty on the bill is 50% of the bill
  value or more; the bill's amount is shared equally between the RSOs who
  sold on it (owner, second round); what the bill value is measured on is
  the month's "Bill value from", MRP with tax or final sale price with tax
  (owner, third round)
  - **Fourth round (owner 10-Oct-2026 midday):** which bill qualifies was
    redefined. A rule saved on the form of this round pays when the bill's
    invoice amount is at least 2 times the SLS amount paid on it ("Kitty on
    bill by upsell" below). "50% of the bill value" and "Bill value from"
    stay only for a rule saved before that, until a Super admin saves it
    again. The three amounts and the equal sharing are unchanged.
  - **Fifth round (owner 10-Oct-2026 afternoon):** the same rule in the
    owner's formula. A rule saved on the form of this round pays when the
    bill's upsell, (Invoice_Amt − SLS) ÷ Invoice_Amt, is 50% or more. At 50%
    those are the bills that "at least 2 times" pays. A bill is one showroom
    code + bill number ("Kitty on bill by upsell %" below).
- **The flat Kitty collection incentive stops from October 2026** (owner,
  second round). It is not in the plan. Nothing in the code decides this: its
  two slab rows (90%→1000 · 100%→1500) are removed when the October plan is
  saved, and a plan with no Collection slab row has no Collection head. While
  those rows are saved it keeps paying. Each RSO's collection target stays,
  because the Kitty gates above read it.

**"Slab picked by" (Diamond and Antique only):** per month and per head,
`targets.incentive_slabs.basis` says what the slab threshold is measured on.
- `own_target` (**default**, and every month before October 2026) — the RSO's
  own category sale ÷ the RSO's own head target × 100. Unchanged.
- `showroom_share` — the **showroom's** category sale ÷ the showroom's **total**
  sale × 100. Both are actual sales of the whole calendar month, not targets:
  the store figures the gates already read (`storeAchievement`,
  `COALESCE(SUM(finalsalepricewithtax), 0)` per showroom). No extra query. The
  RSO's own Diamond / Antique target plays no part in the slab.
  - **Which showroom:** the showroom(s) the store gates use for that RSO. That
    is the showroom where the RSO sold the most that month (else the RSO's
    showroom on record), or, for an RSO who sold in two or more showrooms, all
    of them pooled: Σ category sale ÷ Σ total sale. A showroom whose total
    sale is 0 or less is left out of both sides.
  - **Exact at a threshold:** the share is worked out on whole paise and
    multiplied first: `round(Σ category sale × 100) × 100 ÷ round(Σ total sale × 100)`,
    with no further rounding. ₹28,50,000 of ₹1,00,00,000 is exactly 28.5 and
    reaches the 28.5% slab; a plain division gives 28.499999999999996.
  - **No share:** when the showroom(s) have no sale, or the RSO has no
    showroom on record, the share is unknown. The slab is then picked with 0
    (only a ≥0% slab applies) and the payout says "showroom share not
    available (no showroom sale)". A negative share counts as 0.
  - **After the pick, nothing differs from the old basis:** a slab is reached
    when share ≥ its threshold; gates apply only when a slab was reached, the
    strongest single rule per side, clamped to the ladder; the slab % is paid
    on the RSO's **own** category sale less special-tag sale (never below 0);
    the tag bonus applies when the paid slab number is at or above its "From
    slab number".
  - The payout shows the share cut to 2 decimals, never rounded up: 8.99 never
    reads as 9 beside a 9% slab.
  - Example (Diamond ladder above, tag bonus from slab 1): showroom total sale
    ₹1,00,00,000 and showroom diamond sale ₹10,40,000 → share 10.40% → slab 3,
    0.80%. The RSO's own diamond sale is ₹4,00,000, of which ₹1,00,000 is on
    tag numbers up to 70000 → slab ₹3,200 + tag bonus ₹500 = **₹3,700**. If the
    store's total sale is below 80% of its target, the slab drops one: 0.40% →
    ₹1,600 + ₹500 = **₹2,100**.

**Kitty on bill:** the month's rule is stored whole in
`targets.incentive_settings.kitty_bill`. No rule saved, or a rule that is Off,
means no such head and no extra read.
- **Two methods (owner 10-Oct-2026 midday, fourth round of batch 27):** which
  bill qualifies was redefined, and the stored rule says which method it is
  on.
  - A rule that names `method: "sls_upsell"` is **by upsell**: the bill's
    invoice amount is at least the rule's `min_multiple` times the SLS amount
    paid on it, both read from the Payment-Wise Collection data. It is
    described under "Kitty on bill by upsell" below, and it is the only
    method the form of Set RSO Incentive offers now.
  - A rule stored **without** `method` is on the **discount share**, the
    method released on 9 and 10-Oct-2026: Kitty (SLS discount + Draw
    discount) at the rule's share of the bill value or more. Every rule
    saved before the fourth round is such a rule. It is read, checked,
    compared, paid and shown exactly as before until a Super admin saves the
    rule again. Nothing is migrated, so a release moves no saved month.
  - The bullets that follow, down to "A failed read is never ₹0", describe
    the **discount share**. Three of them hold on both methods as they stand:
    "Which amount", "Who gets it" with its rounding, and "Split bills".
  - **Fifth round (owner 10-Oct-2026 afternoon):** a rule by upsell now has
    two stored forms, so a stored rule is one of **three shapes**: the
    discount share, by upsell as a multiple (`min_multiple`, saved by the
    fourth-round release) and by upsell % (`min_upsell_pct`, saved from the
    fifth round on). "The three stored shapes" under "Kitty on bill by upsell
    %" below says how each is told and read. The form now offers only the
    upsell %. What this bullet says of a rule without `method` stands.
- **A bill** = every sale line in `sales.transactions` with the same showroom
  and `invno`, with `sale_date` in the month. The showroom is `_branch_id`, or
  the trimmed upper-case `code` where a line has no branch. Lines with a blank
  `invno` are not a bill and take no part.
- **Per line:** value = what the line counts for on the month's "Bill value
  from" (third round, the next bullet). On the final sale price that is
  `finalsalepricewithtax`, as it was for every rule saved before 10-Oct-2026.
  Kitty amount = `slsdisc` + `drawdisc` (SLS discount + Draw discount), each
  taken without its sign, on either choice. A blank is 0. A return line
  (`qty < 0`) counts negative on both, whichever sign the source gave it.
- **"Bill value from" (owner 10-Oct-2026, third round of batch 27):** what
  the month's "Min Kitty share %" is a share of is saved with the rule, as its
  key `base`. Like the rest of the rule it is per month and a Super admin's
  alone. (Fourth round: the edit form no longer offers this field or "Min
  Kitty share %". This bullet stands for a rule that is stored on the
  discount share. Its "Pre-fill" line is replaced: see "On Set RSO Incentive"
  under "Kitty on bill by upsell".)
  - `mrp_with_tax` — the bill's **MRP with tax**: the price before discounts
    (the sales report's column MRPWITHTAX, `sales.transactions.mrpwithtax`).
    On the screen: "MRP with tax".
  - `final_price_with_tax` — the bill's **final sale price with tax**: what
    is left after the discounts (the report's FINALSALEPRICEWITHTAX,
    `finalsalepricewithtax`). On the screen: "Final price with tax".
  - **A stored rule without the key is `final_price_with_tax`.** That is how
    every rule saved before 10-Oct-2026 has been paid. Nothing is migrated:
    the key is written the next time the rule is saved, and a rule sent
    without it is stored with `final_price_with_tax`. So a release moves no
    saved month: a month goes onto MRP only when a Super admin chooses "MRP
    with tax" and saves.
  - **Pre-fill:** for a month with no rule at all, the Super admin's screen
    pre-fills "MRP with tax" (the owner's "MRPWITHTAX kar do") with the rule
    Off. It is a pre-fill only; the payout never reads it.
  - **Why the choice matters:** the final sale price is the MRP less the
    discount. Against it a discount of one third of the MRP is already 50%,
    and the owner's draw bill (Draw discount ₹70,000, MRP with tax
    ₹80,335.85, final sale price with tax ₹10,336) reads 677%. Against the
    MRP it reads 87%, and the discount must really be half.
  - **Line value on `final_price_with_tax`**, and on a rule without the key:
    `CASE WHEN qty < 0 THEN -ABS(COALESCE(finalsalepricewithtax, 0)) ELSE COALESCE(finalsalepricewithtax, 0) END`.
    The statement the bill reader sends is then the one released on
    9-Oct-2026, character for character, whatever `mrpwithtax` holds.
  - **Line value on `mrp_with_tax`:** the greater of the two magnitudes of
    the line's `mrpwithtax` and `finalsalepricewithtax` (a blank is 0),
    counted in the direction the line counts on the final sale price: against
    the bill when the line is a return (`qty < 0`) or its price is negative,
    for the bill otherwise:
    `(CASE WHEN qty < 0 OR COALESCE(finalsalepricewithtax, 0) < 0 OR (COALESCE(finalsalepricewithtax, 0) = 0 AND COALESCE(mrpwithtax, 0) < 0) THEN -1 ELSE 1 END) * GREATEST(ABS(COALESCE(mrpwithtax, 0)), ABS(COALESCE(finalsalepricewithtax, 0)))`.
    So a line with no MRP (blank or 0) counts exactly what it counts on the
    final sale price, sign included, and a return counts negative whichever
    sign the source gave it. (Builder's guard, batch 27 B15: MRP with tax is
    the price before discounts, so one that is missing, 0 or below the final
    sale price is a gap in the data; read as it stands it would shrink the
    bill and let it qualify too easily. On a normal line the guard changes
    nothing.)
  - **Only the line value differs between the two.** Everything read off it
    follows the choice: the bill value (Σ line value), the qualifying test
    below, the share shown (`share_pct`: Kitty amount × 100 ÷ bill value, cut
    to 2 decimals), which main categories are on the bill (net value above 0)
    and who its sellers are (line values adding up to more than 0). So on MRP
    a piece whose whole price went into the discount (final sale price 0) has
    a value, its category and its seller; on the final sale price that bill
    has a value of 0 and cannot qualify. The Kitty amount, the mix table, the
    one amount per bill, the split between the bill's RSOs and the rounding
    are the same on both.
  - The two expressions are fixed texts in the code (`KITTY_BILL_LINE_VALUE`
    in `targets.service.js`). The reader picks one by the checked value of
    the rule; no text of the rule is ever placed into SQL.
- **Bill value** = Σ line value. **Kitty amount** = Σ line Kitty amount.
- **The bill qualifies** when Kitty amount > 0, bill value > 0, and
  Kitty amount × 100 ≥ bill value × the month's "Min Kitty share %". The
  comparison is made in SQL on exact (NUMERIC) values, so a bill at exactly
  the share qualifies: ₹12,345.67 of ₹24,691.34 at 50%. (Discount share
  only. By upsell, fourth round, the test is on the bill's invoice amount and
  the SLS amount paid on it: see "The test" under "Kitty on bill by upsell".)
- **Owner's example at 50%:** a ₹1,00,000 bill with Gold Plain ₹20,000,
  Diamond ₹40,000 and Antique ₹40,000. SLS ₹1,000 + Draw ₹5,000 = ₹6,000 → no.
  SLS ₹1,000 + Draw ₹60,000 = ₹61,000 → yes. (Given on the final sale price.
  On "MRP with tax", third round, the same bill is measured against its MRP,
  which is higher by the discount, so it needs more Kitty to qualify.) (It
  is the owner's example of 9-Oct-2026, for the discount share. The owner's
  example of the fourth round, an SLS of 50,000 on a bill of 1,00,000 or
  more, is under "Kitty on bill by upsell".)
- **The two choices on the same bills (third round).** Rule On, 50%, ₹25 /
  ₹50 / ₹100, the October table, one RSO. Each line is given as MRP with tax
  / final sale price with tax, then its discounts. The first two are the two
  real bills the owner sent on 10-Oct-2026 (each is one 22-KT finger ring,
  taken as Gold Plain here; their category in the sales data was not seen);
  the rest are worked examples with made-up figures (the acceptance examples
  of this round).

  | Bill | On `mrp_with_tax`: bill value · Kitty · share | On `final_price_with_tax`: bill value · share |
  |---|---|---|
  | The owner's draw bill (the one report row seen). Gold Plain 80,335.85 / 10,336; Draw 70,000 | 80,335.85 · 70,000 · 87.13% → qualifies, Gold Plain ₹25 | 10,336 · 677.24% → qualifies, ₹25 |
  | The owner's other bill (from the printed invoice; its MRP with tax is worked out as price 80,879 + GST 2,332). Gold Plain 83,211 / 80,061; SLS 3,150 | 83,211 · 3,150 · 3.78% → no | 80,061 · 3.93% → no |
  | Exactly half. Gold Plain 1,00,000 / 50,000; Draw 50,000 | 1,00,000 · 50,000 · 50.00% → qualifies, ₹25 | 50,000 · 100.00% → qualifies, ₹25 |
  | One paisa short of half. Gold Plain 1,00,000 / 50,000.01; Draw 49,999.99 | 1,00,000 · 49,999.99 · 49.99% → no | 50,000.01 · 99.99% → qualifies, ₹25 |
  | A discount of about one third. Gold Plain 91,650 / 56,650; Draw 35,000 | 91,650 · 35,000 · 38.18% → no | 56,650 · 61.78% → qualifies, ₹25 |
  | The whole price in the discount. Diamond 70,000 / 0; Draw 70,000 | 70,000 · 70,000 · 100.00% → qualifies, Diamond ₹100 | bill value 0 → cannot qualify |
  | Two lines. Gold Plain 20,000 / 20,000, no discount; Diamond 80,000 / 20,000, Draw 60,000 | 1,00,000 · 60,000 · 60.00% → qualifies, Gold Plain + Diamond → Gold Plain ₹25 | 40,000 · 150.00% → qualifies, Gold Plain ₹25 |
  | The example the owner wrote on 10-Oct-2026 (MRP taken as the final price plus the discounts). Gold Plain 17,00,000 / 10,00,000; SLS 4,00,000 + Draw 3,00,000 | 17,00,000 · 7,00,000 · 41.17% → no | 10,00,000 · 70.00% → qualifies, ₹25 |
  | A negative line with a quantity of 0 that has an MRP. Gold Plain, qty 1: 30,000 / 20,000, Draw 10,000; Gold Plain, qty 0: 8,000 / −5,000, no discount | 22,000 · 10,000 · 45.45% → no | 15,000 · 66.66% → qualifies, ₹25 |

  The two choices give the same figures where a line carries no usable MRP:
  an MRP that is blank or 0 (final 10,000, Draw 6,000: 60.00%, ₹25 on both);
  an MRP below the final sale price (5,000 / 10,000, Draw 4,000: 40.00%, no
  on both); and a negative line with a quantity of 0 and no MRP (final 20,000
  with Draw 12,000, and final −5,000: bill value 15,000, 80.00%, ₹25 on
  both). A piece sold and returned on the same bill leaves a value of 0 on
  both.
- **Which amount:** ONE amount per bill. The main categories on the bill are
  those whose net value on it is above 0: Gold Plain (`gold-plain`), Diamond
  (`diamond-jewellery`) and Antique (`pjws`). Anything else is "Others" and is
  not counted, unless the month's "Others items" setting is "Count as Gold
  Plain". The ones present make one of seven mixes, and the month's table
  "Which rate a bill gets" maps each mix to a rate:

  | Items on the bill | Paid as (October 2026) |
  |---|---|
  | Gold Plain only | Gold Plain · ₹25 |
  | Diamond only | Diamond · ₹100 |
  | Antique only | Antique · ₹50 |
  | Gold Plain + Diamond | Gold Plain · ₹25 |
  | Diamond + Antique | Diamond · ₹100 |
  | Gold Plain + Antique | Antique · ₹50 |
  | Gold Plain + Diamond + Antique | Antique · ₹50 |

  A bill with none of the three (Others items only) is paid the Gold Plain
  amount. The owner's example bill has all three, so it is paid as Antique: ₹50.
- **Who gets it (owner 9-Oct-2026, second round):** the bill's ONE amount is
  **shared equally between the RSOs who sold on it**. The bill itself is
  judged as a whole, exactly as above; only who receives the amount is split.
  - *Sellers of the bill* = the emp codes (parsed from `rsoname` as everywhere
    else) whose line values on the bill add up to more than 0, a return line
    counting negative. Lines with no emp code take no part. An emp code that
    is on the bill only for a return, or whose pieces on it all came back, is
    not a seller.
  - *RSOs of the bill* = those sellers who are on the month's RSO payout
    roster: a saved RSO salary row for the month (Set RSO Targets) whose
    holder is not on record under another role (the paid-by-role rule of
    1-Oct-2026). The roster is always the whole month's, never the viewer's
    own showroom, so what an RSO is paid does not depend on who opens the
    page. Any other seller is not counted and is paid nothing for the bill: a
    Floor Manager, an Other Staff member, an emp code with no RSO row for the
    month.
  - With n RSOs on the bill, each gets the bill's amount ÷ n. With n = 0
    nobody is paid for the bill.
  - Examples at the October amounts: two RSOs on a Gold Plain bill (₹25) get
    ₹12.50 each; five RSOs get ₹5 each (the owner's example, "25/5"); on a
    Diamond bill (₹100) sold by a Floor Manager and two RSOs, each RSO gets
    ₹50 and the Floor Manager is not counted; sold by a Floor Manager and one
    RSO, the RSO gets the full ₹100; sold only by people who are not RSOs, it
    pays nobody.
  - **Rounding:** an RSO's part of one bill is kept to the paisa. The head's
    figures add the RSO's unrounded parts and are rounded once. Three RSOs on
    a ₹25 bill get ₹8.33 each, so that bill pays ₹24.99 in all; an RSO with
    three such bills gets ₹25.00. (Builder's choice, batch 27 B8; no owner
    answer about a bill that does not divide evenly is on record.)
  - This replaces the rule built in the morning of 9-Oct-2026 and never
    released: the whole amount to the one emp code that sold the most on the
    bill.
- **Returns:** a piece returned in the same month takes its value and its
  Kitty back out of the bill; a bill returned in full earns nothing. A return
  in a later month does not take back an amount of an earlier month.
  (Discount share. By upsell, fourth round: "Returns" under "Kitty on bill by
  upsell".)
- **Split bills** are not detected (owner: ignore).
- **In the payout:** a head `kitty_bill` ("Kitty on bill") on every RSO row of
  a month whose rule is On; with no bill it reads "no qualifying bill". It is
  part of the base incentive, so the scorecard payout % scales it like every
  other head. The head carries:
  - `bills`: the qualifying bills this RSO has a part in, and `min_share_pct`;
  - `base` (third round): `"mrp_with_tax"`, right after `min_share_pct`, and
    **only** in a month whose rule is on MRP. Each list row's `bill_value` is
    then the bill's value on MRP and its `share_pct` the Kitty share of that.
    In a month on the final sale price, or whose rule has no `base`, the head
    has no such key: it is exactly the head released on 9-Oct-2026;
  - `counts`: those bills by rate (Gold Plain, Antique, Diamond); a shared
    bill counts once for each of its RSOs;
  - `amounts`: the month's amount per bill for each rate;
  - `pay`: this RSO's rupees by rate after the split, to 2 decimals, and
    `total`, all of them together;
  - `list`: one row per bill, the first 100 by date and then bill number,
    each with `rate` (the bill's full amount), `rsos` (how many RSOs share it,
    present only when more than 1) and `amount` (this RSO's part);
    `list_more` counts the bills not listed, and the head still pays every
    one of them;
  - a month **by upsell** (fourth round) has the same head with `method` and
    `min_multiple` in the place of `min_share_pct` and `base`, and other
    figures on its list rows: see "In the payout" under "Kitty on bill by
    upsell".
- **On Incentive (₹):** the head's line reads, for example, "3 bills with
  Kitty at 50% or more of the bill · Diamond 1 bill ₹100 · Antique 1 bill ₹50
  · Gold Plain 1 bill ₹12.50": the RSO's own rupees for each rate, never
  count × rate. In the Bill-wise list a shared bill says "₹25 split between
  2 RSOs" and its amount is the RSO's part. The head keeps its paise on its
  own line, in "Incentive by head" and in a showroom's split. A person's
  total, a showroom's total, the grand total and every amount in the CSV are
  in whole rupees, as before, so a part of ₹12.50 reads 13 in the file. (The
  example line is a month on the discount share. By upsell, fourth round, the
  line and the rows read differently: "On Incentive (₹)" under "Kitty on bill
  by upsell". The split wording, the paise and the whole rupees of the totals
  and the CSV are the same.)
- **Words on MRP (third round):** the pages word the head from the head. With
  `base: "mrp_with_tax"` the line reads "3 bills with Kitty at 50% or more of
  the MRP · ...", a row of the Bill-wise list reads "MRP ₹80,336 · Kitty
  ₹70,000 (87.13%) · Gold Plain → Gold Plain", and the CSV's note reads "...
  or more of the bill's MRP with tax, shared equally between the RSOs who
  sold on the bill." A head without `base` keeps the words it always had:
  "... or more of the bill", "bill ₹10,336 · Kitty ₹70,000 (677.24%) · ..."
  and "... or more of the bill value, ...".
- **On Set RSO Incentive (third round):** the field "Bill value from" follows
  "Min Kitty share %" in the card "Rule and amounts", as one ordinary cell,
  with the choices "MRP with tax" and "Final price with tax" and the help
  line "MRP: before discounts. Final: after." A Super admin
  changes it while editing; an Admin sees it as text. A rule stored without
  `base` shows "Final price with tax". The section's words follow the choice:
  "A bill earns a flat amount when Kitty (SLS + Draw discount) is 50% or more
  of the bill's MRP (with tax)." or "... of the bill's final sale price (with
  tax)."; the summary tile reads "≥ 50% of MRP" or "≥ 50% of final price".
  The help "How Kitty on bill works" names the two report columns once and
  works the owner's draw bill on both choices. (Fourth round: this was the
  form released on the morning of 10-Oct-2026. The edit form now has "Min
  bill ÷ SLS" in the place of both fields, and the help is rewritten. A rule
  that is stored on the discount share still shows these two values, its
  sentence and its tile caption, as text: see "On Set RSO Incentive" under
  "Kitty on bill by upsell".)
- **Reads:** with the rule On the payout makes one more read, of the month's
  sale lines. For a viewer who sees one showroom only, it also reads the
  month's whole RSO roster. With no rule, or the rule Off, neither is read.
  (Discount share. By upsell, fourth round, the one read takes the month's
  payment rows and its sale lines together: "Reads" under "Kitty on bill by
  upsell".)
- **A failed read is never ₹0** (batch 19): the sale lines are a required
  source (`kitty_bills`, "Kitty on bill (sale lines)"). If they cannot be
  read, the payout is refused with 409 `INCENTIVE_UNAVAILABLE`. (Discount
  share. By upsell, fourth round, the source is `kitty_bill_upsell`.)

**Kitty on bill by upsell (owner 10-Oct-2026 midday, fourth round of batch
27):** the owner redefined which bill earns the flat amount: "agar 50000 sls
value h or invoice amount 100000 ya usse jayda h to hum usko 25,50,100 wala
incenitve denge". A sale bill qualifies when its **invoice amount** is at
least the month's "Min bill ÷ SLS" times the **SLS amount paid on it**; the
owner's value is 2. It goes the opposite way to the discount share above and
looks at a different amount: the SLS *payment* in the Payment-Wise Collection
data, not the SLS and Draw *discount* columns of the sale lines. What a
qualifying bill earns, and who gets it, did not change. (Fifth round, owner
10-Oct-2026 afternoon: this block is the rule as the fourth round stored it,
by a multiple. It still describes a month whose rule is saved that way, with
one exception: the showroom key of "A bill on the payment side" and "The join
to the sale lines" was replaced for every rule by upsell. A rule saved from
the fifth round on is by upsell %; its test, its head, its words and the
form are in the next block, "Kitty on bill by upsell %: the rules as they are
now". Everything this block says about where the amounts come from, the sums
over the payment rows, the NULL rule, the sale side, a bill without sale
lines, returns, the reads and a failed read holds for both.)
- **The rule on this method.** The stored rule names `method: "sls_upsell"`
  and holds `min_multiple`, a number above 0, where a discount-share rule
  holds `min_share_pct` and `base`. Its other keys are the same: `enabled`,
  `amount_gold_plain`, `amount_antique`, `amount_diamond`, `mix` and
  `others_as`. It has no `min_share_pct` and no `base`. On the screen
  `min_multiple` is "Min bill ÷ SLS".
- **A rule stored without `method` stays on the discount share** until a
  Super admin saves the rule again. Every rule saved before the fourth round
  is such a rule. Nothing is migrated, and no release moves a saved month.
  A Super admin's form on Set RSO Incentive offers only the upsell method,
  so a Super admin's save is what moves a month ("On Set RSO Incentive"
  below). An Admin's save never moves it.
- **Where each amount comes from.** Both come from `payments.collections`,
  the rows the payments sync stores from the Payment-Wise Collection
  procedure (the report of that name on the Reports page reads the same
  procedure). The invoice amount is its column Invoice_Amt (`invoice_amt`).
  The SLS amount is its column SLS (`sls`): what was paid on the bill by SLS.
  Neither is read from the sale lines.
- **A bill on the payment side** = the payment rows of one showroom and one
  bill number whose `invoice_date` is in the month. The showroom is
  `_branch_id`, or the trimmed upper-case `code` where a row has no branch,
  the same fallback the sale lines use. The bill number is
  `BTRIM(invoice_no)`; rows with a blank one take no part. (Fifth round:
  the showroom part is replaced. The showroom is now the showroom's CODE on
  both sides: "The unique id of a bill" in the next block. The bill number
  is unchanged.)
- **The sums over the payment rows.** A bill can have more than one payment
  row. Invoice amount = `SUM(invoice_amt)`. SLS amount =
  `SUM(COALESCE(sls, 0))`. A return row counts as the data gives it. The
  bill's date is the earliest `invoice_date` of its rows.
- **A missing invoice amount (the NULL rule).** A bill with ANY payment row
  whose `invoice_amt` is NULL is left out whole. A missing figure is never
  read as 0. A blank `sls` on a row is 0: nothing was paid by SLS on that
  row.
- **The test,** made in SQL on exact (NUMERIC) values: SLS amount > 0, and
  invoice amount > 0, and invoice amount ≥ SLS amount × `min_multiple`. A
  bill with no SLS on it never qualifies, whatever its amount. A bill at
  exactly the multiple qualifies (₹1,00,000 on an SLS of ₹50,000 at 2); one
  paisa short does not (₹99,999.99). The multiple reaches the statement as a
  bound parameter; no text of the rule is placed into SQL. Two more things
  must hold on the sale side before the bill is returned, both below: it has
  a seller, and its sale value is above 0.
- **The join to the sale lines.** The payment rows say WHETHER a bill
  qualifies; its sale lines say what was sold on it and by whom. The sale
  side is the lines of `sales.transactions` with `sale_date` in the month and
  a non-blank `invno`, grouped by the same showroom key and `BTRIM(invno)`,
  and read the way the discount-share reader reads them on the final sale
  price. Line value =
  `CASE WHEN qty < 0 THEN -ABS(COALESCE(finalsalepricewithtax, 0)) ELSE COALESCE(finalsalepricewithtax, 0) END`.
  A main category is on the bill when its line values add up to more than 0,
  and a seller is an emp code whose line values add up to more than 0. The
  bill's sale value is the sum of all its line values. The two sides are
  joined on the showroom key and the bill number. `mrpwithtax`, `slsdisc` and
  `drawdisc` are not read on this method, and neither is the payment report's
  Rso_name.
  - The showroom key must be the same on both sides. A payment row with no
    `_branch_id` meets only sale lines that have none either, under the same
    code. A bill whose two sides resolved differently does not meet
    (builder's reading, batch 27 B25; no test pins that mixed case). (Fifth
    round: replaced by the owner's instruction, batch 27 D25. Such a bill now
    meets, and a PostgreSQL test asserts both directions: "The unique id of a
    bill" in the next block.)
  - The same bill number in another showroom, or in the next month, is a
    separate bill.
- **A bill without sale lines.** A bill that qualifies on its payment rows
  but has no sale line in the month, or whose lines carry no emp code with a
  value above 0, has no category and no RSO. The read does not return it: it
  pays nobody, stands in no list, and nothing counts such bills.
- **A bill on which nothing was sold.** A bill whose sale value is 0 or less
  is left out the same way: every piece on it came back in the month. The
  discount share has always left such a bill out (on the final sale price
  its bill value is this same sum, and it must be above 0). The condition was
  kept here on the review of this round and was not asked of the owner by
  itself. Without it a piece that came back on a line under another name
  than its seller's, or under none, would leave the seller on a bill with no
  category, paid at the Gold Plain rate.
- **After the read nothing differs from the discount share.** "Which
  amount" (the mix table, "Others items"), "Who gets it" (the equal split
  between the bill's RSOs on the month's whole roster, the rounding) and
  "Split bills" above apply as they stand. The head is on every RSO row of a
  month whose rule is On, and the scorecard payout % scales it.
- **Returns.** On the payment side a return counts only as a payment row of
  the same bill number gives it (the sums above). On the sale side a return
  line (`qty < 0`) counts negative. So a category or a seller whose pieces on
  the bill all came back is not on it, and a bill returned in full in the
  month has a sale value of 0 and pays nobody, whoever the return line names.
  A bill only PART of which came back is still tested and shown on its
  invoice amount, as its payment rows give it: the sale lines do not reduce
  that amount. How a return shows in the real payment rows has not been seen
  (batch 27, fourth round, still open).
- **In the payout:** the head `kitty_bill` of a month by upsell carries
  `bills`, then `method: "sls_upsell"` and `min_multiple` where the
  discount-share head carries `min_share_pct` (and `base`), then `counts`,
  `amounts`, `pay`, `total`, `list` and, only above 100 bills, `list_more`,
  each as described above. A list row carries `invno`, `showroom`, `date`,
  `bill_value` (here the invoice amount), `sls_amount`, `multiple`, `mix`,
  `paid_as`, `rate`, `rsos` (only when more than 1) and `amount`. `multiple`
  is invoice amount ÷ SLS amount cut to 2 decimals and never rounded:
  ₹1,15,179 on ₹48,000 reads 2.39. The head has no `min_share_pct` and no
  `base`, and its rows have no `kitty_amount` and no `share_pct`. The head of
  a month on the discount share is exactly the head it was.
- **On Incentive (₹):** the pages word the head from the head. With
  `method: "sls_upsell"` the line reads "3 bills at 2 times the SLS amount or
  more · Gold Plain 3 bills ₹75", and a row of the Bill-wise list reads "bill
  ₹84,930 · SLS ₹40,000 (2.12 times) · Gold Plain → Gold Plain"; a shared
  bill adds "· ₹25 split between 2 RSOs", as before. The CSV's note reads "A
  flat amount for each sale bill whose invoice amount is 2 times the SLS
  amount paid on it or more (Payment-Wise Collection), shared equally between
  the RSOs who sold on the bill." A head without `method` keeps the words it
  had, with `base` or without it. A page left open from before the release
  words an upsell month with the old words until it is reloaded; the rupees
  on it are right.
- **On Set RSO Incentive:** the edit form of the card "Rule and amounts" has
  six fields: Rule, "Min bill ÷ SLS" (help line "Invoice amount ÷ SLS paid"),
  Gold Plain bill ₹, Antique bill ₹, Diamond bill ₹ and Others items. "Min
  Kitty share %" and "Bill value from" are not in the form any more.
  - Read mode shows what is STORED. A rule by upsell reads "A bill earns a
    flat amount when its invoice amount is 2 times the SLS amount paid on it,
    or more.", and the summary tile reads "Bill ≥ 2 × SLS" under On. A rule
    still on the discount share reads exactly as before (its sentence, "Min
    Kitty share %", "Bill value from", its tile caption), under the note
    "This month's rule is still on the old method (Kitty discount as a share
    of the bill). A Super admin moves it to the new method by opening Edit
    and saving."
  - When a Super admin presses Edit on such a month, the draft becomes a rule
    by upsell: On or Off, the three amounts, the mix table and "Others items"
    are kept, and "Min bill ÷ SLS" is 2. The section counts as edited from
    that moment, and the note reads "Saving moves this month's rule to the
    new method: the bill must be at least "Min bill ÷ SLS" times the SLS
    amount paid on it." Save stores the new method; Cancel leaves the stored
    rule as it was. A Super admin's save always sends a rule by upsell, so
    any save of theirs moves such a month, also one made for another section
    of the page.
  - An Admin sees the section as text, and the draft keeps the rule exactly
    as it was loaded, on either method. An Admin's save leaves it unchanged.
  - The pre-fill of a month with no rule at all (Super admin only) is the
    upsell method: the rule Off, "Min bill ÷ SLS" 2, ₹25 / ₹50 / ₹100, the
    October table and Others not counted. It replaces the "MRP with tax"
    pre-fill of the third round. An untouched pre-fill is still saved as "no
    rule", and the payout never reads it.
  - The help "How Kitty on bill works" is rewritten for the upsell method,
    with two of the owner's rows as its example, and says that the RSOs of a
    bill come from its sale lines, "not from the report's Rso_name column".
    It explains the upsell method in every month. For a month whose stored
    rule is still on the discount share it says so in its first line while
    the section is shown as text: "This explains the new method. This month's
    rule is still on the old one (see the note above)."
- **Reads:** with the rule On and by upsell the payout makes ONE read that
  takes the month's payment rows and its sale lines together; for a viewer
  who sees one showroom only, it also reads the month's whole RSO roster, as
  before. It does not send the discount-share statement. A month on the
  discount share sends the statements it sent before and reads nothing from
  the payment rows. With no rule, or the rule Off, neither is read.
- **A failed read is never ₹0** (batch 19): the read is a required source of
  its own, `kitty_bill_upsell`, "Kitty on bill (payment-wise collection and
  sale lines)". If it fails, a missing `payments.collections` included, the
  payout is refused with 409 `INCENTIVE_UNAVAILABLE` and the message names
  the source. A stored rule whose `method` is anything but `sls_upsell`
  cannot come from a save; the payout refuses the same way rather than pay
  on a guess.
- **How recent the payment rows are is not checked.** The payout reads what
  the payments sync has stored. A bill whose payment row is not stored yet is
  simply absent, and nothing on the page says so.
- **The owner's ten rows** (showroom CHK, 2-Oct-2026, from the Payment-Wise
  Collection report; the only real figures seen for this method), at "Min
  bill ÷ SLS" 2. "Twice the SLS" and "Bill ÷ SLS" are worked out here; the
  rest is as the report showed it.

  | Invoice_No | Rso_name in the report | Invoice_Amt | SLS | Twice the SLS | Bill ÷ SLS | Result |
  |---|---|---|---|---|---|---|
  | 6851 | RENU VERMA-177 | 84,930 | 40,000 | 80,000 | 2.12 | qualifies |
  | 6874 | KABITA ROY-194 | 54,321 | 54,321 | 1,08,642 | 1.00 | no |
  | 6875 | KABITA ROY-194 | 47,554 | 47,554 | 95,108 | 1.00 | no |
  | 6877 | MONIKA MEHTA-164 | 3,85,451 | 32,000 | 64,000 | 12.04 | qualifies |
  | 6881 | RENU VERMA-177 | 62,254 | 62,254 | 1,24,508 | 1.00 | no |
  | 6887 | RENU VERMA-177 | 2,99,681 | 54,000 | 1,08,000 | 5.54 | qualifies |
  | 6892 | ASHOK KUMAR-175 | 1,15,179 | 48,000 | 96,000 | 2.39 | qualifies |
  | 6894 | RENU VERMA-177 | 1,19,284 | 16,000 | 32,000 | 7.45 | qualifies |
  | 6895 | RAHUL-159 | 1,20,522 | 1,20,000 | 2,40,000 | 1.00 | no |
  | 6911 | POONAM-158 | 82,489 | 40,000 | 80,000 | 2.06 | qualifies |

  Six of the ten qualify. What each of them earns, and for whom, is read
  from its sale lines, which were not seen. Taken the way the tests take
  them, with one Gold Plain line sold by the RSO the report names, each
  earns ₹25: RSO 177 has three bills and ₹75; RSOs 164, 175 and 158 have one
  bill and ₹25 each; RSOs 194 and 159 have a head with no bill. With "Min
  bill ÷ SLS" at 3 only 6877, 6887 and 6894 qualify.
- **More worked rows** (made-up figures, the acceptance examples of this
  round; "Min bill ÷ SLS" 2, the October amounts and table):
  - Two payment rows on one bill, ₹1,00,000 with SLS ₹40,000 and −₹30,000
    with no SLS: ₹70,000 on ₹40,000, 1.75 → no. With −₹10,000 in the place
    of −₹30,000: ₹90,000 on ₹40,000, 2.25 → qualifies.
  - No SLS on any row of the bill (0 or blank) → never.
  - A row whose `invoice_amt` is NULL → the bill is left out.
  - No sale line in the month, or sale lines with no emp code → nobody.
  - Every piece of the bill returned in the month, so that its sale lines add
    up to 0, whichever name the return line carries → nobody. A bill returned
    in part → still tested on its invoice amount as the payment rows give it.
  - Two RSOs on the bill's sale lines → ₹12.50 each (`rsos: 2`); a Floor
    Manager and one RSO → the RSO gets the full ₹25.
  - A Gold Plain line and a Diamond line → Gold Plain + Diamond in the
    October table → ₹25; a Diamond-only bill → ₹100.
  - The owner's draw bill of the third round, by the figures printed on its
    invoice: invoice amount ₹10,336, SLS paid ₹10,000 → 1.03 → no. On the
    discount share it qualified.

**Kitty on bill by upsell %: the rules as they are now (owner 10-Oct-2026
afternoon, fifth round of batch 27):** the owner restated the upsell rule as
a formula, "(Invoice_Amt − SLS) ÷ Invoice_Amt ≥ 50% → ₹25 / ₹50 / ₹100", and
added one instruction: "bill number or showroom code ko mila k ek unique id
bnana fir calculation krna kyoki chk me bhi bill number 6085 hoga to dlk me
bhi". Two things changed, and only these two. (a) The rule is entered,
stored, tested and shown as an **upsell %**: (invoice amount − SLS amount) ÷
invoice amount × 100, at the month's "Min upsell %" or more; the owner's
value is 50. (b) **A bill is one showroom CODE + bill number**, on the
payment rows and on the sale lines, and the two sides meet on that pair.
Who is paid, the equal split, the rounding, the rate table, the list of 100,
the source `kitty_bill_upsell`, "Super admin only", the saved-plan rule and
the discount share did not change. No new table, column or migration.
- **At 50% it pays the bills a multiple of 2 pays.** For an invoice amount
  above 0, (I − S) ÷ I ≥ 50% holds exactly when I ≥ 2 × S. Nobody's pay moves
  because of (a). It is the owner's formula in the owner's units: the owner
  did not recognise the rule in "Min bill ÷ SLS = 2" and "2.12 times".
- **The three stored shapes.** `targets.incentive_settings.kitty_bill` holds
  a rule in one of three shapes, told by its keys:

  | Shape | How it is told | Where it came from | How it is read |
  |---|---|---|---|
  | **A**, discount share | no `method` | saved before the fourth round | exactly as before: Kitty (SLS + Draw discount) at `min_share_pct` or more of the bill value named by `base` ("Kitty on bill" above) |
  | **B**, upsell by multiple | `method: "sls_upsell"` and NO `min_upsell_pct` (it holds `min_multiple`) | saved by the fourth-round release `faca49e` | its test, its head and its words exactly as that release has them ("Kitty on bill by upsell" above); only the unique id below is new for it |
  | **C**, upsell by % | `method: "sls_upsell"` and `min_upsell_pct` present | saved from the fifth round on | this block |

  - A stored rule stays the shape it was saved in until a Super admin saves
    the rule again. Nothing is migrated, so a release moves no saved month.
  - Shape C is exactly `enabled`, `method`, `min_upsell_pct`,
    `amount_gold_plain`, `amount_antique`, `amount_diamond`, `mix` and
    `others_as`, in that order. It carries no `min_multiple`, no
    `min_share_pct` and no `base`.
  - The key decides, not its value: a rule that holds `min_upsell_pct` is
    shape C. A rule that holds both `min_upsell_pct` and `min_multiple` (no
    release stores one) is read as shape C, and its multiple is ignored.
  - The form of Set RSO Incentive offers only shape C. Last month's rule
    travels to the next month whole, whatever its shape.
- **The test of shape C,** made in SQL on exact (NUMERIC) values:
  `sls_amount > 0 AND invoice_amount > 0 AND (invoice_amount - sls_amount) * 100 >= invoice_amount * min_upsell_pct`.
  - `invoice_amount` and `sls_amount` are the bill's sums over its payment
    rows, as in the block above: `SUM(invoice_amt)`, with the bill left out
    when any of its rows has no invoice amount, and `SUM(COALESCE(sls, 0))`.
  - `min_upsell_pct` reaches the statement as a bound parameter cast to
    numeric. It is never placed as text, and nothing is worked out of it in
    JavaScript (no "100 − the %"), because a double would move the boundary.
    The test multiplies and never divides, so a bill exactly on the % is in.
  - Exactly 50%: ₹1,00,000 on an SLS of ₹50,000 qualifies. One paisa short,
    ₹99,999.99 on ₹50,000, does not; it shows 49.99. ₹1,50,000 on an SLS of
    ₹1,00,000 is 33.3333…%: it qualifies at "Min upsell %" 33.33 and not at
    33.34.
  - A bill with more SLS than its invoice amount (₹30,000 on an SLS of
    ₹40,000) does not qualify.
  - What a list row shows is
    `TRUNC((invoice_amount - sls_amount) * 100 / invoice_amount, 2)`: cut to
    2 decimals and never rounded, so 49.99999 never reads as 50 and
    91.6980… reads 91.69.
  - Two more things must hold on the sale side before the bill is returned,
    as in the block above: it has a seller, and its sale value is above 0.
- **A bill with no SLS amount is not counted.** `sls_amount > 0` stays in
  the test. By the formula alone such a bill would read 100%; the rule is
  for bills that have an SLS amount. The owner was told this as a fact on
  10-Oct-2026 and did not object.
- **Shape B stays as released.** A month whose stored rule is shape B is
  paid by `invoice_amount >= sls_amount * min_multiple`, its head carries
  `min_multiple` and its rows `multiple`, and every screen words it as the
  fourth-round release does. Only the unique id below is new for it: one
  reader (`kittyUpsellBills`) serves B and C.
- **The unique id of a bill** (the upsell reader, shapes B and C):
  - **The showroom of a row** is
    `UPPER(BTRIM(COALESCE(b.code, <row>.code)))`, where `b` is the
    `core.branches` row of the row's `_branch_id` (a LEFT JOIN on the id).
    A row that resolved to a showroom carries that showroom's code; a row
    that did not, or whose id names no showroom, carries its own code.
  - **A bill** is that showroom + `BTRIM(<bill number>)` (`invoice_no` of a
    payment row, `invno` of a sale line), in the month. The payment side is
    grouped by the pair, the sale side is grouped by the pair, and the two
    meet where BOTH parts are equal.
  - **Three things change against the released key** (`_branch_id`, else
    the code):
    1. A payment row WITHOUT `_branch_id` and sale lines WITH it, or the
       other way round, of the same showroom and bill number are now ONE
       bill. Under the released key they did not meet, and the bill paid
       nobody.
    2. Rows of one showroom and bill number, some resolved and some not,
       are ONE bill and their amounts add up: ₹60,000 with SLS ₹40,000 and
       ₹40,000 with no SLS make ₹1,00,000 on ₹40,000, 60%. Under the
       released key they were two bills.
    3. A row with neither a resolved showroom nor a code has no showroom:
       it belongs to no bill, and two such rows no longer meet on the bill
       number alone.
  - **Unchanged:** the same bill number in two showrooms is two bills, and
    the same number in the next month is another bill. Bill 6085 of CHK
    (₹1,00,000, SLS ₹40,000, 60%) qualifies and pays its own seller; bill
    6085 of DLK (₹40,000, SLS ₹40,000, 0%) does not. Pooled on the number
    alone the two would read ₹1,40,000 on ₹80,000, 42.85%, and CHK's bill
    would not be paid.
  - A code written in another case or with spaces (` chk `) on a row that
    did not resolve is showroom CHK. A row that resolved to a showroom whose
    code in `core.branches` differs from the code written on the row (a
    showroom whose code was corrected) carries the code of `core.branches`.
  - Per bill returned: `code` is the showroom of the unique id, `invno` the
    trimmed bill number, and `branch_id` the branch id its rows carry (its
    payment rows first, else its sale lines; null when none does). The pages
    show the branch's own code for it, as before.
  - **It applies to a month on shape B from the release on, without a
    save.** Such a month's rule, head and words do not move; which rows make
    one bill does, wherever a row had not resolved. Where every row carries
    its showroom's `_branch_id`, the result is the released one, as long as
    no two showrooms have codes that differ only in letter case or outer
    spaces (`core.branches.code` is unique as it is written).
  - The discount-share reader (`kittyBills`, shape A) was not touched: the
    same statement and the same result as the released code.
- **The save (`PUT /api/targets/incentive`),** checked before anything is
  written (400 `INVALID_TARGET_INPUT`, naming the field):
  - with `method` and `min_upsell_pct` present the rule is shape C.
    `min_upsell_pct` must be a number ("minimum upsell % must be a number.";
    blank and null are refused), more than 0 ("... must be more than 0.")
    and less than 100 ("... must be less than 100."). The amounts, `mix` and
    `others_as` are checked as before. `min_multiple`, `min_share_pct` and
    `base` are neither asked for nor stored;
  - with `method` and NO `min_upsell_pct` the rule is shape B, checked and
    stored exactly as the fourth-round release does (a page loaded before
    this release sends that);
  - without `method` it is shape A, exactly as before.
  - **A page loaded before this release must not move a month back.** A rule
    sent WITH `method` but WITHOUT `min_upsell_pct`, while the month's
    effective rule (its own, else last month's when that fallback applies)
    holds `min_upsell_pct`, is refused with 422 `CONFIG_NOT_LOADED` ("Load
    the saved configuration before saving."), for every role, before the 403
    and with nothing written. The two earlier guards stay: a rule without
    `method` against an effective rule by upsell of either shape, and a rule
    without `base` against an effective rule on MRP.
  - `GET` returns the rule as it is stored, in its shape.
- **In the payout:** the head `kitty_bill` of a month on shape C carries
  `bills`, then `method: "sls_upsell"` and `min_upsell_pct`, then `counts`,
  `amounts`, `pay`, `total`, `list` and, only above 100 bills, `list_more`.
  A list row carries `invno`, `showroom`, `date`, `bill_value` (the invoice
  amount), `sls_amount`, `upsell_pct`, `mix`, `paid_as`, `rate`, `rsos`
  (only when more than 1) and `amount`. The head has no `min_multiple`, no
  `min_share_pct` and no `base`, and its rows have no `multiple`, no
  `kitty_amount` and no `share_pct`. The head of a month on shape B is
  exactly the fourth-round head, and the heads of shape A exactly the heads
  they were.
- **On Incentive (₹):** the pages word the head from the head. With
  `method: "sls_upsell"` AND `min_upsell_pct` the line reads "3 bills with
  an upsell of 50% or more · Gold Plain 3 bills ₹75", and a row of the
  Bill-wise list reads "bill ₹84,930 · SLS ₹40,000 (upsell 52.9%) · Gold
  Plain → Gold Plain"; a shared bill adds "· ₹25 split between 2 RSOs", as
  before. The % is printed as the engine sent it and is never rounded on the
  page, so 52.90 reads 52.9. The CSV's note reads "A flat amount for each
  sale bill whose upsell, (invoice amount − SLS paid) ÷ invoice amount, is
  50% or more (Payment-Wise Collection), shared equally between the RSOs who
  sold on the bill." A figure that was not sent is a word ("the set upsell
  %"), never a number made up on the page. A head with `method` and no
  `min_upsell_pct` (shape B), and every head without `method` (shape A),
  reads exactly as before. A page left open from before the release words a
  shape-C month with the fourth-round words ("... at the set multiple of the
  SLS amount or more") until it is reloaded; the rupees on it are right.
- **On Set RSO Incentive:** the edit form of the card "Rule and amounts" has
  six fields: Rule, **"Min upsell %"** (a number field; help line
  "(Invoice_Amt − SLS) ÷ Invoice_Amt"), Gold Plain bill ₹, Antique bill ₹,
  Diamond bill ₹ and Others items. "Min bill ÷ SLS" is not in the form any
  more. The page refuses a blank value ("Enter a number."), 0 or less
  ("Enter more than 0.") and 100 or more ("Enter less than 100.") on the
  field, before anything is sent.
  - **Pressing Edit turns a Super admin's draft into a shape-C rule.** On or
    Off, the three amounts, the mix table and "Others items" are always
    kept. "Min upsell %" is the stored value for a stored shape C; **50**
    for a stored shape A; for a stored shape B **50 when its `min_multiple`
    is exactly 2, and BLANK for any other multiple**, which the Super admin
    then types (nothing is converted by arithmetic); and the pre-fill's 50
    for a month with no rule. Where the stored rule is A or B the section
    counts as edited from that moment, Save stores shape C, and Cancel
    leaves the stored rule as it was. A Super admin's save always sends
    shape C, so any save of theirs moves such a month, also one made for
    another section of the page.
  - **Read mode shows what is STORED, never the draft.** Shape C reads "A
    bill earns a flat amount when its upsell, (invoice amount − SLS paid) ÷
    invoice amount, is 50% or more.", with "Min upsell %" as saved and a %
    sign, and the summary tile reads "Upsell ≥ 50%" under On. Shape B reads
    exactly what the fourth-round release shows for it (its sentence, "Min
    bill ÷ SLS", the tile "Bill ≥ 2 × SLS"), under ONE new note: "This
    month's rule is saved as a multiple of the SLS amount (bill ≥ 2 × SLS).
    A Super admin stores it as an upsell % by opening Edit and saving."
    Shape A reads exactly as before, under its note ("This month's rule is
    still on the old method (Kitty discount as a share of the bill). A Super
    admin moves it to the new method by opening Edit and saving.").
  - While a Super admin edits a month whose stored rule is A or B, the note
    reads: "Saving stores this month's rule as an upsell %: (Invoice_Amt −
    SLS) ÷ Invoice_Amt must be at least "Min upsell %"."
  - An Admin sees the section as text, and the draft keeps the rule exactly
    as it was loaded, in its shape. An Admin's save leaves it unchanged.
  - The pre-fill of a month with no rule at all (Super admin only) is shape
    C: the rule Off, "Min upsell %" 50, ₹25 / ₹50 / ₹100, the October table
    and Others not counted. It replaces the "Min bill ÷ SLS" 2 pre-fill of
    the fourth round. An untouched pre-fill is still saved as "no rule", and
    the payout never reads it.
  - The help "How Kitty on bill works" is rewritten for the upsell %: "A
    bill is one showroom + bill number, so the same number in two showrooms
    is two bills."; both amounts come from the Payment-Wise Collection
    report; the upsell % is (Invoice_Amt − SLS) ÷ Invoice_Amt; "At 50: SLS
    ₹40,000 on a bill of ₹84,930 is an upsell of ₹44,930, 52.90%, and
    qualifies; SLS ₹54,321 on a bill of ₹54,321 is 0% and does not. A bill
    with no SLS amount is not counted."; the rate comes from the sale lines
    of the same showroom and bill number. While the stored rule is A or B
    and the section is shown as text, its first line says that it explains
    the rule the form offers and that the month is still on its stored one;
    for shape B: "This explains the rule as an upsell %. This month's rule
    is still saved as a multiple of the SLS amount (see the note above)."
- **The owner's ten rows** (showroom CHK, 2-Oct-2026; the rows of the block
  above) in the owner's formula, at "Min upsell %" 50. The last three
  columns are worked out here.

  | Invoice_No | Rso_name in the report | Invoice_Amt | SLS | Upsell (Invoice − SLS) | Upsell % | Result |
  |---|---|---|---|---|---|---|
  | 6851 | RENU VERMA-177 | 84,930 | 40,000 | 44,930 | 52.90 | qualifies |
  | 6874 | KABITA ROY-194 | 54,321 | 54,321 | 0 | 0 | no |
  | 6875 | KABITA ROY-194 | 47,554 | 47,554 | 0 | 0 | no |
  | 6877 | MONIKA MEHTA-164 | 3,85,451 | 32,000 | 3,53,451 | 91.69 | qualifies |
  | 6881 | RENU VERMA-177 | 62,254 | 62,254 | 0 | 0 | no |
  | 6887 | RENU VERMA-177 | 2,99,681 | 54,000 | 2,45,681 | 81.98 | qualifies |
  | 6892 | ASHOK KUMAR-175 | 1,15,179 | 48,000 | 67,179 | 58.32 | qualifies |
  | 6894 | RENU VERMA-177 | 1,19,284 | 16,000 | 1,03,284 | 86.58 | qualifies |
  | 6895 | RAHUL-159 | 1,20,522 | 1,20,000 | 522 | 0.43 | no |
  | 6911 | POONAM-158 | 82,489 | 40,000 | 42,489 | 51.50 | qualifies |

  The same six qualify as at "Min bill ÷ SLS" 2. Taken the way the tests
  take them, with one Gold Plain line sold by the RSO the report names,
  each earns ₹25: RSO 177 has three bills and ₹75; RSOs 164, 175 and 158
  have one bill and ₹25 each; RSOs 194 and 159 have a head with no bill.
  With "Min upsell %" at 60 only 6877, 6887 and 6894 qualify. The sale
  lines of these bills were not seen.
- **More worked rows** (made-up figures, the acceptance examples of this
  round; "Min upsell %" 50, the October amounts and table):
  - Two payment rows on one bill, ₹1,00,000 with SLS ₹40,000 and −₹30,000
    with no SLS: ₹70,000 on ₹40,000, 42.85% → no. With −₹10,000 in the place
    of −₹30,000: ₹90,000 on ₹40,000, 55.55% → qualifies.
  - No SLS on any row of the bill (0 or blank) → never, whatever the
    invoice amount.
  - A row whose `invoice_amt` is NULL → the bill is left out.
  - A qualifying bill with no sale line in the month, with sale lines but
    no emp code, or whose sale lines add up to 0 or less → nobody.
  - Two RSOs on the bill's sale lines → ₹12.50 each (`rsos: 2`); a Floor
    Manager and one RSO → the RSO gets the full ₹25.
  - A Gold Plain line and a Diamond line → Gold Plain + Diamond in the
    October table → ₹25; a Diamond-only bill → ₹100.
  - The owner's draw bill of the third round: invoice amount ₹10,336, SLS
    paid ₹10,000 → 3.25% → no.
  - Sale lines with no `_branch_id` and no code, and a payment row with no
    `_branch_id` and a blank code, same bill number → they never meet.
  - A month stored on shape B at multiple 2: the ten rows give the same six
    bills, with `multiple` on the rows, and the unique-id rows behave the
    same way.
- **Bill 6802 of CHK.** The round began with the owner asking why this bill
  was not in the list. The cause is NOT known: the live data was not read,
  and the bill's report rows were not seen. Nothing in this block is a known
  fix for that bill.
- **Tested, and not tested.** The fifth round is built and was tested
  locally on synthetic rows, the owner's ten rows typed in as invented bills
  among them. NOTHING of it is verified on production data: no stored
  payment row or sale line was read, so it is not known whether any real row
  is unresolved, which is the only case where the unique id changes which
  rows make one bill. The results of the local checks are the lead's to
  record in the implementation log (entry of 10 October 2026, late
  afternoon).

**Kitty on bill is Super admin only (owner 9-Oct-2026):** only a user whose
role is exactly `super_admin` may create, change, switch on or off, or clear
the rule. An `admin` keeps every other right on Set RSO Incentive and sees
this section as text.
- An admin's save keeps the month's **effective** rule as it stands: this
  month's saved rule; else last month's, when the month has no saved config
  and that fallback applies; else none. So an admin's first save of a month
  carries last month's rule forward unchanged.
- An admin's save that carries a different rule is refused: 403
  `KITTY_BILL_SUPER_ADMIN_ONLY`, nothing written.
- The rule's `base` (third round) is part of the rule. An admin's save that
  carries a different base is refused the same way (403). An admin's save
  that returns the rule as it was loaded keeps the stored rule exactly,
  whether or not it has the key; nothing is added to it. Last month's rule
  travels to the next month with its base.
- The rule's `method` and `min_multiple` (fourth round) are part of the rule
  too. An admin's save that returns the rule as it was loaded keeps the
  stored rule exactly, on either method. Two rules are the same only when
  they are on the same method and agree on that method's figures. So an
  admin's save that carries a rule by upsell while the month's effective
  rule is on the discount share, or one with another `min_multiple`, is
  refused (403). A rule sent without `method` while the effective rule is by
  upsell is refused earlier, as a page that was not loaded (422, see "Saved
  per month" below), whoever sends it. Last month's rule travels to the next
  month whole, with its method.
- The rule's `min_upsell_pct` (fifth round) is part of the rule too. Two
  rules are the same only when they are the same SHAPE and agree on that
  shape's figures: for shape C that is `enabled`, `min_upsell_pct` (as
  numbers: 50 and "50" are one), the three amounts, the mix and `others_as`.
  A rule by upsell % never equals a rule by multiple, not even 50% against a
  multiple of 2, which pay the same bills. So an admin's save that returns
  the rule as it was loaded keeps the stored rule exactly, in every shape,
  and an admin's save that carries an upsell % while the month's effective
  rule is a multiple or a discount share, or another %, is refused (403). A
  rule sent with `method` and without `min_upsell_pct` while the effective
  rule is by upsell % is refused earlier, as a page that was not loaded
  (422, see "Saved per month" below), whoever sends it. Last month's rule
  travels to the next month whole, in its shape.
- No role was renamed or added.

**Reading the month's plan is for Super admin and Admin only (owner
9-Oct-2026, second round):** `GET /api/targets/incentive` is guarded like the
save (`allowAdmin`: `super_admin`, `admin`). Any other login is refused with
403. Until this change it answered every login that may view targets, an RSO
login included.
- The two screens that call it, Set RSO Incentive and Set RSO Targets, were
  already shown to Super admin and Admin only.
- An RSO or manager login reads the RSO payout as before, through
  `GET /api/targets/incentive-payout`: its own row, or its showroom's rows. A
  payout row still carries what explains the pay on it: the slab % paid on
  each head, and on the Kitty on bill head the month's minimum share and its
  three amounts. (Fourth round: in a month by upsell the head carries the
  month's minimum multiple in the place of the share, and each listed bill
  its invoice amount and the SLS amount paid on it. Fifth round: in a month
  saved as an upsell % the head carries the month's minimum upsell % there,
  and each listed bill its upsell % as well.)
- Not asked and not changed: the Showroom Manager / Floor Manager / Other
  Staff plan (`GET /api/targets/staff-incentive`) and the scorecard
  (`GET /api/targets/scoring`) still answer every login that may view targets.

**Saved per month, default = the old behaviour:**
- Two columns, added by `backend/db/targets-schema.sql` and by
  `ensureIncentive()`: `targets.incentive_slabs.basis` (TEXT, default
  `own_target`; written on every RSO slab row of the head, read from its
  tier-1 row) and `targets.incentive_settings.kitty_bill` (JSONB; NULL = never
  set for the month). No new table.
- The fallback is the one the rest of the config uses: this month's saved →
  last month's (its basis and rule travel with it) → the template
  (`own_target`, no rule). What "saved" means is the next block. A saved plan
  that has no slab row at all (one saved with gates only, for example) is
  read with the template ladders on `own_target`.
- A save from a page loaded before the release carries neither choice. It is
  accepted only while the month's effective values are the defaults; otherwise
  it is refused with 422 `CONFIG_NOT_LOADED`, so a showroom-share ladder or a
  saved rule is never dropped by accident.
- A change of either choice is in the audit record of the config save.
- **Third round, the rule's `base`:** no new column, no new table and no
  migration; the key is inside `kitty_bill`. The save checks it before
  anything is written: a `base` that is sent must be one of the two values
  (400 `INVALID_TARGET_INPUT`, field `base`), and a rule sent without it is
  stored with `final_price_with_tax`. `GET` returns the rule as it is stored,
  so one stored without the key comes back without it. A page loaded before
  this release does not know the option and sends the rule without `base`.
  While the month's effective rule (its own, else last month's when that
  fallback applies) is on `mrp_with_tax`, that save is refused with 422
  `CONFIG_NOT_LOADED`, for every role and with nothing written, so a month is
  never put back on the final sale price by accident. While the effective
  rule is on the final sale price, or has no key, it is accepted. A change of
  `base` is in the audit record like any other change of the rule.
- **Fourth round, the rule's `method`:** no new column, no new table and no
  migration. `method` and `min_multiple` are inside `kitty_bill`, and
  `payments.collections` is an existing table
  (`backend/db/payments-schema.sql`) that the payments sync already fills.
  The save checks the rule before anything is written (400
  `INVALID_TARGET_INPUT`, naming the field): a
  `method` that is sent must be exactly `sls_upsell`; with it `min_multiple`
  must be a number above 0, the three amounts, `mix` and `others_as` are
  checked as before, and `min_share_pct` and `base` are neither asked for
  nor stored. A rule sent WITHOUT `method` is a discount-share rule, checked
  and stored exactly as before. `GET` returns the rule as it is stored. A
  page loaded before this release does not know the method and sends the
  rule without it. While the month's effective rule (its own, else last
  month's when that fallback applies) is by upsell, that save is refused
  with 422 `CONFIG_NOT_LOADED`, for every role, before the 403 and with
  nothing written, so a month is never put back on the discount share by
  accident. A Super admin's rule by upsell moves a month off the discount
  share from either base. The rule is stored whole in the audited state, so
  a change of method, or of the multiple alone, is in the audit record.
- **Fifth round, the rule's `min_upsell_pct`:** no new column, no new table
  and no migration; nothing under `backend/db` changed. `min_upsell_pct` is
  inside `kitty_bill`, and `core.branches`, which gives a row its showroom
  code, is an existing table. The save checks the rule before anything is
  written (400 `INVALID_TARGET_INPUT`, naming the field): with `method` and
  `min_upsell_pct` the % must be a number above 0 and below 100, and
  `min_multiple`, `min_share_pct` and `base` are neither asked for nor
  stored. With `method` and no `min_upsell_pct` the rule is one by multiple,
  checked and stored exactly as the fourth-round release does. A page loaded
  before this release does not know the % and sends the rule with its
  multiple. While the month's effective rule (its own, else last month's
  when that fallback applies) is by upsell %, that save is refused with 422
  `CONFIG_NOT_LOADED`, for every role, before the 403 and with nothing
  written, so a month is never put back on a multiple by accident. Where no
  rule by upsell % is in effect it is taken as before. The rule is stored
  whole in the audited state, so a change of shape, or of the % alone, is in
  the audit record. Nothing was added for it.

**A month's plan is "saved" only when it has rows of its own, and Finalize
needs a saved plan (owner 9-Oct-2026, second round, "Dono kar do"):**
- **Saved** = the month has at least one list row of its own on Set RSO
  Incentive: an RSO slab, a tag bonus, a gate or a special tag
  (`planHasRows`). A row in `targets.incentive_settings` alone is not a plan.
  Two things leave such a row with no plan beside it: the RSO targets Excel
  import (it stores the month's Kitty Periods) and a Finalize made by the
  version released before this change (it inserted a bare row). Showroom
  Manager / Floor Manager / Other Staff slabs saved for the month do not make
  the RSO plan saved either.
- **A month that is not saved** takes the fallback of a month with nothing:
  last month's plan when last month has rows (`source: 'last_month'`), else
  the built-in template (`source: 'default'`). ONE value comes from the
  month's own settings row, when it has one: `kitty_periods_count`. It is the
  only value the import sets and the value the Kitty sync reads for that
  month, so the payout and the sync split the month the same way. Every other
  setting, every list, `slabBasis` and `kittyBill` come from the fallback.
- **A save sees it the same way** (`resolveIncentiveChoices`): an admin's
  first save of such a month carries last month's Kitty on bill rule forward,
  and a save from an old page is judged against last month's choices (the
  defaults, when last month has no plan either).
- **The payout says so.** `computeIncentive` adds a top-level `plan_source`
  (`'last_month'` or `'default'`) to a live payout only when the month's plan
  is not saved. A saved month's payout has no such key, and a finalized
  snapshot is returned as stored, without it. On Incentive (₹), RSO tab, the
  page then shows above the list: "This month's incentive plan is not saved
  yet. It is worked out on last month's plan until it is saved on Set RSO
  Incentive." (template: "... on the built-in template ..."). The RSO CSV
  carries the same sentence in its report block ("Incentive plan"). No figure
  on the page changes because of the note. On Set RSO Incentive such a month
  shows the badge "From last month" or "Template".
- **Finalize needs the saved plan.** `finalizeIncentive` (the RSO payout) is
  refused while the month's plan is not saved: 409
  `INCENTIVE_PLAN_NOT_SAVED`, "Save this month's plan on Set RSO Incentive
  before finalizing. It is still worked out on last month's plan." (template:
  "... on the built-in template."). It is refused before anything is written
  and before the month's scheme row is created. A first Finalize and a
  Re-finalize are refused alike, in any month. Finalize for Showroom Manager,
  Floor Manager and Other Staff (`finalizeStaffPayout`) is unchanged.
- **What this changed for a month that had only a settings row.** Until this
  change such a month read as saved: the built-in June-2026 ladders with no
  gates, no tag bonus, a 0% negative cut and no Kitty on bill rule. Now its
  live figures follow last month's plan, or, when last month has no plan, the
  whole template with the template's gates, tag bonuses and 10% negative cut.
  A finalized snapshot is a stored record and does not move, so "View live"
  on such a month can differ from its snapshot, and "Re-finalize" needs its
  plan saved first.
- **Special tags are not carried.** They are paid only from the month's own
  saved plan (`categorySplit` joins the special tags of the month's own
  scheme). While a month runs on last month's plan, last month's special tags
  are shown on Set RSO Incentive but are not used in the live figures; they
  are used from the moment the month's plan is saved. Older behaviour, not
  changed; batch 27 lists it for the owner.
- **A plan saved with every list empty is still not saved.** With no slab, tag
  bonus, gate or special tag row the month has no row of its own, so it goes
  on following the fallback and Finalize stays refused. Of what was just
  saved only the Kitty periods count is read; the other Kitty settings and
  the Kitty on bill rule are not. Listed for the owner in batch 27.

**Tag bonus wording (9-Oct-2026):** the tag bonus compares the numeric TAG ID
with ≤ (owner 2026-06-28); "tag < 40000" above is the plan's wording. Set RSO
Incentive now says "Tag number up to" where it said "Tag value below ₹". With
70000 typed, tag 70000 itself earns the extra. The calculation did not change.

**Undo finalize (owner 16-Oct-2026, Super admin only; OWNER_DECISIONS batch
29):** "Super Admin ko Right chaiye ki incentive finalizz hone ke baad wo
unko undu kr paye": October's Showroom Manager payout was finalized by
mistake, and a finalized month is read from its snapshot, never live again.
- **Finalize, as before.** "Finalize & Save" on Sales → Incentive (₹)
  (Admin and Super admin; `POST /api/targets/incentive-finalize`) stores one
  class's payout of the month: RSO in `targets.incentive_payouts` plus the
  stamp `finalized_at` / `finalized_by` / `grand_total` on
  `targets.incentive_settings` (`finalizeIncentive`); Showroom Manager,
  Floor Manager and Other Staff in `targets.staff_payouts` plus one
  `targets.staff_payout_runs` row per class (`finalizeStaffPayout`). From
  then on `loadIncentivePayout` / `loadStaffPayout` return the snapshot to
  every reader; only an Admin or a Super admin can read live (`?live=1`,
  "View live"), for themselves. "Re-finalize" stores a new snapshot.
- **The undo.** `POST /api/targets/incentive-unfinalize`, guarded by
  `requireRole('super_admin')` (an Admin is 403), body `{ month: 'YYYY-MM',
  staff_class?, reason }`. No `staff_class`, or `'rso'`, is the RSO class;
  any other value must be one of `STAFF_CLASSES` (`store_manager`,
  `floor_manager`, `other_staff`), so `''` is 400 "Invalid staff class.". The
  month is required (400 `INVALID_MONTH`; an undo never falls back to the
  current month). The service checks the role again (403
  `SUPER_ADMIN_ONLY`) and the reason (3–500 characters, 422
  `REASON_REQUIRED` / `REASON_TOO_LONG`, as Unlock) before any database work.
  `unfinalizeIncentive` (RSO) and `unfinalizeStaffPayout` share one helper,
  `runUnfinalize`: one transaction, under the advisory lock its class's
  finalize takes (`targets.rso_payout` / `targets.staff_payout:<class>`),
  the snapshot read as audited with its rows locked
  (`readRsoPayoutState` / `readStaffPayoutState`).
  - **Not finalized** (no stamp, or no month row at all) → 409
    `NOT_FINALIZED`, "This month's Showroom Manager incentive is not
    finalized; there is nothing to undo." (class words RSO / Showroom Manager
    / Floor Manager / Other Staff); nothing written, and no month row is
    created. RSO counts as finalized exactly when `finalized_at` is set,
    which is what `loadIncentivePayout` reads.
  - **Staff class:** that class's `staff_payouts` rows and its
    `staff_payout_runs` row are deleted; the other classes keep theirs.
  - **RSO:** the month's `incentive_payouts` rows are deleted and
    `finalized_at`, `finalized_by`, `grand_total` set to NULL. The
    `incentive_settings` row stays: it holds the month's plan. A month
    without a plan of its own (Finalize would refuse it again,
    `INCENTIVE_PLAN_NOT_SAVED`) is refused with 409
    `INCENTIVE_PLAN_NOT_SAVED` before anything is removed: "Save this month's plan on Set RSO Incentive before undoing its finalize: without its own plan the month could not be finalized again. Nothing was changed: the month stays finalized."
  - **Untouched:** the other classes of the month, its targets, plan, scores
    and lock. Finalize does not look at the month lock, so the undo does not
    either; a locked month stays locked. No dashboard cache is cleared
    (finalize clears none; the payout read is not cached).
  - **Reply:** `{ unfinalized: true, staff_class, count, grandTotal }`, the
    row count and stored grand total of the removed snapshot (all
    showrooms).
- **Audit.** One `audit.entity_change_events` row, entity `incentive_config`
  (the month's scheme id), the new action **`unfinalize`**, source_ref
  `POST /api/targets/incentive-unfinalize`, the reason. `before_state` is the
  whole removed snapshot (`part: 'staff_payout_snapshot'` with
  `staff_class`, or `'rso_payout_snapshot'`; `run` and every `payouts` row);
  `after_state` has `run: null, payouts: []`. `unfinalize` is in
  `ENTITY_ACTIONS` and in the action CHECK of
  `migrations/2026_09_20_entity_change_events.sql`, which `migrate.js`
  re-applies on every run (the file drops and re-adds the CHECK). Until it
  is re-run, the CHECK refuses the row (23514 on
  `entity_change_events_action_check`, caught by `OUTDATED_LIST_CHECKS`), the
  undo rolls back and answers 409 `ENTITY_AUDIT_NOT_CONFIGURED`, "Undo
  finalize needs the database update of this release, which has not been
  applied yet. Nothing was changed: the month stays finalized."
- **After the undo** the class reads live for every role that can see it,
  exactly as before its first finalize, with today's data and roles. The
  next finalize is a first one: the audit before-state has `run: null`, and
  for RSO `previousGrandTotal` is null and `grandTotalChanged` false. The
  RSO finalize still needs the month's saved plan (above).
- **Screen.** On Incentive (₹), for a Super admin on a finalized snapshot
  (not on "View live"), the ghost button "Undo finalize" right after "View
  live" (`#payout-more-actions`; behind "More actions" on a phone), on every
  tab. It opens `ConfirmWithReasonDialog` (tone danger): "Undo finalize —
  Showroom Manager incentive, Oct 2026?", "The saved Showroom Manager
  snapshot for Oct 2026 (N managers, ₹total) is removed. Everyone sees the
  live figures again until it is finalized again. The removed snapshot stays
  in the Change history on Set Staff Incentive." (Set RSO Incentive for RSO;
  `payoutUndoFinalizeText`), "Reason (required)", confirm "Undo finalize".
  Success: toast "Finalize undone — Showroom Manager incentive for Oct 2026
  is live again.", the payout is read again live, focus on "Finalize &
  Save". A 422 stays on the reason field; any other refusal shows in the
  failure line where Finalize failures show, and 409 `NOT_FINALIZED` also
  reads the payout again. The Super admin's snapshot note ends "“Undo
  finalize” removes this snapshot, so the month is worked out live again for
  everyone until it is finalized again."
- **Change history** (Set Staff Incentive and Set RSO Incentive, both on the
  month's `incentive_config`) shows the action as "Finalize undone"
  (`historyAction`; every other action still reads as stored), the summary
  "Removed: run, payouts", and each removed row with its total.
- **Going back to older code after an undo:** the undone class stays live
  (its rows are gone) and the older history prints `unfinalize`. Re-running
  an older `2026_09_20_entity_change_events.sql` fails on the stored
  `unfinalize` row and `npm run migrate` stops there.
- Status (16-Oct-2026): built and tested locally on synthetic rows only
  (PostgreSQL parts on PGlite), then committed and published by the owner
  with the carry basis as `cd23813`; how it ran on the live system is not
  recorded here.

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
- **FINALIZE / UNDO a payout month:** Finalize & Save and Re-finalize → admin/super_admin · **Undo finalize → super_admin only** (owner 16-Oct-2026; an admin is 403 and sees no button; §5c, "Undo finalize").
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
- **Paid by role (owner, 1-Oct-2026):** until a month is finalized, its payout follows each person's role as it is now (`currentRoles`). The owner's rule: "finalize karne se pehle pehle hona chahiye, finalize ke baad hua to change nahi hoga". A finalized month is a frozen snapshot that a later role change never touches; only an admin's Re-finalize recomputes it, with the roles of that moment (16-Oct-2026: or a Super admin's "Undo finalize" removes the class's snapshot, and the month follows today's roles again until it is finalized again; §5c, "Undo finalize"). A saved RSO target counts only for an RSO (`role='user'`). A key with no login and no staff record is an imported RSO and still counts. Anyone else leaves the RSO side, target and all. They are left off the RSO payout, RSO dashboard and scoring, and the payout lists them in `not_rso`. Set RSO Targets no longer shows them, and Copy last month does not copy their RSO salary or targets. The Showroom Manager, Floor Manager and Other Staff rosters read today's `hr.employees` and `hr.staff`. A **greeter** is paid as Other Staff.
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
