import { Component } from 'react';
import { useLocation } from 'react-router-dom';

import { SectionCard } from './shared/SectionCard.jsx';

/* RouteErrorBoundary — the app's only React error boundary (GAP-08).
 *
 * Every screen below Login is lazy (App.jsx). React throws for BOTH of the
 * failures that reach this tree:
 *   - a chunk that never arrived (showroom wifi dropping mid-navigation), and
 *   - a render-time error inside a screen.
 * Without a boundary React unmounts the whole tree and the staff member is
 * left with a blank white page: no sidebar, no menu, no message.
 *
 * Two rules this component must keep:
 *
 *  1. It NEVER swallows the error. componentDidCatch logs the real error and
 *     the React component stack to the console, so a developer still has the
 *     original failure. The screen only ever shows plain-language copy — never
 *     the message, never the stack (STATE_PATTERNS.md "Never show").
 *
 *  2. The recovery leads with a FULL-PAGE RELOAD, and never offers navigation
 *     as the cure. Resetting on a route change is right — a render error on
 *     one screen must not poison the next one — but React caches a failed
 *     lazy import for the life of the tab, so returning to the SAME menu item
 *     throws again and again. Only a reload clears that cache.
 *
 * `resetKey` is what a change of route looks like to a class component:
 * RouteErrorBoundary (the exported wrapper) reads the location and passes the
 * pathname, and the boundary clears itself when it changes.
 */
export class ErrorBoundary extends Component {
    constructor(props) {
        super(props);
        this.state = { failed: false, resetKey: props.resetKey };
    }

    static getDerivedStateFromError() {
        return { failed: true };
    }

    /* A route change clears the boundary so the next screen gets a clean
       mount. The failed screen itself is NOT cured by this — see the copy. */
    static getDerivedStateFromProps(props, state) {
        if (props.resetKey === state.resetKey) return null;
        return { failed: false, resetKey: props.resetKey };
    }

    componentDidCatch(error, info) {
        /* The real error, in full, for whoever is looking at the console.
           It is deliberately not rendered anywhere on screen. */
        console.error('[RouteErrorBoundary] a screen failed to render', error, info?.componentStack);
    }

    render() {
        if (!this.state.failed) return this.props.children;
        /* The wrapper is the neutral global .page, NOT a PageContainer, for
           the same reason AppShell's RouteContentSkeleton avoids one: browser
           checks read `.app-page-container` inside #main-content as "the page
           has rendered", and a screen that failed to open must never satisfy
           that signal. */
        return (
            <div className="page route-error-page">
                <SectionCard
                    id="route-error-boundary"
                    title="Something went wrong"
                    error="screen-failed"
                    errorTitle="This screen could not open"
                    errorMessage={'This screen stopped before it could be drawn. Reload the page to try again. '
                        + 'If it keeps happening, tell your administrator.'}
                    onRetry={() => { window.location.reload(); }}
                    retryLabel="Reload the page"
                />
            </div>
        );
    }
}

export const RouteErrorBoundary = ({ children }) => {
    const { pathname } = useLocation();
    return <ErrorBoundary resetKey={pathname}>{children}</ErrorBoundary>;
};

export default RouteErrorBoundary;
