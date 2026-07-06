import { useEffect, useState } from 'react';
import { Outlet, useNavigate } from 'react-router-dom';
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
import { PendingApprovalProvider } from '../context/PendingApprovalProvider.jsx';

const DESKTOP_BP = 1024;
const isDesktop = () => typeof window !== 'undefined' && window.innerWidth > DESKTOP_BP;

/* The actual shell layout. Kept as an inner component so it can read
 * the PageHeaderContext (which is provided by the outer AppShell). */
const ShellLayout = () => {
    const { user, logout } = useAuth();
    const navigate = useNavigate();
    const header = usePageHeader();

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
            setSbOpen(nowDesktop);
        };
        window.addEventListener('resize', onResize);
        return () => window.removeEventListener('resize', onResize);
    }, []);

    const onLogout = () => {
        logout();
        toast.success('Signed out.');
        navigate('/login', { replace: true });
    };

    const hasPageHeader = !!(header.label || header.title || header.tag);

    return (
        <div className={`shell ${sbOpen ? 'sb-shown' : 'sb-hidden'}`}>
            <Sidebar
                open={sbOpen}
                onClose={() => setSbOpen(false)}
                onToggle={() => setSbOpen((s) => !s)}
                user={user}
            />

            <div className="shell-main">
                <header className="shell-topbar">
                    <button
                        className="topbar-menu"
                        onClick={() => setSbOpen(true)}
                        aria-label="Open navigation"
                        title="Menu"
                    >
                        <IconMenu size={18} />
                    </button>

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
                    <button
                        type="button"
                        className="topbar-signout"
                        onClick={onLogout}
                        aria-label="Sign out"
                    >
                        <IconLogout size={14}/>
                        <span className="topbar-signout-label">Sign out</span>
                    </button>
                </header>

                <main className="shell-content">
                    <Outlet />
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
        <LiveEventsProvider>
            <PendingApprovalProvider>
                <GlobalEventNotifier />
                <VendorAdvanceReminder />
                <ShellLayout />
            </PendingApprovalProvider>
        </LiveEventsProvider>
    </PageHeaderProvider>
);

export default AppShell;
