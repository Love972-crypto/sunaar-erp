/* Re-parse RSO name + emp_code on every crm.customers row using the
   updated robust parser (handles - , / _ space separators + reverse
   order). Uses `raw_row` JSONB so we re-extract from the original SP
   row, not from already-cleaned values.

   Idempotent: rows whose current values already match the new parse are
   left alone. */
import 'dotenv/config';
import { pool } from '../src/config/db.js';

const parseRso = (raw) => {
    if (raw === null || raw === undefined) return { name: null, emp_code: null, raw: null };
    const s = String(raw).trim();
    if (!s) return { name: null, emp_code: null, raw: null };
    let m = s.match(/^(.+?)[\s,/_\-]+(\d+)\s*$/);
    if (m) return { name: m[1].trim() || null, emp_code: Number(m[2]), raw: s };
    m = s.match(/^(\d+)[\s,/_\-]+(.+)$/);
    if (m) return { name: m[2].trim() || null, emp_code: Number(m[1]), raw: s };
    return { name: s, emp_code: null, raw: s };
};

const pickCi = (row, ...names) => {
    if (!row || typeof row !== 'object') return null;
    const keys = Object.keys(row);
    for (const want of names) {
        const k = keys.find((kk) => kk.toLowerCase() === want.toLowerCase());
        if (k !== undefined && row[k] !== null && row[k] !== undefined && row[k] !== '') return row[k];
    }
    return null;
};

const CHUNK = 1000;

const run = async () => {
    const { rows: [c] } = await pool.query(`
        SELECT
            COUNT(*)                                         AS total,
            COUNT(*) FILTER (WHERE rso_emp_code IS NULL)     AS missing_emp,
            COUNT(*) FILTER (WHERE rso_name IS NULL OR rso_name = '') AS missing_name,
            COUNT(*) FILTER (WHERE raw_row IS NOT NULL)      AS have_raw
          FROM crm.customers
    `);
    console.log(`crm.customers total=${c.total}  missing_emp=${c.missing_emp}  missing_name=${c.missing_name}  have_raw=${c.have_raw}`);

    let lastId = 0;
    let scanned = 0;
    let updated = 0;
    while (true) {
        const { rows } = await pool.query(`
            SELECT id, raw_row, rso_name, rso_emp_code, rso_name_raw
              FROM crm.customers
             WHERE id > $1 AND raw_row IS NOT NULL
             ORDER BY id
             LIMIT $2
        `, [lastId, CHUNK]);
        if (!rows.length) break;

        for (const r of rows) {
            scanned++;
            lastId = r.id;
            const rawRso = pickCi(r.raw_row, 'rsoname', 'rso_name', 'rso');
            const parsed = parseRso(rawRso);
            /* Only update if anything actually changed. */
            const changedName    = parsed.name     && parsed.name     !== r.rso_name;
            const changedEmp     = parsed.emp_code && parsed.emp_code !== r.rso_emp_code;
            const changedRaw     = parsed.raw      && parsed.raw      !== r.rso_name_raw;
            if (!changedName && !changedEmp && !changedRaw) continue;
            await pool.query(`
                UPDATE crm.customers
                   SET rso_name     = COALESCE($2, rso_name),
                       rso_emp_code = COALESCE($3, rso_emp_code),
                       rso_name_raw = COALESCE($4, rso_name_raw)
                 WHERE id = $1
            `, [r.id, parsed.name, parsed.emp_code, parsed.raw]);
            updated++;
        }
        process.stdout.write(`  scanned=${scanned}  updated=${updated}\r`);
    }
    console.log(`\n✓ done. scanned=${scanned}  updated=${updated}`);

    const { rows: [c2] } = await pool.query(`
        SELECT
            COUNT(*) FILTER (WHERE rso_emp_code IS NULL) AS still_missing_emp
          FROM crm.customers
    `);
    console.log(`after: still_missing_emp=${c2.still_missing_emp} (rows with no emp code in SP — correctly NULL)`);

    /* Show 10 samples so user can eyeball the parse. */
    const sample = await pool.query(`
        SELECT rso_name_raw, rso_name, rso_emp_code
          FROM crm.customers
         WHERE rso_name_raw IS NOT NULL
         ORDER BY id DESC
         LIMIT 10
    `);
    console.log('\nSample parsed rows (latest 10):');
    for (const r of sample.rows) {
        console.log(`  raw="${r.rso_name_raw}"  →  rso_name="${r.rso_name}"  rso_emp_code=${r.rso_emp_code ?? 'NULL'}`);
    }

    await pool.end();
};

run().catch((err) => {
    console.error('✗ Backfill failed:', err.message);
    process.exit(1);
});
