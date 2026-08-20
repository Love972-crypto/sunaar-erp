/* ───────────────────────────────────────────────────────────────────────
   Payments insights — analytics over the rename-safe VIEW
   `payments.v_collections` (which projects `branch_code` and
   `branch_name` resolved through the current `branches` table, so any
   showroom rename in `branches` cascades to every dashboard without
   touching historical rows).

   Public API:
     - overviewInsights({ user, view, from, to })   per-view dashboard
     - transactionsList(...)                        paginated raw rows
     - billHealth({ user, from, to })               sales↔payments match

   View slugs:
     dashboard       all rows; headline = SUM(invoice_amt)
     gep             rows where gep <> 0    ; headline = SUM(gep)
     sls             rows where sls <> 0    ; headline = SUM(sls)
     advance         rows where adv <> 0    ; headline = SUM(adv)
     booking         rows where bok <> 0    ; headline = SUM(bok)
     customer-order  rows where coa <> 0    ; headline = SUM(coa)
     others          rows where the regular-mode bucket <> 0
                     headline = SUM(cash+cheque+upi+neft+cc+app+credit+
                                    cn+grn+ibt+sep)

   Branch scope: super_admin/admin see ALL; others limited to
   user.branch_ids (resolved via stable `_branch_id`).

   Returns handling:
     - SUM is signed: a sale row + return row of the same bill net to 0.
     - Returns KPI surfaces fully-returned bills + total return value.
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import { ensureSchema as ensurePaymentsSchema } from './paymentsStorage.service.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';

/* ─── View configuration ─────────────────────────────────────────────── */

const ALL_MODES = ['app', 'cash', 'cc', 'cheque', 'cn', 'credit', 'neft', 'upi',
                   'adv', 'bok', 'coa', 'gep', 'grn', 'ibt', 'sep', 'sls'];

const OTHERS_MODES = ['cash', 'cheque', 'upi', 'neft', 'cc', 'app', 'credit',
                      'cn', 'grn', 'ibt', 'sep'];

export const VALID_VIEWS = ['dashboard', 'gep', 'sls', 'advance', 'booking',
                            'customer-order', 'others'];

const amountExprFor = (view, alias = '') => {
    const p = alias ? `${alias}.` : '';
    switch (view) {
        case 'gep':            return `COALESCE(${p}gep, 0)`;
        case 'sls':            return `COALESCE(${p}sls, 0)`;
        case 'advance':        return `COALESCE(${p}adv, 0)`;
        case 'booking':        return `COALESCE(${p}bok, 0)`;
        case 'customer-order': return `COALESCE(${p}coa, 0)`;
        case 'others':         return OTHERS_MODES.map((m) => `COALESCE(${p}${m}, 0)`).join(' + ');
        case 'dashboard':
        default:               return `COALESCE(${p}invoice_amt, 0)`;
    }
};

const rowFilterFor = (view, alias = '') => {
    const p = alias ? `${alias}.` : '';
    switch (view) {
        case 'gep':            return `COALESCE(${p}gep, 0)    <> 0`;
        case 'sls':            return `COALESCE(${p}sls, 0)    <> 0`;
        case 'advance':        return `COALESCE(${p}adv, 0)    <> 0`;
        case 'booking':        return `COALESCE(${p}bok, 0)    <> 0`;
        case 'customer-order': return `COALESCE(${p}coa, 0)    <> 0`;
        case 'others':         return `(${OTHERS_MODES.map((m) => `COALESCE(${p}${m}, 0)`).join(' + ')}) <> 0`;
        case 'dashboard':
        default:               return '1=1';
    }
};

const methodMixSelect = (alias = '') => {
    const p = alias ? `${alias}.` : '';
    return `jsonb_build_array(${ALL_MODES.map((m) => (
        `jsonb_build_object('mode', '${m}', 'label', '${m.toUpperCase()}', ` +
        `'value', COALESCE(SUM(${p}${m}), 0)::float)`
    )).join(', ')}) AS method_mix`;
};

/* ─── Shared helpers ─────────────────────────────────────────────────── */

const branchScope = (user, startIdx, alias = '') => {
    if (!user || ['super_admin', 'admin'].includes(user.role)) {
        return { sql: '', params: [], nextIdx: startIdx };
    }
    const ids = Array.isArray(user.branch_ids)
        ? user.branch_ids.map(Number).filter(Boolean) : [];
    if (!ids.length) return { sql: 'AND 1=0', params: [], nextIdx: startIdx };
    const p = alias ? `${alias}.` : '';
    return {
        sql: `AND ${p}_branch_id = ANY($${startIdx}::int[])`,
        params: [ids],
        nextIdx: startIdx + 1,
    };
};

const dateRangeBounds = (from, to) => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const [y, m] = today.split('-').map(Number);
    const firstOfMonth = `${y}-${String(m).padStart(2, '0')}-01`;
    return { from: from || firstOfMonth, to: to || today };
};

const buildWhere = (user, from, to, view, alias = '', branchCode = null) => {
    const params = [from, to];
    let idx = 3;
    const p = alias ? `${alias}.` : '';
    let sql = `WHERE ${p}invoice_date >= $1 AND ${p}invoice_date <= $2`
            + ` AND ${rowFilterFor(view, alias)}`;
    if (branchCode) {
        sql += ` AND UPPER(${p}branch_code) = $${idx}`;
        params.push(String(branchCode).trim().toUpperCase());
        idx += 1;
    }
    const bs = branchScope(user, idx, alias);
    sql += ` ${bs.sql}`;
    params.push(...bs.params);
    idx = bs.nextIdx;
    return { sql, params, nextIdx: idx };
};

/* ─── Main entry ─────────────────────────────────────────────────────── */

export const overviewInsights = async ({
    user, view = 'dashboard', from, to, netOnly = false, branchCode = null,
} = {}) => {
    await ensurePaymentsSchema();
    const v = VALID_VIEWS.includes(view) ? view : 'dashboard';
    const range = dateRangeBounds(from, to);
    const safeBranch = branchCode ? String(branchCode).trim().toUpperCase() : null;

    const { sql: whereSql, params } = buildWhere(user, range.from, range.to, v, '', safeBranch);
    const amount = amountExprFor(v);

    /* When netOnly=true, hide fully-returned bills from the lists so the
       dashboard surfaces real, current collection.
       Sign-bug workaround: v_bill_net.is_fully_returned is broken (always
       FALSE — qty<0 AND price<0 both signed in sales lines). We detect
       full-return manually: has_return AND sales_return_value >= gross_invoice_amt.
       See docs/CONNECTION_AND_CONVERSION.md §7a. */
    const netFilter = netOnly
        ? `AND NOT EXISTS (
               SELECT 1 FROM payments.v_bill_net n
                WHERE n.unique_bill_id = c.unique_bill_id
                  AND n.has_return
                  AND COALESCE(n.sales_return_value, 0) >= COALESCE(n.gross_invoice_amt, 0)
           )`
        : '';

    /* All queries below select FROM the resolved VIEW so branch codes are
       always current. Alias `c` is used wherever we add subqueries. */

    /* 1) Headline totals.
       Bill count uses `unique_bill_id` (= fy_year/_branch_id/invoice_no)
       because `invoice_no` alone collides across branches — every branch
       restarts its invoice numbering, so COUNT(DISTINCT invoice_no) at
       company level would under-count by a factor of N branches.
       `unique_customer_id` is used similarly for customers. */
    const totalsSql = `
        SELECT
            COALESCE(SUM(${amount}), 0)::float                       AS value,
            COUNT(DISTINCT unique_bill_id)::int                      AS bills,
            COUNT(DISTINCT unique_customer_id)
                FILTER (WHERE customer_id IS NOT NULL
                        AND TRIM(customer_id) <> '')::int            AS customers,
            COUNT(DISTINCT branch_code)::int                         AS branches,
            COUNT(DISTINCT rso_name)
                FILTER (WHERE rso_name IS NOT NULL
                        AND TRIM(rso_name) <> '')::int               AS rsos,
            COUNT(*)::int                                            AS rows,
            CASE WHEN COUNT(DISTINCT unique_bill_id) > 0
                 THEN COALESCE(SUM(${amount}), 0) / COUNT(DISTINCT unique_bill_id)
                 ELSE 0 END::float                                   AS avg_bill
          FROM payments.v_collections c
         ${whereSql} ${netFilter}`;

    /* 2) Per-mode breakdown */
    const modeSelects = ALL_MODES
        .map((m) => `COALESCE(SUM(${m}), 0)::float AS ${m}`).join(',\n            ');
    const modeSql = `
        SELECT ${modeSelects}
          FROM payments.v_collections c
         ${whereSql} ${netFilter}`;

    /* 3) Top branches — group by resolved branch_code (rename-safe).
          Within a branch, invoice_no is unique → COUNT(DISTINCT invoice_no)
          is fine here, but we still use unique_bill_id to keep the
          formula consistent with the headline. */
    const branchSql = `
        SELECT branch_code                                           AS code,
               MAX(branch_name)                                      AS name,
               COALESCE(SUM(${amount}), 0)::float                     AS value,
               COUNT(DISTINCT unique_bill_id)::int                    AS bills,
               COUNT(DISTINCT unique_customer_id)
                   FILTER (WHERE customer_id IS NOT NULL
                           AND TRIM(customer_id) <> '')::int          AS customers,
               ${methodMixSelect('c')}
         FROM payments.v_collections c
         ${whereSql} ${netFilter}
         GROUP BY branch_code
         ORDER BY value DESC`;

    /* 4) Top RSOs. Same RSO name can appear at multiple branches; using
          unique_bill_id correctly counts bills across them. */
    const rsoSql = `
        SELECT rso_name                                              AS name,
               COALESCE(SUM(${amount}), 0)::float                     AS value,
               COUNT(DISTINCT unique_bill_id)::int                    AS bills,
               COUNT(DISTINCT unique_customer_id)
                   FILTER (WHERE customer_id IS NOT NULL
                           AND TRIM(customer_id) <> '')::int          AS customers,
               ${methodMixSelect('c')}
          FROM payments.v_collections c
         ${whereSql} ${netFilter}
           AND rso_name IS NOT NULL AND TRIM(rso_name) <> ''
         GROUP BY rso_name
         ORDER BY value DESC`;

    /* 5) Daily trend.
          No artificial LIMIT — the WHERE clause already bounds it to the
          selected window. The old LIMIT 90 silently truncated windows
          wider than 90 days. */
    const dailySql = `
        SELECT invoice_date::text                                    AS date,
               COALESCE(SUM(${amount}), 0)::float                     AS value,
               COUNT(DISTINCT unique_bill_id)::int                    AS bills
          FROM payments.v_collections c
         ${whereSql} ${netFilter}
         GROUP BY invoice_date
         ORDER BY invoice_date DESC`;

    /* 6) Monthly trend — last 13 months anchored on the selected `to`
          date so the chart provides context regardless of how wide the
          user's window is. Honours BOTH the user's role-based branch
          scope AND the explicit showroom filter (the old code only
          applied user scope; explicit showroom filter was ignored on the
          trend chart so it always showed all branches).
          Uses `range.to` only — `from` is irrelevant for the trend
          window since we always step 12 months back from `to`. */
    const monthlyParams = [range.to];
    let monthlyIdx = 2;
    let monthlyBranchClause = '';
    if (safeBranch) {
        monthlyParams.push(safeBranch);
        monthlyBranchClause += ` AND UPPER(branch_code) = $${monthlyIdx}`;
        monthlyIdx += 1;
    }
    if (user && !['super_admin', 'admin'].includes(user.role)) {
        const ids = Array.isArray(user.branch_ids)
            ? user.branch_ids.map(Number).filter(Boolean) : [];
        if (ids.length) {
            monthlyParams.push(ids);
            monthlyBranchClause += ` AND _branch_id = ANY($${monthlyIdx}::int[])`;
            monthlyIdx += 1;
        } else {
            monthlyBranchClause += ' AND 1=0';
        }
    }
    const monthlyNetFilter = netOnly
        ? `AND NOT EXISTS (
               SELECT 1 FROM payments.v_bill_net n
                WHERE n.unique_bill_id = v_collections.unique_bill_id
                  AND n.has_return
                  AND COALESCE(n.sales_return_value, 0) >= COALESCE(n.gross_invoice_amt, 0)
           )`
        : '';
    const monthlySql = `
        SELECT TO_CHAR(invoice_date, 'YYYY-MM')                      AS month,
               COALESCE(SUM(${amount}), 0)::float                     AS value,
               COUNT(DISTINCT unique_bill_id)::int                    AS bills
          FROM payments.v_collections
         WHERE invoice_date >= (DATE_TRUNC('month', $1::date) - INTERVAL '12 months')
           AND invoice_date <= $1::date
           AND ${rowFilterFor(v)}
           ${monthlyBranchClause}
           ${monthlyNetFilter}
         GROUP BY TO_CHAR(invoice_date, 'YYYY-MM')
         ORDER BY month DESC
         LIMIT 13`;

    /* 7) Top customers — grouped by unique_customer_id (rename-safe).
          Bills counted via unique_bill_id so a customer with bills at
          multiple branches doesn't double-count when invno collides. */
    const customerSql = `
        SELECT unique_customer_id                                    AS id,
               MAX(customer_id)                                      AS customer_id,
               MAX(cut_name)                                         AS name,
               MAX(branch_code)                                      AS branch_code,
               COALESCE(SUM(${amount}), 0)::float                     AS value,
               COUNT(DISTINCT unique_bill_id)::int                    AS bills,
               MAX(invoice_date)::text                               AS last_date,
               ${methodMixSelect('c')}
          FROM payments.v_collections c
         ${whereSql} ${netFilter}
           AND customer_id IS NOT NULL AND TRIM(customer_id) <> ''
         GROUP BY unique_customer_id
         ORDER BY value DESC
         LIMIT 25`;

    /* 8) Returns summary — LINE-level filter on sales.transactions so the
          numbers match the Sales Overview for the same window.
          Bill counts and gross/return/net are computed directly from
          sales lines that occurred IN the window — never includes
          historical bill totals just because they have one voucher in
          the window. Also bypasses the v_bill_net sign-bug (qty<0 AND
          price<0 both signed) by using ABS() on price for returns.
          See docs/CONNECTION_AND_CONVERSION.md §7a. */
    const returnsParams = [range.from, range.to];
    let returnsBranchClause = '';
    if (safeBranch) {
        returnsParams.push(safeBranch);
        returnsBranchClause = ` AND UPPER(b.code) = $${returnsParams.length}`;
    }
    /* Apply non-admin branch scope to sales.transactions._branch_id. */
    const returnsBs = branchScope(user, returnsParams.length + 1, 's');
    returnsParams.push(...returnsBs.params);
    const returnsSql = `
        WITH lines AS (
            SELECT s._branch_id,
                   s.invno,
                   s.qty,
                   GREATEST(s.qty, 0) * GREATEST(s.finalsalepricewithtax, 0) AS gross_line,
                   CASE WHEN s.qty < 0 THEN ABS(s.finalsalepricewithtax) ELSE 0 END
                                                                              AS return_line
              FROM sales.transactions s
              LEFT JOIN branches b ON b.id = s._branch_id
             WHERE s.sale_date BETWEEN $1::date AND $2::date
               AND s.invno IS NOT NULL AND TRIM(s.invno) <> ''
               ${returnsBranchClause}
               ${returnsBs.sql}
        ),
        per_bill AS (
            SELECT _branch_id, invno,
                   SUM(gross_line)::float                  AS bill_gross,
                   SUM(return_line)::float                 AS bill_return,
                   (SUM(gross_line) - SUM(return_line))::float
                                                           AS bill_net,
                   BOOL_OR(qty < 0)                        AS has_return_flag
              FROM lines
             GROUP BY _branch_id, invno
        )
        SELECT
            COUNT(*)::int                                            AS bills_total,
            COUNT(*) FILTER (WHERE has_return_flag)::int             AS bills_with_return,
            COUNT(*) FILTER (WHERE has_return_flag AND bill_return >= bill_gross)::int
                                                                     AS bills_fully_returned,
            COUNT(*) FILTER (WHERE has_return_flag AND bill_return <  bill_gross)::int
                                                                     AS bills_partial_return,
            COALESCE(SUM(bill_gross),  0)::float                      AS gross_value,
            COALESCE(SUM(bill_return), 0)::float                      AS return_value,
            COALESCE(SUM(bill_net),    0)::float                      AS net_value,
            COALESCE(SUM(bill_net),    0)::float                      AS legacy_net_invoice_amt
          FROM per_bill`;

    /* 8b) Reconciliation — sales net vs payments net for the SAME window.
          Both sides filtered LINE/VOUCHER-LEVEL on their activity date so
          numbers reconcile with the rest of the dashboard (and Sales
          Overview).
            - Sales: sale_date in window, line-level
            - Payments: invoice_date in window, voucher-level
          Timing diffs (a bill paid the day after it sold) show up as a
          small positive diff_net, which is the legitimate signal here.
          Old version filtered v_bill_net on first_date/last_date overlap
          which over-counted historical bills with one recent voucher. */
    const reconParams = [range.from, range.to];
    let reconBranchSales = '';
    let reconBranchPays  = '';
    if (safeBranch) {
        reconParams.push(safeBranch);
        const ph = `$${reconParams.length}`;
        reconBranchSales = ` AND UPPER(b.code) = ${ph}`;
        reconBranchPays  = ` AND UPPER(b.code) = ${ph}`;
    }
    /* Apply non-admin branch scope on each side. */
    const reconSalesBs = branchScope(user, reconParams.length + 1, 's');
    reconParams.push(...reconSalesBs.params);
    const reconPaysBs  = branchScope(user, reconParams.length + 1, 'p');
    reconParams.push(...reconPaysBs.params);
    const reconSql = `
        WITH sales_side AS (
            SELECT COUNT(DISTINCT (s._branch_id::text || '/' || s.invno))::int   AS bills,
                   COALESCE(SUM(GREATEST(s.qty, 0) * GREATEST(s.finalsalepricewithtax, 0)), 0)::float
                                                                                   AS gross_value,
                   COALESCE(SUM(CASE WHEN s.qty < 0 THEN ABS(s.finalsalepricewithtax) ELSE 0 END), 0)::float
                                                                                   AS return_value,
                   (COALESCE(SUM(GREATEST(s.qty, 0) * GREATEST(s.finalsalepricewithtax, 0)), 0)
                    - COALESCE(SUM(CASE WHEN s.qty < 0 THEN ABS(s.finalsalepricewithtax) ELSE 0 END), 0))::float
                                                                                   AS net_value
              FROM sales.transactions s
              LEFT JOIN branches b ON b.id = s._branch_id
             WHERE s.sale_date BETWEEN $1::date AND $2::date
               AND s.invno IS NOT NULL AND TRIM(s.invno) <> ''
               ${reconBranchSales}
               ${reconSalesBs.sql}
        ),
        payments_side AS (
            /* Voucher-level — sums every payment voucher in the window.
               No sign-bug here (payments invoice_amt is plain signed),
               and matches the dashboard headline which uses the same filter. */
            SELECT COUNT(DISTINCT (p._branch_id::text || '/' || p.invoice_no))::int AS bills,
                   COALESCE(SUM(GREATEST(p.invoice_amt, 0)), 0)::float              AS gross_value,
                   (-COALESCE(SUM(LEAST(p.invoice_amt, 0)), 0))::float              AS return_value,
                   COALESCE(SUM(p.invoice_amt), 0)::float                           AS net_value,
                   COALESCE(SUM(p.invoice_amt), 0)::float                           AS legacy_invoice_net
              FROM payments.collections p
              LEFT JOIN branches b ON b.id = p._branch_id
             WHERE p.invoice_date BETWEEN $1::date AND $2::date
               AND p.invoice_no IS NOT NULL AND TRIM(p.invoice_no) <> ''
               ${reconBranchPays}
               ${reconPaysBs.sql}
        )
        SELECT
            s.bills        AS sales_bills,
            p.bills        AS pay_bills,
            s.net_value    AS sales_net,
            s.gross_value  AS sales_gross,
            s.return_value AS sales_return,
            p.net_value    AS pay_net,
            p.gross_value  AS pay_gross,
            p.return_value AS pay_return,
            p.legacy_invoice_net,
            (s.net_value - p.net_value)   AS diff_net,
            (s.gross_value - p.gross_value) AS diff_gross
          FROM sales_side s, payments_side p`;

    /* 9) Per-showroom health rollup — sales↔payments match counts.
          LINE-LEVEL computation (2026-05-23, second rewrite). Earlier
          version used `sales.v_bill_payment_check` which inherits the
          v_bill_net sign-bug (qty<0 AND price<0 both signed) — the
          broken values cancelled symmetrically, so a bill with a real
          GRN-driven mismatch was incorrectly classified as MATCH.
          Result: the ₹1.08 Cr GRN visible in Reconciliation was
          invisible in Showroom Health (only ₹1k of "Other Charges"
          showed). Now this query computes per-bill:
            sale_net = SUM(positive qty × positive price)
                     − SUM(ABS(price) WHERE qty<0)
            pay_net  = SUM(invoice_amt) [voucher level]
          and classifies via line-level comparison so the totals match
          Reconciliation exactly. */
    const showroomHealthParams = [range.from, range.to];
    let healthBranchSales = '';
    let healthBranchPays  = '';
    if (safeBranch) {
        showroomHealthParams.push(safeBranch);
        const ph = `$${showroomHealthParams.length}`;
        healthBranchSales = ` AND UPPER(bs.code) = ${ph}`;
        healthBranchPays  = ` AND UPPER(bp.code) = ${ph}`;
    }
    /* User-branch scope on both sides. Each gets its own param slot. */
    const healthSalesBs = branchScope(user, showroomHealthParams.length + 1, 's');
    showroomHealthParams.push(...healthSalesBs.params);
    const healthPaysBs  = branchScope(user, showroomHealthParams.length + 1, 'p');
    showroomHealthParams.push(...healthPaysBs.params);
    const showroomHealthSql = `
        WITH sales_per_bill AS (
            /* One row per (branch, invno) with line-level totals. */
            SELECT s._branch_id                                                                         AS branch_id,
                   COALESCE(bs.code, s.code)                                                            AS branch_code,
                   COALESCE(bs.name, '')                                                                AS branch_name,
                   s.invno                                                                              AS invno,
                   SUM(GREATEST(s.qty, 0) * GREATEST(s.finalsalepricewithtax, 0))::float                 AS sale_gross,
                   SUM(CASE WHEN s.qty < 0 THEN ABS(s.finalsalepricewithtax) ELSE 0 END)::float          AS sale_return,
                   BOOL_OR(s.qty < 0)                                                                   AS sale_has_return
              FROM sales.transactions s
              LEFT JOIN branches bs ON bs.id = s._branch_id
             WHERE s.sale_date BETWEEN $1::date AND $2::date
               AND s.invno IS NOT NULL AND TRIM(s.invno) <> ''
               ${healthBranchSales}
               ${healthSalesBs.sql}
             GROUP BY s._branch_id, COALESCE(bs.code, s.code), COALESCE(bs.name, ''), s.invno
        ),
        pay_per_bill AS (
            /* One row per (branch, invoice_no) with voucher-level total. */
            SELECT p._branch_id                                                                         AS branch_id,
                   COALESCE(bp.code, p.code)                                                            AS branch_code,
                   p.invoice_no                                                                         AS invno,
                   SUM(p.invoice_amt)::float                                                            AS pay_net
              FROM payments.collections p
              LEFT JOIN branches bp ON bp.id = p._branch_id
             WHERE p.invoice_date BETWEEN $1::date AND $2::date
               AND p.invoice_no IS NOT NULL AND TRIM(p.invoice_no) <> ''
               ${healthBranchPays}
               ${healthPaysBs.sql}
             GROUP BY p._branch_id, COALESCE(bp.code, p.code), p.invoice_no
        ),
        per_bill AS (
            /* FULL OUTER so we catch bills appearing only on sales side
               (potential MISSING_PAY) AND bills appearing only on
               payments side (late payment for old bill). */
            SELECT COALESCE(s.branch_id,  p.branch_id)                                                   AS branch_id,
                   COALESCE(s.branch_code, p.branch_code, '—')                                          AS branch_code,
                   COALESCE(s.branch_name, '')                                                          AS branch_name,
                   COALESCE(s.invno,     p.invno)                                                       AS invno,
                   COALESCE(s.sale_gross,   0)::float                                                   AS sale_gross,
                   COALESCE(s.sale_return,  0)::float                                                   AS sale_return,
                   (COALESCE(s.sale_gross, 0) - COALESCE(s.sale_return, 0))::float                      AS sale_net,
                   COALESCE(s.sale_has_return, FALSE)                                                   AS sale_has_return,
                   p.pay_net::float                                                                     AS pay_net,
                   (s.invno IS NULL)                                                                    AS only_in_pay,
                   (p.invno IS NULL)                                                                    AS only_in_sales,
                   CASE
                       WHEN p.invno IS NULL THEN NULL
                       WHEN s.invno IS NULL THEN NULL
                       ELSE ((COALESCE(s.sale_gross,0) - COALESCE(s.sale_return,0)) - p.pay_net)
                   END                                                                                  AS diff
              FROM sales_per_bill s
         FULL OUTER JOIN pay_per_bill p
                ON p.branch_id = s.branch_id AND p.invno = s.invno
        )
        /* Total Diff (₹) = SUM(sale_net) − SUM(pay_net) at the branch
           level so it reconciles EXACTLY with the Reconciliation card
           (which uses the same line-level filter independently per side).
           GRN portion = the return value of bills with sale_has_return
           (this is what's effectively lost on the sales side because
           payments don't reverse refunds). Other = total − GRN catches
           paise rounding, extra payments, AND orphan pay-only bills
           (late payments) — all lumped as non-GRN charges. */
        SELECT branch_code                                                                              AS code,
               MAX(branch_name)                                                                         AS name,
               COUNT(*)::int                                                                            AS bills_total,
               COUNT(*) FILTER (WHERE diff IS NOT NULL AND ABS(diff) < 1)::int                          AS bills_match,
               COUNT(*) FILTER (WHERE diff IS NOT NULL AND ABS(diff) >= 1)::int                         AS bills_diff,
               COUNT(*) FILTER (WHERE sale_has_return)::int                                             AS bills_diff_grn,
               COUNT(*) FILTER (WHERE diff IS NOT NULL AND ABS(diff) >= 1 AND NOT sale_has_return)::int AS bills_diff_other,
               COUNT(*) FILTER (WHERE only_in_sales AND sale_gross > 0)::int                            AS bills_missing,
               COUNT(*) FILTER (WHERE only_in_pay)::int                                                 AS bills_only_pay,
               0::int                                                                                   AS bills_return_only_cross_fy,
               0::int                                                                                   AS bills_zero_value,
               COALESCE(SUM(sale_net), 0)::float                                                        AS sale_net_value,
               COALESCE(SUM(pay_net),  0)::float                                                        AS pay_net_value,
               (COALESCE(SUM(sale_net), 0) - COALESCE(SUM(pay_net), 0))::float                          AS value_diff,
               /* GRN ₹ — return value of bills with returns, signed negative
                  (since sales side dropped by this much but pay didn't). */
               (-COALESCE(SUM(sale_return) FILTER (WHERE sale_has_return), 0))::float                   AS value_diff_grn,
               /* Other ₹ — the residual = total − GRN. Includes rounding,
                  extra payments, and late-payment orphans. */
               (
                   (COALESCE(SUM(sale_net), 0) - COALESCE(SUM(pay_net), 0))
                   - (-COALESCE(SUM(sale_return) FILTER (WHERE sale_has_return), 0))
               )::float                                                                                 AS value_diff_other
          FROM per_bill
         GROUP BY branch_code
         ORDER BY bills_missing DESC, ABS(COALESCE(SUM(sale_net) - SUM(pay_net), 0)) DESC`;

    const [totals, modes, branches, rsos, daily, monthly, customers, returns, showroomHealth, reconciliation]
        = await Promise.all([
        pool.query(totalsSql,        params).then((r) => r.rows[0]),
        pool.query(modeSql,          params).then((r) => r.rows[0]),
        pool.query(branchSql,        params).then((r) => r.rows),
        pool.query(rsoSql,           params).then((r) => r.rows),
        pool.query(dailySql,         params).then((r) => r.rows),
        pool.query(monthlySql,       monthlyParams).then((r) => r.rows),
        pool.query(customerSql,      params).then((r) => r.rows),
        pool.query(returnsSql,       returnsParams).then((r) => r.rows[0]),
        pool.query(showroomHealthSql, showroomHealthParams).then((r) => r.rows).catch((e) => {
            console.warn('[payments-insights] showroom health skipped:', e.message);
            return [];
        }),
        pool.query(reconSql,         reconParams).then((r) => r.rows[0]).catch((e) => {
            console.warn('[payments-insights] reconciliation skipped:', e.message);
            return null;
        }),
    ]);

    /* Per-mode mix as % of total ABSOLUTE amount so refunds (if any
     * negative invoice_amt rows ever appear) don't break the % math.
     * Display labels — `grn` mode is the "paid via GRN credit" bucket
     * and is intentionally relabelled to "GRN Credit" so the dashboard
     * never confuses it with the sales-side "GRN Returns" card (see
     * PAYMENTS_CALCULATION_SPEC.md §2.9). */
    const MODE_LABELS = {
        app:    'APP',     cash:   'CASH',   cc:     'CC',     cheque: 'CHEQUE',
        cn:     'CN',      credit: 'CREDIT', neft:   'NEFT',   upi:    'UPI',
        adv:    'Advance', bok:    'Booking',coa:    'COA',    gep:    'GEP',
        grn:    'GRN Credit',                ibt:    'IBT',    sep:    'SEP',     sls: 'SLS',
    };
    const modeTotalRaw = ALL_MODES.reduce((s, m) => s + (modes?.[m] || 0), 0);
    const modeTotalAbs = ALL_MODES.reduce((s, m) => s + Math.abs(modes?.[m] || 0), 0) || 1;
    const byMode = ALL_MODES.map((m) => ({
        mode:  m,
        label: MODE_LABELS[m] || m.toUpperCase(),
        value: modes?.[m] || 0,
        pct:   ((Math.abs(modes?.[m] || 0) / modeTotalAbs) * 100),
    })).sort((a, b) => Math.abs(b.value) - Math.abs(a.value));

    const activeMethodCount = byMode.filter((m) => Math.abs(m.value) > 0).length;

    /* Returns block — augment with `avg_bill_net` so the dashboard's
     * Average Bill matches the headline NET basis (was previously gross
     * via totals.avg_bill). See PAYMENTS_CALCULATION_SPEC.md §2.6. */
    const returnsOut = returns || {
        bills_total: 0, bills_with_return: 0,
        bills_fully_returned: 0, bills_partial_return: 0,
        gross_value: 0, return_value: 0, net_value: 0,
        legacy_net_invoice_amt: 0,
    };
    const billsForAvg = Number(returnsOut.bills_total) || 0;
    const netVal     = Number(returnsOut.net_value)   || 0;
    returnsOut.avg_bill_net = billsForAvg > 0 ? (netVal / billsForAvg) : 0;

    /* Canonical headline. Frontend MUST display this directly — do not
     * recompute per-view in JS. Per-mode views (gep/sls/...) use the
     * mode total directly (no net concept). */
    const headlineLabels = {
        dashboard:        'Total Collection',
        gep:              'GEP Amount',
        sls:              'SLS Amount',
        advance:          'Advance Amount',
        booking:          'Booking Amount',
        'customer-order': 'COA Amount',
        others:           'Other Amount',
    };
    const headline = (v === 'dashboard')
        ? {
            label:        headlineLabels[v],
            value:        netVal,
            basis:        'net',
            compareNet:   netVal,
            compareGross: Number(returnsOut.gross_value) || 0,
          }
        : {
            label:        headlineLabels[v] || 'Collection',
            value:        Number(totals?.value) || 0,
            basis:        'mode-gross',
            compareNet:   null,
            compareGross: Number(totals?.value) || 0,
          };

    /* Reconciliation caption — explains why diff_net == −GRN. */
    const reconciliationOut = reconciliation
        ? {
            ...reconciliation,
            caption: 'diff_net mathematically equals minus the GRN Returns value because payments do not record refund vouchers in this dataset.',
        }
        : null;

    return {
        view: v,
        range,
        netOnly,
        branchCode: safeBranch,
        headline,
        totals: totals || { value: 0, bills: 0, customers: 0, branches: 0, rsos: 0, rows: 0, avg_bill: 0 },
        methodSummary: {
            total: modeTotalRaw,
            activeMethodCount,
            basis: 'gross',
        },
        byMode,
        branches,
        rsos,
        customers,
        dailyTrend:   daily.slice().reverse(),
        monthlyTrend: monthly.slice().reverse(),
        returns: returnsOut,
        showroomHealth,
        reconciliation: reconciliationOut,
    };
};

/* ─── Showroom catalog — for filter dropdown ─────────────────────────── */
export const listShowrooms = async ({ user } = {}) => {
    await ensurePaymentsSchema();
    const params = [];
    let where = `WHERE b.is_active = TRUE`;
    if (user && !['super_admin', 'admin'].includes(user.role)) {
        const ids = Array.isArray(user.branch_ids)
            ? user.branch_ids.map(Number).filter(Boolean) : [];
        if (ids.length) {
            params.push(ids);
            where += ` AND b.id = ANY($1::int[])`;
        } else {
            where += ` AND 1=0`;
        }
    }
    const sql = `
        SELECT b.id, UPPER(b.code) AS code, b.name,
               (SELECT MAX(invoice_date) FROM payments.collections p
                 WHERE p._branch_id = b.id) AS last_payment_date,
               (SELECT COUNT(*)::int FROM payments.collections p
                 WHERE p._branch_id = b.id) AS payment_rows
          FROM branches b
         ${where}
         ORDER BY UPPER(b.code)`;
    const { rows } = await pool.query(sql, params);
    return rows;
};

/* ─── GEP Issued (Revenue Report parity) ─────────────────────────────
 *  Reconciles the legacy ERP's "GEP Exempted Purchase through C/N"
 *  line in the Revenue Report. Data source is the temp_sp stored
 *  procedure (see reports.service.js) — it returns the old-gold
 *  purchase ledger (each receipt = customer brought gold, showroom
 *  issued a GEP voucher).
 *
 *  Branch <-> boid mapping is DERIVED FROM DATA, not hard-coded.
 *
 *  FIX 2026-08-19: this used to be a literal 5-entry object with the
 *  comment "if more boids appear (new branches), add them here". Nobody
 *  ever did, so the GEP Issued report silently under-reported every
 *  showroom opened after DRG — JMI (boid 7) and N18 (boid 8) were simply
 *  absent from an old-gold report used to reconcile physical metal.
 *
 *  The mapping already exists in the database and fills itself in: the
 *  collections pipeline stores `store_code` as '<boid>-<CODE>', so a new
 *  showroom is mapped on its very first collections sync, with no code
 *  change and no redeploy. Verified live 2026-08-19: 2=CHK 3=MMK 4=DLK
 *  5=PRA 6=DRG 7=JMI 8=N18. See the Branch Roster Contract in AGENTS.md. */
import { gepIssuedLedger } from './reports.service.js';

/* boid -> branch code, straight from collections.daily_performance.
   Cached briefly: it changes only when a showroom opens. */
const BOID_MAP_TTL_MS = Number(process.env.GEP_BOID_MAP_TTL_MS || 300_000);
let boidMapCache = { at: 0, map: null };

const gepBoidToBranch = async () => {
    if (boidMapCache.map && (Date.now() - boidMapCache.at) < BOID_MAP_TTL_MS) {
        return boidMapCache.map;
    }
    const { rows } = await pool.query(
        `SELECT DISTINCT split_part(dp.store_code, '-', 1)::int AS boid,
                UPPER(b.code)                                   AS code
           FROM collections.daily_performance dp
           JOIN core.branches b ON b.id = dp._branch_id
          WHERE dp.store_code ~ '^[0-9]+-'
            AND b.is_active = TRUE
          ORDER BY 1`,
    );
    const map = {};
    for (const r of rows) map[r.boid] = r.code;
    boidMapCache = { at: Date.now(), map };
    return map;
};

/* For a DD/MM/YYYY string in temp_sp's expected format. */
const ymdToDmy = (yyyymmdd) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(yyyymmdd);
    if (!m) throw new Error(`Invalid date format: ${yyyymmdd}`);
    return `${m[3]}/${m[2]}/${m[1]}`;
};

/* For a given period, fetch GEP-issued ledger rows across all
 * configured branches, optionally filtered to one branch_code.
 * Returns: { range, totals, byBranch, rows } */
export const gepIssuedReport = async ({
    user, from, to, branchCode = null, withRows = false,
} = {}) => {
    const range = dateRangeBounds(from, to);
    const fromDmy = ymdToDmy(range.from);
    const toDmy   = ymdToDmy(range.to);
    /* FY year: India FY = April → March. May 2026 → FY 2026-27 → year=2026
     * (the temp_sp uses the FY-start year). */
    const [fy] = range.from.split('-');
    const year = Number(fy);

    /* Branch scope: super_admin/admin see all; others restricted to
     * branches they're assigned to. Convert user.branch_ids to a set
     * of branch_codes from our payments.collections store. */
    const allowedCodes = await (async () => {
        if (!user || ['super_admin', 'admin'].includes(user.role)) return null;
        const ids = Array.isArray(user.branch_ids)
            ? user.branch_ids.map(Number).filter(Boolean) : [];
        if (!ids.length) return new Set();
        const r = await pool.query(
            `SELECT code FROM core.branches WHERE id = ANY($1::int[])`,
            [ids],
        );
        return new Set(r.rows.map((x) => String(x.code).toUpperCase()));
    })();

    const safeBranch = branchCode ? String(branchCode).trim().toUpperCase() : null;

    /* Determine which boids to query. */
    const boidMap = await gepBoidToBranch();
    const boidsToFetch = Object.entries(boidMap)
        .filter(([, code]) => {
            if (allowedCodes && !allowedCodes.has(code)) return false;
            if (safeBranch && code !== safeBranch) return false;
            return true;
        })
        .map(([boid]) => Number(boid));

    /* Fetch each boid sequentially to avoid hammering the SQL Server.
     * Each call is ~1-3 seconds; 5 branches × ~2s = ~10s for full
     * dashboard. */
    const allRows = [];
    const byBranch = [];
    for (const boid of boidsToFetch) {
        const code = boidMap[boid];
        try {
            const res = await gepIssuedLedger({
                fromDate: fromDmy,
                toDate:   toDmy,
                boid,
                coid: 1,
                year,
            });
            const rows = (res?.recordset || []).map((r) => ({
                branch_code:        code,
                boid,
                date_purchased:     r.DATEOFITEMPURCHASED,
                date_received:      r.Recivedate,
                transfer_no:        r.GEPTRANSFERNO,
                gep_no:             r.gepno,
                bo_gep_no:          r.BOGEPNO,
                old_gold_wt:        Number(r.OLDGOLDWT) || 0,
                purity_pct:         Number(r.PURITY)    || 0,
                old_gold_kt:        Number(r.OLDGOLDKT) || 0,
                gold_rate:          Number(r.GOLDRATE)  || 0,
                gep_amount:         Number(r.GEPAMT)    || 0,
                gold_amount:        Number(r.GOLDAMT)   || 0,
                deduction:          Number(r.DEDNAMT)   || 0,
                refund:             String(r.REFUND || '').trim() === 'YES',
                payment_mode:       String(r.PYTMODE || '').trim(),
            }));
            const total       = rows.reduce((s, x) => s + x.gep_amount, 0);
            const totalWeight = rows.reduce((s, x) => s + x.old_gold_wt, 0);
            const refundCount = rows.filter((x) => x.refund).length;
            byBranch.push({
                branch_code: code,
                boid,
                total_value:   total,
                total_weight:  totalWeight,
                receipt_count: rows.length,
                refund_count:  refundCount,
            });
            if (withRows) allRows.push(...rows);
        } catch (err) {
            console.warn(`gepIssuedReport boid=${boid} (${code}) failed:`, err.message);
            byBranch.push({
                branch_code: code, boid,
                total_value: 0, total_weight: 0, receipt_count: 0, refund_count: 0,
                error: err.message,
            });
        }
    }

    byBranch.sort((a, b) => b.total_value - a.total_value);

    const totals = byBranch.reduce((acc, b) => ({
        value:    acc.value    + b.total_value,
        weight:   acc.weight   + b.total_weight,
        receipts: acc.receipts + b.receipt_count,
    }), { value: 0, weight: 0, receipts: 0 });

    return { range, totals, byBranch, rows: withRows ? allRows : undefined };
};

/* ─── Paginated transactions list ────────────────────────────────────── */

export const transactionsList = async ({
    user, view = 'dashboard', from, to,
    page = 1, perPage = PAGINATION_PAGE_SIZE, q = '', branchCode = null,
} = {}) => {
    await ensurePaymentsSchema();
    const v = VALID_VIEWS.includes(view) ? view : 'dashboard';
    const range = dateRangeBounds(from, to);
    const safeBranch = branchCode ? String(branchCode).trim().toUpperCase() : null;
    const { sql: whereSql, params } = buildWhere(user, range.from, range.to, v, '', safeBranch);
    let idx = params.length + 1;

    const allParams = [...params];
    let searchClause = '';
    if (q) {
        searchClause = ` AND (UPPER(cut_name)    LIKE $${idx}
                          OR  UPPER(invoice_no)  LIKE $${idx}
                          OR  UPPER(customer_id) LIKE $${idx}
                          OR  UPPER(rso_name)    LIKE $${idx}
                          OR  UPPER(branch_code) LIKE $${idx})`;
        allParams.push(`%${q.toUpperCase()}%`);
        idx += 1;
    }

    const amount = amountExprFor(v);
    const safePage = Math.max(1, page);
    const safePer  = Math.min(Math.max(1, perPage), 500);
    const offset = (safePage - 1) * safePer;

    const countSql = `
        SELECT COUNT(*)::int AS total
          FROM payments.v_collections
         ${whereSql} ${searchClause}`;

    const rowsSql = `
        SELECT invoice_date::text                                    AS date,
               branch_code,
               branch_name,
               invoice_no, doc_id, customer_id, cut_name, rso_name,
               unique_bill_id, unique_customer_id, fy_year,
               COALESCE(invoice_amt, 0)::float                        AS invoice_amt,
               ${ALL_MODES.map((m) => `COALESCE(${m}, 0)::float AS ${m}`).join(',\n               ')},
               (${amount})::float                                    AS view_amount
          FROM payments.v_collections
         ${whereSql} ${searchClause}
         ORDER BY invoice_date DESC, view_amount DESC
         LIMIT ${safePer} OFFSET ${offset}`;

    const [{ rows: countRows }, { rows }] = await Promise.all([
        pool.query(countSql, allParams),
        pool.query(rowsSql,  allParams),
    ]);

    return {
        view: v,
        range,
        total: countRows[0]?.total || 0,
        page: safePage,
        perPage: safePer,
        rows,
    };
};

/* ─── Sales↔Payments cross-check (line-level, 2026-05-23) ──────────
 *  Computes per-bill values directly from sales.transactions +
 *  payments.collections so:
 *    (a) numbers reconcile with the showroomHealth rollup (which uses
 *        the same line-level approach), and
 *    (b) we bypass the v_bill_net sign-bug that incorrectly classified
 *        GRN-driven mismatches as MATCH.
 *
 *  Status semantics (per spec §2.13–14):
 *    MATCH    – |sale_net − pay_net| < ₹1
 *    DIFF     – mismatch, split by whether sale had a return (GRN) or not
 *    MISSING  – sale exists but no payment voucher in window
 *
 *  `status` param accepts the original three (MATCH/DIFF/MISSING) plus
 *  two narrowed variants:
 *    DIFF_OTHER – DIFF bills WITHOUT return component (the actionable
 *                 "other charges" — paise rounding, extra payment, etc.)
 *    DIFF_GRN   – DIFF bills WITH return component
 *  The frontend usually wants DIFF_OTHER for the "Value differences"
 *  drilldown, since GRN-driven diffs are already explained by the
 *  GRN Returns block. */
export const billHealth = async ({
    user, from, to, status = 'all', page = 1, perPage = 100, q = '',
    branchCode = null,
} = {}) => {
    await ensurePaymentsSchema();
    const range = dateRangeBounds(from, to);
    const safeBranch = branchCode ? String(branchCode).trim().toUpperCase() : null;

    const params = [range.from, range.to];
    let salesBranchClause = '';
    let paysBranchClause  = '';
    if (safeBranch) {
        params.push(safeBranch);
        const ph = `$${params.length}`;
        salesBranchClause = ` AND UPPER(bs.code) = ${ph}`;
        paysBranchClause  = ` AND UPPER(bp.code) = ${ph}`;
    }
    const salesBs = branchScope(user, params.length + 1, 's');
    params.push(...salesBs.params);
    const paysBs  = branchScope(user, params.length + 1, 'p');
    params.push(...paysBs.params);

    const safePage = Math.max(1, page);
    const safePer  = Math.min(Math.max(1, perPage), 500);
    const offset = (safePage - 1) * safePer;

    /* Search applies to invno / branch_code / customer_name / customer_id
     * — appended at the outer SELECT after the join, so all CTE rows
     * are eligible. */
    const searchParamSlot = params.length + 1;
    let searchClause = '';
    if (q) {
        params.push(`%${String(q).toUpperCase()}%`);
        searchClause = ` AND (
            UPPER(invoice_no) LIKE $${searchParamSlot}
            OR UPPER(branch_code) LIKE $${searchParamSlot}
            OR UPPER(COALESCE(customer_name, '')) LIKE $${searchParamSlot}
            OR COALESCE(customer_id, '') LIKE $${searchParamSlot}
        )`;
    }

    /* Per-bill, line-level — sales side line aggregates + voucher-level
     * payments + customer/RSO enrichment from payments.v_collections. */
    const baseCte = `
        WITH sales_per_bill AS (
            SELECT s._branch_id                                                                  AS branch_id,
                   COALESCE(bs.code, s.code)                                                     AS branch_code,
                   s.invno                                                                       AS invoice_no,
                   MIN(s.sale_date)::text                                                        AS sale_date,
                   SUM(GREATEST(s.qty, 0) * GREATEST(s.finalsalepricewithtax, 0))::float          AS sale_gross,
                   SUM(CASE WHEN s.qty < 0 THEN ABS(s.finalsalepricewithtax) ELSE 0 END)::float   AS sale_return,
                   BOOL_OR(s.qty < 0)                                                            AS sale_has_return,
                   MAX(s.rsoname)                                                                AS sales_rso_name
              FROM sales.transactions s
              LEFT JOIN branches bs ON bs.id = s._branch_id
             WHERE s.sale_date BETWEEN $1::date AND $2::date
               AND s.invno IS NOT NULL AND TRIM(s.invno) <> ''
               ${salesBranchClause}
               ${salesBs.sql}
             GROUP BY s._branch_id, COALESCE(bs.code, s.code), s.invno
        ),
        pay_per_bill AS (
            SELECT p._branch_id                                                                  AS branch_id,
                   COALESCE(bp.code, p.code)                                                     AS branch_code,
                   p.invoice_no                                                                  AS invoice_no,
                   SUM(p.invoice_amt)::float                                                     AS pay_net,
                   MAX(p.invoice_date)::text                                                     AS pay_date,
                   /* Pick a customer name — payments side has it on each voucher */
                   MAX(p.customer_id)                                                            AS customer_id,
                   MAX(p.cut_name)                                                               AS customer_name,
                   MAX(p.rso_name)                                                               AS pay_rso_name,
                   /* Mode hint — top mode amount for the bill */
                   SUM(COALESCE(p.cash, 0))::float                                               AS m_cash,
                   SUM(COALESCE(p.cc, 0))::float                                                 AS m_cc,
                   SUM(COALESCE(p.upi, 0))::float                                                AS m_upi,
                   SUM(COALESCE(p.cheque, 0))::float                                             AS m_cheque,
                   SUM(COALESCE(p.neft, 0))::float                                               AS m_neft,
                   SUM(COALESCE(p.adv, 0))::float                                                AS m_adv,
                   SUM(COALESCE(p.gep, 0))::float                                                AS m_gep,
                   SUM(COALESCE(p.coa, 0))::float                                                AS m_coa,
                   SUM(COALESCE(p.sls, 0))::float                                                AS m_sls
              FROM payments.collections p
              LEFT JOIN branches bp ON bp.id = p._branch_id
             WHERE p.invoice_date BETWEEN $1::date AND $2::date
               AND p.invoice_no IS NOT NULL AND TRIM(p.invoice_no) <> ''
               ${paysBranchClause}
               ${paysBs.sql}
             GROUP BY p._branch_id, COALESCE(bp.code, p.code), p.invoice_no
        ),
        per_bill AS (
            SELECT COALESCE(s.branch_id,  p.branch_id)                                           AS branch_id,
                   COALESCE(s.branch_code, p.branch_code, '—')                                   AS branch_code,
                   COALESCE(s.invoice_no, p.invoice_no)                                          AS invoice_no,
                   COALESCE(s.sale_date, p.pay_date)                                             AS sale_date,
                   COALESCE(s.sale_gross,  0)::float                                             AS sale_gross,
                   COALESCE(s.sale_return, 0)::float                                             AS sale_return,
                   (COALESCE(s.sale_gross, 0) - COALESCE(s.sale_return, 0))::float               AS sale_net_value,
                   COALESCE(s.sale_has_return, FALSE)                                            AS sale_has_return,
                   p.pay_net::float                                                              AS pay_net_value,
                   p.customer_id                                                                 AS customer_id,
                   p.customer_name                                                               AS customer_name,
                   COALESCE(p.pay_rso_name, s.sales_rso_name)                                    AS rso_name,
                   /* Top mode by amount */
                   GREATEST(p.m_cash, p.m_cc, p.m_upi, p.m_cheque, p.m_neft,
                            p.m_adv, p.m_gep, p.m_coa, p.m_sls)                                  AS top_mode_value,
                   (CASE GREATEST(p.m_cash, p.m_cc, p.m_upi, p.m_cheque, p.m_neft,
                                  p.m_adv, p.m_gep, p.m_coa, p.m_sls)
                       WHEN p.m_cash   THEN 'CASH'
                       WHEN p.m_cc     THEN 'CC'
                       WHEN p.m_upi    THEN 'UPI'
                       WHEN p.m_cheque THEN 'Cheque'
                       WHEN p.m_neft   THEN 'NEFT'
                       WHEN p.m_adv    THEN 'Advance'
                       WHEN p.m_gep    THEN 'GEP'
                       WHEN p.m_coa    THEN 'COA'
                       WHEN p.m_sls    THEN 'SLS'
                       ELSE NULL END)                                                            AS top_mode_label,
                   (s.invoice_no IS NULL)                                                        AS only_in_pay,
                   (p.invoice_no IS NULL)                                                        AS only_in_sales,
                   CASE
                       WHEN p.invoice_no IS NULL THEN NULL
                       WHEN s.invoice_no IS NULL THEN NULL
                       ELSE ((COALESCE(s.sale_gross,0) - COALESCE(s.sale_return,0)) - p.pay_net)
                   END                                                                           AS net_value_diff,
                   CASE
                       WHEN p.invoice_no IS NULL AND COALESCE(s.sale_gross, 0) > 0 THEN 'MISSING'
                       WHEN s.invoice_no IS NULL THEN 'ONLY_PAY'
                       WHEN ABS((COALESCE(s.sale_gross,0) - COALESCE(s.sale_return,0)) - p.pay_net) < 1 THEN 'MATCH'
                       WHEN COALESCE(s.sale_has_return, FALSE) THEN 'DIFF_GRN'
                       ELSE 'DIFF_OTHER'
                   END                                                                           AS match_status
              FROM sales_per_bill s
         FULL OUTER JOIN pay_per_bill p
                ON p.branch_id = s.branch_id AND p.invoice_no = s.invoice_no
        )`;

    /* Status filter — map the original status values to the new
     * fine-grained ones. DIFF (old) = DIFF_OTHER + DIFF_GRN. */
    let statusFilter = '';
    if (status === 'MATCH') {
        statusFilter = `WHERE match_status = 'MATCH'`;
    } else if (status === 'DIFF') {
        /* Old behaviour — include BOTH GRN and Other diffs. */
        statusFilter = `WHERE match_status IN ('DIFF_OTHER', 'DIFF_GRN')`;
    } else if (status === 'DIFF_OTHER') {
        statusFilter = `WHERE match_status = 'DIFF_OTHER'`;
    } else if (status === 'DIFF_GRN') {
        statusFilter = `WHERE match_status = 'DIFF_GRN'`;
    } else if (status === 'MISSING') {
        statusFilter = `WHERE match_status = 'MISSING'`;
    } else {
        statusFilter = `WHERE 1=1`;
    }
    statusFilter += searchClause;

    const summarySql = `
        ${baseCte}
        SELECT match_status,
               COUNT(*)::int                              AS bills,
               COALESCE(SUM(sale_net_value), 0)::float    AS sale_net_value,
               COALESCE(SUM(pay_net_value),  0)::float    AS pay_net_value
          FROM per_bill
         GROUP BY match_status`;

    const rowsSql = `
        ${baseCte}
        SELECT branch_code,
               invoice_no,
               sale_date::text,
               sale_gross::float,
               sale_return::float,
               sale_net_value::float,
               sale_has_return,
               pay_net_value::float,
               net_value_diff::float,
               match_status,
               rso_name,
               customer_id,
               customer_name,
               top_mode_label,
               top_mode_value::float
          FROM per_bill
         ${statusFilter}
         ORDER BY
            CASE match_status
                WHEN 'MISSING'    THEN 0
                WHEN 'DIFF_OTHER' THEN 1
                WHEN 'DIFF_GRN'   THEN 2
                WHEN 'ONLY_PAY'   THEN 3
                ELSE 4
            END,
            ABS(COALESCE(net_value_diff, 999999999)) DESC NULLS LAST,
            sale_date DESC
         LIMIT ${safePer} OFFSET ${offset}`;

    const countSql = `
        ${baseCte}
        SELECT COUNT(*)::int AS total
          FROM per_bill
         ${statusFilter}`;

    const [summary, rows, count] = await Promise.all([
        pool.query(summarySql, params.slice(0, /* CTE only uses params up to end */ params.length - (q ? 1 : 0))).then((r) => r.rows),
        pool.query(rowsSql,    params).then((r) => r.rows),
        pool.query(countSql,   params).then((r) => r.rows[0]?.total || 0),
    ]);

    /* Expose `unique_bill_id` for React keys (composed here, not from view). */
    const enriched = rows.map((r) => ({
        ...r,
        unique_bill_id: `${r.branch_code}/${r.invoice_no}`,
        /* Backwards-compat: front-end checks `sale_fully_returned` /
         * `is_partial_return` aren't surfaced here — keep null. */
    }));

    return {
        range,
        branchCode: safeBranch,
        status,
        summary,
        total: count,
        page: safePage,
        perPage: safePer,
        rows: enriched,
    };
};
