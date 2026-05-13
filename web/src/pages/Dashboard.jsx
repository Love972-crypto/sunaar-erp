import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';

import { useAuth } from '../context/AuthContext.jsx';
import { api } from '../api/client.js';
import { IconReports, IconLayers, IconShield, IconClock } from '../components/ui/Icons.jsx';

const ROLE_GREETING = {
    super_admin: 'Complete executive visibility across the house.',
    admin: 'Operations, stock and people controls in one command view.',
    branch_manager: 'Your showroom performance and stock posture at a glance.',
    manager: 'Daily team movement, stock checks and customer rhythm.',
    user: 'Your counter, tasks and daily access in one clean workspace.',
};

const STATUS_WORDS = ['Ready', 'Live', 'Synced', 'Clear'];

const SCOPE_HINTS = [
    'Available under your current permission level.',
    'Designed for fast checks during daily review.',
    'Protected by role based access.',
    'Clean view for leadership decisions.',
];

export const Dashboard = () => {
    const { user } = useAuth();
    const [overview, setOverview] = useState(null);

    useEffect(() => {
        api.get('/reports/overview')
            .then((r) => setOverview(r.data))
            .catch(() => {});
    }, []);

    const scopeItems = useMemo(() => {
        const items = overview?.scope?.kpis || [];
        return items.length ? items : ['Stock', 'Reports', 'Access', 'System'];
    }, [overview]);

    return (
        <div className="page">
            <section className="greet rise d1">
                <div className="label">
                    {user?.branch_name ? `Branch - ${user.branch_name}` : 'Sunaar ERP - Executive Console'}
                </div>
                <h1 className="name">Hello, {user?.full_name?.split(' ')[0]}</h1>
                <p className="tag">{ROLE_GREETING[user?.role] || 'Your console is ready.'}</p>

                <div style={{ display: 'flex', gap: 10, marginTop: 22, flexWrap: 'wrap' }}>
                    {['super_admin', 'admin'].includes(user?.role) && (
                        <Link to="/stock/dashboard" className="btn btn-primary">
                            <IconLayers size={14}/> Stock Dashboard
                        </Link>
                    )}
                    {['super_admin', 'admin'].includes(user?.role) && (
                        <Link to="/reports" className="btn btn-ghost">
                            <IconReports size={14}/> Open Reports
                        </Link>
                    )}
                </div>
            </section>

            <section className="kpi-grid dashboard-scope-grid rise d2">
                {scopeItems.map((label, idx) => (
                    <article key={`${label}-${idx}`} className="kpi-card scope-card">
                        <div className="label">{label}</div>
                        <div className="value">{overview ? STATUS_WORDS[idx % STATUS_WORDS.length] : '...'}</div>
                        <p className="hint">{SCOPE_HINTS[idx % SCOPE_HINTS.length]}</p>
                    </article>
                ))}
            </section>

            <section className="executive-panel rise d3">
                <div className="executive-note">
                    <h3>Executive command view</h3>
                    <p>
                        {user?.role_display} access is active. Stock, reports and organisation controls
                        stay separated by permission so leadership can review without clutter.
                    </p>
                </div>

                <div className="panel">
                    <h3>Today focus</h3>
                    <div className="executive-list" style={{ marginTop: 12 }}>
                        <span><b><IconShield size={14}/> Permission</b><strong>{user?.role_display || 'Active'}</strong></span>
                        <span><b><IconLayers size={14}/> Scope</b><strong>{scopeItems.length} areas</strong></span>
                        <span><b><IconClock size={14}/> Session</b><strong>Live</strong></span>
                    </div>
                </div>
            </section>
        </div>
    );
};

export default Dashboard;
