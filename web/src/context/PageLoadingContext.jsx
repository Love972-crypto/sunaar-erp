import { createContext, useContext, useId, useLayoutEffect } from 'react';

export const PageLoadingContext = createContext(null);

/** One route entry, not one request. Once initial work settles, later work is local. */
export const createInitialPageLoadTracker = (onChange) => {
    const reads = new Map();
    let committed = false;
    let finished = false;
    const pending = () => {
        const entries = [...reads.values()];
        // Explicit query/region state takes precedence over legacy `!data`
        // loader markup, which may stay mounted after an initial error.
        const queries = entries.filter((entry) => entry.source === 'query');
        const regions = entries.filter((entry) => entry.source === 'region');
        const tracked = queries.length || regions.length ? [...queries, ...regions] : entries;
        return tracked.some((entry) => entry.busy);
    };
    const settle = () => {
        if (!committed || finished || pending()) return;
        finished = true;
        onChange(false);
    };
    return {
        pending,
        report(id, busy, source = 'query') {
            if (finished) return;
            reads.set(id, { busy, source });
            // Coalesce a React commit: a dependent read can start in the same
            // commit that ends its prerequisite. No visual/minimum delay.
            if (committed) queueMicrotask(settle);
        },
        remove(id) {
            reads.delete(id);
            // Wait only for this effect commit, so StrictMode's cleanup/setup
            // and a replaced loading region cannot close the gate in between.
            queueMicrotask(settle);
        },
        commit() { committed = true; settle(); },
    };
};

/** Register an initial read without changing that read's query/cache semantics. */
export const useInitialPageLoad = (pending, source = 'query') => {
    const tracker = useContext(PageLoadingContext);
    const id = useId();
    useLayoutEffect(() => {
        tracker?.report(id, !!pending, source);
    }, [tracker, id, pending, source]);
    useLayoutEffect(() => () => tracker?.remove(id), [tracker, id]);
};
