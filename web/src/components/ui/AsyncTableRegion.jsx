import { TableSkeleton } from './TableSkeleton.jsx';

/**
 * Stable-height wrapper for paginated tables.
 * - First load: skeleton inside .table-wrap.is-busy
 * - Refetch / page change: previous rows stay visible, dimmed + spinner overlay
 */
export const AsyncTableRegion = ({
    busy = false,
    ready = false,
    skeletonColumns = 5,
    skeletonRows = 8,
    skeletonHeaders = null,
    tableClassName = 'data-table',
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
        'table-wrap',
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
