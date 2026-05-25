import 'dotenv/config';
import { pool } from '../src/config/db.js';
const r = await pool.query(`UPDATE vendors.products SET status = 'approved', updated_at = NOW() WHERE status = 'ordered' RETURNING id, vendor_tag_id, name`);
console.log('Flipped', r.rowCount, 'products from ordered → approved');
r.rows.forEach(p => console.log(' -', p.id, p.vendor_tag_id, p.name));
await pool.end();
