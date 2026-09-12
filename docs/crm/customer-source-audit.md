# Customer 360 source audit

Audit date: 11 September 2026 (IST). Scope: repository inspection, PostgreSQL read-only queries, permitted MSSQL metadata, and bounded source reporting calls. Source probes did not change schema, source records, sync state or call records. Counts are point-in-time observations; normal background syncs continued during the audit. No customer names, mobile numbers, addresses, receipts or credentials are included here. The separate Customer 360 read-only service implementation is documented by its code and tests.

## Confirmed relationship map

| Relationship | Source and exact key | Confidence / limit |
| --- | --- | --- |
| Customer master | `crm.customers`: `branch_id`, `cust_id`; generated `unique_customer_id = branch_id/cust_id` | Confirmed. Customer IDs are branch-local; mobile is not an identity key. |
| Profile dates | `birthday`, `anniversary`, with `corrected_birthday` / `corrected_anniversary` overrides | Use `COALESCE(corrected_*, source_*)`. The existing `crm.v_customers` view omits corrected fields, so an extended profile must read/join them explicitly. |
| Customer to bills | `payments.v_bill_net.unique_customer_id = crm.customers.unique_customer_id` | Confirmed. Payment rows bridge customers to sales. Preserve customers with no bills. |
| Customer to payment documents | `payments.v_collections.unique_customer_id` | Confirmed. `doc_id` is a payment voucher/document identifier, not a jewellery-line identifier. |
| Bill to sales items | `sales.v_transactions.unique_bill_id = payments.v_bill_net.unique_bill_id` | Confirmed. Stable bill key includes fiscal year, numeric branch ID and invoice number. `sales.transactions` itself has no customer ID. |
| Customer to kitty lifecycle | `kitty.scheme_customer_accounts._branch_id = crm.customers.branch_id AND customer_id = cust_id` | Confirmed against live data. Snapshot includes current and retained accounts; inspect `seen_now`, `is_actionable`, close date and status. |
| Monthly kitty calling | `crm.scheme_call_tasks(branch_id, customer_id, scheme_account_key, cycle_month)`; events join on `task_id` | Existing append-only `crm.scheme_call_events` stores outcome, remark, follow-up date and actor. Reuse this register. |
| Celebrations | `crm.celebrations(branch_id, cust_id, celebration_date)` | Existing state per customer and calendar day. Birthday and anniversary on the same day share one row/call. This is current state, not a full attempt log. |
| Open order detail | `orders.advance_order_detail._branch_id` + `customer_id` | 273/273 retained rows match the customer master; 113 currently open. Existing schema describes customer ID as a cross-check, so validate source semantics before financial attribution. |
| Old advance-order source | `orders.advance_orders._branch_id` + `cuid` | 78/78 rows match master, but last sync is 7 July 2026. Dormant source; do not present its balances as current. |
| Referral connection | `customer_reference.referrals` stores phone-based referral details | Candidate association only. Never auto-merge people based on shared phones. |
| GEP / old-gold use on bills | Payment modes `gep`, `cn`, `grn`, etc., attached to canonical customer/bill | Confirmed payment usage. GEP issuance via live `temp_sp` is a separate receipt source; its existing normalized projection needs a proven customer key before customer attribution. |
| Kitty receipt to customer | `SP_SCHEMERECEIPTDETAIL` returns group/account and receipt fields, but no branch/customer ID | Unsafe to join globally: thousands of group/account pairs repeat across branches. Needs a source with explicit branch/customer context. |

All branch selectors and expected coverage sets must start with `core.v_active_branches`. MSSQL `Branch_ID` / `BOID` differs from `core.branches.id`; resolve using observed source branch context and the canonical roster, never a new literal mapping. The kitty snapshot contains both `source_branch_id` and `_branch_id`.

## What the live PostgreSQL audit established

| Check | Observation |
| --- | --- |
| Customer records | 86,366 branch/customer records |
| Valid mobile records | 83,101 using the existing `crm.valid_mobile` function |
| Distinct valid phones | 71,476 |
| Shared phone groups | 8,599 groups covering 20,224 records |
| Cross-branch phone groups | 4,092 |
| Shared-phone groups with different names | 6,786 |
| Effective birthday / anniversary present | 37,780 / 25,646; 406 records have a corrected date |
| Customer-created range | 14 March 2022 through 10 September 2026 |
| Bills / billed customer keys | 79,049 / 46,410 |
| Available bill/sales history | 31 March 2022 through 10 September 2026 |
| Payment bill without customer master | 1 |
| Bills predating customer-created date | 26 |
| Sales/payment parity | 77,870 MATCH; 1,178 DIFF; 54 MISSING |
| Kitty lifecycle rows | 30,625; 30,619 seen in current source snapshot |
| Current actionable kitty accounts | 12,975 |
| Kitty customer master linkage | All 30,625 matched |
| Kitty history available | Enrollment dates from 1 December 2023 through 10 September 2026; this does not establish full pre-2023 history |
| Missing kitty pending/installment fields | 0 pending counts unknown; 0 installment amounts absent in observed rows |
| Accounts whose CRM kitty flag is not true | 362; account facts are more informative than the master boolean |
| `(group_id, account_no)` collisions | 5,884 pairs cross branches; 5,969 pairs match multiple customer keys |
| Reused account identity within one branch/customer | 3 group/account combinations have multiple lifecycles; enrollment/type remain necessary |
| Saved operations observed later in audit | 72 scheme call events; 11,534 celebration rows |

The latest observed CRM customer sync was 10 September 2026 at 15:40 UTC. Kitty source snapshot completed at 15:40:18 UTC. Sales and payments refreshed during the audit, with later timestamps on 11 September. A dashboard should show source-specific freshness rather than one universal last-updated label.

Kitty roster coverage was `covered` for CHK, DLK, DRG, JMI, MMK, N18 and PRA; `missing` for KHO; `not_trading` for GZA and MC3. Missing source data must not become zero accounts or zero collection. Registered/not-trading branches remain visible but are not overdue.

### Financial semantics that must be preserved

- Every one of the 3,040 observed return lines has both negative `qty` and negative `finalsalepricewithtax`.
- The current live `payments.v_bill_net` definition still multiplies these signs and adds its positive return magnitude in `net_corrected`. That column is therefore unsuitable for customer net spend.
- `crmInsights.service.js` already implements the documented workaround: `gross_invoice_amt - sales_return_value`, with the latter treated as positive return magnitude. Preserve that rule in the new API; do not silently change shared accounting views.
- Count bills by canonical `unique_bill_id`, not payment documents or sales lines. Show returns separately from jewellery purchase activity. Cross-FY returns are a documented edge case of the existing bill key.
- Kitty `paid_installments * installment_amount` is a derived schedule value, not verified cash received. `pending_installments * installment_amount` is a derived expected amount. Label those clearly if shown. Actual receipt totals require a verified receipt pipeline.
- `collections.daily_performance` is monthly RSO/branch aggregation (`COLLECTION - NEW_ENROLLMENT`), not a customer receipt ledger. Do not distribute its amount to individual customers.

## MSSQL procedures: verified metadata and bounded results

The login can connect. `SELECT sys.objects` was denied; no further attempt was made to read that denied catalog. `INFORMATION_SCHEMA.ROUTINES` and `INFORMATION_SCHEMA.PARAMETERS` were permitted. Procedure definitions were not visible (`OBJECT_DEFINITION` and `ROUTINE_DEFINITION` returned null). No business tables were exposed by the permitted table catalog.

The permitted `sys.dm_exec_describe_first_result_set_for_object` function was used to inspect result metadata without executing procedures. Dynamic SQL and temporary tables prevent static descriptions for most source reports.

| Procedure | Verified parameters | Result evidence |
| --- | --- | --- |
| `SP_CustomerSaleAndSchemeReportsAllBranchsInHo` | `@DateFrom varchar`, `@DateTo varchar` | Static description blocked by dynamic SQL. Explicitly authorized one-day report call succeeded; shape below. |
| `SP_SCHEMERECEIPTDETAIL` | `@DateFrom varchar`, `@DateTo varchar` | Static description blocked by temp table. One-day report call succeeded with no rows and exposed receipt columns below. |
| `SP_NEWKitty_KittyCollection_Report` | `@FromDateInput varchar`, `@ToDateInput varchar`, `@IsHO bit`, `@BOID int`, `@ReturnJson bit` | Follow-up one-day call confirmed store/RSO aggregate shape, with no customer/account/receipt keys. See follow-up evidence below. |
| `SP_GetSchemeData_AllBranchsInHo` | `@FromDate varchar`, `@ISMATURED bit`, `@BOID int` | Follow-up call with an observed branch source ID failed inside source SQL connectivity; result columns remain unverified. No retry. |
| `SP_SCHEMEREPORTALLACCOUNTSTATUS` | `@FromDate varchar`, `@schemeid int`, `@ISMATURED bit` | Procedure confirmed; temp-table result schema unresolved. Not executed. |
| `SP_CUSTOMER_REMINDER_HO` | `@REMINDERTYPE varchar`, `@MONTH int`, `@DAY int`, `@WHOLEMONTH bit`, `@BOID int` | Procedure confirmed; dynamic result schema unresolved. Not executed; no reminders dispatched. |
| `SP_DRAWREPORTS` | `@DateFrom varchar`, `@DateTo varchar`, `@rso int` | Static result metadata confirmed: `GROUPNAME`, `DRAWNO`, `DRAWDATE`, `ACNO`, `CUSTOMERID`, `CUSTOMERNAME`, `ADV`, `DISCOUNTAMT`, `RSONAME`. No branch field in described output. Not executed. |
| `SP_CUSTOMER_FEEDBACK_LINK_CREATE_DATE_WISE` | `@DateFrom varchar`, `@DateTo varchar`, `@COID int`, `@BOID int`, `@InvID int` | Static metadata: `BOID`, `INVID`, `CUSTID`, `BIRTHDAY`, `ANNIVERSARY`, `NAME`, `DATE`, `RSONAME`, `product`, `MARITALSTATUS`, `MOBILE`. Not executed; name could imply link creation. |
| `SP_DATANEWCUSTOMERCREATEDATEWISE_ALLBRANCHINHO` | `@DateFrom varchar`, `@DateTo varchar`, `@BOID int` | Existing customer sync. PostgreSQL raw-row field names verified. |
| `SP_SchemeCustomerActiveGroupReport_AllBranchsInHo` | `@BOID int` | Existing kitty source. Stored raw-row fields verified below. |
| `sp_PaymentWiseCollection` | `@FromDate nvarchar`, `@ToDate nvarchar`, `@CompanyID int`, `@BranchOfficeID int` | Existing payment sync; raw-row field names verified. |
| `SP_GetTagWiseSaleDetailsHo` | `@DateFrom varchar`, `@DateTo varchar` | Existing item sales sync. |
| `SP_NONCONVERSIONCUSTOMERREPORT` | `@DateFrom varchar`, `@DateTo varchar` | Procedure confirmed. Not executed. Existing PostgreSQL non-conversion service remains available. |
| `sp_LoginWiseCollection` | `@FromDate nvarchar`, `@ToDate nvarchar`, `@CompanyID int`, `@BranchOfficeID int` | Procedure confirmed. Not executed. |

### One-day customer sale and scheme report

Call: `SP_CustomerSaleAndSchemeReportsAllBranchsInHo`, `DateFrom = DateTo = 10/09/2026`. EXECUTE permission was checked first. Direct MSSQL reporting request with a 20-second timeout, no retries, no PostgreSQL autostore; elapsed 11.5 seconds.

Result: 201 rows and 20 columns, all source columns typed varchar:

```text
BRANCH, CUSTNAME, CUSTOMERID, MOBILE, BILLNO, BILLDATE, TAGID,
PRODUCT, CATEGORY, GW, NW, DW, SW, SALEPRICE, SCHEMEACNO,
SCHEME, ENROLLMENTDATE, EMIAMOUNT, EMPLOYEE_NAME, SOURCENAME
```

116 rows had nonempty bill fields; 86 had nonempty scheme/enrollment fields; 195 had nonempty source-name/value fields. Thus sale lines, scheme enrollment and likely subtotal rows are mixed. Six distinct branch labels were observed, but branch coverage and subtotal semantics still need normalization and reconciliation before ingestion. Treat the counts as raw output quality checks, not business totals.

This source directly carries customer ID alongside bill/tag fields, making it a candidate to validate/fill the current payment-only customer bridge. It must not multiply bills or combine scheme contributions with jewellery revenue. Preserve branch + FY + bill key, customer key and scheme lifecycle key independently.

### One-day scheme receipt detail report

Call: `SP_SCHEMERECEIPTDETAIL`, same one-day inputs and execution controls. Elapsed 230 ms, zero rows. Empty output is not proof of zero branch collection or all-branch coverage.

Confirmed output fields:

```text
NAME, RECIPTDATE, RECIPTNO, AMOUNT, SchemeGroupId, SCHEMEACNO,
CASH, CHEQUE, CREDITCARD, UPI, CREDITNOTE
```

No customer ID or branch field is returned. Name is not a safe key, and 5,884 group/account pairs repeat across branches. Do not create a global receipt→customer join from this source. Need a proven branch-specific execution context or another report exposing branch/customer IDs and receipt keys.

### Follow-up: new kitty and kitty collection report

`SP_NEWKitty_KittyCollection_Report` EXECUTE permission was verified. Explicit inputs were `FromDateInput = ToDateInput = 10/09/2026`, `IsHO = true`, `BOID = NULL`, `ReturnJson = false`. Date formatting follows existing `kitty.service.js` and `reports.service.js` conventions. The direct reporting call used a 20-second timeout, no retry and no autostore; elapsed 594 ms.

Confirmed output fields:

```text
STORE_CODE, RSO_NAME, Rso_Active, DATE, NEW_ENROLLMENT,
NEW_ENROLLMENT_COUNT, NO_DATA, KITTY_COLLECTION, SORT_ORDER
```

It returned one row with only `STORE_CODE` and `SORT_ORDER` non-null. The no-data-shaped row cannot establish zero collection. The verified output is a store/RSO aggregate, with no customer, account or receipt key. It therefore does not solve per-customer collection attribution. A `NO_DATA` column also indicates dynamic report columns; no new business total was inferred from it.

### Follow-up: scheme account data report

`SP_GetSchemeData_AllBranchsInHo` EXECUTE permission and parameter types were verified. It has one date input (`FromDate`) and no `ToDate`, so a one-day window cannot be asserted. To narrow the probe, the existing kitty snapshot was joined to `core.v_active_branches` and the smallest observed branch's `source_branch_id` was selected dynamically (90 retained source accounts at the time). Inputs: `FromDate = 10/09/2026`, `ISMATURED = false`, and that verified `BOID`. This was a direct report-only request with a 20-second timeout and no retries.

The source returned `EREQUEST: Named Pipes Provider: Could not open a connection to SQL Server [2]`. No result columns or customer financial facts were returned. The source procedure exists and execution is allowed, but its internal SQL connectivity prevented the sample. The exact meaning of `FromDate` and the returned account/receipt keys remain unverified. This is a source-connectivity limitation, not evidence that the desired customer-level source does not exist.

### Bill-item paging identity

The base sales primary key is `(sale_date, code, invno, tagid, qty)`. `sales.v_transactions` exposes the current branch code but not the raw `code` column or a surrogate source row ID. A live read-only grouping found zero ties for `(unique_bill_id, sale_date, tagid, qty)` in the current dataset, which is the new item endpoint's ordering basis. A future same-day branch-alias duplicate could create indistinguishable ordering ties because the view hides the last source-key discriminator. The read phase leaves the existing view/join contract intact; a later shared-view change can expose a stable source-row key if that edge case appears.

### Existing stored source fields (names only inspected)

- CRM: `BRANCH`, `CUSTID`, `DATE`, `NAME`, `ADDRESS`, `MOBILE`, `EMAIL`, `BIRTHDAY`, `ANNIVERSARY`, `GSTNO`, `MaritalStatus`, `Billing`, `Kitty`, `RSONAME`.
- Payments: `Branch`, `CUSTOMERID`, `Cut_Name`, `Doc_Id`, `Invoice_Date`, `Invoice_No`, `Invoice_Amt`, `Rso_name`, `RowNumber`, and the existing payment-mode columns (`ADV`, `APP`, `BOK`, `Cash`, `CC`, `Cheque`, `CN`, `COA`, `Credit`, `GEP`, `GRN`, `IBT`, `NEFT`, `SEP`, `SLS`, `UPI`).
- Kitty: `Branch_ID`, `Branch_Name`, `Customer_ID`, `Customer_Name`, `Mobile_Number`, `SchemeGroupId`, `SCHEMEACNO`, `Scheme_Type`, `Scheme_Amount`, `Enrollment_Date`, `Maturity_Date`, `Acc_CloseDate`, `Maturity_Type`, `RSO_ID`, `RSO_Name`, `Installment_Amount`, `Total_Installments`, `Paid_Installments`, `Maturity_Amount`, `DRAWNO`, `DRAWDATE`, `Drawstatus`, `GroupStatus`, `LastpaymentDate`.
- Order detail: `Branch`, `Customerid`, `ORDERNO`, `ORDERDATE`, `PRODUCTNAME`, `DELIVERYDATE`, `QTY`, `TOTALORDERWT`, `RSONAME`, `VENDERNAME`, `VENDERTAGNO`, `TAGIDNO`, `SIZE`, `WeightRange`, `MAKINGPER`, `GOLDRATE`, `GOLDRATEFROGEN`, `IMAGESTATUS`.
- Monthly collections raw fields include `COLLECTION`, `NEW_ENROLLMENT`, RSO and store performance measures; no customer/account/receipt identity was present in the inspected row shape.

## Recommended API and data-model boundaries

### Coverage and observed subtotals in the read implementation

Customer 360 now exposes `source_quality.financial_coverage` and `financial_amount_basis`. Coverage is read-only evidence from the active branch roster plus payment/sales day-sync records, starting at that branch's `active_since` and ending today in IST. No pre-opening days are expected. No new table, write, dependency or legacy `customerProfile` behavior was introduced. Registered/not-trading and future-opening branches remain distinct from covered trading branches.

`observed_bills` preserves the amounts of linked bills even when source days are incomplete, with a source-gap warning; these amounts are observed subtotals. `verified_empty` is possible only when both source day sets fully cover the expected interval and there are no linked bills. Otherwise the basis is `unknown` and overview-only lifetime numeric KPIs are null. Read-only live checks verified both outcomes: a customer with linked bills retained its recorded net amount while a customer with no linked bills and partial coverage returned null net amount. MIS uses the same distinction for its selected reporting period: an absent purchase under incomplete evidence is `unknown_purchase`, not a no-purchase lead.

1. Extend existing customer analytics with a server-scoped searchable directory, one customer profile, independently paginated bills/payments/kitty/order/activity sections, and MIS aggregates. Avoid fetching an unbounded lifetime bill list for each search row.
2. Establish access before data aggregation: super-admin/customer-MIS privileges, branch-manager scope, and RSO-owned records. Existing `/api/crm/customer/...` is CEO-only; existing scheme calling has wider role scope and embeds an optional profile. Do not broaden the CEO analytics route implicitly.
3. Keep branch/customer identities explicit. Related records sharing a phone may be displayed as candidates inside the user's authorized scope, with a conflict marker; never merge amounts or call state automatically.
4. Separate new registrations, first recorded purchasers, existing purchasers and new scheme enrollment. Registration is not a purchase. First recorded purchase means earliest eligible positive purchase across available history, computed before applying the selected reporting period. Label limited history; returns alone do not make a new purchase.
5. MIS must distinguish per-customer cohorts from per-bill repeat activity. A customer first purchasing during the period may also make a repeat bill in that period. Report the chosen denominator explicitly to avoid double-counting unique customers.
6. Existing scheme calling and celebrations remain their authoritative registers. Unified activity can read them without rewriting history. Generic thank-you, win-back, maturity, appointment and promise-to-pay workflow storage is absent and requires a new, explicitly approved `crm` schema table design.
7. New generic call design should use deduplicated tasks plus append-only attempts, with source reference, purpose, branch/customer key, owner, due time, outcome, remark, next action/time, amount promises, actor and timestamps. Call disposition is not a payment receipt; mark verified paid only from source reconciliation.
8. Persist contact preference/do-not-call independently of source customer fields so recurring SP sync cannot erase it. Deduplicate same-customer/day purposes, keep an explicit cooldown, and avoid repeated birthday/anniversary calls for one occasion.
9. Do not propose a receipt table as ready until the upstream receipt branch/customer key and source grain are verified. New tables must be approved for an explicit schema before DDL is authored/applied under AGENTS.md rule 22.

## Reproduction (read-only examples)

Use the existing environment-loaded PostgreSQL pool from `backend/src/config/db.js`; never paste connection settings into commands or logs. For PostgreSQL use `BEGIN READ ONLY`, a 15-second local statement timeout and `ROLLBACK`. Representative queries:

```sql
SELECT count(*) AS records,
       count(*) FILTER (WHERE crm.valid_mobile(mobile)) AS valid_mobiles,
       min(created_date) AS first_created, max(created_date) AS last_created
FROM crm.customers;

SELECT count(*) AS bills,
       count(*) FILTER (WHERE c.id IS NULL) AS missing_master,
       count(*) FILTER (WHERE b.bill_first_date < c.created_date) AS bill_before_created
FROM payments.v_bill_net b
LEFT JOIN crm.customers c ON c.unique_customer_id = b.unique_customer_id;

SELECT match_status, count(*) FROM sales.v_bill_payment_check GROUP BY match_status;

SELECT b.code, s.coverage_state, s.source_row_count, s.last_sync_at
FROM core.v_active_branches b
LEFT JOIN kitty.scheme_calling_branch_sync s ON s.branch_id = b.id;

WITH account_pairs AS (
  SELECT scheme_group_id, scheme_account_no,
         count(DISTINCT _branch_id) AS branches,
         count(DISTINCT (_branch_id, customer_id)) AS customers
  FROM kitty.scheme_customer_accounts
  GROUP BY scheme_group_id, scheme_account_no
)
SELECT count(*) FILTER (WHERE branches > 1) AS cross_branch_pairs,
       count(*) FILTER (WHERE customers > 1) AS multiple_customer_pairs
FROM account_pairs;
```

MSSQL permitted metadata examples (no report execution):

```sql
SELECT ROUTINE_SCHEMA, ROUTINE_NAME
FROM INFORMATION_SCHEMA.ROUTINES
WHERE ROUTINE_NAME LIKE '%CUSTOMER%' OR ROUTINE_NAME LIKE '%SCHEME%';

SELECT PARAMETER_NAME, DATA_TYPE, PARAMETER_MODE
FROM INFORMATION_SCHEMA.PARAMETERS
WHERE SPECIFIC_NAME = 'SP_SCHEMERECEIPTDETAIL'
ORDER BY ORDINAL_POSITION;

SELECT name, system_type_name, error_type_desc
FROM sys.dm_exec_describe_first_result_set_for_object(
  OBJECT_ID(N'dbo.SP_DRAWREPORTS'), 0
);
```

## Repository evidence

- `backend/db/crm-schema.sql`: master, corrected dates, celebrations, monthly call tasks/events.
- `backend/db/kitty-schema.sql`: scheme lifecycle snapshot, source coverage and heal state.
- `backend/db/payments-schema.sql` and `backend/db/payments-views.sql`: customer/payment/bill identity and financial views.
- `backend/db/sales-schema.sql`: item grain and signed returns.
- `backend/src/services/crmInsights.service.js`: existing customer profile and return-sign workaround.
- `backend/src/services/schemeCalling.service.js`: scope, account detail and append-only calls.
- `backend/src/services/schemeCallingSource.service.js`: lifecycle deduplication, pending-count formula and current tasks.
- `backend/src/services/celebrations.service.js`: corrected-date and wishing behavior.
- `backend/src/services/reports.service.js`: vetted existing SP integrations and source date conventions.
- `backend/src/routes/crm.routes.js`: current role policies.
- `backend/db/orders-schema.sql`, `backend/db/customer-reference-schema.sql`, `backend/db/collections-schema.sql`: ancillary sources and their grain.
- `docs/CONNECTION_AND_CONVERSION.md`: locked customer/bill definitions; read its return-sign correction together with earlier examples.

## MIS contribution and export proof (2026-09-11)

`customerMis.service.js` now reuses one filtered customer CTE for the directory, showroom contribution, customer-owner RSO contribution, monthly activity and CSV export. `branchIds` accepts a comma-separated selection, validates every selected ID against the active roster, and takes precedence over the legacy `branchId` parameter. An explicitly empty selection means all active showrooms. Showroom contribution begins with the roster, so a selected showroom without matching facts remains visible with source coverage state and unknown financial values. Monthly coverage counts only dates on or after each showroom's `active_since`; a month with missing evidence and no bills remains unknown.

RSO contribution groups the customer owner from the directory, not each invoice's selling representative. Monthly invoices and account enrollments are aggregated independently before the result is assembled, preventing accounts from multiplying sales. Monthly buyers can repeat across months, so their sum is not a period unique-buyer total. Current active kitty counts are not repeated as historical monthly activity. Empty historical enrollment months remain unknown because the retained current account snapshot does not prove complete history. Observed money values under an incomplete financial coverage flag are subtotals, never a declaration that the missing source has zero business. Return amounts continue to use the original bill date and the existing signed-return correction.

The export runs on a dedicated `REPEATABLE READ READ ONLY` transaction with a server cursor and fetches 1,000 rows per batch, without a row cap or operational page offset. Statement and idle-transaction timeouts are finite; normal completion rolls back the read transaction, and a cancelled consumer destroys its dedicated connection. CSV contains selected dates/filters and per-customer source flags. Null remains blank, signed numeric decimal strings retain their exact value, and formula-like text is escaped. Existing CSV helper callers retain their previous default encoding behavior.

Read-only production smoke selected two trading showrooms dynamically from `core.v_active_branches`, using 2026-09-01 through 2026-09-10. It returned 70,924 directory records and exported the same 70,924 rows in 71 fetches. Showroom, RSO and monthly observed net totals each reconciled exactly to the filtered summary; showroom customer counts also reconciled. The combined summary and cursor traversal took approximately 13 seconds. Only counts and reconciliation differences were logged; customer values were not saved or printed.

Reproduce the isolated fixture and export checks with `CUSTOMER_MIS_PG_TEST=1 node --test test/customerMis.test.js test/customerMisExport.test.js` from `backend`. The PostgreSQL fixtures are inline read-only CTEs, with no table creation or data insertion. All 13 tests passed, including same-cohort reconciliation, multi-showroom filters, clipped month windows, missing sources, exact signed decimals, 1,001-row streamed output, backpressure, disconnect cleanup, invalid roster selection and CEO access before reads.

## Final relationship completeness review (2026-09-11)

One additional exact-key relationship was found in the existing source: individual sales payment documents in `payments.v_collections`, under both `unique_customer_id` and `unique_bill_id`. The base source is `sp_PaymentWiseCollection`, retained in `payments.collections` with primary key `(invoice_date, code, doc_id)`. The view keeps invoice date, document ID, source row number, invoice amount, individual payment modes, RSO and sync time. Source invoice amount is not a receipt total; individual mode values retain their source sign and nullability. These documents are separate from kitty receipts.

The current branch display code can differ from the historical source code. A read-only grain check of 79,061 source rows found complete retained raw source rows and no duplicate `(customer key, bill key, invoice date, document ID, row number, raw source)` tuples. Raw source content can distinguish ordering/key ties internally; it is not returned in the API. This avoids a multiplicative join to the base table or an unrelated shared-view change.

Orders already have verified customer links. Referral associations are phone-based, and review records have display names/showrooms without a proven customer ID. They are not automatically attached to a Customer360 identity. No audited alternative establishes a customer kitty receipt ledger: source receipt account/group IDs collide across showrooms, aggregate showroom/RSO collections cannot be attributed to customers, and the scheme-data procedure's output remains unverified after its internal connectivity error.

## Call opportunity evidence and source boundaries (2026-09-11)

The optional Customer360 opportunity adapter is read-only. Inactivity uses the latest `payments.v_bill_net.bill_first_date` with `gross_invoice_amt > 0`, scoped to the canonical customer, active showroom and trading interval. The legacy profile's latest document can include a return-only bill, so it is not used to reset inactivity. Eligibility requires every payment and sales sync day from the qualifying purchase through the IST business date. Earlier missing history does not invalidate an otherwise covered inactivity interval; a missing day inside that interval does. A customer without a verified qualifying purchase is not automatically an inactive buyer.

The policy holds the current latest state of each scheme task separately from historical terminal interactions. This preserves a resolution barrier when a later no-answer on the same task would otherwise resurrect an older month's callback. PostgreSQL timestamp values retain milliseconds before numeric event-ID tie-breaking. Current collection candidates still require the exact active lifecycle/task/month; a previous month's paid status cannot hide a new month's valid pending installment task. Callback links label retained or historical records as view-only, with final permissions enforced by the existing register.

Birthday and anniversary on the same customer/day become one suggestion. Existing wished/skipped/wrong-number occasion state suppresses that exact day's suggestion; a future month's link says it opens an upcoming occasion. Generic thank-you rules require an explicit rollout date, which is not invented by the reader. General preferences and call-rule tables are still absent; no consent or persisted task is inferred. Draw, maturity and inactivity suggestions cannot use a collection editor as a substitute for general-call logging.

The PostgreSQL fixture for the adapter uses only inline CTEs in a read-only transaction. It covers complete and one-day-missing intervals, return-only/foreign-customer documents, pre-opening history, registered/not-yet-open/inactive showrooms and missing customer identity. A live read-only smoke checked three existing account-holder profiles: all returned the suggestion envelope successfully in approximately 0.66–0.85 seconds per full profile. All three had incomplete purchase evidence and correctly produced no inactivity suggestion. Only counts, reason keys, coverage flags and timings were printed; no customer values were exported.

`customerCallDisposition.js` prepares a future transactional command without I/O. Explicitly selected reasons must belong to the same authorised customer and each carries its expected task version/status. Exact decimal payment promises are operator-reported metadata, accepted for today or later in IST, never payment proof. Callback instants must be future. The future writer must atomically enforce idempotency, versions, status and contact suppression when general-call persistence is approved.

## HTTP information-handling verification (2026-09-11)

Customer overview, MIS/export, bill-item and payment-document responses now carry `Cache-Control: no-store` at the router before authentication. The application access logger excludes these path families, including uppercase route aliases and error/unauthorised requests, because their URL can include a customer search or identity. The logger's prior AI and bearer-ticket media exclusions remain intact; safe health and unrelated sibling paths still log. The shared exclusion lives in `requestLogPrivacy.js` and is used by the actual server logger.

Thirteen isolated HTTP tests mount the actual CRM router with real JWT middleware and a synthetic signing secret. Pool query/connect are intercepted before the router is imported, so no request reaches a real database or starts application crons. Captured morgan output, denied and successful responses, encoded customer/bill identities, header/query actor injection, exact scoped page results, streamed CSV and sanitised failures are checked. Production reverse-proxy logging remains a deployment check; application-log exclusions alone do not prove all infrastructure logs are private.
