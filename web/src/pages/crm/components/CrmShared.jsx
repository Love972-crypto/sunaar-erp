/* CRM-local shared pieces — thin wrappers over the MASTER components
 * (KpiCard / SectionCard / AppPagination / AppSearchBar) plus the small
 * fragments every CRM page shares.
 *
 * Rules honoured here (docs/design-system/RULEBOOK.md, AGENTS.md):
 *   • CrmKpiCard = thin KpiCard wrapper (no fork); `loading` renders the
 *     KpiCard skeleton so a pending figure is never shown as 0.
 *   • RSO = emp-code chip + clean name, via utils/rso.js.
 *   • Pearl & Platinum tokens only (theme.css) — no hex literals here.
 *   • MISSING IS NOT ZERO: fmtMaybe / pctMaybe render '—' for unknown values
 *     and zero denominators instead of '0' / '0%'; the customer-ID pages use
 *     countText / pctOf / pctText / knownOr, which read NO_DATA ("No data").
 *   • RegistrationBasisNote: the one basis note of the customer-ID pages.
 *   • Toolbar = .sov-toolbar pattern (presets · dates · refresh).
 * Styles: styles/crm-pages.css (.crx) + global .sov-* (sales-overview.css).
 */

import {
    AppPagination, KpiCard, AppButton, SectionCard, AppSearchBar, AppDatePicker,
} from '../../../components/shared/index.js';
import { useClientPager } from '../../../components/shared/useClientPager.js';
import { IconRefresh, IconChevD } from '../../../components/ui/Icons.jsx';
import { compactRs, compactRsLoss, fullRs, fullN, prettyDate } from '../../../utils/numberFormat.js';
import { rsoDisplay } from '../../../utils/rso.js';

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

/* A value is known only when it is present and numeric. */
export const isKnownNumber = (value) => (
    value !== null && value !== undefined && value !== ''
    && Number.isFinite(Number(value))
);

/* fmtMaybe — a real 0 renders '0'; null / undefined / non-numeric render '—'. */
export const fmtMaybe = (value) => (isKnownNumber(value) ? fmtN(value) : '—');

export const safePct = (num, den) => {
    const n = Number(num) || 0;
    const d = Number(den) || 0;
    return d > 0 ? Number(((n / d) * 100).toFixed(1)) : 0;
};

/* pctMaybe — '—' when either side is unknown or the denominator is zero
   (a share of nothing is not 0%). */
export const pctMaybe = (num, den) => (
    !isKnownNumber(num) || !isKnownNumber(den) || Number(den) === 0
        ? '—'
        : `${safePct(num, den)}%`
);

export const pctStr = (num, den) => `${safePct(num, den).toFixed(1)}%`;

/* ─── Missing-data presentation (W5-09, U261) ─────────────────────────
 * The customer-ID pages (CRM Overview, Conversion, Non-Conversion) share
 * these instead of keeping local copies. A figure the API did not send reads
 * NO_DATA, never 0, and a percentage over an unknown or zero base is null
 * (NO_DATA), never 0.0%. */

export const NO_DATA = 'No data';

/* A figure is known only when the API sent a finite value; null, undefined
   or blank means the source did not report it. Same rule as isKnownNumber. */
export const known = isKnownNumber;

/* A count, or NO_DATA when the figure is unknown. A real 0 stays '0'. */
export const countText = (value) => (known(value) ? fmtN(value) : NO_DATA);

/* Percentage (one decimal) of a known, positive base; null otherwise. */
export const pctOf = (num, den) => (known(num) && known(den) && Number(den) > 0 ? safePct(num, den) : null);

/* A percentage from pctOf (or the server), or NO_DATA when it is null. */
export const pctText = (pct) => (known(pct) ? `${Number(pct).toFixed(1)}%` : NO_DATA);

/* The server figure when it sent one, otherwise the local fallback (may be null). */
export const knownOr = (value, fallback) => (known(value) ? Number(value) : fallback);

/* ─── Tone palette — semantic Pearl & Platinum tokens ─────────────────
 * Keys are kept for existing callers; values resolve through theme.css so
 * light and dark themes both stay on the owner-approved palette. Every tone
 * is paired with a text label wherever it is shown. */

export const TONES = {
    emerald: 'var(--color-success)',
    sky:     'var(--color-info)',
    amber:   'var(--color-warning)',
    rose:    'var(--color-danger)',
    /* The two neutral data tones (D-tokens-8): plain share bars and dots
       are ink, never provenance ice or a category colour. The
       --color-category-* tokens stay on category rows only (CATS below). */
    indigo:  'var(--color-text-soft)',
    violet:  'var(--color-text-muted)',
    slate:   'var(--color-text-faint)',
};

/* Category palette — single source, canonical slugs (crm rows use them).
   Antique and PJWS are one category (owner definition). */
export const CATS = {
    'gold-plain':        { label: 'Gold Plain', color: 'var(--color-category-gold)' },
    'diamond-jewellery': { label: 'Diamond',    color: 'var(--color-category-diamond)' },
    pjws:                { label: 'PJWS',       color: 'var(--color-category-pjws)' },
    others:              { label: 'Others',     color: 'var(--color-category-others)' },
};

/* ─── KPI — thin wrapper over the master KpiCard ────────────────────── */

export const CrmKpiCard = ({ label, value, title, sub, accent = 'indigo', icon, deltas, loading = false, className }) => (
    <KpiCard
        accent={accent}
        icon={icon}
        label={label}
        value={value}
        title={title}
        sub={sub}
        deltas={deltas}
        loading={loading}
        className={className}
    />
);

/* ─── Toolbar — one slim row: presets · custom dates · end slot ─────── */

export const CrmToolbar = ({
    from, to, onFrom, onTo,
    onRefresh, busy = false,
    lead = null, end = null,
    ariaLabel = 'Date range',
}) => {
    const preset = presetFor(from, to);
    return (
        <div className="sov-toolbar crx-date-toolbar" role="group" aria-label={ariaLabel}>
            {lead}
            <div className="sov-toolbar__presets">
                {PRESETS.map((p) => (
                    <AppButton
                        key={p.key}
                        size="sm" variant={preset === p.key ? 'secondary' : 'ghost'}
                        aria-pressed={preset === p.key}
                        onClick={() => { const r = p.range(); onFrom(r.from); onTo(r.to); }}
                    >
                        {p.label}
                    </AppButton>
                ))}
            </div>

            <div className="sov-toolbar__dates">
                <AppDatePicker
                    label="From date" value={from} max={to}
                    onChange={(value) => value && onFrom(value)}
                />
                <span className="sov-toolbar__arrow" aria-hidden>→</span>
                <AppDatePicker
                    label="To date" value={to} min={from} max={todayYMD()}
                    onChange={(value) => value && onTo(value)}
                />
            </div>

            <div className="sov-toolbar__end">
                {end}
                {onRefresh && (
                    <AppButton variant="secondary" size="sm" loading={busy}
                        onClick={onRefresh}
                        aria-label="Refresh"
                        title="Refresh"
                        icon={<IconRefresh size={15} />}
                    >
                        Refresh
                    </AppButton>
                )}
            </div>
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

/* Soft provenance chip for raw IDs (customer IDs, invoice numbers, months). */
export const SoftChip = ({ children, title }) => (
    <span className="sov-code sov-code--soft" title={title}>{children}</span>
);

/* Expander chevron cell (last column of expandable rows). */
export const ChevCell = () => (
    <span className="crx-chev" role="cell" aria-hidden>
        <IconChevD size={14} />
    </span>
);

/* ─── Bar list — histogram / category mix / payment-mode split ────────
 * A row whose pct is unknown (null / non-numeric) draws an empty track and
 * reads '—', never '0.0%'. */

export const CrmBars = ({ rows = [] }) => (
    <div className="crx-bars">
        {rows.map((row) => {
            const pctKnown = isKnownNumber(row.pct);
            const pct = pctKnown ? Number(row.pct) : 0;
            return (
                <div className="crx-bar" key={row.key || row.label} title={row.title}>
                    <span className="crx-bar__label">{row.label}</span>
                    <span className="crx-bar__track" aria-hidden>
                        <span
                            className="crx-bar__fill"
                            style={{
                                width: `${Math.max(0, Math.min(100, pct))}%`,
                                background: row.tone || TONES.indigo,
                            }}
                        />
                    </span>
                    <span className="crx-bar__val">{row.value}</span>
                    <span className="crx-bar__pct">{pctKnown ? `${pct.toFixed(1)}%` : '—'}</span>
                    <span className="crx-bar__meta">{row.meta || ''}</span>
                </div>
            );
        })}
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
 *
 * States: first load renders SectionCard skeleton lines (no spinner, no
 * layout jump); a failure renders one inline CrmErrorBanner with retry.
 */
export const CrmBreakdown = ({
    id, title, sub, defaultOpen = true,
    rows = [],
    searchable = false,
    searchPlaceholder = 'Search…',
    emptyText = 'Nothing in this window.',
    /* CLEANUP-R1-G7-FU5: the OA-U093 Unavailable state, stated instead of
       implied. A page whose source read failed passes unavailable, rather than
       rows=[] plus an emptyText that happens to say "Unavailable" — the two
       mean different things ("nothing to show" against "we cannot tell"), and
       only this prop keeps the search box and the pager out of the way while
       the figures are unknown. unavailableText is the reason and the recovery,
       as OA-U093 requires; the caller always names its own. */
    unavailable = false,
    unavailableText = 'Unavailable because the figures did not load. Use Try again above.',
    loading = false,
    error = null,
    onRetry,
    retrying = false,
    actions,
}) => {
    const { q, setQ, qx, page, setPage, pages, filtered, pageRows, total } =
        useClientPager(rows);

    const subText = qx ? `${filtered.length} of ${total} matching “${q}”` : sub;
    const showSearch = searchable && total > 0 && !unavailable;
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
    const firstLoad = Boolean(loading && !total && !error);

    return (
        <SectionCard
            id={id}
            title={title}
            sub={subText}
            defaultOpen={defaultOpen}
            right={tools}
            loading={firstLoad}
            skeletonRows={4}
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
                <CrmErrorBanner message={error} onRetry={onRetry} retrying={retrying} />
            ) : unavailable ? (
                <CrmEmptyState>{unavailableText}</CrmEmptyState>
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

export const CrmErrorBanner = ({
    title = 'Something went wrong',
    message,
    onRetry,
    retrying = false,
    retryLabel = 'Try again',
    className = '',
}) => (
    <div className={['crx-error', className].filter(Boolean).join(' ')} role="alert">
        <div>
            <strong>{title}</strong>
            <span>{message || 'Could not load CRM data.'}</span>
        </div>
        {onRetry && (
            <AppButton variant="secondary" size="sm" onClick={() => onRetry()} loading={retrying}>
                {retryLabel}
            </AppButton>
        )}
    </div>
);

export const CrmEmptyState = ({ children }) => (
    <div className="sov-empty">{children}</div>
);

/* ─── Registration basis note (owner decision OQ-03; W10-06, U260, U261) ──
 * CRM Overview, Conversion and Non-Conversion count CRM customer IDs by
 * created date, never showroom visits, and each states that in ONE note,
 * shown in every state (loading and error included).
 *
 *   basis           the response's own `basis` field (crmInsights
 *                   REGISTRATION_BASIS); before the first response, or from
 *                   a server that does not send it (or sends one this page
 *                   has no wording for), REGISTRATION_BASIS, so the tag and
 *                   the wording always agree. The note carries it as
 *                   data-basis, which is how the page fixture finds the one
 *                   basis note.
 *   subject         the page's sentence: what its figures are, ending
 *                   "not showroom visits."
 *   walkinSentence  optional: the reception-register sentence for the
 *                   page's window. Its one home is CrmWalkins
 *                   walkinBasisSentence (U260), which follows the register's
 *                   coverage and also feeds the CSV "# Basis" row; the page
 *                   passes walkinBasisSentence(walkins). Omitted, the note
 *                   says nothing about walk-ins.
 *
 * The note is the only place a customer-ID page may use walk-in wording
 * besides the walk-in figures themselves (data-walkin-basis). */
export const REGISTRATION_BASIS = 'crm_customer_created_date';
const BASIS_LEADS = {
    [REGISTRATION_BASIS]: 'Basis: customer ID creation date.',
};

/* The basis a page states: the response's, when this page has wording for it. */
export const registrationBasisOf = (basis) => (typeof basis === 'string' && Object.hasOwn(BASIS_LEADS, basis) ? basis : REGISTRATION_BASIS);

export const RegistrationBasisNote = ({ basis, subject, walkinSentence }) => {
    const shown = registrationBasisOf(basis);
    const text = [BASIS_LEADS[shown], subject, walkinSentence].filter(Boolean).join(' ');
    return <p className="crx-register-note" role="note" data-basis={shown}>{text}</p>;
};
