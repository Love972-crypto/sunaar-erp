#!/usr/bin/env node
/*
   trace-tag.mjs

   Pull full history of a tag across stock_snapshots + sales.transactions.
   Shows every date the tag appeared in stock and every sale/return.

   Usage:
     node backend/scripts/trace-tag.mjs 102558
*/

import 'dotenv/config';
import { pool } from '../src/config/db.js';

const tagArg = process.argv[2];
if (!tagArg) {
    console.error('Usage: node scripts/trace-tag.mjs <TAG_ID>');
    process.exit(1);
}

const run = async () => {
    try {
        const tag = String(tagArg).trim().toUpperCase();

        /* All snapshot appearances — format date as text to avoid TZ drift */
        const stock = await pool.query(`
            SELECT TO_CHAR(snapshot_date, 'YYYY-MM-DD') AS snap_date,
                   _tag_id,
                   _branch_code,
                   _branch_id,
                   _main_category,
                   "NW"      AS net_wt,
                   "Carat"   AS carat,
                   "AGE_HO"  AS age_ho,
                   "VENDERNAME" AS vendor
              FROM inventory.stock_snapshots
             WHERE UPPER(TRIM(_tag_id)) = $1
             ORDER BY snapshot_date ASC
        `, [tag]);

        console.log(`\n══════════════════════════════════════════════════════════`);
        console.log(`  TAG ${tag} — STOCK SNAPSHOT HISTORY (${stock.rowCount} rows)`);
        console.log(`══════════════════════════════════════════════════════════`);
        if (stock.rowCount > 0) {
            console.table(stock.rows.map((r) => ({
                snap_date: r.snap_date,
                branch: r._branch_code,
                category: r._main_category,
                net_wt: r.net_wt,
                carat: r.carat,
                age_ho: r.age_ho,
                vendor: r.vendor,
            })));
            console.log(`  First seen: ${stock.rows[0].snap_date}`);
            console.log(`  Last seen:  ${stock.rows[stock.rowCount - 1].snap_date}`);
            console.log(`  Total snapshot days: ${stock.rowCount}`);
        } else {
            console.log('  Not found in any snapshot.');
        }

        /* All sales / returns */
        const sales = await pool.query(`
            SELECT TO_CHAR(sale_date, 'YYYY-MM-DD') AS sale_date,
                   code           AS branch_code,
                   invno,
                   qty,
                   nw,
                   dmdwt,
                   finalsalepricewithtax AS sale_value,
                   age_in_ho,
                   rsoname,
                   _main_category
              FROM sales.transactions
             WHERE UPPER(TRIM(tagid)) = $1
             ORDER BY sale_date ASC, synced_at ASC
        `, [tag]);

        console.log(`\n══════════════════════════════════════════════════════════`);
        console.log(`  TAG ${tag} — SALES/RETURNS HISTORY (${sales.rowCount} rows)`);
        console.log(`══════════════════════════════════════════════════════════`);
        if (sales.rowCount > 0) {
            console.table(sales.rows.map((r) => ({
                sale_date: r.sale_date,
                branch: r.branch_code,
                invno: r.invno,
                qty: r.qty,
                action: r.qty === 1 ? 'SALE' : r.qty === -1 ? 'RETURN' : 'OTHER',
                net_wt: r.nw,
                dmd_wt: r.dmdwt,
                value: r.sale_value,
                age_ho: r.age_in_ho,
                rso: r.rsoname,
                cat: r._main_category,
            })));
        } else {
            console.log('  No sales or returns found.');
        }

        /* Ledger events */
        const events = await pool.query(`
            SELECT TO_CHAR(event_date, 'YYYY-MM-DD') AS event_date,
                   event_type,
                   from_branch_id,
                   to_branch_id,
                   main_category,
                   net_weight,
                   carat,
                   value,
                   source,
                   confidence,
                   notes
              FROM analytics.tag_movement_events
             WHERE UPPER(TRIM(_tag_id)) = $1
             ORDER BY event_date ASC, id ASC
        `, [tag]);

        console.log(`\n══════════════════════════════════════════════════════════`);
        console.log(`  TAG ${tag} — LEDGER EVENTS (${events.rowCount} rows)`);
        console.log(`══════════════════════════════════════════════════════════`);
        if (events.rowCount > 0) {
            console.table(events.rows.map((r) => ({
                date: r.event_date,
                type: r.event_type,
                from_branch: r.from_branch_id,
                to_branch: r.to_branch_id,
                cat: r.main_category,
                net_wt: r.net_weight,
                carat: r.carat,
                value: r.value,
                confidence: r.confidence,
                notes: r.notes,
            })));
        } else {
            console.log('  No ledger events.');
        }

        /* Summary */
        console.log(`\n══════════════════════════════════════════════════════════`);
        console.log(`  SUMMARY for tag ${tag}`);
        console.log(`══════════════════════════════════════════════════════════`);
        if (stock.rowCount > 0) {
            const branches = [...new Set(stock.rows.map((r) => r._branch_code))];
            console.log(`  Branches visited: ${branches.join(', ')}`);
            console.log(`  Date range: ${stock.rows[0].snap_date} → ${stock.rows[stock.rowCount - 1].snap_date}`);
        }
        console.log(`  Total sales events: ${sales.rows.filter((r) => r.qty === 1).length}`);
        console.log(`  Total return events: ${sales.rows.filter((r) => r.qty === -1).length}`);
        console.log(`  Total ledger events: ${events.rowCount}`);
        console.log('');
    } catch (err) {
        console.error('ERROR:', err);
        process.exitCode = 1;
    } finally {
        await pool.end();
    }
};

run();
