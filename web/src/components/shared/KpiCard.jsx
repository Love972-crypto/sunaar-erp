import './kpi.css';

/* ───────────────────────────────────────────────────────────────────────
   KpiCard — THE single KPI card for the whole app.
   Compact, source-labelled metrics. Every KPI everywhere uses this one
   component, so spacing / typography / icon / colour / layout are identical
   by construction.

   Props:
     accent     — semantic colour of the icon chip:
                  neutral (default) | success | warning | danger | info.
                  Totals, counts and averages are neutral. success / warning /
                  danger are only for a KPI that IS a health state (Fast / Slow
                  vendors, Unknown Out). Legacy names remain aliases so pages
                  not yet migrated render exactly as before:
                    violet, indigo → neutral   emerald, teal → success
                    blue, cyan     → info      amber → warning   rose → danger
     icon       — an icon element (rendered inside the colour chip)
     status     — optional node for the right side of the header, e.g. a
                  'Partial day' chip or the FTD date picker (design canvas,
                  D-Main-Dashboard-desktop-1-2). When passed it replaces the
                  icon chip, and it stays in place while the card is loading,
                  so a control in it is never removed by a refresh.
     label      — small uppercase caption
     value      — the big headline value (string/number/node); null/undefined
                  renders "No data", a real 0 renders 0
     title      — hover tooltip for the value (e.g. exact ₹ figure)
     missing    — true when `value` is NOT a figure but a reason there is none
                  ("No data", "No observed sales", "Not available", "Source not
                  configured"). The headline drops to quiet muted text
                  (.kpi__value--missing, design canvas .na: muted, regular,
                  D-Main-Dashboard-mobile-39-9), so a missing figure is never
                  read as a number, and it never wraps three lines of bold
                  headline on a phone. This IS the design audit's
                  `valueState="missing"` (D-Main-Dashboard-desktop-1-18): one
                  prop, one modifier — never add a second one beside it. The
                  card also marks the state as data-value-missing="true", so a
                  fixture can assert it without reading styles.
     sub        — small muted sub-line
     subTone    — the sub-line's tone, mirroring SectionCard's: "provenance"
                  makes it ice-blue (.kpi__sub--provenance, var(--color-provenance))
                  for a scope, as-of or source label (OQ-18). Anything else keeps
                  the muted default, which is right for an ordering or a rule
                  ("Due on the day only") rather than provenance.
     deltas     — array of { value:Number, label:String, title?:String }
                  growth pills (▲/▼); unknown values render no pill
     deltaTitle — the basis of the delta pills, as a string or
                  (delta, index) => string, e.g.
                  "50.0% = (₹900 − ₹600) ÷ ₹600 over 2 showrooms observed in
                  both windows". It is the pill tooltip and is also read by
                  screen readers. A delta's own title wins.
     loading    — first load, no value yet (owner decision OQ-18: sections
                  load independently). The label and icon stay; the value
                  and sub-line become .kpi__sk placeholders at their loaded
                  size, the card sets aria-busy, and value/sub/deltas are not
                  rendered. Only this card waits; sibling cards are untouched.
   ─────────────────────────────────────────────────────────────────────── */

export const KPI_ACCENTS = Object.freeze(['neutral', 'success', 'warning', 'danger', 'info']);
export const KPI_ACCENT_ALIASES = Object.freeze({
    violet: 'neutral',
    indigo: 'neutral',
    emerald: 'success',
    teal: 'success',
    blue: 'info',
    cyan: 'info',
    amber: 'warning',
    rose: 'danger',
});
export const resolveKpiAccent = (accent) => (
    KPI_ACCENTS.includes(accent) ? accent : (KPI_ACCENT_ALIASES[accent] || 'neutral')
);

/* The sub tones the card knows, as SectionCard has them. Anything else keeps
   the muted default (D-Calling-workspace-deskto-9). */
export const KPI_SUB_TONES = Object.freeze(['provenance']);
const subClass = (tone) => (KPI_SUB_TONES.includes(tone) ? `kpi__sub kpi__sub--${tone}` : 'kpi__sub');

const isKnownDelta = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const deltaFormat = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: 'exceptZero' });
const textOrUndefined = (value) => (typeof value === 'string' && value.trim() ? value : undefined);
const hasNode = (node) => node !== undefined && node !== null && node !== false && node !== '';

const DeltaPill = ({ value, label, basis }) => {
    if (!isKnownDelta(value)) return null;
    const n = Number(value);
    const dir = n > 0.05 ? 'up' : n < -0.05 ? 'down' : 'flat';
    const arrow = dir === 'up' ? '▲' : dir === 'down' ? '▼' : '■';
    const formatted = `${deltaFormat.format(n)}%`;
    return (
        <span className={`kpi-delta kpi-delta--${dir}`} title={basis || (label ? `${label}: ${formatted}` : undefined)}>
            <span className="kpi-delta__arrow" aria-hidden>{arrow}</span>
            {formatted}{label ? ` ${label}` : ''}
            {basis && <span className="sr-only">{` (${basis})`}</span>}
        </span>
    );
};

export const KpiCard = ({
    accent = 'neutral',
    icon,
    status,
    label,
    value,
    title,
    missing = false,
    sub,
    subTone,
    deltas,
    deltaTitle,
    loading = false,
    className = '',
    ...rest
}) => {
    const acc = resolveKpiAccent(accent);
    /* The header's right side: the status node when given, else the icon chip. */
    const headRight = hasNode(status)
        ? <span className="kpi__status">{status}</span>
        : icon ? <span className="kpi__icon" aria-hidden>{icon}</span> : null;
    if (loading) {
        return (
            <article className={`kpi kpi--${acc} is-loading ${className}`.trim()} {...rest} aria-busy="true">
                <span className="kpi__bar" aria-hidden />
                <div className="kpi__head">
                    {hasNode(label)
                        ? <span className="kpi__label">{label}</span>
                        : <span className="kpi__sk kpi__sk--label" aria-hidden />}
                    {headRight}
                </div>
                <div className="kpi__value">
                    <span className="kpi__sk kpi__sk--value" aria-hidden />
                    <span className="sr-only">Loading</span>
                </div>
                <div className="kpi__foot" aria-hidden>
                    <span className="kpi__sk kpi__sk--sub" />
                </div>
            </article>
        );
    }
    const pills = Array.isArray(deltas) ? deltas.filter((d) => d && isKnownDelta(d.value)) : [];
    const basisFor = (delta, index) => textOrUndefined(delta.title)
        || (typeof deltaTitle === 'function' ? textOrUndefined(deltaTitle(delta, index)) : textOrUndefined(deltaTitle));
    return (
        <article className={`kpi kpi--${acc} ${className}`.trim()} {...rest}>
            <span className="kpi__bar" aria-hidden />
            <div className="kpi__head">
                <span className="kpi__label">{label}</span>
                {headRight}
            </div>
            <div className={`kpi__value${missing ? ' kpi__value--missing' : ''}`} title={title}
                {...(missing ? { 'data-value-missing': 'true' } : {})}>
                {value ?? 'No data'}
            </div>
            {(pills.length > 0 || sub) && (
                <div className="kpi__foot">
                    {pills.map((d, i) => <DeltaPill key={i} value={d.value} label={d.label} basis={basisFor(d, i)} />)}
                    {sub && <span className={subClass(subTone)}>{sub}</span>}
                </div>
            )}
        </article>
    );
};

export default KpiCard;
