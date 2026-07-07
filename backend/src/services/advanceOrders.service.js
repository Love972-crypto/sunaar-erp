/* ───────────────────────────────────────────────────────────────────────
   Advance-orders sync — 2026-07-07 the board is driven by ONLY
   SP_PROORDERSTATUSREPORTS_AllBranchInHO (owner: nothing from the old
   SP_ADVPROORDERSTATUSREPORTS). This module is now a thin wrapper that
   ensures the schema and delegates to the board sync in
   advanceOrdersDetail.service.js. The old-SP reconcile
   (advanceOrdersStorage.reconcileSnapshot) is retained in the repo but no
   longer called — orders.advance_orders is dormant.
   ─────────────────────────────────────────────────────────────────── */

import { ensureSchema } from './advanceOrdersStorage.service.js';
import { syncBoard } from './advanceOrdersDetail.service.js';

/** Ensure schema, then sync the board snapshot from the richer SP. */
export const syncSnapshot = async ({ source = 'manual' } = {}) => {
    await ensureSchema();
    const t0 = Date.now();
    const result = await syncBoard({ source });
    console.log(`[adv-sync] opened=${result.opened} updated=${result.updated} closed=${result.closed} encoded=${result.encoded} branches=${result.branchesSeen.join(',')} in ${Date.now() - t0}ms`);
    return result;
};
