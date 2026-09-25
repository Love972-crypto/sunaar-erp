/* Per-showroom, per-category movement for the Daily Stock Ledger (LED-01 /
   LED-02, restored 25-Sep-2026 from the pre-batch-18 LedgerCategoryGrid).

   Each showroom card lists, for every visible category, what came in
   (verified inward / unverified arrivals, or new arrivals when receipt
   verification is off; transfers in; customer returns) and what went out
   (sales, transfers out, unexplained out — the stock-loss signal). A figure
   the ledger did not report reads No data, never 0; an explicit 0 stays 0.

   The showroom total is the plain sum of the figures shown. When a category
   has no ledger rows, or one of its open / close / in / out figures is
   unknown, the total adds only what is known and says "partial" with how
   many categories are complete. Pure functions, so web/test/ledger-flows
   reads them without a browser. */
import { MISSING } from '../../../anvatrix/format.js';
import { fullN } from '../../../utils/numberFormat.js';
import { CAT_META, CAT_ORDER } from './ledgerCats.js';

export const ledgerKnown = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
const numberOrNull = (row, key) => (ledgerKnown(row?.[key]) ? Number(row[key]) : null);
const sumOrNull = (...values) => (values.every((v) => v !== null) ? values.reduce((sum, v) => sum + v, 0) : null);

/* +12, −7, 0, or No data. */
export const signedPcs = (n) => {
    if (!ledgerKnown(n)) return MISSING.noData;
    const num = Number(n);
    if (num === 0) return '0';
    return `${num > 0 ? '+' : '−'}${fullN(Math.abs(num), 0)}`;
};
/* An outflow count shown as a movement: 2 sold reads −2. */
const outPcs = (n) => (n === null ? null : -n);

/* One category of one showroom: its in and out parts, in reading order. */
export const categoryMovement = (row, slug, { verificationAvailable = false } = {}) => {
    const meta = CAT_META[slug] || { label: slug, weightKey: 'net_weight', weightLabel: 'g' };
    if (!row) return { slug, label: meta.label, missing: true };
    const arr = numberOrNull(row, 'new_arrival_pcs');
    const vin = numberOrNull(row, 'verified_inward_pcs');
    const unv = numberOrNull(row, 'unverified_arrival_pcs');
    const tIn = numberOrNull(row, 'transfer_in_pcs');
    const cRet = numberOrNull(row, 'customer_return_pcs');
    const sale = numberOrNull(row, 'sale_pcs');
    const tOut = numberOrNull(row, 'transfer_out_pcs');
    const unk = numberOrNull(row, 'unknown_out_pcs');
    const arrivals = verificationAvailable
        ? [
            { key: 'vin', label: 'verified inward', pcs: vin },
            /* More verified receipts than arrivals leaves this negative: a
               verification conflict the Anomalies card explains. */
            { key: 'unv', label: 'unverified arrivals', pcs: unv, risk: unv !== null && unv < 0 },
        ]
        : [{ key: 'arr', label: 'new arrivals', pcs: arr }];
    return {
        slug,
        label: meta.label,
        missing: false,
        open: numberOrNull(row, 'open_pcs'),
        close: numberOrNull(row, 'close_pcs'),
        /* The same basis as the page's Inflows / Outflows: arrivals are
           new_arrival_pcs whether or not they are split. */
        inSum: sumOrNull(arr, tIn, cRet),
        outSum: sumOrNull(sale, tOut, unk),
        inParts: [
            ...arrivals,
            { key: 'tin', label: 'transfers in', pcs: tIn },
            { key: 'ret', label: 'customer returns', pcs: cRet },
        ],
        outParts: [
            { key: 'sale', label: 'sales', pcs: outPcs(sale) },
            { key: 'tout', label: 'transfers out', pcs: outPcs(tOut) },
            /* Left stock with no sale, return or transfer: flagged whenever
               pieces left this way. */
            { key: 'unexp', label: 'unexplained out', pcs: outPcs(unk), risk: unk !== null && unk > 0 },
        ],
    };
};

/* "In +4: verified inward +2 · unverified arrivals +1 · transfers in 0 · customer returns +1" */
export const movementLineText = (direction, sum, parts) => {
    const head = `${direction} ${signedPcs(direction === 'Out' && sum !== null ? -sum : sum)}`;
    return `${head}: ${parts.map((part) => `${part.label} ${signedPcs(part.pcs)}`).join(' · ')}`;
};

/* Every visible category gets a cell, in the ledger's category order. */
export const branchMovement = (categories = [], slugs = CAT_ORDER, options = {}) => slugs.map((slug) => (
    categoryMovement((categories || []).find((row) => row?.main_category === slug), slug, options)
));

/* The showroom's total across the cells shown. */
export const branchMovementTotal = (cells = []) => {
    const total = { open: null, close: null, in: null, out: null, complete: 0, count: cells.length };
    const add = (key, value) => { if (value !== null) total[key] = (total[key] ?? 0) + value; };
    for (const cell of cells) {
        if (cell.missing) continue;
        add('open', cell.open);
        add('close', cell.close);
        add('in', cell.inSum);
        add('out', cell.outSum);
        if ([cell.open, cell.close, cell.inSum, cell.outSum].every((v) => v !== null)) total.complete += 1;
    }
    total.partial = total.complete < total.count;
    total.label = total.count === 1 ? 'Category total' : 'Total';
    return total;
};

/* "open 46 → close 50 pcs · +16 in · −12 out", then "· partial: 3 of 4
   categories complete" when something is missing; No data when nothing
   at all is known. */
export const branchMovementTotalText = (total) => {
    if (!total || [total.open, total.close, total.in, total.out].every((v) => v === null)) return MISSING.noData;
    const pcs = (v) => (v === null ? MISSING.noData : fullN(v, 0));
    const text = `open ${pcs(total.open)} → close ${pcs(total.close)} pcs · ${signedPcs(total.in)} in · ${signedPcs(total.out === null ? null : -total.out)} out`;
    if (!total.partial) return text;
    return `${text} · partial: ${fullN(total.complete, 0)} of ${fullN(total.count, 0)} ${total.count === 1 ? 'category' : 'categories'} complete`;
};
