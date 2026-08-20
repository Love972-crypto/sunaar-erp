/* ───────────────────────────────────────────────────────────────────────
   Sales insights — analytics over sales.transactions for CEO dashboards.

   Two scopes:
     - overviewInsights({ user, from, to })          company-wide
     - categoryInsights({ user, cat, from, to })     per-main_category

   Plus paginated lists:
     - rsoList, branchList, productList, vendorList, transactionsList,
       subCategoryList, karatList

   Currency is the FINALSALEPRICEWITHTAX column (₹). Weight columns
   used per category: gold-plain/pjws/others = NW (g), diamond = Carat.

   Branch scope: super_admin/admin see ALL, others limited to user.branch_ids.
   ─────────────────────────────────────────────────────────────────── */

import * as XLSX from 'xlsx';
import { pool } from '../config/db.js';
import { ensureSchema as ensureSalesSchema } from './salesStorage.service.js';
import { parseRso } from '../utils/rso.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';

/* ─── Constants ─────────────────────────────────────────────────────── */
const CATEGORY_SLUGS = ['gold-plain', 'diamond-jewellery', 'pjws', 'others'];

const BUCKET_TO_SLUG = {
    'gold-plain': 'gold-plain',
    'diamond':    'diamond-jewellery',
    'pjws':       'pjws',
    'other':      'others',
};

const weightColFor = (slug) => slug === 'diamond-jewellery' ? 'dmdwt' : 'nw';
const unitFor      = (slug) => slug === 'diamond-jewellery' ? 'ct' : 'g';

/* ─── Helpers ─────────────────────────────────────────────────────── */

/** Branch scope filter for non-admin users.
 *  super_admin/admin → no filter; others → _branch_id ∈ user.branch_ids. */
const empDigits = (u) => { const m = String(u?.emp_code ?? '').match(/\d+/); return m ? m[0] : null; };

const branchScope = (user, startIdx, columnPrefix = '') => {
    if (!user || ['super_admin', 'admin'].includes(user.role)) {
        return { sql: '', params: [], nextIdx: startIdx };
    }
    const ids = Array.isArray(user.branch_ids)
        ? user.branch_ids.map(Number).filter(Boolean) : [];
    if (!ids.length) {
        return { sql: 'AND 1=0', params: [], nextIdx: startIdx };
    }
    /* columnPrefix lets the caller disambiguate when the surrounding query
     * has multiple FROM tables (e.g. 'ss.' when sales.transactions is
     * aliased and joined to branches b). Default '' is correct for bare
     * `FROM sales.transactions` queries. */
    let sql = `AND ${columnPrefix}_branch_id = ANY($${startIdx}::int[])`;
    const params = [ids];
    let idx = startIdx + 1;
    /* 'user' role → ONLY their own sales, matched by emp code parsed from the
     * trailing digits of rsoname (e.g. "VIPIN-153" → 153). No emp code → nothing. */
    if (user.role === 'user') {
        const emp = empDigits(user);
        if (!emp) return { sql: 'AND 1=0', params: [], nextIdx: startIdx };
        sql += ` AND COALESCE(substring(${columnPrefix}rsoname from '([0-9]+)[[:space:]]*$'), substring(${columnPrefix}rsoname from '^[[:space:]]*([0-9]+)'))::int = $${idx}::int`;
        params.push(Number(emp));
        idx += 1;
    }
    return { sql, params, nextIdx: idx };
};

/** Date-range filter (inclusive). Defaults to current month. */
const dateRangeBounds = (from, to) => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const [y, m] = today.split('-').map(Number);
    const firstOfMonth = `${y}-${String(m).padStart(2,'0')}-01`;
    return {
        from: from || firstOfMonth,
        to:   to   || today,
    };
};

/** Build common WHERE clause (date + branch scope). */
/** Resolve a user-supplied showroom code to a branch id, FAIL-CLOSED.
 *
 *  undefined  no code supplied            → no filter
 *  null       code unknown, inactive, or  → deny (caller emits WHERE 1=0)
 *             outside the caller's scope
 *  number     resolved branch id
 *
 *  Denying rather than falling back to "no filter" matters: a fall-open
 *  resolver shows a showroom selected in the toolbar while the page below
 *  reports company-wide totals, which is worse than an empty page.
 *
 *  The user's chosen filter is ALWAYS ANDed alongside branchScope(), never
 *  in place of it, so a branch-scoped user picking someone else's showroom
 *  intersects to an empty set instead of leaking. The explicit membership
 *  check below is defence in depth on top of that. */
export const resolveBranchFilter = async (user, branchCode) => {
    const code = String(branchCode || '').trim();
    if (!code) return undefined;
    const { rows } = await pool.query(
        `SELECT id FROM core.branches
          WHERE UPPER(TRIM(code)) = UPPER($1) AND is_active = TRUE LIMIT 1`,
        [code],
    );
    const id = rows[0]?.id;
    if (id == null) return null;
    const admin = !user || ['super_admin', 'admin'].includes(user.role);
    if (admin) return Number(id);
    const allowed = Array.isArray(user.branch_ids) ? user.branch_ids.map(Number) : [];
    return allowed.includes(Number(id)) ? Number(id) : null;
};

/** WHERE builder for sales.transactions scans.
 *
 *  `branchId` is the USER'S showroom filter (from resolveBranchFilter), and
 *  is distinct from branchScope() below, which is the PERMISSION scope.
 *  Both apply; neither replaces the other.
 *
 *  The predicate is emitted UNQUALIFIED (`_branch_id`, not `ss._branch_id`)
 *  because callers use both shapes: some scan a bare `FROM
 *  sales.transactions`, others alias it `ss` and join `core.branches b`.
 *  Unqualified `_branch_id` is valid in both — `code` is not (it is
 *  ambiguous once branches is joined, since that table also has `code`).
 *
 *  Param order is [from, to, (cat), (branchId), ...branchScope]. The branch
 *  filter is inserted BEFORE branchScope so `nextIdx` stays correct for the
 *  three callers that bind further params off it (:744, :1074, :3034). */
const buildWhere = (user, from, to, cat = null, branchId = undefined) => {
    const params = [from, to];
    let idx = 3;
    let sql = `WHERE sale_date >= $1 AND sale_date <= $2`;
    if (cat) {
        const slug = BUCKET_TO_SLUG[cat];
        if (!slug) return { sql: 'WHERE 1=0', params: [], nextIdx: idx };
        sql += ` AND _main_category = $${idx}`;
        params.push(slug);
        idx += 1;
    }
    if (branchId === null) return { sql: 'WHERE 1=0', params: [], nextIdx: idx };
    if (branchId !== undefined) {
        sql += ` AND _branch_id = $${idx}`;
        params.push(Number(branchId));
        idx += 1;
    }
    const bs = branchScope(user, idx);
    sql += ` ${bs.sql}`;
    params.push(...bs.params);
    idx = bs.nextIdx;
    return { sql, params, nextIdx: idx };
};

/* ═══════════════════════════════════════════════════════════════════════
   COMPANY-WIDE OVERVIEW
   ═══════════════════════════════════════════════════════════════════════ */
export const overviewInsights = async ({ user, from, to, branchCode = null } = {}) => {
    const range = dateRangeBounds(from, to);
    /* User-chosen showroom filter. undefined = none, null = deny. */
    const branchId = await resolveBranchFilter(user, branchCode);
    const { sql: whereSql, params } = buildWhere(user, range.from, range.to, null, branchId);
    const scopedBranchIds = !user || ['super_admin', 'admin'].includes(user.role)
        ? null
        : (Array.isArray(user.branch_ids) ? user.branch_ids.map(Number).filter(Boolean) : []);

    /* Headline totals + customer mix */
    const totalsSql = `
        SELECT
            COUNT(*)::int                                     AS pieces,
            COALESCE(SUM(qty), 0)::int                        AS qty,
            COALESCE(SUM(finalsalepricewithtax), 0)::float    AS value,
            /* Per-BILL average (total sale ÷ unique invoices) — true ticket size. */
            CASE WHEN COUNT(DISTINCT invno) > 0
                 THEN COALESCE(SUM(finalsalepricewithtax), 0) / COUNT(DISTINCT invno)
                 ELSE 0 END::float                             AS avg_ticket,
            COUNT(DISTINCT invno)::int                        AS bills,
            COUNT(DISTINCT _branch_id)::int                   AS branches,
            /* ADMIN = shared counter login, not an RSO (owner rule) */
            COUNT(DISTINCT rsoname) FILTER (WHERE rsoname IS NOT NULL
                                            AND UPPER(TRIM(rsoname)) <> 'ADMIN')::int
                                                              AS rsos,
            COALESCE(SUM(taxamount), 0)::float                AS tax,
            COALESCE(SUM(totaldiscount), 0)::float            AS discount,
            COUNT(*) FILTER (WHERE UPPER(COALESCE(sourcename, '')) LIKE '%NEW%')::int
                                                              AS new_cust_rows,
            COUNT(*) FILTER (WHERE UPPER(COALESCE(sourcename, '')) LIKE '%EXIST%')::int
                                                              AS existing_cust_rows
          FROM sales.transactions
         ${whereSql}`;

    /* Per-category breakdown */
    const catSql = `
        SELECT
            COALESCE(_main_category, 'others') AS cat,
            COUNT(*)::int                                  AS pieces,
            COALESCE(SUM(finalsalepricewithtax), 0)::float AS value,
            /* Per-BILL average (total sale ÷ unique invoices) — true ticket size. */
            CASE WHEN COUNT(DISTINCT invno) > 0
                 THEN COALESCE(SUM(finalsalepricewithtax), 0) / COUNT(DISTINCT invno)
                 ELSE 0 END::float                          AS avg_ticket,
            COALESCE(SUM(nw), 0)::float                    AS net_weight_g,
            COALESCE(SUM(dmdwt), 0)::float                 AS dmd_carat
          FROM sales.transactions
         ${whereSql}
         GROUP BY 1`;

    /* Per-branch breakdown (top 50 by value) */
    const branchSql = `
        SELECT
            ss._branch_id                                  AS branch_id,
            COALESCE(b.code, ss.code, '—')                 AS code,
            COALESCE(b.name, '')                           AS name,
            COUNT(*)::int                                  AS pieces,
            COALESCE(SUM(ss.finalsalepricewithtax), 0)::float AS value,
            CASE WHEN COUNT(DISTINCT ss.invno) > 0
                 THEN COALESCE(SUM(ss.finalsalepricewithtax), 0) / COUNT(DISTINCT ss.invno)
                 ELSE 0 END::float                              AS avg_ticket
          FROM sales.transactions ss
     LEFT JOIN branches b ON b.id = ss._branch_id
         ${whereSql}
         GROUP BY ss._branch_id, b.code, ss.code, b.name
         ORDER BY value DESC
         LIMIT 50`;

    /* Top RSOs by value — ADMIN (shared counter login) is not an RSO */
    const rsoSql = `
        SELECT
            COALESCE(NULLIF(TRIM(rsoname), ''), '(UNASSIGNED)') AS name,
            COUNT(*)::int                                  AS pieces,
            COUNT(DISTINCT invno)::int                     AS bills,
            COALESCE(SUM(finalsalepricewithtax), 0)::float AS value
          FROM sales.transactions
         ${whereSql}
           AND UPPER(TRIM(COALESCE(rsoname, ''))) <> 'ADMIN'
         GROUP BY 1
         ORDER BY value DESC
         LIMIT 10`;

    /* The four trend queries below do NOT go through buildWhere — they roll
       their own WHERE off $1/$2 plus a bare branchScope. That is exactly why
       the showroom filter has to be threaded in here explicitly: thread it
       only into buildWhere and the KPI cards re-scope to one showroom while
       the Date-wise Trend panel and the 13-month Trend table underneath stay
       company-wide, with no error to give it away. Regression test: with a
       showroom selected, SUM(dailyTrend.value) must equal totals.value. */
    let tIdx = 3;
    const trendBranchParams = [];
    let trendBranchSql = '';
    if (branchId === null) {
        trendBranchSql = 'AND 1=0';
    } else if (branchId !== undefined) {
        trendBranchSql = `AND _branch_id = $${tIdx}`;
        trendBranchParams.push(Number(branchId));
        tIdx += 1;
    }
    /* Monthly trend — last 13 months bucket by sale_date */
    const trendScope = branchScope(user, tIdx);
    const trendSql = `
        SELECT
            to_char(date_trunc('month', sale_date), 'YYYY-MM') AS month,
            COUNT(*)::int                                  AS pieces,
            COUNT(DISTINCT invno)::int                     AS bills,
            COALESCE(SUM(finalsalepricewithtax), 0)::float AS value,
            CASE WHEN COUNT(DISTINCT invno) > 0
                 THEN COALESCE(SUM(finalsalepricewithtax), 0) / COUNT(DISTINCT invno)
                 ELSE 0 END::float                          AS avg_ticket
          FROM sales.transactions
         WHERE sale_date >= (DATE_TRUNC('month', $1::date) - INTERVAL '12 months')
           AND sale_date <= $2::date
           ${trendBranchSql}
           ${trendScope.sql}
         GROUP BY 1
         ORDER BY 1`;

    /* Monthly trend × main-category — drives expandable Trend table. */
    const trendCatSql = `
        SELECT
            to_char(date_trunc('month', sale_date), 'YYYY-MM') AS month,
            COALESCE(_main_category, 'others')                AS cat,
            COUNT(*)::int                                      AS pieces,
            COALESCE(SUM(finalsalepricewithtax), 0)::float     AS value
          FROM sales.transactions
         WHERE sale_date >= (DATE_TRUNC('month', $1::date) - INTERVAL '12 months')
           AND sale_date <= $2::date
           ${trendBranchSql}
           ${trendScope.sql}
         GROUP BY 1, 2`;

    /* Daily trend — one row per date in the selected from/to range.
     * Drives the "Date-wise Trend" panel; values + bills + pieces + avg
     * ticket per date so the user can see day-to-day movement at a glance. */
    /* Same param slots as trendScope — both queries bind the identical
       [from, to, (branch), ...scope] prefix. */
    const dailyTrendScope = trendScope;
    const dailyTrendSql = `
        SELECT
            to_char(sale_date, 'YYYY-MM-DD')               AS date,
            COUNT(*)::int                                  AS pieces,
            COUNT(DISTINCT invno)::int                     AS bills,
            COALESCE(SUM(finalsalepricewithtax), 0)::float AS value,
            CASE WHEN COUNT(DISTINCT invno) > 0
                 THEN COALESCE(SUM(finalsalepricewithtax), 0) / COUNT(DISTINCT invno)
                 ELSE 0 END::float                         AS avg_ticket
          FROM sales.transactions
         WHERE sale_date >= $1::date AND sale_date <= $2::date
           ${trendBranchSql}
           ${dailyTrendScope.sql}
         GROUP BY 1
         ORDER BY 1`;

    /* Daily trend × main-category — drives the chart tooltip's
     * per-day Gold/Diamond/PJWS/Others ratio. Mirrors trendCatSql but
     * bucketed by date instead of month. */
    const dailyTrendCatSql = `
        SELECT
            to_char(sale_date, 'YYYY-MM-DD')               AS date,
            COALESCE(_main_category, 'others')             AS cat,
            COUNT(*)::int                                  AS pieces,
            COALESCE(SUM(finalsalepricewithtax), 0)::float AS value
          FROM sales.transactions
         WHERE sale_date >= $1::date AND sale_date <= $2::date
           ${trendBranchSql}
           ${dailyTrendScope.sql}
         GROUP BY 1, 2`;

    /* The showroom grid is master-driven, not transaction-driven. This keeps
     * newly added active showrooms visible with zero values until their first
     * sale arrives, while still respecting the signed-in user's branch scope. */
    /* Reads the canonical roster so `active_since` rides along: the UI needs
       it to tell "this showroom had no sales" apart from "this showroom did
       not exist yet", and the showroom picker is built from these rows.
       Deliberately NOT narrowed by the showroom filter — it stays the full
       roster so the picker keeps every option while one is selected. */
    const activeBranchesSql = `
        SELECT id, code, name, active_since
          FROM core.v_active_branches
         WHERE is_active = TRUE
           AND ($1::int[] IS NULL OR id = ANY($1::int[]))
         ORDER BY code`;

    const [totals, cats, branches, activeBranches, rsos, trend, trendCat, dailyTrend, dailyTrendCat] = await Promise.all([
        pool.query(totalsSql, params),
        pool.query(catSql,    params),
        pool.query(branchSql, params),
        pool.query(activeBranchesSql, [scopedBranchIds]),
        pool.query(rsoSql,    params),
        pool.query(trendSql,  [range.from, range.to, ...trendBranchParams, ...trendScope.params]),
        pool.query(trendCatSql, [range.from, range.to, ...trendBranchParams, ...trendScope.params]),
        pool.query(dailyTrendSql, [range.from, range.to, ...trendBranchParams, ...dailyTrendScope.params]),
        pool.query(dailyTrendCatSql, [range.from, range.to, ...trendBranchParams, ...dailyTrendScope.params]),
    ]);

    /* Pivot trendCat → { month → { cat → {value, pieces} } } */
    const catByMonth = new Map();
    for (const r of trendCat.rows) {
        if (!catByMonth.has(r.month)) catByMonth.set(r.month, {});
        catByMonth.get(r.month)[r.cat] = {
            value:  Number(r.value)  || 0,
            pieces: Number(r.pieces) || 0,
        };
    }

    /* Pivot dailyTrendCat → { date → { cat → {value, pieces} } } */
    const catByDate = new Map();
    for (const r of dailyTrendCat.rows) {
        if (!catByDate.has(r.date)) catByDate.set(r.date, {});
        catByDate.get(r.date)[r.cat] = {
            value:  Number(r.value)  || 0,
            pieces: Number(r.pieces) || 0,
        };
    }

    const t = totals.rows[0] || {};
    const grandValue = Number(t.value) || 0;
    const branchRowsById = new Map(
        branches.rows
            .filter((branch) => branch.branch_id != null)
            .map((branch) => [Number(branch.branch_id), branch]),
    );
    /* active_since rides along on every row so the UI can tell a showroom
       that sold nothing apart from one that did not exist yet. `traded`
       marks which of the two a zero row is — never let the caller guess. */
    const stableBranchRows = activeBranches.rows.map((branch) => {
        const hit = branchRowsById.get(Number(branch.id));
        return {
            ...(hit || {
                branch_id: branch.id,
                code: branch.code,
                name: branch.name,
                pieces: 0,
                value: 0,
                avg_ticket: 0,
            }),
            active_since: branch.active_since,
            traded: !!hit,
        };
    });
    /* Preserve any legacy/unresolved source codes for admins so data is never
     * hidden while a branch mapping is being repaired. */
    if (scopedBranchIds === null) {
        stableBranchRows.push(...branches.rows.filter((branch) => branch.branch_id == null));
    }

    const pct = (val) => grandValue > 0 ? Number(((val / grandValue) * 100).toFixed(1)) : 0;

    /* Build stable 4-category array */
    const CAT_ORDER = [
        { key: 'gold-plain',         label: 'Gold Plain',  unit: 'g',  short: 'gold-plain' },
        { key: 'diamond-jewellery',  label: 'Diamond',     unit: 'ct', short: 'diamond' },
        { key: 'pjws',               label: 'PJWS',        unit: 'g',  short: 'pjws' },
        { key: 'others',             label: 'Other Sales', unit: 'g',  short: 'other' },
    ];
    const catMap = Object.fromEntries(cats.rows.map((r) => [r.cat, r]));
    const categories = CAT_ORDER.map((c) => {
        const r = catMap[c.key] || {};
        const pieces = Number(r.pieces) || 0;
        const value  = Number(r.value)  || 0;
        return {
            key:        c.key,
            slug:       c.short,
            label:      c.label,
            unit:       c.unit,
            pieces,
            value,
            pct:        pct(value),
            avgTicket:  Number(r.avg_ticket) || 0,
            netWeight:  Number(r.net_weight_g) || 0,
            dmdCarat:   Number(r.dmd_carat)    || 0,
        };
    });

    return {
        range,
        totals: {
            pieces:    Number(t.pieces)   || 0,
            qty:       Number(t.qty)      || 0,
            value:     grandValue,
            avgTicket: Number(t.avg_ticket) || 0,
            bills:     Number(t.bills)    || 0,
            /* COUNT(DISTINCT _branch_id) over the window — i.e. showrooms
               that actually SOLD. Kept for compatibility, but it is not a
               showroom count: it read "7 showrooms" directly above an
               8-row grid because KHO never sells. Render `showrooms`
               (the roster) and `showroomsTrading` instead. */
            branches:  Number(t.branches) || 0,
            showrooms:        stableBranchRows.length,
            showroomsTrading: stableBranchRows.filter((b) => b.traded).length,
            rsos:      Number(t.rsos)     || 0,
            tax:       Number(t.tax)      || 0,
            discount:  Number(t.discount) || 0,
            newCustRows:      Number(t.new_cust_rows)      || 0,
            existingCustRows: Number(t.existing_cust_rows) || 0,
        },
        categories,
        branches: stableBranchRows.map((b) => {
            const value = Number(b.value) || 0;
            return {
                branchId:  Number(b.branch_id) || null,
                code:      b.code,
                name:      b.name,
                pieces:    Number(b.pieces) || 0,
                value,
                pct:       pct(value),
                avgTicket: Number(b.avg_ticket) || 0,
                /* activeSince null = registered, never traded anywhere.
                   traded false with a real activeSince = open, but sold
                   nothing in this window. The UI must render those two
                   differently, and neither of them as a plain 0. */
                activeSince: b.active_since
                    ? new Date(b.active_since).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
                    : null,
                traded:      !!b.traded,
            };
        }),
        rsos: rsos.rows.map((r) => {
            const value = Number(r.value) || 0;
            return {
                name:   r.name,
                pieces: Number(r.pieces) || 0,
                bills:  Number(r.bills)  || 0,
                value,
                pct:    pct(value),
            };
        }),
        /* Daily trend for the selected from/to range — newest first so the
         * table reads top-down as recent → older. byCategory attached so
         * the chart's hover tooltip can show the per-day Gold / Diamond /
         * PJWS / Others ratio without a second round-trip. */
        dailyTrend: dailyTrend.rows.slice().reverse().map((r) => {
            const m = catByDate.get(r.date) || {};
            const total = CATEGORY_SLUGS.reduce((acc, slug) => acc + (m[slug]?.value || 0), 0);
            return {
                date:      r.date,
                pieces:    Number(r.pieces)     || 0,
                bills:     Number(r.bills)      || 0,
                value:     Number(r.value)      || 0,
                avgTicket: Number(r.avg_ticket) || 0,
                byCategory: CATEGORY_SLUGS.map((slug) => {
                    const v = m[slug]?.value  || 0;
                    const p = m[slug]?.pieces || 0;
                    return {
                        slug,
                        value:  v,
                        pieces: p,
                        pct:    total > 0 ? Number(((v / total) * 100).toFixed(1)) : 0,
                    };
                }),
            };
        }),
        /* Trend returned newest-first (most recent month at index 0) so
         * tables read top-down as recent → older. */
        trend: trend.rows.slice().reverse().map((t) => {
            const m = catByMonth.get(t.month) || {};
            const total = CATEGORY_SLUGS.reduce((acc, slug) => acc + (m[slug]?.value || 0), 0);
            return {
                month:     t.month,
                pieces:    Number(t.pieces) || 0,
                bills:     Number(t.bills)  || 0,
                value:     Number(t.value)  || 0,
                avgTicket: Number(t.avg_ticket) || 0,
                byCategory: CATEGORY_SLUGS.map((slug) => {
                    const v = m[slug]?.value  || 0;
                    const p = m[slug]?.pieces || 0;
                    return {
                        slug,
                        value:  v,
                        pieces: p,
                        pct:    total > 0 ? Number(((v / total) * 100).toFixed(1)) : 0,
                    };
                }),
            };
        }),
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   PER-CATEGORY INSIGHTS
   ═══════════════════════════════════════════════════════════════════════ */
export const categoryInsights = async ({ user, cat, from, to } = {}) => {
    const slug = BUCKET_TO_SLUG[cat];
    if (!slug) return null;
    const range = dateRangeBounds(from, to);
    const { sql: whereSql, params } = buildWhere(user, range.from, range.to, cat);

    /* Headline totals */
    const totalsSql = `
        SELECT
            COUNT(*)::int                                  AS pieces,
            COALESCE(SUM(qty), 0)::int                     AS qty,
            COALESCE(SUM(finalsalepricewithtax), 0)::float AS value,
            /* Per-BILL average (total sale ÷ unique invoices) — true ticket size. */
            CASE WHEN COUNT(DISTINCT invno) > 0
                 THEN COALESCE(SUM(finalsalepricewithtax), 0) / COUNT(DISTINCT invno)
                 ELSE 0 END::float                          AS avg_ticket,
            COUNT(DISTINCT invno)::int                     AS bills,
            COUNT(DISTINCT _branch_id)::int                AS branches,
            COUNT(DISTINCT rsoname) FILTER (WHERE rsoname IS NOT NULL)::int AS rsos,
            COUNT(DISTINCT vendorname) FILTER (WHERE vendorname IS NOT NULL)::int AS vendors,
            COALESCE(SUM(nw), 0)::float                    AS net_weight_g,
            COALESCE(SUM(dmdwt), 0)::float                 AS dmd_carat,
            COUNT(*) FILTER (WHERE UPPER(COALESCE(sourcename, '')) LIKE '%NEW%')::int      AS new_cust_rows,
            COUNT(*) FILTER (WHERE UPPER(COALESCE(sourcename, '')) LIKE '%EXIST%')::int    AS existing_cust_rows
          FROM sales.transactions
         ${whereSql}`;

    /* Sub-category (cat field) breakdown */
    const subcatSql = `
        SELECT
            COALESCE(NULLIF(TRIM(cat), ''), '(UNCLASSIFIED)') AS subcat,
            COUNT(*)::int                                  AS pieces,
            COALESCE(SUM(finalsalepricewithtax), 0)::float AS value
          FROM sales.transactions
         ${whereSql}
         GROUP BY 1
         ORDER BY value DESC`;

    /* Customer mix */
    const customerSql = `
        SELECT
            COALESCE(NULLIF(TRIM(sourcename), ''), '(UNKNOWN)') AS source,
            COUNT(*)::int                                  AS pieces,
            COALESCE(SUM(finalsalepricewithtax), 0)::float AS value
          FROM sales.transactions
         ${whereSql}
         GROUP BY 1
         ORDER BY value DESC`;

    /* Karat profile (gold-plain / pjws — for diamond skip) */
    const karatSql = `
        SELECT
            COALESCE(NULLIF(TRIM(rawmaterial), ''), '(UNKNOWN)') AS karat,
            COUNT(*)::int                                  AS pieces,
            COALESCE(SUM(finalsalepricewithtax), 0)::float AS value,
            COALESCE(SUM(nw), 0)::float                    AS weight
          FROM sales.transactions
         ${whereSql}
         GROUP BY 1
         ORDER BY value DESC`;

    /* Monthly trend (12 months) within category — pieces, bills, value,
     * avg ticket, AND weight (NW grams) + diamond carat for the cat page. */
    const trendScope = branchScope(user, 4);
    const trendSql = `
        SELECT
            to_char(date_trunc('month', sale_date), 'YYYY-MM') AS month,
            COUNT(*)::int                                       AS pieces,
            COUNT(DISTINCT invno)::int                          AS bills,
            COALESCE(SUM(finalsalepricewithtax), 0)::float      AS value,
            CASE WHEN COUNT(DISTINCT invno) > 0
                 THEN COALESCE(SUM(finalsalepricewithtax), 0) / COUNT(DISTINCT invno)
                 ELSE 0 END::float                              AS avg_ticket,
            COALESCE(SUM(nw),    0)::float                      AS net_weight,
            COALESCE(SUM(dmdwt), 0)::float                      AS dmd_carat
          FROM sales.transactions
         WHERE sale_date >= (DATE_TRUNC('month', $1::date) - INTERVAL '12 months')
           AND sale_date <= $2::date
           AND _main_category = $3
           ${trendScope.sql}
         GROUP BY 1
         ORDER BY 1`;

    const [totals, subcat, customer, karat, trend] = await Promise.all([
        pool.query(totalsSql,   params),
        pool.query(subcatSql,   params),
        pool.query(customerSql, params),
        pool.query(karatSql,    params),
        pool.query(trendSql,    [range.from, range.to, slug, ...trendScope.params]),
    ]);

    const t = totals.rows[0] || {};
    const grandValue = Number(t.value) || 0;
    const pct = (val) => grandValue > 0 ? Number(((val / grandValue) * 100).toFixed(1)) : 0;

    return {
        cat,
        slug,
        range,
        unit: unitFor(slug),
        totals: {
            pieces:    Number(t.pieces) || 0,
            qty:       Number(t.qty)    || 0,
            value:     grandValue,
            avgTicket: Number(t.avg_ticket) || 0,
            bills:     Number(t.bills)    || 0,
            branches:  Number(t.branches) || 0,
            rsos:      Number(t.rsos)     || 0,
            vendors:   Number(t.vendors)  || 0,
            netWeight: Number(t.net_weight_g) || 0,
            dmdCarat:  Number(t.dmd_carat)    || 0,
            newCustRows:      Number(t.new_cust_rows)      || 0,
            existingCustRows: Number(t.existing_cust_rows) || 0,
        },
        subCategories: subcat.rows.map((r) => {
            const v = Number(r.value) || 0;
            return { subcat: r.subcat, pieces: Number(r.pieces) || 0, value: v, pct: pct(v) };
        }),
        customers: customer.rows.map((r) => {
            const v = Number(r.value) || 0;
            return { source: r.source, pieces: Number(r.pieces) || 0, value: v, pct: pct(v) };
        }),
        karats: karat.rows.map((r) => {
            const v = Number(r.value) || 0;
            return {
                karat:  r.karat,
                pieces: Number(r.pieces) || 0,
                weight: Number(r.weight) || 0,
                value:  v,
                pct:    pct(v),
            };
        }),
        /* Newest-first ordering for category trend, matching overview.
         * Each row carries enough to render Pieces / Bills / Sale value /
         * Avg ticket plus NW (grams) and Carat (for diamond cat). */
        trend: trend.rows.slice().reverse().map((r) => ({
            month:     r.month,
            pieces:    Number(r.pieces)     || 0,
            bills:     Number(r.bills)      || 0,
            value:     Number(r.value)      || 0,
            avgTicket: Number(r.avg_ticket) || 0,
            netWeight: Number(r.net_weight) || 0,
            dmdCarat:  Number(r.dmd_carat)  || 0,
        })),
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   CEO PULSE — MTD vs Last-Month-MTD vs Last-Year-MTD
   "Where are we vs same window last month / last year?"
   ═══════════════════════════════════════════════════════════════════════ */

/* Clamp day to last day of the target month so e.g. Mar 31 → Feb 28. */
const clampDay = (y, m /* 1-12 */, d) => {
    const last = new Date(y, m, 0).getDate();       // 0th day of next month
    return Math.min(d, last);
};
const ymd = (y, m, d) => `${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;

/** Three windows: "this", "last month (same window)", "last year (same window)".
 *  Two modes:
 *    - MTD mode (default): use asOf (defaults to yesterday IST). Windows are
 *      1st-of-month → asOf, then shifted back 1 month / 1 year.
 *    - Range mode: when both `from` and `to` are provided, they are the
 *      "this" window verbatim. LM/LY windows shift both ends back by
 *      1 month / 1 year (day clamped to month length).
 *  When `cat` is supplied, all queries are scoped to that main_category. */
export const pulseInsights = async ({ user, asOf, from, to, cat = null, branchCode = null } = {}) => {
    /* Showroom filter applies to ALL THREE windows (this / last month /
       last year). Applying it to one window only would compare a single
       showroom against the whole company. Every query in this function
       goes through buildWhere, so threading it here covers all 13. */
    const branchId = await resolveBranchFilter(user, branchCode);
    /* asOf defaults to YESTERDAY in IST (today is partial — exclude).
     * Only used in MTD mode below. */
    const todayIST = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    let asOfStr = asOf || (() => {
        const [yy, mm, dd] = todayIST.split('-').map(Number);
        const dt = new Date(Date.UTC(yy, mm - 1, dd));
        dt.setUTCDate(dt.getUTCDate() - 1);
        return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth()+1).padStart(2,'0')}-${String(dt.getUTCDate()).padStart(2,'0')}`;
    })();

    let thisFrom, thisTo, lmFrom, lmTo, lyFrom, lyTo;
    const rangeMode = !!(from && to);

    if (rangeMode) {
        /* ─── Range mode — user picked a custom from/to ─────────────────
         * "Last month" = both ends shifted back 1 month, day clamped.
         * "Last year"  = both ends shifted back 1 year, day clamped. */
        const [fy, fm, fd] = from.split('-').map(Number);
        const [ty, tm, td] = to.split('-').map(Number);
        thisFrom = from;
        thisTo   = to;

        const lmFy = fm === 1 ? fy - 1 : fy;
        const lmFm = fm === 1 ? 12     : fm - 1;
        const lmTy = tm === 1 ? ty - 1 : ty;
        const lmTm = tm === 1 ? 12     : tm - 1;
        lmFrom = ymd(lmFy, lmFm, clampDay(lmFy, lmFm, fd));
        lmTo   = ymd(lmTy, lmTm, clampDay(lmTy, lmTm, td));

        lyFrom = ymd(fy - 1, fm, clampDay(fy - 1, fm, fd));
        lyTo   = ymd(ty - 1, tm, clampDay(ty - 1, tm, td));
    } else {
        /* ─── MTD mode (default) — 1st of month → asOf ─────────────────── */
        const [y, m, d] = asOfStr.split('-').map(Number);
        thisFrom = ymd(y, m, 1);
        thisTo   = asOfStr;

        const lmY = m === 1 ? y - 1 : y;
        const lmM = m === 1 ? 12    : m - 1;
        lmFrom = ymd(lmY, lmM, 1);
        lmTo   = ymd(lmY, lmM, clampDay(lmY, lmM, d));

        const lyY = y - 1;
        lyFrom = ymd(lyY, m, 1);
        lyTo   = ymd(lyY, m, clampDay(lyY, m, d));
    }

    /* Query one window — totals + per-category breakdown */
    const windowData = async (from, to) => {
        const { sql: whereSql, params } = buildWhere(user, from, to, cat, branchId);
        const [totals, cats] = await Promise.all([
            pool.query(`
                SELECT
                    COUNT(*)::int                                  AS pieces,
                    COUNT(DISTINCT invno)::int                     AS bills,
                    COALESCE(SUM(finalsalepricewithtax), 0)::float AS value,
                    CASE WHEN COUNT(DISTINCT invno) > 0
                         THEN COALESCE(SUM(finalsalepricewithtax), 0) / COUNT(DISTINCT invno)
                         ELSE 0 END::float                          AS avg_ticket,
                    COUNT(DISTINCT _branch_id) FILTER (WHERE _branch_id IS NOT NULL)::int AS branches,
                    /* How many days in this window actually traded. It is
                       what separates "sales fell" from "the showroom did not
                       exist yet" — see newBase() below. Free: same scan. */
                    COUNT(DISTINCT sale_date)::int                 AS active_days,
                    COUNT(DISTINCT rsoname) FILTER (WHERE rsoname IS NOT NULL AND TRIM(rsoname) <> '' AND UPPER(TRIM(rsoname)) <> 'ADMIN')::int AS rsos
                  FROM sales.transactions ${whereSql}`, params),
            pool.query(`
                SELECT COALESCE(_main_category, 'others')          AS cat,
                       COUNT(*)::int                                AS pieces,
                       COALESCE(SUM(finalsalepricewithtax), 0)::float AS value
                  FROM sales.transactions ${whereSql} GROUP BY 1`, params),
        ]);
        const t = totals.rows[0] || {};
        const grandValue = Number(t.value) || 0;
        const catMap = Object.fromEntries(cats.rows.map((r) => [r.cat, r]));
        const byCategory = CATEGORY_SLUGS.map((slug) => {
            const r = catMap[slug] || {};
            const v = Number(r.value) || 0;
            return {
                slug,
                pieces: Number(r.pieces) || 0,
                value:  v,
                pct:    grandValue > 0 ? Number(((v / grandValue) * 100).toFixed(1)) : 0,
            };
        });
        return {
            window: { from, to },
            totals: {
                pieces:    Number(t.pieces)     || 0,
                bills:     Number(t.bills)      || 0,
                value:     grandValue,
                avgTicket: Number(t.avg_ticket) || 0,
                branches:  Number(t.branches)   || 0,
            activeDays: Number(t.active_days) || 0,
                rsos:      Number(t.rsos)       || 0,
            },
            byCategory,
        };
    };

    const [thisMtd, lmMtd, lyMtd] = await Promise.all([
        windowData(thisFrom, thisTo),
        windowData(lmFrom,   lmTo),
        windowData(lyFrom,   lyTo),
    ]);

    /* Growth % helper — returns null when base is 0 (avoid divide-by-0). */
    const pctDelta = (now, base) => {
        if (!base) return now > 0 ? null : 0;       // null = "no base to compare against"
        return Number((((now - base) / base) * 100).toFixed(1));
    };

    /* A base window that barely existed is not a baseline.
       pctDelta only returns null when the base is EXACTLY zero, so a
       showroom that opened mid-comparison produces a finite, enormous,
       and completely meaningless number: JMI opened 2026-07-19, so its
       "last month" window held Rs 32,180 against Rs 6.74 Cr this month
       = +209,401.6%, rendered as a healthy green pill.
       Company-wide this is masked by the other showrooms; the moment a
       single showroom is selected it becomes the headline figure.
       A base with under 30% of the current window's trading days is
       treated as no baseline at all — null, plus an explicit reason so
       the UI can say "new showroom" instead of drawing an arrow. */
    const NEW_BASE_RATIO = 0.3;
    const newBase = (nowT, baseT) => {
        const nowDays  = Number(nowT?.activeDays)  || 0;
        const baseDays = Number(baseT?.activeDays) || 0;
        if (nowDays === 0) return false;
        return baseDays < Math.ceil(nowDays * NEW_BASE_RATIO);
    };
    const guarded = (nowT, baseT, fn) => (newBase(nowT, baseT) ? null : fn());

    const momNewBase = newBase(thisMtd.totals, lmMtd.totals);
    const yoyNewBase = newBase(thisMtd.totals, lyMtd.totals);

    const growth = {
        /* basis: 'ok' when the comparison is meaningful, 'new-showroom'
           when the base window predates the showroom. The UI must render
           the second as text, never as a growth arrow. */
        momBasis: momNewBase ? 'new-showroom' : 'ok',
        yoyBasis: yoyNewBase ? 'new-showroom' : 'ok',
        mom: {
            value:  guarded(thisMtd.totals, lmMtd.totals, () => pctDelta(thisMtd.totals.value,  lmMtd.totals.value)),
            pieces: guarded(thisMtd.totals, lmMtd.totals, () => pctDelta(thisMtd.totals.pieces, lmMtd.totals.pieces)),
            bills:  guarded(thisMtd.totals, lmMtd.totals, () => pctDelta(thisMtd.totals.bills,  lmMtd.totals.bills)),
            byCategory: CATEGORY_SLUGS.map((slug) => {
                const a = thisMtd.byCategory.find((c) => c.slug === slug);
                const b = lmMtd.byCategory.find((c) => c.slug === slug);
                return { slug, pct: pctDelta(a?.value || 0, b?.value || 0) };
            }),
        },
        yoy: {
            value:  guarded(thisMtd.totals, lyMtd.totals, () => pctDelta(thisMtd.totals.value,  lyMtd.totals.value)),
            pieces: guarded(thisMtd.totals, lyMtd.totals, () => pctDelta(thisMtd.totals.pieces, lyMtd.totals.pieces)),
            bills:  guarded(thisMtd.totals, lyMtd.totals, () => pctDelta(thisMtd.totals.bills,  lyMtd.totals.bills)),
            byCategory: CATEGORY_SLUGS.map((slug) => {
                const a = thisMtd.byCategory.find((c) => c.slug === slug);
                const b = lyMtd.byCategory.find((c) => c.slug === slug);
                return { slug, pct: pctDelta(a?.value || 0, b?.value || 0) };
            }),
        },
    };

    /* ─── Comparable-set growth (apples to apples) ───────────────────────
     * Real growth rate vs LM and LY can be inflated when new showrooms
     * opened in between (e.g. Mar 2025 had 2 stores, Mar 2026 has 4).
     * Restrict each pair of windows to branches present in BOTH periods. */
    const branchesIn = async (from, to) => {
        const { sql, params: ps } = buildWhere(user, from, to, cat, branchId);
        const r = await pool.query(
            `SELECT DISTINCT _branch_id FROM sales.transactions ${sql}
             AND _branch_id IS NOT NULL`, ps);
        return new Set(r.rows.map((x) => Number(x._branch_id)).filter(Boolean));
    };

    const totalsForBranches = async (from, to, branchIds) => {
        if (!branchIds.length) return { value: 0, pieces: 0, bills: 0, activeDays: 0 };
        const { sql, params: ps, nextIdx } = buildWhere(user, from, to, cat, branchId);
        const r = await pool.query(
            `SELECT COUNT(*)::int                                  AS pieces,
                    COUNT(DISTINCT invno)::int                     AS bills,
                    COUNT(DISTINCT sale_date)::int                 AS active_days,
                    COALESCE(SUM(finalsalepricewithtax), 0)::float AS value
               FROM sales.transactions ${sql}
                AND _branch_id = ANY($${nextIdx}::int[])`,
            [...ps, branchIds]);
        const row = r.rows[0] || {};
        return {
            value:      Number(row.value)       || 0,
            pieces:     Number(row.pieces)      || 0,
            bills:      Number(row.bills)       || 0,
            activeDays: Number(row.active_days) || 0,
        };
    };

    const [thisBranches, lmBranches, lyBranches] = await Promise.all([
        branchesIn(thisFrom, thisTo),
        branchesIn(lmFrom,   lmTo),
        branchesIn(lyFrom,   lyTo),
    ]);
    const momIds = [...thisBranches].filter((id) => lmBranches.has(id));
    const yoyIds = [...thisBranches].filter((id) => lyBranches.has(id));

    const [momThis, momLm, yoyThis, yoyLy] = await Promise.all([
        totalsForBranches(thisFrom, thisTo, momIds),
        totalsForBranches(lmFrom,   lmTo,   momIds),
        totalsForBranches(thisFrom, thisTo, yoyIds),
        totalsForBranches(lyFrom,   lyTo,   yoyIds),
    ]);

    /* Like-for-like: same branches in both windows. This is the honest
       company growth figure — 2026-08 reads +34.2% here against +37.6%
       headline, the gap being JMI and N18 opening.
       It still needs the new-showroom guard: with ONE showroom selected
       the "same branches" set collapses to that one branch, so JMI's
       degenerate base comes straight back (+209,401.6%). `basis` says
       which of the two the caller is looking at. */
    const momComparableNew = newBase(momThis, momLm);
    const yoyComparableNew = newBase(yoyThis, yoyLy);

    const comparable = {
        mom: {
            branchCount: momIds.length,
            basis: momComparableNew ? 'new-showroom' : 'ok',
            thisMtd: momThis,
            lmMtd:   momLm,
            growth:  {
                value:  momComparableNew ? null : pctDelta(momThis.value,  momLm.value),
                pieces: momComparableNew ? null : pctDelta(momThis.pieces, momLm.pieces),
                bills:  momComparableNew ? null : pctDelta(momThis.bills,  momLm.bills),
            },
        },
        yoy: {
            branchCount: yoyIds.length,
            basis: yoyComparableNew ? 'new-showroom' : 'ok',
            thisMtd: yoyThis,
            lyMtd:   yoyLy,
            growth:  {
                value:  yoyComparableNew ? null : pctDelta(yoyThis.value,  yoyLy.value),
                pieces: yoyComparableNew ? null : pctDelta(yoyThis.pieces, yoyLy.pieces),
                bills:  yoyComparableNew ? null : pctDelta(yoyThis.bills,  yoyLy.bills),
            },
        },
    };

    return { asOf: asOfStr, rangeMode, cat, thisMtd, lmMtd, lyMtd, growth, comparable };
};

/* ═══════════════════════════════════════════════════════════════════════
   DAY SNAPSHOT — totals + main-category ratio for a single date.
   Used by "Yesterday" + "Today (live)" dashboard cards. When `cat` is
   supplied, scoped to that main_category (used by category pages).
   ═══════════════════════════════════════════════════════════════════════ */
export const daySnapshot = async ({ user, date, cat = null } = {}) => {
    const todayIST = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const day = date || todayIST;
    const { sql: whereSql, params } = buildWhere(user, day, day, cat);

    const [totals, cats] = await Promise.all([
        pool.query(`
            SELECT
                COUNT(*)::int                                  AS pieces,
                COUNT(DISTINCT invno)::int                     AS bills,
                COALESCE(SUM(finalsalepricewithtax), 0)::float AS value,
                CASE WHEN COUNT(DISTINCT invno) > 0
                     THEN COALESCE(SUM(finalsalepricewithtax), 0) / COUNT(DISTINCT invno)
                     ELSE 0 END::float                          AS avg_ticket
              FROM sales.transactions ${whereSql}`, params),
        pool.query(`
            SELECT COALESCE(_main_category, 'others')          AS cat,
                   COUNT(*)::int                                AS pieces,
                   COALESCE(SUM(finalsalepricewithtax), 0)::float AS value
              FROM sales.transactions ${whereSql} GROUP BY 1`, params),
    ]);

    const t = totals.rows[0] || {};
    const grandValue = Number(t.value) || 0;
    const catMap = Object.fromEntries(cats.rows.map((r) => [r.cat, r]));
    const byCategory = CATEGORY_SLUGS.map((slug) => {
        const r = catMap[slug] || {};
        const v = Number(r.value) || 0;
        return {
            slug,
            pieces: Number(r.pieces) || 0,
            value:  v,
            pct:    grandValue > 0 ? Number(((v / grandValue) * 100).toFixed(1)) : 0,
        };
    });

    return {
        date: day,
        totals: {
            pieces:    Number(t.pieces)     || 0,
            bills:     Number(t.bills)      || 0,
            value:     grandValue,
            avgTicket: Number(t.avg_ticket) || 0,
        },
        byCategory,
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   BRANCH × 13-MONTH GRID — each branch's monthly value across last 13
   months, with current-month main-category mix for expansion. Optional
   `cat` scopes both grid + mix to a single main_category.
   ═══════════════════════════════════════════════════════════════════════ */
export const branchTrendGrid = async ({ user, monthsBack = 12, from, to, cat = null } = {}) => {
    /* Compute month list ending at the latest data month (today's month). */
    const todayIST = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const [ty, tm] = todayIST.split('-').map(Number);

    /* Build month list newest-first (index 0 = current month, ..., index 12 = oldest). */
    const months = [];
    for (let i = 0; i <= monthsBack; i++) {
        let mm = tm - i, yy = ty;
        while (mm <= 0) { mm += 12; yy -= 1; }
        months.push(`${yy}-${String(mm).padStart(2,'0')}`);
    }
    /* SQL window still needs from→to spanning the full range. */
    const earliestMonth = months[months.length - 1];
    const [eY, eM]      = earliestMonth.split('-').map(Number);
    const gridFrom      = `${eY}-${String(eM).padStart(2,'0')}-01`;
    const gridTo        = todayIST;

    /* Per-branch × per-month aggregation across the 13-month window. */
    const bs = branchScope(user, 3);
    const params = [gridFrom, gridTo, ...bs.params];
    let branchScopeSql = bs.sql;

    /* Optional main-category filter (used by category pages). */
    const catSlug = cat ? BUCKET_TO_SLUG[cat] : null;
    let catClause = '';
    if (cat && catSlug) {
        catClause = ` AND ss._main_category = $${params.length + 1}`;
        params.push(catSlug);
    } else if (cat && !catSlug) {
        /* Unknown cat — return empty result. */
        return { months, rows: [], monthlyTotals: months.map((m) => ({ month: m, value: 0, pieces: 0, bills: 0 })),
                 grandTotal: { value: 0, pieces: 0, bills: 0 }, range: { from: gridFrom, to: gridTo } };
    }

    const [gridRes, gridCatRes] = await Promise.all([
        pool.query(`
        SELECT
            ss._branch_id                                       AS branch_id,
            COALESCE(b.code, ss.code, '—')                      AS code,
            COALESCE(b.name, '')                                AS name,
            to_char(date_trunc('month', ss.sale_date), 'YYYY-MM') AS month,
            COUNT(*)::int                                       AS pieces,
            COUNT(DISTINCT ss.invno)::int                       AS bills,
            COALESCE(SUM(ss.finalsalepricewithtax), 0)::float   AS value
          FROM sales.transactions ss
     LEFT JOIN branches b ON b.id = ss._branch_id
         WHERE ss.sale_date >= $1::date AND ss.sale_date <= $2::date
         ${branchScopeSql}
         ${catClause}
         GROUP BY ss._branch_id, b.code, ss.code, b.name, 4
    `, params),
        /* Per-branch × month × main-category — powers Monthly Trend showroom expand. */
        pool.query(`
        SELECT
            ss._branch_id                                       AS branch_id,
            to_char(date_trunc('month', ss.sale_date), 'YYYY-MM') AS month,
            COALESCE(ss._main_category, 'others')               AS cat,
            COUNT(*)::int                                       AS pieces,
            COALESCE(SUM(ss.finalsalepricewithtax), 0)::float   AS value
          FROM sales.transactions ss
         WHERE ss.sale_date >= $1::date AND ss.sale_date <= $2::date
         ${branchScopeSql}
         ${catClause}
         GROUP BY 1, 2, 3
    `, params),
    ]);

    /* Per-branch × main-category split for the user-selected (or current-MTD) range.
     * When `cat` is set, this collapses to one slug — still useful for showing 100%. */
    const [rFrom, rTo] = [from || gridFrom, to || gridTo];
    const bs2          = branchScope(user, 3);
    const catParams    = [rFrom, rTo, ...bs2.params];
    let catScopeSuffix = '';
    if (cat && catSlug) {
        catScopeSuffix = ` AND ss._main_category = $${catParams.length + 1}`;
        catParams.push(catSlug);
    }
    const catRes = await pool.query(`
        SELECT
            ss._branch_id                                       AS branch_id,
            COALESCE(ss._main_category, 'others')               AS cat,
            COALESCE(SUM(ss.finalsalepricewithtax), 0)::float   AS value,
            COUNT(*)::int                                       AS pieces
          FROM sales.transactions ss
         WHERE ss.sale_date >= $1::date AND ss.sale_date <= $2::date
         ${bs2.sql}
         ${catScopeSuffix}
         GROUP BY ss._branch_id, 2
    `, catParams);

    /* Pivot rows: branchId → { name, monthly[], byCategory[], total } */
    const byBranch = new Map();
    for (const r of gridRes.rows) {
        const key = `${r.branch_id ?? 0}::${r.code}`;
        if (!byBranch.has(key)) {
            byBranch.set(key, {
                branchId: r.branch_id || null,
                code:     r.code,
                name:     r.name,
                monthly:  {},
                total:    { value: 0, pieces: 0, bills: 0 },
                byCategory: [],
            });
        }
        const row = byBranch.get(key);
        row.monthly[r.month] = {
            value:  Number(r.value)  || 0,
            pieces: Number(r.pieces) || 0,
            bills:  Number(r.bills)  || 0,
        };
        row.total.value  += Number(r.value)  || 0;
        row.total.pieces += Number(r.pieces) || 0;
        row.total.bills  += Number(r.bills)  || 0;
    }

    /* Inject byCategory (selected range) using the same _branch_id key. */
    const catByBranch = new Map();   // _branch_id (or 0) → cat → value
    for (const r of catRes.rows) {
        const k = r.branch_id ?? 0;
        if (!catByBranch.has(k)) catByBranch.set(k, {});
        catByBranch.get(k)[r.cat] = { value: Number(r.value) || 0, pieces: Number(r.pieces) || 0 };
    }

    /* Pivot branch × month × category for Monthly Trend expand. */
    const catByBranchMonth = new Map(); // branch_id → month → cat → { value, pieces }
    for (const r of gridCatRes.rows) {
        const k = r.branch_id ?? 0;
        if (!catByBranchMonth.has(k)) catByBranchMonth.set(k, new Map());
        const byM = catByBranchMonth.get(k);
        if (!byM.has(r.month)) byM.set(r.month, {});
        byM.get(r.month)[r.cat] = {
            value:  Number(r.value)  || 0,
            pieces: Number(r.pieces) || 0,
        };
    }

    const buildByCategory = (m, totalHint = 0) => {
        const total = totalHint > 0
            ? totalHint
            : CATEGORY_SLUGS.reduce((acc, slug) => acc + (m[slug]?.value || 0), 0);
        return CATEGORY_SLUGS.map((slug) => {
            const v = m[slug]?.value || 0;
            const p = m[slug]?.pieces || 0;
            return {
                slug,
                value:  v,
                pieces: p,
                pct:    total > 0 ? Number(((v / total) * 100).toFixed(1)) : 0,
            };
        });
    };

    for (const row of byBranch.values()) {
        const k = row.branchId ?? 0;
        const m = catByBranch.get(k) || {};
        const branchTot = CATEGORY_SLUGS.reduce((acc, slug) => acc + (m[slug]?.value || 0), 0);
        row.byCategory = buildByCategory(m, branchTot);
    }

    /* Sort branches by 13-month total value, build avg ticket. */
    const rows = [...byBranch.values()]
        .map((r) => ({
            ...r,
            monthly: months.map((m) => {
                const base = r.monthly[m] || { value: 0, pieces: 0, bills: 0 };
                const cm = catByBranchMonth.get(r.branchId ?? 0)?.get(m) || {};
                return {
                    month: m,
                    ...base,
                    byCategory: buildByCategory(cm, base.value),
                };
            }),
            total: {
                ...r.total,
                avgTicket: r.total.bills > 0 ? r.total.value / r.total.bills : 0,
            },
        }))
        .filter((r) => r.total.value > 0 || r.total.pieces > 0)
        .sort((a, b) => b.total.value - a.total.value);

    /* Monthly totals across all branches (footer row). */
    const monthlyTotals = months.map((m) => {
        const v = rows.reduce((acc, r) => acc + (r.monthly.find((x) => x.month === m)?.value || 0), 0);
        const p = rows.reduce((acc, r) => acc + (r.monthly.find((x) => x.month === m)?.pieces || 0), 0);
        const b = rows.reduce((acc, r) => acc + (r.monthly.find((x) => x.month === m)?.bills  || 0), 0);
        return { month: m, value: v, pieces: p, bills: b };
    });
    const grandTotal = monthlyTotals.reduce(
        (acc, m) => ({ value: acc.value + m.value, pieces: acc.pieces + m.pieces, bills: acc.bills + m.bills }),
        { value: 0, pieces: 0, bills: 0 },
    );

    return { months, rows, monthlyTotals, grandTotal, range: { from: rFrom, to: rTo } };
};

/* ═══════════════════════════════════════════════════════════════════════
   PAGINATED LISTS — RSO, Branch, Product, Vendor, Transactions
   ═══════════════════════════════════════════════════════════════════════ */

/** Generic paginated list builder. Set includeCategoryMix=true to also
 *  fetch per-row main-category split (extra query, only for visible page).
 *  Set includeCurrentBranch=true to additionally attach each row's most
 *  recent branch (useful for RSO leaderboards). */
const paginatedList = async ({
    user, from, to, cat = null,
    groupExpr, displayName, nameAgg = null,
    page = 1, perPage = 20, q = '', sortBy = 'value',
    searchExprs = [],
    includeCategoryMix = false,
    includeCurrentBranch = false,
    branchCode = null,
    extraWhere = null,           /* raw SQL fragment ANDed into the scan */
} = {}) => {
    const range = dateRangeBounds(from, to);
    const { sql: whereSql, params, nextIdx } = buildWhere(user, range.from, range.to, cat);
    let where = whereSql;
    let idx   = nextIdx;
    const args = [...params];

    if (extraWhere) where += ` AND (${extraWhere})`;

    if (branchCode) {
        where += ` AND UPPER(COALESCE(b.code, ss.code, '')) = $${idx}`;
        args.push(String(branchCode).trim().toUpperCase());
        idx += 1;
    }

    if (q && q.trim() && searchExprs.length) {
        const trimmed = q.trim();
        const conds = searchExprs.map((expr) => `${expr} ILIKE $${idx}`);
        where += ` AND (${conds.join(' OR ')})`;
        args.push(`%${trimmed}%`);
        idx += 1;
    }

    const orderClause = sortBy === 'pieces'
        ? `pieces DESC`
        : sortBy === 'avg_ticket'
            ? `avg_ticket DESC`
            : `value DESC`;

    const offset = Math.max(0, (Number(page) - 1) * Number(perPage));

    const totalRes = await pool.query(
        `SELECT COUNT(DISTINCT ${groupExpr})::int AS total
           FROM sales.transactions ss
      LEFT JOIN branches b ON b.id = ss._branch_id
          ${where}`,
        args,
    );
    const total = totalRes.rows[0]?.total || 0;

    const grandRes = await pool.query(
        `SELECT COALESCE(SUM(ss.finalsalepricewithtax), 0)::float AS grand
           FROM sales.transactions ss
      LEFT JOIN branches b ON b.id = ss._branch_id
          ${where}`,
        args,
    );
    const grand = Number(grandRes.rows[0]?.grand) || 0;

    const rowsRes = await pool.query(
        `SELECT ${groupExpr}                                         AS group_key,
                ${nameAgg || displayName}                            AS name,
                COUNT(*)::int                                        AS pieces,
                COUNT(DISTINCT ss.invno)::int                        AS bills,
                COALESCE(SUM(ss.finalsalepricewithtax), 0)::float    AS value,
                CASE WHEN COUNT(DISTINCT ss.invno) > 0
                     THEN COALESCE(SUM(ss.finalsalepricewithtax), 0) / COUNT(DISTINCT ss.invno)
                     ELSE 0 END::float                                AS avg_ticket,
                COALESCE(SUM(ss.nw), 0)::float                       AS net_weight,
                COALESCE(SUM(ss.dmdwt), 0)::float                    AS dmd_carat,
                COALESCE(SUM(ss.totaldiscount), 0)::float            AS discount
           FROM sales.transactions ss
      LEFT JOIN branches b ON b.id = ss._branch_id
          ${where}
          GROUP BY ${nameAgg ? groupExpr : `${groupExpr}, ${displayName}`}
          ORDER BY ${orderClause}
          LIMIT $${idx} OFFSET $${idx + 1}`,
        [...args, perPage, offset],
    );

    /* OPTIONAL: per-row most-recent branch (the RSO's "current showroom"). */
    let currentBranchMap = null;
    if (includeCurrentBranch && rowsRes.rows.length > 0) {
        const keys = rowsRes.rows.map((r) => String(r.group_key));
        const cbRes = await pool.query(
            `SELECT DISTINCT ON (${groupExpr})
                    ${groupExpr}                                AS group_key,
                    COALESCE(b.code, ss.code, '—')              AS code,
                    COALESCE(b.name, '')                        AS name,
                    ss.sale_date                                AS last_sale_date
               FROM sales.transactions ss
          LEFT JOIN branches b ON b.id = ss._branch_id
              ${where} AND ${groupExpr} = ANY($${idx}::text[])
              ORDER BY ${groupExpr}, ss.sale_date DESC`,
            [...args, keys],
        );
        currentBranchMap = new Map();
        for (const r of cbRes.rows) {
            currentBranchMap.set(String(r.group_key), {
                code:         r.code,
                name:         r.name,
                lastSaleDate: r.last_sale_date,
            });
        }
    }

    /* OPTIONAL: per-row main-category mix.  One extra query that buckets
     * by the same groupExpr × _main_category, restricted to the visible
     * page's group keys.  Skipped when caller doesn't ask for it (cheap
     * default). */
    let categoryMix = null;
    if (includeCategoryMix && rowsRes.rows.length > 0) {
        const keys = rowsRes.rows.map((r) => String(r.group_key));
        const mixRes = await pool.query(
            `SELECT ${groupExpr}                                AS group_key,
                    COALESCE(ss._main_category, 'others')       AS cat,
                    COALESCE(SUM(ss.finalsalepricewithtax), 0)::float AS value,
                    COUNT(*)::int                                AS pieces
               FROM sales.transactions ss
          LEFT JOIN branches b ON b.id = ss._branch_id
              ${where} AND ${groupExpr} = ANY($${idx}::text[])
              GROUP BY 1, 2`,
            [...args, keys],
        );
        categoryMix = new Map();
        for (const r of mixRes.rows) {
            const k = String(r.group_key);
            if (!categoryMix.has(k)) categoryMix.set(k, {});
            categoryMix.get(k)[r.cat] = {
                value:  Number(r.value)  || 0,
                pieces: Number(r.pieces) || 0,
            };
        }
    }

    return {
        range,
        page: Number(page),
        perPage: Number(perPage),
        total,
        pages: Math.max(1, Math.ceil(total / Number(perPage))),
        sortBy,
        grandValue: grand,
        rows: rowsRes.rows.map((r) => {
            const value = Number(r.value) || 0;
            const key   = String(r.group_key);
            const out = {
                key,
                name:      r.name,
                pieces:    Number(r.pieces) || 0,
                bills:     Number(r.bills)  || 0,
                value,
                pct:       grand > 0 ? Number(((value / grand) * 100).toFixed(1)) : 0,
                avgTicket: Number(r.avg_ticket) || 0,
                netWeight: Number(r.net_weight) || 0,
                dmdCarat:  Number(r.dmd_carat)  || 0,
                discount:  Number(r.discount)   || 0,
            };
            if (categoryMix) {
                const m = categoryMix.get(key) || {};
                const rowTotal = CATEGORY_SLUGS.reduce((acc, slug) => acc + (m[slug]?.value || 0), 0);
                out.byCategory = CATEGORY_SLUGS.map((slug) => {
                    const v = m[slug]?.value  || 0;
                    const p = m[slug]?.pieces || 0;
                    return {
                        slug,
                        value:  v,
                        pieces: p,
                        pct:    rowTotal > 0 ? Number(((v / rowTotal) * 100).toFixed(1)) : 0,
                    };
                });
            }
            if (currentBranchMap) {
                out.currentBranch = currentBranchMap.get(key) || null;
            }
            return out;
        }),
    };
};

export const rsoList = async (args = {}) => {
    /* Group by EMP CODE — merges an RSO's name spellings AND showrooms into
       one row (owner rule: RSO performance follows the emp code, they move
       showrooms). Falls back to the raw name when there's no emp code.
       nameAgg = the most common raw spelling; we then split it into a clean
       `name` + separate `emp_code` for display, and `key` ('E:<code>') drives
       the drill-through. See ../utils/rso.js. */
    const res = await paginatedList({
        ...args,
        groupExpr:   `COALESCE('E:' || NULLIF(COALESCE((regexp_match(rsoname, '(\\d+)\\s*$'))[1], (regexp_match(rsoname, '^\\s*(\\d+)'))[1]), ''), NULLIF(TRIM(rsoname), ''), '(UNASSIGNED)')`,
        displayName: `COALESCE(NULLIF(TRIM(rsoname), ''), '(UNASSIGNED)')`,
        nameAgg:     `COALESCE(mode() WITHIN GROUP (ORDER BY NULLIF(TRIM(rsoname), '')), '(UNASSIGNED)')`,
        searchExprs: [`COALESCE(rsoname, '')`],
        /* ADMIN = shared counter login in every showroom — not an RSO */
        extraWhere:  `UPPER(TRIM(COALESCE(rsoname, ''))) <> 'ADMIN'`,
    });
    res.rows = res.rows.map((r) => {
        const m = /^E:(\d+)$/.exec(r.key || '');
        if (!m) return { ...r, emp_code: null };           // no emp code → leave raw name
        return { ...r, name: parseRso(r.name).name || r.name, emp_code: m[1] };
    });
    return res;
};

export const branchList = (args = {}) => paginatedList({
    ...args,
    groupExpr:   `COALESCE(b.code, ss.code, '—')`,
    displayName: `COALESCE(b.code, ss.code, '—') || CASE WHEN b.name IS NOT NULL THEN ' — ' || b.name ELSE '' END`,
    searchExprs: [`COALESCE(b.code, ss.code, '')`, `COALESCE(b.name, '')`],
});

export const productList = (args = {}) => paginatedList({
    ...args,
    groupExpr:   `COALESCE(NULLIF(UPPER(TRIM(cat)), ''), '(UNCLASSIFIED)')`,
    displayName: `COALESCE(NULLIF(UPPER(TRIM(cat)), ''), '(UNCLASSIFIED)')`,
    searchExprs: [`COALESCE(cat, '')`],
});

export const vendorList = (args = {}) => paginatedList({
    ...args,
    groupExpr:   `COALESCE(NULLIF(UPPER(TRIM(vendorname)), ''), '(UNKNOWN)')`,
    displayName: `COALESCE(NULLIF(UPPER(TRIM(vendorname)), ''), '(UNKNOWN)')`,
    searchExprs: [`COALESCE(vendorname, '')`],
});

/* ═══════════════════════════════════════════════════════════════════════
   VENDOR TURN — "Sir's formula" rotation analysis per vendor.
   Combines lifetime sales (sales.transactions) with current snapshot stock
   (inventory.stock_snapshots) to compute:

     received_lifetime   = sold_lifetime + in_stock_now
     sell_through_pct    = sold_lifetime / received_lifetime × 100
     months_rel          = months since first arrival (today − first_grn)
                           where first_grn = min(sale_date − age_in_ho)
                                          ∪ min(snapshot_date − AGE_HO)
     turn_pct_per_month  = sell_through_pct / months_rel        ← sir's metric
     avg_rotation_days   = avg(age_in_ho) on sold pieces        ← truth check
     avg_age_today       = avg(AGE_HO) on currently sitting pieces
     dead_stock_pct      = pieces sitting >= 365d / in_stock × 100
     stuck_pct           = in_stock / received_lifetime × 100

   5-bucket aging breakdown — matches insights.service.js AGE_BUCKETS:
     Normal    [0,   90)   pieces_normal
     Monitor   [90,  180)  pieces_monitor
     Push      [180, 270)  pieces_push
     Clearance [270, 365)  pieces_clearance
     Dead      [365, ∞)    pieces_dead
   These are computed only on currently-in-stock pieces (latest snapshot).

   "from / to" filter narrows ONLY the window-specific value/pieces columns
   (sold_window, value_window) so the user can layer a FY view on top of the
   lifetime turn metric without breaking sir's formula.

   Branch scope: super_admin/admin see ALL vendors; others restricted by
   user.branch_ids on BOTH sides (sales.transactions._branch_id AND
   inventory.stock_snapshots._branch_id).

   KNOWN DESIGN LIMITATIONS (audit 2026-06-12 — owner decision needed,
   intentionally NOT changed here; full catalogue D1-D14 in
   docs/VENDOR_BUY_INDEX_PROPOSAL.md §1.2, live examples verified):
     - ÷ months_rel punishes long relationships: ZAR JEWELS 100% sell-thru
       over 52 mo → turn 1.92 (amber) while a 20-day-old vendor with 12%
       sell-thru gets months_rel=1 → turn 12.35 (green). (D2/D5)
     - first_arrival = single oldest piece, not cohort — one ancient piece
       drags every new shipment's turn down. (D3)
     - verdict red via dead_stock_pct has no minimum-pieces floor: EMERALD
       JEWEL IND sold 5,183/5,184 yet is red because its 1 remaining piece
       is 365+ days old (dead = 100% of 1). (D11)
     - vendor identity is the raw name string: "SHEETAL JEWELLERY HOUSE"
       vs "… LLP", "BANSI JEWELLERS" vs "… PVT.LTD" count as different
       vendors — receipts and scores split. (D13)
     - sold+in_stock ≠ true received (RTV invisible), lifetime sales mix
       with today's snapshot, no category/branch/slab normalisation, no
       recency weighting. (D1/D4/D6-D10/D12/D14)
   ═══════════════════════════════════════════════════════════════════════ */

const VENDOR_TURN_SORTS = {
    turn:         'turn_pct_per_month DESC NULLS LAST, received DESC',
    rotation:     'avg_rotation_days ASC NULLS LAST, received DESC',
    sellthru:     'sell_through_pct DESC NULLS LAST, received DESC',
    received:     'received DESC',
    sold:         'sold_lifetime DESC',
    in_stock:     'in_stock DESC',
    stuck:        'stuck_pct DESC NULLS LAST, in_stock DESC',
    stockvalue:   'stock_value DESC',
    dead:         'dead_stock_pct DESC NULLS LAST, pieces_dead DESC',
    relationship: 'months_rel DESC',
    revenue:      'value_lifetime DESC',
    window:       'value_window DESC',
    /* Weight sorts (2026-08-19). Valid only when a single weight-capable
       category is in scope; otherwise the wt_* columns are NULL and
       NULLS LAST parks every row — vendorTurnList falls back to `turn`
       rather than returning an arbitrary order. */
    wt_turn:      'wt_turn_pct_per_month DESC NULLS LAST, wt_received DESC NULLS LAST',
    wt_sellthru:  'wt_sell_through_pct DESC NULLS LAST, wt_received DESC NULLS LAST',
    wt_received:  'wt_received DESC NULLS LAST',
    wt_in_stock:  'wt_in_stock DESC NULLS LAST',
    wt_stuck:     'wt_stuck_pct DESC NULLS LAST, wt_in_stock DESC NULLS LAST',
    wt_dead:      'wt_dead_pct DESC NULLS LAST, wt_dead DESC NULLS LAST',
};

/* Sorts that only make sense when weight columns are populated. */
const VENDOR_TURN_WEIGHT_SORTS = new Set([
    'wt_turn', 'wt_sellthru', 'wt_received', 'wt_in_stock', 'wt_stuck', 'wt_dead',
]);

/* Allowed verdict values — server-side validation, anything else is dropped. */
const VENDOR_TURN_VERDICTS = new Set(['green', 'amber', 'red']);

/* Allowed main-category slugs — must match CATEGORY_SLUGS exactly. */
const VENDOR_TURN_MAIN_CATEGORIES = new Set(CATEGORY_SLUGS);

/* ─── Weight basis (added 2026-08-19, owner request) ─────────────────────
   Sir wants vendor turn read in the unit the trade actually buys in:
   Net Weight (grams) for gold-plain and PJWS, Carat for diamond. The
   piece metrics stay — the weight ones ride alongside them.

   THREE rules that must not be broken:

   1. GRAMS AND CARATS NEVER SUM. The weight expression is per-row
      category-aware, so SUM() across a mixed selection would add grams to
      carats and produce a meaningless number. Weight columns are therefore
      emitted ONLY when exactly one weight-capable category is in scope
      (weightScopeFor() below); otherwise every wt* field returns null and
      the UI falls back to pieces.

   2. NO `SIGN(qty)` MULTIPLIER. `nw` / `dmdwt` on sales.transactions
      ALREADY carry the refund sign — verified 2026-08-19 against live
      data: COUNT(qty<0) == COUNT(nw<0) exactly in all four categories
      (diamond 594/594, gold-plain 1973/1973, pjws 340/340, others 12/12)
      and COUNT(qty<0 AND nw>0) = 0. Multiplying by SIGN(qty) flips refunds
      positive and inflates gold-plain +5.5%, pjws +7.3%, diamond +8.6%.
      Plain SUM, exactly like the money columns below.
      (The retired Vendor Turn 2 service shipped this exact bug in its
      monthly-trend query — SUM(t.nw * SIGN(t.qty)). Do not reintroduce it.)

   3. 'others' IS EXCLUDED. inventory.stock_snapshots has never held a
      single 'others' row (0 rows on every date since 2026-05-18) against
      4,702 sales rows, so its weight denominator would be sold-alone and
      every 'others' vendor would read 100% sell-through. Owner decision
      2026-08-19: hide 'others' from weight mode rather than ship a number
      that is structurally 100%.

   Column names differ per side and are NOT symmetrical:
     sales.transactions      nw, dmdwt          numeric, unquoted
     inventory.stock_snapshots  "NW", "Carat"   TEXT, quoted mixed-case
   There is no "DMDWT" column on stock — carat lives in "Carat".
   The stock expression must stay UNALIASED: the vendor-turn stock CTE
   selects straight `FROM inventory.stock_snapshots` with no alias, so the
   `ss._main_category` form used in insights.service.js:394 will not
   compile here. */
const VENDOR_TURN_BASES = new Set(['pieces', 'weight']);

/* Categories that have usable weight data on BOTH sides. 'others' fails
   rule 3 above. */
const WEIGHT_CAPABLE_CATEGORIES = new Set(['gold-plain', 'diamond-jewellery', 'pjws']);

/** Resolve the single weight-capable category in scope, or null.
 *  Returns { slug, unit, label } so callers can label the column. */
const weightScopeFor = (mains) => {
    const valid = Array.isArray(mains)
        ? mains.filter((s) => VENDOR_TURN_MAIN_CATEGORIES.has(s))
        : [];
    if (valid.length !== 1) return null;
    const slug = valid[0];
    if (!WEIGHT_CAPABLE_CATEGORIES.has(slug)) return null;
    return { slug, unit: unitFor(slug), label: slug === 'diamond-jewellery' ? 'Carat' : 'Net Wt' };
};

/* Weight expressions. Emitted as SQL LITERALS (never bound params) so the
   vendor-turn request path keeps its exact param array — backend/test/
   vendorTurnPagination.test.js asserts [from,to,minPieces] and throws
   "Unexpected SQL" on any extra pool.query. Injection-safe: the only
   variable is a slug already validated against WEIGHT_CAPABLE_CATEGORIES. */
/** Null-preserving Number(). The `Number(x) || 0` idiom used for the piece
 *  fields collapses "no weight data" into a confident 0.00 g — the same
 *  class of mistake that made a missing N18 snapshot look like zero stock.
 *  Weight fields keep null as null. */
const num = (v) => (v == null ? null : Number(v));

const salesWeightExpr = (slug) => (slug === 'diamond-jewellery' ? 'dmdwt' : 'nw');
const stockWeightExpr = (slug) => (slug === 'diamond-jewellery'
    ? `NULLIF(TRIM("Carat"), '')::numeric`
    : `NULLIF(TRIM("NW"), '')::numeric`);

/* Build a category-filter clause that:
 *   - is a no-op when the list is empty or contains all 4 canonical slugs
 *   - matches exact slugs for gold-plain/diamond-jewellery/pjws
 *   - includes NULL rows when 'others' is selected (NULL is "uncategorised
 *     → others" in both sales.transactions and inventory.stock_snapshots)
 *
 * Returns `{ sql, params }` where params get appended to the caller's
 * existing param array; sql starts with " AND ..." (or '' for no-op).
 * `paramIdx` is the 1-based index of the FIRST parameter slot we'll use. */
const buildMainCategoryClause = (mains, column, paramIdx) => {
    const slugs = Array.isArray(mains)
        ? mains.filter((s) => VENDOR_TURN_MAIN_CATEGORIES.has(s))
        : [];
    if (slugs.length === 0 || slugs.length === CATEGORY_SLUGS.length) {
        return { sql: '', params: [] };
    }
    const wantsOthers = slugs.includes('others');
    const exact = slugs.filter((s) => s !== 'others');
    if (wantsOthers && exact.length === 0) {
        /* Only 'others' selected. */
        return {
            sql: ` AND (${column} IS NULL OR ${column} = $${paramIdx})`,
            params: ['others'],
        };
    }
    if (!wantsOthers) {
        /* No NULL inclusion. */
        return {
            sql: ` AND ${column} = ANY($${paramIdx}::text[])`,
            params: [exact],
        };
    }
    /* 'others' + other slugs. */
    return {
        sql: ` AND (${column} IS NULL OR ${column} = ANY($${paramIdx}::text[]))`,
        params: [[...exact, 'others']],
    };
};

export const vendorTurnList = async ({
    user, from, to,
    page = 1, perPage = 25, q = '', sortBy = 'turn',
    minPieces = 50,
    verdicts = [],         /* array of 'green'|'amber'|'red'. empty = all. */
    mainCategories = [],   /* array of canonical slugs. empty/all-4 = no filter. */
    exactVendor = null,    /* exact vendor pin (UPPER/TRIM equality) — used by
                              the breakdown so substring siblings can't shadow. */
    basis = 'pieces',      /* 'pieces' | 'weight'. Weight metrics ride ALONGSIDE
                              the piece ones (they never replace them, and the
                              verdict stays piece-driven — owner decision
                              2026-08-19); `basis` only tells the UI which set
                              to lead with. Weight columns resolve to null
                              unless a single weight-capable category is in
                              scope — see weightScopeFor(). */
} = {}) => {
    const range = dateRangeBounds(from, to);

    /* Requested basis, validated. An unknown value degrades to pieces. */
    const basisN = VENDOR_TURN_BASES.has(basis) ? basis : 'pieces';

    /* Grams and carats must never be summed together, so weight columns
       exist only when exactly one weight-capable category is selected.
       null here → every wt* aggregate below is emitted as NULL and the
       response reports weightAvailable:false. */
    const wScope = weightScopeFor(mainCategories);
    const wSales = wScope ? salesWeightExpr(wScope.slug) : null;
    const wStock = wScope ? stockWeightExpr(wScope.slug) : null;

    /* Branch scope is applied independently to sales and stock CTEs so a
     * non-admin sees only vendors with stock or sales in their own branch.
     * Both tables happen to use `_branch_id` (int) so the same helper works. */
    const salesBs = branchScope(user, 3); /* $1=from, $2=to, then scope */
    const stockBs = branchScope(user, 3 + salesBs.params.length);

    /* The CTE — fixed prefix params: [from, to, ...salesScope, ...stockScope,
     * ...salesCatParams, ...stockCatParams]. The sales + stock category
     * filters use the SAME slug set but live in different tables, so we bind
     * the array twice (once per CTE) to keep the param indices linear. */
    let cteParams = [range.from, range.to, ...salesBs.params, ...stockBs.params];

    /* Sales-side category clause. */
    const salesCat = buildMainCategoryClause(
        mainCategories,
        '_main_category',
        cteParams.length + 1,
    );
    cteParams = [...cteParams, ...salesCat.params];

    /* Stock-side category clause — same column name, different table. */
    const stockCat = buildMainCategoryClause(
        mainCategories,
        '_main_category',
        cteParams.length + 1,
    );
    cteParams = [...cteParams, ...stockCat.params];

    let nextIdx = cteParams.length + 1;

    /* Normalised echo: empty array (= no filter) when caller passed all-4. */
    const normalisedMains = (() => {
        const valid = Array.isArray(mainCategories)
            ? mainCategories.filter((s) => VENDOR_TURN_MAIN_CATEGORIES.has(s))
            : [];
        return (valid.length === 0 || valid.length === CATEGORY_SLUGS.length)
            ? []
            : valid;
    })();

    const baseCte = `
        WITH sold AS (
            SELECT
                UPPER(TRIM(vendorname))                          AS vendor,
                /* SUM(qty) instead of COUNT(*) — returns (qty = -1) net
                   out against original sales automatically, giving the
                   true number of pieces NET sold. No qty>0 filter so
                   every row contributes. */
                COALESCE(SUM(qty), 0)::int                       AS pieces_sold_lifetime,
                COALESCE(SUM(qty)
                         FILTER (WHERE sale_date >= $1::date AND sale_date <= $2::date), 0)::int
                                                                 AS pieces_sold_window,
                /* Money also nets returns out automatically because
                   refund rows carry negative finalsalepricewithtax. */
                COALESCE(SUM(finalsalepricewithtax)
                         FILTER (WHERE sale_date >= $1::date AND sale_date <= $2::date), 0)::float
                                                                 AS value_window,
                COALESCE(SUM(finalsalepricewithtax), 0)::float   AS value_lifetime,
                /* Weight sold — same plain-SUM treatment as the money
                   columns above, for the same reason: nw/dmdwt already
                   carry the refund sign, so returns net out on their own.
                   NEVER multiply by SIGN(qty) (see VENDOR_TURN_BASES). */
                ${wSales
                    ? `COALESCE(SUM(${wSales}), 0)::float          AS wt_sold_lifetime,
                COALESCE(SUM(${wSales})
                         FILTER (WHERE sale_date >= $1::date AND sale_date <= $2::date), 0)::float
                                                                 AS wt_sold_window,`
                    : `NULL::float                                AS wt_sold_lifetime,
                NULL::float                                      AS wt_sold_window,`}
                /* Rotation AVG: only positive-qty rows with non-negative
                   age_in_ho. Returns (qty<0) and physically-impossible
                   negative ages are excluded — but NO upper cap, so
                   genuine multi-year-old sales count fully no matter how
                   far in the future the system is queried (2030, 3030,
                   doesn't matter). User decision 2026-05-26.
                   FIX 2026-06-12: NULL preserved (was COALESCE→0) — 0 is a
                   REAL measurement (same-day sales, e.g. bullion) and was
                   being conflated with "no age data", which both broke the
                   green verdict for genuinely-fast vendors and defeated the
                   NULLS LAST in the rotation sort. */
                ROUND(AVG(age_in_ho)
                      FILTER (WHERE qty > 0 AND age_in_ho >= 0))::int
                                                                 AS avg_rotation_days,
                /* First arrival (sales side): MIN(sale_date - age_in_ho).
                   Filter:
                     - qty > 0     → ignore customer returns so refund
                                     rows don't pull arrival forward.
                     - age_in_ho >= 0 → physically impossible to sell a
                                        piece before it arrived. Negative
                                        age means corrupt source data;
                                        such a row would yank arrival INTO
                                        THE FUTURE (sale_date - negative
                                        = later). Excluded for safety.
                   No upper cap — 8-year-old rows, 80-year-old rows,
                   anything goes. The data is the data. */
                MIN(sale_date - (age_in_ho || ' days')::interval)
                    FILTER (WHERE qty > 0 AND age_in_ho >= 0)::date
                                                                 AS first_arrival_sold
              FROM sales.transactions
             WHERE vendorname IS NOT NULL AND TRIM(vendorname) <> ''
               ${salesBs.sql}
               ${salesCat.sql}
             GROUP BY 1
        ),
        stock AS (
            SELECT
                UPPER(TRIM("VENDERNAME"))                                          AS vendor,
                /* SUM(QTY) instead of COUNT(*) so bundle/set rows where
                   QTY > 1 (a single ticket holding multiple pieces) are
                   counted correctly. At this client every QTY in current
                   snapshot = 1, so SUM == COUNT — but the change future-proofs
                   the metric and stays consistent with sales-side SUM(qty).
                   "QTY" is text in the source so we cast defensively; the
                   numeric-regex guard in WHERE protects against non-numeric
                   junk (none found 2026-05-26). */
                COALESCE(SUM(NULLIF("QTY", '')::numeric), 0)::int                  AS pieces_in_stock,
                COALESCE(SUM(NULLIF("Stock_Value", '')::numeric), 0)::float        AS stock_value,
                COALESCE(ROUND(AVG(NULLIF("AGE_HO", '')::int)), 0)::int            AS avg_age_today,
                /* 5-bucket aging — matches insights.service.js AGE_BUCKETS exactly. */
                COUNT(*) FILTER (WHERE NULLIF("AGE_HO", '')::int <  90)::int       AS pieces_normal,
                COUNT(*) FILTER (WHERE NULLIF("AGE_HO", '')::int >= 90
                                   AND NULLIF("AGE_HO", '')::int <  180)::int      AS pieces_monitor,
                COUNT(*) FILTER (WHERE NULLIF("AGE_HO", '')::int >= 180
                                   AND NULLIF("AGE_HO", '')::int <  270)::int      AS pieces_push,
                COUNT(*) FILTER (WHERE NULLIF("AGE_HO", '')::int >= 270
                                   AND NULLIF("AGE_HO", '')::int <  365)::int      AS pieces_clearance,
                COUNT(*) FILTER (WHERE NULLIF("AGE_HO", '')::int >= 365)::int      AS pieces_dead,
                /* Weight in stock + its own 5-bucket aging split. Both are
                   needed together: a weight sell-through sitting next to a
                   PIECE dead% would be internally inconsistent and
                   impossible to explain. Text columns on this side, so the
                   same NULLIF/TRIM guard the "QTY" and "Stock_Value" casts
                   above already use. Verified 2026-08-19 across all
                   2,272,083 rows: "NW" and "Carat" have zero blanks, zero
                   non-numeric junk, zero negatives. */
                ${wStock
                    ? `COALESCE(SUM(${wStock}), 0)::float                              AS wt_in_stock,
                COALESCE(SUM(${wStock}) FILTER (WHERE NULLIF("AGE_HO", '')::int <  90), 0)::float
                                                                                   AS wt_normal,
                COALESCE(SUM(${wStock}) FILTER (WHERE NULLIF("AGE_HO", '')::int >= 90
                                   AND NULLIF("AGE_HO", '')::int <  180), 0)::float AS wt_monitor,
                COALESCE(SUM(${wStock}) FILTER (WHERE NULLIF("AGE_HO", '')::int >= 180
                                   AND NULLIF("AGE_HO", '')::int <  270), 0)::float AS wt_push,
                COALESCE(SUM(${wStock}) FILTER (WHERE NULLIF("AGE_HO", '')::int >= 270
                                   AND NULLIF("AGE_HO", '')::int <  365), 0)::float AS wt_clearance,
                COALESCE(SUM(${wStock}) FILTER (WHERE NULLIF("AGE_HO", '')::int >= 365), 0)::float
                                                                                   AS wt_dead,`
                    : `NULL::float AS wt_in_stock,
                NULL::float AS wt_normal,
                NULL::float AS wt_monitor,
                NULL::float AS wt_push,
                NULL::float AS wt_clearance,
                NULL::float AS wt_dead,`}
                /* First arrival (stock side): MIN(snapshot_date - AGE_HO).
                   No upper cap — any age, any year. The numeric-regex
                   guard in WHERE ("AGE_HO" ~ '^[0-9]+$') already rejects
                   junk values, so we trust whatever positive integer
                   comes through. User decision 2026-05-26. */
                MIN(snapshot_date - (NULLIF("AGE_HO", '')::int || ' days')::interval)::date
                                                                                   AS first_arrival_stock
              FROM inventory.stock_snapshots
             WHERE snapshot_date = (SELECT MAX(snapshot_date) FROM inventory.stock_snapshots)
               AND "VENDERNAME" IS NOT NULL AND TRIM("VENDERNAME") <> ''
               AND "AGE_HO" ~ '^[0-9]+$'
               AND ("QTY" IS NULL OR "QTY" ~ '^[0-9]+(\.[0-9]+)?$')
               ${stockBs.sql}
               ${stockCat.sql}
             GROUP BY 1
        ),
        combined AS (
            SELECT
                COALESCE(s.vendor, k.vendor)                                       AS vendor,
                COALESCE(s.pieces_sold_lifetime, 0)                                AS sold_lifetime,
                COALESCE(s.pieces_sold_window, 0)                                  AS sold_window,
                COALESCE(s.value_lifetime, 0)                                      AS value_lifetime,
                COALESCE(s.value_window, 0)                                        AS value_window,
                /* No COALESCE — NULL means "no sold piece carried usable age
                   data"; 0 means "sells same-day". See FIX 2026-06-12 above. */
                s.avg_rotation_days                                                AS avg_rotation_days,
                COALESCE(k.pieces_in_stock, 0)                                     AS in_stock,
                COALESCE(k.stock_value, 0)                                         AS stock_value,
                COALESCE(k.avg_age_today, 0)                                       AS avg_age_today,
                COALESCE(k.pieces_normal, 0)                                       AS pieces_normal,
                COALESCE(k.pieces_monitor, 0)                                      AS pieces_monitor,
                COALESCE(k.pieces_push, 0)                                         AS pieces_push,
                COALESCE(k.pieces_clearance, 0)                                    AS pieces_clearance,
                COALESCE(k.pieces_dead, 0)                                         AS pieces_dead,
                /* Weight columns through the FULL OUTER JOIN. COALESCE to 0
                   only when weight is in scope — when it is not, these are
                   NULL end-to-end so the API can report weightAvailable:
                   false rather than a fake zero. */
                ${wSales ? 'COALESCE(s.wt_sold_lifetime, 0)' : 'NULL::float'}       AS wt_sold_lifetime,
                ${wSales ? 'COALESCE(s.wt_sold_window,   0)' : 'NULL::float'}       AS wt_sold_window,
                ${wStock ? 'COALESCE(k.wt_in_stock,      0)' : 'NULL::float'}       AS wt_in_stock,
                ${wStock ? 'COALESCE(k.wt_normal,        0)' : 'NULL::float'}       AS wt_normal,
                ${wStock ? 'COALESCE(k.wt_monitor,       0)' : 'NULL::float'}       AS wt_monitor,
                ${wStock ? 'COALESCE(k.wt_push,          0)' : 'NULL::float'}       AS wt_push,
                ${wStock ? 'COALESCE(k.wt_clearance,     0)' : 'NULL::float'}       AS wt_clearance,
                ${wStock ? 'COALESCE(k.wt_dead,          0)' : 'NULL::float'}       AS wt_dead,
                /* FIX 2026-06-12: NULLIF strips the 2099-12-31 placeholder so
                   a vendor with NO usable age data on either side returns
                   first_arrival = NULL (UI shows "—") instead of leaking a
                   future date. months_rel still resolves to 1 because
                   GREATEST() ignores NULL args in PostgreSQL. */
                NULLIF(
                    LEAST(COALESCE(s.first_arrival_sold,  DATE '2099-12-31'),
                          COALESCE(k.first_arrival_stock, DATE '2099-12-31')),
                    DATE '2099-12-31')                                             AS first_arrival
              FROM sold s
              FULL OUTER JOIN stock k USING (vendor)
        ),
        rated AS (
            SELECT
                vendor,
                (sold_lifetime + in_stock)                                         AS received,
                sold_lifetime,
                sold_window,
                in_stock,
                value_lifetime,
                value_window,
                stock_value,
                avg_rotation_days,
                avg_age_today,
                pieces_normal,
                pieces_monitor,
                pieces_push,
                pieces_clearance,
                pieces_dead,
                first_arrival,
                GREATEST(1, ROUND((CURRENT_DATE - first_arrival) / 30.0)::int)     AS months_rel,
                /* FIX 2026-06-12: ratio numerator/denominator clamp sold at 0.
                   A net-negative vendor (returns > sales) previously produced
                   -1/-1 = +100% sell-through — mathematically absurd. Normal
                   vendors (sold >= 0) are bit-identical to the old formula. */
                COALESCE(ROUND(
                    (GREATEST(sold_lifetime, 0)::numeric
                     / NULLIF(GREATEST(sold_lifetime, 0) + in_stock, 0)) * 100,
                    1), 0)::float                                                  AS sell_through_pct,
                COALESCE(ROUND(
                    ((GREATEST(sold_lifetime, 0)::numeric
                      / NULLIF(GREATEST(sold_lifetime, 0) + in_stock, 0)) * 100)
                    / NULLIF(GREATEST(1, ROUND((CURRENT_DATE - first_arrival) / 30.0)::int), 0)::numeric,
                    2), 0)::float                                                  AS turn_pct_per_month,
                COALESCE(ROUND(
                    (in_stock::numeric
                     / NULLIF(GREATEST(sold_lifetime, 0) + in_stock, 0)) * 100,
                    1), 0)::float                                                  AS stuck_pct,
                /* Dead = sitting >= 365 days, aligned with Stock Overview. */
                COALESCE(ROUND(
                    (pieces_dead::numeric / NULLIF(in_stock, 0)) * 100,
                    1), 0)::float                                                  AS dead_stock_pct,
                /* ── Weight twins ───────────────────────────────────────
                   Identical shape to the piece ratios above, including the
                   GREATEST(x,0) clamp (defensive — verified 2026-08-19 that
                   no vendor is net-negative by weight in any category).
                   months_rel is shared: relationship length is a property of
                   the vendor, not of the unit we measure them in.
                   These are ADDITIONAL columns — the verdict CASE below
                   deliberately still reads the piece ratios (owner decision
                   2026-08-19), because the green/amber/red thresholds were
                   calibrated on piece sell-through. PJWS in particular
                   reads ~65% lower by weight (sold 18.7 g/pc vs sitting
                   30.8 g/pc — a mix effect, not vendor performance), so
                   driving the verdict off weight would mislabel vendors. */
                wt_sold_lifetime,
                wt_sold_window,
                wt_in_stock,
                wt_normal,
                wt_monitor,
                wt_push,
                wt_clearance,
                wt_dead,
                (GREATEST(wt_sold_lifetime, 0) + wt_in_stock)                      AS wt_received,
                /* Both sides cast to numeric before dividing. The piece
                   twins get away without it because their columns are int
                   (int::numeric / int → numeric); the weight columns are
                   double precision, and numeric / double → double, for
                   which ROUND(value, scale) does not exist in PostgreSQL. */
                ROUND(
                    (GREATEST(wt_sold_lifetime, 0)::numeric
                     / NULLIF((GREATEST(wt_sold_lifetime, 0) + wt_in_stock)::numeric, 0)) * 100,
                    1)::float                                                      AS wt_sell_through_pct,
                ROUND(
                    ((GREATEST(wt_sold_lifetime, 0)::numeric
                      / NULLIF((GREATEST(wt_sold_lifetime, 0) + wt_in_stock)::numeric, 0)) * 100)
                    / NULLIF(GREATEST(1, ROUND((CURRENT_DATE - first_arrival) / 30.0)::int), 0)::numeric,
                    2)::float                                                      AS wt_turn_pct_per_month,
                ROUND(
                    (wt_in_stock::numeric
                     / NULLIF((GREATEST(wt_sold_lifetime, 0) + wt_in_stock)::numeric, 0)) * 100,
                    1)::float                                                      AS wt_stuck_pct,
                ROUND(
                    (wt_dead::numeric / NULLIF(wt_in_stock::numeric, 0)) * 100,
                    1)::float                                                      AS wt_dead_pct
              FROM combined
              WHERE vendor IS NOT NULL AND vendor <> '' AND vendor <> '(UNKNOWN)'
        ),
        /* Verdict derived inline so we can both filter on it AND return
           it per-row — single source of truth, matches frontend exactly. */
        labelled AS (
            SELECT *,
                CASE
                    /* FIX 2026-06-12: lower bound 1 → 0. The old "BETWEEN 1
                       AND 90" existed only to exclude the COALESCE'd 0 of
                       no-data vendors; now no-data is NULL (fails BETWEEN
                       automatically) and a MEASURED 0 = same-day seller —
                       the fastest possible rotation — qualifies as green.
                       FIX 2026-06-12b: a SOLD-OUT vendor (sell-through ≥99.5%,
                       nothing sitting) whose sale rows simply lack age data
                       (rotation NULL = unmeasurable, not slow) must not be
                       denied green by the rotation clause — e.g. BFC GOLD:
                       261/261 sold, turn 12.5%/mo, stuck at amber. */
                    WHEN turn_pct_per_month >= 3
                         AND (avg_rotation_days BETWEEN 0 AND 90
                              OR (avg_rotation_days IS NULL
                                  AND sell_through_pct >= 99.5)) THEN 'green'
                    WHEN turn_pct_per_month < 1.5
                         OR avg_rotation_days > 270
                         OR dead_stock_pct >= 25                THEN 'red'
                    ELSE 'amber'
                END AS verdict
              FROM rated
        )`;

    /* Exact vendor pin — used by vendorTurnBreakdown. FIX 2026-06-12: the
       breakdown used q (ILIKE %name%) + perPage 1, so a vendor whose name is
       a substring of another's (e.g. "SHEETAL JEWELLERY HOUSE" ⊂ "SHEETAL
       JEWELLERY HOUSE LLP") could be shadowed by the higher-ranked sibling
       and falsely report "No activity". Equality can't be shadowed. */
    const exactV = exactVendor && String(exactVendor).trim()
        ? String(exactVendor).trim().toUpperCase()
        : null;

    /* Search (vendor name ILIKE) + min-pieces filter + verdict filter. */
    const filterParams = [];
    let filterSql = '';
    if (exactV) {
        filterSql += ` AND vendor = $${nextIdx}`;
        filterParams.push(exactV);
        nextIdx += 1;
    }
    if (q && q.trim()) {
        filterSql += ` AND vendor ILIKE $${nextIdx}`;
        filterParams.push(`%${q.trim().toUpperCase()}%`);
        nextIdx += 1;
    }
    const minP = Math.max(0, Number(minPieces) || 0);
    filterSql += ` AND received >= $${nextIdx}`;
    filterParams.push(minP);
    nextIdx += 1;
    /* Verdict filter — only applied if 1 or 2 verdicts selected (all 3 = no filter). */
    const verdictList = Array.isArray(verdicts)
        ? verdicts.filter((v) => VENDOR_TURN_VERDICTS.has(v))
        : [];
    if (verdictList.length > 0 && verdictList.length < 3) {
        filterSql += ` AND verdict = ANY($${nextIdx}::text[])`;
        filterParams.push(verdictList);
        nextIdx += 1;
    }

    /* A weight sort against NULL weight columns would order rows
       arbitrarily, so it degrades to the piece-turn sort instead. */
    const sortRequested = VENDOR_TURN_SORTS[sortBy] ? sortBy : 'turn';
    const sortEffective = (VENDOR_TURN_WEIGHT_SORTS.has(sortRequested) && !wScope)
        ? 'turn'
        : sortRequested;
    const orderClause = VENDOR_TURN_SORTS[sortEffective];

    /* Total + summary in a single round-trip. */
    const countSummarySql = `
        ${baseCte}
        SELECT
            COUNT(*)::int                                                AS vendor_count,
            COALESCE(SUM(received), 0)::int                              AS total_received,
            COALESCE(SUM(sold_lifetime), 0)::int                         AS total_sold,
            COALESCE(SUM(in_stock), 0)::int                              AS total_in_stock,
            COALESCE(SUM(stock_value), 0)::float                         AS total_stock_value,
            COALESCE(SUM(value_lifetime), 0)::float                      AS total_revenue,
            COALESCE(SUM(value_window), 0)::float                        AS window_revenue,
            COALESCE(SUM(pieces_normal), 0)::int                         AS total_normal,
            COALESCE(SUM(pieces_monitor), 0)::int                        AS total_monitor,
            COALESCE(SUM(pieces_push), 0)::int                           AS total_push,
            COALESCE(SUM(pieces_clearance), 0)::int                      AS total_clearance,
            COALESCE(SUM(pieces_dead), 0)::int                           AS total_dead,
            COALESCE(ROUND(AVG(turn_pct_per_month::numeric)
                     FILTER (WHERE received >= 100), 2), 0)::float       AS avg_turn,
            COALESCE(ROUND(AVG(avg_rotation_days)
                     FILTER (WHERE sold_lifetime > 0), 0), 0)::int       AS avg_rotation,
            /* Weight totals for the KPI tiles. NULL (not 0) when weight is
               out of scope, so the UI hides the tile instead of showing a
               confident zero — the same "missing must never look like zero"
               rule the N18 incident taught us. The avg_turn floor below
               stays on received (pieces) deliberately: it decides WHICH
               vendors are averaged, and switching it would silently change
               the cohort between the two bases. */
            SUM(wt_sold_lifetime)::float                                 AS total_wt_sold,
            SUM(wt_in_stock)::float                                      AS total_wt_in_stock,
            SUM(wt_received)::float                                      AS total_wt_received,
            SUM(wt_dead)::float                                          AS total_wt_dead,
            ROUND(AVG(wt_turn_pct_per_month::numeric)
                     FILTER (WHERE received >= 100), 2)::float           AS avg_wt_turn,
            /* Use the resolved verdict label (mutually exclusive by CASE
               precedence) so the three counts always sum to total — no
               negative amber when the underlying thresholds overlap. */
            COUNT(*) FILTER (WHERE verdict = 'green')::int               AS count_green,
            COUNT(*) FILTER (WHERE verdict = 'amber')::int               AS count_amber,
            COUNT(*) FILTER (WHERE verdict = 'red')::int                 AS count_red
          FROM labelled
         WHERE 1=1 ${filterSql}
    `;
    const sumRes = await pool.query(countSummarySql, [...cteParams, ...filterParams]);
    const summary = sumRes.rows[0] || {};

    /* Rows for the visible page — same labelled view so verdict filter applies
       and each row already carries its verdict tag. */
    const offset = Math.max(0, (Number(page) - 1) * Number(perPage));
    const rowsSql = `
        ${baseCte}
        SELECT *
          FROM labelled
         WHERE 1=1 ${filterSql}
         ORDER BY ${orderClause}
         LIMIT $${nextIdx} OFFSET $${nextIdx + 1}
    `;
    const rowsRes = await pool.query(
        rowsSql,
        [...cteParams, ...filterParams, perPage, offset],
    );

    const total = Number(summary.vendor_count) || 0;
    return {
        range,
        page:     Number(page),
        perPage:  Number(perPage),
        total,
        pages:    Math.max(1, Math.ceil(total / Number(perPage))),
        sortBy: sortEffective,
        /* Echoed so the UI can tell "you asked for a weight sort but weight
           is not in scope" apart from "you asked for turn". */
        sortRequested,
        minPieces: minP,
        verdicts: verdictList,
        mainCategories: normalisedMains,
        /* ── Weight basis echo ──────────────────────────────────────────
           basis            what the caller asked to lead with
           weightAvailable  whether wt* fields carry real numbers
           weightUnit       'g' | 'ct'  — never mix the two
           weightCategory   the single slug the weight numbers belong to
           weightNote       why weight is unavailable, when it is. */
        basis: basisN,
        weightAvailable: !!wScope,
        weightUnit:      wScope ? wScope.unit  : null,
        weightLabel:     wScope ? wScope.label : null,
        weightCategory:  wScope ? wScope.slug  : null,
        weightNote: wScope ? null : (
            normalisedMains.length === 1 && normalisedMains[0] === 'others'
                ? 'Weight view is not available for Others — stock has never carried an Others row, so sell-through would read 100% for every vendor.'
                : 'Weight view needs exactly one category (Gold Plain, Diamond, or PJWS). Grams and carats cannot be added together.'
        ),
        weightCapableCategories: [...WEIGHT_CAPABLE_CATEGORIES],
        summary: {
            vendorCount:     Number(summary.vendor_count) || 0,
            totalReceived:   Number(summary.total_received) || 0,
            totalSold:       Number(summary.total_sold) || 0,
            totalInStock:    Number(summary.total_in_stock) || 0,
            totalStockValue: Number(summary.total_stock_value) || 0,
            totalRevenue:    Number(summary.total_revenue) || 0,
            windowRevenue:   Number(summary.window_revenue) || 0,
            /* 5-bucket aging totals (current stock). */
            totalNormal:     Number(summary.total_normal) || 0,
            totalMonitor:    Number(summary.total_monitor) || 0,
            totalPush:       Number(summary.total_push) || 0,
            totalClearance:  Number(summary.total_clearance) || 0,
            totalDead:       Number(summary.total_dead) || 0,
            avgTurn:         Number(summary.avg_turn) || 0,
            avgRotation:     Number(summary.avg_rotation) || 0,
            /* Weight totals — null, not 0, when weight is out of scope. */
            totalWtSold:     summary.total_wt_sold        == null ? null : Number(summary.total_wt_sold),
            totalWtInStock:  summary.total_wt_in_stock    == null ? null : Number(summary.total_wt_in_stock),
            totalWtReceived: summary.total_wt_received    == null ? null : Number(summary.total_wt_received),
            totalWtDead:     summary.total_wt_dead        == null ? null : Number(summary.total_wt_dead),
            avgWtTurn:       summary.avg_wt_turn          == null ? null : Number(summary.avg_wt_turn),
            countGreen:      Number(summary.count_green) || 0,
            countAmber:      Number(summary.count_amber) || 0,
            countRed:        Number(summary.count_red) || 0,
        },
        rows: rowsRes.rows.map((r) => ({
            vendor:           r.vendor,
            received:         Number(r.received) || 0,
            soldLifetime:     Number(r.sold_lifetime) || 0,
            soldWindow:       Number(r.sold_window) || 0,
            inStock:          Number(r.in_stock) || 0,
            valueLifetime:    Number(r.value_lifetime) || 0,
            valueWindow:      Number(r.value_window) || 0,
            stockValue:       Number(r.stock_value) || 0,
            /* null = no usable age data; 0 = real same-day rotation. The old
               `Number(x) || 0` collapsed both into 0 — keep them distinct. */
            avgRotationDays:  r.avg_rotation_days === null
                                  ? null : (Number(r.avg_rotation_days) || 0),
            avgAgeToday:      Number(r.avg_age_today) || 0,
            /* 5-bucket aging counts (current stock pieces). Dead = >= 365 days. */
            piecesNormal:     Number(r.pieces_normal) || 0,
            piecesMonitor:    Number(r.pieces_monitor) || 0,
            piecesPush:       Number(r.pieces_push) || 0,
            piecesClearance:  Number(r.pieces_clearance) || 0,
            piecesDead:       Number(r.pieces_dead) || 0,
            firstArrival:     r.first_arrival,
            monthsRel:        Number(r.months_rel) || 0,
            sellThroughPct:   Number(r.sell_through_pct) || 0,
            turnPctPerMonth:  Number(r.turn_pct_per_month) || 0,
            stuckPct:         Number(r.stuck_pct) || 0,
            deadStockPct:     Number(r.dead_stock_pct) || 0,
            verdict:          r.verdict || 'amber',  /* 'green'|'amber'|'red' */
            /* Weight twins. `num` keeps null as null — a vendor with no
               weight data must not render as a confident 0.00 g. Unit is on
               the envelope (weightUnit), not repeated per row. */
            wtSoldLifetime:   num(r.wt_sold_lifetime),
            wtSoldWindow:     num(r.wt_sold_window),
            wtInStock:        num(r.wt_in_stock),
            wtReceived:       num(r.wt_received),
            wtNormal:         num(r.wt_normal),
            wtMonitor:        num(r.wt_monitor),
            wtPush:           num(r.wt_push),
            wtClearance:      num(r.wt_clearance),
            wtDead:           num(r.wt_dead),
            wtSellThroughPct: num(r.wt_sell_through_pct),
            wtTurnPctPerMonth: num(r.wt_turn_pct_per_month),
            wtStuckPct:       num(r.wt_stuck_pct),
            wtDeadPct:        num(r.wt_dead_pct),
        })),
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   VENDOR TURN — per-vendor category breakdown.

   For a single vendor, runs `vendorTurnList` 4 times in parallel — once
   per canonical main category — and returns the matched row from each
   call (or null if the vendor has no activity in that category).

   The frontend uses this to render expandable category sub-cards inside
   the vendor card body, so the user can drill down from vendor totals
   into per-category turn metrics in one place.
   ═══════════════════════════════════════════════════════════════════════ */
export const vendorTurnBreakdown = async ({
    user, vendor, from, to,
} = {}) => {
    if (!vendor || !String(vendor).trim()) {
        return { vendor: null, categories: [] };
    }
    const vendorUpper = String(vendor).trim().toUpperCase();

    const CATEGORIES = [
        { slug: 'diamond-jewellery', label: 'Diamond Jewellery' },
        { slug: 'gold-plain',        label: 'Gold Plain' },
        { slug: 'pjws',              label: 'PJWS' },
        { slug: 'others',            label: 'Others' },
    ];

    /* Run the 4 category queries in parallel — each is a cheap CTE
     * scoped to a single vendor + single category, returning at most
     * one row. minPieces=0 so categories with little activity still
     * surface (the UI shows "No activity" rather than hiding them).
     * FIX 2026-06-12: exactVendor (equality) instead of q (ILIKE %name%).
     * With perPage=1, the substring match let a sibling vendor whose name
     * CONTAINS this one ("…HOUSE LLP" over "…HOUSE") outrank and shadow
     * the target row → false "No activity" on every category. */
    const results = await Promise.all(CATEGORIES.map(async (cat) => {
        try {
            const r = await vendorTurnList({
                user,
                from, to,
                mainCategories: [cat.slug],
                exactVendor: vendorUpper,
                page: 1,
                perPage: 1,
                minPieces: 0,
                sortBy: 'turn',
                verdicts: [],
            });
            const row = (r.rows || []).find((x) => x.vendor === vendorUpper) || null;
            /* Every call here is already single-category, so the three
               weight-capable slugs come back with real wt* numbers for
               free. Surface the unit alongside so the UI can label the
               cell "g" or "ct" without re-deriving it. 'others' returns
               weightAvailable:false — see VENDOR_TURN_BASES rule 3. */
            return {
                slug: cat.slug,
                label: cat.label,
                data: row,
                weightAvailable: !!r.weightAvailable,
                weightUnit:      r.weightUnit  || null,
                weightLabel:     r.weightLabel || null,
            };
        } catch (err) {
            /* Per-category failure shouldn't tank the whole breakdown.
             * Return null so the UI can show "No activity" instead. */
            console.error(`vendorTurnBreakdown[${cat.slug}] failed:`, err.message);
            return {
                slug: cat.slug, label: cat.label, data: null,
                weightAvailable: false, weightUnit: null, weightLabel: null,
            };
        }
    }));

    return { vendor: vendorUpper, categories: results };
};

/* ═══════════════════════════════════════════════════════════════════════
   VENDOR TURN — multi-sheet XLSX export.

   Builds one workbook with 5 sheets:
     - Overall            (respects caller's mainCategories filter)
     - Diamond Jewellery  (forced to ['diamond-jewellery'])
     - Gold Plain         (forced to ['gold-plain'])
     - PJWS               (forced to ['pjws'])
     - Others             (forced to ['others'])

   Returns { buffer, filename, contentType } so the controller can pipe
   the binary straight to the client.
   ═══════════════════════════════════════════════════════════════════════ */
export const vendorTurnExportXlsx = async (args = {}) => {
    /* Single huge page — vendor counts are in the hundreds, never enough
     * to need pagination on export. 999999 ≫ any realistic vendor count. */
    const PER_PAGE = 999999;

    const SHEETS = [
        { key: 'overall',           label: 'Overall',           filter: args.mainCategories || [] },
        { key: 'diamond-jewellery', label: 'Diamond Jewellery', filter: ['diamond-jewellery'] },
        { key: 'gold-plain',        label: 'Gold Plain',        filter: ['gold-plain'] },
        { key: 'pjws',              label: 'PJWS',              filter: ['pjws'] },
        { key: 'others',            label: 'Others',            filter: ['others'] },
    ];

    const workbook = XLSX.utils.book_new();

    /* Weight headers are unit-labelled PER SHEET, because each category
       sheet carries a different unit (grams vs carat) and a single shared
       header row would be wrong on at least one of them. The Overall and
       Others sheets get no weight columns at all — Overall because it can
       span categories, Others because stock has never held an Others row
       so its weight sell-through would read 100% for every vendor. */
    const weightHeadersFor = (wLabel, wUnit) => (wLabel ? [
        `Received — ${wLabel} (${wUnit})`,
        `Sold — ${wLabel} (${wUnit})`,
        `In stock — ${wLabel} (${wUnit})`,
        `Sell-through % (${wUnit})`,
        `Turn % / month (${wUnit})`,
        `Stuck % (${wUnit})`,
        `Dead % (${wUnit})`,
        `Dead — ${wLabel} (${wUnit})`,
    ] : []);

    const headers = [
        'Vendor',
        'Verdict',
        'Received (lifetime)',
        'Sold (lifetime)',
        'In stock (today)',
        'Relationship (months)',
        'Sell-through %',
        "Turn % / month (Sir's formula)",
        'Avg rotation days (sold)',
        'Avg age — current stock',
        'Stock — Normal (<90d)',
        'Stock — Monitor (90-179d)',
        'Stock — Push (180-269d)',
        'Stock — Clearance (270-364d)',
        'Stock — Dead (365d+)',
        'Dead stock %',
        'Stuck %',
        'Stuck capital (₹)',
        'Lifetime revenue (₹)',
        'Revenue in window (₹)',
        'Pieces sold in window',
        'First arrival (dd-MMM-yyyy)',
    ];

    /* Match the page UI labels exactly. */
    const verdictLabel = (v) => ({ green: 'Fast', amber: 'OK', red: 'Slow' }[v] || 'OK');

    /* dd-MMM-yyyy (e.g. 15-Jul-2024) — friendlier than ISO in Excel and
       unambiguous across locales (Indian users see dd/mm, US sees mm/dd
       when given a Date cell; this stays a string, always readable). */
    const fmtDMY = (val) => {
        if (!val) return '';
        const d = new Date(val);
        if (isNaN(d.getTime())) return String(val).slice(0, 10);
        const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
                        'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        return `${String(d.getDate()).padStart(2, '0')}-${months[d.getMonth()]}-${d.getFullYear()}`;
    };

    /* Reasonable column widths so the workbook is readable on first open. */
    const colWidths = [
        { wch: 36 },  // Vendor
        { wch: 10 },  // Verdict
        { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 22 },
        { wch: 14 }, { wch: 28 }, { wch: 22 }, { wch: 22 },
        { wch: 20 }, { wch: 20 }, { wch: 20 }, { wch: 22 }, { wch: 20 },
        { wch: 14 }, { wch: 14 }, { wch: 20 }, { wch: 20 }, { wch: 22 }, { wch: 22 },
        { wch: 16 },
    ];

    for (const sheet of SHEETS) {
        const data = await vendorTurnList({
            ...args,
            mainCategories: sheet.filter,
            page: 1,
            perPage: PER_PAGE,
        });

        const rows = (data.rows || []).map((r) => [
            r.vendor,
            verdictLabel(r.verdict),
            r.received,
            r.soldLifetime,
            r.inStock,
            r.monthsRel,
            r.sellThroughPct,
            r.turnPctPerMonth,
            r.avgRotationDays,
            r.avgAgeToday,
            r.piecesNormal,
            r.piecesMonitor,
            r.piecesPush,
            r.piecesClearance,
            r.piecesDead,
            r.deadStockPct,
            r.stuckPct,
            r.stockValue,
            r.valueLifetime,
            r.valueWindow,
            r.soldWindow,
            fmtDMY(r.firstArrival),
            /* Weight cells only when this sheet has a unit — see
               weightHeadersFor above. Nulls stay null (blank cell in
               Excel) rather than becoming a misleading 0.00. */
            ...(data.weightAvailable ? [
                r.wtReceived,
                r.wtSoldLifetime,
                r.wtInStock,
                r.wtSellThroughPct,
                r.wtTurnPctPerMonth,
                r.wtStuckPct,
                r.wtDeadPct,
                r.wtDead,
            ] : []),
        ]);

        const wHeaders = weightHeadersFor(data.weightLabel, data.weightUnit);
        const aoa = [[...headers, ...wHeaders], ...rows];
        if (rows.length === 0) {
            aoa.push(['No vendors in this category for the current filters.']);
        } else if (!data.weightAvailable && data.weightNote) {
            /* Say WHY the weight columns are absent, right in the sheet —
               a silently narrower sheet reads as "no weight data exists". */
            aoa.push([]);
            aoa.push([`Note: ${data.weightNote}`]);
        }

        const ws = XLSX.utils.aoa_to_sheet(aoa);
        ws['!cols'] = [...colWidths, ...wHeaders.map(() => ({ wch: 22 }))];
        XLSX.utils.book_append_sheet(workbook, ws, sheet.label);
    }

    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
    const from = args.from ? args.from : 'all';
    const to   = args.to   ? args.to   : 'now';
    const filename = `vendor-turn-${from}-to-${to}.xlsx`;

    return {
        buffer,
        filename,
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   RSO DETAIL — full performance profile for a single RSO across the
   selected range + 13-month trend (with main-category mix per month).
   Drives /sales/rso/:name page.
   ═══════════════════════════════════════════════════════════════════════ */
export const rsoDetail = async ({ user, name, from, to } = {}) => {
    if (!name) return null;
    const range  = dateRangeBounds(from, to);
    const rsoTrim = String(name).trim();

    /* Identity = EMP CODE (owner rule). Extract it from whatever the caller
       passed — "153" / "E:153" / "AARZOO-153" — so the drill MERGES every
       name spelling AND showroom for that person. No emp code in the value →
       fall back to an exact-name match (unmergeable). */
    const empCode = parseRso(rsoTrim).emp_code;
    const empExpr = (col) => `NULLIF(COALESCE((regexp_match(${col}, '(\\d+)\\s*$'))[1], (regexp_match(${col}, '^\\s*(\\d+)'))[1]), '')::int`;
    const rsoMatch = (col = 'rsoname') => empCode != null
        ? `${empExpr(col)} = $3::int`
        : `COALESCE(NULLIF(TRIM(${col}), ''), '(UNASSIGNED)') = $3`;
    const rsoParam = empCode != null ? empCode : rsoTrim;

    /* WHERE for the selected range, scoped to this RSO (emp code or name). */
    const baseParams = [range.from, range.to, rsoParam];
    let idx = 4;
    let where = `WHERE sale_date >= $1 AND sale_date <= $2
                 AND ${rsoMatch()}`;
    const bs = branchScope(user, idx);
    if (bs.sql) { where += ` ${bs.sql}`; idx = bs.nextIdx; }
    const params = [...baseParams, ...bs.params];

    /* Headline totals + main-category mix in selected range. */
    const totalsRes = await pool.query(`
        SELECT
            COUNT(*)::int                                  AS pieces,
            COUNT(DISTINCT invno)::int                     AS bills,
            COUNT(DISTINCT _branch_id)::int                AS branches,
            COUNT(DISTINCT vendorname) FILTER (WHERE vendorname IS NOT NULL)::int AS vendors,
            COALESCE(SUM(finalsalepricewithtax), 0)::float AS value,
            COALESCE(SUM(nw),    0)::float                 AS net_weight,
            COALESCE(SUM(dmdwt), 0)::float                 AS dmd_carat,
            COALESCE(SUM(totaldiscount), 0)::float         AS discount,
            CASE WHEN COUNT(DISTINCT invno) > 0
                 THEN COALESCE(SUM(finalsalepricewithtax), 0) / COUNT(DISTINCT invno)
                 ELSE 0 END::float                          AS avg_ticket
          FROM sales.transactions ${where}
    `, params);

    const catRes = await pool.query(`
        SELECT COALESCE(_main_category, 'others')          AS cat,
               COUNT(*)::int                                AS pieces,
               COALESCE(SUM(finalsalepricewithtax), 0)::float AS value
          FROM sales.transactions ${where} GROUP BY 1
    `, params);

    /* Per-branch breakdown — where this RSO sold (case the RSO works across branches). */
    const brRes = await pool.query(`
        SELECT
            ss._branch_id                                       AS branch_id,
            COALESCE(b.code, ss.code, '—')                      AS code,
            COALESCE(b.name, '')                                AS name,
            COUNT(*)::int                                       AS pieces,
            COUNT(DISTINCT ss.invno)::int                       AS bills,
            COALESCE(SUM(ss.finalsalepricewithtax), 0)::float   AS value
          FROM sales.transactions ss
     LEFT JOIN branches b ON b.id = ss._branch_id
         WHERE ss.sale_date >= $1 AND ss.sale_date <= $2
           AND ${rsoMatch('ss.rsoname')}
           ${bs.sql.replace(/_branch_id/g, 'ss._branch_id')}
         GROUP BY ss._branch_id, b.code, ss.code, b.name
         ORDER BY value DESC
    `, params);

    /* 13-month trend + main-category mix per month for this RSO. */
    const trendParams = [range.from, range.to, rsoParam, ...bs.params];
    const trendRes = await pool.query(`
        SELECT
            to_char(date_trunc('month', sale_date), 'YYYY-MM') AS month,
            COUNT(*)::int                                  AS pieces,
            COUNT(DISTINCT invno)::int                     AS bills,
            COALESCE(SUM(finalsalepricewithtax), 0)::float AS value
          FROM sales.transactions
         WHERE sale_date >= (DATE_TRUNC('month', $1::date) - INTERVAL '12 months')
           AND sale_date <= $2::date
           AND ${rsoMatch()}
           ${bs.sql}
         GROUP BY 1 ORDER BY 1
    `, trendParams);

    const trendCatRes = await pool.query(`
        SELECT
            to_char(date_trunc('month', sale_date), 'YYYY-MM') AS month,
            COALESCE(_main_category, 'others')                AS cat,
            COUNT(*)::int                                      AS pieces,
            COALESCE(SUM(finalsalepricewithtax), 0)::float     AS value
          FROM sales.transactions
         WHERE sale_date >= (DATE_TRUNC('month', $1::date) - INTERVAL '12 months')
           AND sale_date <= $2::date
           AND ${rsoMatch()}
           ${bs.sql}
         GROUP BY 1, 2
    `, trendParams);

    /* Sub-category (cat) breakdown — top sellers for this RSO in the range.
     * Also emits the resolved master-category (_main_category) so the UI can
     * group sub-cats under their parent master and offer expand-to-show. */
    const subRes = await pool.query(`
        SELECT COALESCE(NULLIF(TRIM(cat), ''), '(UNCLASSIFIED)') AS subcat,
               COALESCE(_main_category, 'others')                AS main_cat,
               COUNT(*)::int                                     AS pieces,
               COUNT(DISTINCT invno)::int                        AS bills,
               COALESCE(SUM(finalsalepricewithtax), 0)::float    AS value
         FROM sales.transactions ${where}
         GROUP BY 1, 2
         ORDER BY value DESC
    `, params);

    /* "Current showroom" — the RSO's most recent sale's branch (ALL-TIME,
     * not range-bounded — gives a true "where are they now" answer even
     * if range filters slice them out). */
    const cbBs = branchScope(user, 2);
    const cbMatch = empCode != null
        ? `${empExpr('ss.rsoname')} = $1::int`
        : `COALESCE(NULLIF(TRIM(ss.rsoname), ''), '(UNASSIGNED)') = $1`;
    const cbParams = [rsoParam, ...cbBs.params];
    const cbRes = await pool.query(`
        SELECT COALESCE(b.code, ss.code, '—')   AS code,
               COALESCE(b.name, '')             AS name,
               ss.sale_date                     AS last_sale_date
          FROM sales.transactions ss
     LEFT JOIN branches b ON b.id = ss._branch_id
         WHERE ${cbMatch}
         ${cbBs.sql ? cbBs.sql.replace(/_branch_id/g, 'ss._branch_id') : ''}
         ORDER BY ss.sale_date DESC
         LIMIT 1
    `, cbParams);
    const currentBranch = cbRes.rows[0] ? {
        code:         cbRes.rows[0].code,
        name:         cbRes.rows[0].name,
        lastSaleDate: cbRes.rows[0].last_sale_date,
    } : null;

    /* Pivot trendCat */
    const catByMonth = new Map();
    for (const r of trendCatRes.rows) {
        if (!catByMonth.has(r.month)) catByMonth.set(r.month, {});
        catByMonth.get(r.month)[r.cat] = {
            value:  Number(r.value)  || 0,
            pieces: Number(r.pieces) || 0,
        };
    }

    const t = totalsRes.rows[0] || {};
    const grandValue = Number(t.value) || 0;
    const pct = (v) => grandValue > 0 ? Number(((v / grandValue) * 100).toFixed(1)) : 0;

    const catMap = Object.fromEntries(catRes.rows.map((r) => [r.cat, r]));
    const byCategory = CATEGORY_SLUGS.map((slug) => {
        const r = catMap[slug] || {};
        const v = Number(r.value) || 0;
        return {
            slug,
            pieces: Number(r.pieces) || 0,
            value:  v,
            pct:    pct(v),
        };
    });

    /* Representative display name when drilled by emp code: the most common
       raw spelling for that emp, stripped to the clean name. */
    let displayName = rsoTrim;
    if (empCode != null) {
        const nmRes = await pool.query(
            `SELECT mode() WITHIN GROUP (ORDER BY NULLIF(TRIM(rsoname), '')) AS nm
               FROM sales.transactions WHERE ${empExpr('rsoname')} = $1::int`,
            [empCode]);
        const raw = nmRes.rows[0]?.nm;
        if (raw) displayName = parseRso(raw).name || raw;
    }

    return {
        name: displayName,
        emp_code: empCode ?? null,
        range,
        currentBranch,
        totals: {
            pieces:    Number(t.pieces) || 0,
            bills:     Number(t.bills)  || 0,
            value:     grandValue,
            branches:  Number(t.branches) || 0,
            vendors:   Number(t.vendors)  || 0,
            netWeight: Number(t.net_weight) || 0,
            dmdCarat:  Number(t.dmd_carat)  || 0,
            avgTicket: Number(t.avg_ticket) || 0,
            discount:  Number(t.discount)   || 0,
        },
        byCategory,
        branches: brRes.rows.map((b) => {
            const v = Number(b.value) || 0;
            return {
                branchId: b.branch_id || null,
                code:     b.code,
                name:     b.name,
                pieces:   Number(b.pieces) || 0,
                bills:    Number(b.bills)  || 0,
                value:    v,
                pct:      pct(v),
            };
        }),
        subCategories: subRes.rows.map((s) => {
            const v = Number(s.value) || 0;
            return {
                subcat:  s.subcat,
                mainCat: s.main_cat,
                pieces:  Number(s.pieces) || 0,
                bills:   Number(s.bills)  || 0,
                value:   v,
                pct:     pct(v),
            };
        }),
        /* Newest-first (matches dashboard / showroom ordering). */
        trend: trendRes.rows.slice().reverse().map((t) => {
            const m = catByMonth.get(t.month) || {};
            const total = CATEGORY_SLUGS.reduce((acc, slug) => acc + (m[slug]?.value || 0), 0);
            return {
                month:  t.month,
                pieces: Number(t.pieces) || 0,
                bills:  Number(t.bills)  || 0,
                value:  Number(t.value)  || 0,
                byCategory: CATEGORY_SLUGS.map((slug) => {
                    const v = m[slug]?.value  || 0;
                    const p = m[slug]?.pieces || 0;
                    return {
                        slug,
                        value:  v,
                        pieces: p,
                        pct:    total > 0 ? Number(((v / total) * 100).toFixed(1)) : 0,
                    };
                }),
            };
        }),
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   BRANCH (Showroom) DETAIL — same shape as rsoDetail but scoped to one
   branch code. Drives /sales/branch/:code page.
   ═══════════════════════════════════════════════════════════════════════ */
export const branchDetail = async ({ user, code, from, to } = {}) => {
    if (!code) return null;
    const range     = dateRangeBounds(from, to);
    const codeTrim  = String(code).trim().toUpperCase();

    /* Branch-scope (non-admin can only see their own branches). We rely on
     * _branch_id IN (...) plus an equality on the resolved code. */
    const baseParams = [range.from, range.to, codeTrim];
    let idx = 4;
    let where = `WHERE ss.sale_date >= $1 AND ss.sale_date <= $2
                 AND UPPER(COALESCE(b.code, ss.code, '')) = $3`;
    const bs = branchScope(user, idx);
    if (bs.sql) {
        where += ` ${bs.sql.replace(/_branch_id/g, 'ss._branch_id')}`;
        idx = bs.nextIdx;
    }
    const params = [...baseParams, ...bs.params];

    /* Headline totals + main-category mix. */
    const totalsRes = await pool.query(`
        SELECT
            COUNT(*)::int                                       AS pieces,
            COUNT(DISTINCT ss.invno)::int                       AS bills,
            COUNT(DISTINCT ss.rsoname) FILTER (WHERE ss.rsoname IS NOT NULL
                                               AND UPPER(TRIM(ss.rsoname)) <> 'ADMIN')::int AS rsos,
            COUNT(DISTINCT ss.vendorname) FILTER (WHERE ss.vendorname IS NOT NULL)::int AS vendors,
            COALESCE(SUM(ss.finalsalepricewithtax), 0)::float   AS value,
            COALESCE(SUM(ss.nw),    0)::float                   AS net_weight,
            COALESCE(SUM(ss.dmdwt), 0)::float                   AS dmd_carat,
            COALESCE(SUM(ss.totaldiscount), 0)::float           AS discount,
            CASE WHEN COUNT(DISTINCT ss.invno) > 0
                 THEN COALESCE(SUM(ss.finalsalepricewithtax), 0) / COUNT(DISTINCT ss.invno)
                 ELSE 0 END::float                              AS avg_ticket,
            MIN(b.name)                                         AS branch_name
          FROM sales.transactions ss
     LEFT JOIN branches b ON b.id = ss._branch_id
         ${where}
    `, params);

    const catRes = await pool.query(`
        SELECT COALESCE(ss._main_category, 'others')            AS cat,
               COUNT(*)::int                                    AS pieces,
               COALESCE(SUM(ss.finalsalepricewithtax), 0)::float AS value
          FROM sales.transactions ss
     LEFT JOIN branches b ON b.id = ss._branch_id
         ${where} GROUP BY 1
    `, params);

    /* Top RSOs at this branch in the selected range. */
    const rsoRes = await pool.query(`
        SELECT
            COALESCE(NULLIF(TRIM(ss.rsoname), ''), '(UNASSIGNED)') AS name,
            COUNT(*)::int                                       AS pieces,
            COUNT(DISTINCT ss.invno)::int                       AS bills,
            COALESCE(SUM(ss.finalsalepricewithtax), 0)::float   AS value
          FROM sales.transactions ss
     LEFT JOIN branches b ON b.id = ss._branch_id
         ${where}
         GROUP BY 1 ORDER BY value DESC LIMIT 50
    `, params);

    /* Sub-category breakdown. */
    const subRes = await pool.query(`
        SELECT COALESCE(NULLIF(TRIM(ss.cat), ''), '(UNCLASSIFIED)') AS subcat,
               COUNT(*)::int                                    AS pieces,
               COALESCE(SUM(ss.finalsalepricewithtax), 0)::float AS value
          FROM sales.transactions ss
     LEFT JOIN branches b ON b.id = ss._branch_id
         ${where} GROUP BY 1 ORDER BY value DESC
    `, params);

    /* 13-month trend + cat mix per month for this branch. Window is the
     * trend window (12-month back), so build new params. */
    const trendWhere = `
        WHERE ss.sale_date >= (DATE_TRUNC('month', $1::date) - INTERVAL '12 months')
          AND ss.sale_date <= $2::date
          AND UPPER(COALESCE(b.code, ss.code, '')) = $3
          ${bs.sql ? bs.sql.replace(/_branch_id/g, 'ss._branch_id') : ''}`;
    const trendParams = [range.from, range.to, codeTrim, ...bs.params];

    const trendRes = await pool.query(`
        SELECT
            to_char(date_trunc('month', ss.sale_date), 'YYYY-MM') AS month,
            COUNT(*)::int                                       AS pieces,
            COUNT(DISTINCT ss.invno)::int                       AS bills,
            COALESCE(SUM(ss.finalsalepricewithtax), 0)::float   AS value
          FROM sales.transactions ss
     LEFT JOIN branches b ON b.id = ss._branch_id
         ${trendWhere}
         GROUP BY 1 ORDER BY 1
    `, trendParams);

    const trendCatRes = await pool.query(`
        SELECT
            to_char(date_trunc('month', ss.sale_date), 'YYYY-MM') AS month,
            COALESCE(ss._main_category, 'others')                AS cat,
            COUNT(*)::int                                        AS pieces,
            COALESCE(SUM(ss.finalsalepricewithtax), 0)::float    AS value
          FROM sales.transactions ss
     LEFT JOIN branches b ON b.id = ss._branch_id
         ${trendWhere}
         GROUP BY 1, 2
    `, trendParams);

    const catByMonth = new Map();
    for (const r of trendCatRes.rows) {
        if (!catByMonth.has(r.month)) catByMonth.set(r.month, {});
        catByMonth.get(r.month)[r.cat] = {
            value:  Number(r.value)  || 0,
            pieces: Number(r.pieces) || 0,
        };
    }

    const t = totalsRes.rows[0] || {};
    const grandValue = Number(t.value) || 0;
    const pct = (v) => grandValue > 0 ? Number(((v / grandValue) * 100).toFixed(1)) : 0;

    const catMap = Object.fromEntries(catRes.rows.map((r) => [r.cat, r]));
    const byCategory = CATEGORY_SLUGS.map((slug) => {
        const r = catMap[slug] || {};
        const v = Number(r.value) || 0;
        return {
            slug,
            pieces: Number(r.pieces) || 0,
            value:  v,
            pct:    pct(v),
        };
    });

    return {
        code: codeTrim,
        name: t.branch_name || '',
        range,
        totals: {
            pieces:    Number(t.pieces) || 0,
            bills:     Number(t.bills)  || 0,
            value:     grandValue,
            rsos:      Number(t.rsos)   || 0,
            vendors:   Number(t.vendors)|| 0,
            netWeight: Number(t.net_weight) || 0,
            dmdCarat:  Number(t.dmd_carat)  || 0,
            avgTicket: Number(t.avg_ticket) || 0,
            discount:  Number(t.discount)   || 0,
        },
        byCategory,
        rsos: rsoRes.rows.map((r) => {
            const v = Number(r.value) || 0;
            return {
                name:   r.name,
                pieces: Number(r.pieces) || 0,
                bills:  Number(r.bills)  || 0,
                value:  v,
                pct:    pct(v),
            };
        }),
        subCategories: subRes.rows.map((s) => {
            const v = Number(s.value) || 0;
            return { subcat: s.subcat, pieces: Number(s.pieces) || 0, value: v, pct: pct(v) };
        }),
        trend: trendRes.rows.slice().reverse().map((t) => {
            const m = catByMonth.get(t.month) || {};
            const total = CATEGORY_SLUGS.reduce((acc, slug) => acc + (m[slug]?.value || 0), 0);
            return {
                month:  t.month,
                pieces: Number(t.pieces) || 0,
                bills:  Number(t.bills)  || 0,
                value:  Number(t.value)  || 0,
                byCategory: CATEGORY_SLUGS.map((slug) => {
                    const v = m[slug]?.value  || 0;
                    const p = m[slug]?.pieces || 0;
                    return {
                        slug,
                        value:  v,
                        pieces: p,
                        pct:    total > 0 ? Number(((v / total) * 100).toFixed(1)) : 0,
                    };
                }),
            };
        }),
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   RSO change audit log — every recorded reassignment of an RSO on a
   (sale_date, invno, tagid) row.  CEO uses this to spot mid-month credit
   grabbing or roster manipulation.
   ═══════════════════════════════════════════════════════════════════════ */
export const rsoAuditList = async ({
    user, from, to,
    page = 1, perPage = 50, q = '',
    rsoFilter = null,
    saleDate = '',
    invno = '',
    tagid = '',
} = {}) => {
    /* Make sure rso_changes table exists (schema runs on first call only). */
    await ensureSalesSchema();
    const range = dateRangeBounds(from, to);
    const params = [range.from, range.to];
    let idx = 3;
    let where = `WHERE c.sale_date >= $1 AND c.sale_date <= $2`;

    /* Branch scope: filter via JOIN on current transactions row. */
    const bs = branchScope(user, idx);
    if (bs.sql) {
        where += ` AND EXISTS (
            SELECT 1 FROM sales.transactions t
             WHERE t.sale_date = c.sale_date
               AND t.invno     = c.invno
               AND t.tagid     = c.tagid
               ${bs.sql.replace('_branch_id', 't._branch_id')}
        )`;
        params.push(...bs.params);
        idx = bs.nextIdx;
    }

    if (rsoFilter && rsoFilter.trim()) {
        where += ` AND (
            UPPER(COALESCE(c.old_rso, '')) ILIKE $${idx}
            OR UPPER(COALESCE(c.new_rso, '')) ILIKE $${idx}
        )`;
        params.push(`%${rsoFilter.trim().toUpperCase()}%`);
        idx += 1;
    }

    if (saleDate && saleDate.trim()) {
        where += ` AND c.sale_date = $${idx}`;
        params.push(saleDate.trim().slice(0, 10));
        idx += 1;
    }

    if (invno && invno.trim()) {
        where += ` AND c.invno = $${idx}`;
        params.push(invno.trim());
        idx += 1;
    }

    if (tagid && tagid.trim()) {
        where += ` AND c.tagid = $${idx}`;
        params.push(tagid.trim());
        idx += 1;
    }

    if (q && q.trim()) {
        where += ` AND (
            c.invno ILIKE $${idx}
            OR c.tagid ILIKE $${idx}
            OR UPPER(COALESCE(c.old_rso, '')) ILIKE $${idx}
            OR UPPER(COALESCE(c.new_rso, '')) ILIKE $${idx}
        )`;
        params.push(`%${q.trim()}%`);
        idx += 1;
    }

    const offset = Math.max(0, (Number(page) - 1) * Number(perPage));

    const totalRes = await pool.query(
        `SELECT COUNT(*)::int AS total FROM sales.rso_changes c ${where}`,
        params,
    );
    const total = totalRes.rows[0]?.total || 0;

    const rowsRes = await pool.query(
        `SELECT c.id, to_char(c.sale_date, 'YYYY-MM-DD') AS sale_date,
                c.invno, c.tagid, c.old_rso, c.new_rso, c.detected_at,
                (SELECT COALESCE(b.code, t.code, '-')
                   FROM sales.transactions t
              LEFT JOIN branches b ON b.id = t._branch_id
                  WHERE t.sale_date = c.sale_date
                    AND t.invno     = c.invno
                    AND t.tagid     = c.tagid
                  LIMIT 1) AS branch_code
           FROM sales.rso_changes c
           ${where}
           ORDER BY c.detected_at DESC, c.id DESC
           LIMIT $${idx} OFFSET $${idx + 1}`,
        [...params, perPage, offset],
    );

    /* Headline counters for the UI strip */
    const headRes = await pool.query(
        `SELECT
            COUNT(*)::int                                   AS total_changes,
            COUNT(DISTINCT c.invno)::int                    AS bills_affected,
            COUNT(DISTINCT c.tagid)::int                    AS tags_affected,
            COUNT(DISTINCT c.new_rso) FILTER (WHERE c.new_rso IS NOT NULL)::int
                                                            AS rsos_who_got_credit
           FROM sales.rso_changes c ${where}`,
        params,
    );

    return {
        range,
        page: Number(page),
        perPage: Number(perPage),
        total,
        pages: Math.max(1, Math.ceil(total / Number(perPage))),
        head: headRes.rows[0] || {},
        rows: rowsRes.rows,
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   RSO change AUDIT SUMMARY — aggregates raw rso_changes rows into
   per (sale_date, invno, tagid) net status, so flip-flops collapse and
   manual reviews mark issues as resolved.

   Status:
     - 'reviewed'  → admin has marked it OK in rso_change_reviews
     - 'resolved'  → first_old_rso == last_new_rso (auto-reverted)
     - 'active'    → still changed (first_old_rso != last_new_rso)
   ═══════════════════════════════════════════════════════════════════════ */
export const rsoAuditSummary = async ({
    user, from, to,
    status = 'active',          // 'active' | 'resolved' | 'reviewed' | 'all'
    page = 1, perPage = PAGINATION_PAGE_SIZE,
    q = '',
} = {}) => {
    await ensureSalesSchema();
    const range = dateRangeBounds(from, to);
    const params = [range.from, range.to];
    let idx = 3;
    let scope = `WHERE c.sale_date >= $1 AND c.sale_date <= $2`;

    const bs = branchScope(user, idx);
    if (bs.sql) {
        scope += ` AND EXISTS (
            SELECT 1 FROM sales.transactions t
             WHERE t.sale_date = c.sale_date
               AND t.invno     = c.invno
               AND t.tagid     = c.tagid
               ${bs.sql.replace('_branch_id', 't._branch_id')}
        )`;
        params.push(...bs.params);
        idx = bs.nextIdx;
    }

    /* Free-text search across bill / tag / either RSO. */
    if (q && q.trim()) {
        scope += ` AND (
            c.invno ILIKE $${idx}
            OR c.tagid ILIKE $${idx}
            OR UPPER(COALESCE(c.old_rso, '')) ILIKE $${idx}
            OR UPPER(COALESCE(c.new_rso, '')) ILIKE $${idx}
        )`;
        params.push(`%${q.trim()}%`);
        idx += 1;
    }

    /* Build summary CTE — first/last RSO + flip count, then derive status. */
    const summaryCte = `
        WITH agg AS (
            SELECT
                c.sale_date,
                c.invno,
                c.tagid,
                (ARRAY_AGG(c.old_rso ORDER BY c.detected_at ASC,  c.id ASC ))[1]  AS first_old_rso,
                (ARRAY_AGG(c.new_rso ORDER BY c.detected_at DESC, c.id DESC))[1]  AS last_new_rso,
                MIN(c.detected_at)        AS first_detected,
                MAX(c.detected_at)        AS last_detected,
                COUNT(*)::int             AS flips
              FROM sales.rso_changes c
              ${scope}
              GROUP BY c.sale_date, c.invno, c.tagid
        ),
        joined AS (
            SELECT
                a.*,
                to_char(a.sale_date, 'YYYY-MM-DD') AS sale_date_ymd,
                r.reviewed_at,
                r.reviewer_name,
                r.note          AS review_note,
                /* derive status */
                CASE
                    WHEN r.reviewed_at IS NOT NULL                              THEN 'reviewed'
                    WHEN COALESCE(a.first_old_rso, '') = COALESCE(a.last_new_rso, '') THEN 'resolved'
                    ELSE 'active'
                END AS net_status,
                /* current branch resolved from the underlying transactions row */
                (SELECT COALESCE(b.code, t.code, '—')
                   FROM sales.transactions t
              LEFT JOIN branches b ON b.id = t._branch_id
                  WHERE t.sale_date = a.sale_date AND t.invno = a.invno AND t.tagid = a.tagid
                  LIMIT 1)                                  AS branch_code
              FROM agg a
         LEFT JOIN sales.rso_change_reviews r
                ON r.sale_date = a.sale_date AND r.invno = a.invno AND r.tagid = a.tagid
        )`;

    /* Status filter (post-aggregation). */
    let statusFilter = '';
    if (status === 'active' || status === 'resolved' || status === 'reviewed') {
        statusFilter = ` WHERE net_status = $${idx}`;
        params.push(status);
        idx += 1;
    }

    /* Head counters across the full scope (ignore pagination + status filter). */
    const headRes = await pool.query(`
        ${summaryCte}
        SELECT
            COUNT(*)::int                                        AS total_groups,
            COUNT(*) FILTER (WHERE net_status = 'active')::int   AS active_count,
            COUNT(*) FILTER (WHERE net_status = 'resolved')::int AS resolved_count,
            COUNT(*) FILTER (WHERE net_status = 'reviewed')::int AS reviewed_count
          FROM joined
    `, params.slice(0, statusFilter ? params.length - 1 : params.length));

    /* Paginated rows. */
    const offset = Math.max(0, (Number(page) - 1) * Number(perPage));
    const dataRes = await pool.query(`
        ${summaryCte}
        SELECT *
          FROM joined
          ${statusFilter}
          ORDER BY (net_status = 'active') DESC,
                   last_detected DESC, sale_date DESC
          LIMIT $${idx} OFFSET $${idx + 1}
    `, [...params, perPage, offset]);

    /* Total under status filter (for pagination). */
    const countRes = await pool.query(`
        ${summaryCte}
        SELECT COUNT(*)::int AS total FROM joined ${statusFilter}
    `, params);

    const total = countRes.rows[0]?.total || 0;

    return {
        range,
        page: Number(page),
        perPage: Number(perPage),
        total,
        pages: Math.max(1, Math.ceil(total / Number(perPage))),
        status,
        head: headRes.rows[0] || {},
        rows: dataRes.rows.map((r) => ({
            sale_date:     r.sale_date_ymd || r.sale_date,
            invno:         r.invno,
            tagid:         r.tagid,
            branch_code:   r.branch_code,
            first_old_rso: r.first_old_rso,
            last_new_rso:  r.last_new_rso,
            flips:         Number(r.flips) || 0,
            first_detected:r.first_detected,
            last_detected: r.last_detected,
            reviewed_at:   r.reviewed_at,
            reviewer_name: r.reviewer_name,
            review_note:   r.review_note,
            net_status:    r.net_status,
        })),
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   Mark / un-mark an RSO change group as reviewed (admin only).
   Body: { sale_date, invno, tagid, note? }
   ═══════════════════════════════════════════════════════════════════════ */
export const markRsoAuditReviewed = async ({ user, sale_date, invno, tagid, note = null }) => {
    if (!sale_date || !invno || !tagid) throw new Error('Missing sale_date/invno/tagid.');
    /* JWT payload uses `sub` for the account id. Older tokens may not have
     * full_name/email — fall back to a stable identifier. */
    const reviewerId   = user?.sub ?? user?.id ?? null;
    const reviewerName = user?.full_name || user?.email
                          || (reviewerId ? `user#${reviewerId}` : 'unknown');
    const r = await pool.query(`
        INSERT INTO sales.rso_change_reviews
            (sale_date, invno, tagid, reviewed_by, reviewer_name, note)
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (sale_date, invno, tagid) DO UPDATE
           SET reviewed_at   = NOW(),
               reviewed_by   = EXCLUDED.reviewed_by,
               reviewer_name = EXCLUDED.reviewer_name,
               note          = EXCLUDED.note
        RETURNING *
    `, [sale_date, invno, tagid, reviewerId, reviewerName, note]);
    return r.rows[0];
};

export const unmarkRsoAuditReviewed = async ({ sale_date, invno, tagid }) => {
    if (!sale_date || !invno || !tagid) throw new Error('Missing sale_date/invno/tagid.');
    const r = await pool.query(`
        DELETE FROM sales.rso_change_reviews
         WHERE sale_date = $1 AND invno = $2 AND tagid = $3
    `, [sale_date, invno, tagid]);
    return { removed: r.rowCount };
};

/** Tag-level drill-down (one row per sale line item). */
export const transactionsList = async ({
    user, from, to, cat = null,
    page = 1, perPage = PAGINATION_PAGE_SIZE, q = '',
} = {}) => {
    const range = dateRangeBounds(from, to);
    const { sql: whereSql, params, nextIdx } = buildWhere(user, range.from, range.to, cat);
    let where = whereSql;
    let idx   = nextIdx;
    const args = [...params];

    if (q && q.trim()) {
        const t = q.trim();
        where += ` AND (
            ss.invno     ILIKE $${idx}
            OR ss.tagid  ILIKE $${idx}
            OR UPPER(COALESCE(ss.rsoname,    '')) ILIKE $${idx}
            OR UPPER(COALESCE(ss.vendorname, '')) ILIKE $${idx}
            OR UPPER(COALESCE(ss.cat,        '')) ILIKE $${idx}
            OR UPPER(COALESCE(b.code, ss.code, '')) ILIKE $${idx}
        )`;
        args.push(`%${t}%`);
        idx += 1;
    }

    const offset = Math.max(0, (Number(page) - 1) * Number(perPage));
    const totalRes = await pool.query(
        `SELECT COUNT(*)::int AS total
           FROM sales.transactions ss
      LEFT JOIN branches b ON b.id = ss._branch_id
          ${where}`,
        args,
    );
    const total = totalRes.rows[0]?.total || 0;

    const rowsRes = await pool.query(
        `SELECT ss.sale_date, ss.invno, ss.tagid, ss.qty,
                ss.mastercat, ss.productcat, ss.cat,
                COALESCE(b.code, ss.code, '—')                       AS branch_code,
                COALESCE(b.name, '')                                 AS branch_name,
                ss.rsoname, ss.vendorname, ss.sourcename,
                ss.rawmaterial, ss.gw, ss.nw, ss.dmdwt, ss.cswt,
                ss.goldrate, ss.totaldiscount, ss.taxamount,
                ss.mrpwithtax, ss.finalsalepricewithtax, ss.margin,
                ss.age, ss.age_in_ho, ss.size, ss.design, ss.gender,
                ss.synced_at
           FROM sales.transactions ss
      LEFT JOIN branches b ON b.id = ss._branch_id
          ${where}
          ORDER BY ss.sale_date DESC, ss.invno DESC, ss.tagid
          LIMIT $${idx} OFFSET $${idx + 1}`,
        [...args, perPage, offset],
    );

    return {
        range,
        page: Number(page),
        perPage: Number(perPage),
        total,
        pages: Math.max(1, Math.ceil(total / Number(perPage))),
        rows: rowsRes.rows,
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   SHOWROOMS BY RANGE — paginated per-branch performance for the Sales
   Overview "Showroom Performance" panel.

   Returns one row per showroom in the selected from/to window with:
     - value   = SUM(finalsalepricewithtax)
     - bills   = COUNT(DISTINCT invno)
     - pieces  = COUNT(*)
     - avg_ticket = value / bills
     - ratio_pct  = row.value / rangeTotal.value × 100   (computed in JS)
     - by_category[]  = always 4 entries (gold-plain, diamond-jewellery,
                        pjws, others) — zero-stuffed when missing — with
                        value, pieces, and per-row pct (slug / row total).

   `rangeTotal` is the headline sum across ALL matching showrooms (not
   just the visible page); `total` is the matching-showroom count. So
   the frontend can show "Page 1 of N • Total ₹X across M showrooms"
   without a second round-trip.

   Sort options:
     value_desc  (default) | value_asc | name_asc
     bills_desc | pieces_desc | ratio_desc
   ratio_desc is just value_desc since ratio is monotonic in value
   within a single date range.

   Branch scope: super_admin/admin see ALL; others limited to
   user.branch_ids. Search `q` matches showroom code OR name (UPPER
   case-insensitive).
   ═══════════════════════════════════════════════════════════════════════ */
const SHOWROOM_RANGE_SORTS = {
    value_desc:  'value DESC, branch_code',
    value_asc:   'value ASC, branch_code',
    name_asc:    'branch_name ASC, branch_code',
    bills_desc:  'bills DESC, value DESC',
    pieces_desc: 'pieces DESC, value DESC',
    ratio_desc:  'value DESC, branch_code', /* ratio is monotonic in value */
};

/* `rangeTotal` semantics — IMPORTANT:
 *
 * The returned `rangeTotal` is the GRAND total across every showroom the
 * user is allowed to see (respecting date range + branchScope), NOT just
 * the showrooms matching the active search `q`. This keeps `ratio_pct` a
 * stable "share of total network" — e.g. if the user searches a single
 * branch, that branch should still show its real ~3% share, not 100%.
 *
 * `total` (paginated row count) still reflects the search filter, so the
 * pagination + row count UI behaves naturally. Two summary queries run
 * in parallel: one with the search filter (for `total`) and one without
 * (for `rangeTotal`, the ratio denominator).
 */
export const showroomsByRange = async ({
    user, from, to,
    page = 1, perPage = 20, q = '', sortBy = 'value_desc',
    branchCode = null,
} = {}) => {
    const range = dateRangeBounds(from, to);

    /* Param layout for the rows + count query:
     *   $1 = from
     *   $2 = to
     *   $3..$N = branchScope (when applicable)
     *   $(N+1) = search %q% (only if q is non-empty)
     *   trailing 2 params on the rows query = LIMIT, OFFSET */
    const params = [range.from, range.to];
    let idx = 3;
    const bs = branchScope(user, idx, 'ss.');
    params.push(...bs.params);
    idx = bs.nextIdx;

    /* Params for the UNFILTERED-by-search grand-summary query — same as
     * `params` BEFORE the search %q% gets pushed. Used to compute the
     * denominator for ratio_pct so the "share of network" stays honest
     * even when the user is searching a single branch. */
    const grandParams = params.slice();

    /* Showroom filter — deliberately applied to `params` only, i.e. to
       baseCte, and NOT to grandParams/grandCte. grandCte is the
       share-of-network denominator; narrowing it too would silently turn
       every Share cell into 100%, which contradicts the contract above.
       Note the `ss.` prefix: this query joins core.branches b, so an
       unqualified _branch_id would be ambiguous here (unlike inside
       buildWhere, whose consumers scan the bare table). */
    const branchId = await resolveBranchFilter(user, branchCode);
    let branchSql = '';
    if (branchId === null) {
        branchSql = ' AND 1=0';
    } else if (branchId !== undefined) {
        branchSql = ` AND ss._branch_id = $${idx}`;
        params.push(Number(branchId));
        idx += 1;
    }

    let searchSql = '';
    const trimmedQ = String(q || '').trim();
    if (trimmedQ) {
        searchSql = ` AND (UPPER(COALESCE(b.code, ss.code, '')) LIKE UPPER($${idx})
                        OR UPPER(COALESCE(b.name, '')) LIKE UPPER($${idx}))`;
        params.push(`%${trimmedQ}%`);
        idx += 1;
    }

    const orderClause = SHOWROOM_RANGE_SORTS[sortBy] || SHOWROOM_RANGE_SORTS.value_desc;

    /* Aggregated per-branch CTE — single source of truth for both the
     * count/rangeTotal query and the paginated rows query. Includes the
     * active search filter so paginated rows reflect what the user
     * searched for. */
    const baseCte = `
        WITH per_branch AS (
            SELECT
                ss._branch_id                                        AS _branch_id,
                COALESCE(b.code, ss.code, '—')                       AS branch_code,
                COALESCE(b.name, '')                                 AS branch_name,
                COALESCE(SUM(ss.finalsalepricewithtax), 0)::float    AS value,
                COUNT(DISTINCT ss.invno)::int                        AS bills,
                COUNT(*)::int                                        AS pieces,
                CASE WHEN COUNT(DISTINCT ss.invno) > 0
                     THEN COALESCE(SUM(ss.finalsalepricewithtax), 0)
                          / COUNT(DISTINCT ss.invno)
                     ELSE 0 END::float                                AS avg_ticket
              FROM sales.transactions ss
         LEFT JOIN branches b ON b.id = ss._branch_id
             WHERE ss.sale_date >= $1 AND ss.sale_date <= $2
               ${bs.sql}
               ${branchSql}
               ${searchSql}
             GROUP BY ss._branch_id, b.code, ss.code, b.name
        )`;

    /* Searched summary — `total` is "# of showrooms matching the search". */
    const searchedSummarySql = `
        ${baseCte}
        SELECT
            COUNT(*)::int                       AS total,
            COALESCE(SUM(value),  0)::float     AS total_value,
            COALESCE(SUM(bills),  0)::int       AS total_bills,
            COALESCE(SUM(pieces), 0)::int       AS total_pieces
          FROM per_branch`;

    /* Grand summary — identical CTE but with no searchSql appended.
     * Drives `rangeTotal` so ratio_pct denominators stay stable across
     * search-narrowed views. Uses `grandParams` (search %q% not pushed). */
    const grandCte = `
        WITH per_branch AS (
            SELECT
                ss._branch_id                                        AS _branch_id,
                COALESCE(SUM(ss.finalsalepricewithtax), 0)::float    AS value,
                COUNT(DISTINCT ss.invno)::int                        AS bills,
                COUNT(*)::int                                        AS pieces
              FROM sales.transactions ss
         LEFT JOIN branches b ON b.id = ss._branch_id
             WHERE ss.sale_date >= $1 AND ss.sale_date <= $2
               ${bs.sql}
             GROUP BY ss._branch_id
        )`;
    const grandSummarySql = `
        ${grandCte}
        SELECT
            COALESCE(SUM(value),  0)::float     AS total_value,
            COALESCE(SUM(bills),  0)::int       AS total_bills,
            COALESCE(SUM(pieces), 0)::int       AS total_pieces
          FROM per_branch`;

    /* Visible page only. */
    const offset = Math.max(0, (Number(page) - 1) * Number(perPage));
    const rowsSql = `
        ${baseCte}
        SELECT *
          FROM per_branch
         ORDER BY ${orderClause}
         LIMIT $${idx} OFFSET $${idx + 1}`;

    const [searchedSummaryRes, grandSummaryRes, rowsRes] = await Promise.all([
        pool.query(searchedSummarySql, params),
        pool.query(grandSummarySql, grandParams),
        pool.query(rowsSql, [...params, Number(perPage), offset]),
    ]);

    const searchedSummary = searchedSummaryRes.rows[0] || {};
    const grandSummary    = grandSummaryRes.rows[0]    || {};
    /* rangeTotal uses GRAND values so ratio_pct = "share of the whole
     * network the user can see", not "share of the search result". */
    const rangeTotalValue  = Number(grandSummary.total_value)  || 0;
    const rangeTotalBills  = Number(grandSummary.total_bills)  || 0;
    const rangeTotalPieces = Number(grandSummary.total_pieces) || 0;

    /* Per-branch × main_category breakdown — only fetched for the
     * visible page's branch IDs to keep the second query cheap. */
    const branchIds = rowsRes.rows
        .map((r) => Number(r._branch_id))
        .filter((id) => Number.isFinite(id));

    const catByBranch = new Map();
    if (branchIds.length > 0) {
        /* Re-use the same date + search filters so the per-branch slice
         * mirrors the visible row exactly. branchScope is irrelevant
         * here because we're already constraining to specific IDs from
         * the already-scoped page. */
        const catParams = [range.from, range.to, branchIds];
        let cIdx = 4;
        let catSearchSql = '';
        if (trimmedQ) {
            catSearchSql = ` AND (UPPER(COALESCE(b.code, ss.code, '')) LIKE UPPER($${cIdx})
                                OR UPPER(COALESCE(b.name, '')) LIKE UPPER($${cIdx}))`;
            catParams.push(`%${trimmedQ}%`);
            cIdx += 1;
        }
        const catSql = `
            SELECT
                ss._branch_id                                        AS _branch_id,
                COALESCE(ss._main_category, 'others')                AS slug,
                COALESCE(SUM(ss.finalsalepricewithtax), 0)::float    AS value,
                COUNT(*)::int                                        AS pieces
              FROM sales.transactions ss
         LEFT JOIN branches b ON b.id = ss._branch_id
             WHERE ss.sale_date >= $1 AND ss.sale_date <= $2
               AND ss._branch_id = ANY($3::int[])
               ${catSearchSql}
             GROUP BY ss._branch_id, COALESCE(ss._main_category, 'others')`;
        const catRes = await pool.query(catSql, catParams);
        for (const r of catRes.rows) {
            const bid = Number(r._branch_id);
            if (!catByBranch.has(bid)) catByBranch.set(bid, {});
            catByBranch.get(bid)[r.slug] = {
                value:  Number(r.value)  || 0,
                pieces: Number(r.pieces) || 0,
            };
        }
    }

    const round1 = (n) => Number((n).toFixed(1));

    const rows = rowsRes.rows.map((r) => {
        const value = Number(r.value) || 0;
        const bid   = Number(r._branch_id);
        const catMap = catByBranch.get(bid) || {};
        /* Always emit all 4 canonical slugs in the canonical order so
         * the frontend can render stacked bars / pie wedges without
         * defensive checks. Zero-stuffed for branches that have no
         * activity in a given category. */
        const byCategory = CATEGORY_SLUGS.map((slug) => {
            const v = catMap[slug]?.value  || 0;
            const p = catMap[slug]?.pieces || 0;
            return {
                slug,
                value:  v,
                pieces: p,
                pct:    value > 0 ? round1((v / value) * 100) : 0,
            };
        });
        return {
            _branch_id: Number.isFinite(bid) ? bid : null,
            branch_code: r.branch_code,
            branch_name: r.branch_name,
            value,
            bills:      Number(r.bills)  || 0,
            pieces:     Number(r.pieces) || 0,
            avg_ticket: Math.round(Number(r.avg_ticket) || 0),
            ratio_pct:  rangeTotalValue > 0
                ? round1((value / rangeTotalValue) * 100) : 0,
            by_category: byCategory,
        };
    });

    return {
        total:   Number(searchedSummary.total) || 0, /* matching-rows count (after search) */
        page:    Number(page),
        perPage: Number(perPage),
        rangeTotal: {                                /* grand totals — NOT filtered by search; ratio denominator */
            value:  rangeTotalValue,
            bills:  rangeTotalBills,
            pieces: rangeTotalPieces,
        },
        rows,                                        /* matched rows (ratio_pct already computed) */
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   SHOWROOM-BY-RANGE — multi-sheet XLSX export.

   Re-uses showroomsByRange with a single huge page so every matching
   showroom lands on the workbook (sales has at most a few hundred
   branches — 999999 is well above any realistic count).

   Sheets:
     - Overall      One row per showroom, totals + per-category split
     - By Category  Same showrooms, one row each per main_category
                    (gold-plain, diamond-jewellery, pjws, others)

   Returns { buffer, filename, contentType } so the controller can pipe
   the binary straight to the client.
   ═══════════════════════════════════════════════════════════════════════ */
export const showroomsByRangeExportXlsx = async ({
    user, from, to, q = '', sortBy = 'value_desc',
} = {}) => {
    /* One page big enough to swallow every matching showroom. Showrooms
     * are at most in the hundreds — 999999 ≫ any realistic count. */
    const PER_PAGE = 999999;

    const data = await showroomsByRange({
        user, from, to, q, sortBy,
        page: 1, perPage: PER_PAGE,
    });

    const rows = data.rows || [];

    /* Canonical slug → friendly label for the per-category columns. */
    const CAT_LABEL = {
        'gold-plain':        'Gold',
        'diamond-jewellery': 'Diamond',
        'pjws':              'PJWS',
        'others':            'Others',
    };

    /* Helper — pull the per-category value for a row by canonical slug. */
    const catValue = (r, slug) => {
        const hit = (r.by_category || []).find((c) => c.slug === slug);
        return hit ? Number(hit.value) || 0 : 0;
    };
    const catPieces = (r, slug) => {
        const hit = (r.by_category || []).find((c) => c.slug === slug);
        return hit ? Number(hit.pieces) || 0 : 0;
    };

    const workbook = XLSX.utils.book_new();

    /* ── Sheet 1: Overall ─────────────────────────────────────────────
       Full showroom list with totals + per-category value columns. */
    const overallHeaders = [
        'Code', 'Name', 'Total ₹', 'Bills', 'Pieces',
        'Avg Ticket ₹', 'Share %',
        'Gold ₹', 'Diamond ₹', 'PJWS ₹', 'Others ₹',
    ];

    const overallRows = rows.map((r) => [
        r.branch_code,
        r.branch_name,
        Number(r.value)      || 0,
        Number(r.bills)      || 0,
        Number(r.pieces)     || 0,
        Number(r.avg_ticket) || 0,
        Number(r.ratio_pct)  || 0,
        catValue(r, 'gold-plain'),
        catValue(r, 'diamond-jewellery'),
        catValue(r, 'pjws'),
        catValue(r, 'others'),
    ]);

    const overallAoa = [overallHeaders, ...overallRows];
    if (overallRows.length === 0) {
        overallAoa.push(['No showrooms in this range for the current filters.']);
    }

    const wsOverall = XLSX.utils.aoa_to_sheet(overallAoa);
    wsOverall['!cols'] = [
        { wch: 12 },  // Code
        { wch: 36 },  // Name
        { wch: 18 },  // Total
        { wch: 10 },  // Bills
        { wch: 10 },  // Pieces
        { wch: 16 },  // Avg Ticket
        { wch: 10 },  // Share %
        { wch: 16 },  // Gold
        { wch: 16 },  // Diamond
        { wch: 16 },  // PJWS
        { wch: 16 },  // Others
    ];
    XLSX.utils.book_append_sheet(workbook, wsOverall, 'Overall');

    /* ── Sheet 2: By Category ─────────────────────────────────────────
       Same showroom list, but each branch contributes one row per main
       category. Lets the user slice by category in Excel. */
    const byCatHeaders = [
        'Code', 'Name', 'Category', 'Value ₹', 'Pieces', 'Share of Showroom %',
    ];

    const byCatRows = [];
    for (const r of rows) {
        const totalValue = Number(r.value) || 0;
        for (const slug of CATEGORY_SLUGS) {
            const v = catValue(r, slug);
            const p = catPieces(r, slug);
            byCatRows.push([
                r.branch_code,
                r.branch_name,
                CAT_LABEL[slug] || slug,
                v,
                p,
                totalValue > 0 ? Number(((v / totalValue) * 100).toFixed(1)) : 0,
            ]);
        }
    }

    const byCatAoa = [byCatHeaders, ...byCatRows];
    if (byCatRows.length === 0) {
        byCatAoa.push(['No showrooms in this range for the current filters.']);
    }

    const wsByCat = XLSX.utils.aoa_to_sheet(byCatAoa);
    wsByCat['!cols'] = [
        { wch: 12 },  // Code
        { wch: 36 },  // Name
        { wch: 14 },  // Category
        { wch: 18 },  // Value
        { wch: 10 },  // Pieces
        { wch: 22 },  // Share of Showroom %
    ];
    XLSX.utils.book_append_sheet(workbook, wsByCat, 'By Category');

    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
    const fromTag = from || 'all';
    const toTag   = to   || 'now';
    const filename = `sales-showrooms-${fromTag}-to-${toTag}.xlsx`;

    return {
        buffer,
        filename,
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    };
};
