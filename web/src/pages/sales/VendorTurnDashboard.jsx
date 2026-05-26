/* ───────────────────────────────────────────────────────────────────────
   Vendor Turn — rotation analysis per vendor.
   Page: /sales/vendor-turn

   Layout (card-list pattern, matches StockDashboard / VendorsList / etc.):
     - Compact controls row: window-from / window-to / min lifetime pieces
     - KPI strip (8 tiles)
     - Vendor scorecard panel:
         * EntityToolbar: search + sort popover + reload + CSV
         * EntityCard list (expandable rows — no data-table)
         * Pagination

   Each card shows summary on collapse; expands to reveal the 5-tier aging
   bar (Normal / Monitor / Push / Clearance / Dead — same scheme as Stock
   Overview, Dead = 365+ days) plus all per-vendor metrics.
   ─────────────────────────────────────────────────────────────────── */
import { useEffect, useState } from 'react';
import { useAutoRefresh } from '../../hooks/useAutoRefresh.js';
import toast from 'react-hot-toast';

import { salesApi } from '../../api/sales.js';
import {
    IconReports, IconSearch, IconRotate, IconDownload,
    IconBox, IconLayers, IconRing, IconShield, IconClock,
    IconInfo,
} from '../../components/ui/Icons.jsx';
import { SalesDateField } from '../../components/sales/SalesDateField.jsx';
import {
    AppPagination, AppButton, AppInput,
    EntityToolbar, EntityFilterPopover, EntityCard,
    EntityEmptyState, EntitySkeletonList,
} from '../../components/shared/index.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { canExportStock } from '../../utils/permissions.js';
import { compactRs, fullRs, compactN, fullN } from '../../utils/numberFormat.js';

const todayYMD = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
};
/* First day of the current month — default window-from. The window
   only narrows the "Revenue in window" column; lifetime metrics are
   unaffected, so a tight default keeps the window meaningful. */
const currentMonthStartYMD = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-01`;
};

const PAGE_SIZE = 25;
const fmtN  = (n) => Number(n || 0).toLocaleString('en-IN');
const fmtPct = (n) => `${Number(n || 0).toFixed(n >= 100 ? 0 : 1)}%`;

/* Verdict bucket — single source of truth, must match SQL-side counters.
   Thresholds align with the 5-tier stock aging:
     fast = turn >= 3 AND rotation 1-90d
     slow = turn < 1.5 OR rotation > 270d OR dead_pct >= 25
*/
const verdictOf = (r) => {
    if (r.turnPctPerMonth >= 3 && r.avgRotationDays >= 1 && r.avgRotationDays <= 90) return 'green';
    if (r.avgRotationDays > 270 || r.turnPctPerMonth < 1.5 || r.deadStockPct >= 25) return 'red';
    return 'amber';
};
const VERDICT_META = {
    green: { label: 'Fast', tone: 'good', toneClass: 'is-resolved', advice: 'Maintain or expand orders' },
    amber: { label: 'OK',   tone: 'warn', toneClass: 'is-active',   advice: 'Hold — review category mix' },
    red:   { label: 'Slow', tone: 'bad',  toneClass: 'is-active',   advice: 'Reduce orders or liquidate stock' },
};

/* 5-tier age buckets — must match insights.service.js AGE_BUCKETS. */
const AGE_BUCKETS = [
    { key: 'piecesNormal',    label: 'Normal',    range: '<90d',     color: 'var(--success)'   },
    { key: 'piecesMonitor',   label: 'Monitor',   range: '90-179d',  color: 'var(--gold)'      },
    { key: 'piecesPush',      label: 'Push',      range: '180-269d', color: 'var(--gold-deep)' },
    { key: 'piecesClearance', label: 'Clearance', range: '270-364d', color: 'var(--ruby)'      },
    { key: 'piecesDead',      label: 'Dead',      range: '365d+',    color: 'var(--danger)'    },
];

/* ─── CALCULATION GUIDE ─────────────────────────────────────────────
   Builds a self-contained printable HTML document explaining every
   metric on this page, with worked examples populated from the
   currently-loaded data (so the user sees their own numbers in the
   math, not generic placeholders). Opens in a new tab so the user
   can read or hit "Save as PDF" via the browser print dialog —
   zero new dependencies, works in every browser.
   ─────────────────────────────────────────────────────────────── */

/* Escape user-supplied strings going into the guide HTML (vendor
   names from the DB) to prevent any HTML/JS injection. */
const esc = (val) => String(val ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/* Choose 1 fast + 1 slow vendor from the loaded rows so the guide
   shows real, recognisable numbers. Falls back to whichever rows
   exist when one verdict isn't represented on the current page. */
const pickGuideExamples = (rows = []) => {
    const fast = rows.find((r) => verdictOf(r) === 'green');
    const slow = rows.find((r) => verdictOf(r) === 'red');
    return {
        fast: fast || rows[0] || null,
        slow: slow || rows[rows.length - 1] || null,
    };
};

const fmtIN = (n) => Number(n || 0).toLocaleString('en-IN');
const fmtCr = (n) => {
    const v = Number(n || 0);
    if (v >= 1e7)  return `₹${(v / 1e7).toFixed(2)} Cr`;
    if (v >= 1e5)  return `₹${(v / 1e5).toFixed(2)} L`;
    return `₹${fmtIN(v)}`;
};

const buildGuideHtml = ({ summary = {}, rows = [], from, to }) => {
    const today = new Date().toLocaleDateString('en-IN', { dateStyle: 'medium' });
    const { fast, slow } = pickGuideExamples(rows);

    /* Build "Live examples" table with up to 5 representative rows. */
    const exampleRows = [];
    rows.slice(0, 25).forEach((r) => {
        const v = verdictOf(r);
        if (v === 'green' && exampleRows.filter((x) => x.verdict === 'green').length < 2) exampleRows.push({ ...r, verdict: v });
        if (v === 'red'   && exampleRows.filter((x) => x.verdict === 'red'  ).length < 2) exampleRows.push({ ...r, verdict: v });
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

    const fastBlock = fast ? `
        <p style="margin:6px 0 0">Using <strong>${esc(fast.vendor)}</strong> from your current data
        (relationship: ${fast.monthsRel} months, since ${fast.firstArrival ? String(fast.firstArrival).slice(0, 7) : '—'}):</p>
        <div class="example">
            received = sold (${fmtIN(fast.soldLifetime)}) + in_stock (${fmtIN(fast.inStock)}) = <strong>${fmtIN(fast.received)} pieces</strong><br>
            sell_through = ${fmtIN(fast.soldLifetime)} / ${fmtIN(fast.received)} × 100 = <strong>${(fast.sellThroughPct || 0).toFixed(1)}%</strong><br>
            turn / month  = ${(fast.sellThroughPct || 0).toFixed(1)} ÷ ${fast.monthsRel} = <strong>${(fast.turnPctPerMonth || 0).toFixed(2)}%/month</strong><br>
            rotation days = <strong>${fast.avgRotationDays} d</strong> (average age_in_ho on sold pieces)<br>
            dead % = <strong>${(fast.deadStockPct || 0).toFixed(1)}%</strong> (pieces sitting 365+ days in current stock)<br>
            <strong>Verdict: ${verdictBadge('green')}</strong> — Turn ≥ 3 AND Rotation 1-90 days, both pass.
        </div>` : '<p><em>No fast vendor in current view to use as an example.</em></p>';

    const slowBlock = slow ? `
        <p style="margin:6px 0 0">Using <strong>${esc(slow.vendor)}</strong> from your current data
        (relationship: ${slow.monthsRel} months, since ${slow.firstArrival ? String(slow.firstArrival).slice(0, 7) : '—'}):</p>
        <div class="example">
            received = ${fmtIN(slow.soldLifetime)} + ${fmtIN(slow.inStock)} = <strong>${fmtIN(slow.received)} pieces</strong><br>
            sell_through = <strong>${(slow.sellThroughPct || 0).toFixed(1)}%</strong> (looks fine by itself…)<br>
            but turn / month = ${(slow.sellThroughPct || 0).toFixed(1)} ÷ ${slow.monthsRel} = <strong>${(slow.turnPctPerMonth || 0).toFixed(2)}%/month</strong><br>
            and rotation days = <strong>${slow.avgRotationDays} d</strong> (≫ 270d threshold)<br>
            and dead % = <strong>${(slow.deadStockPct || 0).toFixed(1)}%</strong> (≫ 25% threshold)<br>
            <strong>Verdict: ${verdictBadge('red')}</strong> — Any one of the three "Slow" triggers fires.
        </div>` : '<p><em>No slow vendor in current view.</em></p>';

    return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<title>Vendor Turn — Calculation Guide</title>
<style>
    *,*::before,*::after { box-sizing: border-box; }
    html,body { margin: 0; padding: 0; background: #f5f5f7; font-family: 'Oswald', 'Segoe UI', system-ui, sans-serif; color: #1d1d1f; }
    .toolbar { position: sticky; top: 0; background: #fff; border-bottom: 1px solid #e5e5ea; padding: 10px 16px; display: flex; justify-content: space-between; align-items: center; z-index: 10; }
    .toolbar button { background: #c5a572; color: #fff; border: none; padding: 8px 18px; border-radius: 6px; font-weight: 600; font-family: inherit; cursor: pointer; font-size: 14px; }
    .toolbar button:hover { background: #b08d56; }
    .page { max-width: 820px; margin: 24px auto; background: #fff; padding: 56px 64px; border-radius: 12px; box-shadow: 0 1px 3px rgba(0,0,0,0.08); }
    h1 { font-size: 26px; margin: 0 0 6px; letter-spacing: -0.01em; }
    h2 { font-size: 18px; margin: 32px 0 12px; padding-bottom: 6px; border-bottom: 2px solid #c5a572; }
    h3 { font-size: 15px; margin: 18px 0 6px; color: #404044; }
    p, li { font-size: 13px; line-height: 1.55; color: #2d2d31; }
    .meta { color: #6e6e73; font-size: 12px; margin-bottom: 24px; }
    .lead { background: #fff8eb; border-left: 3px solid #c5a572; padding: 14px 18px; border-radius: 6px; margin: 16px 0 24px; font-size: 13px; }
    .metric { border: 1px solid #e5e5ea; border-radius: 8px; padding: 16px 18px; margin: 12px 0; }
    .metric h3 { margin-top: 0; }
    .formula { background: #f5f5f7; padding: 10px 14px; border-radius: 6px; font-family: 'Courier New', monospace; font-size: 12.5px; margin: 8px 0; color: #1d1d1f; }
    .example { background: #ecfdf5; border-left: 3px solid #10b981; padding: 12px 16px; border-radius: 6px; font-family: 'Courier New', monospace; font-size: 12px; margin: 8px 0; line-height: 1.7; }
    table { width: 100%; border-collapse: collapse; margin: 12px 0; font-size: 12px; }
    th, td { border: 1px solid #e5e5ea; padding: 8px 10px; text-align: left; }
    th { background: #f5f5f7; font-weight: 600; }
    td.num, th.num { text-align: right; }
    ul { padding-left: 22px; margin: 8px 0; }
    .kpi-strip { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin: 8px 0 20px; }
    .kpi { background: #fafafa; border: 1px solid #e5e5ea; padding: 10px 12px; border-radius: 6px; }
    .kpi .lab { color: #6e6e73; font-size: 11px; letter-spacing: 0.05em; text-transform: uppercase; }
    .kpi .val { font-size: 18px; font-weight: 600; margin-top: 2px; }
    .rules { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 12px; margin: 12px 0; }
    .rule { padding: 14px 16px; border-radius: 8px; }
    .rule.fast  { background: #ecfdf5; border-left: 4px solid #10b981; }
    .rule.ok    { background: #fffbeb; border-left: 4px solid #f59e0b; }
    .rule.slow  { background: #fef2f2; border-left: 4px solid #ef4444; }
    .rule h3 { margin-top: 0; }
    .rule .formula { background: rgba(0,0,0,0.04); }
    footer { margin-top: 32px; padding-top: 16px; border-top: 1px solid #e5e5ea; font-size: 11px; color: #6e6e73; text-align: center; }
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
    <span style="font-size:13px;color:#6e6e73;">Vendor Turn — Calculation Guide</span>
    <button onclick="window.print()">Save as PDF / Print</button>
</div>
<div class="page">

<h1>Vendor Turn — How the Numbers Are Calculated</h1>
<p class="meta">Generated ${today} · Window: ${esc(from)} → ${esc(to)} · ${fmtIN(summary.vendorCount)} vendors in current view</p>

<div class="lead">
    <strong>Sir's formula:</strong> Sell-through % ÷ Months of relationship = Turn % per month.<br>
    This guide explains every number on the Vendor Turn page using your <em>actual</em> data.
    All calculations come from two PostgreSQL tables: <code>sales.transactions</code> (lifetime sales)
    and <code>inventory.stock_snapshots</code> (latest daily snapshot).
</div>

<h2>Current snapshot — for context</h2>
<div class="kpi-strip">
    <div class="kpi"><div class="lab">Vendors</div><div class="val">${fmtIN(summary.vendorCount)}</div></div>
    <div class="kpi"><div class="lab">Received (lifetime)</div><div class="val">${fmtIN(summary.totalReceived)}</div></div>
    <div class="kpi"><div class="lab">Sold (lifetime)</div><div class="val">${fmtIN(summary.totalSold)}</div></div>
    <div class="kpi"><div class="lab">Lifetime revenue</div><div class="val">${fmtCr(summary.totalRevenue)}</div></div>
    <div class="kpi"><div class="lab">Current stock</div><div class="val">${fmtIN(summary.totalInStock)}</div></div>
    <div class="kpi"><div class="lab">Stuck capital</div><div class="val">${fmtCr(summary.totalStockValue)}</div></div>
    <div class="kpi"><div class="lab">Dead (365+ days)</div><div class="val">${fmtIN(summary.totalDead)}</div></div>
    <div class="kpi"><div class="lab">Avg turn / month</div><div class="val">${(summary.avgTurn || 0).toFixed(2)}%</div></div>
</div>

<h2>Data sources (single source of truth)</h2>
<ul>
    <li><strong>sales.transactions</strong> — every sold piece with vendorname, sale_date, age_in_ho, finalsalepricewithtax</li>
    <li><strong>inventory.stock_snapshots</strong> (latest snapshot_date) — every unsold piece with VENDERNAME, AGE_HO, Stock_Value</li>
    <li><strong>Vendor matching:</strong> case-insensitive UPPER(TRIM(name)) on both sides — 99% of vendors overlap cleanly</li>
    <li><strong>Date filter:</strong> only narrows the "Revenue in window" column. Lifetime metrics ignore it.</li>
</ul>

<h2>Every metric — formula and live example</h2>

<div class="metric">
    <h3>1. Received (lifetime)</h3>
    <div class="formula">Received = Sold (lifetime) + In stock (today)</div>
    <p>Total pieces this vendor has ever shipped you. We assume every piece is either sold by now or sitting in stock today.</p>
</div>

<div class="metric">
    <h3>2. Sold (lifetime)</h3>
    <div class="formula">Sold = COUNT(*) FROM sales.transactions WHERE vendorname = X AND qty &gt; 0</div>
    <p>All-time sale count. <code>qty &gt; 0</code> excludes returns (which have qty = -1).</p>
</div>

<div class="metric">
    <h3>3. In stock (today)</h3>
    <div class="formula">In stock = COUNT(*) FROM inventory.stock_snapshots
WHERE snapshot_date = MAX(snapshot_date) AND "VENDERNAME" = X</div>
    <p>Latest daily snapshot only. Updated by the nightly cron.</p>
</div>

<div class="metric">
    <h3>4. Months of relationship</h3>
    <div class="formula">first_arrival = MIN of:
   (a) MIN(sale_date − age_in_ho) over sold pieces
   (b) MIN(snapshot_date − AGE_HO) over in-stock pieces

months = ROUND( (today − first_arrival) ÷ 30 )</div>
    <p>How long ago the very first piece from this vendor arrived in HO. We check both sold and unsold pieces — whichever is older wins.</p>
</div>

<div class="metric">
    <h3>5. Sell-through %</h3>
    <div class="formula">sell_through_pct = (Sold ÷ Received) × 100</div>
    <p>Of every piece this vendor ever shipped, what percent has actually sold?</p>
</div>

<div class="metric">
    <h3>6. Turn % per month — Sir's formula</h3>
    <div class="formula">turn_pct_per_month = sell_through_pct ÷ months_of_relationship</div>
    <p>The main metric. How much of total received stock cycles through per month of relationship. Higher = faster vendor.</p>
</div>

<div class="metric">
    <h3>7. Rotation days (truth check)</h3>
    <div class="formula">rotation = AVG(age_in_ho) over sold pieces of this vendor
            (filtered to age_in_ho between 0 and 1825 to skip corrupt rows)</div>
    <p>Average days a sold piece sat in HO before it was sold. Lower = faster. This catches vendors who look good on turn but actually sell slowly.</p>
</div>

<div class="metric">
    <h3>8. Stock aging — 5 buckets (Dead = 365+ days, matches Stock Overview)</h3>
    <div class="formula">Normal     "AGE_HO" &lt; 90          → fresh, expected
Monitor    "AGE_HO" 90-179         → first warning
Push       "AGE_HO" 180-269        → actively push for sale
Clearance  "AGE_HO" 270-364        → discount / liquidate
Dead       "AGE_HO" ≥ 365          → capital trap

dead_stock_pct = (pieces_dead ÷ in_stock) × 100</div>
    <p>Same scheme as the Stock Overview page so both reports speak one language.</p>
</div>

<div class="metric">
    <h3>9. Stuck capital (₹)</h3>
    <div class="formula">SUM("Stock_Value") for all current pieces of this vendor</div>
    <p>How much money is tied up in this vendor's unsold pieces today.</p>
</div>

<div class="metric">
    <h3>10. Revenue in window (₹)</h3>
    <div class="formula">SUM(finalsalepricewithtax) WHERE sale_date BETWEEN [Window from] AND [Window to]</div>
    <p>The <em>only</em> column affected by the date filter. Use it to answer "What did this vendor contribute to revenue in FY 25-26?"</p>
</div>

<h2>Verdict classification — Fast / OK / Slow</h2>
<div class="rules">
    <div class="rule fast">
        <h3>${verdictBadge('green')} Fast</h3>
        <div class="formula">Turn / mo ≥ 3
AND
Rotation 1-90 days</div>
        <p style="font-size:12px;">Both must hold. Maintain or expand orders.</p>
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
        <td class="num">${fmtIN(r.received)}</td>
        <td class="num">${fmtIN(r.soldLifetime)}</td>
        <td class="num">${fmtIN(r.inStock)}</td>
        <td class="num">${r.monthsRel}</td>
        <td class="num">${(r.sellThroughPct || 0).toFixed(1)}%</td>
        <td class="num">${(r.turnPctPerMonth || 0).toFixed(2)}</td>
        <td class="num">${r.avgRotationDays > 0 ? `${r.avgRotationDays}d` : '—'}</td>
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
    /* Open the window FIRST, synchronously inside the click handler, so the
       browser keeps the "user gesture" context that authorises pop-ups.
       Do NOT pass 'noopener' — by spec that makes window.open return null,
       which we'd misread as a blocked pop-up. */
    const win = window.open('about:blank', '_blank');
    if (!win) return false;
    /* Now do the (heavier) HTML build and write it into the new window. */
    const html = buildGuideHtml({ summary, rows, from, to });
    win.document.open();
    win.document.write(html);
    win.document.close();
    try { win.document.title = 'Vendor Turn — Calculation Guide'; } catch (_) { /* ignore */ }
    return true;
};

/* Sort options — `label` shown in the popover (longer / descriptive),
   `short` shown on the trigger button (must stay compact to keep the
   toolbar on a single row). */
const SORT_OPTIONS = [
    { value: 'turn',         label: "Turn % / month (Sir's formula)",   short: 'Turn %' },
    { value: 'rotation',     label: 'Rotation days (fastest first)',    short: 'Rotation' },
    { value: 'sellthru',     label: 'Sell-through %',                   short: 'Sell-thru' },
    { value: 'received',     label: 'Pieces received (lifetime)',       short: 'Received' },
    { value: 'sold',         label: 'Pieces sold (lifetime)',           short: 'Sold' },
    { value: 'in_stock',     label: 'Pieces in stock (today)',          short: 'In stock' },
    { value: 'stuck',        label: '% stuck (in stock vs received)',   short: '% stuck' },
    { value: 'dead',         label: '% dead stock (365+ days)',         short: '% dead' },
    { value: 'stockvalue',   label: 'Stuck capital (₹)',                short: 'Stuck ₹' },
    { value: 'revenue',      label: 'Lifetime revenue',                 short: 'Revenue' },
    { value: 'window',       label: 'Revenue in window',                short: 'Window ₹' },
    { value: 'relationship', label: 'Relationship age',                 short: 'Saath' },
];

/* Status pill — reuses sales-status-pill for theme parity. */
const VerdictChip = ({ kind }) => {
    const m = VERDICT_META[kind] || VERDICT_META.amber;
    return (
        <span className={`sales-status-pill ${m.toneClass}`} title={m.advice}>
            <span className={`sales-status-dot ${m.toneClass}`} />
            {m.label}
        </span>
    );
};

/* Compact stacked aging bar — 5 segments proportional to bucket counts.
   Hover tooltip shows exact counts. Token-only colors. */
const AgingStack = ({ row }) => {
    const total = AGE_BUCKETS.reduce((s, b) => s + (row[b.key] || 0), 0);
    if (total === 0) {
        return <span style={{ color: 'var(--text-muted)' }}>No stock today</span>;
    }
    const tooltip = AGE_BUCKETS
        .map((b) => `${b.label} (${b.range}): ${row[b.key] || 0}`)
        .join('\n');
    return (
        <div title={tooltip}
             style={{
                display: 'flex', width: '100%', height: 12,
                borderRadius: 'var(--radius-xs)',
                overflow: 'hidden',
                background: 'var(--color-canvas-very-subtle)',
                border: '1px solid var(--border)',
            }}>
            {AGE_BUCKETS.map((b) => {
                const v = row[b.key] || 0;
                if (v === 0) return null;
                const pct = (v / total) * 100;
                return (
                    <div key={b.key} style={{
                        width: `${pct}%`,
                        background: b.color,
                        transition: 'width 200ms var(--ease-ios)',
                    }} />
                );
            })}
        </div>
    );
};

/* Bucket legend chips — render in card body alongside the stack. */
const AgingLegend = ({ row }) => (
    <div style={{
        display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)',
        marginTop: 'var(--space-2)',
    }}>
        {AGE_BUCKETS.map((b) => {
            const v = row[b.key] || 0;
            return (
                <span key={b.key} style={{
                    display: 'inline-flex', alignItems: 'center', gap: 6,
                    padding: '4px 8px', borderRadius: 'var(--radius-xs)',
                    background: 'var(--color-canvas-very-subtle)',
                    border: '1px solid var(--border)',
                    fontSize: 'var(--fs-label)',
                }}>
                    <span style={{
                        width: 8, height: 8, borderRadius: '50%',
                        background: b.color, display: 'inline-block',
                    }} />
                    <span style={{ color: 'var(--text-muted)' }}>{b.label}</span>
                    <strong>{fmtN(v)}</strong>
                </span>
            );
        })}
    </div>
);

/* Sort popover — short label on the trigger keeps the toolbar single-row;
   full descriptive label still appears inside the popover chips. */
/* Verdict + Category multi-select option lists — kept outside the
   unified popover so other helpers (active-filter chips in result-meta,
   CSV labels, etc.) can reuse them. */
const VERDICT_OPTIONS = [
    { value: 'green', label: 'Fast' },
    { value: 'amber', label: 'OK'   },
    { value: 'red',   label: 'Slow' },
];

const CATEGORY_OPTIONS = [
    { value: 'diamond-jewellery', label: 'Diamond Jewellery' },
    { value: 'gold-plain',        label: 'Gold Plain' },
    { value: 'pjws',              label: 'PJWS' },
    { value: 'others',            label: 'Others' },
];

/* Unified filters + sort popover — three sections in one trigger button.
   Compresses what used to be 3 separate popovers into a single toolbar
   item, so the toolbar fits on one row at typical desktop widths. */
const VendorFiltersPopover = ({
    verdicts, onVerdictsChange,
    categories, onCategoriesChange,
    sort, onSortChange,
}) => {
    const sortLabel = SORT_OPTIONS.find((o) => o.value === sort)?.short || 'Turn %';

    /* Badge count: 1 per active multi-select filter + always count sort as
       implicitly "set" (it's a required choice, not a filter on/off). */
    const activeFilters =
        (verdicts.length > 0 && verdicts.length < VERDICT_OPTIONS.length ? 1 : 0) +
        (categories.length > 0 && categories.length < CATEGORY_OPTIONS.length ? 1 : 0);

    const triggerLabel = activeFilters > 0
        ? `Filters · Sort: ${sortLabel}`
        : `Sort: ${sortLabel}`;

    return (
        <EntityFilterPopover
            title="Filters & sort"
            triggerLabel={triggerLabel}
            sections={[
                {
                    key: 'verdict',
                    label: 'Verdict',
                    selected: verdicts,
                    options: VERDICT_OPTIONS,
                    onChange: onVerdictsChange,
                },
                {
                    key: 'category',
                    label: 'Main category',
                    selected: categories,
                    options: CATEGORY_OPTIONS,
                    onChange: onCategoriesChange,
                },
                {
                    key: 'sort',
                    label: 'Sort by',
                    selected: [sort],
                    options: SORT_OPTIONS,
                    onChange: (next) => {
                        const selected = next[next.length - 1];
                        if (selected) onSortChange(selected);
                    },
                },
            ]}
        />
    );
};

/* One vendor row, collapsed → summary; expanded → details + aging visualization.
   Prefer server-provided verdict (single source of truth) but fall back to
   client compute so the card still works in any race condition. */
const VendorCard = ({ row, isOpen, onToggle }) => {
    const v = row.verdict || verdictOf(row);
    const meta = VERDICT_META[v];

    const headline = `${fmtN(row.received)} received · ${fmtN(row.soldLifetime)} sold · ${fmtN(row.inStock)} in stock`;
    const eyebrow = `${row.monthsRel} mo${row.firstArrival ? ` · since ${String(row.firstArrival).slice(0, 7)}` : ''}`;

    /* Stocky details list inside the expanded card body.
       First block = headline numbers (same as collapsed subtitle, but explicit
       per-row so they're scannable and copyable). Second block = computed
       metrics. Third block = money. */
    const details = [
        /* Headline numbers — duplicated from the subtitle for clarity when expanded. */
        { label: 'Received (lifetime)',      value: fmtN(row.received) },
        { label: 'Sold (lifetime)',          value: fmtN(row.soldLifetime) },
        { label: 'In stock (today)',         value: fmtN(row.inStock) },
        { label: 'Relationship (months)',    value: fmtN(row.monthsRel) },
        /* Computed performance metrics. */
        { label: 'Sell-through %',           value: fmtPct(row.sellThroughPct) },
        { label: "Turn % / month (Sir's)",   value: `${(row.turnPctPerMonth || 0).toFixed(2)} %` },
        { label: 'Rotation days (sold avg)', value: row.avgRotationDays > 0 ? `${row.avgRotationDays} d` : '—' },
        { label: 'Avg age — current stock',  value: row.inStock > 0 ? `${row.avgAgeToday} d` : '—' },
        { label: 'Dead %  (365+ days)',      value: row.inStock > 0 ? fmtPct(row.deadStockPct) : '—' },
        /* Money. */
        { label: 'Stuck capital',            value: row.stockValue > 0 ? <span title={fullRs(row.stockValue)}>{compactRs(row.stockValue)}</span> : '—' },
        { label: 'Lifetime revenue',         value: row.valueLifetime > 0 ? <span title={fullRs(row.valueLifetime)}>{compactRs(row.valueLifetime)}</span> : '—' },
        { label: 'Revenue in window',        value: row.valueWindow > 0
                                                    ? <span title={fullRs(row.valueWindow)}>{compactRs(row.valueWindow)} <small style={{ color: 'var(--text-muted)' }}>({fmtN(row.soldWindow)} pcs)</small></span>
                                                    : '—' },
    ];

    return (
        <EntityCard
            id={`vendor-${row.vendor}`}
            className="vendor-turn-card"
            tone={meta.tone}
            isOpen={isOpen}
            onToggle={onToggle}
            eyebrow={eyebrow}
            title={row.vendor}
            subtitle={headline}
            status={<VerdictChip kind={v} />}
            details={details}
            actions={(
                <div>
                    <div style={{
                        fontSize: 'var(--fs-label)',
                        color: 'var(--text-muted)',
                        marginBottom: 'var(--space-1)',
                        display: 'flex', justifyContent: 'space-between',
                    }}>
                        <span>Stock aging breakdown ({fmtN(row.inStock)} pieces today)</span>
                        <span>{meta.advice}</span>
                    </div>
                    <AgingStack row={row} />
                    <AgingLegend row={row} />
                </div>
            )}
        />
    );
};

export const VendorTurnDashboard = () => {
    usePageHeaderSet({
        label: 'Sales',
        title: 'Vendor Turn',
    });

    const { user } = useAuth();
    const allowExport = canExportStock(user);

    const [from, setFrom]             = useState(currentMonthStartYMD());
    const [to, setTo]                 = useState(todayYMD());
    const [q, setQ]                   = useState('');
    const [dQ, setDQ]                 = useState('');
    const [minPieces, setMinPieces]   = useState(50);
    const [sortBy, setSortBy]         = useState('turn');
    /* Verdict filter — empty array = no filter. */
    const [selectedVerdicts, setSelectedVerdicts] = useState([]);
    /* Main-category filter — empty array = no filter (Overall). */
    const [selectedCategories, setSelectedCategories] = useState([]);
    const [page, setPage]             = useState(1);
    const [perPage, setPerPage]       = useState(PAGE_SIZE);

    const [data, setData]             = useState(null);
    const [busy, setBusy]             = useState(false);
    const [busyExport, setBusyExport] = useState(false);
    const [openCards, setOpenCards]   = useState(() => new Set());

    /* Debounce search to avoid a roundtrip per keystroke. */
    useEffect(() => {
        const t = setTimeout(() => setDQ(q.trim()), 250);
        return () => clearTimeout(t);
    }, [q]);

    const load = async (nextPage = page) => {
        setBusy(true);
        try {
            const r = await salesApi.vendorTurn({
                from, to, page: nextPage, perPage,
                q: dQ, sortBy, minPieces,
                verdicts: selectedVerdicts,
                mainCategories: selectedCategories,
            });
            setData(r);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load vendor turn data.'));
        } finally { setBusy(false); }
    };

    useEffect(() => { setPage(1); load(1); /* eslint-disable-line */ },
        [from, to, dQ, minPieces, sortBy, perPage, selectedVerdicts, selectedCategories]);
    useEffect(() => { if (page > 1) load(page); /* eslint-disable-line */ }, [page]);

    /* Live refresh on tab focus / visibility — pulls the latest sales sync
       so today's sold pieces flip the rotation numbers without manual
       Reload. Also re-fires every 60s while the tab is foregrounded. */
    useAutoRefresh(() => load(page));
    useEffect(() => {
        const id = setInterval(() => {
            if (document.visibilityState === 'visible') load(page);
        }, 60_000);
        return () => clearInterval(id);
        /* eslint-disable-next-line react-hooks/exhaustive-deps */
    }, [page, from, to, dQ, minPieces, sortBy, selectedVerdicts, selectedCategories]);

    const handlePage = (nextPage) => { setPage(nextPage); load(nextPage); };

    const toggleCard = (id) => {
        setOpenCards((current) => {
            const next = new Set(current);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    /* Multi-sheet Excel download — Overall + Diamond + Gold-plain + PJWS +
       Others. The "Overall" sheet honours the active category filter; the
       four per-category sheets are always populated. Server builds the
       workbook so the browser never has to page through thousands of rows. */
    const exportXlsx = async () => {
        if (!allowExport) return;
        setBusyExport(true);
        try {
            const blob = await salesApi.vendorTurnExportXlsx({
                from, to, q: dQ, sortBy, minPieces,
                verdicts: selectedVerdicts,
                mainCategories: selectedCategories,
            });
            if (!blob || (typeof blob.size === 'number' && blob.size === 0)) {
                toast.error('Nothing to export.');
                return;
            }
            /* Trigger browser download from the Blob. Anchor+click is the
               broadly-supported pattern (works in Safari, Edge, Chrome). */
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
    const loadingFirstPage = !data && busy;
    const rows = data?.rows || [];
    const ready = !!data;

    return (
        <div className="page sales-page">

            {/* Compact controls row — bare container (no .panel class) so the
                global 26px panel padding doesn't fight us. Token-based glass. */}
            <section className="rise d1" style={{
                margin: '0 0 var(--space-2) 0',
                padding: 'var(--space-2) var(--space-3)',
                background: 'var(--glass-fill)',
                border: '1px solid var(--glass-border)',
                borderRadius: 'var(--radius-md)',
                backdropFilter: 'blur(20px) saturate(170%)',
                WebkitBackdropFilter: 'blur(20px) saturate(170%)',
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                gap: 'var(--space-2)',
                alignItems: 'center',
            }}>
                <SalesDateField label="Window from" value={from} onChange={setFrom} />
                <SalesDateField label="Window to"   value={to}   onChange={setTo} />

                {/* Min Pieces — manually styled as a date-field sibling so the
                    label (uppercase, with icon) matches the date pickers. */}
                <label className="date-field" title="Hides low-volume vendors below this threshold (noise filter)">
                    <span><IconBox size={11}/> &nbsp;Min lifetime pieces</span>
                    <input
                        type="number"
                        min="0" step="10"
                        value={minPieces}
                        onChange={(e) => setMinPieces(Math.max(0, Number(e.target.value) || 0))}
                        style={{
                            padding: 'var(--space-2) var(--space-3)',
                            border: 'var(--app-border-width) solid var(--border)',
                            borderRadius: 'var(--radius-xs)',
                            background: 'var(--surface)',
                            fontSize: 'var(--fs-body)',
                            fontFamily: 'inherit',
                            fontWeight: 'var(--font-weight-control)',
                            width: '100%',
                            boxSizing: 'border-box',
                            color: 'var(--text)',
                        }}
                    />
                </label>
            </section>

            {/* KPI strip — counts use compact notation (k / L / Cr) so the
                numbers stay readable. Full value on hover via title=. */}
            <section className="kpi-grid rise d2" style={{ marginBottom: 'var(--section-gap)' }}>
                <article className="kpi-card">
                    <div className="label">Vendors</div>
                    <div className="value" title={fullN(s.vendorCount)}>{fmtN(s.vendorCount)}</div>
                    <p className="hint">Filtered ({fmtN(data?.minPieces ?? minPieces)}+ pieces).</p>
                    <span className="sales-kpi-icon" aria-hidden><IconReports /></span>
                </article>
                <article className="kpi-card">
                    <div className="label">Received (lifetime)</div>
                    <div className="value" title={fullN(s.totalReceived)}>{compactN(s.totalReceived)}</div>
                    <p className="hint">Sold + currently in stock.</p>
                    <span className="sales-kpi-icon" aria-hidden><IconBox /></span>
                </article>
                <article className="kpi-card" style={{ borderTop: 'var(--app-border-width) solid var(--success)' }}>
                    <div className="label">Sold (lifetime)</div>
                    <div className="value" title={fullN(s.totalSold)}>{compactN(s.totalSold)}</div>
                    <p className="hint">Revenue <strong title={fullRs(s.totalRevenue)}>{compactRs(s.totalRevenue)}</strong>.</p>
                    <span className="sales-kpi-icon" aria-hidden><IconLayers /></span>
                </article>
                <article className="kpi-card" style={{ borderTop: 'var(--app-border-width) solid var(--gold)' }}>
                    <div className="label">Current stock</div>
                    <div className="value" title={fullN(s.totalInStock)}>{compactN(s.totalInStock)}</div>
                    <p className="hint">Stuck capital <strong title={fullRs(s.totalStockValue)}>{compactRs(s.totalStockValue)}</strong>.</p>
                    <span className="sales-kpi-icon" aria-hidden><IconRing /></span>
                </article>
                <article className="kpi-card" style={{ borderTop: 'var(--app-border-width) solid var(--danger)' }}>
                    <div className="label">Dead stock (365+ days)</div>
                    <div className="value" title={fullN(s.totalDead)}>{compactN(s.totalDead)}</div>
                    <p className="hint">
                        {s.totalInStock > 0
                            ? `${((s.totalDead / s.totalInStock) * 100).toFixed(1)}% of stock`
                            : 'No stock loaded'}
                        {' · Clearance '}<strong title={fullN(s.totalClearance)}>{compactN(s.totalClearance)}</strong>
                        {', Push '}<strong title={fullN(s.totalPush)}>{compactN(s.totalPush)}</strong>
                    </p>
                    <span className="sales-kpi-icon" aria-hidden><IconShield /></span>
                </article>
                <article className="kpi-card">
                    <div className="label">Avg turn / month</div>
                    <div className="value">{(s.avgTurn || 0).toFixed(2)}<span style={{ fontSize: '0.5em', opacity: 0.6 }}> %</span></div>
                    <p className="hint">Sir's formula, vendors with 100+ pcs.</p>
                    <span className="sales-kpi-icon" aria-hidden><IconClock /></span>
                </article>
                <article className="kpi-card">
                    <div className="label">Avg rotation days</div>
                    <div className="value">{fmtN(s.avgRotation)}<span style={{ fontSize: '0.5em', opacity: 0.6 }}> d</span></div>
                    <p className="hint">Sold pieces, days-to-sell.</p>
                    <span className="sales-kpi-icon" aria-hidden><IconClock /></span>
                </article>

                {/* Verdict mix — proportional stacked bar with inline legend.
                    Much cleaner than 3 stacked pills, and shows the ratio
                    visually so sir can read it in one glance. */}
                <article className="kpi-card">
                    <div className="label">Verdict mix</div>
                    {(() => {
                        const g = s.countGreen || 0, a = s.countAmber || 0, r = s.countRed || 0;
                        const total = g + a + r;
                        const pct = (n) => total > 0 ? (n / total) * 100 : 0;
                        return (
                            <>
                                <div className="value" title={`Total ${fmtN(total)} vendors`}>
                                    {fmtN(total)}
                                    <span style={{ fontSize: '0.5em', opacity: 0.6 }}> vendors</span>
                                </div>
                                {/* Proportional stacked bar */}
                                {total > 0 && (
                                    <div title={`${g} Fast · ${a} OK · ${r} Slow`}
                                         style={{
                                            display: 'flex', width: '100%', height: 8,
                                            borderRadius: 'var(--radius-xs)',
                                            overflow: 'hidden',
                                            background: 'rgba(255,255,255,0.1)',
                                            margin: 'var(--space-2) 0 var(--space-1-5)',
                                         }}>
                                        {g > 0 && <div style={{ width: `${pct(g)}%`, background: 'var(--success)' }} />}
                                        {a > 0 && <div style={{ width: `${pct(a)}%`, background: 'var(--gold)' }} />}
                                        {r > 0 && <div style={{ width: `${pct(r)}%`, background: 'var(--danger)' }} />}
                                    </div>
                                )}
                                {/* Inline color-coded legend */}
                                <p className="hint" style={{
                                    display: 'flex', gap: 'var(--space-2)',
                                    flexWrap: 'wrap', marginTop: 0,
                                }}>
                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                        <span style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--success)' }} />
                                        <strong>{g}</strong> Fast
                                    </span>
                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                        <span style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--gold)' }} />
                                        <strong>{a}</strong> OK
                                    </span>
                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                        <span style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--danger)' }} />
                                        <strong>{r}</strong> Slow
                                    </span>
                                </p>
                            </>
                        );
                    })()}
                    <span className="sales-kpi-icon" aria-hidden><IconReports /></span>
                </article>
            </section>

            {/* Vendor scorecard panel */}
            <section className="rise d3 panel" style={{ marginBottom: 'var(--section-gap)' }}>
                <div className="panel-head">
                    <h3>Vendor scorecard</h3>
                </div>

                <EntityToolbar
                    search={(
                        <AppInput
                            value={q}
                            onChange={setQ}
                            placeholder="Search vendor..."
                            prefix={<IconSearch size={14} />}
                            aria-label="Search vendor"
                        />
                    )}
                    actions={(
                        <>
                            {/* One unified popover for Verdict + Category + Sort.
                                Primary action: Excel export. Secondary actions
                                (Guide, Reload) are icon-only to save row space. */}
                            <VendorFiltersPopover
                                verdicts={selectedVerdicts}
                                onVerdictsChange={setSelectedVerdicts}
                                categories={selectedCategories}
                                onCategoriesChange={setSelectedCategories}
                                sort={sortBy}
                                onSortChange={setSortBy}
                            />
                            <AppButton
                                variant="ghost"
                                size="sm"
                                icon={<IconInfo size={14} />}
                                onClick={() => {
                                    const opened = openCalculationGuide({
                                        summary: s, rows, from, to,
                                    });
                                    if (!opened) {
                                        toast.error('Pop-up blocked. Allow pop-ups for this site to view the guide.');
                                    }
                                }}
                                disabled={!data?.total}
                                title="Calculation Guide — printable explanation with your live data"
                                aria-label="Calculation Guide"
                            />
                            <AppButton
                                variant="ghost"
                                size="sm"
                                icon={<IconRotate size={14} />}
                                loading={busy}
                                onClick={() => load(page)}
                                title="Reload data"
                                aria-label="Reload"
                            />
                            {allowExport && (
                                <AppButton
                                    variant="primary"
                                    size="sm"
                                    icon={<IconDownload size={13} />}
                                    loading={busyExport}
                                    onClick={exportXlsx}
                                    disabled={!data?.total}
                                    title="Download Excel — multi-sheet workbook: Overall + Diamond Jewellery + Gold Plain + PJWS + Others"
                                >
                                    Download Excel
                                </AppButton>
                            )}
                        </>
                    )}
                />

                {ready && (
                    <div className="stock-result-meta" style={{ margin: 'var(--space-2) 0' }}>
                        <span><strong>{fmtN(data.total)}</strong> vendors</span>
                        {dQ && <span>matching &quot;{dQ}&quot;</span>}
                        {selectedVerdicts.length > 0 && selectedVerdicts.length < 3 && (
                            <span title="Click × to clear the verdict filter">
                                <strong>Verdict:</strong>
                                &nbsp;{selectedVerdicts.map((v) => VERDICT_META[v]?.label).join(' + ')}
                                <button type="button"
                                        onClick={() => setSelectedVerdicts([])}
                                        aria-label="Clear verdict filter"
                                        style={{
                                            background: 'transparent',
                                            border: 'none',
                                            color: 'var(--text-muted)',
                                            cursor: 'pointer',
                                            padding: '0 0 0 6px',
                                            marginLeft: 'var(--space-1)',
                                            fontSize: '14px',
                                            lineHeight: 1,
                                            fontFamily: 'inherit',
                                        }}>
                                    ×
                                </button>
                            </span>
                        )}
                        {selectedCategories.length > 0 && selectedCategories.length < CATEGORY_OPTIONS.length && (
                            <span title="Click × to clear the category filter">
                                <strong>Category:</strong>
                                &nbsp;{selectedCategories
                                    .map((c) => CATEGORY_OPTIONS.find((o) => o.value === c)?.label)
                                    .filter(Boolean)
                                    .join(' + ')}
                                <button type="button"
                                        onClick={() => setSelectedCategories([])}
                                        aria-label="Clear category filter"
                                        style={{
                                            background: 'transparent',
                                            border: 'none',
                                            color: 'var(--text-muted)',
                                            cursor: 'pointer',
                                            padding: '0 0 0 6px',
                                            marginLeft: 'var(--space-1)',
                                            fontSize: '14px',
                                            lineHeight: 1,
                                            fontFamily: 'inherit',
                                        }}>
                                    ×
                                </button>
                            </span>
                        )}
                        <span>Showing {fmtN(rows.length)} on this page</span>
                        {data?.refreshedAt && (() => {
                            const salesAgoSec = Math.max(0,
                                Math.round((Date.now() - new Date(data.refreshedAt).getTime()) / 1000));
                            const ago = (s) => {
                                if (s < 5)    return 'just now';
                                if (s < 60)   return `${s}s ago`;
                                if (s < 3600) return `${Math.floor(s / 60)}m ago`;
                                return `${Math.floor(s / 3600)}h ago`;
                            };
                            const stockDate = data.stockSnapshotDate
                                ? new Date(data.stockSnapshotDate)
                                : null;
                            const stockLabel = stockDate
                                ? stockDate.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })
                                : null;
                            return (
                                <>
                                    {/* Sales freshness chip. <i> dodges the
                                        `.stock-result-meta span` cascade that
                                        would otherwise pill-style the 6px dot. */}
                                    <span title={`Sales read straight from PostgreSQL on every page load.\nLast read: ${new Date(data.refreshedAt).toLocaleString('en-IN')}`}>
                                        <i aria-hidden style={{
                                            display: 'inline-block',
                                            width: 6, height: 6, minHeight: 0,
                                            padding: 0, margin: 0,
                                            background: 'var(--success)',
                                            border: 'none', borderRadius: '50%',
                                            marginRight: 6, verticalAlign: 'middle',
                                        }} />
                                        Sales: live · {ago(salesAgoSec)}
                                    </span>
                                    {/* Stock freshness chip — reflects the latest
                                        inventory.stock_snapshots snapshot_date. The
                                        upstream snapshot pipeline refreshes nightly. */}
                                    {stockLabel && (
                                        <span title={`Stock snapshot from inventory.stock_snapshots — refreshes nightly via its own pipeline.\nLatest snapshot date: ${stockDate.toLocaleString('en-IN')}`}>
                                            <i aria-hidden style={{
                                                display: 'inline-block',
                                                width: 6, height: 6, minHeight: 0,
                                                padding: 0, margin: 0,
                                                background: 'var(--gold, #c8a15a)',
                                                border: 'none', borderRadius: '50%',
                                                marginRight: 6, verticalAlign: 'middle',
                                            }} />
                                            Stock: snapshot {stockLabel}
                                        </span>
                                    )}
                                </>
                            );
                        })()}
                    </div>
                )}

                {loadingFirstPage && <EntitySkeletonList count={5} />}

                {!loadingFirstPage && ready && rows.length === 0 && (
                    <EntityEmptyState
                        title="No vendors match these filters"
                        hint="Try loosening the search or reducing min pieces."
                    />
                )}

                {!loadingFirstPage && ready && rows.length > 0 && (
                    <>
                        <div className={`entity-list ${busy ? 'is-busy' : ''}`}
                             role="list"
                             style={{
                                display: 'flex', flexDirection: 'column',
                                gap: 'var(--space-2)',
                             }}>
                            {rows.map((row) => {
                                const id = `vendor-${row.vendor}`;
                                return (
                                    <VendorCard
                                        key={id}
                                        row={row}
                                        isOpen={openCards.has(id)}
                                        onToggle={() => toggleCard(id)}
                                    />
                                );
                            })}
                        </div>

                        {data.total > 0 && (
                            <AppPagination
                                currentPage={data.page}
                                totalPages={data.pages}
                                totalItems={data.total}
                                pageSize={data.perPage}
                                onPageChange={handlePage}
                                onPageSizeChange={(val) => { setPage(1); setPerPage(val); }}
                            />
                        )}
                    </>
                )}
            </section>
        </div>
    );
};

export default VendorTurnDashboard;
