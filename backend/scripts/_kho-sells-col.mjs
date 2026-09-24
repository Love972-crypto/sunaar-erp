import 'dotenv/config';
import { pool } from '../src/config/db.js';
const { rows } = await pool.query(`
  SELECT column_name FROM information_schema.columns
  WHERE table_schema='core' AND table_name='branches' AND column_name='sells'`);
console.log(rows);
await pool.end();
