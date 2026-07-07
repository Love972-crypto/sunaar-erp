/* ───────────────────────────────────────────────────────────────────────
   Advance-orders READ queries — list + summary for the Advance Orders board.

   2026-07-07: board reads ONLY orders.advance_order_detail (fed by
   SP_PROORDERSTATUSREPORTS_AllBranchInHO). No customer name/mobile/CN/balance
   (the SP doesn't return them). RBAC-scoped:
     • super_admin / admin / inventory → all branches
     • branch_manager / manager        → own branch(es) via _branch_id
     • user (RSO)                       → own orders via rso_key = 'E:<empcode>'
   Sort columns come from an allowlist (never interpolate raw input).
   ─────────────────────────────────────────────────────────────────── */

import * as XLSX from 'xlsx';
import { pool } from '../config/db.js';
import { ensureSchema } from './advanceOrdersStorage.service.js';

const fmtDate = (v) => (v ? new Date(v).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) : '');
const empDigits = (u) => { const m = String(u?.emp_code ?? '').match(/\d+/); return m ? String(Number(m[0])) : null; };

/* Tracking floor — orders booked before this are legacy backlog (hidden). */
const TRACKING_FROM = /^\d{4}-\d{2}-\d{2}$/.test(process.env.ORDERS_TRACKING_FROM || '')
    ? process.env.ORDERS_TRACKING_FROM : '2026-06-01';

const TABLE = 'orders.advance_order_detail';

/** Parameterised RBAC fragment starting at $startIdx. admin + inventory = all. */
const scopeFragment = (user, startIdx) => {
    if (!user || ['super_admin', 'admin', 'inventory'].includes(user.role)) return { sql: '', params: [], nextIdx: startIdx };
    const ids = Array.isArray(user.branch_ids) ? user.branch_ids.map(Number).filter(Boolean) : [];
    if (!ids.length) return { sql: ' AND 1=0', params: [], nextIdx: startIdx };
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
    date_desc:     'order_date DESC NULLS LAST, order_no DESC',
    date_asc:      'order_date ASC  NULLS LAST, order_no ASC',
    delivery_asc:  'delivery_date ASC  NULLS LAST, order_date DESC',
    delivery_desc: 'delivery_date DESC NULLS LAST, order_date DESC',
    weight_desc:   'total_order_wt DESC NULLS LAST, order_date DESC',
    weight_asc:    'total_order_wt ASC  NULLS LAST, order_date DESC',
    branch:        'branch_code ASC, order_date DESC',
};

/** Build WHERE (floor/status/branch/month/search) + RBAC scope. */
const buildWhere = (user, { status, branch, month, q }, { withStatus = true } = {}) => {
    const parts = [];
    const params = [];
    let idx = 1;
    parts.push(`order_date >= $${idx++}::date`); params.push(TRACKING_FROM);
    if (withStatus && (status === 'open' || status === 'closed')) { parts.push(`status = $${idx++}`); params.push(status); }
    if (branch) { parts.push(`branch_code = $${idx++}`); params.push(String(branch).toUpperCase().trim()); }
    if (month && /^\d{4}-\d{2}$/.test(month)) {
        parts.push(`order_date >= $${idx}::date AND order_date < ($${idx}::date + INTERVAL '1 month')`);
        params.push(`${month}-01`); idx++;
    }
    if (q) {
        parts.push(`(order_no LIKE $${idx}
                    OR UPPER(COALESCE(product_name,''))   LIKE UPPER($${idx})
                    OR UPPER(COALESCE(src_vendor_name,'')) LIKE UPPER($${idx})
                    OR UPPER(COALESCE(src_vendor_tag,''))  LIKE UPPER($${idx})
                    OR COALESCE(tag_id_no,'')             LIKE $${idx}
                    OR UPPER(COALESCE(rso_name,''))       LIKE UPPER($${idx}))`);
        params.push(`%${q}%`); idx++;
    }
    let whereSql = parts.length ? `WHERE ${parts.join(' AND ')}` : 'WHERE TRUE';
    const scope = scopeFragment(user, idx);
    whereSql += scope.sql;
    params.push(...scope.params);
    return { whereSql, params, nextIdx: scope.nextIdx };
};

const LIST_COLS = `branch_code, order_no, order_date, delivery_date, fy_year, customer_id,
    product_name, weight_range, size, making_per, tag_id_no, src_vendor_name, src_vendor_tag,
    qty, goldrate, rate_freeze, total_order_wt, rso_name, rso_name_raw, emp_code, rso_key,
    image_status, status, closed_at,
    (CASE WHEN photo_data IS NOT NULL THEN id ELSE NULL END) AS photo_id,
    (SELECT f.stage FROM orders.advance_fulfilment f
       WHERE f.branch_code = orders.advance_order_detail.branch_code
         AND f.order_id::text = orders.advance_order_detail.order_no
       ORDER BY f.fy_year DESC LIMIT 1)                                    AS stage,
    (SELECT v.vendor_name FROM orders.advance_fulfilment f
       LEFT JOIN vendors.accounts v ON v.id = f.vendor_id
       WHERE f.branch_code = orders.advance_order_detail.branch_code
         AND f.order_id::text = orders.advance_order_detail.order_no
       ORDER BY f.fy_year DESC LIMIT 1)                                    AS assigned_vendor`;

/** Paginated + filtered order list. */
export const listOrders = async ({ user, status = 'open', branch = null, month = null, q = '', page = 1, perPage = 25, sortBy = 'date_desc' } = {}) => {
    await ensureSchema();
    const { whereSql, params, nextIdx } = buildWhere(user, { status, branch, month, q });
    const base = `FROM ${TABLE} ${whereSql}`;

    const totalRes = await pool.query(`SELECT COUNT(*)::int AS n ${base}`, params);
    const total = totalRes.rows[0].n;

    const order = SORTS[sortBy] || SORTS.date_desc;
    const offset = (Math.max(1, page) - 1) * perPage;
    const rowsRes = await pool.query(
        `SELECT ${LIST_COLS} ${base} ORDER BY ${order} LIMIT $${nextIdx} OFFSET $${nextIdx + 1}`,
        [...params, perPage, offset]);

    const pages = Math.max(1, Math.ceil(total / perPage));
    return { total, page, perPage, pages, rows: rowsRes.rows };
};

/** Scoped KPI summary (open + closed) + per-branch open breakdown. */
export const ordersSummary = async ({ user, branch = null, month = null, q = '' } = {}) => {
    await ensureSchema();
    const { whereSql, params } = buildWhere(user, { branch, month, q }, { withStatus: false });
    const base = `FROM ${TABLE} ${whereSql}`;

    const aggRes = await pool.query(
        `SELECT COUNT(*) FILTER (WHERE status='open')::int                                        AS open_count,
                COALESCE(SUM(total_order_wt) FILTER (WHERE status='open'), 0)::numeric(18,3)       AS open_weight,
                COUNT(*) FILTER (WHERE status='closed')::int                                       AS closed_count,
                MIN(order_date) FILTER (WHERE status='open')                                       AS oldest_open_date,
                MIN(delivery_date) FILTER (WHERE status='open' AND delivery_date >= CURRENT_DATE)  AS next_delivery_date,
                COUNT(DISTINCT branch_code) FILTER (WHERE status='open')::int                      AS open_branches
           ${base}`, params);

    const branchRes = await pool.query(
        `SELECT branch_code,
                COUNT(*) FILTER (WHERE status='open')::int                                     AS open_count,
                COALESCE(SUM(total_order_wt) FILTER (WHERE status='open'), 0)::numeric(18,3)   AS open_weight
           ${base} GROUP BY branch_code HAVING COUNT(*) FILTER (WHERE status='open') > 0 ORDER BY branch_code`,
        params);

    return { ...aggRes.rows[0], branches: branchRes.rows };
};

/** Orders bucketed by BOOKING month (order_date), scoped. */
export const ordersByMonth = async ({ user, branch = null, months = 18 } = {}) => {
    await ensureSchema();
    const { whereSql, params, nextIdx } = buildWhere(user, { branch }, { withStatus: false });
    const win = Math.max(1, Math.min(60, Number(months) || 18));
    const res = await pool.query(
        `SELECT to_char(date_trunc('month', order_date), 'YYYY-MM')          AS month,
                COUNT(*)::int                                                AS orders,
                COALESCE(SUM(total_order_wt), 0)::numeric(18,3)              AS weight
           FROM ${TABLE} ${whereSql}
            AND order_date IS NOT NULL
            AND order_date >= (date_trunc('month', CURRENT_DATE) - (($${nextIdx}::int - 1) || ' months')::interval)
          GROUP BY 1
          ORDER BY 1`,
        [...params, win]);
    return res.rows;
};

/** Full report workbook: one Orders sheet (respects filters + RBAC + floor). */
export const exportOrdersXlsx = async ({ user, status = 'all', branch = null, month = null, q = '' } = {}) => {
    await ensureSchema();
    const { whereSql, params } = buildWhere(user, { status, branch, month, q });

    const ordRes = await pool.query(
        `SELECT branch_code, fy_year, order_no, order_date, delivery_date, customer_id, product_name,
                total_order_wt, weight_range, size, making_per, tag_id_no, src_vendor_name, src_vendor_tag,
                qty, goldrate, rate_freeze, rso_name, emp_code, image_status, status
           FROM ${TABLE} ${whereSql}
          ORDER BY order_date DESC, branch_code, order_no`,
        params);
    const rows = ordRes.rows;

    const wb = XLSX.utils.book_new();
    const head = ['Branch', 'FY', 'Order No', 'Order Date', 'Delivery Date', 'Customer ID', 'Product',
        'Weight (g)', 'Wt Range', 'Size', 'Making %', 'Tag ID', 'Vendor', 'Vendor Tag', 'Qty',
        'Gold Rate', 'Rate Frozen', 'RSO', 'RSO Emp', 'Photo', 'Status'];
    const aoa = [head];
    for (const r of rows) {
        aoa.push([
            r.branch_code, r.fy_year ? `${r.fy_year}-${String(r.fy_year + 1).slice(2)}` : '',
            r.order_no, fmtDate(r.order_date), fmtDate(r.delivery_date), r.customer_id ?? '',
            r.product_name || '', r.total_order_wt != null ? Number(r.total_order_wt) : '',
            r.weight_range || '', r.size || '', r.making_per != null ? Number(r.making_per) : '',
            r.tag_id_no || '', r.src_vendor_name || '', r.src_vendor_tag || '', r.qty != null ? Number(r.qty) : '',
            r.goldrate != null ? Number(r.goldrate) : '', r.rate_freeze ? 'Yes' : 'No',
            r.rso_name || '', r.emp_code || '', r.image_status || '', r.status || '',
        ]);
    }
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = head.map((h, i) => ({ wch: [8, 8, 9, 12, 12, 11, 16, 9, 14, 10, 9, 10, 20, 16, 6, 9, 6, 16, 8, 14, 8][i] || 12 }));
    XLSX.utils.book_append_sheet(wb, ws, 'Advance Orders');

    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const stamp = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    return {
        buffer,
        filename: `advance-orders-report-${stamp}.xlsx`,
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    };
};
