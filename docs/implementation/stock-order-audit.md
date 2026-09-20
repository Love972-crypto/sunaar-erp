# Stock, norms and vendor-order implementation record

Date: 2026-09-13. Sources: `AGENTS.md`, `UNIFIED MASTER IMPLEMENTATION PROMPT.md`, `Stock + Norms.md`, actual repository services, schemas, routes and tests. This records local code evidence; it is not production-data reconciliation or deployment evidence.

## Authorization

The user authorized implementation and application of the unified ERP brief. On 2026-09-13, the user explicitly answered **"ok approve"** to the root task's schema question covering the exact new table set below (and `crm.customer_tasks`, `crm.customer_calls`, `crm.customer_activity_events` for the CRM workstream). This permits the proposed schema homes; it does not authorize production writes, destructive migrations, external outreach or deployment. No new table, database migration, production data change, package installation or external notification was performed by the first safe validation slice.

## Actual current architecture

| Entity | Source / relationship | Scope and limitations |
| --- | --- | --- |
| Branch roster | `core.v_active_branches` → canonical branch ID, `active_since` | Must preserve registered/not-yet-trading and missing-data branches. Existing older norm coverage probes still query `branches`. |
| Stock | MSSQL consolidated report → `reports.service.js` → `stockStorage.service.js` → `inventory.stock_snapshots` | Periodic dated tagged-piece snapshots, not a transactional movement ledger. Historical stock cannot be re-fetched from the current-stock stored procedure. |
| Snapshot coverage | `inventory.branch_day_sync`, `inventory.sync_log`, actual snapshot rows | Presence of a branch's rows is not proof every product is complete or that a query succeeded. No proved complete-zero source contract was found. |
| PCS norms | `inventory.stock_norm_products` → slabs → branch values | Product × slab × branch. Separate MFG-type grid and category-level weight/carat norms also exist. |
| Vendor catalog | `vendors.products`, `vendors.product_photos`, `vendors.accounts` | Reusable designs with supplier-entered `stock_pcs`; not unique physical stock allocations. Names are validated/normalized but there is no durable canonical norm mapping. |
| Catalog orders | `vendors.orders` → `vendors.order_items` → status history | Header branch, line quantity and historical product snapshots. No incoming commitment or catalog receipt record yet. |
| Replacement orders | What Is Sold action → `createAndSendReplacementOrderTx` | Custom snapshot lines, nullable product ID. Batch/vendor/branch idempotency exists. Norm capacity is not checked. |
| Customer advance fulfilment | `orders.advance_order_detail` → `orders.advance_fulfilment`, photos/tags/history | A separate customer-order workflow with vendor dispatch, HO receipt, showroom receipt and delivery. It must not be confused with catalog receipt reconciliation. |

## Confirmed baseline defects and gaps

1. **No strict norm-cap engine.** Catalog create only checked vendor-entered availability. Send/approve did not revalidate it. Replacement creation has a different path and no norm check. No norm/stock/commitment scope locks exist. The monthly advisory lock allocates order numbers only; it is not capacity control.
2. **Malformed catalog input changed meaning.** Zero and negative quantities became one. Invalid product IDs were silently removed. Duplicate product IDs could pass individual availability checks then fail the database uniqueness constraint. These cases are fixed in slice 1.
3. **Catalog drift and inactive vendors.** Creation read products before opening a transaction, did not require an active vendor, and send/approve accepted products that became unavailable or unapproved. Slice 1 applies the same locked eligibility checks at all three mutation points and to all authorized sending roles.
4. **Invalid norm writes fabricated zero.** Product/MFG PCS and category norm saves used invalid-number-to-zero fallback and silently skipped invalid IDs. Negative PCS were not excluded by the existing table DDL. Fixed in slice 1 with full-batch validation before writes.
5. **Partial slab update checked only supplied bounds.** Updating just minimum or maximum could violate the other stored bound, producing a database constraint error instead of clear validation. Fixed by reading/locking existing bounds and validating the merged row. Existing zero-width slab policy is preserved. Overlap reconciliation remains pending.
6. **Diamond unit fallback.** `detectWeightColumn` can fall back from diamond carat to net grams, while grid metadata continues to label the result in carats. Pending correction with explicit unavailable state rather than guessed conversion.
7. **Coverage may be falsely complete.** `getProductGrid` catches actual-query failures, then checks whether branch snapshot rows exist independently. An empty coverage map passes `every(Boolean)`. Unknown actuals can consequently become zero downstream. Pending data-health fix.
8. **No catalog receipt-to-stock evidence.** Completing a vendor order updates its commercial header only. There are no per-line verified/posted quantities or catalog receipt references. There is currently no commitment engine to preserve the unreceived remainder.
9. **Norm matching is not a safe canonical contract yet.** Stock grids use product names and half-open slabs, with a top inclusive maximum; catalog filters use inclusive upper ranges. Duplicate/overlapping norms are not rejected. Stable remapping and explicit vendor-to-norm mappings are needed.
10. **Snapshot refresh limits.** Same-day stock ingestion uses conflict-do-nothing and fills missing branches; it does not prove a transactional current balance. Do not label these snapshots real-time or grant new capacity from stale/incomplete rows.
11. **No full norm-to-vendor ordering journey.** Variance reports show physical shortages but do not resolve and enforce the exact matching vendor scope or net additional allowance. Existing cart groups vendors separately.

No claim is made that N18's live mapping, availability, pending orders or norms were verified: the local PostgreSQL integration check could not connect. Existing roster/coverage fixes and diagnostics were inspected in source.

## Required capacity contract

For a stable canonical scope K (resolved branch, norm product, measurement basis/slab, compatible unit and actual applicable variant):

`additional allowance = max(0, effective valid norm - eligible authoritative stock - incoming commitments not yet represented in that stock)`.

`over-norm exposure = max(0, stock + incoming commitments - norm)`.

Missing norm, explicit zero norm, ambiguous mapping, unknown/incomplete/stale stock and exhausted allowance require distinct reasons. Unknown allowance is not zero or unlimited. Safety queries must ignore UI vendor/date/search/status/page filters while preserving permission limits on exposed record details. Customer reservation must not silently reduce physical stock to create replenishment capacity.

Persisted pending approval, sent, confirmed, dispatched/partial and commercially completed but unverified/unposted obligations all count. Draft carts alone have no implied capacity hold. A norm revision does not create fresh independent capacity. Multiple lines/vendors in one scope must be aggregated; deterministic scope locks and mutation-time revalidation must protect concurrency, including norm/stock changes.

## Lifecycle contract

| Current catalog transition | Required commitment behavior in next slice |
| --- | --- |
| Create draft cart | Validate payload and catalog eligibility; no implicit submitted commitment. |
| Draft → pending approval or sent | Revalidate all facts and create obligation atomically under shared capacity policy. |
| Pending approval → sent | Keep existing obligation; revalidate current mapping, norm, stock health and catalog eligibility. |
| Sent → vendor confirmed | Retain obligation; confirmation does not prove receipt. |
| Confirmed → completed | Commercial completion only; retain unreconciled obligation and show exception. |
| Pre-confirmation rejection/cancellation | Only finalized eligible unreceived obligations release; history stays. |
| Correct partial receipt verified and represented in stock | Move exactly that quantity from obligation to stock representation once. |
| Wrong product/branch, quarantine or unposted receipt | Record physical truth/discrepancy; do not satisfy the original obligation automatically. |
| Receipt reversal | Audited explicit policy and inverse source evidence; never direct-total manipulation. |

Correct receipt example: norm 100, stock 70, obligation 20 gives allowance 10. Once 5 correct pieces are both verified and represented in authoritative stock, stock 75 plus obligation 15 still gives allowance 10. Verification alone cannot release five pieces before stock reflects them.

Advance fulfilment already distinguishes dispatch, HO and showroom receipt and delivery. Its tag arrival lookup uses snapshot/tag/branch evidence, but is not a quantity-linked catalog receipt ledger. Admin legacy `mark-done` is a commercial shortcut and must not establish received stock.

## Approved durable table plan

| Approved table | Purpose |
| --- | --- |
| `inventory.order_capacity_scopes` | Stable branch/product/measurement scope, canonical identity and lock/version coordination. Scope survives norm revision. |
| `inventory.order_commitments` | Source order-line obligation and finalized release quantities, preserving completed-unverified quantities and legacy uncertainty. |
| `inventory.vendor_product_norm_mappings` | Explicit reviewed vendor catalog to norm-product mapping, effective state and history reference. |
| `inventory.stock_receipts` | Physical receipt reference, destination, actor and independent verification state. |
| `inventory.stock_receipt_lines` | Actual item/quantity/unit, source order-line reference and discrepancy context. |
| `inventory.stock_receipt_reconciliations` | Deduplicated source-tag/snapshot posting evidence and explicit reversals. |
| `vendors.order_requests` | Durable actor/request-key/payload fingerprint/result idempotency; key reuse with changed payload rejected. |
| `audit.stock_order_events` | Actor/time/reason/before-after/source references for norm, mapping, commitment and receipt changes and failed checks. |

Reuse existing `inventory.stock_norm_migrations` for one-shot migration flags where appropriate. No extra generic migration table is proposed. Use schema-qualified DDL, no cascade deletion of historical line/receipt/audit references, additive rollout, dry-run legacy reconciliation and idempotent explicit backfill. Update migration ordering deliberately; do not auto-assume legacy completed orders were received.

## Implementation tracker

| Module / route | Existing issue | Data/API work | UI work | Priority | Status | Verification |
| --- | --- | --- | --- | --- | --- | --- |
| Catalog order create | Invalid quantities/IDs, duplicate lines, pre-transaction catalog reads | Strict validation, combined duplicates, locked vendor/product eligibility | API errors already surface in existing UI | P0 | Implemented + unit tested | `vendorOrderValidation.test.js` |
| Catalog send / approve | Stale/unapproved products and inactive vendors accepted | Shared locked revalidation, identical role rule | Preserved pending/draft state on rejection | P0 | Implemented + unit tested | Validation + approval regression suites |
| Norm save | Invalid/negative quantities coerced or accepted | Whole batch rejects invalid IDs/PCS; decimal category norms preserved | Existing server-validation surface | P0 | Implemented + unit tested | `normValidation.test.js` |
| Slab edit | Incomplete bound validation | Lock and validate merged minimum/maximum | Existing error surface | P1 | Implemented + unit tested | `normValidation.test.js` |
| Stock source/health | Unknown/complete-zero/freshness not authoritative | Explicit source manifest, atomic branch replacement and correct zero handling | Honest unavailable/stale/coverage labels | P0 | Adapter implemented; real upstream manifest unavailable | Source/storage fixtures passed; actual DB/source verification pending |
| Norm capacity / all order paths | No engine | Approved scopes/commitments/idempotency; transactional enforcement | Exact block details and allowance | P0 | Implemented; local fixtures passed | Actual PostgreSQL integration remains skipped |
| Receipt/GRN | Catalog receipt workflow absent | Approved receipt/reconciliation records and APIs | Receipt, verification, discrepancies, reversal | P0 | Implemented; local fixtures and browser flows passed | Actual stock/provenance activation pending |
| Canonical vendor matches | Name/range matching only | Approved explicit mappings; exact slab semantics | Norm row → matching catalog → basket | P1 | Pending | Boundary and ambiguous-match fixtures required |
| Removal/cancellation | Header cancellation only | Line/bulk eligibility, retained history, race safety | Selection/count/reason/results | P1 | Pending | Lifecycle fixtures required |
| Summary/exports | Physical variance only | Commitments/over-norm/unreconciled/ageing, same full scope | Dense operational views | P1 | Pending | UI/drill/export reconciliation required |

## Actual verification

Baseline command from repository root:

```powershell
node --test backend/test/vendorOrderApproval.test.js backend/test/vendorOrder.replacement.test.js backend/test/normVariance.service.test.js backend/test/stockOverviewPagination.test.js backend/test/stockCategoryPagination.test.js backend/test/vendorCatalogFilters.test.js
```

Result: 28 tests, 27 passed, 0 failed, 1 PostgreSQL variance integration test skipped because PostgreSQL was unavailable (`ECONNREFUSED`). No integration fixture could be created. Remaining tests use isolated in-process query stubs; this is not actual PostgreSQL concurrency proof.

First safe-slice command:

```powershell
node --test backend/test/vendorOrderValidation.test.js backend/test/vendorOrderApproval.test.js backend/test/vendorOrder.replacement.test.js backend/test/normValidation.test.js
```

Result: 22 passed, 0 failed, 0 skipped. Syntax checks passed for both modified services. Coverage includes malformed values, duplicate aggregation, aggregate over-availability rejection, legacy product-ID input, inactive vendor and product changes across create/send/approve, equal role treatment, all-or-nothing invalid norm batch, explicit zero, valid category decimals and partial slab rollback.

Expanded related regression command:

```powershell
$tests = rg --files backend/test | Where-Object { $_ -match 'vendor(Order|Product|Catalog|Pagination|Fulfilment).*\.test\.js$|normValidation\.test\.js$|stock(Overview|Category)Pagination\.test\.js$' }
node --test $tests
```

Result: **77 passed, 0 failed, 0 skipped**. Includes order approval/replacement, vendor catalog/product operations, ownership-scoped exports, PDF/ZIP generation, stock pagination and the new validation suites. The existing imported mailer attempted its localhost readiness probe and logged connection refused; no customer/vendor email was sent. These tests do not connect to configured production data or establish true database-lock concurrency evidence.

## Next executable slice and limitations

Implement the approved additive capacity/commitment/idempotency tables and shared service, backed by deterministic mapping and honest source-health checks. Then wire every submission path, including sold-piece replacements, and coordinate norm/snapshot updates with the same locking policy. Add independent calculation fixtures and actual isolated PostgreSQL concurrency tests. Do not advertise norm enforcement from the eligibility-only slice.

Receipt posting requires a stable source reference and confirmed authoritative snapshot inclusion. Until that evidence exists, retain commitments and expose unresolved receipt exceptions. Complete-zero source coverage and freshness policy remain source-contract decisions, not safe guesses. N18 and all configured branches require read-only actual-data checks once a verified local database/source is available. No stock/receipt totals, UI workflows, deployment or production behavior are claimed verified here.

## Phase 2: transactional capacity implementation

The additive migration `backend/db/migrations/2026_09_13_order_capacity.sql` now defines the approved capacity scopes, reviewed vendor mappings, line commitments, actor-scoped order request identities and audit events. The three approved receipt tables are intentionally reserved for the next receipt workflow; no receipt rows or release evidence are fabricated by this phase. Migration ordering belongs after `schema.sql` and `vendors-schema.sql`. Existing `inventory`, `vendors`, `audit` and `core` schemas/search paths suffice. Dependencies are stock snapshots, norm products/slabs/values, vendor accounts/products/orders/items and branches. No new schema or package is required.

### Implemented transaction behavior

- `orderCapacity.service.js` is called from catalog create, draft submission, approval and direct replacement-order creation. Catalog draft validation creates no commitment; submission and replacement creation insert one obligation per source line atomically with the order mutation. No quantity-increase, reopen, restore or clone route exists in the discovered vendor order router; future routes must call this service before changing an obligation.
- A transaction advisory gate (`19860913, 1`) coordinates all capacity mutations. Order code takes it before row locks. Database statement triggers acquire the same gate for norm product/slab/value, stock snapshot, branch, vendor catalog/account, order-line/header, mapping/scope and commitment writes. Scope rows are additionally locked in ID order. The global gate is a deliberate initial throughput tradeoff; no claim of high concurrency performance is made.
- An existing commitment stays attached to its stable scope ID. Norm quantity changes are read at submission; slab/basis/upper-boundary changes require review. Remapping an item or stock scope with outstanding obligations is rejected. FK restrictions retain historical references. Unreconciled active or commercially completed legacy lines block new ordering in the affected branch (unattributed legacy branch blocks all possible destination scopes).
- Final pre-confirmation rejection/cancellation releases only `committed_pcs - reflected_pcs`. Commercial completion records an audit event and leaves commitments intact. There is no code in this phase that increments `reflected_pcs`; that release requires the future receipt reconciliation workflow.
- Catalog validation additionally rejects specification drift in name/category/net/gross/carat between the draft snapshot and the current vendor item. Current status, active vendor, positive integer quantity and vendor availability remain required for every ordering role.
- Catalog creation requires a stable `Idempotency-Key` header or `idempotency_key` body field. The request key is scoped to account type + actor ID and stores a payload fingerprint and result order ID. Changed payload with the same key is rejected. Retrying an already sent draft returns the existing progressed order and does not insert an obligation again.
- The cart saves only actor/vendor/branch/product IDs, quantities and its random request identity in session storage before sending; uncertain timeout/navigation/reload reuses it, changed payload uses a new key and confirmed success consumes it. Every role, including admin, selects the receiving branch. Existing error feedback displays exact blocking reason and norm/stock/incoming/allowance figures when known.

### Current source-truth boundary

`publishCapacitySnapshotTx` is a trusted **internal source-adapter hook**, not a public manual stock-quantity endpoint. It requires an explicit complete-source signal, immutable source reference, expected distinct tag count, source as-of timestamp and a freshness deadline. It verifies the persisted count and duplicate-free tags, reads only reviewed exact source-product/category/measurement columns, rejects unmeasured rows, counts in the reviewed slab, and records source identity/fingerprint. Snapshot date must match the as-of day in Asia/Kolkata. Confirmed complete zero is accepted only through this explicit evidence contract.

`saveStockSnapshot` accepts optional `capacityCoverage` evidence for a future verified source adapter. The existing legacy report adapter supplies none. Existing snapshots therefore **do not authorize new replenishment**, even if a report has rows. This is intentional fail-closed behavior, not a live stock integration claim. Stock writes invalidate proof only for affected branches and the same/newer snapshot dates. Historical backfills for older dates do not invalidate unrelated verified scopes.

The following live prerequisites remain unresolved: reviewed mappings/scopes, complete/current authoritative source evidence with approved freshness policy, isolated PostgreSQL execution evidence and legacy reconciliation. They are surfaced as explicit API reasons rather than zero or unlimited allowance.

### Added API contracts

All routes are under `/api/vendors/orders` and use existing authenticated staff/approval middleware, repeated service authorization and the canonical active branch roster.

| Route | Scope / behavior |
| --- | --- |
| `POST /` | Stable request key required; current branch/catalog/norm/source/capacity validation before draft commit. |
| `GET /:id/capacity` | Authorized scope calculation or structured blocked reason; no commitment write. |
| `POST /capacity/mappings/review` | Inventory/admin only. Exact catalog product ID **or** replacement vendor product code → canonical PCS norm product, with review reason. No fuzzy/label matching. |
| `POST /capacity/scopes/review` | Inventory/admin only. Branch + norm slab + explicit matching source product/category/measurement fields and basis. Marks source coverage unavailable until certified source publication. |
| `POST /:id/commitments/review` | Inventory/admin only. Default dry-run shows full legacy source-line obligations and a fingerprint. Apply requires `apply:true`, the unchanged `expected_fingerprint` and reason; original full unreceived obligation is retained even for completed or over-norm history. No auto-receipt assumption. |

Representative codes: `PRODUCT_MAPPING_MISSING`, `PRODUCT_CATEGORY_MISMATCH`, `MEASUREMENT_UNAVAILABLE`, `NORM_MISSING`, `NORM_ZERO`, `NORM_AMBIGUOUS`, `CAPACITY_SCOPE_NOT_REVIEWED`, `CAPACITY_SCOPE_REVIEW_REQUIRED`, `STOCK_COVERAGE_UNVERIFIED`, `STOCK_STALE`, `STOCK_DATE_INVALID`, `LEGACY_COMMITMENTS_UNRECONCILED`, `COMMITMENT_MAPPING_REVIEW`, `NORM_CAP_EXCEEDED`, `IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_CONFLICT`. Missing new database structures report `ORDER_CAPACITY_NOT_CONFIGURED`. Known capacity errors include numbers and scope ID; unknown allowance remains null. No receipt/stock-posting permissions are invented by this phase.

### Phase 2 verification and remaining gate

Expanded local command (includes independent capacity fixtures and migration checks):

```powershell
$tests = rg --files backend/test | Where-Object { $_ -match 'vendor(Order|Product|Catalog|Pagination|Fulfilment).*\.test\.js$|normValidation\.test\.js$|orderCapacity.*\.test\.js$|stock(Overview|Category)Pagination\.test\.js$' }
node --test $tests
```

Result on 2026-09-13: **91 tests, 90 passed, 0 failed, 1 skipped**. Dedicated capacity fixtures cover 100−70−20, rejecting 11, same-scope 6+6 aggregation, all roles, draft versus submission, missing/zero/stale/unknown distinctions, boundary ownership/overlaps, net-vs-carat/category mismatch, completed-unverified retention, explicit cancellation remainder, payload idempotency and required source completeness. The first eligibility suites and related export/pagination regressions also pass.

`orderCapacity.postgres.test.js` contains real PostgreSQL fresh/re-run migration, concurrent 8+8 submissions, norm-writer gate, stock proof invalidation and durable replay tests. It requires `ORDER_CAPACITY_TEST_URL` for an **empty localhost database named `sunaar_capacity_test_*`**. It refuses remote hosts/non-test names/nonempty databases and cleans up only schemas it creates in that empty test database. This integration test was **skipped**, not passed: no PostgreSQL binaries, running PostgreSQL service, Docker/Podman, or installed WSL distribution were available. `C:\Program Files\PostgreSQL\18` contained only a leftover data folder; no service or data directory was touched.

No migration was run against any existing local/production database. The SQL trigger/locking design has code and fixture coverage, but it is **not yet verified by an actual PostgreSQL execution**. Browser responsive validation of the cart is coordinated by the root task. Production deployment remains outside this local implementation phase. Next work: execute the isolated database suite when an existing local runtime is supplied, then implement the approved receipt tables/endpoints and source-linked verification/reconciliation before claiming full stock integrity delivery.

## Phase 3: receipts and explicit source publication

This section supersedes the receipt/source implementation status in the earlier chronological Phase 2 report. The user-approved three receipt tables now exist in the additive `backend/db/migrations/2026_09_13_stock_receipts.sql`, registered after the capacity migration by the root task. No migration has been executed against an existing database. No package was installed and no vendor/customer notification was sent.

### Receipt lifecycle and proof

`stockReceipt.service.js` implements record → physically verify → reconcile with authoritative stock. Each receipt identifies its original order/line, actual branch and product/slab, condition, piece count, exact per-piece tag IDs, document reference, actual received time, recording actor, verifier and reason. A receipt reference is unique within the receiving branch and is bound to the complete immutable payload. An identical retry returns the existing receipt; changing the payload under that reference returns `RECEIPT_REFERENCE_CONFLICT`.

- Recording or commercial completion never releases an obligation. Wrong branch/product/slab, damaged/quarantined pieces, excess receipts and previously claimed tags remain explicit exceptions.
- Verification is restricted to inventory/admin accounts, repeated at the service boundary. Showroom staff can record authorized receipts but cannot verify, reconcile, reject or reverse them.
- New commitments freeze their verified starting stock tag identities, source reference and fingerprint in the same submission transaction. The tag count must match the scope stock count. A tag already present at submission cannot later masquerade as a newly received piece. Legacy obligations with no trustworthy starting identity remain `RECEIPT_BASELINE_UNAVAILABLE`; a current snapshot is never substituted for their missing historical baseline.
- Reconciliation checks a fresh, complete stock version whose as-of is after the actual receipt. Each tag must exist exactly once, in the expected branch, exact source product/category and correct weight/carat interval, and must not occur in the commitment baseline. Only those matching pieces increment `reflected_pcs`. Missing or mismatched tags stay committed. Partial source arrivals can reconcile incrementally; unique tag allocation and receipt-line/tag keys prevent retry or cross-receipt double release.
- Per-piece reconciliation freezes the source reference/date/fingerprint and the actual branch, source product, category, measurement, basis and bounds in `stock_evidence`. Later stock/scope changes cannot rewrite that historical proof.
- Final cancellation is blocked while any recorded, exception or verified receipt has unresolved physical pieces, including damaged/quarantined conditions. After reflected pieces are proven, cancellation releases only the remaining eligible quantity.
- Reversal keeps the receipt/tag history, subtracts that receipt's reflected quantity, restores the original incoming obligation and invalidates the affected stock proof. It does not edit physical stock totals or manufacture a reverse ledger entry; a refreshed authoritative source must establish the resulting stock state. Reversed tag allocations remain reserved historically. To reuse such a tag, an inventory or admin approver verifies the new receipt with `acknowledge_reused_tags=true`, which writes the `receipt_reversed_tags_reuse_approved` audit event. The identity-based partial unique index `uq_receipt_reconciliation_reflected_tag` enforces a single reflected use of each tag.

Known boundary: this is a conservative tag/source reconciliation contract, not a replacement for a source-owned stock ledger. Uniquely identifying tags and a reliable verified source are prerequisites. Historical legacy receipts lacking baseline or independent source provenance remain visible and blocked rather than auto-closed.

### Receipt routes and screen

All paths below are under `/api/vendors/orders/:id`:

| Route | Behavior |
| --- | --- |
| `GET /receipts` | Authorized order receipts, remaining commitments, receiving roster, scope lookups and immutable stock proof details. |
| `POST /receipts` | Record actual delivered lines; identical document/payload retry reuses the result. |
| `POST /receipts/:receiptId/verify` | Inventory/admin physical verification with required reason; exception conditions remain retained. |
| `POST /receipts/:receiptId/reconcile` | Inventory/admin per-tag source verification; partial materialization is supported. |
| `POST /receipts/:receiptId/reject` | Inventory/admin rejects an unverified receipt with correction/disposition reason; original commitment remains. |
| `POST /receipts/:receiptId/reverse` | Inventory/admin audited reversal; obligations restored and fresh source review required. |

`VendorOrderDetail.jsx` contains the page-local `components/VendorOrderReceipts.jsx` composition of shared AppDataTable/AppButton/AppInput/AppDropdown/AppTextarea/AppDatePicker/FormDrawer/ConfirmDialog controls. The receipt form supports multiple received items, actual branch/scope/condition, one exact tag per line, explicit IST date/time and required reason. The operational receipt table uses attached fixed-15 pagination and mobile cards. Failure leaves the same reference/timestamp/tags in the form for safe retry; dirty close requires app-owned confirmation. Review actions name the receipt and preserve pending/error states. Commercial completion copy explicitly distinguishes receiving from closing the order header.

### Source-owned completeness manifest

The actual `SP_StockReportsAllBranchsInHo` adapter was audited. Its existing comments document silent omission of unreachable linked branches, and its legacy PostgreSQL storage is additive (`ON CONFLICT DO NOTHING`), leaving same-day changed/sold rows in place. A successful procedure call, an observed branch row, a total copied from the returned array, or the application clock therefore cannot prove complete current stock.

`stockSourceCoverage.service.js` now accepts the following **explicit source-owned contract** in a second resultset alongside the first tag-row resultset. This is an integration contract implemented in the application, **not a claim that the current upstream procedure already produces it**. The source owner must establish completeness independently of the returned array, including unreachable branch/partial result detection, exact zero and a consistent source watermark.

```json
{
  "coverage_contract": "sunaar.stock.v1",
  "branch_code": "EXACT_MASTER_BRANCH_CODE",
  "complete": true,
  "snapshot_date": "YYYY-MM-DD",
  "as_of": "source-owned ISO timestamp",
  "valid_until": "source-owned freshness deadline",
  "source_reference": "immutable snapshot/run reference",
  "expected_distinct_tags": 0,
  "tag_column": "exact tag column from the first recordset",
  "branch_column": "exact branch column from the first recordset",
  "category_column": "exact category column from the first recordset"
}
```

One manifest row is required per covered trading branch. `complete` is a boolean, counts are nonnegative integers, tags must be nonempty/unique and the delivered count must exactly match the independent source count. Branch codes resolve through `core.v_active_branches`; missing/non-trading states are distinct. Date is the current Asia/Kolkata day and matches as-of; future/stale/ambiguous manifests are rejected. Zero is valid only with the explicit complete-zero row. Field contracts must agree across manifests. The service never appends its own inferred manifest to legacy responses.

Integration path: `reports.service.js::stockAllBranches` reads the active roster, inspects the actual returned metadata and passes verified `capacityCoverage` plus diagnostics to `saveStockSnapshot`. Inside the common capacity gate, certified branches alone replace their current-day rows atomically. Exact category mappings are mandatory for certified rows; fuzzy category fallback cannot authorize capacity. Uncertified legacy data retains its report-storage behavior and no new allowance claim. Persisted tag counts, measurements and fingerprint must validate before source proof commits. Old source versions are rejected before replacement; changed content under the same reference or watermark is rejected. Fingerprints exclude storage row IDs/timestamps/source labels, so a true same-version retry is stable.

Scope review and runtime enforcement require canonical category agreement, one source product/measurement field contract per branch/category, one-to-one canonical-product/source identity and non-overlapping physical intervals. This prevents two norm products from independently spending the same stock bucket. Existing active or outstanding peer scopes participate, including obligations stranded under an inactive configuration.

Missing trading branches are persisted by ID in `inventory.sync_log`, queued in the existing `inventory.branch_heal_queue`, and lose their complete capacity proof. Empty unproven imports follow the same durable missing-branch path. Registered/not-trading branches are never queued. The stock cron now respects `active_since` and recognizes explicit complete-zero publication instead of treating every zero rowset as a source failure.

### Verification and activation limits

Latest related backend run: **108 tests, 107 passed, 0 failed, 1 skipped**. Tests cover receipt duplicates, partial/out-of-order materialization, wrong scope/condition, baseline-tag replay, legacy missing baseline, cancellation, reversal, roles, source zero/partial/stale/missing/duplicate metadata, stable source identities, overlapping source buckets and durable missing-branch diagnostics. The independent research agent reproduced the pre-existing-tag exploit with the guard removed and verified current code retains all obligations.

`web/test/receipts.browser.mjs` passed with network-isolated fixtures at **360, 390, 430, 768, 1024, 1280, 1440 and 1920**. No page/drawer horizontal overflow, 44px save targets, dirty-close confirmation, verified API-driven reconciliation, unchanged retry payload, empty and error surfaces were verified. Evidence: `docs/implementation/evidence/receipts-browser.json`, `receipts-form-360.png`, `receipts-form-1440.png`. The app production build passed. Screenshots were inspected; these are fixture UI checks, not real receipt/stock validation.

`orderCapacity.postgres.test.js` now also applies both capacity and receipt migrations twice, runs real receipt SQL through record/verify/pending/new-tag publication/reconcile/retry/reverse, and verifies the 70+28 → 72+26 exposure handoff. It is still **skipped** until an existing disposable local PostgreSQL runtime is available; no SQL/concurrency execution is claimed from in-process stubs.

Read-only readiness command (with normal database configuration supplied deliberately by the operator):

```powershell
node backend/scripts/check-stock-capacity.mjs [--branch CODE]
```

The diagnostic runs one `REPEATABLE READ READ ONLY` transaction and always rolls it back. It checks the required logical-schema tables, then reports per active branch: `id`, `code`, `active_since`, today's `proof_state` / `proof_complete` / `proof_pieces` / `proof_as_of` / `proof_valid_until`, `branch_day_sync`, `last_synced_snapshot_date`, `null_branch_source_rows_with_code`, `assigned_staff_by_role`, `open_orders_by_status`, `outstanding_commitment_lines` / `_pcs`, `unknown_baseline_commitment_lines`, `commitment_order_branch_mismatch_lines`, `legacy_orders_needing_review`, `outstanding_commitments_complete`, `norm_value_cells`, `reviewed_scopes`, `active_scopes`, `fresh_complete_scopes`, `missing_norm_scopes` and `heal_queue`. Global sections are `unmapped_source_codes`, `unattributed_orders`, `unavailable_sources`, `obligations`, `legacy_orders_needing_review` and `receipts`. It never runs the upstream procedure, schema helpers or notifications, and prints no credentials or per-tag/customer data. Its read function is exercised read-only by `backend/test/stockBranchCoverage.postgres.test.js` on a disposable loopback database.

Remaining after Phase 3: actual source manifest/provider verification and freshness scheduling; explicit live product/source mappings; legacy receipt provenance; actual PostgreSQL migration/concurrency evidence; comprehensive stock/norm summary and export reconciliation. The norm-to-cart path is implemented in Phase 4 below. No production deployment or whole stock-module completion is claimed.

## Phase 4: mapped norm decisions, strict carts and uncertain retries

`GET /api/vendors/orders/capacity/norms/:slabId/vendors` now reads an exact reviewed branch/slab scope and the same current capacity validation used by order submission. It checks the active branch roster and trading date, allowed staff branch, PCS norm, canonical category and measurement basis, scope/source identity, fresh complete source proof, legacy obligations and existing commitments. Historical grid selection does not authorize current ordering. Missing mapping, stale or unknown source, and unresolved legacy obligations return explicit blocked status with unknown capacity; they never manufacture zero stock or allowance. The catalog branch permission contract is preserved, including the existing restriction on inventory staff acting outside assigned catalog branches.

The candidate query uses explicit `inventory.vendor_product_norm_mappings`, current product/vendor ownership, active vendor accounts, approved products, positive whole vendor stock, exact category and measurement interval, and rejects ambiguous slab membership. The result is paged at 15. It neither writes drafts nor reserves capacity. `NormOrderDrawer.jsx` shows N/S/C/A and source verification time, eligible vendor products, quantity validation and a cart handoff. Cart items retain their exact branch and norm scope; the cart locks that branch and submission validates again transactionally. Products without a reviewed mapping cannot enter this path by similar labels. Planned cart quantities are checked against the displayed allowance, while final authorization still happens at submission.

`StockNorms.jsx` product, slab and manufacturer drawers now use shared inputs, textareas and buttons, app-owned validation with visible-field focus, pending controls and dirty-close confirmation. Unknown branch coverage, missing norms and load failures remain distinguishable. Average weights are validated against the complete resulting slab bounds on both UI and service updates. Slab creation under the shared gate treats an identical product/range/average/sort retry as the existing slab and rejects a changed definition at the same range. The existing multi-row form remains sequential: a partial failure reports confirmed rows and preserves the remaining input for safe retry; it is not described as an atomic bulk transaction.

Catalog cart quantities now reject fractions, booleans, malformed/nonfinite values, missing availability, zero availability and excess stock. Invalid persisted rows are not silently converted to one piece. Add/update callers display feedback and preserve the previous valid cart. The parent task's account/role/branch-qualified cart storage and authentication/query isolation remain intact.

### Replacement send lifecycle

The approved `vendors.order_requests` table now includes additive `response_body` JSONB for the existing multi-order replacement send path. `sendWhatIsSoldToVendors` acquires the common capacity gate before sales-row locks and binds a request key to normalized source rows and notes. All resulting orders and source-row transitions commit with one saved response. Replaying the same request rechecks present branch authorization and returns that response without recreating orders, repeating transitions or sending duplicate notifications. A changed payload under the same key is rejected.

`WhatIsSold.jsx` saves an actor/scope-qualified pending key, payload and selected rows before sending. A timeout or uncertain server error preserves and freezes that request; reloading restores the review state without automatically sending it. “Check send result” reuses the same key and exact payload. Confirmed success clears it; definitive validation failures permit correction. The UI no longer claims that no items were sent after an uncertain timeout. Single-vendor catalog requests retain the same stable payload/key contract.

### Verification checkpoint

- Related service/rule fixtures: **143 tests, 141 passed, 0 failed, 2 skipped**. Coverage includes exact norm vendor decisions, stale/unknown proof and branch permissions, quantity coercion rejection, merged average bounds and slab retry semantics, saved replacement batch replay and changed-payload rejection, plus the earlier capacity, receipt, source and vendor suites.
- `norm-orders.browser.mjs` passed at **360, 390, 430, 768, 1024, 1280, 1440 and 1920** with isolated API fixtures: invalid focus, average bounds, dirty-close, unknown allowance, oversized quantity, mapped cart handoff, branch preservation and confirmed request key. Evidence: `docs/implementation/evidence/norm-orders-browser.json`.
- `replacement-retry.browser.mjs` passed at the same eight widths, including uncertain response, frozen pending payload, reload recovery and identical retry. Evidence: `docs/implementation/evidence/replacement-retry-browser.json`.
- `session.browser.mjs` passed account/role/cart persistence and strict quantity feedback regression checks. Evidence: `docs/implementation/evidence/session-browser.json`. The receipt eight-width result remains recorded in Phase 3.
- Final production build passed: **710 modules**, no build error. No packages were installed.
- Actual PostgreSQL execution is still unavailable. `ORDER_CAPACITY_TEST_URL` must identify an empty localhost `sunaar_capacity_test_*` database. The older What Is Sold database test now also requires an explicit localhost `sunaar_what_is_sold_test_*` URL and never falls back to application database configuration. The two PostgreSQL tests are skipped, not passed.

Migration dependencies are unchanged: existing logical schemas, branch/inventory source and norm tables, then vendor tables, then `2026_09_13_order_capacity.sql`, then `2026_09_13_stock_receipts.sql`. The root task registered both additive migrations. Their fresh/re-run, SQL and concurrent behavior still need the disposable PostgreSQL suite. No migration, source sync or write was run against an existing local or production database.

### Next bounded audit and activation work

1. Inspect vendor single/bulk uploads and catalog approval for strict quantities, canonical categories/measurements, repeat uploads, partial failure and transactional eligibility changes.
2. Inspect product/vendor deactivation, draft deletion, norm deletion/remapping and linked historical obligations. Existing commitments must remain visible and cannot be freed by hiding their catalog or norm record.
3. Discover existing physical stock removal, return and inter-branch transfer workflows. Where present, verify source proof invalidation and destination incoming commitments, retained in-transit obligations and correct receiving/reversal evidence. Do not invent a transfer workflow or tables when the application has none.
4. Reconcile norm/stock summary, drill-down and full filtered export against one scope and roster, distinguishing absent coverage, missing norms and verified zero.
5. Execute actual PostgreSQL migration/concurrency/receipt tests when an existing disposable runtime is available; integrate an independently complete source manifest from the source owner, review live product/source mappings and resolve legacy baseline/provenance explicitly before activation.

No source completeness, live mapping readiness, PostgreSQL concurrency result, production deployment or whole stock-module completion is implied by this checkpoint.

## Follow-on read-only audit: uploads, removal and transfer boundaries

The independent research agent reviewed the saved norm decision and replacement retry code after the Phase 4 checkpoint and found no concrete new defect in those inspected paths. That was source review; it does not replace the skipped PostgreSQL execution.

Confirmed defects for the next bounded implementation slice:

- `vendorProduct.service.js::bulkInsertVendorProducts` catches individual INSERT failures inside one transaction without rolling back to a savepoint. PostgreSQL leaves that transaction aborted; a later COMMIT can resolve as rollback while the in-memory `successRows` still counts earlier INSERTs. The upload log is written outside that transaction, so it can claim records that did not commit. Preserve the existing partial-import contract with explicit per-row savepoints, original row numbers and an atomic result log, or define a deliberate all-or-nothing contract before changing the UI.
- Single and bulk product input treat absent stock as one, and `Number(...)` admits booleans as positive quantities/measurements. The stock-only endpoint rejects an explicit zero, preventing a vendor from marking actual unavailability. Strict typed field validation must distinguish missing/invalid values from an explicit nonnegative whole availability count; ordering must continue to require positive known availability.
- Product specification edit and vendor draft deletion read allowed status before the write transaction. The new DML trigger serializes the write itself, but does not retroactively validate that earlier read after a concurrent submission/approval. Acquire the shared gate before a transactional locked status/ownership check. The same audit needs to cover submit, unpublish and staff delete transitions so all checks and history reflect the state actually changed.
- Staff deletion's active-order query explicitly excludes `completed` headers and has no remaining commitment predicate. Although soft deletion does not erase the independent capacity ledger, a completed but unreceived product can disappear from the active catalog while the existing deletion warning incorrectly treats it as unlinked. Deletion/history behavior should explicitly account for unreflected commitments and legacy unreceived order ambiguity.

Norm product/slab hard deletes currently rely on database constraints. The approved scope and mapping references use `ON DELETE RESTRICT`, and all obligation scope/mapping references are also restricted; linked capacity history therefore cannot cascade away. The current endpoints still need a clear domain error and deliberate archive/deactivation workflow when these dependencies exist. No new archive schema is assumed.

The stock route inventory contains read/report/export paths and a restricted sync trigger; no physical stock-transfer, return-dispatch or stock-removal command API was found. `ledgerStorage.service.js` derives `transfer_in`, `transfer_out`, returns and unknown-out observations from stock/sales snapshots. Those analytical events are not dispatch authorization, an in-transit obligation or verified receiving evidence. They cannot be used to release existing commitments or invent a destination reservation. Source-certified snapshots remain the only new physical-stock proof used by this capacity slice. Implementing a new operational transfer ledger would need a separate reviewed business scope and table approval.

## Phase 5 implementation in verification: catalog upload and retention

The parent task approved this existing-table slice and the separate `2026_09_13_vendor_availability.sql` migration. It is registered immediately after `vendors-schema.sql`, before capacity/receipt migrations. Known availability zero is valid; order quantities remain positive. New writes require explicit typed availability and reject booleans, malformed values, fractions and overflow. The former default one and positive-only constraint are removed idempotently. Existing values that may have originated from `DEFAULT 1` are preserved as historical data with unresolved provenance; this change does not certify them as verified physical stock.

Single create/edit, stock changes, submit/withdraw, approval/rejection and removal now coordinate through the capacity gate before their current transactional eligibility reads/row locks. Staff mutation services repeat their role checks. Changed product dimensions/design identity retire the active reviewed norm mapping and record that review is required; existing mapping/commitment history stays intact. Withdrawal of an existing pending submission remains supported, while cancelled/ordered products cannot be resurrected. Soft deletion/withdrawal block active orders and completed orders with remaining or unreviewed legacy obligations. Hard deletion additionally blocks any order or reviewed mapping history and directs staff to the existing deactivation path.

Bulk catalog import retains its existing partial-success policy with one savepoint per SQL row. Recoverable field/uniqueness errors roll back only that row; system/audit/log failures roll back the transaction. Import history and upload-result log commit with the successful rows. The response contains only committed imported product IDs. Current account category assignments and duplicate design codes are checked again after the gate. Case-insensitive design-code reuse is also guarded in direct create/edit. The existing template's `Stock Pieces` header now maps to `stock_pieces` correctly; it previously bypassed the parser's stock aliases and fell through to one. Shared sheet parsing preserves physical worksheet row numbers as non-enumerable metadata, including skipped blank rows.

The vendor product UI displays unknown availability explicitly, starts missing quantities blank, accepts a deliberate zero, and focuses the invalid shared field. Import-and-submit uses only the committed IDs returned by that import, instead of fetching every unrelated draft in the account. Partial import results stay open with original row errors, and the confirmed result requires a new preview before another import. The file trigger and follow-up choice use shared controls.

Verification at this checkpoint: related fixtures **149 tests / 146 passed / 0 failed / 3 skipped** before the final pending-submission withdrawal regression. A dedicated actual PostgreSQL test now covers vendor-schema/migration re-runs, partial SQL failure and log rollback, zero availability, a held-gate approval/edit race, legacy completed removal protection and reviewed mapping retirement. It requires an explicitly empty localhost `sunaar_vendor_product_test_*` database through `VENDOR_PRODUCT_TEST_URL`. Browser validation is queued in `vendor-products.browser.mjs` after the shared QA slot; production build/database results will be updated after execution. No live database, source sync or notification was used.

## Verified PostgreSQL and vendor UI checkpoint

This section supersedes the earlier database-runtime-unavailable and queued vendor-browser statements. The parent task provisioned an official portable PostgreSQL 18.6 runtime and three isolated, explicitly named empty localhost test databases. Test processes override all application database settings before loading modules; credentials are read locally and never written to repository evidence. No existing application database or project seed is used.

The combined actual database and focused integrity run passed **32 tests, 0 failures, 0 skips**. Actual PostgreSQL execution covered fresh/re-run capacity, receipt and vendor availability DDL; concurrent 8+8 submissions against allowance 10; a norm writer waiting for the same gate; stock proof invalidation; commercial completion retaining incoming obligations; record/verify/delayed-source/reconcile/retry/reverse receipt SQL; and durable request replay. The batch ledger now also has a real concurrent same-key response test proving one saved result plus changed-payload rejection.

The first database execution found a real date defect: node-postgres returns SQL DATE as local midnight, and UTC formatting shifted an India calendar date to the previous day. Capacity date comparisons now preserve the SQL calendar fields. A focused local-midnight regression and the full actual database scenario both pass.

The vendor database suite executes the actual vendor schema, per-row savepoint recovery after a numeric overflow, atomic product/upload-log rollback on a fatal log failure, explicit zero/negative constraints, a held-gate concurrent approval versus specification edit, completed legacy removal/withdrawal protection and reviewed mapping retirement. The replacement eligibility suite now creates its own synthetic partition/schema inside a transaction and asserts that rollback leaves no business tables. It no longer needs an existing sales partition or seed records.

`vendor-products.browser.mjs` passed at **360, 390, 430, 768, 1024, 1280, 1440 and 1920**. It verifies explicit unknown availability, blank/invalid field focus, zero stock save, import submission limited to committed new IDs, retained physical row errors after partial success, no repeat import from a confirmed result and no page overflow. Browser fixture writes were intercepted locally. Evidence: `evidence/vendor-products-browser.json` and `evidence/stock-order-postgres.json`.

The root task requested the next broad production build wait until parallel edits settle. The earlier 710-module build remains the last completed build and is not a build claim for these latest vendor changes. Activation still requires independent upstream source completeness, reviewed live mappings and legacy provenance resolution. Actual disposable SQL tests do not establish those live operational facts.

## Phase 6: Stock read, coverage and export integrity checkpoint

The parent approved this read/report slice after audit. It adds no application table, dependency, operational stock-transfer workflow or production write. The existing report units remain grams for gold/PJWS/other and carats for diamond. An absent carat column no longer falls back to grams in tag drill filters. The existing explicit category drill definition of Other (`others` or unmapped NULL) is now also used by the overview; unexpected category values are counted separately as `unclassifiedPieces` for mapping review.

### Changed behavior and files

- `backend/src/services/stockReadContext.service.js` resolves the active authorized roster using the shared `reportingSelection(...,{client})` helper and pins roster, dynamic source columns, facts, source proof, counts and rows to one read-only repeatable-read transaction. Requests are serialized on that client instead of issuing parallel client queries. Selected tag-drill branch IDs/current codes narrow the metadata as well as the actual rows. SQL DATE fields reuse `utils/dateOnly.js`.
- `backend/src/services/insights.service.js` retains the existing report/age/unit definitions and query entry points. Every stock aggregation excludes inactive/pre-opening facts. Branch pages scaffold the complete authorized active roster before fixed-15 paging and preserve registered/not-open/missing states. Cached historical branch codes no longer split a current showroom into duplicate rows. Product/vendor/tag paging has stable tie breakers. Missing, negative or malformed source numbers do not become zero or throw an unsafe numeric cast. A sum containing an unknown measurement/value is unknown; known empty certified stock remains zero. Rupee/weight decimals remain exact decimal strings through the response, and karat totals use exact decimal addition. Unknown age counts are explicit; a partial/unverified source cannot produce a blanket healthy-inventory claim.
- `backend/src/controllers/stock.controller.js` validates stock dates, search/filter types and optional measurement bounds, applies current roster/branch scope to tag history, narrows drill coverage to its branch filter and stops returning internal SQL details in public errors. Summary branch count/list is roster-driven. Company-wide raw import-run history is admin-only; branch-scoped summaries do not expose global import counts/errors.
- `backend/src/services/stockReporting.rules.js` owns the bounded date/filter/numeric/decimal helpers. Existing public route/API signatures remain unchanged.
- `web/src/pages/stock/StockDashboard.jsx` and `StockCategory.jsx` now retain null values in cells/KPIs and show explicit branch/source coverage. Canonical date, refresh and export controls replace their corresponding raw controls. Separate queries no longer reuse placeholder rows from another date/filter. All section refreshes run together; inconsistent source versions are flagged, and cached refresh failure stays visible without discarding the last loaded rows.
- `web/src/utils/stockReporting.js` keeps exact numeric CSV strings and blank missing cells, adds snapshot date/source-coverage columns, and rejects a multi-page export when its source version changes even if its row count stays the same. It reuses the root task's `csv.js` completeness checks. Pending search and actor/date/route changes prevent an old export from continuing or downloading in a new scope.
- `web/src/hooks/useApiQuery.js` exposes additive `refreshError` fields in the single/multiple query hooks, preserving existing `data`, load-error and background-error behavior. `refetchAll` now returns a promise for all refreshes. The root task approved this shared additive change; Payments may consume the same field.

### Source coverage contract

Observed rows prove their presence, not completeness. `coverage` reports all selected roster branches with `not_trading`, `not_open`, `missing`, `unverified`, `stale` or `complete`, expected/observed/complete counts, and the source's as-of/expiry when matched. An absent category is zero only when a complete branch source manifest supports the empty category. Registered or pre-opening branches remain present with null metrics and are excluded from expected trading coverage.

A future publication event carries the explicit validated `sunaar.stock.v1` contract, `complete:true`, source-owned branch/date/count/watermark/reference/column identities and the fingerprint of the actually persisted branch/date snapshot. The read context recomputes that fingerprint in its transaction and requires the manifest fields, exact count, matching date/as-of calendar, freshness and current stock content. Neither an old count-only event nor a fingerprint alone becomes source certification. A current-day expired empty-source proof does not create a known zero. Historical snapshots retain their historical as-of meaning. The opaque `sourceVersion` hashes the authorized selected roster, data fingerprint and proof, so page exports cannot mix changed source content. This reporting metadata does not reserve inventory or relax the capacity engine.

Publication chronology is now checked against the latest branch/date publication event under the existing capacity gate, before iterating active norm scopes. This closes the confirmed gap where branches with no reviewed scope could otherwise publish an older source version or reuse the same source identity with changed content. Existing scope-level checks remain.

### Verification and limits

- Focused stock read/export bundle: **13 tests passed, 0 failed, 0 skipped**, including the real PostgreSQL stock report scenario in an explicitly empty owned localhost `sunaar_stock_reporting_test_*` database. It verifies roster/actor/pre-opening coverage, exact value `9007199254740994.00`, missing/negative age handling, fixed-15 paging, renamed branches, missing-category versus complete-manifest zero, changed fingerprint rejection, current branch-code filtering, unauthorized tag history, invalid filters, and dynamic missing source columns.
- The real report test publishes a source change between context preparation and aggregation: the current response keeps its original coherent value/version, and the next response sees the new value/version. All fixture tables are removed afterward; no existing application database or seed is used.
- Capacity/source regression after the no-scope chronology guard: **23/23 passed**. The actual PostgreSQL capacity/migration/concurrency/receipt scenario was rerun afterward: **2/2 passed**, with no skips. The no-active-scope chronology cases are isolated service regressions; the existing real database scenario exercises publication with active scopes.
- `web/test/stock-reporting.browser.mjs`: **360, 390, 430, 768, 1024, 1280, 1440, 1920 passed** for both overview/category, shared date changes, missing and registered showrooms, unknown values and no page overflow. Follow-on tests passed exact amount/weight CSV, blank missing cells, source-coverage columns, same-count source mutation blocking and retained-data refresh failure. Requests are intercepted fixtures and perform no real writes. Clean evidence is in `evidence/stock-reporting-browser.json`.
- JSX parsing and targeted syntax checks passed. The root task still owns broad build scheduling; no newer production-build claim is made here.

The read/export integrity slice is verified. At this Phase 6 checkpoint the overview retained three legacy role-based div tables and the category page retained seven, with legacy page-local skeleton/layout/color styles. Their migration is tracked below. No physical transfer/removal command API was discovered. Live source-owner completeness, reviewed production mappings, historical default-one availability and legacy receipt provenance remain explicit activation work. Disposable SQL/browser fixtures do not certify those live operational facts.

## Phase 7: Stock overview canonical tables and mobile cards

The parent approved the overview's three-table UI phase before implementation. `StockDashboard.jsx` now uses `PageContainer`, `ResponsiveGrid`, `AppDataTable`, complete `MobileDataCard` metrics, `AppFilterBar` drawers and fixed-15 attached pagination. The short category analysis opts into the shared compact state frame. Showroom/vendor rows retain source-state labels, exact amount tooltips, units, age metrics and category risk data on mobile instead of hiding columns. Mixed grams/carats are explicitly not added into a total weight. Large measures use `Intl.NumberFormat` compact labels with their source value in a tooltip.

Each section renders its own initial loading, empty, error and retry state in the same table frame. Shared background refresh feedback and exact filtered export behavior remain intact. Search and sort reset together; the filter count includes a non-default sort. Refresh/export icon buttons use the shared icon prop and touch-sized controls. `stock-pages.css` contains token-only overrides scoped to `.stock-dashboard-page`; category, ledger and shared components are untouched by this phase.

The final canonical browser run passed all eight required widths, fixed-15 next/first navigation, showroom search/sort/reset, mobile Escape focus return, loading/empty/error frame equality and retry, plus the prior source/CSV checks. Compact state frames measured 134px at narrow/tablet widths and 146px at wide widths; operational frames including the attached footer measured 408px mobile, 371px tablet and 399px wide. Screenshot review prompted a page-scoped desktop filter alignment adjustment; the final full rerun passed with zero browser errors and exit 0. The final fixture uses reduced motion and a bounded 45-second action allowance after a rendered-control browser stability timeout. No forced clicks or state assertions were removed. Clean screenshots are `evidence/stock-dashboard-<width>.png`, with the full matrix in `evidence/stock-reporting-browser.json`. The intentionally induced error toasts are cleared by a clean navigation before capture. This overview UI phase is verified; the broad production build remains queued by the root task.

The focused actual PostgreSQL/read/export bundle was rerun after adding explicit current-day empty-proof expiry coverage: **13/13 passed, no skips**. It proves an expired current-day empty publication stays `stale` with unknown pieces and zero observed branch coverage, while the earlier historical complete-manifest case preserves its historical meaning. The test clock is fixed inside that bounded assertion and then restored.

The next approved phase is StockCategory's six analytical/operational div tables plus raw-tag table, including mobile metric access, canonical state frames and filter drawers, lazy tag disclosure, and correcting the existing misleading empty-dead-list/unknown-age-share copy. No endpoint, stock action, schema or shared CSS change is included.

## Phase 8: Category canonical tables and exact source totals verified

The parent approved `StockCategory.jsx`'s seven-table phase. It now uses shared analytical/operational tables, complete mobile metric cards, section filter drawers, attached fixed-15 footers and independent loading/empty/error/retry states. The short age and purity sections opt into compact frames. Source coverage, fixed units, query keys/default sorts, every export scope guard and lazy raw-tag request remain intact. Vendor rank and source/share/dead-value tooltips remain available. Mobile rows explicitly expose both ages and share/health details. Raw tag rows use the shared expansion behavior for all dynamic source columns; Show tags also opens the section so the action does not require another click.

The former constant age-total `100%` now derives from known age-bucket weight/carat and the same stock weight/carat total, retaining unknown when either is absent. This preserves the backend category percentage basis, including when money is unknown but weight is known. Share headings and tooltips identify weight/carat explicitly. Empty searched dead stock no longer claims a healthy result. Unknown risk percentages use the neutral tone even when the field is omitted. Raw-tag stock amounts keep exact source tooltips instead of rounding their only displayed representation.

`stock-pages.css` extends the previously verified token styles only to `.stock-category-canonical` and adds scoped tag detail/grid spacing. The short age/purity analytical sections opt into the existing compact minimum width so the age share column fits at 1280. Existing ledger/norm grids and common CSS are not changed. JSX and CSS parse checks pass. The final browser evidence includes both stock pages at all eight widths, category metric access, six visible table state frames, paging, lazy tag disclosure/expansion and honest unknown/empty copy.

The parent additionally approved an exact source-decimal aggregation correction found during render review. `web/src/utils/stockReporting.js::stockDecimalSum` adds signed decimal strings with digit-by-digit magnitude addition/subtraction, preserves the highest source fractional scale and propagates missing/malformed/unsafe numeric input as unknown. The integrated build caught unsupported BigInt literals in the initial version; the final implementation requires no BigInt runtime or target change. Exact tooltip grouping derives its separator and grouping sizes from `Intl.NumberFormat` while retaining the original digits. Overview dead/age value totals and category age value/weight totals now use it; approximate display percentages and all API contracts remain unchanged. Individual age-value and dead-weight tooltips also retain the original source decimals. Focused web tests **4/4 passed**, including 24-digit carry/borrow, signed cancellation, negative totals, leading zero normalization, null/malformed input and an exact total tooltip beyond JavaScript's safe integer range.

The independent research reviewer found that raw/dead row IDs must include the showroom because the storage natural key is `(snapshot_date,_tag_id,_branch_id)`. Both lists now use date/showroom/tag composite identities, and the browser fixture includes the same tag string in two showrooms with independent expanded source panels. The parent separately hardened the shared expansion DOM-ID encoding. The reviewer found no omitted metric field in the six migrated desktop/mobile schemas. Zero/nonpositive percentage denominators now remain unavailable; known zero numerators over positive stock still display 0%.

Final verification passed at **360, 390, 430, 768, 1024, 1280, 1440 and 1920**, followed by exact decimal carry/full tooltip, unknown weight-share denominator, exact amount/weight CSV, source-version mutation blocking and cached refresh failure checks. The six category table frames retain identical loading/empty/error heights; fixed-15 operational paging, all mobile metrics, filter focus, lazy raw-tag access and independent same-tag showroom expansion pass. Screenshots at 1280 and 360 were visually reviewed. The parent-run integrated production build passed **712 modules in 22.53s**, using the unchanged browser target.

The final browser run completed six widths and the 1440 interaction/state assertions before a clean screenshot navigation timed out waiting for DOMContentLoaded. The Vite HTTP probe was healthy and there was no component or assertion failure. The harness now uses a fresh page per width and allows one bounded navigation retry. Recovery is permitted only for a recorded navigation timeout, retains that timeout in `navigationRecoveries`, and resumes only unfinished widths. The 1440/1920 recovery and all final checks passed with **exit 0**, completing the same unchanged product checkpoint. `evidence/stock-reporting-browser.json` retains the complete eight-width result, zero final errors and the original navigation failure; screenshots are `stock-dashboard-<width>.png` and `stock-category-<width>.png`. This category/exact-total slice is verified; the source-healer issues below remain a separate backend phase.

### Follow-on source-healer audit item

Read-only inspection found that the current `stockHealing.service.js` marks today's cells healed when `inventory.branch_day_sync.rows_count > 0` and treats zero as missing. This is weaker than source certification: unverified nonempty observations can be marked healed, while a certified empty branch cannot. Capacity/read reporting remain strict, but persisted healer status and its retry queue need a later bounded correction using the same complete-manifest/content/date/current-roster rules. The parent requested audit and a concrete plan after category browser proof. No healer edit is included in Phase 8.

Further read-only audit confirmed two adjacent consumers of the same weak assumption. `stockDaily.js::todaySnapshotGap` treats any persisted stock row as captured, and its empty-event shortcut checks only tag count/expiry. `stockStorage.service.js` persists missing branch IDs, but nonempty unverified branches currently receive a diagnostic without necessarily entering the repair queue; a run can retain a `success` status in that state. The detector also uses trailing fact activity and peer fact dates to narrow its expected branch/date set, so complete outages and newly trading branches with no successful feed need explicit consideration. Its queue processor does not recheck the opening roster before processing old queued rows. These findings belong to the next proposed source-healer phase, not to a claim that this UI phase has repaired them.

### Approved bounded source-healer plan

1. Extract the existing persisted manifest/content/count/date/expiry evaluation into `backend/src/services/stockSnapshotProof.service.js`. `stockReadContext.service.js`, the nightly completeness probe and the healer consume that same helper. Callers own their transaction; reporting stays read-only repeatable-read with its authorized roster and unchanged public response. Empty complete proof is valid zero; row presence, an old count-only event, stale current proof, changed content and failed latest source validation remain unverified. Publication and invalidation events share the existing approved audit table.
2. In `stockStorage.service.js`, evaluate the current trading roster inside the gated write phase and persist every missing/unverified branch ID, its reason, scope invalidation and repair-queue transition. Record an explicit unverified-source event so unchanged old stock cannot revive an earlier complete claim after a failed refresh. A later independently validated complete manifest may clear it. Finish the existing sync-log status consistently with actual committed work; a diagnostic-only/noncomplete run must not be labelled successful. Preserve source-owned completeness, exact category mapping and the legacy additive import policy. No application-generated manifest is introduced.
3. Replace the healer's row-count checks and fact-derived expected set. The bounded lookback calendar is crossed with the current active roster and each branch's opening date, so a fully missing day and a newly trading branch remain detectable. Historical incomplete cells are recorded as unable to backfill and do not enter endless six-hour retry resets. Current incomplete cells retain bounded retries; verified zero can heal. Recheck queue eligibility against the current roster before attempts. Serialize duplicate worker/manual cycles with a dedicated PostgreSQL advisory lease, and take the established capacity gate before proof/queue write decisions; do not hold that capacity gate while calling the upstream source.
4. Make `stockDaily.js` use the shared read-only proof probe. It must not stop on row presence or report a database error as an empty complete roster. Preserve source fetch failure/backoff separately from bounded source-completeness retries. Update only the stock portion of `backend/scripts/check-heal-detectors.mjs` to call the same read-only detector and retain all other pipeline diagnostics.
5. Add focused proof/healer/storage tests and an actual disposable PostgreSQL suite in a newly owned localhost-only `sunaar_stock_healing_test_*` database. Prove certified empty healing, nonempty unverified retention, same-content failed refresh invalidation, later complete recovery, stale/changed/wrong-date proof rejection, opening/registered/inactive scope, full-outage detection, historical non-retry behavior and duplicate-worker/gate coordination. Rerun the existing stock report/source/capacity regression bundles after helper extraction. No live SQL source, production database or real notification is involved.

The parent approved this exact scope before implementation, plus a later partial index on the existing approved audit table. This phase creates no application table, schema, dependency, user workflow or transfer API. Rollout may expose legacy observed snapshots without independent completeness as unresolved history; that is a provenance limitation, not proof of missing physical stock. The existing today-only upstream source cannot reconstruct historical stock.

## Phase 9: Source proof and repair lifecycle verified

The approved backend phase now uses one persisted proof rule in reporting, nightly completeness and repair. `stockSnapshotProof.service.js` checks the latest publication/invalidation event for each actual branch and calendar date, the explicit complete source contract and three distinct typed source-column identities, source time/date/expiry, exact persisted tag count and current content fingerprint. It receives the caller's roster and transaction. Reporting preserves its authorized repeatable-read snapshot; the operational detector reads the active roster and respects every opening date. A known complete zero is valid. Nonempty observations, a malformed/old count-only event, changed content or stale current proof remain incomplete. Database errors propagate instead of inventing an empty expected roster.

`stockStorage.service.js` and the existing `reports.service.js::stockAllBranches` entry point record source failures against the date, trading roster and publication ceiling captured before that attempt. The common capacity gate coordinates invalidation, repair queue, source event and final import status. A delayed prior-day failure cannot revoke a newer capacity snapshot. A late failed/unverified attempt cannot overwrite or invalidate a complete publication committed after its capture. A complete older source is rejected with `SOURCE_VERSION_OUT_OF_ORDER` and audited without revoking the newer proof. Missing tag identity now raises a typed failure instead of returning a success-shaped save result. Upstream work stays outside the capacity transaction. If the final success audit cannot commit, stock/proof writes roll back and rollback logs record zero committed inserts.

`stockHealing.service.js` compares a bounded calendar (30 days by default, maximum 90) against the current active trading roster. It detects entire missing days and showrooms with no prior facts. Historical unresolved cells become visible `stuck` work with an explicit today-only-source limitation; they do not repeatedly restart a six-hour retry loop. Current incidents have a bounded retry budget, starting at ten minutes. A newly failed source after healing starts a fresh budget. Legacy queued registered/pre-opening/inactive/future cells are neither attempted nor presented as current eligible work. Complete zero and nonzero proof can reap pending or stuck cells, including showrooms covered by the full source result beyond the selected worker batch.

An advisory session lease permits one repair worker; database decisions use the established transaction gate before row locks. Actual PostgreSQL tests show the gate is free while the source is waiting and reacquired for the post-source decision. An uncertain lease unlock destroys the session instead of returning a possibly leased connection to the pool. The nightly cron and read-only stock detector share the persisted proof helper; an unproved empty response takes the bounded completeness ladder. No live cron or upstream procedure was triggered for verification.

### Changed files and migration dependency

- Shared proof/read: `backend/src/services/stockSnapshotProof.service.js`, `stockReadContext.service.js`.
- Persistence/repair: `backend/src/services/stockStorage.service.js`, `stockHealing.service.js`, the stock-only region in `reports.service.js`, and `backend/src/cron/stockDaily.js`.
- Read-only diagnostics: the stock detector in `backend/scripts/check-heal-detectors.mjs` now calls `readStockHealGaps`; all other detector implementations remain unchanged. `getStockSnapshotGap` is a read-only completeness probe. The existing `check-stock-capacity.mjs` diagnostic remains available for mapping/capacity provenance. These diagnostics were not run against a live database in this phase.
- Migration: `backend/db/migrations/2026_09_13_stock_source_proof_index.sql` creates only `audit.idx_stock_source_snapshot` on the existing `audit.stock_order_events`, scoped to publication/unverified events and ordered by date, branch and descending event ID. `backend/db/migrate.js` registers it after capacity/receipt DDL, which creates its source table. Existing source/branch/norm/vendor schemas remain prerequisites. All DDL is schema-qualified; no production migration was applied.
- Focused fixtures: `backend/test/stockHealing.postgres.test.js`, `stockHealing.test.js`, `stockStorageSource.test.js`; existing stock reporting/capacity/receipt regression suites were rerun after the shared changes.

### Verification and limits

Final source/healer bundle: **24 passed, 0 failed, 0 skipped**, including 16 scenario subtests plus their parent actual-PostgreSQL test and focused source/lease fixtures. Stock report/pagination/decimal/export bundle: **14 passed, 0 failed, 0 skipped**. Capacity/receipt/source regression bundle: **36 passed, 0 failed, 0 skipped**. These bundles overlap in source fixtures; their counts are separate runs, not a unique test total. The actual PostgreSQL fixture proves index fresh/re-run behavior and default planner use of the new index against 20,000 unrelated audit events. It also proves failed refresh with unchanged rows, certified empty and later recovery, opening roster/full outages, worker concurrency, exact-date and late-result protection, audit rollback and retry budget recovery. The owned localhost fixtures clean up their synthetic schemas. Evidence: `evidence/stock-healing-postgres.json`.

The independent research review found the cross-date invalidation, newer-publication failure race and uncertain lease cleanup edges during implementation. Each has a focused regression and is repaired. Its final bounded reread confirmed the guards and found no further blocker in those three areas. Its audit-precision suggestion is implemented: failure logs retain `attempted_branch_ids` separately from `revoked_branch_ids`, while legacy `branch_ids` continues to mean actually invalidated branches. A protected newer publication can therefore remain valid without erasing the attempted source scope from the failure audit. The last integrated UI build and eight-width stock table evidence remain the Phase 8 checkpoint; shared filter-bar follow-up is coordinated separately by the root task. Only three existing stock bars received the requested `labelPlacement="inline"` declaration for that shared change.

Live source completeness, reviewed production mappings, historical default-one catalog availability and legacy receiving provenance remain unverified activation inputs. Neither these tests nor a persisted fingerprint establishes independent source completeness. The source owner must supply the reviewed complete manifest described earlier; unresolved history remains explicitly unavailable for proof. No dependency installation, production database/source write, real notification or new stock-transfer workflow occurred.

## Vendor filter alignment follow-up — browser verified

The parent approved this bounded follow-up after the user's filter-height correction. Audit found that shared `EntityToolbar` already forced 44px input shells/actions, while `vendors-pages.css` retained 36px category/date/range wrappers and 26px range inputs. This caused the nested range controls to escape their shorter outer pill. The toolbar-specific legacy reskin was removed so shared search/action geometry applies. Category and existing date controls now use `--control-height-md`; the range remains a semantic group of two shared `AppInput` controls with full canonical heights, with its label above the row on mobile. Its clear action uses shared `AppButton` and reserves a disabled slot while empty, preventing entry from shifting the remaining actions.

The first browser matrix confirmed phone geometry across all four actual vendor routes, then found that My Products' leftmost filter trigger opened a right-anchored menu partly off the 768px viewport. The parent approved a desktop-only scoped anchor correction: the existing authored popup anchors to the complete toolbar instead of the narrow trigger; mobile fixed positioning is unchanged. The harness verifies both left/right trigger compositions, popup bounds, Escape and focus, units/request parameters, search clear and busy action stability. The fixed 400ms test wait was also replaced with waiting for the actual debounced request; this was a harness timing race, not a product debounce change.

Files: `web/src/styles/vendors-pages.css`, the range-clear control in `web/src/pages/vendors/VendorProductReview.jsx`, and `web/test/vendor-filters.browser.mjs`. No shared UI file, API, category/range rule, permission, source/stock mutation or dependency changed in the alignment slice. Broader vendor reskins, native order-date replacement and mobile filter-drawer migration remain separate work. The root's integrated build passed 713 modules after the initial height change; the later approved anchor correction awaits the next integrated build. Strict Premium audit returned zero findings in `evidence/vendor-filter-premium-audit.json`.

The corrected browser matrix passed **32 actual route/width compositions**: Vendors, Vendor Catalog, Orders and My Products at 360, 390, 430, 768, 1024, 1280, 1440 and 1920. Each verifies 44px control shells/actions, consistent row baselines, no overlap/body overflow/clipped labels, popup bounds for left/right trigger positions, Escape/focus, search clearing and busy export geometry. Catalog checks preserve stable range-clear position and current carat request behavior. `evidence/vendor-filter-alignment-browser.json` records zero errors; narrow/wide toolbar screenshots were visually inspected. All API requests were intercepted in isolated browser fixtures; no real vendor data or source call was used.

The parent's separate read-only unit-switch observation reproduced an existing bug: switching after a settled 0.25ct bound briefly sent `master_category=gold-plain&net_weight_min=0.25`, despite the typed fields being cleared. The debounced value outlived its former unit. The parent approved the bounded follow-up: both settled bounds now carry a monotonically increasing range revision, incremented whenever g/ct changes clear the typed range. An earlier revision returns no bound immediately, including a quick g/ct/g round trip; same-unit range preservation and the existing 400ms typing debounce remain unchanged. Only `VendorProductReview.jsx` contains the functional change. Its JSX transforms under the existing es2018 target and the harness syntax passes.

The separate catalog request regression passed all eight required widths with **exit 0 and no browser errors**, run as `SUNAAR_VENDOR_RANGE_ONLY=1 node web/test/vendor-filters.browser.mjs`. It captures actual intercepted request events and proves both settled carat bounds cannot become grams, a same-unit Gold/PJWS change retains both bounds, and a rapid g/ct/g round trip followed by a fresh search cannot revive old bounds. Each round trip finished in 91–172ms, before the 400ms debounce could mask the defect. Fresh current-unit input still sends the expected quantity, and 44px geometry, popup bounds and keyboard/focus checks remain passing. Evidence: `evidence/vendor-range-revision-browser.json`; the original 32-route alignment evidence remains intact. Strict Premium audit again returned zero findings. No source/backend/data mutation or dependency change occurred. The root task will include this page revision and the approved desktop popup anchor in its next integrated production build; that build is not yet claimed here.

The independent source review found no blocker in the revision guard, monotonic round-trip behavior, category setter coverage or same-unit preservation. It separately noted that the existing clear-range action still waits for the typing debounce to clear applied bounds; immediate explicit clearing is a proposed adjacent pairing, not part of the verified unit-switch change at this checkpoint.

## MFG nested editor safety — interaction checkpoint (2026-09-14)

The parent approved the bounded nested MFG matrix phase before implementation. `StockNorms.jsx` now delegates its editable MFG state to `useNormMfgEditor.js` and `normMfgEditorModel.js`. Drafts and pending requests belong to an exact query instance and canonical account/role/showroom set, category, product and snapshot date. Returning to the route restores the retained product/date and opens the relevant mobile showroom/type. An unresolved save blocks a second save for the same product even from another comparison date. Logout/cache removal prevents late callbacks from recreating private drafts. Full page exit warns while any retained MFG draft or write exists; in-page product/date/tab/reload/cancel transitions require an explicit discard decision, while a pending write blocks those transitions.

An empty edited field remains empty and cannot submit as zero. Explicit zero is valid. Whole-piece values, actual grid membership and raw acknowledgement counts are checked before clearing cells. A malformed acknowledgement or request failure retains the draft. Timeout/network ambiguity says the result is unknown and does not automatically retry or clear fields. Read responses must identify the requested product/category and complete required matrix collections; old product/date responses stay in their own cache entry and malformed reads disable editing until retry succeeds. Validation focuses the submitted invalid cell without blur-time error movement.

Verification at this checkpoint: `node --test web/test/norm-mfg.test.mjs web/test/cartQuantity.test.mjs` passed **10/10**, with no skips. `node web/test/norm-mfg.browser.mjs` passed all **eight widths (360, 390, 430, 768, 1024, 1280, 1440, 1920)** with no page errors. `SUNAAR_MFG_RECOVERY_ONLY=1 node web/test/norm-mfg.browser.mjs` separately passed at **360/1440**, including previous-product/date recovery after the destination dashboard actually mounted, late reads, malformed-read retry and cache-clear/late-write ownership. All network calls were isolated fixtures. Reports are `evidence/norm-mfg-browser.json` and `evidence/norm-mfg-recovery-browser.json`. Initial screenshots caught route entrance animation; the separate `SUNAAR_MFG_CAPTURE_ONLY=1` clean360/1440 pass awaits authored finite animations and resets scroll/focus, and its saved screenshots were visually inspected (`evidence/norm-mfg-capture-browser.json`). That review identified existing mobile caption/value spacing and desktop narrow-sidebar footer clipping; the parent approved a small layout follow-up after CAS. The integrated production build is coordinated by the root task, not yet claimed for this slice.

### Separate cart scope correction

The MFG fixture exposed the existing cart provider's key changing when an equivalent `/me` showroom list contained duplicates. The parent separately approved deduplicating canonical string branch IDs in the existing actor-scoped key. `cartQuantity.js::cartStorageKey` and `CartContext.jsx` preserve the existing account/role/actual-showroom isolation and do not adopt unowned legacy carts. Pure tests prove ID representation/order/duplicate equivalence while a real actor, role, account type or showroom-set change remains separate. The existing `web/test/session.browser.mjs` passed all **nine** authentication/cache/cart scenarios after the change, including cross-tab sign-out, late `/me`/401 protection and same-actor cart restoration. Evidence: `evidence/session-browser.json`.

### Remaining integrity work and approved next step

The current backend MFG PUT sets cells without compare-and-swap. An ambiguous timeout can therefore leave a delayed original request that races a later write; preserving the draft does not solve that database concurrency issue. The parent approved a separate bounded CAS follow-up after clean screenshots: exact existing `updated_at` microsecond revisions/null absence, mandatory expected revisions, stable locking after the existing capacity gate, all-or-nothing conflict responses and explicit frontend comparison/reapply. This adds no table or column and must be proven in an owned localhost PostgreSQL fixture before claiming stale-write protection. No CAS implementation or database result is claimed at this checkpoint.

Category/MFG actual-stock and sales summary provenance, legacy summary zero fallbacks, exact category units, read-only GET behavior and the wider category norm configuration remain the next approved read-integrity phase. This editor phase does not certify source coverage or change published norm/stock capacity semantics. Daily-ledger provenance/review changes remain deferred pending their separate concrete plan. No package, schema addition, live database/source operation or notification was performed.

## MFG compare-and-swap — transactional and paired UI checkpoint

After the screenshot checkpoint, the parent explicitly approved MFG CAS without a new table or column. `backend/src/services/mfgNormCas.service.js` implements the transaction and `norm.service.js` delegates the existing save route to it. Each MFG grid cell exposes its existing `updated_at` as UTC text with all six PostgreSQL microsecond digits. Absence is represented by no cell and a null expected revision. The sole current web caller submits the exact expected revision for every edited cell. Missing revisions return **428** with a refresh message; invalid/duplicate cells reject before writes. This intentionally requires a current frontend and backend together; old unconditional clients are not allowed to silently overwrite current values.

The transaction acquires the existing capacity gate before sorted product, slab, active-roster and existing-cell locks. It rechecks active product/MFG identity, same category, global MFG type and authorized showrooms before returning any current values. Existing cells are locked in one bulk read, all expected versions compare before a single bulk upsert, and a conflict rolls back the whole batch. The timestamp advances to at least the old version plus one microsecond, even if historical data has a future timestamp. The repository has no MFG timestamp trigger to override this value. No source-stock trigger, parent norm/capacity quantity, hidden-product preference or norm-unit definition changes here. The save path no longer performs runtime schema creation.

`org.controller.js` preserves exact scoped revision maps on reads and returns the specifically authorized409 comparison cells without passing unrelated error internals. `useNormMfgEditor.js` and `normMfgEditorModel.js` validate raw acknowledgement count, exact cell identity, intended pieces and a new exact revision before clearing a draft. A409 freezes cell editing and saving. The shared drawer/table in `StockNorms.jsx` shows saved pieces and draft pieces with real showroom/MFG/slab labels and fixed-15 paging. Closing preserves the frozen conflict. **Keep my changes** adopts the reviewed versions and retains the draft for a separate intentional Save; **Use saved values** restores the reviewed values without a write. Neither option automatically submits. Malformed conflict responses retain the draft without inventing a version.

Actual owned localhost PostgreSQL verification passed **10/10**, no skips, including simultaneous existing/absent-cell writes, exact microseconds, future-version monotonicity, batch rollback, ignored/lost acknowledgement followed by reviewed change and delayed original, and an observed advisory-lock waiter before configuration mutation. The bounded fixture database is `sunaar_mfg_norm_test_20260914`; each run verifies it is empty, neutralizes default connection settings, and cleans only its own `inventory`/`core` fixture schemas. No production database is used. Evidence: `evidence/mfg-norm-cas-postgres.json`; runnable suite: `MFG_NORM_TEST_URL=<owned-local-url> node --test backend/test/mfgNormCas.postgres.test.js` with explicit matching `DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME/DB_SSL` overrides.

The paired CAS browser matrix passed **all eight widths**, including current/draft comparison, close/frozen controls, explicit reviewed reapply using the returned revision and discard-to-saved without a write. Focused product/date/remount/cache-clear recovery passed again at **360/1440**. Pure MFG/cart verification is now **11/11**. The strict Premium report has zero findings (`evidence/norm-mfg-premium-audit.json`). Independent read review and the root's integrated build remain pending at this checkpoint. The approved small caption/footer layout correction is saved and awaiting its full8 follow-up while the Sales Audit agent owns the browser.

### MFG caption/footer follow-up verified

The parent approved the exact scoped follow-up: `stock-pages.css` now targets the existing `AppButton` label wrapper for MFG type and reconciliation headings, separating captions from values with token gaps. The mobile sales label/pieces/weight line wraps with token gaps. The product sidebar keeps its same canonical fixed-15 footer, placing its full summary above its controls because that container stays narrow on desktop. No shared file, event handler, source value, pagination size or business rule changed. The final `norm-mfg.browser.mjs` rerun passed all eight widths, explicitly measuring separated captions/sales values and an unclipped, non-overlapping sidebar footer, then reran all CAS/draft/pending cases. Clean360/1440 captures passed and were visually inspected: `evidence/norm-mfg-before-360.png` / `evidence/norm-mfg-360.png` and the matching1440 pair. The remaining desktop matrix's scoped horizontal scroll is intentional; mobile body overflow is absent.

### Task Completion Report — MFG bounded phase

- [DONE] Blank/zero validation, identity/version decoding and retained actor/product/date drafts — `web/src/pages/stock/normMfgEditorModel.js`, `useNormMfgEditor.js`, `StockNorms.jsx`; pure/model and browser evidence above.
- [DONE] Atomic version checks, permissions, strict428 and scoped409 responses — `backend/src/services/mfgNormCas.service.js`, `norm.service.js`, `backend/src/controllers/org.controller.js`; actual owned PostgreSQL10/10, no skips.
- [DONE] Explicit conflict comparison and intentional reapply/discard — `StockNorms.jsx`, `web/src/api/org.js`; eight-width browser checks passed with no automatic write on either review action.
- [DONE] Scoped label/footer alignment — `web/src/styles/stock-pages.css`; eight-width geometry and visually inspected before/after evidence.
- [DONE] Separate canonical cart-key equivalence correction — `CartContext.jsx`, `cartQuantity.js`, `cartQuantity.test.mjs`; existing session browser9 scenarios passed.
- [DONE] Focused tests and evidence — `web/test/norm-mfg.test.mjs`, `norm-mfg.browser.mjs`, `backend/test/mfgNormCas.postgres.test.js`, evidence files linked above. All source/API calls in browser fixtures are intercepted; database fixtures run only against the guarded owned localhost database.
- [PENDING] Root integrated production build and independent read review. This is a paired source checkpoint, not a production deployment claim. The parent explicitly approved proceeding to the separate CategoryNorm read-integrity phase while these coordinated checks remain pending.

Completion score: **6/7 bounded checklist items verified**; cross-app build/review is coordinated by the root task. Verification commands are listed above; additional clean capture uses `SUNAAR_MFG_CAPTURE_ONLY=1 node web/test/norm-mfg.browser.mjs`. All browser commands require the existing fixture Vite server and installed bundled Playwright runtime, with optional `SUNAAR_QA_BASE`/`SUNAAR_QA_NODE_MODULES` overrides. No package installation or live source/database mutation is required to reproduce them.
### Category norm read integrity — paired implementation checkpoint

Approved scope is the category matrix read path and its source states. `backend/src/services/categoryNormRead.service.js` now runs inside the existing `stockReport` repeatable-read, read-only transaction. `norm.service.js#getCategoryGrid` delegates to it and `org.controller.js#getCategoryNormGrid` passes the authenticated principal. Every stock/configuration/FY query uses that same client and the authorized active roster, including registered and future-opening branches. A GET does not create tables, add columns, discover-and-insert products, or swallow required source failures.

The parent explicitly approved the existing StockDashboard/StockCategory bucket definition for this path: the stored snapshot `_main_category` is authoritative; Others includes `others` and null/unclassified snapshots. The previous `snapshot category OR core.categories category` fallback was removed. A conflicting category-master entry cannot place the same tag in two category reports. This is reporting classification, not a reviewed capacity/product mapping.

Configured product IDs, order, active/inactive status, hidden choices, global MFG identity and stock-turn divisors remain intact. Observed source-only names are read-only `unconfigured:` rows, never database product IDs; inactive configured names do not return through discovery. Case-colliding configured names retain their identities but matched measurements are unavailable. Legacy optional config fields use explicit read-only defaults recorded in metadata; missing norm tables/averages/targets stay unavailable rather than being rebuilt by GET.

Actuals use only the canonical Product/MFG_Type and NW/Carat fields. Diamond never falls back from Carat to grams. Missing or malformed measurements remain null; zero from an absent product group is possible only with complete stock proof and all required source fields present. Auto norms require each relevant slab average and PCS target. A sparse MFG matrix remains unknown until every required cell is explicit, including explicit zero. This preserves the distinction between no configured target and a deliberately zero target.

Previous-FY sales retain signed quantities/weights and exact decimal text. The existing sales pipeline supplies observed facts, **not a certified full-year completeness envelope**; `branch_day_sync` counts cannot certify an absent FY cell as zero. Missing or unmatched FY metrics remain null and the response labels observed values unverified. Ambiguous `cat`/`productcat` matches do not double count two configured products. Any future completeness promotion needs a source-owned period/roster manifest; this change introduces no such assumption.

The paired `StockCategoryNorms.jsx` and `categoryNormModel.js` remove unreachable manual-edit state, preserve exact decimal source totals and differences, expose full source values in tooltips and retain signed returns. Displayed turn division is explicitly approximate. Trading-only totals remain unavailable if an included visible row is unknown; non-trading roster rows remain visible. Differences require complete stock proof plus a configured auto norm. The actor-qualified query key prevents cross-account/scope reuse. Product visibility retains pending state across route remount, prevents duplicate requests, requires the exact raw product/category/boolean acknowledgement, and checks the original query owner before late cache writes, invalidation or toasts. Source-only rows cannot call the product-write endpoint. Loading, empty and error share one content frame, with a retained-data refresh warning.

Verification at this checkpoint: `backend/test/categoryNormRead.postgres.test.js` passed **12 tests, no skips** in the empty owned localhost database `sunaar_category_norm_test_20260914`. It covered read-only SQL, roster/opening/actor scope, certified empty versus missing, source-field/unit failures, exact/signed values, category conflicts, coherent concurrent reads, configured identity, ambiguous names and legacy fallback without DDL/inserts. `web/test/category-norm.test.mjs` passed **7 tests**, including exact large/signed arithmetic, unknown propagation, trading cohorts, raw scope decoding and visibility acknowledgements. Existing es2018 JSX parsing passed. The eight-width browser matrix, screenshots and final integrated build are still pending; this checkpoint is not a full page completion claim.

Remaining separate scope: Product/MFG norm GET helpers outside `getCategoryGrid` still contain legacy runtime schema/discovery and source-summary behavior; their reconciliation is not covered by this adapter. Daily Ledger provenance/review remains deferred pending its reviewed design. No production source was called, no production database was written, and no new table, column or dependency was introduced in this category read slice.

The paired category matrix browser subsequently passed all eight widths, with focused360/1440 proofs for stable loading/error/empty frames, empty authorized roster, malformed reads, cache clearing during a late visibility acknowledgement, and retained pending visibility across a real route remount. The strict Premium audit has zero findings. A final tiny dynamic MFG caption/neutral unavailable-cell correction and clean captures are queued; the baseline evidence remains `evidence/category-norm-browser.json`.

Read-only follow-up audit found a separate inherited path: `StockDrilldownModal.jsx` (used by both norm pages) has unguarded late reads, stale context retention, null-to-zero summary formatting and an export without the shared stock source-version/current-context check. Its stock-value fallback can be a current-page subtotal. The current raw-stock backend sort uses tag alone although date/tag/branch is the stored identity, so equal tags in distinct branches need deterministic ordering before paged export is considered complete. The proposed bounded shared-modal/source/export repair was sent to the parent for approval. Matrix read/visibility evidence does not claim this drill-down workflow is verified.
### Category final checkpoint and approved drill follow-up plan

Clean product screenshots and dynamic MFG caption/neutral unavailable-cell checks passed360/1440. Those checks exposed a shared legacy norm-icon rule that fixed all dimensions at38px with `!important`. The parent explicitly approved a correction to that exact shared selector. Existing dimension declarations now consume one component size variable; mobile sets it to the canonical44px token while desktop keeps38px. CategoryNorms and StockNorms both passed360/390/430/1024/1440 geometry, icon centering and overflow checks. No new important declarations or other shared rules were added. Evidence: `category-norm-capture-browser.json`, `category-norm-icon-alignment-browser.json`, `norm-mfg-icon-alignment-browser.json`; clean PNGs are `category-norm-360.png` and `category-norm-1440.png`. The root integrated build remains the final pending release check for this bounded category slice.

The parent approved the next shared drill phase, including the related backend empty-metric correction. Exact endpoint: existing `GET /api/stock/by-category/:cat`. Backend files: `stock.controller.js#byCategoryRead` only for deterministic tag/branch/id ordering and null metrics when no selected facts have complete proof, or required measurement/value fields are unavailable; add `backend/test/stockDrilldown.postgres.test.js` with a guarded empty `sunaar_stock_drill_test_*` localhost fixture. Preserve legitimate certified-empty zero and nonempty observed aggregates. No new table or endpoint.

Frontend files planned: existing `StockDrilldownModal.jsx` component, existing `stockApi.byCategory` for optional cancellation config, new `stockDrilldownModel.js`, scoped stock drawer CSS and pure/browser fixtures. Existing FormDrawer/AppDataTable/MobileDataCard own interaction and table behavior. A small shared `principalKey.js` extraction will retain the current norm actor key through a compatibility re-export; existing consumers keep their props and cache identity. Every open/context/page/search read and export will have its original actor/query owner; an immutable export tuple also includes the visible search draft so edits, close, route change, scope change and cache clearing invalidate delayed completion. Use the existing stock source-version helper, exact/null formatting and full source fields, and keep equal tag strings in different branches as separate rows. Actual-PG paging/source and eight-width stale-read/export/focus/recovery checks are required before claiming this phase complete.

## W4-03: capacity readiness, review queue and scope commitment remap (2026-09-15)

Findings STOCK-02, STOCK-14, STOCK-04, STOCK-13, STOCK-01 and BUGB-02. Ordering stays fail-closed. Nothing added here certifies stock, guesses a mapping, assigns a default showroom or releases an obligation.

### API contracts

All routes are under `/api/vendors/orders` and use `approvalScope` (super_admin, admin, inventory). The service repeats the check, so a branch-scoped role gets 403 `CAPACITY_REVIEW_PERMISSION_REQUIRED` even if a route guard were mistyped.

| Route | Behavior |
| --- | --- |
| `GET /capacity/readiness` | One `REPEATABLE READ READ ONLY` snapshot, no gate, no row lock. The roster comes from `readStockProofRosterTx` (`is_active = TRUE`). Each trading showroom gets today's proof from `readStockSnapshotProofTx` (`state`, `complete`, `pieces`, `as_of`, `valid_until`) plus measured counts: `reviewed_scopes`, `active_scopes`, `review_required_scopes`, `fresh_complete_scopes`, `missing_norm_scopes`, `unreviewed_norm_slabs`, `legacy_unreconciled_orders` and `outstanding_commitment_pcs`. It also returns `commitments_complete`, `ordering_enabled`, `blocking[]` and `warnings[]`, each entry with `code`, `message` and corrective `action`. Registered (`not_trading`) and not-yet-open (`not_open`) showrooms appear only in `not_trading_branches`. Global fields are `active_mappings` and `unattributed_legacy_orders`. |
| `GET /capacity/review-queue?type=products\|scopes\|legacy&branch_id=&page=` | Read-only, fixed 15 per page; a page past the end clamps to the last page. `branch_id` filters scopes and legacy orders; an unknown or inactive showroom is 422 `BRANCH_UNMAPPED`. A bad type is 422 `REVIEW_QUEUE_TYPE_INVALID`. |
| `POST /capacity/scopes/:scopeId/remap` | `{target_norm_slab_id?, reason, apply, expected_fingerprint, acknowledge_baseline_loss?}`. Without a target, each line goes to the slab its measurement falls in. Preview is the default. Apply needs the unchanged fingerprint, and starting stock that would be lost needs the acknowledgement. Runs under the capacity gate. |
| `POST /capacity/scopes/review` (changed) | A scope holding outstanding commitments can now be re-reviewed when its source bucket is unchanged and every commitment still belongs to the slab. See "Scope re-review while commitments are outstanding". |
| `POST /:id/commitments/review` (changed) | An order with `branch_id` NULL now returns 422 `LEGACY_ORDER_BRANCH_UNATTRIBUTED` before any branch or scope lookup, instead of the earlier 409 `INVALID_QUANTITY` or 422 `ORDER_BRANCH_REQUIRED`. `vendors.orders.branch_id` is never written. Attribution, dispositions and cutover are W8-01 under owner decision OQ-07. |

**Readiness blocking codes** (the showroom cannot order):
- `STOCK_COVERAGE_UNVERIFIED`: no matching certified `sunaar.stock.v1` publication today. Stock rows alone are state `unverified`, never proof. (Since W8-03, an OQ-08 interim publication also clears this code; see "Manifest integration request" below.)
- `STOCK_STALE`: today's certified proof has expired.
- `CAPACITY_SCOPE_NOT_REVIEWED`: no active reviewed scope.
- `CAPACITY_SCOPE_STOCK_UNPUBLISHED`: reviewed scopes exist, but none holds a fresh complete stock figure.
- `PRODUCT_MAPPING_MISSING`: no active reviewed vendor mapping anywhere.

**Readiness warnings** (only the named scopes are blocked): `SCOPE_REVIEW_REQUIRED`, `NORM_MISSING`, `NORM_SLABS_WITHOUT_SCOPE`, `LEGACY_COMMITMENTS_UNRECONCILED` and `LEGACY_ORDER_BRANCH_UNATTRIBUTED`. `ordering_enabled=true` is branch-level. The order paths still re-check every scope under the gate.

**Product queue.** It covers approved products of active vendors. Each product is counted once, under its first failing rule:
1. `MAPPING_RETIRED`: a reviewed mapping switched off, for example by the product-edit retirement in `vendorProduct.service.js`, with no active replacement.
2. `NO_MAPPING`
3. `CATEGORY_MISMATCH`
4. `NORM_PRODUCT_INELIGIBLE`
5. `MEASUREMENT_MISSING`: no positive NW grams, or carat for diamond.
6. `NO_SLAB_MATCH`
7. `SLAB_AMBIGUOUS`

Slab matching uses the shared `normSlab.rules.js` boundary rule. Each row lists the active PCS norm products of its category, each with the slab its own measurement resolves to (`slab_resolution`). These are suggestions; nothing is mapped automatically.

**Scope queue.** It covers active showrooms trading on the business date. A slab with a positive `stock_norm_values` row and no scope gives `SCOPE_NOT_REVIEWED`, when its norm product is eligible: active, PCS and of a supported category. An existing scope is listed for `SCOPE_REVIEW_REQUIRED`, `SCOPE_SLAB_CHANGED`, `SCOPE_INACTIVE_WITH_OBLIGATIONS`, `NORM_PRODUCT_INELIGIBLE` or `NORM_MISSING`.

`SCOPE_SLAB_CHANGED` covers the drift that ordering refuses: the stored product, bounds, top flag or measurement unit differs from the slab (`scopeMatchesSlab`), or the stock category is no longer the product's canonical category (`STOCK_CATEGORY_MISMATCH`). Each row carries:
- the canonical category, and the measurement column fixed by OQ-09 (`NW`, or `Carat` for diamond);
- `outstanding_pcs`, which is null when there is no scope;
- `remap_targets`: active scopes of the same showroom, norm product and stock category that still match their slab. Another product's scope is never offered, because a remap never changes norm product.

**Legacy queue.** It covers obligation-holding orders with at least one line that has no commitment. A showroom filter still lists orders with no showroom, because they block matching scopes everywhere. `reviewable` is false, with `review_blocked_code`, whenever reconciliation would be refused:
- `LEGACY_ORDER_BRANCH_UNATTRIBUTED`: the order has no showroom.
- `BRANCH_UNMAPPED`: the showroom is inactive or missing.
- `BRANCH_NOT_TRADING`: the showroom has not started trading.

The row `code` stays `LEGACY_ORDER_BRANCH_UNATTRIBUTED` or `LEGACY_COMMITMENTS_UNRECONCILED`. W8-01 adds `LEGACY_COMMITMENTS_OUTSTANDING` (next section).

### W8-01: legacy commitment review (OQ-07)

`POST /api/vendors/orders/:id/commitments/review` (`approvalScope`; the service repeats the inventory-or-admin check and answers 403 `MAPPING_PERMISSION_REQUIRED` otherwise). It reconciles an existing order that holds pieces but no commitment, under owner decision OQ-07. Code: `backend/src/services/orderCapacity.service.js`: the dispositions and events at about lines 109-141, the line plans and `reviewLegacyOrderCommitments` at about lines 1140-1380, and the legacy queue at about lines 2110-2190. It runs under the capacity gate, and preview is the default.

**Inputs.**
- `reason`: required, and written to every audit event.
- `disposition`: the default for every line under review. One of `commit` (the pieces are still incoming, so the full original quantity becomes a commitment, even when already over norm), `represented_before_cutover` (a commercially completed order whose pieces the reviewer attests were in showroom stock before capacity tracking) or `not_capacity_relevant` (outside capacity).
- `lines`: `[{order_line_id, disposition}]` overrides for single lines. A line that is not on the order is 422 `LEGACY_LINE_UNKNOWN`, and a line that is already reconciled is `LEGACY_LINE_ALREADY_RECONCILED`.
- `attributed_branch_id`: the showroom of an order recorded without one. It is required until a reviewer has attributed one. An earlier attribution (event `legacy_order_branch_attributed`) is reused, so a later review does not ask again, and it is never changed: a different showroom is 422 `LEGACY_ORDER_BRANCH_CONFLICT`. `vendors.orders.branch_id` is never written. Owner decision U200 (b) lets the attribution name a showroom that has since closed, for history only: that order's lines lose `commit` and never get a commitment (`LEGACY_BRANCH_CLOSED_HISTORY_ONLY`).
- `evidence_date`: the date the pieces were confirmed in showroom stock. It is required when any line is represented (422 `LEGACY_EVIDENCE_DATE_REQUIRED`) and cannot be before the order date (422 `LEGACY_EVIDENCE_DATE_INVALID`).
- `apply` and `expected_fingerprint`: apply needs every line applicable (otherwise `LEGACY_DISPOSITION_BLOCKED`, listing the lines) and the unchanged preview fingerprint (otherwise `LEGACY_PREVIEW_CHANGED`). The fingerprint covers the dispositions, the showroom, the evidence date and each held commitment.

**Defaults.** Open orders still default to `commit`. A completed order has no default disposition, and neither does a history-only closed showroom. If a completed-order review sends none, every preview line carries `LEGACY_DISPOSITION_REQUIRED` and apply is refused. Committing a completed order's lines, or keeping them incoming, is always an explicit choice.

**Lines under review.** Lines holding no commitment and no recorded disposition, plus, on a completed order, legacy commitments with no starting stock (`baseline_stock_tag_ids IS NULL`) that still hold outstanding pieces (BUGB-06). No receipt can ever reflect those, so without a review they would hold allowance for ever.

**Preview.** The preview never throws for a line. It returns:
- `ready`: true when no line is blocked.
- `blocked[]`: each `{order_line_id, disposition, code, resolution_code}`.
- `allowed_dispositions` on every line: `commit` needs a reviewed scope and a positive quantity, `represented_before_cutover` needs a completed order, and `not_capacity_relevant` needs a line with no pieces norm.
- `summary`: `{lines, pcs}` per disposition. A held commitment counts its outstanding pieces.
- `reconciled_lines`, `retirable_lines` (baseline-less commitments of a completed order under review) and the `fingerprint`.
- Per-line records, in `lines[].records`:
  - `commitment`: apply inserts an `inventory.order_commitments` row with the full original quantity. A represented line gets `reflected_pcs = committed_pcs`, so nothing remains outstanding.
  - `audit_event`: the line is recorded by its `legacy_order_line_disposed` event alone.
  - `retired_commitment`: an existing baseline-less commitment that `represented_before_cutover` releases.
  - `existing_commitment`: a retirable commitment kept incoming by `commit`; nothing is written.

  Each line also carries its mapping, slab and scope ids, `committed_pcs`, `reflected_pcs`, `holds_commitment`, `commitment_id`, `cancelled_pcs` and `outstanding_pcs`. `resolution_code` says why a line has no reviewed scope to hold a commitment: `CAPACITY_SCOPE_NOT_REVIEWED`, or the line's own resolution code.

**New codes.**
- `LEGACY_DISPOSITION_REQUIRED`: the line has no disposition (a completed order, or a history-only closed showroom, sent none).
- `LEGACY_LINE_CATEGORY_UNKNOWN`: `not_capacity_relevant` was asked for a line whose category is not recognised. An unrecognised category may belong to any norm, so it is never outside capacity.
- `LEGACY_COMMITMENTS_OUTSTANDING`: the legacy queue row code when every line is reconciled but a completed order still holds outstanding pieces on baseline-less commitments.
- Also refused per line: `LEGACY_LINE_HAS_PIECES_NORM` (outside capacity asked for a line with a pieces norm, or anything but commit or represented for a retirable commitment) and `LEGACY_REPRESENTED_REQUIRES_COMPLETED`.

**The OQ-07 rule.** Only a category with no active PCS norm is outside capacity. A line that resolves to a slab, or whose recognised category has at least one active PCS (pieces) norm product, counts toward capacity even when its mapping, measurement or scope is missing: fix that and commit it, or, on a completed order, mark it represented.

**Retirement write.** `represented_before_cutover` on a retirable commitment runs one guarded update: `reflected_pcs = committed_pcs - cancelled_pcs`, only while the commitment is still baseline-less and its outstanding pieces equal the previewed figure (otherwise `LEGACY_PREVIEW_CHANGED`). That releases the commitment's allowance. The audit trail has:
- `legacy_order_line_disposed`, one event per disposition, listing `order_line_ids`. It carries the before state (`before.commitments[]`: committed, cancelled and reflected pieces before the review) and the after state (`disposition`, `evidence_date`, and `lines[]` with `retired_pcs` on each retired line). Every obligation check treats a listed line as reconciled (`legacyLineDisposedSql`).
- `legacy_order_commitments_reviewed`, one per applied review, with the summary and every recorded line.
- `legacy_order_branch_attributed`, on the first attribution only.

**Legacy queue.** `GET /capacity/review-queue?type=legacy` also lists completed orders whose baseline-less commitments still hold outstanding pieces. Each row adds `retirable_lines` and `retirable_pcs`, `represented_allowed` (completed orders only) and `needs_attribution`. The row `code` is `LEGACY_ORDER_BRANCH_UNATTRIBUTED`, `LEGACY_COMMITMENTS_UNRECONCILED` or `LEGACY_COMMITMENTS_OUTSTANDING`.

**Diagnostic.** `backend/scripts/check-stock-capacity.mjs` prints a `retirable_legacy_commitments` block, `{lines, pcs}`, per showroom and in the totals, next to `legacy_dispositions` (disposed lines and attributed orders). It is read-only; running it against production is an operator action.

### Scope commitment remap

`POST /capacity/scopes/:scopeId/remap` takes `{target_norm_slab_id?, reason, apply, expected_fingerprint, acknowledge_baseline_loss?}`. `remapScopeCommitments` runs these checks in order:
1. Refuses other roles with 403 `CAPACITY_REVIEW_PERMISSION_REQUIRED`. Locks the source scope under the capacity gate and authorizes its showroom through the active trading roster.
2. Reads the slab layout of the source slab's norm product, which must be an active PCS norm product (`NORM_PRODUCT_INELIGIBLE`). A commitment never changes norm product: a target slab of another product is `REMAP_NORM_PRODUCT_MISMATCH`, a missing one 404 `NORM_MISSING`, and the source's own slab 422 `REMAP_TARGET_SAME_SCOPE`.
3. **With `target_norm_slab_id`,** the target scope in the same showroom must exist, be active, match its slab (`scopeMatchesSlab`) and share the stock category (`CAPACITY_SCOPE_NOT_REVIEWED`, `CAPACITY_SCOPE_REVIEW_REQUIRED`, `STOCK_CATEGORY_MISMATCH`). Every line must fall in that slab, or `REMAP_LINE_OUTSIDE_TARGET_SLAB` lists each line outside it.
4. **Without a target,** each outstanding line (`committed_pcs > cancelled_pcs + reflected_pcs`) goes to the slab its snapshot measurement falls in (`measurementForLine`, `resolveSlab`). A line of the source's own slab stays. Any other line needs an active, matching reviewed scope of its slab in the same showroom and category. A split with lines on both sides therefore moves in one apply.
5. Any line that cannot be placed fails the whole remap with `REMAP_LINES_INELIGIBLE`, listing each line with its code (`REMAP_NORM_PRODUCT_MISMATCH`, `MEASUREMENT_UNAVAILABLE`, `NORM_MISSING`, `NORM_AMBIGUOUS`, `CAPACITY_SCOPE_NOT_REVIEWED`, `CAPACITY_SCOPE_REVIEW_REQUIRED` or `STOCK_CATEGORY_MISMATCH`). Nothing moves.
6. Refuses while a recorded, exception or verified receipt for those orders has unreflected pieces (`REMAP_RECEIPTS_UNRESOLVED`). `REMAP_NOTHING_OUTSTANDING` means the scope holds nothing. `REMAP_NOTHING_TO_MOVE` means every line already belongs to the source's slab, so review the scope instead.

**Starting-stock baselines stay honest.** The invariant: an outstanding commitment's baseline covers the reviewed interval of the scope it sits on, so a tag already in stock there is never counted as a new delivery. When a line moves, three cases apply:
- If the destination interval lies inside the old reviewed interval, with the same source bucket, the frozen baseline still covers it: `unchanged`.
- Otherwise the baseline is recomputed from the same certified snapshot. The publication event is located by `baseline_source_reference`, and the persisted rows must still match `baseline_snapshot_fingerprint`. The destination bucket's tags on that date are then added, including unmeasured tags that cannot be proven outside it: `extended`. A larger baseline only makes receipts stricter.
- If that snapshot can no longer be proven, for example after a certified same-day re-import rewrote today's rows, the baseline would be cleared: `unavailable`. Receipts would then report `RECEIPT_BASELINE_UNAVAILABLE` until the independent-evidence path (W8-02 / W10-01) exists.

A baseline is never cleared silently. The preview reports `requires_acknowledgement` and `baseline_loss {commitments, pcs}`. Apply without `acknowledge_baseline_loss: true` is 409 `REMAP_BASELINE_WOULD_BE_LOST` and writes nothing. The acknowledgement is part of the fingerprint, so the screen previews again when it is ticked.

**Preview and apply.** The preview returns:
- `outstanding_pcs` (moving) and `staying_pcs`;
- `targets[]`, each with `moving_pcs`, `outstanding_before` and `outstanding_after`, plus `target_scope_id` and the target totals when there is one destination;
- each commitment's `moves`, `to_scope_id`, `to_slab`, remaining pieces, measurement, baseline mode and tag counts.

Its fingerprint covers the product's slab layout, the source and destination scopes' identity and bounds, every line with both baselines, the blocked lines and the acknowledgement. Apply works as follows:
- It moves only the planned outstanding commitments, per source and destination: `UPDATE ... SET scope_id=destination WHERE scope_id=source AND id=ANY(...) AND committed_pcs>cancelled_pcs+reflected_pcs`. A row-count difference is `REMAP_PREVIEW_CHANGED`.
- It writes the baseline changes.
- It writes one `commitment_scope_remapped` event per source scope. `before_state` and `after_state` list each moved commitment with its scope, slab, remaining pieces and full baseline: `baseline_stock_tag_ids`, `baseline_source_reference` and `baseline_snapshot_fingerprint`. `after_state` adds `baseline_mode`, `target_scope_ids`, `fingerprint` and `acknowledge_baseline_loss`. The original baseline can always be rebuilt from the event.

Remapped pieces stay in incoming. A target now over norm reports over-norm exposure and blocks new quantity, as before.

**Scope re-review while commitments are outstanding.** `POST /capacity/scopes/review` used to refuse any scope holding commitments, so a parked scope with commitments could never be reviewed again. It is now allowed when all of these hold:
- the reviewed source bucket is unchanged: product column, product value ignoring case and surrounding spaces, measurement column and category;
- every commitment still belongs to the slab (otherwise `COMMITMENT_MAPPING_REVIEW` lists the lines, with `COMMITMENT_OUTSIDE_SLAB` for a line of another slab);
- no pending receipt exists (`SCOPE_REVIEW_RECEIPTS_UNRESOLVED`).

Baselines follow the new interval with the same three modes. A loss needs `acknowledge_baseline_loss: true`, otherwise it is 409 `SCOPE_REVIEW_BASELINE_WOULD_BE_LOST`. The `capacity_scope_reviewed` event then carries `commitments` with their full baselines before and after. Reviewed intervals of one source bucket still may not overlap (`SOURCE_SCOPE_OVERLAP`), so after a slab boundary moves, review the scope whose interval shrinks first.

### Norm slab and product changes with obligations (W1-04, W3-02): not unblocked yet

The remap above does **not** unblock `NORM_SLAB_HAS_OBLIGATIONS` or `NORM_PRODUCT_HAS_OBLIGATIONS`. Their "Remap those commitments" message has no working path today, so do not link those errors to the remap:
- `norm.service.js` refuses a slab create, update or delete that affects an active scope holding obligations (`parkSlabScopesTx`), and refuses overlapping slabs.
- Commitments land only on active scopes that match their slab. Before any slab change, every line therefore already belongs to its own slab, and no other slab can contain it.
- A slab restructure moved one slab at a time also passes through interim layouts where a line has no slab (a gap) or two slabs (an overlap).

W4-03 provides the capacity half of the integration. It is exercised by stub tests and by the real-SQL scenario, which runs the statements the norm service would run:
- `planSlabLayoutRemapTx(client, {productId, layout, acknowledgeBaselineLoss})` runs under the capacity gate. It plans every outstanding commitment of the product's scopes, in every showroom, against a **complete** proposed layout `[{id, min_weight, max_weight}]`, where a new slab has id 0. A destination must exist and not be inactive; it need not match its current slab, because the change parks it. The plan lists blocked lines, pending receipts, baseline losses and a fingerprint, and writes nothing.
- `applyCommitmentRemapPlanTx(client, {plan, actor, reason, expectedFingerprint})` applies that plan in the same transaction, with the audit and baseline rules above.
- Scope re-review with outstanding commitments, above, lets the parked scopes be reviewed again.

**Requested from the norm service owner** (`norm.service.js`, `StockNorms.jsx`; not owned by W4-03):
1. Save a norm product's whole slab layout in one gated transaction.
2. When affected scopes hold obligations, return `planSlabLayoutRemapTx`'s preview and fingerprint instead of 409 `NORM_SLAB_HAS_OBLIGATIONS`.
3. On save with the unchanged fingerprint (and the acknowledgement when a baseline is lost), call `applyCommitmentRemapPlanTx`, then save the slabs and park the affected scopes as today.
4. After that change ships, link the norm error or preview to `/vendors/capacity-review?tab=scopes&branch_id=<id>` for the re-reviews.

`NORM_PRODUCT_HAS_OBLIGATIONS` stays blocked by design. Moving commitments to another norm product would also re-map their vendor items, and `reviewVendorNormMapping` refuses that while obligations are outstanding. A rename or deactivation waits until the obligations drain through receipts or cancellation, unless the owner approves a cross-product remap.

### Capacity map for norm management

`readScopeCapacityMap(client, {branchIds, slabIds, now})` runs inside a caller-owned `REPEATABLE READ READ ONLY` transaction, with no gate and no row lock. It is consumed by W5-04.

It returns `{slab_id: {branch_id: {scope_id, health, state, norm, stock, commitments, commitments_complete, allowance, over_norm, blocked_code, blocked_message, matching_vendor_items}}}`. The decision order matches `getNormVendorOptionsTx`: roster, trading, norm product, norm (`NORM_MISSING` / `NORM_ZERO`), scope, slab match, category, source peers, `assertScopeObligationsTx`, then `currentScopeCapacity`.

Missing data is never zero:
- A blocked cell keeps `allowance` and `over_norm` null.
- `stock` is null unless verified.
- `commitments` and `commitments_complete` are null without a scope, because nothing was evaluated.
- For every existing scope the obligation checks run whatever blocked the cell earlier. A cell blocked by `NORM_MISSING`, `NORM_ZERO`, `CAPACITY_SCOPE_REVIEW_REQUIRED`, `STOCK_CATEGORY_MISMATCH` or a source conflict still reports `commitments_complete=false` in two cases: legacy orders are unreconciled, or commitments sit on a changed scope of the same source bucket.
- Obligations are evaluated once per showroom, not once per cell: two queries, plus the legacy line read when an unreconciled line exists.

`matching_vendor_items` counts vendor candidates with the same predicate as the norm vendor options.

Example: norm 100, stock 70, commitments 20 gives allowance 10 and over_norm 0 (`ready`). After a norm cut to 80 it gives allowance 0 and over_norm 10 (`exhausted`), and commitments stay 20.

### Capacity Review screen

`web/src/pages/vendors/CapacityReview.jsx` lives at `/vendors/capacity-review`, is gated by `VENDOR_APPROVAL_ROLES`, and has a Capacity Review entry in the Vendors sidebar for approvers.

**Ordering readiness section.** It uses shared KPI cards (showrooms that can order, blocked showrooms, reviewed mappings, orders with no showroom). A fixed-15 AppDataTable names each showroom's stock proof, fresh and active scopes, legacy orders and first blocking reason. Its expandable detail lists every code with its corrective action. Not-trading showrooms are listed apart.

**Review queue.** It has three keyboard-accessible tabs, each showing its total as in the approved design, and a showroom filter. It uses AppDataTable with server fixed-15 pagination and mobile cards, and each tab has its own loading, empty and error states. Actions open FormDrawer forms with the `isDirty` guard; there is no `window.confirm`. Each form posts to:
- mapping review: `/capacity/mappings/review`;
- scope review: `/capacity/scopes/review`, with the source product column picked from `GET /api/stock/columns`. When the server reports `SCOPE_REVIEW_BASELINE_WOULD_BE_LOST`, Save stays disabled until the loss is acknowledged with a checkbox;
- scope remap: "Move to" defaults to the slab each line's measurement falls in, or one reviewed slab of the same product. The preview shows each line's destination ("Stays on this scope" for lines of the scope's own slab). A lost starting stock must be acknowledged, which previews again, before apply sends the unchanged fingerprint;
- legacy reconciliation: preview, then apply with the unchanged fingerprint.

A scope row can offer both "Review scope" and "Remap commitments". A legacy order that cannot be reconciled shows its reason and a disabled action:
- no showroom: "No showroom on this order", action "Showroom needed";
- inactive showroom: "Showroom inactive";
- showroom not trading yet: "Not trading yet".

Deep links: `?tab=products|scopes|legacy&branch_id=<id>`.

### Manifest integration request for the stock source owner

`SP_StockReportsAllBranchsInHo` does not return a completeness manifest, so no showroom can reach **verified** completeness. Since W8-03 a showroom can still reach `ordering_enabled=true` on interim proof (owner decision OQ-08, below): readiness then reports `certification: 'interim'`, never verified. A showroom with neither shows `STOCK_COVERAGE_UNVERIFIED`. The manifest is still needed for verified completeness. The request to the MSSQL source owner:

1. Return a second recordset with one row per covered trading branch, in the `sunaar.stock.v1` shape above: `coverage_contract`, `branch_code`, `complete`, `snapshot_date`, `as_of`, `valid_until`, `source_reference`, `expected_distinct_tags`, `tag_column`, `branch_column` and `category_column`.
2. Establish `complete` and `expected_distinct_tags` independently of the returned tag rows. A linked branch that was unreachable must produce `complete=false` or no row, never a short row set.
3. Emit an explicit complete-zero row for a branch that truly has no stock.
4. Use one consistent source watermark (`as_of`) and an immutable `source_reference` per run. Set `valid_until` to the agreed freshness deadline.
5. Keep `branch_code` equal to the exact `core.branches.code`, including newly opened showrooms such as N18.

The application side is already implemented: `stockSourceCoverage.service.js` → `saveStockSnapshot` → `publishCapacitySnapshotTx`.

**Owner decision OQ-08: per-showroom interim completeness (W8-03, implemented).** Until the source owner adds the manifest, a showroom's own successful fetch lets it order, labelled as interim:
- **Contract.** Coverage contract `sunaar.stock.interim.v1`, policy `owner_interim_policy`, label 'Interim completeness', and a `source_reference` that starts with `interim-completeness:` (`interim-completeness:<date>:<showroom code>:sync-<sync log id>`). See `stockSnapshotProof.service.js` about lines 37-40. The proof state and certification read `interim`, never `verified` or `complete`, and a later verified `sunaar.stock.v1` manifest replaces it.
- **Who qualifies.** A trading showroom that presented no manifest and whose own rows are in this fetch. Exact category mapping is required, as for a manifest: otherwise the showroom is refused with `STOCK_CATEGORY_UNMAPPED`. A presented manifest that fails inspection is evidence against completeness and is never interim.
- **as_of and validity.** `as_of` is the start of the source attempt: `sourceStartedAt` from `reports.service.js` `stockAllBranches`, taken before the slow SP call, when it is supplied and valid (same India day, not in the future). Otherwise it is when the rows reached storage. The proof is valid until the end of that India day.
- **The latest fetch wins.** It replaces each returned showroom's rows for today, and trims each returned unmapped source code to this fetch's tags.
- **What keeps interim proof.** A showroom left out of the fetch, a failed fetch (`recordStockSourceFailure` lists it in `retained_branch_ids`) or an empty result keeps its interim proof for the rest of the day. A showroom with no rows and no earlier proof that day is revoked with `STOCK_BRANCH_NOT_FETCHED` and queued for heal.
- **sync_log keys.** The run's `inventory.sync_log.error` JSON carries the warning `STOCK_COMPLETENESS_INTERIM` with `interim_branch_ids` and `interim_policy`. When they apply it also carries `retained_branch_ids`, `replaced_rows` and `unmapped_rows_removed`. See `stockStorage.service.js` about lines 390-470 and 890-905.
- **Known double count.** A tag that moved between showrooms is counted twice only when a later fetch leaves out its old showroom. That showroom's earlier rows and interim proof stand until it is fetched again; `sameDayDuplicateTags` reports the tag.

### Verification

Backend tests run through `backend/test/run-tests.mjs` with the loopback environment contract. The `orderCapacity.test.js` stub-client cases cover:
- readiness without publication: `STOCK_COVERAGE_UNVERIFIED` for each trading showroom, with not-open showrooms excluded;
- certified, stale and unmapped readiness;
- 403 `CAPACITY_REVIEW_PERMISSION_REQUIRED` for branch-scoped roles, including remap, and 422 input errors before any connection;
- product queue ordering, pagination and suggestions;
- scope queue: remap targets limited to the same norm product, and unit or category drift classified as `SCOPE_SLAB_CHANGED`;
- legacy queue: `review_blocked_code` for no showroom, an inactive showroom and a not-yet-trading one, and 422 `LEGACY_ORDER_BRANCH_UNATTRIBUTED`;
- remap with a single target: preview, apply, a changed fingerprint, an out-of-slab line, another norm product, pending receipts and each baseline mode;
- remap with per-line destinations: a split with lines on both sides moves in one apply, `REMAP_NOTHING_TO_MOVE`, and a line without a usable destination;
- baseline loss: `REMAP_BASELINE_WOULD_BE_LOST`, the acknowledgement inside the fingerprint, and the audit event keeping the original tag array, source reference and fingerprint;
- `planSlabLayoutRemapTx` and `applyCommitmentRemapPlanTx`: a complete proposed layout, a new slab with no scope, an inactive destination and an invalid layout;
- scope re-review while commitments are outstanding: a source product change refused, a commitment of another slab refused, pending receipts, extended baselines, and a loss that needs acknowledgement;
- the capacity map at 100/70/20 and 80/70/20: a legacy-blocked cell, a `NORM_MISSING` cell still reporting `commitments_complete=false`, null completeness without a scope, and one obligation evaluation per showroom.

The same file holds a guarded real-SQL scenario (`CAPACITY_REVIEW_TEST_URL`, database `sunaar_capacity_review_test_*`). It covers:
- readiness before and after a synthetic certified manifest;
- a retired mapping shown as `MAPPING_RETIRED`. It runs the exact product-edit retirement statement and asserts that `vendorProduct.service.js` still contains it; `updateVendorProduct` itself is not called because it needs the vendor catalog schema;
- every product reason code, the scope queue and the legacy queue, including `BRANCH_NOT_TRADING`;
- the NULL-branch review;
- a per-line remap of a drifted scope, with an extended baseline and full-baseline audit;
- re-review of that scope while it holds commitments;
- a slab layout change done the way the requested norm integration would do it: plan, apply, save the slabs and park the scopes in one gated transaction, then shrink-first re-reviews;
- the capacity map.

`web/test/capacity-review.browser.mjs` runs with intercepted APIs at 360 and 1440.

Results on 2026-09-15 (review-fix round):
- **`orderCapacity.test.js`: 48 of 48 passed, no skips.** This run used a fresh empty `sunaar_capacity_review_test_w4_03d` loopback database, dropped afterwards. The first attempt on `_w4_03c`, also dropped, failed one real-SQL assertion. It had expected `COMMITMENT_MAPPING_REVIEW` for a source product change, but the reviewed peer scope correctly refuses first with `SOURCE_PRODUCT_SCOPE_CONFLICT`, and the test now expects that. Without the database the scenario skips: 47 passed, 1 skipped.
- **Related suites: 14 files, 148 passed, 0 failed, 4 skipped.** The skips are PostgreSQL suites without a database. The suites are `normValidation`, `orderCapacity.postgres`, `stockBranchCoverage.postgres`, `stockReceipt`, `stockStorageSource`, `vendorOrder.replacement`, `vendorOrderApproval`, `vendorOrderExport`, `vendorOrderPagination`, `vendorOrderPdf`, `vendorOrderSummary`, `vendorOrderValidation`, `whatIsSold.postgres` and `whatIsSold.service`. The runner guard recorded no blocked network or `.env` attempt.
- **Browser fixture: every flow passed at 360 and 1440.** There was no page error, no page or drawer horizontal overflow, and the mobile Save target was 44 px. The flows include tab totals, legacy rows blocked by showroom, and scope review with a baseline-loss acknowledgement. They also include remap preview, acknowledgement (previewed again) and apply with the acknowledged fingerprint. The fixture ran against a private Vite on port 5262 with `VITE_PROXY_TARGET` pointed at a dead loopback port; that Vite was then stopped.

These are fixture and local-SQL checks. They do not verify real stock completeness, live mappings or the upstream manifest, and nothing was deployed.

## OQ-11 (W9-06): advance orders and catalog quantity SKUs

Owner decision OQ-11 (sixth batch) settles four questions about orders that sit beside the norm capacity contract. The code is the record; line numbers are as of 19-Sep-2026.

### 1. Customer advance orders are outside incoming commitments C

A customer advance order is a customer reservation, not showroom replenishment. It never takes the capacity gate (`lockCapacityTx`), never calls `enforceOrderCapacityTx`, never writes `inventory.order_commitments` and never uses a showroom's replenishment allowance. A delivered piece counts in stock S only once it is an on-hand tag, and it is listed separately until then.

- `backend/src/services/fulfilment.service.js` header, lines 30-33 (the norm capacity note).
- The contract on `sendToVendor`, lines 387-398, which states that `reassignVendor` and `markDoneDirect` follow the same rule. `backend/test/fulfilmentDisposition.test.js` pins it.

### 2. A vendor catalog product is a quantity SKU

A catalog product's `stock_pcs` is used up by the open lines (`quantity − cancelled_qty`) of orders in `pending_approval`, `sent_to_vendor` and `confirmed_by_vendor`, across all showrooms, so the same pieces are never ordered twice. Draft carts hold nothing. Dispatched, completed, cancelled and rejected orders release their pieces. The catalog lists show `available_pcs = stock_pcs − open_order_pcs`, and an unknown count stays null, never 0.

- `backend/src/services/vendorProduct.service.js` lines 100-116: `VENDOR_AVAILABILITY_CONSUMING_STATUSES` (line 108) and `openOrderPcsSql` (line 112).
- `backend/src/services/vendorOrder.service.js` lines 395-449: `validateCatalogProductsTx` (line 407) runs under the capacity gate with the product rows `FOR SHARE`. It excludes the order being validated (`excludeOrderId`) and refuses a line larger than `stock_pcs − open pieces of other orders` with **409 `VENDOR_AVAILABILITY_EXHAUSTED`**. The details carry `stock_pcs`, `open_pcs`, `available_pcs` and `requested`. `openVendorAllocationsTx` (line 458) reads the open pieces.

### 3. A cancel after dispatch needs a disposition

Once the piece has left the vendor (`dispatched`, `received_at_ho`, `sent_to_showroom`: `POST_DISPATCH_CANCEL_STAGES`), a cancellation must say what happened to it: `returned_to_vendor`, `retained_at_ho` or `moved_to_showroom_stock` (`ADVANCE_CANCEL_DISPOSITIONS`). It also needs a reference of 3 to 200 characters. The decision is taken on the row read `FOR UPDATE`, so a stage that moved since the caller looked is judged as it is now. The row keeps the latest disposition. The history row keeps it with the Tag IDs of that send cycle.

- `backend/src/services/fulfilment.service.js` header lines 20-25, the constants at lines 68-82 (dispositions at 70, stages at 76, reference bounds at 81-82) and `cancel` at lines 779-830.
- **400 `CANCEL_DISPOSITION_REQUIRED`** (line 820): past dispatch, and no disposition was given.
- **400 `CANCEL_DISPOSITION_REFERENCE_REQUIRED`** (line 824): a disposition was given without its reference.
- **409 `CANCEL_DISPOSITION_NOT_APPLICABLE`** (line 814): a disposition or reference was sent for an order that has not left the vendor.
- 400 `CANCEL_DISPOSITION_INVALID` and `CANCEL_DISPOSITION_REFERENCE_INVALID` reject an unknown disposition or an out-of-range reference before any lock.

### 4. An admin may close an order outside the workflow only with a receipt reference

Only `super_admin` or `admin` may mark an advance order done outside the workflow, from any stage but `delivered`. The note must be at least 10 characters (**422 `MARK_DONE_NOTE_REQUIRED`**, checked before any connection; at most 1000). A missing receipt reference is **409 `MARK_DONE_RECEIPT_REFERENCE_REQUIRED`**, naming the stage the order is at. The close is recorded as a `direct_done` history event carrying the reference, the stage it left and that cycle's Tag IDs. The exception queue lists it as `advance_direct_done`.

- `backend/src/services/fulfilment.service.js` header lines 26-28, `MARK_DONE_NOTE_MIN_LENGTH` at line 80, and `markDoneDirect` at lines 843-912 (the `direct_done` history insert is at line 905).
- `backend/src/services/orderExceptions.service.js` line 107 (the `advance_direct_done` type) and line 391 (its query).
