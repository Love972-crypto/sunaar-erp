import { stockDecimalSum, stockMoneyTitle } from '../../utils/stockReporting.js';
import { prettyDate } from '../../utils/numberFormat.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';

const decimal = value => stockDecimalSum([value]);
const id = value => ['string', 'number'].includes(typeof value) && /^[1-9][0-9]*$/.test(String(value));
const whole = value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
/* A product or MFG name keeps everything but its edge spaces, as the SQL BTRIM of
   the Category Norms name key and of the drill's own filter does: a POS name
   ending in a tab or a no-break space is a different row from the clean name,
   and its click must open its own pieces (5-Oct-2026). */
const NAME_FILTERS = new Set(['product', 'mfgType']);
export const drillFilters = filters => Object.fromEntries(['product', 'branchId', 'branchCode', 'vendor', 'karat', 'mfgType', 'slabMin', 'slabMax']
    .filter(key => filters?.[key] !== undefined && filters[key] !== null && filters[key] !== '')
    .map(key => [key, NAME_FILTERS.has(key) ? String(filters[key]).replace(/^ +| +$/g, '') : String(filters[key]).trim()]));
export const drillRowId = row => JSON.stringify([String(row.snapshot_date).slice(0, 10), String(row._tag_id), String(row._branch_id), String(row.id)]);
export const drillNumber = (value, digits = 2) => decimal(value) === null ? 'Not available'
    : !Number.isFinite(Number(value)) ? 'Large value'
    : new Intl.NumberFormat('en-IN', { notation: Math.abs(Number(value)) >= 100000 ? 'compact' : 'standard', maximumFractionDigits: digits }).format(Number(value));
export const drillNumberTitle = (value, unit = '') => decimal(value) === null ? 'Not available'
    : `${Number.isFinite(Number(value)) ? stockMoneyTitle(decimal(value)).replace(/^₹/, '') : decimal(value)}${unit ? ` ${unit}` : ''}`;
const numericColumn = column => /^(NW|Carat|CTS|DMDWT|Stock[_\s-]?Value|Net[_\s-]?Weight)$/i.test(column || '');
export const drillValue = (value, column) => {
    if (value === null || value === undefined || value === '') return numericColumn(column) ? 'Not available' : '—';
    if (typeof value === 'object') return JSON.stringify(value);
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(T|$)/.test(value)) return prettyDate(value.slice(0, 10));
    if (typeof value === 'number' || numericColumn(column)) return drillNumber(value);
    return String(value);
};

export function decodeDrillResponse(raw, { cat, date, page }) {
    const fail = () => { throw new Error('Stock details did not match this selection. Reload the panel to check the source.'); };
    const perPage = PAGINATION_PAGE_SIZE;
    if (!raw || raw.date !== date || raw.category !== cat || !Array.isArray(raw.rows)
        || !Array.isArray(raw.columns) || raw.columns.some(column => typeof column !== 'string')
        || new Set(raw.columns).size !== raw.columns.length || !whole(raw.total) || !whole(raw.branches)
        || !raw.sourceVersion || typeof raw.sourceVersion !== 'string' || !Array.isArray(raw.coverage?.branches)
        || raw.pagination?.page !== page || raw.pagination?.perPage !== perPage || raw.pagination?.total !== raw.total
        || raw.pagination?.pages !== Math.max(1, Math.ceil(raw.total / perPage)) || raw.rows.length > perPage) return fail();
    const allowed = new Set(raw.coverage.branches.map(branch => String(branch.branchId)));
    if (raw.rows.some(row => !id(row?.id) || !id(row?._branch_id) || typeof row._tag_id !== 'string'
        || String(row.snapshot_date).slice(0, 10) !== date || !allowed.has(String(row._branch_id)))) return fail();
    if (new Set(raw.rows.map(drillRowId)).size !== raw.rows.length) return fail();
    for (const key of ['pieces', 'netWeight', 'carat', 'stockValue']) {
        const value = raw.metrics?.[key];
        if (value !== null && decimal(value) === null) return fail();
    }
    return raw;
}

/* CLEANUP-R2-G7-FU3: validateDrillExport and drillSourceLabel are deleted. The
   drill-down export is a server-built workbook since U245, so the duplicate-row
   check belongs to that read, not to a client validator nothing calls; and the
   per-row source label was never rendered — decodeDrillResponse already refuses
   a row whose branch is outside coverage.branches. decodeDrillResponse below is
   the live guard and keeps the drillRowId uniqueness check per page. */
