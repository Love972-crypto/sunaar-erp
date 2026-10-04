/* Scheme Calling (owner request 2-Oct-2026): this month's open accounts with
 * a pending installment, in calling order, with the pending amount per
 * showroom and per RSO and each month's collection on tabs of the same page.
 *
 * This file is the page shell and the Calling list tab. It owns the list's
 * filters, search text, page and open card and the registry of unsaved call
 * notes, so a tab switch restores every one of them. An opened account is
 * components/SchemeCallPanel.jsx, the summary tabs are
 * components/SchemeSummaryTable.jsx, and every word and figure comes from
 * schemeCallingModel.js.
 *
 * Draw date (owner request 4-Oct-2026): the Calling list can be narrowed to
 * the accounts of one draw date, chosen in a calendar beside the other
 * filters. The calendar marks the dates that have accounts; those dates come
 * with the list response (drawDates), so the filter adds no request.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';

import { Button } from '../../anvatrix/Button.jsx';
import { PageHeader, Surface, Tools } from '../../anvatrix/Chrome.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows, Stat, keepDates } from '../../anvatrix/Data.jsx';
import { useMedia } from '../../anvatrix/theme.js';
import { schemeCallingApi } from '../../api/schemeCalling.js';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAutoRefresh } from '../../hooks/useAutoRefresh.js';
import { useLeaveGuard } from '../../hooks/useLeaveGuard.js';
import { downloadCsv, fetchAllPages, toReportCsv } from '../../utils/csv.js';
import { cleanUiText, getApiErrorMessage } from '../../utils/errorText.js';
import { fullN } from '../../utils/numberFormat.js';
import SchemeCallPanel from './components/SchemeCallPanel.jsx';
import SchemeSummaryTable, { canExportSummary, exportSummaryCsv } from './components/SchemeSummaryTable.jsx';
import {
    DEFAULT_FILTERS, DISCARD_CONSEQUENCE, DRAW_DATE_ALL, DRAW_DATE_MARKS_LABEL, EXPORT_COLUMNS, SHOW_ALL_LABEL,
    SUMMARY_FILTERS, applySavedCall, callStatusOptions, clearFocus, customerLabel, draftSubject, drawDateMarks,
    drawDateOpenTo, exportFileName, exportFilterLines, exportMeta, exportParams, filterChips, focusBannerText,
    freshnessLine, hasManyShowrooms, hasValue, initialFilters, isCustomerFocus, isOwnLogin, listBanners, listEmpty,
    listParams, listTiles, rovingIndex, rowBadge, rowFigure, rowKey, rowMetaLines, rsoOptions, sameFilters,
    showroomOptions, tabsFor, todayIso, withShowroom,
} from './schemeCallingModel.js';

/* Every page of the calling list shares this key prefix; a list request adds its parameters. */
const LIST_KEY = ['crm', 'scheme-calling', 'list'];

/* The one summary read behind both summary tabs. */
const SUMMARY_KEY = ['crm', 'scheme-calling', 'summary'];

/* A list response with the saved call written into its row. */
const withSavedCall = (list, taskId, result) => (
    Array.isArray(list?.rows)
        ? { ...list, rows: list.rows.map((row) => (String(rowKey(row)) === String(taskId) ? applySavedCall(row, result) : row)) }
        : list
);

/* The controller keeps its generic `message` and puts the actionable 4xx text
   in `detail`. */
const apiErrorDetail = (error, fallback) => {
    const response = error?.response;
    const detail = response?.data?.detail;
    if (response?.status >= 400 && response.status < 500 && typeof detail === 'string' && detail.trim()) {
        return cleanUiText(detail, fallback);
    }
    return getApiErrorMessage(error, fallback);
};

/** The page's tabs: one tab stop, arrows, Home and End move and select, and
 *  each tab names the tabpanel it controls. A page-local copy of the
 *  Follow-ups TabStrip (CustomerFollowUps.jsx:302-362, which does not export
 *  it) with the same classes: the selected tab is the secondary button with
 *  the tab underline (.customer360-filled-tab, crm-bridge.css), the others
 *  ghost buttons. selectedRef is given the selected tab's button, so focus
 *  can be sent to it. */
function TabStrip({ label, tabs, value, onChange, selectedRef }) {
    const refs = useRef([]);
    const current = tabs.findIndex((tab) => tab.value === value);
    const onKeyDown = (event) => {
        const next = rovingIndex(event.key, current, tabs.length);
        if (next === null) return;
        event.preventDefault();
        onChange(tabs[next].value);
        refs.current[next]?.focus();
    };
    /* .crx-tabstrip (crm-bridge.css): a wrapping row, an even grid on phones. */
    return (
        <div role="tablist" aria-label={label} className="crx-tabstrip" onKeyDown={onKeyDown}>
            {tabs.map((tab, index) => {
                const selected = tab.value === value;
                /* The ref is the tab itself, so the arrow keys can move focus to it. */
                return (
                    <Button
                        key={tab.value}
                        ref={(node) => {
                            refs.current[index] = node;
                            if (node && selected && selectedRef) selectedRef.current = node;
                        }}
                        label={tab.label}
                        role="tab"
                        id={tab.id}
                        aria-controls={tab.panelId}
                        aria-selected={selected}
                        tabIndex={selected || (current < 0 && index === 0) ? 0 : -1}
                        variant={selected ? 'secondary' : 'ghost'}
                        className="customer360-filled-tab"
                        onClick={() => onChange(tab.value)}
                    />
                );
            })}
        </div>
    );
}

export default function SchemeCalling() {
    const { user } = useAuth();
    const location = useLocation();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const [searchParams] = useSearchParams();
    const phone = useMedia('(max-width: 599px)');
    const own = isOwnLogin(user);
    const tabs = tabsFor(user);

    /* The selected tab is component state: opening the page adds no query
       string and leaves history.state as it is. */
    const [tab, setTab] = useState('list');
    /* The summary is read the first time a summary tab is opened. */
    const [summaryWanted, setSummaryWanted] = useState(false);
    const [summaryFilters, setSummaryFilters] = useState(SUMMARY_FILTERS);
    const selectedTabRef = useRef(null);
    const [tabFocus, setTabFocus] = useState(0);

    /* The list's filters come once from the link that opened the page: a
       customer focus handed over in location.state (Customer 360, the work
       queue) or ?callbackStatus= in the URL. `filters.q` is the applied
       search; `search` is the text being typed. */
    const [filters, setFilters] = useState(() => initialFilters(searchParams, location.state));
    const [search, setSearch] = useState('');
    const [page, setPage] = useState(1);
    const [openRowId, setOpenRowId] = useState(null);
    const [exporting, setExporting] = useState(false);
    const exportingRef = useRef(false);

    /* Unsaved call notes by task id: { label, result, answer, remark,
       followUpDate, basis, conflict, request }. The registry outlives a
       mounted panel, so a remount (a tab switch) resumes the note; an entry
       goes only when its form is clean again, saved, or discarded here. A ref
       so guards read it synchronously; draftCount re-renders the page and
       pauses background list refreshes. */
    const draftsRef = useRef(new Map());
    const [draftCount, setDraftCount] = useState(0);
    const [pendingDiscard, setPendingDiscard] = useState(null);
    const hasDrafts = draftCount > 0;
    const cardOpen = openRowId != null;

    const handleDraftChange = useCallback((taskId, draft) => {
        const drafts = draftsRef.current;
        const before = drafts.size;
        if (draft) drafts.set(taskId, draft);
        else drafts.delete(taskId);
        if (drafts.size !== before) setDraftCount(drafts.size);
    }, []);

    const getDraft = useCallback((taskId) => draftsRef.current.get(taskId) || null, []);

    /* Run `apply` now, or ask first when it would discard an unsaved note.
       `cancel` restores whatever the blocked action had already changed. */
    const guardDrafts = (apply, consequence, taskIds = null, cancel = null) => {
        const drafts = draftsRef.current;
        const affected = (taskIds || [...drafts.keys()]).filter((id) => drafts.has(id));
        if (!affected.length) {
            apply();
            return;
        }
        setPendingDiscard({
            apply,
            cancel,
            taskIds: affected,
            names: affected.map((id) => drafts.get(id)?.label || 'this account'),
            consequence: consequence(affected.length > 1),
        });
    };

    const confirmDiscard = () => {
        const pending = pendingDiscard;
        setPendingDiscard(null);
        if (!pending) return;
        pending.taskIds.forEach((id) => draftsRef.current.delete(id));
        setDraftCount(draftsRef.current.size);
        pending.apply();
    };

    const cancelDiscard = () => {
        const pending = pendingDiscard;
        setPendingDiscard(null);
        pending?.cancel?.();
    };

    const collapseAll = () => setOpenRowId(null);

    /* New filters close the open card and start again from the first page.
       syncSearch also puts the applied search back in the search box (a
       removed chip, Clear all, a drill-down); a Tools select leaves the text
       being typed alone. */
    const applyFilters = (next, syncSearch = false) => {
        collapseAll();
        setPage(1);
        setFilters(next);
        if (syncSearch) setSearch(next.q || '');
    };

    /* Every filter change closes the open card, so it is guarded before the
       value changes; Cancel leaves both the filters and the note as they were. */
    const changeFilters = (next, syncSearch = false) => {
        if (sameFilters(next, filters)) return;
        guardDrafts(() => applyFilters(next, syncSearch), DISCARD_CONSEQUENCE.filters);
    };

    /* Typing in Search is never interrupted. Only the debounced commit changes
       the list, so the commit is what asks before discarding a note; Cancel
       puts the text back to the applied search. While another discard question
       is open the commit waits, then runs again when it closes. */
    useEffect(() => {
        const next = search.trim();
        if (next === filters.q || pendingDiscard) return undefined;
        const timer = window.setTimeout(() => {
            guardDrafts(() => applyFilters({ ...filters, q: next }), DISCARD_CONSEQUENCE.filters, null, () => setSearch(filters.q));
        }, 300);
        return () => window.clearTimeout(timer);
    }, [search, filters, pendingDiscard]);

    /* An unsaved call note guards every way out: reload or close (the
       browser's own prompt) and in-app links, sidebar included, which ask in
       the same dialog as a filter change (never window.confirm). */
    useLeaveGuard({
        active: hasDrafts,
        onNavigate: (to) => guardDrafts(() => navigate(to), DISCARD_CONSEQUENCE.leave),
    });

    /* The request never names a month: the server reads the current register
       and says which one it is in the response's cycleMonth. */
    const params = useMemo(() => listParams(filters, page), [filters, page]);
    const listKey = useMemo(() => [...LIST_KEY, params], [params]);

    const listQ = useApiQuery(
        listKey,
        () => schemeCallingApi.list(params),
        {
            staleTime: 0,
            /* The list is in calling order, so a background refetch can move
               or drop the account being called: the interval and the refetch
               on reconnect pause while a card is open or a note is unsaved. */
            refetchInterval: hasDrafts || cardOpen ? false : 60_000,
            refetchIntervalInBackground: false,
            refetchOnReconnect: !(hasDrafts || cardOpen),
            /* Another page of the same filters keeps the tiles and the pager
               while its rows load. Other filters keep nothing: their chips
               must never stand over the previous list. */
            placeholderData: (previous, previousQuery) => (
                previousQuery && sameFilters(previousQuery.queryKey[LIST_KEY.length], params) ? previous : undefined
            ),
        },
    );

    const optionsQ = useApiQuery(
        ['crm', 'scheme-calling', 'filter-options'],
        () => schemeCallingApi.filterOptions(),
        {
            staleTime: 60_000,
            placeholderData: (previous) => previous,
        },
    );

    /* One read serves both summary tabs. */
    const summaryQ = useApiQuery(
        SUMMARY_KEY,
        () => schemeCallingApi.summary(),
        { staleTime: 60_000, enabled: summaryWanted },
    );

    /* While a card is open the list on screen is the one the card was opened
       from. A response that still arrives (a refetch already on its way when
       the card opened) waits in the cache until the card closes, so the row
       being called never moves and never leaves with its note. */
    const heldListRef = useRef(null);
    if (!cardOpen) heldListRef.current = null;
    else if (!heldListRef.current) heldListRef.current = listQ.data;
    const data = heldListRef.current || listQ.data;
    /* The rows of another page of the same filters are on hand only so the
       tiles and the pager stay; the list shows loading rows until its own
       page answers. */
    const turningPage = !cardOpen && Boolean(data) && listQ.isFetching && queryClient.getQueryData(listKey) === undefined;
    const rows = turningPage ? [] : data?.rows || [];
    const options = optionsQ.data || {};
    const summary = summaryQ.data;
    const today = todayIso();

    /* A call saved under a Call status filter can empty the last page; the
       list steps back to the last page that exists. */
    const lastPage = data && !listQ.isFetching ? Number(data.pages) : null;
    useEffect(() => {
        if (lastPage >= 1 && page > lastPage) setPage(lastPage);
    }, [lastPage, page]);
    /* Until it has stepped back the page is past the last one: it has no
       rows, but that is not an empty list. */
    const pastLastPage = Boolean(data) && !rows.length && Number(data.pages) >= 1 && page > Number(data.pages);
    const listLoading = (listQ.loading && !data) || turningPage || pastLastPage;

    /* The summary is read the first time a summary tab is opened. Opening a
       summary tab again reads it again once it is a minute old or a call has
       been saved since; moving between the two summary tabs inside that
       minute costs no request. */
    const selectTab = (value) => {
        setTab(value);
        if (value === 'list') return;
        if (summaryWanted) queryClient.refetchQueries({ queryKey: SUMMARY_KEY, exact: true, stale: true }, { cancelRefetch: false });
        else setSummaryWanted(true);
    };

    /* A drill-down lands on another tab, and focus follows to its tab button. */
    const drillToTab = (value) => {
        selectTab(value);
        setTabFocus((count) => count + 1);
    };
    useEffect(() => {
        if (tabFocus) selectedTabRef.current?.focus();
    }, [tabFocus]);

    /* A showroom name on Showroom-wise: RSO-wise opens for that showroom. The
       calling list is not touched, so a note in progress stays. */
    const openRsosOf = (branchId) => {
        setSummaryFilters({ branchId: String(branchId ?? ''), search: '' });
        drillToTab('rsos');
    };

    /* An RSO name on RSO-wise: the Calling list opens for that showroom and
       RSO. The filters change, so the tab changes only after Discard. */
    const openListFor = (next) => {
        if (sameFilters(next, filters)) {
            drillToTab('list');
            return;
        }
        guardDrafts(() => {
            applyFilters(next, true);
            drillToTab('list');
        }, DISCARD_CONSEQUENCE.filters);
    };

    const showAllPending = () => changeFilters(clearFocus(filters), true);
    const clearFilters = () => changeFilters({ ...DEFAULT_FILTERS }, true);
    const showCustomer = ({ customerId, branchId }) => changeFilters({
        ...DEFAULT_FILTERS, customerId: String(customerId ?? ''), branchId: String(branchId ?? ''),
    }, true);

    const refreshList = () => {
        listQ.refetch();
        optionsQ.refetch();
    };

    /* Returning to the window refreshes the active tab only. On the Calling
       list an open card or an unsaved note holds the rows as they are:
       coming back from the dialler must not move the account being called. */
    useAutoRefresh(() => {
        if (tab !== 'list') {
            summaryQ.refetch();
            return;
        }
        if (draftsRef.current.size || cardOpen) {
            optionsQ.refetch();
            return;
        }
        refreshList();
    });

    /* Refresh acts on the active tab. On the Calling list it closes the open
       card first, and asks before it discards a note. */
    const manualRefresh = () => {
        if (tab !== 'list') {
            summaryQ.refetch();
            return;
        }
        guardDrafts(() => {
            collapseAll();
            refreshList();
        }, DISCARD_CONSEQUENCE.refresh);
    };

    /* A saved call goes into the list row at once, so the row shows its new
       badge before the server answers; the card closes and the list is read
       again, which moves the row to its group in the calling order. Another
       account may still hold an unsaved note, and a refetch could remove its
       row; the list is then read once no note remains. The saved call counts
       in "Called" on the summary tabs, so the summary is marked for a fresh
       read the next time one of them opens. */
    const afterSave = (taskId, result) => {
        queryClient.setQueriesData({ queryKey: LIST_KEY }, (current) => withSavedCall(current, taskId, result));
        if (heldListRef.current) heldListRef.current = withSavedCall(heldListRef.current, taskId, result);
        queryClient.invalidateQueries({ queryKey: SUMMARY_KEY, exact: true, refetchType: 'none' });
        setOpenRowId((current) => (String(current) === String(taskId) ? null : current));
        const othersDirty = [...draftsRef.current.keys()].some((id) => id !== taskId);
        if (!othersDirty) listQ.refetch();
    };

    const changeOpen = (nextId) => {
        const prev = openRowId;
        if (prev && nextId !== prev && draftsRef.current.has(prev)) {
            guardDrafts(() => setOpenRowId(nextId), DISCARD_CONSEQUENCE.collapse, [prev]);
            return;
        }
        setOpenRowId(nextId);
    };

    /* Every page of the applied list: the same filters as the screen, in the
       server's own stable order (the calling order moves when a call is
       saved, so a walk over every page never asks for it). fetchAllPages
       fails the export if the total moves between pages, so a list that
       changes mid-export never downloads as complete. The file's month,
       coverage and refresh time come from the export's own first page.
       Exporting changes no filter, so an open call note is untouched. */
    const exportTotal = Number(data?.total) || 0;
    const exportList = async () => {
        if (exportingRef.current || !exportTotal) return;
        exportingRef.current = true;
        setExporting(true);
        const applied = exportParams(filters);
        const lines = exportFilterLines(filters, { options, summary });
        const tid = toast.loading(`Preparing ${fullN(exportTotal)} accounts…`);
        let firstPage = null;
        try {
            const all = await fetchAllPages(async ({ page: exportPage }) => {
                const response = await schemeCallingApi.list({ ...applied, page: exportPage });
                firstPage ??= response;
                return response;
            });
            downloadCsv(
                exportFileName(firstPage?.cycleMonth || data?.cycleMonth, filters),
                toReportCsv(exportMeta(lines, firstPage), all.rows, EXPORT_COLUMNS),
            );
            toast.success(`${fullN(all.rows.length)} accounts downloaded.`, { id: tid });
        } catch (error) {
            toast.error(apiErrorDetail(error, 'Could not prepare the download.'), { id: tid });
        } finally {
            exportingRef.current = false;
            setExporting(false);
        }
    };

    /* A summary tab exports the rows it has in memory. */
    const exportSummary = () => {
        try {
            const count = exportSummaryCsv({ view: tab, summary, filters: summaryFilters });
            if (count !== null) toast.success(`${fullN(count)} ${count === 1 ? 'row' : 'rows'} downloaded.`);
        } catch (error) {
            toast.error(apiErrorDetail(error, 'Could not prepare the download.'));
        }
    };

    const onList = tab === 'list';
    const focused = isCustomerFocus(filters);
    const showShowroom = hasManyShowrooms(options);
    const tiles = listTiles(data, { loading: listQ.loading });
    const chips = filterChips(filters, { options, rows, summary });
    const freshness = freshnessLine(data?.sync);
    const empty = data && !rows.length && !listLoading ? listEmpty(data, filters) : null;
    /* "Show this customer's accounts" is offered only where it changes the
       list: under that customer's focus it would do nothing. */
    const customerShown = (row) => sameFilters({
        ...DEFAULT_FILTERS, customerId: String(row.customer_id ?? ''), branchId: String(row.branch_id ?? ''),
    }, filters);

    /* On a phone the selects sit behind a floating Filters button. While a
       card is open they are left out, so nothing floats over the call form;
       the chips still show what is applied. The Draw date calendar marks the
       draw dates the list response names, and opens on the next of them. */
    const selects = phone && cardOpen ? [] : [
        ...(showShowroom ? [{
            key: 'branchId',
            label: 'Showroom',
            value: filters.branchId,
            options: showroomOptions(options, filters, summary),
            onChange: (value) => changeFilters(withShowroom(filters, value)),
        }] : []),
        ...(own ? [] : [{
            key: 'rso',
            label: 'RSO',
            value: filters.rso,
            options: rsoOptions(options, filters, summary),
            onChange: (value) => changeFilters({ ...filters, rso: String(value ?? '') }),
        }]),
        {
            key: 'queue',
            label: 'Call status',
            value: filters.queue,
            options: callStatusOptions(filters),
            onChange: (value) => changeFilters({ ...filters, queue: String(value ?? '') }),
        },
        {
            key: 'drawDate',
            type: 'date',
            label: 'Draw date',
            placeholder: DRAW_DATE_ALL,
            value: filters.drawDate,
            marks: drawDateMarks(data?.drawDates),
            marksLabel: DRAW_DATE_MARKS_LABEL,
            openTo: drawDateOpenTo(data?.drawDates, today) || undefined,
            clearLabel: DRAW_DATE_ALL,
            onChange: (value) => changeFilters({ ...filters, drawDate: String(value ?? '') }),
        },
    ];

    const items = rows.map((row) => {
        /* SCH-01: an opened account (its call-sheet read, call form and
           earlier calls) mounts only while its card is open. RecordList
           keeps every card body in the document, so mounting it for all 50
           rows fired 50 reads on each open, filter change and refresh. The
           draft registry keeps an unsaved note across the unmount. */
        const open = hasValue(row.task_id) && cardOpen && String(openRowId) === String(rowKey(row));
        return {
            id: String(rowKey(row)),
            title: customerLabel(row),
            meta: (
                <>
                    {rowMetaLines(row, { showShowroom, today }).map((line) => (
                        <span key={line.key} className={line.tone === 'danger' ? 'scheme-call-row__line is-danger' : 'scheme-call-row__line'}>
                            {keepDates(line.text)}
                        </span>
                    ))}
                </>
            ),
            figure: rowFigure(row),
            badge: rowBadge(row, today),
            detail: open ? (
                <SchemeCallPanel
                    row={row}
                    user={user}
                    listEditable={data?.editable ?? true}
                    onSaved={afterSave}
                    onDraftChange={handleDraftChange}
                    getDraft={getDraft}
                    onShowCustomer={customerShown(row) ? undefined : showCustomer}
                />
            ) : null,
        };
    });

    const summaryPanel = (view) => (
        <SchemeSummaryTable
            view={view}
            query={summaryQ}
            user={user}
            filters={summaryFilters}
            onFilters={setSummaryFilters}
            onOpenRsos={openRsosOf}
            onOpenList={openListFor}
        />
    );

    return (
        <Surface className="scheme-call-page">
            <PageHeader
                title="Scheme Calling"
                secondary={(
                    <>
                        <Button
                            label="Refresh"
                            variant="secondary"
                            onClick={manualRefresh}
                            disabled={onList ? listQ.isFetching || optionsQ.isFetching : summaryQ.isFetching}
                        />
                        <Button
                            label="Export CSV"
                            variant="secondary"
                            onClick={onList ? exportList : exportSummary}
                            disabled={onList ? exporting || !exportTotal : !canExportSummary(summary)}
                        />
                    </>
                )}
            />

            <TabStrip label="Scheme calling views" tabs={tabs} value={tab} onChange={selectTab} selectedRef={selectedTabRef} />

            <div
                role="tabpanel"
                id="scheme-calling-panel-list"
                aria-labelledby="scheme-calling-tab-list"
                hidden={!onList}
                className={onList ? 'scheme-call-panel' : undefined}
            >
                {onList ? (
                    <>
                        <div className="scheme-call-kpis" data-phone-tiles="" role="group" aria-label="Scheme calling summary">
                            {tiles.map((tile) => (
                                <Stat key={tile.key} label={tile.label} value={tile.value} caption={tile.caption} missing={tile.missing} />
                            ))}
                        </div>

                        <div className="scheme-call-results" aria-busy={listLoading || undefined}>
                            <Tools
                                ariaLabel="Calling list filters"
                                search={search}
                                onSearch={setSearch}
                                searchLabel="Search"
                                searchPlaceholder="Name, mobile or account"
                                selects={selects}
                            />

                            {chips.length ? (
                                <div className="ax-inline-actions customer-mis-chips" role="group" aria-label="Applied filters">
                                    {chips.map((chip) => (
                                        <Button
                                            key={chip.key}
                                            label={chip.label}
                                            title={chip.removeLabel}
                                            aria-label={chip.removeLabel}
                                            variant="ghost"
                                            size="sm"
                                            icon="close"
                                            onClick={() => changeFilters(chip.next, true)}
                                        />
                                    ))}
                                    {chips.length > 1 ? <Button label="Clear all" variant="ghost" size="sm" onClick={clearFilters} /> : null}
                                </div>
                            ) : null}

                            {freshness ? <p className="scheme-call-freshness">{keepDates(freshness)}</p> : null}

                            {listQ.error && !data ? (
                                <Banner tone="danger" title={listQ.error} action={<Button label="Retry" variant="ghost" onClick={() => listQ.refetch()} />} />
                            ) : null}
                            {listQ.backgroundError ? (
                                <Banner
                                    tone="warning"
                                    title="Refresh failed · showing the last loaded list"
                                    action={<Button label="Retry" variant="ghost" onClick={manualRefresh} />}
                                />
                            ) : null}
                            {optionsQ.error || optionsQ.backgroundError ? (
                                <Banner tone="warning" title="Showroom and RSO filters could not load. The calling list can still be used." />
                            ) : null}
                            {listBanners(data).map((banner) => (
                                <Banner key={banner.key} tone={banner.tone} title={banner.text} />
                            ))}
                            {focused ? (
                                <Banner
                                    tone="info"
                                    title={focusBannerText(filters, rows, options)}
                                    action={<Button label={SHOW_ALL_LABEL} variant="ghost" onClick={showAllPending} />}
                                />
                            ) : null}

                            {listLoading ? (
                                <div role="status">
                                    <span className="ax-sr">Loading the list</span>
                                    <SkeletonRows count={5} />
                                </div>
                            ) : null}
                            {empty ? (
                                <EmptyState
                                    title={empty.title}
                                    body={keepDates(empty.body)}
                                    action={empty.action ? (
                                        <Button
                                            label={empty.actionLabel}
                                            variant="secondary"
                                            size="sm"
                                            onClick={empty.action === 'showAll' ? showAllPending : clearFilters}
                                        />
                                    ) : null}
                                />
                            ) : null}
                            {rows.length > 0 ? (
                                <RecordList
                                    openId={cardOpen ? String(openRowId) : null}
                                    onOpenChange={(nextId) => {
                                        const numeric = nextId == null ? null : (Number.isFinite(Number(nextId)) ? Number(nextId) : nextId);
                                        changeOpen(numeric);
                                    }}
                                    items={items}
                                />
                            ) : null}
                            {data && (rows.length > 0 || Number(data.pages) > 1) ? (
                                <Pager
                                    page={turningPage ? page : data.page}
                                    pages={data.pages}
                                    records={fullN(data.total)}
                                    onGo={(nextPage) => guardDrafts(() => {
                                        collapseAll();
                                        setPage(nextPage);
                                    }, DISCARD_CONSEQUENCE.page)}
                                />
                            ) : null}
                        </div>
                    </>
                ) : null}
            </div>

            {own ? null : (
                <div
                    role="tabpanel"
                    id="scheme-calling-panel-showrooms"
                    aria-labelledby="scheme-calling-tab-showrooms"
                    hidden={tab !== 'showrooms'}
                    className={tab === 'showrooms' ? 'scheme-call-panel' : undefined}
                >
                    {tab === 'showrooms' ? summaryPanel('showrooms') : null}
                </div>
            )}

            <div
                role="tabpanel"
                id="scheme-calling-panel-rsos"
                aria-labelledby="scheme-calling-tab-rsos"
                hidden={tab !== 'rsos'}
                className={tab === 'rsos' ? 'scheme-call-panel' : undefined}
            >
                {tab === 'rsos' ? summaryPanel('rsos') : null}
            </div>

            <ConfirmDialog
                open={Boolean(pendingDiscard)}
                title="Discard unsaved call note?"
                message={pendingDiscard ? `${draftSubject(pendingDiscard.names)} ${pendingDiscard.consequence}` : ''}
                confirmLabel="Discard"
                cancelLabel="Cancel"
                tone="danger"
                onConfirm={confirmDiscard}
                onCancel={cancelDiscard}
                fallbackFocusRef={selectedTabRef}
            />
        </Surface>
    );
}
