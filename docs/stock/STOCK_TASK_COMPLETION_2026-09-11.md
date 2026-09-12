# Task Completion Report — stock, norms and ordering

**Status: the regular local API and stock screens are active and verified; remote scheduled-job activation and the N18 source gap remain pending.**

Regular local app: [Stock Dashboard](http://127.0.0.1:5173/stock/dashboard), backed by port 5000. The user restarted it at 11:27:56 IST on 11 September; the new process is PID 57596 and its health check succeeds. The separate [review preview](http://127.0.0.1:5174/stock/dashboard) remains on API port 5001 with background jobs disabled. Both nullable receipt-verification columns exist in the shared `vendors.orders` table.

## Status per checklist item

| Status | Deliverable | Implementation |
|---|---|---|
| DONE | Audit the actual stock/norm/order data flow and the referenced UI requirements | [Business workflow and initial findings](<D:/Apps/Sunaar The Jeweller ERP/docs/stock/STOCK_WORKFLOW_AND_REPORTS.md>) |
| DONE | Fix repeated norm schema initialization/history discovery and isolate independent stock loading states | [norm.service.js](<D:/Apps/Sunaar The Jeweller ERP/backend/src/services/norm.service.js>), [StockDashboard.jsx](<D:/Apps/Sunaar The Jeweller ERP/web/src/pages/stock/StockDashboard.jsx>), [StockCategory.jsx](<D:/Apps/Sunaar The Jeweller ERP/web/src/pages/stock/StockCategory.jsx>) |
| DONE | Open exact vendor product/slab matches from norm and shortage quantities | [stockNormProcurement.js](<D:/Apps/Sunaar The Jeweller ERP/web/src/utils/stockNormProcurement.js>), [VendorProductReview.jsx](<D:/Apps/Sunaar The Jeweller ERP/web/src/pages/vendors/VendorProductReview.jsx>), [vendorProduct.service.js](<D:/Apps/Sunaar The Jeweller ERP/backend/src/services/vendorProduct.service.js>) |
| DONE | Enforce shared piece and weight/carat budgets for every ordering role, with concurrency and approval checks | [normOrderCapacity.service.js](<D:/Apps/Sunaar The Jeweller ERP/backend/src/services/normOrderCapacity.service.js>), [vendorOrder.service.js](<D:/Apps/Sunaar The Jeweller ERP/backend/src/services/vendorOrder.service.js>), [whatIsSold.service.js](<D:/Apps/Sunaar The Jeweller ERP/backend/src/services/whatIsSold.service.js>) |
| DONE | Keep completed orders reserved until full physical receipt evidence is verified; reconcile legacy branchless orders | [vendorStockReceipt.service.js](<D:/Apps/Sunaar The Jeweller ERP/backend/src/services/vendorStockReceipt.service.js>), [OrderStockReconciliation.jsx](<D:/Apps/Sunaar The Jeweller ERP/web/src/components/vendor/OrderStockReconciliation.jsx>), [vendors-schema.sql](<D:/Apps/Sunaar The Jeweller ERP/backend/db/vendors-schema.sql>) |
| DONE | Preserve all registered showrooms, distinguish missing stock from zero, and respect opening dates | [branch-aware insights](<D:/Apps/Sunaar The Jeweller ERP/backend/src/services/insights.service.js>), [stock summary](<D:/Apps/Sunaar The Jeweller ERP/backend/src/controllers/stock.controller.js>), [StockNorms.jsx](<D:/Apps/Sunaar The Jeweller ERP/web/src/pages/stock/StockNorms.jsx>), [StockCategoryNorms.jsx](<D:/Apps/Sunaar The Jeweller ERP/web/src/pages/stock/StockCategoryNorms.jsx>) |
| DONE | Detect today's missing showroom stock, persist missing branch IDs with a failed audit/retry, and exclude pre-opening/not-trading branches | [stockDaily.js](<D:/Apps/Sunaar The Jeweller ERP/backend/src/cron/stockDaily.js>), [stockHealing.service.js](<D:/Apps/Sunaar The Jeweller ERP/backend/src/services/stockHealing.service.js>), [persisted gap audit and retry](<D:/Apps/Sunaar The Jeweller ERP/backend/src/services/stockStorage.service.js>) |
| DONE | Provide daily movements, showroom breakdown, current commitments and CSV reports | [stockOperations.service.js](<D:/Apps/Sunaar The Jeweller ERP/backend/src/services/stockOperations.service.js>), [StockMovementSummary.jsx](<D:/Apps/Sunaar The Jeweller ERP/web/src/pages/stock/components/StockMovementSummary.jsx>), [StockOrderSummary.jsx](<D:/Apps/Sunaar The Jeweller ERP/web/src/pages/stock/components/StockOrderSummary.jsx>) |
| DONE | Verify responsive controls, empty/error/loading states, checkout retry, receipt validation and build | [Stock browser checks](<D:/Apps/Sunaar The Jeweller ERP/web/test/stockWorkspace.browser.cjs>), [category checks](<D:/Apps/Sunaar The Jeweller ERP/web/test/stockCategory.browser.cjs>), [checkout checks](<D:/Apps/Sunaar The Jeweller ERP/web/test/vendorNormOrder.browser.cjs>), [receipt checks](<D:/Apps/Sunaar The Jeweller ERP/web/test/vendorStockReceipt.browser.cjs>) |
| DONE | Activate the new code in the regular local API | The user restarted [server.js](<D:/Apps/Sunaar The Jeweller ERP/backend/server.js>); PID 57596 serves port 5000. Health, dashboard, daily movements and current commitments were verified through the regular port-5173 app using the existing signed-in session. |
| PENDING | Activate the repaired scheduled jobs on the designated remote cron owner | The advisory-lock owner is a separate deployment connected since 7 September. Local startup correctly avoids duplicate jobs. A reviewed release and verification of the remote PM2 application/revision are still required; see the activation evidence below. |
| PENDING | Recover N18's missing current-day stock | The source still omits N18. Current connection testing does not establish the reason; source procedure inspection remains unavailable. Do not present the seven covered trading showrooms as complete house stock. |

**Completion score: 10 / 12. Phase status: local activation verified; remote jobs and N18 recovery pending.** This is not a claim that the remote deployment has been updated or that all showroom stock has been recovered.

## Confirmed business rules

- Maximum new order = norm minus actual showroom stock minus pending/sent/confirmed/unverified-completed commitments. Norm 100 − stock 70 − open orders 20 allows at most 10 new pieces.
- The product's aggregate gram/carat budget can reduce that allowance further. Whole-basket checks prevent multiple products/vendors from spending the same capacity.
- Missing norms or stale/missing stock block admission. All increasing commitment paths recheck on the server; no Admin/Super Admin exemption.
- Existing approval permissions are preserved. Failed send retries reuse the created draft when the basket is unchanged.
- Verified receipt requires matching current stock tags for every ordered piece. Duplicate/reused/old/transferred tags cannot release the commitment twice.
- No new npm package or permanent table was introduced. Two nullable columns were added to the existing `vendors.orders` table. Existing unrelated workspace changes were preserved.

## Performance evidence

These are measured query/service timings against the available database, not whole-page timing guarantees:

| Read | Before / after observation |
|---|---|
| Product discovery | Full-history scan about 2,844ms → latest-snapshot scan about 95ms |
| Stock summary | About 1,530ms → 179–309ms after consolidated/parallel reads |
| Overview branch list | 314ms; all 10 registered showrooms retained |
| Category showroom list | 144ms; measured zero differs from absent snapshot |
| Overview / category insights | 400ms / 331ms |
| Current commitments | 224ms in the recorded read-only check |

## Verification

- Backend stock/norm/vendor/What Is Sold suite: **211 passed, zero failures, zero skips**, run from the backend directory. This includes PostgreSQL fixtures, which roll back their test data, plus read-only coverage checks.
- Final capacity regression suite after the zero-weight guard: **17 passed** (overlaps the broad suite; not an additional count).
- Norm link/boundary utilities: **7 passed**.
- Stock overview/product norms/category norms/cart browser check: **25 checks passed**, including all seven widths, absent snapshot, empty/error/slow states, independent reports, exact catalogue filters and missing-data CSV output.
- Post-restart verification exposed a Gold category route mismatch: the API's canonical `gold-plain` key fell back to Other Stock. [StockDashboard.jsx](<D:/Apps/Sunaar The Jeweller ERP/web/src/pages/stock/StockDashboard.jsx:86>) now recognizes it. The fixture uses the actual API key; all 25 browser checks passed again, including 14 added Gold-link/date assertions across seven widths. The signed-in regular app also showed `/stock/gold-plain?date=2026-09-11` after the fix.
- Category dashboard: **22 viewport/state checks passed**, plus slow date-change independence, retry and stale-background warning. The shared initial branded loader from the UI task remains the owner of first-route loading.
- Receipt browser checks: all seven widths plus duplicate-tag rejection, server conflict, retry and legacy showroom assignment.
- Checkout browser checks: Super Admin, Manager and Floor Manager; direct versus approval flow, no-capacity block and one-draft retry.
- Production frontend build passed.
- Scoped premium UI static audit found no source-level finding. It reports two existing documentation-format findings: it expects a literal root `DESIGN.md` and its exact Canonical UI Map column headings. This repository explicitly maintains the equivalent design documents under `docs/design-system`; those authoritative documents were followed.

Operational lists retain the fixed-15 attached footer. Added interactions use shared controls; the responsive checks cover **360, 390, 430, 768, 1024, 1280 and 1440px**. Synthetic browser tests intercept API calls and do not create real orders or send vendor messages.

## Activation evidence after the user's restart

- The regular Vite process uses `web/.env.local`'s `http://localhost:5000` proxy. The newly started backend's `/api/health` returns HTTP 200.
- A real signed-in browser session on port 5173 rendered 28,344 stock pieces, all 10 registered showroom rows, the daily movement report, and current commitments. At that read, commitments were 270 orders / 8,491 pieces; these live counts can change. No real order was submitted for verification.
- PostgreSQL's cron lock belongs to a session opened on 7 September from a different network address. Both local API processes started on 11 September; neither owns that session. An idle dedicated advisory-lock connection is expected and is not evidence of a dead leader. No lock was forced open or session terminated.
- The current N18 snapshot is absent and its current-day heal queue is empty. Local API startup does not activate its cron fixes while the remote deployment owns leadership.
- Existing deployment documentation names `/opt/sunaar-erp` and PM2 application `sunaar-erp-api`. The actual remote working directory/revision remains unverified. Today's coupled stock/norm/vendor fixes are local working-tree changes, so a bare remote `git pull` would not deliver them. Prepare a reviewed release, verify the target's script/cwd/revision, then activate the designated existing leader. Confirm either complete trading-showroom coverage or a failed partial sync audit containing missing branch IDs/codes and a queued retry. The two receipt columns are already present; a broad schema rerun is unnecessary.

## Data still needing investigation

N18 is trading and had stock through 10 September, but repeated current imports contain seven showrooms and omit N18. No unresolved/null branch code explains the omission. The repaired detector identifies today's N18 gap; it will run after activation on the designated remote cron owner. The upstream cause remains unverified because the available MSSQL login cannot inspect procedure definitions/catalog metadata.

A subsequent read-only linked-server check found seven configured links. The unique link whose modification timestamp matches the documented N18 setup timestamp passed `sys.sp_testlinkedserver` in **793ms**. The roster does not label that link as N18, so this identification is inferred from the timestamp. The result confirms connectivity at the time of the check; it does not distinguish an earlier outage from source procedure filtering or missing source inventory. No source stock procedure or data-changing operation was run for this diagnostic.

The movement report also exposes **341 unmatched exits**, **17 unmatched sales** and a **−1 pc reconciliation difference** for the reviewed trading day. These are shown for investigation. No receipt, transfer, loss or sale was invented to make the report balance.

## Reproduce and review

1. Open the working review URL above and sign in with the existing account.
2. Open Gold/Diamond/PJWS norms, select a product and click its norm or shortage. Verify the product, slab, showroom and return link in the catalogue.
3. Add matching pieces and check the cart's stock/open-order/gram-or-carat allowance. Do not submit a real order solely to test the screen.
4. Review Daily Stock Summary, expand showroom movements, and download the two CSV reports.
5. Resize through the seven listed widths. Use the mobile filter drawers, branch expanders and attached pagination.
6. From `D:\Apps\Sunaar The Jeweller ERP\web`, run `npm run build` and `node test/stockWorkspace.browser.cjs` while local Vite is available.
7. From the backend directory, run the relevant files with `node --test test/normOrderCapacity.test.js test/vendorOrderCapacityIntegration.test.js test/vendorStockReceipt.test.js test/stockOperations.test.js test/stockHealingCoverage.test.js`.
8. The regular local backend restart is complete. After the designated remote cron owner receives the reviewed release, confirm its health, cron leadership, current-day stock coverage and missing-stock queue. The isolated review does not run background jobs.
