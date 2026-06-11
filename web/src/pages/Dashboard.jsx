import { useEffect, useState, useCallback } from 'react';

import { useAuth } from '../context/AuthContext.jsx';
import { api } from '../api/client.js';
import { KpiCard } from '../components/shared/index.js';
import { IconReports, IconLayers, IconClock, IconGrid, IconGem } from '../components/ui/Icons.jsx';
import { compactRs, fullRs, fullN } from '../utils/numberFormat.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/* NOTE: this is a design-language reference for the new colourful + premium
   KpiCard. Once the direction is locked we roll this single component out to
   every page (sales / crm / stock / targets / vendors / payments). */
export const Dashboard = () => {
    const { user } = useAuth();
    const [insights, setInsights] = useState(null);
    const [pulse, setPulse]       = useState(null);
    const [targets, setTargets]   = useState(null);
    const [status, setStatus]     = useState('loading');

    const load = useCallback(() => {
        setStatus('loading');
        Promise.allSettled([
            api.get('/sales/insights'),
            api.get('/sales/pulse'),
            api.get('/targets/dashboard'),
        ]).then(([i, p, t]) => {
            const ins = i.status === 'fulfilled' ? i.value.data : null;
            if (!ins) { setStatus('error'); return; }
            setInsights(ins);
            setPulse(p.status === 'fulfilled' ? p.value.data : null);
            setTargets(t.status === 'fulfilled' ? t.value.data : null);
            setStatus('ready');
        });
    }, []);
    useEffect(load, [load]);

    const totals = insights?.totals;
    const today = insights?.dailyTrend?.find((d) => d.date === insights?.range?.to) || insights?.dailyTrend?.[0];

    let tT = 0, tA = 0;
    (targets?.stores || []).forEach((s) => {
        const h = s.heads?.sale;
        if (h) { tT += Number(h.target) || 0; tA += Number(h.actual) || 0; }
    });
    const targetPct = tT > 0 ? (tA / tT) * 100 : null;
    const period = insights?.range
        ? `${MONTHS[Number(insights.range.to.slice(5, 7)) - 1]} ${insights.range.to.slice(0, 4)}`
        : '';

    return (
        <div className="page">
            <section className="greet rise d1">
                <div className="label">
                    {user?.branch_name ? `Branch · ${user.branch_name}` : 'Sunaar ERP · Executive Console'}
                </div>
                <h1 className="name">Hello, {user?.full_name?.split(' ')[0] || 'there'}</h1>
                <p className="tag">Complete business visibility{period ? ` · ${period}` : ''}.</p>
            </section>

            {status === 'loading' && (
                <section className="kpi-strip rise d2">
                    {Array.from({ length: 5 }).map((_, i) => (
                        <article key={i} className="kpi kpi--violet is-loading">
                            <span className="kpi__bar" />
                            <div className="kpi__sk" style={{ height: '0.8rem', width: '55%' }} />
                            <div className="kpi__sk" style={{ height: '2rem', width: '70%', marginTop: '0.7rem' }} />
                            <div className="kpi__sk" style={{ height: '0.8rem', width: '45%', marginTop: 'auto' }} />
                        </article>
                    ))}
                </section>
            )}

            {status === 'error' && (
                <section className="panel rise d2" style={{ textAlign: 'center', padding: '2.5rem 1rem' }}>
                    <p style={{ marginBottom: '1rem', color: 'var(--color-text-muted)' }}>Couldn’t load your dashboard.</p>
                    <button type="button" className="btn btn-primary" onClick={load}>Retry</button>
                </section>
            )}

            {status === 'ready' && (
                <section className="kpi-strip rise d2">
                    <KpiCard
                        accent="emerald" icon={<IconReports />}
                        label={`Revenue · ${period.split(' ')[0] || 'MTD'}`}
                        value={compactRs(totals?.value)} title={fullRs(totals?.value)}
                        deltas={pulse?.growth ? [
                            { value: pulse.growth.mom?.value, label: 'MoM' },
                            { value: pulse.growth.yoy?.value, label: 'YoY' },
                        ] : []}
                    />
                    <KpiCard
                        accent="violet" icon={<IconLayers />}
                        label="Target progress"
                        value={targetPct != null ? `${targetPct.toFixed(1)}%` : '—'}
                        title={`${fullRs(tA)} of ${fullRs(tT)}`}
                        sub={`${compactRs(tA)} of ${compactRs(tT)} target`}
                    />
                    <KpiCard
                        accent="blue" icon={<IconClock />}
                        label="Today’s sales"
                        value={compactRs(today?.value)} title={fullRs(today?.value)}
                        sub={today ? `${fullN(today.bills)} bills · ${fullN(today.pieces)} pcs` : ''}
                    />
                    <KpiCard
                        accent="amber" icon={<IconGrid />}
                        label="Bills · MTD"
                        value={fullN(totals?.bills)}
                        sub={`${fullN(totals?.pieces)} pieces sold`}
                    />
                    <KpiCard
                        accent="rose" icon={<IconGem />}
                        label="Avg ticket"
                        value={compactRs(totals?.avgTicket)} title={fullRs(totals?.avgTicket)}
                        sub={`${fullN(totals?.branches)} branches · ${fullN(totals?.rsos)} RSOs`}
                    />
                </section>
            )}
        </div>
    );
};

export default Dashboard;
