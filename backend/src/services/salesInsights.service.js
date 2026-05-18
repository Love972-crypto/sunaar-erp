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

import { pool } from '../config/db.js';
import { ensureSchema as ensureSalesSchema } from './salesStorage.service.js';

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
    return {
        sql: `AND ${columnPrefix}_branch_id = ANY($${startIdx}::int[])`,
        params: [ids],
        nextIdx: startIdx + 1,
    };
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
const buildWhere = (user, from, to, cat = null) => {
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
    const bs = branchScope(user, idx);
    sql += ` ${bs.sql}`;
    params.push(...bs.params);
    idx = bs.nextIdx;
    return { sql, params, nextIdx: idx };
};

/* ═══════════════════════════════════════════════════════════════════════
   COMPANY-WIDE OVERVIEW
   ═══════════════════════════════════════════════════════════════════════ */
export const overviewInsights = async ({ user, from, to } = {}) => {
    const range = dateRangeBounds(from, to);
    const { sql: whereSql, params } = buildWhere(user, range.from, range.to);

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
            COUNT(DISTINCT rsoname) FILTER (WHERE rsoname IS NOT NULL)::int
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

    /* Top RSOs by value */
    const rsoSql = `
        SELECT
            COALESCE(NULLIF(TRIM(rsoname), ''), '(UNASSIGNED)') AS name,
            COUNT(*)::int                                  AS pieces,
            COUNT(DISTINCT invno)::int                     AS bills,
            COALESCE(SUM(finalsalepricewithtax), 0)::float AS value
          FROM sales.transactions
         ${whereSql}
         GROUP BY 1
         ORDER BY value DESC
         LIMIT 10`;

    /* Monthly trend — last 13 months bucket by sale_date */
    const trendScope = branchScope(user, 3);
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
           ${trendScope.sql}
         GROUP BY 1, 2`;

    const [totals, cats, branches, rsos, trend, trendCat] = await Promise.all([
        pool.query(totalsSql, params),
        pool.query(catSql,    params),
        pool.query(branchSql, params),
        pool.query(rsoSql,    params),
        pool.query(trendSql,  [range.from, range.to, ...trendScope.params]),
        pool.query(trendCatSql, [range.from, range.to, ...trendScope.params]),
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

    const t = totals.rows[0] || {};
    const grandValue = Number(t.value) || 0;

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
            branches:  Number(t.branches) || 0,
            rsos:      Number(t.rsos)     || 0,
            tax:       Number(t.tax)      || 0,
            discount:  Number(t.discount) || 0,
            newCustRows:      Number(t.new_cust_rows)      || 0,
            existingCustRows: Number(t.existing_cust_rows) || 0,
        },
        categories,
        branches: branches.rows.map((b) => {
            const value = Number(b.value) || 0;
            return {
                branchId:  Number(b.branch_id) || null,
                code:      b.code,
                name:      b.name,
                pieces:    Number(b.pieces) || 0,
                value,
                pct:       pct(value),
                avgTicket: Number(b.avg_ticket) || 0,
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

/** Three same-day-of-month windows: this MTD, last-month-MTD, last-year-MTD.
 *  Used to compute MoM and YoY growth at category granularity.
 *  When `cat` is supplied, all queries are scoped to that main_category. */
export const pulseInsights = async ({ user, asOf, cat = null } = {}) => {
    /* asOf defaults to YESTERDAY in IST (today is partial — exclude). */
    const todayIST = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    let asOfStr = asOf || (() => {
        const [y, m, d] = todayIST.split('-').map(Number);
        const dt = new Date(Date.UTC(y, m - 1, d));
        dt.setUTCDate(dt.getUTCDate() - 1);
        return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth()+1).padStart(2,'0')}-${String(dt.getUTCDate()).padStart(2,'0')}`;
    })();

    const [y, m, d] = asOfStr.split('-').map(Number);

    /* Window 1 — this MTD: 1st of THIS month → asOf */
    const thisFrom = ymd(y, m, 1);
    const thisTo   = asOfStr;

    /* Window 2 — same MTD last month (clamped) */
    const lmY = m === 1 ? y - 1 : y;
    const lmM = m === 1 ? 12    : m - 1;
    const lmFrom = ymd(lmY, lmM, 1);
    const lmTo   = ymd(lmY, lmM, clampDay(lmY, lmM, d));

    /* Window 3 — same MTD last year (clamped) */
    const lyY = y - 1;
    const lyFrom = ymd(lyY, m, 1);
    const lyTo   = ymd(lyY, m, clampDay(lyY, m, d));

    /* Query one window — totals + per-category breakdown */
    const windowData = async (from, to) => {
        const { sql: whereSql, params } = buildWhere(user, from, to, cat);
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
            window: { from, to },
            totals: {
                pieces:    Number(t.pieces)     || 0,
                bills:     Number(t.bills)      || 0,
                value:     grandValue,
                avgTicket: Number(t.avg_ticket) || 0,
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

    const growth = {
        mom: {
            value:  pctDelta(thisMtd.totals.value,  lmMtd.totals.value),
            pieces: pctDelta(thisMtd.totals.pieces, lmMtd.totals.pieces),
            bills:  pctDelta(thisMtd.totals.bills,  lmMtd.totals.bills),
            byCategory: CATEGORY_SLUGS.map((slug) => {
                const a = thisMtd.byCategory.find((c) => c.slug === slug);
                const b = lmMtd.byCategory.find((c) => c.slug === slug);
                return { slug, pct: pctDelta(a?.value || 0, b?.value || 0) };
            }),
        },
        yoy: {
            value:  pctDelta(thisMtd.totals.value,  lyMtd.totals.value),
            pieces: pctDelta(thisMtd.totals.pieces, lyMtd.totals.pieces),
            bills:  pctDelta(thisMtd.totals.bills,  lyMtd.totals.bills),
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
        const { sql, params: ps } = buildWhere(user, from, to, cat);
        const r = await pool.query(
            `SELECT DISTINCT _branch_id FROM sales.transactions ${sql}
             AND _branch_id IS NOT NULL`, ps);
        return new Set(r.rows.map((x) => Number(x._branch_id)).filter(Boolean));
    };

    const totalsForBranches = async (from, to, branchIds) => {
        if (!branchIds.length) return { value: 0, pieces: 0, bills: 0 };
        const { sql, params: ps, nextIdx } = buildWhere(user, from, to, cat);
        const r = await pool.query(
            `SELECT COUNT(*)::int                                  AS pieces,
                    COUNT(DISTINCT invno)::int                     AS bills,
                    COALESCE(SUM(finalsalepricewithtax), 0)::float AS value
               FROM sales.transactions ${sql}
                AND _branch_id = ANY($${nextIdx}::int[])`,
            [...ps, branchIds]);
        const row = r.rows[0] || {};
        return {
            value:  Number(row.value)  || 0,
            pieces: Number(row.pieces) || 0,
            bills:  Number(row.bills)  || 0,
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

    const comparable = {
        mom: {
            branchCount: momIds.length,
            thisMtd: momThis,
            lmMtd:   momLm,
            growth:  {
                value:  pctDelta(momThis.value,  momLm.value),
                pieces: pctDelta(momThis.pieces, momLm.pieces),
                bills:  pctDelta(momThis.bills,  momLm.bills),
            },
        },
        yoy: {
            branchCount: yoyIds.length,
            thisMtd: yoyThis,
            lyMtd:   yoyLy,
            growth:  {
                value:  pctDelta(yoyThis.value,  yoyLy.value),
                pieces: pctDelta(yoyThis.pieces, yoyLy.pieces),
                bills:  pctDelta(yoyThis.bills,  yoyLy.bills),
            },
        },
    };

    return { asOf: asOfStr, cat, thisMtd, lmMtd, lyMtd, growth, comparable };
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
    groupExpr, displayName,
    page = 1, perPage = 20, q = '', sortBy = 'value',
    searchExprs = [],
    includeCategoryMix = false,
    includeCurrentBranch = false,
    branchCode = null,
} = {}) => {
    const range = dateRangeBounds(from, to);
    const { sql: whereSql, params, nextIdx } = buildWhere(user, range.from, range.to, cat);
    let where = whereSql;
    let idx   = nextIdx;
    const args = [...params];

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
                ${displayName}                                       AS name,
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
          GROUP BY ${groupExpr}, ${displayName}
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

export const rsoList = (args = {}) => paginatedList({
    ...args,
    groupExpr:   `COALESCE(NULLIF(TRIM(rsoname), ''), '(UNASSIGNED)')`,
    displayName: `COALESCE(NULLIF(TRIM(rsoname), ''), '(UNASSIGNED)')`,
    searchExprs: [`COALESCE(rsoname, '')`],
});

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
   RSO DETAIL — full performance profile for a single RSO across the
   selected range + 13-month trend (with main-category mix per month).
   Drives /sales/rso/:name page.
   ═══════════════════════════════════════════════════════════════════════ */
export const rsoDetail = async ({ user, name, from, to } = {}) => {
    if (!name) return null;
    const range  = dateRangeBounds(from, to);
    const rsoTrim = String(name).trim();

    /* WHERE for the selected range, scoped to this RSO name (case-insensitive). */
    const baseParams = [range.from, range.to, rsoTrim];
    let idx = 4;
    let where = `WHERE sale_date >= $1 AND sale_date <= $2
                 AND COALESCE(NULLIF(TRIM(rsoname), ''), '(UNASSIGNED)') = $3`;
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
           AND COALESCE(NULLIF(TRIM(ss.rsoname), ''), '(UNASSIGNED)') = $3
           ${bs.sql.replace(/_branch_id/g, 'ss._branch_id')}
         GROUP BY ss._branch_id, b.code, ss.code, b.name
         ORDER BY value DESC
    `, params);

    /* 13-month trend + main-category mix per month for this RSO. */
    const trendParams = [range.from, range.to, rsoTrim, ...bs.params];
    const trendRes = await pool.query(`
        SELECT
            to_char(date_trunc('month', sale_date), 'YYYY-MM') AS month,
            COUNT(*)::int                                  AS pieces,
            COUNT(DISTINCT invno)::int                     AS bills,
            COALESCE(SUM(finalsalepricewithtax), 0)::float AS value
          FROM sales.transactions
         WHERE sale_date >= (DATE_TRUNC('month', $1::date) - INTERVAL '12 months')
           AND sale_date <= $2::date
           AND COALESCE(NULLIF(TRIM(rsoname), ''), '(UNASSIGNED)') = $3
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
           AND COALESCE(NULLIF(TRIM(rsoname), ''), '(UNASSIGNED)') = $3
           ${bs.sql}
         GROUP BY 1, 2
    `, trendParams);

    /* Sub-category (cat) breakdown — top sellers for this RSO in the range. */
    const subRes = await pool.query(`
        SELECT COALESCE(NULLIF(TRIM(cat), ''), '(UNCLASSIFIED)') AS subcat,
               COUNT(*)::int                                  AS pieces,
               COALESCE(SUM(finalsalepricewithtax), 0)::float AS value
          FROM sales.transactions ${where} GROUP BY 1 ORDER BY value DESC LIMIT 50
    `, params);

    /* "Current showroom" — the RSO's most recent sale's branch (ALL-TIME,
     * not range-bounded — gives a true "where are they now" answer even
     * if range filters slice them out). */
    const cbBs = branchScope(user, 2);
    const cbParams = [rsoTrim, ...cbBs.params];
    const cbRes = await pool.query(`
        SELECT COALESCE(b.code, ss.code, '—')   AS code,
               COALESCE(b.name, '')             AS name,
               ss.sale_date                     AS last_sale_date
          FROM sales.transactions ss
     LEFT JOIN branches b ON b.id = ss._branch_id
         WHERE COALESCE(NULLIF(TRIM(ss.rsoname), ''), '(UNASSIGNED)') = $1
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

    return {
        name: rsoTrim,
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
            return { subcat: s.subcat, pieces: Number(s.pieces) || 0, value: v, pct: pct(v) };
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
            COUNT(DISTINCT ss.rsoname) FILTER (WHERE ss.rsoname IS NOT NULL)::int AS rsos,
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
         ${where} GROUP BY 1 ORDER BY value DESC LIMIT 50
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
    page = 1, perPage = 50,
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

export const saleAdjustmentsSummary = async ({
    user,
    from,
    to,
    detectedFrom,
    detectedTo,
    page = 1,
    perPage = 20,
} = {}) => {
    await ensureSalesSchema();
    const range = dateRangeBounds(from, to);
    const detected = dateRangeBounds(detectedFrom || detectedTo, detectedTo || detectedFrom);
    const params = [range.from, range.to, detected.from, detected.to];
    let idx = 5;
    let where = `
        WHERE a.sale_date >= $1 AND a.sale_date <= $2
          AND a.detected_business_date >= $3 AND a.detected_business_date <= $4
    `;

    const ids = Array.isArray(user?.branch_ids)
        ? user.branch_ids.map(Number).filter(Boolean) : [];
    if (user && !['super_admin', 'admin'].includes(user.role)) {
        if (!ids.length) {
            where += ' AND 1=0';
        } else {
            where += ` AND EXISTS (
                SELECT 1 FROM branches b
                 WHERE UPPER(b.code) = UPPER(a.code)
                   AND b.id = ANY($${idx}::int[])
            )`;
            params.push(ids);
            idx += 1;
        }
    }

    /* CRITICAL: dedupe to LATEST detection only per
     * (sale_date, invno, tagid, qty). The sale_adjustments table is
     * INSERT-only — every sync appends new diff rows. Without DISTINCT
     * ON the totals balloon (cumulative across syncs).  This is the
     * Option-A fix from docs/BACKDATE_EXPLAINED.md. */
    const dedupeCte = `
        WITH latest AS (
            SELECT DISTINCT ON (a.sale_date, a.invno, a.tagid, a.qty)
                   a.*
              FROM sales.sale_adjustments a
              ${where}
              ORDER BY a.sale_date, a.invno, a.tagid, a.qty, a.detected_at DESC
        )
    `;

    const headRes = await pool.query(`
        ${dedupeCte}
        SELECT
            COUNT(*)::int AS rows,
            COALESCE(SUM(delta_value), 0)::float AS delta_value,
            COALESCE(SUM(delta_value) FILTER (WHERE change_type = 'late_add'), 0)::float AS late_added_value,
            COALESCE(SUM(delta_value) FILTER (WHERE change_type = 'removed'), 0)::float AS removed_value,
            COALESCE(SUM(delta_value) FILTER (WHERE change_type = 'value_change'), 0)::float AS changed_value,
            COUNT(DISTINCT invno)::int AS bills,
            COUNT(DISTINCT sale_date)::int AS sale_dates
          FROM latest
    `, params);

    const offset = Math.max(0, (Number(page) - 1) * Number(perPage));
    const rowsRes = await pool.query(`
        ${dedupeCte}
        SELECT
            to_char(a.detected_business_date, 'YYYY-MM-DD') AS detected_business_date,
            to_char(a.sale_date, 'YYYY-MM-DD') AS sale_date,
            COALESCE(a.code, '-') AS code,
            a.change_type,
            COUNT(*)::int AS rows,
            COUNT(DISTINCT a.invno)::int AS bills,
            COALESCE(SUM(a.delta_value), 0)::float AS delta_value,
            MAX(a.detected_at) AS last_detected_at
          FROM latest a
         GROUP BY a.detected_business_date, a.sale_date, COALESCE(a.code, '-'), a.change_type
         ORDER BY a.detected_business_date DESC, a.sale_date DESC, ABS(COALESCE(SUM(a.delta_value), 0)) DESC
         LIMIT $${idx} OFFSET $${idx + 1}
    `, [...params, perPage, offset]);

    const countRes = await pool.query(`
        ${dedupeCte}
        SELECT COUNT(*)::int AS total
          FROM (
            SELECT 1
              FROM latest a
             GROUP BY a.detected_business_date, a.sale_date, COALESCE(a.code, '-'), a.change_type
          ) g
    `, params);
    const total = countRes.rows[0]?.total || 0;

    return {
        range,
        detected,
        page: Number(page),
        perPage: Number(perPage),
        total,
        pages: Math.max(1, Math.ceil(total / Number(perPage))),
        head: headRes.rows[0] || {},
        rows: rowsRes.rows,
    };
};

/** Per-bill / per-RSO breakdown for a single (sale_date, code) backdate
 *  group. Used by the expandable row in the Back-date Watch panel. */
export const saleAdjustmentsDrill = async ({
    user,
    saleDate,
    code,
    detectedFrom,
    detectedTo,
} = {}) => {
    await ensureSalesSchema();
    if (!saleDate || !code) return { rows: [] };
    const params = [saleDate, String(code).toUpperCase()];
    let idx = 3;
    let where = `
        WHERE a.sale_date = $1
          AND UPPER(COALESCE(a.code, '')) = $2
    `;
    if (detectedFrom) { where += ` AND a.detected_business_date >= $${idx}`; params.push(detectedFrom); idx += 1; }
    if (detectedTo)   { where += ` AND a.detected_business_date <= $${idx}`; params.push(detectedTo);   idx += 1; }

    /* Branch scope */
    const ids = Array.isArray(user?.branch_ids)
        ? user.branch_ids.map(Number).filter(Boolean) : [];
    if (user && !['super_admin', 'admin'].includes(user.role)) {
        if (!ids.length) where += ' AND 1=0';
        else {
            where += ` AND EXISTS (
                SELECT 1 FROM branches b
                 WHERE UPPER(b.code) = UPPER(a.code)
                   AND b.id = ANY($${idx}::int[])
            )`;
            params.push(ids);
            idx += 1;
        }
    }

    /* Per-bill + per-RSO net delta — DEDUPED to latest detection per
     * (sale_date, invno, tagid, qty) so cumulative inserts across syncs
     * don't inflate the numbers. */
    const r = await pool.query(`
        WITH latest AS (
            SELECT DISTINCT ON (a.sale_date, a.invno, a.tagid, a.qty)
                   a.*
              FROM sales.sale_adjustments a
              ${where}
              ORDER BY a.sale_date, a.invno, a.tagid, a.qty, a.detected_at DESC
        )
        SELECT
            a.invno,
            COALESCE(NULLIF(TRIM(COALESCE(a.new_rso, a.old_rso, '')), ''), '(UNASSIGNED)') AS rso,
            COUNT(*)::int                                       AS rows,
            COALESCE(SUM(a.delta_value), 0)::float              AS net,
            COALESCE(SUM(a.delta_value) FILTER (WHERE a.change_type = 'late_add'), 0)::float  AS added,
            COALESCE(SUM(a.delta_value) FILTER (WHERE a.change_type = 'removed'), 0)::float   AS removed,
            COALESCE(SUM(a.delta_value) FILTER (WHERE a.change_type = 'value_change'), 0)::float AS changed,
            MAX(a.detected_at) AS last_detected_at
          FROM latest a
          GROUP BY a.invno,
                   COALESCE(NULLIF(TRIM(COALESCE(a.new_rso, a.old_rso, '')), ''), '(UNASSIGNED)')
          ORDER BY ABS(SUM(a.delta_value)) DESC
          LIMIT 200
    `, params);

    return {
        saleDate, code,
        rows: r.rows.map((row) => ({
            invno:   row.invno,
            rso:     row.rso,
            rows:    Number(row.rows)    || 0,
            net:     Number(row.net)     || 0,
            added:   Number(row.added)   || 0,
            removed: Number(row.removed) || 0,
            changed: Number(row.changed) || 0,
            lastDetectedAt: row.last_detected_at,
        })),
    };
};

/** Tag-level drill-down (one row per sale line item). */
export const transactionsList = async ({
    user, from, to, cat = null,
    page = 1, perPage = 50, q = '',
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
