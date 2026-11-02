# Sales and Kitty sync alert delivery

The receiver is [Sunaar ERP - Sync Alerts](https://anvatrixindia.app.n8n.cloud/workflow/PwUSq3Y3kQrxBV6u). It is published and contains only Webhook → validation/receipt → Respond to Webhook, plus an operator note. It does not send email or chat messages or modify the six existing workflows.

## Configuration and activation

- Apply the approved `2026_11_01_report_sync_verified.sql` migration first. The outbox uses only `integrations.sync_checkpoints.alert_state` on discovery rows, with the migration's 8 KiB constraint.
- Configure `REPORT_SYNC_ALERTS_ENABLED=1` and the private `REPORT_SYNC_ALERT_WEBHOOK_URL` in the production environment; never commit or print the URL. Root deployment owns this step.
- Wire `startReportSyncAlertsCron()` and `stopReportSyncAlertsCron()` from `backend/src/cron/reportSyncAlerts.js`. The cycle runs every minute.
- `getReportSyncAlertConfiguration()` returns configuration/enabled flags only, never the endpoint.
- `getReportSyncAlertDeliveryStatus()` uses one bounded read-only snapshot and returns pending/failed/current acknowledged-outbox counts plus last delivery/oldest pending timestamps. These are current branch/pipeline markers, not lifetime event totals; a previous delivery and a newer pending alert can coexist. Stale branch scopes and duplicate discovery-mode rows are excluded. Missing storage returns unknown counts, not zero.
- The connected n8n instance had no existing Header Auth credential. The receiver therefore uses a random 256-bit capability path over HTTPS. There is no pretend bearer authentication or HMAC. Rotate the URL if disclosed.

## Delivery behavior

Each active, selling showroom gets separate Sales and Kitty alert state on its roster-owned discovery checkpoint. Registered/not-trading and pre-opening windows are excluded. Each cycle now inspects at most 100 checkpoint rows and delivers at most ten pending events. Failures include source-blocked jobs, retries, expired leases, pending work older than one hour, discovery errors, explicitly unverified observations and recent source attempts overdue against the ten-minute target. Attempt cadence is separate from source completeness.

The sender creates only missing `discovery-v1` control rows from the canonical roster, so new showrooms need no manual setup. In authoritative mode it reads `verified-v1` and `report-source-v1` discovery errors; otherwise it reads legacy/current-day discovery and source errors. Capability/authentication/configuration failures therefore alert even before any financial job exists. Clearing a source error alone cannot emit recovery before authoritative verification begins.

Only aggregates leave the ERP: branch ID/code, pipeline, counts, oldest pending date, fixed error codes, timestamp, event type and UUID. No customer, invoice, employee, payment or financial metric is included. Receiver validation rejects unknown fields, malformed values and oversized payloads with HTTP 400.

The outbox saves the UUID/payload before HTTP. A matching HTTP 200 `{accepted:true,event_id}` acknowledges it. Timeouts, redirects, non-200 responses, mismatched IDs and oversized acknowledgements retain the event and retry with exponential delay from one minute to one hour. No database transaction stays open during HTTP. A session advisory lock prevents normal overlapping senders; crash-after-acceptance can still redeliver the same UUID.

Unchanged problems stay quiet. Material problem changes have a 30-minute cooldown. Recovery, a new incident following recovery and a newly detected attempt-cadence failure bypass that cooldown. Pending work and observed-but-unverified data cannot produce a recovery event. Roster opening-date/code changes retire stale unsent scope before it can be delivered.

## Receiver contract compatibility — 2 November 2026

The recent-attempt sender added `counts.recent_attempt_overdue` to `sunaar.report-sync-alert.v1`, including when its value is zero. The deployed receiver still required exactly the original eight count keys. A read-only inspection of n8n execution `192` at 08:26:06 UTC confirmed HTTP 400 with `INVALID_ALERT_PAYLOAD`. The ERP retained the rejected events and their UUIDs; a previous successful-delivery marker did not mean those newer events had been acknowledged.

The corrected validation/receipt node is checked in at [`backend/integrations/n8n/report-sync-alert-validator.js`](../../backend/integrations/n8n/report-sync-alert-validator.js). Its contract keeps all eight original counts required, accepts `recent_attempt_overdue` as an optional ninth count, and rejects every other count key. Both original and optional counts must be integers from 0 through 1,000,000,000. Existing top-level field, scope, timestamp, payload-size and error-code checks remain enforced. This accepts both old pending events and current sender events without rewriting their payloads.

[`reportSyncAlertReceiver.test.js`](../../backend/test/reportSyncAlertReceiver.test.js) compiles that exact node source and passes the real sender payload through it, including the sender's acknowledgement check. It also covers legacy eight-count events, optional zero/positive/boundary values, missing or unknown fields, invalid counts, oversized or malformed payloads, duplicate UUID receipts and bounded receipt retention. Run it with the guarded backend unit runner alongside `reportSyncAlerts.test.js`; it makes no database or webhook requests.

Publish the checked-in node source to the existing receiver, then confirm that automatic retries receive matching HTTP 200 acknowledgements and the pending/failed outboxes drain. Keep existing pending UUIDs; do not clear the outbox or regenerate events. Local contract-test success alone does not establish that the live receiver has been published or recovered.

On 2 November, corrected version `989b8bf3-a37b-45da-a889-6db987aec816` was published with exact tested-code parity. Existing automatic retries at 14:08 and 14:09 IST acknowledged all eighteen original pending UUIDs. The 14:09:39 IST read-only audit showed pending 0 and failed 0. [Deployment evidence](evidence/report-sync-deployment-20261102.json) records this separately from financial source completeness. No ERP rebuild or restart is needed for this receiver-only correction.

## Receiver persistence and limits

n8n saves success/error execution data and node progress. Execution retention remains controlled by the instance's retention policy. It keeps a bounded best-effort recent UUID list (2,048 IDs, up to 90 days). n8n documents workflow static data as experimental and potentially unreliable under high-frequency execution: this is **at-least-once delivery**, never an exactly-once guarantee. See [n8n static-data documentation](https://docs.n8n.io/code/cookbook/builtin/get-workflow-static-data/).

This is a sync alert receiver, not an independent ERP uptime monitor. A completely stopped ERP cannot run its sender; persisted events resume after restart. Administrative health remains in the ERP.

At 500 eligible showrooms, there are 1,000 Sales/Kitty alert scopes. Scanning 100 per cycle nominally covers them in ten cycles. Delivery remains capped at ten events per cycle, so 1,000 simultaneous new alerts require at least 100 cycles before retry delays or receiver latency. The ten-minute source-attempt target is not a fleet-wide webhook-delivery guarantee.

## Verification

- `reportSyncAlerts.test.js`: six isolated tests for bounded payload/state, restart identity, cooldown/recovery, exact acknowledgement, secret-free configuration and read-only delivery diagnostics.
- `reportSyncAlerts.postgres.test.js`: eight tests against a fresh guarded loopback PostgreSQL fixture, including crash after receiver acknowledgement, failed delivery/retry, no transaction during HTTP, session lock, branch eligibility changes, authoritative startup failure before any jobs exist, and sanitized delivery aggregates.
- n8n pinned synthetic execution `27` succeeded. Two authorized synthetic HTTP probes created executions `28` and `29`: valid payload received 200/matching event ID; malformed payload received 400. Both execution receipts were confirmed stored. No real ERP data was sent during setup.
- Final evidence: `docs/implementation/evidence/report-alert-protected-unit-verification-20261101.json` (25 tests including source/projection regressions), `report-alert-kitty-protected-pg-verification-20261101.json` (48 actual PostgreSQL tests including Kitty regressions), and `report-alert-receiver-probes-20261101.json` (two synthetic receiver probes).
- Delivery-status extension: `report-alert-delivery-unit-verification-20261101.json` and `report-alert-delivery-pg-verification-20261101.json`.

Production activation completed by the parent deployment at 11:18 UTC on 1 November 2026. At 11:20 UTC all 18 initial eligible branch/pipeline alerts had matching acknowledgements; pending 0, failed 0. [Production evidence](evidence/report-sync-runtime-production-20261101.json). Admin health shows sanitized delivery counts/timestamps; the endpoint URL remains private. Verified source mode is still disabled pending DBA/IT acceptance.
