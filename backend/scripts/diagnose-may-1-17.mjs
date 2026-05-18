/* Read-only PG diagnostic — compares 2026-05-01..17 totals (per date × branch)
 * against the Excel pivot the user shared (Grand Total ₹25,53,43,104).
 * Prints side-by-side matrix with cell-level diff so missing data is visible.
 *
 * Usage:  node backend/scripts/diagnose-may-1-17.mjs
 * Safe to re-run; read-only. */

import { config as loadEnv } from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import pg from 'pg';

/* .env lives at backend/.env. Resolve absolute path so the script works
 * regardless of CWD (cron / repo root / backend dir / whatever). */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
loadEnv({ path: path.resolve(__dirname, '..', '.env') });

const { Pool } = pg;
const pool = new Pool({
    host:     process.env.DB_HOST,
    port:     Number(process.env.DB_PORT),
    database: process.env.DB_NAME,
    user:     process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    ssl:      process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
    connectionTimeoutMillis: 15_000,
});

const FROM = '2026-05-01';
const TO   = '2026-05-17';
const BRANCHES = ['CHK', 'DLK', 'DRG', 'MMK', 'PRA'];

/* Excel expected — from the pivot screenshot, per (date, branch) finalsalepricewithtax. */
const EXPECTED = {
    '2026-05-01': { CHK: 4908584, DLK: 3124818, DRG: 1888282, MMK: 4181305, PRA: 3914681 },
    '2026-05-02': { CHK: 5207720, DLK: 4582692, DRG: 2029959, MMK: 1804053, PRA: 1388252 },
    '2026-05-03': { CHK: 6223489, DLK: 3582420, DRG: 2758561, MMK: 1016098, PRA: 3143947 },
    '2026-05-04': { CHK: 4048293, DLK:  420504, DRG: 3738960, MMK:  946125, PRA:  684134 },
    '2026-05-05': { CHK: 7910323, DLK: 1880491, DRG:  750708, MMK: 2342208, PRA: 4192871 },
    '2026-05-06': { CHK: 3419134, DLK: 2119410, DRG: 1123669, MMK: 1883606, PRA: 1938821 },
    '2026-05-07': { CHK: 4671484, DLK: 1203718, DRG: 4178764, MMK: 1696373, PRA: 1679030 },
    '2026-05-08': { CHK: 4217320, DLK: 3806479, DRG:  703922, MMK: 1428676, PRA: 3328949 },
    '2026-05-09': { CHK: 4315225, DLK: 2931771, DRG: 3277374, MMK: 1192810, PRA: 1567828 },
    '2026-05-10': { CHK: 6603279, DLK: 3401813, DRG: 4748920, MMK: 6508453, PRA: 3049915 },
    '2026-05-11': { CHK: 4154025, DLK:  530718, DRG: 2795844, MMK: 1622872, PRA: 2014467 },
    '2026-05-12': { CHK: 3740404, DLK: 1273466, DRG:  267643, MMK: 1298983, PRA: 1494325 },
    '2026-05-13': { CHK: 9460836, DLK: 3424760, DRG: 6382068, MMK: 4711028, PRA: 5575746 },
    '2026-05-14': { CHK: 4248323, DLK: 1723225, DRG:  534693, MMK: 2153741, PRA: 4847718 },
    '2026-05-15': { CHK: 4344414, DLK: 1692724, DRG:  373460, MMK: 1067460, PRA: 1911741 },
    '2026-05-16': { CHK: 7229291, DLK: 1291310, DRG:  132995, MMK: 1292024, PRA:  615205 },
    '2026-05-17': { CHK: 7717784, DLK: 1591701, DRG: 1851499, MMK: 7356981, PRA: 2953409 },
};

const fmtN  = (n) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 });
const fmtCr = (n) => '₹' + (Number(n || 0) / 1e7).toFixed(2) + ' Cr';
const pad   = (s, n) => String(s).padEnd(n);
const padR  = (s, n) => String(s).padStart(n);

try {
    /* Per (sale_date, code) totals from PG. */
    const { rows } = await pool.query(`
        SELECT to_char(sale_date, 'YYYY-MM-DD')               AS sale_date,
               UPPER(COALESCE(code, ''))                      AS code,
               COALESCE(SUM(finalsalepricewithtax), 0)::float AS value,
               COUNT(DISTINCT invno)::int                     AS bills,
               COUNT(*)::int                                  AS rows
          FROM sales.transactions
         WHERE sale_date BETWEEN $1::date AND $2::date
         GROUP BY 1, 2
         ORDER BY 1, 2
    `, [FROM, TO]);

    const actual = {};
    for (const r of rows) {
        actual[r.sale_date] ??= {};
        actual[r.sale_date][r.code] = Number(r.value) || 0;
    }

    /* ─── Matrix print ──────────────────────────────────────────────── */
    console.log('\n' + '═'.repeat(118));
    console.log('  PG vs EXCEL  —  2026-05-01 to 2026-05-17  —  finalsalepricewithtax (₹)');
    console.log('  Legend:  ✓ match   ✗ PG short   + PG extra   blank = both 0');
    console.log('═'.repeat(118));

    /* Header row */
    let header = '  ' + pad('Date', 11);
    for (const c of BRANCHES) header += padR(c + ' (exp → pg)', 22);
    header += padR('Row Δ', 14);
    console.log(header);
    console.log('  ' + '─'.repeat(116));

    const grandExp = { total: 0 };
    const grandAct = { total: 0 };
    for (const c of BRANCHES) { grandExp[c] = 0; grandAct[c] = 0; }

    for (const d of Object.keys(EXPECTED).sort()) {
        let line = '  ' + pad(d, 11);
        let rowExp = 0, rowAct = 0;
        for (const c of BRANCHES) {
            const exp = EXPECTED[d][c] || 0;
            const act = actual[d]?.[c] || 0;
            const delta = act - exp;
            grandExp[c] += exp; grandAct[c] += act;
            rowExp      += exp; rowAct      += act;
            const mark = (exp === 0 && act === 0) ? ' '
                       : Math.abs(delta) < 1     ? '✓'
                       : delta < 0               ? '✗'
                       : '+';
            line += padR(`${mark} ${fmtN(exp)} → ${fmtN(act)}`, 22);
        }
        grandExp.total += rowExp; grandAct.total += rowAct;
        const rowDelta = rowAct - rowExp;
        const mark = Math.abs(rowDelta) < 1 ? '✓' : rowDelta < 0 ? '✗' : '+';
        line += padR(`${mark} ${fmtN(rowDelta)}`, 14);
        console.log(line);
    }

    console.log('  ' + '─'.repeat(116));
    let total = '  ' + pad('TOTAL', 11);
    for (const c of BRANCHES) {
        total += padR(`${fmtN(grandExp[c])} → ${fmtN(grandAct[c])}`, 22);
    }
    total += padR(`Δ ${fmtN(grandAct.total - grandExp.total)}`, 14);
    console.log(total);
    console.log('═'.repeat(118));

    /* ─── Summary ───────────────────────────────────────────────────── */
    console.log('\n  Summary:');
    console.log(`    Excel total   : ${fmtCr(grandExp.total)}  (${fmtN(grandExp.total)})`);
    console.log(`    PG total      : ${fmtCr(grandAct.total)}  (${fmtN(grandAct.total)})`);
    const totalGap = grandExp.total - grandAct.total;
    const verdict = Math.abs(totalGap) < 1000
        ? '✓ MATCH'
        : totalGap > 0 ? `✗ PG SHORT by ${fmtCr(totalGap)}` : `+ PG EXTRA by ${fmtCr(-totalGap)}`;
    console.log(`    Difference    : ${fmtCr(totalGap)}    ${verdict}`);

    console.log('\n  Per-branch gap (Excel − PG):');
    for (const c of BRANCHES) {
        const gap = grandExp[c] - grandAct[c];
        const tag = Math.abs(gap) < 100 ? '✓ match'
                  : gap > 0             ? '✗ PG SHORT'
                  : '+ PG extra';
        console.log(`    ${c}  exp ${fmtCr(grandExp[c]).padEnd(12)} pg ${fmtCr(grandAct[c]).padEnd(12)} gap ${fmtCr(gap).padEnd(12)} ${tag}`);
    }

    /* ─── Recent sync activity ──────────────────────────────────────── */
    console.log('\n  Recent sales.sync_log entries touching May (last 10):');
    const log = await pool.query(`
        SELECT id, started_at, finished_at, sync_kind, source,
               sp_rows, inserted, deleted, status, error,
               target_date, month_key
          FROM sales.sync_log
         WHERE month_key = '2026-05'
            OR (target_date IS NOT NULL AND target_date BETWEEN $1::date AND $2::date)
         ORDER BY started_at DESC
         LIMIT 10
    `, [FROM, TO]);
    if (!log.rows.length) {
        console.log('    (no sync_log rows — has the cron ever run for May?)');
    } else {
        for (const r of log.rows) {
            const when = r.started_at?.toISOString?.().slice(0, 19).replace('T', ' ') || String(r.started_at);
            const target = r.target_date
                ? r.target_date.toISOString?.().slice(0, 10) || String(r.target_date)
                : r.month_key;
            console.log(`    #${String(r.id).padStart(5)}  ${when}  ${(r.sync_kind || '?').padEnd(5)}  ` +
                        `${pad(r.source || '', 22)} target=${pad(target, 11)} ` +
                        `sp=${padR(r.sp_rows ?? '?', 6)} ins=${padR(r.inserted ?? '?', 6)} del=${padR(r.deleted ?? '?', 6)} ${r.status}` +
                        (r.error ? `  ⚠ ${r.error}` : ''));
        }
    }

    /* ─── Diagnosis ─────────────────────────────────────────────────── */
    console.log('\n  Diagnosis:');
    const shortBranches = BRANCHES.filter((c) => grandExp[c] - grandAct[c] > 100);
    const shortDates = [];
    for (const d of Object.keys(EXPECTED).sort()) {
        for (const c of BRANCHES) {
            const gap = (EXPECTED[d][c] || 0) - (actual[d]?.[c] || 0);
            if (gap > 100) shortDates.push(`${d}/${c} (₹${fmtN(gap)})`);
        }
    }
    if (shortDates.length === 0) {
        console.log('    ✓ All cells match Excel within tolerance — no action needed.');
    } else if (shortDates.length <= 5) {
        console.log(`    ✗ ${shortDates.length} cell(s) short — likely partial sync.`);
        console.log(`      Affected: ${shortDates.join(', ')}`);
        console.log(`    Action: run  node backend/scripts/force-resync-may.mjs`);
    } else {
        console.log(`    ✗ ${shortDates.length} cells short across ${shortBranches.length} branches.`);
        console.log(`      Likely cause: HO MSSQL is missing data, OR PG never received full sync.`);
        console.log(`    Action: 1) run  node backend/scripts/force-resync-may.mjs`);
        console.log(`            2) re-run this script. If still short → HO replication issue.`);
    }

    console.log('\n  Done. Read-only — safe to re-run.\n');
} catch (err) {
    console.error('\n✗ Diagnostic failed:', err.message);
    if (err.code) console.error('  code:', err.code);
    process.exit(1);
} finally {
    await pool.end();
}
