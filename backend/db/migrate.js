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
        'integrations-schema.sql', // encrypted external-service connections (WhatsApp Business)
        'ai-chat-schema.sql',      // owner-approved integrations schema; fixed seven-day chat retention
        'vendors-schema.sql',       // vendor module: accounts, products, orders, audit
        'targets-schema.sql',       // Target vs Achievement: schemes, heads, store/rso targets
        'collections-schema.sql',   // RSO collection pipeline (SP_RSO_Daily_Performance)
        'kitty-schema.sql',         // Kitty saving-scheme pipeline (SP_RSO-Wise-New-AND-PreMatured-Reports_HO)
        'orders-schema.sql',        // Advance-order status pipeline (SP_ADVPROORDERSTATUSREPORTS_AllBranchsInHo)
        'google-reviews-schema.sql',     // Google-review exports + n8n ingest_review()
        'customer-reference-schema.sql', // Showroom referral register + n8n ingest_referral()
        /* Branch roster — core.branches.opened_on + core.v_active_branches.
           MUST stay last: the view's active_since reads sales.transactions,
           inventory.stock_snapshots, payments.collections and
           collections.daily_performance, so every one of those schemas has
           to exist first.
           Fully idempotent (ADD COLUMN IF NOT EXISTS / CREATE OR REPLACE
           VIEW / CREATE INDEX IF NOT EXISTS), so it is safe on every deploy.
           Listed here rather than left in migrations/ because the app now
           depends on the view at boot — six healers, the Sales Overview
           roster, Stock Norms coverage and Targets all query it, and a
           deploy that skipped it would 500 those pages. */
        'migrations/2026_08_19_branch_roster.sql',
        /* General CRM calling persistence — crm.call_tasks / call_events /
           contact_preferences / call_rules. Additive and idempotent; drops
           nothing and leaves crm.scheme_call_* and crm.celebrations untouched.
           After the roster because call_tasks/call_events/contact_preferences
           reference core.branches(id). */
        'migrations/2026_09_11_crm_general_calling.sql',
        /* Replay guard for the scheme/kitty calling register: one nullable
           column + a partial unique index on crm.scheme_call_events. Additive
           and idempotent; existing rows keep a NULL key and stay valid. */
        'migrations/2026_09_12_scheme_call_idempotency.sql',
        /* Lets the daily ledger record a PARTIAL run. Widens one CHECK
           constraint on analytics.ledger_sync_log; drops nothing and every
           existing row stays valid. Without it a single missing showroom
           throws on the audit UPDATE and takes the whole ledger run down,
           which is precisely the case the ledger exists to report. */
        'migrations/2026_09_12_ledger_partial_status.sql',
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
