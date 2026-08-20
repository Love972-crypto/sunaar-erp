/* ───────────────────────────────────────────────────────────────────────
   Cron: nightly branch auto-onboarding sweep at 01:00 Asia/Kolkata.

   Every ingest pipeline stores the branch's RAW CODE on each row and
   resolves it to `_branch_id` against core.branches at write time. Rows
   that arrive BEFORE the branch is registered land with `_branch_id IS
   NULL` and nothing ever re-resolves them — they are invisible on every
   screen, permanently, with no error anywhere.

   That is the exact shape of the owner's complaint (2026-08-19): a branch
   is registered first and starts trading weeks later (N18 by 21 days, JMI
   by 51), or occasionally the data lands first. Either way somebody had to
   remember to run scripts/relink-branch.mjs --apply by hand.

   createBranch / updateBranch / bulk upload now relink inline, but this
   tick is the ACTUAL guarantee: it also covers a branch inserted straight
   into core.branches via SQL, a code renamed outside the API, and any
   pipeline that back-filled older rows after the branch was created.

   Idempotent and cheap: every UPDATE is `WHERE _branch_id IS NULL`, so a
   night with nothing to fix touches nothing and logs nothing.
   ─────────────────────────────────────────────────────────────────── */

import cron from 'node-cron';
import { relinkAllBranches } from '../services/branchRoster.service.js';

const SCHEDULE = process.env.BRANCH_RELINK_CRON_SCHEDULE || '0 1 * * *';   // 01:00 daily
const TZ       = process.env.STOCK_CRON_TZ || 'Asia/Kolkata';

let task = null;

const stamp = () => new Date().toLocaleString('en-IN', { timeZone: TZ });

export const runBranchRelinkNow = async () => {
    try {
        const results = await relinkAllBranches();
        if (!results.length) return { relinked: [] };
        for (const r of results) {
            const detail = Object.entries(r.relinked)
                .map(([k, n]) => `${k}=${n}`).join(' ');
            console.log(`[branch-relink ${stamp()}] ${r.code}: ${r.total} rows adopted  (${detail})`);
        }
        return { relinked: results };
    } catch (err) {
        /* Never throw out of a cron tick — a failed sweep must not take the
           process down, and tomorrow's tick retries for free. */
        console.warn(`[branch-relink ${stamp()}] sweep failed:`, err.message);
        return { relinked: [], error: err.message };
    }
};

export const startBranchRelinkCron = () => {
    if (task) return task;
    task = cron.schedule(SCHEDULE, runBranchRelinkNow, { scheduled: true, timezone: TZ });
    console.log(`✓ Cron scheduled: branch auto-relink  '${SCHEDULE}'  TZ=${TZ}`);
    return task;
};

export const stopBranchRelinkCron = () => {
    if (task) { task.stop(); task = null; }
};
