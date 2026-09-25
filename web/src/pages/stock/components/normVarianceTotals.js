/* The totals line of Below / Above Product Norm (SKC-05, restored
   25-Sep-2026 from the pre-batch-18 section subtitle): affected slabs, the
   physical gap (or excess) pieces and, above norm, the exposure pieces.

   The figures are the server's report.summary, which sums every slab the
   current search keeps (all pages), so the line is labelled for a search.
   A figure the server did not send reads No data, never 0. When stock
   coverage is incomplete, or some slabs' incoming pieces are unknown (their
   exposure counts stock only), the line says so. Compact numbers keep the
   exact figure for a title. Pure (web/test/norm-variance-totals). */
import { MISSING } from '../../../anvatrix/format.js';
import { fullN } from '../../../utils/numberFormat.js';

const known = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const compact = new Intl.NumberFormat('en-IN', { notation: 'compact', compactDisplay: 'short', maximumFractionDigits: 2 });
const shown = (value) => (Math.abs(Number(value)) >= 1000 ? compact.format(Number(value)) : fullN(value, 0));
const exact = (value) => fullN(value, 0);
const plural = (value, one, many) => (known(value) && Number(value) === 1 ? one : many);
/* "30 PCS physical gap", or "PCS physical gap No data" — never "No data slabs". */
const counted = (value, word, render) => (known(value) ? `${render(value)} ${word}` : `${word} ${MISSING.noData}`);

/* config: { metricKey, metricTitle, exposure }. null until a report loads. */
export const normVarianceTotals = (report, config, { searched = false } = {}) => {
    if (!report) return null;
    const summary = report.summary || {};
    const slabs = summary.affectedCells;
    const parts = [
        { text: counted(slabs, plural(slabs, 'slab', 'slabs'), shown), title: counted(slabs, plural(slabs, 'slab', 'slabs'), exact) },
        { text: counted(summary[config.metricKey], config.metricTitle, shown), title: counted(summary[config.metricKey], config.metricTitle, exact) },
    ];
    if (config.exposure) {
        const unknownCells = Number(summary.commitmentsUnknownCells) || 0;
        const stockOnly = unknownCells > 0
            ? ` (${fullN(unknownCells, 0)} ${unknownCells === 1 ? 'slab counts' : 'slabs count'} stock only)`
            : '';
        parts.push({
            text: `${counted(summary.exposurePcs, 'PCS exposure', shown)}${stockOnly}`,
            title: `${counted(summary.exposurePcs, 'PCS exposure', exact)} = stock + incoming − norm${stockOnly}`,
        });
    }
    const coverage = report.coverage;
    if (coverage && coverage.complete === false) {
        const eligible = Number(coverage.eligibleShowrooms);
        const covered = Number(coverage.coveredShowrooms);
        const unknownCells = Number(coverage.unknownMeasurementCells) || 0;
        const reasons = [];
        if (Number.isFinite(eligible) && Number.isFinite(covered) && covered < eligible) {
            reasons.push(`stock for ${fullN(covered, 0)} of ${fullN(eligible, 0)} showrooms`);
        }
        if (unknownCells > 0) {
            reasons.push(`${fullN(unknownCells, 0)} showroom ${unknownCells === 1 ? 'product' : 'products'} with an unknown weight left out`);
        }
        const text = `partial: ${reasons.length ? reasons.join(', ') : 'stock coverage incomplete'}`;
        parts.push({ text, title: text });
    }
    return { label: searched ? 'Total for this search' : 'Total', parts };
};

export const normVarianceTotalsText = (totals) => (totals
    ? `${totals.label}: ${totals.parts.map((part) => part.text).join(' · ')}`
    : '');
