/* CRM-local shared pieces — thin wrappers over Anvatrix Stat / page Section
 * plus the small fragments every CRM page shares.
 *
 * Rules honoured here (docs/design-system/RULEBOOK.md, AGENTS.md):
 *   • CrmKpiCard = thin Stat wrapper; `loading` shows the word Loading so a
 *     pending figure is never shown as 0.
 *   • RSO = emp-code chip + clean name, via utils/rso.js.
 *   • Pearl & Platinum tokens only (theme.css) — no hex literals here.
 *   • MISSING IS NOT ZERO: fmtMaybe / pctMaybe render NO_DATA for unknown values
 *     and zero denominators instead of '0' / '0%'; the customer-ID pages use
 *     countText / pctOf / pctText / knownOr, which also read NO_DATA ("No data").
 *   • RegistrationBasisNote: the one basis note of the customer-ID pages.
 *   • Toolbar = Anvatrix Tools (leading presets · date filters · trailing refresh).
 * Styles: styles/crm-pages.css (.crx) + global .sov-* (sales-overview.css).
 */

import { useClientPager } from '../../../components/shared/useClientPager.js';
import { Button } from '../../../anvatrix/Button.jsx';
import { Tools } from '../../../anvatrix/Chrome.jsx';
import { Stat, EmptyState, Pager, RecordList, SkeletonRows } from '../../../anvatrix/Data.jsx';
import { SearchField } from '../../../anvatrix/Fields.jsx';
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
  const d = new Date();d.setDate(1);d.setDate(0); // last day of prev month
  const to = ymd(d);d.setDate(1);
  return { from: ymd(d), to };
};

const fyStart = () => {
  const d = new Date();
  const fy = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
  return `${fy}-04-01`;
};

export const PRESETS = [
{ key: 'today', label: 'Today', range: () => ({ from: todayYMD(), to: todayYMD() }) },
{ key: 'mtd', label: 'This Month', range: () => ({ from: firstOfMonthYMD(), to: todayYMD() }) },
{ key: 'lm', label: 'Last Month', range: lastMonthRange },
{ key: 'fy', label: 'This FY', range: () => ({ from: fyStart(), to: todayYMD() }) }];


export const presetFor = (from, to) =>
PRESETS.find((p) => {const r = p.range();return r.from === from && r.to === to;})?.key || 'custom';

/* ─── Formatters (numberFormat.js is the single source) ─────────────── */

export const fmtN = (value) => fullN(value, 0);
export const fmtRs = (value) => compactRs(value);
export const fmtRsFull = (value) => fullRs(value);
export const fmtRsLoss = (value) => compactRsLoss(value);
export const formatDate = prettyDate;

/* A value is known only when it is present and numeric. */
export const isKnownNumber = (value) =>
value !== null && value !== undefined && value !== '' &&
Number.isFinite(Number(value));

/* ─── Missing-data presentation (W5-09, U261) ─────────────────────────
 * The customer-ID pages (CRM Overview, Conversion, Non-Conversion) share
 * these instead of keeping local copies. A figure the API did not send reads
 * NO_DATA, never 0, and a percentage over an unknown or zero base is null
 * (NO_DATA), never 0.0%. */

export const NO_DATA = 'No data';

/* fmtMaybe — a real 0 renders '0'; null / undefined / non-numeric render NO_DATA. */
export const fmtMaybe = (value) => isKnownNumber(value) ? fmtN(value) : NO_DATA;

export const safePct = (num, den) => {
  const n = Number(num) || 0;
  const d = Number(den) || 0;
  return d > 0 ? Number((n / d * 100).toFixed(1)) : 0;
};

/* pctMaybe — NO_DATA when either side is unknown or the denominator is zero
   (a share of nothing is not 0%). */
export const pctMaybe = (num, den) =>
!isKnownNumber(num) || !isKnownNumber(den) || Number(den) === 0 ?
NO_DATA :
`${safePct(num, den)}%`;


export const pctStr = (num, den) => `${safePct(num, den).toFixed(1)}%`;

/* A figure is known only when the API sent a finite value; null, undefined
   or blank means the source did not report it. Same rule as isKnownNumber. */
export const known = isKnownNumber;

/* A count, or NO_DATA when the figure is unknown. A real 0 stays '0'. */
export const countText = (value) => known(value) ? fmtN(value) : NO_DATA;

/* Percentage (one decimal) of a known, positive base; null otherwise. */
export const pctOf = (num, den) => known(num) && known(den) && Number(den) > 0 ? safePct(num, den) : null;

/* A percentage from pctOf (or the server), or NO_DATA when it is null. */
export const pctText = (pct) => known(pct) ? `${Number(pct).toFixed(1)}%` : NO_DATA;

/* The server figure when it sent one, otherwise the local fallback (may be null). */
export const knownOr = (value, fallback) => known(value) ? Number(value) : fallback;

/* ─── Tone palette — semantic Pearl & Platinum tokens ─────────────────
 * Keys are kept for existing callers; values resolve through theme.css so
 * light and dark themes both stay on the owner-approved palette. Every tone
 * is paired with a text label wherever it is shown. */

export const TONES = {
  emerald: 'var(--success)',
  sky: 'var(--brand-ink)',
  amber: 'var(--warning)',
  rose: 'var(--danger)',
  /* The two neutral data tones (D-tokens-8): plain share bars and dots
     are ink, never provenance ice or a category colour. The
     --color-category-* tokens stay on category rows only (CATS below). */
  indigo: 'var(--ink-muted)',
  violet: 'var(--ink-muted)',
  slate: 'var(--ink-subtle)'
};

/* Category palette — single source, canonical slugs (crm rows use them).
   Antique and PJWS are one category (owner definition). */
export const CATS = {
  'gold-plain': { label: 'Gold Plain', color: 'var(--chart-4)' },
  'diamond-jewellery': { label: 'Diamond', color: 'var(--chart-3)' },
  pjws: { label: 'PJWS', color: 'var(--chart-2)' },
  others: { label: 'Others', color: 'var(--chart-5)' }
};

/* ─── KPI — thin wrapper over Anvatrix Stat ─────────────────────────── */

const MISSING_WORDS = new Set(['—', 'No data', 'Unavailable', 'Could not load', 'Partial', 'Not available', 'Loading']);

export const CrmKpiCard = ({ label, value, title, sub, loading = false }) => {
  if (loading) return <Stat label={label} missing="Loading" caption={sub} />;
  if (value == null) return <Stat label={label} missing="No data" caption={sub} />;
  if (typeof value === 'string' && MISSING_WORDS.has(value)) {
    return <Stat label={label} missing={value} caption={sub} />;
  }
  const fig = title ? <span title={title}>{value}</span> : value;
  return <Stat label={label} value={fig} caption={sub} />;
};



/* ─── Toolbar — Anvatrix Tools: presets · dates · end slot ─────── */

export const CrmToolbar = ({
  from, to, onFrom, onTo,
  onRefresh, busy = false,
  lead = null, end = null,
  ariaLabel = 'Date range',
  search,
  onSearch,
  searchLabel,
  searchPlaceholder,
}) => {
  const preset = presetFor(from, to);
  return (
    <Tools
      ariaLabel={ariaLabel}
      search={search}
      onSearch={onSearch}
      searchLabel={searchLabel}
      searchPlaceholder={searchPlaceholder}
      leading={
        <>
          {lead}
          {PRESETS.map((p) =>
            <Button
              key={p.key}
              label={p.label}
              size="sm"
              variant={preset === p.key ? 'secondary' : 'ghost'}
              aria-pressed={preset === p.key}
              onClick={() => { const r = p.range(); onFrom(r.from); onTo(r.to); }}
            />
          )}
        </>
      }
      filters={[
        {
          type: 'date',
          key: 'from',
          label: 'From date',
          value: from,
          max: to,
          onChange: (value) => value && onFrom(value),
        },
        {
          type: 'date',
          key: 'to',
          label: 'To date',
          value: to,
          min: from,
          max: todayYMD(),
          onChange: (value) => value && onTo(value),
        },
      ]}
      actions={
        <>
          {end}
          {onRefresh ?
            <Button label="Refresh" variant="secondary" size="sm" onClick={onRefresh} disabled={busy} />
            : null}
        </>
      }
    />
  );
};

/* ─── Tiny table fragments ──────────────────────────────────────────── */

/* Horizontal share bar inside numeric cells (value as % of section max). */
export const ShareBar = ({ pct }) =>
<span className="sov-sharebar" aria-hidden>
        <span className="sov-sharebar__fill" style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
    </span>;


/* RSO cell — emp-code + name as list text (not chips). */
export const RsoCell = ({ name, empCode, raw }) => {
  const d = rsoDisplay({ rso_name: raw ?? name, emp_code: empCode });
  return (
    <span className="ax-stack">
            {d.empCode ?
      <span className="ax-list-meta">{d.empCode}</span> :
      null}
            <span className="ax-list-title" title={d.name}>{d.name || '—'}</span>
        </span>);

};

/* Soft provenance label for raw IDs (customer IDs, invoice numbers, months). */
export const SoftChip = ({ children, title }) =>
<span className="ax-list-meta" title={title}>{children}</span>;


/* Expander chevron cell (last column of expandable rows). */
export const ChevCell = () =>
<span className="crx-chev" role="cell" aria-hidden>
        <IconChevD size={14} />
    </span>;


/* ─── Bar list — histogram / category mix / payment-mode split ────────
 * A row whose pct is unknown (null / non-numeric) draws an empty track and
 * reads NO_DATA, never '0.0%'. */

export const CrmBars = ({ rows = [] }) =>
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
              background: row.tone || TONES.indigo
            }} />
          
                    </span>
                    <span className="crx-bar__val">{row.value}</span>
                    <span className="crx-bar__pct">{pctKnown ? `${pct.toFixed(1)}%` : NO_DATA}</span>
                    <span className="crx-bar__meta">{row.meta || ''}</span>
                </div>);

  })}
    </div>;


/* ─── Breakdown — a CrmBars list that is SEARCHABLE + PAGINATED ───────
 * Showroom-/RSO-/vendor-wise breakdowns grow unbounded (5 showrooms today,
 * 200 tomorrow). This wraps a page Section + SearchField + Pager + CrmBars so
 * every breakdown gets the same search box + pagination by construction —
 * one widget, every CRM page (RULEBOOK §3). Bounded lists (rating split,
 * category mix) stay on a plain Section with CrmBars.
 *
 * Searchable breakdowns are default-OPEN: a search box in a collapsed
 * header reads as broken, and these are the very lists the owner wants to
 * interrogate (search a showroom / RSO by name or code).
 *
 * States: first load renders skeleton lines (no spinner, no
 * layout jump); a failure renders one inline CrmErrorBanner with retry.
 */
export const CrmBreakdown = ({
  id, title, sub, defaultOpen = true,
  rows = [],
  searchable = false,
  searchPlaceholder = 'Search…',
  emptyText = 'Nothing in this window.',
  unavailable = false,
  unavailableText = 'Unavailable because the figures did not load. Use Try again above.',
  loading = false,
  error = null,
  onRetry,
  retrying = false,
  actions
}) => {
  const { q, setQ, qx, page, setPage, pages, filtered, pageRows, total, filteredTotal } =
  useClientPager(rows);

  const subText = qx ? `${filtered.length} of ${total} matching “${q}”` : sub;
  const showSearch = searchable && total > 0 && !unavailable;
  const tools = showSearch || actions ?
  <div className="crx-tools">
            {showSearch &&
    <SearchField
      label={searchPlaceholder}
      value={q}
      onChange={setQ}
      placeholder={searchPlaceholder} />

    }
            {actions}
        </div> :
  undefined;
  const firstLoad = Boolean(loading && !total && !error);
  const items = pageRows.map((row) => ({
    id: String(row.key || row.label),
    title: row.label,
    meta: row.meta || undefined,
    figure: row.value,
    facts: [
    { k: 'Share', v: isKnownNumber(row.pct) ? `${Number(row.pct).toFixed(1)}%` : NO_DATA },
    ...(row.title ? [{ k: 'Detail', v: row.title }] : [])]

  }));

  return (
    <section className="ax-section" id={id} aria-label={title}>
            <div className="ax-pagehead" style={{ marginBottom: 'var(--space-2)' }}>
                <div>
                    <h2 className="ax-section-title">{title}</h2>
                    {subText ? <p className="ax-section-sub">{subText}</p> : null}
                </div>
                {tools}
            </div>
            {firstLoad ? <SkeletonRows count={4} /> : null}
            {!firstLoad && error ?
      <CrmErrorBanner message={error} onRetry={onRetry} retrying={retrying} /> :
      null}
            {!firstLoad && !error && unavailable ?
      <EmptyState title="Unavailable" body={unavailableText} /> :
      null}
            {!firstLoad && !error && !unavailable && filtered.length ?
      <div id={`${id}-region`}>
                    <RecordList items={items} />
                    {filteredTotal ?
        <Pager
          page={page}
          pages={pages}
          records={filteredTotal}
          onGo={setPage} /> :

        null}
                </div> :
      null}
            {!firstLoad && !error && !unavailable && !filtered.length ?
      <EmptyState
        title={qx ? 'No matches' : 'Empty'}
        body={qx ? `No matches for “${q}”.` : emptyText} /> :

      null}
            {/* Keep defaultOpen unused visually; Anvatrix sections stay open. */}
            {defaultOpen ? null : null}
        </section>);

};

/* ─── Metric grid (expander bodies + identity card) ─────────────────── */

export const CrmMetrics = ({ items = [] }) =>
<div className="crx-metrics">
        {items.map((item) =>
  <div key={item.label}>
                <span>{item.label}</span>
                <strong title={item.title} style={item.tone ? { color: item.tone } : undefined}>
                    {item.value}
                </strong>
            </div>
  )}
    </div>;


/* ─── States ────────────────────────────────────────────────────────── */

export const CrmErrorBanner = ({
  title = 'Something went wrong',
  message,
  onRetry,
  retrying = false,
  retryLabel = 'Try again',
  className = ''
}) =>
<div className={['crx-error', className].filter(Boolean).join(' ')} role="alert">
        <div>
            <strong>{title}</strong>
            <span>{message || 'Could not load CRM data.'}</span>
        </div>
        {onRetry && <Button label={

  retryLabel} variant="secondary" size="sm" onClick={() => onRetry()} disabled={retrying} />

  }
    </div>;


export const CrmEmptyState = ({ children }) =>
<div className="sov-empty">{children}</div>;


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
  [REGISTRATION_BASIS]: 'Basis: customer ID creation date.'
};

/* The basis a page states: the response's, when this page has wording for it. */
export const registrationBasisOf = (basis) => typeof basis === 'string' && Object.hasOwn(BASIS_LEADS, basis) ? basis : REGISTRATION_BASIS;

export const RegistrationBasisNote = ({ basis, subject, walkinSentence }) => {
  const shown = registrationBasisOf(basis);
  const text = [BASIS_LEADS[shown], subject, walkinSentence].filter(Boolean).join(' ');
  return <p className="crx-register-note" role="note" data-basis={shown}>{text}</p>;
};
