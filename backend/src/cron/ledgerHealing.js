/* ───────────────────────────────────────────────────────────────────────
   Ledger auto-heal cron — runs every 30 minutes IST.

   One cycle does two things:
     1. Detect new missing (ledger_date, _branch_id) cells and queue them.
     2. Process due heal jobs (call computeLedgerForDate(date) once per
        distinct date covered by the due cells; today is skipped — owned
        by the daily build cron).

   Why 30 min (vs stock's 15 min and sales' 5 min):
     - The ledger pipeline depends on TWO upstream snapshots per date
       (snap(D) for open + snap(D+1) for close), so healing pressure is
       further dampened by snapshot heal latency.
     - computeLedgerForDate is much heavier — re-runs full per-date
       reconciliation, rewrites master rollup + tag_movement_events.
       Spacing cycles further apart keeps DB load reasonable and avoids
       fighting the stock-heal cron that may be racing to land the
       upstream snapshot that unblocks us.

   Concurrency:
     - Single in-flight guard (`busy`) so two cycles never run together.
       MAX_HEALS_PER_CYCLE = 3 caps how many cells one cycle touches;
       cells sharing a date share a single computeLedgerForDate call.

   Off switch:
     Set DISABLE_LEDGER_HEAL_CRON=1 to skip cron start at boot (useful
     for local dev or while investigating an incident).

   NOTE: NOT registered in server.js by this file — boot wiring is the
   caller's responsibility (mirrors stockHealing.js Phase 1).
   ─────────────────────────────────────────────────────────────────── */

import cron from 'node-cron';
import { detectAndQueueMissing, processHealQueue } from '../services/ledgerHealing.service.js';

const SCHEDULE = process.env.LEDGER_HEAL_SCHEDULE || '*/30 * * * *';
const TZ       = process.env.LEDGER_CRON_TZ        || 'Asia/Kolkata';

let task = null;
let busy = false;

const stamp = () => new Date().toLocaleString('en-IN', { timeZone: TZ });

const runOnce = async () => {
    if (busy) return;
    busy = true;
    try {
        const detect = await detectAndQueueMissing();
        if (detect.queued > 0) {
            console.log(`[ledger-heal ${stamp()}] queued ${detect.queued} new missing cell(s)`);
        }
        const proc = await processHealQueue();
        if (proc.reaped > 0 || proc.attempts > 0) {
            console.log(`[ledger-heal ${stamp()}] reaped=${proc.reaped} attempts=${proc.attempts} ` +
                        `healed=${proc.healed} pending=${proc.stillPending} stuck=${proc.stuck}`);
        }
    } catch (err) {
        console.error(`[ledger-heal ${stamp()}] cycle failed: ${err.message}`);
    } finally {
        busy = false;
    }
};

export const startLedgerHealingCron = () => {
    if (task) return task;
    task = cron.schedule(SCHEDULE, runOnce, { scheduled: true, timezone: TZ });
    console.log(`✓ Cron scheduled: ledger auto-heal '${SCHEDULE}'  TZ=${TZ}`);
    /* First run shortly after boot so we don't wait 30 min for the first
     * detection on a fresh deploy. Slightly longer delay than stock-heal
     * (30s vs 15s) so the ledger daily cron's own first-run finishes
     * first and we don't pointlessly queue today as "missing". */
    setTimeout(runOnce, 30_000).unref();
    return task;
};

export const stopLedgerHealingCron = () => {
    if (task) { task.stop(); task = null; }
};

/** Manual trigger (for diagnostics / admin "run now" button). */
export const runHealingNow = () => runOnce();
