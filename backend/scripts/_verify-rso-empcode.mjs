import { pool } from '../src/config/db.js';
const pm = (process.argv[2] || '2026-06') + '-01';
// canonical parser (same regex used in targets/kitty/collections)
const parseEmp = (raw) => {
  const s = String(raw || '').trim(); if (!s) return null;
  let m = s.match(/^(.+?)[\s,/_\-]+(\d+)\s*$/); if (m) return Number(m[2]);
  m = s.match(/^(\d+)[\s,/_\-]+(.+)$/); if (m) return Number(m[1]);
  return null;
};
const run = async () => {
  console.log(`\n=== RSO emp-code identity check for ${pm} ===\n`);

  // 1. KITTY: same emp-code key across multiple showrooms
  const k = await pool.query(`SELECT rso_key, array_agg(DISTINCT code ORDER BY code) codes, SUM(new_value_total) v
    FROM kitty.monthly_performance WHERE period_month=$1 AND rso_key IS NOT NULL
    GROUP BY rso_key HAVING COUNT(DISTINCT code)>1 ORDER BY SUM(new_value_total) DESC`, [pm]);
  console.log(`KITTY: RSOs active in >1 showroom but ONE emp-code key — ${k.rows.length} found`);
  for (const r of k.rows.slice(0,8)) console.log(`  ${r.rso_key}  showrooms=[${r.codes}]  kitty=₹${Math.round(r.v).toLocaleString('en-IN')}`);

  // 2. SALES: derive emp code, find ones spanning >1 showroom
  const s = await pool.query(`SELECT rsoname, code, SUM(finalsalepricewithtax) v
    FROM sales.transactions WHERE sale_date>=$1 AND sale_date<($1::date+INTERVAL '1 month')
      AND rsoname IS NOT NULL AND TRIM(rsoname)<>'' GROUP BY rsoname, code`, [pm]);
  const byEmp = new Map(); let noEmp = 0;
  for (const r of s.rows){ const e=parseEmp(r.rsoname); if(e==null){noEmp++;continue;} const c=byEmp.get(e)||{codes:new Set(),names:new Set(),v:0}; c.codes.add(r.code); c.names.add(r.rsoname); c.v+=Number(r.v); byEmp.set(e,c); }
  const span = [...byEmp].filter(([,c])=>c.codes.size>1);
  console.log(`\nSALES: emp codes spanning >1 showroom — ${span.length} found`);
  for (const [e,c] of span.slice(0,8)) console.log(`  E:${e}  showrooms=[${[...c.codes]}]  names=[${[...c.names]}]  sale=₹${Math.round(c.v).toLocaleString('en-IN')}`);
  console.log(`  sales rsonames WITHOUT emp code (untrackable → missing-emp alert): ${noEmp}`);

  // 3. cross-source key consistency
  const kk = new Set(k.rows.map(r=>r.rso_key));
  const kAll = await pool.query(`SELECT DISTINCT rso_key FROM kitty.monthly_performance WHERE period_month=$1 AND rso_key IS NOT NULL`,[pm]);
  const col = await pool.query(`SELECT DISTINCT rso_key FROM collections.daily_performance WHERE collection_date>=$1 AND collection_date<($1::date+INTERVAL '1 month') AND rso_key IS NOT NULL`,[pm]).catch(()=>({rows:[]}));
  const salesKeys = new Set([...byEmp.keys()].map(e=>`E:${e}`));
  const kitKeys = new Set(kAll.rows.map(r=>r.rso_key));
  const colKeys = new Set(col.rows.map(r=>r.rso_key));
  const inAll = [...salesKeys].filter(x=>kitKeys.has(x));
  console.log(`\nCROSS-SOURCE: keys in BOTH sales & kitty = ${inAll.length} (all share identical 'E:<code>' format) e.g. ${inAll.slice(0,6).join(', ')}`);
  console.log(`  sales keys=${salesKeys.size}  kitty keys=${kitKeys.size}  collection keys=${colKeys.size}`);
  // any key format anomaly? (non E:<digits>)
  const bad = [...salesKeys, ...kitKeys, ...colKeys].filter(x=>!/^E:\d+$/.test(x));
  console.log(`  malformed keys (should be 0): ${bad.length}${bad.length?' -> '+bad.slice(0,5):''}`);
  await pool.end();
};
run().catch(e=>{console.error('ERR',e.message);process.exit(1)});
