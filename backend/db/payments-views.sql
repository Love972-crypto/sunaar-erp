/* ───────────────────────────────────────────────────────────────────────
   Payments + Sales analytical VIEWs — rename-STABLE identifiers.

   v3 design (May 2026):
     - Internal unique keys use `_branch_id::text` (numeric, never
       changes when a showroom is renamed in `core.branches`):
         unique_bill_id     = fy_year || '/' || _branch_id || '/' || invoice_no
         unique_customer_id = _branch_id || '/' || customer_id
       These are for JOIN / dedup / aggregation only — never for UI.
     - For UI / dashboards / tables, show the RAW SP identifiers:
         invoice_no   (e.g. "1304")
         customer_id  (e.g. "2215")
       Branch identity for display = `branch_code` (current code via JOIN).
     - `payments.v_bill_origin` matview is keyed on `(_branch_id,
       invoice_no)` — rename-immune.

   Standardised view column headers (same across crm/payments/sales):
       branch_id, branch_code, branch_name,
       invoice_no, customer_id, customer_name,
       rso_name, rso_emp_code, rso_name_raw,
       unique_bill_id, unique_customer_id.
   Legacy aliases (`invno`, `rsoname`, `cut_name`) are kept on the
   sales/payments views so existing app queries continue to work.

   FY-year = invoice month >= 4 ? year : year-1  (Indian FY: Apr–Mar).

   Net-bill VIEWs aggregate every row sharing the same unique_bill_id
   so a sale-then-return pair nets to zero automatically.

   All VIEWs are read-only and recompute on every query — completely
   dynamic. Matviews are refreshed by the JS layer post-sync.
   ─────────────────────────────────────────────────────────────────── */


/* ═══════════════════════════════════════════════════════════════════════
   0) DROP existing views in reverse-dependency order.

   PostgreSQL's CREATE OR REPLACE VIEW rejects column ordering changes —
   dropping first sidesteps that. CASCADE drops any dependent views which
   are re-created below.
   ═══════════════════════════════════════════════════════════════════════ */
DROP VIEW IF EXISTS sales.v_bill_payment_check CASCADE;
DROP VIEW IF EXISTS sales.v_transactions       CASCADE;
DROP VIEW IF EXISTS payments.v_collections     CASCADE;

/* One-shot v2 migration: drop the old matviews so the IF NOT EXISTS
   CREATEs below rebuild them with _branch_id-based keys. Guarded by
   payments.system_flags so re-runs don't re-drop. */
DO $migrate_matviews_v2$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM payments.system_flags WHERE flag = 'unique_keys_v2_branch_id_views') THEN
        DROP MATERIALIZED VIEW IF EXISTS payments.v_bill_origin CASCADE;
        DROP MATERIALIZED VIEW IF EXISTS payments.v_bill_net    CASCADE;
        DROP MATERIALIZED VIEW IF EXISTS sales.v_bill_net       CASCADE;
        INSERT INTO payments.system_flags (flag, note)
        VALUES ('unique_keys_v2_branch_id_views',
                'Dropped matviews so they rebuild with _branch_id-based unique keys.');
        RAISE NOTICE 'Dropped payments/sales matviews for v2 rebuild on _branch_id keys.';
    END IF;
END
$migrate_matviews_v2$;

/* v3 migration (2026-05-23): add fy_year to v_bill_origin key.
   Pre-v3 the matview merged (_branch_id, invoice_no) across FY years.
   Since SP resets invoice numbers each April 1st, 63.8% of pairs were
   wrongly collapsed (different customers, same invno across years). All
   dependent views inherited wrong unique_bill_id, wrong bill_first_date,
   inflated sale_net_value. The fix groups by (fy_year, _branch_id,
   invoice_no) so each FY's bill is distinct.
   Edge case accepted: a sale on 31-Mar with a return on 5-Apr crosses
   FY → 2 separate unique_bill_ids. Statistically rare; revisit later. */
DO $migrate_matviews_v3$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM payments.system_flags WHERE flag = 'unique_keys_v3_fy_in_origin_key') THEN
        DROP MATERIALIZED VIEW IF EXISTS payments.v_bill_origin CASCADE;
        DROP MATERIALIZED VIEW IF EXISTS payments.v_bill_net    CASCADE;
        DROP MATERIALIZED VIEW IF EXISTS sales.v_bill_net       CASCADE;
        INSERT INTO payments.system_flags (flag, note)
        VALUES ('unique_keys_v3_fy_in_origin_key',
                'Re-keyed v_bill_origin on (fy_year, _branch_id, invoice_no) — fixes invno-reuse collisions across FYs.');
        RAISE NOTICE 'Dropped payments/sales matviews for v3 rebuild on fy-year-aware keys.';
    END IF;
END
$migrate_matviews_v3$;

/* W2-04 (2026-09-14): payments.v_bill_net gains customer_identity_count and
   linked_unique_customer_id, appended after every existing column. The
   DROP VIEW payments.v_collections CASCADE above already rebuilds this
   matview on each apply; this guard keeps the rebuild explicit if that drop
   order ever changes, so an old matview can never hide the new columns. */
DO $bill_net_identity_v1$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_class
                WHERE oid = to_regclass('payments.v_bill_net') AND relkind = 'm')
       AND NOT EXISTS (SELECT 1 FROM pg_attribute
                        WHERE attrelid = to_regclass('payments.v_bill_net')
                          AND attname = 'linked_unique_customer_id'
                          AND NOT attisdropped) THEN
        DROP MATERIALIZED VIEW payments.v_bill_net CASCADE;
        RAISE NOTICE 'Dropped payments.v_bill_net to rebuild with deterministic customer identity columns.';
    END IF;
END
$bill_net_identity_v1$;

/* Legacy transition (kept from v1): if a prior deploy left these as
   REGULAR views (when they should now be MATERIALIZED), drop them. */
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
   1a) BILL-ORIGIN HELPER — earliest occurrence of each (fy, branch, invno).

   v3 key: includes `fy_year` because SP resets invoice numbers every
   April 1st at each branch. CHK invno "1949" in FY 2022 is a different
   customer than CHK invno "1949" in FY 2026 — pre-v3 they were
   merged, inflating bill values and breaking match logic for 63.8% of
   bills.

   Each row's fy_year is computed from its own date (invoice_date for
   payment rows, sale_date for sales rows). Then we GROUP BY
   (fy_year, _branch_id, invoice_no) so each FY's bill is a distinct
   row.

   Edge case accepted: a sale on 31-Mar with a return on 5-Apr crosses
   FY → 2 separate unique_bill_ids. Statistically rare (data analysis
   showed only 1 same-customer multi-FY pair out of 19,118).
   ═══════════════════════════════════════════════════════════════════════ */
CREATE MATERIALIZED VIEW IF NOT EXISTS payments.v_bill_origin AS
WITH combined AS (
    SELECT p._branch_id,
           p.invoice_no   AS invoice_no,
           p.invoice_date AS d,
           CASE WHEN EXTRACT(MONTH FROM p.invoice_date) >= 4
                THEN EXTRACT(YEAR  FROM p.invoice_date)::int
                ELSE EXTRACT(YEAR  FROM p.invoice_date)::int - 1
           END            AS fy_year
      FROM payments.collections p
     WHERE p._branch_id IS NOT NULL
       AND p.invoice_no IS NOT NULL AND TRIM(p.invoice_no) <> ''
    UNION ALL
    SELECT s._branch_id,
           s.invno     AS invoice_no,
           s.sale_date AS d,
           CASE WHEN EXTRACT(MONTH FROM s.sale_date) >= 4
                THEN EXTRACT(YEAR  FROM s.sale_date)::int
                ELSE EXTRACT(YEAR  FROM s.sale_date)::int - 1
           END         AS fy_year
      FROM sales.transactions s
     WHERE s._branch_id IS NOT NULL
       AND s.invno IS NOT NULL AND TRIM(s.invno) <> ''
)
SELECT fy_year                 AS bill_fy_year,
       _branch_id,
       invoice_no,
       MIN(d)                  AS first_bill_date,
       MAX(d)                  AS last_seen_date
  FROM combined
 GROUP BY fy_year, _branch_id, invoice_no;

/* UNIQUE index — required for REFRESH MATERIALIZED VIEW CONCURRENTLY.
   Includes fy_year now so each FY's bill is a separate row. */
CREATE UNIQUE INDEX IF NOT EXISTS ix_v_bill_origin_pk
    ON payments.v_bill_origin (bill_fy_year, _branch_id, invoice_no);

/* Secondary index used by JOIN clauses that filter on (_branch_id, invoice_no)
   then narrow by fy_year. */
CREATE INDEX IF NOT EXISTS ix_v_bill_origin_branch_invno
    ON payments.v_bill_origin (_branch_id, invoice_no);


/* ═══════════════════════════════════════════════════════════════════════
   1b) PAYMENTS — resolved row view
   ═══════════════════════════════════════════════════════════════════════ */
CREATE OR REPLACE VIEW payments.v_collections AS
SELECT
    p.invoice_date,

    /* Display branch identity — current code (auto-updates on rename). */
    COALESCE(b.code, p.code)              AS branch_code,
    COALESCE(b.name, p.code)              AS branch_name,
    p._branch_id,                                    -- legacy alias kept for back-compat
    p._branch_id                          AS branch_id,

    /* Row-level FY — for analytical bucketing on the row's own date. */
    CASE WHEN EXTRACT(MONTH FROM p.invoice_date) >= 4
         THEN EXTRACT(YEAR  FROM p.invoice_date)::int
         ELSE EXTRACT(YEAR  FROM p.invoice_date)::int - 1
    END                                   AS fy_year,

    /* Bill-level FY — derived from earliest occurrence ACROSS sales+payments. */
    COALESCE(o.bill_fy_year,
        CASE WHEN EXTRACT(MONTH FROM p.invoice_date) >= 4
             THEN EXTRACT(YEAR  FROM p.invoice_date)::int
             ELSE EXTRACT(YEAR  FROM p.invoice_date)::int - 1
        END
    )                                     AS bill_fy_year,
    o.first_bill_date                     AS bill_first_date,

    /* ── STABLE keys (use numeric _branch_id, rename-immune) ─────── */
    COALESCE(o.bill_fy_year,
        CASE WHEN EXTRACT(MONTH FROM p.invoice_date) >= 4
             THEN EXTRACT(YEAR  FROM p.invoice_date)::int
             ELSE EXTRACT(YEAR  FROM p.invoice_date)::int - 1
        END
    )::text
      || '/' || COALESCE(p._branch_id::text, '0')
      || '/' || COALESCE(p.invoice_no, '')                  AS unique_bill_id,

    COALESCE(p._branch_id::text, '0')
      || '/' || COALESCE(p.customer_id, '')                 AS unique_customer_id,

    /* Raw user-facing identifiers — show these in dashboards/tables. */
    p.invoice_no,
    p.doc_id,
    p.rownumber,
    p.customer_id,
    p.cut_name                                              AS customer_name,
    p.cut_name,                                             -- legacy alias kept for back-compat
    p.rso_name,
    /* Parsed RSO emp code from rso_name — canonical rule (matches utils/rso.js):
       trailing digit run with ANY separator OR none ("Vipin-09"/"Vipin09"/
       "Vipin$09"), else a leading digit run ("09-Vipin"). ::INTEGER drops
       leading zeros so "007" = "7". */
    NULLIF(COALESCE((regexp_match(p.rso_name, '(\d+)\s*$'))[1], (regexp_match(p.rso_name, '^\s*(\d+)'))[1]), '')::INTEGER
                                                            AS rso_emp_code,
    p.invoice_amt,
    p.app, p.cash, p.cc, p.cheque, p.cn, p.credit, p.neft, p.upi,
    p.adv, p.bok, p.coa, p.gep, p.grn, p.ibt, p.sep, p.sls,
    p.synced_at,
    p.raw_row,
    -- Stable source-record key: the existing collection primary key, without delimiter ambiguity.
    jsonb_build_array(TO_CHAR(p.invoice_date,'YYYY-MM-DD'),p.code,p.doc_id)::text AS source_row_id
  FROM payments.collections p
  LEFT JOIN core.branches b ON b.id = p._branch_id
  /* JOIN includes fy_year so the row attaches to ITS OWN FY's origin row
     (not the earliest FY that ever used this invno at this branch). */
  LEFT JOIN payments.v_bill_origin o
         ON o._branch_id   = p._branch_id
        AND o.invoice_no   = p.invoice_no
        AND o.bill_fy_year = (
            CASE WHEN EXTRACT(MONTH FROM p.invoice_date) >= 4
                 THEN EXTRACT(YEAR  FROM p.invoice_date)::int
                 ELSE EXTRACT(YEAR  FROM p.invoice_date)::int - 1
            END
        );


/* ═══════════════════════════════════════════════════════════════════════
   2) PAYMENTS — net per bill (sale + return collapsed)

   Joins sales-side returns by the STABLE `unique_bill_id` (built from
   _branch_id, not branch_code) so a rename of the showroom code never
   splits sale-return pairs across two different keys.
   ═══════════════════════════════════════════════════════════════════════ */
CREATE MATERIALIZED VIEW IF NOT EXISTS payments.v_bill_net AS
WITH sales_returns AS (
    /* Per-bill sale aggregates from the sales table — keys match the
       stable unique_bill_id format used by payments.v_collections. */
    SELECT
        COALESCE(o.bill_fy_year,
            CASE WHEN EXTRACT(MONTH FROM s.sale_date) >= 4
                 THEN EXTRACT(YEAR  FROM s.sale_date)::int
                 ELSE EXTRACT(YEAR  FROM s.sale_date)::int - 1
            END
        )::text
          || '/' || COALESCE(s._branch_id::text, '0')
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
      /* fy_year-aware JOIN (v3) — match each sale line to ITS OWN FY's
         origin record. */
      LEFT JOIN payments.v_bill_origin o
             ON o._branch_id   = s._branch_id
            AND o.invoice_no   = s.invno
            AND o.bill_fy_year = (
                CASE WHEN EXTRACT(MONTH FROM s.sale_date) >= 4
                     THEN EXTRACT(YEAR  FROM s.sale_date)::int
                     ELSE EXTRACT(YEAR  FROM s.sale_date)::int - 1
                END
            )
     WHERE s._branch_id IS NOT NULL
       AND s.invno IS NOT NULL AND TRIM(s.invno) <> ''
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
        MAX(customer_name)                                  AS customer_name,
        MAX(cut_name)                                       AS cut_name,
        MAX(unique_customer_id)                             AS unique_customer_id,
        /* W2-04 deterministic identity. MAX() above is kept for existing
           payments/reports readers, but it silently credits a bill whose
           documents carry two customer IDs to the text maximum. CRM readers
           use linked_unique_customer_id instead: set only when exactly one
           distinct non-blank customer key appears on the bill's documents,
           NULL when none or several do (ambiguous bills link to nobody). */
        COUNT(DISTINCT unique_customer_id)
            FILTER (WHERE NULLIF(TRIM(customer_id), '') IS NOT NULL)::int
                                                            AS customer_identity_count,
        CASE WHEN COUNT(DISTINCT unique_customer_id)
                      FILTER (WHERE NULLIF(TRIM(customer_id), '') IS NOT NULL) = 1
             THEN MIN(unique_customer_id)
                      FILTER (WHERE NULLIF(TRIM(customer_id), '') IS NOT NULL)
        END                                                 AS linked_unique_customer_id,
        MAX(rso_name)                                       AS rso_name,
        MAX(rso_emp_code)                                   AS rso_emp_code,
        COUNT(*)::int                                       AS doc_count,
        SUM(COALESCE(invoice_amt, 0))::numeric(18,2)        AS net_invoice_amt,
        SUM(GREATEST(COALESCE(invoice_amt, 0), 0))::numeric(18,2)
                                                            AS gross_invoice_amt,
        SUM(LEAST(COALESCE(invoice_amt, 0), 0))::numeric(18,2)
                                                            AS return_invoice_amt,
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
    p.customer_id, p.customer_name, p.cut_name, p.unique_customer_id,
    p.rso_name, p.rso_emp_code, p.doc_count,
    p.net_invoice_amt, p.gross_invoice_amt, p.return_invoice_amt,
    p.total_paid,
    p.total_paid                                                    AS total_paid_gross,
    p.net_app, p.net_cash, p.net_cc, p.net_cheque, p.net_cn,
    p.net_credit, p.net_neft, p.net_upi, p.net_adv, p.net_bok,
    p.net_coa, p.net_gep, p.net_grn, p.net_ibt, p.net_sep, p.net_sls,

    COALESCE(sr.sale_return_value, 0)::numeric(18,2)                AS sales_return_value,
    COALESCE(sr.sale_gross_value,  p.total_paid)::numeric(18,2)     AS sales_gross_value,
    COALESCE(sr.sale_net_value,    p.total_paid)::numeric(18,2)     AS sales_net_value,
    COALESCE(sr.sale_has_return,     false)                          AS has_return,
    COALESCE(sr.sale_fully_returned, false)                          AS is_fully_returned,
    COALESCE(sr.sale_partial_return, false)                          AS is_partial_return,
    COALESCE(sr.sale_net_qty, NULL)                                  AS sale_net_qty,
    sr.sale_first_date,
    sr.sale_last_date,

    (p.total_paid + COALESCE(sr.sale_return_value, 0))::numeric(18,2)
                                                                    AS net_corrected,

    /* W2-04 — appended LAST so every existing column keeps its name, type
       and position for the payments and reports readers. */
    p.customer_identity_count,
    p.linked_unique_customer_id
  FROM pay_agg p
  LEFT JOIN sales_returns sr ON sr.unique_bill_id = p.unique_bill_id;

CREATE UNIQUE INDEX IF NOT EXISTS ix_pay_bill_net_pk
    ON payments.v_bill_net (unique_bill_id);
CREATE INDEX IF NOT EXISTS ix_pay_bill_net_dates
    ON payments.v_bill_net (last_date, first_date);
CREATE INDEX IF NOT EXISTS ix_pay_bill_net_branch
    ON payments.v_bill_net (_branch_id);
CREATE INDEX IF NOT EXISTS ix_pay_bill_net_customer
    ON payments.v_bill_net (unique_customer_id);
/* CRM directory, search, bills section, profile and calling context filter on
   the deterministic key (W2-04). */
CREATE INDEX IF NOT EXISTS ix_pay_bill_net_linked_customer
    ON payments.v_bill_net (linked_unique_customer_id);
/* Customer directory exact bill search (W4-05, C360-19): invoice_no = $q
   finds every FY and showroom that reused the number, then keeps only bills
   linked to exactly one customer. A btree serves only the exact form; the
   directory no longer runs a substring ILIKE over invoice numbers. */
CREATE INDEX IF NOT EXISTS ix_pay_bill_net_invoice
    ON payments.v_bill_net (invoice_no);


/* ═══════════════════════════════════════════════════════════════════════
   3) SALES — resolved row view (mirrors payments.v_collections)

   Same stable-key + display-key pattern. Joins payments.v_bill_origin
   by (_branch_id, invoice_no) so the FY anchoring works across both
   pipelines.
   ═══════════════════════════════════════════════════════════════════════ */
CREATE OR REPLACE VIEW sales.v_transactions AS
SELECT
    s.sale_date,
    COALESCE(b.code, s.code)              AS branch_code,
    COALESCE(b.name, s.code)              AS branch_name,
    s._branch_id,                                   -- legacy alias kept for back-compat
    s._branch_id                          AS branch_id,

    CASE WHEN EXTRACT(MONTH FROM s.sale_date) >= 4
         THEN EXTRACT(YEAR  FROM s.sale_date)::int
         ELSE EXTRACT(YEAR  FROM s.sale_date)::int - 1
    END                                   AS fy_year,

    COALESCE(o.bill_fy_year,
        CASE WHEN EXTRACT(MONTH FROM s.sale_date) >= 4
             THEN EXTRACT(YEAR  FROM s.sale_date)::int
             ELSE EXTRACT(YEAR  FROM s.sale_date)::int - 1
        END
    )                                     AS bill_fy_year,
    o.first_bill_date                     AS bill_first_date,

    /* ── STABLE unique_bill_id (uses _branch_id) ─────────────────── */
    COALESCE(o.bill_fy_year,
        CASE WHEN EXTRACT(MONTH FROM s.sale_date) >= 4
             THEN EXTRACT(YEAR  FROM s.sale_date)::int
             ELSE EXTRACT(YEAR  FROM s.sale_date)::int - 1
        END
    )::text
      || '/' || COALESCE(s._branch_id::text, '0')
      || '/' || COALESCE(s.invno, '')                       AS unique_bill_id,

    /* Raw user-facing identifiers — show these in dashboards/tables. */
    s.invno,                                                -- legacy alias kept for back-compat
    s.invno                                AS invoice_no,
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
    s.rsoname,                                              -- legacy alias kept for back-compat
    s.rsoname                              AS rso_name,
    /* Parsed RSO emp code — canonical rule (matches utils/rso.js): trailing
       digit run with any/no separator, else leading digit run; ::INTEGER. */
    NULLIF(COALESCE((regexp_match(s.rsoname, '(\d+)\s*$'))[1], (regexp_match(s.rsoname, '^\s*(\d+)'))[1]), '')::INTEGER
                                           AS rso_emp_code,
    s.vendorname,
    s.sourcename,
    s.grndate,
    /* Append-only source projection for category material profiles and the
       existing tag-line drill. Keep earlier columns and types unchanged.
       The source PK includes the ORIGINAL code and signed quantity: the
       same invoice/tag can have a same-day sale and return, and several
       historical source codes can resolve to one current showroom. */
    s.code AS source_code,
    jsonb_build_array(s.sale_date::text, s.code, s.invno, s.tagid, s.qty)::text AS source_row_id,
    s.rawmaterial, s.cswt, s.goldrate, s.mrpwithtax, s.margin,
    s.age, s.age_in_ho, s.size, s.design, s.gender, s.synced_at
  FROM sales.transactions s
  LEFT JOIN core.branches b ON b.id = s._branch_id
  /* fy_year-aware JOIN (v3) — see v_collections above for the same
     pattern in the payments-side view. */
  LEFT JOIN payments.v_bill_origin o
         ON o._branch_id   = s._branch_id
        AND o.invoice_no   = s.invno
        AND o.bill_fy_year = (
            CASE WHEN EXTRACT(MONTH FROM s.sale_date) >= 4
                 THEN EXTRACT(YEAR  FROM s.sale_date)::int
                 ELSE EXTRACT(YEAR  FROM s.sale_date)::int - 1
            END
        );


/* ═══════════════════════════════════════════════════════════════════════
   4) SALES — net per bill (qty=+1 sale, qty=-1 return → net)
   ═══════════════════════════════════════════════════════════════════════ */
CREATE MATERIALIZED VIEW IF NOT EXISTS sales.v_bill_net AS
SELECT
    unique_bill_id,
    MAX(bill_fy_year)                                   AS fy_year,
    MAX(bill_first_date)                                AS bill_first_date,
    MAX(branch_code)                                    AS branch_code,
    MAX(branch_name)                                    AS branch_name,
    MAX(_branch_id)                                     AS _branch_id,
    MAX(invno)                                          AS invno,
    MAX(invoice_no)                                     AS invoice_no,
    MIN(sale_date)                                      AS first_date,
    MAX(sale_date)                                      AS last_date,
    MAX(rso_name)                                       AS rso_name,
    MAX(rso_emp_code)                                   AS rso_emp_code,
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
    ON sales.v_bill_net (_branch_id);


/* ═══════════════════════════════════════════════════════════════════════
   5) CROSS-CHECK — sales bills with payment status

   Joins by the STABLE unique_bill_id — rename-immune.
   ═══════════════════════════════════════════════════════════════════════ */
CREATE OR REPLACE VIEW sales.v_bill_payment_check AS
SELECT
    s.unique_bill_id,
    s.fy_year,
    s.branch_code,
    s.branch_name,
    s._branch_id,
    s.invno,
    s.invoice_no,
    s.rso_name,
    s.rso_emp_code,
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
    p.net_corrected                             AS pay_net_value,
    p.total_paid                                AS pay_gross_value,
    p.sales_return_value                        AS pay_return_value,
    p.total_paid                                AS pay_total_paid,
    p.net_invoice_amt                           AS pay_legacy_invoice_net,
    p.is_fully_returned                         AS pay_fully_returned,
    p.is_partial_return                         AS pay_partial_return,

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
