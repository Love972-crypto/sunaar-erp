/* Verify all three pipelines (sales/payments/crm) have the same set of
   data-flow tables — so nothing can be missed silently. */
import 'dotenv/config';
import { pool } from '../src/config/db.js';

const REQUIRED = [
    { logical: 'master data',         sales: 'transactions',         payments: 'collections',       crm: 'customers'        },
    { logical: 'sync_log',            sales: 'sync_log',             payments: 'sync_log',          crm: 'sync_log'         },
    { logical: 'system_flags',        sales: 'system_flags',         payments: 'system_flags',      crm: 'system_flags'     },
    { logical: 'branch_day_sync',     sales: 'branch_day_sync',      payments: 'branch_day_sync',   crm: 'branch_day_sync'  },
    { logical: 'branch_heal_queue',   sales: 'branch_heal_queue',    payments: 'branch_heal_queue', crm: 'branch_heal_queue'},
    { logical: 'rso_changes',         sales: 'rso_changes',          payments: 'rso_changes',       crm: 'rso_changes'      },
    { logical: 'rso_change_reviews',  sales: 'rso_change_reviews',   payments: 'rso_change_reviews',crm: 'rso_change_reviews'},
];

const exists = async (schema, table) => {
    const r = await pool.query(`
        SELECT 1 FROM information_schema.tables
         WHERE table_schema = $1 AND table_name = $2 AND table_type = 'BASE TABLE'
    `, [schema, table]);
    return r.rowCount > 0;
};

const rowCount = async (schema, table) => {
    try {
        const r = await pool.query(`SELECT COUNT(*)::bigint AS n FROM ${schema}.${table}`);
        return Number(r.rows[0].n);
    } catch { return -1; }
};

console.log('\nPipeline parity audit\n=====================');
console.log(`${'Concept'.padEnd(22)} | ${'sales'.padEnd(8)} | ${'payments'.padEnd(8)} | ${'crm'.padEnd(8)}`);
console.log('-'.repeat(65));

let allOk = true;
for (const row of REQUIRED) {
    const checks = await Promise.all([
        exists('sales',    row.sales),
        exists('payments', row.payments),
        exists('crm',      row.crm),
    ]);
    const ok = checks.every(Boolean);
    if (!ok) allOk = false;
    const m = (b) => b ? '✓' : '✗';
    console.log(`${row.logical.padEnd(22)} | ${m(checks[0]).padEnd(8)} | ${m(checks[1]).padEnd(8)} | ${m(checks[2]).padEnd(8)}`);
}
console.log('-'.repeat(65));
console.log(allOk ? '✓ Full parity — every pipeline has all 7 tables.' : '✗ Parity broken — fix the rows marked ✗');

console.log('\nRow counts (sanity)\n===================');
console.log(`${'Concept'.padEnd(22)} | ${'sales'.padEnd(10)} | ${'payments'.padEnd(10)} | ${'crm'.padEnd(10)}`);
console.log('-'.repeat(65));
for (const row of REQUIRED) {
    const counts = await Promise.all([
        rowCount('sales',    row.sales),
        rowCount('payments', row.payments),
        rowCount('crm',      row.crm),
    ]);
    const fmt = (n) => n < 0 ? 'N/A' : n.toLocaleString('en-IN');
    console.log(`${row.logical.padEnd(22)} | ${fmt(counts[0]).padEnd(10)} | ${fmt(counts[1]).padEnd(10)} | ${fmt(counts[2]).padEnd(10)}`);
}

await pool.end();
