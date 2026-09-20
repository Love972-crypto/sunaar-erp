/* ───────────────────────────────────────────────────────────────────────
   Vendor draft cleanup cron.

   Schedule: every hour (Asia/Kolkata).
   Job: delete any vendors.products row with status='draft' and
   created_at older than 24 hours. Drafts are work-in-progress; if a
   vendor hasn't published in 24h they are abandoning the row. The
   photo files on disk are cleaned up too via deleteVendorProductDir().

   A draft that a reviewed norm mapping or an order line still references
   is history, not an abandoned row: both foreign keys RESTRICT its delete.
   Those drafts are skipped, so one referenced draft can no longer fail the
   whole hourly batch and leave every other stale draft behind.

   Toggle off via DISABLE_VENDOR_DRAFT_CLEANUP=1 if you want to keep
   stale drafts around (e.g. while debugging).
   ─────────────────────────────────────────────────────────────────── */

import cron from 'node-cron';
import { pool } from '../config/db.js';
import { deleteVendorProductDir } from '../utils/imagePipeline.js';
import { lockCapacityTx } from '../services/orderCapacity.service.js';

const TZ = 'Asia/Kolkata';
export const STALE_DRAFT_BATCH_LIMIT = 500;
/* ON DELETE RESTRICT raises 23001 (restrict_violation); NO ACTION raises 23503. */
const RESTRICTED_DELETE_CODES = new Set(['23001', '23503']);

/** Candidate drafts. A guard is added only for a table this database has, so an
 *  undeployed capacity migration does not break the purge. */
export const staleDraftSelectSql = ({ hasMappings = false, hasOrderItems = false } = {}) => `
        SELECT p.id, p.vendor_id
          FROM vendors.products p
         WHERE p.status = 'draft'
           AND p.created_at < NOW() - INTERVAL '24 hours'
           ${hasMappings ? `AND NOT EXISTS (SELECT 1 FROM inventory.vendor_product_norm_mappings m
                                  WHERE m.vendor_product_id = p.id)` : ''}
           ${hasOrderItems ? `AND NOT EXISTS (SELECT 1 FROM vendors.order_items oi
                                  WHERE oi.product_id = p.id)` : ''}
      ORDER BY p.created_at, p.id
         LIMIT ${STALE_DRAFT_BATCH_LIMIT}
           FOR UPDATE OF p SKIP LOCKED`;

const DELETE_DRAFTS_SQL = `DELETE FROM vendors.products
    WHERE id = ANY($1::int[]) AND status = 'draft'
    RETURNING id, vendor_id`;

export const cleanupStaleDrafts = async () => {
    const client = await pool.connect();
    const deleted = [];
    try {
        await client.query('BEGIN');
        /* Mapping and order-line writers take the same capacity gate, so a
           reference cannot appear between the guard and the delete. */
        await lockCapacityTx(client);
        const { rows: [tables] } = await client.query(
            `SELECT to_regclass('inventory.vendor_product_norm_mappings') IS NOT NULL AS has_mappings,
                    to_regclass('vendors.order_items') IS NOT NULL AS has_order_items`,
        );
        const { rows } = await client.query(staleDraftSelectSql({
            hasMappings: tables?.has_mappings === true,
            hasOrderItems: tables?.has_order_items === true,
        }));
        if (!rows.length) {
            await client.query('COMMIT');
            return { deleted: 0 };
        }
        await client.query('SAVEPOINT draft_batch');
        try {
            deleted.push(...(await client.query(DELETE_DRAFTS_SQL, [rows.map((r) => r.id)])).rows);
            await client.query('RELEASE SAVEPOINT draft_batch');
        } catch (error) {
            if (!RESTRICTED_DELETE_CODES.has(error.code)) throw error;
            /* Some other restricting reference: purge what can be purged one
               row at a time instead of failing every draft in the batch. */
            await client.query('ROLLBACK TO SAVEPOINT draft_batch');
            for (const row of rows) {
                await client.query('SAVEPOINT draft_row');
                try {
                    deleted.push(...(await client.query(DELETE_DRAFTS_SQL, [[row.id]])).rows);
                    await client.query('RELEASE SAVEPOINT draft_row');
                } catch (rowError) {
                    if (!RESTRICTED_DELETE_CODES.has(rowError.code)) throw rowError;
                    await client.query('ROLLBACK TO SAVEPOINT draft_row');
                }
            }
        }
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
    /* Best-effort cleanup of photo directories. Errors swallowed —
       the DB rows are already gone so partial disk leftovers are
       acceptable. */
    for (const r of deleted) {
        try { await deleteVendorProductDir(r.vendor_id, r.id); }
        catch (_) { /* ignore */ }
    }
    if (deleted.length) console.log(`[vendor-draft-cleanup] purged ${deleted.length} stale draft${deleted.length === 1 ? '' : 's'}.`);
    return { deleted: deleted.length };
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
