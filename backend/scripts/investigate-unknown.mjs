#!/usr/bin/env node
/*
   investigate-unknown.mjs

   For a given (ledger_date, branch_code, main_category), pulls the actual
   tag_movement_events rows marked 'unknown_out' and cross-checks them
   against sales/stock to identify the likely cause:
     - Tag normalization mismatch (case/whitespace)
     - Same-day sale that algorithm missed
     - Transfer to a 3rd branch
     - Genuine RTV / repair / lost

   Usage:
     node backend/scripts/investigate-unknown.mjs 2026-05-24 CHK diamond-jewellery
*/

import 'dotenv/config';
import { pool } from '../src/config/db.js';

const [, , dateArg, branchCode, mainCat] = process.argv;

if (!dateArg || !branchCode || !mainCat) {
    console.error('Usage: node scripts/investigate-unknown.mjs YYYY-MM-DD BRANCH_CODE main-cat-slug');
    process.exit(1);
}

const run = async () => {
    try {
        /* Resolve branch_id from code */
        const br = await pool.query(
            'SELECT id, code, name FROM core.branches WHERE UPPER(code) = UPPER($1)',
            [branchCode],
        );
        if (br.rowCount === 0) {
            console.error(`Branch ${branchCode} not found`);
            process.exit(1);
        }
        const branchId = br.rows[0].id;
        console.log(`\nBranch: ${br.rows[0].code} (${br.rows[0].name}) id=${branchId}`);
        console.log(`Date: ${dateArg}  Category: ${mainCat}\n`);

        /* Pull unknown_out events for this slice */
        const unknownEvents = await pool.query(`
            SELECT _tag_id, net_weight, carat, notes
              FROM analytics.tag_movement_events
             WHERE event_date    = $1
               AND from_branch_id = $2
               AND main_category = $3
               AND event_type    = 'unknown_out'
             ORDER BY _tag_id
        `, [dateArg, branchId, mainCat]);

        console.log(`── ${unknownEvents.rowCount} unknown_out events for this slice ──\n`);
        if (unknownEvents.rowCount === 0) {
            console.log('No unknown_out events found.');
            return;
        }
        console.table(unknownEvents.rows);

        const tagIds = unknownEvents.rows.map((r) => r._tag_id);

        /* For each tag, look it up across sales + stock to find ANY trace. */
        console.log('\n── Forensic lookup: where did each tag go? ──\n');

        const forensic = await pool.query(`
            WITH tags AS (SELECT UNNEST($1::text[]) AS tag)
            SELECT
                t.tag,
                /* Was the tag in yesterday's snap (= our "Y") ? */
                (SELECT _branch_code FROM inventory.stock_snapshots
                  WHERE snapshot_date = $2::date
                    AND _tag_id = t.tag
                  LIMIT 1)                                              AS in_open_snap_branch,
                /* Was it in next day's snap (= our "T") at ANY branch ? */
                (SELECT _branch_code FROM inventory.stock_snapshots
                  WHERE snapshot_date = ($2::date + 1)
                    AND _tag_id = t.tag
                  LIMIT 1)                                              AS in_close_snap_branch,
                /* Did it appear in next 7 days at any branch (returned)? */
                (SELECT _branch_code || ' on ' || snapshot_date
                   FROM inventory.stock_snapshots
                  WHERE snapshot_date BETWEEN ($2::date + 2) AND ($2::date + 8)
                    AND _tag_id = t.tag
                  ORDER BY snapshot_date
                  LIMIT 1)                                              AS reappears_within_week,
                /* Was the tag SOLD on this date at any branch ? */
                (SELECT code || ' qty=' || qty
                   FROM sales.transactions
                  WHERE sale_date = $2::date
                    AND UPPER(TRIM(tagid)) = UPPER(TRIM(t.tag))
                  LIMIT 1)                                              AS sale_same_day,
                /* Was the tag sold WITHIN 7 days ? */
                (SELECT code || ' on ' || sale_date || ' qty=' || qty
                   FROM sales.transactions
                  WHERE sale_date BETWEEN $2::date AND ($2::date + 7)
                    AND UPPER(TRIM(tagid)) = UPPER(TRIM(t.tag))
                  LIMIT 1)                                              AS sale_within_week,
                /* Last time tag was seen ANYWHERE in stock */
                (SELECT MAX(snapshot_date) FROM inventory.stock_snapshots
                  WHERE _tag_id = t.tag)                                AS last_seen_in_stock_ever
              FROM tags t
        `, [tagIds, dateArg]);

        console.table(forensic.rows);

        /* Summary classification */
        let salesSameDay = 0, salesWithinWeek = 0, reappeared = 0, vanished = 0, atOther = 0;
        for (const r of forensic.rows) {
            if (r.sale_same_day)               salesSameDay++;
            else if (r.in_close_snap_branch)   atOther++;
            else if (r.sale_within_week)       salesWithinWeek++;
            else if (r.reappears_within_week)  reappeared++;
            else                               vanished++;
        }

        console.log('\n── Classification ──');
        console.log(`  Actually SOLD same day (algo missed!): ${salesSameDay}`);
        console.log(`  Actually at ANOTHER branch (transfer algo missed!): ${atOther}`);
        console.log(`  Sold within next 7 days (delayed sale): ${salesWithinWeek}`);
        console.log(`  Reappeared in stock within 7 days (repair/return cycle): ${reappeared}`);
        console.log(`  Truly vanished (RTV / write-off / lost): ${vanished}`);
    } catch (err) {
        console.error('ERROR:', err);
        process.exitCode = 1;
    } finally {
        await pool.end();
    }
};

run();
