# Sales and Kitty sync reliability — rollout and acceptance plan

Owner request: an automatically recoverable system for every showroom, including prolonged showroom-server outages and growth to 500 showrooms. Table ownership approved in this chat on 1 November 2026: `integrations.sync_jobs`, `integrations.sync_attempts`, `integrations.sync_checkpoints`. Business facts remain in `sales` and `kitty`.

**Historical rollout plan:** current implementation, deployment and remaining DBA gates are in [the completion report](report-sync-completion-2026-11-01.md). The earlier 08:25/09:22 UTC foundation/closed-day releases below are preserved as phase history. Today's recovery, full authenticated ERP-side source path, proof-aware reporting and alerts were implemented afterward; do not use the initial discovery defaults below as the latest worker configuration.

The existing HO source procedures do not expose a verified branch selector/completeness manifest through the available interface. Source metadata access was denied. The authoritative source adapter and replacement publishers must pass the activation gates below. Shadow discovery itself never calls a source procedure or changes business facts; the separate observed worker has the narrower behavior documented in the latest report.

## Audit and affected paths

The earlier GBA repair and narrow production guard are documented in [gba-sales-kitty-sync-repair-2026-11-01.md](gba-sales-kitty-sync-repair-2026-11-01.md). That guard rejects a report containing a source failure warning before replacement; while the monolithic source is incomplete, it necessarily blocks normal all-showroom replacement.

- `backend/src/services/sales.service.js`, `salesStorage.service.js`, `salesHealing.service.js`: date-range HO report, whole-day/month replacement, positive-value heuristic healing, finite retry ladder, recent-activity and first-observation filters.
- `backend/src/services/kitty.service.js`, `kittyStorage.service.js`, `kittyHealing.service.js`: independent month/period/day aggregates, per-month cutoff settings, month-only legacy heal queue. Historical discovery was bounded and could not prove positive-but-partial data.
- `backend/src/cron/*`, `backend/server.js`: mostly process-local busy flags and a startup-only global cron leadership connection. A static API health response does not prove sync progress.
- `backend/src/services/stockSourceCoverage.service.js`, `stockSnapshotProof.service.js`: reusable ideas for explicit source manifests, stored-content fingerprints, empty-versus-unknown, revision fencing. The stock interim row-presence policy is **not** suitable proof for Sales/Kitty.
- `backend/db/00-schemas.sql`, `backend/db/migrate.js`, `backend/src/config/db.js`: `integrations` already exists and is in the search path. No new schema or dependency is needed.

Read-only coverage snapshots: [October](evidence/report-sync-health-october-20261101.json), [90 days](evidence/report-sync-health-90days-20261101.json).

| Stored observations at audit time | October 2026 | 3 August–31 October 2026 |
|---|---:|---:|
| Trading selling showrooms | 9 | 9 |
| Eligible showroom-days after opening | 279 | 740 |
| Sales dates with rows | 253 | 655 |
| Sales dates without rows | 26 | 85 |
| Kitty daily dates with rows | 240 | 286 |
| Kitty daily dates without rows | 39 | 454 |

These are **unverified observations**, not certified missing transactions. In October, DLK Sales has six no-row dates and MC3 has twenty; DLK Kitty month is absent. GBA's recovered October Sales has 31 observed days. Before 24 September the Kitty day capture was not established: 398 of the 90-day Kitty no-row cells precede the first stored daily capture. No source value is inferred as zero. All ten active roster members remain represented; the warehouse is marked not applicable to selling reports.

Production infrastructure audit: one main API PM2 fork on a shared 2-vCPU, approximately 7.75-GiB VPS, with a shared MSSQL pool of 10 and a 600-second request timeout. This is not a capacity certification for 500 showrooms. Increasing the pool or multiplying API replicas is not an outage solution.

## Reliability contract

1. Every active selling showroom comes from `core.v_active_branches`. Only dates on/after `active_since` are expected. A registered showroom with no opening date remains a separate state. Registration requires no code map or deployment.
2. Source availability and completeness are separate. A timeout, an empty report, some returned rows, or an HTTP/SQL success does not certify a showroom. A genuine zero requires a complete, scoped source manifest for zero rows.
3. Every closed window has durable work. Retrying, restarting, crossing a month boundary, and exceeding a retry count cannot erase a gap. Discovery is bounded per cycle but can reach all the way back to opening; it has no permanently disappearing 30/45-day cutoff.
4. Claims are leased and fenced. One branch/pipeline has at most one active lease. Expired workers cannot publish late. Work is retryable after process death; a failed branch must not hold another branch's lease.
5. Source proof binds branch, pipeline, date window, configuration revision, snapshot revision, count, and content digest. Duplicate identities, mixed snapshots, invalid numbers, wrong dates, stale proof and revision regression must fail verification.
6. Publishing facts, saving the receipt, closing the attempt, and advancing the checkpoint is one database transaction. A persistence digest/count mismatch rolls it back. A checkpoint advances through contiguous verified windows, not to the highest successful date across a gap.
7. Corrections, cancellations, transfers and Kitty configuration changes are normal inputs. They require versioned reconciliation. A historical job being verified once is not proof that no later edit occurred.
8. Financial reporting must carry freshness and coverage. Unknown must not become a zero, a green success badge, or a trustworthy denominator.

No system can prevent showroom power loss or reconstruct source records that have been irretrievably deleted without a backup. The enforceable target is no **silent** acceptance of incomplete data, durable tracking of unfinished work, and automatic replay once an authoritative retained source is available.

## Implementation and deployment phases

### A. Contain overwrite and measure every showroom

Keep the deployed source-warning guard and the insert-only GBA recovery. Add the read-only, date-bounded coverage service and authenticated admin routes `/api/sales/sync-health` and `/api/kitty/sync-health`. They expose all-roster observations and control-state counts without customer/employee details. `/api/health` remains process liveness, not a sync-completeness signal.

Fix the Kitty settings-read failure path: a failed settings query cannot imply period reporting was disabled or authorize pruning. This fix is independent of source adapter rollout.

### B. Durable control, initially shadow

Apply only the approved control migration after isolated PostgreSQL tests; do not run the repository's entire production migration suite for this task.

| Table | Responsibility |
|---|---|
| `integrations.sync_jobs` | Unique branch/window/config work, mode, retry time, lease token and generation, last verified receipt |
| `integrations.sync_attempts` | One outcome per lease generation; finalized records cannot be rewritten; fixed error codes, no raw source payload or secrets |
| `integrations.sync_checkpoints` | Monthly configuration stream, planning cursor, contiguous verification cursor, dispatch fairness |

Automatic discovery runs every five minutes and at startup with a separate per-cycle database lock. It plans at most ten showrooms and one missing month per showroom per cycle. Least-recently-scanned showrooms rotate ahead of already scanned ones. Within a showroom the recent month is inventoried before older history. Daily Sales, daily Kitty, closed Kitty months and closed configured Kitty periods are distinct jobs. Configuration changes get a different identity. Opening dates clamp windows; future/open windows never advance closed checkpoints.

Discovery checkpoints carry no planned/verified date; they persist last scan and a fixed issue code. One showroom failure rotates out of the batch and does not prevent its peers from being planned. Configuration reads are batched twice per selected roster batch. Opening-date changes also change stream identity, so earlier newly eligible dates are rediscovered. At the conservative default, a 500-showroom discovery round takes approximately 4h10m; this is initial/control inventory latency, **not** the proposed live freshness target. Increase/tune discovery and separate live scheduling only after measurement; the current defaults are not a 500-showroom SLA.

Shadow mode deliberately has no business publisher and no source reads. It creates durable inventory without escalating 500 replicas of a monolithic HO report. Existing observations are not converted to verified checkpoints. The control service also provides bounded lease recovery, per-branch ownership, capped retry delay without a terminal abandonment count, and atomic proof-gated completion primitives.

### C. Required source-side adapter

The source owner must provide an authenticated, branch-scoped read path, or a branch exporter that pushes to an authenticated receiver. Each request must read one consistent source snapshot and return its own completeness manifest. Branch selection must be an actual source boundary, not filtering the combined report after it timed out.

The current SQL account cannot inspect the stored-procedure interface metadata. Do not bypass that restriction or grant broad administrator access. Arrange a source-owner review and a narrowly scoped execution interface. Source changes are not yet installed by this release.

An exporter needs durable outgoing records and acknowledgement only after central commit. For polling, a monotonically versioned change feed must include updates and deletes. If its retention watermark is older than the showroom's last acknowledged version, trigger a full certified snapshot automatically; do not silently skip expired changes. A source epoch must distinguish database restore/reseed from revision regression. Restore testing and off-host backups belong in the operational acceptance work.

See [the source contract](../REPORT_SOURCE_CONTRACT.md) for the exact payload and conformance cases and [the DBA/IT handoff](report-sync-dba-handoff-2026-11-01.md) for source-owner actions. The owner confirmed that their own DBA/IT team maintains JewelDB/HO. App-generated counts or checksums alone are never a substitute for a source-owned complete-snapshot assertion.

### D. Verified publication and reconciliation

Implement the live Sales and Kitty adapters/publishers using existing normalization and business calculations. Publication is scoped to the proved showroom/window, with the queue transaction owning the write. The adapter must validate the *current* configuration, roster identity/opening date, authenticated source mapping and revision inside the publication boundary. Disable conflicting legacy whole-window writers before live activation for the same dataset; otherwise they can undo the new guarantees.

Preserve the latest verified snapshot while a source is offline and display its as-of time. Schedule recent changes separately from historical backfill so fresh data is not starved. At least one dispatch lane must keep serving the oldest backlog. Reconcile daily→period→month counts and all Kitty NEW/PRE amounts by source RSO/scheme; confirm Sales stable identities and exact financial decimals, not only totals that might cancel each other out. Quarantine disagreements and keep them visible.

The initial queue API does not by itself install a source adapter, live publisher, change-feed cursor, historical re-verification policy, configuration retirement, or alert delivery. Those are explicit activation requirements, not completed capabilities.

### E. 500-showroom acceptance and gradual activation

Start source workers separately from HTTP traffic, with low global concurrency and one in-flight request per showroom/pipeline. Measure source p95/p99 latency, data sizes and throughput before increasing workers. No package or infrastructure purchase is required for this foundation.

For scale reasoning: 500 showrooms × 31 days × two daily pipelines is **31,000 daily jobs** for a month, plus 2,000 month/three-period jobs if every showroom uses three Kitty periods. At 60 seconds per source-window fetch, 31,000 daily fetches alone require about 517 serial worker-hours. Small bounded jobs and branch-independent incremental/bulk source reads are therefore necessary; a larger retry loop is insufficient. This is workload arithmetic, not a measured production recovery SLA.

Proposed targets to validate with the source owner: healthy-source freshness within 15 minutes, central outage recovery starting within five minutes after the worker/database returns, alerting on sustained freshness breach, and backlog drain time derived from measured throughput. These are release acceptance targets, not promises that current production meets them.

Required failure tests before live activation:

| Failure | Required result |
|---|---|
| One branch unavailable for 1, 7, 30 and 90 days | Other branches progress; every affected window remains tracked and later replays |
| All sources unavailable / HO offline | Last verified facts preserved; no success or implicit zero |
| Response has some rows but wrong count/hash | No publication and no checkpoint advance |
| Genuine zero-business window | Source-certified zero accepted and distinguished from missing |
| Worker dies before/after commit or lease expires | Replay is idempotent; old owner cannot commit afterward |
| PG unavailable or process restarts | Durable cursor and unfinished jobs survive; no memory-only success |
| Source revision rolls back / database restore | Hold/quarantine until source epoch/resnapshot is resolved |
| New branch / opening-date change / closure | Roster drives eligibility; no pre-opening work or missing branch |
| Cutoff/K changes during source fetch | Old configuration cannot publish as current |
| Changed/deleted old transactions beyond lookback | Source change feed or full reconciliation schedules repair |
| 500 active showrooms with mixed failures | Bounded resources, fair progress and measured drain time |

Canary one source-capable showroom, then all current showrooms, then progressively larger synthetic/measured loads. Activation requires reconciliation and crash/restart evidence, not only a successful HTTP health check.

## Rollback and operational boundaries

Take a code backup and schema-only dump before the additive migration. Disable only shadow discovery with `DISABLE_REPORT_SYNC_CONTROL=1` if it causes load; preserve its control rows and the prior source-warning guard. Rolling back the GBA safety guard reintroduces destructive partial replacement and is not the rollback for this phase. No business facts are deleted by shadow rollout. No broad `npm install`, schema rebuild, source SQL modification or unrelated PM2 restart is part of this deployment.

Attempt retention must be managed independently of unresolved jobs and their latest proofs. Never prune unfinished windows because they are old. Monitor PostgreSQL storage, queue age, source error codes, expired leases and last verified time. Notification channels require the owner's explicit recipient/channel choice; this implementation does not send email or messages.

## Technical references

The queue uses PostgreSQL row locks with `SKIP LOCKED` for competing consumers; this pattern is intended for queue-like work rather than consistent reporting reads: [PostgreSQL SELECT documentation](https://www.postgresql.org/docs/current/sql-select.html).

If SQL Server Change Tracking is chosen by the source owner, the consumer must compare its saved version to the minimum valid retained version and reinitialize when it falls behind: [Microsoft change-tracking workflow](https://learn.microsoft.com/en-us/sql/relational-databases/track-changes/work-with-change-tracking-sql-server?view=sql-server-ver17). Permissions should be scoped to the required tables/interface: [Microsoft change-tracking administration](https://learn.microsoft.com/en-us/sql/relational-databases/track-changes/manage-change-tracking-sql-server?view=sql-server-ver17). No Change Tracking setting has been enabled by this task.

## Task Completion Report

### Status per checklist item

- [DONE] All-showroom audit and retained unknown/zero distinction — `backend/src/services/reportSyncHealth.service.js`, `backend/scripts/check-report-sync-health.mjs`, October/90-day evidence linked above.
- [DONE] Kitty settings-read protection — `backend/src/services/kitty.service.js`, `backend/test/kittyDaySync.test.js`. Failed or invalid K reads cannot authorize period deletion. The earlier source-warning guard remains deployed.
- [DONE] Approved durable control schema, claims, fencing and proof validation — `backend/db/migrations/2026_11_01_report_sync_control.sql`, `backend/src/services/reportSyncJobs.service.js`, `backend/src/services/reportSourceCoverage.service.js`.
- [DONE] Automatic shadow discovery and admin health routes, deployed — `backend/src/services/reportSyncCoordinator.service.js`, `backend/src/utils/reportSyncPlanning.js`, `backend/src/cron/reportSyncControl.js`, `backend/src/controllers/reportSyncHealth.controller.js`, the two route modules and `backend/server.js`.
- [DONE] Targeted unit/regression, PostgreSQL and synthetic 500-showroom control tests — test files and evidence below. This certifies the tested control behaviors, not source throughput.
- [DONE] Concrete source-team handoff and rollout/rollback plan — this document, `docs/REPORT_SOURCE_CONTRACT.md`, `docs/implementation/report-sync-dba-handoff-2026-11-01.md`.
- [NOT DONE — source dependency] Authenticated branch-isolated JewelDB interface, complete business projection, live transaction publishers, current-config retirement and replacement of conflicting legacy writers. DBA/IT source implementation and adapter integration are required. Ordinary legacy sync is still guarded; absence of a warning is not a new completeness guarantee.
- [NOT DONE — activation acceptance] Ongoing source change/reconciliation scheduling, actual 1/7/30/90-day outage recovery, production 500-showroom capacity/SLA, alert delivery and backup/restore drills. Synthetic queue results must not be represented as these tests.

### Changed files for this phase

Production rollout (16 files): `backend/server.js`; `backend/db/00-schemas.sql`; `backend/db/migrate.js`; `backend/db/migrations/2026_11_01_report_sync_control.sql`; `backend/src/routes/sales.routes.js`; `backend/src/routes/kitty.routes.js`; `backend/src/controllers/reportSyncHealth.controller.js`; `backend/src/services/reportSyncCoordinator.service.js`; `backend/src/services/reportSyncJobs.service.js`; `backend/src/services/reportSourceCoverage.service.js`; `backend/src/services/reportSyncHealth.service.js`; `backend/src/services/kitty.service.js`; `backend/src/utils/reportSyncPlanning.js`; `backend/src/utils/kittyPeriods.js`; `backend/src/cron/reportSyncControl.js`; `backend/scripts/check-report-sync-health.mjs`.

Verification: `backend/test/reportSourceCoverage.test.js`; `backend/test/reportSyncPlanning.test.js`; `backend/test/reportSyncCoordinator.test.js`; `backend/test/reportSyncHealth.test.js`; `backend/test/reportSyncJobs.postgres.test.js`; `backend/test/kittyDaySync.test.js`. Supporting source/audit/handoff documents and aggregate evidence are in this directory and `docs/REPORT_SOURCE_CONTRACT.md`.

No UI or dependency changes; responsive/theme checks are not applicable. No package installation or source database change. The unrelated `.mcp.json` modification remains untouched. Work remains uncommitted; production was a narrow file deployment, not a main-branch pull.

### Verification results

**107 distinct targeted tests passed:** [91 unit/regression tests](evidence/report-sync-foundation-unit-20261101.json), plus **16 real PostgreSQL tests** in `reportSyncJobs.postgres.test.js` ([combined PostgreSQL run](evidence/report-sync-foundation-postgres-20261101.json); its other 31 tests overlap the unit selection and are not double-counted). No skips, blocked external-network attempts or production `.env` reads occurred in these runs.

[Local control benchmark](evidence/report-sync-500-control-benchmark-20261101.json): 500 synthetic showrooms, four consumers, 50 source-blocked jobs and 450 source-proven synthetic empty successes; 500 job/attempt identities retained. Planning 956ms, total 9,966ms, claim p95 58ms on the local test runtime. This is a single-window synthetic control workload, not real source extraction or millions-of-jobs capacity. Local tests used PostgreSQL 18; production is PostgreSQL 17.9, where the migration and shadow queries also executed successfully.

[Production evidence](evidence/report-sync-control-production-20261101.json): all 16 deployed file hashes verified; 14 JS/MJS files passed the production Node 20 syntax check. Three tables created only in `integrations`. Main API restarted and healthy; both new endpoints reject unauthenticated reads with 401. At 08:25 UTC, both pipelines had discovered 9/9 eligible selling showrooms with zero discovery issues. Automatic startup and scheduled discovery had recorded 549 Sales and 621 Kitty shadow jobs across October and September, with 72 normal streams, zero verified checkpoints and zero live jobs. Existing October observed coverage remained 253 Sales and 240 Kitty branch-days.

Backups: `/opt/sunaar-sync-control-20261101/backup/original-files-verified.tar` (six pre-existing code files) and `/opt/sunaar-sync-control-20261101/backup/integrations-before.sql` (17,482-byte schema-only backup). The host's PostgreSQL 16 dump client could not back up the PostgreSQL 17 server; an already available PostgreSQL 18 client produced the schema backup before migration. The earlier empty code-backup archive from a manifest line-ending check is not the rollback archive; use the explicitly **verified** filename above. The source-warning guard and earlier GBA backup were preserved.

Five task-owned local test databases were dropped after checking the actual loopback server data directory; the task-owned cluster was stopped and port 55439 verified closed. Test runtime and evidence remain available. No unrelated database or cluster was modified.

### Runnable verification

From `backend/`, read-only production/configured-database audit (operator command; no source SP or writes):

```powershell
node scripts/check-report-sync-health.mjs --from 2026-10-01 --to 2026-10-31
```

Isolated tests, from `backend/` (never point these at production):

```powershell
$env:DOTENV_CONFIG_PATH='NUL'
$env:DB_HOST='127.0.0.1'
$env:DB_NAME='sunaar_guard_nonexistent'
Remove-Item Env:DOTENV_CONFIG_OVERRIDE -ErrorAction SilentlyContinue
Remove-Item Env:DOTENV_KEY -ErrorAction SilentlyContinue
node test/run-tests.mjs reportSyncPlanning.test.js reportSyncCoordinator.test.js reportSourceCoverage.test.js reportSyncHealth.test.js kittyDaySync.test.js kittyWindow.test.js cronCacheBust.test.js reportSourceGuard.test.js salesSourceSafety.test.js salesDayRefresh.test.js
```

The PostgreSQL suite additionally requires an empty, loopback-only `sunaar_report_sync_jobs_test_*` database through `REPORT_SYNC_JOBS_TEST_URL`; its fixture checks ownership and removes only its test schemas. Run `node test/run-tests.mjs reportSyncJobs.postgres.test.js` after providing that isolated fixture. The cleanup above means no test database is left running automatically.

An authenticated admin can inspect `GET /api/sales/sync-health?from=2026-10-01&to=2026-10-31` or the matching Kitty path. Expect observation-only coverage, `livePublicationEnabled:false`, shadow job counts and discovery diagnostics. Seeing pending inventory must not be mistaken for successful source recovery.

### Completion score: 6 / 8 acceptance items

**Phase status:** safety/control foundation deployed and verified. Overall 500-showroom ingestion solution remains incomplete; source-dependent live activation and production acceptance are pending the DBA/IT interface and subsequent integration. No claim of permanent source uptime or complete historical recovery is made.
