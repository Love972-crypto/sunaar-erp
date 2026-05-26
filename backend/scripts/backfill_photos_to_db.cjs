/*
 * One-shot: copy filesystem photos into vendors.product_photos.file_data (BYTEA).
 * Safe to re-run (skips rows that already have file_data).
 *
 * Run on VPS (where /opt/sunaar-erp/uploads has the files):
 *   cd /opt/sunaar-erp/backend && node scripts/backfill_photos_to_db.cjs
 *
 * Run on local if you also have local files:
 *   cd backend && node scripts/backfill_photos_to_db.cjs
 *
 * Skips: rows where file_data IS NOT NULL (already done), rows whose
 * file_path starts with 'db/' (already DB-native — no disk file expected),
 * and rows whose file is missing on disk (logged as missing_file).
 *
 * After a clean run on the VPS you can remove the on-disk files —
 * /api/photos/:id will serve everything from the DB BYTEA payload.
 * KEEP A BACKUP of /opt/sunaar-erp/uploads/vendor-products until you
 * have verified the DB carries every byte you care about.
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs   = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');

const pool = new Pool({
    host:     process.env.DB_HOST,
    port:     Number(process.env.DB_PORT),
    database: process.env.DB_NAME,
    user:     process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    ssl:      process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
});

const UPLOAD_ROOT = process.env.UPLOAD_ROOT
    ? path.resolve(process.env.UPLOAD_ROOT)
    : path.resolve(__dirname, '..', '..', 'uploads');

(async () => {
    console.log('━'.repeat(60));
    console.log('  Vendor photo backfill — disk → BYTEA');
    console.log('━'.repeat(60));
    console.log(`  UPLOAD_ROOT : ${UPLOAD_ROOT}`);
    console.log(`  UPLOAD_ROOT exists? ${fs.existsSync(UPLOAD_ROOT)}`);

    const { rows } = await pool.query(`
        SELECT id, file_path
          FROM vendors.product_photos
         WHERE file_data IS NULL
           AND file_path IS NOT NULL
           AND file_path NOT LIKE 'db/%'
         ORDER BY id`);
    console.log(`  Candidates  : ${rows.length}`);

    let ok = 0, missing = 0, errors = 0;
    for (const r of rows) {
        const abs = path.join(UPLOAD_ROOT, ...r.file_path.split('/'));
        try {
            if (!fs.existsSync(abs)) {
                missing += 1;
                continue;
            }
            const buf = fs.readFileSync(abs);
            await pool.query(
                `UPDATE vendors.product_photos
                    SET file_data       = $1,
                        mime_type       = COALESCE(mime_type, 'image/webp'),
                        file_size_bytes = COALESCE(file_size_bytes, $2)
                  WHERE id = $3`,
                [buf, buf.length, r.id],
            );
            ok += 1;
            if (ok % 25 === 0) console.log(`    ${ok} backfilled...`);
        } catch (e) {
            console.error(`    id=${r.id} error: ${e.message}`);
            errors += 1;
        }
    }
    console.log(`\n  Done. ok=${ok}, missing_file=${missing}, errors=${errors}`);

    /* Post-run sanity: how many rows still need help? */
    const remain = await pool.query(`
        SELECT COUNT(*) FILTER (WHERE file_data IS NULL)     AS still_disk_only,
               COUNT(*) FILTER (WHERE file_data IS NOT NULL) AS now_in_db,
               COUNT(*)                                       AS total
          FROM vendors.product_photos`);
    const x = remain.rows[0];
    console.log(`  Photo rows  : total=${x.total}, in-DB=${x.now_in_db}, still-disk-only=${x.still_disk_only}`);

    await pool.end();
})().catch((e) => { console.error(e); process.exit(1); });
