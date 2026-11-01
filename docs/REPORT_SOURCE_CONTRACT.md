# Sales and Kitty source completeness contract

Status: the ERP now implements the authenticated HTTPS client, full Sales/Kitty projections, transactional publishers, durable worker and reconciliation queue. This document specifies a **new source contract**. The existing HO Sales and Kitty procedures do not supply it and remain **unverified**. Real authoritative activation requires the DBA/IT interface and acceptance checks in [the handoff](implementation/report-sync-dba-handoff-2026-11-01.md). Legacy observed recovery is a separate partial recovery path.

## Source responsibility and isolation

One response proves one `(pipeline, source, branch, window, configuration)` scope. Obtain it through an authenticated, authorized source adapter. The source must resolve the requested showroom against its authoritative routing/master data and read that showroom independently. A failed showroom must not prevent a different showroom from producing its own valid proof.

The source must count and extract the **entire authoritative matching dataset in one consistent snapshot**, including returns/corrections and all required Kitty cutoff calculations. It must produce the count, canonical content hash, snapshot revision and completion outcome from that snapshot. A partial query, failed linked server, missing page, failed cutoff or unavailable dependency produces `complete: false` with errors. It cannot produce a complete manifest for that scope.

An ERP-generated count/hash over whichever rows arrived is **not source proof**. A checksum detects mismatched/truncated contents; it does not authenticate the producer or prove that an upstream query selected every record. The application must never manufacture a manifest from legacy report rows, stored rows, peer activity, or a global success message. There is no public endpoint that accepts arbitrary client-supplied manifests.

## Validation and publication API

```js
import {
  inspectReportSourceCoverage,
  assertValidatedReportProof,
} from './reportSourceCoverage.service.js';

const checked = inspectReportSourceCoverage({
  request, manifest: source.manifest, rows: source.rows,
  now: new Date(), previousProof,
});
if (!checked.canReplace) {
  // Persist the failed/unverified scope and its retry. Keep stored data.
  return checked.reason;
}

// Inside the publication transaction, after obtaining the job lease and
// locking the matching checkpoint, recheck its current revision and time:
const proof = assertValidatedReportProof(checked.proof, request, {
  now: new Date(), previousProof: lockedCheckpoint,
});
// Persist proof.rows, its proof metadata and the job/checkpoint outcome
// atomically. Never use mutable original transport rows after validation.
```

`inspectReportSourceCoverage` returns `{state, canReplace, reason, proof?}`. States are `verified`, `verified_empty`, or `unverified`. Only the first two authorize replacement for the exact scope. Empty output requires an explicit complete source manifest, zero expected rows and the hash of `[]`.

The returned proof has a process-local private brand. Clones, deserialized objects and `{complete: true}` are rejected by `assertValidatedReportProof`. Its metadata and non-enumerable `rows` property are deeply immutable. A different process must revalidate the original source envelope; it cannot deserialize a branded proof. Branding provides application integrity, **not source authentication**.

The request is trusted scheduler/configuration input:

```json
{
  "pipeline": "sales",
  "sourceId": "synthetic-source",
  "branchId": 17,
  "branchCode": "GBA",
  "windowKind": "day",
  "fromDate": "2026-10-09",
  "toDate": "2026-10-09",
  "activeSince": "2026-09-01",
  "configRevision": "config-1"
}
```

- `pipeline`: `sales` or `kitty`. `sourceId` identifies the authenticated source/routing configuration.
- `branchId` is a positive safe integer; `branchCode` is its canonical uppercase code. The scheduler obtains eligibility from `core.v_active_branches`, including `is_active`, `sells` and `active_since`; source presence never defines the roster.
- `windowKind`: `day`, `month`, `period`, or `range`. Bounds are inclusive real `YYYY-MM-DD` dates. A day has identical bounds; publication stays within one calendar month. Clamp the start to `activeSince`, including a showroom opening during a month/period. A registered but unopened showroom cannot be requested. Live requests additionally include `coveredThrough`: `min(toDate, IST today)`. Month/period identity keeps its canonical end, while extraction stops at `coveredThrough`. A current snapshot never certifies future dates or advances a closed-day checkpoint.
- `configRevision` binds all inputs that change interpretation: source routing, extraction/filter rules, column/unit mappings, and Kitty scheme cutoffs and period configuration. Changing these requires a new configuration revision. Do not silently reuse an old proof with new settings.

## Source envelope and row schemas

This complete **synthetic** Sales example has a valid checksum. Its timestamps are illustrative, so a live validator will reject it after expiry:

```json
{
  "manifest": {
    "coverage_contract": "sunaar.financial-report.v1",
    "pipeline": "sales",
    "source_id": "synthetic-source",
    "branch_id": 17,
    "branch_code": "GBA",
    "window_kind": "day",
    "from_date": "2026-10-09",
    "to_date": "2026-10-09",
    "config_revision": "config-1",
    "snapshot_revision": "42",
    "as_of": "2026-11-01T06:00:00.000Z",
    "valid_until": "2026-11-01T06:15:00.000Z",
    "complete": true,
    "errors": [],
    "expected_row_count": 1,
    "content_sha256": "2774793cc08c6d27e6bdfb4d0cefec9c2ab90d53e93ee9148f2d577634ec00f1"
  },
  "rows": [{
    "branch_id": 17,
    "branch_code": "GBA",
    "config_revision": "config-1",
    "snapshot_revision": "42",
    "sale_date": "2026-10-09",
    "invoice_no": "SYNTHETIC-INVOICE",
    "tag_id": "SYNTHETIC-TAG",
    "metrics": {"qty": "1", "finalsalepricewithtax": "1250.5"}
  }]
}
```

Every row binds the same branch, configuration and snapshot revision as its manifest. Sales rows use `sale_date`, `invoice_no`, `tag_id` and `metrics.qty` as their natural identity within the branch. `sale_date` must lie inside the requested window. `qty` and `finalsalepricewithtax` are required metrics; quantity is an integer string and retains its sale/return sign. Duplicate natural identities are rejected even when other values differ.

Kitty rows instead carry `window_kind`, `from_date`, `to_date` and a stable source-owned `rso_source_key`. Their bounds/kind must exactly match the request. Required metrics are `new_acc_total`, `new_value_total`, `pre_acc_total`, `pre_value_total`, `net_acc_total`, and `net_value_total`. Account metrics are integer strings. Net accounts/value must equal new minus pre-matured; validation uses exact decimal arithmetic. Scheme metrics may be additional entries in `metrics`, under the bound configuration. An absent configured cutoff result cannot be substituted with another cutoff or zero.

Financial metrics are canonical decimal **strings**, up to 80 characters: `"0"`, `"1250.5"`, `"-12.25"`. Numbers/floats, exponents, leading zeroes, trailing fractional zeroes, negative zero, NaN and Infinity are rejected. Normalize decimal text exactly without JavaScript floating-point conversion. Full Sales projection permits explicit `null` only for fields marked nullable in its field specification. Required Sales quantity/amount and all Kitty metrics reject null. The older minimal unbound fixture above rejects null everywhere. A supplied zero is distinct from an absent measurement.

Display/source text belongs in `attributes`, included in the checksum. The generic envelope permits optional attributes with string/boolean/null leaves; **live domain projections require their exact complete attribute set**. Financial values belong in `metrics`; unknown fields are rejected by the domain projection. See the machine-readable [field specification](report-source/field-spec.json) and [full synthetic examples](report-source/examples.json).

The minimal example above is a generic protocol fixture, insufficient for live publication. Never pass canonical rows through the legacy flat-row normalizer. `salesReportProjection.js` and `kittyReportProjection.js` implement the full live projections. `persistVerifiedSalesWindowTx` and `persistVerifiedKittyWindowTx` publish within the queue's existing transaction, revalidate roster/configuration/lease and compare full stored count/content hash before proof commit. Financial rows, source ownership audit and checkpoint/attempt receipt commit together or roll back together.

## Canonical SHA-256

`reportContentSha256(rows)` is exported for source conformance and tests. It must **not** be used by the ERP to invent the manifest field for an unverified report.

1. Recursively sort object keys by JavaScript UTF-16 code-unit ordering. Preserve nested array order. Serialize using JSON string escaping, no whitespace, and no Unicode normalization.
2. Serialize each whole row independently, then sort those row strings by the same ordering. This makes transport row order irrelevant while retaining every field/value.
3. Join with commas between `[` and `]`; hash those UTF-8 bytes using SHA-256. Emit exactly 64 lowercase hexadecimal characters.

Only finite JSON data is accepted. Metadata IDs are safe integer numbers; financial values remain decimal strings. Accessors, undefined/functions, non-plain objects and sparse arrays are rejected. Duplicate identities are checked separately, before accepting the hash.

The empty-array hash is `4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945`.

## Revisions, expiry and outages

`snapshot_revision` is a source-issued, monotonically increasing positive integer **string** for the same complete scope and configuration. It must not be synthesized from the receiver's clock. Comparing it uses integer arithmetic beyond JavaScript's safe-number limit. A lower revision or older `as_of` is rejected. Reusing a revision with different contents or a different `as_of` is rejected. Identical retries are idempotent at the proof level; publication additionally fences stale observations against later writes. Each scheduled refresh should obtain a fresh snapshot and revision, even when business contents are unchanged. Do not reuse a CDC version with a new timestamp.

`as_of` and `valid_until` use canonical UTC `YYYY-MM-DDTHH:mm:ss.sssZ`. Future snapshots, expired proofs and inconsistent timestamps are rejected. The receiver additionally caps proof age at 15 minutes by default (`maxAgeMs`, explicit bounded policy up to one day). Historical business windows still require a newly read, currently valid source snapshot. A live-day proof describes that snapshot; it does not assert that later sales or historical corrections will never arrive. Scheduling/CDC must obtain subsequent revisions.

The locked previous checkpoint passed as `previousProof` is `{snapshotRevision, contentSha256, asOf}` from the **same exact scope/configuration**. Publication revalidates this checkpoint and expiry inside the same transaction as its data writes.

If a source paginates, all pages must belong to the same immutable snapshot revision. Validate the assembled full dataset against the source's total count/hash; never certify or replace from one incomplete page. Global warnings do not certify unaffected branches. An unaffected branch can progress only with its own valid per-branch proof. A branch with no proof remains unverified even if its returned rows look plausible or another branch succeeded.

During an outage, keep the last published data and proof history, retain durable retry work without a historical lookback expiry, and expose the unverified/stale scope. Do not advance a complete checkpoint from row presence. Any separately authorized additive recovery remains explicitly partial and cannot substitute for this protocol.

## Local verification

With the repository's guarded test environment (`DOTENV_CONFIG_PATH=NUL`, `DB_HOST=127.0.0.1`), run `node backend/test/run-tests.mjs reportSourceCoverage reportSourceAdapter verifiedReportSync`. These pure tests open no database or real source connection. Actual PostgreSQL publication/queue suites use fresh loopback fixtures separately. `backend/scripts/check-report-source.mjs` validates an authenticated source or a local fixture without writing ERP data; see the handoff for commands.

## Implemented HTTP transport

Both endpoints use HTTPS and `Authorization: Bearer <private token>`. Redirects are refused. The source URL, ID, epoch and token are server configuration; responses cannot choose another URL. No public ERP ingestion endpoint is created.

- `GET /v1/reports/capabilities` returns the exact capabilities object in `docs/report-source/examples.json`. All five advertised booleans must be true; identity/epoch/projection revisions must match configuration.
- `POST /v1/reports/snapshot` receives `{request, configuration, page_cursor, snapshot_revision}`. First-page cursor/revision are null. The live request adds `sourceEpoch`, `projectionRevision`, `coveredThrough` to the generic request above. Echo their snake_case counterparts in the manifest. Bind every row to the same branch/configuration/revision. `configuration` contains `base_config_revision`; Kitty also includes `periods_count`, `default_cutoff`, `scheme_cutoffs`.
- Return `{manifest, rows, next_cursor}` with `next_cursor: null` explicitly on the final page. All pages repeat an identical manifest for the entire snapshot; expected count/hash are totals, not per-page totals. Cursors are opaque strings up to 4,096 characters. Continue under the same immutable snapshot until the full dataset is assembled.
- Default whole-request deadline is 60 seconds (maximum 180), response budget 32 MiB across all pages (maximum 128), row limit 100,000, maximum 1,000 pages. Exceeding a limit leaves the job pending; never silently truncate. Initial source concurrency is four, with the same global queue ceiling across replicas.
- Auth failures use 401/403; throttling 429; source unavailable/partial extraction 503 or an explicit incomplete envelope. Never return `complete:true` after swallowing a dependency failure. HTTP 200 alone is not proof.

The base revision binds month, opening date and Kitty settings. The transport revision additionally hashes source ID, restore epoch, projection and canonical showroom code. The source must validate supported configuration and echo the request's opaque revision; it must not substitute its own unrelated configuration.
