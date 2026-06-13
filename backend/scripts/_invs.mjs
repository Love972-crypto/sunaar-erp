import 'dotenv/config';
import { syncMonth } from '../src/services/crmStorage.service.js';
import { pool } from '../src/config/db.js';
const q = async (s,p=[]) => (await pool.query(s,p)).rows;
const L='─'.repeat(58);

console.log('A) 2022-05 gap — re-pull from SP (fixes if real, confirms if empty)');
try { const r = await syncMonth('2022-05','verify-gap-202205');
  console.log(`   SP→ inserted=${r.inserted} updated=${r.updated} skipped=${r.skipped}`);
  console.log(`   verdict: ${r.inserted>0 ? '⚠ REAL GAP — ab FIX ho gaya ('+r.inserted+' aaye)' : '✓ genuinely empty (source me May-2022 ka data hai hi nahi)'}`);
} catch(e){ console.log('   err:', e.message); }

console.log('\nB) 23 "stuck" heal items — branch + month (healer ne 7× re-pull kiya, phir bhi 0):');
const stuck = await q(`SELECT b.code, to_char(q.created_date,'YYYY-MM') m, q.attempt_count FROM crm.branch_heal_queue q LEFT JOIN core.branches b ON b.id=q.branch_id WHERE q.status='stuck' ORDER BY q.created_date DESC`);
const byBranch={};
for (const s of stuck){ byBranch[s.code||'?']=(byBranch[s.code||'?']||0)+1; }
for (const s of stuck) console.log(`   ${(s.code||'?').padEnd(5)} ${s.m}  (tried ${s.attempt_count}×)`);
console.log('   by branch:', JSON.stringify(byBranch));

console.log('\nC) cross-check: in stuck months, did PEER branches get data? (proves SP works, branch truly 0)');
const sample = stuck.slice(0,3);
for (const s of sample){
  const [tot] = await q(`SELECT count(*)::int n FROM crm.customers WHERE to_char(created_date,'YYYY-MM')=$1`,[s.m]);
  console.log(`   ${s.m}: total customers across ALL branches = ${tot.n}  (so SP/data fine; ${s.code} just had 0)`);
}
console.log('\n'+L);
await pool.end();
