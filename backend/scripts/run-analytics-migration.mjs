#!/usr/bin/env node
/*
   run-analytics-migration.mjs

   One-shot runner for the analytics schema migration.
   Runs backend/db/migrations/2026_05_28_analytics_ledger.sql against
   the configured Postgres pool (Hostinger VPS per .env).

   Safe to re-run: every CREATE uses IF NOT EXISTS + wrapped in BEGIN/COMMIT.

   Usage:
     node backend/scripts/run-analytics-migration.mjs
*/

import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from '../src/config/db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname  = path.dirname(__filename);

const MIGRATIONS = [
    '2026_05_28_inventory_parity.sql',
    '2026_05_28_stock_uk_branch_fix.sql',
    '2026_05_28_analytics_ledger.sql',
];

const run = async () => {
    try {
        for (const fname of MIGRATIONS) {
            const fpath = path.resolve(__dirname, '..', 'db', 'migrations', fname);
            if (!fs.existsSync(fpath)) {
                console.error(`✗ Missing: ${fpath}`);
                process.exitCode = 1;
                continue;
            }
            const sql = fs.readFileSync(fpath, 'utf8');
            console.log(`\n─── Running: ${fname} (${sql.length} chars) ───`);
            try {
                await pool.query(sql);
                console.log(`✓ ${fname} applied successfully`);
            } catch (err) {
                console.error(`✗ ${fname} FAILED: ${err.message}`);
                console.error(`   code=${err.code} position=${err.position}`);
                process.exitCode = 1;
            }
        }

        /* Quick sanity check — list inventory + analytics tables. */
        console.log('\n─── Schema verification ───');
        const tables = await pool.query(`
            SELECT table_schema, table_name
              FROM information_schema.tables
             WHERE table_schema IN ('analytics','inventory')
             ORDER BY table_schema, table_name
        `);
        console.table(tables.rows);

        const constraint = await pool.query(`
            SELECT pg_get_constraintdef(oid) AS definition
              FROM pg_constraint
             WHERE conrelid = 'inventory.stock_snapshots'::regclass
               AND conname  = 'stock_snapshots_snapshot_date_tag_branch_key'
        `);
        if (constraint.rowCount === 0) {
            console.warn('⚠  stock_snapshots_snapshot_date_tag_branch_key NOT FOUND — UK fix may not have applied.');
        } else {
            console.log('✓ Stock UK constraint:', constraint.rows[0].definition);
        }

        console.log('\nAll done.\n');
    } catch (err) {
        console.error('FATAL:', err);
        process.exitCode = 1;
    } finally {
        await pool.end();
    }
};

run();
