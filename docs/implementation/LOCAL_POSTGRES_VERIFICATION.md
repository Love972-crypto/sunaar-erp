# Disposable PostgreSQL verification

The initial missing-runtime blocker was resolved on 13 September 2026. PostgreSQL18.6 runs from the official portable Windows archive in a dedicated user cache. It listens only on `127.0.0.1:55432`. No Windows service, existing cluster, project environment, external data source or production database was used.

Runtime source: [EDB PostgreSQL binary downloads](https://www.enterprisedb.com/download-postgresql-binaries), with the official redirect resolving to `postgresql-18.6-3-windows-x64-binaries.zip`. Only `bin`, `lib`, `share` and applicable licenses were extracted; archive paths were checked against the dedicated runtime directory. Both `postgres --version` and `initdb --version` reported18.6.

The cluster was initialized with UTF-8, SCRAM authentication and India timezone under `C:\Users\samir\.cache\sunaar-erp-test-postgres\cluster-20260913`. Its generated credential is held only in that task cache; it is not included in repository files or evidence. Tests explicitly set all application `DB_*` variables to the owned loopback database and set `DOTENV_CONFIG_PATH=NUL`.

## Verified results

- CRM checkpoint:33 passed,0 failed,0 skipped. Real workflow migration replay, idempotent concurrent create, conflicting versions, scoped history, append-only protection and customer MIS SQL reconciliation. See `evidence/crm-postgres-verification.json`.
- Stock/vendor checkpoint:32 passed,0 failed,0 skipped. Real concurrent capacity, source-writer coordination, receipt reconciliation/reversal, request replay, vendor import savepoints/rollback and partition-backed replacement eligibility. See `evidence/stock-order-postgres.json`.
- Actual PostgreSQL testing found a capacity DATE conversion defect: local calendar dates were shifted through UTC. The service now preserves the database calendar date, with a regression test.
- Backend runner, 14 September 2026 (W0-01). `npm test` under the loopback contract ran all 89 files: 508 tests, 407 passed, 0 failed, 101 skipped, 0 blocked network or `.env` attempts. The skips are PostgreSQL suites without a database. authRateLimit passed 3/3 and normValidation 9/9. reportSource passed 2/2 and reportsConsole 7/7, both with the module-mocks flag. `whatIsSold.postgres` also passed through the runner on a fresh database, which was dropped afterwards.
- Training Library checkpoint:3/3 actual PostgreSQL checks, no skips, in the training database this task then owned on 13 September. That database is one of the 18 pre-existing `sunaar_*_test_2026091*` databases, which must not be reused or dropped; a re-run needs its own fresh `sunaar_training_test_*` database. Published-only/internal-role access, exact topic/search and fixed15 stable ordering pass. An independent writer publishing between count and rows confirms both reads use one repeatable-read snapshot. No Drive source, media or engagement call was made. Existing training service/pagination compatibility suites also passed39 tests.

- Cleanup CLEANUP-SWEEP, 20 September 2026, each on its own freshly created empty loopback database whose name carries `cleanup_sweep`, dropped afterwards: `targetsInputRules.postgres` 6/6 on `sunaar_targets_input_rules_test_cleanup_sweep_2` (`TARGETS_INPUT_RULES_TEST_URL`, `appPool`), and `crmCustomer.postgres` 31/31 on `sunaar_c360_test_cleanup_sweep_1` (`CUSTOMER_360_TEST_URL`) once its stub answered the `shared_mobile_records` read and its three `profile.sections` comparisons carried `shared_mobile: 'ok'`. Without a database: the new `disposableDatabase.test.js` 8/8 (the guard's own failure paths, no socket opened), `specialTagsRoundTrip.test.js` 3/3, `runTestsRunner` 8/8, `authRateLimit` 8/8 (its `stubResetFlow` now answers the controller's attempt reservation), `vendorOrderExport` 17/17 and `orderCapacity` 66/66. Every run used the loopback contract with 0 blocked network or `.env` attempts. The 18 pre-existing `sunaar_*_test_2026091*` databases were not touched.
- Cleanup CLEANUP-SWEEP session 2, 20 September 2026: the FULL backend suite, `node test/run-tests.mjs` over all 135 files — 1193 pass, 0 fail, 211 skip (every skip a suite whose `*_TEST_URL` was not supplied), 0 blocked network attempts and 0 blocked `.env` reads. One disposable database, created empty and dropped: `stockReceipt` 41/41 on `sunaar_receipt_test_cleanup_sweep_s2` (`STOCK_RECEIPT_TEST_URL`), which is where the guarded re-add of `inventory.stock_receipts_state_check` is proved — with a row already holding `represented_in_stock`, re-running `2026_09_13_stock_receipts.sql` no longer aborts (CLEANUP-R2-G1-FU2). A second database, `sunaar_receipt_test_cleanup_sweep_s2neg`, was created and dropped for one negative run against the pre-fix migration, which failed 2 tests as it should. The 18 pre-existing `sunaar_*_test_2026091*` databases were not touched.

- Gap fixes, 20-Sep-2026, recorded by the GAPG2-stock phase (its own figures, not re-verified in the 21-Sep leftovers pass): `stockImportReceiptReflection` 5/5, `categoryHistoryGuard` 6/6, `orderCapacity.postgres` 3/3, `stockReceipt` 41/41, `stockStorageSource` 28/28, `stockImportReflectionIsolation` 7/7 and `migrationCoverage` 4/4, each PostgreSQL suite on its own freshly created empty database, every database dropped, 0 blocked network or `.env` attempts. `stockImportReflectionIsolation.test.js` and `migrationCoverage.test.js` need no table entry: neither opens a connection.
- Leftovers pass, 21-Sep-2026 (GAP-01 part 2 and GAP-06 parts 2-3), observed in that session. `orderExceptions` 25/25 and `orderExceptionsTabsLines` 5 pass + 1 skip with no database. The new `stockUnclassifiedMapping.postgres` 4/4 twice, on `sunaar_stock_unclassified_test_leftovers_1` and `_2`, and `stockReporting.postgres` 1/1 on `sunaar_stock_reporting_test_9021` to prove the corrected `unclassified_pieces` FILTER changed no existing figure. A deliberate NEGATIVE run on `sunaar_stock_unclassified_test_leftovers_neg`, with the pre-fix FILTER restored, failed exactly where it should ("the banner fires": expected 2, actual 0). All four databases were created empty and dropped; 0 blocked network or `.env` attempts; the 18 pre-existing `sunaar_*_test_2026091*` databases were not touched.

- Owner round OBG4-sales-mis, 21-Sep-2026, each on its own freshly created EMPTY loopback database, every one dropped afterwards and the 18 pre-existing `sunaar_*_test_2026091*` databases untouched: the new `showroomBills.postgres` 8/8 on `sunaar_showroom_bills_test_obg4_s2` (`SHOWROOM_BILLS_TEST_URL`, OB-15's bills section - one row per real sale bill, blank invoice excluded, fixed 15 rows, server-side filters and sort, unknown amounts never zero, scope refusals); the new `newVsExisting.postgres` 7/7 on `sunaar_new_vs_existing_test_obg4_c` (`NEW_VS_EXISTING_TEST_URL`, OB-22 - the three buckets, the basis toggle across OB-23's linked customer IDs, the Kitty rule, showroom and RSO reconciliation, the active-only roster and the C360 scope refusals); `dashboardDefinitions.postgres` 6/6 on `sunaar_dashboard_definitions_test_obg4_b` after OB-21 moved the founder flows onto their own read; and `exportPolicy` 29/29 on `sunaar_exportpolicy_test_obg4_a` to prove the two new sales routes are not export routes and the policy is unchanged. The full backend runner then ran all 152 files: 1235 pass, 0 fail, 242 skip (every skip a suite whose `*_TEST_URL` was not supplied), 0 blocked network attempts and 0 blocked `.env` reads. Without a database: the new `newVsExistingRules.test.js` 7/7 (it opens no connection).

- Owner round OBG4-sales-mis, review repair, 21-Sep-2026. Every database was created EMPTY on the loopback cluster and dropped afterwards; the 18 pre-existing `sunaar_*_test_2026091*` databases were verified untouched before and after (18 of theirs remain, 0 of mine). `newVsExisting.postgres` 8/8 on `sunaar_new_vs_existing_test_obg4fix_a` and again on `_b` - the eighth test is new and proves the roster split: a customer whose earlier purchase was at a CLOSED showroom is EXISTING, not new. A deliberate NEGATIVE run on `sunaar_new_vs_existing_test_obg4fix_neg`, with the single `is_active = TRUE` roster restored in `crmCustomerMis.service.js`, failed exactly where it should (`existing.bills` expected 1, actual 0) and passed the other seven; that database was dropped and the service restored. `crmCustomerMis.postgres` 10/10 on `sunaar_mis_test_obg4fix_a`, `crmCustomerMisExport.postgres` 1/1 on `sunaar_gapg3_crm_mis_export_obg4fix_a`, `showroomBills.postgres` 8/8 on `sunaar_showroom_bills_test_obg4fix_a` and `dashboardDefinitions.postgres` 6/6 on `sunaar_dashboard_definitions_test_obg4fix_a`. Without a database: `newVsExistingRules` 7/7 and `crmCustomerMis.test` 10/10. The full backend runner then ran all 152 files: 1235 pass, 0 fail, 243 skip (every skip a suite whose `*_TEST_URL` was not supplied), 0 blocked network attempts and 0 blocked `.env` reads.

Each suite checks a localhost URL with a designated `sunaar_*_test_*` database name and an empty business-table inventory before creating its synthetic fixtures. Cleanup removes only the schemas owned by that test or rolls back its entire fixture transaction. New suites may use separate empty owned databases on the same cluster.

- Cleanup CLEANUP-R1-G6, 19 September 2026, each on its own fresh loopback database named `*_cleanup_r1_g6_*`, dropped afterwards: `crmCustomer.postgres` 31/31 (`CUSTOMER_360_TEST_URL`, including the payment-only bill, link-override timeline, override-aware `bill_linked` and Kitty/Bills count cases), `crmCustomer.test` 39/39 with `CUSTOMER_ACCESS_TEST_URL`, `crmLinkOverrides.postgres` 23/23 and `normGrid.postgres` 11/11 (with the above-norm subtest moved from normVariance). `normVariance.service.test.js` 5/5 with no skip under `DB_NAME=sunaar_guard_nonexistent`. The loopback cluster had stopped with the 19 September machine restart and was started again with its own `pg_ctl` on 127.0.0.1:55432.
- `stockBranchCoverage.postgres` (N18 coverage gap, W3-08). Contract: set `BRANCH_COVERAGE_TEST_URL` to a freshly created, empty loopback database named `sunaar_branch_coverage_test_<suffix>` (suffix `[a-z0-9_]`), with `DB_NAME` equal to that same database. The suite passes `appPool`, so `DB_NAME` must match; under `npm test` the runner now derives it from the URL. Run it as `npm test -- stockBranchCoverage` and drop the database afterwards. W3-08 result, 14-15 September 2026: 6 tests, 6 passed, 0 skipped, 0 guard hits, database dropped. That figure predates the subtest "an interim proof is dated when the source call began, not when its rows reached storage" (test file line 375). Re-run by CLEANUP-R2-G4 on 19 September 2026 under the runner, on the fresh database `sunaar_branch_coverage_test_cleanup_r2_g4_0919174240` with `DB_NAME` left at `sunaar_guard_nonexistent`: 7 tests (2 top-level, 5 subtests), 7 passed, 0 skipped, 0 blocked network or `.env` attempts, database dropped.
- Per-file `DB_NAME` (CLEANUP-R2-G4, 19 September 2026). A single `npm test -- paymentsInsights reportDate targetsIntegrity` run had `PAYMENTS_TEST_URL` and `TARGETS_TEST_URL` set to two fresh databases, `sunaar_payments_test_cleanup_r2_g4_0919174240` and `sunaar_targets_test_cleanup_r2_g4_0919174240`, with `DB_NAME=sunaar_guard_nonexistent`. `paymentsInsights` passed 8/8 and `reportDate` 1/1, both on the payments database. `targetsIntegrity` passed 9/9 on the targets database. There were 0 skips and 0 guard hits, and the report file held no URL or password. Both databases were dropped. Before this change, the helper's `DB_NAME` check failed every app-pool suite whose database differed from the one process-wide `DB_NAME`. So a run could use only one such database.
- UDP/DNS guard and `--jobs` (CLEANUP-R2-G4, 19 September 2026). Guard check, with no external call: `node --import=<run-tests.mjs file URL>` with `DOTENV_CONFIG_PATH=NUL` and a scratch `SUNAAR_TEST_GUARD_LOG`, then a `dgram` send to `192.0.2.1:9` and `dns.lookup('example.invalid')`. Both failed with `ERR_SUNAAR_TEST_NETWORK_BLOCKED` and were recorded as `udp` and `dns`. The socket was never bound, so the original send never ran. `runTestsRunner.test.js` passes 7/7 and repeats this in a child process for every guarded DNS entry point.
  - A first full `npm test` with every `resolve*` blocked found 7 files whose mailer sent a DNS query for `localhost` (see the guard above).
  - With `localhost` answered locally, two full runs back to back on the same tree gave identical per-file results. Default: 127 files, 1347 tests, 1145 passed, 3 failed, 198 skipped, 0 blocked network or `.env` attempts, 220 s. `--jobs 2`: the same counts, 245 s. The machine was loaded by other agents; an earlier `--jobs 2` run took 181 s against 349 s for the default.
  - The 3 failures were not caused by the runner. `authRateLimit` tests 6-7 get HTTP 429 on the first `/verify-otp` because the test stub does not answer the controller's new attempt-reservation `UPDATE`. They fail the same way with the guard's `localhost` handling stubbed out. `fulfilmentReceive` test 5 has no guard hit. It fails an assertion on the fulfilment service's tag-arrival UPDATE count ("five pending tags refresh in one statement", 0 !== 1), while other engineers are changing `fulfilment.service.js`.
  - One earlier `--jobs 2` run saw `requestLogging.test.js` exit with a native crash, 0xC0000409, while about 1.7 GB was free. It passed alone three times, in a `--jobs 2` batch of 58 files, and in the back-to-back pair. Keep `--jobs 1` when memory is tight.

## Backend test runner (`npm test`)

Run backend tests with `npm test` from `backend/`. It runs `node test/run-tests.mjs`. `backend/.env` points at the remote production database, so the runner checks the environment before any test starts.

Web unit tests: `npm test` from `web/` runs `node --test test/*.test.mjs test/*.test.js` (Node 24 expands the globs itself, so it also works under the Windows npm shell). It covers only the pure Node test files, such as metric-dictionary, target-reporting and rso-incentive-model, and never starts Vite, a browser fixture or a database. On 19 September 2026 (CLEANUP-R3-G2) it ran 48 files and 280 tests: 280 passed, 0 failed. Each file also passed when run on its own. Metric-dictionary strict mode stays opt-in through `METRIC_DICTIONARY_STRICT_LINES=1`. Browser fixtures are a separate command, `npm run test:browser` (see "Browser fixtures" below).

### Environment contract

| Variable | Value |
|---|---|
| `DOTENV_CONFIG_PATH` | `NUL`. Required. dotenv then never reads `backend/.env`. |
| `DB_HOST` | `127.0.0.1`, `localhost` or `::1`. Required. |
| `DB_PORT` | `55432` |
| `DB_USER` | `sunaar_test` |
| `DB_PASSWORD` | Read from `%USERPROFILE%\.cache\sunaar-erp-test-postgres\local-test-password.txt`. Never print it. |
| `DB_NAME` | `sunaar_guard_nonexistent`. This is only the default: the runner derives `DB_NAME` (and `DB_PORT`) for each file from that file's own `*_TEST_URL` when it is set (see "What the runner does"). Only under plain `node --test` do you set `DB_NAME` to the suite's own fresh database yourself, when its guard requires it. |
| `DB_SSL` | `false` |
| `DOTENV_CONFIG_OVERRIDE`, `DOTENV_KEY` | Must be unset. |
| `JWT_SECRET` | Optional. `authRateLimit.test.js` sets a throwaway secret when it is missing. |
| `*_TEST_URL`, `DATABASE_URL`, `PGHOST` | Optional. If set, they must point at a loopback host. |

The runner prints every broken rule and exits with code 2 before any test starts when:

- `DOTENV_CONFIG_PATH` is not `NUL`
- `DB_HOST` is missing or not loopback
- `DOTENV_CONFIG_OVERRIDE` or `DOTENV_KEY` is set
- a test URL, `DATABASE_URL` or `PGHOST` is not loopback
- `NODE_OPTIONS` or a node flag loads an env file

PowerShell, from `backend/`:

```powershell
$env:DOTENV_CONFIG_PATH = 'NUL'
$env:DB_HOST = '127.0.0.1'; $env:DB_PORT = '55432'; $env:DB_USER = 'sunaar_test'
$env:DB_PASSWORD = (Get-Content -LiteralPath "$env:USERPROFILE\.cache\sunaar-erp-test-postgres\local-test-password.txt" -Raw).Trim()
$env:DB_NAME = 'sunaar_guard_nonexistent'; $env:DB_SSL = 'false'
Remove-Item Env:DOTENV_CONFIG_OVERRIDE, Env:DOTENV_KEY -ErrorAction SilentlyContinue
npm test
```

### What the runner does

- **One process per file.** Every `test/*.test.js` file runs in its own `node --test --test-reporter=tap` process, one file at a time by default. Test files end the shared `pg` pool in after-hooks, so they cannot share a process. Each file has a 600-second limit. A file that runs over is killed with its child processes and counts as failed.
- **`DB_NAME` per file.** When a file's source names a `*_TEST_URL` variable (any name matching `[A-Z0-9_]+_TEST_URL`, including `CUSTOMER_360_TEST_URL`) and that variable is set, the runner gives that file's process `DB_NAME` = the URL's database and `DB_PORT` = the URL's port (5432 when the URL has none). Every other file keeps the process-wide `DB_NAME`, normally `sunaar_guard_nonexistent`. So several suites that drive the application pool can run in one `npm test`, each against its own database; the shared helper would otherwise fail them because `DB_NAME` differs from the URL. `DB_HOST` is never changed, since the environment check already requires loopback. If the variables a file names point at different databases, or a URL does not name exactly one database, that file keeps the default and its result carries a note. Files that share a variable (for example `reportDate` and `paymentsInsights` on `PAYMENTS_TEST_URL`) get the same database. The per-file line shows `DB_NAME=<database>` when it was derived; URLs and passwords are never printed.
- **Parallel non-database files (`--jobs <n>`).** `npm test -- --jobs 2` (or `--jobs=2`, a whole number from 1 to 4, default 1) runs files whose name and source never mention a `*_TEST_URL` or `postgres` (any case) up to n at a time. Every other file (74 of 127 on 19 September 2026, including plain `*.test.js` files such as `orderCapacity.test.js` and `crmCustomer.test.js`) then runs one at a time after that batch. Lines and the report still list files in file order, so the output is deterministic. Each child keeps its own guard log, and Ctrl+C kills every running child. **Keep the default `--jobs 1` on memory-constrained machines**, such as the shared workstation with about 2 GB free: every job is a separate Node process tree.
- **Module mocks flag.** Files whose source calls `mock.module` get `--experimental-test-module-mocks`. On 19 September 2026 that was `celebrationsUpdateController`, `errorExposure`, `reportSource`, `reportsConsole`, `responseCache` and `salesDayRefresh` (the summary's `module_mocks_files` lists them). Run without the flag, `reportSource` and `reportsConsole` skip their mock-dependent tests with a hint instead of crashing at load.
- **Network and `.env` guard.** The runner preloads a guard into every test process and anything that process spawns. The guard blocks non-loopback TCP, UDP and DNS lookups, plus `.env` reads, before they reach the operating system, and records each one:
  - TCP: any connection to a non-loopback host.
  - UDP: `dgram` `send` and `connect` to a non-loopback address. A missing address means localhost and passes.
  - DNS through the OS resolver: `dns.lookup` of any name other than `localhost` or an IP literal. This covers callbacks, `dns.promises`, `util.promisify` and ESM named imports. `lookup('localhost')` and IP literals pass, because `net.connect` resolves `localhost` that way. `lookupService` passes only for loopback addresses.
  - DNS through c-ares: every `resolve*` and `reverse` call, on the module, on `dns.promises` and on both `Resolver` classes. These go straight to the configured DNS servers. On 19 September 2026 a loopback-only check showed that `resolve4('localhost')` and `resolve4('127.0.0.1')` both send a query to the configured server. nodemailer resolves its default host `localhost` this way whenever `MAIL_HOST` is unset. So `src/config/mailer.js`'s boot-time `verify()` quietly sent that DNS query from every test file that loads the mailer. A strict-guard full run caught it in 7 files: advanceOrders.vendorBrief, advanceOrdersPagination, authRateLimit, authSession, exportMeta, exportPolicy and vendorFulfilmentPagination. The guard therefore answers A, AAAA and ANY lookups for `localhost` itself, with no query: `127.0.0.1` and `::1`, the loopback addresses RFC 6761 reserves. Those answers are not recorded. Every other `resolve*`/`reverse` call is blocked, IP literals included.
  - `.env`: any read of a `.env` or `.env.*` file (`.example`, `.sample` and `.template` excepted).

  Any recorded attempt fails that file and the run. The summary counts TCP, UDP and DNS hits as `blocked_network_attempts` (listed as `host:port`, `udp:host:port` or `dns:name`), separately from `blocked_dotenv_reads`.
- **Output.** One line per file, then the TAP output of any failed file. The last line is a JSON summary: `{"files","pass","fail","skip",...}` plus failed files, blocked attempts and duration. A crash, timeout, cancellation or guard hit counts as one failure for its file.
- **Exit code.** 0 when nothing failed. 1 when any file failed, crashed, timed out or hit the guard. 2 when the environment is refused or the arguments are invalid.
- **Filters.** `npm test -- authRateLimit normValidation` runs only files whose name contains a filter.
- **Report file.** `npm test -- --report <file.json>` also writes per-file results, including each file's `db_name` (database name only) and whether it came from the suite URL. The top-level `env.DB_NAME` is the default only, and `jobs` records the `--jobs` value. The report contains no password and no URLs.
- **Runner self-test.** `runTestsRunner.test.js` covers `--jobs` parsing and scheduling, per-file `DB_NAME`, guard-hit counting, and the UDP/DNS guard. It checks the guard in a child process with its own guard log, and makes no call unless every function it is about to call is guarded. Its `ALPHA_FIXTURE_TEST_URL`, `BETA_FIXTURE_TEST_URL` and `GAMMA_FIXTURE_TEST_URL` are fixture names, not suite variables. Leave them out of the table below. The file never runs in parallel, because it mentions them.

### PostgreSQL suites

The runner never creates or drops databases. A suite without its database variable skips itself. To run one:

1. Read the guard at the top of the suite.
2. Create a fresh empty database on the loopback cluster whose name matches that guard.
3. Set the suite's `*_TEST_URL`. Leave `DB_NAME` at `sunaar_guard_nonexistent`: the runner now derives `DB_NAME` and `DB_PORT` for that file from its suite URL. Only under plain `node --test` do you set `DB_NAME` yourself, where the guard requires it.

   Some suites pass the application pool to the guard: `requireDisposableUrl(..., { appPool })` in `backend/test/helpers/disposableDatabase.js` (line 90 calls the environment check, lines 110-114 compare the live connections). Those suites refuse to run unless `DB_HOST`, `DB_PORT` and `DB_NAME` name the same server and database as the suite URL. Example: `backend/test/whatIsSold.postgres.test.js`. `WHAT_IS_SOLD_TEST_URL` must point at a fresh `sunaar_what_is_sold_test_*` database, and `DB_NAME` must equal that database's name, because its refused-send check writes the capacity-rejection audit row through the application pool (`backend/src/config/db.js`). `grep -l "appPool:" backend/test/*.js` finds the others (31 test files on 19 September 2026, for example `normCoverage.postgres`, `stockReporting.postgres`, `trainingSession.postgres`, `stockBranchCoverage.postgres` and `paymentsInsights.postgres`). Under `npm test` the runner satisfies the `DB_NAME`/`DB_PORT` part for you; `DB_HOST` must already be loopback.
4. Run `npm test -- <suite name>`. Several suites can run in one call, each with its own URL and database.
5. Drop the database.

#### Suite database variables

Built on 20 September 2026 from `grep -n "requireDisposableUrl(" backend/test/*.js` and `grep -n "_TEST_URL" backend/test/*.js`: 66 variables across 68 suite files. Every database must be newly created and empty, on the loopback cluster, and named to match the pattern. "Must match" means `DB_NAME` (and, for the shared helper, `DB_PORT`) must name the same database as the URL: the guard passes `{ appPool: pool }` to `helpers/disposableDatabase.js`, which refuses to start otherwise, or the suite asserts it itself. Under `npm test` the runner sets both from the suite URL for that file; under plain `node --test` you set them. Suites marked "its own guard" do not use the shared helper.

| Variable | Suite file(s) | Database name (anchored) | DB_NAME / DB_PORT must match |
|---|---|---|---|
| `ADVANCE_ORDERS_TEST_URL` | `advanceOrdersPagination.test.js` | `^sunaar_advance_orders_test_[a-z0-9_]+$` | Yes |
| `AUTH_SESSION_TEST_URL` | `authSession.test.js` | `^sunaar_auth_test_[a-z0-9_]+$` | Yes |
| `BRANCH_COVERAGE_TEST_URL` | `stockBranchCoverage.postgres.test.js` | `^sunaar_branch_coverage_test_[a-z0-9_]+$` | Yes |
| `CALL_STEPS_TEST_URL` | `customerWorkflowCallSteps.postgres.test.js` | `^sunaar_call_steps_test_[a-z0-9_]+$` | No |
| `CAPACITY_REVIEW_TEST_URL` | `orderCapacity.test.js` | `^sunaar_capacity_review_test_[a-z0-9_]+$` | No |
| `CATEGORY_HISTORY_TEST_URL` | `categoryHistoryGuard.postgres.test.js` | `^sunaar_category_history_test_[a-z0-9_]+$` | Yes: the guard passes `appPool: pool` |
| `CATEGORY_NORM_TEST_URL` | `categoryNormRead.postgres.test.js` | `^sunaar_category_norm_test_\d+$` | Yes: the guard passes `appPool: pool` |
| `CELEBRATIONS_OCCASION_TEST_URL` | `celebrationsOccasion.postgres.test.js` | `^sunaar_celebrations_test_[a-z0-9_]+$` | No |
| `CONTACT_PRIVACY_TEST_URL` | `contactPrivacy.test.js` | `^sunaar_contact_privacy_test_[a-z0-9_]+$` | No |
| `CRM_DASHBOARD_TEST_URL` | `crmRemainingPagination.test.js` | `^sunaar_crm_dashboard_test_[a-z0-9_]+$` | No |
| `CRM_THANK_YOU_TEST_URL` | `crmThankYou.postgres.test.js` | `^sunaar_crm_test_[a-z0-9_]+$` | No |
| `CUSTOMER_360_TEST_URL` | `crmCustomer.postgres.test.js` | `^sunaar_c360_test_[a-z0-9_]+$` | No |
| `CUSTOMER_ACCESS_TEST_URL` | `crmCustomer.test.js` | `^sunaar_c360access_test_[a-z0-9_]+$` | No |
| `CUSTOMER_MIS_TEST_URL` | `crmCustomerMis.postgres.test.js` | `^sunaar_mis_test_[a-z0-9_]+$` | No |
| `CUSTOMER_REFERENCE_TEST_URL` | `customerReferenceInactive.postgres.test.js` | `^sunaar_customer_reference_test_[a-z0-9_]+$` | No |
| `CUSTOMER_WORKFLOW_MIS_TEST_URL` | `customerWorkflowMis.postgres.test.js` | `^sunaar_crm_mis_test_[a-z0-9_]+$` | No |
| `CUSTOMER_WORKFLOW_TEST_URL` | `customerWorkflow.postgres.test.js` | `^sunaar_crm_test_[a-z0-9_]+$` | No |
| `DASHBOARD_DEFINITIONS_TEST_URL` | `dashboardDefinitions.postgres.test.js` | `^sunaar_dashboard_definitions_test_[a-z0-9_]+$` | Yes |
| `EXPORT_META_TEST_URL` | `exportMeta.test.js` | `^sunaar_export_meta_test_[a-z0-9_]+$` | Yes |
| `EXPORT_POLICY_TEST_URL` | `exportPolicy.test.js` | `^sunaar_exportpolicy_test_[a-z0-9_]+$` | Yes |
| `FULFILMENT_DISPOSITION_TEST_URL` | `fulfilmentDisposition.test.js` | `^sunaar_fulfilment_disposition_test_[a-z0-9_]+$` | Yes |
| `FULFILMENT_RECEIVE_TEST_URL` | `fulfilmentReceive.test.js` | `^sunaar_fulfilment_test_[a-z0-9_]+$` | Yes: the guard passes `appPool: pool` |
| `GOOGLE_REVIEWS_INGEST_TEST_URL` | `googleReviewsIngest.postgres.test.js` | `^sunaar_greviews_test_[a-z0-9_]+$` | No |
| `LEDGER_TEST_URL` | `ledgerPagination.test.js`, `ledgerReceiptPermission.postgres.test.js` | `^sunaar_ledger_test_[a-z0-9_]+$` | Yes (each file needs its own fresh database) |
| `LINK_OVERRIDES_TEST_URL` | `crmLinkOverrides.postgres.test.js` | `^sunaar_links_test_[a-z0-9_]+$` | No |
| `MFG_NORM_TEST_URL` | `mfgNormCas.postgres.test.js` | `^sunaar_mfg_norm_test_[a-z0-9_]+$` | Yes: the guard passes `appPool: pool` |
| `NORM_AUDIT_TEST_URL` | `normAudit.test.js` | `^sunaar_norm_audit_test_[a-z0-9_]+$` | Yes: its own guard asserts DB_NAME |
| `NORM_COVERAGE_TEST_URL` | `normCoverage.postgres.test.js` | `^sunaar_norm_coverage_test_[a-z0-9_]+$` | Yes |
| `NORM_GOVERNANCE_TEST_URL` | `normValidation.test.js` | `^sunaar_norm_governance_test_w9_04[a-z0-9_]*$` | Yes |
| `NORM_GRID_TEST_URL` | `normGrid.postgres.test.js` | `^sunaar_norm_grid_test_[a-z0-9_]+$` | Yes |
| `OCCASION_HISTORY_TEST_URL` | `customerWorkflow.test.js` | `^sunaar_occasion_test_[a-z0-9_]+$` | No |
| `OPEN_PIECES_TEST_URL` | `orderOpenPiecesAgeing.test.js` | `^sunaar_open_pieces_test_[a-z0-9_]+$` | Yes (appPool) |
| `ORDER_CAPACITY_TEST_URL` | `orderCapacity.postgres.test.js` | `^sunaar_capacity_test_[a-z0-9_]+$` | No |
| `ORDER_EXCEPTION_LINES_TEST_URL` | `orderExceptionsTabsLines.test.js` | `^sunaar_exceptionlines_test_[a-z0-9_]+$` | Yes (appPool) |
| `ORG_ACCOUNT_TEST_URL` | `orgAccountGuards.postgres.test.js` | `^sunaar_org_test_[a-z0-9_]+$` | No (shared helper) |
| `ORG_AUDIT_TEST_URL` | `orgAuditTrail.postgres.test.js` | `^sunaar_orgaudit_test_[a-z0-9_]+$` | Yes |
| `ORG_CONCURRENCY_TEST_URL` | `orgAdminConcurrency.postgres.test.js` | `^sunaar_org_test_[a-z0-9_]+$` | Yes |
| `ORG_REPORT_TEST_URL` | `orgReporting.postgres.test.js` | `^sunaar_org_test_[a-z0-9_]+$` | No (shared helper) |
| `ORG_STAFF_TEST_URL` | `orgStaff.postgres.test.js` | `^sunaar_org_test_[a-z0-9_]+$` | No |
| `ORG_USERS_TEST_URL` | `orgUsers.postgres.test.js` | `^sunaar_org_test_[a-z0-9_]+$` | No (shared helper) |
| `PAYMENTS_TEST_URL` | `paymentsInsights.postgres.test.js`, `reportDate.postgres.test.js` | `^sunaar_payments_test_[a-z0-9_]+$` | Yes for paymentsInsights (`appPool`); reportDate does not drive the app pool |
| `QUEUE_COUNTS_TEST_URL` | `customerWorkflowQueueCounts.postgres.test.js` | `^sunaar_queue_counts_test_[a-z0-9_]+$` | No |
| `RECEPTION_VISITS_TEST_URL` | `receptionVisits.test.js` | `^sunaar_receptionvisits_test_[a-z0-9_]+$` | No |
| `ROSTER_ACTIVE_TEST_URL` | `rosterActiveFilter.test.js` | `^sunaar_roster_active_test_[a-z0-9_]+$` | Yes |
| `SALES_AUDIT_TEST_URL` | `salesAuditIdentity.postgres.test.js` | `^sunaar_sales_audit_test_[a-z0-9_]+$` | Yes |
| `SALES_BUCKETS_TEST_URL` | `salesDetailBuckets.postgres.test.js` | `^sunaar_sales_buckets_test_[a-z0-9_]+$` | Yes (appPool) |
| `SALES_DETAIL_TEST_URL` | `salesDetail.postgres.test.js` | `^sunaar_sales_detail_test_[a-z0-9_]+$` | Yes |
| `SCHEME_CALLING_TEST_URL` | `schemeCallingService.test.js` | `^sunaar_scheme_calling_test_[a-z0-9_]+$` | No (its own guard) |
| `STOCK_DRILL_TEST_URL` | `stockDrilldown.postgres.test.js` | `^sunaar_stock_drill_test_\d+$` | Yes: the guard passes `appPool: pool` |
| `STOCK_HEALING_TEST_URL` | `stockHealing.postgres.test.js` | `^sunaar_stock_healing_test_\d+$` | Yes |
| `STOCK_IMPORT_REFLECTION_TEST_URL` | `stockImportReceiptReflection.postgres.test.js` | `^sunaar_stock_import_reflection_test_[a-z0-9_]+$` | Yes: the guard passes `appPool: pool` |
| `STOCK_RECEIPT_TEST_URL` | `stockReceipt.test.js` | `^sunaar_receipt_test_[a-z0-9_]+$` | No |
| `STOCK_REPORTING_TEST_URL` | `stockReporting.postgres.test.js` | `^sunaar_stock_reporting_test_\d+$` | Yes |
| `STOCK_STORAGE_TEST_URL` | `stockStorageSource.test.js` | `^sunaar_stock_storage_test_[a-z0-9_]+$` | Yes |
| `STOCK_UNCLASSIFIED_TEST_URL` | `stockUnclassifiedMapping.postgres.test.js` | `^sunaar_stock_unclassified_test_[a-z0-9_]+$` | Yes: the guard passes `appPool: pool` |
| `TARGETS_AUDIT_TEST_URL` | `targetsAuditTrail.test.js` | `^sunaar_targets_audit_test_[a-z0-9_]+$` | Yes |
| `TARGETS_INPUT_RULES_TEST_URL` | `targetsInputRules.postgres.test.js` | `^sunaar_targets_input_rules_test_[a-z0-9_]+$` | Yes (appPool) |
| `TARGETS_TEST_URL` | `targetsIntegrity.postgres.test.js` | `^sunaar_targets_test_[a-z0-9_]+$` | Yes |
| `TARGET_CONFIG_GUARDS_TEST_URL` | `targetConfigGuards.test.js` | `^sunaar_target_config_guards_test_[a-z0-9_]+$` | Yes |
| `TARGET_DASHBOARD_TEST_URL` | `targetDashboardIntegrity.test.js` | `^sunaar_target_dashboard_test_[a-z0-9_]+$` | Yes |
| `TRAINING_REPORT_TEST_URL` | `trainingReports.postgres.test.js` | `^sunaar_training_report_test_[a-z0-9_]+$` | Yes |
| `TRAINING_SESSION_TEST_URL` | `trainingSession.postgres.test.js` | `^sunaar_training_session_test_[a-z0-9_]+$` | Yes |
| `TRAINING_TEST_URL` | `trainingLibrary.postgres.test.js` | `^sunaar_training_test_[a-z0-9_]+$` | Yes |
| `VENDOR_AUTH_TEST_URL` | `vendorAuthorization.test.js` | `^sunaar_vendorauth_test_[a-z0-9_]+$` | Yes |
| `VENDOR_AVAILABILITY_TEST_URL` | `vendorOrderValidation.test.js` | `^sunaar_vendor_availability_test_[a-z0-9_]+$` | No |
| `VENDOR_ORDER_CANCELLATION_TEST_URL` | `vendorOrderCancellation.test.js` | `^sunaar_w(?:6_03\|8_02)_test_[a-z0-9_]+$` | No |
| `VENDOR_PRODUCT_INTEGRITY_TEST_URL` | `vendorProductIntegrity.test.js` | `^sunaar_vendor_integrity_test_[a-z0-9_]+$` | No |
| `VENDOR_PRODUCT_TEST_URL` | `vendorProduct.postgres.test.js` | `^sunaar_vendor_product_test_[a-z0-9_]+$` | No |
| `WHAT_IS_SOLD_TEST_URL` | `whatIsSold.postgres.test.js` | `^sunaar_what_is_sold_test_[a-z0-9_]+$` | Yes |

Notes:

- **User and password.** A URL may omit the user and password; the shared helper then uses `DB_USER` and `DB_PASSWORD` (`helpers/disposableDatabase.js`, the `user`/`password` fallback in `parseUrl`). The suites with their own guard connect with the URL itself, so the helper fallback does not apply to them. Never print or commit the password.
- **No query or fragment.** The helper refuses a URL with `?query` parameters or a `#fragment` (pg honours `?host=` and similar, which could redirect a loopback-looking URL).
- **Shared payments database.** `reportDate.postgres.test.js` reuses `PAYMENTS_TEST_URL` with `requireEmpty: false`, so it may run against paymentsInsights' database; paymentsInsights itself still needs an empty one.
- **Digits only.** `stockHealing`, `stockReporting`, `categoryNormRead` and `stockDrilldown` accept only digits after `_test_` (for example `sunaar_stock_healing_test_0003091028`). Every other suite accepts `[a-z0-9_]`.
- **One `sunaar_org_test_*` pattern, separate databases.** `ORG_STAFF_TEST_URL`, `ORG_USERS_TEST_URL`, `ORG_REPORT_TEST_URL`, `ORG_ACCOUNT_TEST_URL` and `ORG_CONCURRENCY_TEST_URL` share the name pattern, but each suite needs its own freshly created database.
- **One `sunaar_crm_test_*` pattern.** `CRM_THANK_YOU_TEST_URL` and `CUSTOMER_WORKFLOW_TEST_URL` also share a pattern and also need separate fresh databases.
- **Retired test.** `normVariance.service.test.js` no longer has a PostgreSQL test (U053, 19 September 2026). Its pre-W3-02 test always skipped under the loopback contract; its unique real-SQL coverage of the above-norm report now runs in `normGrid.postgres.test.js` (`NORM_GRID_TEST_URL`), and the below-norm workbook checks run offline in normVariance (U194).

## Re-running safely

Run through `npm test` (above), which enforces the loopback environment. Read each test's named URL guard first. Use a fresh empty disposable database, set its explicit test URL and override the fallback `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` and `DB_SSL`. Under `npm test`, `DB_NAME` and `DB_PORT` for that suite's file then come from its URL. Never point these suites at an existing development or production database.

The task-local runtime can be stopped with its own `pg_ctl.exe -D <task-local cluster directory> -m fast -w stop` after active suites finish. Do not stop another PostgreSQL process or delete an unrelated data directory.

These results prove local schema and transaction behavior against synthetic source contracts. They do not establish imported-data completeness, reviewed legacy mappings, verified provider events, production performance or permission to deploy migrations.

### Browser fixtures

Browser fixtures (`web/test/*.browser.mjs`) do not use this cluster. They intercept `/api` with synthetic JSON, with one exception. `web/test/vendor-products.browser.mjs` serves the real backend photo routers (`photo.routes.js`, `vendorProduct.routes.js`) in-process on loopback over a stubbed pool, so it loads backend code. It therefore refuses to start unless:

- `DOTENV_CONFIG_PATH=NUL`
- `DB_HOST` is a loopback host (`127.0.0.1`, `localhost` or `::1`)
- neither `DOTENV_CONFIG_OVERRIDE` nor `DOTENV_KEY` is set

These checks are fixture lines 22-26. The fixture sets a throwaway `JWT_SECRET` when it is missing or shorter than 32 characters. It defaults `SUNAAR_QA_BASE` to `http://127.0.0.1:5174` when that is unset (line 32).

Any script that runs all the fixtures must therefore export `DOTENV_CONFIG_PATH=NUL`, a loopback `DB_HOST`, and no `DOTENV_CONFIG_OVERRIDE`/`DOTENV_KEY`. It must also export `SUNAAR_QA_NODE_MODULES` (a folder containing playwright) and a `SUNAAR_QA_BASE` that points at its own Vite port. It may use port 5174 only if that port is free, because `sales-audit.browser.mjs` and `training-session-protocol.browser.mjs` default to it. `web/test/run-fixtures.mjs` (`npm run test:browser` from `web/`) sets `SUNAAR_QA_BASE`, `SUNAAR_QA_NODE_MODULES` and `SUNAAR_QA_EVIDENCE_DIR`, but passes the three safety variables through from the caller's environment unchanged. Set them before calling it, or `vendor-products` refuses to start. Outside the repository, the task scratchpad's `run-browser-fixtures.ps1` (session 8c7f613d) sets only `SUNAAR_QA_NODE_MODULES` and `SUNAAR_QA_BASE`, and points the base at port 5174. Whoever uses it next should add the three safety variables and point it at a free port of its own.
