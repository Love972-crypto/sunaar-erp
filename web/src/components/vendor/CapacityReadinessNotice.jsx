import { Banner } from '../../anvatrix/Data.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { BRANCH_NO_OPENING_DATE_ACTION } from '../../utils/branchTrading.js';

/* Ordering readiness and the Capacity Review hand-off (W5-03, U177).
   Moved unchanged out of stock/NormOrderDrawer.jsx so the cart, What Is Sold
   and the norm drawer share one module; describeBlock stays in the drawer. */

const istDate = (value) => {
  const date = value ? new Date(`${String(value).slice(0, 10)}T00:00:00+05:30`) : null;
  return date && Number.isFinite(date.getTime()) ?
  date.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' }) :
  null;
};

/* ─── Capacity Review hand-off (approvers only) ───────────────────────── */

/* Codes a reviewer fixes in Capacity Review, and the tab that fixes them.
   Norm structure obligations are deliberately absent: they are resolved in
   norm management, not Capacity Review (W9-04). */
const REVIEW_TABS = [
[(code) => code.startsWith('PRODUCT_MAPPING_') || code === 'MAPPING_AMBIGUOUS', 'products'],
[(code) => code.startsWith('CAPACITY_SCOPE_') || code === 'COMMITMENT_MAPPING_REVIEW' || code === 'SCOPE_REVIEW_REQUIRED', 'scopes'],
[(code) => ['STOCK_CATEGORY_MISMATCH', 'SOURCE_SCHEMA_CONFLICT', 'SOURCE_PRODUCT_SCOPE_CONFLICT', 'SOURCE_SCOPE_OVERLAP'].includes(code), 'scopes'],
[(code) => code.startsWith('LEGACY_'), 'legacy']];

const NEVER_LINKED = ['NORM_SLAB_HAS_OBLIGATIONS', 'NORM_PRODUCT_HAS_OBLIGATIONS'];
export const reviewTabFor = (code) => {
  if (!code || NEVER_LINKED.includes(code)) return null;
  return REVIEW_TABS.find(([matches]) => matches(code))?.[1] || null;
};
export const capacityReviewPath = (tab, branchId) => {
  const params = new URLSearchParams({ tab });
  if (branchId != null && branchId !== '') params.set('branch_id', String(branchId));
  return `/vendors/capacity-review?${params}`;
};

/* ─── Warehouse: no limit (owner rule, 1-Oct-2026) ────────────────────── */

/* A branch whose Sells flag is Warehouse (core.branches.sells = FALSE; any
   such branch) may order any quantity. The server marks its norm vendor options,
   capacity cells and readiness rows { warehouse: true, uncapped: true } with
   no block, allowance or over norm, so norm, stock scope, allowance, over norm
   and reconciliation never disable a field or cap Send. Only an explicit true
   counts: a missing marker keeps every cap. A block the server still reports
   on the same value (not trading, not in the roster) is kept. */
export const WAREHOUSE_NO_LIMIT = 'No limit · warehouse';
export const isUncappedWarehouse = (value) => value?.warehouse === true &&
!value.blocked && !value.blocked_code && !value.blocking_code;

/* ─── Ordering readiness (GET capacity/readiness/mine, W5-03) ─────────── */

/** Readiness of one showroom from the readiness response. Returns null when
 *  nothing is known; a malformed row is 'unreported', never enabled or
 *  disabled by default. */
export const readinessForBranch = (readiness, branchId) => {
  if (!readiness || !Array.isArray(readiness.branches) || branchId == null || branchId === '') return null;
  const id = Number(branchId);
  const row = readiness.branches.find((branch) => Number(branch.branch_id) === id);
  if (row) {
    const kind = row.ordering_enabled === true ? 'enabled' : row.ordering_enabled === false ? 'disabled' : 'unreported';
    /* A warehouse's incoming pieces never gate it, so they are never "a lower bound". */
    const warehouse = row.warehouse === true;
    return { kind, code: row.code, blocking: Array.isArray(row.blocking) ? row.blocking : [],
      commitmentsComplete: warehouse || row.commitments_complete !== false, warehouse };
  }
  const waiting = (Array.isArray(readiness.not_trading_branches) ? readiness.not_trading_branches : []).find((branch) => Number(branch.branch_id) === id);
  if (waiting) {
    const opens = istDate(waiting.active_since);
    return { kind: 'not_trading', code: waiting.code, commitmentsComplete: true, blocking: [{
        code: 'BRANCH_NOT_TRADING',
        message: opens ? `This showroom opens on ${opens}.` : 'This showroom is registered but has no opening date.',
        /* No opening date is a dead end until head office sets one; say so. */
        action: opens ? 'Ordering opens on the showroom’s first trading day.' : BRANCH_NO_OPENING_DATE_ACTION
      }] };
  }
  return { kind: 'unreported', code: null, blocking: [], commitmentsComplete: true };
};
export const readinessDisablesOrdering = (view) => view?.kind === 'disabled' || view?.kind === 'not_trading';

/** Compact readiness notice shared by the norm drawer and the cart. `query` is
 *  the readiness useApiQuery result; `onResolve(path)` opens Capacity Review. */
export const CapacityReadinessNotice = ({ query, view, onResolve, actionLabel = 'ordering' }) => {
  if (query.isFetching && !query.data) {
    return <Banner tone="info" title="Checking ordering readiness…" />;
  }
  if (query.error) {
    return <Banner
      tone="info"
      title="Ordering readiness could not be checked. The order is still checked again when it is sent."
      action={<Button label="Check readiness again" variant="text" size="sm" onClick={() => query.refetch()} loading={query.isFetching} />} />;
  }
  if (!view) return null;
  if (view.kind === 'unreported') {
    return <Banner
      tone="info"
      title="Ordering readiness is not reported for this showroom. The order is still checked again when it is sent." />;
  }
  if (view.kind === 'enabled') {
    if (view.warehouse) {
      return <Banner
        tone="info"
        title={WAREHOUSE_NO_LIMIT}
        body={`${view.code || 'This branch'} is a warehouse, so it may order any quantity. Norm, stock and incoming orders never limit it.`} />;
    }
    return view.commitmentsComplete ? null :
    <Banner
      tone="warning"
      title={`Incoming pieces for ${view.code} are a lower bound until existing orders are reconciled.`} />;
  }
  const tab = view.blocking.map((entry) => reviewTabFor(entry.code)).find(Boolean);
  return <Banner
    tone="danger"
    title={`Ordering disabled${view.code ? ` for ${view.code}` : ''}`}
    body={
    <>
        <p>{actionLabel === 'send' ? 'Send stays disabled' : 'Adding pieces stays disabled'} until each reason below is resolved.</p>
        <ul>
          {view.blocking.map((entry) => <li key={entry.code}>
              <span>{entry.message}</span>
              {entry.action ? <span> {entry.action}</span> : null}
              <code> {entry.code}</code>
            </li>)}
        </ul>
      </>
    }
    action={tab && onResolve ? <Button label="Resolve in Capacity Review" variant="text" size="sm" onClick={() => onResolve(tab)} /> : undefined} />;
};
