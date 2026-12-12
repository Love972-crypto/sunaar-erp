/* ───────────────────────────────────────────────────────────────────────
   Stock re-classification compare — pure rules (no DB, no I/O).

   The owner re-classified the stock in JewelDB (design, manufacture type
   and the like). inventory.stock_snapshots keeps every day's snapshot, so
   an old day and today can be compared tag by tag: a tag present on both
   days that now carries a different Product / MFG_Type / Categary IS the
   mapping (old value → new value). scripts/stock-reclass-compare.mjs reads
   the two days and the masters and hands them to these functions.

   Name matching follows norm.service.js: UPPER(TRIM(value)), blank is
   '(BLANK)', and a NULL _main_category counts as 'others'.
   ─────────────────────────────────────────────────────────────────── */

export const BLANK = '(BLANK)';

/** norm.service nameKey: trimmed, upper-cased, blank → '(BLANK)'. */
export const nameKey = (value) => String(value ?? '').trim().toUpperCase() || BLANK;

/** Display text: trimmed original, blank → '(BLANK)'. */
export const displayName = (value) => String(value ?? '').trim() || BLANK;

/** norm.service pickColumn: exact name, else case-insensitive. */
export const pickColumn = (columns, canonical) => columns.find((c) => c === canonical)
    || columns.find((c) => c.toLowerCase() === canonical.toLowerCase()) || null;

export const mainOf = (row) => row?._main_category || 'others';

export const toNumber = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const n = typeof value === 'number' ? value : Number(String(value).replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : null;
};

const round = (n, places = 3) => (n === null ? null : Math.round(n * 10 ** places) / 10 ** places);

/** The source fields that drive ERP mapping (see norm.service sourceColumns,
 *  stockStorage CATEGORY_RE). Missing ones come back null. */
export const resolveSourceColumns = (columns) => ({
    tag: '_tag_id',
    category: pickColumn(columns, 'Categary') || pickColumn(columns, 'Category') || '_category',
    product: pickColumn(columns, 'Product'),
    mfg: pickColumn(columns, 'MFG_Type'),
    nw: pickColumn(columns, 'NW'),
    carat: pickColumn(columns, 'Carat'),
});

/** One row per tag. A tag held by two showrooms on one day (a transfer) keeps
 *  its first row; the count of such tags is reported. */
export const indexByTag = (rows) => {
    const byTag = new Map();
    let duplicates = 0;
    for (const row of rows) {
        const key = nameKey(row._tag_id);
        if (key === BLANK) continue;
        if (byTag.has(key)) { duplicates += 1; continue; }
        byTag.set(key, row);
    }
    return { byTag, duplicates };
};

/** Tags on both days, as [oldRow, newRow] pairs. */
export const commonPairs = (oldByTag, newByTag) => {
    const pairs = [];
    for (const [tag, oldRow] of oldByTag) {
        const newRow = newByTag.get(tag);
        if (newRow) pairs.push([oldRow, newRow]);
    }
    return pairs;
};

/** Per column: how filled it is on each day and, for tags on both days, how
 *  many changed value. A column only one day has shows as added / dropped. */
export const columnChanges = ({ oldColumns, newColumns, oldRows, newRows, pairs, skip = [] }) => {
    const skipSet = new Set(skip);
    const all = [...new Set([...oldColumns, ...newColumns])].filter((c) => !skipSet.has(c));
    const filled = (rows, col) => rows.reduce((n, r) => n + (nameKey(r[col]) === BLANK ? 0 : 1), 0);
    return all.map((col) => {
        const inOld = oldColumns.includes(col), inNew = newColumns.includes(col);
        let changed = 0;
        if (inOld && inNew) for (const [o, n] of pairs) if (nameKey(o[col]) !== nameKey(n[col])) changed += 1;
        const oldFilled = inOld ? filled(oldRows, col) : 0;
        const newFilled = inNew ? filled(newRows, col) : 0;
        return {
            column: col,
            status: !inOld ? 'NEW COLUMN' : !inNew ? 'DROPPED COLUMN' : changed ? 'VALUES CHANGED' : 'same',
            old_filled: oldFilled,
            new_filled: newFilled,
            common_tags: inOld && inNew ? pairs.length : 0,
            tags_changed: changed,
            pct_changed: inOld && inNew && pairs.length ? round((100 * changed) / pairs.length, 1) : 0,
        };
    }).sort((a, b) => b.tags_changed - a.tags_changed || a.column.localeCompare(b.column));
};

/** old value → new value for one field over tags on both days, with pieces.
 *  `context` columns (e.g. main category) are carried so a mapping can be
 *  read in its bucket. Rows where nothing changed are kept (changed = NO) so
 *  the sheet is a full crosswalk; they sort after the changes. */
export const crosswalk = (pairs, col, { oldCol = col, newCol = col } = {}) => {
    if (!oldCol || !newCol) return [];
    const groups = new Map();
    for (const [o, n] of pairs) {
        const from = displayName(o[oldCol]), to = displayName(n[newCol]);
        const key = `${mainOf(n)}\u0000${nameKey(from)}\u0000${nameKey(to)}`;
        const g = groups.get(key) || { main_category_now: mainOf(n), main_category_before: mainOf(o),
            old_value: from, new_value: to, changed: nameKey(from) === nameKey(to) ? 'NO' : 'YES', pcs: 0 };
        g.pcs += 1;
        groups.set(key, g);
    }
    return [...groups.values()].sort((a, b) => (a.changed === b.changed ? 0 : a.changed === 'YES' ? -1 : 1)
        || b.pcs - a.pcs || a.old_value.localeCompare(b.old_value));
};

/** For each old value, where its tags went: the dominant new value and its
 *  share. This is the proposed rename list (share 100% = clean rename,
 *  less = the old value was split across several new ones). */
export const proposedRenames = (walk) => {
    const byOld = new Map();
    for (const row of walk) {
        const key = `${row.main_category_before}\u0000${nameKey(row.old_value)}`;
        const entry = byOld.get(key) || { main_category: row.main_category_before, old_value: row.old_value, total: 0, targets: [] };
        entry.total += row.pcs;
        entry.targets.push(row);
        byOld.set(key, entry);
    }
    return [...byOld.values()].map((entry) => {
        const targets = entry.targets.sort((a, b) => b.pcs - a.pcs);
        const top = targets[0];
        return {
            main_category: entry.main_category,
            old_value: entry.old_value,
            common_pcs: entry.total,
            proposed_new_value: top.new_value,
            share_pct: round((100 * top.pcs) / entry.total, 1),
            kind: targets.length === 1 ? (top.changed === 'YES' ? 'RENAME' : 'UNCHANGED') : 'SPLIT',
            all_targets: targets.map((t) => `${t.new_value} (${t.pcs})`).join('; '),
        };
    }).filter((r) => r.kind !== 'UNCHANGED')
        .sort((a, b) => b.common_pcs - a.common_pcs);
};

/** Every value of a field across both days: pieces and showrooms each day. */
export const valueSummary = (oldRows, newRows, col, { oldCol = col, newCol = col } = {}) => {
    const values = new Map();
    const add = (rows, c, side) => {
        if (!c) return;
        for (const row of rows) {
            const key = `${mainOf(row)}\u0000${nameKey(row[c])}`;
            const v = values.get(key) || { main_category: mainOf(row), value: displayName(row[c]),
                old_pcs: 0, new_pcs: 0, old_branches: new Set(), new_branches: new Set() };
            v[`${side}_pcs`] += 1;
            v[`${side}_branches`].add(row._branch_id);
            values.set(key, v);
        }
    };
    add(oldRows, oldCol, 'old');
    add(newRows, newCol, 'new');
    return [...values.values()].map((v) => ({
        main_category: v.main_category,
        value: v.value,
        status: v.old_pcs && v.new_pcs ? 'both' : v.new_pcs ? 'NEW ONLY' : 'GONE NOW',
        old_pcs: v.old_pcs,
        new_pcs: v.new_pcs,
        old_showrooms: v.old_branches.size,
        new_showrooms: v.new_branches.size,
    })).sort((a, b) => a.main_category.localeCompare(b.main_category) || b.new_pcs - a.new_pcs || b.old_pcs - a.old_pcs);
};

/** Today's category values that core.categories does not name. stockStorage
 *  needs an exact mapping for showroom proof; the keyword fallback only sets
 *  the bucket, so these are listed even when a bucket was guessed. */
export const unmappedCategories = (newRows, catCol, categories) => {
    const known = new Set(categories.filter((c) => c.is_active !== false).map((c) => nameKey(c.category_name)));
    const out = new Map();
    for (const row of newRows) {
        const key = nameKey(row[catCol]);
        if (known.has(key)) continue;
        const v = out.get(key) || { category: displayName(row[catCol]), bucket_now: mainOf(row), pcs: 0, showrooms: new Set() };
        v.pcs += 1;
        v.showrooms.add(row._branch_id);
        out.set(key, v);
    }
    return [...out.values()].map((v) => ({ category: v.category, bucket_now: v.bucket_now, pcs: v.pcs, showrooms: v.showrooms.size }))
        .sort((a, b) => b.pcs - a.pcs);
};

/** How a configured norm row matches stock (norm.service):
 *    product            main category + Product
 *    mfg_type (child)   main category + parent's Product + MFG_Type
 *    mfg_type (top)     main category + MFG_Type */
const normMatcher = (norm, parentName, cols) => {
    const main = norm.main_category;
    const name = nameKey(norm.name);
    if (norm.norm_type === 'mfg_type') {
        if (!cols.mfg) return null;
        if (norm.parent_product_id) {
            if (!cols.product) return null;
            const parent = nameKey(parentName);
            return (row) => mainOf(row) === main && nameKey(row[cols.product]) === parent && nameKey(row[cols.mfg]) === name;
        }
        return (row) => mainOf(row) === main && nameKey(row[cols.mfg]) === name;
    }
    if (!cols.product) return null;
    return (row) => mainOf(row) === main && nameKey(row[cols.product]) === name;
};

/** Each active norm row: pieces it matched then and now. A norm that had
 *  stock before and none now lost its match in the re-classification. */
export const normCoverage = (norms, oldRows, newRows, oldCols, newCols) => {
    const byId = new Map(norms.map((n) => [Number(n.id), n]));
    return norms.filter((n) => n.is_active !== false).map((norm) => {
        const parentName = norm.parent_product_id ? byId.get(Number(norm.parent_product_id))?.name : null;
        const oldMatch = normMatcher(norm, parentName, oldCols);
        const newMatch = normMatcher(norm, parentName, newCols);
        const oldPcs = oldMatch ? oldRows.reduce((n, r) => n + (oldMatch(r) ? 1 : 0), 0) : null;
        const newPcs = newMatch ? newRows.reduce((n, r) => n + (newMatch(r) ? 1 : 0), 0) : null;
        const status = newPcs === null ? 'SOURCE FIELD MISSING'
            : newPcs === 0 && oldPcs > 0 ? 'LOST MATCH'
            : newPcs === 0 ? 'no stock'
            : oldPcs !== null && newPcs < oldPcs / 2 ? 'DROPPED >50%'
            : 'ok';
        return {
            main_category: norm.main_category,
            norm_type: norm.norm_type || 'product',
            parent_product: parentName || '',
            name: norm.name,
            old_pcs: oldPcs,
            new_pcs: newPcs,
            status,
        };
    }).sort((a, b) => {
        const rank = { 'LOST MATCH': 0, 'SOURCE FIELD MISSING': 1, 'DROPPED >50%': 2, 'no stock': 3, ok: 4 };
        return rank[a.status] - rank[b.status] || (b.old_pcs ?? 0) - (a.old_pcs ?? 0);
    });
};

/** Today's Product (or Product + MFG_Type) values no active norm row matches. */
export const unmatchedByNorms = (newRows, norms, cols) => {
    if (!cols.product) return [];
    const active = norms.filter((n) => n.is_active !== false);
    const productKeys = new Set(active.filter((n) => (n.norm_type || 'product') === 'product')
        .map((n) => `${n.main_category}\u0000${nameKey(n.name)}`));
    const out = new Map();
    for (const row of newRows) {
        const pk = `${mainOf(row)}\u0000${nameKey(row[cols.product])}`;
        if (productKeys.has(pk)) continue;
        const v = out.get(pk) || { main_category: mainOf(row), product: displayName(row[cols.product]), pcs: 0 };
        v.pcs += 1;
        out.set(pk, v);
    }
    return [...out.values()].sort((a, b) => b.pcs - a.pcs);
};

/** Pieces / net weight / carat per main category on each day. */
export const totalsByMain = (oldRows, newRows, oldCols, newCols) => {
    const totals = new Map();
    const add = (rows, cols, side) => {
        for (const row of rows) {
            const t = totals.get(mainOf(row)) || { main_category: mainOf(row), old_pcs: 0, new_pcs: 0, old_nw: 0, new_nw: 0, old_carat: 0, new_carat: 0 };
            t[`${side}_pcs`] += 1;
            if (cols.nw) t[`${side}_nw`] += toNumber(row[cols.nw]) ?? 0;
            if (cols.carat) t[`${side}_carat`] += toNumber(row[cols.carat]) ?? 0;
            totals.set(mainOf(row), t);
        }
    };
    add(oldRows, oldCols, 'old');
    add(newRows, newCols, 'new');
    return [...totals.values()].map((t) => ({ ...t,
        old_nw: round(t.old_nw), new_nw: round(t.new_nw), old_carat: round(t.old_carat), new_carat: round(t.new_carat) }))
        .sort((a, b) => a.main_category.localeCompare(b.main_category));
};

/** The whole comparison from rows already read. Pure. */
export const buildComparison = ({ oldDate, newDate, oldColumns, newColumns, oldRows, newRows, categories = [], norms = [] }) => {
    const oldCols = resolveSourceColumns(oldColumns);
    const newCols = resolveSourceColumns(newColumns);
    const oldIdx = indexByTag(oldRows);
    const newIdx = indexByTag(newRows);
    const pairs = commonPairs(oldIdx.byTag, newIdx.byTag);
    const SYSTEM = ['id', 'snapshot_date', 'source', 'created_at', '_tag_id', '_branch_code', '_branch_id', '_category'];

    const field = (key) => ({ oldCol: oldCols[key], newCol: newCols[key] });
    const walkProduct = crosswalk(pairs, null, field('product'));
    const walkMfg = crosswalk(pairs, null, field('mfg'));
    const walkCategory = crosswalk(pairs, null, field('category'));
    const walkMain = crosswalk(pairs, null, { oldCol: '_main_category', newCol: '_main_category' });

    return {
        meta: {
            old_date: oldDate, new_date: newDate,
            old_rows: oldRows.length, new_rows: newRows.length,
            old_tags: oldIdx.byTag.size, new_tags: newIdx.byTag.size,
            common_tags: pairs.length,
            old_only_tags: oldIdx.byTag.size - pairs.length,
            new_only_tags: newIdx.byTag.size - pairs.length,
            old_same_day_duplicates: oldIdx.duplicates, new_same_day_duplicates: newIdx.duplicates,
            old_columns: oldCols, new_columns: newCols,
        },
        columns: columnChanges({ oldColumns, newColumns, oldRows, newRows, pairs, skip: SYSTEM }),
        renames: {
            product: proposedRenames(walkProduct),
            mfg: proposedRenames(walkMfg),
            category: proposedRenames(walkCategory),
        },
        crosswalk: { product: walkProduct, mfg: walkMfg, category: walkCategory, main: walkMain },
        values: {
            product: valueSummary(oldRows, newRows, null, field('product')),
            mfg: valueSummary(oldRows, newRows, null, field('mfg')),
            category: valueSummary(oldRows, newRows, null, field('category')),
        },
        unmappedCategories: unmappedCategories(newRows, newCols.category, categories),
        norms: normCoverage(norms, oldRows, newRows, oldCols, newCols),
        unmatchedProducts: unmatchedByNorms(newRows, norms, newCols),
        totals: totalsByMain(oldRows, newRows, oldCols, newCols),
    };
};
