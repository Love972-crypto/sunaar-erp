/* ───────────────────────────────────────────────────────────────────────
   Advance-orders READ queries — list + summary for the Advance Orders page.
   RBAC-scoped (mirrors salesInsights.branchScope):
     • super_admin / admin      → all branches
     • branch_manager / manager → own branch(es) via _branch_id
     • user (RSO)               → own orders via rso_key = 'E:<empcode>'
   Sort columns are chosen from an allowlist (never interpolate raw input).
   ─────────────────────────────────────────────────────────────────── */

import * as XLSX from 'xlsx';
import { pool } from '../config/db.js';
import { ensureSchema } from './advanceOrdersStorage.service.js';

const STAGE_LABEL = {
    pending_send: 'Pending send', sent_to_vendor: 'Sent to vendor', confirmed_by_vendor: 'Confirmed by vendor',
    rejected_by_vendor: 'Rejected by vendor', dispatched: 'Dispatched', received_at_ho: 'Received at HO',
    sent_to_showroom: 'Sent to showroom', received_at_showroom: 'Received at showroom', delivered: 'Delivered', cancelled: 'Cancelled',
};
const fmtTs = (v) => (v ? new Date(v).toLocaleString('en-CA', { timeZone: 'Asia/Kolkata', hour12: false }).replace(',', '') : '');
const fmtDate = (v) => (v ? new Date(v).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) : '');

const empDigits = (u) => { const m = String(u?.emp_code ?? '').match(/\d+/); return m ? String(Number(m[0])) : null; };

/* Tracking floor — the system started mid-2026, so orders booked before this
   are legacy backlog (many already delivered) and are hidden from the tracking
   view. Adjustable via env; default 1-Jun-2026. */
const TRACKING_FROM = /^\d{4}-\d{2}-\d{2}$/.test(process.env.ORDERS_TRACKING_FROM || '')
    ? process.env.ORDERS_TRACKING_FROM : '2026-06-01';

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
    // Tracking floor: hide pre-launch legacy orders everywhere (list/summary/by-month).
    parts.push(`order_date >= $${idx++}::date`); params.push(TRACKING_FROM);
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
                    OR cnno LIKE $${idx} OR UPPER(COALESCE(rso_name,'')) LIKE UPPER($${idx})
                    OR EXISTS (SELECT 1 FROM orders.advance_order_detail d
                                WHERE d.branch_code = orders.advance_orders.branch_code
                                  AND d.order_no    = orders.advance_orders.order_no
                                  AND (UPPER(COALESCE(d.src_vendor_name,'')) LIKE UPPER($${idx})
                                       OR COALESCE(d.tag_id_no,'')    LIKE $${idx}
                                       OR UPPER(COALESCE(d.product_name,'')) LIKE UPPER($${idx}))))`);
        params.push(`%${q}%`); idx++;
    }
    let whereSql = parts.length ? `WHERE ${parts.join(' AND ')}` : 'WHERE TRUE';
    const scope = scopeFragment(user, idx);
    whereSql += scope.sql;
    params.push(...scope.params);
    return { whereSql, params, nextIdx: scope.nextIdx };
};

/* Attach the richer-SP decoration (photo id + order-book vendor + size/making/
   delivery) to a page of snapshot rows. Joined in JS on (branch_code, order_no)
   to avoid ambiguity with the shared unqualified WHERE builder. `photo_id` is
   the detail-row id when a stored photo exists (served via /order-photo/:id). */
const DETAIL_COLS = ['image_status','src_vendor_name','src_vendor_tag','product_name','weight_range','size','making_per','tag_id_no','delivery_date','qty'];
const attachDetail = async (rows) => {
    if (!rows.length) return rows;
    const bcs = rows.map((r) => r.branch_code);
    const nos = rows.map((r) => String(r.order_no ?? ''));
    const { rows: dets } = await pool.query(
        `SELECT branch_code, order_no, image_status, src_vendor_name, src_vendor_tag, product_name,
                weight_range, size, making_per, tag_id_no, delivery_date, qty,
                CASE WHEN photo_data IS NOT NULL THEN id ELSE NULL END AS photo_id
           FROM orders.advance_order_detail
          WHERE (branch_code, order_no) IN (SELECT * FROM unnest($1::text[], $2::text[]))`,
        [bcs, nos]);
    const map = new Map(dets.map((d) => [`${d.branch_code}|${d.order_no}`, d]));
    for (const r of rows) {
        const d = map.get(`${r.branch_code}|${String(r.order_no ?? '')}`);
        r.photo_id = d?.photo_id ?? null;
        for (const c of DETAIL_COLS) r[c] = d ? d[c] : null;
    }
    return rows;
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
    return { total, page, perPage, pages, rows: await attachDetail(rowsRes.rows) };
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

/** Full report workbook: Orders sheet (one row/order + all stage timestamps)
 *  + Activity sheet (one row per timeline event). Respects filters + RBAC +
 *  tracking floor. Returns { buffer, filename, contentType }. */
export const exportOrdersXlsx = async ({ user, status = 'all', branch = null, month = null, q = '' } = {}) => {
    await ensureSchema();
    const { whereSql, params } = buildWhere(user, { status, branch, month, q });

    // Orders + their fulfilment (CTE keeps the filtered snapshot unambiguous, then joins).
    const ordRes = await pool.query(
        `WITH ord AS (
            SELECT branch_code, order_id, fy_year, order_no, cnno, order_date, customer_name, mobile,
                   product, total_order_wt, goldrate, rate_freeze, balance_amount, rso_name, emp_code, status
              FROM orders.advance_orders ${whereSql}
         )
         SELECT ord.*, f.id AS ful_id, f.stage, v.vendor_name, b.name AS dest_branch_name,
                f.inventory_remark, f.vendor_remark,
                f.sent_at, f.confirmed_at, f.rejected_at, f.dispatched_at, f.ho_received_at,
                f.showroom_sent_at, f.showroom_received_at, f.delivered_at, f.cancelled_at,
                (SELECT string_agg(t.tag_id, ', ' ORDER BY t.entered_at)
                   FROM orders.fulfilment_tags t WHERE t.fulfilment_id = f.id) AS tag_ids
           FROM ord
           LEFT JOIN orders.advance_fulfilment f
                  ON f.branch_code = ord.branch_code AND f.order_id = ord.order_id AND f.fy_year = ord.fy_year
           LEFT JOIN vendors.accounts v ON v.id = f.vendor_id
           LEFT JOIN branches b         ON b.id = f.dest_branch_id
          ORDER BY ord.order_date DESC, ord.branch_code, ord.order_id`,
        params);
    const rows = await attachDetail(ordRes.rows);

    const fulIds = rows.map((r) => r.ful_id).filter(Boolean);
    let activity = [];
    if (fulIds.length) {
        const a = await pool.query(
            `SELECT f.branch_code, f.order_id, f.order_no, h.event_type, h.from_stage, h.to_stage,
                    h.actor_name, h.actor_role, h.reason, h.created_at
               FROM orders.fulfilment_history h
               JOIN orders.advance_fulfilment f ON f.id = h.fulfilment_id
              WHERE h.fulfilment_id = ANY($1::bigint[])
              ORDER BY f.branch_code, f.order_id, h.created_at ASC, h.id ASC`,
            [fulIds]);
        activity = a.rows;
    }

    const wb = XLSX.utils.book_new();

    // ── Sheet 1: Orders ──
    const oHead = ['Branch', 'FY', 'Order No', 'CN No', 'Order Date', 'Customer', 'Mobile', 'Product',
        'Weight (g)', 'Gold Rate', 'Rate Frozen', 'Balance', 'RSO', 'RSO Emp', 'Snapshot Status', 'Stage',
        'Vendor', 'Showroom', 'Tag IDs', 'Inventory Remark', 'Vendor Remark',
        'Sent At', 'Confirmed At', 'Rejected At', 'Dispatched At', 'HO Received At',
        'Showroom Sent At', 'Showroom Received At', 'Delivered At', 'Cancelled At',
        'Wt Range', 'Size', 'Making %', 'Delivery Date', 'Qty', 'Order-book Vendor', 'Order-book Tag'];
    const oAoa = [oHead];
    for (const r of rows) {
        oAoa.push([
            r.branch_code, r.fy_year ? `${r.fy_year}-${String((r.fy_year + 1)).slice(2)}` : '',
            r.order_no || r.order_id, r.cnno || '', fmtDate(r.order_date), r.customer_name || '', r.mobile || '',
            r.product || '', Number(r.total_order_wt) || '', Number(r.goldrate) || '', r.rate_freeze ? 'Yes' : 'No',
            Number(r.balance_amount) || 0, r.rso_name || '', r.emp_code || '', r.status || '',
            STAGE_LABEL[r.stage] || 'Pending send', r.vendor_name || '', r.dest_branch_name || '',
            r.tag_ids || '', r.inventory_remark || '', r.vendor_remark || '',
            fmtTs(r.sent_at), fmtTs(r.confirmed_at), fmtTs(r.rejected_at), fmtTs(r.dispatched_at), fmtTs(r.ho_received_at),
            fmtTs(r.showroom_sent_at), fmtTs(r.showroom_received_at), fmtTs(r.delivered_at), fmtTs(r.cancelled_at),
            r.weight_range || '', r.size || '', r.making_per != null ? Number(r.making_per) : '',
            fmtDate(r.delivery_date), r.qty != null ? Number(r.qty) : '', r.src_vendor_name || '', r.src_vendor_tag || '',
        ]);
    }
    const wsO = XLSX.utils.aoa_to_sheet(oAoa);
    wsO['!cols'] = oHead.map((h, i) => ({ wch: [8, 8, 9, 9, 12, 20, 13, 16, 9, 9, 6, 12, 16, 8, 10, 18, 20, 14, 18, 24, 24, 17, 17, 17, 17, 17, 17, 17, 17, 17][i] || 14 }));
    XLSX.utils.book_append_sheet(wb, wsO, 'Orders');

    // ── Sheet 2: Activity (full timeline) ──
    const aHead = ['Branch', 'Order No', 'Event', 'From Stage', 'To Stage', 'By', 'Role', 'Remark / Reason', 'At'];
    const aAoa = [aHead];
    for (const e of activity) {
        aAoa.push([
            e.branch_code, e.order_no || e.order_id, e.event_type || '',
            STAGE_LABEL[e.from_stage] || e.from_stage || '', STAGE_LABEL[e.to_stage] || e.to_stage || '',
            e.actor_name || 'system', e.actor_role || '', e.reason || '', fmtTs(e.created_at),
        ]);
    }
    const wsA = XLSX.utils.aoa_to_sheet(aAoa);
    wsA['!cols'] = [{ wch: 8 }, { wch: 9 }, { wch: 14 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 12 }, { wch: 36 }, { wch: 17 }];
    XLSX.utils.book_append_sheet(wb, wsA, 'Activity');

    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const stamp = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    return {
        buffer,
        filename: `advance-orders-report-${stamp}.xlsx`,
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    };
};
