import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { PageLoadingContext, createInitialPageLoadTracker } from '../../context/PageLoadingContext.jsx';
import { BrandLoader } from './BrandLoader.jsx';

/** Key this boundary by pathname. Search parameters and actions keep its settled state. */
export const PageLoadBoundary = ({ children }) => {
    const [loading, setLoading] = useState(true);
    const [startupCommitted, setStartupCommitted] = useState(false);
    const mounted = useRef(false);
    const tracker = useRef(null);
    if (!tracker.current) {
        tracker.current = createInitialPageLoadTracker((next) => {
            if (mounted.current) setLoading(next);
        });
    }
    useLayoutEffect(() => {
        mounted.current = true;
        // Paint already-known work immediately, without sealing readiness.
        // Cached/static pages reveal before paint while passive starts can
        // still register in the initial follow-up commit.
        setLoading(tracker.current.pending());
        return () => { mounted.current = false; };
    }, []);
    useEffect(() => { setStartupCommitted(true); }, []);
    useLayoutEffect(() => {
        if (!startupCommitted) return;
        // This update is scheduled alongside child passive startup effects.
        // Its next layout pass sees their busy flags before sealing the route.
        setLoading(tracker.current.pending());
        tracker.current.commit();
    }, [startupCommitted]);

    return (
        <PageLoadingContext.Provider value={tracker.current}>
            <div className={`page-load-boundary${loading ? ' is-initial-loading' : ''}`}>
                <div className="page-load-boundary__content"
                    inert={loading ? '' : undefined} aria-hidden={loading || undefined}>
                    {children}
                </div>
                {loading && <BrandLoader page label="Loading page…" />}
            </div>
        </PageLoadingContext.Provider>
    );
};

export default PageLoadBoundary;
