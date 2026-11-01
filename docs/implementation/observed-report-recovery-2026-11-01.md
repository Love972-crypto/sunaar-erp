# Automatic Sales / Kitty observed recovery — 2026-11-01

Historical closed-day release. The subsequent today-inclusive recovery, first-of-month Kitty selection fix, protected current-day owner review and alert deployment are recorded in [the latest completion report](report-sync-completion-2026-11-01.md). This document preserves the earlier phase's verification and backups.

## Problem and authorized scope

Showroom codes in PostgreSQL are unique. The failure is upstream: the existing all-showroom JewelDB procedures can return rows and SQL informational timeout warnings together, omitting an unavailable showroom. A global replacement either used to accept that incomplete result or, after the earlier safety fix, correctly refused it but could not progress for healthy showrooms.

The user authorized applying a durable solution across showrooms and approved `integrations.sync_jobs`, `integrations.sync_attempts` and `integrations.sync_checkpoints`. This phase extends those existing approved tables and adds automatic, insert-only recovery for **closed daily Sales and Kitty windows**. No new table, dependency, UI, source permission or source procedure is introduced. Earlier GBA recovery and source-warning guards are retained.

## Implemented behavior

- The active selling roster and `active_since` determine eligibility. Registration without trading is valid; no pre-opening work is published.
- Up to 500 branch jobs for the same date share two source reads. Equality is checked separately for each showroom, so a missing or changed showroom does not block stable peers. Kitty additionally reads the configured cutoff variants and requires the same RSO set and NEW metrics; there is no fallback for missing cutoff rows.
- Only validated missing rows may be inserted. Existing records must all still be present and unchanged. Conflicting amounts, missing old records, ambiguous identities and stale/configuration-changed observations remain blocked with an explicit persisted error code. A newer successful sync prevents a late old response from reintroducing removed records.
- Facts, attempt receipt and job state commit in one PostgreSQL transaction. Lease generations prevent stale workers from publishing. Heartbeats renew a batch, and abandoned work can be reclaimed after a process restart.
- Successful observations remain `observed_partial`, with another attempt after six hours. They never advance `verified_through`, turn an absent branch into zero, or claim source completeness. Failed jobs are retained without a retry-count deletion cap.
- One global observed batch runs at a time, with a persisted minimum ten-minute interval. Automatic ticks run every ten minutes plus startup; the interval and leases survive restart. Source requests have a 180-second deadline and a separate single-connection pool. The post-fetch 250,000-row guard is not a streaming memory guarantee.
- The authenticated sync-health routes expose observed recovery state and durable diagnostics, including up to 100 unresolved queue issues and total/due issue counts. Errors stay visible during their retry cooldown. No emails or third-party messages are sent.

The ordinary guarded Sales and Kitty writers remain in place. Their successful daily receipts, and Sales monthly receipts, now commit with their facts so stale observation checks also cover a newer sync that removed every row for a branch.

## Live source check

A deliberately read-only check of 31 October fetched each pipeline twice. Sales returned 397 rows including report totals, with records for eight selling showrooms. Kitty returned 47 rows including report totals, with records for seven. Each pair was stable within each present showroom. **Both pipelines still emitted `SOURCE_REPORT_INCOMPLETE`.** These are observations, not complete-source certifications; absent branches may be offline or have no activity, and this result cannot establish which without source evidence.

Raw financial responses are kept only in the private operational workspace; they are not included in this report or repository evidence.

## Files

Production files for this phase:

- `backend/src/services/observedReportRecovery.service.js` — shared reads, branch isolation, strict preflight and worker.
- `backend/src/services/reportSyncJobs.service.js` — observed batch claims, heartbeat, atomic finalization and diagnostics.
- `backend/src/services/salesStorage.service.js`, `backend/src/services/kittyStorage.service.js` — insert-only transactional publishers and stale-publication fences.
- `backend/src/services/salesHealing.service.js` — retain positive observed coverage and unresolved healing work.
- `backend/src/services/kitty.service.js` — export existing pure report indexing helpers.
- `backend/src/cron/observedReportRecovery.js`, `backend/server.js` — automatic scheduling and shutdown.
- `backend/src/controllers/reportSyncHealth.controller.js` — explicitly unverified recovery state.
- `backend/db/migrations/2026_11_01_report_sync_observed.sql` — additive migration of approved tables.
- `backend/db/migrations/2026_11_01_report_sync_control.sql`, `backend/db/migrate.js` — fresh-install definitions and migration ordering.

Tests: `backend/test/observedReportRecovery.test.js`, `backend/test/reportSyncJobs.postgres.test.js`, `backend/test/salesObservedRecovery.postgres.test.js`, `backend/test/kittyObserved.postgres.test.js`, plus existing Sales/Kitty writer, healer, source guard and planning regressions.

## Verification and deployment

**174 distinct targeted tests passed:** 102 unit/regression checks and 72 actual PostgreSQL checks. All had zero skips, failures, blocked external-network attempts or production `.env` reads. Evidence:

- [100-test unit selection](evidence/observed-recovery-unit-20261101.json), plus the two new heartbeat cases in the [10-test final worker suite](evidence/observed-recovery-heartbeat-20261101.json). Its other eight cases overlap the 100-test selection.
- [23 PostgreSQL queue tests](evidence/observed-recovery-queue-20261101.json), including 500-job sharing/isolation and bounded health issues; six health unit tests in that report overlap the unit selection.
- [31 PostgreSQL Sales tests](evidence/sales-observed-verification-20261101.json): 12 observed, five manual recovery and 14 existing audit tests. This file is explicitly a receipt transcribed from successful guarded tool outputs; those original runs did not use the runner's `--report` option. Ten accompanying Sales unit tests overlap the unit selection.
- [18 PostgreSQL Kitty tests](evidence/kitty-observed-verification-20261101.json): nine observed and nine existing daily-window tests. Its 28 unit tests overlap the unit selection.

Separately, private saved real-source payloads passed the actual publishers in isolated PostgreSQL: [383 Sales rows across eight branches](evidence/sales-observed-source-verification-20261101.json), and [39 Kitty RSO rows across seven branches](evidence/kitty-observed-source-compatibility-20261101.json), with eight Kitty summary rows explicitly excluded. No branch was rejected. These compatibility probes made no production writes or source calls. Raw values stayed private; the Kitty [guarded source fixture report](evidence/kitty-observed-source-verification-20261101.json) also passed.

The production backup directory is `/opt/sunaar-observed-recovery-20261101/backup/`: a verified archive of nine existing files, original file hashes, private `backend.env`, and a 28,831-byte schema-only `integrations-before.sql`. Twelve files were deployed, all hashes verified; ten JavaScript files passed the production Node 20 syntax check. Only the additive observed migration was applied. No new tables or business schemas were created, and no full migration replay was run.

[Production verification at 09:22:44 UTC](evidence/observed-recovery-production-20261101.json):

| Pilot, 31 October | Claimed branches | Matched observed branches | New inserts | Pending source absence |
|---|---:|---:|---:|---|
| Sales | 9 | 8 | 0 | DLK |
| Kitty | 9 | 7 | 0 | DLK, MC3 |

Available pilot records were already stored; zero inserts demonstrates idempotent matching, not a new recovery claim. An absent source branch is not a certified zero. Both pilots made two source reads and retained the warning in their receipts. For the deliberately sequential Kitty pilot, automatic recovery was disabled and only the manual pilot's ten-minute cooldown was bypassed; global lease exclusion remained enforced. Automatic production scheduling retains the default ten-minute cooldown.

Automatic recovery was enabled at 09:22:15 UTC. The main API restarted, remained online (PID 190226), and its startup tick correctly returned idle because the preceding pilot's persisted cooldown survived restart. `/api/health` returned 200; unauthenticated Sales and Kitty sync-health calls returned 401. The controller reported `observedRecoveryEnabled:true`, `verifiedPublicationEnabled:false`. Discovery covered 9/9 eligible selling showrooms for both pipelines. Fifteen jobs were `observed_partial`, three were `source_blocked`; all 238 normal streams had no verified checkpoint. Existing October stored coverage remained 253 Sales and 240 Kitty branch-days. The other two PM2 applications retained their PIDs and restart counts.

The production evidence shows pilot/startup behavior, not a completed historical backlog drain. Discovery and retries continue in the background. After confirming the loopback server's data directory matched the task-owned cluster, all eleven explicitly owned fixture databases were dropped with zero active sessions; the owned cluster was stopped and port 55439 verified closed. Runtime files and private fixture credentials remain in the operational workspace, not in the repository. No unrelated cluster/database was changed.

## Rollback

Set `DISABLE_OBSERVED_REPORT_RECOVERY=1` in the backend environment and restart only `sunaar-erp-api`. Preserve queue rows and business facts for investigation. Never automatically delete recovered records or roll back the earlier partial-source guard. If code rollback is necessary, restore only files from the verified phase archive after disabling the worker; the additive schema can remain. Do not restart unrelated PM2 applications.

## Remaining requirements for the full solution

This phase cannot retrieve a showroom while its source server is unavailable, certify genuine zero-business days, safely apply source corrections/deletions, or recover full Kitty month/period aggregates. Those require the branch-aware authoritative source interface described in [the DBA handoff](report-sync-dba-handoff-2026-11-01.md) and [source contract](../REPORT_SOURCE_CONTRACT.md). Historical daily observations may also conflict with existing changed aggregates; such jobs stay visible for authoritative reconciliation.

Synthetic 500-showroom worker/queue tests validate sharing and isolation, not actual 500-showroom source latency, data volume or recovery SLA. Real 1/7/30/90-day outage drills, production capacity measurement, verified reconciliation, source retention and operator notification delivery remain acceptance work. No claim of “never any outage again” or full historical completeness is made.

Current scheduling limits are explicit: the single observed batch and ten-minute interval allow at most six pipeline/date batches per hour. Two pipelines across 31 days require 62 batches, about 10 hours 20 minutes of scheduling capacity for one pass before extra delays. Six hours is the earliest retry time, not a promised refresh deadline. Oldest-dispatched monthly streams get fairness; historical backlog can delay newly closed days. Discovery currently rotates ten showrooms per five-minute cycle, so a 500-showroom one-month discovery round takes approximately 4 hours 10 minutes. Freshness lanes, a measured discovery batch/concurrency policy and a scalable source interface are required before promising a 500-showroom freshness SLA.

## Task Completion Report

- [DONE] Audit and authorized scoped implementation — files listed above; source behavior confirmed with read-only paired requests.
- [DONE] Durable, branch-isolated additive recovery and stale-writer protections — worker, queue and domain publisher files above.
- [DONE] Verification and controlled production activation — 174 targeted checks, isolated actual-source compatibility, two production pilots, deployed hash/syntax checks and authenticated health boundaries; evidence linked above.
- [NOT DONE — source dependency] Authoritative correction/deletion, zero-business and month/period reconciliation — DBA/IT source interface required.
- [NOT DONE — acceptance] Real outage and 500-showroom production capacity acceptance and notification delivery.

UI/theme/responsive checks are not applicable; no UI or package changes. The pre-existing `.mcp.json` change remains untouched. Work is uncommitted.

### Runnable checks

From `backend/`, isolated tests (never point a test URL at production):

```powershell
$env:DOTENV_CONFIG_PATH='NUL'
$env:DB_HOST='127.0.0.1'
$env:DB_NAME='sunaar_guard_nonexistent'
Remove-Item Env:DOTENV_CONFIG_OVERRIDE, Env:DOTENV_KEY -ErrorAction SilentlyContinue
node test/run-tests.mjs observedReportRecovery.test.js reportSourceCoverage.test.js reportSyncPlanning.test.js reportSyncCoordinator.test.js reportSyncHealth.test.js salesSourceSafety.test.js salesDayRefresh.test.js kittyDaySync.test.js kittyWindow.test.js cronCacheBust.test.js reportSourceGuard.test.js
```

PostgreSQL suites additionally require their empty, loopback-only disposable fixture databases; see the test headers and [local PostgreSQL verification](LOCAL_POSTGRES_VERIFICATION.md). An operator can deliberately inspect the configured production database with `node scripts/check-report-sync-health.mjs --from 2026-10-01 --to 2026-10-31`, or an authenticated admin can use `/api/sales/sync-health` and `/api/kitty/sync-health`. Pending/observed counts represent verification work, not proven missing transaction counts.

### Completion score: 3 / 5 acceptance items

**Phase status:** automatic observed daily recovery deployed and verified. The full authoritative, production-tested 500-showroom solution remains incomplete for the two explicit source/acceptance items above.
