/* ───────────────────────────────────────────────────────────────────────
   Advance-orders sync service — MSSQL SP_ADVPROORDERSTATUSREPORTS_AllBranchsInHo
   → orders.advance_orders snapshot reconcile.

   The SP takes NO parameters and returns the HO-consolidated set of currently
   OPEN advance orders across all branches. Each sync is a full snapshot; the
   storage layer reconciles it (upsert open + guarded close of dropped-off).
   Mirrors collections.service.js (transient-retry wrapper).
   ─────────────────────────────────────────────────────────────────── */

import { getPool, resetPool } from '../config/mssql.js';
import { reconcileSnapshot, ensureSchema } from './advanceOrdersStorage.service.js';
import { syncDetail } from './advanceOrdersDetail.service.js';

const SP_NAME = 'SP_ADVPROORDERSTATUSREPORTS_AllBranchsInHo';

const TRANSIENT = new Set(['ESOCKET','ECONNCLOSED','ECONNRESET','ETIMEOUT','ETIMEDOUT','EPIPE','EAI_AGAIN','ENOTOPEN']);
const isTransient = (err) => !!err && (TRANSIENT.has(err.code) || TRANSIENT.has(err.originalError?.code)
    || /socket|connection is closed|connection lost|not connected|could not open a connection|failed to connect/i.test(err.message || ''));

const runSP = async () => {
    const exec = async () => {
        const pool = await getPool();
        const r = await pool.request().execute(SP_NAME);
        return r.recordset || [];
    };
    try { return await exec(); }
    catch (err) {
        if (!isTransient(err)) throw err;
        console.warn(`  · ${SP_NAME} transient (${err.code}) — retrying once`);
        resetPool();   // drop a possibly-dead socket so the retry reconnects
        return await exec();
    }
};

/** Fetch the full open-orders snapshot and reconcile it into Postgres. */
export const syncSnapshot = async ({ source = 'manual' } = {}) => {
    await ensureSchema();
    const t0 = Date.now();
    const spRows = await runSP();
    console.log(`[adv-sync] ${spRows.length} SP rows in ${Date.now() - t0}ms`);
    const result = await reconcileSnapshot(spRows, { source });
    console.log(`[adv-sync] opened=${result.opened} updated=${result.updated} closed=${result.closed} branches=${result.branchesSeen.join(',')}`);

    /* Decorate with the richer SP (photo + vendor + size/making/delivery).
       Non-fatal: a detail hiccup must never fail the customer/balance snapshot,
       which is the source of truth for the page. */
    try {
        const det = await syncDetail({ source });
        result.detail = det;
    } catch (err) {
        console.error(`[adv-sync] detail enrichment failed (non-fatal): ${err.message}`);
        result.detail = { error: err.message };
    }
    return result;
};
