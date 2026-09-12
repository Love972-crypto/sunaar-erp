/* RSO Profile (drill target of Sales Overview / Branch detail RSO rows).
 *
 * Anvatrix language (.sdx): compact sov-toolbar (back · presets ·
 * dates · current-showroom chip · refresh), shared KpiCard row,
 * every section in the shared SectionCard. All data, URL-param
 * handling (?from&to), exports and the master→sub-category drill
 * unchanged. Styles: styles/sales-drill.css.
 */
import { useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { AnimatePresence, motion } from 'framer-motion';

import { salesApi } from '../../api/sales.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import {
    IconArrowL, IconRefresh, IconDownload,
    IconShield, IconReports, IconFile, IconGrid, IconClock, IconHome,
} from '../../components/ui/Icons.jsx';
import {
    AnimatedRupee, AppButton, AppDatePicker, AppDropdown, AppFilterBar, AppPagination, BrandLoader, EntityEmptyState, KpiCard, SectionCard as Section,
} from '../../components/shared/index.js';
import { useClientPager } from '../../components/shared/useClientPager.js';
import {
    CAT_ORDER, CAT_LABEL,
    SalesCategoryGrid,
    SalesEntityRow,
    SalesPeriodRow,
    SalesSummaryCard,
    SalesTrendLineChart,
    SalesCadenceToggle,
    STAGGER_EASE,
    DAILY_LIST_VARIANTS,
} from '../../components/sales/SalesCadenceParts.jsx';
import { AsyncContentRegion, CardGridSkeleton } from '../../components/ui/AsyncContentRegion.jsx';
import { parseRsoLabel } from '../../utils/rso.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { canExportStock } from '../../utils/permissions.js';
import { toCsv, downloadCsv } from '../../utils/csv.js';
import { compactRs, fullRs, fullN, prettyMonth, prettyDate } from '../../utils/numberFormat.js';
import '../../styles/sales-drill.css';
import '../../styles/sales-drill-foundation.css';

const fmtN      = (n) => fullN(n, 0);
const fmtRsFull = (n) => fullRs(n);

/* ─── Date helpers + presets (same set as Sales Overview) ──────────── */
const ymd = (d) => {
    const x = new Date(d);
    return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};
const todayYMD     = () => ymd(new Date());
const firstOfMonth = () => { const d = new Date(); d.setDate(1); return ymd(d); };
const lastMonthRange = () => {
    const d = new Date(); d.setDate(1); d.setDate(0);
    const to = ymd(d); d.setDate(1);
    return { from: ymd(d), to };
};
const fyStart = () => {
    const d = new Date();
    const fy = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
    return `${fy}-04-01`;
};
const PRESETS = [
    { key: 'today', label: 'Today',      range: () => ({ from: todayYMD(), to: todayYMD() }) },
    { key: 'mtd',   label: 'This Month', range: () => ({ from: firstOfMonth(), to: todayYMD() }) },
    { key: 'lm',    label: 'Last Month', range: lastMonthRange },
    { key: 'fy',    label: 'This FY',    range: () => ({ from: fyStart(), to: todayYMD() }) },
];
const presetFor = (from, to) =>
    PRESETS.find((p) => { const r = p.range(); return r.from === from && r.to === to; })?.key || 'custom';

/* Category palette — single source, same hexes as Sales Overview. */
const DRILL_CATS = [
    { slug: 'gold-plain',        label: 'Gold Plain', color: '#f59e0b' },
    { slug: 'diamond-jewellery', label: 'Diamond',    color: '#06b6d4' },
    { slug: 'pjws',              label: 'PJWS',       color: '#f43f5e' },
    { slug: 'others',            label: 'Others',     color: '#8b5cf6' },
];
const DRILL_CAT_COLOR = Object.fromEntries(DRILL_CATS.map((c) => [c.slug, c.color]));
const CatLegend = () => (
    <div className="sov-legend" aria-hidden>
        {DRILL_CATS.map((c) => (
            <span key={c.slug} className="sov-legend__item">
                <span className="sov-legend__dot" style={{ background: c.color }} />{c.label}
            </span>
        ))}
    </div>
);

const ProductSubcategoryCards = ({ rows, masterValue, grandValue, masterLabel }) => {
    const pager = useClientPager(rows);
    return (
        <>
            <div className="sales-subcat-grid">
                {pager.pageRows.map((s) => {
                    const within = masterValue > 0 ? (s.value / masterValue) * 100 : 0;
                    const overall = grandValue > 0 ? (s.value / grandValue) * 100 : 0;
                    return (
                        <div key={s.subcat} className="sales-subcat-card">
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
                {!rows.length && (
                    <div className="sov-empty">No sub-category breakdown for {masterLabel}.</div>
                )}
            </div>
            <AppPagination
                page={pager.page}
                pageCount={pager.pages}
                totalRecords={pager.filteredTotal}
                onChange={pager.setPage}
                ariaLabel={`${masterLabel} sub-category pagination`}
            />
        </>
    );
};

export const SalesRsoDetail = () => {
    const { name }  = useParams();
    const navigate  = useNavigate();
    const { user }  = useAuth();
    const allowExport = canExportStock(user);

    const [searchParams, setSearchParams] = useSearchParams();
    const [from, setFrom] = useState(searchParams.get('from') || firstOfMonth());
    const [to, setTo]     = useState(searchParams.get('to')   || todayYMD());
    const [customPeriod, setCustomPeriod] = useState(false);
    const preset = customPeriod ? 'custom' : presetFor(from, to);

    useEffect(() => {
        const sp = new URLSearchParams(searchParams);
        sp.set('from', from); sp.set('to', to);
        setSearchParams(sp, { replace: true });
        // eslint-disable-next-line
    }, [from, to]);

    const [openMonths, setOpenMonths] = useState({});
    const [openMasters, setOpenMasters] = useState({});
    const [showMonthBreakdown, setShowMonthBreakdown] = useState(false);

    const decodedName = decodeURIComponent(name || '');
    /* Owner-locked RSO standard: emp-code chip + clean name — never "Name-259". */
    const titleNode = useMemo(() => {
        const { name: cleanName, empCode } = parseRsoLabel(decodedName);
        if (!cleanName) return 'RSO Profile';
        if (!empCode) return cleanName;
        return (
            <span className="srd-title">
                <span className="srd-title__emp">{empCode}</span>
                {cleanName}
            </span>
        );
    }, [decodedName]);
    /* RSO profile — keyed by route param + range, so a new RSO or a new
       range refetches automatically (and React Query nulls→loads the gate
       on key change; no manual setData(null) needed). Cached 60s.
       NOTE: declared BEFORE currentBranch below, which reads data?.currentBranch. */
    const rsoQuery = useApiQuery(
        ['sales', 'rso-detail', { name: decodedName, from, to }],
        () => salesApi.rsoDetail(decodeURIComponent(name), { from, to }),
        {
            /* Keep the loaded profile visible while a new DATE RANGE loads. A
               different RSO still hard-gates — showing one RSO's numbers under
               another RSO's name would misreport performance. */
            placeholderData: (previous, previousQuery) => (
                previousQuery?.queryKey?.[2]?.name === decodedName ? previous : undefined
            ),
        },
    );
    const data = rsoQuery.data;
    const busy = rsoQuery.isFetching;
    const load = rsoQuery.refetch;

    const currentBranch = data?.currentBranch
        ? `${data.currentBranch.code}${data.currentBranch.name ? ` - ${data.currentBranch.name}` : ''}`
        : '';
    usePageHeaderSet({
        label: 'Sales',
        title: titleNode,
        tag: currentBranch
            ? `Current showroom ${currentBranch}. RSO sales contribution, trend and category mix.`
            : 'RSO sales contribution, trend, showroom history and category mix.',
    });

    /* Surface load failures the way the old loader did (toast on error). */
    useEffect(() => { if (rsoQuery.error) toast.error(rsoQuery.error); }, [rsoQuery.error]);

    const applyPreset = (p) => { const r = p.range(); setCustomPeriod(false); setFrom(r.from); setTo(r.to); };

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

    const rangeLabel = `${prettyDate(from)} → ${prettyDate(to)}`;

    return (
        <div className="page sales-page sales-rso-detail-page sdx">

            {/* ── Toolbar: back · presets · dates · current showroom · refresh ── */}
            <AppFilterBar className="sdx-filters" mobileTitle="Date range" applyLabel="Show results"
                actions={<><AppButton variant="ghost"
                    type="button"
                    className="sov-iconbtn"
                    onClick={() => navigate(-1)}
                    aria-label="Back"
                    title="Back"
                >
                    <IconArrowL size={15} />
                </AppButton><div className="sov-toolbar__end">
                    {data?.currentBranch?.code && (
                        <span
                            className="sov-code sov-code--soft"
                            title={`Current showroom — most recent sale on ${String(data.currentBranch.lastSaleDate).slice(0, 10)}`}
                        >
                            {data.currentBranch.code}
                            {data.currentBranch.name ? ` · ${data.currentBranch.name}` : ''}
                        </span>
                    )}
                    <AppButton variant="ghost"
                        type="button"
                        className={`sov-iconbtn ${busy ? 'is-busy' : ''}`}
                        onClick={load}
                        disabled={busy}
                        aria-label="Refresh"
                        title="Refresh"
                    >
                        <IconRefresh size={15} />
                    </AppButton>
                </div></>}>
<AppDropdown label="Period" value={preset}
                    options={[...PRESETS.map((p) => ({ value: p.key, label: p.label })), { value: 'custom', label: 'Custom' }]}
                    allowClear={false} searchable={false}
                    onChange={(key) => {
                        if (key === 'custom') { setCustomPeriod(true); return; }
                        const selected = PRESETS.find((p) => p.key === key);
                        if (selected) applyPreset(selected);
                    }} />
<div className="sov-toolbar__dates">
                    <AppDatePicker
                         className="sdx-date-field" value={from} max={to}
                        onChange={(value) => { if (value) { setCustomPeriod(true); setFrom(value); } }}
                        label="From date"
                    />
                    <span className="sov-toolbar__arrow" aria-hidden>→</span>
                    <AppDatePicker
                         className="sdx-date-field" value={to} min={from}
                        onChange={(value) => { if (value) { setCustomPeriod(true); setTo(value); } }}
                        label="To date"
                    />
                </div>
            </AppFilterBar>

            {/* ONE brand loader until data EXISTS — `busy` is false on the
               first paint, so gating on it flashes ₹0 content. */}
            {rsoQuery.backgroundError && <div className="sdx-meta" role="status">RSO refresh failed. Showing the last loaded report; use Refresh to retry.</div>}
            {!data ? (
                rsoQuery.loading ? <BrandLoader label="Loading RSO profile…" className="sov-pageloader" /> :
                <EntityEmptyState title="RSO report unavailable" hint={rsoQuery.error || 'Check your connection, then try again.'}
                    action={<AppButton variant="secondary" onClick={load}>Retry RSO</AppButton>} />
            ) : (
            <>
            {/* ── KPI row (range-scoped) ── */}
            <div className="sov-kpis">
                <KpiCard
                    accent="indigo"
                    icon={<IconReports size={16} />}
                    label="Sale Value"
                    value={compactRs(data?.totals?.value)}
                    title={fmtRsFull(data?.totals?.value)}
                    sub={`${fmtN(data?.totals?.bills)} bills · ${fmtN(data?.totals?.pieces)} pcs in range`}
                />
                <KpiCard
                    accent="blue"
                    icon={<IconFile size={16} />}
                    label="Pieces"
                    value={fmtN(data?.totals?.pieces)}
                    sub="Tag line items"
                />
                <KpiCard
                    accent="violet"
                    icon={<IconGrid size={16} />}
                    label="Bills"
                    value={fmtN(data?.totals?.bills)}
                    sub="Unique invoices"
                />
                <KpiCard
                    accent="amber"
                    icon={<IconClock size={16} />}
                    label="Avg Ticket"
                    value={compactRs(data?.totals?.avgTicket)}
                    title={fmtRsFull(data?.totals?.avgTicket)}
                    sub="Per bill"
                />
                <KpiCard
                    accent="teal"
                    icon={<IconHome size={16} />}
                    label="Showrooms"
                    value={fmtN(data?.totals?.branches)}
                    sub="Branches operated in"
                />
                <KpiCard
                    accent="rose"
                    icon={<IconShield size={16} />}
                    label="Discount"
                    value={compactRs(data?.totals?.discount)}
                    title={fmtRsFull(data?.totals?.discount)}
                    sub="Total discount given"
                />
            </div>

            {/* ── Range-scoped category mix ── */}
            {data && (
                <Section id="srd-cats" title="Category Pulse" sub={rangeLabel}>
                    <div className="sdx-stack">
                        <SalesSummaryCard
                            label="RANGE TOTAL"
                            totalValue={data?.totals?.value || 0}
                            totalBills={data?.totals?.bills || 0}
                            totalPieces={data?.totals?.pieces || 0}
                            avgTicket={data?.totals?.avgTicket || 0}
                            byCategory={data?.byCategory || []}
                        />
                        <SalesCategoryGrid
                            byCategory={data?.byCategory || []}
                            totalValue={data?.totals?.value || 0}
                            totalPieces={data?.totals?.pieces || 0}
                        />
                        <CatLegend />
                    </div>
                </Section>
            )}

            {/* ── Monthly Cadence (13 months) ── */}
            <Section
                id="srd-cadence"
                title="Monthly Cadence"
                sub="13 months · category mix per month"
                right={allowExport ? (
                    <AppButton
                        variant="ghost"
                        size="sm"
                        onClick={exportTrendCsv}
                        icon={<IconDownload size={13} />}
                        disabled={!trendWithTotal.list.length}
                    >
                        CSV
                    </AppButton>
                ) : undefined}
            >
                <div className="sdx-stack">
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

                    {busy && !data && <CardGridSkeleton cards={6} />}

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

                    {trendWithTotal.list.length > 0 && <CatLegend />}

                    {!busy && !trendWithTotal.list.length && (
                        <div className="sov-empty">No monthly trend data.</div>
                    )}
                </div>
            </Section>

            {/* ── Product Mix (master → sub-cat drill) ── */}
            <Section
                id="srd-products"
                title="Product Pulse"
                sub="master category · click to drill into sub-categories"
            >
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
                                /* Sub-cats render as their own mini-card grid in
                                 * extras — the standard 4-cat grid stays hidden. */
                                const subCards = (
                                    <ProductSubcategoryCards
                                        rows={childs}
                                        masterValue={Number(mc.value) || 0}
                                        grandValue={Number(grandValue) || 0}
                                        masterLabel={CAT_LABEL(slug)}
                                    />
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
                                                className="sdx-catdot"
                                                style={{ background: DRILL_CAT_COLOR[slug] }}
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
            </Section>
            </>
            )}
        </div>
    );
};

export default SalesRsoDetail;
