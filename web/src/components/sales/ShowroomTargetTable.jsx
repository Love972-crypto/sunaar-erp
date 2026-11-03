/* ShowroomTargetTable — the shared showroom target table for the Main and
 * Sales dashboards (W4-02, W8-06), so the two pages cannot drift. The other
 * reporting parts both dashboards mount (head strip, Kitty cards, category
 * grid, FTD card and filter) live in DashboardParts.jsx (U161).
 *
 * The table is one AppDataTable with the fixed 15-row footer over
 * /targets/dashboard store rows: Total Sales, Diamond, Antique / PJWS and
 * Kitty gross new value, then the sale target, achievement (with its bar),
 * share of the selection and a coverage chip. A trading showroom expands
 * (Details button, keyboard Enter) into category sales, four head blocks,
 * Kitty detail and drill actions. Below the rows, one 'Observed total ·
 * N showrooms' footer row (AppDataTable summaryRow, design canvas, U157) sums
 * the whole selection; it is never a record of the 15-row page.
 *
 * variant='performance' is the Main Dashboard's 'Showroom performance' table
 * (design canvas, D-Main-Dashboard-desktop-1-4 / -1-6): code chip identity
 * with a sub-line only for exceptions, Total sales, Target, Achievement (bar
 * then %), Gold plain, Diamond, Antique / PJWS and Others from the category
 * buckets, 'Kitty new · separate' behind a divider, Coverage, the same
 * totals row and one footnote. Its expanded row is one three-block band:
 * head targets, the showroom's Today / FTD / MTD (read on expand, labelled
 * "Periods · my sales" when the viewer's reads are their own sales) and drill
 * links.
 * Phones (both variants, D-Main-Dashboard-mobile-39-1 / -39-15): a compact
 * card (code chip and name, a chip only for exceptions, Sales / Target /
 * Achv. and one bar) with a 44px chevron top-right; it expands in place into
 * one card of category values, head achievements and Kitty, then the drill
 * buttons.
 *
 * Rules kept here so both dashboards show the same numbers:
 * - Unknown amounts read "No data". A head with no saved target reads
 *   "Target not set". A saved target that cannot be used (zero, or a ratio
 *   without a sale actual) reads "Not available".
 * - Achievement = Σ actual ÷ Σ base (first) tier target in exact paise
 *   (utils/targetReporting.js, owner decision OQ-13), never an average of
 *   percentages.
 * - Kitty is a monthly source and is never added to Total Sales. Kitty fields
 *   whose meaning the owner has not confirmed keep their source names and read
 *   'as recorded in JewelDB' (the Scheme Calling and Customer 360 wording).
 * - An RSO sees their own showroom's figures labelled "Showroom total (all
 *   RSOs)" (OQ-13, fifth batch); never another showroom.
 * - Registered and not-yet-open showrooms stay listed but cannot expand.
 * - The exact rupees behind a compact figure are its title on a wide screen
 *   and a visible line under it on a phone (no hover there); a partial Kitty
 *   sum names how many showrooms it covers.
 * Styles: the shared table, card, grid and category classes, the reporting
 * chips (sales-reporting-filters.css) and the dashboard bars and Kitty cards
 * (dashboard.css, .dbx-* only). Both sheets are imported here, so the rules
 * load on /dashboard and /sales alike.
 */
import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { salesApi } from '../../api/sales.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import {
  MetricSplit, ResponsiveGrid, useCompactView } from
'../shared/index.js';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows, keepDates } from '../../anvatrix/Data.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Tools } from '../../anvatrix/Chrome.jsx';
import { useClientPager } from '../shared/useClientPager.js';
import { SalesCategoryGrid } from './SalesCadenceParts.jsx';
import {
  AchieveBar, CategoryBucketGrid, JEWELDB_SOURCE, REPORT_BUCKETS,
  countText, isCount, isKnown, moneyText, plural } from
'./DashboardParts.jsx';
import { IconCheck, IconChevR, IconClock, IconInfo } from '../ui/Icons.jsx';
import { showroomDetailLink } from '../../pages/sales/salesDetailNavigation.js';
import { compactRs, fullN, fullRs, prettyDate } from '../../utils/numberFormat.js';
import {
  baseTarget, baseTier, describeTargetCoverage, headAchievement, isTargetConfigured,
  moneyShare, paiseToDecimal, paiseToNumber, ratioPercent, saleScopeNote, sumPaise, summarizeTargetHead, toPaise } from
'../../utils/targetReporting.js';

export const TARGET_HEADS = [
{ slug: 'sale', label: 'Sale', source: 'Showroom invoice sales' },
{ slug: 'diamond', label: 'Diamond', source: 'Diamond category sales' },
{ slug: 'antique', label: 'Antique / PJWS', source: 'Antique / PJWS category sales' },
{ slug: 'kitty', label: 'Kitty · gross new value', source: 'Monthly Kitty source · not in Total Sales' }];


const NO_STORES = [];
const NOT_TRADING = new Set(['registered', 'not_open']);
const TRADING = new Set(['data_present', 'missing']);
const COVERAGE_LABELS = {
  data_present: 'Observed records',
  missing: 'No actual records available',
  registered: 'Registered · not yet trading',
  not_open: 'Not open in this month'
};
/* Short chip text, tone and leading line icon for the Coverage column (design
   canvas): a check for observed records, an alert for missing ones, a clock
   for a showroom not trading yet. */
const COVERAGE_CHIPS = {
  data_present: { text: 'Observed', tone: 'provenance', Icon: IconCheck },
  missing: { text: 'Missing records', tone: 'warning', Icon: IconInfo },
  registered: { text: 'Registered', tone: 'neutral', Icon: IconClock },
  not_open: { text: 'Not open yet', tone: 'neutral', Icon: IconClock }
};
const SORT_OPTIONS = [
{ value: 'achievement_desc', label: 'Achievement, high first' },
{ value: 'achievement_asc', label: 'Achievement, low first' },
{ value: 'sale_desc', label: 'Total sales, high first' },
{ value: 'kitty_desc', label: 'Kitty gross new, high first' },
{ value: 'name_asc', label: 'Showroom A–Z' }];

const CATEGORY_KEYS = [
['gold-plain', ['gold_plain', 'gold-plain', 'goldPlain']],
['diamond-jewellery', ['diamond', 'diamond-jewellery', 'diamond_jewellery']],
['pjws', ['pjws', 'antique']],
['others', ['others', 'other']]];

const MONTH = /^(\d{4})-(\d{2})$/;
/* The four category columns of the 'performance' variant (design canvas,
   D-Main-Dashboard-desktop-1-4), in canvas order. Unclassified is not a
   column; the footnote under the table discloses it. */
const BUCKET_COLUMNS = [
{ key: 'gold_plain', slug: 'gold-plain', label: 'Gold plain' },
{ key: 'diamond', slug: 'diamond-jewellery', label: 'Diamond' },
{ key: 'antique', slug: 'pjws', label: 'Antique / PJWS' },
{ key: 'others', slug: 'others', label: 'Others' }];

/* Same breakpoint as AppDataTable's card view: under 768px the expanded
   showroom is one compact card (D-Main-Dashboard-mobile-39-15). */

const percentFormat = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const monthFormat = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

const numberOrNull = (value) => isKnown(value) ? Number(value) : null;
const percentText = (value) => `${percentFormat.format(value)}%`;
const coverageLabel = (store) => COVERAGE_LABELS[store.coverage_state] || 'Coverage not reported';
const matchesStore = (row, query) => `${row.code} ${row.name}`.toLowerCase().includes(query);

const validMonth = (month) => {
  const match = MONTH.exec(String(month || ''));
  return Boolean(match) && Number(match[2]) >= 1 && Number(match[2]) <= 12;
};
const monthName = (month) => {
  if (!validMonth(month)) return 'Month unavailable';
  const [year, monthNumber] = month.split('-').map(Number);
  return monthFormat.format(new Date(Date.UTC(year, monthNumber - 1, 1)));
};
const monthEnd = (month) => {
  const [year, monthNumber] = month.split('-').map(Number);
  const end = new Date(0);
  end.setUTCFullYear(year, monthNumber, 0);
  return end.toISOString().slice(0, 10);
};

/** The dates drill links and category sales cover: the reported actual window,
 *  otherwise the whole target month; none for a month that has not started. */
const actualRange = (month, actualWindow) => {
  if (actualWindow?.available === false) return null;
  if (actualWindow?.from && actualWindow?.to) return { from: actualWindow.from, to: actualWindow.to };
  return validMonth(month) ? { from: `${month}-01`, to: monthEnd(month) } : null;
};
const rangeText = (range) => range ? `${prettyDate(range.from)} – ${prettyDate(range.to)} · IST` : 'actual window not available';
const windowText = (month, actualWindow) => {
  const head = `Targets · ${monthName(month)} (whole month)`;
  if (actualWindow?.available === false) return `${head} · actuals not available · the month has not started`;
  if (actualWindow?.from && actualWindow?.to) return `${head} · actuals ${rangeText(actualWindow)}`;
  return `${head} · actual window not reported`;
};

/* A phone has no hover, so there the exact rupees behind a compact figure
   (its title on a wider screen) are a visible line under it (owner rule,
   25-Sep-2026). Nothing is added when the exact text is the figure itself. */
const PhoneExact = createContext(false);
const PHONE_LINE = { display: 'block', whiteSpace: 'normal' };
const PhoneLine = ({ text, unless = null }) => {
  const phone = useContext(PhoneExact);
  if (!phone || !text || text === unless) return null;
  return <span className="ax-list-meta" style={PHONE_LINE} data-exact-line="">{text}</span>;
};
/* The honesty lines (target window, achievement rule, coverage) wrap rather
   than end in an ellipsis: a partial total must keep its coverage readable. */
const WRAP = { whiteSpace: 'normal' };

const Money = ({ value, missing = 'No data', exactLine = true }) => isKnown(value) ?
<span title={fullRs(value)}>{compactRs(value)}{exactLine && <PhoneLine text={fullRs(value)} unless={compactRs(value)} />}</span> :
<span>{missing}</span>;

const NotTrading = () =>
<span><span aria-hidden="true">—</span><span className="sr-only">Not trading in this month</span></span>;


/* ─── Showroom target table ────────────────────────────────────────────── */

/** Kitty gross new value: the kitty head actual (the achievement basis), else the Kitty summary. */
const kittyGross = (store) => {
  const head = store.heads?.kitty;
  if (head && isKnown(head.actual)) return head.actual;
  return store.kitty?.grossNewValue ?? null;
};

const targetState = (head) => {
  if (!isTargetConfigured(head)) return { text: 'Target not set' };
  const target = baseTarget(head);
  if (!isKnown(target)) return { text: 'Not available', title: 'The saved target has no usable value for this month' };
  return { value: target };
};
const achievementText = (head) => {
  if (!isTargetConfigured(head)) return 'Target not set';
  const value = headAchievement(head);
  return value == null ? 'Not available' : percentText(value);
};
const achievementTitle = (head) => {
  if (!isTargetConfigured(head)) return 'No target is saved for this month';
  const target = toPaise(baseTarget(head));
  if (target == null || target <= 0) return 'Not available: the base-tier target is not positive';
  if (head.pending) return 'Not available: actuals are pending';
  if (!isKnown(head.actual)) return 'Not available: no actual records, so this showroom is left out of the overall';
  return `${fullRs(head.actual)} of ${fullRs(baseTarget(head))} base-tier target`;
};
const ratioText = (head) => {
  const tier = baseTier(head);
  const isRatio = tier ? tier.is_ratio : head?.is_ratio;
  const param = tier ? tier.param : head?.param;
  return isRatio && isCount(param) ? `${fullN(param, 2)}% of sale` : null;
};
const sortedTiers = (head) => (Array.isArray(head?.tiers) ? head.tiers : []).
filter((tier) => tier && tier.tier != null).
sort((a, b) => Number(a.tier) - Number(b.tier));

const tierLabel = (head, tier, baseNumber) => {
  const amount = isKnown(tier.target) ? compactRs(tier.target) : 'Not available';
  const value = tier.is_ratio && isCount(tier.param) ? `${fullN(tier.param, 2)}% of sale (${amount})` : amount;
  const actual = toPaise(head.actual);
  const target = toPaise(tier.target);
  const flags = [
  Number(tier.tier) === Number(baseNumber) ? 'base' : null,
  head.active_tier != null && Number(tier.tier) === Number(head.active_tier) ? 'current' : null,
  actual != null && target != null && target > 0 && actual >= target ? 'met' : null].
  filter(Boolean);
  return `Tier ${tier.tier}: ${value}${flags.length ? ` (${flags.join(', ')})` : ''}`;
};

/** Category sales for the expanded row, from category_actuals (keyed object
 *  of amounts or {value, pieces}) or a by_category list; null when absent.
 *  This is the four-bucket fallback for a payload without category_buckets:
 *  Unclassified stays inside Others and is disclosed there from
 *  category_unclassified (the Others cell reads "Includes ... unclassified"). */
const storeCategories = (store) => {
  const source = store.category_actuals ?? store.by_category ?? null;
  if (!source || typeof source !== 'object') return null;
  const entries = CATEGORY_KEYS.map(([slug, keys]) => {
    if (Array.isArray(source)) {
      return { slug, entry: source.find((item) => item && (item.slug === slug || keys.includes(item.slug))) ?? null };
    }
    const key = keys.find((name) => Object.hasOwn(source, name));
    const raw = key == null ? null : source[key];
    return { slug, entry: raw == null ? null : typeof raw === 'object' ? raw : { value: raw } };
  });
  if (entries.every(({ entry }) => entry == null)) return null;
  const values = entries.map(({ entry }) => toPaise(entry?.value));
  const total = sumPaise(values, { strict: true });
  const pieces = entries.map(({ entry }) => isCount(entry?.pieces) ? Number(entry.pieces) : null);
  return {
    byCategory: entries.map(({ slug, entry }, index) => ({
      slug,
      value: paiseToNumber(values[index]),
      pieces: pieces[index],
      pct: ratioPercent(values[index], total),
      ...(slug === 'others' ? { unclassified: entry?.unclassified ?? store.category_unclassified ?? null } : {})
    })),
    totalValue: paiseToNumber(total),
    totalPieces: pieces.every((count) => count != null) ? pieces.reduce((sum, count) => sum + count, 0) : null
  };
};

/** The five disjoint buckets of a store row (category_buckets), in exact
 *  paise; null when the payload has none (an older payload). */
const storeBuckets = (store) => {
  const source = store.category_buckets;
  if (!source || typeof source !== 'object') return null;
  const values = REPORT_BUCKETS.map((bucket) => toPaise(source[bucket.key]));
  const total = sumPaise(values, { strict: true });
  return {
    buckets: REPORT_BUCKETS.map((bucket, index) => ({
      slug: bucket.slug, value: paiseToNumber(values[index]), pieces: null, pct: ratioPercent(values[index], total)
    })),
    totalValue: paiseToNumber(total)
  };
};

/** A store's amount per category column: the five disjoint buckets when the
 *  row has them, else the four-bucket fallback (Unclassified inside Others
 *  there). null when not reported, never 0. */
const storeColumnBuckets = (store) => {
  const buckets = storeBuckets(store);
  const list = buckets ? buckets.buckets : storeCategories(store)?.byCategory || [];
  const valueOf = (slug) => list.find((entry) => entry.slug === slug)?.value ?? null;
  return {
    ...Object.fromEntries(BUCKET_COLUMNS.map(({ key, slug }) => [key, valueOf(slug)])),
    unclassified: buckets ? valueOf('unclassified') : null
  };
};

const prepareRows = (stores) => {
  const saleTotal = paiseToDecimal(sumPaise(stores.map((store) => toPaise(store.heads?.sale?.actual))));
  return stores.map((store, index) => {
    const notTrading = NOT_TRADING.has(store.coverage_state);
    return {
      buckets: storeColumnBuckets(store),
      id: store.branch_id ?? store.branch_code ?? `row-${index}`,
      code: store.branch_code || '—',
      name: store.branch_name || store.branch_code || 'Unnamed showroom',
      store,
      notTrading,
      saleAchievement: headAchievement(store.heads?.sale),
      share: notTrading ? null : moneyShare(store.heads?.sale?.actual, saleTotal),
      kittyGross: kittyGross(store)
    };
  });
};

/* Unknown values sort last in both directions; closed rows sit below trading ones. */
const byKnown = (a, b, direction) => (a == null) - (b == null) || (a == null ? 0 : direction * (a - b));
const SORTERS = {
  achievement_desc: (a, b) => byKnown(a.saleAchievement, b.saleAchievement, -1),
  achievement_asc: (a, b) => byKnown(a.saleAchievement, b.saleAchievement, 1),
  sale_desc: (a, b) => byKnown(numberOrNull(a.store.heads?.sale?.actual), numberOrNull(b.store.heads?.sale?.actual), -1),
  kitty_desc: (a, b) => byKnown(numberOrNull(a.kittyGross), numberOrNull(b.kittyGross), -1),
  name_asc: (a, b) => a.name.localeCompare(b.name)
};
const sortRows = (rows, sortBy) => {
  const primary = SORTERS[sortBy] || SORTERS.achievement_desc;
  return [...rows].sort((a, b) => Number(a.notTrading) - Number(b.notTrading) ||
  primary(a, b) ||
  String(a.code).localeCompare(String(b.code)));
};

const ShowroomIdentity = ({ row }) =>
<span style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', minWidth: 0 }}>
        <strong className="ax-list-title" title={`${row.code} · ${row.name}`}>{row.code} · {row.name}</strong>
        <span className="ax-list-meta">{coverageLabel(row.store)}</span>
        {row.store.active_since &&
  <span className="ax-list-meta">
                {row.store.coverage_state === 'not_open' ? 'Opens' : 'Trading since'} {prettyDate(row.store.active_since)}
            </span>
  }
    </span>;


const TargetCell = ({ head }) => {
  const state = targetState(head);
  const ratio = ratioText(head);
  const tiers = sortedTiers(head).length;
  if (state.value == null) return <span title={state.title}>{state.text}{ratio ? ` · ${ratio}` : ''}</span>;
  return (
    <span style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', minWidth: 0 }}>
            <Money value={state.value} />
            {ratio && <span className="ax-list-meta">{ratio}</span>}
            {tiers > 1 && <span className="ax-list-meta">Base tier of {tiers}</span>}
        </span>);

};

const Achievement = ({ head }) => <span title={achievementTitle(head)}>{achievementText(head)}</span>;

/** A showroom without actual records: its target stays out of the overall. */
const Excluded = () =>
<span className="showroom-target-table__na"
title="No actual records for this month, so this showroom's target stays out of the overall until its records arrive. Not counted as zero.">
        Excluded · no records
    </span>;


/** Registered or not-yet-open showrooms: when they open, never a figure. */
const openingText = (store) => {
  if (store.coverage_state === 'not_open' && store.active_since) return `Opens ${prettyDate(store.active_since)}`;
  if (store.coverage_state === 'registered') return 'Not trading yet';
  return 'Not open in this month';
};

/** Achievement with its health bar; the bar only draws for a known percentage. */
const AchievementWithBar = ({ head }) =>
<span style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', minWidth: 0 }}>
        <Achievement head={head} />
        <AchieveBar pct={isTargetConfigured(head) ? headAchievement(head) : null} />
    </span>;


/** Coverage meta: Observed, Missing records, Registered or Not open yet, on
 *  one line with its line icon. */
const CoverageChip = ({ store }) => {
  const chip = COVERAGE_CHIPS[store.coverage_state];
  if (!chip) return <span className="ax-list-meta">Coverage not reported</span>;
  const { Icon } = chip;
  return (
    <span
      className="ax-list-meta"
      style={chip.tone === 'warning' ? { color: 'var(--warning)' } : undefined}
      data-coverage={store.coverage_state}
      title={`${coverageLabel(store)}. A showroom without records is not counted as zero.`}>
            <Icon size={12} />
            {chip.text}
        </span>);

};

const amountCell = (pick) => (row) => row.notTrading ? <NotTrading /> : <Money value={pick(row)} />;

const COLUMNS = [
{ key: 'showroom', label: 'Showroom', render: (row) => <ShowroomIdentity row={row} /> },
{ key: 'sale', label: 'Total Sales', align: 'right', render: amountCell((row) => row.store.heads?.sale?.actual) },
{ key: 'diamond', label: 'Diamond', align: 'right', render: amountCell((row) => row.store.heads?.diamond?.actual) },
{ key: 'antique', label: 'Antique / PJWS', align: 'right', render: amountCell((row) => row.store.heads?.antique?.actual) },
{ key: 'kitty', label: 'Kitty · gross new (month)', align: 'right', render: amountCell((row) => row.kittyGross) },
{ key: 'sale_target', label: 'Sale target', align: 'right',
  render: (row) => row.notTrading ? <NotTrading /> : <TargetCell head={row.store.heads?.sale} /> },
{ key: 'sale_achievement', label: 'Sale achievement %', align: 'right',
  render: (row) => row.notTrading ? <NotTrading /> : <AchievementWithBar head={row.store.heads?.sale} /> },
{ key: 'share', label: 'Share of selection %', align: 'right',
  render: (row) => row.notTrading ? <NotTrading /> : row.share == null ? 'Not available' : percentText(row.share) },
{ key: 'coverage', label: 'Coverage', render: (row) => <CoverageChip store={row.store} /> }];


/* ─── 'performance' variant (Main Dashboard, design canvas) ─────────────── */

/** The sub-line under a showroom name, only for an exception: no records,
 *  not trading yet, or trading since a date inside the target month. */
const exceptionNote = (store, month) => {
  if (store.coverage_state === 'missing') return 'No actual records this month';
  if (store.coverage_state === 'registered') return 'Registered · not trading yet';
  if (store.coverage_state === 'not_open') return 'Not open in this month';
  if (store.active_since && validMonth(month) && String(store.active_since).slice(0, 7) === month) {
    return `Trading since ${prettyDate(store.active_since)}`;
  }
  return null;
};

/** Code chip and name; the name truncates with an ellipsis. */
const ShowroomName = ({ row, note }) =>
<span className="showroom-identity" title={`${row.code} · ${row.name}`}>
        <span className="dbx-code">{row.code}</span>
        <span className="showroom-identity__text">
            <strong className="showroom-identity__name">{row.name}</strong>
            {note && <span className="showroom-identity__note">{note}</span>}
        </span>
    </span>;


/** Bar then percentage (canvas order); the exceptions read in words. */
const PerformanceAchievement = ({ row }) => {
  if (row.notTrading) return <span className="showroom-target-table__na">{openingText(row.store)}</span>;
  if (row.store.coverage_state === 'missing') return <Excluded />;
  const head = row.store.heads?.sale;
  return (
    <span className="dbx-ach" title={achievementTitle(head)}>
            <AchieveBar pct={isTargetConfigured(head) ? headAchievement(head) : null} />
            <span className="dbx-ach__pct">{achievementText(head)}</span>
        </span>);

};

const performanceColumns = (month) => [
{ key: 'showroom', label: 'Showroom', render: (row) => <ShowroomName row={row} note={exceptionNote(row.store, month)} /> },
{ key: 'sale', label: 'Total sales', align: 'right', render: amountCell((row) => row.store.heads?.sale?.actual) },
{ key: 'sale_target', label: 'Target', align: 'right',
  render: (row) => row.notTrading ? <NotTrading /> : <TargetCell head={row.store.heads?.sale} /> },
{ key: 'sale_achievement', label: 'Achievement', render: (row) => <PerformanceAchievement row={row} /> },
...BUCKET_COLUMNS.map(({ key, label }) => ({ key, label, align: 'right', render: amountCell((row) => row.buckets[key]) })),
{ key: 'kitty', label: 'Kitty new · separate', align: 'right', className: 'showroom-target-table__kitty-col',
  render: amountCell((row) => row.kittyGross) },
{ key: 'coverage', label: 'Coverage', render: (row) => <CoverageChip store={row.store} /> }];


/** Phones (D-Main-Dashboard-mobile-39-1): the code chip and name, a coverage
 *  chip only for an exception, Sales / Target / Achv. and one bar. Kitty gross
 *  new and share of selection are in the expanded panel.
 *  A showroom without records (D-Main-Dashboard-mobile-39-11) states it in the
 *  card itself — the chip, Achv. "Excluded · no records" and a VISIBLE meta
 *  line, because a phone reader cannot reach a title tooltip. */
const mobileCard = (row) => {
  const sale = row.store.heads?.sale;
  const missing = row.store.coverage_state === 'missing';
  return {
    className: 'showroom-target-card',
    title: <ShowroomName row={row} />,
    meta: row.store.coverage_state === 'data_present' ? null :
    <span className="showroom-target-card__coverage">
                <CoverageChip store={row.store} />
                {missing && <span className="showroom-target-card__note" data-coverage-note="missing">No actual records · not counted as zero</span>}
            </span>,

    fields: row.notTrading ?
    [
    { key: 'sale', label: 'Sales', value: <NotTrading /> },
    { key: 'target', label: 'Target', value: <NotTrading /> },
    { key: 'achievement', label: 'Achv.', value: openingText(row.store) }] :

    [
    { key: 'sale', label: 'Sales', value: <Money value={sale?.actual} /> },
    { key: 'target', label: 'Target', value: <TargetCell head={sale} /> },
    { key: 'achievement', label: 'Achv.', value: missing ? <Excluded /> : <Achievement head={sale} /> }],

    /* The bar sits under the three figures, in the card foot. */
    actions: row.notTrading || missing ? null :
    <span className="showroom-target-card__bar">
                <AchieveBar pct={isTargetConfigured(sale) ? headAchievement(sale) : null} />
            </span>

  };
};


/** Nested detail block inside a RecordList row — same facts layout as ax-list,
 *  without a second expandable MobileDataCard shell. */
const DetailPanel = ({ title, meta, fields = [], actions, className = '' }) =>
<article className={className} style={{ display: 'grid', gap: 'var(--space-3)', minWidth: 0 }}>
        <header style={{ display: 'grid', gap: 'var(--space-1)' }}>
            <div className="ax-list-title">{title}</div>
            {meta ? <div className="ax-list-meta">{meta}</div> : null}
        </header>
        {fields.length > 0 ?
  <div className="ax-list-facts">
                {fields.map((field) =>
    <div key={field.key || field.label}>
                        <div className="ax-list-fact-k">{field.label}</div>
                        <div className="ax-list-fact-v">{field.value ?? '-'}</div>
                    </div>
    )}
            </div> :
  null}
        {actions ? <div className="ax-list-actions">{actions}</div> : null}
    </article>;


const HeadBlock = ({ slug, label, source, head }) => {
  const state = targetState(head);
  const ratio = ratioText(head);
  const tiers = sortedTiers(head);
  const baseNumber = baseTier(head)?.tier;
  const target = toPaise(baseTarget(head));
  const excluded = isTargetConfigured(head) && target != null && target > 0 && !isKnown(head?.actual);
  const fields = [
  { key: 'actual', label: slug === 'kitty' ? 'Gross new value' : 'Actual', value: <Money value={head?.actual} /> },
  {
    key: 'target',
    label: 'Target · base tier',
    value: state.value == null ?
    <span title={state.title}>{state.text}{ratio ? ` · ${ratio}` : ''}</span> :
    <span><Money value={state.value} />{ratio ? ` · ${ratio}` : ''}</span>
  },
  { key: 'achievement', label: 'Achievement', value: <Achievement head={head} /> }];

  if (tiers.length > 1) {
    fields.push({
      key: 'tiers',
      label: 'Tiers',
      value: <span style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', minWidth: 0 }}>{tiers.map((tier) => <span key={tier.tier}>{tierLabel(head, tier, baseNumber)}</span>)}</span>
    });
    if (head.active_tier != null && isCount(head.achievement_pct) && !head.pending) {
      fields.push({ key: 'current', label: `Tier ${head.active_tier} achievement`, value: percentText(Number(head.achievement_pct)) });
    }
  }
  if (excluded) fields.push({ key: 'overall', label: 'Overall', value: 'Left out · no actual records' });
  return (
    <DetailPanel className={`showroom-target-table__head showroom-target-table__head--${slug}`}
    title={label} meta={source} fields={fields} />);

};

const accountsText = (value) => {
  if (!isCount(value)) return null;
  const count = Number(value);
  return `${fullN(count)} account${count === 1 ? '' : 's'}`;
};

/** One unconfirmed Kitty source amount: the figure, titled as the JewelDB value. */
const SourceMoney = ({ value, field }) =>
<span title={`${isKnown(value) ? fullRs(value) : 'No data'} · ${field} ${JEWELDB_SOURCE}`}>{moneyText(value)}</span>;


const KittyDetail = ({ store, month }) => {
  const kitty = store.kitty && typeof store.kitty === 'object' ? store.kitty : null;
  const preAccounts = accountsText(kitty?.preMaturedAccounts);
  const linked = kitty?.linkedInvoiceSales;
  return (
    <DetailPanel className="showroom-target-table__kitty"
    title={`Kitty detail · ${monthName(month)}`}
    meta={`Monthly source — not included in Total Sales · amounts ${JEWELDB_SOURCE}, meaning not yet confirmed`}
    fields={[
    { key: 'gross', label: 'Gross new value', value: <Money value={kittyGross(store)} /> },
    { key: 'accounts', label: 'New accounts', value: countText(kitty?.newAccounts) },
    {
      key: 'pre',
      label: 'Pre-matured · pre_value_total',
      value: !isKnown(kitty?.preMaturedValue) && !preAccounts ?
      'No data' :
      <span><SourceMoney value={kitty?.preMaturedValue} field="pre_value_total" />{preAccounts ? ` · ${preAccounts}` : ''}</span>
    },
    { key: 'net', label: 'Net · net_value_total', value: <SourceMoney value={kitty?.netValue} field="net_value_total" /> },
    { key: 'collection', label: 'Collection · collection_value', value: <SourceMoney value={kitty?.collectionValue} field="collection_value" /> },
    {
      key: 'linked',
      label: 'Linked invoice sales',
      value: linked?.available === true && isKnown(linked.value) ? <Money value={linked.value} /> : 'Source not configured'
    }]
    } />);

};

const DrillCard = ({ row, month, actualWindow, branchCodes, navigate }) => {
  const range = actualRange(month, actualWindow);
  return (
    <DetailPanel className="showroom-target-table__drill"
    title="Drill down"
    meta={range ? `Showroom sales open for ${rangeText(range)}` : 'Showroom sales open once the month has started'}
    actions={<>
                <Button label="Open showroom" variant="secondary" size="sm" disabled={!range || row.code === '—'}
      aria-label={`Open showroom ${row.code}`}
      onClick={() => range && navigate(showroomDetailLink(row.code, { ...range, branchCodes: branchCodes || [] }))} />

      
                <Button label="Open achievement" variant="secondary" size="sm" disabled={!validMonth(month)}
      aria-label={`Open achievement for ${monthName(month)}`}
      onClick={() => navigate(`/sales/achievement?month=${encodeURIComponent(month)}`)} />

      
            </>} />);

};

/* ─── Expanded showroom: 'performance' desktop band and the phone card ─── */

/** '₹24.6 L · 54.7%': a head's actual with its achievement, when targeted. */
const headInline = (value, head) => {
  const amount = isKnown(value) ? compactRs(value) : 'No data';
  if (!head || !isTargetConfigured(head)) return amount;
  return `${amount} · ${achievementText(head)}`;
};
const headTitle = (head) => {
  if (!head) return undefined;
  const tiers = sortedTiers(head);
  const baseNumber = baseTier(head)?.tier;
  return [achievementTitle(head), ...tiers.map((tier) => tierLabel(head, tier, baseNumber))].join(' · ');
};

/** Head targets: Gold plain and Others have no target head (owner answer,
 *  D-Main-Dashboard-desktop-1-3), so they read "Target not set". */
const headRows = (row) => {
  const heads = row.store.heads || {};
  return [
  { key: 'gold_plain', label: 'Gold plain', actual: row.buckets.gold_plain, head: null },
  { key: 'diamond', label: 'Diamond', actual: heads.diamond?.actual ?? null, head: heads.diamond || null },
  { key: 'antique', label: 'Antique / PJWS', actual: heads.antique?.actual ?? null, head: heads.antique || null },
  { key: 'others', label: 'Others', actual: row.buckets.others, head: null },
  { key: 'kitty', label: 'Kitty gross new', actual: row.kittyGross, head: heads.kitty || null }];

};

const HeadTargetsBlock = ({ row }) => {
  const sale = targetState(row.store.heads?.sale);
  return (
    <section className="showroom-perf-detail__block" aria-label={`${row.code} head targets`}>
            <p className="showroom-perf-detail__label">
                Head targets · set separately from the {sale.value != null ? `${compactRs(sale.value)} ` : ''}showroom target
            </p>
            <dl className="showroom-perf-detail__heads">
                {headRows(row).map(({ key, label, actual, head }) => {
          const configured = isTargetConfigured(head);
          const state = configured ? targetState(head) : { text: 'Target not set' };
          const ratio = configured ? ratioText(head) : null;
          return (
            <div key={key} className="showroom-perf-detail__head" data-head-row={key} title={configured ? headTitle(head) : undefined}>
                            <dt>{label}</dt>
                            <dd className="is-number"><Money value={actual} /></dd>
                            <dd className="is-number showroom-perf-detail__of">
                                {state.value != null ? `of ${compactRs(state.value)}` : state.text}{ratio ? ` · ${ratio}` : ''}
                            </dd>
                            <dd className="is-number showroom-perf-detail__pct">
                                {configured ?
                <strong>{achievementText(head)}</strong> :
                <span><span aria-hidden="true">—</span><span className="sr-only">No achievement without a target</span></span>}
                            </dd>
                        </div>);

        })}
            </dl>
        </section>);

};

/** One period line from /sales/branch/:code totals: never Rs 0 for a failed
 *  read or a day without records. */
const periodText = (query, { partial = false } = {}) => {
  if (query.loading) return 'Loading…';
  if (query.error || !query.data) return 'Not available';
  const totals = query.data.totals;
  if (!totals?.coverage || !isKnown(totals.value)) return 'No observed sales';
  return [compactRs(totals.value), ...(isCount(totals.bills) ? [plural(totals.bills, 'bill')] : []), ...(partial ? ['partial'] : [])].join(' · ');
};

/** Today, the FTD date and MTD for one showroom, fetched only once the row is
 *  expanded (D-Main-Dashboard-desktop-1-6). Each period fails on its own.
 *
 *  Scope: /sales/branch/:code is scoped on the server to the viewer, so for an
 *  RSO ('user' role) these four lines are that RSO's OWN sales while every
 *  other figure in the row — the head targets, the category columns, the
 *  showroom target — is the showroom total (all RSOs). Money an incentive is
 *  read from must never be ambiguous (OQ-13), so `periods.ownSales` labels the
 *  block "Periods · my sales" and states the difference in its title. */
const PeriodsBlock = ({ row, periods, branchCodes }) => {
  const options = { staleTime: 60_000, retry: 0 };
  const ownSales = periods?.ownSales === true;
  const scopeTitle = ownSales ?
  'Your own sales for this showroom. The head targets and the category columns beside them are the showroom total (all RSOs).' :
  'Showroom total (all RSOs) for each period.';
  const mySales = ownSales ? ' · my sales' : '';
  const detail = (from, to) => () => salesApi.branchDetail(row.code, { from, to });
  const todayQ = useApiQuery(['sales', 'branch-detail', row.code, { from: periods.today, to: periods.today, branchCodes }],
  detail(periods.today, periods.today), { ...options, enabled: Boolean(periods.today) });
  const ftdQ = useApiQuery(['sales', 'branch-detail', row.code, { from: periods.ftd, to: periods.ftd, branchCodes }],
  detail(periods.ftd, periods.ftd), { ...options, enabled: Boolean(periods.ftd) });
  const mtdQ = useApiQuery(['sales', 'branch-detail', row.code, { from: periods.mtd?.from, to: periods.mtd?.to, branchCodes }],
  detail(periods.mtd?.from, periods.mtd?.to), { ...options, enabled: Boolean(periods.mtd?.from && periods.mtd?.to) });
  const mtdTotals = mtdQ.data?.totals;
  const avgBill = mtdQ.loading ? 'Loading…' :
  mtdQ.error || !mtdQ.data ? 'Not available' :
  mtdTotals?.coverage && isKnown(mtdTotals.avgTicket) ? compactRs(mtdTotals.avgTicket) : 'No observed sales';
  const mtdLabel = periods.mtd?.from && periods.mtd?.to ? `${prettyDate(periods.mtd.from).slice(0, 6)}–${prettyDate(periods.mtd.to)}` : 'not available';
  const lines = [
  { key: 'today', label: 'Today', note: 'partial day', value: periods.today ? periodText(todayQ, { partial: true }) : 'Not available' },
  { key: 'ftd', label: `FTD · ${periods.ftd ? prettyDate(periods.ftd) : 'date not set'}`, value: periods.ftd ? periodText(ftdQ) : 'Not available' },
  { key: 'mtd', label: 'MTD · Month to date', note: mtdLabel, value: periodText(mtdQ) },
  { key: 'avg', label: 'Average bill · MTD', value: avgBill }];

  return (
    <section className="showroom-perf-detail__block" aria-label={`${row.code} periods${mySales}`}>
            <p className="showroom-perf-detail__label" title={scopeTitle} data-periods-scope={ownSales ? 'own_sales' : 'showroom_total'}>
                {`Periods${mySales}`}
            </p>
            <dl className="showroom-perf-detail__periods" title={scopeTitle}>
                {lines.map((line) =>
        <div key={line.key} data-period={line.key}>
                        <dt>{line.label}{line.note && <span className="showroom-perf-detail__note">{` · ${line.note}`}</span>}</dt>
                        <dd className="is-number">{line.value}</dd>
                    </div>
        )}
            </dl>
        </section>);

};

/** Drill down as quiet text links with chevrons (canvas).
 *
 *  OB-15 (owner batch 10, D-Main-Dashboard-desktop-1-6): the FIRST link opens
 *  this showroom's MTD bills, landing straight on the Bills section of the
 *  showroom report with the showroom and the MTD window already in the URL.
 *  The count in its label is the one PeriodsBlock has already fetched - the
 *  SAME React Query key and the same query function - so React Query serves it
 *  from cache and no second request is made. While the count is unknown (still
 *  loading, failed, or this row has no MTD window) the link says "Open MTD
 *  bills" rather than inventing a number. */
const DrillLinks = ({ row, month, actualWindow, branchCodes, navigate, canEditTargets, periods = null }) => {
  const range = actualRange(month, actualWindow);
  const mtd = periods?.mtd?.from && periods?.mtd?.to ? periods.mtd : null;
  const billsQ = useApiQuery(['sales', 'branch-detail', row.code, { from: mtd?.from, to: mtd?.to, branchCodes }],
  () => salesApi.branchDetail(row.code, { from: mtd?.from, to: mtd?.to }),
  { staleTime: 60_000, retry: 0, enabled: Boolean(mtd) && row.code !== '—' });
  const mtdBills = billsQ.data?.totals?.bills;
  return (
    <section className="showroom-perf-detail__block" aria-label={`${row.code} drill down`}>
            <p className="showroom-perf-detail__label">Drill down</p>
            <div className="showroom-perf-detail__links">
                <Button label={




        isCount(mtdBills) ? `Open ${fullN(mtdBills)} MTD bills` : 'Open MTD bills'} variant="ghost" size="sm" data-drill="mtd-bills" disabled={!mtd || row.code === '—'} aria-label={`Open MTD bills for ${row.code}`} title={mtd ? `Bills invoiced ${rangeText(mtd)}` : 'MTD bills open once the month has started'} onClick={() => mtd && navigate(`${showroomDetailLink(row.code, { ...mtd, branchCodes: branchCodes || [] })}#branch-bills`)}>{<IconChevR size={13} />}</Button>
        
                <Button label="Showroom sales report" variant="ghost" size="sm" disabled={!range || row.code === '—'}
        aria-label={`Showroom sales report for ${row.code}`}
        title={range ? `Showroom sales for ${rangeText(range)}` : 'Showroom sales open once the month has started'}
        onClick={() => range && navigate(showroomDetailLink(row.code, { ...range, branchCodes: branchCodes || [] }))}>{<IconChevR size={13} />}</Button>

        
                <Button label="Open achievement" variant="ghost" size="sm" disabled={!validMonth(month)}
        aria-label={`Open achievement for ${monthName(month)}`}
        onClick={() => navigate(`/sales/achievement?month=${encodeURIComponent(month)}`)}>{<IconChevR size={13} />}</Button>

        
                {canEditTargets && <Button label="Edit head targets"
        variant="ghost" size="sm"
        aria-label={`Edit head targets for ${row.code}`}
        onClick={() => navigate('/targets/set/showroom')}>{<IconChevR size={13} />}</Button>


        }
            </div>
        </section>);

};

const PerformanceDetail = (props) =>
<ResponsiveGrid mobile={1} tablet={1} desktop={3} className="showroom-perf-detail">
        <HeadTargetsBlock row={props.row} />
        {props.periods ?
  <PeriodsBlock row={props.row} periods={props.periods} branchCodes={props.branchCodes} /> :

  <section className="showroom-perf-detail__block" aria-label={`${props.row.code} periods`}>
                    <p className="showroom-perf-detail__label">Periods</p>
                    <p className="ax-list-meta">Period figures are not available here.</p>
                </section>
  }
        <DrillLinks {...props} />
    </ResponsiveGrid>;


/** Phones: one compact card (categories with head achievement inline, Kitty
 *  gross new, share of selection) and the drill buttons. Tier and source
 *  detail stay in title attributes. */
const CompactDetail = ({ row, month, actualWindow, branchCodes, navigate, periods = null }) => {
  const heads = row.store.heads || {};
  const range = actualRange(month, actualWindow);
  const mtd = periods?.mtd?.from && periods?.mtd?.to ? periods.mtd : null;
  const unclassified = row.buckets.unclassified;
  const exactOf = (value) => isKnown(value) ? <PhoneLine text={fullRs(value)} unless={compactRs(value)} /> : null;
  const fields = [
  { key: 'gold_plain', label: 'Gold Plain', value: <Money value={row.buckets.gold_plain} /> },
  { key: 'diamond', label: 'Diamond', value: <span title={headTitle(heads.diamond)}>{headInline(row.buckets.diamond, heads.diamond)}{exactOf(row.buckets.diamond)}</span> },
  { key: 'antique', label: 'Antique / PJWS', value: <span title={headTitle(heads.antique)}>{headInline(row.buckets.antique, heads.antique)}{exactOf(row.buckets.antique)}</span> },
  { key: 'others', label: 'Others', value: <Money value={row.buckets.others} /> },
  ...(isKnown(unclassified) && Number(unclassified) !== 0 ?
  [{ key: 'unclassified', label: 'Unclassified', value: <Money value={unclassified} /> }] : []),
  {
    key: 'kitty',
    label: 'Kitty gross new',
    value:
    <span title={`${headTitle(heads.kitty) || 'No Kitty target'} · monthly source, not included in Total Sales`}>
                    {headInline(row.kittyGross, heads.kitty)}
                    {exactOf(row.kittyGross)}
                </span>

  },
  { key: 'share', label: 'Share of selection', value: row.share == null ? 'Not available' : percentText(row.share) }];

  return (
    <div className="showroom-target-detail--compact">
            <DetailPanel className="showroom-target-detail__card"
      title={`${row.code} · ${range ? rangeText(range) : 'actual window not available'}`} fields={fields} />
            {/* OB-15: the same MTD bills drill the desktop expanded row carries,
           so a phone reaches the Bills section too. The count is not read
           here - the compact card makes no period request - so the link is
           named without a figure rather than with a guessed one. */}
            {mtd && <Button label="Open MTD bills"
      variant="secondary" data-drill="mtd-bills"
      disabled={row.code === '—'}
      aria-label={`Open MTD bills for ${row.code}`}
      onClick={() => navigate(`${showroomDetailLink(row.code, { ...mtd, branchCodes: branchCodes || [] })}#branch-bills`)} block />


      }
            <Button label="Open showroom" variant="secondary" disabled={!range || row.code === '—'}
      aria-label={`Open showroom ${row.code}`}
      onClick={() => range && navigate(showroomDetailLink(row.code, { ...range, branchCodes: branchCodes || [] }))} block />

      
            <Button label="Open achievement" variant="secondary" disabled={!validMonth(month)}
      aria-label={`Open achievement for ${monthName(month)}`}
      onClick={() => navigate(`/sales/achievement?month=${encodeURIComponent(month)}`)} block />

      
        </div>);

};

const ExpandedStore = ({ variant, compact, ...props }) => {
  if (compact) return <CompactDetail {...props} />;
  if (variant === 'performance') return <PerformanceDetail {...props} />;
  return <DefaultExpandedStore {...props} />;
};

const DefaultExpandedStore = ({ row, month, actualWindow, branchCodes, navigate }) => {
  const buckets = storeBuckets(row.store);
  const categories = buckets ? null : storeCategories(row.store);
  return (
    <ResponsiveGrid mobile={1} tablet={1} desktop={1} className="showroom-target-table__detail">
            <section className="app-responsive-grid app-responsive-grid-1" aria-label={`${row.code} category sales`}>
                <p className="ax-list-title">Category sales · {rangeText(actualRange(month, actualWindow))}</p>
                {buckets ?
        <CategoryBucketGrid buckets={buckets.buckets} totalValue={buckets.totalValue}
        pieceLabel={null} pieceShortLabel={null} totalShare={buckets.totalValue > 0 ? 100 : null} /> :
        categories ?
        <SalesCategoryGrid byCategory={categories.byCategory} totalValue={categories.totalValue}
        totalPieces={categories.totalPieces} preserveMissing animateValues={false}
        pieceLabel="source lines" pieceShortLabel="source lines"
        totalShare={categories.totalValue > 0 ? 100 : null} /> :
        <p className="ax-list-meta">Category figures are not available for this showroom.</p>}
            </section>
            <ResponsiveGrid mobile={1} tablet={2} desktop={4} role="list" aria-label={`${row.code} head targets`}>
                {TARGET_HEADS.map(({ slug, label, source }) =>
        <div role="listitem" key={slug}>
                        <HeadBlock slug={slug} label={label} source={source} head={row.store.heads?.[slug] || null} />
                    </div>
        )}
            </ResponsiveGrid>
            {/* Each card sits in its own grid item so it keeps its natural height. */}
            <ResponsiveGrid mobile={1} tablet={2} desktop={2}>
                <div><KittyDetail store={row.store} month={month} /></div>
                <div><DrillCard row={row} month={month} actualWindow={actualWindow} branchCodes={branchCodes} navigate={navigate} /></div>
            </ResponsiveGrid>
        </ResponsiveGrid>);

};

/** The exact rupees of a figure, only where they say more than the compact one. */
const exactPart = (label, value) => isKnown(value) && fullRs(value) !== compactRs(value) ? `${label} ${fullRs(value)}` : null;

const SelectionSummary = ({ rows, stores }) => {
  const phone = useContext(PhoneExact);
  const sale = summarizeTargetHead(stores, null, 'sale');
  const kittyTotal = paiseToNumber(sumPaise(rows.map((row) => toPaise(row.kittyGross))));
  const observed = stores.filter((store) => isKnown(store.heads?.sale?.actual)).length;
  /* Kitty sums only the showrooms with Kitty figures, so a partial sum says so. */
  const kittyObserved = rows.filter((row) => isKnown(row.kittyGross)).length;
  const kittyCoverage = kittyTotal != null && kittyObserved < stores.length ? `${fullN(kittyObserved)} of ${plural(stores.length, 'showroom')} with Kitty records` : null;
  /* A phone cannot reach the titles: the exact rupees and the achievement's own basis in words. */
  const exactLine = phone ? [
  exactPart('Total sales', sale.actual),
  exactPart('Sale target', sale.target),
  sale.achievement == null ? null : `Achievement ${fullRs(sale.targetActual)} ÷ ${fullRs(sale.target)}`,
  exactPart('Kitty gross new', kittyTotal)].
  filter(Boolean).join(' · ') : '';
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', minWidth: 0 }} className="showroom-target-table__summary" role="group" aria-label="Selection total">
            <MetricSplit ariaLabel="Selection total figures" items={[
      { key: 'sale', label: 'Total sales', value: sale.actual == null ? 'No data' : compactRs(sale.actual),
        title: sale.actual == null ? 'No showroom has sale records' : fullRs(sale.actual) },
      { key: 'target', label: 'Sale target · base tier', value: sale.target == null ? 'Not available' : compactRs(sale.target),
        title: sale.target == null ? 'No showroom has both a positive target and actual records' : fullRs(sale.target) },
      { key: 'achievement', label: 'Sale achievement', value: sale.achievement == null ? 'Not available' : percentText(sale.achievement),
        title: sale.achievement == null ? 'No showroom has both a positive target and actual records' :
        `${fullRs(sale.targetActual)} ÷ ${fullRs(sale.target)}` },
      { key: 'kitty', label: 'Kitty gross new · not in Total Sales', value: kittyTotal == null ? 'No data' : compactRs(kittyTotal),
        title: kittyTotal == null ? 'No Kitty records' : [fullRs(kittyTotal), kittyCoverage].filter(Boolean).join(' · ') }]
      } />
            <AchieveBar pct={sale.achievement} />
            <span className="ax-list-meta" style={WRAP}>
                {describeTargetCoverage(sale.coverage)} · {observed} of {stores.length} showroom{stores.length === 1 ? '' : 's'} with sale records
                {kittyCoverage ? ` · ${kittyCoverage}` : null}
            </span>
            {exactLine ? <span className="ax-list-meta" style={WRAP} data-exact-line="">{`Exact · ${exactLine}`}</span> : null}
        </div>);

};

/** The 'Observed total · N showrooms' footer row (design canvas, U157). It sums
 *  the whole selection (every page, not only the visible 15 rows): observed
 *  actuals, the base-tier target and achievement Σ actual ÷ Σ base target over
 *  showrooms with both (OQ-13), the Diamond and Antique / PJWS columns, Kitty
 *  marked as not in the total, and coverage 'X of Y open'. Unknown sums read
 *  'No data', never 0. */
const observedTotalRow = (rows, stores, variant) => {
  const sale = summarizeTargetHead(stores, null, 'sale');
  const headSum = (slug) => paiseToNumber(sumPaise(stores.map((store) => toPaise(store.heads?.[slug]?.actual))));
  const kittyTotal = paiseToNumber(sumPaise(rows.map((row) => toPaise(row.kittyGross))));
  const observed = stores.filter((store) => isKnown(store.heads?.sale?.actual)).length;
  const open = rows.filter((row) => !row.notTrading);
  const observedOpen = open.filter((row) => isKnown(row.store.heads?.sale?.actual)).length;
  const configured = stores.some((store) => isTargetConfigured(store.heads?.sale));
  const targetMissing = configured ? 'Not available' : 'Target not set';
  const targetMissingTitle = configured ? 'No showroom has both a positive target and actual records' : 'No sale target is saved for this month';
  const label = `Observed total · ${plural(observed, 'showroom')}`;
  const saleTarget = sale.target == null ?
  <span title={targetMissingTitle}>{targetMissing}</span> :
  <Money value={sale.target} />;
  const achievement = sale.achievement == null ?
  <span title={targetMissingTitle}>{targetMissing}</span> :

  <span style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', minWidth: 0 }} title={`${fullRs(sale.targetActual)} ÷ ${fullRs(sale.target)} base-tier target`}>
                <span>{percentText(sale.achievement)}</span>
                <AchieveBar pct={sale.achievement} />
                <PhoneLine text={`${fullRs(sale.targetActual)} ÷ ${fullRs(sale.target)} base-tier target`} />
            </span>;

  /* Kitty sums only the open showrooms with Kitty figures: a partial sum says how many. */
  const kittyOpen = open.filter((row) => isKnown(row.kittyGross)).length;
  const kittyCoverage = kittyTotal != null && kittyOpen < open.length ? `${fullN(kittyOpen)} of ${fullN(open.length)} open with Kitty records` : null;
  const kitty =
  <span title={kittyTotal == null ? 'No Kitty records · Kitty is not included in Total Sales' :
  `${fullRs(kittyTotal)} · Kitty is a monthly source, not included in Total Sales${kittyCoverage ? ` · ${kittyCoverage}` : ''}`}>
            {moneyText(kittyTotal)} · not in total{kittyCoverage ? ` · ${kittyCoverage}` : null}
            {isKnown(kittyTotal) && <PhoneLine text={fullRs(kittyTotal)} unless={moneyText(kittyTotal)} />}
        </span>;

  const coverage =
  <span className="ax-list-meta"
  title={`${fullN(observedOpen)} of ${fullN(open.length)} open showrooms have sale records. A showroom without records is not counted as zero.`}>
            {fullN(observedOpen)} of {fullN(open.length)} open
        </span>;

  const share = Number(sale.actual) > 0 ? percentText(100) : 'Not available';
  if (variant === 'performance') {
    const bucketSum = (key) => paiseToNumber(sumPaise(rows.map((row) => toPaise(row.buckets[key]))));
    const performanceAchievement = sale.achievement == null ?
    <span title={targetMissingTitle}>{targetMissing}</span> :

    <span className="dbx-ach" title={`${fullRs(sale.targetActual)} ÷ ${fullRs(sale.target)} base-tier target`}>
                    <AchieveBar pct={sale.achievement} />
                    <span className="dbx-ach__pct">{percentText(sale.achievement)}</span>
                </span>;

    return {
      label,
      title: 'Observed totals across the whole selection, not only this page',
      cells: {
        sale: <Money value={sale.actual} />,
        sale_target: saleTarget,
        sale_achievement: performanceAchievement,
        ...Object.fromEntries(BUCKET_COLUMNS.map(({ key }) => [key, <Money key={key} value={bucketSum(key)} />])),
        kitty,
        coverage
      },
      mobileCard: {
        title: label,
        meta: 'Whole selection · every page',
        fields: [
        { key: 'sale', label: 'Total sales', value: <Money value={sale.actual} /> },
        { key: 'target', label: 'Target · base tier', value: saleTarget },
        { key: 'achievement', label: 'Achievement', value: performanceAchievement },
        ...BUCKET_COLUMNS.map(({ key, label: name }) => ({ key, label: name, value: <Money value={bucketSum(key)} /> })),
        { key: 'kitty', label: 'Kitty gross new', value: kitty },
        { key: 'coverage', label: 'Coverage', value: coverage }]

      }
    };
  }
  return {
    label,
    title: 'Observed totals across the whole selection, not only this page',
    cells: {
      sale: <Money value={sale.actual} />,
      diamond: <Money value={headSum('diamond')} />,
      antique: <Money value={headSum('antique')} />,
      kitty,
      sale_target: saleTarget,
      sale_achievement: achievement,
      share,
      coverage
    },
    mobileCard: {
      title: label,
      meta: 'Whole selection · every page',
      fields: [
      { key: 'sale', label: 'Total sales', value: <Money value={sale.actual} /> },
      { key: 'target', label: 'Sale target · base tier', value: saleTarget },
      { key: 'achievement', label: 'Sale achievement', value: achievement },
      { key: 'diamond', label: 'Diamond', value: <Money value={headSum('diamond')} /> },
      { key: 'antique', label: 'Antique / PJWS', value: <Money value={headSum('antique')} /> },
      { key: 'kitty', label: 'Kitty gross new', value: kitty },
      { key: 'coverage', label: 'Coverage', value: coverage }]

    }
  };
};

/** The 'performance' variant's one footnote: the achievement rule, the
 *  targets left out for missing records, unclassified sales outside the
 *  category columns, Kitty beside the total, and the target window. */
const PerformanceFootnote = ({ rows, month, actualWindow, scope, saleRule }) => {
  const excluded = rows.filter((row) => row.store.coverage_state === 'missing' &&
  toPaise(baseTarget(row.store.heads?.sale)) > 0);
  const excludedTarget = paiseToNumber(sumPaise(excluded.map((row) => toPaise(baseTarget(row.store.heads?.sale)))));
  const unclassified = paiseToNumber(sumPaise(rows.map((row) => toPaise(row.buckets.unclassified))));
  const parts = [
  'Overall achievement = total actual ÷ total base-tier target across showrooms with a target and observed records, never an average of percentages.',
  ...(excluded.length === 1 ?
  [`${excluded[0].code}'s ${compactRs(excludedTarget)} target stays out until its records arrive.`] :
  excluded.length > 1 ?
  [`${excluded.map((row) => row.code).join(', ')}: ${compactRs(excludedTarget)} of targets stay out until their records arrive.`] :
  []),
  ...(saleRule ? [saleRule] : unclassified != null && unclassified !== 0 ?
  [`${compactRs(unclassified)} of unclassified sales (no main category) is in Total sales but in no category column.`] :
  []),
  'Kitty new is a monthly source shown beside Total sales, never inside it.',
  `${windowText(month, actualWindow)}.`,
  ...(scope ? [`${scope}.`] : [])];

  return <p className="dbx-report-note showroom-target-table__footnote">{parts.join(' ')}</p>;
};

/**
 * @param {object} props
 * @param {object[]} props.stores       /targets/dashboard stores (already server-scoped)
 * @param {string}   props.month        target month, YYYY-MM
 * @param {{from:string,to:string|null,available?:boolean}} [props.actualWindow]
 * @param {boolean}  [props.loading]
 * @param {string|null} [props.error]   safe, user-facing message
 * @param {Function} [props.onRetry]
 * @param {string}   [props.scopeLabel] e.g. 'Showroom total (all RSOs)'
 * @param {string[]} [props.branchCodes] applied showroom selection, kept on drill links
 * @param {'targets'|'performance'} [props.variant] 'performance' is the Main
 *   Dashboard's 'Showroom performance' table (design canvas,
 *   D-Main-Dashboard-desktop-1-4): code chip identity, Total sales, Target,
 *   Achievement, the four category columns, Kitty new beside them (separate),
 *   Coverage; no selection strip or context lines, one footnote under it.
 * @param {{today?:string, ftd?:string, mtd?:{from:string,to:string}, ownSales?:boolean}} [props.periods]
 *   'performance' only: the dates the expanded row's Periods block reads.
 *   `ownSales` true when the viewer's /sales/branch/:code reads are their own
 *   sales (the 'user' role), so the block is labelled "Periods · my sales"
 *   beside the showroom-total figures in the same row.
 * @param {boolean}  [props.canEditTargets] 'performance' only: show 'Edit head targets'.
 * @param {object}   [props.saleScope] /targets/dashboard metadata.storeSaleScope; from Nov 2026
 *   Total sales counts Gold Plain, Diamond, Antique / PJWS and chosen Others only.
 */
export const ShowroomTargetTable = ({
  stores = NO_STORES, month, actualWindow, loading = false, error = null, onRetry, scopeLabel,
  branchCodes = NO_STORES, caption = 'Showroom targets and achievement', variant = 'targets',
  periods = null, canEditTargets = false, saleScope = null
}) => {
  const saleRule = saleScopeNote(saleScope);
  const navigate = useNavigate();
  const compact = useCompactView();
  const performance = variant === 'performance';
  const list = Array.isArray(stores) ? stores : NO_STORES;
  const [sortBy, setSortBy] = useState('achievement_desc');
  const rows = useMemo(() => prepareRows(list), [list]);
  const sorted = useMemo(() => sortRows(rows, sortBy), [rows, sortBy]);
  const pager = useClientPager(sorted, { search: matchesStore });
  const scopeKey = `${month}|${list.map((store) => store.branch_id ?? store.branch_code).join(',')}`;
  void scopeKey;

  const scope = scopeLabel || (list.some((store) => store.scope === 'showroom_total') ? 'Showroom total (all RSOs)' : null);
  const tableError = error ? typeof error === 'string' ? error : 'Showroom targets could not load. Try again.' : null;
  const initialLoading = loading && list.length === 0;
  const filtering = pager.qx !== '';
  const summaryRow = useMemo(() => list.length > 0 ? observedTotalRow(rows, list, variant) : null, [rows, list, variant]);
  const pageRows = tableError ? NO_STORES : pager.pageRows;

  const listItems = pageRows.map((row) => {
    const sale = row.store.heads?.sale;
    const facts = performance ?
    [
    { k: 'Total sales', v: row.notTrading ? <NotTrading /> : <Money value={row.store.heads?.sale?.actual} /> },
    { k: 'Target', v: row.notTrading ? <NotTrading /> : <TargetCell head={sale} /> },
    { k: 'Achievement', v: <PerformanceAchievement row={row} /> },
    ...BUCKET_COLUMNS.map(({ key, label }) => ({
      k: label,
      v: row.notTrading ? <NotTrading /> : <Money value={row.buckets[key]} />
    })),
    { k: 'Kitty new · separate', v: row.notTrading ? <NotTrading /> : <Money value={row.kittyGross} /> },
    { k: 'Coverage', v: <CoverageChip store={row.store} /> }] :

    [
    /* The card's first fact already carries the exact total sales. */
    { k: 'Total Sales', v: row.notTrading ? <NotTrading /> : <Money value={row.store.heads?.sale?.actual} exactLine={false} /> },
    { k: 'Diamond', v: row.notTrading ? <NotTrading /> : <Money value={row.store.heads?.diamond?.actual} /> },
    { k: 'Antique / PJWS', v: row.notTrading ? <NotTrading /> : <Money value={row.store.heads?.antique?.actual} /> },
    { k: 'Kitty · gross new (month)', v: row.notTrading ? <NotTrading /> : <Money value={row.kittyGross} /> },
    { k: 'Sale target', v: row.notTrading ? <NotTrading /> : <TargetCell head={sale} /> },
    { k: 'Sale achievement %', v: row.notTrading ? <NotTrading /> : <AchievementWithBar head={sale} /> },
    { k: 'Share of selection %', v: row.notTrading ? <NotTrading /> : row.share == null ? 'Not available' : percentText(row.share) },
    { k: 'Coverage', v: <CoverageChip store={row.store} /> }];

    return {
      id: row.id,
      title: `${row.code} · ${row.name}`,
      /* A trading showroom keeps its start date under its name, as the old
         table's identity cell did; a not-open one says "Opens …" as its figure. */
      meta: performance ? exceptionNote(row.store, month) || coverageLabel(row.store) :
      [coverageLabel(row.store), TRADING.has(row.store.coverage_state) && row.store.active_since ?
      `Trading since ${prettyDate(String(row.store.active_since).slice(0, 10))}` : null].filter(Boolean).join(' · '),
      /* Plain text: RecordList titles it with the exact figure below. */
      figure: row.notTrading ?
      openingText(row.store) :
      isKnown(sale?.actual) ? compactRs(sale.actual) : 'No data',
      /* The exact total sales behind the compact figure: its hover title
         and, on a phone (no hover), the first fact of the opened card. */
      exact: !row.notTrading && isKnown(sale?.actual) ? fullRs(sale.actual) : null,
      exactLabel: 'Exact total sales',
      facts,
      detail: row.notTrading ? undefined :
      <ExpandedStore row={row} month={month} actualWindow={actualWindow} variant={variant} compact={compact}
      branchCodes={branchCodes} navigate={navigate} periods={periods} canEditTargets={canEditTargets} />

    };
  });

  const summaryFacts = summaryRow?.mobileCard?.fields?.map((f) => ({ k: f.label, v: f.value })) || [];

  return (
    <PhoneExact.Provider value={compact}>
    <ResponsiveGrid mobile={1} tablet={1} desktop={1}
    className={`showroom-target-table${performance ? ' showroom-target-table--performance' : ''}`}>
            {!performance &&
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', minWidth: 0 }} className="showroom-target-table__context">
                    <span className="ax-list-meta" style={WRAP}>{keepDates(windowText(month, actualWindow))}</span>
                    {scope && <span className="ax-list-meta" style={WRAP}>{scope}</span>}
                    <span className="ax-list-meta" style={WRAP}>
                        Achievement is total actual ÷ total base-tier target across showrooms with a positive target and actual records, never an average of percentages. Kitty is a monthly source and is not included in Total Sales.
                    </span>
                                            {saleRule && <span className="ax-list-meta" style={WRAP}>{saleRule}</span>}
                </div>
      }
            {!performance && !tableError && !initialLoading && list.length > 0 && <SelectionSummary rows={rows} stores={list} />}
            {!tableError && list.length > 0 &&
      <Tools
        search={pager.q}
        onSearch={pager.setQ}
        searchPlaceholder="Search showroom or code…"
        searchLabel="Search showroom targets"
        sort={sortBy}
        onSort={(value) => { setSortBy(value || 'achievement_desc'); pager.setPage(1); }}
        sortOptions={SORT_OPTIONS}
      />
      }
            {initialLoading ? <SkeletonRows count={5} /> : null}
            {tableError ?
      <Banner
        tone="danger"
        title={tableError}
        action={onRetry ? <Button label="Retry targets" variant="ghost" onClick={onRetry} /> : undefined} /> :

      null}
            {!tableError && !initialLoading && pageRows.length === 0 ?
      <EmptyState
        title={filtering ? 'No matching showrooms' : 'No authorized showrooms'}
        body={filtering ? 'Clear the showroom search to see every showroom.' : 'No showroom is available for this selection and month.'} /> :

      null}
            {!tableError && summaryRow && list.length > 0 ?
      <div className="showroom-target-table__summary" role="status">
                    <strong title={summaryRow.title}>{summaryRow.label}</strong>
                    <RecordList
          items={[{
            id: 'observed-total',
            title: summaryRow.label,
            meta: 'Whole selection · every page',
            facts: summaryFacts
          }]} />
        
                </div> :
      null}
            {pageRows.length ?
      <>
                    <RecordList items={listItems} empty={filtering ? 'No matching showrooms' : 'No authorized showrooms'} />
                    <Pager
          page={pager.page}
          pages={pager.pages}
          records={pager.filteredTotal}
          onGo={pager.setPage} />
        
                </> :
      null}
            {performance && !tableError && !initialLoading && list.length > 0 &&
      <PerformanceFootnote rows={rows} month={month} actualWindow={actualWindow} scope={scopeLabel} saleRule={saleRule} />
      }
        </ResponsiveGrid>
    </PhoneExact.Provider>);

};

export default ShowroomTargetTable;