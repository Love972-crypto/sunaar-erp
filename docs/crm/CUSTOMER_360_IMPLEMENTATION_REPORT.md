# Task Completion Report

Date: 11 September 2026. Scope: Customer 360, source links/SP audit, Customer MIS with contribution reports/export, and integration with existing scheme/occasion calls. The complete goal, including general calling workflows, is blocked on CRM table/schema approval and an exact receipt source. The full scope is unchanged. These are workspace changes, not a production deployment.

## Status per checklist item

1. [DONE] Relationship/source audit and expanded goal: [customer-source-audit.md](customer-source-audit.md), [CUSTOMER_360_GOAL_AND_PLAN.md](CUSTOMER_360_GOAL_AND_PLAN.md). Customer identity is showroom + customer ID; bill identity includes financial year + showroom + invoice. Phone matches are not merged. Account/group alone is not a safe receipt key across branches.
2. [DONE] Customer read workspace: [Customer360.jsx](../../web/src/pages/crm/Customer360.jsx), [CustomerPurchases.jsx](../../web/src/pages/crm/components/CustomerPurchases.jsx), [CustomerRelationship.jsx](../../web/src/pages/crm/components/CustomerRelationship.jsx), [customer360.service.js](../../backend/src/services/customer360.service.js). Includes identity, recorded purchase metrics, bills/items/weights/payment methods, lazy fixed-15 payment-document details, corrected occasions, kitty lifecycles, verified orders and existing call/celebration activity. Individual payment documents retain signed source invoice values and all 16 payment modes without summing them into a receipt claim. Missing source evidence produces unknown financial KPIs, not zero spend.
3. [DONE] Customer MIS: [CustomerMis.jsx](../../web/src/pages/crm/CustomerMis.jsx), [customerMis.service.js](../../backend/src/services/customerMis.service.js). Separate registration and first-recorded-purchase cohorts; period, searchable multi-showroom, owner-RSO and customer-group filters; transient customer/bill/account search; paginated directory and profile drill-through. Kitty account statistics remain separate from jewellery sales. Missing financial evidence is excluded from no-purchase targeting and explicitly labelled.
4. [DONE] Authorization, privacy and identity boundaries: [customer360.service.js](../../backend/src/services/customer360.service.js), [customerMis.service.js](../../backend/src/services/customerMis.service.js), [crm.routes.js](../../backend/src/routes/crm.routes.js), [requestLogPrivacy.js](../../backend/src/utils/requestLogPrivacy.js), [server.js](../../backend/server.js), [App.jsx](../../web/src/App.jsx). New full financial analytics/MIS require CEO authority before reads. Bill items validate customer ownership. Customer read/export responses use `no-store` before authentication, including denied/error responses; customer search/identity URLs are excluded from the application's access log. Existing operational scheme-calling access and AI/media log exclusions are preserved.
5. [DONE] Scoped verification: the backend and browser suites listed below. Final combined 99 backend tests passed, including five read-only PostgreSQL fixture groups, pure calling/disposition boundaries and 13 actual-router HTTP tests. Expanded MIS/profile browser checks passed (69 captures, 34 interaction groups), including the opportunities section and resolved shared launcher overlap. Previously verified payment-document and existing-call regressions remain recorded below. Final production build passed after the launcher integration. Static audit and release limits remain disclosed below.
6. [NOT DONE — approval pending] General calling persistence: proposed `crm.call_tasks`, `crm.call_events`, `crm.contact_preferences`, `crm.call_rules`. The explicit table/schema question is pending; no new DDL or table has been created. Rule: [AGENTS.md](../../AGENTS.md), “Ask before creating ANY new table.”
7. [PARTIAL — persistence depends on item 6] General calling: pure eligibility and disposition-command validation are implemented, and Customer360 Overview displays read-only source-backed opportunities for draw, occasions, three/six/twelve-month inactivity, collections, maturity and existing callbacks. Thank-you policy is implemented but withheld by the live adapter until an explicit rollout date exists. Exact current task state stays separate from terminal history so resolved older callbacks cannot return after a later no-answer. The immutable disposition command validates each selected same-customer reason/version, outcomes, future callbacks, today-or-later IST payment promises and explicit contact suppression. No general-call queue, editor save, event transaction, idempotency store or preferences have been persisted. Exact links to existing scheme and celebration flows remain implemented (item 11).
8. [NOT DONE — source limitation] Exact customer receipt ledger/collected balance. Inspected receipt output lacks branch/customer identifiers; account/group pairs collide across branches. `SP_GetSchemeData_AllBranchsInHo` failed with `Named Pipes Provider: Could not open a connection to SQL Server [2]`. No amount was attributed by guesswork.
9. [DONE] Contribution reports and full filtered CSV: [customerMis.service.js](../../backend/src/services/customerMis.service.js), [customerMis.controller.js](../../backend/src/controllers/customerMis.controller.js), [CustomerMis.jsx](../../web/src/pages/crm/CustomerMis.jsx). Showroom, customer-owner RSO and monthly views share the directory's cohort. Export covers all matching customers, preserves exact decimals and unknown values, and supports failure retry/cancellation. A read-only live smoke exported 70,924 matching rows; showroom/RSO/monthly net totals each reconciled exactly to the filtered summary.
10. [NOT DONE — not a release] Production browser/API authentication verification and deployment. Backend source checks used read-only SQL; browser tests use synthetic fixtures and intercept API traffic. No customer communication was sent.
11. [DONE] Existing call integration: [CustomerRelationship.jsx](../../web/src/pages/crm/components/CustomerRelationship.jsx), [SchemeCalling.jsx](../../web/src/pages/crm/SchemeCalling.jsx), [Celebrations.jsx](../../web/src/pages/crm/Celebrations.jsx), [celebrations.service.js](../../backend/src/services/celebrations.service.js). Kitty accounts open only their exact lifecycle/customer/showroom/month task; historical calls retain read-only context. Birthday/anniversary links open the exact customer's annual register with existing monthly locks and saved status/notes. Return navigation restores Customer360/MIS context and refreshes the profile after a save, including a partially successful multi-request save. Focused occasion calls omit general management panels; mobile identity and occasion use full-width rows.
12. [DONE] User's UI/UX reference: [CUSTOMER_360_GOAL_AND_PLAN.md](CUSTOMER_360_GOAL_AND_PLAN.md), [CustomerMis.css](../../web/src/pages/crm/CustomerMis.css), [Customer360.css](../../web/src/pages/crm/Customer360.css), [crm-pages.css](../../web/src/styles/crm-pages.css). Read the user-authored requirements in **Improve ERP UI UX** and applied pearl/platinum/graphite, Oswald, uniform period/dropdown controls, usable spacing, mobile filter drawers, expandable details, multi-showroom selection and separate kitty reporting. The application-wide migration remains owned by the other task.
13. [NOT DONE — depends on general calls/source events] General-call management reports and subsequent sale/receipt attribution. Current reports show customer financial/account contribution, not a claim that a call caused revenue.

## Changed files

Files changed for this task only; the workspace also contains unrelated pre-existing edits which were preserved.

| Area | Files |
|---|---|
| New backend read services | `backend/src/services/customer360.service.js`, `backend/src/services/customerMis.service.js` |
| Calling policy and read adapter | `backend/src/services/customerCallPolicy.js`, `backend/src/services/customerCallDisposition.js`, `backend/src/services/customerCallOpportunities.service.js` |
| New controllers | `backend/src/controllers/customer360.controller.js`, `backend/src/controllers/customerMis.controller.js` |
| API routes | `backend/src/routes/crm.routes.js` |
| HTTP privacy owner | `backend/src/utils/requestLogPrivacy.js`, narrow access-log integration in `backend/server.js` |
| New backend tests | `backend/test/customer360.test.js`, `backend/test/customerMis.test.js`, `backend/test/customerMisExport.test.js`, `backend/test/customerCelebrationFilter.test.js` |
| Calling boundary tests | `backend/test/customerCallPolicy.test.js`, `backend/test/customerCallDisposition.test.js`, `backend/test/customerCallOpportunities.test.js` |
| Actual HTTP routing/privacy tests | `backend/test/customerRoutes.test.js` |
| Existing occasion/filter owners | `backend/src/services/celebrations.service.js`, `backend/src/controllers/celebrations.controller.js`, `web/src/api/celebrations.js`, `web/src/pages/crm/Celebrations.jsx`, `web/src/styles/crm-pages.css` |
| Existing call editor | `web/src/pages/crm/SchemeCalling.jsx` |
| CSV owners | `backend/src/services/bulkImport.service.js`, `web/src/utils/csv.js` (backward-compatible optional encoding/Blob support) |
| API client/navigation | `web/src/api/crm.js`, `web/src/App.jsx`, `web/src/components/Sidebar.jsx` |
| Customer 360 | `web/src/pages/crm/Customer360.jsx`, `web/src/pages/crm/Customer360.css`, `web/src/pages/crm/components/CustomerPurchases.jsx`, `web/src/pages/crm/components/CustomerRelationship.jsx` |
| Customer MIS | `web/src/pages/crm/CustomerMis.jsx`, `web/src/pages/crm/CustomerMis.css` |
| Browser validation | `web/test/customerWorkspace.browser.cjs`, `web/test/customerSchemeLink.browser.cjs`, `web/test/customerCelebrationLink.browser.cjs`, `web/test/customerOccasionPartial.browser.cjs`, `web/test/customerPayments.browser.cjs` |
| Goal/evidence | `docs/crm/CUSTOMER_360_GOAL_AND_PLAN.md`, `docs/crm/customer-source-audit.md`, `docs/crm/CUSTOMER_360_IMPLEMENTATION_REPORT.md`, `docs/crm/premium-ui.audit.json`, `docs/crm/premium-audit.json` |

## Verification steps user can run

Run from the repository root in PowerShell:

```powershell
npm --prefix web run build
node --test backend/test/customer360.test.js backend/test/customerMis.test.js backend/test/customerMisExport.test.js backend/test/customerCelebrationFilter.test.js backend/test/celebrationsPagination.test.js backend/test/customerCallPolicy.test.js backend/test/customerCallDisposition.test.js backend/test/customerCallOpportunities.test.js backend/test/customerRoutes.test.js
```

For the existing PostgreSQL connection and read-only fixture suite, run from `backend`:

```powershell
$env:CUSTOMER_MIS_PG_TEST='1'
$env:CUSTOMER_SCHEME_PG_TEST='1'
$env:CUSTOMER_CELEBRATION_PG_TEST='1'
$env:CUSTOMER_PAYMENTS_PG_TEST='1'
$env:CUSTOMER_CALL_POLICY_PG_TEST='1'
node --test test/customer360.test.js test/customerMis.test.js test/customerMisExport.test.js test/customerCelebrationFilter.test.js test/celebrationsPagination.test.js test/customerCallPolicy.test.js test/customerCallDisposition.test.js test/customerCallOpportunities.test.js test/customerRoutes.test.js
```

With the app's Vite server running on `127.0.0.1:5173`, the bundled browser runtime can reproduce synthetic checks:

```powershell
$env:PLAYWRIGHT_MODULE='C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'
$env:CUSTOMER_BROWSER_OUTPUT='C:/Users/samir/.codex/visualizations/2026/09/11/01a08eaa-a631-7813-a774-8552ec097410/crm-validation'
node web/test/customerWorkspace.browser.cjs
node web/test/customerSchemeLink.browser.cjs
node web/test/customerCelebrationLink.browser.cjs
node web/test/customerOccasionPartial.browser.cjs
node web/test/customerPayments.browser.cjs
```

If Vite runs on another port, set `$env:CUSTOMER_BROWSER_URL='http://127.0.0.1:5175'` before the browser commands. The scheme suite writes to `$env:CUSTOMER_SCHEME_OUTPUT` or the OS temporary directory.

In the authenticated app, open `/crm/customer-mis` as a CEO user, select a period and multiple showrooms, search by customer ID or bill, and switch Customers / Showrooms / Customer RSOs / Monthly Trend. Export uses the same filters across all customer pages. Open Customer360, then Purchases → bill details → Payment documents; Kitty Accounts → exact existing call; and Birthday / Anniversary Calls. Save real call information only when an actual call has been made. Resize in order 360, 390, 430, 768, 1024, 1280, 1440.

### Evidence and limits

- Final combined backend suite: 99 passed, zero failed/skipped. PostgreSQL fixtures cover missing/partial evidence, signed returns, key multiplicity, orphan masters, selected cohorts, exact account/month task ownership, exact occasion/customer/role boundaries, payment-document ownership/aliases/fiscal-year isolation, and last-positive-purchase inactivity coverage. CSV tests cover exact decimals, formula-like text, batches, cancellation, backpressure and CEO checks before connecting.
- Actual CRM HTTP routing adds 13 tests using the real router/JWT middleware, an ephemeral localhost server and database barriers. Missing/invalid/expired/unsigned/not-yet-valid tokens, all non-CEO roles, client actor/role injection, exactly-once encoded key decoding, scoped JSON/CSV success, 404/500 responses, and fixed-15 pagination are covered. Every customer response retains `no-store`. Actual morgan capture excludes customer searches/IDs and existing AI/media paths while preserving safe/sibling request logging. This proves application routing and logging behavior; production proxy/access-log configuration is not audited or deployed by this change.
- Calling tests include 19 pure policy cases, 21 pure disposition cases and 10 adapter cases. They cover calendar-month/leap/IST boundaries, rollout, duplicate source rows, lifecycle/month resolution, same-task resolution followed by no-answer, timestamp milliseconds, retained-account labels, cross-customer/version rejection, exact promises and contact stop. An additional parent integration test proves a failed optional opportunity read preserves the verified profile and hides private error diagnostics. These tests do not claim transaction/idempotency persistence exists.
- Final production frontend build passed in 13.88 seconds after the shared launcher integration. Vite reports the existing application chunk-size warning; the build exits successfully. Scoped whitespace checks passed. No deployment was performed.
- Expanded Customer360/MIS browser matrix passed 69 geometry/state captures and 34 interaction groups at all seven widths, with zero runtime page exceptions. Checks cover multi-showroom search/selection, custom period persistence, exact full CSV bytes, retry/cancel without stale download, shared initial page-load gate, local background-filter skeleton/stable table height, keyboard drawer behavior, private search URLs, source unknowns and profile return state. The opportunity section additionally covers missing envelopes versus explicit unavailable mode with stale items, empty/omitted reasons, source details, fixed-15 pagination, all inactivity bands, generic/external action suppression, and exact existing-register return navigation. Latest evidence: `crm-launcher-validation/browser-report.json`, alongside the earlier `crm-validation` output directory. Set `CUSTOMER_BROWSER_OUTPUT` to that sibling folder to reproduce it separately. The aborted export is the intentional cancellation case; the other aborted request is the live-event stream during navigation. Browser readiness waits for actual row identity, not skeleton rows.
- Existing scheme integration passed seven widths, failed-save retention, background refresh retention, duplicate-submit prevention, focused discard/Cancel focus, required callback date, exact saved follow-up, history locks and malformed/forbidden links. Evidence: OS temporary directory `sunaar-customer-scheme-check/report.json`. Visible Back/Open-profile and reload/close have draft guards; global sidebar navigation/browser-history Back remain outside this bounded change.
- Focused birthday/anniversary browser suite passed 14 captures at seven widths and three simulated saves (one failed remark, successful remark, status update), preserving exact customer filters, the failed-save draft, mobile phone/status targets, return context and updated profile history. All saves were intercepted synthetic API requests. Evidence: `celebration-links/report.json` under the output path above.
- Partial occasion saves passed two additional browser regressions: birthday success followed by anniversary failure, and photo upload success followed by note failure. Both preserve drafts/errors while Customer360 refreshes only the committed changes. Four mocked writes, zero runtime exceptions. Evidence: OS temporary directory `celebration-partial-save/report.json`.
- Payment-document browser checks passed at all seven widths: no fetch before disclosure, exact customer/bill parameters, fixed 15 rows and second page, signed full-decimal displays, all 16 modes, unknown versus explicit zero, local loading, retry, and equal empty/error frame heights. Mobile and desktop detail screenshots were inspected. Zero page errors; GET-only synthetic API fixtures. Evidence: OS temporary directory `customer-payment-documents/report.json`.
- Existing baseline CRM tests: 22 passed, one existing date-dependent August mock failed in `backend/test/schemeCallingService.test.js` with the current September date. It was not caused by these read features.
- No new npm dependency, token, shared UI fork, business table, accounting-view rewrite, customer contact or deployment was introduced.
- The shared launcher overlap is resolved by its owning task **Plan Gemini AI assistant** through a reserved fixed-header slot. Customer360/MIS regression verifies 80 pointer targets with 400 hit samples and 14 header layouts at all seven widths: zero occluded samples or overlapping controls. Purchases, existing scheme/occasion actions, Details, export, refresh and mobile filters remain reachable. Pointer/keyboard opening and Escape/Close focus restoration pass. Fresh 360px/1440px screenshots were visually inspected. CRM made no product changes to the launcher or shared shell.

### Premium audit adjudication

The scoped strict scanner exited with six findings in [premium-audit.json](premium-audit.json); it is not reported as a passing strict audit. It found no violation in the new customer/MIS files.

| Finding | Evidence / disposition |
|---|---|
| Root `DESIGN.md` missing | Maintained equivalent is explicitly designated by `docs/design-system/UX_RULES.md`; that policy says not to create duplicate contracts. Static scanner limitation. |
| Existing `SchemeCalling.jsx` form lacks `noValidate` | Existing operational form keeps native constraints while the focused editor integration reuses it. No blanket form rewrite was introduced. |
| Shared textarea resize rule not detected | Existing `web/src/components/shared/shared.css` applies `resize: none`; rule is external to the JSX scanner's local check. |
| Scrollbar findings in shared.css / globals.css | Existing styles contain standards-based properties elsewhere; findings are on earlier WebKit rule blocks. No new scrollbar owner was added. |
| Scrollbar finding in advance-orders.css | Existing, unrelated page stylesheet; left unchanged. |

## Completion score

8 / 13 tracked deliverables complete; general calling item 7 now has a verified read-only preview and pure domain core. This score refers to the explicit checklist above, not an estimate of implementation effort. General-call persistence/editor, reliable customer receipt attribution, general-call analytics and release validation remain open.

## Phase status

Customer360/MIS, source-backed call opportunities and existing call links are implemented and locally verified. General calling persistence is awaiting the specific new-table/schema approval required by the repository. The four proposed names remain `crm.call_tasks`, `crm.call_events`, `crm.contact_preferences` and `crm.call_rules`. The goal is blocked, not complete.

The same approval condition remained unresolved through at least three consecutive goal turns: the 35-test read/link/report phase, the 86-test calling-policy/preview phase, and this 99-test HTTP/privacy/launcher phase. Independent authorised work was completed during those turns. Remaining general-call queues, transactional saves, preferences/rules and management attribution depend on approval. Exact kitty receipt totals separately require a source exposing showroom/customer/account receipt identity or permitted underlying mappings; prior source metadata did not provide them. No pending test process or unresolved launcher task is being treated as a table approval. Resume implementation when the required schema decision or source evidence arrives.
