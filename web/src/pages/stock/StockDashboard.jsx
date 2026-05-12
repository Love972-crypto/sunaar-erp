import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';

import { stockApi } from '../../api/stock.js';
import {
    IconBox, IconLayers, IconRing, IconGem, IconCircle, IconClock,
    IconCalendar, IconRotate,
} from '../../components/ui/Icons.jsx';
import { Pagination } from '../../components/ui/Pagination.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';

const todayYMD = () => new Date().toISOString().slice(0, 10);
const PAGE_SIZE = 20;

const fmtN = (n) => Number(n || 0).toLocaleString('en-IN');
const fmtTime = (s) => {
    if (!s) return '-';
    const d = new Date(s);
    return d.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
};

const BUCKETS = [
    { key: 'gold-plain', label: 'Gold Plain', icon: IconRing,   to: '/stock/gold-plain' },
    { key: 'diamond',    label: 'Diamond',    icon: IconGem,    to: '/stock/diamond'    },
    { key: 'pjws',       label: 'PJWS',       icon: IconCircle, to: '/stock/pjws'       },
    { key: 'other',      label: 'Other',      icon: IconBox,    to: '/stock/other'      },
];

export const StockDashboard = () => {
    const [date, setDate]       = useState(todayYMD());
    const [data, setData]       = useState(null);
    const [busy, setBusy]       = useState(false);
    const [branchPage, setBranchPage] = useState(1);

    const load = async (d) => {
        setBusy(true);
        try {
            const res = await stockApi.summary(d);
            setData(res);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load summary.'));
        } finally { setBusy(false); }
    };

    useEffect(() => { load(date); /* eslint-disable-line */ }, [date]);
    useEffect(() => { setBranchPage(1); }, [date, data?.byBranch?.length]);

    const branchRows = useMemo(() => {
        const rows = data?.byBranch || [];
        const start = (branchPage - 1) * PAGE_SIZE;
        return rows.slice(start, start + PAGE_SIZE);
    }, [data, branchPage]);

    return (
        <div className="page">
            <section className="greet rise d1">
                <div className="label"><IconLayers size={11}/> Stock - Dashboard</div>
                <h1 className="name">Stock Overview</h1>
                <p className="tag">Day-wise stock snapshot for every branch. Refresh from Reports console to update today.</p>
            </section>

            <section className="rise d2" style={{ display: 'flex', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap', marginBottom: 18 }}>
                <label className="date-field">
                    <span><IconCalendar size={11}/> &nbsp;Snapshot date</span>
                    <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
                </label>
                <button className="btn btn-ghost" onClick={() => load(date)} disabled={busy}
                        style={{ padding: '11px 16px', fontSize: 11 }}>
                    <IconRotate size={13}/> {busy ? 'Loading...' : 'Refresh'}
                </button>

                {data?.lastRun && (
                    <div style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 10,
                                  padding: '8px 14px', borderRadius: 999,
                                  background: 'rgba(54,69,79,0.06)',
                                  border: '1px solid rgba(54,69,79,0.16)',
                                  fontFamily: 'var(--font)', fontSize: 11,
                                  letterSpacing: '0.18em', textTransform: 'uppercase',
                                  color: 'var(--text-soft)' }}>
                        <IconClock size={12} /> Last run - {data.lastRun.source} - {fmtTime(data.lastRun.created_at)}
                    </div>
                )}
            </section>

            {/* Top KPIs */}
            <section className="kpi-grid rise d2" style={{ marginBottom: 18 }}>
                <article className="kpi-card">
                    <div className="label">Total tags</div>
                    <div className="value">{fmtN(data?.overall?.total_count)}</div>
                    <p className="hint">Unique stock tags counted on {date}.</p>
                </article>
                <article className="kpi-card">
                    <div className="label">Branches</div>
                    <div className="value">{fmtN(data?.overall?.branch_count)}</div>
                    <p className="hint">Branches contributing stock that day.</p>
                </article>
                <article className="kpi-card">
                    <div className="label">Categories</div>
                    <div className="value">{fmtN(data?.overall?.category_count)}</div>
                    <p className="hint">Distinct category labels detected.</p>
                </article>
                <article className="kpi-card">
                    <div className="label">Last refresh</div>
                    <div className="value" style={{ fontSize: 18, letterSpacing: '0.02em', lineHeight: 1.2 }}>
                        {data?.lastRun ? `${data.lastRun.source.toUpperCase()}` : '-'}
                    </div>
                    <p className="hint">{data?.lastRun ? `${fmtN(data.lastRun.inserted)} inserted - ${fmtN(data.lastRun.skipped)} skipped` : 'No refresh yet for this date.'}</p>
                </article>
            </section>

            {/* Bucket cards */}
            <section className="rise d3" style={{ marginBottom: 18 }}>
                <h3 style={{ margin: '0 0 12px',
                             fontFamily: 'var(--font)', fontWeight: 600,
                             fontSize: 12, letterSpacing: '0.32em',
                             textTransform: 'uppercase', color: 'var(--text-muted)' }}>
                    By category
                </h3>
                <div className="kpi-grid">
                    {BUCKETS.map((b) => {
                        const Icon = b.icon;
                        const count = data?.buckets?.[b.key] ?? 0;
                        return (
                            <Link key={b.key} to={b.to} className="kpi-card bucket-card">
                                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                    <span className="bucket-icon"><Icon size={16}/></span>
                                    <span className="label">{b.label}</span>
                                </div>
                                <div className="value">{fmtN(count)}</div>
                                <p className="hint">Open {b.label} stock for {date} &gt;</p>
                            </Link>
                        );
                    })}
                </div>
            </section>

            {/* Branch breakdown */}
            <section className="rise d3 panel">
                <h3>By branch</h3>
                <p>Per-branch stock count on {date}.</p>
                <div className="table-wrap" style={{ marginTop: 12, maxHeight: 320 }}>
                    <table className="data-table">
                        <thead><tr><th>Branch</th><th className="num">Count</th></tr></thead>
                        <tbody>
                            {branchRows.map((r, i) => (
                                <tr key={i}>
                                    <td>{r.branch_code}</td>
                                    <td className="num">{fmtN(r.count)}</td>
                                </tr>
                            ))}
                            {!data?.byBranch?.length && (
                                <tr><td colSpan={2} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>
                                    No data for this date.
                                </td></tr>
                            )}
                        </tbody>
                    </table>
                </div>
                <Pagination
                    page={branchPage}
                    pages={Math.max(1, Math.ceil((data?.byBranch?.length || 0) / PAGE_SIZE))}
                    total={data?.byBranch?.length || 0}
                    perPage={PAGE_SIZE}
                    onPage={setBranchPage}
                />
            </section>
        </div>
    );
};

export default StockDashboard;
