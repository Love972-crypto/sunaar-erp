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

   Access (server-side): super_admin/admin = all; branch_manager/manager =
   own branch_ids; user (RSO) = own customers (c.rso_emp_code = emp_code).
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import { optimizeImageToWebp } from '../utils/imagePipeline.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';

const STATUSES = new Set(['pending', 'wished', 'no_answer', 'wrong_number', 'wrong_date', 'skip']);
const YMD_RE   = /^\d{4}-\d{2}-\d{2}$/;
const safeYmd  = (v, fallback = null) => (YMD_RE.test(String(v || '')) ? String(v) : fallback);

const badFilter = (message) => {
    const error = new Error(message);
    error.status = 400;
    throw error;
};

const parseCustomerFilter = (custId, branchId) => {
    if (custId === undefined || custId === null || custId === '') return null;
    if (typeof custId !== 'string' || !custId.trim() || custId.trim().length > 256) {
        return badFilter('custId must be a customer ID of at most 256 characters.');
    }
    const branch = Number(branchId);
    if (!Number.isSafeInteger(branch) || branch <= 0 || branch > 2147483647) {
        return badFilter('A valid showroom branchId is required with custId.');
    }
    return custId.trim();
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

const actorOf = (user) => ({
    id:   Number(user?.id) || null,
    name: user?.name || user?.full_name || user?.username || user?.email || null,
});

/* Scope filter on crm.customers alias `c`. Returns { sql, params, nextIdx }. */
const scopeFor = (user, startIdx) => {
    if (!user || ['super_admin', 'admin'].includes(user.role)) {
        return { sql: '', params: [], nextIdx: startIdx };
    }
    if (['branch_manager', 'manager', 'floor_manager'].includes(user.role)) {
        const ids = Array.isArray(user.branch_ids) ? user.branch_ids.map(Number).filter(Boolean) : [];
        if (!ids.length) return { sql: 'AND 1=0', params: [], nextIdx: startIdx };
        return { sql: `AND c.branch_id = ANY($${startIdx}::int[])`, params: [ids], nextIdx: startIdx + 1 };
    }
    const emp = Number(user?.emp_code);
    if (!Number.isFinite(emp) || emp <= 0) return { sql: 'AND 1=0', params: [], nextIdx: startIdx };
    return { sql: `AND c.rso_emp_code = $${startIdx}`, params: [emp], nextIdx: startIdx + 1 };
};

const assertCustomerInScope = async (user, branchId, custId) => {
    const scope = scopeFor(user, 3);
    const { rowCount } = await pool.query(
        `SELECT 1 FROM crm.customers c
          WHERE c.branch_id = $1 AND c.cust_id = $2 ${scope.sql} LIMIT 1`,
        [branchId, custId, ...scope.params],
    );
    if (!rowCount) { const e = new Error('Customer not found or outside your access.'); e.status = 403; throw e; }
};

export const filterOptions = async ({ user } = {}) => {
    const scope = scopeFor(user, 1);
    const params = scope.params;
    const [showroomResult, rsoResult] = await Promise.all([
        pool.query(`
            SELECT c.branch_id, b.code AS showroom_code,
                   bool_or(c.rso_emp_code IS NULL) AS has_unassigned
              FROM crm.customers c
              JOIN core.branches b ON b.id = c.branch_id
             WHERE TRUE ${scope.sql}
             GROUP BY c.branch_id, b.code
             ORDER BY b.code, c.branch_id`, params),
        pool.query(`
            SELECT c.branch_id, b.code AS showroom_code,
                   c.rso_emp_code, MAX(c.rso_name) AS rso_name
              FROM crm.customers c
              JOIN core.branches b ON b.id = c.branch_id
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
export const list = async ({
    user,
    from,
    to,
    branchId,
    custId,
    q,
    rso,
    callStatus,
    photoSubmitted,
    page = 1,
    perPage = PAGINATION_PAGE_SIZE,
} = {}) => {
    const lo = safeYmd(from);
    if (!lo) { const e = new Error('from date required (YYYY-MM-DD).'); e.status = 400; throw e; }
    const t  = safeYmd(to, lo);
    const hi = t && t >= lo ? t : lo;
    const year = Number(hi.slice(0, 4));
    const selectedRso = parseRsoFilter(rso);
    const selectedCallStatus = parseCallStatusFilter(callStatus);
    const selectedPhoto = parsePhotoFilter(photoSubmitted);
    const selectedCustomer = parseCustomerFilter(custId, branchId);

    const params = [lo, hi, year];           // $1 from, $2 to, $3 year
    let idx = 4;
    const scope = scopeFor(user, idx); idx = scope.nextIdx; params.push(...scope.params);
    let branchSql = '';
    if (branchId) { branchSql = `AND c.branch_id = $${idx}`; params.push(Number(branchId)); idx += 1; }
    let customerSql = '';
    if (selectedCustomer) { customerSql = `AND c.cust_id = $${idx}`; params.push(selectedCustomer); idx += 1; }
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

    const arm = (occ, effCol, spCol, corrCol) => `
        SELECT c.branch_id, c.cust_id, c.name, c.mobile, c.rso_emp_code, c.rso_name, c.rso_name_raw,
               b.code AS showroom_code,
               c.birthday AS bday_sp, c.corrected_birthday AS bday_corr,
               c.anniversary AS anniv_sp, c.corrected_anniversary AS anniv_corr,
               '${occ}'::text AS occ_type,
               ${effCol} AS occ_date,
               (${corrCol} IS NOT NULL) AS occ_corrected,
               ${spCol} AS occ_sp_date
          FROM crm.customers c
          JOIN core.branches b ON b.id = c.branch_id
         WHERE ${effCol} IS NOT NULL
           AND to_char(${effCol}, 'MM-DD') IN (
               SELECT to_char(d, 'MM-DD') FROM generate_series($1::date, $2::date, interval '1 day') d
           )
           ${scope.sql} ${branchSql} ${customerSql} ${searchSql}`;

    const baseCte = `
        WITH occ AS (
            ${arm('birthday',    'COALESCE(c.corrected_birthday, c.birthday)',       'c.birthday',    'c.corrected_birthday')}
            UNION ALL
            ${arm('anniversary', 'COALESCE(c.corrected_anniversary, c.anniversary)', 'c.anniversary', 'c.corrected_anniversary')}
        ),
        grp AS (
            SELECT branch_id, cust_id,
                   make_date($3, EXTRACT(MONTH FROM occ_date)::int, EXTRACT(DAY FROM occ_date)::int) AS celebration_date,
                   MAX(name) AS customer_name, MAX(mobile) AS mobile,
                   MAX(rso_emp_code) AS rso_emp_code, MAX(rso_name) AS rso_name, MAX(rso_name_raw) AS rso_name_raw,
                   MAX(showroom_code) AS showroom_code,
                   MAX(bday_sp) AS bday_sp, MAX(bday_corr) AS bday_corr,
                   MAX(anniv_sp) AS anniv_sp, MAX(anniv_corr) AS anniv_corr,
                   json_agg(json_build_object(
                       'type', occ_type,
                       'turning', ($3 - EXTRACT(YEAR FROM occ_date)::int),
                       'date', to_char(occ_date, 'DD Mon'),
                       'corrected', occ_corrected
                   ) ORDER BY occ_type) AS occasions
              FROM occ
             GROUP BY branch_id, cust_id,
                      make_date($3, EXTRACT(MONTH FROM occ_date)::int, EXTRACT(DAY FROM occ_date)::int)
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

    const rows = (await pool.query(`
        ${baseCte}
        SELECT g.branch_id, g.cust_id AS customer_id, g.customer_name, g.mobile,
               g.rso_emp_code, g.rso_name, g.rso_name_raw, g.showroom_code,
               to_char(g.celebration_date, 'YYYY-MM-DD')  AS celebration_date,
               to_char(g.celebration_date, 'DD Mon')      AS celebration_md,
               g.occasions,
               to_char(COALESCE(g.bday_corr,  g.bday_sp),  'YYYY-MM-DD') AS birthday,
               to_char(COALESCE(g.anniv_corr, g.anniv_sp), 'YYYY-MM-DD') AS anniversary,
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
         ORDER BY g.celebration_date ASC, g.customer_name ASC
         LIMIT $${limIdx} OFFSET $${offIdx}`,
        [...params, cap, offset])).rows;

    return { rows, total: summary.total, page: safePage, perPage: cap, year, kpis: summary };
};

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
   (admin all / manager branch / RSO own). */
export const report = async ({ user, from, to, branchId, custId } = {}) => {
    const lo = safeYmd(from);
    if (!lo) { const e = new Error('from date required (YYYY-MM-DD).'); e.status = 400; throw e; }
    const t  = safeYmd(to, lo);
    const hi = t && t >= lo ? t : lo;
    const selectedCustomer = parseCustomerFilter(custId, branchId);

    const params = [lo, hi];                 // $1 from, $2 to
    let idx = 3;
    const scope = scopeFor(user, idx); idx = scope.nextIdx; params.push(...scope.params);
    let branchSql = '';
    if (branchId) { branchSql = `AND c.branch_id = $${idx}`; params.push(Number(branchId)); idx += 1; }
    let customerSql = '';
    if (selectedCustomer) { customerSql = `AND c.cust_id = $${idx}`; params.push(selectedCustomer); idx += 1; }

    const cte = `
        WITH done AS (
            SELECT c.branch_id, c.cust_id, c.rso_emp_code, c.rso_name, b.code AS showroom_code
              FROM crm.celebrations ce
              JOIN crm.customers   c ON c.branch_id = ce.branch_id AND c.cust_id = ce.cust_id
              JOIN core.branches   b ON b.id = c.branch_id
             WHERE ce.celebrated = TRUE AND ce.photo_data IS NOT NULL
               AND ce.celebration_date BETWEEN $1::date AND $2::date
               ${scope.sql} ${branchSql} ${customerSql}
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
export const update = async ({ user, branchId, custId, celebrationDate, call_status, celebrated, notes } = {}) => {
    const cd = safeYmd(celebrationDate);
    if (!cd) { const e = new Error('celebrationDate (YYYY-MM-DD) required.'); e.status = 400; throw e; }
    assertEditableMonth(cd);
    if (call_status != null && !STATUSES.has(call_status)) { const e = new Error('Invalid call_status.'); e.status = 400; throw e; }
    const bId = Number(branchId);
    if (!bId || !custId) { const e = new Error('branchId and custId required.'); e.status = 400; throw e; }

    await assertCustomerInScope(user, bId, String(custId));
    const actor  = actorOf(user);
    const status = call_status || 'pending';
    const celeb  = celebrated === true || celebrated === 'true';
    const note   = notes != null ? String(notes).slice(0, 2000) : null;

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

    const { rows } = await pool.query(`
        INSERT INTO crm.celebrations
            (branch_id, cust_id, celebration_date, call_status, celebrated, notes,
             wished_by, wished_by_name, wished_at, updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,
                CASE WHEN $4 = 'wished' THEN NOW() ELSE NULL END, NOW())
        ON CONFLICT (branch_id, cust_id, celebration_date) DO UPDATE SET
            call_status    = EXCLUDED.call_status,
            celebrated     = EXCLUDED.celebrated,
            notes          = EXCLUDED.notes,
            wished_by      = EXCLUDED.wished_by,
            wished_by_name = EXCLUDED.wished_by_name,
            wished_at      = CASE WHEN EXCLUDED.call_status = 'wished'
                                  THEN COALESCE(crm.celebrations.wished_at, NOW())
                                  ELSE crm.celebrations.wished_at END,
            updated_at     = NOW()
        RETURNING id, call_status, celebrated, notes,
                  (photo_data IS NOT NULL) AS has_photo, wished_by_name, wished_at`,
        [bId, String(custId), cd, status, celeb, note, actor.id, actor.name]);
    return rows[0];
};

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

/* ─── CORRECT a wrong birthday / anniversary (override; sync-proof) ─────── */
export const correctDate = async ({ user, branchId, custId, field, value } = {}) => {
    if (!['birthday', 'anniversary'].includes(field)) { const e = new Error('field must be birthday|anniversary.'); e.status = 400; throw e; }
    const bId = Number(branchId);
    if (!bId || !custId) { const e = new Error('branchId and custId required.'); e.status = 400; throw e; }
    const v = value ? safeYmd(value) : null;        // null clears the correction (revert to SP)
    if (value && !v) { const e = new Error('value must be YYYY-MM-DD or empty.'); e.status = 400; throw e; }
    if (v) {
        const today = new Date().toISOString().slice(0, 10);
        if (v > today) { const e = new Error('Date cannot be in the future.'); e.status = 400; throw e; }
    }

    await assertCustomerInScope(user, bId, String(custId));
    const actor = actorOf(user);
    const col = field === 'birthday' ? 'corrected_birthday' : 'corrected_anniversary';
    const { rowCount } = await pool.query(
        `UPDATE crm.customers
            SET ${col} = $3::date,
                dates_corrected_by = $4, dates_corrected_by_name = $5, dates_corrected_at = NOW()
          WHERE branch_id = $1 AND cust_id = $2`,
        [bId, String(custId), v, actor.id, actor.name]);
    if (!rowCount) { const e = new Error('Customer not found.'); e.status = 404; throw e; }
    return { ok: true, field, value: v };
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
