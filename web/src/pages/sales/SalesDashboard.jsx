import { useEffect, useMemo, useState, Fragment } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { salesApi } from '../../api/sales.js';
import {
    IconCalendar, IconRotate, IconSearch, IconDownload, IconReports,
    IconExpand, IconClock,
} from '../../components/ui/Icons.jsx';
import { AppButton, AppInput, AppPagination } from '../../components/shared/index.js';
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

/* ─── Tiny presentational components ───────────────────────────────── */

/** Coloured growth pill — ▲ green / ▼ red / ▬ flat / — when no base.
 * `size` defaults to the label token (12.16px) so this never renders below
 * the WCAG body-text minimum. Callers can override with a different token
 * string or an explicit px number; mixing is intentional. */
const GrowthPill = ({ pct, size = 'var(--fs-label)' }) => {
    if (pct === null || pct === undefined) {
        return <span style={{ color: 'var(--text-muted)', fontSize: size }}>— no base</span>;
    }
    const n = Number(pct);
    if (!Number.isFinite(n) || n === 0) {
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
                                                    <span className="sales-month-mini-mix" aria-hidden>
                                                        {CAT_ORDER.map((slug) => {
                                                            const c = cats.find((x) => x.slug === slug);
                                                            if (!c || (c.value || 0) <= 0) return null;
                                                            const pct = Number(c.pct) || 0;
                                                            return (
                                                                <span
                                                                    key={slug}
                                                                    title={`${CAT_LABEL(slug)} ${pct.toFixed(1)}% - ${fmtRsFull(c.value)}`}
                                                                    style={{ '--sales-cat-color': CAT_COLOR(slug), '--sales-cat-pct': `${pct}%` }}
                                                                />
                                                            );
                                                        })}
                                                    </span>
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

    /* Date-wise trend per-row expansion: open flag + lazy-loaded
     * per-branch breakdown cache keyed by YYYY-MM-DD. */
    const [openDates, setOpenDates]       = useState({});
    const [dateDetails, setDateDetails]   = useState({});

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
        return { list, total: { ...tot, avgTicket } };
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
        return { list, total: { ...tot, avgTicket } };
    }, [range?.dailyTrend]);

    const gridMonths = useMemo(
        () => resolveGridMonths(grid?.months),
        [grid?.months],
    );

    /* ─── Toggles + navigation ─────────────────────────────────────────── */
    const toggleBranch = (key) =>
        setOpenBranches((s) => ({ ...s, [key]: !s[key] }));
    const toggleMonth = (m) =>
        setOpenMonths((s) => ({ ...s, [m]: !s[m] }));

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
     * cached per-date branch data is no longer relevant; reset both. */
    useEffect(() => {
        setOpenDates({});
        setDateDetails({});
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
                            <div className="kpi-grid sales-pulse-grid">
                                {/* THIS */}
                                <article className="kpi-card" style={{ borderTop: '3px solid var(--accent)' }}>
                                    <div className="label">{thisLabel} ({prettyDate(pulse?.thisMtd?.window?.from)} to {prettyDate(pulse?.thisMtd?.window?.to)})</div>
                                    <div className="value" title={fmtRsFull(pulse?.thisMtd?.totals?.value)}>
                                        {fmtRs(pulse?.thisMtd?.totals?.value)}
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
                                </article>

                                {/* LAST MONTH */}
                                <article className="kpi-card" style={growthKpiStyle(pulse?.growth?.mom?.value)}>
                                    <div className="label">{lmLabel} ({prettyDate(pulse?.lmMtd?.window?.from)} to {prettyDate(pulse?.lmMtd?.window?.to)})</div>
                                    <div className="value" title={fmtRsFull(pulse?.lmMtd?.totals?.value)}>
                                        {fmtRs(pulse?.lmMtd?.totals?.value)}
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
                                </article>

                                {/* LAST YEAR */}
                                <article className="kpi-card" style={growthKpiStyle(pulse?.growth?.yoy?.value)}>
                                    <div className="label">{lyLabel} ({prettyDate(pulse?.lyMtd?.window?.from)} to {prettyDate(pulse?.lyMtd?.window?.to)})</div>
                                    <div className="value" title={fmtRsFull(pulse?.lyMtd?.totals?.value)}>
                                        {fmtRs(pulse?.lyMtd?.totals?.value)}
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
                                </article>
                            </div>

                {/* Per-category MoM + YoY growth strip */}
                <div className="panel" style={{ marginTop: 'var(--space-3)', padding: 'var(--card-pad-sm)' }}>
                    <div style={{ fontSize: 'var(--fs-label)', color: 'var(--text-muted)', textTransform: 'uppercase',
                                  letterSpacing: 'var(--ls-label)', marginBottom: 'var(--space-3)', fontWeight: 600 }}>
                        Category-level growth ({isRange ? 'range value' : 'MTD value'})
                    </div>
                    <div style={{
                        display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                        gap: 10,
                    }}>
                        {CAT_ORDER.map((slug) => {
                            const t = pulse?.thisMtd?.byCategory?.find((c) => c.slug === slug);
                            const mom = pulse?.growth?.mom?.byCategory?.find((c) => c.slug === slug)?.pct;
                            const yoy = pulse?.growth?.yoy?.byCategory?.find((c) => c.slug === slug)?.pct;
                            const share = Number(t?.pct || 0);
                            return (
                                <div key={slug} style={{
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
                                        {fmtRs(t?.value)}
                                    </div>
                                    <div style={{ display: 'flex', gap: 14, fontSize: 11 }}>
                                        <span style={{ color: 'var(--text-muted)' }}>MoM: <GrowthPill pct={mom} /></span>
                                        <span style={{ color: 'var(--text-muted)' }}>YoY: <GrowthPill pct={yoy} /></span>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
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

            {/* ═══════════════════════════════════════════════════════════ */}
            {/* 2.  YESTERDAY + TODAY snapshot with main-cat ratio          */}
            {/* ═══════════════════════════════════════════════════════════ */}
            <SectionHeader>Daily Showroom Mix ({prettyDate(daily?.date || dailyDate)} vs {prettyDate(daily?.compareDate || prevDateYMD(dailyDate))})</SectionHeader>
            <section id="daily-showroom-mix" className="rise d2 panel sales-daily-mix-panel" style={{ marginBottom: 'var(--space-6)' }}>
                <div className="panel-head sales-daily-head">
                    <div>
                        <h3>Showroom Mix</h3>
                        <p>Selected day vs previous day, with category split per showroom.</p>
                    </div>
                    <div className="sales-range-controls sales-inline-date-controls">
                        <SalesDateField label="Date" value={dailyDate} onChange={setDailyDate} />
                        <AppButton
                            variant="ghost"
                            size="sm"
                            onClick={() => loadDaily(dailyDate)}
                            loading={busyDaily}
                            icon={<IconRotate size={13}/>}
                            aria-label="Refresh daily showroom mix"
                        >
                            {busyDaily ? 'Loading…' : 'Refresh'}
                        </AppButton>
                    </div>
                </div>

                <div className="sales-day-grid sales-daily-summary">
                    <article className="kpi-card">
                        <div className="label">{prettyDate(daily?.date || dailyDate)} total</div>
                        <div className="value" title={fmtRsFull(daily?.selectedDay?.totals?.value)}>
                            {fmtRs(daily?.selectedDay?.totals?.value)}
                        </div>
                        <p className="hint">{fmtN(daily?.selectedDay?.totals?.bills)} bills · {fmtN(daily?.selectedDay?.totals?.pieces)} pieces · avg <span title={fmtRsFull(daily?.selectedDay?.totals?.avgTicket)}>{fmtRs(daily?.selectedDay?.totals?.avgTicket)}</span></p>
                        <div style={{ marginTop: 'var(--space-3)' }}>
                            <CategoryMixBar cats={daily?.selectedDay?.byCategory || []} height={10} />
                            <CategoryMixLegend cats={daily?.selectedDay?.byCategory || []} />
                        </div>
                        <span className="sales-kpi-icon" aria-hidden><IconCalendar /></span>
                    </article>
                    <article className="kpi-card">
                        <div className="label">{prettyDate(daily?.compareDate || prevDateYMD(dailyDate))} total</div>
                        <div className="value" title={fmtRsFull(daily?.previousDay?.totals?.value)}>
                            {fmtRs(daily?.previousDay?.totals?.value)}
                        </div>
                        <p className="hint">{fmtN(daily?.previousDay?.totals?.bills)} bills · {fmtN(daily?.previousDay?.totals?.pieces)} pieces · avg <span title={fmtRsFull(daily?.previousDay?.totals?.avgTicket)}>{fmtRs(daily?.previousDay?.totals?.avgTicket)}</span></p>
                        <div style={{ marginTop: 'var(--space-3)' }}>
                            <CategoryMixBar cats={daily?.previousDay?.byCategory || []} height={10} />
                            <CategoryMixLegend cats={daily?.previousDay?.byCategory || []} />
                        </div>
                        <span className="sales-kpi-icon" aria-hidden><IconClock /></span>
                    </article>
                </div>

                <AsyncContentRegion
                    busy={busyDaily}
                    ready={!!daily}
                    minHeight={360}
                    skeleton={<CardGridSkeleton cards={5} />}
                >
                {daily && (
                    <>
                        <div className="sales-daily-cards">
                            {(daily.rows || []).map((r) => (
                                <article className="sales-daily-card" key={r.key || r.code || r.name || `row-${r.branchId ?? ''}`}>
                                    <div className="sales-daily-card-top">
                                        <button type="button" onClick={() => openBranchDetail(r.code)}>
                                            {r.code || r.name}
                                        </button>
                                        <GrowthPill pct={r.growth} size={12} />
                                    </div>
                                    <div className="sales-daily-card-value">
                                        <span title={fmtRsFull(r.value)}>{fmtRs(r.value)}</span>
                                        <small>Prev {fmtRs(r.previous?.value)}</small>
                                    </div>
                                    <CategoryMixBar cats={r.byCategory || []} height={10} />
                                    <div className="sales-daily-cat-grid">
                                        {CAT_ORDER.map((slug) => {
                                            const c = catMetric(r.byCategory || [], slug);
                                            return (
                                                <div key={slug}>
                                                    <span style={{ color: CAT_COLOR(slug) }}>{CAT_LABEL(slug)}</span>
                                                    <strong>{Number(c.pct || 0).toFixed(1)}%</strong>
                                                    <small title={fmtRsFull(c.value)}>{fmtRs(c.value)}</small>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </article>
                            ))}
                            {!daily.rows?.length && <div className="empty">No showroom sales for this date.</div>}
                        </div>

                        <div className="table-wrap sales-daily-table-wrap">
                            <table className="data-table sales-daily-table">
                                <thead>
                                    <tr>
                                        <th>Showroom</th>
                                        <th className="num">{prettyDate(daily.date)}</th>
                                        <th className="num">{prettyDate(daily.compareDate)}</th>
                                        <th className="num">Growth</th>
                                        {CAT_ORDER.map((slug) => <th key={slug} className="num">{CAT_LABEL(slug)}</th>)}
                                        <th>Ratio</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {(daily.rows || []).map((r) => (
                                        <tr key={r.key || r.code || r.name || `row-${r.branchId ?? ''}`}>
                                            <td>
                                                <button type="button" className="sales-link-cell" onClick={() => openBranchDetail(r.code)}>
                                                    {r.name}
                                                </button>
                                            </td>
                                            <td className="num" title={fmtRsFull(r.value)}>{fmtRs(r.value)}</td>
                                            <td className="num" title={fmtRsFull(r.previous?.value)}>{fmtRs(r.previous?.value)}</td>
                                            <td className="num"><GrowthPill pct={r.growth} /></td>
                                            {CAT_ORDER.map((slug) => {
                                                const c = catMetric(r.byCategory || [], slug);
                                                return (
                                                    <td key={slug} className="num" title={fmtRsFull(c.value)}>
                                                        {Number(c.pct || 0).toFixed(1)}%
                                                    </td>
                                                );
                                            })}
                                            <td><CategoryMixBar cats={r.byCategory || []} height={8} /></td>
                                        </tr>
                                    ))}
                                    {!daily.rows?.length && (
                                        <tr><td colSpan={9} className="empty">No showroom sales for this date.</td></tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </>
                )}
                </AsyncContentRegion>
            </section>

            {/* ═══════════════════════════════════════════════════════════ */}
            {/* 3.  DATE-WISE TREND — one row per date in picked from/to    */}
            {/* ═══════════════════════════════════════════════════════════ */}
            <section className="rise d3 panel" style={{ marginBottom: 'var(--section-gap)' }}>
                <div className="panel-head">
                    <h3>Date-wise Trend ({prettyDate(from)} to {prettyDate(to)})</h3>
                    <p>One row per date in the picked range. Newest first. Re-runs when the From / To picker changes.</p>
                </div>
                {range && (
                    <SalesTrendMatrix
                        rows={dailyTrendWithTotal.list}
                        getKey={(row) => row.date}
                        titleFor={(row) => prettyDate(row.date)}
                        valueFor={(row) => row.value}
                        valueLabelFor={(row) => fmtRs(row.value)}
                        scaleLabelFor={(value) => fmtRs(value)}
                        metaFor={(row) => `${fmtN(row.pieces)} pcs · ${fmtN(row.bills)} bills`}
                        noteFor={(row) => `avg ${fmtRs(row.avgTicket)}`}
                        isActive={(row) => !!openDates[row.date]}
                        onSelect={(row) => toggleDate(row.date)}
                        emptyLabel="No sales in this range."
                        limit={dailyTrendWithTotal.list.length}
                    />
                )}
                {range && (
                    <SalesDateBreakdownCards
                        dates={dailyTrendWithTotal.list}
                        openDates={openDates}
                        dateDetails={dateDetails}
                        onOpenBranch={openBranchDetail}
                    />
                )}
                <div
                    className={[
                        'table-wrap',
                        'sales-panel-table',
                        'is-cardified',
                        busy && !range ? 'is-loading-shell' : '',
                        busy && range ? 'is-busy' : '',
                    ].filter(Boolean).join(' ')}
                    style={busy && !range ? { minHeight: 320 } : undefined}
                    aria-busy={busy || undefined}
                >
                    {busy && !range && (
                        <TableSkeleton
                            columns={['Date', 'Pieces', 'Bills', 'Sale value', 'Avg ticket']}
                            rows={8}
                            className="data-table sales-trend-table"
                        />
                    )}
                    {range && (
                    <table className="data-table sales-trend-table">
                        <thead>
                            <tr>
                                <th>Date</th>
                                <th className="num">Pieces</th>
                                <th className="num">Bills</th>
                                <th className="num">Sale value</th>
                                <th className="num">Avg ticket</th>
                            </tr>
                        </thead>
                        <tbody>
                            {dailyTrendWithTotal.list.map((d) => {
                                const isOpen  = !!openDates[d.date];
                                const detail  = dateDetails[d.date];
                                const dayTot  = Number(d.value) || 0;
                                return (
                                    <Fragment key={d.date}>
                                        <tr style={{ cursor: 'pointer' }}
                                            onClick={() => toggleDate(d.date)}
                                            title={isOpen ? 'Hide showroom breakdown' : 'Show showroom breakdown'}>
                                            <td>
                                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, color: 'var(--accent)' }}>
                                                    <IconExpand open={isOpen} />
                                                    <strong style={{ color: 'var(--text)' }}>{prettyDate(d.date)}</strong>
                                                </span>
                                            </td>
                                            <td className="num">{fmtN(d.pieces)}</td>
                                            <td className="num">{fmtN(d.bills)}</td>
                                            <td className="num" title={fmtRsFull(d.value)}>{fmtRs(d.value)}</td>
                                            <td className="num" title={fmtRsFull(d.avgTicket)}>{fmtRs(d.avgTicket)}</td>
                                        </tr>
                                        {isOpen && (
                                            <tr style={{ background: 'var(--bg-soft)' }}>
                                                <td colSpan={5}>
                                                    <div style={{ padding: 'var(--space-2) var(--space-2) var(--space-3)' }}>
                                                        <div style={{ fontSize: 'var(--fs-label)', color: 'var(--text-muted)',
                                                                       textTransform: 'uppercase', letterSpacing: 'var(--ls-label)',
                                                                       marginBottom: 8, fontWeight: 600 }}>
                                                            {prettyDate(d.date)} — showroom breakdown
                                                        </div>
                                                        {detail?.busy ? (
                                                            <div style={{ padding: 'var(--space-2) var(--space-1)', fontSize: 'var(--fs-label)', color: 'var(--text-muted)' }}>
                                                                Loading showroom breakdown…
                                                            </div>
                                                        ) : detail?.branches?.length ? (
                                                            <div className="table-wrap" style={{ overflowX: 'auto', maxWidth: '100%' }}>
                                                                <table className="data-table" style={{ background: 'var(--bg-soft)' }}>
                                                                <thead>
                                                                    <tr>
                                                                        <th>Showroom</th>
                                                                        <th className="num">Bills</th>
                                                                        <th className="num">Pieces</th>
                                                                        <th className="num">Sale value</th>
                                                                        <th className="num">Share</th>
                                                                        <th className="num">Avg ticket</th>
                                                                        <th style={{ minWidth: 220 }}>Master-cat mix</th>
                                                                    </tr>
                                                                </thead>
                                                                <tbody>
                                                                    {detail.branches.map((b) => {
                                                                        const v   = Number(b.value) || 0;
                                                                        const pct = dayTot > 0 ? (v / dayTot) * 100 : 0;
                                                                        const code = b.key || b.code || b.name;
                                                                        /* Build "GP 65.2% · Dia 28.4% · Oth 6.4%" — skip 0% cats. */
                                                                        const SHORT = { 'gold-plain': 'GP', 'diamond-jewellery': 'Dia', 'pjws': 'PJWS', 'others': 'Oth' };
                                                                        const chips = CAT_ORDER.map((slug) => {
                                                                            const c = catMetric(b.byCategory || [], slug);
                                                                            if (!(c.value > 0)) return null;
                                                                            return { slug, label: SHORT[slug] || slug, pct: Number(c.pct || 0) };
                                                                        }).filter(Boolean);
                                                                        return (
                                                                            <tr key={`${d.date}-${code}`}
                                                                                onClick={(e) => { e.stopPropagation(); openBranchDetail(code); }}
                                                                                style={{ cursor: code && code !== '—' ? 'pointer' : 'default' }}
                                                                                title={code && code !== '—' ? 'Open showroom profile' : ''}>
                                                                                <td>
                                                                                    <strong style={{ color: code && code !== '—' ? 'var(--accent)' : 'inherit' }}>{code}</strong>
                                                                                    {b.name && b.name !== code && (
                                                                                        <span style={{ color: 'var(--text-muted)', marginLeft: 6 }}>— {b.name}</span>
                                                                                    )}
                                                                                </td>
                                                                                <td className="num">{fmtN(b.bills)}</td>
                                                                                <td className="num">{fmtN(b.pieces)}</td>
                                                                                <td className="num" title={fmtRsFull(v)}>{fmtRs(v)}</td>
                                                                                <td className="num">{pct.toFixed(1)}%</td>
                                                                                <td className="num" title={fmtRsFull(b.avgTicket)}>{fmtRs(b.avgTicket)}</td>
                                                                                <td>
                                                                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 200 }}>
                                                                                        <CategoryMixBar cats={b.byCategory || []} height={8} />
                                                                                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 10px', fontSize: 'var(--fs-label)', lineHeight: 1.3 }}>
                                                                                            {chips.length === 0 && (
                                                                                                <span style={{ color: 'var(--text-muted)' }}>—</span>
                                                                                            )}
                                                                                            {chips.map((c) => (
                                                                                                <span key={c.slug} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                                                                                    <span style={{ width: 7, height: 7, borderRadius: 'var(--radius-dot)', background: CAT_COLOR(c.slug) }} />
                                                                                                    <strong>{c.label}</strong>
                                                                                                    <span style={{ color: 'var(--text-muted)' }}>{c.pct.toFixed(1)}%</span>
                                                                                                </span>
                                                                                            ))}
                                                                                        </div>
                                                                                    </div>
                                                                                </td>
                                                                            </tr>
                                                                        );
                                                                    })}
                                                                </tbody>
                                                                </table>
                                                            </div>
                                                        ) : (
                                                            <div style={{ padding: 'var(--space-2) var(--space-1)', fontSize: 'var(--fs-label)', color: 'var(--text-muted)' }}>
                                                                {detail?.error ? 'Could not load breakdown.' : 'No showroom data for this date.'}
                                                            </div>
                                                        )}
                                                    </div>
                                                </td>
                                            </tr>
                                        )}
                                    </Fragment>
                                );
                            })}
                            {!dailyTrendWithTotal.list.length && (
                                <tr><td colSpan={5} className="empty">No sales in this range.</td></tr>
                            )}
                        </tbody>
                        {dailyTrendWithTotal.list.length > 0 && (
                            <tfoot>
                                <tr style={{ background: 'var(--bg-deep)', fontWeight: 700 }}>
                                    <td><strong>TOTAL ({dailyTrendWithTotal.list.length} days)</strong></td>
                                    <td className="num">{fmtN(dailyTrendWithTotal.total.pieces)}</td>
                                    <td className="num">{fmtN(dailyTrendWithTotal.total.bills)}</td>
                                    <td className="num" title={fmtRsFull(dailyTrendWithTotal.total.value)}>{fmtRs(dailyTrendWithTotal.total.value)}</td>
                                    <td className="num" title={fmtRsFull(dailyTrendWithTotal.total.avgTicket)}>{fmtRs(dailyTrendWithTotal.total.avgTicket)}</td>
                                </tr>
                            </tfoot>
                        )}
                    </table>
                    )}
                </div>
            </section>

            {/* ═══════════════════════════════════════════════════════════ */}
            {/* 4.  13-MONTH TREND — expandable per month + TOTAL footer    */}
            {/* ═══════════════════════════════════════════════════════════ */}
            <section className="rise d3 panel" style={{ marginBottom: 'var(--section-gap)' }}>
                <div className="panel-head">
                    <h3>Monthly Trend (13 months)</h3>
                    <p>Click a month for main-category mix + showroom breakdown. Rolled-up total at the bottom.</p>
                </div>
                {range && (
                    <SalesTrendMatrix
                        rows={trendWithTotal.list}
                        getKey={(row) => row.month}
                        titleFor={(row) => prettyMonth(row.month)}
                        valueFor={(row) => row.value}
                        valueLabelFor={(row) => fmtRs(row.value)}
                        scaleLabelFor={(value) => fmtRs(value)}
                        metaFor={(row) => `${fmtN(row.pieces)} pcs · ${fmtN(row.bills)} bills`}
                        noteFor={(row) => `avg ${fmtRs(row.avgTicket)}`}
                        isActive={(row) => !!openMonths[row.month]}
                        onSelect={(row) => toggleMonth(row.month)}
                        emptyLabel="No monthly trend data."
                    />
                )}
                {range && (
                    <SalesMonthBreakdownPanels
                        rows={trendWithTotal.list}
                        openMonths={openMonths}
                        grid={grid}
                        onOpenBranch={openBranchDetail}
                    />
                )}
                <div
                    className={[
                        'table-wrap',
                        'sales-panel-table',
                        'is-cardified',
                        busy && !range ? 'is-loading-shell' : '',
                        busy && range ? 'is-busy' : '',
                    ].filter(Boolean).join(' ')}
                    style={busy && !range ? { minHeight: 360 } : undefined}
                    aria-busy={busy || undefined}
                >
                    {busy && !range && (
                        <TableSkeleton
                            columns={['Month', 'Pieces', 'Bills', 'Sale value', 'Avg ticket']}
                            rows={10}
                            className="data-table sales-trend-table"
                        />
                    )}
                    {range && (
                    <table className="data-table sales-trend-table">
                        <thead>
                            <tr>
                                <th>Month</th>
                                <th className="num">Pieces</th>
                                <th className="num">Bills</th>
                                <th className="num">Sale value</th>
                                <th className="num">Avg ticket</th>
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
                                            <td className="num" title={fmtRsFull(t.avgTicket)}>{fmtRs(t.avgTicket)}</td>
                                        </tr>
                                        {open && (
                                            <tr style={{ background: 'var(--bg-soft)' }}>
                                                <td colSpan={5}>
                                                    <div style={{ padding: 'var(--space-2) var(--space-2) var(--space-3)' }}>
                                                        <div style={{ fontSize: 'var(--fs-label)', color: 'var(--text-muted)',
                                                                       textTransform: 'uppercase', letterSpacing: 'var(--ls-label)',
                                                                       marginBottom: 8, fontWeight: 600 }}>
                                                            {prettyMonth(t.month)} — breakdown
                                                        </div>
                                                        <SalesMonthTrendExpand
                                                            month={t.month}
                                                            grid={grid}
                                                            monthTotal={t.value}
                                                            onOpenBranch={openBranchDetail}
                                                            categoryMixBar={<CategoryMixBar cats={t.byCategory || []} height={8} />}
                                                            categoryMixLegend={<CategoryMixLegend cats={t.byCategory || []} />}
                                                        />
                                                    </div>
                                                </td>
                                            </tr>
                                        )}
                                    </Fragment>
                                );
                            })}
                            {!trendWithTotal.list.length && (
                                <tr><td colSpan={5} className="empty">No data.</td></tr>
                            )}
                        </tbody>
                        {trendWithTotal.list.length > 0 && (
                            <tfoot>
                                <tr style={{ background: 'var(--bg-deep)', fontWeight: 700 }}>
                                    <td><strong>TOTAL (13 months)</strong></td>
                                    <td className="num">{fmtN(trendWithTotal.total.pieces)}</td>
                                    <td className="num">{fmtN(trendWithTotal.total.bills)}</td>
                                    <td className="num" title={fmtRsFull(trendWithTotal.total.value)}>{fmtRs(trendWithTotal.total.value)}</td>
                                    <td className="num" title={fmtRsFull(trendWithTotal.total.avgTicket)}>{fmtRs(trendWithTotal.total.avgTicket)}</td>
                                </tr>
                            </tfoot>
                        )}
                    </table>
                    )}
                </div>
            </section>

            {/* ═══════════════════════════════════════════════════════════ */}
            {/* 5.  SHOWROOM × 13-month GRID (expandable with cat ratio)    */}
            {/* ═══════════════════════════════════════════════════════════ */}
            <section className="rise d3 panel" style={{ marginBottom: 'var(--section-gap)' }}>
                <div className="panel-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <div>
                        <h3>Showroom Trend (last 13 months)</h3>
                        <p>Newest month first. Click any showroom card to open the 13-month detail.</p>
                    </div>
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
                <SalesShowroomTrendCards
                    grid={grid}
                    months={gridMonths}
                    openBranches={openBranches}
                    onToggle={toggleBranch}
                />
                <div
                    className={[
                        'table-wrap',
                        'sales-panel-table',
                        'is-cardified',
                        busy && !grid ? 'is-loading-shell' : '',
                        busy && grid ? 'is-busy' : '',
                    ].filter(Boolean).join(' ')}
                    style={busy && !grid ? { minHeight: 320 } : undefined}
                    aria-busy={busy || undefined}
                >
                    {busy && !grid && (
                        <TableSkeleton
                            columns={['Showroom', ...gridMonths.map((m) => prettyMonth(m)), '13-mo total']}
                            rows={6}
                            className="data-table sales-trend-table sales-wide-table sales-grid-table"
                        />
                    )}
                    {grid && (
                    <table className="data-table sales-trend-table sales-wide-table sales-grid-table">
                        <SalesGridColGroup months={gridMonths} />
                        <thead>
                            <tr>
                                <th>Showroom</th>
                                {gridMonths.map((m) => (
                                    <th key={m} className="num" title={m}>{prettyMonth(m)}</th>
                                ))}
                                <th className="num sales-grid-total-col">13-mo total</th>
                            </tr>
                        </thead>
                        <tbody>
                            {(grid?.rows || []).map((r, i) => {
                                const key  = `${r.branchId ?? 0}::${r.code}`;
                                const open = !!openBranches[key];
                                const clickable = r.code && r.code !== '—';
                                return (
                                    <Fragment key={key}>
                                        <tr>
                                            <td>
                                                <span className="sales-grid-showroom-cell">
                                                    <span
                                                        className="sales-grid-chev"
                                                        role="button"
                                                        tabIndex={0}
                                                        onClick={(e) => { e.stopPropagation(); toggleBranch(key); }}
                                                        onKeyDown={(e) => {
                                                            if (e.key === 'Enter' || e.key === ' ') {
                                                                e.preventDefault();
                                                                toggleBranch(key);
                                                            }
                                                        }}
                                                        title="Toggle category mix"
                                                        aria-expanded={open}
                                                        style={{ color: 'var(--accent)' }}
                                                    >
                                                        <IconExpand open={open} />
                                                    </span>
                                                    <span
                                                        className="sales-grid-label"
                                                        onClick={() => clickable && openBranchDetail(r.code)}
                                                        style={{ cursor: clickable ? 'pointer' : 'default' }}
                                                        title={clickable ? 'Open showroom profile' : ''}
                                                    >
                                                        <strong style={{ color: clickable ? 'var(--accent)' : 'inherit' }}>{r.code}</strong>
                                                        {r.name && <span style={{ color: 'var(--text-muted)', marginLeft: 6 }}>— {r.name}</span>}
                                                    </span>
                                                </span>
                                            </td>
                                            {r.monthly.map((m) => (
                                                <td key={m.month} className="num"
                                                    title={`${m.month} · ${fmtRsFull(m.value)}`}>
                                                    {m.value > 0 ? fmtRs(m.value) : '—'}
                                                </td>
                                            ))}
                                            <td className="num sales-grid-total-col"
                                                title={fmtRsFull(r.total.value)}>
                                                {fmtRs(r.total.value)}
                                            </td>
                                        </tr>
                                        {open && (
                                            <tr className="sales-grid-expand" style={{ background: 'var(--bg-soft)' }}>
                                                <td colSpan={gridMonths.length + 2}>
                                                    <div style={{ padding: 'var(--space-2) var(--space-2) var(--space-3)' }}>
                                                        <SalesShowroomTrendExpand
                                                            from={from}
                                                            to={to}
                                                            categoryMixBar={<CategoryMixBar cats={r.byCategory || []} height={12} />}
                                                            categoryMixLegend={<CategoryMixLegend cats={r.byCategory || []} />}
                                                        />
                                                    </div>
                                                </td>
                                            </tr>
                                        )}
                                    </Fragment>
                                );
                            })}
                            {!grid?.rows?.length && (
                                <tr className="sales-grid-empty">
                                    <td colSpan={gridMonths.length + 2} className="empty">No showroom data.</td>
                                </tr>
                            )}
                        </tbody>
                        {grid?.monthlyTotals?.length > 0 && (
                            <tfoot>
                                <tr style={{ background: 'var(--bg-deep)', fontWeight: 700 }}>
                                    <td><strong>TOTAL</strong></td>
                                    {grid.monthlyTotals.map((m) => (
                                        <td key={m.month} className="num" title={fmtRsFull(m.value)}>{fmtRs(m.value)}</td>
                                    ))}
                                    <td className="num sales-grid-total-col" title={fmtRsFull(grid.grandTotal.value)}>{fmtRs(grid.grandTotal.value)}</td>
                                </tr>
                            </tfoot>
                        )}
                    </table>
                    )}
                </div>
            </section>

            {/* ═══════════════════════════════════════════════════════════ */}
            {/* 6.  RSO LEADERBOARD with category-mix bar                   */}
            {/* ═══════════════════════════════════════════════════════════ */}
            <section className="rise d3 panel" style={{ marginBottom: 'var(--section-gap)' }}>
                <div className="panel-head">
                    <h3>RSO Performance — with category mix</h3>
                    <p>Who sold how much in the selected range. Each row shows their gold / diamond / pjws / others split.</p>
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
<AsyncTableRegion
                    busy={busyRs}
                    ready={!!rs}
                    skeletonColumns={['RSO', 'Showroom (now)', 'Pieces', 'Bills', 'Sale value', 'Share', 'Avg ticket', 'Category mix']}
                    skeletonRows={10}
                    tableClassName="data-table sales-rso-table"
                    meta={rs ? (
                        <div className="result-meta" style={{ marginBottom: 8 }}>
                            <span><strong>{fmtN(rs.total)}</strong> RSOs</span>
                            {rsDQ && <span>matching "{rsDQ}"</span>}
                            <span>Showing {rs.rows.length} on this page</span>
                        </div>
                    ) : null}
                    footer={rs && rs.total > 0 ? (
                        <AppPagination
                            currentPage={rs.page}
                            totalPages={rs.pages}
                            totalItems={rs.total}
                            pageSize={rs.perPage}
                            onPageChange={handleRsPage}
                            onPageSizeChange={(v) => { setRsPage(1); setRsPerPage(v); }}
                        />
                    ) : null}
                    renderTable={() => (
                        <>
                            <SalesRsoCardList
                                rows={rs.rows || []}
                                onOpenRso={openRsoDetail}
                            />
                            <div className="sales-legacy-table-hidden" aria-hidden="true">
                        <table className="data-table sales-rso-table">
                            <thead>
                                <tr>
                                    <th>RSO</th>
                                    <th>Showroom (now)</th>
                                    <th className="num">Pieces</th>
                                    <th className="num">Bills</th>
                                    <th className="num">Sale value</th>
                                    <th className="num">Share</th>
                                    <th className="num">Avg ticket</th>
                                    <th style={{ minWidth: 220 }}>Category mix</th>
                                </tr>
                            </thead>
                            <tbody>
                                {(rs.rows || []).map((r, i) => {
                                    const clickable = r.name && r.name !== '(UNASSIGNED)';
                                    return (
                                        <tr key={`${r.name || '_'}-${i}`}
                                            onClick={() => clickable && openRsoDetail(r.name)}
                                            style={{ cursor: clickable ? 'pointer' : 'default' }}
                                            title={clickable ? 'Click for 13-month profile' : ''}>
                                            <td><strong style={{ color: clickable ? 'var(--accent)' : 'inherit' }}>{r.name}</strong></td>
                                            <td>
                                                {r.currentBranch ? (
                                                    <span title={r.currentBranch.name || r.currentBranch.code}
                                                          style={{
                                                              display: 'inline-block', padding: 'var(--space-1) var(--space-2)',
                                                              background: 'var(--bg-deep)', borderRadius: 'var(--radius-xs)',
                                                              fontSize: 'var(--fs-label)', fontWeight: 600,
                                                          }}>{r.currentBranch.code}</span>
                                                ) : <span style={{ color: 'var(--text-muted)' }}>—</span>}
                                            </td>
                                            <td className="num">{fmtN(r.pieces)}</td>
                                            <td className="num">{fmtN(r.bills)}</td>
                                            <td className="num" title={fmtRsFull(r.value)}>{fmtRs(r.value)}</td>
                                            <td className="num">{Number(r.pct || 0).toFixed(1)}%</td>
                                            <td className="num" title={fmtRsFull(r.avgTicket)}>{fmtRs(r.avgTicket)}</td>
                                            <td>
                                                <CategoryMixBar cats={r.byCategory || []} height={8} />
                                                <CategoryMixLegend cats={r.byCategory || []} compact />
                                            </td>
                                        </tr>
                                    );
                                })}
                                {(!rs.rows || rs.rows.length === 0) && (
                                    <tr><td colSpan={8} className="empty">No RSOs found.</td></tr>
                                )}
                            </tbody>
                        </table>
                            </div>
                        </>
                    )}
                />
            </section>

        </div>
    );
};

export default SalesDashboard;
