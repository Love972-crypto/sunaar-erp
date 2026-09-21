import { useMemo } from 'react';
import { Link } from 'react-router-dom';

import { orgApi } from '../../api/org.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import {
    AppButton, AppDataTable, MobileDataCard, PageContainer, ResponsiveGrid, KpiCard, SectionCard,
} from '../../components/shared/index.js';
import { AsyncContentRegion } from '../../components/ui/AsyncContentRegion.jsx';
import { IconArrowR, IconRefresh } from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { orgCount, orgFullCount, orgDate, knownOrgCount } from './orgReportModel.js';

import '../../styles/org-pages.css';

const MetricSvg = ({ children, size = 15 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24"
         fill="none" stroke="currentColor" strokeWidth="1.7"
         strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        {children}
    </svg>
);

const IconShowroom = (props) => (
    <MetricSvg {...props}>
        <path d="M4 10h16" />
        <path d="M5 10l1.2-5h11.6L19 10" />
        <path d="M6 10v9h12v-9" />
        <path d="M9 19v-5h6v5" />
        <path d="M7 10v2" />
        <path d="M12 10v2" />
        <path d="M17 10v2" />
    </MetricSvg>
);

const IconUsersGroup = (props) => (
    <MetricSvg {...props}>
        <circle cx="9" cy="8" r="3" />
        <path d="M3.5 19a5.5 5.5 0 0 1 11 0" />
        <circle cx="17" cy="9" r="2.4" />
        <path d="M15.5 15.2a4.4 4.4 0 0 1 5 3.8" />
    </MetricSvg>
);

const IconUserActive = (props) => (
    <MetricSvg {...props}>
        <circle cx="9" cy="8" r="3" />
        <path d="M3.5 19a5.5 5.5 0 0 1 11 0" />
        <path d="M15.5 11.5l2.2 2.2 4-4" />
    </MetricSvg>
);

const IconCategoryStack = (props) => (
    <MetricSvg {...props}>
        <path d="M12 3l8 4-8 4-8-4 8-4z" />
        <path d="M4 12l8 4 8-4" />
        <path d="M4 17l8 4 8-4" />
    </MetricSvg>
);

const ROLE_PILL = {
    super_admin: { label: 'Super Admin', cls: 'pill-deep' },
    admin: { label: 'Admin', cls: 'pill-mid' },
    branch_manager: { label: 'Branch Manager', cls: 'pill-soft' },
    manager: { label: 'Manager', cls: 'pill-soft' },
    floor_manager: { label: 'Floor Manager', cls: 'pill-soft' },
    inventory: { label: 'Inventory', cls: 'pill-soft' },
    user: { label: 'User', cls: 'pill-light' },
};

const MAIN_PILL = {
    'gold-plain': 'Gold Plain',
    'diamond-jewellery': 'Diamond Jewellery',
    pjws: 'PJWS',
    others: 'Others',
};

const countCell = (value) => <span title={orgFullCount(value)}>{orgCount(value)}</span>;
const snapshot = (row) => row.last_login_at && new Date(row.last_login_at) > new Date(row.created_at)
    ? { label: 'Latest recorded login', time: row.last_login_at } : { label: 'Account created', time: row.created_at };

export const OrgDashboard = () => {
    usePageHeaderSet({ label: 'Organisation', title: 'Org Dashboard', tag: 'Showrooms, employee accounts and category masters.' });
    const dashQ = useApiQuery(['org', 'dashboard', {}], () => orgApi.dashboard());
    const data = dashQ.data;
    const kpis = data?.kpis;
    const busy = dashQ.isFetching;
    const initialLoading = dashQ.loading && !dashQ.error;
    const roleRows = useMemo(() => (data?.users_by_role || []).filter((row) => !['super_admin', 'admin'].includes(row.role))
        .map((row) => ({ key: row.role, label: ROLE_PILL[row.role]?.label || row.role || 'Role not recorded', count: row.c })), [data?.users_by_role]);
    const categoryRows = useMemo(() => (data?.categories_by_main || []).map((row) => ({ key: row.main_category,
        label: MAIN_PILL[row.main_category] || row.main_category || 'Main category not recorded', count: row.c })), [data?.categories_by_main]);
    const metrics = [
        { key: 'branches', label: 'Active showrooms', sub: 'All active registered showrooms', to: '/org/branches', icon: <IconShowroom size={16} /> },
        { key: 'users', label: 'Employee users', sub: 'Employee accounts · all statuses', to: '/org/users', icon: <IconUsersGroup size={16} /> },
        { key: 'active_users', label: 'Active users', sub: 'Enabled employee accounts', to: '/org/users', icon: <IconUserActive size={16} /> },
        { key: 'categories', label: 'Categories', sub: 'Master product categories', to: '/org/categories', icon: <IconCategoryStack size={16} /> },
    ];
    const metricGrid = (skeleton = false) => <ResponsiveGrid mobile={2} tablet={2} desktop={4} aria-label="Organisation totals">
        {metrics.map((metric) => <Link key={metric.key} to={metric.to} className="org-report-kpi-link" aria-label={`Manage ${metric.key === 'branches' ? 'showrooms' : metric.key === 'categories' ? 'categories' : 'employee users'}`}>
            <KpiCard label={metric.label} sub={metric.sub} icon={metric.icon} accent="blue"
                title={orgFullCount(kpis?.[metric.key])} value={skeleton ? <span className="sk-cell sk-card-value" /> : orgCount(kpis?.[metric.key])} />
        </Link>)}
    </ResponsiveGrid>;
    const distribution = (rows, sourceKey, emptyTitle) => {
        const total = rows.reduce((sum, row) => sum + (knownOrgCount(row.count) ? Number(row.count) : 0), 0);
        const share = (row) => knownOrgCount(row.count) && total > 0 ? `${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 }).format(Number(row.count) / total * 100)}%` : '—';
        return <AppDataTable caption={emptyTitle} minRows={4} density="compact" className="org-report-breakdown" rows={rows} getRowId={(row) => row.key}
            loading={initialLoading} refreshing={busy && Boolean(data)} error={dashQ.error || (data && !Array.isArray(data[sourceKey]) ? 'This breakdown is unavailable.' : null)} onRetry={dashQ.refetch}
            columns={[{ key: 'label', label: 'Group' }, { key: 'count', label: 'Count', align: 'right', render: (row) => countCell(row.count) }, { key: 'share', label: 'Share of known counts', align: 'right', render: share }]}
            mobileCard={(row) => <MobileDataCard title={row.label} fields={[{ label: 'Count', value: countCell(row.count) }, { label: 'Share of known counts', value: share(row) }]} />}
            emptyTitle={emptyTitle} emptyMessage="A saved master record will appear in its group." />;
    };
    return <PageContainer className="org-report-page">
        <div className="org-report-toolbar"><p className="org-report-note">Employee accounts only; admin accounts are managed separately.</p>
            <AppButton variant="secondary" icon={<IconRefresh size={13} />} loading={busy} onClick={dashQ.refetch}>Refresh dashboard</AppButton>
        </div>
        {dashQ.backgroundError && <p role="status" className="org-report-notice">Refresh failed. Previously loaded organization data remains visible.</p>}
        <AsyncContentRegion ready={Boolean(data) || Boolean(dashQ.error)} busy={busy} minHeight="var(--space-24)" skeleton={metricGrid(true)}>
            {metricGrid()}
        </AsyncContentRegion>
        <ResponsiveGrid mobile={1} tablet={1} desktop={2}>
            <SectionCard id="org-report-roles" title="Users by role" sub="Employee account groups">{distribution(roleRows, 'users_by_role', 'No employee users yet')}</SectionCard>
            <SectionCard id="org-report-categories" title="Categories by main" sub="Master groups">{distribution(categoryRows, 'categories_by_main', 'No categories yet')}</SectionCard>
        </ResponsiveGrid>
        <SectionCard id="org-report-snapshot" title="Recent account snapshots" sub="Latest 8 employee accounts · creation or latest login"
            right={<Link className="org-report-link" to="/org/activity">Open account activity <IconArrowR size={13} /></Link>}>
            <AppDataTable caption="Recent employee account snapshots" minRows={4} rows={data?.recent_activities || []}
                getRowId={(row) => `${row.account_type}-${row.id}`} loading={initialLoading} refreshing={busy && Boolean(data)}
                error={dashQ.error || (data && !Array.isArray(data.recent_activities) ? 'Account snapshots are unavailable.' : null)} onRetry={dashQ.refetch}
                columns={[
                    { key: 'full_name', label: 'Employee', render: (row) => <div className="org-report-cell"><strong title={row.full_name}>{row.full_name || 'Name not recorded'}</strong><small title={row.email}>{row.email || 'Email not recorded'}</small></div> },
                    { key: 'role', label: 'Role', render: (row) => ROLE_PILL[row.role]?.label || row.role || 'Not recorded' },
                    { key: 'activity', label: 'Latest snapshot · IST', render: (row) => <div className="org-report-cell"><span>{snapshot(row).label}</span><small>{orgDate(snapshot(row).time, true)}</small></div> },
                ]}
                mobileCard={(row) => <MobileDataCard title={row.full_name || 'Name not recorded'} meta={row.email || 'Email not recorded'} fields={[
                    { label: 'Role', value: ROLE_PILL[row.role]?.label || row.role || 'Not recorded' }, { label: snapshot(row).label + ' · IST', value: orgDate(snapshot(row).time, true) },
                ]} />}
                emptyTitle="No account snapshots yet" emptyMessage="Account creations and latest recorded logins appear here. This is not a full login-event history." />
        </SectionCard>
    </PageContainer>;
};

export default OrgDashboard;
