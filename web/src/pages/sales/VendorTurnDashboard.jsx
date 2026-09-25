/* ───────────────────────────────────────────────────────────────────────
Vendor Turn — rotation analysis per vendor (Sir's formula).
Page: /sales/vendor-turn · Root: Surface + PageHeader

Decision first (owner, 24-Sep-2026): the page opens on the verdict, not
on a wall of figures.
- Top: five clickable buckets — All, Fast, OK, Slow, Dead (owner,
  24-Sep-2026). The four verdicts are disjoint: Dead is the Slow verdict
  whose existing dead-stock trigger (≥ 25% of today's stock 365+ days old)
  fired, Slow is every other Slow vendor. Every bucket shows its vendor
  count AND ₹ stuck at once, from the server's summary.buckets, which are
  computed under the same filters as the list but without the verdict, so
  selecting a bucket never moves the tiles. ₹ stuck is the plain sum of the
  vendors whose stock value is known; when only some are, the tile says
  "n of m vendors"; when none is, "Not reported" — never ₹0.
  Clicking a bucket filters the list (the same `verdicts` payload the
  Verdict filter sends); clicking it again, or All, clears it. Desktop
  (1024 up): one row of five equal tiles; tablet: All across the top, the
  four verdicts in the row below; phone: All across the top, then two by
  two. The count and the ₹ figure never wrap inside a tile.
- Under the buckets: one line with freshness (sales live, stock = latest
  nightly snapshot) and the active filters, each removable, plus the
  "How this is worked out" disclosure and the printable guide.
- The vendor list (anvatrix RecordList): one row per vendor — name, turn
  bar (relative to the best vendor on screen, labelled with the real
  value), ₹ stuck, sell-through, rotation days, verdict pill. On desktop a
  column head sorts by the existing server sort keys; the full sort menu
  stays in "Sort by". Received, Sold, Stock, Months, Dead %, Window ₹ and
  the rest sit in the expanded detail with the category breakdown and the
  stock aging (a failed breakdown is a role="alert" with Retry, never
  "No activity").
- The filter bar is built here from the shared fields (not the Tools
  bar) so every field has a short visible label and every control shares
  one top edge and one height; hints sit in one line under the bar; on a
  phone the fields stack one per row behind a Filters button.
- Honest states kept: one inline list error (no toast), a role="status"
  stale note when a background refresh fails, the incomplete stock
  snapshot warning, the min-pieces field error, and "Not reported" for
  anything the API did not report.
Shared controls only (no raw control markup); colours are anvatrix tokens
in anvatrix/vendor-turn-bridge.css; the printable guide is Roboto
Condensed with token colours read from the live theme. Category dots and
the stock-age ramp are CSS classes over theme tokens, always labelled.
Data contract unchanged: salesApi.vendorTurn / vendorTurnBreakdown /
vendorTurnExportXlsx with the same payloads (from, to, page, perPage,
q, sortBy, minPieces, verdicts, mainCategories, basis — verdicts may now
carry 'dead'), and no call the page did not already make.
─────────────────────────────────────────────────────────────────── */

import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { PageHeader, Section, Surface } from '../../anvatrix/Chrome.jsx';
import { Stat, Banner, EmptyState, Pager, RecordList, SkeletonRows } from '../../anvatrix/Data.jsx';
import { DateField, MultiSelect, SearchField, SelectField, TextField } from '../../anvatrix/Fields.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Icon } from '../../anvatrix/icons.jsx';
import robotoCondensedUrl from '../../anvatrix/design/fonts/RobotoCondensed-VF.woff2?url';
import robotoCondensedItalicUrl from '../../anvatrix/design/fonts/RobotoCondensed-Italic-VF.woff2?url';

import { salesApi } from '../../api/sales.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { canExportStock } from '../../utils/permissions.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { businessToday } from '../../utils/salesReporting.js';
import { compactRs, fullRs, prettyDate } from '../../utils/numberFormat.js';
/* Neutral line icons only (owner OQ-18): no gem, sparkle or ring. */
import { IconRefresh, IconInfo, IconClock, IconShield } from '../../components/ui/Icons.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import {
  known, NOT_REPORTED, VERDICT_KEYS, VERDICT_META, BUCKET_KEYS, verdictOf, rotationLabel, moneyLabel,
  verdictScope, toggleBucket, bucketScopeKey, rememberBuckets, bucketFigures, coverageLabel, stuckCaption,
  turnShares, networkTotals } from
'./vendorTurnModel.js';

/* ─── Date helpers — Asia/Kolkata, never the browser's local day ────── */
const todayIST = businessToday;
/* First day of the current IST month — default window-from. The window only
   narrows the "Revenue in window" figures; lifetime metrics ignore it. */
const monthStartIST = () => `${businessToday().slice(0, 7)}-01`;

/* ─── Number helpers ────────────────────────────────────────────────────
   known() / NOT_REPORTED live in vendorTurnModel.js: an absent figure
   renders "Not reported", while a measured 0 still renders 0 / ₹0. */
const fmtN = (n) => known(n) ? Number(n).toLocaleString('en-IN') : NOT_REPORTED;
const fmtPct = (n) => known(n) ? `${Number(n).toFixed(Number(n) >= 100 ? 0 : 1)}%` : NOT_REPORTED;
const fmtRs = moneyLabel;
const rsTitle = (n) => known(n) ? fullRs(n) : NOT_REPORTED;
const fixed = (n, digits = 2) => known(n) ? Number(n).toFixed(digits) : NOT_REPORTED;

/* ─── Weight helpers ────────────────────────────────────────────────────
   Weight mode reads Net Weight (g) for Gold Plain / PJWS and Carat (ct)
   for Diamond. It requires exactly ONE of those categories in scope —
   grams and carats can never be added together — so the server returns
   weightAvailable:false for "All", for a multi-category selection, and
   for Others (which has never had a single stock row, so its weight
   sell-through would read 100% for every vendor).

   null is meaningful throughout: it means "no weight measured", NOT zero. */
const WEIGHT_CAPABLE = new Set(['gold-plain', 'diamond-jewellery', 'pjws']);

const fmtWt = (n, unit) => {
  if (!known(n)) return NOT_REPORTED;
  /* Carat values are small and precision matters; grams run to lakhs. */
  const digits = unit === 'ct' ? 2 : 1;
  return `${Number(n).toLocaleString('en-IN', {
    minimumFractionDigits: digits, maximumFractionDigits: digits
  })} ${unit}`;
};

const BASIS_OPTIONS = [
{ value: 'pieces', label: 'Pieces' },
{ value: 'weight', label: 'Weight' }];


const VERDICT_OPTIONS = VERDICT_KEYS.map((value) => ({ value, label: VERDICT_META[value].label }));

/* Canonical category series. No colour lives here: each option's slug
   selects a .vtx-catdot--<slug> class backed by the theme chart tokens
   (light and dark). Every dot is paired with its text label, never
   colour alone. */
const CATEGORY_OPTIONS = [
{ value: 'gold-plain', label: 'Gold Plain' },
{ value: 'diamond-jewellery', label: 'Diamond' },
{ value: 'pjws', label: 'PJWS' },
{ value: 'others', label: 'Others' }];


/* 5-tier age buckets — same ranges as Stock Overview. No colour lives
   here: each tier selects a .vtx-age--<tone> class backed by the theme
   state tokens, always shown with its label. */
const AGE_BUCKETS = [
{ key: 'piecesNormal', wtKey: 'wtNormal', label: 'Normal', range: '<90d' },
{ key: 'piecesMonitor', wtKey: 'wtMonitor', label: 'Monitor', range: '90-179d' },
{ key: 'piecesPush', wtKey: 'wtPush', label: 'Push', range: '180-269d' },
{ key: 'piecesClearance', wtKey: 'wtClearance', label: 'Clearance', range: '270-364d' },
{ key: 'piecesDead', wtKey: 'wtDead', label: 'Dead', range: '365d+' }];

const AGE_TONE = ['normal', 'monitor', 'push', 'clearance', 'dead'];

/* Full sort menu — same server `sortBy` values as before. */
const SORT_OPTIONS = [
{ value: 'turn', label: "Turn % / month (Sir's formula)" },
{ value: 'rotation', label: 'Rotation days (fastest first)' },
{ value: 'sellthru', label: 'Sell-through %' },
{ value: 'received', label: 'Pieces received (lifetime)' },
{ value: 'sold', label: 'Pieces sold (lifetime)' },
{ value: 'in_stock', label: 'Pieces in stock (today)' },
{ value: 'stuck', label: '% stuck (in stock vs received)' },
{ value: 'dead', label: '% dead stock (365+ days)' },
{ value: 'stockvalue', label: 'Stuck capital (₹)' },
{ value: 'revenue', label: 'Lifetime revenue' },
{ value: 'window', label: 'Revenue in window' },
{ value: 'relationship', label: 'Relationship age' }];


/* Weight-mode sorts. Offered only while weight is actually available —
   the server degrades a wt_* sort to `turn` when the wt columns are NULL,
   so a stale selection can never produce an arbitrary order. */
const WEIGHT_SORT_OPTIONS = (unit) => [
{ value: 'wt_turn', label: `Turn % / month (${unit})` },
{ value: 'wt_sellthru', label: `Sell-through % (${unit})` },
{ value: 'wt_received', label: `Received — weight (${unit})` },
{ value: 'wt_in_stock', label: `In stock — weight (${unit})` },
{ value: 'wt_stuck', label: `% stuck by weight (${unit})` },
{ value: 'wt_dead', label: `% dead by weight (${unit})` },
{ value: 'rotation', label: 'Rotation days (fastest first)' },
{ value: 'stockvalue', label: 'Stuck capital (₹)' },
{ value: 'window', label: 'Revenue in window' },
{ value: 'relationship', label: 'Relationship age' }];


const DEFAULT_MIN_PIECES = 50;
const MIN_PIECES_ERROR = 'Enter 0 or more';

/* ─── CALCULATION GUIDE — printable HTML doc with live numbers ────────
   The guide opens in its own window, so it cannot inherit the app's
   stylesheet. It is therefore built from the SAME tokens: the values are
   read out of the live theme at click time and written into the guide's
   :root, and Roboto Condensed is re-declared from the app origin. No second font
   family, no gradient, no hardcoded palette. */

const esc = (val) => String(val ?? '').
replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').
replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/* Token → CSS system-colour fallback, used only if a token is missing
   (a guide opened before the theme loaded). Never a literal palette. */
const GUIDE_TOKENS = {
  '--color-canvas': 'canvas',
  '--color-surface': 'canvas',
  '--color-surface-muted': 'canvas',
  '--color-surface-inset': 'buttonface',
  '--color-border': 'buttonborder',
  '--color-text': 'canvastext',
  '--color-text-soft': 'canvastext',
  '--color-text-muted': 'graytext',
  '--color-success': 'canvastext',
  '--color-success-soft': 'buttonface',
  '--color-warning': 'canvastext',
  '--color-warning-soft': 'buttonface',
  '--color-danger': 'canvastext',
  '--color-danger-soft': 'buttonface',
  '--color-accent-hover': 'buttontext',
  '--color-text-inverse': 'buttonface',
  '--color-provenance': 'canvastext',
  '--color-provenance-soft': 'buttonface'
};

const readGuideTokens = () => {
  let computed = null;
  try {computed = window.getComputedStyle(document.documentElement);} catch {computed = null;}
  return Object.entries(GUIDE_TOKENS).map(([token, fallback]) => {
    const value = computed ? String(computed.getPropertyValue(token) || '').trim() : '';
    return `    ${token}: ${value || fallback};`;
  }).join('\n');
};

/* Roboto Condensed is the only font. Bundle URLs so the popped-out guide
   loads the same faces in dev and production. */
const guideFontFaces = () => [
  `@font-face { font-family: "Roboto Condensed"; src: url('${robotoCondensedUrl}') format('woff2'); font-weight: 100 900; font-style: normal; font-display: swap; }`,
  `@font-face { font-family: "Roboto Condensed"; src: url('${robotoCondensedItalicUrl}') format('woff2'); font-weight: 100 900; font-style: italic; font-display: swap; }`,
].join('\n');

const fmtCr = (n) => {
  if (!known(n)) return NOT_REPORTED;
  const v = Number(n);
  if (v >= 1e7) return `₹${(v / 1e7).toFixed(2)} Cr`;
  if (v >= 1e5) return `₹${(v / 1e5).toFixed(2)} L`;
  return `₹${fmtN(v)}`;
};

/* The Slow example is any vendor the Slow rule caught — Slow or Dead. Only
   a vendor that really has the verdict is used: with a bucket selected there
   may be none, and the block says so instead of labelling another vendor
   with a verdict it does not have. */
const pickGuideExamples = (rows = []) => ({
  fast: rows.find((r) => verdictOf(r) === 'green') || null,
  slow: rows.find((r) => ['red', 'dead'].includes(verdictOf(r))) || null
});

/* A ₹ total in the guide: the known sum, and how many vendors it covers
   when that is not all of them. */
const guideTotal = (value, knownCount, count) => {
  const cover = coverageLabel(knownCount, count);
  return cover ? `${fmtCr(value)} <small>(${cover})</small>` : fmtCr(value);
};

const buildGuideHtml = ({ summary = {}, rows = [], from, to }) => {
  const today = prettyDate(businessToday());
  const { fast, slow } = pickGuideExamples(rows);

  const exampleRows = [];
  const EXAMPLES_PER_VERDICT = { green: 2, amber: 1, red: 2, dead: 1 };
  rows.slice(0, 25).forEach((r) => {
    const v = verdictOf(r);
    if (exampleRows.filter((x) => x.verdict === v).length < (EXAMPLES_PER_VERDICT[v] || 0)) exampleRows.push({ ...r, verdict: v });
  });

  const verdictBadge = (v) => {
    const tone = { green: 'fast', amber: 'ok', red: 'slow', dead: 'dead' }[v] || 'ok';
    const label = (VERDICT_META[v] || VERDICT_META.amber).label;
    return `<span class="badge badge--${tone}">${label}</span>`;
  };

  const guideRotation = (r) => {
    const rot = r.avgRotationDays;
    if (!known(rot) || Number(rot) === 0 && !(r.soldLifetime > 0)) return NOT_REPORTED;
    return `${fmtN(rot)}d`;
  };

  const fastBlock = fast ? `
        <p class="example-lead">Using <strong>${esc(fast.vendor)}</strong> from your current data
        (relationship: ${known(fast.monthsRel) ? `${fmtN(fast.monthsRel)} months` : NOT_REPORTED}, since ${fast.firstArrival ? String(fast.firstArrival).slice(0, 7) : NOT_REPORTED}):</p>
        <div class="example">
            sold (NET, via SUM(qty)) = <strong>${known(fast.soldLifetime) ? `${fmtN(fast.soldLifetime)} pieces` : NOT_REPORTED}</strong> (refunds already deducted)<br>
            received = sold (${fmtN(fast.soldLifetime)}) + in_stock (${fmtN(fast.inStock)}) = <strong>${known(fast.received) ? `${fmtN(fast.received)} pieces` : NOT_REPORTED}</strong><br>
            sell_through = ${fmtN(fast.soldLifetime)} / ${fmtN(fast.received)} × 100 = <strong>${known(fast.sellThroughPct) ? `${fixed(fast.sellThroughPct, 1)}%` : NOT_REPORTED}</strong><br>
            turn / month  = ${fixed(fast.sellThroughPct, 1)} ÷ ${fmtN(fast.monthsRel)} = <strong>${known(fast.turnPctPerMonth) ? `${fixed(fast.turnPctPerMonth)}%/month` : NOT_REPORTED}</strong><br>
            rotation days = <strong>${guideRotation(fast)}</strong> (average age_in_ho on positive-qty rows only)<br>
            dead % = <strong>${known(fast.deadStockPct) ? `${fixed(fast.deadStockPct, 1)}%` : NOT_REPORTED}</strong> (pieces sitting 365+ days in current stock)<br>
            <strong>Verdict: ${verdictBadge('green')}</strong> — Turn ≥ 3 AND measured rotation ≤ 90 days, both pass.
        </div>` : '<p><em>No fast vendor in current view to use as an example.</em></p>';

  const slowBlock = slow ? `
        <p class="example-lead">Using <strong>${esc(slow.vendor)}</strong> from your current data
        (relationship: ${known(slow.monthsRel) ? `${fmtN(slow.monthsRel)} months` : NOT_REPORTED}, since ${slow.firstArrival ? String(slow.firstArrival).slice(0, 7) : NOT_REPORTED}):</p>
        <div class="example">
            sold (NET, via SUM(qty)) = <strong>${known(slow.soldLifetime) ? `${fmtN(slow.soldLifetime)} pieces` : NOT_REPORTED}</strong> (refunds already deducted)<br>
            received = ${fmtN(slow.soldLifetime)} + ${fmtN(slow.inStock)} = <strong>${known(slow.received) ? `${fmtN(slow.received)} pieces` : NOT_REPORTED}</strong><br>
            sell_through = <strong>${known(slow.sellThroughPct) ? `${fixed(slow.sellThroughPct, 1)}%` : NOT_REPORTED}</strong> (looks fine by itself…)<br>
            but turn / month = ${fixed(slow.sellThroughPct, 1)} ÷ ${fmtN(slow.monthsRel)} = <strong>${known(slow.turnPctPerMonth) ? `${fixed(slow.turnPctPerMonth)}%/month` : NOT_REPORTED}</strong><br>
            and rotation days = <strong>${guideRotation(slow)}</strong> (vs the 270d threshold)<br>
            and dead % = <strong>${known(slow.deadStockPct) ? `${fixed(slow.deadStockPct, 1)}%` : NOT_REPORTED}</strong> (vs the 25% threshold)<br>
            <strong>Verdict: ${verdictBadge(verdictOf(slow) === 'dead' ? 'dead' : 'red')}</strong> — ${verdictOf(slow) === 'dead' ?
  "the dead-stock trigger fired: 25% or more of today's stock is 365+ days old, so this Slow vendor is Dead." :
  'a Slow trigger fired (turn &lt; 1.5 or rotation &gt; 270 days) with dead stock under 25%.'}
        </div>` : '<p><em>No slow vendor in current view.</em></p>';

  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Vendor Turn — Calculation Guide</title>
<style>
${guideFontFaces()}
:root {
${readGuideTokens()}
    --guide-font: "Roboto Condensed", "Arial Narrow", system-ui, sans-serif;
}
    *,*::before,*::after { box-sizing: border-box; }
    html,body { margin: 0; padding: 0; background: var(--color-canvas); font-family: var(--guide-font); color: var(--color-text); font-variant-numeric: tabular-nums; }
    .toolbar { position: sticky; top: 0; background: var(--color-surface); border-bottom: 1px solid var(--color-border); padding: 10px 16px; display: flex; justify-content: space-between; align-items: center; gap: 12px; z-index: 10; }
    .toolbar .print { min-height: 44px; background: var(--color-accent-hover); color: var(--color-text-inverse); border: 1px solid var(--color-accent-hover); padding: 8px 18px; border-radius: 8px; font-weight: 600; font-family: var(--guide-font); cursor: pointer; font-size: 14px; }
    .toolbar .print:focus-visible { outline: 2px solid var(--color-accent-hover); outline-offset: 2px; }
    .toolbar__title { font-size: 13px; color: var(--color-text-muted); }
    .example-lead { margin: 6px 0 0; }
    .rule__note { font-size: 12px; }
    .page { max-width: 820px; margin: 24px auto; background: var(--color-surface); padding: 56px 64px; border: 1px solid var(--color-border); border-radius: 16px; }
    h1 { font-size: 26px; margin: 0 0 6px; letter-spacing: -0.01em; }
    h2 { font-size: 18px; margin: 32px 0 12px; padding-bottom: 6px; border-bottom: 2px solid var(--color-border); }
    h3 { font-size: 15px; margin: 18px 0 6px; color: var(--color-text-soft); }
    p, li { font-size: 13px; line-height: 1.55; color: var(--color-text-soft); }
    .meta { color: var(--color-text-muted); font-size: 12px; margin-bottom: 24px; }
    .lead { background: var(--color-provenance-soft); border-left: 3px solid var(--color-provenance); padding: 14px 18px; border-radius: 8px; margin: 16px 0 24px; font-size: 13px; }
    .metric { border: 1px solid var(--color-border); border-radius: 10px; padding: 16px 18px; margin: 12px 0; }
    .metric h3 { margin-top: 0; }
    .formula { background: var(--color-surface-inset); border: 1px solid var(--color-border); padding: 10px 14px; border-radius: 8px; font-family: var(--guide-font); font-size: 12.5px; letter-spacing: 0.01em; white-space: pre-wrap; margin: 8px 0; color: var(--color-text); }
    .example { background: var(--color-success-soft); border-left: 3px solid var(--color-success); padding: 12px 16px; border-radius: 8px; font-family: var(--guide-font); font-size: 12px; margin: 8px 0; line-height: 1.7; }
    .badge { display: inline-block; padding: 3px 10px; border-radius: 4px; font-size: 12px; font-weight: 600; letter-spacing: 0.04em; }
    .badge--fast { background: var(--color-success-soft); color: var(--color-success); }
    .badge--ok   { background: var(--color-warning-soft); color: var(--color-warning); }
    .badge--slow { background: var(--color-danger-soft);  color: var(--color-danger); }
    .badge--dead { background: var(--color-surface-inset); color: var(--color-text-muted); }
    table { width: 100%; border-collapse: collapse; margin: 12px 0; font-size: 12px; }
    th, td { border: 1px solid var(--color-border); padding: 8px 10px; text-align: left; }
    th { background: var(--color-surface-muted); font-weight: 600; }
    td.num, th.num { text-align: right; }
    ul { padding-left: 22px; margin: 8px 0; }
    .kpi-strip { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin: 8px 0 20px; }
    .kpi { background: var(--color-surface-muted); border: 1px solid var(--color-border); padding: 10px 12px; border-radius: 8px; }
    .kpi .lab { color: var(--color-text-muted); font-size: 11px; letter-spacing: 0.05em; text-transform: uppercase; }
    .kpi .val { font-size: 18px; font-weight: 600; margin-top: 2px; }
    .rules { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin: 12px 0; }
    .rule { padding: 14px 16px; border-radius: 10px; }
    .rule.fast  { background: var(--color-success-soft); border-left: 4px solid var(--color-success); }
    .rule.ok    { background: var(--color-warning-soft); border-left: 4px solid var(--color-warning); }
    .rule.slow  { background: var(--color-danger-soft);  border-left: 4px solid var(--color-danger); }
    .rule.dead  { background: var(--color-surface-muted); border-left: 4px solid var(--color-text-muted); }
    .kpi .val small { font-size: 11px; font-weight: 400; color: var(--color-text-muted); }
    .rule h3 { margin-top: 0; }
    footer { margin-top: 32px; padding-top: 16px; border-top: 1px solid var(--color-border); font-size: 11px; color: var(--color-text-muted); text-align: center; }
    @media (max-width: 760px) {
        .page { padding: 24px 18px; margin: 12px; }
        .kpi-strip { grid-template-columns: repeat(2, 1fr); }
        .rules { grid-template-columns: 1fr; }
    }
    @media print {
        html, body { background: var(--color-surface); }
        .toolbar { display: none; }
        .page { padding: 24px; margin: 0; max-width: none; border: 0; border-radius: 0; }
        .metric, .rule, table { page-break-inside: avoid; }
        h2 { page-break-after: avoid; }
    }
</style>
</head><body>
<div class="toolbar">
    <span class="toolbar__title">Vendor Turn — Calculation Guide</span>
    <span id="guide-print"></span>
</div>
<div class="page">

<h1>Vendor Turn — How the Numbers Are Calculated</h1>
<p class="meta">Generated ${esc(today)} · Window: ${esc(from)} → ${esc(to)} · ${known(summary.vendorCount) ? `${fmtN(summary.vendorCount)} vendors in current view` : NOT_REPORTED}</p>

<div class="lead">
    <strong>Sir's formula:</strong> Sell-through % ÷ Months of relationship = Turn % per month.<br>
    This guide explains every number on the Vendor Turn page using your <em>actual</em> data.
    All calculations come from two PostgreSQL tables: <code>sales.transactions</code> (lifetime sales)
    and <code>inventory.stock_snapshots</code> (latest daily snapshot).
</div>

<h2>Current snapshot — for context</h2>
<div class="kpi-strip">
    <div class="kpi"><div class="lab">Vendors</div><div class="val">${fmtN(summary.vendorCount)}</div></div>
    <div class="kpi"><div class="lab">Received (lifetime)</div><div class="val">${fmtN(summary.totalReceived)}</div></div>
    <div class="kpi"><div class="lab">Sold (lifetime)</div><div class="val">${fmtN(summary.totalSold)}</div></div>
    <div class="kpi"><div class="lab">Lifetime revenue</div><div class="val">${guideTotal(summary.totalRevenue, summary.revenueVendors, summary.vendorCount)}</div></div>
    <div class="kpi"><div class="lab">Current stock</div><div class="val">${fmtN(summary.totalInStock)}</div></div>
    <div class="kpi"><div class="lab">Stuck capital</div><div class="val">${guideTotal(summary.totalStockValue, summary.stockValueVendors, summary.vendorCount)}</div></div>
    <div class="kpi"><div class="lab">Dead (365+ days)</div><div class="val">${fmtN(summary.totalDead)}</div></div>
    <div class="kpi"><div class="lab">Avg turn / month</div><div class="val">${known(summary.avgTurn) ? `${fixed(summary.avgTurn)}%` : NOT_REPORTED}</div></div>
</div>

<h2>Data sources (single source of truth)</h2>
<ul>
    <li><strong>Source = PostgreSQL only.</strong> The page reads straight from PG on every load — no MSSQL touched at request time. Upstream sync into PG runs on its own pipeline / cron.</li>
    <li><strong>sales.transactions</strong> — every sold piece AND every refund (refunds have <code>qty = -1</code> and negative <code>finalsalepricewithtax</code>). All sold counts use <code>SUM(qty)</code> so refunds net out automatically.</li>
    <li><strong>inventory.stock_snapshots</strong> (latest <code>snapshot_date</code>) — every unsold piece with VENDERNAME, AGE_HO, Stock_Value. Refreshes nightly via its own pipeline.</li>
    <li><strong>Vendor matching:</strong> case-insensitive UPPER(TRIM(name)) on both sides — 99% of vendors overlap cleanly.</li>
    <li><strong>Date filter:</strong> only narrows the "Revenue in window" and "Pieces sold in window" columns. All lifetime metrics ignore it.</li>
    <li><strong>Live:</strong> the page re-reads PG on every page open / tab focus / 60s / Reload click. No caches, no materialized views.</li>
</ul>

<h2>Every metric — formula and live example</h2>

<div class="metric">
    <h3>1. Received (lifetime)</h3>
    <div class="formula">Received = Sold (lifetime) + In stock (today)</div>
    <p>Total pieces this vendor has ever <em>net</em> shipped you. Since
       <strong>Sold</strong> is <code>SUM(qty)</code> (refunds net out automatically),
       <strong>Received</strong> already reflects returned pieces as still
       being in your inventory.</p>
</div>

<div class="metric">
    <h3>2. Sold (lifetime) — NET</h3>
    <div class="formula">Sold = SUM(qty) FROM sales.transactions WHERE vendorname = X</div>
    <p><strong>Net pieces sold.</strong> A sale carries <code>qty = +1</code>;
       a customer return carries <code>qty = -1</code>. Summing them gives
       net sold automatically — no separate refund calculation needed.</p>
</div>

<div class="metric">
    <h3>3. In stock (today)</h3>
    <div class="formula">In stock = SUM(NULLIF("QTY", '')::numeric) FROM inventory.stock_snapshots
WHERE snapshot_date = MAX(snapshot_date) AND "VENDERNAME" = X</div>
    <p>From the most recent daily snapshot in PostgreSQL. The latest
       snapshot date is shown in the result line so freshness is always
       visible.</p>
</div>

<div class="metric">
    <h3>4. Months of relationship — first arrival math</h3>
    <div class="formula">first_arrival = LEAST(sales_arrival, stock_arrival)

   sales_arrival = MIN(sale_date − age_in_ho)   over sold pieces (qty &gt; 0, age ≥ 0)
   stock_arrival = MIN(snapshot_date − AGE_HO)  over current-stock pieces

months_of_relationship = ROUND( (today − first_arrival) ÷ 30 ), minimum 1</div>
    <p>How long ago the <strong>very first piece</strong> from this vendor
       arrived. Both sources are checked and the OLDER one wins — a piece
       can't sell before it arrives. No upper age limit: an 8-year-old row
       counts as 8 years. A vendor with no usable age data on either side
       has no first arrival, so its first arrival, months and turn read
       "Not reported". Its verdict still counts it as a 1-month relationship,
       as the verdict rules always have.</p>
</div>

<div class="metric">
    <h3>5. Sell-through %</h3>
    <div class="formula">sell_through_pct = (Sold ÷ Received) × 100</div>
    <p>Of every piece this vendor ever shipped, what percent has
       actually <strong>net</strong> sold (after returns are deducted)?
       A vendor with nothing net received has no sell-through (nor turn or
       stuck %): it reads "Not reported", never 0%.</p>
</div>

<div class="metric">
    <h3>6. Turn % per month — Sir's formula</h3>
    <div class="formula">turn_pct_per_month = sell_through_pct ÷ months_of_relationship</div>
    <p>The main metric. How much of total received stock cycles through
       per month of relationship. Higher = faster vendor.</p>
</div>

<div class="metric">
    <h3>7. Rotation days (truth check)</h3>
    <div class="formula">rotation = AVG(age_in_ho) FILTER (WHERE qty &gt; 0 AND age_in_ho ≥ 0)</div>
    <p>Average days a sold piece sat in HO before it was sold. Lower =
       faster. <strong>0 days is a real measurement</strong> — it means the
       vendor's pieces sell the same day they arrive (e.g. bullion lines).
       "Not reported" means no sold piece carried usable age data, so rotation cannot
       be measured for that vendor.</p>
</div>

<div class="metric">
    <h3>8. Stock aging — 5 buckets (Dead = 365+ days, matches Stock Overview)</h3>
    <div class="formula">Normal &lt;90d · Monitor 90-179d · Push 180-269d · Clearance 270-364d · Dead 365d+

dead_stock_pct = (pieces_dead ÷ in_stock) × 100</div>
    <p>With nothing in stock there is no dead share: it reads "Not reported", not 0%.</p>
</div>

<div class="metric">
    <h3>9. Stuck capital / revenue (₹) — NET</h3>
    <div class="formula">stuck capital = SUM("Stock_Value") on current pieces
lifetime revenue = SUM(finalsalepricewithtax) on ALL rows (refunds negative)
window revenue   = same, FILTER (sale_date BETWEEN window from AND to)</div>
    <p>A vendor with no piece in stock has ₹0 stuck. One piece without a
       Stock_Value makes that vendor's stuck capital "Not reported" (one sale
       line without a price does the same to its revenue) rather than a smaller
       figure shown as complete. A total over several vendors is the plain sum
       of the ones that are known and says how many that is ("7 of 8 vendors").</p>
</div>

<div class="metric">
    <h3>10. Weight view — Net Weight (g) and Carat (ct)</h3>
    <p>Everything above counts <strong>pieces</strong>. Pick a single category
       (Gold Plain, Diamond or PJWS) and switch the basis to
       <strong>Weight</strong> to run the identical formula on weight instead:</p>
    <div class="formula">Gold Plain, PJWS  →  Net Weight, in grams   (sales.nw / stock."NW")
Diamond           →  Carat, in ct              (sales.dmdwt / stock."Carat")

wt_received     = wt_sold_lifetime + wt_in_stock
wt_sell_through = wt_sold_lifetime ÷ wt_received × 100
wt_turn / month = wt_sell_through ÷ months_rel</div>
    <p><strong>Grams and carats are never added together</strong>, so the weight
       view needs exactly one category. "All", a multi-category selection, and
       "Others" all fall back to pieces. Others has an additional reason: no
       Others row has ever appeared in a stock snapshot, so its weight
       sell-through would read 100% for every vendor.</p>
    <p><strong>The Fast / OK / Slow / Dead verdict always stays on pieces</strong>, in
       both views. The thresholds below were calibrated on piece sell-through.
       PJWS in particular reads roughly 65% lower by weight — the pieces being
       sold average ~18.7 g while the pieces sitting in stock average ~30.8 g.
       That gap is product mix, not vendor performance, so it must not be
       allowed to turn a good vendor red.</p>
</div>

<div class="metric">
    <h3>11. Showroom coverage — why a missing snapshot is not zero stock</h3>
    <p>Every sell-through, stuck and dead figure divides by
       <em>in stock today</em>, which comes from the latest stock snapshot. If a
       showroom is missing from that snapshot, its stock is absent from the
       denominator and turn reads <strong>higher</strong> than reality.</p>
    <p>That is a real incident, not a hypothetical: N18 (Sector 18, Noida) had
       sales, payments and CRM data from 15-Aug-2026 but <strong>zero</strong>
       stock rows, because the 00:00 snapshot ran before that showroom's server
       was reachable and never retried. The page now shows a warning banner
       whenever a showroom is missing, instead of quietly reporting a smaller
       denominator as fact.</p>
</div>

<h2>Verdict classification — Fast / OK / Slow / Dead</h2>
<p>Three rules decide the verdict. The Slow rule's vendors are then split in
   two on its own dead-stock trigger — no new threshold — so every vendor
   has exactly one of four verdicts.</p>
<div class="rules">
    <div class="rule fast">
        <h3>${verdictBadge('green')} Fast</h3>
        <div class="formula">Turn / mo ≥ 3
AND
measured rotation ≤ 90 days</div>
        <p class="rule__note">Both must hold. Same-day rotation (0 d) counts — it is the fastest possible. Maintain or expand orders.</p>
    </div>
    <div class="rule ok">
        <h3>${verdictBadge('amber')} OK</h3>
        <div class="formula">Everything else
(not Fast, not Slow, not Dead)</div>
        <p class="rule__note">Moving stock at reasonable pace. Hold steady, review category mix.</p>
    </div>
    <div class="rule slow">
        <h3>${verdictBadge('red')} Slow</h3>
        <div class="formula">Turn / mo &lt; 1.5
OR Rotation &gt; 270d
(and Dead % under 25)</div>
        <p class="rule__note">Either one triggers. Reduce orders or liquidate stock.</p>
    </div>
    <div class="rule dead">
        <h3>${verdictBadge('dead')} Dead</h3>
        <div class="formula">Not Fast
AND Dead % ≥ 25
(365+ days in stock)</div>
        <p class="rule__note">The Slow rule's dead-stock trigger. Counted here instead of Slow, whatever the turn. Reduce orders or liquidate stock.</p>
    </div>
</div>

<h2>Worked example — a Fast vendor</h2>
${fastBlock}

<h2>Worked example — a Slow vendor</h2>
${slowBlock}

<h2>Live snapshot — sample vendors from your current view</h2>
<table>
<thead><tr>
    <th>Vendor</th>
    <th class="num">Received</th>
    <th class="num">Sold</th>
    <th class="num">Stock</th>
    <th class="num">Months</th>
    <th class="num">Sell-thru</th>
    <th class="num">Turn/mo</th>
    <th class="num">Rotation</th>
    <th class="num">Dead %</th>
    <th>Verdict</th>
</tr></thead>
<tbody>
${exampleRows.map((r) => `
    <tr>
        <td>${esc(r.vendor)}</td>
        <td class="num">${fmtN(r.received)}</td>
        <td class="num">${fmtN(r.soldLifetime)}</td>
        <td class="num">${fmtN(r.inStock)}</td>
        <td class="num">${fmtN(r.monthsRel)}</td>
        <td class="num">${known(r.sellThroughPct) ? `${fixed(r.sellThroughPct, 1)}%` : NOT_REPORTED}</td>
        <td class="num">${fixed(r.turnPctPerMonth)}</td>
        <td class="num">${guideRotation(r)}</td>
        <td class="num">${r.inStock > 0 && known(r.deadStockPct) ? `${fixed(r.deadStockPct, 1)}%` : NOT_REPORTED}</td>
        <td>${verdictBadge(r.verdict)}</td>
    </tr>`).join('')}
</tbody>
</table>

<footer>
    Sunaar — The Jeweller ERP · Vendor Turn calculation guide · Generated from live PostgreSQL data.
</footer>

</div>
<script>
/* The print control is created here, not written as markup: this document
   is generated outside React, so it cannot use AppButton, and the app page
   itself must stay free of raw control markup. */
(function () {
    var slot = document.getElementById('guide-print');
    if (!slot) return;
    var action = document.createElement('button');
    action.type = 'button';
    action.className = 'print';
    action.textContent = 'Save as PDF / Print';
    action.addEventListener('click', function () { window.print(); });
    slot.appendChild(action);
}());
</script>
</body></html>`;
};

const openCalculationGuide = ({ summary, rows, from, to }) => {
  /* Open the window FIRST, synchronously inside the click handler, so
     the browser keeps the "user gesture" context that authorises
     pop-ups. Do NOT pass 'noopener' — that makes window.open return
     null, which we'd misread as a blocked pop-up. */
  const win = window.open('about:blank', '_blank');
  if (!win) return false;
  const html = buildGuideHtml({ summary, rows, from, to });
  win.document.open();
  win.document.write(html);
  win.document.close();
  try {win.document.title = 'Vendor Turn — Calculation Guide';} catch {/* ignore */}
  return true;
};

/* ─── Small pieces ──────────────────────────────────────────────────── */

/* Verdict pill — the anvatrix badge (pill + dot) in the verdict's state
   tone; the word is always there, never colour alone. When the row's
   turn is "Not reported" the title says how the unchanged verdict rules
   read it, so a verdict never looks drawn from a figure that is shown as
   missing (the rule itself is an open owner question). */
const TURN_MISSING_NOTE = ' Turn is not reported for this vendor; the verdict rules read it as they always have '
  + '(nothing net received as 0%/month, an unknown first arrival as a 1-month relationship).';
const VerdictPill = ({ kind, turnMissing = false }) => {
  const tone = kind in VERDICT_META ? kind : 'amber';
  const m = VERDICT_META[tone];
  return (
    <span className={`ax-badge ax-badge-pill ax-badge-${m.tone} vtx-verdict`} title={`${m.rule}. ${m.advice}.${turnMissing ? TURN_MISSING_NOTE : ''}`}>
            <span className="ax-badge-dot" aria-hidden />
            {m.label}
        </span>);

};

/* Sortable column label — a shared Button. aria-pressed says which of the
   list's sorts is in force; the "Sort by" select names it in words. */
const SortHeader = ({ label, sort, current, onSort, hint }) =>
<Button
  label={label}
  variant="ghost"
  size="sm"
  className={`vtx-th ${current === sort ? 'is-on' : ''}`.trim()}
  aria-pressed={current === sort}
  onClick={() => onSort(sort)}
  title={hint ? `Sort by ${label} — ${hint}` : `Sort by ${label}`} />;



/* Stacked 5-bucket aging bar + legend.
   Reads NET WEIGHT (g) or CARAT (ct) whenever a unit is in scope, and falls
   back to piece counts only when it is not — a vendor spanning several
   categories has no single weight, because grams and carats do not add. */
const AgingBar = ({ row, unit = null }) => {
  const useWt = !!unit && known(row[AGE_BUCKETS[0].wtKey]);
  const rawOf = (b) => useWt ? row[b.wtKey] : row[b.key];
  const valOf = (b) => {
    const raw = rawOf(b);
    return known(raw) ? Number(raw) : 0;
  };
  const fmtV = (b) => {
    const raw = rawOf(b);
    if (!known(raw)) return NOT_REPORTED;
    return useWt ? fmtWt(raw, unit) : fmtN(raw);
  };

  const total = AGE_BUCKETS.reduce((s, b) => s + valOf(b), 0);
  if (total === 0) return <div className="vtx-aging-legend">No stock today.</div>;
  const tip = AGE_BUCKETS.map((b) => `${b.label} (${b.range}): ${fmtV(b)}`).join('\n');
  return (
    <>
            <div className="vtx-aging" title={tip} aria-hidden>
                {AGE_BUCKETS.map((b, i) => {
          const v = valOf(b);
          if (v === 0) return null;
          return (
            <span
              key={b.key}
              className={`vtx-age vtx-age--${AGE_TONE[i]}`}
              style={{ width: `${v / total * 100}%` }} />);


        })}
            </div>
            <div className="vtx-aging-legend">
                {AGE_BUCKETS.map((b, i) =>
        <span key={b.key}>
                        <i className={`vtx-age vtx-age--${AGE_TONE[i]}`} aria-hidden />
                        {b.label} {b.range} <strong>{fmtV(b)}</strong>
                    </span>
        )}
            </div>
        </>);

};

/* One category breakdown line (or its empty variant).
   THIS is where weight belongs most naturally: every row is a SINGLE
   category, so its unit is never ambiguous — Gold Plain and PJWS in grams,
   Diamond in carat. `cat` carries weightAvailable / weightUnit straight
   from the API. Others has no unit (stock has never held an Others row),
   so that row alone falls back to pieces and says so. */
const CatRow = ({ option, data, unit = null }) => {
  const dot = <span className={`vtx-catdot vtx-catdot--${option.value}`} aria-hidden />;
  if (!data) {
    return (
      <div className="vtx-catrow is-empty">
                <span className="vtx-catrow__name">
                    {dot}
                    {option.label}
                </span>
                <span className="vtx-catrow__empty">No activity in this category</span>
            </div>);

  }
  const v = data.verdict || verdictOf(data);
  /* Weight only when this category actually has a unit AND a measured
     number. Otherwise pieces — never a fabricated 0.00 g. */
  const useWt = !!unit && known(data.wtInStock);
  const turnV = useWt ? data.wtTurnPctPerMonth : data.turnPctPerMonth;
  const sellV = useWt ? data.wtSellThroughPct : data.sellThroughPct;
  return (
    <div className="vtx-catrow">
            <span className="vtx-catrow__name" title={useWt ?
      `${option.label} — measured in ${unit === 'ct' ? 'carat' : 'net weight (grams)'}` :
      `${option.label} — measured in pieces (no weight data for this category)`}>
                {dot}
                {option.label}
                <small className="vtx-catunit">{useWt ? unit : 'pcs'}</small>
            </span>
            <span><VerdictPill kind={v} turnMissing={!known(data.turnPctPerMonth)} /></span>
            <span className="num strong" title="Turn % / month">{fixed(turnV)}</span>
            <span className="num" title="Sell-through">{fmtPct(sellV)}</span>
            <span className="num hide-md" title="Rotation">{rotationLabel(data)}</span>
            <span className="num hide-md" title={useWt ? (known(data.inStock) ? `${fmtN(data.inStock)} pcs in stock` : NOT_REPORTED) : 'In stock'}>
                {useWt ? fmtWt(data.wtInStock, unit) : fmtN(data.inStock)}
            </span>
            <span className="num hide-sm" title={rsTitle(data.valueWindow)}>
                {useWt ?
        known(data.wtSoldWindow) ? fmtWt(data.wtSoldWindow, unit) : NOT_REPORTED :
        known(data.valueWindow) ? compactRs(data.valueWindow) : NOT_REPORTED}
            </span>
        </div>);

};

/* Window revenue in the detail. A reported ₹0 means no sales in the picked
   dates and says so; a negative figure (returns above sales in the window)
   keeps its sign; only an unreported figure reads "Not reported". */
const windowValue = (row, useWt, unit) => {
  if (!known(row.valueWindow)) return <span title={NOT_REPORTED}>{NOT_REPORTED}</span>;
  const rs = Number(row.valueWindow);
  if (rs === 0) {
    return (
      <span>
                {useWt ? known(row.wtSoldWindow) ? fmtWt(row.wtSoldWindow, unit) : NOT_REPORTED : compactRs(0)}
                {' '}<small className="vtx-na">no sales in window</small>
            </span>);

  }
  if (useWt) {
    return (
      <span title={`${compactRs(rs)}${known(row.soldWindow) ? ` · ${fmtN(row.soldWindow)} pcs` : ''}`}>
                {fmtWt(row.wtSoldWindow, unit)} <small>({compactRs(rs)})</small>
            </span>);

  }
  return (
    <span title={fullRs(rs)}>
            {compactRs(rs)}
            {rs < 0 ? <small> net of returns</small> : known(row.soldWindow) ? <small> ({fmtN(row.soldWindow)} pcs)</small> : null}
        </span>);

};

/* Expanded detail: the secondary figures + stock aging + category
   breakdown. Turn, sell-through, rotation and ₹ stuck are on the row
   itself; the detail repeats sell-through and turn only when it can show
   them by weight while the row is in pieces. */
const VendorDetail = ({
  row, breakdown, breakdownLoading, breakdownError, onRetryBreakdown, weightUnit = null
}) => {
  /* Which unit can the VENDOR-LEVEL metrics honestly use?
     Either the page is already scoped to one category (weightUnit), or
     the breakdown shows this vendor is active in exactly one
     weight-capable category — in which case its totals ARE that
     category's totals. Anything else spans grams and carats, which do
     not add, so the top block stays in pieces and the per-category rows
     below carry the weight instead. */
  const active = (breakdown || []).filter((c) => c.data && c.weightAvailable);
  const detailUnit = weightUnit || (
  active.length === 1 ? active[0].weightUnit : null);
  const useWt = !!detailUnit && known(row.wtInStock);
  /* The row shows pieces unless the page itself is in weight mode. */
  const weightTwins = useWt && !weightUnit;

  const metrics = [
  { k: useWt ? `Received — ${detailUnit}` : 'Received (lifetime)',
    v: useWt ? fmtWt(row.wtReceived, detailUnit) : fmtN(row.received) },
  { k: useWt ? `Sold — ${detailUnit}` : 'Sold (lifetime)',
    v: useWt ? fmtWt(row.wtSoldLifetime, detailUnit) : fmtN(row.soldLifetime) },
  { k: useWt ? `In stock — ${detailUnit}` : 'In stock (today)',
    v: useWt ?
    <span title={known(row.inStock) ? `${fmtN(row.inStock)} pcs` : NOT_REPORTED}>{fmtWt(row.wtInStock, detailUnit)}</span> :
    fmtN(row.inStock) },
  { k: 'Months', v: known(row.monthsRel) ? <>{fmtN(row.monthsRel)} <small>mo</small></> : NOT_REPORTED },
  { k: 'First arrival', v: row.firstArrival ? prettyDate(String(row.firstArrival).slice(0, 10)) : NOT_REPORTED },
  /* Sold-out vendor (in_stock 0): the stock metrics aren't broken,
     they're NOT APPLICABLE — say so instead of bare dashes. */
  { k: useWt ? `Dead % 365+ (${detailUnit})` : 'Dead % (365+)',
    v: row.inStock > 0 ?
    useWt ? fmtPct(row.wtDeadPct) : fmtPct(row.deadStockPct) :
    <small className="vtx-na">sold out</small> },
  { k: useWt ? `Stuck % (${detailUnit})` : 'Stuck %',
    v: row.inStock > 0 ?
    useWt ? fmtPct(row.wtStuckPct) : fmtPct(row.stuckPct) :
    <small className="vtx-na">sold out</small> },
  { k: 'Avg age — stock', v: row.inStock > 0 ?
    known(row.avgAgeToday) ? `${fmtN(row.avgAgeToday)} d` : NOT_REPORTED :
    <small className="vtx-na">sold out</small> },
  { k: useWt ? `Sold in window — ${detailUnit}` : 'Window ₹', v: windowValue(row, useWt, detailUnit) },
  /* A reported lifetime figure renders as itself: ₹0 only for a real 0,
     and a net-negative figure keeps its sign. It used to print a literal
     ₹0 for every figure at or below zero. */
  { k: 'Lifetime revenue', v: known(row.valueLifetime) ?
    <span title={fullRs(row.valueLifetime)}>{compactRs(row.valueLifetime)}</span> :
    <span title={NOT_REPORTED}>{NOT_REPORTED}</span> },
  ...(weightTwins ? [
  { k: `Sell-through (${detailUnit})`, v: fmtPct(row.wtSellThroughPct) },
  { k: `Turn / month (${detailUnit})`,
    v: known(row.wtTurnPctPerMonth) ? <>{fixed(row.wtTurnPctPerMonth)} <small>%</small></> : NOT_REPORTED }] :
  [])];

  const showSkeleton = !!breakdownLoading && !breakdown && !breakdownError;
  return (
    <div className="vtx-detail">
            <dl className="vtx-detail__grid">
                {metrics.map((m) =>
        <div key={m.k} className="vtx-metric">
                        <dt>{m.k}</dt>
                        <dd>{m.v}</dd>
                    </div>
        )}
            </dl>

            <div className="vtx-caption">
                Stock aging · <b>
                    {useWt ?
          known(row.wtInStock) ? `${fmtWt(row.wtInStock, detailUnit)} today` : NOT_REPORTED :
          known(row.inStock) ? `${fmtN(row.inStock)} pcs today` : NOT_REPORTED}
                </b>
                {useWt && known(row.inStock) ? <small> · {fmtN(row.inStock)} pcs</small> : null}
            </div>
            <AgingBar row={row} unit={useWt ? detailUnit : null} />

            <div className="vtx-caption">
                Category breakdown <small>· each category in its own unit — Gold Plain and PJWS in grams, Diamond in carat</small>
            </div>

            {/* A failed breakdown request is an ERROR, never "no activity". */}
            {breakdownError ?
      <Banner
        tone="danger"
        title="Category breakdown could not load"
        body={breakdownError}
        action={<Button label="Retry" variant="secondary" size="sm" onClick={onRetryBreakdown} disabled={!!breakdownLoading} />} /> :


      <div className="vtx-cats">
                    {showSkeleton && Array.from({ length: 4 }).map((_, i) =>
        <div key={i} className="vtx-catskel" aria-hidden />
        )}
                    {!showSkeleton && CATEGORY_OPTIONS.map((opt) => {
          const cat = (breakdown || []).find((c) => c.slug === opt.value);
          return (
            <CatRow
              key={opt.value}
              option={opt}
              data={cat?.data || null}
              unit={cat?.weightAvailable ? cat.weightUnit : null} />);


        })}
                </div>
      }
        </div>);

};

/* The row's figures: turn bar, ₹ stuck, sell-through, rotation, verdict.
   Each figure carries its own label — read aloud always, shown on narrow
   screens and hidden visually on desktop, where the column head names it. */
const VendorFigures = ({ row, share, weightOn, weightUnit }) => {
  const turn = weightOn ? row.wtTurnPctPerMonth : row.turnPctPerMonth;
  const sell = weightOn ? row.wtSellThroughPct : row.sellThroughPct;
  const unit = weightOn && weightUnit ? ` (${weightUnit})` : '';
  return (
    <span className="vtx-figs">
            <span className="vtx-fig vtx-fig--turn">
                <span className="vtx-fig__k">Turn / mo{unit}</span>
                {known(turn) ?
        <span className="vtx-turn">
                        <span className="vtx-turnbar" aria-hidden>
                            <span className="vtx-turnbar__fill" style={{ width: `${Math.round((share || 0) * 1000) / 10}%` }} />
                        </span>
                        <span className="vtx-turn__v">{fixed(turn)}<small>%/mo</small></span>
                    </span> :
        <span className="vtx-fig__v is-missing">{NOT_REPORTED}</span>}
            </span>
            <span className="vtx-fig vtx-fig--stuck">
                <span className="vtx-fig__k">₹ Stuck</span>
                <span className={`vtx-fig__v${known(row.stockValue) ? '' : ' is-missing'}`} title={rsTitle(row.stockValue)}>{fmtRs(row.stockValue)}</span>
            </span>
            <span className="vtx-fig vtx-fig--sell">
                <span className="vtx-fig__k">Sell-thru{unit}</span>
                <span className={`vtx-fig__v${known(sell) ? '' : ' is-missing'}`}>{fmtPct(sell)}</span>
            </span>
            <span className="vtx-fig vtx-fig--rot">
                <span className="vtx-fig__k">Rotation</span>
                <span className={`vtx-fig__v${rotationLabel(row) === NOT_REPORTED ? ' is-missing' : ''}`}>{rotationLabel(row)}</span>
            </span>
            <span className="vtx-fig vtx-fig--verdict">
                <span className="vtx-fig__k">Verdict</span>
                <VerdictPill kind={row.verdict || verdictOf(row)} turnMissing={!known(row.turnPctPerMonth)} />
            </span>
        </span>);

};

/* One verdict bucket — the anvatrix clickable Stat (.ax-stat-pick). */
const BUCKET_META = {
  all: { label: 'All vendors', rule: 'Every vendor in the current filters' },
  ...Object.fromEntries(VERDICT_KEYS.map((key) => [key, VERDICT_META[key]]))
};

/* Count and ₹ stuck at once (owner, 24-Sep-2026). The ₹ is the sum of the
   vendors whose stock value is known; a partial sum names its coverage, an
   unknown one says "Not reported" — never ₹0. */
const Bucket = ({ bucketKey, figure, pressed, missing, onPick }) => {
  const meta = BUCKET_META[bucketKey];
  const count = figure?.count ?? null;
  const vendors = count === 1 ? 'vendor' : 'vendors';
  const stuck = stuckCaption(figure || {});
  const caption = stuck ?
  <>
            <span
      className={`vtx-bucket__stuck${stuck.missing ? ' is-missing' : ''}`}
      title={stuck.missing ?
      '₹ stuck not reported: no vendor in this bucket reported a stock value today' :
      `${fullRs(figure.stuck)} stock value today${stuck.coverage ? ` — the vendors with a value: ${stuck.coverage}` : ''}`}>
                {stuck.text}
            </span>
            {stuck.coverage ?
    <span className="vtx-bucket__cover"> for {stuck.coverage}</span> :
    null}
        </> :
  null;
  return (
    <Button
      variant="ghost"
      className={`ax-stat-pick vtx-bucket vtx-bucket--${bucketKey}${pressed ? ' is-on' : ''}`}
      aria-pressed={pressed}
      title={`${meta.label}: ${meta.rule}. ${pressed && bucketKey !== 'all' ? 'Select again to show every vendor.' : 'Select to show only these vendors.'}`}
      onClick={() => onPick(bucketKey)}>
            <Stat
        label={
        <span className="vtx-bucket__label">
                        {bucketKey === 'all' ? null : <span className={`vtx-chipdot vtx-chipdot--${bucketKey}`} aria-hidden />}
                        {meta.label}
                    </span>
        }
        value={count !== null ?
        <span>{fmtN(count)}{' '}<small className="vtx-bucket__unit">{vendors}</small></span> :
        null}
        missing={count !== null ? null : missing}
        caption={caption} />
        </Button>);

};

/* Column head — the same flex geometry as a RecordList row head, so each
   label sits over its figure; the hidden caret keeps the right edge. */
const ColumnHead = ({ sortBy, onSort, weightOn, weightUnit }) => {
  const unit = weightOn && weightUnit ? ` (${weightUnit})` : '';
  return (
    <div className="ax-list-head vtx-colhead" role="group" aria-label="Sort the vendor list">
            <span className="ax-list-main"><span className="vtx-colhead__k">Vendor</span></span>
            <span className="ax-list-aside">
                <span className="ax-list-figure">
                    <span className="vtx-figs">
                        <span className="vtx-fig vtx-fig--turn">
                            <SortHeader label={`Turn / mo${unit}`} sort={weightOn ? 'wt_turn' : 'turn'} current={sortBy} onSort={onSort}
              hint="best first; the bar compares each vendor with the fastest on this page" />
                        </span>
                        <span className="vtx-fig vtx-fig--stuck">
                            <SortHeader label="₹ Stuck" sort="stockvalue" current={sortBy} onSort={onSort} hint="most first" />
                        </span>
                        <span className="vtx-fig vtx-fig--sell">
                            <SortHeader label={`Sell-thru${unit}`} sort={weightOn ? 'wt_sellthru' : 'sellthru'} current={sortBy} onSort={onSort} hint="best first" />
                        </span>
                        <span className="vtx-fig vtx-fig--rot">
                            <SortHeader label="Rotation" sort="rotation" current={sortBy} onSort={onSort} hint="fastest first" />
                        </span>
                        <span className="vtx-fig vtx-fig--verdict"><span className="vtx-colhead__k">Verdict</span></span>
                    </span>
                </span>
            </span>
            <span className="ax-list-caret vtx-colhead__caret" aria-hidden><Icon name="chevronRight" size={18} /></span>
        </div>);

};

/* "How this is worked out" — short, in words; the printable guide has
   the full working with live examples. */
const HowItWorks = ({ id, onOpenGuide, guideDisabled }) =>
<div className="vtx-how" id={id}>
        <dl className="vtx-how__terms">
            <div>
                <dt>Turn / month — Sir's formula</dt>
                <dd>Sell-through % ÷ months since the vendor's first piece arrived. Higher is faster.</dd>
            </div>
            <div>
                <dt>Sell-through</dt>
                <dd>Pieces sold (net of returns) ÷ pieces received. Received = sold + in stock today.</dd>
            </div>
            <div>
                <dt>Rotation</dt>
                <dd>Average days a sold piece waited before it sold. Lower is faster.</dd>
            </div>
            <div>
                <dt>₹ Stuck and dead</dt>
                <dd>Stock value of the vendor's pieces in the latest nightly snapshot. Dead = in stock 365 days or more. A piece without a value makes the vendor's ₹ stuck "Not reported"; a tile total adds the known ones and says how many.</dd>
            </div>
        </dl>
        <ul className="vtx-how__rules">
            <li><VerdictPill kind="green" /><span>Turn ≥ 3%/month and rotation ≤ 90 days (a sold-out vendor with no rotation data also counts).</span></li>
            <li><VerdictPill kind="amber" /><span>Everything between Fast and Slow.</span></li>
            <li><VerdictPill kind="red" /><span>Turn &lt; 1.5%/month or rotation &gt; 270 days, with under 25% of today's stock dead.</span></li>
            <li><VerdictPill kind="dead" /><span>Not Fast, and 25% or more of today's stock dead (365+ days) — the Slow rule's dead-stock trigger, counted on its own.</span></li>
        </ul>
        <p className="vtx-how__note">
            The verdict always counts pieces, in the weight view too. The window dates change only
            Window ₹ in each vendor's detail; every other figure is lifetime. The turn bar compares
            each vendor with the fastest vendor on the page you are looking at.
        </p>
        <div>
            <Button
      variant="secondary"
      size="sm"
      icon={<IconInfo size={15} />}
      label="Open the full calculation guide"
      title="Printable guide with the working, using your live numbers"
      onClick={onOpenGuide}
      disabled={guideDisabled} />
        </div>
    </div>;


/* ─── Page ──────────────────────────────────────────────────────────── */

export const VendorTurnDashboard = () => {
  const { user } = useAuth();
  const allowExport = canExportStock(user);

  const [from, setFrom] = useState(monthStartIST);
  const [to, setTo] = useState(todayIST);
  const [q, setQ] = useState('');
  const [dQ, setDQ] = useState('');
  /* Applied threshold + the raw text the user typed. An unusable entry
     shows a field error and keeps the last good threshold — it is never
     silently coerced to 0 (which would quietly widen the register). */
  const [minPieces, setMinPieces] = useState(DEFAULT_MIN_PIECES);
  const [minPiecesText, setMinPiecesText] = useState(String(DEFAULT_MIN_PIECES));
  const [sortBy, setSortBy] = useState('turn');
  const [selectedVerdicts, setSelectedVerdicts] = useState([]);
  /* Category is SINGLE-select (owner decision 2026-08-19): "PJWS,
     Diamond, Gold Plain ko alag-alag dekhna hai". Empty array = All.
     Kept as an array because the API contract is a slug list. */
  const [selectedCategories, setSelectedCategories] = useState([]);
  const [basis, setBasis] = useState('pieces');
  const [page, setPage] = useState(1);
  const [howOpen, setHowOpen] = useState(false);
  /* Phone only: the filter fields fold behind a Filters button. */
  const [filtersOpen, setFiltersOpen] = useState(false);

  const [busyExport, setBusyExport] = useState(false);
  const [openVendor, setOpenVendor] = useState(null);
  /* Per-vendor category breakdown cache, keyed by vendor name. Each entry
     is { categories } on success or { error } on failure — a failure is
     never stored as an empty category list. */
  const [breakdownCache, setBreakdownCache] = useState({});
  const [breakdownLoading, setBreakdownLoading] = useState({});
  /* The last verdict buckets the server sent, for the current filters only
     (see rememberBuckets) — what the tiles show while a bucket's list loads. */
  const [bucketMemo, setBucketMemo] = useState({ key: null });

  const maxDate = todayIST();
  const minPiecesError = (() => {
    const text = String(minPiecesText).trim();
    if (text === '') return MIN_PIECES_ERROR;
    const value = Number(text);
    if (!Number.isFinite(value) || value < 0 || !Number.isInteger(value)) return MIN_PIECES_ERROR;
    return null;
  })();

  /* Debounce search so we don't roundtrip per keystroke. */
  useEffect(() => {
    const t = setTimeout(() => setDQ(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);

  /* Same for the threshold: apply only a valid number, after a pause. */
  useEffect(() => {
    if (minPiecesError) return undefined;
    const value = Number(String(minPiecesText).trim());
    const t = setTimeout(() => setMinPieces(value), 300);
    return () => clearTimeout(t);
  }, [minPiecesText, minPiecesError]);

  /* New filters → snap back to page 1 (page is part of the query key). */
  useEffect(() => {setPage(1);setOpenVendor(null);},
  [from, to, dQ, minPieces, sortBy, selectedVerdicts, selectedCategories, basis]);

  /* Weight needs exactly one weight-capable category. Leaving that scope
     (back to All, or over to Others) drops silently back to pieces, and
     a weight sort would then be meaningless — reset it too, so the user
     never sees rows ordered by a column that is no longer on screen. */
  const weightEligible = selectedCategories.length === 1 &&
  WEIGHT_CAPABLE.has(selectedCategories[0]);
  useEffect(() => {
    if (weightEligible) return;
    if (basis !== 'pieces') setBasis('pieces');
    if (String(sortBy).startsWith('wt_')) setSortBy('turn');
  }, [weightEligible, basis, sortBy]);

  /* Vendor turn list — every filter is in the key so each variant caches
     independently. Vendor turn is intentionally always-fresh on the backend
     (no response cache), so staleTime 0 + a 60s foregrounded refetch keep it
     live; refetchOnWindowFocus (global default) covers tab focus. */
  const vtQ = useApiQuery(
    ['sales', 'vendor-turn', { from, to, page, perPage: PAGINATION_PAGE_SIZE, q: dQ, minPieces, sortBy, verdicts: selectedVerdicts, mainCategories: selectedCategories, basis }],
    async () => {
      try {
        return await salesApi.vendorTurn({
          from, to, page, perPage: PAGINATION_PAGE_SIZE,
          q: dQ, sortBy, minPieces,
          verdicts: selectedVerdicts,
          mainCategories: selectedCategories,
          basis
        });
      } catch (err) {
        /* useApiQuery flattens a rejection to err.message, which on an
           axios failure is "Request failed with status code 500" — the
           server's own sentence would never reach the screen. Clean it
           here so the single inline error surface says something the
           reader can act on. */
        throw new Error(getApiErrorMessage(err, 'Could not load vendor turn.'));
      }
    },
    /* Deliberately NO placeholderData. Keeping the previous key's rows
       through a filter change would make a failed load land in
       `backgroundError` instead of `error`, and the stale note below
       would then describe another filter's numbers as merely "old"
       rather than as belonging to a different question. A refetch on the
       SAME key still keeps its data — that is the honest stale case. */
    { staleTime: 0, refetchInterval: 60_000 }
  );
  const data = vtQ.data;
  const busy = vtQ.isFetching;
  /* One error surface each: `error` only when nothing is on screen (the
     list renders it), `backgroundError` when a refresh failed while real
     data is still shown (the stale note renders it). No toast. */
  const loadError = vtQ.error; /* already cleaned in the query function */
  const staleError = vtQ.backgroundError;

  useEffect(() => {
    if (!vtQ.data || vtQ.isFetching) return;
    const responsePage = Math.max(1, Number.parseInt(data.page, 10) || 1);
    const lastPage = Math.max(1, Number.parseInt(data.pages, 10) || 1);
    const validPage = Math.min(responsePage, lastPage);
    if (page !== validPage) {
      setPage(validPage);
      setOpenVendor(null);
    }
  }, [data?.page, data?.pages, page, vtQ.data, vtQ.isFetching]);

  /* Buckets come from the server (summary.buckets), computed without the
     verdict filter, so every response for these filters carries the same
     five. `data` always belongs to the current query key (no
     placeholderData), so the filters here are the ones that produced it;
     the memo only keeps the tiles up while a bucket's own list loads. */
  const scopeKey = bucketScopeKey({ from, to, q: dQ, minPieces, mainCategories: selectedCategories, basis });
  const scope = verdictScope(selectedVerdicts);
  useEffect(() => {
    if (!data?.summary?.buckets) return;
    setBucketMemo((prev) => rememberBuckets(prev, scopeKey, data.summary.buckets));
  }, [data, scopeKey]);
  const buckets = bucketFigures(
    data?.summary?.buckets ? { key: scopeKey, buckets: data.summary.buckets } : bucketMemo,
    scopeKey
  );

  /* Lazy 4-category breakdown on first expand; cached afterwards (keyed by
     vendor + window in the React Query cache, so a re-expand within the
     cache window is instant). A failure is stored as { error } so the
     panel can show an alert with its own Retry. */
  const ensureBreakdown = async (vendorName, { force = false } = {}) => {
    if (!vendorName) return;
    if (breakdownLoading[vendorName]) return;
    if (!force && breakdownCache[vendorName]) return;
    setBreakdownLoading((s) => ({ ...s, [vendorName]: true }));
    try {
      const r = await queryClient.fetchQuery({
        queryKey: ['sales', 'vendor-turn-breakdown', { vendor: vendorName, from, to }],
        queryFn: () => salesApi.vendorTurnBreakdown({ vendor: vendorName, from, to }),
        staleTime: 0
      });
      setBreakdownCache((s) => ({ ...s, [vendorName]: { categories: r.categories || [] } }));
    } catch (err) {
      setBreakdownCache((s) => ({
        ...s,
        [vendorName]: { error: getApiErrorMessage(err, 'Could not load category breakdown.') }
      }));
    } finally {
      setBreakdownLoading((s) => {
        const next = { ...s };
        delete next[vendorName];
        return next;
      });
    }
  };

  const retryBreakdown = (vendorName) => {
    setBreakdownCache((s) => {
      const next = { ...s };
      delete next[vendorName];
      return next;
    });
    ensureBreakdown(vendorName, { force: true });
  };

  /* Window change affects valueWindow/soldWindow inside breakdowns. */
  useEffect(() => {
    setBreakdownCache({});
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [from, to]);

  /* Multi-sheet Excel — Overall (honours category filter) + the 4
     per-category sheets. Server builds the workbook. */
  const exportXlsx = async () => {
    if (!allowExport) return;
    setBusyExport(true);
    try {
      const blob = await salesApi.vendorTurnExportXlsx({
        from, to, q: dQ, sortBy, minPieces,
        verdicts: selectedVerdicts,
        mainCategories: selectedCategories,
        basis
      });
      if (!blob || typeof blob.size === 'number' && blob.size === 0) {
        toast.error('Nothing to export.');
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `vendor-turn-${from}-to-${to}.xlsx`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast.success('Excel file downloaded.');
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Export failed.'));
    } finally {setBusyExport(false);}
  };

  const s = data?.summary || {};
  const rows = data?.rows || [];
  const rangeLabel = `${prettyDate(from)} → ${prettyDate(to)}`;

  /* Weight view state comes from the SERVER, never from the request —
     the user can ask for weight and be refused (mixed units, Others, no
     data), and the response says so via weightAvailable + weightNote. */
  const weightUnit = data?.weightUnit || (weightEligible ?
  selectedCategories[0] === 'diamond-jewellery' ? 'ct' : 'g' :
  null);
  const weightLabel = data?.weightLabel || (weightUnit === 'ct' ? 'Carat' : 'Net Wt');
  const weightOn = basis === 'weight' && !!data?.weightAvailable;
  const activeCategory = selectedCategories.length === 1 ?
  CATEGORY_OPTIONS.find((c) => c.value === selectedCategories[0])?.label || null :
  null;
  const coverage = data?.stockCoverage || null;
  /* VT-01: received, sold, stock, dead and clearance pieces and the average
     turn for the vendors in view - the server's own sums for this response
     (null while loading, so the line never shows a stale or zero figure). */
  const totals = data ? networkTotals(s, { weightOn, weightUnit }) : null;

  /* Sort menu follows the basis so the list can never be ordered by a
     column that is not on screen. */
  const sortOptions = weightOn ? WEIGHT_SORT_OPTIONS(weightUnit) : SORT_OPTIONS;

  /* The user asked for weight but the server refused — say why, once. */
  const weightRefused = basis === 'weight' && data && !data.weightAvailable;

  /* Freshness (data.refreshedAt + data.stockSnapshotDate). */
  const freshness = (() => {
    if (!data?.refreshedAt) return null;
    const sec = Math.max(0, Math.round((Date.now() - new Date(data.refreshedAt).getTime()) / 1000));
    const ago = sec < 5 ? 'just now' :
    sec < 60 ? `${sec}s ago` :
    sec < 3600 ? `${Math.floor(sec / 60)}m ago` :
    `${Math.floor(sec / 3600)}h ago`;
    const stock = data.stockSnapshotDate ?
    prettyDate(String(data.stockSnapshotDate).slice(0, 10)) :
    null;
    return { ago, stock };
  })();

  const toggleVerdict = (value) => setSelectedVerdicts((list) =>
  list.includes(value) ? list.filter((x) => x !== value) : [...list, value]
  );
  const pickBucket = (key) => setSelectedVerdicts((list) => toggleBucket(list, key));

  const resetFilters = () => {
    setSelectedVerdicts([]);
    setSelectedCategories([]);
    setBasis('pieces');
    setQ('');
    setMinPiecesText(String(DEFAULT_MIN_PIECES));
    setMinPieces(DEFAULT_MIN_PIECES);
  };

  const activeFilters = [
  ...selectedVerdicts.map((v) => ({
    key: `verdict-${v}`,
    label: `Verdict: ${VERDICT_META[v].label}`,
    onRemove: () => toggleVerdict(v)
  })),
  activeCategory && {
    key: 'category',
    label: `Category: ${activeCategory}`,
    onRemove: () => setSelectedCategories([])
  },
  basis === 'weight' && {
    key: 'basis',
    label: `Measured by ${weightLabel}`,
    onRemove: () => setBasis('pieces')
  },
  minPieces !== DEFAULT_MIN_PIECES && {
    key: 'min-pieces',
    label: `Min pieces: ${fmtN(minPieces)}`,
    onRemove: () => {
      setMinPiecesText(String(DEFAULT_MIN_PIECES));
      setMinPieces(DEFAULT_MIN_PIECES);
    }
  },
  dQ && { key: 'q', label: `Search: ${dQ}`, onRemove: () => setQ('') }].
  filter(Boolean);

  /* Turn bars: relative to the best vendor on this page, in the basis the
     row shows. */
  const shares = useMemo(
    () => turnShares(rows, (row) => weightOn ? row.wtTurnPctPerMonth : row.turnPctPerMonth),
    [rows, weightOn]
  );

  const openGuide = () => {
    const opened = openCalculationGuide({ summary: s, rows, from, to });
    if (!opened) toast.error('Pop-up blocked. Allow pop-ups for this site to view the guide.');
  };

  /* Filter bar columns on a wide screen, one per field in order: search,
     from, to, min pieces, verdict, category (, measure by). */
  const filterTracks = [
  'minmax(10rem, 2fr)', 'minmax(8.5rem, 1fr)', 'minmax(8.5rem, 1fr)', 'minmax(5.5rem, 0.7fr)',
  'minmax(7rem, 1fr)', 'minmax(8rem, 1fr)', ...(weightEligible ? ['minmax(7.5rem, 1fr)'] : [])];
  const phoneFilterCount = activeFilters.filter((f) => f.key !== 'q').length;

  /* A bucket with nothing loaded for these filters says why. */
  const bucketMissing = !data && busy ? 'Loading' : loadError && !data ? 'No data' : 'Not loaded';

  return (
    <Surface className="page sales-page vtx" themeControl={false}>
            <PageHeader
        title="Vendor Turn"
        subtitle="Sell-through ÷ months of relationship — Sir's rotation formula per vendor."
        primary={
        allowExport ?
        <Button
          label="Excel"
          variant="primary"
          size="sm"
          onClick={exportXlsx}
          disabled={!data?.total || busyExport} /> :

        null
        }
        secondary={
        <Button
          variant="secondary"
          size="sm"
          icon={<IconRefresh size={15} />}
          onClick={() => vtQ.refetch()}
          loading={busy}
          aria-label="Reload data"
          title="Reload data"
          label="Reload" />

        } />


            {/* A failed background refresh must never hide behind a growing
        "updated" age — say so, and offer the retry here. */}
            {staleError && data &&
      <Banner
        tone="warning"
        title={freshness ?
        `Refresh failed · showing data from ${freshness.ago}` :
        'Refresh failed · showing the last loaded data'}
        action={<Button label="Retry" variant="ghost" size="sm" onClick={() => vtQ.refetch()} disabled={busy} />} />

      }

            {/* Snapshot coverage — a showroom missing from today's stock
        snapshot silently shrinks every sell-through denominator on
        this page. Never let that pass unannounced (N18, Aug 2026). */}
            {coverage && !coverage.complete &&
      <div className="vtx-coverage" role="status">
                    <IconShield size={15} aria-hidden />
                    <span>
                        <strong>Stock snapshot is incomplete.</strong>{' '}
                        {coverage.coveredShowrooms} of {coverage.eligibleShowrooms} showrooms captured
                        {freshness?.stock ? ` on ${freshness.stock}` : ''} — missing{' '}
                        <strong>{(coverage.missingShowrooms || []).map((m) => m.code).join(', ')}</strong>.
                        Their stock is not in the In-stock, Stuck or Sell-through numbers below,
                        so turn reads higher than it really is for vendors supplying them.
                    </span>
                </div>
      }

            {/* ── Decision first: the verdict buckets, then one line saying
        how fresh the figures are and which filters are on. ── */}
            <div className="vtx-decide">
                <div className="vtx-buckets" role="group" aria-label="Show vendors by verdict">
                    {BUCKET_KEYS.map((key) =>
          <Bucket
            key={key}
            bucketKey={key}
            figure={buckets[key]}
            pressed={key === 'all' ? scope === 'all' : scope !== 'all' && selectedVerdicts.includes(key)}
            missing={bucketMissing}
            onPick={pickBucket} />

          )}
                </div>

                {totals ?
        <p className="ax-muted" data-vtx-totals="">
                        {totals.heading}:{' '}
                        {totals.items.map((item, index) =>
          <span key={item.key} data-total={item.key}>{index ? ' · ' : ''}<strong>{item.value}</strong> {item.label}</span>
          )}
                    </p> :
        null}

                <div className="vtx-context">
                    {freshness ?
          <span
            className="vtx-freshness"
            title="Sales are read live from PostgreSQL on every load; stock is the latest nightly snapshot.">
                            <IconClock size={12} aria-hidden />
                            Sales live · updated {freshness.ago}
                        </span> :
          null}
                    {freshness ?
          <span className="vtx-context__item">
                            Stock: {freshness.stock ? <>nightly snapshot <strong>{freshness.stock}</strong></> : 'snapshot date not reported'}
                        </span> :
          null}
                    <span className="vtx-context__item">
                        Window ₹ <strong>{rangeLabel}</strong>
                    </span>
                    {activeFilters.length ?
          <span className="vtx-context__filters" role="group" aria-label="Active filters">
                            {activeFilters.map((f) =>
            <Button
              key={f.key}
              variant="ghost"
              size="sm"
              className="vtx-chip is-on"
              icon="close"
              label={f.label}
              aria-label={`Remove filter ${f.label}`}
              onClick={f.onRemove} />

            )}
                            {activeFilters.length > 1 ?
            <Button variant="ghost" size="sm" className="vtx-chip" label="Clear all" onClick={resetFilters} /> :
            null}
                        </span> :

          <span className="vtx-context__item">
                            No filters · vendors with <strong>{fmtN(data?.minPieces ?? minPieces)}+</strong> pieces lifetime
                        </span>
          }
                    <span className="vtx-context__spacer" />
                    <Button
            variant="ghost"
            size="sm"
            className="vtx-howbtn"
            icon={<span className="vtx-howbtn__caret"><Icon name="chevronDown" size={16} /></span>}
            label="How this is worked out"
            aria-expanded={howOpen}
            aria-controls="vtx-how"
            onClick={() => setHowOpen((open) => !open)} />
                </div>

                {howOpen ? <HowItWorks id="vtx-how" onOpenGuide={openGuide} guideDisabled={!data?.total} /> : null}
            </div>

            {/* ── Filters — search · window · min pieces · verdict · category
        (· measure by). Built here from the shared fields, not the Tools
        bar, so every field carries a short visible label and every control
        sits on the same top edge at the same height: a grid whose rows are
        label / control / note (owner, 24-Sep-2026: "these go up and down").
        The hints live in one line under the whole bar and never push a
        control. On a phone the fields stack one per row, full width, behind
        a Filters button (the search stays in view). ── */}
            <div className="vtx-filterbar">
                <div
          id="vtx-filters"
          className="vtx-filters"
          role="group"
          aria-label="Filters"
          data-open={filtersOpen}
          data-count={filterTracks.length}
          style={{ '--vtx-filter-cols': filterTracks.join(' ') }}>
                    <div className="ax-field vtx-filter--search">
                        <span className="ax-field-label">Search</span>
                        <SearchField label="Search vendor" value={q} onChange={setQ} placeholder="Vendor name…" />
                    </div>
                    <div className="vtx-filtertoggle">
                        <Button
              variant="secondary"
              size="sm"
              block
              icon={<span className="vtx-howbtn__caret"><Icon name="chevronDown" size={16} /></span>}
              label={phoneFilterCount ? `Filters · ${phoneFilterCount} on` : 'Filters'}
              aria-expanded={filtersOpen}
              aria-controls="vtx-filters"
              onClick={() => setFiltersOpen((open) => !open)} />
                    </div>
                    <DateField
            label="From"
            ariaLabel="Window from"
            value={from}
            max={to < maxDate ? to : maxDate}
            onChange={(value) => value && setFrom(value)} />
                    <DateField
            label="To"
            ariaLabel="Window to"
            value={to}
            min={from}
            max={maxDate}
            onChange={(value) => value && setTo(value)} />
                    <TextField
            label="Min pieces"
            type="number"
            value={minPiecesText}
            onChange={setMinPiecesText}
            inputMode="numeric"
            min="0"
            step="10"
            error={minPiecesError} />
                    <MultiSelect
            label="Verdict"
            values={selectedVerdicts}
            options={VERDICT_OPTIONS}
            placeholder="All verdicts"
            onChange={(value) => setSelectedVerdicts(value || [])} />
                    <SelectField
            label="Category"
            value={selectedCategories[0] || ''}
            options={[{ value: '', label: 'All categories' }, ...CATEGORY_OPTIONS]}
            placeholder="All categories"
            onChange={(value) => setSelectedCategories(value ? [value] : [])} />
                    {weightEligible ?
          <SelectField
            label="Measure by"
            value={basis}
            options={BASIS_OPTIONS.map((o) => ({
              value: o.value,
              label: o.value === 'weight' && weightUnit ? `${o.label} (${weightUnit})` : o.label
            }))}
            onChange={setBasis} /> :
          null}
                </div>
                <p className="vtx-filterbar__hint">
                    From and To change only the Window ₹ figures; every other figure is lifetime.
                    Min pieces hides vendors with fewer pieces received in their lifetime.
                </p>
            </div>

            {/* ── The vendor list ── */}
            <Section
        id="vtx-scorecard"
        title="Vendors"
        sub={data ?
        `${known(data.total) ? `${fmtN(data.total)} vendors` : NOT_REPORTED} · ${activeCategory || 'all categories'}` +
        `${weightOn ? ` · by ${weightLabel} (${weightUnit})` : ' · by pieces'}` +
        `${dQ ? ` · matching “${dQ}”` : ''}` :
        'Vendor rotation register'}
        right={
        <div className="vtx-tools">
                        <SelectField
            label="Sort by"
            value={sortBy}
            onChange={(value) => value && setSortBy(value)}
            options={sortOptions} />
                    </div>
        }>

                {/* Weight asked for, weight refused — explain, don't just
          quietly show piece numbers under a "Weight" chip. */}
                {weightRefused && data.weightNote &&
        <div className="vtx-coverage vtx-coverage--info" role="status">
                        <IconInfo size={15} aria-hidden />
                        <span>{data.weightNote} Showing piece counts instead.</span>
                    </div>
        }

                {/* PJWS reads structurally lower by weight. Say so before
          it is mistaken for a performance collapse. */}
                {weightOn && selectedCategories[0] === 'pjws' &&
        <div className="vtx-coverage vtx-coverage--info" role="note">
                        <IconInfo size={15} aria-hidden />
                        <span>
                            PJWS turn reads lower by weight than by pieces because the pieces
                            being sold are lighter than the ones sitting in stock
                            (~18.7 g/pc sold vs ~30.8 g/pc in stock). That is a product-mix
                            effect, not a drop in vendor performance.
                        </span>
                    </div>
        }

                {!data && busy ? <SkeletonRows count={5} /> : null}
                {loadError && !data ?
        <Banner tone="danger" title={loadError} action={<Button label="Try again" variant="ghost" onClick={() => vtQ.refetch()} />} /> :
        null}
                {data && !rows.length ?
        <EmptyState title="No vendors match these filters" body="Try another verdict, loosen the search or lower min pieces." /> :
        null}
                {rows.length > 0 ?
        <>
                        <div className="vtx-board">
                            <ColumnHead sortBy={sortBy} onSort={setSortBy} weightOn={weightOn} weightUnit={weightUnit} />
                            <RecordList
              openId={openVendor}
              onOpenChange={(nextId) => {
                setOpenVendor(nextId);
                if (nextId) ensureBreakdown(nextId);
              }}
              items={rows.map((row, index) => {
                const entry = breakdownCache[row.vendor];
                return {
                  id: row.vendor,
                  title: row.vendor,
                  figure: <VendorFigures row={row} share={shares[index]} weightOn={weightOn} weightUnit={weightUnit} />,
                  detail:
                  <VendorDetail
                    row={row}
                    breakdown={entry?.categories}
                    breakdownError={entry?.error}
                    breakdownLoading={breakdownLoading[row.vendor]}
                    onRetryBreakdown={() => retryBreakdown(row.vendor)}
                    weightUnit={weightOn ? weightUnit : null} />


                };
              })} />

                        </div>
                        <Pager
            page={data ? data.page : page}
            pages={data ? data.pages : 0}
            records={data ? data.total : 0}
            recordLabel="Vendors"
            onGo={(nextPage) => {
              setOpenVendor(null);
              setPage(nextPage);
            }} />

                    </> :
        null}
            </Section>
        </Surface>);

};

export default VendorTurnDashboard;
