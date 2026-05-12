import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { BrandMini } from '../components/Brand.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { api } from '../api/client.js';

const ROLE_GREETING = {
    super_admin:    'Full house visibility.',
    admin:          'Operations across every branch.',
    branch_manager: 'Your branch, at a glance.',
    manager:        'Your team’s daily activity.',
    user:           'Your counter for today.',
};

export const Dashboard = () => {
    const { user, logout } = useAuth();
    const navigate = useNavigate();
    const [overview, setOverview] = useState(null);

    useEffect(() => {
        api.get('/reports/overview')
            .then((r) => setOverview(r.data))
            .catch(() => {});
    }, []);

    const onLogout = () => {
        logout();
        toast.success('Signed out.');
        navigate('/login', { replace: true });
    };

    return (
        <div className="stage app-shell">
            <header className="topbar">
                <BrandMini />
                <div className="user-block">
                    <div className="who">
                        <div className="name">{user?.full_name}</div>
                        <div className="email">{user?.email}</div>
                    </div>
                    <span className="role-chip">
                        <span className="dot" /> {user?.role_display}
                    </span>
                    <button className="btn btn-ghost" onClick={onLogout}
                            style={{ padding: '10px 16px', fontSize: 11 }}>
                        Sign out
                    </button>
                </div>
            </header>

            <main className="page">
                <section className="greet rise d1">
                    <div className="label">
                        {user?.branch_name ? `Branch — ${user.branch_name}` : 'Sunaar The Jeweller — Reports'}
                    </div>
                    <h1 className="name">Hello, {user?.full_name?.split(' ')[0]}</h1>
                    <p className="tag">{ROLE_GREETING[user?.role] || 'Your console awaits.'}</p>

                    {user?.role === 'super_admin' && (
                        <Link to="/reports" className="btn btn-primary"
                              style={{ marginTop: 22, padding: '14px 22px', fontSize: 12 }}>
                            Open Reports →
                        </Link>
                    )}
                </section>

                <section className="kpi-grid rise d2">
                    {(overview?.scope?.kpis || ['—', '—', '—', '—']).map((label, idx) => (
                        <article key={idx} className="kpi-card">
                            <div className="label">{label}</div>
                            <div className="value">—</div>
                            <p className="hint">Role-scoped report data will appear here.</p>
                        </article>
                    ))}
                </section>

                <section className="panel rise d3">
                    <h3>Role scope</h3>
                    <p>
                        Server-side, your role <span style={{ color: 'var(--text)' }}>{user?.role_display}</span>{' '}
                        has access to the following report scope:
                    </p>
                    <pre>{JSON.stringify(overview || { hint: 'loading…' }, null, 2)}</pre>
                </section>
            </main>
        </div>
    );
};

export default Dashboard;
