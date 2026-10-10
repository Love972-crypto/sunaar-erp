# Phase 3 — Scoring (RSO + SM/FM Scorecards) → Incentive Multiplier

> Status: **DESIGN (build not started)** · Spec captured **2026-06-13** from owner's
> monthly "SCORING" Excel sheets (RSO + SM/FM screenshots).
> This is **Phase 3** of [target-vs-achievement.md](target-vs-achievement.md) §6
> (the reserved placeholder at [targets-schema.sql:339](../backend/db/targets-schema.sql)).
> Builds on the existing `targets.schemes` monthly container (draft → lock,
> copy-last-month) and the existing **RSO incentive engine** `computeIncentive`
> ([targets.service.js:4634](../backend/src/services/targets.service.js)).

---

## 0. The problem (owner's words)

> *"har mahine parameter badalte hain, weightage bhi badalte hain. RSO, Showroom
> Manager aur Floor Manager ke liye hum bnate hain. Har mahine add/set kar payen.
> Iski calculation ke hisab se final incentive pay hota hai. Aur ye kis showroom
> par applicable hai kis par nahi — iska bhi dhyan."*

So **nothing can be hardcoded** — parameters, weightages, targets, applicability and
the payout slab all change month to month. They become **data inside the monthly
scheme**, edited / copied / locked exactly like Phase 1 (targets) and Phase 2 (incentive).

---

## 1. Locked decisions (owner, 2026-06-13)

| # | Decision | Choice |
|---|----------|--------|
| 1 | **Scope** | **End-to-end** — config → achievement calc → final ₹ payout |
| 2 | **Cards** | **3 fully-separate** scorecards: `rso`, `store_manager`, `floor_manager` (the screenshot's combined "SM/FM" splits into two independent cards) |
| 3 | **Applicability** | **Per-parameter, per-showroom** on/off (most granular) |
| 4 | **Achievement source** | **Hybrid** — auto where a pipeline exists, manual/Excel for the rest |
| 5 | **Formula** | Sec-1: `TargetValue₹ = BaseValue₹ × Target%`, `Ach% = YourAch₹ ÷ TargetValue₹` · Sec-2: `Ach% = YourAch ÷ Target` · both: `Score = (Ach% ÷ 100) × Weightage` · `TotalScore% = Σ Score` |
| 6 | **Overachievement** | **Uncapped** (Ach% > 100% counts fully → TotalScore% can exceed 100% → ≥125% slab reachable) |
| 7 | **Payout base** | **RSO** = existing `computeIncentive()` total × payout% · **SM/FM** = **manual base ₹** per scheme (their incentive engine is not built yet — "baaki ka banana baaki hai") |
| 8 | **Sec-2 target** | SM/FM "Total RSO × N" → method `per_rso_multiple` (N = active RSO count in that showroom). RSO card = flat number. |

---

## 2. The scorecard (from the screenshots)

Two sections, weightage total = **100**. A row with **weightage 0 + red** = that
parameter is **inactive this month** (e.g. Bill-vs-Bandhan, Gap Ratio, Kitty Upsell
are currently off). Below the two sections sits the **Incentive Slab**.

### Section 1 — Percentage-based parameters
Columns: `Parameter · Target% · Base Value (₹) · Target Value (₹) · Your Ach (₹) · Ach% · Weightage · Score`

### Section 2 — Value-based parameters
Columns: `Parameter · Target · Your Ach · Ach% · Weightage · Score`

### Incentive Slab (TotalScore% → payout%)
| Total Score % | Payout % |
|---|---|
| ≤ 90.00% | 90% |
| 91% – 100.99% | 100% |
| 101% – 124.99% | 110% |
| ≥ 125% | 120% |

`final incentive ₹ = base incentive ₹ × payout%`.

---

## 3. Parameter catalog + seed values

Seeded from the screenshots; **owner can add/remove params and edit any value each
month**. SM and FM default to the SM/FM column but are independently editable.

| # | Parameter (slug) | Sec | Measure | Source | RSO Target / w | SM-FM Target / w |
|---|------------------|:---:|---------|--------|----------------|------------------|
| 1 | Application Payment Share `application_payment_share` | 1 | % | **auto** · payments | 50% · 7.5 | 45% · 7.5 |
| 2 | Store Target `store_target` | 1 | % | **auto** · sales (store sale vs target) | 90% · 40 | 90% · 40 |
| 3 | Kitty Achievement In Value `kitty_value` | 1 | % | **auto** · kitty | 90% · 10 | 90% · 10 |
| 4 | Bill Vs Bandhan `bill_vs_bandhan` | 1 | % | manual | 30% · **0** | 30% · **0** |
| 5 | Gap Ratio % `gap_ratio` | 1 | % | manual | 19% · **0** | 18% · **0** |
| 6 | Kitty Upsell `kitty_upsell` | 1 | % | manual | 60% · **0** | 60% · **0** |
| 7 | Mystery Audit `mystery_audit` | 1 | % | manual | 75% · 15 | 75% · 15 |
| 8 | Data Fill Rate `data_fill_rate` | 1 | % | **auto** · crm | 75% · 7.5 | 70% · 7.5 |
| 9 | Reference `reference` | 2 | count | **auto** · customer_reference | 25 · 3 | RSO×22 · 3 |
| 10 | Google Review In Value `google_review_value` | 2 | count/₹ | **auto** · google_reviews | 25 · 10 | RSO×22 · 10 |
| 11 | Celebration (B'day & Anniv) `celebration` | 2 | count | **auto** · crm | 5 · 7 | RSO×3 · 7 |

Active-weightage check: `7.5+40+10+15+7.5` (Sec-1) `+ 3+10+7` (Sec-2) = **100** ✓

**Auto resolvers** (Stage B): `store_sale`→`storeAchievement`, `kitty_value`→`kittyAchievement`,
`app_payment`→payments query, `data_fill`→crm query, `reference`→customer_reference,
`google_review`→google_reviews, `celebration`→crm query. Manual params + manual base read
from `score_manual_ach` / `score_base`.

---

## 4. Calculation (the money logic)

For each **subject** under a card — RSO card → each RSO (`E:<emp_code>`); SM/FM card →
each **store** (branch), where "Total RSO" = active RSO count in that branch:

1. For each **active** param **applicable** to the subject's branch:
   - Resolve `base_value` + `your_ach` (auto resolver, or manual entry).
   - **Sec-1**: `target₹ = base × (target% / 100)` → `ach% = your_ach ÷ target₹ × 100`.
   - **Sec-2**: `target = per_rso_multiple ? rso_count × N : flat` → `ach% = your_ach ÷ target × 100`.
   - `score = (ach% / 100) × weightage`  (uncapped).
2. `TotalScore% = Σ score`.
3. `payout% =` first slab where `TotalScore% ≤ up_to_pct` (ascending), else top tier.
4. **Final ₹**:
   - RSO → `base = computeIncentive() total for that rso_key` → `final = base × payout%/100`.
     - **Kitty on bill (owner, 9-Oct-2026):** in a month whose "Kitty on bill" rule is On, the
       RSO's part of each qualifying bill's flat amount (the amount is shared equally between
       the RSOs who sold on the bill) is a head inside `base`, so the payout % scales it like
       the other heads.
   - SM/FM → `base = score_base.base_incentive` → `final = base × payout%/100`.
   - **Negative base (owner, 1-Oct-2026):** when `base < 0` (a Kitty claw-back larger than
     everything earned), `final = base`. The payout % is not applied, so the full negative
     is recovered: ₹-47 at 90% stays ₹-47, not ₹-42. The row carries
     `scoring.payout_rate_applied = false`; a snapshot finalized before this rule was scaled.
5. **RSO who moved showroom mid-month (owner, 1-Oct-2026):** an RSO who sold in two or
   more showrooms that month is scored on all of them. Store sale is pooled (sales summed
   ÷ targets summed). A manual value such as Mystery Audit is the mean of those
   showrooms. The scorecard is skipped only when it is OFF in every one of them. Every
   per-RSO source (App payment, Kitty, Data fill, Reference, Google review, Celebration)
   already adds up on the emp code.
6. **Manual numbers (owner, 1-Oct-2026):** on Set Scoring → "Manual numbers", an admin or
   super admin can type a parameter's number (its score, from 0 up to its weightage). It can
   be set for one RSO or for everyone (`*`), and for one showroom or every showroom on the
   SM/FM cards. It is meant for a parameter stopped mid-month that stays on the scorecard so
   the weightages still total 100. The typed number replaces the calculated score. A
   person's or showroom's own number beats the everyone number, and Remove brings the
   calculated number back. Stored in `targets.score_overrides` (created on demand) for that
   month only, never copied forward, and audited on the month's `scoring_config`. The payout
   shows "Manual number · calculated X". API: `GET/PUT /api/targets/score-overrides` and
   `POST /api/targets/score-overrides/clear`, all admin-only.

> **Illustrative (RSO):** Store 95% (score .95×40=38), Kitty 88% (.88×10=8.8),
> AppPay 102% (1.02×7.5=7.65), Mystery 80% (.80×15=12), DataFill 90% (.90×7.5=6.75),
> Reference 120% (1.2×3=3.6), GReview 100% (1.0×10=10), Celebration 60% (.60×7=4.2)
> → TotalScore ≈ **101%** → slab **110%** → if base incentive ₹20,000 → final **₹22,000**.

---

## 5. Applicability (per-param, per-showroom)

A matrix of **param × branch** per (scheme, staff_class). Default = **ON**; owner turns
specific cells **OFF** (e.g. Mystery Audit only at some showrooms). Stored explicitly so
copy-last-month carries it forward.

> ⚠️ **Open question (§11-A):** when a param is OFF for a branch, how is `TotalScore%`
> computed — **(a)** re-normalize the remaining weightages to 100, or **(b)** just sum the
> applicable weightages (max < 100)? **Must confirm before Stage B** (changes payouts).

---

## 6. Database — new `targets.score_*` tables

All in the **`targets`** schema (same home as Phase 1/2 — `public` stays empty,
AGENTS.md governance). Idempotent; added to `00-schemas.sql` (targets already created),
`db/migrate.js` list, and `targets-schema.sql`.

```sql
-- 1. Parameter catalog (editable; owner can add new params)
CREATE TABLE targets.score_params (
    slug         TEXT PRIMARY KEY,
    label        TEXT NOT NULL,
    section      SMALLINT NOT NULL CHECK (section IN (1,2)),
    measure_kind TEXT NOT NULL DEFAULT 'percent' CHECK (measure_kind IN ('rupee','percent','count')),
    source       TEXT NOT NULL DEFAULT 'manual'  CHECK (source IN ('auto','manual')),
    source_key   TEXT,                 -- store_sale|kitty_value|app_payment|data_fill|reference|google_review|celebration
    sort_order   INTEGER NOT NULL DEFAULT 0,
    is_active    BOOLEAN NOT NULL DEFAULT TRUE
);

-- 2. The editable monthly grid (per scheme × staff_class × param)
CREATE TABLE targets.score_cards (
    id            SERIAL PRIMARY KEY,
    scheme_id     INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
    staff_class   TEXT NOT NULL CHECK (staff_class IN ('rso','store_manager','floor_manager')),
    param_slug    TEXT NOT NULL REFERENCES targets.score_params(slug),
    target_value  NUMERIC(16,4) NOT NULL DEFAULT 0,   -- Target% (sec1) OR target / multiple (sec2)
    target_method TEXT NOT NULL DEFAULT 'pct' CHECK (target_method IN ('pct','flat','per_rso_multiple')),
    weightage     NUMERIC(8,2)  NOT NULL DEFAULT 0,
    is_active     BOOLEAN NOT NULL DEFAULT TRUE,        -- false OR weightage 0 = red/inactive
    sort_order    INTEGER NOT NULL DEFAULT 0,
    UNIQUE (scheme_id, staff_class, param_slug)
);

-- 3. Per-param per-showroom applicability
CREATE TABLE targets.score_applicability (
    scheme_id     INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
    staff_class   TEXT    NOT NULL,
    param_slug    TEXT    NOT NULL,
    branch_id     INTEGER NOT NULL REFERENCES core.branches(id),
    is_applicable BOOLEAN NOT NULL DEFAULT TRUE,
    PRIMARY KEY (scheme_id, staff_class, param_slug, branch_id)
);

-- 4. Payout slab ladder (TotalScore% → payout%)
CREATE TABLE targets.score_payout_slabs (
    id          SERIAL PRIMARY KEY,
    scheme_id   INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
    staff_class TEXT     NOT NULL,
    tier        SMALLINT NOT NULL,            -- 1..n ascending
    up_to_pct   NUMERIC(8,2),                 -- inclusive upper bound; NULL = ∞ (top tier)
    payout_pct  NUMERIC(8,2) NOT NULL,
    UNIQUE (scheme_id, staff_class, tier)
);

-- 5. Manual achievement entries (source='manual' params)
CREATE TABLE targets.score_manual_ach (
    id          SERIAL PRIMARY KEY,
    scheme_id   INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
    staff_class TEXT NOT NULL,
    param_slug  TEXT NOT NULL,
    subject_key TEXT NOT NULL,                -- 'E:<emp>' (rso) | 'B:<branch_id>' (store)
    branch_id   INTEGER,
    base_value  NUMERIC(16,2),                -- Base Value ₹ (sec-1, where used)
    your_ach    NUMERIC(16,4),                -- achieved value
    note        TEXT,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (scheme_id, staff_class, param_slug, subject_key)
);

-- 6. SM/FM manual base incentive ₹ (until their engine is built)
CREATE TABLE targets.score_base (
    id             SERIAL PRIMARY KEY,
    scheme_id      INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
    staff_class    TEXT NOT NULL,             -- store_manager | floor_manager
    subject_key    TEXT NOT NULL,
    branch_id      INTEGER,
    base_incentive NUMERIC(14,2) NOT NULL DEFAULT 0,
    UNIQUE (scheme_id, staff_class, subject_key)
);

-- 7. Finalized payout snapshot
CREATE TABLE targets.score_payouts (
    scheme_id       INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
    staff_class     TEXT NOT NULL,
    subject_key     TEXT NOT NULL,
    emp_code        TEXT,  subject_name TEXT,
    branch_id       INTEGER, branch_code TEXT,
    total_score_pct NUMERIC(8,2),
    payout_pct      NUMERIC(8,2),
    base_incentive  NUMERIC(14,2),
    final_incentive NUMERIC(14,2),
    breakdown       JSONB,
    PRIMARY KEY (scheme_id, staff_class, subject_key)
);
```

---

## 7. Backend (extend `targets.service.js` + controller + routes)

Mirror the Phase-2 incentive shape exactly:

- `getScoreConfig({ month, staff_class })` — fallback **saved → last month → default**
  (returns param catalog + cards + applicability + slabs + base).
- `saveScoreConfig({ month, staff_class, payload })` — txn delete+reinsert, admin-only,
  `assertEditable`. Validates **active weightage = 100**.
- `buildScoreTemplate` / `importScoreTemplate` — Excel template + parse (like store/rso).
- `computeScore({ month, staff_class, user })` — §4; reuses `storeAchievement`,
  `kittyAchievement`, `collectionAchievement`, `rsoAchievement`, `computeIncentive`,
  plus new resolvers for app_payment / data_fill / reference / google_review / celebration.
- `finalizeScore` + `loadScorePayout` — snapshot to `score_payouts`, role-scoped read.
- Routes under `/api/targets/score/*`; reuse existing `copy` / `lock` / `unlock`
  (scheme actions are scheme-wide, not per-table).

Permissions (same as targets): **SET** admin/super_admin · **VIEW** payout role-scoped
(admin all · BM/manager own branch · user own row).

---

## 8. Frontend

- **`web/src/pages/targets/SetScoring.jsx`** — clone of
  [SetRsoIncentive.jsx](../web/src/pages/targets/SetRsoIncentive.jsx): month picker,
  draft/locked chip, source label (saved/last-month/default), Edit / Save / Lock.
  - **Staff-class tabs**: RSO · Store Manager · Floor Manager.
  - **Section 1** & **Section 2** tables — Target, Weightage, Active toggle, auto/manual badge; live `Σ weightage = 100` indicator.
  - **Payout-slab editor** (the 90/100/110/120 ladder).
  - **Applicability grid** — params (rows) × branches (cols) checkboxes.
  - **Excel** template + import.
  - For SM/FM: a **manual base ₹** sub-section.
- Route `/targets/scoring` (admin) + Sidebar **"Set Scoring"** in the *Set Targets* group
  ([Sidebar.jsx](../web/src/components/Sidebar.jsx) line ~129, next to "Set RSO Incentive").
- **Scoring payout view** under `/sales/*` (role-scoped), like
  [RsoIncentivePayout.jsx](../web/src/pages/targets/RsoIncentivePayout.jsx) — Stage B.
- Design system: Oswald, iOS-glass, tokens only, shared components (RULEBOOK).

---

## 9. Build sequencing

| Stage | Scope | Output |
|------|-------|--------|
| **A** | DB tables + `score_params` seed + backend config CRUD (get/save/copy/lock, Excel) + **Set Scoring page** (3 cards, applicability grid, slab editor) | A usable monthly **Set Scoring** screen — review checkpoint |
| **B** | Achievement resolvers (auto + manual entry) + `computeScore` + payout slab → final ₹ (RSO × incentive, SM/FM × manual base) + finalize + **Scoring payout page** | End-to-end ₹ payout |

---

## 10. Reuse map (so the build is fast & consistent)

| Need | Reuse from |
|------|-----------|
| Monthly container, draft/lock, copy | `targets.schemes`, `copyScheme`, `setLock` |
| Config get/save pattern | `getIncentiveConfig` / `saveIncentiveConfig` ([service:1427/1809](../backend/src/services/targets.service.js)) |
| On-demand table create | `ensureIncentive` pattern ([service:1177](../backend/src/services/targets.service.js)) |
| RSO incentive base ₹ | `computeIncentive` ([service:4634](../backend/src/services/targets.service.js)) |
| Achievement helpers | `storeAchievement` / `rsoAchievement` / `collectionAchievement` / `kittyAchievement` |
| Config-editor UI | `SetRsoIncentive.jsx` |
| Excel template/import | `buildRsoTemplate` / `importRsoTemplate` + `multer` route |
| RSO identity | `rso_key = 'E:<emp_code>'`, parser regex (handles `-/_ space ,`) |

---

## 11. Open questions — confirm before Stage B

- **A. Applicability + TotalScore%** — when a param is OFF for a branch: **(a)** re-normalize
  remaining weightages to 100, or **(b)** sum only applicable weightages (max < 100)? *(affects ₹)*
- **B. App Payment Share source** — exact payments query: app-paid ₹ ÷ total payment ₹, vs the
  target%? Confirm the numerator/denominator from the payments schema.
- **C. Data Fill Rate / Celebration** — owner said **auto**; confirm the CRM source field
  (data-fill = % of customers with complete data? celebration = count of birthdays/anniversaries
  greeted vs target?).
- **D. Reference / Google Review** — count or ₹ value? ("Google Review **In Value**" suggests a ₹
  amount; Reference looks like a count.) Confirm the metric + the customer_reference / google_reviews
  field to sum.
- **E. SM/FM base incentive** — manual ₹ per **person** or per **store**? And per scheme (monthly)?
- **F. "Total RSO"** — active RSO **headcount** in the showroom that month (auto from sales/employees),
  or a manually entered number?
- **G. Slab boundary** — the sheet shows a gap (90 → 91, 100.99 → 101). Treat as
  `≤90→90 · ≤100.99→100 · ≤124.99→110 · else 120` (i.e. up_to inclusive)? Confirm.
