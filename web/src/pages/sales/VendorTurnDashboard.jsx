/* ───────────────────────────────────────────────────────────────────────
   Vendor Turn — rotation analysis per vendor (Sir's formula).
   Page: /sales/vendor-turn · Root: "page sales-page sdx vtx"

   Anvatrix v2 language (mirrors Sales Overview / drill pages):
     - slim .sov-toolbar: window dates · min pieces · search · verdict
       chips · category chips · refresh · XLSX export
     - shared KpiCard row (vendors analysed, Fast/OK/Slow, stuck capital)
     - Vendor Scorecard SectionCard: sortable .sov-tr grid rows with
       verdict pill, expandable detail (metrics + aging bar + lazy
       per-vendor category breakdown), canonical fixed-page-size footer
     - ONE BrandLoader on first load (gated on !data); refetches dim

   Data contract unchanged: salesApi.vendorTurn / vendorTurnBreakdown /
   vendorTurnExportXlsx with the same payloads (from, to, page, perPage,
   q, sortBy, minPieces, verdicts, mainCategories).
   Styles: styles/vendor-turn.css (.vtx) + reused .sov- and .sdx- globals.
   ─────────────────────────────────────────────────────────────────── */
import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';

import { salesApi } from '../../api/sales.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { canExportStock } from '../../utils/permissions.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import {
    compactRs, fullRs, compactN, fullN, prettyDate,
} from '../../utils/numberFormat.js';
import {
    AppPagination, KpiCard, BrandLoader, SectionCard as Section, AppSearchBar, AppButton, AppDropdown,
} from '../../components/shared/index.js';
import {
    IconReports, IconRefresh, IconDownload, IconInfo, IconChevD,
    IconBox, IconRing, IconShield, IconClock, IconRotate,
} from '../../components/ui/Icons.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';

import '../../styles/sales-drill.css';
import '../../styles/vendor-turn.css';
import { AppDatePicker } from '../../components/shared/AppDatePicker.jsx';
import { AppInput } from '../../components/shared/AppInput.jsx';

/* ─── Date helpers ──────────────────────────────────────────────────── */
const todayYMD = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
/* First day of the current month — default window-from. The window only
   narrows the "Revenue in window" columns; lifetime metrics ignore it. */
const currentMonthStartYMD = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
};

const fmtN   = (n) => Number(n || 0).toLocaleString('en-IN');
const fmtPct = (n) => `${Number(n || 0).toFixed(Number(n || 0) >= 100 ? 0 : 1)}%`;

/* ─── Weight helpers ────────────────────────────────────────────────────
   Weight mode reads Net Weight (g) for Gold Plain / PJWS and Carat (ct)
   for Diamond. It requires exactly ONE of those categories in scope —
   grams and carats can never be added together — so the server returns
   weightAvailable:false for "All", for a multi-category selection, and
   for Others (which has never had a single stock row, so its weight
   sell-through would read 100% for every vendor).

   null is meaningful throughout: it means "no weight measured", NOT zero.
   fmtWt keeps that distinction on screen rather than printing 0.00 g. */
const WEIGHT_CAPABLE = new Set(['gold-plain', 'diamond-jewellery', 'pjws']);

const fmtWt = (n, unit) => {
    if (n == null) return '—';
    const v = Number(n);
    if (!Number.isFinite(v)) return '—';
    /* Carat values are small and precision matters; grams run to lakhs. */
    const digits = unit === 'ct' ? 2 : 1;
    return `${v.toLocaleString('en-IN', {
        minimumFractionDigits: digits, maximumFractionDigits: digits,
    })} ${unit}`;
};

/* Compact weight for KPI tiles — 1.24 L g reads better than 1,24,170.0 g. */
const compactWt = (n, unit) => {
    if (n == null) return '—';
    const v = Number(n);
    if (!Number.isFinite(v)) return '—';
    if (unit !== 'ct' && v >= 1e5) return `${(v / 1e5).toFixed(2)} L ${unit}`;
    if (unit !== 'ct' && v >= 1e3) return `${(v / 1e3).toFixed(1)}k ${unit}`;
    return fmtWt(v, unit);
};

/* Percentages that may legitimately be null (a vendor with no stock has
   no dead%). fmtPct would render those as "0.0%" — a measured claim we
   cannot make. */
const fmtPctOrDash = (n) => (n == null ? '—' : fmtPct(n));

const BASIS_OPTIONS = [
    { value: 'pieces', label: 'Pieces' },
    { value: 'weight', label: 'Weight' },
];

/* Rotation: null = no usable age data (post-fix API) · 0 with sold>0 =
   genuine same-day seller · 0 with sold=0 = legacy no-data sentinel
   (pre-deploy API). Render "—" only for true no-data. */
const rotationLabel = (r) => {
    const rot = r.avgRotationDays;
    if (rot == null) return '—';
    if (rot === 0 && !(r.soldLifetime > 0)) return '—';
    return `${fmtN(rot)} d`;
};

/* Verdict — server row.verdict is the source of truth (SQL `labelled`
   CTE). This fallback mirrors the same thresholds for any race where a
   row arrives unlabelled: green = turn ≥ 3 AND measured rotation ≤ 90d;
   red = turn < 1.5 OR rotation > 270d OR dead ≥ 25%. */
const verdictOf = (r) => {
    if (r.verdict) return r.verdict;
    const rot = r.avgRotationDays;
    const measured = rot != null && (rot > 0 || r.soldLifetime > 0);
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

/* Canonical category palette (LOCKED app-wide). */
const CATEGORY_OPTIONS = [
    { value: 'gold-plain',        label: 'Gold Plain', color: '#f59e0b' },
    { value: 'diamond-jewellery', label: 'Diamond',    color: '#06b6d4' },
    { value: 'pjws',              label: 'PJWS',       color: '#f43f5e' },
    { value: 'others',            label: 'Others',     color: '#8b5cf6' },
];

/* 5-tier age buckets — same ranges as Stock Overview; health-ramp colors. */
const AGE_BUCKETS = [
    { key: 'piecesNormal',    wtKey: 'wtNormal',    label: 'Normal',    range: '<90d',     color: '#059669' },
    { key: 'piecesMonitor',   wtKey: 'wtMonitor',   label: 'Monitor',   range: '90-179d',  color: '#f59e0b' },
    { key: 'piecesPush',      wtKey: 'wtPush',      label: 'Push',      range: '180-269d', color: '#ea580c' },
    { key: 'piecesClearance', wtKey: 'wtClearance', label: 'Clearance', range: '270-364d', color: '#e11d48' },
    { key: 'piecesDead',      wtKey: 'wtDead',      label: 'Dead',      range: '365d+',    color: '#881337' },
];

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

/* ─── CALCULATION GUIDE — printable HTML doc with live numbers ──────── */

const esc = (val) => String(val ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const fmtCr = (n) => {
    const v = Number(n || 0);
    if (v >= 1e7) return `₹${(v / 1e7).toFixed(2)} Cr`;
    if (v >= 1e5) return `₹${(v / 1e5).toFixed(2)} L`;
    return `₹${fmtN(v)}`;
};

const pickGuideExamples = (rows = []) => ({
    fast: rows.find((r) => verdictOf(r) === 'green') || rows[0] || null,
    slow: rows.find((r) => verdictOf(r) === 'red') || rows[rows.length - 1] || null,
});

const buildGuideHtml = ({ summary = {}, rows = [], from, to }) => {
    const today = new Date().toLocaleDateString('en-IN', { dateStyle: 'medium' });
    const { fast, slow } = pickGuideExamples(rows);

    const exampleRows = [];
    rows.slice(0, 25).forEach((r) => {
        const v = verdictOf(r);
        if (v === 'green' && exampleRows.filter((x) => x.verdict === 'green').length < 2) exampleRows.push({ ...r, verdict: v });
        if (v === 'red'   && exampleRows.filter((x) => x.verdict === 'red').length < 2)   exampleRows.push({ ...r, verdict: v });
        if (v === 'amber' && exampleRows.filter((x) => x.verdict === 'amber').length < 1) exampleRows.push({ ...r, verdict: v });
    });

    const verdictBadge = (v) => {
        const map = {
            green: { label: 'Fast', bg: '#dcfce7', fg: '#166534' },
            amber: { label: 'OK',   bg: '#fef3c7', fg: '#92400e' },
            red:   { label: 'Slow', bg: '#fee2e2', fg: '#991b1b' },
        }[v] || { label: 'OK', bg: '#fef3c7', fg: '#92400e' };
        return `<span style="background:${map.bg};color:${map.fg};padding:3px 10px;border-radius:4px;font-size:12px;font-weight:600;letter-spacing:0.04em;">${map.label}</span>`;
    };

    const guideRotation = (r) => {
        const rot = r.avgRotationDays;
        if (rot == null || (rot === 0 && !(r.soldLifetime > 0))) return '—';
        return `${rot}d`;
    };

    const fastBlock = fast ? `
        <p style="margin:6px 0 0">Using <strong>${esc(fast.vendor)}</strong> from your current data
        (relationship: ${fast.monthsRel} months, since ${fast.firstArrival ? String(fast.firstArrival).slice(0, 7) : '—'}):</p>
        <div class="example">
            sold (NET, via SUM(qty)) = <strong>${fmtN(fast.soldLifetime)} pieces</strong> (refunds already deducted)<br>
            received = sold (${fmtN(fast.soldLifetime)}) + in_stock (${fmtN(fast.inStock)}) = <strong>${fmtN(fast.received)} pieces</strong><br>
            sell_through = ${fmtN(fast.soldLifetime)} / ${fmtN(fast.received)} × 100 = <strong>${(fast.sellThroughPct || 0).toFixed(1)}%</strong><br>
            turn / month  = ${(fast.sellThroughPct || 0).toFixed(1)} ÷ ${fast.monthsRel} = <strong>${(fast.turnPctPerMonth || 0).toFixed(2)}%/month</strong><br>
            rotation days = <strong>${guideRotation(fast)}</strong> (average age_in_ho on positive-qty rows only)<br>
            dead % = <strong>${(fast.deadStockPct || 0).toFixed(1)}%</strong> (pieces sitting 365+ days in current stock)<br>
            <strong>Verdict: ${verdictBadge('green')}</strong> — Turn ≥ 3 AND measured rotation ≤ 90 days, both pass.
        </div>` : '<p><em>No fast vendor in current view to use as an example.</em></p>';

    const slowBlock = slow ? `
        <p style="margin:6px 0 0">Using <strong>${esc(slow.vendor)}</strong> from your current data
        (relationship: ${slow.monthsRel} months, since ${slow.firstArrival ? String(slow.firstArrival).slice(0, 7) : '—'}):</p>
        <div class="example">
            sold (NET, via SUM(qty)) = <strong>${fmtN(slow.soldLifetime)} pieces</strong> (refunds already deducted)<br>
            received = ${fmtN(slow.soldLifetime)} + ${fmtN(slow.inStock)} = <strong>${fmtN(slow.received)} pieces</strong><br>
            sell_through = <strong>${(slow.sellThroughPct || 0).toFixed(1)}%</strong> (looks fine by itself…)<br>
            but turn / month = ${(slow.sellThroughPct || 0).toFixed(1)} ÷ ${slow.monthsRel} = <strong>${(slow.turnPctPerMonth || 0).toFixed(2)}%/month</strong><br>
            and rotation days = <strong>${guideRotation(slow)}</strong> (vs the 270d threshold)<br>
            and dead % = <strong>${(slow.deadStockPct || 0).toFixed(1)}%</strong> (vs the 25% threshold)<br>
            <strong>Verdict: ${verdictBadge('red')}</strong> — Any one of the three "Slow" triggers fires.
        </div>` : '<p><em>No slow vendor in current view.</em></p>';

    return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<title>Vendor Turn — Calculation Guide</title>
<style>
    *,*::before,*::after { box-sizing: border-box; }
    html,body { margin: 0; padding: 0; background: #f5f6fa; font-family: 'Oswald', 'Segoe UI', system-ui, sans-serif; color: #101426; }
    .toolbar { position: sticky; top: 0; background: #fff; border-bottom: 1px solid #e4e7f0; padding: 10px 16px; display: flex; justify-content: space-between; align-items: center; z-index: 10; }
    .toolbar button { background: linear-gradient(135deg, #4f46e5, #7c3aed); color: #fff; border: none; padding: 8px 18px; border-radius: 8px; font-weight: 600; font-family: inherit; cursor: pointer; font-size: 14px; }
    .toolbar button:hover { filter: brightness(1.08); }
    .page { max-width: 820px; margin: 24px auto; background: #fff; padding: 56px 64px; border-radius: 16px; box-shadow: 0 1px 3px rgba(18,28,60,0.08); }
    h1 { font-size: 26px; margin: 0 0 6px; letter-spacing: -0.01em; }
    h2 { font-size: 18px; margin: 32px 0 12px; padding-bottom: 6px; border-bottom: 2px solid #4f46e5; }
    h3 { font-size: 15px; margin: 18px 0 6px; color: #3c4357; }
    p, li { font-size: 13px; line-height: 1.55; color: #2d2d31; }
    .meta { color: #7a8398; font-size: 12px; margin-bottom: 24px; }
    .lead { background: #eef2ff; border-left: 3px solid #4f46e5; padding: 14px 18px; border-radius: 8px; margin: 16px 0 24px; font-size: 13px; }
    .metric { border: 1px solid #e4e7f0; border-radius: 10px; padding: 16px 18px; margin: 12px 0; }
    .metric h3 { margin-top: 0; }
    .formula { background: #f5f6fa; padding: 10px 14px; border-radius: 8px; font-family: 'Courier New', monospace; font-size: 12.5px; margin: 8px 0; color: #101426; }
    .example { background: #ecfdf5; border-left: 3px solid #10b981; padding: 12px 16px; border-radius: 8px; font-family: 'Courier New', monospace; font-size: 12px; margin: 8px 0; line-height: 1.7; }
    table { width: 100%; border-collapse: collapse; margin: 12px 0; font-size: 12px; }
    th, td { border: 1px solid #e4e7f0; padding: 8px 10px; text-align: left; }
    th { background: #f5f6fa; font-weight: 600; }
    td.num, th.num { text-align: right; }
    ul { padding-left: 22px; margin: 8px 0; }
    .kpi-strip { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin: 8px 0 20px; }
    .kpi { background: #fafbfe; border: 1px solid #e4e7f0; padding: 10px 12px; border-radius: 8px; }
    .kpi .lab { color: #7a8398; font-size: 11px; letter-spacing: 0.05em; text-transform: uppercase; }
    .kpi .val { font-size: 18px; font-weight: 600; margin-top: 2px; }
    .rules { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 12px; margin: 12px 0; }
    .rule { padding: 14px 16px; border-radius: 10px; }
    .rule.fast  { background: #ecfdf5; border-left: 4px solid #10b981; }
    .rule.ok    { background: #fffbeb; border-left: 4px solid #f59e0b; }
    .rule.slow  { background: #fef2f2; border-left: 4px solid #ef4444; }
    .rule h3 { margin-top: 0; }
    .rule .formula { background: rgba(0,0,0,0.04); }
    footer { margin-top: 32px; padding-top: 16px; border-top: 1px solid #e4e7f0; font-size: 11px; color: #7a8398; text-align: center; }
    @media print {
        html, body { background: #fff; }
        .toolbar { display: none; }
        .page { box-shadow: none; padding: 24px; margin: 0; max-width: none; border-radius: 0; }
        .metric, .rule, table { page-break-inside: avoid; }
        h2 { page-break-after: avoid; }
    }
</style>
</head><body>
<div class="toolbar">
    <span style="font-size:13px;color:#7a8398;">Vendor Turn — Calculation Guide</span>
    <button onclick="window.print()">Save as PDF / Print</button>
</div>
<div class="page">

<h1>Vendor Turn — How the Numbers Are Calculated</h1>
<p class="meta">Generated ${today} · Window: ${esc(from)} → ${esc(to)} · ${fmtN(summary.vendorCount)} vendors in current view</p>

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
    <div class="kpi"><div class="lab">Avg turn / month</div><div class="val">${(summary.avgTurn || 0).toFixed(2)}%</div></div>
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
        <p style="font-size:12px;">Both must hold. Same-day rotation (0 d) counts — it is the fastest possible. Maintain or expand orders.</p>
    </div>
    <div class="rule ok">
        <h3>${verdictBadge('amber')} OK</h3>
        <div class="formula">Everything else
(not Fast, not Slow)</div>
        <p style="font-size:12px;">Moving stock at reasonable pace. Hold steady, review category mix.</p>
    </div>
    <div class="rule slow">
        <h3>${verdictBadge('red')} Slow</h3>
        <div class="formula">Turn / mo &lt; 1.5
OR Rotation &gt; 270d
OR Dead % ≥ 25</div>
        <p style="font-size:12px;">Any single one triggers. Reduce orders or liquidate stock.</p>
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
        <td class="num">${r.monthsRel}</td>
        <td class="num">${(r.sellThroughPct || 0).toFixed(1)}%</td>
        <td class="num">${(r.turnPctPerMonth || 0).toFixed(2)}</td>
        <td class="num">${guideRotation(r)}</td>
        <td class="num">${r.inStock > 0 ? `${(r.deadStockPct || 0).toFixed(1)}%` : '—'}</td>
        <td>${verdictBadge(r.verdict)}</td>
    </tr>`).join('')}
</tbody>
</table>

<footer>
    Sunaar — The Jeweller ERP · Vendor Turn calculation guide · Generated from live PostgreSQL data.
</footer>

</div></body></html>`;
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
    try { win.document.title = 'Vendor Turn — Calculation Guide'; } catch (_) { /* ignore */ }
    return true;
};

/* ─── Small pieces ──────────────────────────────────────────────────── */

const VerdictPill = ({ kind }) => {
    const m = VERDICT_META[kind] || VERDICT_META.amber;
    return (
        <span className={`vtx-pill vtx-pill--${kind in VERDICT_META ? kind : 'amber'}`} title={m.advice}>
            <span className="vtx-pill__dot" aria-hidden />
            {m.label}
        </span>
    );
};

/* Stacked 5-bucket aging bar + legend.
   Reads NET WEIGHT (g) or CARAT (ct) whenever a unit is in scope, and falls
   back to piece counts only when it is not — a vendor spanning several
   categories has no single weight, because grams and carats do not add. */
const AgingBar = ({ row, unit = null }) => {
    const useWt = !!unit && row[AGE_BUCKETS[0].wtKey] != null;
    const valOf = (b) => Number((useWt ? row[b.wtKey] : row[b.key]) || 0);
    const fmtV  = (n) => (useWt ? fmtWt(n, unit) : fmtN(n));

    const total = AGE_BUCKETS.reduce((s, b) => s + valOf(b), 0);
    if (total === 0) return <div className="vtx-aging-legend">No stock today.</div>;
    const tip = AGE_BUCKETS.map((b) => `${b.label} (${b.range}): ${fmtV(valOf(b))}`).join('\n');
    return (
        <>
            <div className="vtx-aging" title={tip} aria-hidden>
                {AGE_BUCKETS.map((b) => {
                    const v = valOf(b);
                    if (v === 0) return null;
                    return <span key={b.key} style={{ width: `${(v / total) * 100}%`, background: b.color }} />;
                })}
            </div>
            <div className="vtx-aging-legend">
                {AGE_BUCKETS.map((b) => (
                    <span key={b.key}>
                        <i style={{ background: b.color }} aria-hidden />
                        {b.label} {b.range} <strong>{fmtV(valOf(b))}</strong>
                    </span>
                ))}
            </div>
        </>
    );
};

/* One category breakdown line (or its empty / head variant).
   THIS is where weight belongs most naturally: every row is a SINGLE
   category, so its unit is never ambiguous — Gold Plain and PJWS in grams,
   Diamond in carat. `cat` carries weightAvailable / weightUnit straight
   from the API. Others has no unit (stock has never held an Others row),
   so that row alone falls back to pieces and says so. */
const CatRow = ({ option, data, unit = null }) => {
    if (!data) {
        return (
            <div className="vtx-catrow is-empty">
                <span className="vtx-catrow__name">
                    <span className="vtx-catdot" style={{ background: option.color }} aria-hidden />
                    {option.label}
                </span>
                <span className="vtx-catrow__empty">No activity in this category</span>
            </div>
        );
    }
    const v = data.verdict || verdictOf(data);
    /* Weight only when this category actually has a unit AND a measured
       number. Otherwise pieces — never a fabricated 0.00 g. */
    const useWt   = !!unit && data.wtInStock != null;
    const turnV   = useWt ? data.wtTurnPctPerMonth : data.turnPctPerMonth;
    const sellV   = useWt ? data.wtSellThroughPct  : data.sellThroughPct;
    return (
        <div className="vtx-catrow">
            <span className="vtx-catrow__name" title={useWt
                ? `${option.label} — measured in ${unit === 'ct' ? 'carat' : 'net weight (grams)'}`
                : `${option.label} — measured in pieces (no weight data for this category)`}>
                <span className="vtx-catdot" style={{ background: option.color }} aria-hidden />
                {option.label}
                <small className="vtx-catunit">{useWt ? unit : 'pcs'}</small>
            </span>
            <span><VerdictPill kind={v} /></span>
            <span className="num strong">{turnV == null ? '—' : turnV.toFixed(2)}</span>
            <span className="num">{fmtPctOrDash(sellV)}</span>
            <span className="num hide-md">{rotationLabel(data)}</span>
            <span className="num hide-md" title={useWt ? `${fmtN(data.inStock)} pcs` : undefined}>
                {useWt ? fmtWt(data.wtInStock, unit) : fmtN(data.inStock)}
            </span>
            <span className="num hide-sm" title={fullRs(data.valueWindow)}>
                {useWt
                    ? (data.wtSoldWindow ? fmtWt(data.wtSoldWindow, unit) : '—')
                    : (data.valueWindow > 0 ? compactRs(data.valueWindow) : '—')}
            </span>
        </div>
    );
};

/* Expanded detail panel: metric grid + aging bar + category breakdown. */
const VendorDetail = ({ row, breakdown, breakdownLoading, weightUnit = null }) => {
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
    const useWt = !!detailUnit && row.wtInStock != null;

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
          v: useWt ? fmtPctOrDash(row.wtSellThroughPct) : fmtPct(row.sellThroughPct) },
        { k: useWt ? `Turn / month (${detailUnit})` : "Turn / month (Sir's)",
          v: useWt
              ? <>{row.wtTurnPctPerMonth == null ? '—' : row.wtTurnPctPerMonth.toFixed(2)} <small>%</small></>
              : <>{(row.turnPctPerMonth || 0).toFixed(2)} <small>%</small></> },
        { k: 'Rotation (sold avg)',  v: rotationLabel(row) },
        /* Sold-out vendor (in_stock 0): the stock metrics aren't broken,
           they're NOT APPLICABLE — say so instead of bare dashes. */
        { k: 'Avg age — stock',      v: row.inStock > 0 ? `${fmtN(row.avgAgeToday)} d` : <small className="vtx-na">sold out</small> },
        { k: useWt ? `Stuck % (${detailUnit})` : 'Stuck %',
          v: row.inStock > 0
              ? (useWt ? fmtPctOrDash(row.wtStuckPct) : fmtPct(row.stuckPct))
              : <small className="vtx-na">sold out</small> },
        { k: useWt ? `Dead % 365+ (${detailUnit})` : 'Dead % (365+)',
          v: row.inStock > 0
              ? (useWt ? fmtPctOrDash(row.wtDeadPct) : fmtPct(row.deadStockPct))
              : <small className="vtx-na">sold out</small> },
        { k: 'Stuck capital',        v: row.stockValue > 0
            ? <span title={fullRs(row.stockValue)}>{compactRs(row.stockValue)}</span>
            : <small className="vtx-na">{row.inStock > 0 ? '₹0' : 'sold out'}</small> },
        { k: 'Lifetime revenue',     v: row.valueLifetime > 0 ? <span title={fullRs(row.valueLifetime)}>{compactRs(row.valueLifetime)}</span> : '—' },
        /* ₹0 in window = vendor had no sales in the picked dates — show that
           plainly, a dash reads as "data missing". */
        { k: useWt ? `Sold in window — ${detailUnit}` : 'Window revenue',
          v: row.valueWindow > 0
            ? (useWt
                ? <span title={`${compactRs(row.valueWindow)} · ${fmtN(row.soldWindow)} pcs`}>
                      {fmtWt(row.wtSoldWindow, detailUnit)} <small>({compactRs(row.valueWindow)})</small>
                  </span>
                : <span title={fullRs(row.valueWindow)}>{compactRs(row.valueWindow)} <small>({fmtN(row.soldWindow)} pcs)</small></span>)
            : <span>{useWt ? '—' : '₹0'} <small className="vtx-na">no sales in window</small></span> },
    ];
    const showSkeleton = !!breakdownLoading && !breakdown;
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
        </div>
    );
};

/* One vendor scorecard row — header line + optional expanded detail.
   `weightOn` swaps the turn / sell-through / in-stock cells to the weight
   twins. The VERDICT pill stays piece-driven in both modes (owner decision
   2026-08-19): the Fast/OK/Slow thresholds were calibrated on piece
   sell-through, and PJWS in particular reads ~65% lower by weight purely
   because the sold mix is lighter than the sitting mix. */
const VendorRow = ({ row, isOpen, onToggle, breakdown, breakdownLoading,
                     weightOn = false, weightUnit = 'g' }) => {
    const v = row.verdict || verdictOf(row);
    const since = row.firstArrival
        ? ` · since ${prettyDate(String(row.firstArrival).slice(0, 10))}`
        : '';
    const turnVal    = weightOn ? row.wtTurnPctPerMonth  : row.turnPctPerMonth;
    const sellthruV  = weightOn ? row.wtSellThroughPct   : row.sellThroughPct;
    const deadPctV   = weightOn ? row.wtDeadPct          : row.deadStockPct;
    return (
        <div className={`vtx-rowwrap ${isOpen ? 'is-open' : ''}`}>
            <AppButton variant="ghost" size="sm" contentLayout="grid"
                type="button"
                className="sov-tr sov-tr--click"
                role="row"
                aria-expanded={isOpen}
                onClick={onToggle}
                title={`${isOpen ? 'Collapse' : 'Expand'} ${row.vendor}`}
            >
                <span className="vtx-vendor" role="cell">
                    <strong>{row.vendor}</strong>
                    <small>{fmtN(row.monthsRel)} mo{since} · {fmtN(row.received)} recd</small>
                </span>
                <span role="cell"><VerdictPill kind={v} /></span>
                <span className="num" role="cell">
                    <span className="vtx-turnval">
                        {turnVal == null ? '—' : turnVal.toFixed(2)}<small>%/mo</small>
                    </span>
                </span>
                <span className="num hide-sm" role="cell">
                    <span className="sov-sharebar" aria-hidden>
                        <span
                            className="sov-sharebar__fill"
                            style={{ width: `${Math.max(0, Math.min(100, sellthruV || 0))}%` }}
                        />
                    </span>
                    {fmtPctOrDash(sellthruV)}
                </span>
                <span className="num hide-md" role="cell">{rotationLabel(row)}</span>
                <span className="num hide-sm" role="cell">
                    <span className="strong">
                        {weightOn ? fmtWt(row.wtInStock, weightUnit) : fmtN(row.inStock)}
                    </span>
                    {row.inStock > 0
                        ? <span className={`vtx-sub ${(deadPctV || 0) >= 25 ? 'vtx-sub--hot' : ''}`}>{fmtPctOrDash(deadPctV)} dead</span>
                        : <span className="vtx-sub">no stock</span>}
                </span>
                <span className="num hide-md" role="cell" title={fullRs(row.stockValue)}>
                    {row.stockValue > 0 ? compactRs(row.stockValue) : '₹0'}
                </span>
                <span className="num hide-sm" role="cell" title={fullRs(row.valueWindow)}>
                    {row.valueWindow > 0 ? compactRs(row.valueWindow) : '₹0'}
                    <span className="vtx-sub">
                        {row.valueWindow > 0
                            ? (weightOn ? fmtWt(row.wtSoldWindow, weightUnit) : `${fmtN(row.soldWindow)} pcs`)
                            : 'no sales in window'}
                    </span>
                </span>
                <span className="vtx-chev" role="cell" aria-hidden><IconChevD size={14} /></span>
            </AppButton>
            {isOpen && (
                <VendorDetail
                    row={row}
                    breakdown={breakdown}
                    breakdownLoading={breakdownLoading}
                    weightUnit={weightOn ? weightUnit : null}
                />
            )}
        </div>
    );
};

/* Sortable column-header button. */
const SortHead = ({ label, sort, current, onSort, className = '' }) => (
    <span role="columnheader" className={className} aria-sort={current === sort ? 'descending' : 'none'}>
        <AppButton variant="ghost" size="sm"
            type="button"
            className={`vtx-th ${current === sort ? 'is-on' : ''}`}
            onClick={() => onSort(sort)}
            title={`Sort by ${label}`}
        >
            {label}
            {current === sort && <span className="vtx-th__dir" aria-hidden>▼</span>}
        </AppButton>
    </span>
);

/* ─── Page ──────────────────────────────────────────────────────────── */

export const VendorTurnDashboard = () => {
    usePageHeaderSet({
        label: 'Sales',
        title: 'Vendor Turn',
        tag: "Sell-through ÷ months of relationship — Sir's rotation formula per vendor.",
    });

    const { user } = useAuth();
    const allowExport = canExportStock(user);

    const [from, setFrom]           = useState(currentMonthStartYMD());
    const [to, setTo]               = useState(todayYMD());
    const [q, setQ]                 = useState('');
    const [dQ, setDQ]               = useState('');
    const [minPieces, setMinPieces] = useState(50);
    const [sortBy, setSortBy]       = useState('turn');
    const [selectedVerdicts, setSelectedVerdicts]     = useState([]);
    /* Category is SINGLE-select (owner decision 2026-08-19): "PJWS,
       Diamond, Gold Plain ko alag-alag dekhna hai". Empty array = All.
       Kept as an array because the API contract is a slug list. */
    const [selectedCategories, setSelectedCategories] = useState([]);
    const [basis, setBasis]         = useState('pieces');
    const [page, setPage]           = useState(1);

    const [busyExport, setBusyExport] = useState(false);
    const [openCards, setOpenCards]   = useState(() => new Set());
    /* Per-vendor category breakdown cache, keyed by vendor name.
       Lazy-loaded on first expand; invalidated when the window moves. */
    const [breakdownCache, setBreakdownCache]     = useState({});
    const [breakdownLoading, setBreakdownLoading] = useState({});

    /* Debounce search so we don't roundtrip per keystroke. */
    useEffect(() => {
        const t = setTimeout(() => setDQ(q.trim()), 250);
        return () => clearTimeout(t);
    }, [q]);

    /* New filters → snap back to page 1 (page is part of the query key). */
    useEffect(() => { setPage(1); },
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
        () => salesApi.vendorTurn({
            from, to, page, perPage: PAGINATION_PAGE_SIZE,
            q: dQ, sortBy, minPieces,
            verdicts: selectedVerdicts,
            mainCategories: selectedCategories,
            basis,
        }),
        { staleTime: 0, refetchInterval: 60_000, placeholderData: (prev) => prev },
    );
    const data = vtQ.data;
    const busy = vtQ.isFetching;

    useEffect(() => { if (vtQ.error) toast.error(vtQ.error); }, [vtQ.error]);

    const handlePage = (nextPage) => { setPage(nextPage); };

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
       cache window is instant). Failed fetches store [] so retry happens via
       Reload, not spam. */
    const ensureBreakdown = async (vendorName) => {
        if (!vendorName) return;
        if (breakdownCache[vendorName] || breakdownLoading[vendorName]) return;
        setBreakdownLoading((s) => ({ ...s, [vendorName]: true }));
        try {
            const r = await queryClient.fetchQuery({
                queryKey: ['sales', 'vendor-turn-breakdown', { vendor: vendorName, from, to }],
                queryFn: () => salesApi.vendorTurnBreakdown({ vendor: vendorName, from, to }),
                staleTime: 0,
            });
            setBreakdownCache((s) => ({ ...s, [vendorName]: r.categories || [] }));
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load category breakdown.'));
            setBreakdownCache((s) => ({ ...s, [vendorName]: [] }));
        } finally {
            setBreakdownLoading((s) => {
                const next = { ...s };
                delete next[vendorName];
                return next;
            });
        }
    };

    const toggleCard = (vendor) => {
        setOpenCards((current) => {
            const next = new Set(current);
            if (next.has(vendor)) next.delete(vendor);
            else {
                next.add(vendor);
                ensureBreakdown(vendor);
            }
            return next;
        });
    };

    /* Window change affects valueWindow/soldWindow inside breakdowns. */
    useEffect(() => {
        setBreakdownCache({});
        /* eslint-disable-next-line react-hooks/exhaustive-deps */
    }, [from, to]);

    const toggleIn = (list, value, set) => {
        set(list.includes(value) ? list.filter((x) => x !== value) : [...list, value]);
    };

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

    return (
        <div className="page sales-page sdx vtx">

            {/* ── Toolbar: window · min pieces · search · chips · actions ── */}
            <div className="sov-toolbar" role="group" aria-label="Vendor turn filters">
                <label className="vtx-fld" title="Window only narrows the Revenue-in-window columns — lifetime turn metrics ignore it">
                    <span className="vtx-fld__lab">Window from</span>
                    <AppDatePicker
                          value={from} max={to}
                        onChange={(nextValue) => nextValue && setFrom(nextValue)}
                        label="Window from"
                    />
                </label>
                <label className="vtx-fld">
                    <span className="vtx-fld__lab">Window to</span>
                    <AppDatePicker
                          value={to} min={from} max={todayYMD()}
                        onChange={(nextValue) => nextValue && setTo(nextValue)}
                        label="Window to"
                    />
                </label>
                <label className="vtx-fld" title="Hides low-volume vendors below this lifetime-pieces threshold (noise filter)">
                    <span className="vtx-fld__lab">Min pieces</span>
                    <AppInput layout="inline"
                        type="number" className="sov-date vtx-num" min="0" step="10"
                        value={minPieces}
                        onChange={(_value, e) => setMinPieces(Math.max(0, Number(e.target.value) || 0))}
                        aria-label="Minimum lifetime pieces"
                    />
                </label>
                <label className="vtx-fld">
                    <span className="vtx-fld__lab">Vendor</span>
                    <AppSearchBar
                        value={q}
                        onChange={setQ}
                        placeholder="Search vendor…"
                        ariaLabel="Search vendor"
                    />
                </label>

                <div className="sov-toolbar__end">
                    {freshness && (
                        <span className="sov-toolbar__sync" title="Sales are read live from PostgreSQL; stock is the latest nightly snapshot.">
                            live {freshness.ago}{freshness.stock ? ` · stock ${freshness.stock}` : ''}
                        </span>
                    )}
                    <AppButton variant="ghost" size="sm"
                        type="button"
                        className={`sov-iconbtn ${busy ? 'is-busy' : ''}`}
                        onClick={() => vtQ.refetch()}
                        disabled={busy}
                        aria-label="Reload data"
                        title="Reload data"
                    >
                        <IconRefresh size={15} />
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

                {/* second line: verdict + category filter chips */}
                <div className="vtx-chips" role="group" aria-label="Verdict and category filters">
                    {VERDICT_OPTIONS.map((o) => {
                        const on = selectedVerdicts.includes(o.value);
                        const count = o.value === 'green' ? s.countGreen
                            : o.value === 'amber' ? s.countAmber : s.countRed;
                        return (
                            <AppButton variant="ghost" size="sm"
                                key={o.value}
                                type="button"
                                className={`sov-chip vtx-von-${o.value} ${on ? 'is-on' : ''}`}
                                aria-pressed={on}
                                onClick={() => toggleIn(selectedVerdicts, o.value, setSelectedVerdicts)}
                                title={`${VERDICT_META[o.value].label} — ${VERDICT_META[o.value].advice}`}
                            >
                                <span className={`vtx-chipdot vtx-chipdot--${o.value}`} aria-hidden />
                                {o.label}
                                {data ? <span className="vtx-chipcount">{fmtN(count)}</span> : null}
                            </AppButton>
                        );
                    })}
                    <span className="vtx-chips__sep" aria-hidden />
                    {/* Category is single-select so each of Gold Plain /
                        Diamond / PJWS can be read on its own, and so the
                        weight view can never be asked to add grams to
                        carats. "All" clears the scope back to every
                        category (pieces only). */}
                    <span role="radiogroup" aria-label="Category scope" className="vtx-chipgroup">
                        <AppButton variant="ghost" size="sm"
                            type="button"
                            role="radio"
                            className={`sov-chip ${selectedCategories.length === 0 ? 'is-on' : ''}`}
                            aria-checked={selectedCategories.length === 0}
                            onClick={() => setSelectedCategories([])}
                            title="All categories — pieces only (grams and carats cannot be combined)"
                        >
                            All
                        </AppButton>
                        {CATEGORY_OPTIONS.map((o) => {
                            const on = selectedCategories[0] === o.value;
                            return (
                                <AppButton variant="ghost" size="sm"
                                    key={o.value}
                                    type="button"
                                    role="radio"
                                    className={`sov-chip ${on ? 'is-on' : ''}`}
                                    aria-checked={on}
                                    onClick={() => setSelectedCategories(on ? [] : [o.value])}
                                    title={`Show only ${o.label}`}
                                >
                                    <span className="vtx-chipdot" style={{ background: on ? '#fff' : o.color }} aria-hidden />
                                    {o.label}
                                </AppButton>
                            );
                        })}
                    </span>

                    {/* Basis switch — only meaningful inside a single
                        weight-capable category, so it appears only there
                        rather than sitting permanently disabled. */}
                    {weightEligible && (
                        <>
                            <span className="vtx-chips__sep" aria-hidden />
                            <span role="radiogroup" aria-label="Measure turn by" className="vtx-chipgroup">
                                {BASIS_OPTIONS.map((o) => (
                                    <AppButton variant="ghost" size="sm"
                                        key={o.value}
                                        type="button"
                                        role="radio"
                                        className={`sov-chip ${basis === o.value ? 'is-on' : ''}`}
                                        aria-checked={basis === o.value}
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
                                    </AppButton>
                                ))}
                            </span>
                        </>
                    )}
                </div>
            </div>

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
                        <strong>{coverage.missingShowrooms.map((m) => m.code).join(', ')}</strong>.
                        Their stock is not in the In-stock, Stuck or Sell-through numbers below,
                        so turn reads higher than it really is for vendors supplying them.
                    </span>
                </div>
            )}

            {/* KPI values render only after real data exists. */}
            {data && (
            <>
            {/* ── KPI row — existing response fields only ── */}
            <div className="sov-kpis">
                <KpiCard
                    accent="indigo"
                    icon={<IconReports size={16} />}
                    label={activeCategory ? `Vendors — ${activeCategory}` : 'Vendors analysed'}
                    value={fmtN(s.vendorCount)}
                    title={`Vendors with at least ${fmtN(data?.minPieces ?? minPieces)} lifetime pieces${activeCategory ? ` in ${activeCategory}` : ''} in the current filters`}
                    sub={weightOn
                        ? `${compactWt(s.totalWtReceived, weightUnit)} received · ${compactWt(s.totalWtSold, weightUnit)} sold lifetime`
                        : `${compactN(s.totalReceived)} received · ${compactN(s.totalSold)} sold lifetime`}
                />
                <KpiCard
                    accent="emerald"
                    icon={<IconRotate size={16} />}
                    label="Fast vendors"
                    value={fmtN(s.countGreen)}
                    title="Turn ≥ 3%/month AND measured rotation ≤ 90 days"
                    sub="Turn ≥ 3 · rotation ≤ 90d"
                />
                <KpiCard
                    accent="amber"
                    icon={<IconClock size={16} />}
                    label="OK vendors"
                    value={fmtN(s.countAmber)}
                    title="Between the Fast and Slow thresholds"
                    sub={weightOn && s.avgWtTurn != null
                        ? `Avg turn ${Number(s.avgWtTurn).toFixed(2)}%/mo by ${weightUnit} (100+ pcs)`
                        : `Avg turn ${Number(s.avgTurn || 0).toFixed(2)}%/mo (100+ pcs)`}
                />
                <KpiCard
                    accent="rose"
                    icon={<IconShield size={16} />}
                    label="Slow vendors"
                    value={fmtN(s.countRed)}
                    title="Turn < 1.5%/month OR rotation > 270 days OR dead ≥ 25%"
                    sub="Turn < 1.5 · rot > 270d · dead ≥ 25%"
                />
                <KpiCard
                    accent="violet"
                    icon={<IconRing size={16} />}
                    label={weightOn ? `Sitting stock (${weightLabel})` : 'Stuck capital (stock today)'}
                    value={weightOn ? compactWt(s.totalWtInStock, weightUnit) : compactRs(s.totalStockValue)}
                    title={weightOn
                        ? `${fmtWt(s.totalWtInStock, weightUnit)} sitting · ${fullRs(s.totalStockValue)} capital`
                        : fullRs(s.totalStockValue)}
                    sub={weightOn
                        ? `${compactRs(s.totalStockValue)} capital · ${compactWt(s.totalWtDead, weightUnit)} dead (365+)`
                        : `${compactN(s.totalInStock)} pcs · ${fullN(s.totalDead)} dead (365+) · ${fullN(s.totalClearance)} clearance`}
                />
            </div>
            </>
            )}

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
                    <div className="sdx-tools">
                        <AppDropdown
                            className="vtx-sort-field"
                            value={sortBy}
                            onChange={(nextValue) => setSortBy(nextValue)}
                            options={sortOptions}
                            searchable={false}
                            allowClear={false}
                            aria-label="Sort vendors by"
                        />
                        <AppButton variant="ghost" size="sm"
                            type="button"
                            className="sov-iconbtn"
                            onClick={() => {
                                const opened = openCalculationGuide({ summary: s, rows, from, to });
                                if (!opened) toast.error('Pop-up blocked. Allow pop-ups for this site to view the guide.');
                            }}
                            disabled={!data?.total}
                            aria-label="Calculation guide"
                            title="Calculation Guide — printable explanation with your live data"
                        >
                            <IconInfo size={15} />
                        </AppButton>
                    </div>
                )}
                footer={(
                    <AppPagination
                        page={data ? data.page : page}
                        pageCount={data ? data.pages : 0}
                        totalRecords={data ? data.total : 0}
                        onChange={(nextPage) => {
                            setOpenCards(new Set());
                            handlePage(nextPage);
                        }}
                        loading={busy}
                        ariaControls="vtx-scorecard-region"
                        ariaLabel="Vendor turn pagination"
                    />
                )}
            >
                <div id="vtx-scorecard-region" aria-busy={busy || undefined}>
                {vtQ.backgroundError && <div className="vtx-coverage vtx-coverage--info" role="status">Vendor turn refresh failed. Showing the last loaded page; use Refresh to retry.</div>}
                {!data && busy && (
                    <BrandLoader label="Loading vendor turn…" className="vtx-pageloader" />
                )}
                {!data && !busy && (
                    <div className="sov-empty" role="alert">
                        <p>{vtQ.error || 'Vendor turn unavailable. Check your connection, then try again.'}</p>
                        <AppButton variant="secondary" size="sm" loading={busy} onClick={() => vtQ.refetch()}>
                            Try again
                        </AppButton>
                    </div>
                )}
                {data && (
                <>
                <div className="sdx-meta" style={{ marginBottom: 8 }}>
                    <span><strong>{fmtN(data.total)}</strong> vendors</span>
                    {dQ && <span>matching “{dQ}”</span>}
                    <span>min <strong>{fmtN(data?.minPieces ?? minPieces)}</strong> pieces</span>
                    <span>showing <strong>{fmtN(rows.length)}</strong> on this page</span>
                    {freshness?.stock && <span>stock snapshot <strong>{freshness.stock}</strong></span>}
                    {weightOn && (
                        <span>measured in <strong>{weightLabel} ({weightUnit})</strong></span>
                    )}
                </div>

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

                {rows.length === 0 ? (
                    <div className="sov-empty">
                        No vendors match these filters. Try loosening the search or lowering min pieces.
                    </div>
                ) : (
                    <div className={`vtx-table ${busy ? 'is-busy' : ''}`} role="table" aria-label="Vendor turn scorecard">
                        {/* Weight mode RELABELS the existing columns rather
                            than adding new ones — the grid template is
                            defined per breakpoint in vendor-turn.css, so a
                            column count change would need retesting at all
                            seven widths for no extra information. */}
                        <div className="sov-tr sov-tr--head" role="row">
                            <span role="columnheader">Vendor</span>
                            <span role="columnheader">Verdict</span>
                            <SortHead
                                label={weightOn ? `Turn %/mo (${weightUnit})` : 'Turn %/mo'}
                                sort={weightOn ? 'wt_turn' : 'turn'}
                                current={sortBy} onSort={setSortBy} className="num" />
                            <SortHead
                                label={weightOn ? `Sell-through (${weightUnit})` : 'Sell-through'}
                                sort={weightOn ? 'wt_sellthru' : 'sellthru'}
                                current={sortBy} onSort={setSortBy} className="num hide-sm" />
                            <SortHead label="Rotation" sort="rotation" current={sortBy} onSort={setSortBy} className="num hide-md" />
                            <SortHead
                                label={weightOn ? `In stock (${weightUnit})` : 'In stock'}
                                sort={weightOn ? 'wt_in_stock' : 'in_stock'}
                                current={sortBy} onSort={setSortBy} className="num hide-sm" />
                            <SortHead label="Stuck ₹" sort="stockvalue" current={sortBy} onSort={setSortBy} className="num hide-md" />
                            <SortHead label="Window ₹" sort="window" current={sortBy} onSort={setSortBy} className="num hide-sm" />
                            <span role="columnheader" aria-hidden />
                        </div>

                        {rows.map((row) => (
                            <VendorRow
                                key={row.vendor}
                                row={row}
                                isOpen={openCards.has(row.vendor)}
                                onToggle={() => toggleCard(row.vendor)}
                                breakdown={breakdownCache[row.vendor]}
                                breakdownLoading={breakdownLoading[row.vendor]}
                                weightOn={weightOn}
                                weightUnit={weightUnit}
                            />
                        ))}
                    </div>
                )}

                </>
                )}
                </div>
            </Section>
        </div>
    );
};

export default VendorTurnDashboard;
