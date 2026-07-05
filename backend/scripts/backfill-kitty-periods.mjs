/* Manual offline KITTY-PERIODS backfill/resync — rebuilds kitty.period_performance
   for a month range from the SAME MSSQL SP the monthly pipeline uses, split into
   each month's configured windows (targets.incentive_settings.kitty_periods_count).
   Months with kitty_periods_count ≤ 1 are skipped (feature off there). NEVER
   auto-run — manual only, during low-traffic windows (MSSQL + PG pools are
   shared with live crons).

   Usage:
     node scripts/backfill-kitty-periods.mjs                          # current month
     node scripts/backfill-kitty-periods.mjs --from 2026-07 --to 2026-08
*/
import 'dotenv/config';
import { pool } from '../src/config/db.js';
import { ensureSchema } from '../src/services/kittyStorage.service.js';
import { syncPeriods } from '../src/services/kitty.service.js';

const args = process.argv.slice(2);
const argVal = (flag, def) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : def; };
const currentMonth = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);

const from = argVal('--from', currentMonth());
const to   = argVal('--to', from);

const months = [];
{
    const [fy, fm] = from.split('-').map(Number);
    const [ty, tm] = to.split('-').map(Number);
    let y = fy, m = fm;
    while (y < ty || (y === ty && m <= tm)) { months.push(`${y}-${String(m).padStart(2, '0')}`); m += 1; if (m > 12) { m = 1; y += 1; } }
}

console.log(`→ Kitty-periods backfill ${from} → ${to}  (${months.length} month(s))`);
await ensureSchema();

const t0 = Date.now();
try {
    for (const mm of months) {
        const r = await syncPeriods(mm, { source: 'manual-backfill' });
        if (r.skipped) console.log(`  · ${mm}  skipped (${r.reason}${r.K != null ? `, K=${r.K}` : ''})`);
        else console.log(`  · ${mm}  K=${r.K}  ${r.synced.map((p) => `P${p.no}${p.skipped ? ':skip' : `:${p.inserted}`}`).join(' ')}`);
    }
    console.log(`\n✓ done in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
} catch (err) {
    console.error(`\n✗ backfill failed: ${err.message}`);
    process.exit(1);
} finally {
    await pool.end();
}
