# Customer purchase MIS — implemented contract

First written 2026-09-13 for the bounded existing-source phase. Updated 2026-09-19 (W10-03) with the owner's OQ-14 answers: eligible bills, new versus existing, never purchased, occasions, Kitty amount labels and linked references. Owner decisions are in `OWNER_DECISIONS_2026-09-14.md`. No tables, source imports, financial corrections, external contact or production writes were added by the MIS work.

## Scope and access

`/crm/customer-mis` and its `/api/crm/customer-mis` endpoints (`/bills`, `/unlinked-bills`, `/breakdown`, `/kitty`) keep the super-administrator customer analytics permission (`assertCustomerAnalyticsAccess`). The MIS has no per-showroom scope, so it is not widened to managers until its SQL is scoped. A report can select one, several or all showrooms. Every selected roster branch stays in the coverage table, including no-data, registered-not-trading and future-opening branches. Source rows before a branch's `active_since`, or for a null opening date, never become purchase metrics.

Customer filters apply to the customer rows, the summary and the bill drill-downs. The report keeps draft controls separate from the applied scope, and keeps the applied criteria and page in its own history entry, so Customer 360's return link comes back to the same report. Search is by exact source customer code or name pattern. No phone or name relationship matching and no customer merge happen.

## Relationship and aggregation

One definition serves every screen. `backend/src/services/customerPurchaseHistory.service.js` holds the bill identity, qualification and history fragments. The MIS (`purchaseHistoryCtesForRoster`), the directory and the Customer 360 profile (`qualifiedBillsSql`, `customerPurchaseSummaries`) and the thank-you generator (`SOURCE_BILL_AGGREGATES`, `BILL_IDENTITY_AGGREGATES`, `QUALIFYING_BILL_PREDICATE`) compose their SQL from it. `observedAndQualifiedCtes` is exported so a caller with its own bill window can reuse the exact link and qualification text.

1. `sales.v_transactions` supplies observed jewellery sale and return lines and the canonical `FY/branch/invoice` key. Lines are reduced to one row per bill and branch before they touch payment records.
2. `payments.v_collections` documents are grouped per bill, counting the distinct non-blank customer keys seen through the report end date. The roster CTE reaches them by the base columns the bill key is built from (`_branch_id`, `invoice_no`, `bill_fy_year`), keeping the computed `unique_bill_id` only as an exact check (W10-03; see Performance).
3. Exactly one candidate may join `crm.customers.unique_customer_id`, with branch identity checked too. No key, or a key with no customer, is **unlinked**. Two or more keys is **ambiguous**. Both still count in the unlinked sales group where the filters allow; they never create customer IDs or new-customer counts. `payments.v_bill_net.linked_unique_customer_id` applies the same rule.
4. Purchase history is aggregated per directly linked customer from every eligible bill through the as-of end date. Only then is the report period applied, so an older buyer never becomes new because a date filter hides earlier bills.
5. **One statement.** Customer rows, page count, summary, no-purchase counts, history start and the whole showroom roster come from ONE SQL statement inside a repeatable-read, read-only transaction (`BEGIN … WITH … COMMIT`). The bill drill-down, the unlinked drill-down and each breakdown are also one statement each. Operational lists use fixed-15 paging with out-of-range pages clamped to the last page.
6. **Closed showrooms (owner decision, batch 7).** The MIS roster is a historical join on `core.v_active_branches` with no `is_active` filter. A showroom deactivated after trading keeps its customers, bills and net in every period, so totals never change after a closure. Rows carry `branch_closed` (customers) and `closed` (showroom coverage, breakdown and Kitty rows) and the screen and export label them "Closed showroom". Selectors (`directoryOptions`) still read `is_active = TRUE`, so a closed showroom leaves the dropdowns and new work, not history. Present-tense Kitty counts name how many of their accounts sit in a closed showroom.

The payment view's `MAX(customer_id)` is not used as proof of a relationship. Branch-local customer IDs are not merged into a person or a business-wide identity. Current customer master attributes are shown; no historical identity snapshot is claimed.

## Eligible bill (qualifying purchase)

**Owner decision OQ-14:** only real jewellery sale bills count as bills — for the bill count, last purchase, and new and inactive status. Advance and booking payment documents appear under Payments only. The source has no posted, void or cancelled status, so this is an **observed** qualifying purchase, not a verified finalized sale. Figures carry the basis `observed_qualifying_mis_definition`.

An eligible bill has at least one positive-quantity, positive-priced sale line; no missing-price, zero-quantity or non-positive positive-sale line; and a positive remaining value through the report end date. Its purchase date is the earliest positive sale date on the bill — never a receipt date, return date, customer-created date, call date or Kitty installment date. Zero-value, fully returned, return-only, malformed and net-negative bills are excluded, and so is a payment document that carries an invoice number but has no sale line. The showroom coverage table counts them as excluded source bills.

Gross is the sum of positive sale-line final values including tax. Returns are the absolute values of return lines through the end date, whatever sign the source gave their price. Net is gross minus returns. Prices are already line values, so signed quantity is never multiplied by signed price. SQL keeps NUMERIC precision and money reaches the API as strings.

The period applies to the positive purchase date, with that bill's returns counted through the same end date. These are **purchase-cohort values**: not all receipts and returns posted in the period, not a receivable or advance balance, and not the old payment-derived invoice total. Cross-financial-year returns can still split under the source key; no proximity or name correction is guessed.

Screens use the same labels: "Eligible bills", "Eligible net sales", "First / Last qualifying purchase". Totals read from `payments.v_bill_net` (payment-document linked records) are labelled "Linked invoice records", never "bills", because they include payment-only documents.

## Customer cohorts and reconciliation

**Owner decision OQ-14:** there is **no history-length rule**. A customer is new when their first qualifying purchase in all available data falls in the report period. Available data for a showroom starts at its `active_since` (the admin `opened_on`, else its earliest activity), the first day the bills above are read from.

| Field / label | Rule | Confidence |
|---|---|---|
| New within available history (`cohort = first_observed`, `reconciliation_cohort = new`) | First eligible purchase in all available data falls in the period | Always labelled with the history start date; never a confirmed first-ever purchase |
| Existing (`existing`) | First eligible purchase is before the period start | Direct earlier purchase evidence for that showroom customer ID |
| No qualifying purchase (`unknown`) | No eligible purchase through the end date | Split into never purchased / history unknown (below) |
| New to the business | Unavailable (`verified_new_customers: null`) | Showroom customer IDs are not merged across showrooms |
| Purchasing customers | Distinct directly linked customer keys with eligible period bills | Unlinked invoices never become invented customers |
| Repeat buyers in period | Directly linked customer with at least two eligible period bills | Customer cohort, not a claim about call-caused revenue |

The API value `first_observed` is kept so saved report states still apply; the screen and export say "New within available history" and show "History from <date>". The summary adds `new_net`, `new_bills`, `new_customers`, `history_start` and `history_start_latest` (the earliest and latest opening among the scope's trading showrooms; the coverage table gives each showroom's own). `coverage.true_new_classification` is `new_within_available_history` and `coverage.new_definition` is `first_qualifying_purchase_in_all_available_history`.

For the full applied scope: **new net + existing net + unknown-linked net + unlinked/ambiguous net = eligible observed net.** Every directly linked bill's customer has a history row, so unknown-linked net is null (no such bills) and is shown only if the service ever reports one. With customer-level filters (cohort, history age, search, segment threshold) identity-less bills cannot match and are explicitly excluded from that narrower scope. Empty money groups stay null, never a verified zero. No percentage averages missing branches.

The breakdown's first/repeat split uses the same history: a customer's first bill within available history is their earliest eligible purchase; every later bill in the period is a repeat. The two add up to the linked net.

## Never purchased versus history unknown

A customer with no eligible purchase is **never purchased** only when all of these hold; otherwise **history unknown**. The rule is `classifyInactivity` / `inactivityBucketSql` in the shared module, the same one the directory and Customer 360 use:

- the configured `SALES_HISTORY_START` (a `YYYY-MM-DD` server setting) is set and valid;
- the showroom has an `active_since`; the history start is the later of the two;
- the customer's created date is recorded and on or after that history start;
- `sales.branch_heal_queue` has no `pending` or `stuck` cell for that showroom on or after the created date.

`SALES_HISTORY_START` is **not configured** today, so every customer without a purchase reads "history unknown" (`coverage.never_purchased = sales_history_start_not_configured`). An invalid value is ignored, never guessed. The MIS inlines the validated date as a SQL literal (its placeholder numbering is fixed); request input never reaches it. Owner decision U214 (19-Sep-2026): the history-age filter also takes `never_purchased` and `history_unknown`. Both match customers with no qualifying purchase by `inactivity_bucket`, which is computed once on `customer_rows`. `never_purchased` returns 400 (`NEVER_PURCHASED_NEEDS_HISTORY_START`, "Never purchased needs the sales history start date, which is not configured yet. Choose 'No purchase seen · history unknown' or another history age.") until `SALES_HISTORY_START` is configured; `coverage.never_purchased_filter` reports `available` or `history_start_not_set`, and the screen keeps the option disabled with a hint until then. `unknown` still covers both groups, for saved states. Each row carries `inactivity_bucket`, and the summary counts `never_purchased_customers` and `history_unknown_customers`. Kitty installments, calls, profile edits and returns never count as a purchase.

## Calendar history age

Thresholds subtract calendar months from the India business as-of date and clamp to the last valid day of the target month. They are not 90/180/365-day approximations. `crmCustomerMis.monthsBefore` and `observedRecency` wrap the shared `calendarMonthsBefore` and `classifyInactivity`.

| Last eligible purchase | Bucket |
|---|---|
| Later than as-of minus 3 calendar months | Within 3 calendar months |
| At or before the 3-month boundary and later than the 6-month boundary | 3 to under 6 months |
| At or before the 6-month boundary and later than the 12-month boundary | 6 to under 12 months |
| At or before the 12-month boundary | 12 months or more |
| None, or later than the as-of date | No qualifying purchase (never purchased / history unknown) |

Exact boundaries go to the older bucket. Examples: 2024-05-31 minus three months is 2024-02-29; 2025-05-31 minus three is 2025-02-28; 2024-02-29 minus twelve is 2023-02-28.

Date-only API fields are serialized as `YYYY-MM-DD` or null at the SQL output boundary (first and last purchase, drill-down dates, `active_since`, `history_since`). They never pass through a UTC instant. The PostgreSQL fixture runs Node in `Pacific/Auckland` to prove it.

## Occasions

- **Next occurrence and 29 February (OQ-14, closed).** `crm.occurrence_on` observes a 29-February occasion on **28 February** in non-leap years; `crm.next_occurrence` gives the first observed day on or after the IST business date. Celebrations, the directory, Customer 360 and the follow-up queue all use them. The provisional "flip to 1 March" item is closed; if the rule ever changes, only `crm.occurrence_on` needs editing.
- **Placeholder years (C360-25).** The source sync stores exactly 01-Jan-1900 as no date (`crmStorage.parseDateOrSentinel`). Any other birthday or anniversary dated in or before 1900 (`OCCASION_YEAR_UNKNOWN_MAX`) keeps its day and month but cannot be a living customer's real year. Customer 360 shows it as "15 Aug (year not recorded)" (`summary.dates.birthday_year_known = false`), Celebrations lists it on its day with no turning age (`year_known: false`, `turning: null`) and the correction drawer says so. Stored data is never rewritten.
- **Data check (read-only, not yet run).** This work had no authorized database access; the production database is off-limits to the test environment. The rule above is safe without the check, because it only affects years that cannot be real. To confirm the source's encoding, run on an authorized read replica:

  ```sql
  SELECT 'birthday' AS field, EXTRACT(YEAR FROM COALESCE(corrected_birthday, birthday))::int AS year, COUNT(*)
    FROM crm.customers WHERE birthday IS NOT NULL
   GROUP BY 2 HAVING EXTRACT(YEAR FROM COALESCE(corrected_birthday, birthday)) <= 1920
  UNION ALL
  SELECT 'anniversary', EXTRACT(YEAR FROM COALESCE(corrected_anniversary, anniversary))::int, COUNT(*)
    FROM crm.customers WHERE anniversary IS NOT NULL
   GROUP BY 2 HAVING EXTRACT(YEAR FROM COALESCE(corrected_anniversary, anniversary)) <= 1920
   ORDER BY 1, 2;
  ```

  Record the counts here. If another sentinel appears (for example 1904), raise `OCCASION_YEAR_UNKNOWN_MAX` in `crmInsights.service.js` and in the Customer 360 and Celebrations pages together.

## Kitty amount fields and linked references

- **Kitty amounts (OQ-14, still open).** Their meaning is not confirmed, so they are shown under their JewelDB source names, "as recorded in JewelDB". Scheme Calling no longer calls `maturity_amount` "Paid till date"; it reads "Maturity amount (JewelDB)" with a tooltip saying the meaning is unconfirmed, and the export column is "Maturity Amount as recorded in JewelDB (INR)". Customer 360 shows `scheme_amount` the same way. `maturity_amount` is not in the Customer 360 Kitty section yet (its backend projection is owned elsewhere).
- **Linked references (OQ-14).** No authoritative invoice-to-advance-order or old-gold exchange link exists, so none is shown or guessed. Bill detail reads "Not linked in source · none is guessed".

## Thank-you tasks (crmThankYou.service.js)

The generator exists (W9-05). Owner decisions OQ-02 and OQ-15 govern it:

- **Triggers:** a new purchase (an eligible bill, composed from the fragments above, directly linked to one customer of the same showroom) and a new Kitty account opened. Never maturity, closure or redemption. Each task goes to the RSO on the bill (largest positive line value) or the Kitty enrolment RSO when exactly one active employee of the showroom has that emp number; otherwise it stays open for the showroom. It is due 24 hours after the end of the event's India business day.
- **Go-live:** the `crm.system_flags` row `crm_sales_thank_you_go_live` with the go-live date in `note`. Until the flag exists (or while its note is not a real date) every read answers `not_configured` and nothing is generated. Setting it is an operator action on production; agents never insert it.
  - **Operator statement:** `INSERT INTO crm.system_flags (flag, note) VALUES ('crm_sales_thank_you_go_live','YYYY-MM-DD');` with the go-live India date in place of `YYYY-MM-DD`. `applied_at` is left to its default, `NOW()`.
  - **Activation moment:** `applied_at` is when the rule was switched on. The midnight cron never generates tasks for India days before the India day of `applied_at`: it generates only days on or after the later of the go-live date and that day. Nothing is generated before go-live either.
  - **A note dated before activation:** if `note` is earlier than the India day of `applied_at`, the days from the note's date to the day before activation are recorded as a `before_activation` gap. Only an admin backfill, previewed first, can fill it (see **Gaps and backfill** below). The cron never creates those historical tasks on its own.
  - **Moving go-live:** update `note` and `applied_at` together, in one statement, for example `UPDATE crm.system_flags SET note = 'YYYY-MM-DD', applied_at = NOW() WHERE flag = 'crm_sales_thank_you_go_live';`. Changing only `note` leaves the old activation moment in force, and changing only `applied_at` leaves the old go-live date.
- **Authoritative source:** a sale counts only after a midnight month sync (or a full sync after the month closed) covered its date; a Kitty opening only after a full Kitty snapshot finished after that day. Intraday refreshes never qualify an event.
- **Month-end resync:** a month's last day is covered by an end-of-day sync only at the midnight of the 1st. If every attempt that night failed, the next midnight syncs only the new month, so that day's bills could never become authoritative. So, at most once a month, the midnight cron runs one extra full-month SP pull of the previous month, after its own sync has succeeded. It runs only when no end-of-day sync ever covered the previous month's last day (`uncoveredMonthEnd`, `backend/src/cron/salesDaily.js` lines 32-40). It is logged in `sales.sync_log` with source `midnight-cron-month-end` (`MONTH_END_RESYNC_SOURCE`, `crmThankYou.service.js`), so operators will see that label in the sync log and on Sync Health. A failed resync is only logged; the next midnight run checks again.
- **Gaps and backfill:** days the job will never generate (`before_activation`, `not_checked`, `not_yet_authoritative`) are recorded as `crm_thank_you_gap:<from>:<to>` flags and listed by the preview until an all-showroom admin backfill, previewed first, covers the whole range.
- **Reversals (OQ-15):** when a source bill is fully returned, reversed or no longer qualifying, or its customer link changes, a pending task moves to **needs review** with the reason (`source_review_required` / `source_review_cleared` events). Tasks are never auto-cancelled or deleted, and completed tasks are never touched. A sync outage is not a reversal.
- **Owner-confirmed rules (19-Sep-2026):** the owner accepted the six working rules as implemented (OWNER_DECISIONS eighth batch, U186; labels only), so none is provisional any more. The policy block of every response says so (`rules_status: owner_confirmed_2026-09-19`).
  1. **Kitty authoritative:** a new Kitty account counts once the showroom's latest covered Kitty snapshot finished after the enrolment day.
  2. **Split bill:** when several RSOs sold lines on one bill, the RSO with the largest line value is assigned (ties: the lower emp code).
  3. **Backfill cap:** one backfill covers at most 31 days. The same cap sets the size of each recorded gap piece.
  4. **Due time:** a task is due at the end of the event's India day plus 24 hours. The sources record a date, not a time.
  5. **Closed month:** a full sync of a closed month, from any source, counts as authoritative.
  6. **Customer-link change:** a changed customer link on a pending task is flagged for review, only while the payments source (as well as the sales source) is complete for that showroom-day with no heal pending.
- **Contact restriction:** contact-restricted customers are skipped and counted.

## Reception register

The `customer_reference.referrals` register is a referral source, not a reception-visit table. It has no canonical customer key, source visit ID or repeated-visit lifecycle, so it cannot become an idempotent visit import. The owner approved `crm.walkin_visits` and `crm.walkin_import_batches` for the walk-in import (W11-01). Visit imports now exist (below). Legacy figures that count customer-ID creation are still labelled "Customer IDs registered", because they count customer IDs, not visits.

### Reception register import (provisional)

`receptionVisits.service.js` imports an uploaded reception register (.xlsx, .xls or .csv) as walk-in visits.

- **Provisional columns.** No sample register has been shared yet (OWNER_DECISIONS U266, blocked on the sample). So the column list `VISIT_FIELDS` and `REGISTER_CONTRACT.provisional_columns: true` are provisional until the owner shares one real register page. Every import confirms its own column mapping, and the batch keeps the mapping it used.
- **Visit identity (OQ-03).** One visit is showroom + visit date + mobile number. When the sheet maps a register serial column, the serial is part of the identity too. A visit already held under the other identity rule (imported once with the serial mapped and once without, or the reverse) is skipped and never imported again.
- **Stage, then publish (OQ-04).** An import is previewed (nothing written), then staged as one `crm.walkin_import_batches` row, then published into `crm.walkin_visits` in one transaction. A staged or failed batch can be discarded. Stage and publish are idempotent by request key.
- **Coverage.** Each showroom-period is `covered`, `partial`, `no_import`, `not_open` or `not_expected` (`COVERAGE_STATES`). A showroom without an import shows "No data", never 0. A partial period names its gaps.

## Export pages (GAP-07, 20-Sep-2026)

The file is built in the browser from the same list route the screen uses, so there is no second server route and no extra export-policy dataset. What changed is the page size that route will give an export.

- **The screen is untouched.** `GET /crm/customer-mis` without `export` keeps `operationalPagination` and returns exactly 15 rows. The user-visible list contract is unchanged.
- **An export asks for it.** `?export=1` (`exportRequested` in `backend/src/utils/pagination.js`, read as text so `0` and `false` are not an export) switches the read to `exportPagination`: the requested `perPage`, bounded at `EXPORT_PAGE_SIZE` = 1000. Anything larger is clamped; nothing is unbounded. `web/src/api/crm.js` exports the same figure as `CRM_EXPORT_PAGE_SIZE`, and `CustomerMis.jsx` passes it to `fetchAllPages`.
- **Why it matters.** This is not a cheap page read: it rebuilds each customer's history over all available history plus the reconciliation summary, the no-purchase split, the history dates and the whole showroom roster (the 8.7 s measured below). At fifteen rows a page that aggregate was repeated once per fifteen customers — about 3,334 sequential requests on a 50,000-customer base, which no one can wait out. At 1000 it is 50.
- **Later export pages carry rows only.** The report-wide figures are identical on every page, so an export reads them once, with its first page. After that `summary`, `no_purchase`, `history` and `showrooms` are `NULL` in the statement (their subqueries and the `showroom_rows` CTE are not built at all) and the response sends `summary: null` and `showrooms: null` — never an empty object, which would read as zeros. The response names which it is in `page_scope` (`whole_report` / `rows_only`) and echoes `export`.
- **Proof.** `backend/test/crmCustomerMisExport.postgres.test.js` on a fresh empty loopback database: the screen read returns exactly 15 of 40 customers and pages at 15, one export read returns all 40 at `perPage` 1000, an oversized request is clamped, a later export page is `rows_only` with no summary/roster subquery in its statement, and the looped export rebuilds the one-page export exactly, in order, with nothing lost or repeated. `web/test/customer-mis.browser.mjs` asserts the browser marks every export read, asks for the bounded page and makes fewer reads than a fixed-15 loop would.

## Performance

Measured on a disposable loopback PostgreSQL 18.6 database built from the real `sales-schema.sql`, `payments-schema.sql`, `payments-views.sql`, roster and CRM schema files, with synthetic data: 20 showrooms, 50,000 customers, 150,000 bills (315,000 sale lines, 223,500 payment documents) over four years. Report scope: all showrooms, 1 Apr – 30 Jun 2026.

| MIS statement | Best of 3 |
|---|---|
| Payment documents joined on the computed `unique_bill_id` (before) | 11.4 s |
| Joined on `_branch_id`, `invoice_no`, `bill_fy_year` + the key check (after) | 8.7 s |
| After, with nested-loop and merge joins disabled | 7.9 s (not adopted) |
| After, one showroom | 0.7 s |

Both joins returned identical results. The remaining cost is reading all available history through views whose keys are computed, and PostgreSQL still estimates those CTEs at one row. A precomputed per-customer purchase summary would remove it, but it is a new database object and needs owner approval.

## Verification and limits

Files: `crmCustomerMis.service.js`, `customerPurchaseHistory.service.js`, `crmInsights.service.js`, `celebrations.service.js`, `crm-schema.sql`, `CustomerMis.jsx`, `Customer360.jsx`, `SchemeCalling.jsx`, `Celebrations.jsx` and `backend/test/crmCustomerMis.postgres.test.js`.

`crmCustomerMis.postgres.test.js` requires `CUSTOMER_MIS_TEST_URL` naming an empty loopback `sunaar_mis_test_*` database. It covers multi-line bills, duplicate receipts, partial, full and future returns, ambiguous and missing identities, and roster coverage. Its reconciliation is **90 new + 155 existing + 115 unlinked = 360**. It also tests:

- the OQ-14 acceptance: a showroom with 40 months of history (the old N = 36 case) and one with 12 months both classify a first purchase in the period as new within available history. The boundary is exact: a first purchase the day before the period is existing, and one on its first day is new. 580 new + 360 existing + 45 unlinked = 985;
- never purchased: `SALES_HISTORY_START` unset, set, invalid, created before and after the start, and a pending, healed or earlier heal cell;
- placeholder years: a 1900-08-15 birthday is listed on 15 Aug with no turning age, while a real year keeps its age;
- that the `crm-schema.sql` contact CHECK copies match and the mobile index is `mobileLast10Sql` verbatim.

Run it from `backend` with the safe environment (see `LOCAL_POSTGRES_VERIFICATION.md`):

```powershell
npm test -- crmCustomerMis crmCustomer customerWorkflow schemeCalling contactPrivacy celebrations crmThankYou
```

Production financial reconciliation, source completeness and production-scale performance are not claimed. Rollback removes the code only and touches no source financial data.
