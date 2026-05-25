/* One-shot wipe of the vendors module. Run with:
     node scripts/wipe-vendors.js
   Truncates 7 tables + clears uploaded photo files on disk. */
import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from '../src/config/db.js';
import { UPLOAD_ROOT } from '../src/utils/imagePipeline.js';

const TABLES = [
    'vendors.order_status_history',
    'vendors.order_items',
    'vendors.orders',
    'vendors.product_photos',
    'vendors.bulk_upload_logs',
    'vendors.products',
    'vendors.accounts',
];

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const main = async () => {
    console.log('━'.repeat(60));
    console.log('  Vendor module wipe');
    console.log('━'.repeat(60));

    /* BEFORE counts */
    console.log('\n[before]');
    for (const t of TABLES) {
        const { rows } = await pool.query(`SELECT COUNT(*)::int AS c FROM ${t}`);
        console.log(`  ${t.padEnd(38)} ${rows[0].c.toString().padStart(8)} rows`);
    }

    /* Truncate in one statement so CASCADE handles FK ordering. */
    const sql = `TRUNCATE ${TABLES.join(', ')} RESTART IDENTITY CASCADE`;
    console.log(`\nrunning: ${sql}`);
    await pool.query(sql);

    /* Disk: nuke <UPLOAD_ROOT>/vendor-products/* */
    const photoDir = path.join(UPLOAD_ROOT, 'vendor-products');
    let filesRemoved = 0;
    try {
        const before = await countFiles(photoDir);
        await fs.rm(photoDir, { recursive: true, force: true });
        await fs.mkdir(photoDir, { recursive: true });
        filesRemoved = before;
    } catch (err) {
        console.warn(`  photo dir cleanup warning: ${err.message}`);
    }
    console.log(`  photo files removed: ${filesRemoved}`);

    /* AFTER counts */
    console.log('\n[after]');
    for (const t of TABLES) {
        const { rows } = await pool.query(`SELECT COUNT(*)::int AS c FROM ${t}`);
        console.log(`  ${t.padEnd(38)} ${rows[0].c.toString().padStart(8)} rows`);
    }

    console.log('\nDone.');
    await pool.end();
};

const countFiles = async (dir) => {
    let n = 0;
    try {
        const entries = await fs.readdir(dir, { withFileTypes: true });
        for (const e of entries) {
            const p = path.join(dir, e.name);
            if (e.isDirectory()) n += await countFiles(p);
            else if (e.isFile()) n += 1;
        }
    } catch { /* missing dir = 0 files */ }
    return n;
};

main().catch((err) => {
    console.error('Wipe failed:', err);
    process.exit(1);
});
