# Payments workspace: local implementation checkpoint

Status: bounded payment UI and shared-table phase locally verified. This is one phase of the full ERP goal, not a deployment or a claim that every route is complete.

## Audit and plan

Read the payment calculation specification, current service/controller/API, the complete payment page and stylesheet, shared table/filter contracts, and the required design-system guidance before changing the affected regions. The page serves dashboard, GEP, SLS, advance, booking, customer-order and other payments.

Confirmed issues included missing financial-year invoice identity, facts-only showroom populations, unknown amounts becoming zero, unpaired records labelled clean, reversed reconciliation explanations, an unsupported GEP liability claim, rounded CSV values, raw tables with hidden mobile fields, and background failures hidden behind cached data. The backend audit and primary-source research are in `code-research.md`.

The authorized plan preserved the locked `payments-v1` calculation while correcting scope, identity, coverage, source failure and presentation. It migrated the existing page's sections in phases to shared controls rather than introducing another table or button family. No npm package, business table, production migration or real account/contact mutation was needed for this phase.

## Implemented

- `web/src/pages/payments/PaymentMethodPage.jsx`: shared applied/draft reporting dates and multi-showroom scope, India date semantics, URL restoration, responsive shared KPI grid, method/showroom/RSO/voucher/GEP tables and mobile cards, canonical fixed-15 attached pagination for registers, keyboard detail expansion, empty/error/retry states, and retained-data refresh warnings.
- `web/src/utils/paymentPresentation.js`: strict nullable display values, exact monetary tooltips, common showroom UI/export merge, observed subtotals, distinct coverage/reconciliation status, and GEP period movement that requires both amounts.
- `web/src/styles/payments-pages.css`: the migrated payment workspace uses existing semantic tokens. Removed unused payment-specific grid/bill-row styles; the separate legacy Reports runner/output styles remain for its own migration.
- `web/src/components/shared/AppDataTable.jsx` and `shared.css`: opt-in compact density for short analytical breakdowns, an equal loading/empty/error frame, one active mobile/desktop DOM tree, and an attached footer at the bottom of the reserved table space.
- Backend/API: full authorized roster and opening floors, strict dates and scope, canonical financial-year/branch/invoice bill comparisons, stable source voucher identity, read-only repeatable-read requests, and explicit external GEP availability. See the backend report for exact files and SQL proof.

No-data/registered/not-open showrooms remain visible. Observed zero remains zero. A matched return does not become an actionable return difference: the locked legacy returned-bill count is separate from actual `DIFF_GRN` status. Voucher-only, sales-only and unavailable comparisons remain explicit. An observed match does not certify complete source ingestion.

CSV exports preserve supplied decimal values, source identities and blank unknowns. Method/showroom/RSO exports use the same presented populations; ADMIN counter records are excluded only from the explicitly labelled RSO subtotal. Voucher exports traverse every fixed-size page, reject inconsistent pagination, and abort when their account/report context changes. Monetary calculations are not recomputed from rounded labels.

GEP issued and applied amounts represent different dated events. Their difference is labelled period movement over the paired observed showrooms; the UI does not call it a closing balance or pending liability. Missing mappings, incomplete periods and provider errors remain unknown amounts.

## Verification record

- `web/test/paymentPresentation.test.js`: 6/6 passing at the initial presentation checkpoint, including paise, signed/zero/null values, roster merge, matched cancellation and GEP paired movement.
- `web/test/csv-pagination.test.js`: 6/6 passing for total-only pagination, server page caps, dynamic columns, early termination, moving totals, invalid metadata and downstream failures.
- `web/test/payments.browser.mjs`: isolated synthetic API/media fixtures; the seven-view/eight-width matrix passed (56 combinations), including fiscal invoice expansion, page2, complete17-row CSV, multi-showroom scope, GEP source states, refresh failure/retry and page empty/error states. `evidence/payments-browser.json` is the authoritative latest result, including any interrupted run.
- Backend checkpoint: 90 offline and 9 actual PostgreSQL checks passed, including concurrent writer isolation and repeated voucher documents. The dedicated loopback database uses only synthetic fixtures. No live provider calls were made.
- `evidence/payments-states-browser.json`: voucher loading/empty/error frame heights match at360/1440; voucher and issued-source retry, initial/empty page states and navigation-aborted export all pass. No page errors.
- `evidence/shared-ui-browser.json`: all8 widths pass, including compact loading/empty/error geometry (134px through1024;146px at wide widths), attached footer, one active editable DOM owner and retained values/selection/expansion across resize. The harness now waits for font loading before measuring busy-button geometry.
- JSX parsing and whitespace checks passed for the edited page/shared table. Integrated production build is a later root checkpoint.

## Remaining boundaries

Production source reconciliation, ingestion completeness, performance on real volumes and deployment remain unverified. The appended analytical-view column must be included in a future authorized rollout. Local read consistency applies within each request; multiple export requests and external GEP periods do not share a database snapshot. Pagination checks detect changed totals, but do not establish cross-request immutability when the row count is unchanged. The separate Reports runner and other ERP routes remain tracked phases.

Rollback should target this phase's listed regions while retaining unrelated work and other agents' changes. Do not reset the worktree or apply database changes to an existing environment as part of these fixture checks.

## Task Completion Report

### Status per checklist item
- [✅ DONE] Canonical scoped financial presentation and export — `web/src/pages/payments/PaymentMethodPage.jsx`, `web/src/utils/paymentPresentation.js`.
- [✅ DONE] Responsive shared controls and stable nested table states — `web/src/components/shared/AppDataTable.jsx`, `web/src/components/shared/shared.css`, `web/src/styles/payments-pages.css`.
- [✅ DONE] Bounded regression and source-state proof — `web/test/payments.browser.mjs`, `web/test/paymentPresentation.test.js`, `web/test/shared-ui.browser.mjs` and the evidence files above.
- [✅ DONE] Backend scope/identity/snapshot verification — exact file and test inventory in `docs/implementation/code-research.md`.

### Verification steps user can run
1. From the repository root, run `node --test web/test/paymentPresentation.test.js web/test/csv-pagination.test.js`.
2. Set `SUNAAR_QA_NODE_MODULES` to the installed Playwright runtime directory, start the existing Vite dev script from `web`, then run `node web/test/payments.browser.mjs` with `SUNAAR_QA_BASE` pointing at that local port. The script intercepts APIs/media and performs no business writes.
3. Set `SUNAAR_QA_PAYMENTS_PHASE=states` and run that browser script again for isolated failure/state/export-cancel checks.
4. Run `node web/test/shared-ui.browser.mjs` for the shared-control/frame regression. Screenshots and JSON evidence are saved under `docs/implementation/evidence`.

Completion score: 4/4 bounded implementation items. The complete ERP goal remains active. Integrated build, remaining routes, Figma module coverage and the explicitly stated production/source boundaries remain separate tracked work.
