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
   ─────────────────────────────────────────────────────────────────── */

import * as XLSX from 'xlsx';
import { pool } from '../config/db.js';
import { runLedgerNow } from '../cron/ledgerDaily.js';
import { operationalPagination } from '../utils/pagination.js';
import { rosterFor, coverageFor } from '../services/branchRoster.service.js';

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
          LEFT JOIN core.branches b ON b.id = l._branch_id
               ${where}
              ORDER BY COALESCE(b.code, '—'), l.main_category`,
            params,
        );

        if (ledgerRes.rowCount === 0) {
            return res.status(404).json({
                error: 'Ledger not yet computed for this date',
                date,
            });
        }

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
        for (const entry of byBranch.values()) {
            const cats = mainCategoryFilter
                ? [entry.categories.get(mainCategoryFilter)
                    || emptyCategoryRow(mainCategoryFilter)]
                : CANONICAL_CATS.map((c) =>
                    entry.categories.get(c) || emptyCategoryRow(c));

            branches.push({
                _branch_id:   entry._branch_id,
                branch_code:  entry.branch_code,
                branch_name:  entry.branch_name,
                ...entry.totals,
                recon_status: entry.recon_status,
                categories:   cats,
            });
        }
        branches.sort((a, b) => String(a.branch_code).localeCompare(String(b.branch_code)));

        /* The branch register is fixed at 15 records per response. Keep the
         * complete aggregate above so totals/anomalies remain scoped only by
         * date/branch/category, never by the register search or page. */
        const branchOptions = branches.map((branch) => ({
            _branch_id: branch._branch_id,
            branch_code: branch.branch_code,
            branch_name: branch.branch_name,
        }));
        const branchNeedle = String(req.query.q || '').trim().toLowerCase();
        const matchingBranches = branchNeedle
            ? branches.filter((branch) => `${branch.branch_code || ''} ${branch.branch_name || ''}`.toLowerCase().includes(branchNeedle))
            : branches;
        const branchTotal = matchingBranches.length;
        const pagedBranches = matchingBranches.slice(offset, offset + perPage);

        /* ─── Recon failures count for the date ──────────────────────── */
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
        const reconFailRes = await pool.query(
            `SELECT COUNT(*)::int AS n
               FROM analytics.ledger_recon_failures
               ${reconFailWhere}`,
            reconFailParams,
        );
        const reconFailures = toInt(reconFailRes.rows[0]?.n);

        /* ─── Anomaly drill-down (top 20 per type) ──────────────────── */
        const anomalies = await loadAnomalies({
            date, branchFilter, mainCategoryFilter,
        });
        anomalies.recon_failures_count = reconFailures;

        /* Roster coverage envelope. Without it the page headlines house
           Opening/Inflow/Outflow/Closing totals and "N showrooms" with no
           hint that a registered showroom produced no ledger row at all —
           the same "the screen printed 7 showrooms" failure the ledger
           preflight was written to stop. Only meaningful for the house
           view: when the caller filters to one branch there is no house
           coverage to report. */
        let coverage = null;
        if (!branchFilter) {
            try {
                coverage = coverageFor(
                    await rosterFor(req.user),
                    branches.map((b) => Number(b._branch_id)),
                    date,
                );
            } catch (err) {
                /* The roster is an enrichment, not the report. If it cannot be
                   read the ledger must still render — but as coverage UNKNOWN,
                   never as coverage complete. */
                console.warn('ledger coverage lookup failed:', err.message);
                coverage = null;
            }
        }

        return res.json({
            date,
            page,
            perPage,
            total: branchTotal,
            pages: Math.max(1, Math.ceil(branchTotal / perPage)),
            branch_total: branches.length,
            coverage,
            totals: {
                ...grandTotals,
                recon_status:          grandWorst,
                recon_failures_count:  reconFailures,
            },
            branches: pagedBranches,
            branch_options: branchOptions,
            anomalies,
            computed_at: computedAt,
        });
    } catch (err) {
        console.error('ledger getLedger error:', err);
        res.status(500).json({ message: 'Could not load ledger.', detail: err.message });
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
   ═════════════════════════════════════════════════════════════════════ */
export const getLedgerEvents = async (req, res) => {
    try {
        const date = String(req.query.date || '').trim();
        if (!isYmd(date)) {
            return res.status(400).json({ message: 'date (YYYY-MM-DD) required.' });
        }

        const eventType = String(req.query.eventType || '').trim();
        const branchId = Number(req.query.branchId);
        const branchFilter = Number.isFinite(branchId) && branchId > 0 ? branchId : null;
        const mainCategoryRaw = String(req.query.mainCategory || '').trim().toLowerCase();
        const mainCategoryFilter = mainCategoryRaw && CANONICAL_CATS.includes(mainCategoryRaw)
            ? mainCategoryRaw
            : null;

        const limitRaw = Number(req.query.limit) || 100;
        const limit = Math.min(Math.max(1, limitRaw), 500);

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
        console.error('ledger getLedgerEvents error:', err);
        res.status(500).json({ message: 'Could not load events.', detail: err.message });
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
        console.error('ledger postAnomalyReview error:', err);
        res.status(500).json({ message: 'Could not save review.', detail: err.message });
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
        console.error('ledger postRunNow error:', err);
        res.status(500).json({ message: 'Could not trigger build.', detail: err.message });
    }
};

/* ═════════════════════════════════════════════════════════════════════
   GET /api/stock/daily-ledger/export.xlsx
       ?date=YYYY-MM-DD     (defaults to IST today)
       &branchId=N          (optional — single branch)
       &mainCategory=slug   (optional — filter Overall + per-cat sheets)

   Produces a 7-sheet workbook per docs/DAILY_STOCK_LEDGER_RULEBOOK.md §6.6:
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

/* Coerce SQL NUMERIC strings to plain JS numbers so XLSX renders them
 * as numeric cells (not text). NULL/undefined become 0 so SUM works
 * in-sheet for empty columns. */
const numOrZero = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
};

export const exportLedgerXlsx = async (req, res) => {
    try {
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
                   l.recon_status
              FROM analytics.daily_stock_ledger l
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
         LEFT JOIN core.branches bf ON bf.id = e.from_branch_id
         LEFT JOIN core.branches bt ON bt.id = e.to_branch_id
              ${evWhere}
             ORDER BY e.event_type, e._tag_id
        `;

        const [ledgerRes, eventRes] = await Promise.all([
            pool.query(ledgerSql, params),
            pool.query(eventSql,  evParams),
        ]);

        const ledgerRows = ledgerRes.rows || [];
        const eventRows  = eventRes.rows  || [];

        /* ─── Build workbook ──────────────────────────────────────── */
        const workbook = XLSX.utils.book_new();

        /* Sheets 1-5 share most columns; Diamond swaps NetWt for Carat
         * (rulebook §6.6 #3). Keeping the rest identical means a user
         * can A/B sheets side-by-side without re-mapping columns. */
        const rollupHeaders = (useCarat) => [
            'Branch Code', 'Branch Name', 'Main Category',
            'Open Pcs',          useCarat ? 'Open Carat'         : 'Open Net Wt',
            '+Arrivals',         '+Transfer In',
            '+Returns',          '-Sales',
            '-Transfer Out',     '-Unknown Out',
            'Same-day Churn',
            'Close Pcs',         useCarat ? 'Close Carat'        : 'Close Net Wt',
            'Recon Status',
        ];

        /* Widths sized for typical branch names + 3-dec weights.
         * Same explicit-cols approach used by the VendorTurn export. */
        const rollupCols = [
            { wch: 12 }, { wch: 26 }, { wch: 20 },
            { wch: 10 }, { wch: 14 },
            { wch: 12 }, { wch: 14 },
            { wch: 12 }, { wch: 10 },
            { wch: 14 }, { wch: 14 },
            { wch: 16 },
            { wch: 11 }, { wch: 14 },
            { wch: 14 },
        ];

        const rollupRowFor = (r, useCarat) => [
            r.branch_code || '',
            r.branch_name || '',
            r.main_category || '',
            numOrZero(r.open_pcs),
            useCarat ? numOrZero(r.open_carat)        : numOrZero(r.open_net_weight),
            numOrZero(r.new_arrival_pcs),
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

        /* TOTAL footer — sums every numeric column across the slice.
         * recon_status doesn't aggregate, so the cell stays blank. */
        const SUM_IDX = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
        const buildTotalRow = (rows) => {
            const totals = SUM_IDX.map((idx) =>
                rows.reduce((acc, row) => acc + numOrZero(row[idx]), 0));
            const out = new Array(15).fill('');
            out[0] = 'TOTAL';
            SUM_IDX.forEach((idx, i) => { out[idx] = totals[i]; });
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
            e._tag_id || '',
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

        /* ─── Serialize + ship ───────────────────────────────────── */
        const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
        const filename = `stock-ledger-${date}.xlsx`;

        res.setHeader('Content-Type',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Length', buffer.length);
        return res.end(buffer);
    } catch (err) {
        console.error('ledger exportLedgerXlsx error:', err);
        res.status(500).json({ message: 'Could not export ledger.', detail: err.message });
    }
};
