/* ───────────────────────────────────────────────────────────────────────
   Payments insights — analytics over payments.collections.

   Public API:
     - overviewInsights({ user, view, from, to })   per-view dashboard data
     - transactionsList(...)                        paginated raw rows

   The `view` slug controls which payment-mode bucket is highlighted and
   which rows are included:

     dashboard       all rows; headline = SUM(invoice_amt)
     gep             rows where gep <> 0    ; headline = SUM(gep)
     sls             rows where sls <> 0    ; headline = SUM(sls)
     advance         rows where adv <> 0    ; headline = SUM(adv)
     booking         rows where bok <> 0    ; headline = SUM(bok)
     customer-order  rows where coa <> 0    ; headline = SUM(coa)
     others          rows where the regular-mode bucket <> 0
                     headline = SUM(cash+cheque+upi+neft+cc+app+credit+
                                    cn+grn+ibt+sep)

   Branch scope: super_admin/admin see ALL; others limited to user.branch_ids.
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

/** Headline SUM expression for the given view, optionally qualified
 *  with a table alias (e.g. 'c.'). */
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

/** Row filter — dashboard sees all rows, specific views only see rows where
 *  the relevant column is non-zero. */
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

/** Build WHERE clause + params bound to a specific table alias. */
const buildWhere = (user, from, to, view, alias = '') => {
    const params = [from, to];
    let idx = 3;
    const p = alias ? `${alias}.` : '';
    let sql = `WHERE ${p}invoice_date >= $1 AND ${p}invoice_date <= $2`
            + ` AND ${rowFilterFor(view, alias)}`;
    const bs = branchScope(user, idx, alias);
    sql += ` ${bs.sql}`;
    params.push(...bs.params);
    idx = bs.nextIdx;
    return { sql, params, nextIdx: idx };
};

/* ─── Main entry ─────────────────────────────────────────────────────── */

export const overviewInsights = async ({ user, view = 'dashboard', from, to } = {}) => {
    await ensurePaymentsSchema();
    const v = VALID_VIEWS.includes(view) ? view : 'dashboard';
    const range = dateRangeBounds(from, to);

    /* Unaliased WHERE for the plain queries (totals, modes, daily, customer, rso). */
    const { sql: whereSql, params } = buildWhere(user, range.from, range.to, v);
    const amount = amountExprFor(v);

    /* Aliased WHERE for the branch query that JOINs branches. */
    const { sql: whereSqlC, params: paramsC } = buildWhere(user, range.from, range.to, v, 'c');
    const amountC = amountExprFor(v, 'c');

    /* Headline totals */
    const totalsSql = `
        SELECT
            COALESCE(SUM(${amount}), 0)::float                       AS value,
            COUNT(DISTINCT invoice_no)::int                          AS bills,
            COUNT(DISTINCT customer_id)
                FILTER (WHERE customer_id IS NOT NULL
                        AND TRIM(customer_id) <> '')::int            AS customers,
            COUNT(DISTINCT UPPER(code))::int                         AS branches,
            COUNT(DISTINCT rso_name)
                FILTER (WHERE rso_name IS NOT NULL
                        AND TRIM(rso_name) <> '')::int               AS rsos,
            COUNT(*)::int                                            AS rows,
            CASE WHEN COUNT(DISTINCT invoice_no) > 0
                 THEN COALESCE(SUM(${amount}), 0) / COUNT(DISTINCT invoice_no)
                 ELSE 0 END::float                                   AS avg_bill
          FROM payments.collections
         ${whereSql}`;

    /* Per-mode breakdown — full mix even inside a specific view. */
    const modeSelects = ALL_MODES
        .map((m) => `COALESCE(SUM(${m}), 0)::float AS ${m}`).join(',\n            ');
    const modeSql = `
        SELECT ${modeSelects}
          FROM payments.collections
         ${whereSql}`;

    /* Top branches — JOIN to branches for friendly name. */
    const branchSql = `
        SELECT UPPER(c.code)                                         AS code,
               COALESCE(b.name, c.code)                              AS name,
               COALESCE(SUM(${amountC}), 0)::float                    AS value,
               COUNT(DISTINCT c.invoice_no)::int                      AS bills,
               COUNT(DISTINCT c.customer_id)
                   FILTER (WHERE c.customer_id IS NOT NULL
                           AND TRIM(c.customer_id) <> '')::int        AS customers
          FROM payments.collections c
          LEFT JOIN branches b ON b.id = c._branch_id
         ${whereSqlC}
         GROUP BY UPPER(c.code), COALESCE(b.name, c.code)
         ORDER BY value DESC
         LIMIT 50`;

    /* Top RSOs */
    const rsoSql = `
        SELECT rso_name                                              AS name,
               COALESCE(SUM(${amount}), 0)::float                     AS value,
               COUNT(DISTINCT invoice_no)::int                        AS bills,
               COUNT(DISTINCT customer_id)
                   FILTER (WHERE customer_id IS NOT NULL
                           AND TRIM(customer_id) <> '')::int          AS customers
          FROM payments.collections
         ${whereSql}
           AND rso_name IS NOT NULL AND TRIM(rso_name) <> ''
         GROUP BY rso_name
         ORDER BY value DESC
         LIMIT 25`;

    /* Daily trend over the selected window */
    const dailySql = `
        SELECT invoice_date::text                                    AS date,
               COALESCE(SUM(${amount}), 0)::float                     AS value,
               COUNT(DISTINCT invoice_no)::int                        AS bills
          FROM payments.collections
         ${whereSql}
         GROUP BY invoice_date
         ORDER BY invoice_date DESC
         LIMIT 90`;

    /* Monthly trend — last 13 months (independent of selected window) */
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
    const monthlySql = `
        SELECT TO_CHAR(invoice_date, 'YYYY-MM')                      AS month,
               COALESCE(SUM(${amount}), 0)::float                     AS value,
               COUNT(DISTINCT invoice_no)::int                        AS bills
          FROM payments.collections
         WHERE invoice_date >= (DATE_TRUNC('month', $1::date) - INTERVAL '12 months')
           AND invoice_date <= $2::date
           AND ${rowFilterFor(v)}
           ${monthlyBranchClause}
         GROUP BY TO_CHAR(invoice_date, 'YYYY-MM')
         ORDER BY month DESC
         LIMIT 13`;

    /* Top customers */
    const customerSql = `
        SELECT customer_id                                           AS id,
               MAX(cut_name)                                         AS name,
               UPPER(MAX(code))                                      AS branch_code,
               COALESCE(SUM(${amount}), 0)::float                     AS value,
               COUNT(DISTINCT invoice_no)::int                        AS bills,
               MAX(invoice_date)::text                               AS last_date
          FROM payments.collections
         ${whereSql}
           AND customer_id IS NOT NULL AND TRIM(customer_id) <> ''
         GROUP BY customer_id
         ORDER BY value DESC
         LIMIT 25`;

    const [totals, modes, branches, rsos, daily, monthly, customers] = await Promise.all([
        pool.query(totalsSql,   params).then((r) => r.rows[0]),
        pool.query(modeSql,     params).then((r) => r.rows[0]),
        pool.query(branchSql,   paramsC).then((r) => r.rows),
        pool.query(rsoSql,      params).then((r) => r.rows),
        pool.query(dailySql,    params).then((r) => r.rows),
        pool.query(monthlySql,  monthlyParams).then((r) => r.rows),
        pool.query(customerSql, params).then((r) => r.rows),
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
        totals: totals || {
            value: 0, bills: 0, customers: 0, branches: 0,
            rsos: 0, rows: 0, avg_bill: 0,
        },
        byMode,
        branches,
        rsos,
        customers,
        dailyTrend:   daily.slice().reverse(),
        monthlyTrend: monthly.slice().reverse(),
    };
};

/* ─── Paginated transactions list ────────────────────────────────────── */

export const transactionsList = async ({
    user, view = 'dashboard', from, to,
    page = 1, perPage = 50, q = '',
} = {}) => {
    await ensurePaymentsSchema();
    const v = VALID_VIEWS.includes(view) ? view : 'dashboard';
    const range = dateRangeBounds(from, to);
    const { sql: whereSql, params } = buildWhere(user, range.from, range.to, v);
    let idx = params.length + 1;

    const allParams = [...params];
    let searchClause = '';
    if (q) {
        searchClause = ` AND (UPPER(cut_name)    LIKE $${idx}
                          OR  UPPER(invoice_no)  LIKE $${idx}
                          OR  UPPER(customer_id) LIKE $${idx}
                          OR  UPPER(rso_name)    LIKE $${idx}
                          OR  UPPER(code)        LIKE $${idx})`;
        allParams.push(`%${q.toUpperCase()}%`);
        idx += 1;
    }

    const amount = amountExprFor(v);
    const safePage = Math.max(1, page);
    const safePer  = Math.min(Math.max(1, perPage), 500);
    const offset = (safePage - 1) * safePer;

    const countSql = `
        SELECT COUNT(*)::int AS total
          FROM payments.collections
         ${whereSql} ${searchClause}`;

    const rowsSql = `
        SELECT invoice_date::text                                    AS date,
               UPPER(code)                                           AS branch_code,
               invoice_no, doc_id, customer_id, cut_name, rso_name,
               COALESCE(invoice_amt, 0)::float                        AS invoice_amt,
               ${ALL_MODES.map((m) => `COALESCE(${m}, 0)::float AS ${m}`).join(',\n               ')},
               (${amount})::float                                    AS view_amount
          FROM payments.collections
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
