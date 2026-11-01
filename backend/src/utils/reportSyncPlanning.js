import { createHash } from 'node:crypto';
import { reportingDateRange } from './reportingDates.js';
import { computePeriodWindows } from './kittyPeriods.js';
import { REPORT_COVERAGE_CONTRACT } from '../services/reportSourceCoverage.service.js';

export const shiftReportDay = (day, offset) => new Date(Date.parse(`${day}T00:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
export const reportMonthEnd = month => {
    const date = new Date(`${month}-01T00:00:00Z`);
    date.setUTCMonth(date.getUTCMonth() + 1, 0);
    return date.toISOString().slice(0, 10);
};

/** Discovery records every eligible CLOSED window. It does not infer a source
 * result, authorize publication or equate an existing business row with proof.
 * Monthly configuration is part of identity, including changes to period K.
 * Each monthly stream starts at the later of opening and calendar month start. */
export const planReportMonth = ({ month, activeSince, through, periods = 1, cutoffRows = [], defaultCutoff = 6, includeOpenWindows = false }) => {
    reportingDateRange(`${month}-01`, reportMonthEnd(month));
    reportingDateRange(through, through);
    if (activeSince === null) return [];
    reportingDateRange(activeSince, activeSince);
    if (typeof includeOpenWindows!=='boolean'||!Number.isInteger(periods) || periods < 1 || periods > 31 || !Number.isInteger(defaultCutoff) || defaultCutoff < 1 || defaultCutoff > 32767)
        throw new Error('Invalid report planning configuration.');
    const baseline = activeSince > `${month}-01` ? activeSince : `${month}-01`;
    const monthEnd = reportMonthEnd(month);
    const end = monthEnd < through ? monthEnd : through;
    if (baseline > end) return [];
    const seen = new Set();
    const cutoffs = cutoffRows.map(row => {
        if (typeof row.scheme_name !== 'string' || !row.scheme_name.trim() || seen.has(row.scheme_name)
            || !Number.isInteger(Number(row.prematured_inst_no)) || Number(row.prematured_inst_no) < 1 || Number(row.prematured_inst_no) > 32767)
            throw new Error('Invalid Kitty cutoff configuration.');
        seen.add(row.scheme_name);
        return [row.scheme_name, Number(row.prematured_inst_no)];
    }).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
    const revision = pipeline => createHash('sha256').update(JSON.stringify([
        REPORT_COVERAGE_CONTRACT, pipeline, month, activeSince, ...(pipeline === 'kitty' ? [periods, defaultCutoff, cutoffs] : []),
    ])).digest('hex');
    const days = [];
    for (let date = baseline; date <= end; date = shiftReportDay(date, 1)) days.push({ start: date, end: date });
    const stream = (pipeline, windowKind, windows) => ({
        pipeline, windowKind, configRevision: revision(pipeline), baselineFrom: baseline,
        plannedThrough: windows.at(-1)?.end, windows,
    });
    const result = [stream('sales', 'day', days), stream('kitty', 'day', days)];
    if (monthEnd <= through || includeOpenWindows) result.push(stream('kitty', 'month', [{ start: baseline, end: monthEnd }]));
    if (periods > 1) {
        const windows = computePeriodWindows(month, periods)
            .filter(window => window.end >= baseline && (includeOpenWindows ? window.start<=through : window.end <= through))
            .map(window => ({ start: window.start < baseline ? baseline : window.start, end: window.end }));
        if (windows.length) result.push(stream('kitty', 'period', windows));
    }
    return result;
};

/** Recent month first keeps discovery useful during a long historical audit;
 * missing earlier months are still enumerated back to opening, without a
 * sliding lookback that permanently forgets a long outage. */
export const reportMonthsSinceOpening = (activeSince, through) => {
    reportingDateRange(activeSince, through);
    const months = [];
    for (let month = activeSince.slice(0, 7); month <= through.slice(0, 7);) {
        months.push(month);
        month = shiftReportDay(reportMonthEnd(month), 1).slice(0, 7);
    }
    return months.reverse();
};
