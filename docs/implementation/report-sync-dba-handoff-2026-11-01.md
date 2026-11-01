# DBA / IT handoff: independent, verifiable showroom reports

Requested by the owner on 1 November 2026. Source ownership: the owner's DBA/IT team. This file has not been sent to anybody automatically.

ERP now implements the HTTPS source client, full Sales/Kitty projections, transactional publishers, durable replay worker, per-window proof readers and alert delivery. Deployment evidence: [completion report](report-sync-completion-2026-11-01.md). Current observed recovery is separate: it recovers compatible missing daily records but does not certify completeness. **Real authoritative activation still requires the DBA/IT interface and acceptance gates below.**

## Owner ke liye: exactly kya karwana hai

Showroom code already unique hai; usko badalna nahi hai. DBA ko existing Sales/Kitty queries ek showroom ke liye independently chalani hain, aur same consistent source snapshot se full rows + count + checksum + revision dena hai. IT ko neeche ke **do authenticated HTTPS endpoints** deploy karne hain. Purani dates ke corrections/deletes aur long outage ke baad replay bhi support hona chahiye. Endpoint conformance, independent source-total matching aur real load test pass hone ke baad authoritative mode activate hoga. Token secure environment mein install karein, chat mein na bhejein.

## What the ERP needs from the source team

The existing procedures are `SP_GetTagWiseSaleDetailsHo` (Sales) and `SP_RSO-Wise-New-AND-PreMatured-Reports_HO` (Kitty). A linked-server failure can arrive as an informational/PRINT message while the procedure returns other rows normally. The ERP now rejects such replacement attempts. The current account was denied procedure/parameter metadata reads, so its actual branch-isolation capabilities could not be established.

Please provide an authenticated branch-specific report interface matching [the exact source contract](../REPORT_SOURCE_CONTRACT.md). Review these requirements before implementation:

1. **Real isolation:** select one showroom at the source. The request takes canonical branch identity, inclusive business-date bounds and versioned extraction/Kitty-cutoff configuration. One offline linked server must not be touched while reading another showroom. Filtering an all-showroom result afterward does not meet this requirement.
2. **Consistent result:** obtain rows, independent expected count and canonical hash from the same consistent source snapshot. Include branch/source identity, source revision, as-of/expiry and explicit complete/incomplete outcome. A failed dependency or partial page cannot return complete. Zero rows may be certified only when the full query actually succeeded with zero.
3. **Complete business projection:** implement the exact [full field specification](../report-source/field-spec.json) and [synthetic examples](../report-source/examples.json), using existing business calculations. Sales requires all 21 text attributes and 38 metrics; Kitty requires the complete scheme universe, stable employee identity and all NEW/PRE/NET metrics. Explicit Sales null is allowed only for marked nullable fields; absence must not become zero. The older generic minimal fixture is insufficient for live publication.
4. **Long outage replay:** retain source history or a durable change feed, including cancellations/deletes and corrections to old dates. Expose its minimum retained revision. If central sync falls behind retention, support an automatic full certified re-snapshot. Do not discard unacknowledged outgoing work. A source restore/reseed must have an explicit new epoch/routing configuration; never silently reuse a smaller revision.
5. **Source routing:** use the maintained branch/server registry and canonical branch code/ID association. Adding an active branch to the roster must trigger discovery without a literal map or a code release. Identify any source onboarding dependency so it can become part of registration rather than a hidden manual step.
6. **Bounded requests:** document branch-level query limits, paging under one snapshot, request deadlines and retry-safe behavior. Measure actual rows/bytes and latency for large days/months before setting concurrency.

## Information needed from DBA/IT

- Supported branch-specific procedure/API names and parameter types, or the proposed implementation location.
- Authoritative source routing/master table and the rule that associates it with `core.v_active_branches`; do not return passwords or connection strings in chat/logs.
- Stable Sales line key, treatment of returns/cancellations, historical edit behavior, and exact decimal units/rounding.
- Stable Kitty RSO/scheme identities, how different cutoff runs share one snapshot, and how source revisions change.
- Change retention period, backup/restore process, source epoch/reset behavior and expected maximum offline duration to test.
- A non-production or isolated source test environment and one canary showroom.

The diagnostic SQL below is for the DBA's authorized account. It is read-only and intentionally does not expose stored procedure bodies, provider strings, credentials or customer rows:

```sql
SET NOCOUNT ON;
SELECT SCHEMA_NAME(p.schema_id) AS procedure_schema, p.name AS procedure_name,
       a.parameter_id, a.name AS parameter_name, TYPE_NAME(a.user_type_id) AS data_type,
       a.max_length, a.is_output
FROM sys.procedures AS p
LEFT JOIN sys.parameters AS a ON a.object_id = p.object_id
WHERE p.name IN ('SP_GetTagWiseSaleDetailsHo', 'SP_RSO-Wise-New-AND-PreMatured-Reports_HO')
ORDER BY p.name, a.parameter_id;

SELECT SCHEMA_NAME(p.schema_id) AS procedure_schema, p.name AS procedure_name,
       d.referenced_server_name, d.referenced_database_name,
       d.referenced_schema_name, d.referenced_entity_name
FROM sys.procedures AS p
JOIN sys.sql_expression_dependencies AS d ON d.referencing_id = p.object_id
WHERE p.name IN ('SP_GetTagWiseSaleDetailsHo', 'SP_RSO-Wise-New-AND-PreMatured-Reports_HO');
```

Dynamic-SQL dependencies may not appear in the second query. The source owner must inspect those dependencies privately. Do not circumvent the current account's denial or grant it broad sysadmin access merely to run this diagnostic.

## Acceptance evidence before the ERP live switch

Demonstrate one unavailable showroom while another succeeds independently; partial rows and a failed Kitty cutoff reject; a valid zero certifies; all pages share one source revision; old-date changes/deletes replay; and a request repeated after a timeout returns an idempotent revision. Supply counts, hashes, exact metric comparisons and timing for a small and large window. Reconcile daily/period/month Kitty totals for the same configuration and stable source snapshot.

ERP-side durable tables, full projections, transactional publishers, current mapping/configuration checks, exclusive writer guards and recurring reconciliation are implemented. The real source interface and production acceptance are separate work. **Do not enable live jobs simply by changing their mode column or fabricate manifests from legacy rows.**

Full rollout, failure matrix and capacity gates: [reliability plan](report-sync-reliability-2026-11-01.md).

## Exact HTTP deliverable

| Endpoint | Required behavior |
|---|---|
| `GET /v1/reports/capabilities` | Matching contract/source ID/epoch and both projection revisions; `branch_isolation`, `consistent_snapshot`, `certified_empty`, `full_resnapshot`, `covered_through` all true |
| `POST /v1/reports/snapshot` | Request `{request, configuration, page_cursor, snapshot_revision}`; response `{manifest, rows, next_cursor}`; final cursor explicitly null; identical whole-snapshot manifest on every page |

Use HTTPS and `Authorization: Bearer <private token>`. No redirects. Validate branch identity and supported configuration before querying. Use parameterized queries and the maintained private branch/server registry. These endpoints read source business data; they do not accept financial writes.

Live request binds canonical PostgreSQL branch ID/code, source ID/restore epoch, projection revision, inclusive bounds, opening date, configuration revision and `coveredThrough`. For an open month/period, keep the canonical end in identity but query **only through coveredThrough**. Source results are snapshots as of a time; they cannot certify future activity or close today's checkpoint.

`configuration` contains `base_config_revision`; Kitty also receives `periods_count`, `default_cutoff`, `scheme_cutoffs`. Validate and echo the opaque request revision, do not replace it with another unrelated revision. The ERP base revision binds month/opening/Kitty settings; the transport revision additionally binds source/epoch/projection/branch code.

Sales projection `sunaar.sales.transactions.v1` requires every field in the exported specification. Use exact canonical decimal **strings**, within existing PostgreSQL precision/scale, with no float conversion or silent rounding. Required quantity/amount cannot be null. Preserve signed quantities for returns. Natural identity: branch/date/invoice/tag/signed quantity. ERP derives `_branch_id` and `_main_category`.

Kitty projection `sunaar.kitty-performance.v1` requires `E:<employee code>`, matching raw employee label/code, all scheme names including zero schemes and all configured cutoff calculations. Each row has the same complete scheme universe, six totals and five per-scheme metrics. NET must equal NEW minus PRE exactly; absent cutoff results cannot fall back to another cutoff or zero.

Defaults: whole snapshot 60-second deadline, 32 MiB across all pages, 100,000 rows, maximum 1,000 pages; global source concurrency four. Exceeding a limit leaves the job pending. Source must not truncate silently. Return 401/403 for authentication, 429 for throttling, 503 or explicit incomplete envelope for failed/partial extraction. HTTP 200 alone is never proof.

## Source SQL consistency and retention

Actual source table mappings and procedure bodies were unavailable to the ERP account. The DBA must map the exported fields privately; this document does not invent a deployable SQL body or bypass denied metadata. Suggested new procedure shapes are `report_sales_one_branch(@BranchCode, @FromDate, @ThroughDate, @SnapshotId)` and an equivalent Kitty procedure with cutoff configuration. These are proposals, not names claimed to exist.

Count/data/all Kitty cutoffs must share one transaction or materialized snapshot. READ_COMMITTED_SNAPSHOT gives statement-level consistency, not a common snapshot across separate queries. SQL Server SNAPSHOT does not support distributed transactions; do not assume a wrapper over several linked-server calls solves consistency. Run the isolated report within one branch database or materialize a consistent report there. [Microsoft locking and row-versioning guide](https://learn.microsoft.com/en-us/sql/relational-databases/sql-server-transaction-locking-and-row-versioning-guide?view=sql-server-ver17).

Issue a fresh monotonically increasing snapshot revision for each newly materialized scope/configuration, even for unchanged business content. Keep it immutable across pages. Reusing the revision with a different timestamp/content is rejected. A restore/reseed needs an explicit new source epoch. Clocks must agree: source as-of/expiry are exact UTC timestamps; ERP proof age is capped at 15 minutes.

ERP implements **recurring full snapshots**, not a CDC consumer. Old corrections/cancellations/deletes reconcile when their complete scope is reread. Source history must remain available. If DBA uses Change Tracking behind the interface, falling below `CHANGE_TRACKING_MIN_VALID_VERSION` requires full reinitialization. [Microsoft Change Tracking workflow](https://learn.microsoft.com/en-us/sql/relational-databases/track-changes/work-with-change-tracking-sql-server?view=sql-server-ver17). Lost source history without a backup cannot be recreated by ERP.

Uncompleted windows persist without a sliding lookback expiry. Current work receives three dispatch turns for each historical turn. Jobs survive restart; expired leases are reclaimed and old owners fenced. An offline showroom stays pending and catches up after reconnect. Source routing onboarding must be part of branch registration, not a code edit or hidden manual list.

The 500-showroom tests measure local queue/orchestration behavior. They are **not a real SQL-server capacity certification or latency SLA**. Measure source p95/p99 latency, CPU/IO, bytes, largest days/months, several years of history, 10–30% offline branches and catch-up time. Sales publication uses an existing monthly audit lock, so writes within a month serialize. If backlog keeps growing, improve source indexing/materialization or agree a change-feed extension; do not merely raise concurrency. Stable `opened_on` master data should replace inferred opening dates where known, never fabricated migration dates.

## Read-only conformance commands

From `backend/`, Node 20+, with a private uncommitted environment file:

```text
REPORT_SOURCE_URL=https://your-owned-source-host
REPORT_SOURCE_ID=your-source-id
REPORT_SOURCE_EPOCH=restore-epoch-1
REPORT_SOURCE_TOKEN=<install securely; never print>
REPORT_SOURCE_CONCURRENCY=4
REPORT_SOURCE_TIMEOUT_SECONDS=60
REPORT_SOURCE_MAX_MIB=32
REPORT_SOURCE_MAX_ROWS=100000
```

```powershell
node --env-file=C:/secure/report-source.env scripts/check-report-source.mjs --capabilities
node --env-file=C:/secure/report-source.env scripts/check-report-source.mjs --request C:/secure/canary-request.json
node scripts/check-report-source.mjs --fixture C:/secure/synthetic-envelope.json
```

Request file is `{request,configuration}` using current roster/opening/configuration; fake examples are not production requests. Fixture file includes request/configuration/manifest/rows and `next_cursor:null`, with valid timestamps. Fixture validation proves format/hash/projection only, not authenticated source completeness. CLI prints scope/count/hash/time, never rows or credentials, and does not write ERP data or enable sync.

## Controlled activation and rollback

1. Deploy additive migration and all runtime files with backups. Keep `REPORT_VERIFIED_SYNC_ENABLED=0` until source acceptance passes. Alerts may be enabled independently.
2. Test conformance plus independent source totals for small/large windows. In an isolated source/ERP environment demonstrate: one branch offline with peers working; partial query/page/cutoff rejection; true zero; old corrections/deletes; restore/epoch change; process crash/lease takeover; day/month/period agreement; opening/config changes; alert outage/retry.
3. Measure real 500-showroom capacity and agree the freshness/catch-up SLA. Confirm new branch routing automatically follows registration.
4. Drain old financial workers in a maintenance window; install source config, set `REPORT_VERIFIED_SYNC_ENABLED=1`, restart **only** `sunaar-erp-api`. This flag transfers Sales and Kitty ownership together; there is no per-branch production canary flag. Run the canary in the isolated environment first.
5. Confirm capabilities/live discovery/current snapshots and a closed-day proof; compare source totals independently and inspect retries/alerts. Current snapshots must not advance completed-day checkpoints.
6. If rollback is needed, retain last committed data and pause the verified worker/disable crons while investigating. Do not restore legacy destructive writers over certified scopes. Durable fences remain effective after a flag rollback; downgrading to code without those fences is unsafe once authoritative publication has begun.

**Pending external deliverables:** real HTTPS source interface, secure configuration, independent SQL/query conformance, history/restore contract and real 500-showroom load acceptance. Until these pass, full authoritative 500-showroom operation remains pending; observed recovery is explicitly partial.
