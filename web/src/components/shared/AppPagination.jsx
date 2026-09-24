import { IconChevR } from '../ui/Icons.jsx';

const numberFormatter = new Intl.NumberFormat('en-IN');

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

const toWholeNumber = (value, fallback) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback;
};

const formatNumber = (value) => numberFormatter.format(value);

/**
 * Canonical Sunaar pagination footer. Attached presentation is the default;
 * pass attached={false} only for a deliberate non-operational standalone use.
 *
 * Preferred props are page, pageCount, totalRecords, onChange, and loading.
 * The currentPage, totalPages, totalItems, onPageChange, and busy aliases keep
 * existing list pages compatible while they migrate to the shared contract.
 *
 * unknown — the counts are not known (the list is still loading or failed to
 * load). The footer reads "Total pages: Not available | Records: Not available"
 * and "Page Not available", and every page button is disabled, so a missing
 * count is never shown as 0. A list that loaded with no records keeps its
 * real 0.
 */
export const AppPagination = (props) => {
    const unknown = Boolean(props.unknown);
    const records = unknown ? 0 : Math.max(0, toWholeNumber(props.totalRecords ?? props.totalItems, 0));
    const pages = records === 0
        ? 0
        : Math.max(1, toWholeNumber(props.pageCount ?? props.totalPages, 1));
    const requestedPage = toWholeNumber(props.page ?? props.currentPage, 1);
    const current = records === 0 ? 0 : clamp(requestedPage, 1, pages);
    /* Missing count → bare "Not available" (never an em dash, never 0). */
    const shown = (value) => (unknown ? 'Not available' : formatNumber(value));
    const onChange = typeof props.onChange === 'function'
        ? props.onChange
        : props.onPageChange;
    const loading = Boolean(props.loading || props.busy || props.disabled);
    const controls = props.ariaControls ?? props['aria-controls'];
    const navLabel = props.ariaLabel ?? props['aria-label'] ?? 'Pagination';
    const classNames = String(props.className || '').split(/\s+/).filter(Boolean);
    const attached = !(
        props.attached === false
        || props.isAttached === false
        || props.standalone
        || props.placement === 'standalone'
        || classNames.includes('is-standalone')
    );
    const rootClassName = [
        'app-pagination',
        attached ? 'is-attached' : '',
        ...classNames.filter((name) => name !== 'app-pagination' && name !== 'is-attached'),
    ].filter(Boolean).join(' ');
    const cannotChange = unknown || records === 0 || loading || typeof onChange !== 'function';
    const isFirst = current <= 1;
    const isLast = current >= pages;

    const goTo = (nextPage) => {
        if (cannotChange) return;
        const target = clamp(toWholeNumber(nextPage, current), 1, pages);
        if (target !== current) onChange(target);
    };

    const buttonProps = {
        type: 'button',
        'aria-controls': controls,
    };

    return (
        <nav
            className={rootClassName}
            aria-label={navLabel}
            aria-controls={controls}
            aria-busy={loading || undefined}
            data-count-unknown={unknown || undefined}
        >
            <span className="app-pagination__summary">
                Total pages: <strong>{shown(pages)}</strong>
                <span className="app-pagination__summary-separator" aria-hidden="true">|</span>
                Records: <strong>{shown(records)}</strong>
                {unknown && <span className="sr-only"> (not known yet)</span>}
            </span>

            <div className="app-pagination__cluster">
                <button
                    {...buttonProps}
                    className="app-pagination__btn app-pagination__edge app-pagination__btn--edge"
                    onClick={() => goTo(1)}
                    disabled={cannotChange || isFirst}
                    aria-label="First page"
                    title="First page"
                >
                    <span className="app-pagination__edge-mark" aria-hidden="true" />
                    <IconChevR className="app-pagination__chev app-pagination__chev--prev" />
                </button>

                <button
                    {...buttonProps}
                    className="app-pagination__btn"
                    onClick={() => goTo(current - 1)}
                    disabled={cannotChange || isFirst}
                    aria-label="Previous page"
                    title="Previous page"
                >
                    <IconChevR className="app-pagination__chev app-pagination__chev--prev" />
                </button>

                <span
                    className="app-pagination__page-status"
                    aria-current="page"
                    aria-live="polite"
                    aria-atomic="true"
                >
                    <span aria-hidden="true">Page {shown(current)}</span>
                    <span className="sr-only">
                        {unknown ? 'Page not known yet' : `Page ${formatNumber(current)} of ${formatNumber(pages)}`}
                    </span>
                </span>

                <button
                    {...buttonProps}
                    className="app-pagination__btn"
                    onClick={() => goTo(current + 1)}
                    disabled={cannotChange || isLast}
                    aria-label="Next page"
                    title="Next page"
                >
                    <IconChevR className="app-pagination__chev" />
                </button>

                <button
                    {...buttonProps}
                    className="app-pagination__btn app-pagination__edge app-pagination__btn--edge"
                    onClick={() => goTo(pages)}
                    disabled={cannotChange || isLast}
                    aria-label="Last page"
                    title="Last page"
                >
                    <IconChevR className="app-pagination__chev" />
                    <span className="app-pagination__edge-mark" aria-hidden="true" />
                </button>
            </div>
        </nav>
    );
};

export default AppPagination;
