# Payments Pipeline — Architecture, Identity, Sync, Recovery

**Owner**: Backend (`backend/src/services/payments*.js`, `backend/src/cron/payments*.js`)
**Last updated**: 2026-05-19
**Status**: Live in production (VPS `sunaar-erp-api`, PG schema `payments`)

This document is the single source of truth for:

- How payment rows get from MSSQL → Hostinger PostgreSQL
- How a bill / customer is uniquely identified across showroom renames
- What the dashboards mean by **Gross / Net / Returns**
- What happens when the server is down or a showroom fails to push data
- The exact recovery / backfill playbook so future failures don't snowball

If you change anything about payment IDs, sync timing, or storage layout — **update this file in the same PR**.

---

## 1. Identity Model — Bill ID & Customer ID

### 1.1 The problem
Showroom codes in `branches` table can change (rename, merge, re-coding). If we hard-code the raw `code` from MSSQL into every row, a single rename silently breaks all historical reporting.

### 1.2 The solution — `_branch_id` is the anchor
Every row in `payments.collections` and `sales.transactions` carries `_branch_id` (numeric FK to `branches.id`). That id never changes when a code is renamed.

For display + key construction we project the **current** branch code through a VIEW that JOINs to `branches`:

| What you see            | Where it comes from                                              |
|-------------------------|------------------------------------------------------------------|
| `branch_code`           | `COALESCE(branches.code, payments.collections.code)` — VIEW only |
| `branch_name`           | `COALESCE(branches.name, payments.collections.code)` — VIEW only |
| `_branch_id`            | Stored column on `payments.collections` — **never changes**      |
| `code` (raw)            | Stored — what MSSQL sent at sync time (audit trail only)         |

**Rule**: never group analytics by raw `code`. Always use the VIEW's `branch_code`.

### 1.3 Unique Bill ID

```
unique_bill_id = fy_year + '/' + branch_code + '/' + invoice_no
```

- `fy_year` = Indian financial year (April–March). `EXTRACT(MONTH FROM date) >= 4 ? year : year - 1`
- `branch_code` = resolved code from `branches` (rename-safe)
- `invoice_no` = bill number as it appears in source

**Why FY year (not calendar year)?** Invoice numbers reset every April 1. A bill on 31-Mar-2026 and another on 1-Apr-2026 can both be `INV001`. Calendar year (`2026`) treats them as duplicates; FY year (`2025` vs `2026`) keeps them distinct.

**Why include `branch_code`?** Two different showrooms can issue an `INV001` on the same day. Bill IDs must be unique system-wide.

### 1.4 Unique Customer ID

```
unique_customer_id = branch_code + '/' + customer_id
```

A customer's MSSQL `customer_id` is unique only within their home showroom. Combining with the resolved `branch_code` makes it system-unique and rename-safe.

### 1.5 Where to find them

All VIEWs live in `backend/db/payments-views.sql`:

| VIEW                                | Purpose                                                     |
|-------------------------------------|-------------------------------------------------------------|
| `payments.v_collections`            | Every payment row + resolved identity columns               |
| `payments.v_bill_net`               | One row per `unique_bill_id` with net invoice & per-mode SUM |
| `sales.v_transactions`              | Every sale row + resolved identity columns                  |
| `sales.v_bill_net`                  | One row per `unique_bill_id` with net qty / value           |
| `sales.v_bill_payment_check`        | LEFT JOIN sales→payments — `match_status` column            |

All VIEWs are recomputed on every query. **Renames cascade automatically** — no migration, no row updates.

---

## 2. Returns Handling — Gross vs Net

A bill can have multiple rows in `payments.collections`:

- **Sale row** — positive amounts: `invoice_amt = +20000`, `gep = +20000`
- **Return row** — negative amounts: `invoice_amt = -20000`, `gep = -20000`

Both rows share the same `invoice_no` and therefore the same `unique_bill_id`.

### 2.1 What the dashboard shows

| KPI                     | Computation                                        |
|-------------------------|----------------------------------------------------|
| **Gross**               | `SUM(positive amounts only)` — what the sale originally was |
| **Returns**             | `SUM(negative amounts only)` — what got refunded   |
| **Net**                 | `Gross + Returns` — signed sum (the SUM column) — what stayed |
| **Fully returned bills**| Bills where `Net = 0` but `Gross > 0`              |
| **Partial return bills**| Bills where `Gross > Net > 0`                      |

### 2.2 Why we use `total_paid` (SUM of mode columns) — not `SUM(invoice_amt)`

The SP `sp_PaymentWiseCollection` returns ONE ROW PER VOUCHER for a bill. A bill paid in 5 separate vouchers → 5 rows. Each row carries a fragment of the bill amount in the relevant mode column (`gep`, `cash`, etc.).

The `invoice_amt` column behaviour is ambiguous across schemas — it may be the **per-voucher amount** OR the **full bill amount repeated on every row**. If it's the latter, `SUM(invoice_amt)` will multiply by the row count and inflate totals by lakhs/crores when aggregating across many bills.

**The mathematically safe number is `total_paid`**:

```
total_paid(bill) = SUM(app) + SUM(cash) + SUM(cc) + SUM(cheque) + SUM(cn)
                 + SUM(credit) + SUM(neft) + SUM(upi) + SUM(adv) + SUM(bok)
                 + SUM(coa) + SUM(gep) + SUM(grn) + SUM(ibt) + SUM(sep) + SUM(sls)
```

Sums each mode column across all voucher rows of the bill. Returns flow as negative naturally because mode columns are signed. No double-count risk.

`total_paid` lives on `payments.v_bill_net`. The dashboard's Reconciliation panel uses it. The legacy `net_invoice_amt` (`SUM(invoice_amt)`) is still surfaced for debugging only.

### 2.3 Reconciliation against sales

Sales side's authoritative value is `SUM(qty × finalsalepricewithtax)` per bill (qty is signed: +1 sale, −1 return). The dashboard's Reconciliation panel compares:

| Side       | Source                                                            |
|------------|-------------------------------------------------------------------|
| Sales      | `SUM(qty × finalsalepricewithtax)` from `sales.v_bill_net.net_value` |
| Payments   | `SUM` of all 16 mode columns from `payments.v_bill_net.total_paid` |
| Diff       | Sales Net − Payments Net                                          |

A non-zero `diff` indicates one of:
- Bills present in sales but not in payments (sync lag, MSSQL gap)
- Bills present in payments but not in sales (rare, usually a data integrity issue)
- Per-bill value mismatch (look at `match_status='DIFF'` in `sales.v_bill_payment_check`)

`is_fully_returned` and `has_return` flags are **anchored on `total_paid`** rather than `invoice_amt` — so SP quirks in `invoice_amt` sign don't corrupt the status.

### 2.2 The Gross / Net toggle

- **Gross mode** (default): include every bill. Returns net out via signed SUM.
- **Net mode**: hide fully-returned bills from KPI / tables / customer lists. Use when you want a clean "real live collection" view.

The toggle does **not** change how money is counted — it just filters which bills are shown.

---

## 3. Sync Architecture — How Data Gets In

Data source: MSSQL stored procedure `sp_PaymentWiseCollection(@FromDate, @ToDate)` (same SP the Reports UI uses).

### 3.1 Three crons run on the Node server

| Cron               | Schedule              | What it does                                                 |
|--------------------|-----------------------|--------------------------------------------------------------|
| **Midnight**       | `5 0 * * *` IST       | Re-sync entire current calendar month (replaces all rows)    |
| **Intraday**       | `*/10 6-23 * * *` IST | Re-sync rolling 3-day window (today + yesterday + day-before) every 10 min |
| **Heal**           | `*/5 * * * *` IST     | Detect missing (date, branch) cells and retry them with exponential backoff |

Defined in:
- `backend/src/cron/paymentsDaily.js` — midnight + intraday
- `backend/src/cron/paymentsHealing.js` — heal

### 3.2 Rolling 3-day window — why

Imagine an RSO updates a back-dated bill at 6 pm today for yesterday's date. The sale row in MSSQL changes on yesterday's date. Without a rolling window:
- Only today's data is re-synced every 10 min → yesterday's edit waits till midnight.

With a 3-day window, the edit flows into PG within 10 minutes. Matches the sales pipeline behaviour exactly.

Tunable via `PAYMENTS_INTRADAY_WINDOW_DAYS` env var (default `3`).

### 3.3 Replace-day semantics

Every cron tick does:
1. Fetch rows from MSSQL SP for the date range
2. `BEGIN TRANSACTION`
3. `DELETE` everything in `payments.collections` for those dates
4. `INSERT` the fresh row set (chunked at 500 rows per VALUES batch)
5. Refresh `payments.branch_day_sync` for those dates (presence tracker)
6. `INSERT` into `payments.sync_log` (audit row)
7. `COMMIT`

If step 3 succeeds but step 4 fails, transaction rolls back — no data loss. If step 4 partially succeeds but later fails, rollback wipes the half-insert. Always all-or-nothing.

### 3.4 Report-trigger save

When the user runs the "Payment-Wise Collection" report from the Reports UI, the SP output is also persisted to `payments.collections`. This is how historical backfill works:

- User picks date range (e.g. 2022-01 → today)
- Frontend calls report endpoint
- `paymentWiseCollection({fromDate, toDate})` in `reports.service.js`:
  1. Executes SP
  2. Streams `result.recordset` to the user (UI display)
  3. Fire-and-forget: `paymentsStorage.storeReportRows(recordset, 'report-trigger')`
  4. `storeReportRows` groups rows by `invoice_date` and calls `replaceDay` per date
  5. Historical partitions auto-created via `ensurePartition(yyyyMM)`

`storeReportRows` only touches dates that came back in the SP output — running a 2-day report does NOT wipe other dates in the month.

### 3.5 Auto-healing

`branch_day_sync` records `(invoice_date, branch_code) → (bills_count, value_total)` after every cron-tick. The heal cron runs this query every 5 minutes:

```
For each date in the last 14 days:
  For each branch that pushed data on PEER dates but has no row for THIS date:
    Push (date, branch) into payments.branch_heal_queue
```

The queue is then processed with exponential backoff: 10m → 30m → 60m → 2h → 6h → 12h → 24h. After 7 attempts the row is marked `stuck` for manual investigation.

When `syncDate(date)` succeeds for a stuck day, `reapHealedRows()` moves the queue row to `healed`.

Defined in `backend/src/services/paymentsHealing.service.js`.

---

## 4. Schema Reference

### 4.1 Tables

| Table                          | Purpose                                                          |
|--------------------------------|------------------------------------------------------------------|
| `payments.collections`         | Partitioned by month on `invoice_date`. PK `(invoice_date, code, doc_id)` |
| `payments.collections_YYYY_MM` | Auto-created month partitions (one per calendar month with data) |
| `payments.sync_log`            | Append-only audit of every sync attempt                          |
| `payments.branch_day_sync`     | Presence tracker — one row per `(date, branch)`                  |
| `payments.branch_heal_queue`   | Auto-healing queue with backoff state                            |
| `payments.system_flags`        | One-shot migrations (e.g. initial backfill marker)               |

### 4.2 Columns in `payments.collections`

| Column                | Type             | Notes                                                   |
|-----------------------|------------------|---------------------------------------------------------|
| `invoice_date`        | `DATE`           | Partition key                                           |
| `code`                | `TEXT`           | Branch code as MSSQL sent it (audit / fallback)         |
| `_branch_id`          | `INTEGER`        | FK to `branches.id` — **stable across renames**         |
| `invoice_no`          | `TEXT`           | Bill number                                             |
| `doc_id`              | `TEXT`           | Unique voucher/doc id (part of PK)                      |
| `customer_id`         | `TEXT`           | Customer id at the source                               |
| `cut_name`            | `TEXT`           | Customer/cut name                                       |
| `rso_name`            | `TEXT`           | RSO name                                                |
| `invoice_amt`         | `NUMERIC(14,2)`  | Total bill amount (signed — negative on returns)        |
| `app, cash, cc, …`    | `NUMERIC(14,2)`  | 16 payment-mode columns (signed)                        |
| `raw_row`             | `JSONB`          | Full SP row for debugging                               |
| `synced_at`           | `TIMESTAMPTZ`    | When this row was last refreshed                        |

---

## 5. Backfill & Sync Log

> **Update this section every time you run a manual backfill or experience a sync incident. Otherwise the next person debugging will guess.**

### 5.1 Initial backfill — 2026-05

- **Date**: 2026-05-19
- **Scope**: 2022-01-01 → 2026-05-19 (entire history)
- **Trigger**: User-driven via Reports UI → Payment-Wise Collection
- **Path**: SP output → `reports.service.js paymentWiseCollection` → `storeReportRows` → `replaceDay` per date
- **Outcome**: Initial run silently failed because `result.rows` was used instead of `result.recordset` (mssql library quirk). Fixed in same session. Re-run succeeded.
- **Lesson**: when integrating new MSSQL SPs, always log `result.recordset?.length` after the `exec()` call to confirm data arrived.

### 5.2 Sync-log query for ongoing visibility

```sql
SELECT id, day_key, month_key, sync_kind, source,
       sp_rows, inserted, deleted, status, error,
       started_at, (finished_at - started_at) AS duration
  FROM payments.sync_log
 ORDER BY id DESC
 LIMIT 50;
```

Or via API: `GET /api/payments/status` (admin only).

### 5.3 Heal-queue health

```sql
SELECT status, COUNT(*) AS bills
  FROM payments.branch_heal_queue
 GROUP BY status;
```

A non-empty `stuck` count means manual investigation is needed — those (date, branch) cells have failed 7 retries.

---

## 6. Recovery Playbook

### 6.1 "Server was down for N hours, what now?"

Nothing to do. On boot:

1. `paymentsDaily.js` runs `ensureSchema()` immediately
2. Midnight cron will re-sync the current month at next 00:05
3. Intraday cron will catch up the rolling 3-day window at next 10-min slot
4. Heal cron will detect any missing `(date, branch)` cells beyond the 3-day window and queue them

For long outages (> 14 days), the heal cron's lookback window may miss some dates. Solution:

```sh
# Manual current-month re-sync
curl -X POST $HOST/api/payments/sync-current \
     -H "Authorization: Bearer $TOKEN"

# Specific month re-sync
curl -X POST $HOST/api/payments/sync-month \
     -H "Authorization: Bearer $TOKEN" \
     -H "Content-Type: application/json" \
     -d '{"month":"2026-04"}'

# Range backfill (fire-and-forget — monitor /status)
curl -X POST $HOST/api/payments/backfill \
     -H "Authorization: Bearer $TOKEN" \
     -H "Content-Type: application/json" \
     -d '{"fromMonth":"2022-01","toMonth":"2026-05"}'
```

### 6.2 "One showroom's data is missing for a specific date"

1. Confirm with the dashboard: `Payments → Showroom Health` — the `Missing` count for that showroom
2. Check the heal queue: `SELECT * FROM payments.branch_heal_queue WHERE branch_code = 'XXX' AND status <> 'healed' ORDER BY first_detected_at DESC;`
3. If the queue is empty but data still missing → the SP itself isn't returning rows for that branch on that date. Verify on the MSSQL side.
4. If the queue shows `stuck` → manually re-sync that day via `/api/payments/sync-month`

### 6.3 "Dashboard numbers don't match physical books"

Order of investigation:

1. **Check the cross-check panel** — `Showroom Health` table. `Diff` column shows ₹ gap between sales side and payments side.
2. **Filter to one showroom** — click the row in `Showroom Health` or `Top Showrooms`. Dashboard scopes to that branch.
3. **Compare Gross vs Net** — if `Net << Gross`, returns are eating the headline.
4. **Check returns count** — `Bills Fully Returned` and `Bills Partial Return` in the strip at top.
5. **Drill to bill level** — query `sales.v_bill_payment_check` directly for `match_status = 'MISSING'` or `DIFF`.
6. **As a last resort**: re-run the report for the disputed date range — the report-trigger will refresh those dates in PG without disturbing others.

### 6.4 "A showroom code was renamed in `branches`"

Nothing to do. Every dashboard query reads through `payments.v_collections` which projects the **current** code via JOIN. Historical data instantly reflects the new code. The raw `code` column on `payments.collections` is preserved for audit but never used for analytics.

### 6.5 "MSSQL is down / VPN dropped"

The Node server has a transient-error retry: socket drops, `ECONNCLOSED`, `ETIMEOUT`, etc. are retried once with a fresh pool. Persistent failures bubble up to `sync_log` as `status = 'error'` and the next cron tick retries automatically.

Heal cron picks up any cells the cron missed.

### 6.6 "I need to wipe and re-sync a single date"

```sql
-- Before:
SELECT COUNT(*) FROM payments.collections WHERE invoice_date = '2026-05-18';

-- Wipe (do NOT do this in production without confirming)
DELETE FROM payments.collections WHERE invoice_date = '2026-05-18';
DELETE FROM payments.branch_day_sync WHERE invoice_date = '2026-05-18';
```

Then re-sync via API:

```sh
# Replace one date via the SP — fastest
curl -X POST $HOST/api/payments/sync-month \
     -H "Authorization: Bearer $TOKEN" \
     -H "Content-Type: application/json" \
     -d '{"month":"2026-05"}'
```

(Single-day sync endpoint can be added if this becomes routine.)

---

## 7. Future-Proofing — Don't Break These Invariants

1. **Never group analytics by raw `code`**. Use VIEW's `branch_code`. Otherwise rename-safety is lost.
2. **Never store a derived bill_id as a stored column**. Use the VIEW. A stored generated column with `code || invoice_no` will get stale on rename.
3. **Always update `branch_day_sync` inside the same transaction as the row INSERT**. The heal cron relies on this.
4. **Never use `--no-verify` on commits.** A failed hook means the schema migration / type-check is broken.
5. **Never restart `sunaar-api`** — that's a different project on the same VPS. We restart `sunaar-erp-api` only.
6. **Don't touch the sales pipeline** when extending payments. Sales has its own sync, partitions, healing. Add views in `payments-views.sql` that JOIN to sales data instead.
7. **When adding a new payment mode column**, also:
   - Add it to `payments-schema.sql`
   - Add it to `ALL_MODES` in `paymentsInsights.service.js`
   - Add to `normaliseRow()` in `paymentsStorage.service.js`
   - Add to `payments.v_bill_net` net columns

---

## 8. Quick Reference — API Endpoints

| Method | Path                              | Purpose                                              |
|--------|-----------------------------------|------------------------------------------------------|
| GET    | `/api/payments/insights`          | Per-view dashboard data (KPIs / tables / trends)     |
| GET    | `/api/payments/transactions`      | Paginated raw rows                                   |
| GET    | `/api/payments/bill-health`       | Sales↔Payments per-bill match/diff/missing           |
| GET    | `/api/payments/showrooms`         | Showroom catalog (for filter dropdown)               |
| GET    | `/api/payments/status`            | Admin — sync log, partitions, totals                 |
| POST   | `/api/payments/sync-current`      | Admin — re-sync current month                        |
| POST   | `/api/payments/sync-month`        | Admin — re-sync one month `{ "month": "2026-05" }`   |
| POST   | `/api/payments/backfill`          | Admin — month range backfill `{ "fromMonth", "toMonth" }` |
| GET    | `/api/payments/heal-queue`        | Admin — heal queue diagnostics                       |

### Common query params

| Param         | Values                                           |
|---------------|--------------------------------------------------|
| `view`        | `dashboard` / `gep` / `sls` / `advance` / `booking` / `customer-order` / `others` |
| `from`, `to`  | `YYYY-MM-DD`                                     |
| `net`         | `1` = hide fully-returned bills                  |
| `branchCode`  | Showroom code (e.g. `BR001`) — scopes to one showroom |

---

## 9. Glossary

| Term                  | Meaning                                                              |
|-----------------------|----------------------------------------------------------------------|
| **Gross**             | Sum of positive amounts only (the original sale value)               |
| **Returns**           | Sum of negative amounts only (refunds)                               |
| **Net**               | `Gross + Returns` — what stayed                                      |
| **Fully returned**    | A bill whose `Net = 0` but `Gross > 0`                               |
| **Partial return**    | A bill where `Gross > Net > 0`                                       |
| **Match**             | A sales bill's net value matches the payment side within ₹1          |
| **Diff**              | A sales bill exists in payments but values disagree                  |
| **Missing**           | A sales bill has no row at all on the payments side                  |
| **Heal queue**        | Queue of `(date, branch)` cells that look empty when peers have data |
| **Backoff ladder**    | 10m → 30m → 60m → 2h → 6h → 12h → 24h between heal attempts          |
| **`_branch_id`**      | Stable numeric branch reference — survives showroom renames          |
| **`fy_year`**         | Indian financial year — April to March                               |

---

## 10. Change Log (this document)

| Date       | Author       | What changed                                                 |
|------------|--------------|--------------------------------------------------------------|
| 2026-05-19 | Initial      | First version. Identity model, sync architecture, recovery playbook, schema reference. |
