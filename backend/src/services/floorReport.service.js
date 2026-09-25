/* Floor gate report. Aggregates crm.floor_visits, crm.floor_roster, and
   crm.floor_gate_notes. No new tables. An RSO (role user) never receives
   this report — other people's walking counts stay on the live strip only. */

import { pool } from '../config/db.js';
import { FLOOR_SOURCES, GATE_ROLES, NOT_PURCHASED_LABELS, NOT_PURCHASED_REASONS } from './floorWheel.js';
import { exportPagination, exportRequested, operationalPagination, paged } from '../utils/pagination.js';

const fail = (status, message, code) => Object.assign(new Error(message), { status, code });

const HEAD_ROLES = new Set(['super_admin', 'admin']);
const VIEWS = new Set(['records', 'days', 'showrooms', 'rsos', 'sources', 'hours', 'mis']);
const SOURCE_LABELS = Object.freeze({
    gate: 'Gate',
    lead: 'Lead',
    reference: 'Reference',
    social: 'Instagram or Facebook',
    google: 'Google',
    old_customer: 'Old customer',
    wedding: 'Wedding or campaign',
    other: 'Other',
});
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 93;

const isDay = (value) => {
    if (!DAY_RE.test(String(value || ''))) return false;
    const stamp = Date.parse(`${value}T00:00:00Z`);
    return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === value;
};

const dayNumber = (value) => {
    const [year, month, day] = String(value).split('-').map(Number);
    return Date.UTC(year, month - 1, day) / 86_400_000;
};

/** A walking that counts: same rule as the live board's walkingCount. */
export const visitCountsAsWalking = (visit) => (
    visit?.counts_as_walking === true
    && visit?.status !== 'void'
    && visit?.status !== 'waiting_gate'
);

export const visitIsPersonal = (visit) => visit?.visit_kind === 'personal';
export const visitIsVoid = (visit) => visit?.status === 'void';
export const visitIsWaitingGate = (visit) => visit?.status === 'waiting_gate';
export const visitIsWaitingPersonal = (visit) => visit?.status === 'waiting_personal';
export const visitIsExceptionClose = (visit) => (
    visit?.status === 'closed' && Boolean(String(visit?.close_reason || '').trim())
);

const stamp = (value) => {
    const time = Date.parse(value || '');
    return Number.isFinite(time) ? time : null;
};

/** Open-to-close minutes are only known when both stamps exist and close is not earlier. */
export const visitWithCustomerMs = (visit) => {
    if (visit?.status !== 'closed') return null;
    const opened = stamp(visit.opened_at || visit.openedAt);
    const closed = stamp(visit.closed_at || visit.closedAt);
    if (opened == null || closed == null || closed < opened) return null;
    return closed - opened;
};

export const medianNumber = (values) => {
    const nums = (Array.isArray(values) ? values : []).filter((value) => Number.isFinite(value));
    if (!nums.length) return null;
    const sorted = [...nums].sort((left, right) => left - right);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

const meanNumber = (values) => {
    const nums = (Array.isArray(values) ? values : []).filter((value) => Number.isFinite(value));
    if (!nums.length) return null;
    return nums.reduce((sum, value) => sum + value, 0) / nums.length;
};

/** Purchase and kitty answers count only on a closed form that saved that answer. */
const closedAnswer = (visit, field) => visit?.status === 'closed' && typeof visit?.[field] === 'boolean';

const rateOf = (yes, no) => {
    const denom = yes + no;
    if (!denom) return { rate: null, recorded: 0 };
    return { rate: yes / denom, recorded: denom };
};

export const eachReportDay = (from, to) => {
    const days = [];
    let cursor = dayNumber(from);
    const end = dayNumber(to);
    while (cursor <= end) {
        days.push(new Date(cursor * 86_400_000).toISOString().slice(0, 10));
        cursor += 1;
    }
    return days;
};

/** Showroom-days in scope. A missing roster is unmarked, never a zero walking. */
export const showroomDayCoverage = (showrooms, from, to, markedKeys) => {
    const days = eachReportDay(from, to);
    const unmarkedByDay = new Map(days.map((day) => [day, []]));
    const unmarkedByBranch = new Map();
    let marked = 0;
    let unmarked = 0;
    for (const showroom of showrooms || []) {
        const branchId = Number(showroom.id);
        unmarkedByBranch.set(branchId, []);
        for (const day of days) {
            if (markedKeys?.has?.(`${branchId}:${day}`)) marked += 1;
            else {
                unmarked += 1;
                unmarkedByDay.get(day).push(showroom);
                unmarkedByBranch.get(branchId).push(day);
            }
        }
    }
    return { days, marked, unmarked, unmarkedByDay, unmarkedByBranch };
};

export const kolkataHour = (value) => {
    const time = stamp(value);
    if (time == null) return null;
    const hour = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Kolkata',
        hour: '2-digit',
        hourCycle: 'h23',
    }).format(new Date(time));
    const parsed = Number(hour);
    return Number.isInteger(parsed) && parsed >= 0 && parsed <= 23 ? parsed : null;
};

export const kolkataDay = (value) => {
    const time = stamp(value);
    if (time == null) return null;
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(new Date(time));
};

const blankFigures = (gateNotes = 0) => ({
    rosterMarked: false,
    present: null,
    walkings: null,
    personal: null,
    voids: null,
    waitingGate: null,
    waitingPersonal: null,
    exceptionCloses: null,
    purchasedYes: null,
    purchasedNo: null,
    kittyYes: null,
    kittyNo: null,
    purchaseRate: null,
    purchaseRecorded: null,
    kittyRate: null,
    kittyRecorded: null,
    averageWithCustomerMs: null,
    medianWithCustomerMs: null,
    withCustomerCount: null,
    averageWaitMs: null,
    waitCount: null,
    gateNotes: Number(gateNotes) || 0,
});

/** Build the KPI bag from visit rows that already belong to marked floor days.
    When the floor was never marked in the filter, every figure is null — not 0.
    Give does not store a time apart from arrival, so average wait stays unrecorded. */
export const summarizeFloorVisits = (visits, { rosterMarked, present = null, gateNotes = 0, from = null, to = null } = {}) => {
    if (!rosterMarked) return blankFigures(gateNotes);
    const rows = Array.isArray(visits) ? visits : [];
    const purchasedYes = rows.filter((visit) => closedAnswer(visit, 'purchased') && visit.purchased === true).length;
    const purchasedNo = rows.filter((visit) => closedAnswer(visit, 'purchased') && visit.purchased === false).length;
    const kittyYes = rows.filter((visit) => closedAnswer(visit, 'kitty_enrolled') && visit.kitty_enrolled === true).length;
    const kittyNo = rows.filter((visit) => closedAnswer(visit, 'kitty_enrolled') && visit.kitty_enrolled === false).length;
    const purchase = rateOf(purchasedYes, purchasedNo);
    const kitty = rateOf(kittyYes, kittyNo);
    const withCustomer = rows.map((visit) => {
        const duration = visitWithCustomerMs(visit);
        if (duration == null) return null;
        if (from && to) {
            const closedDay = kolkataDay(visit.closed_at || visit.closedAt);
            if (!closedDay || closedDay < from || closedDay > to) return null;
        }
        return duration;
    }).filter((value) => value != null);
    return {
        rosterMarked: true,
        present: Number.isFinite(Number(present)) ? Number(present) : 0,
        walkings: rows.filter(visitCountsAsWalking).length,
        personal: rows.filter(visitIsPersonal).length,
        voids: rows.filter(visitIsVoid).length,
        waitingGate: rows.filter(visitIsWaitingGate).length,
        waitingPersonal: rows.filter(visitIsWaitingPersonal).length,
        exceptionCloses: rows.filter(visitIsExceptionClose).length,
        purchasedYes,
        purchasedNo,
        kittyYes,
        kittyNo,
        purchaseRate: purchase.rate,
        purchaseRecorded: purchase.recorded,
        kittyRate: kitty.rate,
        kittyRecorded: kitty.recorded,
        averageWithCustomerMs: meanNumber(withCustomer),
        medianWithCustomerMs: medianNumber(withCustomer),
        withCustomerCount: withCustomer.length,
        averageWaitMs: null,
        waitCount: null,
        gateNotes: Number(gateNotes) || 0,
    };
};

export const parseFloorReportQuery = (query = {}, today) => {
    if (!isDay(today)) throw fail(500, 'The business day could not be read.', 'day');
    const from = String(query.from || today).trim();
    const to = String(query.to || today).trim();
    if (!isDay(from)) throw fail(422, 'Choose a valid start date.', 'from');
    if (!isDay(to)) throw fail(422, 'Choose a valid end date.', 'to');
    if (from > to) throw fail(422, 'Start date must be on or before end date.', 'from');
    if (to > today) throw fail(422, 'End date cannot be after today in India.', 'to');
    if (dayNumber(to) - dayNumber(from) + 1 > MAX_RANGE_DAYS) {
        throw fail(422, `Keep the date range within ${MAX_RANGE_DAYS} days.`, 'to');
    }
    const branchRaw = query.branch_id ?? query.branchId;
    let branchId = null;
    if (branchRaw != null && String(branchRaw).trim() !== '') {
        branchId = Number(branchRaw);
        if (!Number.isSafeInteger(branchId) || branchId <= 0) {
            throw fail(422, 'Choose a valid showroom.', 'branch');
        }
    }
    const employeeRaw = query.employee_id ?? query.employeeId;
    let employeeId = null;
    if (employeeRaw != null && String(employeeRaw).trim() !== '') {
        employeeId = Number(employeeRaw);
        if (!Number.isSafeInteger(employeeId) || employeeId <= 0) {
            throw fail(422, 'Choose a valid RSO.', 'employee');
        }
    }
    const view = String(query.view || 'records').trim() || 'records';
    if (!VIEWS.has(view)) throw fail(422, 'Choose a valid report view.', 'view');
    const source = String(query.source || '').trim();
    if (source && !FLOOR_SOURCES.includes(source)) throw fail(422, 'Choose a valid source.', 'source');
    /* A browser-built export reads EXPORT_PAGE_SIZE rows per request, so it
       does not rebuild the whole range once per fifty records. */
    const { page, perPage, limit, offset } = exportRequested(query.export)
        ? exportPagination(query)
        : operationalPagination(query);
    const pageOf = (value) => {
        const parsed = Number(value);
        return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 1;
    };
    return {
        from, to, branchId, employeeId, source: source || null, view,
        page, perPage, limit, offset, today,
        notesPage: pageOf(query.npage),
        closesPage: pageOf(query.cpage),
        repeatPage: pageOf(query.rpage),
        rangeIncludesToday: to === today,
    };
};

const businessDay = async (client = pool) => {
    const { rows } = await client.query(
        `SELECT to_char((NOW() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS day`);
    return rows[0].day;
};

const showroomsFor = async (user, client = pool) => {
    if (!GATE_ROLES.includes(user?.role)) throw fail(403, 'You do not have permission to do that.', 'role');
    const head = HEAD_ROLES.has(user.role);
    const ids = Array.isArray(user?.branch_ids) ? user.branch_ids.map(Number).filter((id) => id > 0) : [];
    if (!head && !ids.length) return [];
    const { rows } = await client.query(
        `SELECT id, code, name
           FROM core.v_active_branches
          WHERE is_active = TRUE
            AND active_since IS NOT NULL
            AND active_since <= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
            AND sells = TRUE
            AND ($1::boolean OR id = ANY($2::int[]))
          ORDER BY code`,
        [head, ids]);
    return rows;
};

const resolveBranches = async (user, branchId, client = pool) => {
    const showrooms = await showroomsFor(user, client);
    if (!showrooms.length) return { showrooms: [], branchIds: [] };
    if (branchId == null) return { showrooms, branchIds: showrooms.map((row) => Number(row.id)) };
    const match = showrooms.find((row) => Number(row.id) === Number(branchId));
    if (!match) throw fail(403, 'That showroom is not yours.', 'branch');
    return { showrooms: [match], branchIds: [Number(match.id)] };
};

const markedKeys = async (client, branchIds, from, to) => {
    if (!branchIds.length) return new Set();
    const { rows } = await client.query(
        `SELECT DISTINCT branch_id, to_char(roster_date, 'YYYY-MM-DD') AS day
           FROM crm.floor_roster
          WHERE branch_id = ANY($1::int[])
            AND roster_date BETWEEN $2::date AND $3::date`,
        [branchIds, from, to]);
    return new Set(rows.map((row) => `${row.branch_id}:${row.day}`));
};

const presentCount = async (client, branchIds, from, to, employeeId) => {
    if (!branchIds.length) return 0;
    const { rows } = await client.query(
        `SELECT COUNT(DISTINCT employee_id)::int AS n
           FROM crm.floor_roster
          WHERE branch_id = ANY($1::int[])
            AND roster_date BETWEEN $2::date AND $3::date
            AND present = TRUE
            AND ($4::int IS NULL OR employee_id = $4)`,
        [branchIds, from, to, employeeId]);
    return Number(rows[0]?.n) || 0;
};

const gateNoteCount = async (client, branchIds, from, to, employeeId) => {
    if (!branchIds.length) return 0;
    const { rows } = await client.query(
        `SELECT COUNT(*)::int AS n
           FROM crm.floor_gate_notes
          WHERE branch_id = ANY($1::int[])
            AND note_date BETWEEN $2::date AND $3::date
            AND ($4::int IS NULL OR requested_employee_id = $4)`,
        [branchIds, from, to, employeeId]);
    return Number(rows[0]?.n) || 0;
};

const loadVisits = async (client, branchIds, from, to, employeeId) => {
    if (!branchIds.length) return [];
    const { rows } = await client.query(
        `SELECT v.id, v.branch_id, to_char(v.visit_date, 'YYYY-MM-DD') AS visit_date,
                v.token_no, v.status, v.visit_kind, v.counts_as_walking,
                v.requested_employee_id, v.assigned_employee_id,
                v.consent_to_switch, v.customer_name, v.customer_mobile,
                v.purchased, v.kitty_enrolled, v.source, v.source_detail,
                v.close_reason, v.closed_by, v.closed_by_name, v.closed_at,
                v.opened_at, v.send_back_from_id, v.skipped_employee_id, v.empty_form,
                v.not_purchased_reason, v.not_purchased_note,
                b.code AS branch_code, b.name AS branch_name,
                assigned.full_name AS assigned_name, assigned.emp_code AS assigned_code,
                requested.full_name AS requested_name, requested.emp_code AS requested_code
           FROM crm.floor_visits v
           JOIN core.v_active_branches b ON b.id = v.branch_id
           LEFT JOIN hr.employees assigned ON assigned.id = v.assigned_employee_id
           LEFT JOIN hr.employees requested ON requested.id = v.requested_employee_id
          WHERE v.branch_id = ANY($1::int[])
            AND v.visit_date BETWEEN $2::date AND $3::date
            AND ($4::int IS NULL
                 OR v.assigned_employee_id = $4
                 OR v.requested_employee_id = $4)
          ORDER BY v.visit_date DESC, v.id DESC`,
        [branchIds, from, to, employeeId]);
    return rows;
};

const loadNotes = async (client, branchIds, from, to, employeeId) => {
    if (!branchIds.length) return [];
    const { rows } = await client.query(
        `SELECT n.id, n.branch_id, to_char(n.note_date, 'YYYY-MM-DD') AS note_date,
                n.customer_name, n.customer_mobile, n.requested_employee_id,
                n.recorded_by, n.recorded_by_name, n.recorded_at,
                b.code AS branch_code, b.name AS branch_name,
                e.full_name AS requested_name, e.emp_code AS requested_code
           FROM crm.floor_gate_notes n
           JOIN core.v_active_branches b ON b.id = n.branch_id
           JOIN hr.employees e ON e.id = n.requested_employee_id
          WHERE n.branch_id = ANY($1::int[])
            AND n.note_date BETWEEN $2::date AND $3::date
            AND ($4::int IS NULL OR n.requested_employee_id = $4)
          ORDER BY n.note_date DESC, n.id DESC`,
        [branchIds, from, to, employeeId]);
    return rows;
};

const yesNo = (value) => (value === true ? 'Yes' : value === false ? 'No' : 'Not recorded');

export const NO_REASON_LABEL = 'No reason recorded';

/** The RSO's reason on a closed "did not purchase" form. A form closed
    before the reason existed says so; it is never folded into another reason. */
export const notPurchasedLabel = (row) => {
    if (row?.status !== 'closed' || row?.purchased !== false) return null;
    const code = row.not_purchased_reason;
    if (!NOT_PURCHASED_LABELS[code]) return NO_REASON_LABEL;
    if (code === 'other') return String(row.not_purchased_note || '').trim() ? `Other: ${String(row.not_purchased_note).trim()}` : 'Other';
    return NOT_PURCHASED_LABELS[code];
};

const visitRecord = (row, marked) => ({
    id: `visit:${row.id}`,
    kind: 'visit',
    visitId: Number(row.id),
    day: row.visit_date,
    branchId: Number(row.branch_id),
    branchCode: row.branch_code,
    branchName: row.branch_name,
    token: row.token_no == null ? null : Number(row.token_no),
    status: row.status,
    visitKind: row.visit_kind,
    countsAsWalking: row.counts_as_walking === true,
    rosterMarked: marked,
    assignedId: row.assigned_employee_id == null ? null : Number(row.assigned_employee_id),
    assignedName: row.assigned_name || null,
    assignedCode: row.assigned_code || null,
    requestedId: row.requested_employee_id == null ? null : Number(row.requested_employee_id),
    requestedName: row.requested_name || null,
    requestedCode: row.requested_code || null,
    consent: row.consent_to_switch === true,
    customerName: row.customer_name || null,
    customerMobile: row.customer_mobile || null,
    purchased: row.purchased == null ? null : row.purchased === true,
    kittyEnrolled: row.kitty_enrolled == null ? null : row.kitty_enrolled === true,
    source: row.source || null,
    sourceDetail: row.source_detail || null,
    closeReason: row.close_reason || null,
    notPurchasedReason: row.not_purchased_reason || null,
    notPurchasedNote: row.not_purchased_note || null,
    notPurchasedLabel: notPurchasedLabel(row),
    closedByName: row.closed_by_name || null,
    closedAt: row.closed_at || null,
    openedAt: row.opened_at || null,
    emptyForm: row.empty_form === true,
    purchasedLabel: yesNo(row.purchased),
    kittyLabel: yesNo(row.kitty_enrolled),
    sourceLabel: row.source === 'other'
        ? (String(row.source_detail || '').trim() || 'Other')
        : (SOURCE_LABELS[row.source] || 'Not recorded'),
    withCustomerMs: visitWithCustomerMs(row),
    waitMs: null,
});

const noteRecord = (row) => ({
    id: `note:${row.id}`,
    kind: 'note',
    noteId: Number(row.id),
    day: row.note_date,
    branchId: Number(row.branch_id),
    branchCode: row.branch_code,
    branchName: row.branch_name,
    token: null,
    status: 'left',
    visitKind: 'note',
    countsAsWalking: false,
    rosterMarked: true,
    assignedId: null,
    assignedName: null,
    assignedCode: null,
    requestedId: Number(row.requested_employee_id),
    requestedName: row.requested_name || null,
    requestedCode: row.requested_code || null,
    consent: false,
    customerName: row.customer_name || null,
    customerMobile: row.customer_mobile || null,
    purchased: null,
    kittyEnrolled: null,
    source: null,
    sourceDetail: null,
    closeReason: null,
    closedByName: null,
    closedAt: null,
    openedAt: row.recorded_at || null,
    emptyForm: false,
    recordedByName: row.recorded_by_name || null,
    purchasedLabel: 'Not recorded',
    kittyLabel: 'Not recorded',
});

const sortRecords = (rows) => rows.sort((left, right) => (
    String(right.day).localeCompare(String(left.day))
    || String(right.openedAt || '').localeCompare(String(left.openedAt || ''))
    || String(right.id).localeCompare(String(left.id))
));

const emptyGroupMetrics = () => ({
    walkings: 0,
    personal: 0,
    voids: 0,
    waitingGate: 0,
    waitingPersonal: 0,
    exceptionCloses: 0,
    purchasedYes: 0,
    purchasedNo: 0,
    kittyYes: 0,
    kittyNo: 0,
    gateNotes: 0,
    present: 0,
    withCustomer: [],
});

const addVisitMetrics = (bag, visit) => {
    if (visitCountsAsWalking(visit)) bag.walkings += 1;
    if (visitIsPersonal(visit)) bag.personal += 1;
    if (visitIsVoid(visit)) bag.voids += 1;
    if (visitIsWaitingGate(visit)) bag.waitingGate += 1;
    if (visitIsWaitingPersonal(visit)) bag.waitingPersonal += 1;
    if (visitIsExceptionClose(visit)) bag.exceptionCloses += 1;
    if (closedAnswer(visit, 'purchased') && visit.purchased === true) bag.purchasedYes += 1;
    if (closedAnswer(visit, 'purchased') && visit.purchased === false) bag.purchasedNo += 1;
    if (closedAnswer(visit, 'kitty_enrolled') && visit.kitty_enrolled === true) bag.kittyYes += 1;
    if (closedAnswer(visit, 'kitty_enrolled') && visit.kitty_enrolled === false) bag.kittyNo += 1;
    const withCustomer = visitWithCustomerMs(visit);
    if (withCustomer != null) bag.withCustomer.push(withCustomer);
};

const freezeGroup = (bag, rosterMarked) => {
    if (!rosterMarked) return blankFigures(bag.gateNotes);
    const purchase = rateOf(Number(bag.purchasedYes) || 0, Number(bag.purchasedNo) || 0);
    const kitty = rateOf(Number(bag.kittyYes) || 0, Number(bag.kittyNo) || 0);
    const times = bag.withCustomer || [];
    return {
        rosterMarked: true,
        present: Number(bag.present) || 0,
        walkings: Number(bag.walkings) || 0,
        personal: Number(bag.personal) || 0,
        voids: Number(bag.voids) || 0,
        waitingGate: Number(bag.waitingGate) || 0,
        waitingPersonal: Number(bag.waitingPersonal) || 0,
        exceptionCloses: Number(bag.exceptionCloses) || 0,
        purchasedYes: Number(bag.purchasedYes) || 0,
        purchasedNo: Number(bag.purchasedNo) || 0,
        kittyYes: Number(bag.kittyYes) || 0,
        kittyNo: Number(bag.kittyNo) || 0,
        purchaseRate: purchase.rate,
        purchaseRecorded: purchase.recorded,
        kittyRate: kitty.rate,
        kittyRecorded: kitty.recorded,
        averageWithCustomerMs: meanNumber(times),
        medianWithCustomerMs: medianNumber(times),
        withCustomerCount: times.length,
        averageWaitMs: null,
        waitCount: null,
        gateNotes: Number(bag.gateNotes) || 0,
    };
};

const pageRows = (rows, page, perPage) => {
    const total = rows.length;
    const pages = Math.max(1, Math.ceil(total / perPage));
    const safePage = Math.min(Math.max(1, page), pages);
    const start = (safePage - 1) * perPage;
    return paged(rows.slice(start, start + perPage), total, { page: safePage, perPage });
};

/* ---------- Floor MIS (view 'mis') ----------
   Built only from roster-marked showroom-days. A customer is a visit that was
   not sent back (the send-back row is replaced by a new row for the same
   customer). A rate exists only when its denominator is a positive count of
   recorded answers; an open visit is never counted as "did not purchase". */

const WEEKDAY_LABELS = Object.freeze(['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']);
/* Monday first, the way the showrooms read a week. */
const WEEKDAY_ORDER = Object.freeze([1, 2, 3, 4, 5, 6, 0]);

export const weekdayOf = (day) => {
    if (!isDay(day)) return null;
    return new Date(`${day}T00:00:00Z`).getUTCDay();
};

/** Last ten digits of an Indian mobile, or null when fewer than ten digits exist. */
export const mobileKey = (value) => {
    const digits = String(value || '').replace(/\D/g, '');
    return digits.length >= 10 ? digits.slice(-10) : null;
};

/** Close reasons are free text: group by trimmed, lower-case, single-spaced text. */
export const reasonKey = (value) => String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();

const newMisBag = () => ({
    customers: 0,
    walkings: 0,
    personal: 0,
    open: 0,
    closed: 0,
    sentBack: 0,
    exceptionCloses: 0,
    purchasedYes: 0,
    purchasedNo: 0,
    kittyYes: 0,
    kittyNo: 0,
    times: [],
});

const addMisVisit = (bag, visit) => {
    if (visitIsVoid(visit)) {
        bag.sentBack += 1;
        return;
    }
    bag.customers += 1;
    if (visitCountsAsWalking(visit)) bag.walkings += 1;
    if (visitIsPersonal(visit)) bag.personal += 1;
    if (visit.status === 'closed') bag.closed += 1;
    else bag.open += 1;
    if (visitIsExceptionClose(visit)) bag.exceptionCloses += 1;
    if (closedAnswer(visit, 'purchased')) {
        if (visit.purchased === true) bag.purchasedYes += 1;
        else bag.purchasedNo += 1;
    }
    if (closedAnswer(visit, 'kitty_enrolled')) {
        if (visit.kitty_enrolled === true) bag.kittyYes += 1;
        else bag.kittyNo += 1;
    }
    const time = visitWithCustomerMs(visit);
    if (time != null) bag.times.push(time);
};

const freezeMis = (bag) => {
    const purchase = rateOf(bag.purchasedYes, bag.purchasedNo);
    const kitty = rateOf(bag.kittyYes, bag.kittyNo);
    return {
        customers: bag.customers,
        walkings: bag.walkings,
        personal: bag.personal,
        open: bag.open,
        closed: bag.closed,
        sentBack: bag.sentBack,
        exceptionCloses: bag.exceptionCloses,
        purchasedYes: bag.purchasedYes,
        purchasedNo: bag.purchasedNo,
        purchaseRate: purchase.rate,
        purchaseRecorded: purchase.recorded,
        kittyYes: bag.kittyYes,
        kittyNo: bag.kittyNo,
        kittyRate: kitty.rate,
        kittyRecorded: kitty.recorded,
        averageWithCustomerMs: meanNumber(bag.times),
        medianWithCustomerMs: medianNumber(bag.times),
        withCustomerCount: bag.times.length,
    };
};

const perDay = (count, days) => (days > 0 ? count / days : null);

/** Every MIS block from rows that already sit on roster-marked showroom-days.
    visits  crm.floor_visits rows (filters applied)
    notes   crm.floor_gate_notes rows (filters applied)
    roster  present rows { branch_id, day, employee_id, full_name, emp_code } — not RSO-filtered
    turns   counted walkings { branch_id, day, employee_id, walkings } — not RSO- or source-filtered
    marked  Set of 'branchId:day' keys that have a roster */
/** A walking band at this showroom in force at any time on this IST day.
    bands: { branch_id, employee_id, set_at, removed_at } from the history on
    crm.floor_rotation.walking_band. */
export const bandOnDay = (bands, branchId, employeeId, day) => (bands || []).some((band) => {
    if (Number(band.branch_id) !== Number(branchId) || Number(band.employee_id) !== Number(employeeId)) return false;
    const from = kolkataDay(band.set_at);
    if (!from || from > day) return false;
    const until = band.removed_at == null ? null : kolkataDay(band.removed_at);
    return until == null || until >= day;
});

export const buildFloorAnalysis = ({
    visits = [],
    notes = [],
    roster = [],
    turns = [],
    bands = [],
    showrooms = [],
    marked = new Set(),
    from,
    to,
    employeeId = null,
    repeatPage = 1,
    perPage = 50,
} = {}) => {
    const days = eachReportDay(from, to);
    const rosterMarked = marked.size > 0;
    const inMarked = (branchId, day) => marked.has(`${Number(branchId)}:${day}`);
    const rows = visits.filter((visit) => inMarked(visit.branch_id, visit.visit_date));
    const noteRows = notes.filter((note) => inMarked(note.branch_id, note.note_date));

    const total = newMisBag();
    for (const visit of rows) addMisVisit(total, visit);

    /* Daily trend: a day with no marked showroom has no figures at all. */
    const markedByDay = new Map(days.map((day) => [day, 0]));
    const markedByWeekday = new Map(WEEKDAY_ORDER.map((weekday) => [weekday, 0]));
    const markedByBranch = new Map();
    for (const key of marked) {
        const cut = key.indexOf(':');
        const branchId = Number(key.slice(0, cut));
        const day = key.slice(cut + 1);
        if (!markedByDay.has(day)) continue;
        markedByDay.set(day, markedByDay.get(day) + 1);
        const weekday = weekdayOf(day);
        markedByWeekday.set(weekday, (markedByWeekday.get(weekday) || 0) + 1);
        markedByBranch.set(branchId, (markedByBranch.get(branchId) || 0) + 1);
    }
    const dayBags = new Map(days.map((day) => [day, newMisBag()]));
    for (const visit of rows) {
        const bag = dayBags.get(visit.visit_date);
        if (bag) addMisVisit(bag, visit);
    }
    const daily = days.map((day) => {
        const markedShowrooms = markedByDay.get(day) || 0;
        return {
            day,
            weekday: weekdayOf(day),
            markedShowrooms,
            rosterMarked: markedShowrooms > 0,
            ...(markedShowrooms > 0 ? freezeMis(dayBags.get(day)) : { customers: null, purchasedYes: null, purchaseRate: null, kittyYes: null }),
        };
    });

    /* Hours of arrival (IST) and weekdays. A marked day with no arrival in an
       hour is a real zero for that hour. */
    const hourBags = Array.from({ length: 24 }, () => newMisBag());
    let hourUnknown = 0;
    const weekdayBags = new Map(WEEKDAY_ORDER.map((weekday) => [weekday, newMisBag()]));
    for (const visit of rows) {
        if (visitIsVoid(visit)) continue;
        const hour = kolkataHour(visit.opened_at);
        if (hour == null) hourUnknown += 1;
        else addMisVisit(hourBags[hour], visit);
        const weekday = weekdayOf(visit.visit_date);
        if (weekdayBags.has(weekday)) addMisVisit(weekdayBags.get(weekday), visit);
    }
    const markedShowroomDays = [...markedByDay.values()].reduce((sum, value) => sum + value, 0);
    const hours = hourBags.map((bag, hour) => ({
        hour,
        ...freezeMis(bag),
        perMarkedShowroomDay: rosterMarked ? perDay(bag.customers, markedShowroomDays) : null,
    }));
    const peak = rosterMarked && total.customers > 0
        ? hours.reduce((best, row) => (row.customers > best.customers ? row : best), hours[0])
        : null;
    const weekdays = WEEKDAY_ORDER.map((weekday) => {
        const markedDays = markedByWeekday.get(weekday) || 0;
        const frozen = freezeMis(weekdayBags.get(weekday));
        return {
            weekday,
            label: WEEKDAY_LABELS[weekday],
            markedShowroomDays: markedDays,
            ...(markedDays > 0 ? frozen : { customers: null, purchasedYes: null, purchaseRate: null }),
            perMarkedShowroomDay: markedDays > 0 ? perDay(frozen.customers, markedDays) : null,
        };
    });

    /* Close-incomplete reasons: written by a manager, a separate group from
       the RSO's reason for a plain "No" (below). */
    const reasonMap = new Map();
    let closedNoAnswer = 0;
    for (const visit of rows) {
        if (visit.status !== 'closed') continue;
        if (visitIsExceptionClose(visit)) {
            const key = reasonKey(visit.close_reason);
            const entry = reasonMap.get(key) || { key, label: String(visit.close_reason).trim().replace(/\s+/g, ' '), count: 0, purchasedYes: 0, purchasedNo: 0 };
            entry.count += 1;
            if (closedAnswer(visit, 'purchased')) {
                if (visit.purchased === true) entry.purchasedYes += 1;
                else entry.purchasedNo += 1;
            }
            reasonMap.set(key, entry);
        }
        if (!closedAnswer(visit, 'purchased')) closedNoAnswer += 1;
    }
    const reasons = [...reasonMap.values()]
        .sort((left, right) => right.count - left.count || left.label.localeCompare(right.label, 'en', { sensitivity: 'base' }))
        .map((entry) => ({
            ...entry,
            share: total.exceptionCloses > 0 ? entry.count / total.exceptionCloses : null,
        }));
    /* Why not purchased, as the RSO picked it on close. Share is of closed
       forms answered "did not purchase". A form closed before the reason
       existed stays its own "No reason recorded" row. */
    const notBoughtMap = new Map([...NOT_PURCHASED_REASONS, 'missing'].map((code) => [code, {
        key: code,
        label: code === 'missing' ? NO_REASON_LABEL : NOT_PURCHASED_LABELS[code],
        count: 0,
        notes: new Map(),
    }]));
    for (const visit of rows) {
        if (!closedAnswer(visit, 'purchased') || visit.purchased !== false) continue;
        const code = NOT_PURCHASED_LABELS[visit.not_purchased_reason] ? visit.not_purchased_reason : 'missing';
        const entry = notBoughtMap.get(code);
        entry.count += 1;
        if (code === 'other') {
            const text = String(visit.not_purchased_note || '').trim().replace(/\s+/g, ' ');
            const key = reasonKey(text);
            const note = entry.notes.get(key) || { label: text || 'Not written', count: 0 };
            note.count += 1;
            entry.notes.set(key, note);
        }
    }
    const notPurchasedReasons = [...notBoughtMap.values()]
        .filter((entry) => entry.count > 0)
        .sort((left, right) => (left.key === 'missing') - (right.key === 'missing') || right.count - left.count
            || NOT_PURCHASED_REASONS.indexOf(left.key) - NOT_PURCHASED_REASONS.indexOf(right.key))
        .map((entry) => ({
            key: entry.key,
            label: entry.label,
            count: entry.count,
            share: total.purchasedNo > 0 ? entry.count / total.purchasedNo : null,
            notes: [...entry.notes.values()].sort((left, right) => right.count - left.count || left.label.localeCompare(right.label)),
        }));
    const outcomes = {
        closed: total.closed,
        purchased: total.purchasedYes,
        notPurchased: total.purchasedNo,
        closedNoAnswer,
        open: total.open,
        sentBack: total.sentBack,
        exceptionCloses: total.exceptionCloses,
        purchaseRate: freezeMis(total).purchaseRate,
        notPurchasedShare: total.purchasedYes + total.purchasedNo > 0
            ? total.purchasedNo / (total.purchasedYes + total.purchasedNo)
            : null,
        notPurchasedReasons,
        notPurchasedNoReason: notBoughtMap.get('missing').count,
        reasons,
    };

    /* Source. 'missing' collects customers whose form has no source yet. */
    const sourceBags = new Map();
    const detailBags = new Map();
    for (const visit of rows) {
        if (visitIsVoid(visit)) continue;
        const code = SOURCE_LABELS[visit.source] ? visit.source : 'missing';
        if (!sourceBags.has(code)) sourceBags.set(code, newMisBag());
        addMisVisit(sourceBags.get(code), visit);
        if (code === 'other') {
            const detail = String(visit.source_detail || '').trim().replace(/\s+/g, ' ');
            const key = detail ? detail.toLowerCase() : '';
            if (!detailBags.has(key)) detailBags.set(key, { label: detail || 'Not written', bag: newMisBag() });
            addMisVisit(detailBags.get(key).bag, visit);
        }
    }
    const sourceRecorded = [...sourceBags.entries()]
        .filter(([code]) => code !== 'missing')
        .reduce((sum, [, bag]) => sum + bag.customers, 0);
    const sources = [...sourceBags.entries()]
        .map(([code, bag]) => ({
            source: code,
            label: code === 'missing' ? 'Not recorded' : SOURCE_LABELS[code],
            ...freezeMis(bag),
            share: code !== 'missing' && sourceRecorded > 0 ? bag.customers / sourceRecorded : null,
            details: code === 'other'
                ? [...detailBags.values()]
                    .map((entry) => ({ label: entry.label, ...freezeMis(entry.bag) }))
                    .sort((left, right) => right.customers - left.customers || left.label.localeCompare(right.label))
                : [],
        }))
        .sort((left, right) => (left.source === 'missing') - (right.source === 'missing')
            || right.customers - left.customers
            || left.label.localeCompare(right.label));

    /* Salesperson performance, turn fairness, and asked-by-name loyalty. */
    const people = new Map();
    const person = (id, name, code) => {
        if (id == null) return null;
        const key = Number(id);
        if (!Number.isSafeInteger(key) || key <= 0) return null;
        if (!people.has(key)) {
            people.set(key, {
                employeeId: key,
                name: name || null,
                empCode: code || null,
                served: newMisBag(),
                presentDays: 0,
                walkingDays: 0,
                keptOffDays: 0,
                turnsActual: 0,
                turnsExpected: 0,
                askedTotal: 0,
                askedServed: 0,
                askedSwitched: 0,
                askedAbsentOther: 0,
                askedWaiting: 0,
                askedLeft: 0,
                askedPurchasedYes: 0,
                askedPurchasedNo: 0,
            });
        }
        const entry = people.get(key);
        if (!entry.name && name) entry.name = name;
        if (!entry.empCode && code) entry.empCode = code;
        return entry;
    };
    for (const visit of rows) {
        const served = person(visit.assigned_employee_id, visit.assigned_name, visit.assigned_code);
        if (served) addMisVisit(served.served, visit);
        if (visitIsPersonal(visit) && !visitIsVoid(visit) && visit.requested_employee_id != null) {
            const asked = person(visit.requested_employee_id, visit.requested_name, visit.requested_code);
            if (!asked) continue;
            asked.askedTotal += 1;
            const assigned = visit.assigned_employee_id == null ? null : Number(visit.assigned_employee_id);
            if (assigned === asked.employeeId) {
                asked.askedServed += 1;
                if (closedAnswer(visit, 'purchased')) {
                    if (visit.purchased === true) asked.askedPurchasedYes += 1;
                    else asked.askedPurchasedNo += 1;
                }
            } else if (assigned == null) asked.askedWaiting += 1;
            else if (visit.consent_to_switch === true) asked.askedSwitched += 1;
            else asked.askedAbsentOther += 1;
        }
    }
    for (const note of noteRows) {
        const asked = person(note.requested_employee_id, note.requested_name, note.requested_code);
        if (!asked) continue;
        asked.askedTotal += 1;
        asked.askedLeft += 1;
    }

    /* Fairness (owner decision 24-Sep-2026): on each marked showroom-day the
       counted walkings are split evenly among the RSOs who were in AND taking
       walk-ins that day. "No walking" that day, or a walking band in force at
       any time that day, keeps an RSO out of the split. Personal visits never
       count as walkings, so they are not turns. The sum is the fair share. */
    const presentByKey = new Map();
    let unsharedWalkings = 0;
    for (const row of roster) {
        const day = row.day;
        if (!inMarked(row.branch_id, day)) continue;
        const key = `${Number(row.branch_id)}:${day}`;
        if (!presentByKey.has(key)) presentByKey.set(key, new Set());
        const entry = person(row.employee_id, row.full_name, row.emp_code);
        if (entry) entry.presentDays += 1;
        if (row.no_walking === true || bandOnDay(bands, row.branch_id, row.employee_id, day)) {
            if (entry) entry.keptOffDays += 1;
            continue;
        }
        presentByKey.get(key).add(Number(row.employee_id));
        if (entry) entry.walkingDays += 1;
    }
    const walkingsByKey = new Map();
    for (const row of turns) {
        if (!inMarked(row.branch_id, row.day)) continue;
        const key = `${Number(row.branch_id)}:${row.day}`;
        const count = Number(row.walkings) || 0;
        walkingsByKey.set(key, (walkingsByKey.get(key) || 0) + count);
        const entry = person(row.employee_id, null, null);
        if (entry) entry.turnsActual += count;
    }
    for (const [key, present] of presentByKey) {
        const walkings = walkingsByKey.get(key) || 0;
        if (!present.size) {
            unsharedWalkings += walkings;
            continue;
        }
        for (const id of present) {
            const entry = people.get(id);
            if (entry) entry.turnsExpected += walkings / present.size;
        }
    }

    const rsos = [...people.values()]
        .filter((entry) => employeeId == null || entry.employeeId === Number(employeeId))
        .filter((entry) => entry.presentDays > 0 || entry.served.customers > 0 || entry.served.sentBack > 0
            || entry.askedTotal > 0 || entry.turnsActual > 0)
        .map((entry) => {
            const served = freezeMis(entry.served);
            const askedAnswered = entry.askedPurchasedYes + entry.askedPurchasedNo;
            return {
                id: entry.employeeId,
                employeeId: entry.employeeId,
                name: entry.name,
                empCode: entry.empCode,
                ...served,
                closedIncomplete: served.exceptionCloses,
                presentDays: entry.presentDays,
                walkingDays: entry.walkingDays,
                keptOffDays: entry.keptOffDays,
                turnsActual: entry.turnsActual,
                turnsExpected: entry.presentDays > 0 ? entry.turnsExpected : null,
                turnsGap: entry.presentDays > 0 ? entry.turnsActual - entry.turnsExpected : null,
                turnsPerPresentDay: entry.presentDays > 0 ? entry.turnsActual / entry.presentDays : null,
                askedTotal: entry.askedTotal,
                askedServed: entry.askedServed,
                askedSwitched: entry.askedSwitched,
                askedAbsentOther: entry.askedAbsentOther,
                askedWaiting: entry.askedWaiting,
                askedLeft: entry.askedLeft,
                askedPurchaseRate: askedAnswered > 0 ? entry.askedPurchasedYes / askedAnswered : null,
                askedPurchaseRecorded: askedAnswered,
            };
        })
        .sort((left, right) => String(left.name || '').localeCompare(String(right.name || ''), 'en', { sensitivity: 'base' })
            || String(left.empCode || '').localeCompare(String(right.empCode || ''))
            || left.employeeId - right.employeeId);

    /* Repeat visitors inside the range, matched on the last ten mobile digits. */
    const byMobile = new Map();
    for (const visit of rows) {
        if (visitIsVoid(visit)) continue;
        const key = mobileKey(visit.customer_mobile);
        if (!key) continue;
        const entry = byMobile.get(key) || {
            mobile: key, name: null, visits: 0, days: new Set(), branches: new Set(), rsos: new Set(),
            purchasedYes: 0, purchasedNo: 0, lastDay: null, lastAt: null,
        };
        entry.visits += 1;
        entry.days.add(visit.visit_date);
        if (visit.branch_code) entry.branches.add(visit.branch_code);
        if (visit.assigned_name) entry.rsos.add(visit.assigned_name);
        if (closedAnswer(visit, 'purchased')) {
            if (visit.purchased === true) entry.purchasedYes += 1;
            else entry.purchasedNo += 1;
        }
        const at = String(visit.opened_at || '');
        if (!entry.lastDay || visit.visit_date > entry.lastDay || (visit.visit_date === entry.lastDay && at > entry.lastAt)) {
            entry.lastDay = visit.visit_date;
            entry.lastAt = at;
            if (String(visit.customer_name || '').trim()) entry.name = String(visit.customer_name).trim();
        } else if (!entry.name && String(visit.customer_name || '').trim()) {
            entry.name = String(visit.customer_name).trim();
        }
        byMobile.set(key, entry);
    }
    const repeatRows = [...byMobile.values()]
        .filter((entry) => entry.visits >= 2)
        .sort((left, right) => right.visits - left.visits
            || String(right.lastDay).localeCompare(String(left.lastDay))
            || left.mobile.localeCompare(right.mobile))
        .map((entry, index) => ({
            id: `repeat:${index + 1}`,
            /* Only the last four digits leave the server in this list. */
            mobile: `••••••${entry.mobile.slice(-4)}`,
            name: entry.name,
            visits: entry.visits,
            days: entry.days.size,
            lastDay: entry.lastDay,
            showrooms: [...entry.branches].sort(),
            rsos: [...entry.rsos].sort((left, right) => left.localeCompare(right)),
            purchasedYes: entry.purchasedYes,
            purchasedNo: entry.purchasedNo,
        }));
    const repeat = {
        customersWithMobile: byMobile.size,
        customersWithoutMobile: rows.filter((visit) => !visitIsVoid(visit) && !mobileKey(visit.customer_mobile)).length,
        repeatCustomers: repeatRows.length,
        repeatVisits: repeatRows.reduce((sum, row) => sum + row.visits, 0),
        list: pageRows(repeatRows, repeatPage, perPage),
    };

    /* Showroom comparison. */
    const branchBags = new Map(showrooms.map((row) => [Number(row.id), newMisBag()]));
    for (const visit of rows) {
        const bag = branchBags.get(Number(visit.branch_id));
        if (bag) addMisVisit(bag, visit);
    }
    const gateNotesByBranch = new Map();
    for (const note of noteRows) {
        gateNotesByBranch.set(Number(note.branch_id), (gateNotesByBranch.get(Number(note.branch_id)) || 0) + 1);
    }
    const showroomRows = showrooms
        .map((row) => {
            const id = Number(row.id);
            const markedDays = markedByBranch.get(id) || 0;
            const frozen = freezeMis(branchBags.get(id) || newMisBag());
            return {
                id,
                branchId: id,
                branchCode: row.code,
                branchName: row.name,
                markedDays,
                unmarkedDays: days.length - markedDays,
                rosterMarked: markedDays > 0,
                ...(markedDays > 0 ? frozen : {
                    ...Object.fromEntries(Object.keys(frozen).map((key) => [key, null])),
                }),
                gateNotes: markedDays > 0 ? (gateNotesByBranch.get(id) || 0) : null,
                customersPerMarkedDay: markedDays > 0 ? perDay(frozen.customers, markedDays) : null,
            };
        })
        .sort((left, right) => String(left.branchCode).localeCompare(String(right.branchCode)));

    return {
        rosterMarked,
        markedShowroomDays,
        totalShowroomDays: days.length * showrooms.length,
        totals: rosterMarked ? { ...freezeMis(total), gateNotes: noteRows.length } : null,
        daily,
        hours,
        hourUnknown,
        peakHour: peak ? peak.hour : null,
        weekdays,
        outcomes: rosterMarked ? outcomes : null,
        sources: rosterMarked ? sources : [],
        sourceRecorded,
        rsos: rosterMarked ? rsos : [],
        unsharedWalkings: rosterMarked ? unsharedWalkings : null,
        repeat: rosterMarked ? repeat : null,
        showrooms: showroomRows,
    };
};

const loadPresentRoster = async (client, branchIds, from, to) => {
    if (!branchIds.length) return [];
    const { rows } = await client.query(
        `SELECT r.branch_id, to_char(r.roster_date, 'YYYY-MM-DD') AS day, r.employee_id,
                r.no_walking, e.full_name, e.emp_code
           FROM crm.floor_roster r
           LEFT JOIN hr.employees e ON e.id = r.employee_id
          WHERE r.branch_id = ANY($1::int[])
            AND r.roster_date BETWEEN $2::date AND $3::date
            AND r.present = TRUE`,
        [branchIds, from, to]);
    return rows;
};

/* Counted walkings per showroom-day and RSO, same rule as visitCountsAsWalking.
   Not narrowed by RSO or source: the even share needs the whole floor. */
const loadTurns = async (client, branchIds, from, to) => {
    if (!branchIds.length) return [];
    const { rows } = await client.query(
        `SELECT branch_id, to_char(visit_date, 'YYYY-MM-DD') AS day,
                assigned_employee_id AS employee_id, COUNT(*)::int AS walkings
           FROM crm.floor_visits
          WHERE branch_id = ANY($1::int[])
            AND visit_date BETWEEN $2::date AND $3::date
            AND counts_as_walking = TRUE
            AND status NOT IN ('void', 'waiting_gate')
            AND assigned_employee_id IS NOT NULL
          GROUP BY branch_id, visit_date, assigned_employee_id`,
        [branchIds, from, to]);
    return rows;
};

/* Every walking band ever set at these showrooms, one row per change. */
const loadBands = async (client, branchIds) => {
    if (!branchIds.length) return [];
    const { rows } = await client.query(
        `SELECT branch_id, walking_band FROM crm.floor_rotation WHERE branch_id = ANY($1::int[])`,
        [branchIds]);
    return rows.flatMap((row) => (Array.isArray(row.walking_band) ? row.walking_band : []).map((entry) => ({
        branch_id: Number(row.branch_id),
        employee_id: Number(entry?.employee_id),
        set_at: entry?.set_at || null,
        removed_at: entry?.removed_at || null,
    }))).filter((band) => Number.isSafeInteger(band.employee_id) && band.employee_id > 0 && band.set_at);
};

export const listFloorReportPeople = async (user, branchId) => {
    if (!GATE_ROLES.includes(user?.role)) throw fail(403, 'You do not have permission to do that.', 'role');
    const today = await businessDay();
    const wanted = branchId == null || String(branchId).trim() === ''
        ? null
        : Number(branchId);
    if (wanted != null && (!Number.isSafeInteger(wanted) || wanted <= 0)) {
        throw fail(422, 'Choose a valid showroom.', 'branch');
    }
    const { branchIds } = await resolveBranches(user, wanted);
    if (!branchIds.length) return { people: [] };
    const { rows } = await pool.query(
        `SELECT DISTINCT e.id, e.full_name, e.emp_code
           FROM hr.employees e
           JOIN core.v_active_branches b
             ON b.is_active = TRUE
            AND b.sells = TRUE
            AND b.active_since IS NOT NULL
            AND b.active_since <= $2::date
            AND b.id = ANY($1::int[])
            AND b.id = ANY(e.branch_ids)
          WHERE e.role = 'user' AND e.is_active = TRUE
          ORDER BY e.full_name, e.emp_code, e.id`,
        [branchIds, today]);
    return {
        people: rows.map((row) => ({
            id: Number(row.id),
            name: row.full_name,
            empCode: row.emp_code,
        })),
    };
};

export const getFloorReport = async (user, query = {}) => {
    if (!GATE_ROLES.includes(user?.role)) throw fail(403, 'You do not have permission to do that.', 'role');
    const today = await businessDay();
    const filters = parseFloorReportQuery(query, today);
    const { showrooms, branchIds } = await resolveBranches(user, filters.branchId);
    const marked = await markedKeys(pool, branchIds, filters.from, filters.to);
    const rosterMarked = marked.size > 0;
    const present = rosterMarked
        ? await presentCount(pool, branchIds, filters.from, filters.to, filters.employeeId)
        : null;
    const notesTotal = filters.source
        ? 0
        : await gateNoteCount(pool, branchIds, filters.from, filters.to, filters.employeeId);
    const visits = (await loadVisits(pool, branchIds, filters.from, filters.to, filters.employeeId))
        .filter((visit) => !filters.source || visit.source === filters.source);
    const notes = filters.source
        ? []
        : await loadNotes(pool, branchIds, filters.from, filters.to, filters.employeeId);
    const coverage = showroomDayCoverage(showrooms, filters.from, filters.to, marked);
    const markedVisits = visits.filter((visit) => marked.has(`${visit.branch_id}:${visit.visit_date}`));
    const summary = {
        ...summarizeFloorVisits(markedVisits, {
            rosterMarked,
            present,
            gateNotes: notesTotal,
            from: filters.from,
            to: filters.to,
        }),
        showroomsMarked: coverage.marked,
        showroomsUnmarked: coverage.unmarked,
        waitingLabel: filters.rangeIncludesToday ? 'Still open' : 'At the end of the range',
    };

    const visitRecords = sortRecords(visits.map((row) => visitRecord(row, marked.has(`${row.branch_id}:${row.visit_date}`))));
    const noteRecords = sortRecords(notes.map(noteRecord));
    const exceptionRecords = visitRecords.filter((row) => row.status === 'closed' && row.closeReason);

    let rows;
    let analysis;
    if (filters.view === 'mis') {
        const [roster, turns, bands] = rosterMarked
            ? await Promise.all([
                loadPresentRoster(pool, branchIds, filters.from, filters.to),
                loadTurns(pool, branchIds, filters.from, filters.to),
                loadBands(pool, branchIds),
            ])
            : [[], [], []];
        analysis = buildFloorAnalysis({
            visits: markedVisits,
            notes,
            roster,
            turns,
            bands,
            showrooms,
            marked,
            from: filters.from,
            to: filters.to,
            employeeId: filters.employeeId,
            repeatPage: filters.repeatPage,
            perPage: filters.perPage,
        });
        rows = pageRows(analysis.rsos, filters.page, filters.perPage);
    } else if (filters.view === 'records') {
        rows = pageRows(visitRecords, filters.page, filters.perPage);
    } else if (filters.view === 'days') {
        const byDay = new Map();
        for (const key of marked) {
            const day = key.slice(key.indexOf(':') + 1);
            if (!byDay.has(day)) byDay.set(day, { day, ...emptyGroupMetrics(), marked: true });
        }
        for (const visit of markedVisits) {
            const bag = byDay.get(visit.visit_date) || { day: visit.visit_date, ...emptyGroupMetrics(), marked: true };
            addVisitMetrics(bag, visit);
            byDay.set(visit.visit_date, bag);
        }
        for (const note of notes) {
            const bag = byDay.get(note.note_date) || { day: note.note_date, ...emptyGroupMetrics(), marked: marked.has(`${note.branch_id}:${note.note_date}`) };
            bag.gateNotes += 1;
            byDay.set(note.note_date, bag);
        }
        if (rosterMarked) {
            const { rows: presentRows } = await pool.query(
                `SELECT to_char(roster_date, 'YYYY-MM-DD') AS day,
                        COUNT(*) FILTER (WHERE present)::int AS present
                   FROM crm.floor_roster
                  WHERE branch_id = ANY($1::int[])
                    AND roster_date BETWEEN $2::date AND $3::date
                    AND ($4::int IS NULL OR employee_id = $4)
                  GROUP BY roster_date`,
                [branchIds, filters.from, filters.to, filters.employeeId]);
            for (const row of presentRows) {
                const bag = byDay.get(row.day) || { day: row.day, ...emptyGroupMetrics(), marked: true };
                bag.present = Number(row.present) || 0;
                bag.marked = true;
                byDay.set(row.day, bag);
            }
        }
        const dayRows = coverage.days
            .map((day) => {
                const bag = byDay.get(day) || { day, ...emptyGroupMetrics(), marked: false };
                const unmarked = coverage.unmarkedByDay.get(day) || [];
                const dayMarked = showrooms.length > 0 && unmarked.length < showrooms.length;
                return {
                    id: day,
                    day,
                    unmarkedShowrooms: unmarked.length,
                    ...freezeGroup(bag, dayMarked),
                };
            })
            .sort((left, right) => String(right.day).localeCompare(String(left.day)));
        rows = pageRows(dayRows, filters.page, filters.perPage);
    } else if (filters.view === 'showrooms') {
        const byBranch = new Map(showrooms.map((row) => [Number(row.id), {
            id: Number(row.id),
            branchId: Number(row.id),
            branchCode: row.code,
            branchName: row.name,
            ...emptyGroupMetrics(),
            marked: false,
        }]));
        for (const key of marked) {
            const branchId = Number(key.slice(0, key.indexOf(':')));
            const bag = byBranch.get(branchId);
            if (bag) bag.marked = true;
        }
        for (const visit of markedVisits) {
            const bag = byBranch.get(Number(visit.branch_id));
            if (bag) addVisitMetrics(bag, visit);
        }
        for (const note of notes) {
            const bag = byBranch.get(Number(note.branch_id));
            if (bag) bag.gateNotes += 1;
        }
        if (rosterMarked) {
            const { rows: presentRows } = await pool.query(
                `SELECT branch_id, COUNT(*) FILTER (WHERE present)::int AS present
                   FROM crm.floor_roster
                  WHERE branch_id = ANY($1::int[])
                    AND roster_date BETWEEN $2::date AND $3::date
                    AND ($4::int IS NULL OR employee_id = $4)
                  GROUP BY branch_id`,
                [branchIds, filters.from, filters.to, filters.employeeId]);
            for (const row of presentRows) {
                const bag = byBranch.get(Number(row.branch_id));
                if (bag) bag.present = Number(row.present) || 0;
            }
        }
        const showroomRows = [...byBranch.values()]
            .sort((left, right) => String(left.branchCode).localeCompare(String(right.branchCode)))
            .map((bag) => {
                const unmarkedDays = coverage.unmarkedByBranch.get(bag.branchId) || [];
                const anyMarked = unmarkedDays.length < coverage.days.length;
                return {
                    id: bag.branchId,
                    branchId: bag.branchId,
                    branchCode: bag.branchCode,
                    branchName: bag.branchName,
                    unmarkedDays: unmarkedDays.length,
                    ...freezeGroup(bag, anyMarked && bag.marked),
                };
            });
        rows = pageRows(showroomRows, filters.page, filters.perPage);
    } else if (filters.view === 'rsos') {
        const byRso = new Map();
        const touch = (id, name, code) => {
            if (!id) return null;
            const key = Number(id);
            if (!byRso.has(key)) {
                byRso.set(key, {
                    id: key,
                    employeeId: key,
                    name: name || null,
                    empCode: code || null,
                    ...emptyGroupMetrics(),
                    marked: false,
                });
            }
            return byRso.get(key);
        };
        for (const visit of markedVisits) {
            const bag = touch(visit.assigned_employee_id, visit.assigned_name, visit.assigned_code)
                || touch(visit.requested_employee_id, visit.requested_name, visit.requested_code);
            if (bag) addVisitMetrics(bag, visit);
        }
        for (const note of notes) {
            const bag = touch(note.requested_employee_id, note.requested_name, note.requested_code);
            if (bag) bag.gateNotes += 1;
        }
        if (rosterMarked) {
            const { rows: presentRows } = await pool.query(
                `SELECT employee_id, COUNT(*) FILTER (WHERE present)::int AS present
                   FROM crm.floor_roster
                  WHERE branch_id = ANY($1::int[])
                    AND roster_date BETWEEN $2::date AND $3::date
                    AND ($4::int IS NULL OR employee_id = $4)
                  GROUP BY employee_id`,
                [branchIds, filters.from, filters.to, filters.employeeId]);
            for (const row of presentRows) {
                const bag = touch(row.employee_id, null, null);
                if (bag) bag.present = Number(row.present) || 0;
            }
        }
        const rsoRows = [...byRso.values()]
            .sort((left, right) => String(left.name || '').localeCompare(String(right.name || ''), 'en', { sensitivity: 'base' })
                || String(left.empCode || '').localeCompare(String(right.empCode || ''))
                || left.employeeId - right.employeeId)
            .filter((bag) => bag.present > 0 || bag.walkings > 0 || bag.personal > 0 || bag.gateNotes > 0)
            .map((bag) => {
                const onFloor = bag.present > 0;
                const frozen = freezeGroup(bag, onFloor || bag.walkings > 0 || bag.personal > 0);
                if (!onFloor && bag.walkings === 0) frozen.walkings = null;
                return {
                    id: bag.employeeId,
                    employeeId: bag.employeeId,
                    name: bag.name,
                    empCode: bag.empCode,
                    markedInDays: onFloor ? bag.present : null,
                    ...frozen,
                };
            });
        rows = pageRows(rsoRows, filters.page, filters.perPage);
    } else if (filters.view === 'sources') {
        const bySource = new Map();
        const touch = (key, label, detail) => {
            if (!bySource.has(key)) {
                bySource.set(key, { id: key, source: key, label, detail: detail || null, ...emptyGroupMetrics(), marked: rosterMarked });
            }
            return bySource.get(key);
        };
        if (rosterMarked) {
            for (const code of FLOOR_SOURCES) {
                if (code === 'other') continue;
                touch(code, SOURCE_LABELS[code], null);
            }
        }
        for (const visit of markedVisits) {
            const code = SOURCE_LABELS[visit.source] ? visit.source : 'missing';
            const detail = code === 'other' ? (String(visit.source_detail || '').trim() || null) : null;
            const key = detail ? `other:${detail}` : code;
            const label = code === 'other' ? (detail || 'Other') : (SOURCE_LABELS[code] || 'Not recorded');
            addVisitMetrics(touch(key, label, detail), visit);
        }
        const order = [...FLOOR_SOURCES, 'missing'];
        const sourceRows = [...bySource.values()].sort((left, right) => {
            const leftKey = left.id.startsWith('other:') ? 'other' : left.id;
            const rightKey = right.id.startsWith('other:') ? 'other' : right.id;
            const byCode = order.indexOf(leftKey) - order.indexOf(rightKey);
            if (byCode) return byCode;
            return String(left.detail || '').localeCompare(String(right.detail || ''), 'en', { sensitivity: 'base' });
        }).map((bag) => ({
            id: bag.id,
            source: bag.id.startsWith('other:') ? 'other' : bag.id,
            label: bag.label,
            detail: bag.detail,
            ...freezeGroup(bag, rosterMarked),
        }));
        rows = pageRows(sourceRows, filters.page, filters.perPage);
    } else {
        const byHour = new Map();
        for (const visit of markedVisits) {
            const hour = kolkataHour(visit.opened_at);
            if (hour == null) continue;
            const bag = byHour.get(hour) || { hour, ...emptyGroupMetrics(), marked: true };
            addVisitMetrics(bag, visit);
            byHour.set(hour, bag);
        }
        const hourRows = [...byHour.values()]
            .sort((left, right) => left.hour - right.hour)
            .map((bag) => ({
                id: bag.hour,
                hour: bag.hour,
                ...freezeGroup(bag, rosterMarked),
            }));
        rows = pageRows(hourRows, filters.page, filters.perPage);
    }

    return {
        filters: {
            from: filters.from,
            to: filters.to,
            branchId: filters.branchId,
            employeeId: filters.employeeId,
            source: filters.source,
            view: filters.view,
            today,
            rangeIncludesToday: filters.rangeIncludesToday,
        },
        showrooms: showrooms.map((row) => ({
            id: Number(row.id),
            code: row.code,
            name: row.name,
        })),
        summary,
        markedShowroomDays: coverage.marked,
        unmarkedShowroomDays: coverage.unmarked,
        rows,
        ...(analysis ? { analysis } : {}),
        notes: pageRows(noteRecords, filters.notesPage, filters.perPage),
        exceptions: pageRows(exceptionRecords, filters.closesPage, filters.perPage),
    };
};
