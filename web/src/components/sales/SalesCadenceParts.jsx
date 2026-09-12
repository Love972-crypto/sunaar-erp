/* Shared cadence-style building blocks for the Sales surfaces.
 * Same vocabulary the Sales Overview uses — line chart with hover
 * tooltip, expandable rows, category breakdown grid — so the detail
 * pages (Showroom-wise / RSO-wise / Category-wise) render with the
 * exact same motion + glass + token system. No HTML tables. */

import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';

import { AnimatedRupee, AppButton, MetricSplit } from '../shared/index.js';
import { IconChevD } from '../ui/Icons.jsx';
import {
    compactRs, fullRs, fullN, formatPct,
    prettyDate, prettyMonth,
} from '../../utils/numberFormat.js';

/* Category meta — same vocabulary the dashboard uses. Local copy so
 * each consumer can render without poking into SalesDashboard. */
export const CAT_ORDER = ['gold-plain', 'diamond-jewellery', 'pjws', 'others'];
const CAT_META = {
    'gold-plain':        { label: 'Gold Plain', shortLabel: 'Gold',  color: 'var(--gold-deep)' },
    'diamond-jewellery': { label: 'Diamond',    shortLabel: 'Dia',   color: 'var(--sapphire)'  },
    'pjws':              { label: 'PJWS',       shortLabel: 'PJWS',  color: 'var(--ruby)'      },
    'others':            { label: 'Others',     shortLabel: 'Other', color: 'color-mix(in srgb, var(--sapphire) 55%, var(--ruby))' },
};
export const CAT_LABEL = (slug) => CAT_META[slug]?.label || slug;
export const CAT_COLOR = (slug) => CAT_META[slug]?.color || 'var(--text-muted)';

const fmtRs     = (n) => compactRs(n);
const fmtRsFull = (n) => fullRs(n);
const fmtN      = (n) => fullN(n, 0);
const fmtMixPct = (n) => Number(n) === 0 ? '0%' : formatPct(n);

const canonicalCategorySlug = (slug) => (
    slug === 'diamond' ? 'diamond-jewellery'
        : slug === 'other' ? 'others'
            : slug
);

/**
 * Visible category percentages for dense dashboard rows and summary cards.
 * Colour is retained as a secondary cue, but never carries the data alone.
 */
export const SalesCategoryMixValues = ({ byCategory = [], className = '' }) => {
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
            value: fmtMixPct(pct),
            color: meta.color,
            title: `${meta.label}: ${fmtRsFull(row?.value || 0)} · ${fmtMixPct(pct)}`,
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
 * 4 mini-cards (Gold / Diamond / PJWS / Others) + a TOTAL footer.
 * Replaces the old <table>-based layouts everywhere. */
export const SalesCategoryGrid = ({ byCategory = [], totalValue = 0, totalPieces = 0 }) => {
    const cats = CAT_ORDER.map((slug) => {
        const c = (byCategory || []).find((x) => x.slug === slug);
        return {
            slug,
            label: CAT_LABEL(slug),
            color: CAT_COLOR(slug),
            value: Number(c?.value) || 0,
            pct:   Number(c?.pct)   || 0,
            pieces: Number(c?.pieces) || 0,
        };
    });
    return (
        <div className="sales-cat-grid">
            {cats.map((c) => (
                <div
                    className="sales-cat-grid__cell"
                    key={c.slug}
                    style={{ '--sales-cat-color': c.color }}
                >
                    <div className="sales-cat-grid__cell-head">
                        <span className="sales-cat-grid__dot" aria-hidden style={{ background: c.color }} />
                        <strong>{c.label}</strong>
                        <span className="sales-cat-grid__cell-pct">{c.pct.toFixed(1)}%</span>
                    </div>
                    <div className="sales-cat-grid__cell-value" title={fmtRsFull(c.value)}>
                        <AnimatedRupee value={c.value} />
                    </div>
                    <div className="sales-cat-grid__cell-meta">
                        {fmtN(c.pieces)} pieces
                    </div>
                </div>
            ))}
            <div className="sales-cat-grid__total">
                <span className="sales-cat-grid__total-label">TOTAL</span>
                <strong className="sales-cat-grid__total-value" title={fmtRsFull(totalValue)}>
                    <AnimatedRupee value={totalValue} />
                </strong>
                <span className="sales-cat-grid__total-meta">{fmtN(totalPieces)} pcs · 100.0%</span>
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
}) => {
    const containerRef = useRef(null);
    const [containerW, setContainerW] = useState(800);
    const [hoverIdx, setHoverIdx] = useState(null);

    useEffect(() => {
        const el = containerRef.current;
        if (!el || typeof ResizeObserver === 'undefined') return undefined;
        const ro = new ResizeObserver((entries) => {
            for (const entry of entries) {
                setContainerW(Math.max(280, Math.round(entry.contentRect.width)));
            }
        });
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    const sorted = useMemo(
        () => [...(data || [])].sort((a, b) => String(a[xKey]).localeCompare(String(b[xKey]))),
        [data, xKey],
    );

    const H = 220;
    const padL = 56;
    const padR = 28;
    const padT = 16;
    const padB = 36;
    const W = containerW;
    const innerW = Math.max(0, W - padL - padR);
    const innerH = H - padT - padB;

    const stats = useMemo(() => {
        if (!sorted.length) return null;
        const values = sorted.map((d) => Number(d.value) || 0);
        const sum = values.reduce((a, v) => a + v, 0);
        return {
            min: Math.min(...values),
            max: Math.max(...values),
            avg: sum / values.length,
        };
    }, [sorted]);

    if (!sorted.length || innerW <= 0) {
        return (
            <div ref={containerRef} className="sales-trend-line-chart is-empty">
                No trend data.
            </div>
        );
    }

    const max = Math.max(stats.max, 1);

    const points = sorted.map((d, i) => ({
        x: padL + (sorted.length > 1 ? (i / (sorted.length - 1)) * innerW : innerW / 2),
        y: padT + innerH - ((Number(d.value) || 0) / max) * innerH,
        xv: d[xKey],
        value:    Number(d.value)     || 0,
        bills:    Number(d.bills)     || 0,
        pieces:   Number(d.pieces)    || 0,
        avgTicket: Number(d.avgTicket) || 0,
        byCategory: d.byCategory || [],
    }));

    const linePath = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
    const baseY = padT + innerH;
    const areaPath = `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${baseY} L ${points[0].x.toFixed(1)} ${baseY} Z`;

    const yTicks = [1, 0.75, 0.5, 0.25, 0].map((t) => ({
        v: max * t,
        y: padT + innerH - t * innerH,
    }));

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
    const hoverPoint = hoverIdx != null ? points[hoverIdx] : null;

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
                    Min <b title={fmtRsFull(stats.min)}>{fmtRs(stats.min)}</b>
                    {' · '}Max <b title={fmtRsFull(stats.max)}>{fmtRs(stats.max)}</b>
                    {' · '}Avg <b title={fmtRsFull(stats.avg)}>{fmtRs(stats.avg)}</b>
                </span>
            </div>
            <div className="sales-trend-line-chart__viewport">
                <svg
                    width={W} height={H}
                    viewBox={`0 0 ${W} ${H}`}
                    role="img"
                    aria-label={`${headTitle} sales trend`}
                    className="sales-trend-line-chart__svg"
                    onMouseLeave={() => setHoverIdx(null)}
                >
                    <defs>
                        <linearGradient id="sales-cadence-area" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0" stopColor="var(--accent)" stopOpacity="0.32" />
                            <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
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
                    <motion.path
                        key={`area-${dataKey}`}
                        d={areaPath}
                        fill="url(#sales-cadence-area)"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        transition={{ duration: 0.4, ease: STAGGER_EASE, delay: 0.4 }}
                    />
                    <motion.path
                        key={`line-${dataKey}`}
                        d={linePath}
                        fill="none"
                        stroke="var(--accent)"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        initial={{ pathLength: 0 }}
                        animate={{ pathLength: 1 }}
                        transition={{ duration: 0.9, ease: STAGGER_EASE }}
                    />
                    {hoverPoint && (
                        <line
                            x1={hoverPoint.x} y1={padT}
                            x2={hoverPoint.x} y2={baseY}
                            stroke="var(--accent)" strokeOpacity="0.32"
                            strokeWidth="1" strokeDasharray="3 4"
                        />
                    )}
                    {points.map((p, i) => {
                        const active = hoverIdx === i;
                        return (
                            <g key={`pt-${dataKey}-${i}`}>
                                {active && (
                                    <circle cx={p.x} cy={p.y} r={9}
                                        fill="var(--accent)" fillOpacity="0.18" />
                                )}
                                <motion.circle
                                    cx={p.x} cy={p.y} r={active ? 5 : 3}
                                    fill="var(--accent)"
                                    stroke="var(--surface)" strokeWidth="1.5"
                                    initial={{ scale: 0, opacity: 0 }}
                                    animate={{ scale: 1, opacity: 1 }}
                                    transition={{
                                        duration: 0.18, ease: STAGGER_EASE,
                                        delay: 0.4 + (i / Math.max(points.length - 1, 1)) * 0.5,
                                    }}
                                />
                                <circle
                                    cx={p.x} cy={p.y} r={16}
                                    fill="transparent"
                                    style={{ cursor: 'pointer' }}
                                    tabIndex={0}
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
                                <b title={fmtRsFull(hoverPoint.value)}>{fmtRs(hoverPoint.value)}</b>
                            </div>
                            <div className="sales-trend-line-chart__tooltip-meta">
                                {fmtN(hoverPoint.bills)} bills · {fmtN(hoverPoint.pieces)} pcs · avg <span title={fmtRsFull(hoverPoint.avgTicket)}>{fmtRs(hoverPoint.avgTicket)}</span>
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
                                            const value = Number(c?.value) || 0;
                                            const pct = Number(c?.pct) || 0;
                                            if (value <= 0 && pct <= 0) return null;
                                            return (
                                                <div className="sales-trend-line-chart__tooltip-cat-row" key={slug}>
                                                    <span className="sales-trend-line-chart__tooltip-cat-dot"
                                                        style={{ background: CAT_COLOR(slug) }} aria-hidden />
                                                    <strong>{CAT_LABEL(slug)}</strong>
                                                    <span>{pct.toFixed(1)}%</span>
                                                    <b title={fmtRsFull(value)}>{fmtRs(value)}</b>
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
            <AppButton
                variant="ghost"
                contentLayout="grid"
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
            </AppButton>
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
            <AppButton
                variant="ghost"
                contentLayout="grid"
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
            </AppButton>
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
    <AppButton
        variant="ghost"
        contentLayout="grid"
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
    </AppButton>
);
