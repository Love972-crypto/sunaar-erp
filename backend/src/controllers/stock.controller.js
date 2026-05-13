/* ───────────────────────────────────────────────────────────────────────
   Stock controller — serves snapshots from PostgreSQL.

   The table mirrors the MSSQL SP recordset 1:1 (real columns, not
   JSONB).  We use _tag_id / _branch_code / _category helpers for fast
   filtering, but the response rows include EVERY column (system +
   SP-derived) so the UI can render the full SP shape.
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import { recentSnapshotRuns } from '../services/stockStorage.service.js';

const SYS_COL_SET = new Set([
    'id', 'snapshot_date', 'source', 'created_at',
    '_tag_id', '_branch_code', '_branch_id',
    '_category', '_main_category',
]);

// Bucket key (URL param) → categories.main_category value.
const BUCKET_TO_MAIN = {
    'gold-plain': 'gold-plain',
    'diamond':    'diamond-jewellery',
    'pjws':       'pjws',
    'other':      'others',
};

const todayYMD = () => new Date().toISOString().slice(0, 10);

/** Branch scope filter for non-admin users.
 *  - super_admin / admin → no filter (sees everything).
 *  - others              → restrict to ss._branch_id ∈ user.branch_ids.
 *                          If they have NO branches assigned, returns
 *                          `AND 1=0` so they see nothing instead of all.
 */
const buildBranchScope = (user, startParamIdx) => {
    if (!user || ['super_admin', 'admin'].includes(user.role)) {
        return { sql: '', params: [], nextIdx: startParamIdx };
    }
    const ids = Array.isArray(user.branch_ids)
        ? user.branch_ids.map(Number).filter(Boolean)
        : [];
    if (!ids.length) {
        return { sql: 'AND 1=0', params: [], nextIdx: startParamIdx };
    }
    return {
        sql: `AND ss._branch_id = ANY($${startParamIdx}::int[])`,
        params: [ids],
        nextIdx: startParamIdx + 1,
    };
};

/** Same shape but for queries that don't alias the table (e.g. summary's
 *  raw FROM stock_snapshots). */
const buildBranchScopeRaw = (user, startParamIdx) => {
    const s = buildBranchScope(user, startParamIdx);
    return { ...s, sql: s.sql.replace(/ss\._branch_id/g, '_branch_id') };
};

const buildCategoryFilter = (cat, startParamIdx) => {
    let p = startParamIdx;
    const main = BUCKET_TO_MAIN[cat];
    if (!main) return { sql: 'AND 1=0', params: [], nextIdx: startParamIdx };

    if (main === 'others') {
        // 'others' includes both NULL (unmapped) and explicit 'others'.
        return {
            sql: `AND (_main_category IS NULL OR _main_category = $${p})`,
            params: ['others'],
            nextIdx: p + 1,
        };
    }
    return {
        sql: `AND _main_category = $${p}`,
        params: [main],
        nextIdx: p + 1,
    };
};

/** Column names of stock_snapshots that come from the SP (excluding system). */
const fetchSpColumns = async () => {
    const { rows } = await pool.query(
        `SELECT column_name, ordinal_position
           FROM information_schema.columns
          WHERE table_schema = current_schema()
            AND table_name   = 'stock_snapshots'
          ORDER BY ordinal_position`,
    );
    return rows.map((r) => r.column_name).filter((c) => !SYS_COL_SET.has(c));
};

// ─── GET /api/stock/summary?date=YYYY-MM-DD ──────────────────────────
export const summary = async (req, res) => {
    try {
        const date = req.query.date || todayYMD();
        const scope = buildBranchScopeRaw(req.user, 2);   // $1 = date

        const overall = await pool.query(
            `SELECT COUNT(*)                       AS total_count,
                    COUNT(DISTINCT _branch_code)   AS branch_count,
                    COUNT(DISTINCT _category)      AS category_count
               FROM stock_snapshots
              WHERE snapshot_date = $1 ${scope.sql}`,
            [date, ...scope.params],
        );

        const byCategory = await pool.query(
            `SELECT COALESCE(_category, '— uncategorized —') AS category,
                    COUNT(*) AS count
               FROM stock_snapshots
              WHERE snapshot_date = $1 ${scope.sql}
              GROUP BY COALESCE(_category, '— uncategorized —')
              ORDER BY count DESC`,
            [date, ...scope.params],
        );

        // Always resolve current branch info via _branch_id FK so renames
        // in the Branches page reflect immediately.  Fall back to the
        // stored _branch_code only if no FK link exists.
        const scopeSs = buildBranchScope(req.user, 2);    // uses ss._branch_id
        const byBranch = await pool.query(
            `SELECT COALESCE(b.code, ss._branch_code, '—') AS branch_code,
                    COALESCE(b.name, '')                    AS branch_name,
                    COUNT(*)                                 AS count
               FROM stock_snapshots ss
          LEFT JOIN branches b ON b.id = ss._branch_id
              WHERE ss.snapshot_date = $1 ${scopeSs.sql}
              GROUP BY COALESCE(b.code, ss._branch_code, '—'), b.name
              ORDER BY count DESC`,
            [date, ...scopeSs.params],
        );

        const buckets = {};
        for (const key of ['gold-plain', 'diamond', 'pjws', 'other']) {
            const f = buildCategoryFilter(key, 2);
            const scopeB = buildBranchScopeRaw(req.user, f.nextIdx);
            const q = await pool.query(
                `SELECT COUNT(*)::int AS c FROM stock_snapshots
                  WHERE snapshot_date = $1 ${f.sql} ${scopeB.sql}`,
                [date, ...f.params, ...scopeB.params],
            );
            buckets[key] = q.rows[0].c;
        }

        const lastRun = await pool.query(
            `SELECT id, snapshot_date, source, total_rows, inserted, skipped,
                    duration_ms, error, created_at
               FROM stock_snapshot_runs
              WHERE snapshot_date = $1
              ORDER BY created_at DESC
              LIMIT 1`,
            [date],
        );

        const recentDaysScope = buildBranchScopeRaw(req.user, 1);
        const recentDays = await pool.query(
            `SELECT snapshot_date, COUNT(*)::int AS count
               FROM stock_snapshots
              WHERE 1=1 ${recentDaysScope.sql}
              GROUP BY snapshot_date
              ORDER BY snapshot_date DESC
              LIMIT 30`,
            recentDaysScope.params,
        );

        res.json({
            date,
            overall: overall.rows[0],
            buckets,
            byCategory: byCategory.rows,
            byBranch:   byBranch.rows,
            lastRun:    lastRun.rows[0] || null,
            recentDays: recentDays.rows,
        });
    } catch (err) {
        console.error('stock summary error:', err);
        res.status(500).json({ message: 'Could not load summary.', detail: err.message });
    }
};

// ─── GET /api/stock/by-category/:cat?date=YYYY-MM-DD&q=&limit= ───────
export const byCategory = async (req, res) => {
    try {
        const date  = req.query.date || todayYMD();
        const cat   = String(req.params.cat || '').toLowerCase();
        const q     = (req.query.q || '').trim();
        const page = Math.max(1, Number(req.query.page) || 1);
        const perPage = Math.min(Math.max(1, Number(req.query.perPage) || Number(req.query.limit) || 20), 100);
        const offset = (page - 1) * perPage;

        if (!['gold-plain', 'diamond', 'pjws', 'other', 'all'].includes(cat)) {
            return res.status(400).json({ message: 'Unknown category.' });
        }

        let whereSql = 'WHERE snapshot_date = $1';
        const params = [date];
        let nextIdx  = 2;

        if (cat !== 'all') {
            const f = buildCategoryFilter(cat, nextIdx);
            whereSql += ' ' + f.sql;
            params.push(...f.params);
            nextIdx = f.nextIdx;
        }

        if (q) {
            // Search across helpers and stringified row for free-text matching.
            whereSql += ` AND (_tag_id ILIKE $${nextIdx} OR _branch_code ILIKE $${nextIdx} OR _category ILIKE $${nextIdx})`;
            params.push(`%${q}%`);
            nextIdx += 1;
        }

        /* Scope to user's branches. Builds against raw _branch_id (unaliased)
           — totals query uses no alias; the rows query also has unambiguous
           _branch_id since branches table doesn't carry that column. */
        const scope = buildBranchScopeRaw(req.user, nextIdx);
        whereSql += ' ' + scope.sql;
        params.push(...scope.params);
        nextIdx = scope.nextIdx;

        const totals = await pool.query(
            `SELECT COUNT(*) AS total, COUNT(DISTINCT _branch_code) AS branches
               FROM stock_snapshots ${whereSql}`,
            params,
        );

        // Join with branches so each row carries the CURRENT branch code
        // and name (in case the showroom was renamed after the snapshot).
        // _branch_code / _category / etc. are unique to stock_snapshots
        // so the unqualified WHERE clause still resolves unambiguously.
        const rowsRes = await pool.query(
            `SELECT ss.*,
                    COALESCE(b.code, ss._branch_code) AS _branch_code_now,
                    b.name                            AS _branch_name_now
               FROM stock_snapshots ss
          LEFT JOIN branches b ON b.id = ss._branch_id
               ${whereSql}
              ORDER BY ss._tag_id
              LIMIT $${nextIdx} OFFSET $${nextIdx + 1}`,
            [...params, perPage, offset],
        );

        const allCols  = await fetchSpColumns();   // ordered SP columns
        const total = Number(totals.rows[0].total) || 0;

        res.json({
            date,
            category: cat,
            total,
            branches: totals.rows[0].branches,
            columns:  allCols,
            rowCount: rowsRes.rowCount,
            rows:     rowsRes.rows,
            pagination: {
                page,
                perPage,
                total,
                pages: Math.max(1, Math.ceil(total / perPage)),
            },
        });
    } catch (err) {
        console.error('stock by-category error:', err);
        res.status(500).json({ message: 'Could not load stock.', detail: err.message });
    }
};

// ─── GET /api/stock/history/:tagId ──────────────────────────────────
export const tagHistory = async (req, res) => {
    try {
        const tag = String(req.params.tagId || '').trim().slice(0, 120);
        if (!tag) return res.status(400).json({ message: 'tagId required.' });

        const { rows } = await pool.query(
            `SELECT *
               FROM stock_snapshots
              WHERE _tag_id = $1
              ORDER BY snapshot_date DESC
              LIMIT 365`,
            [tag],
        );
        res.json({ tagId: tag, history: rows });
    } catch (err) {
        console.error('stock history error:', err);
        res.status(500).json({ message: 'Could not load history.', detail: err.message });
    }
};

// ─── GET /api/stock/columns ─────────────────────────────────────────
//   Returns the current SP column list (post-evolution).  Useful for
//   the frontend to render the right table columns even when no rows
//   are returned for the chosen date.
export const columns = async (_req, res) => {
    try {
        const cols = await fetchSpColumns();
        res.json({ columns: cols });
    } catch (err) {
        console.error('stock columns error:', err);
        res.status(500).json({ message: 'Could not load columns.', detail: err.message });
    }
};

// ─── GET /api/stock/runs?limit= ─────────────────────────────────────
export const runs = async (req, res) => {
    try {
        const limit = Math.min(Number(req.query.limit) || 20, 200);
        const list  = await recentSnapshotRuns(limit);
        res.json({ runs: list });
    } catch (err) {
        console.error('stock runs error:', err);
        res.status(500).json({ message: 'Could not load runs.', detail: err.message });
    }
};
