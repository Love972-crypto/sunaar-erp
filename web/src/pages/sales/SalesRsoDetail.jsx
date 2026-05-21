import { useEffect, useMemo, useState, Fragment } from 'react';
import { useParams, useSearchParams, useNavigate, Link } from 'react-router-dom';
import toast from 'react-hot-toast';

import { salesApi } from '../../api/sales.js';
import {
    IconArrowL, IconCalendar, IconRotate, IconDownload,
    IconExpand, IconShield, IconReports, IconFile, IconGrid, IconClock, IconHome,
} from '../../components/ui/Icons.jsx';
import { SalesDateField } from '../../components/sales/SalesDateField.jsx';
import { AppButton } from '../../components/shared/index.js';
import { SalesTrendMatrix } from '../../components/sales/SalesTrendMatrix.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { canExportStock } from '../../utils/permissions.js';
import { toCsv, downloadCsv } from '../../utils/csv.js';
import { compactRs, fullRs, prettyMonth, prettyDate } from '../../utils/numberFormat.js';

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

/* Same cat palette as SalesDashboard. */
const CAT_META = {
    'gold-plain':        { label: 'Gold Plain', color: 'var(--gold-deep)' },
    'diamond-jewellery': { label: 'Diamond',    color: 'var(--sapphire)' },
    'pjws':              { label: 'PJWS',       color: 'var(--ruby)' },
    'others':            { label: 'Others',     color: 'var(--text)' },
};
const CAT_ORDER = ['gold-plain', 'diamond-jewellery', 'pjws', 'others'];
const CAT_LABEL = (slug) => CAT_META[slug]?.label || slug;
const CAT_COLOR = (slug) => CAT_META[slug]?.color || 'var(--text-muted)';

/* Inline mix bar + legend (kept self-contained so RSO page works
 * independently of dashboard). */
const CategoryMixBar = ({ cats = [], height = 10 }) => {
    const total = cats.reduce((acc, c) => acc + (c.value || 0), 0);
    const rows = CAT_ORDER.map((slug) => {
        const c = cats.find((x) => x.slug === slug);
        const value = Number(c?.value) || 0;
        const pct = c?.pct ?? (total > 0 ? (value / total) * 100 : 0);
        return { slug, value, pct: Number(pct) || 0 };
    });
    const visible = rows.filter((row) => row.value > 0 || row.pct > 0);

    if (!visible.length) {
        return <div className="sales-category-text is-empty">No mix</div>;
    }
    return (
        <div className="sales-category-text" role="list" aria-label="Category mix">
            {visible.map((row) => (
                <span
                    className="sales-category-text__item"
                    key={row.slug}
                    role="listitem"
                    title={`${CAT_LABEL(row.slug)} ${row.pct.toFixed(1)}% - ${fmtRsFull(row.value)}`}
                >
                    <strong className="sales-category-text__name">{CAT_LABEL(row.slug)}</strong>
                    <span className="sales-category-text__metrics">
                        <strong title={fmtRsFull(row.value)}>{fmtRs(row.value)}</strong>
                        <em aria-hidden>{'\u00B7'}</em>
                        <b>{row.pct.toFixed(1)}%</b>
                    </span>
                </span>
            ))}
        </div>
    );

};
const CategoryMixLegend = ({ cats = [] }) => (
    <div className="sales-category-legend">
        {CAT_ORDER.map((slug) => {
            const c = cats.find((x) => x.slug === slug);
            if (!c || c.value <= 0) return null;
            return (
                <span key={slug} style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-1)' }}>
                    <span style={{ width: 8, height: 8, borderRadius: 'var(--radius-dot)',
                                   background: CAT_COLOR(slug), display: 'inline-block', flexShrink: 0 }} />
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

export const SalesRsoDetail = () => {
    const { name }  = useParams();
    const navigate  = useNavigate();
    const { user }  = useAuth();
    const allowExport = canExportStock(user);

    const [searchParams, setSearchParams] = useSearchParams();
    const [from, setFrom] = useState(searchParams.get('from') || firstOfMonth());
    const [to, setTo]     = useState(searchParams.get('to')   || todayYMD());

    /* Sync date pickers → URL so deep-links work and Back goes back nicely. */
    useEffect(() => {
        const sp = new URLSearchParams(searchParams);
        sp.set('from', from); sp.set('to', to);
        setSearchParams(sp, { replace: true });
        // eslint-disable-next-line
    }, [from, to]);

    const [data, setData] = useState(null);
    const [busy, setBusy] = useState(false);
    const [openMonths, setOpenMonths] = useState({});
    const [openMasters, setOpenMasters] = useState({});

    const decodedName = decodeURIComponent(name || '');
    const currentBranch = data?.currentBranch
        ? `${data.currentBranch.code}${data.currentBranch.name ? ` - ${data.currentBranch.name}` : ''}`
        : '';
    usePageHeaderSet({
        label: 'Sales',
        title: decodedName || 'RSO Profile',
        tag: currentBranch
            ? `Current showroom ${currentBranch}. RSO sales contribution, trend and category mix.`
            : 'RSO sales contribution, trend, showroom history and category mix.',
    });

    const load = async () => {
        setBusy(true);
        try {
            const d = await salesApi.rsoDetail(decodeURIComponent(name), { from, to });
            setData(d);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load RSO profile.'));
        } finally { setBusy(false); }
    };
    useEffect(() => { load(); /* eslint-disable-line */ }, [name, from, to]);

    const toggleMonth = (m) => setOpenMonths((s) => ({ ...s, [m]: !s[m] }));

    /* ─── Trend with TOTAL row ─────────────────────────────────────────── */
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
            month: t.month,
            label: prettyMonth(t.month),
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
            { key: 'pieces', label: 'Pieces',   format: fmt0 },
            { key: 'bills',  label: 'Bills',    format: fmt0 },
            { key: 'value',  label: 'Total ₹', format: fmt0 },
            { key: 'gold',   label: 'Gold ₹',  format: fmt0 },
            { key: 'dmd',    label: 'Dmd ₹',   format: fmt0 },
            { key: 'pjws',   label: 'PJWS ₹',  format: fmt0 },
            { key: 'other',  label: 'Other ₹', format: fmt0 },
        ];
        downloadCsv(`rso-${name}-13m-trend.csv`, toCsv(rows, cols));
    };

    return (
        <div className="page sales-page sales-rso-detail-page">
            {/* Back link — uses browser history so dashboard state is preserved. */}
            <AppButton
                variant="ghost"
                size="sm"
                onClick={() => navigate(-1)}
                icon={<IconArrowL size={13}/>}
                className="sales-back-button"
            >
                Back to dashboard
            </AppButton>

            <section className="greet rise d1">
                <div className="label"><IconShield size={11}/> &nbsp;Sales - RSO Profile</div>
                <h1 className="name">
                    {decodeURIComponent(name || '')}
                    {data?.currentBranch && (
                        <span title={`Most recent sale on ${String(data.currentBranch.lastSaleDate).slice(0,10)}`}
                              style={{
                                  marginLeft: 'var(--space-3)', fontSize: 'var(--fs-label)', fontWeight: 600,
                                  padding: 'var(--space-1) var(--space-3)', borderRadius: 'var(--r-pill)',
                                  background: 'color-mix(in srgb, var(--sapphire) 10%, var(--surface))',
                                  color: 'var(--sapphire)',
                                  border: 'var(--app-border-width) solid color-mix(in srgb, var(--sapphire) 24%, var(--glass-border))', verticalAlign: 'middle',
                                  fontFamily: 'var(--font)',
                              }}>
                            📍 {data.currentBranch.code}
                            {data.currentBranch.name && ` — ${data.currentBranch.name}`}
                        </span>
                    )}
                </h1>
                <p className="tag">
                    Per-RSO performance — 13-month trend with main-category mix,
                    where they sold (branches), what (sub-categories), and how it compares.
                    Badge above shows the showroom where this RSO has their most recent sale.
                </p>
            </section>

            {/* Date range */}
            <section className="rise d2 sales-range-controls is-sticky" style={{ marginBottom: 'var(--section-gap)' }}>
                <SalesDateField label="From" value={from} onChange={setFrom} />
                <SalesDateField label="To" value={to} onChange={setTo} />
                <AppButton variant="ghost" size="sm" onClick={load} loading={busy} icon={<IconRotate size={13}/>}>
                    {busy ? 'Loading...' : 'Refresh'}
                </AppButton>
            </section>

            {/* Hero KPIs */}
            <section className="kpi-grid rise d2" style={{ marginBottom: 'var(--section-gap)' }}>
                <article className="kpi-card">
                    <div className="label">Sale value</div>
                    <div className="value" title={fmtRsFull(data?.totals?.value)}>{fmtRs(data?.totals?.value)}</div>
                    <p className="hint">In selected range.</p>
                                    <span className="sales-kpi-icon" aria-hidden><IconReports /></span>
</article>
                <article className="kpi-card">
                    <div className="label">Pieces</div>
                    <div className="value">{fmtN(data?.totals?.pieces)}</div>
                    <p className="hint">Tag line items.</p>
                                    <span className="sales-kpi-icon" aria-hidden><IconFile /></span>
</article>
                <article className="kpi-card">
                    <div className="label">Bills</div>
                    <div className="value">{fmtN(data?.totals?.bills)}</div>
                    <p className="hint">Unique invoices.</p>
                                    <span className="sales-kpi-icon" aria-hidden><IconGrid /></span>
</article>
                <article className="kpi-card">
                    <div className="label">Avg ticket</div>
                    <div className="value" title={fmtRsFull(data?.totals?.avgTicket)}>{fmtRs(data?.totals?.avgTicket)}</div>
                    <p className="hint">Per bill.</p>
                                    <span className="sales-kpi-icon" aria-hidden><IconClock /></span>
</article>
                <article className="kpi-card">
                    <div className="label">Showrooms</div>
                    <div className="value">{fmtN(data?.totals?.branches)}</div>
                    <p className="hint">Branches operated in.</p>
                                    <span className="sales-kpi-icon" aria-hidden><IconHome /></span>
</article>
                <article className="kpi-card">
                    <div className="label">Discount</div>
                    <div className="value" title={fmtRsFull(data?.totals?.discount)}>{fmtRs(data?.totals?.discount)}</div>
                    <p className="hint">Total discount given.</p>
                                    <span className="sales-kpi-icon" aria-hidden><IconShield /></span>
</article>
            </section>

            {/* Main-cat mix bar for the range */}
            <section className="rise d2 panel" style={{ marginBottom: 'var(--section-gap)' }}>
                <div className="panel-head">
                    <h3>Category Mix ({prettyDate(from)} to {prettyDate(to)})</h3>
                    <p>Gold / Diamond / PJWS / Others split for the selected range.</p>
                </div>
                <div style={{ padding: 'var(--space-2) var(--space-1) var(--space-1)' }}>
                    <CategoryMixBar cats={data?.byCategory || []} height={14} />
                    <CategoryMixLegend cats={data?.byCategory || []} />
                </div>
            </section>

            {/* 13-month trend — expandable per month */}
            <section className="rise d3 panel" style={{ marginBottom: 'var(--section-gap)' }}>
                <div className="panel-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: 8 }}>
                    <div>
                        <h3>13-Month Trend</h3>
                        <p>Click a month to see its main-category mix for this RSO.</p>
                    </div>
                    {allowExport && (
                        <button className="btn-download" onClick={exportTrendCsv} disabled={!trendWithTotal.list.length}>
                            <IconDownload size={13}/> Download CSV
                        </button>
                    )}
                </div>
                <SalesTrendMatrix
                    rows={trendWithTotal.list}
                    getKey={(row) => row.month}
                    titleFor={(row) => prettyMonth(row.month)}
                    valueFor={(row) => row.value}
                    valueLabelFor={(row) => fmtRs(row.value)}
                    scaleLabelFor={(value) => fmtRs(value)}
                    metaFor={(row) => `${fmtN(row.pieces)} pcs · ${fmtN(row.bills)} bills`}
                    noteFor={(row) => 'category mix'}
                    isActive={(row) => !!openMonths[row.month]}
                    onSelect={(row) => toggleMonth(row.month)}
                    emptyLabel="No monthly trend data."
                />
                <div className={`table-wrap${busy ? ' is-busy' : ''}`}>
                    <table className="data-table sales-trend-table">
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
                                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, color: 'var(--accent)' }}>
                                                    <IconExpand open={open} />
                                                    <strong style={{ color: 'var(--text)' }}>{prettyMonth(t.month)}</strong>
                                                </span>
                                            </td>
                                            <td className="num">{fmtN(t.pieces)}</td>
                                            <td className="num">{fmtN(t.bills)}</td>
                                            <td className="num" title={fmtRsFull(t.value)}>{fmtRs(t.value)}</td>
                                        </tr>
                                        {open && (
                                            <tr style={{ background: 'var(--color-row-alt)' }}>
                                                <td colSpan={4}>
                                                    <div style={{ padding: 'var(--space-2) var(--space-2) var(--space-3)' }}>
                                                        <div style={{ fontSize: 'var(--fs-label)', color: 'var(--text-muted)',
                                                                       textTransform: 'uppercase', letterSpacing: 'var(--ls-label)',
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
                                <tr style={{ background: 'var(--color-canvas-subtle)', fontWeight: 'var(--font-weight-heading)' }}>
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

            {/* Product Mix — grouped by master category, expandable to sub-cats.
             * Replaced the old flat sub-category table; "Showroom Performance"
             * section removed entirely per product decision. */}
            {(() => {
                const subs = data?.subCategories || [];
                /* Group sub-cats by master cat. Use the same fixed CAT_ORDER so
                 * masters always render in a stable visual order (Gold / Diamond
                 * / PJWS / Others). Some sub-cats may carry a master not in the
                 * canonical list — bucket them under 'others'. */
                const KNOWN = new Set(CAT_ORDER);
                const subsByMaster = new Map();
                for (const s of subs) {
                    const key = KNOWN.has(s.mainCat) ? s.mainCat : 'others';
                    if (!subsByMaster.has(key)) subsByMaster.set(key, []);
                    subsByMaster.get(key).push(s);
                }
                const grandValue = (data?.totals?.value) || 0;
                const toggleMaster = (slug) =>
                    setOpenMasters((m) => ({ ...m, [slug]: !m[slug] }));
                return (
                    <section className="rise d3 panel" style={{ marginBottom: 'var(--section-gap)' }}>
                        <div className="panel-head">
                            <h3>Product Mix (master category)</h3>
                            <p>Click a category to drill into its sub-categories (Finger Ring, Chain, etc.).</p>
                        </div>
                        <div className={`table-wrap${busy ? ' is-busy' : ''}`}>
                            <table className="data-table">
                                <thead>
                                    <tr>
                                        <th>Master category</th>
                                        <th className="num">Pieces</th>
                                        <th className="num">Bills</th>
                                        <th className="num">Sale value</th>
                                        <th className="num">Share</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {CAT_ORDER.map((slug) => {
                                        const mc      = (data?.byCategory || []).find((c) => c.slug === slug) || { value: 0, pieces: 0, pct: 0 };
                                        const childs  = subsByMaster.get(slug) || [];
                                        const bills   = childs.reduce((acc, s) => acc + (s.bills || 0), 0);
                                        const isOpen  = !!openMasters[slug];
                                        const hasData = (mc.value || 0) > 0 || childs.length > 0;
                                        return (
                                            <Fragment key={slug}>
                                                <tr style={{ cursor: hasData ? 'pointer' : 'default', background: hasData ? undefined : '#fafafa' }}
                                                    onClick={() => hasData && toggleMaster(slug)}
                                                    title={hasData ? (isOpen ? 'Hide sub-categories' : 'Show sub-categories') : 'No sales in this category'}>
                                                    <td>
                                                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, color: 'var(--accent)' }}>
                                                            {hasData ? <IconExpand open={isOpen} /> : <span style={{ width: 14 }} />}
                                                            <span style={{ width: 10, height: 10, borderRadius: 'var(--radius-dot)', background: CAT_COLOR(slug) }} />
                                                            <strong style={{ color: 'var(--text)' }}>{CAT_LABEL(slug)}</strong>
                                                        </span>
                                                    </td>
                                                    <td className="num">{fmtN(mc.pieces)}</td>
                                                    <td className="num">{fmtN(bills)}</td>
                                                    <td className="num" title={fmtRsFull(mc.value)}>{fmtRs(mc.value)}</td>
                                                    <td className="num">{Number(mc.pct || 0).toFixed(1)}%</td>
                                                </tr>
                                                {isOpen && childs.length > 0 && (
                                                    <tr style={{ background: 'var(--color-row-alt)' }}>
                                                        <td colSpan={5}>
                                                            <div style={{ padding: 'var(--space-2) var(--space-2) var(--space-3)' }}>
                                                                <div style={{ fontSize: 9.5, color: 'var(--text-muted)',
                                                                              textTransform: 'uppercase', letterSpacing: 'var(--ls-label)',
                                                                              marginBottom: 8, fontWeight: 600 }}>
                                                                    {CAT_LABEL(slug)} — sub-category breakdown · {childs.length} item(s)
                                                                </div>
                                                                <table className="data-table" style={{ background: 'var(--color-surface)' }}>
                                                                    <thead>
                                                                        <tr>
                                                                            <th>Sub-category</th>
                                                                            <th className="num">Pieces</th>
                                                                            <th className="num">Bills</th>
                                                                            <th className="num">Sale value</th>
                                                                            <th className="num">Share (within {CAT_LABEL(slug)})</th>
                                                                            <th className="num">Share (overall)</th>
                                                                        </tr>
                                                                    </thead>
                                                                    <tbody>
                                                                        {childs.map((s) => {
                                                                            const within = (mc.value || 0) > 0
                                                                                ? (s.value / mc.value) * 100 : 0;
                                                                            const overall = grandValue > 0
                                                                                ? (s.value / grandValue) * 100 : 0;
                                                                            return (
                                                                                <tr key={`${slug}-${s.subcat}`}>
                                                                                    <td><strong>{s.subcat}</strong></td>
                                                                                    <td className="num">{fmtN(s.pieces)}</td>
                                                                                    <td className="num">{fmtN(s.bills)}</td>
                                                                                    <td className="num" title={fmtRsFull(s.value)}>{fmtRs(s.value)}</td>
                                                                                    <td className="num">{within.toFixed(1)}%</td>
                                                                                    <td className="num">{overall.toFixed(1)}%</td>
                                                                                </tr>
                                                                            );
                                                                        })}
                                                                    </tbody>
                                                                </table>
                                                            </div>
                                                        </td>
                                                    </tr>
                                                )}
                                            </Fragment>
                                        );
                                    })}
                                </tbody>
                                <tfoot>
                                    <tr style={{ background: 'var(--color-canvas-subtle)', fontWeight: 'var(--font-weight-heading)' }}>
                                        <td><strong>TOTAL</strong></td>
                                        <td className="num">{fmtN(data?.totals?.pieces)}</td>
                                        <td className="num">{fmtN(data?.totals?.bills)}</td>
                                        <td className="num" title={fmtRsFull(grandValue)}>{fmtRs(grandValue)}</td>
                                        <td className="num">100%</td>
                                    </tr>
                                </tfoot>
                            </table>
                        </div>
                    </section>
                );
            })()}
        </div>
    );
};

export default SalesRsoDetail;
