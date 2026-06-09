/* Scratch: CHK showroom Kitty totals for a month. Usage: node scripts/_check-kitty-chk.mjs [YYYY-MM] [CODE] */
import { pool } from '../src/config/db.js';

const month = (process.argv[2] || new Date().toISOString().slice(0, 7));
const code  = (process.argv[3] || 'CHK').toUpperCase();
const pm = `${month}-01`;

const n = (v) => Number(v || 0).toLocaleString('en-IN');

const run = async () => {
    console.log(`\n=== Kitty — ${code} — ${month} (period_month=${pm}) ===\n`);

    // showroom totals
    const tot = await pool.query(
        `SELECT COUNT(*)::int AS rsos,
                COALESCE(SUM(new_acc_total),0)::int      AS new_acc,
                COALESCE(SUM(new_value_total),0)::numeric AS new_value,
                COALESCE(SUM(pre_acc_total),0)::int      AS pre_acc,
                COALESCE(SUM(pre_value_total),0)::numeric AS pre_value,
                COALESCE(SUM(net_value_total),0)::numeric AS net_value
           FROM kitty.monthly_performance
          WHERE period_month = $1 AND (code = $2 OR UPPER(store_code) = $2)`,
        [pm, code]);
    const t = tot.rows[0];
    console.log(`RSOs:              ${t.rsos}`);
    console.log(`NEW acc total:     ${n(t.new_acc)}`);
    console.log(`NEW value total:   ₹${n(t.new_value)}   ← KITTY ACHIEVEMENT (gross NEW)`);
    console.log(`PRE acc total:     ${n(t.pre_acc)}`);
    console.log(`PRE value total:   ₹${n(t.pre_value)}`);
    console.log(`NET value total:   ₹${n(t.net_value)}   (new − pre)\n`);

    // per-scheme breakdown for the showroom
    const sch = await pool.query(
        `SELECT s.key AS scheme,
                SUM((s.value->>'new_acc')::int)        AS new_acc,
                SUM((s.value->>'new_value')::numeric)  AS new_value,
                SUM((s.value->>'pre_acc')::int)        AS pre_acc,
                SUM((s.value->>'pre_value')::numeric)  AS pre_value,
                MAX((s.value->>'cutoff')::int)         AS cutoff
           FROM kitty.monthly_performance mp,
                LATERAL jsonb_each(mp.schemes) AS s(key, value)
          WHERE mp.period_month = $1 AND (mp.code = $2 OR UPPER(mp.store_code) = $2)
          GROUP BY s.key ORDER BY s.key`,
        [pm, code]);
    console.log(`Per-scheme (cutoff in []):`);
    for (const r of sch.rows) {
        console.log(`  ${r.scheme.padEnd(14)} [cutoff ${r.cutoff}]  NEW ${String(r.new_acc).padStart(4)} acc / ₹${n(r.new_value).padStart(12)}   PRE ${String(r.pre_acc).padStart(3)} / ₹${n(r.pre_value)}`);
    }

    // sync log for this month
    const log = await pool.query(
        `SELECT started_at, source, sp_calls, inserted, status FROM kitty.sync_log
          WHERE month_key = $1 ORDER BY started_at DESC LIMIT 3`, [month]);
    console.log(`\nLast syncs for ${month}:`);
    for (const r of log.rows) console.log(`  ${new Date(r.started_at).toLocaleString('en-IN')}  ${r.source}  sp_calls=${r.sp_calls}  ins=${r.inserted}  ${r.status}`);

    await pool.end();
};
run().catch((e) => { console.error('ERR:', e.message); process.exit(1); });
