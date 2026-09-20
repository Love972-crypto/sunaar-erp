# Reports Console implementation and verification

Status: this local implementation slice is verified, including the integrated build. This does not complete the ERP-wide goal.

## Audit and plan

Read the complete Reports page/API, source controller/routes/service, canonical controls and shared photo viewer before editing. The approved scope is a phased migration of the existing report runner: retain source procedures, existing storage effects, role policy and financial calculations; replace page-specific controls/tables, validate request boundaries, expose source provenance and prevent stale responses.

Confirmed defects were UTC-based browser defaults; permissive invalid/reversed dates and truncated fractional integer inputs; local-midnight SQL DATETIME parameters; an old request updating a newly selected report; swallowed catalog failure; internal SQL error details returned to clients; first-row-only column discovery; absent source output becoming an empty success; an all-branch BOID hint derived from facts; and an inaccessible photo dialog. The backend already restricts run endpoints to super administrators even though administrators can open the catalog. That policy remains unchanged.

## Changes

- `web/src/pages/Reports.jsx` and `Reports.css`: canonical report chooser, date/input/showroom parameters, mobile drawer, primary run action, attached fixed15 result table with complete mobile fields, exact CSV, catalog/source retry, explicit empty and loading frames, source/cache/requested-period labels, and account-keyed request ownership. Request parameters persist in the URL; returned rows retain their own applied parameter labels while a draft is edited. Source default dates are never described as a confirmed current financial year.
- `web/src/utils/reportConsole.js`: strict client validation, response cardinality checks, all-column discovery, unknown/zero distinction and direct source-value CSV access (including dotted column names and decimal strings beyond JavaScript integer precision).
- `backend/src/controllers/reports.controller.js`, `backend/src/utils/reportInputs.js`, `reportResult.js`: strict calendar/range/whole-number validation, normalized request metadata, source result validation and safe error copy. Empty result arrays remain valid; missing/malformed output fails.
- `backend/src/services/reports.service.js`: calendar-only SQL date wiring, early output validation before row reshaping, and honest stored-customer fallback copy. Procedure names, computations, source selection, existing retry policy and background persistence remain intact; the stock manifest/storage region was not changed by this slice.
- `backend/src/services/legacyBranchOfficeMappings.service.js`: extract existing GEP routing evidence unchanged; report options begin with the authorized `core.v_active_branches` roster, then attach unique routing or explicit missing/ambiguous states. Revalidate an explicit BOID at run time. `paymentsInsights.service.js` imports this extracted helper.
- `web/src/components/ui/PhotoLightbox.jsx` and its CSS: use the shared dialog focus/scroll/Escape lifecycle, shared controls, bounded token layout, loading/failure/retry, gallery keyboard navigation and opener restoration.
- `SearchableSelect.jsx` / shared CSS: additive disabled-option behavior for pointer selection, keyboard navigation, select-all and accessibility. The default enabled-option path remains unchanged.
- `FormDrawer.jsx`, `ConfirmDialog.jsx`, `ConfirmWithReasonDialog.jsx` / shared CSS: fixed-size close controls reserve actual icon space instead of consuming it with text-button padding. Existing close and busy guards remain.
- `web/src/styles/payments-pages.css`: remove unused legacy Reports runner styles after verifying no remaining source consumer.

## Research evidence

The installed Tedious driver reads UTC fields when `useUTC` is enabled. The configured node-mssql connection does not override its default `true`, so a local-midnight JavaScript Date can encode the previous calendar day in India. Use UTC calendar construction for these date-only DATETIME parameters. The test inspects actual installed-driver wire bytes in India, Auckland and UTC and tests the service parameter wiring. [Official node-mssql configuration documentation](https://tediousjs.github.io/node-mssql/).

## Verification checkpoint

- Nine backend tests pass with no skips: invalid/optional/reversed dates, exact positive integers, installed-driver date bytes in three timezones, real service parameter wiring, malformed source output before reshaping, all-row columns, routing ambiguity in both directions, catalog policy/failure and safe SQL errors.
- Three frontend model tests pass: invalid parameter focus targets, missing routing, response completeness, dotted CSV column names, leading-zero IDs, exact large decimals, null/zero and formula escaping; unsupported bookmarked parameters are removed before both request and result metadata.
- The mapping extraction passes13 Payments regressions:8 actual PostgreSQL fixture checks and5 controller/snapshot checks, no skips, using only the owned local disposable Payments database.
- Reports/shared import bundling and JSX parsing pass. The project Premium static audit reports0 findings; this is not a visual or accessibility certification.
- Reports browser PASS:72 report/width combinations, complete17-row CSV, missing/zero, source metadata, native India-date defaults, invalid focus, scoped BOID, photo focus, stale-response discard, error/retry and role policy. Loading/error/empty table frames are identical at360 (407.64px) and1440 (399px). Evidence: `evidence/reports-browser.json`.
- Targeted bookmarked-parameter regression PASS at360/1440: hidden dates/BOID/cutoff cannot claim a selection omitted from the source request. Evidence: `evidence/reports-metadata-browser.json`.
- Shared follow-up PASS at all8 widths:44px close targets/16px icons, disabled mapping pointer/keyboard/select-all, collision-safe punctuation expansion IDs, gallery arrows/photo retry/focus restoration. Evidence: `evidence/shared-followup-browser.json`. The existing complete shared suite also passed again (`evidence/shared-ui-browser.json`).
- Integrated build PASS:712 modules,22.53s, unchanged browser target. An earlier build caught incompatible Stock BigInt syntax; exact decimal-string arithmetic corrected it without a new dependency or target change.

## Verification steps

1. Run the existing frontend development server, sign in through an authorized test environment, and visit `/reports`.
2. At360/390/430/768/1024/1280/1440 widths, choose each report, review parameters, run, inspect all fields, move to page2 and export the complete returned result.
3. Inspect a missing/ambiguous showroom option; it must remain visible and unavailable. Validate malformed or reversed date/count input without issuing a source request.
4. Simulate catalog/source failures, retry and stop waiting; then switch reports while an older response is pending. That response must never replace the new result. Stop waiting does not claim server-side cancellation.
5. Open a product photo, navigate the gallery with arrows, retry a failed image, tab within the dialog, close with Escape and confirm focus returns to its opener.
6. From `backend/`, with the loopback environment in `LOCAL_POSTGRES_VERIFICATION.md` (`DOTENV_CONFIG_PATH=NUL`, `DB_HOST=127.0.0.1`, `DB_NAME=sunaar_guard_nonexistent`), run `npm test -- reportsConsole reportSource`. The runner adds `--experimental-test-module-mocks` for both files. Then run `node --test web/test/report-console.test.mjs`. Browser fixtures intercept every API/external request and use synthetic identities only.

## Boundaries and remaining work

The returned source recordset is preserved; it does not prove that every upstream branch answered or that source dates/formulas match the analytical dashboards. Existing report-triggered storage may continue after HTTP abort. The server does not offer durable job cancellation or cross-request source versions. Large source-default reports still arrive in one response before client pagination/export; live latency and memory performance are not established. No production connection, report execution, schema migration, provider reconciliation or deployment was performed.

Completion score:5/5 for this local slice — request boundaries, shared UI, isolated regression tests, browser composition and integrated build. The provider/production boundaries above and the ERP-wide goal remain outstanding.
