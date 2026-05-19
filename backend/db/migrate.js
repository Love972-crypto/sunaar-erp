import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from '../src/config/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const run = async () => {
    const files = ['schema.sql', 'sales-schema.sql', 'payments-schema.sql', 'payments-views.sql'];
    for (const f of files) {
        const fullPath = path.join(__dirname, f);
        if (!fs.existsSync(fullPath)) continue;
        const sql = fs.readFileSync(fullPath, 'utf8');
        console.log(`→ Applying ${f} ...`);
        await pool.query(sql);
        console.log(`✓ ${f} applied.`);
    }
    await pool.end();
};

run().catch((err) => {
    console.error('✗ Migration failed:', err.message);
    process.exit(1);
});
