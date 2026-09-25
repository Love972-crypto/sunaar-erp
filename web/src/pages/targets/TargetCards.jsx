import { useMemo } from 'react';
import { targetsApi } from '../../api/targets.js';
import { Badge } from '../../anvatrix/Button.jsx';
import { Stat } from '../../anvatrix/Data.jsx';
import { MISSING, formatMoney } from '../../anvatrix/format.js';
import { useMedia } from '../../anvatrix/theme.js';
import { phoneLabel } from '../../components/shared/PhoneLabel.jsx';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { prettyMonth } from '../../utils/numberFormat.js';
import { exactNumberText, istDateTime, previousMonthKey, rsoActualsFrom, sameMonthLastYear, storeActualsFrom } from './targetEditorModel.js';

/* Card presentation shared by the six Set Targets pages (owner direction,
   24-Sep-2026: one card per showroom, RSO, scheme, role or slab). Built only
   from the Anvatrix Stat and Badge; the page-scoped layout lives in
   set-targets-bridge.css under .tgs. Display only: no page state lives here. */

/** ₹ exactly as saved, with Indian grouping ("₹1,20,000", "₹2,000.5"); never
 *  rounded. A missing figure reads `empty`. */
export const rupees = (value, empty = MISSING.target) => {
    const text = exactNumberText(value);
    if (text == null) return empty;
    return text.startsWith('−') ? `−₹${text.slice(1)}` : `₹${text}`;
};

/** ₹ in the app's compact Cr / L / K form ("₹1.2L"); a missing figure reads `empty`. */
export const rupeesShort = (value, empty = MISSING.target) =>
    (value == null || value === '' || !Number.isFinite(Number(value)) ? empty : formatMoney(Number(value), { compact: true }));

/** ₹ exact and compact together: "₹14,00,00,000 · ₹14Cr" (the compact half only from ₹1,000). */
export const rupeesBoth = (value, empty = MISSING.target) => {
    if (value == null || value === '' || !Number.isFinite(Number(value))) return empty;
    return Math.abs(Number(value)) >= 1000 ? `${rupees(value)} · ${rupeesShort(value)}` : rupees(value);
};

/** A saved number exactly as stored, Indian grouping, only trailing zeros
 *  dropped ("12.5", "0.0001", "1,20,000") — rates are never rounded. */
export const plainNumber = (value, empty = MISSING.target) => exactNumberText(value) ?? empty;

/** Read mode: a label over its value as text — never a greyed-out input. */
export function ReadValue({ label, children, missing = false, className = '' }) {
    return (
        <div className={`tgs-read ${className}`.trim()}>
            <span className="tgs-read__label">{label}</span>
            <span className={`tgs-read__value${missing ? ' is-missing' : ''}`}>{children}</span>
        </div>
    );
}

/** How many of the listed items carry a figure, under a total ("6 of 7 set"). */
export const totalCaption = ({ count, of }) => `${count} of ${of} set`;

/** The page's summary strip: plain totals as Anvatrix Stats. Under 600px
 *  the tiles go two to a line (set-targets-bridge.css), where an item's
 *  `short` label shows instead, so no label wraps (owner decision
 *  25-Sep-2026); the full label stays for a screen reader. */
export function SummaryStrip({ label, items }) {
    const twoUp = useMedia('(max-width: 599px)');
    return (
        <div className="tgs-summary" role="group" aria-label={label} data-phone-tiles="">
            {items.map((item) => (
                <Stat key={item.key || item.label} label={phoneLabel(item.label, twoUp && item.short)} value={item.value} missing={item.missing} caption={item.caption} />
            ))}
        </div>
    );
}

/** Month status: locked or editable, who locked it and when (IST) when the
 *  scheme says so, and the unsaved marker. `children` adds page chips. */
export function MonthStatus({ scheme, isLocked, children }) {
    const lockedAt = isLocked ? istDateTime(scheme?.locked_at) : null;
    const lockedBy = isLocked && scheme?.locked_by ? String(scheme.locked_by) : null;
    return (
        <div className="tgs-status">
            {scheme ? <Badge label={isLocked ? 'Locked' : 'Editable'} tone={isLocked ? 'success' : 'neutral'} /> : <Badge label="Not saved yet" tone="neutral" />}
            {lockedBy || lockedAt ? (
                <span className="tgs-status__meta">Locked{lockedBy ? ` by ${lockedBy}` : ''}{lockedAt ? ` · ${lockedAt}` : ''}</span>
            ) : null}
            {children}
        </div>
    );
}

/** One card: a header with the name and its headline figure, then the body. */
export function TargetCard({ id, title, meta, headlineLabel, headline, headlineMissing = false, badges, children, className = '' }) {
    const titleId = `${id}-title`;
    return (
        <article className={`tgs-card ${className}`.trim()} id={id} aria-labelledby={titleId}>
            <header className="tgs-card__head">
                <div className="tgs-card__name">
                    <h3 className="tgs-card__title" id={titleId}>{title}</h3>
                    {meta ? <p className="tgs-card__meta">{meta}</p> : null}
                </div>
                {headlineLabel ? (
                    <div className="tgs-card__headline">
                        <span className="tgs-card__headline-label">{headlineLabel}</span>
                        <strong className={`tgs-card__headline-value${headlineMissing ? ' is-missing' : ''}`}>{headline}</strong>
                    </div>
                ) : null}
                {badges ? <div className="tgs-card__badges">{badges}</div> : null}
            </header>
            <div className="tgs-card__body">{children}</div>
        </article>
    );
}

/** The edited marker every card carries while its draft differs from the saved copy. */
export const EditedBadge = ({ edited, label = 'Edited · not saved' }) => (edited ? <Badge label={label} tone="warning" /> : null);

/** Last month's and the same month last year's achievement, read from the
 *  existing GET /targets/dashboard (the Achievement page's own endpoint; no
 *  new API). Its own cache key, so a target save — which marks the dashboard
 *  stale — never re-reads two past months. Loads beside the editor and never
 *  blocks it: `status` is 'loading', 'ready' or 'failed'. */
export function useAchievementReference(month) {
    const prev = previousMonthKey(month);
    const lastYear = sameMonthLastYear(month);
    const options = { staleTime: 10 * 60 * 1000, retry: 0 };
    const prevQ = useApiQuery(['targets-reference', { month: prev }], () => targetsApi.dashboard(prev), options);
    const yearQ = useApiQuery(['targets-reference', { month: lastYear }], () => targetsApi.dashboard(lastYear), options);
    const prevData = prevQ.data;
    const yearData = yearQ.data;
    return useMemo(() => ({
        prevLabel: prettyMonth(prev),
        yearLabel: prettyMonth(lastYear),
        stores: { prev: storeActualsFrom(prevData), year: storeActualsFrom(yearData) },
        rsos: { prev: rsoActualsFrom(prevData), year: rsoActualsFrom(yearData) },
        prevReady: Boolean(prevData),
        yearReady: Boolean(yearData),
        loading: (!prevData && !prevQ.error) || (!yearData && !yearQ.error),
        failed: [!prevData && prevQ.error ? prettyMonth(prev) : null, !yearData && yearQ.error ? prettyMonth(lastYear) : null].filter(Boolean),
    }), [prev, lastYear, prevData, yearData, prevQ.error, yearQ.error]);
}

/** The reference line's one-sentence state when it cannot show every figure. */
export const referenceNote = (reference) => {
    if (reference.failed.length) {
        return `${reference.failed.join(' and ')} achievement could not be loaded, so ${reference.failed.length === 2 ? 'no reference figures are' : 'that month is not'} shown beside the targets.`;
    }
    if (reference.loading) return `Loading ${reference.prevLabel} and ${reference.yearLabel} achievement…`;
    return null;
};

/** The reference items for one figure: only the months that loaded. `pick`
 *  returns the actual (null when unknown) or { text } for a worded state. */
export const referenceItems = (reference, pick) => [
    reference.prevReady ? ['prev', reference.prevLabel] : null,
    reference.yearReady ? ['year', reference.yearLabel] : null,
].filter(Boolean).map(([side, month]) => {
    const picked = pick(side);
    return picked !== null && typeof picked === 'object'
        ? { label: `${month} actual`, value: null, text: picked.text }
        : { label: `${month} actual`, value: picked ?? null };
});

/** Reference achievement beside a target: last month and the same month last
 *  year, from an existing endpoint. A missing actual reads "No data", never ₹0. */
export function Reference({ items, format = rupeesShort }) {
    if (!items?.length) return null;
    return (
        <dl className="tgs-ref">
            {items.map((item) => (
                <div key={item.label} className="tgs-ref__item">
                    <dt>{item.label}</dt>
                    <dd className={item.value == null ? 'is-missing' : undefined}>{item.text ?? (item.value == null ? MISSING.noData : format(item.value, MISSING.noData))}</dd>
                </div>
            ))}
        </dl>
    );
}
