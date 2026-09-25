/* Floor MIS — salesperson performance, conversion, sources, turns and rush
   hours from the live gate tables. Every figure comes from roster-marked
   showroom-days; a missing figure reads "No data" (or "Floor not marked"),
   never 0. Conversion is purchased over closed forms that recorded the
   answer; an open visit is never a "did not purchase". */

import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { api } from '../../api/client.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { businessToday } from '../../utils/salesReporting.js';
import { downloadCsv, fetchAllPages, toCsv, toReportCsv, toReportMeta } from '../../utils/csv.js';
import { PageHeader, Section, Surface, Tools } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, RecordList, Stat } from '../../anvatrix/Data.jsx';
import { MISSING, formatDate } from '../../anvatrix/format.js';
import { useMedia } from '../../anvatrix/theme.js';
import { phoneLabel } from '../../components/shared/PhoneLabel.jsx';
import '../../anvatrix/floor-report.css';
import {
    FLOOR_REPORT_SOURCES,
    FLOOR_RSO_COLUMNS,
    floorBarScale,
    floorCountText,
    floorDecimalText,
    floorDurationFull,
    floorDurationLabel,
    floorDurationText,
    floorGapText,
    floorHourLabel,
    floorHourWindow,
    floorKindLabel,
    floorMisRequest,
    floorMisTables,
    floorPageOf,
    floorRateText,
    floorReportActorKey,
    floorReportDefaults,
    floorReportFilterError,
    floorReportFilters,
    floorReportFullCount,
    floorReportPage,
    floorReportParams,
    floorReportRequest,
    floorStatusLabel,
    readFloorReportRange,
    sortFloorRows,
    writeFloorReportRange,
} from './floorReportModel.js';

const NOT_MARKED = 'Floor not marked';

const when = (value) => {
    if (!value) return 'Not recorded';
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return 'Not recorded';
    return new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
    }).format(date);
};

const personText = (name, code) => {
    if (name && code) return `${name} · ${code}`;
    if (name) return name;
    if (code) return code;
    return 'Not recorded';
};

const branchText = (code, name) => {
    if (code && name) return `${code} · ${name}`;
    return code || name || 'Not recorded';
};

const plural = (value, one, many = `${one}s`) => `${floorReportFullCount(value) || '0'} ${Number(value) === 1 ? one : many}`;

const dayShort = (day) => {
    const date = new Date(`${day}T00:00:00Z`);
    if (!Number.isFinite(date.getTime())) return day;
    return new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short' }).format(date);
};

/* Rate with its basis in the tooltip: "3 of 7 closed forms". */
const RateCell = ({ rate, yes, recorded }) => {
    const text = floorRateText(rate);
    if (rate == null) return <span className="fr-missing">{text}</span>;
    return <span title={`${floorReportFullCount(yes)} of ${floorReportFullCount(recorded)} closed forms with an answer`}>{text}</span>;
};

const DurationCell = ({ ms, count }) => {
    if (ms == null) return <span className="fr-missing">No data</span>;
    return (
        <span title={`${floorDurationFull(ms)} · mean of ${plural(count, 'closed visit')}`}>
            {floorDurationLabel(ms)}
        </span>
    );
};

const Count = ({ value }) => (
    value == null ? <span className="fr-missing">No data</span> : <>{floorCountText(value)}</>
);

/* Sortable column header: a ghost Button inside the th; the th carries aria-sort. */
const SortHeader = ({ column, sort, onSort }) => {
    const on = sort.key === column.key;
    return (
        <th
            scope="col"
            className={column.numeric ? 'ax-num' : undefined}
            aria-sort={on ? sort.direction : 'none'}
        >
            <Button
                label={column.label}
                variant="ghost"
                size="sm"
                className={`fr-sort${on ? ' is-on' : ''}`}
                onClick={() => onSort(column.key)}
                title={`Sort by ${column.label}`}
            />
        </th>
    );
};

/* Horizontal share bar (ax-meter). A missing share draws no bar. */
const ShareBar = ({ share, tone }) => {
    if (share == null) return null;
    const width = `${Math.max(0, Math.min(1, share)) * 100}%`;
    return (
        <div className="ax-meter-track fr-share" aria-hidden="true">
            <div className={`ax-meter-fill${tone ? ` ax-meter-fill-${tone}` : ''}`} style={{ width }} />
        </div>
    );
};

/* Column chart in HTML. Each column: total height = value, darker part =
   purchased. A column with no data draws a dashed placeholder, never a bar
   of zero height that would read as zero. */
const Columns = ({ items, label, dense = false }) => {
    const scale = floorBarScale(items.map((item) => item.value));
    return (
        <div className={`fr-cols${dense ? ' fr-cols--dense' : ''}`} role="img" aria-label={label}>
            {items.map((item, index) => {
                const ratio = scale[index];
                const part = ratio != null && item.value > 0 && item.part != null
                    ? Math.min(1, item.part / item.value)
                    : 0;
                return (
                    <div className="fr-col" key={item.key} title={item.title}>
                        <div className="fr-col-plot">
                            {ratio == null ? (
                                <span className="fr-col-none" />
                            ) : (
                                <span className="fr-col-bar" style={{ height: `${ratio * 100}%` }}>
                                    {part > 0 ? <span className="fr-col-part" style={{ height: `${part * 100}%` }} /> : null}
                                </span>
                            )}
                        </div>
                        <span className="fr-col-label">{item.label}</span>
                    </div>
                );
            })}
        </div>
    );
};

const Legend = ({ items }) => (
    <div className="ax-chart-legend">
        {items.map((item) => (
            <span className="ax-chart-key" key={item.label}>
                <span className={`ax-chart-swatch ${item.className}`} />
                <span className="ax-chart-key-label">{item.label}</span>
            </span>
        ))}
    </div>
);

export default function FloorReport() {
    const { user } = useAuth();
    const actorKey = floorReportActorKey(user);
    return <FloorReportWorkspace key={actorKey} actorKey={actorKey} />;
}

function FloorReportWorkspace({ actorKey }) {
    const [params, setParams] = useSearchParams();
    /* The KPI tiles go two to a line under 600px (floor-report.css), where a
       long label took two lines: it shows its short form there (owner
       decision 25-Sep-2026: no label wraps on a phone). */
    const twoUp = useMedia('(max-width: 599px)');
    const [today] = useState(() => businessToday());
    const filters = useMemo(() => floorReportFilters(params, today), [params, today]);
    const filterKey = JSON.stringify(filters);
    const [draft, setDraft] = useState(filters);
    const page = floorReportPage(params.get('page'));
    const notesPage = floorReportPage(params.get('npage'));
    const closesPage = floorReportPage(params.get('cpage'));
    const repeatPage = floorReportPage(params.get('rpage'));
    const appliedError = floorReportFilterError(filters, today);
    const draftError = floorReportFilterError(draft, today);
    const [sort, setSort] = useState({ key: 'walkings', direction: 'descending' });
    const [rsoPage, setRsoPage] = useState(1);
    const [exporting, setExporting] = useState('');

    useEffect(() => {
        setDraft(JSON.parse(filterKey));
        setRsoPage(1);
    }, [filterKey]);

    const commit = (next, nextPage = 1, replace = false) => {
        const built = floorReportParams(params, next, nextPage);
        built.delete('npage');
        built.delete('cpage');
        built.delete('rpage');
        setParams(built, { replace });
    };

    const commitList = (key, nextPage) => {
        const built = floorReportParams(params, filters, page);
        for (const [name, value] of [['npage', notesPage], ['cpage', closesPage], ['rpage', repeatPage]]) {
            const target = name === key ? nextPage : value;
            if (target > 1) built.set(name, String(target));
            else built.delete(name);
        }
        setParams(built);
    };

    useEffect(() => {
        if (params.get('from') || params.get('to')) return;
        const saved = readFloorReportRange(actorKey);
        if (!saved) return;
        const next = { ...filters, from: saved.from, to: saved.to };
        if (floorReportFilterError(next, today)) return;
        writeFloorReportRange(actorKey, next.from, next.to);
        commit(next, 1, true);
    }, [actorKey]); // eslint-disable-line react-hooks/exhaustive-deps

    const apply = () => {
        const next = floorReportFilters(new URLSearchParams(Object.entries(draft).map(([key, value]) => [key, value])), today);
        if (floorReportFilterError(next, today)) return false;
        writeFloorReportRange(actorKey, next.from, next.to);
        commit(next);
        return true;
    };

    const reset = () => {
        const next = floorReportDefaults(today);
        setDraft(next);
        writeFloorReportRange(actorKey, next.from, next.to);
        commit(next);
    };

    const update = (field) => (value) => setDraft((current) => ({ ...current, [field]: value }));

    const showroomsQ = useApiQuery(
        ['floor', 'report-showrooms', actorKey],
        async () => {
            const { data } = await api.get('/floor/showrooms');
            return data.showrooms || [];
        },
        { retry: false },
    );

    const peopleQ = useApiQuery(
        ['floor', 'report-people', actorKey, draft.branchId || filters.branchId],
        async () => {
            const { data } = await api.get('/floor/report/people', {
                params: { branch_id: draft.branchId || filters.branchId || undefined },
            });
            return data.people || [];
        },
        { retry: false },
    );

    const misRequest = floorMisRequest(filters, repeatPage);
    const misQ = useApiQuery(
        ['floor', 'report', actorKey, misRequest],
        async ({ signal }) => {
            const { data } = await api.get('/floor/report', { params: misRequest, signal });
            return data;
        },
        { enabled: !appliedError, retry: false, staleTime: 0 },
    );

    const recordsRequest = { ...floorReportRequest({ ...filters, view: 'records' }, page), npage: notesPage, cpage: closesPage };
    const recordsQ = useApiQuery(
        ['floor', 'report', actorKey, recordsRequest],
        async ({ signal }) => {
            const { data } = await api.get('/floor/report', { params: recordsRequest, signal });
            return data;
        },
        { enabled: !appliedError, retry: false, staleTime: 0 },
    );

    const mis = misQ.data;
    const records = recordsQ.data;
    const loading = !appliedError && !misQ.error && !mis;
    const error = appliedError
        ? `${appliedError.message} Apply corrected filters to load the report.`
        : misQ.error;
    const errorText = typeof error === 'string'
        ? error
        : error ? getApiErrorMessage(error, 'The floor report could not be loaded. Try again.') : '';
    const recordsLoading = !appliedError && !recordsQ.error && !records;
    const recordsError = appliedError ? errorText : recordsQ.error
        ? getApiErrorMessage(recordsQ.error, 'The visit records could not be loaded. Try again.')
        : '';

    useEffect(() => {
        if (!records?.rows?.pagination || recordsQ.isFetching || recordsError) return;
        if (records.rows.pagination.page !== page) commit(filters, records.rows.pagination.page, true);
    }, [records, recordsQ.isFetching, recordsError, page]); // eslint-disable-line react-hooks/exhaustive-deps

    const showroomOptions = [
        { value: '', label: 'All showrooms' },
        ...(showroomsQ.data || []).map((row) => ({ value: String(row.id), label: branchText(row.code, row.name) })),
    ];
    const peopleOptions = [
        { value: '', label: 'All RSOs' },
        ...(peopleQ.data || []).map((row) => ({ value: String(row.id), label: personText(row.name, row.empCode) })),
    ];

    const summary = mis?.summary;
    const analysis = mis?.analysis;
    const totals = analysis?.totals;
    const unmarked = Boolean(mis) && analysis?.rosterMarked === false;
    const partial = Boolean(analysis?.rosterMarked) && (summary?.showroomsUnmarked || 0) > 0;
    const blank = loading ? 'Loading…' : error ? 'Unavailable' : unmarked ? NOT_MARKED : MISSING.noData;
    const sourceNote = filters.source ? ' Source filter applied.' : '';

    /* ---------- KPI strip ---------- */
    const trendDays = analysis?.daily || [];
    const kpis = [
        {
            key: 'customers',
            label: 'Walk-ins',
            value: totals ? floorCountText(totals.customers) : null,
            caption: totals
                ? `${plural(totals.walkings, 'walking turn')} · ${plural(totals.personal, 'asked by name', 'asked by name')}`
                : 'Customers who came in, sent-back rows left out',
        },
        {
            key: 'purchased',
            label: 'Purchased',
            value: totals ? floorCountText(totals.purchasedYes) : null,
            caption: totals ? `Of ${plural(totals.purchaseRecorded, 'closed form')} with an answer` : 'Closed forms that purchased',
        },
        {
            key: 'conversion',
            label: 'Conversion',
            value: totals && totals.purchaseRate != null ? floorRateText(totals.purchaseRate) : null,
            missingText: totals && totals.purchaseRate == null ? 'No closed form yet' : null,
            caption: 'Purchased ÷ closed forms with an answer. Open visits are left out.',
        },
        {
            key: 'kitty',
            label: 'Kitty enrolled',
            value: totals ? floorCountText(totals.kittyYes) : null,
            caption: totals
                ? (totals.kittyRate == null ? 'No closed form recorded kitty' : `${floorRateText(totals.kittyRate)} of ${plural(totals.kittyRecorded, 'closed form')}`)
                : 'Closed forms with kitty',
        },
        {
            key: 'time',
            label: 'Average time with customer',
            short: 'Average time',
            value: totals && totals.averageWithCustomerMs != null ? floorDurationText(totals.averageWithCustomerMs) : null,
            missingText: totals && totals.averageWithCustomerMs == null ? 'No closed visit' : null,
            caption: totals && totals.withCustomerCount
                ? `Mean of ${plural(totals.withCustomerCount, 'closed visit')}, open to close · median ${floorDurationText(totals.medianWithCustomerMs)}`
                : 'Mean of closed visits, open to close',
        },
        {
            key: 'lost',
            label: 'Lost at the gate',
            value: totals ? floorCountText(totals.gateNotes) : null,
            caption: totals
                ? `Asked for someone and left · ${plural(totals.sentBack, 'send-back')} · ${plural(totals.exceptionCloses, 'incomplete close')}`
                : 'Asked for someone and left',
        },
    ];

    /* ---------- Salesperson table ---------- */
    const rsoRows = sortFloorRows(analysis?.rsos || [], sort.key, sort.direction);
    const rsoPaged = floorPageOf(rsoRows, rsoPage);
    const onSort = (key) => {
        setSort((current) => (current.key === key
            ? { key, direction: current.direction === 'descending' ? 'ascending' : 'descending' }
            : { key, direction: key === 'name' ? 'ascending' : 'descending' }));
        setRsoPage(1);
    };

    /* ---------- Fairness ---------- */
    const fairRows = sortFloorRows((analysis?.rsos || []).filter((row) => row.presentDays > 0), 'turnsGap', 'descending');
    const fairPaged = floorPageOf(fairRows, 1);
    const maxGap = Math.max(0, ...fairRows.map((row) => Math.abs(Number(row.turnsGap) || 0)));

    /* ---------- Loyalty ---------- */
    const askedRows = sortFloorRows((analysis?.rsos || []).filter((row) => row.askedTotal > 0), 'askedTotal', 'descending');
    const askedPaged = floorPageOf(askedRows, 1);

    /* ---------- Hours / weekdays ---------- */
    const hourRows = floorHourWindow(analysis?.hours || []);
    const peakHour = analysis?.peakHour;
    const weekdayRows = analysis?.weekdays || [];
    const busiestWeekday = weekdayRows
        .filter((row) => row.perMarkedShowroomDay != null)
        .reduce((best, row) => (!best || row.perMarkedShowroomDay > best.perMarkedShowroomDay ? row : best), null);

    const outcomes = analysis?.outcomes;
    const sources = analysis?.sources || [];
    const showroomRows = analysis?.showrooms || [];
    const repeat = analysis?.repeat;

    /* ---------- Export ---------- */
    const showroomLabel = showroomOptions.find((option) => option.value === filters.branchId)?.label || 'All showrooms';
    const rsoLabel = peopleOptions.find((option) => option.value === filters.employeeId)?.label || (filters.employeeId ? `RSO ${filters.employeeId}` : 'All RSOs');
    const sourceLabel = FLOOR_REPORT_SOURCES.find((option) => option.value === filters.source)?.label || 'All sources';
    const exportMeta = (report, notes = []) => ({
        report,
        scope: 'Showrooms on your account',
        filters: [['From', filters.from], ['Through', filters.to], ['Showroom', showroomLabel], ['RSO', rsoLabel], ['Source', sourceLabel]],
        dateBasis: 'Visit date (India business day); hours are arrival time in IST',
        timezone: 'Asia/Kolkata',
        coverage: analysis
            ? `${floorReportFullCount(analysis.markedShowroomDays) || '0'} of ${floorReportFullCount(analysis.totalShowroomDays) || '0'} showroom-days had a roster; unmarked days are left out`
            : undefined,
        notes: [
            ['Contacts', 'Customer names and mobiles are not exported'],
            ['Conversion', 'Purchased ÷ closed forms that recorded the answer; open visits are left out'],
            ['Missing', 'A blank cell is no data, not zero'],
            ...notes,
        ],
    });

    const exportMis = () => {
        if (!analysis || exporting) return;
        setExporting('mis');
        try {
            const parts = [toReportMeta(exportMeta('Floor MIS'))];
            for (const table of floorMisTables(analysis)) {
                parts.push('', `"# Table","${table.title.replace(/"/g, '""')}"`, toCsv(table.rows, table.columns));
            }
            downloadCsv(`floor-mis-${filters.from}-to-${filters.to}.csv`, parts.join('\n'));
            toast.success('Floor MIS downloaded.');
        } catch (failure) {
            toast.error(getApiErrorMessage(failure, 'Could not prepare the download.'));
        } finally {
            setExporting('');
        }
    };

    const exportVisits = async () => {
        if (exporting) return;
        const total = records?.rows?.pagination?.total;
        if (!total) { toast.error('No visits in this filter to export.'); return; }
        setExporting('visits');
        const tid = toast.loading(`Preparing ${floorReportFullCount(total)} visits…`);
        try {
            const base = floorReportRequest({ ...filters, view: 'records' }, 1);
            const all = await fetchAllPages(async ({ page: at, perPage }) => {
                const { data } = await api.get('/floor/report', { params: { ...base, page: at, perPage, export: 1 } });
                return { rows: data.rows.data, pagination: data.rows.pagination };
            }, {}, { perPage: 1000 });
            const columns = [
                { key: 'day', label: 'Date' },
                { key: 'branchCode', label: 'Showroom', text: true },
                { key: 'token', label: 'Token' },
                { key: 'openedAt', label: 'Arrival (IST)', format: (value) => (value ? when(value) : '') },
                { key: 'visitKind', label: 'Kind', format: (_, row) => floorKindLabel(row) },
                { key: 'status', label: 'Status', format: (_, row) => floorStatusLabel(row) },
                { key: 'assignedName', label: 'RSO' },
                { key: 'requestedName', label: 'Asked for' },
                { key: 'sourceLabel', label: 'Source' },
                { key: 'purchasedLabel', label: 'Purchased' },
                { key: 'kittyLabel', label: 'Kitty' },
                { key: 'withCustomerMs', label: 'Time with customer (min)', format: (value) => (value == null ? '' : Math.round(value / 60000)) },
                { key: 'closeReason', label: 'Close reason' },
                { key: 'closedByName', label: 'Closed by' },
            ];
            downloadCsv(`floor-visits-${filters.from}-to-${filters.to}.csv`, toReportCsv(exportMeta('Floor visits'), all.rows, columns));
            toast.success(`${all.rows.length} visits downloaded.`, { id: tid });
        } catch (failure) {
            toast.error(getApiErrorMessage(failure, 'Could not prepare the download.'), { id: tid });
        } finally {
            setExporting('');
        }
    };

    /* ---------- Record lists (unchanged detail) ---------- */
    const recordItems = (records?.rows?.data || []).map((row) => ({
        id: row.id,
        title: `Token ${row.token ?? 'not recorded'}`,
        meta: [formatDate(row.day) || row.day, branchText(row.branchCode, row.branchName), floorKindLabel(row), floorStatusLabel(row)]
            .filter(Boolean).join(' · '),
        badge: row.rosterMarked === false
            ? { label: 'Unmarked day', tone: 'warn' }
            : row.countsAsWalking ? { label: 'Counts', tone: 'ok' } : undefined,
        facts: [
            { k: 'Arrival', v: when(row.openedAt) },
            { k: 'RSO', v: personText(row.assignedName, row.assignedCode) },
            ...(row.requestedId ? [{ k: 'Asked for', v: personText(row.requestedName, row.requestedCode) }] : []),
            { k: 'Customer', v: row.customerName || 'Not recorded' },
            { k: 'Mobile', v: row.customerMobile || 'Not recorded' },
            { k: 'Source', v: row.sourceLabel || 'Not recorded' },
            { k: 'Purchased', v: row.purchasedLabel || 'Not recorded' },
            { k: 'Kitty', v: row.kittyLabel || 'Not recorded' },
            {
                k: 'Time with customer',
                v: row.withCustomerMs == null
                    ? 'Not recorded'
                    : <span title={floorDurationFull(row.withCustomerMs)}>{floorDurationLabel(row.withCustomerMs)}</span>,
            },
            ...(row.closeReason ? [
                { k: 'Close reason', v: row.closeReason },
                { k: 'Closed by', v: row.closedByName || 'Not recorded' },
                { k: 'Closed at', v: when(row.closedAt) },
            ] : []),
        ],
    }));
    const exceptionItems = (records?.exceptions?.data || []).map((row) => ({
        id: row.id,
        title: `Token ${row.token ?? 'not recorded'}`,
        meta: [formatDate(row.day) || row.day, branchText(row.branchCode, row.branchName)].filter(Boolean).join(' · '),
        facts: [
            { k: 'Who', v: row.closedByName || 'Not recorded' },
            { k: 'Why', v: row.closeReason || 'Not recorded' },
            { k: 'When', v: when(row.closedAt) },
            { k: 'RSO', v: personText(row.assignedName, row.assignedCode) },
        ],
    }));
    const noteItems = (records?.notes?.data || []).map((row) => ({
        id: row.id,
        title: row.customerName || 'Customer',
        meta: [formatDate(row.day) || row.day, branchText(row.branchCode, row.branchName)].filter(Boolean).join(' · '),
        facts: [
            { k: 'Mobile', v: row.customerMobile || 'Not recorded' },
            { k: 'Asked for', v: personText(row.requestedName, row.requestedCode) },
            { k: 'Written by', v: row.recordedByName || 'Not recorded' },
            { k: 'When', v: when(row.openedAt) },
        ],
    }));
    const repeatItems = (repeat?.list?.data || []).map((row) => ({
        id: row.id,
        title: row.name || 'Name not recorded',
        meta: `${row.mobile} · ${plural(row.visits, 'visit')} on ${plural(row.days, 'day')}`,
        figure: floorReportFullCount(row.visits),
        facts: [
            { k: 'Last visit', v: formatDate(row.lastDay) || row.lastDay || MISSING.noData },
            { k: 'Showrooms', v: row.showrooms.join(', ') || 'Not recorded' },
            { k: 'Served by', v: row.rsos.join(', ') || 'Not recorded' },
            { k: 'Purchased', v: row.purchasedYes + row.purchasedNo ? `${row.purchasedYes} of ${row.purchasedYes + row.purchasedNo} answered visits` : 'No answer recorded' },
        ],
    }));

    const sectionState = {
        loading,
        error: error ? errorText : undefined,
        onRetry: appliedError ? undefined : () => misQ.refetch(),
        retrying: misQ.isFetching,
    };
    const notMarkedEmpty = {
        empty: unmarked,
        emptyTitle: NOT_MARKED,
        emptyMessage: 'No who-is-in roster exists for this filter, so there is no figure to show.',
    };

    return (
        <Surface className="floor-report fr-page" themeControl={false}>
            <PageHeader
                title="Floor MIS"
                subtitle="Salesperson performance, conversion, sources, turns and rush hours from the showroom gate."
                secondary={(
                    <Button
                        label={exporting === 'visits' ? 'Preparing…' : 'Export visits'}
                        variant="secondary"
                        size="sm"
                        disabled={Boolean(exporting) || !records?.rows?.pagination?.total}
                        onClick={exportVisits}
                    />
                )}
                primary={(
                    <Button
                        label={exporting === 'mis' ? 'Preparing…' : 'Export MIS'}
                        size="sm"
                        disabled={Boolean(exporting) || !analysis || unmarked}
                        onClick={exportMis}
                    />
                )}
            />
            <Tools
                ariaLabel="Floor MIS filters"
                filters={[
                    { type: 'date', label: 'From', value: draft.from, onChange: update('from'), error: draftError?.field === 'from' ? draftError.message : undefined },
                    { type: 'date', label: 'Through', value: draft.to, onChange: update('to'), error: draftError?.field === 'to' ? draftError.message : undefined },
                    { type: 'select', label: 'Showroom', value: draft.branchId, options: showroomOptions, onChange: update('branchId'), all: '' },
                    { type: 'select', label: 'RSO', value: draft.employeeId, options: peopleOptions, onChange: update('employeeId'), all: '' },
                    { type: 'select', label: 'Source', value: draft.source, options: FLOOR_REPORT_SOURCES, onChange: update('source'), all: '' },
                ]}
                actions={(
                    <>
                        <Button label="Apply" size="sm" onClick={apply} disabled={Boolean(draftError)} />
                        <Button label="Reset" size="sm" variant="ghost" onClick={reset} />
                    </>
                )}
            />

            {error ? (
                <Banner
                    tone="danger"
                    title="Floor MIS"
                    body={errorText}
                    action={!appliedError ? <Button label="Try again" variant="secondary" size="sm" onClick={() => misQ.refetch()} /> : undefined}
                />
            ) : null}
            {unmarked ? (
                <Banner
                    title={NOT_MARKED}
                    body="No who-is-in roster exists for this filter. Figures stay blank until the floor is marked. Visit records and gate notes below still show when they exist."
                />
            ) : null}
            {partial ? (
                <Banner
                    title="Some showroom-days not marked"
                    body={`${floorReportFullCount(summary.showroomsUnmarked)} showroom-days in this range have no roster. They are left out of every figure, average and rate.`}
                />
            ) : null}

            <div className="fr-kpis" data-phone-tiles="" aria-busy={loading || undefined}>
                {kpis.map((kpi) => (
                    <Stat
                        key={kpi.key}
                        label={phoneLabel(kpi.label, twoUp && kpi.short)}
                        value={kpi.value}
                        missing={kpi.value == null ? (kpi.missingText && !loading && !error ? kpi.missingText : blank) : undefined}
                        caption={kpi.caption}
                    />
                ))}
            </div>

            <Section
                title="Daily trend"
                sub={`Walk-ins per day; the darker part purchased. A dashed column is a day with no roster (no data).${sourceNote}`}
                {...sectionState}
                {...notMarkedEmpty}
            >
                <div className="ax-chart-card ax-chart">
                    <Columns
                        dense={trendDays.length > 31}
                        label={`Walk-ins per day from ${filters.from} to ${filters.to}`}
                        items={trendDays.map((row) => ({
                            key: row.day,
                            label: trendDays.length > 14 ? dayShort(row.day).split(' ')[0] : dayShort(row.day),
                            value: row.rosterMarked ? row.customers : null,
                            part: row.rosterMarked ? row.purchasedYes : null,
                            title: row.rosterMarked
                                ? `${formatDate(row.day) || row.day}: ${plural(row.customers, 'walk-in')}, ${floorReportFullCount(row.purchasedYes) || '0'} purchased, conversion ${floorRateText(row.purchaseRate)}`
                                : `${formatDate(row.day) || row.day}: ${NOT_MARKED}`,
                        }))}
                    />
                    <Legend items={[
                        { label: 'Walk-ins', className: 'fr-swatch-total' },
                        { label: 'Purchased', className: 'fr-swatch-part' },
                        { label: 'No roster (no data)', className: 'fr-swatch-none' },
                    ]} />
                </div>
            </Section>

            <Section
                title="Salesperson performance"
                sub={`Per RSO who served customers or was marked in. Conversion is over closed forms with an answer; average time is the mean of their closed visits.${sourceNote}`}
                {...sectionState}
                {...notMarkedEmpty}
                empty={unmarked || (!loading && !error && Boolean(analysis) && !rsoRows.length)}
                emptyTitle={unmarked ? NOT_MARKED : 'No RSO in this filter'}
            >
                <div className="ax-chart-table fr-table">
                    <table>
                        <caption>Click a column to sort. “No data” always sorts last.</caption>
                        <thead>
                            <tr>
                                {FLOOR_RSO_COLUMNS.map((column) => (
                                    <SortHeader key={column.key} column={column} sort={sort} onSort={onSort} />
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {rsoPaged.rows.map((row) => (
                                <tr key={row.id}>
                                    <th scope="row">{personText(row.name, row.empCode)}</th>
                                    <td className="ax-num"><Count value={row.walkings} /></td>
                                    <td className="ax-num"><Count value={row.personal} /></td>
                                    <td className="ax-num"><Count value={row.purchasedYes} /></td>
                                    <td className="ax-num"><RateCell rate={row.purchaseRate} yes={row.purchasedYes} recorded={row.purchaseRecorded} /></td>
                                    <td className="ax-num"><Count value={row.kittyYes} /></td>
                                    <td className="ax-num"><DurationCell ms={row.averageWithCustomerMs} count={row.withCustomerCount} /></td>
                                    <td className="ax-num"><Count value={row.sentBack} /></td>
                                    <td className="ax-num"><Count value={row.closedIncomplete} /></td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                {rsoPaged.pages > 1 ? (
                    <Pager page={rsoPaged.page} pages={rsoPaged.pages} records={rsoPaged.total} recordLabel="RSOs" onGo={setRsoPage} />
                ) : null}
            </Section>

            <Section
                title="Why customers did not buy"
                sub="Every closed visit, by outcome. The RSO picks why a customer did not buy when closing the form; forms closed before that stay “No reason recorded”. A manager’s close-incomplete reason is its own group."
                {...sectionState}
                {...notMarkedEmpty}
            >
                {outcomes ? (
                    <div className="fr-split">
                        <div className="ax-chart-card fr-outcomes">
                            {[
                                { label: 'Purchased', value: outcomes.purchased, tone: 'success' },
                                { label: 'Did not purchase', value: outcomes.notPurchased, tone: 'danger' },
                                { label: 'Closed incomplete, no answer', value: outcomes.closedNoAnswer, tone: 'warning' },
                            ].map((item) => (
                                <div className="ax-meter" key={item.label}>
                                    <div className="ax-meter-head">
                                        <span>{item.label}</span>
                                        <span className="ax-meter-value">
                                            {floorCountText(item.value)}
                                            {outcomes.closed > 0 ? ` · ${floorRateText(item.value / outcomes.closed)}` : ''}
                                        </span>
                                    </div>
                                    <ShareBar share={outcomes.closed > 0 ? item.value / outcomes.closed : null} tone={item.tone} />
                                </div>
                            ))}
                            <p className="fr-note">
                                {`Share of ${plural(outcomes.closed, 'closed visit')}. Not counted here: ${plural(outcomes.open, 'visit')} still open and ${plural(outcomes.sentBack, 'send-back')}.`}
                            </p>
                        </div>
                        <div className="ax-chart-table fr-table">
                            <table>
                                <caption>{`Why they did not buy, as the RSO picked it. Share of ${plural(outcomes.notPurchased, 'closed visit')} that did not purchase.`}</caption>
                                <thead>
                                    <tr>
                                        <th scope="col">RSO reason</th>
                                        <th scope="col" className="ax-num">Visits</th>
                                        <th scope="col" className="ax-num">Share</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {(outcomes.notPurchasedReasons || []).length ? outcomes.notPurchasedReasons.flatMap((row) => [
                                        <tr key={row.key}>
                                            <th scope="row">{row.key === 'missing' ? <span className="fr-missing">{row.label}</span> : row.label}</th>
                                            <td className="ax-num">{floorCountText(row.count)}</td>
                                            <td className="ax-num">
                                                {floorRateText(row.share)}
                                                <ShareBar share={row.share} tone="danger" />
                                            </td>
                                        </tr>,
                                        ...(row.notes || []).map((note) => (
                                            <tr key={`${row.key}:${note.label}`} className="fr-subrow">
                                                <th scope="row">{note.label}</th>
                                                <td className="ax-num">{floorCountText(note.count)}</td>
                                                <td className="ax-num" />
                                            </tr>
                                        )),
                                    ]) : (
                                        <tr><td colSpan={3} className="fr-missing">No closed visit was “did not purchase”.</td></tr>
                                    )}
                                </tbody>
                            </table>
                            <table>
                                <caption>{`Closed incomplete by a manager: reasons written on ${plural(outcomes.exceptionCloses, 'incomplete close')}. Grouped ignoring case and spaces.`}</caption>
                                <thead>
                                    <tr>
                                        <th scope="col">Manager reason</th>
                                        <th scope="col" className="ax-num">Visits</th>
                                        <th scope="col" className="ax-num">Share</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {outcomes.reasons.length ? outcomes.reasons.map((row) => (
                                        <tr key={row.key}>
                                            <th scope="row">{row.label}</th>
                                            <td className="ax-num">{floorCountText(row.count)}</td>
                                            <td className="ax-num">
                                                {floorRateText(row.share)}
                                                <ShareBar share={row.share} tone="warning" />
                                            </td>
                                        </tr>
                                    )) : (
                                        <tr><td colSpan={3} className="fr-missing">No visit was closed incomplete.</td></tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>
                ) : null}
            </Section>

            <Section
                title="Where customers came from"
                sub="Source from the close form. Share is over customers whose source is recorded; conversion over closed forms with an answer."
                {...sectionState}
                {...notMarkedEmpty}
                empty={unmarked || (!loading && !error && Boolean(analysis) && !sources.length)}
                emptyTitle={unmarked ? NOT_MARKED : 'No customers in this filter'}
            >
                <div className="ax-chart-table fr-table">
                    <table>
                        <thead>
                            <tr>
                                <th scope="col">Source</th>
                                <th scope="col" className="ax-num">Customers</th>
                                <th scope="col" className="ax-num">Share</th>
                                <th scope="col" className="ax-num">Purchased</th>
                                <th scope="col" className="ax-num">Conversion</th>
                                <th scope="col" className="ax-num">Kitty</th>
                            </tr>
                        </thead>
                        <tbody>
                            {sources.flatMap((row) => [
                                <tr key={row.source}>
                                    <th scope="row">{row.label}</th>
                                    <td className="ax-num">{floorCountText(row.customers)}</td>
                                    <td className="ax-num">
                                        {row.share == null ? <span className="fr-missing">Not in share</span> : floorRateText(row.share)}
                                        <ShareBar share={row.share} />
                                    </td>
                                    <td className="ax-num">{floorCountText(row.purchasedYes)}</td>
                                    <td className="ax-num"><RateCell rate={row.purchaseRate} yes={row.purchasedYes} recorded={row.purchaseRecorded} /></td>
                                    <td className="ax-num">{floorCountText(row.kittyYes)}</td>
                                </tr>,
                                ...row.details.map((detail) => (
                                    <tr key={`${row.source}:${detail.label}`} className="fr-subrow">
                                        <th scope="row">{detail.label}</th>
                                        <td className="ax-num">{floorCountText(detail.customers)}</td>
                                        <td className="ax-num" />
                                        <td className="ax-num">{floorCountText(detail.purchasedYes)}</td>
                                        <td className="ax-num"><RateCell rate={detail.purchaseRate} yes={detail.purchasedYes} recorded={detail.purchaseRecorded} /></td>
                                        <td className="ax-num">{floorCountText(detail.kittyYes)}</td>
                                    </tr>
                                )),
                            ])}
                        </tbody>
                    </table>
                </div>
            </Section>

            <Section
                title="Turn fairness"
                sub="Counted walkings against a fair share: each marked showroom-day’s walkings split equally among the RSOs who were in and taking walk-ins that day. No walking that day, or a walking band in force that day, keeps an RSO out of the split. Asked-for (personal) customers are not turns. It ignores the source filter."
                {...sectionState}
                {...notMarkedEmpty}
                empty={unmarked || (!loading && !error && Boolean(analysis) && !fairRows.length)}
                emptyTitle={unmarked ? NOT_MARKED : 'No RSO was marked present'}
            >
                <div className="ax-chart-table fr-table">
                    <table>
                        <thead>
                            <tr>
                                <th scope="col">RSO</th>
                                <th scope="col" className="ax-num">Present days</th>
                                <th scope="col" className="ax-num">Kept off walk-ins</th>
                                <th scope="col" className="ax-num">Walkings</th>
                                <th scope="col" className="ax-num">Fair share</th>
                                <th scope="col" className="ax-num">Difference</th>
                                <th scope="col" className="ax-num">Per present day</th>
                            </tr>
                        </thead>
                        <tbody>
                            {fairPaged.rows.map((row) => (
                                <tr key={row.id}>
                                    <th scope="row">{personText(row.name, row.empCode)}</th>
                                    <td className="ax-num">{floorCountText(row.presentDays)}</td>
                                    <td className="ax-num">{floorCountText(row.keptOffDays ?? 0)}</td>
                                    <td className="ax-num">{floorCountText(row.turnsActual)}</td>
                                    <td className="ax-num">{floorDecimalText(row.turnsExpected)}</td>
                                    <td className="ax-num">
                                        <span className={Number(row.turnsGap) >= 0.5 ? 'fr-up' : Number(row.turnsGap) <= -0.5 ? 'fr-down' : undefined}>
                                            {floorGapText(row.turnsGap)}
                                        </span>
                                        <span className="fr-gap" aria-hidden="true">
                                            <span
                                                className={`fr-gap-bar ${Number(row.turnsGap) >= 0 ? 'fr-gap-plus' : 'fr-gap-minus'}`}
                                                style={{ width: `${maxGap > 0 ? (Math.abs(Number(row.turnsGap) || 0) / maxGap) * 50 : 0}%` }}
                                            />
                                        </span>
                                    </td>
                                    <td className="ax-num">{floorDecimalText(row.turnsPerPresentDay)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                {analysis?.unsharedWalkings > 0 ? <p className="fr-note">{`${plural(analysis.unsharedWalkings, 'walking')} fell on a showroom-day with nobody taking walk-ins, so ${analysis.unsharedWalkings === 1 ? 'it is' : 'they are'} in no one’s fair share.`}</p> : null}
                {fairPaged.pages > 1 ? <p className="fr-note">{`Showing the first ${fairPaged.rows.length} of ${fairPaged.total}. Export MIS for every row.`}</p> : null}
            </Section>

            <Section
                title="Rush hours"
                sub={`Arrivals by hour of day (IST) and by weekday. Averages are per marked showroom-day.${sourceNote}`}
                {...sectionState}
                {...notMarkedEmpty}
            >
                <div className="fr-split">
                    <div className="ax-chart-card ax-chart">
                        <div className="ax-chart-head">
                            <div>
                                <div className="ax-chart-title">By hour</div>
                                <div className="ax-chart-sub">
                                    {peakHour != null
                                        ? `Busiest: ${floorHourLabel(peakHour)} to ${floorHourLabel((peakHour + 1) % 24)}`
                                        : 'No arrival in this filter'}
                                </div>
                            </div>
                        </div>
                        <Columns
                            label="Arrivals by hour of day, IST"
                            items={hourRows.map((row) => ({
                                key: row.hour,
                                label: floorHourLabel(row.hour).replace(' ', ''),
                                value: row.customers,
                                part: row.purchasedYes,
                                title: `${floorHourLabel(row.hour)}: ${plural(row.customers, 'walk-in')}, ${floorDecimalText(row.perMarkedShowroomDay)} per marked showroom-day, conversion ${floorRateText(row.purchaseRate)}`,
                            }))}
                        />
                        <Legend items={[
                            { label: 'Walk-ins', className: 'fr-swatch-total' },
                            { label: 'Purchased', className: 'fr-swatch-part' },
                        ]} />
                    </div>
                    <div className="ax-chart-table fr-table">
                        <table>
                            <caption>
                                {busiestWeekday
                                    ? `Busiest weekday: ${busiestWeekday.label}. A weekday with no marked day shows no data.`
                                    : 'A weekday with no marked day shows no data.'}
                            </caption>
                            <thead>
                                <tr>
                                    <th scope="col">Weekday</th>
                                    <th scope="col" className="ax-num">Marked days</th>
                                    <th scope="col" className="ax-num">Walk-ins</th>
                                    <th scope="col" className="ax-num">Per day</th>
                                    <th scope="col" className="ax-num">Conversion</th>
                                </tr>
                            </thead>
                            <tbody>
                                {weekdayRows.map((row) => (
                                    <tr key={row.weekday}>
                                        <th scope="row">{row.label}</th>
                                        <td className="ax-num">{floorCountText(row.markedShowroomDays)}</td>
                                        <td className="ax-num"><Count value={row.customers} /></td>
                                        <td className="ax-num">{floorDecimalText(row.perMarkedShowroomDay)}</td>
                                        <td className="ax-num"><RateCell rate={row.purchaseRate} yes={row.purchasedYes} recorded={row.purchaseRecorded} /></td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            </Section>

            <Section
                title="Asked for by name"
                sub="Customers who asked for a particular RSO: served by them, switched when they were busy, sent to another RSO because they were out, still waiting, or left a gate note."
                {...sectionState}
                {...notMarkedEmpty}
                empty={unmarked || (!loading && !error && Boolean(analysis) && !askedRows.length)}
                emptyTitle={unmarked ? NOT_MARKED : 'Nobody asked for an RSO by name'}
            >
                <div className="ax-chart-table fr-table">
                    <table>
                        <thead>
                            <tr>
                                <th scope="col">RSO</th>
                                <th scope="col" className="ax-num">Asked for</th>
                                <th scope="col" className="ax-num">Served</th>
                                <th scope="col" className="ax-num">Switched</th>
                                <th scope="col" className="ax-num">Was out</th>
                                <th scope="col" className="ax-num">Waiting</th>
                                <th scope="col" className="ax-num">Left</th>
                                <th scope="col" className="ax-num">Conversion when served</th>
                            </tr>
                        </thead>
                        <tbody>
                            {askedPaged.rows.map((row) => (
                                <tr key={row.id}>
                                    <th scope="row">{personText(row.name, row.empCode)}</th>
                                    <td className="ax-num">{floorCountText(row.askedTotal)}</td>
                                    <td className="ax-num">{floorCountText(row.askedServed)}</td>
                                    <td className="ax-num">{floorCountText(row.askedSwitched)}</td>
                                    <td className="ax-num">{floorCountText(row.askedAbsentOther)}</td>
                                    <td className="ax-num">{floorCountText(row.askedWaiting)}</td>
                                    <td className="ax-num">{floorCountText(row.askedLeft)}</td>
                                    <td className="ax-num"><RateCell
                                            rate={row.askedPurchaseRate}
                                            yes={row.askedPurchaseRate == null ? null : Math.round(row.askedPurchaseRate * row.askedPurchaseRecorded)}
                                            recorded={row.askedPurchaseRecorded}
                                        /></td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                {askedPaged.pages > 1 ? <p className="fr-note">{`Showing the first ${askedPaged.rows.length} of ${askedPaged.total}. Export MIS for every row.`}</p> : null}
            </Section>

            <Section
                title="Repeat visitors"
                sub={repeat
                    ? `Same mobile (last ten digits, shown masked) more than once in these dates:${plural(repeat.repeatCustomers, 'customer')}, ${plural(repeat.repeatVisits, 'visit')}. ${plural(repeat.customersWithoutMobile, 'visit')} had no usable mobile and cannot be matched.`
                    : 'Same mobile (last ten digits) more than once in these dates.'}
                {...sectionState}
                {...notMarkedEmpty}
                empty={unmarked || (!loading && !error && Boolean(repeat) && !repeatItems.length)}
                emptyTitle={unmarked ? NOT_MARKED : 'No repeat visitor in these dates'}
            >
                <RecordList items={repeatItems} />
                {repeat?.list?.pagination?.pages > 1 ? (
                    <Pager
                        page={repeat.list.pagination.page}
                        pages={repeat.list.pagination.pages}
                        records={repeat.list.pagination.total}
                        recordLabel="Customers"
                        onGo={(next) => commitList('rpage', next)}
                    />
                ) : null}
            </Section>

            {showroomRows.length > 1 ? (
                <Section
                    title="Showroom comparison"
                    sub="Per showroom, only its marked days. Walk-ins per marked day compares showrooms that marked different numbers of days."
                    {...sectionState}
                >
                    <div className="ax-chart-table fr-table">
                        <table>
                            <thead>
                                <tr>
                                    <th scope="col">Showroom</th>
                                    <th scope="col" className="ax-num">Marked days</th>
                                    <th scope="col" className="ax-num">Walk-ins</th>
                                    <th scope="col" className="ax-num">Per marked day</th>
                                    <th scope="col" className="ax-num">Purchased</th>
                                    <th scope="col" className="ax-num">Conversion</th>
                                    <th scope="col" className="ax-num">Kitty</th>
                                    <th scope="col" className="ax-num">Average time</th>
                                    <th scope="col" className="ax-num">Left at gate</th>
                                </tr>
                            </thead>
                            <tbody>
                                {showroomRows.map((row) => (
                                    <tr key={row.id}>
                                        <th scope="row">{branchText(row.branchCode, row.branchName)}</th>
                                        <td className="ax-num">{`${floorCountText(row.markedDays)} of ${floorCountText(row.markedDays + row.unmarkedDays)}`}</td>
                                        <td className="ax-num">{row.rosterMarked ? floorCountText(row.customers) : <span className="fr-missing">{NOT_MARKED}</span>}</td>
                                        <td className="ax-num">{floorDecimalText(row.customersPerMarkedDay)}</td>
                                        <td className="ax-num"><Count value={row.purchasedYes} /></td>
                                        <td className="ax-num"><RateCell rate={row.purchaseRate} yes={row.purchasedYes} recorded={row.purchaseRecorded} /></td>
                                        <td className="ax-num"><Count value={row.kittyYes} /></td>
                                        <td className="ax-num"><DurationCell ms={row.averageWithCustomerMs} count={row.withCustomerCount} /></td>
                                        <td className="ax-num"><Count value={row.gateNotes} /></td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </Section>
            ) : null}

            <Section
                title="Visit records"
                sub={records ? plural(records.rows.pagination.total, 'visit') : recordsError ? 'Row count unavailable' : 'Loading visits…'}
                loading={recordsLoading}
                error={recordsError || undefined}
                onRetry={appliedError ? undefined : () => recordsQ.refetch()}
                defaultOpen={false}
            >
                {recordItems.length ? (
                    <>
                        <RecordList items={recordItems} />
                        <Pager
                            page={records.rows.pagination.page}
                            pages={records.rows.pagination.pages}
                            records={records.rows.pagination.total}
                            onGo={(next) => commit(filters, next)}
                        />
                    </>
                ) : <EmptyState title="No floor records" body="Nothing matches the applied floor filters." />}
            </Section>

            <Section
                title="Closed incomplete"
                sub="Who closed it, why, and when. The walking still counts."
                loading={recordsLoading}
                error={recordsError || undefined}
                defaultOpen={false}
            >
                {exceptionItems.length ? (
                    <>
                        <RecordList items={exceptionItems} />
                        <Pager
                            page={records.exceptions.pagination.page}
                            pages={records.exceptions.pagination.pages}
                            records={records.exceptions.pagination.total}
                            onGo={(next) => commitList('cpage', next)}
                        />
                    </>
                ) : <EmptyState title="No incomplete closes" body="No visit in this filter was closed with a reason." />}
            </Section>

            <Section
                title="Customers who left"
                sub="Asked for an RSO who was not in, and left. Name and mobile stay on this list; they are not walking records."
                loading={recordsLoading}
                error={recordsError || undefined}
                defaultOpen={false}
            >
                {noteItems.length ? (
                    <>
                        <RecordList items={noteItems} />
                        <Pager
                            page={records.notes.pagination.page}
                            pages={records.notes.pagination.pages}
                            records={records.notes.pagination.total}
                            onGo={(next) => commitList('npage', next)}
                        />
                    </>
                ) : <EmptyState title="No one left a note" body="No gate note matches this filter." />}
            </Section>
        </Surface>
    );
}
