/* Quick diagnostic — list products, their photos, and order item snapshots
   to see why an order item shows a broken image. */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { pool } from '../src/config/db.js';
import { UPLOAD_ROOT } from '../src/utils/imagePipeline.js';

const main = async () => {
    console.log('UPLOAD_ROOT =', UPLOAD_ROOT);
    console.log('exists on disk?', fs.existsSync(UPLOAD_ROOT));
    console.log();

    const products = await pool.query(`
        SELECT id, vendor_id, vendor_tag_id, name, status,
               (SELECT COUNT(*)::int FROM vendors.product_photos WHERE product_id = p.id) AS photo_count
          FROM vendors.products p
         ORDER BY id`);
    console.log('-- products --');
    for (const p of products.rows) {
        console.log(`  id=${p.id} vendor=${p.vendor_id} tag=${p.vendor_tag_id} name="${p.name}" status=${p.status} photos=${p.photo_count}`);
    }
    console.log();

    const photos = await pool.query(`
        SELECT id, product_id, file_path
          FROM vendors.product_photos
         ORDER BY product_id, sort_order, id`);
    console.log('-- product_photos --');
    for (const ph of photos.rows) {
        const abs = path.join(UPLOAD_ROOT, ph.file_path);
        console.log(`  id=${ph.id} product=${ph.product_id} path="${ph.file_path}" exists=${fs.existsSync(abs)}`);
    }
    console.log();

    const items = await pool.query(`
        SELECT id, order_id, product_id, snapshot_name, snapshot_primary_photo
          FROM vendors.order_items
         ORDER BY order_id, id`);
    console.log('-- order_items --');
    for (const it of items.rows) {
        const has = !!it.snapshot_primary_photo;
        const abs = has ? path.join(UPLOAD_ROOT, it.snapshot_primary_photo) : '';
        console.log(`  id=${it.id} order=${it.order_id} product=${it.product_id} name="${it.snapshot_name}" snapshot_photo="${it.snapshot_primary_photo}" exists=${has ? fs.existsSync(abs) : 'n/a (null)'}`);
    }

    await pool.end();
};

main().catch((err) => { console.error(err); process.exit(1); });
