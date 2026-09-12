/* ───────────────────────────────────────────────────────────────────────
   CRM insights — customer-level analytics for CEO dashboards.

   Reads from existing views/matviews (never builds its own keys):
     - crm.v_customers          (walked-in registry, has unique_customer_id)
     - payments.v_bill_net      (per-bill net, joined to sales returns)

   Locked definitions live in docs/CONNECTION_AND_CONVERSION.md.
   If a query here disagrees with that doc, the doc wins.

   Endpoints:
     - dashboardOverview        — KPI tiles + branch grid + RSO leaderboard
     - nonConversionList        — walked-in but never bought (paginated)
     - returnsAnalysis          — return KPIs + top returners + full-bill list
     - conversionFunnel         — walk-in cohort × conversion in 7/30/90/365d
     - customerProfile          — single customer 360 (bills, returns, mix)

   Branch scope: super_admin/admin see ALL; others restricted to
   user.branch_ids — applied via branchScope() against the relevant
   _branch_id / branch_id column.
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';

/* ─── Helpers ─────────────────────────────────────────────────────── */

const todayIST = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

/** Default to current FY (Apr–Mar) if no range passed. */
const fyDefault = () => {
    const t = todayIST();
    const [y, m] = t.split('-').map(Number);
    const fyStart = m >= 4 ? `${y}-04-01` : `${y - 1}-04-01`;
    return { from: fyStart, to: t };
};

const dateRangeBounds = (from, to) => {
    if (from && to) return { from, to };
    const def = fyDefault();
    return { from: from || def.from, to: to || def.to };
};

/** Branch scope filter — `columnExpr` is the SQL expression that holds
 *  the branch_id (e.g. 'c.branch_id', 'b._branch_id'). */
const branchScope = (user, startIdx, columnExpr) => {
    if (!user || ['super_admin', 'admin'].includes(user.role)) {
        return { sql: '', params: [], nextIdx: startIdx };
    }
    const ids = Array.isArray(user.branch_ids)
        ? user.branch_ids.map(Number).filter(Boolean) : [];
    if (!ids.length) return { sql: 'AND 1=0', params: [], nextIdx: startIdx };
    return {
        sql: `AND ${columnExpr} = ANY($${startIdx}::int[])`,
        params: [ids],
        nextIdx: startIdx + 1,
    };
};

const safePct = (num, den) =>
    den > 0 ? Number(((num / den) * 100).toFixed(1)) : 0;

/* ═══════════════════════════════════════════════════════════════════════
   1) DASHBOARD OVERVIEW
   ═══════════════════════════════════════════════════════════════════════ */
export const dashboardOverview = async ({ user, from, to } = {}) => {
    const range = dateRangeBounds(from, to);

    /* KPI tiles — windowed by walk-in date for funnel metrics;
     * windowed by bill_first_date for purchase metrics.
     *
     * Conversion rule (locked 2026-05-22):
     *   converted = has bill (payments.v_bill_net) OR is kitty-scheme member
     *
     * Kitty members pay into a recurring savings scheme — they're
     * committed customers even before redeeming the scheme into actual
     * jewellery. Treating them as non-conversion under-counts active
     * relationships. See docs/CONNECTION_AND_CONVERSION.md §4. */
    const bsCust = branchScope(user, 3, 'c.branch_id');
    const kpiSql = `
        WITH window_customers AS (
            SELECT c.unique_customer_id, c.kitty
              FROM crm.v_customers c
             WHERE c.created_date BETWEEN $1::date AND $2::date
               ${bsCust.sql}
        ),
        bill_buyers AS (
            SELECT DISTINCT b.unique_customer_id
              FROM payments.v_bill_net b
             WHERE b.unique_customer_id IS NOT NULL
        ),
        wc_flags AS (
            SELECT
                wc.unique_customer_id,
                wc.kitty                                            AS is_kitty,
                EXISTS (SELECT 1 FROM bill_buyers b
                         WHERE b.unique_customer_id = wc.unique_customer_id)
                                                                    AS has_bill
              FROM window_customers wc
        ),
        window_bills AS (
            SELECT b.*
              FROM payments.v_bill_net b
             WHERE b.bill_first_date BETWEEN $1::date AND $2::date
        )
        /* SIGN-BUG WORKAROUND: payments.v_bill_net has an upstream issue.
         * Sales return lines carry BOTH qty<0 AND price<0, so qty*price
         * is positive — which breaks net_corrected and is_fully_returned.
         * We compute return as SUM(sales_return_value) (already a positive
         * magnitude in the view), net as gross - return manually, and
         * detect full-returns via return >= gross. See
         * docs/CONNECTION_AND_CONVERSION.md §7a for the full note. */
        SELECT
            (SELECT COUNT(*)::int FROM wc_flags)                                                AS walked_in,
            (SELECT COUNT(*)::int FROM wc_flags WHERE has_bill OR is_kitty)                     AS converted,
            (SELECT COUNT(*)::int FROM wc_flags WHERE has_bill AND is_kitty)                    AS bill_and_kitty,
            (SELECT COUNT(*)::int FROM wc_flags WHERE has_bill AND NOT is_kitty)                AS bill_only,
            (SELECT COUNT(*)::int FROM wc_flags WHERE is_kitty AND NOT has_bill)                AS kitty_only,
            (SELECT COUNT(*)::int FROM window_bills)                                            AS bills,
            (SELECT COALESCE(SUM(gross_invoice_amt), 0)::float FROM window_bills)               AS gross_purchase_value,
            (SELECT COALESCE(SUM(sales_return_value), 0)::float FROM window_bills)              AS return_value,
            (SELECT COUNT(*)::int FROM window_bills WHERE has_return)                            AS bills_with_return,
            (SELECT COUNT(*)::int FROM window_bills
              WHERE has_return AND COALESCE(sales_return_value, 0) >= COALESCE(gross_invoice_amt, 0))
                                                                                                AS bills_fully_returned
    `;

    /* Branch grid — every showroom in the window.
     * Conversion = bill OR kitty (see KPI block above). */
    const bsBranch = branchScope(user, 3, 'b._branch_id');
    const branchGridSql = `
        WITH window_customers AS (
            SELECT c.unique_customer_id, c.branch_id, c.kitty
              FROM crm.v_customers c
             WHERE c.created_date BETWEEN $1::date AND $2::date
               ${branchScope(user, 3, 'c.branch_id').sql}
        ),
        buyer_set AS (
            SELECT DISTINCT b.unique_customer_id
              FROM payments.v_bill_net b
             WHERE b.unique_customer_id IS NOT NULL
        ),
        cust_per_branch AS (
            SELECT wc.branch_id,
                   COUNT(*)::int                                                       AS walked_in,
                   COUNT(*) FILTER (
                       WHERE wc.kitty = TRUE
                          OR EXISTS (SELECT 1 FROM buyer_set b
                                      WHERE b.unique_customer_id = wc.unique_customer_id)
                   )::int                                                              AS converted,
                   COUNT(*) FILTER (WHERE wc.kitty = TRUE)::int                        AS kitty_count
              FROM window_customers wc
             GROUP BY 1
        ),
        bills_per_branch AS (
            /* Manual net = gross - return (see sign-bug note above). */
            SELECT b._branch_id                                                        AS branch_id,
                   COUNT(*)::int                                                       AS bills,
                   COALESCE(SUM(b.gross_invoice_amt - b.sales_return_value), 0)::float AS net_value,
                   COALESCE(SUM(b.gross_invoice_amt), 0)::float                        AS gross_value,
                   COALESCE(SUM(b.sales_return_value), 0)::float                       AS return_value,
                   COUNT(*) FILTER (WHERE b.has_return)::int                           AS bills_with_return
              FROM payments.v_bill_net b
             WHERE b.bill_first_date BETWEEN $1::date AND $2::date
               ${bsBranch.sql}
             GROUP BY 1
        )
        SELECT
            COALESCE(c.branch_id, p.branch_id)                                         AS branch_id,
            COALESCE(br.code,    '—')                                                  AS code,
            COALESCE(br.name,    '')                                                   AS name,
            COALESCE(c.walked_in, 0)                                                   AS walked_in,
            COALESCE(c.converted, 0)                                                   AS converted,
            COALESCE(c.kitty_count, 0)                                                 AS kitty_count,
            COALESCE(p.bills, 0)                                                       AS bills,
            COALESCE(p.gross_value, 0)                                                 AS gross_value,
            COALESCE(p.net_value, 0)                                                   AS net_value,
            COALESCE(p.return_value, 0)                                                AS return_value,
            COALESCE(p.bills_with_return, 0)                                           AS bills_with_return
          FROM cust_per_branch c
     FULL OUTER JOIN bills_per_branch p ON p.branch_id = c.branch_id
     LEFT JOIN branches br                ON br.id = COALESCE(c.branch_id, p.branch_id)
         ORDER BY net_value DESC NULLS LAST
    `;

    /* RSO leaderboard — top 10 by conversion-attributed net value. */
    const bsRso = branchScope(user, 3, 'b._branch_id');
    const rsoSql = `
        SELECT
            COALESCE(NULLIF(TRIM(b.rso_name), ''), '(UNASSIGNED)')                     AS rso_name,
            b.rso_emp_code,
            COUNT(*)::int                                                              AS bills,
            COUNT(DISTINCT b.unique_customer_id)::int                                  AS customers,
            COALESCE(SUM(b.gross_invoice_amt - b.sales_return_value), 0)::float        AS net_value,
            COALESCE(SUM(b.sales_return_value), 0)::float                              AS return_value,
            COUNT(*) FILTER (WHERE b.has_return)::int                                  AS bills_with_return
          FROM payments.v_bill_net b
         WHERE b.bill_first_date BETWEEN $1::date AND $2::date
           ${bsRso.sql}
         GROUP BY 1, 2
         ORDER BY net_value DESC
         LIMIT 10
    `;

    const params = [range.from, range.to];
    const branchParams = [...params, ...bsCust.params, ...bsBranch.params];
    const rsoParams    = [...params, ...bsRso.params];
    const kpiParams    = [...params, ...bsCust.params];

    const [kpi, branchGrid, rsoBoard] = await Promise.all([
        pool.query(kpiSql, kpiParams),
        pool.query(branchGridSql, branchParams),
        pool.query(rsoSql, rsoParams),
    ]);

    const t = kpi.rows[0] || {};
    const walkedIn  = Number(t.walked_in)  || 0;
    const converted = Number(t.converted)  || 0;

    const grossT  = Number(t.gross_purchase_value) || 0;
    const returnT = Number(t.return_value)         || 0;
    const netT    = grossT - returnT;

    const billOnly      = Number(t.bill_only)      || 0;
    const kittyOnly     = Number(t.kitty_only)     || 0;
    const billAndKitty  = Number(t.bill_and_kitty) || 0;

    return {
        range,
        kpis: {
            walked_in:            walkedIn,
            converted:            converted,
            conversion_pct:       safePct(converted, walkedIn),
            non_conversion:       Math.max(walkedIn - converted, 0),
            /* Conversion breakdown — CEO can see "kitty-only" as an
             * opportunity segment (they're paying-in but haven't yet
             * redeemed for actual jewellery). */
            bill_only:            billOnly,
            kitty_only:           kittyOnly,
            bill_and_kitty:       billAndKitty,
            kitty_total:          kittyOnly + billAndKitty,
            bill_total:           billOnly  + billAndKitty,
            bills:                Number(t.bills) || 0,
            gross_purchase_value: grossT,
            net_purchase_value:   netT,
            return_value:         returnT,
            return_pct:           safePct(returnT, grossT),
            bills_with_return:    Number(t.bills_with_return)    || 0,
            bills_fully_returned: Number(t.bills_fully_returned) || 0,
        },
        branches: branchGrid.rows.map((r) => {
            const gross = Number(r.gross_value)  || 0;
            const ret   = Number(r.return_value) || 0;
            return {
                branch_id:         r.branch_id,
                code:              r.code,
                name:              r.name,
                walked_in:         Number(r.walked_in)         || 0,
                converted:         Number(r.converted)         || 0,
                kitty_count:       Number(r.kitty_count)       || 0,
                conversion_pct:    safePct(Number(r.converted), Number(r.walked_in)),
                bills:             Number(r.bills)             || 0,
                gross_value:       gross,
                net_value:         Number(r.net_value) || (gross - ret),
                return_value:      ret,
                return_pct:        safePct(ret, gross),
                bills_with_return: Number(r.bills_with_return) || 0,
            };
        }),
        rsos: rsoBoard.rows.map((r) => ({
            rso_name:          r.rso_name,
            rso_emp_code:      r.rso_emp_code,
            bills:             Number(r.bills)             || 0,
            customers:         Number(r.customers)         || 0,
            net_value:         Number(r.net_value)         || 0,
            return_value:      Number(r.return_value)      || 0,
            bills_with_return: Number(r.bills_with_return) || 0,
        })),
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   2) NON-CONVERSION LIST — walked-in, never bought (actionable for CRM team)
   ═══════════════════════════════════════════════════════════════════════ */
export const nonConversionList = async ({
    user, from, to,
    page = 1, perPage = PAGINATION_PAGE_SIZE, q = '',
    branchId = null, rso = '',
} = {}) => {
    const range = dateRangeBounds(from, to);
    const offset = (Math.max(1, page) - 1) * Math.max(1, perPage);

    const params = [range.from, range.to];
    let idx = 3;
    let extra = '';

    const bs = branchScope(user, idx, 'c.branch_id');
    extra += ` ${bs.sql}`;
    params.push(...bs.params);
    idx = bs.nextIdx;

    if (branchId) {
        extra += ` AND c.branch_id = $${idx}`;
        params.push(Number(branchId));
        idx += 1;
    }
    if (rso) {
        extra += ` AND LOWER(c.rso_name) = LOWER($${idx})`;
        params.push(rso);
        idx += 1;
    }
    if (q) {
        extra += ` AND (
            LOWER(c.customer_name) LIKE LOWER($${idx})
            OR c.mobile LIKE $${idx}
            OR c.customer_id = $${idx + 1}
        )`;
        params.push(`%${q}%`);
        params.push(q);
        idx += 2;
    }

    /* Non-conversion = walked-in AND no bill AND not in a kitty scheme.
     * Kitty members are committed customers (paying into a scheme), so
     * excluding them keeps this list focused on cold leads who actually
     * need follow-up. See docs/CONNECTION_AND_CONVERSION.md §4. */
    const baseSql = `
        FROM crm.v_customers c
        WHERE c.created_date BETWEEN $1::date AND $2::date
          ${extra}
          AND COALESCE(c.kitty, FALSE) = FALSE
          AND NOT EXISTS (
              SELECT 1 FROM payments.v_bill_net b
               WHERE b.unique_customer_id = c.unique_customer_id
          )
    `;

    const countSql = `SELECT COUNT(*)::int AS total ${baseSql}`;
    const listSql = `
        SELECT
            c.unique_customer_id,
            c.customer_id,
            c.customer_name,
            c.mobile,
            c.email,
            c.branch_id,
            c.branch_code,
            c.branch_name,
            c.rso_name,
            c.rso_emp_code,
            c.created_date,
            (CURRENT_DATE - c.created_date)::int AS days_since_walkin
        ${baseSql}
        ORDER BY c.created_date DESC
        LIMIT $${idx} OFFSET $${idx + 1}
    `;
    const listParams = [...params, perPage, offset];

    const [count, list] = await Promise.all([
        pool.query(countSql, params),
        pool.query(listSql, listParams),
    ]);

    return {
        range,
        total: count.rows[0]?.total || 0,
        page,
        perPage,
        rows: list.rows,
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   3) RETURNS ANALYSIS
   ═══════════════════════════════════════════════════════════════════════ */
export const returnsAnalysis = async ({
    user,
    from,
    to,
    page = 1,
    perPage = PAGINATION_PAGE_SIZE,
} = {}) => {
    const range = dateRangeBounds(from, to);

    const bs = branchScope(user, 3, 'b._branch_id');
    const params = [range.from, range.to, ...bs.params];
    const pageParamIdx = params.length + 1;
    const offset = (page - 1) * perPage;

    /* Sign-bug workaround: sales_return_value is already +ve magnitude;
     * compute net manually as gross - return; detect full-return via
     * (return ≥ gross) since the view's is_fully_returned flag is broken. */
    const kpiSql = `
        SELECT
            COUNT(*) FILTER (WHERE b.has_return)::int                                                AS bills_with_return,
            COUNT(*) FILTER (WHERE b.has_return
                              AND COALESCE(b.sales_return_value, 0) >= COALESCE(b.gross_invoice_amt, 0))::int
                                                                                                     AS bills_fully_returned,
            COUNT(*) FILTER (WHERE b.has_return
                              AND COALESCE(b.sales_return_value, 0) < COALESCE(b.gross_invoice_amt, 0))::int
                                                                                                     AS bills_partial_return,
            COALESCE(SUM(b.sales_return_value), 0)::float                                            AS return_value,
            COALESCE(SUM(b.gross_invoice_amt), 0)::float                                             AS gross_value,
            COUNT(DISTINCT b.unique_customer_id) FILTER (WHERE b.has_return)::int                    AS returners,
            COUNT(DISTINCT b.unique_customer_id) FILTER (WHERE b.has_return
                              AND COALESCE(b.sales_return_value, 0) >= COALESCE(b.gross_invoice_amt, 0))::int
                                                                                                     AS full_returners
          FROM payments.v_bill_net b
         WHERE b.bill_first_date BETWEEN $1::date AND $2::date
           ${bs.sql}
    `;

    const topReturnersSql = `
        SELECT
            b.unique_customer_id,
            b.customer_id,
            b.customer_name,
            b.branch_code,
            COUNT(*) FILTER (WHERE b.has_return)::int                                                AS return_bills,
            COUNT(*)::int                                                                            AS total_bills,
            COALESCE(SUM(b.sales_return_value), 0)::float                                            AS total_return_value,
            COALESCE(SUM(b.gross_invoice_amt - b.sales_return_value), 0)::float                      AS lifetime_net_purchase
          FROM payments.v_bill_net b
         WHERE b.bill_first_date BETWEEN $1::date AND $2::date
           AND b.unique_customer_id IS NOT NULL
           ${bs.sql}
         GROUP BY 1, 2, 3, 4
        HAVING COUNT(*) FILTER (WHERE b.has_return) > 0
         ORDER BY total_return_value DESC NULLS LAST
         LIMIT 50
    `;

    const fullReturnsWhere = `b.bill_first_date BETWEEN $1::date AND $2::date
           AND b.has_return = TRUE
           AND COALESCE(b.sales_return_value, 0) >= COALESCE(b.gross_invoice_amt, 0)
           ${bs.sql}`;

    const fullReturnsCountSql = `
        SELECT COUNT(*)::int AS total,
               COALESCE(MAX(b.sales_return_value), 0)::float AS largest_return
          FROM payments.v_bill_net b
         WHERE ${fullReturnsWhere}
    `;

    const fullReturnsSql = `
        SELECT
            b.unique_bill_id,
            b.invoice_no,
            b.customer_id,
            b.customer_name,
            b.branch_code,
            b.bill_first_date,
            b.gross_invoice_amt::float                                                            AS gross_amt,
            b.sales_return_value::float                                                           AS return_amt,
            (b.gross_invoice_amt - b.sales_return_value)::float                                   AS net_amt,
            b.rso_name
          FROM payments.v_bill_net b
         WHERE ${fullReturnsWhere}
         ORDER BY return_amt DESC NULLS LAST, b.bill_first_date DESC, b.unique_bill_id
         LIMIT $${pageParamIdx} OFFSET $${pageParamIdx + 1}
    `;

    const [kpi, top, fullCount, full] = await Promise.all([
        pool.query(kpiSql, params),
        pool.query(topReturnersSql, params),
        pool.query(fullReturnsCountSql, params),
        pool.query(fullReturnsSql, [...params, perPage, offset]),
    ]);

    const k = kpi.rows[0] || {};
    const gross  = Number(k.gross_value)  || 0;
    const ret    = Number(k.return_value) || 0;
    const fullTotal = Number(fullCount.rows[0]?.total) || 0;
    return {
        range,
        kpis: {
            bills_with_return:    Number(k.bills_with_return)    || 0,
            bills_fully_returned: Number(k.bills_fully_returned) || 0,
            bills_partial_return: Number(k.bills_partial_return) || 0,
            return_value:         ret,
            gross_value:          gross,
            net_value:            gross - ret,
            return_pct:           safePct(ret, gross),
            returners:            Number(k.returners)            || 0,
            full_returners:       Number(k.full_returners)       || 0,
        },
        top_returners:  top.rows,
        full_bill_returns: full.rows,
        full_bill_pagination: {
            page,
            perPage,
            total: fullTotal,
            pages: Math.max(1, Math.ceil(fullTotal / perPage)),
            largest_return: Number(fullCount.rows[0]?.largest_return) || 0,
        },
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   4) CONVERSION FUNNEL — cohort by walk-in month × conversion in 7/30/90/365d
   ═══════════════════════════════════════════════════════════════════════ */
export const conversionFunnel = async ({ user, from, to } = {}) => {
    const range = dateRangeBounds(from, to);

    const bs = branchScope(user, 3, 'c.branch_id');
    const params = [range.from, range.to, ...bs.params];

    /* Cohort by walk-in month. Time-buckets (7/30/90/365 d) measure
     * BILL conversion only — kitty has no "purchase date" we can put
     * on a time axis. But `ever_converted` and the kitty/bill split
     * include kitty too so the overall percentages reconcile with the
     * dashboard. */
    const cohortSql = `
        WITH cohort AS (
            SELECT c.unique_customer_id,
                   c.created_date,
                   c.kitty,
                   to_char(date_trunc('month', c.created_date), 'YYYY-MM') AS walkin_month
              FROM crm.v_customers c
             WHERE c.created_date BETWEEN $1::date AND $2::date
               ${bs.sql}
        ),
        first_bill AS (
            SELECT b.unique_customer_id,
                   MIN(b.bill_first_date) AS first_bill_date
              FROM payments.v_bill_net b
             WHERE b.unique_customer_id IS NOT NULL
             GROUP BY 1
        ),
        cohort_x_bill AS (
            SELECT c.*, fb.first_bill_date,
                   (fb.first_bill_date - c.created_date) AS days_to_first
              FROM cohort c
         LEFT JOIN first_bill fb ON fb.unique_customer_id = c.unique_customer_id
        )
        SELECT
            walkin_month,
            COUNT(*)::int                                                       AS walked_in,
            COUNT(*) FILTER (WHERE first_bill_date IS NOT NULL OR kitty = TRUE)::int
                                                                                AS ever_converted,
            COUNT(*) FILTER (WHERE first_bill_date IS NOT NULL)::int            AS bill_converted,
            COUNT(*) FILTER (WHERE kitty = TRUE AND first_bill_date IS NULL)::int
                                                                                AS kitty_only,
            COUNT(*) FILTER (WHERE days_to_first BETWEEN 0 AND 7)::int          AS conv_7d,
            COUNT(*) FILTER (WHERE days_to_first BETWEEN 0 AND 30)::int         AS conv_30d,
            COUNT(*) FILTER (WHERE days_to_first BETWEEN 0 AND 90)::int         AS conv_90d,
            COUNT(*) FILTER (WHERE days_to_first BETWEEN 0 AND 365)::int        AS conv_365d
          FROM cohort_x_bill
         GROUP BY 1
         ORDER BY 1
    `;

    /* Histogram now has a separate 'kitty_only' bucket so the CEO can see
     * those committed-but-unredeemed customers at a glance. */
    const histogramSql = `
        WITH cohort AS (
            SELECT c.unique_customer_id, c.created_date, c.kitty
              FROM crm.v_customers c
             WHERE c.created_date BETWEEN $1::date AND $2::date
               ${bs.sql}
        ),
        first_bill AS (
            SELECT b.unique_customer_id, MIN(b.bill_first_date) AS first_bill_date
              FROM payments.v_bill_net b
             WHERE b.unique_customer_id IS NOT NULL
             GROUP BY 1
        )
        SELECT
            CASE
                WHEN fb.first_bill_date IS NULL AND c.kitty = TRUE          THEN 'kitty_only'
                WHEN fb.first_bill_date IS NULL                             THEN 'never'
                WHEN (fb.first_bill_date - c.created_date) < 0              THEN 'pre_walkin'
                WHEN (fb.first_bill_date - c.created_date) = 0              THEN 'same_day'
                WHEN (fb.first_bill_date - c.created_date) <= 7             THEN '1_to_7'
                WHEN (fb.first_bill_date - c.created_date) <= 30            THEN '8_to_30'
                WHEN (fb.first_bill_date - c.created_date) <= 90            THEN '31_to_90'
                WHEN (fb.first_bill_date - c.created_date) <= 365           THEN '91_to_365'
                ELSE '365_plus'
            END                                                             AS bucket,
            COUNT(*)::int                                                   AS n
          FROM cohort c
     LEFT JOIN first_bill fb ON fb.unique_customer_id = c.unique_customer_id
         GROUP BY 1
    `;

    const [cohort, histogram] = await Promise.all([
        pool.query(cohortSql, params),
        pool.query(histogramSql, params),
    ]);

    return {
        range,
        cohort: cohort.rows.map((r) => ({
            walkin_month:   r.walkin_month,
            walked_in:      Number(r.walked_in)      || 0,
            ever_converted: Number(r.ever_converted) || 0,
            bill_converted: Number(r.bill_converted) || 0,
            kitty_only:     Number(r.kitty_only)     || 0,
            conv_7d:        Number(r.conv_7d)        || 0,
            conv_30d:       Number(r.conv_30d)       || 0,
            conv_90d:       Number(r.conv_90d)       || 0,
            conv_365d:      Number(r.conv_365d)      || 0,
            pct_ever:       safePct(Number(r.ever_converted), Number(r.walked_in)),
            pct_30d:        safePct(Number(r.conv_30d),        Number(r.walked_in)),
            pct_90d:        safePct(Number(r.conv_90d),        Number(r.walked_in)),
        })),
        histogram: histogram.rows,
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   5) CUSTOMER PROFILE — single-customer 360
   ═══════════════════════════════════════════════════════════════════════ */
export const customerProfile = async ({ user, uniqueCustomerId } = {}) => {
    if (!uniqueCustomerId) throw new Error('uniqueCustomerId required');

    /* Identity card from crm.v_customers — may match more than one row
     * if the customer walked into multiple branches under same id pattern.
     * We dedupe to the latest. */
    const idSql = `
        SELECT c.*
          FROM crm.v_customers c
         WHERE c.unique_customer_id = $1
         ORDER BY c.last_synced_at DESC NULLS LAST
         LIMIT 1
    `;

    const billsSql = `
        SELECT
            b.unique_bill_id,
            b.invoice_no,
            b.bill_first_date,
            b.first_date,
            b.last_date,
            b.branch_code,
            b.branch_name,
            b.rso_name,
            b.rso_emp_code,
            b.gross_invoice_amt::float                            AS gross_amt,
            b.sales_return_value::float                           AS return_amt,
            (b.gross_invoice_amt - b.sales_return_value)::float   AS net_amt,
            b.total_paid::float                                   AS total_paid,
            b.has_return                                          AS sale_has_return,
            (b.has_return AND COALESCE(b.sales_return_value, 0) >= COALESCE(b.gross_invoice_amt, 0))
                                                                  AS sale_fully_returned,
            (b.has_return AND COALESCE(b.sales_return_value, 0) <  COALESCE(b.gross_invoice_amt, 0))
                                                                  AS is_partial_return,
            b.net_app::float    AS app,
            b.net_cash::float   AS cash,
            b.net_cc::float     AS cc,
            b.net_cheque::float AS cheque,
            b.net_cn::float     AS cn,
            b.net_credit::float AS credit,
            b.net_neft::float   AS neft,
            b.net_upi::float    AS upi,
            b.net_adv::float    AS adv,
            b.net_bok::float    AS bok,
            b.net_coa::float    AS coa,
            b.net_gep::float    AS gep,
            b.net_grn::float    AS grn,
            b.net_ibt::float    AS ibt,
            b.net_sep::float    AS sep,
            b.net_sls::float    AS sls
          FROM payments.v_bill_net b
         WHERE b.unique_customer_id = $1
         ORDER BY b.bill_first_date DESC NULLS LAST
    `;

    const lifetimeSql = `
        SELECT
            COUNT(*)::int                                                                              AS total_bills,
            COALESCE(SUM(b.gross_invoice_amt), 0)::float                                               AS lifetime_gross,
            COALESCE(SUM(b.sales_return_value), 0)::float                                              AS lifetime_return,
            COALESCE(SUM(b.gross_invoice_amt - b.sales_return_value), 0)::float                        AS lifetime_net,
            COUNT(*) FILTER (WHERE b.has_return)::int                                                  AS bills_with_return,
            COUNT(*) FILTER (WHERE b.has_return
                              AND COALESCE(b.sales_return_value, 0) >= COALESCE(b.gross_invoice_amt, 0))::int
                                                                                                       AS bills_fully_returned,
            MIN(b.bill_first_date)                                                                     AS first_purchase,
            MAX(b.bill_first_date)                                                                     AS last_purchase
          FROM payments.v_bill_net b
         WHERE b.unique_customer_id = $1
    `;

    /* Category mix uses sales lines (item-level) — for "kya kya kharida".
     * Splits gross (qty>0) vs return (qty<0) so display can show both. */
    const categoryMixSql = `
        SELECT
            COALESCE(s._main_category, 'others')                                                       AS cat,
            SUM(GREATEST(COALESCE(s.qty, 0), 0))::int                                                  AS pieces,
            /* Returned pieces were previously clamped away by the GREATEST
               above, so a fully-returned category still read as pieces sold.
               Reported separately; the value split already worked this way. */
            SUM(GREATEST(-COALESCE(s.qty, 0), 0))::int                                                 AS return_pieces,
            COALESCE(SUM(CASE WHEN s.qty > 0 THEN s.finalsalepricewithtax ELSE 0 END), 0)::float       AS gross_value,
            COALESCE(SUM(CASE WHEN s.qty < 0 THEN ABS(s.finalsalepricewithtax) ELSE 0 END), 0)::float  AS return_value
          FROM sales.v_transactions s
          JOIN payments.v_bill_net b ON b.unique_bill_id = s.unique_bill_id
         WHERE b.unique_customer_id = $1
         GROUP BY 1
         ORDER BY gross_value DESC NULLS LAST
    `;

    const [id, bills, lifetime, catMix] = await Promise.all([
        pool.query(idSql,         [uniqueCustomerId]),
        pool.query(billsSql,      [uniqueCustomerId]),
        pool.query(lifetimeSql,   [uniqueCustomerId]),
        pool.query(categoryMixSql, [uniqueCustomerId]),
    ]);

    if (!id.rows[0]) return null;

    /* Branch scope guard — non-admin can only view customers from their branches. */
    if (user && !['super_admin', 'admin'].includes(user.role)) {
        const allowed = Array.isArray(user.branch_ids) ? user.branch_ids.map(Number) : [];
        if (!allowed.includes(Number(id.rows[0].branch_id))) {
            const err = new Error('Forbidden — customer is outside your branch scope.');
            err.status = 403;
            throw err;
        }
    }

    return {
        identity: id.rows[0],
        lifetime: lifetime.rows[0] || {},
        bills:    bills.rows,
        category_mix: catMix.rows,
    };
};
