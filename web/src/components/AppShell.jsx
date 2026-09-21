import { Suspense, useEffect, useRef, useState } from 'react';
import { Outlet, useNavigate } from 'react-router-dom';
import { MotionConfig, MotionGlobalConfig } from 'framer-motion';
import toast from 'react-hot-toast';

import { Sidebar } from './Sidebar.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import {
    PageHeaderProvider,
    usePageHeader,
} from '../context/PageHeaderContext.jsx';
import { IconLogout, IconMenu } from './ui/Icons.jsx';
import { LiveEventsProvider } from '../realtime/LiveEventsProvider.jsx';
import { GlobalEventNotifier } from '../realtime/GlobalEventNotifier.jsx';
import { VendorAdvanceReminder } from '../realtime/VendorAdvanceReminder.jsx';
import { AppButton } from './shared/AppButton.jsx';
import { TableSkeleton } from './ui/TableSkeleton.jsx';
import { PendingApprovalProvider } from '../context/PendingApprovalProvider.jsx';
import { RouteErrorBoundary } from './RouteErrorBoundary.jsx';

const DESKTOP_BP = 1024;
const isDesktop = () => typeof window !== 'undefined' && window.innerWidth > DESKTOP_BP;

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';
const readReducedMotion = () => (
    typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia(REDUCED_MOTION_QUERY).matches
);

/* Reduced motion for every framer-motion component in the authenticated
 * shell, including portalled drawers and shelves (they inherit React context).
 *
 * MotionConfig reducedMotion="user" makes transform and size animations
 * instant when the OS asks for reduced motion. framer-motion still runs
 * opacity fades and staggers under that setting, so the shell also sets
 * MotionGlobalConfig.skipAnimations while the preference is on: an expanding
 * row, a height accordion or a sliding shelf then reaches its final state on
 * the next frame with no running animation. CSS animations are handled
 * separately by responsive-system.css.
 *
 * The flag is written during render (an idempotent assignment) because child
 * motion components start their mount animations before this component's
 * effects run. It is cleared when the shell unmounts.
 *
 * Keep <ShellMotionConfig> wrapping <ShellLayout /> in AppShell below: it is
 * the only reduced-motion handling for framer-motion in the app, and
 * web/test/shared-ui.browser.mjs fails if the wrapper is dropped. Routes
 * outside AppShell (login and other public pages) are not covered. */
export const ShellMotionConfig = ({ children }) => {
    const [reduceMotion, setReduceMotion] = useState(readReducedMotion);
    if (MotionGlobalConfig.skipAnimations !== reduceMotion) MotionGlobalConfig.skipAnimations = reduceMotion;

    useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
        const media = window.matchMedia(REDUCED_MOTION_QUERY);
        const apply = (matches) => {
            MotionGlobalConfig.skipAnimations = matches;
            setReduceMotion(matches);
        };
        const onChange = (event) => apply(event.matches);
        apply(media.matches);
        if (typeof media.addEventListener === 'function') media.addEventListener('change', onChange);
        else media.addListener?.(onChange);
        return () => {
            if (typeof media.removeEventListener === 'function') media.removeEventListener('change', onChange);
            else media.removeListener?.(onChange);
            MotionGlobalConfig.skipAnimations = false;
        };
    }, []);

    return <MotionConfig reducedMotion="user">{children}</MotionConfig>;
};

/* In-shell route loading. Every page below the shell is a lazy chunk; it
 * suspends here, inside <main>, so the sidebar, the topbar and the main
 * landmark stay on screen while a route switch loads its chunk. The fullscreen
 * BrandLoader in App.jsx covers app boot and the shell-less pages only.
 *
 * Built from the shared skeleton only (TableSkeleton, the global .page
 * wrapper and .sr-only): no BrandLoader and no new shimmer CSS. It is not a
 * PageContainer on purpose: browser checks treat .app-page-container inside
 * #main-content as "the page has rendered". */
const RouteContentSkeleton = () => (
    <div className="page" aria-busy="true">
        <span className="sr-only" role="status">Loading page</span>
        <TableSkeleton columns={5} rows={8} />
    </div>
);

/* The actual shell layout. Kept as an inner component so it can read
 * the PageHeaderContext (which is provided by the outer AppShell). */
const ShellLayout = () => {
    const { user, logout } = useAuth();
    const navigate = useNavigate();
    const header = usePageHeader();
    const [desktop, setDesktop] = useState(isDesktop);
    const mainRef = useRef(null);
    const menuRef = useRef(null);

    // Single piece of state: desktop starts visible; mobile starts as a drawer.
    const [sbOpen, setSbOpen] = useState(() => {
        if (typeof window === 'undefined') return true;
        return isDesktop();
    });

    // Keep compatibility for any code that reads the saved shell state.
    useEffect(() => {
        if (isDesktop()) localStorage.setItem('sunaar.sbOpen', sbOpen ? '1' : '0');
    }, [sbOpen]);

    // Only react to crossing the breakpoint, not every mobile address-bar resize.
    useEffect(() => {
        let lastDesktop = isDesktop();
        const onResize = () => {
            const nowDesktop = isDesktop();
            if (nowDesktop === lastDesktop) return;
            lastDesktop = nowDesktop;
            setDesktop(nowDesktop);
            setSbOpen(nowDesktop);
        };
        window.addEventListener('resize', onResize);
        return () => window.removeEventListener('resize', onResize);
    }, []);

    useEffect(() => {
        if (mainRef.current) mainRef.current.inert = !desktop && sbOpen;
    }, [desktop, sbOpen]);

    const onLogout = () => {
        logout();
        toast.success('Signed out.');
        navigate('/login', { replace: true });
    };

    const hasPageHeader = !!(header.label || header.title || header.tag);

    return (
        <div className={`shell ${sbOpen ? 'sb-shown' : 'sb-hidden'}`}>
            <a className="shell-skip-link" href="#main-content">Skip to content</a>
            <Sidebar
                open={sbOpen}
                onClose={() => setSbOpen(false)}
                onToggle={() => setSbOpen((s) => !s)}
                user={user}
                mobile={!desktop}
                fallbackFocusRef={menuRef}
            />

            <div className="shell-main" ref={mainRef}>
                <header className="shell-topbar">
                    <AppButton
                        ref={menuRef}
                        variant="secondary"
                        className="topbar-menu"
                        onClick={() => setSbOpen(true)}
                        aria-label="Open navigation"
                        aria-controls="primary-navigation"
                        aria-expanded={!desktop && sbOpen}
                        title="Menu"
                    >
                        <IconMenu size={18} />
                    </AppButton>

                    {hasPageHeader ? (
                        <div className="topbar-page">
                            {header.label && (
                                <span className="topbar-page-label">{header.label}</span>
                            )}
                            {header.title && (
                                <h1 className="topbar-page-title">{header.title}</h1>
                            )}
                            {/* `header.tag` (descriptive subtitle) is intentionally
                                NOT rendered — too noisy in the topbar. Pages still
                                pass it for future reuse / accessibility. */}
                        </div>
                    ) : (
                        <div className="topbar-fallback hide-sm">
                            <span>Sunaar The Jeweller</span>
                        </div>
                    )}

                    <div className="topbar-spacer" />
                    {/* Text only: the chip's old green dot carried no meaning.
                       No role to show means no chip at all: the pill has a border and
                       padding, so rendering it empty drew a blank capsule beside SIGN OUT. */}
                    {user?.role_display ? (
                        <span className="role-chip hide-sm">{user.role_display}</span>
                    ) : null}
                    <AppButton
                        variant="secondary"
                        type="button"
                        className="topbar-signout"
                        onClick={onLogout}
                        aria-label="Sign out"
                    >
                        <IconLogout size={14}/>
                        <span className="topbar-signout-label">Sign out</span>
                    </AppButton>
                </header>

                {/* The app's only <main> landmark. PageContainer renders a div.
                    This Suspense boundary keeps the shell mounted while a
                    lazy page chunk loads (RouteContentSkeleton above).

                    RouteErrorBoundary sits OUTSIDE that Suspense and INSIDE
                    <main>, so a chunk that never arrives or a screen that
                    throws while drawing replaces the page body only — the
                    sidebar, the topbar and Sign out all stay on screen
                    (GAP-08). It resets itself on a route change. */}
                <main id="main-content" tabIndex={-1} className="shell-content">
                    <RouteErrorBoundary>
                        <Suspense fallback={<RouteContentSkeleton />}>
                            <Outlet />
                        </Suspense>
                    </RouteErrorBoundary>
                </main>
            </div>
        </div>
    );
};

/* AppShell is only ever mounted inside a <ProtectedRoute> in App.jsx,
   so by the time we reach this tree the user is authenticated — the
   LiveEventsProvider can safely open its EventSource here. */
export const AppShell = () => (
    <PageHeaderProvider>
        <ShellMotionConfig>
            <LiveEventsProvider>
                <PendingApprovalProvider>
                    <GlobalEventNotifier />
                    <VendorAdvanceReminder />
                    <ShellLayout />
                </PendingApprovalProvider>
            </LiveEventsProvider>
        </ShellMotionConfig>
    </PageHeaderProvider>
);

export default AppShell;
