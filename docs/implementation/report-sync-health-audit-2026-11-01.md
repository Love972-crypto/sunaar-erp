# Sales and Kitty roster-wide sync audit — 1 November 2026

## Scope and evidence

The audit reads the entire active roster from `core.v_active_branches`, retains the warehouse as `not_applicable`, and evaluates selling showrooms only from `active_since`. It runs inside one `REPEATABLE READ READ ONLY` transaction with a 15-second statement timeout and two-second lock timeout. It invokes no source procedure, schema preparation, recovery or queue mutation. Outputs contain branch/window counts and diagnostics, not customer or employee records.

Snapshots at approximately 13:37 IST:

- [October aggregate report](evidence/report-sync-health-october-20261101.json)
- [90-day aggregate report](evidence/report-sync-health-90days-20261101.json)

These reports describe **observed rows**, not verified completeness. `sourceProofAvailable` remains `false`. A date with no rows may be a genuine zero-activity date or an unavailable/incomplete source; this audit cannot distinguish them. A `success` sync log or a fetch after midnight is also not source completeness proof.

## Current coverage

The roster contains ten active branches: nine selling showrooms and one warehouse. October has 279 eligible branch-days. Sales has observations in 253 cells and no observations in 26; Kitty has observations in 240 and no observations in 39. The existing queues contain 21 pending and six stuck Sales cells, and six pending Kitty month cells. Queue counts include eligible backlog outside the selected report range.

| Showroom | October Sales days observed | October Kitty days observed | Additional Kitty observation |
|---|---:|---:|---|
| CHK | 31 | 31 | Month and P1–P3 present |
| DLK | 25 | 30 | Month and P3 absent; 31 October day absent |
| DRG | 31 | 31 | Month and P1–P3 present |
| GBA | 31 | 29 | Month and P1–P3 present after observed-row recovery; 1 and 5 October have no day rows |
| JMI | 31 | 30 | 5 October has no day rows |
| MC3 | 11 | 0 | No month, period or day Kitty rows; zero activity is not established |
| MMK | 31 | 31 | Month and P1–P3 present |
| N18 | 31 | 27 | 1, 6, 7 and 10 October have no day rows |
| PRA | 31 | 31 | Month and P1–P3 present |

Over 3 August–31 October, opening-date eligibility yields 740 branch-days. Sales has 655 observed cells and 85 without rows. Kitty has 286 observed cells and 454 without rows. Of the latter, 398 precede the first stored Kitty day, 24 September: they are pre-capture unknowns, not proven failed ingestions. Complete per-branch dates are in the JSON artifacts.

## Reusable read-only implementation

- `backend/src/services/reportSyncHealth.service.js`: `getReportSyncHealth({from,to})`, strict calendar validation, maximum 90 days, batched aggregate reads, explicit unavailable-storage states, daily gaps, whole Kitty month/period bounds, opening eligibility, queues and seven-day recent run diagnostics. SQL query count does not grow with branch count; fact lookups are indexed in memory by branch/window.
- `backend/scripts/check-report-sync-health.mjs`: requires explicit `--from` and `--to`; JSON on stdout, sanitized failures on stderr.
- `backend/src/utils/kittyPeriods.js`: the existing splitter extracted unchanged so diagnostics and synchronization use the same period bounds without importing the MSSQL service.
- `backend/test/reportSyncHealth.test.js`: calendar validation, complete roster retention, pre-opening exclusion, absence versus proof, unknown storage, rollback/discard behavior and a 500-showroom/90-day fixture with a constant number of SQL reads.

From `backend/`, operator verification is:

```powershell
node scripts/check-report-sync-health.mjs --from 2026-10-01 --to 2026-10-31
node scripts/check-report-sync-health.mjs --from 2026-08-03 --to 2026-10-31
```

The default configured environment is production. These commands are deliberately read-only. Redirect stdout if an audit snapshot is needed.

## Reliability boundary and the durable phase

The incident fix protects full replacement from recognized source failure messages and adds bounded recovery, but it does not provide a durable completeness contract:

1. Existing monthly heal logic still uses positive values and recent fact activity. A positive partial branch can look healed; a branch that has never produced Kitty rows may remain invisible to that heuristic. Roster-derived discovery must not use previous activity as admission criteria.
2. Day recovery discovers recent gaps over 45 days and preserves explicit old failed/partial log entries. Older unobserved dates whose evidence was previously trimmed are not reconstructed automatically. The former 20-entry retention has already destroyed historical failure evidence. Durable discovery needs a roster/opening baseline and persistent planned-versus-verified cursors independent of log retention.
3. The current `_syncing`, `_periodSyncing`, `_daySyncing` and cron busy flags are process-local. They do not coordinate replicas or survive a crash. A durable worker requires leased jobs, atomic claims, attempt records, retry deadlines and fencing against stale publishers. Queue completion must commit atomically with verified publication/checkpoint advancement.
4. Whole-HO report calls are the only currently verified calling interfaces. A normal Kitty tick can request up to eight windows per distinct cutoff, rising to eleven during previous-month grace. If every request traverses all 500 branches, bounded application retries alone cannot establish acceptable capacity. A source-supported branch/window interface or a certified bulk manifest is required; actual source metadata access was denied, so per-branch source support is unverified.
5. Neither row presence, a nonempty recordset, absence of known PRINT warnings, repeated equal observations, nor monthly positive totals proves a whole branch/window was delivered. The source must supply explicit requested coverage, successful and failed branch identities, certified empty windows, source revision/as-of bounds, stable record identity and reconciliation evidence. An application-generated manifest cannot substitute for this.
6. Kitty reports aggregate arbitrary windows and expose no transaction date per row. Monthly/period values cannot reconstruct missing daily figures. Day-to-month equality must not become a universal invariant without the source defining additivity, late corrections and premature/cutoff semantics.
7. Configuration is part of provenance. Period-count/cutoff changes during a fetch can otherwise publish old semantics under new settings. The confirmed lookup-failure bug was fixed in this phase: a failed schema/query or invalid stored K now throws before any period pruning; only a successful absent settings lookup uses legacy K=1. Versioned jobs and atomic publication for K/cutoff changes remain separate durable work.
8. Existing insert-only incident recovery intentionally cannot repair changed existing metrics, deletions, returns or cancellations. It rejects conflicts and logs partial observations. Authoritative replacement requires a valid source completeness envelope for that exact branch/window/revision.

No durable control tables or source-side procedures are created by this audit. Their schema and migration belong to the separately approved control-plane work. A safe rollout first runs durable roster discovery in shadow mode, validates worker restart/lease/fairness behavior, and permits authoritative publication only after a source contract is available.

Failure verification for that phase must include: valid empty versus unverified empty, one failed branch among 500, silent truncation, response for the wrong window/roster revision, duplicate and stale worker leases, crash before/after publication, late source corrections, changed K/cutoffs/opening date, pre-opening exclusion, a never-seen new showroom, backlog older than all retention windows, and bounded fair retry under a long source outage.

## Task completion report

- Read-only all-showroom audit and reusable operator service: complete, with the paths and snapshots above.
- Period configuration failure/pruning protection: complete in `backend/src/services/kitty.service.js`, regression-covered in `backend/test/kittyDaySync.test.js`.
- Source-certified completeness and 500-branch production capacity: not claimed; source capability/proof and the separate durable worker/publication phase are required.
- No UI, controller, route, dependency or business-table schema change in this audit slice.
- Verification: the guarded test runner covers the health service, Kitty day sync, date handling, period geometry and cron completion. The [machine-readable test report](evidence/report-sync-health-verification-20261101.json) records the exact totals, environment isolation and zero blocked network/environment-file attempts.

```powershell
$env:DOTENV_CONFIG_PATH='NUL'
$env:DB_HOST='127.0.0.1'
node backend/test/run-tests.mjs reportSyncHealth kittyDaySync kittyWindow.test kittyHealingDate cronCacheBust
```
