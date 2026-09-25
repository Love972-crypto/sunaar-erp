import { useMemo } from 'react';
import { Link } from 'react-router-dom';

import { orgApi } from '../../api/org.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { orgCount, orgFullCount, orgDate, knownOrgCount } from './orgReportModel.js';
import { PageHeader, Surface } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, RecordList, SkeletonRows, Stat } from '../../anvatrix/Data.jsx';

const ROLE_LABEL = {
    super_admin: 'Super Admin',
    admin: 'Admin',
    branch_manager: 'Branch Manager',
    manager: 'Manager',
    floor_manager: 'Floor Manager',
    inventory: 'Inventory',
    user: 'User',
};

const MAIN_LABEL = {
    'gold-plain': 'Gold Plain',
    'diamond-jewellery': 'Diamond Jewellery',
    pjws: 'PJWS',
    others: 'Others',
};

const snapshot = (row) => (row.last_login_at && new Date(row.last_login_at) > new Date(row.created_at)
    ? { label: 'Latest recorded login', time: row.last_login_at }
    : { label: 'Account created', time: row.created_at });

export const OrgDashboard = () => {
    const dashQ = useApiQuery(['org', 'dashboard', {}], () => orgApi.dashboard());
    const data = dashQ.data;
    const kpis = data?.kpis;
    const busy = dashQ.isFetching;
    const initialLoading = dashQ.loading && !dashQ.error;

    const roleRows = useMemo(
        () => (data?.users_by_role || [])
            .filter((row) => !['super_admin', 'admin'].includes(row.role))
            .map((row) => ({
                key: row.role,
                label: ROLE_LABEL[row.role] || row.role || 'Role not recorded',
                count: row.c,
            })),
        [data?.users_by_role],
    );
    const categoryRows = useMemo(
        () => (data?.categories_by_main || []).map((row) => ({
            key: row.main_category,
            label: MAIN_LABEL[row.main_category] || row.main_category || 'Main category not recorded',
            count: row.c,
        })),
        [data?.categories_by_main],
    );

    const shareOf = (rows, row) => {
        const total = rows.reduce((sum, item) => sum + (knownOrgCount(item.count) ? Number(item.count) : 0), 0);
        if (!knownOrgCount(row.count) || total <= 0) return 'Unavailable';
        return `${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 }).format((Number(row.count) / total) * 100)}%`;
    };

    const breakdownItems = (rows) => rows.map((row) => ({
        id: String(row.key),
        title: row.label,
        figure: orgCount(row.count),
        facts: [
            { k: 'Count', v: <span title={orgFullCount(row.count)}>{orgCount(row.count)}</span> },
            { k: 'Share of known counts', v: shareOf(rows, row) },
        ],
    }));

    const activityItems = (data?.recent_activities || []).map((row) => {
        const snap = snapshot(row);
        return {
            id: `${row.account_type}-${row.id}`,
            title: row.full_name || 'Name not recorded',
            meta: row.email || 'Email not recorded',
            figure: ROLE_LABEL[row.role] || row.role || 'Not recorded',
            facts: [
                { k: 'Role', v: ROLE_LABEL[row.role] || row.role || 'Not recorded' },
                { k: `${snap.label} · IST`, v: orgDate(snap.time, true) },
            ],
        };
    });

    const metrics = [
        { key: 'branches', label: 'Active showrooms', caption: 'All active registered showrooms', to: '/org/branches' },
        { key: 'users', label: 'Employee users', caption: 'Employee accounts · all statuses', to: '/org/users' },
        { key: 'active_users', label: 'Active users', caption: 'Enabled employee accounts', to: '/org/users' },
        { key: 'categories', label: 'Categories', caption: 'Master product categories', to: '/org/categories' },
    ];

    return (
        <Surface className="org-report-page">
            <PageHeader
                title="Org Dashboard"
                subtitle="Employee accounts only; admin accounts are managed separately."
                primary={<Button label={busy ? 'Refreshing…' : 'Refresh dashboard'} variant="ghost" disabled={busy} onClick={dashQ.refetch} />}
            />
            {dashQ.backgroundError ? <Banner tone="warning" title="Refresh failed" body="Previously loaded organization data remains visible." /> : null}
            {dashQ.error && !data ? (
                <Banner tone="danger" title="Could not load organisation dashboard" body={String(dashQ.error)} action={<Button label="Try again" variant="ghost" onClick={dashQ.refetch} />} />
            ) : null}
            {initialLoading && !data ? <SkeletonRows count={4} /> : null}
            {/* Figures only once the reply is in: while loading (or after a failed first load) a
                blank KPI is not "Not recorded", it is unknown, and the skeleton / banner says so. */}
            {data ? (
                <div className="ax-field-grid">
                    {metrics.map((metric) => (
                        <Link key={metric.key} to={metric.to} className="org-report-kpi-link" aria-label={`Manage ${metric.label}`}>
                            <Stat
                                label={metric.label}
                                value={orgCount(kpis?.[metric.key])}
                                missing={kpis?.[metric.key] == null ? 'Not recorded' : undefined}
                                caption={metric.caption}
                            />
                        </Link>
                    ))}
                </div>
            ) : null}

            <div className="ax-field-grid">
                <div className="org-report-stack">
                    <h2 className="ax-section-title">Users by role</h2>
                    <p className="ax-muted">Employee account groups</p>
                    {data && !Array.isArray(data.users_by_role) ? <Banner tone="warning" title="This breakdown is unavailable." /> : null}
                    {data ? (
                        <>
                            <RecordList items={breakdownItems(roleRows)} />
                            {!roleRows.length ? <EmptyState title="No employee users yet" body="A saved master record will appear in its group." /> : null}
                        </>
                    ) : null}
                </div>
                <div className="org-report-stack">
                    <h2 className="ax-section-title">Categories by main</h2>
                    <p className="ax-muted">Master groups</p>
                    {data && !Array.isArray(data.categories_by_main) ? <Banner tone="warning" title="This breakdown is unavailable." /> : null}
                    {data ? (
                        <>
                            <RecordList items={breakdownItems(categoryRows)} />
                            {!categoryRows.length ? <EmptyState title="No categories yet" body="A saved master record will appear in its group." /> : null}
                        </>
                    ) : null}
                </div>
            </div>

            <div className="org-report-stack">
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
                    <div>
                        <h2 className="ax-section-title">Recent account snapshots</h2>
                        <p className="ax-muted">Latest 8 employee accounts · creation or latest login</p>
                    </div>
                    <Link className="org-report-link" to="/org/activity">Open account activity</Link>
                </div>
                {data && !Array.isArray(data.recent_activities) ? <Banner tone="warning" title="Account snapshots are unavailable." /> : null}
                {data ? (
                    <>
                        <RecordList items={activityItems} />
                        {!activityItems.length ? (
                            <EmptyState title="No account snapshots yet" body="Account creations and latest recorded logins appear here. This is not a full login-event history." />
                        ) : null}
                    </>
                ) : null}
            </div>
        </Surface>
    );
};

export default OrgDashboard;
