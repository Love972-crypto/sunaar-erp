import { Fragment, useEffect, useId, useMemo, useState } from 'react';
import { DataTable } from '../ui/DataTable.jsx';
import { TableSkeleton } from '../ui/TableSkeleton.jsx';
import { IconExpand } from '../ui/Icons.jsx';
import { AppButton } from './AppButton.jsx';
import { MobileDataCard } from './MobileDataCard.jsx';
import { AppPagination } from './AppPagination.jsx';
import { useInitialPageLoad } from '../../context/PageLoadingContext.jsx';

const selectedSetFrom = (selected) => {
    if (selected instanceof Set) return selected;
    if (Array.isArray(selected)) return new Set(selected);
    return new Set();
};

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
    mobileCard,
    expanded,
    defaultExpanded = [],
    onExpandedChange,
    renderExpandedRow,
    isRowExpandable = () => true,
    expandLabel = 'profile',
    pagination,
    minRows = 5,
    className = '',
    ...legacyTableProps
}) => {
    useInitialPageLoad(loading && !error && rows.length === 0, 'region');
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
    const totalColumns = columns.length + (hasSelection ? 1 : 0) + (actions ? 1 : 0) + (hasExpansion ? 1 : 0);
    const rootClass = [
        'app-data-table',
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
    const paginationFooter = paginationProps ? (
        <AppPagination
            {...paginationProps}
            attached
            ariaControls={paginationControls}
            loading={paginationLoading}
        />
    ) : null;
    const legacyPaginationProps = paginationProps ? {
        page: paginationProps.page ?? paginationProps.currentPage ?? legacyTableProps.page,
        pages: paginationProps.pageCount ?? paginationProps.totalPages ?? legacyTableProps.pages,
        total: paginationProps.totalRecords ?? paginationProps.totalItems ?? legacyTableProps.total,
        onPage: paginationProps.onChange ?? paginationProps.onPageChange ?? legacyTableProps.onPage,
    } : {};

    const expansionPanelId = (id) => (
        `app-data-table-${generatedExpansionId}-detail-${String(id).replace(/[^a-zA-Z0-9_-]/g, '-')}`
    );

    const expansionName = (row, isExpanded) => {
        const value = typeof expandLabel === 'function'
            ? expandLabel(row, isExpanded)
            : expandLabel;
        return String(value || 'details');
    };

    const expansionButton = (row, index, id, isExpanded, expandable) => (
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
                        <h3>Could Not Load Records</h3>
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

    return (
        <section className={rootClass} aria-busy={paginationLoading || undefined}>
            <div
                className="app-data-table__content"
                id={paginationProps && !suppliedPaginationControls ? paginationControls : undefined}
            >
                <div className="app-data-table__desktop">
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
                                            {showSelectAll && (
                                                <input
                                                    type="checkbox"
                                                    checked={allSelected}
                                                    ref={(node) => { if (node) node.indeterminate = !allSelected && someSelected; }}
                                                    onChange={(event) => toggleAll(event.target.checked)}
                                                    aria-label="Select all eligible records on this page"
                                                />
                                            )}
                                            <span className="sr-only">SELECT</span>
                                        </th>
                                    )}
                                    {columns.map((column) => (
                                        <th key={column.key} scope="col" className={column.align === 'right' ? 'is-number' : ''}>
                                            {column.header || column.label || column.key}
                                        </th>
                                    ))}
                                    {actions && <th scope="col" className="app-data-table__actions-head">ACTIONS</th>}
                                    {hasExpansion && <th scope="col" className="app-data-table__expand-head">DETAIL</th>}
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
                                                        <input
                                                            type="checkbox"
                                                            checked={isSelected}
                                                            disabled={!selectable}
                                                            onChange={(event) => toggleRow(row, index, event.target.checked)}
                                                            aria-label={`Select ${row.tagId || row.name || 'record'}`}
                                                        />
                                                    </td>
                                                )}
                                                {columns.map((column) => (
                                                    <td key={column.key} className={column.align === 'right' ? 'is-number' : ''}>
                                                        {renderCell(column, row)}
                                                    </td>
                                                ))}
                                                {actions && (
                                                    <td className="app-data-table__actions">
                                                        <div className="app-data-table__action-group">{actions(row)}</div>
                                                    </td>
                                                )}
                                                {hasExpansion && (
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
                        </table>
                    )}
                </div>

                <div className="app-data-table__mobile">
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
                        const card = mobileCard?.(row) || {
                            title: renderCell(columns[0], row),
                            meta: columns[1] ? renderCell(columns[1], row) : null,
                            fields: columns.slice(2, 6).map((column) => ({
                                key: column.key,
                                label: column.header || column.label,
                                value: renderCell(column, row),
                            })),
                        };
                        const rowActions = actions ? actions(row) : card.actions;
                        const cardActions = (rowActions || expandable) ? (
                            <>
                                {rowActions}
                                {expandable && expansionButton(row, index, id, isExpanded, expandable)}
                            </>
                        ) : null;
                        return (
                            <div
                                className={`app-data-table__mobile-record${isExpanded ? ' is-expanded' : ''}`}
                                key={id}
                            >
                                <MobileDataCard
                                    {...card}
                                    selected={selectedIds.has(id)}
                                    selectable={hasSelection}
                                    selectionDisabled={!selectable}
                                    onSelect={(checked) => toggleRow(row, index, checked)}
                                    selectionLabel={`Select ${row.tagId || row.name || 'record'}`}
                                    actions={cardActions}
                                />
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
                </div>
            </div>

            {paginationFooter}
        </section>
    );
};

export default AppDataTable;
