/* ───────────────────────────────────────────────────────────────────────
   Vendor Turn — rotation analysis per vendor (Sir's formula).
   Page: /sales/vendor-turn · Root: PageContainer "page sales-page vtx"

   W6-05 (UIA-09, UIA-10, UIA-20, UIA-22):
     - shared controls only: PageContainer, AppFilterBar (AppDatePicker ×2,
       AppInput, AppSearchBar, AppButton chips), AppDropdown sort, AppButton
       icon actions. No raw input, select or button element in this file,
       so the phone drawer, 44px targets and focus rings come from the
       shared layer instead of page CSS.
     - the scorecard is an AppDataTable: real <table> semantics, a Details
       disclosure per row (never a button carrying the row role), a mobile card and
       the canonical attached fixed-15 pagination footer.
     - honest states: a failed category breakdown stores { error } and shows
       a role="alert" with Retry (never "No activity"); the list error is
       shown once, inline, with no toast; a failed background refresh shows a
       role="status" stale note and the freshness chip reads "updated …".
     - Pearl & Platinum tokens only — colours live in styles/vendor-turn.css;
       the printable calculation guide is Oswald-only with token colours read
       from the live theme.

   W10-05 (UIA-22, UIB-09; owner OQ-18): category dots and the stock-age bar
   are CSS classes backed by the final --color-category-* / --color-age-*
   theme tokens (no hex anywhere in this file), the KPI icons are neutral
   line icons (no gem, sparkle or ring), and on a phone Reload and Excel sit
   behind one "More actions" button (UIA-20).

   Data contract unchanged: salesApi.vendorTurn / vendorTurnBreakdown /
   vendorTurnExportXlsx with the same payloads (from, to, page, perPage,
   q, sortBy, minPieces, verdicts, mainCategories, basis).
   ─────────────────────────────────────────────────────────────────── */
import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';

import { salesApi } from '../../api/sales.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { canExportStock } from '../../utils/permissions.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { businessToday } from '../../utils/salesReporting.js';
import {
    compactRs, fullRs, compactN, fullN, prettyDate,
} from '../../utils/numberFormat.js';
import {
    AppButton, AppDataTable, AppDatePicker, AppDropdown, AppFilterBar, AppInput,
    AppSearchBar, KpiCard, PageContainer, SectionCard as Section,
} from '../../components/shared/index.js';
/* Neutral line icons only (owner OQ-18): no gem, sparkle or ring. */
import {
    IconReports, IconRefresh, IconDownload, IconInfo, IconClock, IconCoins,
    IconRotate, IconShield, IconChevD,
} from '../../components/ui/Icons.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';

import '../../styles/vendor-turn.css';

/* ─── Date helpers — Asia/Kolkata, never the browser's local day ────── */
const todayIST = businessToday;
/* First day of the current IST month — default window-from. The window only
   narrows the "Revenue in window" columns; lifetime metrics ignore it. */
const monthStartIST = () => `${businessToday().slice(0, 7)}-01`;

/* ─── Number helpers ────────────────────────────────────────────────────
   A figure is KNOWN only when the API reported a finite number. Missing is
   never zero (AGENTS rule 28): an absent sell-through renders "—", while a
   measured 0 still renders 0 / ₹0. */
const known = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));

const fmtN = (n) => (known(n) ? Number(n).toLocaleString('en-IN') : '—');
const fmtPct = (n) => (known(n) ? `${Number(n).toFixed(Number(n) >= 100 ? 0 : 1)}%` : '—');
const fmtRs = (n) => (known(n) ? compactRs(n) : '—');
const rsTitle = (n) => (known(n) ? fullRs(n) : NOT_REPORTED);
const fixed = (n, digits = 2) => (known(n) ? Number(n).toFixed(digits) : '—');

const NOT_REPORTED = 'Not reported';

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
    if (!known(n)) return '—';
    /* Carat values are small and precision matters; grams run to lakhs. */
    const digits = unit === 'ct' ? 2 : 1;
    return `${Number(n).toLocaleString('en-IN', {
        minimumFractionDigits: digits, maximumFractionDigits: digits,
    })} ${unit}`;
};

/* Compact weight for KPI tiles — 1.24 L g reads better than 1,24,170.0 g. */
const compactWt = (n, unit) => {
    if (!known(n)) return '—';
    const v = Number(n);
    if (unit !== 'ct' && v >= 1e5) return `${(v / 1e5).toFixed(2)} L ${unit}`;
    if (unit !== 'ct' && v >= 1e3) return `${(v / 1e3).toFixed(1)}k ${unit}`;
    return fmtWt(v, unit);
};

const BASIS_OPTIONS = [
    { value: 'pieces', label: 'Pieces' },
    { value: 'weight', label: 'Weight' },
];

/* Rotation: null = no usable age data (post-fix API) · 0 with sold>0 =
   genuine same-day seller · 0 with sold=0 = legacy no-data sentinel
   (pre-deploy API). Render "—" only for true no-data. */
const rotationLabel = (r) => {
    const rot = r.avgRotationDays;
    if (!known(rot)) return '—';
    if (Number(rot) === 0 && !(r.soldLifetime > 0)) return '—';
    return `${fmtN(rot)} d`;
};

/* Verdict — server row.verdict is the source of truth (SQL `labelled`
   CTE). This fallback mirrors the same thresholds for any race where a
   row arrives unlabelled: green = turn ≥ 3 AND measured rotation ≤ 90d;
   red = turn < 1.5 OR rotation > 270d OR dead ≥ 25%. */
const verdictOf = (r) => {
    if (r.verdict) return r.verdict;
    const rot = r.avgRotationDays;
    const measured = known(rot) && (Number(rot) > 0 || r.soldLifetime > 0);
    if (r.turnPctPerMonth >= 3 && measured && rot <= 90) return 'green';
    if ((measured && rot > 270) || r.turnPctPerMonth < 1.5 || r.deadStockPct >= 25) return 'red';
    return 'amber';
};

const VERDICT_META = {
    green: { label: 'Fast', advice: 'Maintain or expand orders' },
    amber: { label: 'OK',   advice: 'Hold — review category mix' },
    red:   { label: 'Slow', advice: 'Reduce orders or liquidate stock' },
};

const VERDICT_OPTIONS = [
    { value: 'green', label: 'Fast' },
    { value: 'amber', label: 'OK' },
    { value: 'red',   label: 'Slow' },
];

/* Canonical category series. No colour lives here: each option's slug
   selects a .vtx-catdot--<slug> class backed by the final theme.css
   --color-category-* tokens (light and dark; W10-05). Every dot is paired
   with its text label, never colour alone. */
const CATEGORY_OPTIONS = [
    { value: 'gold-plain',        label: 'Gold Plain' },
    { value: 'diamond-jewellery', label: 'Diamond' },
    { value: 'pjws',              label: 'PJWS' },
    { value: 'others',            label: 'Others' },
];

/* 5-tier age buckets — same ranges as Stock Overview. No colour lives
   here: each tier selects a .vtx-age--<tone> class backed by the final
   theme.css --color-age-* tokens (W10-05), always shown with its label. */
const AGE_BUCKETS = [
    { key: 'piecesNormal',    wtKey: 'wtNormal',    label: 'Normal',    range: '<90d' },
    { key: 'piecesMonitor',   wtKey: 'wtMonitor',   label: 'Monitor',   range: '90-179d' },
    { key: 'piecesPush',      wtKey: 'wtPush',      label: 'Push',      range: '180-269d' },
    { key: 'piecesClearance', wtKey: 'wtClearance', label: 'Clearance', range: '270-364d' },
    { key: 'piecesDead',      wtKey: 'wtDead',      label: 'Dead',      range: '365d+' },
];
const AGE_TONE = ['normal', 'monitor', 'push', 'clearance', 'dead'];

/* Full sort menu — same server `sortBy` values as before. */
const SORT_OPTIONS = [
    { value: 'turn',         label: "Turn % / month (Sir's formula)" },
    { value: 'rotation',     label: 'Rotation days (fastest first)' },
    { value: 'sellthru',     label: 'Sell-through %' },
    { value: 'received',     label: 'Pieces received (lifetime)' },
    { value: 'sold',         label: 'Pieces sold (lifetime)' },
    { value: 'in_stock',     label: 'Pieces in stock (today)' },
    { value: 'stuck',        label: '% stuck (in stock vs received)' },
    { value: 'dead',         label: '% dead stock (365+ days)' },
    { value: 'stockvalue',   label: 'Stuck capital (₹)' },
    { value: 'revenue',      label: 'Lifetime revenue' },
    { value: 'window',       label: 'Revenue in window' },
    { value: 'relationship', label: 'Relationship age' },
];

/* Weight-mode sorts. Offered only while weight is actually available —
   the server degrades a wt_* sort to `turn` when the wt columns are NULL,
   so a stale selection can never produce an arbitrary order. */
const WEIGHT_SORT_OPTIONS = (unit) => [
    { value: 'wt_turn',      label: `Turn % / month (${unit})` },
    { value: 'wt_sellthru',  label: `Sell-through % (${unit})` },
    { value: 'wt_received',  label: `Received — weight (${unit})` },
    { value: 'wt_in_stock',  label: `In stock — weight (${unit})` },
    { value: 'wt_stuck',     label: `% stuck by weight (${unit})` },
    { value: 'wt_dead',      label: `% dead by weight (${unit})` },
    { value: 'rotation',     label: 'Rotation days (fastest first)' },
    { value: 'stockvalue',   label: 'Stuck capital (₹)' },
    { value: 'window',       label: 'Revenue in window' },
    { value: 'relationship', label: 'Relationship age' },
];

const DEFAULT_MIN_PIECES = 50;
const MIN_PIECES_ERROR = 'Enter 0 or more';

/* ─── CALCULATION GUIDE — printable HTML doc with live numbers ────────
   The guide opens in its own window, so it cannot inherit the app's
   stylesheet. It is therefore built from the SAME tokens: the values are
   read out of the live theme at click time and written into the guide's
   :root, and Oswald is re-declared from the app origin. No second font
   family, no gradient, no hardcoded palette. */

const esc = (val) => String(val ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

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
    '--color-provenance-soft': 'buttonface',
};

const readGuideTokens = () => {
    let computed = null;
    try { computed = window.getComputedStyle(document.documentElement); } catch { computed = null; }
    return Object.entries(GUIDE_TOKENS).map(([token, fallback]) => {
        const value = computed ? String(computed.getPropertyValue(token) || '').trim() : '';
        return `    ${token}: ${value || fallback};`;
    }).join('\n');
};

/* Oswald is the only font. Re-declare the app's own static faces by
   absolute URL so the popped-out guide renders in Oswald too. */
const guideFontFaces = (origin) => [200, 300, 400, 500, 600, 700].map((weight, index) => {
    const file = ['ExtraLight', 'Light', 'Regular', 'Medium', 'SemiBold', 'Bold'][index];
    return `@font-face { font-family: Oswald; src: url('${origin}/fonts/oswald/static/Oswald-${file}.ttf') format('truetype'); font-weight: ${weight}; font-style: normal; font-display: swap; }`;
}).join('\n');

const fmtCr = (n) => {
    if (!known(n)) return '—';
    const v = Number(n);
    if (v >= 1e7) return `₹${(v / 1e7).toFixed(2)} Cr`;
    if (v >= 1e5) return `₹${(v / 1e5).toFixed(2)} L`;
    return `₹${fmtN(v)}`;
};

const pickGuideExamples = (rows = []) => ({
    fast: rows.find((r) => verdictOf(r) === 'green') || rows[0] || null,
    slow: rows.find((r) => verdictOf(r) === 'red') || rows[rows.length - 1] || null,
});

const buildGuideHtml = ({ summary = {}, rows = [], from, to, origin = '' }) => {
    const today = prettyDate(businessToday());
    const { fast, slow } = pickGuideExamples(rows);

    const exampleRows = [];
    rows.slice(0, 25).forEach((r) => {
        const v = verdictOf(r);
        if (v === 'green' && exampleRows.filter((x) => x.verdict === 'green').length < 2) exampleRows.push({ ...r, verdict: v });
        if (v === 'red'   && exampleRows.filter((x) => x.verdict === 'red').length < 2)   exampleRows.push({ ...r, verdict: v });
        if (v === 'amber' && exampleRows.filter((x) => x.verdict === 'amber').length < 1) exampleRows.push({ ...r, verdict: v });
    });

    const verdictBadge = (v) => {
        const tone = v === 'green' ? 'fast' : v === 'red' ? 'slow' : 'ok';
        const label = (VERDICT_META[v] || VERDICT_META.amber).label;
        return `<span class="badge badge--${tone}">${label}</span>`;
    };

    const guideRotation = (r) => {
        const rot = r.avgRotationDays;
        if (!known(rot) || (Number(rot) === 0 && !(r.soldLifetime > 0))) return '—';
        return `${fmtN(rot)}d`;
    };

    const fastBlock = fast ? `
        <p class="example-lead">Using <strong>${esc(fast.vendor)}</strong> from your current data
        (relationship: ${fmtN(fast.monthsRel)} months, since ${fast.firstArrival ? String(fast.firstArrival).slice(0, 7) : '—'}):</p>
        <div class="example">
            sold (NET, via SUM(qty)) = <strong>${fmtN(fast.soldLifetime)} pieces</strong> (refunds already deducted)<br>
            received = sold (${fmtN(fast.soldLifetime)}) + in_stock (${fmtN(fast.inStock)}) = <strong>${fmtN(fast.received)} pieces</strong><br>
            sell_through = ${fmtN(fast.soldLifetime)} / ${fmtN(fast.received)} × 100 = <strong>${fixed(fast.sellThroughPct, 1)}%</strong><br>
            turn / month  = ${fixed(fast.sellThroughPct, 1)} ÷ ${fmtN(fast.monthsRel)} = <strong>${fixed(fast.turnPctPerMonth)}%/month</strong><br>
            rotation days = <strong>${guideRotation(fast)}</strong> (average age_in_ho on positive-qty rows only)<br>
            dead % = <strong>${fixed(fast.deadStockPct, 1)}%</strong> (pieces sitting 365+ days in current stock)<br>
            <strong>Verdict: ${verdictBadge('green')}</strong> — Turn ≥ 3 AND measured rotation ≤ 90 days, both pass.
        </div>` : '<p><em>No fast vendor in current view to use as an example.</em></p>';

    const slowBlock = slow ? `
        <p class="example-lead">Using <strong>${esc(slow.vendor)}</strong> from your current data
        (relationship: ${fmtN(slow.monthsRel)} months, since ${slow.firstArrival ? String(slow.firstArrival).slice(0, 7) : '—'}):</p>
        <div class="example">
            sold (NET, via SUM(qty)) = <strong>${fmtN(slow.soldLifetime)} pieces</strong> (refunds already deducted)<br>
            received = ${fmtN(slow.soldLifetime)} + ${fmtN(slow.inStock)} = <strong>${fmtN(slow.received)} pieces</strong><br>
            sell_through = <strong>${fixed(slow.sellThroughPct, 1)}%</strong> (looks fine by itself…)<br>
            but turn / month = ${fixed(slow.sellThroughPct, 1)} ÷ ${fmtN(slow.monthsRel)} = <strong>${fixed(slow.turnPctPerMonth)}%/month</strong><br>
            and rotation days = <strong>${guideRotation(slow)}</strong> (vs the 270d threshold)<br>
            and dead % = <strong>${fixed(slow.deadStockPct, 1)}%</strong> (vs the 25% threshold)<br>
            <strong>Verdict: ${verdictBadge('red')}</strong> — Any one of the three "Slow" triggers fires.
        </div>` : '<p><em>No slow vendor in current view.</em></p>';

    return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Vendor Turn — Calculation Guide</title>
<style>
${guideFontFaces(origin)}
:root {
${readGuideTokens()}
    --guide-font: Oswald, system-ui, sans-serif;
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
    table { width: 100%; border-collapse: collapse; margin: 12px 0; font-size: 12px; }
    th, td { border: 1px solid var(--color-border); padding: 8px 10px; text-align: left; }
    th { background: var(--color-surface-muted); font-weight: 600; }
    td.num, th.num { text-align: right; }
    ul { padding-left: 22px; margin: 8px 0; }
    .kpi-strip { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin: 8px 0 20px; }
    .kpi { background: var(--color-surface-muted); border: 1px solid var(--color-border); padding: 10px 12px; border-radius: 8px; }
    .kpi .lab { color: var(--color-text-muted); font-size: 11px; letter-spacing: 0.05em; text-transform: uppercase; }
    .kpi .val { font-size: 18px; font-weight: 600; margin-top: 2px; }
    .rules { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 12px; margin: 12px 0; }
    .rule { padding: 14px 16px; border-radius: 10px; }
    .rule.fast  { background: var(--color-success-soft); border-left: 4px solid var(--color-success); }
    .rule.ok    { background: var(--color-warning-soft); border-left: 4px solid var(--color-warning); }
    .rule.slow  { background: var(--color-danger-soft);  border-left: 4px solid var(--color-danger); }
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
<p class="meta">Generated ${esc(today)} · Window: ${esc(from)} → ${esc(to)} · ${fmtN(summary.vendorCount)} vendors in current view</p>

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
    <div class="kpi"><div class="lab">Lifetime revenue</div><div class="val">${fmtCr(summary.totalRevenue)}</div></div>
    <div class="kpi"><div class="lab">Current stock</div><div class="val">${fmtN(summary.totalInStock)}</div></div>
    <div class="kpi"><div class="lab">Stuck capital</div><div class="val">${fmtCr(summary.totalStockValue)}</div></div>
    <div class="kpi"><div class="lab">Dead (365+ days)</div><div class="val">${fmtN(summary.totalDead)}</div></div>
    <div class="kpi"><div class="lab">Avg turn / month</div><div class="val">${known(summary.avgTurn) ? `${fixed(summary.avgTurn)}%` : '—'}</div></div>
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
       shows "—" for first arrival and is treated as a 1-month relationship.</p>
</div>

<div class="metric">
    <h3>5. Sell-through %</h3>
    <div class="formula">sell_through_pct = (Sold ÷ Received) × 100</div>
    <p>Of every piece this vendor ever shipped, what percent has
       actually <strong>net</strong> sold (after returns are deducted)?</p>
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
       "—" means no sold piece carried usable age data, so rotation cannot
       be measured for that vendor.</p>
</div>

<div class="metric">
    <h3>8. Stock aging — 5 buckets (Dead = 365+ days, matches Stock Overview)</h3>
    <div class="formula">Normal &lt;90d · Monitor 90-179d · Push 180-269d · Clearance 270-364d · Dead 365d+

dead_stock_pct = (pieces_dead ÷ in_stock) × 100</div>
</div>

<div class="metric">
    <h3>9. Stuck capital / revenue (₹) — NET</h3>
    <div class="formula">stuck capital = SUM("Stock_Value") on current pieces
lifetime revenue = SUM(finalsalepricewithtax) on ALL rows (refunds negative)
window revenue   = same, FILTER (sale_date BETWEEN window from AND to)</div>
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
    <p><strong>The Fast / OK / Slow verdict always stays on pieces</strong>, in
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

<h2>Verdict classification — Fast / OK / Slow</h2>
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
(not Fast, not Slow)</div>
        <p class="rule__note">Moving stock at reasonable pace. Hold steady, review category mix.</p>
    </div>
    <div class="rule slow">
        <h3>${verdictBadge('red')} Slow</h3>
        <div class="formula">Turn / mo &lt; 1.5
OR Rotation &gt; 270d
OR Dead % ≥ 25</div>
        <p class="rule__note">Any single one triggers. Reduce orders or liquidate stock.</p>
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
        <td class="num">${known(r.sellThroughPct) ? `${fixed(r.sellThroughPct, 1)}%` : '—'}</td>
        <td class="num">${fixed(r.turnPctPerMonth)}</td>
        <td class="num">${guideRotation(r)}</td>
        <td class="num">${r.inStock > 0 && known(r.deadStockPct) ? `${fixed(r.deadStockPct, 1)}%` : '—'}</td>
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
    const html = buildGuideHtml({ summary, rows, from, to, origin: window.location.origin });
    win.document.open();
    win.document.write(html);
    win.document.close();
    try { win.document.title = 'Vendor Turn — Calculation Guide'; } catch { /* ignore */ }
    return true;
};

/* ─── Small pieces ──────────────────────────────────────────────────── */

const VerdictPill = ({ kind }) => {
    const tone = kind in VERDICT_META ? kind : 'amber';
    const m = VERDICT_META[tone];
    return (
        <span className={`vtx-pill vtx-pill--${tone}`} title={m.advice}>
            <span className="vtx-pill__dot" aria-hidden />
            {m.label}
        </span>
    );
};

/* Filter chip — a shared AppButton with aria-pressed, never a raw button.
   The coloured dot always sits beside its text label. */
const ChipButton = ({ active, onClick, title, className = '', children }) => (
    <AppButton
        variant={active ? 'secondary' : 'ghost'}
        size="sm"
        className={`vtx-chip ${className} ${active ? 'is-on' : ''}`.trim()}
        aria-pressed={active}
        onClick={onClick}
        title={title}
    >
        {children}
    </AppButton>
);

/* Sortable column header — a text AppButton inside the shared table's th.
   The th itself announces the sort: AppDataTable sets aria-sort from the
   table's sortState (sortStateFor below), so the button carries no
   aria-pressed. The visible 'is-on' style still marks the active column. */
const SortHeader = ({ label, sort, current, onSort }) => (
    <AppButton
        variant="ghost"
        size="sm"
        className={`vtx-th ${current === sort ? 'is-on' : ''}`.trim()}
        onClick={() => onSort(sort)}
        title={`Sort by ${label}`}
    >
        {label}
    </AppButton>
);

/* Which scorecard column each server sort orders, for aria-sort. A menu sort
   with no column of its own (received, sold, % dead, ...) marks no column. */
const SORT_COLUMN = Object.freeze({
    turn: 'turn', wt_turn: 'turn',
    sellthru: 'sellthru', wt_sellthru: 'sellthru',
    rotation: 'rotation',
    in_stock: 'inStock', wt_in_stock: 'inStock',
    stockvalue: 'stuck',
    window: 'window',
});
/* Every sort is best first. For the figures that is highest first; rotation
   is fastest first, which is the fewest days (the server sorts
   avg_rotation_days ASC), so its day column reads ascending. */
const sortStateFor = (sortBy) => ({
    key: SORT_COLUMN[sortBy] ?? null,
    direction: sortBy === 'rotation' ? 'ascending' : 'descending',
});

/* Stacked 5-bucket aging bar + legend.
   Reads NET WEIGHT (g) or CARAT (ct) whenever a unit is in scope, and falls
   back to piece counts only when it is not — a vendor spanning several
   categories has no single weight, because grams and carats do not add. */
const AgingBar = ({ row, unit = null }) => {
    const useWt = !!unit && known(row[AGE_BUCKETS[0].wtKey]);
    const valOf = (b) => {
        const raw = useWt ? row[b.wtKey] : row[b.key];
        return known(raw) ? Number(raw) : 0;
    };
    const fmtV = (n) => (useWt ? fmtWt(n, unit) : fmtN(n));

    const total = AGE_BUCKETS.reduce((s, b) => s + valOf(b), 0);
    if (total === 0) return <div className="vtx-aging-legend">No stock today.</div>;
    const tip = AGE_BUCKETS.map((b) => `${b.label} (${b.range}): ${fmtV(valOf(b))}`).join('\n');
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
                            style={{ width: `${(v / total) * 100}%` }}
                        />
                    );
                })}
            </div>
            <div className="vtx-aging-legend">
                {AGE_BUCKETS.map((b, i) => (
                    <span key={b.key}>
                        <i className={`vtx-age vtx-age--${AGE_TONE[i]}`} aria-hidden />
                        {b.label} {b.range} <strong>{fmtV(valOf(b))}</strong>
                    </span>
                ))}
            </div>
        </>
    );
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
            </div>
        );
    }
    const v = data.verdict || verdictOf(data);
    /* Weight only when this category actually has a unit AND a measured
       number. Otherwise pieces — never a fabricated 0.00 g. */
    const useWt   = !!unit && known(data.wtInStock);
    const turnV   = useWt ? data.wtTurnPctPerMonth : data.turnPctPerMonth;
    const sellV   = useWt ? data.wtSellThroughPct  : data.sellThroughPct;
    return (
        <div className="vtx-catrow">
            <span className="vtx-catrow__name" title={useWt
                ? `${option.label} — measured in ${unit === 'ct' ? 'carat' : 'net weight (grams)'}`
                : `${option.label} — measured in pieces (no weight data for this category)`}>
                {dot}
                {option.label}
                <small className="vtx-catunit">{useWt ? unit : 'pcs'}</small>
            </span>
            <span><VerdictPill kind={v} /></span>
            <span className="num strong">{fixed(turnV)}</span>
            <span className="num">{fmtPct(sellV)}</span>
            <span className="num hide-md">{rotationLabel(data)}</span>
            <span className="num hide-md" title={useWt ? `${fmtN(data.inStock)} pcs` : undefined}>
                {useWt ? fmtWt(data.wtInStock, unit) : fmtN(data.inStock)}
            </span>
            <span className="num hide-sm" title={rsTitle(data.valueWindow)}>
                {useWt
                    ? (known(data.wtSoldWindow) && data.wtSoldWindow > 0 ? fmtWt(data.wtSoldWindow, unit) : '—')
                    : (known(data.valueWindow) && data.valueWindow > 0 ? compactRs(data.valueWindow) : '—')}
            </span>
        </div>
    );
};

/* Expanded detail panel: metric grid + aging bar + category breakdown. */
const VendorDetail = ({
    row, breakdown, breakdownLoading, breakdownError, onRetryBreakdown, weightUnit = null,
}) => {
    /* Which unit can the VENDOR-LEVEL metrics honestly use?
       Either the page is already scoped to one category (weightUnit), or
       the breakdown shows this vendor is active in exactly one
       weight-capable category — in which case its totals ARE that
       category's totals. Anything else spans grams and carats, which do
       not add, so the top block stays in pieces and the per-category rows
       below carry the weight instead. */
    const active = (breakdown || []).filter((c) => c.data && c.weightAvailable);
    const detailUnit = weightUnit
        || (active.length === 1 ? active[0].weightUnit : null);
    const useWt = !!detailUnit && known(row.wtInStock);

    const metrics = [
        { k: useWt ? `Received — ${detailUnit}` : 'Received (lifetime)',
          v: useWt ? fmtWt(row.wtReceived, detailUnit) : fmtN(row.received) },
        { k: useWt ? `Sold — ${detailUnit}` : 'Sold (lifetime)',
          v: useWt ? fmtWt(row.wtSoldLifetime, detailUnit) : fmtN(row.soldLifetime) },
        { k: useWt ? `In stock — ${detailUnit}` : 'In stock (today)',
          v: useWt
              ? <span title={`${fmtN(row.inStock)} pcs`}>{fmtWt(row.wtInStock, detailUnit)}</span>
              : fmtN(row.inStock) },
        { k: 'Relationship',         v: <>{fmtN(row.monthsRel)} <small>mo</small></> },
        { k: 'First arrival',        v: row.firstArrival ? prettyDate(String(row.firstArrival).slice(0, 10)) : '—' },
        { k: useWt ? `Sell-through (${detailUnit})` : 'Sell-through',
          v: useWt ? fmtPct(row.wtSellThroughPct) : fmtPct(row.sellThroughPct) },
        { k: useWt ? `Turn / month (${detailUnit})` : "Turn / month (Sir's)",
          v: <>{fixed(useWt ? row.wtTurnPctPerMonth : row.turnPctPerMonth)} <small>%</small></> },
        { k: 'Rotation (sold avg)',  v: rotationLabel(row) },
        /* Sold-out vendor (in_stock 0): the stock metrics aren't broken,
           they're NOT APPLICABLE — say so instead of bare dashes. */
        { k: 'Avg age — stock',      v: row.inStock > 0
            ? (known(row.avgAgeToday) ? `${fmtN(row.avgAgeToday)} d` : '—')
            : <small className="vtx-na">sold out</small> },
        { k: useWt ? `Stuck % (${detailUnit})` : 'Stuck %',
          v: row.inStock > 0
              ? (useWt ? fmtPct(row.wtStuckPct) : fmtPct(row.stuckPct))
              : <small className="vtx-na">sold out</small> },
        { k: useWt ? `Dead % 365+ (${detailUnit})` : 'Dead % (365+)',
          v: row.inStock > 0
              ? (useWt ? fmtPct(row.wtDeadPct) : fmtPct(row.deadStockPct))
              : <small className="vtx-na">sold out</small> },
        { k: 'Stuck capital',        v: !known(row.stockValue)
            ? <span title={NOT_REPORTED}>—</span>
            : row.stockValue > 0
                ? <span title={fullRs(row.stockValue)}>{compactRs(row.stockValue)}</span>
                : <small className="vtx-na">{row.inStock > 0 ? '₹0' : 'sold out'}</small> },
        { k: 'Lifetime revenue',     v: known(row.valueLifetime) && row.valueLifetime > 0
            ? <span title={fullRs(row.valueLifetime)}>{compactRs(row.valueLifetime)}</span>
            : <span title={known(row.valueLifetime) ? fullRs(row.valueLifetime) : NOT_REPORTED}>—</span> },
        /* ₹0 in window = vendor had no sales in the picked dates — show that
           plainly, a dash reads as "data missing". */
        { k: useWt ? `Sold in window — ${detailUnit}` : 'Window revenue',
          v: !known(row.valueWindow)
            ? <span title={NOT_REPORTED}>—</span>
            : row.valueWindow > 0
                ? (useWt
                    ? <span title={`${compactRs(row.valueWindow)} · ${fmtN(row.soldWindow)} pcs`}>
                          {fmtWt(row.wtSoldWindow, detailUnit)} <small>({compactRs(row.valueWindow)})</small>
                      </span>
                    : <span title={fullRs(row.valueWindow)}>{compactRs(row.valueWindow)} <small>({fmtN(row.soldWindow)} pcs)</small></span>)
                : <span>{useWt ? '—' : '₹0'} <small className="vtx-na">no sales in window</small></span> },
    ];
    const showSkeleton = !!breakdownLoading && !breakdown && !breakdownError;
    return (
        <div className="vtx-detail">
            <dl className="vtx-detail__grid">
                {metrics.map((m) => (
                    <div key={m.k} className="vtx-metric">
                        <dt>{m.k}</dt>
                        <dd>{m.v}</dd>
                    </div>
                ))}
            </dl>

            <div className="vtx-caption">
                Stock aging · <b>
                    {useWt ? fmtWt(row.wtInStock, detailUnit) : `${fmtN(row.inStock)} pcs`} today
                </b>
                {useWt ? <small> · {fmtN(row.inStock)} pcs</small> : null}
            </div>
            <AgingBar row={row} unit={useWt ? detailUnit : null} />

            <div className="vtx-caption">
                Category breakdown <small>· each category in its own unit — Gold Plain and PJWS in grams, Diamond in carat</small>
            </div>

            {/* A failed breakdown request is an ERROR, never "no activity". */}
            {breakdownError ? (
                <div className="sov-card__state sov-card__state--error vtx-catserror" role="alert">
                    <span className="sov-card__state-icon" aria-hidden><IconInfo size={16} /></span>
                    <div className="sov-card__state-copy">
                        <strong>Category breakdown could not load</strong>
                        <span>{breakdownError}</span>
                    </div>
                    <AppButton
                        variant="secondary"
                        size="sm"
                        icon={<IconRefresh size={13} />}
                        loading={!!breakdownLoading}
                        onClick={onRetryBreakdown}
                    >
                        Retry
                    </AppButton>
                </div>
            ) : (
                <div className="vtx-cats">
                    {showSkeleton && Array.from({ length: 4 }).map((_, i) => (
                        <div key={i} className="vtx-catskel" aria-hidden />
                    ))}
                    {!showSkeleton && CATEGORY_OPTIONS.map((opt) => {
                        const cat = (breakdown || []).find((c) => c.slug === opt.value);
                        return (
                            <CatRow
                                key={opt.value}
                                option={opt}
                                data={cat?.data || null}
                                unit={cat?.weightAvailable ? cat.weightUnit : null}
                            />
                        );
                    })}
                </div>
            )}
        </div>
    );
};

/* ─── Page ──────────────────────────────────────────────────────────── */

export const VendorTurnDashboard = () => {
    usePageHeaderSet({
        label: 'Sales',
        title: 'Vendor Turn',
        tag: "Sell-through ÷ months of relationship — Sir's rotation formula per vendor.",
    });

    const { user } = useAuth();
    const allowExport = canExportStock(user);

    const [from, setFrom]           = useState(monthStartIST);
    const [to, setTo]               = useState(todayIST);
    const [q, setQ]                 = useState('');
    const [dQ, setDQ]               = useState('');
    /* Applied threshold + the raw text the user typed. An unusable entry
       shows a field error and keeps the last good threshold — it is never
       silently coerced to 0 (which would quietly widen the register). */
    const [minPieces, setMinPieces]         = useState(DEFAULT_MIN_PIECES);
    const [minPiecesText, setMinPiecesText] = useState(String(DEFAULT_MIN_PIECES));
    const [sortBy, setSortBy]       = useState('turn');
    const [selectedVerdicts, setSelectedVerdicts]     = useState([]);
    /* Category is SINGLE-select (owner decision 2026-08-19): "PJWS,
       Diamond, Gold Plain ko alag-alag dekhna hai". Empty array = All.
       Kept as an array because the API contract is a slug list. */
    const [selectedCategories, setSelectedCategories] = useState([]);
    const [basis, setBasis]         = useState('pieces');
    const [page, setPage]           = useState(1);

    const [busyExport, setBusyExport] = useState(false);
    /* Phone only: Reload and Excel sit behind one "More actions" button
       (UIA-20); from 768px they stay inline in the toolbar. */
    const [moreOpen, setMoreOpen]     = useState(false);
    const [openCards, setOpenCards]   = useState(() => new Set());
    /* Per-vendor category breakdown cache, keyed by vendor name. Each entry
       is { categories } on success or { error } on failure — a failure is
       never stored as an empty category list. */
    const [breakdownCache, setBreakdownCache]     = useState({});
    const [breakdownLoading, setBreakdownLoading] = useState({});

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
    useEffect(() => { setPage(1); setOpenCards(new Set()); },
        [from, to, dQ, minPieces, sortBy, selectedVerdicts, selectedCategories, basis]);

    /* Weight needs exactly one weight-capable category. Leaving that scope
       (back to All, or over to Others) drops silently back to pieces, and
       a weight sort would then be meaningless — reset it too, so the user
       never sees rows ordered by a column that is no longer on screen. */
    const weightEligible = selectedCategories.length === 1
        && WEIGHT_CAPABLE.has(selectedCategories[0]);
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
                    basis,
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
        { staleTime: 0, refetchInterval: 60_000 },
    );
    const data = vtQ.data;
    const busy = vtQ.isFetching;
    /* One error surface each: `error` only when nothing is on screen (the
       table renders it), `backgroundError` when a refresh failed while real
       data is still shown (the stale note renders it). No toast. */
    const loadError = vtQ.error;   /* already cleaned in the query function */
    const staleError = vtQ.backgroundError;

    useEffect(() => {
        if (!vtQ.data || vtQ.isFetching) return;
        const responsePage = Math.max(1, Number.parseInt(data.page, 10) || 1);
        const lastPage = Math.max(1, Number.parseInt(data.pages, 10) || 1);
        const validPage = Math.min(responsePage, lastPage);
        if (page !== validPage) {
            setPage(validPage);
            setOpenCards(new Set());
        }
    }, [data?.page, data?.pages, page, vtQ.data, vtQ.isFetching]);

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
                staleTime: 0,
            });
            setBreakdownCache((s) => ({ ...s, [vendorName]: { categories: r.categories || [] } }));
        } catch (err) {
            setBreakdownCache((s) => ({
                ...s,
                [vendorName]: { error: getApiErrorMessage(err, 'Could not load category breakdown.') },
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
                basis,
            });
            if (!blob || (typeof blob.size === 'number' && blob.size === 0)) {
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
        } finally { setBusyExport(false); }
    };

    const s = data?.summary || {};
    const rows = data?.rows || [];
    const rangeLabel = `${prettyDate(from)} → ${prettyDate(to)}`;

    /* Weight view state comes from the SERVER, never from the request —
       the user can ask for weight and be refused (mixed units, Others, no
       data), and the response says so via weightAvailable + weightNote. */
    const weightUnit  = data?.weightUnit || (weightEligible
        ? (selectedCategories[0] === 'diamond-jewellery' ? 'ct' : 'g')
        : null);
    const weightLabel = data?.weightLabel || (weightUnit === 'ct' ? 'Carat' : 'Net Wt');
    const weightOn    = basis === 'weight' && !!data?.weightAvailable;
    const activeCategory = selectedCategories.length === 1
        ? (CATEGORY_OPTIONS.find((c) => c.value === selectedCategories[0])?.label || null)
        : null;
    const coverage = data?.stockCoverage || null;

    /* Sort menu follows the basis so the list can never be ordered by a
       column that is not on screen. */
    const sortOptions = weightOn ? WEIGHT_SORT_OPTIONS(weightUnit) : SORT_OPTIONS;

    /* The user asked for weight but the server refused — say why, once. */
    const weightRefused = basis === 'weight' && data && !data.weightAvailable;

    /* Freshness chips (data.refreshedAt + data.stockSnapshotDate). */
    const freshness = (() => {
        if (!data?.refreshedAt) return null;
        const sec = Math.max(0, Math.round((Date.now() - new Date(data.refreshedAt).getTime()) / 1000));
        const ago = sec < 5 ? 'just now'
            : sec < 60 ? `${sec}s ago`
            : sec < 3600 ? `${Math.floor(sec / 60)}m ago`
            : `${Math.floor(sec / 3600)}h ago`;
        const stock = data.stockSnapshotDate
            ? prettyDate(String(data.stockSnapshotDate).slice(0, 10))
            : null;
        return { ago, stock };
    })();

    const toggleVerdict = (value) => setSelectedVerdicts((list) => (
        list.includes(value) ? list.filter((x) => x !== value) : [...list, value]
    ));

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
            onRemove: () => toggleVerdict(v),
        })),
        activeCategory && {
            key: 'category',
            label: `Category: ${activeCategory}`,
            onRemove: () => setSelectedCategories([]),
        },
        basis === 'weight' && {
            key: 'basis',
            label: `Measured by ${weightLabel}`,
            onRemove: () => setBasis('pieces'),
        },
        minPieces !== DEFAULT_MIN_PIECES && {
            key: 'min-pieces',
            label: `Min pieces: ${fmtN(minPieces)}`,
            onRemove: () => {
                setMinPiecesText(String(DEFAULT_MIN_PIECES));
                setMinPieces(DEFAULT_MIN_PIECES);
            },
        },
        dQ && { key: 'q', label: `Search: ${dQ}`, onRemove: () => setQ('') },
    ].filter(Boolean);

    /* ── Cell renderers (shared by the table and the mobile card) ── */
    const turnCell = (row) => (
        <span className="vtx-turnval">
            {fixed(weightOn ? row.wtTurnPctPerMonth : row.turnPctPerMonth)}<small>%/mo</small>
        </span>
    );

    const sellthruCell = (row) => {
        const value = weightOn ? row.wtSellThroughPct : row.sellThroughPct;
        return (
            <>
                <span className="vtx-sharebar" aria-hidden>
                    <span
                        className="vtx-sharebar__fill"
                        style={{ width: `${known(value) ? Math.max(0, Math.min(100, Number(value))) : 0}%` }}
                    />
                </span>
                {fmtPct(value)}
            </>
        );
    };

    const inStockCell = (row) => {
        const deadPct = weightOn ? row.wtDeadPct : row.deadStockPct;
        return (
            <>
                <span className="strong">
                    {weightOn ? fmtWt(row.wtInStock, weightUnit) : fmtN(row.inStock)}
                </span>
                {row.inStock > 0
                    ? <span className={`vtx-sub ${known(deadPct) && Number(deadPct) >= 25 ? 'vtx-sub--hot' : ''}`}>{fmtPct(deadPct)} dead</span>
                    : <span className="vtx-sub">{known(row.inStock) ? 'no stock' : NOT_REPORTED.toLowerCase()}</span>}
            </>
        );
    };

    const windowCell = (row) => (
        <>
            {fmtRs(row.valueWindow)}
            <span className="vtx-sub">
                {known(row.valueWindow) && row.valueWindow > 0
                    ? (weightOn ? fmtWt(row.wtSoldWindow, weightUnit) : `${fmtN(row.soldWindow)} pcs`)
                    : known(row.valueWindow) ? 'no sales in window' : NOT_REPORTED.toLowerCase()}
            </span>
        </>
    );

    const sortState = useMemo(() => sortStateFor(sortBy), [sortBy]);
    const turnHeader     = weightOn ? `Turn %/mo (${weightUnit})` : 'Turn %/mo';
    const sellthruHeader = weightOn ? `Sell-through % (${weightUnit})` : 'Sell-through %';
    const inStockHeader  = weightOn ? `In stock (${weightUnit})` : 'In stock (pcs)';

    const columns = useMemo(() => ([
        {
            key: 'vendor',
            header: 'Vendor',
            render: (row) => (
                <span className="vtx-vendor">
                    <strong>{row.vendor}</strong>
                    <small>
                        {fmtN(row.monthsRel)} mo
                        {row.firstArrival ? ` · since ${prettyDate(String(row.firstArrival).slice(0, 10))}` : ''}
                        {' · '}{fmtN(row.received)} recd
                    </small>
                </span>
            ),
        },
        { key: 'verdict', header: 'Verdict', render: (row) => <VerdictPill kind={row.verdict || verdictOf(row)} /> },
        {
            key: 'turn',
            align: 'right',
            sortable: true,
            header: <SortHeader label={turnHeader} sort={weightOn ? 'wt_turn' : 'turn'} current={sortBy} onSort={setSortBy} />,
            render: turnCell,
        },
        {
            key: 'sellthru',
            align: 'right',
            sortable: true,
            header: <SortHeader label={sellthruHeader} sort={weightOn ? 'wt_sellthru' : 'sellthru'} current={sortBy} onSort={setSortBy} />,
            render: sellthruCell,
        },
        {
            key: 'rotation',
            align: 'right',
            sortable: true,
            header: <SortHeader label="Rotation (days)" sort="rotation" current={sortBy} onSort={setSortBy} />,
            render: (row) => rotationLabel(row),
        },
        {
            key: 'inStock',
            align: 'right',
            sortable: true,
            header: <SortHeader label={inStockHeader} sort={weightOn ? 'wt_in_stock' : 'in_stock'} current={sortBy} onSort={setSortBy} />,
            render: inStockCell,
        },
        {
            key: 'stuck',
            align: 'right',
            sortable: true,
            header: <SortHeader label="Stuck (₹)" sort="stockvalue" current={sortBy} onSort={setSortBy} />,
            render: (row) => <span title={rsTitle(row.stockValue)}>{fmtRs(row.stockValue)}</span>,
        },
        {
            key: 'window',
            align: 'right',
            sortable: true,
            header: <SortHeader label="Window (₹)" sort="window" current={sortBy} onSort={setSortBy} />,
            render: windowCell,
        },
        /* eslint-disable-next-line react-hooks/exhaustive-deps */
    ]), [weightOn, weightUnit, sortBy, turnHeader, sellthruHeader, inStockHeader]);

    return (
        <PageContainer as="div" className="page sales-page vtx">

            {/* ── Filters — window · min pieces · search · verdict and
                category chips. Drawer + 44px targets on phones come from
                AppFilterBar / AppButton. ── */}
            <AppFilterBar
                mobileTitle="Vendor turn filters"
                activeFilters={activeFilters}
                activeCount={activeFilters.length}
                onReset={resetFilters}
                actions={(
                    <>
                        {freshness && (
                            <span
                                className="vtx-freshness"
                                title="Sales are read live from PostgreSQL; stock is the latest nightly snapshot."
                            >
                                <IconClock size={12} aria-hidden />
                                updated {freshness.ago}{freshness.stock ? ` · stock ${freshness.stock}` : ''}
                            </span>
                        )}
                        {/* Secondary actions: inline from 768px; on a phone
                            they collapse behind one "More actions" button and
                            open as a two-column row of full-width buttons. */}
                        <div className="vtx-more">
                            <AppButton
                                variant="secondary"
                                size="sm"
                                className="vtx-more__toggle"
                                iconRight={<IconChevD size={14} />}
                                aria-expanded={moreOpen}
                                onClick={() => setMoreOpen((open) => !open)}
                            >
                                More actions
                            </AppButton>
                            <div className={`vtx-more__group${moreOpen ? '' : ' is-collapsed'}`}>
                                <AppButton
                                    variant="secondary"
                                    size="sm"
                                    className="vtx-iconbtn"
                                    icon={<IconRefresh size={15} />}
                                    onClick={() => vtQ.refetch()}
                                    loading={busy}
                                    aria-label="Reload data"
                                    title="Reload data"
                                >
                                    <span className="vtx-more__label" aria-hidden>Reload</span>
                                </AppButton>
                                {allowExport && (
                                    <AppButton
                                        variant="primary"
                                        size="sm"
                                        icon={<IconDownload size={13} />}
                                        loading={busyExport}
                                        onClick={exportXlsx}
                                        disabled={!data?.total}
                                        title="Download Excel — multi-sheet workbook: Overall + Diamond + Gold Plain + PJWS + Others"
                                    >
                                        Excel
                                    </AppButton>
                                )}
                            </div>
                        </div>
                    </>
                )}
            >
                <AppDatePicker
                    label="Window from"
                    value={from}
                    max={to < maxDate ? to : maxDate}
                    onChange={(value) => value && setFrom(value)}
                    hint="Window narrows only the Revenue-in-window columns"
                />
                <AppDatePicker
                    label="Window to"
                    value={to}
                    min={from}
                    max={maxDate}
                    onChange={(value) => value && setTo(value)}
                />
                <AppInput
                    label="Min pieces"
                    type="number"
                    inputMode="numeric"
                    min="0"
                    step="10"
                    value={minPiecesText}
                    onChange={setMinPiecesText}
                    error={minPiecesError}
                    hint="Hides vendors below this lifetime-piece count"
                    className="vtx-num"
                />
                <AppSearchBar
                    label="Vendor"
                    value={q}
                    onChange={setQ}
                    placeholder="Search vendor…"
                    ariaLabel="Search vendor"
                />

                <div className="vtx-chips" role="group" aria-label="Verdict filter">
                    <span className="vtx-chips__lab">Verdict</span>
                    {VERDICT_OPTIONS.map((o) => {
                        const on = selectedVerdicts.includes(o.value);
                        const count = o.value === 'green' ? s.countGreen
                            : o.value === 'amber' ? s.countAmber : s.countRed;
                        return (
                            <ChipButton
                                key={o.value}
                                active={on}
                                className={`vtx-chip--${o.value}`}
                                onClick={() => toggleVerdict(o.value)}
                                title={`${VERDICT_META[o.value].label} — ${VERDICT_META[o.value].advice}`}
                            >
                                <span className={`vtx-chipdot vtx-chipdot--${o.value}`} aria-hidden />
                                {o.label}
                                {data ? <span className="vtx-chipcount">{fmtN(count)}</span> : null}
                            </ChipButton>
                        );
                    })}
                </div>

                {/* Category is single-select so each of Gold Plain / Diamond /
                    PJWS can be read on its own, and so the weight view can
                    never be asked to add grams to carats. */}
                <div className="vtx-chips" role="group" aria-label="Category scope">
                    <span className="vtx-chips__lab">Category</span>
                    <ChipButton
                        active={selectedCategories.length === 0}
                        onClick={() => setSelectedCategories([])}
                        title="All categories — pieces only (grams and carats cannot be combined)"
                    >
                        All
                    </ChipButton>
                    {CATEGORY_OPTIONS.map((o) => {
                        const on = selectedCategories[0] === o.value;
                        return (
                            <ChipButton
                                key={o.value}
                                active={on}
                                onClick={() => setSelectedCategories(on ? [] : [o.value])}
                                title={`Show only ${o.label}`}
                            >
                                <span className={`vtx-chipdot vtx-catdot--${o.value}`} aria-hidden />
                                {o.label}
                            </ChipButton>
                        );
                    })}
                </div>

                {/* Basis switch — only meaningful inside a single
                    weight-capable category, so it appears only there rather
                    than sitting permanently disabled. */}
                {weightEligible && (
                    <div className="vtx-chips" role="group" aria-label="Measure turn by">
                        <span className="vtx-chips__lab">Measure by</span>
                        {BASIS_OPTIONS.map((o) => (
                            <ChipButton
                                key={o.value}
                                active={basis === o.value}
                                onClick={() => setBasis(o.value)}
                                title={o.value === 'weight'
                                    ? (weightUnit === 'ct'
                                        ? 'Measure turn by Carat instead of piece count'
                                        : 'Measure turn by Net Weight (grams) instead of piece count')
                                    : 'Measure turn by piece count'}
                            >
                                {o.label}
                                {o.value === 'weight' && weightUnit
                                    ? <span className="vtx-chipcount">{weightUnit}</span> : null}
                            </ChipButton>
                        ))}
                    </div>
                )}
            </AppFilterBar>

            {/* A failed background refresh must never hide behind a growing
                "updated" age — say so, and offer the retry here. */}
            {staleError && data && (
                <div className="sov-card__stale vtx-stale" role="status">
                    <span>
                        {freshness
                            ? `Refresh failed · showing data from ${freshness.ago}`
                            : 'Refresh failed · showing the last loaded data'}
                    </span>
                    <AppButton variant="ghost" size="sm" icon={<IconRefresh size={13} />} loading={busy} onClick={() => vtQ.refetch()}>
                        Retry
                    </AppButton>
                </div>
            )}

            {/* Snapshot coverage — a showroom missing from today's stock
                snapshot silently shrinks every sell-through denominator on
                this page. Never let that pass unannounced (N18, Aug 2026). */}
            {coverage && !coverage.complete && (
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
            )}

            {/* ── KPI row — existing response fields only ── */}
            <div className="kpi-strip vtx-kpis">
                <KpiCard
                    accent="neutral"
                    loading={!data && busy}
                    icon={<IconReports size={16} />}
                    label={activeCategory ? `Vendors — ${activeCategory}` : 'Vendors analysed'}
                    value={known(s.vendorCount) ? fmtN(s.vendorCount) : null}
                    title={`Vendors with at least ${fmtN(data?.minPieces ?? minPieces)} lifetime pieces${activeCategory ? ` in ${activeCategory}` : ''} in the current filters`}
                    sub={weightOn
                        ? `${compactWt(s.totalWtReceived, weightUnit)} received · ${compactWt(s.totalWtSold, weightUnit)} sold lifetime`
                        : `${known(s.totalReceived) ? compactN(s.totalReceived) : '—'} received · ${known(s.totalSold) ? compactN(s.totalSold) : '—'} sold lifetime`}
                />
                <KpiCard
                    accent="success"
                    loading={!data && busy}
                    icon={<IconRotate size={16} />}
                    label="Fast vendors"
                    value={known(s.countGreen) ? fmtN(s.countGreen) : null}
                    title="Turn ≥ 3%/month AND measured rotation ≤ 90 days"
                    sub="Turn ≥ 3 · rotation ≤ 90d"
                />
                <KpiCard
                    accent="warning"
                    loading={!data && busy}
                    icon={<IconClock size={16} />}
                    label="OK vendors"
                    value={known(s.countAmber) ? fmtN(s.countAmber) : null}
                    title="Between the Fast and Slow thresholds"
                    sub={weightOn && known(s.avgWtTurn)
                        ? `Avg turn ${fixed(s.avgWtTurn)}%/mo by ${weightUnit} (100+ pcs)`
                        : `Avg turn ${fixed(s.avgTurn)}%/mo (100+ pcs)`}
                />
                <KpiCard
                    accent="danger"
                    loading={!data && busy}
                    icon={<IconShield size={16} />}
                    label="Slow vendors"
                    value={known(s.countRed) ? fmtN(s.countRed) : null}
                    title="Turn < 1.5%/month OR rotation > 270 days OR dead ≥ 25%"
                    sub="Turn < 1.5 · rot > 270d · dead ≥ 25%"
                />
                <KpiCard
                    accent="neutral"
                    loading={!data && busy}
                    icon={<IconCoins size={16} />}
                    label={weightOn ? `Sitting stock (${weightLabel})` : 'Stuck capital (stock today)'}
                    value={weightOn
                        ? (known(s.totalWtInStock) ? compactWt(s.totalWtInStock, weightUnit) : null)
                        : (known(s.totalStockValue) ? compactRs(s.totalStockValue) : null)}
                    title={weightOn
                        ? `${fmtWt(s.totalWtInStock, weightUnit)} sitting · ${rsTitle(s.totalStockValue)} capital`
                        : rsTitle(s.totalStockValue)}
                    sub={weightOn
                        ? `${fmtRs(s.totalStockValue)} capital · ${compactWt(s.totalWtDead, weightUnit)} dead (365+)`
                        : `${known(s.totalInStock) ? compactN(s.totalInStock) : '—'} pcs · ${fmtN(s.totalDead)} dead (365+) · ${fmtN(s.totalClearance)} clearance`}
                />
            </div>

            {/* ── Vendor scorecard ── */}
            <Section
                id="vtx-scorecard"
                title="Vendor Scorecard"
                sub={data
                    ? `${fmtN(data.total)} vendors · ${activeCategory || 'all categories'}`
                      + `${weightOn ? ` · by ${weightLabel} (${weightUnit})` : ' · by pieces'}`
                      + ` · window ${rangeLabel}`
                    : 'Vendor rotation register'}
                right={(
                    <div className="vtx-tools">
                        <AppDropdown
                            label="Sort by"
                            value={sortBy}
                            onChange={(value) => value && setSortBy(value)}
                            options={sortOptions}
                            searchable={false}
                            allowClear={false}
                            className="vtx-sort"
                        />
                        <AppButton
                            variant="secondary"
                            size="sm"
                            className="vtx-iconbtn"
                            icon={<IconInfo size={15} />}
                            onClick={() => {
                                const opened = openCalculationGuide({ summary: s, rows, from, to });
                                if (!opened) toast.error('Pop-up blocked. Allow pop-ups for this site to view the guide.');
                            }}
                            disabled={!data?.total}
                            aria-label="Calculation guide"
                            title="Calculation Guide — printable explanation with your live data"
                        />
                    </div>
                )}
            >
                {data && (
                    <div className="vtx-meta">
                        <span><strong>{fmtN(data.total)}</strong> vendors</span>
                        {dQ && <span>matching “{dQ}”</span>}
                        <span>min <strong>{fmtN(data?.minPieces ?? minPieces)}</strong> pieces</span>
                        <span>showing <strong>{fmtN(rows.length)}</strong> on this page</span>
                        {freshness?.stock && <span>stock snapshot <strong>{freshness.stock}</strong></span>}
                        {weightOn && <span>measured in <strong>{weightLabel} ({weightUnit})</strong></span>}
                    </div>
                )}

                {/* Weight asked for, weight refused — explain, don't just
                    quietly show piece numbers under a "Weight" chip. */}
                {weightRefused && data.weightNote && (
                    <div className="vtx-coverage vtx-coverage--info" role="status">
                        <IconInfo size={15} aria-hidden />
                        <span>{data.weightNote} Showing piece counts instead.</span>
                    </div>
                )}

                {/* PJWS reads structurally lower by weight. Say so before
                    it is mistaken for a performance collapse. */}
                {weightOn && selectedCategories[0] === 'pjws' && (
                    <div className="vtx-coverage vtx-coverage--info" role="note">
                        <IconInfo size={15} aria-hidden />
                        <span>
                            PJWS turn reads lower by weight than by pieces because the pieces
                            being sold are lighter than the ones sitting in stock
                            (~18.7 g/pc sold vs ~30.8 g/pc in stock). That is a product-mix
                            effect, not a drop in vendor performance.
                        </span>
                    </div>
                )}

                <AppDataTable
                    className="vtx-table"
                    caption="Vendor turn scorecard"
                    columns={columns}
                    rows={rows}
                    sortState={sortState}
                    getRowId={(row) => row.vendor}
                    loading={!data && busy}
                    refreshing={!!data && busy}
                    error={loadError}
                    onRetry={() => vtQ.refetch()}
                    retryLabel="Try again"
                    emptyTitle="No vendors match these filters"
                    emptyMessage="Try loosening the search or lowering min pieces."
                    minRows={5}
                    expanded={openCards}
                    onExpandedChange={(next, meta) => {
                        setOpenCards(next);
                        if (meta?.expanded) ensureBreakdown(meta.row.vendor);
                    }}
                    /* AppDataTable composes "Show/Hide <label>" and names the
                       panel "<label> details", so the label stops at the row. */
                    expandLabel={(row) => `${row.vendor} turn`}
                    renderExpandedRow={(row) => {
                        const entry = breakdownCache[row.vendor];
                        return (
                            <VendorDetail
                                row={row}
                                breakdown={entry?.categories}
                                breakdownError={entry?.error}
                                breakdownLoading={breakdownLoading[row.vendor]}
                                onRetryBreakdown={() => retryBreakdown(row.vendor)}
                                weightUnit={weightOn ? weightUnit : null}
                            />
                        );
                    }}
                    mobileCard={(row) => ({
                        title: row.vendor,
                        meta: <VerdictPill kind={row.verdict || verdictOf(row)} />,
                        fields: [
                            { key: 'turn', label: turnHeader, value: turnCell(row) },
                            { key: 'inStock', label: inStockHeader, value: inStockCell(row) },
                            { key: 'stuck', label: 'Stuck (₹)', value: fmtRs(row.stockValue) },
                            { key: 'window', label: 'Window (₹)', value: windowCell(row) },
                        ],
                    })}
                    pagination={{
                        page: data ? data.page : page,
                        pageCount: data ? data.pages : 0,
                        totalRecords: data ? data.total : 0,
                        onChange: (nextPage) => {
                            setOpenCards(new Set());
                            setPage(nextPage);
                        },
                        loading: busy,
                        ariaLabel: 'Vendor turn pagination',
                    }}
                />
            </Section>
        </PageContainer>
    );
};

export default VendorTurnDashboard;
