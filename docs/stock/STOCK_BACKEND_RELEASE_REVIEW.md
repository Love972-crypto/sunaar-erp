# Backend stock release review — 11 September 2026

This is a release-content audit, not a deployment record. Baseline inspected: `e3b864e56c39bcbd0a850f76697570c43075d662` (`HEAD`). The remote revision, working tree, process entrypoint and installed schemas still need comparison with this baseline. No index, commit, remote process or business data was changed by this review.

**Do not copy the complete dirty backend or run a bare remote pull.** The current stock work is uncommitted, and several vendor files also contain earlier catalogue deletion, order-item removal, bulk-import and pagination changes. An extracted release must be reviewed and tested as its own artifact. Passing tests on the full current tree are not proof that an extracted subset is complete.

## Minimal coupled runtime manifest

Paths below are relative to the repository root. `Whole` means all present differences from the stated HEAD belong to this stock scope. `Extract` means include only the listed hunks, based on the actual remote baseline. No file in this table should be silently replaced over a different remote version.

| File | Selection | Reason / coupling |
|---|---|---|
| `backend/src/controllers/stock.controller.js` | Whole | Consolidated summary reads, canonical showroom rows/counts and coverage. |
| `backend/src/routes/stock.routes.js` | Whole | Adds `/operations-summary`; requires the two new operations modules below. |
| `backend/src/controllers/stockOperations.controller.js` | New whole file | Date validation/error envelope for daily movements. |
| `backend/src/services/stockOperations.service.js` | New whole file | Uses existing ledger/parity tables; preserves absent branches and incomplete source coverage. |
| `backend/src/services/ledgerStorage.service.js` | Whole; parent correction | Customer returns count only newly matched closing tags, with closing-snapshot category/weight/carat; duplicated or absent invoice returns do not inflate physical stock. Paired operations summary separately reports unmatched return tags. |
| `backend/src/services/insights.service.js` | Whole | Roster merge, date eligibility, null missing metrics, covered category-zero semantics, roster pagination/counts. |
| `backend/src/services/norm.service.js` | Whole | Shared successful schema initialization, latest-snapshot discovery, reliable grid coverage, admission locks on norm writes. Requires capacity helper even for norm editing. Includes final IST opening-date correction. |
| `backend/src/services/normOrderCapacity.service.js` | New whole file | Shared whole-basket PCS and gram/carat limits; exact product/slab matching; global admission lock; stale/missing/invalid inputs fail closed. |
| `backend/src/services/stockStorage.service.js` | Whole | Snapshot data, missing trading-showroom IDs, retry queue and failed audit commit together. |
| `backend/src/services/stockHealing.service.js` | Whole | Detects today's missing stock as well as historical gaps, using the business date. |
| `backend/src/cron/stockDaily.js` | Whole | Trading-roster coverage, errors enter retries, no pre-opening fetches. Existing server already starts this cron. |
| `backend/src/services/whatIsSold.service.js` | Whole | Acquires the same global lock before multi-branch replacement workflow locks. Must accompany order-service admission checks. |
| `backend/src/services/vendorStockReceipt.service.js` | New whole file | Full physical receipt verification and legacy showroom assignment; shares admission lock and requires existing order columns plus two receipt fields. |
| `backend/src/services/vendorOrder.service.js` | Extract | Capacity imports/helpers, mandatory admin branch, normalized positive integer/duplicate cart quantities, transactional catalogue reads, create/send/approve/replacement admission, current commitments, vendor-safe receipt evidence/history filtering. See exclusions below. |
| `backend/src/controllers/vendorOrder.controller.js` | Extract | Capacity/error payload, current commitments, receipt and assignment handlers/import. Exclude item-removal handler and item-PDF identity changes. |
| `backend/src/routes/vendorOrder.routes.js` | Extract | `/capacity`, `/current-commitments`, `/:id/verify-stock-receipt`, `/:id/assign-branch`. Exclude `/:id/remove-items`. |
| `backend/src/services/vendorProduct.service.js` | Extract | `productName`, exact normalized `p.name` predicate, `rangeMaxExclusive`, upper-bound operator, and `product_name`/`range_max_exclusive` forwarding in `listAllVendorProducts`. Ordinary catalogue upper bounds remain inclusive. |
| `backend/src/controllers/vendorProduct.controller.js` | Extract | `listAll` transport forwarding for exact product and slab bounds. Include the pagination foundation below if shipping the current stock-linked catalogue UI. |
| `backend/src/utils/pagination.js` | Small coupled foundation | Current `VendorProductReview` sends `layout=grid` and computed `perPage`. Its `catalogueProductPagination` opt-in limits grid pages to 15–30 and preserves fixed 15 for lists. Include the helper and the product controller import/listMine/listAll call replacements together; do not copy unrelated vendor features to obtain this helper. |

The stock/norm/order runtime therefore needs 18 stock/ledger modules plus the small pagination foundation when paired with the current catalogue UI. The five `Extract` vendor files must not be copied wholesale merely because their filenames appear here.

## Schema and diagnostic artifacts

| File / object | Action |
|---|---|
| `backend/db/vendors-schema.sql` | The only diff adds nullable `vendors.orders.stock_receipt_verified_at TIMESTAMPTZ` and `stock_receipt_evidence JSONB`. Preserve this canonical definition in the release. Both columns were already verified in the shared database by the parent task; check target database identity and columns before deciding whether any DDL is needed. |
| `backend/scripts/check-heal-detectors.mjs` | Include as a read-only release diagnostic. Its stock detector now includes the current IST date and matches repaired service bounds. |
| `backend/db/migrate.js` | Exclude current diff: it only registers unrelated AI chat schema. `vendors-schema.sql` is already registered in HEAD. A full schema rerun is unnecessary for two columns and can run unrelated setup. |

This task adds no new table or dependency. If the target lacks one of the existing prerequisite tables below, stop and reconcile its baseline/schema rather than silently creating a new business table during release.

## Mixed changes that must stay outside the extracted stock release

| File(s) | Earlier or unrelated changes in the current working tree |
|---|---|
| `vendorProduct.service.js` | Product deletion capability/counts, cancellation-to-soft-delete conversion, vendor/staff bulk deletion, withdrawal validation/locking, deletion event privacy, delete history, bulk-import savepoints/history/logging, staff catalogue sort map. These are separate features. Keep only norm-filter hunks for the stock release. |
| `vendorProduct.controller.js` | Vendor reason/actor changes, bulk deletion handler, import actor and deletion-capability actor forwarding. Exclude these with the deletion/import service changes. Pagination opt-in is the explicitly identified current-UI foundation. |
| `backend/src/routes/vendorProduct.routes.js` | Current diff only adds vendor `/delete-bulk`. No norm-route change is needed here. Exclude the diff. |
| `vendorOrder.service.js` | `ITEM_REMOVAL_STATUSES`, `canRemoveOrderItems`, lossless removal archive/parser, `removeOrderItems`, `can_remove_items`, removal display projection in timeline. Exclude the removal feature. In `getOrderTimeline`, retain receipt/assignment redaction but remove only the unrelated removal projection. |
| `vendorOrder.controller.js`, `vendorOrder.routes.js` | Removal handler/route and stable item-ID PDF changes belong to order-item removal. Exclude them. |
| `backend/src/services/bulkImport.service.js` | CSV `includeHeader`, `strictText`, typed numeric/formula handling belongs to other reports. The stock vendor controller imports existing `parseSheet`; HEAD already supplies it. No new CSV export helper is required by this backend scope. |
| `backend/server.js` | All current differences mount AI routes, suppress AI request logging and start AI conversation cleanup. Existing HEAD already mounts stock/vendor routes and starts stock/stock-heal jobs under its cron leader lock. Exclude AI server changes. |
| `backend/.env.example`, AI files, CRM/sales controllers/routes/services | Unrelated AI, customer/CRM and sales-expansion work. Exclude. Do not ship `.env`, credentials, uploads, or local logs as release content. |

Do not delete unrelated work from this workspace to prepare the release. Build an isolated artifact from the verified baseline and selected patches. If the remote already has one of the earlier vendor features, preserve it and apply the stock hunks on top; this manifest is not authorization to downgrade remote behavior.

## Existing foundations to verify on the remote

- `backend/src/services/branchRoster.service.js` exports `rosterFor`, `coveredOn`, `coverageFor`; `core.v_active_branches` exposes active branches and `active_since`. The view definition is in `backend/db/migrations/2026_08_19_branch_roster.sql`. The underlying activity tables and branch opening fields must exist.
- `backend/src/config/db.js` sets schema search path including `core`, `inventory`, `vendors`, `analytics`, `sales`. Most old app DML is intentionally unqualified. Do not change the remote connection/search path through this release.
- `inventory.stock_snapshots`, `inventory.branch_day_sync`, `inventory.branch_heal_queue`, `inventory.sync_log` and their existing keys/columns must exist. Parity/queue definitions are in `backend/db/migrations/2026_05_28_inventory_parity.sql`. Missing-branch queue insertion now participates in the snapshot transaction; absent queue schema or permissions will roll the snapshot back rather than falsely report success.
- Existing `inventory.stock_norm_products`, `stock_norm_slabs`, `stock_norm_values`, category/MFG norm tables, `norm_type`, `avg_weight` and the existing compatibility migration flag/table must be present or already covered by the established installation. `norm.service` retains pre-existing compatibility DDL, index rebuilding and one-time backfill; this release shares that work once per process and retries failures. It does not introduce those tables. First reads may still require existing DDL privileges and can encounter locks.
- `vendors.orders` already needs branch/order-type/submitted/sent fields; `vendors.order_items` needs immutable product/category/net/gross/carat snapshots; `vendors.order_status_history` retains receipts/assignment audit. See existing `vendors-schema.sql`. Capacity uses `to_jsonb(o)` for the receipt field and remains conservative before the additive fields exist; receipt verification itself needs both fields.
- `analytics.daily_stock_ledger`, `analytics.ledger_branch_day_sync` and `analytics.tag_movement_events` must exist with their existing metrics/parity/tag-event columns. Definitions: `backend/db/analytics-schema.sql` / `backend/db/migrations/2026_05_28_analytics_ledger.sql`. Operations summary also requires opening and closing inventory parity rows; its unmatched-return diagnostic compares existing negative-quantity `sales.transactions` tags with matched return events. It does not invent missing movements.
- Stable existing JS dependencies include `reports.service.js` → `stockStorage.service.js`, `stockHealing.js` → `stockHealing.service.js`, `masterProductNames.service.js`, `salesStorage.service.js`, `vendorOrderSummary.service.js`, `vendorOrderPdf.service.js`, auth middleware, image pipeline and event bus. The relevant exports exist at the inspected HEAD. The stock patch does not need their current unrelated sibling changes.
- Existing `backend/package.json` / lockfile are unchanged. No package install/update is part of this patch. Verify the target has its baseline dependencies; do not silently update versions.

## Activation hazards and verification boundary

1. Deploy the coupled capacity helper, norm mutation locks and every increasing order path together. `norm.service` lazily imports the helper while the helper statically imports norm column detectors; neither starts schema work merely on import. Omitting either file breaks reads/writes. Omitting What Is Sold allows old replacement behavior/lock ordering.
2. All order-writing API workers connected to this database must use the guarded implementation. Old workers do not participate in the new admission lock; mixed-version traffic can bypass a new worker's checks. Replace workers as one coordinated backend activation, preserving the existing designated cron leader instead of starting competing jobs.
3. Existing `server.js` honors `DISABLE_CRONS`, `DISABLE_STOCK_HEAL_CRON`, and the existing advisory leader lock. A successful local API restart does not update the remote lock owner. Inspect actual PM2 script/cwd/revision and the designated leader; do not force-unlock an apparently idle dedicated leader session.
4. Pair the backend with the stock-linked catalogue/cart UI: admin orders now require showroom selection; missing norm/current snapshot blocks; capacity is a whole-basket response; send errors carry the current allowance. An old UI may be safely rejected but does not provide the completed workflow.
5. Completed orders stay reserved until validated receipt. The evidence release checks use tags across all branches/history; legacy matching branchless commitments block only affected products. Do not auto-mark legacy orders received to clear release checks.
6. Final correction in this review: PostgreSQL `Date` values for `active_since` now format in IST inside norm coverage. Previously tomorrow's IST midnight could classify a future opening as today because its UTC date is the prior day.
7. N18 source recovery is separate from code activation. The repaired pipeline must expose a failed partial audit and queued current-day retry when the source still omits N18; it must not report complete coverage. Source connectivity alone does not prove source stock inclusion.

After extraction, inspect imports/export compatibility and the selected diff, then run the meaningful stock/norm/capacity/receipt/healer/What Is Sold tests on that artifact. Include `backend/test/helpers/normCapacityFixture.js` when copying modified vendor-order tests. Current vendor deletion/removal/sort tests exercise intentionally excluded features; keep them with their own feature if excluded from the release. Current product-pagination tests include the grid foundation and should run if that foundation is included. No test should send a real order or vendor notification for release verification.

Previously recorded full-tree evidence: 211 backend tests passed, no skips/failures; final capacity suite 17/17 passed. These counts overlap. This review reran only the concrete changed date-boundary suite: `node --test test/normSnapshotCoverage.test.js` from `backend`, **5/5 passed**, including opening day and the prior-day UTC edge. No broad tests were redundantly rerun. These results do not replace checks on a newly constructed release artifact.

Live service timings already recorded: overview branches 314ms, category showrooms 144ms, overview insights 400ms, category insights 331ms; all ten roster rows retained, seven covered, one missing and two not trading. After remote activation verify authenticated read endpoints, report coverage, norm/catalogue filters, current commitments, health and actual cron ownership. Do not submit a real order just to smoke-test capacity.

## Working-source fingerprints

The SHA-256 values below describe current local file bytes at audit time, **not hashes of an extracted release**. Mixed-file hashes include the excluded hunks and must never be treated as approved deployment content. Recompute hashes for the final artifact and compare its manifest during activation. Git may normalize CRLF/LF when an artifact is constructed.

An isolated HEAD-based candidate now exists at `C:\Users\samir\AppData\Local\Temp\sunaar-stock-release-20260911-114426\tree`. Its parent directory contains `stock-backend.patch`, `release-manifest.json`, test reports and `CANDIDATE_REVIEW.md`. The final extracted artifact includes the matched-return ledger correction and unmatched-return report fields:42 changed artifacts, including19 runtime modules. It has175 distinct tests validated passing, no failures and no unresolved skips. Three initially skipped PostgreSQL checks passed in a later10/10 targeted run using DOTENV_CONFIG_PATH to the original .env; credentials were not copied, fixtures rolled back, and the healer fixture was READ ONLY. The final ledger/operations refresh passed13/13 affected tests. Syntax/import checks and final patch application checks passed. Remote baseline/process remain unverified; no deployment, restart, commit or push was performed. The candidate manifest contains final selected-file hashes; the historical full-working-source fingerprints below are not the release hashes.

Captured: 2026-09-11 11:43:18 +05:30  | File | SHA-256 | |---|---|
| backend/src/controllers/stock.controller.js | 3434f64e0bf30d17e6fe6e60a70e91150598e46646c228d10a0f7fb88c447186 |
| backend/src/routes/stock.routes.js | 905ea89cc78333c369376b0903dc42a6d28130a35839e98c8eec4528133d7b31 |
| backend/src/controllers/stockOperations.controller.js | 1bf4e2a7cd3014da596b3db317ee2a5157b52c4afc9ba94b49073f2cc6c045b2 |
| backend/src/services/stockOperations.service.js | 8451a08ffd506f0376da7126a129977dba2c3616f65c22a422d6f75c571806c0 |
| backend/src/services/insights.service.js | ce5e82d442ad2d0083dd8412b30a8770fc74bac8bd5e630fb6eb7359a953dce8 |
| backend/src/services/norm.service.js | 963df8794a353edf6552daadf864e9b3f4424e180bd4e9b673d1999c39c01f20 |
| backend/src/services/normOrderCapacity.service.js | 9fe7001d269a0143eacd5dc75fbaccd4baea342acc7223d57dab71f8d76b1be5 |
| backend/src/services/stockStorage.service.js | f2d7378171d28b17a4927065431d4b3e9aeeca5f069118c8d01addce74c237a5 |
| backend/src/services/stockHealing.service.js | 037c107229232d47729ba646a6c9aa4ad6f9f059e7f94dfc600107e797c69941 |
| backend/src/cron/stockDaily.js | c3e24e0b924155ae7b284f06f071f79e8e02f3736a7014f0cf6eb6401da77068 |
| backend/src/services/whatIsSold.service.js | 9d096014af65dfe97683bda0c5f0c284b300295b610d9ce46f38021152c661e1 |
| backend/src/services/vendorStockReceipt.service.js | b71e0e69afffca168f6860c459e27e040fef30e92ac291528ab02c1955813cea |
| backend/src/services/vendorOrder.service.js | a6e813f5ebbef3150896bd5dfde2cd0eb14f9d421a913441ff36dc28ba937b2b |
| backend/src/controllers/vendorOrder.controller.js | 5e26f087b2f9e151eaf5b3df08a97b886343c165a8a04ab1be5c123693c40bc7 |
| backend/src/routes/vendorOrder.routes.js | 6487764703bc2f905b24d7e67afbe31c2cc61fd05a29442043700cc1c5633440 |
| backend/src/services/vendorProduct.service.js | 4bdd3325871d1101aa3b62d9abdac6799bd06f135904f964b777b7dbb7a7db1e |
| backend/src/controllers/vendorProduct.controller.js | c223941d56fe179d4c23b365adf525f19805c11afe4449c77bb3c9392868053f |
| backend/src/utils/pagination.js | 210bb680f52dc2731de541c4af117a0cfeae8218fc8f9b81da0b2072389ca59d |
| backend/db/vendors-schema.sql | 5296664d46e949f81bc71340d0ed0bd543e2f5960d7902b3c2ff33e1f278fb7a |
| backend/scripts/check-heal-detectors.mjs | 6efec1e42248eecbf597a761b10cb8bbc2d5214086a345575a2cb159106d089c |
| backend/test/normSnapshotCoverage.test.js | 9d747817ad9f0b2c7d7a02f3ae885208111b851c219a2c56a3ec105637056692 |
