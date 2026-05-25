/* ───────────────────────────────────────────────────────────────────────
   Vendor draft cleanup cron.

   Schedule: every hour (Asia/Kolkata).
   Job: delete any vendors.products row with status='draft' and
   created_at older than 24 hours. Drafts are work-in-progress; if a
   vendor hasn't published in 24h they are abandoning the row. The
   photo files on disk are cleaned up too via deleteVendorProductDir().

   Toggle off via DISABLE_VENDOR_DRAFT_CLEANUP=1 if you want to keep
   stale drafts around (e.g. while debugging).
   ─────────────────────────────────────────────────────────────────── */

import cron from 'node-cron';
import { pool } from '../config/db.js';
import { deleteVendorProductDir } from '../utils/imagePipeline.js';

const TZ = 'Asia/Kolkata';

export const cleanupStaleDrafts = async () => {
    /* Pull the rows first so we can clean up disk afterwards. */
    const { rows } = await pool.query(
        `SELECT id, vendor_id, name, vendor_tag_id
           FROM vendors.products
          WHERE status = 'draft'
            AND created_at < NOW() - INTERVAL '24 hours'
          LIMIT 500`,
    );
    if (!rows.length) return { deleted: 0 };

    const ids = rows.map((r) => r.id);
    await pool.query(
        `DELETE FROM vendors.products WHERE id = ANY($1::int[])`,
        [ids],
    );
    /* Best-effort cleanup of photo directories. Errors swallowed —
       the DB rows are already gone so partial disk leftovers are
       acceptable. */
    for (const r of rows) {
        try { await deleteVendorProductDir(r.vendor_id, r.id); }
        catch (_) { /* ignore */ }
    }
    console.log(`[vendor-draft-cleanup] purged ${rows.length} stale draft${rows.length === 1 ? '' : 's'}.`);
    return { deleted: rows.length };
};

export const startVendorDraftCleanupCron = () => {
    if (process.env.DISABLE_VENDOR_DRAFT_CLEANUP === '1') {
        console.log('[vendor-draft-cleanup] disabled by env flag.');
        return;
    }
    /* Run at minute 17 of every hour — staggered from other crons. */
    cron.schedule('17 * * * *', () => {
        cleanupStaleDrafts().catch((err) => {
            console.warn('[vendor-draft-cleanup] failed:', err.message);
        });
    }, { timezone: TZ });
    console.log('✓ Cron scheduled: vendor draft cleanup  \'17 * * * *\'  TZ=' + TZ);
};
