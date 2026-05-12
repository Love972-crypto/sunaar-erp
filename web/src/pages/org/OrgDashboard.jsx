import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';

import { orgApi } from '../../api/org.js';
import {
    IconLayers, IconBox, IconLogin, IconClock, IconArrowR,
    IconGrid,
} from '../../components/ui/Icons.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';

const fmtN = (n) => Number(n || 0).toLocaleString('en-IN');
const fmtTime = (s) => s ? new Date(s).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '-';

const ROLE_PILL = {
    super_admin: { label: 'Super Admin', cls: 'pill-deep' },
    admin:       { label: 'Admin',       cls: 'pill-mid' },
    branch_manager: { label: 'Branch Mgr', cls: 'pill-soft' },
    manager:     { label: 'Manager',     cls: 'pill-soft' },
    user:        { label: 'User',        cls: 'pill-light' },
};

const MAIN_PILL = {
    'gold-plain':        'Gold Plain',
    'diamond-jewellery': 'Diamond Jewellery',
    'pjws':              'PJWS',
    'others':            'Others',
};

export const OrgDashboard = () => {
    const [data, setData] = useState(null);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        setBusy(true);
        orgApi.dashboard()
            .then(setData)
            .catch((err) => toast.error(getApiErrorMessage(err, 'Could not load dashboard.')))
            .finally(() => setBusy(false));
    }, []);

    const k = data?.kpis;

    return (
        <div className="page">
            <section className="greet rise d1">
                <div className="label">Organisation</div>
                <h1 className="name">Org Dashboard</h1>
                <p className="tag">Branches, users and categories in one control view.</p>
            </section>

            <section className="kpi-grid rise d2" style={{ marginBottom: 18 }}>
                <KpiCard label="Total Branches"    value={k?.branches}     hint="Showrooms across the house"   to="/org/branches"   />
                <KpiCard label="Total Users"       value={k?.users}        hint="Across all roles"             to="/org/users"      />
                <KpiCard label="Active Users"      value={k?.active_users} hint="Currently enabled"            to="/org/users"      />
                <KpiCard label="Total Categories"  value={k?.categories}   hint="Across 4 main groups"         to="/org/categories" />
            </section>

            <section className="rise d3" style={{ display: 'grid', gap: 18,
                                                  gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))' }}>
                <div className="panel">
                    <h3>Users by role</h3>
                    <p>Branch Manager, Manager and User distribution across the org.</p>
                    <div className="bar-list" style={{ marginTop: 14 }}>
                        {(() => {
                            // Hide admin + super_admin from the chart.
                            const visible = (data?.users_by_role || [])
                                .filter((r) => !['super_admin', 'admin'].includes(r.role));
                            const total = visible.reduce((s, x) => s + x.c, 0) || 1;
                            return visible.length === 0 && !busy
                                ? <div className="empty">No employees yet.</div>
                                : visible.map((r) => {
                                    const pct = Math.round((r.c / total) * 100);
                                    const pill = ROLE_PILL[r.role] || { label: r.role, cls: 'pill-light' };
                                    return (
                                        <div key={r.role} className="bar-row">
                                            <span className={`pill ${pill.cls}`}>{pill.label}</span>
                                            <div className="bar-track"><div className="bar-fill" style={{ width: `${pct}%` }} /></div>
                                            <span className="bar-num">{fmtN(r.c)}</span>
                                        </div>
                                    );
                                });
                        })()}
                    </div>
                </div>

                <div className="panel">
                    <h3>Categories by main</h3>
                    <p>Master category buckets and their sub-category counts.</p>
                    <div className="bar-list" style={{ marginTop: 14 }}>
                        {(data?.categories_by_main || []).map((c) => {
                            const total = (data?.categories_by_main || []).reduce((s, x) => s + x.c, 0) || 1;
                            const pct = Math.round((c.c / total) * 100);
                            return (
                                <div key={c.main_category} className="bar-row">
                                    <span className="pill pill-mid">{MAIN_PILL[c.main_category] || c.main_category}</span>
                                    <div className="bar-track"><div className="bar-fill" style={{ width: `${pct}%` }} /></div>
                                    <span className="bar-num">{fmtN(c.c)}</span>
                                </div>
                            );
                        })}
                        {!data?.categories_by_main?.length && !busy && <div className="empty">No categories yet.</div>}
                    </div>
                </div>

                <div className="panel" style={{ gridColumn: '1 / -1' }}>
                    <h3><IconClock size={13} /> &nbsp;Recent activity</h3>
                    <p>Latest user accounts (logins + new creates).</p>
                    <div className="activity-list" style={{ marginTop: 12 }}>
                        {(data?.recent_activities || []).map((r) => {
                            const pill = ROLE_PILL[r.role] || { label: r.role, cls: 'pill-light' };
                            const verbed = r.last_login_at && new Date(r.last_login_at) > new Date(r.created_at);
                            return (
                                <div key={`${r.account_type}-${r.id}`} className="activity-row">
                                    <span className="activity-icon"><IconLogin size={14} /></span>
                                    <div className="activity-body">
                                        <div className="activity-title">
                                            {r.full_name}
                                            <span className={`pill ${pill.cls}`} style={{ marginLeft: 10 }}>{pill.label}</span>
                                        </div>
                                        <div className="activity-sub">
                                            {r.email} &nbsp;-&nbsp;
                                            {verbed
                                                ? <>Logged in {fmtTime(r.last_login_at)}</>
                                                : <>Created {fmtTime(r.created_at)}</>}
                                        </div>
                                    </div>
                                </div>
                            );
                        })}
                        {!data?.recent_activities?.length && !busy && <div className="empty">No activity yet.</div>}
                    </div>
                </div>
            </section>
        </div>
    );
};

const KpiCard = ({ label, value, hint, to }) => (
    <Link to={to} className="kpi-card bucket-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span className="label">{label}</span>
            <IconArrowR size={14} style={{ color: 'var(--text-muted)' }} />
        </div>
        <div className="value">{fmtN(value)}</div>
        <p className="hint">{hint}</p>
    </Link>
);

export default OrgDashboard;
