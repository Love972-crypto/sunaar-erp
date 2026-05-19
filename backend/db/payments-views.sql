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
    SUM(COALESCE(invoice_amt, 0))::numeric(18,2)        AS net_invoice_amt,
    SUM(GREATEST(COALESCE(invoice_amt, 0), 0))::numeric(18,2) AS gross_invoice_amt,
    SUM(LEAST(COALESCE(invoice_amt, 0), 0))::numeric(18,2)    AS return_invoice_amt,
    /* Net per payment mode */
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
    /* Status flags */
    (COUNT(*) FILTER (WHERE COALESCE(invoice_amt, 0) < 0) > 0)  AS has_return,
    (
        SUM(COALESCE(invoice_amt, 0)) = 0
        AND COUNT(*) FILTER (WHERE COALESCE(invoice_amt, 0) <> 0) > 0
    )                                                   AS is_fully_returned,
    (
        SUM(COALESCE(invoice_amt, 0)) > 0
        AND COUNT(*) FILTER (WHERE COALESCE(invoice_amt, 0) < 0) > 0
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
    p.net_invoice_amt                           AS pay_net_value,
    p.gross_invoice_amt                         AS pay_gross_value,
    p.return_invoice_amt                        AS pay_return_value,
    p.is_fully_returned                         AS pay_fully_returned,
    p.is_partial_return                         AS pay_partial_return,

    /* Health flags — surface mismatches to the dashboard. */
    (p.unique_bill_id IS NULL)                  AS missing_in_payments,
    CASE
        WHEN p.unique_bill_id IS NULL THEN NULL
        ELSE (s.net_value - p.net_invoice_amt)
    END                                         AS net_value_diff,
    CASE
        WHEN p.unique_bill_id IS NULL THEN 'MISSING'
        WHEN ABS(s.net_value - p.net_invoice_amt) < 1 THEN 'MATCH'
        WHEN s.is_fully_returned AND p.is_fully_returned THEN 'MATCH'
        ELSE 'DIFF'
    END                                         AS match_status
  FROM sales.v_bill_net s
  LEFT JOIN payments.v_bill_net p ON p.unique_bill_id = s.unique_bill_id;
