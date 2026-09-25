import { pool } from '../config/db.js';
import {
    changeAction, deactivateInsteadError, findEntityReferencesTx, requireEntityActor, toEntityId,
    withEntityChangeTx, writeEntityChangeTx,
} from './entityChange.service.js';

/* opened_on is read as text: pg parses a DATE into a local-midnight Date,
   which serialises as the previous day in UTC under IST. */
const SELECT_COLS = `id, code, name, location, city, address, state, gmap_link, is_active,
                     sells, opened_on::text AS opened_on, created_at, updated_at`;

/* core.branches.opened_on is the admin-set opening date. The roster view
   core.v_active_branches prefers it over the earliest sale, stock, collection
   or daily performance on record. A showroom with no history and no opening
   date reads "registered, not trading" (BRANCH_NOT_TRADING); setting this is
   how an administrator unblocks it (GZA, Sep-2026).

   Returns { provided: false } when the request does not carry the field
   (leave the column alone), { provided: true, value: null } for an explicit
   null or empty value (clear it, so the view derives the start from the data
   again), and { provided: true, value: 'YYYY-MM-DD' } for a real calendar
   date. Anything else throws 422: a malformed date is never stored and never
   silently dropped. A future date is allowed. A showroom can be registered
   before it opens (N18 was), and it then reads as not open yet. */
export const OPENED_ON_MESSAGE = 'Opening date must be a real calendar date written YYYY-MM-DD (for example 2026-09-01), or left empty.';
const openedOnInvalid = () => Object.assign(new Error(OPENED_ON_MESSAGE), { status: 422, code: 'BRANCH_OPENED_ON_INVALID' });
export const parseOpenedOn = (data) => {
    if (!data || typeof data !== 'object' || !Object.prototype.hasOwnProperty.call(data, 'opened_on')
        || data.opened_on === undefined) return { provided: false };
    const raw = data.opened_on;
    if (raw === null) return { provided: true, value: null };
    if (typeof raw !== 'string') throw openedOnInvalid();
    const text = raw.trim();
    if (text === '') return { provided: true, value: null };
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (!match) throw openedOnInvalid();
    const [year, month, day] = match.slice(1).map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (year < 1900 || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
        throw openedOnInvalid();
    }
    return { provided: true, value: text };
};

const toArr = (v) => Array.isArray(v) ? v : (v ? String(v).split(',') : []);

export const listBranches = async ({
    q = '', code = '', location = '', state = '',
    limit = 20, offset = 0,
} = {}) => {
    const params = [];
    const where  = [];

    if (q) {
        params.push(`%${q}%`);
        const p = `$${params.length}`;
        where.push(`(code ILIKE ${p} OR name ILIKE ${p} OR location ILIKE ${p}
                     OR city ILIKE ${p} OR state ILIKE ${p} OR address ILIKE ${p})`);
    }
    const codes     = toArr(code    ).map((s) => s.trim()).filter(Boolean);
    const locations = toArr(location).map((s) => s.trim()).filter(Boolean);
    const states    = toArr(state   ).map((s) => s.trim()).filter(Boolean);
    if (codes.length)     { params.push(codes);     where.push(`code     = ANY($${params.length})`); }
    if (locations.length) { params.push(locations); where.push(`location = ANY($${params.length})`); }
    if (states.length)    { params.push(states);    where.push(`state    = ANY($${params.length})`); }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const countSql = `SELECT COUNT(*) AS total FROM branches ${whereSql}`;
    const dataSql  = `SELECT ${SELECT_COLS} FROM branches ${whereSql}
                      ORDER BY created_at DESC, code ASC
                      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
    const [{ rows: cRows }, { rows }] = await Promise.all([
        pool.query(countSql, params),
        pool.query(dataSql,  [...params, limit, offset]),
    ]);
    return { rows, total: cRows[0].total };
};

/** Distinct values for the 3 sidebar filters (Showroom Code, Location, State). */
export const branchFacets = async () => {
    const [codes, locs, states] = await Promise.all([
        pool.query(`SELECT DISTINCT code     AS v FROM branches WHERE code     IS NOT NULL AND code     <> '' ORDER BY v`),
        pool.query(`SELECT DISTINCT location AS v FROM branches WHERE location IS NOT NULL AND location <> '' ORDER BY v`),
        pool.query(`SELECT DISTINCT state    AS v FROM branches WHERE state    IS NOT NULL AND state    <> '' ORDER BY v`),
    ]);
    return {
        codes:     codes.rows.map((r) => r.v),
        locations: locs.rows.map((r)  => r.v),
        states:    states.rows.map((r)=> r.v),
    };
};

export const listAllBranches = async ({ ids = null } = {}) => {
    const branchIds = Array.isArray(ids) ? ids.map(Number).filter(Boolean) : [];
    const params = [];
    let scope = '';
    if (ids !== null && !branchIds.length) {
        scope = 'AND 1=0';
    } else if (branchIds.length) {
        params.push(branchIds);
        scope = `AND id = ANY($1::int[])`;
    }
    const { rows: sellsColumn } = await pool.query(
        `SELECT 1
           FROM information_schema.columns
          WHERE table_schema = 'core'
            AND table_name = 'branches'
            AND column_name = 'sells'`);
    const sells = sellsColumn.length
        ? `, (SELECT br.sells FROM core.branches br WHERE br.id = core.v_active_branches.id) AS sells`
        : '';
    const { rows } = await pool.query(
        `SELECT id, code, name, city, active_since::text AS active_since${sells}
           FROM core.v_active_branches
          WHERE is_active = TRUE ${scope}
          ORDER BY name ASC`,
        params,
    );
    return rows;
};

export const getBranchById = async (id) => {
    const { rows } = await pool.query(`SELECT ${SELECT_COLS} FROM branches WHERE id = $1`, [id]);
    return rows[0] || null;
};

/* W8-05: every showroom change is written to audit.entity_change_events in
   the same transaction, with the signed-in actor, the reason when given and
   the route or import row (SEC-07). */
const auditRef = (audit, suffix = '') => (audit.sourceRef ? `${audit.sourceRef}${suffix}` : null);

export const createBranch = async (data, actor, audit = {}) => {
    requireEntityActor(actor);
    // The Excel sheet has no separate Name column — fall back to Location.
    const name = String(data.name || data.location || '').trim();
    const openedOn = parseOpenedOn(data);      // a malformed date is a 422 before any statement
    return withEntityChangeTx(async (client) => {
        const sells = data.sells === false ? false : true;
        const { rows } = await client.query(
            `INSERT INTO branches (code, name, location, city, address, state, gmap_link, sells, opened_on)
             VALUES (UPPER($1), $2, $3, $4, $5, $6, $7, $8, $9::date)
             RETURNING ${SELECT_COLS}`,
            [data.code, name, data.location, data.city, data.address, data.state, data.gmap_link, sells,
             openedOn.provided ? openedOn.value : null],
        );
        await writeEntityChangeTx(client, { entityType: 'branch', entityId: rows[0].id, action: 'create', actor,
            after: rows[0], reason: audit.reason, sourceRef: auditRef(audit) });
        return rows[0];
    });
};

export const updateBranch = async (id, data, actor, audit = {}) => {
    requireEntityActor(actor);
    const branchId = toEntityId(id);
    if (branchId === null) return null;
    const name = String(data.name || data.location || '').trim();
    const openedOn = parseOpenedOn(data);      // a malformed date is a 422 before any statement
    return withEntityChangeTx(async (client) => {
        // Lock first: the before-state is exactly the row this change replaces.
        const current = await client.query(`SELECT ${SELECT_COLS} FROM core.branches WHERE id = $1 FOR UPDATE`, [branchId]);
        const { rows } = await client.query(
            `UPDATE branches SET
                code = UPPER($1), name = $2, location = $3, city = $4,
                address = $5, state = $6, gmap_link = $7,
                is_active = COALESCE($8, is_active),
                sells = COALESCE($9, sells),
                -- COALESCE cannot clear a column. $11 says whether the request
                -- carried opened_on at all; $12 is the date, or NULL to clear.
                opened_on = CASE WHEN $11::boolean THEN $12::date ELSE opened_on END,
                updated_at = NOW()
              WHERE id = $10
           RETURNING ${SELECT_COLS}`,
            [data.code, name, data.location, data.city, data.address, data.state, data.gmap_link,
             data.is_active, data.sells, branchId, openedOn.provided, openedOn.provided ? openedOn.value : null],
        );
        if (!rows.length) return null;
        const before = current.rows[0] ?? null;
        await writeEntityChangeTx(client, { entityType: 'branch', entityId: branchId, action: changeAction(before, rows[0]),
            actor, before, after: rows[0], reason: audit.reason, sourceRef: auditRef(audit) });
        return rows[0];
    });
};

/* Bookkeeping the scheme-calling pipeline DERIVES from the roster -- one row
   per branch, rebuilt by the next sync. Both carry ON DELETE RESTRICT, so a
   single stale sync row made a branch undeletable forever (BR1/BR2/HO,
   2026-09-06) even though it held no business data at all. Clear these first.
   Anything holding REAL records (customers, sales, staff, targets...) still
   blocks the delete through its own FK, and this is one transaction, so a
   refusal leaves the bookkeeping rows exactly as they were. */
const DERIVED_BRANCH_ROWS = [
    'kitty.scheme_calling_branch_sync',
    'kitty.scheme_calling_heal_queue',
];

/* OQ-04: a showroom that holds history is deactivated, never deleted. Sales,
   stock and payment facts carry no foreign key (they tolerate stale codes)
   and norm values CASCADE, so without these checks a delete could orphan or
   silently erase them. A delete is refused (409 ORG_DEACTIVATE_INSTEAD) while
   any of these still point at the showroom; foreign keys (RESTRICT) refuse the
   rest. A check for a table this database does not have yet is skipped. */
const BRANCH_REFERENCES = Object.freeze([
    { relation: 'sales.transactions', columns: ['_branch_id'], match: 't._branch_id = p.id', label: 'sales' },
    { relation: 'inventory.stock_snapshots', columns: ['_branch_id'], match: 't._branch_id = p.id', label: 'stock snapshots' },
    { relation: 'inventory.stock_norm_values', columns: ['branch_id'], match: 't.branch_id = p.id', label: 'norm values' },
    { relation: 'inventory.stock_norm_mfg_values', columns: ['branch_id'], match: 't.branch_id = p.id', label: 'norm values' },
    { relation: 'inventory.stock_cat_norm_values', columns: ['branch_id'], match: 't.branch_id = p.id', label: 'norm values' },
    { relation: 'payments.collections', columns: ['_branch_id'], match: 't._branch_id = p.id', label: 'payments' },
    { relation: 'collections.daily_performance', columns: ['_branch_id'], match: 't._branch_id = p.id', label: 'RSO collections' },
    { relation: 'kitty.monthly_performance', columns: ['_branch_id'], match: 't._branch_id = p.id', label: 'Kitty performance' },
    { relation: 'kitty.period_performance', columns: ['_branch_id'], match: 't._branch_id = p.id', label: 'Kitty performance' },
    { relation: 'kitty.scheme_customer_accounts', columns: ['_branch_id'], match: 't._branch_id = p.id', label: 'Kitty accounts' },
    { relation: 'orders.advance_orders', columns: ['_branch_id'], match: 't._branch_id = p.id', label: 'advance orders' },
    { relation: 'crm.customers', columns: ['branch_id'], match: 't.branch_id = p.id', label: 'customers' },
    { relation: 'hr.employees', columns: ['branch_id', 'branch_ids'], match: 't.branch_id = p.id OR p.id = ANY(t.branch_ids)', label: 'user accounts' },
    { relation: 'hr.staff', columns: ['branch_id'], match: 't.branch_id = p.id', label: 'staff' },
    { relation: 'targets.store_targets', columns: ['branch_id'], match: 't.branch_id = p.id', label: 'showroom targets' },
    { relation: 'vendors.orders', columns: ['branch_id'], match: 't.branch_id = p.id', label: 'stock orders' },
]);

export const deleteBranch = async (id, actor, audit = {}) => {
    requireEntityActor(actor);
    const branchId = toEntityId(id);
    if (branchId === null) return false;
    return withEntityChangeTx(async (client) => {
        const current = await client.query(`SELECT ${SELECT_COLS} FROM core.branches WHERE id = $1 FOR UPDATE`, [branchId]);
        const before = current.rows[0] ?? null;
        if (before) {
            const references = await findEntityReferencesTx(client, {
                checks: BRANCH_REFERENCES, bind: '$1::int AS id', values: [branchId],
            });
            if (references.length) throw deactivateInsteadError('showroom', references, before.is_active === false);
        }
        for (const table of DERIVED_BRANCH_ROWS) {
            await client.query(`DELETE FROM ${table} WHERE branch_id = $1`, [branchId]);
        }
        const deleted = await client.query(`DELETE FROM branches WHERE id = $1 RETURNING ${SELECT_COLS}`, [branchId]);
        if (!deleted.rowCount) return false;
        await writeEntityChangeTx(client, { entityType: 'branch', entityId: branchId, action: 'delete', actor,
            before: deleted.rows[0] ?? before ?? { id: branchId }, reason: audit.reason, sourceRef: auditRef(audit) });
        return true;
    });
};

/** Bulk upsert from CSV/Excel.  Returns { inserted, updated, errors }.
 *  Each inserted or changed showroom writes its own change event; a row that
 *  changes nothing writes none. */
export const bulkUpsertBranches = async (rows, actor, audit = {}) => {
    requireEntityActor(actor);
    const result = { inserted: 0, updated: 0, errors: [] };
    const client = await pool.connect();
    let discardError;
    try {
        await client.query('BEGIN');
        for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            // Accept multiple header variants
            const code = String(r.showroom_code ?? r.code ?? '').trim().toUpperCase();
            const name = String(r.name ?? '').trim();
            const loc  = String(r.location ?? '').trim();
            const city = String(r.city ?? '').trim();
            const addr = String(r.address ?? '').trim();
            const st   = String(r.state ?? '').trim();
            const gmap = String(r.google_map_link ?? r.gmap_link ?? r.map_link ?? '').trim();

            if (!code || !city) {
                result.errors.push({ row: i + 2, message: 'showroom_code and city are required.' });
                continue;
            }

            // Lock an existing showroom first so its before-state is exact.
            const current = await client.query(`SELECT ${SELECT_COLS} FROM core.branches WHERE code = $1 FOR UPDATE`, [code]);
            // Default name to Location (or Code if Location also missing) — Excel has no Name col.
            const resolvedName = name || loc || code;
            const upd = await client.query(
                `INSERT INTO branches (code, name, location, city, address, state, gmap_link)
                 VALUES ($1, $2, $3, $4, $5, $6, $7)
                 ON CONFLICT (code) DO UPDATE SET
                     name      = COALESCE(NULLIF(EXCLUDED.name, ''),      branches.name),
                     location  = COALESCE(NULLIF(EXCLUDED.location, ''),  branches.location),
                     city      = COALESCE(NULLIF(EXCLUDED.city, ''),      branches.city),
                     address   = COALESCE(NULLIF(EXCLUDED.address, ''),   branches.address),
                     state     = COALESCE(NULLIF(EXCLUDED.state, ''),     branches.state),
                     gmap_link = COALESCE(NULLIF(EXCLUDED.gmap_link, ''), branches.gmap_link),
                     updated_at = NOW()
                 RETURNING (xmax = 0) AS was_inserted, ${SELECT_COLS}`,
                [code, resolvedName, loc, city, addr, st, gmap],
            );
            const { was_inserted: wasInserted, ...after } = upd.rows[0];
            await writeEntityChangeTx(client, { entityType: 'branch', entityId: after.id,
                action: wasInserted ? 'create' : 'update', actor,
                before: wasInserted ? null : (current.rows[0] ?? null), after,
                reason: audit.reason, sourceRef: auditRef(audit, ` row ${i + 2}`) ?? `bulk import row ${i + 2}` });
            if (wasInserted) result.inserted += 1; else result.updated += 1;
        }
        await client.query('COMMIT');
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (rollbackError) { discardError = rollbackError; }
        throw err;
    } finally {
        client.release(discardError);
    }
    return result;
};
