# Stock planning, norms and daily review

This workflow follows the existing Sunaar ERP permissions and the Pearl/platinum UI direction recorded in **Improve ERP UI UX**. Stock pages use the shared controls and Oswald typography.

## Before placing an order

1. Open **Stock → Stock Dashboard**. Check the snapshot date and showroom coverage. A registered showroom without stock data stays visible as **No data** or **Not trading yet**.
2. Review **Daily Stock Summary** for arrivals, returns, opening-stock sales, transfers, unmatched exits and closing stock. Snapshot D closes trading day D−1.
3. Review **Current Order Commitments**. This is the current order position even when a historical stock date is selected.
4. Open the relevant Gold, Diamond or PJWS norm page. Check stock above the norm in other showrooms before buying more pieces. Use the category dashboard's below/above-norm reports and ageing lists to review transfer opportunities.
5. Click a norm quantity or shortage to open approved vendor products for the selected showroom, exact product and weight/carat slab. Clicking actual stock continues to open physical stock tags.
6. Review the cart's live allowance and submit using the existing approval flow.

## Maximum order quantity

**Available slab pieces = max(0, norm pieces − actual showroom stock − committed order pieces).**

Example: norm **100**, stock **70**, pending/sent orders **20** → at most **10 new pieces**. The limit applies to **all ordering roles**, including Admin and Super Admin.

All selected items sharing a product/slab compete for the same allowance. Selecting the same type from different vendors does not multiply the limit. The server checks again during submission and approval. Concurrent submissions share a transaction lock, and norm edits use the same lock.

The category norm page's product weight/carat target also applies. Its target is the sum of **slab norm pieces × configured slab average weight/carat**. Actual stock and open orders consume that target. The tighter of the slab piece limit and remaining product weight/carat limit wins. A manual category value hidden by the existing automatic norm calculation is not substituted for the target displayed to the user.

Gold/PJWS use net weight in grams; Diamond uses diamond carats. Gross weight remains product information and does not silently replace net weight. Adjacent slabs use an exclusive upper boundary, except the final slab and exact-point slabs. MFG labels cannot be matched to vendor uploads because the catalogue does not store MFG; the UI discloses that limitation.

Orders are blocked when matching stock/open-order weights are missing or zero, the relevant norm is missing, today's showroom stock is missing/stale, product weights are invalid, slabs are ambiguous, or matching legacy commitments have no assigned showroom. An explicit zero norm allows zero new pieces.

## Which orders consume the limit?

| Order stage | Reserves norm capacity | Next action |
|---|---|---|
| Draft cart | No | Review and submit; allowance is checked again |
| Pending approval | Yes | Head office reviews |
| Sent to vendor | Yes | Await vendor confirmation |
| Vendor confirmed | Yes | Await receipt/completion |
| Completed, receipt unverified | Yes | Verify the actual received stock tags |
| Completed, receipt verified | No order commitment | Received pieces remain in actual stock |
| Rejected or cancelled | No | Review the reason before reordering |

Managers, Branch Managers and Floor Managers submit for approval. Admin, Super Admin and Inventory retain the existing direct-send/approval permissions. Norm editing permissions are unchanged.

## Verify a received order

On the completed order, an authorised Inventory/Admin user can open **Verify stock receipt** and enter one physical stock tag for each ordered piece. Verification requires every item together; partial receipt release is not supported.

The server checks today's receiving-showroom snapshot, product, category, net weight and diamond carat where applicable. Tags must be unique, first recorded after the order was sent, and not already used to verify another order in any showroom. A transfer of an old tag cannot prove a new vendor receipt. Failed verification keeps the commitment reserved.

For legacy orders without a showroom, Admin/Super Admin can **Assign order showroom**, with a required reason recorded in the order history. Assignment is not a general reassignment facility.

## Read the reports correctly

**Daily Stock Summary** includes only showrooms with matching ledger coverage and both source snapshots. Expand **View showroom movements** for the branch breakdown, including missing and not-yet-trading showrooms. Its CSV includes the house movements and showroom rows.

The stock equation is:

`Opening + arrivals + customer returns + transfer in − opening-stock sales − transfer out − unmatched exits = expected closing`

The reconciliation difference is actual closing minus expected closing. Same-day arrivals sold and unmatched sales appear separately; they must not be added to opening-stock sales in this equation. Unmatched exits require investigation and are not automatically confirmed losses.

**Returns added to stock** count only distinct returned tags newly present in the closing snapshot, excluding transfers. Weight and carats come from that snapshot; negative invoice-return weights do not subtract from stock additions. **Unmatched returns** list the count of distinct returned tags without a matching return movement, separately from the equation and in the showroom/CSV report. This can include an absent tag, a retained tag or another movement classification; review the return and stock entries rather than assuming a physical loss.

**Current Order Commitments** reports order counts and pieces by stage, with a CSV containing showroom detail. Admin totals also include legacy orders without a showroom; those are labelled separately. The report states its current timestamp and is independent of a historical stock date.

**Category age, showroom stock and vendor stock** show where inventory is held. Below/above-norm lists support purchase/transfer review. Age bands guide review: selling focus at 180 days, clearance review at 270 days and dead-stock review at 365 days. These are review prompts; the app does not automatically discount or transfer jewellery.

## Initial data review: 11 September 2026

Read-only checks found 10 registered showrooms: 8 trading, 7 with complete movement coverage. N18 lacks complete current stock coverage; GZA and MC3 are registered but not trading.

For trading day **10 September**, captured showrooms reported opening **28,075 pcs**, arrivals **705**, returns **5**, transfer in **1**, opening-stock sales **99**, transfer out **1**, unmatched exits **341**, and closing **28,344**. Reconciliation was **WARN**, with a **−1 pc** difference. **17 sales** had no matched stock snapshot. These are operational investigation items, not automatically corrected transactions.

A later read-only investigation identified the −1 pc difference as a ledger calculation bug: JMI had two return invoice tags, but only one newly appeared in closing stock. The corrected calculation gives **4 physical returns** across the seven covered showrooms and **1 unmatched return tag**. JMI's matched return is **1 pc / 13.074 g**; its piece and weight reconciliation both become zero. Recomputing all seven covered showrooms in memory also gives a zero piece difference. No stock, invoice or stored ledger row was changed by this diagnostic. Existing stored ledgers still need recomputation after the corrected job-runner is activated.

At the review time, current commitments were **269 orders / 8,364 pcs**: pending approval **5 / 181**, sent **91 / 2,333**, vendor confirmed **171 / 5,848**, and completed without verified receipt **2 / 2**. One completed order had no assigned showroom. These figures change as stock and orders update; use the dashboard for the latest position.

### Current source metadata and recovery limits

Permitted MSSQL metadata checked on 11 September confirms that `dbo.SP_StockReportsAllBranchsInHo` accepts `@DateTo varchar` and was last altered on 2 September. Earlier notes saying that it has no date parameter are outdated. The existing application deliberately omits this parameter because passing `NULL` can behave differently from using the procedure's default. The presence of a date parameter does not establish historical snapshot or backfill semantics.

The metadata also identifies `dbo.SP_StockReports(@DateTo varchar, @coid int, @boid int)` as a branch-report candidate. Its static result description contains 34 stock fields, including `Location`, `Categary`, `Product`, `Tag Id`, `NW`, `Carat` and `QTY`. The all-branch report's metadata shows an internal call to `SP_StockReportsHo` through a temporary table. Procedure definitions and underlying stock tables are not visible to the configured report login, so those descriptions do not establish how branch/date filtering works. No candidate report was executed during this metadata check.

The existing collections adapter provides a grounded N18 source identifier: `store_code = '8-N18'` maps source `boid = 8` to ERP branch ID `306`. This was present in 213 collection rows, with evidence through 10 September. The existing GEP report adapter uses `coid = 1`; that is evidence for its own `temp_sp` call, not confirmation of the stock candidate's company selection. Keep the source identifiers separate from ERP branch IDs, and preserve the existing all-branch invocation while assessing any branch-specific recovery query.

One direct read of the existing all-branch report, with no parameters and without the PostgreSQL storage wrapper, timed out after 30 seconds; cancellation completed at about 33 seconds. No completed result or branch counts were available, so this read does not establish N18's current source presence. It separately reproduces source-report slowness; persisted-stock dashboard query performance should not be confused with that upstream fetch.
