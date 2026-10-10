# Sunaar ERP — Handover (September 2026)

Written 20-Sep-2026; **corrected 21-Sep-2026** (section 7 rewritten, the migration count, the git position, the screenshot path and section 9 brought up to date), and **corrected again later on 21-Sep-2026**, when the full local check finished: section 7 now records a complete, green run rather than a partial one. **Corrected once more on 22-Sep-2026:** the branch `backup/2026-09-21-erp-rebuild` is now on GitHub at `88a8cc3` in a **private** repository, so **step 1's route changed — fetch and check out that branch; copying the working tree is now the fallback, not the only way.** **The deploy warning in section 6 is otherwise unchanged: `origin/main` is still the 7-Sep code, a `git pull` on `main` is still fatal, and neither a green test run nor a successful push softens any of it.** This is the final handover for the owner's four root briefs (`UNIFIED MASTER IMPLEMENTATION PROMPT.md`, `Customer 360.md`, `Stock + Norms.md`, `ERP Redesign.md`), in the shape section 25 of the master brief asks for.

---

## READ THIS FIRST — what is true today, and what is not

**Nothing has been deployed. Nothing has been reconciled against live production data.**

Every test result in this document is **LOCAL**: it ran against disposable PostgreSQL 18.6 clusters on loopback (`127.0.0.1:55432` for the earlier rounds, `127.0.0.1:55433` for the final check) with **fixture data**, never against the production database. No figure produced by this application has ever been compared with a real number from the business. Where this document says "tested locally" it means exactly that, and nothing more. Where it says "not verified", it means nobody has checked it at all.

**The full final check is now complete and green**, and two of the four items that were open here are closed by it:

1. ~~**The full final check ran only in part.**~~ **CLOSED. It ran in full on 21-Sep and every part of it passed:** the whole offline backend suite (**154 files, 1247 pass, 0 fail, 245 skip**, both guard counters 0, exit 0), all web unit tests (**549 pass, 0 fail**), `npx vite build` (**exit 0**), **80 of 80** database suites (**1144 tests, 0 fail**), each on a freshly created empty database that was dropped afterwards, and **115 of 115** browser fixtures (**0 fail, 0 skipped**). **Section 7 is the record — read it before quoting any figure.**
2. **The 15 verified gaps found on 20-Sep were fixed in another workflow.** Where the repair exists in the working tree, the code is there; the whole automated suite has now run green over it, which is real evidence, but it is still fixture evidence. No gap fix has been reconciled against live data.
3. **The owner-answer round OB-01 … OB-30 has not started as a round — with one exception.** Thirty items the owner settled in decision batches 10–14 are written up and ready. **OB-23 (customer identity and mobile linking) was built and tested locally on 21-Sep, including its last clause** — see section 9A0. The other twenty-nine are not built. The remaining new capability, as opposed to cleanup, is **OB-22 (new-vs-existing customer business)**.
4. ~~**Four browser fixtures were repaired on 20-Sep but the repair is not independently confirmed.**~~ **CLOSED.** `dashboard.browser.mjs`, `dashboard-design-qa.browser.mjs`, `dashboard-definitions.browser.mjs` and `showroom-target-table.browser.mjs` all **ran and passed** in the complete 115-fixture sweep. The repair is confirmed by a run, not by reading diffs.

Also still to do: **the cleanup check** (never run as its own round — the complete suite passing over the same code reduces the risk but is not that check), a design reviewer's comparison of the 7 final screenshots against the canvas (the screenshots themselves were captured on 21-Sep — see section 5), and the **waves 7–11, cleanup and design-QA write-ups** in `IMPLEMENTATION_LOG_2026-09-14.md`. The final check itself is now written up in that log, in `MASTER_TRACKER.md` and in `SCREEN_COVERAGE.md`.

**A complete green run is not a change of status.** Nothing moved into *Verified*. Nothing here has run against the production PostgreSQL database or the MSSQL source, and no member of staff has used any of it. Above all, **it does not make deployment routine** — read section 6 before any deploy conversation, and note that step 1 is still a blocker.

**The deploy order checklist in section 6 is the most important part of this document.** It has **19 numbered steps**. It has never been run. Step 1 is a blocker that would silently break the whole deployment if it is skipped.

---

## 1. Implementation summary and the root causes fixed

### What was built

- **81 planned work packages** (`docs/implementation/GAP_PLAN_2026-09-14.md`), plus **two added during wave 2** — W2-09 (Pearl & Platinum design tokens) and W2-10 (roster read classification and healer filters) — so **83 in total**. All are implemented and were checked by per-wave regression runs.
- Packages ran in four streams: **A-dashboards-ui**, **B-customer-crm**, **C-stock-orders**, **X-security-shared**.
- **307 cleanup and design-QA items** completed across 5 cleanup rounds and 4 design rounds against the owner-approved canvas.
- The **297-item sweep is complete** as of 20-Sep. Two items remain open, both optional by their own instruction text and both waiting on the design owner: `DESIGN-R3-G1-FU7` and `DESIGN-R3-G3-FU4`. Neither is a defect.

Per-package detail is in `docs/implementation/IMPLEMENTATION_LOG_2026-09-14.md`. **Waves 0–6 are written up; waves 7–11 are not** — that write-up was the last phase of a workflow that never ran. So there is no log entry to cite for **W7-06** (export permission policy) or **W10-02** (manual bill/Kitty link with a review queue), even though the code for both exists and is enforced. This document does not claim a log entry that was never written.

### The root causes, not the symptoms

| Root cause | What it looked like before | What was changed |
|---|---|---|
| The order cap lived only in the user interface | The button was hidden, but any direct request could order past the norm | The allowance rule `max(0, norm − stock − commitments)` is enforced in `backend/src/services/orderCapacity.rules.js` and re-asserted in the service after every locked read, for **every** role including super admin |
| "Order completed" was treated as "stock received" | Capacity could be released before the pieces existed on a shelf | Commitment is summed from commitment rows and is never filtered by order status, so a new status can never silently release capacity; a receipt releases capacity only when the pieces are both verified **and** represented in authoritative stock |
| A stock import could lose a day it can never re-fetch | The MSSQL procedure silently omits a showroom whose server is unreachable and still reports success (the N18 incident, 17–19 Aug 2026) | Completeness detection, two independent retry ladders, a heal queue, and a proof/withhold rule that refuses to certify a showroom's stock rather than guessing |
| Bill-to-customer identity was not deterministic | The same person could be one row or two, depending on the query | Identity is **showroom + customer ID** (`crm.customers UNIQUE (branch_id, cust_id)`, stored `unique_customer_id`), with an explicit, reversible, audited override table |
| An unknown amount was silently turned into zero | Totals looked complete when they were not | Null-strict sums: one unknown line makes the whole aggregate unknown and the screen says "No data". An observed signed zero is ₹0 and says so |
| Roster reads leaked closed showrooms | Closed branches appeared in rosters, counts and dropdowns | Roster reads carry `is_active = TRUE`; historical joins deliberately do not, with a comment. **The production view `core.v_active_branches` still has no filter of its own** — this is handled in the reads, not in the view |
| The access token travelled in the live-updates URL | The login token landed in server logs and browser history | A 60-second purpose-bound ticket (`POST /api/events/ticket`) replaces `?token=`; the old path stays alive for exactly one release behind `ALLOW_SSE_QUERY_TOKEN` |
| Master-data changes were unrecorded | Nobody could say who changed a staff member, a showroom or a target | `audit.entity_change_events`, append-only, and the code **refuses** a change it cannot record rather than making it silently |

### Evidence level, stated once

- **Implemented** — the code is in the working tree.
- **Tested locally** — a test asserts it, against fixture data on the disposable loopback database.
- **Checked in a browser fixture** — a `web/test/*.browser.mjs` fixture asserts it, with every `/api` call intercepted.
- **Verified in production** — **this level is empty. Nothing in this document reaches it.**

---

## 2. Module matrix

Columns: module · frontend · API / data · permissions · desktop & mobile · tests · status.

Test counts are measured in the tree on 21-Sep. Status is honest about what has and has not been checked. **No row is production-verified.**

| Module | Frontend | API / data | Permissions | Desktop / mobile | Tests | Status |
|---|---|---|---|---|---|---|
| **Auth and session** | Login, forgot password, password reset | `auth.routes.js`; `identity.admins` / `hr.employees` / `vendors.accounts` + `session_version` | All protected routes; per-account and per-network rate limits | Both | `realtimeSession.test.js`, auth suites | Implemented; tested locally. **NOT verified:** the vendor forgot-password path still hits the `password_resets` CHECK — the patch is written and unapplied |
| **Main and Sales dashboards** | `Dashboard.jsx`, Sales Overview, showroom table, drill-downs | `sales.routes.js` (39 routes, re-counted 21-Sep), `metric-dictionary` contract | Showroom-scoped; RSO sees own + "Showroom total (all RSOs)" | Both, fixtures at 8 widths | `metric-dictionary.test.mjs` 9/9 strict; 4 dashboard fixtures repaired 20-Sep | Implemented; tested locally. **NOT confirmed:** the four repaired dashboard fixtures have not been independently re-run |
| **Customer directory and Customer 360** | Directory, profile, timeline, linked bills and Kitty | `crm.routes.js` (49 routes, re-counted 21-Sep), `crm.v_customers`, `payments.v_bill_net` | Role-scoped (OQ-05/U254); contacts masked below manager | Both | `crmCustomer.postgres` **35/35** and `crmCustomer` (access) **45/45**, both on fresh disposable databases, 21-Sep | Implemented; tested locally. **Known:** purchase-based directory filters take 5.5–9.7 s on a 50k synthetic set. **In progress, unproven:** GAP-15 adds a Directory download |
| **Calling and callbacks** | Calling workspace, work queue, follow-ups | `customerWorkflow.service.js`, `crm.customer_tasks` / `customer_calls` / `customer_activity_events` | Staff can log; cancel/reassign/reopen are managers only | Both | CRM PostgreSQL checkpoint 33/33, zero skips | Implemented; tested locally. `/crm/scheme-calling` was rebuilt on 2-Oct-2026 (section 4f) and is now covered by repository fixtures (`scheme-calling-context`, `scheme-calling-celebrations`, `crm-exports`, `crm-workflows`), green in fixture mode that day. Not verified on real data |
| **CRM MIS, occasions, walk-ins** | Customer MIS, celebrations, reception visits | `receptionVisits.routes.js`, `crm.walkin_visits` / `walkin_import_batches` | Customer MIS, conversion, non-conversion, returns, link coverage: **super_admin only** | Both | `receptionVisits.test.js` | Implemented; tested locally. **Provisional:** register column meanings until the owner's sample page (U266) arrives. **In progress, unproven:** GAP-07 (the MIS export cannot finish on a real customer base) |
| **Stock and norms** | Stock Dashboard, Norms, Norm coverage, piece lists | `stock.routes.js` (30 routes), `inventory.stock_snapshots` + the stock-norm family | `STOCK_VIEW` = 6 roles without `user` | Both | Stock/vendor PostgreSQL checkpoint 32/32, zero skips | Implemented; tested locally. **NOT verified:** showroom-role readiness in the drawers (W5-03), the norm-service remap (W4-03), the "Shortage PCS" workbook rename (W5-04), and the N18 production audit (operator only). **In progress, unproven:** GAP-06 (category delete rewrites stock history) |
| **Vendor catalogue and orders** | Vendor list, catalogue, cart, order detail, exceptions, ageing, capacity review | `vendorOrder.routes.js` (55 routes), `vendorProduct.routes.js` (33) | `managerScope` = 6 staff roles; `approvalScope` = super_admin / admin / inventory; vendor router is vendor-only | Both | `orderCapacity.test` 48/48 (earlier run) | Implemented; tested locally. **Blocked:** "Mark dispatched" in What Is Sold, until that report maps the dispatched state |
| **Receipts and transfers** | Receipt record, verify, reconcile, reversal, dispositions | `stockReceipt.service.js`, `inventory.stock_receipts` + lines + reconciliations | Record = manager scope; verify/reconcile/reject/reverse/resolve = approvers; write-off = admin & super_admin only | Both | `stockReceipt` 41/41 on a fresh database (20-Sep) | Implemented; tested locally. **NOT checked in a browser:** the receipts screen does not yet show the U200 marks. **In progress, unproven:** GAP-01 (delivered pieces double-counted until a manual button) |
| **Shared shell and controls** | App shell, AppDataTable, FormDrawer, ConfirmDialog, filters | — | — | Both, 8 fixture widths | `shared-ui` fixtures in `evidence/` | Implemented; tested locally. **No accessibility claim can be made** — `axe-core` is approved (U105) but no axe runner is installed or has ever run |
| **Payments** | Payments dashboard, method views, old-gold | `payments.routes.js`, `payments.v_bill_net` (materialised) | **super_admin only** | Both | payments fixtures in `evidence/` | Implemented; tested locally |
| **Targets and incentive** | Target schemes, incentive configuration, payout, finalize | `targets.routes.js` (30 routes), `targets.service.js` | Finalize = super_admin or admin (`allowAdmin`); audited through `entityChange.service.js` | Both | Targets suites | Implemented; tested locally. **In progress, unproven:** GAP-02 (a failed scorecard read silently pays and finalizes the full unscored amount) and GAP-03 (**the payout maths has no test that asserts a single rupee figure**) |
| **Organization and activity** | Organization dashboard, admins, showrooms, staff, categories | `org.routes.js` (59 routes), `audit.entity_change_events` | Admin and above; every change fails closed without the audit table | Both | `organization-admin-concurrency` suites | Implemented; tested locally. **Live and unconsumed:** `GET /api/org/history` has no frontend client (OB-28 builds it) |
| **Reports console** | Reports console | `reports.routes.js`; MSSQL | Role-scoped | Both | — | Implemented; tested locally |
| **Daily stock ledger** | Daily Ledger screen | `stock/daily-ledger`, `analytics.daily_stock_ledger` | **super_admin only** | Both | `daily-ledger` fixtures | Implemented; tested locally. **Fixed in code, fix not applied:** the `partial` status migration has never run on production, so today a missing showroom still crashes the ledger build |
| **Training library and management** | Library, management, sessions | `training.routes.js`, `training.engagement_sessions` | Role-scoped | Both | training suites | Implemented; tested locally |
| **Exports** | Every download button | `backend/src/middleware/exportPolicy.js`, 24 datasets | **Export rights = view rights** (OQ-17), enforced server-side with the same scope, filters and masking | Both | `exportPolicy.test.js` fails when a route guard and its dataset drift | Implemented; tested locally. **By owner decision:** "+N" decimals still export as text. Total/export equivalence across all modules is still unchecked |

### Route inventory (`SCREEN_COVERAGE.md` is stale — do not quote its header)

`SCREEN_COVERAGE.md` was last written 20-Sep 08:05 and its header claims 82 route entries / 64 active pages / 61 page components. Measured against `web/src/App.jsx` today: **90 `<Route>` elements, 87 distinct paths, 67 `ProtectedRoute` wrappers, 64 lazy page imports, 22 redirects.** Three real page routes are missing from that table:

- `/stock/norm-coverage/:main` → `StockNormCoverage`
- `/crm/reception-visits` → `ReceptionVisits`
- `/vendors/capacity-review` → `CapacityReview`

**Trap:** `web/scripts/inventory-routes.mjs` rewrites that file wholesale. Re-running it deletes the hand-written `/vendors/order-exceptions` row (added by cleanup U082) and still misses the three routes above. Fix the generator before regenerating.

### Test file counts, re-measured 21-Sep

| Where | Count on 20-Sep | Count on 21-Sep |
|---|---|---|
| `backend/test/*.test.js` | 144 files | **154** files |
| of which `*.postgres.test.js` | 45 | **50** |
| `web/test/*.test.mjs` + `*.test.js` (unit) | 68 + 5 | **72 + 5** |
| `web/test/*.browser.mjs` | 109 files → 108 to run | **115** files → **115** to run. One is a baseline (`training-session-protocol-baseline.browser.mjs`), but the runner applies no baseline filter and runs it too, so **115** is the figure to quote — see section 7 |

Every count above was taken with `ls` against the tree on 21-Sep. The 20-Sep column is kept so that an older figure quoted elsewhere can be recognised rather than trusted.

---

## 3. Shared relationship map and metric definitions

### Relationship map

The full map is in **`docs/implementation/customer-360-audit.md`**, under the heading "Relationship map" — 11 rows in exactly the brief's shape: source → target · keys and grain · cardinality and scope · matching and coverage · limitations. It covers: CRM source → `crm.customers` / `v_customers`; Customer → `payments.v_bill_net`; Bill → `sales.v_transactions`; Bill → payment-mode amounts; Customer → `kitty.scheme_customer_accounts`; Customer → `crm.scheme_call_tasks` → events; Customer → `crm.customer_tasks`; Task → `crm.customer_calls` / `activity_events`; Customer → `crm.celebrations`; Showroom filter → `core.v_active_branches`.

> **One line of that document is now out of date and must not be copied forward.** It closes with "No phone/name joins … were introduced." Owner decision batch 12 **added** automatic linking across showrooms **on the mobile number alone** — a real 10-digit number starting 6–9, with junk filtered out (all-same-digit such as `9999999999`, which staff use as a placeholder, `0000000000`, straight runs like `1234567890` and `9876543210`, blank and short numbers never link). A shared family number **can** merge two people until an admin unlinks them, and Customer 360 must say the profile was linked by mobile.

For stock and orders the equivalent contracts are in **`docs/implementation/stock-order-audit.md`**: "Required capacity contract" and "Lifecycle contract".

### Metric definitions

The dictionary is **`docs/implementation/metric-dictionary.md`** (81 KB), sections A–I: A sales values and categories · B counts, tickets and shares · C periods and comparisons · D targets and achievement · E Kitty and collections · F freshness, coverage and scope · G dimensions and export context · H CRM and customer metrics · I stock metrics. Every row carries the key, its status, the formula with a `path:line` citation, the consumers (endpoint plus the exact UI and XLSX labels) and the timezone. `web/test/metric-dictionary.test.mjs` fails if a dashboard KPI, column or export column has no row; `METRIC_DICTIONARY_STRICT_LINES=1` pins the exact lines. The formulas in `docs/target-vs-achievement.md` §2, §3c, §4 and §10 Q-3 are **superseded**.

**The 12 shared rules, reproduced here because they decide what every number means:**

1. **Money basis** — the signed, tax-inclusive sum of `finalsalepricewithtax`, **never multiplied by quantity**: return lines already carry a negative price.
2. **Null-strict sums** — one unknown amount makes the whole aggregate unknown and it shows as "No data". An observed signed zero is ₹0.
3. **Bill identity** — financial year + showroom + invoice number. A blank invoice number is not a bill.
4. **Roster predicate** — every read is scoped by the roster and by each showroom's `active_since`.
5. **Showroom selection** — an empty selection means every showroom the user is authorised for. **One unknown or disallowed code denies the whole selection** and never quietly widens to the network, so an empty report can mean a bad filter rather than no sales.
6. **Role scope** — including an RSO's own "Showroom total (all RSOs)" comparison figure.
7. **One snapshot per payload** — a single `REPEATABLE READ READ ONLY` transaction, so the parts of a screen cannot disagree with each other.
8. **Completeness is "observed records"** — absence never proves a zero-sales day.
9. **Kitty is separate** — never added into Total Sales.
10. **Five disjoint category buckets** — Gold Plain, Diamond, **Antique / PJWS (one category)**, Others, Unclassified — and they add up to the total exactly.
11. **The comparison rule** — see OWNER_DECISIONS U158 and section 4 below.
12. **Missing-data vocabulary** — "No data" / "Not available" / "Target not set" / "Source not configured" / "Could not load" / "—". Missing is never shown as zero.

---

## 4. Lifecycles and the critical business decisions

### 4a. Vendor order

Nine statuses: `draft_cart`, `pending_approval`, `sent_to_vendor`, `confirmed_by_vendor`, `dispatched`, `rejected_by_vendor`, `rejected_by_approver`, `cancelled_by_manager`, `completed`. The single statement of the rule is `backend/src/services/vendorOrder.rules.js`; the service re-asserts it after every locked read, and the detail screen draws its buttons from the same rule.

| From | Action | To | Who | Effect on commitment |
|---|---|---|---|---|
| — | create cart | `draft_cart` | showroom or approver | check only — nothing reserved |
| `draft_cart` | send | `pending_approval` | showroom sender | create (idempotent) |
| `draft_cart` | send | `sent_to_vendor` | approver sender (the send **is** the approval) | create |
| `pending_approval` | approve | `sent_to_vendor` | approver | create |
| `pending_approval` | reject | `rejected_by_approver` (final) | approver | cancel unreceived |
| `draft_cart` / `pending_approval` | cancel | `cancelled_by_manager` | showroom or approver | cancel unreceived |
| `sent_to_vendor` | cancel | `cancelled_by_manager` | **approver only** | cancel unreceived |
| `sent_to_vendor` | vendor confirm | `confirmed_by_vendor` | owning vendor | retain |
| `sent_to_vendor` | vendor reject | `rejected_by_vendor` (final) | owning vendor | cancel unreceived |
| `confirmed_by_vendor` | vendor dispatch | `dispatched` | owning vendor, or approver on their behalf | retain (in transit) |
| `confirmed_by_vendor` / `dispatched` | complete | `completed` | **approver only** | retain |

Dispatch is optional — an approver may still complete a confirmed order. **Line actions are never header buttons:** cancel lines (showroom or approver while in cart or pending; approver only once sent), request a cancellation (either side, when none is pending), and decide a cancellation (approver only). The header moves only when nothing is owed on any line: `completed` if pieces were received, `cancelled_by_manager` if none were.

SLA (OQ-17, whole IST days): confirm within 2 of send, deliver within 15 of confirm, verify within 2 of arrival. Ageing buckets 0-7, 8-15, 16-30, 31-60, 61+.

**Capacity:** `allowance = max(0, norm − stock − commitments)`; `over_norm = max(0, stock + commitments − norm)`. Commitment is summed from commitment rows and **never filtered by order status**, so a new status can never silently release capacity. Refusals are distinct codes: `NORM_MISSING`, `NORM_ZERO`, `NORM_CAP_EXCEEDED`, `INVALID_QUANTITY`, `INVALID_ID`.

**Warehouse (owner rule, 1-Oct-2026):** any branch whose Sells flag is Warehouse (`core.branches.sells = FALSE`, set on the Branch page; never a hard-coded branch code: "kho hard code mt kro") orders **any quantity**. None of the capacity rules above applies to it. Its norm, whether low, high, zero or missing, makes no difference anywhere, and neither do its stock scope, allowance, over-norm or reconciliation state.

| Surface | What a warehouse sees |
|---|---|
| Order gate | No commitment rows are written for its lines. |
| Norm drawer, norm grid capacity rows, norm coverage, readiness | The marker `{ warehouse: true, uncapped: true }` and the text "No limit · warehouse". |
| Capacity Review legacy and scopes queues, Order Exceptions ("old orders to review", scope drift), vendor-product removal guard | Its orders are left out. |

What still applies to a warehouse:
- Each item is limited to the pieces its vendor has free (OQ-11).
- The branch must be active and trading.
- The norm product must be an active PCS product.

Only an explicit `FALSE` is a warehouse; `NULL` keeps every cap. Receiving a warehouse order and cancelling its lines after vendor confirmation still assume commitments. That is phase 2, not built yet. No stock receipt had been recorded for any branch as of 1-Oct-2026. Shared helpers: `WAREHOUSE_CAPACITY`, `isWarehouseBranch` and `warehouseBranchSql` in `orderCapacity.service.js`. The receipt rule U200 (a) also finds every warehouse by its flag, where it used to look one up by the code 'KHO'. A piece counts as the ordering showroom's delivery when it first arrived at any warehouse after the order was sent and then came straight from that warehouse.

### 4b. Receipt

Eight states: `recorded`, `exception`, `verified`, `reconciled`, `rejected`, `reversed`, `resolved`, `represented_in_stock`.

`recorded → exception | verified | rejected` · `exception → verified | rejected | resolved` · `verified → reconciled | reversed` · `reconciled → reversed`. `rejected`, `reversed`, `resolved` and `represented_in_stock` are final — nothing moves in or out.

Who: **record** is manager scope (showroom roles included); **verify, reconcile, reject, reverse, resolve** are approvers only; **write-off** is admin and super_admin only (OQ-10), re-checked inside the service; reusing tags from a reversed receipt needs approver approval.

Proof each move needs: the order must be in `sent_to_vendor`, `confirmed_by_vendor`, `dispatched` or `completed` (a `pending_approval` order has commitments but the vendor has never seen it); a real receipt date, not in the future; 1–100 lines; **every piece needs its own stock tag** — an untagged delivery cannot be posted to stock. **Weights are not checked at all** (owner-confirmed): received totals are recorded for review, and a blank measurement is never recorded as zero. Excess pieces beyond the order are flagged and kept unassigned, never auto-accepted. Tag identity is locked with a transaction advisory lock shared with advance-order HO receiving, so one tag cannot be attached twice.

**The central invariant:** norm 100, stock 70, obligation 20 → allowance 10. After 5 correct pieces are **both verified and represented in authoritative stock**: stock 75, obligation 15, allowance still 10. Verification alone cannot release capacity before stock reflects it.

> **GAP-01, in progress and unproven.** Until the fix lands, a delivered piece is counted **twice** — as shelf stock once the next sync sees the tag, and as still-on-order — until a head-office user opens that receipt and presses reconcile. The repair (reflecting verified receipts from the stock snapshot save, as a system actor) is in the working tree and no test has confirmed it.

### 4c. Advance-order fulfilment

Nine stages in `orders.advance_fulfilment`: `sent_to_vendor`, `confirmed_by_vendor`, `rejected_by_vendor`, `dispatched`, `received_at_ho`, `sent_to_showroom`, `received_at_showroom`, `delivered`, `cancelled`. It is a mutable workflow layered on a read-only source snapshot which it never mutates. A vendor's involvement ends when head office receives. Cancelling after dispatch **requires** a disposition — returned to vendor, kept at HO, or moved to showroom stock (OQ-11). An admin can mark an order done only with a receipt reference, and that shortcut never establishes received stock.

### 4d. CRM customer task

Stored states: `open`, `assigned`, `in_progress`, `snoozed`, `completed`, `cancelled` (the last two final). Queue views: active, overdue, due today, thank-you, needs review, all; the live-count tabs are due today, overdue, thank-you, active.

Actions: **complete** (anyone in scope, clears the claim) · **cancel** (managers only) · **start** (takes the task, stamps a 30-minute claim) · **reschedule** (new due date must be in the future) · **assign / reassign** (managers only) · **note** (changes neither state nor claim, so it is not claim-guarded) · **reopen** (managers only, from a final state, needs a new due date) · **hand over** (the assigned RSO **or** a manager, to another active member of that task's showroom, with a reason; the stored state stays `in_progress` and customer ownership never moves).

A live claim ends only with its holder, by expiry, or by an **audited** manager take-over. Writes are idempotent per request key and version-checked; history is append-only and corrections append new events rather than editing old ones. Occasion tasks refuse every action but "note" — celebration calls are logged on the Celebrations register instead.

Call logging is two steps: **reach result** (connected, no answer, busy, switched off, wrong number), then — only for "connected" — the **disposition** (Satisfied, Interested in more, Callback requested, Visiting showroom, Kitty payment promised, Issue reported, Not interested, Do not contact). Nothing is pre-selected. Admins may extend the disposition list as **data**, never as a schema change, up to 40 additions. A manual attempt may be backdated up to 24 hours, and the attempt time is stored separately from the created time. `completed_callback` closes the task and creates a new linked callback task for the same customer and assignee. **An outbound call to a do-not-contact customer is refused and nothing is written; an inbound call is still logged.** Today's work queue skips restricted customers and says how many it skipped.

### 4e. Thank-you tasks

Triggers (OQ-02): **a new purchase** and **a new Kitty account opened** — never maturity, closure or redemption. Assigned to the RSO on the bill or enrolment, due 24 hours after the event. Generation is idempotent on the source event key, so one duplicate source event makes one task.

**Go-live gate:** until the owner sets the `crm_sales_thank_you_go_live` flag with a date, every read answers "not configured" and nothing is generated. The cron only generates from the later of that date and the day the flag was applied, so a backdated date can never make it create historical tasks unpreviewed; the days in between are recorded as a gap for an admin backfill with a preview. A fully returned source bill moves a **pending** task to "needs review" with the reason — never auto-cancelled, never deleted, and a completed task is never touched. A sync outage is not a reversal.

### 4f. Scheme calling

Register statuses: `pending`, `payment_promised`, `paid_resolved`, `follow_up`, `no_answer`, `busy`, `wrong_number`, `refused`. These are now **derived** from a call result plus a customer outcome pair (OQ-15); legacy rows without the split are split in SQL. `paid_resolved` is the one outcome recordable **without** a call (a payment at the counter) and stays available for a do-not-contact customer; the contact statuses are refused for them. Appends are idempotent per request key.

**The screen since 2-Oct-2026 (owner request; OWNER_DECISIONS batch 22).** Calling staff said the screen was too complex, so it was cut down to what a caller needs. It is still one page, `/crm/scheme-calling`, for the same six roles, now with tabs:

| Tab | What it shows |
|---|---|
| **Calling list** | Only this month's open accounts that have a pending installment. There is no month filter and no installment-status filter any more. The list is in the order to call: callbacks due, not called yet, try again, call on a later date, done for this month. Filters: search, Showroom, RSO, Call status and, since 4-Oct-2026, Draw date: a calendar that marks the dates that have accounts and narrows the list, tiles and export to one draw (OWNER_DECISIONS batch 23). Four tiles: Pending accounts, Pending amount, Not called yet, Callbacks due. 50 accounts per page. |
| **Showroom-wise** | One row per showroom: pending accounts, pending amount, how many pending accounts were called this month, and "Collection (JewelDB)" for each month, newest first. A showroom name opens RSO-wise for that showroom. |
| **RSO-wise** | The same figures per RSO within a showroom. An RSO name opens the Calling list for that showroom and RSO. |
| **My summary** | What an RSO login sees instead of the two tabs above: its own figures only, never another RSO's and never a showroom total. |

Opening an account shows the **call form first**: Call result (Connected, No answer, Busy, Switched off, Wrong number, No call), then, after Connected, the customer's answer (Kitty payment promised, Callback requested, Paid / resolved, Not interested, Do not contact). Nothing is pre-selected. After a save the account closes and moves to its place in the list, so the next account to call is at the top. Under the form are the account facts, the customer's other pending accounts, earlier calls to the customer and a link to Customer 360. The "Purchases and linked records" block, the meta line, the scheme account history and the maturity amount are no longer on this screen; they are on Customer 360.

Three things a new engineer must not "fix":

- **Pending amount is a calculation:** pending installments × installment amount. It is not a JewelDB figure, the screen says "calculated", and when some accounts have no installment amount it says how many accounts it covers. Missing is never zero.
- **"Collection (JewelDB)" is `collection_value` summed per calendar month** from `collections.daily_performance`, which holds one row per day per RSO in production. A showroom's figure equals the Sales dashboard's Collection figure. An RSO's row is per showroom, so it can differ from that RSO's Achievement figure, which adds all showrooms.
- **A warehouse is never a "missing showroom"** here. It is found by the Sells flag, never by a branch code.

A link from Customer 360 or the work queue for one customer still opens the list on that customer's accounts, including accounts with nothing pending. Past months' registers stay in the database but are not selectable on the screen. New read-only endpoints: `GET /api/crm/scheme-calling/summary` (both summary tabs) and `GET /api/crm/scheme-calling/:taskId/calls` (an opened account). Since 4-Oct-2026 the list `GET /api/crm/scheme-calling` also takes `drawDate` (YYYY-MM-DD, narrows rows, total and counts) and `withDrawDates=1` (adds `drawDates`, the draw dates of the same list for the calendar). No new table and no migration. Tested with unit tests, an in-process PostgreSQL on synthetic rows and browser fixtures on invented data; **not checked on real data and not deployed**. The open owner questions are listed in OWNER_DECISIONS batch 22.

### 4g. The business decisions a new engineer must know

From `docs/implementation/OWNER_DECISIONS_2026-09-14.md`, batches 1–14.

**Batch 14 names what must NOT be "fixed" later.** An adversarial hunt checked these and they held: order-capacity maths, customer identity and linking, contact masking, roster scoping, export provenance, the Today / FTD / MTD separation, the walk-in register, and **every owner decision from OQ-01 to batch 13**. Route guards, session integrity, export policy and cross-showroom scoping all held; every permission suspicion was refuted on inspection.

**Payout- and figure-critical — changing these changes money:**

- **Role strings are payout maths. Never rename a role, and never fold roles into departments.** Approver = super_admin / admin / inventory; showroom = manager / branch_manager / floor_manager; vendor = vendor.
- Overall achievement uses the **base (first) target tier** — not the highest, not an average of showroom percentages.
- Blank target / incentive / salary inputs stay **₹0**; the editor warns and names each blank field first.
- The incentive report lists **every** showroom even at ₹0, plus an "Unassigned" row, so totals reconcile. **KHO showing ₹0 is correct, not a bug.**
- **Kitty headline = gross new Kitty value.** Collections and redemptions are shown separately and are **never** added to Total Sales. For the incentive, the slab is picked on **gross** and the payment is made on **net** (new minus pre-matured).
- **Old gold received** comes from the payments GEP mode and is never new sales.
- Only real sale bills count as bills; advance and booking payments appear under Payments only, and no invoice-to-advance link is ever guessed.
- **Month comparison:** a finished month compares with the whole previous month; a month in progress compares with the same days. **MTD stays live through today** and is labelled "includes today till HH:MM".
- **"New" customer** means the first qualifying purchase in all available data falling in the period, always labelled "new within available history" with the history start date shown. A third bucket, **"History unknown"**, exists and is never counted as new.
- Dashboard rupee amounts stay ordinary JSON numbers. In Excel exports, Vendor ID and Training Session ID are **numbers** so they sort 1, 2, 10; codes stay text.
- **RSO Diamond / Antique slab: "Slab picked by" is saved per month and per head (batch 27, 9-Oct-2026).** Either the RSO's own target % (the default, and every month before October 2026) or the **showroom's share**: the showroom's category sale ÷ its total sale. The slab % is always paid on the RSO's **own** sale. The share is worked out on whole paise so a showroom exactly on a threshold (28.5%) reaches it; do not replace it with a plain division. A month whose saved plan is on the old basis must pay exactly what it paid before.
- **Kitty on bill (batch 27).** A per-month rule: one flat amount for each sale bill whose Kitty (SLS discount + Draw discount) is the set share of the bill value or more, at the rate of the bill's item mix. **The amount is shared equally between the RSOs who sold on the bill** (owner, second round of batch 27): two RSOs on a ₹25 bill get ₹12.50 each. People on the bill who are not on that month's RSO payout, a Floor Manager for example, are not counted, and a bill with no RSO on it pays nobody. The split is worked out on the month's **whole** RSO roster, never the viewer's own showroom; do not scope that read, or a manager would see a different amount from the admin. It is inside the base incentive, so the scorecard payout % applies. The amounts, the share and the mix table are saved data, never code constants. **Only a Super admin** may create, change, switch or clear the rule; an Admin's save keeps it as it is (403 if it differs). **Fourth round of batch 27 (10-Oct-2026, midday):** which bill qualifies was redefined; see "Kitty on bill by upsell" two bullets down. The rest of this bullet stands.
- **Kitty on bill: what the share is measured against is saved with the rule (owner, third round of batch 27, 10-Oct-2026).** The rule's `base`, "Bill value from" on the screen, is `mrp_with_tax` (the bill's MRP with tax, the price before discounts) or `final_price_with_tax` (the final sale price with tax, what is left after them). **A stored rule without the key is on the final sale price**: every rule saved before 10-Oct-2026 has been paid that way and nothing is migrated, so a month moves to MRP only when a Super admin chooses it and saves; never read a missing key as MRP. **Fourth round:** this choice is part of the discount-share method only, and the edit form no longer offers it; see the next bullet.
- **Kitty on bill by upsell (owner, fourth round of batch 27, 10-Oct-2026 midday).** The owner redefined which bill qualifies: a sale bill earns its flat amount when its **invoice amount is at least the rule's `min_multiple` times the SLS amount paid on it** ("Min bill ÷ SLS" on the screen; the owner's value is 2). Both amounts are read from the Payment-Wise Collection data (`payments.collections`), and the rate and the RSOs still come from the bill's sale lines. It goes the opposite way to the discount share of the two bullets above, and it reads a payment, not a discount. The multiple is saved data like the amounts, never a code constant. **A stored rule that names no `method` is still on the discount share** and is paid exactly as before until a Super admin saves the rule again: nothing is migrated, the form of Set RSO Incentive now offers only the new method (so a Super admin's next save moves the month, and an Admin's save never does), and a missing `method` must never be read as the new one. **Fifth round of batch 27 (10-Oct-2026, afternoon):** the same rule is now stored as an upsell %, and a bill is one showroom code + bill number; see the next bullet. A rule saved with `min_multiple` keeps its test and its words until a Super admin saves it again.
- **Kitty on bill: the rule as an upsell %, and a bill is one showroom code + bill number (owner, fifth round of batch 27, 10-Oct-2026 afternoon).** The owner restated the upsell rule as a formula: a sale bill earns its flat amount when **(Invoice_Amt − SLS) ÷ Invoice_Amt is the rule's `min_upsell_pct` or more** ("Min upsell %" on the screen; the owner's value is 50). At 50% it pays exactly the bills a multiple of 2 pays, but do not fold one into the other: **a stored rule is one of three shapes, and each is read as it was saved** until a Super admin saves it again. No `method`: the discount share. `method` and no `min_upsell_pct`: by multiple (`min_multiple`), as the fourth-round release saved it. `method` and `min_upsell_pct`: by upsell %. Nothing is migrated. The form offers only the upsell %; pressing Edit fills in 50 only for a discount-share rule or a multiple of exactly 2 and leaves the field blank for any other multiple, because a multiple is never turned into a % by arithmetic. The test is made in SQL on exact figures by multiplying, `(invoice_amount - sls_amount) * 100 >= invoice_amount * min_upsell_pct`; do not move it into JavaScript and do not rewrite it as a division. **A bill with no SLS amount is never counted**, although the formula alone would read 100%. **A bill's unique id is its showroom CODE + its bill number**, on the payment rows and on the sale lines: the showroom is the code of the row's showroom in `core.branches`, or the row's own code where the row has not resolved, so an unresolved row still meets the resolved rows of its showroom. Do not go back to joining on `_branch_id`, and never join on the bill number alone: the same number exists in several showrooms (the owner: "chk me bhi bill number 6085 hoga to dlk me bhi"). The discount-share reader is untouched. **Why bill 6802 of CHK was not listed, the owner's question that started this round, is not known, and this round is not a known fix for it.**
- **A month's RSO incentive plan is "saved" only when it has a row of its own, and Finalize needs a saved plan (owner, second round of batch 27).** A slab, a tag bonus, a gate or a special tag makes the month saved. A settings row alone does not; the RSO targets Excel import writes one for its Kitty Periods column. Such a month follows last month's plan (the built-in template when last month has no saved plan either) and keeps only its own Kitty periods count. The live payout says so (`plan_source`, and a note above the list on Incentive (₹)), and Finalize or Re-finalize of the RSO payout is refused with 409 `INCENTIVE_PLAN_NOT_SAVED` until the plan is saved, in any month. Both are the owner's decision; do not "fix" either. Before this change such a month read as saved and dropped to the built-in June-2026 ladders with no gates, no tag bonus, a 0% negative cut and no Kitty on bill rule.
- **Only a Super admin or an Admin reads the month's RSO plan (owner, second round of batch 27).** `GET /api/targets/incentive` is guarded by `allowAdmin`. RSO and manager logins read their payout through `GET /api/targets/incentive-payout`. Do not widen the guard back.
- The batch-27 rules above, from both rounds, were implemented and tested locally on synthetic rows; **not checked on real data and not deployed** when this was written. The rules in full are in `docs/target-vs-achievement.md` §5c. Added on 10-Oct-2026: the owner published both rounds on the evening of 9-Oct-2026 (commit `86e945a`); the third-round option was implemented the next morning and is **not published and not checked on real data** as this is written. Added on the afternoon of 10-Oct-2026: the owner committed the third round as `5c6769d` and pushed it at about midday; the fourth round (Kitty on bill by upsell) was implemented the same afternoon and is **not published and not checked on real data** as this is written. Added on the late afternoon of 10-Oct-2026: the owner committed the fourth round as `faca49e` and pushed it at about 15:00 IST; the fifth round (the rule as an upsell %, and a bill as one showroom code + bill number) was implemented the same afternoon and tested locally on synthetic rows only. It is **not published, and nothing of it is verified on production data**, as this is written. After its publish a Super admin must open October on Set RSO Incentive, press Edit and Save once, and switch the rule On if it is Off: a saved rule stays as it was saved.

**Looks like a bug, is not:**

- **KHO is a warehouse that never sells.** It holds stock, appears in stock and receipt screens, shows no sales, and permanently fails the global sales-completeness check — which is why the RSO achievement tab can read blank. **By design.**
- **N18 opened 15-Aug-2026** and legitimately has no facts before that date.
- A delivery first seen at KHO counts for the **showroom**. An old order may be attributed to a **closed** showroom, for history only.
- Closed showrooms stay in past figures, labelled "Closed showroom"; they are excluded only from selectors and new work. Historical totals must not change.
- **Antique and PJWS are one category.** The short label stays "PJWS", with "Antique / PJWS" shown beside it.
- **FTD = "For The Day"** — one selectable IST business date shown beside Today and MTD. Not FYTD, not YTD. It defaults to the last complete day, which is yesterday, and can fall in the previous month or financial year.
- A 29-Feb occasion reminds on 28-Feb in non-leap years.
- Exact-weight (zero-width) norm slabs are rejected for **new** norms but **old ones keep counting**. MFG and category norms are monitoring only and do not cap ordering.
- Advance orders sit **outside** incoming commitments and never use showroom replenishment allowance.
- A vendor catalogue product is a **quantity SKU**: open orders consume its piece count across all showrooms, so the same pieces can never be ordered twice.
- **Pagination is fixed at 15 rows** everywhere.
- The stock piece-list download keeps its ~31,000-piece limit; a refusal there is correct behaviour.
- **"Pearl & Platinum" is the app-wide palette** (OQ-18). `RULEBOOK.md` and `UI_CHECKLIST.md` still say indigo — that is documentation drift. **The code says Pearl**, and `web/src/styles/theme.css` plus `responsive-system.css` are the token owners.

**Contact and identity:**

- **Do-not-contact:** any staff member can set it, with a reason; only branch manager or above can clear it, for their own showrooms. Birthday and anniversary tasks are history only and stay out of to-do lists and task totals. Kitty "paid / resolved" is still allowed for a do-not-contact customer.
- **Customer ID is not unique on its own.** Identity is showroom + customer ID. CHK "1" and MMK "1" are different people.
- **Auto-link across showrooms is on the mobile number alone** (the owner chose this over the safer name check) — see the junk-number rules in section 3.
- **Signing out, a password reset, or an admin password change ends every session on every device.**
- **WhatsApp consent is assumed yes** for every customer; staff set "No" for objectors, and do-not-contact still blocks contact.

**Still provisional by the owner's own choice:** the Kitty amount field meanings (shown under their source names until confirmed, and Customer 360 shows no paid-to-date, due, overdue or redeemed figures until then); the reception register column meanings (until the sample page arrives); and the legacy on-disk vendor photo backfill, which the owner deferred on 20-Sep.

---

## 5. Design: the canvas, the QA result, and the screenshots

### How the approved canvas was applied

The owner-approved canvas is the artifact at `https://claude.ai/code/artifact/2cef3ac7-72e9-4bda-a9f9-d7ec79065fa0`, with a local copy and its token sheet in the previous session's scratchpad under `design-canvas/`. It was applied as **tokens first, screens second**: package W2-09 moved the whole application onto the Pearl & Platinum token set in `web/src/styles/theme.css` and `responsive-system.css`, and the screen work then referenced tokens rather than literal colours.

The palette (OQ-18): canvas `#f7f7f5`, border `#e3e5e8`, text `#1c2024`, muted `#656c75`, **gold `#94681e` for actions only**, ice-blue `#48688f` / `#eef3f8` for provenance, scope and as-of marks, Others category `#6d5bb0`. Oswald is the only font. Table text is 13px; body text moved from 12px to 13px on desktop and tablet and from 11.5px to 12px on phones (U044).

> **One thing to check before claiming U044 landed:** there are three type scales in the stylesheets and body text has been pinned at `12px !important` somewhere, which is why changing the `--fs-*` tokens does not move body text. Whether that pin was removed when U044 changed the target has **not** been confirmed.

### Design QA result per screen

Eight audits (canvas against the running application, screenshot by screenshot) found **132 deviations**, which were built out in **4 rounds**. The deviation list is `design-qa/deviations.json` in the previous session's scratchpad, with the owner-flagged subset in `design-qa/owner-flagged.txt` and the owner's answers in `design-qa/owner-answers.md`.

| # | Screen / audit | Canvas vs app pair | Result |
|---|---|---|---|
| 1 | Main Dashboard — desktop | `design-qa/main/canvas.png`, `app.png` | Built across rounds 1–4. Open: `D-Main-Dashboard-desktop-1-1` (a 6% colour-mix background left behind when `sales-drill.css` was deleted) and the second halves of `-1-6` and `-1-11` (expanded row and pagination), which fell outside their group's file list; `-1-6` was routed to OB-15 |
| 2 | Main Dashboard — mobile | `design-qa/main-mobile/` | Built. Open: the second halves of `D-Main-Dashboard-mobile-39-7` and `-39-21`, outside their group |
| 3 | Customer 360 | `design-qa/c360/` | Built. `DESIGN-R3-G3-FU4` (byte-identical loading and empty frame heights in the shared table when there is no pager) is **optional by its own instruction** and awaits the design owner |
| 4 | Calling workspace — desktop | `design-qa/calling/` | Built. `D-Calling-workspace-deskto-14`: the owner chose **no change** — leave it alone |
| 5 | Calling workspace — mobile | `design-qa/calling-mobile/` | Built |
| 6 | Norm coverage → order | `design-qa/norm-order/` | Built. Open: `D-Norm-coverage-to-order-t-10` ("Slabs open for ordering", `NormCoverageSection.jsx:364-370`) |
| 7 | Order exceptions | `design-qa/exceptions/` | Built |
| 8 | App-wide colour and token audit | `design-qa/tokens/` | Built. `D-tokens-20`: the owner chose **no change** |

`DESIGN-R3-G1-FU7` (lifting the Dashboard search and sort into the section card's right slot) is the other open item. **The defect it describes — a sticky bar covering rows while the header scrolls away — is already fixed** by the static toolbar; what remains is canvas exactness only, and it is optional by its own instruction text.

### Where the final screenshots live

```
C:\Users\samir\AppData\Local\Temp\claude\d--Apps-Sunaar-The-Jeweller-ERP\68e4b047-84c6-42e2-89cc-851f509d3289\scratchpad\design-qa\final\
```

**That is the CURRENT session's scratchpad, not the previous one.** The folder the 20-Sep draft of this document pointed at — the previous session's `8c7f613d-9010-4f05-9126-dd4e9ddde6ee` — is the wrong one and was never going to hold these files.

The 7 final canvas screens were captured into the folder above by another agent on the evening of 21-Sep, while this document was being corrected. **At 18:05 IST the folder existed and was empty; at 18:15 IST it was listed again and counted.** What was counted, by listing the folder rather than assuming:

**8 `.png` files plus a `README.md`** — `01-main-dashboard-1440`, `02-main-dashboard-390`, `03-customer-360-1440`, `04-calling-workspace-1440`, `05-calling-workspace-390`, `06-norm-coverage-order-1440`, `06b-norm-coverage-order-drawer-1440`, `07-order-exceptions-1440`. That is the **7 canvas screens plus one extra drawer capture** (`06b`). All eight were written at 18:09 IST and none is empty.

**What this does and does not prove.** It proves the images exist. It does **not** prove they match the approved canvas: **nobody has compared them against it.** They are a record, not a pass. **Count the folder again yourself before quoting this** — another agent owns it and it may have changed since.

The per-screen `canvas.png` / `app.png` pairs listed in the table above are from the **audit** rounds and live in the *previous* session's scratchpad (`8c7f613d-9010-4f05-9126-dd4e9ddde6ee`). They are not a substitute for the final pass.

---

## 6. Files, API, schema, configuration — and the deploy order checklist

### 6.1 The API surface

Mounted in `backend/server.js`, all under `/api` unless noted: `auth`, `reports`, `stock`, `stock/daily-ledger`, `org`, `sales`, `payments`, `crm`, `crm/visits`, `integrations/whatsapp` (its `/webhook` is mounted **before** the JSON body parser), `customer-references`, `google-reviews`, `targets`, `collections`, `kitty`, `advance-orders`, `training`, `master`, `photos`, `vendors/products`, `vendors/orders`, `vendors`, `vendor/products`, `vendor/orders`, `events`, `uploads` — plus a non-`/api` mount at `/uploads`. In total **430 route registrations across 24 files** (re-counted 21-Sep; it was 426 on 20-Sep); the largest are `org.routes.js` (59), `vendorOrder.routes.js` (55), `crm.routes.js` (49), `sales.routes.js` (39), `vendorProduct.routes.js` (33), `targets.routes.js` (30) and `stock.routes.js` (30).

New or changed endpoints worth naming: `POST /api/events/ticket` (the SSE ticket that replaces `?token=`); the norm governance set (`GET /api/org/norms/proposals`, approve, reject, slab layout); `GET /api/org/history` — **live and with no frontend client yet**; the vendor-order exception, ageing, capacity-readiness, line-cancellation and receipt families; `/api/crm/visits` (reception register preview, import, publish, discard); and the CRM follow-up, thank-you and customer-link families.

**Permissions are decided in one file:** `backend/src/middleware/exportPolicy.js`, 24 datasets, each equal to the roles that can view the screen. `backend/test/exportPolicy.test.js` fails when a route guard and its dataset drift apart. `crm`, `payments` and `ledger` are **super_admin only**; `vendorTurn` is super_admin and admin only.

### 6.2 Schema

`backend/db/migrations/` holds **25** files; the runner applies **23** of them plus **15** base schema files — **38 files in total** — in a hand-ordered list inside `backend/db/migrate.js`. **That list is the authoritative deploy order.** Two files in the folder are deliberately excluded and must never be run by hand (`2026_05_27_vendor_buy_index.sql` and `2026_07_22_remove_advance_order_spec_defaults.sql` — see step 9 below). *(Re-counted 21-Sep: the migrations folder holds 25 `.sql` files; the `files` array in `migrate.js` quotes 38 names, 23 of which begin `migrations/`. It was **36** when this document was first written.)*

New tables, all owner-approved and all local-only so far: `inventory.order_capacity_scopes`, `order_commitments`, `vendor_product_norm_mappings`, `stock_receipts`, `stock_receipt_lines`, `stock_receipt_reconciliations`; `vendors.order_requests`; `audit.stock_order_events`; `audit.entity_change_events`; `crm.customer_tasks`, `customer_calls`, `customer_activity_events`, `customer_link_overrides` (with the view `crm.v_customer_link_current`), `walkin_visits`, `walkin_import_batches`; and opt-out columns on `crm.customers`.

### 6.3 Configuration

`backend/.env.example` is the readable template — **`backend/.env` itself is production and was never opened by anyone writing this document.** The backend reads about **145 distinct environment variable names**; the template documents **43**. Roughly 100 have working defaults and are undocumented, and several of those defaults matter operationally (`UPLOAD_ROOT`, `PG_POOL_MAX`, `ALLOW_SSE_QUERY_TOKEN`, all 15 `DISABLE_*` switches, every cron schedule and timezone, the SSE connection caps, `ORDERS_TRACKING_FROM`, `KITTY_DEFAULT_CUTOFF`, `STOCK_CRON_COMPLETENESS_MAX`, `CRM_BACKFILL_FROM`, `VENDOR_MAIL_HOST`, `VENDOR_MAIL_PORT`). Adding them to the template is a next-release job, not a go-live risk.

**Exactly three variable names are new in this release:** `ALLOW_SSE_QUERY_TOKEN`, `CRM_THANK_YOU_CATCH_UP`, and `SALES_HISTORY_START` (the only line added to `.env.example`). **Three are now dead** and should be deleted from production if present: `GEP_BOID_MAP_TTL_MS`, `STOCK_HEAL_ACTIVITY_WINDOW`, `STOCK_HEAL_MIN_PEERS_ON_DATE`.

> **Delete those three names character for character.** `HEAL_ACTIVITY_WINDOW`, `HEAL_MIN_PEERS_ON_DATE`, `HEAL_LOOKBACK_DAYS` and `HEAL_MAX_PER_CYCLE` — without the `STOCK_` prefix — look almost identical and **are still used**. Deleting one of those by eye would silently change how aggressively missing sales data is detected, in a subsystem whose failures cannot be repaired the next day.

The ones that gate this deploy:

| Variable | What to do | Why |
|---|---|---|
| `JWT_SECRET` | **Do not touch it.** | The app refuses to start without it (32+ characters, not the placeholder). It is not only the login key: the signed vendor-photo links and the training video tickets are both derived from it. Rotating it signs everyone out **and** breaks every photo link and video ticket already handed out. |
| `ALLOW_SSE_QUERY_TOKEN=1` | Set it, **for this release only**. Write down the deploy date so the next release removes it. | Browser tabs still on the old build open the live-updates stream with the token in the URL. Without this they lose live updates mid-shift. Left on forever, the login token keeps landing in server logs. |
| `SALES_HISTORY_START` | **The owner must supply one date** (`YYYY-MM-DD`, IST): the first day from which the sales history in this database is complete. | While it is blank, no customer can ever read "Never purchased" — they all read "History unknown" — and the Customer MIS refuses outright rather than answering with a wrong number. A made-up date is **worse** than a blank one: it would label long-standing customers as never having purchased, and the calling team would ring them as cold leads. |
| `NODE_ENV=production` | Confirm. | It makes the CORS list strict and makes a port clash fail loudly instead of leaving a zombie process. |
| `CORS_ORIGIN` | Must contain, character for character, the `https://` origin that actually serves the web app. Keep `https://localhost` for the Android wrapper. | One wrong character and the browser refuses every API call — a blank screen, not an error. **This is the single most likely cause of a failed go-live.** |
| `UPLOAD_FALLBACK_URL` | Must be **blank**. | It is a developer convenience that redirects photo misses to another host. |
| `UPLOAD_ROOT` | Confirm it matches where the pre-May-2026 vendor photos actually sit (the default resolves to `/opt/sunaar-erp/uploads`). | Wrong path = every legacy photo shows as broken, quietly, with no error anywhere. |
| `DISABLE_CRON_LEADER_LOCK` | **Must never be 1.** | It removes the guard that keeps only one process running the background jobs. With it off and two processes running, every showroom sync runs several times at once against the same rows and the same slow source procedure. This is the one setting that could genuinely corrupt figures rather than just hide them. |
| `CRM_BOOT_BACKFILL`, `LEDGER_BOOT_BACKFILL` | Both **absent or 0** on the first boot. | The CRM one replays history from 2022 at start-up and saturates the connection pool, starving logins and dashboards — at exactly the moment everyone is watching the new release. |
| `SQL_REQUEST_TIMEOUT_MS` | Leave at 600000. | The stock procedure takes ~70 seconds and long reports are allowed the full 10 minutes. |
| `WHATSAPP_CREDENTIALS_KEY` | Only if WhatsApp goes live this release. It must be its own 32-byte key; the code refuses `JWT_SECRET` here. | It fails closed: without it, saving WhatsApp credentials returns an error and nothing else is affected. |
| `TRAINING_MEDIA_TOKEN_SECRET` | **Leave blank.** | Blank is correct — the key is derived from `JWT_SECRET` and works across restarts and processes. Setting it short, or equal to `JWT_SECRET`, is worse than leaving it empty. |

**Frontend configuration is baked in at build time.** `web/.env.production` currently sets `VITE_API_BASE_URL=https://erpmobile.anvatrix.cloud/api` while `backend/.env.example` sets `APP_URL=https://erp.anvatrix.cloud`. **Those are two different hostnames and at least one is stale.** Whichever origin serves the page must appear verbatim in `CORS_ORIGIN`. Setting `VITE_API_BASE_URL=/api` would make everything same-origin and remove CORS from the picture entirely — that is the safer shape, but it is a decision for the server person and the owner, not something to change unilaterally. **Editing `.env` on the server does nothing to an already-built bundle.**

### 6.4 Scheduled jobs

There are **24 scheduled tasks across 21 active files**, all in-process node-cron tasks inside the API — not operating-system cron. They exist only while the process is up and they all stop when it restarts. A PostgreSQL advisory lock means **only one API process runs them**, so a multi-process setup is safe. Every job is written to be idempotent and most carry a busy guard.

| Job | Schedule (IST) | Notes |
|---|---|---|
| **Stock snapshot** | **00:00** | The one job whose missed run cannot be repaired. Two retry ladders: failures at 1/2/5/10/15 min without limit; **incompleteness** at 15 min / 30 min / 1 h / 2 h / 3 h, at most 6 attempts, which walks out to about **09:48**. A later same-day fetch **replaces** that showroom's rows for today (OQ-08), so re-runs never double-count. |
| **Stock auto-heal** | every 15 min | The last line of defence within the same day. **The hard deadline is midnight:** a cell still open when the Indian day rolls over is marked stuck and can never be filled. |
| Branch auto-relink | 01:00 | Adopts data rows whose showroom was registered after their data arrived. Every update is "where branch is null", so a quiet night touches nothing. |
| Sales sync | 00:00 + every 10 min, 06:00–23:50 | Midnight run retries until it succeeds and repairs the previous month at month-end. |
| Sales auto-heal | every 5 min | Note that KHO permanently fails the global completeness check by design, so "something is incomplete" is the normal state. |
| Payments sync | 00:05 + every 10 min | The 5-minute offset from sales is deliberate. Do not retime. |
| Payments auto-heal | every 5 min | |
| CRM customer master | 00:15 + every 10 min | 3-day intraday window, 3-month midnight recovery, 6-hour alert cooldown. |
| CRM auto-heal | every 15 min | |
| **CRM thank-you catch-up** | **00:30 and 06:30** | **The one job that reaches a customer.** Runs after the midnight Kitty snapshot so a newly opened Kitty gets its thank-you; never runs intraday. Read as a catch-up rather than a re-send, but **its behaviour on a double run has not been proven against production data** — watch the first two mornings. |
| Kitty sync | 00:15 + every 10 min | The thank-you at 00:30 depends on this having run. Do not retime it later. |
| Collections sync | 00:10 + every 30 min | |
| Scheme calling | 00:05 + every 10 min | Plus roster-aware healing every 15 min. |
| Advance orders | 00:15 + every 20 min | |
| **Daily stock movement ledger** | **00:35** | The 35-minute delay is deliberate grace for the stock and sales retries above it. Do not move it earlier. |
| Ledger auto-heal | every 30 min | Picks up missing dates; leaves today to the daily run. |
| **Vendor reminder digest** | **09:30** | **This emails people outside the company.** Guarded by a per-day flag row so restarts cannot double-send — but the manual "run now" trigger deliberately ignores that guard. |
| Training session cleanup | every minute | Harmless. Closes abandoned video sessions. |
| Vendor draft cleanup | **disabled** | Commented out in `server.js` since 26-May-2026 because drafts now persist until the vendor acts. **Do not "fix" the commented-out lines.** |

**Do not deploy between 23:30 and 10:00 IST.** If the API is down across midnight, or crons are still disabled from the migration, that date's stock is gone for every showroom, permanently.

---

## 6.5 THE DEPLOY ORDER CHECKLIST

**Nineteen steps. In this exact order. Nothing here has ever been run.**

This order is what it is because of one hard constraint and one soft one. **Hard:** migration 11 (`2026_09_14_sales_audit_reviews.sql`) removes a uniqueness rule that the *old* running code depends on, so the application must be fully stopped before the database work starts and started again after it — this cannot be a rolling update. **Soft:** the backup has to be taken *after* the stop, because a backup taken while staff are still selling cannot be restored without throwing away their work.

Where the verifiers disagreed with the research, the verifiers win. Two things changed as a result: the run applies **38** files — not 36, not 30, not 21 — and the runner must be run **twice**.

> **The count changed on 21-Sep, and every number below was re-derived from the tree that day.** It was **36** when this document was first written; two files have been added to the run list since — `migrations/2026_09_26_shared_mobile_rule.sql` and `migrations/2026_09_25_customer_identity_links.sql`. **38 is the number the deployer checks against.** Wherever a smaller number survives in any other document, that document is older than this one.
>
> **One word, two meanings — read this before following any cross-reference.** "**Step** N" always means one of the 19 numbered steps of this checklist. "**File** N" always means the Nth file in the 38-file run list at step 9. The file table below, and the steps that point into it, now say "file N" wherever a migration file is meant, precisely so that the two can never be confused.

**There is no undo for any individual step.** The migration runner keeps no record of what it applied and there are no down-migrations anywhere in the repository. The only rollback that exists is: restore the step-6 backup and start the old code again. That is stated once here and referenced by every step below.

---

**☐ Step 1 — Decide and write down how the code reaches the server. THIS IS A BLOCKER.**
*Who:* whoever does the code release (not the owner, not the server person alone).
*What:* **fetch and check out the branch `backup/2026-09-21-erp-rebuild`. Never `git pull` on `main`.** Write that decision down — which route, and which commit — and have the person who does the release sign it.

**What changed on 22-Sep: the code is now on GitHub, so git is a real route at last — from that one branch, and only from that branch.** The owner asked for the work to be pushed and it was. `backup/2026-09-21-erp-rebuild` now exists on `origin` at commit **`88a8cc3`**, the local branch tracks it, and the working tree is clean, so **the remote branch is an exact copy of the tested tree.** The repository is **private** (`https://github.com/vipin-anvatrix/Sunaar-The-Jeweller-ERP.git`), so the code is not public — that is the whole of that statement, and nothing further should be read into it.

**Re-measured on 22-Sep against the REMOTE ref, not the local one** — measuring the local branch would have proved nothing about what the server can fetch:

- `git ls-tree -r --name-only origin/backup/2026-09-21-erp-rebuild backend/db/migrations/ | wc -l` → **25**. Every migration file is on GitHub, the two newest included.
- `git show origin/backup/2026-09-21-erp-rebuild:backend/db/migrate.js | grep -cE "^\s*'[^']+\.sql'"` → **38**. The pushed `migrate.js` is the 38-file one, not an older list.
- `git cat-file -e origin/backup/2026-09-21-erp-rebuild:backend/db/migrations/2026_09_15_session_version.sql` → exits 0; the file is there.
- `git rev-parse origin/backup/2026-09-21-erp-rebuild` → `88a8cc3ca31027c0d5ec5f5942d62762393fa43c`, and `git status -sb` reports a clean tree tracking that ref.

**`origin/main` did NOT change, and a `git pull` on `main` remains exactly as fatal as it was before, for exactly the same reasons.** `git rev-parse origin/main` → **`e3b864e` (7-Sep-2026, "initial commits")**, unchanged. Of the **38** files `migrate.js` runs, only **19** exist there at all; the other 19 are absent, including `2026_09_15_session_version.sql` (`git ls-tree -r --name-only origin/main backend/db/migrations/` lists just **6** files). Worse, **`migrate.js` itself would be overwritten by the old copy, whose list is only 16 files long** (`git show origin/main:backend/db/migrate.js | grep -cE "^\s*'[^']+\.sql'"` → **16**) — so the deployer would not even get the 38-file list they were told to count. Being on GitHub changes the route; it does not soften this by one word.

**Route A — from git (the recommended route).** On the server:

```
git fetch origin
git status                                    # BEFORE: must be clean
git checkout backup/2026-09-21-erp-rebuild
git merge --ff-only origin/backup/2026-09-21-erp-rebuild
git rev-parse --abbrev-ref HEAD               # must print backup/2026-09-21-erp-rebuild
git log -1 --oneline                          # must be 88a8cc3, or a later commit ON THIS BRANCH
git merge-base --is-ancestor 88a8cc3 HEAD && echo "at or ahead of 88a8cc3"
git status                                    # AFTER: must be clean too
```

If the server has no clone at all, clone the branch directly — never the default branch:
`git clone -b backup/2026-09-21-erp-rebuild https://github.com/vipin-anvatrix/Sunaar-The-Jeweller-ERP.git`. The repository is private, so this will ask for credentials; if the server has none, use route B rather than working around it.

> **Caution, and the deployer will hit this.** A checkout does **not** overwrite a file the server has modified locally, and if the working copy there is dirty or sitting on a detached HEAD, git will either refuse outright or switch branch and leave the modified files exactly as they were. Both outcomes end in a mixture of old and new files that then migrates silently. So: run `git status` **before** the checkout and **again after** it, and treat any modified or untracked file under `backend/db/` as stop-and-ask. If `git status` says `HEAD detached at ...`, you are not on the branch — check it out again and re-read. **And whatever git printed, count the files yourself afterwards:** `ls backend/db/migrations/*.sql | wc -l` must be **25**, and step 2's count of `migrate.js` must be **38**. Git's own output is not the check. The counts are the check.

**Route B — copy the working tree to the server (the fallback, and still entirely valid).** Nothing about this route has been withdrawn; it has only been demoted from "the only way" to "the other way". Use it when the server has **no credentials for the private repository**, when its working copy has **local modifications** that would block or corrupt a checkout, or when git is not usable there at all. Copy `backend/` and `web/` from a clean working tree at `88a8cc3`. It ends at exactly the same place as route A — the same files on the server — and is checked by exactly the same counts.

*Also confirm:* `package.json` and `package-lock.json` travel **together** for both `backend/` and `web/` — `npm ci` fails outright if they disagree. And after the checkout **or** the copy, list `backend/db/migrations/` on the server and confirm **all 25 files** are physically there, the two newest ones included. **Do not let a green test run shorten this step, and do not let "it came from GitHub" shorten it either.** The suite passing locally says the code is sound; a successful fetch says a fetch succeeded. Neither says which files are now on the server, which is the failure this step exists to prevent.
*Why here:* nothing else in this checklist is meaningful until the files exist on the server.
*If skipped:* `migrate.js` line **111** is `if (!fs.existsSync(fullPath)) continue;` — **a missing file is skipped in complete silence.** No warning, no error, exit code 0. So a deploy taken from `main`, or a half-finished checkout, prints a clean success over a half-built database. And then **nobody can log in at all**, because `session_version` would not exist and the authentication path reads it on **every single request** (`backend/src/middleware/auth.middleware.js:53`). This is still the most likely way this deployment goes wrong.
*Undo:* not applicable — nothing has changed yet.

**☐ Step 2 — On the server, re-read and count before the run.**
*Who:* whoever does the code release.
*What:* open `backend/db/migrate.js` and count the file names in its `files` list. **It must be 38** — **15** plain schema files plus **23** entries beginning `migrations/`. If it is not 38, **stop and ask**: files were added or lost in transit, or an old `migrate.js` was pulled over the new one. (If the count is **16**, you have the `origin/main` copy — go back to step 1.) Also re-read `backend/db/schema.sql`: it was rewritten at 23:07 on 20-Sep while this document was being written, and five agents were still editing the tree.
*Why here:* the "38" in step 10 is the only real safety check in the whole run, and it is worthless if the list changed. **It was 36 until 21-Sep** — if you are holding a printout that says 36, it is out of date, and counting to 36 and stopping would leave the two newest files unapplied. **This count does not change because the code now comes from git.** Whichever route step 1 took — fetched from `backup/2026-09-21-erp-rebuild` or copied by hand — it is still the only real safety net, a green test run does not shorten it, and a clean `git checkout` does not either. **16 means you are holding `main`: stop, and go back to step 1.**
*If skipped:* you have no baseline to check the run against.
*Undo:* not applicable.

**☐ Step 3 — The owner agrees the window and the downtime, in plain words, and supplies three answers.**
*Who:* the owner decides; the server person books it.
*What:* the app is **down for the whole run**, so this cannot happen with staff working, and it must **not** run between 23:30 and 10:00 IST. The owner also supplies, before the day: (a) the `SALES_HISTORY_START` date — "from which date is the sales data in this system complete and trustworthy?"; (b) the real first trading date of any showroom whose stock data is older than its opening; (c) a yes or no on whether the daily vendor reminder email starts on day one or is held for 24 hours while the order data is checked.
*Why here:* the window decides everything after it, and two of those three answers are typed into the environment file at step 7.
*If skipped:* a deploy across midnight loses a day of stock for every showroom, permanently.
*Undo:* not applicable.

**☐ Step 4 — Read-only pre-flight against production (about five minutes).**
*Who:* the server person, with the owner's authorisation for read-only queries.
*What:* (a) free disk space on the database server; (b) any `statement_timeout` or `idle_in_transaction_session_timeout` set on the application role or the database; (c) the PostgreSQL major version; (d) row counts and on-disk size for `inventory.stock_snapshots`, and row counts for `crm.scheme_call_events`, `sales.rso_changes` and `sales.rso_change_reviews`; (e) the constraint list on `inventory.stock_snapshots` — is the widened key `(snapshot_date, _tag_id, _branch_id)` already there?; (f) whether `analytics.ledger_sync_log` and `analytics.ledger_branch_heal_queue` exist; (g) the real cron times on the server.
*Why here:* four of these decide whether the run takes minutes or hours, and two of them would turn a 2-second change into an outage if they are wrong.
*If skipped:* if the disk fills mid-run, PostgreSQL can stop accepting writes entirely and the live business goes down in a way a restore does not immediately fix. If a statement timeout is set, the long steps are cut off part-way, repeatedly, with a confusing error.
*Undo:* nothing to undo — these are read-only.

**☐ Step 5 — Stop the application.**
*Who:* the server person.
*What:* `pm2 stop sunaar-erp-api`. Confirm no application connections remain.
*Why here:* migration 11 removes a uniqueness rule the old code needs; from the moment it applies, every RSO review save on a still-running old build fails. And the ~24 background jobs would otherwise keep writing into a half-migrated schema for the length of the run.
*If skipped or done late:* the old app fails mid-run in ways nobody will connect to the deploy, and background jobs write into a schema that is changing under them. **`DISABLE_CRONS=1` is not a substitute** — it stops the jobs but leaves staff using the app.
*Undo:* yes — start it again.

**☐ Step 6 — Take the full database backup NOW, with the app already stopped.**
*Who:* the server person; the owner confirms in writing that it was done.
*What:* a full restorable backup. Confirm the file exists, is a plausible size, and that a restore has been tested at least once. Write down where it is and how to restore it. Note the exact current version of the application code so it can be put back too.
*Why here:* after the stop, not before. This is the only way back that exists.
*If skipped:* any surprise during the run — and the first run of this size on this database is exactly where surprises live — has no way back at all.
*If taken before the stop:* restoring it silently throws away every sale, payment, collection and customer note recorded in between. In a jewellery business that is real money and real customer records, gone with no record that they existed.
*Undo:* not applicable.

**☐ Step 7 — Set `backend/.env`, then leave it alone.**
*Who:* the server person.
*What:* add `SALES_HISTORY_START` (the owner's date from step 3) and `ALLOW_SSE_QUERY_TOKEN=1`. Confirm `NODE_ENV=production`, `CORS_ORIGIN`, `PORT`, the MSSQL block, the mailer block, `UPLOAD_ROOT`, and that `UPLOAD_FALLBACK_URL` is empty, `DISABLE_CRON_LEADER_LOCK` is absent, and both boot-backfill switches are absent or 0. **Do not change `JWT_SECRET`.** Delete only the three dead names, spelled exactly — `GEP_BOID_MAP_TTL_MS`, `STOCK_HEAL_ACTIVITY_WINDOW`, `STOCK_HEAL_MIN_PEERS_ON_DATE` — and **do not** delete `HEAL_ACTIVITY_WINDOW`, `HEAL_MIN_PEERS_ON_DATE`, `HEAL_LOOKBACK_DAYS` or `HEAL_MAX_PER_CYCLE`, which look almost identical and are still used.
*Why here:* before the restart, and before the frontend build, because the build reads its own settings and the restart must pick these up.
*If skipped:* `CORS_ORIGIN` wrong = the app loads and then every request fails, a blank screen with no explanation. `ALLOW_SSE_QUERY_TOKEN` missing = anyone with a tab already open loses live updates on day one.
*Undo:* yes — it is a text file, and a further restart with `--update-env` applies a correction.

**☐ Step 8 — Install the backend packages.**
*Who:* the server person.
*What:* in `backend/`: `npm ci --omit=dev`. Confirm first that the Node major version on the server is the one the API is known to run on — `backend/package.json` has **no `engines` field**, so nothing enforces it.
*Why here:* the migration runner is a Node script and needs the dependencies.
*If skipped:* the run fails immediately, which is harmless at this point.
*Undo:* yes.

**☐ Step 9 — Run the database work as ONE command, once.**
*Who:* the server person.
*What:*

```
cd backend
PGOPTIONS='-c lock_timeout=15s' npm run migrate 2>&1 | tee migrate-$(date +%F-%H%M).log
```

**This is a single command that applies 38 files in a fixed order. The order is inside `migrate.js` and must not be changed, and no file may be run on its own.** Do **not** open the migrations folder and run files by hand.

**Three files in `backend/db/` must never be run by hand:**
- `migrations/2026_05_27_vendor_buy_index.sql` — its own header says "do NOT execute on prod"; it is applied by its own script.
- `migrations/2026_07_22_remove_advance_order_spec_defaults.sql` — a one-off delete, deliberately outside the list.
- `analytics-schema.sql` — not part of the deploy; the May analytics-ledger migration already creates those tables.

*Why the lock timeout:* several steps take an exclusive lock. A lock request that cannot be granted immediately queues, and **every subsequent reader queues behind it**, even readers that would not have conflicted. A 15-second timeout makes a blocked change fail fast instead of stalling everything. Each file is its own transaction, so a lock failure leaves nothing half-done in that file — clear the blocking query and re-run the whole command.

*Why capture the output:* the runner keeps no record of what it applied. If it dies part-way, the log is the only evidence of where it stopped.

**The 38 files, in the order they run** (numbered **file 1 … file 38**; “step N” elsewhere in this checklist always means a numbered step, never a file)**:**

| # | File | What it does, and why it is here | If it is skipped or moved |
|---|---|---|---|
| 1 | `00-schemas.sql` | Creates the 17 schemas everything else lives in | Everything after it fails |
| 2 | `schema.sql` | Core tables: `core.branches`, `identity.admins`, `hr.employees`, `inventory.stock_snapshots` and the whole stock-norm family. **New tonight:** a plain index on `stock_snapshots` over the upper-cased category, and a guarded block that widens the stock natural key | **The longest and riskiest step in the run, and it is not even a migration.** A plain index build locks the biggest table against new rows for its whole duration, and nobody has counted that table. Must not overlap the morning stock fetch. If the widened key is not already in production, this also runs a full duplicate scan first |
| 3 | `2026_05_28_inventory_parity.sql` | Stock sync log, system flags, per-day sync, branch heal queue | Without it a fresh database has no heal queue at all |
| 4 | `2026_05_28_stock_uk_branch_fix.sql` | Widens the stock natural key to include the showroom | Runs an unconditional duplicate scan of the stock table on **every** deploy, forever |
| 5 | `2026_05_28_analytics_ledger.sql` | The analytics ledger tables, tag movement events, `ledger_sync_log`, `ledger_branch_heal_queue` | **If these are not already in production, file 37 silently does nothing and the ledger safety net is not fixed.** Confirm at step 4 of this checklist |
| 6 | `2026_09_16_norm_schema_consolidation.sql` | Moves norm DDL off request paths; de-duplicates MFG types; one-time weight backfill under a flag so it can never run twice | Must precede the new code: the old code created these on ordinary page loads, taking a table-wide lock every visit; the new code does not, so the norm screens break if the code ships first |
| 7 | `training-schema.sql` | Training catalogue and engagement sessions | — |
| 8 | `2026_09_14_training_session_start.sql` | Client start key + partial unique index | Small and quick. Old sessions stay blank on purpose |
| 9 | `sales-schema.sql` | Sales tables | — |
| 10 | `2026_09_14_sales_audit_identity.sql` | Ten identity columns on `sales.rso_changes`, an evidence CHECK, three indexes; old rows honestly marked unresolved | Adding the CHECK re-reads every existing row while holding the table locked — measure that table at step 4 of this checklist |
| 11 | `2026_09_14_sales_audit_reviews.sql` | **Drops the old unique key** on review rows, adds identity columns | **This is the file that forces the app to be stopped.** A still-running old build fails on every RSO review save from the moment it applies |
| 12 | `payments-schema.sql` | Payments tables | — |
| 13 | `payments-views.sql` | **Drops three views with CASCADE** (`sales.v_bill_payment_check`, `sales.v_transactions`, `payments.v_collections`) and rebuilds the bill materialised views from all history; adds two new indexes on them | Likely the second-longest step. **Every sales, bill, payment, collection and CRM read is unavailable while it runs.** The CASCADE also destroys `crm.v_customers` and `crm.v_customer_link_current`, which only come back at files 15 and 18 — **so if the run dies anywhere at or after this file, do not start the app; run the whole command again to completion** |
| 14 | `2026_09_26_shared_mobile_rule.sql` | **OB-23.** The one SQL form of the shared “reachable mobile” rule — `crm.junk_mobile()` and `crm.linkable_mobile()`. It needs only the `crm` schema, and `customer-reference-schema.sql` calls it, so it runs before `crm-schema.sql` | **Added to the run list on 21-Sep; one of the two files that took the count from 36 to 38.** Without it, `customer-reference-schema.sql` and the CRM identity reads call a function that does not exist, and the cross-showroom mobile link cannot be evaluated at all. It was one of the two files that were untracked in git; both are now committed and **pushed on `backup/2026-09-21-erp-rebuild`**, and neither is in `origin/main` — see step 1 |
| 15 | `crm-schema.sql` | CRM tables; rebuilds `crm.v_customers` | Must follow file 13 |
| 16 | `2026_09_15_scheme_call_idempotency.sql` | Request key + fingerprint on scheme call events | Before the code that sends a request key. Stops a double-click creating two call records |
| 17 | `2026_09_13_customer_workflows.sql` | Creates `crm.customer_tasks`, `customer_calls`, `customer_activity_events` with append-only triggers; adds the scheme-call split columns and **back-fills every existing row**; closes any occasion task an earlier build left open | **Two live-data edits hide in what looks like a table-creation file.** It is also the only place left in the whole run where four CHECK constraints are dropped and re-added **unconditionally**, re-validating a growing production table four times on every deploy forever. If `crm-schema.sql` has not run first, the scheme-call half is skipped **in silence** and the file still reports success |
| 18 | `2026_09_21_customer_link_overrides.sql` | Append-only manual link/unlink of a bill or Kitty account (OQ-04); rebuilds `crm.v_customer_link_current` | Fails gently: until it exists the app falls back to the automatic link and says the correction store is not set up |
| 19 | `2026_09_25_customer_identity_links.sql` | **OB-23.** Widens the `entity_type` CHECK on `crm.customer_link_overrides` (file 18) to allow `'customer_identity'`, which is how one person’s IDs at different showrooms are joined and separated | **Added to the run list on 21-Sep; the second of the two files that took the count from 36 to 38. MUST follow file 18, which creates the table — this file only widens its CHECK.** Until it is applied, identity **reads** still work (they simply find no override rows) but an identity **write** is refused by the two-value CHECK, so an admin cannot separate two people whom a shared mobile number merged. It was the other of the two files that were untracked in git; it is now committed and **pushed on `backup/2026-09-21-erp-rebuild`**, and it is **not** in `origin/main` — see step 1 |
| 20 | `2026_09_22_reception_visits.sql` | Reception register import batches and walk-in visits | Until it runs, every register upload answers "storage not configured". **Visits can never be edited after import** — the first real upload must be a small test file, and the owner still owes the sample register page |
| 21 | `integrations-schema.sql` | Encrypted external-service connections | — |
| 22 | `vendors-schema.sql` | Vendor accounts, products, orders, audit. **This is where the vendor availability default is actually dropped and where the dispatched status is actually added** | A vendor product saved without an availability figure used to become "1 piece" and now becomes "not stated" — **from this file, not from file 26.** The only correct mitigation is that the app is stopped for the whole run |
| 23 | `2026_09_15_session_version.sql` | `session_version` on all three account tables | **Must precede the new code with no exceptions** — it is read on every sign-in and every request, so code first means nobody can log in at all. Harmless to the old code, and nobody is signed out by the deploy |
| 24 | `2026_09_20_entity_change_events.sql` | Append-only master-data change history | The new code **refuses** a change it cannot record. Without this table, nobody can add or edit a staff member, admin, showroom or category, or lock/unlock/copy/finalise a month's targets |
| 25 | `2026_09_16_vendor_order_dispatched.sql` | Dispatch columns and the widened order status list | **A complete no-op** — file 22 already did all of it. Must still follow file 22 |
| 26 | `2026_09_13_vendor_availability.sql` | Vendor availability: explicit zero, no implicit one | **A complete no-op** — file 22 already did all of it |
| 27 | `2026_09_13_order_capacity.sql` | The biggest structural migration: capacity scopes, commitments, norm mappings, order requests, stock order events, the capacity lock function, a write gate on **12 tables**, and four triggers that mark a scope's stock proof stale | **Installs a single global lock that the whole nightly stock import holds for its entire transaction.** From this point, while stock is importing, nobody can create or change a vendor order and nobody can edit a norm — those requests wait. **The first night after deploy must be watched** |
| 28 | `2026_09_13_stock_receipts.sql` | Receipts, lines and reconciliations, with the disposition and reversal columns; re-states a seven-state rule under a guard | Aborts loudly if file 27 has not run — the safe kind of failure |
| 29 | `2026_09_24_stock_receipts_represented_state.sql` | Widens that rule to eight states by adding `represented_in_stock` (OQ-07) | **Silent if run out of order.** It gives up quietly if the receipts table is absent, and file 28 then re-imposes the narrower rule — so the first time a reviewer marks a piece as already in stock, the save is refused at the counter |
| 30 | `2026_09_13_stock_source_proof_index.sql` | One index for finding the latest stock-source proof | Pure speed. Not guarded, so it aborts the whole run with a clear error if it comes before file 27 |
| 31 | `targets-schema.sql` | Target schemes, heads, store and RSO targets | — |
| 32 | `collections-schema.sql` | RSO collection pipeline | **Required by file 38** — the roster view reads it |
| 33 | `kitty-schema.sql` | Kitty saving-scheme pipeline | — |
| 34 | `orders-schema.sql` | Advance-order status pipeline | — |
| 35 | `google-reviews-schema.sql` | Google review exports and ingest | — |
| 36 | `customer-reference-schema.sql` | Referral register and ingest | — |
| 37 | `2026_09_23_ledger_sync_log_partial.sql` | Widens the ledger status rule to allow `partial` | **Small file, biggest consequence.** Last because the ledger reads sales, stock, payments and collections. **Silent if the ledger tables are absent.** Get this wrong and the daily ledger keeps crashing the moment a showroom is missing — so instead of flagging the gap and queueing that showroom for re-fetch, the whole report dies and the showroom is never healed. **A day's stock can never be fetched again, so that is a permanently lost day** |
| 38 | `2026_08_19_branch_roster.sql` | `core.branches.opened_on` and `core.v_active_branches` | **Must stay last** — the view reads sales, stock, payments and collections. It is a create-or-replace view, so columns can only be **added at the end**: a deploy died on "cannot drop columns from view" on 2026-09-06. **Nobody may tidy its column order.** If it is skipped, six healers, the Sales Overview roster, Stock Norms coverage and every Targets page return errors |

*If skipped or run out of order:* most failures are loud and safe. **Three are silent** — **files 17, 29 and 37** (`2026_09_13_customer_workflows.sql`, `2026_09_24_stock_receipts_represented_state.sql`, `2026_09_23_ledger_sync_log_partial.sql`) — and those are the dangerous ones, because the deploy goes green and the damage shows up days later.
*Undo:* **none.** Restore the step-6 backup.

**☐ Step 10 — Check that the run actually finished.**
*Who:* the server person.
*What:* count the lines that say `applied` in the saved log. **There must be exactly 38.** Fewer means files never reached the server and were skipped in silence — do not continue; go back to step 1. If the run stopped with an error: read the last `→ Applying` line, fix the named cause, and **re-run the whole command from the top**. Every file is safe to repeat. Do not try to start from the middle.
*Why here:* this is the only real safety check in the run.
*If skipped:* a half-applied database will start the app cleanly and print a reassuring log, and the failure will surface days later as blank screens and "not configured" messages.
*Undo:* re-running is safe; otherwise restore the backup.

**☐ Step 11 — Run `npm run migrate` a SECOND time.**
*Who:* the server person.
*What:* the same command again. It will be fast — every guard short-circuits.
*Why here:* the write gate on `core.branches` is built at file 27 by listing the columns that exist at that moment, and `opened_on` is not created until file 38. On a first deploy that column is therefore **not** gated — and it is exactly the column the owner is about to fill in by hand. A second pass rebuilds the gate now that the column exists.
*If skipped:* an `opened_on` edit could run at the same time as a capacity computation instead of waiting for it. Not fatal, but avoidable for the cost of one command.
*Undo:* none needed — it changes nothing else.

**☐ Step 12 — Build the web application.**
*Who:* the server person.
*What:* confirm `web/.env.local` does **not** exist on the server (it is gitignored, but if anyone ever copied it across it silently overrides the production API address at build time). Confirm the API address in `web/.env.production` is the right one — **it is compiled into the bundle and cannot be changed afterwards without rebuilding.** Then: `cd web && npm ci --include=dev && npm run build`.
*Why `--include=dev`:* vite is a devDependency, so `--omit=dev` makes the build fail. The backend is the opposite. **Do not use whichever README line is nearest** — several of them are inconsistent, and one runs `npm run migrate` inside `web/`, where no such script exists.
*If skipped or wrong:* a new backend serving an old frontend — the worst intermediate state.
*Undo:* yes — rebuild.

**☐ Step 13 — Put the built application where nginx actually serves it.**
*Who:* the server person.
*What:* the build writes to `/opt/sunaar-erp/web/dist`, but the README also references `/var/www/sunaar-erp-web/current`. **Nothing in any deploy command copies anything.** Confirm which folder nginx serves and, if it is not the dist folder, copy the build there.
*Why here:* after the build, before the restart.
*If skipped:* the whole deploy reports success with every green light and staff keep seeing the old application — and the team will hunt the problem in the backend, where it is not.
*Undo:* yes.

**☐ Step 14 — nginx: six things, and OQ-17 answered in writing.**
*Who:* the server person.
*What:* confirm and then reload:
1. **The SPA fallback** — `try_files $uri $uri/ /index.html`. Without it, the home page works but every refresh and every direct link returns the API's raw JSON "Route not found", which staff will read as the app being broken.
2. **`index.html` must not be cached**, or staff keep seeing the old version after an update and report that the fix did not work.
3. **`/api` proxied** to the Node process on port 5000. Any mistake here is a 502 on every request.
4. **`/uploads` proxied to Node and NEVER served from disk (OQ-17)** — answer this one in writing. The app's own guard returns 404 without a valid signed link, before any database read, but an nginx `location /uploads { root … }` block serves the files straight from disk and never reaches the app. Only pre-May-2026 vendor product photos are on disk; everything since is stored in the database and is unreachable by any web path.
5. **`proxy_read_timeout` at least 660 seconds** (and check `proxy_send_timeout`). nginx's default is 60 seconds; the stock procedure takes ~70 and reports are allowed 10 minutes. **This is the most likely day-one surprise and it is not on anyone's existing prerequisite list.** With the default, a long report returns a 504 at exactly 60 seconds while the Node side keeps working and finishes the job — so the data may actually arrive while the user is told it failed, and they retry and pile more load on.
6. **`client_max_body_size` at least 50m**, and **exactly one proxy layer** in front of Node (the app trusts one). If Cloudflare or a load balancer sits in front of nginx, the client address is read wrong — and because a whole showroom shares one public IP, the network-level rate limits would become limits for the **entire company**: one person's repeated typo could lock out every showroom at once.
*If skipped:* see each item.
*Undo:* yes — nginx configuration is reversible.

**☐ Step 15 — Start the application and read the start-up log.**
*Who:* the server person.
*What:* `pm2 start sunaar-erp-api --update-env` (or `restart --update-env`), then `pm2 logs`. **A plain restart does not pick up an edited `.env`.** The log must show: the correct MSSQL target host and database; `✓ Mailer ready`; the vendor mailer line; `Cron leader lock acquired for this API process.`; and **one `✓ Cron scheduled` line per job**. If `DISABLE_CRONS` was used anywhere, confirm it is gone.
*Why here:* after the database and the frontend, and this log is the proof that the right configuration loaded.
*If skipped:* without `--update-env` the new `.env` is silently ignored and the deploy appears to succeed while changing nothing. If **neither** process shows the cron lines, nothing is syncing — and an app where nothing syncs looks completely healthy, because yesterday's numbers are still on the screen. It could go unnoticed for days, and lost stock days cannot be recovered.
*Undo:* yes.

**☐ Step 16 — Set the two values only a human can supply.**
*Who:* the server person applies them; the **owner** supplies the facts.
*What:* (a) set `core.branches.opened_on` for every showroom whose stock data is older than its opening, to the real trading start date; (b) set the thank-you go-live flag (`crm.system_flags`, flag `crm_sales_thank_you_go_live`, note `YYYY-MM-DD`) when the owner is ready for thank-you tasks to start.
*Why here:* after the roster view exists (file 38) and after the second migrate pass (step 11).
*If skipped:* with `opened_on` empty, the opening date is derived from the earliest fact in any pipeline — and stock can arrive at a showroom before it opens to customers — so the app expects data for dates the showroom was not trading and those cells sit permanently stuck in the heal queue. That produces a stream of false alarms which trains everyone to ignore the coverage warnings, **which is exactly how a real missing showroom gets missed.** With the thank-you flag unset, no thank-you task is ever generated (this is safe, and deliberate).
*Undo:* yes — both are ordinary values that can be corrected.

**☐ Step 17 — Someone must actually use the application before anyone goes home.**
*Who:* the server person, with one staff member who knows the screens.
*What:* log in; **refresh the page once** (this alone proves the nginx fallback); open the Dashboard, Sales Overview, Stock Norms, Targets, Customer 360 and the Vendor pages; add and immediately delete one test staff member (this proves the audit table landed); open one vendor product photo from before May 2026.
*Why here:* because **the application does not check its own database at boot.** The only thing that stops it starting is a missing or weak `JWT_SECRET`. It starts happily on a half-migrated database and prints a clean, reassuring log.
*If skipped:* a deploy that missed even one file passes every earlier check and is discovered days later by staff — by which time any lost stock days cannot be recovered. Any "not configured" message or blank screen means a file did not apply: go back to step 10.
*Undo:* not applicable.

**☐ Step 18 — Watch the first night and the first morning.**
*Who:* the server person watches the log live; an admin confirms on screen the next morning. The owner should be told which night is being watched.
*What:* in the log, in order: the stock snapshot line and how many rows were stored; showrooms published as **interim** completeness (that is normal, not a fault); any warning naming showrooms where proof was **rejected**, with the reason; any warning about source codes outside the showroom roster; and the closing line, which must say every expected showroom was captured. **Watch the duration against previous nights** — the new write gate from file 27 means the import now serialises against capacity work. Next morning, **before 10:00 IST**, confirm the midnight fetch completed for every showroom, the 00:35 ledger run finished, and any missing showroom appears in the heal queue rather than crashing the report.
*Why here:* it is the first exercise of the one thing that cannot be repaired later.
*If skipped:* a "successful" stock sync can be missing an entire showroom, permanently. **The completeness retries stop at about 09:48; the hard deadline is midnight.** A showroom missing at 09:45 needs a human, that day.
*Undo:* **none. This is the one category of damage in the whole system that no backup, no rollback and no amount of later work can undo.**

> **Two things make step 18 harder than it should be, and both are on record.** First, **the stock heal queue has no screen and no API route** — sales, payments, Kitty, collections and the ledger all expose theirs to an admin, but stock does not. The only ways to see it are the server log, a direct query on the heal-queue table, or the read-only detector script, which loads the production environment and may therefore only be run by the server person on the server. Second, **nobody is emailed when a stock sync fails or drops a showroom.** The alert-email facility exists and `ALERT_EMAIL` is configurable, but the stock cron never calls it — the only caller in the whole backend is the CRM cron. Until both change, the morning stock check is a **human duty with a name against it**, not a safety net. The owner must decide whose name.

**☐ Step 19 — The first-week business checks, and four things nobody may do yet.**
*Who:* the owner, with the people named below.
*What, in priority order:*

1. **Ordering readiness** (admin, every morning of the first week) — open the capacity review page. Every trading showroom must read "Can order". `interim` is normal and is never reported as verified. A selling showroom still missing, incomplete or stale after about 10:00, or named with an unmapped source category, **cannot place vendor orders at all** until that category name is added to the category master exactly as the source spells it.
2. **Total Sales, bills and average ticket** (owner with one showroom manager, first full day) — pick one showroom and one closed day and compare all three with that showroom's own day book. Everything else in the app is built on this number.
3. **The five category buckets must add up to Total Sales** (owner, on screen) — and look at how big Unclassified is. A large Unclassified means production category names are not mapped, which understates Diamond and Antique and feeds straight into manager payouts.
4. **Stock value, pieces and dead stock %** (owner with a showroom manager) — one showroom, one category, against that showroom's own stock report. Pieces include reserved and in-transit (OQ-09); dead stock is the share of value at 365 days or older.
5. **The order allowance on one real norm scope** (owner or inventory admin, with a calculator, **before letting staff order**) — norm 100, stock 70, commitment 20 → maximum additional order 10, and 11 must be refused for **every** role including super admin.
6. **The RSO list against the real staff roster** (owner or HR, day one) — every salesperson exactly once, under the right code, at the right showroom. The emp code is parsed out of the POS salesperson name (trailing digits, else leading digits, cast to a number), so leading zeros are lost and a trailing counter number would be misread. **Two people merged into one row means one of them is paid the other's incentive.**
7. **The Daily Ledger** (owner or admin, daily for the first week) — how many rows are WARN or FAIL, and what is in `unknown_out`. `unknown_out` is stock that left with no sale and no transfer recorded anywhere: **it is the shape shrinkage takes in this ledger.** `SKIP_STALE` is not a fault — it means the ledger refused to guess.
8. **The first month-end payout** (owner with whoever calculates incentive today, **in parallel with the old method, not instead of it**) — hand-work two salespeople end to end, check the manager below-80% gate fires on the diamond and antique heads only and **not** where no sale target is saved, and check the Kitty slab comes from gross while the rupees come from net. **Before pressing Finalize, save or print the payout screen.** Finalizing deletes and rewrites that month's snapshot; a wrong finalize is correctable by re-finalizing and the superseded figures survive in the change log — **but a payment already made cannot be un-made by the app.**

*Four things nobody may do yet:*
- **Do not delete or rename a product category.** Today, deleting one — or merely correcting its spelling — rewrites **every historical stock snapshot row** for that category with no date limit, and nobody is told. It is reversible in principle only if someone knows it happened and knows the exact old spelling. When the guard is deployed and proven, the rule becomes **deactivate, never delete**. This instruction must reach everyone with admin access.
- **Do not press Export on the Customer MIS** on the real customer base during business hours. It currently rebuilds the entire all-history aggregate once per 15 customers. This instruction has to reach whoever has the button.
- **Do not rename a role string**, ever, and never fold roles into departments.
- **Do not re-enable the vendor draft cleanup job.**

*Undo:* these are checks, not changes.

---

> ### ROLLBACK RULE
> **There is no undo.** The runner keeps no record of what it applied, there are no down-migrations anywhere in the repository, and several steps cannot be reversed by re-running — a dropped unique constraint, deleted duplicate rows, a rewritten table. If the run fails and re-running the whole command does not fix it, the **only** way back is to restore the step-6 backup and start the old code again. Everything staff did after that backup is lost, which is exactly why the application is stopped before the backup is taken. **Decide before you start who is allowed to make that call.**
>
> And one thing no rollback touches: **a lost stock day cannot be recovered.** The source procedure returns today only — no date parameter, no backfill, no archive, no script. Restoring a backup restores what was captured, not what was missed.

---

### 6.6 Setup and rollback notes for the code itself

- **Reverting a slice:** revert a completed package by the files it lists. **Never reset the worktree** — it holds hundreds of uncommitted changes including the owner's own hand-edits to the vendor-order files on 18-Sep, which are their intent and must never be reverted.
- **Migrations are idempotent and guarded**, so re-running takes no unnecessary lock and re-validates nothing that is already correct — with the one exception named at file 17 of the run list.
- **No destructive legacy backfill is implicit anywhere in this scope.** No historical completed order is ever treated as received.
- **There is no eslint, no tsconfig, no vitest and no hosted CI** — the owner declined them. So there is no lint or typecheck step in this release, and nothing in this document should be read as implying one ran.

---

## 7. Commands actually run, and their results

**Every result below is LOCAL, against disposable PostgreSQL 18.6 clusters on loopback with fixture data. None of it touched production.**

### The environment contract

`backend/test/run-tests.mjs` (`npm test` in `backend/`) enforces it and refuses to run otherwise: `DOTENV_CONFIG_PATH=NUL`, `DB_HOST=127.0.0.1`, `DB_USER=sunaar_test`, `DB_NAME=sunaar_guard_nonexistent` (or the suite's own fresh database), `DB_SSL=false`, `JWT_SECRET=local-test-only-secret`. It also blocks UDP and DNS, so a leak surfaces as `ERR_SUNAAR_TEST_NETWORK_BLOCKED` rather than as a silent connection to something real.

**On the port.** The runner requires a **loopback host**, not a particular port. Rounds up to 20-Sep used `DB_PORT=55432`; the final check of 21-Sep used `DB_PORT=55433`, a second disposable cluster (below). What matters is that the host is loopback and that each suite's `*_TEST_URL` and `DB_PORT` agree.

### Results on record (to 20-Sep)

*Everything in this table is from 20-Sep or earlier and is kept as history. **The 21-Sep run is the section after it** — where the two disagree, 21-Sep is the later measurement.*

| Command | Result | When |
|---|---|---|
| `node test/run-tests.mjs` (full backend suite, 135 files) | **1193 pass, 0 fail, 211 skip**, 0 blocked network attempts, 0 blocked `.env` reads | 20-Sep |
| — the 211 skips | every one is a suite whose own `*_TEST_URL` was not supplied | |
| — one disposable database | `stockReceipt` **41/41** on `sunaar_receipt_test_cleanup_sweep_s2`, created and dropped | 20-Sep |
| — a negative control | the pre-fix migration failed 2 tests exactly as it should | 20-Sep |
| `npm test` in `web/` (unit) | **494 pass / 0 fail**; a later gap agent reports **510/510** | 20-Sep |
| `METRIC_DICTIONARY_STRICT_LINES=1` metric dictionary | **9/9** | 20-Sep |
| CRM PostgreSQL checkpoint | **33/33, zero skips** — `evidence/crm-postgres-verification.json` | earlier |
| Stock / vendor PostgreSQL checkpoint | **32/32, zero skips** — `evidence/stock-order-postgres.json` | earlier |
| Wave-6 re-check (**superseded, do not quote as current**) | backend 957 tests 0 fail; 43 PostgreSQL suites 504/504; 53 browser fixtures pass, sales-audit flaky | wave 6 |
| Runner determinism | two full runs back to back gave identical per-file results (127 files, 1347 tests, 1145 pass, 3 fail, 198 skip, 220 s) | earlier |

**Memory note:** keep `--jobs 1` when free memory is tight. One `--jobs 2` run crashed a suite with `0xC0000409` at about 1.7 GB free. The 18 pre-existing `sunaar_*_test_2026091*` databases must not be reused or dropped — they live on the 55432 cluster, which the 21-Sep run left alone entirely (below).

### The full final check, 21-Sep-2026 — complete, and green

*This replaces the “still to run — the one full final check” section that stood here on 20-Sep, and the partial record that replaced it earlier on 21-Sep. **The check has now run in full and every part of it passed.** All of it is **LOCAL**, on disposable loopback PostgreSQL and fixture data.*

| Check | Result |
|---|---|
| Backend offline suite, full | **154 files, 1247 pass, 0 fail, 245 skip**; `blocked_network_attempts` **0**, `blocked_dotenv_reads` **0**; **exit 0** |
| Web unit tests | **549 pass, 0 fail** |
| `npx vite build` | **exit 0** |
| Database suites | **80 of 80 ran — 1144 tests, 0 fail**; both guard counters **0** |
| Browser fixtures | **115 of 115 ran — 0 fail, 0 skipped**; about **43 minutes** |

Each database suite ran on a **freshly created empty database** which was **dropped afterwards**. This covers **everything, not just CRM**: stock, vendor, training, targets, payments, org, ledger, sales, norms, receipts and the rest. The **245 skips** in the offline suite are exactly those database suites standing down in offline mode — they are the same ones that then ran against a real database.

The browser sweep ran through `web/test/run-fixtures.mjs` on **one** fixture-mode Vite (`SUNAAR_QA_FIXTURE=1`, `SUNAAR_QA_NO_HMR=1`, a dead proxy at `http://127.0.0.1:9`, and `assertFixtureServer` confirming `{"fixture":true,…}` before the first browser was opened), **no backend and no database**, one browser at a time behind the free-memory gate, with Vite stopped afterwards. Evidence: `…\68e4b047-84c6-42e2-89cc-851f509d3289\scratchpad\evidence-fullbrowser\`.

**On 115 fixtures rather than the 114 quoted earlier in this document.** `web/test` holds 115 `*.browser.mjs` files and the runner ran all 115. The earlier "114 excluding one baseline file" came from excluding `training-session-protocol-baseline.browser.mjs` by hand; `selectFixtures` in `run-fixtures.mjs` applies no such filter — it selects on the `.browser.mjs` suffix alone — so the baseline fixture is discovered and run like any other. **115 is the runner's own figure** (`node web/test/run-fixtures.mjs --list` prints `{"fixtures":115,…}`) and is the one to quote.

### How the database run happened: the cluster was replaced, not revived

The disposable cluster on `127.0.0.1:55432` **did** crash at **17:33 IST** — an autovacuum worker was killed by exception `0xC0000142`, after which the postmaster failed every child with *“could not reserve shared memory region … error code 487”*. **It was never restarted and never touched again.**

A **second, independent disposable cluster** was created for the run instead:

- data directory `C:\Users\samir\.cache\sunaar-erp-test-postgres\cluster-20260921b`
- `127.0.0.1:55433`, `listen_addresses=127.0.0.1`, `shared_buffers=48MB`, `max_connections=60`
- created with `initdb` (user `sunaar_test`, scram-sha-256), started with `pg_ctl`

Because nothing in the run reached 55432, the **18 pre-existing `sunaar_*_test_2026091*` databases were never connected to, altered or dropped.** They are still on the wedged cluster, and it should be left as it is.

### Two real defects the database run found

Both were **test fixtures that had fallen behind production**, not application defects — and both surfaced only because the suites finally ran against a real database. That is the value of having run them.

1. **A missing `created_date`.** `backend/test/customerWorkflowCallSteps.postgres.test.js` and `backend/test/schemeCallingService.test.js` each built a trimmed `crm.customers` **without `created_date`**, and their own `crm.v_customers` views did not expose it. Production has the column (`backend/db/crm-schema.sql:48`) and the real view exposes it (`:247`). The calling path reads it for **“Customer since”** (OB-30, `OWNER_DECISIONS_2026-09-14.md` batch 13). The billing part of the follow-up context therefore failed with PostgreSQL error **42703 (undefined column)**, the whole task detail came back null, and the test crashed. Both fixtures now create the column, expose it in their view and seed real dates.
2. **An expectation that predated OB-30.** `schemeCallingService.test.js`'s scheme-detail expectation was written before the service also returned `customer_since`, `customer_since_status` and a `rollup` disclosure. It was **extended to assert those**, including that with linked IDs the **oldest** creation date leads. It was **not** weakened, skipped or deleted.

After both corrections: `customerWorkflowCallSteps.postgres` **1/1**, `schemeCallingService` **31/31**.

### One transient harness fault, recorded rather than hidden

In one sweep `rosterActiveFilter` failed because the previous run's database had not finished dropping, so the fresh `CREATE DATABASE` did not happen and the suite ran against a stale database. The runner script was hardened to terminate lingering connections before dropping, and the suite then passed **16/16**, as it had in the earlier sweep. **This was a test-harness race, not a product defect.**

### What the green run does not mean

**It is not verification, and it is not deploy clearance.** Nothing here has run against the production PostgreSQL database or the MSSQL source, and no member of staff has used any of it; *Verified* remains empty. **Being on GitHub is not evidence of anything working either** — a push proves only that bytes were copied to a private repository. And a passing suite says nothing at all about the deploy risk in section 6: `origin/main` still holds only 19 of the 38 migration files and a 16-file `migrate.js` of its own, and `migrate.js` still skips a missing file in complete silence with exit code 0. **Take the code from the branch `backup/2026-09-21-erp-rebuild` (commit `88a8cc3`), or copy the working tree. Never `git pull` on `main`.**

Browser fixtures need playwright from `SUNAAR_QA_NODE_MODULES` — **open item U123**, still open. They run at widths 360 / 390 / 430 / 768 / 1024 / 1280 / 1440 / 1920 with every `/api` call intercepted. **Baseline failures must be kept separate from introduced ones**, as the brief requires.

### Screenshots and evidence

`docs/implementation/evidence/` holds per-module browser JSON for shared-ui, crm, session, crm-workflows, receipts, control-migration, dashboard, payments, vendor-*, norm-*, category-norm, order-exceptions, daily-ledger and more. Design-QA canvas-vs-app pairs are in the previous session's scratchpad under `design-qa/<screen>/`. **The 7 final canvas screenshots were captured by another agent on 21-Sep into this session's `design-qa/final/`; 8 PNGs were counted there at 18:15 IST — see section 5. Nobody has yet compared them against the canvas, so they are a record, not a verdict.**

### Quantity and financial reconciliation

**None exists.** No quantity and no financial figure produced by this application has ever been compared with a real production number. The brief's acceptance examples (norm 100 / stock 70 / commitment 20 → allowance 10; the 6+6 basket; two concurrent 8s; retry idempotency; receipt 5 moving 70→75 and 20→15 with the allowance unchanged; N18 coverage; the CRM reconciliation set) were exercised **against fixture data only**. Section 6.5 step 19 is how that reconciliation is meant to happen for the first time, on real data, with a human reading it.

---

## 8. What users will notice — release notes in plain words

*(No code terms. This is the part to read out to staff.)*

**Ordering**
- The app now refuses an order that would take a showroom past its norm — for everybody, including the owner's own login. It says why: no norm set, norm is zero, or the amount is over the allowance.
- Pieces that are ordered but not yet delivered are counted against the allowance, so the same pieces can never be ordered twice from two showrooms.
- Vendors can now mark an order as dispatched. It is optional — head office can still complete a confirmed order without it.
- A cancellation after the vendor has confirmed goes through a request and a decision, with the vendor's reference recorded.

**Deliveries**
- Every delivered piece needs its own stock tag. A delivery without tags cannot be posted to stock.
- Weights are recorded for review but are not checked against the order — nothing is refused on weight.
- Extra pieces beyond the order are flagged and held aside, never quietly accepted.
- A reviewer can mark pieces that were already in stock before cut-over as exactly that, kept separate from a normal reconciliation.

**Stock**
- The app now tells you when a day's stock is missing a showroom, instead of showing a total that looks complete.
- It re-tries a missing showroom through the night and into the morning, and then queues it for repair.
- If a showroom's stock cannot be certified — usually because a category name is not in the category master — that showroom cannot order until somebody adds the name. The message says which categories.

**Numbers on the screens**
- An amount the app does not know is shown as "No data", never as zero. A real zero still shows as ₹0.
- The category split always adds up to the sales total, and anything unmapped is shown as "Unclassified" rather than hidden.
- FTD means "For The Day" — one date you choose, shown beside Today and this month.
- Month-to-date includes today and says so, with the time.
- Growth against last month and last year compares only the showrooms present in both periods, so a brand-new showroom does not distort it. The raw figures are shown separately.
- Kitty is never added into sales. Old gold received is never added into sales.
- Every list shows 15 rows a page.

**Customers**
- A customer is identified by their showroom **and** their customer ID — the same ID at two showrooms is two different people.
- The same person's IDs at different showrooms now join up automatically when the mobile number is a real one. Placeholder numbers never join anything. Customer 360 says when a profile was joined by mobile, and an admin can separate them again.
- Any member of staff can mark a customer as do-not-contact, with a reason. Only a branch manager or above can remove it.
- An outbound call to a do-not-contact customer is refused outright; an inbound call is still recorded.
- Logging a call is two steps: did you reach them, and then what came of it. Nothing is pre-selected.
- A thank-you task appears for a new purchase and for a newly opened Kitty — **only once the owner switches it on**.
- Birthdays and anniversaries stay on the celebrations register and no longer clutter the to-do list.

**Downloads**
- If you can see a screen, you can download it, with exactly the same filters, the same scope and the same masking. Every file carries a short note saying what it covers.
- The stock piece list still refuses downloads above about 31,000 pieces.

**Signing in**
- Signing out, changing your password, or an admin resetting it ends your session on **every** device. Updating the app does not sign anybody out.

**Admin screens**
- Every change to a staff member, admin, showroom, category, target or scheme is now recorded — who, what and when. If that record cannot be written, the change is refused rather than made silently.

**Look and feel**
- The whole app is now on the approved "Pearl & Platinum" design. Gold is used only for things you can click.

---

## 9. Open owner questions and the exact remaining blockers

Each row: what it is · what happens if it is not resolved · the workaround already in place · the minimum input needed, and from whom.

### A0. Closed on 21-Sep-2026 — recorded so nobody re-opens them

These were **implemented and tested locally** on 21-Sep. **None of them is production-verified; that level remains empty for the whole project.**

- **HIGH — the cross-product defect in `backend/src/services/crmInsights.service.js` is closed.** `relationshipOwnerSql` now matches **positional `(showroom, code)` pairs** instead of two independent `= ANY()` lists. The old form was a cross product: because a customer code is unique only *within* a showroom (`crm.customers UNIQUE (branch_id, cust_id)`), it could also match a **different real person** holding one record's code at another record's showroom — and since the most recent event wins, that stranger's Kitty enrolment could be displayed as this profile's “Relationship owner”.
- **Closed with it:** a Kitty account that an admin had **moved away** from a customer could still name that customer's “Relationship owner”. The relationship-owner query now reads the **same effective Kitty set** as the Kitty counts and the Kitty list, so the three can no longer disagree about which accounts belong to a person.
- **OB-23's last clause is complete:** the **Customer Directory cohort now reads the linked identity**, so a person linked across showrooms is placed in one cohort rather than one per showroom ID.
- **MEDIUM — the cohort filter and the displayed cohort are now one computation.** They had been two, and could disagree for a scope-limited viewer: the **filter** resolved the `'link'` anchor *inside* the viewer's scoped population, so an anchor at a showroom outside their access was simply absent and the record fell through in silence to "stands alone", while the **display** resolved it unscoped and filtered afterwards. A row could therefore be listed under "First observed" and print "Existing". The **unscoped-then-filter** resolution was made authoritative — identity is a fact about the person, not about who is looking; only that order can compute the "linked IDs outside your access" count the owner requires; and the other caller, `crmCustomerMis.newVsExistingSummary`, already worked that way. The `person_key` CASE now exists in exactly one place (`crmLinkOverrides.identityGroupCtes`) and both statements generate it **byte-identically**. The **data** stays scoped; the row discloses how many linked IDs the viewer cannot open.
- **An empty bordered role capsule next to SIGN OUT is gone.** `web/src/components/AppShell.jsx` and `web/src/components/Sidebar.jsx` rendered the role chip, and the sidebar its role line, even when the user carried no `role_display`. Both are now guarded: no role to show means no chip.

Evidence: the 21-Sep runs in section 7 — in particular `crmCustomer.postgres` **35/35** (the OB-23 subtest included), `crmLinkOverrides.postgres` **24/24** and `customerIdentityLinks.postgres` **13/13**, each on a fresh empty disposable database, inside the complete 80-of-80 database run. The cohort fix was also proved by new database-free tests plus **three red-proofs** — each break applied, run and reverted. The role-chip guard is proved by `npx vite build` exit 0, web units 549/549, and the three fixtures that assert on that markup — `auth`, `pearl-tokens` and `design-r3-g2` — all passing in the 115-fixture sweep.

### A. Work in flight (state at 21-Sep-2026, evening IST)

| Item | Impact | Workaround in place | Minimum input, from whom |
|---|---|---|---|
| ~~**MEDIUM — Customer Directory cohort: filter vs displayed value can disagree.**~~ **CLOSED on 21-Sep** | The two sides were made **one computation**: the **unscoped-then-filter** resolution is authoritative, the `person_key` CASE lives in exactly one place (`crmLinkOverrides.identityGroupCtes`), and both statements generate it byte-identically. The data stays scoped; the row discloses how many linked IDs the viewer cannot open. The OB-22 New-vs-Existing split can now be quoted with the same identity rule behind both the filter and the label | Proved by new database-free tests plus **three red-proofs** (each break applied, run, reverted), then end to end by `crmCustomer.postgres` **35/35** on a fresh empty database | Nothing further |
| **The 15 verified gaps** — fixes in the tree, **now covered by a complete green suite, but still fixture evidence only** | The two that touch stock and money are **GAP-01** (delivered pieces double-counted until someone presses a button) and **GAP-02** (a failed scorecard read silently pays the full un-scored incentive and finalizes it) | Head office clears the "waiting for stock fetch" tab daily; nobody presses Finalize while any "scoring unavailable" state is on screen. The full final check has since run green over this code | Nothing from the owner. What is still missing is **live reconciliation**, which no local suite can supply |
| ~~**The one full final check**~~ — **COMPLETE and GREEN on 21-Sep** | The offline backend suite, the web unit tests, `npx vite build`, **80 of 80** database suites (1144 tests, 0 fail) and **115 of 115** browser fixtures (0 fail, 0 skipped) all passed (section 7). No suite and no fixture is outstanding | The run itself, plus the per-wave and per-module runs listed in section 7 | Nothing further. **This does not reduce the deploy risk in section 6 by one step** |
| **The cleanup check** — **still not run as its own round** | Regressions from the cleanup and design rounds that the existing tests were never written to catch would still not have surfaced. The complete suite passing over the same code is real but different evidence | The full 21-Sep run | Machine time |
| **The 7 final design screenshots** — **captured 21-Sep; 8 PNGs counted, not yet compared with the canvas** | The visual record now exists; what does not exist is a screen-by-screen comparison against the approved canvas | The audit-round pairs, per screen | The folder is named in section 5. **A design reviewer, to look at them** |
| **OB-01 … OB-30** — not started | Thirty owner-settled items unbuilt, including two new capabilities (OB-22 new-vs-existing customer business, OB-23 customer identity and mobile linking) | The decisions are recorded; nothing is lost | Machine time. The items are in the two work files named in `CONTINUE_HERE_2026-09-20.md` |
| **`IMPLEMENTATION_LOG` waves 7–11** — still unwritten. `MASTER_TRACKER` and `SCREEN_COVERAGE` — **updated for the final check** | All three now carry the complete 80-of-80 and 115-of-115 results, and the three routes once reported missing from `SCREEN_COVERAGE` (`/stock/norm-coverage/:main`, `/crm/reception-visits`, `/vendors/capacity-review`) are **all present** — re-checked in the table on 21-Sep. What is still missing is the **waves 7–11, cleanup and design-QA write-ups** in the log | This document records what the log would have said | Machine time, plus a fix to the route generator first — it rewrites `SCREEN_COVERAGE` wholesale and would discard those hand-written rows and the Verification column |

### B. Waiting on the design owner (both optional by their own instruction)

| Item | Impact | Workaround | Input needed |
|---|---|---|---|
| `DESIGN-R3-G1-FU7` | Canvas exactness only — **the defect it describes is already fixed** by the static toolbar | Already fixed | A yes or no from the design owner |
| `DESIGN-R3-G3-FU4` | Byte-identical loading and empty frame heights in the shared table with no pager. Not a defect; the audit never asked for it | — | A yes or no from the design owner, and an owner for the shared table |

### C. Waiting on the owner personally (plain words, no jargon)

> **Three of the rows below are needed BEFORE deploy day, not on it** (they are step 3 of the checklist): the **`SALES_HISTORY_START` date**; the **real first trading date of any showroom whose stock data predates its opening**; and a **yes or no on whether the daily vendor reminder email starts on day one** or is held for 24 hours while the order data is checked. Two of the three are typed into the environment file at step 7 and the third decides whether an outside-the-company email goes out on the first morning. Without them the deploy can still run, but it runs with a known-wrong or blank value in each place.

| Item | What happens without it | Workaround | What the owner must give |
|---|---|---|---|
| **`SALES_HISTORY_START`** | No customer can ever be shown as "Never purchased" — they all read "History unknown" — and the Customer MIS refuses to answer rather than give a wrong number | The honest "History unknown" label | One date: *from which date is the sales data in this system complete and trustworthy?* **A guessed date is worse than none** — it would tell the calling team a long-standing customer has never bought anything |
| **Showroom opening dates** | The app invents shortages for dates before a showroom existed, and those cells sit permanently stuck — a stream of false alarms that trains everyone to ignore the real ones | The heal queue absorbs them, wrongly | For each showroom whose stock data is older than its opening: the showroom name and the date it actually started trading |
| **One sample reception register page** (U266) — **still owed as of 21-Sep** | Walk-in visits and walk-in conversion cannot exist; the CRM screen keeps showing "Customer IDs registered", which people will misread as footfall. **Until the page arrives the importer cannot be matched to the real document**, so every column meaning stays provisional — and visits can never be edited after import (file 20 of the run list) | The import keeps a provisional column-mapping step, labelled as provisional | A photograph or scan of **one filled page** of the real walk-in register, names and phone numbers hidden |
| **Thank-you go-live date** | No thank-you task is ever generated | Deliberate: the feature answers "not configured" rather than misfiring | One date, when the owner is ready for thank-you messages to start |
| **Vendor reminder emails on day one?** | Vendors could receive chasing emails about orders they have already fulfilled — **that cannot be taken back** | The job can be held off for 24 hours while the order data is checked | Yes or no |
| **Advance orders before 1-Jun-2026 stay hidden?** | Staff may report that older orders have "gone missing". Nothing is deleted; they are hidden | — | Confirm: *advance orders booked before 1 June 2026 are not shown on the tracking screen — is that right?* |
| **Kitty pre-matured cut-off of 6** | A wrong cut-off changes which schemes count as pre-matured, which moves the Kitty figure staff are measured on | The default of 6 | Confirm the number |
| **Kitty amount field meanings** | Customer 360 shows no paid-to-date, due, overdue or redeemed figures | Fields are shown under their source names, labelled as such | What each field means in business terms |
| **Acceptable downtime window** | The deploy cannot be planned | — | Plain words, e.g. "after closing, any night" |
| **The legacy photo backfill** (deferred 20-Sep) | The old vendor photos keep depending on a server setting rather than on the app's own guard | The app's guard, plus the nginx confirmation at step 14 | A decision, whenever the owner wants |
| **Who owns the morning stock check** | The one failure that is permanent has no automatic alert and no screen | A named human doing it by about 10:00 | A name |

### D. Waiting on the server person (in writing)

| Question | Why it matters |
|---|---|
| **OQ-17 — does production nginx serve `/uploads` straight from disk?** — **still open; needs production access** | **What must be confirmed in writing, by someone who can read the live nginx configuration: (a) that production nginx has NO `location /uploads` block serving files from disk, and (b) that both `/uploads` and `/api/photos` are proxied to the Node app**, so the app's own signed-link check actually runs. That guard returns 404 without a valid signed link, before any database read — but a disk-serving `location` block never reaches the app at all. **Only pre-May-2026 vendor product photos still sit on disk; everything newer is BYTEA in the database (`vendors.product_photos.file_data`) and cannot be reached this way at all.** **No nginx configuration exists anywhere in this repository**, so this cannot be answered from the code. **Until it is answered, assume the on-disk photos are reachable by anyone holding a URL.** The permanent fix — backfilling the legacy on-disk photos into the database — **the owner deferred on 20-Sep (“not now”)**, so the nginx answer is the whole of the control today. |
| What is `proxy_read_timeout` on `/api` today? | If it is the 60-second default, the ~70-second stock call and every long report return a 504 while the work actually completes |
| Is `client_max_body_size` already 50m? | Photo uploads otherwise fail with an nginx error the app never sees |
| How many proxy layers sit in front of Node? | The app trusts exactly one. More, and every network rate limit is mis-keyed onto one address — and one typo could lock out every showroom |
| Which domain serves the web app, and which serves the API? | The two configuration files disagree, and the value is **compiled into the bundle** — it must be settled before the build |
| Where is nginx's document root? | Nothing in any deploy command copies the build anywhere |
| Is the SPA fallback present? | Without it every refresh shows raw JSON |
| What does production `backend/.env` contain today? | It was correctly never opened here, so nobody can say which variables are already set or stale |
| Is pm2 running one process or several? | The cron lock makes several safe, but the live-update caps are per process |
| Does the legacy photo folder really sit at `/opt/sunaar-erp/uploads`? | Wrong path = every old photo silently broken |
| Which of these migrations does production already have? | The three May-2026 files were applied once by a one-off script. **If the ledger tables are in fact absent, file 37 of the run list silently does nothing and the ledger safety net is not fixed** |
| Does `inventory.stock_snapshots` already use the widened key? | If not, two full duplicate scans of the biggest table run on this deploy |
| What is the PostgreSQL major version? | It decides whether adding a column with a default rewrites the whole table |
| Row counts for the big tables | Three steps scale with table size and none can be estimated from the repository |
| What time do the real crons run on the server? | The repository only says the completeness retries stop at 09:48 IST |
| Is there a verified, tested backup? | The run has no other way back |
| Which Node major version does the API run on? | `backend/package.json` has no `engines` field, so nothing states or enforces it |

### E. Read-only production queries nobody has run

| Query | Why it matters |
|---|---|
| **What do salesperson names actually look like in the sales source?** | The emp code is parsed out of the name — trailing digits, else leading digits, cast to a number. Leading zeros are lost; a trailing counter number would be misread. **This is the highest-value unknown on the whole list, because it lands directly on payroll and is invisible on screen.** |
| **What category values do the stock and sales sources actually return, and is every one mapped exactly?** | An unmapped stock category blocks a whole showroom from ordering; an unmapped sales category lands in Unclassified and understates Diamond and Antique, which feeds manager payouts |
| **How many occasion dates carry a placeholder year, and which value is used?** | Only ever tested against the fixture value 1900-08-15. A different convention means nonsensical ages on the celebrations list |
| **How long does the Customer MIS take on the real customer base?** | Measured only on a synthetic 50,000-customer set: 8.7 s for all showrooms, 0.7 s for one. A precomputed per-customer summary would fix it permanently but is a new database object and needs the owner's approval |

### F. Known and accepted

| Item | Status |
|---|---|
| `ALLOW_SSE_QUERY_TOKEN=1` for exactly **one** release | Set it at this deploy, write down the date, remove it and the old code path at the next one |
| `core.v_active_branches` has no `is_active` filter in production | Handled in the reads, not in the view. **Not every read was audited** — the norm-coverage reader, the stock insights joins, the scheme-calling services and the branch roster service are named as unchecked. This only bites the day somebody deactivates a showroom; when that day comes, walk every roster, dropdown, filter and count |
| The stock heal queue has no screen and no API route | Named human duty, section 6.5 step 18 |
| No stock-failure alert email | Same |
| Vendor forgot-password patch unapplied | The `password_resets` CHECK still refuses it |
| "Mark dispatched" in What Is Sold | Blocked until that report maps the dispatched state |
| No axe runner installed | **No accessibility claim can be made.** `axe-core` is approved (U105) but has never run |
| No lint, no typecheck, no CI | The owner declined them; nothing in this document implies one ran |
| `RULEBOOK.md` and `UI_CHECKLIST.md` say indigo | Documentation drift. **The code says Pearl**, and OQ-18 settled it |
| The body-text `12px !important` pin | Unconfirmed whether it was removed when U044 moved body text to 13px/12px |
| `MASTER_TRACKER.md` says the stock procedure "omits unreachable branches and cannot alone certify a complete current snapshot" | A later finding says the procedure is **slow (~70 s) but does return N18**. The two statements in the repository contradict each other, and settling it would need the procedure to be run, which was forbidden. **Treat both as open.** |

---

*Written by the deploy and handover phase of workflow run `wf_79e893f4-713`, 20-Sep-2026. **Corrected 21-Sep-2026** in session `68e4b047-84c6-42e2-89cc-851f509d3289`: the migration count (36 → 38) and the whole file table, the git position in step 1, the test-file counts in section 2, the schema counts in section 6.2, the screenshot folder in section 5, section 7 rewritten as a record of what did and did not run, and section 9 brought up to date.*

***Corrected again later on 21-Sep-2026, in the same session, once the full local check finished.*** *What changed: section 7 now records a **complete** run — 154 files / 1247 pass / 0 fail / 245 skip offline, **80 of 80** database suites (1144 tests, 0 fail) on a second disposable cluster at `127.0.0.1:55433`, **115 of 115** browser fixtures (0 fail, 0 skipped), web units 549/549 and `npx vite build` exit 0 — together with the two fixture defects the database run exposed, the one harness race, and the reason the fixture count is 115 rather than 114. The opening section's items 1 and 4 are closed; the late MEDIUM in section 9A is closed; the git position in step 1 records commit `f0246e5` and a clean tree.*

***Corrected once more on 22-Sep-2026, in the same session, after the owner had the work pushed.*** *One fact changed and one passage followed it. The branch `backup/2026-09-21-erp-rebuild` is now on GitHub at **`88a8cc3`** in the **private** repository `vipin-anvatrix/Sunaar-The-Jeweller-ERP`, and the working tree is clean, so the remote branch is an exact copy of the tested tree. **Step 1's recommended route therefore changed from "copy the working tree" to "fetch and check out that branch"**, with the exact commands, a commit check, and a caution about local modifications and detached HEAD on the server; copying the working tree is kept as the stated fallback. Section 7's "what the green run does not mean" and this footer were brought in line. Verified on the **remote** ref: `git ls-tree -r --name-only origin/backup/2026-09-21-erp-rebuild backend/db/migrations/ | wc -l` → 25; `git show origin/backup/2026-09-21-erp-rebuild:backend/db/migrate.js | grep -cE "^\s*'[^']+\.sql'"` → 38; `git cat-file -e origin/backup/2026-09-21-erp-rebuild:backend/db/migrations/2026_09_15_session_version.sql` → exists.*

***What deliberately did NOT change: the deploy warning.*** *Step 1 is still a blocker. `origin/main` is still at `e3b864e` (7-Sep-2026), still holds only 19 of the 38 files and a 16-file `migrate.js` of its own; `migrate.js` still skips a missing file in complete silence with exit code 0; `session_version` is still absent there, so a `main` deploy still ends with nobody able to log in. **A `git pull` on `main` is exactly as fatal as it was yesterday — only the recommended route changed, never the danger.** Step 2's count of 38 is untouched and is still the only real safety net. **Being on GitHub moves nothing into *Verified*** — nothing has run against production and no member of staff has used any of it. Still open and untouched: **OQ-17**, **U266**, the **three deploy-day owner answers**, and the **cleanup check**.*

***Nothing in this document was verified against production, because nothing in this project ever has been.** Implemented, tested locally and verified are three different things, and the third is still empty. A complete green local run is the second word, not the third.*
