/* ───────────────────────────────────────────────────────────────────────
   Recover / re-sync crm.customers for a month or date range, straight from
   the JewelDB stored procedure. Idempotent (UPSERT, dedup by branch_id+
   cust_id) — safe to re-run any number of times.

   Use this when the daily/intraday cron missed a window (e.g. the upstream
   SP lost its EXECUTE grant and the sync went silent). After an admin runs
   backend/db/mssql-grants.sql on JewelDB, this command back-fills the gap.

   Usage:
     node scripts/recover-crm.mjs 2026-06                 # whole month
     node scripts/recover-crm.mjs 2026-06-10 2026-06-13   # explicit range

   If the SP is still not granted to report_user, this prints the exact fix
   (the grants file) instead of a cryptic error — fail clear, not silent.
   ─────────────────────────────────────────────────────────────────────── */

import 'dotenv/config';
import { syncMonth, syncRange } from '../src/services/crmStorage.service.js';
import { pool } from '../src/config/db.js';

const args = process.argv.slice(2).filter(Boolean);
const isMonth = (s) => /^\d{4}-\d{2}$/.test(s);
const isDate  = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s);

if (args.length === 0 || (!isMonth(args[0]) && !isDate(args[0]))) {
    console.error('Usage:\n  node scripts/recover-crm.mjs <YYYY-MM>\n  node scripts/recover-crm.mjs <YYYY-MM-DD> <YYYY-MM-DD>');
    process.exit(1);
}

const line = '━'.repeat(62);
const d = (v) => v?.toISOString?.().slice(0, 10) || v;

const main = async () => {
    console.log(line);
    console.log('  crm.customers RECOVERY  (idempotent UPSERT via JewelDB SP)');
    console.log(line);

    let from, to, r;
    try {
        if (isMonth(args[0])) {
            from = `${args[0]}-01`;
            r = await syncMonth(args[0], 'recover-cli');
            to = from.slice(0, 7);
            console.log(`\nmonth: ${args[0]}`);
        } else {
            from = args[0];
            to   = isDate(args[1]) ? args[1] : args[0];
            r = await syncRange(from, to, 'recover-cli');
            console.log(`\nrange: ${from} → ${to}`);
        }
    } catch (e) {
        if (/could not find stored procedure/i.test(e.message)) {
            console.error('\n✗ SP not reachable (Msg 2812) — report_user has no EXECUTE on it.');
            console.error('  FIX: an admin must run  backend/db/mssql-grants.sql  on JewelDB');
            console.error('       (or: GRANT EXECUTE ON SCHEMA::dbo TO [report_user];)');
            await pool.end(); process.exit(2);
        }
        console.error('\n✗ Recovery failed:', e.message);
        await pool.end(); process.exit(1);
    }

    console.log(`\n✓ SYNC OK  inserted=${r.inserted}  updated=${r.updated}  skipped=${r.skipped}`);

    /* ---- verification ---- */
    const q = async (s, p = []) => (await pool.query(s, p)).rows;
    const lo = isMonth(args[0]) ? `${args[0]}-01` : from;
    const hiMonth = isMonth(args[0]);
    const [tot] = await q(
        hiMonth
            ? `SELECT count(*)::int n, max(created_date) latest FROM crm.customers WHERE to_char(created_date,'YYYY-MM') = $1`
            : `SELECT count(*)::int n, max(created_date) latest FROM crm.customers WHERE created_date BETWEEN $1 AND $2`,
        hiMonth ? [args[0]] : [from, to],
    );
    const [grand] = await q(`SELECT count(*)::int n, max(created_date) latest FROM crm.customers`);
    const log = await q(`SELECT sync_kind, from_date, to_date, source, status, sp_rows, inserted, updated, skipped FROM crm.sync_log ORDER BY id DESC LIMIT 4`);

    console.log('\n── VERIFY ──');
    console.log(`window customers : ${tot.n}   (latest created_date ${d(tot.latest)})`);
    console.log(`grand total      : ${grand.n}   (latest overall ${d(grand.latest)})`);
    console.log('\nlast sync_log:');
    for (const x of log) console.log(`  [${x.status}] ${x.sync_kind} ${x.from_date || ''}→${x.to_date || ''} sp_rows=${x.sp_rows} ins=${x.inserted} upd=${x.updated} skip=${x.skipped}`);
    console.log('\n' + line);
    await pool.end();
};

main().catch((err) => { console.error('\nRECOVERY CRASHED:', err.message); process.exit(1); });
