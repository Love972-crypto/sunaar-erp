/* ───────────────────────────────────────────────────────────────────────
   CRM thank-you tasks (W9-05; findings CRM-01, CRM-02).

   Owner decisions (docs/implementation/OWNER_DECISIONS_2026-09-14.md):
     OQ-02  A thank-you call is generated for a NEW PURCHASE (a finalized
            sale) and for a NEW KITTY ACCOUNT OPENED, never for maturity,
            closure or redemption. It is assigned to the RSO on the bill or
            the Kitty enrolment and is due 24 hours after the event. Only
            events from go-live forward. Backfill is admin-only and must be
            previewed first. Opted-out customers are skipped.
     OQ-15  When the source bill is fully returned or reversed, a pending
            task moves to "needs review" with the reason. It is never
            auto-cancelled or deleted, and a completed task is never touched.
            A sync outage is not a reversal: a sale task is judged only while
            its showroom-day is complete in the source (RECONCILE_SQL).

   Go-live: crm.system_flags row flag='crm_sales_thank_you_go_live' with
   note='YYYY-MM-DD'. The owner sets it; the one date governs both triggers.
   Until it exists (or while its note is not a real date) every read answers
   status 'not_configured' with zero candidates and nothing is generated.
   The row's applied_at is the activation moment. The automatic job only
   generates days on or after max(go-live, the India day of applied_at): a
   go-live note dated before activation never makes the cron create
   historical tasks unpreviewed (OQ-02). The days in between are recorded as
   a gap for an admin backfill with preview. To move go-live later, update
   note and applied_at together.

   Workflows are 'thank_you_purchase' and 'thank_you_kitty': the CRM
   operations MIS measures the thank-you SLA over workflows named thank_you*
   (customerWorkflow.service.js THANK_YOU_PREFIX). source_event_key is
   'sale:'||unique_bill_id or 'kitty_open:'||source_record_key, so the
   approved UNIQUE (workflow, source_event_key) makes generation idempotent.
   Every generated task sets source_type / source_ref and is audited through
   systemAudit (actor_type 'system', the job named in actor_name).

   Eligibility of a purchase (the bill-grain Customer MIS definition,
   composed from customerPurchaseHistory.service.js fragments):
     - a qualifying bill (positive sale, no invalid line, net above zero)
       whose purchase date falls in the window, in an active showroom, on or
       after its active_since;
     - link_state 'direct': the payment documents carry exactly one customer
       key and it is a customer of the same showroom;
     - purchase date on or after go-live;
     - authoritative: a successful midnight month sync of the bill's month
       covered its purchase date, or a full month sync of that month (any
       source) started after the month had closed. The source has no posted
       or void status, so surviving that end-of-day re-sync is the
       finalized-sale proxy. An intraday refresh never makes a bill eligible.
       The month's last day is covered only by the midnight sync of the 1st,
       so salesDaily.js re-syncs the previous month when that day was never
       covered (uncoveredMonthEnd);
     - the customer is not contact-restricted;
     - no task exists yet for (workflow, source_event_key).
   A new Kitty account is eligible when its enrolment date is in the window
   and on or after go-live, the account is still in the active Kitty source
   (seen_now), its customer is the crm.customers row of the same showroom and
   code, the showroom was 'covered' by a full Kitty snapshot that finished
   after the enrolment day ended, and the customer is not restricted.

   Due time: the sources record a date, not a time. The latest moment the
   event can have happened is the end of its India business day, so due_at
   is that moment plus THANK_YOU_SLA_HOURS.

   Assignee: the RSO on the bill is the RSO with the largest positive sale
   value on it (ties: the lower emp code); for Kitty it is the enrolment RSO.
   The task is assigned only when exactly one active hr.employees row of that
   showroom carries the same canonical emp number (utils/rso.js
   empCodeNumber: the first digit run, leading zeros ignored). Otherwise it
   stays 'open' for the showroom and is counted as unassigned.

   Generation runs only from the sales cron (salesDaily.js) after a midnight
   sync, from its catch-up ticks, and from an admin backfill. It is never
   called by the intraday sync or by a page read: preview and the review
   queue are read-only.

   Gaps: days the automatic job will never generate are recorded as
   crm.system_flags rows 'crm_thank_you_gap:<from>:<to>' (at most
   MAX_RANGE_DAYS each) and listed by the preview until an all-showroom
   backfill covers the whole range and leaves no event in it waiting for an
   authoritative source. Three kinds: 'before_activation' (go-live dated
   before the flag was applied), 'not_checked' (the job did not run for
   longer than its window) and 'not_yet_authoritative' (a day left the
   window while an event on it still had no authoritative source: a long
   sales-sync outage, a failed month-end sync, a showroom's Kitty snapshot
   that never covered it).
   ─────────────────────────────────────────────────────────────────── */
import { createHash } from 'node:crypto';
import { pool } from '../config/db.js';
import { operationalPagination, PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
import {
    BILL_IDENTITY_AGGREGATES, QUALIFYING_BILL_PREDICATE, SOURCE_BILL_AGGREGATES, observedAndQualifiedCtes,
} from './customerPurchaseHistory.service.js';
import { contactRestrictedSql } from './contactPrivacy.service.js';
import { systemAudit } from './customerWorkflow.service.js';
import { detectAndQueueMissing as detectMissingSalesCells } from './salesHealing.service.js';
import { detectAndQueueMissing as detectMissingPaymentsCells } from './paymentsHealing.service.js';

export const BUSINESS_TIME_ZONE = 'Asia/Kolkata';
export const GO_LIVE_FLAG = 'crm_sales_thank_you_go_live';
export const GENERATED_THROUGH_FLAG = 'crm_thank_you_generated_through';
const BACKFILL_FLAG_PREFIX = 'crm_thank_you_backfill:';
export const THANK_YOU_WORKFLOWS = Object.freeze({ sale: 'thank_you_purchase', kitty_account: 'thank_you_kitty' });
const WORKFLOW_LIST = Object.values(THANK_YOU_WORKFLOWS);
/* Owner decision OQ-02: due 24 hours after the event. */
export const THANK_YOU_SLA_HOURS = 24;
/* One backfill covers at most 31 days, which also sets the gap piece size.
   OQ-15 left the range open; the owner confirmed this cap with the other
   five thank-you working rules on 19-Sep-2026 (OWNER_DECISIONS eighth batch,
   U186), and every response names it. */
export const MAX_RANGE_DAYS = 31;
/* The automatic catch-up re-checks this many recent days on every run, so a
   restart between the midnight sync and generation, a late customer link or
   a Kitty snapshot that finished after the sales sync is still generated.
   A day that leaves this window unsettled, or that the job never reached,
   is recorded as a gap for an admin backfill with preview, never generated
   unpreviewed. */
export const AUTO_CATCH_UP_DAYS = 7;
export const GAP_REASONS = Object.freeze(['before_activation', 'not_checked', 'not_yet_authoritative']);
export const MONTH_END_RESYNC_SOURCE = 'midnight-cron-month-end';
export const EXCLUSION_REASONS = Object.freeze(['not_qualifying', 'unlinked', 'ambiguous', 'before_go_live', 'not_yet_authoritative', 'restricted']);
export const REVIEW_EVENTS = Object.freeze({ required: 'source_review_required', cleared: 'source_review_cleared' });
/* Review reasons (OQ-15). The text is what the task history shows. */
export const REVIEW_REASONS = Object.freeze({
    bill_missing: 'Needs review: the source bill is no longer in the sales data (reversed, or removed by a re-sync).',
    fully_returned: 'Needs review: the source bill was fully returned.',
    no_longer_qualifying: 'Needs review: the source bill no longer qualifies as a purchase.',
    customer_link_changed: 'Needs review: the source is no longer linked to this customer.',
    kitty_account_missing: 'Needs review: the Kitty account is no longer in the active Kitty source.',
});
const REVIEW_CLEARED_TEXT = 'Review cleared: the source is present and qualifying again.';
const REVIEW_CODE_BY_TEXT = new Map(Object.entries(REVIEW_REASONS).map(([code, text]) => [text, code]));

const PREVIEW_ROLES = new Set(['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager']);
const BACKFILL_ROLES = new Set(['super_admin', 'admin']);
const ADMIN_ROLES = new Set(['super_admin', 'admin']);
const GENERATION_LOCK = 'crm-thank-you-generate';
const REQUEST_KEY_RE = /^[A-Za-z0-9_-]{16,100}$/;
const AUDIT_KEY_RE = /^[A-Za-z0-9_.:/-]{1,160}$/;
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

const fail = (message, status = 400, extra = {}) => { throw Object.assign(new Error(message), { status }, extra); };
const present = (value) => value !== undefined && value !== null && String(value).trim() !== '';

/* ─── Calendar helpers (India business dates as YYYY-MM-DD strings) ───── */

export const istDay = (at = Date.now()) => new Intl.DateTimeFormat('en-CA', {
    timeZone: BUSINESS_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date(at));
const realDay = (value) => {
    const raw = String(value ?? '').trim();
    if (!YMD_RE.test(raw)) return null;
    const [year, month, day] = raw.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? raw : null;
};
export const addDays = (ymd, days) => {
    const [year, month, day] = ymd.split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
};
const daySpan = (from, to) => {
    const [a, b] = [from, to].map((ymd) => { const [y, m, d] = ymd.split('-').map(Number); return Date.UTC(y, m - 1, d); });
    return Math.round((b - a) / 86_400_000) + 1;
};
const maxDay = (...days) => days.filter(Boolean).sort().at(-1);
const minDay = (...days) => days.filter(Boolean).sort()[0];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const labelDay = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return `${d} ${MONTHS[m - 1]} ${y}`; };
const ymdOf = (value) => (value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10));

/** Validated window. `to` defaults to yesterday (India); `from` to the
 *  automatic catch-up window before it. Today and later are refused: a bill
 *  of today has not been through a midnight re-sync. */
export const parseWindow = ({ from, to } = {}, { now = Date.now() } = {}) => {
    const yesterday = addDays(istDay(now), -1);
    const end = present(to) ? realDay(to) : yesterday;
    if (!end) fail('Choose a real "to" date as YYYY-MM-DD.', 400, { field: 'to' });
    const start = present(from) ? realDay(from) : addDays(end, -(AUTO_CATCH_UP_DAYS - 1));
    if (!start) fail('Choose a real "from" date as YYYY-MM-DD.', 400, { field: 'from' });
    if (start > end) fail('"From" must be on or before "to".', 400, { field: 'from' });
    if (end > yesterday) fail('Thank-you tasks cover purchases up to yesterday. Today\'s bills have not been through the midnight re-sync yet.', 400, { field: 'to' });
    if (daySpan(start, end) > MAX_RANGE_DAYS) fail(`Choose a range of up to ${MAX_RANGE_DAYS} days.`, 400, { field: 'from' });
    return { from: start, to: end, days: daySpan(start, end) };
};

const branchList = (value) => {
    const raw = (Array.isArray(value) ? value : present(value) ? String(value).split(',') : [])
        .map((item) => String(item).trim()).filter(Boolean);
    const ids = raw.map(Number);
    if (ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) fail('Choose valid showrooms.', 400, { field: 'branchIds' });
    return [...new Set(ids)].sort((a, b) => a - b);
};
/* Showrooms the viewer may preview: admins any (null = every active
   showroom), managers only their own. An empty list reaches no showroom. */
const scopedBranches = (user, requested) => {
    if (ADMIN_ROLES.has(user.role)) return requested.length ? requested : null;
    const own = (user.branch_ids || []).map(Number).filter((id) => Number.isSafeInteger(id) && id > 0);
    return requested.length ? requested.filter((id) => own.includes(id)) : own;
};
const assertRole = (user, roles, message) => {
    if (!user || !roles.has(user.role) || !['admin', 'employee'].includes(user.account_type)) fail(message, 403);
};

/* ─── Configuration ───────────────────────────────────────────────────── */

/** The go-live date and the India day it was activated (the flag row's
 *  applied_at), or why there is none. */
export const readGoLive = async (db = pool) => {
    const { rows } = await db.query('SELECT note, applied_at FROM crm.system_flags WHERE flag=$1', [GO_LIVE_FLAG]);
    if (!rows[0]) return { goLive: null, activatedOn: null, reason: 'not_configured' };
    const day = realDay(rows[0].note);
    return day
        ? { goLive: day, activatedOn: rows[0].applied_at ? istDay(rows[0].applied_at) : null, reason: null }
        : { goLive: null, activatedOn: null, reason: 'go_live_invalid' };
};
const readGeneratedThrough = async (db = pool) => {
    const { rows } = await db.query('SELECT note FROM crm.system_flags WHERE flag=$1', [GENERATED_THROUGH_FLAG]);
    return realDay(rows[0]?.note);
};

/* Gaps: days the automatic catch-up will never generate, recorded as flag
   rows so they stay visible to the admin who backfills them after a
   preview. A gap is split into pieces of at most MAX_RANGE_DAYS, so one
   backfill can cover and resolve each piece. Recording is idempotent per
   (from, to); only newly recorded pieces are returned. */
const GAP_FLAG_PREFIX = 'crm_thank_you_gap:';
const OPEN_GAPS_LIMIT = 50;
const gapPieces = ({ from, to }) => {
    const pieces = [];
    for (let start = from; start <= to; start = addDays(start, MAX_RANGE_DAYS)) {
        pieces.push({ from: start, to: minDay(addDays(start, MAX_RANGE_DAYS - 1), to) });
    }
    return pieces;
};
const recordGap = async (db, gap, detectedOn) => {
    const recorded = [];
    for (const piece of gapPieces(gap)) {
        const note = { ...gap, ...piece, action: 'admin_backfill_with_preview', detected_on: detectedOn };
        const { rows } = await db.query(`INSERT INTO crm.system_flags (flag, note) VALUES ($1, $2)
            ON CONFLICT (flag) DO NOTHING RETURNING flag`, [`${GAP_FLAG_PREFIX}${piece.from}:${piece.to}`, JSON.stringify(note)]);
        if (rows[0]) recorded.push(note);
    }
    return recorded;
};
const readGapRows = async (db) => {
    const { rows } = await db.query(`SELECT flag, note, applied_at FROM crm.system_flags
        WHERE left(flag, length($1)) = $1 ORDER BY flag`, [GAP_FLAG_PREFIX]);
    return rows.flatMap((row) => {
        let note = null;
        try { note = JSON.parse(row.note); } catch { return []; }
        if (!realDay(note?.from) || !realDay(note?.to)) return [];
        return [{ flag: row.flag, note, recorded_at: row.applied_at }];
    });
};
/** Gaps still waiting for a backfill, oldest first (a resolved gap is not
 *  listed; its row keeps who resolved it and when). */
const readOpenGaps = async (db = pool) => (await readGapRows(db))
    .filter((row) => !row.note.resolved_at)
    .sort((a, b) => (a.note.from < b.note.from ? -1 : a.note.from > b.note.from ? 1 : 0))
    .slice(0, OPEN_GAPS_LIMIT)
    .map(({ note, recorded_at }) => ({
        from: note.from,
        to: note.to,
        reason: GAP_REASONS.includes(note.reason) ? note.reason : 'not_checked',
        pending_events: Number.isSafeInteger(note.pending_events) ? note.pending_events : null,
        detected_on: realDay(note.detected_on),
        recorded_at,
    }));
/* After an all-showroom backfill: a gap whose whole range the backfill
   covered, and in which it found no event still waiting for an
   authoritative source, is marked resolved (in its own row, so the history
   stays). A gap with such an event stays open. */
const resolveGaps = async (db, { window, pendingByDay, requestKey, now }) => {
    const resolved = [];
    for (const row of await readGapRows(db)) {
        const { note } = row;
        if (note.resolved_at || note.from < window.from || note.to > window.to) continue;
        const pending = Object.entries(pendingByDay)
            .filter(([day]) => day >= note.from && day <= note.to)
            .reduce((sum, [, n]) => sum + n, 0);
        if (pending) continue;
        const next = { ...note, resolved_at: new Date(now).toISOString(), resolved_by_request_key: requestKey };
        await db.query('UPDATE crm.system_flags SET note=$2 WHERE flag=$1', [row.flag, JSON.stringify(next)]);
        resolved.push({ from: note.from, to: note.to, reason: note.reason ?? null });
    }
    return resolved;
};

/* Authoritative sales coverage per month (one definition for eligibility
   and for the month-end repair). A month's day D is authoritative when a
   successful month-kind sync of that month
     - from the midnight cron covered through D (target_date >= D), or is a
       legacy midnight row without target_date that started after D ended; or
     - from any source started after the month had closed and covered D
       (target_date NULL = the whole month). A closed month re-pulled in
       full is as final as the midnight re-sync, and it is the only way a
       month's last day becomes authoritative when every midnight attempt of
       the 1st failed.
   Day syncs (intraday, heal, request refresh) never count. */
const MONTH_SYNC_COVERAGE = `SELECT l.month_key,
            MAX(l.target_date) FILTER (WHERE l.source IN ('midnight-cron', 'midnight-cron-retry')) AS covered_through,
            MAX(l.started_at) FILTER (WHERE l.source IN ('midnight-cron', 'midnight-cron-retry') AND l.target_date IS NULL) AS legacy_started,
            MAX(COALESCE(l.target_date, (to_date(l.month_key || '-01', 'YYYY-MM-DD') + INTERVAL '1 month' - INTERVAL '1 day')::date))
                FILTER (WHERE l.sync_kind = 'month'
                    AND l.started_at >= ((to_date(l.month_key || '-01', 'YYYY-MM-DD') + INTERVAL '1 month')::timestamp AT TIME ZONE 'Asia/Kolkata')) AS closed_through
          FROM sales.sync_log l
         WHERE l.status = 'success' AND l.finished_at IS NOT NULL
           AND COALESCE(l.sync_kind, 'month') = 'month'
           AND l.month_key ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
         GROUP BY l.month_key`;
const monthCoversSql = (m, day) => `(COALESCE(${m}.covered_through >= ${day}, FALSE)
                OR COALESCE(${m}.legacy_started >= ((${day} + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'), FALSE)
                OR COALESCE(${m}.closed_through >= ${day}, FALSE))`;

/**
 * The previous month's last day when no authoritative sync ever covered it
 * (every midnight attempt of the 1st failed; the next midnight syncs only
 * the new month), else null. On the 1st itself the midnight sync covers it.
 * salesDaily.js re-syncs that month once its own sync has succeeded.
 */
export const uncoveredMonthEnd = async ({ now = Date.now() } = {}, db = pool) => {
    const today = istDay(now);
    if (today.endsWith('-01')) return null;
    const lastDay = addDays(`${today.slice(0, 7)}-01`, -1);
    const month = lastDay.slice(0, 7);
    const { rows } = await db.query(`WITH coverage AS (${MONTH_SYNC_COVERAGE})
        SELECT ${monthCoversSql('c', '$2::date')} AS covered FROM coverage c WHERE c.month_key = $1`, [month, lastDay]);
    return rows[0]?.covered ? null : { month, last_day: lastDay };
};

/* Contact restrictions (W9-02, owner decision OQ-06: thank-you generation
   skips an opted-out customer and says why). The predicate is W9-02's
   contactRestrictedSql. The approved crm.customers.contact_restriction
   column may not be applied to a database yet; a missing column inside the
   generation transaction would abort it, so the column is looked up first
   (information_schema, schema hardcoded) instead of retried. Without it no
   customer can have been restricted and the response says 'not_recorded'. */
export const restrictionPredicate = async (db = pool) => {
    const { rows } = await db.query(`SELECT 1 FROM information_schema.columns
        WHERE table_schema='crm' AND table_name='customers' AND column_name='contact_restriction'`);
    const present = rows.length > 0;
    return { sql: contactRestrictedSql('c', present), basis: present ? 'crm_customers_contact_restriction' : 'not_recorded' };
};

/* ─── Event classification ────────────────────────────────────────────── */

/* hr.employees.emp_code is text; the canonical number is its first digit run
   with leading zeros dropped (utils/rso.js empCodeNumber). A code without
   digits, or one too long for an INTEGER, matches nobody. */
const EMPLOYEE_NUMBER_SQL = (column) => `(CASE WHEN length(ltrim(substring(${column} from '[0-9]+'), '0')) BETWEEN 1 AND 9
        THEN ltrim(substring(${column} from '[0-9]+'), '0')::int END)`;

/* Parameters: $1 from, $2 to (window, India dates), $3 int[] showrooms or
   NULL for every active showroom, $4 as-of date (today, India), $5 go-live
   date, $6 SLA hours, $7 now (timestamptz). Produces `final`: one row per
   observed sale or Kitty event with its status. */
const eventsCte = (restriction) => `WITH roster AS (
        -- ROSTER: a thank-you task is new work, so only active showrooms. The
        -- view does not filter on is_active (2026_08_19_branch_roster.sql).
        SELECT id, code, name, active_since FROM core.v_active_branches
         WHERE is_active = TRUE AND ($3::int[] IS NULL OR id = ANY($3::int[]))
    ), window_bills AS (
        SELECT DISTINCT s.unique_bill_id, s._branch_id AS branch_id, s.invno, s.bill_fy_year
          FROM sales.v_transactions s JOIN roster r ON r.id = s._branch_id
         WHERE s.sale_date BETWEEN $1::date AND $2::date
           AND r.active_since IS NOT NULL AND s.sale_date >= r.active_since
           AND s.qty > 0 AND s.finalsalepricewithtax > 0
           AND NULLIF(TRIM(s.invno), '') IS NOT NULL
    ), bill_lines AS MATERIALIZED (
        -- Every line of each window bill through the as-of date, read by
        -- showroom + invoice + FY range (the customer-keyed pattern in
        -- customerPurchaseHistory.qualifiedBillsSql), never by the computed
        -- bill key alone. A bill's lines all fall in its own FY.
        SELECT s.unique_bill_id, s._branch_id, s.invno, s.sale_date, s.qty, s.finalsalepricewithtax, s.rso_emp_code
          FROM window_bills w
          JOIN sales.v_transactions s ON s._branch_id = w.branch_id AND s.invno = w.invno AND s.unique_bill_id = w.unique_bill_id
           AND s.sale_date >= make_date(w.bill_fy_year, 4, 1) AND s.sale_date < make_date(w.bill_fy_year + 1, 4, 1)
          JOIN roster r ON r.id = s._branch_id
         WHERE s.sale_date >= r.active_since AND s.sale_date <= $4::date
    ), source_bills AS (
        SELECT s.unique_bill_id, s._branch_id AS branch_id, ${SOURCE_BILL_AGGREGATES}
          FROM bill_lines s GROUP BY s.unique_bill_id, s._branch_id
    ), customer_links AS (
        SELECT p.unique_bill_id, ${BILL_IDENTITY_AGGREGATES}
          FROM payments.v_collections p
          JOIN window_bills w ON p._branch_id = w.branch_id AND p.invoice_no = w.invno AND p.unique_bill_id = w.unique_bill_id
         WHERE p.invoice_date <= $4::date GROUP BY p.unique_bill_id
    ),
        -- The shared observed-bill identity rule (customerPurchaseHistory):
        -- observed_bills, plus qualified_bills, which this statement does not
        -- read (PostgreSQL never evaluates an unreferenced CTE).
        ${observedAndQualifiedCtes()}, bill_rso AS (
        SELECT DISTINCT ON (x.unique_bill_id) x.unique_bill_id, x.rso_emp_code
          FROM (SELECT l.unique_bill_id, l.rso_emp_code, SUM(l.finalsalepricewithtax) AS sale_value
                  FROM bill_lines l WHERE l.qty > 0 AND l.finalsalepricewithtax > 0 AND l.rso_emp_code IS NOT NULL
                 GROUP BY l.unique_bill_id, l.rso_emp_code) x
         ORDER BY x.unique_bill_id, x.sale_value DESC, x.rso_emp_code
    ), month_syncs AS (
        -- Authoritative re-syncs per month (MONTH_SYNC_COVERAGE).
        ${MONTH_SYNC_COVERAGE}
    ), sale_events AS (
        SELECT 'sale'::text AS source_type, o.unique_bill_id AS source_ref, o.branch_id, o.purchase_date AS event_date,
            o.invoice_no AS source_label, o.link_state, o.unique_customer_id,
            (${QUALIFYING_BILL_PREDICATE}) AS qualifies,
            ${monthCoversSql('m', 'o.purchase_date')} AS authoritative,
            x.rso_emp_code
          FROM observed_bills o
          LEFT JOIN bill_rso x ON x.unique_bill_id = o.unique_bill_id
          LEFT JOIN month_syncs m ON m.month_key = to_char(o.purchase_date, 'YYYY-MM')
         WHERE o.purchase_date BETWEEN $1::date AND $2::date
    ), kitty_events AS (
        SELECT 'kitty_account'::text AS source_type, k.source_record_key AS source_ref, k._branch_id AS branch_id,
            k.enrollment_date AS event_date, k.scheme_account_no AS source_label,
            CASE WHEN c.id IS NULL THEN 'unlinked' ELSE 'direct' END AS link_state, c.unique_customer_id,
            COALESCE(k.seen_now, FALSE) AS qualifies,
            COALESCE(ks.coverage_state = 'covered'
                AND ks.last_sync_at >= ((k.enrollment_date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'), FALSE) AS authoritative,
            k.rso_emp_code
          FROM kitty.scheme_customer_accounts k JOIN roster r ON r.id = k._branch_id
          LEFT JOIN crm.customers c ON c.branch_id = k._branch_id AND c.cust_id = k.customer_id
          LEFT JOIN kitty.scheme_calling_branch_sync ks ON ks.branch_id = k._branch_id
         WHERE k.enrollment_date BETWEEN $1::date AND $2::date
           AND r.active_since IS NOT NULL AND k.enrollment_date >= r.active_since
    ), events AS (
        SELECT e.*, '${THANK_YOU_WORKFLOWS.sale}'::text AS workflow, 'sale:' || e.source_ref AS source_event_key FROM sale_events e
        UNION ALL
        SELECT e.*, '${THANK_YOU_WORKFLOWS.kitty_account}'::text AS workflow, 'kitty_open:' || e.source_ref AS source_event_key FROM kitty_events e
    ), classified AS (
        SELECT e.*, c.id AS customer_id, c.cust_id AS customer_code, c.name AS customer_name, t.id AS existing_task_id,
            CASE WHEN t.id IS NOT NULL THEN 'already_tasked'
                 WHEN NOT e.qualifies THEN 'not_qualifying'
                 WHEN e.link_state = 'ambiguous' THEN 'ambiguous'
                 WHEN e.link_state <> 'direct' OR c.id IS NULL THEN 'unlinked'
                 WHEN e.event_date < $5::date THEN 'before_go_live'
                 WHEN NOT e.authoritative THEN 'not_yet_authoritative'
                 WHEN ${restriction} THEN 'restricted'
                 ELSE 'candidate' END AS status
          FROM events e
          LEFT JOIN crm.customers c ON e.link_state = 'direct' AND c.unique_customer_id = e.unique_customer_id
          LEFT JOIN crm.customer_tasks t ON t.workflow = e.workflow AND t.source_event_key = e.source_event_key
    ), assignees AS (
        SELECT cl.source_event_key, COUNT(emp.id)::int AS matches, MIN(emp.id) AS employee_id, MIN(emp.full_name) AS employee_name
          FROM classified cl
          JOIN hr.employees emp ON emp.is_active = TRUE
           AND emp.role IN ('user', 'manager', 'branch_manager', 'floor_manager')
           AND (emp.branch_id = cl.branch_id OR cl.branch_id = ANY(emp.branch_ids))
           AND ${EMPLOYEE_NUMBER_SQL('emp.emp_code')} = cl.rso_emp_code
         WHERE cl.status = 'candidate' AND cl.rso_emp_code IS NOT NULL
         GROUP BY cl.source_event_key
    ), final AS (
        SELECT cl.*, r.code AS branch_code, r.name AS branch_name,
            CASE WHEN a.matches = 1 THEN a.employee_id END AS assigned_employee_id,
            CASE WHEN a.matches = 1 THEN a.employee_name END AS assignee_name,
            COALESCE(a.matches, 0) AS assignee_matches,
            (((cl.event_date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata') + make_interval(hours => $6::int)) AS due_at,
            ((((cl.event_date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata') + make_interval(hours => $6::int)) <= $7::timestamptz) AS overdue_on_creation
          FROM classified cl JOIN roster r ON r.id = cl.branch_id
          LEFT JOIN assignees a ON a.source_event_key = cl.source_event_key
    )`;

const CANDIDATE_ORDER = 'f.event_date, f.branch_code, f.branch_id, f.source_type, f.source_ref';
const CANDIDATE_FIELDS = `f.workflow, f.source_type, f.source_ref, f.source_event_key, f.source_label,
        f.branch_id, f.branch_code, f.event_date::text AS event_date, f.customer_id, f.unique_customer_id,
        f.customer_code, f.customer_name, f.rso_emp_code, f.assigned_employee_id, f.assignee_name,
        f.assignee_matches, f.due_at, f.overdue_on_creation`;

const baseParams = ({ from, to, branchIds, asOf, goLive, now }) => [
    from, to, branchIds, asOf, goLive, THANK_YOU_SLA_HOURS, new Date(now).toISOString(),
];

const readOnlySnapshot = async (work) => {
    const db = await pool.connect();
    try {
        await db.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const result = await work(db);
        await db.query('COMMIT');
        return result;
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
};
const transaction = async (work) => {
    const db = await pool.connect();
    try {
        await db.query('BEGIN');
        const result = await work(db);
        await db.query('COMMIT');
        return result;
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
};

const emptyExcluded = () => Object.fromEntries(EXCLUSION_REASONS.map((reason) => [reason, 0]));
const bySourceTemplate = () => ({ sale: 0, kitty_account: 0 });

/* ─── Preview (read-only) ─────────────────────────────────────────────── */

const notConfigured = (reason, window, extra = {}) => ({
    status: 'not_configured',
    reason,
    go_live: null,
    range: window,
    totals: { candidates: 0, already_tasked: 0, excluded: emptyExcluded(), unassigned: 0, overdue_on_creation: 0, by_source: bySourceTemplate() },
    showrooms: [],
    rows: [], total: 0, page: 1, perPage: PAGINATION_PAGE_SIZE, pages: 0,
    timezone: BUSINESS_TIME_ZONE,
    ...extra,
});

const policy = (restriction) => ({
    workflows: THANK_YOU_WORKFLOWS,
    triggers: 'new purchase (bill) and new Kitty account opened (owner decision OQ-02)',
    sla_hours: THANK_YOU_SLA_HOURS,
    due_basis: 'end of the event India business day plus the SLA hours; the sources record a date, not a time',
    assignee_basis: 'RSO on the bill (largest positive line value) or on the Kitty enrolment, when exactly one active employee of the showroom carries that emp number; otherwise open for the showroom',
    authoritative_basis: {
        sale: 'a successful midnight month sync covered the purchase date, or a full sync of the month ran after the month closed; intraday refreshes never qualify a bill',
        kitty_account: 'the showroom was covered by a full Kitty snapshot that finished after the enrolment day',
    },
    automatic_basis: 'the cron generates only days on or after the later of go-live and the day the go-live flag was applied, re-checking the last auto_catch_up_days days; every other day is a recorded gap for an admin backfill with preview',
    review_basis: 'a pending sale task is flagged or cleared only while its showroom-day is present in the sales source with no heal pending (payments too for a changed customer link); otherwise it waits as source_unavailable',
    restriction_basis: restriction.basis,
    max_range_days: MAX_RANGE_DAYS,
    max_range_basis: 'owner-confirmed 19-Sep-2026 (owner decisions, eighth batch, U186); also sets the gap piece size',
    auto_catch_up_days: AUTO_CATCH_UP_DAYS,
    backfill_roles: [...BACKFILL_ROLES],
    /* The six working rules (Kitty authoritative, split-bill assignee,
       backfill cap, due time, closed-month sync, customer-link review) are
       accepted as implemented and are no longer provisional
       (OWNER_DECISIONS_2026-09-14.md eighth batch, U186; labels only). */
    rules_status: 'owner_confirmed_2026-09-19',
});

const showroomRows = (roster, counts, window) => roster.map((branch) => {
    const mine = counts.filter((row) => Number(row.branch_id) === Number(branch.branch_id));
    const observed = mine.reduce((sum, row) => sum + Number(row.n), 0);
    const count = (status) => mine.filter((row) => row.status === status).reduce((sum, row) => sum + Number(row.n), 0);
    const coverageState = !branch.active_since ? 'registered_not_trading'
        : branch.active_since > window.to ? 'not_yet_trading'
            : observed === 0 ? 'no_observed_source' : 'observed_source';
    const coverage = observed > 0;
    /* Missing is not zero (AGENTS rule 28): a showroom with no observed bill
       or Kitty account in the window reads "no data", never 0 candidates. */
    return {
        branch_id: Number(branch.branch_id),
        code: branch.code,
        name: branch.name,
        active_since: branch.active_since,
        coverage,
        coverage_state: coverageState,
        observed_events: coverage ? observed : null,
        candidates: coverage ? count('candidate') : null,
        already_tasked: coverage ? count('already_tasked') : null,
        excluded: coverage ? Object.fromEntries(EXCLUSION_REASONS.map((reason) => [reason, count(reason)])) : null,
    };
});

const totalsOf = (counts, facts) => {
    const sum = (predicate) => counts.filter(predicate).reduce((total, row) => total + Number(row.n), 0);
    return {
        candidates: sum((row) => row.status === 'candidate'),
        already_tasked: sum((row) => row.status === 'already_tasked'),
        excluded: Object.fromEntries(EXCLUSION_REASONS.map((reason) => [reason, sum((row) => row.status === reason)])),
        unassigned: Number(facts?.unassigned || 0),
        overdue_on_creation: Number(facts?.overdue_on_creation || 0),
        by_source: {
            sale: sum((row) => row.status === 'candidate' && row.source_type === 'sale'),
            kitty_account: sum((row) => row.status === 'candidate' && row.source_type === 'kitty_account'),
        },
    };
};

/**
 * What a generation over the window would do, without writing anything:
 * per-showroom candidate, already-tasked and excluded counts by reason, and
 * the candidates themselves, fixed 15 per page. super_admin / admin see any
 * active showroom; branch_manager / manager / floor_manager only their own.
 * `now` (tests only, never from a URL) fixes the India dates.
 */
export const previewThankYou = async ({ user, from, to, branchIds, page: rawPage } = {}, { now = Date.now() } = {}) => {
    assertRole(user, PREVIEW_ROLES, 'Thank-you preview is limited to managers and admins.');
    const window = parseWindow({ from, to }, { now });
    const scoped = scopedBranches(user, branchList(branchIds));
    const requested = operationalPagination({ page: rawPage });
    return readOnlySnapshot(async (db) => {
        const { goLive, activatedOn, reason } = await readGoLive(db);
        const restriction = await restrictionPredicate(db);
        const state = {
            activated_on: activatedOn,
            automatic_from: goLive ? maxDay(goLive, activatedOn) : null,
            generated_through: await readGeneratedThrough(db),
            recorded_gaps: await readOpenGaps(db),
            policy: policy(restriction),
        };
        if (!goLive) return notConfigured(reason, window, state);
        if (Array.isArray(scoped) && !scoped.length) {
            return { ...notConfigured(null, window), status: 'ready', go_live: goLive, ...state };
        }
        const params = [...baseParams({ ...window, branchIds: scoped, asOf: istDay(now), goLive, now }), requested.page, PAGINATION_PAGE_SIZE];
        const statement = `${eventsCte(restriction.sql)}, page_window AS (
            SELECT total, LEAST($8::int, GREATEST(1, CEIL(total::numeric / $9::int)::int)) AS page
              FROM (SELECT COUNT(*)::int AS total FROM final WHERE status = 'candidate') counted
        ), paged AS (
            SELECT ROW_NUMBER() OVER (ORDER BY ${CANDIDATE_ORDER}) AS sort_rank, ${CANDIDATE_FIELDS}
              FROM final f WHERE f.status = 'candidate'
             ORDER BY ${CANDIDATE_ORDER}
             LIMIT $9::int OFFSET ((SELECT page FROM page_window) - 1) * $9::int
        ), status_counts AS (
            SELECT branch_id, source_type, status, COUNT(*)::int AS n FROM final GROUP BY branch_id, source_type, status
        ), candidate_facts AS (
            SELECT COUNT(*) FILTER (WHERE assigned_employee_id IS NULL)::int AS unassigned,
                COUNT(*) FILTER (WHERE overdue_on_creation)::int AS overdue_on_creation
              FROM final WHERE status = 'candidate'
        )
        SELECT (SELECT total FROM page_window) AS total, (SELECT page FROM page_window) AS page,
            (SELECT COALESCE(jsonb_agg(to_jsonb(paged) - 'sort_rank' ORDER BY paged.sort_rank), '[]'::jsonb) FROM paged) AS page_rows,
            (SELECT COALESCE(jsonb_agg(to_jsonb(status_counts)), '[]'::jsonb) FROM status_counts) AS counts,
            (SELECT to_jsonb(candidate_facts) FROM candidate_facts) AS facts,
            (SELECT COALESCE(jsonb_agg(jsonb_build_object('branch_id', id, 'code', code, 'name', name,
                'active_since', active_since::text) ORDER BY code, id), '[]'::jsonb) FROM roster) AS roster`;
        const data = (await db.query(statement, params)).rows[0] || {};
        const counts = data.counts || [];
        const total = Number(data.total || 0);
        return {
            status: 'ready',
            reason: null,
            go_live: goLive,
            activated_on: state.activated_on,
            automatic_from: state.automatic_from,
            generated_through: state.generated_through,
            recorded_gaps: state.recorded_gaps,
            range: window,
            totals: totalsOf(counts, data.facts),
            showrooms: showroomRows(data.roster || [], counts, window),
            rows: data.page_rows || [],
            total,
            page: Number(data.page || 1),
            perPage: PAGINATION_PAGE_SIZE,
            pages: Math.ceil(total / PAGINATION_PAGE_SIZE),
            timezone: BUSINESS_TIME_ZONE,
            policy: state.policy,
        };
    });
};

/* ─── Generation ──────────────────────────────────────────────────────── */

const taskReason = (row) => (row.source_type === 'sale'
    ? `Thank-you call: purchase on ${labelDay(ymdOf(row.event_date))}.`
    : `Thank-you call: new Kitty account opened on ${labelDay(ymdOf(row.event_date))}.`);
/* systemAudit keys allow [A-Za-z0-9_.:/-]; an invoice number may carry any
   character, so an unsafe key is replaced by its deterministic digest. */
export const auditKeyFor = (sourceEventKey) => (AUDIT_KEY_RE.test(sourceEventKey)
    ? sourceEventKey : `sha256:${createHash('sha256').update(sourceEventKey).digest('hex')}`);

const INSERT_TASKS = `INSERT INTO crm.customer_tasks
        (customer_id, workflow, source_event_key, source_type, source_ref, reason, assigned_employee_id, task_state, due_at)
    SELECT * FROM unnest($1::bigint[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::int[], $8::text[], $9::timestamptz[])
    ON CONFLICT (workflow, source_event_key) DO NOTHING
    RETURNING *`;

/* The generation event's reason starts with the event day. The task row
   carries no source date, so the reconciler reads the day back from this
   append-only event (GENERATED_DAY_SQL); keep the two in step. */
const generatedReason = (sourceType, day, detail) => `Generated for the ${sourceType === 'sale' ? 'purchase' : 'Kitty enrolment'} on ${day}; ${detail}`;
const GENERATED_DAY_SQL = (reasonColumn) => `substring(${reasonColumn} from '^Generated for the [A-Za-z ]+ on ([0-9]{4}-[0-9]{2}-[0-9]{2});')`;

/* Events of a window still waiting for an authoritative source, by day. */
const pendingByDayOf = (rows) => {
    const days = {};
    for (const row of rows) days[ymdOf(row.event_date)] = (days[ymdOf(row.event_date)] || 0) + 1;
    return days;
};

/* Candidates and inserts for one window inside the caller's transaction,
   which holds the generation lock. Returns counts, plus the events still
   waiting for an authoritative source by day (gap detection and gap
   resolution); `expectedCount` (backfill) refuses a changed candidate set
   with 409 before anything is written. */
const generateWithin = async (db, { window, branchIds, goLive, now, job, auditNote, expectedCount = null }) => {
    const restriction = await restrictionPredicate(db);
    const { rows: classified } = await db.query(`${eventsCte(restriction.sql)}
        SELECT f.status, ${CANDIDATE_FIELDS} FROM final f WHERE f.status IN ('candidate', 'not_yet_authoritative') ORDER BY ${CANDIDATE_ORDER}`,
    baseParams({ ...window, branchIds, asOf: istDay(now), goLive, now }));
    const candidates = classified.filter((row) => row.status === 'candidate');
    const pendingByDay = pendingByDayOf(classified.filter((row) => row.status === 'not_yet_authoritative'));
    if (expectedCount !== null && candidates.length !== expectedCount) {
        fail(`The candidates changed since the preview: ${candidates.length} now, ${expectedCount} previewed. Preview again before generating.`, 409, {
            errorCode: 'candidate_count_changed',
            details: { candidate_count: candidates.length, expected_candidate_count: expectedCount },
        });
    }
    const inserted = candidates.length ? (await db.query(INSERT_TASKS, [
        candidates.map((row) => String(row.customer_id)),
        candidates.map((row) => row.workflow),
        candidates.map((row) => row.source_event_key),
        candidates.map((row) => row.source_type),
        candidates.map((row) => row.source_ref),
        candidates.map(taskReason),
        candidates.map((row) => row.assigned_employee_id ?? null),
        candidates.map((row) => (row.assigned_employee_id ? 'assigned' : 'open')),
        candidates.map((row) => new Date(row.due_at).toISOString()),
    ])).rows : [];
    const byKey = new Map(candidates.map((row) => [row.source_event_key, row]));
    const bySource = bySourceTemplate();
    let overdue = 0;
    for (const task of inserted) {
        const candidate = byKey.get(task.source_event_key);
        bySource[task.source_type] += 1;
        if (candidate.overdue_on_creation) overdue += 1;
        const assignment = task.assigned_employee_id ? 'assigned to the RSO on the source' : 'open for the showroom (no single active RSO match)';
        await systemAudit(db, {
            key: auditKeyFor(task.source_event_key),
            type: 'task_generated',
            task,
            source: job,
            reason: generatedReason(task.source_type, ymdOf(candidate.event_date), `${assignment}.${auditNote ? ` ${auditNote}` : ''}`),
        });
    }
    return {
        candidates: candidates.length,
        inserted: inserted.length,
        by_source: bySource,
        unassigned: inserted.filter((task) => !task.assigned_employee_id).length,
        overdue_on_creation: overdue,
        not_yet_authoritative: Object.values(pendingByDay).reduce((sum, n) => sum + n, 0),
        pending_by_day: pendingByDay,
        restriction_basis: restriction.basis,
    };
};

const lockGeneration = (db) => db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [GENERATION_LOCK]);

/**
 * Generate thank-you tasks for a window (all active showrooms unless
 * `branchIds`). Idempotent: running it twice, or twice at once, gives one
 * task per bill or Kitty account. Returns status 'not_configured' and
 * writes nothing until the go-live flag is set. Server-side jobs only, and
 * like the automatic catch-up it never reaches before the automatic floor
 * (the later of go-live and the day the flag was applied): the window is
 * clamped to it. Earlier days need a previewed admin backfill (OQ-02).
 */
export const generateThankYouTasks = async ({ from, to, branchIds = null, job = 'crm-thank-you' } = {}, { now = Date.now() } = {}) => {
    const requested = parseWindow({ from, to }, { now });
    const branches = branchIds === null ? null : branchList(branchIds);
    return transaction(async (db) => {
        await lockGeneration(db);
        const { goLive, activatedOn, reason } = await readGoLive(db);
        if (!goLive) return { status: 'not_configured', reason, range: requested, candidates: 0, inserted: 0, by_source: bySourceTemplate() };
        const floor = maxDay(goLive, activatedOn);
        const window = { from: maxDay(requested.from, floor), to: requested.to };
        if (window.from > window.to) {
            return { status: 'nothing_due', reason: 'before_automatic_floor', go_live: goLive, automatic_from: floor, range: window, candidates: 0, inserted: 0, by_source: bySourceTemplate() };
        }
        const result = await generateWithin(db, { window, branchIds: branches, goLive, now, job });
        return { status: 'generated', reason: null, go_live: goLive, automatic_from: floor, range: window, ...result };
    });
};

/* ─── Backfill (admin, previewed) ─────────────────────────────────────── */

/**
 * Explicit backfill after a preview. The recomputed candidate count must
 * equal `expectedCandidateCount` (the preview total for the same range and
 * showrooms), otherwise 409 and nothing is written. `requestKey` makes the
 * request idempotent: a retry returns the stored result; the same key with
 * different data is refused with 409.
 */
export const backfillThankYou = async ({ user, from, to, branchIds, requestKey, expectedCandidateCount } = {}, { now = Date.now() } = {}) => {
    assertRole(user, BACKFILL_ROLES, 'Only an admin can run a thank-you backfill.');
    const key = String(requestKey ?? '').trim();
    if (!REQUEST_KEY_RE.test(key)) fail('A valid request identifier is required.', 400, { field: 'requestKey' });
    const expected = Number(expectedCandidateCount);
    if (!present(expectedCandidateCount) || !Number.isSafeInteger(expected) || expected < 0) {
        fail('Send the candidate count from the preview.', 400, { field: 'expectedCandidateCount' });
    }
    if (!present(from) || !present(to)) fail('Choose the backfill range you previewed.', 400, { field: present(from) ? 'to' : 'from' });
    const window = parseWindow({ from, to }, { now });
    const branches = branchList(branchIds);
    const actor = { type: user.account_type, id: Number(user.sub ?? user.id), name: user.full_name || user.name || null };
    const fingerprint = createHash('sha256').update(JSON.stringify([actor.type, actor.id, 'thank_you_backfill',
        window.from, window.to, branches, expected])).digest('hex');
    const flag = `${BACKFILL_FLAG_PREFIX}${key}`;
    return transaction(async (db) => {
        await lockGeneration(db);
        const { rows: previous } = await db.query('SELECT note FROM crm.system_flags WHERE flag=$1', [flag]);
        if (previous[0]) {
            let stored = null;
            try { stored = JSON.parse(previous[0].note); } catch { stored = null; }
            if (!stored || stored.fingerprint !== fingerprint) {
                fail('This request identifier was already used for a different backfill.', 409, { errorCode: 'request_key_reused' });
            }
            return { ...stored.result, replayed: true };
        }
        const { goLive, reason } = await readGoLive(db);
        if (!goLive) {
            fail('Thank-you generation is not configured: the go-live date has not been set.', 409, {
                errorCode: 'thank_you_not_configured', details: { reason },
            });
        }
        const generated = await generateWithin(db, {
            window, branchIds: branches.length ? branches : null, goLive, now,
            job: 'crm-thank-you-backfill',
            auditNote: `Backfill requested by ${actor.name || 'an admin'} (${actor.type} ${actor.id}), request ${key}.`,
            expectedCount: expected,
        });
        /* Only an all-showroom backfill can settle a recorded gap: the gaps
           are recorded for every active showroom. */
        const resolvedGaps = branches.length ? [] : await resolveGaps(db, {
            window, pendingByDay: generated.pending_by_day, requestKey: key, now,
        });
        const result = {
            status: 'generated', go_live: goLive, range: window, branchIds: branches, requestKey: key,
            requested_by: { type: actor.type, id: actor.id, name: actor.name }, ...generated,
            resolved_gaps: resolvedGaps,
        };
        await db.query('INSERT INTO crm.system_flags (flag, note) VALUES ($1, $2)', [flag, JSON.stringify({ fingerprint, result })]);
        return { ...result, replayed: false };
    });
};

/* ─── Source reconciliation (OQ-15) ───────────────────────────────────── */

/* Pending thank-you tasks against their source now. Sale bills are re-read
   by showroom + invoice + FY range parsed from the stored bill key.

   Source completeness. The sales sync deletes and re-inserts whole dates,
   so a showroom-day the SP omitted is simply absent until salesHealing
   restores it, and every bill of it looks reversed. OQ-15 flags only a bill
   that is really returned or reversed, so a sale task is judged (flagged,
   re-flagged or cleared) only while
     - its purchase day for its showroom is present in
       sales.branch_day_sync (or the healer gave that cell up as 'stuck':
       the SP repeatedly has nothing for it), and
     - no sales heal is pending for that showroom from the purchase day to
       today (a return day that went missing would hide the return);
   a changed customer link needs the same of payments (the link comes from
   the payment documents). Otherwise the task waits and is counted
   source_unavailable. The purchase day is read from the task's append-only
   generation event (GENERATED_DAY_SQL); the showroom code comes from
   core.branches (HISTORICAL: a closed showroom keeps its code). Kitty tasks
   need no such gate: a Kitty snapshot retires accounts only within the
   showrooms it actually returned (schemeCallingSource.service.js). */
const cellCompleteSql = ({ syncTable, healTable, dateColumn }) => `(tc.event_date IS NOT NULL AND tc.branch_code IS NOT NULL
            AND (EXISTS (SELECT 1 FROM ${syncTable} s WHERE s.${dateColumn} = tc.event_date AND s.branch_code = tc.branch_code)
                 OR EXISTS (SELECT 1 FROM ${healTable} q WHERE q.${dateColumn} = tc.event_date
                     AND UPPER(TRIM(q.branch_code)) = tc.branch_code AND q.status = 'stuck'))
            AND NOT EXISTS (SELECT 1 FROM ${healTable} q WHERE q.${dateColumn} BETWEEN tc.event_date AND $2::date
                     AND UPPER(TRIM(q.branch_code)) = tc.branch_code AND q.status = 'pending'))`;
const RECONCILE_SQL = `WITH active_tasks AS (
        SELECT t.* FROM crm.customer_tasks t
         WHERE t.workflow = ANY($1::text[]) AND t.source_type IN ('sale', 'kitty_account')
           AND t.task_state NOT IN ('completed', 'cancelled')
    ), generated AS (
        SELECT DISTINCT ON (a.task_id) a.task_id, ${GENERATED_DAY_SQL('a.reason')} AS event_day
          FROM crm.customer_activity_events a JOIN active_tasks t ON t.id = a.task_id
         WHERE a.event_type = 'task_generated'
         ORDER BY a.task_id, a.id
    ), parsed AS (
        SELECT t.id AS task_id, t.customer_id AS task_customer_id, t.source_ref AS unique_bill_id,
            regexp_match(t.source_ref, '^([0-9]{4})/([0-9]{1,9})/(.+)$') AS parts, g.event_day::date AS event_date
          FROM active_tasks t LEFT JOIN generated g ON g.task_id = t.id
         WHERE t.source_type = 'sale'
    ), task_bills AS (
        SELECT task_id, task_customer_id, unique_bill_id, event_date,
            parts[1]::int AS bill_fy_year, parts[2]::int AS branch_id, parts[3] AS invno
          FROM parsed WHERE parts IS NOT NULL
    ), bill_lines AS MATERIALIZED (
        SELECT s.unique_bill_id, s._branch_id, s.invno, s.sale_date, s.qty, s.finalsalepricewithtax
          FROM task_bills tb
          JOIN sales.v_transactions s ON s._branch_id = tb.branch_id AND s.invno = tb.invno AND s.unique_bill_id = tb.unique_bill_id
           AND s.sale_date >= make_date(tb.bill_fy_year, 4, 1) AND s.sale_date < make_date(tb.bill_fy_year + 1, 4, 1)
          -- HISTORICAL: a showroom closed after the task was generated keeps
          -- its bills, so the roster is read without the active flag here.
          JOIN core.v_active_branches r ON r.id = s._branch_id
         WHERE r.active_since IS NOT NULL AND s.sale_date >= r.active_since AND s.sale_date <= $2::date
    ), source_bills AS (
        SELECT s.unique_bill_id, s._branch_id AS branch_id, ${SOURCE_BILL_AGGREGATES}
          FROM bill_lines s GROUP BY s.unique_bill_id, s._branch_id
    ), customer_links AS (
        SELECT p.unique_bill_id, ${BILL_IDENTITY_AGGREGATES}
          FROM payments.v_collections p
          JOIN task_bills tb ON p._branch_id = tb.branch_id AND p.invoice_no = tb.invno AND p.unique_bill_id = tb.unique_bill_id
         WHERE p.invoice_date <= $2::date GROUP BY p.unique_bill_id
    ),
        -- The shared observed-bill identity rule (customerPurchaseHistory):
        -- observed_bills, plus qualified_bills, which this statement does not
        -- read (PostgreSQL never evaluates an unreferenced CTE).
        ${observedAndQualifiedCtes()}, task_cells AS (
        SELECT tb.task_id, tb.event_date, NULLIF(UPPER(TRIM(b.code)), '') AS branch_code
          FROM task_bills tb
          -- HISTORICAL: the code of the bill's showroom, open or closed.
          LEFT JOIN core.branches b ON b.id = tb.branch_id
    ), source_cells AS (
        SELECT tc.task_id,
            ${cellCompleteSql({ syncTable: 'sales.branch_day_sync', healTable: 'sales.branch_heal_queue', dateColumn: 'sale_date' })} AS sales_complete,
            ${cellCompleteSql({ syncTable: 'payments.branch_day_sync', healTable: 'payments.branch_heal_queue', dateColumn: 'invoice_date' })} AS payments_complete
          FROM task_cells tc
    ), sale_reasons AS (
        SELECT pt.task_id,
            CASE WHEN o.unique_bill_id IS NULL THEN 'bill_missing'
                 WHEN o.return_amount > 0 AND o.net_amount <= 0 THEN 'fully_returned'
                 WHEN NOT (${QUALIFYING_BILL_PREDICATE}) THEN 'no_longer_qualifying'
                 WHEN o.link_state <> 'direct' OR c.id IS DISTINCT FROM pt.task_customer_id THEN 'customer_link_changed'
            END AS review_reason
          FROM parsed pt
          LEFT JOIN observed_bills o ON o.unique_bill_id = pt.unique_bill_id
          LEFT JOIN crm.customers c ON o.link_state = 'direct' AND c.unique_customer_id = o.unique_customer_id
    ), sale_review AS (
        SELECT sr.task_id, sr.review_reason,
            (COALESCE(sc.sales_complete, FALSE)
                AND (sr.review_reason IS DISTINCT FROM 'customer_link_changed' OR COALESCE(sc.payments_complete, FALSE))) AS source_complete
          FROM sale_reasons sr LEFT JOIN source_cells sc ON sc.task_id = sr.task_id
    ), kitty_review AS (
        SELECT t.id AS task_id,
            CASE WHEN k.source_record_key IS NULL OR k.seen_now IS NOT TRUE THEN 'kitty_account_missing'
                 WHEN c.id IS DISTINCT FROM t.customer_id THEN 'customer_link_changed'
            END AS review_reason,
            TRUE AS source_complete
          FROM active_tasks t
          LEFT JOIN kitty.scheme_customer_accounts k ON k.source_record_key = t.source_ref
          LEFT JOIN crm.customers c ON c.branch_id = k._branch_id AND c.cust_id = k.customer_id
         WHERE t.source_type = 'kitty_account'
    ), reviews AS (
        SELECT * FROM sale_review UNION ALL SELECT * FROM kitty_review
    ), flags AS (
        SELECT a.task_id, a.event_type, a.reason,
            ROW_NUMBER() OVER (PARTITION BY a.task_id ORDER BY a.created_at DESC, a.id DESC) AS recency,
            COUNT(*) OVER (PARTITION BY a.task_id)::int AS flag_count
          FROM crm.customer_activity_events a JOIN active_tasks t ON t.id = a.task_id
         WHERE a.event_type IN ('${REVIEW_EVENTS.required}', '${REVIEW_EVENTS.cleared}')
    )
    SELECT t.*, r.review_reason, r.source_complete, f.event_type AS latest_flag, f.reason AS latest_flag_reason,
        COALESCE(f.flag_count, 0) AS flag_count
      FROM active_tasks t JOIN reviews r ON r.task_id = t.id
      LEFT JOIN flags f ON f.task_id = t.id AND f.recency = 1
     ORDER BY t.id`;

/**
 * Compare every pending thank-you task with its source and append review
 * events (OQ-15): 'source_review_required' with the reason when the bill is
 * gone, fully returned, no longer qualifying or no longer this customer's
 * (or the Kitty account left the active source); another
 * 'source_review_required' when a flagged task's reason changes;
 * 'source_review_cleared' when a flagged source is back. A sale task whose
 * showroom-day is incomplete in the source is left alone and counted
 * source_unavailable (see RECONCILE_SQL). `sourceCheckFailed` says the heal
 * detectors could not run, so the heal queues may be missing a cell: every
 * sale task that would be flagged, re-flagged or cleared is then counted
 * source_unavailable instead; Kitty tasks keep their own path. The task
 * state, due time and assignee are never changed, a completed or cancelled
 * task is never read, and history is only appended. Re-running changes
 * nothing.
 */
export const reconcileThankYouTasks = async ({ now = Date.now(), sourceCheckFailed = false } = {}) => transaction(async (db) => {
    await lockGeneration(db);
    const { rows } = await db.query(RECONCILE_SQL, [WORKFLOW_LIST, istDay(now)]);
    const summary = { checked: rows.length, flagged: 0, reason_changed: 0, cleared: 0, still_flagged: 0, source_unavailable: 0 };
    const append = (task, type, reason) => systemAudit(db, {
        key: `task:${task.id}:review:${Number(task.flag_count) + 1}`,
        type,
        task,
        before: task,
        reason,
        source: 'crm-thank-you-reconciler',
    });
    for (const task of rows) {
        const flagged = task.latest_flag === REVIEW_EVENTS.required;
        const required = task.review_reason ? REVIEW_REASONS[task.review_reason] : null;
        if (!required && !flagged) continue;
        const sourceComplete = task.source_complete && !(sourceCheckFailed && task.source_type === 'sale');
        if (!sourceComplete) { summary.source_unavailable += 1; continue; }
        if (required && !flagged) {
            await append(task, REVIEW_EVENTS.required, required);
            summary.flagged += 1;
        } else if (required && task.latest_flag_reason !== required) {
            await append(task, REVIEW_EVENTS.required, required);
            summary.reason_changed += 1;
        } else if (required) {
            summary.still_flagged += 1;
        } else {
            await append(task, REVIEW_EVENTS.cleared, REVIEW_CLEARED_TEXT);
            summary.cleared += 1;
        }
    }
    return summary;
});

/**
 * SQL predicate (for list queries) that is TRUE when a task's latest review
 * event asks for review. `taskAlias` is a trusted table alias from code.
 */
export const needsReviewSql = (taskAlias = 't') => {
    if (!/^[a-z_][a-z0-9_]*$/.test(taskAlias)) throw new Error('taskAlias must be a SQL alias.');
    return `COALESCE((SELECT a.event_type = '${REVIEW_EVENTS.required}' FROM crm.customer_activity_events a
        WHERE a.task_id = ${taskAlias}.id AND a.event_type IN ('${REVIEW_EVENTS.required}', '${REVIEW_EVENTS.cleared}')
        ORDER BY a.created_at DESC, a.id DESC LIMIT 1), FALSE)`;
};

/**
 * Pending thank-you tasks waiting for review, fixed 15 per page, in the
 * viewer's showrooms (admins all). Read-only.
 */
export const thankYouReviewQueue = async ({ user, page: rawPage, branchIds } = {}) => {
    assertRole(user, PREVIEW_ROLES, 'The thank-you review queue is limited to managers and admins.');
    const scoped = scopedBranches(user, branchList(branchIds));
    const requested = operationalPagination({ page: rawPage });
    if (Array.isArray(scoped) && !scoped.length) {
        return { rows: [], total: 0, page: 1, perPage: PAGINATION_PAGE_SIZE, pages: 0, timezone: BUSINESS_TIME_ZONE };
    }
    return readOnlySnapshot(async (db) => {
        const statement = `WITH scoped AS (
                SELECT t.id FROM crm.customer_tasks t JOIN crm.customers c ON c.id = t.customer_id
                 WHERE t.workflow = ANY($1::text[]) AND t.task_state NOT IN ('completed', 'cancelled')
                   AND ($2::int[] IS NULL OR c.branch_id = ANY($2::int[]))
            ), latest AS (
                SELECT DISTINCT ON (a.task_id) a.task_id, a.event_type, a.reason, a.created_at
                  FROM crm.customer_activity_events a JOIN scoped s ON s.id = a.task_id
                 WHERE a.event_type IN ('${REVIEW_EVENTS.required}', '${REVIEW_EVENTS.cleared}')
                 ORDER BY a.task_id, a.created_at DESC, a.id DESC
            ), flagged AS (
                SELECT l.* FROM latest l WHERE l.event_type = '${REVIEW_EVENTS.required}'
            ), page_window AS (
                SELECT total, LEAST($3::int, GREATEST(1, CEIL(total::numeric / $4::int)::int)) AS page
                  FROM (SELECT COUNT(*)::int AS total FROM flagged) counted
            )
            SELECT (SELECT total FROM page_window) AS total, (SELECT page FROM page_window) AS page,
                (SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.flagged_at, r.id), '[]'::jsonb) FROM (
                    SELECT t.id, t.workflow, t.source_type, t.source_ref, t.task_state, t.due_at, t.version,
                        t.assigned_employee_id, e.full_name AS assignee_name,
                        c.unique_customer_id, c.cust_id AS customer_code, c.name AS customer_name, c.branch_id, b.code AS branch_code,
                        f.reason AS review_reason_text, f.created_at AS flagged_at
                      FROM flagged f JOIN crm.customer_tasks t ON t.id = f.task_id
                      JOIN crm.customers c ON c.id = t.customer_id
                      -- HISTORICAL: resolves the code of the task's showroom only.
                      JOIN core.branches b ON b.id = c.branch_id
                      LEFT JOIN hr.employees e ON e.id = t.assigned_employee_id
                     ORDER BY f.created_at, t.id
                     LIMIT $4::int OFFSET ((SELECT page FROM page_window) - 1) * $4::int) r) AS page_rows`;
        const data = (await db.query(statement, [WORKFLOW_LIST, scoped, requested.page, PAGINATION_PAGE_SIZE])).rows[0] || {};
        const total = Number(data.total || 0);
        return {
            rows: (data.page_rows || []).map((row) => ({ ...row, review_reason: REVIEW_CODE_BY_TEXT.get(row.review_reason_text) ?? null })),
            total,
            page: Number(data.page || 1),
            perPage: PAGINATION_PAGE_SIZE,
            pages: Math.ceil(total / PAGINATION_PAGE_SIZE),
            timezone: BUSINESS_TIME_ZONE,
            basis: 'latest review event per pending thank-you task (owner decision OQ-15: never auto-cancelled)',
        };
    });
};

/* ─── Catch-up (sales cron) ───────────────────────────────────────────── */

/**
 * What one automatic run covers, as India dates (pure; exported for tests).
 *  - floor: the first day the automatic job may ever generate, the later of
 *    go-live and the day the go-live flag was applied (OQ-02: an earlier
 *    go-live note never makes the cron create historical tasks unpreviewed).
 *  - window: [max(floor, yesterday - AUTO_CATCH_UP_DAYS + 1), yesterday],
 *    re-checked every run; null when nothing is due yet.
 *  - gaps: days the job will never generate. 'before_activation' is
 *    [go-live, applied day - 1]; 'not_checked' is the stretch between the
 *    last generated-through day and the window when the job did not run for
 *    longer than the window.
 *  - leaving: the days that were in the previous run's window and are not
 *    in this one. The run records any event on them still waiting for an
 *    authoritative source as a 'not_yet_authoritative' gap, because no
 *    automatic run will look at them again.
 */
export const catchUpPlan = ({ goLive, activatedOn = null, previous = null, today }) => {
    const yesterday = addDays(today, -1);
    const floor = maxDay(goLive, activatedOn);
    const from = maxDay(floor, addDays(yesterday, -(AUTO_CATCH_UP_DAYS - 1)));
    const gaps = [];
    if (activatedOn && goLive < activatedOn && activatedOn <= today) {
        const to = minDay(addDays(activatedOn, -1), yesterday);
        if (goLive <= to) gaps.push({ from: goLive, to, reason: 'before_activation' });
    }
    const unchecked = previous ? maxDay(addDays(previous, 1), floor) : floor;
    if (unchecked < from) gaps.push({ from: unchecked, to: addDays(from, -1), reason: 'not_checked' });
    let leaving = null;
    if (previous) {
        const start = maxDay(floor, addDays(previous, -(AUTO_CATCH_UP_DAYS - 1)));
        const end = minDay(previous, addDays(from, -1));
        if (start <= end) leaving = { from: start, to: end };
    }
    return { floor, window: from <= yesterday ? { from, to: yesterday } : null, gaps, leaving };
};

/* Events of a window still waiting for an authoritative source (read-only,
   inside the caller's transaction). */
const pendingIn = async (db, { window, goLive, now }) => {
    const restriction = await restrictionPredicate(db);
    const { rows } = await db.query(`${eventsCte(restriction.sql)}
        SELECT COUNT(*)::int AS n, MIN(f.event_date)::text AS first_day, MAX(f.event_date)::text AS last_day
          FROM final f WHERE f.status = 'not_yet_authoritative'`,
    baseParams({ ...window, branchIds: null, asOf: istDay(now), goLive, now }));
    return rows[0];
};

/* The heal detectors (salesHealing / paymentsHealing detectAndQueueMissing)
   run on their own 5-minute schedule. A return day that went missing after
   the detector's last pass is not queued yet, so RECONCILE_SQL's "no pending
   heal from the purchase day to today" test would pass and a flagged task
   could be cleared by an outage (W9-05 follow-up 5). The catch-up therefore
   runs both detectors, which are idempotent upserts into the heal queues,
   right before it reconciles. Returns what each one queued; a detector that
   throws is reported as failed and never stops the run. */
const SOURCE_DETECTORS = Object.freeze([
    ['sales', detectMissingSalesCells],
    ['payments', detectMissingPaymentsCells],
]);
const queueMissingSourceCells = async () => {
    const check = { status: 'checked' };
    for (const [source, detect] of SOURCE_DETECTORS) {
        try {
            const { queued } = await detect();
            check[source] = { queued: Number(queued) || 0 };
        } catch (error) {
            check.status = 'failed';
            check[source] = { error: error?.message || String(error) };
            console.error(`[crm-thank-you] ${source} heal detector failed; sale tasks wait this run:`, check[source].error);
        }
    }
    return check;
};

/**
 * The cron entry point, run after the midnight sales sync (including when
 * that sync already ran before a restart) and on its own catch-up ticks.
 * It is keyed on the last generated date, not on the sync-once guard: it
 * generates the catchUpPlan window (days already generated are re-checked,
 * which only adds late-eligible events), records the generated-through
 * date, records every gap the plan and the leaving days reveal, queues any
 * missing sales or payments showroom-day through the heal detectors, and
 * then reconciles pending tasks (every sale task waits when a detector
 * could not run; `source_check` reports it). A gap is never generated
 * unpreviewed: it waits in preview.recorded_gaps for an admin backfill.
 * Never call it from the intraday sync or a page read.
 */
export const runThankYouCatchUp = async ({ now = Date.now() } = {}) => {
    const { goLive, reason } = await readGoLive();
    if (!goLive) return { status: 'not_configured', reason, generation: null, gaps: [], reconcile: null };
    const outcome = await transaction(async (db) => {
        await lockGeneration(db);
        const current = await readGoLive(db);
        if (!current.goLive) return { status: 'not_configured', reason: current.reason, generation: null, gaps: [] };
        const today = istDay(now);
        const plan = catchUpPlan({ goLive: current.goLive, activatedOn: current.activatedOn, previous: await readGeneratedThrough(db), today });
        const recorded = [];
        for (const gap of plan.gaps) recorded.push(...await recordGap(db, gap, today));
        if (plan.leaving) {
            const pending = await pendingIn(db, { window: plan.leaving, goLive: current.goLive, now });
            if (pending?.n > 0) {
                recorded.push(...await recordGap(db, {
                    from: pending.first_day, to: pending.last_day, reason: 'not_yet_authoritative', pending_events: pending.n,
                }, today));
            }
        }
        const base = { go_live: current.goLive, activated_on: current.activatedOn, automatic_from: plan.floor, gaps: recorded };
        if (!plan.window) return { status: 'nothing_due', generation: null, ...base };
        const result = await generateWithin(db, { window: plan.window, branchIds: null, goLive: current.goLive, now, job: 'crm-thank-you' });
        await db.query(`INSERT INTO crm.system_flags (flag, note) VALUES ($1, $2)
            ON CONFLICT (flag) DO UPDATE SET note = GREATEST(crm.system_flags.note, EXCLUDED.note), applied_at = NOW()`,
        [GENERATED_THROUGH_FLAG, plan.window.to]);
        return { status: 'generated', generation: { status: 'generated', range: plan.window, ...result }, ...base };
    });
    const sourceCheck = await queueMissingSourceCells();
    const reconcile = await reconcileThankYouTasks({ now, sourceCheckFailed: sourceCheck.status === 'failed' });
    return { ...outcome, source_check: sourceCheck, reconcile };
};
