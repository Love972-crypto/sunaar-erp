import { stockReport, stockContext, stockReadDb as db, stockTradingSql } from './stockReadContext.service.js';
import { stockNumericSql, stockSumSql } from './stockReporting.rules.js';

const MAIN = new Set(['gold-plain', 'diamond-jewellery', 'pjws', 'others']);
const quote = value => `"${String(value).replace(/"/g, '""')}"`;
/* The JS twin of keySql below: BTRIM strips spaces only, so this does too. A
   JS trim() also strips a tab or a no-break space, so a POS name such as
   "RING<tab>" was keyed apart in SQL but as RING here: its own stock was lost
   and RING's counted twice (audit of 5-Oct-2026). */
const nameKey = value => String(value ?? '').replace(/^ +| +$/g, '').toUpperCase() || '(BLANK)';
const keySql = expression => `UPPER(COALESCE(NULLIF(BTRIM(${expression}::text),''),'(BLANK)'))`;
const signedNumeric = expression => `(CASE WHEN BTRIM(${expression}::text) ~ '^-?[0-9]+([.][0-9]+)?$' THEN BTRIM(${expression}::text)::numeric ELSE NULL END)`;
const put = (map, product, branch, value) => { (map[product] ??= {})[branch] = value; };
const pickColumn = (columns, canonical) => [...columns].find(column => column === canonical)
    || [...columns].find(column => column.toLowerCase() === canonical.toLowerCase()) || null;
const previousFy = date => {
    const year = Number(date.slice(0, 4)) - (Number(date.slice(5, 7)) < 4 ? 1 : 0);
    return { from: `${year - 1}-04-01`, to: `${year}-03-31`, label: `FY ${String(year - 1).slice(-2)}-${String(year).slice(-2)}` };
};

/** Reporting only: this adapter never upgrades schema, inserts discovered names,
 * or treats a report-name match as a reviewed order-capacity mapping. */
export const readCategoryNormGrid = stockReport(async ({ main_category: main, norm_type: type = 'product', date }) => {
    if (!MAIN.has(main) || !['product', 'mfg_type'].includes(type)) throw Object.assign(new Error('Choose a valid norm category and type.'), { status: 400 });
    /* sells (24-Sep-2026): a warehouse (the roster sells flag is FALSE, e.g.
       KHO) holds stock but never sells, so it is never compared with a selling
       norm - its stock is not surplus. Only an explicit FALSE is a warehouse;
       NULL or a missing column keeps the safe default of a selling showroom,
       as branchRoster.service.js does. */
    const context = stockContext(), branches = context.roster.map(branch => ({ ...branch, active_since: branch.activeSince, sells: branch.sells !== false }));
    const ids = branches.map(branch => branch.id), branchStates = new Map(context.coverage.branches.map(branch => [branch.branchId, branch]));
    const schema = (await db.query(`SELECT table_schema,table_name,column_name FROM information_schema.columns
        WHERE (table_schema='inventory' AND table_name=ANY($1::text[])) OR (table_schema='sales' AND table_name='transactions')`,
    [['stock_norm_products', 'stock_norm_slabs', 'stock_norm_values', 'stock_norm_mfg_values', 'stock_cat_norm_values']])).rows;
    const columns = table => new Set(schema.filter(row => `${row.table_schema}.${row.table_name}` === table).map(row => row.column_name));
    const has = (table, fields) => fields.every(field => columns(table).has(field));
    const productColumns = columns('inventory.stock_norm_products'), warnings = [], legacyDefaults = [];
    const productField = (name, fallback) => {
        if (productColumns.has(name)) return `p.${quote(name)}`;
        legacyDefaults.push(name); return fallback;
    };
    let allProducts = [];
    if (has('inventory.stock_norm_products', ['id', 'name', 'main_category'])) {
        const normType = productField('norm_type', "'product'::text"), parent = productField('parent_product_id', 'NULL::integer');
        allProducts = (await db.query(`SELECT p.id,p.name,${normType} AS norm_type,${parent} AS parent_product_id,
            ${productField('is_active', 'TRUE')} AS is_active,${productField('is_hidden', 'FALSE')} AS is_hidden,
            ${productField('sort_order', '0::integer')} AS sort_order,${productField('stock_turn_divisor', 'NULL::integer')} AS stock_turn_divisor
            FROM inventory.stock_norm_products p WHERE p.main_category=$1 ORDER BY sort_order,p.name,p.id`, [main])).rows;
    } else warnings.push('Product configuration is unavailable. Observed source names are shown as unconfigured.');
    if (legacyDefaults.length) warnings.push('Legacy product configuration is being read without changing its schema. Missing configuration fields remain explicit.');
    const configured = allProducts.filter(product => product.norm_type === type && product.parent_product_id == null);
    const products = configured.filter(product => product.is_active === true).map(product => ({ ...product, configured: true }));
    const configuredKeys = new Set(configured.map(product => nameKey(product.name)));
    const nameCounts = new Map();
    for (const product of products) nameCounts.set(nameKey(product.name), (nameCounts.get(nameKey(product.name)) || 0) + 1);
    const productColumn = pickColumn(context.columns, type === 'mfg_type' ? 'MFG_Type' : 'Product');
    const weightColumn = pickColumn(context.columns, main === 'diamond-jewellery' ? 'Carat' : 'NW');
    const unit = main === 'diamond-jewellery' ? 'ct' : 'g';
    if (!productColumn) warnings.push(`The source ${type === 'mfg_type' ? 'MFG type' : 'product'} field is unavailable. Actual values cannot be matched.`);
    if (!weightColumn) warnings.push(`The source ${unit === 'ct' ? 'carat' : 'net weight'} field is unavailable. No other measurement is substituted.`);
    let observed = [];
    if (productColumn && ids.length) {
        const metric = stockNumericSql(weightColumn, context.columns);
        observed = (await db.query(`SELECT ${keySql(`ss.${quote(productColumn)}`)} AS name_key,
            MIN(COALESCE(NULLIF(BTRIM(ss.${quote(productColumn)}::text),''),'(BLANK)')) AS name,
            ss._branch_id AS branch_id,COUNT(*)::integer AS observed_records,
            ${stockSumSql(metric)}::text AS actual_value,COUNT(*) FILTER(WHERE ${metric} IS NULL)::integer AS unknown_measurements
            FROM inventory.stock_snapshots ss WHERE ss.snapshot_date=$1::date AND ss._branch_id=ANY($2::integer[])
            AND ${stockTradingSql()} AND (ss._main_category=$3 OR ($3='others' AND ss._main_category IS NULL))
            GROUP BY name_key,ss._branch_id`, [date, ids, main])).rows;
    }
    const discovered = new Map();
    for (const row of observed) if (!configuredKeys.has(row.name_key) && !discovered.has(row.name_key)) {
        discovered.set(row.name_key, { id: `unconfigured:${type}:${encodeURIComponent(row.name_key)}`, name: row.name,
            configured: false, is_hidden: false, is_active: true, stock_turn_divisor: null, norm_type: type });
    }
    products.push(...[...discovered.values()].sort((a, b) => a.name.localeCompare(b.name)));
    const observedByCell = new Map(observed.map(row => [`${row.name_key}\n${row.branch_id}`, row]));
    const actuals = {}, actualStates = {}, norms = {}, autoNorms = {}, autoNormSlabs = {}, sales = {};
    for (const product of products) for (const branch of branches) {
        const state = branchStates.get(branch.id), observedCell = observedByCell.get(`${nameKey(product.name)}\n${branch.id}`);
        const ambiguous = (nameCounts.get(nameKey(product.name)) || 0) > 1;
        const trading = !['not_trading', 'not_open'].includes(state.state);
        const value = trading && !ambiguous && productColumn && weightColumn
            ? observedCell ? observedCell.actual_value : state.complete ? '0' : null : null;
        put(actuals, product.id, branch.id, value);
        put(actualStates, product.id, branch.id, { state: !trading ? state.state : ambiguous ? 'ambiguous_name'
            : !productColumn || !weightColumn ? 'source_field_missing' : observedCell?.unknown_measurements ? 'measurement_unknown'
            : observedCell ? state.state : state.complete ? 'complete' : 'missing',
            complete: Boolean(state.complete && value !== null), observedRecords: observedCell?.observed_records ?? null });
        put(norms, product.id, branch.id, null); put(autoNorms, product.id, branch.id, null); put(autoNormSlabs, product.id, branch.id, null); put(sales, product.id, branch.id, null);
    }
    const configuredIds = products.filter(product => product.configured).map(product => product.id);
    if (has('inventory.stock_cat_norm_values', ['product_id', 'branch_id', 'norm_value'])) {
        const values = (await db.query(`SELECT product_id,branch_id,CASE WHEN norm_value>=0 AND norm_value::text NOT IN ('NaN','Infinity','-Infinity') THEN norm_value::text ELSE NULL END AS norm_value FROM inventory.stock_cat_norm_values
            WHERE product_id=ANY($1::integer[]) AND branch_id=ANY($2::integer[])`, [configuredIds, ids])).rows;
        for (const row of values) put(norms, row.product_id, row.branch_id, row.norm_value);
    } else warnings.push('Stored category targets are unavailable. Missing targets are not zero.');

    const normTable = type === 'product' ? 'inventory.stock_norm_values' : 'inventory.stock_norm_mfg_values';
    if (has('inventory.stock_norm_slabs', ['id', 'product_id', 'avg_weight'])
        && has(normTable, ['slab_id', 'branch_id', 'norm_pcs', ...(type === 'mfg_type' ? ['mfg_type_id'] : [])])) {
        const parentIds = allProducts.filter(product => product.norm_type === 'product' && product.is_active === true && product.parent_product_id == null).map(product => product.id);
        /* AUTO NORM = Σ(norm_pcs × avg_weight) over complete pairs only.
           Mirrors categoryProductAutoNorm / product-editor NORM WEIGHT: skip a
           slab that lacks pcs or usable avg; do not wipe siblings. Null only
           when zero complete pairs exist (SUM FILTER yields NULL). No invented
           grams. Since 5-Oct-2026 an MFG type follows the same rule over every
           slab of the category's active products: its old every-slab rule left
           the MFG Type Norms tab "Not available" unless that type had a target
           on every slab of every product, so its totals were empty (owner
           request, OWNER_DECISIONS batch 26).

           Disclosure (24-Sep-2026): a norm made of 3 of 5 slabs understates what
           the showroom needs, so the same row also reports how many slabs were
           counted and how many the product has. `usableSlab` is the ONE
           predicate for both the sum and the count, so the value and its
           coverage cannot disagree. */
        const usableSlab = `v.norm_pcs IS NOT NULL AND s.avg_weight IS NOT NULL
                    AND v.norm_pcs>=0 AND s.avg_weight>=0
                    AND s.avg_weight::text NOT IN ('NaN','Infinity','-Infinity')`;
        const query = type === 'product'
            ? `SELECT s.product_id AS product_id,b.branch_id,
                SUM(v.norm_pcs::numeric*s.avg_weight) FILTER (WHERE ${usableSlab})::text AS auto_norm,
                COUNT(*) FILTER (WHERE ${usableSlab})::integer AS norm_slabs_counted,
                COUNT(*)::integer AS norm_slabs_total
                FROM inventory.stock_norm_slabs s CROSS JOIN UNNEST($2::integer[]) b(branch_id)
                LEFT JOIN inventory.stock_norm_values v ON v.slab_id=s.id AND v.branch_id=b.branch_id
                WHERE s.product_id=ANY($1::integer[]) GROUP BY s.product_id,b.branch_id`
            : `SELECT m.mfg_type_id AS product_id,b.branch_id,
                SUM(v.norm_pcs::numeric*s.avg_weight) FILTER (WHERE ${usableSlab})::text AS auto_norm,
                COUNT(*) FILTER (WHERE ${usableSlab})::integer AS norm_slabs_counted,
                COUNT(*)::integer AS norm_slabs_total
                FROM inventory.stock_norm_slabs s CROSS JOIN UNNEST($2::integer[]) b(branch_id) CROSS JOIN UNNEST($1::integer[]) m(mfg_type_id)
                LEFT JOIN inventory.stock_norm_mfg_values v ON v.slab_id=s.id AND v.branch_id=b.branch_id AND v.mfg_type_id=m.mfg_type_id
                WHERE s.product_id=ANY($3::integer[]) GROUP BY m.mfg_type_id,b.branch_id`;
        const values = (await db.query(query, type === 'product' ? [configuredIds, ids] : [configuredIds, ids, parentIds])).rows;
        for (const row of values) {
            put(autoNorms, row.product_id, row.branch_id, row.auto_norm);
            put(autoNormSlabs, row.product_id, row.branch_id, { counted: row.norm_slabs_counted, total: row.norm_slabs_total });
        }
    } else warnings.push('Auto norms need stored slab averages and piece targets. Missing configuration remains not set.');

    const fy = previousFy(date), salesFields = columns('sales.transactions');
    const salesRequired = ['_branch_id', '_main_category', 'sale_date', 'qty', ...(type === 'mfg_type' ? ['mfg_type'] : ['cat', 'productcat'])];
    let salesObserved = 0;
    if (salesRequired.every(field => salesFields.has(field)) && configuredIds.length && ids.length) {
        const metric = field => salesFields.has(field) ? signedNumeric(`t.${quote(field)}`) : 'NULL::numeric';
        const match = type === 'mfg_type' ? `${keySql('t.mfg_type')}=p.name_key`
            : `(${keySql('t.cat')}=p.name_key OR ${keySql('t.productcat')}=p.name_key)`;
        const ambiguous = type === 'mfg_type' ? 'FALSE'
            : `(${keySql('t.cat')}<>${keySql('t.productcat')} AND ${keySql('t.cat')}=ANY($6::text[]) AND ${keySql('t.productcat')}=ANY($6::text[]))`;
        const rows = (await db.query(`SELECT p.id AS product_id,t._branch_id AS branch_id,COUNT(*)::integer AS count,
            CASE WHEN BOOL_OR(${ambiguous}) THEN NULL ELSE ${stockSumSql(metric('qty'))}::text END AS qty,
            CASE WHEN BOOL_OR(${ambiguous}) THEN NULL ELSE ${stockSumSql(metric('nw'))}::text END AS net_weight,
            CASE WHEN BOOL_OR(${ambiguous}) THEN NULL ELSE ${stockSumSql(metric('dmdwt'))}::text END AS carat
            FROM sales.transactions t JOIN core.v_active_branches b ON b.id=t._branch_id AND b.is_active=TRUE
            JOIN jsonb_to_recordset($1::jsonb) p(id integer,name_key text) ON ${match}
            WHERE t._main_category=$2 AND t._branch_id=ANY($3::integer[]) AND t.sale_date BETWEEN $4::date AND $5::date
            AND b.active_since IS NOT NULL AND t.sale_date>=b.active_since
            GROUP BY p.id,t._branch_id`,
        [JSON.stringify(products.filter(product => product.configured).map(product => ({ id: product.id, name_key: nameKey(product.name) }))), main, ids, fy.from, fy.to,
            ... (type === 'product' ? [[...nameCounts.keys()]] : [])])).rows;
        for (const row of rows) {
            salesObserved += 1;
            const product = products.find(product => product.id === row.product_id);
            put(sales, row.product_id, row.branch_id, { count: row.count, qty: (nameCounts.get(nameKey(product.name)) || 0) > 1 ? null : row.qty,
                netWeight: (nameCounts.get(nameKey(product.name)) || 0) > 1 ? null : row.net_weight,
                carat: (nameCounts.get(nameKey(product.name)) || 0) > 1 ? null : row.carat, completeness: 'unverified' });
        }
    } else warnings.push('The previous financial year sales source or its required fields are unavailable.');
    /* autoNormSlabs[p][b]: { counted, total } slabs behind an auto norm (product
       or MFG type), or null (no slabs, unconfigured). counted < total means the
       auto norm is partial; counted 0 always pairs with a null auto norm. */
    return { products, branches, norms, actuals, actualStates, autoNorms, autoNormSlabs, sales,
        // Category weight/carat targets are for monitoring; ordering limits use Product PCS norms.
        meta: { main_category: main, norm_type: type, unit, productColumn, weightColumn, snapshotDate: date, capacityRelevant: false,
            salesFyLabel: fy.label, salesRange: { from: fy.from, to: fy.to },
            salesSource: { state: salesObserved ? 'observed' : 'unavailable', completeness: 'unverified', observedCells: salesObserved || null },
            configuration: { available: has('inventory.stock_norm_products', ['id','name','main_category']), canHide: productColumns.has('is_hidden'),
                legacyDefaults: [...new Set(legacyDefaults)], unconfiguredRows: discovered.size }, warnings } };
});
