/* Showroom Profile (drill target of Sales Overview showroom rows).
 *
 * Anvatrix language (.sdx): compact sov-toolbar (back · presets ·
 * dates · refresh), shared KpiCard row, every section in the shared
 * SectionCard. All data, URL-param handling (?from&to), exports and
 * drill links unchanged. Styles: styles/sales-drill.css.
 */
import { useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { AnimatePresence, motion } from 'framer-motion';

import { salesApi } from '../../api/sales.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import {
    IconArrowL, IconRefresh, IconDownload,
    IconCircle, IconReports, IconFile, IconGrid, IconClock, IconHome,
} from '../../components/ui/Icons.jsx';
import {
    AnimatedRupee, AppButton, AppDatePicker, AppDropdown, AppFilterBar, AppPagination, BrandLoader, EntityEmptyState, KpiCard, SectionCard as Section,
} from '../../components/shared/index.js';
import { useClientPager } from '../../components/shared/useClientPager.js';
import {
    CAT_ORDER,
    SalesCategoryGrid,
    SalesEntityRow,
    SalesPeriodRow,
    SalesSummaryCard,
    SalesTrendLineChart,
    SalesCadenceToggle,
    STAGGER_EASE,
    STAGGER_ITEM_VARIANTS,
    DAILY_LIST_VARIANTS,
} from '../../components/sales/SalesCadenceParts.jsx';
import { AsyncContentRegion, CardGridSkeleton } from '../../components/ui/AsyncContentRegion.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { canExportStock } from '../../utils/permissions.js';
import { toCsv, downloadCsv } from '../../utils/csv.js';
import { compactRs, fullRs, fullN, prettyMonth, prettyDate } from '../../utils/numberFormat.js';
import { rsoDisplay, withoutAdminRso } from '../../utils/rso.js';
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

/* Category colour legend — single palette source (same hexes as the
 * Sales Overview legend). */
const DRILL_CATS = [
    { slug: 'gold-plain',        label: 'Gold Plain', color: '#f59e0b' },
    { slug: 'diamond-jewellery', label: 'Diamond',    color: '#06b6d4' },
    { slug: 'pjws',              label: 'PJWS',       color: '#f43f5e' },
    { slug: 'others',            label: 'Others',     color: '#8b5cf6' },
];
const CatLegend = () => (
    <div className="sov-legend" aria-hidden>
        {DRILL_CATS.map((c) => (
            <span key={c.slug} className="sov-legend__item">
                <span className="sov-legend__dot" style={{ background: c.color }} />{c.label}
            </span>
        ))}
    </div>
);

export const SalesBranchDetail = () => {
    const { code }   = useParams();
    const navigate   = useNavigate();
    const { user }   = useAuth();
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
    const [openRsos, setOpenRsos] = useState({});
    const [showMonthBreakdown, setShowMonthBreakdown] = useState(false);

    /* Showroom profile — keyed by route param + range, so a new branch or
       a new range refetches automatically (React Query nulls→loads the
       gate on key change; no manual setData(null) needed). Cached 60s.
       NOTE: declared BEFORE branchTitle below, which reads data?.name. */
    const branchQuery = useApiQuery(
        ['sales', 'branch-detail', { code: decodeURIComponent(code || ''), from, to }],
        () => salesApi.branchDetail(decodeURIComponent(code), { from, to }),
        {
            /* Keep the loaded profile visible while a new DATE RANGE loads — a
               filter change must not replay the page loader (STATE_PATTERNS).
               A different SHOWROOM still hard-gates: carrying one branch's
               figures under another branch's title would misreport data. */
            placeholderData: (previous, previousQuery) => (
                previousQuery?.queryKey?.[2]?.code === decodeURIComponent(code || '')
                    ? previous : undefined
            ),
        },
    );
    const data = branchQuery.data;
    const busy = branchQuery.isFetching;
    const load = branchQuery.refetch;
    const productPager = useClientPager(data?.subCategories || []);

    const branchTitle = `${decodeURIComponent(code || '')}${data?.name ? ` - ${data.name}` : ''}`;
    usePageHeaderSet({
        label: 'Sales',
        title: branchTitle || 'Showroom Profile',
        tag: 'Showroom-level sales pulse, category mix, RSO ranking and product contribution.',
    });

    /* Surface load failures the way the old loader did (toast on error). */
    useEffect(() => { if (branchQuery.error) toast.error(branchQuery.error); }, [branchQuery.error]);

    const applyPreset = (p) => { const r = p.range(); setCustomPeriod(false); setFrom(r.from); setTo(r.to); };

    const toggleMonth = (m) => setOpenMonths((s) => ({ ...s, [m]: !s[m] }));
    const toggleRso   = (k) => setOpenRsos((s) => ({ ...s, [k]: !s[k] }));
    const openRso = (name) => {
        if (!name || name === '(UNASSIGNED)') return;
        navigate(`/sales/rso/${encodeURIComponent(name)}?from=${from}&to=${to}`);
    };

    /* 13-month aggregate + category roll-up so the Monthly Cadence
     * summary card can render Gold/Diamond/PJWS/Others share. */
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

    const rangeLabel = `${prettyDate(from)} → ${prettyDate(to)}`;

    return (
        <div className="page sales-page sales-branch-detail-page sdx">

            {/* ── Toolbar: back · presets · dates · refresh ── */}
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

            {/* ONE brand loader until data EXISTS — gating on `busy` flashes
               ₹0 content on the first paint (busy is still false there). */}
            {branchQuery.backgroundError && <div className="sdx-meta" role="status">Showroom refresh failed. Showing the last loaded report; use Refresh to retry.</div>}
            {!data ? (
                branchQuery.loading ? <BrandLoader label="Loading showroom…" className="sov-pageloader" /> :
                <EntityEmptyState title="Showroom report unavailable" hint={branchQuery.error || 'Check your connection, then try again.'}
                    action={<AppButton variant="secondary" onClick={load}>Retry showroom</AppButton>} />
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
                    label="RSOs / Vendors"
                    value={`${fmtN(data?.totals?.rsos)} / ${fmtN(data?.totals?.vendors)}`}
                    sub="Active in range"
                />
                <KpiCard
                    accent="rose"
                    icon={<IconCircle size={16} />}
                    label="Discount"
                    value={compactRs(data?.totals?.discount)}
                    title={fmtRsFull(data?.totals?.discount)}
                    sub="Total discount given"
                />
            </div>

            {/* ── Range-scoped category mix ── */}
            {data && (
                <Section id="sbd-cats" title="Category Pulse" sub={rangeLabel}>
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
                id="sbd-cadence"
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
                            id="sales-branch-month-list"
                        />
                    )}

                    <AnimatePresence initial={false}>
                        {showMonthBreakdown && trendWithTotal.list.length > 0 && (
                            <motion.div
                                id="sales-branch-month-list"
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

            {/* ── RSO Pulse (top sellers at this branch) ── */}
            <Section id="sbd-rsos" title="RSO Pulse" sub="this branch · in range">
                <AsyncContentRegion
                    busy={busy && !data}
                    ready={!!data}
                    minHeight={240}
                    skeleton={<CardGridSkeleton cards={6} />}
                >
                    {data && withoutAdminRso(data.rsos).length > 0 && (
                        <motion.div
                            className="sales-daily-rows"
                            role="list"
                            initial="hidden"
                            animate="show"
                            variants={DAILY_LIST_VARIANTS}
                        >
                            {withoutAdminRso(data.rsos).map((r, i) => {
                                const raw = r.name || '(UNASSIGNED)';
                                const { name, empCode } = rsoDisplay(r);
                                const clickable = raw && raw !== '(UNASSIGNED)';
                                return (
                                    <SalesEntityRow
                                        key={`${raw}-${i}`}
                                        row={r}
                                        isOpen={!!openRsos[raw]}
                                        onToggle={() => toggleRso(raw)}
                                        badge={empCode || '—'}
                                        className="is-rso"
                                        title={name || raw}
                                        subtitle={`${Number(r.pct || 0).toFixed(1)}% share`}
                                        showCategoryGrid={false}
                                        extras={clickable ? (
                                            <div className="sales-daily-row__actions">
                                                <AppButton
                                                    variant="secondary"
                                                    size="sm"
                                                    onClick={() => openRso(raw)}
                                                >
                                                    Open 13-month RSO profile
                                                </AppButton>
                                            </div>
                                        ) : null}
                                    />
                                );
                            })}
                        </motion.div>
                    )}

                    {data && !withoutAdminRso(data.rsos).length && (
                        <div className="sov-empty">No RSOs in range.</div>
                    )}
                </AsyncContentRegion>
            </Section>

            {/* ── Product Pulse (sub-category) ── */}
            <Section
                id="sbd-subcats"
                title="Product Pulse"
                sub="what this showroom sells most · in range"
            >
                <AsyncContentRegion
                    busy={busy && !data}
                    ready={!!data}
                    minHeight={200}
                    skeleton={<CardGridSkeleton cards={6} />}
                >
                    {data && (data.subCategories || []).length > 0 && (
                        <motion.div
                            className="sales-subcat-grid"
                            role="list"
                            initial="hidden"
                            animate="show"
                            variants={DAILY_LIST_VARIANTS}
                        >
                            {productPager.pageRows.map((s) => (
                                <motion.div
                                    key={s.subcat}
                                    className="sales-subcat-card"
                                    role="listitem"
                                    variants={STAGGER_ITEM_VARIANTS}
                                >
                                    <div className="sales-subcat-card__head">
                                        <strong>{s.subcat}</strong>
                                        <span>{Number(s.pct || 0).toFixed(1)}%</span>
                                    </div>
                                    <div className="sales-subcat-card__value" title={fmtRsFull(s.value)}>
                                        <AnimatedRupee value={s.value} />
                                    </div>
                                    <div className="sales-subcat-card__meta">
                                        {fmtN(s.pieces)} pieces
                                    </div>
                                </motion.div>
                            ))}
                        </motion.div>
                    )}

                    {data && (
                        <AppPagination
                            page={productPager.page}
                            pageCount={productPager.pages}
                            totalRecords={productPager.filteredTotal}
                            onChange={productPager.setPage}
                            loading={busy}
                            ariaLabel="Showroom product pulse pagination"
                        />
                    )}

                    {data && !(data.subCategories || []).length && (
                        <div className="sov-empty">No sub-category data.</div>
                    )}
                </AsyncContentRegion>
            </Section>
            </>
            )}
        </div>
    );
};

export default SalesBranchDetail;
