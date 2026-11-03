import { normalizeReportingBranches, reportingSelection as reportingSelectionAll } from './reportingScope.service.js';

/* Sales expected-sets are selling showrooms only. Warehouses stay on stock. */
const reportingSelection = (user, branchCode, branchCodes, opts = {}) =>
    reportingSelectionAll(user, branchCode, branchCodes, { ...opts, sellingOnly: true });
import { dateOnly } from '../utils/dateOnly.js';
import { reportingDateRange, reportingMonthContext, reportingComparisonWindow, reportingDefaultFtdDate, reportingFtdWindow, REPORTING_COMPARISON_RULE } from '../utils/reportingDates.js';
import { withReportingSnapshot } from './reportingSnapshot.service.js';
import { loadReportCertifiedCoverage } from './reportCertifiedCoverage.service.js';
export { normalizeReportingBranches };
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
import { appendReportInfoSheet, formatIstDateTime, salesScopeLabel } from '../utils/exportMeta.js';
import { stockSumSql } from './stockReporting.rules.js';
import { saleScopeFilterSql } from './showroomSaleScope.rules.js';

/* ─── Constants ─────────────────────────────────────────────────────── */
const CATEGORY_SLUGS = ['gold-plain', 'diamond-jewellery', 'pjws', 'others'];

const BUCKET_TO_SLUG = {
    'gold-plain': 'gold-plain',
    'diamond':    'diamond-jewellery',
    'pjws':       'pjws',
    'other':      'others',
};

export const normalizeReportingCategory = (value) => {
    if (value == null || value === '') return null;
    const category = typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (!Object.hasOwn(BUCKET_TO_SLUG, category))
        throw Object.assign(new Error('Unknown sales category.'), { status: 400 });
    return category;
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
const dateRangeBounds = reportingDateRange;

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
export const resolveBranchFilter = async (user, branchCode, { client = pool } = {}) => {
    const code = String(branchCode || '').trim();
    if (!code) return undefined;
    /* ROSTER lookup for a selected showroom: is_active is explicit. A caller
       inside a reporting snapshot passes its client so scope and facts agree. */
    const { rows } = await client.query(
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
        sql += slug === 'others' ? ` AND COALESCE(_main_category,'others') = $${idx}` : ` AND _main_category = $${idx}`;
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

/* Shared reporting scope: roster first, then permission + selection + opening
 * date on every fact scan. Unknown/mixed-disallowed selections fail closed. */
const REPORT_ROSTER_PREDICATE = `EXISTS (SELECT 1 FROM core.v_active_branches reporting_branch
    WHERE reporting_branch.id = _branch_id AND reporting_branch.is_active = TRUE
      AND reporting_branch.sells = TRUE
      AND reporting_branch.active_since IS NOT NULL AND sale_date >= reporting_branch.active_since)`;
const reportingWhere = (user, from, to, cat, selection) => {
    const where = buildWhere(user, from, to, cat);
    const idx = where.params.length + 1;
    return { sql: `${where.sql} AND ${REPORT_ROSTER_PREDICATE} AND _branch_id = ANY($${idx}::int[])`,
        params: [...where.params, selection.ids], nextIdx: idx + 1 };
};
const reportDate = dateOnly;
const emptySalesCompleteness = to => to >= new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date())
    ? 'snapshot_verified_empty' : 'verified_empty';
const reportCoverage = (selection, to, observedIds, certifiedIds = []) => {
    const ids = new Set(observedIds.map(Number));
    const registered = selection.selected.filter((branch) => !reportDate(branch.active_since)).length;
    const future = selection.selected.filter((branch) => reportDate(branch.active_since) > to).length;
    const eligible = selection.selected.length - registered - future;
    const observed = selection.selected.filter((branch) => ids.has(Number(branch.id))).length;
    const empty = new Set(certifiedIds.map(Number).filter(id => !ids.has(id)));
    const certified = selection.selected.filter(branch => empty.has(Number(branch.id))).length;
    return { basis: 'observed_records', completeness: 'unverified', showrooms: selection.selected.length,
        eligibleShowrooms: eligible, observedShowrooms: observed, registeredShowrooms: registered,
        notOpenShowrooms: future, missingShowrooms: Math.max(0, eligible - observed - certified),
        ...(certified ? { basis:'observed_records_and_certified_empty', certifiedEmptyShowrooms:certified,
            coveredShowrooms:observed+certified, completeness:certified===eligible&&observed===0?emptySalesCompleteness(to):'unverified' } : {}) };
};
const certifiedSales = (client, selection, from, to) => loadReportCertifiedCoverage(client, { pipeline:'sales',branchIds:selection.ids,from,to });
const emptySalesIds = (proofs, selection, from, to) => selection.selected
    .filter(branch => proofs.emptyRange(Number(branch.id),from,to)).map(branch=>Number(branch.id));
const emptySalesSelection = (proofs, selection, from, to) => {
    const eligible=selection.selected.filter(branch=>reportDate(branch.active_since)&&reportDate(branch.active_since)<=to);
    if(!eligible.length)return null;
    const evidence=eligible.map(branch=>proofs.emptyRange(Number(branch.id),from,to));
    if(evidence.some(value=>!value))return null;
    return {coverageSource:'certified_empty',verifiedAsOf:evidence.map(value=>value.verifiedAsOf).sort()[0]};
};
const hasSalesObservation = row => Number(row?.pieces)>0;
const hasSalesCoverage = row => hasSalesObservation(row)||row?.coverageSource==='certified_empty';
const emptySalesRow = (row, proof) => !proof||hasSalesObservation(row)?row:({ ...row,
    ...Object.fromEntries(['pieces','sourceLines','bills','value','qty','branches','active_days','rsos','vendors','tax','discount',
        'new_cust_rows','existing_cust_rows','net_weight','net_weight_g','dmd_carat','gross_sale_value','return_value',
        'return_lines','undirected_lines'].map(name=>[name,0])),avg_ticket:null,return_ratio_pct:null,...proof });
const emptySalesMetadata = row => row?.coverageSource==='certified_empty'
    ? {coverageSource:row.coverageSource,verifiedAsOf:row.verifiedAsOf}:{};
const reportNumber = (value) => value == null || !Number.isFinite(Number(value)) ? null : Number(value);
/* Display labels for the canonical buckets. Antique and PJWS are one category
   (owner definition), so the 'pjws' slug reads 'Antique / PJWS' everywhere. */
const CATEGORY_LABELS = Object.freeze({
    'gold-plain': 'Gold Plain', 'diamond-jewellery': 'Diamond', 'pjws': 'Antique / PJWS', 'others': 'Others',
});
/* Sales with no main category (NULL _main_category) stay inside Others, so the
 * four buckets still reconcile to the total, and are disclosed beside it: a
 * reader can see how much of Others is unmapped (DASH-12). */
const unclassifiedColumns = (prefix = '') => `
                (${strictSum(`${prefix}finalsalepricewithtax`, { filter: `${prefix}_main_category IS NULL` })})::float AS unclassified_value,
                COUNT(*) FILTER (WHERE ${prefix}_main_category IS NULL)::int AS unclassified_pieces`;
const unclassifiedOf = (row, observed) => !observed ? null : !row ? { value: 0, pieces: 0, includedIn: 'others' }
    : { value: reportNumber(row.unclassified_value), pieces: reportNumber(row.unclassified_pieces), includedIn: 'others' };
/* The five reporting buckets (W8-06, the brief's default under OQ-13): Gold
 * Plain, Diamond, Antique / PJWS, Others (lines mapped to 'others' only) and
 * Unclassified (no main category) as a visible bucket of its own. They are
 * disjoint, so they add up to the total and no unmapped sale is dropped. The
 * dashboards render `buckets`; `byCategory` keeps the four canonical buckets
 * (Unclassified inside Others, disclosed) for the detail pages that read it.
 * Both come from one grouped scan: the 'others' group carries the split. */
export const REPORT_BUCKET_SLUGS = Object.freeze([...CATEGORY_SLUGS, 'unclassified']);
const bucketColumns = (prefix = '') => {
    const mapped = `${prefix}_main_category IS NOT NULL`;
    const unmapped = `${prefix}_main_category IS NULL`;
    return `
                (${strictSum(`${prefix}finalsalepricewithtax`, { filter: mapped })})::float AS classified_value,
                COUNT(*) FILTER (WHERE ${mapped})::int AS classified_pieces,
                (${strictSum(`${prefix}nw`, { filter: mapped })})::float AS classified_net_weight_g,
                (${strictSum(`${prefix}dmdwt`, { filter: mapped })})::float AS classified_dmd_carat,
                (${strictSum(`${prefix}nw`, { filter: unmapped })})::float AS unclassified_net_weight_g,
                (${strictSum(`${prefix}dmdwt`, { filter: unmapped })})::float AS unclassified_dmd_carat`;
};
/* Rows grouped by COALESCE(_main_category, 'others') → the five buckets. An
 * observed scope without a bucket's lines sold nothing there (0); an unknown
 * amount stays null; an unobserved scope has no figures at all. */
const reportBuckets = (rows, observed, grandValue) => {
    const byCat = new Map(rows.map((row) => [row.cat, row]));
    const others = byCat.get('others');
    const split = (side) => others ? { value: others[`${side}_value`], pieces: others[`${side}_pieces`],
        net_weight_g: others[`${side}_net_weight_g`], dmd_carat: others[`${side}_dmd_carat`] } : null;
    return REPORT_BUCKET_SLUGS.map((slug) => {
        const row = slug === 'others' ? split('classified') : slug === 'unclassified' ? split('unclassified') : byCat.get(slug) || null;
        const measure = (field) => !observed ? null : row ? reportNumber(row[field]) : 0;
        const value = measure('value');
        return { slug, label: slug === 'unclassified' ? 'Unclassified' : CATEGORY_LABELS[slug], value, pieces: measure('pieces'),
            pct: value == null ? null : grandValue > 0 ? Number(((value / grandValue) * 100).toFixed(1)) : null,
            net_weight_g: measure('net_weight_g'), dmd_carat: measure('dmd_carat'),
            weight_unit: slug === 'diamond-jewellery' ? 'ct' : 'g' };
    });
};
/* Returns inside the signed net (DASH-19). qty 1 is a sale line and qty -1 a
 * return line (sales-schema.sql); qty 0 is a legacy row with no direction, so
 * while one exists in the window the split is unknown (the caller nulls it).
 * The ratio's denominator is explicit: |return value| ÷ gross sale value,
 * rounded in SQL NUMERIC. */
const returnSplitColumns = () => {
    const gross = strictSum('finalsalepricewithtax', { filter: 'qty > 0' });
    const returned = strictSum('finalsalepricewithtax', { filter: 'qty < 0' });
    return `(${gross})::float AS gross_sale_value,
                    (${returned})::float AS return_value,
                    COUNT(*) FILTER (WHERE qty < 0)::int AS return_lines,
                    COUNT(*) FILTER (WHERE qty IS NULL OR qty = 0)::int AS undirected_lines,
                    (CASE WHEN (${gross}) > 0 THEN ROUND(ABS(${returned}) * 100 / (${gross}), 1) END)::float AS return_ratio_pct`;
};
/* Weights ride with the category split: grams for gold, Antique / PJWS and
 * others, carats for diamond. Null-strict like the amounts. */
const weightColumns = (prefix = '') => `
                (${strictSum(`${prefix}nw`)})::float AS net_weight_g,
                (${strictSum(`${prefix}dmdwt`)})::float AS dmd_carat`;
const reportCategories = (rows, observed, grandValue) => {
    const map = new Map(rows.map((row) => [row.cat, row]));
    return CATEGORY_SLUGS.map((slug) => {
        const row = map.get(slug);
        const value = observed ? row ? reportNumber(row.value) : 0 : null;
        const measure = (field) => !observed ? null : row ? reportNumber(row[field]) : 0;
        return { slug, label: CATEGORY_LABELS[slug], value, pieces: observed ? row ? reportNumber(row.pieces) : 0 : null,
            pct: value == null ? null : grandValue > 0 ? Number(((value / grandValue) * 100).toFixed(1)) : null,
            net_weight_g: measure('net_weight_g'), dmd_carat: measure('dmd_carat'),
            weight_unit: slug === 'diamond-jewellery' ? 'ct' : 'g',
            ...(slug === 'others' ? { unclassified: unclassifiedOf(row, observed) } : {}) };
    });
};

/* ─── Freshness (DASH-11) ───────────────────────────────────────────────
 * When the selected showrooms' sales for the window were last loaded, from
 * sales.branch_day_sync (refreshed inside every sales write). It is read per
 * selected active showroom, so an unselected showroom's later sync never makes
 * the selection look fresher. branch_day_sync holds a row only for a date with
 * records, so a showroom with no records in the window has no sync time.
 * Uses $1/$2 as the window bounds, like every reporting WHERE. */
const branchLastSyncSql = (alias) => `(SELECT MAX(sync.last_sync_at) FROM sales.branch_day_sync sync
            WHERE sync.branch_code = UPPER(TRIM(${alias}.code))
              AND sync.sale_date >= $1::date AND sync.sale_date <= $2::date
              AND ${alias}.active_since IS NOT NULL AND sync.sale_date >= ${alias}.active_since)`;
const reportFreshness = (rows, selection, to) => {
    const syncedById = new Map(rows.filter((row) => row.last_sync_at != null)
        .map((row) => [Number(row.id), new Date(row.last_sync_at).getTime()]));
    const eligible = selection.selected.filter((branch) => {
        const since = reportDate(branch.active_since);
        return since != null && since <= to;
    });
    const times = eligible.map((branch) => syncedById.get(Number(branch.id))).filter((time) => Number.isFinite(time));
    const instant = (time) => new Date(time).toISOString();
    return {
        lastSyncAt: times.length ? instant(Math.max(...times)) : null,
        oldestBranchSyncAt: times.length ? instant(Math.min(...times)) : null,
        source: 'sales.branch_day_sync', basis: 'latest_load_of_each_selected_showroom_in_window',
        eligibleShowrooms: eligible.length, showroomsWithSyncRecord: times.length,
    };
};

/* Null-strict sum. SUM() skips a NULL amount, so a partly unknown showroom,
 * day or category would read as a smaller, confident figure. One unknown line
 * makes the aggregate unknown instead (missing data is never shown as zero).
 * `filter` scopes one head inside an observed group, where no matching line is
 * a real zero. `present` names the column that proves a line exists when the
 * scan is LEFT JOINed from the roster (a showroom with no sales has one
 * all-NULL padding row). */
const strictSum = (column, { filter = null, present = '*' } = {}) => {
    const unknown = `COUNT(${present}) FILTER (WHERE ${filter ? `(${filter}) AND ` : ''}${column} IS NULL) > 0`;
    const known = filter ? `COALESCE(SUM(${column}) FILTER (WHERE ${filter}), 0)` : `SUM(${column})`;
    return `CASE WHEN ${unknown} THEN NULL ELSE ${known} END`;
};
/* Canonical FY / branch / invoice bill identity; a blank invoice is not a bill. */
const billCount = (prefix = '') =>
    `COUNT(DISTINCT CASE WHEN NULLIF(TRIM(${prefix}invno), '') IS NOT NULL THEN ${prefix}unique_bill_id END)`;
const saleValue = (prefix = '') => strictSum(`${prefix}finalsalepricewithtax`);
/* Per-BILL average (total sale ÷ unique invoices) — true ticket size. */
const avgTicket = (prefix = '') =>
    `(CASE WHEN ${billCount(prefix)} > 0 THEN (${saleValue(prefix)}) / ${billCount(prefix)} ELSE NULL END)`;
/* Every reporting payload below reads all of its statements from one
 * REPEATABLE READ snapshot (withReportingSnapshot) and says so. */
const REPORT_METADATA = Object.freeze({
    source: 'sales.v_transactions', readConsistency: 'repeatable_read_request',
    billIdentity: 'fy/branch_id/invoice_no', monetaryBasis: 'signed_source_line_amount', monetaryUnit: 'INR',
    unknownAmounts: 'any_unknown_line_amount_makes_the_aggregate_unknown', completeness: 'unverified',
});

/* Rows from GROUP BY GROUPING SETS ((period), (period, category)) → newest
 * period first, each with its four-category split. A category absent from an
 * observed period sold nothing that period (0); an unknown amount stays null. */
const periodSeries = (rows, key) => {
    const categoriesByPeriod = new Map();
    for (const row of rows) {
        if (Number(row.all_cats) === 1) continue;
        if (!categoriesByPeriod.has(row[key])) categoriesByPeriod.set(row[key], new Map());
        categoriesByPeriod.get(row[key]).set(row.cat, row);
    }
    return rows.filter((row) => Number(row.all_cats) === 1)
        .sort((a, b) => String(b[key]).localeCompare(String(a[key])))
        .map((row) => {
            /* A calendar slot with no records is a gap: every figure null. */
            if (row.pieces == null) return {
                [key]: row[key], observed: false, pieces: null, bills: null, value: null, avgTicket: null,
                byCategory: CATEGORY_SLUGS.map((slug) => ({ slug, value: null, pieces: null, pct: null })),
            };
            const value = reportNumber(row.value);
            const categories = categoriesByPeriod.get(row[key]) || new Map();
            return {
                [key]:     row[key],
                observed:  true,
                pieces:    Number(row.pieces) || 0,
                bills:     Number(row.bills)  || 0,
                value,
                avgTicket: reportNumber(row.avg_ticket),
                byCategory: CATEGORY_SLUGS.map((slug) => {
                    const hit = categories.get(slug);
                    const categoryValue = hit ? reportNumber(hit.value) : 0;
                    return {
                        slug,
                        value:  categoryValue,
                        pieces: hit ? Number(hit.pieces) || 0 : 0,
                        pct:    categoryValue != null && value != null && value > 0
                            ? Number(((categoryValue / value) * 100).toFixed(1)) : null,
                    };
                }),
            };
        });
};

/* ═══════════════════════════════════════════════════════════════════════
   COMPANY-WIDE OVERVIEW
   ═══════════════════════════════════════════════════════════════════════ */
export const overviewInsights = async ({ user, from, to, branchCode = null, branchCodes = null } = {}) => {
    const range = dateRangeBounds(from, to);
    normalizeReportingBranches(branchCodes ?? branchCode);   // a malformed filter is a 400 before any connection
    /* One snapshot for every statement: a sales sync that commits mid-request
       cannot leave totals, categories, showroom rows and trends reading
       different data (and that torn reply cached for the whole TTL). */
    return withReportingSnapshot(async (client) => {
        /* User-chosen showroom filter; an unknown or disallowed code denies the set. */
        const selection = await reportingSelection(user, branchCode, branchCodes, { client });
        const { sql: whereSql, params } = reportingWhere(user, range.from, range.to, null, selection);

        /* Headline totals + customer mix */
        const totalsSql = `
            SELECT
                COUNT(*)::int                                     AS pieces,
                (${strictSum('qty')})::int                        AS qty,
                (${saleValue()})::float                           AS value,
                ${avgTicket()}::float                             AS avg_ticket,
                ${billCount()}::int                               AS bills,
                COUNT(DISTINCT _branch_id)::int                   AS branches,
                /* ADMIN = shared counter login, not an RSO (owner rule) */
                COUNT(DISTINCT rsoname) FILTER (WHERE rsoname IS NOT NULL
                                                AND UPPER(TRIM(rsoname)) <> 'ADMIN')::int
                                                                  AS rsos,
                (${strictSum('taxamount')})::float                AS tax,
                (${strictSum('totaldiscount')})::float            AS discount,
                COUNT(*) FILTER (WHERE UPPER(COALESCE(sourcename, '')) LIKE '%NEW%')::int
                                                                  AS new_cust_rows,
                COUNT(*) FILTER (WHERE UPPER(COALESCE(sourcename, '')) LIKE '%EXIST%')::int
                                                                  AS existing_cust_rows
              FROM sales.v_transactions
             ${whereSql}`;

        /* Per-category breakdown */
        const catSql = `
            SELECT
                COALESCE(_main_category, 'others')                AS cat,
                COUNT(*)::int                                     AS pieces,
                (${saleValue()})::float                           AS value,
                ${avgTicket()}::float                             AS avg_ticket,
                (${strictSum('nw')})::float                       AS net_weight_g,
                (${strictSum('dmdwt')})::float                    AS dmd_carat,${unclassifiedColumns()}
              FROM sales.v_transactions
             ${whereSql}
             GROUP BY 1`;

        /* Every observed authorized branch; no top-N cutoff on roster metrics. */
        const branchSql = `
            SELECT
                ss._branch_id                                     AS branch_id,
                COALESCE(b.code, ss.branch_code, '—')             AS code,
                COALESCE(b.name, '')                              AS name,
                COUNT(*)::int                                     AS pieces,
                (${saleValue('ss.')})::float                      AS value,
                ${avgTicket('ss.')}::float                        AS avg_ticket
              FROM sales.v_transactions ss
         /* HISTORICAL: resolves the label of each sales line's showroom; the
            roster scope already comes from REPORT_ROSTER_PREDICATE. */
         LEFT JOIN core.branches b ON b.id = ss._branch_id
             ${whereSql}
             GROUP BY ss._branch_id, b.code, ss.branch_code, b.name
             ORDER BY value DESC NULLS LAST`;

        /* Top RSOs by value — ADMIN (shared counter login) is not an RSO */
        const rsoSql = `
            SELECT
                COALESCE(NULLIF(TRIM(rsoname), ''), '(UNASSIGNED)') AS name,
                COUNT(*)::int                                     AS pieces,
                ${billCount()}::int                               AS bills,
                (${saleValue()})::float                           AS value
              FROM sales.v_transactions
             ${whereSql}
               AND UPPER(TRIM(COALESCE(rsoname, ''))) <> 'ADMIN'
             GROUP BY 1
             ORDER BY value DESC NULLS LAST, name
             LIMIT 10`;

        /* The trend scans roll their own WHERE off $1/$2 plus a bare
           branchScope, so the showroom selection is threaded in explicitly:
           without it the KPI cards re-scope while the Date-wise and 13-month
           trends stay company-wide. Regression test: SUM(dailyTrend.value) must
           equal totals.value. Each series is ONE scan — GROUPING SETS returns
           the period total together with its per-category split. */
        const trendScope = branchScope(user, 4);
        const trendParams = [range.from, range.to, selection.ids, ...trendScope.params];
        const categoryExpr = `COALESCE(_main_category, 'others')`;
        /* Every calendar slot of the window comes from generate_series and is
           LEFT JOINed to the facts, so a slot with no records is present with
           null figures (a gap), never dropped and never a zero (DASH-20). */
        const periodSql = (periodExpr, alias, lowerBound, slotFormat, slotStep) => `
            WITH period_facts AS (
                SELECT
                    ${periodExpr}                                 AS ${alias},
                    ${categoryExpr}                               AS cat,
                    GROUPING(${categoryExpr})::int                AS all_cats,
                    COUNT(*)::int                                 AS pieces,
                    ${billCount()}::int                           AS bills,
                    (${saleValue()})::float                       AS value,
                    ${avgTicket()}::float                         AS avg_ticket
                  FROM sales.v_transactions
                 WHERE sale_date >= ${lowerBound}
                   AND sale_date <= $2::date
                   AND ${REPORT_ROSTER_PREDICATE} AND _branch_id = ANY($3::int[])
                   ${trendScope.sql}
                 GROUP BY GROUPING SETS ((${periodExpr}), (${periodExpr}, ${categoryExpr}))
            )
            SELECT to_char(slot, '${slotFormat}')                 AS ${alias},
                   period_facts.cat,
                   COALESCE(period_facts.all_cats, 1)             AS all_cats,
                   period_facts.pieces, period_facts.bills, period_facts.value, period_facts.avg_ticket
              FROM generate_series((${lowerBound})::timestamp, ($2::date)::timestamp, INTERVAL '${slotStep}') AS slot
              LEFT JOIN period_facts ON period_facts.${alias} = to_char(slot, '${slotFormat}')
             ORDER BY 1, 3 DESC, 2`;
        /* Monthly trend — last 13 months bucketed by sale_date. */
        const trendSql = periodSql(`to_char(date_trunc('month', sale_date), 'YYYY-MM')`, 'month',
            `(DATE_TRUNC('month', $1::date) - INTERVAL '12 months')`, 'YYYY-MM', '1 month');
        /* Daily trend — one row per calendar date in the selected range; the
           per-category split drives the chart tooltip's ratio. */
        const dailyTrendSql = periodSql(`to_char(sale_date, 'YYYY-MM-DD')`, 'date', '$1::date', 'YYYY-MM-DD', '1 day');
        /* ROSTER: the selected active showrooms (is_active is explicit), each
           with the time its sales for the window were last loaded. */
        const freshnessSql = `SELECT reporting_expected.id, ${branchLastSyncSql('reporting_expected')} AS last_sync_at
              FROM core.v_active_branches reporting_expected
             WHERE reporting_expected.is_active = TRUE AND reporting_expected.id = ANY($3::int[])`;

        // One transaction client runs one statement at a time: sequential by design.
        let t = (await client.query(totalsSql, params)).rows[0] || {};
        const cats = (await client.query(catSql, params)).rows;
        const branches = (await client.query(branchSql, params)).rows;
        const rsos = (await client.query(rsoSql, params)).rows;
        const trend = (await client.query(trendSql, trendParams)).rows;
        const dailyTrend = (await client.query(dailyTrendSql, trendParams)).rows;
        const freshness = reportFreshness((await client.query(freshnessSql, [range.from, range.to, selection.ids])).rows,
            selection, range.to);

        const certified = await certifiedSales(client,selection,range.from,range.to);
        t = emptySalesRow(t,emptySalesSelection(certified,selection,range.from,range.to));
        const observed = hasSalesCoverage(t);
        const grandValue = observed ? reportNumber(t.value) : null;
        const branchRowsById = new Map(
            branches
                .filter((branch) => branch.branch_id != null)
                .map((branch) => [Number(branch.branch_id), branch]),
        );
        /* active_since rides along on every row so the UI can tell a showroom
           that sold nothing apart from one that did not exist yet. `traded`
           marks which of the two a zero row is — never let the caller guess. */
        const stableBranchRows = selection.roster.map((branch) => {
            const original = branchRowsById.get(Number(branch.id));
            const activeSince = reportDate(branch.active_since);
            const selected = selection.ids.includes(Number(branch.id));
            const hit = selected ? emptySalesRow(original,certified.emptyRange(Number(branch.id),range.from,range.to)) : original;
            const traded = selected && hasSalesObservation(hit), covered=selected&&hasSalesCoverage(hit);
            return { branch_id: branch.id, code: branch.code, name: branch.name,
                pieces: covered ? reportNumber(hit.pieces) : null,
                value: covered ? reportNumber(hit.value) : null,
                avg_ticket: covered ? reportNumber(hit.avg_ticket) : null,
                active_since: activeSince, traded, selected, coverage: covered,...emptySalesMetadata(hit),
                coverage_state: !selected ? 'not_selected' : !activeSince ? 'registered'
                    : activeSince > range.to ? 'not_open' : traded ? 'data_present' : covered ? 'certified_empty' : 'missing' };
        });
        const coverage = reportCoverage(selection, range.to, stableBranchRows.filter((branch) => branch.traded).map((branch) => branch.branch_id),
            stableBranchRows.filter(branch=>branch.coverageSource==='certified_empty').map(branch=>branch.branch_id));

        const pct = (val) => val == null ? null : grandValue > 0 ? Number(((val / grandValue) * 100).toFixed(1)) : null;

        /* Build stable 4-category array */
        const CAT_ORDER = [
            { key: 'gold-plain',         label: 'Gold Plain',  unit: 'g',  short: 'gold-plain' },
            { key: 'diamond-jewellery',  label: 'Diamond',     unit: 'ct', short: 'diamond' },
            { key: 'pjws',               label: CATEGORY_LABELS.pjws, unit: 'g', short: 'pjws' },
            { key: 'others',             label: 'Other Sales', unit: 'g',  short: 'other' },
        ];
        const catMap = Object.fromEntries(cats.map((r) => [r.cat, r]));
        const categories = CAT_ORDER.map((c) => {
            const hasCategory = Object.hasOwn(catMap, c.key);
            const r = catMap[c.key] || {};
            const pieces = observed ? Number(r.pieces) || 0 : null;
            const value  = observed ? hasCategory ? reportNumber(r.value) : 0 : null;
            return {
                key:        c.key,
                slug:       c.short,
                label:      c.label,
                unit:       c.unit,
                pieces,
                value,
                pct:        pct(value),
                avgTicket:  observed && pieces > 0 ? reportNumber(r.avg_ticket) : null,
                /* Weights are null-strict too: an unknown weight line is not 0 g. */
                netWeight:  observed ? hasCategory ? reportNumber(r.net_weight_g) : 0 : null,
                dmdCarat:   observed ? hasCategory ? reportNumber(r.dmd_carat) : 0 : null,
                ...(c.key === 'others' ? { unclassified: unclassifiedOf(hasCategory ? r : null, observed) } : {}),
            };
        });

        return {
            range, selection: selection.public, coverage,
            totals: {
                ...emptySalesMetadata(t),
                pieces:    observed ? reportNumber(t.pieces) : null,
                qty:       observed ? reportNumber(t.qty) : null,
                value:     grandValue,
                avgTicket: observed ? reportNumber(t.avg_ticket) : null,
                bills:     observed ? reportNumber(t.bills) : null,
                /* COUNT(DISTINCT _branch_id) over the window — i.e. showrooms
                   that actually SOLD. Kept for compatibility, but it is not a
                   showroom count: it read "7 showrooms" directly above an
                   8-row grid because KHO never sells. Render `showrooms`
                   (the roster) and `showroomsTrading` instead. */
                branches:  observed ? reportNumber(t.branches) : null,
                showrooms:        coverage.showrooms,
                showroomsTrading: coverage.observedShowrooms,
                rsos:      observed ? reportNumber(t.rsos) : null,
                tax:       observed ? reportNumber(t.tax) : null,
                discount:  observed ? reportNumber(t.discount) : null,
                newCustRows:      observed ? reportNumber(t.new_cust_rows) : null,
                existingCustRows: observed ? reportNumber(t.existing_cust_rows) : null,
            },
            categories,
            branches: stableBranchRows.map((b) => {
                const value = reportNumber(b.value);
                return {
                    branchId:  Number(b.branch_id) || null,
                    code:      b.code,
                    name:      b.name,
                    pieces:    reportNumber(b.pieces),
                    value,
                    pct:       pct(value),
                    avgTicket: reportNumber(b.avg_ticket),
                    /* activeSince null = registered, never traded anywhere.
                       traded false with a real activeSince = open, but sold
                       nothing in this window. The UI must render those two
                       differently, and neither of them as a plain 0. */
                    activeSince: dateOnly(b.active_since),
                    traded:      !!b.traded,
                    selected: b.selected, coverage: b.coverage, coverage_state: b.coverage_state,...emptySalesMetadata(b),
                };
            }),
            rsos: rsos.map((r) => {
                const value = reportNumber(r.value);
                return {
                    name:   r.name,
                    pieces: Number(r.pieces) || 0,
                    bills:  Number(r.bills)  || 0,
                    value,
                    pct:    pct(value),
                };
            }),
            /* Daily trend for the selected range and the 13-month trend, both
             * newest first so tables read top-down as recent → older, each
             * with its per-category split for the chart tooltip. */
            dailyTrend: periodSeries(dailyTrend, 'date'),
            trend: periodSeries(trend, 'month'),
            freshness,
            metadata: { ...REPORT_METADATA, seriesGaps: 'null_slot_without_records',
                unclassifiedCategory: 'included_in_others_and_disclosed' },
        };
    });
};

/* ═══════════════════════════════════════════════════════════════════════
   PER-CATEGORY INSIGHTS
   ═══════════════════════════════════════════════════════════════════════ */
export const categoryInsights = args => scopedSalesDetail(args, 'category');

/* ═══════════════════════════════════════════════════════════════════════
   CEO PULSE — MTD vs Last-Month-MTD vs Last-Year-MTD
   "Where are we vs same window last month / last year?"
   ═══════════════════════════════════════════════════════════════════════ */

/** Three windows: "this", "last month (same window)", "last year (same window)".
 *  Two modes:
 *    - MTD mode (default): use asOf (defaults to yesterday IST). Windows are
 *      1st-of-month → asOf, then shifted back 1 month / 1 year.
 *    - Range mode: when both `from` and `to` are provided, they are the
 *      "this" window verbatim. LM/LY windows follow reportingComparisonWindow:
 *      calendar months that have fully elapsed (IST) against complete months;
 *      any other range, including a month still trading today, against the
 *      same elapsed days (day clamped).
 *  A comparison window that would overlap the selected range (e.g. a
 *  financial-year range against last month) is unavailable: its growth is
 *  null and its basis 'comparison-unavailable' — never a delta of a period
 *  against itself.
 *  FTD (owner decision OQ-01, "For The Day"): an explicit `asOf` also returns
 *  `ftd`, that one IST business date with the same contract as the selected
 *  period (thisMtd / lmMtd / lyMtd / growth / comparable / freshness; the
 *  comparison days are the same date last month and last year). Without an
 *  explicit asOf, `ftd` is null. When the selected range is exactly that date
 *  the two share one read.
 *  Every window carries `byCategory` (four canonical buckets, Unclassified
 *  inside Others and disclosed) and `buckets` (five disjoint buckets with
 *  Unclassified on its own, W8-06).
 *  When `cat` is supplied, all queries are scoped to that main_category. */
export const pulseInsights = async ({ user, asOf, from, to, cat = null, branchCode = null, branchCodes = null, snapshotClient = null } = {}) => {
    normalizeReportingBranches(branchCodes ?? branchCode);   // a malformed filter is a 400 before any connection
    /* asOf defaults to YESTERDAY in IST (today is partial — exclude), the
     * same date the FTD defaults to (reportingDefaultFtdDate, OQ-01).
     * Only used in MTD mode below. */
    let asOfStr = asOf || reportingDefaultFtdDate();

    cat = normalizeReportingCategory(cat);
    asOfStr = reportingDateRange(asOfStr, asOfStr).to;
    const rangeMode = !!(from || to);
    const current = rangeMode ? reportingDateRange(from, to)
        : reportingDateRange(`${asOfStr.slice(0, 7)}-01`, asOfStr);
    const { from: thisFrom, to: thisTo } = current;
    const thisWindow = { from: thisFrom, to: thisTo, available: true, reason: null };
    const momWindow = reportingComparisonWindow(thisFrom, thisTo, 1);
    const yoyWindow = reportingComparisonWindow(thisFrom, thisTo, 12);
    /* FTD only for an explicitly chosen date; a malformed one is a 400 before any connection. */
    const ftdWindow = asOf ? reportingFtdWindow(asOfStr) : null;

    /* A caller already inside a reporting snapshot (the showroom export) passes
       its client, so its Headline sheet reads the same data as its rows. */
    const report = async (client) => {
        /* Showroom filter applies to ALL THREE windows (this / last month /
           last year). Applying it to one window only would compare a single
           showroom against the whole company. Every query below goes through
           reportingWhere with this one selection. */
        const selection = await reportingSelection(user, branchCode, branchCodes, { client });

        /* Query one window — totals + per-category breakdown + observed showrooms.
           `withSync` also reads each showroom's last load (the headline window). */
        const windowData = async (window, { withSync = false } = {}) => {
            if (!window.available) return {
                window: { from: null, to: null, available: false, reason: window.reason },
                coverage: { basis: 'observed_records', completeness: 'unavailable', showrooms: selection.selected.length,
                    eligibleShowrooms: null, observedShowrooms: null, registeredShowrooms: selection.selected.filter(branch => !reportDate(branch.active_since)).length,
                    notOpenShowrooms: null, missingShowrooms: null },
                _observedIds: [], _rosterRows: [],
                totals: { pieces: null, bills: null, value: null, avgTicket: null, branches: null, activeDays: null, rsos: null,
                    grossSaleValue: null, returnValue: null, returnLines: null, undirectedLines: null, returnRatioPct: null },
                byCategory: reportCategories([], false, null),
                buckets: reportBuckets([], false, null),
            };

            const { sql: whereSql, params } = reportingWhere(user, window.from, window.to, cat, selection);
            let t = (await client.query(`
                SELECT
                    COUNT(*)::int                                  AS pieces,
                    ${billCount()}::int                            AS bills,
                    (${saleValue()})::float                        AS value,
                    ${avgTicket()}::float                          AS avg_ticket,
                    COUNT(DISTINCT _branch_id) FILTER (WHERE _branch_id IS NOT NULL)::int AS branches,
                    /* How many days in this window actually traded. It is
                       what separates "sales fell" from "the showroom did not
                       exist yet". Free: same scan. */
                    COUNT(DISTINCT sale_date)::int                 AS active_days,
                    COUNT(DISTINCT rsoname) FILTER (WHERE rsoname IS NOT NULL AND TRIM(rsoname) <> '' AND UPPER(TRIM(rsoname)) <> 'ADMIN')::int AS rsos,
                    ${returnSplitColumns()}
                  FROM sales.v_transactions ${whereSql}`, params)).rows[0] || {};
            const cats = (await client.query(`
                SELECT COALESCE(_main_category, 'others')          AS cat,
                       COUNT(*)::int                                AS pieces,
                       (${saleValue()})::float                      AS value,${weightColumns()},${unclassifiedColumns()},${bucketColumns()}
                  FROM sales.v_transactions ${whereSql} GROUP BY 1`, params)).rows;
            /* ROSTER: each selected active showroom (is_active is explicit), whether
               it has observed records in the window and, for the headline window,
               when its sales were last loaded. */
            const rosterRows = (await client.query(`SELECT reporting_expected.id,
                    EXISTS (SELECT 1 FROM sales.v_transactions ${whereSql}
                        AND _branch_id = reporting_expected.id) AS observed,
                    ${withSync ? branchLastSyncSql('reporting_expected') : 'NULL::timestamptz'} AS last_sync_at
                  FROM core.v_active_branches reporting_expected
                 WHERE reporting_expected.is_active = TRUE AND reporting_expected.id = ANY($${params.length}::int[])`, params)).rows;
            const observedIds = rosterRows.filter((branch) => branch.observed === true).map((branch) => Number(branch.id));
            const certified=await certifiedSales(client,selection,window.from,window.to);
            t=emptySalesRow(t,emptySalesSelection(certified,selection,window.from,window.to));
            const observed = hasSalesCoverage(t);
            const grandValue = observed ? reportNumber(t.value) : null;
            /* A legacy line without a sale/return direction makes the split unknown. */
            const directed = observed && Number(t.undirected_lines) === 0;
            return {
                window: { from: window.from, to: window.to },
                coverage: reportCoverage(selection, window.to, observedIds,emptySalesIds(certified,selection,window.from,window.to)),
                _observedIds: observedIds, _rosterRows: rosterRows,
                totals: {
                    ...emptySalesMetadata(t),
                    pieces:    observed ? reportNumber(t.pieces) : null,
                    bills:     observed ? reportNumber(t.bills) : null,
                    value:     grandValue,
                    avgTicket: observed ? reportNumber(t.avg_ticket) : null,
                    branches:  observed ? reportNumber(t.branches) : null,
                    activeDays: observed ? reportNumber(t.active_days) : null,
                    rsos:      observed ? reportNumber(t.rsos) : null,
                    grossSaleValue: directed ? reportNumber(t.gross_sale_value) : null,
                    returnValue:    directed ? reportNumber(t.return_value) : null,
                    returnLines:    observed ? reportNumber(t.return_lines) : null,
                    undirectedLines: observed ? reportNumber(t.undirected_lines) : null,
                    returnRatioPct: directed ? reportNumber(t.return_ratio_pct) : null,
                },
                byCategory: reportCategories(cats, observed, grandValue),
                buckets: reportBuckets(cats, observed, grandValue),
            };
        };

        /* Growth % helper — a percentage only against a positive base: a ₹0 or
           net-negative (returns-only) base has no meaningful % change. */
        const pctDelta = (now, base) => {
            if (now == null || base == null || !(base > 0)) return null;       // null = "no base to compare against"
            return Number((((now - base) / base) * 100).toFixed(1));
        };

        /* ─── Comparable-set growth (apples to apples) ───────────────────────
         * Real growth rate vs LM and LY can be inflated when new showrooms
         * opened in between (e.g. Mar 2025 had 2 stores, Mar 2026 has 4).
         * Restrict each pair of windows to branches present in BOTH periods. */
        const totalsForBranches = async (window, branchIds) => {
            if (!window.available || !branchIds.length) return { value: null, pieces: null, bills: null, activeDays: null, avgTicket: null };
            const { sql, params: ps, nextIdx } = reportingWhere(user, window.from, window.to, cat, selection);
            const row = (await client.query(
                `SELECT COUNT(*)::int                                  AS pieces,
                        ${billCount()}::int                            AS bills,
                        COUNT(DISTINCT sale_date)::int                 AS active_days,
                        (${saleValue()})::float                        AS value,
                        ((${saleValue()}) / NULLIF(${billCount()}, 0))::float AS avg_ticket
                   FROM sales.v_transactions ${sql}
                    AND _branch_id = ANY($${nextIdx}::int[])`,
                [...ps, branchIds])).rows[0] || {};
            const observed = Number(row.pieces) > 0;
            return {
                value: observed ? reportNumber(row.value) : null,
                pieces: observed ? reportNumber(row.pieces) : null,
                bills: observed ? reportNumber(row.bills) : null,
                activeDays: observed ? reportNumber(row.active_days) : null,
                avgTicket: observed ? reportNumber(row.avg_ticket) : null,
            };
        };

        /* One headline window against its LM and LY windows. The selected period
           and the FTD use this same contract, so the UI reads both one way. */
        const comparisonReport = async (current, lmWindow, lyWindow) => {
            const thisMtd = await windowData(current, { withSync: true });
            const lmMtd = await windowData(lmWindow);
            const lyMtd = await windowData(lyWindow);

            // Missing source observations are not evidence of a new showroom.
            const guarded = (nowT, baseT, fn) => nowT.value == null || baseT.value == null ? null : fn();
            const momMissing = thisMtd.totals.value == null || lmMtd.totals.value == null;
            const yoyMissing = thisMtd.totals.value == null || lyMtd.totals.value == null;

            const growth = {
                // Raw selected-set changes are labelled; headline callers use comparable.
                momBasis: !lmWindow.available ? 'comparison-unavailable' : momMissing ? 'no-observations' : 'all-selected-observations',
                yoyBasis: !lyWindow.available ? 'comparison-unavailable' : yoyMissing ? 'no-observations' : 'all-selected-observations',
                mom: {
                    value:  guarded(thisMtd.totals, lmMtd.totals, () => pctDelta(thisMtd.totals.value,  lmMtd.totals.value)),
                    pieces: guarded(thisMtd.totals, lmMtd.totals, () => pctDelta(thisMtd.totals.pieces, lmMtd.totals.pieces)),
                    bills:  guarded(thisMtd.totals, lmMtd.totals, () => pctDelta(thisMtd.totals.bills,  lmMtd.totals.bills)),
                    byCategory: CATEGORY_SLUGS.map((slug) => {
                        const a = thisMtd.byCategory.find((c) => c.slug === slug);
                        const b = lmMtd.byCategory.find((c) => c.slug === slug);
                        return { slug, pct: pctDelta(a?.value, b?.value) };
                    }),
                },
                yoy: {
                    value:  guarded(thisMtd.totals, lyMtd.totals, () => pctDelta(thisMtd.totals.value,  lyMtd.totals.value)),
                    pieces: guarded(thisMtd.totals, lyMtd.totals, () => pctDelta(thisMtd.totals.pieces, lyMtd.totals.pieces)),
                    bills:  guarded(thisMtd.totals, lyMtd.totals, () => pctDelta(thisMtd.totals.bills,  lyMtd.totals.bills)),
                    byCategory: CATEGORY_SLUGS.map((slug) => {
                        const a = thisMtd.byCategory.find((c) => c.slug === slug);
                        const b = lyMtd.byCategory.find((c) => c.slug === slug);
                        return { slug, pct: pctDelta(a?.value, b?.value) };
                    }),
                },
            };

            const thisBranches = new Set(thisMtd._observedIds);
            const lmBranches = new Set(lmMtd._observedIds);
            const lyBranches = new Set(lyMtd._observedIds);
            /* Like for like: a showroom opened after the comparison window began
               (N18 opened 15-Aug-2026) traded only part of it, so its few days
               would read as growth. It is left out of that pair and named. */
            const openedBy = new Map(selection.selected.map((branch) => [Number(branch.id), reportDate(branch.active_since)]));
            const openThroughout = (window) => (id) => {
                const since = openedBy.get(Number(id));
                return Boolean(since) && since <= window.from;
            };
            const openedLater = (window) => !window.available ? [] : selection.selected
                .filter((branch) => thisBranches.has(Number(branch.id)) && !openThroughout(window)(branch.id))
                .map((branch) => ({ code: branch.code, activeSince: reportDate(branch.active_since) }));
            const momIds = [...thisBranches].filter((id) => lmBranches.has(id) && openThroughout(lmWindow)(id));
            const yoyIds = [...thisBranches].filter((id) => lyBranches.has(id) && openThroughout(lyWindow)(id));

            const momThis = await totalsForBranches(current, momIds);
            const momLm = await totalsForBranches(lmWindow, momIds);
            const yoyThis = await totalsForBranches(current, yoyIds);
            const yoyLy = await totalsForBranches(lyWindow, yoyIds);

            // Same observed branch set in both windows; synchronization remains unverified.
            const comparableBasis = (window, ids) => !window.available ? 'comparison-unavailable'
                : ids.length ? 'observed-records' : 'no-common-observations';
            const comparable = {
                mom: {
                    window:  lmWindow,
                    branchCount: momIds.length,
                    openedLater: openedLater(lmWindow),
                    basis: comparableBasis(lmWindow, momIds),
                    coverageBasis: 'observed_records', completeness: 'unverified',
                    thisMtd: momThis,
                    lmMtd:   momLm,
                    growth:  {
                        value:  pctDelta(momThis.value,  momLm.value),
                        pieces: pctDelta(momThis.pieces, momLm.pieces),
                        bills:  pctDelta(momThis.bills,  momLm.bills),
                    },
                },
                yoy: {
                    window:  lyWindow,
                    branchCount: yoyIds.length,
                    openedLater: openedLater(lyWindow),
                    basis: comparableBasis(lyWindow, yoyIds),
                    coverageBasis: 'observed_records', completeness: 'unverified',
                    thisMtd: yoyThis,
                    lyMtd:   yoyLy,
                    growth:  {
                        value:  pctDelta(yoyThis.value,  yoyLy.value),
                        pieces: pctDelta(yoyThis.pieces, yoyLy.pieces),
                        bills:  pctDelta(yoyThis.bills,  yoyLy.bills),
                    },
                },
            };

            const freshness = reportFreshness(thisMtd._rosterRows, selection, current.to);
            for (const windowReport of [thisMtd, lmMtd, lyMtd]) { delete windowReport._observedIds; delete windowReport._rosterRows; }
            return { thisMtd, lmMtd, lyMtd, growth, comparable, freshness };
        };

        const selected = await comparisonReport(thisWindow, momWindow, yoyWindow);
        /* FTD: the chosen date against the same date last month and last year.
           When the selected range is that one date, the selected report is it. */
        const ftd = !ftdWindow ? null : {
            date: ftdWindow.date,
            ...(thisFrom === ftdWindow.date && thisTo === ftdWindow.date
                ? selected
                : await comparisonReport(ftdWindow.window, ftdWindow.mom, ftdWindow.yoy)),
        };
        return { asOf: asOfStr, rangeMode, cat, selection: selection.public,
            ...selected, ftd,
            metadata: { ...REPORT_METADATA, comparisonRule: REPORTING_COMPARISON_RULE,
                overlappingComparison: 'unavailable',
                ftd: ftdWindow ? 'one_ist_business_date_asOf_vs_same_date_last_month_and_last_year' : 'not_requested_pass_asOf',
                returnSplit: 'qty_gt_0_sale_qty_lt_0_return_unknown_while_any_qty_0_line',
                returnRatioBasis: 'abs(return value) / gross sale value',
                unclassifiedCategory: 'included_in_others_and_disclosed',
                categoryBuckets: 'five_disjoint_buckets_unclassified_separate' } };
    };
    return snapshotClient ? report(snapshotClient) : withReportingSnapshot(report);
};

/* ═══════════════════════════════════════════════════════════════════════
   DAY SNAPSHOT — totals + main-category ratio for a single date.
   Used by "Yesterday" + "Today (live)" dashboard cards. When `cat` is
   supplied, scoped to that main_category (used by category pages).
   ═══════════════════════════════════════════════════════════════════════ */
export const daySnapshot = async ({ user, date, cat = null, branchCode = null, branchCodes = null } = {}) => {
    const todayIST = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const day = reportingDateRange(date || todayIST, date || todayIST).to;
    cat = normalizeReportingCategory(cat);
    normalizeReportingBranches(branchCodes ?? branchCode);   // a malformed filter is a 400 before any connection
    return withReportingSnapshot(async (client) => {
        const selection = await reportingSelection(user, branchCode, branchCodes, { client });
        const { sql: whereSql, params } = reportingWhere(user, day, day, cat, selection);

        let t = (await client.query(`
            SELECT
                COUNT(*)::int                                  AS pieces,
                ${billCount()}::int                            AS bills,
                (${saleValue()})::float                        AS value,
                ${avgTicket()}::float                          AS avg_ticket
              FROM sales.v_transactions ${whereSql}`, params)).rows[0] || {};
        const cats = (await client.query(`
            SELECT COALESCE(_main_category, 'others')          AS cat,
                   COUNT(*)::int                                AS pieces,
                   (${saleValue()})::float                      AS value,${weightColumns()},${unclassifiedColumns()},${bucketColumns()}
              FROM sales.v_transactions ${whereSql} GROUP BY 1`, params)).rows;
        /* ROSTER: each selected active showroom (is_active is explicit), whether it
           has observed records on the day and when its sales were last loaded. */
        const rosterRows = (await client.query(`SELECT reporting_expected.id,
                EXISTS (SELECT 1 FROM sales.v_transactions ${whereSql}
                    AND _branch_id = reporting_expected.id) AS observed,
                ${branchLastSyncSql('reporting_expected')} AS last_sync_at
              FROM core.v_active_branches reporting_expected
             WHERE reporting_expected.is_active = TRUE AND reporting_expected.id = ANY($${params.length}::int[])`, params)).rows;
        const observedIds = rosterRows.filter((branch) => branch.observed === true).map((branch) => branch.id);
        const certified=await certifiedSales(client,selection,day,day);
        t=emptySalesRow(t,emptySalesSelection(certified,selection,day,day));
        const observed = hasSalesCoverage(t);
        const grandValue = observed ? reportNumber(t.value) : null;
        return {
            date: day, selection: selection.public,
            coverage: reportCoverage(selection, day, observedIds,emptySalesIds(certified,selection,day,day)),
            totals: {
                ...emptySalesMetadata(t),
                pieces:    observed ? reportNumber(t.pieces) : null,
                bills:     observed ? reportNumber(t.bills) : null,
                value:     grandValue,
                avgTicket: observed ? reportNumber(t.avg_ticket) : null,
            },
            byCategory: reportCategories(cats, observed, grandValue),
            buckets: reportBuckets(cats, observed, grandValue),
            freshness: reportFreshness(rosterRows, selection, day),
            metadata: { ...REPORT_METADATA, unclassifiedCategory: 'included_in_others_and_disclosed',
                categoryBuckets: 'five_disjoint_buckets_unclassified_separate' },
        };
    });
};

/* ═══════════════════════════════════════════════════════════════════════
   SHOWROOM HEAD ACTUALS — the one per-showroom Sale / Diamond / Antique
   reader shared by the Sales reports and Target vs Achievement. It uses the
   same reportingWhere, roster predicate and null-strict sum as pulse and the
   showroom rows, so a target's sale actual equals the showroom row and the
   pulse total for the same showroom and window.
   ═══════════════════════════════════════════════════════════════════════ */
/** Per-showroom actuals over [from, to], on the caller's snapshot client.
 *  Returns Map(branch_id → { total, diamond, antique, pieces }). Only showrooms
 *  with observed lines appear. In an observed showroom a head with no line is
 *  a real 0; any unknown amount in that head is null.
 *
 *  scope 'showroom_total' is the target dashboard's policy: the selection
 *  (resolved for the caller) already limits branches to their permission, and
 *  the 'user' role is shown its own showroom's whole total, labelled "Showroom
 *  total", beside its own figures (owner decision OQ-13, fifth batch). Any
 *  other scope applies the full permission layer, own-sales restriction
 *  included. `withBuckets` adds the five disjoint reporting buckets (W8-06) to
 *  each row for the dashboard path; other callers keep the four-bucket shape. */
/* The four canonical buckets as SQL filters, matching COALESCE(_main_category,
 * 'others'): an unmapped (NULL) category counts in Others and is also reported
 * on its own as `unclassified`. Constant literals, never user input. */
const CATEGORY_ACTUAL_FILTERS = Object.freeze([
    ['gold_plain', `_main_category = 'gold-plain'`],
    ['diamond', `_main_category = 'diamond-jewellery'`],
    ['pjws', `_main_category = 'pjws'`],
    ['others', `COALESCE(_main_category, 'others') = 'others'`],
]);
export const branchHeadActuals = async ({ user, from, to, selection, client = pool,
    diamondSlug = BUCKET_TO_SLUG.diamond, antiqueSlug = BUCKET_TO_SLUG.pjws, scope = 'permission', withBuckets = false,
    saleScope = null } = {}) => {
    if (!selection || !Array.isArray(selection.ids))
        throw new Error('branchHeadActuals needs a resolved reporting selection.');
    const range = reportingDateRange(from, to);
    const where = reportingWhere(scope === 'showroom_total' ? null : user, range.from, range.to, null, selection);
    const diamond = `_main_category = $${where.nextIdx}`;
    const antique = `_main_category = $${where.nextIdx + 1}`;
    /* saleScope (Target vs Achievement from Nov 2026): the sale total counts
       Gold Plain + Diamond + Antique and only the listed Others categories.
       Without it the sale is every line, as the Sales reports show it. */
    const scoped = saleScope && Array.isArray(saleScope.others);
    const sale = scoped
        ? strictSum('finalsalepricewithtax', { filter: saleScopeFilterSql(where.nextIdx + 2) })
        : saleValue();
    const categoryColumns = CATEGORY_ACTUAL_FILTERS.map(([key, filter]) =>
        `(${strictSum('finalsalepricewithtax', { filter })})::float AS category_${key}`).join(',\n                ');
    const { rows } = await client.query(
        `SELECT _branch_id                                                        AS branch_id,
                COUNT(*)::int                                                     AS pieces,
                (${sale})::float                                                  AS sale_total,
                (${sale})::text                                                   AS sale_total_exact,
                (${strictSum('finalsalepricewithtax', { filter: diamond })})::float AS diamond,
                (${strictSum('finalsalepricewithtax', { filter: antique })})::float AS antique,
                ${categoryColumns},${unclassifiedColumns()},
                (${strictSum('finalsalepricewithtax', { filter: `_main_category = 'others'` })})::float AS bucket_others_mapped
           FROM sales.v_transactions ${where.sql}
          GROUP BY _branch_id`,
        [...where.params, diamondSlug, antiqueSlug, ...(scoped ? [saleScope.others] : [])],
    );
    const result = new Map(rows.map((row) => {
        const categories = Object.fromEntries(CATEGORY_ACTUAL_FILTERS.map(([key]) => [key, reportNumber(row[`category_${key}`])]));
        const unclassified = { value: reportNumber(row.unclassified_value), pieces: reportNumber(row.unclassified_pieces) };
        return [Number(row.branch_id), {
            total: reportNumber(row.sale_total), diamond: reportNumber(row.diamond),
            antique: reportNumber(row.antique), pieces: Number(row.pieces) || 0,
            /* Exact NUMERIC text of the sale total, for money arithmetic in SQL. */
            totalExact: row.sale_total_exact ?? null,
            categories,
            unclassified,
            /* The five disjoint reporting buckets (W8-06): Others without the
               unmapped lines, and Unclassified on its own. */
            ...(withBuckets ? { buckets: { gold_plain: categories.gold_plain, diamond: categories.diamond, pjws: categories.pjws,
                others: reportNumber(row.bucket_others_mapped), unclassified: unclassified.value } } : {}),
        }];
    }));
    const certified=await certifiedSales(client,selection,range.from,range.to);
    for(const id of selection.ids)if(!result.has(Number(id))){
        const proof=certified.emptyRange(Number(id),range.from,range.to);
        if(proof)result.set(Number(id),{total:0,diamond:0,antique:0,pieces:0,totalExact:'0',...proof,
            categories:{gold_plain:0,diamond:0,pjws:0,others:0},unclassified:{value:0,pieces:0},
            ...(withBuckets?{buckets:{gold_plain:0,diamond:0,pjws:0,others:0,unclassified:0}}:{})});
    }
    return result;
};

/* ═══════════════════════════════════════════════════════════════════════
   REPORTING ROSTER — the authorized active showrooms and whether the chosen
   selection is valid, without a fact scan. Feeds showroom pickers that used
   to load the whole overview just for its branch list.
   ═══════════════════════════════════════════════════════════════════════ */
export const reportingRoster = async ({ user, branchCode = null, branchCodes = null } = {}) => {
    const selection = await reportingSelection(user, branchCode, branchCodes);
    const selected = new Set(selection.ids);
    return {
        roster: selection.roster.map((branch) => ({
            id: Number(branch.id), code: branch.code, name: branch.name,
            active_since: dateOnly(branch.active_since), selected: selected.has(Number(branch.id)),
        })),
        selection: selection.public,
        metadata: { source: 'core.v_active_branches', basis: 'active_authorized_showrooms' },
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   BRANCH × 13-MONTH GRID — each branch's monthly value across last 13
   months, with current-month main-category mix for expansion. Optional
   `cat` scopes both grid + mix to a single main_category.
   ═══════════════════════════════════════════════════════════════════════ */
export const branchTrendGrid = args => scopedSalesDetail(args, 'grid');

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
    page = 1, perPage = PAGINATION_PAGE_SIZE, q = '', sortBy = 'value',
    searchExprs = [],
    includeCategoryMix = false,
    includeCurrentBranch = false,
    branchCode = null,
    branchCodes = null,
    extraWhere = null,           /* raw SQL fragment ANDed into the scan */
} = {}) => withReportingSnapshot(async client => {
    perPage=PAGINATION_PAGE_SIZE;
    page=Math.max(1,Number.parseInt(page,10)||1);
    const range = dateRangeBounds(from, to);
    cat=normalizeReportingCategory(cat);
    const selection=await reportingSelection(user,branchCode,branchCodes,{client});
    const { sql: whereSql, params, nextIdx } = reportingWhere(user, range.from, range.to, cat, selection);
    let where = whereSql;
    let idx   = nextIdx;
    const args = [...params];

    if (extraWhere) where += ` AND (${extraWhere})`;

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

    const totalRes = await client.query(
        `SELECT COUNT(DISTINCT ${groupExpr})::int AS total
           FROM sales.v_transactions ss
      LEFT JOIN core.branches b ON b.id = ss._branch_id /* HISTORICAL: line label; roster scope is REPORT_ROSTER_PREDICATE */
          ${where}`,
        args,
    );
    const total = totalRes.rows[0]?.total || 0;

    const grandRes = await client.query(
        `SELECT CASE WHEN COUNT(*) FILTER (WHERE ss.finalsalepricewithtax IS NULL)>0 THEN NULL ELSE SUM(ss.finalsalepricewithtax) END::float AS grand
           FROM sales.v_transactions ss
      LEFT JOIN core.branches b ON b.id = ss._branch_id /* HISTORICAL: line label; roster scope is REPORT_ROSTER_PREDICATE */
          ${where}`,
        args,
    );
    const grand = reportNumber(grandRes.rows[0]?.grand);

    const rowsRes = await client.query(
        `SELECT ${groupExpr}                                         AS group_key,
                ${nameAgg || displayName}                            AS name,
                COUNT(*)::int                                        AS pieces,
                COUNT(DISTINCT CASE WHEN NULLIF(TRIM(ss.invno), '') IS NOT NULL THEN ss.unique_bill_id END)::int                        AS bills,
                CASE WHEN COUNT(*) FILTER (WHERE ss.finalsalepricewithtax IS NULL)>0 THEN NULL ELSE SUM(ss.finalsalepricewithtax) END::float    AS value,
                CASE WHEN COUNT(DISTINCT CASE WHEN NULLIF(TRIM(ss.invno), '') IS NOT NULL THEN ss.unique_bill_id END) > 0
                     THEN CASE WHEN COUNT(*) FILTER (WHERE ss.finalsalepricewithtax IS NULL)>0 THEN NULL ELSE SUM(ss.finalsalepricewithtax) END / COUNT(DISTINCT CASE WHEN NULLIF(TRIM(ss.invno), '') IS NOT NULL THEN ss.unique_bill_id END)
                     ELSE NULL END::float                                AS avg_ticket,
                CASE WHEN COUNT(*) FILTER (WHERE ss.nw IS NULL)>0 THEN NULL ELSE SUM(ss.nw) END::float                       AS net_weight,
                CASE WHEN COUNT(*) FILTER (WHERE ss.dmdwt IS NULL)>0 THEN NULL ELSE SUM(ss.dmdwt) END::float                    AS dmd_carat,
                CASE WHEN COUNT(*) FILTER (WHERE ss.totaldiscount IS NULL)>0 THEN NULL ELSE SUM(ss.totaldiscount) END::float            AS discount
           FROM sales.v_transactions ss
      LEFT JOIN core.branches b ON b.id = ss._branch_id /* HISTORICAL: line label; roster scope is REPORT_ROSTER_PREDICATE */
          ${where}
          GROUP BY ${nameAgg ? groupExpr : `${groupExpr}, ${displayName}`}
          ORDER BY ${orderClause} NULLS LAST, group_key
          LIMIT $${idx} OFFSET $${idx + 1}`,
        [...args, perPage, offset],
    );

    /* OPTIONAL: per-row most-recent branch (the RSO's "current showroom"). */
    let currentBranchMap = null;
    if (includeCurrentBranch && rowsRes.rows.length > 0) {
        const keys = rowsRes.rows.map((r) => String(r.group_key));
        const cbRes = await client.query(
            `SELECT DISTINCT ON (${groupExpr})
                    ${groupExpr}                                AS group_key,
                    COALESCE(b.code, ss.branch_code, '—')              AS code,
                    COALESCE(b.name, '')                        AS name,
                    ss.sale_date                                AS last_sale_date
               FROM sales.v_transactions ss
          LEFT JOIN core.branches b ON b.id = ss._branch_id /* HISTORICAL: line label; roster scope is REPORT_ROSTER_PREDICATE */
              ${where} AND ${groupExpr} = ANY($${idx}::text[])
              ORDER BY ${groupExpr}, ss.sale_date DESC`,
            [...args, keys],
        );
        currentBranchMap = new Map();
        for (const r of cbRes.rows) {
            currentBranchMap.set(String(r.group_key), {
                code:         r.code,
                name:         r.name,
                lastSaleDate: dateOnly(r.last_sale_date),
                basis: 'latest_observed_sale_in_selected_range',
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
        const mixRes = await client.query(
            `SELECT ${groupExpr}                                AS group_key,
                    COALESCE(ss._main_category, 'others')       AS cat,
                    CASE WHEN COUNT(*) FILTER (WHERE ss.finalsalepricewithtax IS NULL)>0 THEN NULL ELSE SUM(ss.finalsalepricewithtax) END::float AS value,
                    COUNT(*)::int                                AS pieces
               FROM sales.v_transactions ss
          LEFT JOIN core.branches b ON b.id = ss._branch_id /* HISTORICAL: line label; roster scope is REPORT_ROSTER_PREDICATE */
              ${where} AND ${groupExpr} = ANY($${idx}::text[])
              GROUP BY 1, 2`,
            [...args, keys],
        );
        categoryMix = new Map();
        for (const r of mixRes.rows) {
            const k = String(r.group_key);
            if (!categoryMix.has(k)) categoryMix.set(k, {});
            categoryMix.get(k)[r.cat] = {
                value:  reportNumber(r.value),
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
        grandValue: grand, selection:selection.public,
        metadata:{source:'sales.v_transactions',readConsistency:'repeatable_read_request',category:cat,
            billIdentity:'fy/branch_id/invoice_no',monetaryBasis:'signed_source_line_amount',monetaryUnit:'INR',
            piecesBasis:'source_lines_including_returns',completeness:'unverified'},
        rows: rowsRes.rows.map((r) => {
            const value = reportNumber(r.value);
            const key   = String(r.group_key);
            const out = {
                key,
                name:      r.name,
                pieces:    Number(r.pieces) || 0, sourceLines:Number(r.pieces)||0,
                bills:     Number(r.bills)  || 0,
                value,
                pct:       grand > 0 && value!=null ? Number(((value / grand) * 100).toFixed(1)) : null,
                avgTicket: reportNumber(r.avg_ticket),
                netWeight: reportNumber(r.net_weight),
                dmdCarat:  reportNumber(r.dmd_carat),
                discount:  reportNumber(r.discount),
            };
            if (categoryMix) {
                const m = categoryMix.get(key) || {};
                const rowTotal = Object.values(m).some(row=>row.value==null)?null:CATEGORY_SLUGS.reduce((acc, slug) => acc + (m[slug]?.value || 0), 0);
                out.byCategory = CATEGORY_SLUGS.map((slug) => {
                    const v = m[slug] ? m[slug].value : 0;
                    const p = m[slug]?.pieces || 0;
                    return {
                        slug,
                        value:  v,
                        pieces: p,
                        pct:    rowTotal > 0 && v!=null ? Number(((v / rowTotal) * 100).toFixed(1)) : null,
                    };
                });
            }
            if (currentBranchMap) {
                out.currentBranch = currentBranchMap.get(key) || null;
            }
            return out;
        }),
    };
});

export const rsoList = async (args = {}) => {
    /* Group by EMP CODE — merges an RSO's name spellings AND showrooms into
       one row (owner rule: RSO performance follows the emp code, they move
       showrooms). Falls back to the raw name when there's no emp code.
       nameAgg = the most common raw spelling; we then split it into a clean
       `name` + separate `emp_code` for display, and `key` ('E:<code>') drives
       the drill-through. See ../utils/rso.js. */
    const res = await paginatedList({
        ...args,
        groupExpr:   `COALESCE('E:' || ss.rso_emp_code::text, NULLIF(TRIM(rsoname), ''), '(UNASSIGNED)')`,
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

export const branchList = async ({user,from,to,cat=null,branchCode=null,branchCodes=null,page=1,q='',sortBy='value',includeCategoryMix=false}={}) => {
    const range=reportingDateRange(from,to);cat=normalizeReportingCategory(cat);
    return withReportingSnapshot(async client=>{
        const selection=await reportingSelection(user,branchCode,branchCodes,{client});
        const search=String(q||'').trim().toLowerCase();
        const roster=selection.selected.filter(branch=>!search||`${branch.code} ${branch.name}`.toLowerCase().includes(search));
        const where=reportingWhere(user,range.from,range.to,cat,{...selection,ids:roster.map(branch=>Number(branch.id))});
        const bills="COUNT(DISTINCT unique_bill_id) FILTER (WHERE NULLIF(TRIM(invno),'') IS NOT NULL)";
        const sum=column=>`CASE WHEN COUNT(*) FILTER (WHERE ${column} IS NULL)>0 THEN NULL ELSE SUM(${column}) END`;
        const aggregated=(await client.query(`SELECT _branch_id AS branch_id,GROUPING(_branch_id)::int AS all_branches,
            COUNT(*)::int AS pieces,${bills}::int AS bills,(${sum('finalsalepricewithtax')})::float AS value,
            (${sum('nw')})::float AS net_weight,(${sum('dmdwt')})::float AS dmd_carat,(${sum('totaldiscount')})::float AS discount
            FROM sales.v_transactions ${where.sql} GROUP BY GROUPING SETS((),(_branch_id))`,where.params)).rows;
        const mix=includeCategoryMix?(await client.query(`SELECT _branch_id AS branch_id,COALESCE(_main_category,'others') AS cat,
            COUNT(*)::int AS pieces,(${sum('finalsalepricewithtax')})::float AS value
            FROM sales.v_transactions ${where.sql} GROUP BY 1,2`,where.params)).rows:[];
        const scopedSelection={...selection,selected:roster,ids:roster.map(branch=>Number(branch.id))};
        const certified=await certifiedSales(client,scopedSelection,range.from,range.to);
        const grandRow=emptySalesRow(aggregated.find(row=>row.all_branches===1),emptySalesSelection(certified,scopedSelection,range.from,range.to));
        const grand=reportNumber(grandRow?.value);
        const rows=roster.map(branch=>{
            const row=emptySalesRow(aggregated.find(row=>row.all_branches===0&&Number(row.branch_id)===Number(branch.id)),
                certified.emptyRange(Number(branch.id),range.from,range.to));
            const observed=hasSalesCoverage(row),activeSince=dateOnly(branch.active_since),value=observed?reportNumber(row.value):null;
            const count=observed?Number(row.bills):null;
            return {key:branch.code,code:branch.code,branchId:branch.id,name:`${branch.code} — ${branch.name}`,showroomName:branch.name,activeSince,
                coverage:observed,...emptySalesMetadata(row),coverageState:!activeSince?'registered':activeSince>range.to?'not_open':row?.coverageSource==='certified_empty'?'certified_empty':observed?'data_present':'missing',
                value,bills:count,pieces:observed?Number(row.pieces):null,sourceLines:observed?Number(row.pieces):null,
                avgTicket:count>0&&value!=null?value/count:null,pct:grand>0&&value!=null?Number((value/grand*100).toFixed(1)):null,
                netWeight:observed?reportNumber(row.net_weight):null,dmdCarat:observed?reportNumber(row.dmd_carat):null,discount:observed?reportNumber(row.discount):null,
                ...(includeCategoryMix?{byCategory:reportCategories(mix.filter(item=>Number(item.branch_id)===Number(branch.id)),observed,value)}:{})};
        });
        const field=sortBy==='pieces'?'pieces':sortBy==='avg_ticket'?'avgTicket':'value';
        rows.sort((a,b)=>a[field]==null?(b[field]==null?a.code.localeCompare(b.code):1):b[field]==null?-1:b[field]-a[field]||a.code.localeCompare(b.code));
        const currentPage=Math.max(1,Number.parseInt(page,10)||1),offset=(currentPage-1)*PAGINATION_PAGE_SIZE;
        return {range,page:currentPage,perPage:PAGINATION_PAGE_SIZE,total:rows.length,pages:Math.max(1,Math.ceil(rows.length/PAGINATION_PAGE_SIZE)),
            sortBy,grandValue:grand,rows:rows.slice(offset,offset+PAGINATION_PAGE_SIZE),selection:selection.public,
            coverage:reportCoverage(scopedSelection,range.to,rows.filter(row=>row.coverage&&row.coverageSource!=='certified_empty').map(row=>row.branchId),
                rows.filter(row=>row.coverageSource==='certified_empty').map(row=>row.branchId)),
            metadata:{source:'sales.v_transactions',readConsistency:'repeatable_read_request',category:cat,
                billIdentity:'fy/branch_id/invoice_no',monetaryBasis:'signed_source_line_amount',monetaryUnit:'INR',
                piecesBasis:'source_lines_including_returns',completeness:'unverified'}};
    });
};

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

/* Every figure that can be unknown (null) sorts NULLS LAST: a vendor whose
   figure was not reported is never ranked above one with a measured value.
   PostgreSQL's default for DESC is NULLS FIRST, so it must be said. */
const VENDOR_TURN_SORTS = {
    turn:         'turn_pct_per_month DESC NULLS LAST, received DESC',
    rotation:     'avg_rotation_days ASC NULLS LAST, received DESC',
    sellthru:     'sell_through_pct DESC NULLS LAST, received DESC',
    received:     'received DESC',
    sold:         'sold_lifetime DESC',
    in_stock:     'in_stock DESC',
    stuck:        'stuck_pct DESC NULLS LAST, in_stock DESC',
    stockvalue:   'stock_value DESC NULLS LAST, in_stock DESC',
    dead:         'dead_stock_pct DESC NULLS LAST, pieces_dead DESC',
    relationship: 'months_rel DESC NULLS LAST',
    revenue:      'value_lifetime DESC NULLS LAST',
    window:       'value_window DESC NULLS LAST',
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

/* Allowed verdict values — server-side validation, anything else is dropped.
   The four are disjoint (owner decision 24-Sep-2026): 'green' Fast, 'amber'
   OK, 'red' Slow, and 'dead' Dead = the Slow verdict whose dead-stock
   trigger (dead_stock_pct >= 25) fired. Dead is not a new rule or threshold;
   it is the existing Slow verdict split on its own existing trigger, so
   'red' + 'dead' together are exactly the old Slow set. */
const VENDOR_TURN_VERDICTS = new Set(['green', 'amber', 'red', 'dead']);
const VENDOR_TURN_VERDICT_KEYS = ['green', 'amber', 'red', 'dead'];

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

/** ₹ total over a group of vendors: the plain sum of the vendors whose
 *  figure is known. A group with no vendor is a known ₹0; a group where no
 *  vendor's figure is known is null (unknown), never ₹0. A partial total is
 *  returned as-is and the caller reports `known` of `count` beside it. */
const knownTotal = (sum, known, count) => {
    if (!(Number(count) > 0)) return 0;
    if (!(Number(known) > 0) || sum == null) return null;
    return Number(sum);
};

/* Weight sold clamped at 0 for the weight ratios. GREATEST(x, 0) ignores a
   NULL x and returns 0, which would make an unknown weight sold read as a
   confident 0 g (and sell-through 0%); this CASE keeps NULL as NULL. */
const WT_SOLD_CLAMPED = '(CASE WHEN wt_sold_lifetime < 0 THEN 0 ELSE wt_sold_lifetime END)';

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
    page = 1, perPage = PAGINATION_PAGE_SIZE, q = '', sortBy = 'turn',
    minPieces = 50,
    verdicts = [],         /* array of 'green'|'amber'|'red'|'dead'. empty = all. */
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
                   refund rows carry negative finalsalepricewithtax.
                   Null-strict (the app's stock-sum rule): no line in the
                   window is a known ₹0, but a line without a price makes
                   the total unknown (NULL), never a smaller confident sum. */
                (CASE WHEN COUNT(*) FILTER (WHERE sale_date >= $1::date AND sale_date <= $2::date
                                              AND finalsalepricewithtax IS NULL) > 0 THEN NULL
                      ELSE COALESCE(SUM(finalsalepricewithtax)
                                    FILTER (WHERE sale_date >= $1::date AND sale_date <= $2::date), 0)
                 END)::float                                     AS value_window,
                (CASE WHEN COUNT(*) FILTER (WHERE finalsalepricewithtax IS NULL) > 0 THEN NULL
                      ELSE SUM(finalsalepricewithtax) END)::float AS value_lifetime,
                /* Weight sold — same plain-SUM treatment as the money
                   columns above, for the same reason: nw/dmdwt already
                   carry the refund sign, so returns net out on their own.
                   NEVER multiply by SIGN(qty) (see VENDOR_TURN_BASES).
                   Null-strict like the money columns (2026-09-25): nw/dmdwt
                   are nullable, so a sale line without a weight makes the
                   total unknown (NULL) instead of dropping out of the SUM,
                   and a vendor whose lines all lack weight no longer reads a
                   confident 0 g / 0 ct sold. */
                ${wSales
                    ? `(CASE WHEN COUNT(*) FILTER (WHERE ${wSales} IS NULL) > 0 THEN NULL
                      ELSE COALESCE(SUM(${wSales}), 0) END)::float AS wt_sold_lifetime,
                (CASE WHEN COUNT(*) FILTER (WHERE sale_date >= $1::date AND sale_date <= $2::date
                                              AND ${wSales} IS NULL) > 0 THEN NULL
                      ELSE COALESCE(SUM(${wSales})
                                    FILTER (WHERE sale_date >= $1::date AND sale_date <= $2::date), 0)
                 END)::float                                     AS wt_sold_window,`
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
                /* ₹ stuck, null-strict (stockReporting.rules.js stockSumSql,
                   the app's stock-value rule): one piece without a
                   Stock_Value makes the vendor's total unknown (NULL) rather
                   than a smaller figure presented as complete. It used to be
                   COALESCE(…, 0), so "no value reported" read as ₹0. */
                ${stockSumSql(`NULLIF("Stock_Value", '')::numeric`)}::float        AS stock_value,
                /* No COALESCE: every row here passed the AGE_HO guard, so
                   the average exists; a vendor with no stock row gets NULL
                   in "combined" (nothing to age), never a fake 0 days. */
                ROUND(AVG(NULLIF("AGE_HO", '')::int))::int                         AS avg_age_today,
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
                   non-numeric junk, zero negatives. Still null-strict
                   (stockSumSql, 2026-09-25): a blank weight makes the figure
                   unknown rather than a smaller sum shown as complete; a
                   bucket with no piece is a known 0. */
                ${wStock
                    ? `${stockSumSql(wStock)}::float                                  AS wt_in_stock,
                ${stockSumSql(wStock, `NULLIF("AGE_HO", '')::int < 90`)}::float     AS wt_normal,
                ${stockSumSql(wStock, `NULLIF("AGE_HO", '')::int >= 90
                                   AND NULLIF("AGE_HO", '')::int <  180`)}::float  AS wt_monitor,
                ${stockSumSql(wStock, `NULLIF("AGE_HO", '')::int >= 180
                                   AND NULLIF("AGE_HO", '')::int <  270`)}::float  AS wt_push,
                ${stockSumSql(wStock, `NULLIF("AGE_HO", '')::int >= 270
                                   AND NULLIF("AGE_HO", '')::int <  365`)}::float  AS wt_clearance,
                ${stockSumSql(wStock, `NULLIF("AGE_HO", '')::int >= 365`)}::float   AS wt_dead,`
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
                /* Missing vs zero (2026-09-24): a vendor with NO sale row
                   has a known ₹0 revenue; a vendor whose sale rows carry an
                   unknown total keeps its NULL. COALESCE could not tell the
                   two apart, so it is a CASE on the join side instead. */
                CASE WHEN s.vendor IS NULL THEN 0::float ELSE s.value_lifetime END AS value_lifetime,
                CASE WHEN s.vendor IS NULL THEN 0::float ELSE s.value_window END   AS value_window,
                /* No COALESCE — NULL means "no sold piece carried usable age
                   data"; 0 means "sells same-day". See FIX 2026-06-12 above. */
                s.avg_rotation_days                                                AS avg_rotation_days,
                COALESCE(k.pieces_in_stock, 0)                                     AS in_stock,
                /* Same split for stock: no piece in today's snapshot is a
                   known ₹0 stuck; a piece without a value is NULL (unknown). */
                CASE WHEN k.vendor IS NULL THEN 0::float ELSE k.stock_value END    AS stock_value,
                /* Nothing in stock → no age to average: NULL, not 0 days. */
                k.avg_age_today                                                    AS avg_age_today,
                COALESCE(k.pieces_normal, 0)                                       AS pieces_normal,
                COALESCE(k.pieces_monitor, 0)                                      AS pieces_monitor,
                COALESCE(k.pieces_push, 0)                                         AS pieces_push,
                COALESCE(k.pieces_clearance, 0)                                    AS pieces_clearance,
                COALESCE(k.pieces_dead, 0)                                         AS pieces_dead,
                /* Weight columns through the FULL OUTER JOIN. A vendor with no
                   row on a side is a known 0 there; a row whose weight is
                   unknown keeps its NULL (the same CASE as value_lifetime —
                   COALESCE could not tell the two apart). When weight is out
                   of scope these are NULL end-to-end so the API can report
                   weightAvailable: false rather than a fake zero. */
                ${wSales ? 'CASE WHEN s.vendor IS NULL THEN 0::float ELSE s.wt_sold_lifetime END' : 'NULL::float'} AS wt_sold_lifetime,
                ${wSales ? 'CASE WHEN s.vendor IS NULL THEN 0::float ELSE s.wt_sold_window END' : 'NULL::float'}   AS wt_sold_window,
                ${wStock ? 'CASE WHEN k.vendor IS NULL THEN 0::float ELSE k.wt_in_stock END' : 'NULL::float'}      AS wt_in_stock,
                ${wStock ? 'CASE WHEN k.vendor IS NULL THEN 0::float ELSE k.wt_normal END' : 'NULL::float'}        AS wt_normal,
                ${wStock ? 'CASE WHEN k.vendor IS NULL THEN 0::float ELSE k.wt_monitor END' : 'NULL::float'}       AS wt_monitor,
                ${wStock ? 'CASE WHEN k.vendor IS NULL THEN 0::float ELSE k.wt_push END' : 'NULL::float'}          AS wt_push,
                ${wStock ? 'CASE WHEN k.vendor IS NULL THEN 0::float ELSE k.wt_clearance END' : 'NULL::float'}     AS wt_clearance,
                ${wStock ? 'CASE WHEN k.vendor IS NULL THEN 0::float ELSE k.wt_dead END' : 'NULL::float'}          AS wt_dead,
                /* FIX 2026-06-12: NULLIF strips the 2099-12-31 placeholder so
                   a vendor with NO usable age data on either side returns
                   first_arrival = NULL (UI shows "Not reported") instead of
                   leaking a future date. Months and turn are then unknown
                   too (see rated); only the verdict still counts such a
                   vendor as 1 month, as it always has. */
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
                /* FIX 2026-09-25: no first arrival → no relationship length,
                   so months_rel and both turns are NULL ("Not reported")
                   instead of a made-up 1 month and turn = sell-through ÷ 1.
                   GREATEST() ignores a NULL argument, so the old expression
                   silently returned 1. The verdict keeps reading that old
                   value through verdict_turn below, so no verdict moves. */
                CASE WHEN first_arrival IS NULL THEN NULL
                     ELSE GREATEST(1, ROUND((CURRENT_DATE - first_arrival) / 30.0)::int)
                END                                                                AS months_rel,
                /* FIX 2026-06-12: ratio numerator/denominator clamp sold at 0.
                   A net-negative vendor (returns > sales) previously produced
                   -1/-1 = +100% sell-through — mathematically absurd. Normal
                   vendors (sold >= 0) are bit-identical to the old formula.
                   FIX 2026-09-24: no COALESCE(…, 0) on the four ratios. A
                   zero denominator (nothing net received; nothing in stock
                   for dead %) has no ratio, so it stays NULL and the page
                   says "Not reported" instead of a confident 0.0%. The
                   formula is unchanged: where a denominator exists the value
                   is bit-identical. The verdict below reads these ratios
                   through COALESCE(…, 0), exactly the values it always read,
                   so no vendor's verdict moves. */
                ROUND(
                    (GREATEST(sold_lifetime, 0)::numeric
                     / NULLIF(GREATEST(sold_lifetime, 0) + in_stock, 0)) * 100,
                    1)::float                                                      AS sell_through_pct,
                CASE WHEN first_arrival IS NULL THEN NULL ELSE
                ROUND(
                    ((GREATEST(sold_lifetime, 0)::numeric
                      / NULLIF(GREATEST(sold_lifetime, 0) + in_stock, 0)) * 100)
                    / NULLIF(GREATEST(1, ROUND((CURRENT_DATE - first_arrival) / 30.0)::int), 0)::numeric,
                    2)::float END                                                  AS turn_pct_per_month,
                /* The turn the verdict has always read: the same expression
                   without the first-arrival guard (1 month when it is
                   unknown). Internal to the verdict — never shown. */
                ROUND(
                    ((GREATEST(sold_lifetime, 0)::numeric
                      / NULLIF(GREATEST(sold_lifetime, 0) + in_stock, 0)) * 100)
                    / NULLIF(GREATEST(1, ROUND((CURRENT_DATE - first_arrival) / 30.0)::int), 0)::numeric,
                    2)::float                                                      AS verdict_turn,
                ROUND(
                    (in_stock::numeric
                     / NULLIF(GREATEST(sold_lifetime, 0) + in_stock, 0)) * 100,
                    1)::float                                                      AS stuck_pct,
                /* Dead = sitting >= 365 days, aligned with Stock Overview. */
                ROUND(
                    (pieces_dead::numeric / NULLIF(in_stock, 0)) * 100,
                    1)::float                                                      AS dead_stock_pct,
                /* ── Weight twins ───────────────────────────────────────
                   Identical shape to the piece ratios above, including the
                   clamp at 0 (defensive — verified 2026-08-19 that no vendor
                   is net-negative by weight in any category). The clamp is
                   WT_SOLD_CLAMPED, not GREATEST(x, 0): weight sold can be
                   unknown now, and GREATEST would turn it into a 0.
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
                (${WT_SOLD_CLAMPED} + wt_in_stock)                                 AS wt_received,
                /* Both sides cast to numeric before dividing. The piece
                   twins get away without it because their columns are int
                   (int::numeric / int → numeric); the weight columns are
                   double precision, and numeric / double → double, for
                   which ROUND(value, scale) does not exist in PostgreSQL. */
                ROUND(
                    (${WT_SOLD_CLAMPED}::numeric
                     / NULLIF((${WT_SOLD_CLAMPED} + wt_in_stock)::numeric, 0)) * 100,
                    1)::float                                                      AS wt_sell_through_pct,
                CASE WHEN first_arrival IS NULL THEN NULL ELSE
                ROUND(
                    ((${WT_SOLD_CLAMPED}::numeric
                      / NULLIF((${WT_SOLD_CLAMPED} + wt_in_stock)::numeric, 0)) * 100)
                    / NULLIF(GREATEST(1, ROUND((CURRENT_DATE - first_arrival) / 30.0)::int), 0)::numeric,
                    2)::float END                                                  AS wt_turn_pct_per_month,
                ROUND(
                    (wt_in_stock::numeric
                     / NULLIF((${WT_SOLD_CLAMPED} + wt_in_stock)::numeric, 0)) * 100,
                    1)::float                                                      AS wt_stuck_pct,
                ROUND(
                    (wt_dead::numeric / NULLIF(wt_in_stock::numeric, 0)) * 100,
                    1)::float                                                      AS wt_dead_pct
              FROM combined
              WHERE vendor IS NOT NULL AND vendor <> '' AND vendor <> '(UNKNOWN)'
        ),
        /* Verdict derived inline so we can both filter on it AND return
           it per-row — single source of truth, matches frontend exactly.
           The three rules are unchanged. The ratios are read through
           COALESCE(…, 0) because they are now NULL when their denominator
           is zero (see rated), and turn is read from verdict_turn (1 month
           when the first arrival is unknown): those are the values this
           CASE always saw, so every vendor keeps exactly the verdict it had. */
        ruled AS (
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
                    WHEN COALESCE(verdict_turn, 0) >= 3
                         AND (avg_rotation_days BETWEEN 0 AND 90
                              OR (avg_rotation_days IS NULL
                                  AND COALESCE(sell_through_pct, 0) >= 99.5)) THEN 'green'
                    WHEN COALESCE(verdict_turn, 0) < 1.5
                         OR avg_rotation_days > 270
                         OR COALESCE(dead_stock_pct, 0) >= 25   THEN 'red'
                    ELSE 'amber'
                END AS rule_verdict
              FROM rated
        ),
        /* Dead bucket (owner decision 24-Sep-2026): a Slow vendor whose
           dead-stock trigger fired — the SAME dead_stock_pct >= 25 test the
           Slow rule above uses, no new threshold. Every other Slow vendor
           stays 'red'. The four values are disjoint and 'red' + 'dead' is
           exactly the old Slow set; Fast and OK are untouched. */
        labelled AS (
            SELECT *,
                CASE WHEN rule_verdict = 'red' AND COALESCE(dead_stock_pct, 0) >= 25 THEN 'dead'
                     ELSE rule_verdict
                END AS verdict
              FROM ruled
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
    /* Verdict filter — only applied when some but not all four verdicts are
       selected (all four = no filter). It is kept apart from the other
       filters: the list and its totals honour it, the verdict buckets do
       not (see the summary below). */
    const verdictList = Array.isArray(verdicts)
        ? [...new Set(verdicts.filter((v) => VENDOR_TURN_VERDICTS.has(v)))]
        : [];
    let verdictSql = '';
    if (verdictList.length > 0 && verdictList.length < VENDOR_TURN_VERDICT_KEYS.length) {
        verdictSql = `verdict = ANY($${nextIdx}::text[])`;
        filterParams.push(verdictList);
        nextIdx += 1;
    }
    /* The list's own rows: every filter, the verdict included. */
    const inList = verdictSql || 'TRUE';

    /* A weight sort against NULL weight columns would order rows
       arbitrarily, so it degrades to the piece-turn sort instead. */
    const sortRequested = VENDOR_TURN_SORTS[sortBy] ? sortBy : 'turn';
    const sortEffective = (VENDOR_TURN_WEIGHT_SORTS.has(sortRequested) && !wScope)
        ? 'turn'
        : sortRequested;
    const orderClause = VENDOR_TURN_SORTS[sortEffective];

    /* Total + summary in a single round-trip. The query reads every vendor
       the non-verdict filters keep: the list totals take only the list's
       own rows (FILTER inList), and the verdict buckets take all of them,
       so a bucket's figures do not change when a bucket is selected.
       ₹ totals are the plain sum of the vendors whose figure is known,
       returned with how many vendors that is — never presented as complete
       when some are unknown. */
    const bucketSql = VENDOR_TURN_VERDICT_KEYS.map((key) => `
            COUNT(*) FILTER (WHERE verdict = '${key}')::int              AS bucket_${key}_count,
            SUM(stock_value) FILTER (WHERE verdict = '${key}')::float    AS bucket_${key}_stuck,
            COUNT(stock_value) FILTER (WHERE verdict = '${key}')::int    AS bucket_${key}_stuck_known,`).join('');
    const countSummarySql = `
        ${baseCte}
        SELECT
            COUNT(*) FILTER (WHERE ${inList})::int                       AS vendor_count,
            COALESCE(SUM(received) FILTER (WHERE ${inList}), 0)::int     AS total_received,
            COALESCE(SUM(sold_lifetime) FILTER (WHERE ${inList}), 0)::int AS total_sold,
            COALESCE(SUM(in_stock) FILTER (WHERE ${inList}), 0)::int     AS total_in_stock,
            SUM(stock_value) FILTER (WHERE ${inList})::float             AS total_stock_value,
            COUNT(stock_value) FILTER (WHERE ${inList})::int             AS stock_value_vendors,
            SUM(value_lifetime) FILTER (WHERE ${inList})::float          AS total_revenue,
            COUNT(value_lifetime) FILTER (WHERE ${inList})::int          AS revenue_vendors,
            SUM(value_window) FILTER (WHERE ${inList})::float            AS window_revenue,
            COUNT(value_window) FILTER (WHERE ${inList})::int            AS window_revenue_vendors,
            COALESCE(SUM(pieces_normal) FILTER (WHERE ${inList}), 0)::int    AS total_normal,
            COALESCE(SUM(pieces_monitor) FILTER (WHERE ${inList}), 0)::int   AS total_monitor,
            COALESCE(SUM(pieces_push) FILTER (WHERE ${inList}), 0)::int      AS total_push,
            COALESCE(SUM(pieces_clearance) FILTER (WHERE ${inList}), 0)::int AS total_clearance,
            COALESCE(SUM(pieces_dead) FILTER (WHERE ${inList}), 0)::int      AS total_dead,
            /* NULL when no vendor qualifies (was COALESCE'd to 0). */
            ROUND(AVG(turn_pct_per_month::numeric)
                     FILTER (WHERE ${inList} AND received >= 100), 2)::float AS avg_turn,
            ROUND(AVG(avg_rotation_days)
                     FILTER (WHERE ${inList} AND sold_lifetime > 0), 0)::int AS avg_rotation,
            /* Weight totals for the KPI tiles. NULL (not 0) when weight is
               out of scope, so the UI hides the tile instead of showing a
               confident zero — the same "missing must never look like zero"
               rule the N18 incident taught us. The avg_turn floor below
               stays on received (pieces) deliberately: it decides WHICH
               vendors are averaged, and switching it would silently change
               the cohort between the two bases. */
            SUM(wt_sold_lifetime) FILTER (WHERE ${inList})::float        AS total_wt_sold,
            SUM(wt_in_stock) FILTER (WHERE ${inList})::float             AS total_wt_in_stock,
            SUM(wt_received) FILTER (WHERE ${inList})::float             AS total_wt_received,
            SUM(wt_dead) FILTER (WHERE ${inList})::float                 AS total_wt_dead,
            ROUND(AVG(wt_turn_pct_per_month::numeric)
                     FILTER (WHERE ${inList} AND received >= 100), 2)::float AS avg_wt_turn,
            /* Use the resolved verdict label (mutually exclusive by CASE
               precedence) so the four counts always sum to total — no
               negative amber when the underlying thresholds overlap. */
            COUNT(*) FILTER (WHERE ${inList} AND verdict = 'green')::int AS count_green,
            COUNT(*) FILTER (WHERE ${inList} AND verdict = 'amber')::int AS count_amber,
            COUNT(*) FILTER (WHERE ${inList} AND verdict = 'red')::int   AS count_red,
            COUNT(*) FILTER (WHERE ${inList} AND verdict = 'dead')::int  AS count_dead,
            /* Verdict buckets — every verdict, the other filters applied. */${bucketSql}
            COUNT(*)::int                                                AS bucket_all_count,
            SUM(stock_value)::float                                      AS bucket_all_stuck,
            COUNT(stock_value)::int                                      AS bucket_all_stuck_known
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
         WHERE 1=1 ${filterSql}${verdictSql ? ` AND ${verdictSql}` : ''}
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
            /* ₹ totals: the sum of the vendors whose figure is known, and
               how many vendors that is (…Vendors). Fewer known vendors than
               vendorCount means the total is partial and must say so; none
               known means null, never ₹0. */
            totalStockValue: knownTotal(summary.total_stock_value, summary.stock_value_vendors, summary.vendor_count),
            stockValueVendors: Number(summary.stock_value_vendors) || 0,
            totalRevenue:    knownTotal(summary.total_revenue, summary.revenue_vendors, summary.vendor_count),
            revenueVendors:  Number(summary.revenue_vendors) || 0,
            windowRevenue:   knownTotal(summary.window_revenue, summary.window_revenue_vendors, summary.vendor_count),
            windowRevenueVendors: Number(summary.window_revenue_vendors) || 0,
            /* 5-bucket aging totals (current stock). */
            totalNormal:     Number(summary.total_normal) || 0,
            totalMonitor:    Number(summary.total_monitor) || 0,
            totalPush:       Number(summary.total_push) || 0,
            totalClearance:  Number(summary.total_clearance) || 0,
            totalDead:       Number(summary.total_dead) || 0,
            /* null when no vendor qualifies for the average, not 0. */
            avgTurn:         num(summary.avg_turn),
            avgRotation:     num(summary.avg_rotation),
            /* Weight totals — null, not 0, when weight is out of scope. */
            totalWtSold:     summary.total_wt_sold        == null ? null : Number(summary.total_wt_sold),
            totalWtInStock:  summary.total_wt_in_stock    == null ? null : Number(summary.total_wt_in_stock),
            totalWtReceived: summary.total_wt_received    == null ? null : Number(summary.total_wt_received),
            totalWtDead:     summary.total_wt_dead        == null ? null : Number(summary.total_wt_dead),
            avgWtTurn:       summary.avg_wt_turn          == null ? null : Number(summary.avg_wt_turn),
            /* List counts — they follow the verdict filter, like the rows.
               'red' is Slow without the dead-stock trigger; 'dead' is the
               rest of the old Slow set. */
            countGreen:      Number(summary.count_green) || 0,
            countAmber:      Number(summary.count_amber) || 0,
            countRed:        Number(summary.count_red) || 0,
            countDead:       Number(summary.count_dead) || 0,
            /* Verdict buckets (owner decision 24-Sep-2026): every verdict
               under the same non-verdict filters, so they do not move when
               a bucket is selected. Disjoint: all = green + amber + red +
               dead. stuckRs is the ₹ stuck of the vendors whose value is
               known (stuckKnown of count); an empty bucket is a known ₹0. */
            buckets: Object.fromEntries(['all', ...VENDOR_TURN_VERDICT_KEYS].map((key) => {
                const count = Number(summary[`bucket_${key}_count`]) || 0;
                const stuckKnown = Number(summary[`bucket_${key}_stuck_known`]) || 0;
                return [key, {
                    count,
                    stuckRs: knownTotal(summary[`bucket_${key}_stuck`], stuckKnown, count),
                    stuckKnown,
                }];
            })),
        },
        rows: rowsRes.rows.map((r) => ({
            vendor:           r.vendor,
            received:         Number(r.received) || 0,
            soldLifetime:     Number(r.sold_lifetime) || 0,
            soldWindow:       Number(r.sold_window) || 0,
            inStock:          Number(r.in_stock) || 0,
            /* ₹ figures, sell-through, turn, stuck %, dead % and the stock
               age can be unknown (null): `num` keeps null as null, so the
               page and the export say "Not reported" / blank instead of a
               confident 0. A reported 0 stays 0. */
            valueLifetime:    num(r.value_lifetime),
            valueWindow:      num(r.value_window),
            stockValue:       num(r.stock_value),
            /* null = no usable age data; 0 = real same-day rotation. The old
               `Number(x) || 0` collapsed both into 0 — keep them distinct. */
            avgRotationDays:  r.avg_rotation_days === null
                                  ? null : (Number(r.avg_rotation_days) || 0),
            avgAgeToday:      num(r.avg_age_today),
            /* 5-bucket aging counts (current stock pieces). Dead = >= 365 days. */
            piecesNormal:     Number(r.pieces_normal) || 0,
            piecesMonitor:    Number(r.pieces_monitor) || 0,
            piecesPush:       Number(r.pieces_push) || 0,
            piecesClearance:  Number(r.pieces_clearance) || 0,
            piecesDead:       Number(r.pieces_dead) || 0,
            firstArrival:     r.first_arrival,
            monthsRel:        num(r.months_rel),
            sellThroughPct:   num(r.sell_through_pct),
            turnPctPerMonth:  num(r.turn_pct_per_month),
            stuckPct:         num(r.stuck_pct),
            deadStockPct:     num(r.dead_stock_pct),
            verdict:          r.verdict || 'amber',  /* 'green'|'amber'|'red'|'dead' */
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

   A 'Report info' sheet comes first (SEC-19): filters, date basis, IST
   generation time, stock and sales as-of, coverage and access scope.

   Returns { buffer, filename, contentType } so the controller can pipe
   the binary straight to the client.
   ═══════════════════════════════════════════════════════════════════════ */

/* Verdict names, shared by the export's Verdict column and its Report info. */
const VENDOR_TURN_VERDICT_NAMES = Object.freeze({ green: 'Fast', amber: 'OK', red: 'Slow', dead: 'Dead' });

/* Report info line for one verdict bucket: its vendor count and ₹ stuck.
   A partial ₹ total names how many vendors it covers; an unknown one says
   so. Never a ₹0 for a figure the data does not carry. */
const vendorTurnBucketLine = (name, bucket) => {
    if (!bucket) return `${name}: not available`;
    const vendors = `${bucket.count} ${bucket.count === 1 ? 'vendor' : 'vendors'}`;
    if (bucket.stuckRs == null) return `${name}: ${vendors}, ₹ stuck not reported`;
    const rs = `₹${Math.round(bucket.stuckRs).toLocaleString('en-IN')} stuck`;
    return bucket.stuckKnown < bucket.count
        ? `${name}: ${vendors}, ${rs} (${bucket.stuckKnown} of ${bucket.count} vendors have a stock value)`
        : `${name}: ${vendors}, ${rs}`;
};

const VENDOR_TURN_SORT_LABELS = Object.freeze({
    turn: 'Turn % / month', rotation: 'Avg rotation days', sellthru: 'Sell-through %',
    received: 'Received (lifetime)', sold: 'Sold (lifetime)', in_stock: 'In stock (today)',
    stuck: 'Stuck %', stockvalue: 'Stuck capital', dead: 'Dead stock %',
    relationship: 'Relationship (months)', revenue: 'Lifetime revenue', window: 'Revenue in window',
    wt_turn: 'Turn % / month (weight)', wt_sellthru: 'Sell-through % (weight)', wt_received: 'Received (weight)',
    wt_in_stock: 'In stock (weight)', wt_stuck: 'Stuck % (weight)', wt_dead: 'Dead % (weight)',
});

/* Freshness of the Vendor Turn workbook: the stock snapshot date its stock
   CTE reads (always the latest snapshot) and the latest sales load among
   the caller's active showrooms (sales.branch_day_sync). Null means unknown,
   never a made-up time. Scope follows branchScope(): no user or an admin
   sees every showroom. */
const vendorTurnFreshness = async (user) => {
    const admin = !user || ['super_admin', 'admin'].includes(user.role);
    const ids = admin ? null : (Array.isArray(user.branch_ids)
        ? user.branch_ids.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0) : []);
    const { rows } = await pool.query(`
        SELECT (SELECT MAX(snapshot_date) FROM inventory.stock_snapshots)::text AS stock_snapshot_date,
               (SELECT MAX(sync.last_sync_at)
                  FROM sales.branch_day_sync sync
                  -- ROSTER scope: the caller's active showrooms (is_active explicit).
                  JOIN core.v_active_branches b
                    ON UPPER(TRIM(b.code)) = sync.branch_code AND b.is_active = TRUE
                 WHERE ($1::int[] IS NULL OR b.id = ANY($1::int[]))) AS sales_last_sync_at`,
    [ids]);
    return {
        stockSnapshotDate: rows[0]?.stock_snapshot_date ? String(rows[0].stock_snapshot_date).slice(0, 10) : null,
        salesLastSyncAt: rows[0]?.sales_last_sync_at ?? null,
    };
};

/* Stock snapshot coverage — which active showrooms are actually IN the
   latest stock snapshot. Added 2026-08-19 after the N18 incident: N18 had
   sales but no stock rows at all, so `received = sold + in_stock` silently
   ran against a denominator short 3,835 pieces and every vendor's
   sell-through read high, with nothing to say so. Mirrors the coverage
   contract in norm.service.js — a missing showroom snapshot must never look
   like zero stock. Shared by the page (getVendorTurn) and the workbook's
   Report info (2026-09-25), so both name the same missing showrooms. With no
   snapshot at all, every active showroom is missing. */
export const vendorTurnStockCoverage = async () => {
    const { rows } = await pool.query(`
        SELECT b.id, b.code, (ss.hit IS NOT NULL) AS covered
          FROM core.branches b
          LEFT JOIN LATERAL (
               SELECT 1 AS hit
                 FROM inventory.stock_snapshots s
                WHERE s.snapshot_date = (SELECT MAX(snapshot_date)
                                           FROM inventory.stock_snapshots)
                  AND s._branch_id    = b.id
                LIMIT 1
          ) ss ON TRUE
         WHERE b.is_active = TRUE
         ORDER BY b.code`);
    const missing = rows.filter((r) => !r.covered)
                        .map((r) => ({ id: r.id, code: r.code }));
    return {
        eligibleShowrooms: rows.length,
        coveredShowrooms:  rows.length - missing.length,
        missingShowrooms:  missing,
        complete:          missing.length === 0,
    };
};

/* Report info line for the stock snapshot coverage. A missing showroom's
   stock is absent from In stock, Stuck capital and every stock ratio, so
   those read lower (and sell-through higher) than reality — say which. */
const vendorTurnCoverageLine = (coverage) => {
    if (!coverage) return 'Could not be checked: a showroom missing from the latest stock snapshot would contribute no stock.';
    if (coverage.eligibleShowrooms === 0) return 'No active showroom to check.';
    const inSnapshot = `${coverage.coveredShowrooms} of ${coverage.eligibleShowrooms} active `
        + `${coverage.eligibleShowrooms === 1 ? 'showroom is' : 'showrooms are'} in the latest stock snapshot`;
    if (coverage.complete) return `${inSnapshot}.`;
    const codes = coverage.missingShowrooms.map((m) => m.code).join(', ');
    return `${inSnapshot}; `
        + `missing: ${codes}. Their stock is not in In stock, Stuck capital, Stuck %, Dead stock % or Sell-through, `
        + 'so those figures are short of it and sell-through reads higher than reality.';
};

export const vendorTurnExportXlsx = async (args = {}) => {
    const generatedAt = args.generatedAt instanceof Date ? args.generatedAt : new Date();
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

    /* Match the page UI labels exactly — the same four disjoint names the
       page's buckets, pills and calculation guide use. */
    const verdictLabel = (v) => (VENDOR_TURN_VERDICT_NAMES[v] || 'OK');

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

    const vendorsBySheet = [];
    let overallData = null;
    for (const sheet of SHEETS) {
        const data = await vendorTurnList({
            ...args,
            mainCategories: sheet.filter,
            page: 1,
            perPage: PER_PAGE,
        });
        if (!overallData) overallData = data;
        vendorsBySheet.push([`Vendors on ${sheet.label}`, (data.rows || []).length]);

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

    let freshness = null;
    try {
        freshness = await vendorTurnFreshness(args.user);
    } catch (err) {
        /* The workbook still ships; its as-of rows say the time is unknown. */
        console.error('[vendor-turn-export] freshness read failed:', err?.message || err);
    }
    /* The page's missing-showroom banner, carried into the workbook. */
    let stockCoverage = null;
    try {
        stockCoverage = await vendorTurnStockCoverage();
    } catch (err) {
        /* The workbook still ships; its coverage row says it was not checked. */
        console.error('[vendor-turn-export] stock coverage read failed:', err?.message || err);
    }
    const range = overallData.range;
    const mains = overallData.mainCategories || [];
    const verdictNames = VENDOR_TURN_VERDICT_NAMES;
    const verdicts = overallData.verdicts || [];
    const buckets = overallData.summary?.buckets || {};
    appendReportInfoSheet(workbook, {
        title: 'Vendor Turn — Sell-through and Rotation',
        generatedAt,
        scopeLabel: salesScopeLabel(args.user),
        dateBasis: `Sale date ${range.from} to ${range.to} (inclusive) for the in-window columns (Revenue in window, `
            + 'Pieces sold in window). Lifetime columns use all sales history; stock columns use the latest stock snapshot.',
        asOf: [
            ['Stock snapshot date', freshness ? (freshness.stockSnapshotDate || 'No stock snapshot loaded') : null],
            ['Sales data as of', freshness ? (freshness.salesLastSyncAt ? formatIstDateTime(freshness.salesLastSyncAt) : 'Sync time unavailable') : null],
        ],
        filters: [
            ['Showroom', 'All showrooms in the access scope (Vendor Turn has no showroom filter)'],
            ['From', range.from],
            ['To', range.to],
            ['Search', String(args.q || '').trim() || 'None'],
            ['Main categories (Overall sheet)', mains.length ? mains.map((slug) => CATEGORY_LABELS[slug] || slug) : 'All categories'],
            ['Verdicts', verdicts.length > 0 && verdicts.length < VENDOR_TURN_VERDICT_KEYS.length
                ? verdicts.map((v) => verdictNames[v] || v) : 'All verdicts'],
            ['Minimum pieces received', overallData.minPieces],
            ['Sort', VENDOR_TURN_SORT_LABELS[overallData.sortBy] || overallData.sortBy],
            ['Basis', overallData.basis === 'weight' ? 'Weight' : 'Pieces'],
        ],
        coverage: [
            ['Coverage', `Vendors with at least ${overallData.minPieces} pieces received (sold + in stock). `
                + 'Sales: every recorded line in the access scope; completeness is not verified. '
                + 'Stock: the latest snapshot only, so a showroom missing from it contributes no stock.'],
            ['Stock snapshot coverage', vendorTurnCoverageLine(stockCoverage)],
            ['Weight columns', 'Only on a sheet covering exactly one of Gold Plain (grams), Diamond Jewellery (carat) or PJWS (grams). Grams and carats are never added together.'],
            ['Blank cells', 'A blank figure was not reported by the data: a stock piece without a value leaves the vendor\'s '
                + 'Stuck capital blank, a sale line without a price leaves its revenue blank, no net pieces received leaves '
                + 'Sell-through, Turn and Stuck % blank, nothing in stock leaves Dead stock % and Avg age blank, and no '
                + 'first-arrival date leaves First arrival, Relationship and Turn blank. A weight column is blank when a '
                + 'line or piece in it has no weight. Blank is unknown, not zero; a measured zero is written as 0.'],
            ['Verdict names', 'Fast, OK, Slow and Dead do not overlap. Dead = a Slow vendor whose dead-stock trigger fired '
                + '(25% or more of today\'s stock 365+ days old); Slow = every other Slow vendor.'],
            /* The rule is unchanged (an owner question is open): say how a
               verdict reads a figure the sheet leaves blank. */
            ['Verdict with blank figures', 'The verdict rules read a blank Sell-through, Turn or Dead stock % as 0 and an '
                + 'unknown first arrival as a 1-month relationship, as they always have. So a vendor with nothing net '
                + 'received shows Slow (on a category sheet too) while its Turn is blank.'],
            /* The buckets ignore the verdict filter, like the page's tiles. */
            ['Verdict buckets (Overall sheet filters, every verdict)', ['all', ...VENDOR_TURN_VERDICT_KEYS]
                .map((key) => vendorTurnBucketLine(key === 'all' ? 'All' : verdictNames[key], buckets[key]))
                .join(' · ')],
            ...vendorsBySheet,
        ],
    });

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
   FOUNDER FLOWS — the Main Dashboard's Business insights beside the 13-month
   trend (owner decision OQ-13, batch 6). Admin and above only; any other
   role gets `available: false`. Both figures use the applied dates and the
   resolved showroom selection, on the caller's snapshot client.

   - Old gold received: the payments GEP mode, SUM(gep) over payment
     documents dated in the window at the selected showrooms (the same
     column the Payment Method dashboard's GEP view sums). It is shown on its
     own and never counted as sales. A NULL gep means the document used no
     GEP; without any payment document in the window the figure is unknown.
   - Customer ID conversion: customer IDs registered in the window at the
     selected showrooms, and how many converted (a linked bill at any date,
     or a Kitty member) — the CRM dashboard's locked rule. Until reception
     visits are imported these are customer IDs, not walk-ins (OQ-03).
   Table presence is read with to_regclass first: a missing table would
   otherwise abort the whole snapshot transaction. Each figure then runs under
   its own savepoint (owner decision OQ-18, sections load independently): a
   failed or cancelled statement rolls back to it and returns status 'error'
   for that figure only, so the 13-month trend on the same snapshot, and the
   other figure, still load.
   ═══════════════════════════════════════════════════════════════════════ */
const FOUNDER_FLOW_ROLES = Object.freeze(['super_admin', 'admin']);
/* Runs one founder-flow read under a savepoint; resolves `{ row }` or
   `{ error }`. Only a failed rollback (a lost connection) still throws. */
const isolatedFlowRead = async (client, savepoint, sql, params) => {
    await client.query(`SAVEPOINT ${savepoint}`);
    try {
        const row = (await client.query(sql, params)).rows[0] || {};
        await client.query(`RELEASE SAVEPOINT ${savepoint}`);
        return { row };
    } catch (error) {
        await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        await client.query(`RELEASE SAVEPOINT ${savepoint}`);
        console.warn(`[sales] founder flow ${savepoint} failed:`, error?.code || error?.message);
        return { error };
    }
};
const founderFlows = async ({ user, range, selection, client }) => {
    if (!FOUNDER_FLOW_ROLES.includes(user?.role)) return { available: false, reason: 'role_not_permitted' };
    const ids = selection.ids;
    const presence = (await client.query(`SELECT to_regclass('payments.collections') IS NOT NULL AS payments,
            to_regclass('crm.v_customers') IS NOT NULL AS customers,
            to_regclass('payments.v_bill_net') IS NOT NULL AS bill_net`)).rows[0] || {};
    const oldGold = { status: presence.payments === true ? 'ok' : 'storage_not_configured', value: null, documents: null,
        paymentDocuments: null, observedShowrooms: null, showrooms: ids.length,
        source: 'payments.collections.gep', dateField: 'invoice_date', includedInTotalSales: false };
    if (oldGold.status === 'ok' && ids.length) {
        const { row, error } = await isolatedFlowRead(client, 'founder_old_gold',
            `SELECT COUNT(*)::int                                            AS payment_documents,
                    COUNT(*) FILTER (WHERE p.gep IS NOT NULL AND p.gep <> 0)::int AS gep_documents,
                    COUNT(DISTINCT p._branch_id)::int                        AS observed_showrooms,
                    COALESCE(SUM(p.gep), 0)::float                           AS gep_value
               FROM payments.collections p
              WHERE p.invoice_date >= $1::date AND p.invoice_date <= $2::date
                AND p._branch_id = ANY($3::int[])
                AND EXISTS (SELECT 1 FROM core.v_active_branches reporting_branch
                     WHERE reporting_branch.id = p._branch_id AND reporting_branch.is_active = TRUE
                       AND reporting_branch.active_since IS NOT NULL AND p.invoice_date >= reporting_branch.active_since)`,
            [range.from, range.to, ids]);
        if (error) oldGold.status = 'error';
        else {
            const observed = Number(row.payment_documents) > 0;
            Object.assign(oldGold, { value: observed ? reportNumber(row.gep_value) : null,
                documents: observed ? reportNumber(row.gep_documents) : null,
                paymentDocuments: reportNumber(row.payment_documents) ?? 0,
                observedShowrooms: reportNumber(row.observed_showrooms) ?? 0 });
        }
    }
    const conversion = { status: presence.customers === true && presence.bill_net === true ? 'ok' : 'storage_not_configured',
        registered: null, converted: null, billConverted: null, kittyOnly: null, conversionPct: null,
        basis: 'customer_ids_registered_in_window', rule: 'linked_bill_at_any_date_or_kitty_member',
        source: 'crm.v_customers, payments.v_bill_net', dateField: 'created_date' };
    if (conversion.status === 'ok' && ids.length) {
        const { row, error } = await isolatedFlowRead(client, 'founder_conversion',
            `WITH registered AS (
                SELECT c.unique_customer_id, (c.kitty IS TRUE) AS is_kitty
                  FROM crm.v_customers c
                 WHERE c.created_date BETWEEN $1::date AND $2::date
                   AND c.branch_id = ANY($3::int[])
             ), flags AS (
                /* Linked bills only (W2-04): a bill with two customer keys, or
                   none, converts nobody. The CRM dashboard's rule, probed per
                   registered ID on ix_pay_bill_net_linked_customer instead of
                   a DISTINCT scan over every bill. */
                SELECT r.is_kitty, EXISTS (SELECT 1 FROM payments.v_bill_net b
                         WHERE b.linked_unique_customer_id = r.unique_customer_id) AS has_bill
                  FROM registered r
             )
             SELECT COUNT(*)::int                                   AS registered,
                    COUNT(*) FILTER (WHERE has_bill OR is_kitty)::int AS converted,
                    COUNT(*) FILTER (WHERE has_bill)::int           AS bill_converted,
                    COUNT(*) FILTER (WHERE is_kitty AND NOT has_bill)::int AS kitty_only
               FROM flags`,
            [range.from, range.to, ids]);
        if (error) conversion.status = 'error';
        else {
            const registered = reportNumber(row.registered);
            const converted = reportNumber(row.converted);
            Object.assign(conversion, { registered, converted, billConverted: reportNumber(row.bill_converted),
                kittyOnly: reportNumber(row.kitty_only),
                /* A percentage over no registered customer ID is not 0%: it is not available. */
                conversionPct: registered > 0 && converted != null ? Number(((converted / registered) * 100).toFixed(1)) : null });
        }
    }
    return { available: true, range, oldGoldReceived: oldGold, customerIdConversion: conversion,
        metadata: { roles: FOUNDER_FLOW_ROLES, oldGold: 'payments_gep_mode_never_counted_as_sales',
            conversion: 'customer_ids_registered_not_walkins_until_reception_visits_are_imported',
            failure: 'status_error_per_figure_savepoint_trend_unaffected' } };
};

/** The founder figures on their OWN read (owner decision 20-Sep-2026, batch
 *  10, OB-21): "Give them their own API endpoint, separate from the dashboard's
 *  main call." Same admin-and-above scope and the same two figures as before;
 *  each one still fails on its own savepoint (OQ-18), and the Main Dashboard
 *  now loads them independently, so a slow founder read never blocks the
 *  13-month trend or any other section of the page. */
export const founderInsights = async ({ user, from, to, branchCode = null, branchCodes = null } = {}) =>
    withReportingSnapshot(async (client) => {
        const range = dateRangeBounds(from, to);
        const selection = await reportingSelection(user, branchCode, branchCodes, { client });
        const flows = await founderFlows({ user, range, selection, client });
        return {
            ...flows,
            range,
            selection: selection.public,
            metadata: {
                ...(flows.metadata || {}),
                endpoint: 'sales_founder_insights',
                readConsistency: 'repeatable_read_request',
                movedFrom: 'sales_branches_trend_founderFlows',
            },
        };
    });

/* ═══════════════════════════════════════════════════════════════════════
   RSO DETAIL — full performance profile for a single RSO across the
   selected range + 13-month trend (with main-category mix per month).
   Drives /sales/rso/:name page.
   ═══════════════════════════════════════════════════════════════════════ */
const scopedSalesDetail = async ({ user, name, code, from, to, branchCode = null, branchCodes, cat = null, monthsBack = 12 } = {}, kind = 'rso') => {
    const branchMode = kind === 'branch';
    const categoryMode = kind === 'category';
    const gridMode = kind === 'grid';
    cat = normalizeReportingCategory(cat);
    if (categoryMode && !cat) throw Object.assign(new Error('Choose a sales category.'), { status: 400 });
    const codeTrim = String(code ?? '').trim().toUpperCase();
    const rsoTrim = String(name ?? '').trim();
    if (branchMode ? !codeTrim : !categoryMode && !gridMode && !rsoTrim) return null;
    const range = reportingDateRange(from, to);
    normalizeReportingBranches(branchMode ? codeTrim : branchCodes ?? branchCode);
    return withReportingSnapshot(async client => {
        const selection = await reportingSelection(user, branchMode ? codeTrim : branchCode, branchMode ? undefined : branchCodes, { client });
        const empCode = parseRso(rsoTrim).emp_code;
        const identityParam = empCode ?? rsoTrim;
        const whereFor = period => {
            const where = reportingWhere(user, period.from, period.to, cat, selection);
            if (branchMode || categoryMode || gridMode) return where;
            where.sql += empCode != null ? ` AND rso_emp_code=$${where.nextIdx}::int`
                : ` AND COALESCE(NULLIF(TRIM(rsoname),''),'(UNASSIGNED)')=$${where.nextIdx}`;
            where.params.push(identityParam);
            return where;
        };
        const selected = whereFor(range);
        const context = reportingMonthContext(range.to,gridMode?monthsBack:12);
        const trendRange = { from: context.from, to: context.to };
        const certified=branchMode||categoryMode||gridMode
            ? await certifiedSales(client,selection,range.from<trendRange.from?range.from:trendRange.from,range.to)
            : {emptyRange:()=>null};
        const trendWhere = whereFor(trendRange);
        const history = whereFor({ from: '0001-01-01', to: range.to });
        const bills = "COUNT(DISTINCT unique_bill_id) FILTER (WHERE NULLIF(TRIM(invno),'') IS NOT NULL)";
        const knownSum = column => `CASE WHEN COUNT(*) FILTER (WHERE ${column} IS NULL)>0 THEN NULL ELSE SUM(${column}) END`;
        const rsoKey = "COALESCE('E:' || rso_emp_code::text, NULLIF(TRIM(rsoname),''), '(UNASSIGNED)')";
        const rsoEligible = "UPPER(TRIM(COALESCE(rsoname,''))) <> 'ADMIN'";
        const aggregate = `COUNT(*)::int AS pieces, ${bills}::int AS bills,
            COUNT(DISTINCT _branch_id)::int AS observed_branches,
            COUNT(DISTINCT ${rsoKey}) FILTER (WHERE ${rsoEligible})::int AS rsos,
            COUNT(DISTINCT vendorname) FILTER (WHERE NULLIF(TRIM(vendorname),'') IS NOT NULL)::int AS vendors,
            (${knownSum('finalsalepricewithtax')})::float AS value,
            (${knownSum('nw')})::float AS net_weight, (${knownSum('dmdwt')})::float AS dmd_carat,
            (${knownSum('totaldiscount')})::float AS discount,
            (${knownSum('qty')})::int AS qty,
            COUNT(*) FILTER (WHERE UPPER(COALESCE(sourcename,'')) LIKE '%NEW%')::int AS new_cust_rows,
            COUNT(*) FILTER (WHERE UPPER(COALESCE(sourcename,'')) LIKE '%EXIST%')::int AS existing_cust_rows`;
        if (gridMode) {
            const gridAggregate=`COUNT(*)::int AS pieces, ${bills}::int AS bills, (${knownSum('finalsalepricewithtax')})::float AS value`;
            // GROUPING SETS counts each invoice at its own report grain. Summing
            // branch/month distinct counts cannot produce a context bill total.
            const aggregates=(await client.query(`SELECT _branch_id AS branch_id,TO_CHAR(sale_date,'YYYY-MM') AS month,
                GROUPING(_branch_id)::int AS all_branches,GROUPING(TO_CHAR(sale_date,'YYYY-MM'))::int AS all_months,${gridAggregate}
                FROM sales.v_transactions ${trendWhere.sql}
                GROUP BY GROUPING SETS ((),(_branch_id),(TO_CHAR(sale_date,'YYYY-MM')),(_branch_id,TO_CHAR(sale_date,'YYYY-MM')))`,trendWhere.params)).rows;
            /* bucketColumns() carries mapped Others and unclassifiedColumns() the
               Unclassified amount and pieces, so every byCategory below also has
               its five-bucket `buckets` (U154): Unclassified is visible, never
               dropped. Both are needed; reportBuckets() reads unclassified_value
               from the second. weightColumns() fills the per-category weights. */
            const monthCats=(await client.query(`SELECT _branch_id AS branch_id,TO_CHAR(sale_date,'YYYY-MM') AS month,
                COALESCE(_main_category,'others') AS cat,COUNT(*)::int AS pieces,(${knownSum('finalsalepricewithtax')})::float AS value,${weightColumns()},${unclassifiedColumns()},${bucketColumns()}
                FROM sales.v_transactions ${trendWhere.sql} GROUP BY 1,2,3`,trendWhere.params)).rows;
            const selectedCats=(await client.query(`SELECT _branch_id AS branch_id,COALESCE(_main_category,'others') AS cat,
                COUNT(*)::int AS pieces,(${knownSum('finalsalepricewithtax')})::float AS value,${weightColumns()},${unclassifiedColumns()},${bucketColumns()}
                FROM sales.v_transactions ${selected.sql} GROUP BY 1,2`,selected.params)).rows;
            const cell=(row,proof=null)=>{
                row=emptySalesRow(row,proof);
                const coverage=hasSalesCoverage(row),value=coverage?reportNumber(row.value):null,count=coverage?Number(row.bills):null;
                return {value,bills:count,pieces:coverage?Number(row.pieces):null,sourceLines:coverage?Number(row.pieces):null,
                    avgTicket:count>0&&value!=null?value/count:null,coverage,...emptySalesMetadata(row)};
            };
            const eligible=(branch,period)=>dateOnly(branch.active_since)&&dateOnly(branch.active_since)<=period.to;
            const periods=context.months.filter(period=>selection.selected.some(branch=>eligible(branch,period))).reverse();
            const find=(allBranches,allMonths,branchId,month)=>aggregates.find(row=>row.all_branches===allBranches&&row.all_months===allMonths
                &&(branchId==null||Number(row.branch_id)===Number(branchId))&&(month==null||row.month===month));
            const rows=selection.selected.map(branch=>{
                const total=cell(find(0,1,branch.id),certified.emptyRange(Number(branch.id),trendRange.from,trendRange.to)),activeSince=dateOnly(branch.active_since);
                const branchCats=selectedCats.filter(row=>Number(row.branch_id)===Number(branch.id));
                const selectedEmpty=certified.emptyRange(Number(branch.id),range.from,range.to);
                const selectedValue=branchCats.length&&!branchCats.some(row=>row.value==null)?branchCats.reduce((sum,row)=>sum+Number(row.value),0):selectedEmpty?0:null;
                return {branchId:branch.id,code:branch.code,name:branch.name,activeSince,total,coverage:total.coverage,
                    ...emptySalesMetadata(total),coverageState:!activeSince?'registered':activeSince>trendRange.to?'not_open':total.coverageSource==='certified_empty'?'certified_empty':total.coverage?'data_present':'missing',
                    byCategory:reportCategories(branchCats,branchCats.length>0||Boolean(selectedEmpty),selectedValue),
                    buckets:reportBuckets(branchCats,branchCats.length>0||Boolean(selectedEmpty),selectedValue),
                    monthly:periods.filter(period=>eligible(branch,period)).map(period=>{
                        const base=cell(find(0,0,branch.id,period.month),certified.emptyRange(Number(branch.id),period.from,period.to));
                        const cats=monthCats.filter(row=>Number(row.branch_id)===Number(branch.id)&&row.month===period.month);
                        return {month:period.month,...base,byCategory:reportCategories(cats,base.coverage,base.value),
                            buckets:reportBuckets(cats,base.coverage,base.value)};
                    })};
            }).sort((a,b)=>a.total.value==null?(b.total.value==null?a.code.localeCompare(b.code):1):b.total.value==null?-1:b.total.value-a.total.value||a.code.localeCompare(b.code));
            /* OWNER DECISION 20-Sep-2026 (batch 10, OB-21): the founder figures
               have their OWN endpoint now (founderInsights below,
               GET /api/sales/founder-insights). They used to ride on this grid,
               so a slow or failed founder read held up the 13-month trend and
               the whole Business Insights section with it. The trend no longer
               waits for them and they no longer wait for the trend. */
            return {months:periods.map(period=>period.month),rows,monthlyTotals:periods.map(period=>({month:period.month,...cell(find(1,0,null,period.month),emptySalesSelection(certified,selection,period.from,period.to))})),
                grandTotal:cell(find(1,1),emptySalesSelection(certified,selection,trendRange.from,trendRange.to)),range,trendRange,selection:selection.public,
                showrooms:selection.roster.map(branch=>({...branch,activeSince:dateOnly(branch.active_since),active_since:dateOnly(branch.active_since)})),
                coverage:reportCoverage(selection,trendRange.to,rows.filter(row=>row.coverage&&row.coverageSource!=='certified_empty').map(row=>row.branchId),
                    rows.filter(row=>row.coverageSource==='certified_empty').map(row=>row.branchId)),
                metadata:{readConsistency:'repeatable_read_request',source:'sales.v_transactions',billIdentity:'fy/branch_id/invoice_no',
                    monetaryBasis:'signed_source_line_amount',monetaryUnit:'INR',piecesBasis:'source_lines_including_returns',
                    completeness:'unverified',category:cat,monthlyTrendPeriod:'context_to_selected_end',monthsBack}};
        }
        const totals = (await client.query(`SELECT ${aggregate} FROM sales.v_transactions ${selected.sql}`,selected.params)).rows[0];
        /* Every category scan carries weightColumns(), unclassifiedColumns() and
           bucketColumns(), as daySnapshot does, so each byCategory below has its
           five disjoint `buckets` beside it (U154) and they add up to the total. */
        const categories = (await client.query(`SELECT COALESCE(_main_category,'others') AS cat,
            COUNT(*)::int AS pieces, (${knownSum('finalsalepricewithtax')})::float AS value,${weightColumns()},${unclassifiedColumns()},${bucketColumns()}
            FROM sales.v_transactions ${selected.sql} GROUP BY 1`,selected.params)).rows;
        const branches = (await client.query(`SELECT _branch_id AS branch_id, ${aggregate}
            FROM sales.v_transactions ${selected.sql} GROUP BY _branch_id`,selected.params)).rows;
        const trendTotalsRow = (await client.query(`SELECT ${aggregate} FROM sales.v_transactions ${trendWhere.sql}`,trendWhere.params)).rows[0];
        const months = (await client.query(`SELECT TO_CHAR(sale_date,'YYYY-MM') AS month, ${aggregate}
            FROM sales.v_transactions ${trendWhere.sql} GROUP BY 1 ORDER BY 1`,trendWhere.params)).rows;
        const monthCategories = (await client.query(`SELECT TO_CHAR(sale_date,'YYYY-MM') AS month,
            COALESCE(_main_category,'others') AS cat, COUNT(*)::int AS pieces,
            (${knownSum('finalsalepricewithtax')})::float AS value,${weightColumns()},${unclassifiedColumns()},${bucketColumns()}
            FROM sales.v_transactions ${trendWhere.sql} GROUP BY 1,2`,trendWhere.params)).rows;
        const trendCategories = (await client.query(`SELECT COALESCE(_main_category,'others') AS cat,
            COUNT(*)::int AS pieces, (${knownSum('finalsalepricewithtax')})::float AS value,${weightColumns()},${unclassifiedColumns()},${bucketColumns()}
            FROM sales.v_transactions ${trendWhere.sql} GROUP BY 1`,trendWhere.params)).rows;
        const subs = (await client.query(`SELECT COALESCE(NULLIF(TRIM(cat),''),'(UNCLASSIFIED)') AS subcat,
            COALESCE(_main_category,'others') AS main_cat, COUNT(*)::int AS pieces, ${bills}::int AS bills,
            (${knownSum('finalsalepricewithtax')})::float AS value
            FROM sales.v_transactions ${selected.sql} GROUP BY 1,2 ORDER BY value DESC NULLS LAST`,selected.params)).rows;
        // Latest observed sales location is evidence, never an HR assignment.
        const latest = branchMode || categoryMode ? null : (await client.query(`SELECT branch_code AS code, branch_name AS name, sale_date::text AS last_sale_date
            FROM sales.v_transactions ${history.sql}
            ORDER BY sale_date DESC, unique_bill_id, tagid, qty LIMIT 1`,history.params)).rows[0];
        const spelling = branchMode || categoryMode ? null : (await client.query(`SELECT mode() WITHIN GROUP (ORDER BY NULLIF(TRIM(rsoname),'')) AS name
            FROM sales.v_transactions ${history.sql}`,history.params)).rows[0]?.name;
        const rsoRows = branchMode ? (await client.query(`SELECT ${rsoKey} AS key,
            mode() WITHIN GROUP (ORDER BY COALESCE(NULLIF(TRIM(rsoname),''),'(UNASSIGNED)')) AS name,
            MAX(rso_emp_code) AS emp_code, ${aggregate}
            FROM sales.v_transactions ${selected.sql} AND ${rsoEligible}
            GROUP BY 1 ORDER BY value DESC NULLS LAST, key`, selected.params)).rows : [];
        const customerRows = categoryMode ? (await client.query(`SELECT COALESCE(NULLIF(TRIM(sourcename),''),'(UNKNOWN)') AS source,
            ${aggregate} FROM sales.v_transactions ${selected.sql} GROUP BY 1 ORDER BY value DESC NULLS LAST,source`,selected.params)).rows : [];
        const materialRows = categoryMode ? (await client.query(`SELECT COALESCE(NULLIF(TRIM(rawmaterial),''),'(UNKNOWN)') AS karat,
            ${aggregate} FROM sales.v_transactions ${selected.sql} GROUP BY 1 ORDER BY value DESC NULLS LAST,karat`,selected.params)).rows : [];
        const summary = (row,proof=null) => {
            row=emptySalesRow(row,proof);
            const observed = hasSalesCoverage(row);
            const value = observed ? reportNumber(row.value) : null;
            const count = observed ? Number(row.bills) : null;
            return { pieces: observed ? Number(row.pieces) : null, sourceLines: observed ? Number(row.pieces) : null,
                bills: count, value, branches: selection.selected.length, observedBranches: Number(row?.observed_branches ?? 0),
                rsos: observed ? Number(row.rsos) : null, vendors: observed ? Number(row.vendors) : null, netWeight: observed ? reportNumber(row.net_weight) : null,
                dmdCarat: observed ? reportNumber(row.dmd_carat) : null, discount: observed ? reportNumber(row.discount) : null,
                qty: observed ? reportNumber(row.qty) : null, newCustRows: observed ? reportNumber(row.new_cust_rows) : null,
                existingCustRows: observed ? reportNumber(row.existing_cust_rows) : null,
                avgTicket: count>0 && value!=null ? value/count : null, coverage: observed,...emptySalesMetadata(row) };
        };
        const selectedTotals = summary(totals,emptySalesSelection(certified,selection,range.from,range.to));
        const trendTotals = summary(trendTotalsRow,emptySalesSelection(certified,selection,trendRange.from,trendRange.to));
        const share = (value,total) => value!=null && total>0 ? Number((value/total*100).toFixed(1)) : null;
        const branchMap = new Map(branches.map(row=>[Number(row.branch_id),row]));
        const monthMap = new Map(months.map(row=>[row.month,row]));
        const trend = [];
        for (const { month, from: effectiveStart, to: effectiveEnd } of context.months) {
            // Never chart a month before any selected showroom starts trading.
            if (!selection.selected.some(branch=>dateOnly(branch.active_since) && dateOnly(branch.active_since)<=effectiveEnd)) continue;
            const row = emptySalesRow(monthMap.get(month),emptySalesSelection(certified,selection,effectiveStart,effectiveEnd));
            const value = row ? reportNumber(row.value) : null;
            const cats = monthCategories.filter(item=>item.month===month);
            trend.push({ month, pieces: row ? Number(row.pieces) : null, sourceLines: row ? Number(row.pieces) : null,
                bills: row ? Number(row.bills) : null, value,
                avgTicket: row && Number(row.bills)>0 && value!=null ? value/Number(row.bills) : null, coverage: Boolean(row),
                netWeight:row?reportNumber(row.net_weight):null,dmdCarat:row?reportNumber(row.dmd_carat):null,
                ...emptySalesMetadata(row),byCategory: reportCategories(cats,Boolean(row),value), buckets: reportBuckets(cats,Boolean(row),value) });
        }
        const result = {
            name: spelling ? parseRso(spelling).name || spelling : parseRso(rsoTrim).name || rsoTrim,
            emp_code: empCode, cat, range, trendRange, selection: selection.public,
            showrooms: selection.roster.map(branch=>({...branch,active_since:dateOnly(branch.active_since),activeSince:dateOnly(branch.active_since)})),
            currentBranch: latest ? { code: latest.code, name: latest.name, lastSaleDate:latest.last_sale_date,
                basis:'latest_observed_sale_in_selected_showrooms_on_or_before_end' } : null,
            totals:selectedTotals, byCategory:reportCategories(categories,selectedTotals.coverage,selectedTotals.value),
            buckets:reportBuckets(categories,selectedTotals.coverage,selectedTotals.value),
            coverage:reportCoverage(selection,range.to,branches.map(row=>row.branch_id),emptySalesIds(certified,selection,range.from,range.to)),
            branches:selection.selected.map(branch=>{
                const activeSince=dateOnly(branch.active_since), row=emptySalesRow(branchMap.get(Number(branch.id)),certified.emptyRange(Number(branch.id),range.from,range.to));
                const state=!activeSince?'registered':activeSince>range.to?'not_open':row?.coverageSource==='certified_empty'?'certified_empty':row?'data_present':'missing';
                const observed=state==='data_present'||state==='certified_empty';
                return { branchId:branch.id,code:branch.code,name:branch.name,activeSince,coverage:observed,coverageState:state,...emptySalesMetadata(row),
                    pieces:observed?Number(row.pieces):null,sourceLines:observed?Number(row.pieces):null,
                    bills:observed?Number(row.bills):null,value:observed?reportNumber(row.value):null,
                    pct:share(observed?reportNumber(row.value):null,selectedTotals.value) };
            }),
            subCategories:subs.map(row=>({subcat:row.subcat,mainCat:row.main_cat,pieces:Number(row.pieces),sourceLines:Number(row.pieces),
                bills:Number(row.bills),value:reportNumber(row.value),pct:share(reportNumber(row.value),selectedTotals.value)})),
            trend:trend.reverse(), trendTotals:{...trendTotals,byCategory:reportCategories(trendCategories,trendTotals.coverage,trendTotals.value),
                buckets:reportBuckets(trendCategories,trendTotals.coverage,trendTotals.value)},
            metadata:{readConsistency:'repeatable_read_request',billIdentity:'fy/branch_id/invoice_no',source:'sales.v_transactions',
                monetaryBasis:'signed_source_line_amount',monetaryUnit:'INR',piecesBasis:'source_lines_including_returns',
                completeness:'unverified',monthlyTrendPeriod:'13_month_context_to_selected_end',category:cat,
                unclassifiedCategory:'included_in_others_and_disclosed',categoryBuckets:'five_disjoint_buckets_unclassified_separate',
                latestShowroomBasis:'latest_observed_sale_in_selected_showrooms_on_or_before_end'},
        };
        if (categoryMode) return {
            ...result,cat,slug:BUCKET_TO_SLUG[cat],unit:unitFor(BUCKET_TO_SLUG[cat]),
            customers:customerRows.map(row=>({...summary(row),source:row.source,pct:share(reportNumber(row.value),selectedTotals.value)})),
            karats:materialRows.map(row=>({...summary(row),karat:row.karat,weight:reportNumber(row.net_weight),pct:share(reportNumber(row.value),selectedTotals.value)})),
            metadata:{...result.metadata,latestShowroomBasis:undefined,customerClassificationBasis:'source_lines_matching_raw_source_text',
                rsoPopulation:'observed_canonical_identities_excluding_admin_including_unassigned'},
        };
        if (!branchMode) return result;
        const branch = result.branches[0];
        return {
            code: codeTrim, name: branch?.name ?? '', activeSince: branch?.activeSince ?? null,
            coverageState: branch?.coverageState ?? 'unavailable', coverage: branch?.coverage ?? false,...emptySalesMetadata(branch),
            cat, range, trendRange, selection: result.selection, showrooms: result.showrooms,
            totals: result.totals, byCategory: result.byCategory, buckets: result.buckets, subCategories: result.subCategories,
            trend: result.trend, trendTotals: result.trendTotals,
            rsos: rsoRows.map(row => ({...summary(row),key:row.key,
                name:row.emp_code!=null ? parseRso(row.name).name || row.name : row.name,
                emp_code:row.emp_code, pct:share(reportNumber(row.value),selectedTotals.value)})),
            metadata:{...result.metadata,latestShowroomBasis:undefined,
                rsoPopulation:'observed_canonical_identities_excluding_admin_including_unassigned'},
        };
    });
};

export const rsoDetail = args => scopedSalesDetail(args, 'rso');
export const branchDetail = args => scopedSalesDetail(args, 'branch');


export { rsoAuditList, rsoAuditSummary, rsoAuditExport, markRsoAuditReviewed, unmarkRsoAuditReviewed } from './salesAudit.service.js';

/** Tag-level drill-down (one row per sale line item). */
export const transactionsList = async ({
    user, from, to, cat = null,
    page = 1, perPage = PAGINATION_PAGE_SIZE, q = '',
    branchCode=null,branchCodes=null,
} = {}) => withReportingSnapshot(async client => {
    perPage=PAGINATION_PAGE_SIZE;page=Math.max(1,Number.parseInt(page,10)||1);
    const range = dateRangeBounds(from, to);
    cat=normalizeReportingCategory(cat);
    const selection=await reportingSelection(user,branchCode,branchCodes,{client});
    const { sql: whereSql, params, nextIdx } = reportingWhere(user, range.from, range.to, cat, selection);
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
            OR UPPER(COALESCE(b.code, ss.branch_code, '')) ILIKE $${idx}
        )`;
        args.push(`%${t}%`);
        idx += 1;
    }

    const offset = Math.max(0, (Number(page) - 1) * Number(perPage));
    const totalRes = await client.query(
        `SELECT COUNT(*)::int AS total
           FROM sales.v_transactions ss
      LEFT JOIN core.branches b ON b.id = ss._branch_id /* HISTORICAL: line label; roster scope is REPORT_ROSTER_PREDICATE */
          ${where}`,
        args,
    );
    const total = totalRes.rows[0]?.total || 0;

    const rowsRes = await client.query(
        `SELECT ss.sale_date::text AS sale_date, ss.invno, ss.tagid, ss.qty,
                ss.source_row_id,ss.source_code,ss.unique_bill_id,ss._branch_id,ss.fy_year,ss.bill_fy_year,
                ss.mastercat, ss.productcat, ss.cat,
                COALESCE(b.code, ss.branch_code, '—')                       AS branch_code,
                COALESCE(b.name, '')                                 AS branch_name,
                ss.rsoname, ss.vendorname, ss.sourcename,
                ss.rawmaterial, ss.gw, ss.nw, ss.dmdwt, ss.cswt,
                ss.goldrate, ss.totaldiscount, ss.taxamount,
                ss.mrpwithtax, ss.finalsalepricewithtax, ss.margin,
                ss.age, ss.age_in_ho, ss.size, ss.design, ss.gender,
                ss.synced_at
           FROM sales.v_transactions ss
      LEFT JOIN core.branches b ON b.id = ss._branch_id /* HISTORICAL: line label; roster scope is REPORT_ROSTER_PREDICATE */
          ${where}
          ORDER BY ss.sale_date DESC, ss.invno DESC, ss.tagid,ss.source_code,ss.qty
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
        selection:selection.public,
        metadata:{source:'sales.v_transactions',readConsistency:'repeatable_read_request',category:cat,
            rowIdentity:'sale_date/source_code/invoice/tag/qty',billIdentity:'fy/branch_id/invoice_no',
            monetaryBasis:'signed_source_line_amount',monetaryUnit:'INR',completeness:'unverified'},
    };
});

/* ═══════════════════════════════════════════════════════════════════════
   SHOWROOMS BY RANGE — paginated per-branch performance for the Sales
   Overview "Showroom Performance" panel.

   Returns one row per showroom in the selected from/to window with:
     - value   = SUM(finalsalepricewithtax)
     - bills   = COUNT(DISTINCT unique_bill_id) from sales.v_transactions
     - pieces  = COUNT(*)
     - avg_ticket = value / bills
     - ratio_pct  = row.value / rangeTotal.value × 100   (computed in JS)
     - by_category[]  = always 4 entries (gold-plain, diamond-jewellery,
                        pjws, others) — null without branch observations — with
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
    value_desc:  'value DESC NULLS LAST, branch_code',
    value_asc:   'value ASC NULLS LAST, branch_code',
    name_asc:    'branch_name ASC, branch_code',
    bills_desc:  'bills DESC NULLS LAST, value DESC NULLS LAST, branch_code',
    pieces_desc: 'pieces DESC NULLS LAST, value DESC NULLS LAST, branch_code',
    ratio_desc:  'value DESC NULLS LAST, branch_code', /* ratio is monotonic in value */
};
/* The same orders in words, for the export's Report info sheet. */
const SHOWROOM_RANGE_SORT_LABELS = Object.freeze({
    value_desc: 'Total sales, high to low', value_asc: 'Total sales, low to high',
    name_asc: 'Showroom name, A to Z', bills_desc: 'Bills, high to low',
    pieces_desc: 'Source lines, high to low', ratio_desc: 'Share of network, high to low',
});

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
    page = 1, perPage = PAGINATION_PAGE_SIZE, q = '', sortBy = 'value_desc',
    branchCode = null,
    branchCodes = null,
    snapshotClient = null,
} = {}) => {
    const range = dateRangeBounds(from, to);
    const selectedCodes = normalizeReportingBranches(branchCodes);   // a malformed filter is a 400 before any connection
    /* One snapshot for the selection, both summaries, the page and its
       category split: a sync commit between them would otherwise leave rows,
       totals and network shares on different data. A caller already inside a
       reporting snapshot (the XLSX export) passes its client. */
    const report = async (client) => {
        const admin = ['super_admin', 'admin'].includes(user?.role);
        const allowedIds = admin ? null : (Array.isArray(user?.branch_ids)
            ? user.branch_ids.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0) : []);
        const authorized=await reportingSelection(user,null,null,{client});
        const certified=await certifiedSales(client,authorized,range.from,range.to);
        const certifiedIds=emptySalesIds(certified,authorized,range.from,range.to);
        const params = [range.from, range.to, allowedIds, certifiedIds];
        const scope = branchScope(user, 5, 'ss.');
        params.push(...scope.params);
        const grandParams = params.slice();
        let idx = scope.nextIdx;
        const filters = [];
        if (selectedCodes) {
            const selection = await reportingSelection(user, null, selectedCodes, { client });
            filters.push(`_branch_id = ANY($${idx++}::int[])`);
            params.push(selection.ids);
        } else {
            const branchId = await resolveBranchFilter(user, branchCodes == null ? branchCode : null, { client });
            if (branchId === null) filters.push('1=0');
            else if (branchId !== undefined) {
                filters.push(`_branch_id = $${idx++}`);
                params.push(Number(branchId));
            }
        }
        const search = String(q || '').trim();
        if (search) {
            filters.push(`(UPPER(branch_code) LIKE UPPER($${idx}) OR UPPER(branch_name) LIKE UPPER($${idx}))`);
            params.push(`%${search}%`);
            idx += 1;
        }
        const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
        // The existing resolved sales view supplies the FY/branch/invoice key.
        // A tag line, repeated invoice number, or signed return is not a new key.
        const showroomBills = `COUNT(DISTINCT ss.unique_bill_id) FILTER (WHERE NULLIF(BTRIM(ss.invno), '') IS NOT NULL)`;
        /* Null-strict: ss.tagid proves a sales line exists, because every roster
           row LEFT JOINs its sales and a showroom with none has a padding row. */
        const showroomValue = strictSum('ss.finalsalepricewithtax', { present: 'ss.tagid' });
        const cte = `
            WITH roster AS MATERIALIZED (
                SELECT b.id, b.code, b.name, b.active_since
                  FROM core.v_active_branches b
                 WHERE b.is_active = TRUE
                   AND b.sells = TRUE
                   AND ($3::int[] IS NULL OR b.id = ANY($3::int[]))
            ), scoped_sales AS (
                SELECT ss.*
                  FROM sales.v_transactions ss
                  JOIN roster b ON b.id = ss._branch_id
                 WHERE ss.sale_date >= $1::date AND ss.sale_date <= $2::date
                   AND b.active_since IS NOT NULL AND ss.sale_date >= b.active_since
                   ${scope.sql}
            ), per_branch AS (
                SELECT b.id AS _branch_id, b.code AS branch_code,
                       COALESCE(b.name, b.code) AS branch_name,
                       b.active_since::text AS active_since,
                       (COUNT(ss.tagid) > 0 OR b.id=ANY($4::int[])) AS coverage,
                       CASE WHEN b.active_since IS NULL THEN 'registered'
                            WHEN b.active_since > $2::date THEN 'not_open'
                            WHEN COUNT(ss.tagid) = 0 AND b.id=ANY($4::int[]) THEN 'certified_empty'
                            WHEN COUNT(ss.tagid) = 0 THEN 'missing'
                            ELSE 'data_present' END AS coverage_state,
                       (CASE WHEN COUNT(ss.tagid)=0 AND b.id=ANY($4::int[]) THEN 0 ELSE ${showroomValue} END)::float AS value,
                       CASE WHEN COUNT(ss.tagid) > 0 OR b.id=ANY($4::int[]) THEN ${showroomBills} END::int AS bills,
                       CASE WHEN COUNT(ss.tagid) > 0 OR b.id=ANY($4::int[]) THEN COUNT(ss.tagid) END::int AS pieces,
                       ((${showroomValue}) / NULLIF(${showroomBills}, 0))::float AS avg_ticket
                  FROM roster b
                  LEFT JOIN scoped_sales ss ON ss._branch_id = b.id
                 GROUP BY b.id, b.code, b.name, b.active_since
            )`;
        /* A total over showrooms is unknown when any observed showroom's value is. */
        const summary = `
            COUNT(*)::int AS total,
            (CASE WHEN COUNT(*) FILTER (WHERE coverage AND value IS NULL) > 0
                OR (COUNT(*) FILTER (WHERE coverage_state='data_present')=0 AND COUNT(*) FILTER (WHERE coverage_state='missing')>0)
                THEN NULL ELSE SUM(value) END)::float AS total_value,
            (CASE WHEN COUNT(*) FILTER (WHERE coverage_state='data_present')=0 AND COUNT(*) FILTER (WHERE coverage_state='missing')>0 THEN NULL ELSE SUM(bills) END)::int AS total_bills,
            (CASE WHEN COUNT(*) FILTER (WHERE coverage_state='data_present')=0 AND COUNT(*) FILTER (WHERE coverage_state='missing')>0 THEN NULL ELSE SUM(pieces) END)::int AS total_pieces,
            COUNT(*) FILTER (WHERE coverage_state='data_present')::int AS observed_showrooms,
            COUNT(*) FILTER (WHERE coverage_state='certified_empty')::int AS certified_empty_showrooms,
            COUNT(*) FILTER (WHERE coverage_state IN ('missing', 'data_present','certified_empty'))::int AS eligible_showrooms,
            COUNT(*) FILTER (WHERE coverage_state = 'missing')::int AS missing_showrooms,
            COUNT(*) FILTER (WHERE coverage_state = 'registered')::int AS registered_showrooms,
            COUNT(*) FILTER (WHERE coverage_state = 'not_open')::int AS not_open_showrooms`;
        const currentPage = Math.max(1, Number.parseInt(page, 10) || 1);
        const pageSize = Math.max(1, Number.parseInt(perPage, 10) || PAGINATION_PAGE_SIZE);
        const order = SHOWROOM_RANGE_SORTS[sortBy] || SHOWROOM_RANGE_SORTS.value_desc;
        const searched = (await client.query(`${cte} SELECT ${summary} FROM per_branch ${where}`, params)).rows[0] || {};
        const grand = (await client.query(`${cte} SELECT ${summary} FROM per_branch /* authorized network */`, grandParams)).rows[0] || {};
        const pageResult = await client.query(`${cte} SELECT * FROM per_branch ${where}
                ORDER BY ${order} LIMIT $${idx} OFFSET $${idx + 1}`,
            [...params, pageSize, (currentPage - 1) * pageSize]);
        const nullableNumber = (value) => value == null || !Number.isFinite(Number(value)) ? null : Number(value);
        const totalFrom = (row) => ({ value: nullableNumber(row.total_value),
            bills: nullableNumber(row.total_bills), pieces: nullableNumber(row.total_pieces) });
        const rangeTotal = totalFrom(grand);
        const branchIds = pageResult.rows.filter((row) => row.coverage === true).map((row) => Number(row._branch_id));
        const catByBranch = new Map();
        if (branchIds.length) {
            const catScope = branchScope(user, 4, 'ss.');
            const { rows: categories } = await client.query(`
                SELECT ss._branch_id AS _branch_id, COALESCE(ss._main_category, 'others') AS slug,
                       (${strictSum('ss.finalsalepricewithtax')})::float AS value, COUNT(*)::int AS pieces,${unclassifiedColumns('ss.')},${bucketColumns('ss.')}
                  FROM sales.v_transactions ss
                  JOIN core.v_active_branches b ON b.id = ss._branch_id AND b.is_active = TRUE
                 WHERE ss.sale_date >= $1::date AND ss.sale_date <= $2::date
                   AND b.active_since IS NOT NULL AND ss.sale_date >= b.active_since
                   AND ss._branch_id = ANY($3::int[])
                   ${catScope.sql}
                 GROUP BY ss._branch_id, COALESCE(ss._main_category, 'others')`,
            [range.from, range.to, branchIds, ...catScope.params]);
            for (const row of categories) {
                const id = Number(row._branch_id);
                if (!catByBranch.has(id)) catByBranch.set(id, new Map());
                catByBranch.get(id).set(row.slug, { value: nullableNumber(row.value), pieces: nullableNumber(row.pieces),
                    unclassified_value: row.unclassified_value, unclassified_pieces: row.unclassified_pieces,
                    classified_value: row.classified_value, classified_pieces: row.classified_pieces });
            }
        }
        const round1 = (value) => Number(value.toFixed(1));
        /* The five disjoint reporting buckets of one showroom row (W8-06). */
        const rowBuckets = (categories, coverage, value) => REPORT_BUCKET_SLUGS.map((slug) => {
            const others = categories?.get('others');
            const source = slug === 'others' ? others && { value: nullableNumber(others.classified_value), pieces: nullableNumber(others.classified_pieces) }
                : slug === 'unclassified' ? others && { value: nullableNumber(others.unclassified_value), pieces: nullableNumber(others.unclassified_pieces) }
                    : categories?.get(slug);
            const bucketValue = coverage ? (source ? source.value : 0) : null;
            return { slug, value: bucketValue, pieces: coverage ? (source ? source.pieces : 0) : null,
                pct: !coverage || bucketValue == null ? null : value > 0 ? round1(bucketValue / value * 100) : null };
        });
        const rows = pageResult.rows.map((row) => {
            const coverage = row.coverage === true;
            const value = coverage ? nullableNumber(row.value) : null;
            const categories = catByBranch.get(Number(row._branch_id));
            return {
                _branch_id: Number(row._branch_id), branch_code: row.branch_code, branch_name: row.branch_name,
                active_since: row.active_since ?? null, coverage,
                coverage_state: row.coverage_state,
                ...(row.coverage_state==='certified_empty'?certified.emptyRange(Number(row._branch_id),range.from,range.to):{}),
                value, bills: coverage ? nullableNumber(row.bills) : null,
                pieces: coverage ? nullableNumber(row.pieces) : null,
                avg_ticket: coverage ? nullableNumber(row.avg_ticket) : null,
                ratio_pct: value != null && rangeTotal.value > 0 ? round1(value / rangeTotal.value * 100) : null,
                by_category: CATEGORY_SLUGS.map((slug) => {
                    const category = categories?.get(slug);
                    const categoryValue = coverage ? (category ? category.value : 0) : null;
                    return { slug, value: categoryValue,
                        pieces: coverage ? (category ? category.pieces : 0) : null,
                        pct: !coverage || categoryValue == null ? null : value > 0 ? round1(categoryValue / value * 100) : null,
                        ...(slug === 'others' ? { unclassified: unclassifiedOf(category, coverage) } : {}) };
                }),
                buckets: rowBuckets(categories, coverage, value),
            };
        });
        const total = Number(searched.total) || 0;
        return {
            range, total, page: currentPage, perPage: pageSize, pages: Math.ceil(total / pageSize),
            rangeTotal, filteredTotal: totalFrom(searched),
            coverage: {
                basis: 'observed_records', completeness: 'unverified',
                showrooms: Number(grand.total) || 0,
                observedShowrooms: Number(grand.observed_showrooms) || 0,
                eligibleShowrooms: Number(grand.eligible_showrooms) || 0,
                missingShowrooms: Number(grand.missing_showrooms) || 0,
                registeredShowrooms: Number(grand.registered_showrooms) || 0,
                notOpenShowrooms: Number(grand.not_open_showrooms) || 0,
                ...(Number(grand.certified_empty_showrooms)>0?{basis:'observed_records_and_certified_empty',
                    certifiedEmptyShowrooms:Number(grand.certified_empty_showrooms),
                    coveredShowrooms:Number(grand.observed_showrooms)+Number(grand.certified_empty_showrooms),
                    completeness:Number(grand.certified_empty_showrooms)===Number(grand.eligible_showrooms)&&Number(grand.observed_showrooms)===0?emptySalesCompleteness(range.to):'unverified'}:{}),
            },
            rows,
            metadata: { ...REPORT_METADATA },
        };
    };
    return snapshotClient ? report(snapshotClient) : withReportingSnapshot(report);
};
/* ═══════════════════════════════════════════════════════════════════════
   SHOWROOM-BY-RANGE — multi-sheet XLSX export.

   Re-uses showroomsByRange with a single huge page so every matching
   showroom lands on the workbook (sales has at most a few hundred
   branches — 999999 is well above any realistic count).

   Sheets:
     - Report info  First sheet (utils/exportMeta.js): report title,
                    filters, date basis, IST generation time (readable and
                    ISO 8601), access scope, sales as-of and coverage
     - Headline     Selected-period totals, returns, the five-bucket
                    category mix (Unclassified on its own), same-showroom
                    LM / LY comparisons and freshness, for exactly the
                    showrooms on the Overall sheet, read in the same snapshot
                    as its rows
     - Overall      One row per showroom, totals + the five disjoint
                    category buckets (Others mapped only, Unclassified), and
                    month-labelled target, achievement and Kitty columns
                    (base tier, showroom total)
     - By Category  Same showrooms, one row each per reporting bucket
                    (gold-plain, diamond-jewellery, pjws, others, unclassified)
     - Summary      Totals and the basis of every column

   Target columns come from the role-scoped target dashboard the caller
   passes in (targetDashboard); without one they stay blank and the Summary
   says why. Returns { buffer, filename, contentType } so the controller can
   pipe the binary straight to the client.
   ═══════════════════════════════════════════════════════════════════════ */
export const showroomsByRangeExportXlsx = async ({
    user, from, to, q = '', sortBy = 'value_desc', branchCode = null, branchCodes = null,
    targetDashboard = null, targetDashboardStatus = null, generatedAt = new Date(),
} = {}) => {
    /* One page big enough to swallow every matching showroom. Showrooms
     * are at most in the hundreds — 999999 ≫ any realistic count. */
    const PER_PAGE = 999999;
    dateRangeBounds(from, to);
    normalizeReportingBranches(branchCodes);   // a malformed filter is a 400 before any connection

    /* ONE snapshot for the showroom rows and the Headline sheet, so the Headline
       total always equals the sum of the Overall rows. The Headline covers
       exactly the showrooms listed (selection and search both applied). */
    const { data, headline } = await withReportingSnapshot(async (client) => {
        const rowsData = await showroomsByRange({
            user, from, to, q, sortBy, branchCode, branchCodes,
            page: 1, perPage: PER_PAGE, snapshotClient: client,
        });
        const codes = (rowsData.rows || []).map((row) => row.branch_code);
        const pulse = codes.length
            ? await pulseInsights({ user, from: rowsData.range.from, to: rowsData.range.to, branchCodes: codes, snapshotClient: client })
            : null;
        return { data: rowsData, headline: pulse };
    });

    const rows = data.rows || [];
    const targetMonth = data.range.to.slice(0, 7);
    const targetState = targetDashboard ? 'ok' : (targetDashboardStatus || 'not_requested');
    const storeById = new Map((targetDashboard?.stores || []).map((store) => [Number(store.branch_id), store]));

    /* Reporting bucket slug → friendly label for the per-category columns. The
       five buckets are disjoint (W8-06): Others is mapped Others only and
       Unclassified (no main category) is its own column, so the category
       columns add up to Total ₹. */
    const CAT_LABEL = {
        'gold-plain':        'Gold',
        'diamond-jewellery': 'Diamond',
        'pjws':              CATEGORY_LABELS.pjws,
        'others':            'Others',
        'unclassified':      'Unclassified',
    };

    /* Helper — pull the per-bucket value for a row by slug. */
    const numberOrNull = (value) => value == null || !Number.isFinite(Number(value)) ? null : Number(value);
    const coverageLabel = (r) => ({ data_present: 'Observed records', missing: 'No data',
        registered: 'Registered, not yet trading', not_open: 'Not open in this range' }[r.coverage_state] || 'No data');
    const bucketOf = (r, slug) => (r.buckets || []).find((c) => c.slug === slug);
    const catValue = (r, slug) => numberOrNull(bucketOf(r, slug)?.value);
    const catPieces = (r, slug) => numberOrNull(bucketOf(r, slug)?.pieces);
    /* Base (first) tier target and its achievement: the tier overall achievement
       uses (owner decision OQ-13). Blank when not set or not known. */
    const headCells = (r, slug) => {
        const head = storeById.get(Number(r._branch_id))?.heads?.[slug];
        return [numberOrNull(head?.base_target), numberOrNull(head?.base_achievement_pct)];
    };
    const kittyGrossNew = (r) => numberOrNull(storeById.get(Number(r._branch_id))?.kitty?.grossNewValue);

    const istDateTime = (value) => new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(value));
    const windowLabel = (window) => window?.from && window?.to ? `${window.from} to ${window.to}` : 'Not available';
    const lastSyncAt = headline?.freshness?.lastSyncAt ?? null;
    const salesAsOf = lastSyncAt ? `${istDateTime(lastSyncAt)} IST` : 'Sync time unavailable';
    const noShowrooms = ['No showrooms in this range for the current filters.'];

    const workbook = XLSX.utils.book_new();

    /* ── Sheet 1: Headline ────────────────────────────────────────────
       The dashboard headline and category mix for the listed showrooms. */
    const headlineAoa = [['Section', 'Measure', 'Value', 'Share %', 'Window', 'Basis']];
    if (!headline) {
        headlineAoa.push(noShowrooms);
    } else {
        const current = headline.thisMtd;
        const t = current.totals;
        const w = windowLabel(current.window);
        const selected = 'Selected period';
        headlineAoa.push(
            [selected, 'Total sales ₹', t.value, null, w, 'Signed source line amounts, returns netted; observed records'],
            [selected, 'Bills', t.bills, null, w, 'FY / branch ID / invoice key'],
            [selected, 'Source lines', t.pieces, null, w, 'Source line count, including return lines'],
            [selected, 'Avg ticket ₹', t.avgTicket, null, w, 'Total sales ÷ bills'],
            [selected, 'Gross sale value ₹', t.grossSaleValue, null, w, 'Lines with quantity above 0; blank while a line has no direction'],
            [selected, 'Return value ₹', t.returnValue, null, w, 'Lines with quantity below 0; blank while a line has no direction'],
            [selected, 'Return lines', t.returnLines, null, w, 'Source lines with quantity below 0'],
            [selected, 'Return ratio %', t.returnRatioPct, null, w, 'Return value ÷ gross sale value'],
            [selected, 'Showrooms with records', current.coverage.observedShowrooms, null, w,
                `${current.coverage.eligibleShowrooms ?? 0} open of ${current.coverage.showrooms} listed; completeness unverified`],
            [selected, 'Sales data as of (IST)', salesAsOf, null, w, 'Latest load of the listed showrooms (sales.branch_day_sync)'],
        );
        /* The five disjoint buckets; Unclassified is its own row, never folded into Others. */
        for (const category of current.buckets) {
            headlineAoa.push(['Category mix', `${CAT_LABEL[category.slug] || category.slug} ₹`, category.value, category.pct, w,
                category.slug === 'unclassified'
                    ? `Share of total; records with no main category (${category.pieces ?? 'unknown'} source lines), a bucket of their own`
                    : category.slug === 'others' ? 'Share of total; lines mapped to Others only' : 'Share of selected-period total']);
        }
        for (const [key, label, previousKey] of [['mom', 'vs last month (same showrooms)', 'lmMtd'], ['yoy', 'vs last year (same showrooms)', 'lyMtd']]) {
            const pair = headline.comparable[key];
            const basis = pair.window.available
                ? `${pair.basis}; ${pair.branchCount} showrooms with records in both periods`
                : `Comparison unavailable (${pair.window.reason})`;
            headlineAoa.push(
                [label, 'Current ₹', pair.thisMtd.value, null, w, basis],
                [label, 'Previous ₹', pair[previousKey].value, null, windowLabel(pair.window), basis],
                [label, 'Growth %', pair.growth.value, null, `${w} vs ${windowLabel(pair.window)}`, basis],
            );
        }
    }
    const wsHeadline = XLSX.utils.aoa_to_sheet(headlineAoa);
    wsHeadline['!cols'] = [{ wch: 30 }, { wch: 26 }, { wch: 18 }, { wch: 10 }, { wch: 30 }, { wch: 70 }];
    XLSX.utils.book_append_sheet(workbook, wsHeadline, 'Headline');

    /* ── Sheet 2: Overall ─────────────────────────────────────────────
       Full showroom list with totals, per-category value columns and the
       month-labelled target columns. */
    const overallHeaders = [
        'Code', 'Name', 'Coverage', 'Active Since', 'Total ₹', 'Bills', 'Source Lines',
        'Avg Ticket ₹', 'Share %',
        'Gold ₹', 'Diamond ₹', `${CATEGORY_LABELS.pjws} ₹`, 'Others ₹', 'Unclassified ₹',
        `Sale target ₹ (${targetMonth})`, `Sale achievement % (${targetMonth})`,
        `Diamond target ₹ (${targetMonth})`, `Diamond achievement % (${targetMonth})`,
        `${CATEGORY_LABELS.pjws} target ₹ (${targetMonth})`, `${CATEGORY_LABELS.pjws} achievement % (${targetMonth})`,
        `Kitty gross new ₹ (${targetMonth})`, `Kitty target ₹ (${targetMonth})`, `Kitty achievement % (${targetMonth})`,
    ];

    const overallRows = rows.map((r) => [
        r.branch_code,
        r.branch_name,
        coverageLabel(r),
        r.active_since,
        numberOrNull(r.value),
        numberOrNull(r.bills),
        numberOrNull(r.pieces),
        numberOrNull(r.avg_ticket),
        numberOrNull(r.ratio_pct),
        catValue(r, 'gold-plain'),
        catValue(r, 'diamond-jewellery'),
        catValue(r, 'pjws'),
        catValue(r, 'others'),
        catValue(r, 'unclassified'),
        ...headCells(r, 'sale'),
        ...headCells(r, 'diamond'),
        ...headCells(r, 'antique'),
        kittyGrossNew(r),
        ...headCells(r, 'kitty'),
    ]);

    const overallAoa = [overallHeaders, ...overallRows];
    if (overallRows.length === 0) overallAoa.push(noShowrooms);

    const wsOverall = XLSX.utils.aoa_to_sheet(overallAoa);
    wsOverall['!cols'] = [
        { wch: 12 },  // Code
        { wch: 36 },  // Name
        { wch: 28 },  // Coverage
        { wch: 14 },  // Active Since
        { wch: 18 },  // Total
        { wch: 10 },  // Bills
        { wch: 10 },  // Source lines
        { wch: 16 },  // Avg Ticket
        { wch: 10 },  // Share %
        { wch: 16 },  // Gold
        { wch: 16 },  // Diamond
        { wch: 18 },  // Antique / PJWS
        { wch: 16 },  // Others
        { wch: 16 },  // Unclassified
        ...Array.from({ length: 9 }, () => ({ wch: 24 })),   // target, achievement and Kitty columns
    ];
    XLSX.utils.book_append_sheet(workbook, wsOverall, 'Overall');

    /* ── Sheet 3: By Category ─────────────────────────────────────────
       Same showroom list, but each branch contributes one row per reporting
       bucket (the four main categories and Unclassified). Lets the user
       slice by category in Excel; a showroom's five rows add up to its total. */
    const byCatHeaders = [
        'Code', 'Name', 'Coverage', 'Active Since', 'Category', 'Value ₹', 'Source Lines', 'Share of Showroom %',
    ];

    const byCatRows = [];
    for (const r of rows) {
        for (const slug of REPORT_BUCKET_SLUGS) {
            byCatRows.push([
                r.branch_code,
                r.branch_name,
                coverageLabel(r),
                r.active_since,
                CAT_LABEL[slug] || slug,
                catValue(r, slug),
                catPieces(r, slug),
                numberOrNull(bucketOf(r, slug)?.pct),
            ]);
        }
    }

    const byCatAoa = [byCatHeaders, ...byCatRows];
    if (byCatRows.length === 0) byCatAoa.push(noShowrooms);

    const wsByCat = XLSX.utils.aoa_to_sheet(byCatAoa);
    wsByCat['!cols'] = [
        { wch: 12 },  // Code
        { wch: 36 },  // Name
        { wch: 28 },  // Coverage
        { wch: 14 },  // Active Since
        { wch: 16 },  // Category
        { wch: 18 },  // Value
        { wch: 10 },  // Source lines
        { wch: 22 },  // Share of Showroom %
    ];
    XLSX.utils.book_append_sheet(workbook, wsByCat, 'By Category');

    /* ── Sheet 4: Summary ─────────────────────────────────────────────
       Totals and the basis of every figure. The report title, filters,
       timezone, generation time, access scope, sales as-of and coverage
       are on the Report info sheet (first). No personal data. */
    const actualWindow = targetDashboard?.actualWindow;
    const targetNote = targetState === 'ok'
        ? `Month ${targetMonth}: base (first) tier targets; achievement uses actuals ${actualWindow?.available ? windowLabel(actualWindow) : 'not available (month not started)'} (IST). Showroom totals (all RSOs), so they can differ from the selected range and from own-sales rows.`
        : targetState === 'unavailable'
            ? 'Not available: the target dashboard could not be read, so target, achievement and Kitty cells are blank.'
            : 'Not included in this export, so target, achievement and Kitty cells are blank.';
    const summary = XLSX.utils.aoa_to_sheet([
        ['Measure', 'Value'],
        ['Matching showrooms', data.total],
        ['Filtered total ₹', data.filteredTotal.value], ['Filtered bills', data.filteredTotal.bills],
        ['Filtered source lines', data.filteredTotal.pieces],
        ['Authorized network total ₹', data.rangeTotal.value], ['Authorized network bills', data.rangeTotal.bills],
        ['Share denominator', 'Authorized network observed sales; unaffected by showroom filter or search'],
        ['Missing values', 'Blank numeric cells mean no available figure; recorded zero remains numeric zero.'],
        ['Bill basis', 'Existing FY / branch ID / invoice key in sales.v_transactions; returns retain source identity.'],
        ['Pieces basis', 'Source line count, including return lines; not net quantity.'],
        ['Others', 'Others holds lines mapped to Others only; unmapped category records (no main category) are the fifth bucket, Unclassified ₹, and are never dropped. The five category columns add up to Total ₹.'],
        ['Target columns', targetNote],
        ['Kitty', 'Gross new Kitty value for the target month (monthly source). It is never included in Total Sales.'],
        ['Headline sheet', 'Selected-period totals, returns, category mix and same-showroom comparisons for the showrooms on the Overall sheet, read in the same snapshot.'],
    ]);
    summary['!cols'] = [{ wch: 30 }, { wch: 110 }];
    XLSX.utils.book_append_sheet(workbook, summary, 'Summary');

    /* ── Report info (first sheet) ────────────────────────────────────
       One place for what the workbook is and how it was cut (SEC-19). */
    const cover = data.coverage || {};
    appendReportInfoSheet(workbook, {
        title: 'Sales Overview — Showroom Performance',
        generatedAt,
        scopeLabel: salesScopeLabel(user),
        dateBasis: `Sale date (bill date), ${data.range.from} to ${data.range.to} inclusive. Each showroom counts `
            + `from its opening date. Target, achievement and Kitty columns use the month ${targetMonth}.`,
        asOf: [['Sales data as of', salesAsOf]],
        filters: [
            ['Showroom', normalizeReportingBranches(branchCodes)?.join(', ')
                || (branchCodes == null ? branchCode : null) || 'All authorized showrooms'],
            ['From', data.range.from],
            ['To', data.range.to],
            ['Search', q || 'None'],
            ['Sort', SHOWROOM_RANGE_SORT_LABELS[sortBy] || SHOWROOM_RANGE_SORT_LABELS.value_desc],
        ],
        coverage: [
            ['Coverage', 'Observed records only. Complete synchronization and zero-sales days are not verified.'],
            ['Showroom coverage (authorized network)', Number.isFinite(cover.showrooms)
                ? `${cover.observedShowrooms} of ${cover.eligibleShowrooms} open showrooms have sales records; `
                    + `${cover.missingShowrooms} open with no records; ${cover.registeredShowrooms} registered, not yet trading; `
                    + `${cover.notOpenShowrooms} not open in this range (${cover.showrooms} listed).`
                : null],
        ],
    });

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

/* ═══════════════════════════════════════════════════════════════════════
   SHOWROOM BILLS — the BILLS section of the Showroom detail page (owner
   decision 20-Sep, batch 10: "Add a bills section to the existing Showroom
   detail page — server-side filters, fixed 15 rows, export = view").

   One row per BILL, never per source line: sales.v_transactions is grouped
   by `unique_bill_id` (financial year / branch / invoice number), so a bill
   with six lines is ONE row carrying the whole bill. Only real sale bills
   count (OQ-14): a source row without an invoice number is not a bill and
   is excluded here, exactly as billCount() excludes it everywhere else —
   advance and booking payments belong to Payments, not to this list.

   Every filter and the sort run in SQL, never in the browser:
     - the date window, the showroom and the page's category drill scope the
       source rows (the same reportingWhere every other report uses, so the
       roster rule and the opening-date rule apply here too);
     - `q` matches a bill when ANY of its lines matches the invoice number,
       the RSO name or employee code, the vendor, the tag or the
       sub-category — evaluated as BOOL_OR inside the SAME grouped scan, so
       the row still reports the WHOLE bill and no per-row LATERAL is used;
     - `bucket` keeps the bills that contain that reporting bucket, again as
       a BOOL_OR flag, so the amount shown stays the whole bill's;
     - `sortBy` orders the bills themselves, so page 2 of "highest value" is
       the real page 2.
   Pagination is the canonical fixed 15 (PAGINATION_PAGE_SIZE); the caller
   cannot widen it.

   Nothing here carries customer identity, so there is nothing to mask: the
   row is the invoice, its date, its RSO, its category mix and its money.
   Export rights equal view rights because the export reads THIS endpoint
   (`all: true` lifts the page window to BILLS_EXPORT_MAX rows) under the
   very same guard and the very same server-side scope.

   Missing data is never zero. An amount is NULL when any source row in the
   bill has a NULL amount (strictSum), and `matchedTotals` sums every
   matching bill — not just the visible page — so the section can state what
   the filter selected without a second round trip.
   ═══════════════════════════════════════════════════════════════════════ */
/* The bill orders offered on screen, and the same orders in words for the
   export preamble. `bill_asc` sorts by invoice number, which is text. */
const BILL_SORTS = Object.freeze({
    date_desc: 'sale_date DESC, invno DESC',
    date_asc: 'sale_date ASC, invno ASC',
    value_desc: 'value DESC NULLS LAST, sale_date DESC, invno DESC',
    value_asc: 'value ASC NULLS LAST, sale_date DESC, invno DESC',
    lines_desc: 'lines DESC, value DESC NULLS LAST, invno DESC',
    bill_asc: 'invno ASC, sale_date ASC',
});
export const BILL_SORT_LABELS = Object.freeze({
    date_desc: 'Bill date, newest first', date_asc: 'Bill date, oldest first',
    value_desc: 'Bill value, high to low', value_asc: 'Bill value, low to high',
    lines_desc: 'Source lines, high to low', bill_asc: 'Invoice number, A to Z',
});
/* An export of a window this large is a report, not a page; beyond it the
   caller is told the list was cut instead of being handed a silent subset. */
export const BILLS_EXPORT_MAX = 5000;

export const branchBills = async ({
    user, code, from, to, cat = null, bucket = null,
    page = 1, q = '', sortBy = 'date_desc', all = false,
} = {}) => withReportingSnapshot(async (client) => {
    const perPage = PAGINATION_PAGE_SIZE;
    const wanted = Math.max(1, Number.parseInt(page, 10) || 1);
    const range = dateRangeBounds(from, to);
    const category = normalizeReportingCategory(cat);
    const order = BILL_SORTS[sortBy] ? sortBy : 'date_desc';
    /* The route's showroom IS the scope: one code, resolved against the
       authorized active roster, so an unauthorized or closed showroom denies
       the whole read rather than quietly returning nothing. */
    const selection = await reportingSelection(user, code, null, { client });
    const branch = selection.selected[0] || null;
    const empty = {
        range, code: String(code || '').trim().toUpperCase(), name: branch?.name ?? null,
        page: 1, perPage, total: 0, pages: 1, rows: [],
        matchedTotals: { bills: 0, value: null, lines: 0, discount: null },
        sortBy: order, query: q ? String(q).trim() : '', bucket: bucket || null, category,
        truncated: false, selection: selection.public,
    };
    if (!branch) return { ...empty, selection: selection.public };

    const where = reportingWhere(user, range.from, range.to, category, selection);
    const args = [...where.params];
    let idx = where.nextIdx;
    /* A bill matches the search when ANY of its lines does; the flag is built
       in the SAME grouped scan, so the row still carries the whole bill. */
    let matchFlag = 'TRUE';
    const term = typeof q === 'string' ? q.trim() : '';
    if (term) {
        matchFlag = `BOOL_OR(
            ss.invno ILIKE $${idx}
            OR ss.tagid ILIKE $${idx}
            OR UPPER(COALESCE(ss.rsoname, '')) ILIKE $${idx}
            OR COALESCE(ss.rso_emp_code::text, '') ILIKE $${idx}
            OR UPPER(COALESCE(ss.vendorname, '')) ILIKE $${idx}
            OR UPPER(COALESCE(ss.cat, '')) ILIKE $${idx})`;
        args.push(`%${term.toUpperCase()}%`);
        idx += 1;
    }
    /* `bucket` keeps bills that CONTAIN that reporting bucket; the amount
       stays the whole bill's, so a filtered list never shows part of a bill
       as if it were the bill. */
    const slug = REPORT_BUCKET_SLUGS.includes(bucket) ? bucket : null;
    let bucketFlag = 'TRUE';
    if (slug) {
        /* 'others' is the MAPPED others bucket only; sales with no main
           category are the separate 'unclassified' bucket (W8-06), never
           folded into Others. */
        bucketFlag = slug === 'unclassified'
            ? 'BOOL_OR(ss._main_category IS NULL)'
            : `BOOL_OR(ss._main_category = $${idx})`;
        if (slug !== 'unclassified') { args.push(slug); idx += 1; }
    }

    const billsCte = `
        WITH bill AS (
            SELECT ss.unique_bill_id                                            AS bill_id,
                   MIN(ss.sale_date)::text                                      AS sale_date,
                   MAX(ss.sale_date)::text                                      AS last_sale_date,
                   MIN(NULLIF(TRIM(ss.invno), ''))                              AS invno,
                   COUNT(*)::int                                                AS lines,
                   (${strictSum('ss.finalsalepricewithtax')})::float            AS value,
                   (${strictSum('ss.totaldiscount')})::float                    AS discount,
                   (${strictSum('ss.nw')})::float                               AS net_weight,
                   (${strictSum('ss.dmdwt')})::float                            AS dmd_carat,
                   COUNT(*) FILTER (WHERE ss.finalsalepricewithtax < 0)::int    AS return_lines,
                   COUNT(DISTINCT COALESCE(ss._main_category, 'unclassified'))::int AS categories,
                   mode() WITHIN GROUP (ORDER BY COALESCE(ss._main_category, 'unclassified')) AS main_category,
                   mode() WITHIN GROUP (ORDER BY COALESCE(NULLIF(TRIM(ss.rsoname), ''), '(UNASSIGNED)')) AS rso_name,
                   MAX(ss.rso_emp_code)                                         AS rso_emp_code,
                   COUNT(DISTINCT NULLIF(TRIM(ss.vendorname), ''))::int         AS vendors,
                   ${matchFlag}                                                 AS matches_query,
                   ${bucketFlag}                                                AS matches_bucket
              FROM sales.v_transactions ss
              ${where.sql}
               AND NULLIF(TRIM(ss.invno), '') IS NOT NULL
             GROUP BY ss.unique_bill_id
        ), matched AS (
            SELECT * FROM bill WHERE matches_query AND matches_bucket
        )`;

    /* One read for the matched summary: the count AND the sums over every
       matching bill, so the header never contradicts the page below it. */
    const summary = (await client.query(`${billsCte}
        /* No matching bill is a real zero - the filter excluded everything, and
           nothing is unknown about it. One matching bill with an unknown
           amount, on the other hand, makes the whole total unknown: a partial
           sum must never read as a confident figure. */
        SELECT COUNT(*)::int AS bills,
               (CASE WHEN COUNT(*) = 0 THEN 0
                     WHEN COUNT(*) FILTER (WHERE value IS NULL) > 0 THEN NULL ELSE SUM(value) END)::float    AS value,
               (CASE WHEN COUNT(*) = 0 THEN 0
                     WHEN COUNT(*) FILTER (WHERE discount IS NULL) > 0 THEN NULL ELSE SUM(discount) END)::float AS discount,
               COALESCE(SUM(lines), 0)::int AS lines
          FROM matched`, args)).rows[0] || {};
    const total = Number(summary.bills) || 0;
    const limit = all ? BILLS_EXPORT_MAX : perPage;
    const pages = all ? 1 : Math.max(1, Math.ceil(total / perPage));
    const current = all ? 1 : Math.min(wanted, pages);
    const offset = all ? 0 : (current - 1) * perPage;
    const rows = (await client.query(`${billsCte}
        SELECT * FROM matched ORDER BY ${BILL_SORTS[order]} LIMIT $${idx} OFFSET $${idx + 1}`,
        [...args, limit, offset])).rows;

    return {
        range,
        code: branch.code,
        name: branch.name,
        activeSince: dateOnly(branch.active_since),
        page: current,
        perPage,
        total,
        pages,
        sortBy: order,
        sortLabel: BILL_SORT_LABELS[order],
        query: term,
        bucket: slug,
        category,
        truncated: all && total > BILLS_EXPORT_MAX,
        matchedTotals: {
            bills: total,
            value: reportNumber(summary.value),
            discount: reportNumber(summary.discount),
            lines: Number(summary.lines) || 0,
        },
        rows: rows.map((row) => ({
            billId: row.bill_id,
            invno: row.invno,
            saleDate: row.sale_date,
            lastSaleDate: row.last_sale_date,
            lines: Number(row.lines),
            returnLines: Number(row.return_lines),
            value: reportNumber(row.value),
            discount: reportNumber(row.discount),
            netWeight: reportNumber(row.net_weight),
            dmdCarat: reportNumber(row.dmd_carat),
            categories: Number(row.categories),
            mainCategory: row.main_category === 'unclassified' ? null : row.main_category,
            rsoName: row.rso_name === '(UNASSIGNED)' ? null : row.rso_name,
            rsoEmpCode: row.rso_emp_code == null ? null : Number(row.rso_emp_code),
            vendors: Number(row.vendors),
        })),
        selection: selection.public,
        metadata: {
            source: 'sales.v_transactions',
            readConsistency: 'repeatable_read_request',
            billIdentity: 'fy/branch_id/invoice_no',
            billRule: 'only_real_sale_bills_oq14_blank_invoice_excluded',
            monetaryBasis: 'signed_source_line_amount',
            monetaryUnit: 'INR',
            piecesBasis: 'source_lines_including_returns',
            completeness: 'unverified',
            containsCustomerIdentity: false,
            exportRights: 'equal_to_view_rights',
        },
    };
});
