/* Recover / import customers into crm.customers from an Excel/CSV export of
   the JewelDB "new customers" data — WITHOUT the stored procedure.
   Use this when the upstream SP is unavailable: export the missed customers
   from JewelDB, then load them here. Reuses the SAME normalization + UPSERT
   as the live sync (crmStorage.storeReportRows), so it is dedup-safe and
   idempotent — re-running the same file changes nothing.

   Usage:
     node scripts/import-crm-customers.mjs <file.xlsx|file.csv> [--dry]

   Expected columns (header names from the SP export; case-insensitive,
   common aliases handled by the storage layer):
     BRANCH (showroom code) | CUSTID | DATE | NAME | MOBILE | EMAIL |
     ADDRESS | BIRTHDAY | ANNIVERSARY | MARITALSTATUS | GSTNO | BILLING |
     KITTY | RSONAME
   "Total" subtotal rows and unknown branch codes are skipped + reported
   (never guessed). */

import 'dotenv/config';
import path from 'node:path';
import xlsx from 'xlsx';
import { storeReportRows } from '../src/services/crmStorage.service.js';
import { pool } from '../src/config/db.js';

const args = process.argv.slice(2).filter(Boolean);
const dry = args.includes('--dry');
const file = args.find((a) => !a.startsWith('--'));
if (!file) {
    console.error('Usage: node scripts/import-crm-customers.mjs <file.xlsx|file.csv> [--dry]');
    process.exit(1);
}

const main = async () => {
    const abs = path.resolve(file);
    console.log('━'.repeat(64));
    console.log(`  CRM customer recovery import ${dry ? '(DRY RUN — no writes)' : ''}`);
    console.log(`  file: ${abs}`);
    console.log('━'.repeat(64));

    const wb = xlsx.readFile(abs, { cellDates: true });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = xlsx.utils.sheet_to_json(ws, { defval: '', raw: true });
    console.log(`rows in sheet: ${rows.length}`);
    if (!rows.length) { console.log('Nothing to do.'); await pool.end(); process.exit(0); }
    console.log('detected columns:', Object.keys(rows[0]).join(', '));

    if (dry) {
        console.log('\nDRY RUN — first row sample:', JSON.stringify(rows[0]).slice(0, 300));
        console.log('Re-run without --dry to UPSERT into crm.customers.');
        await pool.end();
        process.exit(0);
    }

    /* storeReportRows does: drop Total rows, resolve BRANCH→branch_id (skip+
       report unknown), normalize dates / 'na' emails, parse RSONAME, and
       UPSERT (dedup by branch_id+cust_id). Returns counts. */
    const r = await storeReportRows(rows, 'excel-recovery');
    console.log('\n[result]');
    console.log(`  inserted: ${r.inserted}`);
    console.log(`  updated:  ${r.updated}`);
    console.log(`  skipped:  ${r.skipped}`);
    if (r.unresolvedBranches?.length) console.log(`  unresolved branches: ${r.unresolvedBranches.join(', ')}`);
    console.log('\n✓ Recovery import done (idempotent — safe to re-run).');
    await pool.end();
};

main().catch((err) => { console.error('\nIMPORT FAILED:', err.message); process.exit(1); });
