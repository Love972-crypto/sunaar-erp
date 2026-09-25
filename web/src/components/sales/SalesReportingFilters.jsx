import { useEffect, useRef, useState } from 'react';
import { Button } from '../../anvatrix/Button.jsx';
import { Tools } from '../../anvatrix/Chrome.jsx';
import { useMedia } from '../../anvatrix/theme.js';
import { useCompactView } from '../shared/index.js';
import { IconClock } from '../ui/Icons.jsx';
import { businessToday, normalizeShowrooms, reportingFilterError, reportingRange } from '../../utils/salesReporting.js';
import { prettyDate } from '../../utils/numberFormat.js';

const presets = [
    { value: 'today', label: 'Today' },
    { value: 'mtd', label: 'This month' },
    { value: 'lm', label: 'Last month' },
    { value: 'fy', label: 'This financial year' },
    { value: 'custom', label: 'Custom dates' },
];

/* The applied summary names the first few showroom codes; the full
   "CODE · Name" list is in its title. */
const LISTED_CODES = 5;
const CHIP_TONES = new Set(['provenance', 'warning', 'neutral']);
const CHIP_META_COLOR = { warning: 'var(--warning)', danger: 'var(--danger)', success: 'var(--success)', info: 'var(--info)' };

const istDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
const istClock = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const instant = (at) => {
    if (at === null || at === undefined || at === '') return null;
    const date = at instanceof Date ? at : new Date(at);
    return Number.isFinite(date.getTime()) ? date : null;
};
const istDateTime = (at) => {
    const date = instant(at);
    return date ? `${prettyDate(istDay.format(date))} ${istClock.format(date)} IST` : null;
};
const istTime = (at) => {
    const date = instant(at);
    return date ? `${istClock.format(date)} IST` : null;
};
/* The bare IST clock reading, with no suffix: the approved canvas's 390px
   frame drops the "IST" mark from the compacted stamp, and the date with it
   (design-canvas/DashboardMobile.dc.html:341) — but that frame's own sales
   load falls on the day its stamp names. A load from an earlier day keeps its
   short date beside this clock (see compactStamp below): the chip's title is
   the only place the full stamp survives, and a touch device cannot reveal a
   title, so the visible label never leans on it to stay true. */
const istClockOnly = (at) => {
    const date = instant(at);
    return date ? istClock.format(date) : null;
};
/* The IST calendar day of an instant ("2026-08-31"), for deciding whether a
   compacted stamp still has to name its day. */
const istDayOnly = (at) => {
    const date = instant(at);
    return date ? istDay.format(date) : null;
};
/* "31-Aug": the canvas's short date, kept on a compacted stamp whose sales load
   did not happen on the day the as-of reading names. */
const istShortDate = (at) => {
    const date = instant(at);
    return date ? prettyDate(istDay.format(date)).replace(/-\d{4}$/, '') : null;
};
const wholeCount = (value) => (value !== null && value !== undefined && value !== '' && Number.isInteger(Number(value)) ? Number(value) : null);

/* Freshness from a reporting payload ({ lastSyncAt, oldestBranchSyncAt,
   eligibleShowrooms, showroomsWithSyncRecord }). `undefined` shows nothing
   (the page has no figures yet); `null` or a missing time says so. A showroom
   with no sales in the window has no sync row, so the gap is counted, never
   implied fresh.
   `syncGap` false: the page already states the same gap in a note of its own
   (D-Main-Dashboard-mobile-39-11), so the chip is not repeated beside it. */
const freshnessChips = (freshness, syncGap = true) => {
    if (freshness === undefined) return [];
    const at = istDateTime(freshness?.lastSyncAt);
    const eligible = wholeCount(freshness?.eligibleShowrooms);
    const synced = wholeCount(freshness?.showroomsWithSyncRecord);
    /* The as-of stamp carries the canvas's leading clock icon (the approved
       canvas draws this ice chip as "[clock] Complete days synced 14-Sep 06:12
       IST" on the Main Dashboard frame, and "[clock] Days synced 06:12 · today
       till 13:40" at 390px). Only a chip that states a READING gets the clock:
       'Sync time unavailable' has no time to mark, and the coverage-gap chip
       and each page's own statusChips are counts, not stamps. */
    const chips = [at
        ? {
            key: 'freshness',
            Icon: IconClock,
            label: `Sales data as of ${at}`,
            title: istDateTime(freshness?.oldestBranchSyncAt)
                ? `Latest showroom load ${at} · oldest selected showroom load ${istDateTime(freshness.oldestBranchSyncAt)}`
                : `Latest showroom load ${at}`,
        }
        : { key: 'freshness', label: 'Sync time unavailable', tone: 'warning', title: 'No sales load time is recorded for the selected showrooms in this window' }];
    if (syncGap && eligible !== null && synced !== null && synced < eligible) {
        const missing = eligible - synced;
        chips.push({
            key: 'sync-gap',
            tone: 'warning',
            label: `${missing} of ${eligible} open showroom${eligible === 1 ? '' : 's'} without a sync record in this window`,
            title: 'A showroom with no sales records in the window has no sync record; it is not counted as fresh.',
        });
    }
    return chips;
};

/**
 * Optional status props (other pages render exactly as before without them):
 * @param {object|null} [freshness]  reporting freshness; undefined hides it, null reads "Sync time unavailable"
 * @param {number|null} [updatedAt]  epoch ms the shown figures were fetched, read as "Updated HH:MM IST"
 * @param {string|number|Date|null} [todayFeedAt]  the instant today's sales feed
 *   was last received. Given, the as-of chip reads "Today's feed till HH:MM IST"
 *   instead of the page's own fetch time (design canvas,
 *   D-Main-Dashboard-desktop-1-10); either way the chip is ice-blue
 *   provenance, because it marks provenance and as-of (OQ-18).
 *   When that instant is the same minute as `freshness.lastSyncAt`, the as-of
 *   chip merges into the "Sales data as of …" chip rather than repeating the
 *   same clock reading beside it (D-Main-Dashboard-mobile-39-21); two different
 *   instants keep two chips, as the canvas's own dashboard frame does.
 * @param {boolean} [syncGapChip]  false when the page states the same coverage
 *   gap in a note of its own, so the "without a sync record" chip is not
 *   repeated beside it (D-Main-Dashboard-mobile-39-11).
 * @param {boolean} [card]  true wraps the filters, the applied line and the
 *   chips in the shared card surface (design canvas: the filter card).
 * @param {boolean} [appliedPreset]  true adds the applied preset's name to the
 *   applied line ("Applied: This month · 01-Sep-2026 – …") and the authorized
 *   showroom count to "All authorized showrooms (10)" (design canvas,
 *   D-Main-Dashboard-desktop-1-10). Off by default, so the other reporting
 *   pages keep the dates-only line their design QA signed off.
 * @param {{key:string,label:string,title?:string,tone?:'provenance'|'warning'|'neutral'}[]} [statusChips]
 */
export function SalesReportingFilters({ value, onApply, onReset, showrooms = [], loading = false, error: rosterError, onRetry, actions, showroomMode = 'multiple',
    renderFields, showroomHint, emptyShowroomsLabel = 'All authorized showrooms', mobileTitle = 'Report filters', additionalActiveCount = 0,
    freshness, updatedAt, todayFeedAt, syncGapChip = true, card = false, appliedPreset = false, statusChips = [] }) {
    const singleShowroom = showroomMode === 'single';
    const phone = useMedia('(max-width: 599px)');
    const [draft, setDraft] = useState(value);
    const [error, setError] = useState(() => reportingFilterError(value));
    const [custom, setCustom] = useState(false);
    const wrapRef = useRef(null);
    const preservedDraft = useRef(null);
    const today = businessToday();
    const appliedKey = JSON.stringify(value);
    useEffect(() => {
        setDraft(preservedDraft.current?.key === appliedKey ? preservedDraft.current.draft : value);
        preservedDraft.current = null;
        setError(reportingFilterError(value)); setCustom(false);
    }, [appliedKey]); // eslint-disable-line react-hooks/exhaustive-deps
    const pending = JSON.stringify(draft) !== appliedKey;
    /* The preset a range matches, 'custom' when none does. The applied summary
       names the APPLIED one (from `value`), never the pending draft. */
    const presetOf = (range) => presets.find(item => item.value !== 'custom' && (() => {
        const preset = reportingRange(item.value, today);
        return preset.from === range.from && preset.to === range.to;
    })())?.value || 'custom';
    const preset = custom ? 'custom' : presetOf(draft);
    const appliedPresetLabel = presets.find(item => item.value === presetOf(value))?.label || 'Custom dates';
    const options = showrooms.map(branch => ({
        value: String(branch.code ?? branch.branch_code).toUpperCase(),
        label: `${branch.name ?? branch.branch_name ?? branch.code ?? branch.branch_code} · ${branch.code ?? branch.branch_code}`,
        hint: branch.activeSince === null || branch.active_since === null ? 'Registered · trading date not set' : undefined,
    }));
    const apply = () => {
        const issue = reportingFilterError(draft, today)
            || (singleShowroom && normalizeShowrooms(draft.branchCodes).length !== 1 ? { field: 'showrooms', message: 'Choose one showroom.' } : null);
        if (issue) {
            setError(issue);
            requestAnimationFrame(() => {
                const fields = wrapRef.current?.querySelectorAll(issue.field === 'showrooms'
                    ? '.ax-ms-control, .ax-select-control, [aria-label="Showroom"], [aria-label="Showrooms"]'
                    : '[aria-invalid="true"]');
                [...(fields || [])].find(field => field.getClientRects().length)?.focus();
            });
            return false;
        }
        setError(null);
        return onApply({ ...draft, branchCodes: normalizeShowrooms(draft.branchCodes) });
    };
    const reset = () => {
        const next = { ...reportingRange('mtd', today), branchCodes: singleShowroom ? value.branchCodes.slice(0, 1) : [] };
        setDraft(next);
        setError(null);
        setCustom(false);
        if (onReset) onReset();
        else onApply(next);
    };
    // Explicit field clearing may commit that field immediately while retaining
    // siblings the user is still editing. Normal Apply continues to commit all.
    const commitPatch = patch => {
        const next = { ...value, ...patch };
        const pendingDraft = { ...draft, ...patch };
        preservedDraft.current = { key: JSON.stringify(next), draft: pendingDraft };
        setDraft(pendingDraft);
        const result = onApply(next);
        if (result === false) preservedDraft.current = null;
        return result;
    };

    const appliedCodes = value.branchCodes;
    const names = new Map(showrooms.map(branch => [
        String(branch.code ?? branch.branch_code).toUpperCase(),
        branch.name ?? branch.branch_name ?? null,
    ]));
    const hiddenCodes = appliedCodes.length - LISTED_CODES;
    /* No selection means every authorized showroom, so a page that asks for it
       states how many that is — "All authorized showrooms (10)" (design canvas,
       D-Main-Dashboard-desktop-1-10). The count is left out while the roster
       has not loaded, never guessed as 0, and never added to a page that did
       not opt in. */
    const authorizedCount = appliedPreset && showrooms.length > 0 ? showrooms.length : null;
    const appliedShowrooms = appliedCodes.length ? (
        <span className="sales-reporting-filters__codes"
            title={appliedCodes.map(code => (names.get(code) ? `${code} · ${names.get(code)}` : code)).join(', ')}>
            {`${appliedCodes.length} showroom${appliedCodes.length === 1 ? '' : 's'}: ${appliedCodes.slice(0, LISTED_CODES).join(', ')}${hiddenCodes > 0 ? ` +${hiddenCodes} more` : ''}`}
        </span>
    ) : `${emptyShowroomsLabel}${authorizedCount === null ? '' : ` (${authorizedCount})`}`;
    const updatedText = istTime(updatedAt);
    /* The as-of chip is ice-blue provenance, never neutral grey (OQ-18): it
       marks when the figures are current to. With a Today feed instant it
       names that feed instead of the page's own fetch time. */
    const feedText = istTime(todayFeedAt);
    const asOfChip = feedText
        ? { key: 'updated', tone: 'provenance', label: `Today’s feed till ${feedText}`,
            title: 'The latest sales load received for today in the selected showrooms' }
        : updatedText
            ? { key: 'updated', tone: 'provenance', label: `Updated ${updatedText}`, title: 'When the figures on this page were last fetched' }
            : null;
    /* One instant, one chip (D-Main-Dashboard-mobile-39-21): when the sales load
       the figures are "as of" IS the instant the as-of chip would name, two
       chips print the same IST clock reading twice. They merge into the single
       ice-blue provenance chip, which still carries both facts in words — the
       as-of chip's own sentence moves into the merged title. Equality is the
       whole instant to the minute, as both chips render it, so 13:40 yesterday
       and 13:40 today never merge.
       Two DIFFERENT instants keep two chips on the DESKTOP, because that is
       what the approved canvas draws: its Main Dashboard frame carries two ice
       chips ("Complete days synced 14-Sep 06:12 IST" and "Today's feed till
       13:40 IST", design canvas main.body.html:22). Under 768px the canvas
       compacts them into one ("Days synced 06:12 · today till 13:40",
       DashboardMobile.dc.html:341) — see compactStamp below. */
    const asOfStamp = istDateTime(feedText ? todayFeedAt : updatedAt);
    const mergedAsOf = asOfChip && asOfStamp !== null && asOfStamp === istDateTime(freshness?.lastSyncAt)
        ? { note: feedText ? 'today’s feed till then' : 'this page updated then', title: asOfChip.title }
        : null;
    /* Under 768px the approved canvas draws the two stamps as ONE ice chip
       with the leading clock — "Days synced 06:12 · today till 13:40"
       (design-canvas/DashboardMobile.dc.html:341) — because two full stamps
       wrap to three lines on a 390px frame. That frame drops the sync DATE
       because its own load happened on the day the second reading names; the
       date is dropped here on the same condition and never on width alone. A
       load from an earlier day keeps the canvas's short date ("Days synced
       31-Aug 13:40 · today till 05:40"), because a bare clock beside "today
       till" reads as a load from today — a freshness the payload does not
       support, on the one chip the app reserves for provenance, at the widths
       where a title can never be revealed. The IST mark is dropped either way,
       as the canvas frame drops it. The title carries both full stamps AND the
       oldest-showroom reading the freshness chip's own title states, so the
       compaction replaces no reading. A missing sync time has no reading to
       compact: 'Sync time unavailable' is a warning, and it stays its own chip
       at every width. */
    const syncClock = istClockOnly(freshness?.lastSyncAt);
    const asOfClock = istClockOnly(feedText ? todayFeedAt : updatedAt);
    const syncDay = istDayOnly(freshness?.lastSyncAt);
    const asOfDay = istDayOnly(feedText ? todayFeedAt : updatedAt);
    const syncDate = syncDay && asOfDay && syncDay !== asOfDay ? `${istShortDate(freshness?.lastSyncAt)} ` : '';
    const oldestLoad = istDateTime(freshness?.oldestBranchSyncAt);
    const compact = useCompactView();
    const compactStamp = compact && syncClock && asOfClock && asOfChip && !mergedAsOf
        ? {
            key: 'freshness',
            Icon: IconClock,
            label: `Days synced ${syncDate}${syncClock} · ${feedText ? 'today till' : 'updated'} ${asOfClock}`,
            title: [`Sales data as of ${istDateTime(freshness?.lastSyncAt)}`,
                oldestLoad ? `oldest selected showroom load ${oldestLoad}` : null,
                asOfChip.label, asOfChip.title].filter(Boolean).join(' · '),
        }
        : null;
    /* DESIGN-R4-G2-FU6, the strip's order, read off the approved canvas
       (design-canvas/main.body.html:22-25): the sync stamp, the
       feed-or-updated stamp, then the page's own scope chips, and the WARNING
       chip LAST. freshnessChips() returns the coverage warning beside the
       stamp it belongs to, so it is lifted out here rather than left between
       the two ice stamps — the canvas never splits them. The helper's
       signature and its single call site stay exactly as DESIGN-R3-G1 pinned
       them. */
    const stampChips = freshnessChips(freshness, syncGapChip);
    const syncGapChips = stampChips.filter(chip => chip.key === 'sync-gap');
    const chips = [
        ...(compactStamp ? [compactStamp] : []),
        ...stampChips
            .filter(chip => chip.key !== 'sync-gap')
            .filter(chip => !(compactStamp && chip.key === 'freshness'))
            .map(chip => (mergedAsOf && chip.key === 'freshness'
                ? { ...chip, label: `${chip.label} · ${mergedAsOf.note}`, title: [chip.title, mergedAsOf.title].filter(Boolean).join(' · ') }
                : chip)),
        ...(asOfChip && !mergedAsOf && !compactStamp ? [asOfChip] : []),
        ...(Array.isArray(statusChips) ? statusChips.filter(chip => chip && chip.label) : []),
        ...syncGapChips,
    ];

    return <div ref={wrapRef} className={`sales-reporting-filters${card ? ' sales-reporting-filters--card' : ''}${renderFields ? ' has-extra-fields' : ''}`}>
        <Tools
            filters={[
                {
                    type: 'select',
                    key: 'period',
                    label: 'Period',
                    value: preset,
                    options: presets,
                    onChange: (key) => {
                        setCustom(key === 'custom');
                        if (key !== 'custom') setDraft((current) => ({ ...current, ...reportingRange(key, today) }));
                    },
                },
                {
                    type: 'date',
                    key: 'from',
                    label: 'From',
                    value: draft.from,
                    error: error?.field === 'from' ? error.message : undefined,
                    onChange: (from) => setDraft((current) => ({ ...current, from })),
                },
                {
                    type: 'date',
                    key: 'to',
                    label: 'To',
                    value: draft.to,
                    error: error?.field === 'to' ? error.message : undefined,
                    onChange: (to) => setDraft((current) => ({ ...current, to })),
                },
                singleShowroom
                    ? {
                        type: 'select',
                        key: 'showrooms',
                        label: 'Showroom',
                        value: draft.branchCodes[0] || '',
                        options,
                        placeholder: 'Choose showroom',
                        disabled: loading || Boolean(rosterError),
                        help: showroomHint ?? 'This profile reports one authorized showroom.',
                        error: error?.field === 'showrooms' ? error.message : undefined,
                        onChange: (code) => setDraft((current) => ({
                            ...current,
                            branchCodes: normalizeShowrooms(code ? [code] : []),
                        })),
                    }
                    : {
                        type: 'multi',
                        key: 'showrooms',
                        label: 'Showrooms',
                        values: draft.branchCodes,
                        options,
                        placeholder: emptyShowroomsLabel,
                        onChange: (branchCodes) => setDraft((current) => ({
                            ...current,
                            branchCodes: normalizeShowrooms(branchCodes),
                        })),
                    },
            ]}
            actions={(
                <>
                    <Button
                        className="sales-reporting-filters__apply"
                        label="Apply filters"
                        onClick={apply}
                        disabled={!pending}
                    />
                    <Button label="Reset filters" variant="ghost" onClick={reset} />
                    {actions}
                </>
            )}
        />
        {renderFields?.({ draft, setDraft, apply, commitPatch })}
        {/* On a phone the date fields (and their own error) sit in the closed
            filter sheet, so a rejected draft range also says why on the bar. */}
        {phone && error && error.field !== 'showrooms' && pending && (
            <p className="sales-reporting-filters__error" role="alert">{error.message}</p>
        )}
        {rosterError && (
            <p className="sales-reporting-filters__error" role="alert">
                Showroom choices could not load.
                {onRetry ? <Button label="Retry showrooms" variant="ghost" onClick={onRetry} /> : null}
            </p>
        )}
        <p className="sales-reporting-filters__summary" aria-live="polite">
            Applied: {appliedPreset && `${appliedPresetLabel} · `}{prettyDate(value.from)} – {prettyDate(value.to)} · IST · {appliedShowrooms}
            {pending && <strong> · Changes not applied</strong>}
        </p>
        {chips.length > 0 && (
            <ul className="sales-reporting-filters__chips" aria-label="Report status">
                {chips.map(chip => {
                    const tone = CHIP_TONES.has(chip.tone) ? chip.tone : 'provenance';
                    const color = CHIP_META_COLOR[tone];
                    return (
                    <li key={chip.key} title={chip.title}
                        className="ax-list-meta"
                        style={color ? { color } : undefined}>
                        {chip.Icon && <chip.Icon size={12} />}
                        {chip.label}
                    </li>
                    );
                })}
            </ul>
        )}
    </div>;
}
