# Recent report recovery: production deployment verification

## Deployed release

The owner deployed merge commit `0868d6ff1866a66d1b1d7a1d6355da750ee08a26` using the reviewed Hostinger commands. The private pre-release code/frontend backup is `/opt/sunaar-before-0868d6f-20261102-080108.tar.gz`. This is not a PostgreSQL data backup.

`sunaar-erp-api` restarted at 13:51:05 IST on 2 November 2026, PID 197689. The source commit was verified remotely. The frontend built in 20.92 seconds in `/opt/sunaar-web-0868d6f`, then its hashed assets and index were published. Live HTML references `assets/index-Cd9fQoH2.js`; that asset and `/api/health` returned successfully. No database migration or dependency installation was needed.

## Scheduled recovery evidence

Read-only repeatable-read database snapshots use the actual canonical roster: ten active branches, nine trading/selling showrooms and one non-selling office. No diagnostic query changes queue state or calls the source procedures.

At 13:55 IST, the new process was still completing its first recovery rotation. At 13:59 IST, all eighteen Sales/Kitty showroom scopes and all 54 eligible date cells for 31 October–2 November were within the ten-minute attempt target, with no missing jobs. DLK's previously absent 31 October Kitty daily observation had arrived automatically. This verifies attempts and observed publication, not source completeness or a permanent latency guarantee.

A later snapshot at **14:05:21 IST** again showed all eighteen scopes and all 54 cells within target, with zero overdue cells. Every cell had been attempted after the 13:51 restart. The oldest current attempt was 13:57:00 IST and the newest 14:05:00 IST, confirming continued rotation beyond the first sample.

At **14:09:39 IST**, all 54 cells were again within target and post-restart. The oldest current attempt was 14:00:02 IST and the newest 14:09:00 IST. MMK's current-day Kitty data had also arrived automatically; current-day Kitty rows were then present for DRG, MMK and PRA. Other source-coverage limits below remained unresolved.

Remaining source issues at that check:

- Current-day Sales had no stored rows for CHK, GBA and MC3. Source absence remains unknown; it is not a certified zero.
- Current-day Kitty had stored daily rows for DRG and PRA; seven other showrooms still had no current-day rows. MC3 also had no daily rows for 31 October or 1 November.
- PRA Sales for 1 November reported `SALES_OBSERVATION_CONFLICT`; the guard preserved stored values rather than overwriting a changed observation without authoritative proof. DBA reconciliation is required for that exact showroom/date.
- November Kitty monthly snapshots remained present for only CHK, MMK and N18, and the configured first-period snapshots remained absent. The daily worker does not certify or replace those aggregates. The [DBA handoff](report-sync-dba-handoff-2026-11-01.md) remains applicable.

## Alert integration correction

Deployment verification found eighteen newer pending alerts marked as failed even though earlier delivery markers existed. n8n execution `192`, at 13:56:06 IST, completed its workflow but deliberately returned HTTP 400 with `INVALID_ALERT_PAYLOAD`. The cause was the new sender's ninth count, `recent_attempt_overdue`, reaching the receiver's original strict eight-count validator. The original release's isolated sender tests did not cover the deployed receiver contract.

Only the receiver's **Validate and Record Aggregate** Code node changed. It keeps the original eight counters required, accepts the ninth as optional, and retains integer bounds, unknown-field rejection, payload/scope validation and UUID acknowledgement. Other nodes, connections, settings, the capability URL and saved outbox events were preserved. The exact sanitized node source is now checked in at `backend/integrations/n8n/report-sync-alert-validator.js` with sender-to-receiver contract tests.

The corrected n8n version `989b8bf3-a37b-45da-a889-6db987aec816` was published and confirmed active. Its node source exactly matches the tested file, apart from filesystem newline normalization. Fifteen guarded unit checks passed with zero failures, skips, production network attempts or environment-file reads. Independent receiver review found no actionable regression.

The existing automatic retries delivered ten saved alerts at 14:08 IST and eight at 14:09 IST. n8n execution `228` returned HTTP 200, `accepted: true`, and a matching UUID with the new count field. A read-only database check at 14:09:39 IST showed **pending 0, failed 0**. All eighteen delivered UUIDs matched the original pending UUIDs captured before retry, with delivery timestamps after the correction. No outbox was cleared, manually acknowledged, rescheduled or assigned a replacement UUID. The current `delivered: 18` aggregate is a scope count, not a lifetime event count. See [sanitized evidence](evidence/report-sync-deployment-20261102.json).

The receiver correction is already published in n8n. Its checked-in validator, tests and documentation are release artifacts; they do not change the running ERP application or require another Hostinger build/restart.

## Task Completion Report

- [DONE] Owner-operated backend/frontend deployment, source commit and HTTP checks.
- [DONE] First full recent-date roster rotation and automatic DLK Kitty observation.
- [DONE] Receiver contract correction, exact-code parity and fifteen guarded unit checks.
- [DONE] A later full cadence sample: all 54 cells attempted after restart and within target.
- [DONE] Automatic alert outbox drain: all eighteen original events acknowledged, pending/failed zero.
- [BLOCKED — SOURCE TEAM] Authoritative Kitty monthly/period completeness, PRA's historical value difference and actual 500-showroom source throughput/outage acceptance.

Changed files: the receiver node artifact, `backend/test/reportSyncAlertReceiver.test.js`, the alert runbook, this deployment report, the previous release completion status and sanitized verification evidence. No ERP runtime code, UI, dependency or database schema changed in this follow-up.

For an operator's repeat read-only check, run `node scripts/check-report-sync-health.mjs --from 2026-10-31 --to 2026-11-02` from `/opt/sunaar-erp/backend`, or open `/sales/sync-health` as an authorized admin. Check attempts, stored coverage, source issues and webhook delivery separately.

Completion score: **5 / 6 items**. Runtime deployment, continued scheduled attempts and automatic webhook retry delivery are verified. The external source gate remains open; no claim is made that all historical financial data is complete.
