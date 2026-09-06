import { pool } from '../config/db.js';

const SELECT_COLS = `id, code, name, location, city, address, state, gmap_link, is_active,
                     created_at, updated_at`;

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
    const { rows } = await pool.query(
        `SELECT id, code, name, city FROM branches
          WHERE is_active = true ${scope}
          ORDER BY name ASC`,
        params,
    );
    return rows;
};

export const getBranchById = async (id) => {
    const { rows } = await pool.query(`SELECT ${SELECT_COLS} FROM branches WHERE id = $1`, [id]);
    return rows[0] || null;
};

export const createBranch = async (data) => {
    // The Excel sheet has no separate Name column — fall back to Location.
    const name = String(data.name || data.location || '').trim();
    const { rows } = await pool.query(
        `INSERT INTO branches (code, name, location, city, address, state, gmap_link)
         VALUES (UPPER($1), $2, $3, $4, $5, $6, $7)
         RETURNING ${SELECT_COLS}`,
        [data.code, name, data.location, data.city, data.address, data.state, data.gmap_link],
    );
    return rows[0];
};

export const updateBranch = async (id, data) => {
    const name = String(data.name || data.location || '').trim();
    const { rows } = await pool.query(
        `UPDATE branches SET
            code = UPPER($1), name = $2, location = $3, city = $4,
            address = $5, state = $6, gmap_link = $7,
            is_active = COALESCE($8, is_active),
            updated_at = NOW()
          WHERE id = $9
       RETURNING ${SELECT_COLS}`,
        [data.code, name, data.location, data.city, data.address, data.state, data.gmap_link,
         data.is_active, id],
    );
    return rows[0] || null;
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

export const deleteBranch = async (id) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        for (const table of DERIVED_BRANCH_ROWS) {
            await client.query(`DELETE FROM ${table} WHERE branch_id = $1`, [id]);
        }
        const { rowCount } = await client.query(`DELETE FROM branches WHERE id = $1`, [id]);
        await client.query('COMMIT');
        return rowCount > 0;
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
    finally { client.release(); }
};

/** Bulk upsert from CSV/Excel.  Returns { inserted, updated, errors }. */
export const bulkUpsertBranches = async (rows) => {
    const result = { inserted: 0, updated: 0, errors: [] };
    const client = await pool.connect();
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
                 RETURNING (xmax = 0) AS was_inserted`,
                [code, resolvedName, loc, city, addr, st, gmap],
            );
            if (upd.rows[0].was_inserted) result.inserted += 1; else result.updated += 1;
        }
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
    return result;
};
