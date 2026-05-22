import { useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { AnimatePresence, motion } from 'framer-motion';

import { salesApi } from '../../api/sales.js';
import {
    IconArrowL, IconRotate, IconDownload,
    IconShield, IconReports, IconFile, IconGrid, IconClock, IconHome,
} from '../../components/ui/Icons.jsx';
import { SalesDateField } from '../../components/sales/SalesDateField.jsx';
import { AnimatedRupee, AppButton } from '../../components/shared/index.js';
import {
    CAT_ORDER, CAT_LABEL, CAT_COLOR,
    SalesCategoryGrid,
    SalesEntityRow,
    SalesPeriodRow,
    SalesSummaryCard,
    SalesTrendLineChart,
    SalesCadenceToggle,
    STAGGER_EASE,
    PULSE_PARENT_VARIANTS,
    STAGGER_ITEM_VARIANTS,
    DAILY_LIST_VARIANTS,
} from '../../components/sales/SalesCadenceParts.jsx';
import { AsyncContentRegion, CardGridSkeleton } from '../../components/ui/AsyncContentRegion.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { canExportStock } from '../../utils/permissions.js';
import { toCsv, downloadCsv } from '../../utils/csv.js';
import { compactRs, fullRs, fullN, prettyMonth, prettyDate } from '../../utils/numberFormat.js';

const fmtN     = (n) => fullN(n, 0);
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

export const SalesRsoDetail = () => {
    const { name }  = useParams();
    const navigate  = useNavigate();
    const { user }  = useAuth();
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
    const [openMasters, setOpenMasters] = useState({});
    const [showMonthBreakdown, setShowMonthBreakdown] = useState(false);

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

    const toggleMonth  = (m) => setOpenMonths((s) => ({ ...s, [m]: !s[m] }));
    const toggleMaster = (slug) => setOpenMasters((m) => ({ ...m, [slug]: !m[slug] }));

    /* 13-month aggregate + category roll-up so the Monthly Cadence
     * summary card can render the colour ratio without a re-walk. */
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
        const catTotals = {};
        for (const r of list) {
            for (const c of (r.byCategory || [])) {
                if (!catTotals[c.slug]) catTotals[c.slug] = { value: 0, pieces: 0 };
                catTotals[c.slug].value  += Number(c.value)  || 0;
                catTotals[c.slug].pieces += Number(c.pieces) || 0;
            }
        }
        const byCategory = CAT_ORDER.map((slug) => {
            const v = catTotals[slug] || { value: 0, pieces: 0 };
            return {
                slug,
                value:  v.value,
                pieces: v.pieces,
                pct:    tot.value > 0
                    ? Number(((v.value / tot.value) * 100).toFixed(1))
                    : 0,
            };
        });
        return { list, total: { ...tot, avgTicket, byCategory } };
    }, [data?.trend]);

    /* Group sub-cats by master cat once, so the master-row body just
     * reads from the bucket without re-filtering. */
    const subsByMaster = useMemo(() => {
        const subs = data?.subCategories || [];
        const KNOWN = new Set(CAT_ORDER);
        const map = new Map();
        for (const s of subs) {
            const key = KNOWN.has(s.mainCat) ? s.mainCat : 'others';
            if (!map.has(key)) map.set(key, []);
            map.get(key).push(s);
        }
        return map;
    }, [data?.subCategories]);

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
                    {decodedName}
                    {data?.currentBranch && (
                        <span title={`Most recent sale on ${String(data.currentBranch.lastSaleDate).slice(0,10)}`}
                              style={{
                                  marginLeft: 'var(--space-3)', fontSize: 'var(--fs-label)', fontWeight: 600,
                                  padding: 'var(--space-1) var(--space-3)', borderRadius: 'var(--r-pill)',
                                  background: 'color-mix(in srgb, var(--sapphire) 10%, var(--surface))',
                                  color: 'var(--sapphire)',
                                  border: 'var(--app-border-width) solid color-mix(in srgb, var(--sapphire) 24%, var(--glass-border))',
                                  verticalAlign: 'middle',
                                  fontFamily: 'var(--font)',
                              }}>
                            📍 {data.currentBranch.code}
                            {data.currentBranch.name && ` — ${data.currentBranch.name}`}
                        </span>
                    )}
                </h1>
                <p className="tag">
                    Per-RSO pulse — 13-month cadence with main-category mix,
                    where they sold (branches), what (sub-categories), and how it compares.
                </p>
            </section>

            <section className="rise d2 sales-range-controls is-sticky" style={{ marginBottom: 'var(--section-gap)' }}>
                <SalesDateField label="From" value={from} onChange={setFrom} />
                <SalesDateField label="To" value={to} onChange={setTo} />
                <AppButton variant="ghost" size="sm" onClick={load} loading={busy} icon={<IconRotate size={13}/>}>
                    {busy ? 'Loading...' : 'Refresh'}
                </AppButton>
            </section>

            {/* ── KPI grid (range-scoped) ───────────────────────────── */}
            <motion.section
                className="kpi-grid rise d2"
                style={{ marginBottom: 'var(--section-gap)' }}
                initial="hidden"
                animate="show"
                variants={PULSE_PARENT_VARIANTS}
            >
                <motion.article className="kpi-card" variants={STAGGER_ITEM_VARIANTS}>
                    <div className="label">Sale value</div>
                    <div className="value" title={fmtRsFull(data?.totals?.value)}>
                        <AnimatedRupee value={data?.totals?.value} />
                    </div>
                    <p className="hint">In selected range.</p>
                    <span className="sales-kpi-icon" aria-hidden><IconReports /></span>
                </motion.article>
                <motion.article className="kpi-card" variants={STAGGER_ITEM_VARIANTS}>
                    <div className="label">Pieces</div>
                    <div className="value">{fmtN(data?.totals?.pieces)}</div>
                    <p className="hint">Tag line items.</p>
                    <span className="sales-kpi-icon" aria-hidden><IconFile /></span>
                </motion.article>
                <motion.article className="kpi-card" variants={STAGGER_ITEM_VARIANTS}>
                    <div className="label">Bills</div>
                    <div className="value">{fmtN(data?.totals?.bills)}</div>
                    <p className="hint">Unique invoices.</p>
                    <span className="sales-kpi-icon" aria-hidden><IconGrid /></span>
                </motion.article>
                <motion.article className="kpi-card" variants={STAGGER_ITEM_VARIANTS}>
                    <div className="label">Avg ticket</div>
                    <div className="value" title={fmtRsFull(data?.totals?.avgTicket)}>
                        <AnimatedRupee value={data?.totals?.avgTicket} />
                    </div>
                    <p className="hint">Per bill.</p>
                    <span className="sales-kpi-icon" aria-hidden><IconClock /></span>
                </motion.article>
                <motion.article className="kpi-card" variants={STAGGER_ITEM_VARIANTS}>
                    <div className="label">Showrooms</div>
                    <div className="value">{fmtN(data?.totals?.branches)}</div>
                    <p className="hint">Branches operated in.</p>
                    <span className="sales-kpi-icon" aria-hidden><IconHome /></span>
                </motion.article>
                <motion.article className="kpi-card" variants={STAGGER_ITEM_VARIANTS}>
                    <div className="label">Discount</div>
                    <div className="value" title={fmtRsFull(data?.totals?.discount)}>
                        <AnimatedRupee value={data?.totals?.discount} />
                    </div>
                    <p className="hint">Total discount given.</p>
                    <span className="sales-kpi-icon" aria-hidden><IconShield /></span>
                </motion.article>
            </motion.section>

            {/* ── Range-scoped category mix ─────────────────────────── */}
            {data && (
                <section className="rise d2 panel" style={{ marginBottom: 'var(--section-gap)' }}>
                    <div className="panel-head sales-trend-head">
                        <h3>Category Pulse ({prettyDate(from)} to {prettyDate(to)})</h3>
                        <SalesSummaryCard
                            label="RANGE TOTAL"
                            totalValue={data?.totals?.value || 0}
                            totalBills={data?.totals?.bills || 0}
                            totalPieces={data?.totals?.pieces || 0}
                            avgTicket={data?.totals?.avgTicket || 0}
                            byCategory={data?.byCategory || []}
                        />
                    </div>
                    <SalesCategoryGrid
                        byCategory={data?.byCategory || []}
                        totalValue={data?.totals?.value || 0}
                        totalPieces={data?.totals?.pieces || 0}
                    />
                </section>
            )}

            {/* ── Monthly Cadence ───────────────────────────────────── */}
            <section className="rise d3 panel" style={{ marginBottom: 'var(--section-gap)' }}>
                <div className="panel-head sales-trend-head">
                    <div className="sales-trend-head__row">
                        <h3>Monthly Cadence (13 months)</h3>
                        {allowExport && (
                            <AppButton
                                variant="secondary"
                                size="sm"
                                onClick={exportTrendCsv}
                                icon={<IconDownload size={13}/>}
                                disabled={!trendWithTotal.list.length}
                            >
                                Download CSV
                            </AppButton>
                        )}
                    </div>
                    {trendWithTotal.list.length > 0 && (
                        <SalesSummaryCard
                            label={`TOTAL · ${trendWithTotal.list.length} ${trendWithTotal.list.length === 1 ? 'MONTH' : 'MONTHS'}`}
                            totalValue={trendWithTotal.total.value}
                            totalBills={trendWithTotal.total.bills}
                            totalPieces={trendWithTotal.total.pieces}
                            avgTicket={trendWithTotal.total.avgTicket}
                            byCategory={trendWithTotal.total.byCategory || []}
                        />
                    )}
                </div>

                {busy && !data && (
                    <CardGridSkeleton cards={6} />
                )}

                {trendWithTotal.list.length > 0 && (
                    <SalesTrendLineChart
                        data={trendWithTotal.list}
                        xKey="month"
                        xLabel={prettyMonth}
                        headTitle="Monthly trend"
                    />
                )}

                {trendWithTotal.list.length > 0 && (
                    <SalesCadenceToggle
                        open={showMonthBreakdown}
                        onToggle={() => setShowMonthBreakdown((s) => !s)}
                        label="month-by-month breakdown"
                        count={trendWithTotal.list.length}
                        unit={trendWithTotal.list.length === 1 ? 'month' : 'months'}
                        id="sales-rso-month-list"
                    />
                )}

                <AnimatePresence initial={false}>
                    {showMonthBreakdown && trendWithTotal.list.length > 0 && (
                        <motion.div
                            id="sales-rso-month-list"
                            key="trend-month-list"
                            initial={{ height: 0, opacity: 0 }}
                            animate={{ height: 'auto', opacity: 1 }}
                            exit={{ height: 0, opacity: 0 }}
                            transition={{ duration: 0.3, ease: STAGGER_EASE }}
                            style={{ overflow: 'hidden' }}
                        >
                            <motion.div
                                className="sales-daily-rows"
                                role="list"
                                initial="hidden"
                                animate="show"
                                variants={DAILY_LIST_VARIANTS}
                            >
                                {trendWithTotal.list.map((m) => (
                                    <SalesPeriodRow
                                        key={m.month}
                                        row={m}
                                        isOpen={!!openMonths[m.month]}
                                        onToggle={() => toggleMonth(m.month)}
                                    />
                                ))}
                            </motion.div>
                        </motion.div>
                    )}
                </AnimatePresence>

                {!busy && !trendWithTotal.list.length && (
                    <div className="empty">No monthly trend data.</div>
                )}
            </section>

            {/* ── Product Mix (master → sub-cat drill) ──────────────── */}
            <section className="rise d3 panel" style={{ marginBottom: 'var(--section-gap)' }}>
                <div className="panel-head">
                    <h3>Product Pulse (master category)</h3>
                    <p>Click a category to drill into its sub-categories.</p>
                </div>

                <AsyncContentRegion
                    busy={busy && !data}
                    ready={!!data}
                    minHeight={240}
                    skeleton={<CardGridSkeleton cards={4} />}
                >
                    {data && (
                        <motion.div
                            className="sales-daily-rows"
                            role="list"
                            initial="hidden"
                            animate="show"
                            variants={DAILY_LIST_VARIANTS}
                        >
                            {CAT_ORDER.map((slug) => {
                                const mc = (data?.byCategory || []).find((c) => c.slug === slug) || { value: 0, pieces: 0, pct: 0 };
                                const childs = subsByMaster.get(slug) || [];
                                const bills = childs.reduce((a, s) => a + (s.bills || 0), 0);
                                const hasData = (mc.value || 0) > 0 || childs.length > 0;
                                const grandValue = data?.totals?.value || 0;
                                /* Each child becomes a "byCategory" item only for
                                 * display purposes — but we render the SUB-cats as
                                 * their own grid in extras, not the standard 4-cat
                                 * grid. So we pass [] to byCategory and let extras
                                 * render the sub-cat mini-cards. */
                                const subCards = (
                                    <div className="sales-subcat-grid">
                                        {childs.map((s) => {
                                            const within  = (mc.value || 0) > 0 ? (s.value / mc.value) * 100 : 0;
                                            const overall = grandValue > 0 ? (s.value / grandValue) * 100 : 0;
                                            return (
                                                <div key={`${slug}-${s.subcat}`} className="sales-subcat-card">
                                                    <div className="sales-subcat-card__head">
                                                        <strong>{s.subcat}</strong>
                                                        <span>{within.toFixed(1)}%</span>
                                                    </div>
                                                    <div className="sales-subcat-card__value" title={fmtRsFull(s.value)}>
                                                        <AnimatedRupee value={s.value} />
                                                    </div>
                                                    <div className="sales-subcat-card__meta">
                                                        {fmtN(s.pieces)} pcs · {fmtN(s.bills)} bills · {overall.toFixed(1)}% overall
                                                    </div>
                                                </div>
                                            );
                                        })}
                                        {!childs.length && hasData && (
                                            <div className="empty">No sub-category breakdown for {CAT_LABEL(slug)}.</div>
                                        )}
                                    </div>
                                );
                                return (
                                    <SalesEntityRow
                                        key={slug}
                                        row={{ value: mc.value || 0, bills, pieces: mc.pieces || 0, avgTicket: 0 }}
                                        isOpen={!!openMasters[slug] && hasData}
                                        onToggle={() => hasData && toggleMaster(slug)}
                                        badge={(
                                            <span
                                                aria-hidden
                                                style={{
                                                    display: 'inline-block',
                                                    width: 12, height: 12,
                                                    borderRadius: 'var(--radius-dot)',
                                                    background: CAT_COLOR(slug),
                                                }}
                                            />
                                        )}
                                        title={CAT_LABEL(slug)}
                                        subtitle={`${Number(mc.pct || 0).toFixed(1)}% share`}
                                        extras={subCards}
                                        showCategoryGrid={false}
                                    />
                                );
                            })}
                        </motion.div>
                    )}
                </AsyncContentRegion>
            </section>
        </div>
    );
};

export default SalesRsoDetail;
