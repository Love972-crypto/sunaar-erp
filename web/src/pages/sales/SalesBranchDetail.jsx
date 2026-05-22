import { useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { AnimatePresence, motion } from 'framer-motion';

import { salesApi } from '../../api/sales.js';
import {
    IconArrowL, IconRotate, IconDownload,
    IconCircle, IconReports, IconFile, IconGrid, IconClock, IconHome,
} from '../../components/ui/Icons.jsx';
import { SalesDateField } from '../../components/sales/SalesDateField.jsx';
import { AnimatedRupee, AppButton } from '../../components/shared/index.js';
import {
    CAT_ORDER,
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
    const [openRsos, setOpenRsos] = useState({});
    const [showMonthBreakdown, setShowMonthBreakdown] = useState(false);

    const branchTitle = `${decodeURIComponent(code || '')}${data?.name ? ` - ${data.name}` : ''}`;
    usePageHeaderSet({
        label: 'Sales',
        title: branchTitle || 'Showroom Profile',
        tag: 'Showroom-level sales pulse, category mix, RSO ranking and product contribution.',
    });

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

    return (
        <div className="page sales-page sales-branch-detail-page">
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
                <div className="label"><IconCircle size={11}/> &nbsp;Sales - Showroom Profile</div>
                <h1 className="name">
                    {decodeURIComponent(code || '')}
                    {data?.name && <span style={{ color: 'var(--text-muted)', fontWeight: 400, marginLeft: 'var(--space-3)' }}>— {data.name}</span>}
                </h1>
                <p className="tag">
                    Showroom-level pulse — 13-month cadence with main-category mix, top RSOs at this branch,
                    sub-categories sold. Drill into any RSO for their full profile.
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
                    <div className="label">RSOs / Vendors</div>
                    <div className="value">{fmtN(data?.totals?.rsos)} / {fmtN(data?.totals?.vendors)}</div>
                    <p className="hint">Active in range.</p>
                    <span className="sales-kpi-icon" aria-hidden><IconHome /></span>
                </motion.article>
                <motion.article className="kpi-card" variants={STAGGER_ITEM_VARIANTS}>
                    <div className="label">Discount</div>
                    <div className="value" title={fmtRsFull(data?.totals?.discount)}>
                        <AnimatedRupee value={data?.totals?.discount} />
                    </div>
                    <p className="hint">Total discount given.</p>
                    <span className="sales-kpi-icon" aria-hidden><IconCircle /></span>
                </motion.article>
            </motion.section>

            {/* ── Range-scoped category mix card ────────────────────── */}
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

            {/* ── Monthly Cadence (13 months) ───────────────────────── */}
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

                {!busy && !trendWithTotal.list.length && (
                    <div className="empty">No monthly trend data.</div>
                )}
            </section>

            {/* ── RSO Pulse (top sellers at this branch) ────────────── */}
            <section className="rise d3 panel" style={{ marginBottom: 'var(--section-gap)' }}>
                <div className="panel-head sales-trend-head">
                    <h3>RSO Pulse (this branch)</h3>
                </div>

                <AsyncContentRegion
                    busy={busy && !data}
                    ready={!!data}
                    minHeight={240}
                    skeleton={<CardGridSkeleton cards={6} />}
                >
                    {data && (data.rsos || []).length > 0 && (
                        <motion.div
                            className="sales-daily-rows"
                            role="list"
                            initial="hidden"
                            animate="show"
                            variants={DAILY_LIST_VARIANTS}
                        >
                            {(data.rsos || []).map((r, i) => {
                                const name = r.name || '(UNASSIGNED)';
                                const clickable = name && name !== '(UNASSIGNED)';
                                const badge = String(name).trim().split(/\s+/)[0].slice(0, 3).toUpperCase() || 'RSO';
                                return (
                                    <SalesEntityRow
                                        key={`${name}-${i}`}
                                        row={r}
                                        isOpen={!!openRsos[name]}
                                        onToggle={() => toggleRso(name)}
                                        badge={badge}
                                        title={name}
                                        subtitle={`${Number(r.pct || 0).toFixed(1)}% share`}
                                        showCategoryGrid={false}
                                        extras={clickable ? (
                                            <div className="sales-daily-row__actions">
                                                <AppButton
                                                    variant="secondary"
                                                    size="sm"
                                                    onClick={() => openRso(name)}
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

                    {data && !(data.rsos || []).length && (
                        <div className="empty">No RSOs in range.</div>
                    )}
                </AsyncContentRegion>
            </section>

            {/* ── Product Pulse (sub-category) — grid of mini cards ───── */}
            <section className="rise d3 panel" style={{ marginBottom: 'var(--section-gap)' }}>
                <div className="panel-head">
                    <h3>Product Pulse (sub-category)</h3>
                    <p>What this showroom sells most of, in selected range.</p>
                </div>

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
                            {(data.subCategories || []).map((s) => (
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

                    {data && !(data.subCategories || []).length && (
                        <div className="empty">No sub-category data.</div>
                    )}
                </AsyncContentRegion>
            </section>
        </div>
    );
};

export default SalesBranchDetail;
