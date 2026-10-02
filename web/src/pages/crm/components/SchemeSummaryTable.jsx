/* Scheme Calling summary tabs: Showroom-wise, RSO-wise and, for an RSO login,
   My summary (owner request 2-Oct-2026: the pending amount per showroom and
   per RSO, and the collection of each month, on the calling page itself).

   One summary() read serves every tab. The page owns it and passes its
   useApiQuery result as `query`. Every word, figure, order and total comes
   from schemeCallingModel.js; this file only lays them out. A figure that
   does not exist reads "No data" and a month the showroom was not open "—",
   never 0.

   Props (the contract with SchemeCalling.jsx):
     view        'showrooms' | 'rsos'. An RSO login gets My summary on either.
     query       { data, loading, error, backgroundError, refetch }
     user        the signed-in user
     filters     the RSO-wise filters { branchId, search } (SUMMARY_FILTERS).
                 The page keeps them so that a tab switch restores them and
                 exportSummaryCsv writes the rows on screen.
     onFilters   (next) => void
     onOpenRsos  (branchId) => void. A showroom name was pressed: the page sets
                 filters to { branchId, search: '' } and selects RSO-wise.
     onOpenList  (listFilters) => void. An RSO name was pressed: listFilters
                 are the Calling-list filters for that showroom and RSO
                 (rsoDrill); the page applies them through its unsaved-note
                 guard and selects Calling list. */

import { useEffect, useId, useMemo, useState } from 'react';
import { Badge, Button } from '../../../anvatrix/Button.jsx';
import { Tools } from '../../../anvatrix/Chrome.jsx';
import { Banner, EmptyState, Pager, SkeletonRows } from '../../../anvatrix/Data.jsx';
import { useClientPager } from '../../../components/shared/useClientPager.js';
import { downloadCsv, toReportCsv } from '../../../utils/csv.js';
import { fullN } from '../../../utils/numberFormat.js';
import {
    LAST_REFRESH, SUMMARY_FILTERS, canDrill, isOwnLogin, mySummary, rsoDrill, rsoFooter, rsoRowName, rsoRowStale, rsoView,
    scopeUnresolved, showroomDrill, showroomFooter, showroomRowName, sortShowroomRows, staleShowroomIds, summaryBanners,
    summaryCaption, summaryCell, summaryColumns, summaryEmpty, summaryExport, summaryNote, summaryRowKey,
} from '../schemeCallingModel.js';

/** True when the summary can be exported: it has loaded and the login can be identified. */
export const canExportSummary = (summary) => Boolean(summary) && !scopeUnresolved(summary);

/** Export CSV of a summary tab from the rows in memory: the rows the screen
 *  shows (every page of them) in the same order, exact numbers, a blank cell
 *  for a missing figure and the standard preamble. `filters` are the RSO-wise
 *  filters. Returns the number of rows written, or null when there is nothing
 *  to export. */
export function exportSummaryCsv({ view, summary, filters }) {
    const table = summaryExport(view, summary, filters);
    if (!table) return null;
    downloadCsv(table.fileName, toReportCsv(table.meta, table.rows, table.columns));
    return table.rows.length;
}

/* One figure. "No data" is muted and "—" carries its meaning for a screen
   reader. A figure with its basis ("₹2,50,000 · 38 of 40") puts the basis on
   a second line, so the column stays narrow enough for two figure columns
   beside the name on a phone; the separator stays in the text. */
function FigureCell({ cell, start = false }) {
    const [figure, ...basis] = cell.text.split(' · ');
    let body = cell.text;
    if (cell.missing) {
        body = <span className="scheme-call-missing">{cell.text}</span>;
    } else if (cell.notOpen) {
        body = (
            <>
                <span aria-hidden="true">{cell.text}</span>
                <span className="ax-sr">{cell.srText}</span>
            </>
        );
    } else if (basis.length) {
        body = (
            <>
                {figure}
                <span className="scheme-call-matrix__sub">
                    <span className="ax-sr">{' · '}</span>
                    {basis.join(' · ')}
                </span>
            </>
        );
    }
    return (
        <td className={start ? 'ax-num scheme-call-matrix__start' : 'ax-num'} title={cell.title || undefined}>
            {body}
        </td>
    );
}

/* A name wraps where its column is narrow, but never inside "EMP 153". */
const keepCodes = (text) => String(text).split(/(EMP \d+)/).map((part, index) => (
    index % 2 ? <span key={index} className="scheme-call-matrix__code">{part}</span> : part
));

/* A name that opens another tab. It wraps like the plain names beside it.
   `second` is the name's second line, kept inside the button so the two
   lines are one tap target. */
const NameLink = ({ label, title, onClick, second = null }) => (
    <Button variant="ghost" size="sm" className="scheme-call-matrix__link" title={title} onClick={onClick}>
        <span>{keepCodes(label)}</span>
        {second}
    </Button>
);

/* A showroom's name; a button that opens RSO-wise for it when it has pending
   accounts. Figures from an earlier refresh are marked beside the name. */
function ShowroomName({ row, onOpen }) {
    const name = showroomRowName(row);
    return (
        <span className="scheme-call-matrix__name">
            {canDrill(row) && onOpen
                ? <NameLink label={name.text} title="Show the RSOs of this showroom" onClick={() => onOpen(showroomDrill(row))} />
                : name.text}
            {name.badge ? <Badge label={name.badge} /> : null}
        </span>
    );
}

/* An RSO's name over the showroom code; the two lines are a button that opens
   the Calling list for that showroom and RSO when the RSO has pending
   accounts. The separator is for a screen reader, which reads one line.
   Figures from an earlier refresh are marked beside the showroom code, as
   the showroom itself is on Showroom-wise. */
function RsoName({ row, stale, onOpen }) {
    const name = rsoRowName(row);
    const second = (
        <span className="scheme-call-matrix__sub">
            <span className="ax-sr">{' · '}</span>
            {name.second}
            {stale ? <>{' '}<Badge label={LAST_REFRESH} /></> : null}
        </span>
    );
    if (canDrill(row) && onOpen) {
        return <NameLink label={name.text} title="Show these accounts in the Calling list" onClick={() => onOpen(rsoDrill(row))} second={second} />;
    }
    return (
        <>
            {keepCodes(name.text)}
            {second}
        </>
    );
}

/* The matrix: a name column that stays in view, the pending figures and one
   column per month, under two header rows. The scroller is a focusable
   region, so a keyboard can scroll it sideways; the note sits after it, where
   it wraps at the screen width instead of the table's. */
function Matrix({ kind, summary, rows, footer, name }) {
    const noteId = useId();
    const header = summaryColumns(summary, kind);
    const caption = summaryCaption(kind);
    /* The first column of the Collection group draws the line between the groups. */
    const starts = header.columns.map((column, index) => index > 0 && column.group !== header.columns[index - 1].group);
    const figures = (source) => header.columns.map((column, index) => (
        <FigureCell key={column.key} cell={summaryCell(source, column)} start={starts[index]} />
    ));
    return (
        <>
            <div className="ax-chart-table scheme-call-matrix" role="region" aria-label={caption} tabIndex={0}>
                <table aria-describedby={noteId}>
                    <caption>{caption}</caption>
                    <thead>
                        <tr>
                            <th scope="col" rowSpan={2}>{header.nameLabel}</th>
                            {header.groups.map((group, index) => (
                                <th
                                    key={group.key}
                                    scope="colgroup"
                                    colSpan={group.span}
                                    className={index ? 'scheme-call-matrix__group scheme-call-matrix__start' : 'scheme-call-matrix__group'}
                                >
                                    {group.label}
                                </th>
                            ))}
                        </tr>
                        <tr>
                            {header.columns.map((column, index) => (
                                <th
                                    key={column.key}
                                    scope="col"
                                    className={starts[index] ? 'ax-num scheme-call-matrix__start' : 'ax-num'}
                                    title={column.title || undefined}
                                >
                                    {column.label}
                                    {column.note ? <span className="scheme-call-matrix__sub">{column.note}</span> : null}
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((row) => (
                            <tr key={summaryRowKey(row)}>
                                <th scope="row">{name(row)}</th>
                                {figures(row)}
                            </tr>
                        ))}
                    </tbody>
                    {footer ? (
                        <tfoot>
                            <tr>
                                <th scope="row">{footer.label}</th>
                                {figures(footer)}
                            </tr>
                        </tfoot>
                    ) : null}
                </table>
            </div>
            <p id={noteId} className="scheme-call-matrix__note">{summaryNote(summary, kind)}</p>
        </>
    );
}

function ShowroomTable({ summary, onOpenRsos }) {
    const rows = useMemo(() => sortShowroomRows(summary.showrooms), [summary]);
    if (!rows.length) {
        const empty = summaryEmpty('showrooms');
        return <EmptyState title={empty.title} body={empty.body} />;
    }
    return (
        <Matrix
            kind="showrooms"
            summary={summary}
            rows={rows}
            footer={showroomFooter(summary, rows)}
            name={(row) => <ShowroomName row={row} onOpen={onOpenRsos} />}
        />
    );
}

/* RSO-wise: the rows are sorted over every RSO, narrowed by the Showroom
   select and the search, and only then paged; the footer totals every row
   found, not one page of them. */
function RsoTable({ summary, filters, onFilters, onOpenList }) {
    const view = useMemo(() => rsoView(summary, filters), [summary, filters]);
    const staleIds = useMemo(() => staleShowroomIds(summary), [summary]);
    const pager = useClientPager(view.rows);
    const { setPage } = pager;
    /* Another showroom or another search starts again from the first page. */
    useEffect(() => { setPage(1); }, [setPage, view.branchId, view.search]);
    const empty = view.rows.length ? null : summaryEmpty('rsos', { filtered: Boolean(view.branchId || view.search) });
    return (
        <>
            {summary.rsos?.length ? (
                <Tools
                    ariaLabel="RSO-wise filters"
                    search={filters.search ?? ''}
                    onSearch={(search) => onFilters({ ...filters, search })}
                    searchLabel="Search RSOs"
                    searchPlaceholder="RSO name or employee code"
                    selects={view.select.hasChoice ? [{
                        key: 'branchId',
                        label: 'Showroom',
                        value: view.branchId,
                        options: view.select.options,
                        onChange: (branchId) => onFilters({ ...filters, branchId }),
                    }] : []}
                />
            ) : null}
            {empty ? (
                <EmptyState
                    title={empty.title}
                    body={empty.body}
                    action={empty.action === 'clear'
                        ? <Button label={empty.actionLabel} variant="secondary" size="sm" onClick={() => onFilters(SUMMARY_FILTERS)} />
                        : undefined}
                />
            ) : (
                <Matrix
                    kind="rsos"
                    summary={summary}
                    rows={pager.pageRows}
                    footer={rsoFooter(summary, view.rows, view)}
                    name={(row) => <RsoName row={row} stale={rsoRowStale(row, staleIds)} onOpen={onOpenList} />}
                />
            )}
            {pager.pages > 1 ? (
                <Pager page={pager.page} pages={pager.pages} records={fullN(view.rows.length)} recordLabel="RSOs" onGo={setPage} />
            ) : null}
        </>
    );
}

/* My summary of an RSO login, transposed: one row per figure and one value
   column per own line (normally one), so a phone needs no sideways scroll.
   Each group of rows is headed by its name, so a month cannot be read as
   pending by month. */
function MySummaryTable({ summary }) {
    const noteId = useId();
    const table = mySummary(summary);
    const caption = summaryCaption('own');
    const groups = [];
    table.rows.forEach((row) => {
        const last = groups[groups.length - 1];
        if (last?.label === row.group) last.rows.push(row);
        else groups.push({ label: row.group, rows: [row] });
    });
    return (
        <>
            <div className="ax-chart-table scheme-call-matrix scheme-call-matrix--own" role="region" aria-label={caption} tabIndex={0}>
                <table aria-describedby={noteId}>
                    <caption>{caption}</caption>
                    <thead>
                        <tr>
                            <th scope="col">Figure</th>
                            {table.columns.map((column) => (
                                <th key={column.key} scope="col" className="ax-num">{column.label}</th>
                            ))}
                        </tr>
                    </thead>
                    {groups.map((group) => (
                        <tbody key={group.label}>
                            <tr>
                                <th scope="rowgroup" colSpan={table.columns.length + 1} className="scheme-call-matrix__rowgroup">
                                    {group.label}
                                </th>
                            </tr>
                            {group.rows.map((row) => (
                                <tr key={row.key}>
                                    <th scope="row" title={row.title || undefined}>
                                        {row.label}
                                        {row.note ? <span className="scheme-call-matrix__sub">{row.note}</span> : null}
                                    </th>
                                    {row.cells.map((cell, index) => (
                                        <FigureCell key={table.columns[index].key} cell={cell} />
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    ))}
                </table>
            </div>
            <p id={noteId} className="scheme-call-matrix__note">{summaryNote(summary, 'own')}</p>
        </>
    );
}

export default function SchemeSummaryTable({ view, query, user, filters, onFilters, onOpenRsos, onOpenList }) {
    /* The page keeps the RSO-wise filters; without them the table keeps its own. */
    const [localFilters, setLocalFilters] = useState(SUMMARY_FILTERS);
    const summary = query.data || null;
    const retry = <Button label="Retry" variant="ghost" onClick={() => query.refetch()} />;

    if (!summary) {
        if (query.error) {
            return (
                <div className="scheme-call-summary">
                    <Banner tone="danger" title={query.error} action={retry} />
                </div>
            );
        }
        return (
            <div className="scheme-call-summary" aria-busy="true">
                <p className="ax-sr" role="status">Loading the summary</p>
                <SkeletonRows count={6} />
            </div>
        );
    }

    /* An RSO login sees its own figures only, whichever tab it is given. */
    const own = summary.scope?.kind === 'own' || isOwnLogin(user);
    let table;
    if (scopeUnresolved(summary)) {
        /* A login that cannot be identified gets its banner and nothing else: no table, no zeros. */
        table = null;
    } else if (own) {
        table = <MySummaryTable summary={summary} />;
    } else if (view === 'showrooms') {
        table = <ShowroomTable summary={summary} onOpenRsos={onOpenRsos} />;
    } else {
        table = (
            <RsoTable
                summary={summary}
                filters={filters ?? localFilters}
                onFilters={onFilters ?? setLocalFilters}
                onOpenList={onOpenList}
            />
        );
    }

    return (
        <div className="scheme-call-summary">
            {query.backgroundError ? (
                <Banner tone="warning" title="Refresh failed · showing the last loaded figures" action={retry} />
            ) : null}
            {summaryBanners(summary).map((banner) => (
                <Banner key={banner.key} tone={banner.tone} title={banner.text} />
            ))}
            {table}
        </div>
    );
}
