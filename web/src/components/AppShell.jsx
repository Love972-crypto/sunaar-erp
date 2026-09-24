import { Suspense } from 'react';
import { Outlet, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { useShellNav } from './Sidebar.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { Shell } from '../anvatrix/Chrome.jsx';
import { Button } from '../anvatrix/Button.jsx';
import { buildMoreLinks, buildPhoneNav } from '../anvatrix/shellNav.js';
import { LiveEventsProvider } from '../realtime/LiveEventsProvider.jsx';
import { FloorNoticeProvider, FloorStrip } from '../pages/floor/FloorNotice.jsx';
import { GlobalEventNotifier } from '../realtime/GlobalEventNotifier.jsx';
import { VendorAdvanceReminder } from '../realtime/VendorAdvanceReminder.jsx';
import { SkeletonRows } from '../anvatrix/Data.jsx';
import { PendingApprovalProvider } from '../context/PendingApprovalProvider.jsx';
import { RouteErrorBoundary } from './RouteErrorBoundary.jsx';

const RouteContentSkeleton = () => (
    <div className="page" aria-busy="true">
        <span className="sr-only" role="status">Loading page</span>
        <SkeletonRows count={8} />
    </div>
);

const ShellLayout = () => {
    const { user, logout } = useAuth();
    const navigate = useNavigate();
    const shellNav = useShellNav(user);
    const floorNotice = shellNav.flatMap((group) => group.items).find((item) => item.to === '/floor/mine')?.badge;

    const onLogout = () => {
        logout();
        toast.success('Signed out.');
        navigate('/login', { replace: true });
    };

    const phoneNav = buildPhoneNav(user).map((item) => (
        item.to === '/floor/mine' && floorNotice ? { ...item, badge: floorNotice } : item
    ));
    const moreLinks = buildMoreLinks(user);

    return (
        <Shell
            nav={shellNav}
            phoneNav={phoneNav}
            moreLinks={moreLinks}
            appBarEnd={(
                <Button label="Sign out" variant="ghost" size="sm" onClick={onLogout} />
            )}
        >
            <a className="ax-shell-skip" href="#main-content">Skip to content</a>
            <main id="main-content" tabIndex={-1} className="ax-shell-main">
                <FloorStrip />
                <RouteErrorBoundary>
                    <Suspense fallback={<RouteContentSkeleton />}>
                        <Outlet />
                    </Suspense>
                </RouteErrorBoundary>
            </main>
        </Shell>
    );
};

/* Page titles live in Anvatrix PageHeader in page content — the 56px shell
   bar keeps wordmark / theme / account only. PageHeaderProvider is not
   mounted here; test fixtures that still exercise PageContainer heading
   levels wrap themselves. */
export const AppShell = () => (
    <LiveEventsProvider>
        <FloorNoticeProvider>
        <PendingApprovalProvider>
            <GlobalEventNotifier />
            <VendorAdvanceReminder />
            <ShellLayout />
        </PendingApprovalProvider>
        </FloorNoticeProvider>
    </LiveEventsProvider>
);

export default AppShell;
