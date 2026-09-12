/* Pure, read-only calling policy. Dates are supplied as IST business dates.
 * This module neither reads a database nor creates tasks or contact consent. */

const DAY = 86_400_000;
const REASONS = {
    purchase: 'purchase_thank_you', kitty: 'new_kitty_thank_you',
    draw: 'draw_reminder', occasion: 'occasion', inactivity: 'shopping_inactivity',
    collection: 'kitty_collection', maturity: 'maturity', callback: 'callback',
};
const RESOLVED_CALLS = new Set([
    'paid_resolved', 'wrong_number', 'refused', 'completed', 'suppressed', 'cancelled', 'contact_stopped',
]);
const clean = (value) => typeof value === 'string' ? value.trim() : '';
const positiveId = (value) => /^[1-9]\d*$/.test(String(value ?? '')) ? String(value) : null;
const number = (value) => value == null || value === '' || typeof value === 'boolean'
    ? null : Number.isFinite(Number(value)) ? Number(value) : null;
const dateValue = (value) => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const [year, month, day] = value.split('-').map(Number);
    if (year < 1900 || month < 1 || month > 12 || day < 1) return null;
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
        ? date.getTime() : null;
};
const iso = (value) => new Date(value).toISOString().slice(0, 10);
const addDays = (date, days) => iso(dateValue(date) + days * DAY);
const addMonths = (date, months) => {
    const [year, month, day] = date.split('-').map(Number);
    const target = new Date(Date.UTC(year, month - 1 + months, 1));
    const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    return iso(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(day, lastDay)));
};
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const eventTime = (value) => value instanceof Date ? value.getTime()
    : typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)
        && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;

export const customerCallOpportunityKey = ({ reason, customer_key, source_kind, source_key, event_date, band = '' }) =>
    JSON.stringify(['customer-call-v1', customer_key, reason, source_kind, source_key, event_date, band]);

/**
 * Bills are explicitly normalized by an entitled adapter:
 * {key, customer_key, branch_id, date, gross_amount, return_amount, cancelled?}.
 * Accounts retain their existing source column names. Existing scheme tasks
 * are latest-state records, never individual historical attempts.
 */
export const deriveCustomerCallOpportunities = ({
    today, branch = {}, customer = {}, bills = [], accounts = [], coverage = {},
    existingTasks = [], historicalInteractions = [], preferences = {}, rolloutDate,
} = {}) => {
    const result = { suggestions: [], omissions: [], source_warnings: [] };
    bills = Array.isArray(bills) ? bills : [];
    accounts = Array.isArray(accounts) ? accounts : [];
    existingTasks = Array.isArray(existingTasks) ? existingTasks : [];
    historicalInteractions = Array.isArray(historicalInteractions) ? historicalInteractions : [];
    const warnings = new Set();
    const omit = (reason, code, sourceKey) => {
        result.omissions.push({ reason, code, ...(sourceKey ? { source_key: sourceKey } : {}) });
    };
    const warn = (code, message) => {
        if (!warnings.has(code)) { warnings.add(code); result.source_warnings.push({ code, message }); }
    };
    if (dateValue(today) === null) {
        omit('all', 'invalid_business_date');
        warn('invalid_business_date', 'A valid business date is required to derive calling suggestions.');
        return result;
    }
    const branchId = positiveId(branch.id);
    const customerKey = clean(customer.key);
    if (!branchId || !Number.isSafeInteger(Number(branchId)) || Number(branchId) > 2147483647
        || !customerKey.startsWith(`${branchId}/`) || !customerKey.slice(branchId.length + 1)) {
        omit('all', 'source_identity_mismatch');
        warn('source_identity_mismatch', 'Some source records do not match this showroom and customer ID.');
        return result;
    }
    if (branch.is_active === false || !branch.active_since) {
        omit('all', branch.is_active === false ? 'branch_inactive' : 'branch_not_trading');
        return result;
    }
    const opening = dateValue(branch.active_since) === null ? null : branch.active_since;
    if (!opening || opening > today) {
        omit('all', opening ? 'branch_not_yet_open' : 'invalid_opening_date');
        return result;
    }
    preferences = preferences || {};
    for (const flag of ['contact_stopped', 'wrong_number', 'do_not_call']) {
        if (preferences[flag] === true) { omit('all', flag); return result; }
    }
    for (const field of ['suppress_until', 'cooldown_until']) {
        if (preferences[field] && dateValue(preferences[field]) === null) {
            omit('all', 'invalid_contact_preference_date');
            warn('invalid_contact_preference_date', 'Contact suppression has an invalid date and needs review.');
            return result;
        }
        if (preferences[field] && preferences[field] >= today) {
            omit('all', field === 'cooldown_until' ? 'contact_cooldown' : 'contact_suppressed');
            return result;
        }
    }
    const matchesCustomer = (record) => record.customer_key === customerKey
        && positiveId(record.branch_id) === branchId;
    const tracked = new Set(existingTasks.filter((task) => matchesCustomer(task)
        && task.source_kind !== 'scheme_call' && clean(task.key)).map((task) => task.key));
    const completedOccasions = new Set(existingTasks.filter((task) => matchesCustomer(task)
        && task.source_kind === 'occasion' && RESOLVED_CALLS.has(task.status)
        && dateValue(task.event_date) !== null).map((task) => task.event_date));
    const disabled = new Set(Array.isArray(preferences.disabled_reasons) ? preferences.disabled_reasons : []);
    const suggested = new Set();
    const add = ({ reason, label, due_date, event_date, window_end = null, source, context = {}, priority = 5, band = '' }) => {
        const key = customerCallOpportunityKey({ reason, customer_key: customerKey,
            source_kind: source.kind, source_key: source.key, event_date, band });
        if (disabled.has(reason)) { omit(reason, 'reason_disabled', source.key); return; }
        if (tracked.has(key)) { omit(reason, 'already_tracked', source.key); return; }
        if (reason === REASONS.occasion && completedOccasions.has(event_date)) {
            omit(reason, 'already_tracked', source.key); return;
        }
        if (suggested.has(key)) return;
        suggested.add(key);
        const due = due_date < opening ? opening : due_date;
        result.suggestions.push({ key, reason, label, customer_key: customerKey, branch_id: Number(branchId),
            due_date: due, event_date, window_end,
            state: due < today ? 'overdue' : due === today ? 'due' : 'upcoming',
            source, context, priority });
    };
    const validSourceDate = (value, reason, sourceKey, { future = false } = {}) => {
        if (dateValue(value) === null) { omit(reason, 'invalid_source_date', sourceKey); return null; }
        if (value < opening) { omit(reason, 'source_preopening', sourceKey); return null; }
        if (!future && value > today) { omit(reason, 'source_date_in_future', sourceKey); return null; }
        return value;
    };
    const financialComplete = Object.hasOwn(coverage, 'inactivity_complete')
        ? coverage.inactivity_complete === true : coverage.financial_complete === true;
    if (!financialComplete) warn('financial_coverage_incomplete',
        'Purchase evidence is incomplete; inactivity suggestions need coverage since the last purchase.');
    if (coverage.kitty_complete !== true) warn('kitty_coverage_incomplete',
        'Current kitty evidence is incomplete; account-derived reminders are withheld.');
    const rollout = dateValue(rolloutDate) !== null ? rolloutDate : null;
    if (!rollout) omit('thank_you', rolloutDate ? 'invalid_rollout_date' : 'rollout_not_configured');
    const afterRollout = (date, reason, sourceKey) => {
        if (!rollout) return false;
        if (date < rollout) { omit(reason, 'before_rollout', sourceKey); return false; }
        return true;
    };

    let lastPurchase = dateValue(customer.last_purchase) !== null
        && customer.last_purchase >= opening && customer.last_purchase <= today ? customer.last_purchase : null;
    if (customer.last_purchase && !lastPurchase) omit(REASONS.inactivity, 'invalid_last_purchase');
    const billGroups = new Map();
    for (const bill of bills) {
        const key = clean(bill.key);
        const keyParts = key.split('/');
        if (!key || !matchesCustomer(bill) || !/^\d{4}$/.test(keyParts[0])
            || keyParts[1] !== branchId || !keyParts.slice(2).join('/')) {
            omit(REASONS.purchase, 'source_identity_mismatch', key);
            warn('source_identity_mismatch', 'Some source records do not match this showroom and customer ID.');
            continue;
        }
        const normalized = { key, invoice_no: bill.invoice_no || null, date: bill.date, gross: number(bill.gross_amount),
            returns: number(bill.return_amount), cancelled: bill.cancelled === true };
        const prior = billGroups.get(key);
        if (prior && JSON.stringify(prior) !== JSON.stringify(normalized)) billGroups.set(key, null);
        else if (!billGroups.has(key)) billGroups.set(key, normalized);
    }
    for (const [key, bill] of [...billGroups].sort(([a], [b]) => compare(a, b))) {
        if (!bill) { omit(REASONS.purchase, 'conflicting_source_rows', key); continue; }
        const date = validSourceDate(bill.date, REASONS.purchase, key);
        if (!date || bill.cancelled) { if (bill.cancelled) omit(REASONS.purchase, 'cancelled_bill', key); continue; }
        if (bill.gross !== null && bill.gross > 0 && (!lastPurchase || date > lastPurchase)) lastPurchase = date;
        if (!rollout) continue;
        if (bill.gross === null || bill.returns === null || bill.returns < 0) {
            omit(REASONS.purchase, 'unverified_bill_amounts', key); continue;
        }
        if (bill.gross <= 0 || bill.gross <= bill.returns) { omit(REASONS.purchase, 'no_retained_purchase', key); continue; }
        if (!afterRollout(date, REASONS.purchase, key)) continue;
        add({ reason: REASONS.purchase, label: 'Purchase thank-you', due_date: addDays(date, 1), event_date: date,
            source: { kind: 'bill', key }, context: { bill_key: key, invoice_no: bill.invoice_no,
                summary: `Thank the customer for the purchase recorded on ${date}.` } });
    }

    // Iterate actual calendar dates: 29 February never silently becomes 28 February.
    const occasionDates = new Map();
    const through = addDays(today, 7);
    for (const kind of ['birthday', 'anniversary']) {
        const value = customer[kind];
        if (!value) continue;
        if (dateValue(value) === null || value > today) { omit(REASONS.occasion, 'invalid_source_date', kind); continue; }
        let matched = false;
        for (let day = today; day <= through; day = addDays(day, 1)) {
            if (day.slice(5) === value.slice(5)) {
                const kinds = occasionDates.get(day) || [];
                kinds.push(kind); occasionDates.set(day, kinds); matched = true;
            }
        }
        if (!matched && value.slice(5) === '02-29' && dateValue(`${today.slice(0, 4)}-02-29`) === null
            && today <= `${today.slice(0, 4)}-02-28` && through >= `${today.slice(0, 4)}-02-28`) {
            omit(REASONS.occasion, 'leap_day_requires_leap_year', kind);
        }
    }
    for (const [day, kinds] of occasionDates) {
        const label = kinds.length === 2 ? 'Birthday and anniversary' : kinds[0] === 'birthday' ? 'Birthday' : 'Anniversary';
        add({ reason: REASONS.occasion, label, due_date: day, event_date: day, window_end: day,
            source: { kind: 'celebration', key: `${customerKey}/${day}` }, priority: 3,
            context: { occasions: kinds, summary: `${label} on ${day}; one contact opportunity for this day.` } });
    }
    if (!financialComplete) omit(REASONS.inactivity, 'financial_coverage_incomplete');
    else if (!lastPurchase) omit(REASONS.inactivity, 'no_verified_last_purchase');
    else {
        const months = today >= addMonths(lastPurchase, 12) ? 12
            : today >= addMonths(lastPurchase, 6) ? 6 : today >= addMonths(lastPurchase, 3) ? 3 : null;
        if (months) {
            const band = `${months}_months`;
            add({ reason: REASONS.inactivity, label: `${months}-month shopping follow-up`,
                due_date: addMonths(lastPurchase, months), event_date: lastPurchase,
                source: { kind: 'customer', key: customerKey }, band, priority: 6,
                context: { band, last_purchase: lastPurchase,
                    summary: `Last qualifying purchase was ${lastPurchase}; currently in the ${months}-month inactivity band.` } });
        }
    }

    const accountMap = new Map();
    for (const account of accounts) {
        const key = clean(account.source_record_key);
        if (!key || positiveId(account._branch_id) !== branchId || `${branchId}/${account.customer_id}` !== customerKey) {
            omit('kitty', 'source_identity_mismatch', key);
            warn('source_identity_mismatch', 'Some source records do not match this showroom and customer ID.');
            continue;
        }
        if (accountMap.has(key)) {
            if (JSON.stringify(accountMap.get(key)) !== JSON.stringify(account)) accountMap.set(key, null);
        } else accountMap.set(key, account);
    }
    const schemeTasks = existingTasks.filter((task) => task.source_kind === 'scheme_call');
    const latestInteraction = new Map();
    const latestResolvedInteraction = new Map();
    for (const task of schemeTasks) {
        const timestamp = eventTime(task.occurred_at);
        if (!matchesCustomer(task) || !clean(task.source_key) || timestamp === null) continue;
        const previous = latestInteraction.get(task.source_key);
        if (!previous || timestamp > previous.timestamp
            || (timestamp === previous.timestamp && RESOLVED_CALLS.has(task.status))) {
            latestInteraction.set(task.source_key, { timestamp, status: task.status, cycle_month: task.cycle_month });
        }
    }
    // Latest task state is enough to display the current call, but cannot
    // erase an intervening resolution. Historical terminal interactions form
    // a barrier for older promises only; they never become callback candidates
    // or override the current-cycle collection state.
    for (const interaction of [...schemeTasks, ...historicalInteractions]) {
        const timestamp = eventTime(interaction.occurred_at);
        if (interaction.source_kind !== 'scheme_call' || !matchesCustomer(interaction)
            || !positiveId(interaction.task_id) || !clean(interaction.source_key) || timestamp === null
            || !RESOLVED_CALLS.has(interaction.status)) continue;
        if (timestamp >= (latestResolvedInteraction.get(interaction.source_key) ?? -Infinity)) {
            latestResolvedInteraction.set(interaction.source_key, timestamp);
        }
    }
    const taskIds = new Set(schemeTasks.map((task) => positiveId(task.task_id)).filter(Boolean));
    for (const [key, account] of [...accountMap].sort(([a], [b]) => compare(a, b))) {
        if (!account) { omit('kitty', 'conflicting_source_rows', key); continue; }
        const taskId = positiveId(account.current_call_task_id);
        if (taskId && !taskIds.has(taskId)) {
            schemeTasks.push({ source_kind: 'scheme_call', task_id: taskId,
                customer_key: customerKey, branch_id: branchId, source_key: key,
                cycle_month: account.current_call_cycle_month, editable: account.call_editable === true,
                status: account.current_call_status, follow_up_date: account.current_follow_up_date });
            taskIds.add(taskId);
        }
        if (account.account_close_date) { omit('kitty', 'account_closed', key); continue; }
        if (account.seen_now !== true) { omit('kitty', 'account_not_current', key); continue; }
        if (account.enrollment_date && !validSourceDate(account.enrollment_date, 'kitty', key)) continue;
        const maturityType = clean(account.maturity_type).toUpperCase();
        const open = maturityType === 'OPEN' || (!maturityType && account.is_actionable === true);
        const actionable = open && account.is_actionable === true
            && (!clean(account.group_status) || clean(account.group_status).toUpperCase() === 'ACTIVE');
        if (!open) { omit('kitty', 'no_verified_open_account', key); continue; }
        if (coverage.kitty_complete !== true) { omit('kitty', 'kitty_coverage_incomplete', key); continue; }
        const display = clean(account.scheme_account_no) || 'account';
        const source = { kind: 'kitty_account', key };
        const context = { scheme_account_no: account.scheme_account_no || null };
        const enrollment = validSourceDate(account.enrollment_date, REASONS.kitty, key);
        if (enrollment && afterRollout(enrollment, REASONS.kitty, key)) {
            add({ reason: REASONS.kitty, label: 'New kitty thank-you', due_date: addDays(enrollment, 1), event_date: enrollment,
                source, context: { ...context, summary: `Welcome the customer to kitty ${display}, enrolled on ${enrollment}.` } });
        }
        if (actionable && dateValue(account.draw_date) !== null
            && Number.isInteger(number(account.draw_no)) && number(account.draw_no) > 0) {
            const draw = validSourceDate(account.draw_date, REASONS.draw, key, { future: true });
            if (draw && draw >= today && today >= addDays(draw, -3)) {
                add({ reason: REASONS.draw, label: 'Draw reminder', due_date: addDays(draw, -3), event_date: draw,
                    window_end: draw, source, band: String(account.draw_no), priority: 2,
                    context: { ...context, draw_no: number(account.draw_no), summary: `Kitty ${display}: draw ${account.draw_no} is on ${draw}.` } });
            }
        }
        const maturity = account.maturity_date && validSourceDate(account.maturity_date, REASONS.maturity, key, { future: true });
        if (maturity && maturity <= addDays(today, 30)) {
            const band = maturity < today ? 'overdue' : maturity <= addDays(today, 7) ? 'within_7_days' : 'within_30_days';
            const lead = band === 'overdue' ? 0 : band === 'within_7_days' ? 7 : 30;
            add({ reason: REASONS.maturity, label: band === 'overdue' ? 'Maturity follow-up' : 'Upcoming maturity',
                due_date: addDays(maturity, -lead), event_date: maturity, source, band, priority: band === 'overdue' ? 1 : 4,
                context: { ...context, band, summary: `Kitty ${display} has maturity date ${maturity}; the source account remains open.` } });
        }
        const pending = number(account.pending_installments);
        const linked = taskId && account.call_editable === true && account.current_call_cycle_month === today.slice(0, 7);
        if (actionable && Number.isInteger(pending) && pending > 0) {
            if (!linked) omit(REASONS.collection, 'no_actionable_scheme_task', key);
            else if (RESOLVED_CALLS.has(account.current_call_status)
                || (latestInteraction.get(key)?.cycle_month === account.current_call_cycle_month
                    && RESOLVED_CALLS.has(latestInteraction.get(key)?.status))) omit(REASONS.collection, 'resolved_call', key);
            else {
                const followup = dateValue(account.current_follow_up_date) !== null ? account.current_follow_up_date : null;
                add({ reason: REASONS.collection, label: 'Kitty collection follow-up', due_date: followup || today,
                    event_date: `${today.slice(0, 7)}-01` < opening ? opening : `${today.slice(0, 7)}-01`,
                    source: { kind: 'scheme_call', key, task_id: taskId,
                        cycle_month: account.current_call_cycle_month }, priority: 4,
                    context: { ...context, pending_installments: pending, current_follow_up_date: followup,
                        call_status: account.current_call_status || 'pending', editable: true,
                        summary: `Kitty ${display}: ${pending} pending installments in the current source; review the existing call record${followup ? ` and follow-up on ${followup}` : ''}.` } });
            }
        }
    }

    // A new pending monthly task with no interaction must not erase an old
    // scheduled callback. A later explicit resolved interaction does supersede it.
    const callbackIds = new Set();
    schemeTasks.sort((a, b) => (eventTime(b.occurred_at) ?? -Infinity) - (eventTime(a.occurred_at) ?? -Infinity)
        || Number(RESOLVED_CALLS.has(b.status)) - Number(RESOLVED_CALLS.has(a.status))
        || compare(String(a.task_id), String(b.task_id)));
    for (const task of schemeTasks) {
        const taskId = positiveId(task.task_id);
        const key = clean(task.source_key);
        if (!taskId || !key || !matchesCustomer(task) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(task.cycle_month || '')) {
            omit(REASONS.callback, 'source_identity_mismatch', key); continue;
        }
        if (callbackIds.has(taskId)) continue;
        callbackIds.add(taskId);
        if (RESOLVED_CALLS.has(task.status)) { omit(REASONS.callback, 'resolved_call', key); continue; }
        const resolvedAt = latestResolvedInteraction.get(key);
        if (resolvedAt !== undefined && resolvedAt >= (eventTime(task.occurred_at) ?? -Infinity)) {
            omit(REASONS.callback, 'superseded_callback', key); continue;
        }
        const account = accountMap.get(key);
        if (accountMap.has(key) && account === null) { omit(REASONS.callback, 'conflicting_source_rows', key); continue; }
        if (account?.account_close_date) { omit(REASONS.callback, 'account_closed', key); continue; }
        if (!task.follow_up_date) continue;
        const followup = validSourceDate(task.follow_up_date, REASONS.callback, key, { future: true });
        if (!followup || followup > through) continue;
        if (task.cycle_month < opening.slice(0, 7) || task.cycle_month > today.slice(0, 7)) {
            omit(REASONS.callback, 'task_cycle_outside_trading_history', key); continue;
        }
        const editable = task.editable === true && task.cycle_month === today.slice(0, 7)
            && account?.seen_now === true && account?.is_actionable === true;
        add({ reason: REASONS.callback, label: 'Scheduled callback', due_date: followup, event_date: followup,
            source: { kind: 'scheme_call', key, task_id: taskId, cycle_month: task.cycle_month },
            band: taskId, priority: 0,
            context: { scheme_account_no: account?.scheme_account_no || null, current_follow_up_date: followup,
                call_status: task.status || 'pending', editable,
                summary: `A callback was recorded for ${followup}${editable ? '' : '; open the historical call record to review it'}.` } });
    }
    result.suggestions.sort((a, b) => a.priority - b.priority || compare(a.due_date, b.due_date) || compare(a.key, b.key));
    result.omissions.sort((a, b) => compare(a.reason, b.reason) || compare(a.code, b.code) || compare(a.source_key || '', b.source_key || ''));
    result.source_warnings.sort((a, b) => compare(a.code, b.code));
    return result;
};
