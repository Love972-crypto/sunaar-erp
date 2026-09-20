/* ───────────────────────────────────────────────────────────────────────
   Advance-order board sync — MSSQL SP_PROORDERSTATUSREPORTS_AllBranchInHO
   → orders.advance_order_detail.

   2026-07-07: owner wants the Advance Orders board driven by ONLY this SP
   (nothing from the old SP_ADVPROORDERSTATUSREPORTS). This SP carries the
   item PHOTO + order-book vendor + product/size/making/weight/delivery/qty +
   RSO, but NOT customer name / mobile / CN / balance, and has NO reliable
   ORDERID (only ORDERNO). So the board keys on (branch_code, order_no) and
   simply doesn't show what the SP doesn't return.

   syncBoard():
     1. Run the SP (transient-retry).
     2. Normalise each row keyed on (branch_code, order_no); parse RSO.
     3. Photo: sha the source JPEG; re-encode to WebP ONLY when new/changed
        (photo_src_hash guard) so the 20-min cron doesn't rewrite every blob.
     4. Upsert open (status='open', last_seen refreshed; a reopened order
        clears closed_at). Guarded close: any still-open order whose BRANCH
        was present in this sync but whose (branch, order_no) dropped off →
        'closed' (delivered/cancelled). A fully-absent branch keeps its opens
        (server/HO down). A 0-row snapshot is anomalous → nothing closed.

   `public` stays empty. Idempotent.
   ─────────────────────────────────────────────────────────────────── */

import crypto from 'node:crypto';
import { getPool, resetPool } from '../config/mssql.js';
import { pool } from '../config/db.js';
import { optimizeImageToWebp } from '../utils/imagePipeline.js';
import { parseRso } from '../utils/rso.js';

const SP_NAME = 'SP_PROORDERSTATUSREPORTS_AllBranchInHO';

const TRANSIENT = new Set(['ESOCKET','ECONNCLOSED','ECONNRESET','ETIMEOUT','ETIMEDOUT','EPIPE','EAI_AGAIN','ENOTOPEN']);
const isTransient = (err) => !!err && (TRANSIENT.has(err.code) || TRANSIENT.has(err.originalError?.code)
    || /socket|connection is closed|connection lost|not connected|could not open a connection|failed to connect/i.test(err.message || ''));

const runSP = async () => {
    const exec = async () => {
        const pool_ = await getPool();
        const r = await pool_.request().execute(SP_NAME);
        return r.recordset || [];
    };
    try { return await exec(); }
    catch (err) {
        if (!isTransient(err)) throw err;
        console.warn(`  · ${SP_NAME} transient (${err.code}) — retrying once`);
        resetPool();
        return await exec();
    }
};

/* ─── value coercion (mirror advanceOrdersStorage) ─── */
const toNum  = (v) => { if (v === null || v === undefined || v === '') return null; const n = Number(String(v).replace(/,/g, '').trim()); return Number.isFinite(n) ? n : null; };
const toInt  = (v) => { const n = toNum(v); return n === null ? null : Math.trunc(n); };
const toText = (v) => { if (v == null) return null; const s = String(v).trim(); return s || null; };
const toBool = (v) => /^y(es)?$|^true$|^1$/i.test(String(v ?? '').trim());
const isSummary = (s) => !!s && /^\s*(total|grand\s*total)\b/i.test(s);
const normaliseBranchCode = (raw) => String(raw || '').toUpperCase().trim().replace(/^\d+\s*-\s*/, '');

const MONTHS = { jan:1, feb:2, mar:3, apr:4, may:5, jun:6, jul:7, aug:8, sep:9, oct:10, nov:11, dec:12 };
const ymdFromDate = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
const parseDate = (s) => {
    if (s == null || s === '') return null;
    if (s instanceof Date) return Number.isNaN(s.getTime()) ? null : ymdFromDate(s);
    const str = String(s).trim();
    let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    m = /^(\d{1,2})[/-]([A-Za-z]{3})[A-Za-z]*[/-](\d{4})/.exec(str);
    if (m) { const mo = MONTHS[m[2].toLowerCase()]; if (mo) return `${m[3]}-${String(mo).padStart(2,'0')}-${String(Number(m[1])).padStart(2,'0')}`; }
    m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/.exec(str);             // DD/MM/YYYY
    if (m) return `${m[3]}-${String(Number(m[2])).padStart(2,'0')}-${String(Number(m[1])).padStart(2,'0')}`;
    const d = new Date(str);
    return Number.isNaN(d.getTime()) ? null : ymdFromDate(d);
};
const fyOf = (ymd) => { if (!ymd) return null; const [y, m] = String(ymd).split('-').map(Number); if (!y || !m) return null; return m >= 4 ? y : y - 1; };

/* ─── branch resolution cache (UPPER code → branches.id), 5-min TTL ─── */
let branchByCode = new Map();
let branchesLoadedAt = 0;
const HELPER_TTL_MS = 5 * 60 * 1000;
const loadBranches = async (force = false) => {
    if (!force && branchesLoadedAt && (Date.now() - branchesLoadedAt) < HELPER_TTL_MS) return;
    /* HISTORICAL (W2-10): code-to-id resolution for ingested order-detail
       rows; a closed showroom's late rows must still resolve, so no is_active. */
    const br = await pool.query(`SELECT id, code FROM core.branches`);
    const bm = new Map();
    for (const r of br.rows) if (r.code) bm.set(String(r.code).toUpperCase(), r.id);
    branchByCode = bm;
    branchesLoadedAt = Date.now();
};
const resolveBranchId = (raw) => {
    const norm = normaliseBranchCode(raw);
    return branchByCode.get(norm) || branchByCode.get(String(raw || '').toUpperCase().trim()) || null;
};

/** Extract the raw IMAGE buffer from an SP row (mssql returns a Node Buffer). */
const imageBuffer = (v) => {
    if (Buffer.isBuffer(v)) return v.length ? v : null;
    if (v && v.type === 'Buffer' && Array.isArray(v.data)) { const b = Buffer.from(v.data); return b.length ? b : null; }
    return null;
};

/** SP row → normalized detail object (+ imgBuf). null if missing key / summary. */
const normalise = (row) => {
    const branch_raw = toText(row.Branch ?? row.BRANCH);
    const order_no   = toText(row.ORDERNO ?? row.ORDER_NO);
    if (!branch_raw || !order_no || isSummary(branch_raw)) return null;
    const imgBuf = imageBuffer(row.IMAGE);
    const order_date = parseDate(row.ORDERDATE ?? row.ORDER_DATE);
    const rso_name_raw = toText(row.RSONAME ?? row.RSO_NAME ?? row.RSO);
    const { name, emp_code } = parseRso(rso_name_raw || '');
    const raw = {}; for (const [k, v] of Object.entries(row)) { if (k === 'IMAGE') continue; raw[k] = (typeof v === 'string') ? v.trim() : v; }
    return {
        branch_code:     normaliseBranchCode(branch_raw),
        order_no,
        _branch_id:      resolveBranchId(branch_raw),
        order_date,
        fy_year:         fyOf(order_date),
        customer_id:     toInt(row.Customerid ?? row.CUSTOMERID ?? row.ID),
        src_vendor_name: toText(row.VENDERNAME ?? row.VENDORNAME),
        src_vendor_tag:  toText(row.VENDERTAGNO ?? row.VENDORTAGNO),
        product_name:    toText(row.PRODUCTNAME ?? row.PRODUCT),
        weight_range:    toText(row.WeightRange ?? row.WEIGHTRANGE),
        size:            toText(row.SIZE),
        making_per:      toNum(row.MAKINGPER),
        tag_id_no:       toText(row.TAGIDNO),
        delivery_date:   parseDate(row.DELIVERYDATE ?? row.DELIVERY_DATE),
        qty:             toInt(row.QTY),
        goldrate:        toNum(row.GOLDRATE ?? row.Goldrate),
        rate_freeze:     toBool(row.GOLDRATEFROGEN ?? row.RATEFREEZE),
        total_order_wt:  toNum(row.TOTALORDERWT ?? row.TOTAL_ORDER_WT),
        rso_name_raw,
        rso_name:        name,
        emp_code:        emp_code == null ? null : String(emp_code),
        rso_key:         emp_code == null ? null : `E:${emp_code}`,
        image_status:    toText(row.IMAGESTATUS),
        raw_row:         raw,
        imgBuf,
        src_hash:        imgBuf ? crypto.createHash('sha256').update(imgBuf).digest('hex').slice(0, 32) : null,
    };
};

const NONPHOTO_COLS = [
    'branch_code','order_no','_branch_id','order_date','fy_year','customer_id','src_vendor_name','src_vendor_tag',
    'product_name','weight_range','size','making_per','tag_id_no','delivery_date','qty','goldrate','rate_freeze',
    'total_order_wt','rso_name_raw','rso_name','emp_code','rso_key','image_status','raw_row',
];
const ALL_COLS = [...NONPHOTO_COLS, 'photo_data','photo_mime','photo_size','photo_src_hash'];

/* On conflict: refresh mutable cols + reopen (status='open', clear closed_*). */
const REOPEN_SET = ["status = 'open'", 'last_seen_at = NOW()', 'closed_at = NULL', 'close_source = NULL', 'synced_at = NOW()'];

const valueFor = (r, c) => {
    if (c === 'raw_row') return JSON.stringify(r.raw_row ?? {});
    return r[c] ?? null;
};
const placeholders = (nRows, nCols, start = 1) => {
    const groups = []; let p = start;
    for (let i = 0; i < nRows; i++) { const cells = []; for (let c = 0; c < nCols; c++) cells.push('$' + (p++)); groups.push('(' + cells.join(',') + ')'); }
    return groups.join(',');
};

/** Fetch the full board snapshot and reconcile it into Postgres (upsert open +
 *  guarded close). Returns {opened, updated, closed, encoded, branchesSeen}. */
export const syncBoard = async ({ source = 'manual' } = {}) => {
    const t0 = Date.now();
    const spRows = await runSP();
    await loadBranches();

    const byKey = new Map();
    for (const raw of spRows) { const n = normalise(raw); if (n) byKey.set(`${n.branch_code}|${n.order_no}`, n); }
    const rows = [...byKey.values()];
    const branchesSeen = [...new Set(rows.map((r) => r.branch_code))].sort();

    if (!rows.length) {
        console.log(`[adv-board] 0 SP rows in ${Date.now() - t0}ms — skipped (no close)`);
        return { spRows: spRows.length, opened: 0, updated: 0, closed: 0, encoded: 0, branchesSeen, skippedEmpty: true };
    }

    // Skip re-encoding images that haven't changed.
    const existing = await pool.query(
        `SELECT branch_code, order_no, photo_src_hash FROM orders.advance_order_detail WHERE branch_code = ANY($1::text[])`,
        [branchesSeen]);
    const prevHash = new Map(existing.rows.map((r) => [`${r.branch_code}|${r.order_no}`, r.photo_src_hash]));

    let encoded = 0;
    await Promise.all(rows.map(async (r) => {
        const key = `${r.branch_code}|${r.order_no}`;
        r._encode = !!r.imgBuf && r.src_hash !== prevHash.get(key);
        if (!r._encode) return;
        try {
            const { buffer, mime, sizeBytes } = await optimizeImageToWebp(r.imgBuf, { maxEdge: 720, quality: 78 });
            r.photo_data = buffer; r.photo_mime = mime; r.photo_size = sizeBytes; r.photo_src_hash = r.src_hash;
            encoded++;
        } catch (err) {
            console.warn(`  · adv-board photo encode failed (${key}): ${err.message}`);
            r._encode = false;
        }
    }));

    const client = await pool.connect();
    let opened = 0, updated = 0, closed = 0;
    try {
        await client.query('BEGIN');

        const bump = (res) => { for (const row of res.rows) { if (row.inserted) opened++; else updated++; } };

        // A) rows with a fresh/changed image → full upsert (overwrite photo too).
        const encodeRows = rows.filter((r) => r._encode);
        if (encodeRows.length) {
            const params = [];
            for (const r of encodeRows) for (const c of ALL_COLS) params.push(valueFor(r, c));
            const setNon = NONPHOTO_COLS.filter((c) => c !== 'branch_code' && c !== 'order_no').map((c) => `${c} = EXCLUDED.${c}`);
            const setPhoto = ['photo_data = EXCLUDED.photo_data','photo_mime = EXCLUDED.photo_mime','photo_size = EXCLUDED.photo_size','photo_src_hash = EXCLUDED.photo_src_hash'];
            const res = await client.query(
                `INSERT INTO orders.advance_order_detail (${ALL_COLS.join(',')})
                 VALUES ${placeholders(encodeRows.length, ALL_COLS.length)}
                 ON CONFLICT (branch_code, order_no) DO UPDATE SET ${[...setNon, ...setPhoto, ...REOPEN_SET].join(', ')}
                 RETURNING (xmax = 0) AS inserted`, params);
            bump(res);
        }

        // B) unchanged/absent image → upsert non-photo cols only (keep stored photo).
        const keepRows = rows.filter((r) => !r._encode);
        if (keepRows.length) {
            const params = [];
            for (const r of keepRows) for (const c of NONPHOTO_COLS) params.push(valueFor(r, c));
            const setNon = NONPHOTO_COLS.filter((c) => c !== 'branch_code' && c !== 'order_no').map((c) => `${c} = EXCLUDED.${c}`);
            const res = await client.query(
                `INSERT INTO orders.advance_order_detail (${NONPHOTO_COLS.join(',')})
                 VALUES ${placeholders(keepRows.length, NONPHOTO_COLS.length)}
                 ON CONFLICT (branch_code, order_no) DO UPDATE SET ${[...setNon, ...REOPEN_SET].join(', ')}
                 RETURNING (xmax = 0) AS inserted`, params);
            bump(res);
        }

        // C) guarded close — within branches present in this sync, close orders
        //    that dropped off the live set (delivered / cancelled upstream).
        const seenBc = rows.map((r) => r.branch_code);
        const seenNo = rows.map((r) => r.order_no);
        const closeRes = await client.query(
            `UPDATE orders.advance_order_detail d
                SET status = 'closed', closed_at = NOW(), close_source = 'dropped-off', synced_at = NOW()
              WHERE d.status = 'open'
                AND d.branch_code = ANY($1::text[])
                AND NOT EXISTS (SELECT 1 FROM unnest($2::text[], $3::text[]) AS t(bc, no)
                                 WHERE t.bc = d.branch_code AND t.no = d.order_no)`,
            [branchesSeen, seenBc, seenNo]);
        closed = closeRes.rowCount;

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }

    console.log(`[adv-board] ${spRows.length} SP rows · opened=${opened} updated=${updated} closed=${closed} encoded=${encoded} branches=${branchesSeen.join(',')} in ${Date.now() - t0}ms`);
    return { spRows: spRows.length, opened, updated, closed, encoded, branchesSeen };
};

/** Serve one order's reference photo (BYTEA) by detail id. */
export const getDetailPhoto = async (id) => {
    const { rows } = await pool.query(
        `SELECT photo_data, photo_mime FROM orders.advance_order_detail WHERE id = $1 AND photo_data IS NOT NULL`,
        [id]);
    return rows[0] || null;
};
