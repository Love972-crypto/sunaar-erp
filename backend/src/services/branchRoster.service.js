/* ───────────────────────────────────────────────────────────────────────
   Branch roster — the ONE answer to "which branches exist, and since when?"

   Every list, count, grid, dropdown, filter and expected-set of branches
   reads from here. Never from DISTINCT _branch_id over a fact table, never
   from a config table (store_targets / stock_norm_values / hr.employees),
   never from a literal in code.

   WHY (incident 2026-08-19 — N18, Sector 18 Noida):
   a branch is registered in core.branches first and starts trading weeks
   later (N18: registered 2026-07-25, opened 2026-08-15 — 21 days; JMI:
   51 days). Code that derives the roster from its own fact table cannot
   see a branch that has not traded yet, and — worse — cannot see it once
   it DOES trade, because nothing was watching for it. Six healers seeded
   their expected-branch set from their own branch_day_sync, so the one
   case a healer exists for was the one case it was blind to.

   THREE STATES — the whole point of this module. Callers must distinguish:
     active_since IS NULL          registered, not yet trading
     date < active_since           not yet open on that date
     date >= active_since          open; absent data is a real gap

   Never render any of these as a bare 0. See the Branch Roster Contract
   in AGENTS.md.

   Backed by core.v_active_branches
   (backend/db/migrations/2026_08_19_branch_roster.sql).
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import { lockCapacityTx } from './orderCapacity.service.js';
import { removeUnmappedStockDuplicatesTx } from './stockStorage.service.js';

/* Inline-able SQL for services that need the roster inside a larger CTE
   rather than as a JS array. $1 = int[] of allowed branch ids, or NULL for
   "no restriction" (admin). Mirrors the branchScope() convention.
   sells is on the row: callers that mean showrooms filter sells = TRUE;
   stock and organisation keep every active row. */
export const ROSTER_SQL = `
    SELECT id, code, name, city, active_since, sells
      FROM core.v_active_branches
     WHERE is_active = TRUE
       AND ($1::int[] IS NULL OR id = ANY($1::int[]))
     ORDER BY code`;

/** Same roster, selling showrooms only. Warehouses (sells = FALSE) are
 *  absent — not "Target not set", not in averages. */
export const SELLING_ROSTER_SQL = `
    SELECT id, code, name, city, active_since, sells
      FROM core.v_active_branches
     WHERE is_active = TRUE
       AND sells = TRUE
       AND ($1::int[] IS NULL OR id = ANY($1::int[]))
     ORDER BY code`;

/* The view runs four correlated MIN subqueries over large tables (~250ms
   measured 2026-08-19). It changes at most once a day in practice, so a
   short process-local cache keeps it off the hot dashboard path without
   risking a stale roster for long. Keyed by the caller's scope. */
const CACHE_TTL_MS = Number(process.env.BRANCH_ROSTER_TTL_MS || 30_000);
const cache = new Map();   // scopeKey -> { at, rows }

/** Allowed branch ids for a user, or null for "all" (admin/super_admin).
 *  Matches branchScope() in salesInsights.service.js exactly. */
const scopeIdsFor = (user) => {
    if (!user || ['super_admin', 'admin'].includes(user.role)) return null;
    const ids = Array.isArray(user.branch_ids)
        ? user.branch_ids.map(Number).filter(Boolean) : [];
    return ids;                     // [] means "nothing visible" — honoured below
};

/**
 * The roster this user is allowed to see.
 * @returns {Promise<Array<{id,code,name,city,activeSince:string|null,sells:boolean}>>}
 *          activeSince is 'YYYY-MM-DD' or null (registered, not yet trading).
 *          sells is false for a warehouse.
 */
export const rosterFor = async (user) => {
    const ids = scopeIdsFor(user);
    if (Array.isArray(ids) && ids.length === 0) return [];   // scoped to nothing

    const key = ids === null ? '*' : ids.slice().sort((a, b) => a - b).join(',');
    const hit = cache.get(key);
    if (hit && (Date.now() - hit.at) < CACHE_TTL_MS) return hit.rows;

    const { rows } = await pool.query(ROSTER_SQL, [ids]);
    const mapped = rows.map((r) => ({
        id:          r.id,
        code:        r.code,
        name:        r.name,
        city:        r.city,
        /* Date -> 'YYYY-MM-DD'. Keep null as null: it is the third state,
           not a missing value to be defaulted. */
        activeSince: r.active_since
            ? new Date(r.active_since).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
            : null,
        sells: r.sells !== false,
    }));
    cache.set(key, { at: Date.now(), rows: mapped });
    return mapped;
};

/** Selling showrooms only — warehouses are omitted from the list. */
export const sellingRosterFor = async (user) => {
    const all = await rosterFor(user);
    return all.filter((branch) => branch.sells !== false);
};

/** Drop the cache — call after a branch is created, renamed or deactivated
 *  so the next read reflects it immediately instead of up to TTL later. */
export const invalidateRoster = () => cache.clear();

/**
 * Was this branch trading on this date?
 * FALSE for a branch that had not opened yet — such a date must never be
 * queued as a gap, charted, compared, or rendered as a zero.
 * @param {{activeSince: string|null}} branch
 * @param {string} ymd 'YYYY-MM-DD'
 */
export const coveredOn = (branch, ymd) =>
    !!(branch?.activeSince && String(ymd) >= branch.activeSince);

/**
 * Split a roster against one date into the three states, so a caller can
 * render each correctly instead of collapsing them into "absent" or "0".
 * @returns {{open:Array, notYetOpen:Array, notTrading:Array}}
 *   open        — expected to have data on this date
 *   notYetOpen  — registered, opens later; exclude from denominators
 *   notTrading  — registered, never traded anywhere yet
 */
export const splitByCoverage = (roster, ymd) => {
    const open = [], notYetOpen = [], notTrading = [];
    for (const b of roster) {
        if (!b.activeSince) notTrading.push(b);
        else if (coveredOn(b, ymd)) open.push(b);
        else notYetOpen.push(b);
    }
    return { open, notYetOpen, notTrading };
};

/* ── Auto-relink ────────────────────────────────────────────────────────
   Every ingest pipeline stores the branch's RAW CODE on each row and
   resolves it to `_branch_id` against core.branches at write time. Rows
   that arrive BEFORE the branch is registered therefore land with
   `_branch_id IS NULL` and stay invisible forever — nothing re-resolves
   them. `createBranch` only ever relinked stock, unawaited.

   These are the same UPDATEs scripts/relink-branch.mjs runs, except they
   run automatically: on branch create/update, and again on a nightly tick
   so a branch inserted directly in SQL (bypassing the API) is covered too.
   The nightly tick is the actual guarantee — the controller hook is just
   the fast path. */
const RELINK_PIPELINES = [
    { key: 'sales',          table: 'sales.transactions',            match: `UPPER(TRIM(code)) = $1` },
    { key: 'payments',       table: 'payments.collections',          match: `UPPER(TRIM(code)) = $1` },
    { key: 'collections',    table: 'collections.daily_performance', match: `UPPER(TRIM(COALESCE(NULLIF(code, ''), regexp_replace(UPPER(store_code), '^[0-9]+\\s*-\\s*', '')))) = $1` },
    { key: 'kitty',          table: 'kitty.monthly_performance',     match: `UPPER(TRIM(COALESCE(NULLIF(code, ''), regexp_replace(UPPER(store_code), '^[0-9]+\\s*-\\s*', '')))) = $1` },
    { key: 'scheme_calling', table: 'kitty.scheme_customer_accounts', match: `UPPER(TRIM(branch_code)) = $1` },
    { key: 'advance_orders', table: 'orders.advance_order_detail',   match: `UPPER(TRIM(branch_code)) = $1` },
    { key: 'stock',          table: 'inventory.stock_snapshots',     match: `UPPER(TRIM(_branch_code)) = $1` },
];

/* The stock pipeline is not a plain UPDATE. Unmapped stock rows have no
   _branch_id, so UNIQUE (snapshot_date, _tag_id, _branch_id) cannot dedupe
   them: a copy of one (date, tag, code), or a twin of a tag the branch already
   holds that day, makes this UPDATE fail on that key and the showroom stays
   unlinked. So, under the capacity gate every stock writer takes, the copies
   and twins on this code's dates are removed first, then the rows are linked,
   in one transaction. Any failure rolls both back. */
const relinkStock = async (pipeline, CODE, id) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const { rows } = await client.query(
            `SELECT DISTINCT to_char(snapshot_date, 'YYYY-MM-DD') AS snapshot_date
               FROM inventory.stock_snapshots
              WHERE _branch_id IS NULL AND UPPER(TRIM(_branch_code)) = $1`, [CODE]);
        await removeUnmappedStockDuplicatesTx(client, { dates: rows.map((row) => row.snapshot_date) });
        const result = await client.query(
            `UPDATE ${pipeline.table} SET _branch_id = $2
              WHERE _branch_id IS NULL AND ${pipeline.match}`,
            [CODE, id],
        );
        await client.query('COMMIT');
        return result;
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
};

/**
 * Re-resolve orphaned rows for one branch code across every pipeline.
 * Only ever touches rows whose `_branch_id IS NULL`, so it can never
 * re-point data that already belongs to another branch, and it is safe to
 * run repeatedly.
 * @returns {Promise<{code:string, relinked:Object, total:number}>}
 */
export const relinkBranch = async (code) => {
    const CODE = String(code || '').trim().toUpperCase();
    const relinked = {};
    let total = 0;
    if (!CODE) return { code: CODE, relinked, total };

    /* HISTORICAL (W2-10): resolves a code to its branch for rows that have
       already happened. A closed showroom's late-arriving rows still belong
       to it, so this lookup deliberately ignores the active flag. Which codes
       get relinked is the caller's roster decision (relinkAllBranches). */
    const { rows } = await pool.query(
        `SELECT id FROM core.branches WHERE UPPER(TRIM(code)) = $1 LIMIT 1`, [CODE]);
    const id = rows[0]?.id;
    if (!id) return { code: CODE, relinked, total };

    for (const p of RELINK_PIPELINES) {
        try {
            const r = p.key === 'stock'
                ? await relinkStock(p, CODE, id)
                : await pool.query(
                    `UPDATE ${p.table} SET _branch_id = $2
                      WHERE _branch_id IS NULL AND ${p.match}`,
                    [CODE, id],
                );
            if (r.rowCount) { relinked[p.key] = r.rowCount; total += r.rowCount; }
        } catch (err) {
            /* One pipeline failing must not stop the others — a missing
               optional table should not block onboarding a showroom. */
            console.warn(`[roster] relink ${p.key} failed for ${CODE}:`, err.message);
        }
    }
    if (total) invalidateRoster();
    return { code: CODE, relinked, total };
};

/** Relink every active branch. Idempotent and cheap when there is nothing
 *  to do (the WHERE _branch_id IS NULL is index-friendly). This is what
 *  makes onboarding automatic even when nobody used the Branches screen. */
export const relinkAllBranches = async () => {
    /* ROSTER (W2-10): the nightly relink queue covers active showrooms only. */
    const { rows } = await pool.query(
        `SELECT code FROM core.branches WHERE is_active = TRUE ORDER BY code`);
    const out = [];
    for (const r of rows) {
        const res = await relinkBranch(r.code);
        if (res.total) out.push(res);
    }
    return out;
};

/**
 * Standard coverage envelope for an API response. Mirrors the shape
 * norm.service.js already returns, so the UI has one contract to render.
 * `presentIds` = branch ids actually found in the data for this window.
 */
export const coverageFor = (roster, presentIds, ymd = null) => {
    const present = new Set([...presentIds].map(Number));
    const expected = ymd
        ? roster.filter((b) => coveredOn(b, ymd))
        : roster.filter((b) => b.activeSince);
    const missing = expected.filter((b) => !present.has(Number(b.id)));
    return {
        eligibleShowrooms: expected.length,
        coveredShowrooms:  expected.length - missing.length,
        /* The roster row already carries the showroom name, so the envelope
           reports it and a caller no longer has to look it back up by id
           (CLEANUP-R1-G4-FU6). A roster row without a name reports null,
           never a code standing in for a name. */
        missingShowrooms:  missing.map((b) => ({ id: b.id, code: b.code, name: b.name ?? null })),
        complete:          missing.length === 0,
    };
};
