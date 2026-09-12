import { useCallback, useEffect, useRef, useState } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { Sidebar } from './Sidebar.jsx';
import { AppButton } from './shared/AppButton.jsx';
import { PageLoadBoundary } from './shared/PageLoadBoundary.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import {
    PageHeaderProvider,
    usePageHeader,
} from '../context/PageHeaderContext.jsx';
import { IconLogout, IconMenu } from './ui/Icons.jsx';
import { LiveEventsProvider } from '../realtime/LiveEventsProvider.jsx';
import { GlobalEventNotifier } from '../realtime/GlobalEventNotifier.jsx';
import { VendorAdvanceReminder } from '../realtime/VendorAdvanceReminder.jsx';
import { PendingApprovalProvider } from '../context/PendingApprovalProvider.jsx';
import { AiAssistantProvider } from '../context/AiAssistantContext.jsx';
import AiAssistant from './ai/AiAssistant.jsx';

const DESKTOP_BP = 1024;
const isDesktop = () => typeof window !== 'undefined' && window.innerWidth > DESKTOP_BP;
const savedSidebarOpen = () => {
    try { return localStorage.getItem('sunaar.sbOpen') !== '0'; }
    catch { return true; }
};

/* The actual shell layout. Kept as an inner component so it can read
 * the PageHeaderContext (which is provided by the outer AppShell). */
const ShellLayout = () => {
    const { user, logout } = useAuth();
    const navigate = useNavigate();
    const { pathname } = useLocation();
    const header = usePageHeader();
    const navigationTriggerRef = useRef(null);
    const mainRef = useRef(null);
    const [compact, setCompact] = useState(() => !isDesktop());

    // Single piece of state: desktop starts visible; mobile starts as a drawer.
    const [sbOpen, setSbOpen] = useState(() => {
        if (typeof window === 'undefined') return true;
        return isDesktop() && savedSidebarOpen();
    });

    // Keep compatibility for any code that reads the saved shell state.
    useEffect(() => {
        if (!compact) {
            try { localStorage.setItem('sunaar.sbOpen', sbOpen ? '1' : '0'); }
            catch { /* Navigation remains usable when storage is unavailable. */ }
        }
    }, [sbOpen, compact]);

    // Only react to crossing the breakpoint, not every mobile address-bar resize.
    useEffect(() => {
        let lastDesktop = isDesktop();
        const onResize = () => {
            const nowDesktop = isDesktop();
            if (nowDesktop === lastDesktop) return;
            lastDesktop = nowDesktop;
            setCompact(!nowDesktop);
            setSbOpen(nowDesktop && savedSidebarOpen());
        };
        window.addEventListener('resize', onResize);
        return () => window.removeEventListener('resize', onResize);
    }, []);
    const closeSidebar = useCallback(() => setSbOpen(false), []);
    const toggleSidebar = useCallback(() => setSbOpen((current) => !current), []);

    const onLogout = () => {
        logout();
        toast.success('Signed out.');
        navigate('/login', { replace: true });
    };

    const hasPageHeader = !!(header.label || header.title || header.tag);

    return (
        <div className={`shell ${sbOpen ? 'sb-shown' : 'sb-hidden'}`}>
            <a className="shell-skip-link" href="#shell-content"
                tabIndex={compact && sbOpen ? -1 : undefined}
                aria-hidden={compact && sbOpen ? true : undefined}>
                Skip to content
            </a>
            <Sidebar
                open={sbOpen}
                compact={compact}
                onClose={closeSidebar}
                onToggle={toggleSidebar}
                triggerRef={navigationTriggerRef}
                backgroundRef={mainRef}
                user={user}
            />

            <div className="shell-main" ref={mainRef}>
                <header className="shell-topbar">
                    <AppButton
                        ref={navigationTriggerRef}
                        variant="ghost"
                        className="topbar-menu"
                        onClick={() => setSbOpen(true)}
                        aria-label="Open navigation"
                        aria-expanded={sbOpen}
                        aria-controls="shell-navigation"
                        aria-haspopup={compact ? 'dialog' : undefined}
                        title="Menu"
                        icon={<IconMenu size={18} />}
                    />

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
                    <span className="role-chip hide-sm">
                        <span className="dot" />{user?.role_display}
                    </span>
                    <AiAssistant />
                    <AppButton
                        variant="ghost"
                        className="topbar-signout"
                        onClick={onLogout}
                        aria-label="Sign out"
                    >
                        <IconLogout size={14} aria-hidden />
                        <span className="topbar-signout-label">Sign out</span>
                    </AppButton>
                </header>

                <main className="shell-content" id="shell-content" tabIndex={-1}>
                    <PageLoadBoundary key={pathname}>
                        <Outlet />
                    </PageLoadBoundary>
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
        <AiAssistantProvider>
            <LiveEventsProvider>
                <PendingApprovalProvider>
                    <GlobalEventNotifier />
                    <VendorAdvanceReminder />
                    <ShellLayout />
                </PendingApprovalProvider>
            </LiveEventsProvider>
        </AiAssistantProvider>
    </PageHeaderProvider>
);

export default AppShell;
