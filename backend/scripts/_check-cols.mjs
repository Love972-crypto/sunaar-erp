import 'dotenv/config';
import { pool } from '../src/config/db.js';
const r = await pool.query(`SELECT column_name FROM information_schema.columns WHERE table_schema='inventory' AND table_name='stock_snapshots' ORDER BY ordinal_position`);
console.log(r.rows.map(x => x.column_name).join('\n'));
await pool.end();
