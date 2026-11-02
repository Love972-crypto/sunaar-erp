# RSO target-list removal and Kitty sync diagnosis — 2 November 2026

## Owner-approved scope

Only a Super Admin can remove an RSO from Set RSO Targets, effective from the selected month onward, or restore them. The owner chose this option on 2 November. Removal is a target-entry exclusion: saved salary/target amounts, sales, employee accounts, incentive calculations and finalized payouts remain intact. Restore clears the exclusion and reveals the existing records again. It is not employee termination or cancellation of earned incentive.

The owner also requested investigation of failed Kitty runs before the next Hostinger deployment. Production was inspected read-only; no RSO was removed and no production settings or data were changed for this task.

## Audit and implementation plan

- The RSO editor unions active employees and saved salary rows. Deleting one row or deactivating an employee cannot reliably remove the person. The existing `rso_status.is_active` field only dismisses the no-target alert and has broader permissions.
- Add separate removal month/revision columns to existing `targets.rso_status`, not a new table. Use Super Admin guards at both the route and service, required reasons, version checks and transactional audit records.
- Filter the target list, template and alert queues before pagination. Keep a separate paginated removed register for restoration. Reject stale saves/imports and skip removed RSOs when copying into excluded months.
- Fix Kitty scheduling so a previous-month failure does not skip the current month. Keep recording failure if any attempted window fails.
- Show fixed, safe sync failure reasons and query the selected month's last successful monthly sync independently of the recent history limit.

The implementation retains the current Anvatrix components, Roboto Condensed and token styles. Older linked design documents describe legacy Oswald/glass components, which conflicts with the current repo instructions and screen. That conflict was flagged; this task extends the existing product UI.

## Production findings (read-only, approximately 10:55 IST)

The production checkout was still `084be9d`; the staff-gates release `5c7bd3c` had not been deployed. The failed Kitty runs therefore were not caused by that new release.

Recent Kitty logs consistently reported `SOURCE_REPORT_INCOMPLETE`, with fixed diagnostics for source login/timeout, network, failed branch reads and unavailable report dependencies. The protection against replacing stored data with a partial report was working. These source failures are real and are not converted to success by this change.

November's latest recorded successful monthly run was **1 November 2026, 13:20:35 IST** (`2026-11-01T07:50:35.293Z`), with nine inserted rows. The old UI said “Not synced yet” because this success had fallen outside the latest 50 global log entries. A successful historical run is not a claim that every showroom is complete now.

The separate observed-recovery worker was active. In the six hours inspected, Kitty attempts included six partial recoveries, 373 branch-unavailable results, 27 configuration-changed results and six ambiguous-identity results. These are attempts, not counts of distinct showrooms. Observed recovery does not certify source completeness.

Historical dates in the screenshot were queued repairs of previously failed windows, not an accidental change to today's date.

## Behavior and safeguards

- `GET /api/targets/rso-removed` and `POST /api/targets/rso-removal` require `super_admin`. Removing/restoring cannot be enabled by changing the browser alone.
- Each change requires a loaded removal version and a reason of 3–500 characters. A revision counter detects remove/restore cycles as well as direct stale edits. Audit events use the existing `target_scheme` history.
- The existing alert-dismissal endpoint cannot change removal fields. Normal target saves cannot clear an exclusion. Import uses the same protected save path. Copy retains existing destination data and skips new copying of removed keys.
- A failed action keeps the typed reason and draft. Unsaved target edits are discarded only after a confirmed removal/restoration succeeds. Read-only/older-server responses without a removal version cannot enable the action.
- There is no new npm dependency or new business table. Migration: `backend/db/migrations/2026_11_02_rso_target_removal.sql`.

## DBA / IT work still required

The source outage remains outside these code fixes. The DBA must run the Kitty HO procedure `SP_RSO-Wise-New-AND-PreMatured-Reports_HO` for the affected dates and cutoffs, identify the failing linked-server dependencies, and correct their login mapping/credentials, network/firewall/VPN availability and SQL permissions. The HO procedure may print a failure yet return other showrooms' rows; a returned result set alone is not proof of success.

After repair, re-run current-day and current-month requests with no failure messages, reconcile showroom counts and amounts independently, and verify ERP recovery catches up. Keep the incomplete-source guard enabled. Do not share connection secrets in chat or commit them.

For the already-requested 500-showroom verified solution, the branch-isolated source interface and its acceptance tests are still needed: [DBA handoff](report-sync-dba-handoff-2026-11-01.md) and [source contract](../REPORT_SOURCE_CONTRACT.md). Unique showroom codes alone do not repair unavailable source connections.

## Task Completion Report

### Status

- DONE — Super Admin removal/restoration, effective month, persistent exclusion, version checks and audited reasons: `backend/src/services/targets.service.js`, `backend/src/controllers/targets.controller.js`, `backend/src/routes/targets.routes.js`.
- DONE — Additive columns only: `backend/db/targets-schema.sql`, `backend/db/migrate.js`, `backend/db/migrations/2026_11_02_rso_target_removal.sql`.
- DONE — Removed register, confirmations, retained failed drafts and keyboard focus: `web/src/pages/targets/SetRsoTargets.jsx`, `web/src/pages/targets/targetEditorModel.js`, `web/src/api/targets.js`, `web/src/components/ui/ConfirmWithReasonDialog.jsx`.
- DONE — Independent current-month scheduling and accurate monthly status: `backend/src/services/kitty.service.js`, `backend/src/services/kittyStorage.service.js`, `backend/src/controllers/kitty.controller.js`.
- DONE — Safe failure descriptions and source-health navigation: `web/src/pages/targets/KittySchemes.jsx`, `web/src/pages/targets/kittySyncStatusModel.js`, `web/src/api/kitty.js`.
- DONE — Backend regressions: 262 checks, zero failures/skips; guarded fixtures did not access production or read production `.env`. The new PostgreSQL removal suite has 16 checks. Fixture databases were dropped and the owned PostgreSQL cluster was stopped.
- DONE — Frontend models: 58 checks; final normal production build passed in 33.07 seconds, fixture mode disabled (`index-Dy3gRPkK.js`).
- DONE — Three browser suites passed: new removal/Kitty acceptance 13 checks, existing target editors 44, legacy inactive/restore 3. Verified 360 → 905 → 1240 and 390/430/768/1024/1280/1440 in light/dark/AI; zero unexpected writes, external requests or browser errors. Removal dialogs passed axe checks in all themes. Successful removal restores keyboard focus to Edit.
- NOT DONE — Hostinger rollout. The owner requested commands one at a time after these changes.
- BLOCKED — Complete source refresh: DBA repair of the failing source dependencies and independent reconciliation are still required. This task does not claim 500-showroom production acceptance.

### Test files changed

- `backend/test/rsoTargetRemoval.postgres.test.js` (new)
- `backend/test/kittySyncStatus.test.js` (new)
- `backend/test/kittyDaySync.test.js`
- `backend/test/targetsAuthorization.test.js`
- `backend/test/targetsIntegrity.postgres.test.js`
- `backend/test/errorExposure.test.js`
- `web/test/target-editor-model.test.mjs`
- `web/test/kitty-sync-status-model.test.mjs` (new)
- `web/test/rso-target-removal.browser.mjs` (new)

The existing integrity-test pool wrappers now forward PostgreSQL's callback-style connection API and release errors. Assertions are unchanged; this repairs a fixture hang and retains actual concurrent-copy snapshot checks.

### Verification steps

1. From the repo root: `node --test web/test/target-editor-model.test.mjs web/test/kitty-sync-status-model.test.mjs`.
2. From `web/`: `npm run build` (normal mode; do not set `SUNAAR_QA_FIXTURE=1` for a deployed build).
3. Backend tests use `node backend/test/run-tests.mjs`; PostgreSQL suites additionally require their own newly empty loopback fixture databases. `RSO_TARGET_REMOVAL_TEST_URL` must match the guarded `sunaar_rso_target_removal_test_*` naming rule. Never point a test at production.
4. On a fixture-mode Vite server with the dead backend proxy, run `web/test/rso-target-removal.browser.mjs`, `web/test/target-editors.browser.mjs` and `web/test/rso-status-reason.browser.mjs` with the existing `SUNAAR_QA_BASE`, `SUNAAR_QA_NODE_MODULES` and private evidence directory variables.
5. After deployment, a Super Admin sees Remove from targets and Removed RSOs on Set RSO Targets. An Admin/manager does not. In an isolated test environment, remove a synthetic RSO, reload, check prior/current/future months and restore. Do not remove a real employee merely to smoke-test the release.

### Deployment order and rollback

Deploy the new backend and the two additive 2-November migrations (staff gates, then RSO target removal) before serving the new frontend. Use the narrow migration files, not a replay of the full production migration history. Preserve server-local backups and unrelated PM2 processes.

An old backend ignores the RSO removal flag. The older RSO incentive save also deletes other staff classes' gate rows. After these features are used, retain the new backend when rolling back only the frontend. Production source-connection failures need the DBA work above; redeploying this UI cannot resolve those failures.

Implementation completion: **8/8 verification groups complete**. Owner-authorized Git publication follows these checks on `codex/rso-removal-kitty-status-20261102` into `main`; the unrelated pre-existing `.mcp.json` edit is excluded. Operational deployment and source acceptance are separate outstanding stages.

Compact evidence: [verification summary](evidence/rso-removal-kitty-status-verification-20261102.json). Detailed fixture reports and screenshots remain in the local private verification workspace; no live employee/customer data is included in test artifacts.
