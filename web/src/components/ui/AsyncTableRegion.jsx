import { TableSkeleton } from './TableSkeleton.jsx';
import '../shared/AppDataTable.css';

/**
 * Stable-height wrapper for paginated tables.
 * - First load: skeleton inside .app-data-table.is-busy
 * - Refetch / page change: previous rows stay visible, dimmed + spinner overlay
 *
 * The skin is the Pearl one (.app-data-table / .app-data-table__table), the same
 * as AppDataTable and TableSkeleton. It used to default to the legacy cream
 * .table-wrap / .data-table generation, whose rules D-tokens-15 stripped of all
 * paint: a future caller would have rendered an unstyled table
 * (DESIGN-R3-G2-FU8). No page imports this wrapper today — a new table should
 * be an AppDataTable — but if one ever does, it inherits the live skin.
 */
export const AsyncTableRegion = ({
    busy = false,
    ready = false,
    skeletonColumns = 5,
    skeletonRows = 8,
    skeletonHeaders = null,
    tableClassName = 'app-data-table__table',
    className = '',
    meta = null,
    footer = null,
    empty = null,
    /** Lazy table body — must be a function so `data.rows` is not read before `ready`. */
    renderTable,
    children,
}) => {
    const showSkeleton = busy && !ready;
    const showTable = ready;

    const tableBody = () => {
        if (!showTable) return null;
        if (typeof renderTable === 'function') return renderTable();
        if (typeof children === 'function') return children();
        return children;
    };

    const wrapClass = [
        'app-data-table',
        'async-table-region',
        busy ? 'is-busy' : '',
        className,
    ].filter(Boolean).join(' ');

    return (
        <>
            {meta}
            <div className={wrapClass} aria-busy={busy || undefined}>
                {showSkeleton && (
                    <TableSkeleton
                        columns={skeletonColumns}
                        rows={skeletonRows}
                        headers={skeletonHeaders}
                        className={tableClassName}
                    />
                )}
                {tableBody()}
            </div>
            {showTable && footer}
            {!busy && ready && empty}
        </>
    );
};

export default AsyncTableRegion;
