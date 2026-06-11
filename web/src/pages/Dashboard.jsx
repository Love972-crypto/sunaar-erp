import { useEffect, useMemo, useState, useCallback } from 'react';
import { Link } from 'react-router-dom';

import { useAuth } from '../context/AuthContext.jsx';
import { usePageHeaderSet } from '../context/PageHeaderContext.jsx';
import { api } from '../api/client.js';
import {
    IconReports, IconLayers, IconClock, IconCalendar, IconRing,
    IconGem, IconGrid, IconArrowR, IconRefresh, IconRotate,
} from '../components/ui/Icons.jsx';
import { AppButton } from '../components/shared/index.js';
import { compactRs, fullRs, fullN, formatPct } from '../utils/numberFormat.js';
import '../styles/dashboard.css';

const ROLE_GREETING = {
    super_admin:    'Complete executive visibility across the house.',
    admin:          'Revenue, targets and team performance in one command view.',
    branch_manager: 'Your showroom performance and target pace at a glance.',
    manager:        'Daily team movement, targets and customer rhythm.',
    user:           'Your sales, targets and counter performance this month.',
};

/* Category accent by canonical slug — gold/diamond/pjws/others. */
const CAT_ACCENT = {
    'gold-plain':        'var(--color-gold-500)',
    'diamond-jewellery': 'var(--color-info)',
    'diamond':           'var(--color-info)',
    'pjws':              'var(--color-primary)',
    'others':            'var(--color-neutral-400)',
    'other':             'var(--color-neutral-400)',
};

const TARGET_HEADS = [
    { key: 'sale',    label: 'Sale' },
    { key: 'diamond', label: 'Diamond' },
    { key: 'antique', label: 'Antique' },
    { key: 'kitty',   label: 'Kitty' },
];

const MONTH_LABEL = ['January','February','March','April','May','June','July','August','September','October','November','December'];

const monthName = (iso) => {
    if (!iso || typeof iso !== 'string') return '';
    const m = Number(iso.slice(5, 7));
    return MONTH_LABEL[m - 1] || '';
};

/* Growth pill: ▲ green / ▼ red / — flat. */
const Delta = ({ value, label }) => {
    const num = Number(value);
    if (!Number.isFinite(num)) return null;
    const cls = num > 0.05 ? 'is-up' : num < -0.05 ? 'is-down' : 'is-flat';
    const arrow = num > 0.05 ? '▲' : num < -0.05 ? '▼' : '■';
    return (
        <span className={`dash-delta ${cls}`} title={label ? `${label}: ${num.toFixed(1)}%` : undefined}>
            <span className="dash-delta-arrow">{arrow}</span>
            {Math.abs(num).toFixed(1)}%{label ? ` ${label}` : ''}
        </span>
    );
};

/* A single KPI tile. */
const KpiCard = ({ icon, tone, label, value, title, foot }) => (
    <article className="kpi-card dash-kpi">
        <div className="dash-kpi-top">
            <span className="label">{label}</span>
            <span className={`dash-kpi-ic ${tone || ''}`}>{icon}</span>
        </div>
        <div className="dash-kpi-value" title={title}>{value}</div>
        {foot && <div className="dash-kpi-foot">{foot}</div>}
    </article>
);

/* Bar with optional expected-pace marker. pct is the real value (may be
   >100); width is clamped so the fill never overflows the track. */
const Bar = ({ pct, pace, tone }) => {
    const w = Math.max(0, Math.min(100, Number(pct) || 0));
    return (
        <div className="dash-bar">
            <div className={`dash-bar-fill ${tone || ''}`} style={{ width: `${w}%` }} />
            {Number.isFinite(pace) && pace > 0 && pace < 100 && (
                <span className="dash-bar-pace" style={{ left: `${pace}%` }} title={`Expected pace ${pace.toFixed(0)}%`} />
            )}
        </div>
    );
};

const SkeletonStrip = () => (
    <section className="kpi-grid">
        {Array.from({ length: 5 }).map((_, i) => (
            <article key={i} className="kpi-card dash-kpi">
                <div className="dash-sk dash-sk-line dash-sk-line--lead" />
                <div className="dash-sk dash-sk-value" />
                <div className="dash-sk dash-sk-line dash-sk-line--foot" />
            </article>
        ))}
    </section>
);

export const Dashboard = () => {
    const { user } = useAuth();
    const role = user?.role;
    const isExec    = role === 'super_admin' || role === 'admin';
    const isManager = role === 'branch_manager' || role === 'manager';

    usePageHeaderSet({
        label: 'Home',
        title: 'Dashboard',
        tag: ROLE_GREETING[role] || 'Your console is ready.',
    });

    const [insights, setInsights] = useState(null);
    const [pulse,    setPulse]    = useState(null);
    const [targets,  setTargets]  = useState(null);
    const [status,   setStatus]   = useState('loading');  // loading | ready | error

    const load = useCallback(() => {
        let alive = true;
        setStatus('loading');
        Promise.allSettled([
            api.get('/sales/insights'),
            api.get('/sales/pulse'),
            api.get('/targets/dashboard'),
        ]).then(([ins, pul, tar]) => {
            if (!alive) return;
            const insData = ins.status === 'fulfilled' ? ins.value.data : null;
            if (!insData) { setStatus('error'); return; }
            setInsights(insData);
            setPulse(pul.status === 'fulfilled' ? pul.value.data : null);
            setTargets(tar.status === 'fulfilled' ? tar.value.data : null);
            setStatus('ready');
        });
        return () => { alive = false; };
    }, []);

    useEffect(load, [load]);

    const totals = insights?.totals;

    /* Today = the most recent day in the daily trend (matches range.to). */
    const today = useMemo(() => {
        const dt = insights?.dailyTrend || [];
        if (!dt.length) return null;
        return dt.find((d) => d.date === insights?.range?.to) || dt[0];
    }, [insights]);

    /* Expected pace: where we "should" be today (day-of-month / days-in-month). */
    const pace = useMemo(() => {
        const to = insights?.range?.to;
        if (!to) return null;
        const [y, m, d] = to.split('-').map(Number);
        if (!y || !m || !d) return null;
        const daysInMonth = new Date(y, m, 0).getDate();
        return daysInMonth ? (d / daysInMonth) * 100 : null;
    }, [insights]);

    /* Company (or branch, server-scoped) target totals, summed per head. */
    const headTotals = useMemo(() => {
        const stores = targets?.stores || [];
        return TARGET_HEADS.map(({ key, label }) => {
            let t = 0, a = 0, seen = false;
            for (const s of stores) {
                const h = s.heads?.[key];
                if (!h) continue;
                seen = true;
                t += Number(h.target) || 0;
                a += Number(h.actual) || 0;
            }
            return { key, label, target: t, actual: a, pct: t > 0 ? (a / t) * 100 : null, seen };
        }).filter((h) => h.seen);
    }, [targets]);

    const saleHead = headTotals.find((h) => h.key === 'sale') || null;

    const categories = insights?.categories || [];
    const branches   = insights?.branches || [];
    const rsos       = insights?.rsos || [];

    const periodLabel = insights?.range
        ? `${monthName(insights.range.to)} ${insights.range.to.slice(0, 4)}`
        : '';
    const asOfLabel = insights?.range?.to
        ? `as of ${Number(insights.range.to.slice(8, 10))} ${monthName(insights.range.to).slice(0, 3)}`
        : '';

    /* Which "people/places" panel to show, by role. */
    const leaderTitle = isExec ? 'Branch performance' : isManager ? 'Team — top RSOs' : 'My contribution';
    const leaderRows  = isExec ? branches : rsos;
    const leaderTotal = totals?.value || 0;
    const leaderHref  = isExec ? '/sales/dashboard' : '/sales/dashboard';

    return (
        <div className="page dashboard-page">
            {/* ── Greeting ── */}
            <section className="greet rise d1">
                <div className="dash-greet-row">
                    <div className="dash-greet-copy">
                        <div className="label">
                            {user?.branch_name ? `Branch · ${user.branch_name}` : 'Sunaar ERP · Executive Console'}
                        </div>
                        <h1 className="name">Hello, {user?.full_name?.split(' ')[0] || 'there'}</h1>
                        <p className="tag">{ROLE_GREETING[role] || 'Your console is ready.'}</p>
                    </div>
                    {periodLabel && (
                        <span className="dash-period">
                            <IconCalendar size={13} />
                            {periodLabel}{asOfLabel ? ` · ${asOfLabel}` : ''}
                        </span>
                    )}
                </div>

                <div className="dash-actions">
                    <Link to="/sales/dashboard" className="btn btn-primary">
                        <IconReports size={14} /> Sales Dashboard
                    </Link>
                    <Link to="/targets" className="btn btn-ghost">
                        <IconLayers size={14} /> Target vs Achievement
                    </Link>
                    {role === 'super_admin' && (
                        <Link to="/crm/dashboard" className="btn btn-ghost">
                            <IconRing size={14} /> CRM
                        </Link>
                    )}
                </div>
            </section>

            {/* ── Loading ── */}
            {status === 'loading' && (
                <>
                    <SkeletonStrip />
                    <div className="panel"><div className="dash-sk dash-sk-row" /><div className="dash-sk dash-sk-row" /><div className="dash-sk dash-sk-row" /></div>
                </>
            )}

            {/* ── Error ── */}
            {status === 'error' && (
                <div className="panel">
                    <div className="dash-state">
                        <IconRotate size={28} />
                        <h3>Couldn’t load your dashboard</h3>
                        <p>The sales service didn’t respond. Check your connection and try again.</p>
                        <AppButton variant="primary" size="md" icon={<IconRefresh size={14} />} onClick={load}>
                            Retry
                        </AppButton>
                    </div>
                </div>
            )}

            {/* ── Ready ── */}
            {status === 'ready' && (
                <>
                    {/* KPI strip */}
                    <section className="kpi-grid rise d2">
                        <KpiCard
                            label={`Revenue · ${periodLabel.split(' ')[0] || 'MTD'}`}
                            tone="is-accent"
                            icon={<IconReports size={16} />}
                            value={compactRs(totals?.value)}
                            title={fullRs(totals?.value)}
                            foot={pulse?.growth && (
                                <>
                                    <Delta value={pulse.growth.mom?.value} label="MoM" />
                                    <Delta value={pulse.growth.yoy?.value} label="YoY" />
                                </>
                            )}
                        />
                        {saleHead && (
                            <KpiCard
                                label="Target progress"
                                icon={<IconLayers size={16} />}
                                value={saleHead.pct != null ? formatPct(saleHead.pct) : '—'}
                                title={`${fullRs(saleHead.actual)} of ${fullRs(saleHead.target)}`}
                                foot={
                                    <div className="dash-kpi-progress">
                                        <Bar
                                            pct={saleHead.pct}
                                            pace={pace}
                                            tone={pace != null && saleHead.pct != null && saleHead.pct < pace ? 'is-warn' : ''}
                                        />
                                        <span className="dash-kpi-sub">
                                            {compactRs(saleHead.actual)} of {compactRs(saleHead.target)} target
                                            {pace != null && saleHead.pct != null
                                                ? saleHead.pct >= pace ? ' · on pace' : ' · behind pace'
                                                : ''}
                                        </span>
                                    </div>
                                }
                            />
                        )}
                        {today && (
                            <KpiCard
                                label="Today’s sales"
                                tone="is-info"
                                icon={<IconClock size={16} />}
                                value={compactRs(today.value)}
                                title={fullRs(today.value)}
                                foot={<span className="dash-kpi-sub">{fullN(today.bills)} bills · {fullN(today.pieces)} pieces</span>}
                            />
                        )}
                        <KpiCard
                            label="Bills · MTD"
                            icon={<IconGrid size={16} />}
                            value={fullN(totals?.bills)}
                            foot={<span className="dash-kpi-sub">{fullN(totals?.pieces)} pieces sold</span>}
                        />
                        <KpiCard
                            label="Avg ticket"
                            icon={<IconGem size={16} />}
                            value={compactRs(totals?.avgTicket)}
                            title={fullRs(totals?.avgTicket)}
                            foot={<span className="dash-kpi-sub">across {fullN(totals?.branches)} branches · {fullN(totals?.rsos)} RSOs</span>}
                        />
                    </section>

                    {/* Target heads + Category mix */}
                    <div className="dash-2col rise d3">
                        <section className="panel">
                            <div className="dash-panel-head">
                                <h3>Target vs achievement</h3>
                                <Link to="/targets" className="dash-panel-link">View all <IconArrowR size={12} /></Link>
                            </div>
                            {headTotals.length ? (
                                <div>
                                    {headTotals.map((h) => (
                                        <div className="dash-srow" key={h.key}>
                                            <div className="dash-srow-head">
                                                <span className="dash-srow-name"><span>{h.label}</span></span>
                                                <span className="dash-srow-val">
                                                    {compactRs(h.actual)}
                                                    <em>/ {compactRs(h.target)}</em>
                                                    <span className="dash-delta is-flat dash-progress-pct">
                                                        {h.pct != null ? formatPct(h.pct) : '—'}
                                                    </span>
                                                </span>
                                            </div>
                                            <Bar
                                                pct={h.pct}
                                                pace={h.key === 'sale' ? pace : null}
                                                tone={pace != null && h.pct != null && h.pct < pace ? 'is-warn' : ''}
                                            />
                                        </div>
                                    ))}
                                </div>
                            ) : (
                                <div className="dash-state">
                                    <p>No target scheme set for this month yet.</p>
                                    {isExec && <Link to="/targets/set/showroom" className="btn btn-ghost"><IconLayers size={14} /> Set targets</Link>}
                                </div>
                            )}
                        </section>

                        <section className="panel">
                            <div className="dash-panel-head">
                                <h3>Category mix</h3>
                                <span className="dash-panel-meta">{periodLabel.split(' ')[0]}</span>
                            </div>
                            {categories.length ? (
                                <div>
                                    {categories.map((c) => (
                                        <div className="dash-srow" key={c.slug || c.key}>
                                            <div className="dash-srow-head">
                                                <span className="dash-srow-name">
                                                    <span className="dash-swatch" style={{ background: CAT_ACCENT[c.slug] || 'var(--color-neutral-400)' }} />
                                                    <span>{c.label}</span>
                                                </span>
                                                <span className="dash-srow-val">
                                                    {compactRs(c.value)}<em>{formatPct(c.pct)}</em>
                                                </span>
                                            </div>
                                            <Bar pct={c.pct} tone="is-accent" />
                                        </div>
                                    ))}
                                </div>
                            ) : (
                                <div className="dash-state"><p>No sales recorded this month yet.</p></div>
                            )}
                        </section>
                    </div>

                    {/* Leaderboard (branches / RSOs / self) */}
                    {leaderRows.length > 0 && (
                        <section className="panel dash-section rise d4">
                            <div className="dash-panel-head">
                                <h3>{leaderTitle}</h3>
                                <Link to={leaderHref} className="dash-panel-link">Open Sales <IconArrowR size={12} /></Link>
                            </div>
                            <div>
                                {leaderRows.slice(0, isExec ? 8 : 6).map((row, i) => {
                                    const share = leaderTotal > 0 ? (row.value / leaderTotal) * 100 : 0;
                                    return (
                                        <div className="dash-srow" key={row.code || row.name || i}>
                                            <div className="dash-srow-head">
                                                <span className="dash-srow-name">
                                                    <span className={`dash-rank-num ${i === 0 ? 'is-top' : ''}`}>{i + 1}</span>
                                                    <span>{row.name}{row.code ? ` · ${row.code}` : ''}</span>
                                                </span>
                                                <span className="dash-srow-val">
                                                    {compactRs(row.value)}
                                                    <em>{formatPct(row.pct != null ? row.pct : share)}</em>
                                                </span>
                                            </div>
                                            <Bar pct={row.pct != null ? row.pct : share} />
                                        </div>
                                    );
                                })}
                            </div>
                        </section>
                    )}
                </>
            )}
        </div>
    );
};

export default Dashboard;
