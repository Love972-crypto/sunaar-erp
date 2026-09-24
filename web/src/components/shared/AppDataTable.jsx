import { cloneElement, Fragment, isValidElement, useEffect, useId, useMemo, useState } from 'react';
import { DataTable } from '../ui/DataTable.jsx';
import { TableSkeleton } from '../ui/TableSkeleton.jsx';
import { IconChevD, IconChevR, IconExpand } from '../ui/Icons.jsx';
import { AppButton } from './AppButton.jsx';
import { AppCheckbox } from './AppCheckbox.jsx';
import { MobileDataCard } from './MobileDataCard.jsx';
import { AppPagination } from './AppPagination.jsx';
import './AppDataTable.css';

const selectedSetFrom = (selected) => {
    if (selected instanceof Set) return selected;
    if (Array.isArray(selected)) return new Set(selected);
    return new Set();
};

/* Accessible names must be text. A JSX caption, row name or expand label is
 * never stringified (that would announce "[object Object]"); the fallback is
 * used instead. */
const textLabel = (value, fallback) => (
    (typeof value === 'string' && value.trim()) || (typeof value === 'number' && Number.isFinite(value))
        ? String(value)
        : fallback
);

/* A column's cell class: 'is-number' for right-aligned figures plus the
 * column's own optional className (e.g. a divider before a separate column). */
const cellClass = (column) => [column.align === 'right' ? 'is-number' : '', column.className || '']
    .filter(Boolean).join(' ') || undefined;

const COMPACT_TABLE_QUERY = '(max-width: 47.9375rem)';

const useCompactTableView = () => {
    const [compact, setCompact] = useState(() => (
        typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia(COMPACT_TABLE_QUERY).matches
    ));

    useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
        const media = window.matchMedia(COMPACT_TABLE_QUERY);
        const onChange = (event) => setCompact(event.matches);
        setCompact(media.matches);
        if (typeof media.addEventListener === 'function') {
            media.addEventListener('change', onChange);
            return () => media.removeEventListener('change', onChange);
        }
        media.addListener?.(onChange);
        return () => media.removeListener?.(onChange);
    }, []);

    return compact;
};

/* The aria-sort values a column header may carry. */
const ARIA_SORT_DIRECTIONS = new Set(['ascending', 'descending']);

/* stickyActions — wide desktop tables keep the row actions visible: the
 * ACTIONS column sticks to the inline end of the horizontal scroll area on a
 * surface background. When the table is also expandable, the Details toggle
 * joins that sticky column instead of scrolling away in its own DETAIL
 * column. Mobile cards are unaffected.
 *
 * selectionLabel — optional (row, index) => string naming a row's checkbox
 * (desktop and mobile card), e.g. "Select order VO-202609-0042". Without it
 * the row's tagId or name is used, else "record".
 *
 * sortState — optional { key, direction: 'ascending' | 'descending' }. The
 * column whose key matches carries aria-sort with that direction; every
 * other column marked `sortable: true` carries aria-sort="none". Without
 * sortState no column carries aria-sort.
 *
 * columns[].className — optional class on that column's header, body and
 * summary cells (e.g. a divider before a column reported separately).
 *
 * summaryRow — optional totals row (U157):
 *   { label, cells: { [column.key]: node }, title?, mobileCard?: { title, meta, fields } }
 * Desktop renders it as one <tfoot> row over the same columns (the first
 * column holds cells[firstKey] ?? label as a row header). Compact view renders
 * one summary card after the record cards (mobileCard, else label plus the
 * other columns that have a cell). It is not a record: it never counts toward
 * the page, the pagination totals, selection, expansion or row navigation,
 * and it is left out while loading, on error and when the page has no rows.
 *
 * mobileExpandPlacement — where the compact card's expand toggle sits:
 *   'foot' (default) the 'Details' button in the card footer;
 *   'head' an icon-only 44px chevron button in the card header, top-right
 *          (design canvas, D-Main-Dashboard-mobile-39-1). It keeps the same
 *          aria-label, aria-expanded and aria-controls as the footer button;
 *          row actions, if any, stay in the footer.
 *
 * expandIconOnly — the desktop expand toggle is the same icon-only 44px
 * chevron (design canvas) under a visually hidden 'Details' header, and a row
 * that cannot expand shows no toggle instead of a disabled one. */
export const AppDataTable = ({
    columns = [],
    rows = [],
    caption = 'Records',
    loading = false,
    refreshing = false,
    error,
    onRetry,
    retryLabel = 'Try again',
    emptyTitle = 'No records yet',
    emptyMessage = 'Records will appear here when they are available.',
    emptyAction,
    getRowId = (row, index) => row.id ?? row._key ?? index,
    selected,
    onSelectionChange,
    isRowSelectable = () => true,
    showSelectAll = true,
    actions,
    stickyActions = false,
    mobileCard,
    expanded,
    defaultExpanded = [],
    onExpandedChange,
    renderExpandedRow,
    isRowExpandable = () => true,
    expandLabel = 'profile',
    pagination,
    minRows = 5,
    density = 'standard',
    className = '',
    selectionLabel: selectionLabelProp,
    sortState,
    summaryRow,
    mobileExpandPlacement = 'foot',
    expandIconOnly = false,
    ...legacyTableProps
}) => {
    const generatedPaginationContentId = useId();
    const generatedExpansionId = useId().replace(/:/g, '');
    const compactTableView = useCompactTableView();
    const [uncontrolledExpanded, setUncontrolledExpanded] = useState(() => selectedSetFrom(defaultExpanded));
    const selectedIds = useMemo(() => selectedSetFrom(selected), [selected]);
    const expandedIds = useMemo(
        () => selectedSetFrom(expanded === undefined ? uncontrolledExpanded : expanded),
        [expanded, uncontrolledExpanded],
    );
    const selectableRows = rows
        .map((row, index) => ({ row, index }))
        .filter(({ row, index }) => isRowSelectable(row, index));
    const allSelected = selectableRows.length > 0
        && selectableRows.every(({ row, index }) => selectedIds.has(getRowId(row, index)));
    const someSelected = selectableRows
        .some(({ row, index }) => selectedIds.has(getRowId(row, index)));
    const hasSelection = typeof onSelectionChange === 'function';
    const paginationProps = pagination && typeof pagination === 'object'
        ? pagination
        : null;
    const suppliedPaginationControls = paginationProps?.ariaControls
        ?? paginationProps?.['aria-controls'];
    const paginationControls = suppliedPaginationControls
        || `app-data-table-${generatedPaginationContentId.replace(/:/g, '')}-content`;

    const updateSelection = (updater) => {
        const next = new Set(selectedIds);
        updater(next);
        onSelectionChange?.(next);
    };

    const updateExpansion = (row, index) => {
        const id = getRowId(row, index);
        const next = new Set(expandedIds);
        const nextOpen = !next.has(id);
        if (nextOpen) next.add(id);
        else next.delete(id);
        if (expanded === undefined) setUncontrolledExpanded(next);
        onExpandedChange?.(next, { row, index, id, expanded: nextOpen });
    };

    const toggleRow = (row, index, checked) => updateSelection((next) => {
        const id = getRowId(row, index);
        if (checked) next.add(id);
        else next.delete(id);
    });

    const toggleAll = (checked) => updateSelection((next) => {
        selectableRows.forEach(({ row, index }) => {
            const id = getRowId(row, index);
            if (checked) next.add(id);
            else next.delete(id);
        });
    });

    const renderCell = (column, row) => column.render ? column.render(row) : (row[column.key] ?? '-');
    const hasExpansion = typeof renderExpandedRow === 'function';
    const hasStickyActions = Boolean(stickyActions && actions);
    /* With sticky actions the expand toggle lives in the sticky actions cell. */
    const expansionInActions = hasStickyActions && hasExpansion;
    const hasExpansionColumn = hasExpansion && !expansionInActions;
    const totalColumns = columns.length + (hasSelection ? 1 : 0) + (actions ? 1 : 0) + (hasExpansionColumn ? 1 : 0);
    const rootClass = [
        'app-data-table',
        density === 'compact' ? 'app-data-table--compact' : '',
        hasStickyActions ? 'app-data-table--sticky-actions' : '',
        loading || error || rows.length === 0 ? 'has-state' : '',
        loading ? 'is-loading' : '',
        refreshing ? 'is-refreshing' : '',
        hasExpansion ? 'is-expandable' : '',
        className,
    ].filter(Boolean).join(' ');
    const usesLegacyContract = [
        'title', 'subtitle', 'total', 'page', 'pages', 'perPage',
        'onPage', 'onPerPage', 'onSearch', 'searchValue', 'rightSlot', 'emptyText',
    ].some((prop) => Object.hasOwn(legacyTableProps, prop));
    const paginationLoading = Boolean(
        loading
        || refreshing
        || paginationProps?.loading
        || paginationProps?.busy
        || paginationProps?.disabled
    );
    /* Missing data is never shown as zero: while the first load runs, and
       whenever the load failed, the record count is not known, so the footer
       reads "—" with every page button disabled. The retry button stays the
       only working control in the error state. Loaded-and-empty keeps the
       real 0. */
    const countUnknown = Boolean(error) || (loading && rows.length === 0);
    const paginationFooter = paginationProps ? (
        <AppPagination
            {...paginationProps}
            attached
            ariaControls={paginationControls}
            loading={paginationLoading}
            unknown={countUnknown || Boolean(paginationProps.unknown)}
        />
    ) : null;
    const legacyPaginationProps = paginationProps ? {
        page: paginationProps.page ?? paginationProps.currentPage ?? legacyTableProps.page,
        pages: paginationProps.pageCount ?? paginationProps.totalPages ?? legacyTableProps.pages,
        total: paginationProps.totalRecords ?? paginationProps.totalItems ?? legacyTableProps.total,
        onPage: paginationProps.onChange ?? paginationProps.onPageChange ?? legacyTableProps.onPage,
    } : {};

    const expansionPanelId = (id) => (
        `app-data-table-${generatedExpansionId}-detail-${typeof id}-${Array.from(String(id), character => character.codePointAt(0).toString(16)).join('-')}`
    );

    const expansionName = (row, isExpanded) => {
        const value = typeof expandLabel === 'function'
            ? expandLabel(row, isExpanded)
            : expandLabel;
        return textLabel(value, 'details');
    };

    const fallbackSelectionLabel = (row) => `Select ${textLabel(row.tagId, '') || textLabel(row.name, '') || 'record'}`;
    const selectionLabel = (row, index) => {
        if (typeof selectionLabelProp !== 'function') return fallbackSelectionLabel(row);
        return textLabel(selectionLabelProp(row, index), '') || fallbackSelectionLabel(row);
    };

    const sortDirection = sortState && ARIA_SORT_DIRECTIONS.has(sortState.direction) ? sortState.direction : null;
    const ariaSortFor = (column) => {
        if (!sortState) return undefined;
        if (sortDirection && column.key === sortState.key) return sortDirection;
        return column.sortable ? 'none' : undefined;
    };

    /* The totals row shows only beside real rows: never with a skeleton, an
       error or an empty page, where it would read as a figure of nothing. */
    const summary = summaryRow && typeof summaryRow === 'object' && !loading && rows.length > 0
        ? summaryRow
        : null;
    const summaryCells = summary?.cells && typeof summary.cells === 'object' ? summary.cells : {};
    const summaryLabel = summary ? textLabel(summary.label, 'Summary') : null;
    const summaryCard = summary ? (summary.mobileCard || {
        title: summaryCells[columns[0]?.key] ?? summary.label,
        fields: columns.slice(1)
            .filter((column) => summaryCells[column.key] != null)
            .map((column) => ({
                key: column.key,
                label: column.header || column.label || column.key,
                value: summaryCells[column.key],
            })),
    }) : null;

    /* The icon-only toggle (design canvas): a line chevron, 44 x 44, named by
       its aria-label. It sits in the card header ('head') and, with
       expandIconOnly, in the desktop column. */
    const iconExpansionButton = (row, index, id, isExpanded, placement) => (
        <AppButton
            variant="ghost"
            size="sm"
            className={`app-data-table__expand-button app-data-table__expand-button--icon app-data-table__expand-button--${placement}`}
            icon={isExpanded ? <IconChevD size={14} /> : <IconChevR size={14} />}
            onClick={() => updateExpansion(row, index)}
            aria-expanded={isExpanded}
            aria-controls={expansionPanelId(id)}
            aria-label={`${isExpanded ? 'Hide' : 'Show'} ${expansionName(row, isExpanded)}`}
        />
    );

    const expansionButton = (row, index, id, isExpanded, expandable) => {
        /* Icon only: a row that cannot expand shows no toggle at all. */
        if (expandIconOnly) return expandable ? iconExpansionButton(row, index, id, isExpanded, 'column') : null;
        return (
            <AppButton
                variant="ghost"
                size="sm"
                className="app-data-table__expand-button"
                icon={<IconExpand open={isExpanded} size={13} />}
                onClick={() => updateExpansion(row, index)}
                disabled={!expandable}
                aria-expanded={isExpanded}
                aria-controls={expansionPanelId(id)}
                aria-label={`${isExpanded ? 'Hide' : 'Show'} ${expansionName(row, isExpanded)}`}
            >
                {isExpanded ? 'Hide' : 'Details'}
            </AppButton>
        );
    };
    const headExpansionButton = (row, index, id, isExpanded) => iconExpansionButton(row, index, id, isExpanded, 'head');
    const expandInHead = mobileExpandPlacement === 'head';

    if (error) {
        return (
            <section className={rootClass} aria-busy={paginationLoading || undefined}>
                <div
                    className="app-data-table__content app-table-state"
                    id={paginationProps && !suppliedPaginationControls ? paginationControls : undefined}
                    data-min-rows={minRows}
                    role="alert"
                >
                    <div>
                        <h3>Could not load records</h3>
                        <p>{typeof error === 'string' ? error : 'Try again or contact support if this continues.'}</p>
                    </div>
                    {onRetry && <AppButton variant="secondary" size="sm" onClick={onRetry}>{retryLabel}</AppButton>}
                </div>
                {paginationFooter}
            </section>
        );
    }

    /* Preserve the existing DataTable contract while pages migrate to the
     * selectable AppDataTable API. This keeps legacy headings, pagination,
     * search, empty copy, and responsive card styling intact. */
    if (usesLegacyContract) {
        return (
            <DataTable
                {...legacyTableProps}
                {...legacyPaginationProps}
                columns={columns}
                rows={rows}
                loading={paginationLoading}
                actions={actions}
            />
        );
    }

    if (density === 'compact' && !loading && rows.length === 0) {
        return (
            <section className={rootClass} aria-busy={paginationLoading || undefined}>
                <div
                    className="app-data-table__content app-data-table__compact-empty"
                    id={paginationProps && !suppliedPaginationControls ? paginationControls : undefined}
                    role="status"
                    aria-label={textLabel(caption, 'Records')}
                >
                    <div className="app-data-table__empty">
                        <strong>{emptyTitle}</strong>
                        <span>{emptyMessage}</span>
                        {emptyAction}
                    </div>
                </div>
                {paginationFooter}
            </section>
        );
    }

    return (
        <section className={rootClass} aria-busy={paginationLoading || undefined}>
            <div
                className="app-data-table__content"
                id={paginationProps && !suppliedPaginationControls ? paginationControls : undefined}
            >
                {!compactTableView && <div className="app-data-table__desktop">
                    {loading ? (
                        <TableSkeleton
                            columns={Array.from({ length: totalColumns }, (_, index) => index === 0 && hasSelection ? '' : columns[index - (hasSelection ? 1 : 0)]?.header || '')}
                            rows={minRows}
                            className="app-data-table__table"
                        />
                    ) : (
                        <table className="app-data-table__table">
                            <caption className="sr-only">{caption}</caption>
                            <thead>
                                <tr>
                                    {hasSelection && (
                                        <th className="app-data-table__selection" scope="col">
                                            {/* CLEANUP-R3-G2-FU4: the shared checkbox (U107), not a bare
                                                input. It keeps indeterminate as a DOM property and
                                                re-applies it after every render, which the local ref
                                                callback did not. No visible label, so it is named by
                                                aria-label and centres as .app-checkbox--box-only. */}
                                            {showSelectAll && (
                                                <AppCheckbox
                                                    checked={allSelected}
                                                    indeterminate={!allSelected && someSelected}
                                                    onChange={(checked) => toggleAll(checked)}
                                                    aria-label="Select all eligible records on this page"
                                                />
                                            )}
                                            <span className="sr-only">SELECT</span>
                                        </th>
                                    )}
                                    {columns.map((column) => (
                                        <th key={column.key} scope="col" className={cellClass(column)} aria-sort={ariaSortFor(column)}>
                                            {column.header || column.label || column.key}
                                        </th>
                                    ))}
                                    {actions && <th scope="col" className="app-data-table__actions-head">ACTIONS</th>}
                                    {hasExpansionColumn && (
                                        <th scope="col" className="app-data-table__expand-head">
                                            {expandIconOnly ? <span className="sr-only">Details</span> : 'DETAIL'}
                                        </th>
                                    )}
                                </tr>
                            </thead>
                            <tbody>
                                {rows.length === 0 ? (
                                    <tr>
                                        <td colSpan={totalColumns} className="app-data-table__empty-cell">
                                            <div className="app-data-table__empty">
                                                <strong>{emptyTitle}</strong>
                                                <span>{emptyMessage}</span>
                                                {emptyAction}
                                            </div>
                                        </td>
                                    </tr>
                                ) : rows.map((row, index) => {
                                    const id = getRowId(row, index);
                                    const selectable = isRowSelectable(row, index);
                                    const isSelected = selectedIds.has(id);
                                    const expandable = isRowExpandable(row, index);
                                    const isExpanded = expandable && expandedIds.has(id);
                                    return (
                                        <Fragment key={id}>
                                            <tr className={[
                                                isSelected ? 'is-selected' : '',
                                                isExpanded ? 'is-expanded' : '',
                                            ].filter(Boolean).join(' ')}>
                                                {hasSelection && (
                                                    <td className="app-data-table__selection">
                                                        <AppCheckbox
                                                            checked={isSelected}
                                                            disabled={!selectable}
                                                            onChange={(checked) => toggleRow(row, index, checked)}
                                                            aria-label={selectionLabel(row, index)}
                                                        />
                                                    </td>
                                                )}
                                                {columns.map((column) => (
                                                    <td key={column.key} className={cellClass(column)}>
                                                        {renderCell(column, row)}
                                                    </td>
                                                ))}
                                                {actions && (
                                                    <td className="app-data-table__actions">
                                                        <div className="app-data-table__action-group">
                                                            {actions(row)}
                                                            {expansionInActions && expansionButton(row, index, id, isExpanded, expandable)}
                                                        </div>
                                                    </td>
                                                )}
                                                {hasExpansionColumn && (
                                                    <td className="app-data-table__expand-cell">
                                                        {expansionButton(row, index, id, isExpanded, expandable)}
                                                    </td>
                                                )}
                                            </tr>
                                            {isExpanded && !compactTableView && (
                                                <tr className="app-data-table__expanded-row">
                                                    <td colSpan={totalColumns}>
                                                        <div
                                                            className="app-data-table__expanded-content"
                                                            id={expansionPanelId(id)}
                                                            role="region"
                                                            aria-label={`${expansionName(row, true)} details`}
                                                        >
                                                            {renderExpandedRow(row, index)}
                                                        </div>
                                                    </td>
                                                </tr>
                                            )}
                                        </Fragment>
                                    );
                                })}
                            </tbody>
                            {summary && (
                                <tfoot>
                                    <tr className="app-data-table__summary-row" title={summary.title || undefined}>
                                        {hasSelection && <td className="app-data-table__selection" />}
                                        {columns.map((column, index) => (index === 0 ? (
                                            <th key={column.key} scope="row">
                                                {summaryCells[column.key] ?? summary.label}
                                            </th>
                                        ) : (
                                            <td key={column.key} className={cellClass(column)}>
                                                {summaryCells[column.key] ?? null}
                                            </td>
                                        )))}
                                        {actions && <td className="app-data-table__actions" />}
                                        {hasExpansionColumn && <td className="app-data-table__expand-cell" />}
                                    </tr>
                                </tfoot>
                            )}
                        </table>
                    )}
                </div>}

                {compactTableView && <div className="app-data-table__mobile">
                    {loading ? (
                        Array.from({ length: minRows }).map((_, index) => (
                            <div className="mobile-data-card app-data-table__mobile-skeleton" key={index} aria-hidden>
                                <span />
                                <span />
                                <span />
                            </div>
                        ))
                    ) : rows.length === 0 ? (
                        <div className="app-data-table__empty">
                            <strong>{emptyTitle}</strong>
                            <span>{emptyMessage}</span>
                            {emptyAction}
                        </div>
                    ) : rows.map((row, index) => {
                        const id = getRowId(row, index);
                        const selectable = isRowSelectable(row, index);
                        const expandable = hasExpansion && isRowExpandable(row, index);
                        const isExpanded = expandable && expandedIds.has(id);
                        const renderedCard = mobileCard?.(row);
                        const card = (isValidElement(renderedCard) ? renderedCard.props : renderedCard) || {
                            title: renderCell(columns[0], row),
                            meta: columns[1] ? renderCell(columns[1], row) : null,
                            fields: columns.slice(2, 6).map((column) => ({
                                key: column.key,
                                label: column.header || column.label,
                                value: renderCell(column, row),
                            })),
                        };
                        const rowActions = actions ? actions(row) : card.actions;
                        /* A card element passed whole keeps the footer toggle. */
                        const headExpand = expandInHead && !isValidElement(renderedCard);
                        const footExpand = expandable && !headExpand;
                        const cardActions = (rowActions || footExpand) ? (
                            <>
                                {rowActions}
                                {footExpand && expansionButton(row, index, id, isExpanded, expandable)}
                            </>
                        ) : null;
                        const sharedCardProps = {
                            selected: selectedIds.has(id),
                            selectable: hasSelection,
                            selectionDisabled: !selectable,
                            onSelect: (checked) => toggleRow(row, index, checked),
                            selectionLabel: selectionLabel(row, index),
                            actions: cardActions,
                            /* 'head': the toggle joins the title row, top-right. */
                            ...(headExpand ? {
                                title: (
                                    <span className="app-data-table__mobile-head">
                                        <span className="app-data-table__mobile-head-title">{card.title}</span>
                                        {expandable && headExpansionButton(row, index, id, isExpanded)}
                                    </span>
                                ),
                            } : {}),
                        };
                        return (
                            <div
                                className={`app-data-table__mobile-record${isExpanded ? ' is-expanded' : ''}${headExpand ? ' has-head-expand' : ''}`}
                                key={id}
                            >
                                {isValidElement(renderedCard)
                                    ? cloneElement(renderedCard, sharedCardProps)
                                    : <MobileDataCard {...card} {...sharedCardProps} />}
                                {isExpanded && compactTableView && (
                                    <div
                                        className="app-data-table__expanded-content app-data-table__expanded-content--mobile"
                                        id={expansionPanelId(id)}
                                        role="region"
                                        aria-label={`${expansionName(row, true)} details`}
                                    >
                                        {renderExpandedRow(row, index)}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                    {summaryCard && (
                        <div className="app-data-table__mobile-summary" role="group" aria-label={summaryLabel}>
                            <MobileDataCard className="app-data-table__summary-card"
                                title={summaryCard.title} meta={summaryCard.meta} fields={summaryCard.fields || []} />
                        </div>
                    )}
                </div>}
            </div>

            {paginationFooter}
        </section>
    );
};

export default AppDataTable;
