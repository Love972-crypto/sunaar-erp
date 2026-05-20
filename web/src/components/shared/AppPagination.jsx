import { useMemo } from 'react';
import { IconChevR } from '../ui/Icons.jsx';
import { AppDropdown } from './AppDropdown.jsx';

/* ─── AppPagination ─────────────────────────────────────────────────
 * Self-contained, premium pagination control. Renders three regions:
 *   - Range summary       "1–20 of 247"
 *   - Page navigation     ‹‹ ‹ 1 … 5 [6] 7 … 12 › ››   (ellipsis logic)
 *   - Rows-per-page       "Rows ▾ [20]"
 *
 * Responsive: on viewports < 720px the numbered buttons + edge arrows
 * collapse to a compact "6 / 12" summary with prev/next only, so the
 * control stays thumb-reachable. */

const clamp = (n, min, max) => Math.min(Math.max(n, min), max);

/* Build the visible page items list with ellipsis placeholders. */
const buildPageItems = (current, total) => {
    if (total <= 7) {
        return Array.from({ length: total }, (_, i) => i + 1);
    }
    if (current <= 4) {
        return [1, 2, 3, 4, 5, 'gap-end', total];
    }
    if (current >= total - 3) {
        return [1, 'gap-start', total - 4, total - 3, total - 2, total - 1, total];
    }
    return [1, 'gap-start', current - 1, current, current + 1, 'gap-end', total];
};

export const AppPagination = ({
    currentPage = 1,
    totalPages = 1,
    totalItems = 0,
    pageSize = 20,
    onPageChange,
    onPageSizeChange,
    pageSizeOptions = [20, 50, 100],
    showRange = true,
    showRowsPerPage = true,
    className = '',
}) => {
    const total = Math.max(0, Math.trunc(Number(totalItems) || 0));
    const pages = Math.max(1, Math.trunc(Number(totalPages) || 1));
    const size  = Math.max(1, Math.trunc(Number(pageSize) || 20));
    const current = clamp(Math.trunc(Number(currentPage) || 1), 1, pages);

    const pageItems = useMemo(() => buildPageItems(current, pages), [current, pages]);
    const start = total === 0 ? 0 : (current - 1) * size + 1;
    const end   = Math.min(current * size, total);

    const goto = (n) => {
        const target = clamp(Math.trunc(Number(n) || 1), 1, pages);
        if (target !== current) onPageChange?.(target);
    };

    const isFirst = current === 1;
    const isLast  = current === pages;

    if (total === 0 && !showRowsPerPage) return null;

    return (
        <nav
            className={['app-pagination', className].filter(Boolean).join(' ')}
            aria-label="Pagination"
        >
            {showRange && (
                <span className="app-pagination__range" aria-live="polite">
                    {total === 0 ? (
                        <span>No results</span>
                    ) : (
                        <>
                            <strong>{start.toLocaleString('en-IN')}</strong>
                            {start !== end && (
                                <>
                                    <span className="app-pagination__range-dash">–</span>
                                    <strong>{end.toLocaleString('en-IN')}</strong>
                                </>
                            )}
                            <span className="app-pagination__range-of"> of </span>
                            <strong>{total.toLocaleString('en-IN')}</strong>
                        </>
                    )}
                </span>
            )}

            <div className="app-pagination__cluster">
                <button
                    type="button"
                    className="app-pagination__btn app-pagination__edge"
                    onClick={() => goto(1)}
                    disabled={isFirst}
                    aria-label="First page"
                    title="First page"
                >
                    <IconChevR size={11} className="app-pagination__chev app-pagination__chev--prev" />
                    <IconChevR size={11} className="app-pagination__chev app-pagination__chev--prev" />
                </button>
                <button
                    type="button"
                    className="app-pagination__btn"
                    onClick={() => goto(current - 1)}
                    disabled={isFirst}
                    aria-label="Previous page"
                    title="Previous page"
                >
                    <IconChevR size={13} className="app-pagination__chev app-pagination__chev--prev" />
                </button>

                <ol className="app-pagination__pages">
                    {pageItems.map((item, i) => {
                        if (item === 'gap-start' || item === 'gap-end') {
                            return (
                                <li key={`gap-${i}`} className="app-pagination__ellipsis" aria-hidden>
                                    …
                                </li>
                            );
                        }
                        const isCurrent = item === current;
                        return (
                            <li key={item}>
                                <button
                                    type="button"
                                    className={`app-pagination__page${isCurrent ? ' is-current' : ''}`}
                                    onClick={() => goto(item)}
                                    aria-current={isCurrent ? 'page' : undefined}
                                    aria-label={isCurrent ? `Page ${item}, current page` : `Go to page ${item}`}
                                >
                                    {item}
                                </button>
                            </li>
                        );
                    })}
                </ol>

                {/* Compact summary — visible only on mobile via CSS. */}
                <span className="app-pagination__compact" aria-hidden>
                    <strong>{current}</strong>
                    <span className="app-pagination__compact-sep">/</span>
                    <span>{pages}</span>
                </span>

                <button
                    type="button"
                    className="app-pagination__btn"
                    onClick={() => goto(current + 1)}
                    disabled={isLast}
                    aria-label="Next page"
                    title="Next page"
                >
                    <IconChevR size={13} />
                </button>
                <button
                    type="button"
                    className="app-pagination__btn app-pagination__edge"
                    onClick={() => goto(pages)}
                    disabled={isLast}
                    aria-label="Last page"
                    title="Last page"
                >
                    <IconChevR size={11} />
                    <IconChevR size={11} />
                </button>
            </div>

            {showRowsPerPage && onPageSizeChange && (
                <div className="app-pagination__size">
                    <span className="app-pagination__size-label">Rows</span>
                    <AppDropdown
                        className="app-pagination__dropdown"
                        value={size}
                        onChange={(value) => onPageSizeChange?.(Number(value))}
                        options={pageSizeOptions.map((n) => ({ value: n, label: String(n) }))}
                        placeholder={String(size)}
                        allowClear={false}
                        searchable={false}
                    />
                </div>
            )}
        </nav>
    );
};

export default AppPagination;
