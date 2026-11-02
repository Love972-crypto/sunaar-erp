# Sales and Kitty: recent-gap recovery and showroom isolation

## Incident and scope

The owner reported DLK missing for 1–2 November and asked why a recurring sync could still leave gaps, including when any showroom server goes offline. The change applies to the canonical active showroom roster; DLK and CHK are not embedded in the scheduler or its branch selection.

Production was on `17c3f23`. Read-only checks found DLK correctly registered as branch 27, trading since 6 September 2025, with 12,128 stored Sales lines through 29 October and no November lines. Recent DLK attempts were persisted as `OBSERVATION_BRANCH_UNAVAILABLE`; this absence predates the staff-incentive/RSO deployment.

A fresh source read on 2 November at 12:39 IST returned 79 DLK Sales lines for 1–2 November, while CHK was absent. The same report still emitted fixed login/network/execution warnings. Thus the report's availability varies by showroom and time; a successful HTTP health check or SQL result set cannot establish showroom completeness. The current SQL account can see the Sales procedure object but cannot read its definition.

## Production data repair already performed

An owner-authorized, bounded operator used the existing `persistObservedSalesDayTx` publisher. Each date was read independently twice, DLK rows were matched by exact canonical content hash, and publication retained the existing roster, configuration/authority, staleness and existing-value guards. Each day committed separately with a durable partial receipt. No existing transaction was deleted or changed.

| Business date | Matching source lines | Newly inserted | Deleted |
|---|---:|---:|---:|
| 30 October | 18 | 18 | 0 |
| 31 October | 66 | 66 | 0 |
| 1 November | 79 | 79 | 0 |

Total inserted: **163**. At the operator's first 2 November read, both responses contained no DLK lines; it recorded a blocked observation and did not manufacture a zero. A subsequent read of the actual dashboard service at 13:05 IST showed DLK `coverage: true`, 81 source lines, 54 bills and INR 6,681,478 for 1–2 November. The extra current-day lines arrived through the running system after the repair. These remain observed, unverified source values.

Private, aggregate-only operator evidence is under `C:/Users/samir/.codex/tmp/sunaar-dlk-recovery-20261102/`. No customer/employee source payload, credential or server connection string is committed here.

## Root causes addressed

1. **Recent closed days lost priority.** The previous worker retried today after five minutes but every closed date after six hours. Yesterday shared a monthly dispatch timestamp with today and could wait behind much older months.
2. **A running timer was not a freshness check.** The previous two-minute timer selected one pipeline/date batch. It did not mean every recent showroom/date had been attempted within ten minutes. Timer jitter could also miss the equal-length persisted cooldown.
3. **Obsolete Kitty configurations kept retrying.** Previously queued configurations remained active after configuration changes, consuming source scheduler turns. Reverting to a previous configuration cannot be handled by choosing the newest creation timestamp.
4. **Kitty midnight catch-up could conflict.** A daily aggregate saved while the day was open could legitimately grow before close, yet the next day's recovery treated any growth as a closed-day correction. Unchanged successful rechecks also left the old pre-close timestamp in place.
5. **One stale Kitty branch affected ready peers.** Closed-day selection used a cross-branch minimum timestamp. The read now checks readiness per selected branch and excludes stale peer groups.
6. **Kitty settings could prevent Sales reads.** The worker loaded Kitty settings even for Sales. Sales now loads only its roster and uses its independent plan revision.

## Implemented behavior

- The scheduler discovers today and the previous two India business dates, including the previous month/year and its own Kitty configuration. Opening dates and registered/non-selling branches remain respected.
- Recent attempts use date-specific fairness: six recent pipeline/date turns followed by a reserved historical turn, with one source batch serving up to 500 showrooms. History is retained; it is not discarded at a lookback boundary.
- The timer runs once per minute with a persisted 55-second gate. Recent retries become eligible after five minutes. Existing six-hour recent delays are shortened from their immutable completion times, not repeatedly reset from the current time.
- Discovery rechecks roster/configuration every pass. Already-current complete plans take a bulk-read fast path; changed or incomplete plans use the locked enqueue/reconciliation path. Heartbeats are written as a bounded batch.
- Obsolete observation revisions are retired only after replacement jobs exist. Active stale leases are fenced, attempts remain recorded, and an A→B→A configuration change safely reactivates its original jobs. Authoritative ownership is preserved.
- A previously open Kitty snapshot may finish monotonic catch-up after midnight. Missing existing identities, scheme changes, decreasing gross metrics and changes to an already-post-close snapshot still block publication. Matching post-close reads refresh observation timestamps; this is not a completeness certificate.
- Recent attempt monitoring uses expected cells from the roster/current configuration, including never-queued cells. Pre-source configuration failures cannot count as a fresh source read. Ten-minute misses are available in Admin Health and the persistent webhook outbox.
- The Admin Health warning and per-pipeline attempt dates are distinct from rejected-job counts and financial completeness. Unavailable monitoring does not show as healthy.

## Kitty monthly/period findings — still an external completion gate

The production audit found November daily rows for seven showrooms, but the stored monthly snapshot had rows for only three. At 12:58 IST the direct monthly Kitty report returned stable observations for seven showrooms, including DLK, while CHK and MC3 were absent and failure warnings remained. This is evidence of available observations, not a complete monthly report.

Daily recovery does **not** update `kitty.monthly_performance` or configured incentive-period aggregates. This release does not sum daily rows into monthly figures, run destructive replacement from a partial response, or claim full Kitty/payout reconciliation. Monthly/period coverage remains visible separately in Report Sync Health.

The DBA/IT team must complete the independent branch source interface in [the existing handoff](report-sync-dba-handoff-2026-11-01.md) and [source contract](../REPORT_SOURCE_CONTRACT.md). For this incident:

1. Run `SP_GetTagWiseSaleDetailsHo` and `SP_RSO-Wise-New-AND-PreMatured-Reports_HO` under the authorized DBA account for the affected daily/monthly/period ranges and actual cutoff configuration. Inspect PRINT/info failures as well as returned rows.
2. Trace the canonical showroom code to its maintained source route. Repair the failing branch's login/network/report dependency; do not assume every global warning belongs to the same showroom.
3. Make each showroom's report independent of offline peers and return explicit complete/error/true-empty outcomes, independent count/hash and a consistent snapshot. Kitty cutoff variants and monthly/period metrics need that same consistency.
4. Reconcile source totals independently, then run the documented conformance and offline/restart/restore drills before enabling authoritative publication. Do not grant the ERP account sysadmin or send credentials in chat.

## Capacity and operational limits

Ten minutes is a **monitored recent source-attempt target**, not a guarantee that an offline source will supply data. Slow source calls, source warnings and unavailable rows remain visible. The single source batch retains its lease exclusion and bounded request behavior.

Synthetic 500-showroom tests measure queue/planning/monitoring behavior, not real source capacity. Real 500-showroom rows/bytes/latency and long-outage replay still need acceptance with DBA/IT. The alert scanner visits up to 100 branch/pipeline outboxes per minute; the existing sender delivers up to ten individual events per minute. A fleetwide incident can therefore take longer to deliver every individual webhook, even though the Admin Health read covers the roster. No ten-minute notification SLA is claimed.

The measured full 500-showroom discovery pass took 14,264 ms initially and 1,470 ms on an unchanged repeat, with no repeated enqueue/reconciliation calls and no source calls. This is a local synthetic database benchmark. Production configuration was checked at 13:24 IST: the existing webhook was configured and enabled, and observed recovery was enabled. No endpoint, credential or alert destination was changed in this release; that configuration check is not a webhook delivery test.

## Task Completion Report

### Status per checklist item

- [DONE] Production DLK diagnosis and bounded Sales repair — existing `backend/src/services/salesStorage.service.js`; partial receipts verified in `sales.sync_log`.
- [DONE] Generic recent scheduling, persisted retries and revision reconciliation — `backend/src/services/reportSyncJobs.service.js`, `reportSyncCoordinator.service.js`, `observedReportRecovery.service.js`, `observedReportReconciliation.service.js`, `backend/src/utils/reportSyncFreshness.js`, `backend/src/cron/observedReportRecovery.js`.
- [DONE] Kitty rollover and per-showroom daily reads — `backend/src/services/kittyStorage.service.js`, `kittyWindow.service.js`.
- [DONE] Ten-minute monitoring and Admin Health display — `backend/src/services/reportSyncHealth.service.js`, `reportSyncAlerts.service.js`, `web/src/pages/sales/ReportSyncHealth.jsx`, `reportSyncHealthModel.js`.
- [DONE] Guarded PostgreSQL, worker/model/browser tests and production build — evidence below.
- [DONE] Commit/push/merge and owner-operated deployment of `0868d6f`, with live frontend/API checks and repeated roster-wide cadence samples. See the [production deployment report](report-sync-deployment-2026-11-02.md), including the separately corrected webhook receiver contract.
- [BLOCKED — SOURCE TEAM] Authoritative monthly/period correction/zero completeness and production source acceptance — DBA/IT interface and independent reconciliation remain required.

### Verification

Sanitized machine-readable results: [verification evidence](evidence/report-sync-recent-recovery-20261102.json). The test runner blocked production environment reads and non-loopback networking. Every database suite used a fresh disposable local database and dropped it afterwards; the owned test cluster was stopped. No production database was used by tests.

| Check | Passed | Limit |
|---|---:|---|
| Worker, coordinator, Kitty day sync, source guard, health/controller and planning units | 64 | Seven focused files |
| Queue PostgreSQL | 36 | Includes lease fencing and publication receipts |
| Recent retry freshness PostgreSQL | 6 | Includes persisted retry deadlines |
| Revision reconciliation PostgreSQL | 12 | Includes configuration reversion and authority fences |
| Recent discovery PostgreSQL | 16 | Includes month/year boundary and 500-showroom fast path |
| Kitty observed publisher PostgreSQL | 19 | One separate optional private-source fixture skipped |
| Kitty range/window PostgreSQL and units | 20 | Seven database plus thirteen pure checks |
| Alert PostgreSQL and units | 20 | Thirteen database plus seven pure checks |
| Admin Health model | 8 | Pure frontend checks |
| Admin Health browser | 27 layouts, 9 state combinations | Fixture-only, 500-roster pagination, focus/accessibility/role checks |
| Production frontend build | Passed | QA fixture disabled; `index-Cd9fQoH2.js`; 10.61 seconds |

Total focused backend result: **193 passed, 0 failed, 1 optional fixture skipped**, with zero blocked network attempts or `.env` reads. Browser checks covered 360 → 905 → 1240 first and light/dark/AI, followed by six additional widths. No new dependencies, tables, schema migrations, CSS or fonts were introduced. Financial publication rules were intentionally adjusted only for the described observed daily catch-up; no payout formula or monthly aggregation was changed. Independent scheduler/concurrency and UI reviews found no unresolved code issue.

Changed code/tests are listed in the evidence file and release diff. Production-safe read-only operator check, from `backend/`:

```bash
node scripts/check-report-sync-health.mjs --from 2026-10-30 --to 2026-11-02
```

Then open `/sales/sync-health` as an authorized admin. Verify recent attempt status separately from Sales/Kitty daily, monthly and configured-period coverage. An offline showroom must remain listed with its unresolved status; its peers must remain visible. Do not disconnect a real showroom solely to test this release.

### Deployment and rollback

The owner requested Hostinger commands one at a time. Fetch and review status first, preserve untracked backups, then make a private release backup before fast-forwarding to the reviewed merge commit. There are no database migrations or dependency changes in this release. Restart only `sunaar-erp-api`, check `/api/health`, build the frontend in a separate release directory, copy its hashed assets, and atomically replace `web/dist/index.html`. Use `command cp` and `command mv` because the server's interactive aliases otherwise prompt for each asset. Check the live HTML asset reference, asset HTTP response and API response afterwards. Never run a whole-repository reset or clean.

After deployment, check at least two recent-attempt cycles and the health page. A source failure must remain unresolved even when the timer and API are healthy. Keep the previous frontend index/assets and backend release for rollback. Rolling back the application may restore the previous slow retry behavior; it must not delete durable queue rows, audit attempts, historical facts or the repaired Sales transactions. A DBA must handle any data correction from independent source evidence.

### Phase status

**6 / 7 checklist items complete:** application changes, verification and production deployment are complete. Authoritative source/capacity acceptance remains open. This is not a declaration that every showroom's Sales/Kitty history is complete or that source downtime cannot recur.
