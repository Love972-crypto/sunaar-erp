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
       dashboard surfaces real, current collection. We achieve this with
       a NOT EXISTS subquery against payments.v_bill_net. */
    const netFilter = netOnly
        ? `AND NOT EXISTS (
               SELECT 1 FROM payments.v_bill_net n
                WHERE n.unique_bill_id = c.unique_bill_id
                  AND n.is_fully_returned
           )`
        : '';

    /* All queries below select FROM the resolved VIEW so branch codes are
       always current. Alias `c` is used wherever we add subqueries. */

    /* 1) Headline totals */
    const totalsSql = `
        SELECT
            COALESCE(SUM(${amount}), 0)::float                       AS value,
            COUNT(DISTINCT invoice_no)::int                          AS bills,
            COUNT(DISTINCT customer_id)
                FILTER (WHERE customer_id IS NOT NULL
                        AND TRIM(customer_id) <> '')::int            AS customers,
            COUNT(DISTINCT branch_code)::int                         AS branches,
            COUNT(DISTINCT rso_name)
                FILTER (WHERE rso_name IS NOT NULL
                        AND TRIM(rso_name) <> '')::int               AS rsos,
            COUNT(*)::int                                            AS rows,
            CASE WHEN COUNT(DISTINCT invoice_no) > 0
                 THEN COALESCE(SUM(${amount}), 0) / COUNT(DISTINCT invoice_no)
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

    /* 3) Top branches — group by resolved branch_code (rename-safe). */
    const branchSql = `
        SELECT branch_code                                           AS code,
               MAX(branch_name)                                      AS name,
               COALESCE(SUM(${amount}), 0)::float                     AS value,
               COUNT(DISTINCT invoice_no)::int                        AS bills,
               COUNT(DISTINCT customer_id)
                   FILTER (WHERE customer_id IS NOT NULL
                           AND TRIM(customer_id) <> '')::int          AS customers
          FROM payments.v_collections c
         ${whereSql} ${netFilter}
         GROUP BY branch_code
         ORDER BY value DESC
         LIMIT 50`;

    /* 4) Top RSOs */
    const rsoSql = `
        SELECT rso_name                                              AS name,
               COALESCE(SUM(${amount}), 0)::float                     AS value,
               COUNT(DISTINCT invoice_no)::int                        AS bills,
               COUNT(DISTINCT customer_id)
                   FILTER (WHERE customer_id IS NOT NULL
                           AND TRIM(customer_id) <> '')::int          AS customers
          FROM payments.v_collections c
         ${whereSql} ${netFilter}
           AND rso_name IS NOT NULL AND TRIM(rso_name) <> ''
         GROUP BY rso_name
         ORDER BY value DESC
         LIMIT 25`;

    /* 5) Daily trend */
    const dailySql = `
        SELECT invoice_date::text                                    AS date,
               COALESCE(SUM(${amount}), 0)::float                     AS value,
               COUNT(DISTINCT invoice_no)::int                        AS bills
          FROM payments.v_collections c
         ${whereSql} ${netFilter}
         GROUP BY invoice_date
         ORDER BY invoice_date DESC
         LIMIT 90`;

    /* 6) Monthly trend (13 months from selected `to` going back) */
    const monthlyParams = [range.from, range.to];
    let monthlyIdx = 3;
    let monthlyBranchClause = '';
    if (user && !['super_admin', 'admin'].includes(user.role)) {
        const ids = Array.isArray(user.branch_ids)
            ? user.branch_ids.map(Number).filter(Boolean) : [];
        if (ids.length) {
            monthlyParams.push(ids);
            monthlyBranchClause = ` AND _branch_id = ANY($${monthlyIdx}::int[])`;
        } else {
            monthlyBranchClause = ' AND 1=0';
        }
    }
    const monthlyNetFilter = netOnly
        ? `AND NOT EXISTS (
               SELECT 1 FROM payments.v_bill_net n
                WHERE n.unique_bill_id = v_collections.unique_bill_id
                  AND n.is_fully_returned
           )`
        : '';
    const monthlySql = `
        SELECT TO_CHAR(invoice_date, 'YYYY-MM')                      AS month,
               COALESCE(SUM(${amount}), 0)::float                     AS value,
               COUNT(DISTINCT invoice_no)::int                        AS bills
          FROM payments.v_collections
         WHERE invoice_date >= (DATE_TRUNC('month', $1::date) - INTERVAL '12 months')
           AND invoice_date <= $2::date
           AND ${rowFilterFor(v)}
           ${monthlyBranchClause}
           ${monthlyNetFilter}
         GROUP BY TO_CHAR(invoice_date, 'YYYY-MM')
         ORDER BY month DESC
         LIMIT 13`;

    /* 7) Top customers — grouped by unique_customer_id (rename-safe). */
    const customerSql = `
        SELECT unique_customer_id                                    AS id,
               MAX(customer_id)                                      AS customer_id,
               MAX(cut_name)                                         AS name,
               MAX(branch_code)                                      AS branch_code,
               COALESCE(SUM(${amount}), 0)::float                     AS value,
               COUNT(DISTINCT invoice_no)::int                        AS bills,
               MAX(invoice_date)::text                               AS last_date
          FROM payments.v_collections c
         ${whereSql} ${netFilter}
           AND customer_id IS NOT NULL AND TRIM(customer_id) <> ''
         GROUP BY unique_customer_id
         ORDER BY value DESC
         LIMIT 25`;

    /* 8) Returns summary — uses the net VIEW restricted to this range.
          Anchored on `total_paid` (SUM of mode columns) which is the
          mathematically correct number — SP's `invoice_amt` may be
          inflated if it repeats the full bill amount on every voucher row. */
    const returnsParams = [range.from, range.to];
    let returnsBranchClause = '';
    if (safeBranch) {
        returnsParams.push(safeBranch);
        returnsBranchClause = ` AND UPPER(branch_code) = $${returnsParams.length}`;
    }
    const returnsSql = `
        SELECT
            COUNT(*)::int                                            AS bills_total,
            COUNT(*) FILTER (WHERE has_return)::int                  AS bills_with_return,
            COUNT(*) FILTER (WHERE is_fully_returned)::int           AS bills_fully_returned,
            COUNT(*) FILTER (WHERE is_partial_return)::int           AS bills_partial_return,
            /* Gross = payment-side total (no returns in SP). */
            COALESCE(SUM(total_paid), 0)::float                      AS gross_value,
            /* Returns sourced from sales (payments side has none). */
            COALESCE(SUM(sales_return_value), 0)::float              AS return_value,
            /* Net = gross + sales returns (signed). */
            COALESCE(SUM(net_corrected), 0)::float                   AS net_value,
            /* Legacy invoice_amt-based numbers, for cross-comparison */
            COALESCE(SUM(net_invoice_amt), 0)::float                 AS legacy_net_invoice_amt
          FROM payments.v_bill_net n
         WHERE first_date <= $2::date
           AND last_date  >= $1::date
           ${returnsBranchClause}`;

    /* 8b) Reconciliation — sales net vs payments net for the same window.
           Goal: numbers should match. Diff > 0 means sales recorded more
           value than payments captured (or sync gap). Diff < 0 means
           payments has more than sales (rare, usually duplicate row issue). */
    const reconParams = [range.from, range.to];
    let reconBranchSales = '';
    let reconBranchPays  = '';
    if (safeBranch) {
        reconParams.push(safeBranch);
        const ph = `$${reconParams.length}`;
        reconBranchSales = ` AND UPPER(branch_code) = ${ph}`;
        reconBranchPays  = ` AND UPPER(branch_code) = ${ph}`;
    }
    const reconSql = `
        WITH sales_side AS (
            SELECT COUNT(*)::int                              AS bills,
                   COALESCE(SUM(net_value), 0)::float         AS net_value,
                   COALESCE(SUM(gross_value), 0)::float       AS gross_value,
                   COALESCE(SUM(return_value), 0)::float      AS return_value
              FROM sales.v_bill_net
             WHERE last_date  >= $1::date
               AND first_date <= $2::date
               ${reconBranchSales}
        ),
        payments_side AS (
            /* Net = total_paid (payment gross) + sales_return_value (returns
               pulled from sales since payments side has none). Returns are
               negative in sales_return_value so this naturally subtracts. */
            SELECT COUNT(*)::int                              AS bills,
                   COALESCE(SUM(net_corrected), 0)::float     AS net_value,
                   COALESCE(SUM(total_paid), 0)::float        AS gross_value,
                   COALESCE(SUM(sales_return_value), 0)::float
                                                              AS return_value,
                   COALESCE(SUM(net_invoice_amt), 0)::float   AS legacy_invoice_net
              FROM payments.v_bill_net
             WHERE last_date  >= $1::date
               AND first_date <= $2::date
               ${reconBranchPays}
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
          Restricted to the date window. Honours the branchCode scope. */
    const showroomHealthParams = [range.from, range.to];
    let showroomHealthBranch = '';
    if (safeBranch) {
        showroomHealthParams.push(safeBranch);
        showroomHealthBranch = ` AND UPPER(branch_code) = $${showroomHealthParams.length}`;
    }
    const showroomHealthSql = `
        SELECT branch_code                                           AS code,
               MAX(branch_name)                                      AS name,
               COUNT(*)::int                                         AS bills_total,
               COUNT(*) FILTER (WHERE match_status = 'MATCH')::int   AS bills_match,
               COUNT(*) FILTER (WHERE match_status = 'DIFF')::int    AS bills_diff,
               COUNT(*) FILTER (WHERE match_status = 'MISSING')::int AS bills_missing,
               COALESCE(SUM(sale_net_value), 0)::float                AS sale_net_value,
               COALESCE(SUM(pay_net_value),  0)::float                AS pay_net_value,
               COALESCE(SUM(net_value_diff), 0)::float                AS value_diff
          FROM sales.v_bill_payment_check
         WHERE sale_last_date  >= $1::date
           AND sale_first_date <= $2::date
           ${showroomHealthBranch}
         GROUP BY branch_code
         ORDER BY bills_missing DESC, ABS(COALESCE(SUM(net_value_diff), 0)) DESC
         LIMIT 100`;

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

    /* Per-mode mix as % of total absolute amount (so refunds don't break it). */
    const modeTotalAbs = ALL_MODES.reduce((s, m) => s + Math.abs(modes?.[m] || 0), 0) || 1;
    const byMode = ALL_MODES.map((m) => ({
        mode:  m,
        label: m.toUpperCase(),
        value: modes?.[m] || 0,
        pct:   ((Math.abs(modes?.[m] || 0) / modeTotalAbs) * 100),
    })).sort((a, b) => Math.abs(b.value) - Math.abs(a.value));

    return {
        view: v,
        range,
        netOnly,
        branchCode: safeBranch,
        totals: totals || { value: 0, bills: 0, customers: 0, branches: 0, rsos: 0, rows: 0, avg_bill: 0 },
        byMode,
        branches,
        rsos,
        customers,
        dailyTrend:   daily.slice().reverse(),
        monthlyTrend: monthly.slice().reverse(),
        returns: returns || {
            bills_total: 0, bills_with_return: 0,
            bills_fully_returned: 0, bills_partial_return: 0,
            gross_value: 0, return_value: 0, net_value: 0,
            legacy_net_invoice_amt: 0,
        },
        showroomHealth,
        reconciliation,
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

/* ─── Paginated transactions list ────────────────────────────────────── */

export const transactionsList = async ({
    user, view = 'dashboard', from, to,
    page = 1, perPage = 50, q = '', branchCode = null,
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

/* ─── Sales↔Payments cross-check ────────────────────────────────────────
   For a given date window, report which sales bills are MISSING in
   payments, which match net values, and which have a diff. Backed by
   `sales.v_bill_payment_check`. */
export const billHealth = async ({
    user, from, to, status = 'all', page = 1, perPage = 100, q = '',
} = {}) => {
    await ensurePaymentsSchema();
    const range = dateRangeBounds(from, to);
    const params = [range.from, range.to];
    let idx = 3;
    let where = `WHERE sale_last_date >= $1::date AND sale_first_date <= $2::date`;

    if (user && !['super_admin', 'admin'].includes(user.role)) {
        const ids = Array.isArray(user.branch_ids)
            ? user.branch_ids.map(Number).filter(Boolean) : [];
        if (ids.length) {
            where += ` AND branch_code IN (
                SELECT UPPER(code) FROM branches WHERE id = ANY($${idx}::int[])
            )`;
            params.push(ids);
            idx += 1;
        } else {
            where += ' AND 1=0';
        }
    }

    if (['MATCH', 'DIFF', 'MISSING'].includes(status)) {
        where += ` AND match_status = $${idx}`;
        params.push(status);
        idx += 1;
    }

    if (q) {
        where += ` AND (UPPER(invno) LIKE $${idx} OR UPPER(branch_code) LIKE $${idx})`;
        params.push(`%${String(q).toUpperCase()}%`);
        idx += 1;
    }

    const safePage = Math.max(1, page);
    const safePer  = Math.min(Math.max(1, perPage), 500);
    const offset = (safePage - 1) * safePer;

    const summarySql = `
        SELECT match_status,
               COUNT(*)::int                            AS bills,
               COALESCE(SUM(sale_net_value), 0)::float  AS sale_net_value,
               COALESCE(SUM(pay_net_value),  0)::float  AS pay_net_value
          FROM sales.v_bill_payment_check
         ${where}
         GROUP BY match_status`;

    const rowsSql = `
        SELECT *
          FROM sales.v_bill_payment_check
         ${where}
         ORDER BY ABS(COALESCE(net_value_diff, 999999999)) DESC NULLS FIRST,
                  sale_last_date DESC
         LIMIT ${safePer} OFFSET ${offset}`;

    const countSql = `
        SELECT COUNT(*)::int AS total
          FROM sales.v_bill_payment_check
         ${where}`;

    const [summary, rows, count] = await Promise.all([
        pool.query(summarySql, params).then((r) => r.rows),
        pool.query(rowsSql,    params).then((r) => r.rows),
        pool.query(countSql,   params).then((r) => r.rows[0]?.total || 0),
    ]);

    return {
        range,
        summary,
        total: count,
        page: safePage,
        perPage: safePer,
        rows,
    };
};
