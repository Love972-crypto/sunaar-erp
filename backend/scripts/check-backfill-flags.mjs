/* Check which months have been backfilled vs which are pending.
   Reads crm.system_flags for backfill_YYYY_MM_done markers. */
import 'dotenv/config';
import { pool } from '../src/config/db.js';

const { rows } = await pool.query(`
    SELECT flag, applied_at, note
      FROM crm.system_flags
     WHERE flag LIKE 'backfill_%_done'
     ORDER BY flag
`);

const done = new Set();
for (const r of rows) {
    const m = r.flag.match(/^backfill_(\d{4})_(\d{2})_done$/);
    if (m) done.add(`${m[1]}-${m[2]}`);
}

console.log(`✓ ${done.size} months marked done in crm.system_flags`);

/* Build expected month list 2022-01 → previous month */
const now = new Date();
const endY = now.getFullYear();
const endM = now.getMonth();  // 0-indexed; this is "previous calendar month" effectively
const expected = [];
for (let y = 2022; y < endY || (y === endY && (expected.length === 0 || true)); y++) {
    const startM = (y === 2022) ? 1 : 1;
    const lastM  = (y === endY) ? endM : 12;
    for (let m = startM; m <= lastM; m++) {
        expected.push(`${y}-${String(m).padStart(2, '0')}`);
    }
    if (y === endY) break;
}

console.log(`\nExpected months 2022-01 → previous calendar month (${expected.length} total):`);
const missing = expected.filter(m => !done.has(m));
const extra   = [...done].filter(m => !expected.includes(m));

if (missing.length === 0) {
    console.log('✓ all expected months are marked done — nothing pending.');
} else {
    console.log(`\n⚠ ${missing.length} month(s) NOT marked done:`);
    for (const m of missing) console.log(`  ${m}`);
    console.log('\nTo re-fetch these from MSSQL:');
    for (const m of missing.slice(0, 3)) console.log(`  node scripts/backfill-crm.mjs --from ${m}`);
}

if (extra.length) {
    console.log(`\n(${extra.length} extra month flags exist beyond expected range — old runs)`);
}

/* Show the actual customers / month from the live table */
console.log('\nActual customer counts per month (from crm.customers):');
const counts = await pool.query(`
    SELECT TO_CHAR(DATE_TRUNC('month', created_date), 'YYYY-MM') AS m,
           COUNT(*)::int AS n
      FROM crm.customers
     WHERE created_date IS NOT NULL
     GROUP BY 1
     ORDER BY 1
`);
let last = '';
for (const r of counts.rows) {
    const flag = done.has(r.m) ? '✓' : '?';
    console.log(`  ${flag} ${r.m}  ${r.n.toString().padStart(6)}`);
    last = r.m;
}

await pool.end();
