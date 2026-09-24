/* Walk-ins from the reception register on the customer-ID CRM pages.
 *
 * Owner decision OQ-03 (walk-in label, batch 6; U260): "Customer IDs
 * registered" counts CRM customer IDs by created date. Once reception
 * registers are imported, a real Walk-ins figure sits beside it on the CRM
 * Overview, Conversion and Non-Conversion pages. The two are never mixed:
 * no conversion or non-conversion figure is ever computed from walk-ins, and
 * no customer-ID figure ever includes them.
 *
 * Data: GET /api/crm/visits/metrics (receptionVisitsApi.metrics) with the
 * page's own range and showroom filter. It is its own query, so a failure
 * reads "Could not load" on the walk-ins card only and never blocks the page.
 *
 * Coverage (backend receptionVisits.service.js visitMetrics):
 *   kpis.walkin_coverage / totals.coverage
 *     'complete'  every expected showroom is imported: the figure is shown;
 *     'partial'   some expected showroom is only partly imported or not at
 *                 all: the card reads "Partial" and names those showrooms;
 *     'none'      nothing imported: "No data", never 0.
 *   showrooms[].state
 *     covered / partial                    the showroom's figure is shown;
 *     no_import / not_open / not_expected  "No data". not_expected (a branch
 *                 that never sells, such as the KHO warehouse) is already
 *                 outside the expected set.
 *
 * Every walk-in element carries data-walkin-basis so the page fixture can
 * check that walk-in wording appears only on walk-in figures and in the
 * basis note (web/test/crm-legacy.browser.mjs).
 */

import { receptionVisitsApi } from '../../../api/receptionVisits.js';
import { useApiQuery } from '../../../hooks/useApiQuery.js';
import { Stat } from '../../../anvatrix/Data.jsx';
import { CrmMetrics, fmtN, isKnownNumber } from './CrmShared.jsx';

export const WALKIN_LABEL = 'Walk-ins (reception register)';
/* The basis tag every walk-in element carries (backend METRICS_BASIS.visits). */
export const WALKIN_BASIS = 'reception_register_visits';

const NO_DATA = 'No data';
const COULD_NOT_LOAD = 'Could not load';

const codesOf = (list) => (Array.isArray(list) ? list.filter(Boolean).map(String) : []);
const joinCodes = (codes) => codes.join(', ');

/* Walk-in visit metrics for the page's range and showroom filter. branchIds
   is an optional array of showroom ids; omitted, the server applies the
   viewer's own showroom scope. */
export const useWalkinMetrics = ({ from, to, branchIds } = {}) => {
    const ids = Array.isArray(branchIds) && branchIds.length ? branchIds.map(String).join(',') : undefined;
    return useApiQuery(
        ['crm', 'visits', 'metrics', { from, to, branchIds: ids || null }],
        ({ signal }) => receptionVisitsApi.metrics({ from, to, branchIds: ids }, { signal }),
    );
};

/* 'complete' | 'partial' | 'none', or null before the metrics arrive. An
   unrecognised answer reads as 'none' (No data), never as a figure. */
export const walkinCoverage = (metrics) => {
    if (!metrics) return null;
    const coverage = metrics.kpis?.walkin_coverage ?? metrics.totals?.coverage;
    return coverage === 'complete' || coverage === 'partial' ? coverage : 'none';
};

/* The walk-in sentence of a page's basis note and its CSV "# Basis" row. */
export const walkinBasisSentence = (query) => {
    const metrics = query?.data;
    if (!metrics) {
        return query?.error
            ? 'Reception walk-in visits could not load, so no walk-in figure is shown.'
            : 'Walk-ins come only from the reception register and are counted separately.';
    }
    const coverage = walkinCoverage(metrics);
    if (coverage === 'complete') {
        return 'Walk-ins come from the reception register and are counted separately; they are never added to customer IDs.';
    }
    if (coverage === 'partial') {
        const missing = codesOf(metrics.totals?.missing_showrooms);
        const partial = codesOf(metrics.totals?.partial_showrooms);
        const gaps = [
            missing.length ? `no register imported for ${joinCodes(missing)}` : '',
            partial.length ? `only part of the period imported for ${joinCodes(partial)}` : '',
        ].filter(Boolean).join('; ');
        return `Walk-ins come from the reception register and cover only part of the period${gaps ? ` (${gaps})` : ''}, so the walk-in total is not shown.`;
    }
    return 'Reception walk-in visits are not yet imported, so no walk-in figure is shown.';
};

/* The Walk-ins KPI card. It waits on, and fails with, its own query only. */
export const WalkinKpiCard = ({ query }) => {
    const metrics = query.data;
    const coverage = walkinCoverage(metrics);
    const totals = metrics?.totals || {};
    let value;
    let missing;
    let caption;
    let title;
    if (query.error) {
        missing = COULD_NOT_LOAD;
        caption = 'Reception register figures are unavailable · Refresh to retry';
    } else if (!metrics && !query.error) {
        missing = 'Loading';
    } else if (coverage === 'complete') {
        value = isKnownNumber(metrics.kpis?.walkin_visits) ? fmtN(metrics.kpis.walkin_visits) : null;
        missing = value == null ? NO_DATA : undefined;
        title = isKnownNumber(totals.expected_showrooms)
            ? `${fmtN(totals.covered_showrooms)} of ${fmtN(totals.expected_showrooms)} showrooms fully imported`
            : undefined;
        caption = 'Register visits · not customer IDs';
    } else if (coverage === 'partial') {
        const noImport = codesOf(totals.missing_showrooms);
        const partial = codesOf(totals.partial_showrooms);
        missing = 'Partial';
        caption = [
            noImport.length ? `No import: ${joinCodes(noImport)}` : '',
            partial.length ? `Part period: ${joinCodes(partial)}` : '',
        ].filter(Boolean).join(' · ') || 'Only part of the period is imported';
        title = 'Some showrooms are not fully imported for this period, so no walk-in total is shown.';
    } else if (metrics) {
        missing = NO_DATA;
        caption = isKnownNumber(totals.expected_showrooms) && Number(totals.expected_showrooms) === 0
            ? 'No showroom trading in this period'
            : 'No reception register imported for this period';
    }
    const fig = missing ? undefined : (title ? <span title={title}>{value}</span> : value);
    return (
        <div
            data-walkin-basis={WALKIN_BASIS}
            data-walkin-coverage={query.error ? 'error' : (coverage || 'loading')}
        >
            <Stat label={WALKIN_LABEL} value={fig} missing={missing} caption={caption} />
        </div>
    );
};

/* What each showroom's walk-in figure rests on (showrooms[].state). */
const STATE_LABEL = {
    covered:      'Register imported for the whole period',
    partial:      'Register imported for part of the period',
    no_import:    'No register imported',
    not_open:     'Not open in this period',
    not_expected: 'No sales on record · not expected',
};
const FIGURE_STATES = new Set(['covered', 'partial']);

/* showrooms[] by branch id, for the per-showroom rows. */
export const walkinRowsById = (metrics) => new Map(
    (Array.isArray(metrics?.showrooms) ? metrics.showrooms : [])
        .filter((row) => row && row.branch_id !== null && row.branch_id !== undefined)
        .map((row) => [String(row.branch_id), row]),
);

/* One showroom's walk-in figure and its import state. A showroom the
   metrics do not list (closed, unassigned) reads "No data". */
export const walkinShowroom = (query, rowsById, branchId) => {
    if (query.error) return { value: COULD_NOT_LOAD, state: COULD_NOT_LOAD };
    if (!query.data) return { value: 'Loading', state: 'Loading' };
    const row = branchId === null || branchId === undefined ? null : rowsById.get(String(branchId));
    if (!row) return { value: NO_DATA, state: 'Not in the reception register scope' };
    const figure = FIGURE_STATES.has(row.state) && isKnownNumber(row.visits);
    return {
        value: figure ? fmtN(row.visits) : NO_DATA,
        state: STATE_LABEL[row.state] || 'Coverage not reported',
    };
};

/* The walk-in block of a showroom's detail row. */
export const WalkinShowroomMetrics = ({ query, rowsById, branchId }) => {
    const walkin = walkinShowroom(query, rowsById, branchId);
    return (
        <div className="crx-walkins" data-walkin-basis={WALKIN_BASIS}>
            <CrmMetrics
                items={[
                    { label: WALKIN_LABEL, value: walkin.value },
                    { label: 'Walk-in import', value: walkin.state },
                ]}
            />
        </div>
    );
};
