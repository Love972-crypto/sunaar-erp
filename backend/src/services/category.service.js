import { pool } from '../config/db.js';
import { changeAction, deactivateInsteadError, findEntityReferencesTx, requireEntityActor, toEntityId, withEntityChangeTx, writeEntityChangeTx } from './entityChange.service.js';

const MAIN_CATEGORIES = new Set(['gold-plain', 'diamond-jewellery', 'pjws', 'others']);

const slugifyMain = (v) => {
    const s = String(v || '').toLowerCase().trim();
    if (MAIN_CATEGORIES.has(s)) return s;
    // Accept friendly variants
    if (/gold[\s_-]*plain/.test(s))         return 'gold-plain';
    if (/diamond.*jewell?ery/.test(s))      return 'diamond-jewellery';
    if (/^p\.?j\.?w\.?s\.?$/.test(s.replace(/\s+/g, ''))) return 'pjws';
    if (/^other[s]?$/.test(s))              return 'others';
    return null;
};

export const listCategories = async ({ q = '', main = '', limit = 20, offset = 0 } = {}) => {
    const params = [];
    const where  = [];
    if (q) {
        params.push(`%${q}%`);
        where.push(`(category_name ILIKE $${params.length} OR main_category ILIKE $${params.length})`);
    }
    if (main) {
        // accept array, comma-separated, or single value
        const mains = (Array.isArray(main) ? main : String(main).split(','))
            .map((s) => String(s).trim())
            .filter(Boolean);
        if (mains.length) {
            params.push(mains);
            where.push(`main_category = ANY($${params.length})`);
        }
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const [{ rows: cRows }, { rows }] = await Promise.all([
        pool.query(`SELECT COUNT(*) AS total FROM categories ${whereSql}`, params),
        pool.query(
            `SELECT id, main_category, category_name, is_active, created_at, updated_at
               FROM categories ${whereSql}
              ORDER BY created_at DESC, id DESC
              LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
            [...params, limit, offset],
        ),
    ]);
    return { rows, total: cRows[0].total };
};

/* W8-05: every category change is written to audit.entity_change_events in
   the same transaction, with the signed-in actor (SEC-07). Category names
   label sales and stock mixes, so each change keeps its before and after
   state. A category with no stock history behind it still deletes outright;
   one that labels stock history does not (see CATEGORY_REFERENCES below,
   GAP-06), which is the OQ-04 rule already applied to employees, branches and
   staff. The delete event keeps the full before-state. */
const CATEGORY_COLS = 'id, main_category, category_name, is_active, created_at, updated_at';
const auditRef = (audit, suffix = '') => (audit.sourceRef ? `${audit.sourceRef}${suffix}` : null);

/* GAP-06. Stock rows keep the raw source category text in _category and are
   re-linked to this master BY NAME after every category change
   (stockStorage.service.js relinkStockHelpers, step 5). So deleting a
   category, or correcting a spelling, silently re-labels EVERY past snapshot
   row that carried that name: those pieces, and their value, move to "Others"
   on every past date, and nobody is told. The rule OQ-04 set for showrooms,
   staff and users applies here too - refuse, and say to deactivate instead
   (branch.service.js deleteBranch). A rename is refused only when the NAME
   changes; moving a category to another main category is a re-label the
   re-link is meant to apply. Both are reversible: the raw text is untouched,
   so re-creating the category with the exact name restores the mapping on the
   next re-link.
   Cost: EXISTS stops at the first matching row only when a match EXISTS. The
   ordinary case - deleting a category with no stock history - has to read the
   whole of inventory.stock_snapshots before it can answer false, and that is
   the largest table in the database (one row per tag per showroom per day,
   kept forever). It runs inside the admin's request transaction, holding the
   category row FOR UPDATE, so it is indexed on the exact expression compared
   here: idx_stock_category_upper in backend/db/schema.sql. Keep the two in
   step - changing this expression without changing that index puts a
   full-table scan back in the request path. */
const CATEGORY_REFERENCES = Object.freeze([
    { relation: 'inventory.stock_snapshots', columns: ['_category'],
        match: 'UPPER(BTRIM(t._category)) = p.category_name', label: 'stock history' },
]);
const categoryReferencesTx = (client, name) => findEntityReferencesTx(client, {
    checks: CATEGORY_REFERENCES, bind: 'UPPER(BTRIM($1::text)) AS category_name', values: [String(name ?? '')],
});
/** 409 for a rename that would re-label history, named after the OLD spelling. */
const renameKeepsHistoryError = (oldName, references) => Object.assign(
    new Error(`Stock history is recorded under the category name “${oldName}”, so it cannot be renamed: `
        + `every past date would re-label those pieces, and their value, as “Others”. `
        + `Add the corrected category and deactivate this one instead to keep that history.`),
    { status: 409, code: 'ORG_DEACTIVATE_INSTEAD', references: [...references] },
);
/* A name is the same name whatever its case or surrounding spaces, exactly as the re-link matches it. */
const sameName = (left, right) => String(left ?? '').trim().toUpperCase() === String(right ?? '').trim().toUpperCase();

export const createCategory = async (data, actor, audit = {}) => {
    requireEntityActor(actor);
    const main = slugifyMain(data.main_category);
    if (!main) throw Object.assign(new Error('Invalid main_category.'), { status: 400 });
    const name = String(data.category_name || '').trim();
    if (!name)  throw Object.assign(new Error('category_name is required.'), { status: 400 });

    return withEntityChangeTx(async (client) => {
        const { rows } = await client.query(
            `INSERT INTO categories (main_category, category_name)
             VALUES ($1, $2)
             RETURNING ${CATEGORY_COLS}`,
            [main, name],
        );
        await writeEntityChangeTx(client, { entityType: 'category', entityId: rows[0].id, action: 'create', actor,
            after: rows[0], reason: audit.reason, sourceRef: auditRef(audit) });
        return rows[0];
    });
};

export const updateCategory = async (id, data, actor, audit = {}) => {
    requireEntityActor(actor);
    const main = slugifyMain(data.main_category);
    if (!main) throw Object.assign(new Error('Invalid main_category.'), { status: 400 });
    const name = String(data.category_name || '').trim();
    if (!name)  throw Object.assign(new Error('category_name is required.'), { status: 400 });
    const categoryId = toEntityId(id);
    if (categoryId === null) return null;

    return withEntityChangeTx(async (client) => {
        // Lock first: the before-state is exactly the row this change replaces.
        const current = await client.query(`SELECT ${CATEGORY_COLS} FROM core.categories WHERE id = $1 FOR UPDATE`, [categoryId]);
        // A new name orphans every stock row recorded under the old one (see CATEGORY_REFERENCES).
        if (current.rows[0] && !sameName(current.rows[0].category_name, name)) {
            const references = await categoryReferencesTx(client, current.rows[0].category_name);
            if (references.length) throw renameKeepsHistoryError(current.rows[0].category_name, references);
        }
        const { rows } = await client.query(
            `UPDATE categories SET
                 main_category = $1,
                 category_name = $2,
                 is_active     = COALESCE($3, is_active),
                 updated_at    = NOW()
             WHERE id = $4
             RETURNING ${CATEGORY_COLS}`,
            [main, name, data.is_active, categoryId],
        );
        if (!rows.length) return null;
        const before = current.rows[0] ?? null;
        await writeEntityChangeTx(client, { entityType: 'category', entityId: categoryId, action: changeAction(before, rows[0]),
            actor, before, after: rows[0], reason: audit.reason, sourceRef: auditRef(audit) });
        return rows[0];
    });
};

export const deleteCategory = async (id, actor, audit = {}) => {
    requireEntityActor(actor);
    const categoryId = toEntityId(id);
    if (categoryId === null) return false;
    return withEntityChangeTx(async (client) => {
        const current = await client.query(`SELECT ${CATEGORY_COLS} FROM core.categories WHERE id = $1 FOR UPDATE`, [categoryId]);
        if (current.rows[0]) {
            const references = await categoryReferencesTx(client, current.rows[0].category_name);
            if (references.length) throw deactivateInsteadError('category', references, current.rows[0].is_active === false);
        }
        const deleted = await client.query(`DELETE FROM categories WHERE id = $1 RETURNING ${CATEGORY_COLS}`, [categoryId]);
        if (!deleted.rowCount) return false;
        await writeEntityChangeTx(client, { entityType: 'category', entityId: categoryId, action: 'delete', actor,
            before: deleted.rows[0] ?? current.rows[0] ?? { id: categoryId }, reason: audit.reason, sourceRef: auditRef(audit) });
        return true;
    });
};

/** Bulk upsert from CSV/Excel. A new category writes a 'create' change
 *  event; a row that matches an existing category only touches updated_at,
 *  which is not an edit, so it writes none. */
export const bulkUpsertCategories = async (rows, actor, audit = {}) => {
    requireEntityActor(actor);
    const result = { inserted: 0, updated: 0, errors: [] };
    const client = await pool.connect();
    let discardError;
    try {
        await client.query('BEGIN');
        for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            const main = slugifyMain(r.main_category ?? r.main ?? r.main_cat ?? r.category_type);
            const name = String(r.category_name ?? r.name ?? r.category ?? '').trim();
            if (!main || !name) {
                result.errors.push({ row: i + 2,
                    message: 'main_category (one of: gold-plain | diamond-jewellery | pjws | others) and category_name required.' });
                continue;
            }
            const upd = await client.query(
                `INSERT INTO categories (main_category, category_name)
                 VALUES ($1, $2)
                 ON CONFLICT (main_category, category_name) DO UPDATE
                    SET updated_at = NOW()
                 RETURNING (xmax = 0) AS was_inserted, ${CATEGORY_COLS}`,
                [main, name],
            );
            const { was_inserted: wasInserted, ...after } = upd.rows[0];
            if (wasInserted) {
                await writeEntityChangeTx(client, { entityType: 'category', entityId: after.id, action: 'create', actor,
                    after, reason: audit.reason, sourceRef: auditRef(audit, ` row ${i + 2}`) ?? `bulk import row ${i + 2}` });
                result.inserted += 1;
            } else {
                result.updated += 1;
            }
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

export { MAIN_CATEGORIES, slugifyMain };
