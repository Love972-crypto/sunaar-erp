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

import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
import * as XLSX from 'xlsx';
import { pool } from '../config/db.js';
import { ensureSchema } from './advanceOrdersStorage.service.js';
import { appendReportInfoSheet, exportId, formatIstDateTime } from '../utils/exportMeta.js';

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
    /* IS NOT DISTINCT FROM: an unsent order has no fulfilment row (f.stage
       NULL), and NULL sorts FIRST under DESC, which put every unsent order
       ahead of the vendor-rejected ones this key exists to raise. */
    needs_send:    `(f.stage IS NOT DISTINCT FROM 'rejected_by_vendor') DESC,
                    (f.id IS NULL AND NOW() >= d.first_seen_at + INTERVAL '24 hours') DESC,
                    (d.first_seen_at + INTERVAL '24 hours') ASC, d.order_date ASC`,
};

/* (branch_code, order_no) is the snapshot's unique key: appended to every
   sort so fixed-15 pages and the export keep one stable order for ties. */
const commandOrder = (sortBy) => `${COMMAND_SORTS[sortBy] || COMMAND_SORTS.date_desc}, d.branch_code ASC, d.order_no ASC`;

/** Paginated + filtered order list. */
export const listOrders = async ({
    user, status, sourceStatus = status || 'open', branch = null, month = null, q = '',
    queue = 'all', attention = null, page = 1, perPage = PAGINATION_PAGE_SIZE, sortBy = 'date_desc',
} = {}) => {
    await ensureSchema();
    const { whereSql, params, nextIdx } = buildCommandWhere(user, { sourceStatus, branch, month, q, queue, attention });
    const base = `FROM ${COMMAND_FROM} ${whereSql}`;

    const totalRes = await pool.query(`SELECT COUNT(*)::int AS n ${base}`, params);
    const total = totalRes.rows[0].n;

    const order = commandOrder(sortBy);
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
                COUNT(*) FILTER (WHERE f.id IS NULL OR f.stage='rejected_by_vendor' OR f.notification_status='failed')::int AS action_count,
                MAX(d.synced_at) AS source_synced_at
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
        /* Latest time the board sync touched any order in this scope (every
           sync upserts each live order and stamps each close). A showroom the
           source stopped returning keeps its older time. Null when the scope
           holds no orders: no evidence, not a sync at an unknown time. */
        source_synced_at: agg.source_synced_at ?? null,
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

/** Orders bucketed by BOOKING month (order_date), scoped, under the list's
 *  source status, showroom and search. The search reads the fulfilment's
 *  requested product and the assigned vendor, so this uses the command FROM.
 *  month stays null so every month in the window is listed. */
export const ordersByMonth = async ({ user, sourceStatus = 'all', branch = null, q = '', months = 18 } = {}) => {
    await ensureSchema();
    const { whereSql, params, nextIdx } = buildCommandWhere(
        user,
        { sourceStatus, branch, month: null, q },
        { includeWorkflowFilters: false },
    );
    const win = Math.max(1, Math.min(60, Number(months) || 18));
    const res = await pool.query(
        `SELECT to_char(date_trunc('month', d.order_date), 'YYYY-MM')        AS month,
                COUNT(*)::int                                                AS orders,
                COALESCE(SUM(d.total_order_wt), 0)::numeric(18,3)            AS weight
           FROM ${COMMAND_FROM} ${whereSql}
            AND d.order_date IS NOT NULL
            AND d.order_date >= (date_trunc('month', CURRENT_DATE) - (($${nextIdx}::int - 1) || ' months')::interval)
          GROUP BY 1
          ORDER BY 1`,
        [...params, win]);
    return res.rows;
};

/* Export columns: the list's workflow fields plus the full source record.
   No photo payloads. synced_at feeds the Report info sheet's as-of time. */
const COMMAND_EXPORT_COLS = `d.branch_code, d.fy_year, d.order_no, d.order_date, d.delivery_date, d.customer_id,
    COALESCE(f.requested_product_name, d.product_name) AS product_name, f.requested_category AS category,
    COALESCE(f.stage, 'pending_send') AS stage, av.vendor_name AS assigned_vendor, f.notification_status,
    (d.first_seen_at + INTERVAL '24 hours') AS send_due_at,
    (f.id IS NULL AND NOW() >= d.first_seen_at + INTERVAL '24 hours') AS is_delayed,
    d.total_order_wt, d.weight_range, d.size, d.making_per, d.tag_id_no, d.src_vendor_name, d.src_vendor_tag,
    d.qty, d.goldrate, d.rate_freeze, d.rso_name, d.emp_code, d.image_status, d.status, d.synced_at`;

/* Labels match the Advance Orders screen (AdvanceOrderDrawer STAGE_META). */
const STAGE_LABELS = {
    pending_send: 'Pending Send',
    sent_to_vendor: 'Sent to Vendor',
    confirmed_by_vendor: 'Vendor Confirmed',
    rejected_by_vendor: 'Vendor Rejected',
    dispatched: 'Dispatched',
    received_at_ho: 'Received at HO',
    sent_to_showroom: 'Sent to Showroom',
    received_at_showroom: 'At Showroom',
    delivered: 'Delivered',
    cancelled: 'Cancelled',
};
const CATEGORY_LABELS = { pjws: 'PJWS Jewellery', antique: 'PJWS Jewellery', gold_plain: 'Gold Plain', diamond: 'Diamond' };
const QUEUE_SLUGS = {
    needs_send: 'pending-send',
    awaiting_vendor: 'sent-to-vendor',
    confirmed: 'vendor-confirmed',
    in_transit: 'in-transit',
    completed: 'completed',
};
const ATTENTION_SLUGS = { delayed: 'delayed', rejected: 'vendor-rejected', vendor_rejected: 'vendor-rejected', email_failed: 'email-failed' };

/* Report info wording for the export's filters (screen labels). */
const QUEUE_LABELS = {
    needs_send: 'Pending Send',
    awaiting_vendor: 'Sent to Vendor',
    confirmed: 'Vendor Confirmed',
    in_transit: 'In Transit',
    completed: 'Completed',
};
const ATTENTION_LABELS = {
    delayed: 'Send overdue (over 24 hours)',
    rejected: 'Vendor rejected',
    vendor_rejected: 'Vendor rejected',
    email_failed: 'Email failed',
};
const SORT_LABELS = {
    date_desc: 'Order date, newest first',
    date_asc: 'Order date, oldest first',
    delivery_asc: 'Delivery date, soonest first',
    delivery_desc: 'Delivery date, latest first',
    weight_desc: 'Weight, heaviest first',
    weight_asc: 'Weight, lightest first',
    branch: 'Showroom code',
    needs_send: 'Vendor rejected, then send overdue, then send due soonest',
};
const SOURCE_STATUS_LABELS = { open: 'Open', closed: 'Closed' };

/** Plain-language statement of the scope scopeFragment applies. */
const advanceOrderScopeLabel = (user) => {
    if (!user || ['super_admin', 'admin', 'inventory'].includes(user.role)) return 'All showrooms';
    if (user.role === 'user') return 'Own orders in assigned showrooms';
    return 'Assigned showrooms';
};

const fmtDateTimeIst = (v) => {
    if (!v) return '';
    const date = new Date(v);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleString('en-CA', {
        timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).replace(',', '');
};

/* Blank means unknown; a boolean or number is never invented from null. */
const numberOrBlank = (v) => (v == null ? '' : Number(v));
const yesNoOrBlank = (v) => (v == null ? '' : (v ? 'Yes' : 'No'));
const emailStatusLabel = (row) => {
    if (row.notification_status === 'failed') return 'Email failed';
    if (row.notification_status === 'sent') return 'Email sent';
    if (row.notification_status === 'pending') return 'Email pending';
    return row.stage === 'pending_send' ? 'Not sent' : 'Not recorded';
};

/** Full report workbook of the command-center view. It applies the list's
 *  exact WHERE (tracking floor, source status, showroom, month, search, queue,
 *  attention and RBAC scope) and the list's ordering, without pagination.
 *  A 'Report info' sheet comes first (SEC-19): filters, date basis, IST
 *  generation time, source as-of, coverage and access scope. Order numbers,
 *  customer IDs, tag IDs and RSO employee codes are text cells, so a code
 *  such as '0012' keeps its leading zeros. */
export const exportOrdersXlsx = async ({
    user, status, sourceStatus = status || 'all', branch = null, month = null, q = '',
    queue = 'all', attention = null, sortBy = 'date_desc', generatedAt = new Date(),
} = {}) => {
    await ensureSchema();
    const { whereSql, params } = buildCommandWhere(user, { sourceStatus, branch, month, q, queue, attention });

    const ordRes = await pool.query(
        `SELECT ${COMMAND_EXPORT_COLS}
           FROM ${COMMAND_FROM} ${whereSql}
          ORDER BY ${commandOrder(sortBy)}`,
        params);
    const rows = ordRes.rows;

    const wb = XLSX.utils.book_new();
    const head = ['Showroom', 'FY', 'Order No', 'Order Date', 'Delivery Date', 'Customer ID', 'Product', 'Category',
        'Stage', 'Assigned Vendor', 'Email Status', 'Send Due (IST)', 'Send Overdue',
        'Weight (g)', 'Wt Range', 'Size', 'Making %', 'Tag ID', 'Source Vendor', 'Vendor Tag', 'Qty',
        'Gold Rate', 'Rate Frozen', 'RSO', 'RSO Emp', 'Photo', 'Source Status'];
    const aoa = [head];
    for (const r of rows) {
        aoa.push([
            exportId(r.branch_code), r.fy_year ? `${r.fy_year}-${String(r.fy_year + 1).slice(2)}` : '',
            exportId(r.order_no), fmtDate(r.order_date), fmtDate(r.delivery_date), exportId(r.customer_id),
            r.product_name || '', r.category ? (CATEGORY_LABELS[r.category] || r.category) : '',
            STAGE_LABELS[r.stage] || r.stage || '', r.assigned_vendor || '', emailStatusLabel(r),
            fmtDateTimeIst(r.send_due_at), yesNoOrBlank(r.is_delayed),
            numberOrBlank(r.total_order_wt), r.weight_range || '', r.size || '', numberOrBlank(r.making_per),
            exportId(r.tag_id_no), r.src_vendor_name || '', exportId(r.src_vendor_tag), numberOrBlank(r.qty),
            numberOrBlank(r.goldrate), yesNoOrBlank(r.rate_freeze),
            r.rso_name || '', exportId(r.emp_code), r.image_status || '', r.status || '',
        ]);
    }
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    const widths = [9, 8, 9, 12, 12, 11, 20, 14, 16, 20, 13, 16, 12, 9, 14, 10, 9, 10, 20, 16, 6, 9, 11, 16, 8, 14, 12];
    ws['!cols'] = head.map((_h, i) => ({ wch: widths[i] || 12 }));
    XLSX.utils.book_append_sheet(wb, ws, 'Advance Orders');

    /* As of: the latest board sync that touched an exported order (the same
       evidence ordersSummary reports). No orders means no evidence. */
    const latestSync = rows.reduce((latest, r) => {
        const time = r.synced_at ? new Date(r.synced_at).getTime() : NaN;
        return Number.isFinite(time) && (latest === null || time > latest) ? time : latest;
    }, null);
    const monthApplied = month && /^\d{4}-\d{2}$/.test(month) ? month : null;
    const showroom = branch ? String(branch).toUpperCase().trim() : '';
    appendReportInfoSheet(wb, {
        title: 'Advance Orders',
        generatedAt,
        scopeLabel: advanceOrderScopeLabel(user),
        dateBasis: `Order (booking) date. Orders booked before ${TRACKING_FROM} are legacy backlog and are not tracked.`
            + (monthApplied ? ` Month filter: orders booked in ${monthApplied}.` : '')
            + ' Send due is 24 hours after the board first saw the order.',
        asOf: [['Source data as of', latestSync !== null
            ? formatIstDateTime(new Date(latestSync))
            : 'No orders in this view, so no sync time']],
        filters: [
            ['Showroom', showroom || 'All showrooms in the access scope'],
            ['Source status', SOURCE_STATUS_LABELS[sourceStatus] || 'All (open and closed)'],
            ['Month (order date)', monthApplied || 'All months'],
            ['Search', String(q || '').trim() || 'None'],
            ['Queue', QUEUE_LABELS[queue] || 'All queues'],
            ['Attention', ATTENTION_LABELS[attention] || 'None'],
            ['Sort', SORT_LABELS[sortBy] || SORT_LABELS.date_desc],
        ],
        coverage: 'Every order matching the filters, unpaged. The order source carries no customer name, mobile or balance.',
        details: [['Orders exported', rows.length]],
    });

    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const stamp = generatedAt.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const view = [QUEUE_SLUGS[queue], ATTENTION_SLUGS[attention]].filter(Boolean).join('-');
    return {
        buffer,
        filename: `advance-orders-${view ? `${view}-` : ''}${stamp}.xlsx`,
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    };
};
