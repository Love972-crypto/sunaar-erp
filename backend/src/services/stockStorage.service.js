/* ───────────────────────────────────────────────────────────────────────
   Stock storage v2 — dynamic schema evolution.

   The base `stock_snapshots` table has only system columns
   (id, snapshot_date, source, created_at, _tag_id, _branch_code,
   _category).  The first time a refresh runs, this service inspects
   the MSSQL recordset, infers a PostgreSQL type for each column, and
   ALTERs the table to add it.  Subsequent refreshes only INSERT.

   Net result: the PG table looks 1:1 like the MSSQL SP recordset
   (e.g. "TagId", "BranchCode", "GrossWt", "NetWt", "Amount", ...).

   Same-day fetch contract (owner decision OQ-08, 2026-09-14):
     the LATEST same-day fetch replaces earlier fetches for each showroom it
     returned rows for. That showroom's rows for today are deleted and this
     fetch's rows inserted, so a tag sold or moved since the earlier fetch is
     no longer counted there. A showroom the fetch did not return (the SP
     silently omits an unreachable linked server) keeps its earlier rows.
     UNIQUE (snapshot_date, _tag_id, _branch_id) still dedupes repeats inside
     one fetch. Rows whose source code is not on the active roster have no
     _branch_id, which the unique key cannot dedupe, so they are inserted only
     when that (date, tag, code) is absent and no registered branch with that
     code already holds the tag, and are reported as unmapped codes. The same
     rule applies to them per source code: a code this fetch returned keeps
     only the tags this fetch returned for it (a tag in both fetches keeps its
     stored row; these rows are diagnostics, never trading stock). Older
     copies and twins are swept so any later link of the code cannot collide.
     Known limit: a tag that moved away from a showroom the fetch left out is
     counted under both showrooms until that showroom is fetched again (its
     rows and interim proof stand); sameDayDuplicateTags reports it.

   Completeness contract (OQ-08, per-showroom interim completeness):
     verified  a source-owned sunaar.stock.v1 manifest, validated and then
               published through publishCapacitySnapshotTx;
     interim   no manifest was presented, and the showroom's own rows are in
               this fetch: the showroom is published with the interim contract
               (stockSnapshotProof.service.js), valid to the end of today, so
               it may order, labelled "interim completeness". Exact category
               mappings are required, as for a manifest. A later failed or
               omitting fetch does not revoke it: the showroom's fetch already
               succeeded today with rows.
     blocked   a showroom with no rows in this fetch and no proof from an
               earlier fetch today is revoked with STOCK_BRANCH_NOT_FETCHED and
               queued for heal; a presented manifest that failed inspection is
               evidence against completeness and never becomes interim.

   Isolation contract (the source is today-only, so a lost day is permanent):
     every branch decision is made before any DELETE, and each branch
     publication runs in its own savepoint. A proof failure demotes only that
     branch; its rows and every other branch's rows still commit.

   Receipts waiting for stock proof (GAP-01):
     allowance = norm - stock - commitments. The moment this import's snapshot
     shows a delivered tag the piece is counted in `stock`, and until its
     receipt is reflected it is counted in `commitments` too, so the showroom
     is charged twice for one piece and reorders are wrongly blocked. Right
     after each branch is published, every receipt of that branch still in
     state 'verified' is reflected here as a system actor
     (stockReceipt.service.js reflectVerifiedReceiptsForBranchTx). Nothing
     about what counts as proof changes - the same guards run - only who pulls
     the trigger; the manual reviewer button stays as the fallback. Every
     receipt runs inside its own savepoint and the read that finds them inside
     another; the function never throws, and the call site catches anyway and
     never rethrows. That last point is not decoration: capacity_publish is
     already RELEASEd where the call sits, so an escaping error would reach a
     handler whose first statement rolls back to it, fail with 3B001 and abort
     the whole import. A database without the receipt tables reflects nothing.
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import { lockCapacityTx, publishCapacitySnapshotTx, writeStockOrderEventTx } from './orderCapacity.service.js';
import { reflectVerifiedReceiptsForBranchTx } from './stockReceipt.service.js';
import { INTERIM_STOCK_CONTRACT, INTERIM_STOCK_POLICY, INTERIM_STOCK_REFERENCE_PREFIX, readStockProofRosterTx } from './stockSnapshotProof.service.js';
import { stockDate } from './stockReporting.rules.js';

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

const ymdIn = (instant) => new Intl.DateTimeFormat('en-CA', { timeZone: SNAPSHOT_TZ }).format(instant);
const todayLocalYMD = () => ymdIn(new Date());

/** The instant the India business day after `date` begins, when an interim
 * proof expires. The proof reader and capacity engine use Asia/Kolkata, which
 * has no daylight saving, so the offset is fixed. */
const stockDayEnd = (date) => {
    const next = new Date(`${date}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    return new Date(`${next.toISOString().slice(0, 10)}T00:00:00+05:30`);
};

/** The watermark (as_of) of an interim proof: when the source attempt began.
 * The ~70 s SP call returns rows that can be as old as its start, so a proof
 * dated when storage began would overstate freshness and could make a newer
 * source version look out of order. A missing, invalid, future or other-day
 * start falls back to when the rows reached storage. */
const interimWatermark = (sourceStartedAt, receivedAt, today) => {
    const started = sourceStartedAt == null ? null : new Date(sourceStartedAt);
    return started && Number.isFinite(started.getTime()) && started.getTime() <= receivedAt.getTime() && ymdIn(started) === today
        ? started : receivedAt;
};

/** A showroom with no rows in the latest fetch and no proof from an earlier one today. */
const NOT_FETCHED_REASON = 'No stock rows for this showroom in the latest source fetch.';

/** A proof failure in words for the heal queue and the cron log. An unmapped
 * category blocks the showroom (verified or interim) until someone maps it, so
 * its categories are named; every other failure is its code. */
export const describeStockProofFailure = (failure) => {
    const code = String(failure?.code ?? 'STOCK_PROOF_REJECTED');
    const categories = code === 'STOCK_CATEGORY_UNMAPPED' && Array.isArray(failure?.details?.categories) ? failure.details.categories : [];
    if (!categories.length) return code;
    const names = categories.slice(0, 5).map((name) => String(name ?? '').trim() || '(blank)');
    return `${code}: ${names.join(', ')}${categories.length > 5 ? ` and ${categories.length - 5} more` : ''} not in the category master`;
};
/** Heal-queue text for a showroom revoked by a proof failure. */
const failureQueueReason = (failure) => {
    const described = describeStockProofFailure(failure);
    return described === failure.code ? failure.code : `${described}. Map them exactly so this showroom can order.`;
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
            await pool.query(`ALTER TABLE inventory.stock_snapshots ADD COLUMN IF NOT EXISTS "${col}" ${type}`);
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

/* ─── Unmapped rows ─────────────────────────────────────────────────────
   Rows whose source code is not on the roster have no _branch_id, and
   UNIQUE (snapshot_date, _tag_id, _branch_id) cannot dedupe them. Two
   shapes make any later link of their code fail on that key:
     copies  the same (date, tag, source code) stored more than once;
     twins   an unmapped row whose code names a registered branch that
             already holds that tag on that date.
   Both linkers remove them first, under the capacity gate and in the same
   transaction as their link: relinkStockHelpers, and branchRoster.relinkBranch
   (showroom registration and the 01:00 relink cron), which removes the copies
   and twins on its own code's dates itself before its stock UPDATE, so it no
   longer depends on the sweep having run. Imports never create either shape,
   and the sweep below removes rows stored before that rule existed. */
const unmappedKey = (alias) => `UPPER(BTRIM(COALESCE(${alias ? `${alias}.` : ''}_branch_code,'')))`;

/** Dates holding unmapped rows, read OUTSIDE the capacity gate. Imports write
 * only today, so a caller that also needs today's rows adds today itself. */
const unmappedStockDates = async (db) => (await db.query(
    `SELECT DISTINCT to_char(snapshot_date,'YYYY-MM-DD') AS snapshot_date
       FROM inventory.stock_snapshots WHERE _branch_id IS NULL`)).rows.map((row) => row.snapshot_date);

/** Delete unmapped copies (MIN(id) stays) and unmapped twins (the linked row
 * stays) on the given dates. The caller holds the capacity gate in its
 * transaction. `dates` bounds both scans: the unique index leads with
 * snapshot_date. HISTORICAL resolution: core.branches, active or not, because
 * both linkers resolve a code regardless of the active flag. */
export const removeUnmappedStockDuplicatesTx = async (client, { dates } = {}) => {
    if (!Array.isArray(dates) || !dates.length) return { copies: 0, twins: 0 };
    const copies = await client.query(`
        DELETE FROM inventory.stock_snapshots ss
         USING (SELECT id, ROW_NUMBER() OVER (
                    PARTITION BY snapshot_date, _tag_id, ${unmappedKey('')} ORDER BY id) AS copy
                  FROM inventory.stock_snapshots
                 WHERE _branch_id IS NULL AND snapshot_date = ANY($1::date[])) dup
         WHERE ss.id = dup.id AND dup.copy > 1
    `, [dates]);
    const twins = await client.query(`
        DELETE FROM inventory.stock_snapshots n
         WHERE n._branch_id IS NULL AND n.snapshot_date = ANY($1::date[])
           AND EXISTS (SELECT 1 FROM core.branches b
                         JOIN inventory.stock_snapshots l ON l._branch_id = b.id
                          AND l.snapshot_date = n.snapshot_date AND l._tag_id = n._tag_id
                        WHERE UPPER(BTRIM(b.code)) = ${unmappedKey('n')})
    `, [dates]);
    return { copies: copies.rowCount, twins: twins.rowCount };
};

/** Whole-table sweep, run by the stock cron at boot and before each 00:00
 * run (so ahead of the 01:00 branch relink). Clears copies and twins stored
 * before W2-01 so a showroom registration can link its code. */
export const sweepUnmappedStockDuplicates = async () => {
    const dates = await unmappedStockDates(pool);
    if (!dates.length) return { dates: 0, copies: 0, twins: 0, removed: 0 };
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const removed = await removeUnmappedStockDuplicatesTx(client, { dates });
        await client.query('COMMIT');
        return { dates: dates.length, ...removed, removed: removed.copies + removed.twins };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
};

export const readStockPublicationCeilingTx=async(client,date,ids)=>{
    const {rows}=await client.query(`SELECT COALESCE(MAX(id),0)::text AS ceiling FROM audit.stock_order_events
        WHERE event_type='capacity_stock_source_published' AND after_state->>'snapshot_date'=$1
        AND after_state->>'branch_id'=ANY($2::text[])`,[date,ids.map(String)]);
    return rows[0]?.ceiling || '0';
};

/** Queue today's repair work for trading roster branches. ROSTER read:
 * production core.v_active_branches has no is_active filter. */
const queueStockHealTx = (client,date,ids,reason) => client.query(`INSERT INTO inventory.branch_heal_queue (snapshot_date,_branch_id,_branch_code,last_error)
        SELECT $1::date,b.id,b.code,$3 FROM core.v_active_branches b
        WHERE b.id=ANY($2::int[]) AND b.is_active=TRUE AND b.active_since IS NOT NULL AND b.active_since<=$1::date
        ON CONFLICT (snapshot_date,_branch_id) DO UPDATE SET last_error=EXCLUDED.last_error,
          _branch_code=EXCLUDED._branch_code,
          next_attempt_at=CASE WHEN inventory.branch_heal_queue.status='healed' THEN NOW() ELSE inventory.branch_heal_queue.next_attempt_at END,
          attempt_count=CASE WHEN inventory.branch_heal_queue.status='healed' THEN 0 ELSE inventory.branch_heal_queue.attempt_count END,
          healed_at=NULL,healed_rows=NULL,
          status=CASE WHEN inventory.branch_heal_queue.status='healed' THEN 'pending' ELSE inventory.branch_heal_queue.status END`,[date,ids,reason]);

/* The branch's latest source event for the date is an interim publication
   (OQ-08). Same event filter and order as readStockSnapshotProofTx, so the
   partial idx_stock_source_snapshot index serves it. */
const interimHeldSql = (branchId, date, contract) => `EXISTS (SELECT 1 FROM (SELECT e.event_type,e.after_state->>'coverage_contract' AS contract
        FROM audit.stock_order_events e
        WHERE e.event_type IN ('capacity_stock_source_published','capacity_stock_source_unverified')
          AND e.after_state->>'snapshot_date'=${date} AND e.after_state->>'branch_id'=${branchId}::text
        ORDER BY e.id DESC LIMIT 1) latest
        WHERE latest.event_type='capacity_stock_source_published' AND latest.contract=${contract})`;

/** Branches (of `ids`) whose interim completeness from an earlier fetch on
 * `date` still stands: their latest source event is an interim publication. */
export const readInterimHeldTx = async (client, date, ids) => {
    if (!Array.isArray(ids) || !ids.length) return [];
    const { rows } = await client.query(`SELECT b.id FROM unnest($1::int[]) AS b(id)
        WHERE ${interimHeldSql('b.id', '$2::text', '$3::text')} ORDER BY b.id`, [ids, date, INTERIM_STOCK_CONTRACT]);
    return rows.map((row) => Number(row.id));
};

/** `details` is merged into the unverified event's after_state; it can never
 * replace the branch, date or completeness keys. With keepInterim, a branch
 * whose latest proof for the date is interim is left alone: under OQ-08 a
 * later failed or omitting fetch does not undo a fetch that succeeded today
 * with rows. A verified manifest proof is revoked as before. `queueReason`
 * (default `reason`) is the heal-queue text; the event keeps `reason`. */
export const invalidateStockSourceTx = async (client,today,ids,{source='manual',reason='Stock source completeness was not verified.',queueReason=reason,publishedCeiling=null,details=null,keepInterim=false}={}) => {
    await lockCapacityTx(client);
    // ROSTER read: production core.v_active_branches has no is_active filter.
    const eligible=await client.query(`SELECT id,code FROM core.v_active_branches b WHERE id=ANY($1::int[])
        AND is_active=TRUE AND active_since IS NOT NULL AND active_since<=$2::date
        AND ($3::bigint IS NULL OR NOT EXISTS(SELECT 1 FROM audit.stock_order_events e
            WHERE e.event_type='capacity_stock_source_published' AND e.after_state->>'snapshot_date'=$2::text
            AND e.after_state->>'branch_id'=b.id::text AND e.id>$3::bigint))
        AND NOT ($4::boolean AND ${interimHeldSql('b.id', '$2::text', '$5::text')})`,[ids,today,publishedCeiling,keepInterim,INTERIM_STOCK_CONTRACT]);
    ids=eligible.rows.map(branch=>Number(branch.id));
    if(!ids.length)return [];
    await client.query(`UPDATE inventory.order_capacity_scopes SET stock_state='incomplete',updated_at=NOW()
        WHERE branch_id=ANY($1::int[]) AND (stock_snapshot_date IS NULL OR stock_snapshot_date<=$2::date)`,[ids,today]);
    await queueStockHealTx(client,today,ids,queueReason);
    await client.query(`INSERT INTO audit.stock_order_events(event_type,actor_type,reason,after_state)
        SELECT 'capacity_stock_source_unverified','system',$3,COALESCE($5::jsonb,'{}'::jsonb)||jsonb_build_object('branch_id',b.id,'snapshot_date',$1::text,
            'complete',FALSE,'attempt_source',$4::text,'attempted_at',NOW())
        FROM core.v_active_branches b WHERE b.id=ANY($2::int[]) AND b.is_active=TRUE
        AND b.active_since IS NOT NULL AND b.active_since<=$1::date`,[today,ids,reason,source,details==null?null:JSON.stringify(details)]);
    return ids;
};

/** Called for a failed actual source attempt, with its captured date/roster.
 * Never revokes another date merely because the caller runs after midnight.
 * An interim proof from an earlier successful fetch that day is retained
 * (OQ-08) and listed as retained_branch_ids. */
export const recordStockSourceFailure = async ({date,branchIds,source,reason,publishedCeiling=null,revoke=true}) => {
    stockDate(date);
    if(!Array.isArray(branchIds)||branchIds.some(id=>!Number.isSafeInteger(id)||id<=0))throw new Error('Attempted stock roster is required.');
    const client=await pool.connect();
    try {
        await client.query('BEGIN');await lockCapacityTx(client);
        const retained=revoke?await readInterimHeldTx(client,date,branchIds):[];
        const ids=revoke?await invalidateStockSourceTx(client,date,branchIds,{source,reason,publishedCeiling,keepInterim:true}):[];
        await client.query(`INSERT INTO inventory.sync_log(target_date,sync_kind,source,sp_rows,inserted,status,error,finished_at)
            VALUES ($1,'day',$2,0,0,'failed',$3,NOW())`,[date,source,JSON.stringify({code:'STOCK_SOURCE_FAILED',attempted_branch_ids:branchIds,branch_ids:ids,revoked_branch_ids:ids,reason,
                ...(retained.length?{retained_branch_ids:retained}:{})})]);
        await client.query('COMMIT');return {branchIds:ids,retainedBranchIds:retained};
    }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}finally{client.release();}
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
 *   4. Persists incomplete source reasons and repair work under the same gate.
 *   5. Finalizes the run status inside the transaction. Failure to persist that
 *      status rolls back stock/proof writes; rollback logs report zero inserts.
 *   6. Isolates proof per branch. Every branch is decided before any DELETE:
 *      a manifest that fails validation (category mapping, date, branch code,
 *      version order), an interim candidate with an unmapped category, and a
 *      presented manifest that failed inspection are all demoted there; a
 *      publication failure rolls back to its own savepoint. None throws: rows
 *      are stored under the same-day rule (or, for an older version,
 *      withheld), the branch is unverified with its code, and sync_log is
 *      failed with STOCK_PROOF_REJECTED. Unmapped source codes are stored once
 *      per (date, tag, code) and reported as STOCK_BRANCH_CODE_UNMAPPED.
 *   7. Applies the OQ-08 rules above: the latest fetch replaces each returned
 *      showroom's rows for today (and trims each returned unmapped code to
 *      this fetch's tags), and a returned showroom without a manifest is
 *      published as interim completeness (STOCK_COMPLETENESS_INTERIM), dated
 *      from `sourceStartedAt` when the caller supplies it.
 *
 * @param {Array<object>}     rows    MSSQL recordset.
 * @param {object}            opts
 * @param {'manual'|'cron'}   opts.source
 * @param {Date|string}       [opts.sourceStartedAt]  when the source attempt
 *        began; the interim proof's as_of (see interimWatermark).
 */
export const saveStockSnapshot = async (rows, { source = 'manual', capacityCoverage = [], coverageDiagnostics = [], snapshotDate=todayLocalYMD(), attemptedBranchIds,publishedCeiling=null,sourceStartedAt=null } = {}) => {
    const startedAt = Date.now();
    const receivedAt = new Date(startedAt);
    const today     = ymdIn(receivedAt);
    if(snapshotDate!==today)throw new Error('Stock source attempt crossed the snapshot date. Retry the current source.');
    // The interim proof's as_of: when the source attempt began, else when its rows reached storage.
    const interimAsOf = interimWatermark(sourceStartedAt, receivedAt, today);

    if (!Array.isArray(rows) || (rows.length === 0 && capacityCoverage.length === 0)) {
        let missingIds=[],retainedIds=[];
        {
            const client=await pool.connect();
            try {
                await client.query('BEGIN');await lockCapacityTx(client);
                const roster=await readStockProofRosterTx(client);
                const attemptedIds=roster.filter(branch=>branch.activeSince && branch.activeSince<=today
                    && (!attemptedBranchIds || attemptedBranchIds.includes(branch.id))).map(branch=>branch.id);
                // No showroom returned rows: an earlier interim fetch today still stands (OQ-08).
                retainedIds=await readInterimHeldTx(client,today,attemptedIds);
                missingIds=attemptedIds.filter(id=>!retainedIds.includes(id));
                await invalidateStockSourceTx(client,today,attemptedIds,{source,publishedCeiling,keepInterim:true,reason:'Empty stock result has no complete source manifest.'});
                await client.query(`INSERT INTO inventory.sync_log (target_date,sync_kind,source,sp_rows,inserted,status,error,finished_at)
                    VALUES ($1,'day',$2,0,0,'failed',$3,NOW())`,[today,source,JSON.stringify({code:'STOCK_BRANCHES_MISSING',branch_ids:missingIds,
                        ...(retainedIds.length?{retained_branch_ids:retainedIds}:{})})]);
                await client.query('COMMIT');
            }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
        }
        return { inserted: 0, skipped: 0, total: 0, source, durationMs: 0, missingBranchIds: missingIds, retainedBranchIds: retainedIds,
            publishedBranchIds: [], interimBranchIds: [], proofFailures: [] };
    }

    const explicit=capacityCoverage[0];
    const origCols  = rows.length?Object.keys(rows[0]):[explicit.tag_column,explicit.branch_column,explicit.category_column];
    const tagCol    = explicit?.tag_column || findCol(origCols, TAG_ID_RE);
    const branchCol = explicit?.branch_column || findCol(origCols, BRANCH_RE);
    const catCol    = explicit?.category_column || findCol(origCols, CATEGORY_RE);

    if (!tagCol) {
        const msg = 'No tag-id column found in SP recordset — cannot dedup.';
        await recordRun({ today, source, total: rows.length, inserted: 0, skipped: 0,
                          duration: Date.now() - startedAt, error: msg });
        throw Object.assign(new Error(msg),{code:'STOCK_TAG_COLUMN_MISSING'});
    }

    // Build map: original SP col → safe PG col (preserve case, sanitise).
    // Drop names that sanitise to nothing.
    const nameMap = {};
    for (const c of origCols) {
        const s = safeIdent(c);
        if (s) nameMap[c] = s;
    }
    if(new Set(Object.values(nameMap)).size!==Object.keys(nameMap).length) throw Object.assign(new Error('Stock source column names collide after normalization.'),{code:'STOCK_COLUMN_NAMES_COLLIDE'});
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
    const {rows:catRows}=await pool.query(`SELECT UPPER(category_name) AS name_uc, main_category FROM categories WHERE is_active = TRUE`);
    const mainByCat    = new Map(catRows.map((r) => [r.name_uc, r.main_category]));
    const sourceCode   = (value) => String(value ?? '').trim().toUpperCase();
    let driftWarning=null;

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
    const startRes = await pool.query(
            `INSERT INTO inventory.sync_log
                 (target_date, sync_kind, source, sp_rows, status)
             VALUES ($1, 'day', $2, $3, 'running')
             RETURNING id`,
            [today, source, rows.length],
        );
    const logId=startRes.rows[0]?.id;
    if(logId==null)throw new Error('Stock source run audit was not created.');

    // Rows are normalised once and every showroom is decided before
    // any DELETE. Inserts run in chunks inside ONE transaction. Summary rows
    // (Total / Grand Total) are dropped. branch_day_sync is refreshed in the
    // same TX so the completeness snapshot can never diverge from the stock
    // rows actually committed.
    let inserted   = 0;
    let filtered   = 0;
    let normalised = 0;        // rows that survived summary-filter and were attempted
    let superseded = 0;        // rows withheld because a newer source (verified or interim) owns that branch today
    const CHUNK    = 200;
    const UNMAPPED_CHUNK = 1000;
    let outcome    = null;

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const branchRows=await readStockProofRosterTx(client);
        const branchByCode=new Map(branchRows.map(branch=>[sourceCode(branch.code),branch.id]));
        const attempted=branchRows.filter(branch=>branch.activeSince && branch.activeSince<=today
            && (!attemptedBranchIds || attemptedBranchIds.includes(branch.id)));
        const attemptedById=new Map(attempted.map(branch=>[branch.id,branch]));

        const prepared=[];
        for (const row of rows) {
            if (isSummaryRow(row, tagCol, catCol)) { filtered += 1; continue; }
            const tagId = String(row[tagCol]).trim().slice(0, 120);
            if (!tagId) { filtered += 1; continue; }
            const branch = branchCol ? toShort(row[branchCol], 120) : null;
            const cat    = catCol    ? toShort(row[catCol],    120) : null;
            prepared.push({ row, tagId, branch, cat, code: sourceCode(branch),
                branchId: branch ? branchByCode.get(sourceCode(branch)) ?? null : null });
        }

        // Distinct tags per registered showroom in this fetch (the same-day rule's unit).
        const tagsByBranch=new Map();
        for (const item of prepared) {
            if (item.branchId == null) continue;
            if (!tagsByBranch.has(item.branchId)) tagsByBranch.set(item.branchId,new Set());
            tagsByBranch.get(item.branchId).add(item.tagId);
        }
        const returned=id=>Boolean(tagsByBranch.get(id)?.size);
        const unmappedCategoryRows=branch=>prepared.filter(item=>item.code===sourceCode(branch.code)
            && (!catCol || !mainByCat.has(String(item.row[catCol] ?? '').trim().toUpperCase())));
        const categoryDetails=unmapped=>({rows:unmapped.length,categories:[...new Set(unmapped.map(item=>item.cat ?? ''))].slice(0,20)});
        // A source version older than the branch's current proof must never replace it.
        const olderThanCurrentProof=async(branch,asOf)=>{
            const prior=await client.query('SELECT stock_as_of,stock_source_reference FROM inventory.order_capacity_scopes WHERE branch_id=$1 ORDER BY id FOR UPDATE',[branch.id]);
            const latest=await client.query(`SELECT after_state->>'as_of' AS as_of FROM audit.stock_order_events
                WHERE event_type='capacity_stock_source_published' AND after_state->>'branch_id'=$1 AND after_state->>'snapshot_date'=$2
                ORDER BY id DESC LIMIT 1`,[String(branch.id),today]);
            return prior.rows.some(scope=>scope.stock_as_of&&new Date(scope.stock_as_of).getTime()>asOf)
                || latest.rows.some(event=>Date.parse(event.as_of)>asOf);
        };

        /* One decision per showroom, made before any DELETE:
             certified  a valid manifest: its rows replace today's branch snapshot, then it
                        is published as verified;
             interim    no manifest presented and rows in this fetch: its rows replace
                        today's branch snapshot, then it is published as interim (OQ-08);
             demoted    rows in this fetch still replace the branch's rows (same-day rule),
                        and its proof is revoked with the code;
             skipped    a newer source already owns that branch today, so these older
                        rows are withheld and that newer proof is never revoked;
             omitted    no rows in this fetch: earlier rows stay; an earlier interim
                        proof stands, otherwise the branch is revoked and queued.
           A branch the fetch returned rows for with a failed decision has rows
           'replaced'; one it did not return keeps its rows ('kept'). */
        const proofFailures=[], certified=[];
        const failureFor=id=>proofFailures.find(failure=>failure.branch_id===id);
        const reject=(branch,evidence,code,stage,{rows:rowPolicy,revoke=true,details=null}={})=>{
            const branchId=branch?.id ?? (Number.isSafeInteger(Number(evidence?.branch_id))?Number(evidence.branch_id):null);
            const failure={branch_id:branchId,
                branch_code:branch?.code ?? (evidence?.branch_code==null?null:String(evidence.branch_code)),
                code,stage,rows:rowPolicy ?? (returned(branchId)?'replaced':'kept'),revoke,revoked:false,...(details?{details}:{})};
            proofFailures.push(failure);
            return failure;
        };
        const manifestsPerBranch=new Map();
        for (const evidence of capacityCoverage) manifestsPerBranch.set(Number(evidence?.branch_id),(manifestsPerBranch.get(Number(evidence?.branch_id))||0)+1);
        for (const evidence of capacityCoverage) {
            const branch=attemptedById.get(Number(evidence?.branch_id));
            if (!branch) { reject(null,evidence,'BRANCH_NOT_TRADING','validation',{revoke:false}); continue; }
            if (manifestsPerBranch.get(branch.id)>1) { if (!failureFor(branch.id)) reject(branch,evidence,'SOURCE_MANIFEST_AMBIGUOUS','validation'); continue; }
            if (String(evidence.snapshot_date ?? '')!==today) { reject(branch,evidence,'SOURCE_EVIDENCE_DATE_MISMATCH','validation'); continue; }
            if (sourceCode(evidence.branch_code)!==sourceCode(branch.code)) { reject(branch,evidence,'SOURCE_BRANCH_MISMATCH','validation'); continue; }
            const asOf=Date.parse(evidence.as_of);
            if (!Number.isFinite(asOf)) { reject(branch,evidence,'SOURCE_EVIDENCE_REQUIRED','validation'); continue; }
            const unmapped=unmappedCategoryRows(branch);
            if (unmapped.length) { reject(branch,evidence,'STOCK_CATEGORY_UNMAPPED','validation',{details:categoryDetails(unmapped)}); continue; }
            if (await olderThanCurrentProof(branch,asOf)) {
                reject(branch,evidence,'SOURCE_VERSION_OUT_OF_ORDER','validation',{rows:'skipped',revoke:false});
                continue;
            }
            certified.push({evidence,branch});
        }

        /* A branch without a valid manifest that a newer attempt published
           after this attempt began is superseded: only that branch's older
           rows are withheld. Every other branch still stores its rows. */
        const certifiedIds=new Set(certified.map(({branch})=>branch.id));
        const uncertified=attempted.filter(branch=>!certifiedIds.has(branch.id) && failureFor(branch.id)?.rows!=='skipped');
        if (publishedCeiling!=null && uncertified.length) {
            const advanced=await client.query(`SELECT DISTINCT after_state->>'branch_id' AS branch_id FROM audit.stock_order_events
                WHERE event_type='capacity_stock_source_published' AND after_state->>'snapshot_date'=$1
                AND after_state->>'branch_id'=ANY($2::text[]) AND id>$3::bigint`,
            [today,uncertified.map(branch=>String(branch.id)),publishedCeiling]);
            for (const row of advanced.rows) {
                const branch=attemptedById.get(Number(row.branch_id)),failure=failureFor(branch.id);
                if (failure) Object.assign(failure,{rows:'skipped',revoke:false,superseded:true});
                else reject(branch,null,'SOURCE_VERSION_OUT_OF_ORDER','superseded',{rows:'skipped',revoke:false});
            }
        }

        /* OQ-08 interim completeness: an attempted showroom that presented no
           manifest and whose own rows are in this fetch. The fetch succeeded
           for it today with rows, so after its rows replace today's snapshot
           it is published with the interim contract. Exact category mappings
           are required, exactly as for a manifest. A presented manifest that
           failed inspection is evidence against completeness: never interim. */
        const interim=[];
        for (const branch of uncertified) {
            if (failureFor(branch.id) || !returned(branch.id)) continue;
            const diagnostic=coverageDiagnostics.find(entry=>Number(entry?.branch_id)===branch.id);
            if (diagnostic?.state==='unverified' && diagnostic.reason && diagnostic.reason!=='SOURCE_MANIFEST_MISSING') {
                reject(branch,null,String(diagnostic.reason),'source_manifest');
                continue;
            }
            const unmapped=unmappedCategoryRows(branch);
            if (unmapped.length) { reject(branch,null,'STOCK_CATEGORY_UNMAPPED','validation',{details:categoryDetails(unmapped)}); continue; }
            if (await olderThanCurrentProof(branch,interimAsOf.getTime())) {
                reject(branch,null,'SOURCE_VERSION_OUT_OF_ORDER','validation',{rows:'skipped',revoke:false});
                continue;
            }
            interim.push({branch,tags:tagsByBranch.get(branch.id).size});
        }
        const skippedIds=new Set(proofFailures.filter(failure=>failure.rows==='skipped').map(failure=>failure.branch_id));

        /* Same-day rule (OQ-08): the latest fetch replaces today's rows of every
           registered showroom it returned rows for, and of every certified
           manifest branch (a complete-zero manifest empties its branch). */
        const replaceIds=new Set(certified.map(({branch})=>branch.id));
        for (const id of tagsByBranch.keys()) if (!skippedIds.has(id)) replaceIds.add(id);
        const replacedBranchIds=[];
        let replacedRows=0;
        for (const id of [...replaceIds].sort((a,b)=>a-b)) {
            const removed=await client.query('DELETE FROM inventory.stock_snapshots WHERE _branch_id=$1 AND snapshot_date=$2::date',[id,today]);
            replacedBranchIds.push(id);
            replacedRows+=Number(removed?.rowCount) || 0;
        }

        const mappedItems=[], unmappedItems=[], unmappedStats=new Map();
        for (const item of prepared) {
            if (item.branchId != null && skippedIds.has(item.branchId)) { superseded += 1; continue; }
            normalised += 1;
            if (item.branchId != null) { mappedItems.push(item); continue; }
            unmappedItems.push(item);
            const stat = unmappedStats.get(item.code) || { rows: 0, tags: new Set(), inserted: 0 };
            stat.rows += 1; stat.tags.add(item.tagId); unmappedStats.set(item.code, stat);
        }
        // Parameters are built one chunk at a time, so the ~70 s all-showroom
        // recordset is never copied into a second full-size array.
        const rowParamsOf = (item) => {
            // main_category: exact category-name match first, then keyword fallback.
            const mainCat = item.cat ? (mainByCat.get(item.cat.toUpperCase()) ?? fuzzyMain(item.cat)) : null;
            const rowParams = [today, source, item.tagId, item.branch, item.branchId, item.cat, mainCat];
            for (const oc of validOrigCols) rowParams.push(coerceValue(item.row[oc], types[nameMap[oc]]));
            return rowParams;
        };

        for (let start = 0; start < mappedItems.length; start += CHUNK) {
            const values = [];
            const params = [];
            for (const item of mappedItems.slice(start, start + CHUNK)) {
                const rowParams = rowParamsOf(item);
                const offset = params.length;
                values.push(`(${Array.from({ length: PER_ROW }, (_, i) => `$${offset + i + 1}`).join(', ')})`);
                params.push(...rowParams);
            }
            const result = await client.query(
                `INSERT INTO stock_snapshots (${colList})
                 VALUES ${values.join(', ')}
                 ON CONFLICT (snapshot_date, _tag_id, _branch_id) DO NOTHING`,
                params,
            );
            inserted += result.rowCount;
        }

        /* Same-day rule for rows outside the roster, per source code: a code
           this fetch returned keeps only the tags this fetch returned for it,
           so a tag sold or moved since an earlier fetch no longer lingers
           under that code. A tag in both fetches keeps its stored row, so the
           insert below still reports only new rows. A code this fetch did not
           return keeps its rows, like an omitted showroom. A fetch already
           found older than a newer source (a withheld showroom) trims nothing. */
        let unmappedRowsRemoved = 0;
        if (unmappedStats.size && !skippedIds.size) {
            const returnedTags = [...unmappedStats.entries()].flatMap(([code, stat]) => [...stat.tags].map((tag) => ({ code, tag })));
            const removed = await client.query(
                `DELETE FROM inventory.stock_snapshots u
                  WHERE u.snapshot_date = $1::date AND u._branch_id IS NULL AND ${unmappedKey('u')} = ANY($2::text[])
                    AND NOT EXISTS (SELECT 1 FROM json_to_recordset($3::json) AS f(code text, tag text)
                                     WHERE f.code = ${unmappedKey('u')} AND f.tag = u._tag_id)`,
                [today, [...unmappedStats.keys()], JSON.stringify(returnedTags)],
            );
            unmappedRowsRemoved = Number(removed?.rowCount) || 0;
        }

        /* A NULL _branch_id never conflicts under the unique key, so every
           re-fetch would duplicate these rows. Each (date, tag, source code)
           is inserted only when absent, and never as a twin of a tag that a
           registered branch with that code already holds today (HISTORICAL
           resolution: core.branches, active or not). json_populate_recordset
           types the values by the table's own columns. */
        for (let start = 0; start < unmappedItems.length; start += UNMAPPED_CHUNK) {
            const records = unmappedItems.slice(start, start + UNMAPPED_CHUNK).map((item) => {
                const rowParams = rowParamsOf(item);
                return Object.fromEntries(insertCols.map((column, index) => [column, rowParams[index]]));
            });
            const result = await client.query(
                `INSERT INTO stock_snapshots (${colList})
                 SELECT ${insertCols.map((column) => `r."${column}"`).join(', ')}
                   FROM (SELECT DISTINCT ON (incoming._tag_id, ${unmappedKey('incoming')}) incoming.*
                           FROM json_populate_recordset(NULL::inventory.stock_snapshots, $2::json) WITH ORDINALITY AS incoming
                          ORDER BY incoming._tag_id, ${unmappedKey('incoming')}, incoming.ordinality) r
                  WHERE NOT EXISTS (SELECT 1 FROM inventory.stock_snapshots x
                         WHERE x.snapshot_date = $1::date AND x._tag_id = r._tag_id
                           AND x._branch_id IS NULL AND ${unmappedKey('x')} = ${unmappedKey('r')})
                    AND NOT EXISTS (SELECT 1 FROM core.branches b
                         JOIN inventory.stock_snapshots l ON l._branch_id = b.id
                          AND l.snapshot_date = $1::date AND l._tag_id = r._tag_id
                         WHERE UPPER(BTRIM(b.code)) = ${unmappedKey('r')})
                 RETURNING ${unmappedKey('')} AS source_code`,
                [today, JSON.stringify(records)],
            );
            inserted += result.rowCount;
            for (const row of result.rows) {
                const stat = unmappedStats.get(row.source_code);
                if (stat) stat.inserted += 1;
            }
        }
        /* Today's older unmapped rows: copies stored before this rule, and twins
           left when a code joined the roster after this morning's fetch stored
           it unmapped. The linked rows written above stay. */
        const todayDuplicates = await removeUnmappedStockDuplicatesTx(client, { dates: [today] });
        const unmappedDuplicatesRemoved = todayDuplicates.copies + todayDuplicates.twins;
        const unmappedBranchCodes = [...unmappedStats.entries()].sort(([a], [b]) => a.localeCompare(b))
            .map(([code, stat]) => ({ code: code || null, rows: stat.rows, tags: stat.tags.size, inserted: stat.inserted }));
        if (unmappedBranchCodes.length) {
            await writeStockOrderEventTx(client, { event: 'stock_source_branch_unmapped', reason: 'STOCK_BRANCH_CODE_UNMAPPED',
                after: { snapshot_date: today, source, codes: unmappedBranchCodes } });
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
                   MAX(_branch_code),
                   COUNT(*)::int               AS rows_count,
                   COUNT(DISTINCT _tag_id)::int AS distinct_tags,
                   NOW()                       AS last_sync_at,
                   $2                          AS last_source
              FROM inventory.stock_snapshots
             WHERE snapshot_date = $1
               AND _branch_id IS NOT NULL
             GROUP BY snapshot_date, _branch_id
        `, [today, source]);

        /* Compare the persisted snapshot to the proof. A verified proof comes
           only from a source-owned manifest; an interim proof (OQ-08) states
           exactly what this fetch returned for the showroom, under its own
           contract and an interim source reference, valid to the end of today.
           Each publication runs in its own savepoint: a capacity failure rolls
           back only that branch's proof and its rows stay committed. SQL or
           connection errors still abort the whole import. */
        const interimEvidence=({branch,tags})=>({coverage_contract:INTERIM_STOCK_CONTRACT,branch_id:branch.id,branch_code:branch.code,
            snapshot_date:today,complete:true,expected_distinct_tags:tags,
            source_reference:`${INTERIM_STOCK_REFERENCE_PREFIX}${today}:${branch.code}:sync-${logId}`,
            as_of:interimAsOf.toISOString(),valid_until:stockDayEnd(today).toISOString(),
            tag_column:tagCol,branch_column:branchCol,category_column:catCol});
        const publications=[...certified.map(({evidence,branch})=>({evidence,branch,kind:'verified'})),
            ...interim.map(entry=>({evidence:interimEvidence(entry),branch:entry.branch,kind:'interim'}))];
        const publishedIds=[], interimIds=[], measurementIds=[];
        // GAP-01: what the import reflected per branch, for the run summary.
        const receiptReflections=[];
        for (const {evidence,branch,kind} of publications) {
            await client.query('SAVEPOINT capacity_publish');
            try {
                const published=await publishCapacitySnapshotTx(client, evidence);
                await client.query('RELEASE SAVEPOINT capacity_publish');
                if (published?.published===false) {
                    // Measured scopes published; the branch proof was withheld by the publication itself.
                    reject(branch,evidence,'STOCK_MEASUREMENT_INVALID','publication',{rows:'replaced',revoke:false,
                        details:{scope_failures:published.scope_failures}});
                    measurementIds.push(branch.id);
                } else {
                    publishedIds.push(branch.id);
                    if (kind==='interim') interimIds.push(branch.id);
                    /* Fresh proof for this branch is exactly the evidence a
                       receipt waiting for stock proof was waiting for, so the
                       import reflects it now instead of leaving the pieces
                       counted twice (as shelf stock AND as still on order)
                       until someone at head office presses a button.

                       Nothing it raises is rethrown. capacity_publish has
                       already been RELEASEd on the line above, so an error
                       reaching the catch below would hit
                       `ROLLBACK TO SAVEPOINT capacity_publish` and fail with
                       3B001 (savepoint does not exist) from inside the handler
                       - and that raise would abort the whole import, taking the
                       day's stock rows with it. The source is today-only and a
                       lost day can never be fetched again, so no reflection may
                       ever cost the import its rows.
                       reflectVerifiedReceiptsForBranchTx is written never to
                       throw and owns a savepoint per receipt plus one around
                       its read; this catch is the second lock on the same door
                       and adds no statement of its own. A database without the
                       receipt tables reflects nothing. */
                    let reflection;
                    try {
                        reflection=await reflectVerifiedReceiptsForBranchTx(client,{branchId:branch.id});
                    } catch (reflectionError) {
                        reflection={branch_id:branch.id,attempted:0,reconciled:0,pending:0,reflected_pcs:0,
                            failures:[{receipt_id:null,order_id:null,code:reflectionError?.code||'RECEIPT_REFLECTION_FAILED'}]};
                    }
                    if (reflection.attempted||reflection.failures.length) receiptReflections.push(reflection);
                }
            } catch (error) {
                if (!(error && error.status && error.code)) throw error;
                await client.query('ROLLBACK TO SAVEPOINT capacity_publish');
                await client.query('RELEASE SAVEPOINT capacity_publish');
                reject(branch,evidence,error.code,'publication',{rows:'replaced',
                    // An older source must never revoke the newer proof that rejected it.
                    revoke:error.code!=='SOURCE_VERSION_OUT_OF_ORDER',
                    details:error.details && Object.keys(error.details).length ? error.details : null});
            }
        }

        /* Omitted showrooms: the fetch returned no rows for them. One whose
           latest proof today is interim keeps it (its fetch already succeeded
           today with rows); any other is revoked and queued for heal. */
        const revokedIds=[];
        const omitted=uncertified.filter(branch=>!failureFor(branch.id) && !returned(branch.id));
        const retainedIds=await readInterimHeldTx(client,today,omitted.map(branch=>branch.id));
        const unfetched=omitted.filter(branch=>!retainedIds.includes(branch.id));
        if (unfetched.length) revokedIds.push(...await invalidateStockSourceTx(client,today,unfetched.map(branch=>branch.id),
            {source,publishedCeiling,reason:NOT_FETCHED_REASON,details:{code:'STOCK_BRANCH_NOT_FETCHED'}}));
        for (const failure of proofFailures) {
            if (!failure.revoke || !attemptedById.has(failure.branch_id)) continue;
            const revoked=await invalidateStockSourceTx(client,today,[failure.branch_id],{source,publishedCeiling,reason:failure.code,
                queueReason:failureQueueReason(failure),
                details:{code:failure.code,stage:failure.stage,...(failure.details?{details:failure.details}:{})}});
            failure.revoked=revoked.includes(failure.branch_id);
            revokedIds.push(...revoked);
        }
        if (measurementIds.length) await queueStockHealTx(client,today,measurementIds,'STOCK_MEASUREMENT_INVALID');

        const missingIds=attempted.filter(branch=>!publishedIds.includes(branch.id) && !retainedIds.includes(branch.id)).map(branch=>branch.id);
        const rejected=proofFailures.map(({revoke,...failure})=>failure);
        const diagnostics=coverageDiagnostics.map(entry=>{
            const id=Number(entry?.branch_id);
            const failure=rejected.find(item=>item.branch_id!=null && item.branch_id===id);
            if (failure) return {...entry,state:'unverified',reason:failure.code,stage:failure.stage};
            return interimIds.includes(id)?{...entry,state:'interim',reason:null,certification:'interim'}:entry;
        });
        const warnings=[];
        if (rejected.length) warnings.push('STOCK_PROOF_REJECTED');
        if (unfetched.length) warnings.push('STOCK_COVERAGE_UNVERIFIED');
        const partialImport=inserted>0 && normalised>0 && inserted/normalised<0.95;
        if (partialImport) warnings.push('STOCK_IMPORT_PARTIAL');
        if (unmappedBranchCodes.length) warnings.push('STOCK_BRANCH_CODE_UNMAPPED');
        // The audit label of every interim publication: never silently equal to verified.
        if (interimIds.length) warnings.push('STOCK_COMPLETENESS_INTERIM');
        driftWarning=warnings.length?JSON.stringify({code:warnings[0],codes:warnings,branch_ids:missingIds,
            attempted_branch_ids:attempted.map(branch=>branch.id),published_branch_ids:publishedIds,revoked_branch_ids:revokedIds,
            branches:diagnostics.filter(branch=>branch?.state==='unverified'),proof_failures:rejected,unmapped_codes:unmappedBranchCodes,
            ...(interimIds.length?{interim_branch_ids:interimIds,interim_policy:INTERIM_STOCK_POLICY}:{}),
            ...(retainedIds.length?{retained_branch_ids:retainedIds}:{}),
            ...(replacedRows?{replaced_rows:replacedRows}:{}),
            ...(unmappedRowsRemoved?{unmapped_rows_removed:unmappedRowsRemoved}:{}),
            ...(partialImport?{inserted,normalised}:{}),...(superseded?{superseded_rows:superseded}:{}),
            ...(unmappedDuplicatesRemoved?{unmapped_duplicates_removed:unmappedDuplicatesRemoved}:{})}):null;
        await client.query(`UPDATE inventory.sync_log SET finished_at=NOW(),sp_rows=$2,inserted=$3,status=$5,error=$4 WHERE id=$1`,
            [logId,rows.length,inserted,driftWarning,missingIds.length||rejected.length?'failed':'success']);
        await client.query('COMMIT');
        outcome={missingIds,publishedIds,interimIds,retainedIds,replacedBranchIds,replacedRows,revokedIds,rejected,unmappedBranchCodes,unmappedDuplicatesRemoved,unmappedRowsRemoved,warnings,diagnostics,receiptReflections};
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
                [logId, rows.length, 0, err.message],
            ).catch((auditErr) => {
                console.warn('[stock-store] could not close sync_log row on failure:', auditErr.message);
            });
        }
        await recordRun({
            today, source, total: rows.length, inserted:0, skipped:rows.length,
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

    const runId = await recordRun({ today, source, total: rows.length, inserted, skipped,
                                    duration, error: driftWarning });

    /* New stock written → invalidate norm discovery cache so the next
       grid load picks up any new Product / MFG-Type values. */
    try {
        const { invalidateDiscoveryCache } = await import('./norm.service.js');
        invalidateDiscoveryCache();
    } catch { /* norm service not loadable in this context — ignore */ }

    return {
        inserted, skipped, filtered, total: rows.length, source, durationMs: duration, runId, logId,
        normalised, driftWarning, supersededRows: superseded,
        missingBranchIds: outcome.missingIds,
        publishedBranchIds: outcome.publishedIds,
        // OQ-08: showrooms published as interim completeness by this fetch, and
        // omitted showrooms whose interim proof from an earlier fetch stands.
        interimBranchIds: outcome.interimIds,
        retainedBranchIds: outcome.retainedIds,
        // Same-day rule: showrooms whose earlier rows this fetch replaced, and how many rows went.
        replacedBranchIds: outcome.replacedBranchIds,
        replacedRows: outcome.replacedRows,
        revokedBranchIds: outcome.revokedIds,
        /* GAP-01: receipts this import reflected for each published showroom,
           so delivered pieces stop being counted as stock AND as still on
           order without waiting for a head-office button. */
        receiptReflections: outcome.receiptReflections,
        proofFailures: outcome.rejected,
        unmappedBranchCodes: outcome.unmappedBranchCodes,
        unmappedDuplicatesRemoved: outcome.unmappedDuplicatesRemoved,
        // Earlier same-day unmapped rows of a returned source code that this fetch no longer returns.
        unmappedRowsRemoved: outcome.unmappedRowsRemoved,
        warnings: outcome.warnings,
        coverageDiagnostics: outcome.diagnostics,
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
    //     HISTORICAL resolution: joins every registered branch, active or
    //     not, because a past row keeps the branch it was fetched for.
    //     Unmapped copies and twins are removed first under the capacity gate,
    //     so linking a newly registered code cannot hit the unique key. The
    //     dates holding unmapped rows are found before the gate is taken, so
    //     imports and order checks wait only for date-bounded deletes. Only
    //     today can gain unmapped rows meanwhile, and today is always included.
    const unmappedDates = [...new Set([...await unmappedStockDates(pool), todayLocalYMD()])];
    const client = await pool.connect();
    let a, unmappedDuplicates;
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        unmappedDuplicates = await removeUnmappedStockDuplicatesTx(client, { dates: unmappedDates });
        // HISTORICAL: resolves past rows by code against every registered branch; no is_active filter.
        a = await client.query(`
            UPDATE inventory.stock_snapshots ss
               SET _branch_id = b.id
              FROM core.branches b
             WHERE UPPER(b.code) = UPPER(ss._branch_code)
               AND ss._branch_id IS DISTINCT FROM b.id
        `);
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }

    // 2b) Refresh _branch_code from the CURRENT branches.code via _branch_id.
    //     If admin renamed a showroom (CHK → CHK1), this propagates the new
    //     code into historical stock rows so the display stays consistent.
    // HISTORICAL: a renamed code follows its branch, active or not; no is_active filter.
    const a2 = await pool.query(`
        UPDATE inventory.stock_snapshots ss
           SET _branch_code = b.code
          FROM core.branches b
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
        unmappedDuplicatesRemoved: unmappedDuplicates.copies + unmappedDuplicates.twins,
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
