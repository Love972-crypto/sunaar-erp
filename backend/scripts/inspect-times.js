import 'dotenv/config';
import { pool } from '../src/config/db.js';

const main = async () => {
    const r = await pool.query(`
        SELECT 'product' AS kind, id, name, created_at FROM vendors.products
        UNION ALL
        SELECT 'photo' AS kind, id, file_path, created_at FROM vendors.product_photos
        UNION ALL
        SELECT 'order' AS kind, id, order_no, created_at FROM vendors.orders
        ORDER BY created_at`);
    for (const row of r.rows) {
        console.log(`${row.created_at.toISOString()}  ${row.kind.padEnd(8)} id=${row.id}  ${row.name}`);
    }
    await pool.end();
};
main().catch((e) => { console.error(e); process.exit(1); });
