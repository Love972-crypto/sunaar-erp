import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from '../src/config/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const run = async () => {
    const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
    console.log('→ Applying schema.sql ...');
    await pool.query(sql);
    console.log('✓ Schema applied.');
    await pool.end();
};

run().catch((err) => {
    console.error('✗ Migration failed:', err.message);
    process.exit(1);
});
