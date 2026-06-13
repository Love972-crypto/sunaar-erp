/** Skeleton rows for bar-list / scorecard sections. */
export const BarListSkeleton = ({ rows = 8 }) => (
    <div className="bar-list bar-list-skeleton" aria-hidden="true">
        {Array.from({ length: rows }).map((_, i) => (
            <div key={i} className="bar-row-skeleton">
                <span className="sk-cell sk-bar-label" />
                <span className="sk-cell sk-bar-track" />
            </div>
        ))}
    </div>
);

/** Skeleton cards for daily showroom mix (mobile-first layout). */
export const CardGridSkeleton = ({ cards = 6 }) => (
    <div className="sales-daily-cards sales-daily-cards-skeleton" aria-hidden="true">
        {Array.from({ length: cards }).map((_, i) => (
            <article key={i} className="sales-daily-card sk-card">
                <span className="sk-cell sk-card-title" />
                <span className="sk-cell sk-card-value" />
                <span className="sk-cell sk-card-bar" />
            </article>
        ))}
    </div>
);

/**
 * Non-table async blocks (bar lists, card grids, norms panels).
 * Same rules as AsyncTableRegion: skeleton on first load, dim overlay on refetch.
 */
export const AsyncContentRegion = ({
    busy = false,
    ready = false,
    minHeight = 280,
    className = '',
    skeleton = null,
    children,
}) => {
    /* Shell whenever content ISN'T ready — gating on `busy` too leaves a
       blank first paint (busy is still false before the load effect runs). */
    const shell = !ready;
    const wrapClass = [
        'async-content-region',
        busy && ready ? 'is-busy' : '',
        shell ? 'is-loading-shell' : '',
        className,
    ].filter(Boolean).join(' ');

    return (
        <div
            className={wrapClass}
            style={shell ? { minHeight } : undefined}
            aria-busy={busy || undefined}
        >
            {shell && (skeleton || <div className="content-skeleton-block" />)}
            {ready && children}
        </div>
    );
};

export default AsyncContentRegion;
