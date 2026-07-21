import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from '../src/config/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const run = async () => {
    const files = [
        '00-schemas.sql',           // create schemas + move public tables into them
        'schema.sql',
        'training-schema.sql',      // Training & Resources catalogue + engagement sessions
        'sales-schema.sql',
        'payments-schema.sql',
        'payments-views.sql',
        'crm-schema.sql',
        'vendors-schema.sql',       // vendor module: accounts, products, orders, audit
        'targets-schema.sql',       // Target vs Achievement: schemes, heads, store/rso targets
        'collections-schema.sql',   // RSO collection pipeline (SP_RSO_Daily_Performance)
        'kitty-schema.sql',         // Kitty saving-scheme pipeline (SP_RSO-Wise-New-AND-PreMatured-Reports_HO)
        'orders-schema.sql',        // Advance-order status pipeline (SP_ADVPROORDERSTATUSREPORTS_AllBranchsInHo)
        'google-reviews-schema.sql',     // Google-review exports + n8n ingest_review()
        'customer-reference-schema.sql', // Showroom referral register + n8n ingest_referral()
    ];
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
    if (err.detail)   console.error('   detail :', err.detail);
    if (err.hint)     console.error('   hint   :', err.hint);
    if (err.where)    console.error('   where  :', err.where);
    if (err.position) console.error('   pos    :', err.position);
    if (err.routine)  console.error('   routine:', err.routine);
    process.exit(1);
});
