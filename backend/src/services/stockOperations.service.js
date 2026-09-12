import { pool } from '../config/db.js';
import { coveredOn, coverageFor, rosterFor } from './branchRoster.service.js';

const CATEGORIES = ['gold-plain', 'diamond-jewellery', 'pjws', 'others'];
const LEDGER_FIELDS = ['open_pcs', 'new_arrival_pcs', 'customer_return_pcs', 'transfer_in_pcs',
    'sale_pcs', 'transfer_out_pcs', 'unknown_out_pcs', 'close_pcs',
    'same_day_churn_pcs', 'orphan_sale_pcs', 'recon_pcs_delta'];
const FIELDS = [...LEDGER_FIELDS, 'unmatched_return_pcs'];
const emptyTotals = () => Object.fromEntries(FIELDS.map((key) => [key, 0]));
const ymd = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value)
    && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

/** Opening snapshot D closes trading day D-1. Partial/missing showrooms are
 * reported explicitly and never treated as zero movement in house totals. */
export const getStockOperationsSummary = async ({ date, actor }) => {
    if (!ymd(String(date || ''))) throw Object.assign(new Error('Choose a valid snapshot date.'), { status: 400 });
    const ledgerDate = new Date(Date.parse(date) - 86_400_000).toISOString().slice(0, 10);
    const roster = await rosterFor(actor);
    const eligible = roster.filter((branch) => coveredOn(branch, ledgerDate));
    const ids = eligible.map((branch) => branch.id);
    const result = ids.length ? await pool.query(
        `WITH unmatched_returns AS (
            SELECT t._branch_id,
                   COUNT(DISTINCT UPPER(TRIM(t.tagid)))::int AS pcs
              FROM sales.transactions t
             WHERE t.sale_date = $1 AND t.qty = -1
               AND t._branch_id = ANY($2::int[])
               AND NULLIF(TRIM(t.tagid), '') IS NOT NULL
               AND NOT EXISTS (
                   SELECT 1 FROM analytics.tag_movement_events e
                    WHERE e.event_date = $1 AND e.event_type = 'return'
                      AND e.to_branch_id = t._branch_id
                      AND e._tag_id = UPPER(TRIM(t.tagid))
               )
             GROUP BY t._branch_id
        )
        SELECT l._branch_id, l.main_category, ${LEDGER_FIELDS.map((key) => `l.${key}`).join(', ')}, l.recon_status, l.computed_at,
                COALESCE(ur.pcs, 0)::int AS unmatched_return_pcs,
                parity.cats_count, (opening.rows_count > 0) AS opening_ready,
                (closing.rows_count > 0) AS closing_ready
           FROM analytics.daily_stock_ledger l
           LEFT JOIN unmatched_returns ur
             ON ur._branch_id = l._branch_id
           LEFT JOIN analytics.ledger_branch_day_sync parity
             ON parity.ledger_date = l.ledger_date AND parity._branch_id = l._branch_id
           LEFT JOIN inventory.branch_day_sync opening
             ON opening.snapshot_date = l.ledger_date AND opening._branch_id = l._branch_id
           LEFT JOIN inventory.branch_day_sync closing
             ON closing.snapshot_date = l.ledger_date + 1 AND closing._branch_id = l._branch_id
          WHERE l.ledger_date = $1 AND l._branch_id = ANY($2::int[])
            AND l.main_category = ANY($3::text[])`, [ledgerDate, ids, CATEGORIES],
    ) : { rows: [] };
    const byBranch = new Map();
    for (const row of result.rows) {
        if (!ids.includes(Number(row._branch_id))) continue;
        const categories = byBranch.get(Number(row._branch_id)) || new Map();
        categories.set(row.main_category, row);
        byBranch.set(Number(row._branch_id), categories);
    }
    const totals = emptyTotals();
    const captured = [];
    let computedAt = null;
    let reconciliation = 'OK';
    /* SKIP_STALE means "this day was never reconciled" (a source snapshot
       was missing), not "reconciled and clean". Such a branch already fails
       the `coverage` gate below and is excluded from house totals, so it can
       never reach this comparison — it is listed so an unknown status can
       never silently evaluate to `undefined > undefined` and be dropped. */
    const rank = { OK: 0, SKIP_STALE: 0, WARN: 1, FAIL: 2 };
    const branches = roster.map((branch) => {
        const rows = byBranch.get(Number(branch.id));
        // The ledger only writes categories that had activity. An absent
        // category is not a missing showroom; compare against atomic parity
        // metadata and require both source snapshots instead of expecting 4.
        const coverage = coveredOn(branch, ledgerDate) && !!rows?.size
            && [...rows.values()].every((row) => Number(row.cats_count) === rows.size
                && row.opening_ready === true && row.closing_ready === true);
        const status = !branch.activeSince ? 'not_trading' : !coveredOn(branch, ledgerDate)
            ? 'not_open' : coverage ? 'covered' : rows?.size ? 'partial' : 'missing';
        const branchTotals = coverage ? emptyTotals() : null;
        let branchReconciliation = coverage ? 'OK' : null;
        if (coverage) {
            captured.push(branch.id);
            for (const row of rows.values()) {
                for (const key of LEDGER_FIELDS) {
                    const value = Number(row[key] || 0);
                    totals[key] += value;
                    branchTotals[key] += value;
                }
                if (rank[row.recon_status] > rank[reconciliation]) reconciliation = row.recon_status;
                if (rank[row.recon_status] > rank[branchReconciliation]) branchReconciliation = row.recon_status;
                if (row.computed_at && (!computedAt || new Date(row.computed_at) > new Date(computedAt))) computedAt = row.computed_at;
            }
            // This diagnostic is one branch total, including return-only
            // categories without a physical-movement ledger row. Count it
            // once even when the showroom has several active categories.
            branchTotals.unmatched_return_pcs = Number(rows.values().next().value.unmatched_return_pcs || 0);
            totals.unmatched_return_pcs += branchTotals.unmatched_return_pcs;
        }
        return { id: branch.id, code: branch.code, name: branch.name, activeSince: branch.activeSince,
            coverage, status, totals: branchTotals, reconciliation: branchReconciliation };
    });
    const hasData = captured.length > 0;
    return {
        snapshotDate: date, ledgerDate, computedAt,
        totals: hasData ? totals : null,
        reconciliation: hasData ? reconciliation : null,
        coverage: coverageFor(roster, captured, ledgerDate), branches,
        definitions: {
            period: 'Trading day before the selected opening snapshot.',
            totals: 'Only showrooms with matching ledger coverage and both source snapshots are included.',
            sales: 'Sales from opening stock affects the ledger equation. Same-day arrivals sold and unmatched sales are shown separately.',
            unknown: 'Unknown out is an unmatched stock exit, not a confirmed loss.',
            returns: 'Only returned tags newly added to closing stock count as stock additions. Unmatched returns are distinct returned tags without a matching return movement; review the return and stock entries separately.',
        },
    };
};
