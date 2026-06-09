import { useEffect, useMemo, useRef, useState, Fragment } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { AnimatePresence, motion } from 'framer-motion';

import { salesApi } from '../../api/sales.js';
import {
    IconCalendar, IconRotate, IconSearch, IconDownload, IconReports,
    IconExpand, IconClock, IconChevD,
} from '../../components/ui/Icons.jsx';
import { AnimatedRupee, AppButton, AppInput, AppPagination } from '../../components/shared/index.js';
import { AsyncTableRegion } from '../../components/ui/AsyncTableRegion.jsx';
import { AsyncContentRegion, CardGridSkeleton } from '../../components/ui/AsyncContentRegion.jsx';
import { TableSkeleton } from '../../components/ui/TableSkeleton.jsx';
import { SalesDateField } from '../../components/sales/SalesDateField.jsx';
import { SalesGridColGroup } from '../../components/sales/SalesGridColGroup.jsx';
import {
    SalesMonthTrendExpand,
    SalesShowroomTrendExpand,
} from '../../components/sales/SalesTrendDrillPanel.jsx';
import { SalesTrendMatrix } from '../../components/sales/SalesTrendMatrix.jsx';
import { SalesSortControl } from '../../components/sales/SalesSortControl.jsx';
import { SalesShowroomRangeSection } from './SalesShowroomRangeSection.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { resolveGridMonths } from '../../utils/salesMonths.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { canExportStock } from '../../utils/permissions.js';
import { toCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';
import { compactN, compactRs, fullRs, fullN, prettyMonth, prettyDate } from '../../utils/numberFormat.js';

/* ─── Date helpers (IST-friendly via local TZ; backend uses Asia/Kolkata) ─── */
const todayYMD = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const firstOfMonth = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
};
const yesterdayYMD = () => {
    const d = new Date(); d.setDate(d.getDate() - 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const prevDateYMD = (yyyyMMdd) => {
    const [y, m, d] = String(yyyyMMdd).split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d) - 24 * 60 * 60 * 1000);
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
};

const PAGE_SIZE = 20;

const fmtN     = (n) => Number(n || 0).toLocaleString('en-IN');
const fmtRs    = (n) => compactRs(n);
const fmtRsFull = (n) => fullRs(n);

/* Cat label / color / route maps — colors come from design tokens so
 * the chart-series palette inherits light/dark theme and stays
 * consistent with the rest of the system. See
 * docs/design-system/DESIGN_SYSTEM.md. */
const CAT_META = {
    'gold-plain':        { label: 'Gold Plain', short: 'gold-plain', color: 'var(--gold-deep)',  route: '/sales/gold-plain' },
    'diamond-jewellery': { label: 'Diamond',    short: 'diamond',    color: 'var(--sapphire)',   route: '/sales/diamond' },
    'pjws':              { label: 'PJWS',       short: 'pjws',       color: 'var(--ruby)',       route: '/sales/pjws' },
    'others':            { label: 'Others',     short: 'other',      color: 'var(--text)',       route: '/sales/other' },
};
const CAT_ORDER  = ['gold-plain', 'diamond-jewellery', 'pjws', 'others'];
const CAT_LABEL  = (slug) => CAT_META[slug]?.label || slug;
const CAT_COLOR  = (slug) => CAT_META[slug]?.color || 'var(--text-muted)';
const CARD_ACCENTS = ['var(--sapphire)', 'var(--emerald)', 'var(--gold-deep)', 'var(--ruby)'];
const cardAccent = (index = 0) => CARD_ACCENTS[Math.max(0, index) % CARD_ACCENTS.length];

/* Stagger entry variants for KPI / category cards. Each card fades up
 * 8px over 250ms (--ease-ios). Plays once on mount — subsequent
 * data refreshes are signalled by the inner AnimatedRupee count-up
 * (no re-stagger, no card flash). Category strip starts ~180ms after
 * the pulse strip so the two reveals don't visually compete. */
const STAGGER_EASE = [0.32, 0.72, 0, 1];
const PULSE_PARENT_VARIANTS = {
    hidden: { opacity: 1 },
    show:   { opacity: 1, transition: { staggerChildren: 0.06 } },
};
const CAT_PARENT_VARIANTS = {
    hidden: { opacity: 1 },
    show:   { opacity: 1, transition: { staggerChildren: 0.05, delayChildren: 0.18 } },
};
const STAGGER_ITEM_VARIANTS = {
    hidden: { opacity: 0, y: 8 },
    show:   { opacity: 1, y: 0, transition: { duration: 0.25, ease: STAGGER_EASE } },
};

/* Daily-pulse list variants — same idea but tighter stagger because
 * showroom rows can run 5–10 deep and we don't want the last row to
 * still be coming in when the user has already grabbed the mouse. */
const DAILY_LIST_VARIANTS = {
    hidden: { opacity: 1 },
    show:   { opacity: 1, transition: { staggerChildren: 0.04 } },
};

/* ─── Tiny presentational components ───────────────────────────────── */

/** Coloured growth pill — ▲ green / ▼ red / ▬ flat.
 * Returns null (renders nothing) when there's no comparison base, so
 * rows for showrooms without a previous-day value stay clean instead
 * of being littered with "— no base" placeholders. */
const GrowthPill = ({ pct, size = 'var(--fs-label)' }) => {
    if (pct === null || pct === undefined) return null;
    const n = Number(pct);
    if (!Number.isFinite(n)) return null;
    if (n === 0) {
        return <span style={{ color: 'var(--text-muted)', fontSize: size }}>▬ flat</span>;
    }
    const up = n > 0;
    const color = up ? 'var(--emerald)' : 'var(--ruby)';
    return (
        <span style={{ color, fontSize: size, fontWeight: 'var(--font-weight-label)', fontFamily: 'var(--font)' }}>
            {up ? '▲' : '▼'} {Math.abs(n).toFixed(1)}%
        </span>
    );
};

/** Main-category mix as compact inline numbers. */
const CategoryMixBar = ({ cats = [], height = 8 }) => {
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
                    style={{ '--sales-cat-color': CAT_COLOR(row.slug) }}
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

/** Legend dots — under a CategoryMixBar to show numbers. */
const CategoryMixLegend = ({ cats = [], compact = false }) => (
    <div className={`sales-category-legend${compact ? ' is-compact' : ''}`}>
        {CAT_ORDER.map((slug) => {
            const c = cats.find((x) => x.slug === slug);
            if (!c || c.value <= 0) return null;
            return (
                <span key={slug} style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-1)' }}>
                    <span style={{
                        width: 8, height: 8, borderRadius: 'var(--radius-dot)', background: CAT_COLOR(slug),
                        display: 'inline-block', flexShrink: 0,
                    }} />
                    <strong style={{ color: 'var(--text)' }}>{CAT_LABEL(slug)}</strong>
                    <span title={fmtRsFull(c.value)}>{fmtRs(c.value)}</span>
                    <span>·</span>
                    <span>{Number(c.pct).toFixed(1)}%</span>
                </span>
            );
        })}
    </div>
);

const catMetric = (cats = [], slug) => cats.find((c) => c.slug === slug) || { value: 0, pieces: 0, pct: 0 };
const pctDelta = (now, base) => {
    const n = Number(now) || 0;
    const b = Number(base) || 0;
    if (!b) return n > 0 ? null : 0;
    return Number((((n - b) / b) * 100).toFixed(1));
};
const branchCode = (row) => {
    const key = String(row?.key || '').trim();
    if (key && key !== '—') return key;
    return String(row?.name || '').split('—')[0].trim();
};

/** "Updated X ago" indicator next to the page title. Refreshes every 5s
 * so the CEO always knows how stale the numbers are. `ts` is the Date.now()
 * of the last successful load — null while still loading the first time. */
const SyncBadge = ({ ts }) => {
    const [, force] = useState(0);
    useEffect(() => {
        if (!ts) return undefined;
        const id = setInterval(() => force((n) => n + 1), 5_000);
        return () => clearInterval(id);
    }, [ts]);
    if (!ts) return (
        <span className="sales-page__sync-badge" aria-live="polite">
            <span className="sales-page__sync-badge__dot" />
            Loading…
        </span>
    );
    const ageSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    let label;
    if (ageSec < 5)        label = 'Just now';
    else if (ageSec < 60)  label = `${ageSec}s ago`;
    else if (ageSec < 3600) label = `${Math.floor(ageSec / 60)}m ago`;
    else                    label = `${Math.floor(ageSec / 3600)}h ago`;
    const cls = ageSec < 60 ? 'is-live' : ageSec > 600 ? 'is-stale' : '';
    return (
        <span className={`sales-page__sync-badge ${cls}`.trim()}
              title={`Last refreshed ${new Date(ts).toLocaleTimeString()}`}
              aria-live="polite">
            <span className="sales-page__sync-badge__dot" />
            Updated {label}
        </span>
    );
};

/** Section header used between blocks. Token-locked: label-sized
 *  uppercase letterforms with the standard 0.08em letter-spacing — NEVER
 *  the legacy 0.24em which spread letters too wide. */
const SectionHeader = ({ accent = 'var(--text-muted)', children }) => (
    <h3 style={{
        margin: `0 0 var(--space-2)`,
        fontFamily: 'var(--font)',
        fontWeight: 'var(--font-weight-label)',
        fontSize: 'var(--fs-label)',
        letterSpacing: 'var(--ls-label)',
        textTransform: 'uppercase',
        color: accent,
        lineHeight: 'var(--line-height-ui)',
    }}>{children}</h3>
);

/* ═══════════════════════════════════════════════════════════════════════ */

const growthKpiStyle = (pct) => {
    const n = Number(pct);
    if (!Number.isFinite(n) || n === 0) return { '--sales-kpi-accent': 'var(--gold-deep)' };
    return { '--sales-kpi-accent': n > 0 ? 'var(--emerald)' : 'var(--ruby)' };
};

const SalesDateBreakdownCards = ({ dates, openDates, dateDetails, onOpenBranch }) => {
    const openRows = (dates || []).filter((row) => openDates[row.date]);
    if (!openRows.length) return null;

    return (
        <div className="sales-expansion-stack">
            {openRows.map((day) => {
                const detail = dateDetails[day.date];
                const dayTotal = Number(day.value) || 0;
                return (
                    <section className="sales-expansion-panel" key={day.date}>
                        <div className="sales-expansion-panel__head">
                            <div>
                                <strong>{prettyDate(day.date)}</strong>
                                <span>{fmtN(day.bills)} bills - {fmtN(day.pieces)} pcs - avg {fmtRs(day.avgTicket)}</span>
                            </div>
                            <b title={fmtRsFull(day.value)}>{fmtRs(day.value)}</b>
                        </div>

                        {detail?.busy ? (
                            <div className="sales-drill-empty">Loading showroom breakdown...</div>
                        ) : detail?.branches?.length ? (
                            <div className="sales-breakdown-card-grid" role="list">
                                {detail.branches.map((b) => {
                                    const value = Number(b.value) || 0;
                                    const share = dayTotal > 0 ? (value / dayTotal) * 100 : 0;
                                    const code = b.key || b.code || b.name || '-';
                                    const clickable = code && code !== '-' && code !== 'â€”';
                                    const open = () => clickable && onOpenBranch?.(code);
                                    return (
                                        <article
                                            key={`${day.date}-${code}`}
                                            role={clickable ? 'button' : 'listitem'}
                                            tabIndex={clickable ? 0 : undefined}
                                            className={`sales-breakdown-card${clickable ? ' is-clickable' : ''}`}
                                            onClick={open}
                                            onKeyDown={(e) => {
                                                if (!clickable || (e.key !== 'Enter' && e.key !== ' ')) return;
                                                e.preventDefault();
                                                open();
                                            }}
                                            title={clickable ? 'Open showroom profile' : undefined}
                                        >
                                            <div className="sales-breakdown-card__top">
                                                <div>
                                                    <strong>{code}</strong>
                                                    {b.name && b.name !== code && <span>{b.name}</span>}
                                                </div>
                                                <b>{share.toFixed(1)}%</b>
                                            </div>
                                            <div className="sales-breakdown-card__value" title={fmtRsFull(value)}>
                                                {fmtRs(value)}
                                            </div>
                                            <div className="sales-breakdown-card__stats">
                                                <span><strong>{fmtN(b.bills)}</strong> bills</span>
                                                <span><strong>{fmtN(b.pieces)}</strong> pcs</span>
                                                <span>avg <strong title={fmtRsFull(b.avgTicket)}>{fmtRs(b.avgTicket)}</strong></span>
                                            </div>
                                            <CategoryMixBar cats={b.byCategory || []} height={10} />
                                            <CategoryMixLegend cats={b.byCategory || []} compact />
                                        </article>
                                    );
                                })}
                            </div>
                        ) : (
                            <div className="sales-drill-empty">
                                {detail?.error ? 'Could not load breakdown.' : 'No showroom data for this date.'}
                            </div>
                        )}
                    </section>
                );
            })}
        </div>
    );
};

const SalesMonthBreakdownPanels = ({ rows, openMonths, grid, onOpenBranch }) => {
    const openRows = (rows || []).filter((row) => openMonths[row.month]);
    if (!openRows.length) return null;

    return (
        <div className="sales-expansion-stack">
            {openRows.map((month) => (
                <section className="sales-expansion-panel" key={month.month}>
                    <div className="sales-expansion-panel__head">
                        <div>
                            <strong>{prettyMonth(month.month)}</strong>
                            <span>{fmtN(month.bills)} bills - {fmtN(month.pieces)} pcs - avg {fmtRs(month.avgTicket)}</span>
                        </div>
                        <b title={fmtRsFull(month.value)}>{fmtRs(month.value)}</b>
                    </div>
                    <SalesMonthTrendExpand
                        month={month.month}
                        grid={grid}
                        monthTotal={month.value}
                        onOpenBranch={onOpenBranch}
                        categoryMixBar={<CategoryMixBar cats={month.byCategory || []} height={12} />}
                        categoryMixLegend={<CategoryMixLegend cats={month.byCategory || []} />}
                    />
                </section>
            ))}
        </div>
    );
};

const SalesShowroomTrendCards = ({ grid, months, openBranches, onToggle }) => {
    if (!grid) return null;
    const rows = grid.rows || [];
    if (!rows.length) {
        return <div className="sales-trend-matrix-empty">No showroom data.</div>;
    }

    const maxValue = Math.max(...rows.map((row) => Number(row.total?.value) || 0), 1);
    const rangeTotal = rows.reduce((acc, row) => acc + (Number(row.total?.value) || 0), 0);
    const axisTicks = [maxValue, maxValue * 0.75, maxValue * 0.5, maxValue * 0.25, 0];
    const rowKey = (row) => `${row.branchId ?? 0}::${row.code}`;
    const monthCellsFor = (row) => (row.monthly || [])
        .filter((m) => (months || []).includes(m.month))
        .slice(0, 13);
    const openRows = rows.filter((row) => openBranches[rowKey(row)]);

    return (
        <>
            <div className="sales-trend-chart sales-showroom-chart" aria-label="Showroom sales bar chart">
                <div className="sales-trend-chart__head">
                    <strong>Showroom bar chart</strong>
                    <span>Click a bar to open 13-month detail and category ratio.</span>
                </div>
                <div className="sales-bar-chart sales-bar-chart--showrooms">
                    <div className="sales-bar-chart__axis" aria-hidden="true">
                        {axisTicks.map((tick, index) => (
                            <span key={`${tick}-${index}`}>{fmtRs(tick)}</span>
                        ))}
                    </div>
                    <div
                        className="sales-bar-chart__stage"
                        style={{ '--sales-chart-min': `${Math.max(rows.length * 7.5, 44)}rem` }}
                    >
                        <div className="sales-bar-chart__grid" aria-hidden="true">
                            <span />
                            <span />
                            <span />
                            <span />
                            <span />
                        </div>
                        <div className="sales-bar-chart__bars" role="list">
                            {rows.map((row, index) => {
                                const key = rowKey(row);
                                const open = !!openBranches[key];
                                const total = Number(row.total?.value) || 0;
                                const share = Math.max(0, Math.min(100, (total / maxValue) * 100));
                                const rangeShare = rangeTotal > 0 ? (total / rangeTotal) * 100 : 0;
                                const monthCells = monthCellsFor(row);
                                const latestMonth = monthCells.find((m) => Number(m.value) > 0) || monthCells[0];

                                return (
                                    <article
                                        className={`sales-bar-chart__item sales-showroom-bar${open ? ' is-active' : ''}`}
                                        key={key}
                                        role="button"
                                        tabIndex={0}
                                        style={{
                                            '--sales-bar-height': `${total > 0 ? Math.max(8, share) : 0}%`,
                                            '--sales-card-accent': cardAccent(index),
                                        }}
                                        onClick={() => onToggle(key)}
                                        onKeyDown={(e) => {
                                            if (e.key !== 'Enter' && e.key !== ' ') return;
                                            e.preventDefault();
                                            onToggle(key);
                                        }}
                                        aria-expanded={open}
                                        title={open ? 'Hide 13-month details' : 'Show 13-month details'}
                                    >
                                        <span className="sales-bar-chart__value" title={fmtRsFull(total)}>
                                            <strong>{fmtRs(total)}</strong>
                                            <em>{rangeShare.toFixed(1)}% sales</em>
                                        </span>
                                        <span className="sales-bar-chart__bar" aria-hidden="true">
                                            <i />
                                        </span>
                                        <span className="sales-bar-chart__label">
                                            <strong>{row.code}</strong>
                                            <em>{row.name || `${fmtN(row.total?.bills)} bills`}</em>
                                            <b title={fmtRsFull(latestMonth?.value)}>
                                                {latestMonth ? `${prettyMonth(latestMonth.month)} - ${latestMonth.value > 0 ? fmtRs(latestMonth.value) : '-'}` : '-'}
                                            </b>
                                        </span>
                                    </article>
                                );
                            })}
                        </div>
                    </div>
                </div>
            </div>

            {!!openRows.length && (
                <div className="sales-showroom-chart-expansions">
                    {openRows.map((row) => {
                        const key = rowKey(row);
                        const monthCells = monthCellsFor(row);
                        const total = Number(row.total?.value) || 0;
                        const rangeShare = rangeTotal > 0 ? (total / rangeTotal) * 100 : 0;
                        return (
                            <section className="sales-expansion-panel" key={`open-${key}`}>
                                <div className="sales-expansion-panel__head">
                                    <div>
                                        <strong>{row.code} - {row.name || 'Showroom'}</strong>
                                        <span>{fmtN(row.total?.bills)} bills - {fmtN(row.total?.pieces)} pcs - {rangeShare.toFixed(1)}% sales share</span>
                                    </div>
                                    <b title={fmtRsFull(total)}>{fmtRs(total)}</b>
                                </div>
                                <div className="sales-month-value-grid" aria-label={`${row.code} 13-month sale values`}>
                                    {monthCells.map((m) => {
                                        const value = Number(m.value) || 0;
                                        const cats = m.byCategory;
                                        return (
                                            <span
                                                key={m.month}
                                                className={value > 0 ? '' : 'is-empty'}
                                                title={`${prettyMonth(m.month)} - ${fmtRsFull(value)}`}
                                            >
                                                <b>{prettyMonth(m.month)}</b>
                                                <strong>{value > 0 ? fmtRs(value) : '-'}</strong>
                                                <em>{fmtN(m.bills)} bills - {fmtN(m.pieces)} pcs</em>
                                                {cats?.length > 0 && value > 0 && (
                                                    <div className="sales-month-mini-mix" aria-hidden>
                                                        {CAT_ORDER.map((slug) => {
                                                            const c = cats.find((x) => x.slug === slug);
                                                            if (!c || (c.value || 0) <= 0) return null;
                                                            const pct = Number(c.pct) || 0;
                                                            return (
                                                                <div
                                                                    key={slug}
                                                                    title={`${CAT_LABEL(slug)} ${pct.toFixed(1)}% - ${fmtRsFull(c.value)}`}
                                                                    style={{ '--sales-cat-color': CAT_COLOR(slug), '--sales-cat-pct': `${pct}%` }}
                                                                />
                                                            );
                                                        })}
                                                    </div>
                                                )}
                                            </span>
                                        );
                                    })}
                                </div>
                                <CategoryMixBar cats={row.byCategory || []} height={12} />
                                <CategoryMixLegend cats={row.byCategory || []} />
                            </section>
                        );
                    })}
                </div>
            )}
        </>
    );
};

/** Per-category breakdown grid — replaces the old <table> with a
 *  responsive grid of mini-cards (4 categories + TOTAL footer). Each
 *  cell carries the category accent colour as a CSS variable so the
 *  outline + headline value adopt that colour. Values count up via
 *  AnimatedRupee on every data change. Used everywhere a breakdown
 *  is needed — showroom rows, month rows, RSO rows — so the dashboard
 *  stays consistent. */
const SalesCategoryGrid = ({ byCategory = [], totalValue = 0, totalPieces = 0 }) => {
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

/** Expandable per-showroom row for the Daily Pulse list. Collapsed
 *  state mirrors the BranchCard pattern (badge + name + headline value
 *  + chevron). Expanded body shows a category-level table (Gold Plain
 *  / Diamond / PJWS / Others) with sales, share %, and pieces, plus a
 *  metrics strip (bills, pieces, avg ticket, previous day, day-over-
 *  day growth). The numeric headline + every cell value is wrapped in
 *  AnimatedRupee so a date-change smoothly counts the value into its
 *  new figure. */
const SalesDailyShowroomRow = ({ row, isOpen, onToggle, onOpenBranch }) => {
    const detailId = `sales-daily-row-${row.key || row.code || row.name || 'x'}-detail`;
    const total = Number(row.value) || 0;
    const prev  = Number(row.previous?.value) || 0;
    const pieces = Number(row.pieces) || 0;
    const bills  = Number(row.bills) || 0;
    /* Normalise to short code regardless of upstream shape — Showroom
     * Pulse pre-runs branchCode() upstream so row.code is already a
     * short code; the nested Date-wise Trend feed delivers raw branch
     * rows where row.code can be the full "CHK — Sector 22" string.
     * Stripping at the "—" handles both, so the badge stays uniform. */
    const codeShort = (String(row?.code || row?.key || row?.name || '').split('—')[0].trim()) || '—';
    /* Pretty name = full name minus the leading code prefix, so a
     * row labeled "CHK — Sector 22" reads as "Sector 22" in the main
     * column and avoids duplicating what the badge already shows. */
    const rawName = String(row?.name || '').trim();
    const namePretty = rawName
        ? rawName.replace(new RegExp(`^${codeShort}\\s*[—-]+\\s*`), '').trim() || rawName
        : codeShort;
    const code = codeShort;
    const clickable = code && code !== '—';

    return (
        <motion.article
            className={`sales-daily-row${isOpen ? ' is-open' : ''}`}
            variants={STAGGER_ITEM_VARIANTS}
            role="listitem"
        >
            <button
                type="button"
                className="sales-daily-row__head"
                onClick={onToggle}
                aria-expanded={isOpen}
                aria-controls={detailId}
            >
                <span className="sales-daily-row__code">{code}</span>
                <span className="sales-daily-row__main">
                    <strong title={namePretty}>{namePretty}</strong>
                    <span>
                        {fmtN(bills)} bills · {fmtN(pieces)} pcs · avg <span title={fmtRsFull(row.avgTicket)}>{fmtRs(row.avgTicket)}</span>
                    </span>
                </span>
                <span className="sales-daily-row__value" title={fmtRsFull(total)}>
                    <AnimatedRupee value={total} />
                    <GrowthPill pct={row.growth} />
                </span>
                <span className="sales-daily-row__chev" aria-hidden>
                    <IconChevD size={16} />
                </span>
            </button>

            <AnimatePresence initial={false}>
                {isOpen && (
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
                            <div className="sales-daily-row__metrics">
                                <div>
                                    <span>Total sales</span>
                                    <strong title={fmtRsFull(total)}>
                                        <AnimatedRupee value={total} />
                                    </strong>
                                </div>
                                <div>
                                    <span>Previous day</span>
                                    <strong title={fmtRsFull(prev)}>
                                        <AnimatedRupee value={prev} />
                                    </strong>
                                </div>
                                <div>
                                    <span>Day-over-day</span>
                                    <strong>
                                        {row.growth != null && Number.isFinite(Number(row.growth))
                                            ? <GrowthPill pct={row.growth} size={13} />
                                            : <span style={{ color: 'var(--text-muted)' }}>—</span>}
                                    </strong>
                                </div>
                                <div>
                                    <span>Bills</span>
                                    <strong>{fmtN(bills)}</strong>
                                </div>
                                <div>
                                    <span>Pieces</span>
                                    <strong>{fmtN(pieces)}</strong>
                                </div>
                                <div>
                                    <span>Avg ticket</span>
                                    <strong title={fmtRsFull(row.avgTicket)}>
                                        <AnimatedRupee value={row.avgTicket} />
                                    </strong>
                                </div>
                            </div>

                            <SalesCategoryGrid
                                byCategory={row.byCategory || []}
                                totalValue={total}
                                totalPieces={pieces}
                            />

                            {clickable && (
                                <div className="sales-daily-row__actions">
                                    <AppButton
                                        variant="secondary"
                                        size="sm"
                                        onClick={() => onOpenBranch?.(code)}
                                    >
                                        Open 13-month profile
                                    </AppButton>
                                </div>
                            )}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </motion.article>
    );
};

/** Responsive SVG line chart for the Date-wise Trend. Uses framer-
 *  motion `pathLength` to draw the line in from left to right, then
 *  pops the dots in along the same path. ResizeObserver keeps the SVG
 *  width in sync with its container so the chart re-flows when the
 *  side-rail or browser is resized — without distorting strokes.
 *
 *  Hover (or focus) on a dot pops a rich tooltip showing the day's
 *  total, basic bill/piece/avg stats, and the category split (Gold /
 *  Diamond / PJWS / Others) with values + percentages and a coloured
 *  segmented ratio bar. The tooltip is HTML positioned over the SVG —
 *  cheaper to style with tokens and the CategoryMixBar component than
 *  to recreate the same look in foreignObject. */
const SalesTrendLineChart = ({
    data = [],
    /* Generic across daily/monthly: read x-value from this key, label
     * with this formatter, head title comes from the consumer. Defaults
     * preserve the original daily-cadence behaviour. */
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

    /* Chronological order for the line (oldest → newest) — the row
     * list below uses newest-first which is fine because we don't share
     * the same sort here. */
    const sorted = useMemo(
        () => [...(data || [])].sort((a, b) => String(a[xKey]).localeCompare(String(b[xKey]))),
        [data, xKey],
    );

    const H = 220;
    /* padR is generous on purpose — the rightmost x-label uses
     * textAnchor="end" but a wider right gutter still gives the area
     * fill some breathing room before the panel border. */
    const padL = 56;
    const padR = 28;
    const padT = 16;
    const padB = 36;
    const W = containerW;
    const innerW = Math.max(0, W - padL - padR);
    const innerH = H - padT - padB;

    /* Stats strip — Min / Max / Avg of the picked range. Cheap, useful
     * to a CEO who looks at the chart for one second. */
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
        value: Number(d.value) || 0,
        bills: Number(d.bills) || 0,
        pieces: Number(d.pieces) || 0,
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

    const xLabelIndices = (() => {
        const n = sorted.length;
        if (n <= 1) return [0];
        if (n === 2 || W < 420) return [0, n - 1];
        if (W < 720 || n <= 3) return [0, Math.floor(n / 2), n - 1];
        if (n <= 5) return sorted.map((_, i) => i);
        return [0, Math.floor(n * 0.25), Math.floor(n * 0.5), Math.floor(n * 0.75), n - 1];
    })();

    /* First label anchors to start, last to end — keeps both inside the
     * chart's drawable area even at tight container widths. */
    const xAnchor = (idx) =>
        idx === 0 ? 'start' : idx === sorted.length - 1 ? 'end' : 'middle';

    /* Re-draw the line whenever the data fingerprint changes (range or
     * row count). Same fingerprint → motion morphs instead of redraws. */
    const dataKey = `${sorted[0][xKey]}::${sorted[sorted.length - 1][xKey]}::${sorted.length}`;

    /* Tooltip positioning: center over the point, clamp horizontally,
     * and prefer above/below instead of fixed side placement. This keeps
     * the card visible on narrow screens without clipping at the edges. */
    const tipPad = 8;
    const tooltipW = Math.min(280, Math.max(200, W - tipPad * 2));
    const tooltipH = 200;
    const tipGap = 12;
    const hoverPoint = hoverIdx != null ? points[hoverIdx] : null;

    let tipPlacement = 'top';
    let tipLeft = 0;
    let tipTop = 0;

    if (hoverPoint) {
        const maxLeft = Math.max(tipPad, W - tooltipW - tipPad);
        const wantLeft = hoverPoint.x - tooltipW / 2;
        const placeAbove = hoverPoint.y > H * 0.48;

        tipPlacement = placeAbove ? 'top' : 'bottom';
        tipLeft = Math.min(maxLeft, Math.max(tipPad, wantLeft));
        tipTop = placeAbove
            ? Math.max(tipPad, hoverPoint.y - tooltipH - tipGap)
            : Math.max(tipPad, hoverPoint.y + tipGap);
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
                    width={W}
                    height={H}
                    viewBox={`0 0 ${W} ${H}`}
                    role="img"
                    aria-label="Daily sales trend"
                    className="sales-trend-line-chart__svg"
                    onMouseLeave={() => setHoverIdx(null)}
                >
                    <defs>
                        <linearGradient id="sales-trend-area" x1="0" y1="0" x2="0" y2="1">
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
                        fill="url(#sales-trend-area)"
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

                    {/* Vertical guide line at the hovered x. */}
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
                                {/* Halo on hover — sits underneath the dot. */}
                                {active && (
                                    <circle
                                        cx={p.x} cy={p.y} r={9}
                                        fill="var(--accent)" fillOpacity="0.18"
                                    />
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
                                {/* Transparent hit-area for easier hover/tap. */}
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
                                top: `${tipTop}px`,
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
                            {/* Segmented colour ratio bar — Gold / Diamond / PJWS / Others. */}
                            <div className="sales-trend-line-chart__tooltip-ratio" aria-hidden>
                                {CAT_ORDER.map((slug) => {
                                    const c = hoverPoint.byCategory.find((x) => x.slug === slug);
                                    const pct = Number(c?.pct) || 0;
                                    if (pct <= 0) return null;
                                    return (
                                        <span
                                            key={slug}
                                            style={{
                                                width: `${pct}%`,
                                                background: CAT_COLOR(slug),
                                            }}
                                            title={`${CAT_LABEL(slug)} ${pct.toFixed(1)}%`}
                                        />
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
                                            <span
                                                className="sales-trend-line-chart__tooltip-cat-dot"
                                                style={{ background: CAT_COLOR(slug) }}
                                                aria-hidden
                                            />
                                            <strong>{CAT_LABEL(slug)}</strong>
                                            <span>{pct.toFixed(1)}%</span>
                                            <b title={fmtRsFull(value)}>{fmtRs(value)}</b>
                                        </div>
                                    );
                                })}
                            </div>
                        </motion.div>
                    )}
                </AnimatePresence>
            </div>
        </div>
    );
};

/** Outer expandable row for the Date-wise Trend. Reuses the existing
 *  SalesDailyShowroomRow for the inner per-showroom breakdown — same
 *  glass-card aesthetic, same chevron pattern, two levels deep. */
const SalesTrendDateRow = ({
    row,
    isOpen,
    onToggle,
    detail,
    branchOpenMap,
    onToggleBranch,
    onOpenBranch,
}) => {
    const detailId = `sales-trend-date-${row.date}-detail`;
    const value = Number(row.value) || 0;
    const bills  = Number(row.bills) || 0;
    const pieces = Number(row.pieces) || 0;
    /* DD badge — short numeric day so the row reads at a glance even
     * before the full date is parsed (e.g. "01" for 01-Mar-2026). */
    const dayBadge = String(row.date || '').slice(8, 10) || '—';

    return (
        <motion.article
            className={`sales-daily-row${isOpen ? ' is-open' : ''}`}
            variants={STAGGER_ITEM_VARIANTS}
            role="listitem"
        >
            <button
                type="button"
                className="sales-daily-row__head"
                onClick={onToggle}
                aria-expanded={isOpen}
                aria-controls={detailId}
            >
                <span className="sales-daily-row__code">{dayBadge}</span>
                <span className="sales-daily-row__main">
                    <strong>{prettyDate(row.date)}</strong>
                    <span>
                        {fmtN(bills)} bills · {fmtN(pieces)} pcs · avg <span title={fmtRsFull(row.avgTicket)}>{fmtRs(row.avgTicket)}</span>
                    </span>
                </span>
                <span className="sales-daily-row__value" title={fmtRsFull(value)}>
                    <AnimatedRupee value={value} />
                </span>
                <span className="sales-daily-row__chev" aria-hidden>
                    <IconChevD size={16} />
                </span>
            </button>

            <AnimatePresence initial={false}>
                {isOpen && (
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
                            {detail?.busy ? (
                                <div className="sales-drill-empty">Loading showroom breakdown…</div>
                            ) : detail?.branches?.length ? (
                                <motion.div
                                    className="sales-daily-rows is-nested"
                                    role="list"
                                    initial="hidden"
                                    animate="show"
                                    variants={DAILY_LIST_VARIANTS}
                                >
                                    {detail.branches.map((b) => {
                                        const branchKey = b.code || b.key || b.name || '—';
                                        return (
                                            <SalesDailyShowroomRow
                                                key={branchKey}
                                                row={b}
                                                isOpen={!!branchOpenMap[`${row.date}::${branchKey}`]}
                                                onToggle={() => onToggleBranch(row.date, branchKey)}
                                                onOpenBranch={onOpenBranch}
                                            />
                                        );
                                    })}
                                </motion.div>
                            ) : (
                                <div className="sales-drill-empty">
                                    {detail?.error ? 'Could not load breakdown.' : 'No showroom data for this date.'}
                                </div>
                            )}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </motion.article>
    );
};

/** Expandable per-month row for Monthly Cadence. Same visual chrome
 *  as a daily row (badge + name + value + chevron); expansion shows
 *  the month's Gold / Diamond / PJWS / Others split via the shared
 *  SalesCategoryGrid. */
const MONTH_BADGES = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
const SalesMonthCadenceRow = ({ row, isOpen, onToggle }) => {
    const detailId = `sales-month-row-${row.month}-detail`;
    const value  = Number(row.value)  || 0;
    const bills  = Number(row.bills)  || 0;
    const pieces = Number(row.pieces) || 0;
    const mm = parseInt(String(row.month || '').split('-')[1], 10);
    const badge = Number.isFinite(mm) ? (MONTH_BADGES[mm - 1] || '—') : '—';
    return (
        <motion.article
            className={`sales-daily-row${isOpen ? ' is-open' : ''}`}
            variants={STAGGER_ITEM_VARIANTS}
            role="listitem"
        >
            <button
                type="button"
                className="sales-daily-row__head"
                onClick={onToggle}
                aria-expanded={isOpen}
                aria-controls={detailId}
            >
                <span className="sales-daily-row__code">{badge}</span>
                <span className="sales-daily-row__main">
                    <strong>{prettyMonth(row.month)}</strong>
                    <span>
                        {fmtN(bills)} bills · {fmtN(pieces)} pcs · avg <span title={fmtRsFull(row.avgTicket)}>{fmtRs(row.avgTicket)}</span>
                    </span>
                </span>
                <span className="sales-daily-row__value" title={fmtRsFull(value)}>
                    <AnimatedRupee value={value} />
                </span>
                <span className="sales-daily-row__chev" aria-hidden>
                    <IconChevD size={16} />
                </span>
            </button>
            <AnimatePresence initial={false}>
                {isOpen && (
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
                            <SalesCategoryGrid
                                byCategory={row.byCategory || []}
                                totalValue={value}
                                totalPieces={pieces}
                            />
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </motion.article>
    );
};

/** Expandable per-showroom row for Showroom Cadence — collapsed bar
 *  shows code + name + 13-month total; expansion contains a mini line
 *  chart (showroom's 13-month curve) + the shared category grid. */
const SalesShowroomCadenceRow = ({ row, isOpen, onToggle, onOpenBranch }) => {
    const detailId = `sales-showroom-row-${row.code || row.branchId || 'x'}-detail`;
    const total  = Number(row?.total?.value)  || 0;
    const bills  = Number(row?.total?.bills)  || 0;
    const pieces = Number(row?.total?.pieces) || 0;
    const codeShort = (String(row?.code || row?.name || '').split('—')[0].trim()) || '—';
    const namePretty = String(row?.name || codeShort);
    const clickable = codeShort && codeShort !== '—';
    /* Build chart input from the showroom's monthly[] (each item has
     * `month` + `value`; byCategory isn't on the per-month entries here
     * so we omit it — the chart still renders fine, the tooltip just
     * won't show a category split). */
    const chartData = useMemo(
        () => (row?.monthly || []).map((m) => ({
            month: m.month,
            value: Number(m.value) || 0,
            bills: Number(m.bills) || 0,
            pieces: Number(m.pieces) || 0,
            avgTicket: 0,
            byCategory: [],
        })),
        [row?.monthly],
    );

    return (
        <motion.article
            className={`sales-daily-row${isOpen ? ' is-open' : ''}`}
            variants={STAGGER_ITEM_VARIANTS}
            role="listitem"
        >
            <button
                type="button"
                className="sales-daily-row__head"
                onClick={onToggle}
                aria-expanded={isOpen}
                aria-controls={detailId}
            >
                <span className="sales-daily-row__code">{codeShort}</span>
                <span className="sales-daily-row__main">
                    <strong title={namePretty}>{namePretty}</strong>
                    <span>
                        {fmtN(bills)} bills · {fmtN(pieces)} pcs
                    </span>
                </span>
                <span className="sales-daily-row__value" title={fmtRsFull(total)}>
                    <AnimatedRupee value={total} />
                </span>
                <span className="sales-daily-row__chev" aria-hidden>
                    <IconChevD size={16} />
                </span>
            </button>
            <AnimatePresence initial={false}>
                {isOpen && (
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
                            {chartData.length > 0 && (
                                <SalesTrendLineChart
                                    data={chartData}
                                    xKey="month"
                                    xLabel={prettyMonth}
                                    headTitle={`${codeShort} · 13-month trend`}
                                />
                            )}
                            <SalesCategoryGrid
                                byCategory={row?.byCategory || []}
                                totalValue={total}
                                totalPieces={pieces}
                            />
                            {clickable && (
                                <div className="sales-daily-row__actions">
                                    <AppButton
                                        variant="secondary"
                                        size="sm"
                                        onClick={() => onOpenBranch?.(codeShort)}
                                    >
                                        Open 13-month profile
                                    </AppButton>
                                </div>
                            )}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </motion.article>
    );
};

/** Expandable RSO row for RSO Pulse — same row chrome as showrooms,
 *  expansion shows category mix + a CTA to the 13-month RSO profile. */
const SalesRsoPulseRow = ({ row, isOpen, onToggle, onOpenRso }) => {
    const name = row?.name || '(UNASSIGNED)';
    const empCode = row?.emp_code || null;
    const drillId = empCode || name;            // drill by emp code → merges all spellings/showrooms
    const detailId = `sales-rso-row-${String(row?.key || name).replace(/[^a-z0-9]+/gi, '_')}-detail`;
    const value  = Number(row.value)  || 0;
    const bills  = Number(row.bills)  || 0;
    const pieces = Number(row.pieces) || 0;
    const clickable = name && name !== '(UNASSIGNED)';
    /* Left chip = the EMP CODE (RSO's stable identity, shown separate from the
     * name); falls back to name initials when there's no emp code. */
    const badge = empCode || (String(name).trim().split(/\s+/)[0].slice(0, 3).toUpperCase() || 'RSO');

    return (
        <motion.article
            className={`sales-daily-row${isOpen ? ' is-open' : ''}`}
            variants={STAGGER_ITEM_VARIANTS}
            role="listitem"
        >
            <button
                type="button"
                className="sales-daily-row__head"
                onClick={onToggle}
                aria-expanded={isOpen}
                aria-controls={detailId}
            >
                <span className="sales-daily-row__code">{badge}</span>
                <span className="sales-daily-row__main">
                    <strong title={name}>{name}</strong>
                    <span>
                        {row.currentBranch?.code ? `${row.currentBranch.code} · ` : ''}
                        {fmtN(bills)} bills · {fmtN(pieces)} pcs · avg <span title={fmtRsFull(row.avgTicket)}>{fmtRs(row.avgTicket)}</span>
                    </span>
                </span>
                <span className="sales-daily-row__value" title={fmtRsFull(value)}>
                    <AnimatedRupee value={value} />
                </span>
                <span className="sales-daily-row__chev" aria-hidden>
                    <IconChevD size={16} />
                </span>
            </button>
            <AnimatePresence initial={false}>
                {isOpen && (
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
                            <SalesCategoryGrid
                                byCategory={row.byCategory || []}
                                totalValue={value}
                                totalPieces={pieces}
                            />
                            {clickable && (
                                <div className="sales-daily-row__actions">
                                    <AppButton
                                        variant="secondary"
                                        size="sm"
                                        onClick={() => onOpenRso?.(drillId)}
                                    >
                                        Open 13-month RSO profile
                                    </AppButton>
                                </div>
                            )}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </motion.article>
    );
};

const SalesRsoCardList = ({ rows = [], onOpenRso }) => {
    if (!rows.length) return <div className="empty">No RSOs found.</div>;
    return (
        <div className="sales-rso-card-grid" role="list">
            {rows.map((r, i) => {
                const clickable = r.name && r.name !== '(UNASSIGNED)';
                return (
                    <article
                        key={`${r.name || '_'}-${i}`}
                        role={clickable ? 'button' : 'listitem'}
                        tabIndex={clickable ? 0 : undefined}
                        className={`sales-rso-card${clickable ? ' is-clickable' : ''}`}
                        style={{ '--sales-card-accent': cardAccent(i) }}
                        onClick={() => clickable && onOpenRso?.(r.name)}
                        onKeyDown={(e) => {
                            if (!clickable || (e.key !== 'Enter' && e.key !== ' ')) return;
                            e.preventDefault();
                            onOpenRso?.(r.name);
                        }}
                        title={clickable ? 'Open 13-month RSO profile' : undefined}
                    >
                        <div className="sales-rso-card__head">
                            <div>
                                <strong>{r.name}</strong>
                                <span>{r.currentBranch?.code || 'No showroom mapped'}</span>
                            </div>
                            <b>{Number(r.pct || 0).toFixed(1)}%</b>
                        </div>
                        <div className="sales-rso-card__value" title={fmtRsFull(r.value)}>{fmtRs(r.value)}</div>
                        <div className="sales-rso-card__stats">
                            <span><strong>{fmtN(r.bills)}</strong> bills</span>
                            <span><strong>{fmtN(r.pieces)}</strong> pcs</span>
                            <span>avg <strong title={fmtRsFull(r.avgTicket)}>{fmtRs(r.avgTicket)}</strong></span>
                        </div>
                        <CategoryMixBar cats={r.byCategory || []} height={10} />
                        <CategoryMixLegend cats={r.byCategory || []} compact />
                    </article>
                );
            })}
        </div>
    );
};

export const SalesDashboard = () => {
    usePageHeaderSet({
        label: 'Sales',
        title: 'Sales Overview',
        tag: 'CEO pulse across range value, growth, showrooms and RSO mix.',
    });

    const { user } = useAuth();
    const allowExport = canExportStock(user);
    const navigate = useNavigate();

    /* Dates persist in URL — so Back from RSO detail restores them. */
    const [searchParams, setSearchParams] = useSearchParams();
    const [from, setFrom] = useState(searchParams.get('from') || firstOfMonth());
    const [to, setTo]     = useState(searchParams.get('to')   || todayYMD());

    /* Keep URL synced with date pickers (no history spam). */
    useEffect(() => {
        const sp = new URLSearchParams(searchParams);
        sp.set('from', from); sp.set('to', to);
        setSearchParams(sp, { replace: true });
        // eslint-disable-next-line
    }, [from, to]);

    /* Top-level data */
    const [pulse, setPulse]             = useState(null);          // pulseInsights
    const [range, setRange]             = useState(null);          // overviewInsights(from→to)
    const [grid, setGrid]               = useState(null);          // branchTrendGrid
    const [busy, setBusy]               = useState(false);
    const [dailyDate, setDailyDate]     = useState(todayYMD());
    const [daily, setDaily]             = useState(null);
    const [busyDaily, setBusyDaily]     = useState(false);

    /* RSO + Branch leaderboards (with cat mix) */
    const [rs, setRs]                   = useState(null);
    const [rsPage, setRsPage]           = useState(1);
    const [rsPerPage, setRsPerPage]     = useState(PAGE_SIZE);
    const [rsQ, setRsQ]                 = useState('');
    const [rsDQ, setRsDQ]               = useState('');
    const [rsSortBy, setRsSortBy]       = useState('value');
    const [busyRs, setBusyRs]           = useState(false);

    /* Showroom + Monthly-trend expansion state */
    const [openBranches, setOpenBranches] = useState({});
    const [openMonths, setOpenMonths]     = useState({});
    /* RSO Pulse expansion state — keyed by RSO name. */
    const [openRsos, setOpenRsos]         = useState({});

    /* Daily-pulse per-showroom expansion. Resets whenever the picked
     * date changes (a different day's row list invalidates old keys). */
    const [openShowrooms, setOpenShowrooms] = useState({});

    /* Date-wise Trend list is hidden by default — the line chart up top
     * answers the headline "how is the range trending" question; the
     * day-by-day rows are a drill-down the CEO opens only when needed. */
    const [showDateBreakdown, setShowDateBreakdown] = useState(false);
    /* Monthly Cadence + Showroom Cadence follow the same "chart first,
     * drill-down on demand" pattern. Per-section toggles default to
     * closed so the dashboard reads top-down at a glance. RSO Pulse
     * deliberately skips the toggle — its leaderboard is the headline,
     * pagination already keeps the on-screen list short. */
    const [showMonthBreakdown, setShowMonthBreakdown] = useState(false);
    const [showShowroomBreakdown, setShowShowroomBreakdown] = useState(false);

    /* Date-wise trend per-row expansion: open flag + lazy-loaded
     * per-branch breakdown cache keyed by YYYY-MM-DD. */
    const [openDates, setOpenDates]       = useState({});
    const [dateDetails, setDateDetails]   = useState({});
    /* Per-branch open state *inside* an expanded date row, composite-
     * keyed as `${date}::${branchCode}` so the same branch under two
     * different dates tracks open/closed independently. */
    const [openTrendBranches, setOpenTrendBranches] = useState({});

    const [busyExport, setBusyExport]   = useState(null);
    /* Tracks the wall-clock time of the last successful core load. Drives
     * the "Updated X ago" indicator next to the page title so CEO can
     * always see how fresh the numbers are. */
    const [lastSyncAt, setLastSyncAt] = useState(null);

    /* (yesterdayStr removed — pulse now uses today as asOf) */

    /* ─── Loaders ──────────────────────────────────────────────────────── */
    const loadCore = async () => {
        setBusy(true);
        try {
            const [p, r, g] = await Promise.all([
                /* Pulse compares the picked date range vs same range last
                 * month / last year. Default range (1st-of-month → today)
                 * yields the classic MTD comparison; any other range gives
                 * a like-for-like custom-window comparison. */
                salesApi.pulse({ from, to }),
                salesApi.overview({ from, to }),
                salesApi.branchesTrend({ from, to }),
            ]);
            setPulse(p);
            setRange(r);
            setGrid(g);
            setLastSyncAt(Date.now());
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load sales dashboard.'));
        } finally { setBusy(false); }
    };

    const loadDaily = async (date = dailyDate) => {
        const compareDate = prevDateYMD(date);
        setBusyDaily(true);
        try {
            const [selectedDay, previousDay, selectedBranches, previousBranches] = await Promise.all([
                salesApi.day({ date }),
                salesApi.day({ date: compareDate }),
                salesApi.branches({ from: date, to: date, page: 1, perPage: 100000, sortBy: 'value', withMix: 1 }),
                salesApi.branches({ from: compareDate, to: compareDate, page: 1, perPage: 100000, sortBy: 'value', withMix: 1 }),
            ]);
            const previousMap = new Map((previousBranches.rows || []).map((r) => [String(r.key || r.name), r]));
            const rows = (selectedBranches.rows || []).map((r) => {
                const prev = previousMap.get(String(r.key || r.name)) || null;
                return {
                    ...r,
                    code: branchCode(r),
                    previous: prev,
                    growth: pctDelta(r.value, prev?.value),
                };
            });
            setDaily({ date, compareDate, selectedDay, previousDay, rows });
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load daily showroom mix.'));
        } finally { setBusyDaily(false); }
    };

    const loadRs = async (nextPage = rsPage) => {
        setBusyRs(true);
        try {
            const r = await salesApi.rsos({
                from, to, page: nextPage, perPage: rsPerPage,
                q: rsDQ, sortBy: rsSortBy, withMix: 1, withBranch: 1,
            });
            setRs(r);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load RSOs.'));
        } finally { setBusyRs(false); }
    };

    const handleRsPage = (nextPage) => {
        setRsPage(nextPage);
        loadRs(nextPage);
    };

    /* Debounce + reload */
    useEffect(() => { const t = setTimeout(() => setRsDQ(rsQ.trim()), 250); return () => clearTimeout(t); }, [rsQ]);
    useEffect(() => { loadCore(); /* eslint-disable-line */ }, [from, to]);
    useEffect(() => { loadDaily(dailyDate); /* eslint-disable-line */ }, [dailyDate]);
    useEffect(() => { setRsPage(1); loadRs(1); /* eslint-disable-line */ }, [from, to, rsDQ, rsSortBy, rsPerPage]);
    useEffect(() => { if (rsPage > 1) loadRs(rsPage); /* eslint-disable-line */ }, [rsPage]);

    /* ─── CSV export ───────────────────────────────────────────────────── */
    const exportRsos = async () => {
        if (!allowExport) return;
        setBusyExport('rsos');
        try {
            const fmt0 = (n) => String(Math.round(Number(n) || 0));
            const fmt1 = (n) => Number(n || 0).toFixed(1);
            const all  = await fetchAllPages(
                (args) => salesApi.rsos(args),
                { from, to, q: rsDQ, sortBy: rsSortBy, withMix: 1, withBranch: 1 },
            );
            if (!all.rows.length) { toast.error('Nothing to export.'); return; }
            const cols = [
                { key: 'name',      label: 'RSO' },
                { key: 'branch',    label: 'Showroom (now)', format: (_, row) =>
                    row.currentBranch?.code || '' },
                { key: 'pieces',    label: 'Pieces',         format: fmt0 },
                { key: 'bills',     label: 'Bills',          format: fmt0 },
                { key: 'value',     label: 'Sale value (₹)', format: fmt0 },
                { key: 'pct',       label: 'Share %',        format: fmt1 },
                { key: 'avgTicket', label: 'Avg ticket (₹)', format: fmt0 },
                { key: 'gold',      label: 'Gold ₹',         format: (_, row) =>
                    fmt0(row.byCategory?.find(c => c.slug === 'gold-plain')?.value) },
                { key: 'dmd',       label: 'Diamond ₹',      format: (_, row) =>
                    fmt0(row.byCategory?.find(c => c.slug === 'diamond-jewellery')?.value) },
                { key: 'pjws',      label: 'PJWS ₹',         format: (_, row) =>
                    fmt0(row.byCategory?.find(c => c.slug === 'pjws')?.value) },
                { key: 'other',     label: 'Others ₹',       format: (_, row) =>
                    fmt0(row.byCategory?.find(c => c.slug === 'others')?.value) },
            ];
            downloadCsv(`sales-rsos-${from}-to-${to}.csv`, toCsv(all.rows, cols));
            toast.success(`${all.rows.length} rows downloaded.`);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Export failed.'));
        } finally { setBusyExport(null); }
    };

    const exportBranchesGrid = () => {
        if (!allowExport || !grid) return;
        const rows = grid.rows.map((r) => {
            const out = {
                code: r.code, name: r.name,
                total: r.total.value,
                pieces: r.total.pieces,
                bills: r.total.bills,
            };
            for (const m of r.monthly) out[`m_${m.month}`] = m.value;
            for (const c of (r.byCategory || [])) out[`cat_${c.slug}`] = c.value;
            return out;
        });
        const cols = [
            { key: 'code',   label: 'Code' },
            { key: 'name',   label: 'Showroom' },
            ...grid.months.map((m) => ({ key: `m_${m}`, label: m, format: (v) => String(Math.round(v || 0)) })),
            { key: 'total',  label: '13-month total', format: (v) => String(Math.round(v || 0)) },
            { key: 'pieces', label: 'Pieces' },
            { key: 'bills',  label: 'Bills' },
            ...CAT_ORDER.map((slug) => ({
                key: `cat_${slug}`, label: `${CAT_LABEL(slug)} (range ₹)`,
                format: (v) => String(Math.round(v || 0)),
            })),
        ];
        downloadCsv(`sales-branches-13m-${from}-to-${to}.csv`, toCsv(rows, cols));
    };

    /* ─── Trend + totals (derived from range.trend) ────────────────────── */
    const trendWithTotal = useMemo(() => {
        const list = range?.trend || [];
        const tot  = list.reduce(
            (acc, r) => ({
                pieces: acc.pieces + (r.pieces || 0),
                bills:  acc.bills  + (r.bills  || 0),
                value:  acc.value  + (r.value  || 0),
            }),
            { pieces: 0, bills: 0, value: 0 },
        );
        const avgTicket = tot.bills > 0 ? tot.value / tot.bills : 0;
        /* Roll up byCategory across all 13 months so the Monthly Cadence
         * summary card can show overall Gold / Diamond / PJWS / Others
         * ratio without re-summing inside the component. */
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
    }, [range?.trend]);

    /* ─── Date-wise (daily) trend + totals — scoped to picked from/to ──── */
    const dailyTrendWithTotal = useMemo(() => {
        const list = range?.dailyTrend || [];
        const tot  = list.reduce(
            (acc, r) => ({
                pieces: acc.pieces + (r.pieces || 0),
                bills:  acc.bills  + (r.bills  || 0),
                value:  acc.value  + (r.value  || 0),
            }),
            { pieces: 0, bills: 0, value: 0 },
        );
        const avgTicket = tot.bills > 0 ? tot.value / tot.bills : 0;
        /* Aggregate per-category sales across every day in the range so
         * the section's top summary can show the Gold / Diamond / PJWS /
         * Others ratio for the whole window without an extra query. */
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
    }, [range?.dailyTrend]);

    const gridMonths = useMemo(
        () => resolveGridMonths(grid?.months),
        [grid?.months],
    );

    /* Showroom Cadence aggregates — sum per-showroom byCategory rolls
     * across the 13-month window so the section summary can show the
     * Gold/Diamond/PJWS/Others split for the whole branch network. */
    const gridSummary = useMemo(() => {
        if (!grid) return null;
        const grand = grid.grandTotal || { value: 0, bills: 0, pieces: 0 };
        const value = Number(grand.value) || 0;
        const bills = Number(grand.bills) || 0;
        const pieces = Number(grand.pieces) || 0;
        const avgTicket = bills > 0 ? value / bills : 0;
        const catTotals = {};
        for (const r of (grid.rows || [])) {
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
                value: v.value,
                pieces: v.pieces,
                pct: value > 0 ? Number(((v.value / value) * 100).toFixed(1)) : 0,
            };
        });
        return { value, bills, pieces, avgTicket, byCategory };
    }, [grid]);

    /* Aggregate 13-month line chart input — one point per month using
     * grid.monthlyTotals (total network sales by month). */
    const showroomCadenceChart = useMemo(
        () => (grid?.monthlyTotals || []).map((m) => ({
            month:    m.month,
            value:    Number(m.value) || 0,
            bills:    Number(m.bills) || 0,
            pieces:   Number(m.pieces) || 0,
            avgTicket: 0,
            byCategory: [],
        })),
        [grid?.monthlyTotals],
    );

    /* ─── Toggles + navigation ─────────────────────────────────────────── */
    const toggleBranch = (key) =>
        setOpenBranches((s) => ({ ...s, [key]: !s[key] }));
    const toggleMonth = (m) =>
        setOpenMonths((s) => ({ ...s, [m]: !s[m] }));
    const toggleShowroom = (key) =>
        setOpenShowrooms((s) => ({ ...s, [key]: !s[key] }));
    const toggleTrendBranch = (date, code) => {
        const key = `${date}::${code}`;
        setOpenTrendBranches((s) => ({ ...s, [key]: !s[key] }));
    };
    const toggleRso = (name) =>
        setOpenRsos((s) => ({ ...s, [name]: !s[name] }));

    /* New day's row list invalidates any open expansions — reset so we
     * don't keep stale keys open across date changes. */
    useEffect(() => { setOpenShowrooms({}); }, [dailyDate]);

    /* Toggle a date row in the Date-wise Trend table. First open per date
     * lazy-fetches per-branch totals for that single day (cached under
     * dateDetails[date] so re-opens are free). */
    const toggleDate = async (date) => {
        const isOpen = !!openDates[date];
        setOpenDates((s) => ({ ...s, [date]: !isOpen }));
        if (isOpen) return;                         // closing — no fetch
        if (dateDetails[date]?.branches) return;    // already cached
        setDateDetails((s) => ({ ...s, [date]: { busy: true, branches: null } }));
        try {
            const r = await salesApi.branches({
                from: date, to: date, page: 1, perPage: 100, sortBy: 'value',
                /* withMix=1 → per-branch byCategory[] for master-cat ratio. */
                withMix: 1,
            });
            setDateDetails((s) => ({
                ...s,
                [date]: { busy: false, branches: r.rows || [] },
            }));
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load date breakdown.'));
            setDateDetails((s) => ({
                ...s,
                [date]: { busy: false, branches: [], error: true },
            }));
        }
    };

    /* When the range picker changes, the daily-trend list changes so old
     * cached per-date branch data is no longer relevant; reset all
     * trend-related expansion state in one shot. */
    useEffect(() => {
        setOpenDates({});
        setDateDetails({});
        setOpenTrendBranches({});
    }, [from, to]);

    /* Open RSO detail page; keep current from/to so Back returns here. */
    const openRsoDetail = (name) => {
        if (!name || name === '(UNASSIGNED)') return;
        navigate(`/sales/rso/${encodeURIComponent(name)}?from=${from}&to=${to}`);
    };
    const openBranchDetail = (code) => {
        if (!code || code === '—') return;
        navigate(`/sales/branch/${encodeURIComponent(code)}?from=${from}&to=${to}`);
    };

    /* ═══════════════════════════════════════════════════════════════════ */
    return (
        <div className="page sales-page sales-dashboard-page">
            <section className="greet rise d1">
                <div className="label">
                    <IconReports size={11}/> &nbsp;Sales - CEO Pulse
                    <span style={{ marginLeft: 'var(--space-3)' }}>
                        <SyncBadge ts={lastSyncAt} />
                    </span>
                </div>
                <h1 className="name">Sales Overview</h1>
                <p className="tag">
                    Where are we vs last month and last year? What's growing, what's falling, who's selling.
                </p>
            </section>

            {/* Date range + reload — sticky so the active window is always visible while scrolling. */}
            <section className="rise d2 sales-range-controls is-sticky" style={{ marginBottom: 'var(--section-gap)' }}>
                <SalesDateField label="From" value={from} onChange={setFrom} />
                <SalesDateField label="To" value={to} onChange={setTo} />
                <AppButton
                    variant="ghost"
                    size="sm"
                    onClick={loadCore}
                    loading={busy}
                    icon={<IconRotate size={13}/>}
                >
                    {busy ? 'Loading…' : 'Refresh'}
                </AppButton>
            </section>

            {/* ═══════════════════════════════════════════════════════════ */}
            {/* 1.  TIME PULSE — MTD (default) or custom range vs LM / LY   */}
            {/* ═══════════════════════════════════════════════════════════ */}
            {(() => {
                const isRange = !!pulse?.rangeMode;
                const thisLabel = isRange ? 'This range' : 'This MTD';
                const lmLabel   = isRange ? 'Last month (same dates)' : 'Last Month MTD';
                const lyLabel   = isRange ? 'Last year (same dates)'  : 'Last Year MTD';
                const headerTitle = isRange
                    ? `Time Pulse · range vs same window last month / last year`
                    : `Time Pulse · MTD vs last month / last year (through ${prettyDate(pulse?.asOf || todayYMD())})`;
                return (
                    <>
                        <SectionHeader accent="var(--accent)">{headerTitle}</SectionHeader>
                        <section className="rise d2" style={{ marginBottom: 'var(--space-6)' }}>
                            <motion.div
                                className="kpi-grid sales-pulse-grid"
                                initial="hidden"
                                animate="show"
                                variants={PULSE_PARENT_VARIANTS}
                            >
                                {/* THIS */}
                                <motion.article className="kpi-card" variants={STAGGER_ITEM_VARIANTS} style={{ borderTop: '3px solid var(--accent)' }}>
                                    <div className="label">{thisLabel} ({prettyDate(pulse?.thisMtd?.window?.from)} to {prettyDate(pulse?.thisMtd?.window?.to)})</div>
                                    <div className="value" title={fmtRsFull(pulse?.thisMtd?.totals?.value)}>
                                        <AnimatedRupee value={pulse?.thisMtd?.totals?.value} />
                                    </div>
                                    <p className="hint">
                                        {fmtN(pulse?.thisMtd?.totals?.bills)} bills · {fmtN(pulse?.thisMtd?.totals?.pieces)} pieces
                                        · avg <span title={fmtRsFull(pulse?.thisMtd?.totals?.avgTicket)}>{fmtRs(pulse?.thisMtd?.totals?.avgTicket)}</span>
                                    </p>
                                    <p className="hint" style={{ marginTop: 2 }}>
                                        {fmtN(pulse?.thisMtd?.totals?.branches)} showrooms · {fmtN(pulse?.thisMtd?.totals?.rsos)} RSOs active
                                    </p>
                                    <div style={{ marginTop: 'var(--space-3)' }}>
                                        <CategoryMixBar cats={pulse?.thisMtd?.byCategory || []} height={6} />
                                    </div>
                                    <span className="sales-kpi-icon" aria-hidden><IconReports /></span>
                                </motion.article>

                                {/* LAST MONTH */}
                                <motion.article className="kpi-card" variants={STAGGER_ITEM_VARIANTS} style={growthKpiStyle(pulse?.growth?.mom?.value)}>
                                    <div className="label">{lmLabel} ({prettyDate(pulse?.lmMtd?.window?.from)} to {prettyDate(pulse?.lmMtd?.window?.to)})</div>
                                    <div className="value" title={fmtRsFull(pulse?.lmMtd?.totals?.value)}>
                                        <AnimatedRupee value={pulse?.lmMtd?.totals?.value} />
                                    </div>
                                    <p className="hint" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                        <span>{fmtN(pulse?.lmMtd?.totals?.bills)} bills · {fmtN(pulse?.lmMtd?.totals?.pieces)} pieces</span>
                                        <span>vs this: <GrowthPill pct={pulse?.growth?.mom?.value} /></span>
                                    </p>
                                    <p className="hint" style={{ marginTop: 2 }}>
                                        {fmtN(pulse?.lmMtd?.totals?.branches)} showrooms · {fmtN(pulse?.lmMtd?.totals?.rsos)} RSOs active
                                    </p>
                                    <div style={{ marginTop: 'var(--space-3)' }}>
                                        <CategoryMixBar cats={pulse?.lmMtd?.byCategory || []} height={6} />
                                    </div>
                                    <span className="sales-kpi-icon" aria-hidden><IconCalendar /></span>
                                </motion.article>

                                {/* LAST YEAR */}
                                <motion.article className="kpi-card" variants={STAGGER_ITEM_VARIANTS} style={growthKpiStyle(pulse?.growth?.yoy?.value)}>
                                    <div className="label">{lyLabel} ({prettyDate(pulse?.lyMtd?.window?.from)} to {prettyDate(pulse?.lyMtd?.window?.to)})</div>
                                    <div className="value" title={fmtRsFull(pulse?.lyMtd?.totals?.value)}>
                                        <AnimatedRupee value={pulse?.lyMtd?.totals?.value} />
                                    </div>
                                    <p className="hint" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                        <span>{fmtN(pulse?.lyMtd?.totals?.bills)} bills · {fmtN(pulse?.lyMtd?.totals?.pieces)} pieces</span>
                                        <span>vs this: <GrowthPill pct={pulse?.growth?.yoy?.value} /></span>
                                    </p>
                                    <p className="hint" style={{ marginTop: 2 }}>
                                        {fmtN(pulse?.lyMtd?.totals?.branches)} showrooms · {fmtN(pulse?.lyMtd?.totals?.rsos)} RSOs active
                                    </p>
                                    <div style={{ marginTop: 'var(--space-3)' }}>
                                        <CategoryMixBar cats={pulse?.lyMtd?.byCategory || []} height={6} />
                                    </div>
                                    <span className="sales-kpi-icon" aria-hidden><IconClock /></span>
                                </motion.article>
                            </motion.div>

                {/* Per-category MoM + YoY growth strip */}
                <div className="panel" style={{ marginTop: 'var(--space-3)', padding: 'var(--card-pad-sm)' }}>
                    <div style={{ fontSize: 'var(--fs-label)', color: 'var(--text-muted)', textTransform: 'uppercase',
                                  letterSpacing: 'var(--ls-label)', marginBottom: 'var(--space-3)', fontWeight: 600 }}>
                        Category-level growth ({isRange ? 'range value' : 'MTD value'})
                    </div>
                    <motion.div
                        initial="hidden"
                        animate="show"
                        variants={CAT_PARENT_VARIANTS}
                        style={{
                            display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                            gap: 10,
                        }}
                    >
                        {CAT_ORDER.map((slug) => {
                            const t = pulse?.thisMtd?.byCategory?.find((c) => c.slug === slug);
                            const mom = pulse?.growth?.mom?.byCategory?.find((c) => c.slug === slug)?.pct;
                            const yoy = pulse?.growth?.yoy?.byCategory?.find((c) => c.slug === slug)?.pct;
                            const share = Number(t?.pct || 0);
                            return (
                                <motion.div key={slug} variants={STAGGER_ITEM_VARIANTS} style={{
                                    padding: 'var(--card-pad-sm)', border: '1px solid var(--border)',
                                    borderRadius: 'var(--radius-md)', background: 'var(--bg-soft)',
                                }}>
                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 'var(--space-1-5)' }}>
                                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                                            <span style={{ width: 10, height: 10, borderRadius: 'var(--radius-dot)', background: CAT_COLOR(slug) }} />
                                            <strong style={{ fontSize: 13 }}>{CAT_LABEL(slug)}</strong>
                                        </span>
                                        <span style={{
                                            fontSize: 'var(--fs-label)', fontWeight: 700, padding: 'var(--space-1) var(--space-2)', borderRadius: 'var(--radius-pill)',
                                            background: 'rgba(42, 29, 16, 0.06)', color: 'var(--text-muted)',
                                            fontFamily: 'var(--font)', fontVariantNumeric: 'tabular-nums',
                                        }} title={`${share.toFixed(1)}% of MTD total`}>
                                            {share.toFixed(1)}%
                                        </span>
                                    </div>
                                    <div style={{ fontSize: 'var(--fs-body)', fontWeight: 700, fontFamily: 'var(--font)', marginBottom: 4 }}
                                         title={fmtRsFull(t?.value)}>
                                        <AnimatedRupee value={t?.value} />
                                    </div>
                                    <div style={{ display: 'flex', gap: 14, fontSize: 11 }}>
                                        <span style={{ color: 'var(--text-muted)' }}>MoM: <GrowthPill pct={mom} /></span>
                                        <span style={{ color: 'var(--text-muted)' }}>YoY: <GrowthPill pct={yoy} /></span>
                                    </div>
                                </motion.div>
                            );
                        })}
                    </motion.div>
                </div>

                {/* COMPARABLE-SET GROWTH — only showrooms present in BOTH periods.
                    Cuts out the inflation when new showrooms opened in between.
                    Wrapped in a min-height shell so it doesn't pop-in and push
                    everything below when pulse data arrives. */}
                <div style={{ minHeight: 140, marginTop: 'var(--space-3)' }}>
                {pulse?.comparable && (
                    <div className="panel" style={{ padding: 'var(--card-pad-sm)', background: 'var(--surface-2)' }}>
                        <div style={{ fontSize: 'var(--fs-label)', color: 'var(--text-muted)', textTransform: 'uppercase',
                                      letterSpacing: 'var(--ls-label)', marginBottom: 4, fontWeight: 600 }}>
                            Fair growth (only old showrooms counted)
                        </div>
                        <div className="sales-compare-grid">
                            <div style={{ padding: 'var(--card-pad-sm)', border: '1px solid var(--border)', borderRadius: 'var(--radius-md)', background: 'var(--bg-soft)' }}>
                                <div style={{ fontSize: 'var(--fs-label)', color: 'var(--text-muted)', marginBottom: 4 }}>
                                    MoM · {pulse.comparable.mom.branchCount} showrooms in both windows
                                </div>
                                <div style={{ fontSize: 'var(--fs-body-sm)', fontWeight: 'var(--font-weight-heading)', fontFamily: 'var(--font)' }}>
                                    <span title={fmtRsFull(pulse.comparable.mom.thisMtd.value)}>{fmtRs(pulse.comparable.mom.thisMtd.value)}</span>
                                    <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}> vs </span>
                                    <span title={fmtRsFull(pulse.comparable.mom.lmMtd.value)}>{fmtRs(pulse.comparable.mom.lmMtd.value)}</span>
                                </div>
                                <div style={{ marginTop: 4 }}>
                                    <GrowthPill pct={pulse.comparable.mom.growth.value} size={13} />
                                </div>
                            </div>
                            <div style={{ padding: 'var(--card-pad-sm)', border: '1px solid var(--border)', borderRadius: 'var(--radius-md)', background: 'var(--bg-soft)' }}>
                                <div style={{ fontSize: 'var(--fs-label)', color: 'var(--text-muted)', marginBottom: 4 }}>
                                    YoY · {pulse.comparable.yoy.branchCount} showrooms in both windows
                                </div>
                                <div style={{ fontSize: 'var(--fs-body-sm)', fontWeight: 'var(--font-weight-heading)', fontFamily: 'var(--font)' }}>
                                    <span title={fmtRsFull(pulse.comparable.yoy.thisMtd.value)}>{fmtRs(pulse.comparable.yoy.thisMtd.value)}</span>
                                    <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}> vs </span>
                                    <span title={fmtRsFull(pulse.comparable.yoy.lyMtd.value)}>{fmtRs(pulse.comparable.yoy.lyMtd.value)}</span>
                                </div>
                                <div style={{ marginTop: 4 }}>
                                    <GrowthPill pct={pulse.comparable.yoy.growth.value} size={13} />
                                </div>
                            </div>
                        </div>
                    </div>
                )}
                </div>
            </section>
                    </>
                );
            })()}

            {/* ───── SHOWROOM PERFORMANCE (date-range filtered) ─────────────── */}
            <SalesShowroomRangeSection from={from} to={to} />

            {/* ═══════════════════════════════════════════════════════════ */}
            {/* 2.  YESTERDAY + TODAY snapshot with main-cat ratio          */}
            {/* ═══════════════════════════════════════════════════════════ */}
            <SectionHeader>Showroom Pulse ({prettyDate(daily?.date || dailyDate)} vs {prettyDate(daily?.compareDate || prevDateYMD(dailyDate))})</SectionHeader>
            <section id="daily-showroom-mix" className="rise d2 panel sales-daily-mix-panel" style={{ marginBottom: 'var(--space-6)' }}>
                <div className="panel-head sales-daily-head">
                    <div>
                        <h3>Showroom Pulse</h3>
                        <p>Per-showroom performance for the picked day, expandable for category split.</p>
                    </div>
                    <div className="sales-range-controls sales-inline-date-controls is-compact">
                        <SalesDateField label="Date" value={dailyDate} onChange={setDailyDate} />
                        <AppButton
                            variant="ghost"
                            size="sm"
                            onClick={() => loadDaily(dailyDate)}
                            loading={busyDaily}
                            icon={<IconRotate size={13}/>}
                            aria-label="Refresh showroom pulse"
                        >
                            {busyDaily ? 'Loading…' : 'Refresh'}
                        </AppButton>
                    </div>
                </div>

                <motion.div
                    className="sales-day-grid sales-daily-summary"
                    initial="hidden"
                    animate="show"
                    variants={PULSE_PARENT_VARIANTS}
                >
                    <motion.article className="kpi-card" variants={STAGGER_ITEM_VARIANTS}>
                        <div className="label">{prettyDate(daily?.date || dailyDate)} total</div>
                        <div className="value" title={fmtRsFull(daily?.selectedDay?.totals?.value)}>
                            <AnimatedRupee value={daily?.selectedDay?.totals?.value} />
                        </div>
                        <p className="hint">{fmtN(daily?.selectedDay?.totals?.bills)} bills · {fmtN(daily?.selectedDay?.totals?.pieces)} pieces · avg <span title={fmtRsFull(daily?.selectedDay?.totals?.avgTicket)}>{fmtRs(daily?.selectedDay?.totals?.avgTicket)}</span></p>
                        <div style={{ marginTop: 'var(--space-3)' }}>
                            <CategoryMixBar cats={daily?.selectedDay?.byCategory || []} height={10} />
                            <CategoryMixLegend cats={daily?.selectedDay?.byCategory || []} />
                        </div>
                        <span className="sales-kpi-icon" aria-hidden><IconCalendar /></span>
                    </motion.article>
                    <motion.article className="kpi-card" variants={STAGGER_ITEM_VARIANTS}>
                        <div className="label">{prettyDate(daily?.compareDate || prevDateYMD(dailyDate))} total</div>
                        <div className="value" title={fmtRsFull(daily?.previousDay?.totals?.value)}>
                            <AnimatedRupee value={daily?.previousDay?.totals?.value} />
                        </div>
                        <p className="hint">{fmtN(daily?.previousDay?.totals?.bills)} bills · {fmtN(daily?.previousDay?.totals?.pieces)} pieces · avg <span title={fmtRsFull(daily?.previousDay?.totals?.avgTicket)}>{fmtRs(daily?.previousDay?.totals?.avgTicket)}</span></p>
                        <div style={{ marginTop: 'var(--space-3)' }}>
                            <CategoryMixBar cats={daily?.previousDay?.byCategory || []} height={10} />
                            <CategoryMixLegend cats={daily?.previousDay?.byCategory || []} />
                        </div>
                        <span className="sales-kpi-icon" aria-hidden><IconClock /></span>
                    </motion.article>
                </motion.div>

                <AsyncContentRegion
                    busy={busyDaily}
                    ready={!!daily}
                    minHeight={360}
                    skeleton={<CardGridSkeleton cards={5} />}
                >
                {daily && (
                    <motion.div
                        className="sales-daily-rows"
                        role="list"
                        initial="hidden"
                        animate="show"
                        variants={DAILY_LIST_VARIANTS}
                    >
                        {(daily.rows || []).map((r) => {
                            const key = r.key || r.code || r.name || `row-${r.branchId ?? ''}`;
                            return (
                                <SalesDailyShowroomRow
                                    key={key}
                                    row={r}
                                    isOpen={!!openShowrooms[key]}
                                    onToggle={() => toggleShowroom(key)}
                                    onOpenBranch={openBranchDetail}
                                />
                            );
                        })}
                        {!daily.rows?.length && <div className="empty">No showroom sales for this date.</div>}
                    </motion.div>
                )}
                </AsyncContentRegion>
            </section>

            {/* ═══════════════════════════════════════════════════════════ */}
            {/* 3.  DATE-WISE TREND — one row per date in picked from/to    */}
            {/* ═══════════════════════════════════════════════════════════ */}
            <section className="rise d3 panel" style={{ marginBottom: 'var(--section-gap)' }}>
                <div className="panel-head sales-trend-head">
                    <h3>Daily Cadence ({prettyDate(from)} to {prettyDate(to)})</h3>
                    {range && dailyTrendWithTotal.list.length > 0 && (
                        <article className="sales-trend-summary" aria-label="Date range total">
                            <div className="sales-trend-summary__top">
                                <div>
                                    <div className="sales-trend-summary__label">
                                        TOTAL ({dailyTrendWithTotal.list.length} {dailyTrendWithTotal.list.length === 1 ? 'DAY' : 'DAYS'})
                                    </div>
                                    <div className="sales-trend-summary__value" title={fmtRsFull(dailyTrendWithTotal.total.value)}>
                                        <AnimatedRupee value={dailyTrendWithTotal.total.value} />
                                    </div>
                                </div>
                                <div className="sales-trend-summary__stats">
                                    <span><strong>{fmtN(dailyTrendWithTotal.total.bills)}</strong> bills</span>
                                    <span><strong>{fmtN(dailyTrendWithTotal.total.pieces)}</strong> pcs</span>
                                    <span>avg <strong title={fmtRsFull(dailyTrendWithTotal.total.avgTicket)}>{fmtRs(dailyTrendWithTotal.total.avgTicket)}</strong></span>
                                </div>
                            </div>
                            <CategoryMixBar cats={dailyTrendWithTotal.total.byCategory || []} height={10} />
                            <CategoryMixLegend cats={dailyTrendWithTotal.total.byCategory || []} />
                        </article>
                    )}
                </div>

                {range && dailyTrendWithTotal.list.length > 0 && (
                    <SalesTrendLineChart data={dailyTrendWithTotal.list} />
                )}

                {range && dailyTrendWithTotal.list.length > 0 && (
                    <button
                        type="button"
                        className="sales-trend-toggle"
                        onClick={() => setShowDateBreakdown((s) => !s)}
                        aria-expanded={showDateBreakdown}
                        aria-controls="sales-trend-date-list"
                    >
                        <span className="sales-trend-toggle__label">
                            {showDateBreakdown ? 'Hide' : 'Show'} day-by-day breakdown
                            <em>{dailyTrendWithTotal.list.length} {dailyTrendWithTotal.list.length === 1 ? 'day' : 'days'}</em>
                        </span>
                        <span className="sales-trend-toggle__chev" aria-hidden>
                            <IconChevD size={14} />
                        </span>
                    </button>
                )}

                <AnimatePresence initial={false}>
                    {showDateBreakdown && range && dailyTrendWithTotal.list.length > 0 && (
                        <motion.div
                            id="sales-trend-date-list"
                            key="trend-date-list"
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
                                {dailyTrendWithTotal.list.map((dayRow) => (
                                    <SalesTrendDateRow
                                        key={dayRow.date}
                                        row={dayRow}
                                        isOpen={!!openDates[dayRow.date]}
                                        onToggle={() => toggleDate(dayRow.date)}
                                        detail={dateDetails[dayRow.date]}
                                        branchOpenMap={openTrendBranches}
                                        onToggleBranch={toggleTrendBranch}
                                        onOpenBranch={openBranchDetail}
                                    />
                                ))}
                            </motion.div>
                        </motion.div>
                    )}
                </AnimatePresence>

                {range && dailyTrendWithTotal.list.length === 0 && (
                    <div className="empty">No sales in this range.</div>
                )}
            </section>

            {/* ═══════════════════════════════════════════════════════════ */}
            {/* 4.  13-MONTH TREND — expandable per month + TOTAL footer    */}
            {/* ═══════════════════════════════════════════════════════════ */}
            <section className="rise d3 panel" style={{ marginBottom: 'var(--section-gap)' }}>
                <div className="panel-head sales-trend-head">
                    <h3>Monthly Cadence (13 months)</h3>
                    {range && trendWithTotal.list.length > 0 && (
                        <article className="sales-trend-summary" aria-label="13-month total">
                            <div className="sales-trend-summary__top">
                                <div>
                                    <div className="sales-trend-summary__label">
                                        TOTAL ({trendWithTotal.list.length} {trendWithTotal.list.length === 1 ? 'MONTH' : 'MONTHS'})
                                    </div>
                                    <div className="sales-trend-summary__value" title={fmtRsFull(trendWithTotal.total.value)}>
                                        <AnimatedRupee value={trendWithTotal.total.value} />
                                    </div>
                                </div>
                                <div className="sales-trend-summary__stats">
                                    <span><strong>{fmtN(trendWithTotal.total.bills)}</strong> bills</span>
                                    <span><strong>{fmtN(trendWithTotal.total.pieces)}</strong> pcs</span>
                                    <span>avg <strong title={fmtRsFull(trendWithTotal.total.avgTicket)}>{fmtRs(trendWithTotal.total.avgTicket)}</strong></span>
                                </div>
                            </div>
                            <CategoryMixBar cats={trendWithTotal.total.byCategory || []} height={10} />
                            <CategoryMixLegend cats={trendWithTotal.total.byCategory || []} />
                        </article>
                    )}
                </div>

                {range && trendWithTotal.list.length > 0 && (
                    <SalesTrendLineChart
                        data={trendWithTotal.list}
                        xKey="month"
                        xLabel={prettyMonth}
                        headTitle="Monthly trend"
                    />
                )}

                {range && trendWithTotal.list.length > 0 && (
                    <button
                        type="button"
                        className="sales-trend-toggle"
                        onClick={() => setShowMonthBreakdown((s) => !s)}
                        aria-expanded={showMonthBreakdown}
                        aria-controls="sales-trend-month-list"
                    >
                        <span className="sales-trend-toggle__label">
                            {showMonthBreakdown ? 'Hide' : 'Show'} month-by-month breakdown
                            <em>{trendWithTotal.list.length} {trendWithTotal.list.length === 1 ? 'month' : 'months'}</em>
                        </span>
                        <span className="sales-trend-toggle__chev" aria-hidden>
                            <IconChevD size={14} />
                        </span>
                    </button>
                )}

                <AnimatePresence initial={false}>
                    {showMonthBreakdown && range && trendWithTotal.list.length > 0 && (
                        <motion.div
                            id="sales-trend-month-list"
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
                                    <SalesMonthCadenceRow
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

                {range && trendWithTotal.list.length === 0 && (
                    <div className="empty">No monthly trend data.</div>
                )}
            </section>

            {/* ═══════════════════════════════════════════════════════════ */}
            {/* 5.  SHOWROOM × 13-month GRID (expandable with cat ratio)    */}
            {/* ═══════════════════════════════════════════════════════════ */}
            <section className="rise d3 panel" style={{ marginBottom: 'var(--section-gap)' }}>
                <div className="panel-head sales-trend-head">
                    <div className="sales-trend-head__row">
                        <h3>Showroom Cadence (last 13 months)</h3>
                        {allowExport && (
                            <AppButton
                                variant="secondary"
                                size="sm"
                                onClick={exportBranchesGrid}
                                icon={<IconDownload size={13}/>}
                            >
                                Download CSV
                            </AppButton>
                        )}
                    </div>
                    {grid && gridSummary && grid.rows?.length > 0 && (
                        <article className="sales-trend-summary" aria-label="Showroom 13-month total">
                            <div className="sales-trend-summary__top">
                                <div>
                                    <div className="sales-trend-summary__label">
                                        TOTAL · {grid.rows.length} {grid.rows.length === 1 ? 'SHOWROOM' : 'SHOWROOMS'} · 13 MONTHS
                                    </div>
                                    <div className="sales-trend-summary__value" title={fmtRsFull(gridSummary.value)}>
                                        <AnimatedRupee value={gridSummary.value} />
                                    </div>
                                </div>
                                <div className="sales-trend-summary__stats">
                                    <span><strong>{fmtN(gridSummary.bills)}</strong> bills</span>
                                    <span><strong>{fmtN(gridSummary.pieces)}</strong> pcs</span>
                                    <span>avg <strong title={fmtRsFull(gridSummary.avgTicket)}>{fmtRs(gridSummary.avgTicket)}</strong></span>
                                </div>
                            </div>
                            <CategoryMixBar cats={gridSummary.byCategory || []} height={10} />
                            <CategoryMixLegend cats={gridSummary.byCategory || []} />
                        </article>
                    )}
                </div>

                {busy && !grid && (
                    <CardGridSkeleton cards={6} />
                )}

                {grid && showroomCadenceChart.length > 0 && (
                    <SalesTrendLineChart
                        data={showroomCadenceChart}
                        xKey="month"
                        xLabel={prettyMonth}
                        headTitle="Network 13-month trend"
                    />
                )}

                {grid && grid.rows?.length > 0 && (
                    <button
                        type="button"
                        className="sales-trend-toggle"
                        onClick={() => setShowShowroomBreakdown((s) => !s)}
                        aria-expanded={showShowroomBreakdown}
                        aria-controls="sales-trend-showroom-list"
                    >
                        <span className="sales-trend-toggle__label">
                            {showShowroomBreakdown ? 'Hide' : 'Show'} showroom-by-showroom breakdown
                            <em>{grid.rows.length} {grid.rows.length === 1 ? 'showroom' : 'showrooms'}</em>
                        </span>
                        <span className="sales-trend-toggle__chev" aria-hidden>
                            <IconChevD size={14} />
                        </span>
                    </button>
                )}

                <AnimatePresence initial={false}>
                    {showShowroomBreakdown && grid && grid.rows?.length > 0 && (
                        <motion.div
                            id="sales-trend-showroom-list"
                            key="trend-showroom-list"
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
                                {grid.rows.map((r) => {
                                    const key = `${r.branchId ?? 0}::${r.code}`;
                                    return (
                                        <SalesShowroomCadenceRow
                                            key={key}
                                            row={r}
                                            isOpen={!!openBranches[key]}
                                            onToggle={() => toggleBranch(key)}
                                            onOpenBranch={openBranchDetail}
                                        />
                                    );
                                })}
                            </motion.div>
                        </motion.div>
                    )}
                </AnimatePresence>

                {grid && !grid.rows?.length && (
                    <div className="empty">No showroom data.</div>
                )}
            </section>

            {/* ═══════════════════════════════════════════════════════════ */}
            {/* 6.  RSO LEADERBOARD with category-mix bar                   */}
            {/* ═══════════════════════════════════════════════════════════ */}
            <section className="rise d3 panel" style={{ marginBottom: 'var(--section-gap)' }}>
                <div className="panel-head">
                    <h3>RSO Pulse</h3>
                </div>

                <div className="report-controls" style={{ marginBottom: 'var(--space-3)', alignItems: 'flex-end' }}>
                    <SalesSortControl value={rsSortBy} onChange={setRsSortBy} />
                    <div className="sales-toolbar-search">
                        <AppInput
                            placeholder="RSO name…"
                            value={rsQ}
                            onChange={setRsQ}
                            prefix={<IconSearch size={14}/>}
                            aria-label="Search RSO"
                        />
                    </div>
                    <AppButton
                        variant="ghost"
                        size="sm"
                        onClick={() => loadRs(rsPage)}
                        loading={busyRs}
                        icon={<IconRotate size={13}/>}
                    >
                        {busyRs ? 'Loading…' : 'Reload'}
                    </AppButton>
                    {allowExport && (
                        <AppButton
                            variant="secondary"
                            size="sm"
                            onClick={exportRsos}
                            loading={busyExport === 'rsos'}
                            icon={<IconDownload size={13}/>}
                        >
                            {busyExport === 'rsos' ? 'Exporting…' : 'Download CSV'}
                        </AppButton>
                    )}
                </div>

                {rs && (
                    <div className="result-meta" style={{ marginBottom: 'var(--space-2)' }}>
                        <span><strong>{fmtN(rs.total)}</strong> RSOs</span>
                        {rsDQ && <span>matching "{rsDQ}"</span>}
                        <span>Showing {rs.rows?.length || 0} on this page</span>
                    </div>
                )}

                <AsyncContentRegion
                    busy={busyRs}
                    ready={!!rs}
                    minHeight={400}
                    skeleton={<CardGridSkeleton cards={10} />}
                >
                    {rs && (rs.rows || []).length > 0 && (
                        <motion.div
                            className="sales-daily-rows"
                            role="list"
                            initial="hidden"
                            animate="show"
                            variants={DAILY_LIST_VARIANTS}
                        >
                            {(rs.rows || []).map((r, i) => (
                                <SalesRsoPulseRow
                                    key={r.key || `${r.name || '_'}-${i}`}
                                    row={r}
                                    isOpen={!!openRsos[r.key || `__${i}`]}
                                    onToggle={() => toggleRso(r.key || `__${i}`)}
                                    onOpenRso={openRsoDetail}
                                />
                            ))}
                        </motion.div>
                    )}

                    {rs && (!rs.rows || rs.rows.length === 0) && (
                        <div className="empty">No RSOs found.</div>
                    )}

                    {rs && rs.total > 0 && (
                        <div style={{ marginTop: 'var(--space-3)' }}>
                            <AppPagination
                                currentPage={rs.page}
                                totalPages={rs.pages}
                                totalItems={rs.total}
                                pageSize={rs.perPage}
                                onPageChange={handleRsPage}
                                onPageSizeChange={(v) => { setRsPage(1); setRsPerPage(v); }}
                            />
                        </div>
                    )}
                </AsyncContentRegion>
            </section>

        </div>
    );
};

export default SalesDashboard;
