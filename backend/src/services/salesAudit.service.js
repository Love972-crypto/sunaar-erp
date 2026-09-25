import { pool } from '../config/db.js';
import { ensureSchema, lockSalesAuditMonth } from './salesStorage.service.js';
import { reportingSelection as reportingSelectionAll } from './reportingScope.service.js';

const reportingSelection = (user, branchCode, branchCodes, opts = {}) =>
    reportingSelectionAll(user, branchCode, branchCodes, { ...opts, sellingOnly: true });
import { withReportingSnapshot } from './reportingSnapshot.service.js';
import { reportingDateRange } from '../utils/reportingDates.js';
import { dateOnly } from '../utils/dateOnly.js';
import { operationalPagination, pagination, PAGINATION_PAGE_SIZE } from '../utils/pagination.js';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const assertAdmin = user => {
    if (!user) throw fail('Unauthenticated.', 401);
    if (!['admin', 'super_admin'].includes(user.role)) throw fail('You do not have permission to access Sales Audit.', 403);
};
const statuses = new Set(['active', 'resolved', 'reviewed', 'unresolved', 'all']);
const identifier = value => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)
    && BigInt(value) <= BigInt('9223372036854775807');

/** Opaque IDs preserve PostgreSQL's exact source-key text; never rebuild from a bill/tag tuple. */
export const parseAuditGroup = value => {
    if (typeof value !== 'string' || value.length > 4096) throw fail('Choose an exact audit item.', 409);
    if (value.startsWith('source:')) {
        const source = value.slice(7);
        let parts;
        try { parts = JSON.parse(source); } catch { throw fail('Invalid audit item.'); }
        if (!Array.isArray(parts) || parts.length !== 5 || parts.slice(0, 4).some(part => typeof part !== 'string')
            || !Number.isSafeInteger(parts[4])) throw fail('Invalid audit source identity.');
        reportingDateRange(parts[0], parts[0]);
        return { kind: 'source', source, month: parts[0].slice(0, 7) };
    }
    const match = /^(legacy-event|legacy-review):([1-9]\d{0,18})$/.exec(value);
    if (!match || !identifier(match[2])) throw fail('Invalid audit item.');
    return { kind: match[1], id: match[2] };
};

/* Search selects complete source histories; it never changes the first/last
 * observation inside a group. Roster scope matches any captured branch in a
 * source history. No selection includes inactive/unmapped historical evidence. */
const itemCte = `WITH period_events AS (
    SELECT c.* FROM sales.rso_changes c WHERE c.sale_date BETWEEN $1::date AND $2::date
), eligible_keys AS (
    SELECT DISTINCT c.source_row_id FROM period_events c
    WHERE c.identity_state = 'source_verified' AND $5::boolean
      AND ($3::int[] IS NULL OR c.branch_id = ANY($3) OR c.previous_branch_id = ANY($3))
      AND ($4::text IS NULL OR c.invno ILIKE $4 OR c.tagid ILIKE $4
          OR c.old_rso ILIKE $4 OR c.new_rso ILIKE $4 OR c.source_code ILIKE $4)
), grouped AS (
    SELECT c.source_row_id, MIN(c.id) AS first_id, MAX(c.id) AS last_id, COUNT(*)::int AS flips,
           MIN(c.detected_at) AS first_detected, MAX(c.detected_at) AS last_detected
      FROM period_events c JOIN eligible_keys k USING (source_row_id)
     WHERE c.identity_state = 'source_verified' GROUP BY c.source_row_id
), source_items AS (
    SELECT jsonb_build_object(
        'group_id', 'source:' || g.source_row_id, 'item_kind', 'source_group',
        'source_row_id', g.source_row_id, 'identity_state', 'source_verified',
        'sale_date', to_char(l.sale_date,'YYYY-MM-DD'), 'invno', l.invno, 'tagid', l.tagid,
        'source_code', l.source_code, 'source_qty', l.source_qty, 'unique_bill_id', l.unique_bill_id,
        'branch_id', l.branch_id, 'branch_code', l.after_snapshot->>'branch_code',
        'branch_name', l.after_snapshot->>'branch_name',
        'branch_state', CASE WHEN l.branch_id IS NULL THEN 'unmapped'
            WHEN b.id IS NULL THEN 'historical_missing' WHEN NOT b.is_active THEN 'inactive'
            WHEN rb.active_since IS NULL THEN 'registered' ELSE 'active' END,
        'first_old_rso', f.old_rso, 'last_new_rso', l.new_rso, 'flips', g.flips,
        'first_detected', g.first_detected, 'last_detected', g.last_detected,
        'latest_change_id', l.id::text, 'latest_review_id', r.id::text,
        'review_action', r.action, 'reviewed_at', r.reviewed_at, 'reviewer_name', r.reviewer_name,
        'review_note', r.note, 'through_change_id', r.through_change_id::text,
        'review_expired', COALESCE(r.action = 'review' AND r.through_change_id <> l.id, FALSE),
        'net_status', CASE WHEN r.action = 'review' AND r.through_change_id = l.id THEN 'reviewed'
            WHEN COALESCE(f.old_rso,'') = COALESCE(l.new_rso,'') THEN 'resolved' ELSE 'active' END
    ) AS item
    FROM grouped g JOIN sales.rso_changes f ON f.id=g.first_id JOIN sales.rso_changes l ON l.id=g.last_id
    -- HISTORICAL (W2-10): captured evidence must still resolve a closed showroom, reported as inactive.
    LEFT JOIN core.branches b ON b.id=l.branch_id
    -- ROSTER (W2-10): registered/active state comes only from the active roster.
    LEFT JOIN core.v_active_branches rb ON rb.id=l.branch_id AND rb.is_active=TRUE
    LEFT JOIN LATERAL (SELECT r.* FROM sales.rso_change_reviews r
        WHERE r.source_row_id=g.source_row_id AND r.action IN ('review','revoke') ORDER BY r.id DESC LIMIT 1) r ON TRUE
), items AS (
    SELECT item FROM source_items
    UNION ALL
    SELECT jsonb_build_object(
        'group_id','legacy-event:' || c.id::text, 'item_kind','legacy_event', 'identity_state','legacy_unresolved',
        'sale_date',to_char(c.sale_date,'YYYY-MM-DD'), 'invno',c.invno, 'tagid',c.tagid,
        'branch_state','unresolved', 'first_old_rso',c.old_rso, 'last_new_rso',c.new_rso,
        'flips',1, 'first_detected',c.detected_at, 'last_detected',c.detected_at,
        'latest_change_id',c.id::text, 'net_status','unresolved')
    FROM period_events c WHERE c.identity_state='legacy_unresolved' AND $5::boolean AND $3::int[] IS NULL
      AND ($4::text IS NULL OR c.invno ILIKE $4 OR c.tagid ILIKE $4 OR c.old_rso ILIKE $4 OR c.new_rso ILIKE $4)
    UNION ALL
    SELECT jsonb_build_object(
        'group_id','legacy-review:' || r.id::text, 'item_kind','legacy_review', 'identity_state','legacy_unresolved',
        'sale_date',to_char(r.sale_date,'YYYY-MM-DD'), 'invno',r.invno, 'tagid',r.tagid,
        'branch_state','unresolved', 'flips',0, 'first_detected',r.reviewed_at, 'last_detected',r.reviewed_at,
        'latest_review_id',r.id::text, 'review_action',r.action, 'reviewed_at',r.reviewed_at,
        'reviewer_name',r.reviewer_name, 'review_note',r.note, 'net_status','unresolved')
    FROM sales.rso_change_reviews r WHERE r.sale_date BETWEEN $1::date AND $2::date
      AND r.action='legacy_review' AND $5::boolean AND $3::int[] IS NULL
      AND ($4::text IS NULL OR r.invno ILIKE $4 OR r.tagid ILIKE $4 OR r.note ILIKE $4 OR r.reviewer_name ILIKE $4)
)`;

const itemOrder = `(item->>'net_status' IN ('active','unresolved')) DESC,
    (item->>'last_detected')::timestamptz DESC, item->>'group_id'`;
const headSql = `SELECT COUNT(*)::int AS total_groups,
    COUNT(*) FILTER (WHERE item->>'item_kind'='source_group')::int AS source_groups,
    COUNT(*) FILTER (WHERE item->>'item_kind'='legacy_event')::int AS legacy_events,
    COUNT(*) FILTER (WHERE item->>'item_kind'='legacy_review')::int AS legacy_reviews,
    COUNT(*) FILTER (WHERE item->>'net_status'='active')::int AS active_count,
    COUNT(*) FILTER (WHERE item->>'net_status'='resolved')::int AS resolved_count,
    COUNT(*) FILTER (WHERE item->>'net_status'='reviewed')::int AS reviewed_count,
    COUNT(*) FILTER (WHERE item->>'net_status'='unresolved')::int AS unresolved_count,
    COUNT(DISTINCT item->>'unique_bill_id')::int AS identified_bills,
    COUNT(*) FILTER (WHERE item->>'unique_bill_id' IS NULL)::int AS items_without_bill_identity
    FROM items`;

const context = async (args, client) => {
    const range = reportingDateRange(args.from, args.to);
    const selection = await reportingSelection(args.user, args.branchCode, args.branchCodes, { client });
    const status = args.status || 'all';
    if (!statuses.has(status)) throw fail('Invalid audit status.');
    if (args.q != null && typeof args.q !== 'string') throw fail('Invalid audit search.');
    const q = args.q?.trim() || null;
    return { range, selection: selection.public, status,
        showrooms: selection.roster.map(b => ({ code: b.code, name: b.name, activeSince: dateOnly(b.active_since) })),
        params: [range.from, range.to, selection.public.branchCodes ? selection.ids : null,
            q ? `%${q}%` : null, selection.public.valid],
        metadata: { schemaVersion: 2, dateBasis: 'source_sale_date', branchBasis: 'any_captured_showroom_in_source_history',
            noSelectionScope: 'all_historical_evidence_including_inactive_and_unmapped',
            identityBasis: 'sale_date/source_code/invoice/tag/signed_quantity',
            identifiedBillBasis: 'distinct_latest_captured_mapped_showroom_fy_invoice',
            headlineBasis: 'applied_dates_showrooms_search_before_review_status_filter',
            legacyReviews: 'separate_unresolved_history_never_applied_to_verified_sources',
            observations: 'RSO source field changes; no inferred assignment or misconduct',
            snapshot: 'request_repeatable_read' },
    };
};

const readSummary = async (args, complete) => {
    assertAdmin(args.user);
    await ensureSchema();
    return withReportingSnapshot(async client => {
        const ctx = await context(args, client);
        const paging = operationalPagination(args);
        const statusWhere = `WHERE ($6::text='all' OR item->>'net_status'=$6)`;
        const params = [...ctx.params, ctx.status];
        const head = (await client.query(`${itemCte} ${headSql}`, ctx.params)).rows[0];
        const total = (await client.query(`${itemCte} SELECT COUNT(*)::int AS total FROM items ${statusWhere}`, params)).rows[0].total;
        const rows = (await client.query(`${itemCte} SELECT item FROM items ${statusWhere} ORDER BY ${itemOrder}
            ${complete ? '' : 'LIMIT $7 OFFSET $8'}`, complete ? params : [...params, paging.perPage, paging.offset])).rows.map(r => r.item);
        const { params: ignored, ...publicCtx } = ctx;
        return { ...publicCtx, head, total, rows, ...(complete ? { complete: true }
            : { page: paging.page, perPage: paging.perPage, pages: Math.max(1, Math.ceil(total / paging.perPage)) }) };
    });
};
export const rsoAuditSummary = (args = {}) => readSummary(args, false);
export const rsoAuditExport = (args = {}) => readSummary(args, true);

/** Detail includes every change and review/revoke; the client pages it at PAGINATION_PAGE_SIZE.
 * Flexible perPage remains compatible with read-only raw audit consumers. */
export const rsoAuditList = async (args = {}) => {
    assertAdmin(args.user);
    if (args.saleDate || args.invno || args.tagid) throw fail('Refresh Sales Audit and open an exact audit item.', 409);
    if (args.groupId) parseAuditGroup(args.groupId);
    await ensureSchema();
    return withReportingSnapshot(async client => {
        const ctx = await context(args, client);
        const paging = pagination(args, { defaultPerPage: PAGINATION_PAGE_SIZE, max: 10000 });
        const params = [...ctx.params, args.groupId || null];
        const eventsCte = `${itemCte}, selected_items AS (
            SELECT item FROM items WHERE ($6::text IS NULL OR item->>'group_id'=$6)
        ), events AS (
            SELECT jsonb_build_object('event_id','change:' || c.id::text, 'event_kind','change',
                'id',c.id::text, 'group_id',i.item->>'group_id', 'sale_date',to_char(c.sale_date,'YYYY-MM-DD'),
                'invno',c.invno, 'tagid',c.tagid, 'source_code',c.source_code, 'source_qty',c.source_qty,
                'source_row_id',c.source_row_id, 'unique_bill_id',c.unique_bill_id,
                'branch_code',c.after_snapshot->>'branch_code', 'branch_name',c.after_snapshot->>'branch_name',
                'identity_state',c.identity_state, 'old_rso',c.old_rso, 'new_rso',c.new_rso,
                'detected_at',c.detected_at, 'before_snapshot',c.before_snapshot, 'after_snapshot',c.after_snapshot,
                'sync_log_id',c.sync_log_id::text) AS event, c.detected_at AS event_time, c.id AS event_order
            FROM selected_items i JOIN sales.rso_changes c ON
                (i.item->>'item_kind'='source_group' AND c.source_row_id=i.item->>'source_row_id')
                OR (i.item->>'item_kind'='legacy_event' AND c.id::text=i.item->>'latest_change_id')
            UNION ALL
            SELECT jsonb_build_object('event_id','review:' || r.id::text, 'event_kind',r.action,
                'id',r.id::text, 'group_id',i.item->>'group_id', 'sale_date',to_char(r.sale_date,'YYYY-MM-DD'),
                'invno',r.invno, 'tagid',r.tagid, 'source_row_id',r.source_row_id,
                'detected_at',r.reviewed_at, 'reviewed_at',r.reviewed_at, 'reviewed_by',r.reviewed_by,
                'reviewer_name',r.reviewer_name, 'note',r.note, 'through_change_id',r.through_change_id::text,
                'referenced_review_id',r.referenced_review_id::text), r.reviewed_at, r.id
            FROM selected_items i JOIN sales.rso_change_reviews r ON
                (i.item->>'item_kind'='source_group' AND r.source_row_id=i.item->>'source_row_id')
                OR (i.item->>'item_kind'='legacy_review' AND r.id::text=i.item->>'latest_review_id')
        )`;
        const total = (await client.query(`${eventsCte} SELECT COUNT(*)::int AS total FROM events`, params)).rows[0].total;
        const rows = (await client.query(`${eventsCte} SELECT event FROM events
            ORDER BY event_time DESC, event_order DESC, event->>'event_id'
            LIMIT $7 OFFSET $8`, [...params, paging.perPage, paging.offset])).rows.map(r => r.event);
        const item = args.groupId ? (await client.query(`${eventsCte} SELECT item FROM selected_items`, params)).rows[0]?.item || null : null;
        const { params: ignored, ...publicCtx } = ctx;
        return { ...publicCtx, group_id: args.groupId || null, item, rows, total, page: paging.page,
            perPage: paging.perPage, pages: Math.max(1, Math.ceil(total / paging.perPage)) };
    });
};

const appendReview = async (args, action) => {
    assertAdmin(args.user);
    const group = parseAuditGroup(args.group_id);
    if (group.kind !== 'source') throw fail('Historical identity is unresolved; this item cannot cover a verified source row.', 409);
    if (!identifier(args.expected_change_id) || !Object.hasOwn(args, 'expected_review_id')
        || (args.expected_review_id !== null && !identifier(args.expected_review_id)))
        throw fail('Refresh this audit item before reviewing it.', 409);
    if (args.note != null && (typeof args.note !== 'string' || args.note.length > 1000)) throw fail('Review note must be at most 1,000 characters.');
    const reviewerId = args.user.sub ?? args.user.id;
    if (!Number.isSafeInteger(Number(reviewerId)) || Number(reviewerId) < 1) throw fail('Invalid reviewer identity.', 401);
    await ensureSchema();
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        // Same gate as replacement writers. READ COMMITTED observes the change
        // committed while waiting; a repeatable-read snapshot here would be stale.
        // Cap the wait so a day/month refresh cannot hold the browser until axios aborts
        // while the insert still runs. Concurrent reviews still serialize in milliseconds.
        await client.query("SET LOCAL lock_timeout = '3s'");
        await lockSalesAuditMonth(client, group.month);
        const latest = (await client.query(`SELECT id::text, sale_date, invno, tagid FROM sales.rso_changes
            WHERE source_row_id=$1 AND identity_state='source_verified' ORDER BY id DESC LIMIT 1`, [group.source])).rows[0];
        if (!latest) throw fail('Audit source item no longer exists.', 404);
        const review = (await client.query(`SELECT id::text, action, through_change_id::text FROM sales.rso_change_reviews
            WHERE source_row_id=$1 AND action IN ('review','revoke') ORDER BY id DESC LIMIT 1`, [group.source])).rows[0];
        if (latest.id !== args.expected_change_id || (review?.id || null) !== args.expected_review_id)
            throw fail('This audit item changed. Refresh its history before reviewing it.', 409);
        if (action === 'revoke' && (review?.action !== 'review' || review.through_change_id !== latest.id))
            throw fail('There is no current review to undo. Refresh this audit item.', 409);
        const result = (await client.query(`INSERT INTO sales.rso_change_reviews
            (sale_date,invno,tagid,reviewed_at,reviewed_by,reviewer_name,note,source_row_id,through_change_id,action,referenced_review_id)
            VALUES($1,$2,$3,clock_timestamp(),$4,$5,$6,$7,$8,$9,$10)
            RETURNING id::text, to_char(sale_date,'YYYY-MM-DD') AS sale_date, invno,tagid,reviewed_at,
                reviewed_by,reviewer_name,note,source_row_id,through_change_id::text,action,referenced_review_id::text`,
        [dateOnly(latest.sale_date), latest.invno, latest.tagid, Number(reviewerId),
            args.user.full_name || args.user.email || `user#${reviewerId}`, args.note?.trim() || null,
            group.source, latest.id, action, action === 'revoke' ? review.id : null])).rows[0];
        await client.query('COMMIT');
        return { ...result, group_id: args.group_id };
    } catch (error) {
        try { await client.query('ROLLBACK'); } catch { /* Preserve the original error. */ }
        if (error?.code === '55P03') throw fail('Sales data is refreshing. Try again in a moment.', 423);
        throw error;
    } finally { client.release(); }
};
export const markRsoAuditReviewed = (args = {}) => appendReview(args, 'review');
export const unmarkRsoAuditReviewed = (args = {}) => appendReview(args, 'revoke');
