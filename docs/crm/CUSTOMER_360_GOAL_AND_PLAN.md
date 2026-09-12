# Customer 360, Calling Desk and Customer MIS

Updated: 11 September 2026. Status: Customer 360, Customer MIS and existing call links are implemented in the workspace; final local validation is recorded in the implementation report. General calling persistence is awaiting the specific new-table/schema approval below. The complete goal remains active.

## Goal and accepted scope

Build a connected customer workspace in the existing Sunaar ERP. A showroom team should be able to understand the customer's relationship, see why a call is due, record the conversation, and carry the next action forward. Management should be able to analyse customer-led sales and kitty performance and drill down to the underlying customers and bills.

The goal includes all three user instructions:

1. Customer 360 covering identity, birthday, anniversary, sales, bills, bill count, returns, kitty accounts, amounts, history, and CRM call outcome/remarks/status/follow-up. Calling reasons include purchase and new-kitty thank-you, draw, occasions, three/six/twelve-month shopping inactivity and kitty collections.
2. Customer MIS: new/existing customer sales, first/repeat purchases, kitty, searchable reports, dashboard filters and drilldowns.
3. Inspect source stored procedures and connect through customer IDs, bill IDs and account IDs wherever the source proves the relationship.

This document is the durable scope record, including the MIS and source-link additions to the original goal. The goal remains active until implementation and validation are complete.

## Initial audit and affected files

This table records the starting state. See [CUSTOMER_360_IMPLEMENTATION_REPORT.md](CUSTOMER_360_IMPLEMENTATION_REPORT.md) for the current implementation and remaining work.

| Area | Existing owner | Current state / issue |
|---|---|---|
| Customer profile | `web/src/pages/crm/Customer360.jsx`; `backend/src/services/crmInsights.service.js` | Identity, lifetime bill totals, category mix and payment split exist. Missing account ledger, occasions, full interaction timeline and contextual actions. Bills are fetched without server pagination. |
| Customer analytics | `web/src/pages/crm/CrmDashboard.jsx`; `backend/src/services/crmInsights.service.js` | Registration/conversion analytics exist. New/existing purchase-window MIS and usable branch customer drilldown are incomplete. |
| Scheme calls | `web/src/pages/crm/SchemeCalling.jsx`; `backend/src/services/schemeCalling.service.js` | Monthly scheme tasks, append-only attempts, status, remark and follow-up date already exist. Reuse this history and its source ownership. |
| Occasions | `web/src/pages/crm/Celebrations.jsx`; `backend/src/services/celebrations.service.js` | Corrected dates and same-day birthday/anniversary deduplication exist. Latest wishing state is stored; full attempt history is absent. |
| Source accounts | `backend/src/services/schemeCallingSource.service.js`; `backend/db/kitty-schema.sql` | Current and retained scheme lifecycles with enrollment, maturity, draw and installment state exist. These are not a receipt ledger. |
| Routes and permission | `backend/src/routes/crm.routes.js`; `web/src/App.jsx`; `web/src/utils/permissions.js` | Full profile API is CEO-only, while the UI route permits core staff. Operational calling has separate branch/RSO scope. Do not silently widen full-profile/MIS permissions. |
| Navigation/API | `web/src/components/Sidebar.jsx`; `web/src/api/crm.js`; `backend/src/controllers/crm.controller.js` | Extend the existing CRM group and client. Preserve old deep links. |
| Shared UI | `web/src/components/shared`; `web/src/components/ui/FormDrawer.jsx` | Use canonical table/card, filter drawer, form, controls, pagination, loading and error primitives. |

There are extensive pre-existing uncommitted changes, including CRM and shared components. Implementation must preserve those edits and use focused patches against the current files.

## Verified identity and relationship contract

```mermaid
flowchart LR
    C[Customer: branch + customer ID] -->|unique_customer_id| P[Bill payment bridge]
    P -->|FY + branch + invoice| B[Distinct bill]
    B --> S[Sale and return lines / tags]
    P --> M[Payment documents and method split]
    C -->|branch + customer ID| K[Kitty account lifecycle]
    K --> D[Draw / installments / maturity]
    K --> H[Existing scheme call tasks and attempts]
    C --> O[Effective birthday / anniversary and wishing register]
    C --> N[General call tasks, attempts and contact preferences]
    K -. source keys being verified .-> R[Kitty receipt ledger]
    C -. source keys being verified .-> A[Customer orders and other source reports]
```

- Customer key: numeric branch ID + raw customer ID. Customer ID alone is showroom-local. A branch rename must not break links.
- Bill key: use the existing fiscal-year-aware `unique_bill_id`; never join by invoice number alone. Invoice numbers repeat across branches and financial years.
- `sales.transactions` has no customer ID. Customer-to-items traversal must use the payments bridge. Aggregate each source to its intended grain before joining to avoid multiplying money by receipt or item counts.
- Kitty identity must include the lifecycle key, not only group/account number: upstream may reuse an account number after closure.
- Match foreign branch identifiers through `core.branches` / the established source mapping. A source office ID is not automatically the internal branch ID.
- Same-mobile records are possible related records, not an automatic merged customer or household. Search may find them, but totals and visibility remain attached to each authorised identity.
- A missing customer master/payment bridge is a visible data-quality exception. Do not silently discard its financial amount or invent an identity.

Live aggregate audit on 11 September 2026 found 86,366 customer branch records, 79,049 bill records, and 30,625 retained kitty lifecycles. There were 8,599 valid-phone groups containing multiple customer records, 26 bills before the associated registration date, 54 sales bills without the payment bridge and one payment bill without a CRM master. These are audit observations, not permanent dashboard constants. See the companion source audit for query evidence and source limitations.

## Customer MIS definitions

The dashboard must name its date basis. Registration, purchase, receipt and enrollment dates answer different questions.

| Measure / segment | Definition |
|---|---|
| New registration sales | Purchases in the selected window by customers registered in that window. This preserves the existing registration-based definition. |
| Existing registration sales | Purchases in the selected window by customers registered before the window. |
| Registration unknown / inconsistent | Missing registration, or purchase preceding recorded registration. Show separately; do not force it into new/existing. |
| First-time buyer | Earliest qualifying positive purchase in available history occurs in the window. Label the source-history boundary; do not imply proof before retained history. |
| Existing buyer | Qualifying purchase before the selected window and a purchase in the window. |
| Repeat purchase | A subsequent distinct qualifying bill after that customer's first bill; define ties using stable date/key ordering. This is a bill measure, distinct from repeat-buyer count. |
| Registration conversion | Existing locked rule: registered in the cohort AND (historical bill OR kitty membership). `billing=true` alone is not conversion. |
| Bill / customer counts | Distinct stable bill key / distinct customer key, respectively. Item and payment-document rows must not inflate either count. |
| Gross / return / net | Show all three and their basis. Reuse validated sales-sign rules; never sum signed quantity times signed return price. |
| Kitty new enrollment | Account lifecycle enrollment date within the selected period; display account count and distinct customers separately. |
| Kitty current active | Current source evidence says Active + OPEN and no closing date; clearly label this as a current snapshot. |
| Kitty actual collected | Receipt amount from a verified receipt ledger only. RSO-level collection reports cannot be apportioned to customer accounts. |
| Pending installments | Source-derived count. Count × installment amount, if shown, is explicitly an estimated installment amount, not a proven ledger balance. |
| Revenue after a call | Observed subsequent bill/receipt, linked by customer/account and date. Label attribution window; do not claim the call caused the sale. |

Dashboard composition:

1. Shared date, showroom, RSO and customer-segment filters, with clearable search and a freshness/coverage indicator.
2. Gross / returns / net, buyers, bills, average bill and first/existing-buyer contribution. KPI selection narrows the linked report.
3. New/existing registration analysis beside first/existing buyer analysis, with counts and denominators.
4. Kitty enrollment, current account portfolio, verified collection where supported, pending installments and upcoming maturity.
5. Branch and RSO reports from the active branch roster, and a paginated customer result table with profile links. Export must apply the same permissions, filters and number definitions as the screen.
6. Calling activity, due callbacks, connected calls, payment promises and source-confirmed outcomes. Human call dispositions and verified financial events remain separate.

Default reporting window: current financial year, with existing preset/custom range controls. Operational lists use the fixed 15-row attached footer. Sorts are allowlisted and ties stable. Counts, tables and export must share filters and scope.

## Customer 360 information architecture

The first screenful should answer who the customer is, what the relationship is worth, what is pending and what to do next.

- **Context header:** name, raw customer ID, showroom, RSO, validated contact details, birthday/anniversary, registration and first/last purchase. Show missing values as not set.
- **Relationship summary:** distinct bills, gross/returns/net purchases, active kitty account count, verified receipt totals if available, next draw or maturity and next callback.
- **Overview:** important current reasons, preferred purchase categories from observed history, open account/order context and recent activity. No invented AI score or assumed preferences.
- **Purchases:** paginated distinct bills; expand for item/tag/category/quantity/weight, returns and payment documents/methods. Exact money is available in details as well as full-value tooltips.
- **Kitty:** one row/card per lifecycle showing showroom, scheme/group/account, enrollment, installment amount, paid/pending/total installment count, draw, last payment, maturity and closure. Expand into verified receipts when that source is established. Retained history is distinct from currently actionable accounts.
- **Calls and activity:** all relevant source events in chronological order, original task reason, outcome, remarks, owner, time and next action. Preserve existing monthly call history and occasion records.
- **Related records / source coverage:** exact order links when verified; same-mobile candidates separately and permission-scoped; data gaps and source refresh status visible.

On desktop, a compact main record area and contextual call form reduce navigation. On mobile, use natural vertical flow, shared cards and a full form drawer with a sticky save action. Switching the customer must clear the previous customer's content and protect unsaved remarks.

## Calling desk and proposed business defaults

These timings are proposed implementation defaults and must be visible/editable in the calling-rules screen. They are not claimed to be an existing Sunaar policy. All dates use the existing Asia/Kolkata business timezone. No automatic phone call, SMS or WhatsApp dispatch is part of this change.

| Queue | Source event / eligible records | Proposed timing / deduplication |
|---|---|---|
| Purchase thank-you | Qualifying bill; identify returns/cancellations first | Next calendar day; one task per stable bill, grouped with other reasons for the same customer. Avoid historical-import task floods. |
| New kitty thank-you | Verified new account lifecycle | Next calendar day after enrollment; one per lifecycle, bounded by rollout date. |
| Kitty collection | Current actionable account with pending installments | Use existing scheme register/due facts and surface due callbacks first. |
| Draw reminder | Valid future draw date / draw number | Three days before through draw day, once per account/draw occurrence. Never invent venue, prize or winner information. |
| Birthday / anniversary | Effective corrected occasion date | Upcoming seven days and today; same customer/day is one contact opportunity even when both occasions coincide. |
| Shopping inactivity | Last qualifying purchase | Exclusive 3–<6, 6–<12, and >=12 calendar-month bands. Reset after a new purchase. Active kitty shown alongside shopping inactivity. |
| Maturity / redemption | Maturity approaching or matured/open | Upcoming 30 days / seven days and overdue; source closure/redemption supersedes reminders. |
| Callback / promise | Scheduled next action from any queue | Due/overdue first; require a real future date/time when scheduling. Keep overdue history accessible. |
| Unconverted enquiry | Existing no-bill/no-kitty registration definition | Follow-up opportunity, with age visible and duplicate-contact suppression. |
| Return/service follow-up | Verified return event | Service-recovery reason; a return alone is not proof of dissatisfaction. |
| Order readiness/delivery | Only verified linked order/status/date evidence | Add as an actionable queue once lifecycle/customer mapping is proven. |

Call capture:

- Separate **call outcome** (connected, no answer, busy, wrong number, declined, contact stopped) from **task status** (open, follow-up scheduled, completed, suppressed).
- Outcome-specific details: remark, callback date/time, promised amount/date, visit intent and escalation/service note. No-answer must not become a successful contact.
- Require server validation, derive actor from authentication, prevent duplicate submission with an idempotency key, and append attempts rather than overwriting history.
- Save and next moves to the next eligible customer while preserving queue/filter/page. A failed save retains the full draft and stays on the customer.
- Store explicit contact preferences and wrong-number/contact-stop state. Do not infer marketing consent. Suppression must be enforced when generating/reading actionable queues, not only hidden in the UI.
- Display all reasons together but complete only reasons explicitly covered by that conversation; a birthday wish must not automatically clear an installment reminder.
- A human “payment resolved” disposition must never manufacture a payment receipt. Track a promise, operator report and source-confirmed payment separately.
- Existing scheme monthly records remain readable. Generic callbacks must continue across month boundaries.
- Queues exclude pre-opening dates, not-yet-trading branches and ineligible closed accounts; incomplete source coverage is shown and does not manufacture overdue balances.

## Permissions and information handling

Retain CEO-only full customer financial analytics/MIS by default. Existing authorised staff may use operational calling within the established branch/RSO/task scope. Broader full-profile access is a separate permission decision; a frontend route alone is not authority to expand the API.

Validate the customer/task entitlement before loading its detail. Scope search, counts, exports, linked account history, call history and suggestions on the server. Caller ownership must not be selected by trusting a client-provided actor ID.

Customer name/mobile searches are sensitive and should remain transient state, rather than being copied into URLs or persistent browser storage. Non-sensitive filters/page can be restorable. Avoid customer data in logs, screenshots committed to git and audit artifacts.

## Proposed persistence: approval required before table creation

Existing tables are reused for customer master, bill/payment facts, kitty account lifecycle, scheme calling and celebrations.

| Proposed table | Proposed schema | Purpose |
|---|---|---|
| `crm.call_tasks` | Existing `crm` | Generic source-keyed tasks, reason, customer, owner, due time, lifecycle/status, current version and unique event identity. Scheme/occasion source references prevent duplicate work. |
| `crm.call_events` | Existing `crm` | Append-only call attempts, outcome, remarks, next action/promise fields, authenticated actor and idempotency key. |
| `crm.contact_preferences` | Existing `crm` | Contact stopped/wrong number/preferred contact time or language, explicit source and audit information. |
| `crm.call_rules` | Existing `crm` | Manager-controlled enabled reasons, lookahead/thank-you timing, retry/cooldown policy and rollout boundary. |

Receipt persistence is conditional on the source result/key audit. If new receipt storage is required, propose the exact `kitty` table names and sync/coverage design before creating them. Never cache customer receipts in an unrelated monthly RSO table, and never create business tables in `public`.

Generic CRM tables must include explicit schema-qualified DDL, indexes for customer/scope/due/event identity, idempotency constraints and concurrency checks. State transition plus append must be transactional. The migration must not rebuild or drop existing scheme/celebration/customer data.

## Phased implementation plan

1. **Source and metric contract:** complete SP result/key audit; document receipt and order links; resolve stale financial documentation explicitly; preserve current calculations until verified. Add meaningful query/identity/date boundary tests.
2. **Customer read layer and MIS:** add focused `customer360.service.js` / `customerMis.service.js`, reuse canonical bill/customer/branch sources and current clients/routes. Add server-paginated search, bills, account details and coverage. Build the shared-component Customer MIS and extend Customer360 incrementally.
3. **Calling persistence and APIs:** after table/schema approval, add a dedicated migration, calling-rule/task/event/contact services, idempotent save and scoped queue endpoints. Adapt existing scheme/celebration registers without rewriting their history or monthly locks.
4. **Calling UI and profile integration:** shared filter controls, source-aware queue reasons, customer context, reusable call editor, save/next, validation, callbacks and timeline. Provide clear source limitations where receipts or orders are unavailable.
5. **Verification and release readiness:** query reconciliation, permission/date/dedup/concurrency/failure tests, frontend build, browser state checks and responsive sequence 360 → 390 → 430 → 768 → 1024 → 1280 → 1440. Report remaining source gaps and avoid a “done” claim while any required item is unverified.

Planned new files are limited to customer/MIS/calling services/controllers, their tests, focused CRM page/feature components/styles and approved migrations. Shared components are extended only when an existing prop cannot express the behaviour. No npm dependency change is planned. No existing sales/payment calculation or ingestion pipeline is rewritten as part of a UI refactor.

Rollback: feature routes/navigation can be disabled while preserving old Customer360 and the existing scheme/occasion flows. New call history is retained, never dropped for rollback. Deploy database additions before dependent API routes and enable queue generation only after its source coverage and rollout boundary have been validated.

## Design and verification owners

### Explicit UI/UX reference added on 11 September 2026

The user asked this task to follow the requirements in **Improve ERP UI UX** (task ID `01a08534-4720-7fe3-9ab6-d49d7f6cb21a`). The task was located through the app; its user-authored requirements were inspected from its task history. Apply these requirements to the customer workspace:

- The selected visual direction is **Pearl white + platinum — Diamond-led feel**. Preserve the maintained Oswald/token/shared-component foundation.
- Use uniform dropdown and period controls across pages. The current Sales period control is the shared `AppDropdown`; selecting Custom must remain visible until another preset is chosen. Occasion windows can include future dates while sales windows stop at today, but their control design stays consistent.
- Hover backgrounds need proper internal padding; cards, filters and rows need visible gaps and aligned heights/baselines. Avoid crowded/chip-like controls and unexplained right-side whitespace.
- Showroom search, multiple-showroom selection and report downloads should work together, using the same selection for figures, rows, details and exported data.
- Make related showroom/RSO/category/customer/kitty details expandable and accessible on mobile. Keep useful information available through detail views instead of hiding it outright.
- Kitty belongs in the business reporting workspace as a **separate** head. The user explicitly rejected combining it with jewellery sales totals. Do not label scheduled installments or retained enrollment snapshots as verified customer receipts.
- Prioritize founder-facing clarity for new/existing customer contribution, conversions, bills, returns and kitty relationships. No unverified inference should be presented as a business fact.

The other task remains responsible for the application-wide visual migration. This task reuses its shared owners and confines changes to customer/MIS/calling workflows.

The maintained project design-system documentation remains canonical; do not create duplicate root DESIGN/UX contract files. Current approved visual identity is pearl/platinum/graphite, restrained glass, Oswald and existing runtime tokens. Use `PageContainer`, `ResponsiveGrid`, `SectionCard`, `KpiCard`, `AppFilterBar`, `AppInput`, `AppDropdown`, `AppDatePicker`, `AppTextarea`, `AppDataTable`, `MobileDataCard`, `AppPagination`, `FormDrawer` and existing feedback/focus owners.

Loading, no-results, empty, error, refreshing, partially available data, unsaved draft, stale update, forbidden and session-expired cases must be designed. Lists retain their footprint and fixed-15 pagination. Mobile filters use the shared drawer; interactive targets are at least 44px and focus is visible. Do not place finance data only in hover tooltips.

Baseline on 11 September 2026: the existing scheme/occasion/CRM pagination subset ran 23 tests, with 22 passing and one existing date-dependent mock failure in `backend/test/schemeCallingService.test.js` (August fixture treated as current month while the date is September). This is not a new implementation regression; fix/cover the time dependency when working on those tests.

## Current task completion report

### Continuation audit and plan: call opportunities and disposition rules

The existing Customer360 reader has authoritative bill/customer identities, account lifecycle rows, current scheme task links, historical call events and corrected occasion dates. It has no general-call persistence or rollout configuration. Its lifetime last-bill date can include return-only documents, so inactivity needs a separate last-positive-purchase query and complete sales/payment coverage from that date through the business date.

Within the already authorised feature scope, add `customerCallPolicy.js` (pure eligibility), `customerCallDisposition.js` (pure validated command), and `customerCallOpportunities.service.js` (read-only adapter), with focused backend tests. Extend `customer360.service.js` and the existing CustomerRelationship/Customer360 styles to show suggestions, evidence limitations and exact existing-register actions. Add synthetic responsive/browser verification for that section. No new route that saves general calls, table, migration, source write or contact is included in this phase.

The policy uses exclusive calendar-month inactivity bands, exact source/customer identities, annual occasion deduplication, explicit current kitty evidence, and existing callbacks. Historical thank-you backfill is withheld until a rollout boundary is configured. The disposition validator prepares immutable version/idempotency preconditions; it does not claim to enforce a transaction or persist an event. Generic call suggestions explicitly show that logging setup is pending. Existing scheme and occasion records retain their established authorisation and lifecycle rules.

Risks to verify: return-only documents must not reset purchase recency; absent coverage must not produce inactivity; prior-month paid status must not hide a new month's valid installment task; one resolved historical event must not resurrect an older callback; an unavailable suggestion query must preserve the rest of the profile and show a local unavailable state. Validate the seven prescribed widths and exact-link return navigation without real customer writes.

### Continuation audit and plan: HTTP privacy and release boundaries

The actual CRM router already combines bearer-token authentication, CEO route guards and service ownership checks. Existing tests mostly exercise services/controllers directly; add an isolated HTTP test of the real router and JWT middleware with all database access replaced by synthetic fixtures. No production credentials, application server startup or cron execution is needed.

The customer JSON routes have no explicit cache policy, and the shared access logger records request URLs containing customer searches/keys. This conflicts with the information-handling rules above. Add a `no-store` middleware before authentication for the four customer read path families in `crm.routes.js`, and extend the existing sensitive-request exclusion in `backend/server.js` through one testable `requestLogPrivacy.js` helper, without changing its AI/media exclusions or logging other requests. Verify 401/403/success/error headers, encoded identities, query role injection, actual captured access logs and safe error responses through HTTP. No business calculations, role grants, table or source writes change.

The shared Ask AI overlap was sent to its active owning task, **Plan Gemini AI assistant**, with the two synthetic screenshots. That task is addressing launcher placement; CRM does not fork its CSS. Receipt procedure definition/source metadata were rechecked against the prior audit: existing allowed evidence still has no exact receipt/customer/showroom bridge. Database approval and receipt-source identity remain separate release dependencies.

- [DONE] Existing customer, bill, kitty, calls, roles and shared UI audit recorded in this document.
- [DONE] MIS and SP/customer-link extensions included in the goal scope above.
- [DONE] Available source SP metadata/results inspected; customer/bill/item/account/order links verified. Receipt attribution remains unproven because the inspected receipt report omits branch identity and another report fails its internal source connection.
- [DONE] Customer 360 read workspace and initial Customer MIS: existing-data services, CEO-scoped endpoints, customer search, separate registration/buyer cohorts, fixed-15 lists, bill items/weights/payments, account lifecycles and existing call activity.
- [DONE] Latest scoped verification: 99/99 backend tests including five read-only PostgreSQL fixture groups and 13 actual-router HTTP cases; production build; 69 browser geometry/state captures across seven widths and 34 interaction groups, with zero runtime exceptions. Eighty pointer targets and 14 header layouts verify the shared launcher overlap is resolved. Missing financial evidence remains unknown and cannot become a no-purchase target; observed bill subtotals have explicit coverage flags. Static audit and release limits are recorded in the implementation report.
- [AWAITING TABLE/SCHEMA APPROVAL] General call task/event/preference/rule persistence. A question proposing the four exact table names in existing `crm` has been presented. No new table or database write has been made.
- [PARTIAL] General calling has a pure eligibility policy, immutable validated disposition command and read-only Customer360 opportunities. Persistent editor/queue generation, source-confirmed customer kitty receipt ledger, general-call attribution reports and production release verification remain open. Customer contribution/trend/full-export extensions are implemented and verified.

Continuation work, using existing tables only: exact current/historical scheme-task links and existing call editor; customer-specific birthday/anniversary register with existing status/notes updates; showroom/owner-RSO contribution, monthly trends, and full filtered CSV export. Multi-showroom filters and period control consistency follow the explicit UI/UX reference above. Final validation and current completion state are recorded in the implementation report.

See [Task Completion Report](CUSTOMER_360_IMPLEMENTATION_REPORT.md) for the file inventory, verification commands, evidence and remaining work. The overall goal is blocked on the repeatedly pending CRM table/schema approval and exact kitty receipt source, and remains incomplete. The full objective is unchanged; read-workspace implementation does not mean the complete calling/MIS goal has been delivered.
