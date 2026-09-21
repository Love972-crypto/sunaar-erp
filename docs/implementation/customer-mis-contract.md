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

## Export pages (GAP-07 and GAP-15, 20/21-Sep-2026)

The file is built in the browser from the same list route the screen uses, so there is no second server route and no extra export-policy dataset. What changed is the page size that route will give an export.

- **The screen is untouched.** `GET /crm/customer-mis` without `export` keeps `operationalPagination` and returns exactly 15 rows. The user-visible list contract is unchanged.
- **An export asks for it.** `?export=1` (`exportRequested` in `backend/src/utils/pagination.js`, read as text so `0` and `false` are not an export) switches the read to `exportPagination`: the requested `perPage`, bounded at `EXPORT_PAGE_SIZE` = 1000. Anything larger is clamped; nothing is unbounded. `web/src/api/crm.js` exports the same figure as `CRM_EXPORT_PAGE_SIZE`, and `CustomerMis.jsx` passes it to `fetchAllPages`.
- **Why it matters.** This is not a cheap page read: it rebuilds each customer's history over all available history plus the reconciliation summary, the no-purchase split, the history dates and the whole showroom roster (the 8.7 s measured below). At fifteen rows a page that aggregate was repeated once per fifteen customers — about 3,334 sequential requests on a 50,000-customer base, which no one can wait out. At 1000 it is 50.
- **Later export pages carry rows only.** The report-wide figures are identical on every page, so an export reads them once, with its first page. After that `summary`, `no_purchase`, `history` and `showrooms` are `NULL` in the statement (their subqueries and the `showroom_rows` CTE are not built at all) and the response sends `summary: null` and `showrooms: null` — never an empty object, which would read as zeros. The response names which it is in `page_scope` (`whole_report` / `rows_only`) and echoes `export`.
- **Proof.** `backend/test/crmCustomerMisExport.postgres.test.js` on a fresh empty loopback database: the screen read returns exactly 15 of 40 customers and pages at 15, one export read returns all 40 at `perPage` 1000, an oversized request is clamped, a later export page is `rows_only` with no summary/roster subquery in its statement, and the looped export rebuilds the one-page export exactly, in order, with nothing lost or repeated. `web/test/customer-mis.browser.mjs` asserts the browser marks every export read, asks for the bounded page and makes fewer reads than a fixed-15 loop would.

### The Customer Directory download uses the same contract (GAP-15, 21-Sep-2026)

The directory's Download button is built the same way — in the browser, from the screen's own guarded, server-masked list route, so export rights are view rights and no second route or export-policy dataset exists. It reads the same bounded export page.

- **The screen is untouched.** `GET /crm/customers` without `export` keeps the fixed 15 (`PAGINATION_PAGE_SIZE`) as its `LIMIT`/`OFFSET`, and the envelope still says `perPage` 15.
- **An export asks for it.** `?export=1` with `perPage` switches `directory()` to `exportPagination`, bounded at the same `EXPORT_PAGE_SIZE` = 1000, and that size is threaded through the page statement, the envelope and the out-of-range page clamp. A clamp is against the EXPORT pages, so an out-of-range export page lands on a page that exists instead of past the end of a short segment.
- **Why it matters.** One directory page is four reads — the list statement, the display statement, the page's purchase summaries and the bill-net freshness. Looping it fifteen rows at a time costs that set once per fifteen customers, which on a real Kitty-status or per-salesperson segment is the same unbounded spinner GAP-07 removed from the MIS. The client asks for 1000 and the server now honours it.
- **Proof.** `backend/test/crmDirectoryExportPage.test.js`: the screen binds `[15, 0]`; one export read binds `[1000, 0]` and returns all 31 customers of the segment where fifteen-row pages would need three, with one display statement; an oversized `perPage` is clamped to 1000; export page 3 of 2,500 offsets by 2000; an out-of-range export page clamps to the export pages and still returns the segment; and the route passes `?export=1` through while `?export=0` keeps the screen contract. `web/test/customer-directory-export.browser.mjs` drives the browser against both servers — one that clamps to 15 (3 reads) and one that honours the export page (1 read) — and the downloaded file is byte-identical either way.

## New vs existing customer business (OB-22, owner decision 20-Sep-2026, batch 11)

`newVsExistingSummary` in `crmCustomerMis.service.js`, served by
`GET /api/sales/new-vs-existing`, read by the Sales Dashboard card
(`sov-new-vs-existing`) and by the Customer MIS section "New vs Existing
Customers".

**The three buckets**, decided per PERSON for one window:

| Bucket | Rule |
|---|---|
| Existing | Any qualifying bill, or any Kitty enrolment, dated before the window. |
| New | Nothing before the window, AND the history behind the person is complete: every customer record of theirs sits in a showroom whose effective history start is known (the later of the showroom's `active_since` and `SALES_HISTORY_START`), was created on or after it, and that showroom has no unresolved sales heal gap since. |
| History unknown | Nothing observed before the window, but the history cannot be trusted that far back. **Never counted as new.** |

The completeness test is the SQL twin of `classifyInactivity`'s
"never purchased" versus "history unknown" split, and — since 21-Sep-2026 — the
history behind it is read from the same HISTORICAL roster the MIS list uses, so
the two cannot disagree on a boundary day. The weakest record decides: one
record with unknown history makes the whole person History unknown.

**The roster is split in two, deliberately.** The reported rows and the scope
read `roster` (`is_active = TRUE`), so a closed showroom is never a row and its
sales are in no total. The purchase history, the Kitty history and the
completeness test read `history_roster`, the same authorized roster with **no**
`is_active` filter — the repository's standing HISTORICAL-join convention (owner
decision 14-Sep-2026, batch 7), which the other two roster CTEs in
`crmCustomerMis.service.js` and `qualifiedBillsSql` already carry. Without the
split a customer whose earlier purchase was at a showroom that has since closed
was reported as NEW, which both overstates the owner's headline figure and
contradicts the Customer MIS list, where the same customer reads existing.
`metadata.rosterFilter` is `rows_is_active_true__history_unfiltered`.

**The two bases** (the owner's toggle; the selected one is named on screen):

| Basis | Person key |
|---|---|
| `sunaar` — "New to Sunaar" | the linked identity of OB-23: the automatic mobile-number group (`linkableMobileValueSql`, exactly 10 digits starting 6-9 and not a placeholder or a straight run), plus any admin `customer_identity` override. An overridden record leaves the automatic group entirely; a `link` joins the anchor's group. Resolved **one hop**, never a transitive closure, exactly as `crmCustomer.linkedIdentity` resolves it for a profile. |
| `showroom` — "New to this showroom" | the showroom's own `unique_customer_id`. |

**Reconciliation.** Bill counts and bill values are additive: a bill belongs
to one showroom, one RSO and one bucket, so the showroom rows and the RSO rows
each add up to the company figure, and the three buckets plus the unlinked
bills add up to the bill list. Customer counts are **not** additive: one person
can be new at two showrooms in the same window and each row counts them. Every
view prints that warning and the payload carries `customersAdditive: false`.

**Kitty** sits beside sales and is never inside them. A Kitty enrolment counts
as NEW only when the person had no earlier bill **and** no earlier Kitty
account. The value column is the per-account `scheme_amount` of
`kitty.scheme_customer_accounts`, because that is the only Kitty source that
carries a customer at all: the company gross new Kitty value
(`kitty.monthly_performance.new_value_total`) is a per month/showroom/RSO
figure with **no customer**, so it cannot be split by customer. The payload
says so in `kittyValueBasis` and `kittyValueNote`, and the screens label the
column with its source name rather than implying the two are one number.

**Scope and masking.** The reported rows filter `is_active = TRUE` (the
production `core.v_active_branches` does not); the history does not, as above.
The viewer's C360 role scope decides the showrooms: `full_business` sees all,
`authorized_showrooms` their own. For an `authorized_showrooms` viewer the
history also stops at their own showrooms, so "New to Sunaar" cannot be claimed
unqualified for them: the payload carries `basisNote: 'across the showrooms you
can see'` and `metadata.scopeLimitsHistory: true`, and **both screens print the
note straight after the basis**. A `full_business` viewer gets `basisNote: null`
and reads the basis unqualified, because for them it really is the whole firm.
An RSO's
C360 scope is per customer (`own_and_assigned_customers`), which cannot produce
an honest showroom-wide figure, so the report is refused for that role with the
reason instead of being answered with a partial number. No row carries a
customer name, mobile or e-mail, so there is nothing to mask
(`containsCustomerIdentity: false`).

**One read.** The shared purchase-history CTEs, the identity groups, the Kitty
enrolments and the three grains are one statement; every person lookup is a
grouped join or an `IN` over a key set, and there is no `LATERAL` anywhere.
Pagination is the canonical fixed 15 and the search and the sort are applied in
SQL, so page 2 of "highest new-customer sales" is the real page 2. `all=1` is
the export read: the same route, the same guard and the same scope without the
page window, which is why export rights equal view rights.

**Export format.** The owner asked for an Excel export. The file this section
produces is the project's other sanctioned form, a CSV opening with the
`# ...` Report info preamble, because a server XLSX route must be registered in
`backend/src/middleware/exportPolicy.js` and `backend/test/exportPolicy.test.js`
— see the follow-up recorded with OB-22.

Tests: `backend/test/newVsExisting.postgres.test.js` (8 tests on a fresh empty
loopback database) proves the buckets, the basis toggle across linked IDs, the
Kitty rule, the reconciliation, the active-only REPORTED roster, the
closed-showroom purchase that still makes a customer existing, the scope
refusals and the basis note, and the fixed-15 page;
`backend/test/newVsExistingRules.test.js` pins the contract and the statement's
own promises with no database, including which roster each join reads. The
closed-showroom case was proved both ways on 21-Sep-2026: with the split it
passes, and with the single `is_active` roster restored it fails exactly where
it should (`existing.bills` expected 1, actual 0).

## Performance

Measured on a disposable loopback PostgreSQL 18.6 database built from the real `sales-schema.sql`, `payments-schema.sql`, `payments-views.sql`, roster and CRM schema files, with synthetic data: 20 showrooms, 50,000 customers, 150,000 bills (315,000 sale lines, 223,500 payment documents) over four years. Report scope: all showrooms, 1 Apr – 30 Jun 2026.

| MIS statement | Best of 3 |
|---|---|
| Payment documents joined on the computed `unique_bill_id` (before) | 11.4 s |
| Joined on `_branch_id`, `invoice_no`, `bill_fy_year` + the key check (after) | 8.7 s |
| After, with nested-loop and merge joins disabled | 7.9 s (not adopted) |
| After, one showroom | 0.7 s |

Both joins returned identical results. The remaining cost is reading all available history through views whose keys are computed, and PostgreSQL still estimates those CTEs at one row. A precomputed per-customer purchase summary would remove it, but it is a new database object and needs owner approval.

## WhatsApp consent is assumed, never recorded (OB-19, owner decision 20-Sep-2026, batch 12)

The owner's words: **"WhatsApp consent is ASSUMED YES for every customer."**

Nobody was ever asked, so there is no consent to store and no column that could
ever read "yes, recorded". Storing one would be inventing a fact. What the app
does instead:

- **Every screen states the assumption.** Customer 360 shows WhatsApp consent as
  **"Assumed yes"** with the sub-line *"Assumed, not recorded - no consent was
  ever collected for this customer"*. It is never shown as a recorded consent
  and never as a green tick.
- **Only the exception is stored.** A customer who objects is recorded as
  **"No"**, on the already-approved `crm.customers` opt-out columns (OQ-04) -
  `whatsapp_opt_out`, `whatsapp_opt_out_reason`, `whatsapp_opt_out_at` and
  `whatsapp_opt_out_by_*`. **No new table**, as the owner directed.
- **Who may change it** mirrors OQ-06 exactly, because the owner asked for the
  same shape: any staff member with customer access may record a "No" (a
  customer objects on a call, at the counter, by message); only
  `branch_manager` and above may put it back to the assumption, and a branch
  manager only for their own showrooms. A reason is mandatory both ways and is
  typed in the app's one reason dialog - `window.confirm` is forbidden.
- **Every change is audited exactly like do-not-contact**, in the SAME
  transaction as the write, as an `audit.entity_change_events` row under the
  entity type `customer_whatsapp_consent` (whitelisted in
  `entityChange.service.js` `ENTITY_TYPES` and in the `entity_type` CHECK of
  `db/migrations/2026_09_20_entity_change_events.sql`; if either list ever drops
  it the endpoint refuses with 409 and writes nothing, because an opt-out that
  cannot be audited is not recorded).
- **Do-not-contact still blocks contact regardless.** This flag only ever
  CLOSES the WhatsApp channel; it can never re-open a channel do-not-contact
  closed, and clearing a WhatsApp opt-out does not touch the restriction. A
  do-not-contact customer's profile says so on the WhatsApp line itself.
- **Where the columns are not applied yet**, the profile says "Not set up yet on
  this server": the assumption still holds, but no exception can be recorded.
  Reads retry the columns after a minute (`withWhatsappColumns`), so applying
  `crm-schema.sql` takes effect without a restart.

Endpoint: `PATCH /api/crm/customers/whatsapp-consent` with
`{ customerId, next: 'no' | 'assumed_yes', reason }`. There is deliberately no
`'yes'`.

## Customer 360 totals cover the LINKED IDENTITY (OB-23, owner decision 20-Sep-2026, batch 12)

The owner's words: **"The linked profile is what 'New to Sunaar', Customer 360
totals, the C360 role scope and masking all use."**

A person has one customer ID per showroom (and sometimes two at one showroom, a
leading-zero duplicate). `crmCustomer.linkedIdentity()` computes that identity
ON READ from the one mobile rule (`mobileIdentity.service.js`), with an admin
override always winning. Customer 360 and the Scheme Calling context now TOTAL
that identity:

| Figure | Covers |
| --- | --- |
| Lifetime linked-bill totals | the linked identity |
| Eligible purchases (count, gross, returns, net, average, first and last bill) | the linked identity |
| Category mix | the linked identity |
| Selected period | the linked identity |
| Bills tab count **and the Bills list** | the linked identity |
| Kitty counts **and the Kitty list** | the linked identity |
| Relationship owner | the linked identity (the person's most recent contact) |
| Inactivity segment (bucket, history start, coverage, repeat buyer) | the linked identity, weakest record deciding |
| Payments, follow-ups, calls, occasions, timeline, Possible related records | THIS showroom record |

The inactivity segment reads a ROLLED-UP last purchase, so its completeness test
covers the SAME records and **the weakest record decides** - one record whose
showroom has no known history start, or that was created before it, or whose
sales coverage still has an unresolved gap, makes the whole person's history
unknown. That is the rule `crmCustomerMis.newVsExistingSummary` already applies,
so the profile and the MIS cannot disagree about one person, and nobody is
called *"Never purchased"* on a completeness test that does not cover every
record the purchase total was read over (N18 opened 15-Aug-2026, so this is a
real case). `summary.rollup.covers.segments` states the basis and
`summary.segments.coverage_records` says how many records the test covered.

The payload says which is which: `summary.rollup.covers` names every part, and
each related-records response carries `covers`. The boundary is a statement,
not an oversight: a payment document, a task and a timeline event each belong
to one showroom.

Three rules hold the totals honest.

1. **Nothing is counted twice.** `payments.v_bill_net` carries ONE
   `linked_unique_customer_id` per bill and `crm.v_customer_link_current` is
   `DISTINCT ON (entity_type, entity_key)`, so widening `= $1` to
   `= ANY($1::text[])` cannot give one bill to two keys. **Every** Kitty read of
   a rolled-up profile - the Kitty counts, the Kitty list AND the relationship
   owner - takes (showroom, code) PAIRS positionally (`customerPairsSql`), never
   `branch = ANY() AND code = ANY()`. That cross product would pick up a
   DIFFERENT person who carries one record's code at another record's showroom:
   with 350 at showroom A and 4002 at showroom B linked into one profile, it
   also matches A's 4002 and B's 350. `relationshipOwnerSql` took the cross
   product until 21-Sep-2026, which could show a stranger's RSO and enrolment
   date as this person's relationship owner; it is a pair predicate now, and
   `crmCustomer.postgres.test.js` carries both decoys and runs both predicates
   side by side so the fixture cannot lose its teeth. The relationship owner
   also reads the SAME EFFECTIVE Kitty set as the Kitty counts and the Kitty
   list (`effectiveKittyFrom`): an account an admin moved away stops deciding
   it, and one moved in starts - three reads of one fact must not disagree
   about which accounts belong to the person.
   An AVERAGE is never averaged: the average bill value is the summed net over
   the summed count, and "the last qualifying bill" is the latest bill across
   the set, carried whole.
2. **The C360 role scope still binds.** `linkedIdentity` lists only records the
   viewer could already open, so a rollup can never show a showroom the role
   scope hides. Masking is untouched - the rollup reads no contact field.
3. **An out-of-scope linked ID is SAID, not guessed.**
   `summary.rollup.records_outside_scope` counts the linked IDs the viewer
   cannot open - a count only, no id, code, name or date - and the profile
   prints *"N more linked showroom IDs are outside your access and are NOT
   included in these figures."* Never silently included (a scope leak), never
   silently dropped (a part presented as the whole).

A failed or empty identity read falls back to THIS showroom record and says so,
so a broken link can only ever narrow a total, never widen one. The set a total
is read over must contain the record the profile was opened on; if it does not,
the fallback applies.

### The Customer Directory: two bases in one row, both named

The directory is a list of RECORDS, so its per-row MONEY (eligible bills,
eligible net, linked bills, last purchase) and its INACTIVITY bucket stay per
record - rolling money up there would show one person's total on two rows and
invite a reader to add them.

The `cohort` column does NOT stay per record (OB-23 clause 5, closed
21-Sep-2026): *"first observed this financial year"* is a fact about a PERSON,
and somebody who bought at another showroom last year is not new here this year.
It is read over the linked identity, using the SAME rule the MIS uses -
`crmLinkOverrides.identityGroupCtes`, which both callers build their CTEs from,
so there is no second copy. The page statement's cohort FILTER and the row's
DISPLAYED cohort are both "the earliest qualifying purchase across the linked
records you can open", so the screen cannot contradict itself. The roster the
purchase history is read over is widened to the linked records' showrooms, or a
purchase at a showroom outside the current filter would be invisible and the
person would be called *"first observed"* when they are not.

Because the two bases differ, the payload says so and the page prints it:

- `directory_basis` = `{ money, inactivity, cohort, note }`, and the note reads
  *"Figures in this list are for this showroom's customer ID. The cohort follows
  the linked identity, and Customer 360 totals every linked ID you can open."*
- each row carries `cohort_covers`, `cohort_records` and
  `cohort_records_outside_scope`; the page states how many rows have linked IDs
  the viewer cannot open, and the CSV carries both as columns.
- `sections.cohort_identity` is `failed` when the identity read failed; the rows
  then fall back to their own showroom record and SAY so. A link is never
  guessed.

The role scope is unchanged: the identity population is narrowed by the viewer's
own customer scope, so a person's group can never contain a showroom record the
viewer could not open. A member they cannot open is counted, never read.

"New to Sunaar" itself, the metric the owner's sentence names, already followed
the linked identity: `crmCustomerMis.newVsExistingSummary` basis `sunaar`.

Proved on real PostgreSQL in `backend/test/crmCustomer.postgres.test.js`:

- *"OB-23: Customer 360 totals cover the linked identity..."* - a linked pair
  totalling as one profile from either ID, an admin unlink splitting them again
  with the halves adding to exactly the whole, no duplicate in either list, and
  a branch manager of one showroom told that two linked IDs are outside their
  access.
- *"OB-23: a stranger carrying the linked partner code at this person showroom
  cannot decide the relationship owner"* - both cross-product decoys present
  with LATER Kitty enrolments, the pair predicate and the cross product executed
  side by side, and the segment's rolled-up completeness proved by a pending
  heal cell at the LINKED showroom alone.
- *"OB-23: the Customer Directory cohort follows the linked identity and says
  which basis each column uses"* - the person's only purchase at another
  showroom makes both rows "existing", the cohort filter agrees with the
  displayed cohort, a branch manager of one showroom gets "unknown" and is told
  one linked ID is outside their access, and - for EVERY customer in the fixture
  - the directory's identity group equals `linkedIdentity`'s answer.
- *"OB-18: an admin Kitty link moves the relationship owner with the Kitty
  counts, not only the list"* - one manual Kitty link, and the count, the list
  and the relationship owner all move together, on both sides of it.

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
