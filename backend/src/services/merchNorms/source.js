/* Merch norms — reads the inputs for build.js.  READ ONLY.
 *
 *   masters  EXEC dbo.SP_GET_PRODUCT_MAPPING_MASTERS  (JewelDB, MSSQL)
 *            → Category Group / Product / Gender / MFG Type / Design, each ID + CODE + NAME
 *   stock    inventory.stock_snapshots for one snapshot_date (the daily stock cron's copy of
 *            SP_StockReportsAllBranchsInHo), in a READ ONLY transaction
 *   sales    sales.transactions in (date − 1 year, date]. Sales carry no codes, so each sold tag
 *            is traced by tag id to its last stock snapshot row up to that date, which carries the
 *            NAME-CODE text. Untraced lines come too (for the coverage figures).
 *
 * Self-contained on purpose (no imports): tools/merch-norms/pull.mjs sends this file's text to
 * the server's node over ssh to read the same data for the laptop, with the server's own
 * connections and nothing written anywhere.
 */

const T = (v) => String(v ?? '').trim();
/* The SP returns five lists; each row carries its MASTERNAME. Key them by that name's role so
   a change in recordset order cannot swap two masters. */
const ROLE = [[/category\s*group/i, 'group'], [/^product\s*master/i, 'product'], [/gender/i, 'gender'], [/mfg/i, 'mfg'], [/design/i, 'design']];

export async function readMasters(mssqlPool) {
    const sp = await mssqlPool.request().execute('dbo.SP_GET_PRODUCT_MAPPING_MASTERS');
    const masters = {};
    for (const rs of sp.recordsets) {
        const name = T(rs[0]?.MASTERNAME);
        const role = ROLE.find(([re]) => re.test(name))?.[1];
        if (!role) throw new Error(`Unknown master list "${name}" from SP_GET_PRODUCT_MAPPING_MASTERS`);
        if (masters[role]) throw new Error(`Master list "${name}" came twice`);
        masters[role] = rs.map((r) => ({ id: T(r.ID), code: r.CODE === undefined ? null : T(r.CODE), name: T(r.NAME), active: !!r.ISACTIVE }));
    }
    for (const role of ['group', 'product', 'gender', 'mfg', 'design']) if (!masters[role]?.length) throw new Error(`Master list missing: ${role}`);
    return { source: 'dbo.SP_GET_PRODUCT_MAPPING_MASTERS', pulledAt: new Date().toISOString(), ...masters };
}

/** Master name → code, for norms kept by name (ERP Weight / Carat Norm products and MFG types).
 *  { product, mfg_type }: each { byName: Map(name → code), codes: Set(code), twice: [names] }. Pure.
 *  Every code the master lists is a code, active or not. A name takes its active entry's code; a name
 *  with two active codes (e.g. MFG "KERLA" = KL and KE) takes none. Owner 16-Dec-2026: "code se jodo". */
export function masterCodeLists(masters) {
    const key = (v) => String(v ?? '').replace(/^ +| +$/g, '').toUpperCase();
    const list = (rows) => {
        const byName = new Map(), codes = new Set(), seen = new Map(), twice = [];
        for (const row of rows || []) {
            const code = key(row.code);
            if (!code) continue;
            codes.add(code);
            if (!seen.has(key(row.name))) seen.set(key(row.name), []);
            seen.get(key(row.name)).push({ code, active: row.active !== false });
        }
        for (const [name, entries] of seen) {
            const active = entries.filter((e) => e.active), pick = active.length ? active : entries;
            if (new Set(pick.map((e) => e.code)).size === 1) byName.set(name, pick[0].code);
            else twice.push(name);
        }
        return { byName, codes, twice };
    };
    return { product: list(masters.product), mfg_type: list(masters.mfg), pulledAt: masters.pulledAt || null };
}

/* Pending (owner 16-Dec-2026: "inko pending mai daldo jb codes update hoge vo lgjaye gai"): nothing is
   joined by hand. Two lists, both made again on every read, so an item leaves by itself:
   - names: active ERP norm products (Weight / Carat Norm, product and MFG type) whose name the SP master
     does not list (or lists with two codes): they join once the master has the name.
   - stock: coded stock (Gold Plain, PJWS, Diamond) whose product code no active product norm of that
     collection has: it joins once a norm product of the master's name for that code is made in the ERP.
   Sums only. Read only. */
async function readPending(c, d, masters) {
    const lists = masterCodeLists(masters), mains = ['gold-plain', 'pjws', 'diamond-jewellery'];
    const key = (v) => String(v ?? '').replace(/^ +| +$/g, '').toUpperCase();
    const norms = (await c.query(`SELECT main_category main, coalesce(norm_type, 'product') type, name, is_hidden IS TRUE hidden FROM inventory.stock_norm_products
        WHERE main_category = ANY($1::text[]) AND is_active IS TRUE AND parent_product_id IS NULL ORDER BY 1, 2, 3`, [mains])).rows;
    /* A norm product hidden on the ERP page is not counted there, so its coded stock stays pending,
       marked with that product's name. */
    const names = [], hasCode = new Map(), hidden = new Map();
    for (const n of norms) {
        const l = lists[n.type === 'mfg_type' ? 'mfg_type' : 'product'], code = l.byName.get(key(n.name));
        if (code) {
            if (n.type === 'mfg_type') continue;
            if (n.hidden) hidden.set(n.main + '|' + code, n.name.trim());
            else (hasCode.get(n.main) || hasCode.set(n.main, new Set()).get(n.main)).add(code);
        } else if (!n.hidden) names.push([n.main, n.type, n.name.trim(), l.twice.includes(key(n.name)) ? 'two codes' : 'not in master']);
    }
    const num = (col) => `sum(CASE WHEN btrim(${col}) ~ '^-?[0-9]+([.][0-9]+)?$' THEN btrim(${col})::numeric END)`;
    const rows = (await c.query(`SELECT _main_category main, upper(btrim(substring(btrim("Product") from '-([^-]*)$'))) code,
        count(*)::int pcs, count(DISTINCT upper(btrim(_branch_code)))::int shops, ${num('"NW"')}::text nw, ${num('"Carat"')}::text ct
        FROM inventory.stock_snapshots WHERE snapshot_date = $1 AND _main_category = ANY($2::text[]) GROUP BY 1, 2`, [d, mains])).rows;
    const masterName = new Map((masters.product || []).map((r) => [key(r.code), r.name.trim()]));
    const stock = rows.filter((r) => r.code && lists.product.codes.has(r.code) && !hasCode.get(r.main)?.has(r.code))
        .map((r) => [r.main, r.code, masterName.get(r.code) || '', r.pcs, r.shops, Math.round(Number(r.main === 'diamond-jewellery' ? r.ct ?? 0 : r.nw ?? 0) * 1000) / 1000,
            hidden.has(r.main + '|' + r.code) ? 'hidden in ERP: ' + hidden.get(r.main + '|' + r.code) : 'no norm product'])
        .sort((a, b) => a[0].localeCompare(b[0]) || b[5] - a[5]);
    return { names: { columns: ['main', 'type', 'name', 'why'], rows: names },
        stock: { columns: ['main', 'code', 'masterName', 'pcs', 'locations', 'weight', 'why'], rows: stock } };
}

/** The latest stock snapshot date (YYYY-MM-DD), or null when there is none. */
export async function latestStockDate(pg) {
    return (await pg.query('SELECT max(snapshot_date)::text d FROM inventory.stock_snapshots')).rows[0]?.d ?? null;
}

/** First and last stock snapshot dates, for the page's date picker. */
/* { first, last } stock dates, plus `shops`: the selling showrooms of the branch master (code:city,
   in id order), so the engine's periodic check sees a new or closed showroom and rebuilds. */
export async function stockDateRange(pg) {
    const { rows } = await pg.query(`SELECT min(snapshot_date)::text first, max(snapshot_date)::text last,
        (SELECT string_agg(upper(btrim(code)) || ':' || coalesce(btrim(city), ''), ',' ORDER BY id) FROM core.branches
          WHERE nullif(btrim(code), '') IS NOT NULL AND is_active IS NOT FALSE AND sells IS NOT FALSE) shops
        FROM inventory.stock_snapshots`);
    return rows[0] ?? { first: null, last: null, shops: null };
}

/* Stock of one day, in the column order build.js reads. `c` is a client inside a transaction. */
async function stockOf(c, d, pulledAt) {
    const rows = (await c.query(
        'SELECT _tag_id, _branch_code, "Categary", "Product", "Gender", "MFG_Type", "Design", "Size", "NW", "VENDERNAME", "Carat" '
        + 'FROM inventory.stock_snapshots WHERE snapshot_date = $1 ORDER BY _branch_code, _tag_id', [d])).rows;
    return { stockDate: d, pulledAt,
        columns: ['tag', 'branch', 'category', 'product', 'gender', 'mfg', 'design', 'size', 'nw', 'vendor', 'carat'],
        rows: rows.map((r) => [T(r._tag_id), T(r._branch_code), T(r.Categary), T(r.Product), T(r.Gender), T(r.MFG_Type), T(r.Design), T(r.Size), T(r.NW), T(r.VENDERNAME), T(r.Carat)]) };
}

/* Diamond norms of the ERP Weight / Carat Norm (owner 16-Dec-2026: Diamond in Transfer and Order list):
   its product norms by carat slab and showroom. Read only. Products: active, not a child; hidden ones
   are kept with hidden = true. Slab: [id, product id, min ct, max ct]. Value: [slab id, branch code, pcs]. */
/* The ERP branch master, read only, in the ERP's order: [code, name, city, active, sells]. The merch
   build takes its showrooms from it (active and selling), so a new showroom comes in by itself. */
async function branchListOf(c) {
    const rows = (await c.query(`SELECT upper(btrim(code)) code, name, city, is_active IS NOT FALSE active, sells IS NOT FALSE sells
        FROM core.branches WHERE nullif(btrim(code), '') IS NOT NULL ORDER BY id`)).rows;
    return rows.map((r) => [r.code, T(r.name), T(r.city), r.active, r.sells]);
}

async function diamondNormsOf(c) {
    const products = (await c.query(`SELECT id, name, is_hidden IS TRUE hidden FROM inventory.stock_norm_products
        WHERE main_category = 'diamond-jewellery' AND coalesce(norm_type, 'product') = 'product' AND is_active IS TRUE AND parent_product_id IS NULL ORDER BY sort_order, name, id`)).rows;
    const ids = products.map((p) => p.id);
    const slabs = (await c.query('SELECT id, product_id, min_weight::text lo, max_weight::text hi FROM inventory.stock_norm_slabs WHERE product_id = ANY($1::int[]) ORDER BY product_id, min_weight, max_weight, id', [ids])).rows;
    const values = (await c.query(`SELECT v.slab_id, upper(btrim(b.code)) code, v.norm_pcs FROM inventory.stock_norm_values v JOIN core.branches b ON b.id = v.branch_id
        WHERE v.slab_id = ANY($1::int[]) AND v.norm_pcs IS NOT NULL AND v.norm_pcs >= 0`, [slabs.map((s) => s.id)])).rows;
    return { products: products.map((p) => [p.id, T(p.name), p.hidden]), slabs: slabs.map((s) => [s.id, s.product_id, Number(s.lo), Number(s.hi)]),
        values: values.map((v) => [v.slab_id, v.code, v.norm_pcs]) };
}

/* The latest stock row of every tag seen on a snapshot day in (after, upTo]: one row per tag, the
   newest day wins. Uses the snapshot_date index (one day ≈ 0.3 s, one month ≈ 1–4 s).
   Row: [tag id as stored, snapshot day, Categary, Product, Gender, MFG_Type, Design, Size]. */
async function tagChunk(c, after, upTo) {
    const rows = (await c.query(
        'SELECT DISTINCT ON (_tag_id) _tag_id tag, snapshot_date::text snap, "Categary", "Product", "Gender", "MFG_Type", "Design", "Size" '
        + 'FROM inventory.stock_snapshots WHERE snapshot_date > $1::date AND snapshot_date <= $2::date AND coalesce(_tag_id, \'\') <> \'\' '
        + 'ORDER BY _tag_id, snapshot_date DESC', [after, upTo])).rows;
    return rows.map((r) => [r.tag, r.snap, T(r.Categary), T(r.Product), T(r.Gender), T(r.MFG_Type), T(r.Design), T(r.Size)]);
}

/**
 * Everything for the latest stock date, fast (about 2 s): masters are read apart (MSSQL).
 * Sales come as plain lines; each sold tag is traced in memory with the tag index (tagIndex.js)
 * instead of the one big trace query (which scans every snapshot, 7–15 s).
 *   indexUpTo   the last snapshot day the caller's tag index holds. null → the whole index is read,
 *               one month at a time. Otherwise only the newer days come, plus the last day again
 *               (in case it was written again). An index newer than the snapshots is read again whole.
 * One READ ONLY, REPEATABLE READ transaction, so stock, sales and index are one consistent picture.
 */
export async function readFresh(pg, { indexUpTo = null } = {}) {
    if (indexUpTo && !/^\d{4}-\d{2}-\d{2}$/.test(indexUpTo)) throw new Error(`Bad indexUpTo "${indexUpTo}"`);
    const c = await pg.connect();
    try {
        await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const pulledAt = new Date().toISOString();
        const dates = (await c.query('SELECT min(snapshot_date)::text first, max(snapshot_date)::text last FROM inventory.stock_snapshots')).rows[0];
        const d = dates?.last;
        if (!d) return { dates: { first: null, last: null }, stock: null, salesLines: null, chunks: [], upTo: null, full: true };
        const stock = await stockOf(c, d, pulledAt);
        const lines = (await c.query(
            'SELECT t.sale_date::text sale_date, t.tagid, t.qty, t.nw, t.code branch, t._main_category main, t.vendorname vendor, t.dmdwt FROM sales.transactions t '
            + 'WHERE t.sale_date > ($1::date - interval \'1 year\') AND t.sale_date <= $1::date ORDER BY t.sale_date, t.code, t.tagid', [d])).rows;
        const from = (await c.query("SELECT ($1::date - interval '1 year' + interval '1 day')::date::text f", [d])).rows[0].f;
        /* [date, tag, qty, nw, branch, main, trace key, vendor, diamond ct]: the trace key is the tag id as stored
           when trimming changed it ('' otherwise); vendor is the sales report's own vendor name. */
        const salesLines = { to: d, from, pulledAt, rows: lines.map((r) => {
            const tag = T(r.tagid);
            return [r.sale_date, tag, T(r.qty), T(r.nw), T(r.branch).toUpperCase(), T(r.main), r.tagid != null && r.tagid !== tag ? r.tagid : '', T(r.vendor), T(r.dmdwt)];
        }) };
        const full = !indexUpTo || indexUpTo > d;
        const chunks = [];
        if (full) {
            const months = (await c.query(
                "SELECT (m::date - 1)::text after, least((m + interval '1 month' - interval '1 day')::date, $2::date)::text up_to "
                + "FROM generate_series(date_trunc('month', $1::date), $2::date, interval '1 month') m", [dates.first, d])).rows;
            /* Merged here (newest day wins), so a tag seen in many months is sent once. */
            const merged = new Map();
            for (const { after, up_to: upTo } of months) {
                for (const r of await tagChunk(c, after, upTo)) { const cur = merged.get(r[0]); if (!cur || r[1] >= cur[1]) merged.set(r[0], r); }
            }
            chunks.push([...merged.values()]);
        } else {
            const after = (await c.query('SELECT least($1::date, $2::date - 1)::text x', [indexUpTo, d])).rows[0].x;
            chunks.push(await tagChunk(c, after, d));
        }
        const diamondNorms = await diamondNormsOf(c);
        const branches = await branchListOf(c);
        return { dates, stock, salesLines, chunks, upTo: d, full, diamondNorms, branches };
    } finally {
        await c.query('ROLLBACK').catch(() => {});
        c.release();
    }
}

/**
 * Stock of one day and the year's sales up to it, traced in one query. Used for an older stock
 * date picked on the page (the tag index only knows the latest). `pg` is a pg Pool; one client
 * runs both reads in a READ ONLY transaction. `date` empty → the latest snapshot.
 * withSales false skips the sales (the slow part: 7–15 s for a year).
 */
export async function readStockAndSales(pg, { date = '', withSales = true } = {}) {
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`Bad date "${date}" (want YYYY-MM-DD)`);
    const c = await pg.connect();
    try {
        await c.query('BEGIN READ ONLY');
        const d = date || (await c.query('SELECT max(snapshot_date)::text d FROM inventory.stock_snapshots')).rows[0].d;
        const pulledAt = new Date().toISOString();
        const stock = await stockOf(c, d, pulledAt);
        const diamondNorms = await diamondNormsOf(c);
        const branches = await branchListOf(c);
        if (!withSales) return { stock, sales: null, diamondNorms, branches };

        await c.query("SET LOCAL statement_timeout = '600s'");
        const sales = (await c.query(
            'WITH s AS (SELECT t.sale_date::text sale_date, t.tagid, t.qty, t.nw, t.code branch, t._main_category main, t.vendorname vendor, t.dmdwt '
            + '           FROM sales.transactions t WHERE t.sale_date > ($1::date - interval \'1 year\') AND t.sale_date <= $1::date), '
            + 'tg AS (SELECT DISTINCT tagid FROM s WHERE coalesce(tagid, \'\') <> \'\'), '
            + 'l AS (SELECT DISTINCT ON (ss."Tag_Id") ss."Tag_Id" tag, ss.snapshot_date::text snap, ss."Categary", ss."Product", ss."Gender", ss."MFG_Type", ss."Design", ss."Size" '
            + '      FROM inventory.stock_snapshots ss JOIN tg ON tg.tagid = ss."Tag_Id" WHERE ss.snapshot_date <= $1 '
            + '      ORDER BY ss."Tag_Id", ss.snapshot_date DESC) '
            + 'SELECT s.*, l.snap, l."Categary", l."Product", l."Gender", l."MFG_Type", l."Design", l."Size" FROM s LEFT JOIN l ON l.tag = s.tagid '
            + 'ORDER BY s.sale_date, s.branch, s.tagid', [d])).rows;
        const from = (await c.query("SELECT ($1::date - interval '1 year' + interval '1 day')::date::text f", [d])).rows[0].f;
        return { stock, diamondNorms, branches, sales: { to: d, from, pulledAt,
            columns: ['date', 'tag', 'qty', 'nw', 'branch', 'main', 'snap', 'category', 'product', 'gender', 'mfg', 'design', 'size', 'vendor', 'carat'],
            rows: sales.map((r) => [r.sale_date, T(r.tagid), T(r.qty), T(r.nw), T(r.branch).toUpperCase(), T(r.main), r.snap ?? '',
                T(r.Categary), T(r.Product), T(r.Gender), T(r.MFG_Type), T(r.Design), T(r.Size), T(r.vendor), T(r.dmdwt)]) } };
    } finally {
        await c.query('ROLLBACK').catch(() => {});
        c.release();
    }
}

/* What is sold → Compare with (owner 2026-12-16): sales of any days summed per day × showroom × vendor
   × main category, for a compare period older than the page's year of sale lines (e.g. last year),
   and for the sale value ₹ (owner 2026-12-16: "Sirf jod", so a tag's price never leaves).
   Only Gold Plain, PJWS and Diamond (the sold view's collections). No tag or category leaves.
   Row: [date, branch, vendor, main, sale lines, pcs (signed qty), net g (signed), pcs returned,
   sale value ₹ (Σ finalsalepricewithtax, a return is negative, rounded to the rupee)]. */
export async function readSalesSums(pg, { from, to }) {
    for (const d of [from, to]) if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d))) throw new Error(`Bad date "${d}" (want YYYY-MM-DD)`);
    const c = await pg.connect();
    try {
        await c.query('BEGIN READ ONLY');
        const rows = (await c.query(
            "SELECT t.sale_date::text d, upper(btrim(coalesce(t.code, ''))) b, upper(btrim(coalesce(t.vendorname, ''))) v, t._main_category m, "
            + 'count(*)::int lines, coalesce(sum(t.qty), 0)::int pcs, round(coalesce(sum(t.nw), 0), 3)::float8 nw, '
            + 'coalesce(sum(CASE WHEN t.qty < 0 THEN -t.qty ELSE 0 END), 0)::int ret, round(coalesce(sum(t.finalsalepricewithtax), 0))::float8 value '
            + "FROM sales.transactions t WHERE t.sale_date >= $1::date AND t.sale_date <= $2::date "
            + "AND t._main_category IN ('gold-plain', 'pjws', 'diamond-jewellery') GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4", [from, to])).rows;
        return { from, to, columns: ['date', 'branch', 'vendor', 'main', 'lines', 'pcs', 'nw', 'ret', 'value'],
            rows: rows.map((r) => [r.d, r.b, r.v || 'UNKNOWN', r.m, r.lines, r.pcs, r.nw, r.ret, r.value]) };
    } finally {
        await c.query('ROLLBACK').catch(() => {});
        c.release();
    }
}

/* Stock overview / Stock value (the page's two summary views): the day's whole snapshot, every
   location and every main category, summed in the database. Only sums leave it, never one tag's
   value. A text that is not a plain number counts as nothing (as the ERP's own stock reports do).
   Row: [main category, branch code, pieces (tags), Σ NW g, Σ Carat ct, Σ Stock_Value ₹]. */
export async function readOverview(pg, { date = '', masters = null } = {}) {
    const num = (col) => `sum(CASE WHEN btrim(${col}) ~ '^-?[0-9]+([.][0-9]+)?$' THEN btrim(${col})::numeric END)`;
    const c = await pg.connect();
    try {
        await c.query('BEGIN READ ONLY');
        const d = date || (await c.query('SELECT max(snapshot_date)::text d FROM inventory.stock_snapshots')).rows[0].d;
        const rows = (await c.query(
            `SELECT coalesce(nullif(btrim(_main_category), ''), 'others') main, upper(btrim(_branch_code)) branch, count(*)::int pcs, `
            + `${num('"NW"')}::text nw, ${num('"Carat"')}::text carat, ${num('"Stock_Value"')}::text value `
            + 'FROM inventory.stock_snapshots WHERE snapshot_date = $1 GROUP BY 1, 2 ORDER BY 1, 2', [d])).rows;
        const out = { stockDate: d, columns: ['main', 'branch', 'pcs', 'nw', 'carat', 'value'],
            rows: rows.map((r) => [r.main, r.branch, r.pcs, Number(r.nw ?? 0), Number(r.carat ?? 0), Number(r.value ?? 0)]) };
        /* Diamond norms (owner 16-Dec-2026, ERP Weight / Carat Norm joined by code): diamond stock per
           showroom × product code (the text after the last "-" when the SP master lists it; else no code),
           and the master's product name → code for the norm products. Sums only. */
        if (masters) {
            const lists = masterCodeLists(masters).product, sums = new Map();
            const drows = (await c.query(
                `SELECT upper(btrim(_branch_code)) branch, upper(btrim(substring(btrim("Product") from '-([^-]*)$'))) code, count(*)::int pcs, ${num('"Carat"')}::text ct `
                + `FROM inventory.stock_snapshots WHERE snapshot_date = $1 AND _main_category = 'diamond-jewellery' GROUP BY 1, 2`, [d])).rows;
            for (const r of drows) {
                const code = r.code && lists.codes.has(r.code) ? r.code : '', k = r.branch + '|' + code, s = sums.get(k) || { pcs: 0, ct: 0 };
                s.pcs += r.pcs; s.ct += Number(r.ct ?? 0); sums.set(k, s);
            }
            out.diamond = { columns: ['branch', 'code', 'pcs', 'ct'], rows: [...sums].map(([k, s]) => [...k.split('|'), s.pcs, Math.round(s.ct * 1000) / 1000]),
                codes: Object.fromEntries(lists.byName), source: masters.source || 'dbo.SP_GET_PRODUCT_MAPPING_MASTERS' };
            out.pending = await readPending(c, d, masters);
            /* What went up and down (owner 16-Dec-2026: "kya chez increase huve h ar decrese huvi h"): stock per
               main × product code × location, so the page can set two dates side by side. Code as above (the
               text after the last "-" when the SP master lists it; '' = no code); its master name, active entry
               first. Sums only. */
            const names = new Map();
            for (const r of [...(masters.product || [])].sort((x, y) => Number(y.active !== false) - Number(x.active !== false))) {
                const code = String(r.code ?? '').trim().toUpperCase();
                if (code && !names.has(code)) names.set(code, String(r.name ?? '').trim());
            }
            const prow = (await c.query(
                `SELECT coalesce(nullif(btrim(_main_category), ''), 'others') main, upper(btrim(substring(btrim("Product") from '-([^-]*)$'))) code, `
                + `upper(btrim(_branch_code)) branch, count(*)::int pcs, ${num('"NW"')}::text nw, ${num('"Carat"')}::text ct `
                + 'FROM inventory.stock_snapshots WHERE snapshot_date = $1 GROUP BY 1, 2, 3', [d])).rows;
            const psum = new Map();
            for (const r of prow) {
                const code = r.code && lists.codes.has(r.code) ? r.code : '', k = [r.main, code, r.branch].join('|');
                const s = psum.get(k) || { pcs: 0, nw: 0, ct: 0 };
                s.pcs += r.pcs; s.nw += Number(r.nw ?? 0); s.ct += Number(r.ct ?? 0); psum.set(k, s);
            }
            const r3 = (n) => Math.round(n * 1000) / 1000;
            out.products = { columns: ['main', 'code', 'branch', 'pcs', 'nw', 'ct'],
                rows: [...psum].map(([k, s]) => [...k.split('|'), s.pcs, r3(s.nw), r3(s.ct)]),
                names: Object.fromEntries([...new Set([...psum.keys()].map((k) => k.split('|')[1]))].filter((code) => names.has(code)).map((code) => [code, names.get(code)])) };
        }
        return out;
    } finally {
        await c.query('ROLLBACK').catch(() => {});
        c.release();
    }
}
