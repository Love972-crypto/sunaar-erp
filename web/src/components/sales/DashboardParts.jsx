/* DashboardParts — the reporting parts the Main and Sales dashboards both
 * mount, so the two pages show the same figures in the same words (W4-02,
 * W8-06; moved out of ShowroomTargetTable.jsx by U161, no behaviour change):
 *   - healthClass, AchieveBar  achievement health colour and bar
 *   - TargetHeadKpi      one head of the Target vs Achievement strip
 *   - KittyOverview      the Kitty cards (gross new value headline, OQ-13)
 *   - CategoryBucketGrid / DashboardCategoryGrid  the five reporting buckets
 *                        (Unclassified on its own, never folded into Others)
 *   - FtdKpiCard, useFtdFilter  FTD · For the day (OQ-01): one IST business
 *                        date beside Today and MTD, chosen in the filters
 *   - the reporting formatters the showroom target table shares with them
 *     (unknown amounts read "No data", never ₹0).
 * Kitty is a monthly source and is never added to Total Sales; Kitty fields
 * whose meaning the owner has not confirmed keep their source names and read
 * 'as recorded in JewelDB'. Styles: dashboard.css (.dbx-* only) and the shared
 * category-grid classes.
 */
import { useCallback, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AppDatePicker, DisclosureButton, KpiCard, MobileDataCard, ResponsiveGrid } from '../shared/index.js';
import { IconChevR } from '../ui/Icons.jsx';
import { CAT_COLOR, SalesCategoryGrid } from './SalesCadenceParts.jsx';
import { compactRs, formatPctKnown, fullN, fullRs, prettyDate, prettyMonth } from '../../utils/numberFormat.js';
import { reportingFilterError, reportingRange, writeReportingFilters } from '../../utils/salesReporting.js';
import { describeTargetCoverage, isTargetConfigured, summarizeTargetHead, toPaise } from '../../utils/targetReporting.js';
import './sales-reporting-filters.css';                 // the provenance chip the Kitty stamp uses
import '../../styles/dashboard.css';

/* The five disjoint reporting buckets (W8-06). Unclassified holds sales with no
   main category: its own bucket, so nothing unmapped hides inside Others. */
export const REPORT_BUCKETS = [
    { slug: 'gold-plain', key: 'gold_plain', label: 'Gold Plain', unit: 'g' },
    { slug: 'diamond-jewellery', key: 'diamond', label: 'Diamond', unit: 'ct' },
    { slug: 'pjws', key: 'pjws', label: 'Antique / PJWS', unit: 'g' },
    { slug: 'others', key: 'others', label: 'Others', unit: 'g' },
    { slug: 'unclassified', key: 'unclassified', label: 'Unclassified', unit: 'g' },
];

const NO_STORES = [];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/* Headline strings that are the REASON there is no figure, not a figure. They
   go to KpiCard `missing`, which draws them as muted body text
   (D-Main-Dashboard-desktop-1-18 / -mobile-39-9). */
const NOT_A_FIGURE = ['No data', 'No observed sales', 'Not available'];

/* Kitty amount fields whose meaning is not confirmed (pre_value_total,
   net_value_total, collection_value) read as the source value only (U216). */
export const JEWELDB_SOURCE = 'as recorded in JewelDB';
const JEWELDB_AMOUNTS = `Amounts ${JEWELDB_SOURCE} · meaning not yet confirmed`;

/* Reporting formatters shared with the showroom target table. */
export const isKnown = (value) => toPaise(value) != null;
export const isCount = (value) => value != null && value !== '' && typeof value !== 'boolean' && Number.isFinite(Number(value));
export const countText = (value) => (isCount(value) ? fullN(value) : 'No data');
export const moneyText = (value) => (isKnown(value) ? compactRs(value) : 'No data');
export const moneyTitle = (value) => (isKnown(value) ? fullRs(value) : 'No data');
export const plural = (value, word) => `${fullN(value)} ${word}${Number(value) === 1 ? '' : 's'}`;

/* ─── Shared achievement visuals ───────────────────────────────────────── */

/** Health colour for achievement bars and percentages. */
export const healthClass = (pct) => {
    if (!isCount(pct)) return 'is-unknown';
    const n = Number(pct);
    if (n >= 90) return 'is-good';
    if (n >= 60) return 'is-warm';
    return 'is-low';
};

/** The achievement bar; an unknown percentage keeps its space but draws nothing. */
export const AchieveBar = ({ pct }) => (
    <span className={`dbx-bar ${healthClass(pct)}`} aria-hidden hidden={!isCount(pct)}>
        <span className="dbx-bar__fill" style={{ width: `${Math.max(0, Math.min(100, Number(pct) || 0))}%` }} />
    </span>
);

/** '<b>49.6%</b> of ₹9.80 Cr' and the bar, or why there is no achievement.
 *  state: 'loading' | 'error' | 'ready'. A head with no saved target, or no
 *  target head at all, reads "Target not set" over the dashed empty bar.
 *  Lives here (U161 rule) so the Main and Sales dashboards share one target
 *  line instead of each keeping a copy. */
export const HeadTarget = ({ state, summary, configured, suffix = '' }) => {
    let line;
    let title;
    if (state === 'loading') line = 'Loading target…';
    else if (state === 'error') { line = 'Target unavailable'; title = 'Target figures could not load'; }
    else if (!configured) { line = 'Target not set'; title = 'No target is saved for this head'; }
    else if (summary?.target == null) { line = 'Not available'; title = 'No showroom has both a positive target and actual records'; }
    else {
        title = `${fullRs(summary.targetActual)} ÷ ${fullRs(summary.target)} base-tier target · ${describeTargetCoverage(summary.coverage)}`;
        line = <><strong className="dbx-pct">{formatPctKnown(summary.achievement)}</strong>{` of ${compactRs(summary.target)}${suffix}`}</>;
    }
    const pct = state === 'ready' && configured && summary?.target != null ? summary.achievement : null;
    return (
        <span className="dbx-headcol__targetline">
            <span className={`dbx-headcol__target${pct == null ? ' is-muted' : ''}`} title={title} data-head-target={state}>{line}</span>
            <AchieveBar pct={pct} />
        </span>
    );
};

/* ─── Target vs Achievement head strip ─────────────────────────────────── */

/** One head of the strip over server-scoped store rows. "Target not set" (no
 *  saved target) stays apart from a saved target that cannot give an
 *  achievement ("Not available"). Extra props (className, data-*) reach the card. */
export const TargetHeadKpi = ({ stores = NO_STORES, slug, label, month, icon, ...rest }) => {
    const summary = summarizeTargetHead(stores, null, slug);
    const configured = stores.some((store) => isTargetConfigured(store.heads?.[slug]));
    const pct = summary.achievement;
    const hasTarget = summary.target != null;
    return (
        <KpiCard accent="neutral" icon={icon}
            label={`${label} · ${prettyMonth(month)}`}
            value={summary.actual == null ? 'No data' : compactRs(summary.actual)}
            /* D-Main-Dashboard-desktop-1-18: 'No data' is the reason there is no
               figure, so it reads as quiet muted body text, not a 35px headline. */
            missing={summary.actual == null}
            title={summary.actual == null ? 'No showroom has actual records for this head'
                : `${fullRs(summary.actual)} across showrooms with actual records${hasTarget
                    ? ` · ${fullRs(summary.targetActual)} ÷ ${fullRs(summary.target)} base-tier target` : ''}`}
            sub={(
                <span className="dbx-head-kpi__sub">
                    <span className="dbx-head-kpi__line"
                        title={hasTarget ? `${fullRs(summary.targetActual)} ÷ ${fullRs(summary.target)} base-tier target` : undefined}>
                        {!configured ? 'Target not set · no saved target this month'
                            : !hasTarget ? 'Not available · no showroom has both a positive target and actual records'
                                : <><strong className={`dbx-pct ${healthClass(pct)}`}>{formatPctKnown(pct)}</strong>
                                    {` achievement · ${compactRs(summary.targetActual)} of ${compactRs(summary.target)} base-tier target`}</>}
                    </span>
                    <AchieveBar pct={pct} />
                    {summary.isRatio && <span>Ratio target · mix {formatPctKnown(summary.mix)} of sale</span>}
                    {configured && <span>{describeTargetCoverage(summary.coverage)}</span>}
                    {slug === 'kitty' && <span>Monthly source — not included in Total Sales</span>}
                </span>
            )}
            {...rest} />
    );
};

/* ─── Kitty ─────────────────────────────────────────────────────────────── */

const IST_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' });
const IST_CLOCK = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** '14-Sep-2026 06:12 IST', or null for a missing or unreadable instant. */
const istStamp = (at) => {
    if (at == null || at === '') return null;
    const date = new Date(at);
    return Number.isFinite(date.getTime()) ? `${prettyDate(IST_DAY.format(date))} ${IST_CLOCK.format(date)} IST` : null;
};

/** Kitty for the target month from /targets/dashboard: gross new value is the
 *  headline (OQ-13); the other monthly fields keep their JewelDB source names;
 *  nothing here is added to Total Sales.
 *  `compact` (phones, D-Main-Dashboard-mobile-39-6): ONE card — the gross new
 *  headline with its achievement, then a short list — with the JewelDB source
 *  fields behind a disclosure, exactly as the Main Dashboard's Kitty section
 *  does, instead of four stacked cards. */
export const KittyOverview = ({ targets, kittyHead, month, compact = false }) => {
    const [open, setOpen] = useState(false);
    const summary = targets?.kittySummary || null;
    const kittyStatus = summary?.status?.kitty;
    const collectionStatus = summary?.status?.collection;
    const pct = kittyHead?.achievement ?? null;
    const synced = istStamp(targets?.kittySyncedAt ?? summary?.syncedAt);
    const sourceState = kittyStatus === 'storage_not_configured' ? 'Kitty source not configured'
        : kittyStatus === 'month_not_started' ? 'Month not started' : null;
    const amount = (value) => <span title={moneyTitle(value)}>{moneyText(value)}</span>;
    /* The unconfirmed source amounts: the field name stays in the label, the
       value's title says it is the JewelDB figure as recorded. */
    const sourceAmount = (value, field) => (
        <span title={isKnown(value) ? `${fullRs(value)} · ${field} ${JEWELDB_SOURCE}` : `No data · ${field} ${JEWELDB_SOURCE}`}>{moneyText(value)}</span>
    );
    const linked = summary?.linkedInvoiceSales;
    const showroomTotal = targets?.storeScope?.viewerSalesScope === 'own_sales';
    const configured = (targets?.stores || NO_STORES).some((store) => isTargetConfigured(store.heads?.kitty));
    const linkedAvailable = linked?.available === true && isKnown(linked.value);
    /* D-Main-Dashboard-mobile-39-7: the redeemed meaning travels in the LABEL,
       and only when the API says the source is available. No bill count is
       printed here — the canvas's bill figure has no source in this payload. */
    const linkedLabel = linkedAvailable ? 'Redeemed into bills' : 'Linked invoice sales';
    const showroomsText = isCount(summary?.observedShowrooms) && isCount(summary?.showrooms)
        ? `${fullN(summary.observedShowrooms)} of ${fullN(summary.showrooms)}` : 'No data';
    const collectionValue = collectionStatus === 'storage_not_configured'
        ? 'Source not configured' : sourceAmount(summary?.collectionValue, 'collection_value');
    /* Pre-matured and net keep their JewelDB source names and stay behind the
       disclosure (owner answer, D-Main-Dashboard-desktop-1-5). The showroom
       count is already on the card above, so it is not repeated here. */
    const sourceFields = [
        { key: 'pre-value', label: 'Pre-matured · pre_value_total', value: sourceAmount(summary?.preMaturedValue, 'pre_value_total') },
        { key: 'pre-accounts', label: 'Pre-matured accounts · pre_acc_total', value: countText(summary?.preMaturedAccounts) },
        { key: 'net-value', label: 'Net · net_value_total', value: sourceAmount(summary?.netValue, 'net_value_total') },
        { key: 'net-accounts', label: 'Net accounts · net_acc_total', value: countText(summary?.netAccounts) },
        ...(isCount(summary?.unattributedRows) && Number(summary.unattributedRows) > 0
            ? [{ key: 'unattributed', label: 'Rows without a showroom', value: `${fullN(summary.unattributedRows)} not in any showroom total` }]
            : []),
    ];

    /* Phones: the same single Kitty card the Main Dashboard shows, in place of
       four stacked cards about 860px tall. The intro note and the provenance
       chip are repeated verbatim so the two widths read alike. */
    if (compact) {
        return (
            <>
                <p className="dbx-report-note">
                    Monthly source — not included in Total Sales; not available for Today or custom day ranges.
                    {showroomTotal && <> <strong>{targets?.storeScope?.label || 'Showroom total (all RSOs)'}</strong>: Kitty figures cover your whole showroom.</>}
                </p>
                <span className="sales-reporting-filters__chip sales-reporting-filters__chip--cell sales-reporting-filters__chip--provenance"
                    data-kitty-synced={synced ? 'yes' : 'no'}>
                    {synced ? `Kitty synced ${synced}` : 'Kitty sync time unavailable'}
                </span>
                <div className="dbx-kitty-mtd">
                    <MobileDataCard className="dbx-kitty-card"
                        title={(
                            <span className="dbx-kitty-card__head">
                                <span className="dbx-kitty-card__label">Gross new Kitty value</span>
                                <span className={`dbx-kitty-card__value${isKnown(summary?.grossNewValue) ? '' : ' is-missing'}`}
                                    title={moneyTitle(summary?.grossNewValue)}>
                                    {moneyText(summary?.grossNewValue)}
                                </span>
                            </span>
                        )}
                        meta={(
                            <span className="dbx-kpi-lines">
                                <HeadTarget state="ready" summary={kittyHead} configured={configured} suffix=" base-tier target" />
                                {sourceState && <span>{sourceState}</span>}
                            </span>
                        )}
                        fields={[
                            { key: 'accounts', label: 'New accounts opened', value: countText(summary?.newAccounts) },
                            { key: 'collections', label: 'Collection · collection_value', value: collectionValue },
                            { key: 'linked', label: linkedLabel, value: linkedAvailable ? amount(linked.value) : 'Source not configured' },
                            { key: 'showrooms', label: 'Showrooms with Kitty records', value: showroomsText },
                        ]} />
                    <DisclosureButton className="dbx-disclosure" expanded={open} controls="dbx-kitty-source"
                        onClick={() => setOpen((value) => !value)}>
                        <IconChevR size={13} />
                        {open ? 'Hide Kitty source fields' : 'More Kitty fields'}
                    </DisclosureButton>
                    <div id="dbx-kitty-source" hidden={!open}>
                        <MobileDataCard title="Kitty source fields" meta={JEWELDB_AMOUNTS} fields={sourceFields} />
                    </div>
                </div>
            </>
        );
    }
    return (
        <>
            <p className="dbx-report-note">
                Monthly source — not included in Total Sales; not available for Today or custom day ranges.
                {showroomTotal && <> <strong>{targets?.storeScope?.label || 'Showroom total (all RSOs)'}</strong>: Kitty figures cover your whole showroom.</>}
            </p>
            {/* D-Main-Dashboard-mobile-39-21 (OQ-18): provenance is a chip, not a
                clause in a muted sentence. Same element and tone as the Main
                Dashboard's own Kitty stamp (Dashboard.jsx StatusChip), so the two
                dashboards read alike. */}
            <span className="sales-reporting-filters__chip sales-reporting-filters__chip--cell sales-reporting-filters__chip--provenance"
                data-kitty-synced={synced ? 'yes' : 'no'}>
                {synced ? `Kitty synced ${synced}` : 'Kitty sync time unavailable'}
            </span>
            <ResponsiveGrid mobile={1} tablet={2} desktop={4} className="dbx-kitty">
                <MobileDataCard className="dbx-kitty__card dbx-kitty__card--headline"
                    title="Gross new Kitty value" meta={sourceState || `Enrolment value · ${prettyMonth(month)} · achievement basis`}
                    fields={[
                        { key: 'value', label: 'Gross new value', value: <span className="dbx-kitty__value" title={moneyTitle(summary?.grossNewValue)}>{moneyText(summary?.grossNewValue)}</span> },
                        {
                            key: 'achievement',
                            label: 'Achievement',
                            value: (
                                <span className="dbx-kitty__achievement"
                                    title={kittyHead?.target != null ? `${fullRs(kittyHead.targetActual)} ÷ ${fullRs(kittyHead.target)} base-tier target` : undefined}>
                                    <span>
                                        <strong className={`dbx-pct ${healthClass(pct)}`}>{formatPctKnown(pct)}</strong>
                                        {kittyHead?.target != null && ` of ${compactRs(kittyHead.target)} base-tier target`}
                                    </span>
                                    <AchieveBar pct={pct} />
                                </span>
                            ),
                        },
                        { key: 'coverage', label: 'Targets', value: describeTargetCoverage(kittyHead?.coverage) },
                    ]} />
                <MobileDataCard title="Accounts" meta="Account counts for the month"
                    fields={[
                        { key: 'new', label: 'New accounts', value: countText(summary?.newAccounts) },
                        { key: 'pre', label: 'Pre-matured accounts · pre_acc_total', value: countText(summary?.preMaturedAccounts) },
                        { key: 'net', label: 'Net accounts · net_acc_total', value: countText(summary?.netAccounts) },
                    ]} />
                <MobileDataCard title="Kitty amounts" meta={JEWELDB_AMOUNTS}
                    fields={[
                        { key: 'pre', label: 'Pre-matured · pre_value_total', value: sourceAmount(summary?.preMaturedValue, 'pre_value_total') },
                        { key: 'net', label: 'Net · net_value_total', value: sourceAmount(summary?.netValue, 'net_value_total') },
                        {
                            key: 'collection',
                            label: 'Collection · collection_value',
                            value: collectionStatus === 'storage_not_configured' ? 'Source not configured' : sourceAmount(summary?.collectionValue, 'collection_value'),
                        },
                    ]} />
                {/* D-Main-Dashboard-mobile-39-7 (owner answer): "Redeemed into
                    bills" only when the API says the source is available; the
                    unconfirmed meaning is never stated over "Source not
                    configured", and no bill count is invented. */}
                <MobileDataCard title="Linked invoice sales" meta={linked?.available === true ? 'Redeemed into bills' : undefined}
                    fields={[
                        {
                            key: 'linked',
                            label: 'Linked invoice sales',
                            value: linked?.available === true && isKnown(linked.value) ? amount(linked.value) : 'Source not configured',
                        },
                        {
                            key: 'showrooms',
                            label: 'Showrooms with Kitty records',
                            value: isCount(summary?.observedShowrooms) && isCount(summary?.showrooms)
                                ? `${fullN(summary.observedShowrooms)} of ${fullN(summary.showrooms)}` : 'No data',
                        },
                        ...(isCount(summary?.unattributedRows) && Number(summary.unattributedRows) > 0
                            ? [{ key: 'unattributed', label: 'Rows without a showroom', value: `${fullN(summary.unattributedRows)} not in any showroom total` }]
                            : []),
                    ]} />
            </ResponsiveGrid>
        </>
    );
};

/* ─── Category buckets ─────────────────────────────────────────────────── */

const bucketWeight = (bucket, entry) => {
    if (!entry || typeof entry !== 'object') return null;
    const field = bucket.unit === 'ct' ? 'dmd_carat' : 'net_weight_g';
    if (!Object.hasOwn(entry, field)) return null;
    return isCount(entry[field]) ? `${fullN(entry[field], bucket.unit === 'ct' ? 2 : 1)} ${bucket.unit}` : 'No weight data';
};

/** Five cells (Gold Plain, Diamond, Antique / PJWS, Others, Unclassified) and a
 *  TOTAL row, in the shared category-grid classes. Unknown amounts read
 *  "No data", an unknown share "Not available"; nothing reads ₹0 unless it is.
 *  A null pieceLabel hides the line counts (a source that has none). */
export const CategoryBucketGrid = ({ buckets = [], totalValue = null, totalPieces = null,
    pieceLabel = 'source lines', pieceShortLabel = 'source lines', totalShare = null }) => {
    const bySlug = new Map((buckets || []).filter(Boolean).map((entry) => [entry.slug, entry]));
    return (
        <div className="sales-cat-grid" data-category-buckets="5">
            {REPORT_BUCKETS.map((bucket) => {
                const entry = bySlug.get(bucket.slug);
                const value = isKnown(entry?.value) ? Number(entry.value) : null;
                const pct = isCount(entry?.pct) ? Number(entry.pct) : null;
                const pieces = isCount(entry?.pieces) ? Number(entry.pieces) : null;
                const weight = bucketWeight(bucket, entry);
                const color = CAT_COLOR(bucket.slug);
                return (
                    <div className="sales-cat-grid__cell" key={bucket.slug} data-bucket={bucket.slug} style={{ '--sales-cat-color': color }}>
                        <div className="sales-cat-grid__cell-head">
                            <span className="sales-cat-grid__dot" aria-hidden style={{ background: color }} />
                            <strong>{bucket.label}</strong>
                            <span className="sales-cat-grid__cell-pct">{pct == null ? 'Not available' : `${pct.toFixed(1)}%`}</span>
                        </div>
                        <div className="sales-cat-grid__cell-value" title={value == null ? 'No observed amount' : fullRs(value)}>
                            {value == null ? 'No data' : compactRs(value)}
                        </div>
                        {(pieceLabel || weight) && (
                            <div className="sales-cat-grid__cell-meta">
                                {pieceLabel && `${pieces == null ? 'No data' : fullN(pieces)} ${pieceLabel}`}
                                {pieceLabel && weight && ' · '}
                                {weight && <span data-category-weight={bucket.slug}>{weight}</span>}
                            </div>
                        )}
                        {bucket.slug === 'unclassified' && (
                            <div className="sales-cat-grid__cell-meta">No main category mapped · counted in the total, never dropped</div>
                        )}
                    </div>
                );
            })}
            <div className="sales-cat-grid__total">
                <span className="sales-cat-grid__total-label">TOTAL</span>
                <strong className="sales-cat-grid__total-value" title={isKnown(totalValue) ? fullRs(totalValue) : 'No observed amount'}>
                    {moneyText(totalValue)}
                </strong>
                <span className="sales-cat-grid__total-meta">
                    {[...(pieceShortLabel ? [`${isCount(totalPieces) ? fullN(totalPieces) : 'No data'} ${pieceShortLabel}`] : []),
                        ...(isCount(totalShare) ? [`${Number(totalShare).toFixed(1)}%`] : [])].join(' · ')}
                </span>
            </div>
        </div>
    );
};

/** The category split of a /sales/pulse or /sales/day window: the five
 *  buckets when the payload carries them, otherwise the four canonical
 *  buckets with Unclassified disclosed inside Others (an older payload). */
export const DashboardCategoryGrid = ({ report, totals }) => {
    const shared = { totalValue: totals?.value ?? null, totalPieces: totals?.pieces ?? null,
        pieceLabel: 'source lines', pieceShortLabel: 'source lines', totalShare: Number(totals?.value) > 0 ? 100 : null };
    if (Array.isArray(report?.buckets)) return <CategoryBucketGrid buckets={report.buckets} {...shared} />;
    return <SalesCategoryGrid preserveMissing animateValues={false} byCategory={report?.byCategory || []} {...shared} />;
};

/* ─── FTD · For The Day (owner decision OQ-01) ─────────────────────────── */

const validDay = (value) => typeof value === 'string' && DAY.test(value)
    && Number.isFinite(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

/** The default FTD: the last complete IST day before `today` (YYYY-MM-DD).
 *  Mirrors reportingDefaultFtdDate in backend/src/utils/reportingDates.js,
 *  which is also the /sales/pulse asOf default; the browser needs its own copy
 *  to fill the filter before any request. Change both together (the backend
 *  rule is pinned in backend/test/reportingDates.test.js). */
export const ftdDefaultDate = (today) => {
    if (!validDay(today)) return null;
    const previous = new Date(`${today}T00:00:00Z`);
    previous.setUTCDate(previous.getUTCDate() - 1);
    return previous.toISOString().slice(0, 10);
};

/** A user-facing message for an unusable FTD date, or null. */
export const ftdDateError = (value, today) => {
    if (!validDay(value)) return 'Choose a valid FTD date.';
    if (validDay(today) && value > today) return 'The FTD date cannot be after today in India.';
    return null;
};

/** The FTD report of a /sales/pulse response: `ftd` when the server returns
 *  it; a one-day range report is the same thing by construction. */
export const ftdReportOf = (data, date) => {
    if (data?.ftd) return data.ftd;
    const window = data?.thisMtd?.window;
    return window?.from === date && window?.to === date ? data : null;
};

/** The FTD request: that one day, with asOf set so the server returns `ftd`. */
export const ftdPulseParams = (date, branchCodes) => ({ from: date, to: date, asOf: date, branchCodes });

/** FTD in the shared report filters: the date lives in the URL (`ftd`), is
 *  applied with the other filters and resets with them. No `ftd` in the URL
 *  means the default, yesterday in IST. */
export const useFtdFilter = ({ filters, today }) => {
    const [params, setParams] = useSearchParams();
    const fallback = ftdDefaultDate(today);
    const chosen = params.get('ftd');
    const date = chosen || fallback;
    const error = ftdDateError(date, today);
    /* The default FTD is not part of the applied value, so resetting (or
       choosing yesterday again) never leaves the filters looking unapplied. */
    const custom = Boolean(chosen) && chosen !== fallback;
    const value = useMemo(() => (custom ? { ...filters, ftd: chosen } : filters), [filters, custom, chosen]);
    const onApply = useCallback((next) => {
        /* No ftd in the draft means the default date. */
        const { ftd = fallback, ...rest } = next || {};
        if (reportingFilterError(rest, today) || ftdDateError(ftd, today)) return false;
        setParams((previous) => {
            const merged = writeReportingFilters(previous, rest);
            if (!ftd || ftd === fallback) merged.delete('ftd');
            else merged.set('ftd', ftd);
            return merged;
        });
        return true;
    }, [fallback, setParams, today]);
    const onReset = useCallback(() => {
        setParams((previous) => {
            const merged = writeReportingFilters(previous, { ...reportingRange('mtd', today), branchCodes: [] });
            merged.delete('ftd');
            return merged;
        });
    }, [setParams, today]);
    const renderFields = useCallback(({ draft, setDraft }) => (
        <div data-date-field="ftd">
            <AppDatePicker label="FTD date" value={draft.ftd || fallback} max={today}
                hint="For The Day: one IST business date, shown beside Today and MTD"
                error={ftdDateError(draft.ftd || fallback, today) || undefined}
                onChange={(ftd) => setDraft((current) => {
                    const rest = { ...current };
                    delete rest.ftd;
                    return ftd && ftd !== fallback ? { ...rest, ftd } : rest;
                })} />
        </div>
    ), [fallback, today]);
    return { date, error, value, onApply, onReset, renderFields, additionalActiveCount: custom ? 1 : 0 };
};

/* '17-Aug', or '17-Aug-2025' when the year differs from the FTD's. */
const shortDay = (value, sameYearAs) => {
    const text = prettyDate(value);
    return value?.slice(0, 4) === sameYearAs?.slice(0, 4) ? text.slice(0, 6) : text;
};

const FTD_COMPARISONS = [['mom', 'lmMtd', 'same date last month'], ['yoy', 'lyMtd', 'same date last year']];

/** Same-showroom deltas against the same date last month and last year. */
const ftdDeltas = (report, date) => FTD_COMPARISONS.flatMap(([kind, previousKey, name]) => {
    const entry = report?.comparable?.[kind];
    if (!entry || entry.basis === 'comparison-unavailable' || entry.window?.available === false
        || !isCount(entry.growth?.value) || !entry.window?.from) return [];
    const showrooms = plural(entry.branchCount ?? 0, 'showroom');
    return [{
        value: entry.growth.value,
        label: `vs ${shortDay(entry.window.from, date)} · ${showrooms}`,
        title: `${formatPctKnown(entry.growth.value)} = (${moneyTitle(entry.thisMtd?.value)} − ${moneyTitle(entry[previousKey]?.value)}) ÷ ${moneyTitle(entry[previousKey]?.value)} over ${showrooms} observed on both days · ${name} ${prettyDate(entry.window.from)} IST`,
    }];
});

/** The FTD card: one IST business date with the selected period's contract
 *  (totals, coverage and same-showroom comparisons with the same date last
 *  month and last year). It never stands in for Today, MTD, FYTD or YTD.
 *
 *  `status` rides into KpiCard's status slot: the Main Dashboard puts the FTD
 *  date picker there (D-Main-Dashboard-desktop-1-2), the Sales Dashboard
 *  passes none. `stacked` picks that page's two-line sub and its wording; the
 *  Sales Dashboard keeps the one-line sub it has always had. The two pages
 *  differ in those two props only — there is no second FTD card
 *  (DESIGN-R2-G1-FU5). */
export const FtdKpiCard = ({ query, date, dateError = null, ownSales = false, icon, status, stacked = false }) => {
    const report = dateError ? null : ftdReportOf(query?.data, date);
    const totals = report?.thisMtd?.totals;
    const coverage = report?.thisMtd?.coverage;
    const observed = Number(totals?.pieces) > 0;
    const failed = Boolean(dateError) || Boolean(query?.error && !query?.data);
    const value = failed ? 'Not available' : observed ? moneyText(totals.value) : report ? 'No observed sales' : 'No data';
    const coverageText = isCount(coverage?.eligibleShowrooms) && isCount(coverage?.observedShowrooms)
        ? `${fullN(coverage.observedShowrooms)} of ${fullN(coverage.eligibleShowrooms)} open showrooms sent sales` : null;
    const dayText = stacked
        ? `${prettyDate(date)} · one complete business day · IST`
        : `${prettyDate(date)} · one IST business day`;
    const figures = [
        ...(observed ? [`${countText(totals.bills)} bills`, `avg ${moneyText(totals.avgTicket)}`] : []),
        ...(coverageText ? [coverageText] : []),
        ...(query?.error && !query?.data ? ['could not load'] : []),
    ];
    const sub = dateError ? dateError
        : stacked ? (
            <span className="dbx-kpi-lines">
                <span>{dayText}</span>
                {figures.length > 0 && <span>{figures.join(' · ')}</span>}
            </span>
        ) : [dayText, ...figures].join(' · ');
    return (
        <KpiCard accent="neutral" icon={icon} data-ftd={date} status={status}
            label={`FTD · For the day${ownSales ? ' · My sales' : ''}`}
            loading={!dateError && Boolean(query?.loading)}
            value={value}
            /* D-Main-Dashboard-desktop-1-18: a reason there is no figure is
               quiet muted body text, never the display-size headline. */
            missing={NOT_A_FIGURE.includes(value)}
            title={failed ? (dateError || 'FTD sales could not load') : observed ? moneyTitle(totals.value) : 'Complete source coverage is not verified'}
            sub={sub}
            deltas={failed ? [] : ftdDeltas(report, date)} />
    );
};
