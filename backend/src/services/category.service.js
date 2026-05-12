import { pool } from '../config/db.js';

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

export const createCategory = async (data) => {
    const main = slugifyMain(data.main_category);
    if (!main) throw Object.assign(new Error('Invalid main_category.'), { status: 400 });
    const name = String(data.category_name || '').trim();
    if (!name)  throw Object.assign(new Error('category_name is required.'), { status: 400 });

    const { rows } = await pool.query(
        `INSERT INTO categories (main_category, category_name)
         VALUES ($1, $2)
         RETURNING id, main_category, category_name, is_active, created_at, updated_at`,
        [main, name],
    );
    return rows[0];
};

export const updateCategory = async (id, data) => {
    const main = slugifyMain(data.main_category);
    if (!main) throw Object.assign(new Error('Invalid main_category.'), { status: 400 });
    const name = String(data.category_name || '').trim();
    if (!name)  throw Object.assign(new Error('category_name is required.'), { status: 400 });

    const { rows } = await pool.query(
        `UPDATE categories SET
             main_category = $1,
             category_name = $2,
             is_active     = COALESCE($3, is_active),
             updated_at    = NOW()
         WHERE id = $4
         RETURNING id, main_category, category_name, is_active, created_at, updated_at`,
        [main, name, data.is_active, id],
    );
    return rows[0] || null;
};

export const deleteCategory = async (id) => {
    const { rowCount } = await pool.query(`DELETE FROM categories WHERE id = $1`, [id]);
    return rowCount > 0;
};

export const bulkUpsertCategories = async (rows) => {
    const result = { inserted: 0, updated: 0, errors: [] };
    const client = await pool.connect();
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
                 RETURNING (xmax = 0) AS was_inserted`,
                [main, name],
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

export { MAIN_CATEGORIES, slugifyMain };
