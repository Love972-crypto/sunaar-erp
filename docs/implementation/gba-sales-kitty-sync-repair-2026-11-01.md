# Task Completion Report — GBA sales and Kitty recovery

Date: 1 November 2026. Scope approved after the read-only diagnosis: protect source sync, repair missed windows, and recover GBA's verified October observations.

## Status per checklist item

- DONE — Source error protection: `backend/src/lib/reportSourceGuard.js`, `backend/src/services/sales.service.js`, `backend/src/services/kitty.service.js`. Linked-server failures delivered as MSSQL informational messages now reject ordinary replacement. Empty/malformed usable data cannot erase saved facts.
- DONE — Recovery scheduling: `backend/src/services/kittyStorage.service.js`, `backend/src/services/kitty.service.js`, `backend/src/cron/kittyDaily.js`. Roster-based period gaps, bounded historical day/period retry, six-hour cooldown, retained failure history, and full-cycle midnight completion. Future periods are not fetched. Sales/Kitty healers preserve date-only values without UTC shifting.
- DONE — Scoped recovery: `backend/scripts/repair-branch-report-gaps.mjs` and the two storage services. Read-only preflight, repeated Sales source observation, per-RSO/per-scheme reconciliation of all four Kitty metrics, active-roster/opening-date validation, no conflicting existing metrics, and insert-only apply. Source warnings remain explicitly partial in audit logs.
- DONE — Verification and deployment: targeted tests, production Node 20 syntax checks, file hash verification, original-file backup, narrow nine-file deployment, PM2 restart, healthy API, and post-recovery source comparison.
- NOT DONE — Upstream linked-server connectivity. The source still reports login/network timeouts. Ordinary all-branch replacement is blocked and retries while this persists. The recovered GBA data is protected, but normal automatic refresh is not certified restored. The particular failed server's historical relationship to each GBA omission was not proven.

## Live data result

| Metric | Before | After |
|---|---:|---:|
| October GBA sales rows | 482 | 671 |
| Sales dates represented | 24 | 31 |
| GBA Kitty daily rows | 7 | 110 |
| Kitty dates with source observations | 2 | 29 |
| GBA Kitty period rows | 14 | 40 |
| Kitty periods represented | P3 only | P1, P2, P3 |

Sales inserted: **189**, on October 1, 9, 17, 18, 22, 24 and 29. All 671 independently repeated source transaction keys are now present; no existing transaction-value difference was found. Stored source sales value including tax sums to **66,906,680.00**; this is the direct source field sum, not a new reporting/business formula.

Kitty inserted: **129** rows — 103 daily RSO rows and 26 period RSO rows. Both the daily and three-period sums reconcile to the unchanged monthly source: **200 accounts / 1,132,000.00** gross new value. P1 is 275,000.00; P2 is 424,000.00; P3 is 433,000.00. The source has no GBA Kitty rows on October 1 and 5; no artificial zero records were created for those dates. PRE accounts/value were zero in the observed source, with all required raw metric columns present and numeric.

Post-apply dry-run: Sales missing rows **0**, differing existing rows **0**; Kitty missing rows **0**, conflicts **0**. Existing business rows were not updated or deleted by recovery. Its logs say `partial` because source-wide completeness is not established.

## Changed files

Production files deployed:

- `backend/src/lib/reportSourceGuard.js` (new)
- `backend/src/services/sales.service.js`
- `backend/src/services/salesStorage.service.js`
- `backend/src/services/salesHealing.service.js`
- `backend/src/services/kitty.service.js`
- `backend/src/services/kittyStorage.service.js`
- `backend/src/services/kittyHealing.service.js`
- `backend/src/cron/kittyDaily.js`
- `backend/scripts/repair-branch-report-gaps.mjs` (new)

Verification files:

- `backend/test/reportSourceGuard.test.js` (new)
- `backend/test/salesSourceSafety.test.js` (new)
- `backend/test/salesSourceRecovery.postgres.test.js` (new)
- `backend/test/salesDayRefresh.test.js`
- `backend/test/kittyDaySync.test.js`
- `backend/test/kittyDayWindows.postgres.test.js`
- `backend/test/kittyHealingDate.test.js` (new)
- `backend/test/cronCacheBust.test.js`
- `backend/test/rosterActiveFilter.test.js`
- `backend/test/branchReportRecovery.test.js` (new)

No UI, package, dependency, production table/schema, or migration changes. The pre-existing `.mcp.json` modification was preserved.

## Verification

**107 targeted tests passed:** 76 isolated tests, 5 actual PostgreSQL Sales recovery tests, 14 existing Sales audit PostgreSQL tests, 9 Kitty day/recovery PostgreSQL tests, and 3 Kitty reporting PostgreSQL tests. Separately, roster validation passed 15 tests; its optional unrelated PostgreSQL case was skipped because no `ROSTER_ACTIVE_TEST_URL` was supplied. Test runner recorded zero external-network or `.env` read attempts. Owned disposable databases were dropped and the isolated local PostgreSQL instance stopped.

Runnable isolated regression checks, from `backend/` in PowerShell:

```powershell
$env:DOTENV_CONFIG_PATH = 'NUL'
$env:DB_HOST = '127.0.0.1'
$env:DB_PORT = '55439'
$env:DB_USER = 'sunaar_test'
$env:DB_NAME = 'sunaar_guard_nonexistent'
$env:DB_SSL = 'false'
Remove-Item Env:DOTENV_CONFIG_OVERRIDE, Env:DOTENV_KEY -ErrorAction SilentlyContinue
node test/run-tests.mjs branchReportRecovery.test.js cronCacheBust.test.js kittyDaySync.test.js kittyHealingDate.test.js kittyWindow.test.js reportSourceGuard.test.js responseCache.test.js salesDayRefresh.test.js salesSourceSafety.test.js
```

Real database suites require newly created empty loopback databases and their named test URLs; see `LOCAL_POSTGRES_VERIFICATION.md`. Never point tests at `backend/.env` or production.

User verification: select GBA and October 2026 in Sales; check the seven listed dates. Check Kitty October monthly, P1/P2/P3, and October 17 (4 new accounts / 30,000.00). Refresh the page so its short response cache expires.

## Deployment and rollback

Production baseline and local HEAD matched `703a76a02be1fcd895a04d10ded2732500271e77`. Only the nine listed production files were copied to `/opt/sunaar-erp`; no pull, install, build or migration was run. Each SHA-256 matched the reviewed local file; Node 20.20.2 syntax checks passed. The existing `sunaar-erp-api` process restarted and `/api/health` returned `status: ok` after deployment and recovery.

Original seven existing files are archived at `/opt/sunaar-hotfix-gba-20261101/backup/original-files.tar`; staged files and SHA-256 manifest are alongside it. Rolling back the code reintroduces unsafe partial-source replacement, so ordinary source sync should remain paused while investigating a rollback. Recovery inserts were source-observed business facts and should not be automatically deleted on a code rollback.

Local source evidence, aggregate apply/verification logs and test results are in the chat's visualization workspace under `C:/Users/samir/.codex/visualizations/2026/11/01/01a195f4-6189-7c62-a482-38514a995477/`. Raw source evidence is private operational data and was not committed or sent to another service.

## Completion score and phase status

**4/5 operational items complete.** ERP protection, tested deployment and verified GBA recovery are complete. Source-server connectivity remains unresolved; a healthy complete source execution is required to declare normal automatic sync restored.
