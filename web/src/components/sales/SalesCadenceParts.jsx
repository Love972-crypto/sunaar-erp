/* Shared cadence-style building blocks for the Sales surfaces.
 * Same vocabulary the Sales Overview uses — line chart with hover
 * tooltip, expandable rows, category breakdown grid — so the detail
 * pages (Showroom-wise / RSO-wise / Category-wise) render with the
 * exact same motion + glass + token system. No HTML tables. */

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { salesTrendGeometry } from '../../utils/salesTrendGeometry.js';
import { paymentMoneyTitle } from '../../utils/paymentPresentation.js';

import { AnimatedRupee, MetricSplit } from '../shared/index.js';
import { IconChevD } from '../ui/Icons.jsx';
import {
    compactRs, fullRs, fullN, formatPct,
    prettyDate, prettyMonth,
} from '../../utils/numberFormat.js';

/* Category meta — same vocabulary the dashboard uses. Local copy so
 * each consumer can render without poking into SalesDashboard.
 * Antique and PJWS are one category (owner definition), so the 'pjws' slug
 * reads 'Antique / PJWS' — the same name as the target head. The slug itself
 * never changes. Colours are the validated category tokens in
 * styles/theme.css (light and dark values; Others is #6d5bb0 per OQ-18). */
export const CAT_ORDER = ['gold-plain', 'diamond-jewellery', 'pjws', 'others'];
const CAT_META = {
    'gold-plain':        { label: 'Gold Plain',     shortLabel: 'Gold',  color: 'var(--color-category-gold)'    },
    'diamond-jewellery': { label: 'Diamond',        shortLabel: 'Dia',   color: 'var(--color-category-diamond)' },
    'pjws':              { label: 'Antique / PJWS', shortLabel: 'PJWS',  color: 'var(--color-category-pjws)'    },
    'others':            { label: 'Others',         shortLabel: 'Other', color: 'var(--color-category-others)'  },
    /* Sales with no main category (W8-06, U154): its own fifth reporting
       bucket, never folded into Others. Muted ink, not a category hue. */
    'unclassified':      { label: 'Unclassified',   shortLabel: 'Uncl.', color: 'var(--color-text-muted)'       },
};
/* The five disjoint reporting buckets, in grid order. CAT_ORDER stays the four
   mapped categories (mix strips and older payloads). */
export const BUCKET_ORDER = [...CAT_ORDER, 'unclassified'];
export const CAT_LABEL = (slug) => CAT_META[slug]?.label || slug;
export const CAT_COLOR = (slug) => CAT_META[slug]?.color || 'var(--color-text-muted)';

const fmtRs     = (n) => compactRs(n);
const fmtRsFull = (n) => fullRs(n);
const fmtN      = (n) => fullN(n, 0);
const fmtMixPct = (n) => Number(n) === 0 ? '0%' : formatPct(n);
/* Signed compact rupees: a net-negative (return) amount reads "-₹1.2k",
 * never "₹-1.2k". Positive values are unchanged. */
const fmtSignedRs = (n) => (Number(n) < 0 ? `-${compactRs(Math.abs(Number(n)))}` : compactRs(n));
const isKnownNumber = (value) => value != null && value !== '' && Number.isFinite(Number(value));

/* Weight under a category cell: carats for diamond, grams for Gold Plain,
 * Antique / PJWS and Others. Shown only when the payload reports the field;
 * a reported but unknown weight reads "No weight data", never 0. */
const WEIGHT_FIELDS = {
    'diamond-jewellery': { keys: ['dmd_carat', 'dmdCarat'], unit: 'ct', digits: 2 },
    default:             { keys: ['net_weight_g', 'netWeight'], unit: 'g', digits: 1 },
};
const categoryWeight = (slug, row) => {
    if (!row || typeof row !== 'object') return null;
    const spec = WEIGHT_FIELDS[slug] || WEIGHT_FIELDS.default;
    const key = spec.keys.find((name) => Object.hasOwn(row, name));
    if (key == null) return null;
    return isKnownNumber(row[key]) ? `${fullN(row[key], spec.digits)} ${spec.unit}` : 'No weight data';
};

/* Sales with no main category stay inside Others (so the four buckets still
 * add up to the total) and are disclosed on the Others cell. */
const unclassifiedNote = (row) => {
    const unclassified = row?.unclassified;
    if (!unclassified || typeof unclassified !== 'object') return null;
    const pieces = isKnownNumber(unclassified.pieces) ? Number(unclassified.pieces) : null;
    const known = isKnownNumber(unclassified.value);
    const value = known ? Number(unclassified.value) : null;
    if (!(pieces > 0) && !(known && value !== 0)) return null;
    const lines = pieces == null ? '' : ` (${fmtN(pieces)} ${pieces === 1 ? 'line' : 'lines'})`;
    return known
        ? { text: `Includes ${fmtSignedRs(value)} unclassified${lines}`, title: `${paymentMoneyTitle(value)} of Others has no main category` }
        : { text: `Includes unclassified records with no known amount${lines}`, title: 'Some Others records have no main category and no amount' };
};

const canonicalCategorySlug = (slug) => (
    slug === 'diamond' ? 'diamond-jewellery'
        : slug === 'other' ? 'others'
            : slug
);

/**
 * Visible category percentages for dense dashboard rows and summary cards.
 * Colour is retained as a secondary cue, but never carries the data alone.
 */
export const SalesCategoryMixValues = ({ byCategory = [], className = '', preserveMissing = false }) => {
    const normalised = (byCategory || []).map((row) => ({
        ...row,
        slug: canonicalCategorySlug(row?.slug),
        value: Number(row?.value) || 0,
    }));
    if (!normalised.length) return null;

    const total = normalised.reduce((sum, row) => sum + row.value, 0);
    const items = CAT_ORDER.map((slug) => {
        const row = normalised.find((entry) => entry.slug === slug);
        const suppliedPct = Number(row?.pct);
        const hasSuppliedPct = row?.pct !== null
            && row?.pct !== undefined
            && Number.isFinite(suppliedPct);
        const pct = hasSuppliedPct
            ? suppliedPct
            : total > 0 ? ((row?.value || 0) / total) * 100 : 0;
        const meta = CAT_META[slug];

        return {
            key: slug,
            label: meta.shortLabel,
            value: preserveMissing && !hasSuppliedPct ? 'Not available' : fmtMixPct(pct),
            color: meta.color,
            title: `${meta.label}: ${preserveMissing && row?.value == null ? 'No data' : fmtRsFull(row?.value || 0)} · ${preserveMissing && !hasSuppliedPct ? 'Not available' : fmtMixPct(pct)}`,
        };
    });

    return (
        <MetricSplit
            items={items}
            className={className}
            ariaLabel="Category mix percentages"
        />
    );
};

export const STAGGER_EASE = [0.32, 0.72, 0, 1];
export const PULSE_PARENT_VARIANTS = {
    hidden: { opacity: 1 },
    show:   { opacity: 1, transition: { staggerChildren: 0.06 } },
};
export const STAGGER_ITEM_VARIANTS = {
    hidden: { opacity: 0, y: 8 },
    show:   { opacity: 1, y: 0, transition: { duration: 0.25, ease: STAGGER_EASE } },
};
export const DAILY_LIST_VARIANTS = {
    hidden: { opacity: 1 },
    show:   { opacity: 1, transition: { staggerChildren: 0.04 } },
};

const MONTH_BADGES = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];

/* ─── Category breakdown grid ──────────────────────────────────────
 * Mini-cards per category + a TOTAL footer. Replaces the old <table>-based
 * layouts everywhere. When the rows carry weights (net_weight_g / dmd_carat)
 * each cell shows grams or carats.
 * - `buckets` (the API's five disjoint reporting buckets: gold-plain,
 *   diamond-jewellery, pjws, others, unclassified) renders five cells:
 *   Unclassified is its own visible bucket and Others is mapped Others only.
 * - Without `buckets` (an older payload) it falls back to the four canonical
 *   categories from `byCategory`, where Unclassified sits inside Others and
 *   the Others cell discloses it ("Includes ... unclassified"). */
export const SalesCategoryGrid = ({ byCategory = [], buckets = null, totalValue = 0, totalPieces = 0,
    pieceLabel = 'pieces', pieceShortLabel = 'pcs', totalShare = 100, preserveMissing = false, animateValues = true }) => {
    const fiveBuckets = Array.isArray(buckets);
    const source = fiveBuckets ? buckets : byCategory;
    const cats = (fiveBuckets ? BUCKET_ORDER : CAT_ORDER).map((slug) => {
        const c = (source || []).find((x) => canonicalCategorySlug(x?.slug) === slug);
        return {
            slug,
            label: CAT_LABEL(slug),
            color: CAT_COLOR(slug),
            value: preserveMissing && c?.value == null ? null : Number(c?.value) || 0,
            pct:   preserveMissing && c?.pct == null ? null : Number(c?.pct) || 0,
            pieces: preserveMissing && c?.pieces == null ? null : Number(c?.pieces) || 0,
            weight: categoryWeight(slug, c),
            unclassified: !fiveBuckets && slug === 'others' ? unclassifiedNote(c) : null,
        };
    });
    return (
        <div className="sales-cat-grid" data-category-buckets={fiveBuckets ? BUCKET_ORDER.length : undefined}>
            {cats.map((c) => (
                <div
                    className="sales-cat-grid__cell"
                    key={c.slug}
                    data-bucket={c.slug}
                    style={{ '--sales-cat-color': c.color }}
                >
                    <div className="sales-cat-grid__cell-head">
                        <span className="sales-cat-grid__dot" aria-hidden style={{ background: c.color }} />
                        <strong>{c.label}</strong>
                        <span className="sales-cat-grid__cell-pct">{c.pct == null ? 'Not available' : `${c.pct.toFixed(1)}%`}</span>
                    </div>
                    <div className="sales-cat-grid__cell-value" title={c.value == null ? 'No observed amount' : (preserveMissing ? paymentMoneyTitle : fmtRsFull)(c.value)}>
                        {c.value == null ? 'No data' : <AnimatedRupee value={c.value} animateValue={animateValues} />}
                    </div>
                    <div className="sales-cat-grid__cell-meta">
                        {c.pieces == null ? 'No data' : fmtN(c.pieces)} {pieceLabel}
                        {c.weight && <> · <span data-category-weight={c.slug}>{c.weight}</span></>}
                    </div>
                    {c.unclassified && (
                        <div className="sales-cat-grid__cell-meta" data-category-unclassified="true" title={c.unclassified.title}>
                            {c.unclassified.text}
                        </div>
                    )}
                    {c.slug === 'unclassified' && (
                        <div className="sales-cat-grid__cell-meta">No main category mapped · counted in the total, never dropped</div>
                    )}
                </div>
            ))}
            <div className="sales-cat-grid__total">
                <span className="sales-cat-grid__total-label">TOTAL</span>
                <strong className="sales-cat-grid__total-value" title={preserveMissing && totalValue == null ? 'No observed amount' : (preserveMissing ? paymentMoneyTitle : fmtRsFull)(totalValue)}>
                    {preserveMissing && totalValue == null ? 'No data' : <AnimatedRupee value={totalValue} animateValue={animateValues} />}
                </strong>
                <span className="sales-cat-grid__total-meta">{preserveMissing && totalPieces == null ? 'No data' : fmtN(totalPieces)} {pieceShortLabel}{totalShare != null ? ` · ${Number(totalShare).toFixed(1)}%` : ''}</span>
            </div>
        </div>
    );
};

/* ─── Responsive line chart with hover tooltip ─────────────────────
 * Generic across daily/monthly via `xKey` + `xLabel`. Each data row
 * needs at minimum { [xKey]: string, value: number }; bills, pieces,
 * avgTicket and byCategory are optional and enrich the tooltip. */
export const SalesTrendLineChart = ({
    data = [],
    xKey = 'date',
    xLabel = prettyDate,
    headTitle = 'Daily trend',
    preserveMissing = false,
    pieceLabel = 'pcs',
    /* Label for a slot with no records (preserveMissing only), e.g. 'No records'. */
    missingLabel = 'No data',
}) => {
    /* Signed compact amounts inside the chart: returns can make a day negative. */
    const fmtRs = fmtSignedRs;
    const chartId = useId().replace(/:/g, '');
    const chartFullRs = preserveMissing ? paymentMoneyTitle : fmtRsFull;
    const containerRef = useRef(null);
    const [containerW, setContainerW] = useState(800);
    const [hoverIdx, setHoverIdx] = useState(null);

    useEffect(() => {
        const el = containerRef.current;
        if (!el || typeof ResizeObserver === 'undefined') return undefined;
        const ro = new ResizeObserver((entries) => {
            for (const entry of entries) {
                setContainerW(Math.max(preserveMissing ? 1 : 280, Math.round(entry.contentRect.width)));
            }
        });
        ro.observe(el);
        return () => ro.disconnect();
    }, [preserveMissing]);

    const H = 220, padL = 56, padR = 28, padT = 16;
    const W = containerW;
    const { sorted, stats, points, baseY, linePath, areaPath, yTicks, innerWidth } = useMemo(
        () => salesTrendGeometry(data, { xKey, width: W, height: H, preserveMissing }),
        [data, xKey, W, preserveMissing],
    );
    if (!sorted.length || innerWidth <= 0) {
        return <div ref={containerRef} className="sales-trend-line-chart is-empty">No trend data.</div>;
    }

    /* Adaptive x-axis labels — the long "DD-MMM-YYYY" labels need
     * ≈100px each not to collide. Width breakpoints are tuned for
     * Oswald at 10px font: 2 labels < 420px, 3 labels < 720px, then
     * 5 labels above that. */
    const xLabelIndices = (() => {
        const n = sorted.length;
        if (n <= 1) return [0];
        if (n === 2 || W < 420) return [0, n - 1];
        if (W < 720 || n <= 3) return [0, Math.floor(n / 2), n - 1];
        if (n <= 5) return sorted.map((_, i) => i);
        return [0, Math.floor(n * 0.25), Math.floor(n * 0.5), Math.floor(n * 0.75), n - 1];
    })();

    const xAnchor = (idx) =>
        idx === 0 ? 'start' : idx === sorted.length - 1 ? 'end' : 'middle';

    const dataKey = `${sorted[0][xKey]}::${sorted[sorted.length - 1][xKey]}::${sorted.length}`;

    /* Tooltip: center over the point, clamp horizontally, and use
     * above/below placement so narrow screens never get negative side
     * offsets or clipped cards. */
    const PAD = 8;
    const tooltipW = Math.min(280, Math.max(200, W - PAD * 2));
    const tooltipH = 200;
    const tipGap = 12;
    const candidatePoint = hoverIdx != null ? points[hoverIdx] : null;
    const hoverPoint = candidatePoint?.value != null ? candidatePoint : null;

    let tipPlacement = 'top';
    let tipLeft = 0;
    let tipTop  = 0;

    if (hoverPoint) {
        const above = hoverPoint.y > H * 0.48;
        tipPlacement = above ? 'top' : 'bottom';
        const maxLeft = Math.max(PAD, W - tooltipW - PAD);
        const wantLeft = hoverPoint.x - tooltipW / 2;
        tipLeft = Math.min(maxLeft, Math.max(PAD, wantLeft));
        tipTop  = above
            ? Math.max(PAD, hoverPoint.y - tooltipH - tipGap)
            : Math.max(PAD, hoverPoint.y + tipGap);
    }

    return (
        <div ref={containerRef} className="sales-trend-line-chart">
            <div className="sales-trend-line-chart__head">
                <strong>{headTitle}</strong>
                <span>
                    {stats ? <>Min <b title={chartFullRs(stats.min)}>{fmtRs(stats.min)}</b>
                    {' · '}Max <b title={chartFullRs(stats.max)}>{fmtRs(stats.max)}</b>
                    {' · '}Avg <b title={chartFullRs(stats.avg)}>{fmtRs(stats.avg)}</b></> : 'No observed amounts'}
                </span>
            </div>
            {preserveMissing && <ul className="sr-only" aria-label={`${headTitle} values`}>
                {points.map(point => <li key={point.xv} data-missing={point.value == null || undefined}>{xLabel(point.xv)}: {point.value == null ? (point.missingLabel || missingLabel) : chartFullRs(point.value)}</li>)}
            </ul>}
            <div className="sales-trend-line-chart__viewport">
                <svg
                    width={W} height={H}
                    viewBox={`0 0 ${W} ${H}`}
                    role="img"
                    aria-label={`${headTitle} sales trend`}
                    className="sales-trend-line-chart__svg"
                    onMouseLeave={() => setHoverIdx(null)}
                >
                    {/* The series is data, not an action: soft ink (Pearl),
                        never the action gold (D-tokens-8). */}
                    <defs>
                        <linearGradient id={`sales-cadence-area-${chartId}`} x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0" stopColor="var(--color-text-soft)" stopOpacity="0.32" />
                            <stop offset="1" stopColor="var(--color-text-soft)" stopOpacity="0" />
                        </linearGradient>
                    </defs>
                    {yTicks.map((t, i) => (
                        <g key={`y-${i}`}>
                            <line
                                x1={padL} y1={t.y} x2={W - padR} y2={t.y}
                                stroke="var(--glass-border)" strokeDasharray="3 4" strokeWidth="1"
                            />
                            <text
                                x={padL - 8} y={t.y + 3}
                                textAnchor="end" fontSize="10"
                                fill="var(--text-muted)" fontFamily="var(--font)"
                            >
                                {fmtRs(t.v)}
                            </text>
                        </g>
                    ))}
                    {xLabelIndices.map((i) => (
                        <text
                            key={`x-${i}`}
                            x={points[i].x} y={H - 12}
                            textAnchor={xAnchor(i)} fontSize="10"
                            fill="var(--text-muted)" fontFamily="var(--font)"
                        >
                            {xLabel(points[i].xv)}
                        </text>
                    ))}
                    {preserveMissing && <line data-zero-baseline="true" x1={padL} x2={W - padR}
                        y1={baseY} y2={baseY} stroke="var(--text-muted)" strokeWidth="1" />}
                    <motion.path
                        key={`area-${dataKey}`}
                        d={areaPath}
                        fill={`url(#sales-cadence-area-${chartId})`}
                        initial={preserveMissing ? false : { opacity: 0 }}
                        animate={{ opacity: 1 }}
                        transition={{ duration: 0.4, ease: STAGGER_EASE, delay: 0.4 }}
                    />
                    <motion.path
                        key={`line-${dataKey}`}
                        d={linePath}
                        fill="none"
                        stroke="var(--color-text-soft)"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        data-trend-line="true"
                        initial={preserveMissing ? false : { pathLength: 0 }}
                        animate={{ pathLength: 1 }}
                        transition={{ duration: 0.9, ease: STAGGER_EASE }}
                    />
                    {hoverPoint && (
                        <line
                            x1={hoverPoint.x} y1={padT}
                            x2={hoverPoint.x} y2={baseY}
                            stroke="var(--color-text-soft)" strokeOpacity="0.32"
                            strokeWidth="1" strokeDasharray="3 4"
                        />
                    )}
                    {points.map((p, i) => {
                        if (p.value == null) {
                            /* A gap stays visible: a hollow marker on the zero
                               baseline, never a drawn zero or a skipped day. */
                            if (!preserveMissing) return null;
                            return (
                                <g key={`gap-${dataKey}-${i}`} data-missing-point={p.xv} aria-hidden="true">
                                    <title>{`${xLabel(p.xv)}: ${p.missingLabel || missingLabel}`}</title>
                                    <line x1={p.x} x2={p.x} y1={baseY - 6} y2={baseY + 6}
                                        stroke="var(--text-muted)" strokeWidth="1" strokeDasharray="2 2" />
                                    <circle cx={p.x} cy={baseY} r={3}
                                        fill="var(--surface)" stroke="var(--text-muted)" strokeWidth="1" />
                                </g>
                            );
                        }
                        const active = hoverIdx === i;
                        return (
                            <g key={`pt-${dataKey}-${i}`}>
                                {active && (
                                    <circle cx={p.x} cy={p.y} r={9}
                                        fill="var(--color-text-soft)" fillOpacity="0.18" />
                                )}
                                <motion.circle
                                    cx={p.x} cy={p.y} r={active ? 5 : 3}
                                    fill="var(--color-text-soft)"
                                    stroke="var(--surface)" strokeWidth="1.5"
                                    initial={preserveMissing ? false : { scale: 0, opacity: 0 }}
                                    animate={{ scale: 1, opacity: 1 }}
                                    transition={{
                                        duration: 0.18, ease: STAGGER_EASE,
                                        delay: 0.4 + (i / Math.max(points.length - 1, 1)) * 0.5,
                                    }}
                                />
                                <circle
                                    cx={p.x} cy={p.y} r={preserveMissing ? 22 : 16}
                                    fill="transparent"
                                    style={{ cursor: 'pointer' }}
                                    tabIndex={0}
                                    aria-label={`${xLabel(p.xv)}: ${chartFullRs(p.value)}`}
                                    onMouseEnter={() => setHoverIdx(i)}
                                    onFocus={() => setHoverIdx(i)}
                                    onBlur={() => setHoverIdx(null)}
                                />
                            </g>
                        );
                    })}
                </svg>
                <AnimatePresence>
                    {hoverPoint && (
                        <motion.div
                            key={hoverPoint.xv}
                            className={`sales-trend-line-chart__tooltip is-${tipPlacement}`}
                            style={{
                                left: `${tipLeft}px`,
                                top:  `${tipTop}px`,
                                width: `${tooltipW}px`,
                            }}
                            initial={{ opacity: 0, scale: 0.94 }}
                            animate={{ opacity: 1, scale: 1 }}
                            exit={{ opacity: 0, scale: 0.97 }}
                            transition={{ duration: 0.18, ease: STAGGER_EASE }}
                            role="tooltip"
                        >
                            <div className="sales-trend-line-chart__tooltip-head">
                                <strong>{xLabel(hoverPoint.xv)}</strong>
                                <b title={chartFullRs(hoverPoint.value)}>{fmtRs(hoverPoint.value)}</b>
                            </div>
                            <div className="sales-trend-line-chart__tooltip-meta">
                                {hoverPoint.bills == null ? 'No data' : fmtN(hoverPoint.bills)} bills · {hoverPoint.pieces == null ? 'No data' : fmtN(hoverPoint.pieces)} {pieceLabel} · avg <span title={hoverPoint.avgTicket == null ? 'No data' : chartFullRs(hoverPoint.avgTicket)}>{hoverPoint.avgTicket == null ? 'No data' : fmtRs(hoverPoint.avgTicket)}</span>
                            </div>
                            {hoverPoint.byCategory && hoverPoint.byCategory.length > 0 && (
                                <>
                                    <div className="sales-trend-line-chart__tooltip-ratio" aria-hidden>
                                        {CAT_ORDER.map((slug) => {
                                            const c = hoverPoint.byCategory.find((x) => x.slug === slug);
                                            const pct = Number(c?.pct) || 0;
                                            if (pct <= 0) return null;
                                            return (
                                                <span key={slug}
                                                    style={{ width: `${pct}%`, background: CAT_COLOR(slug) }}
                                                    title={`${CAT_LABEL(slug)} ${pct.toFixed(1)}%`} />
                                            );
                                        })}
                                    </div>
                                    <div className="sales-trend-line-chart__tooltip-cats">
                                        {CAT_ORDER.map((slug) => {
                                            const c = hoverPoint.byCategory.find((x) => x.slug === slug);
                                            const value = preserveMissing && c?.value == null ? null : Number(c?.value) || 0;
                                            const pct = preserveMissing && c?.pct == null ? null : Number(c?.pct) || 0;
                                            if (!preserveMissing && value <= 0 && pct <= 0) return null;
                                            return (
                                                <div className="sales-trend-line-chart__tooltip-cat-row" key={slug}>
                                                    <span className="sales-trend-line-chart__tooltip-cat-dot"
                                                        style={{ background: CAT_COLOR(slug) }} aria-hidden />
                                                    <strong>{CAT_LABEL(slug)}</strong>
                                                    <span>{pct == null ? 'Not available' : `${pct.toFixed(1)}%`}</span>
                                                    <b title={value == null ? 'No data' : chartFullRs(value)}>{value == null ? 'No data' : fmtRs(value)}</b>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </>
                            )}
                        </motion.div>
                    )}
                </AnimatePresence>
            </div>
        </div>
    );
};

/* ─── Generic month / period row ────────────────────────────────────
 * Collapsed bar: badge + title + meta + value + chevron.
 * Expanded: category breakdown grid (via SalesCategoryGrid).
 *
 * Used by the detail pages' Monthly Cadence sections. The badge is a
 * 3-letter month abbreviation when row.month exists, otherwise the
 * caller can pass an explicit `badge` prop. */
export const SalesPeriodRow = ({
    row,
    isOpen,
    onToggle,
    badge,
    title,
    extras,
    /* When the surrounding page is already category-scoped (e.g. the
     * Gold Plain detail page), the canonical 4-cat grid would show 3
     * empty slots — misleading. Pass false to hide it. */
    showCategoryGrid = true,
}) => {
    const value  = Number(row?.value)  || 0;
    const bills  = Number(row?.bills)  || 0;
    const pieces = Number(row?.pieces) || 0;
    const detailId = `sales-period-row-${row?.month || row?.date || 'x'}-detail`;
    const mm = parseInt(String(row?.month || '').split('-')[1], 10);
    const autoBadge = Number.isFinite(mm) ? (MONTH_BADGES[mm - 1] || '—') : '—';
    const finalBadge = badge ?? autoBadge;
    const finalTitle = title ?? (row?.month ? prettyMonth(row.month) : (row?.date ? prettyDate(row.date) : '—'));
    /* If there's nothing meaningful inside the body, hide the chevron
     * and turn the head into a static info bar (no click handler). */
    const hasBody = showCategoryGrid || extras;

    return (
        <motion.article
            className={`sales-daily-row${isOpen && hasBody ? ' is-open' : ''}${hasBody ? '' : ' is-static'}`}
            variants={STAGGER_ITEM_VARIANTS}
            role="listitem"
        >
            <button
                type="button"
                className="sales-daily-row__head"
                onClick={hasBody ? onToggle : undefined}
                aria-expanded={hasBody ? isOpen : undefined}
                aria-controls={hasBody ? detailId : undefined}
                disabled={!hasBody}
            >
                <span className="sales-daily-row__code">{finalBadge}</span>
                <span className="sales-daily-row__main">
                    <strong>{finalTitle}</strong>
                    <span>
                        {fmtN(bills)} bills · {fmtN(pieces)} pcs
                        {Number.isFinite(Number(row?.avgTicket)) && Number(row.avgTicket) > 0 && (
                            <> · avg <span title={fmtRsFull(row.avgTicket)}>{fmtRs(row.avgTicket)}</span></>
                        )}
                    </span>
                </span>
                <span className="sales-daily-row__value" title={fmtRsFull(value)}>
                    <AnimatedRupee value={value} />
                </span>
                {hasBody && (
                    <span className="sales-daily-row__chev" aria-hidden>
                        <IconChevD size={16} />
                    </span>
                )}
            </button>
            <AnimatePresence initial={false}>
                {isOpen && hasBody && (
                    <motion.div
                        key="body"
                        id={detailId}
                        className="sales-daily-row__body"
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.25, ease: STAGGER_EASE }}
                    >
                        <div className="sales-daily-row__body-inner">
                            {showCategoryGrid && (
                                <SalesCategoryGrid
                                    byCategory={row?.byCategory || []}
                                    totalValue={value}
                                    totalPieces={pieces}
                                />
                            )}
                            {extras}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </motion.article>
    );
};

/* ─── Generic entity row (RSO / showroom / vendor) ──────────────────
 * Used when the row doesn't represent a time period — for leaderboard-
 * style lists. Badge is up to caller (initials, code, etc.). */
export const SalesEntityRow = ({
    row,
    isOpen,
    onToggle,
    onClick,
    badge,
    title,
    subtitle,
    meta,
    valueNode,
    valueTitle,
    extras,
    className = '',
    style,
    /* Some consumers (e.g. RSO detail's master-category drill) want
     * to render their own breakdown in `extras` instead of the
     * canonical 4-category grid. Pass false to suppress the grid. */
    showCategoryGrid = true,
}) => {
    const value  = Number(row?.value)  || 0;
    const bills  = Number(row?.bills)  || 0;
    const pieces = Number(row?.pieces) || 0;
    const detailId = `sales-entity-row-${(typeof title === 'string' ? title : (typeof badge === 'string' ? badge : 'x')).toString().replace(/[^a-z0-9]+/gi, '_')}-detail`;
    const hasBody = showCategoryGrid || extras;
    /* Three modes:
     *   1. onClick passed → button navigates / acts (no chevron, no expansion).
     *   2. hasBody → button toggles expansion, chevron rendered.
     *   3. Neither → static info bar (button disabled, no chevron). */
    const navigates  = typeof onClick === 'function';
    const expandable = !navigates && hasBody;
    const interactive = navigates || expandable;
    const headOnClick = navigates ? onClick : (expandable ? onToggle : undefined);
    const rowClass = `sales-daily-row${expandable && isOpen ? ' is-open' : ''}${interactive ? '' : ' is-static'}${className ? ` ${className}` : ''}`;

    return (
        <motion.article
            className={rowClass}
            style={style}
            variants={STAGGER_ITEM_VARIANTS}
            role="listitem"
        >
            <button
                type="button"
                className="sales-daily-row__head"
                onClick={headOnClick}
                aria-expanded={expandable ? isOpen : undefined}
                aria-controls={expandable ? detailId : undefined}
                disabled={!interactive}
            >
                <span className="sales-daily-row__code">{badge || '—'}</span>
                <span className="sales-daily-row__main">
                    <strong title={typeof title === 'string' ? title : undefined}>{title || '—'}</strong>
                    <span>
                        {meta ?? (
                            <>
                                {subtitle ? `${subtitle} · ` : ''}
                                {fmtN(bills)} bills · {fmtN(pieces)} pcs
                                {Number.isFinite(Number(row?.avgTicket)) && Number(row.avgTicket) > 0 && (
                                    <> · avg <span title={fmtRsFull(row.avgTicket)}>{fmtRs(row.avgTicket)}</span></>
                                )}
                            </>
                        )}
                    </span>
                </span>
                <span className="sales-daily-row__value" title={valueTitle ?? fmtRsFull(value)}>
                    {valueNode ?? <AnimatedRupee value={value} />}
                </span>
                {expandable && (
                    <span className="sales-daily-row__chev" aria-hidden>
                        <IconChevD size={16} />
                    </span>
                )}
            </button>
            <AnimatePresence initial={false}>
                {expandable && isOpen && (
                    <motion.div
                        key="body"
                        id={detailId}
                        className="sales-daily-row__body"
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.25, ease: STAGGER_EASE }}
                    >
                        <div className="sales-daily-row__body-inner">
                            {showCategoryGrid && (
                                <SalesCategoryGrid
                                    byCategory={row?.byCategory || []}
                                    totalValue={value}
                                    totalPieces={pieces}
                                />
                            )}
                            {extras}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </motion.article>
    );
};

/* ─── Section summary card ─────────────────────────────────────────
 * Glass card with TOTAL value, bills/pcs/avg meta, and visible
 * category-mix percentages. Used at the top of cadence/pulse sections. */
export const SalesSummaryCard = ({
    label,
    totalValue = 0,
    totalBills = 0,
    totalPieces = 0,
    avgTicket = 0,
    byCategory = [],
    children,
}) => (
        <article className="sales-trend-summary">
            <div className="sales-trend-summary__top">
                <div>
                    <div className="sales-trend-summary__label">{label}</div>
                    <div className="sales-trend-summary__value" title={fmtRsFull(totalValue)}>
                        <AnimatedRupee value={totalValue} />
                    </div>
                </div>
                <div className="sales-trend-summary__stats">
                    <span><strong>{fmtN(totalBills)}</strong> bills</span>
                    <span><strong>{fmtN(totalPieces)}</strong> pcs</span>
                    <span>avg <strong title={fmtRsFull(avgTicket)}>{fmtRs(avgTicket)}</strong></span>
                </div>
            </div>
            <SalesCategoryMixValues
                byCategory={byCategory}
                className="sales-summary-mixvalues"
            />
            {children}
        </article>
);

/* ─── Toggle bar (chevron rotates on expand) ──────────────────────── */
export const SalesCadenceToggle = ({ open, onToggle, label, count, unit, id }) => (
    <button
        type="button"
        className="sales-trend-toggle"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={id}
    >
        <span className="sales-trend-toggle__label">
            {open ? 'Hide' : 'Show'} {label}
            {count != null && (
                <em>{count} {unit}</em>
            )}
        </span>
        <span className="sales-trend-toggle__chev" aria-hidden>
            <IconChevD size={14} />
        </span>
    </button>
);
