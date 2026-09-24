/* ───────────────────────────────────────────────────────────────────────
   Ledger controller — Daily Stock Movement Ledger read API + admin ops.

   Serves the precomputed analytics.daily_stock_ledger master rollup
   plus drill-down events from analytics.tag_movement_events.  All
   computation happens upstream in ledgerStorage.service.js / the
   ledgerDaily cron — these endpoints are READ-ONLY for the ledger
   itself (the lone POST handlers write only to the anomaly review log
   and trigger the cron).

   Conventions:
     - Auth gating done in ledger.routes.js; here we just trust req.user.
     - All endpoints use absolute YYYY-MM-DD dates (no timezone games).
     - JSON shape matches the spec in docs/DAILY_STOCK_LEDGER_RULEBOOK.md
       so the frontend ledger page can render without further glue.
     - Branch totals AND category breakdown are rolled up server-side
       so the UI doesn't have to re-summarise across 30-50 branches.
     - Every core.branches join below is HISTORICAL: it resolves the code
       and name of a showroom that already has ledger rows or events for
       the date, so it deliberately has no is_active filter.
     - Roster coverage (W5-08 / U096): getLedger and exportLedgerXlsx also
       read the live roster through rosterFor() (branchRoster.service.js,
       active showrooms only: is_active = TRUE) and compare it with the
       showrooms that have ledger rows for the date (coverageFor). A roster
       showroom open on the date with no rows is reported in
       coverage.missingShowrooms, listed in branch_options with
       no_data: true and shown in the register as "No data for this date",
       never as zeros. A showroom that opens after the date is not expected.
       Closed showrooms are not expected either, but their historical rows
       for the date are still shown and named.
     - Closed showrooms in the dropdown (OB-13, owner batch 10, 20-Sep):
       a showroom that has been closed keeps its historical ledger rows, so
       for a PAST date it stays in branch_options carrying closed: true, and
       the screen and export label it "Closed showroom" - the same rule the
       past-period Customer MIS uses. For today or a future date it is left
       out: nothing current may be filed against a closed showroom. It is
       never "expected" (rosterFor reads is_active = TRUE), so it never
       counts in coverage, and it never becomes ordering scope, which reads
       that same active roster.

   Movement taxonomy (RCPT-24, UNIFIED §20). One row per ledger_date ×
   branch × main_category satisfies

     close = open + verified_inward + unverified_arrival + customer_return
                  + transfer_in − sale − transfer_out − unexplained_out

   | Movement            | Sign | Source                                                   |
   |---------------------|------|----------------------------------------------------------|
   | open                |  =   | snap(D)                                                  |
   | verified_inward     |  +   | arrival events on D whose tag has a reflected receipt    |
   |                     |      | reconciliation (inventory.stock_receipt_reconciliations) |
   | unverified_arrival  |  +   | new_arrival_pcs − verified_inward; below zero means the  |
   |                     |      | receipts claim more than the snapshot saw (a conflict)   |
   | customer_return     |  +   | sales qty −1 on D                                        |
   | transfer_in         |  +   | tag here on D+1, at another showroom on D                |
   | sale                |  −   | sales qty 1 matched to a tag held here on D              |
   | transfer_out        |  −   | tag at another showroom on D+1, held here on D           |
   | unexplained_out     |  −   | unknown_out_pcs: gone with no sale, return or transfer;  |
   |                     |      | the adjustment candidate (there is no adjustment type)   |
   | close               |  =   | snap(D+1)                                                |

   verified_inward + unverified_arrival = new_arrival_pcs, so the split
   never double-counts an arrival. same_day_churn and orphan_sale are
   anomalies outside the identity. A reconciliation's snapshot_date is
   the proof date, which can be days after the arrival, so verification
   matches the normalised tag (UPPER(BTRIM)), never snapshot_date = D.
   The proof is time-bound to the arrival (reflectedProofSql): proven in a
   snapshot after the arrival date, with no later arrival of the tag
   before that snapshot, at the arrival's showroom when the evidence names
   one. An old reconciliation therefore never verifies a re-arrival.
   Receipt verification is unknown (null), never zero, while the
   reconciliation table does not exist or cannot be read.
   ─────────────────────────────────────────────────────────────────── */

import * as XLSX from 'xlsx';
import { pool } from '../config/db.js';
import { runLedgerNow } from '../cron/ledgerDaily.js';
import { coverageFor, rosterFor } from '../services/branchRoster.service.js';
import { operationalPagination } from '../utils/pagination.js';
import { sendError } from '../utils/httpError.js';
import { appendReportInfoSheet, exportId, formatIstDateTime } from '../utils/exportMeta.js';

/* The 4 canonical main_category slugs match the CHECK constraint on
 * analytics.daily_stock_ledger.main_category — kept in lock-step with
 * ledgerStorage.service.js' CANONICAL_CATS list. */
const CANONICAL_CATS = ['gold-plain', 'diamond-jewellery', 'pjws', 'others'];

const isYmd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));

const toInt = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
};
const toFloat = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
};
const round3 = (n) => Math.round(n * 1000) / 1000;

/* Empty zero-stuffed row for a category that didn't appear in the
 * ledger for a given branch.  Keeps the frontend tidy — all four
 * canonical slugs are present in every branch's .categories[]. */
const emptyCategoryRow = (cat) => ({
    main_category:          cat,
    open_pcs:               0,
    open_net_weight:        0,
    open_carat:             0,
    open_value:             0,
    close_pcs:              0,
    close_net_weight:       0,
    close_carat:            0,
    close_value:            0,
    new_arrival_pcs:        0,
    new_arrival_weight:     0,
    transfer_in_pcs:        0,
    transfer_in_weight:     0,
    customer_return_pcs:    0,
    customer_return_weight: 0,
    sale_pcs:               0,
    sale_weight:            0,
    sale_value:             0,
    transfer_out_pcs:       0,
    transfer_out_weight:    0,
    unknown_out_pcs:        0,
    unknown_out_weight:     0,
    same_day_churn_pcs:     0,
    same_day_churn_value:   0,
    orphan_sale_pcs:        0,
    recon_status:           'OK',
});

/* ─── Receipt verification (RCPT-24) ───────────────────────────────────
 * The approved 2026-09-13 receipt migration is not applied everywhere yet,
 * so every read checks first that the table exists AND that this role may
 * read it. Either gap makes the verified/unverified split unknown instead
 * of failing the whole ledger. The catalog lookup (not to_regclass) never
 * raises when the role lacks USAGE on the inventory schema. */
const cellKey = (branchId, category) => `${branchId}|${category}`;

const PERMISSION_DENIED = '42501';
const isPermissionDenied = (err) => err?.code === PERMISSION_DENIED;
const VERIFICATION_UNAVAILABLE = () => ({ available: false, cells: new Map() });

const receiptVerificationAvailable = async () => {
    const { rows } = await pool.query(
        `SELECT EXISTS (
             SELECT 1
               FROM pg_catalog.pg_class c
               JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname = 'inventory'
                AND c.relname = 'stock_receipt_reconciliations'
                AND has_schema_privilege(n.oid, 'USAGE')
                AND has_table_privilege(c.oid, 'SELECT')
         ) AS available`,
    );
    return rows[0]?.available === true;
};

/* The reflected reconciliation x that proves one arrival event (alias ev,
 * which needs _tag_id, event_date and to_branch_id). Shared by the ledger
 * split, both drills and the export so they can never disagree.
 *   - Same tag identity (UPPER(BTRIM)); only state 'reflected' counts, so a
 *     reversed reconciliation never verifies anything.
 *   - Proven in a snapshot AFTER the arrival date. An arrival dated E means
 *     the tag was in no showroom's snap(E) and is in snap(E+1)
 *     (ledgerStorage.service.js), so snap(E+1) is the earliest proof. A
 *     proof dated E or earlier belongs to an earlier stay of the tag: a
 *     piece back from repair or a vendor exchange, or a showroom missing
 *     from snap(E) whose tags re-appear as "arrivals".
 *   - No later arrival of the same tag before the proof snapshot, so a
 *     proof verifies only the latest arrival it follows. Ledger tags are
 *     stored UPPER + TRIM (2026_05_28_analytics_ledger.sql), so this probe
 *     compares _tag_id directly and can use idx_tme_tag_date_desc.
 *   - Found at the arrival's showroom when the evidence names one. The text
 *     comparison cannot raise on a malformed value; evidence without a
 *     branch_id is matched on tag and date alone. */
const reflectedProofSql = (ev) => `x.state = 'reflected'
                   AND UPPER(BTRIM(x.stock_tag_id)) = UPPER(BTRIM(${ev}._tag_id))
                   AND x.snapshot_date > ${ev}.event_date
                   AND (x.stock_evidence->>'branch_id' IS NULL
                        OR x.stock_evidence->>'branch_id' = ${ev}.to_branch_id::text)
                   AND NOT EXISTS (
                       SELECT 1
                         FROM analytics.tag_movement_events later
                        WHERE later._tag_id = ${ev}._tag_id
                          AND later.event_type = 'arrival'
                          AND later.event_date > ${ev}.event_date
                          AND later.event_date < x.snapshot_date
                   )`;

/* Arrival events on the date that a reflected reconciliation proves
 * (reflectedProofSql), grouped once per branch × category (no per-row
 * lookup). A tag that arrived twice in the same cell counts once. */
const loadVerifiedInward = async ({ date, branchFilter, mainCategoryFilter }) => {
    if (!(await receiptVerificationAvailable())) {
        return VERIFICATION_UNAVAILABLE();
    }
    const params = [date];
    let extra = '';
    if (branchFilter) {
        params.push(branchFilter);
        extra += ` AND e.to_branch_id = $${params.length}`;
    }
    if (mainCategoryFilter) {
        params.push(mainCategoryFilter);
        extra += ` AND e.main_category = $${params.length}`;
    }
    let rows;
    try {
        ({ rows } = await pool.query(
            `WITH arrivals AS (
                 SELECT DISTINCT ON (e.to_branch_id, e.main_category, UPPER(BTRIM(e._tag_id)))
                        e._tag_id,
                        e.event_date,
                        e.to_branch_id,
                        e.main_category,
                        e.net_weight
                   FROM analytics.tag_movement_events e
                  WHERE e.event_date = $1
                    AND e.event_type = 'arrival'${extra}
                  ORDER BY e.to_branch_id, e.main_category, UPPER(BTRIM(e._tag_id)), e.id
             )
             SELECT a.to_branch_id                         AS branch_id,
                    a.main_category,
                    COUNT(*)::int                          AS pcs,
                    COALESCE(SUM(a.net_weight), 0)::float  AS weight
               FROM arrivals a
              WHERE EXISTS (
                    SELECT 1
                      FROM inventory.stock_receipt_reconciliations x
                     WHERE ${reflectedProofSql('a')}
              )
              GROUP BY a.to_branch_id, a.main_category`,
            params,
        ));
    } catch (err) {
        /* A privilege revoked after the check: unknown, not a failed ledger. */
        if (isPermissionDenied(err)) return VERIFICATION_UNAVAILABLE();
        throw err;
    }
    const cells = new Map();
    for (const r of rows) {
        cells.set(cellKey(r.branch_id, r.main_category), {
            pcs: toInt(r.pcs),
            weight: toFloat(r.weight),
        });
    }
    return { available: true, cells };
};

/* Adds the verified/unverified split to one category row. */
const applyVerification = (row, branchId, verification) => {
    if (!verification.available) {
        return {
            ...row,
            verified_inward_pcs:           null,
            verified_inward_weight:        null,
            unverified_arrival_pcs:        null,
            unverified_arrival_weight:     null,
            arrival_verification_conflict: null,
        };
    }
    const cell = verification.cells.get(cellKey(branchId, row.main_category)) || { pcs: 0, weight: 0 };
    const unverifiedPcs = toInt(row.new_arrival_pcs) - cell.pcs;
    return {
        ...row,
        verified_inward_pcs:           cell.pcs,
        verified_inward_weight:        round3(cell.weight),
        unverified_arrival_pcs:        unverifiedPcs,
        unverified_arrival_weight:     round3(toFloat(row.new_arrival_weight) - cell.weight),
        arrival_verification_conflict: unverifiedPcs < 0,
    };
};

const sumVerification = (rows, available) => {
    if (!available) {
        return {
            verified_inward_pcs:       null,
            verified_inward_weight:    null,
            unverified_arrival_pcs:    null,
            unverified_arrival_weight: null,
        };
    }
    const out = {
        verified_inward_pcs:       0,
        verified_inward_weight:    0,
        unverified_arrival_pcs:    0,
        unverified_arrival_weight: 0,
    };
    for (const r of rows) {
        out.verified_inward_pcs       += toInt(r.verified_inward_pcs);
        out.verified_inward_weight    += toFloat(r.verified_inward_weight);
        out.unverified_arrival_pcs    += toInt(r.unverified_arrival_pcs);
        out.unverified_arrival_weight += toFloat(r.unverified_arrival_weight);
    }
    out.verified_inward_weight = round3(out.verified_inward_weight);
    out.unverified_arrival_weight = round3(out.unverified_arrival_weight);
    return out;
};

const RECEIPT_VERIFICATION_BASIS =
    'Verified inward = arrival events whose tag has a reflected receipt reconciliation; unverified = arrivals − verified.';

/* ─── Roster coverage (W5-08 / U096) ────────────────────────────────────
 * Which showrooms the ledger build covered for a date. The build is per
 * showroom, so a showroom counts as built when it has any ledger row for
 * the date, whatever the category filter. */
const BUILT_BRANCHES_SQL = `
    SELECT built._branch_id,
           COALESCE(b.code, '—') AS branch_code,
           COALESCE(b.name, '')  AS branch_name,
           -- OB-13: the flag itself, so a closed showroom can be told apart from
           -- one merely outside this user's roster scope. NULL = no branch row.
           b.is_active           AS branch_is_active
      FROM (SELECT DISTINCT d._branch_id FROM analytics.daily_stock_ledger d WHERE d.ledger_date = $1) built
      -- HISTORICAL: names showrooms that already have ledger rows for this date; no is_active filter.
      LEFT JOIN core.branches b ON b.id = built._branch_id
     WHERE built._branch_id IS NOT NULL
     ORDER BY COALESCE(b.code, '—')`;

/* Every showroom with ledger rows for the date. An unfiltered ledger read
 * already holds all of them, so only a filtered read queries again. */
const loadBuiltBranches = async ({ date, filtered, ledgerRows }) => {
    if (!filtered) {
        const seen = new Map();
        for (const r of ledgerRows) {
            if (r._branch_id === null || r._branch_id === undefined || seen.has(Number(r._branch_id))) continue;
            seen.set(Number(r._branch_id), { _branch_id: r._branch_id, branch_code: r.branch_code, branch_name: r.branch_name,
                branch_is_active: r.branch_is_active ?? null });
        }
        return [...seen.values()];
    }
    const { rows } = await pool.query(BUILT_BRANCHES_SQL, [date]);
    return rows;
};

const COVERAGE_BASIS =
    'Expected: active showrooms (is_active) open on this date. Covered: those with ledger rows for the date. '
    + 'A showroom that opens later is not expected.';

const byCode = (a, b) => String(a.branch_code ?? '').localeCompare(String(b.branch_code ?? ''));

/* coverage       the date's build against the roster, narrowed to the
 *                showroom filter when there is one. missingShowrooms carry
 *                their roster code and name.
 * branchOptions  every showroom with ledger rows for the date (historical,
 *                closed ones included for a PAST date, carrying
 *                closed: true) plus every expected roster showroom without
 *                rows (no_data: true), whatever the filters, so the
 *                Showroom dropdown never shrinks to the selection. */
/* OB-13: is_active = FALSE on the showroom's own core.branches row. Only that
   is "closed": a showroom absent from this user's roster may simply be out of
   their scope, and a ledger row whose _branch_id matches no branch row (NULL)
   is unknown, not closed. */
const isClosedBranch = (b) => b?.branch_is_active === false;
const ledgerCoverage = ({ roster, built, date, branchFilter, today = todayIstYmd() }) => {
    const builtIds = new Set(built.map((b) => Number(b._branch_id)));
    /* coverageFor now carries the roster name itself (CLEANUP-R1-G4-FU6); this
       only normalises the id to a number for the response contract. */
    const named = (list) => list.map((m) => ({ id: Number(m.id), code: m.code, name: m.name ?? null }));
    const scoped = branchFilter ? roster.filter((b) => Number(b.id) === branchFilter) : roster;
    const envelope = coverageFor(scoped, builtIds, date);
    const coverage = { ...envelope, missingShowrooms: named(envelope.missingShowrooms), basis: COVERAGE_BASIS };
    const everyMissing = named(coverageFor(roster, builtIds, date).missingShowrooms);
    /* OB-13: a closed showroom is offered only for a date already past. On
       today or a future date it is left out entirely, so no current work can
       be filed against it; its rows for past dates stay reachable. */
    const historical = String(date) < String(today);
    const branchOptions = [
        ...built
            .filter((b) => historical || !isClosedBranch(b))
            .map((b) => ({ _branch_id: b._branch_id, branch_code: b.branch_code, branch_name: b.branch_name,
                no_data: false, closed: isClosedBranch(b), sells: b.sells !== false })),
        ...everyMissing.map((m) => ({
            _branch_id: m.id, branch_code: m.code, branch_name: m.name || '', no_data: true, closed: false,
            sells: roster.find((r) => Number(r.id) === Number(m.id))?.sells !== false,
        })),
    ].sort(byCode);
    return { coverage, branchOptions };
};

/* ═════════════════════════════════════════════════════════════════════
   GET /api/stock/daily-ledger?date=YYYY-MM-DD[&branchId=][&mainCategory=]
   ═════════════════════════════════════════════════════════════════════ */
export const getLedger = async (req, res) => {
    try {
        const { page, perPage, offset } = operationalPagination(req.query);
        const date = String(req.query.date || '').trim();
        if (!isYmd(date)) {
            return res.status(400).json({ message: 'date (YYYY-MM-DD) required.' });
        }

        const branchId = Number(req.query.branchId);
        const branchFilter = Number.isFinite(branchId) && branchId > 0 ? branchId : null;

        const mainCategoryRaw = String(req.query.mainCategory || '').trim().toLowerCase();
        const mainCategoryFilter = mainCategoryRaw && CANONICAL_CATS.includes(mainCategoryRaw)
            ? mainCategoryRaw
            : null;
        if (mainCategoryRaw && !mainCategoryFilter) {
            return res.status(400).json({
                message: `mainCategory must be one of: ${CANONICAL_CATS.join(', ')}`,
            });
        }

        /* Build params + WHERE incrementally so optional filters stay clean. */
        const params = [date];
        let where = `WHERE l.ledger_date = $1`;
        if (branchFilter) {
            params.push(branchFilter);
            where += ` AND l._branch_id = $${params.length}`;
        }
        if (mainCategoryFilter) {
            params.push(mainCategoryFilter);
            where += ` AND l.main_category = $${params.length}`;
        }

        /* ─── Main ledger fetch — one row per (branch, category) ─────────
         * Left-join core.branches so a rename in the Branches page shows
         * up immediately (no historical branch_name stored in the rollup).
         * The ledger row carries every numeric column needed for the UI. */
        const ledgerRes = await pool.query(
            `SELECT l.ledger_date,
                    l._branch_id,
                    COALESCE(b.code, '—')              AS branch_code,
                    COALESCE(b.name, '')               AS branch_name,
                    b.is_active                        AS branch_is_active,
                    l.main_category,
                    l.open_pcs,         l.open_net_weight,  l.open_carat,  l.open_value,
                    l.close_pcs,        l.close_net_weight, l.close_carat, l.close_value,
                    l.new_arrival_pcs,  l.new_arrival_weight,
                    l.transfer_in_pcs,  l.transfer_in_weight,
                    l.customer_return_pcs, l.customer_return_weight,
                    l.sale_pcs,         l.sale_weight,      l.sale_value,
                    l.transfer_out_pcs, l.transfer_out_weight,
                    l.unknown_out_pcs,  l.unknown_out_weight,
                    l.same_day_churn_pcs, l.same_day_churn_value,
                    l.orphan_sale_pcs,
                    l.recon_pcs_delta,  l.recon_weight_delta, l.recon_status,
                    l.computed_at
               FROM analytics.daily_stock_ledger l
          -- HISTORICAL: names showrooms that already have ledger rows for this date; no is_active filter.
          LEFT JOIN core.branches b ON b.id = l._branch_id
               ${where}
              ORDER BY COALESCE(b.code, '—'), l.main_category`,
            params,
        );

        const filtered = Boolean(branchFilter || mainCategoryFilter);
        if (ledgerRes.rowCount === 0) {
            /* A showroom or category filter can empty the slice of a date
             * that is built. Say which, so the page never tells the user the
             * whole date is unbuilt when only the filter matched nothing.
             * On a built date the body also carries the roster coverage, so
             * a roster showroom the build missed reads "No data for this
             * date" instead of an empty filter. An unfiltered empty date is
             * simply unbuilt and needs no second query. */
            const built = filtered ? await loadBuiltBranches({ date, filtered, ledgerRows: [] }) : [];
            const ledgerBuilt = built.length > 0;
            const body = {
                error: ledgerBuilt
                    ? 'No ledger rows match the showroom or category filter for this date'
                    : 'Ledger not yet computed for this date',
                date,
                ledger_built: ledgerBuilt,
                filters: {
                    branchId:     branchFilter,
                    mainCategory: mainCategoryFilter,
                },
            };
            if (ledgerBuilt) {
                const { coverage, branchOptions } = ledgerCoverage({ roster: await rosterFor(req.user), built, date, branchFilter });
                body.coverage = coverage;
                body.branch_options = branchOptions;
            }
            return res.status(404).json(body);
        }

        /* ─── Recon failures, anomalies and receipt verification ─────── */
        const reconFailParams = [date];
        let reconFailWhere = `WHERE ledger_date = $1`;
        if (branchFilter) {
            reconFailParams.push(branchFilter);
            reconFailWhere += ` AND _branch_id = $${reconFailParams.length}`;
        }
        if (mainCategoryFilter) {
            reconFailParams.push(mainCategoryFilter);
            reconFailWhere += ` AND main_category = $${reconFailParams.length}`;
        }
        const [reconFailRes, anomalies, verification, roster, built] = await Promise.all([
            pool.query(
                `SELECT COUNT(*)::int AS n
                   FROM analytics.ledger_recon_failures
                   ${reconFailWhere}`,
                reconFailParams,
            ),
            loadAnomalies({ date, branchFilter, mainCategoryFilter }),
            loadVerifiedInward({ date, branchFilter, mainCategoryFilter }),
            rosterFor(req.user),
            loadBuiltBranches({ date, filtered, ledgerRows: ledgerRes.rows }),
        ]);
        const reconFailures = toInt(reconFailRes.rows[0]?.n);
        const { coverage, branchOptions } = ledgerCoverage({ roster, built, date, branchFilter });

        /* ─── Roll up branches[].categories[] + per-branch totals ────── */
        const byBranch = new Map();           // branch_id → branch summary
        let computedAt = null;

        const bumpTotals = (t, r) => {
            t.open_pcs              += toInt(r.open_pcs);
            t.close_pcs             += toInt(r.close_pcs);
            t.open_net_weight       += toFloat(r.open_net_weight);
            t.close_net_weight      += toFloat(r.close_net_weight);
            t.open_carat            += toFloat(r.open_carat);
            t.close_carat           += toFloat(r.close_carat);
            t.open_value            += toFloat(r.open_value);
            t.close_value           += toFloat(r.close_value);
            t.new_arrival_pcs       += toInt(r.new_arrival_pcs);
            t.new_arrival_weight    += toFloat(r.new_arrival_weight);
            t.transfer_in_pcs       += toInt(r.transfer_in_pcs);
            t.transfer_in_weight    += toFloat(r.transfer_in_weight);
            t.customer_return_pcs   += toInt(r.customer_return_pcs);
            t.customer_return_weight += toFloat(r.customer_return_weight);
            t.sale_pcs              += toInt(r.sale_pcs);
            t.sale_weight           += toFloat(r.sale_weight);
            t.sale_value            += toFloat(r.sale_value);
            t.transfer_out_pcs      += toInt(r.transfer_out_pcs);
            t.transfer_out_weight   += toFloat(r.transfer_out_weight);
            t.unknown_out_pcs       += toInt(r.unknown_out_pcs);
            t.unknown_out_weight    += toFloat(r.unknown_out_weight);
            t.same_day_churn_pcs    += toInt(r.same_day_churn_pcs);
            t.same_day_churn_value  += toFloat(r.same_day_churn_value);
            t.orphan_sale_pcs       += toInt(r.orphan_sale_pcs);
        };

        const newTotals = () => ({
            open_pcs:              0, close_pcs:              0,
            open_net_weight:       0, close_net_weight:       0,
            open_carat:            0, close_carat:            0,
            open_value:            0, close_value:            0,
            new_arrival_pcs:       0, new_arrival_weight:     0,
            transfer_in_pcs:       0, transfer_in_weight:     0,
            customer_return_pcs:   0, customer_return_weight: 0,
            sale_pcs:              0, sale_weight:            0, sale_value: 0,
            transfer_out_pcs:      0, transfer_out_weight:    0,
            unknown_out_pcs:       0, unknown_out_weight:     0,
            same_day_churn_pcs:    0, same_day_churn_value:   0,
            orphan_sale_pcs:       0,
        });

        const grandTotals = newTotals();
        let grandWorst = 'OK';                // worst recon_status across the entire date

        const rankStatus = (s) => (s === 'FAIL' ? 3 : s === 'WARN' ? 2 : s === 'OK' ? 1 : 0);
        const worseOf = (a, b) => (rankStatus(a) >= rankStatus(b) ? a : b);

        for (const r of ledgerRes.rows) {
            if (!computedAt || (r.computed_at && r.computed_at > computedAt)) {
                computedAt = r.computed_at;
            }
            let entry = byBranch.get(r._branch_id);
            if (!entry) {
                entry = {
                    _branch_id:    r._branch_id,
                    branch_code:   r.branch_code,
                    branch_name:   r.branch_name,
                    totals:        newTotals(),
                    recon_status:  'OK',
                    categories:    new Map(),    // cat slug → row
                };
                byBranch.set(r._branch_id, entry);
            }

            entry.categories.set(r.main_category, {
                main_category:          r.main_category,
                open_pcs:               toInt(r.open_pcs),
                open_net_weight:        toFloat(r.open_net_weight),
                open_carat:             toFloat(r.open_carat),
                open_value:             toFloat(r.open_value),
                close_pcs:              toInt(r.close_pcs),
                close_net_weight:       toFloat(r.close_net_weight),
                close_carat:            toFloat(r.close_carat),
                close_value:            toFloat(r.close_value),
                new_arrival_pcs:        toInt(r.new_arrival_pcs),
                new_arrival_weight:     toFloat(r.new_arrival_weight),
                transfer_in_pcs:        toInt(r.transfer_in_pcs),
                transfer_in_weight:     toFloat(r.transfer_in_weight),
                customer_return_pcs:    toInt(r.customer_return_pcs),
                customer_return_weight: toFloat(r.customer_return_weight),
                sale_pcs:               toInt(r.sale_pcs),
                sale_weight:            toFloat(r.sale_weight),
                sale_value:             toFloat(r.sale_value),
                transfer_out_pcs:       toInt(r.transfer_out_pcs),
                transfer_out_weight:    toFloat(r.transfer_out_weight),
                unknown_out_pcs:        toInt(r.unknown_out_pcs),
                unknown_out_weight:     toFloat(r.unknown_out_weight),
                same_day_churn_pcs:     toInt(r.same_day_churn_pcs),
                same_day_churn_value:   toFloat(r.same_day_churn_value),
                orphan_sale_pcs:        toInt(r.orphan_sale_pcs),
                recon_status:           r.recon_status,
            });

            bumpTotals(entry.totals, r);
            bumpTotals(grandTotals,  r);

            entry.recon_status = worseOf(entry.recon_status, r.recon_status);
            grandWorst         = worseOf(grandWorst,         r.recon_status);
        }

        /* Shape branches[] — flatten Maps, fill missing cats with zeros so
         * the UI always has all 4 slugs (unless mainCategory was filtered). */
        const branches = [];
        const shownCells = new Set();
        for (const entry of byBranch.values()) {
            const slugs = mainCategoryFilter ? [mainCategoryFilter] : CANONICAL_CATS;
            const cats = slugs.map((c) => applyVerification(
                entry.categories.get(c) || emptyCategoryRow(c),
                entry._branch_id,
                verification,
            ));
            for (const c of cats) shownCells.add(cellKey(entry._branch_id, c.main_category));

            branches.push({
                _branch_id:   entry._branch_id,
                branch_code:  entry.branch_code,
                branch_name:  entry.branch_name,
                sells: roster.find((r) => Number(r.id) === Number(entry._branch_id))?.sells !== false,
                ...entry.totals,
                ...sumVerification(cats, verification.available),
                recon_status: entry.recon_status,
                categories:   cats,
            });
        }
        branches.sort((a, b) => String(a.branch_code).localeCompare(String(b.branch_code)));

        /* A negative unverified figure means more reflected receipts than
         * snapshot arrivals in that cell. Verified arrivals in a cell with no
         * ledger row are the same conflict, just with nowhere to show. */
        let verificationConflicts = null;
        if (verification.available) {
            verificationConflicts = 0;
            for (const branch of branches) {
                for (const c of branch.categories) {
                    if (c.arrival_verification_conflict) verificationConflicts += 1;
                }
            }
            for (const key of verification.cells.keys()) {
                if (!shownCells.has(key)) verificationConflicts += 1;
            }
        }
        anomalies.recon_failures_count = reconFailures;
        anomalies.arrival_verification_conflicts = verificationConflicts;

        /* The branch register is fixed at 15 records per response. Keep the
         * complete aggregate above so totals/anomalies remain scoped only by
         * date/branch/category, never by the register search or page.
         * The register also lists each expected roster showroom the build
         * missed (coverage.missingShowrooms) as a no_data entry with no
         * figures at all, sorted in by code, so it pages and searches like
         * any other showroom and is never read as zeros. branch_total stays
         * the count of showrooms WITH ledger rows. branch_options (from
         * ledgerCoverage) lists the date's built showrooms plus the missing
         * roster showrooms, whatever the filters. */
        const register = [
            ...branches,
            ...coverage.missingShowrooms.map((m) => ({
                _branch_id:  m.id,
                branch_code: m.code,
                branch_name: m.name || '',
                no_data:     true,
                sells: roster.find((r) => Number(r.id) === Number(m.id))?.sells !== false,
                categories:  [],
            })),
        ].sort(byCode);
        const branchNeedle = String(req.query.q || '').trim().toLowerCase();
        const matchingBranches = branchNeedle
            ? register.filter((branch) => `${branch.branch_code || ''} ${branch.branch_name || ''}`.toLowerCase().includes(branchNeedle))
            : register;
        const branchTotal = matchingBranches.length;
        const pagedBranches = matchingBranches.slice(offset, offset + perPage);

        return res.json({
            date,
            page,
            perPage,
            total: branchTotal,
            pages: Math.max(1, Math.ceil(branchTotal / perPage)),
            branch_total: branches.length,
            filters: {
                branchId:     branchFilter,
                mainCategory: mainCategoryFilter,
                q:            branchNeedle || null,
            },
            totals: {
                ...grandTotals,
                ...sumVerification(branches.flatMap((branch) => branch.categories), verification.available),
                recon_status:          grandWorst,
                recon_failures_count:  reconFailures,
            },
            receipt_verification: {
                available: verification.available,
                basis:     RECEIPT_VERIFICATION_BASIS,
            },
            branches: pagedBranches,
            branch_options: branchOptions,
            coverage,
            anomalies,
            computed_at: computedAt,
        });
    } catch (err) {
        sendError(res, err, 'Could not load ledger.', 'ledger getLedger error:');
    }
};

/* ─── Anomaly helper: pulls top 20 of each anomaly type for the date ─── */
const loadAnomalies = async ({ date, branchFilter, mainCategoryFilter }) => {
    const out = {
        unknown_out_pcs:       0,
        unknown_out_weight:    0,
        same_day_churn_pcs:    0,
        same_day_churn_value:  0,
        orphan_sale_pcs:       0,
        recon_failures_count:  0,    // filled by caller
        unknown_out_items:     [],
        same_day_churn_items:  [],
        orphan_sale_items:     [],
    };

    /* Helper to fetch top-N events of a given type. */
    const fetchTop = async (eventType) => {
        const params = [date, eventType];
        let extra = '';
        if (branchFilter) {
            params.push(branchFilter);
            /* unknown_out + transfer_out use from_branch_id; everything
             * else uses to_branch_id.  For churn/orphan the tag stays at
             * the same branch so from = to.  Match either side defensively. */
            extra += ` AND (e.from_branch_id = $${params.length} OR e.to_branch_id = $${params.length})`;
        }
        if (mainCategoryFilter) {
            params.push(mainCategoryFilter);
            extra += ` AND e.main_category = $${params.length}`;
        }
        const r = await pool.query(
            `SELECT e._tag_id,
                    COALESCE(b.code, '—')               AS branch_code,
                    COALESCE(b.name, '')                AS branch_name,
                    e.from_branch_id,
                    e.to_branch_id,
                    e.main_category,
                    COALESCE(e.net_weight, 0)::float    AS net_weight,
                    COALESCE(e.carat, 0)::float         AS carat,
                    COALESCE(e.value, 0)::float         AS value,
                    e.confidence,
                    e.notes
               FROM analytics.tag_movement_events e
          -- HISTORICAL: names the showroom on a past movement event; no is_active filter.
          LEFT JOIN core.branches b
                 ON b.id = COALESCE(e.from_branch_id, e.to_branch_id)
              WHERE e.event_date = $1
                AND e.event_type = $2
                ${extra}
              ORDER BY COALESCE(e.value, 0) DESC, e._tag_id
              LIMIT 20`,
            params,
        );
        return r.rows.map((row) => ({
            tag_id:        row._tag_id,
            branch_code:   row.branch_code,
            branch_name:   row.branch_name,
            main_category: row.main_category,
            net_weight:    toFloat(row.net_weight),
            carat:         toFloat(row.carat),
            value:         toFloat(row.value),
            confidence:    row.confidence,
            notes:         row.notes,
        }));
    };

    /* Aggregated counters per anomaly type — used for the top-line
     * badge numbers next to the drill-down lists. */
    const sumParams = [date];
    let sumWhere = `WHERE event_date = $1`;
    if (branchFilter) {
        sumParams.push(branchFilter);
        sumWhere += ` AND (from_branch_id = $${sumParams.length} OR to_branch_id = $${sumParams.length})`;
    }
    if (mainCategoryFilter) {
        sumParams.push(mainCategoryFilter);
        sumWhere += ` AND main_category = $${sumParams.length}`;
    }
    const sumRes = await pool.query(
        `SELECT event_type,
                COUNT(*)::int                          AS pcs,
                COALESCE(SUM(net_weight), 0)::float    AS weight,
                COALESCE(SUM(value), 0)::float         AS value
           FROM analytics.tag_movement_events
           ${sumWhere}
           AND event_type IN ('unknown_out', 'same_day_churn', 'orphan_sale')
          GROUP BY event_type`,
        sumParams,
    );
    for (const r of sumRes.rows) {
        if (r.event_type === 'unknown_out') {
            out.unknown_out_pcs    = toInt(r.pcs);
            out.unknown_out_weight = toFloat(r.weight);
        } else if (r.event_type === 'same_day_churn') {
            out.same_day_churn_pcs   = toInt(r.pcs);
            out.same_day_churn_value = toFloat(r.value);
        } else if (r.event_type === 'orphan_sale') {
            out.orphan_sale_pcs = toInt(r.pcs);
        }
    }

    [out.unknown_out_items, out.same_day_churn_items, out.orphan_sale_items] =
        await Promise.all([
            fetchTop('unknown_out'),
            fetchTop('same_day_churn'),
            fetchTop('orphan_sale'),
        ]);

    return out;
};

/* ═════════════════════════════════════════════════════════════════════
   GET /api/stock/daily-ledger/events
       ?date=YYYY-MM-DD&eventType=&branchId=&mainCategory=&limit=

   eventType (alias: type) is a tag_movement_events.event_type, or one of
   the receipt-verification drills:
     verified_inward     arrival events whose tag has a reflected
                         reconciliation; each row names its receipt
     unverified_arrival  arrival events with no reflected reconciliation
   The drills answer { available: false, rows: [] } while the
   reconciliation table does not exist, so "unknown" never reads as none.
   ═════════════════════════════════════════════════════════════════════ */
const VERIFICATION_DRILLS = new Set(['verified_inward', 'unverified_arrival']);

export const getLedgerEvents = async (req, res) => {
    try {
        const date = String(req.query.date || '').trim();
        if (!isYmd(date)) {
            return res.status(400).json({ message: 'date (YYYY-MM-DD) required.' });
        }

        const eventType = String(req.query.eventType || req.query.type || '').trim();
        const branchId = Number(req.query.branchId);
        const branchFilter = Number.isFinite(branchId) && branchId > 0 ? branchId : null;
        const mainCategoryRaw = String(req.query.mainCategory || '').trim().toLowerCase();
        const mainCategoryFilter = mainCategoryRaw && CANONICAL_CATS.includes(mainCategoryRaw)
            ? mainCategoryRaw
            : null;

        const limitRaw = Number(req.query.limit) || 100;
        const limit = Math.min(Math.max(1, limitRaw), 500);

        if (VERIFICATION_DRILLS.has(eventType)) {
            const envelope = {
                date,
                eventType,
                branchId:     branchFilter,
                mainCategory: mainCategoryFilter,
                limit,
                basis:        RECEIPT_VERIFICATION_BASIS,
            };
            if (!(await receiptVerificationAvailable())) {
                return res.json({ ...envelope, available: false, rowCount: 0, rows: [] });
            }
            const drillParams = [date];
            let drillWhere = `WHERE e.event_date = $1 AND e.event_type = 'arrival'`;
            if (branchFilter) {
                drillParams.push(branchFilter);
                drillWhere += ` AND e.to_branch_id = $${drillParams.length}`;
            }
            if (mainCategoryFilter) {
                drillParams.push(mainCategoryFilter);
                drillWhere += ` AND e.main_category = $${drillParams.length}`;
            }
            drillParams.push(limit);
            const verified = eventType === 'verified_inward';
            let rows;
            try {
                ({ rows } = await pool.query(
                `SELECT DISTINCT ON (UPPER(BTRIM(e._tag_id)), e.to_branch_id, e.main_category)
                        e.id,
                        e.event_date::text                    AS event_date,
                        e._tag_id,
                        e.event_type,
                        e.to_branch_id,
                        COALESCE(bt.code, '')                 AS to_branch_code,
                        COALESCE(bt.name, '')                 AS to_branch_name,
                        e.main_category,
                        COALESCE(e.net_weight, 0)::float      AS net_weight,
                        COALESCE(e.carat, 0)::float           AS carat,
                        COALESCE(e.value, 0)::float           AS value,
                        e.source,
                        e.confidence,
                        e.detected_at,
                        ${verified
                            ? `x.source_reference         AS receipt_reference,
                        x.snapshot_date::text      AS proof_snapshot_date,
                        x.reconciled_at`
                            : `NULL::text               AS receipt_reference,
                        NULL::text               AS proof_snapshot_date,
                        NULL::timestamptz        AS reconciled_at`}
                   FROM analytics.tag_movement_events e
                   ${verified
                       ? `JOIN inventory.stock_receipt_reconciliations x
                     ON ${reflectedProofSql('e')}`
                       : ''}
              -- HISTORICAL: names the receiving showroom on a past arrival; no is_active filter.
              LEFT JOIN core.branches bt ON bt.id = e.to_branch_id
                   ${drillWhere}
                   ${verified
                       ? ''
                       : `AND NOT EXISTS (
                             SELECT 1
                               FROM inventory.stock_receipt_reconciliations x
                              WHERE ${reflectedProofSql('e')}
                         )`}
                  ORDER BY UPPER(BTRIM(e._tag_id)), e.to_branch_id, e.main_category, e.id
                  LIMIT $${drillParams.length}`,
                drillParams,
                ));
            } catch (err) {
                if (isPermissionDenied(err)) {
                    return res.json({ ...envelope, available: false, rowCount: 0, rows: [] });
                }
                throw err;
            }
            return res.json({ ...envelope, available: true, rowCount: rows.length, rows });
        }

        const params = [date];
        let where = `WHERE e.event_date = $1`;
        if (eventType) {
            params.push(eventType);
            where += ` AND e.event_type = $${params.length}`;
        }
        if (branchFilter) {
            params.push(branchFilter);
            where += ` AND (e.from_branch_id = $${params.length} OR e.to_branch_id = $${params.length})`;
        }
        if (mainCategoryFilter) {
            params.push(mainCategoryFilter);
            where += ` AND e.main_category = $${params.length}`;
        }

        params.push(limit);
        const { rows } = await pool.query(
            `SELECT e.id,
                    e.event_date,
                    e._tag_id,
                    e.event_type,
                    e.from_branch_id,
                    e.to_branch_id,
                    COALESCE(bf.code, '')                 AS from_branch_code,
                    COALESCE(bf.name, '')                 AS from_branch_name,
                    COALESCE(bt.code, '')                 AS to_branch_code,
                    COALESCE(bt.name, '')                 AS to_branch_name,
                    e.main_category,
                    COALESCE(e.net_weight, 0)::float      AS net_weight,
                    COALESCE(e.carat, 0)::float           AS carat,
                    COALESCE(e.value, 0)::float           AS value,
                    e.source,
                    e.confidence,
                    e.notes,
                    e.detected_at
               FROM analytics.tag_movement_events e
          -- HISTORICAL: both joins name showrooms on past movement events; no is_active filter.
          LEFT JOIN core.branches bf ON bf.id = e.from_branch_id
          LEFT JOIN core.branches bt ON bt.id = e.to_branch_id
               ${where}
              ORDER BY COALESCE(e.value, 0) DESC, e._tag_id
              LIMIT $${params.length}`,
            params,
        );

        res.json({
            date,
            eventType:     eventType || null,
            branchId:      branchFilter,
            mainCategory:  mainCategoryFilter,
            limit,
            rowCount:      rows.length,
            rows,
        });
    } catch (err) {
        sendError(res, err, 'Could not load events.', 'ledger getLedgerEvents error:');
    }
};

/* ═════════════════════════════════════════════════════════════════════
   POST /api/stock/daily-ledger/anomaly-review
   Body: { ledger_date, _tag_id, event_type, note }
   Upsert keyed on (ledger_date, _tag_id, event_type) so the same
   anomaly on the same day reviewed twice replaces (not duplicates).
   ═════════════════════════════════════════════════════════════════════ */
export const postAnomalyReview = async (req, res) => {
    try {
        const ledger_date = String(req.body?.ledger_date || '').trim();
        const tagIdRaw    = String(req.body?._tag_id || '').trim();
        const eventType   = String(req.body?.event_type || '').trim();
        const note        = req.body?.note != null ? String(req.body.note) : null;

        if (!isYmd(ledger_date)) {
            return res.status(400).json({ message: 'ledger_date (YYYY-MM-DD) required.' });
        }
        if (!tagIdRaw) {
            return res.status(400).json({ message: '_tag_id required.' });
        }
        if (!eventType) {
            return res.status(400).json({ message: 'event_type required.' });
        }

        /* Normalise to match how analytics.tag_movement_events stores tags
         * (upstream loader uppercases + trims).  Cap at 120 chars to fit
         * the VARCHAR(120) PK column. */
        const tagId = tagIdRaw.toUpperCase().slice(0, 120);

        /* req.user.sub is the JWT subject — populated as account.id at
         * sign-in (see auth.controller.js signToken call). */
        const reviewerId   = Number(req.user?.sub) || null;
        const reviewerName = req.user?.full_name || req.user?.email || null;

        const { rows } = await pool.query(
            `INSERT INTO analytics.ledger_anomaly_reviews
                (ledger_date, _tag_id, event_type, reviewed_by, reviewer_name, reviewed_at, note)
             VALUES ($1, $2, $3, $4, $5, NOW(), $6)
             ON CONFLICT (ledger_date, _tag_id, event_type) DO UPDATE SET
                reviewed_by   = EXCLUDED.reviewed_by,
                reviewer_name = EXCLUDED.reviewer_name,
                reviewed_at   = NOW(),
                note          = EXCLUDED.note
             RETURNING ledger_date, _tag_id, event_type, reviewed_by, reviewer_name, reviewed_at, note`,
            [ledger_date, tagId, eventType, reviewerId, reviewerName, note],
        );

        res.json({
            message: 'Anomaly review saved.',
            review:  rows[0],
        });
    } catch (err) {
        sendError(res, err, 'Could not save review.', 'ledger postAnomalyReview error:');
    }
};

/* ═════════════════════════════════════════════════════════════════════
   POST /api/stock/daily-ledger/run-now    (admin only — routed)
   Fire-and-forget — kicks the same retry-until-success flow as the
   nightly 00:35 cron.  Returns immediately with 'pending'.
   ═════════════════════════════════════════════════════════════════════ */
export const postRunNow = async (req, res) => {
    try {
        Promise.resolve().then(() => runLedgerNow());
        res.json({
            status:  'pending',
            message: 'Ledger build triggered — running in background.',
            note:    'Watch pm2 logs (sunaar-erp-api) for [ledger-daily] entries.',
        });
    } catch (err) {
        sendError(res, err, 'Could not trigger build.', 'ledger postRunNow error:');
    }
};

/* ═════════════════════════════════════════════════════════════════════
   GET /api/stock/daily-ledger/export.xlsx
       ?date=YYYY-MM-DD     (defaults to IST today)
       &branchId=N          (optional — single branch)
       &mainCategory=slug   (optional — filter Overall + per-cat sheets)

   The page sends the same date, branchId and mainCategory it is showing,
   so the workbook matches the screen (UNIFIED §21).

   Produces the 7 sheets of docs/DAILY_STOCK_LEDGER_RULEBOOK.md §6.6, after
   a first 'Report info' sheet (SEC-19: date, showroom and category filters,
   IST generation time, ledger computed-at, coverage and access scope):
     1. Overall                — branch × category matrix + TOTAL row
     2. Gold-Plain only        — same column set, filtered
     3. Diamond-Jewellery only — NetWt column replaced by Carat
     4. PJWS only              — filtered
     5. Others                 — filtered
     6. Movement Events        — analytics.tag_movement_events for date
     7. Anomalies              — unknown_out + same_day_churn + orphan_sale

   Mirrors the multi-sheet SheetJS pattern in
   salesInsights.service.js:1720-1839 (VendorTurn export):
     - aoa_to_sheet for each sheet, explicit ws['!cols'] widths,
       numbers stay raw, dates are dd-MMM-yyyy strings,
       XLSX.write(workbook, { type:'buffer', bookType:'xlsx' }).
   ═════════════════════════════════════════════════════════════════════ */

/* IST today (YYYY-MM-DD) — keeps the default date consistent with the
 * rest of the stock pages, where "today" always means IST. */
const todayIstYmd = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

/* dd-MMM-yyyy (e.g. 15-Jul-2024) — mirrors fmtDMY in
 * salesInsights.service.js so all our XLSX exports format dates the
 * same way. Strings, not Date cells, so Excel doesn't reinterpret
 * across locales. */
const fmtDMY = (val) => {
    if (!val) return '';
    const d = new Date(val);
    if (isNaN(d.getTime())) return String(val).slice(0, 10);
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
                    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${String(d.getDate()).padStart(2, '0')}-${months[d.getMonth()]}-${d.getFullYear()}`;
};

/* Recon status → display symbol (per rulebook §6.2). */
const RECON_SYMBOL = {
    OK:         '✓ OK',
    WARN:       '⚠ WARN',
    FAIL:       '✗ FAIL',
    SKIP_STALE: '— SKIP',
};
const reconLabel = (status) => RECON_SYMBOL[status] || String(status || '');

/* Category names for the export's Report info sheet. Antique and PJWS are
 * one category (owner definition). */
const LEDGER_CATEGORY_LABELS = {
    'gold-plain':        'Gold Plain',
    'diamond-jewellery': 'Diamond Jewellery',
    'pjws':              'Antique / PJWS',
    'others':            'Others',
};

/* Coerce SQL NUMERIC strings to plain JS numbers so XLSX renders them
 * as numeric cells (not text). NULL/undefined become 0 so SUM works
 * in-sheet for empty columns. */
const numOrZero = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
};

export const exportLedgerXlsx = async (req, res) => {
    try {
        const generatedAt = new Date();
        const dateRaw = String(req.query.date || '').trim();
        const date    = isYmd(dateRaw) ? dateRaw : todayIstYmd();

        const branchId     = Number(req.query.branchId);
        const branchFilter = Number.isFinite(branchId) && branchId > 0 ? branchId : null;

        const mainCategoryRaw    = String(req.query.mainCategory || '').trim().toLowerCase();
        const mainCategoryFilter = mainCategoryRaw && CANONICAL_CATS.includes(mainCategoryRaw)
            ? mainCategoryRaw
            : null;
        if (mainCategoryRaw && !mainCategoryFilter) {
            return res.status(400).json({
                message: `mainCategory must be one of: ${CANONICAL_CATS.join(', ')}`,
            });
        }

        /* ─── Ledger rollup query ────────────────────────────────────
         * Mirrors getLedger's join (LEFT JOIN core.branches on _branch_id,
         * COALESCE branch code/name so renames flow through immediately). */
        const params = [date];
        let where = `WHERE l.ledger_date = $1`;
        if (branchFilter) {
            params.push(branchFilter);
            where += ` AND l._branch_id = $${params.length}`;
        }
        if (mainCategoryFilter) {
            params.push(mainCategoryFilter);
            where += ` AND l.main_category = $${params.length}`;
        }

        const ledgerSql = `
            SELECT l._branch_id,
                   COALESCE(b.code, '—')   AS branch_code,
                   COALESCE(b.name, '')    AS branch_name,
                   l.main_category,
                   l.open_pcs,
                   l.open_net_weight,
                   l.open_carat,
                   l.new_arrival_pcs,
                   l.transfer_in_pcs,
                   l.customer_return_pcs,
                   l.sale_pcs,
                   l.transfer_out_pcs,
                   l.unknown_out_pcs,
                   l.same_day_churn_pcs,
                   l.close_pcs,
                   l.close_net_weight,
                   l.close_carat,
                   l.recon_status,
                   l.computed_at
              FROM analytics.daily_stock_ledger l
         -- HISTORICAL: names showrooms that already have ledger rows for this date; no is_active filter.
         LEFT JOIN core.branches b ON b.id = l._branch_id
              ${where}
             ORDER BY COALESCE(b.code, '—'), l.main_category
        `;

        /* ─── Events query (Sheet 6 + 7 source) ─────────────────────
         * Same filters as the ledger query; branch filter matches
         * either side of a move so transfers in/out both surface. */
        const evParams = [date];
        let evWhere = `WHERE e.event_date = $1`;
        if (branchFilter) {
            evParams.push(branchFilter);
            evWhere += ` AND (e.from_branch_id = $${evParams.length} OR e.to_branch_id = $${evParams.length})`;
        }
        if (mainCategoryFilter) {
            evParams.push(mainCategoryFilter);
            evWhere += ` AND e.main_category = $${evParams.length}`;
        }

        const eventSql = `
            SELECT e._tag_id,
                   e.event_type,
                   COALESCE(bf.code, '')  AS from_branch_code,
                   COALESCE(bf.name, '')  AS from_branch_name,
                   COALESCE(bt.code, '')  AS to_branch_code,
                   COALESCE(bt.name, '')  AS to_branch_name,
                   e.main_category,
                   e.net_weight,
                   e.carat,
                   e.value,
                   e.source,
                   e.confidence,
                   e.detected_at
              FROM analytics.tag_movement_events e
         -- HISTORICAL: both joins name showrooms on past movement events; no is_active filter.
         LEFT JOIN core.branches bf ON bf.id = e.from_branch_id
         LEFT JOIN core.branches bt ON bt.id = e.to_branch_id
              ${evWhere}
             ORDER BY e.event_type, e._tag_id
        `;

        /* Roster coverage as on screen: the date's built showrooms against
         * the active roster (W5-08 / U096). A filtered export reads the full
         * built set for the date separately. */
        const filtered = Boolean(branchFilter || mainCategoryFilter);
        const [ledgerRes, eventRes, verification, roster] = await Promise.all([
            pool.query(ledgerSql, params),
            pool.query(eventSql,  evParams),
            loadVerifiedInward({ date, branchFilter, mainCategoryFilter }),
            rosterFor(req.user),
        ]);

        const ledgerRows = ledgerRes.rows || [];
        const eventRows  = eventRes.rows  || [];
        const built = await loadBuiltBranches({ date, filtered, ledgerRows });
        const { coverage } = ledgerCoverage({ roster, built, date, branchFilter });

        /* ─── Build workbook ──────────────────────────────────────── */
        const workbook = XLSX.utils.book_new();

        /* Sheets 1-5 share most columns; Diamond swaps NetWt for Carat
         * (rulebook §6.6 #3). Keeping the rest identical means a user
         * can A/B sheets side-by-side without re-mapping columns.
         * Verified Inward + Unverified Arrivals split +Arrivals; both stay
         * blank (not 0) while receipt verification is unavailable. */
        const rollupHeaders = (useCarat) => [
            'Branch Code', 'Branch Name', 'Main Category',
            'Open Pcs',          useCarat ? 'Open Carat'         : 'Open Net Wt',
            '+Arrivals',         'Verified Inward',  'Unverified Arrivals',
            '+Transfer In',
            '+Returns',          '-Sales',
            '-Transfer Out',     '-Unexplained Out (adjustment candidate)',
            'Same-day Churn',
            'Close Pcs',         useCarat ? 'Close Carat'        : 'Close Net Wt',
            'Recon Status',
        ];

        /* Widths sized for typical branch names + 3-dec weights.
         * Same explicit-cols approach used by the VendorTurn export. */
        const rollupCols = [
            { wch: 12 }, { wch: 26 }, { wch: 20 },
            { wch: 10 }, { wch: 14 },
            { wch: 12 }, { wch: 16 }, { wch: 20 },
            { wch: 14 },
            { wch: 12 }, { wch: 10 },
            { wch: 14 }, { wch: 36 },
            { wch: 16 },
            { wch: 11 }, { wch: 14 },
            { wch: 14 },
        ];

        const VERIFIED_IDX = 6;
        const UNVERIFIED_IDX = 7;
        const rollupRowFor = (r, useCarat) => {
            const cell = verification.cells.get(cellKey(r._branch_id, r.main_category)) || { pcs: 0 };
            return [
                r.branch_code || '',
                r.branch_name || '',
                r.main_category || '',
                numOrZero(r.open_pcs),
                useCarat ? numOrZero(r.open_carat)        : numOrZero(r.open_net_weight),
                numOrZero(r.new_arrival_pcs),
                verification.available ? cell.pcs : '',
                verification.available ? numOrZero(r.new_arrival_pcs) - cell.pcs : '',
                numOrZero(r.transfer_in_pcs),
                numOrZero(r.customer_return_pcs),
                numOrZero(r.sale_pcs),
                numOrZero(r.transfer_out_pcs),
                numOrZero(r.unknown_out_pcs),
                numOrZero(r.same_day_churn_pcs),
                numOrZero(r.close_pcs),
                useCarat ? numOrZero(r.close_carat)       : numOrZero(r.close_net_weight),
                reconLabel(r.recon_status),
            ];
        };

        /* TOTAL footer — sums every numeric column across the slice.
         * recon_status doesn't aggregate, so the cell stays blank. */
        const ROW_WIDTH = 17;
        const SUM_IDX = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
        const buildTotalRow = (rows) => {
            const out = new Array(ROW_WIDTH).fill('');
            out[0] = 'TOTAL';
            for (const idx of SUM_IDX) {
                if (!verification.available && (idx === VERIFIED_IDX || idx === UNVERIFIED_IDX)) continue;
                out[idx] = rows.reduce((acc, row) => acc + numOrZero(row[idx]), 0);
            }
            return out;
        };

        const appendRollupSheet = (label, slice, useCarat) => {
            const headers = rollupHeaders(useCarat);
            const rows = slice.map((r) => rollupRowFor(r, useCarat));
            const aoa = [headers, ...rows];
            if (rows.length > 0) {
                aoa.push(buildTotalRow(rows));
            } else {
                aoa.push([`No ledger rows for this slice on ${date}.`]);
            }
            if (!verification.available) {
                aoa.push(['Receipt verification unavailable: Verified Inward and Unverified Arrivals are blank, not zero.']);
            }
            const ws = XLSX.utils.aoa_to_sheet(aoa);
            ws['!cols'] = rollupCols;
            XLSX.utils.book_append_sheet(workbook, ws, label);
        };

        /* Sheet 1: Overall. */
        appendRollupSheet('Overall', ledgerRows, false);

        /* Sheets 2-5: per-category slices. Diamond uses carat columns. */
        appendRollupSheet('Gold-Plain',
            ledgerRows.filter((r) => r.main_category === 'gold-plain'),         false);
        appendRollupSheet('Diamond-Jewellery',
            ledgerRows.filter((r) => r.main_category === 'diamond-jewellery'),  true);
        appendRollupSheet('PJWS',
            ledgerRows.filter((r) => r.main_category === 'pjws'),               false);
        appendRollupSheet('Others',
            ledgerRows.filter((r) => r.main_category === 'others'),             false);

        /* ─── Sheet 6: Movement Events ───────────────────────────────
         * Tag-level audit log. From/To branch are merged into single
         * display cells (code + name) so the sheet stays readable. */
        const eventHeaders = [
            'Tag ID', 'Event Type',
            'From Branch', 'To Branch',
            'Main Category',
            'Net Wt', 'Carat', 'Value',
            'Source', 'Confidence',
            'Detected At',
        ];
        const eventCols = [
            { wch: 22 }, { wch: 16 },
            { wch: 24 }, { wch: 24 },
            { wch: 20 },
            { wch: 12 }, { wch: 12 }, { wch: 14 },
            { wch: 16 }, { wch: 12 },
            { wch: 20 },
        ];

        const branchLabel = (code, name) => {
            if (!code && !name) return '';
            if (code && name)   return `${code} — ${name}`;
            return code || name;
        };

        const eventRowFor = (e) => [
            exportId(e._tag_id),
            e.event_type || '',
            branchLabel(e.from_branch_code, e.from_branch_name),
            branchLabel(e.to_branch_code,   e.to_branch_name),
            e.main_category || '',
            e.net_weight == null ? '' : Number(e.net_weight),
            e.carat      == null ? '' : Number(e.carat),
            e.value      == null ? '' : Number(e.value),
            e.source     || '',
            e.confidence || '',
            fmtDMY(e.detected_at),
        ];

        const eventAoa = [eventHeaders, ...eventRows.map(eventRowFor)];
        if (eventRows.length === 0) {
            eventAoa.push([`No movement events recorded on ${date}.`]);
        }
        const eventWs = XLSX.utils.aoa_to_sheet(eventAoa);
        eventWs['!cols'] = eventCols;
        XLSX.utils.book_append_sheet(workbook, eventWs, 'Movement Events');

        /* ─── Sheet 7: Anomalies ─────────────────────────────────────
         * Same column shape as Sheet 6, filtered to the three event
         * types that need investigation per rulebook §6.6 #7. */
        const ANOMALY_TYPES = new Set(['unknown_out', 'same_day_churn', 'orphan_sale']);
        const anomalyRows = eventRows.filter((e) => ANOMALY_TYPES.has(e.event_type));

        const anomalyAoa = [eventHeaders, ...anomalyRows.map(eventRowFor)];
        if (anomalyRows.length === 0) {
            anomalyAoa.push([
                `No anomalies on ${date}. Clean day — every tag accounted for.`,
            ]);
        }
        const anomalyWs = XLSX.utils.aoa_to_sheet(anomalyAoa);
        anomalyWs['!cols'] = eventCols;
        XLSX.utils.book_append_sheet(workbook, anomalyWs, 'Anomalies');

        /* ─── Report info (first sheet) ──────────────────────────────
         * The filters in words, the ledger's own computed-at time as the
         * as-of, and what the slice does and does not cover. */
        let computedAt = null;
        for (const r of ledgerRows) {
            const at = r.computed_at ? new Date(r.computed_at) : null;
            if (at && !Number.isNaN(at.getTime()) && (!computedAt || at > computedAt)) computedAt = at;
        }
        const ledgerBranchIds = new Set(ledgerRows.map((r) => Number(r._branch_id)));
        const selectedRow = branchFilter ? ledgerRows.find((r) => Number(r._branch_id) === branchFilter) : null;
        const showroomLabel = !branchFilter ? 'All showrooms with ledger rows'
            : selectedRow ? `${branchLabel(selectedRow.branch_code, selectedRow.branch_name)} (ID ${branchFilter})`
                : `Showroom ID ${branchFilter} (no ledger rows for this date)`;
        appendReportInfoSheet(workbook, {
            title: 'Daily Stock Movement Ledger',
            generatedAt,
            scopeLabel: 'All showrooms (Super Admin only)',
            dateBasis: `Ledger date ${date}: open is the stock snapshot of ${date}, close is the next day's snapshot, `
                + `and movement events are those detected for ${date}.`,
            asOf: [['Ledger computed at', computedAt
                ? formatIstDateTime(computedAt)
                : 'Not available: no ledger rows in this slice']],
            filters: [
                ['Date', !dateRaw ? `${date} (default: today in IST)`
                    : dateRaw !== date ? `${date} (the requested date was not YYYY-MM-DD; today in IST was used)` : date],
                ['Showroom', showroomLabel],
                ['Main category', mainCategoryFilter ? (LEDGER_CATEGORY_LABELS[mainCategoryFilter] || mainCategoryFilter) : 'All categories'],
            ],
            coverage: [
                ['Coverage', `${ledgerBranchIds.size} showrooms have ledger rows for ${date} in this slice. `
                    + `Built for ${coverage.coveredShowrooms} of ${coverage.eligibleShowrooms} expected showrooms`
                    + `${branchFilter ? ' (the selected showroom)' : ''}: ${COVERAGE_BASIS}`],
                ['Missing showrooms', coverage.missingShowrooms.length
                    ? `${coverage.missingShowrooms.map((m) => branchLabel(m.code, m.name)).join(', ')}: no ledger rows for ${date}. `
                        + 'They are not in any sheet; their figures are unknown, not zero.'
                    : `None: every expected showroom has ledger rows for ${date}.`],
                ['Receipt verification', verification.available
                    ? 'Available: Verified Inward and Unverified Arrivals come from reflected receipt reconciliations.'
                    : 'Unavailable: Verified Inward and Unverified Arrivals are blank, not zero.'],
            ],
            details: [['Ledger rows', ledgerRows.length], ['Movement events', eventRows.length]],
        });

        /* ─── Serialize + ship ───────────────────────────────────── */
        const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
        const scope = [
            branchFilter ? `branch-${branchFilter}` : '',
            mainCategoryFilter || '',
        ].filter(Boolean).join('-');
        const filename = `stock-ledger-${date}${scope ? `-${scope}` : ''}.xlsx`;

        res.setHeader('Content-Type',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Length', buffer.length);
        return res.end(buffer);
    } catch (err) {
        sendError(res, err, 'Could not export ledger.', 'ledger exportLedgerXlsx error:');
    }
};
