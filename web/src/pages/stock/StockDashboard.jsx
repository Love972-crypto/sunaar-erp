import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';

import { stockApi } from '../../api/stock.js';
import {
    IconBox, IconLayers, IconRing, IconGem, IconCircle, IconClock,
    IconCalendar, IconRotate, IconSearch, IconDownload,
} from '../../components/ui/Icons.jsx';
import { Pagination } from '../../components/ui/Pagination.jsx';
import { DateDisplayField } from '../../components/ui/DateDisplayField.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { canExportStock } from '../../utils/permissions.js';
import { toCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';

const todayYMD = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const PAGE_SIZE = 20;

const fmtN = (n, digits = 0) =>
    Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: digits });
const fmtTime = (s) => {
    if (!s) return '-';
    const d = new Date(s);
    return d.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
};

const CAT_ICON = {
    'gold-plain': IconRing,
    'diamond':    IconGem,
    'pjws':       IconCircle,
    'other':      IconBox,
};
const CAT_ROUTE = {
    'gold-plain': '/stock/gold-plain',
    'diamond':    '/stock/diamond',
    'pjws':       '/stock/pjws',
    'other':      '/stock/other',
};

/* ─── Mini age bar (Fresh/Aging/Dead horizontal proportions) ────── */
const AgeBar = ({ fresh, aging, dead }) => (
    <div className="age-bar" title={`Fresh ${fresh}%  Aging ${aging}%  Dead ${dead}%`}>
        <div className="ab-seg is-fresh" style={{ width: `${fresh}%` }} />
        <div className="ab-seg is-aging" style={{ width: `${aging}%` }} />
        <div className="ab-seg is-dead"  style={{ width: `${dead}%`  }} />
    </div>
);

/* ─── Overall age donut (by pieces) ─────────────────────────────── */
const OverviewDonut = ({ age, totalPieces }) => {
    if (totalPieces <= 0) return <div className="donut-empty">No stock data.</div>;
    const r = 70, c = 80, circ = 2 * Math.PI * r;
    let offset = 0;
    const arc = (pieces, color, key) => {
        const pct = pieces / totalPieces;
        const len = circ * pct;
        const dash = `${len} ${circ - len}`;
        const off = -offset;
        offset += len;
        return (
            <circle key={key} cx={c} cy={c} r={r} fill="none"
                    stroke={color} strokeWidth="18"
                    strokeDasharray={dash} strokeDashoffset={off}
                    transform={`rotate(-90 ${c} ${c})`} />
        );
    };
    return (
        <div className="donut-wrap">
            <svg viewBox="0 0 160 160" className="donut">
                {arc(age.fresh.pieces, '#16a34a', 'fresh')}
                {arc(age.aging.pieces, '#f59e0b', 'aging')}
                {arc(age.dead.pieces,  '#dc2626', 'dead')}
                <text x={c} y={c - 4}  textAnchor="middle" className="donut-num">{fmtN(totalPieces)}</text>
                <text x={c} y={c + 14} textAnchor="middle" className="donut-unit">total pieces</text>
            </svg>
            <div className="donut-legend">
                <div className="dl-row"><span className="dot is-fresh"/>Fresh &lt; 90 d
                    <strong>{age.fresh.pct}%</strong> <em>{fmtN(age.fresh.pieces)} pcs</em></div>
                <div className="dl-row"><span className="dot is-aging"/>Aging 90-180 d
                    <strong>{age.aging.pct}%</strong> <em>{fmtN(age.aging.pieces)} pcs</em></div>
                <div className="dl-row"><span className="dot is-dead"/>Dead &gt; 180 d
                    <strong>{age.dead.pct}%</strong> <em>{fmtN(age.dead.pieces)} pcs</em></div>
            </div>
        </div>
    );
};

export const StockDashboard = () => {
    const { user } = useAuth();
    const allowExport = canExportStock(user);

    const [date, setDate]               = useState(todayYMD());
    const [data, setData]               = useState(null);     // overview-insights
    const [summary, setSummary]         = useState(null);     // legacy summary for lastRun + recentDays
    const [busy, setBusy]               = useState(false);

    /* Branch list (paginated, searchable, sortable) */
    const [br, setBr]                   = useState(null);
    const [brPage, setBrPage]           = useState(1);
    const [brPerPage, setBrPerPage]     = useState(PAGE_SIZE);
    const [brQ, setBrQ]                 = useState('');
    const [brDebouncedQ, setBrDQ]       = useState('');
    const [brSortBy, setBrSortBy]       = useState('pieces');
    const [busyBr, setBusyBr]           = useState(false);

    /* Vendor list (paginated, with per-cat dead breakdown) */
    const [vn, setVn]                   = useState(null);
    const [vnPage, setVnPage]           = useState(1);
    const [vnPerPage, setVnPerPage]     = useState(PAGE_SIZE);
    const [vnQ, setVnQ]                 = useState('');
    const [vnDebouncedQ, setVnDQ]       = useState('');
    const [vnSortBy, setVnSortBy]       = useState('pieces');
    const [busyVn, setBusyVn]           = useState(false);

    const [busyExport, setBusyExport]   = useState(null);

    const load = async (d) => {
        setBusy(true);
        try {
            const [o, s] = await Promise.all([
                stockApi.overview(d),
                stockApi.summary(d),
            ]);
            setData(o);
            setSummary(s);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load overview.'));
        } finally { setBusy(false); }
    };

    const loadBr = async (nextPage = brPage) => {
        setBusyBr(true);
        try {
            const res = await stockApi.overviewBranches({
                date, page: nextPage, perPage: brPerPage,
                q: brDebouncedQ, sortBy: brSortBy,
            });
            setBr(res);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load showrooms.'));
        } finally { setBusyBr(false); }
    };

    const loadVn = async (nextPage = vnPage) => {
        setBusyVn(true);
        try {
            const res = await stockApi.overviewVendors({
                date, page: nextPage, perPage: vnPerPage,
                q: vnDebouncedQ, sortBy: vnSortBy,
            });
            setVn(res);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load vendors.'));
        } finally { setBusyVn(false); }
    };

    const handleBrPage = (nextPage) => {
        setBrPage(nextPage);
        loadBr(nextPage);
    };

    const handleVnPage = (nextPage) => {
        setVnPage(nextPage);
        loadVn(nextPage);
    };

    useEffect(() => { load(date); /* eslint-disable-line */ }, [date]);

    useEffect(() => {
        const t = setTimeout(() => setBrDQ(brQ.trim()), 250);
        return () => clearTimeout(t);
    }, [brQ]);
    useEffect(() => {
        const t = setTimeout(() => setVnDQ(vnQ.trim()), 250);
        return () => clearTimeout(t);
    }, [vnQ]);

    useEffect(() => {
        setBrPage(1); loadBr(1);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [date, brDebouncedQ, brSortBy, brPerPage]);
    useEffect(() => { if (brPage > 1) loadBr(brPage);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [brPage]);

    useEffect(() => {
        setVnPage(1); loadVn(1);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [date, vnDebouncedQ, vnSortBy, vnPerPage]);
    useEffect(() => { if (vnPage > 1) loadVn(vnPage);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [vnPage]);

    /* CSV downloads */
    const exportSection = async (kind) => {
        if (!allowExport) return;
        setBusyExport(kind);
        try {
            const fmt0 = (n) => String(Math.round(Number(n) || 0));
            const fmt1 = (n) => Number(n || 0).toFixed(1);
            const fmt2 = (n) => Number(n || 0).toFixed(2);
            let rows = [], cols = [], fname = '';
            if (kind === 'branches') {
                const all = await fetchAllPages(
                    (args) => stockApi.overviewBranches(args),
                    { date, q: brDebouncedQ, sortBy: brSortBy },
                );
                rows = all.rows;
                cols = [
                    { key: 'code',           label: 'Code' },
                    { key: 'name',           label: 'Showroom' },
                    { key: 'pieces',         label: 'Pieces',                  format: fmt0 },
                    { key: 'gold.weight',    label: 'Gold weight (g)',         format: fmt2 },
                    { key: 'gold.dead',      label: 'Gold dead (g)',           format: fmt2 },
                    { key: 'gold.pct',       label: 'Gold dead %',             format: fmt1 },
                    { key: 'diamond.weight', label: 'Diamond carat (ct)',      format: fmt2 },
                    { key: 'diamond.dead',   label: 'Diamond dead (ct)',       format: fmt2 },
                    { key: 'diamond.pct',    label: 'Diamond dead %',          format: fmt1 },
                    { key: 'pjws.weight',    label: 'PJWS weight (g)',         format: fmt2 },
                    { key: 'pjws.dead',      label: 'PJWS dead (g)',           format: fmt2 },
                    { key: 'pjws.pct',       label: 'PJWS dead %',             format: fmt1 },
                    { key: 'other.weight',   label: 'Other weight (g)',        format: fmt2 },
                    { key: 'other.dead',     label: 'Other dead (g)',          format: fmt2 },
                    { key: 'avgAge',         label: 'Avg age (showroom, d)',   format: fmt0 },
                    { key: 'avgAgeHo',       label: 'Avg age (HO, d)',         format: fmt0 },
                ];
                fname = `showrooms-overview-${date}.csv`;
            } else if (kind === 'vendors') {
                const all = await fetchAllPages(
                    (args) => stockApi.overviewVendors(args),
                    { date, q: vnDebouncedQ, sortBy: vnSortBy },
                );
                rows = all.rows;
                cols = [
                    { key: 'name',           label: 'Vendor' },
                    { key: 'pieces',         label: 'Total pieces',            format: fmt0 },
                    { key: 'gold.weight',    label: 'Gold weight (g)',         format: fmt2 },
                    { key: 'gold.dead',      label: 'Gold dead (g)',           format: fmt2 },
                    { key: 'gold.pct',       label: 'Gold dead %',             format: fmt1 },
                    { key: 'diamond.weight', label: 'Diamond carat (ct)',      format: fmt2 },
                    { key: 'diamond.dead',   label: 'Diamond dead (ct)',       format: fmt2 },
                    { key: 'diamond.pct',    label: 'Diamond dead %',          format: fmt1 },
                    { key: 'pjws.weight',    label: 'PJWS weight (g)',         format: fmt2 },
                    { key: 'pjws.dead',      label: 'PJWS dead (g)',           format: fmt2 },
                    { key: 'pjws.pct',       label: 'PJWS dead %',             format: fmt1 },
                    { key: 'other.weight',   label: 'Other weight (g)',        format: fmt2 },
                    { key: 'other.dead',     label: 'Other dead (g)',          format: fmt2 },
                    { key: 'avgAge',         label: 'Avg age (showroom, d)',   format: fmt0 },
                    { key: 'avgAgeHo',       label: 'Avg age (HO, d)',         format: fmt0 },
                ];
                fname = `vendors-overview-${date}.csv`;
            }
            if (!rows.length) {
                toast.error('Nothing to export.');
                return;
            }
            downloadCsv(fname, toCsv(rows, cols));
            toast.success(`${rows.length} rows downloaded.`);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Export failed.'));
        } finally {
            setBusyExport(null);
        }
    };

    return (
        <div className="page stock-page stock-dashboard-page">
            <section className="greet rise d1">
                <div className="label"><IconLayers size={11}/> &nbsp;Stock - Dashboard</div>
                <h1 className="name">Stock Overview</h1>
                <p className="tag">Company-wide inventory health across every showroom and category.</p>
            </section>

            {/* Snapshot date + reload + last run pill */}
            <section className="rise d2 stock-snapshot-controls" style={{ marginBottom: 18 }}>
                <DateDisplayField label="Snapshot date" value={date} onChange={setDate} className="stock-date-field" />
                <button className="btn btn-ghost" onClick={() => load(date)} disabled={busy}
                        style={{ padding: '11px 16px', fontSize: 11 }}>
                    <IconRotate size={13}/> {busy ? 'Loading…' : 'Refresh'}
                </button>

                {summary?.lastRun && (
                    <div className="stock-last-run-pill" style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 10,
                                  padding: '8px 14px', borderRadius: 999,
                                  background: 'rgba(54,69,79,0.06)',
                                  border: '1px solid rgba(54,69,79,0.16)',
                                  fontFamily: 'var(--font)', fontSize: 11,
                                  letterSpacing: '0.18em', textTransform: 'uppercase',
                                  color: 'var(--text-soft)' }}>
                        <IconClock size={12} /> Last run - {summary.lastRun.source} - {fmtTime(summary.lastRun.created_at)}
                    </div>
                )}
            </section>

            {/* Alerts */}
            {data?.alerts?.length > 0 && (
                <section className="rise d2 insights-alerts" style={{ marginBottom: 18 }}>
                    {data.alerts.map((a, i) => (
                        <div key={i} className={`alert-pill is-${a.level}`}>
                            <span className="alert-dot" />
                            <span>{a.message}</span>
                        </div>
                    ))}
                </section>
            )}

            {/* HERO KPI strip */}
            <section className="kpi-grid stock-kpi-grid rise d2" style={{ marginBottom: 18 }}>
                <article className="kpi-card">
                    <div className="label">Total pieces</div>
                    <div className="value">{fmtN(data?.totals?.pieces)}</div>
                    <p className="hint">Tags counted on {date}.</p>
                </article>
                <article className="kpi-card">
                    <div className="label">Showrooms</div>
                    <div className="value">{fmtN(data?.totals?.branches)}</div>
                    <p className="hint">Branches contributing stock.</p>
                </article>
                <article className="kpi-card">
                    <div className="label">Vendors</div>
                    <div className="value">{fmtN(data?.totals?.vendors)}</div>
                    <p className="hint">Distinct manufacturers.</p>
                </article>
                <article className="kpi-card">
                    <div className="label">Categories</div>
                    <div className="value">{fmtN(data?.totals?.categories)}</div>
                    <p className="hint">Active main categories.</p>
                </article>
                {(() => {
                    /* Hero KPI: worst-performing category by weight-based dead %.
                     * Avoids a single cross-unit number (g + ct can't be summed). */
                    const cats = (data?.categories || []).filter((c) => c.pieces > 0);
                    const worst = cats.length
                        ? [...cats].sort((a, b) => b.deadPct - a.deadPct)[0]
                        : null;
                    const worstPct = worst?.deadPct || 0;
                    return (
                        <article className={`kpi-card ${worstPct > 25 ? 'is-critical' : worstPct > 12 ? 'is-warn' : ''}`}>
                            <div className="label">Worst dead category</div>
                            <div className="value">{worst ? `${worstPct}%` : '—'}</div>
                            <p className="hint">
                                {worst
                                    ? `${worst.label} • ${fmtN(worst.deadWeight, 1)} ${worst.unit} > 180 d`
                                    : 'No data.'}
                            </p>
                        </article>
                    );
                })()}
                <article className="kpi-card">
                    <div className="label">Avg age</div>
                    <div className="value">{fmtN(data?.totals?.avgAge)}<span style={{ fontSize: 13, marginLeft: 4 }}>d</span></div>
                    <p className="hint">Across all stock.</p>
                </article>
            </section>

            {/* Category cards with age bars */}
            <section className="rise d3" style={{ marginBottom: 18 }}>
                <h3 style={{ margin: '0 0 12px',
                             fontFamily: 'var(--font)', fontWeight: 600,
                             fontSize: 12, letterSpacing: '0.32em',
                             textTransform: 'uppercase', color: 'var(--text-muted)' }}>
                    By category
                </h3>
                <div className="cat-grid">
                    {(data?.categories || []).map((c) => {
                        const Icon = CAT_ICON[c.key] || IconBox;
                        return (
                            <Link key={c.key} to={CAT_ROUTE[c.key]} className="cat-card">
                                <div className="cat-head">
                                    <span className="cat-icon"><Icon size={16}/></span>
                                    <span className="cat-label">{c.label}</span>
                                    <span className="cat-arrow">›</span>
                                </div>
                                <div className="cat-stats">
                                    <div className="cat-stat">
                                        <span className="cs-num">{fmtN(c.pieces)}</span>
                                        <span className="cs-unit">pieces</span>
                                    </div>
                                    <div className="cat-stat">
                                        <span className="cs-num">{fmtN(c.weight, 1)}</span>
                                        <span className="cs-unit">{c.unit}</span>
                                    </div>
                                </div>
                                {c.pieces > 0 ? (
                                    <>
                                        <AgeBar fresh={c.freshPct} aging={c.agingPct} dead={c.deadPct} />
                                        <div className="cat-age-meta">
                                            <span className="age-pill is-fresh">{c.freshPct}%</span>
                                            <span className="age-pill is-aging">{c.agingPct}%</span>
                                            <span className={`age-pill ${c.deadPct > 15 ? 'is-dead-bad' : 'is-fresh'}`}>{c.deadPct}%</span>
                                            <span className="cat-avg">avg {fmtN(c.avgAge)}d</span>
                                        </div>
                                    </>
                                ) : (
                                    <div className="cat-empty">No stock on this date.</div>
                                )}
                            </Link>
                        );
                    })}
                </div>
            </section>

            {/* Branch comparison — paginated + search + sort + download */}
            <section className="rise d3 panel" style={{ marginBottom: 18 }}>
                <div className="panel-head">
                    <h3>Showroom Snapshot</h3>
                    <p>Per-branch stock health — all categories combined.</p>
                </div>

                <div className="report-controls" style={{ marginBottom: 12, alignItems: 'flex-end' }}>
                    <div className="ds-sort">
                        <span className="ds-sort-label">Sort by</span>
                        <div className="seg-toggle">
                            <button type="button" className={`seg-btn ${brSortBy === 'pieces' ? 'is-on' : ''}`}
                                    onClick={() => setBrSortBy('pieces')}>Pieces</button>
                            <button type="button" className={`seg-btn ${brSortBy === 'dead' ? 'is-on' : ''}`}
                                    onClick={() => setBrSortBy('dead')}>Dead</button>
                            <button type="button" className={`seg-btn ${brSortBy === 'age' ? 'is-on' : ''}`}
                                    onClick={() => setBrSortBy('age')}>Age in Showroom</button>
                            <button type="button" className={`seg-btn ${brSortBy === 'age_ho' ? 'is-on' : ''}`}
                                    onClick={() => setBrSortBy('age_ho')}>Age in HO</button>
                        </div>
                    </div>
                    <label className="date-field" style={{ flex: 2, minWidth: 220 }}>
                        <span>Search showroom</span>
                        <div className="search-control">
                            <input type="text" placeholder="Code or name..."
                                   value={brQ} onChange={(e) => setBrQ(e.target.value)} />
                            <span><IconSearch size={14}/></span>
                        </div>
                    </label>
                    <button className="btn btn-ghost" onClick={() => loadBr(brPage)} disabled={busyBr}
                            style={{ padding: '11px 16px', fontSize: 11 }}>
                        <IconRotate size={13}/> {busyBr ? 'Loading…' : 'Reload'}
                    </button>
                    {allowExport && (
                        <button className="btn-download" onClick={() => exportSection('branches')}
                                disabled={busyExport === 'branches'}>
                            <IconDownload size={13}/> {busyExport === 'branches' ? 'Exporting…' : 'Download CSV'}
                        </button>
                    )}
                </div>

                {busyBr && !br && <div className="empty">Loading showrooms…</div>}
                {br && (
                    <>
                        <div className="result-meta" style={{ marginBottom: 8 }}>
                            <span><strong>{fmtN(br.total)}</strong> showrooms</span>
                            {brDebouncedQ && <span>matching "{brDebouncedQ}"</span>}
                            <span>Showing {br.rows.length} on this page</span>
                        </div>
                        <div className={`table-wrap ${busyBr ? 'is-busy' : ''}`}>
                            <table className="data-table">
                                <thead>
                                    <tr>
                                        <th>Showroom</th>
                                        <th className="num">Pieces</th>
                                        <th className="num">Gold dead (g)</th>
                                        <th className="num">Gold dead %</th>
                                        <th className="num">Diamond dead (ct)</th>
                                        <th className="num">Diamond dead %</th>
                                        <th className="num">PJWS dead (g)</th>
                                        <th className="num">PJWS dead %</th>
                                        <th className="num">Other dead (g)</th>
                                        <th className="num">Avg {brSortBy === 'age_ho' ? 'HO age' : 'age'} (d)</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {(br.rows || []).map((b) => (
                                        <tr key={b.branchId || b.code}>
                                            <td><strong>{b.code}</strong>{b.name ? ` — ${b.name}` : ''}</td>
                                            <td className="num">{fmtN(b.pieces)}</td>
                                            <td className="num">{b.gold.weight > 0 ? fmtN(b.gold.dead, 1) : '—'}</td>
                                            <td className="num">
                                                {b.gold.weight > 0
                                                    ? <span className={`age-pill ${b.gold.pct > 25 ? 'is-dead-bad' : b.gold.pct > 12 ? 'is-aging' : 'is-fresh'}`}>{b.gold.pct}%</span>
                                                    : '—'}
                                            </td>
                                            <td className="num">{b.diamond.weight > 0 ? fmtN(b.diamond.dead, 1) : '—'}</td>
                                            <td className="num">
                                                {b.diamond.weight > 0
                                                    ? <span className={`age-pill ${b.diamond.pct > 25 ? 'is-dead-bad' : b.diamond.pct > 12 ? 'is-aging' : 'is-fresh'}`}>{b.diamond.pct}%</span>
                                                    : '—'}
                                            </td>
                                            <td className="num">{b.pjws.weight > 0 ? fmtN(b.pjws.dead, 1) : '—'}</td>
                                            <td className="num">
                                                {b.pjws.weight > 0
                                                    ? <span className={`age-pill ${b.pjws.pct > 25 ? 'is-dead-bad' : b.pjws.pct > 12 ? 'is-aging' : 'is-fresh'}`}>{b.pjws.pct}%</span>
                                                    : '—'}
                                            </td>
                                            <td className="num">{b.other.weight > 0 ? fmtN(b.other.dead, 1) : '—'}</td>
                                            <td className="num">{fmtN(brSortBy === 'age_ho' ? b.avgAgeHo : b.avgAge)}</td>
                                        </tr>
                                    ))}
                                    {(!br.rows || br.rows.length === 0) && (
                                        <tr><td colSpan="10" className="empty">No showrooms found.</td></tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                        {br.total > 0 && (
                            <Pagination page={br.page} pages={br.pages} total={br.total}
                                        perPage={br.perPage} onPage={handleBrPage}
                                        onPerPage={(v) => { setBrPage(1); setBrPerPage(v); }} />
                        )}
                    </>
                )}
            </section>

            {/* Top vendors — paginated, per-category dead breakdown */}
            <section className="rise d3 panel" style={{ marginBottom: 18 }}>
                <div className="panel-head">
                    <h3>Vendors — All Categories</h3>
                    <p>Per-vendor dead stock breakdown across Gold Plain / Diamond / PJWS / Other.</p>
                </div>

                <div className="report-controls" style={{ marginBottom: 12, alignItems: 'flex-end' }}>
                    <div className="ds-sort">
                        <span className="ds-sort-label">Sort by</span>
                        <div className="seg-toggle">
                            <button type="button" className={`seg-btn ${vnSortBy === 'pieces' ? 'is-on' : ''}`}
                                    onClick={() => setVnSortBy('pieces')}>Pieces</button>
                            <button type="button" className={`seg-btn ${vnSortBy === 'dead' ? 'is-on' : ''}`}
                                    onClick={() => setVnSortBy('dead')}>Dead</button>
                            <button type="button" className={`seg-btn ${vnSortBy === 'age' ? 'is-on' : ''}`}
                                    onClick={() => setVnSortBy('age')}>Age in Showroom</button>
                            <button type="button" className={`seg-btn ${vnSortBy === 'age_ho' ? 'is-on' : ''}`}
                                    onClick={() => setVnSortBy('age_ho')}>Age in HO</button>
                        </div>
                    </div>
                    <label className="date-field" style={{ flex: 2, minWidth: 220 }}>
                        <span>Search vendor</span>
                        <div className="search-control">
                            <input type="text" placeholder="Vendor name..."
                                   value={vnQ} onChange={(e) => setVnQ(e.target.value)} />
                            <span><IconSearch size={14}/></span>
                        </div>
                    </label>
                    <button className="btn btn-ghost" onClick={() => loadVn(vnPage)} disabled={busyVn}
                            style={{ padding: '11px 16px', fontSize: 11 }}>
                        <IconRotate size={13}/> {busyVn ? 'Loading…' : 'Reload'}
                    </button>
                    {allowExport && (
                        <button className="btn-download" onClick={() => exportSection('vendors')}
                                disabled={busyExport === 'vendors'}>
                            <IconDownload size={13}/> {busyExport === 'vendors' ? 'Exporting…' : 'Download CSV'}
                        </button>
                    )}
                </div>

                {busyVn && !vn && <div className="empty">Loading vendors…</div>}
                {vn && (
                    <>
                        <div className="result-meta" style={{ marginBottom: 8 }}>
                            <span><strong>{fmtN(vn.total)}</strong> vendors</span>
                            {vnDebouncedQ && <span>matching "{vnDebouncedQ}"</span>}
                            <span>Showing {vn.rows.length} on this page</span>
                        </div>
                        <div className={`table-wrap ${busyVn ? 'is-busy' : ''}`}>
                            <table className="data-table">
                                <thead>
                                    <tr>
                                        <th>Vendor</th>
                                        <th className="num">Pieces</th>
                                        <th className="num">Gold dead (g)</th>
                                        <th className="num">Gold dead %</th>
                                        <th className="num">Diamond dead (ct)</th>
                                        <th className="num">Diamond dead %</th>
                                        <th className="num">PJWS dead (g)</th>
                                        <th className="num">PJWS dead %</th>
                                        <th className="num">Other dead (g)</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {(vn.rows || []).map((v) => (
                                        <tr key={v.name}>
                                            <td><strong>{v.name}</strong></td>
                                            <td className="num">{fmtN(v.pieces)}</td>
                                            <td className="num">{v.gold.weight > 0 ? fmtN(v.gold.dead, 1) : '—'}</td>
                                            <td className="num">
                                                {v.gold.weight > 0
                                                    ? <span className={`age-pill ${v.gold.pct > 25 ? 'is-dead-bad' : v.gold.pct > 12 ? 'is-aging' : 'is-fresh'}`}>{v.gold.pct}%</span>
                                                    : '—'}
                                            </td>
                                            <td className="num">{v.diamond.weight > 0 ? fmtN(v.diamond.dead, 1) : '—'}</td>
                                            <td className="num">
                                                {v.diamond.weight > 0
                                                    ? <span className={`age-pill ${v.diamond.pct > 25 ? 'is-dead-bad' : v.diamond.pct > 12 ? 'is-aging' : 'is-fresh'}`}>{v.diamond.pct}%</span>
                                                    : '—'}
                                            </td>
                                            <td className="num">{v.pjws.weight > 0 ? fmtN(v.pjws.dead, 1) : '—'}</td>
                                            <td className="num">
                                                {v.pjws.weight > 0
                                                    ? <span className={`age-pill ${v.pjws.pct > 25 ? 'is-dead-bad' : v.pjws.pct > 12 ? 'is-aging' : 'is-fresh'}`}>{v.pjws.pct}%</span>
                                                    : '—'}
                                            </td>
                                            <td className="num">{v.other.weight > 0 ? fmtN(v.other.dead, 1) : '—'}</td>
                                        </tr>
                                    ))}
                                    {(!vn.rows || vn.rows.length === 0) && (
                                        <tr><td colSpan="9" className="empty">No vendors found.</td></tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                        {vn.total > 0 && (
                            <Pagination page={vn.page} pages={vn.pages} total={vn.total}
                                        perPage={vn.perPage} onPage={handleVnPage}
                                        onPerPage={(v) => { setVnPage(1); setVnPerPage(v); }} />
                        )}
                    </>
                )}
            </section>
        </div>
    );
};

export default StockDashboard;
