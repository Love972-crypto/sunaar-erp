import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';

import { orgApi } from '../../api/org.js';
import {
    AppButton, BrandLoader, EntityEmptyState, KpiCard, SectionCard,
} from '../../components/shared/index.js';
import { AsyncContentRegion } from '../../components/ui/AsyncContentRegion.jsx';
import { IconArrowR, IconRefresh } from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { fullN } from '../../utils/numberFormat.js';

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

const fmtTime = (value) => value
    ? new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
    : '-';

const ROLE_PILL = {
    super_admin: { label: 'Super Admin', cls: 'pill-deep' },
    admin: { label: 'Admin', cls: 'pill-mid' },
    branch_manager: { label: 'Branch Manager', cls: 'pill-soft' },
    manager: { label: 'Manager', cls: 'pill-soft' },
    inventory: { label: 'Inventory', cls: 'pill-soft' },
    user: { label: 'User', cls: 'pill-light' },
};

const MAIN_PILL = {
    'gold-plain': 'Gold Plain',
    'diamond-jewellery': 'Diamond Jewellery',
    pjws: 'PJWS',
    others: 'Others',
};

/* Horizontal count rows with share bars — one bar style for both the
   role and category breakdowns (mirrors the Sales category-mix rows). */
const DistributionRows = ({ rows, emptyText }) => {
    const total = useMemo(() => rows.reduce((sum, row) => sum + Number(row.count || 0), 0), [rows]);
    if (rows.length === 0) return <div className="orgx-dist-empty">{emptyText}</div>;
    return (
        <div className="orgx-dist">
            {rows.map((row) => {
                const value = Number(row.count || 0);
                const pct = total > 0 ? (value / total) * 100 : 0;
                return (
                    <div key={row.key} className="orgx-dist__row">
                        <span className={`pill ${row.pillClass}`}>{row.label}</span>
                        <span
                            className="orgx-dist__bar"
                            role="img"
                            aria-label={`${row.label}: ${fullN(value)}`}
                        >
                            <span className="orgx-dist__fill" style={{ width: `${Math.max(2, pct)}%` }} />
                        </span>
                        <strong className="orgx-dist__count">{fullN(value)}</strong>
                        <span className="orgx-dist__pct">{pct > 0 ? `${pct.toFixed(0)}%` : '—'}</span>
                    </div>
                );
            })}
        </div>
    );
};

export const OrgDashboard = () => {
    usePageHeaderSet({
        label: 'Organisation',
        title: 'Org Dashboard',
        tag: 'Branches, users and categories in one control view.',
    });

    const [data, setData] = useState(null);
    const [busy, setBusy] = useState(false);
    const [loadError, setLoadError] = useState('');

    const load = async () => {
        setBusy(true);
        setLoadError('');
        try {
            const result = await orgApi.dashboard();
            setData(result);
        } catch (err) {
            const message = getApiErrorMessage(err, 'Could not load dashboard.');
            setLoadError(message);
            toast.error(message);
        } finally {
            setBusy(false);
        }
    };

    useEffect(() => { load(); /* eslint-disable-line */ }, []);

    const kpis = data?.kpis || {};
    const roleRows = useMemo(() => (
        (data?.users_by_role || [])
            .filter((row) => !['super_admin', 'admin'].includes(row.role))
            .map((row) => {
                const pill = ROLE_PILL[row.role] || { label: row.role, cls: 'pill-light' };
                return {
                    key: row.role,
                    label: pill.label,
                    pillClass: pill.cls,
                    count: row.c,
                };
            })
    ), [data?.users_by_role]);

    const categoryRows = useMemo(() => (
        (data?.categories_by_main || []).map((row) => ({
            key: row.main_category,
            label: MAIN_PILL[row.main_category] || row.main_category,
            pillClass: row.main_category === 'gold-plain' ? 'pill-mid' : 'pill-soft',
            count: row.c,
        }))
    ), [data?.categories_by_main]);

    const activities = data?.recent_activities || [];
    const ready = !!data && !loadError;

    return (
        <div className="page orgx">
            {loadError && !data ? (
                <EntityEmptyState
                    title="Could not load organisation dashboard"
                    hint={loadError}
                    action={(
                        <AppButton
                            variant="secondary"
                            size="sm"
                            icon={<IconRefresh size={13} />}
                            onClick={load}
                        >
                            Retry
                        </AppButton>
                    )}
                />
            ) : (
                <AsyncContentRegion
                    busy={busy}
                    ready={ready}
                    minHeight={360}
                    className="orgx-dash-region"
                    skeleton={<BrandLoader label="Loading organisation…" className="orgx-loader" />}
                >
                    {/* ── KPI strip — each card opens its page ── */}
                    <div className="orgx-kpis" aria-label="Organisation totals">
                        <Link to="/org/branches" className="orgx-kpilink" aria-label="Open branches">
                            <KpiCard
                                accent="blue"
                                icon={<IconShowroom size={16} />}
                                label="Branches"
                                value={fullN(kpis.branches)}
                                sub="Showrooms across the house"
                            />
                        </Link>
                        <Link to="/org/users" className="orgx-kpilink" aria-label="Open users">
                            <KpiCard
                                accent="emerald"
                                icon={<IconUsersGroup size={16} />}
                                label="Users"
                                value={fullN(kpis.users)}
                                sub="All role-based accounts"
                            />
                        </Link>
                        <Link to="/org/users" className="orgx-kpilink" aria-label="Open users (active)">
                            <KpiCard
                                accent="violet"
                                icon={<IconUserActive size={16} />}
                                label="Active Users"
                                value={fullN(kpis.active_users)}
                                sub="Currently enabled accounts"
                            />
                        </Link>
                        <Link to="/org/categories" className="orgx-kpilink" aria-label="Open categories">
                            <KpiCard
                                accent="amber"
                                icon={<IconCategoryStack size={16} />}
                                label="Categories"
                                value={fullN(kpis.categories)}
                                sub="Master product categories"
                            />
                        </Link>
                    </div>

                    {/* ── Breakdowns ── */}
                    <div className="orgx-dash__duo">
                        <SectionCard
                            id="orgx-roles"
                            title="Users by Role"
                            sub="employee accounts by access level"
                        >
                            <DistributionRows rows={roleRows} emptyText="No employee users yet." />
                        </SectionCard>
                        <SectionCard
                            id="orgx-cats"
                            title="Categories by Main"
                            sub="master buckets and their counts"
                        >
                            <DistributionRows rows={categoryRows} emptyText="No categories yet." />
                        </SectionCard>
                    </div>

                    {/* ── Recent activity ── */}
                    <SectionCard
                        id="orgx-activity"
                        title="Recent Activity"
                        sub="latest account creates and logins"
                        right={(
                            <Link to="/org/users" className="orgx-link">
                                View users <IconArrowR size={13} />
                            </Link>
                        )}
                    >
                        {activities.length === 0 ? (
                            <div className="orgx-table-empty">No activity yet.</div>
                        ) : (
                            <div className="orgx-table orgx-table--act" role="table" aria-label="Recent activity">
                                <div className="orgx-tr orgx-tr--head" role="row">
                                    <span role="columnheader">User</span>
                                    <span role="columnheader" className="hide-sm">Role</span>
                                    <span role="columnheader">Activity</span>
                                </div>
                                {activities.map((row) => {
                                    const pill = ROLE_PILL[row.role] || { label: row.role, cls: 'pill-light' };
                                    const loggedIn = row.last_login_at
                                        && new Date(row.last_login_at) > new Date(row.created_at);
                                    return (
                                        <div key={`${row.account_type}-${row.id}`} className="orgx-tr" role="row">
                                            <span className="orgx-entity" role="cell">
                                                <span className="orgx-entity__name">{row.full_name}</span>
                                                <span className="orgx-entity__sub">{row.email}</span>
                                            </span>
                                            <span className="hide-sm" role="cell">
                                                <span className={`pill ${pill.cls}`}>{pill.label}</span>
                                            </span>
                                            <span className="orgx-when" role="cell">
                                                {loggedIn
                                                    ? <><strong>Logged in</strong> · {fmtTime(row.last_login_at)}</>
                                                    : <><strong>Created</strong> · {fmtTime(row.created_at)}</>}
                                            </span>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </SectionCard>
                </AsyncContentRegion>
            )}
        </div>
    );
};

export default OrgDashboard;
