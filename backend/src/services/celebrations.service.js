/* ───────────────────────────────────────────────────────────────────────
   CRM Celebrations — birthday & anniversary wishing register (v2).

   Names + dates come from crm.customers (birthday, anniversary, and the
   *_corrected override columns). Per-DAY wishing STATE (call status,
   celebrated flag, celebration photo, notes) lives in crm.celebrations,
   keyed by (branch_id, cust_id, celebration_date). Birthday + anniversary
   that fall on the SAME day merge into ONE row → ONE call.

   Dates use the OVERRIDE: COALESCE(corrected_birthday, birthday). The sync
   re-writes birthday/anniversary from the SP every run, so a correction is
   stored in corrected_* (untouched by sync) and the original SP value stays
   put for export → fix-at-source.

   celebration_date is the occasion's observed occurrence inside the listed
   window (crm.occurrence_on: 29 Feb → 28 Feb in non-leap years, owner
   decision OQ-14), never a date rebuilt from the window's end year.

   Access (server-side): super_admin/admin = all; branch_manager/manager =
   own branch_ids; user (RSO) = own customers (c.rso_emp_code = the
   canonical rsoEmpNumber of emp_code, so '09' and 'E42' match 9 and 42).

   Call history (W11-02, CRM-16; owner decision OQ-15, batch 6): celebration
   calls use the same call/task history as follow-ups. A celebration day
   gets one crm.customer_tasks row (workflow 'occasion', source_event_key
   'occasion:<branch_id>:<cust_id>:<YYYY-MM-DD>'); every call is a
   crm.customer_calls row and every change an append-only
   crm.customer_activity_events row under it. crm.celebrations keeps only the
   current status, the celebrated flag, the photo and the latest remark, so
   the RSO/SM/FM scoring (celebrated + photo, targets.service.js) is
   unchanged. A new remark is added to the history; it never replaces an
   earlier one.

   Contacts (W9-02, OQ-05/OQ-06): the register rows carry the customer's
   do-not-contact state; a call result for a restricted customer is refused
   (409) and nothing is written, while skip, pending and remarks still save.
   Mobiles pass through the contact policy table (an RSO's own customers are
   their assigned calls).
   ─────────────────────────────────────────────────────────────────── */

import { createHash, randomUUID } from 'node:crypto';
import { pool } from '../config/db.js';
import { occasionOwnerJoin } from './celebrationEvents.service.js';
import { optimizeImageToWebp } from '../utils/imagePipeline.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
import { rsoEmpNumber } from '../utils/rso.js';
import {
    changeContactRestrictionTx, contactMaskedFor, contactNotConfiguredError, contactRestrictedError, contactRestrictedSql,
    contactRestrictionJsonSql, contactRestrictionOf, maskContact, withContactColumns,
} from './contactPrivacy.service.js';
import { OCCASION_YEAR_UNKNOWN_MAX } from './crmInsights.service.js';
/* customerWorkflow.service.js imports scopeFor from here; both sides use the
   other's bindings only inside functions, so the import cycle is safe. */
import {
    auditOccasionContact, CALL_DISPOSITIONS, OCCASION_WORKFLOW, occasionEventKey, parseAttemptedAt, parseDisposition, readCallDispositions, istDay,
} from './customerWorkflow.service.js';
import { missedOccasionKeySql } from './missedOccasions.service.js';
import { withEntityChangeTx, writeEntityChangeTx } from './entityChange.service.js';

/* Placeholder occasion years (C360-25, crmInsights.occasionYearKnown): a
   birthday or anniversary dated in or before 1900 keeps its day and month
   but has no real year, so its row says year_known false and carries no
   turning age. The integer is a constant, never request input. */
const yearKnownSql = (dateExpr) => `(EXTRACT(YEAR FROM ${dateExpr})::int > ${Number(OCCASION_YEAR_UNKNOWN_MAX)})`;

const STATUSES = new Set(['pending', 'wished', 'no_answer', 'wrong_number', 'wrong_date', 'skip']);
const YMD_RE   = /^\d{4}-\d{2}-\d{2}$/;
/* A real calendar day only: '2027-02-29' or '2026-13-01' is rejected here as a
   400 instead of failing inside PostgreSQL's ::date cast as a 500. */
const calendarYmd = (v) => {
    const raw = String(v || '');
    if (!YMD_RE.test(raw)) return null;
    const [y, m, d] = raw.split('-').map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? raw : null;
};
const safeYmd  = (v, fallback = null) => calendarYmd(v) ?? fallback;
/* The register lists every occurrence inside the window, so its cost grows with
   the number of years the window spans. One leap year (366 days) covers every
   occasion once and keeps any single request bounded. */
const MAX_LIST_WINDOW_DAYS = 366;
const windowDays = (lo, hi) => Math.round((Date.parse(`${hi}T00:00:00Z`) - Date.parse(`${lo}T00:00:00Z`)) / 86_400_000) + 1;

const badFilter = (message) => {
    const error = new Error(message);
    error.status = 400;
    throw error;
};

const parseRsoFilter = (value) => {
    const raw = value == null ? '' : String(value).trim();
    if (!raw) return null;
    if (raw === 'unassigned') return raw;
    if (!/^[1-9]\d*$/.test(raw)) {
        return badFilter('rso must be a positive numeric employee code or "unassigned".');
    }
    const code = Number(raw);
    if (!Number.isSafeInteger(code)) {
        return badFilter('rso must be a positive numeric employee code or "unassigned".');
    }
    return code;
};

const parseCallStatusFilter = (value) => {
    const status = value == null ? '' : String(value).trim();
    if (!status) return null;
    if (!STATUSES.has(status)) return badFilter('Invalid callStatus.');
    return status;
};

const parsePhotoFilter = (value) => {
    const submitted = value == null ? '' : String(value).trim();
    if (!submitted) return null;
    if (!['yes', 'no'].includes(submitted)) {
        return badFilter('photoSubmitted must be "yes" or "no".');
    }
    return submitted;
};

/* Month lock: call status / celebrated / photo can only be changed during the
   celebration's OWN calendar month (IST). Once the month rolls over the record
   is frozen — e.g. in July a June celebration can no longer be touched. */
const CELEB_TZ = process.env.CRM_CRON_TZ || 'Asia/Kolkata';
const monthIST = () => new Intl.DateTimeFormat('en-CA', { timeZone: CELEB_TZ }).format(new Date()).slice(0, 7);
const assertEditableMonth = (cd) => {
    if (String(cd).slice(0, 7) < monthIST()) {
        const e = new Error('This celebration is from a previous month and is locked — call status, celebrated and photo can only be updated during the celebration month.');
        e.status = 403; throw e;
    }
};

/* The session carries the account id as `sub` (the JWT subject); `id` exists
   only on older callers. wished_by and dates_corrected_by store that id. They
   have no account-type column, so an admin and an employee with the same id
   are not told apart there; `type` is kept for callers and the name still
   identifies the person. */
const actorOf = (user) => {
    const id = Number(user?.sub ?? user?.id);
    return {
        id:   Number.isSafeInteger(id) && id > 0 ? id : null,
        type: user?.account_type || null,
        name: user?.name || user?.full_name || user?.username || user?.email || null,
    };
};

/* Scope filter on crm.customers alias `c`. Returns { sql, params, nextIdx }.
   Exported: the CRM work queue's occasion arm (customerWorkflow.service.js)
   applies exactly this rule rather than a copy of it. */
export const scopeFor = (user, startIdx, { ownerJoined = false } = {}) => {
    if (!user || ['super_admin', 'admin'].includes(user.role)) {
        return { sql: '', params: [], nextIdx: startIdx };
    }
    if (['branch_manager', 'manager', 'floor_manager'].includes(user.role)) {
        const ids = Array.isArray(user.branch_ids) ? user.branch_ids.map(Number).filter(Boolean) : [];
        if (!ids.length) return { sql: 'AND 1=0', params: [], nextIdx: startIdx };
        return { sql: `AND c.branch_id = ANY($${startIdx}::int[])`, params: [ids], nextIdx: startIdx + 1 };
    }
    const emp = rsoEmpNumber(user);
    if (emp === null) return { sql: 'AND 1=0', params: [], nextIdx: startIdx };
    const owner = ownerJoined ? occasionOwnerFilter(user) : `AND EXISTS (
        SELECT 1 FROM (SELECT 1) AS anchor ${occasionOwnerJoin()} WHERE TRUE ${occasionOwnerFilter(user)}
    )`;
    return { sql: `AND c.rso_emp_code = $${startIdx}::int ${owner}`, params: [emp], nextIdx: startIdx + 1 };
};

// Older installations can still read ERP birthdays and anniversaries until
// their manager-event column is available. Only repeat read-only statements.
export const withManagerEvents = async (read) => {
    try {
        return await read(true);
    } catch (error) {
        if (error.code !== '42703' || !/manager_events/.test(error.message)) throw error;
        return read(false);
    }
};

// Numeric, authenticated employee ID. A missing employee ID never owns a call.
export const occasionOwnerFilter = (user) => {
    if (user?.role !== 'user') return '';
    const id = Number(user.sub ?? user.id);
    return Number.isSafeInteger(id) && id > 0 ? `AND occasion_owner.id=${id}` : 'AND FALSE';
};

/* ─── Call history storage (W11-02) ─────────────────────────────────────
   The history lives in the approved customer workflow tables. On a database
   where that migration is not applied yet, the register still works without
   history and says so (history 'not_configured'); after a miss the tables
   are re-checked a minute later, so applying the migration needs no restart. */
const HISTORY_RECHECK_MS = 60_000;
let historyAbsentUntil = 0;
const HISTORY_TABLES_RE = /customer_tasks|customer_calls|customer_activity_events/;
const isMissingHistory = (error) => error?.code === '42P01' && HISTORY_TABLES_RE.test(String(error?.message ?? ''));
const historyAvailable = () => Date.now() >= historyAbsentUntil;
const markHistoryAbsent = () => {
    historyAbsentUntil = Date.now() + HISTORY_RECHECK_MS;
    console.warn('[celebrations] The customer workflow tables are not applied; celebration calls are saved without history until 2026_09_13_customer_workflows.sql is applied.');
};
/** Forget a remembered missing-history result (tests). */
export const resetHistoryCache = () => { historyAbsentUntil = 0; };
/* Latest events shown with each register row; the full history is in the
   follow-up task (workflow 'occasion') and on Customer 360. */
export const HISTORY_PREVIEW = 5;

const assertCustomerInScope = async (user, branchId, custId) => {
    const scope = scopeFor(user, 3);
    const { rowCount } = await pool.query(
        `SELECT 1 FROM crm.customers c
          WHERE c.branch_id = $1 AND c.cust_id = $2 ${scope.sql} LIMIT 1`,
        [branchId, custId, ...scope.params],
    );
    if (!rowCount) { const e = new Error('Customer not found or outside your access.'); e.status = 403; throw e; }
};

/* ROSTER (W2-10): the register's showroom and RSO filter choices are
   selectors, so a deactivated showroom is left out (owner decision: closed
   showrooms leave selectors and new work, not history). Production's
   core.v_active_branches applies no filter of its own, hence the explicit
   is_active = TRUE. The register rows, issues and report below keep
   core.branches: they resolve past records. */
export const filterOptions = async ({ user } = {}) => {
    const scope = scopeFor(user, 1);
    const params = scope.params;
    const [showroomResult, rsoResult] = await Promise.all([
        pool.query(`
            SELECT c.branch_id, b.code AS showroom_code,
                   bool_or(c.rso_emp_code IS NULL) AS has_unassigned
              FROM crm.customers c
              JOIN core.v_active_branches b ON b.id = c.branch_id AND b.is_active = TRUE
             WHERE TRUE ${scope.sql}
             GROUP BY c.branch_id, b.code
             ORDER BY b.code, c.branch_id`, params),
        pool.query(`
            SELECT c.branch_id, b.code AS showroom_code,
                   c.rso_emp_code, MAX(c.rso_name) AS rso_name
              FROM crm.customers c
              JOIN core.v_active_branches b ON b.id = c.branch_id AND b.is_active = TRUE
             WHERE c.rso_emp_code IS NOT NULL ${scope.sql}
             GROUP BY c.branch_id, b.code, c.rso_emp_code
             ORDER BY MAX(c.rso_name) NULLS LAST, c.rso_emp_code, b.code`, params),
    ]);

    return {
        showrooms: showroomResult.rows.map(({ branch_id, showroom_code }) => ({
            branch_id,
            showroom_code,
        })),
        rsos: rsoResult.rows,
        hasUnassigned: showroomResult.rows.some((row) => row.has_unassigned === true),
    };
};

/* ─── LIST (combined birthday + anniversary, grouped per celebration day) ─ */
export const list = (input = {}) => withManagerEvents((events) => listRegister(input, events));

const listRegister = async ({
    user,
    from,
    to,
    branchId,
    q,
    rso,
    callStatus,
    photoSubmitted,
    customerId,
    page = 1,
    perPage = PAGINATION_PAGE_SIZE,
} = {}, events) => {
    const lo = safeYmd(from);
    if (!lo) { const e = new Error('from date required (YYYY-MM-DD).'); e.status = 400; throw e; }
    const t  = safeYmd(to, lo);
    const hi = t && t >= lo ? t : lo;
    if (windowDays(lo, hi) > MAX_LIST_WINDOW_DAYS) {
        badFilter(`Choose a celebration window of up to ${MAX_LIST_WINDOW_DAYS} days.`);
    }
    const year = Number(hi.slice(0, 4));     // window end year: last year the occurrence series expands to
    const selectedRso = parseRsoFilter(rso);
    const selectedCallStatus = parseCallStatusFilter(callStatus);
    const selectedPhoto = parsePhotoFilter(photoSubmitted);

    const params = [lo, hi, year];           // $1 from, $2 to, $3 year
    let idx = 4;
    const scope = scopeFor(user, idx, { ownerJoined: true }); idx = scope.nextIdx; params.push(...scope.params);
    let branchSql = '';
    if (branchId) { branchSql = `AND c.branch_id = $${idx}`; params.push(Number(branchId)); idx += 1; }
    if (customerId != null) {
        if (!Number.isSafeInteger(Number(branchId)) || Number(branchId) <= 0 || typeof customerId !== 'string' || !customerId.trim()) badFilter('Choose the customer and showroom together.');
        branchSql += ` AND c.cust_id = $${idx}`; params.push(customerId); idx += 1;
    }
    let searchSql = '';
    if (q && String(q).trim()) {
        searchSql = `AND (c.name ILIKE $${idx} OR c.mobile ILIKE $${idx} OR c.cust_id ILIKE $${idx})`;
        params.push(`%${String(q).trim()}%`); idx += 1;
    }

    const statePredicates = [];
    if (selectedRso === 'unassigned') {
        statePredicates.push('g.rso_emp_code IS NULL');
    } else if (selectedRso != null) {
        statePredicates.push(`g.rso_emp_code = $${idx}`);
        params.push(selectedRso); idx += 1;
    }
    if (selectedCallStatus) {
        statePredicates.push(`COALESCE(ce.call_status, 'pending') = $${idx}`);
        params.push(selectedCallStatus); idx += 1;
    }
    if (selectedPhoto === 'yes') statePredicates.push('ce.photo_data IS NOT NULL');
    if (selectedPhoto === 'no') statePredicates.push('ce.photo_data IS NULL');
    const stateSql = statePredicates.length ? `WHERE ${statePredicates.join(' AND ')}` : '';

    /* Occurrences, never 'MM-DD' text or make_date(<end year>, …). Each occasion
       is expanded over the window's years ($1's year to $3) and joined to the
       window's days on d = crm.occurrence_on(occasion, year), which is the same
       as occurrence_on(occasion, year(d)) = d but hash-joinable instead of a
       customers × days nested loop. celebration_date is therefore the real day
       inside the window: a 28-Dec birthday in 2026-12-25..2027-01-05 is
       2026-12-28 (turning counts from that year), a 29-Feb occasion is observed
       on 28-Feb in non-leap years, and a window ending in a non-leap year can
       never build 29 February. crm.celebrations rows stay keyed by that day. */
    // HISTORICAL: labels each customer's showroom, a since-closed one included (past windows keep their rows).
    const assignedEmployee = user?.role === 'user';
    const ownerJoin = assignedEmployee ? occasionOwnerJoin() : '';
    const customerFilter = `${scope.sql} ${branchSql} ${searchSql}`;
    const customerFields = `c.branch_id, c.cust_id, c.name, c.mobile, c.rso_emp_code,
               ${assignedEmployee ? 'occasion_owner.full_name' : 'c.rso_name'} AS rso_name, c.rso_name_raw,
               b.code AS showroom_code,
               c.birthday AS bday_sp, c.corrected_birthday AS bday_corr,
               c.anniversary AS anniv_sp, c.corrected_anniversary AS anniv_corr`;
    const arm = (occ, effCol, corrCol) => `
        SELECT ${customerFields}, '${occ}'::text AS occ_type,
               ${effCol} AS occ_date, (${corrCol} IS NOT NULL) AS occ_corrected,
               d.day::date AS celebration_date, NULL::text AS event_id, NULL::text AS title, NULL::text AS event_type
          FROM crm.customers c
          JOIN core.branches b ON b.id = c.branch_id
          ${ownerJoin}
         CROSS JOIN generate_series(EXTRACT(YEAR FROM $1::date)::int, $3::int) AS y(yr)
          JOIN generate_series($1::date::timestamp, $2::date::timestamp, interval '1 day') AS d(day)
            ON d.day::date = crm.occurrence_on(${effCol}, y.yr)
         WHERE ${effCol} IS NOT NULL ${customerFilter}`;

    const eventArm = events ? `UNION ALL
        SELECT ${customerFields}, 'event'::text, inv.celebration_date, FALSE, inv.celebration_date,
               guest->>'id', guest->>'title', guest->>'type'
          FROM crm.celebrations inv
          CROSS JOIN LATERAL jsonb_array_elements(inv.manager_events) AS guest
          JOIN crm.customers c ON c.branch_id=inv.branch_id AND c.cust_id=inv.cust_id
          JOIN core.branches b ON b.id=c.branch_id
          ${ownerJoin}
         WHERE inv.manager_events <> '[]'::jsonb AND inv.celebration_date BETWEEN $1::date AND $2::date ${customerFilter}` : '';
    const baseCte = `
        WITH occ AS (
            ${arm('birthday',    'COALESCE(c.corrected_birthday, c.birthday)',       'c.corrected_birthday')}
            UNION ALL
            ${arm('anniversary', 'COALESCE(c.corrected_anniversary, c.anniversary)', 'c.corrected_anniversary')}
            ${eventArm}
        ),
        grp AS (
            SELECT branch_id, cust_id, celebration_date,
                   MAX(name) AS customer_name, MAX(mobile) AS mobile,
                   MAX(rso_emp_code) AS rso_emp_code, MAX(rso_name) AS rso_name, MAX(rso_name_raw) AS rso_name_raw,
                   MAX(showroom_code) AS showroom_code,
                   MAX(bday_sp) AS bday_sp, MAX(bday_corr) AS bday_corr,
                   MAX(anniv_sp) AS anniv_sp, MAX(anniv_corr) AS anniv_corr,
                   json_agg(CASE WHEN occ_type='event' THEN json_build_object(
                       'type','event', 'title',title, 'event_type',event_type, 'id',event_id,
                       'date',to_char(celebration_date,'DD Mon'), 'turning',NULL,'year_known',FALSE,'corrected',FALSE
                   ) ELSE json_build_object(
                       'type', occ_type,
                       'turning', CASE WHEN ${yearKnownSql('occ_date')}
                                       THEN EXTRACT(YEAR FROM celebration_date)::int - EXTRACT(YEAR FROM occ_date)::int END,
                       'date', to_char(occ_date, 'DD Mon'),
                       'year_known', ${yearKnownSql('occ_date')},
                       'corrected', occ_corrected
                   ) END ORDER BY occ_type, title, event_id) AS occasions
              FROM occ
             GROUP BY branch_id, cust_id, celebration_date
        )`;

    const summary = (await pool.query(`
        ${baseCte}
        SELECT count(*)::int                                                                AS total,
               count(*) FILTER (WHERE COALESCE(ce.call_status,'pending') = 'wished')::int   AS wished,
               count(*) FILTER (WHERE COALESCE(ce.celebrated, false) AND ce.photo_data IS NOT NULL)::int AS celebrated,
               count(*) FILTER (WHERE COALESCE(ce.call_status,'pending') = 'pending')::int  AS pending
          FROM grp g
          LEFT JOIN crm.celebrations ce
                 ON ce.branch_id = g.branch_id AND ce.cust_id = g.cust_id
                AND ce.celebration_date = g.celebration_date
          ${stateSql}`, params)).rows[0]
        || { total: 0, wished: 0, celebrated: 0, pending: 0 };

    const safePage = Math.max(1, Number(page) || 1);
    const cap      = Math.min(Math.max(1, Number(perPage) || PAGINATION_PAGE_SIZE), 5000);
    const offset   = (safePage - 1) * cap;
    const limIdx = idx, offIdx = idx + 1;

    /* The page's rows, then per row (at most one page): the customer's
       do-not-contact state and the latest call history of that celebration
       day. HISTORICAL join to crm.customers: a closed showroom's past rows
       still resolve. */
    const pageSql = `
        ${baseCte},
        page AS (
        SELECT g.branch_id, g.cust_id AS customer_id, g.customer_name, g.mobile,`;
    const decorate = (contactColumns, withHistory) => `
        SELECT page.*, ${contactRestrictionJsonSql('cr', contactColumns)} AS contact_restriction${withHistory ? `,
               ot.id AS occasion_task_id,
               (SELECT COALESCE(jsonb_agg(to_jsonb(h) ORDER BY h.created_at DESC, h.id DESC), '[]'::jsonb) FROM (
                    SELECT a.id, a.event_type, a.created_at, a.actor_name, a.reason AS remark,
                           l.business_outcome AS call_status, l.attempt_at, l.created_at AS entered_at, l.disposition
                      FROM crm.customer_activity_events a
                      LEFT JOIN crm.customer_calls l ON l.id = a.call_id
                     WHERE a.task_id = ot.id
                     ORDER BY a.created_at DESC, a.id DESC
                     LIMIT ${Number(HISTORY_PREVIEW)}) h) AS call_history,
               (SELECT COUNT(*)::int FROM crm.customer_activity_events a WHERE a.task_id = ot.id) AS call_history_total,
               (SELECT COUNT(*)::int FROM crm.customer_calls l WHERE l.task_id = ot.id) AS call_attempts` : ''}
          FROM page
          LEFT JOIN crm.customers cr ON cr.branch_id = page.branch_id AND cr.cust_id = page.customer_id${withHistory ? `
          LEFT JOIN crm.customer_tasks ot ON ot.workflow = '${OCCASION_WORKFLOW}'
               AND ot.source_event_key = 'occasion:' || page.branch_id::text || ':' || page.customer_id || ':' || page.celebration_date` : ''}
         ORDER BY page.celebration_date ASC, page.customer_name ASC, page.branch_id ASC, page.customer_id ASC`;

    const readPage = (contactColumns, withHistory) => pool.query(`
        ${pageSql}
               g.rso_emp_code, g.rso_name, g.rso_name_raw, g.showroom_code,
               to_char(g.celebration_date, 'YYYY-MM-DD')  AS celebration_date,
               to_char(g.celebration_date, 'DD Mon')      AS celebration_md,
               g.occasions,
               to_char(COALESCE(g.bday_corr,  g.bday_sp),  'YYYY-MM-DD') AS birthday,
               to_char(COALESCE(g.anniv_corr, g.anniv_sp), 'YYYY-MM-DD') AS anniversary,
               ${yearKnownSql('COALESCE(g.bday_corr, g.bday_sp)')}   AS birthday_year_known,
               ${yearKnownSql('COALESCE(g.anniv_corr, g.anniv_sp)')} AS anniversary_year_known,
               (g.bday_corr  IS NOT NULL) AS birthday_corrected,
               (g.anniv_corr IS NOT NULL) AS anniversary_corrected,
               to_char(g.bday_sp,  'YYYY-MM-DD') AS birthday_sp,
               to_char(g.anniv_sp, 'YYYY-MM-DD') AS anniversary_sp,
               ce.id AS celebration_id,
               COALESCE(ce.call_status, 'pending') AS call_status,
               COALESCE(ce.celebrated, false)      AS celebrated,
               (ce.photo_data IS NOT NULL)         AS has_photo,
               ce.notes, ce.wished_by_name, ce.wished_at
          FROM grp g
          LEFT JOIN crm.celebrations ce
                 ON ce.branch_id = g.branch_id AND ce.cust_id = g.cust_id
                AND ce.celebration_date = g.celebration_date
          ${stateSql}
         ORDER BY g.celebration_date ASC, g.customer_name ASC, g.branch_id ASC, g.cust_id ASC
         LIMIT $${limIdx} OFFSET $${offIdx})
        ${decorate(contactColumns, withHistory)}`,
    [...params, cap, offset]);

    /* A database without the workflow migration lists rows without history
       (no call_history field: unavailable, never an empty history). */
    const { rows, contactColumns } = await withContactColumns(async (present) => {
        if (historyAvailable()) {
            try {
                return { rows: (await readPage(present, true)).rows, contactColumns: present };
            } catch (error) {
                if (!isMissingHistory(error)) throw error;
                markHistoryAbsent();
            }
        }
        return { rows: (await readPage(present, false)).rows, contactColumns: present };
    });

    return { rows: rows.map((row) => registerRow(user, row, contactColumns)), total: summary.total, page: safePage, perPage: cap, year, kpis: summary };
};

/* Contact policy on one register row. Only fields the row carries are
   touched. An RSO's own customers are their assigned calls, so the policy
   table decides whether the number shows in full. */
const registerRow = (user, row, contactColumns) => ({
    ...row,
    ...(Object.hasOwn(row, 'mobile') ? {
        mobile: maskContact(row.mobile, user, { purpose: 'assigned_call' }),
        contact_masked: contactMaskedFor(user, { purpose: 'assigned_call' }),
    } : {}),
    ...(Object.hasOwn(row, 'contact_restriction')
        ? { contact_restriction: contactRestrictionOf(row.contact_restriction, { configured: contactColumns }) } : {}),
});

/* ─── DATA ISSUES — wrong / corrected DOB-DOA, by showroom + RSO ─────────
   "Wrong" = flagged on a call (crm.celebrations.call_status='wrong_date')
   OR already corrected (crm.customers.corrected_* set). All-time (not
   window-scoped) — these are permanent data-quality issues. Scoped like
   the rest (admin all / manager branch / RSO own). */
export const issues = async ({ user, page = 1, perPage = PAGINATION_PAGE_SIZE } = {}) => {
    const safePage = Math.max(1, Math.trunc(Number(page) || 1));
    const cap = PAGINATION_PAGE_SIZE;
    const offset = (safePage - 1) * cap;
    const scope = scopeFor(user, 1);
    const params = scope.params;
    // HISTORICAL: all-time data-quality rows keep the label of the showroom that holds the customer.
    const cte = `
        WITH flagged AS (
            SELECT DISTINCT branch_id, cust_id
              FROM crm.celebrations WHERE call_status = 'wrong_date'
        ),
        affected AS (
            SELECT c.branch_id, c.cust_id, c.name, c.mobile,
                   c.rso_emp_code, c.rso_name, b.code AS showroom_code,
                   (f.cust_id IS NOT NULL)                                                   AS flagged,
                   (c.corrected_birthday IS NOT NULL OR c.corrected_anniversary IS NOT NULL) AS corrected,
                   to_char(c.birthday,              'YYYY-MM-DD') AS birthday_sp,
                   to_char(c.corrected_birthday,    'YYYY-MM-DD') AS birthday_corrected,
                   to_char(c.anniversary,           'YYYY-MM-DD') AS anniversary_sp,
                   to_char(c.corrected_anniversary, 'YYYY-MM-DD') AS anniversary_corrected
              FROM crm.customers c
              JOIN core.branches b ON b.id = c.branch_id
              LEFT JOIN flagged f ON f.branch_id = c.branch_id AND f.cust_id = c.cust_id
             WHERE (f.cust_id IS NOT NULL
                    OR c.corrected_birthday IS NOT NULL
                    OR c.corrected_anniversary IS NOT NULL)
               ${scope.sql}
        )`;
    const totals = (await pool.query(`${cte}
        SELECT count(*)::int AS affected,
               count(*) FILTER (WHERE flagged)::int   AS flagged,
               count(*) FILTER (WHERE corrected)::int AS corrected
          FROM affected`, params)).rows[0] || { affected: 0, flagged: 0, corrected: 0 };
    const byShowroom = (await pool.query(`${cte}
        SELECT showroom_code, branch_id, count(*)::int AS total,
               count(*) FILTER (WHERE flagged)::int   AS flagged,
               count(*) FILTER (WHERE corrected)::int AS corrected
          FROM affected GROUP BY showroom_code, branch_id ORDER BY total DESC`, params)).rows;
    const byRso = (await pool.query(`${cte}
        SELECT rso_emp_code, MAX(rso_name) AS rso_name, count(*)::int AS total,
               count(*) FILTER (WHERE flagged)::int   AS flagged,
               count(*) FILTER (WHERE corrected)::int AS corrected
          FROM affected GROUP BY rso_emp_code ORDER BY total DESC`, params)).rows;
    const limIdx = params.length + 1;
    const offIdx = limIdx + 1;
    const rows = (await pool.query(`${cte}
        SELECT branch_id, cust_id AS customer_id, name AS customer_name, mobile,
               rso_emp_code, rso_name, showroom_code, flagged, corrected,
               birthday_sp, birthday_corrected, anniversary_sp, anniversary_corrected
          FROM affected ORDER BY showroom_code, name
         LIMIT $${limIdx} OFFSET $${offIdx}`, [...params, cap, offset])).rows;
    const total = Number(totals.affected) || 0;
    return {
        totals,
        byShowroom,
        byRso,
        rows,
        total,
        page: safePage,
        perPage: cap,
        pages: total ? Math.ceil(total / cap) : 0,
    };
};

/* ─── REPORT — celebrations DONE (celebrated + photo) by showroom + RSO ───
   Same definition the RSO/SM/FM scoring uses: a celebration COUNTS only when
   it's marked celebrated AND has a photo. Window = [from, to]; scope-aware
   (admin all / manager branch / RSO own).
   The window reads the stored celebration_date. The register keys each record
   by the observed occurrence it was listed under (crm.occurrence_on), so that
   stored day is already the real calendar day. The report deliberately does not
   re-filter by the customer's current dates: a later date correction must not
   erase a celebration that happened, and targets.service.js scores incentives
   on this same stored date. */
export const report = async ({ user, from, to, branchId } = {}) => {
    const lo = safeYmd(from);
    if (!lo) { const e = new Error('from date required (YYYY-MM-DD).'); e.status = 400; throw e; }
    const t  = safeYmd(to, lo);
    const hi = t && t >= lo ? t : lo;

    const params = [lo, hi];                 // $1 from, $2 to
    let idx = 3;
    const scope = scopeFor(user, idx); idx = scope.nextIdx; params.push(...scope.params);
    let branchSql = '';
    if (branchId) { branchSql = `AND c.branch_id = $${idx}`; params.push(Number(branchId)); idx += 1; }

    // HISTORICAL: celebrations already done are counted under their showroom, closed or not.
    const cte = `
        WITH done AS (
            SELECT c.branch_id, c.cust_id, c.rso_emp_code, c.rso_name, b.code AS showroom_code
              FROM crm.celebrations ce
              JOIN crm.customers   c ON c.branch_id = ce.branch_id AND c.cust_id = ce.cust_id
              JOIN core.branches   b ON b.id = c.branch_id
             WHERE ce.celebrated = TRUE AND ce.photo_data IS NOT NULL
               AND ce.celebration_date BETWEEN $1::date AND $2::date
               ${scope.sql} ${branchSql}
        )`;
    const total = (await pool.query(`${cte} SELECT count(*)::int AS n FROM done`, params)).rows[0]?.n || 0;
    const byShowroom = (await pool.query(`${cte}
        SELECT showroom_code, branch_id, count(*)::int AS total
          FROM done GROUP BY showroom_code, branch_id ORDER BY total DESC`, params)).rows;
    const byRso = (await pool.query(`${cte}
        SELECT rso_emp_code, MAX(rso_name) AS rso_name, count(*)::int AS total
          FROM done GROUP BY rso_emp_code ORDER BY total DESC`, params)).rows;
    return { total, byShowroom, byRso, from: lo, to: hi };
};

/* ─── UPDATE call-status / celebrated / notes (per celebration day) ─────── */

/* Call results: statuses that record a call to the customer. 'pending' is a
   reset and 'skip' a decision not to call; neither is a call. */
const CALL_RESULT_STATUSES = new Set(['wished', 'no_answer', 'wrong_number', 'wrong_date']);
/* The calls that reached the customer, the only ones with an answer. */
const REACHED_STATUSES = new Set(['wished', 'wrong_date']);
const REQUEST_KEY_RE = /^[A-Za-z0-9_-]{16,100}$/;
/* The occasion task is the history container of one celebration day, never
   open work: the Celebrations register holds the live status, and the month
   lock freezes the day afterwards, so nothing would ever close an active
   occasion task. It is therefore written 'completed' on every celebration
   write (completed_at = the first write), whatever the call status. Every
   active-task reader (follow-up queues, overlap checks, "n other open",
   Customer directory callbacks, Customer 360 open and overdue) reads
   task_state NOT IN ('completed','cancelled') and so never counts it; the
   follow-up MIS leaves occasion tasks out of its task counts too and keeps
   their calls as attempts (W11-02 review). */
const OCCASION_TASK_STATE = 'completed';
const celebrationError = (message, status, extra = {}) => Object.assign(new Error(message), { status }, extra);

const TASK_SNAPSHOT = (alias) => `jsonb_build_object('id', ${alias}.id, 'customer_id', ${alias}.customer_id,
    'task_state', ${alias}.task_state, 'assigned_employee_id', ${alias}.assigned_employee_id, 'due_at', ${alias}.due_at,
    'version', ${alias}.version, 'claimed_by_type', ${alias}.claimed_by_type, 'claimed_by_id', ${alias}.claimed_by_id,
    'claimed_by_name', ${alias}.claimed_by_name, 'claimed_at', ${alias}.claimed_at)`;

/* One statement, so it is atomic (see "Celebration write transactions"
   below for the locks taken around it):
     prev / prev_task  the stored celebration and occasion task before it;
     seen              a stored request with this key (a replay);
     cust              the customer, its do-not-contact state and the
                       occasions observed on the day (the task reason). It
                       locks the customer row FOR KEY SHARE, and every write
                       below reads `decision`, which reads `cust`, so the
                       customer row is always locked before the celebration
                       and task rows (the order recordOptOut uses);
     facts / decision  is this a call, a status change, a remark or a
                       celebrated change; is it refused for a do-not-contact
                       customer; can it be attributed to a person;
     cel               the crm.celebrations upsert. The latest remark stays on
                       the row for older readers; an empty remark keeps it;
     task              the occasion task (ON CONFLICT: one per day), always
                       'completed' (OCCASION_TASK_STATE);
     call / event      the call attempt and the activity event, appended.
   Nothing is written for a replay or a refused call. Parameters $1-$8 keep
   the order of the original upsert. */
const occasionUpdateSql = (contactColumns) => `
    WITH prev AS (
        SELECT ce.call_status, ce.celebrated FROM crm.celebrations ce
         WHERE ce.branch_id = $1::int AND ce.cust_id = $2::text AND ce.celebration_date = $3::date
    ), seen AS (
        SELECT a.request_fingerprint, a.result FROM crm.customer_activity_events a WHERE a.request_key = $12::text
    ), cust AS (
        SELECT c.id, ${contactRestrictedSql('c', contactColumns)} AS restricted,
               ${contactColumns ? 'c.contact_restriction' : 'NULL::text'} AS restriction,
               concat_ws(' and ',
                   CASE WHEN crm.occurrence_on(COALESCE(c.corrected_birthday, c.birthday), EXTRACT(YEAR FROM $3::date)::int) = $3::date THEN 'Birthday' END,
                   CASE WHEN crm.occurrence_on(COALESCE(c.corrected_anniversary, c.anniversary), EXTRACT(YEAR FROM $3::date)::int) = $3::date THEN 'Anniversary' END
               ) AS occasions
          FROM crm.customers c WHERE c.branch_id = $1::int AND c.cust_id = $2::text
           FOR KEY SHARE OF c
    ), prev_task AS (
        SELECT t.* FROM crm.customer_tasks t WHERE t.workflow = '${OCCASION_WORKFLOW}' AND t.source_event_key = $14::text
    ), facts AS (
        SELECT COALESCE((SELECT call_status FROM prev), 'pending') AS before_status,
               COALESCE((SELECT celebrated FROM prev), FALSE) AS before_celebrated,
               COALESCE(btrim($6::text), '') <> '' AS has_remark,
               NOT EXISTS (SELECT 1 FROM seen) AS fresh,
               ($7::int IS NOT NULL AND $9::text IN ('admin','employee') AND EXISTS (SELECT 1 FROM cust)) AS attributable,
               COALESCE((SELECT restricted FROM cust), FALSE) AS restricted
    ), decision AS (
        SELECT f.*, x.status_changed, x.celebrated_changed, x.is_call,
               (x.is_call AND f.restricted) AS blocked,
               (x.is_call OR x.status_changed OR f.has_remark OR x.celebrated_changed) AS records
          FROM facts f
         CROSS JOIN LATERAL (SELECT $4::text <> f.before_status AS status_changed,
                                    $5::boolean <> f.before_celebrated AS celebrated_changed,
                                    ($15::boolean AND ($4::text <> f.before_status OR $10::timestamptz IS NOT NULL OR $11::text IS NOT NULL)) AS is_call) x
    ), cel AS (
        INSERT INTO crm.celebrations
            (branch_id, cust_id, celebration_date, call_status, celebrated, notes,
             wished_by, wished_by_name, wished_at, updated_at)
        SELECT $1::int, $2::text, $3::date, $4::text, $5::boolean, NULLIF(btrim($6::text), ''), $7::int, $8::text,
               CASE WHEN $4::text = 'wished' THEN COALESCE($10::timestamptz, NOW()) END, NOW()
          FROM decision WHERE decision.fresh AND NOT decision.blocked
        ON CONFLICT (branch_id, cust_id, celebration_date) DO UPDATE SET
            call_status    = EXCLUDED.call_status,
            celebrated     = EXCLUDED.celebrated,
            notes          = COALESCE(EXCLUDED.notes, crm.celebrations.notes),
            wished_by      = EXCLUDED.wished_by,
            wished_by_name = EXCLUDED.wished_by_name,
            wished_at      = CASE WHEN EXCLUDED.call_status = 'wished'
                                  THEN COALESCE(crm.celebrations.wished_at, EXCLUDED.wished_at, NOW())
                                  ELSE crm.celebrations.wished_at END,
            updated_at     = NOW()
        RETURNING id, call_status, celebrated, notes,
                  (photo_data IS NOT NULL) AS has_photo, wished_by_name, wished_at
    ), task AS (
        INSERT INTO crm.customer_tasks
            (customer_id, workflow, source_event_key, source_type, source_ref, reason, task_state, due_at, completed_at)
        SELECT cust.id, '${OCCASION_WORKFLOW}', $14::text, 'occasion', to_char($3::date, 'YYYY-MM-DD'),
               left(COALESCE(NULLIF(cust.occasions, ''), 'Occasion') || ' call for ' || to_char($3::date, 'DD Mon YYYY'), 500),
               '${OCCASION_TASK_STATE}', (($3::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'), NOW()
          FROM cust, decision
         WHERE decision.fresh AND NOT decision.blocked AND decision.records AND decision.attributable
        ON CONFLICT (workflow, source_event_key) DO UPDATE SET
            task_state   = EXCLUDED.task_state,
            version      = crm.customer_tasks.version + 1,
            updated_at   = NOW(),
            completed_at = COALESCE(crm.customer_tasks.completed_at, NOW())
        RETURNING *
    ), call AS (
        INSERT INTO crm.customer_calls
            (task_id, customer_id, direction, business_outcome, remark, actor_type, actor_id, actor_name, attempt_at, disposition)
        SELECT task.id, task.customer_id, 'outbound', $4::text, NULLIF(btrim($6::text), ''), $9::text, $7::int, $8::text,
               COALESCE($10::timestamptz, NOW()), $11::text
          FROM task, decision WHERE decision.is_call
        RETURNING id
    ), event AS (
        INSERT INTO crm.customer_activity_events
            (customer_id, task_id, call_id, event_type, actor_type, actor_id, actor_name, reason,
             before_state, after_state, request_key, request_fingerprint, result)
        SELECT task.customer_id, task.id, (SELECT id FROM call),
               CASE WHEN decision.is_call THEN 'occasion_call_logged'
                    WHEN decision.status_changed THEN 'occasion_status_changed'
                    WHEN decision.has_remark THEN 'occasion_note'
                    ELSE 'occasion_celebrated_changed' END,
               $9::text, $7::int, $8::text, NULLIF(btrim($6::text), ''),
               (SELECT ${TASK_SNAPSHOT('p')} || jsonb_build_object('celebration',
                        jsonb_build_object('call_status', decision.before_status, 'celebrated', decision.before_celebrated))
                  FROM prev_task p),
               ${TASK_SNAPSHOT('task')} || jsonb_build_object('celebration',
                    jsonb_build_object('call_status', $4::text, 'celebrated', $5::boolean)),
               $12::text, $13::text,
               jsonb_build_object('task', ${TASK_SNAPSHOT('task')}, 'callId', (SELECT id FROM call),
                    'celebration', jsonb_build_object('call_status', $4::text, 'celebrated', $5::boolean,
                        'celebration_date', to_char($3::date, 'YYYY-MM-DD')))
          FROM task, decision
        RETURNING id, event_type
    )
    SELECT cel.id, cel.call_status, cel.celebrated, cel.notes, cel.has_photo, cel.wished_by_name, cel.wished_at,
           decision.blocked, decision.records, decision.attributable, decision.fresh,
           (SELECT restriction FROM cust) AS restriction,
           (SELECT to_jsonb(task) FROM task) AS occasion_task,
           (SELECT id FROM call) AS call_id,
           (SELECT id FROM event) AS event_id, (SELECT event_type FROM event) AS event_type,
           (SELECT request_fingerprint FROM seen) AS seen_fingerprint, (SELECT result FROM seen) AS seen_result
      FROM decision LEFT JOIN cel ON TRUE`;

/* The original upsert, for a database without the workflow migration: no
   history can be kept there, and the response says so. */
const LEGACY_UPSERT_SQL = `
        INSERT INTO crm.celebrations
            (branch_id, cust_id, celebration_date, call_status, celebrated, notes,
             wished_by, wished_by_name, wished_at, updated_at)
        VALUES ($1,$2,$3,$4,$5,NULLIF(btrim($6), ''),$7,$8,
                CASE WHEN $4 = 'wished' THEN NOW() ELSE NULL END, NOW())
        ON CONFLICT (branch_id, cust_id, celebration_date) DO UPDATE SET
            call_status    = EXCLUDED.call_status,
            celebrated     = EXCLUDED.celebrated,
            notes          = COALESCE(EXCLUDED.notes, crm.celebrations.notes),
            wished_by      = EXCLUDED.wished_by,
            wished_by_name = EXCLUDED.wished_by_name,
            wished_at      = CASE WHEN EXCLUDED.call_status = 'wished'
                                  THEN COALESCE(crm.celebrations.wished_at, NOW())
                                  ELSE crm.celebrations.wished_at END,
            updated_at     = NOW()
        RETURNING id, call_status, celebrated, notes,
                  (photo_data IS NOT NULL) AS has_photo, wished_by_name, wished_at`;

/* BIGINT ids as text, as pg returns them, whether read from a row or a stored result. */
const idText = (value) => (value === null || value === undefined ? null : String(value));
const celebrationFields = (row) => ({
    id: row.id, call_status: row.call_status, celebrated: row.celebrated, notes: row.notes,
    has_photo: row.has_photo, wished_by_name: row.wished_by_name, wished_at: row.wished_at,
});

/* The statement's answer as the API result: a replay returns what the first
   request stored; a call for a do-not-contact customer is refused. */
const settleOccasionUpdate = (row, fingerprint) => {
    if (!row) throw celebrationError('Celebrations request failed.', 500);
    if (row.seen_fingerprint) {
        if (row.seen_fingerprint !== fingerprint) {
            throw celebrationError('This request identifier was already used for a different celebration update.', 409, { errorCode: 'request_key_reused' });
        }
        const stored = row.seen_result || {};
        return {
            ...(stored.celebration || {}),
            history: { recorded: true, replayed: true, task_id: idText(stored.task?.id), call_id: idText(stored.callId) },
        };
    }
    if (row.blocked === true) throw contactRestrictedError(row.restriction);
    let reason = null;
    if (!row.event_id) reason = row.attributable === false ? 'unattributed' : 'unchanged';
    if (reason === 'unattributed') console.warn('[celebrations] A celebration update without an attributable account was saved without call history.');
    return {
        ...celebrationFields(row),
        history: {
            recorded: Boolean(row.event_id), replayed: false, reason,
            event_type: row.event_type ?? null, call_id: idText(row.call_id), task_id: idText(row.occasion_task?.id),
        },
    };
};

/**
 * Save a celebration's call status, celebrated flag and a remark, and record
 * the call history (W11-02). Beyond the original fields it accepts:
 *   attemptedAt  when the call happened, up to 24 hours back (OQ-15), with a
 *                timezone; blank is now. Only with a call result.
 *   disposition  the customer's answer, from the disposition list, only on a
 *                call that reached them (wished, wrong date). 'do_not_contact'
 *                needs a remark (the reason) and marks the customer do not
 *                contact in the same transaction, audited on the occasion task.
 *   requestKey   a client key (^[A-Za-z0-9_-]{16,100}$) that makes a retry
 *                replay the stored result; without one each save is new. A
 *                double submit waits on the key's advisory lock and then
 *                replays, never a 500 on the unique request key.
 * celebrations.controller.js forwards all three (attemptedAt, disposition and
 * requestKey), so each one can reach this function over HTTP.
 * A call result (wished, no answer, wrong number, wrong date) that differs
 * from the stored status, or comes with a call time or an answer, is a call
 * attempt; a remark alone is a note; both keep every earlier remark. A
 * repeat attempt with an unchanged status (a second 'No answer') is logged
 * by sending its call time (attemptedAt, now or earlier), which is how the
 * register's "log another attempt" reaches it.
 */
export const update = async ({
    user, branchId, custId, celebrationDate, call_status, celebrated, notes, attemptedAt, disposition, requestKey,
} = {}) => {
    const cd = safeYmd(celebrationDate);
    if (!cd) { const e = new Error('celebrationDate (YYYY-MM-DD) required.'); e.status = 400; throw e; }
    assertEditableMonth(cd);
    if (call_status != null && !STATUSES.has(call_status)) { const e = new Error('Invalid call_status.'); e.status = 400; throw e; }
    const bId = Number(branchId);
    if (!bId || !custId) { const e = new Error('branchId and custId required.'); e.status = 400; throw e; }
    const status = call_status || 'pending';
    const attempted = parseAttemptedAt(attemptedAt);
    if (attempted && !CALL_RESULT_STATUSES.has(status)) {
        throw celebrationError('A call time needs a call result: wished, no answer, wrong number or wrong date.', 400, { field: 'attemptedAt' });
    }
    let key = null;
    if (requestKey !== undefined && requestKey !== null && requestKey !== '') {
        if (typeof requestKey !== 'string' || !REQUEST_KEY_RE.test(requestKey)) {
            throw celebrationError('A valid request identifier is required.', 400, { field: 'requestKey' });
        }
        key = requestKey;
    }
    const answer = disposition === undefined || disposition === null || String(disposition).trim() === ''
        ? null : String(disposition).trim();

    await assertCustomerInScope(user, bId, String(custId));
    const actor  = actorOf(user);
    const celeb  = celebrated === true || celebrated === 'true';
    const note   = notes != null ? String(notes).slice(0, 2000) : null;
    const remark = note ? note.trim() : '';
    /* A standard answer needs no read; an admin's addition is checked
       against the stored list. */
    const code = answer ? parseDisposition(OCCASION_WORKFLOW, answer, {
        reached: REACHED_STATUSES.has(status),
        config: CALL_DISPOSITIONS.some((item) => item.value === answer) ? null : await readCallDispositions(),
    }) : null;
    if (code === 'do_not_contact' && !remark) {
        throw celebrationError('Enter why the customer asked not to be contacted.', 400, { field: 'notes' });
    }

    /* Photo is MANDATORY to mark a celebration as celebrated — a celebration
       only "counts" (KPIs + RSO/SM/FM scoring) when there's photo proof. The
       photo upload (savePhoto) sets celebrated=TRUE itself, so by the time this
       runs after an upload the photo exists; this guard blocks ticking the
       "celebrated" checkbox without any photo on file. */
    if (celeb) {
        const { rows: ph } = await pool.query(
            `SELECT (photo_data IS NOT NULL) AS has_photo FROM crm.celebrations
              WHERE branch_id = $1 AND cust_id = $2 AND celebration_date = $3 LIMIT 1`,
            [bId, String(custId), cd]);
        if (!ph[0]?.has_photo) {
            const e = new Error('A celebration photo is required to mark as celebrated.');
            e.status = 400; throw e;
        }
    }

    const fingerprint = createHash('sha256').update(JSON.stringify([
        'celebration-update:v1', actor.type, actor.id, bId, String(custId), cd, status, celeb, remark || null, attempted, code,
    ])).digest('hex');
    const legacyParams = [bId, String(custId), cd, status, celeb, note, actor.id, actor.name];
    const params = [...legacyParams, actor.type, attempted, code, key || `occasion-${randomUUID()}`, fingerprint,
        occasionEventKey(bId, String(custId), cd), CALL_RESULT_STATUSES.has(status)];

    const legacy = async () => {
        const { rows } = await pool.query(LEGACY_UPSERT_SQL, legacyParams);
        return { ...celebrationFields(rows[0] || {}), history: { recorded: false, replayed: false, reason: 'not_configured' } };
    };

    return withContactColumns(async (contactColumns) => {
        if (code === 'do_not_contact') {
            if (!contactColumns) throw contactNotConfiguredError();
            return retryOnDeadlock(() => recordOptOut({ user, actor, bId, custId: String(custId), remark, params, fingerprint, contactColumns, clientKey: key }));
        }
        if (!historyAvailable()) {
            if (CALL_RESULT_STATUSES.has(status) && contactColumns) await refuseRestrictedWithoutHistory(bId, String(custId));
            return legacy();
        }
        /* With a client key the statement runs after the key's advisory lock,
           in one transaction; without one it is a single statement. */
        const statement = occasionUpdateSql(contactColumns);
        let row;
        try {
            const pastEmployeeCall = user?.role === 'user' && cd < istDay();
            row = await retryOnDeadlock(() => (key || pastEmployeeCall
                ? inTransaction(async (client) => {
                    if (key) await lockRequestKey(client, key);
                    if (pastEmployeeCall) {
                        const { rows: [customer] } = await client.query(
                            'SELECT id FROM crm.customers WHERE branch_id=$1 AND cust_id=$2 FOR UPDATE', [bId,String(custId)]);
                        if (customer) await guardTransferredOccasion(client, customer.id, cd);
                    }
                    return (await client.query(statement, params)).rows[0];
                })
                : pool.query(statement, params).then(({ rows }) => rows[0])));
        } catch (error) {
            if (!isMissingHistory(error)) throw error;
            markHistoryAbsent();
            if (CALL_RESULT_STATUSES.has(status) && contactColumns) await refuseRestrictedWithoutHistory(bId, String(custId));
            return legacy();
        }
        return settleOccasionUpdate(row, fingerprint);
    });
};

/* Without the history tables a call result for a do-not-contact customer is
   still refused before the upsert. */
const refuseRestrictedWithoutHistory = async (branchId, custId) => {
    const { rows } = await pool.query(`SELECT c.contact_restriction FROM crm.customers c
        WHERE c.branch_id = $1 AND c.cust_id = $2 LIMIT 1`, [branchId, custId]);
    const restriction = rows[0]?.contact_restriction ?? null;
    if (contactRestrictionOf({ restriction }).restricted) throw contactRestrictedError(restriction);
};

/* ─── Celebration write transactions (W11-02 review) ────────────────────
   Every celebration write takes its locks in one order:
     1. the client request key's advisory lock, when the caller sent a key:
        a double submit waits for the first request to commit and then reads
        its stored result as a replay, instead of failing on the UNIQUE
        request_key of crm.customer_activity_events with a 500;
     2. the customer row: FOR UPDATE, as its own statement, when the call
        records Do not contact (the customer row changes); otherwise FOR KEY
        SHARE inside the statement's `cust` CTE, which every write in the
        statement reads first (the lock its inserts' foreign keys need anyway);
     3. the crm.celebrations and occasion task rows, inside the statement.
   Taking the customer row before the celebration row on both paths means a
   plain update and a Do not contact answer on the same day queue on the
   customer row instead of deadlocking on each other's rows. */
const inTransaction = async (work) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
};

const lockRequestKey = (client, clientKey) => client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`celebration-request:${clientKey}`]);

/* A deadlock victim (40P01) was rolled back whole, so it is run once more;
   a second deadlock reaches the caller. The lock order above makes one rare. */
const retryOnDeadlock = async (work) => {
    try {
        return await work();
    } catch (error) {
        if (error?.code !== '40P01') throw error;
        return work();
    }
};

// The RSO quick action writes the same history as the Celebrations register.
// Its optional evidence and its call must commit or roll back together.
export const withOccasionWrite = (requestKey, work) => retryOnDeadlock(() => inTransaction(async (client) => {
    await lockRequestKey(client, requestKey);
    return work(client);
}));

export async function recordAssignedWishTx(client, { user, branchId, custId, day, celebrated, requestKey, fingerprint }) {
    const actor = actorOf(user);
    const params = [branchId, custId, day, 'wished', celebrated, null, actor.id, actor.name, actor.type,
        null, null, requestKey, fingerprint, occasionEventKey(branchId, custId, day), true];
    const { rows: [row] } = await client.query(occasionUpdateSql(true), params);
    return settleOccasionUpdate(row, fingerprint);
}

/* A call answered 'do not contact': the call, its history and the customer's
   restriction commit together (OQ-06, W9-02). The customer row is locked
   first, before the inserts take their foreign-key share lock on it, the
   same order as recordCall and as the plain update above. */
// After a manager transfers an occasion, its dated callback owns the outcome.
// The original RSO's older register screen can still be open during a handoff.
async function guardTransferredOccasion(client, customerId, day) {
    const {rowCount} = await client.query(`SELECT id FROM crm.customer_tasks WHERE workflow='callback'
        AND source_event_key=${missedOccasionKeySql('$1::bigint','$2')}`,[customerId,day]);
    if (rowCount) throw celebrationError('This occasion was reassigned. Use its assigned callback to log a wish.',409);
}

const recordOptOut = ({ user, actor, bId, custId, remark, params, fingerprint, contactColumns, clientKey = null }) => inTransaction(async (client) => {
    if (clientKey) await lockRequestKey(client, clientKey);
    const { rows: [customer] } = await client.query(
        'SELECT c.id FROM crm.customers c WHERE c.branch_id = $1 AND c.cust_id = $2 FOR UPDATE', [bId, custId]);
    if (!customer) throw celebrationError('Customer not found or outside your access.', 403);
    let row;
    try {
        if (user?.role === 'user' && params[2] < istDay()) await guardTransferredOccasion(client, customer.id, params[2]);
        ({ rows: [row] } = await client.query(occasionUpdateSql(contactColumns), params));
    } catch (error) {
        if (!isMissingHistory(error)) throw error;
        throw celebrationError('Do not contact cannot be recorded from a celebration call until the customer workflow migration is applied.',
            409, { errorCode: 'history_not_configured' });
    }
    const result = settleOccasionUpdate(row, fingerprint);
    if (result.history.replayed) return result;
    if (!row.event_id || !row.occasion_task) {
        throw celebrationError('Do not contact needs a call recorded by a signed-in team member.', 403);
    }
    const meta = { type: actor.type, id: actor.id, name: actor.name, key: params[11], hash: fingerprint };
    const change = await changeContactRestrictionTx(client, {
        customerId: customer.id, next: 'do_not_contact', reason: remark, source: 'call_disposition', user, skipUnchanged: true,
        audit: (applied) => auditOccasionContact(client, meta, row.occasion_task, applied, { callId: row.call_id }),
    });
    return { ...result, contact_restriction_changed: Boolean(change) };
});

/* ─── SAVE celebration photo (BYTEA, per celebration day) ───────────────── */
export const savePhoto = async ({ user, branchId, custId, celebrationDate, buffer } = {}) => {
    const cd = safeYmd(celebrationDate);
    if (!cd) { const e = new Error('celebrationDate (YYYY-MM-DD) required.'); e.status = 400; throw e; }
    assertEditableMonth(cd);
    const bId = Number(branchId);
    if (!bId || !custId) { const e = new Error('branchId and custId required.'); e.status = 400; throw e; }
    if (!buffer || !buffer.length) { const e = new Error('No image uploaded.'); e.status = 400; throw e; }

    await assertCustomerInScope(user, bId, String(custId));
    const opt   = await optimizeImageToWebp(buffer);
    const actor = actorOf(user);

    const { rows } = await pool.query(`
        INSERT INTO crm.celebrations
            (branch_id, cust_id, celebration_date, celebrated,
             photo_data, photo_mime, photo_size_bytes, photo_uploaded_at,
             wished_by, wished_by_name, updated_at)
        VALUES ($1,$2,$3, TRUE, $4,$5,$6, NOW(), $7,$8, NOW())
        ON CONFLICT (branch_id, cust_id, celebration_date) DO UPDATE SET
            celebrated        = TRUE,
            photo_data        = EXCLUDED.photo_data,
            photo_mime        = EXCLUDED.photo_mime,
            photo_size_bytes  = EXCLUDED.photo_size_bytes,
            photo_uploaded_at = NOW(),
            wished_by         = EXCLUDED.wished_by,
            wished_by_name    = EXCLUDED.wished_by_name,
            updated_at        = NOW()
        RETURNING id`,
        [bId, String(custId), cd, opt.buffer, opt.mime, opt.sizeBytes, actor.id, actor.name]);
    return { id: rows[0].id, has_photo: true };
};

/* ─── CORRECT a wrong birthday / anniversary (override; sync-proof) ───────
   A correction changes who is called on which day, so it is a controlled,
   audited edit (W9-01, SEC-09; owner decision OQ-04):
     · it needs a reason, 3-500 characters (422 REASON_REQUIRED otherwise),
       checked before any database work;
     · in ONE transaction the customer row is found inside the caller's scope
       and locked FOR UPDATE, the override is written, and one
       audit.entity_change_events row (entity 'customer_date_correction', id =
       crm.customers.id) keeps the field, the source (JewelDB) date, the
       corrected value before and after, the signed-in account and the reason.
       A second correction therefore records the first as its before-state;
     · re-saving the value already stored changes nothing and writes nothing.
   Without the approved audit migration the correction fails (409
   ENTITY_AUDIT_NOT_CONFIGURED) instead of going unrecorded. */
export const CORRECTION_REASON_MIN = 3;
export const CORRECTION_REASON_MAX = 500;

const requiredReason = (value) => {
    const text = typeof value === 'string' ? value.trim() : '';
    if (text.length < CORRECTION_REASON_MIN) {
        throw Object.assign(new Error(`Give a reason for this correction (at least ${CORRECTION_REASON_MIN} characters).`),
            { status: 422, code: 'REASON_REQUIRED' });
    }
    if (text.length > CORRECTION_REASON_MAX) {
        throw Object.assign(new Error(`Keep the reason within ${CORRECTION_REASON_MAX} characters.`), { status: 422, code: 'REASON_TOO_LONG' });
    }
    return text;
};

export const correctDate = async ({ user, branchId, custId, field, value, reason, sourceRef = null } = {}) => {
    if (!['birthday', 'anniversary'].includes(field)) { const e = new Error('field must be birthday|anniversary.'); e.status = 400; throw e; }
    const bId = Number(branchId);
    if (!bId || !custId) { const e = new Error('branchId and custId required.'); e.status = 400; throw e; }
    const v = value ? safeYmd(value) : null;        // null clears the correction (revert to SP)
    if (value && !v) { const e = new Error('value must be YYYY-MM-DD or empty.'); e.status = 400; throw e; }
    if (v) {
        const today = new Date().toISOString().slice(0, 10);
        if (v > today) { const e = new Error('Date cannot be in the future.'); e.status = 400; throw e; }
    }
    const why = requiredReason(reason);

    const scope = scopeFor(user, 3);
    const actor = actorOf(user);
    const col = field === 'birthday' ? 'corrected_birthday' : 'corrected_anniversary';
    const sourceCol = field === 'birthday' ? 'birthday' : 'anniversary';
    return withEntityChangeTx(async (client) => {
        const { rows } = await client.query(
            `SELECT c.id, c.branch_id, c.cust_id,
                    to_char(c.${sourceCol}, 'YYYY-MM-DD') AS source_value,
                    to_char(c.${col}, 'YYYY-MM-DD') AS corrected_value
               FROM crm.customers c
              WHERE c.branch_id = $1 AND c.cust_id = $2 ${scope.sql}
              FOR UPDATE`,
            [bId, String(custId), ...scope.params]);
        const current = rows[0];
        if (!current) { const e = new Error('Customer not found or outside your access.'); e.status = 403; throw e; }
        const previous = current.corrected_value ?? null;
        if (previous === v) return { ok: true, field, value: v, unchanged: true };

        const { rowCount } = await client.query(
            `UPDATE crm.customers
                SET ${col} = $3::date,
                    dates_corrected_by = $4, dates_corrected_by_name = $5, dates_corrected_at = NOW()
              WHERE branch_id = $1 AND cust_id = $2`,
            [bId, String(custId), v, actor.id, actor.name]);
        if (!rowCount) { const e = new Error('Customer not found.'); e.status = 404; throw e; }
        const state = (corrected) => ({
            customer_id: String(current.id), branch_id: current.branch_id, cust_id: current.cust_id, field,
            source_value: current.source_value ?? null,     // the JewelDB date the sync keeps writing
            value: corrected,                               // the local correction (null = none)
            effective_value: corrected ?? current.source_value ?? null,
        });
        await writeEntityChangeTx(client, {
            entityType: 'customer_date_correction', entityId: current.id, action: 'update', actor: user,
            before: state(previous), after: state(v), reason: why, sourceRef,
        });
        return { ok: true, field, value: v };
    });
};

/* ─── SERVE photo bytes (scope-checked) ────────────────────────────────── */
export const getPhoto = async ({ user, id } = {}) => {
    const cid = Number(id);
    if (!Number.isFinite(cid) || cid <= 0) { const e = new Error('Bad photo id.'); e.status = 400; throw e; }
    const scope = scopeFor(user, 2);
    const { rows } = await pool.query(`
        SELECT ce.photo_data, ce.photo_mime
          FROM crm.celebrations ce
          JOIN crm.customers   c ON c.branch_id = ce.branch_id AND c.cust_id = ce.cust_id
         WHERE ce.id = $1 ${scope.sql}
         LIMIT 1`,
        [cid, ...scope.params]);
    const row = rows[0];
    if (!row || !row.photo_data) return null;
    return { data: row.photo_data, mime: row.photo_mime || 'image/webp' };
};
