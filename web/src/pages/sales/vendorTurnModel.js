/* Vendor Turn — pure presentation helpers (no React, no network).

   Everything here READS the vendor-turn response; nothing recalculates it.
   The formula, the verdict thresholds and the API calls stay where they
   were (salesInsights.service.js `ruled` / `labelled` CTEs and
   salesApi.vendorTurn). What lives here is only how the page shows them:
   - the verdict buckets on top (All, Fast, OK, Slow, Dead), each with its
     vendor count and ₹ stuck at once, straight from the server's
     summary.buckets (computed without the verdict filter, so a tile never
     moves when a tile is selected);
   - the turn bar, relative to the best vendor on screen;
   - the "missing is never zero" labels. */
import { compactRs } from '../../utils/numberFormat.js';

/* A figure is KNOWN only when the API reported a finite number. Missing is
   never zero (AGENTS rule 28): an absent figure renders "Not reported",
   while a measured 0 still renders 0 / ₹0. */
export const known = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));

export const NOT_REPORTED = 'Not reported';

/* The page's four verdicts, in the server's own words (the Excel export and
   the calculation guide use the same labels). They are disjoint (owner
   decision 24-Sep-2026): Dead is the Slow verdict whose existing
   dead-stock trigger (≥ 25% of today's stock 365+ days old) fired — no new
   rule or threshold — and Slow is every other Slow vendor. */
export const VERDICT_KEYS = Object.freeze(['green', 'amber', 'red', 'dead']);

export const VERDICT_META = Object.freeze({
  green: {
    label: 'Fast', tone: 'success', advice: 'Maintain or expand orders',
    rule: 'Turn ≥ 3%/month and measured rotation ≤ 90 days'
  },
  amber: {
    label: 'OK', tone: 'warning', advice: 'Hold — review category mix',
    rule: 'Between the Fast and Slow thresholds'
  },
  red: {
    label: 'Slow', tone: 'danger', advice: 'Reduce orders or liquidate stock',
    rule: 'Turn < 1.5%/month or rotation > 270 days, with dead stock under 25%'
  },
  /* Neutral: the same ink the stock-age ramp gives its Dead (365d+) band. */
  dead: {
    label: 'Dead', tone: 'neutral', advice: 'Reduce orders or liquidate stock',
    rule: "Slow because 25% or more of today's stock is 365+ days old"
  }
});

/* Verdict — server row.verdict is the source of truth (SQL `labelled`
   CTE). This fallback mirrors the same thresholds for any race where a
   row arrives unlabelled: green = turn ≥ 3 AND measured rotation ≤ 90d;
   Slow = turn < 1.5 OR rotation > 270d OR dead ≥ 25%, and a Slow vendor
   whose dead share is ≥ 25% is Dead. Like the SQL, an unreported ratio is
   read as 0 here, so a vendor keeps the verdict it always had. */
export const verdictOf = (r) => {
  if (r.verdict) return r.verdict;
  const rot = r.avgRotationDays;
  const turn = known(r.turnPctPerMonth) ? Number(r.turnPctPerMonth) : 0;
  const dead = known(r.deadStockPct) ? Number(r.deadStockPct) : 0;
  const measured = known(rot) && (Number(rot) > 0 || r.soldLifetime > 0);
  if (turn >= 3 && measured && rot <= 90) return 'green';
  if (measured && rot > 270 || turn < 1.5 || dead >= 25) return dead >= 25 ? 'dead' : 'red';
  return 'amber';
};

/* Rotation: null = no usable age data (post-fix API) · 0 with sold>0 =
   genuine same-day seller · 0 with sold=0 = legacy no-data sentinel
   (pre-deploy API). Render "Not reported" only for true no-data. */
export const rotationLabel = (r) => {
  const rot = r.avgRotationDays;
  if (!known(rot)) return NOT_REPORTED;
  if (Number(rot) === 0 && !(r.soldLifetime > 0)) return NOT_REPORTED;
  return `${Number(rot).toLocaleString('en-IN')} d`;
};

/* A reported rupee figure renders as itself — a real ₹0 stays ₹0 and a
   net-negative figure (returns above sales) keeps its sign. Only a figure
   the API did not report reads "Not reported". */
export const moneyLabel = (v) => known(v) ? compactRs(v) : NOT_REPORTED;

/* Which verdict question a request asks: 'all' for no verdict filter (the
   server treats all four the same way), the one key for a single verdict,
   and null for a mix, which is neither. */
export const verdictScope = (verdicts = []) => {
  const list = [...new Set((verdicts || []).filter((v) => VERDICT_KEYS.includes(v)))];
  if (list.length === 0 || list.length === VERDICT_KEYS.length) return 'all';
  return list.length === 1 ? list[0] : null;
};

/* Bucket click: a bucket shows only its vendors; clicking it again (or
   All) shows every vendor again. A bucket already chosen inside a
   multi-verdict filter is dropped from it. */
export const toggleBucket = (selected = [], key) => {
  if (key === 'all') return [];
  if (selected.includes(key)) return selected.filter((v) => v !== key);
  return [key];
};

/* Everything the buckets depend on, except the verdict and the page. The
   server computes them without the verdict filter, so a verdict change
   keeps the same buckets and only another filter forgets them. */
export const bucketScopeKey = ({ from, to, q, minPieces, mainCategories, basis }) =>
  JSON.stringify([from, to, q || '', minPieces, [...(mainCategories || [])].sort(), basis]);

/* Keep the last buckets the server sent for these filters, so the tiles
   stay on screen while a bucket's own list loads. Buckets for other
   filters are never shown. */
export const rememberBuckets = (prev, scopeKey, buckets) => {
  if (!buckets || typeof buckets !== 'object') return prev;
  if (prev && prev.key === scopeKey && prev.buckets === buckets) return prev;
  return { key: scopeKey, buckets };
};

export const BUCKET_KEYS = Object.freeze(['all', ...VERDICT_KEYS]);

/* The count and ₹ stuck each bucket shows, for the current filters only.
   A bucket the server has not answered for these filters gets null (shown
   as loading / no data, never 0). stuck is the plain sum of the vendors
   whose stock value is known; known says how many of count that is. */
export const bucketFigures = (memo, scopeKey) => {
  const own = memo && memo.key === scopeKey ? memo.buckets : null;
  const figure = (value) => known(value) ? Number(value) : null;
  return Object.fromEntries(BUCKET_KEYS.map((key) => {
    const bucket = own?.[key] || null;
    return [key, {
      count: figure(bucket?.count),
      stuck: figure(bucket?.stuckRs),
      known: figure(bucket?.stuckKnown)
    }];
  }));
};

/* "n of m vendors" when a ₹ total covers only some of a group's vendors —
   a total is the plain sum of what is known and never passes for complete.
   null when it covers all of them (or there is nothing to cover). */
export const coverageLabel = (knownCount, count) => {
  if (!known(knownCount) || !known(count)) return null;
  const n = Number(knownCount);
  const m = Number(count);
  if (!(m > 0) || n >= m || n <= 0) return null;
  return `${n.toLocaleString('en-IN')} of ${m.toLocaleString('en-IN')} vendors`;
};

/* The ₹ line a bucket shows under its count. null while the count itself
   is unknown; "₹ Not reported" when no member reported a stock value (short
   enough to stay on one line in the narrowest tile); the known sum plus its
   coverage when only some did. */
export const stuckCaption = ({ count, stuck, known: knownCount } = {}) => {
  if (!known(count)) return null;
  if (!known(stuck)) return { text: `₹ ${NOT_REPORTED}`, missing: true, coverage: null };
  return { text: `${compactRs(stuck)} stuck`, missing: false, coverage: coverageLabel(knownCount, count) };
};

/* Turn bar length, 0…1, relative to the best vendor on screen. A vendor
   with no reported turn gets null (no bar at all, not an empty one). */
export const turnShares = (rows = [], pick) => {
  const values = rows.map((row) => known(pick(row)) ? Number(pick(row)) : null);
  const best = values.reduce((max, v) => v !== null && v > max ? v : max, 0);
  return values.map((v) => {
    if (v === null) return null;
    if (!(best > 0)) return 0;
    return Math.max(0, Math.min(1, v / best));
  });
};

/* VT-01 (restored 25-Sep-2026): the totals for the vendors in view - what the
   old KPI row carried beside the verdict counts - received and sold lifetime,
   stock today with its dead (365+ days) and clearance (270–364 days) pieces,
   and the average turn over the vendors with 100+ pieces. They are the
   server's own plain sums (summary.*), following every filter, the verdict
   included, so they describe exactly the vendors the list holds. In weight
   mode received / sold / in stock / dead are the weights; clearance has no
   weight figure, so it stays in pieces and says so. Nothing is recalculated;
   a figure the server did not send reads "Not reported", never 0, and with
   no summary (loading) or no vendor in view there is no line at all. */
const countText = (v) => (known(v) ? Number(v).toLocaleString('en-IN') : NOT_REPORTED);
const weightText = (v, unit) => {
  if (!known(v) || !unit) return NOT_REPORTED;
  const digits = unit === 'ct' ? 2 : 1;
  return `${Number(v).toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${unit}`;
};
const pieceText = (v) => (known(v) ? `${countText(v)} pcs` : NOT_REPORTED);
const turnText = (v) => (known(v) ? `${Number(v).toFixed(2)}%/mo` : NOT_REPORTED);

export const networkTotals = (summary, { weightOn = false, weightUnit = null } = {}) => {
  if (!summary || !known(summary.vendorCount) || !(Number(summary.vendorCount) > 0)) return null;
  const vendors = Number(summary.vendorCount);
  const byWeight = Boolean(weightOn && weightUnit);
  const amount = (pieces, weight) => (byWeight ? weightText(weight, weightUnit) : pieceText(pieces));
  return {
    heading: `Totals for the ${vendors.toLocaleString('en-IN')} ${vendors === 1 ? 'vendor' : 'vendors'} in view${byWeight ? `, by ${weightUnit}` : ''}`,
    items: [
      { key: 'received', value: amount(summary.totalReceived, summary.totalWtReceived), label: 'received' },
      { key: 'sold', value: amount(summary.totalSold, summary.totalWtSold), label: 'sold lifetime' },
      { key: 'stock', value: amount(summary.totalInStock, summary.totalWtInStock), label: 'in stock today' },
      { key: 'dead', value: amount(summary.totalDead, summary.totalWtDead), label: 'dead (365+ days)' },
      { key: 'clearance', value: pieceText(summary.totalClearance), label: 'in clearance (270–364 days)' },
      {
        key: 'turn',
        value: turnText(byWeight ? summary.avgWtTurn : summary.avgTurn),
        label: `avg turn${byWeight ? ` by ${weightUnit}` : ''} (vendors with 100+ pcs)`
      }
    ]
  };
};
