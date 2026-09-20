/* ───────────────────────────────────────────────────────────────────────
   Advance-orders storage — schema + snapshot reconcile of
   SP_ADVPROORDERSTATUSREPORTS_AllBranchsInHo into orders.advance_orders.

   reconcileSnapshot(spRows):
     1. Upsert every SP row  → status='open', last_seen refreshed, mutable
        fields updated (balance/goldrate/…); a reopened order flips back to
        'open' (closed_at/close_source cleared).
     2. Guarded close       → any still-'open' order whose BRANCH was present
        in this sync but whose (branch, order_id) did NOT appear → 'closed'
        (delivered/cancelled).  A branch absent from the snapshot keeps its
        open orders (server/HO-replication may be down).
     3. branch_snapshot     → present/absent flags; branches absent for
        ORDERS_STALE_HOURS get their lingering opens closed as 'stale-absent'.

   A successful-but-empty snapshot (0 rows across ALL branches) is treated as
   anomalous: nothing is closed or flagged, so a spurious empty SP return can
   never wipe the board.

   Mirrors collectionsStorage.service.js (branch resolve + RSO parse helpers).
   `public` stays empty. Idempotent.
   ─────────────────────────────────────────────────────────────────── */

import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { pool } from '../config/db.js';
import { parseRso } from '../utils/rso.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_SQL_PATH = path.join(__dirname, '..', '..', 'db', 'orders-schema.sql');

const STALE_HOURS = Math.max(1, Number(process.env.ORDERS_STALE_HOURS || 24));

let schemaReady = false;
export const ensureSchema = async () => {
    if (schemaReady) return;
    const sql = await fs.readFile(SCHEMA_SQL_PATH, 'utf8');
    await pool.query(sql);
    schemaReady = true;
};

/* ─── branch resolution cache (UPPER code → branches.id), 5-min TTL ─── */
let branchByCode = new Map();
let helpersLoadedAt = 0;
const HELPER_TTL_MS = 5 * 60 * 1000;
const loadHelpers = async (force = false) => {
    if (!force && helpersLoadedAt && (Date.now() - helpersLoadedAt) < HELPER_TTL_MS) return;
    /* HISTORICAL (W2-10): code-to-id resolution for ingested advance-order
       rows; a closed showroom's late rows must still resolve, so no is_active. */
    const br = await pool.query(`SELECT id, code FROM core.branches`);
    const bm = new Map();
    for (const r of br.rows) if (r.code) bm.set(String(r.code).toUpperCase(), r.id);
    branchByCode = bm;
    helpersLoadedAt = Date.now();
};

/** "2-CHK" → "CHK" (strip a leading "<digits>-" prefix). */
const normaliseBranchCode = (raw) =>
    String(raw || '').toUpperCase().trim().replace(/^\d+\s*-\s*/, '');

const resolveBranchId = (storeCode) => {
    const norm = normaliseBranchCode(storeCode);
    return branchByCode.get(norm) || branchByCode.get(String(storeCode || '').toUpperCase().trim()) || null;
};

/* ─── value coercion ─── */
const toNum = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(String(v).replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : null;
};
const toInt = (v) => { const n = toNum(v); return n === null ? null : Math.trunc(n); };
const toText = (v) => { if (v == null) return null; const s = String(v).trim(); return s || null; };
const toBool = (v) => /^y(es)?$|^true$|^1$/i.test(String(v ?? '').trim());

const pickKey = (row, candidates) => {
    if (!row) return null;
    const keys = Object.keys(row);
    for (const cand of candidates) {
        const k = keys.find((x) => x.toLowerCase() === cand.toLowerCase());
        if (k != null && row[k] !== null && row[k] !== undefined && row[k] !== '') return row[k];
    }
    return null;
};

/** DATE value → "YYYY-MM-DD". Handles JS Date, ISO, DD-Mon-YYYY, DD/MM/YYYY. */
const MONTHS = { jan:1, feb:2, mar:3, apr:4, may:5, jun:6, jul:7, aug:8, sep:9, oct:10, nov:11, dec:12 };
const ymdFromDate = (d) =>
    `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
const parseDate = (s) => {
    if (s == null || s === '') return null;
    if (s instanceof Date) return Number.isNaN(s.getTime()) ? null : ymdFromDate(s);
    const str = String(s).trim();
    let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    m = /^(\d{1,2})[\/-]([A-Za-z]{3})[A-Za-z]*[\/-](\d{4})/.exec(str);
    if (m) { const mo = MONTHS[m[2].toLowerCase()]; if (mo) return `${m[3]}-${String(mo).padStart(2,'0')}-${String(Number(m[1])).padStart(2,'0')}`; }
    m = /^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/.exec(str);                // DD/MM/YYYY
    if (m) return `${m[3]}-${String(Number(m[2])).padStart(2,'0')}-${String(Number(m[1])).padStart(2,'0')}`;
    const d = new Date(str);
    return Number.isNaN(d.getTime()) ? null : ymdFromDate(d);
};

const isSummary = (s) => !!s && /^\s*(total|grand\s*total)\b/i.test(s);

/** Indian financial year (April–March) that a YYYY-MM-DD order date falls in. */
const fyOf = (ymd) => {
    if (!ymd) return null;
    const [y, m] = String(ymd).split('-').map(Number);
    if (!y || !m) return null;
    return m >= 4 ? y : y - 1;
};

/** SP row → normalized object. null if missing critical key / summary row. */
const normaliseRow = (row) => {
    const branch_raw = toText(pickKey(row, ['Branch', 'BRANCH', 'STORE_CODE', 'CODE']));
    const order_id   = toInt(pickKey(row, ['ORDERID', 'ORDER_ID']));
    if (!branch_raw || order_id == null) return null;
    if (isSummary(branch_raw)) return null;

    const rso_name_raw = toText(pickKey(row, ['RSONAME', 'RSO_NAME', 'RSO']));
    const { name, emp_code } = parseRso(rso_name_raw || '');
    return {
        branch_code:    normaliseBranchCode(branch_raw),
        order_id,
        _branch_id:     resolveBranchId(branch_raw),
        order_no:       toText(pickKey(row, ['ORDERNO', 'ORDER_NO'])),
        cnno:           toText(pickKey(row, ['Cnno', 'CNNO', 'CN_NO'])),
        order_date:     parseDate(pickKey(row, ['ORDERDATE', 'ORDER_DATE'])),
        fy_year:        fyOf(parseDate(pickKey(row, ['ORDERDATE', 'ORDER_DATE']))),
        customer_name:  toText(pickKey(row, ['CustomerName', 'CUSTOMERNAME', 'CUSTOMER_NAME'])),
        mobile:         toText(pickKey(row, ['MOBILE', 'MOB', 'MOBILENO'])),
        cuid:           toInt(pickKey(row, ['CUID', 'CU_ID', 'CUSTOMERID'])),
        product:        toText(pickKey(row, ['Product', 'PRODUCT'])),
        goldrate:       toNum(pickKey(row, ['Goldrate', 'GOLDRATE', 'GOLD_RATE'])),
        rate_freeze:    toBool(pickKey(row, ['RateFreeze', 'RATEFREEZE', 'RATE_FREEZE'])),
        total_order_wt: toNum(pickKey(row, ['TOTALORDERWT', 'TOTAL_ORDER_WT'])),
        balance_amount: toNum(pickKey(row, ['BALANCEAMOUNT', 'BALANCE_AMOUNT', 'BALANCE'])),
        rso_name_raw,
        rso_name:       name,
        emp_code:       emp_code == null ? null : String(emp_code),
        rso_key:        emp_code == null ? null : `E:${emp_code}`,
        raw_row:        row,
    };
};

/* Columns written on every upsert (identity cols first, then mutable). */
const UPSERT_COLS = [
    'branch_code','order_id','_branch_id','order_no','cnno','order_date','fy_year','customer_name',
    'mobile','cuid','product','goldrate','rate_freeze','total_order_wt','balance_amount',
    'rso_name_raw','rso_name','emp_code','rso_key','raw_row',
];
const UPDATE_SET = UPSERT_COLS
    .filter((c) => c !== 'branch_code' && c !== 'order_id')
    .map((c) => `${c} = EXCLUDED.${c}`)
    .concat(["status = 'open'", 'last_seen_at = NOW()', 'closed_at = NULL', 'close_source = NULL', 'synced_at = NOW()'])
    .join(', ');

const BATCH = 500;
const buildValues = (n, cols) => {
    const groups = [];
    let p = 1;
    for (let i = 0; i < n; i++) {
        const cells = [];
        for (let c = 0; c < cols; c++) cells.push('$' + (p++));
        groups.push('(' + cells.join(',') + ')');
    }
    return groups.join(',');
};

/**
 * Reconcile a full snapshot: upsert open orders, guarded-close dropped-off
 * orders, maintain branch_snapshot. Logs to orders.sync_log. Idempotent.
 */
export const reconcileSnapshot = async (spRows = [], { source = 'manual' } = {}) => {
    await ensureSchema();
    await loadHelpers();

    const startRes = await pool.query(
        `INSERT INTO orders.sync_log (source, sp_rows, status) VALUES ($1, $2, 'running') RETURNING id`,
        [source, spRows.length]);
    const logId = startRes.rows[0].id;

    // Normalise + de-dup on (branch_code, order_id) — keep last occurrence.
    const byKey = new Map();
    for (const r of spRows) {
        const n = normaliseRow(r);
        if (!n) continue;
        byKey.set(`${n.branch_code}|${n.order_id}`, n);
    }
    const rows = [...byKey.values()];
    const branchesSeen = [...new Set(rows.map((r) => r.branch_code))].sort();
    const seenBc  = rows.map((r) => r.branch_code);
    const seenOid = rows.map((r) => r.order_id);

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // 1) Upsert — count inserts (xmax=0) vs updates.
        let opened = 0, updated = 0;
        for (let i = 0; i < rows.length; i += BATCH) {
            const batch = rows.slice(i, i + BATCH);
            const params = [];
            for (const r of batch) for (const c of UPSERT_COLS) {
                params.push(c === 'raw_row' ? JSON.stringify(r[c] ?? {}) : (r[c] ?? null));
            }
            const res = await client.query(
                `INSERT INTO orders.advance_orders (${UPSERT_COLS.join(',')})
                 VALUES ${buildValues(batch.length, UPSERT_COLS.length)}
                 ON CONFLICT (branch_code, order_id) DO UPDATE SET ${UPDATE_SET}
                 RETURNING (xmax = 0) AS inserted`, params);
            for (const row of res.rows) { if (row.inserted) opened++; else updated++; }
        }

        // Guarded close + branch flags run ONLY for a non-empty snapshot.
        let closed = 0;
        if (branchesSeen.length) {
            // 2) Guarded close — only within branches present in this sync.
            const closeRes = await client.query(
                `UPDATE orders.advance_orders ao
                    SET status = 'closed', closed_at = NOW(), close_source = 'dropped-off', synced_at = NOW()
                  WHERE ao.status = 'open'
                    AND ao.branch_code = ANY($1::text[])
                    AND NOT EXISTS (
                        SELECT 1 FROM unnest($2::text[], $3::int[]) AS t(bc, oid)
                         WHERE t.bc = ao.branch_code AND t.oid = ao.order_id
                    )`,
                [branchesSeen, seenBc, seenOid]);
            closed += closeRes.rowCount;

            // 3a) branch_snapshot — mark seen branches present.
            await client.query(
                `INSERT INTO orders.branch_snapshot (branch_code, status, last_seen_at, absent_since, last_source, updated_at)
                 SELECT bc, 'present', NOW(), NULL, $2, NOW() FROM unnest($1::text[]) AS bc
                 ON CONFLICT (branch_code) DO UPDATE
                    SET status='present', last_seen_at=NOW(), absent_since=NULL, last_source=$2, updated_at=NOW()`,
                [branchesSeen, source]);

            // 3b) mark not-seen (but previously-known) branches absent.
            await client.query(
                `UPDATE orders.branch_snapshot
                    SET status='absent', absent_since=COALESCE(absent_since, NOW()), updated_at=NOW()
                  WHERE NOT (branch_code = ANY($1::text[]))`,
                [branchesSeen]);

            // 3c) stale-absent close — branches absent >= STALE_HOURS lose lingering opens.
            const staleRes = await client.query(
                `UPDATE orders.advance_orders ao
                    SET status='closed', closed_at=NOW(), close_source='stale-absent', synced_at=NOW()
                   FROM orders.branch_snapshot bs
                  WHERE ao.branch_code = bs.branch_code
                    AND ao.status = 'open'
                    AND bs.status = 'absent'
                    AND bs.absent_since <= NOW() - ($1 || ' hours')::interval`,
                [String(STALE_HOURS)]);
            closed += staleRes.rowCount;
        }

        // 3d) recompute open counts / value totals for every tracked branch.
        await client.query(
            `UPDATE orders.branch_snapshot bs
                SET open_count  = COALESCE(a.cnt, 0),
                    value_total = COALESCE(a.val, 0),
                    updated_at  = NOW()
               FROM (
                    SELECT branch_code, COUNT(*)::int AS cnt, SUM(balance_amount)::numeric(18,2) AS val
                      FROM orders.advance_orders WHERE status='open' GROUP BY branch_code
               ) a
              WHERE bs.branch_code = a.branch_code`);
        await client.query(
            `UPDATE orders.branch_snapshot bs SET open_count=0, value_total=0, updated_at=NOW()
              WHERE NOT EXISTS (
                    SELECT 1 FROM orders.advance_orders ao
                     WHERE ao.branch_code = bs.branch_code AND ao.status='open')`);

        await client.query('COMMIT');
        await pool.query(
            `UPDATE orders.sync_log
                SET finished_at=NOW(), opened=$2, updated=$3, closed=$4, branches_seen=$5, status='success'
              WHERE id=$1`,
            [logId, opened, updated, closed, branchesSeen.join(',')]);

        return { spRows: spRows.length, normalised: rows.length, opened, updated, closed, branchesSeen, success: true };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        await pool.query(`UPDATE orders.sync_log SET finished_at=NOW(), status='failed', error=$2 WHERE id=$1`, [logId, err.message]);
        throw err;
    } finally {
        client.release();
    }
};

export const listSyncLog = async (limit = 50) => {
    await ensureSchema();
    const { rows } = await pool.query(
        `SELECT id, started_at, finished_at, source, sp_rows, opened, updated, closed, branches_seen, status, error
           FROM orders.sync_log ORDER BY started_at DESC LIMIT $1`,
        [Math.min(Math.max(1, Number(limit) || 50), 1000)]);
    return rows;
};

export const listBranchSnapshot = async () => {
    await ensureSchema();
    const { rows } = await pool.query(
        `SELECT branch_code, open_count, value_total, last_seen_at, status, absent_since, last_source, updated_at
           FROM orders.branch_snapshot ORDER BY branch_code`);
    return rows;
};
