import { useMemo } from 'react';
import { IconChevD, IconChevR } from './Icons.jsx';

const fmt = (n) => Number(n || 0).toLocaleString('en-IN');
const clamp = (n, min, max) => Math.min(Math.max(n, min), max);

const Arrow = ({ dir }) => {
    const rotation = dir === 'left' ? 180 : 0;
    return <IconChevR size={14} style={{ transform: `rotate(${rotation}deg)` }} />;
};

const EdgeArrow = ({ dir }) => (
    <span className={`pg-edge-icon is-${dir}`} aria-hidden>
        <Arrow dir={dir} />
        <Arrow dir={dir} />
    </span>
);

const pageItemsFor = (current, total) => {
    if (total <= 3) return Array.from({ length: total }, (_, i) => i + 1);
    if (current <= 3) return [1, 2, 3, 'gap-end', total];
    if (current === 4) return [1, 2, 3, 4, 'gap-end', total];
    if (current >= total - 2) return [1, 'gap-start', total - 2, total - 1, total];
    if (current === total - 3) return [1, 'gap-start', total - 3, total - 2, total - 1, total];
    return [1, 'gap-start', current - 1, current, current + 1, 'gap-end', total];
};

export const Pagination = ({
    page = 1,
    pages = 1,
    total = 0,
    perPage = 20,
    onPage,
    onPerPage,
    pageSizeOptions = [20, 50, 100],
}) => {
    const safePages = Math.max(1, Math.trunc(Number(pages) || 1));
    const safeTotal = Math.max(0, Math.trunc(Number(total) || 0));
    const safePerPage = Math.max(1, Math.trunc(Number(perPage) || 20));
    const current = clamp(Math.trunc(Number(page) || 1), 1, safePages);

    const range = useMemo(() => {
        if (!safeTotal) return { start: 0, end: 0 };
        return {
            start: (current - 1) * safePerPage + 1,
            end: Math.min(current * safePerPage, safeTotal),
        };
    }, [current, safePerPage, safeTotal]);

    const pageItems = useMemo(
        () => pageItemsFor(current, safePages),
        [current, safePages],
    );

    const go = (next) => {
        const target = clamp(Math.trunc(Number(next) || 1), 1, safePages);
        if (target !== current) onPage?.(target);
    };

    const changePerPage = (e) => {
        const next = Math.trunc(Number(e.target.value) || safePerPage);
        if (next !== safePerPage) onPerPage?.(next);
    };

    const disabled = !safeTotal || safePages <= 1;
    const canChangeSize = typeof onPerPage === 'function';
    const sizeOptions = Array.from(new Set(
        [...pageSizeOptions, safePerPage].map((n) => Math.trunc(Number(n) || 0)).filter(Boolean),
    )).sort((a, b) => a - b);

    return (
        <nav className="pager" aria-label="Pagination">
            <span className="pager-meta">
                {safeTotal
                    ? <>Showing <b>{fmt(range.start)}</b> to <b>{fmt(range.end)}</b> of <b>{fmt(safeTotal)}</b> Results</>
                    : 'No records'}
            </span>

            {!!safeTotal && (
                <>
                    <div className="pager-desktop">
                        {canChangeSize && (
                            <label className="pager-size-control">
                                <select value={safePerPage} onChange={changePerPage} aria-label="Rows per page">
                                    {sizeOptions.map((n) => (
                                        <option key={n} value={n}>{fmt(n)} / Page</option>
                                    ))}
                                </select>
                                <IconChevD size={12} />
                            </label>
                        )}
                        <button
                            type="button"
                            className="pg-btn pg-edge"
                            disabled={current <= 1 || disabled}
                            onClick={() => go(1)}
                            aria-label="First page"
                        >
                            <EdgeArrow dir="left" />
                        </button>
                        <button
                            type="button"
                            className="pg-btn pg-nav"
                            disabled={current <= 1 || disabled}
                            onClick={() => go(current - 1)}
                            aria-label="Previous page"
                        >
                            <Arrow dir="left" />
                        </button>
                        <span className="pg-pages">
                            {pageItems.map((item) => (
                                typeof item === 'number' ? (
                                    <button
                                        key={item}
                                        type="button"
                                        className={`pg-btn pg-page ${item === current ? 'is-active' : ''}`}
                                        onClick={() => go(item)}
                                        aria-current={item === current ? 'page' : undefined}
                                    >
                                        {fmt(item)}
                                    </button>
                                ) : (
                                    <span key={item} className="pg-gap" aria-hidden>...</span>
                                )
                            ))}
                        </span>
                        <button
                            type="button"
                            className="pg-btn pg-nav"
                            disabled={current >= safePages || disabled}
                            onClick={() => go(current + 1)}
                            aria-label="Next page"
                        >
                            <Arrow dir="right" />
                        </button>
                        <button
                            type="button"
                            className="pg-btn pg-edge"
                            disabled={current >= safePages || disabled}
                            onClick={() => go(safePages)}
                            aria-label="Last page"
                        >
                            <EdgeArrow dir="right" />
                        </button>
                    </div>

                    <div className="pager-mobile">
                        {canChangeSize && (
                            <label className="pager-size-control pager-size-mobile-control">
                                <select value={safePerPage} onChange={changePerPage} aria-label="Rows per page">
                                    {sizeOptions.map((n) => (
                                        <option key={n} value={n}>{fmt(n)} / Page</option>
                                    ))}
                                </select>
                                <IconChevD size={12} />
                            </label>
                        )}
                        <div className="pager-mobile-nav">
                            <button
                                type="button"
                                className="pg-btn pg-mobile-arrow"
                                disabled={current <= 1 || disabled}
                                onClick={() => go(1)}
                                aria-label="First page"
                            >
                                <EdgeArrow dir="left" />
                            </button>
                            <button
                                type="button"
                                className="pg-btn pg-mobile-arrow"
                                disabled={current <= 1 || disabled}
                                onClick={() => go(current - 1)}
                                aria-label="Previous page"
                            >
                                <Arrow dir="left" />
                            </button>
                            <span className="pg-mobile-count" aria-label={`Page ${current} of ${safePages}`}>
                                <strong>{fmt(current)}</strong>
                                <span>/ {fmt(safePages)}</span>
                            </span>
                            <button
                                type="button"
                                className="pg-btn pg-mobile-arrow"
                                disabled={current >= safePages || disabled}
                                onClick={() => go(current + 1)}
                                aria-label="Next page"
                            >
                                <Arrow dir="right" />
                            </button>
                            <button
                                type="button"
                                className="pg-btn pg-mobile-arrow"
                                disabled={current >= safePages || disabled}
                                onClick={() => go(safePages)}
                                aria-label="Last page"
                            >
                                <EdgeArrow dir="right" />
                            </button>
                        </div>
                    </div>
                </>
            )}
        </nav>
    );
};

export default Pagination;
