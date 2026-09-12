import { TableSkeleton } from './TableSkeleton.jsx';
import { useInitialPageLoad } from '../../context/PageLoadingContext.jsx';
import { AppButton } from '../shared/AppButton.jsx';

/**
 * Stable-height wrapper for paginated tables.
 * - First load: skeleton inside .table-wrap.is-busy
 * - Refetch / page change: previous rows stay visible, dimmed + spinner overlay
 */
export const AsyncTableRegion = ({
    busy = false,
    ready = false,
    error = null,
    onRetry,
    retryLabel = 'Try again',
    errorTitle = 'Could Not Load Records',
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
    /* A failed read used to leave busy=false and ready=false, which rendered an
       EMPTY .table-wrap box: no skeleton, no message, no retry, and the `empty`
       slot was gated on `ready` so it never showed either. Surface the failure
       inside the same wrapper instead, matching AppDataTable's error state. */
    const failed = Boolean(error) && !ready;
    useInitialPageLoad(busy && !ready && !failed, 'region');
    const showSkeleton = busy && !ready && !failed;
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
        busy && !failed ? 'is-busy' : '',
        failed ? 'is-error' : '',
        className,
    ].filter(Boolean).join(' ');

    return (
        <>
            {meta}
            <div className={wrapClass} aria-busy={(busy && !failed) || undefined}>
                {showSkeleton && (
                    <TableSkeleton
                        columns={skeletonColumns}
                        rows={skeletonRows}
                        headers={skeletonHeaders}
                        className={tableClassName}
                    />
                )}
                {failed && (
                    <div className="app-table-state" role="alert">
                        <div>
                            <h3>{errorTitle}</h3>
                            <p>
                                {typeof error === 'string'
                                    ? error
                                    : 'Try again, or contact your administrator if this continues.'}
                            </p>
                        </div>
                        {onRetry && (
                            <AppButton variant="secondary" size="sm" onClick={onRetry}>
                                {retryLabel}
                            </AppButton>
                        )}
                    </div>
                )}
                {tableBody()}
            </div>
            {showTable && footer}
            {!busy && ready && empty}
        </>
    );
};

export default AsyncTableRegion;
