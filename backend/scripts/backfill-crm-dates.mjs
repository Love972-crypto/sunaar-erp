/* Backfill crm.customers.created_date / birthday / anniversary for rows
   inserted BEFORE the date-parser fix. `raw_row` JSONB still has the
   original SP fields — we re-parse those with the current parser logic
   and UPDATE in place. Idempotent + chunked so it can run on a busy DB. */
import 'dotenv/config';
import { pool } from '../src/config/db.js';

const MONTHS = { jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,oct:10,nov:11,dec:12 };

const parseDateOrSentinel = (raw) => {
    if (!raw) return null;
    if (raw instanceof Date) {
        const iso = raw.toISOString().slice(0, 10);
        return iso === '1900-01-01' ? null : iso;
    }
    const s = String(raw).trim();
    let m = s.match(/^(\d{1,2})[\/\-]([A-Za-z]+)[\/\-](\d{4})$/);
    if (m) {
        const mon = MONTHS[m[2].slice(0, 3).toLowerCase()];
        if (!mon) return null;
        const iso = `${m[3]}-${String(mon).padStart(2,'0')}-${String(Number(m[1])).padStart(2,'0')}`;
        return iso === '1900-01-01' ? null : iso;
    }
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
        const iso = s.slice(0, 10);
        return iso === '1900-01-01' ? null : iso;
    }
    m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
    if (m) {
        const iso = `${m[3]}-${String(Number(m[2])).padStart(2,'0')}-${String(Number(m[1])).padStart(2,'0')}`;
        return iso === '1900-01-01' ? null : iso;
    }
    return null;
};

/* Case-insensitive field lookup over a raw_row object. */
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
    /* Count first so the user knows what we're walking into. */
    const { rows: [c] } = await pool.query(`
        SELECT
            COUNT(*) FILTER (WHERE created_date IS NULL AND raw_row IS NOT NULL) AS missing_created,
            COUNT(*) FILTER (WHERE birthday      IS NULL AND raw_row IS NOT NULL) AS missing_birthday,
            COUNT(*) FILTER (WHERE anniversary   IS NULL AND raw_row IS NOT NULL) AS missing_anniv,
            COUNT(*)                                                              AS total
          FROM crm.customers
    `);
    console.log(`crm.customers total=${c.total}  missing_created=${c.missing_created}  missing_birthday=${c.missing_birthday}  missing_anniv=${c.missing_anniv}`);

    let lastId = 0;
    let updated = 0;
    let scanned = 0;
    while (true) {
        const { rows } = await pool.query(`
            SELECT id, raw_row, created_date, birthday, anniversary
              FROM crm.customers
             WHERE id > $1
               AND raw_row IS NOT NULL
               AND (created_date IS NULL OR birthday IS NULL OR anniversary IS NULL)
             ORDER BY id
             LIMIT $2
        `, [lastId, CHUNK]);
        if (!rows.length) break;

        for (const r of rows) {
            scanned++;
            lastId = r.id;
            const raw = r.raw_row;
            const newCreated = r.created_date ?? parseDateOrSentinel(pickCi(raw, 'date', 'created', 'createdate', 'createddate'));
            const newBday    = r.birthday     ?? parseDateOrSentinel(pickCi(raw, 'birthday', 'dob'));
            const newAnniv   = r.anniversary  ?? parseDateOrSentinel(pickCi(raw, 'anniversary'));
            if (
                (newCreated && !r.created_date) ||
                (newBday    && !r.birthday)     ||
                (newAnniv   && !r.anniversary)
            ) {
                await pool.query(`
                    UPDATE crm.customers
                       SET created_date = COALESCE(created_date, $2::date),
                           birthday     = COALESCE(birthday,     $3::date),
                           anniversary  = COALESCE(anniversary,  $4::date)
                     WHERE id = $1
                `, [r.id, newCreated, newBday, newAnniv]);
                updated++;
            }
        }
        process.stdout.write(`  scanned=${scanned}  updated=${updated}\r`);
    }
    console.log(`\n✓ done. scanned=${scanned}  updated=${updated}`);

    const { rows: [c2] } = await pool.query(`
        SELECT
            COUNT(*) FILTER (WHERE created_date IS NULL AND raw_row IS NOT NULL) AS still_missing_created,
            COUNT(*) FILTER (WHERE birthday      IS NULL AND raw_row IS NOT NULL) AS still_missing_birthday,
            COUNT(*) FILTER (WHERE anniversary   IS NULL AND raw_row IS NOT NULL) AS still_missing_anniv
          FROM crm.customers
    `);
    console.log(`after: still_missing_created=${c2.still_missing_created}  still_missing_birthday=${c2.still_missing_birthday}  still_missing_anniv=${c2.still_missing_anniv}`);
    console.log('(remaining missing = rows where the SP itself returned 01-Jan-1900 / no value — correctly NULL)');
    await pool.end();
};

run().catch((err) => {
    console.error('✗ Backfill failed:', err.message);
    process.exit(1);
});
