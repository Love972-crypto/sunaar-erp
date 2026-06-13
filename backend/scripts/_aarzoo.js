import 'dotenv/config'; import { pool } from '../src/config/db.js';
const FROM='2026-06-01', TO='2026-06-13';
// find Aarzoo emp code(s)
const who = await pool.query(`SELECT DISTINCT rso_emp_code, rso_name FROM crm.customers WHERE rso_name ILIKE '%aarzoo%' OR rso_emp_code=153`);
console.log('Aarzoo identity:', who.rows);
const emp = 153;
const dummy = `regexp_replace(COALESCE(mobile,''),'\D','','g') ~ '^(\d)\1{9}$'`;
const rows = await pool.query(`
  SELECT cust_id, to_char(created_date,'DD-Mon-YY') cd, mobile, email, address,
         to_char(birthday,'DD-Mon-YY') dob, to_char(anniversary,'DD-Mon-YY') doa, marital_status,
         crm.valid_mobile(mobile) v_mob,
         (email IS NOT NULL AND email ~* '^[^@ ]+@[^@ ]+\.[^@ ]+$') v_email,
         (address IS NOT NULL AND length(btrim(address))>=12) v_addr,
         (birthday IS NOT NULL AND birthday < created_date) v_dob,
         (anniversary IS NOT NULL AND anniversary < created_date) v_doa,
         (marital_status IS NOT NULL AND btrim(marital_status)<>'') v_mar,
         (UPPER(btrim(COALESCE(marital_status,'')))='MARRIED') is_married,
         (${dummy}) is_dummy
    FROM crm.customers
   WHERE rso_emp_code=$1 AND created_date BETWEEN $2::date AND $3::date
   ORDER BY created_date, cust_id`, [emp, FROM, TO]);
console.log(`\nAarzoo customers ${FROM}..${TO}: ${rows.rows.length} total`);
let real=0, married=0;
for (const r of rows.rows){
  if(r.is_dummy){ console.log(`  [DUMMY-excluded] cust ${r.cust_id} mob=${r.mobile}`); continue; }
  real++; if(r.is_married) married++;
  console.log(`  ID ${r.cust_id} (${r.cd}) ${r.is_married?'MARRIED':r.marital_status||'(blank)'}`);
  console.log(`     mob ${r.mobile||'-'} [${r.v_mob?'OK':'X'}] | email ${r.email||'-'} [${r.v_email?'OK':'X'}] | addr(${(r.address||'').length}c)[${r.v_addr?'OK':'X'}] | DOB ${r.dob||'-'}[${r.v_dob?'OK':'X'}] | DOA ${r.doa||'-'}[${r.is_married?(r.v_doa?'OK':'X'):'N/A'}] | marital[${r.v_mar?'OK':'X'}]`);
}
console.log(`\nSUMMARY (real, dummy excluded): IDs=${real}  married=${married}`);
await pool.end();
