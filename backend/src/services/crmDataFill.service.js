/* ───────────────────────────────────────────────────────────────────────
   CRM Data Fill Rate — how complete is each RSO's / showroom's customer data.

   Source: crm.customers (fed by SP_DATANEWCUSTOMERCREATEDATEWISE via the
   Reports run + daily cron + backfill). Each customer is tagged with a
   branch_id and an RSO (rso_name + rso_emp_code). This service measures,
   per RSO and per showroom, what % of their customers have each profile
   field actually filled — the "data fill rate".

   Filled = NOT NULL and (for text) not blank. Dates filled = NOT NULL
   (the storage layer already normalised the 01-Jan-1900 sentinel → NULL).

   Window: on created_date ("when the customer id was made"), so it reads as
   "for customers created in this range, how well was their data captured".

   Branch scope: super_admin/admin see ALL; branch_manager/manager only their
   own branch_ids — same branchScope() contract as crmInsights.
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
import { ownsRsoCodeInShowroomSql, rsoEmpNumber } from '../utils/rso.js';
/* OB-23: the one module that owns 'a placeholder mobile' (junkPatternSql).
   crm.valid_mobile() below stays the separate Data Fill Rate scoring rule. */
import { junkPatternSql } from './mobileIdentity.service.js';

const todayIST = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

/** Default to current FY (Apr–Mar) when no range passed. */
const fyDefault = () => {
    const [y, m] = todayIST().split('-').map(Number);
    const fyStart = m >= 4 ? `${y}-04-01` : `${y - 1}-04-01`;
    return { from: fyStart, to: todayIST() };
};
const dateRangeBounds = (from, to) => {
    const def = fyDefault();
    return { from: from || def.from, to: to || def.to };
};

const branchScope = (user, startIdx, col) => {
    if (!user || ['super_admin', 'admin'].includes(user.role)) {
        return { sql: '', params: [], nextIdx: startIdx };
    }
    /* plain 'user' (RSO) → ONLY their own customers (own emp code), so the
       fill % they see is their own — not the whole branch. */
    if (user.role === 'user') {
        const emp = rsoEmpNumber(user);
        if (emp === null) return { sql: 'AND 1=0', params: [], nextIdx: startIdx };
        return { sql: `AND c.rso_emp_code = $${startIdx} AND ${ownsRsoCodeInShowroomSql(user,col)}`, params: [emp], nextIdx: startIdx + 1 };
    }
    const ids = Array.isArray(user.branch_ids) ? user.branch_ids.map(Number).filter(Boolean) : [];
    if (!ids.length) return { sql: 'AND 1=0', params: [], nextIdx: startIdx };
    return { sql: `AND ${col} = ANY($${startIdx}::int[])`, params: [ids], nextIdx: startIdx + 1 };
};

const safePct = (num, den) => (den > 0 ? Number(((num / den) * 100).toFixed(1)) : 0);

/* Tracked fields (owner-locked 2026-06-13). Each has a VALIDITY test (`valid`)
   and an APPLICABILITY test (`applicable`) — the field only counts toward a
   customer's score when it's applicable to them. So each field carries its OWN
   denominator: `a_<key>` = how many customers it applies to, `f_<key>` = how
   many of those are valid. Name is NOT scored (always filled). `c` = crm.customers.

   Rules:
     - Mobile: valid Indian mobile (10 digits, 6-9 start, no digit 6+ times)
       — crm.valid_mobile(). Applies to everyone.
     - Email: present AND well-formed (x@y.z). Applies to everyone.
     - Address: present AND ≥ 12 chars (not "na"/short). Applies to everyone.
     - DOB: present AND strictly BEFORE creation (never same-day / future).
     - Anniversary: APPLIES ONLY to MARRIED customers (not everyone marries!).
       For them it must be present AND before creation. Unmarried/unknown → the
       field doesn't apply, so it's excluded from their score (not a free pass).
     - Marital: present. Applies to everyone. */
export const FIELDS = [
    { key: 'mobile',         label: 'Mobile',      valid: 'crm.valid_mobile(c.mobile)',                                                            applicable: 'TRUE' },
    { key: 'email',          label: 'Email',       valid: "c.email IS NOT NULL AND c.email ~* '^[^@ ]+@[^@ ]+\\.[^@ ]+$'",                          applicable: 'TRUE' },
    { key: 'address',        label: 'Address',     valid: 'c.address IS NOT NULL AND length(btrim(c.address)) >= 12',                              applicable: 'TRUE' },
    { key: 'birthday',       label: 'DOB',         valid: 'c.birthday IS NOT NULL AND c.created_date IS NOT NULL AND c.birthday < c.created_date', applicable: 'TRUE' },
    { key: 'anniversary',    label: 'Anniversary', valid: 'c.anniversary IS NOT NULL AND c.created_date IS NOT NULL AND c.anniversary < c.created_date', applicable: "UPPER(btrim(COALESCE(c.marital_status,''))) = 'MARRIED'" },
    /* Marital is NOT scored (owner 2026-06-13): it's ~always filled (MARRIED/
       UNMARRIED) so it just inflated the overall. We still READ marital_status
       above to decide whether anniversary applies — it's a determinant, not a
       quality field. */
];
const FIELD_KEYS = FIELDS.map((f) => f.key);
/* Per field: f_<key> = valid-AND-applicable count, a_<key> = applicable count. */
const fillCols = FIELDS.map((f) =>
    `COUNT(*) FILTER (WHERE (${f.applicable}) AND (${f.valid}))::int AS f_${f.key}, ` +
    `COUNT(*) FILTER (WHERE (${f.applicable}))::int AS a_${f.key}`,
).join(',\n               ');

/* Overall % = valid cells / APPLICABLE cells (so married carry an extra field,
   unmarried don't). */
const overallPct = (row) => {
    const num = FIELD_KEYS.reduce((a, k) => a + (row[`f_${k}`] || 0), 0);
    const den = FIELD_KEYS.reduce((a, k) => a + (row[`a_${k}`] || 0), 0);
    return safePct(num, den);
};

/* One population contract for both the paginated review page and the complete
   scoring aggregates. Keeping it here prevents the financial score from
   drifting away from the page's date, scope, ADMIN and dummy-mobile rules. */
const scoringPopulation = ({ user, from, to } = {}) => {
    const { from: f, to: t } = dateRangeBounds(from, to);
    const bs = branchScope(user, 3, 'c.branch_id');
    /* ADMIN is not a salesperson (admin-created customers) — exclude it from
       EVERY breakdown. NULL rso is kept in the population; the employee scoring
       query below excludes it because there is no score subject to attach it to. */
    const baseWhere = `c.created_date BETWEEN $1::date AND $2::date
           AND (c.rso_name IS NULL OR UPPER(btrim(c.rso_name)) <> 'ADMIN')
           ${bs.sql}`;
    /* Dummy/placeholder mobiles (all 10 digits the same — 9999999999,
       8888888888, 0000000000 …) are fake entries, not real customers. Owner
       rule (2026-06-13): drop them from the population entirely, so every %
       is "of REAL customers". A real number / blank / partial is NOT a dummy.

       OB-23 (owner decision 20-Sep-2026): this used to be a hand-written
       back-reference regular expression, one of three divergent copies of "a
       placeholder mobile" in this repository. The pattern now comes from the
       one module that owns it, mobileIdentity.service.js, so "every digit the
       same" is
       defined in exactly one place. It is pinned to THAT ONE NAMED PATTERN
       and not to the whole junk rule on purpose: the owner's 2026-06-13 rule
       for this scored population names all-same-digit and nothing else, and
       widening it here (to straight runs such as 1234567890) would change
       every showroom's Data Fill Rate without an owner decision. That
       question is recorded as a follow-up, not decided here. */
    const NOT_DUMMY = `NOT ${junkPatternSql('all_same_digit', "c.mobile")}`;
    return {
        f,
        t,
        where: `${baseWhere} AND ${NOT_DUMMY}`,
        dummyWhere: `${baseWhere} AND NOT (${NOT_DUMMY})`,
        params: [f, t, ...bs.params],
    };
};

export const overview = async ({
    user,
    from,
    to,
    showroomPage = 1,
    showroomPerPage = PAGINATION_PAGE_SIZE,
    rsoPage = 1,
    rsoPerPage = PAGINATION_PAGE_SIZE,
} = {}) => {
    const { f, t, where, dummyWhere, params } = scoringPopulation({ user, from, to });
    const pageParamIdx = params.length + 1;
    const showroomOffset = (showroomPage - 1) * showroomPerPage;
    const rsoOffset = (rsoPage - 1) * rsoPerPage;

    const totalsSql = `
        SELECT COUNT(*)::int AS total,
               ${fillCols}
          FROM crm.customers c
         WHERE ${where}`;

    /* HISTORICAL (W2-10): every core.branches join below only labels
       customers already filtered by period and scope (scoringPopulation), so
       a past period keeps a closed showroom's rows under its own name, as the
       Customer MIS rule requires. None of them is a roster read. */
    const byShowroomCountSql = `
        SELECT COUNT(DISTINCT b.id)::int AS total
          FROM crm.customers c
          JOIN core.branches b ON b.id = c.branch_id
         WHERE ${where}`;

    // HISTORICAL (W2-10): label join for the scoped, period-filtered customers.
    const byShowroomSql = `
        SELECT b.id AS branch_id, b.code AS showroom_code,
               COALESCE(b.name, b.location) AS showroom_name,
               COUNT(*)::int AS total,
               ${fillCols}
          FROM crm.customers c
          JOIN core.branches b ON b.id = c.branch_id
         WHERE ${where}
         GROUP BY b.id, b.code, b.name, b.location
         ORDER BY total DESC, showroom_code, b.id
         LIMIT $${pageParamIdx} OFFSET $${pageParamIdx + 1}`;

    // HISTORICAL (W2-10): label join for the scoped, period-filtered customers.
    const byRsoCountSql = `
        SELECT COUNT(*)::int AS total
          FROM (
                SELECT c.rso_emp_code, b.code
                  FROM crm.customers c
                  JOIN core.branches b ON b.id = c.branch_id
                 WHERE ${where}
                 GROUP BY c.rso_emp_code, b.code
          ) grouped`;

    // HISTORICAL (W2-10): label join for the scoped, period-filtered customers.
    const byRsoSql = `
        SELECT c.rso_emp_code, MAX(c.rso_name) AS rso_name, b.code AS showroom_code,
               COUNT(*)::int AS total,
               ${fillCols}
          FROM crm.customers c
          JOIN core.branches b ON b.id = c.branch_id
         WHERE ${where}
         GROUP BY c.rso_emp_code, b.code
         ORDER BY total DESC, c.rso_emp_code NULLS LAST, b.code
         LIMIT $${pageParamIdx} OFFSET $${pageParamIdx + 1}`;

    const dummyCountSql = `SELECT COUNT(*)::int AS n FROM crm.customers c WHERE ${dummyWhere}`;

    const [tot, byShowCount, byShow, byRsoCount, byRso, dummy] = await Promise.all([
        pool.query(totalsSql,          params),
        pool.query(byShowroomCountSql, params),
        pool.query(byShowroomSql,      [...params, showroomPerPage, showroomOffset]),
        pool.query(byRsoCountSql,      params),
        pool.query(byRsoSql,           [...params, rsoPerPage, rsoOffset]),
        pool.query(dummyCountSql,      params),
    ]);

    const decorate = (row) => ({ ...row, fill_pct: overallPct(row) });
    const showroomTotal = Number(byShowCount.rows[0]?.total) || 0;
    const rsoTotal = Number(byRsoCount.rows[0]?.total) || 0;

    return {
        range: { from: f, to: t },
        fields: FIELDS.map(({ key, label }) => ({ key, label })),
        totals: { ...tot.rows[0], fill_pct: overallPct(tot.rows[0]), dummy_excluded: dummy.rows[0].n },
        byShowroom: byShow.rows.map(decorate),
        byShowroomPagination: {
            page: showroomPage,
            perPage: showroomPerPage,
            total: showroomTotal,
            pages: Math.max(1, Math.ceil(showroomTotal / showroomPerPage)),
        },
        byRso: byRso.rows.map(decorate),
        byRsoPagination: {
            page: rsoPage,
            perPage: rsoPerPage,
            total: rsoTotal,
            pages: Math.max(1, Math.ceil(rsoTotal / rsoPerPage)),
        },
    };
};

/** Complete CRM data-fill actuals for financial scoring.
 *
 * This is deliberately separate from `overview`: the review page is an
 * operational list fixed at 15 rows, while scoring must see every subject.
 * RSO rows aggregate by employee code across every showroom worked in during
 * the month; showroom rows aggregate by branch. There is no LIMIT/OFFSET.
 */
export const scoringActuals = async ({ user, from, to } = {}) => {
    const { f, t, where, params } = scoringPopulation({ user, from, to });

    /* HISTORICAL (W2-10): label join for customers already filtered by period
       and scope. Scoring a past month must still credit a showroom that has
       since closed, so no is_active predicate. */
    const byShowroomSql = `
        SELECT b.id AS branch_id, b.code AS showroom_code,
               COALESCE(b.name, b.location) AS showroom_name,
               COUNT(*)::int AS total,
               ${fillCols}
          FROM crm.customers c
          JOIN core.branches b ON b.id = c.branch_id
         WHERE ${where}
         GROUP BY b.id, b.code, b.name, b.location
         ORDER BY b.code, b.id`;

    const byRsoSql = `
        SELECT c.rso_emp_code, MAX(c.rso_name) AS rso_name,
               COUNT(*)::int AS total,
               ${fillCols}
          FROM crm.customers c
         WHERE ${where}
           AND c.rso_emp_code IS NOT NULL
         GROUP BY c.rso_emp_code
         ORDER BY c.rso_emp_code`;

    const [byShowroom, byRso] = await Promise.all([
        pool.query(byShowroomSql, params),
        pool.query(byRsoSql, params),
    ]);
    const decorate = (row) => ({ ...row, fill_pct: overallPct(row) });

    return {
        range: { from: f, to: t },
        byShowroom: byShowroom.rows.map(decorate),
        byRso: byRso.rows.map(decorate),
    };
};
