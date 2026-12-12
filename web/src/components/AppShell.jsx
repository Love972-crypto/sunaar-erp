import { Suspense, useEffect, useState } from 'react';
import { Outlet, useNavigate } from 'react-router-dom';
/* Its own import line: the Android release build edits the line above verbatim. */
import { useLocation as useRouteLocation } from 'react-router-dom';
import toast from 'react-hot-toast';

import { useShellNav } from './Sidebar.jsx';
import { useOccasionReminderNavigation } from '../hooks/useOccasionReminderNavigation.js';
import { useAuth } from '../context/AuthContext.jsx';
import { Shell } from '../anvatrix/Chrome.jsx';
import { Badge, Button } from '../anvatrix/Button.jsx';
import { useMedia } from '../anvatrix/theme.js';
import { buildMoreSheet, buildPhoneNav } from '../anvatrix/shellNav.js';
import { employeeShowroom, shellIdentity } from '../utils/shellIdentity.js';
import { LiveEventsProvider } from '../realtime/LiveEventsProvider.jsx';
import { FloorNoticeProvider, FloorStrip } from '../pages/floor/FloorNotice.jsx';
import { GlobalEventNotifier } from '../realtime/GlobalEventNotifier.jsx';
import { VendorAdvanceReminder } from '../realtime/VendorAdvanceReminder.jsx';
import { SkeletonRows } from '../anvatrix/Data.jsx';
import { PendingApprovalProvider } from '../context/PendingApprovalProvider.jsx';
import { RouteErrorBoundary } from './RouteErrorBoundary.jsx';
import '../anvatrix/pilot-workspace.css';

const RouteContentSkeleton = () => (
    <div className="page" aria-busy="true">
        <span className="sr-only" role="status">Loading page</span>
        <SkeletonRows count={8} />
    </div>
);

const ShellLayout = () => {
    const { user, logout } = useAuth();
    const navigate = useNavigate();
    useOccasionReminderNavigation(user, navigate);
    const shellNav = useShellNav(user);
    const floorNotice = shellNav.flatMap((group) => group.items).find((item) => item.to === '/floor/mine')?.badge;

    /* Sign-out asks once before acting. On the phone it sits right under the
       scrolling More list, where a scrolling thumb can land on it by mistake. */
    const [confirmingLogout, setConfirmingLogout] = useState(false);
    const { key: locationKey } = useRouteLocation();
    useEffect(() => { setConfirmingLogout(false); }, [locationKey]);
    const onLogout = () => {
        setConfirmingLogout(false);
        logout();
        toast.success('Signed out.');
        navigate('/login', { replace: true });
    };

    /* The full account and primary showroom remain available in More on shared phones. */
    const phone = useMedia('(max-width: 904px)');
    const identity = shellIdentity(user);
    const primaryShowroom = employeeShowroom(user);
    const phoneNav = buildPhoneNav(user, shellNav).map((item) => (
        item.to === '/floor/mine' && floorNotice ? { ...item, badge: floorNotice } : item
    ));
    const moreLinks = [
        ...(identity ? [{ label: `Signed in as ${identity.label}`, items: [] }] : []),
        ...(user?.account_type === 'employee' ? [{ label: `Primary showroom · ${primaryShowroom || 'Not available'}`, items: [] }] : []),
        ...buildMoreSheet(user, shellNav, phoneNav),
    ];

    return (
        <Shell
            nav={shellNav}
            phoneNav={phoneNav}
            moreLinks={moreLinks}
            accountName={identity?.name || identity?.role}
            appBarEnd={(
                <>
                    {identity && !phone ? (
                        <span
                            className="ax-shell-user"
                            title={`Signed in as ${identity.label}`}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)', minWidth: 0 }}
                        >
                            <span className="sr-only">Signed in as </span>
                            {identity.name ? (
                                <span className="ax-muted" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '16rem' }}>
                                    {identity.name}
                                </span>
                            ) : null}
                            {identity.role ? <Badge label={identity.role} /> : null}
                        </span>
                    ) : null}
                    {confirmingLogout ? (
                        <span className="ax-shell-signout-confirm" role="group" aria-label="Confirm sign out"
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                            <span>Sign out?</span>
                            <Button label={'Yes, sign out'} variant="danger" size="sm" onClick={onLogout} />
                            <Button label={'Cancel'} variant="secondary" size="sm" autoFocus onClick={() => setConfirmingLogout(false)} />
                        </span>
                    ) : (
                        <Button label="Sign out" variant="ghost" size="sm" onClick={() => setConfirmingLogout(true)} />
                    )}
                </>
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
