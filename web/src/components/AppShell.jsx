import { useEffect, useState } from 'react';
import { Outlet, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { Sidebar } from './Sidebar.jsx';
import { BrandMini } from './Brand.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { IconLogout, IconMenu } from './ui/Icons.jsx';

const DESKTOP_BP = 1024;
const isDesktop = () => typeof window !== 'undefined' && window.innerWidth > DESKTOP_BP;

export const AppShell = () => {
    const { user, logout } = useAuth();
    const navigate = useNavigate();

    // Single piece of state: is the sidebar open?
    //   • desktop: persisted preference (default: open)
    //   • mobile:  starts closed, toggled via hamburger
    const [sbOpen, setSbOpen] = useState(() => {
        if (typeof window === 'undefined') return true;
        if (!isDesktop()) return false;
        const saved = localStorage.getItem('sunaar.sbOpen');
        return saved === null ? true : saved === '1';
    });

    // Persist desktop preference
    useEffect(() => {
        if (isDesktop()) localStorage.setItem('sunaar.sbOpen', sbOpen ? '1' : '0');
    }, [sbOpen]);

    // Only react to *crossing the breakpoint* — not every resize.
    // On mobile, address bar collapse/expand fires resize constantly;
    // we don't want that to slam the drawer shut.
    useEffect(() => {
        let lastDesktop = isDesktop();
        const onResize = () => {
            const nowDesktop = isDesktop();
            if (nowDesktop === lastDesktop) return;
            lastDesktop = nowDesktop;
            if (nowDesktop) {
                // Crossed mobile → desktop: restore desktop preference.
                const saved = localStorage.getItem('sunaar.sbOpen');
                setSbOpen(saved === null ? true : saved === '1');
            } else {
                // Crossed desktop → mobile: collapse the drawer.
                setSbOpen(false);
            }
        };
        window.addEventListener('resize', onResize);
        return () => window.removeEventListener('resize', onResize);
    }, []);

    const onLogout = () => {
        logout();
        toast.success('Signed out.');
        navigate('/login', { replace: true });
    };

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
                    <div className="topbar-identity hide-sm">
                        <BrandMini />
                        <span>{user?.branch_name || 'Executive ERP'}</span>
                    </div>
                    <div className="topbar-spacer" />
                    <span className="role-chip hide-sm">
                        <span className="dot" />{user?.role_display}
                    </span>
                    <button className="btn btn-ghost" onClick={onLogout}
                            style={{ padding: '9px 14px', fontSize: 11 }}>
                        <IconLogout size={13}/> <span className="logout-label">Sign out</span>
                    </button>
                </header>

                <main className="shell-content">
                    <Outlet />
                </main>
            </div>
        </div>
    );
};

export default AppShell;
