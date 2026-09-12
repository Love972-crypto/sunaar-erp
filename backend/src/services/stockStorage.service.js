/* ───────────────────────────────────────────────────────────────────────
   Stock storage v2 — dynamic schema evolution.

   The base `stock_snapshots` table has only system columns
   (id, snapshot_date, source, created_at, _tag_id, _branch_code,
   _category).  The first time a refresh runs, this service inspects
   the MSSQL recordset, infers a PostgreSQL type for each column, and
   ALTERs the table to add it.  Subsequent refreshes only INSERT.

   Net result: the PG table looks 1:1 like the MSSQL SP recordset
   (e.g. "TagId", "BranchCode", "GrossWt", "NetWt", "Amount", ...).

   Dedup contract:
     UNIQUE (snapshot_date, _tag_id)   →   refreshing N times in one
     day inserts each tag exactly once.
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import { coveredOn, rosterFor } from './branchRoster.service.js';

// ─── Constants ─────────────────────────────────────────────────────────
const SYS_COLS = new Set([
    'id', 'snapshot_date', 'source', 'created_at',
    '_tag_id', '_branch_code', '_category', '_branch_id', '_main_category',
]);

const TAG_ID_RE   = /^tag[\s_-]?(id|no|number|num|code)?$/i;
// SP column is sometimes mis-spelled "Categary" — accept categ[anything]ry.
const CATEGORY_RE = /^(item|stock|product|main|sub)?[\s_-]?(categ[a-z]*ry|type|grp|group)$/i;
// SP returns "LOCATION" (e.g. "CHK") which is actually our branches.code.
// We accept LOCATION, LOC, and the older BRANCH variants.
const BRANCH_RE   = /^(location|loc|branch|br)([\s_-]?(code|id|name))?$/i;

/** Fallback: classify by keyword when no exact category-name mapping exists. */
const fuzzyMain = (category) => {
    if (!category) return null;
    const u = String(category).toUpperCase();
    if (u.includes('GOLD PLAIN') || u.includes('PLAIN GOLD')) return 'gold-plain';
    if (u.includes('DIAMOND'))                                return 'diamond-jewellery';
    if (u.includes('PJWS') || u.includes('PRECIOUS JEWEL'))   return 'pjws';
    return null;
};

// SP recordsets often include subtotal / grand-total rows.  We never
// want those persisted — they would inflate every aggregation.
const SUMMARY_LABELS = new Set([
    'TOTAL', 'GRAND TOTAL', 'GRAND_TOTAL', 'GRANDTOTAL',
    'SUB TOTAL', 'SUBTOTAL', 'SUB_TOTAL',
    'SUMMARY', 'TOTALS',
]);

const SNAPSHOT_TZ = process.env.STOCK_CRON_TZ || 'Asia/Kolkata';

const looksLikeSummary = (s) => {
    if (typeof s !== 'string') return false;
    return SUMMARY_LABELS.has(s.trim().toUpperCase());
};

/** Decide if a row is an SP summary footer (subtotal / grand total). */
const isSummaryRow = (row, tagCol, catCol) => {
    // 1) tag-id field carries a summary label or is empty
    const tagRaw = row[tagCol];
    if (tagRaw === null || tagRaw === undefined) return true;
    if (typeof tagRaw === 'string' && tagRaw.trim() === '') return true;
    if (typeof tagRaw === 'string' && looksLikeSummary(tagRaw)) return true;

    // 2) category field is "Total" / "Grand Total" / etc.
    if (catCol && looksLikeSummary(row[catCol])) return true;

    return false;
};

// ─── Helpers ───────────────────────────────────────────────────────────

/** Sanitise a column name into a safe SQL identifier.  Preserves case
 *  (so "TagId" stays "TagId"), replaces unsafe chars with underscores,
 *  trims to 60 chars.  Returns null if invalid (e.g. starts with digit). */
const safeIdent = (s) => {
    let cleaned = String(s).replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
    if (!cleaned) return null;
    if (/^[0-9]/.test(cleaned)) cleaned = `c_${cleaned}`;
    cleaned = cleaned.slice(0, 60);
    if (SYS_COLS.has(cleaned.toLowerCase())) return `sp_${cleaned}`;   // avoid collision
    return cleaned;
};

const todayLocalYMD = () => {
    return new Intl.DateTimeFormat('en-CA', { timeZone: SNAPSHOT_TZ }).format(new Date());
};

const toShort = (v, max) => {
    if (v === null || v === undefined) return null;
    return String(v).trim().slice(0, max) || null;
};

const findCol = (cols, re) => cols.find((c) => re.test(c));

/** Decide PG type by scanning sample values. */
const detectType = (values) => {
    let nonNull = 0, nums = 0, bools = 0, dates = 0, hasFloat = false;
    for (const v of values) {
        if (v === null || v === undefined || v === '') continue;
        nonNull += 1;
        if (typeof v === 'boolean')           bools += 1;
        else if (typeof v === 'number') {
            nums += 1;
            if (!Number.isInteger(v)) hasFloat = true;
        }
        else if (v instanceof Date)           dates += 1;
        else if (typeof v === 'string'
                 && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v))
                                              dates += 1;
    }
    if (nonNull === 0)              return 'TEXT';
    if (bools === nonNull)          return 'BOOLEAN';
    if (nums  === nonNull)          return hasFloat ? 'NUMERIC(20,6)' : 'NUMERIC(20,0)';
    if (dates === nonNull)          return 'TIMESTAMPTZ';
    return 'TEXT';
};

/** Coerce a JS value to the chosen PG type. */
const coerceValue = (v, type) => {
    if (v === null || v === undefined || v === '') return null;
    if (type.startsWith('NUMERIC')) {
        const n = typeof v === 'number' ? v : Number(v);
        return Number.isFinite(n) ? n : null;
    }
    if (type === 'TIMESTAMPTZ') {
        if (v instanceof Date) return isNaN(v) ? null : v;
        const d = new Date(v);
        return isNaN(d) ? null : d;
    }
    if (type === 'BOOLEAN') {
        if (typeof v === 'boolean') return v;
        if (typeof v === 'number')  return v !== 0;
        return /^(true|t|1|y|yes)$/i.test(String(v));
    }
    // TEXT — guard against huge blobs
    return String(v).slice(0, 4000);
};

// ─── Schema-evolution: read existing cols, ALTER for missing ones ─────
const ensureColumns = async (cols, types) => {
    const existing = await pool.query(
        `SELECT column_name
           FROM information_schema.columns
          WHERE table_schema = 'inventory'
            AND table_name   = 'stock_snapshots'`,
    );
    const have = new Set(existing.rows.map((r) => r.column_name));

    for (const col of cols) {
        if (have.has(col)) continue;
        const type = types[col] || 'TEXT';
        try {
            await pool.query(`ALTER TABLE stock_snapshots ADD COLUMN IF NOT EXISTS "${col}" ${type}`);
            console.log(`  · stock-store  + column "${col}" ${type}`);
            have.add(col);
        } catch (err) {
            console.warn(`  · stock-store  could not add column "${col}":`, err.message);
        }
    }
};

const recordRun = async ({ today, source, total, inserted, skipped, duration, error }) => {
    try {
        const { rows } = await pool.query(
            `INSERT INTO stock_snapshot_runs
                 (snapshot_date, source, total_rows, inserted, skipped, duration_ms, error)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             RETURNING id`,
            [today, source, total, inserted, skipped, duration, error],
        );
        return rows[0]?.id || null;
    } catch (err) {
        console.warn('[stock-store] could not record run audit:', err.message);
        return null;
    }
};

// ─── Main entry ────────────────────────────────────────────────────────
/**
 * Save a stock recordset to PostgreSQL.  Idempotent for the same day.
 *
 * Mirrors the sales pipeline pattern:
 *   1. Opens an inventory.sync_log row with status='running'.
 *   2. Wraps all data-mutating work (INSERT chunks + branch_day_sync
 *      refresh) inside ONE explicit BEGIN/COMMIT on a dedicated client.
 *   3. Refreshes inventory.branch_day_sync atomically inside the same TX
 *      so the per-(date, branch) snapshot can never diverge from the
 *      stock_snapshots rows actually committed.
 *   4. Missing trading showrooms are queued without resetting backoff and
 *      recorded as a failed sync with their IDs/codes in the same TX.
 *      After all chunks insert, asserts inserted/normalised ratio. A
 *      silent drop > 5% logs a warning + persists to sync_log.error
 *      WITHOUT failing the run (the data is already committed).
 *   5. Closes the sync_log row OUTSIDE the main TX so audit failure
 *      never rolls back real data.
 *
 * @param {Array<object>}     rows    MSSQL recordset.
 * @param {object}            opts
 * @param {'manual'|'cron'}   opts.source
 */
export const saveStockSnapshot = async (rows, { source = 'manual' } = {}) => {
    const startedAt = Date.now();
    const today     = todayLocalYMD();

    if (!Array.isArray(rows) || rows.length === 0) {
        return { inserted: 0, skipped: 0, total: 0, source, durationMs: 0 };
    }

    const origCols  = Object.keys(rows[0]);
    const tagCol    = findCol(origCols, TAG_ID_RE);
    const branchCol = findCol(origCols, BRANCH_RE);
    const catCol    = findCol(origCols, CATEGORY_RE);

    if (!tagCol) {
        const msg = 'No tag-id column found in SP recordset — cannot dedup.';
        await recordRun({ today, source, total: rows.length, inserted: 0, skipped: 0,
                          duration: Date.now() - startedAt, error: msg });
        console.warn(`[stock-store] ${msg}  cols=${origCols.join(', ')}`);
        return { inserted: 0, skipped: rows.length, total: rows.length, source, error: msg };
    }

    // Build map: original SP col → safe PG col (preserve case, sanitise).
    // Drop names that sanitise to nothing.
    const nameMap = {};
    for (const c of origCols) {
        const s = safeIdent(c);
        if (s) nameMap[c] = s;
    }
    const validOrigCols = Object.keys(nameMap);

    // Type-detect from the first ~150 rows.
    const sample = rows.slice(0, 150);
    const types  = {};
    for (const c of validOrigCols) {
        types[nameMap[c]] = detectType(sample.map((r) => r[c]));
    }

    // Ensure each SP col exists in PG.  DDL runs on the pool, BEFORE the
    // transaction opens — PostgreSQL DDL is implicitly transactional and
    // we don't want a long-held TX waiting on ALTER TABLE locks.
    await ensureColumns(validOrigCols.map((c) => nameMap[c]), types);

    // Load join maps:
    //  • LOCATION (SP) → branches.id  (uppercase code match)
    //  • CATEGORY (SP) → categories.main_category  (uppercase category_name match)
    const [{ rows: branchRows }, { rows: catRows }, roster] = await Promise.all([
        pool.query(`SELECT id, UPPER(code) AS code_uc FROM branches`),
        pool.query(`SELECT UPPER(category_name) AS name_uc, main_category FROM categories WHERE is_active = TRUE`),
        rosterFor(null),
    ]);
    const branchByCode = new Map(branchRows.map((r) => [r.code_uc, r.id]));
    const mainByCat    = new Map(catRows.map((r) => [r.name_uc, r.main_category]));

    // Build the static parts of the INSERT statement.
    const dataCols   = validOrigCols.map((c) => nameMap[c]);
    const insertCols = [
        'snapshot_date', 'source',
        '_tag_id', '_branch_code', '_branch_id', '_category', '_main_category',
        ...dataCols,
    ];
    const colList    = insertCols.map((c) => `"${c}"`).join(', ');
    const NUM_FIXED  = 7;                                          // sys cols per row
    const NUM_DATA   = dataCols.length;
    const PER_ROW    = NUM_FIXED + NUM_DATA;

    /* ─── Open sync_log row (status='running'). Done on the pool BEFORE
     *    the main transaction so the audit row exists even if the TX
     *    immediately errors. */
    let logId = null;
    try {
        const startRes = await pool.query(
            `INSERT INTO inventory.sync_log
                 (target_date, sync_kind, source, sp_rows, status)
             VALUES ($1, 'day', $2, $3, 'running')
             RETURNING id`,
            [today, source, rows.length],
        );
        logId = startRes.rows[0]?.id ?? null;
    } catch (err) {
        // sync_log is best-effort audit — never block the main work.
        console.warn('[stock-store] could not open sync_log row:', err.message);
    }

    // Insert in chunks inside ONE transaction.  Summary rows (Total /
    // Grand Total) are dropped.  branch_day_sync is refreshed in the
    // same TX so the completeness snapshot can never diverge from the
    // stock rows actually committed.
    let inserted   = 0;
    let filtered   = 0;
    let normalised = 0;        // rows that survived summary-filter and were attempted
    let missingBranches = [];
    let branchGapWarning = null;
    const CHUNK    = 200;

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        for (let start = 0; start < rows.length; start += CHUNK) {
            const slice  = rows.slice(start, start + CHUNK);
            const values = [];
            const params = [];

            for (const row of slice) {
                if (isSummaryRow(row, tagCol, catCol)) { filtered += 1; continue; }

                const rawTag = row[tagCol];
                const tagId  = String(rawTag).trim().slice(0, 120);
                if (!tagId) { filtered += 1; continue; }

                const branch = branchCol ? toShort(row[branchCol], 120) : null;
                const cat    = catCol    ? toShort(row[catCol],    120) : null;

                // Resolve helpers from lookup maps.  For main_category we try
                // an exact match first, then a fuzzy keyword fallback.
                const branchId = branch ? branchByCode.get(branch.toUpperCase()) ?? null : null;
                const mainCat  = cat
                    ? (mainByCat.get(cat.toUpperCase()) ?? fuzzyMain(cat))
                    : null;

                const rowParams = [today, source, tagId, branch, branchId, cat, mainCat];
                for (const oc of validOrigCols) {
                    rowParams.push(coerceValue(row[oc], types[nameMap[oc]]));
                }

                const offset = params.length;
                const placeholders = Array.from({ length: PER_ROW },
                                                (_, i) => `$${offset + i + 1}`);
                values.push(`(${placeholders.join(', ')})`);
                params.push(...rowParams);
                normalised += 1;
            }

            if (!values.length) continue;

            const result = await client.query(
                `INSERT INTO stock_snapshots (${colList})
                 VALUES ${values.join(', ')}
                 ON CONFLICT (snapshot_date, _tag_id, _branch_id) DO NOTHING`,
                params,
            );
            inserted += result.rowCount;
        }

        /* Atomically refresh per-(snapshot_date, _branch_id) completeness
         * snapshot. Inside the same TX so it can never diverge from the
         * stock_snapshots rows actually committed. */
        await client.query(
            `DELETE FROM inventory.branch_day_sync WHERE snapshot_date = $1`,
            [today],
        );
        await client.query(`
            INSERT INTO inventory.branch_day_sync
                (snapshot_date, _branch_id, _branch_code, rows_count,
                 distinct_tags, last_sync_at, last_source)
            SELECT snapshot_date,
                   _branch_id,
                   _branch_code,
                   COUNT(*)::int               AS rows_count,
                   COUNT(DISTINCT _tag_id)::int AS distinct_tags,
                   NOW()                       AS last_sync_at,
                   $2                          AS last_source
              FROM inventory.stock_snapshots
             WHERE snapshot_date = $1
               AND _branch_id IS NOT NULL
             GROUP BY snapshot_date, _branch_id, _branch_code
        `, [today, source]);

        const coverage = await client.query(
            `SELECT _branch_id FROM inventory.branch_day_sync
              WHERE snapshot_date = $1::date AND rows_count > 0`, [today],
        );
        const captured = new Set(coverage.rows.map((row) => Number(row._branch_id)));
        missingBranches = roster.filter((branch) => coveredOn(branch, today)
            && !captured.has(Number(branch.id))).map(({ id, code }) => ({ id, code }));
        if (missingBranches.length) {
            branchGapWarning = `Incomplete stock snapshot ${today}: missing trading branches ${JSON.stringify(missingBranches)}.`;
            // Data, retry cells, and failed audit must commit together. An
            // existing queue row retains its attempts/status/next retry.
            await client.query(
                `INSERT INTO inventory.branch_heal_queue (snapshot_date, _branch_id)
                 SELECT $1::date, unnest($2::int[])
                 ON CONFLICT (snapshot_date, _branch_id) DO NOTHING`,
                [today, missingBranches.map((branch) => Number(branch.id))],
            );
            if (logId === null) throw new Error(`${branchGapWarning} Sync audit could not be created.`);
            const audit = await client.query(
                `UPDATE inventory.sync_log
                    SET finished_at = NOW(), sp_rows = $2, inserted = $3,
                        status = 'failed', error = $4
                  WHERE id = $1`,
                [logId, rows.length, inserted, branchGapWarning],
            );
            if (audit.rowCount !== 1) throw new Error(`${branchGapWarning} Sync audit row is missing.`);
        }

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        if (logId !== null) {
            await pool.query(
                `UPDATE inventory.sync_log
                    SET finished_at = NOW(),
                        sp_rows     = $2,
                        inserted    = $3,
                        status      = 'failed',
                        error       = $4
                  WHERE id = $1`,
                [logId, rows.length, inserted, err.message],
            ).catch((auditErr) => {
                console.warn('[stock-store] could not close sync_log row on failure:', auditErr.message);
            });
        }
        await recordRun({
            today, source, total: rows.length, inserted, skipped: rows.length - inserted,
            duration: Date.now() - startedAt, error: err.message,
        });
        client.release();
        throw err;
    }
    client.release();

    const duration = Date.now() - startedAt;
    // "skipped" = rows we didn't write.  Includes both summary rows we
    // filtered AND dedup-conflicts already in the table for today.
    const skipped  = rows.length - inserted;

    /* ─── Row-count assertion. If we attempted to insert N rows but only
     *    landed < 95% of them, something silent went wrong (likely an
     *    on-conflict storm we didn't expect). Log a warning + persist to
     *    sync_log.error but DO NOT throw — the data is already
     *    committed. */
    let driftWarning = null;
    /* Skip the drift check entirely on a no-op rerun: when inserted === 0,
     * every row hit ON CONFLICT DO NOTHING (same-day re-fetch) — that's
     * expected, not a silent drop. Only warn when we did write something
     * but lost >5% of the normalised rows. */
    if (inserted > 0 && normalised > 0) {
        const ratio = inserted / normalised;
        if (ratio < 0.95) {
            driftWarning = `[stock-store] silent drop > 5%: inserted ${inserted}/${normalised} rows (${(ratio * 100).toFixed(1)}%) — likely on-conflict storm. snapshot_date=${today} source=${source}`;
            console.warn(driftWarning);
        }
    }

    const runWarning = [branchGapWarning, driftWarning].filter(Boolean).join(' ') || null;
    /* Close sync_log row OUTSIDE the main TX so audit-write failure
     * never rolls back the data we already committed. */
    if (logId !== null) {
        try {
            await pool.query(
                `UPDATE inventory.sync_log
                    SET finished_at = NOW(),
                        sp_rows     = $2,
                        inserted    = $3,
                        status      = $5,
                        error       = $4
                  WHERE id = $1`,
                [logId, rows.length, inserted, runWarning, missingBranches.length ? 'failed' : 'success'],
            );
        } catch (err) {
            console.warn('[stock-store] could not close sync_log row:', err.message);
        }
    }

    const runId = await recordRun({ today, source, total: rows.length, inserted, skipped,
                                    duration, error: runWarning });

    /* New stock written → invalidate norm discovery cache so the next
       grid load picks up any new Product / MFG-Type values. */
    try {
        const { invalidateDiscoveryCache } = await import('./norm.service.js');
        invalidateDiscoveryCache();
    } catch { /* norm service not loadable in this context — ignore */ }

    return {
        inserted, skipped, filtered, total: rows.length, source, durationMs: duration, runId, logId,
        normalised, driftWarning, complete: missingBranches.length === 0, missingBranches,
        error: branchGapWarning,
        columnsTracked: dataCols.length,
        detectedColumns: { tag: tagCol, branch: branchCol, category: catCol },
    };
};

/** Re-link stock rows to current branches + categories.  Call after any
 *  mutation in those tables so historical stock data stays consistent. */
export const relinkStockHelpers = async () => {
    // 1) Backfill _category from any SP "categ*ry" column if it's still NULL.
    await pool.query(`
        DO $$
        DECLARE
            cat_col TEXT;
        BEGIN
            SELECT column_name INTO cat_col
              FROM information_schema.columns
             WHERE table_schema = 'inventory'
               AND table_name   = 'stock_snapshots'
               AND column_name ~* '^(item|stock|product|main|sub)?_?categ[a-z]*ry$'
             ORDER BY length(column_name)
             LIMIT 1;
            IF cat_col IS NOT NULL THEN
                EXECUTE format(
                    'UPDATE inventory.stock_snapshots SET _category = %I::text
                       WHERE _category IS NULL AND %I IS NOT NULL', cat_col, cat_col);
            END IF;
        END $$
    `);

    // 2a) _branch_id ← branches where code matches _branch_code
    //     (for rows that have a code stored but no FK linked yet)
    const a = await pool.query(`
        UPDATE stock_snapshots ss
           SET _branch_id = b.id
          FROM branches b
         WHERE UPPER(b.code) = UPPER(ss._branch_code)
           AND ss._branch_id IS DISTINCT FROM b.id
    `);

    // 2b) Refresh _branch_code from the CURRENT branches.code via _branch_id.
    //     If admin renamed a showroom (CHK → CHK1), this propagates the new
    //     code into historical stock rows so the display stays consistent.
    const a2 = await pool.query(`
        UPDATE stock_snapshots ss
           SET _branch_code = b.code
          FROM branches b
         WHERE ss._branch_id = b.id
           AND ss._branch_code IS DISTINCT FROM b.code
    `);

    // 3) _main_category ← categories.main_category for matching category_name
    const b = await pool.query(`
        UPDATE stock_snapshots ss
           SET _main_category = c.main_category
          FROM categories c
         WHERE UPPER(c.category_name) = UPPER(ss._category)
           AND ss._main_category IS DISTINCT FROM c.main_category
    `);

    // 4) Fuzzy fallback: when no exact category mapping exists, classify
    //    by keyword (DIAMOND → diamond-jewellery, GOLD PLAIN → gold-plain,
    //    PJWS → pjws).
    const f = await pool.query(`
        UPDATE stock_snapshots
           SET _main_category =
               CASE
                   WHEN UPPER(_category) LIKE '%GOLD PLAIN%'      THEN 'gold-plain'
                   WHEN UPPER(_category) LIKE '%PLAIN GOLD%'      THEN 'gold-plain'
                   WHEN UPPER(_category) LIKE '%DIAMOND%'         THEN 'diamond-jewellery'
                   WHEN UPPER(_category) LIKE '%PJWS%'            THEN 'pjws'
                   WHEN UPPER(_category) LIKE '%PRECIOUS JEWEL%'  THEN 'pjws'
               END
         WHERE _main_category IS NULL
           AND _category IS NOT NULL
    `);

    // 5) Orphan cleanup: rows whose _category no longer matches any
    //    category AND fuzzy fallback found nothing.
    const c = await pool.query(`
        UPDATE stock_snapshots
           SET _main_category = NULL
         WHERE _main_category IS NOT NULL
           AND _category IS NOT NULL
           AND NOT EXISTS (
               SELECT 1 FROM categories cc
                WHERE UPPER(cc.category_name) = UPPER(stock_snapshots._category)
           )
           AND UPPER(_category) NOT LIKE '%GOLD PLAIN%'
           AND UPPER(_category) NOT LIKE '%PLAIN GOLD%'
           AND UPPER(_category) NOT LIKE '%DIAMOND%'
           AND UPPER(_category) NOT LIKE '%PJWS%'
           AND UPPER(_category) NOT LIKE '%PRECIOUS JEWEL%'
    `);

    return {
        branchLinked:    a.rowCount,
        branchCodeRefreshed: a2.rowCount,
        categoryLinked:  b.rowCount,
        fuzzyMatched:    f.rowCount,
        orphaned:        c.rowCount,
    };
};

/** Last N runs (for audit / "kab kab refresh hua" UI later). */
export const recentSnapshotRuns = async (limit = 20) => {
    const { rows } = await pool.query(
        `SELECT id, snapshot_date, source, total_rows, inserted, skipped,
                duration_ms, error, created_at
           FROM stock_snapshot_runs
          ORDER BY created_at DESC
          LIMIT $1`,
        [limit],
    );
    return rows;
};
