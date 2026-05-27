#!/usr/bin/env node
/*
   run-ledger-now.mjs

   Manually trigger the daily ledger compute for a given date (default: yesterday IST).
   Useful for first-time bootstrap when the 00:35 IST cron hasn't fired yet.

   Usage:
     node backend/scripts/run-ledger-now.mjs                # yesterday IST
     node backend/scripts/run-ledger-now.mjs 2026-05-25     # specific date
*/

import 'dotenv/config';
import { pool } from '../src/config/db.js';
import { computeLedgerForDate } from '../src/services/ledgerStorage.service.js';

const TZ = process.env.LEDGER_CRON_TZ || 'Asia/Kolkata';

const yesterdayIST = () => {
    const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ });
    const todayIST = fmt.format(new Date());
    const d = new Date(todayIST + 'T00:00:00');
    d.setDate(d.getDate() - 1);
    return fmt.format(d);
};

const run = async () => {
    const dateArg = process.argv[2];
    const target = dateArg || yesterdayIST();

    if (!/^\d{4}-\d{2}-\d{2}$/.test(target)) {
        console.error(`Bad date: "${target}". Use YYYY-MM-DD.`);
        process.exit(1);
    }

    console.log(`\n─── Computing ledger for ${target} ───\n`);
    const t0 = Date.now();
    try {
        const result = await computeLedgerForDate(target, { source: 'manual-bootstrap' });
        console.log(`✓ Done in ${Date.now() - t0}ms`);
        console.log(JSON.stringify(result, null, 2));
    } catch (err) {
        console.error(`✗ FAILED in ${Date.now() - t0}ms`);
        console.error(err);
        process.exitCode = 1;
    } finally {
        await pool.end();
    }
};

run();
