/* ───────────────────────────────────────────────────────────────────────
   Advance-orders READ queries — list + summary for the Advance Orders page.
   RBAC-scoped (mirrors salesInsights.branchScope):
     • super_admin / admin      → all branches
     • branch_manager / manager → own branch(es) via _branch_id
     • user (RSO)               → own orders via rso_key = 'E:<empcode>'
   Sort columns are chosen from an allowlist (never interpolate raw input).
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import { ensureSchema } from './advanceOrdersStorage.service.js';

const empDigits = (u) => { const m = String(u?.emp_code ?? '').match(/\d+/); return m ? String(Number(m[0])) : null; };

/** Parameterised RBAC fragment starting at $startIdx. Returns ' AND …' or ''.
 *  admin + inventory = all branches (central procurement drives fulfilment). */
const scopeFragment = (user, startIdx) => {
    if (!user || ['super_admin', 'admin', 'inventory'].includes(user.role)) return { sql: '', params: [], nextIdx: startIdx };
    const ids = Array.isArray(user.branch_ids) ? user.branch_ids.map(Number).filter(Boolean) : [];
    if (!ids.length) return { sql: ' AND 1=0', params: [], nextIdx: startIdx };   // no branch → see nothing
    let sql = ` AND _branch_id = ANY($${startIdx}::int[])`;
    const params = [ids];
    let idx = startIdx + 1;
    if (user.role === 'user') {
        const emp = empDigits(user);
        if (!emp) return { sql: ' AND 1=0', params: [], nextIdx: startIdx };
        sql += ` AND rso_key = $${idx}`;
        params.push(`E:${emp}`);
        idx += 1;
    }
    return { sql, params, nextIdx: idx };
};

const SORTS = {
    date_desc:    'order_date DESC NULLS LAST, order_id DESC',
    date_asc:     'order_date ASC  NULLS LAST, order_id ASC',
    balance_desc: 'balance_amount DESC NULLS LAST, order_date DESC',
    balance_asc:  'balance_amount ASC  NULLS LAST, order_date DESC',
    branch:       'branch_code ASC, order_date DESC',
};

/** Build the WHERE clause (status/branch/month/search) + scope. Returns { whereSql, params, nextIdx }. */
const buildWhere = (user, { status, branch, month, q }, { withStatus = true } = {}) => {
    const parts = [];
    const params = [];
    let idx = 1;
    if (withStatus && (status === 'open' || status === 'closed')) { parts.push(`status = $${idx++}`); params.push(status); }
    if (branch) { parts.push(`branch_code = $${idx++}`); params.push(String(branch).toUpperCase().trim()); }
    if (month && /^\d{4}-\d{2}$/.test(month)) {
        // [monthStart, nextMonth) — index-friendly on idx_adv_order_dt (no function on the column).
        parts.push(`order_date >= $${idx}::date AND order_date < ($${idx}::date + INTERVAL '1 month')`);
        params.push(`${month}-01`); idx++;
    }
    if (q) {
        parts.push(`(UPPER(customer_name) LIKE UPPER($${idx}) OR mobile LIKE $${idx}
                    OR UPPER(product) LIKE UPPER($${idx}) OR order_no LIKE $${idx}
                    OR cnno LIKE $${idx} OR UPPER(COALESCE(rso_name,'')) LIKE UPPER($${idx}))`);
        params.push(`%${q}%`); idx++;
    }
    let whereSql = parts.length ? `WHERE ${parts.join(' AND ')}` : 'WHERE TRUE';
    const scope = scopeFragment(user, idx);
    whereSql += scope.sql;
    params.push(...scope.params);
    return { whereSql, params, nextIdx: scope.nextIdx };
};

/** Paginated + filtered order list. */
export const listOrders = async ({ user, status = 'open', branch = null, month = null, q = '', page = 1, perPage = 25, sortBy = 'date_desc' } = {}) => {
    await ensureSchema();
    const { whereSql, params, nextIdx } = buildWhere(user, { status, branch, month, q });
    const base = `FROM orders.advance_orders ${whereSql}`;

    const totalRes = await pool.query(`SELECT COUNT(*)::int AS n ${base}`, params);
    const total = totalRes.rows[0].n;

    const order = SORTS[sortBy] || SORTS.date_desc;
    const offset = (Math.max(1, page) - 1) * perPage;
    const rowsRes = await pool.query(
        `SELECT branch_code, order_id, fy_year, order_no, cnno, order_date, customer_name, mobile, product,
                goldrate, rate_freeze, total_order_wt, balance_amount,
                rso_name, emp_code, rso_key, status, first_seen_at, last_seen_at, closed_at, close_source,
                (SELECT f.stage FROM orders.advance_fulfilment f
                   WHERE f.branch_code = orders.advance_orders.branch_code
                     AND f.order_id   = orders.advance_orders.order_id
                   ORDER BY f.fy_year DESC LIMIT 1)                                     AS stage,
                (SELECT v.vendor_name FROM orders.advance_fulfilment f
                   LEFT JOIN vendors.accounts v ON v.id = f.vendor_id
                   WHERE f.branch_code = orders.advance_orders.branch_code
                     AND f.order_id   = orders.advance_orders.order_id
                   ORDER BY f.fy_year DESC LIMIT 1)                                     AS vendor_name
           ${base} ORDER BY ${order} LIMIT $${nextIdx} OFFSET $${nextIdx + 1}`,
        [...params, perPage, offset]);

    const pages = Math.max(1, Math.ceil(total / perPage));
    return { total, page, perPage, pages, rows: rowsRes.rows };
};

/** Scoped KPI summary (both open + closed) + per-branch open breakdown. Ignores status filter. */
export const ordersSummary = async ({ user, branch = null, month = null, q = '' } = {}) => {
    await ensureSchema();
    const { whereSql, params } = buildWhere(user, { branch, month, q }, { withStatus: false });
    const base = `FROM orders.advance_orders ${whereSql}`;

    const aggRes = await pool.query(
        `SELECT COUNT(*) FILTER (WHERE status='open')::int                                   AS open_count,
                COALESCE(SUM(balance_amount) FILTER (WHERE status='open'), 0)::numeric(18,2)  AS open_value,
                COUNT(*) FILTER (WHERE status='closed')::int                                  AS closed_count,
                MIN(order_date) FILTER (WHERE status='open')                                  AS oldest_open_date,
                COUNT(DISTINCT branch_code) FILTER (WHERE status='open')::int                 AS open_branches
           ${base}`, params);

    const branchRes = await pool.query(
        `SELECT branch_code,
                COUNT(*) FILTER (WHERE status='open')::int                                   AS open_count,
                COALESCE(SUM(balance_amount) FILTER (WHERE status='open'), 0)::numeric(18,2)  AS open_value
           ${base} GROUP BY branch_code HAVING COUNT(*) FILTER (WHERE status='open') > 0 ORDER BY branch_code`,
        params);

    return { ...aggRes.rows[0], branches: branchRes.rows };
};

/** Orders bucketed by BOOKING month (order_date), last `months` months, scoped.
 *  Ignores open/closed status — counts every order booked in each month. */
export const ordersByMonth = async ({ user, branch = null, months = 18 } = {}) => {
    await ensureSchema();
    const { whereSql, params, nextIdx } = buildWhere(user, { branch }, { withStatus: false });
    const win = Math.max(1, Math.min(60, Number(months) || 18));
    const res = await pool.query(
        `SELECT to_char(date_trunc('month', order_date), 'YYYY-MM')          AS month,
                COUNT(*)::int                                                AS orders,
                COALESCE(SUM(balance_amount), 0)::numeric(18,2)              AS balance
           FROM orders.advance_orders ${whereSql}
            AND order_date IS NOT NULL
            AND order_date >= (date_trunc('month', CURRENT_DATE) - (($${nextIdx}::int - 1) || ' months')::interval)
          GROUP BY 1
          ORDER BY 1`,
        [...params, win]);
    return res.rows;
};
