import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { pool } from '../config/db.js';
import { reportingSelection } from './reportingScope.service.js';
import { stockCalendarDay, stockDate, stockText } from './stockReporting.rules.js';
import { readStockSnapshotProofTx } from './stockSnapshotProof.service.js';
export { stockTradingSql } from './stockSnapshotProof.service.js';
import { operationalPagination } from '../utils/pagination.js';

const storage = new AsyncLocalStorage();
export const stockContext = () => storage.getStore();
export const stockReadDb = { query: (...args) => {
    const context = stockContext();
    if (!context) return pool.query(...args);
    const result = context.queryChain.then(() => context.client.query(...args));
    context.queryChain = result.catch(() => {});
    return result;
} };
/** Source exceptions for the requested date, read inside the report snapshot.
 * Same-day duplicate tags stay inside the authorized trading roster. Under
 * owner decision OQ-08 (stockStorage.service.js) each same-day fetch replaces
 * the rows of every showroom it returns, and trims every unmapped source code
 * it returns to that fetch's tags. A moved tag is therefore counted twice
 * only when a later fetch leaves out its old showroom: that showroom keeps
 * its earlier rows and its interim proof until it is fetched again.
 * Unmapped source codes belong to no showroom, so only admin and inventory
 * users receive them; other roles never get the key. */
const UNMAPPED_CODE_ROLES = new Set(['super_admin', 'admin', 'inventory']);

/* Every stock report endpoint pays for these diagnostics: overview, branch and
   vendor lists, category pages and the norm grid. The duplicate-tag scan depends
   only on the date's trading rows, and readStockSnapshotProofTx has already
   fingerprinted exactly those rows per showroom in this snapshot. Fingerprint v2
   keeps _branch_id and _tag_id inside the hash, so an unchanged fingerprint set
   reuses the earlier count, and any changed, added or removed row recomputes it. */
const DUPLICATE_MEMO_LIMIT = 64;
const duplicateMemo = new Map();
const readSameDayDuplicatesTx = async (client, { date, facts }) => {
    // A tag can repeat only across two showrooms.
    if (facts.rows.length < 2) return { tags: 0, byBranch: [] };
    const ids = facts.rows.map(row => Number(row.branch_id)).sort((a, b) => a - b);
    const key = createHash('sha256').update(JSON.stringify([date, facts.rows
        .map(row => [Number(row.branch_id), Number(row.pieces), String(row.fingerprint)])
        .sort((a, b) => a[0] - b[0])])).digest('hex');
    if (duplicateMemo.has(key)) return duplicateMemo.get(key);
    // ROSTER: these ids already passed stockTradingSql (active, open) in this snapshot's facts query.
    // Both diagnostics queries keep one row shape: kind, branch_id, source_code, tags.
    const { rows } = await client.query(`WITH trading AS (
            SELECT ss._tag_id,ss._branch_id FROM inventory.stock_snapshots ss
             WHERE ss.snapshot_date=$1::date AND ss._branch_id=ANY($2::int[])
             GROUP BY ss._tag_id,ss._branch_id),
        repeated AS (SELECT _tag_id FROM trading GROUP BY _tag_id HAVING COUNT(*)>1)
        SELECT 'same_day_duplicate' AS kind,t._branch_id AS branch_id,NULL::text AS source_code,COUNT(*)::int AS tags,
               (SELECT COUNT(*) FROM repeated)::int AS repeated_tags
          FROM trading t JOIN repeated r ON r._tag_id=t._tag_id GROUP BY t._branch_id ORDER BY t._branch_id`, [date, ids]);
    const value = Object.freeze({ tags: Number(rows[0]?.repeated_tags ?? 0),
        byBranch: Object.freeze(rows.map(row => Object.freeze({ branchId: Number(row.branch_id), tags: Number(row.tags) }))) });
    duplicateMemo.set(key, value);
    if (duplicateMemo.size > DUPLICATE_MEMO_LIMIT) duplicateMemo.delete(duplicateMemo.keys().next().value);
    return value;
};

const readStockSourceDiagnosticsTx = async (client, { date, roster, facts, user, columns }) => {
    const codes = new Map(roster.map(branch => [Number(branch.id), branch.code]));
    const duplicates = await readSameDayDuplicatesTx(client, { date, facts });
    const diagnostics = { sameDayDuplicateTags: { tags: duplicates.tags,
        branches: duplicates.byBranch.map(row => ({ branchId: row.branchId, code: codes.get(row.branchId) ?? null, tags: row.tags })) } };
    if (!UNMAPPED_CODE_ROLES.has(user?.role)) return diagnostics;
    // Date-bounded and small. The table is schema-evolved; a missing helper column leaves the code unknown, never an error.
    const sourceCode = columns.has('_branch_code') ? `NULLIF(UPPER(BTRIM(COALESCE(ss._branch_code,''))),'')` : 'NULL::text';
    const { rows } = await client.query(`SELECT 'unmapped_source_code' AS kind,NULL::int AS branch_id,source_code,COUNT(*)::int AS tags
          FROM (SELECT ${sourceCode} AS source_code,ss._tag_id FROM inventory.stock_snapshots ss
                 WHERE ss.snapshot_date=$1::date AND ss._branch_id IS NULL GROUP BY 1,2) unmapped
         GROUP BY source_code ORDER BY source_code`, [date]);
    diagnostics.unmappedSourceCodes = rows.map(row => ({ code: row.source_code ?? null, tags: Number(row.tags) }));
    return diagnostics;
};

export const stockReport = (read) => async (input = {}) => {
    const date = stockDate(input.date);
    const normalized = { ...input, date, q: stockText(input.q), ...operationalPagination(input) };
    if (stockContext()) return read(normalized);
    const client = await pool.connect();
    try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const selection = await reportingSelection(input.user, input.branchCode, input.branchCodes, { client });
        if (input.branchId != null) {
            const id = Number(input.branchId);
            if (!Number.isSafeInteger(id) || id<=0 || !['number','string'].includes(typeof input.branchId)) throw Object.assign(new Error('Choose a valid showroom.'),{status:400});
            selection.selected=selection.selected.filter(branch=>Number(branch.id)===id);
            selection.ids=selection.selected.map(branch=>Number(branch.id));
        }
        const roster = selection.selected.map(branch => ({ ...branch, id: Number(branch.id), activeSince: stockCalendarDay(branch.active_since) }));
        const columnsResult = await client.query(`SELECT column_name FROM information_schema.columns
            WHERE table_schema='inventory' AND table_name='stock_snapshots'`);
        const columns = new Set(columnsResult.rows.map(row => row.column_name));
        const {facts,events,coverage}=await readStockSnapshotProofTx(client,{date,roster});
        Object.assign(coverage, await readStockSourceDiagnosticsTx(client,{date,roster,facts,user:input.user,columns}));
        const branches=coverage.branches;
        const sourceVersion = createHash('sha256').update(JSON.stringify({ date, roster: branches,
            facts: facts.rows.sort((a, b) => Number(a.branch_id) - Number(b.branch_id)), events: events.rows })).digest('hex');
        const context = { client, columns, roster, coverage, sourceVersion, date, queryChain: Promise.resolve() };
        const result = await storage.run(context, () => read(normalized));
        // No observed rows and no complete empty-source proof cannot establish
        // numeric stock totals. Roster counts and pagination remain meaningful.
        if ((!facts.rows.length || result.totals?.pieces === 0) && !coverage.complete) {
            const unknown = value => value && typeof value === 'object'
                ? Array.isArray(value) ? value.map(unknown) : Object.fromEntries(Object.entries(value).map(([key,item]) =>
                    [key, ['pieces','weight','value','pct','avgAge','avgTransit','deadPct','deadWeight','deadPieces','deadValue','vendors','categories','unclassifiedPieces','unknownAgePieces'].includes(key) ? null : unknown(item)])) : value;
            for (const key of ['totals','metrics','age','categories']) if (result[key]) result[key]=unknown(result[key]);
            if (result.grandTotal != null) result.grandTotal=null;
            if (result.grandValue != null) result.grandValue=null;
            if (result.buckets) result.buckets=Object.fromEntries(Object.keys(result.buckets).map(key=>[key,null]));
        }
        await client.query('COMMIT');
        return { ...result, coverage, sourceVersion };
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
};

/** Retain every authorized roster row. An absent category is zero only with a
 * complete branch manifest; otherwise its values are unknown, even if another
 * category happened to return observed rows for that branch. */
export const stockRosterRows = (rows, emptyRow) => {
    const context = stockContext();
    if (!context) return rows;
    const byId = new Map(rows.map(row => [Number(row.branchId), row]));
    return context.coverage.branches.map(branch => {
        const observed = byId.get(branch.branchId);
        const known = branch.coverage && Boolean(observed || branch.complete);
        return { ...(observed || emptyRow(known)), ...branch, pieces: known ? (observed?.pieces ?? 0) : null,
            coverage: known, state: !observed && branch.state === 'unverified' ? 'missing' : branch.state };
    });
};

export const stockEmptyBranch = known => {
    const n = known ? 0 : null;
    const category = unit => ({ weight: n, dead: n, pct: n, unit });
    return { pieces: n, weight: n, value: n, pct: n, deadPieces: n, deadPct: n,
        avgAge: null, avgAgeHo: null, avgTransit: null, freshValue: n, agingValue: n, deadValue: n,
        freshPct: n, agingPct: n, gold: category('g'), diamond: category('ct'), pjws: category('g'), other: category('g'),
        buckets: Object.fromEntries(['normal','monitor','push','clearance','dead'].map(key => [key,{pieces:n,weight:n,value:n,pct:n}])) };
};

export const stockBranchPage = (result, input) => {
    const query = input.q.toLocaleLowerCase();
    const rows = stockRosterRows(result.rows, stockEmptyBranch).filter(row => !query || `${row.code} ${row.name}`.toLocaleLowerCase().includes(query));
    const key = ({ age:'avgAge',age_ho:'avgAgeHo',dead:'deadPieces',weight:'weight' })[input.sortBy] || 'pieces';
    rows.sort((a,b) => a[key] == null && b[key] != null ? 1 : b[key] == null && a[key] != null ? -1
        : Number(b[key] ?? 0)-Number(a[key] ?? 0) || a.code.localeCompare(b.code) || a.branchId-b.branchId);
    return { ...result, total: rows.length, pages: Math.max(1,Math.ceil(rows.length/input.perPage)),
        rows: rows.slice((input.page-1)*input.perPage,input.page*input.perPage) };
};
