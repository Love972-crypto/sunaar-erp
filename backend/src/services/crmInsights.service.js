/* ───────────────────────────────────────────────────────────────────────
   CRM insights — customer-level analytics for CEO dashboards.

   Reads from existing views/matviews (never builds its own keys):
     - crm.v_customers          (walked-in registry, has unique_customer_id)
     - payments.v_bill_net      (per-bill net, joined to sales returns)

   Locked definitions live in docs/CONNECTION_AND_CONVERSION.md.
   If a query here disagrees with that doc, the doc wins.

   Rules every legacy analytic below follows (W2-04, W4-07, W5-09):
     - A bill belongs to a customer only through
       payments.v_bill_net.linked_unique_customer_id (exactly one customer
       key on the bill's documents). A bill carrying two customer keys, or
       none, converts nobody and counts for no customer.
     - Money stays PostgreSQL NUMERIC and reaches the API as strings.
     - Missing is not zero: an unknown count or amount is null (the UI shows
       "No data"), and a percentage over a zero or unknown base is null.
     - The dashboard showroom grid starts from the active roster
       (core.v_active_branches, is_active = TRUE), so a showroom with no
       figures still appears, labelled by coverage_state.

   Endpoints:
     - dashboardOverview        — KPI tiles + branch grid + RSO leaderboard
     - nonConversionList        — walked-in but never bought (paginated)
     - returnsAnalysis          — return KPIs + top returners + full-bill list
     - conversionFunnel         — walk-in cohort × conversion in 7/30/90/365d
     - customerProfile          — scope-first single-customer 360 summary:
                                  linked-bill totals, observed qualifying
                                  purchases, category mix and the summary
                                  parts (purchase, Kitty, follow-ups,
                                  segments, identifiers, occasions, dates,
                                  shared-mobile count, optional period);
                                  every part settles independently
     - callingContext           — scope-first identity + linked-document
                                  totals for operational screens (scheme
                                  calling); never bills, category mix,
                                  address, GST or contact fields

   Branch scope for the CEO dashboards: super_admin/admin see ALL; others
   restricted to user.branch_ids — applied via branchScope() against the
   relevant _branch_id / branch_id column. Customer-level reads use the
   shared customer scope builder in crmCustomer.service.js.
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
/* Contact masking and do-not-contact (W9-02): the policy lives in
   contactPrivacy.service.js (owner decisions OQ-05, OQ-06, OQ-17). */
import {
    contactMasked, contactRestrictionJsonSql, contactRestrictionOf, exactMobileSearch, exactMobileSql, maskContactFields,
    whatsappConsentJsonSql, whatsappConsentOf, withContactColumns, withWhatsappColumns,
} from './contactPrivacy.service.js';
import {
    comparableMobileSql, CUSTOMER_PROFILE_ROLES, customerPairsSql, customerRollup, customerScope,
    EFFECTIVE_BILL_NET_FROM, EFFECTIVE_BILLS_FROM, effectiveKittyFrom, ONE_RECORD_BASIS, rollupSetOf,
    isMissingCustomerTasks, isMissingRelation, linkedIdentity, mobileLast10Sql, positiveBranchIds, SALE_BILL_PREDICATE,
    withCustomerScope,
} from './crmCustomer.service.js';
import { withLinkOverrides } from './crmLinkOverrides.service.js';
import { validMisDate } from './crmCustomerMis.service.js';
import { rsoEmpNumber } from '../utils/rso.js';
import {
    classifyInactivity, customerPeriodSummarySql, customerPurchaseSummaries, effectiveHistoryStart, isCustomerKey,
    PURCHASE_HISTORY_BASIS, salesCoverageGapSql, salesHistoryStartConfig,
} from './customerPurchaseHistory.service.js';
import { billNetFreshnessFromNote, readBillNetFreshness } from './paymentsStorage.service.js';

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

/** A finite number, or null when the source value is missing or not numeric.
 *  Missing is never coerced to 0 (UNIFIED §7/§12). */
const finiteOrNull = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
};

/** NUMERIC money exactly as the driver returns it (text), or null when missing. */
const moneyOrNull = (value) => (value === null || value === undefined || value === '' ? null : value);

/** Sum of known counts, or null as soon as one part is unknown. */
const knownSum = (...values) => (values.some((value) => value === null)
    ? null
    : values.reduce((total, value) => total + value, 0));

/** Percentage to one decimal, or null when either side is unknown or the base
 *  is not positive: a zero base never reads as a misleading 0% (UNIFIED §4). */
const safePct = (num, den) => {
    const n = finiteOrNull(num);
    const d = finiteOrNull(den);
    return n !== null && d !== null && d > 0 ? Number(((n / d) * 100).toFixed(1)) : null;
};

/* What the registration figures of the dashboard, the non-conversion list
   and the conversion funnel rest on (owner decision OQ-03, W10-06): CRM
   customer IDs by crm.v_customers.created_date, never showroom visits. The
   legacy field names (walked_in, walkin_month, days_since_walkin) stay; each
   response names its basis so the page's basis note reads it (U261). */
export const REGISTRATION_BASIS = 'crm_customer_created_date';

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

    /* One branch scope for every dashboard statement. Wherever a statement
     * is scoped it names the SAME placeholder, $3 (the caller's branch ids),
     * whichever column it filters, so each statement binds [from, to, ...ids]:
     * three values for a scoped role, two for super_admin / admin and for a
     * role with no showroom (whose fragment is AND 1=0). Appending one copy
     * of the ids per scoped alias would bind more values than placeholders. */
    const scopeSql = (columnExpr) => branchScope(user, 3, columnExpr).sql;
    const params = [range.from, range.to, ...branchScope(user, 3, 'r.id').params];

    const kpiSql = `
        WITH window_customers AS (
            SELECT c.unique_customer_id, c.kitty
              FROM crm.v_customers c
             WHERE c.created_date BETWEEN $1::date AND $2::date
               ${scopeSql('c.branch_id')}
        ),
        bill_buyers AS (
            /* Linked bills only (W2-04): a bill carrying two customer keys,
             * or none, converts nobody. */
            SELECT DISTINCT b.linked_unique_customer_id AS unique_customer_id
              FROM payments.v_bill_net b
             WHERE b.linked_unique_customer_id IS NOT NULL
        ),
        wc_flags AS (
            SELECT
                wc.unique_customer_id,
                (wc.kitty IS TRUE)                                  AS is_kitty,
                EXISTS (SELECT 1 FROM bill_buyers bb
                         WHERE bb.unique_customer_id = wc.unique_customer_id)
                                                                    AS has_bill
              FROM window_customers wc
        ),
        window_bills AS (
            /* The caller's showrooms only, like the customer tiles. */
            SELECT b.gross_invoice_amt, b.sales_return_value, b.has_return
              FROM payments.v_bill_net b
             WHERE b.bill_first_date BETWEEN $1::date AND $2::date
               ${scopeSql('b._branch_id')}
        )
        /* SIGN-BUG WORKAROUND: payments.v_bill_net has an upstream issue.
         * Sales return lines carry BOTH qty<0 AND price<0, so qty*price
         * is positive — which breaks net_corrected and is_fully_returned.
         * We compute return as SUM(sales_return_value) (already a positive
         * magnitude in the view), net as gross - return manually, and
         * detect full-returns via return >= gross. See
         * docs/CONNECTION_AND_CONVERSION.md §7a for the full note.
         * Money stays NUMERIC; a window without bills sums to NULL, which the
         * API returns as null ("No data"), never 0. */
        SELECT
            (SELECT COUNT(*)::int FROM wc_flags)                                                AS walked_in,
            (SELECT COUNT(*)::int FROM wc_flags WHERE has_bill OR is_kitty)                     AS converted,
            (SELECT COUNT(*)::int FROM wc_flags WHERE has_bill AND is_kitty)                    AS bill_and_kitty,
            (SELECT COUNT(*)::int FROM wc_flags WHERE has_bill AND NOT is_kitty)                AS bill_only,
            (SELECT COUNT(*)::int FROM wc_flags WHERE is_kitty AND NOT has_bill)                AS kitty_only,
            (SELECT COUNT(*)::int FROM window_bills)                                            AS bills,
            (SELECT SUM(gross_invoice_amt)::numeric(18,2) FROM window_bills)                    AS gross_purchase_value,
            (SELECT SUM(sales_return_value)::numeric(18,2) FROM window_bills)                   AS return_value,
            (SELECT SUM(gross_invoice_amt - sales_return_value)::numeric(18,2) FROM window_bills)
                                                                                                AS net_purchase_value,
            (SELECT COUNT(*)::int FROM window_bills WHERE has_return)                            AS bills_with_return,
            (SELECT COUNT(*)::int FROM window_bills
              WHERE has_return AND COALESCE(sales_return_value, 0) >= COALESCE(gross_invoice_amt, 0))
                                                                                                AS bills_fully_returned
    `;

    /* Branch grid — every ACTIVE showroom in scope, whether or not it has
     * figures: a showroom with no data is never omitted and never 0 (AGENTS.md
     * checklist). Conversion = bill OR kitty (see KPI block above).
     *
     * The grid starts from the roster and LEFT JOINs the per-showroom customer
     * and bill facts with no COALESCE to 0, so a figure the window did not
     * observe stays NULL. Facts whose showroom is not on the active roster (a
     * deactivated showroom, or customers with no showroom) keep rows of their
     * own instead of being dropped. coverage_state says what a row rests on
     * (the Customer MIS showroom pattern):
     *   observed_source         customer IDs and bills observed
     *   customers_only          customer IDs observed, no bills in the window
     *   bills_only              bills observed, no customer IDs in the window
     *   no_observed_source      active and trading, nothing observed
     *   not_yet_trading         active_since falls after the window
     *   registered_not_trading  no active_since yet
     *   inactive_showroom       facts of a showroom that is no longer active
     *   unassigned_showroom     facts with no showroom */
    const branchGridSql = `
        WITH roster AS (
            /* ROSTER read: every active showroom in the caller's scope. */
            SELECT r.id, r.code, r.name, r.active_since
              FROM core.v_active_branches r
             WHERE r.is_active = TRUE
               ${scopeSql('r.id')}
        ),
        window_customers AS (
            SELECT c.unique_customer_id, c.branch_id, c.kitty
              FROM crm.v_customers c
             WHERE c.created_date BETWEEN $1::date AND $2::date
               ${scopeSql('c.branch_id')}
        ),
        buyer_set AS (
            /* Linked bills only (W2-04). */
            SELECT DISTINCT b.linked_unique_customer_id AS unique_customer_id
              FROM payments.v_bill_net b
             WHERE b.linked_unique_customer_id IS NOT NULL
        ),
        cust_per_branch AS (
            SELECT wc.branch_id,
                   COUNT(*)::int                                                       AS walked_in,
                   COUNT(*) FILTER (
                       WHERE wc.kitty IS TRUE
                          OR EXISTS (SELECT 1 FROM buyer_set bs
                                      WHERE bs.unique_customer_id = wc.unique_customer_id)
                   )::int                                                              AS converted,
                   COUNT(*) FILTER (WHERE wc.kitty IS TRUE)::int                       AS kitty_count
              FROM window_customers wc
             GROUP BY 1
        ),
        bills_per_branch AS (
            /* Manual net = gross - return (see sign-bug note above). */
            SELECT b._branch_id                                                        AS branch_id,
                   COUNT(*)::int                                                       AS bills,
                   SUM(b.gross_invoice_amt)::numeric(18,2)                             AS gross_value,
                   SUM(b.sales_return_value)::numeric(18,2)                            AS return_value,
                   SUM(b.gross_invoice_amt - b.sales_return_value)::numeric(18,2)      AS net_value,
                   COUNT(*) FILTER (WHERE b.has_return)::int                           AS bills_with_return
              FROM payments.v_bill_net b
             WHERE b.bill_first_date BETWEEN $1::date AND $2::date
               ${scopeSql('b._branch_id')}
             GROUP BY 1
        ),
        off_roster AS (
            /* Unclassified facts are kept, never dropped. */
            SELECT cpb.branch_id FROM cust_per_branch cpb
             WHERE NOT EXISTS (SELECT 1 FROM roster r WHERE r.id = cpb.branch_id)
            UNION
            SELECT bpb.branch_id FROM bills_per_branch bpb
             WHERE NOT EXISTS (SELECT 1 FROM roster r WHERE r.id = bpb.branch_id)
        ),
        grid AS (
            SELECT r.id AS branch_id, r.code, r.name, r.active_since, TRUE AS on_roster
              FROM roster r
            UNION ALL
            /* HISTORICAL label join: a deactivated showroom's past facts keep its name, so no is_active filter. */
            SELECT o.branch_id, h.code, h.name, NULL::date, FALSE
              FROM off_roster o
              LEFT JOIN core.branches h ON h.id = o.branch_id
        )
        SELECT
            g.branch_id,
            g.code,
            g.name,
            g.active_since::text                                                       AS active_since,
            g.on_roster,
            c.walked_in,
            c.converted,
            c.kitty_count,
            p.bills,
            p.gross_value,
            p.net_value,
            p.return_value,
            p.bills_with_return,
            CASE
                WHEN NOT g.on_roster AND g.branch_id IS NULL                 THEN 'unassigned_showroom'
                WHEN NOT g.on_roster                                         THEN 'inactive_showroom'
                WHEN c.walked_in IS NOT NULL AND p.bills IS NOT NULL         THEN 'observed_source'
                WHEN c.walked_in IS NOT NULL                                 THEN 'customers_only'
                WHEN p.bills IS NOT NULL                                     THEN 'bills_only'
                WHEN g.active_since IS NULL                                  THEN 'registered_not_trading'
                WHEN g.active_since > $2::date                               THEN 'not_yet_trading'
                ELSE 'no_observed_source'
            END                                                                        AS coverage_state
          FROM grid g
     LEFT JOIN cust_per_branch c  ON c.branch_id IS NOT DISTINCT FROM g.branch_id
     LEFT JOIN bills_per_branch p ON p.branch_id IS NOT DISTINCT FROM g.branch_id
         ORDER BY p.net_value DESC NULLS LAST, g.code NULLS LAST, g.branch_id NULLS LAST
    `;

    /* RSO leaderboard — EVERY salesperson who billed in the window, with the
     * true totals of that same set underneath (owner decision 20-Sep-2026,
     * batch 14). It replaces a Top-10 cap the page then captioned and totalled
     * as if it were the whole team, so the business total under it read far
     * too low and everyone below tenth was invisible.
     *
     * Customers are distinct LINKED customers (W2-04). The total's customer
     * count is a DISTINCT count over the same rows, so a shopper billed by
     * several salespeople counts ONCE — the per-RSO column can never be added
     * up to get it, which is why the total comes from the database and not
     * from the listed rows.
     *
     * ADMIN is the shared counter login present in every showroom. It is NOT
     * an RSO (utils/rso.js, owner-locked), so it is excluded from the listed
     * rows HERE rather than in the browser, and reported on its own roll-up
     * line: the page states what it left out, so the RSO total and the
     * company Net Purchase card reconcile instead of silently disagreeing.
     * The emp-code suffix is stripped before the comparison, exactly as the
     * browser's parseRsoLabel does, so "ADMIN-259" is the counter login too.
     *
     * ONE statement: GROUPING SETS returns the per-RSO rows and the two
     * roll-ups (RSOs, and the ADMIN counter login) together, so the total can
     * never be a different window or scope from the rows above it. */
    const rsoSql = `
        WITH rso_bills AS (
            SELECT
                UPPER(TRIM(REGEXP_REPLACE(COALESCE(b.rso_name, ''), '[[:space:]_/-]+[0-9]{1,6}$', ''))) = 'ADMIN'
                                                                                       AS is_admin,
                COALESCE(NULLIF(TRIM(b.rso_name), ''), '(UNASSIGNED)')                 AS rso_name,
                b.rso_emp_code,
                b.linked_unique_customer_id,
                b.gross_invoice_amt,
                b.sales_return_value,
                b.has_return
              FROM payments.v_bill_net b
             WHERE b.bill_first_date BETWEEN $1::date AND $2::date
               ${scopeSql('b._branch_id')}
        )
        SELECT
            LEAST(GROUPING(rso_name, rso_emp_code), 1)::int                            AS roll_level,
            is_admin,
            rso_name,
            rso_emp_code,
            COUNT(DISTINCT (rso_name, rso_emp_code))::int                              AS rso_count,
            COUNT(*)::int                                                              AS bills,
            COUNT(DISTINCT linked_unique_customer_id)::int                             AS customers,
            SUM(gross_invoice_amt - sales_return_value)::numeric(18,2)                 AS net_value,
            SUM(sales_return_value)::numeric(18,2)                                     AS return_value,
            COUNT(*) FILTER (WHERE has_return)::int                                    AS bills_with_return
          FROM rso_bills
         GROUP BY GROUPING SETS ((is_admin, rso_name, rso_emp_code), (is_admin))
         ORDER BY roll_level, net_value DESC NULLS LAST, rso_name, rso_emp_code
    `;

    const [kpi, branchGrid, rsoBoard] = await Promise.all([
        pool.query(kpiSql, params),
        pool.query(branchGridSql, params),
        pool.query(rsoSql, params),
    ]);

    /* Missing is not zero (W4-07, W5-09): a figure the source did not supply
     * stays null and the page shows "No data". */
    const coldOf = (walked, conv) => (walked === null || conv === null ? null : Math.max(walked - conv, 0));

    /* GROUPING SETS output: roll_level 0 is one salesperson, roll_level 1 is a
       roll-up of every row with that is_admin flag. ADMIN never reaches the
       listed rows (owner-locked: it is not an RSO). */
    const rsoRows = rsoBoard.rows || [];
    const rsoFigures = (r) => ({
        rso_name:          r.rso_name,
        rso_emp_code:      r.rso_emp_code,
        bills:             finiteOrNull(r.bills),
        customers:         finiteOrNull(r.customers),
        net_value:         moneyOrNull(r.net_value),
        return_value:      moneyOrNull(r.return_value),
        bills_with_return: finiteOrNull(r.bills_with_return),
    });
    const rsoDetail = rsoRows.filter((r) => Number(r.roll_level) === 0 && r.is_admin !== true);
    const rsoRollUp = (admin) => {
        const row = rsoRows.find((r) => Number(r.roll_level) === 1 && r.is_admin === admin);
        if (!row) return null;
        const { rso_name: _name, rso_emp_code: _code, ...figures } = rsoFigures(row);
        return { rsos: finiteOrNull(row.rso_count), ...figures };
    };

    const t = kpi.rows[0] || {};
    const walkedIn     = finiteOrNull(t.walked_in);
    const converted    = finiteOrNull(t.converted);
    const billOnly     = finiteOrNull(t.bill_only);
    const kittyOnly    = finiteOrNull(t.kitty_only);
    const billAndKitty = finiteOrNull(t.bill_and_kitty);

    return {
        range,
        basis: REGISTRATION_BASIS,
        kpis: {
            walked_in:            walkedIn,
            converted:            converted,
            conversion_pct:       safePct(converted, walkedIn),
            non_conversion:       coldOf(walkedIn, converted),
            /* Conversion breakdown — CEO can see "kitty-only" as an
             * opportunity segment (they're paying-in but haven't yet
             * redeemed for actual jewellery). */
            bill_only:            billOnly,
            kitty_only:           kittyOnly,
            bill_and_kitty:       billAndKitty,
            kitty_total:          knownSum(kittyOnly, billAndKitty),
            bill_total:           knownSum(billOnly, billAndKitty),
            bills:                finiteOrNull(t.bills),
            gross_purchase_value: moneyOrNull(t.gross_purchase_value),
            net_purchase_value:   moneyOrNull(t.net_purchase_value),
            return_value:         moneyOrNull(t.return_value),
            return_pct:           safePct(t.return_value, t.gross_purchase_value),
            bills_with_return:    finiteOrNull(t.bills_with_return),
            bills_fully_returned: finiteOrNull(t.bills_fully_returned),
        },
        branches: branchGrid.rows.map((r) => {
            const rowWalkedIn  = finiteOrNull(r.walked_in);
            const rowConverted = finiteOrNull(r.converted);
            return {
                branch_id:         r.branch_id ?? null,
                code:              r.code ?? null,
                name:              r.name ?? null,
                on_roster:         r.on_roster === true,
                active_since:      r.active_since ?? null,
                coverage_state:    r.coverage_state ?? null,
                walked_in:         rowWalkedIn,
                converted:         rowConverted,
                kitty_count:       finiteOrNull(r.kitty_count),
                non_conversion:    coldOf(rowWalkedIn, rowConverted),
                conversion_pct:    safePct(rowConverted, rowWalkedIn),
                bills:             finiteOrNull(r.bills),
                gross_value:       moneyOrNull(r.gross_value),
                net_value:         moneyOrNull(r.net_value),
                return_value:      moneyOrNull(r.return_value),
                return_pct:        safePct(r.return_value, r.gross_value),
                bills_with_return: finiteOrNull(r.bills_with_return),
            };
        }),
        rsos: rsoDetail.map(rsoFigures),
        /* The true total of every RSO listed above — from the database, over
           the same window and scope, with a DISTINCT customer count (one
           shopper billed by several salespeople counts once). Null when the
           window has no RSO bill at all: missing is not zero. */
        rso_totals: rsoRollUp(false),
        /* The shared ADMIN counter login the list leaves out, so the page can
           say what is excluded and the figures reconcile with the KPI cards.
           Null when ADMIN billed nothing in the window. */
        rso_admin_counter: rsoRollUp(true),
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   2) NON-CONVERSION LIST — walked-in, never bought (actionable for CRM team)

   W9-02: the page's CSV export is built from these rows, so masking here is
   the export's masking too (OQ-17). Mobile and email follow the viewer's
   contact policy (display purpose); a masked viewer searches contacts by the
   full 10-digit mobile only. Each row carries the customer's do-not-contact
   state, so a cold lead who asked not to be contacted is labelled on screen
   and in the file.
   ═══════════════════════════════════════════════════════════════════════ */
export const nonConversionList = async (input = {}) => withContactColumns((contactColumns) => nonConversionListWith(input, contactColumns));

const nonConversionListWith = async ({
    user, from, to,
    page = 1, perPage = PAGINATION_PAGE_SIZE, q = '',
    branchId = null, rso = '',
} = {}, contactColumns = true) => {
    const range = dateRangeBounds(from, to);
    const masked = contactMasked(user);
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
        const exact = masked ? exactMobileSearch(q) : null;
        const mobileMatch = !masked ? `c.mobile LIKE $${idx}`
            : exact ? exactMobileSql('c.mobile', `$${idx + 2}`) : 'FALSE';
        extra += ` AND (
            LOWER(c.customer_name) LIKE LOWER($${idx})
            OR ${mobileMatch}
            OR c.customer_id = $${idx + 1}
        )`;
        params.push(`%${q}%`);
        params.push(q);
        idx += 2;
        if (exact) { params.push(exact); idx += 1; }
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
              /* Linked bills only (W2-04): an ambiguous bill converts nobody. */
              SELECT 1 FROM payments.v_bill_net b
               WHERE b.linked_unique_customer_id = c.unique_customer_id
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
            (CURRENT_DATE - c.created_date)::int AS days_since_walkin,
            (SELECT ${contactRestrictionJsonSql('cu', contactColumns)}
               FROM crm.customers cu WHERE cu.id = c.id) AS contact_restriction
        ${baseSql}
        ORDER BY c.created_date DESC
        LIMIT $${idx} OFFSET $${idx + 1}
    `;
    const listParams = [...params, perPage, offset];

    const [count, list] = await Promise.all([
        pool.query(countSql, params),
        pool.query(listSql, listParams),
    ]);

    /* A row is rebuilt only when there is something to change, so a viewer
       with full contact values receives the rows exactly as read. */
    const rows = list.rows.map((row) => {
        const shaped = maskContactFields(row, masked);
        return Object.hasOwn(row, 'contact_restriction')
            ? { ...shaped, contact_restriction: contactRestrictionOf(row.contact_restriction, { configured: contactColumns }) }
            : shaped;
    });
    return {
        range,
        basis: REGISTRATION_BASIS,
        total: count.rows[0]?.total || 0,
        page,
        perPage,
        rows,
        contact_masked: masked,
        contact_restriction_storage: contactColumns ? 'configured' : 'not_configured',
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   3) RETURNS ANALYSIS
   ═══════════════════════════════════════════════════════════════════════ */

/* The top-returners leaderboard is deliberately bounded: the register a user
   pages through is full_bill_returns. The bound is exported in the response
   so the page can say "Top 50 of N returners" and agree with the Returners
   KPI beside it (GAP-04, owner decision 20-Sep-2026 batch 14). */
export const TOP_RETURNERS_LIMIT = 50;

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
     * (return ≥ gross) since the view's is_fully_returned flag is broken.
     * Returners are distinct LINKED customers (W2-04). Money stays NUMERIC,
     * and a window without bills sums to NULL, never 0. */
    const kpiSql = `
        SELECT
            COUNT(*) FILTER (WHERE b.has_return)::int                                                AS bills_with_return,
            COUNT(*) FILTER (WHERE b.has_return
                              AND COALESCE(b.sales_return_value, 0) >= COALESCE(b.gross_invoice_amt, 0))::int
                                                                                                     AS bills_fully_returned,
            COUNT(*) FILTER (WHERE b.has_return
                              AND COALESCE(b.sales_return_value, 0) < COALESCE(b.gross_invoice_amt, 0))::int
                                                                                                     AS bills_partial_return,
            SUM(b.sales_return_value)::numeric(18,2)                                                 AS return_value,
            SUM(b.gross_invoice_amt)::numeric(18,2)                                                  AS gross_value,
            SUM(b.gross_invoice_amt - b.sales_return_value)::numeric(18,2)                           AS net_value,
            COUNT(DISTINCT b.linked_unique_customer_id) FILTER (WHERE b.has_return)::int             AS returners,
            COUNT(DISTINCT b.linked_unique_customer_id) FILTER (WHERE b.has_return
                              AND COALESCE(b.sales_return_value, 0) >= COALESCE(b.gross_invoice_amt, 0))::int
                                                                                                     AS full_returners
          FROM payments.v_bill_net b
         WHERE b.bill_first_date BETWEEN $1::date AND $2::date
           ${bs.sql}
    `;

    /* One row per LINKED customer: an ambiguous or unlinked bill has no
     * customer to rank. Labels come from that customer's bills.
     *
     * This is a LEADERBOARD, not the returner register: it stops at
     * TOP_RETURNERS_LIMIT. The response says so (top_returners_limit) so the
     * page can name the cap against kpis.returners — the count of every
     * returner in the window, which sits on the same screen — instead of
     * captioning fifty rows as if they were everyone (GAP-04). */
    const topReturnersSql = `
        SELECT
            b.linked_unique_customer_id                                                              AS unique_customer_id,
            MAX(b.customer_id)                                                                       AS customer_id,
            MAX(b.customer_name)                                                                     AS customer_name,
            MAX(b.branch_code)                                                                       AS branch_code,
            COUNT(*) FILTER (WHERE b.has_return)::int                                                AS return_bills,
            COUNT(*)::int                                                                            AS total_bills,
            SUM(b.sales_return_value)::numeric(18,2)                                                 AS total_return_value,
            SUM(b.gross_invoice_amt - b.sales_return_value)::numeric(18,2)                           AS lifetime_net_purchase
          FROM payments.v_bill_net b
         WHERE b.bill_first_date BETWEEN $1::date AND $2::date
           AND b.linked_unique_customer_id IS NOT NULL
           ${bs.sql}
         GROUP BY b.linked_unique_customer_id
        HAVING COUNT(*) FILTER (WHERE b.has_return) > 0
         ORDER BY total_return_value DESC NULLS LAST, unique_customer_id
         LIMIT ${TOP_RETURNERS_LIMIT}
    `;

    const fullReturnsWhere = `b.bill_first_date BETWEEN $1::date AND $2::date
           AND b.has_return = TRUE
           AND COALESCE(b.sales_return_value, 0) >= COALESCE(b.gross_invoice_amt, 0)
           ${bs.sql}`;

    const fullReturnsCountSql = `
        SELECT COUNT(*)::int AS total,
               MAX(b.sales_return_value)::numeric(18,2) AS largest_return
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
            b.gross_invoice_amt::numeric(18,2)                                                    AS gross_amt,
            b.sales_return_value::numeric(18,2)                                                   AS return_amt,
            (b.gross_invoice_amt - b.sales_return_value)::numeric(18,2)                           AS net_amt,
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
    const fullTotal = Number(fullCount.rows[0]?.total) || 0;
    return {
        range,
        kpis: {
            bills_with_return:    finiteOrNull(k.bills_with_return),
            bills_fully_returned: finiteOrNull(k.bills_fully_returned),
            bills_partial_return: finiteOrNull(k.bills_partial_return),
            return_value:         moneyOrNull(k.return_value),
            gross_value:          moneyOrNull(k.gross_value),
            net_value:            moneyOrNull(k.net_value),
            return_pct:           safePct(k.return_value, k.gross_value),
            returners:            finiteOrNull(k.returners),
            full_returners:       finiteOrNull(k.full_returners),
        },
        top_returners:  top.rows,
        /* What the list above stops at, so the page names the cap instead of
           totalling it as if it were every returner (GAP-04). */
        top_returners_limit: TOP_RETURNERS_LIMIT,
        full_bill_returns: full.rows,
        full_bill_pagination: {
            page,
            perPage,
            total: fullTotal,
            pages: Math.max(1, Math.ceil(fullTotal / perPage)),
            largest_return: moneyOrNull(fullCount.rows[0]?.largest_return),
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
            /* Linked bills only (W2-04): an ambiguous bill converts nobody. */
            SELECT b.linked_unique_customer_id AS unique_customer_id,
                   MIN(b.bill_first_date) AS first_bill_date
              FROM payments.v_bill_net b
             WHERE b.linked_unique_customer_id IS NOT NULL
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
            /* Linked bills only (W2-04). */
            SELECT b.linked_unique_customer_id AS unique_customer_id, MIN(b.bill_first_date) AS first_bill_date
              FROM payments.v_bill_net b
             WHERE b.linked_unique_customer_id IS NOT NULL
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
        basis: REGISTRATION_BASIS,
        cohort: cohort.rows.map((r) => ({
            walkin_month:   r.walkin_month,
            walked_in:      finiteOrNull(r.walked_in),
            ever_converted: finiteOrNull(r.ever_converted),
            bill_converted: finiteOrNull(r.bill_converted),
            kitty_only:     finiteOrNull(r.kitty_only),
            conv_7d:        finiteOrNull(r.conv_7d),
            conv_30d:       finiteOrNull(r.conv_30d),
            conv_90d:       finiteOrNull(r.conv_90d),
            conv_365d:      finiteOrNull(r.conv_365d),
            pct_ever:       safePct(r.ever_converted, r.walked_in),
            pct_30d:        safePct(r.conv_30d,       r.walked_in),
            pct_90d:        safePct(r.conv_90d,       r.walked_in),
        })),
        histogram: histogram.rows,
    };
};

/* Linked-bill lifetime totals for ONE customer (aggregate only — never a
   per-bill row). Shared by customerProfile and callingContext so both show
   the same definition. $1 = unique_customer_id.

   A bill is linked only when its payment documents carry exactly one
   customer key (payments.v_bill_net.linked_unique_customer_id, W2-04): a bill
   carrying two customer IDs, or a blank one, counts for nobody. Money stays
   NUMERIC and reaches the API as strings.

   U202: with link storage (withLinks, from withLinkOverrides) the totals
   read the Bills section's effective set (crmCustomer
   EFFECTIVE_BILL_NET_FROM): source links without an override plus current
   manual links, so a manually linked ambiguous bill counts here too and an
   unlinked one stops counting. Without it, source links only. */
const lifetimeSql = (withLinks) => `
        SELECT
            COUNT(*)::int                                                                   AS total_bills,
            COALESCE(SUM(b.gross_invoice_amt), 0)::numeric(18,2)                            AS lifetime_gross,
            COALESCE(SUM(b.sales_return_value), 0)::numeric(18,2)                           AS lifetime_return,
            COALESCE(SUM(b.gross_invoice_amt - b.sales_return_value), 0)::numeric(18,2)     AS lifetime_net,
            COUNT(*) FILTER (WHERE b.has_return)::int                                       AS bills_with_return,
            COUNT(*) FILTER (WHERE b.has_return
                              AND COALESCE(b.sales_return_value, 0) >= COALESCE(b.gross_invoice_amt, 0))::int
                                                                                            AS bills_fully_returned,
            MIN(b.bill_first_date)::text                                                    AS first_purchase,
            MAX(b.bill_first_date)::text                                                    AS last_purchase
          FROM ${withLinks ? EFFECTIVE_BILL_NET_FROM : `payments.v_bill_net b
         WHERE b.linked_unique_customer_id = ANY($1::text[])`}
    `;
/** The link basis label of a figure read with or without link storage. */
const LINK_BASIS = (linkOverrides) => (linkOverrides ? 'source_links_then_current_manual_overrides' : 'source_links_only');

/* ═══════════════════════════════════════════════════════════════════════
   5a) CALLING CONTEXT — operational customer summary (scheme calling)
   ═══════════════════════════════════════════════════════════════════════
   The operational screens only need to know WHO the customer is and their
   linked-bill totals. The full Customer 360 (every bill with payment modes,
   category mix, contact fields) stays behind /api/crm/customer/:id and its
   own role-scoped policy; address, GST and marital status are never sent.

   Order is deliberate: the key is validated, then ONE identity query with
   the caller's scope in its WHERE clause runs first. Out of scope and not
   found are indistinguishable (null) and no other query runs. Only then do
   the three summary parts run together, each settling on its own (as in
   customerProfile): the aggregate lifetimeSql, the eligible sale-bill
   summary (customerPurchaseSummaries, owner decision OQ-14) and the bill
   freshness note. A failed part is null with status 'failed', never zero. */

/* Linked-bill totals follow the Customer 360 role scope (owner decision,
   14-Sep-2026, batch 7b), not a flat role list:
     - super_admin, admin                      → every customer
     - branch_manager, manager, floor_manager  → customers of their authorized showrooms
     - user (RSO)                              → within their showrooms, customers they own,
                                                 hold a scheme-calling task for, or have an
                                                 open assigned crm.customer_tasks task for
   The same scope gates the identity query and the totals, so a customer the
   viewer may see always carries its totals and any other customer returns
   null. A role outside the map sees no customer context at all.

   W8-04 folded this policy into Customer 360: it IS CUSTOMER_PROFILE_ROLES
   (crmCustomer.service.js), so a customer whose calling context loads is a
   customer whose Customer 360 profile the viewer may open. */
export const CUSTOMER_FINANCIAL_SUMMARY_SCOPES = CUSTOMER_PROFILE_ROLES;
/* Derived from the scope map for existing importers; the map is the policy. */
export const CUSTOMER_FINANCIAL_SUMMARY_ROLES = Object.freeze(Object.keys(CUSTOMER_FINANCIAL_SUMMARY_SCOPES));

/** Scope fragment ('' or 'AND …') on crm.v_customers alias `c` from the
 *  shared customerScope, or null when the role can see no customer at all
 *  (no query runs). RSOs reach customers they own (crm RSO), hold a
 *  scheme-calling task for (scheme RSO), or have an open CRM task assigned to
 *  their employee account. */
const callingContextScope = (user, startIdx, { includeTasks = true } = {}) => {
    if (!Object.hasOwn(CUSTOMER_FINANCIAL_SUMMARY_SCOPES, String(user?.role ?? ''))) return null;
    const scope = customerScope(user, { alias: 'c', start: startIdx, includeTasks });
    if (scope.sql === 'FALSE') return null;
    return {
        sql: scope.sql === 'TRUE' ? '' : `AND ${scope.sql}`,
        params: scope.params,
        access_scope: scope.access_scope,
        usesTasks: scope.usesTasks,
    };
};

/* OB-30 (owner 20-Sep-2026, batch 13): the calling workspace's meta line
   needs "Customer since" — the date that showroom's customer ID was created,
   with the OLDEST linked showroom's date leading (OB-18 (2)). id and mobile
   are what linkedIdentity resolves that from; neither leaves the server. */
const callingIdentity = (scope, key) => pool.query(`
        SELECT c.customer_name, c.customer_id, c.branch_code, c.rso_name, c.id, c.mobile,
               c.created_date::text AS created_date, c.unique_customer_id,
               /* branch_id is NOT for the call card: it is what rollupSetOf's
                  one-record fallback needs to name this record's showroom. Drop
                  it and a failed identity read builds branch_ids: [NaN]. */
               c.branch_id
          FROM crm.v_customers c
         WHERE c.unique_customer_id = $1
           ${scope.sql}
         ORDER BY c.last_synced_at DESC NULLS LAST
         LIMIT 1`, [key, ...scope.params]);

const invalidCustomerKey = () => {
    const err = new Error('A valid customer reference is required.');
    err.status = 400;
    return err;
};

export const callingContext = async ({ user, uniqueCustomerId } = {}) => {
    const key = typeof uniqueCustomerId === 'string' ? uniqueCustomerId : '';
    if (!isCustomerKey(key)) throw invalidCustomerKey();

    let scope = callingContextScope(user, 2);
    if (!scope) return null;

    let rows;
    try {
        ({ rows } = await callingIdentity(scope, key));
    } catch (error) {
        /* Before the workflow migration is applied the assignment arm cannot
           run: fall back to ownership and scheme tasks instead of failing. */
        if (!scope.usesTasks || !isMissingCustomerTasks(error)) throw error;
        scope = callingContextScope(user, 2, { includeTasks: false });
        if (!scope) return null;
        ({ rows } = await callingIdentity(scope, key));
    }
    const identity = rows[0];
    if (!identity) return null;

    const asOf = todayIST();
    /* OB-23 (owner decision, batch 12): the identity is resolved FIRST here
       too, and the totals cover it. The Calling workspace and Customer 360
       must show THE SAME figures for the same person - an RSO reading a
       lifetime value on a call and a manager reading it on the profile
       cannot be handed two different numbers - so this screen totals exactly
       the set the profile totals, inside this viewer's own scope.
       OB-30: "Customer since" comes from that same read. */
    const identityLinks = await Promise.allSettled([linkedIdentity(user, identity)]).then(([settled]) => settled);
    const identityStatus = settledSection(identityLinks, 'calling_customer_since');
    /* callingIdentity projects a narrow row for the call card. The key is
       restated from the request because the fallback set must be the key that
       was asked for, or a failed identity read would leave the totals with no
       key at all; branch_id and customer_id are projected above because the
       same fallback names this record's (showroom, code) pair. */
    const rollup = rollupSetOf({ ...identity, unique_customer_id: key }, identityStatus === 'ok' ? identityLinks.value : null);
    /* U202: the linked totals and the eligible summary apply current manual
       links, as Customer 360 does, when the link storage exists. */
    const [lifetimeResult, purchaseResult, freshness] = await Promise.allSettled([
        withLinkOverrides((present) => pool.query(lifetimeSql(present), [rollup.keys])),
        withLinkOverrides((present) => customerPurchaseSummaries({ keys: rollup.keys, asOf, linkOverrides: present })),
        readBillNetFreshness(),
    ]);
    const lifetimeStatus = settledSection(lifetimeResult, 'calling_lifetime');
    const purchaseStatus = settledSection(purchaseResult, 'calling_purchase_history');

    const totals = lifetimeStatus === 'ok' ? lifetimeResult.value.value.rows[0] : null;
    const lifetime = totals ? {
        total_bills:     totals.total_bills,
        lifetime_gross:  totals.lifetime_gross,
        lifetime_return: totals.lifetime_return,
        lifetime_net:    totals.lifetime_net,
        first_purchase:  totals.first_purchase,
        last_purchase:   totals.last_purchase,
    } : null;

    /* Eligible sale bills (owner decision OQ-14: only real sale bills are
       bills), built like customerProfile's summary.purchase. */
    const purchaseRow = purchaseStatus === 'ok' ? rollupPurchase(purchaseResult.value.value, rollup.keys) : null;
    const purchaseHistory = {
        status: purchaseStatus,
        basis: PURCHASE_HISTORY_BASIS,
        as_of: asOf,
        eligible_bill_count: purchaseRow?.eligible_bill_count ?? null,
        eligible_net: purchaseRow?.eligible_net ?? null,
        average_bill_value: purchaseRow?.average_bill_value ?? null,
        last_bill: purchaseRow?.last_qualifying_bill_id ? {
            unique_bill_id: purchaseRow.last_qualifying_bill_id,
            invoice_no: purchaseRow.last_qualifying_invoice_no,
            purchase_date: purchaseRow.last_qualifying_purchase,
            net: purchaseRow.last_qualifying_net,
        } : null,
    };

    /* `lifetime` holds LINKED-document totals (payments.v_bill_net): a
       payment-only advance or booking document with an invoice number is one
       of them, so the screens label them as linked invoice records, not
       bills. `purchase_history` holds the eligible sale bills. bills_as_of,
       stale and stale_reason say how fresh the bill figures are. */
    /* OB-30: the oldest showroom customer ID creation date across the linked
       IDs, with the showroom it came from. A failed part is null and the
       screen says "Not available" — never a zero and never a blank. */
    const linked = identityStatus === 'ok' ? identityLinks.value : null;
    return {
        identity: {
            customer_name: identity.customer_name ?? null,
            customer_id:   identity.customer_id ?? null,
            branch_code:   identity.branch_code ?? null,
            rso_name:      identity.rso_name ?? null,
        },
        customer_since: linked?.customer_since ?? null,
        customer_since_status: identityStatus,
        /* OB-23: which identity these figures cover, and how many linked IDs
           this viewer cannot open - the same honesty as the profile. */
        rollup: {
            basis: rollup.basis,
            records: rollup.records_in_scope,
            records_outside_scope: rollup.records_outside_scope,
        },
        lifetime,
        lifetime_status: lifetimeStatus,
        link_basis: lifetimeStatus === 'ok' ? LINK_BASIS(lifetimeResult.value.linkOverrides) : null,
        history_basis: 'all_available_linked_records',
        access_scope: scope.access_scope,
        purchase_history: purchaseHistory,
        ...(freshness.status === 'fulfilled' ? freshness.value : billNetFreshnessFromNote(null)),
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   5) CUSTOMER PROFILE — single-customer 360
   ═══════════════════════════════════════════════════════════════════════ */
/* Order (C360-22): validate the key and any period, then ONE identity query
   with an explicit projection and the shared customer scope
   (crmCustomer.customerScope, policy CUSTOMER_PROFILE_ROLES) in its WHERE
   clause. A role outside the policy is 403 before any query; out of scope and
   not found are indistinguishable (null → 404) and nothing else runs. Only
   then do the summary parts run, each settling on its own: a failed part is
   reported in `sections` and its figures are null (never zero) while the
   others still load. Money is NUMERIC, returned as strings. The bill list is
   paginated by crmCustomer.relatedRecords; this summary never returns every
   bill. */

/* Birthday / anniversary: the CRM correction (crm.customers.corrected_*, set
   in Celebrations) overrides the source date. crm.v_customers does not project
   the correction columns (the view is created before they are added on a
   fresh install), so the base table is joined by id. `birthday` and
   `anniversary` are the EFFECTIVE dates; the source dates stay alongside. */
const profileIdentitySql = (scopeSql, contactColumns = true, whatsappColumns = true) => `
        SELECT ${contactRestrictionJsonSql('cu', contactColumns)} AS contact_restriction,
               ${whatsappConsentJsonSql('cu', whatsappColumns)} AS whatsapp_consent,
               c.id, c.unique_customer_id, c.customer_id, c.customer_name,
               c.branch_id, c.branch_code, c.branch_name, c.mobile, c.email,
               c.rso_name, c.rso_emp_code, c.created_date::text AS created_date,
               COALESCE(cu.corrected_birthday, c.birthday)::text AS birthday,
               COALESCE(cu.corrected_anniversary, c.anniversary)::text AS anniversary,
               c.birthday::text AS birthday_source,
               COALESCE(cu.corrected_birthday, c.birthday)::text AS birthday_effective,
               (cu.corrected_birthday IS NOT NULL) AS birthday_corrected,
               c.anniversary::text AS anniversary_source,
               COALESCE(cu.corrected_anniversary, c.anniversary)::text AS anniversary_effective,
               (cu.corrected_anniversary IS NOT NULL) AS anniversary_corrected,
               CASE WHEN cu.corrected_birthday IS NOT NULL OR cu.corrected_anniversary IS NOT NULL
                    THEN cu.dates_corrected_by_name END AS dates_corrected_by_name,
               CASE WHEN cu.corrected_birthday IS NOT NULL OR cu.corrected_anniversary IS NOT NULL
                    THEN cu.dates_corrected_at END AS dates_corrected_at,
               c.first_synced_at, c.last_synced_at, c.last_source
          FROM crm.v_customers c
          JOIN crm.customers cu ON cu.id = c.id
         WHERE c.unique_customer_id = $1
           AND ${scopeSql}
         ORDER BY c.last_synced_at DESC NULLS LAST
         LIMIT 1
    `;

/* Kitty account snapshots of this showroom + customer code. "Active" is the
   calling-register rule (latest snapshot AND actionable). $1 branch, $2 code.
   U220: with link storage the counts run over the Kitty section's own
   effective set (crmCustomer effectiveKittyFrom: source links an override
   moved away are dropped, current manual links added), so the Kitty KPI, the
   identity chip and the Kitty list agree; without it, source links only. */
export const KITTY_PAID_BASIS = 'installment_amount_times_paid_installments';
/* OB-18 (1), owner decision 20-Sep-2026: "Kitty paid to date" = installment
   amount x paid installments. It is a CALCULATION, never a source figure, so
   it travels with its basis and with the number of accounts it could be
   calculated for: an account missing either field contributes nothing and is
   not counted as zero. When no account carries both fields the sum is NULL,
   and the profile says the figure is not available rather than showing 0.
   This replaces the earlier "no paid-to-date until the owner confirms what the
   Kitty amount fields mean" hold (D-Customer-360-profile-web-5, 19-Sep). */
const KITTY_PAID_KNOWN = 'k.installment_amount IS NOT NULL AND k.paid_installments IS NOT NULL';
export const kittySummarySql = (withLinks) => `
        SELECT COUNT(*)::int                                                   AS accounts_total,
               COUNT(*) FILTER (WHERE k.seen_now AND k.is_actionable)::int     AS accounts_active,
               COUNT(*) FILTER (WHERE k.account_close_date IS NOT NULL)::int   AS accounts_closed,
               COUNT(*) FILTER (WHERE k.seen_now)::int                         AS accounts_in_latest_snapshot,
               MAX(k.last_seen_at)                                             AS latest_snapshot_at,
               SUM(k.installment_amount * k.paid_installments)
                   FILTER (WHERE ${KITTY_PAID_KNOWN})                          AS paid_to_date,
               COUNT(*) FILTER (WHERE ${KITTY_PAID_KNOWN})::int                AS paid_to_date_accounts
          FROM ${withLinks ? effectiveKittyFrom('$1', '$2') : 'kitty.scheme_customer_accounts k'}
         WHERE ${customerPairsSql('k._branch_id', 'k.customer_id', '$1', '$2')}
    `;

/* OB-18 (3), owner decision 20-Sep-2026: "Relationship owner" is the RSO of
   the MOST RECENT sale bill or Kitty enrolment — not the RSO written on the
   customer master, which never moves. The RSO can change from bill to bill, so
   the profile shows it as "<name> - since <that bill or enrolment date>" and
   never as permanent ownership. A customer with neither a dated sale bill nor a
   dated Kitty enrolment has no relationship owner: the answer is null, never
   the master's RSO and never a blank passed off as one.

   OB-23: read over the LINKED IDENTITY. $1 is its unique_customer_id keys;
   $2 and $3 are its showroom ids and customer codes read POSITIONALLY as
   pairs (customerPairsSql), NOT as two independent sets. */
export const relationshipOwnerSql = (withLinks) => `
        WITH events AS (
            SELECT b.rso_name, b.rso_emp_code, b.bill_first_date::date AS since, 'sale_bill'::text AS source
              FROM ${withLinks ? EFFECTIVE_BILLS_FROM : 'payments.v_bill_net b'}
             WHERE b.linked_unique_customer_id = ANY($1::text[]) AND ${SALE_BILL_PREDICATE}
               AND b.rso_name IS NOT NULL AND b.bill_first_date IS NOT NULL
            UNION ALL
            SELECT k.rso_name, k.rso_emp_code, k.enrollment_date::date, 'kitty_enrolment'::text
              /* U220: the SAME effective Kitty set as the Kitty counts and the
                 Kitty list - source links an override moved away are dropped,
                 current manual links added - so the three cannot disagree about
                 which accounts belong to this person. */
              FROM ${withLinks ? effectiveKittyFrom('$2', '$3') : 'kitty.scheme_customer_accounts k'}
             /* OB-23: POSITIONAL (showroom, code) PAIRS, never
                branch = ANY(...) AND code = ANY(...). Customer codes are per
                showroom (crm.customers is UNIQUE (branch_id, cust_id)), so
                that cross product would also match a DIFFERENT real person
                who carries one record's code at another record's showroom -
                and because the most recent event wins below, that stranger's
                Kitty enrolment could be shown as this profile's relationship
                owner. */
             WHERE ${customerPairsSql('k._branch_id', 'k.customer_id', '$2', '$3')}
               AND k.rso_name IS NOT NULL AND k.enrollment_date IS NOT NULL
        )
        SELECT e.rso_name, e.rso_emp_code, e.since::text AS since, e.source
          FROM events e
         -- A bill and an enrolment on the same day: the bill is the later contact.
         ORDER BY e.since DESC, (e.source = 'sale_bill') DESC
         LIMIT 1
    `;

/* The Bills tab count (U209, owner decision OQ-14): the Bills list's own set,
   sale bills only (payment-only documents are under Payments), with the same
   link basis as the list. $1 unique_customer_id. */
export const saleBillsCountSql = (withLinks) => `
        SELECT COUNT(*)::int AS sale_bills_total
          FROM ${withLinks ? EFFECTIVE_BILLS_FROM : 'payments.v_bill_net b'}
         WHERE b.linked_unique_customer_id = ANY($1::text[]) AND ${SALE_BILL_PREDICATE}
    `;

/* The Payments tab count (U220): the Payments list's own count basis, every
   recorded payment document with this showroom and customer code. Not
   history.payment_document_count, which is limited to the as-of date.
   $1 branch, $2 code. */
export const PAYMENT_DOCUMENTS_COUNT_SQL = `
        SELECT COUNT(*)::int AS documents_total
          FROM payments.collections p
         WHERE p._branch_id = $1 AND p.customer_id = $2
    `;

/* The tasks Customer Follow-ups opens for this viewer (owner decision
   14-Sep: Customer 360 is role-scoped). This is the rule of
   customerWorkflow.service.js scope(), repeated here because that module
   imports this one; change the two together. Admins: every task. An RSO
   ('user'): tasks assigned to them, and unassigned tasks of customers whose
   RSO number is theirs (the canonical rsoEmpNumber; an emp code without
   digits owns nobody). Every other Customer 360 role: the tasks of their
   showrooms. The showroom is the customer's own (c.branch_id), with no
   is_active filter, as in Follow-ups: a closed showroom's task still opens.
   Alias o is the task and c the customer; placeholders start at `start`.
   Returns { sql, params }. */
export const followUpTaskScope = (user, start = 2) => {
    const role = String(user?.role ?? '');
    if (['super_admin', 'admin'].includes(role)) return { sql: 'TRUE', params: [] };
    const branch = `c.branch_id = ANY($${start}::int[])`;
    const params = [positiveBranchIds(user)];
    if (role !== 'user') return { sql: branch, params };
    const arms = [];
    const self = Number(user?.sub ?? user?.id);
    if (Number.isSafeInteger(self) && self > 0) {
        params.push(self);
        arms.push(`o.assigned_employee_id = $${start + params.length - 1}::int`);
    }
    const rso = rsoEmpNumber(user);
    if (rso !== null) {
        params.push(rso);
        arms.push(`(o.assigned_employee_id IS NULL AND c.rso_emp_code = $${start + params.length - 1}::int)`);
    }
    if (!arms.length) return { sql: 'FALSE', params: [] };
    return { sql: `${branch} AND (${arms.join(' OR ')})`, params };
};

/* General follow-ups (crm.customer_tasks, 2026-09-13 migration). Next task is
   the earliest open task not yet due, with its own assignee; overdue is open
   and past due. The current assignee is the one on the most recently created
   open task. These counts cover every open task of the customer.
   The action task (Customer 360 "Next action", "Log a call" and
   "Reschedule", U069) is the earliest-due open task, overdue ones first,
   that Customer Follow-ups will open for this viewer (followUpTaskScope),
   never a celebration call (workflow 'occasion': those are logged on the
   Celebrations register). open_tasks_outside_scope counts the open tasks
   the viewer cannot open there, so the page can say why no action is offered.
   $1 crm.customers.id, then the scope's parameters from $2. */
export const ACTION_TASK_BASIS = 'earliest_due_open_task_in_viewer_follow_up_scope_excluding_celebration_calls';
export const taskSummarySql = (scopeSql) => `
        WITH open_tasks AS (
            SELECT t.id, t.reason, t.due_at, t.created_at, t.assigned_employee_id, t.workflow, t.task_state
              FROM crm.customer_tasks t
             WHERE t.customer_id = $1 AND t.task_state NOT IN ('completed', 'cancelled')
        ), next_task AS (
            SELECT n.id, n.due_at, n.reason, e.full_name
              FROM open_tasks n LEFT JOIN hr.employees e ON e.id = n.assigned_employee_id
             WHERE n.due_at >= NOW()
             ORDER BY n.due_at, n.id LIMIT 1
        ), latest_open AS (
            SELECT o.assigned_employee_id, e.full_name
              FROM open_tasks o LEFT JOIN hr.employees e ON e.id = o.assigned_employee_id
             ORDER BY o.created_at DESC, o.id DESC LIMIT 1
        ), in_scope AS (
            SELECT o.id, o.due_at, o.reason, o.workflow, o.task_state, o.assigned_employee_id
              FROM open_tasks o JOIN crm.customers c ON c.id = $1
             WHERE ${scopeSql}
        ), action_task AS (
            SELECT a.id, a.due_at, a.reason, a.workflow, a.task_state, e.full_name, (a.due_at < NOW()) AS overdue
              FROM in_scope a LEFT JOIN hr.employees e ON e.id = a.assigned_employee_id
             WHERE a.workflow IS DISTINCT FROM 'occasion'
             ORDER BY a.due_at NULLS LAST, a.id LIMIT 1
        )
        SELECT (SELECT COUNT(*)::int FROM open_tasks)                       AS open_tasks,
               (SELECT COUNT(*)::int FROM open_tasks WHERE due_at < NOW())  AS overdue_tasks,
               (SELECT due_at FROM next_task)                               AS next_task_due_at,
               (SELECT id FROM next_task)                                   AS next_task_id,
               (SELECT reason FROM next_task)                               AS next_task_reason,
               (SELECT full_name FROM next_task)                            AS next_task_assignee_name,
               (SELECT full_name FROM latest_open)                          AS current_assignee_name,
               (SELECT assigned_employee_id FROM latest_open)               AS current_assignee_employee_id,
               ((SELECT COUNT(*) FROM open_tasks) - (SELECT COUNT(*) FROM in_scope))::int
                                                                            AS open_tasks_outside_scope,
               (SELECT id FROM action_task)                                 AS action_task_id,
               (SELECT due_at FROM action_task)                             AS action_task_due_at,
               (SELECT reason FROM action_task)                             AS action_task_reason,
               (SELECT workflow FROM action_task)                           AS action_task_workflow,
               (SELECT task_state FROM action_task)                         AS action_task_state,
               (SELECT full_name FROM action_task)                          AS action_task_assignee_name,
               (SELECT overdue FROM action_task)                            AS action_task_overdue
    `;

/* Scheme-calling callbacks: the latest event of each scheme task, keeping a
   follow-up date on or after the IST business date. A DATE, never a time.
   $1 branch, $2 code, $3 IST today. */
const SCHEME_FOLLOW_UP_SQL = `
        SELECT MIN(latest.follow_up_date)::text AS next_scheme_follow_up_date
          FROM (SELECT DISTINCT ON (e.task_id) e.follow_up_date
                  FROM crm.scheme_call_events e
                  JOIN crm.scheme_call_tasks t ON t.id = e.task_id
                 WHERE t.branch_id = $1 AND t.customer_id = $2
                 ORDER BY e.task_id, e.created_at DESC, e.id DESC) latest
         WHERE latest.follow_up_date >= $3::date
    `;

/* History coverage for the inactivity segment. HISTORICAL lookup: no
   is_active filter — a closed showroom's sales history is still that
   history. $1 branch id, $2 customer created date (may be NULL). */
const HISTORY_COVERAGE_SQL = `
        SELECT p.b AS branch_id, p.d::text AS created_date, r.active_since::text AS active_since,
               ${salesCoverageGapSql({ branchCodeExpr: 'r.code', fromDateExpr: 'p.d::date' })} AS coverage_gap
          FROM unnest($1::int[], $2::date[]) AS p(b, d)
          LEFT JOIN core.v_active_branches r ON r.id = p.b
    `;

/* OB-23, review follow-up 21-Sep-2026. The inactivity segment reads a
   ROLLED-UP last purchase, so its completeness test has to cover the SAME
   records - otherwise a person can be called "Never purchased" on the strength
   of one showroom's history while the purchase total was read over several.
   N18 opened 15-Aug-2026, so a set whose history is complete at one showroom
   and not at another is a real case, not a hypothetical.

   THE WEAKEST RECORD DECIDES, exactly as crmCustomerMis.newVsExistingSummary
   does: one record whose showroom has no known history start, or that has no
   creation date, or that was created before that start, or whose sales
   coverage still has an unresolved gap, makes the WHOLE person's history
   unknown. The returned triple is fed to classifyInactivity, whose own order
   of tests is the order of the ranks below, so the reason on screen names the
   weakest record's problem.

   When every record can be trusted, the reported history start is the LATEST
   across the set - the day the whole set became observable - and coverage is
   complete. max(created) >= max(start) always holds there, because every
   record satisfies created >= its own start. */
const rollupCoverage = (rows, configured) => {
    if (!Array.isArray(rows) || rows.length === 0) return null;
    const per = rows.map((row) => {
        const historyStart = effectiveHistoryStart({ activeSince: row.active_since, configured });
        const created = row.created_date ?? null;
        const complete = row.coverage_gap === false;
        let rank = 4;
        if (!historyStart) rank = 0;
        else if (!created) rank = 1;
        else if (created < historyStart) rank = 2;
        else if (!complete) rank = 3;
        return { historyStart, created, complete, rank };
    });
    const weakest = per.reduce((worst, row) => (row.rank < worst.rank ? row : worst));
    if (weakest.rank < 4) {
        return { customerCreatedDate: weakest.created, historyStart: weakest.historyStart, coverageComplete: weakest.complete };
    }
    const latest = (values) => values.slice().sort().at(-1) ?? null;
    return {
        customerCreatedDate: latest(per.map((row) => row.created)),
        historyStart: latest(per.map((row) => row.historyStart)),
        coverageComplete: true,
    };
};

/* The (showroom, creation date) pairs the coverage test must cover: EXACTLY
   the records the purchase figure was read over. When the rollup is this one
   record, that is this record. When a rolled-up key has no record in the
   identity block (it cannot today - the keys come from that same list - but a
   total must never rest on an assumption), the answer is null and the segment
   reports a failed coverage part rather than a narrower one passed off as the
   whole. */
const coverageSetOf = (rollup, identity, records) => {
    const own = { branch_ids: [Number(identity.branch_id)], created_dates: [identity.created_date ?? null] };
    if (rollup.basis === ONE_RECORD_BASIS) return own;
    const byKey = new Map((Array.isArray(records) ? records : []).map((record) => [record.unique_customer_id, record]));
    const found = rollup.keys.map((key) => byKey.get(key));
    if (found.some((record) => !record)) return null;
    return {
        branch_ids: found.map((record) => Number(record.branch_id)),
        created_dates: found.map((record) => record.created_date ?? null),
    };
};

/* Next occurrences of the EFFECTIVE occasions via crm.next_occurrence (29-Feb
   is observed on 28-Feb in non-leap years). $1 crm.customers.id, $2 IST today. */
const OCCASIONS_SQL = `
        SELECT o.next_birthday::text AS next_birthday,
               o.next_anniversary::text AS next_anniversary,
               LEAST(o.next_birthday, o.next_anniversary)::text AS next_occasion_date,
               CASE WHEN o.next_birthday IS NULL AND o.next_anniversary IS NULL THEN NULL
                    WHEN o.next_birthday = o.next_anniversary THEN 'birthday_and_anniversary'
                    WHEN o.next_anniversary IS NULL OR o.next_birthday < o.next_anniversary THEN 'birthday'
                    ELSE 'anniversary' END AS next_occasion_type,
               (LEAST(o.next_birthday, o.next_anniversary) - $2::date) AS days_until
          FROM (SELECT crm.next_occurrence(COALESCE(cu.corrected_birthday, cu.birthday), $2::date) AS next_birthday,
                       crm.next_occurrence(COALESCE(cu.corrected_anniversary, cu.anniversary), $2::date) AS next_anniversary
                  FROM crm.customers cu
                 WHERE cu.id = $1) o
    `;

/* Category mix ("kya kya kharida") from the sale lines of LINKED bills, gross
   (qty>0) and return (qty<0) split. Branch + invoice + FY date range reach
   sales.transactions through its indexes; unique_bill_id keeps the match exact. */
/* U202: over the same effective bill set as the lifetime totals. */
const categoryMixSql = (withLinks) => `
        SELECT
            COALESCE(s._main_category, 'others')                                               AS cat,
            SUM(GREATEST(COALESCE(s.qty, 0), 0))::int                                          AS pieces,
            COALESCE(SUM(CASE WHEN s.qty > 0 THEN s.finalsalepricewithtax ELSE 0 END), 0)       AS gross_value,
            COALESCE(SUM(CASE WHEN s.qty < 0 THEN ABS(s.finalsalepricewithtax) ELSE 0 END), 0)  AS return_value
          FROM ${withLinks ? EFFECTIVE_BILL_NET_FROM : 'payments.v_bill_net b'}
          JOIN sales.v_transactions s
            ON s._branch_id = b._branch_id
           AND s.invno = b.invoice_no
           AND s.sale_date >= make_date(b.fy_year, 4, 1)
           AND s.sale_date <  make_date(b.fy_year + 1, 4, 1)
           AND s.unique_bill_id = b.unique_bill_id
         ${withLinks ? '' : 'WHERE b.linked_unique_customer_id = ANY($1::text[])'}
         GROUP BY 1
         ORDER BY gross_value DESC NULLS LAST, cat
    `;

/* Possible related records (U210, C360-06): how many OTHER customer records
   the viewer may open have a mobile with the same last 10 digits. The rule is
   the directory's (crmCustomer buildDirectoryDisplayStatement shared_mobile)
   and the count is the total of the shared_mobile related section: the same
   join, the same exclusion of this record and the viewer's customer scope on
   alias o. Listed only, never merged. A mobile with fewer than 10 digits is
   not comparable, so the count is NULL ("not comparable"), never 0; a
   comparable mobile no other visible record shares is a real 0.
   Comparability is the directory's own comparableMobileSql (at least 10
   digits), imported rather than restated, so the two can never drift.
   $1 crm.customers.id, the scope's parameters from $2. */
export const sharedMobileCountSql = (scopeSql) => `
        SELECT CASE WHEN ${comparableMobileSql('me.mobile')}
                    THEN (SELECT COUNT(o.id)::int
                            FROM crm.v_customers o
                           WHERE ${mobileLast10Sql('o.mobile')} = ${mobileLast10Sql('me.mobile')}
                             AND o.id <> me.id
                             AND ${scopeSql})
               END AS shared_mobile_records
          FROM crm.customers me
         WHERE me.id = $1
    `;

const STORAGE_NOT_CONFIGURED = 'storage_not_configured';

/* 'ok' | 'storage_not_configured' (the optional table is missing) | 'failed'. */
const settledSection = (result, name, { optionalRelation } = {}) => {
    if (result.status === 'fulfilled') return 'ok';
    if (optionalRelation && isMissingRelation(result.reason, optionalRelation)) return STORAGE_NOT_CONFIGURED;
    console.warn(`[crm-profile] ${name} section failed: ${result.reason?.message}`);
    return 'failed';
};

const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

/* Optional selected period: both dates or neither, calendar-valid (the MIS
   validator), in order, and not beyond the IST business date. */
const profilePeriod = (from, to) => {
    const given = (value) => value !== undefined && value !== null && value !== '';
    if (!given(from) && !given(to)) return null;
    if (!given(from) || !given(to)) throw badRequest('Choose both period dates.');
    const start = validMisDate(from);
    const end = validMisDate(to);
    if (start > end || end > todayIST()) throw badRequest('Period dates must be in order and cannot extend into the future.');
    return { from: start, to: end };
};

/* Which fields the source sync rewrites and which the CRM owns. Source and
   financial fields have no edit endpoint; a date is a CRM override only while
   a correction is stored. The contact preference (do not contact, W9-02) is
   CRM-owned: the sync never writes it. */
export const profileFieldOwnership = (identity) => ({
    customer_name: 'source',
    customer_id: 'source',
    mobile: 'source',
    email: 'source',
    showroom: 'source',
    rso_name: 'source',
    created_date: 'source',
    birthday: identity?.birthday_corrected ? 'crm_override' : 'source',
    anniversary: identity?.anniversary_corrected ? 'crm_override' : 'source',
    follow_up_assignee: 'crm',
    contact_preference: 'crm',
    bills: 'source',
    payments: 'source',
    kitty_accounts: 'source',
});

const pick = (row, fields) => Object.fromEntries(fields.map((field) => [field, row?.[field] ?? null]));

/* Occasion dates with a placeholder year (C360-25). The source sync already
   stores exactly 01-Jan-1900 as "no date" (crmStorage parseDateOrSentinel).
   Any other date in or before 1900 keeps a real day and month, but its year
   cannot be a living customer's birth or wedding year, so it is shown as
   "DD Mon (year not recorded)" and no age or anniversary count is derived
   from it. Nothing is rewritten: the stored date stays as the source sent it.
   The Celebrations register applies the same limit in SQL
   (celebrations.service.js imports OCCASION_YEAR_UNKNOWN_MAX). */
export const OCCASION_YEAR_UNKNOWN_MAX = 1900;
export const OCCASION_YEAR_RULE = `year_${OCCASION_YEAR_UNKNOWN_MAX}_or_earlier_is_not_recorded`;
/** true / false for a 'YYYY-MM-DD' occasion; null when there is no date. */
export const occasionYearKnown = (value) => {
    const match = /^(\d{4})-\d{2}-\d{2}/.exec(String(value ?? ''));
    if (!match) return null;
    return Number(match[1]) > OCCASION_YEAR_UNKNOWN_MAX;
};

/* OB-23 (owner decision 20-Sep-2026, OWNER_DECISIONS batch 12: "the linked
   profile is what Customer 360 totals use"). Eligible purchases are the one
   figure that cannot be rolled up in SQL here, because
   customerPurchaseSummaries answers PER KEY. They are combined in one place,
   with the two traps written out:

     - an AVERAGE is never averaged. The overall average bill value is the
       summed net over the summed count, which is the true average of the
       whole set; averaging the per-record averages would weight a record
       with one bill the same as one with fifty.
     - "the last qualifying bill" is not a sum at all. It is the LATEST bill
       across the set, carried whole (its id, invoice, date and net), so the
       date on screen always belongs to the bill named beside it.

   ONE record in the set returns that record's own row untouched, byte for
   byte, so a profile with nothing linked is exactly what it was before. */
const rollupPurchase = (summaries, keys) => {
    const rows = keys.map((key) => summaries.get(key)).filter(Boolean);
    if (rows.length === 0) return null;
    if (rows.length === 1) return rows[0];
    const numbers = (field) => rows.map((row) => row[field])
        .filter((value) => value !== null && value !== undefined && Number.isFinite(Number(value)))
        .map(Number);
    /* A figure nobody reported stays null: a missing part is never a zero. */
    const sum = (field) => {
        const values = numbers(field);
        return values.length ? values.reduce((total, value) => total + value, 0) : null;
    };
    const money = (value) => (value === null ? null : value.toFixed(2));
    const earliest = (field) => rows.map((row) => row[field]).filter(Boolean).sort()[0] ?? null;
    const count = sum('eligible_bill_count');
    const net = sum('eligible_net');
    const last = rows.filter((row) => row.last_qualifying_purchase)
        .sort((a, b) => (a.last_qualifying_purchase < b.last_qualifying_purchase ? 1
            : a.last_qualifying_purchase > b.last_qualifying_purchase ? -1
                : String(b.last_qualifying_bill_id ?? '').localeCompare(String(a.last_qualifying_bill_id ?? ''))))[0] ?? null;
    const first = rows.filter((row) => row.first_qualifying_purchase)
        .sort((a, b) => (a.first_qualifying_purchase < b.first_qualifying_purchase ? -1
            : a.first_qualifying_purchase > b.first_qualifying_purchase ? 1
                : String(a.first_qualifying_bill_id ?? '').localeCompare(String(b.first_qualifying_bill_id ?? ''))))[0] ?? null;
    return {
        basis: rows[0].basis,
        as_of: rows[0].as_of,
        eligible_bill_count: count,
        first_qualifying_purchase: earliest('first_qualifying_purchase'),
        last_qualifying_purchase: last?.last_qualifying_purchase ?? null,
        eligible_gross: money(sum('eligible_gross')),
        eligible_returns: money(sum('eligible_returns')),
        eligible_net: money(net),
        average_bill_value: net !== null && count ? money(net / count) : null,
        first_qualifying_bill_id: first?.first_qualifying_bill_id ?? null,
        first_qualifying_invoice_no: first?.first_qualifying_invoice_no ?? null,
        last_qualifying_bill_id: last?.last_qualifying_bill_id ?? null,
        last_qualifying_invoice_no: last?.last_qualifying_invoice_no ?? null,
        last_qualifying_net: last?.last_qualifying_net ?? null,
    };
};

export const customerProfile = async ({ user, uniqueCustomerId, from, to } = {}) => {
    const key = typeof uniqueCustomerId === 'string' ? uniqueCustomerId : '';
    if (!isCustomerKey(key)) throw invalidCustomerKey();
    const period = profilePeriod(from, to);

    /* Two independent optional column sets on crm.customers: the OQ-06
       do-not-contact columns and the OB-19 WhatsApp opt-out columns. A
       database may have either, both or neither, so each has its own retry
       and each reports its own storage state. Both wrap a READ, which is safe
       to repeat. */
    const { identity: identityRow, accessScope, contactColumns, whatsappColumns } = await withContactColumns((columns) => (
        withWhatsappColumns((waColumns) => (
            withCustomerScope(user, { alias: 'c', start: 2 }, async (scope) => {
                const { rows } = await pool.query(profileIdentitySql(scope.sql, columns, waColumns), [key, ...scope.params]);
                return { identity: rows[0], accessScope: scope.access_scope, contactColumns: columns, whatsappColumns: waColumns };
            })))));
    if (!identityRow) return null;
    /* The do-not-contact state and the WhatsApp opt-out both leave the
       identity: each is a CRM field with its own change record, returned as
       contact_preference and whatsapp_consent below. */
    const { contact_restriction: contactRestriction, whatsapp_consent: whatsappConsent, ...identity } = identityRow;

    const asOf = todayIST();
    const asOfAt = new Date().toISOString();
    /* OB-23 (owner decision, batch 12): the LINKED IDENTITY is resolved FIRST,
       before any figure, because the money figures read its key set. It is
       deliberately not one of the parallel parts any more: a total must never
       start before the set it totals is known. A failed identity read falls
       back to THIS showroom record and says so (customerRollup), so a broken
       link can only ever narrow a total, never widen one.

       Scope: linkedIdentity lists only records the viewer could already open,
       so the rollup can never show a showroom the role scope hides. The
       records it could NOT open are counted and reported
       (records_outside_scope), never silently included and never silently
       dropped. Masking is untouched: no contact field is read here. */
    const identityLinks = await Promise.allSettled([linkedIdentity(user, identity)]).then(([settled]) => settled);
    const identityState = settledSection(identityLinks, 'linked_identity');
    const rollup = rollupSetOf(identity, identityState === 'ok' ? identityLinks.value : null);
    /* OB-23: the coverage test's own record set - the same one the purchase
       figure is read over, so the inactivity segment cannot mix the two. */
    const coverageSet = coverageSetOf(rollup, identity, identityState === 'ok' ? identityLinks.value.records : null);
    /* U202: every bill figure (lifetime, eligible purchases, category mix,
       the selected period, the Bills count) and the Kitty counts apply the
       current manual links when the link storage exists, the same basis as
       the Bills and Kitty sections; without it, source links only. */
    const [lifetime, purchaseHistory, categoryMix, freshness, kitty, tasks, schemeFollowUp, coverage, occasions, periodResult, saleBills, paymentDocuments,
        sharedMobile, relationshipOwner] = await Promise.allSettled([
        withLinkOverrides((present) => pool.query(lifetimeSql(present), [rollup.keys])),
        withLinkOverrides((present) => customerPurchaseSummaries({ keys: rollup.keys, asOf, linkOverrides: present })),
        withLinkOverrides((present) => pool.query(categoryMixSql(present), [rollup.keys])),
        readBillNetFreshness(),
        withLinkOverrides((present) => pool.query(kittySummarySql(present), [rollup.branch_ids, rollup.codes])),
        (async () => {
            const taskScope = followUpTaskScope(user);
            return pool.query(taskSummarySql(taskScope.sql), [identity.id, ...taskScope.params]);
        })(),
        pool.query(SCHEME_FOLLOW_UP_SQL, [identity.branch_id, identity.customer_id, asOf]),
        /* OB-23: over the SAME record set as the purchase figure (coverageSet
           above); null when that set could not be built, which reads as a
           failed coverage part, never as a narrower one. */
        coverageSet ? pool.query(HISTORY_COVERAGE_SQL, [coverageSet.branch_ids, coverageSet.created_dates])
            : Promise.reject(new Error('The linked identity did not yield a coverage set.')),
        pool.query(OCCASIONS_SQL, [identity.id, asOf]),
        period
            ? withLinkOverrides((present) => pool.query(customerPeriodSummarySql({ keysParam: '$1', fromParam: '$2', toParam: '$3', linkOverrides: present }),
                [rollup.keys, period.from, period.to]))
            : Promise.resolve(null),
        withLinkOverrides((present) => pool.query(saleBillsCountSql(present), [rollup.keys])),
        /* Payments stay THIS showroom record: a payment document carries a
           showroom and a customer code, and the Payments list is that
           showroom's. The payload says so in `covers` below. */
        pool.query(PAYMENT_DOCUMENTS_COUNT_SQL, [identity.branch_id, identity.customer_id]),
        /* U210: other records the viewer may open with the same last 10
           mobile digits, in the viewer's own customer scope (alias o). */
        withCustomerScope(user, { alias: 'o', start: 2 }, (scope) => pool.query(sharedMobileCountSql(scope.sql), [identity.id, ...scope.params])),
        /* OB-18 (3): the RSO of the most recent sale or Kitty enrolment,
           across the linked identity - the person's most recent contact,
           whichever showroom it happened at. */
        withLinkOverrides((present) => pool.query(relationshipOwnerSql(present), [rollup.keys, rollup.branch_ids, rollup.codes])),
    ]);

    const state = {
        lifetime: settledSection(lifetime, 'lifetime'),
        purchase_history: settledSection(purchaseHistory, 'purchase_history'),
        category_mix: settledSection(categoryMix, 'category_mix'),
        kitty: settledSection(kitty, 'kitty'),
        tasks: settledSection(tasks, 'follow_up_tasks', { optionalRelation: 'customer_tasks' }),
        scheme_follow_up: settledSection(schemeFollowUp, 'scheme_follow_up'),
        coverage: settledSection(coverage, 'history_coverage'),
        occasions: settledSection(occasions, 'occasions'),
        period: period ? settledSection(periodResult, 'period') : null,
        bills: settledSection(saleBills, 'sale_bills'),
        payments: settledSection(paymentDocuments, 'payment_documents'),
        shared_mobile: settledSection(sharedMobile, 'shared_mobile'),
        linked_identity: identityState,
        relationship_owner: settledSection(relationshipOwner, 'relationship_owner'),
    };

    /* Purchase (observed qualifying, the MIS definition). */
    const purchaseRow = state.purchase_history === 'ok' ? rollupPurchase(purchaseHistory.value.value, rollup.keys) : null;
    const purchase = {
        status: state.purchase_history,
        basis: PURCHASE_HISTORY_BASIS,
        as_of: asOf,
        eligible_bill_count: purchaseRow?.eligible_bill_count ?? null,
        eligible_net: purchaseRow?.eligible_net ?? null,
        average_bill_value: purchaseRow?.average_bill_value ?? null,
        last_bill: purchaseRow?.last_qualifying_bill_id ? {
            unique_bill_id: purchaseRow.last_qualifying_bill_id,
            invoice_no: purchaseRow.last_qualifying_invoice_no,
            purchase_date: purchaseRow.last_qualifying_purchase,
            net: purchaseRow.last_qualifying_net,
        } : null,
    };

    /* Kitty accounts (current source snapshots), over the Kitty list's set. */
    const kittyRow = state.kitty === 'ok' ? kitty.value.value.rows[0] : null;
    const kittySummary = {
        status: state.kitty,
        basis: 'source_account_snapshots',
        link_basis: state.kitty === 'ok' ? LINK_BASIS(kitty.value.linkOverrides) : null,
        ...pick(kittyRow, ['accounts_total', 'accounts_active', 'accounts_closed', 'accounts_in_latest_snapshot', 'latest_snapshot_at']),
        /* OB-18 (1): a CALCULATION, with the basis and the accounts it covers,
           so the screen can say so and never present it as a source figure. */
        paid_to_date: kittyRow?.paid_to_date ?? null,
        paid_to_date_accounts: kittyRow?.paid_to_date_accounts ?? null,
        paid_to_date_basis: KITTY_PAID_BASIS,
    };
    /* OB-18 (3): the RSO of the most recent sale or Kitty enrolment, with the
       date that contact happened. Null when there is no dated contact at all. */
    const relationshipOwnerRow = state.relationship_owner === 'ok' ? (relationshipOwner.value.value.rows[0] ?? null) : null;
    const relationshipOwnerSummary = {
        status: state.relationship_owner,
        basis: 'rso_of_most_recent_sale_bill_or_kitty_enrolment',
        permanent: false,
        ...pick(relationshipOwnerRow, ['rso_name', 'rso_emp_code', 'since', 'source']),
    };

    /* Tab counts that match their lists; a failed part is null, never zero. */
    const billsSummary = {
        status: state.bills,
        basis: 'sale_bills_only_payment_documents_under_payments',
        link_basis: state.bills === 'ok' ? LINK_BASIS(saleBills.value.linkOverrides) : null,
        sale_bills_total: state.bills === 'ok' ? (saleBills.value.value.rows[0]?.sale_bills_total ?? null) : null,
    };
    const paymentsSummary = {
        status: state.payments,
        basis: 'recorded_payment_documents_not_an_allocation_ledger',
        documents_total: state.payments === 'ok' ? (paymentDocuments.value.rows[0]?.documents_total ?? null) : null,
    };

    /* Follow-ups: general tasks (optional storage) and scheme callbacks. */
    const taskRow = state.tasks === 'ok' ? tasks.value.rows[0] : null;
    const followUp = {
        status: [state.tasks, state.scheme_follow_up].includes('failed') ? 'failed'
            : (state.tasks === STORAGE_NOT_CONFIGURED ? STORAGE_NOT_CONFIGURED : 'ok'),
        tasks_status: state.tasks,
        scheme_status: state.scheme_follow_up,
        timezone: 'Asia/Kolkata',
        ...pick(taskRow, ['next_task_due_at', 'next_task_id', 'next_task_reason', 'next_task_assignee_name', 'overdue_tasks', 'open_tasks',
            'current_assignee_name', 'current_assignee_employee_id', 'open_tasks_outside_scope']),
        /* Customer 360's Next action: the earliest-due open task, overdue
           first, that Follow-ups opens for this viewer (never a celebration
           call). Null when there is none. */
        action_task_basis: ACTION_TASK_BASIS,
        action_task: taskRow?.action_task_id ? {
            id: taskRow.action_task_id,
            due_at: taskRow.action_task_due_at ?? null,
            reason: taskRow.action_task_reason ?? null,
            workflow: taskRow.action_task_workflow ?? null,
            task_state: taskRow.action_task_state ?? null,
            assignee_name: taskRow.action_task_assignee_name ?? null,
            overdue: taskRow.action_task_overdue === true,
        } : null,
        next_scheme_follow_up_date: state.scheme_follow_up === 'ok' ? (schemeFollowUp.value.rows[0]?.next_scheme_follow_up_date ?? null) : null,
    };

    /* Segments. Inactivity needs the purchase part; "never purchased" also
       needs the history coverage. A missing input is a failed segment, never a
       guessed bucket.

       OB-23 (review follow-up, 21-Sep-2026): the purchase part is rolled up
       across the linked identity, so the coverage part is too - the same
       records, weakest record decides (rollupCoverage). Both rest on
       `rollup.basis`, which `summary.rollup.covers.segments` states in the
       payload, so no reader has to guess which basis the bucket used. */
    const historyConfig = salesHistoryStartConfig();
    const coverageRows = state.coverage === 'ok' ? (coverage.value.rows ?? []) : [];
    const rolledCoverage = state.coverage === 'ok' ? rollupCoverage(coverageRows, historyConfig.configured) : null;
    const lastPurchase = purchaseRow?.last_qualifying_purchase ?? null;
    let inactivity = null;
    let inactivityState = 'ok';
    if (state.purchase_history !== 'ok') inactivityState = 'failed';
    else if (!lastPurchase && state.coverage !== 'ok') inactivityState = 'failed';
    else {
        inactivity = classifyInactivity({
            lastQualifyingPurchase: lastPurchase,
            customerCreatedDate: rolledCoverage?.customerCreatedDate ?? null,
            historyStart: rolledCoverage?.historyStart ?? null,
            coverageComplete: rolledCoverage?.coverageComplete ?? null,
            asOf,
        });
    }
    const segments = {
        status: inactivityState === 'ok' && state.purchase_history === 'ok' && state.kitty === 'ok' ? 'ok' : 'failed',
        /* WHICH RECORDS the bucket rests on, and how many the completeness
           test actually covered - a count, so a set that lost a record cannot
           read as a whole one. */
        covers: rollup.basis,
        coverage_records: state.coverage === 'ok' ? coverageRows.length : null,
        inactivity_bucket: inactivity?.inactivity_bucket ?? null,
        inactivity_as_of: inactivity?.inactivity_as_of ?? null,
        inactivity_thresholds: inactivity?.inactivity_thresholds ?? null,
        inactivity_basis: inactivity?.inactivity_basis ?? null,
        inactivity_reason: inactivity?.inactivity_reason ?? null,
        history_start: inactivity?.history_start ?? null,
        history_start_config: historyConfig.state,
        coverage_complete: inactivity?.coverage_complete ?? null,
        repeat_buyer: purchaseRow ? purchaseRow.eligible_bill_count >= 2 : null,
        kitty_member: kittyRow ? kittyRow.accounts_total > 0 : null,
    };

    const occasionRow = state.occasions === 'ok' ? occasions.value.rows[0] : null;
    const periodRow = state.period === 'ok' ? periodResult.value.value.rows[0] : null;
    /* A failed part and a mobile that is not comparable are both null (the
       sections map says which); only a comparable mobile gives a count. */
    const sharedMobileRecords = state.shared_mobile === 'ok'
        ? finiteOrNull(sharedMobile.value.rows[0]?.shared_mobile_records)
        : null;
    /* OB-23: the linked identity. When the part failed the profile says so and
       falls back to this one showroom record; it never guesses a link. */
    const linkedIdentityBlock = state.linked_identity === 'ok' ? identityLinks.value : {
        status: 'failed',
        records: [],
        auto_linked: null,
        manually_linked: null,
        linked_records: null,
        showrooms: null,
        customer_since: null,
        override: null,
        can_unlink: false,
        mobile_linkable: null,
        not_linkable_reason: null,
        rollup: null,
    };
    /* OB-23 (owner decision, batch 12): WHICH figures cover the linked
       identity and which cover this showroom record alone, said in the
       payload so no screen has to guess and no reader has to.

       The owner named the totals: lifetime value, eligible purchases,
       category mix, the Bills count and the Kitty counts. The Bills and Kitty
       LISTS follow them, because a tab count that did not match its own list
       would be worse than either. Relationship owner follows too: "the RSO of
       the most recent contact" is a fact about the person.

       Payments, follow-ups, calls, occasions, the timeline and Possible
       related records stay THIS showroom record - a payment document, a task
       and a timeline event each belong to one showroom - and say so here.
       That boundary is a statement, not an oversight. */
    const rollupMeta = {
        basis: rollup.basis,
        rule: rollup.basis === ONE_RECORD_BASIS
            ? 'This showroom customer ID only.'
            : 'Every showroom customer ID linked to this person that you can open.',
        records: rollup.records_in_scope,
        /* Linked IDs this viewer cannot open: stated, never included and
           never dropped in silence. null when the identity read failed. */
        records_outside_scope: rollup.records_outside_scope,
        identity_status: identityState,
        covers: {
            lifetime: rollup.basis,
            purchase: rollup.basis,
            category_mix: rollup.basis,
            bills: rollup.basis,
            kitty: rollup.basis,
            relationship_owner: rollup.basis,
            period: rollup.basis,
            /* The inactivity bucket, history start, coverage and repeat-buyer
               flag: the rolled-up last purchase AND the rolled-up completeness
               test behind it, weakest record deciding. */
            segments: rollup.basis,
            payments: ONE_RECORD_BASIS,
            follow_up: ONE_RECORD_BASIS,
            occasions: ONE_RECORD_BASIS,
            timeline: ONE_RECORD_BASIS,
            shared_mobile: ONE_RECORD_BASIS,
        },
    };
    const summary = {
        as_of: { date: asOf, at: asOfAt, timezone: 'Asia/Kolkata' },
        rollup: rollupMeta,
        purchase,
        kitty: kittySummary,
        relationship_owner: relationshipOwnerSummary,
        bills: billsSummary,
        payments: paymentsSummary,
        follow_up: followUp,
        segments,
        /* Possible related records (U210): the Possible related records
           section's total; null when it failed or the mobile has fewer than
           10 digits. */
        shared_mobile_records: sharedMobileRecords,
        /* OB-23: how many OTHER showroom IDs this profile covers, and whether
           the mobile number is what put them there. A failed part is null,
           never zero — a customer with no linked ID reads 0 only when the
           identity part answered. */
        linked_records: state.linked_identity === 'ok' ? linkedIdentityBlock.linked_records : null,
        identifiers: {
            canonical_key: identity.unique_customer_id,
            source_customer_code: identity.customer_id,
            source: identity.last_source ?? null,
            showroom_namespace: identity.branch_code ?? null,
            showroom_id: identity.branch_id,
        },
        occasions: {
            status: state.occasions,
            as_of: asOf,
            basis: 'effective_dates_crm_correction_over_source',
            ...pick(occasionRow, ['next_birthday', 'next_anniversary', 'next_occasion_date', 'next_occasion_type', 'days_until']),
        },
        dates: {
            birthday: { source: identity.birthday_source, effective: identity.birthday_effective, corrected: identity.birthday_corrected },
            anniversary: { source: identity.anniversary_source, effective: identity.anniversary_effective, corrected: identity.anniversary_corrected },
            corrected_by_name: identity.dates_corrected_by_name ?? null,
            corrected_at: identity.dates_corrected_at ?? null,
            /* C360-25: false = day and month only; show no year and no age. */
            birthday_year_known: occasionYearKnown(identity.birthday_effective ?? identity.birthday),
            anniversary_year_known: occasionYearKnown(identity.anniversary_effective ?? identity.anniversary),
            year_rule: OCCASION_YEAR_RULE,
        },
        period: period ? {
            status: state.period,
            from: period.from,
            to: period.to,
            basis: PURCHASE_HISTORY_BASIS,
            as_of: period.to,
            ...pick(periodRow, ['eligible_bill_count', 'eligible_gross', 'eligible_returns', 'eligible_net']),
        } : null,
    };

    /* OQ-05: phone and email are masked below manager. The raw values never
       leave the server for a masked viewer. */
    const masked = contactMasked(user);
    return {
        identity: maskContactFields(identity, masked),
        access_scope: accessScope,
        contact_masked: masked,
        /* OQ-06: captured in the app. restriction is unknown | allowed |
           do_not_call | do_not_contact, with the latest change's reason,
           where it was made (source), when and by whom. storage
           'not_configured' means the approved columns are not applied yet. */
        contact_preference: contactRestrictionOf(contactRestriction, { configured: contactColumns }),
        /* OB-19 (owner decision 20-Sep-2026): WhatsApp consent is ASSUMED YES.
           `recorded` is true only for a stored "No" - there is no recorded
           yes here and no screen may show one. Do-not-contact above still
           blocks contact regardless of this flag. */
        whatsapp_consent: whatsappConsentOf(whatsappConsent, { configured: whatsappColumns }),
        /* Linked-bill basis (payments.v_bill_net), as of bills_as_of. */
        lifetime: state.lifetime === 'ok' ? (lifetime.value.value.rows[0] ?? null) : null,
        /* Observed qualifying purchases — the Customer MIS definition, read
           live through purchase_history.as_of. */
        purchase_history: purchaseRow,
        /* OB-23: the showroom IDs that make up this person, how each one got
           here ('self', 'mobile' for the automatic link, 'manual' for an admin
           correction) and the admin's unlink. The totals above still cover
           THIS showroom record's linked bills and Kitty accounts; the profile
           says which figures are which. */
        linked_identity: linkedIdentityBlock,
        category_mix: state.category_mix === 'ok' ? categoryMix.value.value.rows : null,
        summary,
        field_ownership: profileFieldOwnership(identity),
        sections: {
            lifetime: state.lifetime,
            purchase_history: state.purchase_history,
            category_mix: state.category_mix,
            kitty: kittySummary.status,
            follow_up: followUp.status,
            segments: segments.status,
            occasions: state.occasions,
            bills: state.bills,
            payments: state.payments,
            shared_mobile: state.shared_mobile,
            linked_identity: state.linked_identity === 'ok' ? linkedIdentityBlock.status : state.linked_identity,
            relationship_owner: state.relationship_owner,
            ...(period ? { period: state.period } : {}),
        },
        ...(freshness.status === 'fulfilled' ? freshness.value : billNetFreshnessFromNote(null)),
        history_basis: 'all_available_linked_records',
        financial_coverage: {
            receivable: 'source_unavailable',
            unallocated_credit: 'source_unavailable',
            kitty_collection_ledger: 'source_unavailable',
            full_lifetime_history: 'not_verified',
        },
    };
};
