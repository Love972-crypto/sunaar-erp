/* DashboardParts — the reporting parts the Main and Sales dashboards both
 * mount, so the two pages show the same figures in the same words (W4-02,
 * W8-06; moved out of ShowroomTargetTable.jsx by U161, no behaviour change):
 *   - healthClass, AchieveBar  achievement health colour and bar
 *   - SalesHeadGrid      Sales by head: the [data-head-col] grid both
 *                        dashboards mount (owner batch 13, OB-26)
 *   - KittyMtd           the Kitty cards both dashboards mount, gross new
 *                        Kitty value as the headline (OQ-13, OB-26)
 *   - CategoryBucketGrid / DashboardCategoryGrid  the five reporting buckets
 *                        (Unclassified on its own, never folded into Others)
 *   - FtdKpiCard, useFtdFilter  FTD · For the day (OQ-01): one IST business
 *                        date beside Today and MTD, chosen in the filters
 *   - the reporting formatters the showroom target table shares with them
 *     (unknown amounts read "No data", never ₹0).
 * TargetHeadKpi and KittyOverview were DELETED here on 21-Sep-2026 (OB-26
 * step 3): no page mounted them once both dashboards moved onto SalesHeadGrid
 * and KittyMtd, and two implementations of one figure is exactly what the
 * owner's decision removed. Their source pins moved onto the shared parts.
 * Kitty is a monthly source and is never added to Total Sales; Kitty fields
 * whose meaning the owner has not confirmed keep their source names and read
 * 'as recorded in JewelDB'. Styles: dashboard.css (.dbx-* only) and the shared
 * category-grid classes.
 */
import { useCallback, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { DisclosureButton, ResponsiveGrid } from '../shared/index.js';
import { RecordList, Stat } from '../../anvatrix/Data.jsx';
import { DateField } from '../../anvatrix/Fields.jsx';
import { IconChevR } from '../ui/Icons.jsx';
import { CAT_COLOR, SalesCategoryGrid } from './SalesCadenceParts.jsx';
import { compactRs, formatPctKnown, fullN, fullRs, prettyDate } from '../../utils/numberFormat.js';
import { reportingFilterError, reportingRange, writeReportingFilters } from '../../utils/salesReporting.js';
import { describeTargetCoverage, isTargetConfigured, summarizeTargetHead, toPaise } from '../../utils/targetReporting.js';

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

/* ─── Sales by head — the shared head-column grid (OB-26) ──────────────── */

/* The four heads beside Total sales: the pulse bucket slug, the target head
   (none for Gold plain and Others: owner answer, no invented targets) and
   the weight field the bucket reports. */
export const SALES_HEADS = [
    { slug: 'gold-plain', label: 'Gold plain', head: null, weight: 'net_weight_g', unit: 'g net weight', digits: 1 },
    { slug: 'diamond-jewellery', label: 'Diamond', head: 'diamond', weight: 'dmd_carat', unit: 'ct diamond weight', digits: 2 },
    { slug: 'pjws', label: 'Antique / PJWS', head: 'antique', weight: 'net_weight_g', unit: 'g net weight', digits: 1 },
    { slug: 'others', label: 'Others', head: null, weight: 'net_weight_g', unit: 'g net weight', digits: 1 },
];
const OLD_BUCKET_SLUGS = { diamond: 'diamond-jewellery', other: 'others' };
/** The pulse's five buckets (or an older payload's four categories) by slug. */
export const bucketsBySlug = (report) => {
    const source = Array.isArray(report?.buckets) ? report.buckets : Array.isArray(report?.byCategory) ? report.byCategory : [];
    return new Map(source.filter(Boolean).map((entry) => [OLD_BUCKET_SLUGS[entry.slug] || entry.slug, entry]));
};
/** Weight when the bucket reports it, else its source lines; never 0 for unknown. */
const headBucketMeta = (spec, entry) => {
    if (entry && Object.hasOwn(entry, spec.weight)) {
        return isCount(entry[spec.weight]) ? `${fullN(entry[spec.weight], spec.digits)} ${spec.unit}` : 'No weight data';
    }
    return isCount(entry?.pieces) ? `${fullN(entry.pieces)} source lines` : 'Source lines not reported';
};

/* Category mix of a /sales/pulse window: the five reporting buckets (an older
   payload's four categories, Unclassified inside Others), in grid order. A
   share the payload does not give is derived from value ÷ total; with neither
   it reads "Not available", never 0%. */
const MIX_SLUGS = { diamond: 'diamond-jewellery', other: 'others' };
const MIX_ORDER = REPORT_BUCKETS.map((bucket) => bucket.slug);
const mixName = (slug) => REPORT_BUCKETS.find((bucket) => bucket.slug === slug)?.label || slug;
const shareText = (pct) => (pct === null ? 'Not available' : `${pct.toFixed(1)}%`);
const mixRank = (slug) => (MIX_ORDER.includes(slug) ? MIX_ORDER.indexOf(slug) : MIX_ORDER.length);
export const categoryMix = (report, totalValue) => {
    const source = Array.isArray(report?.buckets) ? report.buckets : Array.isArray(report?.byCategory) ? report.byCategory : [];
    const total = isKnown(totalValue) && Number(totalValue) > 0 ? Number(totalValue) : null;
    return source.filter(Boolean).map((entry) => {
        const value = isKnown(entry.value) ? Number(entry.value) : null;
        const share = isCount(entry.pct) ? Number(entry.pct) : value !== null && total !== null ? (value / total) * 100 : null;
        return { slug: MIX_SLUGS[entry.slug] || entry.slug, share };
    }).sort((a, b) => mixRank(a.slug) - mixRank(b.slug));
};

/** A stacked bar of the category shares (role img, every share in its
 *  label) and a legend with dots. Slices use the category tokens. */
const CategoryMix = ({ rows, range }) => {
    const slices = rows.filter((row) => row.share !== null && row.share > 0);
    if (slices.length === 0) return null;
    const summary = rows.map((row) => `${mixName(row.slug)} ${shareText(row.share)}`).join(', ');
    return (
        <div className="dbx-mix">
            <div className="dbx-mix__bar" role="img" aria-label={`Category mix, ${range}: ${summary}`}>
                {slices.map((row) => (
                    <span key={row.slug} className="dbx-mix__slice" data-mix={row.slug}
                        style={{ flexGrow: row.share, background: CAT_COLOR(row.slug) }} />
                ))}
            </div>
            <ul className="dbx-mix__legend" aria-hidden="true">
                {rows.map((row) => (
                    <li key={row.slug}>
                        <span className="dbx-mix__dot" style={{ background: CAT_COLOR(row.slug) }} />
                        {mixName(row.slug)} {shareText(row.share)}
                    </li>
                ))}
            </ul>
        </div>
    );
};

const signedPct = (value) => `${Number(value) > 0 ? '+' : ''}${formatPctKnown(value)}`;

/** Sales by head (D-Main-Dashboard-desktop-1-3, owner answer): Total sales for
 *  the applied window with its sale target, bills, average bill, the
 *  same-showroom comparisons and the category mix, then Gold plain, Diamond,
 *  Antique / PJWS and Others. Diamond and Antique / PJWS carry their head
 *  targets; Gold plain and Others have no target head and read "Target not
 *  set". Achievement = Σ known actual ÷ Σ base-tier target (OQ-13).
 *
 *  Owner decision, batch 13 (DESIGN-R2-G1-FU10 / OB-26): this is the ONE
 *  implementation both the Main Dashboard and the Sales Dashboard mount, so a
 *  head can never read differently on the two pages. Head summaries and the
 *  footnote are derived here from the SAME `stores` payload both pages pass,
 *  never recomputed per page. Missing data says why it is missing and is never
 *  shown as ₹0.
 *
 *  `hasReport` is "a sales payload arrived", `observed` is "it had source
 *  lines": the two are different reasons for a missing amount and read
 *  differently. */
export const SalesHeadGrid = ({
    report = null, hasReport = false, totals = null, observed = false,
    stores = NO_STORES, targetState = 'ready', targetScope = '',
    ownSalesLabel = '', mixRange = '', notes = [], deltas = [],
}) => {
    const buckets = bucketsBySlug(report);
    const summaryOf = (slug) => summarizeTargetHead(stores, null, slug);
    const headConfigured = (slug) => stores.some((store) => isTargetConfigured(store.heads?.[slug]));
    const saleSummary = summaryOf('sale');
    const headAmount = (value) => (observed ? moneyText(value) : hasReport ? 'No observed sales' : 'No data');
    const headAmountTitle = (value) => (observed ? moneyTitle(value)
        : hasReport ? 'No invoice source lines were observed in this period' : 'No data');
    const avgBillKnown = observed && Number(totals?.bills) > 0;
    const unclassified = buckets.get('unclassified');
    const hasFiveBuckets = Array.isArray(report?.buckets);
    const headTargetSum = ['diamond', 'antique'].map((slug) => summaryOf(slug)?.target).filter((value) => isKnown(value));
    const headTargetsText = targetState === 'ready' && headTargetSum.length > 0 && isKnown(saleSummary?.target)
        ? `head targets (${compactRs(headTargetSum.reduce((sum, value) => sum + Number(value), 0))}) are set separately from showroom totals (${compactRs(saleSummary.target)})`
        : 'head targets are set separately from showroom totals';
    /* The reconciliation is only claimed when the unclassified amount is known:
       reportNumber/strictSum return null when a source row has a NULL amount,
       and an unknown count never prints as 0 (the never-₹0 rule). */
    const unclassifiedLines = isCount(unclassified?.pieces)
        ? plural(unclassified.pieces, 'unclassified line') : 'unclassified lines not reported';
    const unclassifiedText = !hasFiveBuckets ? 'unclassified sales are inside Others in this payload'
        : !isKnown(unclassified?.value)
            ? `unclassified sales not reported, so the head sales cannot be reconciled with Total sales · ${unclassifiedLines}`
            : Number(unclassified.value) !== 0
                ? `head sales plus ${compactRs(unclassified.value)} unclassified (${isCount(unclassified.pieces) ? plural(unclassified.pieces, 'line') : 'lines not reported'}, no main category) add up to Total sales`
                : `head sales add up to Total sales · ${unclassifiedLines}`;
    /* The target window and the achievement rule are stated ONCE, in the
       showroom table's footnote (D-Main-Dashboard-desktop-1-14): this footnote
       keeps only what is specific to the heads. */
    const footnote = [
        unclassifiedText.charAt(0).toUpperCase() + unclassifiedText.slice(1),
        'Antique and PJWS are one head',
        headTargetsText,
        'Gold plain and Others have no target head',
        'Kitty is reported in its own section, never in Total sales',
    ].join(' · ');
    return (
        <>
            <ResponsiveGrid mobile={1} tablet={2} desktop={4} className="dbx-headgrid" role="list" aria-label="Sales by head">
                <div className="dbx-headcol dbx-headcol--total" data-head-col="total" role="listitem">
                    <span className="dbx-headcol__label">{`Total sales${ownSalesLabel}`}</span>
                    <span className="dbx-headcol__value" title={headAmountTitle(totals?.value)}>{headAmount(totals?.value)}</span>
                    <HeadTarget state={targetState} summary={saleSummary} configured={headConfigured('sale')} suffix={targetScope} />
                    <span className="dbx-headcol__meta">
                        {[avgBillKnown ? `${countText(totals.bills)} bills · avg ${moneyText(totals.avgTicket)}`
                            : hasReport && !observed ? 'No observed bills' : 'Bills: Not available',
                            ...notes].join(' · ')}
                        {deltas.map((delta) => (
                            <span key={delta.label} className={`dbx-delta dbx-delta--${Number(delta.value) >= 0 ? 'up' : 'down'}`} title={delta.title}>
                                {' · '}<strong>{signedPct(delta.value)}</strong>{` ${delta.label}`}
                            </span>
                        ))}
                    </span>
                    {observed && <CategoryMix rows={categoryMix(report, totals?.value)} range={mixRange} />}
                </div>
                {SALES_HEADS.map((spec) => {
                    const entry = buckets.get(spec.slug);
                    const summary = spec.head ? summaryOf(spec.head) : null;
                    return (
                        <div key={spec.slug} className="dbx-headcol" data-head-col={spec.slug} role="listitem">
                            <span className="dbx-headcol__label">
                                <span className="dbx-mix__dot" aria-hidden="true" style={{ background: CAT_COLOR(spec.slug) }} />
                                {spec.label}
                            </span>
                            <span className="dbx-headcol__value"
                                title={observed ? (isKnown(entry?.value) ? fullRs(entry.value) : 'No observed amount') : headAmountTitle(entry?.value)}>
                                {headAmount(entry?.value)}
                            </span>
                            <HeadTarget state={spec.head ? targetState : 'ready'} summary={summary}
                                configured={spec.head ? headConfigured(spec.head) : false} suffix={targetScope} />
                            <span className="dbx-headcol__meta">{headBucketMeta(spec, entry)}</span>
                        </div>
                    );
                })}
            </ResponsiveGrid>
            <p className="dbx-report-note dbx-headgrid__note">{footnote}.</p>
        </>
    );
};

/* ─── Kitty · the shared IST stamp ────────────────────────────────────── */

const IST_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' });
const IST_CLOCK = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** '14-Sep-2026 06:12 IST', or null for a missing or unreadable instant. */
const istStamp = (at) => {
    if (at == null || at === '') return null;
    const date = new Date(at);
    return Number.isFinite(date.getTime()) ? `${prettyDate(IST_DAY.format(date))} ${IST_CLOCK.format(date)} IST` : null;
};

/* ─── Kitty · MTD — the shared Kitty cards (OB-26) ─────────────────────── */

/** Status meta in a card header (Kitty sync / showroom-total notes). */
const StatusChip = ({ tone = 'provenance', children, ...rest }) => {
    const color = tone === 'danger' ? 'var(--danger)'
        : tone === 'success' ? 'var(--success)'
            : tone === 'warning' ? 'var(--warning)'
                : tone === 'info' ? 'var(--info)'
                    : undefined;
    return (
        <span className="ax-list-meta" style={color ? { color } : undefined} {...rest}>
            {children}
        </span>
    );
};

/** The Kitty figures (owner answer, D-Main-Dashboard-desktop-1-5): gross new
 *  value with its target is the headline (OQ-13); new accounts (each queues a
 *  thank-you call, OQ-02); collections and linked invoice sales keep their
 *  source names until the owner confirms their meaning; pre-matured and net
 *  values sit behind a disclosure. Nothing here is added to Total Sales.
 *
 *  Owner decision, batch 13 (DESIGN-R2-G1-FU10 / OB-26): the Main Dashboard
 *  and the Sales Dashboard both mount THIS component, so the gross new Kitty
 *  value can never read differently on the two pages. */
export const KittyMtd = ({ targets, kittyHead, compact = false }) => {
    const [open, setOpen] = useState(false);
    const summary = targets?.kittySummary || null;
    const kittyStatus = summary?.status?.kitty;
    const collectionStatus = summary?.status?.collection;
    const synced = istStamp(targets?.kittySyncedAt ?? summary?.syncedAt);
    const sourceState = kittyStatus === 'storage_not_configured' ? 'Kitty source not configured'
        : kittyStatus === 'month_not_started' ? 'Month not started' : null;
    const configured = (targets?.stores || NO_STORES).some((store) => isTargetConfigured(store.heads?.kitty));
    const linked = summary?.linkedInvoiceSales;
    const linkedAvailable = linked?.available === true && isKnown(linked.value);
    const collectionMissing = collectionStatus === 'storage_not_configured' || !isKnown(summary?.collectionValue);
    const showroomTotal = targets?.storeScope?.viewerSalesScope === 'own_sales';
    const sourceAmount = (value, field) => (
        <span title={`${isKnown(value) ? fullRs(value) : 'No data'} · ${field} ${JEWELDB_SOURCE}`}>{moneyText(value)}</span>
    );
    const showroomsText = isCount(summary?.observedShowrooms) && isCount(summary?.showrooms)
        ? `${fullN(summary.observedShowrooms)} of ${fullN(summary.showrooms)}` : 'No data';
    const collectionValue = collectionStatus === 'storage_not_configured'
        ? 'Source not configured' : sourceAmount(summary?.collectionValue, 'collection_value');
    const linkedLabel = linkedAvailable ? 'Redeemed into bills' : 'Linked invoice sales';
    const linkedValue = linkedAvailable ? moneyText(linked.value) : 'Source not configured';
    /* Redeemed Kitty value is ALREADY inside invoice sales, so the provenance
       travels with the figure: the desktop card carries it as the sub-line, the
       phone card inside the field value, because a reader who sees the amount
       alone can add it to Total Sales twice. */
    const linkedNote = [...(isCount(linked?.bills) ? [plural(linked.bills, 'bill')] : []), 'already counted in invoice sales'].join(' · ');
    const chips = (
        <div className="dbx-kitty-mtd__chips">
            <StatusChip data-kitty-synced={synced ? 'yes' : 'no'}>{synced ? `Kitty synced ${synced}` : 'Kitty sync time unavailable'}</StatusChip>
            {showroomTotal && <StatusChip>{`${targets?.storeScope?.label || 'Showroom total (all RSOs)'} · your whole showroom`}</StatusChip>}
        </div>
    );
    /* Pre-matured and net keep their JewelDB source names and stay behind the
       disclosure (owner answer, D-Main-Dashboard-desktop-1-5). On a phone the
       showroom count is already on the card above, so it is not repeated. */
    const sourceFields = [
        { key: 'pre-value', label: 'Pre-matured · pre_value_total', value: sourceAmount(summary?.preMaturedValue, 'pre_value_total') },
        { key: 'pre-accounts', label: 'Pre-matured accounts · pre_acc_total', value: countText(summary?.preMaturedAccounts) },
        { key: 'net-value', label: 'Net · net_value_total', value: sourceAmount(summary?.netValue, 'net_value_total') },
        { key: 'net-accounts', label: 'Net accounts · net_acc_total', value: countText(summary?.netAccounts) },
        ...(compact ? [] : [{ key: 'showrooms', label: 'Showrooms with Kitty records', value: showroomsText }]),
        ...(isCount(summary?.unattributedRows) && Number(summary.unattributedRows) > 0
            ? [{ key: 'unattributed', label: 'Rows without a showroom', value: `${fullN(summary.unattributedRows)} not in any showroom total` }]
            : []),
    ];
    const disclosure = (
        <>
            <DisclosureButton className="dbx-disclosure" expanded={open} controls="dbx-kitty-source" onClick={() => setOpen((value) => !value)}>
                <IconChevR size={13} />
                {open ? 'Hide Kitty source fields' : compact ? 'More Kitty fields' : 'Show Kitty source fields'}
            </DisclosureButton>
            <div id="dbx-kitty-source" hidden={!open}>
                <RecordList
                    items={[{
                        id: 'kitty-source-fields',
                        title: 'Kitty source fields',
                        meta: JEWELDB_AMOUNTS,
                        facts: sourceFields.map((field) => ({
                            k: field.label,
                            v: field.value ?? 'No data',
                        })),
                    }]}
                />
            </div>
        </>
    );

    /* Phones: gross new Kitty as Stat, details as RecordList — Kitty stays
       its own block, never inside Total sales. */
    if (compact) {
        return (
            <div className="dbx-kitty-mtd">
                {chips}
                <div className="dbx-kitty-kpi dbx-kitty-kpi--headline" data-kitty="gross" title={moneyTitle(summary?.grossNewValue)}>
                    <Stat
                        label="Gross new Kitty value"
                        value={isKnown(summary?.grossNewValue) ? moneyText(summary?.grossNewValue) : null}
                        missing={!isKnown(summary?.grossNewValue) ? 'No data' : null}
                        caption={(
                            <span className="dbx-kpi-lines">
                                <HeadTarget state="ready" summary={kittyHead} configured={configured} suffix=" base-tier target" />
                                {sourceState && <span>{sourceState}</span>}
                            </span>
                        )}
                    />
                </div>
                <RecordList
                    items={[{
                        id: 'kitty-mtd-facts',
                        title: 'Kitty details',
                        meta: 'Monthly source · not in Total sales',
                        facts: [
                            { k: 'New accounts opened', v: countText(summary?.newAccounts) },
                            { k: 'Collection · collection_value', v: collectionValue },
                            {
                                k: linkedLabel,
                                v: linkedAvailable
                                    ? <span title={moneyTitle(linked.value)}>{`${moneyText(linked.value)} · ${linkedNote}`}</span>
                                    : linkedValue,
                            },
                            { k: 'Showrooms with Kitty records', v: showroomsText },
                        ],
                    }]}
                />
                {disclosure}
            </div>
        );
    }
    return (
        <div className="dbx-kitty-mtd">
            {chips}
            <ResponsiveGrid mobile={1} tablet={2} desktop={4} className="dbx-kitty">
                <div className="dbx-kitty-kpi dbx-kitty-kpi--headline" data-kitty="gross" title={moneyTitle(summary?.grossNewValue)}>
                    <Stat
                        label="Gross new Kitty value"
                        value={isKnown(summary?.grossNewValue) ? moneyText(summary?.grossNewValue) : null}
                        missing={!isKnown(summary?.grossNewValue) ? 'No data' : null}
                        caption={(
                            <span className="dbx-kpi-lines">
                                <HeadTarget state="ready" summary={kittyHead} configured={configured} suffix=" target" />
                                {sourceState && <span>{sourceState}</span>}
                            </span>
                        )} />
                </div>
                <div className="dbx-kitty-kpi" data-kitty="accounts">
                    <Stat
                        label="New accounts opened"
                        value={isCount(summary?.newAccounts) ? countText(summary?.newAccounts) : null}
                        missing={!isCount(summary?.newAccounts) ? 'No data' : null}
                        caption="Each one queues a thank-you call for the enrolling RSO" />
                </div>
                <div className="dbx-kitty-kpi" data-kitty="collections">
                    <Stat
                        label="Collection · collection_value"
                        value={collectionMissing ? null : collectionValue}
                        missing={collectionMissing ? collectionValue : null}
                        caption={`Amount ${JEWELDB_SOURCE} · meaning not yet confirmed`} />
                </div>
                {/* D-Main-Dashboard-mobile-39-7 (owner answer): the redeemed meaning
                    is stated only when the API says the source is available; over
                    'Source not configured' there is no sub-line asserting it. */}
                <div className="dbx-kitty-kpi" data-kitty="linked" title={linkedAvailable ? moneyTitle(linked.value) : 'The linked invoice sales source is not connected yet'}>
                    <Stat
                        label={linkedLabel}
                        value={linkedAvailable ? linkedValue : null}
                        missing={!linkedAvailable ? linkedValue : null}
                        caption={linkedAvailable ? linkedNote : undefined} />
                </div>
            </ResponsiveGrid>
            {disclosure}
        </div>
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
            <DateField label="FTD date" value={draft.ftd || fallback} max={today}
                help="For The Day: one IST business date, shown beside Today and MTD"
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
    const loading = !dateError && Boolean(query?.loading);
    const figureMissing = NOT_A_FIGURE.includes(value);
    return (
        <div className="dbx-ftd-stat" data-ftd={date} title={failed ? (dateError || 'FTD sales could not load') : observed ? moneyTitle(totals.value) : 'Complete source coverage is not verified'}>
            {status ? <div className="dbx-ftd-stat__status">{status}</div> : null}
            {icon && !status ? <div className="dbx-ftd-stat__icon" aria-hidden>{icon}</div> : null}
            <Stat
                label={`FTD · For the day${ownSales ? ' · My sales' : ''}`}
                value={loading || figureMissing ? null : value}
                missing={loading ? 'Loading…' : figureMissing ? value : null}
                caption={loading ? null : sub} />
            {!failed && !loading && ftdDeltas(report, date).map((delta) => (
                <span key={delta.label} className="dbx-ftd-delta" title={delta.title}>{formatPctKnown(delta.value)} {delta.label}</span>
            ))}
        </div>
    );
};
