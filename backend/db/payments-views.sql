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
DROP VIEW IF EXISTS sales.v_bill_payment_check CASCADE;
DROP VIEW IF EXISTS sales.v_bill_net           CASCADE;
DROP VIEW IF EXISTS sales.v_transactions       CASCADE;
DROP VIEW IF EXISTS payments.v_bill_net        CASCADE;
DROP VIEW IF EXISTS payments.v_collections     CASCADE;


/* ═══════════════════════════════════════════════════════════════════════
   1) PAYMENTS — resolved row view
   ═══════════════════════════════════════════════════════════════════════ */
CREATE OR REPLACE VIEW payments.v_collections AS
SELECT
    p.invoice_date,
    /* Resolved branch identity — falls back to raw code when the row
       isn't yet linked to a branches row. */
    COALESCE(b.code, p.code)              AS branch_code,
    COALESCE(b.name, p.code)              AS branch_name,
    p._branch_id,

    /* Fiscal year (April–March). */
    CASE WHEN EXTRACT(MONTH FROM p.invoice_date) >= 4
         THEN EXTRACT(YEAR  FROM p.invoice_date)::int
         ELSE EXTRACT(YEAR  FROM p.invoice_date)::int - 1
    END                                   AS fy_year,

    /* Stable bill key. Use FY + resolved code + invoice_no. */
    (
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
  LEFT JOIN branches b ON b.id = p._branch_id;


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
CREATE OR REPLACE VIEW payments.v_bill_net AS
SELECT
    unique_bill_id,
    fy_year,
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

    /* Legacy raw-invoice metrics — kept for backward compat + debugging.
       MAY OVERSTATE if SP repeats full bill amount on every row. */
    SUM(COALESCE(invoice_amt, 0))::numeric(18,2)        AS net_invoice_amt,
    SUM(GREATEST(COALESCE(invoice_amt, 0), 0))::numeric(18,2) AS gross_invoice_amt,
    SUM(LEAST(COALESCE(invoice_amt, 0), 0))::numeric(18,2)    AS return_invoice_amt,

    /* AUTHORITATIVE total paid for this bill — signed SUM across all 16
       mode columns. This is the number to compare with sales net. */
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
    /* Positive-only portion of total_paid */
    (
        GREATEST(SUM(COALESCE(app,    0)), 0) + GREATEST(SUM(COALESCE(cash,   0)), 0) +
        GREATEST(SUM(COALESCE(cc,     0)), 0) + GREATEST(SUM(COALESCE(cheque, 0)), 0) +
        GREATEST(SUM(COALESCE(cn,     0)), 0) + GREATEST(SUM(COALESCE(credit, 0)), 0) +
        GREATEST(SUM(COALESCE(neft,   0)), 0) + GREATEST(SUM(COALESCE(upi,    0)), 0) +
        GREATEST(SUM(COALESCE(adv,    0)), 0) + GREATEST(SUM(COALESCE(bok,    0)), 0) +
        GREATEST(SUM(COALESCE(coa,    0)), 0) + GREATEST(SUM(COALESCE(gep,    0)), 0) +
        GREATEST(SUM(COALESCE(grn,    0)), 0) + GREATEST(SUM(COALESCE(ibt,    0)), 0) +
        GREATEST(SUM(COALESCE(sep,    0)), 0) + GREATEST(SUM(COALESCE(sls,    0)), 0)
    )::numeric(18,2)                                    AS total_paid_gross,

    /* Per-mode signed net */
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
    SUM(COALESCE(sls,   0))::numeric(18,2)              AS net_sls,

    /* Status flags — anchored on total_paid (the mathematically correct
       number) so SP quirks in `invoice_amt` don't corrupt flags. */
    (
        COUNT(*) FILTER (WHERE
            COALESCE(app,0)+COALESCE(cash,0)+COALESCE(cc,0)+COALESCE(cheque,0)+
            COALESCE(cn,0)+COALESCE(credit,0)+COALESCE(neft,0)+COALESCE(upi,0)+
            COALESCE(adv,0)+COALESCE(bok,0)+COALESCE(coa,0)+COALESCE(gep,0)+
            COALESCE(grn,0)+COALESCE(ibt,0)+COALESCE(sep,0)+COALESCE(sls,0) < 0
        ) > 0
    )                                                   AS has_return,
    (
        (
            SUM(COALESCE(app,0)) + SUM(COALESCE(cash,0)) + SUM(COALESCE(cc,0)) +
            SUM(COALESCE(cheque,0)) + SUM(COALESCE(cn,0)) + SUM(COALESCE(credit,0)) +
            SUM(COALESCE(neft,0)) + SUM(COALESCE(upi,0)) + SUM(COALESCE(adv,0)) +
            SUM(COALESCE(bok,0)) + SUM(COALESCE(coa,0)) + SUM(COALESCE(gep,0)) +
            SUM(COALESCE(grn,0)) + SUM(COALESCE(ibt,0)) + SUM(COALESCE(sep,0)) +
            SUM(COALESCE(sls,0))
        ) = 0
        AND COUNT(*) > 0
    )                                                   AS is_fully_returned,
    (
        (
            SUM(COALESCE(app,0)) + SUM(COALESCE(cash,0)) + SUM(COALESCE(cc,0)) +
            SUM(COALESCE(cheque,0)) + SUM(COALESCE(cn,0)) + SUM(COALESCE(credit,0)) +
            SUM(COALESCE(neft,0)) + SUM(COALESCE(upi,0)) + SUM(COALESCE(adv,0)) +
            SUM(COALESCE(bok,0)) + SUM(COALESCE(coa,0)) + SUM(COALESCE(gep,0)) +
            SUM(COALESCE(grn,0)) + SUM(COALESCE(ibt,0)) + SUM(COALESCE(sep,0)) +
            SUM(COALESCE(sls,0))
        ) > 0
        AND COUNT(*) FILTER (WHERE
            COALESCE(app,0)+COALESCE(cash,0)+COALESCE(cc,0)+COALESCE(cheque,0)+
            COALESCE(cn,0)+COALESCE(credit,0)+COALESCE(neft,0)+COALESCE(upi,0)+
            COALESCE(adv,0)+COALESCE(bok,0)+COALESCE(coa,0)+COALESCE(gep,0)+
            COALESCE(grn,0)+COALESCE(ibt,0)+COALESCE(sep,0)+COALESCE(sls,0) < 0
        ) > 0
    )                                                   AS is_partial_return
  FROM payments.v_collections
 WHERE invoice_no IS NOT NULL AND TRIM(invoice_no) <> ''
 GROUP BY unique_bill_id, fy_year;


/* ═══════════════════════════════════════════════════════════════════════
   3) SALES — resolved row view (mirrors payments.v_collections)
   ═══════════════════════════════════════════════════════════════════════ */
CREATE OR REPLACE VIEW sales.v_transactions AS
SELECT
    s.sale_date,
    COALESCE(b.code, s.code)              AS branch_code,
    COALESCE(b.name, s.code)              AS branch_name,
    s._branch_id,

    CASE WHEN EXTRACT(MONTH FROM s.sale_date) >= 4
         THEN EXTRACT(YEAR  FROM s.sale_date)::int
         ELSE EXTRACT(YEAR  FROM s.sale_date)::int - 1
    END                                   AS fy_year,

    (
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
  LEFT JOIN branches b ON b.id = s._branch_id;


/* ═══════════════════════════════════════════════════════════════════════
   4) SALES — net per bill (qty=+1 sale, qty=-1 return → net)
   ═══════════════════════════════════════════════════════════════════════ */
CREATE OR REPLACE VIEW sales.v_bill_net AS
SELECT
    unique_bill_id,
    fy_year,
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
 GROUP BY unique_bill_id, fy_year;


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
    /* total_paid is the AUTHORITATIVE payment net (SUM of mode columns).
       Use this for the match comparison, not the legacy net_invoice_amt
       which may be inflated by SP repeating full bill amount per voucher row. */
    p.total_paid                                AS pay_net_value,
    p.total_paid_gross                          AS pay_gross_value,
    (p.total_paid - p.total_paid_gross)         AS pay_return_value,
    p.net_invoice_amt                           AS pay_legacy_invoice_net,
    p.is_fully_returned                         AS pay_fully_returned,
    p.is_partial_return                         AS pay_partial_return,

    /* Health flags — anchored on total_paid for reliable diffs. */
    (p.unique_bill_id IS NULL)                  AS missing_in_payments,
    CASE
        WHEN p.unique_bill_id IS NULL THEN NULL
        ELSE (s.net_value - p.total_paid)
    END                                         AS net_value_diff,
    CASE
        WHEN p.unique_bill_id IS NULL THEN 'MISSING'
        WHEN s.is_fully_returned AND p.is_fully_returned THEN 'MATCH'
        WHEN ABS(s.net_value - p.total_paid) < 1 THEN 'MATCH'
        ELSE 'DIFF'
    END                                         AS match_status
  FROM sales.v_bill_net s
  LEFT JOIN payments.v_bill_net p ON p.unique_bill_id = s.unique_bill_id;
