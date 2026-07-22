import './section-card.css';
import { AppPagination } from './AppPagination.jsx';

const numberFormatter = new Intl.NumberFormat('en-IN');

/* Pager keeps the compact Prev / page / Next contract for endpoints that do
 * not expose an exact total. When total is provided, it delegates to the
 * canonical screenshot-style pagination footer. */
export const Pager = ({
    page,
    pages,
    total,
    onPage,
    busy = false,
    loading = false,
    className = '',
    ariaControls,
    'aria-controls': ariaControlsProp,
    attached = false,
}) => {
    const numericTotal = Number(total);
    const hasNumericTotal = typeof total === 'number'
        || (typeof total === 'string' && total.trim() !== '');
    const hasExactTotal = hasNumericTotal
        && Number.isFinite(numericTotal)
        && numericTotal >= 0;
    const isBusy = busy || loading;
    const cannotChange = isBusy || typeof onPage !== 'function';
    const controls = ariaControls ?? ariaControlsProp;

    if (hasExactTotal) {
        return (
            <AppPagination
                page={page}
                pageCount={pages}
                totalRecords={numericTotal}
                onChange={onPage}
                loading={isBusy}
                className={className}
                ariaControls={controls}
                attached={attached}
            />
        );
    }

    if (!pages || pages <= 1) return null;

    return (
        <div
            className={['sov-pager', className].filter(Boolean).join(' ')}
            role="navigation"
            aria-label="Pagination"
            aria-busy={isBusy || undefined}
        >
            <button
                type="button"
                className="sov-pager__btn"
                disabled={cannotChange || page <= 1}
                onClick={() => onPage(page - 1)}
                aria-controls={controls}
            >
                Prev
            </button>
            <span className="sov-pager__info" aria-live="polite" aria-atomic="true">
                {numberFormatter.format(page)} / {numberFormatter.format(pages)}
            </span>
            <button
                type="button"
                className="sov-pager__btn"
                disabled={cannotChange || page >= pages}
                onClick={() => onPage(page + 1)}
                aria-controls={controls}
            >
                Next
            </button>
        </div>
    );
};

export default Pager;
