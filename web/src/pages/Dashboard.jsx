/* Home Dashboard — the first screen after login, built to the approved
 * design canvas (Main Dashboard, desktop and mobile).
 *
 * Every section loads, fails and retries on its own (owner decision OQ-18),
 * so a slow or failed target read never hides the sales figures:
 *  - Period cards (D-Main-Dashboard-desktop-1-2): Today (/sales/day, a
 *    'Partial day' chip while the day is still trading, the feed time and how
 *    many open showrooms sent bills so far), FTD · For the day (one IST
 *    business date, default yesterday, OQ-01; its date picker sits in the
 *    card header and writes the URL 'ftd' param) and MTD · Month to date
 *    (days elapsed, sale achievement against the base-tier target, showrooms
 *    with sales and bills). MTD stays live through today (owner answer,
 *    D-Main-Dashboard-desktop-1-19), labelled "Includes today till HH:MM".
 *    Under 768px the three cards are one tab group.
 *  - Sales by head (D-Main-Dashboard-desktop-1-3, owner answer): Total sales
 *    for the applied range with the sale target, bills, average bill,
 *    same-showroom comparisons and the category mix, then Gold plain,
 *    Diamond, Antique / PJWS and Others. Diamond and Antique / PJWS show their
 *    head targets; Gold plain and Others have no target head and read
 *    "Target not set". Achievement = Σ known actual ÷ Σ base-tier target
 *    (utils/targetReporting.js, OQ-13), never an average of percentages.
 *  - Kitty · MTD (D-Main-Dashboard-desktop-1-5, owner answer): gross new
 *    value with its target, new accounts, collections and linked invoice
 *    sales; amounts whose meaning is unconfirmed keep their JewelDB source
 *    names, pre-matured and net sit behind a disclosure, and Kitty is never
 *    added to Total Sales.
 *  - My targets (RSO only): the signed-in RSO's own heads from
 *    /targets/dashboard, in a section of its own so no sales read can hide
 *    them; the showroom-scope note sits above the period cards for the same
 *    reason.
 *  - Showroom performance: the shared ShowroomTargetTable, variant
 *    'performance' (expandable rows, fixed 15-row pages, observed total).
 *    A failed target read shows one alert with "Retry targets"; Kitty and
 *    Showroom performance read "Unavailable" (U093).
 *  - Business insights (super_admin / admin): shortfall and run-rate, returns,
 *    old gold received (payments GEP mode, never sales), customer ID
 *    conversion (customer IDs registered, never mixed with walk-ins; walk-in
 *    conversion from reception visits joins it once visits are imported,
 *    OQ-03) and a 13-month trend. Each founder figure fails on its own.
 * An RSO sees their own sales on the sales cards and their showroom's total,
 * labelled, on targets and Kitty. The showroom picker reads
 * /sales/reporting-roster (no fact scan) and the page never loads
 * /sales/insights. Missing data reads "No data" / "Not available", never ₹0.
 * Styles: styles/dashboard.css (.dbx namespace).
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { useAuth } from '../context/AuthContext.jsx';
import { usePageHeaderSet } from '../context/PageHeaderContext.jsx';
import { salesApi } from '../api/sales.js';
import { downloadBlob, targetsApi } from '../api/targets.js';
import { useApiQuery } from '../hooks/useApiQuery.js';
import { compactRs, compactRsLoss, fullN, fullRs, formatPctKnown, prettyDate, prettyMonth } from '../utils/numberFormat.js';
import { getApiErrorMessage } from '../utils/errorText.js';
import {
    AppButton, AppDatePicker, DisclosureButton, KpiCard, MobileDataCard, PageContainer, ResponsiveGrid, SectionCard,
    useCompactView,
} from '../components/shared/index.js';
import { SalesReportingFilters } from '../components/sales/SalesReportingFilters.jsx';
import { CAT_COLOR, SalesTrendLineChart } from '../components/sales/SalesCadenceParts.jsx';
import { ShowroomTargetTable, TARGET_HEADS } from '../components/sales/ShowroomTargetTable.jsx';
import {
    AchieveBar, FtdKpiCard, HeadTarget, JEWELDB_SOURCE, REPORT_BUCKETS, ftdDateError, ftdPulseParams, healthClass,
    useFtdFilter,
} from '../components/sales/DashboardParts.jsx';
import { useSalesReportingFilters } from '../hooks/useSalesReportingFilters.js';
import { businessToday, reportingRange, writeReportingFilters } from '../utils/salesReporting.js';
import {
    describeTargetCoverage, isTargetConfigured, remainingTargetDays, shortfallRunRate, summarizeTargetHead,
} from '../utils/targetReporting.js';
import {
    IconTrendUp, IconTarget, IconUserCheck,
    IconReports, IconRupee, IconDownload, IconRefresh, IconInfo, IconChevR,
} from '../components/ui/Icons.jsx';
import '../components/sales/sales-reporting-filters.css';

import '../styles/dashboard.css';

const NO_STORES = [];
const known = value => value !== null && value !== undefined && value !== '' && typeof value !== 'boolean' && Number.isFinite(Number(value));
const money = value => known(value) ? compactRs(value) : 'No data';
const moneyTitle = value => known(value) ? fullRs(value) : 'No data';
const count = value => known(value) ? fullN(value) : 'No data';
const plural = (value, word) => `${fullN(value)} ${word}${Number(value) === 1 ? '' : 's'}`;
const targetValue = value => known(value) ? money(value) : 'Target not set';
/* A KPI headline that is the REASON there is no figure, never a figure: the
   card then reads it as quiet muted text (KpiCard `missing`, design canvas
   .na, D-Main-Dashboard-mobile-39-9), so "No data" never looks like a number. */
const MISSING_VALUES = new Set(['No data', 'No observed sales', 'Not available', 'Not available for your role',
    'Source not configured', 'Target not set', 'Could not load · retry shortly']);
const isMissingValue = value => typeof value === 'string' && MISSING_VALUES.has(value);
/* Labels for the signed-in RSO's own heads; 'collection' matches the
   Achievement page. */
const RSO_HEAD_LABELS = { sale: 'Sale', diamond: 'Diamond', antique: 'Antique / PJWS', kitty: 'Kitty', collection: 'Collection' };
/* Founder flows (/sales/branches-trend `founderFlows`): the reason a figure is missing.
   'error' is one figure's failed read; the trend and the other figure still load. */
const flowUnavailable = (flows, part) => {
    if (!flows) return 'Not available';
    if (flows.available === false) return 'Not available for your role';
    if (part?.status === 'storage_not_configured') return 'Source not configured';
    if (part?.status === 'error') return 'Could not load · retry shortly';
    return null;
};

const istClock = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const validInstant = (at) => {
    if (at === null || at === undefined || at === '') return null;
    const date = new Date(at);
    return Number.isFinite(date.getTime()) ? date : null;
};
const istTime = (at) => {
    const date = validInstant(at);
    return date ? `${istClock.format(date)} IST` : null;
};
/* 'September' for '2026-09'; the month name alone, as the canvas reads. */
const monthNameFormat = new Intl.DateTimeFormat('en-IN', { month: 'long', timeZone: 'UTC' });
const monthNameOf = (month) => {
    const date = new Date(`${month}-01T00:00:00Z`);
    return Number.isFinite(date.getTime()) ? monthNameFormat.format(date) : 'the month';
};
const rangeLabel = (window) => (window?.from && window?.to ? `${prettyDate(window.from)} – ${prettyDate(window.to)}` : null);
/* "01-Jul–31-Jul-2026"; the start keeps its year when the window crosses one. */
const shortWindow = (window) => {
    if (!window?.from || !window?.to) return '';
    const from = prettyDate(window.from);
    return `${window.from.slice(0, 4) === window.to.slice(0, 4) ? from.slice(0, 6) : from}–${prettyDate(window.to)}`;
};
/* setUTCFullYear, because Date.UTC maps years 0-99 to 1900-1999. */
const monthEnd = (month) => {
    const [year, monthNumber] = month.split('-').map(Number);
    const end = new Date(0);
    end.setUTCFullYear(year, monthNumber, 0);
    return end.toISOString().slice(0, 10);
};

/* ─── Comparisons (same showrooms in both windows) ─────────────────────── */

const COMPARISON = { mom: { short: 'LM', previous: 'lmMtd' }, yoy: { short: 'LY', previous: 'lyMtd' } };
const comparisonUnavailable = (entry) => entry?.basis === 'comparison-unavailable' || entry?.window?.available === false;
/* An elapsed complete month compares with the complete month before, so a
   30-day month can sit against a 31-day one; the day counts say so instead
   of hiding it. A month still trading today compares the same days. */
const unequalDays = (window) => known(window?.elapsedDays) && known(window?.comparisonDays)
    && Number(window.elapsedDays) !== Number(window.comparisonDays);
const daysBasis = (window) => (unequalDays(window)
    ? `${fullN(window.elapsedDays)} days against ${fullN(window.comparisonDays)}` : null);

/** A delta pill only when the server compared like with like; its title
 *  states the basis so the percentage can be derived from the rupees. */
const comparisonDelta = (comparable, kind) => {
    const entry = comparable?.[kind];
    if (!entry || comparisonUnavailable(entry) || !known(entry.growth?.value)) return null;
    const { short, previous } = COMPARISON[kind];
    const showrooms = plural(entry.branchCount ?? 0, 'showroom');
    const window = rangeLabel(entry.window);
    const base = entry[previous]?.value;
    const days = daysBasis(entry.window);
    return {
        value: entry.growth.value,
        label: `vs ${short}${window ? ` ${shortWindow(entry.window)}` : ''} · ${showrooms}`,
        title: `${formatPctKnown(entry.growth.value)} = (${moneyTitle(entry.thisMtd?.value)} − ${moneyTitle(base)}) ÷ ${moneyTitle(base)} over ${showrooms} observed in both windows${window ? ` · ${short} window ${window} IST` : ''}${days ? ` · ${days}` : ''}`,
    };
};

const comparisonNote = (comparable, kind) => {
    const entry = comparable?.[kind];
    if (!entry) return null;
    if (comparisonUnavailable(entry)) {
        if (entry.window?.reason && entry.window.reason !== 'range_overlaps_comparison') return `vs ${COMPARISON[kind].short} unavailable for this range`;
        return kind === 'mom' ? 'Comparison unavailable for multi-month ranges' : 'vs LY unavailable for ranges longer than a year';
    }
    if (!known(entry.growth?.value)) return `vs ${COMPARISON[kind].short}: no same-showroom baseline`;
    if (unequalDays(entry.window)) return `vs ${COMPARISON[kind].short} compares ${daysBasis(entry.window)}`;
    return null;
};

/* ─── Phones: one period tab group and the category mix ───────────────── */

/* Under 768px the period cards become one tab group (design canvas, Main
   Dashboard mobile); 768px and up keep the card grid. Same breakpoint as the
   shared table's card view (AppDataTable). */

const periodTabId = (id) => `dbx-period-tab-${id}`;
const periodPanelId = (id) => `dbx-period-panel-${id}`;

/* Category mix of the selected-period pulse: the five reporting buckets
   (an older payload's four categories, Unclassified inside Others), in grid
   order. A share the payload does not give is derived from value ÷ total;
   with neither it reads "Not available", never 0%. */
const MIX_SLUGS = { diamond: 'diamond-jewellery', other: 'others' };
const MIX_ORDER = REPORT_BUCKETS.map((bucket) => bucket.slug);
const mixName = (slug) => REPORT_BUCKETS.find((bucket) => bucket.slug === slug)?.label || slug;
const shareText = (pct) => (pct === null ? 'Not available' : `${pct.toFixed(1)}%`);
const mixRank = (slug) => (MIX_ORDER.includes(slug) ? MIX_ORDER.indexOf(slug) : MIX_ORDER.length);
const categoryMix = (report, totalValue) => {
    const source = Array.isArray(report?.buckets) ? report.buckets : Array.isArray(report?.byCategory) ? report.byCategory : [];
    const total = known(totalValue) && Number(totalValue) > 0 ? Number(totalValue) : null;
    return source.filter(Boolean).map((entry) => {
        const value = known(entry.value) ? Number(entry.value) : null;
        const share = known(entry.pct) ? Number(entry.pct) : value !== null && total !== null ? (value / total) * 100 : null;
        return { slug: MIX_SLUGS[entry.slug] || entry.slug, share };
    }).sort((a, b) => mixRank(a.slug) - mixRank(b.slug));
};

/** Today / FTD / MTD as one tab group; each panel is the period's own card,
 *  so figures and copy match the desktop grid. */
const PeriodTabs = ({ tabs, value, onChange }) => {
    const tabRefs = useRef({});
    const current = tabs.findIndex((tab) => tab.id === value);
    const onKeyDown = (event) => {
        let next = null;
        if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = tabs.length - 1;
        else if (event.key === 'ArrowRight') next = (current + 1) % tabs.length;
        else if (event.key === 'ArrowLeft') next = (current - 1 + tabs.length) % tabs.length;
        if (next === null) return;
        event.preventDefault();
        onChange(tabs[next].id);
        tabRefs.current[tabs[next].id]?.focus();
    };
    return (
        <div className="dbx-period-tabs" role="tablist" aria-label="Sales period" onKeyDown={onKeyDown}>
            {tabs.map((tab) => {
                const selected = tab.id === value;
                return (
                    <AppButton key={tab.id} ref={(node) => { tabRefs.current[tab.id] = node; }} role="tab" id={periodTabId(tab.id)}
                        aria-controls={periodPanelId(tab.id)} aria-selected={selected} tabIndex={selected ? 0 : -1}
                        variant="ghost" size="sm" className="dbx-period-tab" onClick={() => onChange(tab.id)}>
                        {tab.text}
                    </AppButton>
                );
            })}
        </div>
    );
};

/* Status chips in a card header (the reporting chip tones). */
const StatusChip = ({ tone = 'provenance', children, ...rest }) => (
    <span className={`sales-reporting-filters__chip sales-reporting-filters__chip--cell sales-reporting-filters__chip--${tone}`} {...rest}>
        {children}
    </span>
);

/* ─── FTD · For the day (OQ-01) ───────────────────────────────────────── */

/* ─── Sales by head ────────────────────────────────────────────────────── */

/* The four heads beside Total sales: the pulse bucket slug, the target head
   (none for Gold plain and Others: owner answer, no invented targets) and
   the weight field the bucket reports. */
const SALES_HEADS = [
    { slug: 'gold-plain', label: 'Gold plain', head: null, weight: 'net_weight_g', unit: 'g net weight', digits: 1 },
    { slug: 'diamond-jewellery', label: 'Diamond', head: 'diamond', weight: 'dmd_carat', unit: 'ct diamond weight', digits: 2 },
    { slug: 'pjws', label: 'Antique / PJWS', head: 'antique', weight: 'net_weight_g', unit: 'g net weight', digits: 1 },
    { slug: 'others', label: 'Others', head: null, weight: 'net_weight_g', unit: 'g net weight', digits: 1 },
];
const OLD_BUCKET_SLUGS = { diamond: 'diamond-jewellery', other: 'others' };
/** The pulse's five buckets (or an older payload's four categories) by slug. */
const bucketsBySlug = (report) => {
    const source = Array.isArray(report?.buckets) ? report.buckets : Array.isArray(report?.byCategory) ? report.byCategory : [];
    return new Map(source.filter(Boolean).map((entry) => [OLD_BUCKET_SLUGS[entry.slug] || entry.slug, entry]));
};
/** Weight when the bucket reports it, else its source lines; never 0 for unknown. */
const bucketMeta = (spec, entry) => {
    if (entry && Object.hasOwn(entry, spec.weight)) {
        return known(entry[spec.weight]) ? `${fullN(entry[spec.weight], spec.digits)} ${spec.unit}` : 'No weight data';
    }
    return known(entry?.pieces) ? `${fullN(entry.pieces)} source lines` : 'Source lines not reported';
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

/* ─── Kitty · MTD ──────────────────────────────────────────────────────── */

const IST_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' });
/** '14-Sep-2026 06:12 IST', or null for a missing or unreadable instant. */
const istStamp = (at) => {
    const date = validInstant(at);
    return date ? `${prettyDate(IST_DAY.format(date))} ${istClock.format(date)} IST` : null;
};

/** The Kitty figures (owner answer, D-Main-Dashboard-desktop-1-5): gross new
 *  value with its target is the headline (OQ-13); new accounts (each queues a
 *  thank-you call, OQ-02); collections and linked invoice sales keep their
 *  source names until the owner confirms their meaning; pre-matured and net
 *  values sit behind a disclosure. Nothing here is added to Total Sales. */
const KittyMtd = ({ targets, kittyHead, compact = false }) => {
    const [open, setOpen] = useState(false);
    const summary = targets?.kittySummary || null;
    const kittyStatus = summary?.status?.kitty;
    const collectionStatus = summary?.status?.collection;
    const synced = istStamp(targets?.kittySyncedAt ?? summary?.syncedAt);
    const sourceState = kittyStatus === 'storage_not_configured' ? 'Kitty source not configured'
        : kittyStatus === 'month_not_started' ? 'Month not started' : null;
    const configured = (targets?.stores || []).some((store) => isTargetConfigured(store.heads?.kitty));
    const linked = summary?.linkedInvoiceSales;
    const linkedAvailable = linked?.available === true && known(linked.value);
    const collectionMissing = collectionStatus === 'storage_not_configured' || !known(summary?.collectionValue);
    const showroomTotal = targets?.storeScope?.viewerSalesScope === 'own_sales';
    const sourceAmount = (value, field) => (
        <span title={`${known(value) ? fullRs(value) : 'No data'} · ${field} ${JEWELDB_SOURCE}`}>{money(value)}</span>
    );
    const showroomsText = known(summary?.observedShowrooms) && known(summary?.showrooms)
        ? `${fullN(summary.observedShowrooms)} of ${fullN(summary.showrooms)}` : 'No data';
    const collectionValue = collectionStatus === 'storage_not_configured'
        ? 'Source not configured' : sourceAmount(summary?.collectionValue, 'collection_value');
    const linkedLabel = linkedAvailable ? 'Redeemed into bills' : 'Linked invoice sales';
    const linkedValue = linkedAvailable ? money(linked.value) : 'Source not configured';
    /* Redeemed Kitty value is ALREADY inside invoice sales, so the provenance
       travels with the figure: the desktop card carries it as the sub-line, the
       phone card inside the field value, because a reader who sees the amount
       alone can add it to Total Sales twice. */
    const linkedNote = [...(known(linked?.bills) ? [plural(linked.bills, 'bill')] : []), 'already counted in invoice sales'].join(' · ');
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
        { key: 'pre-accounts', label: 'Pre-matured accounts · pre_acc_total', value: count(summary?.preMaturedAccounts) },
        { key: 'net-value', label: 'Net · net_value_total', value: sourceAmount(summary?.netValue, 'net_value_total') },
        { key: 'net-accounts', label: 'Net accounts · net_acc_total', value: count(summary?.netAccounts) },
        ...(compact ? [] : [{ key: 'showrooms', label: 'Showrooms with Kitty records', value: showroomsText }]),
        ...(known(summary?.unattributedRows) && Number(summary.unattributedRows) > 0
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
                <MobileDataCard title="Kitty source fields" meta={`Amounts ${JEWELDB_SOURCE} · meaning not yet confirmed`}
                    fields={sourceFields} />
            </div>
        </>
    );

    /* Phones (D-Main-Dashboard-mobile-39-6): ONE Kitty card — the gross new
       value headline, its achievement with the bar, then a short list — instead
       of four stacked cards about 860px tall. */
    if (compact) {
        return (
            <div className="dbx-kitty-mtd">
                {chips}
                <MobileDataCard className="dbx-kitty-card"
                    title={(
                        <span className="dbx-kitty-card__head">
                            <span className="dbx-kitty-card__label">Gross new Kitty value</span>
                            <span className={`dbx-kitty-card__value${known(summary?.grossNewValue) ? '' : ' is-missing'}`}
                                title={moneyTitle(summary?.grossNewValue)}>
                                {money(summary?.grossNewValue)}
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
                        { key: 'accounts', label: 'New accounts opened', value: count(summary?.newAccounts) },
                        { key: 'collections', label: 'Collection · collection_value', value: collectionValue },
                        { key: 'linked',
                            label: linkedLabel,
                            value: linkedAvailable
                                ? <span title={moneyTitle(linked.value)}>{`${money(linked.value)} · ${linkedNote}`}</span>
                                : linkedValue },
                        { key: 'showrooms', label: 'Showrooms with Kitty records', value: showroomsText },
                    ]} />
                {disclosure}
            </div>
        );
    }
    return (
        <div className="dbx-kitty-mtd">
            {chips}
            <ResponsiveGrid mobile={1} tablet={2} desktop={4} className="dbx-kitty">
                <KpiCard accent="neutral" className="dbx-kitty-kpi dbx-kitty-kpi--headline" data-kitty="gross"
                    label="Gross new Kitty value"
                    value={money(summary?.grossNewValue)} title={moneyTitle(summary?.grossNewValue)}
                    missing={!known(summary?.grossNewValue)}
                    sub={(
                        <span className="dbx-kpi-lines">
                            <HeadTarget state="ready" summary={kittyHead} configured={configured} suffix=" target" />
                            {sourceState && <span>{sourceState}</span>}
                        </span>
                    )} />
                <KpiCard accent="neutral" className="dbx-kitty-kpi" data-kitty="accounts"
                    label="New accounts opened" value={count(summary?.newAccounts)} missing={!known(summary?.newAccounts)}
                    sub="Each one queues a thank-you call for the enrolling RSO" />
                <KpiCard accent="neutral" data-kitty="collections" className="dbx-kitty-kpi"
                    label="Collection · collection_value"
                    value={collectionValue} missing={collectionMissing}
                    sub={`Amount ${JEWELDB_SOURCE} · meaning not yet confirmed`} />
                {/* D-Main-Dashboard-mobile-39-7 (owner answer): the redeemed meaning
                    is stated only when the API says the source is available; over
                    'Source not configured' there is no sub-line asserting it. */}
                <KpiCard accent="neutral" className="dbx-kitty-kpi" data-kitty="linked"
                    label={linkedLabel}
                    value={linkedValue} missing={!linkedAvailable}
                    title={linkedAvailable ? moneyTitle(linked.value) : 'The linked invoice sales source is not connected yet'}
                    sub={linkedAvailable ? linkedNote : undefined} />
            </ResponsiveGrid>
            {disclosure}
        </div>
    );
};

/* ─── Section states ───────────────────────────────────────────────────── */

const InlineError = ({ title, message, onRetry, retryLabel = 'Try again' }) => (
    <div className="dbx-state dbx-state--error" role="alert">
        <span className="dbx-state__icon" aria-hidden><IconInfo size={16} /></span>
        <span className="dbx-state__copy">
            <strong>{title}</strong>
            {message && <span>{message}</span>}
        </span>
        {onRetry && (
            <AppButton variant="secondary" size="sm" icon={<IconRefresh size={13} />} onClick={() => onRetry()}>{retryLabel}</AppButton>
        )}
    </div>
);

const StaleNote = ({ what, updatedAt, onRetry }) => {
    const shownAt = istTime(updatedAt);
    return (
        <div className="dbx-stale" role="status">
            <span>{shownAt ? `Refresh failed · showing ${what} from ${shownAt}` : `Refresh failed · showing the last loaded ${what}`}</span>
            <AppButton variant="ghost" size="sm" onClick={() => onRetry()}>Try again</AppButton>
        </div>
    );
};

const SkeletonLines = ({ rows = 3 }) => (
    <div className="dbx-insights__loading" aria-busy="true">
        <span className="sr-only">Loading</span>
        {Array.from({ length: rows }, (_, index) => <span key={index} className="sov-card__sk-line" aria-hidden />)}
    </div>
);

/* ─── Page ─────────────────────────────────────────────────────────────── */

export const Dashboard = () => {
    usePageHeaderSet({ label: 'Home', title: 'Dashboard' });
    const { user } = useAuth();
    const navigate = useNavigate();

    const role = user?.role;
    const isAdmin = ['super_admin', 'admin'].includes(role);
    /* The 'user' role's sales payloads are its own sales (server branchScope). */
    const ownSales = role === 'user';
    const mySales = ownSales ? ' · My sales' : '';

    const { filters, error: filterError } = useSalesReportingFilters();
    const todayYmd = businessToday();
    /* FTD (OQ-01): one IST business date, chosen in the filters (URL `ftd`). */
    const ftd = useFtdFilter({ filters, today: todayYmd });
    const month = filterError ? todayYmd.slice(0, 7) : filters.to.slice(0, 7);
    const branchCodes = filters.branchCodes;
    const enabled = !filterError;
    const mtdRange = reportingRange('mtd', todayYmd);
    const currentMonth = { ...mtdRange, branchCodes };
    /* The applied range is this month to date (Sales by head then reads "MTD"). */
    const isCurrentMtd = !filterError && filters.from === mtdRange.from && filters.to === mtdRange.to;
    const currentMonthKey = todayYmd.slice(0, 7);
    const compact = useCompactView();
    /* The phone period tab (Today / FTD / MTD); MTD first. */
    const [periodTab, setPeriodTab] = useState('mtd');
    /* "About these figures" starts closed: the definitions are one tap away,
       never a paragraph between the figures (D-Main-Dashboard-mobile-39-16). */
    const [aboutOpen, setAboutOpen] = useState(false);
    const todayScope = { date: todayYmd, branchCodes };
    const ftdScope = ftdPulseParams(ftd.date, branchCodes);

    /* Independent sections, each cached 60s and refreshed in the background.
       The complete showroom selection is in every key. */
    const rosterQ = useApiQuery(['sales', 'reporting-roster', { branchCodes }],
        () => salesApi.reportingRoster({ branchCodes }), { refetchInterval: 60_000 });
    const pulseQ = useApiQuery(['sales', 'pulse', filters], () => salesApi.pulse(filters), { enabled, refetchInterval: 60_000 });
    const todayQ = useApiQuery(['sales', 'day', todayScope], () => salesApi.day(todayScope), { enabled, refetchInterval: 60_000 });
    /* Same key as pulseQ when the selection is the current month: one request. */
    const mtdQ = useApiQuery(['sales', 'pulse', currentMonth], () => salesApi.pulse(currentMonth), { enabled, refetchInterval: 60_000 });
    /* FTD: that one day with asOf, so the server returns `ftd` beside it. */
    const ftdQ = useApiQuery(['sales', 'pulse', ftdScope], () => salesApi.pulse(ftdScope),
        { enabled: enabled && !ftd.error, refetchInterval: 60_000 });
    /* Targets are whole-month figures, scoped on the server to the selection. */
    const tvaQ = useApiQuery(['targets', 'dashboard', { month, branchCodes }],
        () => targetsApi.dashboard(month, branchCodes), { enabled, retry: 0, refetchInterval: 60_000 });
    /* The MTD card always compares this month with this month's target: when
       the applied range ends in another month, this month's targets are read
       on their own (the same key as tvaQ otherwise, so one request). */
    const mtdTargetsQ = useApiQuery(['targets', 'dashboard', { month: currentMonthKey, branchCodes }],
        () => targetsApi.dashboard(currentMonthKey, branchCodes),
        { enabled: enabled && month !== currentMonthKey, retry: 0, refetchInterval: 60_000 });
    const trendQ = useApiQuery(['dashboard', 'monthly-trend', { from: filters.from, to: filters.to, branchCodes }],
        () => salesApi.branchesTrend({ from: filters.from, to: filters.to, branchCodes }),
        { enabled: enabled && isAdmin, staleTime: 5 * 60_000 });

    const roster = rosterQ.data;
    const pulse = pulseQ.data;
    const today = todayQ.data;
    const mtdPulse = mtdQ.data;
    const tva = tvaQ.data;
    const invalidSelection = [roster, pulse, today, mtdPulse, tva].some(report => report?.selection?.valid === false);

    /* Refresh shows progress only for the user's own click, never for the
       60-second background refresh. */
    const [manualRefresh, setManualRefresh] = useState(false);
    const [exporting, setExporting] = useState(false);
    const mounted = useRef(false);
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const refreshAll = () => {
        if (manualRefresh) return;
        setManualRefresh(true);
        const refetches = [rosterQ.refetch()];
        if (enabled) refetches.push(pulseQ.refetch(), todayQ.refetch(), mtdQ.refetch(), tvaQ.refetch());
        if (enabled && month !== currentMonthKey) refetches.push(mtdTargetsQ.refetch());
        if (enabled && !ftd.error) refetches.push(ftdQ.refetch());
        if (enabled && isAdmin) refetches.push(trendQ.refetch());
        Promise.allSettled(refetches).finally(() => { if (mounted.current) setManualRefresh(false); });
    };
    /* Export covers exactly the applied dates and showrooms; the server applies
       the viewer's scope (export rights = view rights). */
    const exportXlsx = async () => {
        if (exporting || filterError) return;
        setExporting(true);
        try {
            const blob = await salesApi.showroomsByRangeExportXlsx({ from: filters.from, to: filters.to, branchCodes });
            downloadBlob(blob, `dashboard_showrooms_${filters.from}_to_${filters.to}.xlsx`);
        } catch (failure) {
            toast.error(getApiErrorMessage(failure, 'Could not export the dashboard. Try again.'));
        } finally {
            if (mounted.current) setExporting(false);
        }
    };

    /* ── sales figures ── */
    const totals = pulse?.thisMtd?.totals;
    const comparable = pulse?.comparable;
    const reportedWindow = pulse?.thisMtd?.window;
    /* While the pulse loads, the applied range is already known from the
       filters, so a loading card reads the range it is loading — never
       "Reporting range unavailable", which is a failure
       (D-Main-Dashboard-mobile-39-18). That copy is only for bad filter dates,
       a failed pulse, or a server window that reports itself unavailable. */
    const windowUnavailable = reportedWindow?.available === false;
    const monthRange = reportedWindow?.from && !windowUnavailable ? `${rangeLabel(reportedWindow)} · IST`
        : filterError || pulseQ.error || windowUnavailable ? 'Reporting range unavailable'
            : `${rangeLabel(filters)} · IST`;
    const todayObserved = today && Number(today.totals?.pieces) > 0;
    /* /sales/day: branchFreshness is the selected showrooms' own latest load;
       freshness.lastSyncAt is the date-level load and only a fallback. */
    const todaySyncedAt = istTime(today?.branchFreshness?.lastSyncAt ?? today?.freshness?.lastSyncAt);
    /* Today is the current IST business date, still receiving bills. */
    const todayPartial = Boolean(today) && (today.date || todayYmd) === todayYmd;
    const todayBranches = today?.branchFreshness;
    const todayReporting = known(todayBranches?.showroomsWithSyncRecord) && known(todayBranches?.eligibleShowrooms)
        ? `${fullN(todayBranches.showroomsWithSyncRecord)} of ${fullN(todayBranches.eligibleShowrooms)} open showrooms sent bills so far` : null;
    const rangeObserved = pulse && Number(totals?.pieces) > 0;
    const mtdTotals = mtdPulse?.thisMtd?.totals;
    const mtdWindow = mtdPulse?.thisMtd?.window;
    const mtdObserved = mtdPulse && Number(mtdTotals?.pieces) > 0;
    const mtdRangeText = mtdWindow?.from && mtdWindow?.available !== false ? `${rangeLabel(mtdWindow)} · IST`
        : mtdQ.error || mtdWindow?.available === false ? 'Reporting range unavailable' : `${rangeLabel(mtdRange)} · IST`;
    const coverage = pulse?.thisMtd?.coverage;
    const showroomLabel = number => `${count(number)} showroom${Number(number) === 1 ? '' : 's'}`;
    /* The roster-coverage breakdown for the APPLIED filter range. It is no
       longer a paragraph in the reading flow (D-Main-Dashboard-desktop-1-14):
       it is the first line behind "About these figures"
       (D-Main-Dashboard-mobile-39-16), where it names its own window, because a
       Today or financial-year range makes these counts differ from the target
       month's. It is deliberately NOT the coverage note's title — that note
       speaks for the target month and gets targetCoverageText instead. Every
       showroom's own state is still a chip in the showroom table's Coverage
       column. */
    const rosterCoverageText = coverage
        ? `${showroomLabel(coverage.showrooms)} selected · ${count(coverage.observedShowrooms)} with sales records · ${count(coverage.missingShowrooms)} without records · ${count(coverage.registeredShowrooms)} registered · ${count(coverage.notOpenShowrooms)} not yet open`
        : pulseQ.loading ? 'Loading roster coverage…' : 'Roster coverage unavailable';
    const selectedDeltas = [comparisonDelta(comparable, 'mom'), comparisonDelta(comparable, 'yoy')].filter(Boolean);
    const selectedNotes = [comparisonNote(comparable, 'mom'), comparisonNote(comparable, 'yoy')].filter(Boolean);
    const salesQueries = [pulseQ, todayQ, mtdQ, ...(ftd.error ? [] : [ftdQ])];
    const salesError = salesQueries.some(query => query.error);
    const salesStale = salesQueries.find(query => query.backgroundError) || null;
    const retrySales = () => { salesQueries.forEach(query => { if (query.error) query.refetch(); }); };

    /* ── targets ── */
    const stores = useMemo(() => (Array.isArray(tva?.stores) ? tva.stores : NO_STORES), [tva]);
    const headSummaries = useMemo(() => TARGET_HEADS.map(head => ({
        ...head,
        label: head.slug === 'kitty' ? 'Kitty · gross new' : head.label,
        summary: summarizeTargetHead(stores, null, head.slug),
    })), [stores]);
    /* Founder flows ride on the admin-only 13-month trend request. */
    const flows = trendQ.data?.founderFlows ?? null;
    const oldGold = flows?.oldGoldReceived;
    const conversion = flows?.customerIdConversion;
    const saleSummary = headSummaries.find(head => head.slug === 'sale')?.summary;
    const kittySummary = headSummaries.find(head => head.slug === 'kitty')?.summary;
    const ownSalesViewer = tva?.storeScope?.viewerSalesScope === 'own_sales';
    const storeScopeLabel = tva?.storeScope?.label || 'Showroom total (all RSOs)';
    const actualWindow = tva?.actualWindow;
    const multiMonth = !filterError && filters.from.slice(0, 7) !== month;
    /* Head achievement state for Sales by head: each target line waits for,
       or fails with, the targets read alone. */
    const targetState = tvaQ.loading ? 'loading' : tvaQ.error ? 'error' : 'ready';
    const headConfigured = (slug) => stores.some(store => isTargetConfigured(store.heads?.[slug]));
    /* The MTD card: this month's sale target, whatever month the filters end in. */
    const mtdTargetsQuery = month === currentMonthKey ? tvaQ : mtdTargetsQ;
    const mtdStores = useMemo(() => (Array.isArray(mtdTargetsQuery.data?.stores) ? mtdTargetsQuery.data.stores : NO_STORES), [mtdTargetsQuery.data]);
    const mtdSale = useMemo(() => summarizeTargetHead(mtdStores, null, 'sale'), [mtdStores]);
    const myRso = useMemo(() => {
        if (!user?.emp_code || !Array.isArray(tva?.rsos)) return null;
        return tva.rsos.find(row => String(row.emp_code) === String(user.emp_code)) || null;
    }, [tva, user]);
    const tvaErrorMessage = 'Target figures are unavailable right now. Sales figures on this page are unaffected.';
    /* One failed /targets/dashboard read is one error (owner U093): one alert
       with "Retry targets" above the sections; Sales by head reads "Target
       unavailable", and Kitty, Showroom performance and the shortfall insight
       read this quiet line. */
    const TARGETS_UNAVAILABLE = 'Unavailable · targets could not load';
    /* ONE red panel with ONE retry for ONE failed read
       (D-Main-Dashboard-mobile-39-20): the sections that read the same
       /targets/dashboard query state it in a single quiet line and point at
       that retry, instead of repeating the alert and its button per section. */
    const TARGETS_SAME_READ = 'Uses the same target data · retry above';

    /* ── status line ── */
    const updatedAt = [rosterQ, pulseQ, todayQ, mtdQ, ftdQ, tvaQ]
        .map(query => query.updatedAt).filter(Boolean)
        .reduce((latest, at) => Math.max(latest, at), 0) || null;
    /* The status chips carry provenance and scope only. The coverage gap is one
       warning NOTE instead (D-Main-Dashboard-mobile-39-11): two chips said
       nearly the same thing, neither named the showroom, and "not counted as
       zero" sat in a title no phone reader can reach. */
    const statusChips = filterError ? [] : [
        { key: 'targets', label: `Targets · ${prettyMonth(month)}`, title: 'Targets, Kitty and showroom targets cover this whole month' },
    ];
    /* '8 of 9 open showrooms sent sales in Sep 2026. JMI has no records and is
       not counted as zero.'
       Counts AND codes come from ONE read: the /targets/dashboard payload,
       whose `coverage` counts exactly the `stores[]` rows the codes come from,
       over the target month. The pulse coverage is deliberately NOT used here:
       it is measured over the applied filter range, so mixing the two made the
       stated gap disagree with the showrooms it named — with 'Today' the pulse
       gap is "has not billed yet today" while a 'missing' row means "no records
       all month", and a financial-year range is six months wide against one
       target month. The month is named so the window is never in doubt. */
    const targetCoverage = tva?.coverage;
    /* The breakdown behind the coverage note's own sentence, from the SAME read
       and the SAME window as that sentence (/targets/dashboard for the whole
       target month). Using the pulse's rosterCoverageText here made the two
       halves of one tooltip come from two different windows, so a Today or
       financial-year range put a gap in the title that contradicted the
       showrooms named in the note. This payload carries no missingShowrooms, so
       the gap is derived exactly as coverageNote derives it. */
    const targetCoverageGap = [targetCoverage?.showrooms, targetCoverage?.observedShowrooms,
        targetCoverage?.registeredShowrooms, targetCoverage?.notOpenShowrooms].every(known)
        ? Math.max(0, Number(targetCoverage.showrooms) - Number(targetCoverage.registeredShowrooms)
            - Number(targetCoverage.notOpenShowrooms) - Number(targetCoverage.observedShowrooms))
        : null;
    const targetCoverageText = targetCoverage
        ? `${showroomLabel(targetCoverage.showrooms)} selected · ${count(targetCoverage.observedShowrooms)} with records · ${count(targetCoverageGap)} without records · ${count(targetCoverage.registeredShowrooms)} registered · ${count(targetCoverage.notOpenShowrooms)} not yet open`
        : tvaQ.loading ? 'Loading showroom coverage…' : 'Showroom coverage unavailable';
    const missingCodes = useMemo(() => stores
        .filter(store => store.coverage_state === 'missing')
        .map(store => store.branch_code)
        .filter(Boolean), [stores]);
    const coverageNote = useMemo(() => {
        const counts = [targetCoverage?.showrooms, targetCoverage?.observedShowrooms,
            targetCoverage?.registeredShowrooms, targetCoverage?.notOpenShowrooms];
        if (filterError || !counts.every(known)) return null;
        const [selected, observed, registered, notOpen] = counts.map(Number);
        const eligible = selected - registered - notOpen;
        const gap = eligible - observed;
        if (!(gap > 0)) return null;
        const sent = `${fullN(observed)} of ${fullN(eligible)} open showroom${eligible === 1 ? '' : 's'} sent sales in ${prettyMonth(month)}.`;
        const has = gap === 1 ? 'has' : 'have';
        const is = gap === 1 ? 'is' : 'are';
        /* The codes ARE the eligible-not-observed rows of this same payload, so
           they normally account for the whole gap. Should a row arrive without
           a code, the note counts the gap and names the codes as a subset,
           never as the whole of it. */
        if (missingCodes.length === gap) return `${sent} ${missingCodes.join(', ')} ${has} no records and ${is} not counted as zero.`;
        const counted = `${sent} ${fullN(gap)} showroom${gap === 1 ? '' : 's'} ${has} no records and ${is} not counted as zero`;
        return missingCodes.length > 0 ? `${counted}, including ${missingCodes.join(', ')}.` : `${counted}.`;
    }, [filterError, targetCoverage, missingCodes, month]);
    /* The filters' own "without a sync record" chip counts the APPLIED range;
       the note above counts the target month. They are the same fact only when
       the applied range IS the target actual window, and only then is the chip
       dropped as a repeat — otherwise the applied range keeps its own,
       independently derived gap (D-Main-Dashboard-mobile-39-11). */
    const noteCoversAppliedRange = Boolean(coverageNote) && !filterError
        && actualWindow?.from === filters.from && actualWindow?.to === filters.to;

    /* ── business insights ── */
    const remainingDays = remainingTargetDays(month, todayYmd);
    const trendRows = useMemo(() => (Array.isArray(trendQ.data?.monthlyTotals) ? trendQ.data.monthlyTotals : []).map(row => ({
        month: row.month,
        value: row.coverage === false ? null : row.value ?? null,
        bills: row.bills ?? null,
        pieces: row.pieces ?? null,
        avgTicket: row.avgTicket ?? null,
    })), [trendQ.data]);
    const runningMonth = month === todayYmd.slice(0, 7);
    /* One line per target head: '₹50 short · ₹5/day over 10 days left',
       'Target met' or 'Not available' — never ₹0 for a head without records.
       Sale is the card headline; the other heads are its sub-lines
       (D-Main-Dashboard-desktop-1-20). */
    const headShortfalls = headSummaries.map(({ slug, label, summary }) => {
        const result = shortfallRunRate(summary.target, summary.targetActual, remainingDays);
        const pace = !result || result.met ? null
            : result.runRate != null ? `${compactRs(result.runRate)}/day over ${plural(result.remainingDays, 'day')} left`
                : remainingDays === 0 ? `${prettyMonth(month)} is closed` : 'run-rate not available';
        return {
            key: slug,
            label,
            value: !result ? 'Not available' : result.met ? 'Target met' : `${compactRs(result.shortfall)} short`,
            pace,
            title: !result ? 'No showroom has both a positive base-tier target and actual records'
                : result.met ? `${fullRs(summary.targetActual)} of ${fullRs(summary.target)}`
                    : `${fullRs(result.shortfall)} = ${fullRs(summary.target)} − ${fullRs(summary.targetActual)}${result.runRate != null ? ` · ${fullRs(result.runRate)} per day` : ''}`,
        };
    });
    const saleShortfall = headShortfalls.find(row => row.key === 'sale');
    const otherShortfalls = headShortfalls.filter(row => row.key !== 'sale');
    /* Returns: the ratio is the headline; the amounts behind it are its
       sub-lines. A period without observed lines says so instead of ₹0. */
    const returnsValue = pulseQ.error ? 'Not available'
        : rangeObserved ? formatPctKnown(totals?.returnRatioPct)
            : pulse ? 'No observed sales' : 'No data';
    const returnsLines = pulseQ.error ? ['Sales could not load']
        : rangeObserved
            ? [
                `Return value ${known(totals?.returnValue) ? compactRsLoss(totals.returnValue) : 'No data'} of ${money(totals?.grossSaleValue)} gross`,
                `Return lines ${count(totals?.returnLines)}`,
                ...(known(totals?.undirectedLines) && Number(totals.undirectedLines) > 0
                    ? [`Lines without direction ${fullN(totals.undirectedLines)} · split not available`] : []),
            ]
            : pulse ? ['Return value, gross value and lines: No observed sales'] : ['Return value, gross value and lines: No data'];
    /* The two founder flows ride on the trend request and fail on their own. */
    const oldGoldMissing = trendQ.error && !trendQ.data ? 'Not available' : flowUnavailable(flows, oldGold);
    const oldGoldValue = oldGoldMissing || (known(oldGold?.value) ? compactRs(oldGold.value) : 'No data');
    const oldGoldLines = oldGoldMissing ? [] : [
        `GEP payment documents ${count(oldGold?.documents)}`,
        `Showrooms with payment records ${known(oldGold?.observedShowrooms) && known(oldGold?.showrooms)
            ? `${fullN(oldGold.observedShowrooms)} of ${fullN(oldGold.showrooms)}` : 'No data'}`,
    ];
    const conversionMissing = trendQ.error && !trendQ.data ? 'Not available' : flowUnavailable(flows, conversion);
    const conversionValue = conversionMissing || formatPctKnown(conversion?.conversionPct);
    const conversionLines = conversionMissing ? [] : [
        `Customer IDs registered ${count(conversion?.registered)}`,
        `Converted ${count(conversion?.converted)}`,
    ];
    /* ONE footnote under the strip and the trend (owner answer,
       D-Main-Dashboard-desktop-1-20): every definition and provenance the four
       figures need, so no card carries its own paragraph. */
    const insightsFootnote = [
        `Target shortfall = base-tier target − actual over targeted showrooms with actual records · ${runningMonth && remainingDays > 0
            ? `${plural(remainingDays, 'IST day')} left in ${prettyMonth(month)}, including today`
            : `${prettyMonth(month)} is closed`}`,
        `Return ratio = return value ÷ gross sale value · ${monthRange}`,
        `Old gold received is the payments GEP mode on payment documents dated ${prettyDate(filters.from)} – ${prettyDate(filters.to)} IST, never counted as sales`,
        'Customer ID conversion counts customer IDs registered in the period that converted: a linked bill at any date, or a Kitty member. Walk-in conversion from reception visits will appear alongside once visits are imported',
        `Monthly totals to ${prettyMonth(filters.to.slice(0, 7))} for the selected showrooms; a month without records is a gap, never zero`,
    ].join(' · ');

    /* ── period cards: three in a row from 768px, one tab group on phones
          (D-Main-Dashboard-desktop-1-2). The selected-period total, bills,
          average bill and comparisons live in Sales by head. ── */
    const avgBillKnown = rangeObserved && Number(totals?.bills) > 0;
    const todayValue = todayObserved ? money(today.totals.value) : today ? 'No observed sales' : 'No data';
    const todayCard = (
        <KpiCard key="today" accent="neutral" icon={<IconTrendUp size={16} />} data-period-card="today"
            status={todayPartial ? (
                <StatusChip tone="warning" data-today-state="partial" title="Today is still trading, so bills are still arriving">
                    <IconInfo size={12} />Partial day
                </StatusChip>
            ) : undefined}
            label={`Today${mySales}`} loading={todayQ.loading}
            value={todayValue} missing={isMissingValue(todayValue)}
            title={todayObserved ? moneyTitle(today.totals.value) : 'Complete source coverage is not verified'}
            sub={(
                <span className="dbx-kpi-lines">
                    <span>
                        {`${prettyDate(today?.date || todayYmd)} · `}
                        {today && todaySyncedAt
                            ? <span className="dbx-provenance">{`bills received till ${todaySyncedAt}`}</span>
                            : today ? 'sync time unavailable' : 'IST'}
                    </span>
                    <span>
                        {[todayObserved ? `${count(today.totals.bills)} bills` : today ? 'No observed bills' : 'Bills not available',
                            todayReporting || 'Showrooms sending bills: Not available'].join(' · ')}
                    </span>
                </span>
            )} />
    );
    const ftdCard = (
        <FtdKpiCard key="ftd" query={ftdQ} date={ftd.date} dateError={ftd.error} ownSales={ownSales} stacked
            status={(
                <AppDatePicker className="dbx-ftd-picker" label="FTD date" value={ftd.date} max={todayYmd}
                    error={ftdDateError(ftd.date, todayYmd) || undefined}
                    onChange={(date) => { if (date) ftd.onApply({ ...filters, ftd: date }); }} />
            )} />
    );
    /* MTD: days elapsed, this month's sale achievement against the base-tier
       target, showrooms with sales and bills; an unknown figure says so. */
    const mtdTo = mtdWindow?.to || mtdRange.to;
    const daysElapsed = Number(String(mtdTo).slice(8, 10));
    const daysInMonth = Number(monthEnd(currentMonthKey).slice(8, 10));
    const mtdDaysText = Number.isFinite(daysElapsed) && daysElapsed > 0
        ? `${fullN(daysElapsed)} of ${fullN(daysInMonth)} days elapsed` : 'Days elapsed: Not available';
    const mtdConfigured = mtdStores.some(store => isTargetConfigured(store.heads?.sale));
    const mtdTargetPart = mtdTargetsQuery.loading ? 'Target loading…'
        : mtdTargetsQuery.error ? 'Target: Not available'
            : !mtdConfigured ? 'Target not set'
                : mtdSale.target == null ? 'Achievement: Not available'
                    : (
                        <span title={`${fullRs(mtdSale.targetActual)} ÷ ${fullRs(mtdSale.target)} base-tier target · ${describeTargetCoverage(mtdSale.coverage)}${ownSalesViewer ? ` · ${storeScopeLabel}` : ''}`}>
                            <strong className="dbx-pct">{formatPctKnown(mtdSale.achievement)}</strong>
                            {` of ${compactRs(mtdSale.target)} ${ownSalesViewer ? 'showroom ' : ''}target`}
                        </span>
                    );
    const mtdCoverage = mtdPulse?.thisMtd?.coverage;
    const mtdShowroomsText = known(mtdCoverage?.observedShowrooms)
        ? `${plural(mtdCoverage.observedShowrooms, 'showroom')} with sales`
        : 'Showrooms with sales: Not available';
    const mtdBillsText = mtdObserved ? `${count(mtdTotals.bills)} bills` : mtdPulse ? 'No observed bills' : 'Bills: Not available';
    const mtdValue = mtdObserved ? money(mtdTotals.value) : mtdPulse ? 'No observed sales' : 'No data';
    const mtdCard = (
        <KpiCard key="mtd" accent="neutral" icon={<IconRupee size={16} />} data-period-card="mtd"
            status={(
                <StatusChip data-mtd-live="true" title="MTD stays live through today, including today’s sales so far">
                    {todaySyncedAt ? `Includes today till ${todaySyncedAt}` : 'Includes today so far'}
                </StatusChip>
            )}
            label={`MTD · Month to date${mySales}`} loading={mtdQ.loading}
            value={mtdValue} missing={isMissingValue(mtdValue)}
            title={mtdObserved ? moneyTitle(mtdTotals.value) : 'Complete source coverage is not verified'}
            sub={(
                <span className="dbx-kpi-lines">
                    <span>{`${mtdRangeText} · ${mtdDaysText}`}</span>
                    <span data-mtd-achievement>{mtdTargetPart}{` · ${mtdShowroomsText} · ${mtdBillsText}`}</span>
                </span>
            )} />
    );
    const periodTabs = [
        { id: 'today', text: 'Today', cards: [todayCard] },
        { id: 'ftd', text: 'FTD', cards: [ftdCard] },
        { id: 'mtd', text: 'MTD', cards: [mtdCard] },
    ];
    const activePeriod = periodTabs.some(tab => tab.id === periodTab) ? periodTab : 'mtd';

    /* ── Sales by head (D-Main-Dashboard-desktop-1-3) ── */
    const buckets = bucketsBySlug(pulse?.thisMtd);
    /* Head target lines come from /targets/dashboard, so the card must keep
       showing them when the sales pulse is empty or failed (OQ-18 section
       independence): the pulse's empty and error states only take over the
       card when there is no target figure left to show. The amounts then say
       why they are missing instead of printing ₹0. */
    const headTargetsShown = targetState === 'ready' && stores.length > 0;
    /* A target is always the showroom's, even where the amount above it is the
       viewer's own sales; the MTD card words it the same way. */
    const targetScope = ownSalesViewer ? ' showroom target' : '';
    const headAmount = (value) => (rangeObserved ? money(value) : pulse ? 'No observed sales' : 'No data');
    const headAmountTitle = (value) => (rangeObserved ? moneyTitle(value)
        : pulse ? 'No invoice source lines were observed in this period' : 'No data');
    const unclassified = buckets.get('unclassified');
    const hasFiveBuckets = Array.isArray(pulse?.thisMtd?.buckets);
    const headRange = reportedWindow?.from && reportedWindow?.to
        ? `${shortWindow(reportedWindow).replace('–', ' → ')}`
        : `${shortWindow(filters).replace('–', ' → ')}`;
    const headTargetSum = ['diamond', 'antique']
        .map(slug => headSummaries.find(head => head.slug === slug)?.summary?.target)
        .filter(value => known(value));
    const headTargetsText = targetState === 'ready' && headTargetSum.length > 0 && known(saleSummary?.target)
        ? `head targets (${compactRs(headTargetSum.reduce((sum, value) => sum + Number(value), 0))}) are set separately from showroom totals (${compactRs(saleSummary.target)})`
        : 'head targets are set separately from showroom totals';
    /* The reconciliation is only claimed when the unclassified amount is known:
       reportNumber/strictSum return null when a source row has a NULL amount,
       and an unknown count never prints as 0 (the page's never-₹0 rule). */
    const unclassifiedLines = known(unclassified?.pieces)
        ? plural(unclassified.pieces, 'unclassified line') : 'unclassified lines not reported';
    const unclassifiedText = !hasFiveBuckets ? 'unclassified sales are inside Others in this payload'
        : !known(unclassified?.value)
            ? `unclassified sales not reported, so the head sales cannot be reconciled with Total sales · ${unclassifiedLines}`
            : Number(unclassified.value) !== 0
                ? `head sales plus ${compactRs(unclassified.value)} unclassified (${known(unclassified.pieces) ? plural(unclassified.pieces, 'line') : 'lines not reported'}, no main category) add up to Total sales`
                : `head sales add up to Total sales · ${unclassifiedLines}`;
    /* The target window and the achievement rule are stated ONCE, in the
       showroom table's footnote (D-Main-Dashboard-desktop-1-14): this footnote
       keeps only what is specific to the heads. */
    const headFootnote = [
        unclassifiedText.charAt(0).toUpperCase() + unclassifiedText.slice(1),
        'Antique and PJWS are one head',
        headTargetsText,
        'Gold plain and Others have no target head',
        'Kitty is reported in its own section, never in Total sales',
    ].join(' · ');
    const openSalesDashboard = () => navigate(`/sales/dashboard?${writeReportingFilters(
        new URLSearchParams(ftd.value.ftd ? { ftd: ftd.value.ftd } : {}), filters)}`);
    const signedPct = (value) => `${Number(value) > 0 ? '+' : ''}${formatPctKnown(value)}`;

    return (
        <PageContainer className="dbx">

            {/* No greeting strip (D-Main-Dashboard-desktop-1-14): the shell
                header already reads Home / Dashboard, the date is in the
                filter card's Applied line, and the canvas goes straight from
                the page header to the filter card — the greeting pushed the
                first figure about 100px down the page for no fact. */}

            {/* The filter card (D-Main-Dashboard-desktop-1-10): Period, dates,
                showrooms, Apply filters, an icon-only Refresh and Export XLSX on
                one row, then the applied line and the provenance chips. The FTD
                date lives on the FTD card (design canvas), not in this bar. */}
            <SalesReportingFilters card appliedPreset value={ftd.value} onApply={ftd.onApply} onReset={ftd.onReset}
                showrooms={roster?.roster || []} loading={!roster && rosterQ.loading}
                error={roster ? null : rosterQ.error} onRetry={rosterQ.refetch}
                freshness={filterError || !pulse ? undefined : pulse.freshness ?? null}
                updatedAt={updatedAt} todayFeedAt={today?.branchFreshness?.lastSyncAt ?? today?.freshness?.lastSyncAt ?? null}
                syncGapChip={!noteCoversAppliedRange} statusChips={statusChips}
                actions={<>
                    <AppButton variant="secondary" size="sm" className="sales-reporting-filters__icon-action"
                        icon={<IconRefresh size={14} />} onClick={refreshAll} aria-label="Refresh figures" title="Refresh figures"
                        disabled={Boolean(filterError)} loading={manualRefresh} />
                    {/* Under 768px Export is icon-only beside Refresh, so both
                        fit the mobile filter trigger's row and keep their 44px
                        target and their names (D-Main-Dashboard-mobile-39-16). */}
                    <AppButton variant="secondary" size="sm" icon={<IconDownload size={14} />} onClick={exportXlsx}
                        className={compact ? 'sales-reporting-filters__icon-action' : undefined}
                        aria-label="Export XLSX" title="Export XLSX"
                        disabled={Boolean(filterError) || invalidSelection} loading={exporting}>
                        {compact ? null : 'Export XLSX'}
                    </AppButton>
                </>} />

            {filterError && <InlineError title="Correct the reporting dates to load this dashboard." message={filterError.message} />}
            {!filterError && invalidSelection && (
                <InlineError title="This showroom selection is unavailable for your account."
                    message="Choose showrooms you are authorized to view." onRetry={ftd.onReset} retryLabel="Reset report filters" />
            )}

            {!filterError && !invalidSelection && (
                <>
                    {salesError && (
                        <InlineError title="Some sales figures could not load."
                            message="Cards without figures read No data; nothing is shown as ₹0." onRetry={retrySales} retryLabel="Retry sales" />
                    )}
                    {!salesError && salesStale && <StaleNote what="sales figures" updatedAt={salesStale.updatedAt} onRetry={salesStale.refetch} />}

                    {tvaQ.error && (
                        <InlineError title="Targets could not load" message={tvaErrorMessage}
                            onRetry={() => tvaQ.refetch()} retryLabel="Retry targets" />
                    )}

                    {/* Scope and target-window notes belong to the page, not to
                        one section: they describe the target figures, so a slow,
                        empty or failed sales read can never hide them (OQ-18). */}
                    {ownSalesViewer && (
                        <p className="dbx-scope-note">
                            <strong>{storeScopeLabel}</strong> · target achievement covers every RSO in your showroom; the sales figures show your own sales.
                        </p>
                    )}
                    {multiMonth && (
                        <p className="dbx-report-note dbx-report-note--warn">Selected period spans multiple months; targets cover {prettyMonth(month)} only.</p>
                    )}

                    {/* One coverage note, in words, naming the showrooms without
                        records (D-Main-Dashboard-mobile-39-11). */}
                    {coverageNote && (
                        <p className="dbx-note--warn" role="status" data-coverage-note="missing"
                            title={`${targetCoverageText} · Counted from the showroom records for ${prettyMonth(month)}: a showroom with no sales and no Kitty records for the month is left out of the target figures, never added as zero.`}>
                            <IconInfo size={14} aria-hidden />
                            <span>{coverageNote}</span>
                        </p>
                    )}

                    {/* ── Period cards: each waits only for its own data ── */}
                    {compact ? (
                        <div className="dbx-period">
                            <PeriodTabs tabs={periodTabs} value={activePeriod} onChange={setPeriodTab} />
                            <div className="dbx-kpis dbx-kpis--tabbed">
                                {periodTabs.map(tab => (
                                    <div key={tab.id} className="dbx-period-panel" role="tabpanel" id={periodPanelId(tab.id)}
                                        aria-labelledby={periodTabId(tab.id)} tabIndex={0} hidden={tab.id !== activePeriod}>
                                        {tab.cards}
                                    </div>
                                ))}
                            </div>
                        </div>
                    ) : (
                        <div className="dbx-kpis dbx-kpis--periods">{periodTabs.flatMap(tab => tab.cards)}</div>
                    )}
                    {/* "About these figures" (D-Main-Dashboard-mobile-39-16,
                        -desktop-1-14): ONE collapsed ghost disclosure in place
                        of two long paragraphs between the figures. The period
                        cards already carry their own window, provenance and
                        achievement sub-lines, so nothing here is needed to read
                        a figure — it is the definitions, kept one tap away. */}
                    <DisclosureButton className="dbx-disclosure" expanded={aboutOpen} controls="dbx-about"
                        onClick={() => setAboutOpen(open => !open)}>
                        <IconChevR size={13} />
                        {aboutOpen ? 'Hide about these figures' : 'About these figures'}
                    </DisclosureButton>
                    <div id="dbx-about" className="dbx-about" hidden={!aboutOpen}>
                        {/* The breakdown names the window it counts, so it reads
                            the same behind this disclosure as it did under the
                            period cards: these are the APPLIED filter dates,
                            not the target month and not MTD. */}
                        <p className="dbx-report-note">{`Applied range · ${monthRange} · ${rosterCoverageText}`}</p>
                        <p className="dbx-report-note">
                            Today and MTD are fixed to today in India, and MTD includes today’s sales so far; FTD (For The Day) is the one business date chosen on the FTD card, yesterday unless changed. The filter dates control Sales by head and business insights. Targets, Kitty and showroom performance cover the whole month of the end date.
                        </p>
                    </div>

                    {/* ── Sales by head: Total sales and the four heads ── */}
                    <SectionCard id="dbx-heads" title={`Sales by head · ${isCurrentMtd ? 'MTD' : 'Selected period'}`}
                        sub={`${headRange} · actual against ${monthNameOf(month)} target`}
                        right={(
                            <AppButton variant="ghost" size="sm" iconRight={<IconChevR size={13} />} onClick={openSalesDashboard}>
                                Open Sales Dashboard
                            </AppButton>
                        )}
                        loading={pulseQ.loading} skeletonRows={5}
                        error={headTargetsShown ? null : pulseQ.error} errorTitle="Sales by head could not load"
                        errorMessage="Try again. Other sections are unaffected." onRetry={pulseQ.refetch} retryLabel="Retry sales by head"
                        retrying={pulseQ.isFetching}
                        backgroundError={pulseQ.backgroundError} updatedAt={pulseQ.updatedAt}
                        empty={Boolean(pulse) && !rangeObserved && !headTargetsShown}
                        emptyTitle="No observed sales" emptyMessage="No invoice source lines were observed in this period. Nothing is shown as ₹0.">
                        {/* The head targets stay on show when the sales read is
                            empty or failed; the note says which half is missing
                            and the amounts read "No observed sales" or "No
                            data", never ₹0. */}
                        {headTargetsShown && pulseQ.error && (
                            <p className="dbx-report-note dbx-report-note--warn" role="status" data-heads-state="sales-error">
                                Sales figures could not load, so every amount reads “No data”; the target figures below are unaffected. Use “Retry sales” above.
                            </p>
                        )}
                        {headTargetsShown && !pulseQ.error && Boolean(pulse) && !rangeObserved && (
                            <p className="dbx-report-note" role="status" data-heads-state="no-observed-sales">
                                No invoice source lines were observed in this period, so every amount reads “No observed sales”, never ₹0; the target figures are unaffected.
                            </p>
                        )}
                        <ResponsiveGrid mobile={1} tablet={2} desktop={4} className="dbx-headgrid" role="list" aria-label="Sales by head">
                            <div className="dbx-headcol dbx-headcol--total" data-head-col="total" role="listitem">
                                <span className="dbx-headcol__label">{`Total sales${mySales}`}</span>
                                <span className="dbx-headcol__value" title={headAmountTitle(totals?.value)}>{headAmount(totals?.value)}</span>
                                <HeadTarget state={targetState} summary={saleSummary} configured={headConfigured('sale')} suffix={targetScope} />
                                <span className="dbx-headcol__meta">
                                    {[avgBillKnown ? `${count(totals.bills)} bills · avg ${money(totals.avgTicket)}`
                                        : pulse && !rangeObserved ? 'No observed bills' : 'Bills: Not available',
                                        ...selectedNotes].join(' · ')}
                                    {selectedDeltas.map(delta => (
                                        <span key={delta.label} className={`dbx-delta dbx-delta--${Number(delta.value) >= 0 ? 'up' : 'down'}`} title={delta.title}>
                                            {' · '}<strong>{signedPct(delta.value)}</strong>{` ${delta.label}`}
                                        </span>
                                    ))}
                                </span>
                                {rangeObserved && <CategoryMix rows={categoryMix(pulse.thisMtd, totals?.value)} range={monthRange} />}
                            </div>
                            {SALES_HEADS.map(spec => {
                                const entry = buckets.get(spec.slug);
                                const summary = spec.head ? headSummaries.find(head => head.slug === spec.head)?.summary : null;
                                return (
                                    <div key={spec.slug} className="dbx-headcol" data-head-col={spec.slug} role="listitem">
                                        <span className="dbx-headcol__label">
                                            <span className="dbx-mix__dot" aria-hidden="true" style={{ background: CAT_COLOR(spec.slug) }} />
                                            {spec.label}
                                        </span>
                                        <span className="dbx-headcol__value"
                                            title={rangeObserved ? (known(entry?.value) ? fullRs(entry.value) : 'No observed amount') : headAmountTitle(entry?.value)}>
                                            {headAmount(entry?.value)}
                                        </span>
                                        <HeadTarget state={spec.head ? targetState : 'ready'} summary={summary}
                                            configured={spec.head ? headConfigured(spec.head) : false} suffix={targetScope} />
                                        <span className="dbx-headcol__meta">{bucketMeta(spec, entry)}</span>
                                    </div>
                                );
                            })}
                        </ResponsiveGrid>
                        <p className="dbx-report-note dbx-headgrid__note">{headFootnote}.</p>
                    </SectionCard>

                    {/* ── My targets: the signed-in RSO's own heads, straight
                          from /targets/dashboard. Its own section, so a slow,
                          empty or failed sales read can never hide the figures
                          an RSO's incentive is read from (OQ-18). ── */}
                    {myRso && (
                        <SectionCard id="dbx-my-targets" title={`My targets · ${prettyMonth(month)}`}
                            sub="All assigned showrooms · your own actuals against your own targets"
                            right={<span className="dbx-code dbx-code--emp" title="Your employee code">{myRso.emp_code}</span>}
                            onRetry={() => tvaQ.refetch()} retryLabel="Retry targets" retrying={tvaQ.isFetching}
                            backgroundError={tvaQ.backgroundError} updatedAt={tvaQ.updatedAt}>
                            <div className="dbx-myrso__grid">
                                {Object.entries(myRso.heads || {}).map(([head, figures]) => (
                                    <div key={head} className="dbx-head">
                                        <span className="dbx-head__name">{RSO_HEAD_LABELS[head] || head}</span>
                                        <AchieveBar pct={figures.achievement_pct} />
                                        <span className="dbx-head__nums" title={`${moneyTitle(figures.actual)} of ${known(figures.target) ? moneyTitle(figures.target) : 'Target not set'}`}>
                                            {money(figures.actual)}<span className="dbx-muted"> / {targetValue(figures.target)}</span>
                                        </span>
                                        <span className={`dbx-pct ${healthClass(figures.achievement_pct)}`}>
                                            {formatPctKnown(figures.achievement_pct)}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        </SectionCard>
                    )}

                    {/* ── Kitty: beside sales, never inside them ── */}
                    <SectionCard id="dbx-kitty" title={month === currentMonthKey ? 'Kitty · MTD' : `Kitty · ${prettyMonth(month)}`}
                        sub="Scheme business · reported beside invoice sales, never inside them"
                        right={<span className="dbx-chip">Not added to Total Sales</span>}
                        loading={tvaQ.loading} skeletonRows={4}
                        empty={Boolean(tvaQ.error)} emptyTitle={TARGETS_UNAVAILABLE} emptyMessage={TARGETS_SAME_READ}
                        onRetry={() => tvaQ.refetch()} retrying={tvaQ.isFetching}
                        backgroundError={tvaQ.backgroundError} updatedAt={tvaQ.updatedAt}>
                        <KittyMtd targets={tva} kittyHead={kittySummary} compact={compact} />
                    </SectionCard>

                    {/* ── Showroom performance (expandable) ── */}
                    <SectionCard id="dbx-showrooms"
                        title={`Showroom performance · ${month === currentMonthKey ? 'MTD' : prettyMonth(month)}`}
                        sub={tva ? `${plural(stores.length, 'showroom')} in roster · expand a row for head targets and drill-down`
                            : 'Expand a row for head targets and drill-down'}
                        empty={Boolean(tvaQ.error)} emptyTitle={TARGETS_UNAVAILABLE} emptyMessage={TARGETS_SAME_READ}
                        onRetry={() => tvaQ.refetch()} retrying={tvaQ.isFetching}
                        backgroundError={tvaQ.backgroundError} updatedAt={tvaQ.updatedAt}>
                        <ShowroomTargetTable variant="performance" caption="Showroom performance"
                            stores={stores} month={month} actualWindow={actualWindow} loading={tvaQ.loading}
                            scopeLabel={ownSalesViewer ? storeScopeLabel : undefined} branchCodes={branchCodes}
                            canEditTargets={isAdmin}
                            periods={{ today: todayYmd, ftd: ftd.error ? null : ftd.date,
                                mtd: { from: mtdRange.from, to: mtdRange.to },
                                /* /sales/branch/:code is own-sales for the 'user' role, while the
                                   row beside it is the showroom total; the block says which. */
                                ownSales }} />
                    </SectionCard>

                    {/* ── Business insights (founder view). Owner answer,
                          D-Main-Dashboard-desktop-1-20: the section stays here,
                          below Showroom performance, for admin and above, in the
                          same card grammar as the rebuilt sections — one KpiCard
                          strip for the four figures, the 13-month trend below it
                          and ONE footnote. Each figure still loads and fails on
                          its own (OQ-18) and reads its reason, never ₹0. ── */}
                    {isAdmin && (
                        <SectionCard id="dbx-insights" title="Business Insights"
                            sub={`${prettyDate(filters.from)} – ${prettyDate(filters.to)} · targets ${prettyMonth(month)} · IST`} subTone="provenance">
                            <ResponsiveGrid mobile={1} tablet={2} desktop={4} className="dbx-insights">
                                <KpiCard accent="neutral" className="dbx-insight-kpi" data-insight="shortfall"
                                    icon={<IconTarget size={16} />} label="Target shortfall and run-rate"
                                    loading={tvaQ.loading}
                                    value={tvaQ.error ? 'Not available' : saleShortfall?.value ?? 'Not available'}
                                    missing={Boolean(tvaQ.error) || isMissingValue(saleShortfall?.value)}
                                    title={tvaQ.error ? tvaErrorMessage : saleShortfall?.title}
                                    sub={(
                                        <span className="dbx-kpi-lines">
                                            {tvaQ.error ? <span>{TARGETS_UNAVAILABLE}</span> : (
                                                <>
                                                    <span>{`Sale · ${saleShortfall?.pace || (saleShortfall?.value === 'Target met' ? 'base-tier target met' : 'run-rate not available')}`}</span>
                                                    {otherShortfalls.map(row => (
                                                        <span key={row.key} title={row.title}>
                                                            {`${row.label}: ${row.value}${row.pace ? ` · ${row.pace}` : ''}`}
                                                        </span>
                                                    ))}
                                                </>
                                            )}
                                        </span>
                                    )} />
                                <KpiCard accent="neutral" className="dbx-insight-kpi" data-insight="returns"
                                    icon={<IconReports size={16} />} label="Return ratio"
                                    loading={pulseQ.loading}
                                    value={returnsValue} missing={isMissingValue(returnsValue)}
                                    title={rangeObserved && known(totals?.returnRatioPct)
                                        ? `|${moneyTitle(totals.returnValue)}| ÷ ${moneyTitle(totals.grossSaleValue)}`
                                        : 'No invoice source lines were observed in this period'}
                                    sub={<span className="dbx-kpi-lines">{returnsLines.map(line => <span key={line}>{line}</span>)}</span>} />
                                <KpiCard accent="neutral" className="dbx-insight-kpi" data-insight="old-gold"
                                    icon={<IconRupee size={16} />} label="Old gold received"
                                    loading={trendQ.loading}
                                    value={oldGoldValue} missing={isMissingValue(oldGoldValue)}
                                    title={oldGoldMissing ? 'The old gold figure is not available for this selection'
                                        : known(oldGold?.value) ? `${fullRs(oldGold.value)} paid by GEP (old gold) on payment documents dated in the period`
                                            : 'No payment document is recorded for the selected showrooms in this period'}
                                    sub={oldGoldLines.length > 0
                                        ? <span className="dbx-kpi-lines">{oldGoldLines.map(line => <span key={line}>{line}</span>)}</span>
                                        : 'Payments GEP mode · never counted as sales'} />
                                <KpiCard accent="neutral" className="dbx-insight-kpi" data-insight="conversion"
                                    icon={<IconUserCheck size={16} />} label="Customer ID conversion"
                                    loading={trendQ.loading}
                                    value={conversionValue} missing={isMissingValue(conversionValue)}
                                    title={conversionMissing ? 'The conversion figure is not available for this selection'
                                        : known(conversion?.conversionPct)
                                            ? `${fullN(conversion.converted)} converted ÷ ${fullN(conversion.registered)} customer IDs registered`
                                            : 'No customer ID was registered in the period'}
                                    sub={conversionLines.length > 0
                                        ? <span className="dbx-kpi-lines">{conversionLines.map(line => <span key={line}>{line}</span>)}</span>
                                        : 'Customer IDs registered in the period, never walk-ins'} />
                            </ResponsiveGrid>
                            <div className="dbx-insights__trend">
                                {trendQ.loading ? <SkeletonLines rows={5} /> : trendQ.error ? (
                                    <InlineError title="The 13-month trend could not load." message="Other insights are unaffected."
                                        onRetry={trendQ.refetch} retryLabel="Retry trend" />
                                ) : (
                                    <>
                                        {trendQ.backgroundError && <StaleNote what="the trend" updatedAt={trendQ.updatedAt} onRetry={trendQ.refetch} />}
                                        {/* Every month null is no records, not a Rs 0 baseline. */}
                                        {trendRows.some(row => known(row.value)) ? (
                                            <SalesTrendLineChart data={trendRows} xKey="month" xLabel={prettyMonth}
                                                headTitle="Last 13 months" preserveMissing pieceLabel="source lines" />
                                        ) : <p className="dbx-empty">No monthly sales records for the selected showrooms.</p>}
                                    </>
                                )}
                            </div>
                            <p className="dbx-report-note dbx-insights__note">{insightsFootnote}.</p>
                        </SectionCard>
                    )}
                </>
            )}

        </PageContainer>
    );
};

export default Dashboard;
