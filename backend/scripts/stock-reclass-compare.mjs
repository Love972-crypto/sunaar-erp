/* Stock re-classification compare — old snapshot vs today. READ-ONLY.
 *
 * The owner re-classified the stock in JewelDB (design, MFG type, ...).
 * inventory.stock_snapshots keeps every day, so this compares an old day with
 * the latest one, tag by tag, and writes an Excel workbook that shows:
 *
 *   Summary          dates, tag counts, which source fields were used
 *   Columns          every SP column: added / dropped / how many tags changed
 *   Rename_Product   per old Product value: where its tags went now (proposed mapping)
 *   Rename_MFG       same for MFG_Type
 *   Rename_Category  same for Categary
 *   Walk_*           full old → new crosswalks with pieces
 *   Values_*         every value on each day (NEW ONLY / GONE NOW / both)
 *   Norms            each active norm row: pieces matched then vs now (LOST MATCH = fix)
 *   Unmatched_Products  today's Product values no norm row names
 *   Unmapped_Categories today's Categary values core.categories does not name
 *   Totals           pcs / NW / Carat per main category, then vs now
 *
 * Usage (from backend/, on the server that has backend/.env):
 *   node scripts/stock-reclass-compare.mjs                      # old = latest minus 2 months
 *   node scripts/stock-reclass-compare.mjs --old 2026-10-09
 *   node scripts/stock-reclass-compare.mjs --old 2026-10-09 --new 2026-12-09 --out /tmp/x.xlsx
 *
 * A date with no rows resolves to the nearest EARLIER snapshot date that has
 * rows. Only rows linked to a registered showroom (_branch_id) are compared.
 * Every query runs in one READ ONLY transaction: nothing is written.
 */
import 'dotenv/config';
import path from 'node:path';
import * as XLSX from 'xlsx';
import { pool } from '../src/config/db.js';
import { buildComparison } from '../src/services/stockReclass.rules.js';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, arg, i, all) => {
    if (arg.startsWith('--')) acc.push([arg.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : 'true']);
    return acc;
}, []));
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
for (const key of ['old', 'new']) {
    if (args[key] && args[key] !== 'latest' && !DATE_RE.test(args[key])) {
        console.error(`--${key} must be YYYY-MM-DD (got ${args[key]})`);
        process.exit(2);
    }
}

const quoteIdent = (name) => `"${String(name).replace(/"/g, '""')}"`;
const minusMonths = (ymd, months) => {
    const d = new Date(`${ymd}T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() - months);
    return d.toISOString().slice(0, 10);
};

const client = await pool.connect();
let comparison;
try {
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');

    /** Latest snapshot date on or before `date` that has showroom rows. */
    const resolveDate = async (date) => (await client.query(
        `SELECT MAX(snapshot_date)::text AS d FROM inventory.stock_snapshots
          WHERE _branch_id IS NOT NULL AND ($1::date IS NULL OR snapshot_date <= $1::date)`,
        [date],
    )).rows[0]?.d ?? null;

    const newDate = await resolveDate(!args.new || args.new === 'latest' ? null : args.new);
    if (!newDate) throw new Error('No stock snapshot found for the new date.');
    const oldWanted = args.old || minusMonths(newDate, 2);
    const oldDate = await resolveDate(oldWanted);
    if (!oldDate) throw new Error(`No stock snapshot on or before ${oldWanted}.`);
    if (oldDate === newDate) throw new Error(`Old and new resolve to the same day (${newDate}).`);
    if (oldDate !== oldWanted) console.log(`  · no rows on ${oldWanted}; using nearest earlier day ${oldDate}`);

    /* Every column except binary ones; the table mirrors the SP 1:1. */
    const { rows: colRows } = await client.query(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'inventory' AND table_name = 'stock_snapshots' AND data_type <> 'bytea'
          ORDER BY ordinal_position`);
    const allColumns = colRows.map((r) => r.column_name);
    const selectList = allColumns.map(quoteIdent).join(', ');

    const readDay = async (date) => (await client.query(
        `SELECT ${selectList} FROM inventory.stock_snapshots
          WHERE snapshot_date = $1::date AND _branch_id IS NOT NULL`, [date])).rows;
    console.log(`  · reading ${oldDate} and ${newDate} ...`);
    const oldRows = await readDay(oldDate);
    const newRows = await readDay(newDate);

    /* A column "exists" on a day when at least one row of that day fills it:
       the table keeps every column the SP ever returned. */
    const presentOn = (rows) => allColumns.filter((c) => rows.some((r) => r[c] !== null && r[c] !== undefined && String(r[c]).trim() !== ''));

    const optional = async (sql) => {
        await client.query('SAVEPOINT optional_read');
        try { const { rows } = await client.query(sql); await client.query('RELEASE SAVEPOINT optional_read'); return rows; }
        catch (err) { await client.query('ROLLBACK TO SAVEPOINT optional_read'); console.warn(`  · skipped (${err.message})`); return []; }
    };
    const categories = await optional('SELECT category_name, main_category, is_active FROM core.categories');
    const norms = await optional(`SELECT id, main_category, name, is_active, COALESCE(norm_type, 'product') AS norm_type, parent_product_id
                                    FROM inventory.stock_norm_products`);

    comparison = buildComparison({
        oldDate, newDate,
        oldColumns: presentOn(oldRows), newColumns: presentOn(newRows),
        oldRows, newRows, categories, norms,
    });
    await client.query('ROLLBACK');
} catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error(`✗ ${err.message}`);
    process.exitCode = 1;
} finally {
    client.release();
    await pool.end();
}

if (comparison) {
    const { meta } = comparison;
    const wb = XLSX.utils.book_new();
    const sheet = (name, rows) => XLSX.utils.book_append_sheet(wb,
        rows.length ? XLSX.utils.json_to_sheet(rows) : XLSX.utils.aoa_to_sheet([['(no rows)']]), name);

    sheet('Summary', [
        ...Object.entries(meta).filter(([, v]) => typeof v !== 'object').map(([k, v]) => ({ item: k, value: v })),
        ...['category', 'product', 'mfg', 'nw', 'carat'].map((k) => ({
            item: `source field: ${k}`, value: `old=${meta.old_columns[k] ?? 'MISSING'}  new=${meta.new_columns[k] ?? 'MISSING'}` })),
    ]);
    sheet('Columns', comparison.columns);
    sheet('Rename_Product', comparison.renames.product);
    sheet('Rename_MFG', comparison.renames.mfg);
    sheet('Rename_Category', comparison.renames.category);
    sheet('Walk_Product', comparison.crosswalk.product);
    sheet('Walk_MFG', comparison.crosswalk.mfg);
    sheet('Walk_Category', comparison.crosswalk.category);
    sheet('Walk_MainBucket', comparison.crosswalk.main);
    sheet('Values_Product', comparison.values.product);
    sheet('Values_MFG', comparison.values.mfg);
    sheet('Values_Category', comparison.values.category);
    sheet('Norms', comparison.norms);
    sheet('Unmatched_Products', comparison.unmatchedProducts);
    sheet('Unmapped_Categories', comparison.unmappedCategories);
    sheet('Totals', comparison.totals);

    const out = path.resolve(args.out || `stock-reclass-compare-${meta.old_date}-vs-${meta.new_date}.xlsx`);
    XLSX.writeFile(wb, out);

    const count = (rows, pred) => rows.filter(pred).length;
    console.log(`\n✓ ${meta.old_date} (${meta.old_tags} tags) vs ${meta.new_date} (${meta.new_tags} tags) — ${meta.common_tags} tags on both days`);
    console.log(`  columns changed: ${comparison.columns.filter((c) => c.status !== 'same').map((c) => `${c.column} [${c.status}${c.tags_changed ? ` ${c.tags_changed}` : ''}]`).join(', ') || 'none'}`);
    console.log(`  renames proposed: product ${comparison.renames.product.length}, MFG ${comparison.renames.mfg.length}, category ${comparison.renames.category.length}`);
    console.log(`  norms: ${count(comparison.norms, (n) => n.status === 'LOST MATCH')} lost match, ${count(comparison.norms, (n) => n.status === 'DROPPED >50%')} dropped >50%`);
    console.log(`  today: ${comparison.unmatchedProducts.length} product values without a norm, ${comparison.unmappedCategories.length} categories not in master`);
    console.log(`  workbook: ${out}`);
}
