import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';

import { orgApi } from '../../api/org.js';
import { AppButton, EntityEmptyState } from '../../components/shared/index.js';
import { AsyncContentRegion } from '../../components/ui/AsyncContentRegion.jsx';
import {
    IconLogin, IconClock, IconArrowR, IconRefresh,
} from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';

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

const fmtN = (value) => Number(value || 0).toLocaleString('en-IN');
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

const DashboardSkeleton = () => (
    <div className="org-dash-skeleton" aria-hidden>
        <div className="org-dash-skeleton__grid">
            {Array.from({ length: 4 }).map((_, index) => (
                <span key={index} className="org-dash-skeleton__card" />
            ))}
        </div>
        <div className="org-dash-skeleton__panels">
            <span />
            <span />
            <span className="is-wide" />
        </div>
    </div>
);

const MetricCard = ({ label, value, hint, to, icon, tone }) => (
    <Link to={to} className="org-metric-card" data-tone={tone}>
        <span className="org-metric-card__copy">
            <strong>{fmtN(value)}</strong>
            <span className="org-metric-card__label">{label}</span>
            <span className="org-metric-card__hint">{hint}</span>
        </span>
        <span className="org-metric-card__icon" aria-hidden>{icon}</span>
        <span className="org-metric-card__arrow" aria-hidden>
            <IconArrowR size={14} />
        </span>
    </Link>
);

const DistributionPanel = ({ title, hint, rows, emptyText }) => {
    const total = useMemo(() => rows.reduce((sum, row) => sum + Number(row.count || 0), 0), [rows]);

    return (
        <section className="org-dashboard-panel">
            <div className="org-dashboard-panel__head">
                <h2>{title}</h2>
                <p>{hint}</p>
            </div>
            {rows.length === 0 ? (
                <div className="org-dashboard-mini-empty">{emptyText}</div>
            ) : (
                <div className="org-distribution-list">
                    {rows.map((row) => {
                        const value = Number(row.count || 0);
                        return (
                            <div key={row.key} className="org-distribution-row">
                                <span className={`pill ${row.pillClass}`}>{row.label}</span>
                                <progress
                                    className="org-distribution-meter"
                                    value={value}
                                    max={Math.max(total, 1)}
                                    aria-label={`${row.label}: ${fmtN(value)}`}
                                />
                                <strong>{fmtN(value)}</strong>
                            </div>
                        );
                    })}
                </div>
            )}
        </section>
    );
};

const RecentActivityPanel = ({ rows }) => (
    <section className="org-dashboard-panel org-dashboard-panel--wide">
        <div className="org-dashboard-panel__head org-dashboard-panel__head--inline">
            <div>
                <h2><IconClock size={14} /> Recent activity</h2>
                <p>Latest user account creates and logins.</p>
            </div>
            <Link to="/org/users" className="org-dashboard-link">
                View users <IconArrowR size={13} />
            </Link>
        </div>

        {rows.length === 0 ? (
            <div className="org-dashboard-mini-empty">No activity yet.</div>
        ) : (
            <div className="org-activity-list">
                {rows.map((row) => {
                    const pill = ROLE_PILL[row.role] || { label: row.role, cls: 'pill-light' };
                    const loggedIn = row.last_login_at && new Date(row.last_login_at) > new Date(row.created_at);
                    return (
                        <article key={`${row.account_type}-${row.id}`} className="org-activity-row">
                            <span className="org-activity-row__icon" aria-hidden>
                                <IconLogin size={14} />
                            </span>
                            <span className="org-activity-row__body">
                                <span className="org-activity-row__title">
                                    <strong>{row.full_name}</strong>
                                    <span className={`pill ${pill.cls}`}>{pill.label}</span>
                                </span>
                                <span className="org-activity-row__sub">
                                    {row.email} · {loggedIn ? `Logged in ${fmtTime(row.last_login_at)}` : `Created ${fmtTime(row.created_at)}`}
                                </span>
                            </span>
                        </article>
                    );
                })}
            </div>
        )}
    </section>
);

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

    const ready = !!data && !loadError;

    return (
        <div className="page org-dashboard-page">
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
                    className="org-dashboard-region"
                    skeleton={<DashboardSkeleton />}
                >
                    <section className="org-metric-grid" aria-label="Organisation totals">
                        <MetricCard
                            label="Branches"
                            value={kpis.branches}
                            hint="Showrooms across the house"
                            to="/org/branches"
                            icon={<IconShowroom size={15} />}
                            tone="blue"
                        />
                        <MetricCard
                            label="Users"
                            value={kpis.users}
                            hint="All role-based accounts"
                            to="/org/users"
                            icon={<IconUsersGroup size={15} />}
                            tone="green"
                        />
                        <MetricCard
                            label="Active users"
                            value={kpis.active_users}
                            hint="Currently enabled accounts"
                            to="/org/users"
                            icon={<IconUserActive size={15} />}
                            tone="violet"
                        />
                        <MetricCard
                            label="Categories"
                            value={kpis.categories}
                            hint="Master product categories"
                            to="/org/categories"
                            icon={<IconCategoryStack size={15} />}
                            tone="orange"
                        />
                    </section>

                    <section className="org-dashboard-panels" aria-label="Organisation breakdowns">
                        <DistributionPanel
                            title="Users by role"
                            hint="Operational employee distribution by access level."
                            rows={roleRows}
                            emptyText="No employee users yet."
                        />
                        <DistributionPanel
                            title="Categories by main"
                            hint="Master buckets and their category counts."
                            rows={categoryRows}
                            emptyText="No categories yet."
                        />
                        <RecentActivityPanel rows={data?.recent_activities || []} />
                    </section>
                </AsyncContentRegion>
            )}
        </div>
    );
};

export default OrgDashboard;
