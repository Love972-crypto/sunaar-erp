import { useEffect, useMemo, useState, Fragment } from 'react';
import { useParams, useSearchParams, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { salesApi } from '../../api/sales.js';
import {
    IconArrowL, IconCalendar, IconRotate, IconDownload,
    IconChevR, IconChevD, IconCircle,
} from '../../components/ui/Icons.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { canExportStock } from '../../utils/permissions.js';
import { toCsv, downloadCsv } from '../../utils/csv.js';
import { compactRs, fullRs, prettyMonth } from '../../utils/numberFormat.js';

const fmtN     = (n) => Number(n || 0).toLocaleString('en-IN');
const fmtRs    = (n) => compactRs(n);
const fmtRsFull = (n) => fullRs(n);
const todayYMD = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const firstOfMonth = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
};

const CAT_META = {
    'gold-plain':        { label: 'Gold Plain', color: '#c89537' },
    'diamond-jewellery': { label: 'Diamond',    color: '#4f46e5' },
    'pjws':              { label: 'PJWS',       color: '#e11d48' },
    'others':            { label: 'Others',     color: '#64748b' },
};
const CAT_ORDER = ['gold-plain', 'diamond-jewellery', 'pjws', 'others'];
const CAT_LABEL = (slug) => CAT_META[slug]?.label || slug;
const CAT_COLOR = (slug) => CAT_META[slug]?.color || '#999';

const CategoryMixBar = ({ cats = [], height = 10 }) => {
    const total = cats.reduce((acc, c) => acc + (c.value || 0), 0);
    if (total <= 0) return <div style={{ height, background: '#eef0f3', borderRadius: 999 }} />;
    return (
        <div style={{ display: 'flex', height, borderRadius: 999, overflow: 'hidden', background: '#eef0f3' }}>
            {CAT_ORDER.map((slug) => {
                const c = cats.find((x) => x.slug === slug);
                const pct = c?.pct ?? ((c?.value || 0) / total) * 100;
                if (!pct) return null;
                return (
                    <div key={slug}
                         title={`${CAT_LABEL(slug)} ${Number(pct).toFixed(1)}% · ${fmtRsFull(c?.value)}`}
                         style={{ width: `${pct}%`, background: CAT_COLOR(slug) }} />
                );
            })}
        </div>
    );
};
const CategoryMixLegend = ({ cats = [] }) => (
    <div style={{
        display: 'flex', flexWrap: 'wrap', gap: 14, marginTop: 6,
        fontSize: 11, color: 'var(--text-muted)', fontFamily: 'var(--font)',
    }}>
        {CAT_ORDER.map((slug) => {
            const c = cats.find((x) => x.slug === slug);
            if (!c || c.value <= 0) return null;
            return (
                <span key={slug} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <span style={{ width: 8, height: 8, borderRadius: 2,
                                   background: CAT_COLOR(slug), display: 'inline-block' }} />
                    <strong style={{ color: 'var(--text)' }}>{CAT_LABEL(slug)}</strong>
                    <span title={fmtRsFull(c.value)}>{fmtRs(c.value)}</span>
                    <span>·</span>
                    <span>{Number(c.pct).toFixed(1)}%</span>
                </span>
            );
        })}
    </div>
);

/* ═══════════════════════════════════════════════════════════════════════ */

export const SalesBranchDetail = () => {
    const { code }   = useParams();
    const navigate   = useNavigate();
    const { user }   = useAuth();
    const allowExport = canExportStock(user);

    const [searchParams, setSearchParams] = useSearchParams();
    const [from, setFrom] = useState(searchParams.get('from') || firstOfMonth());
    const [to, setTo]     = useState(searchParams.get('to')   || todayYMD());

    useEffect(() => {
        const sp = new URLSearchParams(searchParams);
        sp.set('from', from); sp.set('to', to);
        setSearchParams(sp, { replace: true });
        // eslint-disable-next-line
    }, [from, to]);

    const [data, setData] = useState(null);
    const [busy, setBusy] = useState(false);
    const [openMonths, setOpenMonths] = useState({});

    const load = async () => {
        setBusy(true);
        try {
            const d = await salesApi.branchDetail(decodeURIComponent(code), { from, to });
            setData(d);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load branch profile.'));
        } finally { setBusy(false); }
    };
    useEffect(() => { load(); /* eslint-disable-line */ }, [code, from, to]);

    const toggleMonth = (m) => setOpenMonths((s) => ({ ...s, [m]: !s[m] }));
    const openRso = (name) => {
        if (!name || name === '(UNASSIGNED)') return;
        navigate(`/sales/rso/${encodeURIComponent(name)}?from=${from}&to=${to}`);
    };

    /* Trend with TOTAL row (trend already comes newest-first). */
    const trendWithTotal = useMemo(() => {
        const list = data?.trend || [];
        const tot  = list.reduce(
            (acc, r) => ({
                pieces: acc.pieces + (r.pieces || 0),
                bills:  acc.bills  + (r.bills  || 0),
                value:  acc.value  + (r.value  || 0),
            }),
            { pieces: 0, bills: 0, value: 0 },
        );
        const avgTicket = tot.bills > 0 ? tot.value / tot.bills : 0;
        return { list, total: { ...tot, avgTicket } };
    }, [data?.trend]);

    const exportTrendCsv = () => {
        if (!allowExport || !trendWithTotal.list.length) return;
        const rows = trendWithTotal.list.map((t) => ({
            month: t.month, label: prettyMonth(t.month),
            pieces: t.pieces, bills: t.bills, value: t.value,
            gold:  t.byCategory?.find((c) => c.slug === 'gold-plain')?.value || 0,
            dmd:   t.byCategory?.find((c) => c.slug === 'diamond-jewellery')?.value || 0,
            pjws:  t.byCategory?.find((c) => c.slug === 'pjws')?.value || 0,
            other: t.byCategory?.find((c) => c.slug === 'others')?.value || 0,
        }));
        const fmt0 = (n) => String(Math.round(Number(n) || 0));
        const cols = [
            { key: 'month',  label: 'Month' },
            { key: 'label',  label: 'Pretty' },
            { key: 'pieces', label: 'Pieces', format: fmt0 },
            { key: 'bills',  label: 'Bills',  format: fmt0 },
            { key: 'value',  label: 'Total ₹', format: fmt0 },
            { key: 'gold',   label: 'Gold ₹',  format: fmt0 },
            { key: 'dmd',    label: 'Dmd ₹',   format: fmt0 },
            { key: 'pjws',   label: 'PJWS ₹',  format: fmt0 },
            { key: 'other',  label: 'Other ₹', format: fmt0 },
        ];
        downloadCsv(`branch-${code}-13m-trend.csv`, toCsv(rows, cols));
    };

    return (
        <div className="page sales-page sales-branch-detail-page">
            <button type="button" className="btn btn-ghost"
                    onClick={() => navigate(-1)}
                    style={{ marginBottom: 14, padding: '8px 14px', fontSize: 11 }}>
                <IconArrowL size={13}/> Back to dashboard
            </button>

            <section className="greet rise d1">
                <div className="label"><IconCircle size={11}/> &nbsp;Sales - Showroom Profile</div>
                <h1 className="name">
                    {decodeURIComponent(code || '')}
                    {data?.name && <span style={{ color: 'var(--text-muted)', fontWeight: 400, marginLeft: 10 }}>— {data.name}</span>}
                </h1>
                <p className="tag">
                    Showroom-level pulse — 13-month trend with main-category mix, top RSOs at this branch,
                    sub-categories sold. Drill into any RSO for their full profile.
                </p>
            </section>

            <section className="rise d2" style={{ display: 'flex', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap', marginBottom: 18 }}>
                <label className="date-field">
                    <span><IconCalendar size={11}/> &nbsp;From</span>
                    <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
                </label>
                <label className="date-field">
                    <span><IconCalendar size={11}/> &nbsp;To</span>
                    <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
                </label>
                <button className="btn btn-ghost" onClick={load} disabled={busy}
                        style={{ padding: '11px 16px', fontSize: 11 }}>
                    <IconRotate size={13}/> {busy ? 'Loading…' : 'Refresh'}
                </button>
            </section>

            <section className="kpi-grid rise d2" style={{ marginBottom: 18 }}>
                <article className="kpi-card">
                    <div className="label">Sale value</div>
                    <div className="value" title={fmtRsFull(data?.totals?.value)}>{fmtRs(data?.totals?.value)}</div>
                    <p className="hint">In selected range.</p>
                </article>
                <article className="kpi-card">
                    <div className="label">Pieces</div>
                    <div className="value">{fmtN(data?.totals?.pieces)}</div>
                    <p className="hint">Tag line items.</p>
                </article>
                <article className="kpi-card">
                    <div className="label">Bills</div>
                    <div className="value">{fmtN(data?.totals?.bills)}</div>
                    <p className="hint">Unique invoices.</p>
                </article>
                <article className="kpi-card">
                    <div className="label">Avg ticket</div>
                    <div className="value" title={fmtRsFull(data?.totals?.avgTicket)}>{fmtRs(data?.totals?.avgTicket)}</div>
                    <p className="hint">Per bill.</p>
                </article>
                <article className="kpi-card">
                    <div className="label">RSOs / Vendors</div>
                    <div className="value">{fmtN(data?.totals?.rsos)} / {fmtN(data?.totals?.vendors)}</div>
                    <p className="hint">Active in range.</p>
                </article>
                <article className="kpi-card">
                    <div className="label">Discount</div>
                    <div className="value" title={fmtRsFull(data?.totals?.discount)}>{fmtRs(data?.totals?.discount)}</div>
                    <p className="hint">Total discount given.</p>
                </article>
            </section>

            <section className="rise d2 panel" style={{ marginBottom: 18 }}>
                <div className="panel-head">
                    <h3>Category Mix ({from} → {to})</h3>
                    <p>Gold / Diamond / PJWS / Others split for this showroom.</p>
                </div>
                <div style={{ padding: '6px 4px 4px' }}>
                    <CategoryMixBar cats={data?.byCategory || []} height={14} />
                    <CategoryMixLegend cats={data?.byCategory || []} />
                </div>
            </section>

            <section className="rise d3 panel" style={{ marginBottom: 18 }}>
                <div className="panel-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: 8 }}>
                    <div>
                        <h3>13-Month Trend</h3>
                        <p>Newest month first. Click a row to see its main-category mix.</p>
                    </div>
                    {allowExport && (
                        <button className="btn-download" onClick={exportTrendCsv} disabled={!trendWithTotal.list.length}>
                            <IconDownload size={13}/> Download CSV
                        </button>
                    )}
                </div>
                <div className="table-wrap">
                    <table className="data-table">
                        <thead>
                            <tr>
                                <th>Month</th>
                                <th className="num">Pieces</th>
                                <th className="num">Bills</th>
                                <th className="num">Sale value</th>
                            </tr>
                        </thead>
                        <tbody>
                            {trendWithTotal.list.map((t) => {
                                const open = !!openMonths[t.month];
                                return (
                                    <Fragment key={t.month}>
                                        <tr style={{ cursor: 'pointer' }} onClick={() => toggleMonth(t.month)}>
                                            <td>
                                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                                                    {open ? <IconChevD size={12}/> : <IconChevR size={12}/>}
                                                    <strong>{prettyMonth(t.month)}</strong>
                                                </span>
                                            </td>
                                            <td className="num">{fmtN(t.pieces)}</td>
                                            <td className="num">{fmtN(t.bills)}</td>
                                            <td className="num" title={fmtRsFull(t.value)}>{fmtRs(t.value)}</td>
                                        </tr>
                                        {open && (
                                            <tr style={{ background: '#fafbfc' }}>
                                                <td colSpan={4}>
                                                    <div style={{ padding: '8px 6px 12px' }}>
                                                        <div style={{ fontSize: 11, color: 'var(--text-muted)',
                                                                       textTransform: 'uppercase', letterSpacing: '0.2em',
                                                                       marginBottom: 8, fontWeight: 600 }}>
                                                            {prettyMonth(t.month)} — category mix
                                                        </div>
                                                        <CategoryMixBar cats={t.byCategory || []} height={10} />
                                                        <CategoryMixLegend cats={t.byCategory || []} />
                                                    </div>
                                                </td>
                                            </tr>
                                        )}
                                    </Fragment>
                                );
                            })}
                            {!trendWithTotal.list.length && (
                                <tr><td colSpan={4} className="empty">No data.</td></tr>
                            )}
                        </tbody>
                        {trendWithTotal.list.length > 0 && (
                            <tfoot>
                                <tr style={{ background: '#f8fafc', fontWeight: 700 }}>
                                    <td><strong>TOTAL (13 months)</strong></td>
                                    <td className="num">{fmtN(trendWithTotal.total.pieces)}</td>
                                    <td className="num">{fmtN(trendWithTotal.total.bills)}</td>
                                    <td className="num" title={fmtRsFull(trendWithTotal.total.value)}>{fmtRs(trendWithTotal.total.value)}</td>
                                </tr>
                            </tfoot>
                        )}
                    </table>
                </div>
            </section>

            {/* Top RSOs at this branch — clickable to RSO detail */}
            <section className="rise d3 panel" style={{ marginBottom: 18 }}>
                <div className="panel-head">
                    <h3>RSO Performance (this branch)</h3>
                    <p>Top sellers at this showroom in the selected range. Click an RSO for their 13-month profile.</p>
                </div>
                <div className="table-wrap">
                    <table className="data-table">
                        <thead>
                            <tr>
                                <th>RSO</th>
                                <th className="num">Pieces</th>
                                <th className="num">Bills</th>
                                <th className="num">Sale value</th>
                                <th className="num">Share</th>
                            </tr>
                        </thead>
                        <tbody>
                            {(data?.rsos || []).map((r, i) => {
                                const clickable = r.name && r.name !== '(UNASSIGNED)';
                                return (
                                    <tr key={r.name || i}
                                        onClick={() => clickable && openRso(r.name)}
                                        style={{ cursor: clickable ? 'pointer' : 'default' }}
                                        title={clickable ? 'Click for 13-month RSO profile' : ''}>
                                        <td><strong style={{ color: clickable ? 'var(--accent)' : 'inherit' }}>{r.name}</strong></td>
                                        <td className="num">{fmtN(r.pieces)}</td>
                                        <td className="num">{fmtN(r.bills)}</td>
                                        <td className="num" title={fmtRsFull(r.value)}>{fmtRs(r.value)}</td>
                                        <td className="num">{r.pct}%</td>
                                    </tr>
                                );
                            })}
                            {!data?.rsos?.length && (
                                <tr><td colSpan={5} className="empty">No RSOs in range.</td></tr>
                            )}
                        </tbody>
                    </table>
                </div>
            </section>

            {/* Sub-category mix */}
            <section className="rise d3 panel" style={{ marginBottom: 18 }}>
                <div className="panel-head">
                    <h3>Product Mix (sub-category)</h3>
                    <p>What this showroom sells most of.</p>
                </div>
                <div className="table-wrap">
                    <table className="data-table">
                        <thead>
                            <tr>
                                <th>Sub-category</th>
                                <th className="num">Pieces</th>
                                <th className="num">Sale value</th>
                                <th className="num">Share</th>
                            </tr>
                        </thead>
                        <tbody>
                            {(data?.subCategories || []).map((s) => (
                                <tr key={s.subcat}>
                                    <td><strong>{s.subcat}</strong></td>
                                    <td className="num">{fmtN(s.pieces)}</td>
                                    <td className="num" title={fmtRsFull(s.value)}>{fmtRs(s.value)}</td>
                                    <td className="num">{s.pct}%</td>
                                </tr>
                            ))}
                            {!data?.subCategories?.length && (
                                <tr><td colSpan={4} className="empty">No data.</td></tr>
                            )}
                        </tbody>
                    </table>
                </div>
            </section>
        </div>
    );
};

export default SalesBranchDetail;
