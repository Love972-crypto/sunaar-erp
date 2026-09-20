/* ───────────────────────────────────────────────────────────────────────
   Google Reviews insights — showroom Google-review register.

   Reads google_reviews.reviews (n8n live-ingest + Excel import feed it)
   joined to core.branches for the CURRENT showroom code (rename-stable).

   Endpoints:
     - overview  → KPI tiles + rating distribution + showroom breakdown
     - list      → paginated reviews with filters (showroom/rating/date/search)

   Branch scope: super_admin/admin see ALL; branch_manager/manager are
   restricted to user.branch_ids. Reviews aren't RSO-owned (Google reviews
   carry no rep), so there's no per-emp scoping like the referral register.
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
import { withEntityChangeTx, writeEntityChangeTx } from './entityChange.service.js';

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

/* Row-visibility scope:
     super_admin / admin    → everything
     branch_manager/manager → their branch_ids
   Queries alias the table as `r`, so the clause references r.branch_id and
   starts with "AND ". A scoped role with no usable branch gets "AND 1=0"
   (sees nothing) rather than leaking everything. */
const reviewScope = (user, startIdx) => {
    const role = user?.role;
    if (!user || ['super_admin', 'admin'].includes(role)) {
        return { sql: '', params: [], nextIdx: startIdx };
    }
    /* plain 'user' (RSO) → only the reviews assigned to THEM (view-only). */
    if (role === 'user') {
        const emp = parseInt(String(user.emp_code ?? '').replace(/\D/g, ''), 10);
        if (!Number.isFinite(emp)) return { sql: 'AND 1=0', params: [], nextIdx: startIdx };
        return { sql: `AND r.rso_emp_code = $${startIdx}`, params: [emp], nextIdx: startIdx + 1 };
    }
    const ids = Array.isArray(user.branch_ids) ? user.branch_ids.map(Number).filter(Boolean) : [];
    if (!ids.length) return { sql: 'AND 1=0', params: [], nextIdx: startIdx };
    return { sql: `AND r.branch_id = ANY($${startIdx}::int[])`, params: [ids], nextIdx: startIdx + 1 };
};

/* The review timestamp is stored UTC; window it in IST so the date range
   matches the owner's calendar (an Indian showroom). */
const TS_DAY = `(r.review_ts AT TIME ZONE 'Asia/Kolkata')::date`;

/* ═══════════════════════════════════════════════════════════════════════
   1) OVERVIEW — KPI tiles + rating distribution + showroom breakdown
   ═══════════════════════════════════════════════════════════════════════ */
export const overview = async ({ user, from, to } = {}) => {
    const { from: f, to: t } = dateRangeBounds(from, to);
    const bs = reviewScope(user, 3);

    const totalsSql = `
        SELECT
            COUNT(*)::int                                                          AS total,
            ROUND(AVG(r.rating) FILTER (WHERE r.rating IS NOT NULL), 2)::float      AS avg_rating,
            COUNT(*) FILTER (WHERE r.rating = 5)::int                               AS five_star,
            COUNT(*) FILTER (WHERE r.reply IS NOT NULL AND btrim(r.reply) <> '')::int AS replied,
            COUNT(*) FILTER (WHERE r.rso_emp_code IS NOT NULL)::int                 AS assigned,
            COUNT(DISTINCT r.branch_id)::int                                        AS showrooms
          FROM google_reviews.reviews r
         WHERE ${TS_DAY} BETWEEN $1::date AND $2::date
           ${bs.sql}`;

    const ratingDistSql = `
        SELECT r.rating, COUNT(*)::int AS cnt
          FROM google_reviews.reviews r
         WHERE ${TS_DAY} BETWEEN $1::date AND $2::date
           AND r.rating IS NOT NULL
           ${bs.sql}
         GROUP BY r.rating
         ORDER BY r.rating DESC`;

    /* HISTORICAL: labels the showrooms that received reviews in the window,
       a since-closed showroom's past reviews included. The showroom filter
       reads the roster instead (showroomOptions below). */
    const byShowroomSql = `
        SELECT b.id AS branch_id, b.code AS showroom_code,
               COALESCE(b.name, b.location) AS showroom_name,
               COUNT(*)::int AS reviews_count,
               ROUND(AVG(r.rating) FILTER (WHERE r.rating IS NOT NULL), 2)::float AS avg_rating,
               COUNT(*) FILTER (WHERE r.reply IS NOT NULL AND btrim(r.reply) <> '')::int AS replied
          FROM google_reviews.reviews r
          JOIN core.branches b ON b.id = r.branch_id
         WHERE ${TS_DAY} BETWEEN $1::date AND $2::date
           ${bs.sql}
         GROUP BY b.id, b.code, b.name, b.location
         ORDER BY reviews_count DESC, showroom_code`;

    /* RSO performance — only reviews mapped to a real employee. Name comes
       live from the org master (hr.employees), falling back to the AI guess. */
    const byRsoSql = `
        SELECT r.rso_emp_code,
               COALESCE(e.full_name, MAX(r.rso_name)) AS rso_name,
               COUNT(*)::int AS reviews_count,
               ROUND(AVG(r.rating) FILTER (WHERE r.rating IS NOT NULL), 2)::float AS avg_rating,
               COUNT(*) FILTER (WHERE r.rating = 5)::int AS five_star
          FROM google_reviews.reviews r
          LEFT JOIN hr.employees e ON e.emp_code = r.rso_emp_code::text
         WHERE ${TS_DAY} BETWEEN $1::date AND $2::date
           AND r.rso_emp_code IS NOT NULL
           ${bs.sql}
         GROUP BY r.rso_emp_code, e.full_name
         ORDER BY reviews_count DESC, r.rso_emp_code`;

    const params = [f, t, ...bs.params];
    const [tot, dist, byShow, byRso] = await Promise.all([
        pool.query(totalsSql,     params),
        pool.query(ratingDistSql, params),
        pool.query(byShowroomSql, params),
        pool.query(byRsoSql,      params),
    ]);

    return {
        range: { from: f, to: t },
        totals: tot.rows[0],
        ratingDist: dist.rows,
        byShowroom: byShow.rows,
        byRso: byRso.rows,
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   2) LIST — paginated reviews with filters
   ═══════════════════════════════════════════════════════════════════════ */
export const list = async ({
    user, from, to, page = 1, perPage = PAGINATION_PAGE_SIZE, q = '', branchId = null, rating = null, unassigned = false,
} = {}) => {
    const { from: f, to: t } = dateRangeBounds(from, to);

    const where = [];
    const params = [];
    let i = 1;
    if (!unassigned) {                 // "Unassigned only" = the all-time pending backlog (date range ignored)
        where.push(`${TS_DAY} BETWEEN $${i}::date AND $${i + 1}::date`);
        params.push(f, t); i += 2;
    }

    const bs = reviewScope(user, i);
    if (bs.sql) { where.push(bs.sql.replace(/^AND /, '')); params.push(...bs.params); i = bs.nextIdx; }

    if (branchId) { where.push(`r.branch_id = $${i}`); params.push(Number(branchId)); i++; }

    const rt = parseInt(String(rating ?? '').replace(/\D/g, ''), 10);
    if (Number.isFinite(rt) && rt >= 1 && rt <= 5) { where.push(`r.rating = $${i}`); params.push(rt); i++; }

    /* Pending RSO mapping: AI gave a name but it's not assigned to an employee yet. */
    if (unassigned) where.push(`r.rso_emp_code IS NULL AND r.rso_name IS NOT NULL AND btrim(r.rso_name) <> ''`);

    if (q) {
        where.push(`(
            r.customer_name ILIKE $${i} OR
            r.comment       ILIKE $${i} OR
            r.reply         ILIKE $${i} OR
            r.rso_name      ILIKE $${i} OR
            e.full_name     ILIKE $${i}
        )`);
        params.push(`%${q}%`);
        i++;
    }

    const whereSql = where.join(' AND ');

    /* The hr.employees join is needed so the search can match the assigned
       (canonical) RSO name, not just the AI guess in r.rso_name. */
    const countSql = `SELECT COUNT(*)::int AS total
                        FROM google_reviews.reviews r
                        LEFT JOIN hr.employees e ON e.emp_code = r.rso_emp_code::text
                       WHERE ${whereSql}`;

    const offset = (Math.max(1, page) - 1) * perPage;
    // HISTORICAL: resolves each review's showroom label, closed showrooms included.
    const rowsSql = `
        SELECT r.id, r.review_ts, r.branch_id, b.code AS showroom_code,
               COALESCE(b.name, b.location) AS showroom_name,
               r.customer_name, r.rating, r.rating_raw,
               r.comment, r.reply,
               r.rso_name AS ai_rso_name,           -- AI best-guess (hint for mapping)
               r.rso_emp_code,
               e.full_name AS assigned_rso_name,    -- canonical, live from org master
               r.rso_manager_locked, r.rso_assigned_by, r.rso_assigned_at,
               r.last_source, r.last_synced_at
          FROM google_reviews.reviews r
          JOIN core.branches b ON b.id = r.branch_id
          LEFT JOIN hr.employees e ON e.emp_code = r.rso_emp_code::text
         WHERE ${whereSql}
         ORDER BY r.review_ts DESC, r.id DESC
         LIMIT $${i} OFFSET $${i + 1}`;

    const [cnt, rows] = await Promise.all([
        pool.query(countSql, params),
        pool.query(rowsSql, [...params, perPage, offset]),
    ]);

    const total = cnt.rows[0].total;
    return {
        range: { from: f, to: t },
        page, perPage,
        total,
        pages: Math.max(1, Math.ceil(total / perPage)),
        rows: rows.rows,
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   3) RSO OPTIONS — active RSOs for the assign picker, scoped by showroom.
      branch_manager/manager only ever see their own branches' RSOs.
   ═══════════════════════════════════════════════════════════════════════ */
export const rsoOptions = async ({ user, branchId } = {}) => {
    const admin = !user || ['super_admin', 'admin'].includes(user.role);
    const ids = Array.isArray(user?.branch_ids) ? user.branch_ids.map(Number).filter(Boolean) : [];

    const where = ['e.is_active', "e.emp_code ~ '^[0-9]+$'"];
    const params = [];
    let i = 1;
    if (branchId) { where.push(`e.branch_id = $${i}`); params.push(Number(branchId)); i++; }
    if (!admin) {
        if (!ids.length) return [];
        where.push(`e.branch_id = ANY($${i}::int[])`); params.push(ids); i++;
    }
    const { rows } = await pool.query(
        `SELECT e.emp_code::int AS emp_code, e.full_name AS rso_name, e.branch_id
           FROM hr.employees e
          WHERE ${where.join(' AND ')}
          ORDER BY e.full_name`, params);
    return rows;
};

/* ═══════════════════════════════════════════════════════════════════════
   3b) UNASSIGNED — reviews where AI gave an RSO name but it's NOT mapped to an
       employee yet. Grouped by showroom + by AI name (so the team can clear the
       backlog). Role-scoped (reviewScope): admin all · manager their branch ·
       RSO sees none (their scope = own assigned, these have none).
   ═══════════════════════════════════════════════════════════════════════ */
export const unassigned = async ({ user } = {}) => {
    /* All-time pending backlog (NOT date-ranged) — clear every AI-named review
       that isn't mapped yet, whenever it came in. */
    const where = [`r.rso_emp_code IS NULL`, `r.rso_name IS NOT NULL`, `btrim(r.rso_name) <> ''`];
    const params = [];
    const bs = reviewScope(user, 1);
    if (bs.sql) { where.push(bs.sql.replace(/^AND /, '')); params.push(...bs.params); }
    const whereSql = where.join(' AND ');

    /* HISTORICAL: counts stored reviews still waiting for an RSO, labelled by
       the showroom that received them (a closed showroom's backlog stays
       visible until it is mapped). */
    const [byShop, byName, tot] = await Promise.all([
        pool.query(`SELECT r.branch_id, b.code AS showroom_code, COUNT(*)::int AS cnt
                      FROM google_reviews.reviews r JOIN core.branches b ON b.id = r.branch_id
                     WHERE ${whereSql} GROUP BY r.branch_id, b.code ORDER BY cnt DESC`, params),
        pool.query(`SELECT btrim(r.rso_name) AS ai_rso_name, r.branch_id, b.code AS showroom_code, COUNT(*)::int AS cnt
                      FROM google_reviews.reviews r JOIN core.branches b ON b.id = r.branch_id
                     WHERE ${whereSql} GROUP BY btrim(r.rso_name), r.branch_id, b.code ORDER BY cnt DESC`, params),
        pool.query(`SELECT COUNT(*)::int AS total FROM google_reviews.reviews r WHERE ${whereSql}`, params),
    ]);
    return { total: tot.rows[0].total, byShowroom: byShop.rows, byAiName: byName.rows };
};

/* ═══════════════════════════════════════════════════════════════════════
   3c) SHOWROOM OPTIONS — the register's showroom filter (W5-07, AGENTS rule 26).
       ROSTER: every active showroom the viewer may filter by, from
       core.v_active_branches with an explicit is_active = TRUE (production's
       view has no filter of its own). A showroom with no review in the
       chosen window is still listed; the overview's byShowroom (a fact
       aggregate) is not a roster.
         super_admin / admin              → every active showroom
         branch_manager / manager /
         floor_manager                    → their own branch_ids
         user (RSO)                       → their own branch_ids plus every
                                            showroom holding a review mapped
                                            to them (reviewScope scopes an RSO
                                            by emp code, so a transferred
                                            RSO's older reviews stay reachable)
         no usable scope                  → none
   ═══════════════════════════════════════════════════════════════════════ */
export const showroomOptions = async ({ user } = {}) => {
    if (!user) return { showrooms: [] };
    const admin = ['super_admin', 'admin'].includes(user.role);
    const ids = Array.isArray(user.branch_ids) ? user.branch_ids.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0) : [];
    if (user.role === 'user') {
        const emp = parseInt(String(user.emp_code ?? '').replace(/\D/g, ''), 10);
        if (!Number.isFinite(emp)) return { showrooms: [] };   // same rule as reviewScope: no emp code, no reviews
        const { rows } = await pool.query(
            `SELECT id AS branch_id, code AS showroom_code, COALESCE(name, code) AS showroom_name
               FROM core.v_active_branches
              WHERE is_active = TRUE
                AND (id = ANY($1::int[])
                     OR id IN (SELECT r.branch_id FROM google_reviews.reviews r WHERE r.rso_emp_code = $2))
              ORDER BY code, id`,
            [ids, emp]);
        return { showrooms: rows };
    }
    if (!admin && !ids.length) return { showrooms: [] };
    const { rows } = await pool.query(
        `SELECT id AS branch_id, code AS showroom_code, COALESCE(name, code) AS showroom_name
           FROM core.v_active_branches
          WHERE is_active = TRUE ${admin ? '' : 'AND id = ANY($1::int[])'}
          ORDER BY code, id`,
        admin ? [] : [ids]);
    return { showrooms: rows };
};

/* ═══════════════════════════════════════════════════════════════════════
   4) ASSIGN RSO — map a review to a real employee (emp-code).
      Permission: admin/super_admin unlimited; branch_manager/manager may set
      it ONCE per review, within their own branch (rso_manager_locked flips
      true on their edit). The canonical name resolves live at read time, so
      we only persist the code + a small audit trail.
      empCode '' / null clears the mapping (admins only).

      Change history (W9-01, SEC-09; owner decision OQ-04): the review row is
      locked FOR UPDATE, then updated, and one audit.entity_change_events row
      (entity 'google_review_assignment', id = review id) keeps the mapping
      before and after, the signed-in account and the reason, all in one
      transaction. Changing or clearing an EXISTING mapping is a reassignment
      and needs a reason (3-500 characters, else 422 REASON_REQUIRED); the
      first mapping of an unassigned review may carry one. Saving the mapping
      the review already has changes nothing and writes nothing.
   ═══════════════════════════════════════════════════════════════════════ */
export const REASSIGN_REASON_MIN = 3;
export const REASSIGN_REASON_MAX = 500;

const reasonFailure = (message, code) => Object.assign(new Error(message), { status: 422, code });
/** The reason's shape (text, at most 500 characters) is checked before any
 *  database work; whether it is required is known once the review is read. */
const reasonText = (value) => {
    if (value === undefined || value === null) return '';
    if (typeof value !== 'string') throw reasonFailure('The reason must be text.', 'REASON_INVALID');
    const text = value.trim();
    if (text.length > REASSIGN_REASON_MAX) throw reasonFailure(`Keep the reason within ${REASSIGN_REASON_MAX} characters.`, 'REASON_TOO_LONG');
    return text;
};

/** The mapping as audited. */
const assignmentState = (row) => ({
    review_id: Number(row.id),
    branch_id: row.branch_id,
    rso_emp_code: row.rso_emp_code ?? null,
    rso_manager_locked: row.rso_manager_locked === true,
});

export const assignRso = async ({ user, id, empCode, reason, sourceRef = null } = {}) => {
    const role = user?.role;
    const admin = ['super_admin', 'admin'].includes(role);
    const isManager = ['branch_manager', 'manager', 'floor_manager'].includes(role);
    if (!admin && !isManager) { const e = new Error('Not allowed.'); e.status = 403; throw e; }

    const reviewId = parseInt(String(id).replace(/\D/g, ''), 10);
    if (!Number.isFinite(reviewId)) { const e = new Error('Bad review id.'); e.status = 400; throw e; }
    const why = reasonText(reason);

    const clear = empCode === null || empCode === undefined || String(empCode).trim() === '';
    let emp = null;
    if (!clear) {
        emp = parseInt(String(empCode).replace(/\D/g, ''), 10);
        if (!Number.isFinite(emp)) { const e = new Error('Pick a valid RSO.'); e.status = 400; throw e; }
    } else if (!admin) {
        const e = new Error('Only an admin can clear an assignment.'); e.status = 403; throw e;
    }

    return withEntityChangeTx(async (client) => {
        const { rows: rev } = await client.query(
            `SELECT id, branch_id, rso_emp_code, rso_manager_locked, rso_assigned_at
               FROM google_reviews.reviews WHERE id = $1 FOR UPDATE`, [reviewId]);
        if (!rev.length) { const e = new Error('Review not found.'); e.status = 404; throw e; }
        const review = rev[0];

        if (!admin) {
            const ids = Array.isArray(user.branch_ids) ? user.branch_ids.map(Number).filter(Boolean) : [];
            if (!ids.includes(review.branch_id)) {
                const e = new Error('You can only edit reviews for your own showroom.'); e.status = 403; throw e;
            }
            if (review.rso_manager_locked) {
                const e = new Error('This review was already updated once. Ask an admin to change it.'); e.status = 403; throw e;
            }
        }

        const current = review.rso_emp_code == null ? null : Number(review.rso_emp_code);
        if (current !== null && why.length < REASSIGN_REASON_MIN) {
            throw reasonFailure(`Give a reason for changing this review's RSO (at least ${REASSIGN_REASON_MIN} characters).`, 'REASON_REQUIRED');
        }

        let empName = null;
        if (!clear) {
            const { rows: er } = await client.query(
                'SELECT full_name, branch_id FROM hr.employees WHERE emp_code = $1', [String(emp)]);
            if (!er.length) { const e = new Error('Unknown RSO code.'); e.status = 400; throw e; }
            empName = er[0].full_name;
            if (!admin && er[0].branch_id !== review.branch_id) {
                const e = new Error('That RSO is not in this showroom.'); e.status = 400; throw e;
            }
        }

        // The mapping it already has: nothing changes, no manager turn is used, no event.
        if ((clear ? null : emp) === current) {
            return {
                ok: true, id: reviewId, rso_emp_code: review.rso_emp_code ?? null, rso_name: clear ? null : empName,
                rso_manager_locked: review.rso_manager_locked === true, rso_assigned_at: review.rso_assigned_at ?? null,
                unchanged: true,
            };
        }

        const who = String(user?.email || user?.sub || user?.id || role || 'unknown');
        const lock = isManager ? true : null;   // managers consume their one turn; admins never flip it
        const { rows } = await client.query(
            `UPDATE google_reviews.reviews
                SET rso_emp_code       = $2,
                    rso_assigned_by    = $3,
                    rso_assigned_at    = NOW(),
                    rso_manager_locked = COALESCE($4, rso_manager_locked)
              WHERE id = $1
            RETURNING id, branch_id, rso_emp_code, rso_manager_locked, rso_assigned_at`,
            [reviewId, clear ? null : emp, who, lock]);

        await writeEntityChangeTx(client, {
            entityType: 'google_review_assignment', entityId: reviewId, action: 'update', actor: user,
            before: assignmentState(review), after: assignmentState(rows[0]),
            reason: why || null, sourceRef,
        });

        return {
            ok: true,
            id: reviewId,
            rso_emp_code: rows[0].rso_emp_code,
            rso_name: clear ? null : empName,
            rso_manager_locked: rows[0].rso_manager_locked,
            rso_assigned_at: rows[0].rso_assigned_at,
        };
    });
};
