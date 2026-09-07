/* ───────────────────────────────────────────────────────────────────────
   Customer Reference insights — the showroom referral register.

   Reads customer_reference.referrals (n8n + Excel import feed it) joined to
   core.branches for the CURRENT showroom code (rename-stable display).

   Endpoints:
     - overview  → KPI tiles + showroom breakdown + RSO leaderboard
     - list      → paginated referrals with filters (showroom/RSO/date/search)

   Branch scope: super_admin/admin see ALL; others restricted to
   user.branch_ids — same branchScope() contract as crmInsights.
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';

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

/* Row-visibility scope (owner-locked, 2026-06-13):
     super_admin / admin   → everything
     branch_manager/manager → their branch_ids
     user (RSO)            → only the references THEY logged (own emp_code)
   Queries alias the table as `r`, so the clause references r.branch_id /
   r.rso_emp_code and starts with "AND ". A scoped role with no usable
   key gets "AND 1=0" (sees nothing) rather than leaking everything. */
const referralScope = (user, startIdx) => {
    const role = user?.role;
    if (!user || ['super_admin', 'admin'].includes(role)) {
        return { sql: '', params: [], nextIdx: startIdx };
    }
    if (['branch_manager', 'manager', 'floor_manager'].includes(role)) {
        const ids = Array.isArray(user.branch_ids) ? user.branch_ids.map(Number).filter(Boolean) : [];
        if (!ids.length) return { sql: 'AND 1=0', params: [], nextIdx: startIdx };
        return { sql: `AND r.branch_id = ANY($${startIdx}::int[])`, params: [ids], nextIdx: startIdx + 1 };
    }
    const emp = parseInt(String(user.emp_code ?? '').replace(/\D/g, ''), 10);
    if (!Number.isFinite(emp)) return { sql: 'AND 1=0', params: [], nextIdx: startIdx };
    return { sql: `AND r.rso_emp_code = $${startIdx}`, params: [emp], nextIdx: startIdx + 1 };
};

/* ═══════════════════════════════════════════════════════════════════════
   1) OVERVIEW — KPI tiles + showroom breakdown + RSO leaderboard
   ═══════════════════════════════════════════════════════════════════════ */
export const overview = async ({ user, from, to } = {}) => {
    const { from: f, to: t } = dateRangeBounds(from, to);
    const bs = referralScope(user, 3);

    const totalsSql = `
        SELECT
            COUNT(*)::int                                  AS total,
            COUNT(DISTINCT r.branch_id)::int               AS showrooms,
            COUNT(DISTINCT r.rso_emp_code)::int            AS rsos,
            COUNT(DISTINCT r.referred_mobile)::int         AS unique_mobiles
          FROM customer_reference.referrals r
         WHERE r.ref_date BETWEEN $1::date AND $2::date
           ${bs.sql}`;

    const byShowroomSql = `
        SELECT b.id AS branch_id, b.code AS showroom_code,
               COALESCE(b.name, b.location) AS showroom_name,
               COUNT(*)::int AS references_count,
               COUNT(DISTINCT r.rso_emp_code)::int AS rso_count
          FROM customer_reference.referrals r
          JOIN core.branches b ON b.id = r.branch_id
         WHERE r.ref_date BETWEEN $1::date AND $2::date
           ${bs.sql}
         GROUP BY b.id, b.code, b.name, b.location
         ORDER BY references_count DESC, showroom_code`;

    const byRsoSql = `
        SELECT r.rso_emp_code, MAX(r.rso_name) AS rso_name,
               b.code AS showroom_code,
               COUNT(*)::int AS references_count
          FROM customer_reference.referrals r
          JOIN core.branches b ON b.id = r.branch_id
         WHERE r.ref_date BETWEEN $1::date AND $2::date
           ${bs.sql}
         GROUP BY r.rso_emp_code, b.code
         ORDER BY references_count DESC, r.rso_emp_code`;

    const params = [f, t, ...bs.params];
    const [tot, byShow, byRso] = await Promise.all([
        pool.query(totalsSql,    params),
        pool.query(byShowroomSql, params),
        pool.query(byRsoSql,      params),
    ]);

    return {
        range: { from: f, to: t },
        totals: tot.rows[0],
        byShowroom: byShow.rows,
        byRso: byRso.rows,
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   2) LIST — paginated referrals with filters
   ═══════════════════════════════════════════════════════════════════════ */
export const list = async ({
    user, from, to, page = 1, perPage = PAGINATION_PAGE_SIZE, q = '', branchId = null, rso = '',
} = {}) => {
    const { from: f, to: t } = dateRangeBounds(from, to);

    const where = ['r.ref_date BETWEEN $1::date AND $2::date'];
    const params = [f, t];
    let i = 3;

    const bs = referralScope(user, i);
    if (bs.sql) { where.push(bs.sql.replace(/^AND /, '')); params.push(...bs.params); i = bs.nextIdx; }

    if (branchId) { where.push(`r.branch_id = $${i}`); params.push(Number(branchId)); i++; }

    const rsoCode = parseInt(String(rso).replace(/\D/g, ''), 10);
    if (Number.isFinite(rsoCode)) { where.push(`r.rso_emp_code = $${i}`); params.push(rsoCode); i++; }

    if (q) {
        where.push(`(
            r.referred_name  ILIKE $${i} OR
            r.referrer_name  ILIKE $${i} OR
            r.referred_mobile ILIKE $${i} OR
            r.rso_name       ILIKE $${i}
        )`);
        params.push(`%${q}%`);
        i++;
    }

    const whereSql = where.join(' AND ');

    const countSql = `SELECT COUNT(*)::int AS total
                        FROM customer_reference.referrals r
                       WHERE ${whereSql}`;

    const offset = (Math.max(1, page) - 1) * perPage;
    const rowsSql = `
        SELECT r.id, r.ref_date, b.code AS showroom_code,
               COALESCE(b.name, b.location) AS showroom_name,
               r.rso_emp_code, r.rso_name,
               r.referrer_name, r.referred_name, r.referred_mobile,
               r.last_source, r.last_synced_at
          FROM customer_reference.referrals r
          JOIN core.branches b ON b.id = r.branch_id
         WHERE ${whereSql}
         ORDER BY r.ref_date DESC, r.id DESC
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
   3) FORM OPTIONS — showroom + RSO lists for the in-app "Add Reference"
      form, scoped to who's asking (owner-locked 2026-06-13):
        admin/super_admin → all showrooms + all RSOs
        branch_manager/manager → their branches' showrooms + RSOs
        user (RSO)        → their branch's showroom(s) + ONLY themselves
                            (so an RSO logs only their own references)
   ═══════════════════════════════════════════════════════════════════════ */
export const formOptions = async ({ user } = {}) => {
    const role = user?.role;
    const admin = !user || ['super_admin', 'admin'].includes(role);
    const isManager = ['branch_manager', 'manager', 'floor_manager'].includes(role);
    const ids = Array.isArray(user?.branch_ids) ? user.branch_ids.map(Number).filter(Boolean) : [];
    const scopedIds = ids.length ? ids : [0];
    const emp = parseInt(String(user?.emp_code ?? '').replace(/\D/g, ''), 10);

    const SHOP = 'SELECT branch_id, showroom_code, showroom_name FROM customer_reference.v_showroom_options';
    const RSO  = 'SELECT emp_code, rso_name, role, branch_id, showroom_code FROM customer_reference.v_rso_options';

    let shopQ, shopP, rsoQ, rsoP;
    if (admin) {
        shopQ = SHOP;                                       shopP = [];
        rsoQ  = RSO;                                        rsoP  = [];
    } else if (isManager) {
        shopQ = `${SHOP} WHERE branch_id = ANY($1::int[])`; shopP = [scopedIds];
        rsoQ  = `${RSO} WHERE branch_id = ANY($1::int[])`;  rsoP  = [scopedIds];
    } else {
        // RSO: own branch showroom(s); RSO list = just themselves
        shopQ = `${SHOP} WHERE branch_id = ANY($1::int[])`; shopP = [scopedIds];
        if (Number.isFinite(emp)) { rsoQ = `${RSO} WHERE emp_code = $1`; rsoP = [emp]; }
        else                      { rsoQ = `${RSO} WHERE 1=0`;          rsoP = []; }
    }

    const [s, r] = await Promise.all([pool.query(shopQ, shopP), pool.query(rsoQ, rsoP)]);
    return { showrooms: s.rows, rsos: r.rows };
};

/* ═══════════════════════════════════════════════════════════════════════
   4) CREATE — save one referral via customer_reference.ingest_referral().
      The DB function resolves the showroom code → branch_id, enriches the
      RSO name from the org master, normalizes mobile/date, and is
      duplicate-safe. We add a branch guard so a non-admin can't post for
      a showroom outside their access. Returns the function's JSONB receipt.
   ═══════════════════════════════════════════════════════════════════════ */
export const createReferral = async ({
    user, showroom, date, empCode, empName, referrer, referredName, mobile,
} = {}) => {
    const code = String(showroom || '').trim();
    const role = user?.role;

    if (user && !['super_admin', 'admin'].includes(role)) {
        // Non-admins: showroom must be within their branch access.
        const ids = Array.isArray(user.branch_ids) ? user.branch_ids.map(Number).filter(Boolean) : [];
        const { rows } = await pool.query('SELECT id FROM core.branches WHERE UPPER(code) = UPPER($1)', [code]);
        const bid = rows[0]?.id;
        if (!bid || !ids.includes(bid)) {
            const e = new Error('You can only add references for your own showroom.');
            e.status = 403;
            throw e;
        }
        // RSO ('user'): can only log references under their OWN emp code.
        if (!['branch_manager', 'manager', 'floor_manager'].includes(role)) {
            const ownEmp = parseInt(String(user.emp_code ?? '').replace(/\D/g, ''), 10);
            const reqEmp = parseInt(String(empCode ?? '').replace(/\D/g, ''), 10);
            if (!Number.isFinite(ownEmp) || reqEmp !== ownEmp) {
                const e = new Error('You can only log references under your own RSO code.');
                e.status = 403;
                throw e;
            }
        }
    }

    const { rows } = await pool.query(
        `SELECT customer_reference.ingest_referral($1,$2,$3,$4,$5,$6,$7,'app') AS receipt`,
        [code, String(date || ''), String(empCode || ''), String(empName || ''),
         String(referrer || ''), String(referredName || ''), String(mobile || '')],
    );
    return rows[0].receipt;
};

/* ═══════════════════════════════════════════════════════════════════════
   5) CHECK MOBILE — has this referred number already been logged? Powers
      the form's live "already exists" warning before submit. Global
      (the duplicate rule is global), returns when/who/where if found.
   ═══════════════════════════════════════════════════════════════════════ */
export const checkMobile = async ({ mobile } = {}) => {
    const digits = String(mobile || '').replace(/\D/g, '');
    if (digits.length < 7) return { exists: false };
    const { rows } = await pool.query(
        `SELECT r.ref_date, r.rso_emp_code, r.rso_name, b.code AS showroom_code,
                r.referred_name
           FROM customer_reference.referrals r
           JOIN core.branches b ON b.id = r.branch_id
          WHERE r.referred_mobile = $1
          ORDER BY r.ref_date ASC, r.id ASC
          LIMIT 1`,
        [digits],
    );
    if (!rows.length) return { exists: false };
    return { exists: true, existing: rows[0] };
};

/* ═══════════════════════════════════════════════════════════════════════
   6) BULK IMPORT — super-admin/admin uploads the historical Excel. Each
      row goes through ingest_referral() so it gets the SAME treatment as
      the form: branch resolve, RSO enrich, strict mobile rule, and the
      global duplicate-mobile block. Returns a per-row error report (Excel
      row numbers, header = row 1) so the uploader sees exactly what was
      skipped and why.
   ═══════════════════════════════════════════════════════════════════════ */
const bulkErrMsg = (rc) => {
    if (rc.error === 'duplicate_mobile') {
        const ex = rc.existing || {};
        const bits = [ex.ref_date ? String(ex.ref_date).slice(0, 10) : '', ex.rso_name, ex.showroom]
            .filter(Boolean).join(' · ');
        return `Mobile already a reference${bits ? ` (${bits})` : ''}`;
    }
    return {
        unknown_showroom: 'Unknown showroom code',
        bad_date:         'Bad / missing date',
        missing_emp_code: 'Missing Emp ID',
        invalid_mobile:   'Mobile must be 10 digits starting 6–9',
        repeated_digit:   'A digit repeats 6+ times in the mobile',
    }[rc.error] || (rc.error || 'Rejected');
};

export const bulkImport = async ({ rows = [] } = {}) => {
    const toYMD = (d) =>
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const txt = (v) => (v instanceof Date ? toYMD(v) : String(v ?? '').trim());

    // Map sheet rows → ingest payload, dropping fully-blank rows but keeping
    // each kept item's Excel row number (header = row 1, data starts at 2).
    const items = [];
    rows.forEach((row, i) => {
        const it = {
            showroom:      txt(row.showroom_code),
            date:          txt(row.date),
            emp_code:      txt(row.emp_id),
            emp_name:      txt(row.emp_name),
            referrer:      txt(row.who_gave_the_reference),
            referred_name: txt(row.referred_customer_name),
            mobile:        txt(row.referred_customer_mobile),
        };
        if (!it.showroom && !it.emp_code && !it.mobile && !it.referred_name) return;
        it._row = i + 2;
        items.push(it);
    });

    if (!items.length) return { inserted: 0, updated: 0, skipped: 0, errors: [] };

    // ONE round-trip: the whole batch loops server-side in a single txn, so
    // remote-DB latency is paid once (was the slow part) and intra-file
    // duplicate detection still works.
    const payload = items.map(({ _row, ...rest }) => rest);
    const { rows: r } = await pool.query(
        'SELECT customer_reference.ingest_referral_bulk($1::jsonb) AS result',
        [JSON.stringify(payload)],
    );
    const result = r[0].result || {};
    const errors = (result.errors || []).map((e) => ({
        row: items[e.idx - 1]?._row ?? e.idx,
        message: bulkErrMsg(e),
    }));
    return {
        inserted: result.inserted || 0,
        updated:  result.updated || 0,
        skipped:  result.skipped || 0,
        errors,
    };
};
