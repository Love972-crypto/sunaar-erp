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

/** Pure contract mirror used by tests and non-SQL consumers. */
export const deriveAdvanceOrderTracking = ({ stage = null, firstSeenAt, now = new Date() } = {}) => {
    const normalizedStage = stage || 'pending_send';
    const firstSeen = firstSeenAt ? new Date(firstSeenAt) : null;
    const sendDueAt = firstSeen && !Number.isNaN(firstSeen.getTime())
        ? new Date(firstSeen.getTime() + 24 * 60 * 60 * 1000)
        : null;
    const unsent = !stage || stage === 'pending_send';
    const isDelayed = unsent && !!sendDueAt && new Date(now).getTime() >= sendDueAt.getTime();
    const queue = unsent || stage === 'rejected_by_vendor' ? 'needs_send'
        : stage === 'sent_to_vendor' ? 'awaiting_vendor'
            : stage === 'confirmed_by_vendor' ? 'confirmed'
                : ['dispatched', 'received_at_ho', 'sent_to_showroom', 'received_at_showroom'].includes(stage) ? 'in_transit'
                    : stage === 'delivered' ? 'completed' : 'all';
    return { stage: normalizedStage, queue, sendDueAt, isDelayed };
};

/** Parameterised RBAC fragment starting at $startIdx. admin + inventory = all. */
const scopeFragment = (user, startIdx, alias = '') => {
    const col = (name) => alias ? `${alias}.${name}` : name;
    if (!user || ['super_admin', 'admin', 'inventory'].includes(user.role)) return { sql: '', params: [], nextIdx: startIdx };
    const ids = Array.isArray(user.branch_ids) ? user.branch_ids.map(Number).filter(Boolean) : [];
    if (!ids.length) return { sql: ' AND 1=0', params: [], nextIdx: startIdx };
    let sql = ` AND ${col('_branch_id')} = ANY($${startIdx}::int[])`;
    const params = [ids];
    let idx = startIdx + 1;
    if (user.role === 'user') {
        const emp = empDigits(user);
        if (!emp) return { sql: ' AND 1=0', params: [], nextIdx: startIdx };
        sql += ` AND ${col('rso_key')} = $${idx}`;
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

const COMMAND_FROM = `${TABLE} d
    LEFT JOIN LATERAL (
        SELECT af.*
          FROM orders.advance_fulfilment af
         WHERE af.branch_code = d.branch_code
           AND (af.order_no = d.order_no OR (af.order_no IS NULL AND af.order_id::text = d.order_no))
         ORDER BY (af.fy_year = d.fy_year) DESC, af.fy_year DESC, af.id DESC
         LIMIT 1
    ) f ON TRUE
    LEFT JOIN vendors.accounts av ON av.id = f.vendor_id`;

const QUEUE_PREDICATES = {
    needs_send:      `(f.id IS NULL OR f.stage='rejected_by_vendor')`,
    awaiting_vendor: `f.stage='sent_to_vendor'`,
    confirmed:       `f.stage='confirmed_by_vendor'`,
    in_transit:      `f.stage IN ('dispatched','received_at_ho','sent_to_showroom','received_at_showroom')`,
    completed:       `f.stage='delivered'`,
};

const ATTENTION_PREDICATES = {
    delayed:         `(f.id IS NULL AND NOW() >= d.first_seen_at + INTERVAL '24 hours')`,
    rejected:        `f.stage='rejected_by_vendor'`,
    vendor_rejected: `f.stage='rejected_by_vendor'`,
    email_failed:    `f.notification_status='failed'`,
};

/** WHERE for workflow-aware list/summary queries. */
const buildCommandWhere = (user, {
    sourceStatus = 'open', branch = null, month = null, q = '', queue = 'all', attention = null,
} = {}, { includeWorkflowFilters = true } = {}) => {
    const parts = [];
    const params = [];
    let idx = 1;
    parts.push(`d.order_date >= $${idx++}::date`); params.push(TRACKING_FROM);
    if (sourceStatus === 'open' || sourceStatus === 'closed') {
        parts.push(`d.status = $${idx++}`); params.push(sourceStatus);
    }
    if (branch) { parts.push(`d.branch_code = $${idx++}`); params.push(String(branch).toUpperCase().trim()); }
    if (month && /^\d{4}-\d{2}$/.test(month)) {
        parts.push(`d.order_date >= $${idx}::date AND d.order_date < ($${idx}::date + INTERVAL '1 month')`);
        params.push(`${month}-01`); idx++;
    }
    if (q) {
        parts.push(`(d.order_no LIKE $${idx}
                    OR UPPER(COALESCE(f.requested_product_name,d.product_name,'')) LIKE UPPER($${idx})
                    OR UPPER(COALESCE(d.src_vendor_name,'')) LIKE UPPER($${idx})
                    OR UPPER(COALESCE(av.vendor_name,'')) LIKE UPPER($${idx})
                    OR UPPER(COALESCE(d.src_vendor_tag,'')) LIKE UPPER($${idx})
                    OR COALESCE(d.tag_id_no,'') LIKE $${idx}
                    OR UPPER(COALESCE(d.rso_name,'')) LIKE UPPER($${idx}))`);
        params.push(`%${q}%`); idx++;
    }
    if (includeWorkflowFilters && QUEUE_PREDICATES[queue]) parts.push(QUEUE_PREDICATES[queue]);
    if (includeWorkflowFilters && ATTENTION_PREDICATES[attention]) parts.push(ATTENTION_PREDICATES[attention]);
    let whereSql = `WHERE ${parts.join(' AND ')}`;
    const scope = scopeFragment(user, idx, 'd');
    whereSql += scope.sql;
    params.push(...scope.params);
    return { whereSql, params, nextIdx: scope.nextIdx };
};

const COMMAND_LIST_COLS = `d.branch_code, d.order_no, d.order_date, d.delivery_date, d.fy_year, d.customer_id,
    COALESCE(f.requested_product_name, d.product_name) AS product_name,
    d.product_name AS source_product_name, f.requested_category AS category,
    d.weight_range, d.size, d.making_per, d.tag_id_no, d.src_vendor_name, d.src_vendor_tag,
    d.qty, d.goldrate, d.rate_freeze, d.total_order_wt, d.rso_name, d.rso_name_raw,
    d.emp_code, d.rso_key, d.image_status, d.status, d.closed_at, d.first_seen_at,
    (d.first_seen_at + INTERVAL '24 hours') AS send_due_at,
    (f.id IS NULL AND NOW() >= d.first_seen_at + INTERVAL '24 hours') AS is_delayed,
    (CASE WHEN d.photo_data IS NOT NULL THEN d.id ELSE NULL END) AS photo_id,
    COALESCE(f.stage, 'pending_send') AS stage,
    CASE
        WHEN f.id IS NULL OR f.stage='rejected_by_vendor' THEN 'needs_send'
        WHEN f.stage='sent_to_vendor' THEN 'awaiting_vendor'
        WHEN f.stage='confirmed_by_vendor' THEN 'confirmed'
        WHEN f.stage IN ('dispatched','received_at_ho','sent_to_showroom','received_at_showroom') THEN 'in_transit'
        WHEN f.stage='delivered' THEN 'completed'
        ELSE 'all'
    END AS queue,
    f.vendor_id, av.vendor_name AS assigned_vendor,
    f.sent_at, f.confirmed_at, f.rejected_at, f.dispatched_at, f.ho_received_at,
    f.showroom_sent_at, f.showroom_received_at, f.delivered_at, f.cancelled_at,
    f.notification_status, f.notification_sent_at, f.notification_error,
    CASE WHEN f.requested_category IS NULL THEN NULL ELSE jsonb_build_object(
        'category', f.requested_category,
        'grossWeightMin', f.gross_weight_min, 'grossWeightMax', f.gross_weight_max,
        'netWeightMin', f.net_weight_min, 'netWeightMax', f.net_weight_max,
        'goldCarat', f.gold_carat, 'diamondColor', f.diamond_color,
        'clarity', f.diamond_clarity, 'goldColor', f.gold_color,
        'diamondCaratMin', f.diamond_carat_min, 'diamondCaratMax', f.diamond_carat_max
    ) END AS specifications,
    (SELECT p.id FROM orders.fulfilment_photos p
      WHERE p.fulfilment_id=f.id AND p.photo_kind='reference' LIMIT 1) AS reference_photo_id,
    COALESCE((SELECT COUNT(*)::int FROM orders.fulfilment_photos p WHERE p.fulfilment_id=f.id), 0) AS photo_count`;

const COMMAND_SORTS = {
    date_desc:     'd.order_date DESC NULLS LAST, d.order_no DESC',
    date_asc:      'd.order_date ASC NULLS LAST, d.order_no ASC',
    delivery_asc:  'd.delivery_date ASC NULLS LAST, d.order_date DESC',
    delivery_desc: 'd.delivery_date DESC NULLS LAST, d.order_date DESC',
    weight_desc:   'd.total_order_wt DESC NULLS LAST, d.order_date DESC',
    weight_asc:    'd.total_order_wt ASC NULLS LAST, d.order_date DESC',
    branch:        'd.branch_code ASC, d.order_date DESC',
    needs_send:    `(f.stage='rejected_by_vendor') DESC,
                    (f.id IS NULL AND NOW() >= d.first_seen_at + INTERVAL '24 hours') DESC,
                    (d.first_seen_at + INTERVAL '24 hours') ASC, d.order_date ASC`,
};

/** Paginated + filtered order list. */
export const listOrders = async ({
    user, status, sourceStatus = status || 'open', branch = null, month = null, q = '',
    queue = 'all', attention = null, page = 1, perPage = 25, sortBy = 'date_desc',
} = {}) => {
    await ensureSchema();
    const { whereSql, params, nextIdx } = buildCommandWhere(user, { sourceStatus, branch, month, q, queue, attention });
    const base = `FROM ${COMMAND_FROM} ${whereSql}`;

    const totalRes = await pool.query(`SELECT COUNT(*)::int AS n ${base}`, params);
    const total = totalRes.rows[0].n;

    const order = COMMAND_SORTS[sortBy] || COMMAND_SORTS.date_desc;
    const offset = (Math.max(1, page) - 1) * perPage;
    const rowsRes = await pool.query(
        `SELECT ${COMMAND_LIST_COLS} ${base} ORDER BY ${order} LIMIT $${nextIdx} OFFSET $${nextIdx + 1}`,
        [...params, perPage, offset]);

    const pages = Math.max(1, Math.ceil(total / perPage));
    return { total, page, perPage, pages, rows: rowsRes.rows };
};

/** Scoped KPI summary (open + closed) + per-branch open breakdown. */
export const ordersSummary = async ({ user, sourceStatus = 'all', branch = null, month = null, q = '' } = {}) => {
    await ensureSchema();
    const { whereSql, params } = buildCommandWhere(
        user,
        { sourceStatus, branch, month, q },
        { includeWorkflowFilters: false },
    );
    const base = `FROM ${COMMAND_FROM} ${whereSql}`;

    const aggRes = await pool.query(
        `SELECT COUNT(*) FILTER (WHERE d.status='open')::int AS open_count,
                COALESCE(SUM(d.total_order_wt) FILTER (WHERE d.status='open'), 0)::numeric(18,3) AS open_weight,
                COUNT(*) FILTER (WHERE d.status='closed')::int AS closed_count,
                MIN(d.order_date) FILTER (WHERE d.status='open') AS oldest_open_date,
                MIN(d.delivery_date) FILTER (WHERE d.status='open' AND d.delivery_date >= CURRENT_DATE) AS next_delivery_date,
                COUNT(DISTINCT d.branch_code) FILTER (WHERE d.status='open')::int AS open_branches,
                COUNT(*) FILTER (WHERE f.id IS NULL OR f.stage='rejected_by_vendor')::int AS needs_send,
                COUNT(*) FILTER (WHERE f.stage='sent_to_vendor')::int AS awaiting_vendor,
                COUNT(*) FILTER (WHERE f.stage='confirmed_by_vendor')::int AS confirmed,
                COUNT(*) FILTER (WHERE f.stage IN ('dispatched','received_at_ho','sent_to_showroom','received_at_showroom'))::int AS in_transit,
                COUNT(*) FILTER (WHERE f.stage='delivered')::int AS completed,
                COUNT(*)::int AS all_count,
                COUNT(*) FILTER (WHERE f.id IS NULL AND NOW() >= d.first_seen_at + INTERVAL '24 hours')::int AS delayed,
                COUNT(*) FILTER (WHERE f.stage='rejected_by_vendor')::int AS vendor_rejected,
                COUNT(*) FILTER (WHERE f.notification_status='failed')::int AS email_failed,
                COUNT(*) FILTER (WHERE f.id IS NULL OR f.stage='rejected_by_vendor' OR f.notification_status='failed')::int AS action_count
           ${base}`, params);

    const branchRes = await pool.query(
        `SELECT d.branch_code,
                COUNT(*) FILTER (WHERE d.status='open')::int AS open_count,
                COALESCE(SUM(d.total_order_wt) FILTER (WHERE d.status='open'), 0)::numeric(18,3) AS open_weight
           ${base}
          GROUP BY d.branch_code
         HAVING COUNT(*) FILTER (WHERE d.status='open') > 0
          ORDER BY d.branch_code`,
        params);

    const agg = aggRes.rows[0];
    return {
        open_count: agg.open_count,
        open_weight: agg.open_weight,
        closed_count: agg.closed_count,
        oldest_open_date: agg.oldest_open_date,
        next_delivery_date: agg.next_delivery_date,
        open_branches: agg.open_branches,
        action_count: agg.action_count,
        queue_counts: {
            needs_send: agg.needs_send,
            awaiting_vendor: agg.awaiting_vendor,
            confirmed: agg.confirmed,
            in_transit: agg.in_transit,
            completed: agg.completed,
            all: agg.all_count,
        },
        attention_counts: {
            delayed: agg.delayed,
            rejected: agg.vendor_rejected,
            vendor_rejected: agg.vendor_rejected,
            email_failed: agg.email_failed,
        },
        branches: branchRes.rows,
    };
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
