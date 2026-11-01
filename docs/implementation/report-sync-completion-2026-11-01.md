# Task Completion Report — Sales / Kitty recovery and reliability

Date: 1 November 2026. Production backend/alerts checked at 11:20 UTC / 16:50 IST; frontend published and checked at 11:25 UTC / 16:55 IST. The full real-source 500-showroom rollout is **not yet certified**: DBA/IT source implementation and real capacity acceptance remain external gates.

## Why today's data was missing

1. The all-showroom JewelDB procedures returned partial rows with source failure/timeout warnings. ERP must not replace a complete window from that partial result. Unique showroom codes solve identity, not completeness or source availability.
2. The first observed recovery rollout planned closed days only. Today's date was excluded. That omission is fixed: startup and scheduled discovery include today's eligible selling roster, with durable retries.
3. On the first day of a month, Kitty FTD could choose an older covering month snapshot even when newer daily rows existed. The reader now prefers today's stored daily window; verified empty daily evidence also prevents fallback to an unrelated nonzero monthly result.

Two controlled Sales recovery passes added **126 records**; the Kitty pass added **22 RSO rows**. These are recorded inserts, not an assertion of full source completeness. Later automatic recovery kept adding data: at 11:07 UTC GBA had 14 Sales rows and 3 Kitty daily rows. DLK and MC3 had no rows in the source observation; they remain unknown/pending, never certified zero. PRA had one source RSO-owner disagreement: its existing owner was preserved and a persistent review issue recorded while distinct missing records were recovered.

Evidence: [controlled today recovery](evidence/report-today-recovery-production-20261101.json). Earlier GBA October recovery and backups are in [the GBA report](gba-sales-kitty-sync-repair-2026-11-01.md).

Post-deployment follow-up at **11:28 UTC / 16:58 IST** confirms all 18 current-day branch/pipeline jobs attempted again, the main process stayed online without another restart, and GBA increased to **19 Sales rows / 3 Kitty rows**. Across the seven showrooms with observations, stored daily counts reached 210 Sales rows / 38 Kitty rows. DLK/MC3 remain absent/unknown. [Live recovery follow-up](evidence/report-current-recovery-followup-20261101.json).

## Status per checklist item

| Status | Item and implementation |
|---|---|
| DONE | Today recovery + first-day Kitty selection: `backend/src/services/observedReportRecovery.service.js`, `reportSyncCoordinator.service.js`, `kittyWindow.service.js`, Sales/Kitty storage publishers |
| DONE | Restart-safe work, fenced leases, durable retry, current/history fairness, configuration retirement: `backend/src/services/reportSyncJobs.service.js`, `reportSyncCoordinator.service.js`; three approved `integrations` tables only |
| DONE | Authenticated source client, exact full projections, transactional corrections/deletes/empty publication and exclusive writer fences: `reportSourceAdapter.service.js`, `verifiedReportSync.service.js`, `salesStorage.service.js`, `kittyStorage.service.js`, `utils/*ReportProjection.js`, `reportPublicationMode.js` |
| DONE | Current roster/config/epoch-bound certified-empty reporting; observations never become proof: `reportCertifiedCoverage.service.js`, `salesInsights.service.js`, `kittyWindow.service.js`, `reportSyncHealth.service.js` |
| DONE | Automatic active-roster discovery and bounded 500-showroom queue tests: `reportSyncPlanning.js`, `reportSyncCoordinator.service.js`, `reportSyncJobs.postgres.test.js`; no literal production showroom list |
| DONE — LIVE | Admin-only **Sales → Report Sync Health**, all roster rows, current/selected-window coverage, retry issues, webhook delivery, 50-row pager: `web/src/pages/sales/ReportSyncHealth.jsx`, model/CSS, API/routes/sidebar and existing Sales coverage labels |
| DONE — LIVE | ERP webhook sender and published n8n receiver: `reportSyncAlerts.service.js`, `cron/reportSyncAlerts.js`, controller/server wiring. All **18** initial branch/pipeline outboxes acknowledged; pending 0, failed 0 at 11:20 UTC |
| DONE | Guarded local unit/real PostgreSQL verification, production migration/code backups, Node20 syntax/hash checks and API verification. No dependency installed; `.mcp.json` left untouched |
| PENDING — DBA/IT | Real independent branch source interface, exact field/query mapping, consistent source snapshot, long-history/restore contract, secure source configuration and conformance. [Exact handoff](report-sync-dba-handoff-2026-11-01.md) |
| PENDING — REAL CAPACITY ACCEPTANCE | Production 500-showroom freshness/catch-up SLA, independent source total reconciliation and outage/restore acceptance. Local synthetic tests do not establish real SQL-server capacity |

## What is live and what is deliberately gated

Live production runs **observed daily recovery** for today and older dates. Two stable source reads can recover compatible missing data branch by branch; closed days remain insert-only, today's Kitty values can grow monotonically, and conflicts stay pending. Source warnings/absent showrooms never count as certified empty. This interim source path cannot authoritatively reconcile deletions or prove full history.

The complete ERP authoritative runtime is deployed but `REPORT_VERIFIED_SYNC_ENABLED=0`; real source configuration is not available. Its authenticated branch-specific client, worker, exact publishers and proof readers are tested and ready for source acceptance. Turning that flag on without a conformant source would correctly block source work, not manufacture proof. Legacy financial writers are gated before source calls and at publication; durable protected-scope fences survive a flag rollback. Other ERP pipelines keep their existing behavior.

Live admin APIs: `/api/sales/sync-health` and `/api/kitty/sync-health`, admin-authenticated. Default dates now include today. Ten active roster rows are represented, including the non-selling warehouse; nine are trading selling showrooms. Health separates stored rows from verified windows, includes all branch issue counts beyond the 100-detail sample and exposes no secret webhook URL.

Receiver: [Sunaar ERP - Sync Alerts](https://anvatrixindia.app.n8n.cloud/workflow/PwUSq3Y3kQrxBV6u). Events contain only branch/pipeline counts, fixed reasons and timestamps. UUID/payload persist before delivery; failed/mismatched acknowledgements retry the same event. Delivery is at least once; receiver deduplication is best effort. Unchanged incidents stay quiet. This receiver is not an independent monitor for a fully stopped ERP process. [Alert operations](report-sync-alerts-2026-11-01.md).

## Verification evidence

| Check | Result |
|---|---|
| Source client/proof/worker/conformance | [33 passed](evidence/report-source-worker-conformance-20261101.json); includes authenticated paging, truncation, timeout, exact projection/configuration and 500 isolated worker jobs |
| Admin health controller | [4 passed](evidence/report-sync-health-controller-20261101.json); today default, disabled/missing source config, sanitized alert failure |
| Sales projection/publisher/readers/compatibility | [95 passed](evidence/sales-verified-final-20261101.json) plus [14 audit compatibility](evidence/sales-verified-audit-20261101.json): 109 distinct checks, 51 actual PostgreSQL |
| Kitty protection and alert persistence | [48 PostgreSQL checks](evidence/report-alert-kitty-protected-pg-verification-20261101.json), [25 unit checks](evidence/report-alert-protected-unit-verification-20261101.json); later alert delivery extension [8 PG](evidence/report-alert-delivery-pg-verification-20261101.json) + [6 unit](evidence/report-alert-delivery-unit-verification-20261101.json), overlapping earlier alert suites |
| Queue migration, lease/restart, issue aggregation | [35 actual PG checks](evidence/report-sync-attention-queue-pg-verification-20261101.json); preserves existing observed state across additive migration; all 500 branch issue counts retained beyond bounded detail samples |
| Proof-aware Kitty/health/legacy readers | [Final peer regressions](evidence/report-certified-readers-20261101.json), [legacy compatibility](evidence/report-certified-readers-legacy-20261101.json); current config/epoch/opening checks, mixed-period geometry and true zero versus unknown |
| Browser/build | Production Vite build; 30 relevant UI model tests; [27 viewport/theme checks](evidence/report-sync-health-browser-20261101.json), 500-row roster/50-row paging, loading/empty/error/refresh, admin access, phone filters/focus, no page errors/external requests/business mutations/axe violations |
| Production | [Runtime evidence](evidence/report-sync-runtime-production-20261101.json): 38 files hashed, 34 Node20 syntax checks, specific migration verified; `/api/health` 200, unauthenticated admin health endpoints 401, main PM2 process online; other two apps unchanged |
| Frontend production | [Publish evidence](evidence/report-sync-web-production-20261101.json): all 152 build files hash-verified; public homepage and `/sales/sync-health` serve the new entry bundle; new health JS/CSS and API health return 200 |

Browser widths: 360 → 905 → 1240, then 390/430/768/1024/1280/1440, in light/dark/AI. Existing shared Anvatrix components and Roboto Condensed retained; no global font/style change. Old linked design docs conflict with current owner instructions; this was flagged during implementation.

The final queue benchmark used 500 synthetic showrooms, 1,000 windows, four consumers, 900 verified jobs, 100 deliberately blocked jobs and four recovered expired leases. [Measured results](evidence/report-sync-attention-500-benchmark-20261101.json): 18.7 seconds total, p95 claim 107 ms on the local test system. This measures control-state behavior, not real source/network/production throughput. Initial source concurrency stays four; recurring full historical snapshots can require source indexing/materialization and measured tuning.

Tests ran with `DOTENV_CONFIG_PATH=NUL`, loopback database guards and no production source calls. No skips or blocked network/dotenv attempts in the cited successful runs. After testing, 25 exact owned fixture databases were dropped, owned PostgreSQL port 55439 stopped and browser/Vite processes closed. User apps and unrelated servers were not stopped.

## Changed files and rollback

Full task inventory: [changed-file list](report-sync-changed-files-2026-11-01.txt). Runtime deployment list/hashes are retained privately alongside the release archive. Business facts remain in existing `sales`/`kitty` homes; only the three previously approved `integrations` control tables were created/extended. No `public` business table or extra npm package was added.

Backend release backup: `/opt/sunaar-verified-runtime-20261101/backup/original-files.tar` (27 pre-existing files), private `backend.env`, and validated `integrations-before.sql` (30,138 bytes). The specific verified migration is additive and was applied alone, not the whole migration suite. Main process only: `sunaar-erp-api`. Before any authoritative publication, restoring that code/env archive with the additive columns left in place returns to the previous observed release. **After authoritative publication, do not downgrade to code without durable scope fences.** Pause verified work and retain committed facts/proof while investigating.

Earlier today backups: `/opt/sunaar-current-recovery-20261101/backup/original-files.tar` and `/opt/sunaar-owner-review-20261101/backup/original-files.tar`. Earlier phase backups remain linked in their reports. The initial live deployment preceded GitHub publication; its evidence is tied to file hashes and backups. The subsequent owner-authorized Git release uses `codex/report-sync-recovery-20261101` into `main`, excluding the pre-existing `.mcp.json` change. No unrelated app deployment was performed.

Frontend previous build: `/opt/sunaar-verified-runtime-20261101/backup/web-dist-before`; source backup `web-source-before.tar`. Old hashed assets were retained in the new release for already-open browser tabs. Local/production Git bases matched `703a76a02be1fcd895a04d10ded2732500271e77`; only task source files were overlaid, with no git pull or unrelated release. Frontend swap did not restart any app. Read-only source conformance script and DBA field/example pack were also deployed.

## Verification steps an operator can run

1. Sign in as ERP admin and open **Sales → Report Sync Health** (`/sales/sync-health`). Default selected dates include today. Review GBA, DLK, MC3 and PRA, proof times, missing days and fixed retry reasons. Registered/non-selling branches must stay visible with their proper state.
2. Review webhook delivery counters; the receiver workflow link above contains saved executions. No endpoint token needs to be pasted into chat.
3. Read-only server audit, from `backend/`: `node scripts/check-report-sync-health.mjs --from 2026-11-01 --to 2026-11-01`. Rows alone must never be labelled complete.
4. Source-team conformance commands and exact JSON fields are in the [DBA/IT handoff](report-sync-dba-handoff-2026-11-01.md). These do not enable source publication or write ERP data.
5. Pure verification from repository root in PowerShell:

```powershell
$env:DOTENV_CONFIG_PATH='NUL'
$env:DB_HOST='127.0.0.1'
$env:DB_NAME='sunaar_guard_nonexistent'
Remove-Item Env:DOTENV_CONFIG_OVERRIDE,Env:DOTENV_KEY -ErrorAction SilentlyContinue
node backend/test/run-tests.mjs reportSourceCoverage reportSourceAdapter reportSourceConformance verifiedReportSync reportSyncHealthController
node --test web/test/report-sync-health-model.test.mjs web/test/sales-dashboard-model.test.mjs web/test/sales-category-model.test.mjs
```

Real PostgreSQL suites require fresh guarded loopback fixtures; never point tests at `backend/.env`. Browser verification uses the existing fixture runner and its memory/loopback safety gates; no package installation is required.

## Completion score and phase status

**8 / 10 checklist items complete; ERP implementation phase 8 / 8 live and verified.** The two external source/capacity acceptance gates remain pending. Do not activate full authoritative production before they pass. This report does not claim every historical missing record is recovered or that 500 real showrooms have already passed production acceptance.
