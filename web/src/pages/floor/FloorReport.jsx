/* Floor report — date / showroom / RSO aggregates from the live gate tables. */

import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../../api/client.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { businessToday } from '../../utils/salesReporting.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { PageHeader, Surface, Tools } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows, Stat } from '../../anvatrix/Data.jsx';
import { MISSING, formatDate } from '../../anvatrix/format.js';
import {
    FLOOR_REPORT_SOURCES,
    FLOOR_REPORT_VIEWS,
    floorDurationFull,
    floorDurationLabel,
    floorHourLabel,
    floorKindLabel,
    floorRateLabel,
    floorReportActorKey,
    floorReportCount,
    floorReportDefaults,
    floorReportFilterError,
    floorReportFilters,
    floorReportFullCount,
    floorReportPage,
    floorReportParams,
    floorReportRequest,
    floorStatusLabel,
    readFloorReportRange,
    writeFloorReportRange,
} from './floorReportModel.js';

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

const countFact = (label, value, unmarked) => ({
    k: label,
    v: unmarked || value == null ? (unmarked ? 'Floor not marked' : MISSING.noData) : floorReportCount(value),
});

const StatValue = ({ value }) => {
    if (value == null) return null;
    return <span title={floorReportFullCount(value)}>{floorReportCount(value)}</span>;
};

export default function FloorReport() {
    const { user } = useAuth();
    const actorKey = floorReportActorKey(user);
    return <FloorReportWorkspace key={actorKey} actorKey={actorKey} />;
}

function FloorReportWorkspace({ actorKey }) {
    const [params, setParams] = useSearchParams();
    const [today] = useState(() => businessToday());
    const filters = useMemo(() => floorReportFilters(params, today), [params, today]);
    const filterKey = JSON.stringify(filters);
    const [draft, setDraft] = useState(filters);
    const page = floorReportPage(params.get('page'));
    const notesPage = floorReportPage(params.get('npage'));
    const closesPage = floorReportPage(params.get('cpage'));
    const appliedError = floorReportFilterError(filters, today);
    const draftError = floorReportFilterError(draft, today);

    useEffect(() => {
        setDraft(JSON.parse(filterKey));
    }, [filterKey]);

    const commit = (next, nextPage = 1, replace = false) => {
        const built = floorReportParams(params, next, nextPage);
        built.delete('npage');
        built.delete('cpage');
        setParams(built, { replace });
    };

    const commitList = (key, nextPage) => {
        const built = floorReportParams(params, filters, page);
        if (nextPage > 1) built.set(key, String(nextPage));
        else built.delete(key);
        if (key !== 'npage' && notesPage > 1) built.set('npage', String(notesPage));
        if (key !== 'cpage' && closesPage > 1) built.set('cpage', String(closesPage));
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

    const request = floorReportRequest(filters, page);
    request.npage = notesPage;
    request.cpage = closesPage;
    const query = useApiQuery(
        ['floor', 'report', actorKey, request],
        async ({ signal }) => {
            const { data } = await api.get('/floor/report', { params: request, signal });
            return data;
        },
        { enabled: !appliedError, retry: false, staleTime: 0 },
    );

    const result = query.data;
    const loading = !appliedError && !query.error && !result;
    const busy = !appliedError && query.isFetching;
    const error = appliedError
        ? `${appliedError.message} Apply corrected filters to load the report.`
        : query.error;

    useEffect(() => {
        if (!result?.rows?.pagination || busy || error) return;
        if (result.rows.pagination.page !== page) {
            commit(filters, result.rows.pagination.page, true);
        }
    }, [result, busy, error, page]); // eslint-disable-line react-hooks/exhaustive-deps

    const showroomOptions = [
        { value: '', label: 'All showrooms' },
        ...(showroomsQ.data || []).map((row) => ({
            value: String(row.id),
            label: branchText(row.code, row.name),
        })),
    ];
    const peopleOptions = [
        { value: '', label: 'All RSOs' },
        ...(peopleQ.data || []).map((row) => ({
            value: String(row.id),
            label: personText(row.name, row.empCode),
        })),
    ];

    const summary = result?.summary;
    const unmarked = summary && summary.rosterMarked === false;
    const partial = summary && summary.rosterMarked && summary.showroomsUnmarked > 0;
    const waitingCaption = unmarked
        ? 'Floor not marked in this range'
        : (summary?.waitingLabel || 'Still waiting');
    const rateCaption = (recorded, noun) => (
        recorded
            ? `${floorReportFullCount(recorded)} closed forms recorded ${noun}`
            : 'No closed form recorded this answer'
    );
    const kpis = [
        { key: 'showroomsMarked', label: 'Showrooms marked', caption: 'Showroom-days with a roster' },
        { key: 'showroomsUnmarked', label: 'Not marked', caption: 'Showroom-days left out of averages', missing: 'Floor not marked', forceMissing: false },
        { key: 'present', label: 'RSOs marked in', caption: unmarked ? 'Floor not marked in this range' : 'Distinct RSOs ticked present' },
        { key: 'walkings', label: 'Walkings', caption: unmarked ? 'Floor not marked in this range' : 'Counted walkings' },
        { key: 'personal', label: 'Personal', caption: unmarked ? 'Floor not marked in this range' : 'Personal customers. These do not count as walkings.' },
        { key: 'voids', label: 'Sent back', caption: unmarked ? 'Floor not marked in this range' : 'Sent back. These do not count.' },
        { key: 'waitingGate', label: 'Waiting at gate', caption: waitingCaption },
        { key: 'waitingPersonal', label: 'Waiting for RSO', caption: waitingCaption },
        { key: 'exceptionCloses', label: 'Closed incomplete', caption: unmarked ? 'Floor not marked in this range' : 'The walking still counts' },
        { key: 'gateNotes', label: 'Customers who left', caption: 'Asked for someone and left' },
        { key: 'purchasedYes', label: 'Purchased', caption: unmarked ? 'Floor not marked in this range' : 'Closed forms that purchased' },
        { key: 'purchasedNo', label: 'Did not purchase', caption: unmarked ? 'Floor not marked in this range' : 'Closed forms that did not purchase' },
        { key: 'kittyYes', label: 'Kitty', caption: unmarked ? 'Floor not marked in this range' : 'Closed forms with kitty' },
        { key: 'kittyNo', label: 'No kitty', caption: unmarked ? 'Floor not marked in this range' : 'Closed forms without kitty' },
    ];

    const listItems = (result?.rows?.data || []).map((row) => {
        if (filters.view === 'records') {
            const meta = [
                formatDate(row.day) || row.day,
                branchText(row.branchCode, row.branchName),
                floorKindLabel(row),
                floorStatusLabel(row),
            ].filter(Boolean).join(' · ');
            return {
                id: row.id,
                title: `Token ${row.token ?? 'not recorded'}`,
                meta,
                badge: row.rosterMarked === false
                    ? { label: 'Unmarked day', tone: 'warn' }
                    : row.countsAsWalking
                        ? { label: 'Counts', tone: 'ok' }
                        : undefined,
                facts: [
                    { k: 'Showroom', v: branchText(row.branchCode, row.branchName) },
                    { k: 'Date', v: formatDate(row.day) || row.day || MISSING.noData },
                    { k: 'Arrival', v: when(row.openedAt) },
                    { k: 'Kind', v: floorKindLabel(row) },
                    { k: 'RSO', v: personText(row.assignedName, row.assignedCode) },
                    { k: 'Status', v: floorStatusLabel(row) },
                    { k: 'Source', v: row.sourceLabel || 'Not recorded' },
                    { k: 'Purchased', v: row.purchasedLabel || 'Not recorded' },
                    { k: 'Kitty', v: row.kittyLabel || 'Not recorded' },
                    { k: 'Wait', v: 'Not recorded' },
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
            };
        }
        if (filters.view === 'days' || filters.view === 'showrooms') {
            const title = filters.view === 'days'
                ? (formatDate(row.day) || row.day)
                : branchText(row.branchCode, row.branchName);
            const unmarkedHere = !row.rosterMarked || row.unmarkedShowrooms > 0 || row.unmarkedDays > 0;
            return {
                id: row.id,
                title,
                meta: !row.rosterMarked
                    ? 'Floor not marked'
                    : unmarkedHere
                        ? `${floorReportCount(row.walkings)} walkings · Floor not marked`
                        : `${floorReportCount(row.walkings)} walkings`,
                figure: row.rosterMarked ? floorReportCount(row.walkings) : undefined,
                facts: [
                    countFact('Marked in', row.present, !row.rosterMarked),
                    countFact('Walkings', row.walkings, !row.rosterMarked),
                    countFact('Personal', row.personal, !row.rosterMarked),
                    countFact('Sent back', row.voids, !row.rosterMarked),
                    ...(filters.view === 'days' && row.unmarkedShowrooms
                        ? [{ k: 'Not marked', v: `${floorReportCount(row.unmarkedShowrooms)} showrooms · Floor not marked` }]
                        : []),
                    ...(filters.view === 'showrooms' && row.unmarkedDays
                        ? [{ k: 'Not marked', v: `${floorReportCount(row.unmarkedDays)} days · Floor not marked` }]
                        : []),
                ],
            };
        }
        if (filters.view === 'sources') {
            return {
                id: row.id,
                title: row.label || 'Not recorded',
                meta: row.rosterMarked ? `${floorReportCount(row.walkings)} walkings` : 'Floor not marked',
                figure: row.rosterMarked ? floorReportCount(row.walkings) : undefined,
                facts: [
                    countFact('Walkings', row.walkings, !row.rosterMarked),
                    countFact('Personal', row.personal, !row.rosterMarked),
                    countFact('Purchased', row.purchasedYes, !row.rosterMarked),
                    countFact('Kitty', row.kittyYes, !row.rosterMarked),
                ],
            };
        }
        if (filters.view === 'hours') {
            return {
                id: row.id,
                title: floorHourLabel(row.hour),
                meta: row.rosterMarked ? `${floorReportCount(row.walkings)} walkings` : 'Floor not marked',
                figure: row.rosterMarked ? floorReportCount(row.walkings) : undefined,
                facts: [
                    countFact('Walkings', row.walkings, !row.rosterMarked),
                    countFact('Personal', row.personal, !row.rosterMarked),
                    countFact('Arrivals', (row.walkings || 0) + (row.personal || 0), !row.rosterMarked),
                ],
            };
        }
        return {
            id: row.id,
            title: personText(row.name, row.empCode),
            meta: row.walkings == null ? 'Not marked in' : `${floorReportCount(row.walkings)} walkings`,
            figure: row.walkings == null ? undefined : floorReportCount(row.walkings),
            facts: [
                countFact('Marked-in days', row.markedInDays, row.markedInDays == null),
                countFact('Walkings', row.walkings, row.walkings == null),
                countFact('Personal', row.personal, row.personal == null),
                countFact('Purchased', row.purchasedYes, row.purchasedYes == null),
                countFact('Kitty', row.kittyYes, row.kittyYes == null),
                {
                    k: 'Average time',
                    v: row.averageWithCustomerMs == null
                        ? (row.rosterMarked ? 'Not recorded' : 'Floor not marked')
                        : <span title={floorDurationFull(row.averageWithCustomerMs)}>{floorDurationLabel(row.averageWithCustomerMs)}</span>,
                },
            ],
        };
    });

    const emptyTitle = filters.view === 'records'
        ? 'No floor records'
        : filters.view === 'days'
            ? 'No dates in this range'
            : filters.view === 'showrooms'
                ? 'No showrooms in scope'
                : filters.view === 'sources'
                    ? 'No sources in this range'
                    : filters.view === 'hours'
                        ? 'No arrivals in this range'
                        : 'No RSO rows';
    const emptyBody = unmarked && filters.view !== 'records'
        ? 'The floor was not marked for this filter. Mark who is in before walkings are counted.'
        : 'Nothing matches the applied floor filters.';

    const exceptionItems = (result?.exceptions?.data || []).map((row) => ({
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

    const noteItems = (result?.notes?.data || []).map((row) => ({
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

    return (
        <Surface className="floor-report" themeControl={false}>
            <PageHeader
                title="Floor report"
                subtitle="Walkings, personal customers, purchases, and gate notes for the showrooms you can see."
            />
            <Tools
                ariaLabel="Floor report filters"
                filters={[
                    {
                        type: 'date',
                        label: 'From',
                        value: draft.from,
                        onChange: update('from'),
                        error: draftError?.field === 'from' ? draftError.message : undefined,
                    },
                    {
                        type: 'date',
                        label: 'Through',
                        value: draft.to,
                        onChange: update('to'),
                        error: draftError?.field === 'to' ? draftError.message : undefined,
                    },
                    {
                        type: 'select',
                        label: 'Showroom',
                        value: draft.branchId,
                        options: showroomOptions,
                        onChange: update('branchId'),
                        all: '',
                    },
                    {
                        type: 'select',
                        label: 'RSO',
                        value: draft.employeeId,
                        options: peopleOptions,
                        onChange: update('employeeId'),
                        all: '',
                    },
                    {
                        type: 'select',
                        label: 'Source',
                        value: draft.source,
                        options: FLOOR_REPORT_SOURCES,
                        onChange: update('source'),
                        all: '',
                    },
                    {
                        type: 'select',
                        label: 'View',
                        value: draft.view,
                        options: FLOOR_REPORT_VIEWS,
                        onChange: update('view'),
                    },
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
                    title="Floor report"
                    body={typeof error === 'string'
                        ? error
                        : getApiErrorMessage(error, 'The floor report could not be loaded. Try again.')}
                    action={!appliedError ? <Button label="Try again" variant="secondary" size="sm" onClick={() => query.refetch()} /> : undefined}
                />
            ) : null}

            {unmarked ? (
                <Banner
                    title="Floor not marked"
                    body="No who-is-in roster exists for this filter. Walking figures stay blank until the floor is marked. Gate notes still show when they exist."
                />
            ) : null}
            {partial ? (
                <Banner
                    title="Floor not marked"
                    body="Some showroom-days in this range have no roster. Those days stay out of the walking counts, averages, and rates."
                />
            ) : null}

            <div className="ax-field-grid" aria-busy={loading || undefined}>
                {kpis.map(({ key, label, caption }) => {
                    const raw = summary?.[key];
                    const missing = loading
                        ? 'Loading…'
                        : error
                            ? 'Unavailable'
                            : raw == null
                                ? (unmarked && key !== 'gateNotes' ? 'Floor not marked' : MISSING.noData)
                                : undefined;
                    return (
                        <Stat
                            key={key}
                            label={label}
                            value={<StatValue value={raw} />}
                            missing={missing}
                            caption={caption}
                        />
                    );
                })}
                {['purchaseRate', 'kittyRate', 'averageWithCustomerMs', 'medianWithCustomerMs', 'averageWaitMs'].map((key) => {
                    const rate = key === 'purchaseRate' || key === 'kittyRate';
                    const raw = summary?.[key];
                    const recorded = key === 'purchaseRate' ? summary?.purchaseRecorded : summary?.kittyRecorded;
                    const label = key === 'purchaseRate'
                        ? 'Purchase rate'
                        : key === 'kittyRate'
                            ? 'Kitty rate'
                            : key === 'averageWithCustomerMs'
                                ? 'Average time'
                                : key === 'medianWithCustomerMs'
                                    ? 'Median time'
                                    : 'Average wait';
                    const caption = key === 'averageWaitMs'
                        ? 'Give does not store a time apart from arrival'
                        : rate
                            ? (unmarked ? 'Floor not marked in this range' : rateCaption(recorded, key === 'purchaseRate' ? 'purchased' : 'kitty'))
                            : (unmarked
                                ? 'Floor not marked in this range'
                                : `${floorReportFullCount(summary?.withCustomerCount) || '0'} visits closed in the range`);
                    const missing = loading
                        ? 'Loading…'
                        : error
                            ? 'Unavailable'
                            : raw == null
                                ? (unmarked ? 'Floor not marked' : 'Not recorded')
                                : undefined;
                    const value = rate
                        ? <span title={recorded ? `${floorReportFullCount(key === 'purchaseRate' ? summary.purchasedYes : summary.kittyYes)} of ${floorReportFullCount(recorded)}` : ''}>{floorRateLabel(raw)}</span>
                        : <span title={floorDurationFull(raw)}>{floorDurationLabel(raw)}</span>;
                    return (
                        <Stat
                            key={key}
                            label={label}
                            value={value}
                            missing={missing}
                            caption={caption}
                        />
                    );
                })}
            </div>

            <section className="ax-section">
                <h2 className="ax-section-title">Closed incomplete</h2>
                <p className="ax-section-sub">Who closed it, why, and when. The walking still counts.</p>
                <div aria-busy={loading || busy || undefined}>
                    {loading ? <SkeletonRows count={3} /> : null}
                    {!loading && error ? <EmptyState title="Closed incomplete unavailable" body="Correct the filters or try again." /> : null}
                    {!loading && !error && !exceptionItems.length ? (
                        <EmptyState title="No incomplete closes" body="No visit in this filter was closed with a reason." />
                    ) : null}
                    {!loading && !error && exceptionItems.length ? (
                        <>
                            <RecordList items={exceptionItems} />
                            <Pager
                                page={result.exceptions.pagination.page}
                                pages={result.exceptions.pagination.pages}
                                records={result.exceptions.pagination.total}
                                onGo={(next) => commitList('cpage', next)}
                            />
                        </>
                    ) : null}
                </div>
            </section>

            <section className="ax-section">
                <h2 className="ax-section-title">Customers who left</h2>
                <p className="ax-section-sub">Name and mobile stay on this list. They are not walking records.</p>
                <div aria-busy={loading || busy || undefined}>
                    {loading ? <SkeletonRows count={3} /> : null}
                    {!loading && error ? <EmptyState title="Gate notes unavailable" body="Correct the filters or try again." /> : null}
                    {!loading && !error && !noteItems.length ? (
                        <EmptyState title="No one left a note" body="No gate note matches this filter." />
                    ) : null}
                    {!loading && !error && noteItems.length ? (
                        <>
                            <RecordList items={noteItems} />
                            <Pager
                                page={result.notes.pagination.page}
                                pages={result.notes.pagination.pages}
                                records={result.notes.pagination.total}
                                onGo={(next) => commitList('npage', next)}
                            />
                        </>
                    ) : null}
                </div>
            </section>

            <section className="ax-section">
                <h2 className="ax-section-title">
                    {FLOOR_REPORT_VIEWS.find((item) => item.value === filters.view)?.label || 'Records'}
                </h2>
                <p className="ax-section-sub">
                    {result
                        ? `${floorReportFullCount(result.rows.pagination.total) || '0'} ${result.rows.pagination.total === 1 ? 'row' : 'rows'}`
                        : error ? 'Row count unavailable' : 'Loading rows…'}
                </p>
                <div aria-busy={loading || busy || undefined}>
                    {loading ? <SkeletonRows count={6} /> : null}
                    {!loading && error ? (
                        <EmptyState title="Floor report unavailable" body="Correct the filters or try again." />
                    ) : null}
                    {!loading && !error && !listItems.length ? (
                        <EmptyState title={emptyTitle} body={emptyBody} />
                    ) : null}
                    {!loading && !error && listItems.length ? (
                        <>
                            <RecordList items={listItems} />
                            <Pager
                                page={result.rows.pagination.page}
                                pages={result.rows.pagination.pages}
                                records={result.rows.pagination.total}
                                onGo={(next) => commit(filters, next)}
                            />
                        </>
                    ) : null}
                </div>
            </section>
        </Surface>
    );
}
