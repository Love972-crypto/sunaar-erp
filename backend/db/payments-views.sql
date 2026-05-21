/* ───────────────────────────────────────────────────────────────────────
   Payments + Sales analytical VIEWs — rename-safe identifiers.

   Why this file exists
   ────────────────────
   Showroom codes can change in the `branches` (showrooms) table. The
   raw `code` column in payments.collections / sales.transactions is
   whatever the MSSQL feed sent — it does NOT auto-update when a code
   is renamed. To keep identity stable, we resolve codes through
   `branches.id` (numeric, stable) and project the CURRENT code/name
   back via JOIN. A simple rename in `branches` cascades everywhere
   without touching any historical row.

   Two unique business keys per row:
     - `unique_bill_id`     = FY-year || '/' || resolved_code || '/' || invoice_no
     - `unique_customer_id` = resolved_code || '/' || customer_id

   FY-year = invoice month >= 4 ? year : year-1  (Indian FY: Apr–Mar).
   Choosing FY-year keeps the invoice-number reset behaviour from
   colliding across financial years.

   Net-bill VIEWs aggregate every row sharing the same unique_bill_id
   so a sale-then-return pair nets to zero automatically.

   All VIEWs are read-only and recompute on every query — completely
   dynamic.
   ─────────────────────────────────────────────────────────────────── */


/* ═══════════════════════════════════════════════════════════════════════
   0) DROP existing views in reverse-dependency order.

   PostgreSQL's CREATE OR REPLACE VIEW rejects column ordering changes —
   it only allows APPENDING new columns at the end. When we add columns
   in the middle of a view (e.g. inserting total_paid before net_app),
   CREATE OR REPLACE fails silently inside the bootstrap try/catch, the
   old view definition stays, and analytics queries that reference the
   new columns fail with "column does not exist" → 500.

   Dropping first sidesteps this entirely. CASCADE drops any dependent
   views which we re-create below. VIEWs hold no data so this is safe.
   ═══════════════════════════════════════════════════════════════════════ */
/* Cheap regular views — always recreated. */
DROP VIEW IF EXISTS sales.v_bill_payment_check CASCADE;
DROP VIEW IF EXISTS sales.v_transactions       CASCADE;
DROP VIEW IF EXISTS payments.v_collections     CASCADE;

/* One-time transition: if a prior deploy left these as REGULAR views
   (when they should now be MATERIALIZED), drop them so the matview
   create below can run cleanly. We do NOT drop existing matviews — they
   are preserved across boots, refreshed by the JS layer post-sync. */
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_views WHERE schemaname='payments' AND viewname='v_bill_origin') THEN
        DROP VIEW payments.v_bill_origin CASCADE;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_views WHERE schemaname='payments' AND viewname='v_bill_net') THEN
        DROP VIEW payments.v_bill_net CASCADE;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_views WHERE schemaname='sales' AND viewname='v_bill_net') THEN
        DROP VIEW sales.v_bill_net CASCADE;
    END IF;
END
$$;


/* ═══════════════════════════════════════════════════════════════════════
   1a) BILL-ORIGIN HELPER — earliest occurrence of each (branch, invno).

   A return entry may appear in a LATER FY than the original sale (e.g.
   sale on 31-Mar-2026 = FY 2025, return on 19-May-2026 = FY 2026).
   If `unique_bill_id` used each row's own fy_year, the sale and return
   would end up with DIFFERENT ids and would not net together.

   This view scans BOTH `payments.collections` and `sales.transactions`
   to find the absolute earliest date for every (branch, invoice_no)
   pair, then derives the bill's canonical FY year from that earliest
   date. Both `payments.v_collections` and `sales.v_transactions`
   LEFT-JOIN this view to project `bill_fy_year` onto every row — so
   sale and return rows of the same bill always share one
   `unique_bill_id`, regardless of when the return happened.
   ═══════════════════════════════════════════════════════════════════════ */
/* MATERIALIZED so the (branch_code, invoice_no) → first_date lookup
   doesn't re-scan both tables on every dashboard query. Refreshed by
   the JS layer after each sync (~10 min cadence).

   IF NOT EXISTS — once created, kept across boots. To change the SQL,
   manually `DROP MATERIALIZED VIEW payments.v_bill_origin CASCADE;` then
   restart so the view rebuilds. */
CREATE MATERIALIZED VIEW IF NOT EXISTS payments.v_bill_origin AS
WITH combined AS (
    SELECT UPPER(COALESCE(b.code, p.code)) AS branch_code,
           p.invoice_no                    AS invoice_no,
           p.invoice_date                  AS d
      FROM payments.collections p
      LEFT JOIN core.branches b ON b.id = p._branch_id
     WHERE p.invoice_no IS NOT NULL AND TRIM(p.invoice_no) <> ''
    UNION ALL
    SELECT UPPER(COALESCE(b.code, s.code)) AS branch_code,
           s.invno                          AS invoice_no,
           s.sale_date                      AS d
      FROM sales.transactions s
      LEFT JOIN core.branches b ON b.id = s._branch_id
     WHERE s.invno IS NOT NULL AND TRIM(s.invno) <> ''
)
SELECT branch_code,
       invoice_no,
       MIN(d)                              AS first_bill_date,
       MAX(d)                              AS last_seen_date,
       CASE WHEN EXTRACT(MONTH FROM MIN(d)) >= 4
            THEN EXTRACT(YEAR  FROM MIN(d))::int
            ELSE EXTRACT(YEAR  FROM MIN(d))::int - 1
       END                                 AS bill_fy_year
  FROM combined
 GROUP BY branch_code, invoice_no;

/* UNIQUE index — required for REFRESH MATERIALIZED VIEW CONCURRENTLY. */
CREATE UNIQUE INDEX IF NOT EXISTS ix_v_bill_origin_pk
    ON payments.v_bill_origin (branch_code, invoice_no);


/* ═══════════════════════════════════════════════════════════════════════
   1b) PAYMENTS — resolved row view
   ═══════════════════════════════════════════════════════════════════════ */
CREATE OR REPLACE VIEW payments.v_collections AS
SELECT
    p.invoice_date,
    /* Resolved branch identity — falls back to raw code when the row
       isn't yet linked to a branches row. */
    COALESCE(b.code, p.code)              AS branch_code,
    COALESCE(b.name, p.code)              AS branch_name,
    p._branch_id,

    /* Row-level FY — for analytical bucketing on the row's own date. */
    CASE WHEN EXTRACT(MONTH FROM p.invoice_date) >= 4
         THEN EXTRACT(YEAR  FROM p.invoice_date)::int
         ELSE EXTRACT(YEAR  FROM p.invoice_date)::int - 1
    END                                   AS fy_year,

    /* Bill-level FY — derived from earliest occurrence ACROSS sales+payments.
       This ensures a sale + return spanning the April-1 boundary still
       share one unique_bill_id. */
    COALESCE(o.bill_fy_year,
        CASE WHEN EXTRACT(MONTH FROM p.invoice_date) >= 4
             THEN EXTRACT(YEAR  FROM p.invoice_date)::int
             ELSE EXTRACT(YEAR  FROM p.invoice_date)::int - 1
        END
    )                                     AS bill_fy_year,
    o.first_bill_date                     AS bill_first_date,

    /* Stable bill key. Uses BILL's canonical FY (not row's own FY). */
    COALESCE(o.bill_fy_year,
        CASE WHEN EXTRACT(MONTH FROM p.invoice_date) >= 4
             THEN EXTRACT(YEAR  FROM p.invoice_date)::int
             ELSE EXTRACT(YEAR  FROM p.invoice_date)::int - 1
        END
    )::text
      || '/' || UPPER(COALESCE(b.code, p.code))
      || '/' || COALESCE(p.invoice_no, '')                  AS unique_bill_id,

    /* Stable customer key — code + customer_id. */
    UPPER(COALESCE(b.code, p.code))
      || '/' || COALESCE(p.customer_id, '')                 AS unique_customer_id,

    p.invoice_no,
    p.doc_id,
    p.rownumber,
    p.customer_id,
    p.cut_name,
    p.rso_name,
    p.invoice_amt,
    p.app, p.cash, p.cc, p.cheque, p.cn, p.credit, p.neft, p.upi,
    p.adv, p.bok, p.coa, p.gep, p.grn, p.ibt, p.sep, p.sls,
    p.synced_at,
    p.raw_row
  FROM payments.collections p
  LEFT JOIN core.branches b ON b.id = p._branch_id
  LEFT JOIN payments.v_bill_origin o
         ON o.branch_code = UPPER(COALESCE(b.code, p.code))
        AND o.invoice_no  = p.invoice_no;


/* ═══════════════════════════════════════════════════════════════════════
   2) PAYMENTS — net per bill (sale + return collapsed)

   IMPORTANT: SP `sp_PaymentWiseCollection` returns ONE ROW PER VOUCHER for
   a bill. Each row carries a fragment of the bill in the mode columns
   (gep/cash/cc/...). The `invoice_amt` column behaviour varies by source
   schema — it may be the per-voucher amount OR the full bill amount
   repeated on every row.

   To avoid the "invoice_amt × row_count" inflation, we compute the
   authoritative `total_paid` as the SUM of all 16 mode columns across
   all rows of the bill. This is mathematically guaranteed to equal the
   actual money flow regardless of how the SP shapes `invoice_amt`.

   Returns flow naturally as negative because the mode columns are signed.
   ═══════════════════════════════════════════════════════════════════════ */
/* CRITICAL DESIGN NOTE — Returns come from SALES, not payments.

   The MSSQL SP `sp_PaymentWiseCollection` does NOT emit a row when a bill
   is returned. The original sale's voucher row stays in payments.collections
   with positive amounts forever. Returns are only visible on the SALES side
   (sales.transactions has qty = -1 rows with signed values).

   To make the payments dashboard match sales totals, we LEFT-JOIN every
   bill in payments to its sales-side return aggregate. The `net_corrected`
   column subtracts the sales return from the payment gross:

       net_corrected = total_paid + sales_return_value
                                      (negative, so it subtracts)

   We aggregate sales returns directly from `sales.transactions` inside a
   CTE so this view has no ordering dependency on `sales.v_bill_net`.

   MATERIALIZED — full-table CTEs make this expensive to compute on every
   query. Refreshed by the JS layer after each sync (~10 min cadence).
   IF NOT EXISTS — kept across boots. */
CREATE MATERIALIZED VIEW IF NOT EXISTS payments.v_bill_net AS
WITH sales_returns AS (
    /* Per-bill sale aggregates from the sales table — used to subtract
       returns from payment totals. Keys match the unique_bill_id format
       used by payments.v_collections (FY-year || branch_code || invno). */
    SELECT
        COALESCE(o.bill_fy_year,
            CASE WHEN EXTRACT(MONTH FROM s.sale_date) >= 4
                 THEN EXTRACT(YEAR  FROM s.sale_date)::int
                 ELSE EXTRACT(YEAR  FROM s.sale_date)::int - 1
            END
        )::text
          || '/' || UPPER(COALESCE(b.code, s.code))
          || '/' || COALESCE(s.invno, '')                AS unique_bill_id,
        SUM(COALESCE(s.qty, 0) * COALESCE(s.finalsalepricewithtax, 0))::numeric(18,2)
                                                         AS sale_net_value,
        SUM(GREATEST(COALESCE(s.qty, 0), 0) * COALESCE(s.finalsalepricewithtax, 0))::numeric(18,2)
                                                         AS sale_gross_value,
        SUM(LEAST(COALESCE(s.qty, 0), 0) * COALESCE(s.finalsalepricewithtax, 0))::numeric(18,2)
                                                         AS sale_return_value,
        BOOL_OR(COALESCE(s.qty, 0) < 0)                  AS sale_has_return,
        (SUM(COALESCE(s.qty, 0) * COALESCE(s.finalsalepricewithtax, 0)) = 0
         AND COUNT(*) > 0)                               AS sale_fully_returned,
        (SUM(COALESCE(s.qty, 0) * COALESCE(s.finalsalepricewithtax, 0)) > 0
         AND BOOL_OR(COALESCE(s.qty, 0) < 0))            AS sale_partial_return,
        SUM(COALESCE(s.qty, 0))::int                     AS sale_net_qty,
        MIN(s.sale_date)                                 AS sale_first_date,
        MAX(s.sale_date)                                 AS sale_last_date
      FROM sales.transactions s
      LEFT JOIN core.branches b ON b.id = s._branch_id
      LEFT JOIN payments.v_bill_origin o
             ON o.branch_code = UPPER(COALESCE(b.code, s.code))
            AND o.invoice_no  = s.invno
     WHERE s.invno IS NOT NULL AND TRIM(s.invno) <> ''
     GROUP BY 1
),
pay_agg AS (
    SELECT
        unique_bill_id,
        MAX(bill_fy_year)                                   AS fy_year,
        MAX(bill_first_date)                                AS bill_first_date,
        MAX(branch_code)                                    AS branch_code,
        MAX(branch_name)                                    AS branch_name,
        MAX(_branch_id)                                     AS _branch_id,
        MAX(invoice_no)                                     AS invoice_no,
        MIN(invoice_date)                                   AS first_date,
        MAX(invoice_date)                                   AS last_date,
        MAX(customer_id)                                    AS customer_id,
        MAX(cut_name)                                       AS cut_name,
        MAX(unique_customer_id)                             AS unique_customer_id,
        MAX(rso_name)                                       AS rso_name,
        COUNT(*)::int                                       AS doc_count,
        SUM(COALESCE(invoice_amt, 0))::numeric(18,2)        AS net_invoice_amt,
        SUM(GREATEST(COALESCE(invoice_amt, 0), 0))::numeric(18,2)
                                                            AS gross_invoice_amt,
        SUM(LEAST(COALESCE(invoice_amt, 0), 0))::numeric(18,2)
                                                            AS return_invoice_amt,
        /* Total paid via modes — payments side gross (no returns from SP). */
        (
            SUM(COALESCE(app,    0)) + SUM(COALESCE(cash,   0)) +
            SUM(COALESCE(cc,     0)) + SUM(COALESCE(cheque, 0)) +
            SUM(COALESCE(cn,     0)) + SUM(COALESCE(credit, 0)) +
            SUM(COALESCE(neft,   0)) + SUM(COALESCE(upi,    0)) +
            SUM(COALESCE(adv,    0)) + SUM(COALESCE(bok,    0)) +
            SUM(COALESCE(coa,    0)) + SUM(COALESCE(gep,    0)) +
            SUM(COALESCE(grn,    0)) + SUM(COALESCE(ibt,    0)) +
            SUM(COALESCE(sep,    0)) + SUM(COALESCE(sls,    0))
        )::numeric(18,2)                                    AS total_paid,
        SUM(COALESCE(app,   0))::numeric(18,2)              AS net_app,
        SUM(COALESCE(cash,  0))::numeric(18,2)              AS net_cash,
        SUM(COALESCE(cc,    0))::numeric(18,2)              AS net_cc,
        SUM(COALESCE(cheque,0))::numeric(18,2)              AS net_cheque,
        SUM(COALESCE(cn,    0))::numeric(18,2)              AS net_cn,
        SUM(COALESCE(credit,0))::numeric(18,2)              AS net_credit,
        SUM(COALESCE(neft,  0))::numeric(18,2)              AS net_neft,
        SUM(COALESCE(upi,   0))::numeric(18,2)              AS net_upi,
        SUM(COALESCE(adv,   0))::numeric(18,2)              AS net_adv,
        SUM(COALESCE(bok,   0))::numeric(18,2)              AS net_bok,
        SUM(COALESCE(coa,   0))::numeric(18,2)              AS net_coa,
        SUM(COALESCE(gep,   0))::numeric(18,2)              AS net_gep,
        SUM(COALESCE(grn,   0))::numeric(18,2)              AS net_grn,
        SUM(COALESCE(ibt,   0))::numeric(18,2)              AS net_ibt,
        SUM(COALESCE(sep,   0))::numeric(18,2)              AS net_sep,
        SUM(COALESCE(sls,   0))::numeric(18,2)              AS net_sls
      FROM payments.v_collections
     WHERE invoice_no IS NOT NULL AND TRIM(invoice_no) <> ''
     GROUP BY unique_bill_id
)
SELECT
    p.unique_bill_id, p.fy_year, p.bill_first_date,
    p.branch_code, p.branch_name, p._branch_id,
    p.invoice_no, p.first_date, p.last_date,
    p.customer_id, p.cut_name, p.unique_customer_id,
    p.rso_name, p.doc_count,
    p.net_invoice_amt, p.gross_invoice_amt, p.return_invoice_amt,
    p.total_paid,
    /* total_paid_gross = total_paid for the no-return case, since
       payments side carries no negative entries. Returns are sourced
       from sales below. */
    p.total_paid                                                    AS total_paid_gross,
    p.net_app, p.net_cash, p.net_cc, p.net_cheque, p.net_cn,
    p.net_credit, p.net_neft, p.net_upi, p.net_adv, p.net_bok,
    p.net_coa, p.net_gep, p.net_grn, p.net_ibt, p.net_sep, p.net_sls,

    /* ── Sales-side return correction (authoritative) ─────────────── */
    COALESCE(sr.sale_return_value, 0)::numeric(18,2)                AS sales_return_value,
    COALESCE(sr.sale_gross_value,  p.total_paid)::numeric(18,2)     AS sales_gross_value,
    COALESCE(sr.sale_net_value,    p.total_paid)::numeric(18,2)     AS sales_net_value,
    COALESCE(sr.sale_has_return,     false)                          AS has_return,
    COALESCE(sr.sale_fully_returned, false)                          AS is_fully_returned,
    COALESCE(sr.sale_partial_return, false)                          AS is_partial_return,
    COALESCE(sr.sale_net_qty, NULL)                                  AS sale_net_qty,
    sr.sale_first_date,
    sr.sale_last_date,

    /* NET CORRECTED = payment gross + sales-side return (signed). This is
       the headline number the dashboard should show. By construction it
       equals `sales.v_bill_net.net_value` when both sides have data. */
    (p.total_paid + COALESCE(sr.sale_return_value, 0))::numeric(18,2)
                                                                    AS net_corrected
  FROM pay_agg p
  LEFT JOIN sales_returns sr ON sr.unique_bill_id = p.unique_bill_id;

/* UNIQUE index — required for REFRESH MATERIALIZED VIEW CONCURRENTLY.
   Other indexes accelerate the dashboard's date + branch filters. */
CREATE UNIQUE INDEX IF NOT EXISTS ix_pay_bill_net_pk
    ON payments.v_bill_net (unique_bill_id);
CREATE INDEX IF NOT EXISTS ix_pay_bill_net_dates
    ON payments.v_bill_net (last_date, first_date);
CREATE INDEX IF NOT EXISTS ix_pay_bill_net_branch
    ON payments.v_bill_net (branch_code);
CREATE INDEX IF NOT EXISTS ix_pay_bill_net_customer
    ON payments.v_bill_net (unique_customer_id);


/* ═══════════════════════════════════════════════════════════════════════
   3) SALES — resolved row view (mirrors payments.v_collections)

   Uses the SAME `payments.v_bill_origin` helper so that `unique_bill_id`
   anchors on the bill's first occurrence date across BOTH tables. This
   makes cross-FY returns net together (a sale on 31-Mar-2026 and its
   return on 19-May-2026 share `bill_fy_year=2025` here).
   ═══════════════════════════════════════════════════════════════════════ */
CREATE OR REPLACE VIEW sales.v_transactions AS
SELECT
    s.sale_date,
    COALESCE(b.code, s.code)              AS branch_code,
    COALESCE(b.name, s.code)              AS branch_name,
    s._branch_id,

    /* Row-level FY — for analytical bucketing on the row's own date. */
    CASE WHEN EXTRACT(MONTH FROM s.sale_date) >= 4
         THEN EXTRACT(YEAR  FROM s.sale_date)::int
         ELSE EXTRACT(YEAR  FROM s.sale_date)::int - 1
    END                                   AS fy_year,

    /* Bill-level FY — from cross-table earliest occurrence. */
    COALESCE(o.bill_fy_year,
        CASE WHEN EXTRACT(MONTH FROM s.sale_date) >= 4
             THEN EXTRACT(YEAR  FROM s.sale_date)::int
             ELSE EXTRACT(YEAR  FROM s.sale_date)::int - 1
        END
    )                                     AS bill_fy_year,
    o.first_bill_date                     AS bill_first_date,

    /* Stable bill key — uses BILL's canonical FY. */
    COALESCE(o.bill_fy_year,
        CASE WHEN EXTRACT(MONTH FROM s.sale_date) >= 4
             THEN EXTRACT(YEAR  FROM s.sale_date)::int
             ELSE EXTRACT(YEAR  FROM s.sale_date)::int - 1
        END
    )::text
      || '/' || UPPER(COALESCE(b.code, s.code))
      || '/' || COALESCE(s.invno, '')                       AS unique_bill_id,

    s.invno,
    s.ordertype,
    s.tagid,
    s.qty,
    s._main_category,
    s.mastercat,
    s.productcat,
    s.cat,
    s.nw, s.gw, s.dmdwt,
    s.finalsalepricewithtax,
    s.taxamount, s.totaldiscount,
    s.rsoname,
    s.vendorname,
    s.sourcename,
    s.grndate
  FROM sales.transactions s
  LEFT JOIN core.branches b ON b.id = s._branch_id
  LEFT JOIN payments.v_bill_origin o
         ON o.branch_code = UPPER(COALESCE(b.code, s.code))
        AND o.invoice_no  = s.invno;


/* ═══════════════════════════════════════════════════════════════════════
   4) SALES — net per bill (qty=+1 sale, qty=-1 return → net)
   ═══════════════════════════════════════════════════════════════════════ */
/* MATERIALIZED — sales.transactions is the biggest table; aggregating
   it for every dashboard query is too slow. Refreshed by the JS layer
   after each sync (~10 min cadence). IF NOT EXISTS — kept across boots. */
CREATE MATERIALIZED VIEW IF NOT EXISTS sales.v_bill_net AS
SELECT
    unique_bill_id,
    MAX(bill_fy_year)                                   AS fy_year,
    MAX(bill_first_date)                                AS bill_first_date,
    MAX(branch_code)                                    AS branch_code,
    MAX(branch_name)                                    AS branch_name,
    MAX(_branch_id)                                     AS _branch_id,
    MAX(invno)                                          AS invno,
    MIN(sale_date)                                      AS first_date,
    MAX(sale_date)                                      AS last_date,
    MAX(rsoname)                                        AS rso_name,
    SUM(COALESCE(qty, 0))::int                          AS net_qty,
    SUM(GREATEST(COALESCE(qty, 0), 0))::int             AS sale_qty,
    SUM(LEAST(COALESCE(qty, 0), 0))::int                AS return_qty,
    SUM(COALESCE(qty, 0) * COALESCE(finalsalepricewithtax, 0))::numeric(18,2)
                                                        AS net_value,
    SUM(GREATEST(COALESCE(qty, 0), 0) * COALESCE(finalsalepricewithtax, 0))::numeric(18,2)
                                                        AS gross_value,
    SUM(LEAST(COALESCE(qty, 0), 0) * COALESCE(finalsalepricewithtax, 0))::numeric(18,2)
                                                        AS return_value,
    (COUNT(*) FILTER (WHERE qty < 0) > 0)               AS has_return,
    (
        SUM(COALESCE(qty, 0)) = 0
        AND COUNT(*) FILTER (WHERE qty <> 0) > 0
    )                                                   AS is_fully_returned,
    (
        SUM(COALESCE(qty, 0)) > 0
        AND COUNT(*) FILTER (WHERE qty < 0) > 0
    )                                                   AS is_partial_return
  FROM sales.v_transactions
 WHERE invno IS NOT NULL AND TRIM(invno) <> ''
 GROUP BY unique_bill_id;

CREATE UNIQUE INDEX IF NOT EXISTS ix_sales_bill_net_pk
    ON sales.v_bill_net (unique_bill_id);
CREATE INDEX IF NOT EXISTS ix_sales_bill_net_dates
    ON sales.v_bill_net (last_date, first_date);
CREATE INDEX IF NOT EXISTS ix_sales_bill_net_branch
    ON sales.v_bill_net (branch_code);


/* ═══════════════════════════════════════════════════════════════════════
   5) CROSS-CHECK — sales bills with payment status

   Left-joins sales.v_bill_net to payments.v_bill_net by unique_bill_id
   so the user can see: did the payment side capture the same bill?
   Did the return flow through to payments?
   ═══════════════════════════════════════════════════════════════════════ */
CREATE OR REPLACE VIEW sales.v_bill_payment_check AS
SELECT
    s.unique_bill_id,
    s.fy_year,
    s.branch_code,
    s.branch_name,
    s.invno,
    s.first_date                                AS sale_first_date,
    s.last_date                                 AS sale_last_date,
    s.net_qty,
    s.net_value                                 AS sale_net_value,
    s.gross_value                               AS sale_gross_value,
    s.return_value                              AS sale_return_value,
    s.is_fully_returned                         AS sale_fully_returned,
    s.is_partial_return                         AS sale_partial_return,

    p.first_date                                AS pay_first_date,
    p.last_date                                 AS pay_last_date,
    /* net_corrected = payment gross + sales-side return. By construction
       this equals sales.net_value when both sides have full data. */
    p.net_corrected                             AS pay_net_value,
    p.total_paid                                AS pay_gross_value,
    p.sales_return_value                        AS pay_return_value,
    p.total_paid                                AS pay_total_paid,
    p.net_invoice_amt                           AS pay_legacy_invoice_net,
    p.is_fully_returned                         AS pay_fully_returned,
    p.is_partial_return                         AS pay_partial_return,

    /* Health flags — anchored on net_corrected for reliable diffs. */
    (p.unique_bill_id IS NULL)                  AS missing_in_payments,
    CASE
        WHEN p.unique_bill_id IS NULL THEN NULL
        ELSE (s.net_value - p.net_corrected)
    END                                         AS net_value_diff,
    CASE
        WHEN p.unique_bill_id IS NULL THEN 'MISSING'
        WHEN ABS(s.net_value - p.net_corrected) < 1 THEN 'MATCH'
        ELSE 'DIFF'
    END                                         AS match_status
  FROM sales.v_bill_net s
  LEFT JOIN payments.v_bill_net p ON p.unique_bill_id = s.unique_bill_id;
