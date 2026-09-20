import { AppButton } from '../shared/index.js';
/* The capacity-notice styles are the norm drawer's; importing them here keeps
   the notice styled wherever it is used without the drawer. */
import '../stock/NormOrderDrawer.css';

/* Ordering readiness and the Capacity Review hand-off (W5-03, U177).
   Moved unchanged out of stock/NormOrderDrawer.jsx so the cart, What Is Sold
   and the norm drawer share one module; describeBlock stays in the drawer. */

const istDate = value => {
    const date = value ? new Date(`${String(value).slice(0, 10)}T00:00:00+05:30`) : null;
    return date && Number.isFinite(date.getTime())
        ? date.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' })
        : null;
};

/* ─── Capacity Review hand-off (approvers only) ───────────────────────── */

/* Codes a reviewer fixes in Capacity Review, and the tab that fixes them.
   Norm structure obligations are deliberately absent: they are resolved in
   norm management, not Capacity Review (W9-04). */
const REVIEW_TABS = [
    [code => code.startsWith('PRODUCT_MAPPING_') || code === 'MAPPING_AMBIGUOUS', 'products'],
    [code => code.startsWith('CAPACITY_SCOPE_') || code === 'COMMITMENT_MAPPING_REVIEW' || code === 'SCOPE_REVIEW_REQUIRED', 'scopes'],
    [code => ['STOCK_CATEGORY_MISMATCH', 'SOURCE_SCHEMA_CONFLICT', 'SOURCE_PRODUCT_SCOPE_CONFLICT', 'SOURCE_SCOPE_OVERLAP'].includes(code), 'scopes'],
    [code => code.startsWith('LEGACY_'), 'legacy'],
];
const NEVER_LINKED = ['NORM_SLAB_HAS_OBLIGATIONS', 'NORM_PRODUCT_HAS_OBLIGATIONS'];
export const reviewTabFor = code => {
    if (!code || NEVER_LINKED.includes(code)) return null;
    return REVIEW_TABS.find(([matches]) => matches(code))?.[1] || null;
};
export const capacityReviewPath = (tab, branchId) => {
    const params = new URLSearchParams({ tab });
    if (branchId != null && branchId !== '') params.set('branch_id', String(branchId));
    return `/vendors/capacity-review?${params}`;
};

/* ─── Ordering readiness (GET capacity/readiness/mine, W5-03) ─────────── */

/** Readiness of one showroom from the readiness response. Returns null when
 *  nothing is known; a malformed row is 'unreported', never enabled or
 *  disabled by default. */
export const readinessForBranch = (readiness, branchId) => {
    if (!readiness || !Array.isArray(readiness.branches) || branchId == null || branchId === '') return null;
    const id = Number(branchId);
    const row = readiness.branches.find(branch => Number(branch.branch_id) === id);
    if (row) {
        const kind = row.ordering_enabled === true ? 'enabled' : row.ordering_enabled === false ? 'disabled' : 'unreported';
        return { kind, code: row.code, blocking: Array.isArray(row.blocking) ? row.blocking : [],
            commitmentsComplete: row.commitments_complete !== false };
    }
    const waiting = (Array.isArray(readiness.not_trading_branches) ? readiness.not_trading_branches : []).find(branch => Number(branch.branch_id) === id);
    if (waiting) {
        const opens = istDate(waiting.active_since);
        return { kind: 'not_trading', code: waiting.code, commitmentsComplete: true, blocking: [{
            code: 'BRANCH_NOT_TRADING',
            message: opens ? `This showroom opens on ${opens}.` : 'This showroom is registered but has no opening date.',
            action: 'Ordering opens on the showroom’s first trading day.',
        }] };
    }
    return { kind: 'unreported', code: null, blocking: [], commitmentsComplete: true };
};
export const readinessDisablesOrdering = view => view?.kind === 'disabled' || view?.kind === 'not_trading';

/** Compact readiness notice shared by the norm drawer and the cart. `query` is
 *  the readiness useApiQuery result; `onResolve(path)` opens Capacity Review. */
export const CapacityReadinessNotice = ({ query, view, onResolve, actionLabel = 'ordering' }) => {
    if (query.isFetching && !query.data) return <p className="capacity-notice capacity-notice--quiet" role="status">Checking ordering readiness…</p>;
    if (query.error) {
        return <div className="capacity-notice capacity-notice--quiet" role="status">
            <p>Ordering readiness could not be checked. The order is still checked again when it is sent.</p>
            <AppButton variant="text" size="sm" onClick={() => query.refetch()} loading={query.isFetching}>Check readiness again</AppButton>
        </div>;
    }
    if (!view) return null;
    if (view.kind === 'unreported') {
        return <p className="capacity-notice capacity-notice--quiet" role="status">Ordering readiness is not reported for this showroom. The order is still checked again when it is sent.</p>;
    }
    if (view.kind === 'enabled') {
        return view.commitmentsComplete ? null
            : <p className="capacity-notice capacity-notice--warning" role="status">Incoming pieces for {view.code} are a lower bound until existing orders are reconciled.</p>;
    }
    const tab = view.blocking.map(entry => reviewTabFor(entry.code)).find(Boolean);
    return <section className="capacity-notice capacity-notice--danger" role="alert" aria-label="Ordering readiness">
        <h3 className="capacity-notice__title">Ordering disabled{view.code ? ` for ${view.code}` : ''}</h3>
        <p>{actionLabel === 'send' ? 'Send stays disabled' : 'Adding pieces stays disabled'} until each reason below is resolved.</p>
        <ul className="capacity-notice__list">
            {view.blocking.map(entry => <li key={entry.code}>
                <span>{entry.message}</span>
                {entry.action && <span className="capacity-notice__action">{entry.action}</span>}
                <code className="capacity-notice__code">{entry.code}</code>
            </li>)}
        </ul>
        {tab && onResolve && <AppButton variant="text" size="sm" onClick={() => onResolve(tab)}>Resolve in Capacity Review</AppButton>}
    </section>;
};
