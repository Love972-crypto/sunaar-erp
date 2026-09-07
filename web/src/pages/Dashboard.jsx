/* Home Dashboard — the first screen after login.
 *
 * Real numbers only: today's sale + MTD (vs LM/LY) from /sales, and the
 * month's TARGET VS ACHIEVEMENT (per-showroom health bars + the user's own
 * RSO targets when applicable) from /targets/dashboard — with a direct
 * "Set Targets" entry for admins (the Sales ↔ Targets connection the owner
 * asked for). Role-gated quick links mirror the sidebar permissions.
 * Styles: styles/dashboard.css (.dbx namespace).
 */

import { useMemo } from 'react';
import { Link } from 'react-router-dom';

import { useAuth } from '../context/AuthContext.jsx';
import { usePageHeaderSet } from '../context/PageHeaderContext.jsx';
import { salesApi } from '../api/sales.js';
import { targetsApi } from '../api/targets.js';
import { useApiQuery, useApiQueries } from '../hooks/useApiQuery.js';
import { compactRs, fullRs, fullN, formatPct, prettyDate } from '../utils/numberFormat.js';
import { AppPagination, KpiCard, BrandLoader, SectionCard } from '../components/shared/index.js';
import { useClientPager } from '../components/shared/useClientPager.js';
import {
    IconTrendUp, IconBox, IconTarget, IconUserCheck, IconCard,
    IconBuilding, IconTruck, IconReports, IconRupee, IconStore,
} from '../components/ui/Icons.jsx';

import '../styles/dashboard.css';

const ymd = (d = new Date()) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const thisMonth = () => ymd().slice(0, 7);

const ROLE_GREETING = {
    super_admin: 'Complete executive visibility across the house.',
    admin: 'Operations, stock and people in one command view.',
    branch_manager: 'Your showroom performance at a glance.',
    manager: 'Daily team movement and customer rhythm.',
    user: 'Your counter and your targets, in one place.',
};

/* health colour for achievement bars */
const healthClass = (pct) => {
    const n = Number(pct) || 0;
    if (n >= 90) return 'is-good';
    if (n >= 60) return 'is-warm';
    return 'is-low';
};

const AchieveBar = ({ pct }) => (
    <span className={`dbx-bar ${healthClass(pct)}`} aria-hidden>
        <span className="dbx-bar__fill" style={{ width: `${Math.max(0, Math.min(100, Number(pct) || 0))}%` }} />
    </span>
);

const QUICK_LINKS = [
    { to: '/sales/dashboard', label: 'Sales Overview', desc: 'Total, showrooms, vendors, RSOs', icon: IconTrendUp,
      roles: ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user'] },
    { to: '/stock/dashboard', label: 'Stock', desc: 'House stock posture', icon: IconBox,
      roles: ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory'] },
    { to: '/targets', label: 'Target vs Achievement', desc: 'Who is on pace this month', icon: IconTarget,
      roles: ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user'] },
    { to: '/targets/incentive-payout', label: 'RSO Incentive (₹)', desc: 'Payout estimate for the month', icon: IconRupee,
      roles: ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user'] },
    { to: '/crm/dashboard', label: 'CRM', desc: 'Walk-ins, conversion, returns', icon: IconUserCheck,
      roles: ['super_admin'] },
    { to: '/payments/dashboard', label: 'Payment Method', desc: 'GEP, SLS, advance, booking', icon: IconCard,
      roles: ['super_admin'] },
    { to: '/org/dashboard', label: 'Organization', desc: 'Branches, users, categories', icon: IconBuilding,
      roles: ['super_admin', 'admin'] },
    { to: '/vendors/dashboard', label: 'Vendors', desc: 'Catalog, approvals, orders', icon: IconTruck,
      roles: ['super_admin', 'admin'] },
    { to: '/reports', label: 'Reports', desc: 'House report centre', icon: IconReports,
      roles: ['super_admin'] },
];

export const Dashboard = () => {
    usePageHeaderSet({ label: 'Home', title: 'Dashboard' });
    const { user } = useAuth();

    const isAdmin = ['super_admin', 'admin'].includes(user?.role);
    const month = thisMonth();
    const todayYmd = ymd();

    /* Sales pulse + today's snapshot — parallel, cached 60s (revisit = instant,
       no loader). The keys vary by date/month, so a new period refetches. */
    const salesQ = useApiQueries([
        { key: ['sales', 'pulse', {}],               fetcher: () => salesApi.pulse({}) },
        { key: ['sales', 'day', { date: todayYmd }], fetcher: () => salesApi.day({ date: todayYmd }) },
    ], { refetchInterval: 60_000 });   // auto-refresh while viewing → new data appears on its own
    const [pulse, today] = salesQ.results;   // `today` = day snapshot (used by the KPI cards below)

    /* Target vs Achievement — best-effort: a failure shows the fallback copy,
       no retry (mirrors the old catch → setTvaErr behaviour). */
    const tvaQ = useApiQuery(
        ['targets', 'dashboard', { month }],
        () => targetsApi.dashboard(month),
        { retry: 0, refetchInterval: 60_000 },
    );
    const tva    = tvaQ.data;
    const tvaErr = tvaQ.error !== null;

    const totals = pulse?.thisMtd?.totals;
    const g = pulse?.growth;

    /* Overall house target (sale head) — sum across visible stores. */
    const overall = useMemo(() => {
        const stores = tva?.stores || [];
        let target = 0, actual = 0;
        for (const s of stores) {
            target += Number(s.heads?.sale?.target) || 0;
            actual += Number(s.heads?.sale?.actual) || 0;
        }
        return { target, actual, pct: target > 0 ? (actual / target) * 100 : null };
    }, [tva]);

    /* The signed-in user's own RSO targets (emp_code keyed). */
    const myRso = useMemo(() => {
        if (!user?.emp_code || !tva?.rsos) return null;
        return tva.rsos.find((r) => String(r.emp_code) === String(user.emp_code)) || null;
    }, [tva, user]);

    const storeRows = useMemo(() => {
        const rows = (tva?.stores || []).map((s) => ({
            code: s.branch_code,
            name: s.branch_name,
            sale: s.heads?.sale || null,
        })).filter((r) => r.sale && Number(r.sale.target) > 0);
        return rows.sort((a, b) => (Number(b.sale.achievement_pct) || 0) - (Number(a.sale.achievement_pct) || 0));
    }, [tva]);
    const storePager = useClientPager(storeRows);

    const links = QUICK_LINKS.filter((l) => l.roles.includes(user?.role));
    const firstName = user?.full_name?.split(' ')[0] || '';

    /* ONE loading state for the whole page (owner rule: never two loaders
       side by side) — content reveals together once pulse AND targets land.
       isPending is true only when nothing is cached yet, so a revisit within
       the cache window renders instantly with no loader. */
    const booting = salesQ.loading || tvaQ.loading;

    return (
        <div className="page dbx">

            {/* ── Greeting strip ── */}
            <div className="dbx-greet">
                <div>
                    <p className="dbx-greet__eyebrow">
                        {user?.branch_name ? `Branch · ${user.branch_name}` : 'Sunaar The Jeweller · Reports Console'}
                    </p>
                    <h2 className="dbx-greet__name">Hello, {firstName}</h2>
                    <p className="dbx-greet__tag">{ROLE_GREETING[user?.role] || 'Your console is ready.'}</p>
                </div>
                <div className="dbx-greet__date">{prettyDate(ymd())}</div>
            </div>

            {booting ? (
                <BrandLoader label="Loading your dashboard…" className="dbx-pageloader" />
            ) : (
            <>
            {/* ── Sales pulse KPIs — by here the booting gate has landed, so
               busySales is false; if the sales API failed we say so instead
               of flashing fake ₹0 cards (owner rule: never invented zeros). */}
            {!pulse && !today ? (
                <div className="dbx-empty">Sales pulse is unavailable right now. Refresh to retry.</div>
            ) : (
                <div className="dbx-kpis">
                    <KpiCard
                        accent="indigo"
                        icon={<IconTrendUp size={16} />}
                        label="Today’s Sale"
                        value={compactRs(today?.totals?.value)}
                        title={fullRs(today?.totals?.value)}
                        sub={`${fullN(today?.totals?.bills)} bills · ${fullN(today?.totals?.pieces)} pcs`}
                    />
                    <KpiCard
                        accent="violet"
                        icon={<IconStore size={16} />}
                        label="This Month (MTD)"
                        value={compactRs(totals?.value)}
                        title={fullRs(totals?.value)}
                        sub={`${fullN(totals?.bills)} bills · ${fullN(totals?.pieces)} pcs`}
                        deltas={[
                            { value: g?.mom?.value, label: 'vs LM' },
                            { value: g?.yoy?.value, label: 'vs LY' },
                        ]}
                    />
                    <KpiCard
                        accent="teal"
                        icon={<IconRupee size={16} />}
                        label="Avg Ticket (MTD)"
                        value={compactRs(totals?.avgTicket)}
                        title={fullRs(totals?.avgTicket)}
                        sub={`${fullN(totals?.rsos)} RSOs active`}
                    />
                    <KpiCard
                        accent="amber"
                        icon={<IconBuilding size={16} />}
                        label="Coverage"
                        value={`${fullN(totals?.branches)} showrooms`}
                        sub={`${fullN(totals?.rsos)} RSOs on the floor`}
                    />
                </div>
            )}

            {/* ── Target vs Achievement (the Sales ↔ Targets connection) ── */}
            <SectionCard
                id="dbx-tva"
                title="Target vs Achievement"
                sub={`Sale head · ${month}`}
                right={
                    <div className="dbx-tva-actions">
                        {isAdmin && (
                            <Link to="/targets/set/showroom" className="dbx-btn dbx-btn--primary">
                                Set Targets
                            </Link>
                        )}
                        <Link to="/targets" className="dbx-btn">Open Dashboard</Link>
                    </div>
                }
            >
                {/* busyTva is false here (booting gate) — straight to content. */}
                {tvaErr || !tva ? (
                    <div className="dbx-empty">Targets are not available for your role.</div>
                ) : storeRows.length === 0 && !myRso ? (
                    <div className="dbx-empty">
                        No targets set for {month}.
                        {isAdmin && <> Use <Link to="/targets/set/showroom">Set Targets</Link> to add them.</>}
                    </div>
                ) : (
                    <>
                        {overall.pct != null && (
                            <div className="dbx-overall">
                                <div className="dbx-overall__meta">
                                    <span className="dbx-overall__label">House total</span>
                                    <span className="dbx-overall__nums" title={`${fullRs(overall.actual)} of ${fullRs(overall.target)}`}>
                                        <strong>{compactRs(overall.actual)}</strong>
                                        <span className="dbx-muted"> / {compactRs(overall.target)}</span>
                                    </span>
                                    <span className={`dbx-pct ${healthClass(overall.pct)}`}>{formatPct(overall.pct)}</span>
                                </div>
                                <AchieveBar pct={overall.pct} />
                            </div>
                        )}

                        {storeRows.length > 0 && (
                            <>
                            <div className="dbx-stores">
                                {storePager.pageRows.map((r) => (
                                    <Link
                                        key={r.code}
                                        to={`/sales/branch/${encodeURIComponent(r.code)}`}
                                        className="dbx-store"
                                        title={`${r.name} — ${fullRs(r.sale.actual)} of ${fullRs(r.sale.target)}`}
                                    >
                                        <span className="dbx-code">{r.code}</span>
                                        <span className="dbx-store__name">{r.name}</span>
                                        <AchieveBar pct={r.sale.achievement_pct} />
                                        <span className="dbx-store__nums">
                                            <strong>{compactRs(r.sale.actual)}</strong>
                                            <span className="dbx-muted"> / {compactRs(r.sale.target)}</span>
                                        </span>
                                        <span className={`dbx-pct ${healthClass(r.sale.achievement_pct)}`}>
                                            {formatPct(r.sale.achievement_pct)}
                                        </span>
                                    </Link>
                                ))}
                            </div>
                            <AppPagination
                                page={storePager.page}
                                pageCount={storePager.pages}
                                totalRecords={storePager.filteredTotal}
                                onChange={storePager.setPage}
                                ariaLabel="Showroom target achievement pagination"
                            />
                            </>
                        )}

                        {myRso && (
                            <div className="dbx-myrso">
                                <p className="dbx-myrso__title">
                                    My targets <span className="dbx-code dbx-code--emp">{myRso.emp_code}</span>
                                </p>
                                <div className="dbx-myrso__grid">
                                    {Object.entries(myRso.heads || {})
                                        .filter(([, h]) => Number(h?.target) > 0)
                                        .map(([head, h]) => (
                                            <div key={head} className="dbx-head">
                                                <span className="dbx-head__name">{head}</span>
                                                <AchieveBar pct={h.achievement_pct} />
                                                <span className="dbx-head__nums" title={`${fullRs(h.actual)} of ${fullRs(h.target)}`}>
                                                    {compactRs(h.actual)}<span className="dbx-muted"> / {compactRs(h.target)}</span>
                                                </span>
                                                <span className={`dbx-pct ${healthClass(h.achievement_pct)}`}>
                                                    {formatPct(h.achievement_pct)}
                                                </span>
                                            </div>
                                        ))}
                                </div>
                            </div>
                        )}
                    </>
                )}
            </SectionCard>

            {/* ── Quick access ── */}
            <div className="dbx-links">
                {links.map((l) => {
                    const Icon = l.icon;
                    return (
                        <Link key={l.to} to={l.to} className="dbx-link">
                            <span className="dbx-link__icon"><Icon size={17} /></span>
                            <span className="dbx-link__body">
                                <span className="dbx-link__label">{l.label}</span>
                                <span className="dbx-link__desc">{l.desc}</span>
                            </span>
                        </Link>
                    );
                })}
            </div>
            </>
            )}
        </div>
    );
};

export default Dashboard;
