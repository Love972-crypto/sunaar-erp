/*  check-stock-capacity.mjs   (READ-ONLY — never writes)
    ─────────────────────────────────────────────────────────────────────
    Stock ordering readiness and per-branch coverage audit (W3-08,
    STOCK-28). A newly opened showroom (N18 opened 15-Aug-2026) must be
    auditable end to end: master id, source code, permissions, source
    coverage, norms and pending-order attribution.

    Loads the existing DB configuration. Every statement runs in ONE
    REPEATABLE READ READ ONLY transaction that is always rolled back. It
    never calls the upstream stock SP, schema helpers, migrations, writes
    or notifications.

    Per active branch (counts only, no staff names, no customer data):
      id, code, active_since        master identity and opening date
      proof_*                       today's source proof state and as-of
      branch_day_sync               today's stored rows (null = none stored)
      null_branch_source_rows_with_code
                                    stock rows still unlinked under this code
      assigned_staff_by_role        active login and non-login staff counts
      open_orders_by_status         obligation-holding vendor orders
      outstanding_commitment_*      obligations attributed through its scopes
      legacy_dispositions           legacy lines a reviewer disposed (OQ-07)
      retirable_legacy_commitments  outstanding commitments of completed orders
                                    with no starting stock (BUGB-06)
      norm_value_cells, *_scopes    configured norms and reviewed scopes
      heal_queue                    repair cells in the lookback window

    Legacy review (owner decision OQ-07, W8-01): a line a reviewer disposed
    (represented in stock before cutover, or outside capacity) needs no
    further review, and an order recorded without a showroom counts for the
    showroom a reviewer attributed. The top-level legacy_dispositions reports
    disposed lines and attributed orders. A completed order's legacy
    commitment with no starting stock can never be reflected by a receipt;
    retirable_legacy_commitments counts those a reviewer can still mark
    represented in stock.

    USAGE:
      node scripts/check-stock-capacity.mjs                every active branch
      node scripts/check-stock-capacity.mjs --branch N18   one branch by code
    ───────────────────────────────────────────────────────────────────── */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from '../src/config/db.js';
import { readStockProofRosterTx, readStockSnapshotProofTx } from '../src/services/stockSnapshotProof.service.js';
import { stockToday } from '../src/services/stockReporting.rules.js';

const LOOKBACK_DAYS = 30;
const BRANCH_CODE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
const REQUIRED_TABLES = Object.freeze([
    'inventory.order_capacity_scopes', 'inventory.order_commitments', 'inventory.vendor_product_norm_mappings',
    'inventory.stock_receipts', 'inventory.stock_receipt_lines', 'inventory.stock_receipt_reconciliations',
    'vendors.order_requests', 'audit.stock_order_events',
]);
/* A deployment without one of these reports null for that section, never zero. */
const OPTIONAL_TABLES = Object.freeze(['inventory.branch_day_sync', 'inventory.branch_heal_queue', 'hr.employees', 'hr.staff']);
/* The capacity service's TERMINAL set: a draft reserves nothing and a cancelled
   or rejected order holds nothing. Every other status holds an obligation;
   completed stays listed because its commitment is outstanding until stock
   reflects the pieces. */
const NO_OBLIGATION_STATUSES = Object.freeze(['draft_cart', 'cancelled_by_manager', 'rejected_by_approver', 'rejected_by_vendor']);
/* The legacy review predicates of orderCapacity.service.js (legacyLineDisposedSql
   and the attributed showroom), repeated here because this script imports no
   service. Both need the aliases o (vendors.orders) and oi (vendors.order_items). */
const DISPOSED_LINE_SQL = `EXISTS (SELECT 1 FROM audit.stock_order_events d
        WHERE d.event_type = 'legacy_order_line_disposed' AND d.order_id = o.id
          AND d.after_state->'order_line_ids' @> to_jsonb(oi.id))`;
const ORDER_BRANCH_SQL = `COALESCE(o.branch_id, (SELECT MAX((a.after_state->>'attributed_branch_id')::int) FROM audit.stock_order_events a
        WHERE a.event_type = 'legacy_order_branch_attributed' AND a.order_id = o.id))`;
/* Owner rule 1-Oct-2026, the predicate of orderCapacity.service.js warehouseBranchSql:
   a warehouse (core.branches.sells = FALSE) orders without a norm limit, so its order
   lines never hold a commitment and its orders never need legacy review. Only an
   explicit FALSE counts; an order with no showroom is never a warehouse. Needs o. */
const WAREHOUSE_ORDER_SQL = `EXISTS (SELECT 1 FROM core.branches wb WHERE wb.id = ${ORDER_BRANCH_SQL} AND wb.sells = FALSE)`;
const LEGACY_DISPOSITION_KINDS = Object.freeze(['represented_before_cutover', 'not_capacity_relevant']);
/* Outstanding commitments of completed orders with no starting stock (aliases c
   and o): no receipt can reflect them, so only a reviewer's legacy review
   releases their allowance (BUGB-06). */
const RETIRABLE_COMMITMENTS_SQL = `COUNT(c.id) FILTER (WHERE o.status = 'completed' AND c.baseline_stock_tag_ids IS NULL
                AND c.committed_pcs > c.cancelled_pcs + c.reflected_pcs)::int AS retirable_lines,
            COALESCE(SUM(c.committed_pcs - c.cancelled_pcs - c.reflected_pcs) FILTER (WHERE o.status = 'completed'
                AND c.baseline_stock_tag_ids IS NULL), 0)::bigint AS retirable_pcs`;
/* { disposition: { orders, lines, pcs } } for rows of one scope; a kind without rows is a counted zero. */
const dispositionCounts = (rows) => Object.fromEntries(LEGACY_DISPOSITION_KINDS.map((kind) => {
    const matching = rows.filter((row) => row.disposition === kind);
    return [kind, {
        orders: new Set(matching.flatMap((row) => row.order_ids.map(Number))).size,
        lines: matching.reduce((total, row) => total + Number(row.lines), 0),
        pcs: matching.reduce((total, row) => total + Number(row.pcs), 0),
    }];
}));

export const DIAGNOSTIC_USAGE = `Usage: node scripts/check-stock-capacity.mjs [--branch CODE]

Read-only stock ordering readiness and per-branch coverage audit. Every query
runs in one read-only transaction that is rolled back.
  --branch CODE   report one active branch, for example --branch N18`;

const usageError = (message) => Object.assign(new Error(message), { code: 'DIAGNOSTIC_USAGE' });
const normalizeCode = (value) => String(value ?? '').trim().toUpperCase();
const branchCodeOf = (value) => {
    const code = String(value ?? '').trim();
    if (!BRANCH_CODE.test(code)) throw usageError('--branch needs one branch code, for example --branch N18.');
    return normalizeCode(code);
};
const dayBefore = (date, days) => {
    const value = new Date(`${date}T00:00:00Z`);
    value.setUTCDate(value.getUTCDate() - days);
    return value.toISOString().slice(0, 10);
};
const instant = (value) => (value instanceof Date ? value.toISOString() : value ?? null);
const byBranch = (rows) => new Map(rows.map((row) => [Number(row.branch_id), row]));
/** { key: count } per branch. Role and status strings stay exactly as stored. */
const countsByBranch = (rows, key, count) => {
    const map = new Map();
    for (const row of rows) {
        const id = Number(row.branch_id);
        map.set(id, { ...map.get(id), [row[key]]: Number(row[count]) });
    }
    return map;
};

export const parseDiagnosticArgs = (argv = []) => {
    const options = { branchCode: null, help: false };
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index];
        if (arg === '--help' || arg === '-h') { options.help = true; continue; }
        if (arg !== '--branch' && !arg.startsWith('--branch=')) throw usageError(`Unknown argument ${arg}.`);
        if (options.branchCode) throw usageError('Pass --branch only once.');
        if (arg === '--branch') {
            index += 1;
            options.branchCode = branchCodeOf(argv[index]);
        } else {
            options.branchCode = branchCodeOf(arg.slice('--branch='.length));
        }
    }
    return options;
};

/** The caller owns a read-only transaction on `client`. */
export const readStockCapacityDiagnosticTx = async (client, { branchCode = null, now = new Date() } = {}) => {
    const filter = branchCode == null ? null : branchCodeOf(branchCode);
    const today = stockToday(now);
    const since = dayBefore(today, LOOKBACK_DAYS - 1);
    const rows = async (sql, params = []) => (await client.query(sql, params)).rows;

    const relations = await rows(`SELECT t.relation, to_regclass(t.relation) IS NOT NULL AS present
        FROM unnest($1::text[]) AS t(relation)`, [[...REQUIRED_TABLES, ...OPTIONAL_TABLES]]);
    const present = new Set(relations.filter((row) => row.present).map((row) => row.relation));
    if (!REQUIRED_TABLES.every((relation) => present.has(relation))) {
        return { read_only: true, ready: false, reason: 'Approved stock/order migrations are not fully present.',
            present: REQUIRED_TABLES.filter((relation) => present.has(relation)) };
    }
    const has = (relation) => present.has(relation);

    // ROSTER read: readStockProofRosterTx adds is_active = TRUE, because
    // production core.v_active_branches has no is_active filter.
    const active = await readStockProofRosterTx(client);
    const activeCodes = new Set(active.map((branch) => normalizeCode(branch.code)));
    const roster = filter ? active.filter((branch) => normalizeCode(branch.code) === filter) : active;
    const ids = roster.map((branch) => branch.id);

    let requestedBranch = null;
    if (filter && !roster.length) {
        // LOOKUP, not a roster read: deliberately without is_active, so the report
        // can say whether the requested code is registered but inactive.
        const registrations = await rows(`SELECT id, is_active, active_since::text AS active_since
            FROM core.v_active_branches WHERE UPPER(BTRIM(code)) = $1 ORDER BY id`, [filter]);
        requestedBranch = { code: filter, in_active_roster: false, registered: registrations.length > 0,
            registrations: registrations.map((row) => ({ id: Number(row.id), is_active: row.is_active, active_since: row.active_since })) };
    }
    const perBranch = (sql, params, available = true) => (ids.length && available ? rows(sql, params) : Promise.resolve([]));

    // Today's source proof, exactly as the capacity gate and healer read it.
    const proofs = new Map(ids.length
        ? (await readStockSnapshotProofTx(client, { date: today, roster, now })).coverage.branches.map((branch) => [branch.branchId, branch])
        : []);

    const syncToday = byBranch(await perBranch(`SELECT _branch_id AS branch_id, rows_count, distinct_tags, last_sync_at, last_source
        FROM inventory.branch_day_sync WHERE snapshot_date = $2::date AND _branch_id = ANY($1::int[])`,
    [ids, today], has('inventory.branch_day_sync')));
    const syncLatest = byBranch(await perBranch(`SELECT _branch_id AS branch_id, to_char(MAX(snapshot_date), 'YYYY-MM-DD') AS last_snapshot_date,
            MAX(last_sync_at) AS last_sync_at
        FROM inventory.branch_day_sync WHERE _branch_id = ANY($1::int[]) GROUP BY _branch_id`,
    [ids], has('inventory.branch_day_sync')));

    // Source rows that no roster branch claimed when they were stored, by the code they carry.
    const unmapped = await rows(`SELECT NULLIF(UPPER(BTRIM(COALESCE(_branch_code, ''))), '') AS code,
            COUNT(*) FILTER (WHERE snapshot_date = $2::date)::int AS today_rows,
            COUNT(*)::int AS lookback_rows,
            to_char(MAX(snapshot_date), 'YYYY-MM-DD') AS latest_snapshot_date
        FROM inventory.stock_snapshots
        WHERE _branch_id IS NULL AND snapshot_date BETWEEN $1::date AND $2::date
        GROUP BY 1 ORDER BY 1 NULLS FIRST`, [since, today]);
    const unmappedByCode = new Map(unmapped.filter((row) => row.code).map((row) => [row.code, row]));

    const loginStaff = countsByBranch(await perBranch(`SELECT b.id AS branch_id, e.role, COUNT(DISTINCT e.id)::int AS staff
        FROM unnest($1::int[]) AS b(id)
        JOIN hr.employees e ON e.is_active = TRUE AND (e.branch_id = b.id OR b.id = ANY(e.branch_ids))
        GROUP BY b.id, e.role ORDER BY b.id, e.role`, [ids], has('hr.employees')), 'role', 'staff');
    const otherStaff = countsByBranch(await perBranch(`SELECT branch_id, staff_role, COUNT(*)::int AS staff
        FROM hr.staff WHERE is_active = TRUE AND branch_id = ANY($1::int[])
        GROUP BY branch_id, staff_role ORDER BY branch_id, staff_role`, [ids], has('hr.staff')), 'staff_role', 'staff');

    // An order recorded without a showroom is counted for the showroom a reviewer attributed.
    const openOrders = countsByBranch(await perBranch(`SELECT ${ORDER_BRANCH_SQL} AS branch_id, o.status, COUNT(*)::int AS orders
        FROM vendors.orders o
        WHERE (o.branch_id = ANY($1::int[]) OR (o.branch_id IS NULL AND ${ORDER_BRANCH_SQL} = ANY($1::int[])))
          AND o.status <> ALL($2::text[])
        GROUP BY 1, o.status ORDER BY 1, o.status`, [ids, NO_OBLIGATION_STATUSES]), 'status', 'orders');

    // Every roster branch gets a row, so these counts are measured, never defaulted.
    const commitments = byBranch(await perBranch(`SELECT b.id AS branch_id,
            COUNT(c.id) FILTER (WHERE c.committed_pcs > c.cancelled_pcs + c.reflected_pcs)::int AS outstanding_lines,
            COALESCE(SUM(c.committed_pcs - c.cancelled_pcs - c.reflected_pcs), 0)::bigint AS outstanding_pcs,
            COUNT(c.id) FILTER (WHERE c.committed_pcs > c.cancelled_pcs + c.reflected_pcs
                AND c.baseline_stock_tag_ids IS NULL)::int AS unknown_baseline_lines,
            COUNT(c.id) FILTER (WHERE c.committed_pcs > c.cancelled_pcs + c.reflected_pcs
                AND ${ORDER_BRANCH_SQL} IS DISTINCT FROM b.id)::int AS order_branch_mismatch_lines,
            ${RETIRABLE_COMMITMENTS_SQL}
        FROM unnest($1::int[]) AS b(id)
        LEFT JOIN inventory.order_capacity_scopes s ON s.branch_id = b.id
        LEFT JOIN inventory.order_commitments c ON c.scope_id = s.id
        LEFT JOIN vendors.orders o ON o.id = c.order_id
        GROUP BY b.id`, [ids]));
    // A line needs review until it holds a commitment or a reviewer disposed it.
    const legacy = byBranch(await perBranch(`SELECT b.id AS branch_id, COUNT(DISTINCT l.order_id)::int AS orders
        FROM unnest($1::int[]) AS b(id)
        LEFT JOIN (SELECT o.id AS order_id, ${ORDER_BRANCH_SQL} AS branch_id FROM vendors.orders o
                     JOIN vendors.order_items oi ON oi.order_id = o.id
                     LEFT JOIN inventory.order_commitments c ON c.order_line_id = oi.id
                    WHERE c.id IS NULL AND NOT ${DISPOSED_LINE_SQL} AND o.status <> ALL($2::text[])
                      AND (o.branch_id = ANY($1::int[]) OR o.branch_id IS NULL)
                      AND NOT ${WAREHOUSE_ORDER_SQL}) l ON l.branch_id = b.id
        GROUP BY b.id`, [ids, NO_OBLIGATION_STATUSES]));
    const norms = byBranch(await perBranch(`SELECT b.id AS branch_id, COUNT(v.id)::int AS cells,
            COUNT(v.id) FILTER (WHERE v.norm_pcs > 0)::int AS positive_cells,
            COUNT(v.id) FILTER (WHERE v.norm_pcs = 0)::int AS zero_cells
        FROM unnest($1::int[]) AS b(id) LEFT JOIN inventory.stock_norm_values v ON v.branch_id = b.id
        GROUP BY b.id`, [ids]));
    const scopes = byBranch(await perBranch(`SELECT b.id AS branch_id, COUNT(s.id)::int AS reviewed_scopes,
            COUNT(s.id) FILTER (WHERE s.state = 'active')::int AS active_scopes,
            COUNT(s.id) FILTER (WHERE s.state = 'active' AND s.stock_state = 'complete' AND s.stock_valid_until > $2)::int AS fresh_complete_scopes,
            COUNT(s.id) FILTER (WHERE v.norm_pcs IS NULL)::int AS missing_norm_scopes
        FROM unnest($1::int[]) AS b(id)
        LEFT JOIN inventory.order_capacity_scopes s ON s.branch_id = b.id
        LEFT JOIN inventory.stock_norm_values v ON v.branch_id = s.branch_id AND v.slab_id = s.norm_slab_id
        GROUP BY b.id`, [ids, now]));
    // ROSTER read (healer queue): production core.v_active_branches has no is_active filter.
    const healing = byBranch(await perBranch(`SELECT b.id AS branch_id,
            COUNT(q._branch_id) FILTER (WHERE q.status = 'pending')::int AS pending,
            COUNT(q._branch_id) FILTER (WHERE q.status = 'stuck')::int AS stuck,
            COUNT(q._branch_id) FILTER (WHERE q.status = 'healed')::int AS healed,
            COUNT(q._branch_id) FILTER (WHERE rb.active_since IS NULL OR q.snapshot_date < rb.active_since)::int AS cells_before_opening,
            MAX(q.status) FILTER (WHERE q.snapshot_date = $2::date) AS today_status
        FROM unnest($1::int[]) AS b(id)
        JOIN core.v_active_branches rb ON rb.id = b.id AND rb.is_active = TRUE
        LEFT JOIN inventory.branch_heal_queue q ON q._branch_id = b.id AND q.snapshot_date BETWEEN $3::date AND $2::date
        GROUP BY b.id`, [ids, today, since], has('inventory.branch_heal_queue')));

    // Orders with no branch block every branch's capacity until a reviewer attributes them.
    const unattributed = await rows(`SELECT o.status, COUNT(*)::int AS orders,
            SUM(CASE WHEN EXISTS (SELECT 1 FROM vendors.order_items oi
                    LEFT JOIN inventory.order_commitments c ON c.order_line_id = oi.id
                    WHERE oi.order_id = o.id AND c.id IS NULL AND NOT ${DISPOSED_LINE_SQL}) THEN 1 ELSE 0 END)::int AS without_commitments
        FROM vendors.orders o WHERE o.branch_id IS NULL AND ${ORDER_BRANCH_SQL} IS NULL AND o.status <> ALL($1::text[])
        GROUP BY o.status ORDER BY o.status`, [NO_OBLIGATION_STATUSES]);
    const unattributedLegacy = unattributed.reduce((total, row) => total + Number(row.without_commitments), 0);

    const obligations = (await rows(`SELECT COUNT(*)::int AS order_lines,
            COALESCE(SUM(committed_pcs - cancelled_pcs - reflected_pcs), 0)::bigint AS outstanding_pcs,
            COUNT(*) FILTER (WHERE baseline_stock_tag_ids IS NULL)::int AS unknown_baseline_lines
        FROM inventory.order_commitments`))[0];
    const receipts = await rows('SELECT state, COUNT(*)::int AS records FROM inventory.stock_receipts GROUP BY state ORDER BY state');
    const legacyOrders = (await rows(`SELECT COUNT(DISTINCT o.id)::int AS orders FROM vendors.orders o
        JOIN vendors.order_items oi ON oi.order_id = o.id
        LEFT JOIN inventory.order_commitments c ON c.order_line_id = oi.id
        WHERE c.id IS NULL AND NOT ${DISPOSED_LINE_SQL} AND o.status <> ALL($1::text[])
          AND NOT ${WAREHOUSE_ORDER_SQL}`, [NO_OBLIGATION_STATUSES]))[0];
    // Disposed legacy lines by the showroom they count for and their disposition (OQ-07).
    const dispositions = await rows(`SELECT x.branch_id, x.disposition, array_agg(DISTINCT x.order_id) AS order_ids,
            COUNT(*)::int AS lines, COALESCE(SUM(x.quantity), 0)::bigint AS pcs
        FROM (SELECT DISTINCT oi.id, o.id AS order_id, oi.quantity, d.after_state->>'disposition' AS disposition, ${ORDER_BRANCH_SQL} AS branch_id
                FROM audit.stock_order_events d
                JOIN vendors.orders o ON o.id = d.order_id
                JOIN vendors.order_items oi ON oi.order_id = o.id AND d.after_state->'order_line_ids' @> to_jsonb(oi.id)
               WHERE d.event_type = 'legacy_order_line_disposed') x
        GROUP BY x.branch_id, x.disposition ORDER BY x.branch_id, x.disposition`);
    const retirable = (await rows(`SELECT ${RETIRABLE_COMMITMENTS_SQL}
        FROM inventory.order_commitments c JOIN vendors.orders o ON o.id = c.order_id`))[0];
    const attributedOrders = (await rows(`SELECT COUNT(DISTINCT a.order_id)::int AS orders FROM audit.stock_order_events a
        JOIN vendors.orders o ON o.id = a.order_id
        WHERE a.event_type = 'legacy_order_branch_attributed' AND o.branch_id IS NULL`))[0];

    const branches = roster.map((branch) => {
        const id = branch.id;
        const proof = proofs.get(id);
        const sync = syncToday.get(id);
        const synced = syncLatest.get(id);
        const unlinked = unmappedByCode.get(normalizeCode(branch.code));
        const commitment = commitments.get(id);
        const scope = scopes.get(id);
        const norm = norms.get(id);
        const heal = healing.get(id);
        const legacyForBranch = Number(legacy.get(id).orders);
        return {
            id,
            code: branch.code,
            active_since: branch.activeSince,
            proof_state: proof.state,
            proof_complete: proof.complete,
            proof_pieces: proof.pieces,
            proof_as_of: proof.asOf,
            proof_valid_until: proof.validUntil,
            // null: no rows stored for this branch today (missing is not zero).
            branch_day_sync: sync ? { rows_count: Number(sync.rows_count), distinct_tags: Number(sync.distinct_tags),
                last_sync_at: instant(sync.last_sync_at), last_source: sync.last_source } : null,
            last_synced_snapshot_date: synced ? synced.last_snapshot_date : null,
            last_sync_at: synced ? instant(synced.last_sync_at) : null,
            // The scan covered the whole window, so a code with no unlinked rows is a counted zero.
            null_branch_source_rows_with_code: unlinked
                ? { today_rows: Number(unlinked.today_rows), lookback_rows: Number(unlinked.lookback_rows), latest_snapshot_date: unlinked.latest_snapshot_date }
                : { today_rows: 0, lookback_rows: 0, latest_snapshot_date: null },
            assigned_staff_by_role: {
                login: has('hr.employees') ? loginStaff.get(id) || {} : null,
                non_login: has('hr.staff') ? otherStaff.get(id) || {} : null,
            },
            open_orders_by_status: openOrders.get(id) || {},
            outstanding_commitment_lines: Number(commitment.outstanding_lines),
            outstanding_commitment_pcs: Number(commitment.outstanding_pcs),
            unknown_baseline_commitment_lines: Number(commitment.unknown_baseline_lines),
            commitment_order_branch_mismatch_lines: Number(commitment.order_branch_mismatch_lines),
            legacy_orders_needing_review: legacyForBranch,
            // False when unreconciled orders mean the outstanding figure is only a lower bound.
            outstanding_commitments_complete: legacyForBranch === 0 && unattributedLegacy === 0,
            legacy_dispositions: dispositionCounts(dispositions.filter((row) => Number(row.branch_id) === id)),
            retirable_legacy_commitments: { lines: Number(commitment.retirable_lines), pcs: Number(commitment.retirable_pcs) },
            norm_value_cells: { cells: Number(norm.cells), positive_cells: Number(norm.positive_cells), zero_cells: Number(norm.zero_cells) },
            reviewed_scopes: Number(scope.reviewed_scopes),
            active_scopes: Number(scope.active_scopes),
            fresh_complete_scopes: Number(scope.fresh_complete_scopes),
            missing_norm_scopes: Number(scope.missing_norm_scopes),
            heal_queue: heal ? { today_status: heal.today_status, pending: Number(heal.pending), stuck: Number(heal.stuck),
                healed: Number(heal.healed), cells_before_opening: Number(heal.cells_before_opening) } : null,
        };
    });

    return {
        read_only: true,
        ready: true,
        generated_at: now.toISOString(),
        snapshot_date: today,
        lookback_days: LOOKBACK_DAYS,
        branch_filter: filter,
        ...(requestedBranch ? { requested_branch: requestedBranch } : {}),
        unavailable_sources: OPTIONAL_TABLES.filter((relation) => !has(relation)),
        branches,
        unmapped_source_codes: unmapped.filter((row) => !row.code || !activeCodes.has(row.code)).map((row) => ({
            code: row.code, today_rows: Number(row.today_rows), lookback_rows: Number(row.lookback_rows), latest_snapshot_date: row.latest_snapshot_date })),
        unattributed_orders: {
            by_status: Object.fromEntries(unattributed.map((row) => [row.status, Number(row.orders)])),
            legacy_orders_needing_review: unattributedLegacy,
        },
        obligations: { order_lines: Number(obligations.order_lines), outstanding_pcs: Number(obligations.outstanding_pcs),
            unknown_baseline_lines: Number(obligations.unknown_baseline_lines) },
        legacy_orders_needing_review: Number(legacyOrders.orders),
        // Every showroom (and any line of an order still without one), plus orders a reviewer attributed.
        legacy_dispositions: { ...dispositionCounts(dispositions), attributed_orders: Number(attributedOrders.orders) },
        retirable_legacy_commitments: { lines: Number(retirable.retirable_lines), pcs: Number(retirable.retirable_pcs) },
        receipts,
    };
};

/** Opens one REPEATABLE READ READ ONLY transaction and always rolls it back. */
export const runStockCapacityDiagnostic = async ({ db = pool, branchCode = null, now = new Date() } = {}) => {
    const client = await db.connect();
    try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        return await readStockCapacityDiagnosticTx(client, { branchCode, now });
    } finally {
        await client.query('ROLLBACK').catch(() => {});
        client.release();
    }
};

const main = async () => {
    let options;
    try {
        options = parseDiagnosticArgs(process.argv.slice(2));
    } catch (error) {
        if (error.code !== 'DIAGNOSTIC_USAGE') throw error;
        console.error(`${error.message}\n\n${DIAGNOSTIC_USAGE}`);
        return 2;
    }
    if (options.help) {
        console.log(DIAGNOSTIC_USAGE);
        return 0;
    }
    try {
        console.log(JSON.stringify(await runStockCapacityDiagnostic({ branchCode: options.branchCode }), null, 2));
        return 0;
    } catch (error) {
        console.error(`Stock readiness diagnostic could not complete (${error.code || 'query failure'}). No changes were made.`);
        return 1;
    } finally {
        await pool.end().catch(() => {});
    }
};

/* Importing this module (the PostgreSQL suite does) never connects or prints. */
const invokedDirectly = () => {
    if (!process.argv[1]) return false;
    try {
        const entry = fs.realpathSync.native(path.resolve(process.argv[1]));
        const self = fs.realpathSync.native(fileURLToPath(import.meta.url));
        return process.platform === 'win32' ? entry.toLowerCase() === self.toLowerCase() : entry === self;
    } catch {
        return false;
    }
};

if (invokedDirectly()) process.exitCode = await main();
