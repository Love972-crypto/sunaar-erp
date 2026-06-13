import 'dotenv/config';
import { syncRange } from '../src/services/crmStorage.service.js';
import { detectAndQueueMissing, listHealQueue } from '../src/services/crmHealing.service.js';
import { pool } from '../src/config/db.js';
const q = async (s,p=[]) => (await pool.query(s,p)).rows;
const L = '─'.repeat(58);
console.log(L + '\n  CRM PIPELINE HEALTH CHECK\n' + L);

console.log('\n1) LIVE DATA FLOW  (exact intraday path: 11→13 Jun)');
try { const r = await syncRange('2026-06-11','2026-06-13','verify-live-flow');
  console.log(`   ✓ WORKS — inserted=${r.inserted} updated=${r.updated} skipped=${r.skipped}`);
} catch(e){ console.log('   ✗ FAILED:', e.message); }

console.log('\n2) AUTO-HEAL  (gap detector + queue)');
try { const d = await detectAndQueueMissing();
  const active = await listHealQueue({status:'active', limit:50});
  const stuck = active.filter(x=>x.status==='stuck');
  console.log(`   ✓ detector ran — newly queued=${d.queued}, active=${active.length}, stuck=${stuck.length}`);
  for (const s of stuck.slice(0,5)) console.log(`      stuck: ${s.branch_code} ${String(s.created_date).slice(0,7)}`);
} catch(e){ console.log('   ✗ FAILED:', e.message); }

console.log('\n3) BACKFILL / HISTORY  (month coverage, any gap?)');
const [b] = await q(`SELECT to_char(min(created_date),'YYYY-MM') lo, to_char(max(created_date),'YYYY-MM') hi, count(*)::int n FROM crm.customers`);
const gaps = await q(`WITH months AS (SELECT to_char(created_date,'YYYY-MM') m FROM crm.customers GROUP BY 1),
   bnd AS (SELECT date_trunc('month',min(created_date)) lo, date_trunc('month',max(created_date)) hi FROM crm.customers),
   ser AS (SELECT to_char(generate_series(lo,hi,interval '1 month'),'YYYY-MM') m FROM bnd)
   SELECT s.m FROM ser s LEFT JOIN months mo ON mo.m=s.m WHERE mo.m IS NULL ORDER BY s.m`);
const [flags] = await q(`SELECT count(*)::int n FROM crm.system_flags WHERE flag LIKE 'backfill_%_done'`);
console.log(`   range: ${b.lo} → ${b.hi}  |  ${b.n} customers  |  ${flags.n} months backfilled`);
console.log(`   gaps (months with 0 data): ${gaps.length ? gaps.map(g=>g.m).join(', ') : 'NONE ✓'}`);

console.log('\n4) SYNC LOG  (recent)');
for (const r of await q(`SELECT status, sync_kind, source FROM crm.sync_log ORDER BY id DESC LIMIT 6`))
  console.log(`   [${r.status}] ${r.sync_kind} src=${r.source}`);
console.log('\n' + L);
await pool.end();
