import { useInitialPageLoad } from '../../context/PageLoadingContext.jsx';
import { AppButton } from '../shared/AppButton.jsx';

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
 *
 * `error` + `onRetry` are optional and additive. Before they existed a failed
 * request left `ready` false forever, so this region showed its skeleton
 * indefinitely with no message and no way out — the "infinite spinner" that
 * STATE_PATTERNS.md forbids. When `error` is set the region renders a
 * blame-free message and a Retry action *inside the same container*, and it
 * stops reporting itself as pending so the route's initial-load gate settles.
 */
export const AsyncContentRegion = ({
    busy = false,
    ready = false,
    error = null,
    onRetry,
    retryLabel = 'Try again',
    errorTitle = 'Could not load this section',
    minHeight = 280,
    className = '',
    skeleton = null,
    children,
}) => {
    const failed = Boolean(error) && !ready;
    // A failed read is settled, not pending — never hold the page gate open.
    useInitialPageLoad(busy && !ready && !failed, 'region');
    /* Shell whenever content ISN'T ready — gating on `busy` too leaves a
       blank first paint (busy is still false before the load effect runs). */
    const shell = !ready && !failed;
    const wrapClass = [
        'async-content-region',
        busy && ready ? 'is-busy' : '',
        shell ? 'is-loading-shell' : '',
        failed ? 'is-error' : '',
        className,
    ].filter(Boolean).join(' ');

    return (
        <div
            className={wrapClass}
            style={shell || failed ? { minHeight } : undefined}
            aria-busy={(busy && !failed) || undefined}
        >
            {shell && (skeleton || <div className="content-skeleton-block" />)}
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
            {ready && children}
        </div>
    );
};

export default AsyncContentRegion;
