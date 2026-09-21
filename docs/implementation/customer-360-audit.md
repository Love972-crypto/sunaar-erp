# Customer 360 implementation checkpoint

Date: 2026-09-13. Scope: existing-table directory, linked profile, lazy history and safe calling navigation, followed by approved durable general follow-ups and manual calls. Production writes, source imports, external calls/messages and deployment have not been performed.

## Accepted scope and schema approval

The user authorized the master implementation and the phased Customer 360 work. During this task, the root agent reported explicit user approval for `crm.customer_tasks`, `crm.customer_calls` and `crm.customer_activity_events`. The existing-table first slice was completed before starting those workflows. **The approved migration now exists as local source, but has not been applied to any database. No financial records changed.**

Customer records (the directory and Customer 360) are open by role under the W8-04 policy, owner decision OQ-05; see "W8-04 role policy (OQ-05)" below. Customer analytics (Customer MIS, conversion, non-conversion, returns and link coverage) remain `super_admin` only. The CRM Dashboard is the exception: owner decision U254 opened it to `admin` as well (`allowDashboardRead` in `crm.routes.js`), while its drill-throughs into Customer MIS and the non-conversion list stay `super_admin` only. The `/crm/customers` and `/crm/customer/*` routes admit every core staff role and the API scopes each one. The scheme workspace offers "Open full Customer 360" only for a customer inside the viewer's own Customer 360 scope, because its calling context loads under the same policy.

## W8-04 role policy (OQ-05)

Owner decision OQ-05 (14 September 2026), implemented in W8-04. Role strings are unchanged.

| Role | Customer records (`CUSTOMER_PROFILE_ROLES`) | Phone and email |
|---|---|---|
| `super_admin`, `admin` | `full_business`: every customer | Full values |
| `branch_manager`, `manager`, `floor_manager` | `authorized_showrooms`: customers of the showrooms in the viewer's current branch assignments | Full values |
| `user` (RSO) | `own_and_assigned_customers`: within the viewer's showrooms, customers the RSO owns, holds a scheme-calling task for, or has an open assigned follow-up task for | Masked, except on the RSO's own assigned tasks (purpose `assigned_call`) |
| Any other role (for example `inventory`, `vendor`) | 403 before any query | Masked everywhere |

- Record scope: `CUSTOMER_PROFILE_ROLES` in `backend/src/services/crmCustomer.service.js`. A role not in that table is refused with 403 before any query.
- Masking: `CONTACT_FULL_VALUE_ROLES` and `CONTACT_VISIBILITY_POLICY` in `backend/src/services/contactPrivacy.service.js`. `floor_manager` is in the manager group, so it sees full values. Exports use the same masking as the screen (OQ-17).
- Analytics stay CEO-only: `CUSTOMER_ANALYTICS_ROLES = ['super_admin']` in `crmCustomer.service.js`. `assertCustomerAnalyticsAccess` guards the Customer MIS and link coverage (`GET /api/crm/customers/coverage`, through `customerCoverage`). OQ-05 opened customer records, not the cross-showroom analytics, which have no per-showroom scope.
- Linking or unlinking a bill or Kitty account is a separate rule (`super_admin` and `admin` only); see "Owner decision: bill and Kitty link corrections" at the end of this file.

## Module status

| Module / route | Existing issue | Data / API work | UI work | Priority | Status | Verification |
|---|---|---|---|---|---|---|
| `/crm/customers` | No general customer directory; W4-05 found substring-only search, one showroom, four sorts and a per-customer LATERAL | Whitelisted server filters (showrooms, owner, cohort, inactivity, Kitty, callback, outcome, occasion), grouped segment CTEs, ranked exact search, unlinked-bill matches, link coverage endpoint, shared-mobile section; fixed 15 rows; page clamp | Filter bar with chips, new columns and mobile card fields, match context, "Open profile" for one exact match, collapsed Data coverage, criteria kept in the page's own history entry | P1 | W4-05 implemented; unit, real-SQL and browser checks passed | See "W4-05 customer directory checkpoint" below; EXPLAIN on a synthetic 50k-customer fixture; live source validation pending |
| `/crm/customer/*` | All bill history eagerly loaded, lifetime claims, page-local controls | Optional `summaryOnly`; paginated related-record reader | Shared cards/table, honest history basis, all 16 payment modes including negative movements | P1 | Implemented; isolated tests passed | Summary-only and bill projection tests; synthetic browser passed all eight widths; live source validation pending |
| Profile Kitty section | Only a membership badge | Exact branch + customer ID into existing account snapshots | Lazy, paginated current/retained source history; no fabricated ledger balance | P1 | Implemented; isolated tests passed | Leading-zero account/customer IDs; actual allocation ledger unavailable |
| Profile calls section | Separate workspace without profile call history | Read existing append-only scheme events by exact customer key | Lazy paginated history, callback date and agent; exact-filter workspace navigation | P1 | Implemented; isolated tests passed | Existing append-only tests plus exact-filter validation |
| General callbacks/tasks `/crm/follow-ups` | Scheme-only DATE callbacks and one overloaded status | Approved task/call/event migration, scoped APIs, version locks, duplicate-submit protection, append-only history | Fixed-15 queue, create drawer, manual call form, schedule/reassign/cancel/reopen actions, volatile drafts | P1 | Implemented locally; migration not applied | Service tests pass; browser failure/retry/draft/version checks passed; real PostgreSQL migration replay, concurrency and scope tests passed |
| Financial ledger / Kitty allocations | No customer receivable/advance allocation or Kitty collection ledger discovered | No guessed tables/amounts | Explicit source-unavailable coverage | P1 | Source blocked | Requires authoritative source/contract |
| Customer MIS/inactivity | No customer purchase-history report | Invoice-grain observed qualification and unambiguous identities; full available lookback; roster coverage | Fixed-15 customer cohorts, exact 3/6/12-month ages, reconciliation, lazy bills | P2 | Implemented for observed purchases; actual new/inactivity status remains unverified | See customer-mis-contract.md; unit/browser and real PostgreSQL reconciliation fixture passed |
| Thank-you tasks | No thank-you task generator | `backend/src/services/crmThankYou.service.js` (W9-05) generates tasks for a new purchase and a new Kitty account opened (OQ-02, OQ-15); never maturity, closure or redemption. Go-live flag, authoritative-source rule, recorded gaps and an admin backfill that is previewed first | Tasks appear in the follow-up queue | P2 | Implemented (W9-05); triggers settled by OQ-02 and OQ-15; the six working rules owner-confirmed on 19-Sep-2026 (U186) | See "Thank-you tasks (crmThankYou.service.js)" below and in [customer-mis-contract.md](customer-mis-contract.md) |
| Reception visit imports | `customer_reference.referrals` is a referral register, not a visit table | OQ-03 approved `crm.walkin_visits` and `crm.walkin_import_batches`; `receptionVisits.service.js` (W11-01) previews, stages and publishes an uploaded register | Import with a column-matching step | P2 | Implemented as provisional; the register column meanings wait on one sample page from the owner (U266) | See "Reception register" in [customer-mis-contract.md](customer-mis-contract.md) |

Implemented, unit-tested, browser-tested and real-data reconciled are separate states. A passing stubbed service test does not prove live SQL, source coverage or financial reconciliation.

## Relationship map

| Source → target | Keys / grain | Cardinality and scope | Matching / coverage | Limitations |
|---|---|---|---|---|
| CRM source → `crm.customers` / `crm.v_customers` | `(branch_id,cust_id)`; `unique_customer_id=branch_id/customer_id` | One master record per showroom-local customer ID | Existing source namespace/branch mapping; text IDs retained | Same real person across showrooms is not automatically merged |
| Customer → `payments.v_bill_net` | Exact `unique_customer_id` | 1:N bills in the matching showroom scope | Canonical existing key only | Bill view uses MAX customer identity across payment docs; conflicting bill/customer source rows require a separate reconciliation audit |
| Bill → `sales.v_transactions` | `unique_bill_id=FY/branch/invoice` | 1:N item/return lines | Existing generated/view keys | Cross-FY returns are documented as potentially split; no name/date-proximity matching added |
| Bill → payment-mode amounts | Aggregated `net_*` columns of `payments.v_bill_net` | One bill with 16 mode/adjustment aggregates | All supported columns surfaced, including COA/GRN/IBT/SEP and signed movements | Credit, advances and adjustments are not equivalent to cash received or an allocation ledger |
| Customer → `kitty.scheme_customer_accounts` | `_branch_id=branch_id AND customer_id=cust_id` | 1:N retained account lifecycle snapshots | Exact ID equality; leading zeros retained | Counts/dates from source; no individual collections, partial allocations or redemption ledger |
| Customer → `crm.scheme_call_tasks` → `crm.scheme_call_events` | Branch + customer; `events.task_id=tasks.id` | 1:N tasks; 1:N append-only attempt/update records | Existing monthly scheme calling workflow | Existing callback DATE has no time; separate source preserved |
| Customer → `crm.customer_tasks` | `tasks.customer_id=customers.id`; external links retain exact branch/customer key | 1:N general tasks, scoped by customer branch and assignee | Foreign key, explicit task state and due timestamp | Local migration must be applied before use; no event backlog generated |
| Task → `crm.customer_calls` / `crm.customer_activity_events` | Exact task ID; service copies its customer ID; event links optional call ID | 1:N manual attempts and actor-attributed immutable history | Task lock + expected version; request key/hash and event saved in the same transaction | Manual attempt timestamp is time logged; no provider connection/duration or retroactive attempt-time entry |
| Customer → `crm.celebrations` | Branch + customer + occasion date | Per-day celebration state | Existing separate celebrations workflow | Not merged into a fictitious call-event history |
| Showroom filter → `core.v_active_branches` | Branch master ID | Every active showroom, including no CRM records | Roster is the source | Registered/not-trading rows are retained; no new branch literal maps |

No phone/name joins, destructive customer merges, guessed external IDs, or default showroom assignment were introduced.

## Metric dictionary for this slice

| Metric | Formula / source / grain | Date / coverage / treatment |
|---|---|---|
| Linked bill count | Count `payments.v_bill_net` rows for exact customer key | All available linked records; not a verified lifetime or qualifying-purchase count |
| Gross purchase | Sum `gross_invoice_amt` at bill grain | Existing payment-derived gross definition retained |
| Returns | Sum `sales_return_value` positive magnitude; display negative | Existing CRM sign workaround preserved; not `net_corrected` |
| Net purchase | Gross invoice amount minus positive linked sales return magnitude | Per-bill aggregation; no Kitty collections added |
| First/latest linked bill | MIN/MAX `bill_first_date` | Labels intentionally avoid an unverified first/last qualifying purchase claim |
| Payment modes | Existing signed `net_cash`, `net_cc`, `net_cheque`, `net_cn`, `net_neft`, `net_upi`, `net_app`, `net_adv`, `net_bok`, `net_coa`, `net_gep`, `net_grn`, `net_ibt`, `net_sep`, `net_sls`, `net_credit` | No browser recomputation of outstanding/receivable |
| Kitty paid/scheduled/pending installments | Existing source fields | Source snapshot only; never collection divided by installment amount |
| Callback date | Existing `scheme_call_events.follow_up_date` | Logged date only; not a time-aware due/overdue queue |
| Call history count | Number of stored scheme call events | Attempt/update records, not unique customers or connected calls |
| Receivable/advance/Kitty balance | Unavailable | Not inferred as zero or gross minus paid |

Monetary aggregation in the new directory/related readers stays PostgreSQL NUMERIC; frontend Intl formatting rounds only for display. Existing summary float conversion remains a legacy precision limitation. Date/time display explicitly uses Asia/Kolkata. Selected period, historical as-of and business-wide lifetime balances are not claimed.

## Existing lifecycle and next workflow

Existing scheme tasks are unique by `(cycle_month,scheme_account_key)`; current-month source facts can refresh, historical month tasks remain read-only. Calls append an event, retaining earlier remarks and actors; latest event determines the visible scheme outcome. A source account can have retained historical snapshots. Device dialing is a dial intent; live provider status/duration/recording is not invented.

The approved general workflow must separate task state, business outcome and evidenced telephony state. It needs versioned assignment/rescheduling, timezone-aware due timestamps, duplicate-submit/event protection, opt-out enforcement, audit history, and cancellation/reversal handling. Past-date callback validation, concurrent claim/update behavior and reconciliation with existing monthly scheme history remain acceptance requirements. Old sales are never backfilled into thank-you queues automatically: the thank-you generator (W9-05) creates tasks only for events from go-live forward, and any earlier range needs an admin backfill that is previewed first (OQ-02).

### Implemented general workflow

`manual_follow_up` tasks use `open`, `assigned`, `in_progress`, `snoozed`, `completed` and `cancelled`. Completed/cancelled tasks leave active and overdue queues. Assignment is a separately recorded action; rescheduling requires a future timezone-bearing timestamp. Due labels and UI inputs use India time (`Asia/Kolkata`); PostgreSQL stores `TIMESTAMPTZ`. Calendar validation rejects invalid days, missing timezones, 24:00 and past times. A manager can cancel with a reason or reopen a closed task with a new future due time. Closed tasks reject further calls/edits until reopened.

Each mutation locks the task row, checks its expected version, appends an event and commits atomically. A request key is serialized with a transaction advisory lock; its fingerprint includes actor, operation and payload. An identical retry returns the earlier result, while changed content using that key gets a conflict. Competing edits of the same version cannot silently overwrite each other. The call row, next task state and history event use one transaction. Database triggers additionally reject updates/deletes to call and activity rows.

Business outcomes such as no-answer, follow-up and resolved do not imply a provider connection state. Manual input rejects duration/provider evidence fields. Contact preference remains explicitly unknown because no authoritative preference source was discovered. No dial, WhatsApp, email or provider integration was added; external-contact enforcement remains a separate source/integration requirement.

Admins see permitted administrative data; branch managers/managers/floor managers are constrained by their current branch assignments. Regular employees see tasks assigned to them, plus unassigned tasks for their own RSO customers, within their branch scope. Creating a task requires scoped customer access; assignees must be active eligible staff assigned to that showroom. Only managers can reassign/cancel/reopen. Vendor accounts fail before workflow queries. Opening the full Customer 360 from a task follows the W8-04 role policy below, not task visibility.

Action drafts retain their original version through background refresh. Entries and retry keys survive row collapse, filter/page changes and internal navigation in an account-scoped React Query memory cache; no customer draft is placed in localStorage/sessionStorage. Save or explicit draft discard clears it. Reload warns while a draft remains; logout clears the cache through the root-owned auth change. Failed saves retain the entries. A conflict offers an explicit latest-task review before retry. Create drawers use the shared nested confirmation dialog for discard.

The new queue links existing scheme history separately rather than copying it into synthetic general calls. Automatic reassignment on upstream RSO changes, bulk imports and visit reconciliation remained outside this general workflow phase. Thank-you automation for new purchases and new Kitty accounts, with its previewed admin backfill, came later in W9-05 (see "Thank-you tasks" below). The subsequent observed-purchase MIS slice is documented in `customer-mis-contract.md`.

### Thank-you tasks (crmThankYou.service.js)

The generator exists (`backend/src/services/crmThankYou.service.js`, W9-05). The full contract is in [customer-mis-contract.md](customer-mis-contract.md), section "Thank-you tasks (crmThankYou.service.js)". In short:

- **Triggers (OQ-02):** a new purchase (an eligible bill directly linked to one customer of the same showroom) and a new Kitty account opened. Never maturity, closure or redemption.
- **Assignee and due time (OQ-02):** the RSO on the bill (largest positive line value; ties go to the lower emp code) or the Kitty enrolment RSO, when exactly one active employee of the showroom has that emp number; otherwise the task stays open for the showroom. Due 24 hours after the end of the event's India business day.
- **Go-live and backfill:** nothing is generated before the `crm_sales_thank_you_go_live` flag. Days the job will never generate are recorded as gaps until an all-showroom admin backfill, previewed first, covers them (at most 31 days per backfill).
- **Authoritative source:** a sale counts only after a month sync covered its date; a Kitty opening only after a full Kitty snapshot finished after that day. Intraday refreshes never qualify an event.
- **Reversals (OQ-15):** a fully returned, reversed or no-longer-qualifying bill, or a changed customer link, moves a pending task to **needs review** with the reason. Tasks are never auto-cancelled or deleted, completed tasks are never touched, and a sync outage is not a reversal.
- **Contact restriction:** contact-restricted customers are skipped and counted.

Reception-register visits are a separate item: OQ-03 approved their storage and a provisional import exists, but the register column meanings still wait on one sample page from the owner (U266).

## Confirmed defects and unresolved source conflicts

1. The older connection rulebook's section 6 uses customer-created date for new/returning customers; the newly supplied briefs require first qualifying purchase. New customer MIS must follow the newer request and retain unknown/incomplete-history buckets.
2. The same older rulebook contains outdated cross-FY return examples and known-broken `net_corrected`/return flag examples. Section 7a explicitly documents signed qty + signed price double counting. The existing CRM gross-minus-return workaround was retained; a permanent view migration needs coordinated sales/payments reconciliation.
3. CRM dashboard branch rows currently anchor facts, omit no-data roster branches and coerce missing metrics to zero. Scoped dashboard parameter arrays also repeat `$3` values. These issues were reported to the root agent and remain outside this first profile slice.
4. `payments.v_bill_net` customer identity selects MAX over payment records. The slice does not repair ambiguous/mismatched source documents; actual conflict counts require a read-only data audit before claiming financial correctness.
5. The source lacks a verified ledger for customer outstanding, unallocated credit, detailed Kitty allocations/redemptions, and a verified finalized-sale event. UI explicitly reports unavailable sources.
6. Resolved: the new-Kitty thank-you trigger means a new Kitty account opened (owner decisions OQ-02 and OQ-15), never maturity, closure or redemption. The generator is `crmThankYou.service.js` (W9-05); see "Thank-you tasks" above.
7. Existing scheme call mutation accepts historical dates and has no version check; the new profile reader does not claim to resolve callback lifecycle integrity.

## Design and behavioral ownership

Read the root AGENTS, user briefs, connection rulebook, VISION, AI_EXECUTION_RULES, ANTI_PATTERNS, DESIGN_SYSTEM, RESPONSIVE_RULES, COMPONENT_RULES, LAYOUT_ENGINE, STATE_PATTERNS, UX_RULES, ACCESSIBILITY and COPY_GUIDELINES; both Frontend Design and Frontend Design Premium skills were applied. Existing runtime token ownership remains authoritative. Root owns shared `DESIGN.md`/global design reconciliation.

| Capability | Owner / chosen behavior |
|---|---|
| Controls | `AppButton`, `AppInput`, `AppDropdown`, `AppTextarea`, `AppDatePicker` |
| Search | IME-safe debounce + Enter/clear; React Query keys + AbortSignal ignore/cancel superseded requests |
| Filters | `AppFilterBar`, inline desktop and shared drawer on mobile |
| Lists | `AppDataTable`, `MobileDataCard`, attached fixed-15 pagination |
| Details | Shared `SectionCard` disclosure; unopened Kitty/call children do not mount or fetch |
| State | `AsyncContentRegion` / `AppDataTable`, inline errors/retry and stale-data notices |
| Navigation | Real directory/profile links; directory criteria in transient router state, no persistent search PII |
| Editing | Shared `FormDrawer`/`ConfirmDialog`, form-owned validation, future IST due date/time, in-memory account-scoped drafts |
| Visuals | Oswald and existing theme/responsive tokens; no parallel theme or new package |

## Verification evidence and runnable checks

Canonical UI Map for this read-only slice:

| Capability | Canonical owner | Source of truth | Allowed variants | Verification |
|---|---|---|---|---|
| Select/Listbox | AppDropdown / SearchableSelect | COMPONENT_RULES.md and runtime implementation | Authored, searchable | Build passed; directory/MIS/workflow popup and mobile checks passed; legacy table popup issue under shared repair |
| Form | AppInput / AppTextarea / AppDatePicker / FormDrawer / ConfirmDialog | COMPONENT_RULES.md and runtime implementation | Directory filters and manual workflow forms; noValidate and explicit validation | Build/service tests pass; synthetic failure/retry, nested discard and draft navigation checks passed |

Baseline targeted CRM tests: **10 pass / 1 fail**. The failed current-cycle scheme test had a hardcoded August 2026 cycle, now historical; its fake database did not handle the historical coverage query. Updated that fixture to `currentCycleMonth()`, retaining historical coverage tests.

After changes:

```powershell
Set-Location 'D:\Apps\Sunaar The Jeweller ERP\backend'
node --test test/crmCustomerMis.test.js test/crmCustomerMis.postgres.test.js test/customerWorkflow.test.js test/customerWorkflow.postgres.test.js test/crmCustomer.test.js test/schemeCallingService.test.js test/crmNonConversionPagination.test.js test/crmRemainingPagination.test.js
```

**33 passed, 0 failed, 0 skipped** with both real PostgreSQL integration fixtures enabled. Coverage includes authorization before database reads, exact ID matching/leading zeros, bill/account search relations, fixed-15 paging and out-of-range clamp, roster-only showroom options, all payment modes, gross/return/net SQL expressions, lazy summary bill loading, invalid input rejection, append-only scheme history and historical month restrictions. New workflow tests cover task-state/outcome separation, future timezone validation, request deduplication, version conflicts, active/overdue exclusions, branch/assignee scope and manager-only lifecycle actions. Relevant backend/API files passed `node --check`; CRM tracked diffs passed `git diff --check`.

Both guarded integration fixtures ran successfully on dedicated PostgreSQL 18.6 at 127.0.0.1:55432 using empty owned `sunaar_crm_test_20260913` and `sunaar_mis_test_20260913` databases. Application DB fallback variables were explicitly set to that test server and `DOTENV_CONFIG_PATH=NUL` prevented project environment use. Actual migration replay, simultaneous create deduplication, competing task version writes, branch/assignee permissions, append-only triggers and imported-bill reconciliation passed. One test compared PostgreSQL Date objects with JSONB ISO strings; it now compares the serialized HTTP response, which was already equivalent. Both fixtures removed only their owned schemas, and read-only cleanup checks found zero remaining business tables. Evidence: `evidence/crm-postgres-verification.json`. This proves synthetic SQL contracts and locking behavior, not production source completeness, performance or financial reconciliation.

Follow-on DATE output hardening keeps date-only metadata as exact `YYYY-MM-DD` strings/null through SQL output casts: customer creation/birthday/anniversary, first/last bills, Kitty calendar fields, scheme follow-up/cycle month and MIS history/roster fields. Existing TIMESTAMPTZ timestamps remain ISO instants. All qualifying financial conditions, date filters and database date ordering are unchanged. The combined **33/33** rerun includes a real PostgreSQL fixture with the Node host timezone changed to `Pacific/Auckland`, proving exact MIS/bill/roster JSON dates despite the raw DATE-to-UTC previous-day conversion. Directory/profile/Kitty query contracts are also checked for DATE casts and untouched timestamp fields; no extra live source coverage is claimed.

`npm run build` in `web` passed at the latest CRM checkpoint (704 modules). The scoped strict premium audit in `customer-ui-static-audit.json` now has **0 errors, 0 warnings and 0 unresolved findings** after canonical Celebrations/CrmShared controls replaced the remaining native date/select/textarea controls. No lint/typecheck script is configured in `web/package.json`.

Synthetic directory/profile and follow-up/MIS browser checks passed at 360, 390, 430, 768, 1024, 1280, 1440 and 1920 widths. `web/test/crm-workflows.browser.mjs` covers failure/retry with stable request UUID, draft survival through internal navigation, explicit stale-version review, clear-on-success, separate manual outcome/task state, active-queue removal and staff control restrictions. Initial loading, empty and error table heights match at 360 and 1440. Reports and synthetic screenshots are in `evidence/crm-browser.json` and `evidence/crm-workflows-browser.json`; all API traffic is mocked and other external requests blocked. Live source/SQL reconciliation is not claimed.

Browser verification: open `/crm/customers`; search by customer/bill/account; change showroom/sort/page; open a profile and return to the preserved list; expand bill payment details, Kitty accounts and calls; open the calling workspace and verify the exact branch/customer chip; test empty/error/retry. Check 360, 390, 430, 768, 1024, 1280, 1440 and 1920 widths with long synthetic names/amounts; avoid screenshots containing actual customer details.

## Setup / rollback

No new dependencies, schema names/search-path changes, imports, backfills or production changes. The first slice uses existing tables. The second adds only approved migration source `backend/db/migrations/2026_09_13_customer_workflows.sql`, registered by root after `crm-schema.sql` and depending on the existing `crm.customers`, `hr.employees` and branch definitions. Until applied to an authorized target, workflow API returns a controlled storage-not-configured response. Do not run the general migration runner against an unspecified database.

Root adds `/crm/customers`, `/crm/follow-ups` and correct role gates to route/navigation. Existing consumers of `crmApi.customer(id)` retain the full old response by default; the redesigned profile opts into `summaryOnly=true`. Rollback can disable/revert CRM feature routes and code while retaining all durable activity records. Do not drop populated task/call/event tables as a routine rollback.

### Files created or modified in the CRM implementation

Backend: `src/services/crmCustomer.service.js`, `src/services/crmCustomerMis.service.js`, `src/services/customerWorkflow.service.js`, `src/services/crmInsights.service.js`, `src/services/schemeCalling.service.js`, `src/controllers/crm.controller.js`, `src/controllers/customerWorkflow.controller.js`, `src/controllers/schemeCalling.controller.js`, `src/routes/crm.routes.js`, approved migration above; tests `crmCustomer.test.js`, `crmCustomerMis.test.js`, `crmCustomerMis.postgres.test.js`, `customerWorkflow.test.js`, `customerWorkflow.postgres.test.js`, and the date-dependent fixture in `schemeCallingService.test.js`.

Frontend: `src/pages/crm/CustomerDirectory.jsx`, `Customer360.jsx`, `Customer360.css`, `CustomerFollowUps.jsx`, `CustomerMis.jsx`, `SchemeCalling.jsx`, `Celebrations.jsx`, `CrmDashboard.jsx`, `components/CrmShared.jsx`, `components/customerDisplay.js`, `components/useCustomerDraft.js`, `src/styles/crm-pages.css`, `src/api/crm.js` and `src/api/schemeCalling.js`. Synthetic browser fixtures live in `web/test/crm.browser.mjs`, `crm-workflows.browser.mjs` and `crm-legacy.browser.mjs`. Shared components, route/nav, AuthContext, global styling and migration registration are owned by root, not independently rewritten here.

## Legacy CRM UI cleanup checkpoint

Scope: Celebrations controls/register and shared CRM date toolbar; higher-confidence errors found during local route audit. `Celebrations.jsx` now uses canonical date pickers, dropdown, auto-growing textarea, AppButton and AppDataTable/MobileDataCard. It preserves exact branch/customer/date mutation keys, server scope, past-month read-only locks and the photo-plus-checkbox celebration rule. Call status remains a manual staff entry, not provider evidence. Repeated edits are blocked while the same status request is pending and a failed optimistic change rolls back immediately. Missing photos display unavailable rather than an endless loading animation. Notes/date correction drawers confirm unsaved discard; failed saves retain fields. Breakdown reports start collapsed so staff reach the operational register sooner. Preview object URLs are cleaned up.

`components/CrmShared.jsx` uses canonical date/preset/refresh controls on the five existing analytics/list routes. `CrmDashboard.jsx` replaces its nonfunctional coming-soon showroom action with the implemented purchase MIS, retaining the selected date range and exact showroom filter.

`docs/CONNECTION_AND_CONVERSION.md` still locks legacy “walked-in” to customer-created rows and “ever/never converted” to imported bill existence/Kitty flags. This conflicts with the newer request's visit lifecycle and qualifying-purchase provenance. Those old source definitions, source-view return-sign workarounds, missing-roster behavior and provider/visit claims are recorded as limitations; this UI slice does not silently redefine their queries. The new observed-purchase MIS explicitly uses the newer request and retains unknown history. Legacy page-wide loaders and several custom analytical grids remain separate phased migration work.

Legacy browser verification uses only synthetic API responses in `web/test/crm-legacy.browser.mjs`; all external traffic is blocked. The eight-width populated Celebrations/control/drawer checks and five-route empty checks passed, followed by five-route populated/error/retry and showroom-to-MIS navigation checks at 360 and 1440. That report (`evidence/crm-legacy-browser.json`) records a late harness locator ambiguity from hidden desktop/mobile photo copies; the corrected final-only suite passed in `evidence/crm-legacy-final-browser.json` with zero page errors. It verifies pending status guards, failure rollback, failed notes retry, no write after discarded date correction, past-month read-only/photo failure states, and RSO restrictions. Loading/empty/error register height and top match exactly at 360 (407.64 / 723.80) and 1440 (399 / 529.66).

Verification exposed shared dropdown clipping; root repaired SearchableSelect using a clipping escape without forced clicks or page-level overflow overrides. It also caught this page's mismatched KPI skeleton geometry: matched icons and value line height now reserve the same space. KPI error values remain unknown, and breakdown reports sit below the operational register. These are synthetic UI checks, not provider delivery, live database or imported-history verification.

## W4-05 customer directory checkpoint (15 September 2026)

Findings C360-05, C360-06, C360-10 (directory part), C360-18 (directory part), C360-19, C360-20 (directory part) and C360-24. Files: `crmCustomer.service.js`, `crm.controller.js`, `crm.routes.js`, `web/src/api/crm.js`, `CustomerDirectory.jsx`, `payments-views.sql` and `kitty-schema.sql` (one index each, no table), `crmCustomer.test.js`, `crmCustomer.postgres.test.js`, `web/test/customer-directory.browser.mjs`.

### API contract

`GET /api/crm/customers?q&branchIds&ownerEmpCode&cohort&inactivity&kittyStatus&callback&outcome&occasion&sort&dir&page`. Every value is whitelisted and a bad value is a 400 before any query. The legacy `branchId` still works, and the role check (403) runs before input validation.

| Parameter | Values and meaning |
|---|---|
| `branchIds` | Comma list of at most 100 active showroom ids, bound as one `int[]`. A closed or unknown id is a 400 (see decisions). |
| `ownerEmpCode` | Positive RSO emp code on `crm.customers.rso_emp_code`, or `unassigned`. |
| `cohort` | `existing` / `first_observed` / `unknown`: first observed qualifying purchase (MIS definition) before, within, or absent from the current financial year to date. Never "verified new". **OB-23, 21-Sep-2026: read over the LINKED IDENTITY**, not one customer ID - the earliest qualifying purchase across the linked showroom IDs the viewer can open, using `crmLinkOverrides.identityGroupCtes`, the same rule the Customer MIS "New to Sunaar" basis uses. The row's money and inactivity bucket stay per record and the payload says so. |
| `inactivity` | `within_3`, `months_3_6`, `months_6_12`, `months_12_plus`, `never_purchased`, `history_unknown`: `inactivityBucketSql`, identical to the profile's `classifyInactivity` (PostgreSQL-tested for every fixture customer with and without `SALES_HISTORY_START` and a pending heal cell). |
| `kittyStatus` | `active` (a current actionable row), `closed_only` (every row closed), `snapshot_only` (rows, none actionable, not all closed), `none` (no row). |
| `callback` | State of the earliest open callback: `overdue` (an open task past due, or a scheme date before today IST), `due_today`, `scheduled`, `none`. |
| `outcome` | The later of the latest follow-up call and the latest scheme call event. Values are exactly `customerWorkflow` OUTCOMES plus scheme CALL_STATUSES (a test pins both lists), plus `none`. |
| `occasion` | `next_7` / `next_30`: next observed birthday or anniversary (`crm.next_occurrence` on corrected dates) within 7 or 30 days, today included. |
| `sort`, `dir` | `name`, `last_purchase`, `eligible_net`, `eligible_bills`, `next_callback`, `next_occasion`, plus the pre-W4-05 linked-bill sorts `last_bill`, `gross`, `bills`. `dir` is `asc` or `desc`; NULLs sort last in both directions. |

Response rows add: `match_rank`, `match_type` (`customer_code`, `bill`, `kitty_account`, `mobile`, `email`, `text`), `matched_bills` (FY, showroom, invoice), `matched_kitty_accounts`, `kitty_status`, `open_tasks` / `overdue_tasks` (null, never 0, without task storage), `next_callback_at` with `next_callback_source`, `last_outcome` with source and time, the next occasions with `days_until`, `inactivity_bucket`, `cohort` and `shared_mobile_records`. OB-23 adds `cohort_covers`, `cohort_records` and `cohort_records_outside_scope` per row: which records the cohort covered, how many, and a COUNT ONLY of the linked IDs this viewer cannot open - never silently included and never silently dropped. The envelope adds `exact_match_count`, `unlinked_bill_matches` (bills whose invoice equals the search but link to no directory customer: `sales_only`, `ambiguous`, `blank_customer`, `customer_not_in_master`), `cohort_period` (with `covers`), `directory_basis` (`money`, `inactivity`, `cohort` and the sentence the page prints), `callback_source` (`storage_not_configured` when `crm.customer_tasks` is missing, and the response is still 200), and `sections` (`linked_bills`, `purchase_history`, `cohort_identity`, `callbacks`, `last_outcome`, `unlinked_bill_matches`).

Search rank: 0 = exact customer code (case and leading zeros kept), exact invoice of a bill linked to exactly one customer (any FY or showroom, through `ix_pay_bill_net_invoice`), or exact Kitty account (`idx_kitty_sca_account`); 1 = the last 10 mobile digits when the query has at least 10 digits, or exact email; 2 = substring match on name, code, mobile or email. Invoice and Kitty numbers are never substring-matched.

`GET /api/crm/customers/coverage?branchIds` (super_admin): observed counts per active roster showroom. Every requested showroom is a row even with no data. Counts: `customers`, `bills_direct`, `bills_ambiguous`, `bills_blank_customer`, `bills_unknown_customer`, `sales_only_bills` (`sales.v_bill_net` without a `payments.v_bill_net` row), `kitty_accounts_unmatched`, `scheme_tasks_unmatched`. Also returned: `unbranched_kitty_accounts` by source branch code, `crm_sync` (the latest `crm.sync_log` row; its `skipped` covers the whole sync), `as_of` and bill freshness. Each part is its own statement: a failed part is null, never zero.

`GET /api/crm/customers/records?section=shared_mobile` lists the other in-scope records with the same last 10 mobile digits, labelled "Possible related records — not merged". Filter options now include relationship owners and the cohort period.

### Decisions recorded

- **W1-05, deactivated showroom:** refused. A `branchIds` value that is not `is_active = TRUE` in `core.v_active_branches` is a 400: "Choose active showrooms only. Customers of a closed showroom stay listed under All showrooms." The historical-lookup alternative was rejected because selectors never offer it and a silent list would contradict the roster rule. Coverage applies the same rule.
- **Scheme callbacks** come only from the current monthly register. Earlier registers are read-only, so their old follow-up dates would stay "overdue" forever with no way to act on them. The last outcome reads every register.
- **Cohort period** is the current financial year to date. The directory has no date filter, and OQ-14 defines "new" relative to a period.
- **State in history:** criteria are written into the directory's own history entry with `navigate(replace, state)`, never the URL. Browser Back restores search, showrooms, filters, sort and page; a reload of `/crm/customers` starts clean. The profile's in-page back control belongs to `Customer360.jsx` (W4-04).

### Query shape and EXPLAIN evidence

Statement 1 (page keys): `base` is the scoped customers with their search rank. The segment CTEs (`purchase` from the shared `purchaseHistoryCtesForRoster`, `linked`, `kitty`, `tasks`, `scheme_latest` / `scheme_callback` / `scheme_outcome`, `call_latest`, `occasions`, `heal_gaps`) are added only when a filter or sort needs them, grouped once and hash-joined, with window counts for the total and exact matches. A name sort with no segment filter reads customer keys only. Statement 2 (display) computes the same CTEs restricted with `= ANY(page keys)` for at most 15 customers. Eligible figures still come from `customerPurchaseSummaries`.

Measurements used a disposable loopback database, `sunaar_c360_test_w4_05_perf` (dropped afterwards), with generated volume: 50,000 customers, 200,000 bills, 222,000 payment documents, 510,000 sale lines, 30,000 Kitty accounts, 20,000 tasks and 20,000 calls, 10,000 scheme events, 12 showrooms. `EXPLAIN (ANALYZE, BUFFERS)` execution times are single runs on a shared developer machine and indicate plan shape, not production latency.

| Case | Before (pre-W4-05 SQL) | After (W4-05) |
|---|---|---|
| Name sort, page 1 | count 18 ms + page 1,876 ms; `v_bill_net` Index Scan loops = 50,000 | page keys 57 ms, no `v_bill_net`; display 51 ms (Bitmap Heap Scan loops = 1); full call 173 ms |
| `sort=last_bill` | count 17 ms + page 1,277 ms; `v_bill_net` Index Scan loops = 50,000 | page keys 178 ms, one `v_bill_net` Seq Scan loops = 1, no correlated SubPlan; full call 426 ms |
| Exact invoice search | substring: count 222 ms + page 179 ms, two correlated SubPlans each | page keys 50 ms (`ix_pay_bill_net_invoice`, loops = 1); unlinked-bill lookup 0.4 ms; full call 166 ms |
| Formatted phone search | not supported | page keys 62 ms; full call 192 ms |
| `callback=overdue` | not supported | page keys 52 ms; full call 290 ms |
| `kittyStatus=none`, sort next occasion | not supported | page keys 344 ms; full call 254 ms |
| `outcome=no_answer` | not supported | page keys 153 ms; full call 191 ms |
| `inactivity=months_3_6` | not supported | default planner: 254,006 ms. Shipped: 5,461 ms full call |
| `sort=last_purchase` / `cohort=existing` + `sort=eligible_net` | not supported | shipped: 9,021 ms / 9,697 ms full call |
| Link coverage, all showrooms | not available | 411 ms full call |

The 254-second plan: PostgreSQL estimates the grouped purchase CTE at about 1 row, because the join of `source_bills` to `payments.v_collections` on the computed `unique_bill_id` has no usable statistics. It then chose a Nested Loop against the 50,000-row `base`. The shared roster-wide `qualified_bills` on its own takes 13.1 s with the default planner and 8.3 s with hash joins only, with identical per-customer fingerprints (24,996 customers, 198,000 bills). The customer-keyed `qualifiedBillsSql` fed all 50,000 keys was stopped after 120 s. The directory therefore runs purchase-based page statements (`cohort`, `inactivity`, `last_purchase`, `eligible_net`, `eligible_bills`) in one READ ONLY transaction with `SET LOCAL enable_nestloop = off` and `enable_mergejoin = off`. The same page came back under both settings. Every other statement keeps the default planner. Purchase-based segments are still seconds, not sub-second, at this volume.

The PostgreSQL suite asserts: page 1 rows and totals identical to the pre-W4-05 LATERAL SQL for the `name`, `last_bill`, `gross` and `bills` sorts, with and without a search; every `v_bill_net` scan in the page and display statements has `Actual Loops` = 1; and the page statement has no correlated SubPlan for `sort=last_bill`.

### Verification

- Backend, through `npm test` under the loopback contract: `crmCustomer.test.js` 26/26; `crmCustomer.postgres.test.js` 29/29 with no skips, on a fresh `sunaar_c360_test_w4_05` database, which was dropped afterwards. W4-05 real-SQL cases: invoice 1949 across FY 2024 CHK, FY 2025 DLK and FY 2026 CHK returns all three at rank 0 with FY and showroom; the ambiguous FY 2025 CHK bill is listed as an unlinked match. Also: `0012` before `00120`; `+91 98765 43210` and `98765-43210` find `9876543210`, and both sharing records are returned; exact email and Kitty account; sales-only `5555` returns 0 rows and 1 unlinked match; `%`, `_` and `\` stay literal; a customer with 3 Kitty accounts and 2 tasks is counted once; `overdue` excludes a completed past-due task and an old-register follow-up; `kittyStatus=none` excludes retained snapshots; the outcome filter matches both sources; `next_callback` sorts NULLs last in both directions; occasion windows and the sort match `crm.next_occurrence`; inactivity and cohort sets equal the profile's; coverage gives exactly 1 per category at the coverage showroom and zeros at an empty showroom; shared-mobile records; and without the workflow tables, `callback_source` is `storage_not_configured` with scheme callbacks and outcomes still returned.
- Regression, unit parts: `crmCustomerMis`, `customerWorkflow`, `schemeCallingService`, `crmNonConversionPagination` and `crmRemainingPagination` pass (73 passed, 0 failed, 4 PostgreSQL skips without their URLs).
- Browser, synthetic API only, local Vite at `127.0.0.1:5264` (stopped afterwards): `web/test/customer-directory.browser.mjs` passed with zero page errors. At 390 px it applies three filters from the drawer, removes one chip and clears all; the shared filter bar shows remove chips only below 48rem. At 1440 px, search "Kumar" + CHK + page 2, open a profile, then Browser Back restores the input, the showroom control and chip, and page 2, and Refresh requests `q=Kumar&branchIds=7&page=2`. A reload starts clean. It also covers match-context copy, "Open profile" for one exact match only, the unlinked-bill notice, `storage_not_configured` and failed-purchase copy, and lazy link coverage (no request until opened). No overflow at 360, 390, 430, 768, 1024, 1280, 1440 or 1920 px.
- Not verified: production volume, data or latency; the Vite production build (not run in this package).


## Owner decision: bill and Kitty link corrections (19 September 2026)

Source: `OWNER_DECISIONS_2026-09-14.md`, eighth batch, row U207 (it settles OQ-05, which W10-02 had implemented as provisional).

| Rule | Decision | Where it is enforced |
|---|---|---|
| Who may link or unlink a bill or Kitty account | `super_admin` and `admin` only. Role strings are unchanged. | `LINK_OVERRIDE_ROLES` in `backend/src/services/crmLinkOverrides.service.js`; the route guard and the Link review tab use the same list |
| Second approver | None. Each change is one audited, reversible event. | `LINK_POLICY.second_approver = false` |
| Showroom | A record links only to a customer of its own showroom. | `LINK_POLICY.same_showroom_only = true`; the link write refuses any other showroom |
| Merges | Customer records are never merged. | `LINK_POLICY.merges = 'never'` |
| Status | Confirmed. The rules are **no longer provisional**. | `LINK_POLICY.provisional = false` |

Screen wording (labels only): the Customer directory's Link review tab and the link drawer now introduce the policy as **Link policy** instead of "Provisional policy". The policy text itself is unchanged: "Super admins and admins may link or unlink. Every change is audited and reversible; customer records are never merged." The migration file's comment still says provisional; it is a historical comment and does not reach any screen.

Verification: `crmLinkOverrides.postgres.test.js` 23/23 through `npm test` under the loopback contract, on a fresh `sunaar_links_test_cleanup_r1_g8` database that was dropped afterwards. The policy test now expects `provisional: false` with the other three rules unchanged.


## Customer identity across showrooms (OB-23, 20 September 2026)

Source: `OWNER_DECISIONS_2026-09-14.md`, batch 12. The rule is written up in
full in **`docs/implementation/customer-identity-linking.md`**; this section is
the pointer the owner's decision asked Customer 360's audit file to carry, plus
the rule itself in four lines so a reader of this file is never guessing.

Identity is **showroom + customer ID** (`crm.customers` is
`UNIQUE (branch_id, cust_id)`, `unique_customer_id` = `'<branch_id>/<cust_id>'`).
One person has one ID per showroom; those IDs are joined into one person like
this, **computed on read**, with no new table and no customer master ever
merged:

1. **Normalise the mobile** to its last 10 digits (`+91`, a leading zero and any
   spacing or punctuation are stripped). Fewer than 10 digits: this ID never
   links.
2. **It must be an Indian mobile** — exactly 10 digits starting 6, 7, 8 or 9.
3. **It must not be junk** — never an all-same-digit placeholder (9999999999
   above all), never a straight run of digits up or down (1234567890,
   0123456789, 9876543210, including the 9→0 wrap). A customer whose number
   fails simply never auto-links; the profile stays its own, and that is not an
   error and not a data-quality flag.
4. **An admin override always wins.** A `customer_identity` row on
   `crm.customer_link_overrides` (storage:
   `db/migrations/2026_09_25_customer_identity_links.sql`) either unlinks a
   record from its automatic group or links it to a record the mobile does not
   join. Resolution is deliberately **one hop, never transitive**: merging two
   real people is the failure this rule exists to prevent.

The rule lives in exactly one module, in JavaScript and in SQL:
`backend/src/services/mobileIdentity.service.js`. It is **not**
`crm.valid_mobile()`, which additionally rejects any digit repeated six or more
times — that is the Data Fill Rate scoring rule (2026-06-13) and using it for
linking would split real people's profiles.

What the profile says because of this rule:

| Fact | Basis string | Where |
|---|---|---|
| Linked showroom customer IDs | `normalised_last_10_digits_indian_mobile_not_junk` | `crmCustomer.linkedIdentity` |
| Customer since | `oldest_showroom_customer_id_creation_date_across_linked_ids` | `crmCustomer.linkedIdentity` |
| Relationship owner | `rso_of_most_recent_sale_bill_or_kitty_enrolment` | `crmInsights.relationshipOwnerSql` |
| Kitty paid to date | `installment_amount_times_paid_installments` | `crmInsights.kittySummarySql` |

All four are in the metric dictionary (`docs/implementation/metric-dictionary.md`,
section H) with their formulas and citations.

Scope is unchanged: every listed record passes the viewer's own Customer 360
scope, so this block can never name a customer the viewer could not already
open. A viewer whose scope is not `full_business` and who sees no other ID is
told so in those words ("…linked to this profile **that you can open**"), never
that no other ID exists — the records may simply be outside their scope.

**Not done here:** the profile TOTALS (lifetime, eligible purchases, category
mix, the Bills and Kitty tab counts, the directory's new-vs-existing figures)
still cover **this showroom record**, not the linked person. See point 4 of
"Still to do" in `customer-identity-linking.md`.
