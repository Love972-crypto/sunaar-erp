/* CRM-local shared pieces — thin wrappers over the MASTER components
 * (KpiCard / SectionCard / AppPagination / BrandLoader / AppSearchBar) plus the
 * small grid-table fragments every CRM page shares.
 *
 * Rules honoured here (docs/design-system/RULEBOOK.md):
 *   • CrmKpiCard = thin KpiCard wrapper (no fork).
 *   • RSO = emp-code chip (sky→indigo) + clean name, via utils/rso.js.
 *   • Locked tones only — no gold/heritage vars.
 *   • Toolbar = shared AppFilterBar (inline desktop / mobile drawer).
 * Styles: styles/crm-pages.css (.crx) + global .sov-* (sales-overview.css).
 */

import { useState } from 'react';

import {
    AppDropdown, AppPagination, BrandLoader, KpiCard, AppButton, AppFilterBar, SectionCard, AppSearchBar,
} from '../../../components/shared/index.js';
import { useClientPager } from '../../../components/shared/useClientPager.js';
import { IconRefresh, IconChevD } from '../../../components/ui/Icons.jsx';
import { compactRs, compactRsLoss, fullRs, fullN, prettyDate } from '../../../utils/numberFormat.js';
import { rsoDisplay } from '../../../utils/rso.js';
import { AppDatePicker } from '../../../components/shared/AppDatePicker.jsx';

/* ─── Dates / presets (same vocabulary as Sales Overview) ───────────── */

export const todayYMD = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export const firstOfMonthYMD = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
};

const ymd = (d) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const lastMonthRange = () => {
    const d = new Date(); d.setDate(1); d.setDate(0);          // last day of prev month
    const to = ymd(d); d.setDate(1);
    return { from: ymd(d), to };
};

const fyStart = () => {
    const d = new Date();
    const fy = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
    return `${fy}-04-01`;
};

export const PRESETS = [
    { key: 'today', label: 'Today',      range: () => ({ from: todayYMD(), to: todayYMD() }) },
    { key: 'mtd',   label: 'This Month', range: () => ({ from: firstOfMonthYMD(), to: todayYMD() }) },
    { key: 'lm',    label: 'Last Month', range: lastMonthRange },
    { key: 'fy',    label: 'This FY',    range: () => ({ from: fyStart(), to: todayYMD() }) },
];

export const presetFor = (from, to) =>
    PRESETS.find((p) => { const r = p.range(); return r.from === from && r.to === to; })?.key || 'custom';

/* ─── Formatters (numberFormat.js is the single source) ─────────────── */

export const fmtN      = (value) => fullN(value, 0);
export const fmtRs     = (value) => compactRs(value);
export const fmtRsFull = (value) => fullRs(value);
export const fmtRsLoss = (value) => compactRsLoss(value);
export const formatDate = prettyDate;

export const safePct = (num, den) => {
    const n = Number(num) || 0;
    const d = Number(den) || 0;
    return d > 0 ? Number(((n / d) * 100).toFixed(1)) : 0;
};

export const pctStr = (num, den) => `${safePct(num, den).toFixed(1)}%`;

/* ─── Locked tone palette (RULEBOOK §2 — no gold/heritage vars) ─────── */

export const TONES = {
    emerald: '#10b981',
    sky:     '#0ea5e9',
    amber:   '#f59e0b',
    rose:    '#f43f5e',
    indigo:  '#6366f1',
    violet:  '#8b5cf6',
    slate:   '#94a3b8',
};

/* Category palette — single source, canonical slugs (crm rows use them) */
export const CATS = {
    'gold-plain':        { label: 'Gold Plain', color: '#f59e0b' },
    'diamond-jewellery': { label: 'Diamond',    color: '#06b6d4' },
    pjws:                { label: 'PJWS',       color: '#f43f5e' },
    others:              { label: 'Others',     color: '#8b5cf6' },
};

/* ─── KPI — thin wrapper over the master KpiCard ────────────────────── */

export const CrmKpiCard = ({ label, value, title, sub, accent = 'indigo', icon, deltas }) => (
    <KpiCard
        accent={accent}
        icon={icon}
        label={label}
        value={value}
        title={title}
        sub={sub}
        deltas={deltas}
    />
);

/* ─── Toolbar — instant filters, with actions outside the mobile drawer ─ */

export const CrmToolbar = ({
    from, to, onFrom, onTo,
    onRefresh, busy = false,
    lead = null, end = null,
    ariaLabel = 'Date range',
}) => {
    const [customPeriod, setCustomPeriod] = useState(false);
    const preset = customPeriod ? 'custom' : presetFor(from, to);
    return (
        <div className="crx-toolbar">
            <AppFilterBar
                className="crx-filter-bar"
                mobileTitle="CRM filters"
                applyLabel="Show results"
                actions={(
                    <div className="crx-filter-actions">
                        {end}
                        {onRefresh && (
                            <AppButton variant="ghost" size="sm"
                                type="button"
                                className={`sov-iconbtn ${busy ? 'is-busy' : ''}`}
                                onClick={onRefresh}
                                disabled={busy}
                                aria-label="Refresh"
                                title="Refresh"
                            >
                                <IconRefresh size={15} />
                            </AppButton>
                        )}
                    </div>
                )}
            >
                <div className="crx-filter-fields" role="group" aria-label={ariaLabel}>
                    {lead}
                    <AppDropdown label="Period" value={preset}
                    options={[...PRESETS.map((p) => ({ value: p.key, label: p.label })), { value: 'custom', label: 'Custom' }]}
                    allowClear={false} searchable={false}
                    onChange={(key) => {
                        if (key === 'custom') { setCustomPeriod(true); return; }
                        const selected = PRESETS.find((p) => p.key === key);
                        if (selected) { const range = selected.range(); setCustomPeriod(false); onFrom(range.from); onTo(range.to); }
                    }} />
                    <div className="sov-toolbar__dates">
                        <AppDatePicker value={from} max={to}
                            onChange={(nextValue) => { if (nextValue) { setCustomPeriod(true); onFrom(nextValue); } }}
                            label="From date" />
                        <span className="sov-toolbar__arrow" aria-hidden>→</span>
                        <AppDatePicker value={to} min={from} max={todayYMD()}
                            onChange={(nextValue) => { if (nextValue) { setCustomPeriod(true); onTo(nextValue); } }}
                            label="To date" />
                    </div>
                </div>
            </AppFilterBar>
            <p className="crx-filter-summary" aria-label={ariaLabel}>
                {formatDate(from)} → {formatDate(to)}
            </p>
        </div>
    );
};

/* ─── Tiny table fragments ──────────────────────────────────────────── */

/* Horizontal share bar inside numeric cells (value as % of section max). */
export const ShareBar = ({ pct }) => (
    <span className="sov-sharebar" aria-hidden>
        <span className="sov-sharebar__fill" style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
    </span>
);

/* RSO cell — THE owner-locked standard: emp-code chip + clean name. */
export const RsoCell = ({ name, empCode, raw }) => {
    const d = rsoDisplay({ rso_name: raw ?? name, emp_code: empCode });
    return (
        <span className="sov-entity">
            {d.empCode
                ? <span className="sov-code sov-code--emp">{d.empCode}</span>
                : null}
            <span className="sov-entity__name" title={d.name}>{d.name || '—'}</span>
        </span>
    );
};

/* Soft indigo chip for raw IDs (customer IDs, invoice numbers, months). */
export const SoftChip = ({ children, title }) => (
    <span className="sov-code sov-code--soft" title={title}>{children}</span>
);

/* Expander chevron cell (last column of expandable rows). */
export const ChevCell = () => (
    <span className="crx-chev" role="cell" aria-hidden>
        <IconChevD size={14} />
    </span>
);

/* ─── Bar list — histogram / category mix / payment-mode split ──────── */

export const CrmBars = ({ rows = [] }) => (
    <div className="crx-bars">
        {rows.map((row) => (
            <div className="crx-bar" key={row.key || row.label} title={row.title}>
                <span className="crx-bar__label">{row.label}</span>
                <span className="crx-bar__track" aria-hidden>
                    <span
                        className="crx-bar__fill"
                        style={{
                            width: `${Math.max(0, Math.min(100, Number(row.pct) || 0))}%`,
                            background: row.tone || TONES.indigo,
                        }}
                    />
                </span>
                <span className="crx-bar__val">{row.value}</span>
                <span className="crx-bar__pct">{Number(row.pct || 0).toFixed(1)}%</span>
                <span className="crx-bar__meta">{row.meta || ''}</span>
            </div>
        ))}
    </div>
);

/* ─── Breakdown — a CrmBars list that is SEARCHABLE + PAGINATED ───────
 * Showroom-/RSO-/vendor-wise breakdowns grow unbounded (5 showrooms today,
 * 200 tomorrow). This wraps SectionCard + AppSearchBar + AppPagination + CrmBars so
 * every breakdown gets the same search box + pagination by construction —
 * one widget, every CRM page (RULEBOOK §3). Bounded lists (rating split,
 * category mix) stay on the plain <SectionCard><CrmBars/></SectionCard>.
 *
 * Searchable breakdowns are default-OPEN: a search box in a collapsed
 * header reads as broken, and these are the very lists the owner wants to
 * interrogate (search a showroom / RSO by name or code).
 */
export const CrmBreakdown = ({
    id, title, sub, defaultOpen = true,
    rows = [],
    searchable = false,
    searchPlaceholder = 'Search…',
    emptyText = 'Nothing in this window.',
    loading = false,
    error = null,
    onRetry,
    actions,
}) => {
    const { q, setQ, qx, page, setPage, pages, filtered, pageRows, total } =
        useClientPager(rows);

    const subText = qx ? `${filtered.length} of ${total} matching “${q}”` : sub;
    const showSearch = searchable && total > 0;
    const tools = (showSearch || actions) ? (
        <div className="crx-tools">
            {showSearch && (
                <AppSearchBar
                    value={q} onChange={setQ}
                    placeholder={searchPlaceholder} ariaLabel={searchPlaceholder}
                />
            )}
            {actions}
        </div>
    ) : undefined;

    return (
        <SectionCard
            id={id}
            title={title}
            sub={subText}
            defaultOpen={defaultOpen}
            right={tools}
            footer={(
                <AppPagination
                    page={page}
                    pageCount={filtered.length ? pages : 0}
                    totalRecords={filtered.length}
                    onChange={setPage}
                    loading={loading}
                    ariaControls={`${id}-region`}
                    ariaLabel={`${title} pagination`}
                />
            )}
        >
            <div id={`${id}-region`}>
            {error ? (
                <CrmErrorBanner message={error} onRetry={onRetry} />
            ) : loading && !total ? (
                <BrandLoader label={`Loading ${title.toLowerCase()}…`} className="sov-pageloader" />
            ) : filtered.length ? (
                <CrmBars rows={pageRows} />
            ) : (
                <CrmEmptyState>{qx ? `No matches for “${q}”.` : emptyText}</CrmEmptyState>
            )}
            </div>
        </SectionCard>
    );
};

/* ─── Metric grid (expander bodies + identity card) ─────────────────── */

export const CrmMetrics = ({ items = [] }) => (
    <div className="crx-metrics">
        {items.map((item) => (
            <div key={item.label}>
                <span>{item.label}</span>
                <strong title={item.title} style={item.tone ? { color: item.tone } : undefined}>
                    {item.value}
                </strong>
            </div>
        ))}
    </div>
);

/* ─── States ────────────────────────────────────────────────────────── */

/* A failed BACKGROUND refresh (including the 60s auto-refresh) keeps the last
   successful data on screen. useApiQuery routes those to `backgroundError`, not
   `error`, so without this the page silently shows stale figures. Quiet by
   design — the data is still valid, just not current (STATE_PATTERNS:
   "keep showing the old data with a Refresh now link"). */
export const CrmStaleNotice = ({ message, onRetry, busy = false }) => (
    <div className="crx-stale" role="status">
        <span>{message || 'Could not refresh. Showing the last successful load.'}</span>
        {onRetry && (
            <AppButton variant="ghost" size="sm" onClick={onRetry} loading={busy}>
                Refresh now
            </AppButton>
        )}
    </div>
);

export const CrmErrorBanner = ({ message, onRetry }) => (
    <div className="crx-error" role="alert">
        <div>
            <strong>Something went wrong</strong>
            <span>{message || 'Could not load CRM data.'}</span>
        </div>
        {onRetry && (
            <AppButton variant="secondary" size="sm" onClick={onRetry}>
                Try again
            </AppButton>
        )}
    </div>
);

export const CrmEmptyState = ({ children }) => (
    <div className="sov-empty">{children}</div>
);
