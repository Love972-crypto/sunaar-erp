/* Synthetic Scheme Calling data for the browser fixtures
 * (scheme-calling-context.browser.mjs, scheme-calling-celebrations.browser.mjs).
 *
 * The page is the one the owner asked for on 2-Oct-2026: this month's open
 * accounts with a pending installment in calling order, the pending amount
 * per showroom and per RSO, and each month's collection, on tabs of one page.
 * These builders answer its three reads the way the server does:
 *   GET /crm/scheme-calling            listBody(rows, searchParams, extras)
 *   GET /crm/scheme-calling/:id/calls  callSheetBody(task, extras)
 *   GET /crm/scheme-calling/summary    summaryBody('all' | 'own' | 'unresolved')
 *
 * Nothing here is real: the names, numbers, showrooms and amounts are made
 * up, and every date is worked out from today in India so no fixture goes
 * red when the month turns. This file starts no browser and no server.
 *
 * "Today" is read once, when this file is imported, so the rows a fixture
 * builds and the text it expects later always agree. The page reads its own
 * clock, so a run must not cross midnight in India: an import in the last
 * minutes of the day waits for the new day first (at most MIDNIGHT_GUARD_MIN
 * minutes; a fixture runs for about two). */

const IST_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' });
const IST_OFFSET_MS = 330 * 60_000;
const DAY_MS = 86_400_000;

/** How long before 00:00 IST an import waits for the new day. */
export const MIDNIGHT_GUARD_MIN = 6;

/** Milliseconds from `now` to the next 00:00 in India. */
export const msToIstMidnight = (now = Date.now()) => DAY_MS - ((now + IST_OFFSET_MS) % DAY_MS);

const untilMidnight = msToIstMidnight();
if (untilMidnight <= MIDNIGHT_GUARD_MIN * 60_000) {
    console.log(`scheme-calling-mock: ${Math.ceil(untilMidnight / 1000)} s to midnight in India; waiting for the new day so the run does not cross it`);
    await new Promise((resolve) => { setTimeout(resolve, untilMidnight + 5_000); });
}

/** The instant every date of this run is worked out from. */
export const RUN_STARTED_AT = Date.now();

/** The day in India `offset` days from the day the run started, "YYYY-MM-DD". */
export const istDay = (offset = 0) => IST_DAY.format(new Date(RUN_STARTED_AT + offset * DAY_MS));

/** The calling month, "YYYY-MM" in India. */
export const cycleMonth = istDay().slice(0, 7);

/** "YYYY-MM" `back` months before the calling month. */
export const monthBack = (back) => {
    const [year, month] = cycleMonth.split('-').map(Number);
    const index = year * 12 + (month - 1) - back;
    return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
};

/** The summary's months, NEWEST first: the calling month and the three before it. */
export const MONTHS = Object.freeze([0, 1, 2, 3].map(monthBack));

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-10" as the page prints it: "Oct 2026". */
export const monthName = (month) => `${MONTH_NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

/** "2026-10-02" as the page prints a calendar date: "02-Oct-2026". */
export const dayName = (day) => `${day.slice(8, 10)}-${MONTH_NAMES[Number(day.slice(5, 7)) - 1]}-${day.slice(0, 4)}`;

/** "2026-10-02" as a badge prints it: "02-Oct". */
export const dayMonthName = (day) => dayName(day).slice(0, 6);

/** Full rupees in the Indian grouping, as the page prints them: "₹25,79,000". */
export const rupees = (value) => `₹${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(value)}`;

export const noRestriction = Object.freeze({
    restriction: 'unknown', restricted: false, reason: null, source: null, updated_at: null, updated_by_name: null, storage: 'configured',
});
export const doNotContact = Object.freeze({
    restriction: 'do_not_contact', restricted: true, reason: 'Asked to stop calls', source: 'follow_up_action',
    updated_at: `${monthBack(1)}-10T05:00:00Z`, updated_by_name: 'QA Agent', storage: 'configured',
});

/** One row of the calling list, as the server sends it before the two
 *  calculated columns (listBody adds pending_amount and queue_group). */
export const account = (overrides = {}) => ({
    task_id: 41, cycle_month: cycleMonth, branch_id: 901, showroom_code: 'CHK', customer_id: '00041', customer_name: 'Synthetic Scheme Customer',
    mobile: '9000000041', scheme_group_id: '12', account_number: '1234', scheme_type: 'YGS 11', scheme_amount: 1000,
    enrollment_date: `${monthBack(7)}-05`, maturity_date: `${monthBack(-4)}-05`, rso_name: 'Asha Verma', rso_emp_code: 153,
    installment_amount: 1000, total_installments: 11, paid_installments: 7, maturity_amount: 12000, last_payment_date: `${monthBack(2)}-05`,
    draw_no: 8, draw_date: istDay(8), pending_installments: 1, has_pending: true, call_status: 'pending', call_result: null, customer_outcome: null,
    latest_event_id: null, remark: null, follow_up_date: null, last_called_by: null, last_called_at: null, source_active: true,
    carried_call_status: null, carried_follow_up_date: null, carried_remark: null, carried_from_cycle: null, contact_masked: false,
    contact_restriction: noRestriction, ...overrides,
});

export const QUEUE_GROUPS = Object.freeze(['callback_due', 'not_called', 'retry', 'waiting', 'closed']);

/** The server's queue group of a row (SPEC 2.1): a do-not-contact customer is
 *  closed; a promise is due, waiting or (with no date) a retry; no call is
 *  not_called; no answer and busy are retries; everything else is closed. A
 *  promise carried from last month counts only while this month has no call. */
export const queueGroupOf = (row, day = istDay()) => {
    if (row.contact_restriction?.restricted) return 'closed';
    const carried = row.latest_event_id == null && row.carried_call_status;
    const status = row.latest_event_id != null || (row.call_status && row.call_status !== 'pending')
        ? row.call_status : (carried ? row.carried_call_status : 'pending');
    const date = carried ? row.carried_follow_up_date : row.follow_up_date;
    if (status === 'follow_up' || status === 'payment_promised') {
        if (!date) return 'retry';
        return date <= day ? 'callback_due' : 'waiting';
    }
    if ((status || 'pending') === 'pending') return 'not_called';
    if (status === 'no_answer' || status === 'busy') return 'retry';
    return 'closed';
};

const pendingAmountOf = (row) => (row.installment_amount == null ? null : row.pending_installments * row.installment_amount);

/* Ascending with a missing value last, as the server's ASC NULLS LAST. */
const nullsLast = (left, right, compare) => (left == null || right == null ? (left == null) - (right == null) : compare(left, right));
const byText = (left, right) => (left < right ? -1 : Number(left > right));

/* The server's calling order (queueOrderSql in schemeCalling.service.js):
   accounts with a pending installment first, then the group; a callback due
   by its promised date and an attempt to repeat by the oldest attempt; then a
   passed draw date first, the draw date with none last, the name and the
   task. Inside a draw date the accounts are therefore in calling order, and
   inside a group of one draw date in name order. */
const callingOrder = (day) => {
    const owing = (row) => (row.pending_installments == null ? 2 : Number(!(row.pending_installments > 0)));
    const promised = (row) => (row.latest_event_id == null && row.carried_call_status ? row.carried_follow_up_date : row.follow_up_date) || null;
    const attempt = (row) => (row.last_called_at ? Date.parse(row.last_called_at) : null);
    /* (pending > 0 AND draw date before today) DESC NULLS LAST: true, false, unknown. */
    const passed = (row) => {
        const pending = row.pending_installments == null ? null : row.pending_installments > 0;
        const before = row.draw_date ? row.draw_date < day : null;
        if (pending === false || before === false) return 1;
        return pending && before ? 0 : 2;
    };
    return (left, right) => owing(left) - owing(right)
        || QUEUE_GROUPS.indexOf(left.queue_group) - QUEUE_GROUPS.indexOf(right.queue_group)
        || (left.queue_group === 'callback_due' ? nullsLast(promised(left), promised(right), byText) : 0)
        || (left.queue_group === 'retry' ? nullsLast(attempt(left), attempt(right), (a, b) => a - b) : 0)
        || passed(left) - passed(right)
        || nullsLast(left.draw_date || null, right.draw_date || null, byText)
        || nullsLast(left.customer_name || null, right.customer_name || null, (a, b) => a.localeCompare(b, 'en'))
        || Number(left.task_id) - Number(right.task_id);
};

const matchesSearch = (row, q) => {
    if (!q) return true;
    const text = q.toLowerCase();
    return [row.customer_name, row.mobile, row.account_number].some((value) => String(value ?? '').toLowerCase().includes(text));
};

/* The draw dates of a list as the server sends them: one entry per date,
   earliest first, each with its number of accounts, and the number of
   accounts that have no draw date (a real 0 when every account has one). */
const drawDatesOf = (rows) => {
    const counts = new Map();
    rows.filter((row) => row.draw_date != null).forEach((row) => counts.set(row.draw_date, (counts.get(row.draw_date) || 0) + 1));
    return {
        dates: [...counts.keys()].sort().map((date) => ({ draw_date: date, accounts: counts.get(date) })),
        undated: rows.filter((row) => row.draw_date == null).length,
    };
};

/** GET /crm/scheme-calling. `rows` are every account of the register within
 *  the viewer's scope; `params` is the request's URLSearchParams. The Draw
 *  date filter (`drawDate`) narrows the rows, the total and the figures. The
 *  Call status filter (`queue`) narrows the rows and the total only:
 *  `pending` and `queue` describe the list without it. With `withDrawDates`
 *  the response carries `drawDates`, the draw dates of the same list without
 *  those two filters. extras: { scope, coverage, sync, register, editable,
 *  perPage }. A register that is not built, or a login the register cannot
 *  identify, has no rows and null figures and draw dates (never zeros). */
export const listBody = (rows, params, extras = {}) => {
    const scope = extras.scope || { kind: 'all', rso_emp_code: null, resolved: true };
    const register = extras.register || { built: true };
    const perPage = extras.perPage || 50;
    const day = istDay();
    const page = Number(params.get('page')) || 1;
    const blank = scope.resolved === false || register.built === false;
    const focus = params.get('customerId') && params.get('branchId');
    const drawDate = params.get('drawDate') || null;
    /* The list over every draw date: what the calendar of the Draw date filter counts. */
    const everyDraw = (blank ? [] : rows).filter((row) => {
        if (params.get('branchId') && String(row.branch_id) !== params.get('branchId')) return false;
        if (params.get('rso') === 'unassigned' && row.rso_emp_code != null) return false;
        if (params.get('rso') && params.get('rso') !== 'unassigned' && String(row.rso_emp_code) !== params.get('rso')) return false;
        if (focus && row.customer_id !== params.get('customerId')) return false;
        if (params.get('dueStatus') === 'pending' && !(row.pending_installments > 0)) return false;
        return matchesSearch(row, params.get('q'));
    }).map((row) => ({ ...row, pending_amount: pendingAmountOf(row), queue_group: queueGroupOf(row, day) }));
    const base = drawDate ? everyDraw.filter((row) => row.draw_date === drawDate) : everyDraw;
    const owing = base.filter((row) => row.pending_installments > 0);
    const priced = owing.filter((row) => row.pending_amount !== null);
    const group = params.get('queue');
    let listed = group ? base.filter((row) => row.queue_group === group) : base;
    if (params.get('order') === 'queue') {
        const order = callingOrder(day);
        listed = listed.map((row, index) => ({ row, index }))
            .sort((a, b) => order(a.row, b.row) || a.index - b.index)
            .map(({ row }) => row);
    }
    const count = (name) => owing.filter((row) => row.queue_group === name).length;
    return {
        rows: listed.slice((page - 1) * perPage, page * perPage),
        total: listed.length,
        /* As the server: an empty list is one page, never none. */
        pages: Math.max(1, Math.ceil(listed.length / perPage)),
        page,
        perPage,
        cycleMonth,
        editable: extras.editable ?? true,
        kpis: {
            total: listed.length, accounts_with_pending: owing.length, pending_installments: owing.reduce((sum, row) => sum + row.pending_installments, 0),
            overdue: 0, due_soon: 0, contacted: base.filter((row) => row.latest_event_id != null).length,
            untouched: base.filter((row) => row.latest_event_id == null).length, callbacks_due_today: count('callback_due'), callbacks_overdue: 0,
        },
        callbacks: { callbacks_due_today: count('callback_due'), callbacks_overdue: 0 },
        pending: blank ? null : {
            accounts: owing.length,
            customers: new Set(owing.map((row) => `${row.branch_id}/${row.customer_id}`)).size,
            installments: owing.reduce((sum, row) => sum + row.pending_installments, 0),
            amount: owing.length && !priced.length ? null : priced.reduce((sum, row) => sum + row.pending_amount, 0),
            amount_accounts: priced.length,
        },
        queue: blank ? null : Object.fromEntries(QUEUE_GROUPS.map((name) => [name, count(name)])),
        drawDate,
        drawDates: blank || !['1', 'true'].includes(params.get('withDrawDates')) ? null : drawDatesOf(everyDraw),
        register,
        scope,
        coverage: extras.coverage || { eligibleShowrooms: 1, coveredShowrooms: 1, missingShowrooms: [], complete: true },
        sync: extras.sync || { status: 'success', finished_at: `${istDay()}T05:20:00Z`, last_good_at: `${istDay()}T05:20:00Z` },
        contact_restriction_storage: 'configured',
    };
};

/** GET /crm/scheme-calling/:taskId/calls. The task carries neither
 *  pending_amount nor queue_group (the list adds those). extras:
 *  { call_history, siblings, customer360, editable, contact_masked }. */
export const callSheetBody = (task, extras = {}) => ({
    task,
    call_history: extras.call_history || [],
    siblings: extras.siblings || [],
    contact_masked: extras.contact_masked ?? false,
    editable: extras.editable ?? true,
    callable: !task.contact_restriction?.restricted,
    customer360: extras.customer360 ?? false,
});

/** A sibling line of a call sheet from a list row. */
export const siblingOf = (row) => ({
    task_id: row.task_id, scheme_group_id: row.scheme_group_id, account_number: row.account_number, scheme_type: row.scheme_type,
    installment_amount: row.installment_amount, pending_installments: row.pending_installments, pending_amount: pendingAmountOf(row),
    draw_date: row.draw_date, last_payment_date: row.last_payment_date,
});

/* ---------- The summary ---------- */

const ok = (value) => ({ state: 'ok', value });
const NO_ROWS = Object.freeze({ state: 'no_rows', value: null });
const NOT_OPEN = Object.freeze({ state: 'not_open', value: null });
/* Month cells are written newest first, like MONTHS. */
const months = (cells) => Object.fromEntries(MONTHS.map((month, index) => [month, cells[index]]));
const pending = (accounts, customers, installments, amount, called, amountAccounts = accounts) => ({
    accounts, customers, installments, amount, amount_accounts: amountAccounts, called,
});

const showroom = (branchId, code, name, state, figures, cells, more = {}) => ({
    branch_id: branchId, showroom_code: code, name, active_since: `${monthBack(30)}-01`, sells: true, on_roster: true, closed: false,
    state, stale: false, pending: figures, collection: months(cells), ...more,
});
const rso = (branchId, code, showroomName, empCode, name, figures, cells, more = {}) => ({
    branch_id: branchId, showroom_code: code, showroom_name: showroomName, rso_emp_code: empCode, rso_name: name, unassigned: false,
    on_roster: true, pending: figures, collection: months(cells), ...more,
});

/* Seven showrooms that between them show every case of the Showroom-wise
   tab: two covered ones (one with an amount that covers fewer accounts than
   it has), one whose figures are from the last refresh that had it (stale),
   one with no pending figures at all, one opened last month (so the months
   before read "—"), one that opens later, and a closed one that is off the
   roster. Collection rows that name no showroom make the eighth row. A
   warehouse never appears: it does not sell, and it has no figures. */
const SHOWROOMS = [
    showroom(901, 'CHK', 'Chowk', 'covered', pending(412, 301, 538, 2579000, 37), [ok(312500), ok(1845000), ok(1790500), ok(1620000)]),
    showroom(902, 'GMT', 'Gomti Nagar', 'covered', pending(356, 270, 441, 2140500, 22, 351), [ok(268000), ok(1512000), ok(1498500), ok(1433000)]),
    showroom(903, 'ALM', 'Alambagh', 'missing', pending(198, 160, 240, 987000, 5), [NO_ROWS, ok(905000), ok(880500), ok(861000)], { stale: true }),
    showroom(904, 'HZG', 'Hazratganj', 'missing', null, [NO_ROWS, ok(640000), ok(612500), ok(598000)]),
    showroom(905, 'IND', 'Indira Nagar', 'covered', pending(64, 58, 64, 192000, 9), [ok(41000), ok(95000), NOT_OPEN, NOT_OPEN],
        { active_since: `${monthBack(1)}-15` }),
    showroom(906, 'KNP', 'Kanpur Road', 'not_yet_open', null, [NOT_OPEN, NOT_OPEN, NOT_OPEN, NOT_OPEN], { active_since: istDay(40) }),
    showroom(910, 'AMB', 'Aminabad', null, null, [NO_ROWS, NO_ROWS, ok(210000), ok(388500)], { on_roster: false, closed: true }),
    showroom(null, null, 'Rows without a showroom', null, null, [NO_ROWS, ok(12500), NO_ROWS, NO_ROWS], { on_roster: false, active_since: null }),
];

/* The RSO rows add up to their showroom's row. CHK has accounts with no RSO
   (one "Unassigned" row); HZG's RSO has collection only; IND's RSO has no
   name in the source, so the server calls it "Emp 418". */
const RSOS = [
    rso(901, 'CHK', 'Chowk', 153, 'Asha Verma', pending(188, 140, 250, 1204000, 21), [ok(150000), ok(905000), ok(880000), ok(790000)]),
    rso(901, 'CHK', 'Chowk', 187, 'Rohit Singh', pending(160, 118, 208, 1010000, 14), [ok(112500), ok(700000), ok(690500), ok(630000)]),
    rso(901, 'CHK', 'Chowk', null, null, pending(64, 43, 80, 365000, 2), [ok(50000), ok(240000), ok(220000), ok(200000)], { unassigned: true }),
    rso(902, 'GMT', 'Gomti Nagar', 204, 'Pooja Mishra', pending(201, 150, 250, 1215500, 15, 198), [ok(158000), ok(842000), ok(828500), ok(803000)]),
    rso(902, 'GMT', 'Gomti Nagar', 221, 'Imran Khan', pending(155, 120, 191, 925000, 7, 153), [ok(110000), ok(670000), ok(670000), ok(630000)]),
    rso(903, 'ALM', 'Alambagh', 310, 'Neha Tiwari', pending(198, 160, 240, 987000, 5), [NO_ROWS, ok(905000), ok(880500), ok(861000)]),
    rso(904, 'HZG', 'Hazratganj', 402, 'Vivek Saxena', null, [NO_ROWS, ok(640000), ok(612500), ok(598000)]),
    rso(905, 'IND', 'Indira Nagar', 418, 'Emp 418', pending(64, 58, 64, 192000, 9), [ok(41000), ok(95000), NOT_OPEN, NOT_OPEN]),
    rso(910, 'AMB', 'Aminabad', 95, 'Sana Rizvi', null, [NO_ROWS, NO_ROWS, ok(210000), ok(388500)], { on_roster: false }),
    rso(null, null, null, 77, 'Emp 77', null, [NO_ROWS, ok(12500), NO_ROWS, NO_ROWS], { on_roster: false }),
];

const sum = (values) => values.reduce((total, value) => total + value, 0);

/* The grand totals the server reads from its own grouping row: every figure
   counted here is in a showroom row, so the rows add up to the totals. */
const totalsOf = (rows, own) => {
    const withFigures = rows.filter((row) => row.pending);
    const key = (name) => sum(withFigures.map((row) => row.pending[name]));
    return {
        pending: withFigures.length ? {
            accounts: key('accounts'), customers: key('customers'), installments: key('installments'), amount: key('amount'),
            amount_accounts: key('amount_accounts'), called: key('called'),
        } : null,
        collection: Object.fromEntries(MONTHS.map((month) => {
            const cells = rows.map((row) => ({ row, cell: row.collection[month] }));
            const withValue = cells.filter(({ cell }) => cell.state === 'ok');
            /* The server counts showrooms only: the row for collection
               without a showroom is in the month's value but in neither count. */
            const showrooms = cells.filter(({ row }) => row.branch_id !== null);
            const observed = showrooms.filter(({ cell }) => cell.state === 'ok');
            /* Showrooms that were open in the month or have rows in it. */
            const eligible = showrooms.filter(({ row, cell }) => cell.state === 'ok' || (row.on_roster && cell.state === 'no_rows' && row.state !== 'not_yet_open'));
            return [month, {
                value: withValue.length ? sum(withValue.map(({ cell }) => cell.value)) : null,
                observed_showrooms: own ? null : observed.length,
                eligible_showrooms: own ? null : eligible.length,
            }];
        })),
    };
};

const SUMMARY_BASE = {
    cycleMonth,
    businessDate: istDay(),
    timezone: 'Asia/Kolkata',
    months: MONTHS.map((month, index) => ({ month, so_far: index === 0 })),
    register: { built: true },
    sync: { status: 'success', finished_at: `${istDay()}T05:20:00Z`, last_good_at: `${istDay()}T05:20:00Z` },
    collection: { status: 'ok', synced_at: `${istDay()}T03:40:00Z` },
    basis: { pending_amount: 'pending_installments_times_installment_amount', collection: 'collection_value_month_total' },
};

/** GET /crm/scheme-calling/summary.
 *    'all'         an admin: every showroom and every RSO;
 *    'own'         the RSO Asha Verma (EMP 153, Chowk): own line, own figures;
 *    'unresolved'  an RSO login with no employee code: no rows, no totals. */
export const summaryBody = (kind = 'all') => {
    if (kind === 'unresolved') {
        return {
            ...SUMMARY_BASE,
            scope: { kind: 'own', rso_emp_code: null, resolved: false },
            coverage: { eligibleShowrooms: 1, coveredShowrooms: 1, missingShowrooms: [], complete: true },
            showrooms: [], rsos: [], totals: null,
        };
    }
    if (kind === 'own') {
        const line = RSOS[0];
        const ownShowroom = { ...SHOWROOMS[0], pending: line.pending, collection: line.collection };
        return {
            ...SUMMARY_BASE,
            scope: { kind: 'own', rso_emp_code: line.rso_emp_code, resolved: true },
            coverage: { eligibleShowrooms: 1, coveredShowrooms: 1, missingShowrooms: [], complete: true },
            showrooms: [ownShowroom], rsos: [line], totals: totalsOf([ownShowroom], true),
        };
    }
    return {
        ...SUMMARY_BASE,
        scope: { kind: 'all', rso_emp_code: null, resolved: true },
        coverage: { eligibleShowrooms: 5, coveredShowrooms: 3, missingShowrooms: [{ id: 903, code: 'ALM' }, { id: 904, code: 'HZG' }], complete: false },
        showrooms: SHOWROOMS, rsos: RSOS, totals: totalsOf(SHOWROOMS, false),
    };
};
