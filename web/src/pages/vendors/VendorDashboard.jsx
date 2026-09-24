import { PageHeader, Section, Surface } from "../../anvatrix/Chrome.jsx";
import { Banner, EmptyState, RecordList, Stat } from "../../anvatrix/Data.jsx";
/* ───────────────────────────────────────────────────────────────────────
Vendor Dashboard — vendor-side workspace landing.
.vnx redesign: shared KpiCard strip (catalog / approved / drafts /
pending / rejected / orders / activity) with SSE pulse, insight cards
for the clear next steps, status-mix section (locked status tones)
and a recent-activity section. Owner decision OQ-18: sections load
independently. The toolbar renders at once, each KpiCard shows its own
skeleton (KpiCard loading) until its query answers, and each section
carries its own loading, error and empty state; there is no page loader.
Every figure is its own query and stays NULL until that query succeeds.
A failed read renders "Not available" and an error with Retry — never 0, never "No
rejections recently", never a silently empty activity feed (AGENTS
rule 28: missing is not zero).
─────────────────────────────────────────────────────────────────── */


import { useEffect, useMemo, useState } from 'react';
import { Button } from '../../anvatrix/Button.jsx';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { useAuth } from '../../context/AuthContext.jsx';
import { vendorProductApi } from '../../api/vendorProduct.api.js';
import { vendorOrderApi } from '../../api/vendorOrder.api.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';



import {
  IconArrowR,
  IconBox,
  IconCheck,
  IconClock,
  IconLayers,
  IconPlus,
  IconRefresh,
  IconReports,
  IconShield } from
'../../components/ui/Icons.jsx';
import { useRealTimeEvents } from '../../realtime/useRealTimeEvents.js';
import { compactN, fullN } from '../../utils/numberFormat.js';



/* Approval workflow — vendors Submit → staff Approve. We surface all
   four pipeline states (draft / submitted / approved / rejected) and
   keep `ordered` so the totals stay accurate. */
const PRODUCT_STATUS_KEYS = ['draft', 'submitted', 'approved', 'rejected', 'ordered'];

const EMPTY_PRODUCT_COUNTS = {
  total: 0,
  draft: 0,
  submitted: 0,
  approved: 0,
  rejected: 0,
  ordered: 0
};

const EMPTY_ORDER_STATS = {
  counts: {
    draft_cart: 0,
    sent_to_vendor: 0,
    confirmed_by_vendor: 0,
    rejected_by_vendor: 0,
    cancelled_by_manager: 0,
    completed: 0
  },
  total: 0
};

/* Status segments for the stacked mix bar. The tones are class modifiers on
   semantic tokens (draft faint · submitted info · approved success ·
   rejected danger · ordered accent) so the bar, the legend and the rest of
   the app move together. */
const STATUS_SEGMENTS = [
{ key: 'draft', label: 'Draft' },
{ key: 'submitted', label: 'Submitted' },
{ key: 'approved', label: 'Approved' },
{ key: 'rejected', label: 'Rejected' },
{ key: 'ordered', label: 'Ordered' }];


const normalizeOrderStats = (value) => ({
  ...EMPTY_ORDER_STATS,
  ...(value || {}),
  counts: {
    ...EMPTY_ORDER_STATS.counts,
    ...(value && value.counts || {})
  }
});

const countTitle = (value) => fullN(value || 0);
const countText = (value) => compactN(value || 0, 1);

/* A figure that has not loaded is "Not available", never 0. */
const NOT_AVAILABLE = 'Not available';
const kpiValue = (value) => value == null ? NOT_AVAILABLE : countText(value);
const kpiTitle = (value) => value == null ? NOT_AVAILABLE : countTitle(value);

/* One call → all status counts. listMine returns `counts` with every key
   we care about. We don't bother with a separate `total` query — the
   pagination total covers the "Catalog" tile. */
const getProductCounts = async () => {
  const res = await vendorProductApi.listMine({ perPage: 1 });
  const counts = res?.counts || {};
  const next = { ...EMPTY_PRODUCT_COUNTS };
  PRODUCT_STATUS_KEYS.forEach((key) => {
    next[key] = Number(counts[key] || 0);
  });
  /* `total` from pagination excludes the hidden statuses (ordered /
     cancelled) by the same `WHERE status IN (...)` clause the API uses
     for the default vendor list. Keep that for the "Catalog" tile. */
  next.total = Number(res?.pagination?.total || 0);
  return next;
};

/* The last 8 rejections, for the reasons shown on the dashboard. Errors are
   NOT swallowed: the caller renders "Reasons unavailable" instead of
   claiming there is nothing to fix. */
const REJECTED_SAMPLE = 8;
const getRejectedSample = async () => {
  const res = await vendorProductApi.listMine({ status: 'rejected', perPage: REJECTED_SAMPLE });
  return Array.isArray(res?.data) ? res.data : [];
};

/* The most recent products (any status), for the tiny activity feed. The
   sample is a ceiling, and the tile says so. */
const ACTIVITY_SAMPLE = 12;
const getRecentActivity = async () => {
  const res = await vendorProductApi.listMine({ perPage: ACTIVITY_SAMPLE });
  return Array.isArray(res?.data) ? res.data : [];
};

const ACTIVITY_LABEL = {
  draft: 'saved as draft',
  submitted: 'submitted for review',
  approved: 'was approved',
  rejected: 'was rejected',
  ordered: 'received an order'
};

const fmtRelative = (iso) => {
  if (!iso) return '';
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return '';
  const diff = Math.max(0, Date.now() - then);
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day}d ago`;
  return new Date(then).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' });
};

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

/* Count rows updated within the trailing 7-day window. The input is the
   12-row sample, so the result is capped at 12 — the tile renders "12+"
   when every sampled row is inside the window rather than claiming the
   catalog saw exactly 12 updates. */
const countRecentActivity = (rows) => {
  if (!Array.isArray(rows)) return 0;
  const cutoff = Date.now() - SEVEN_DAYS_MS;
  return rows.reduce((acc, r) => {
    const ts = new Date(r.updated_at || r.created_at || 0).getTime();
    return Number.isFinite(ts) && ts >= cutoff ? acc + 1 : acc;
  }, 0);
};

/* Proportion fills for the product status mix (semantic tokens only). */
const MIX_FILL = {
  draft: { className: 'ax-meter-fill', background: 'var(--ink-subtle)' },
  submitted: { className: 'ax-meter-fill', background: 'var(--brand-ink)' },
  approved: { className: 'ax-meter-fill ax-meter-fill-success' },
  rejected: { className: 'ax-meter-fill ax-meter-fill-danger' },
  ordered: { className: 'ax-meter-fill', background: 'var(--ink-muted)' },
};

/* ─── Stacked status mix bar — locked tones, hover tooltip with exact
       counts. Anvatrix ax-meter-track + ax-list-meta (not a chart lib). ─── */
const StatusMixBar = ({ counts }) => {
  const segments = STATUS_SEGMENTS.map((s) => ({ ...s, value: Number(counts[s.key] || 0) }));
  const total = segments.reduce((acc, s) => acc + s.value, 0);
  if (total === 0) {
    return <EmptyState title="No products yet" />;
  }
  const tooltip = segments.map((s) => `${s.label}: ${s.value}`).join('\n');
  return (
    <div className="ax-card" title={tooltip}>
      <div
        className="ax-meter-track"
        role="img"
        aria-label={tooltip}
        style={{ display: 'flex', height: 'var(--space-3)' }}
      >
        {segments.map((s) => {
          if (s.value === 0) return null;
          const pct = s.value / total * 100;
          const fill = MIX_FILL[s.key] || MIX_FILL.draft;
          return (
            <span
              key={s.key}
              className={fill.className}
              style={{
                width: `${pct}%`,
                flex: 'none',
                borderRadius: 0,
                ...(fill.background ? { background: fill.background } : null),
              }}
              title={`${s.label}: ${s.value}`}
            />
          );
        })}
      </div>
      <StatusMixLegend counts={counts} />
    </div>
  );
};

const StatusMixLegend = ({ counts }) =>
  <div
    style={{
      display: 'flex',
      flexWrap: 'wrap',
      gap: 'var(--space-1-5) var(--space-3)',
      marginTop: 'var(--space-3)',
    }}
  >
    {STATUS_SEGMENTS.map((s) => {
      const v = Number(counts[s.key] || 0);
      const fill = MIX_FILL[s.key] || MIX_FILL.draft;
      return (
        <span
          key={s.key}
          className="ax-list-meta"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-1-5)' }}
        >
          <span
            aria-hidden
            style={{
              width: 'var(--space-2)',
              height: 'var(--space-2)',
              borderRadius: 'var(--radius-dot)',
              background: fill.background
                || (s.key === 'approved' ? 'var(--success)'
                  : s.key === 'rejected' ? 'var(--danger)'
                    : 'var(--brand-ink)'),
              flexShrink: 0,
            }}
          />
          {s.label}
          {' '}
          <strong style={{ color: 'var(--ink)', fontWeight: 600 }} title={countTitle(v)}>{countText(v)}</strong>
        </span>
      );
    })}
  </div>;


/* ─── Next-step CTA — Anvatrix ax-card + Button (not a page-level fork). ─── */
const renderInsight = ({ key, title, text, ctaLabel, onCta }) =>
    <article key={key} className="ax-enter ax-card">
        <div className="ax-card-head">
            <div>
                <h3 className="ax-card-title">{title}</h3>
                <p className="ax-card-sub">{text}</p>
            </div>
            <Button label={ctaLabel} variant="primary" size="sm" onClick={onCta} />
        </div>
    </article>;


export const VendorDashboard = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const firstName = useMemo(() => (user?.full_name || '').split(' ')[0] || 'Vendor', [user]);

  /* Pulse map: cardKey -> number that bumps on relevant live event to
     trigger a brief CSS keyframe. */
  const [pulseMap, setPulseMap] = useState({});

  /* Four independent reads (owner decision OQ-18: sections load and fail
     independently). Each keeps its own error so one dead endpoint cannot
     turn the rest of the dashboard into zeros. */
  const countsQ = useApiQuery(['vendors', 'product-counts'], getProductCounts);
  const statsQ = useApiQuery(['vendors', 'order-stats', { mine: true }], () => vendorOrderApi.statsMine());
  const rejectedQ = useApiQuery(['vendors', 'rejected-sample'], getRejectedSample);
  const activityQ = useApiQuery(['vendors', 'recent-activity'], getRecentActivity);
  const queries = [countsQ, statsQ, rejectedQ, activityQ];

  const counts = countsQ.data;
  const orderStats = statsQ.data ? normalizeOrderStats(statsQ.data) : null;
  const rejectedSample = rejectedQ.data;
  const recentActivity = activityQ.data;
  const busy = queries.some((q) => q.isFetching);
  /* ready = the two headline reads have settled either way. A failed read
     settles too, so the page renders "Not available" tiles under the error banner
     instead of holding the loader forever (RULEBOOK §5). */
  const ready = !countsQ.loading && !statsQ.loading;
  const loadError = queries.map((q) => q.error).find(Boolean) || '';

  /* loadDashboard() — kept as the name the SSE handler + Retry button use;
     refetches all four queries. */
  const loadDashboard = () => Promise.all(queries.map((q) => q.refetch()));

  /* Surface load failures the way the old loader did (toast on error). */
  useEffect(() => {if (loadError) toast.error(loadError);}, [loadError]);

  /* Live events — for the vendor's own products, refetch silently and
     pulse the most relevant card. */
  const myVendorId = user?.account_type === 'vendor' ? user?.id : null;
  useRealTimeEvents([
  'product.approved',
  'product.rejected',
  'product.submitted',
  'product.deleted_by_staff',
  'product.bulk.approved',
  'product.bulk.rejected',
  'product.bulk.submitted',
  'product.bulk.deleted'],
  (event) => {
    const p = event?.payload || {};
    const byV = p.by_vendor || {};
    const matchesMine =
    p.vendor_id != null && Number(p.vendor_id) === Number(myVendorId) ||
    myVendorId != null && Object.keys(byV).map(String).includes(String(myVendorId));
    if (!myVendorId || !matchesMine) return;

    loadDashboard();

    const pulseKey = event.type.includes('approved') ? 'approved' :
    event.type.includes('rejected') ? 'rejected' :
    event.type.includes('submitted') ? 'submitted' :
    'pending';
    setPulseMap((m) => ({ ...m, [pulseKey]: (m[pulseKey] || 0) + 1, activity: (m.activity || 0) + 1 }));
  });

  const orderCounts = orderStats?.counts || null;
  const newOrders = orderCounts ? Number(orderCounts.sent_to_vendor || 0) : null;
  const inProgressOrders = orderCounts ? Number(orderCounts.confirmed_by_vendor || 0) : null;
  const completedOrders = orderCounts ? Number(orderCounts.completed || 0) : null;
  const hasAnyData = counts && orderStats ?
  Number(counts.total || 0) + Number(orderStats.total || 0) > 0 :
  null;

  /* Activity KPI — updates inside the trailing 7-day window, counted from
     the 12-row sample. Saturation renders "12+", never a flat 12. */
  const activity7d = recentActivity ? countRecentActivity(recentActivity) : null;
  const activitySaturated = Boolean(
    recentActivity && recentActivity.length >= ACTIVITY_SAMPLE && activity7d === recentActivity.length
  );
  const activityValue = activity7d == null ?
  NOT_AVAILABLE :
  activitySaturated ? `${ACTIVITY_SAMPLE}+` : countText(activity7d);

  /* Auto-clear pulse keys after a moment so the highlight fades. */
  useEffect(() => {
    if (!Object.keys(pulseMap).length) return undefined;
    const t = setTimeout(() => setPulseMap({}), 1400);
    return () => clearTimeout(t);
  }, [pulseMap]);

  const pulsing = (key) => Boolean(pulseMap[key]);

  /* Top 2 rejection reasons — collapse the sample into reason frequency. */
  const topRejectionReasons = useMemo(() => {
    if (!rejectedSample?.length) return [];
    const freq = new Map();
    rejectedSample.forEach((r) => {
      const reason = (r.review_reason || r.status_reason || '').trim();
      if (!reason) return;
      freq.set(reason, (freq.get(reason) || 0) + 1);
    });
    return [...freq.entries()].
    sort((a, b) => b[1] - a[1]).
    slice(0, 2).
    map(([reason, n]) => ({ reason, n }));
  }, [rejectedSample]);

  /* Activity feed — combine recent timestamps + status into a tiny list. */
  const activityFeed = useMemo(() => {
    if (!recentActivity?.length) return [];
    return [...recentActivity].
    sort((a, b) => {
      const at = new Date(a.updated_at || a.created_at || 0).getTime();
      const bt = new Date(b.updated_at || b.created_at || 0).getTime();
      return bt - at;
    }).
    slice(0, 10).
    map((row) => ({
      id: row.id,
      name: row.name,
      tag: row.vendor_tag_id,
      status: row.status,
      action: ACTIVITY_LABEL[row.status] || 'updated',
      ts: row.updated_at || row.created_at
    }));
  }, [recentActivity]);

  const activityItems = useMemo(() => activityFeed.map((row) => ({
    id: row.id,
    title: row.name,
    meta: [row.action, row.tag].filter(Boolean).join(' · '),
    figure: <span title={row.ts || undefined}>{fmtRelative(row.ts)}</span>,
  })), [activityFeed]);

  /* The rejected tile's sub-line. A failed sample says so; it never reads
     as "nothing to fix". */
  const rejectedSub = rejectedQ.error ?
  'Reasons unavailable' :
  topRejectionReasons.length ?
  `Top reason (last ${REJECTED_SAMPLE} rejections): ${topRejectionReasons[0].n}× ${topRejectionReasons[0].reason}` :
  counts == null ?
  NOT_AVAILABLE :
  counts.rejected > 0 ?
  'Open My Products → Rejected to see reasons' :
  'Nothing rejected right now';

  /* Insight cards — show only when relevant. Each one drives the vendor
     toward a clear next action. Multiple may be active at once. */
  const insights = useMemo(() => {
    const list = [];
    if (!counts) return list;
    if (counts.draft > 0 && counts.submitted === 0) {
      list.push({
        key: 'drafts',
        tone: 'warning',
        Icon: IconReports,
        title: `${fullN(counts.draft)} draft${counts.draft === 1 ? '' : 's'} ready to submit`,
        text: 'Send them to inventory staff so they can be reviewed and added to the catalog.',
        ctaLabel: 'Review drafts',
        onCta: () => navigate('/vendor/products?tab=draft')
      });
    }
    if (counts.rejected > 0) {
      list.push({
        key: 'rejected',
        tone: 'danger',
        Icon: IconShield,
        title: `${fullN(counts.rejected)} product${counts.rejected === 1 ? '' : 's'} need${counts.rejected === 1 ? 's' : ''} fixing`,
        text: rejectedQ.error ?
        'Open the rejected list to see the staff feedback and resubmit.' :
        topRejectionReasons.length ?
        `Top reason: ${topRejectionReasons[0].reason}` :
        'Open the rejected list to see the staff feedback and resubmit.',
        ctaLabel: 'Fix rejections',
        onCta: () => navigate('/vendor/products?tab=rejected')
      });
    }
    if (newOrders > 0) {
      list.push({
        key: 'orders',
        tone: 'info',
        Icon: IconLayers,
        title: `${fullN(newOrders)} new order${newOrders === 1 ? '' : 's'} waiting`,
        text: 'Confirm them so the showroom team can plan the shipment.',
        ctaLabel: 'Open orders',
        onCta: () => navigate('/vendor/orders')
      });
    }
    return list;
  }, [counts, newOrders, rejectedQ.error, topRejectionReasons, navigate]);

  const pipelineTotal = counts ?
  counts.draft + counts.submitted + counts.approved + counts.rejected + counts.ordered :
  null;

  return (
    <Surface className="page vnx" themeControl={false}>
            <PageHeader
              title={`Welcome, ${firstName}`}
              subtitle="Track your uploaded products, review orders from showrooms, and respond to manager requests."
              primary={
                <Button label="Add Product" variant="primary" size="sm" onClick={() => navigate('/vendor/products')} />
              }
              secondary={
                <Button label="Retry" variant="ghost" size="sm" onClick={() => loadDashboard()} disabled={busy} />
              }
            />
            {loadError ? (
                <Banner
                    tone="danger"
                    title="Dashboard could not refresh"
                    body={loadError}
                    action={
                        <Button label="Retry" variant="secondary" size="sm" onClick={() => loadDashboard()} disabled={busy} />
                    }
                />
            ) : null}

            {/* No page loader (OQ-18): the layout renders at once and each
        figure and section shows its own skeleton until it arrives. */}
            <>
            {/* Live status — Anvatrix meta line; primary Add Product lives in PageHeader. */}
            <p className="ax-list-meta" role="status">
                Product and order overview — <strong>live</strong> via real-time events.
            </p>

            {/* KPI strip — shared KpiCard, SSE pulse via .vnx-pulse. */}
            <div className="ax-field-grid">
                <Stat


            label="Catalog total"



            caption={counts ?
            `${fullN(counts.approved)} live · ${fullN(counts.draft + counts.submitted + counts.rejected)} in pipeline` :
            NOT_AVAILABLE} value={countsQ.loading ? null : <span title={kpiTitle(counts?.total)}>{kpiValue(counts?.total)}</span>} missing={countsQ.loading ? "Loading" : null} />
          
                <Stat


            label="Approved (catalog-ready)"



            caption={counts ? 'Live in the company catalog for ordering' : NOT_AVAILABLE} value={countsQ.loading ? null : <span title={kpiTitle(counts?.approved)}>{kpiValue(counts?.approved)}</span>} missing={countsQ.loading ? "Loading" : null} />
          
          
                <Stat


            label="Drafts (private)"



            caption={counts ?
            counts.draft > 0 ? 'Submit when ready — staff will review' : 'No drafts waiting' :
            NOT_AVAILABLE} value={countsQ.loading ? null : <span title={kpiTitle(counts?.draft)}>{kpiValue(counts?.draft)}</span>} missing={countsQ.loading ? "Loading" : null} />
          
                <Stat


            label="Pending approval"



            caption={counts ?
            counts.submitted > 0 ? 'Inventory will review shortly' : 'Nothing queued' :
            NOT_AVAILABLE} value={countsQ.loading ? null : <span title={kpiTitle(counts?.submitted)}>{kpiValue(counts?.submitted)}</span>} missing={countsQ.loading ? "Loading" : null} />
          
          
                <Stat


            label="Rejected — needs fixing"



            caption={rejectedSub} value={countsQ.loading ? null : <span title={kpiTitle(counts?.rejected)}>{kpiValue(counts?.rejected)}</span>} missing={countsQ.loading ? "Loading" : null} />
          
          
                <Stat


            label="New orders"



            caption={orderCounts ?
            `${fullN(inProgressOrders)} confirmed · ${fullN(completedOrders)} completed` :
            NOT_AVAILABLE} value={statsQ.loading ? null : <span title={kpiTitle(newOrders)}>{kpiValue(newOrders)}</span>} missing={statsQ.loading ? "Loading" : null} />
          
                <Stat


            label={`Updated in last 7 days (latest ${ACTIVITY_SAMPLE} shown)`}







            caption={activityQ.error ?
            'Recent updates unavailable' :
            `Counted from your ${ACTIVITY_SAMPLE} most recently changed products`} value={activityQ.loading ? null : <span title={activity7d == null ? NOT_AVAILABLE : activitySaturated ? `At least ${ACTIVITY_SAMPLE} — every product in the sample was updated this week` : countTitle(activity7d)}>{activityValue}</span>} missing={activityQ.loading ? "Loading" : null} />
          
          
            </div>

            {/* Insight CTAs — only when there's a clear next step. */}
            {ready && insights.map((ins) => renderInsight(ins))}

            {/* Product status mix — stacked bar in locked tones. */}
            <Section
          id="vnx-status-mix"
          title="Product Status Mix"
          sub={counts ? `${fullN(pipelineTotal)} products across the pipeline` : 'Pipeline count unavailable'}
          loading={countsQ.loading}
          error={countsQ.error}
          errorTitle="Product counts could not load"
          onRetry={() => countsQ.refetch()}
          retrying={countsQ.isFetching}
          backgroundError={countsQ.backgroundError}
          updatedAt={countsQ.updatedAt}>
          
                {counts ? <StatusMixBar counts={counts} /> : null}
            </Section>

            {/* Activity feed — derived from listMine sorted by updated_at. A
          failed read shows the error and a Retry, not an absent card. */}
            <Section
          id="vnx-recent-activity"
          title="Recent Product Activity"
          sub={`latest ${ACTIVITY_SAMPLE} changes across your catalog`}
          loading={activityQ.loading}
          error={activityQ.error}
          errorTitle="Recent activity could not load"
          onRetry={() => activityQ.refetch()}
          retrying={activityQ.isFetching}
          backgroundError={activityQ.backgroundError}
          updatedAt={activityQ.updatedAt}
          empty={Boolean(recentActivity && activityFeed.length === 0)}
          emptyTitle="No product activity yet"
          emptyMessage="Changes to your products will show here."
          right={<Button label="Open My Products" variant="ghost"


          size="sm"

          onClick={() => navigate('/vendor/products')} />



          }>
          
                {activityFeed.length > 0 ? <RecordList items={activityItems} /> : null}
            </Section>

            {!busy && !loadError && hasAnyData === false &&
        <EmptyState
          title="No vendor activity yet"
          body="Add your first product to start building the showroom catalog."
          action={
            <Button label="Add Product" variant="secondary" size="sm" onClick={() => navigate('/vendor/products')} />
          }
        />
        }
            </>
        </Surface>);

};

export default VendorDashboard;