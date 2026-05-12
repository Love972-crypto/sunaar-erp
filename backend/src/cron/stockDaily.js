/* ───────────────────────────────────────────────────────────────────────
   Cron: nightly stock snapshot at 00:00 Asia/Kolkata.

   On each fire we call stockAllBranches({ bypassCache: true,
   source: 'cron' }).  Inside that function, the MSSQL SP runs and the
   result is auto-persisted to PostgreSQL via the stock-storage service
   (which dedups by snapshot_date + tag_id, so even if cron + manual
   refresh both run on the same day, no duplicates).
   ─────────────────────────────────────────────────────────────────── */

import cron from 'node-cron';
import { stockAllBranches, invalidateStockCache } from '../services/reports.service.js';

const SCHEDULE = process.env.STOCK_CRON_SCHEDULE || '0 0 * * *';   // 00:00 daily
const TZ       = process.env.STOCK_CRON_TZ       || 'Asia/Kolkata';

let task = null;

export const startStockCron = () => {
    if (task) return task;

    task = cron.schedule(SCHEDULE, async () => {
        const stamp = new Date().toLocaleString('en-IN', { timeZone: TZ });
        console.log(`\n[cron ${stamp}] Daily stock snapshot triggered`);
        try {
            invalidateStockCache();   // force a fresh SP call
            const result = await stockAllBranches({ bypassCache: true, source: 'cron' });
            const s = result._storage || {};
            console.log(`[cron] complete — ${s.inserted ?? '?'} inserted, ${s.skipped ?? '?'} skipped (of ${s.total ?? '?'})`);
        } catch (err) {
            console.error('[cron] stock snapshot failed:', err.message);
        }
    }, { scheduled: true, timezone: TZ });

    console.log(`✓ Cron scheduled: stock snapshot  '${SCHEDULE}'  TZ=${TZ}`);
    return task;
};

export const stopStockCron = () => {
    if (task) { task.stop(); task = null; }
};
