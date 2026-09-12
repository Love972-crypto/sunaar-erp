/* Read-only adapter for Customer360 call suggestions. This does not create
 * calling tasks, save dispositions, or infer contact consent/preferences. */
import { pool } from '../config/db.js';
import { deriveCustomerCallOpportunities } from './customerCallPolicy.js';
import { preferencesForPolicy, readContactPreferences, rulesForBranch } from './customerCallStore.service.js';

const fail = (message, status) => { const error = new Error(message); error.status = status; throw error; };
const istDay = (value) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(value);
const ymd = (value) => {
    // pg DATE values are constructed at local midnight. Keep their calendar
    // components rather than shifting them a day by slicing UTC ISO text.
    if (value instanceof Date && Number.isFinite(value.getTime())) {
        return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
    }
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const parsed = new Date(`${value}T12:00:00Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : null;
};
const validTaskId = (value) => /^[1-9]\d*$/.test(String(value ?? ''));
const numericEventId = (value) => /^\w+:\d+$/.test(String(value || '')) ? BigInt(value.split(':')[1]) : 0n;
const eventTime = (value) => value instanceof Date ? value.getTime() : Date.parse(value);

export const latestCallEvents = (activity = []) => {
    const events = new Map();
    for (const row of activity) {
        if (row.kind !== 'scheme_call' || !validTaskId(row.task_id)) continue;
        const key = String(row.task_id);
        const previous = events.get(key);
        const timestamp = eventTime(row.occurred_at) || 0;
        const previousTime = previous ? eventTime(previous.occurred_at) || 0 : -1;
        if (!previous || timestamp > previousTime || (timestamp === previousTime && numericEventId(row.id) > numericEventId(previous.id))) events.set(key, row);
    }
    return [...events.values()];
};

const sourceLabel = (item) => {
    if (item.source?.kind === 'bill') return `Bill ${item.context?.invoice_no || item.source.key}`;
    if (item.source?.kind === 'occasion' || item.reason === 'occasion') return 'Birthday / anniversary register';
    if (item.reason === 'shopping_inactivity') return 'Recorded purchase history';
    if (item.context?.scheme_account_no) return `Kitty account ${item.context.scheme_account_no}`;
    if (item.source?.task_id) return `Scheme call ${item.source.task_id}`;
    return 'Verified customer source';
};

const existingAction = (item, customer, currentAccounts, latestEvents, today) => {
    const taskId = item.source?.task_id;
    // A matching lifecycle/customer task is proven by the existing source
    // query. Do not manufacture a general-call URL for a suggestion.
    if (['kitty_collection', 'callback'].includes(item.reason) && validTaskId(taskId)) {
        const current = currentAccounts.find((row) => String(row.current_call_task_id) === String(taskId));
        const historical = latestEvents.find((row) => String(row.task_id) === String(taskId));
        if (current || historical) {
            const editable = item.context?.editable === true && current?.call_editable === true
                && current.current_call_cycle_month === today.slice(0, 7);
            return { kind: 'scheme_call', label: editable ? 'Open scheme call' : 'View call record', href: `/crm/scheme-calling?taskId=${encodeURIComponent(taskId)}` };
        }
    }
    if (item.reason === 'occasion' && ymd(item.event_date)) {
        const query = new URLSearchParams({ branchId: String(customer.branch_id), custId: customer.customer_id, from: item.event_date, to: item.event_date });
        return { kind: 'celebration', label: item.event_date.slice(0, 7) === today.slice(0, 7)
            ? 'Open occasion call' : 'View upcoming occasion', href: `/crm/celebrations?${query}` };
    }
    return undefined;
};

export const customerCallOpportunities = async ({ user, profile, sourceCoverage, occasions, accounts = [], activity = [], now = new Date() } = {}) => {
    if (user?.role !== 'super_admin') fail('Customer analytics access is required.', 403);
    const identity = profile?.identity;
    const branchId = Number(identity?.branch_id);
    const customerId = String(identity?.customer_id ?? '');
    if (!Number.isSafeInteger(branchId) || branchId <= 0 || branchId > 2147483647 || !customerId.trim() || customerId.length > 256) fail('Customer identity is unavailable.', 400);
    const customerKey = `${branchId}/${customerId}`;
    const today = ymd(sourceCoverage?.financial_to) || istDay(now);
    const result = await pool.query(`
        /* customer-call-opportunities: verified inactivity interval */
        SELECT to_char(b.active_since,'YYYY-MM-DD') AS active_since,
               to_char(p.last_purchase,'YYYY-MM-DD') AS last_purchase,
               CASE WHEN p.last_purchase IS NOT NULL THEN $4::date-p.last_purchase+1 ELSE 0 END AS expected_days,
               pay.days AS payments_days,sale.days AS sales_days
          FROM core.v_active_branches b
          LEFT JOIN LATERAL (
              SELECT MAX(v.bill_first_date) AS last_purchase FROM payments.v_bill_net v
               WHERE v._branch_id=b.id AND v.unique_customer_id=$3 AND v.gross_invoice_amt>0
                 AND v.bill_first_date BETWEEN b.active_since AND $4::date
          ) p ON TRUE
          LEFT JOIN LATERAL (
              SELECT COUNT(DISTINCT invoice_date)::int AS days FROM payments.branch_day_sync
               WHERE p.last_purchase IS NOT NULL AND branch_code=b.code
                 AND invoice_date BETWEEN GREATEST(b.active_since,p.last_purchase) AND $4::date
          ) pay ON TRUE
          LEFT JOIN LATERAL (
              SELECT COUNT(DISTINCT sale_date)::int AS days FROM sales.branch_day_sync
               WHERE p.last_purchase IS NOT NULL AND branch_code=b.code
                 AND sale_date BETWEEN GREATEST(b.active_since,p.last_purchase) AND $4::date
          ) sale ON TRUE
         WHERE b.id=$1 AND b.is_active=TRUE
           AND EXISTS (SELECT 1 FROM crm.customers c WHERE c.branch_id=b.id AND c.cust_id=$2)`,
    [branchId, customerId, customerKey, today]);
    const evidence = result.rows[0];
    if (!evidence) return {
        mode: 'unavailable', as_of: today, items: [], omissions: [],
        source_warnings: [{ code: 'customer_source_unavailable', message: 'The active showroom and customer source could not be verified for calling suggestions.' }],
    };
    const expected = Number(evidence?.expected_days);
    const inactivityComplete = expected > 0 && Number(evidence?.payments_days) >= expected && Number(evidence?.sales_days) >= expected;
    const latestEvents = latestCallEvents(activity);
    const currentCycle = today.slice(0, 7);
    const normalizeInteraction = (row) => ({
        key: `scheme-task:${row.task_id}`, source_kind: 'scheme_call', task_id: row.task_id,
        customer_key: customerKey, branch_id: branchId, source_key: row.source_key,
        cycle_month: row.cycle_month, status: row.status, follow_up_date: ymd(row.follow_up_date),
        occurred_at: row.occurred_at,
        editable: row.source_active === true && row.cycle_month === currentCycle,
    });
    const existingTasks = latestEvents.map(normalizeInteraction);
    // Keep terminal history separate from current task state. A later no-answer
    // must not erase an earlier resolution of a prior-cycle callback.
    const historicalInteractions = activity.filter((row) => row.kind === 'scheme_call' && validTaskId(row.task_id)).map(normalizeInteraction);
    for (const row of activity) {
        if (row.kind !== 'celebration' || !ymd(row.celebration_date)) continue;
        existingTasks.push({ key: row.id, source_kind: 'occasion', event_date: ymd(row.celebration_date),
            customer_key: customerKey, branch_id: branchId,
            status: ['wished', 'skip'].includes(row.status) ? 'completed' : row.status === 'wrong_number' ? 'suppressed' : 'open' });
    }
    /* Contact consent and reason configuration are now real stores rather than
       caller-supplied parameters. An unreadable store must never be treated as
       "no restrictions", so a failure here withholds suggestions instead. */
    const [rules, preferenceRow] = await Promise.all([
        rulesForBranch(branchId),
        readContactPreferences(customerKey),
    ]);
    const preferences = {
        ...preferencesForPolicy(preferenceRow),
        disabled_reasons: [
            ...new Set([...(preferencesForPolicy(preferenceRow).disabled_reasons || []), ...rules.disabledReasons]),
        ],
    };
    const candidates = deriveCustomerCallOpportunities({
        today, branch: { id: branchId, active_since: ymd(evidence?.active_since) },
        customer: { key: customerKey, last_purchase: ymd(evidence?.last_purchase), birthday: ymd(occasions?.birthday), anniversary: ymd(occasions?.anniversary) },
        bills: (profile.bills || []).map((bill) => ({ key: bill.unique_bill_id, customer_key: customerKey, branch_id: branchId,
            date: ymd(bill.bill_first_date), gross_amount: bill.gross_amt, return_amount: bill.return_amt,
            invoice_no: bill.invoice_no, cancelled: bill.sale_fully_returned === true })),
        accounts, coverage: { financial_complete: false, inactivity_complete: inactivityComplete, kitty_complete: sourceCoverage?.state === 'covered' },
        existingTasks, historicalInteractions, preferences,
        /* Configured per reason (and optionally per showroom) in crm.call_rules.
           Still absent by default: without a deliberate rollout date, historical
           imported bills must NOT be swept into a thank-you queue. The policy
           reports `rollout_not_configured` so the gap is visible, not silent. */
        rolloutDate: rules.rolloutDate('purchase_thank_you'),
    });
    return {
        mode: 'suggestions', as_of: today,
        items: candidates.suggestions.map((item) => ({ ...item, source_label: sourceLabel(item),
            action: existingAction(item, { branch_id: branchId, customer_id: customerId }, accounts, latestEvents, today) })),
        omissions: candidates.omissions, source_warnings: candidates.source_warnings,
        coverage: { inactivity_from: ymd(evidence?.last_purchase), inactivity_to: today, inactivity_complete: inactivityComplete },
    };
};
