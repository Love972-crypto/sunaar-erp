import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { pool } from '../src/config/db.js';
import { clearCache } from '../src/lib/responseCache.js';
import { reportingSelection } from '../src/services/reportingScope.service.js';
import { overviewInsights, pulseInsights, daySnapshot, normalizeReportingBranches, rsoList, vendorList,
    showroomsByRange, showroomsByRangeExportXlsx, branchHeadActuals, branchDetail, rsoDetail } from '../src/services/salesInsights.service.js';
import { getDashboard } from '../src/services/targets.service.js';
import { getOverviewInsights, getPulse, getDay, getRsos, getVendors, getReportingRoster } from '../src/controllers/sales.controller.js';

const admin = { id: 900003, role: 'super_admin' };
const roster = [
    { id: 7, code: 'A', name: 'Observed', active_since: '2024-01-01' },
    { id: 8, code: 'B', name: 'Missing', active_since: '2026-01-01' },
    { id: 9, code: 'C', name: 'Registered', active_since: null },
    { id: 10, code: 'D', name: 'Future', active_since: '2027-01-01' },
    { id: 11, code: 'E', name: 'Zero', active_since: '2024-01-01' },
    { id: 12, code: 'F', name: 'Inactive', active_since: '2024-01-01', inactive: true },
    { id: 13, code: 'G', name: 'New observations', active_since: '2024-01-01' },
];
/* `extra` carries optional source columns: qty (1 sale, -1 return, 0 undirected),
   nw and dmdwt. A fact without them is a directed line with zero weight. */
const fact = (id, date, key, value, rso = 42, cat = 'gold-plain', invno = 'INV001', extra = {}) => ({ id, date, key, value, rso, cat, invno, ...extra });
const facts = [
    fact(7, '2025-03-10', '2024/7/INV001', 100), fact(7, '2025-03-10', '2024/7/INV001', 50),
    fact(7, '2025-03-11', '2024/7/INV001', -10),
    fact(7, '2026-08-10', '2026/7/INV001', 100),
    fact(7, '2026-09-10', '2026/7/INV001', 200, 43, 'diamond-jewellery'),
    fact(7, '2026-09-10', '2026/7/INV001', 50), fact(7, '2026-09-11', '2026/7/INV001', -20),
    fact(7, '2026-09-12', '2026/7/CANCEL', -40, 42, 'gold-plain', 'CANCEL'),
    fact(7, '2026-09-12', '2026/7/', 5, 42, 'gold-plain', ''),
    fact(11, '2026-09-10', '2026/11/INV001', 25), fact(11, '2026-09-10', '2026/11/INV001', -25),
    fact(13, '2026-09-10', '2026/13/INV001', 400),
    fact(8, '2025-12-31', '2025/8/INV001', 99999), fact(10, '2026-09-10', '2026/10/INV001', 99999),
    fact(12, '2026-09-10', '2026/12/INV001', 99999), fact(99, '2026-09-10', '2026/99/INV001', 99999),
];
const march = [...facts, fact(13, '2025-03-15', '2024/13/INV009', 300, 44, 'diamond-jewellery'), fact(13, '2025-03-16', '2024/13/INV010', 70, 44, 'pjws')];
const window = { from: '2026-09-01', to: '2026-09-13' };
const SYNCED_AT = '2026-09-13T18:30:00.000Z';
/* Null-strict like the SQL: one unknown line amount makes the total unknown. */
const strictTotal = (rows) => rows.some((row) => row.value == null) ? null : rows.reduce((sum, row) => sum + row.value, 0);
/* A source column read the way strictSum reads it; a fact without the column holds 0. */
const strictField = (rows, field) => rows.some((row) => (row[field] === undefined ? 0 : row[field]) == null) ? null
    : rows.reduce((sum, row) => sum + (row[field] ?? 0), 0);
const headTotal = (rows, slug) => strictTotal(rows.filter((row) => row.cat === slug));
const categoryOf = (row) => row.cat ?? 'others';   // COALESCE(_main_category, 'others')
const qtyOf = (row) => row.qty ?? (row.value != null && row.value < 0 ? -1 : 1);
const aggregate = (rows) => {
    const bills = new Set(rows.filter((row) => row.invno.trim()).map((row) => row.key)).size;
    const value = rows.length ? strictTotal(rows) : null;
    const gross = strictTotal(rows.filter((row) => qtyOf(row) > 0));
    const returned = strictTotal(rows.filter((row) => qtyOf(row) < 0));
    const unmapped = rows.filter((row) => row.cat == null);
    return { pieces: rows.length, value, bills, avg_ticket: bills && value != null ? value / bills : null,
        branches: new Set(rows.map((row) => row.id)).size, active_days: new Set(rows.map((row) => row.date)).size,
        rsos: new Set(rows.map((row) => row.rso)).size, qty: rows.length, tax: 0, discount: 0,
        net_weight_g: strictField(rows, 'nw'), dmd_carat: strictField(rows, 'dmdwt'), new_cust_rows: 0, existing_cust_rows: 0,
        unclassified_value: strictTotal(unmapped), unclassified_pieces: unmapped.length,
        classified_value: strictTotal(rows.filter((row) => row.cat != null)), classified_pieces: rows.filter((row) => row.cat != null).length,
        classified_net_weight_g: strictField(rows.filter((row) => row.cat != null), 'nw'), classified_dmd_carat: strictField(rows.filter((row) => row.cat != null), 'dmdwt'),
        unclassified_net_weight_g: strictField(unmapped, 'nw'), unclassified_dmd_carat: strictField(unmapped, 'dmdwt'),
        gross_sale_value: gross, return_value: returned, return_lines: rows.filter((row) => qtyOf(row) < 0).length,
        undirected_lines: rows.filter((row) => qtyOf(row) === 0).length,
        return_ratio_pct: gross > 0 && returned != null ? Number((Math.abs(returned) * 100 / gross).toFixed(1)) : null };
};
/* Mock columns handed back only when the SQL selects them by alias (see answer()). */
const SELECTED_ONLY = Object.freeze(['unclassified_value', 'unclassified_pieces', 'classified_value', 'classified_pieces',
    'classified_net_weight_g', 'classified_dmd_carat', 'unclassified_net_weight_g', 'unclassified_dmd_carat', 'net_weight_g', 'dmd_carat']);
const grouped = (rows, key) => [...Map.groupBy(rows, key)].map(([value, members]) => ({ value, members }));
/* GROUPING SETS ((), (_branch_id)) over monthly source rows, strict like the SQL. */
const sourceGroups = (members, measures) => {
    const one = (group, all) => ({ branch_id: all ? null : group[0].branch, all_branches: all ? 1 : 0, source_rows: group.length,
        ...Object.fromEntries(Object.entries(measures).map(([alias, column]) => [alias,
            !group.length || group.some((row) => row[column] == null) ? null : group.reduce((sum, row) => sum + row[column], 0)])),
        synced_at: group.length ? new Date(Math.max(...group.map((row) => Date.parse(row.synced_at)))) : null });
    return [one(members, true), ...[...Map.groupBy(members, (row) => row.branch).values()].map((group) => one(group, false))];
};
const response = () => ({ statusCode: 200, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } });

// Independent synthetic relational fixtures plus emitted SQL-contract checks for
// every reporting statement shape (fact scans, GROUPING SETS trends over every
// calendar slot, the showroom roster CTE, shared head actuals, per-showroom
// freshness, Kitty and collection summaries) and the snapshot connection. No
// PostgreSQL query execution, source refresh or DB writes: the actual PostgreSQL
// reconciliation is in targetDashboardIntegrity.test.js.
async function fixture(run, { data = facts, branches = roster, failOn = null, syncs = [], kitty = [], collections = [] } = {}) {
    const savedQuery = pool.query, savedConnect = pool.connect, calls = [], events = [];
    const opened = (row) => {
        const branch = branches.find((candidate) => candidate.id === row.id && !candidate.inactive);
        return Boolean(branch?.active_since && row.date >= branch.active_since);
    };
    /* sales.branch_day_sync: the latest load of one showroom's dates in the window, from its opening date. */
    const lastSync = (branch, from, to) => {
        const times = syncs.filter((sync) => sync.code === branch.code && sync.date >= from && sync.date <= to
            && branch.active_since && sync.date >= branch.active_since).map((sync) => Date.parse(sync.at));
        return times.length ? new Date(Math.max(...times)) : null;
    };
    const showroomRows = (sql, params) => {
        assert.match(sql, /b\.is_active = TRUE/);
        assert.match(sql, /b\.active_since IS NOT NULL AND ss\.sale_date >= b\.active_since/);
        assert.match(sql, /COUNT\(ss\.tagid\) FILTER \(WHERE ss\.finalsalepricewithtax IS NULL\) > 0 THEN NULL/);
        const listed = branches.filter((branch) => !branch.inactive && (params[2] == null || params[2].includes(branch.id)));
        let lines = data.filter((row) => opened(row) && row.date >= params[0] && row.date <= params[1]);
        for (const match of sql.matchAll(/ss\._branch_id = ANY\(\$(\d+)::int\[\]\)/g)) lines = lines.filter((row) => params[Number(match[1]) - 1].includes(row.id));
        const employee = sql.match(/\)::int = \$(\d+)::int/);
        if (employee) lines = lines.filter((row) => row.rso === params[Number(employee[1]) - 1]);
        if (/AND 1=0/.test(sql)) lines = [];
        let perBranch = listed.map((branch) => {
            const present = lines.filter((row) => row.id === branch.id);
            const coverage = present.length > 0;
            const value = coverage ? strictTotal(present) : null;
            const bills = coverage ? new Set(present.filter((row) => row.invno.trim()).map((row) => row.key)).size : null;
            return { _branch_id: branch.id, branch_code: branch.code, branch_name: branch.name, active_since: branch.active_since, coverage,
                coverage_state: branch.active_since == null ? 'registered' : branch.active_since > params[1] ? 'not_open' : coverage ? 'data_present' : 'missing',
                value, bills, pieces: coverage ? present.length : null, avg_ticket: coverage && value != null && bills ? value / bills : null };
        });
        const many = sql.match(/WHERE _branch_id = ANY\(\$(\d+)::int\[\]\)/);
        if (many) perBranch = perBranch.filter((row) => params[Number(many[1]) - 1].includes(row._branch_id));
        const one = sql.match(/WHERE _branch_id = \$(\d+)(?!\d)/);
        if (one) perBranch = perBranch.filter((row) => row._branch_id === params[Number(one[1]) - 1]);
        const search = sql.match(/UPPER\(branch_code\) LIKE UPPER\(\$(\d+)\)/);
        if (search) {
            const q = params[Number(search[1]) - 1].replace(/%/g, '').toUpperCase();
            perBranch = perBranch.filter((row) => `${row.branch_code} ${row.branch_name}`.toUpperCase().includes(q));
        }
        if (/WHERE 1=0/.test(sql)) perBranch = [];
        if (/SELECT \* FROM per_branch/.test(sql)) {
            perBranch.sort((a, b) => (a.value == null) - (b.value == null) || (b.value ?? 0) - (a.value ?? 0) || a.branch_code.localeCompare(b.branch_code));
            return { rows: perBranch.slice(params.at(-1), params.at(-1) + params.at(-2)) };
        }
        const observed = perBranch.filter((row) => row.coverage);
        const sum = (key) => observed.length ? observed.reduce((total, row) => total + row[key], 0) : null;
        return { rows: [{ total: perBranch.length, total_value: observed.some((row) => row.value == null) ? null : sum('value'),
            total_bills: sum('bills'), total_pieces: sum('pieces'), observed_showrooms: observed.length,
            eligible_showrooms: perBranch.filter((row) => ['data_present', 'missing'].includes(row.coverage_state)).length,
            missing_showrooms: perBranch.filter((row) => row.coverage_state === 'missing').length,
            registered_showrooms: perBranch.filter((row) => row.coverage_state === 'registered').length,
            not_open_showrooms: perBranch.filter((row) => row.coverage_state === 'not_open').length }] };
    };
    const showroomCategories = (sql, params) => {
        assert.match(sql, /b\.is_active = TRUE/);
        assert.match(sql, /ss\._main_category IS NULL/, 'Others discloses its unclassified lines');
        let lines = data.filter((row) => opened(row) && row.date >= params[0] && row.date <= params[1]);
        for (const match of sql.matchAll(/ss\._branch_id = ANY\(\$(\d+)::int\[\]\)/g)) lines = lines.filter((row) => params[Number(match[1]) - 1].includes(row.id));
        const employee = sql.match(/\)::int = \$(\d+)::int/);
        if (employee) lines = lines.filter((row) => row.rso === params[Number(employee[1]) - 1]);
        return { rows: grouped(lines, (row) => `${row.id}|${categoryOf(row)}`).map(({ members }) => {
            const unmapped = members.filter((row) => row.cat == null);
            const mapped = members.filter((row) => row.cat != null);
            return { _branch_id: members[0].id, slug: categoryOf(members[0]), value: strictTotal(members), pieces: members.length,
                unclassified_value: strictTotal(unmapped), unclassified_pieces: unmapped.length,
                classified_value: strictTotal(mapped), classified_pieces: mapped.length };
        }) };
    };
    const respond = async (sql, params = [], snapshot = false) => {
        calls.push({ sql, params, snapshot });
        if (failOn && failOn.test(sql)) throw Object.assign(new Error('synthetic read failure'), { code: 'XX000' });
        if (/SELECT id, code, name, active_since/.test(sql)) {
            assert.match(sql, /FROM core\.v_active_branches/);
            assert.match(sql, /is_active = TRUE/);   // ROSTER: the production view has no is_active filter of its own
            return { rows: branches.filter((branch) => !branch.inactive && (params[0] == null || params[0].includes(branch.id))) };
        }
        if (/FROM sales\.sync_log/.test(sql)) return { rows: [{ last_sync_at: SYNCED_AT }] };
        if (/SELECT id FROM core\.branches/.test(sql)) {
            assert.match(sql, /is_active = TRUE/);
            const branch = branches.find((candidate) => !candidate.inactive && candidate.code === String(params[0]).toUpperCase());
            return { rows: branch ? [{ id: branch.id }] : [] };
        }
        if (/WITH roster AS MATERIALIZED/.test(sql)) return showroomRows(sql, params);
        if (/AS slug/.test(sql)) return showroomCategories(sql, params);
        if (/to_regclass/.test(sql)) return { rows: [{ kitty: true, collection: true }] };
        if (/FROM kitty\.monthly_performance/.test(sql)) {
            if (!/GROUPING SETS/.test(sql)) return { rows: kitty.filter((row) => row.month === params[0])
                .map((row) => ({ rso_key: row.rso_key, _branch_id: row.branch, v: row.new_value_total })) };
            assert.match(sql, /CASE WHEN COUNT\(\*\) FILTER \(WHERE new_value_total IS NULL\) > 0 THEN NULL ELSE SUM\(new_value_total\) END/);
            const rows = sourceGroups(kitty.filter((row) => row.month === params[0] && params[1].includes(row.branch)), {
                gross_new_value: 'new_value_total', new_accounts: 'new_acc_total', pre_matured_value: 'pre_value_total',
                pre_matured_accounts: 'pre_acc_total', net_value: 'net_value_total', net_accounts: 'net_acc_total' });
            if (/unattributed_rows/.test(sql)) rows[0].unattributed_rows = kitty.filter((row) => row.month === params[0] && row.branch == null).length;
            return { rows };
        }
        if (/FROM collections\.daily_performance/.test(sql)) {
            if (!/GROUPING SETS/.test(sql)) return { rows: [] };
            return { rows: sourceGroups(collections.filter((row) => row.month === params[0] && params[1].includes(row.branch)),
                { collection_value: 'collection_value' }) };
        }
        if (/FROM targets\.|FROM sales\.transactions\b/.test(sql)) return { rows: [] };
        if (/SELECT reporting_expected\.id/.test(sql) && !/sales\.v_transactions/.test(sql)) {
            assert.match(sql, /FROM core\.v_active_branches reporting_expected/);
            assert.match(sql, /reporting_expected\.is_active = TRUE/);   // ROSTER: explicit, the production view has no filter
            assert.match(sql, /FROM sales\.branch_day_sync/);
            return { rows: branches.filter((branch) => !branch.inactive && params[2].includes(branch.id))
                .map((branch) => ({ id: branch.id, last_sync_at: lastSync(branch, params[0], params[1]) })) };
        }
        assert.match(sql, /FROM sales\.v_transactions/);
        assert.match(sql, /reporting_branch\.active_since IS NOT NULL AND sale_date >= reporting_branch\.active_since/);
        assert.match(sql, /reporting_branch\.is_active = TRUE/);
        if (/AS bills|AS avg_ticket/.test(sql)) {
            /* Canonical FY/branch bills with blank invoices left out: the CASE form
               (overview, pulse, day) or the FILTER form (showroom and RSO drills). */
            assert.match(sql, /THEN (?:ss\.)?unique_bill_id END|COUNT\(DISTINCT unique_bill_id\) FILTER \(WHERE NULLIF\(TRIM\(invno\),''\) IS NOT NULL\)/);
            assert.doesNotMatch(sql, /COUNT\(DISTINCT (?:ss\.)?invno\)/);
        }
        if (/AS value|AS sale_total/.test(sql)) assert.match(sql, /FILTER \(WHERE (?:\(.*?\) AND )?(?:ss\.)?finalsalepricewithtax IS NULL\)\s*>\s*0 THEN NULL/);
        let from = params[0];
        if (/INTERVAL '12 months'/.test(sql)) from = `${Number(from.slice(0, 4)) - 1}${from.slice(4, 7)}-01`;
        let rows = data.filter((row) => opened(row) && row.date >= from && row.date <= params[1]);
        for (const match of sql.matchAll(/_branch_id = ANY\(\$(\d+)::int\[\]\)/g)) rows = rows.filter((row) => params[Number(match[1]) - 1].includes(row.id));
        const employee = sql.match(/\)::int = \$(\d+)::int/);
        if (employee) rows = rows.filter((row) => row.rso === params[Number(employee[1]) - 1]);
        const cat = sql.match(/sale_date <= \$2 AND _main_category = \$(\d+)/);
        if (cat) rows = rows.filter((row) => row.cat === params[Number(cat[1]) - 1]);
        if (/1=0/.test(sql)) rows = [];
        if (/SELECT reporting_expected\.id/.test(sql)) {
            assert.match(sql, /reporting_expected\.is_active = TRUE/);
            assert.match(sql, /reporting_expected\.id = ANY\(\$\d+::int\[\]\)/);
            return { rows: branches.filter((branch) => !branch.inactive && params.at(-1).includes(branch.id)).map((branch) => ({
                id: branch.id, observed: rows.some((row) => row.id === branch.id),
                last_sync_at: /FROM sales\.branch_day_sync/.test(sql) ? lastSync(branch, params[0], params[1]) : null })) };
        }
        if (/AS sale_total/.test(sql)) {
            assert.match(sql, /AS sale_total_exact/);
            assert.match(sql, /COALESCE\(_main_category, 'others'\) = 'others'/);
            const [diamondSlug, antiqueSlug] = params.slice(-2);
            return { rows: grouped(rows, (row) => row.id).map(({ value: id, members }) => {
                const total = strictTotal(members);
                const bucket = (slug) => strictTotal(members.filter((row) => categoryOf(row) === slug));
                const unmapped = members.filter((row) => row.cat == null);
                return { branch_id: id, pieces: members.length, sale_total: total, sale_total_exact: total == null ? null : String(total),
                    diamond: headTotal(members, diamondSlug), antique: headTotal(members, antiqueSlug),
                    category_gold_plain: bucket('gold-plain'), category_diamond: bucket('diamond-jewellery'),
                    category_pjws: bucket('pjws'), category_others: bucket('others'),
                    unclassified_value: strictTotal(unmapped), unclassified_pieces: unmapped.length };
            }) };
        }
        if (/AS total/.test(sql)) return { rows: [{ total: new Set(rows.map((row) => /vendorname/.test(sql) ? row.id : row.rso)).size }] };
        if (/AS grand/.test(sql)) return { rows: [{ grand: aggregate(rows).value }] };
        if (/AS group_key/.test(sql)) return { rows: grouped(rows, (row) => /vendorname/.test(sql) ? `Vendor ${row.id}` : `E:${row.rso}`)
            .map(({ value: group_key, members }) => ({ ...aggregate(members), group_key, name: `Fixture-${members[0].rso}` })) };
        if (/AS branch_id/.test(sql)) return { rows: grouped(rows, (row) => row.id).map(({ value: id, members }) => ({ ...aggregate(members), branch_id: id, ...branches.find((branch) => branch.id === id) })) };
        const dateField = /AS month/.test(sql) ? 'month' : /AS date/.test(sql) ? 'date' : null;
        /* The showroom and RSO drills (scopedSalesDetail) read their 13-month
           context as plain GROUP BY month [, cat] scans and rebuild every calendar
           slot in JS, so only that exact shape skips the GROUPING SETS contract. */
        if (dateField === 'month' && /TO_CHAR\(sale_date,'YYYY-MM'\) AS month/.test(sql) && !/GROUPING SETS/.test(sql)) {
            const byCat = /AS cat\b/.test(sql);
            return { rows: grouped(rows, (row) => (byCat ? `${row.date.slice(0, 7)}|${categoryOf(row)}` : row.date.slice(0, 7)))
                .map(({ value, members }) => ({ ...aggregate(members), month: value.split('|')[0], ...(byCat ? { cat: value.split('|')[1] } : {}) })) };
        }
        if (dateField) {
            const slotLength = dateField === 'month' ? 7 : 10;
            const period = (row) => row.date.slice(0, slotLength);
            assert.match(sql, /GROUP BY GROUPING SETS/, 'Each trend series is one scan');
            assert.match(sql, /generate_series/, 'Every calendar slot of the window is present');
            const traded = [
                ...grouped(rows, period).map(({ value, members }) => ({ ...aggregate(members), [dateField]: value, cat: null, all_cats: 1 })),
                ...grouped(rows, (row) => `${period(row)}|${categoryOf(row)}`).map(({ value, members }) => ({ ...aggregate(members),
                    [dateField]: value.split('|')[0], cat: value.split('|')[1], all_cats: 0 })),
            ];
            const tradedSlots = new Set(traded.filter((row) => row.all_cats === 1).map((row) => row[dateField]));
            const gaps = [];
            const cursor = new Date(`${dateField === 'month' ? `${from.slice(0, 7)}-01` : from}T00:00:00Z`);
            while (cursor.toISOString().slice(0, 10) <= params[1]) {
                const slot = cursor.toISOString().slice(0, slotLength);
                if (!tradedSlots.has(slot)) gaps.push({ [dateField]: slot, cat: null, all_cats: 1, pieces: null, bills: null, value: null, avg_ticket: null });
                if (dateField === 'month') cursor.setUTCMonth(cursor.getUTCMonth() + 1); else cursor.setUTCDate(cursor.getUTCDate() + 1);
            }
            return { rows: [...traded, ...gaps] };
        }
        if (/AS cat/.test(sql)) return { rows: grouped(rows, categoryOf).map(({ value: cat, members }) => ({ ...aggregate(members), cat })) };
        if (/AS name/.test(sql)) return { rows: grouped(rows, (row) => row.rso).map(({ value: name, members }) => ({ ...aggregate(members), name: `RSO-${name}` })) };
        return { rows: [aggregate(rows)] };
    };
    /* PostgreSQL returns only the columns a statement selects. The mock rows
       above carry every weight and bucket column, so without this a scan that
       forgot weightColumns(), unclassifiedColumns() or bucketColumns() would
       still pass here while production read null (the U154 review). */
    const answer = async (sql, params = [], snapshot = false) => {
        if(sql.includes("to_regclass('integrations.sync_jobs')"))return {rows:[{jobs:false}]};
        const result = await respond(sql, params, snapshot);
        const unselected = SELECTED_ONLY.filter((alias) => !new RegExp(`\\bAS ${alias}\\b`).test(sql));
        if (!unselected.length || !Array.isArray(result?.rows)) return result;
        return { ...result, rows: result.rows.map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => !unselected.includes(key)))) };
    };
    pool.query = (sql, params) => answer(sql, params, false);
    pool.connect = async () => {
        events.push('CONNECT');
        return {
            query: async (sql, params = []) => {
                if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) { events.push(sql); return { rows: [] }; }
                return answer(sql, params, true);
            },
            release: () => { events.push('RELEASE'); },
        };
    };
    try { return await run(calls, events); } finally { pool.query = savedQuery; pool.connect = savedConnect; }
}

test('branch selection is normalized, stable and rejects malformed objects', () => {
    assert.deepEqual(normalizeReportingBranches([' b, A ', 'A']), ['A', 'B']);
    assert.equal(normalizeReportingBranches([]), null);
    assert.throws(() => normalizeReportingBranches({ code: 'A' }), { status: 400 });
});

test('overview counts canonical FY/branch bills, retains roster and removes top-50 omission', async () => fixture(async (calls) => {
    const value = await overviewInsights({ user: admin, from: '2025-03-01', to: window.to });
    assert.equal(value.totals.value, 835);
    assert.equal(value.totals.bills, 5); // multiline/return one bill, reused FY and branch distinct, blank excluded
    assert.equal(value.totals.avgTicket, 167);
    assert.equal(value.branches.length, 6);
    assert.equal(value.branches.find((row) => row.code === 'B').value, null);
    assert.equal(value.branches.find((row) => row.code === 'C').coverage_state, 'registered');
    assert.equal(value.branches.find((row) => row.code === 'D').coverage_state, 'not_open');
    assert.equal(value.branches.find((row) => row.code === 'E').value, 0);
    assert.equal(value.coverage.completeness, 'unverified');
    assert.equal(value.dailyTrend.reduce((sum, row) => sum + (row.value ?? 0), 0), value.totals.value);
    assert.equal(value.trend.reduce((sum, row) => sum + (row.value ?? 0), 0), value.totals.value);
    assert.deepEqual(value.dailyTrend.map((row) => row.date), [...value.dailyTrend.map((row) => row.date)].sort().reverse(), 'Newest first');
    const tenth = value.dailyTrend.find((row) => row.date === '2026-09-10');
    assert.equal(tenth.byCategory.find((row) => row.slug === 'diamond-jewellery').value, 200);
    assert.equal(tenth.byCategory.reduce((sum, row) => sum + row.value, 0), tenth.value);
    assert.equal(value.metadata.readConsistency, 'repeatable_read_request');
    assert.ok(calls.every(({ sql }) => !/LIMIT 50/.test(sql)));
}));

test('multi-branch day and overview agree, with own-RSO scope preserved', async () => fixture(async () => {
    const args = { user: admin, branchCodes: ['G', 'A'], from: '2026-09-10', to: '2026-09-10' };
    const overview = await overviewInsights(args);
    const day = await daySnapshot({ ...args, date: args.from });
    assert.equal(overview.totals.value, 650); assert.equal(day.totals.value, 650);
    assert.equal(day.totals.bills, 2); assert.equal(day.totals.avgTicket, 325);
    assert.deepEqual(day.selection.branchCodes, ['A', 'G']);
    assert.equal(overview.branches.length, 6, 'Picker retains full authorized roster');
    assert.equal(overview.branches.find((row) => row.code === 'B').selected, false);
    const rso = await daySnapshot({ date: args.from, branchCode: 'A', user: { role: 'user', branch_ids: [7], emp_code: 'EMP-42' } });
    assert.equal(rso.totals.value, 50); assert.equal(rso.coverage.showrooms, 1);
}));

test('unknown or partly unauthorized selection denies the entire selection', async () => fixture(async () => {
    for (const branchCodes of [['A', 'MISSING'], ['A', 'G']]) {
        const value = await pulseInsights({ user: { role: 'manager', branch_ids: [7] }, ...window, branchCodes });
        assert.equal(value.selection.valid, false);
        assert.equal(value.thisMtd.totals.value, null);
        assert.equal(value.comparable.mom.growth.value, null);
        assert.equal(value.thisMtd.coverage.showrooms, 0);
        assert.equal(value.freshness.lastSyncAt, null);
    }
    const missingUser = await daySnapshot({ date: '2026-09-10' });
    assert.equal(missingUser.totals.value, null);
}));

test('observed signed zero, cancellation-only and missing source remain distinct', async () => fixture(async () => {
    const zero = await daySnapshot({ user: admin, date: '2026-09-10', branchCode: 'E' });
    assert.equal(zero.totals.value, 0); assert.equal(zero.totals.bills, 1); assert.equal(zero.totals.avgTicket, 0);
    assert.equal(zero.coverage.observedShowrooms, 1);
    assert.ok(zero.byCategory.every((category) => category.pct === null), 'Net-zero denominator has no meaningful category share');
    const cancellation = await daySnapshot({ user: admin, date: '2026-09-12', branchCode: 'A' });
    assert.equal(cancellation.totals.value, -35); assert.equal(cancellation.totals.bills, 1);
    assert.equal(cancellation.totals.avgTicket, -35);
    assert.ok(cancellation.byCategory.every((category) => category.pct === null), 'Negative denominator has no meaningful category share');
    const missing = await daySnapshot({ user: admin, date: '2026-09-10', branchCode: 'B' });
    assert.equal(missing.totals.value, null); assert.equal(missing.totals.pieces, null);
    assert.ok(missing.byCategory.every((category) => category.value === null));
    assert.ok(missing.byCategory.every((category) => category.net_weight_g === null && category.dmd_carat === null), 'No weight is invented for a missing showroom');
}));

test('pulse computes same observed branches and null empty/zero bases without false new-showroom diagnosis', async () => fixture(async () => {
    const value = await pulseInsights({ user: admin, ...window });
    assert.equal(value.thisMtd.totals.value, 595); assert.equal(value.thisMtd.totals.bills, 4);
    assert.equal(value.comparable.mom.branchCount, 1);
    assert.equal(value.comparable.mom.thisMtd.value, 195);
    assert.equal(value.comparable.mom.thisMtd.avgTicket, 97.5);
    assert.equal(value.comparable.mom.growth.value, 95);
    assert.equal(value.comparable.mom.completeness, 'unverified');
    assert.deepEqual(value.comparable.mom.window,
        { from: '2026-08-01', to: '2026-08-13', available: true, reason: null, elapsedDays: 13, comparisonDays: 13 });
    assert.equal(value.comparable.yoy.basis, 'no-common-observations');
    assert.equal(value.comparable.yoy.growth.value, null);
    assert.equal(value.growth.yoyBasis, 'no-observations');
    const empty = await pulseInsights({ user: admin, ...window, branchCode: 'B' });
    assert.equal(empty.growth.mom.value, null);
    assert.equal(empty.comparable.mom.growth.value, null);
}));

/* Like for like: a showroom opened inside the comparison window (N18 opened
   15-Aug-2026) is left out of that pair and named, and a ₹0 or net-negative
   base gives no percentage. */
const openedMidAugust = [
    { id: 7, code: 'A', name: 'Observed', active_since: '2024-01-01' },
    { id: 14, code: 'N', name: 'Opened mid-August', active_since: '2026-08-05' },
];
test('a showroom opened inside the comparison window is not comparable and is named', async () => fixture(async () => {
    const both = await pulseInsights({ user: admin, ...window });
    assert.equal(both.thisMtd.totals.value, 500, 'the selected period still counts every showroom');
    assert.equal(both.comparable.mom.branchCount, 1);
    assert.equal(both.comparable.mom.thisMtd.value, 200);
    assert.equal(both.comparable.mom.lmMtd.value, 100);
    assert.equal(both.comparable.mom.growth.value, 100);
    assert.deepEqual(both.comparable.mom.openedLater, [{ code: 'N', activeSince: '2026-08-05' }]);
    assert.deepEqual(both.comparable.yoy.openedLater, [{ code: 'N', activeSince: '2026-08-05' }]);
    const alone = await pulseInsights({ user: admin, ...window, branchCodes: ['N'] });
    assert.equal(alone.comparable.mom.basis, 'no-common-observations');
    assert.equal(alone.comparable.mom.branchCount, 0);
    assert.equal(alone.comparable.mom.lmMtd.value, null, 'no base is shown for a showroom that was not trading throughout');
    assert.equal(alone.comparable.mom.growth.value, null);
}, { branches: openedMidAugust, data: [
    fact(7, '2026-08-10', '2026/7/INV001', 100), fact(7, '2026-09-10', '2026/7/INV002', 200),
    fact(14, '2026-08-10', '2026/14/INV001', 50), fact(14, '2026-09-10', '2026/14/INV002', 300),
] }));

test('a zero or net-negative comparison base gives no percentage', async () => {
    for (const base of [[100, -100], [50, -100]]) {
        await fixture(async () => {
            const value = await pulseInsights({ user: admin, ...window, branchCodes: ['A'] });
            assert.equal(value.comparable.mom.branchCount, 1);
            assert.equal(value.comparable.mom.lmMtd.value, base[0] + base[1]);
            assert.equal(value.comparable.mom.growth.value, null, `base ${base[0] + base[1]} has no % change`);
            assert.equal(value.growth.mom.value, null);
        }, { branches: openedMidAugust, data: [
            fact(7, '2026-08-10', '2026/7/INV001', base[0]), fact(7, '2026-08-11', '2026/7/INV001', base[1]),
            fact(7, '2026-09-10', '2026/7/INV002', 200),
        ] });
    }
});

test('observed records with unavailable amounts remain null instead of synthetic zero', async () => fixture(async () => {
    for (const load of [overviewInsights, daySnapshot]) {
        const value = await load({ user: admin, from: '2026-09-10', to: '2026-09-10', date: '2026-09-10', branchCode: 'A' });
        assert.equal(value.totals.value, null);
        const category = (value.categories || value.byCategory).find((row) => row.slug === 'gold-plain');
        assert.equal(category.value, null);
        assert.equal(value.coverage.observedShowrooms, 1);
    }
}, { data: [fact(7, '2026-09-10', '2026/7/INV001', null)] }));

/* DASH-08: one unknown line amount at showroom A. Every surface reports A as
   unknown, keeps the other showrooms numeric, and a network total that includes
   A is unknown too — never a smaller confident sum. */
test('one unknown amount makes that showroom unknown on overview, showroom rows, pulse, day and head actuals, and only that showroom', async () => fixture(async () => {
    const overview = await overviewInsights({ user: admin, ...window });
    const branch = (code) => overview.branches.find((row) => row.code === code);
    assert.equal(overview.totals.value, null);
    assert.equal(branch('A').value, null); assert.equal(branch('A').avgTicket, null);
    assert.equal(branch('G').value, 400); assert.equal(branch('E').value, 0);
    assert.equal(overview.categories.find((row) => row.slug === 'gold-plain').value, null);
    assert.equal(overview.categories.find((row) => row.slug === 'diamond').value, 200);
    const tenth = overview.dailyTrend.find((row) => row.date === '2026-09-10');
    assert.equal(tenth.value, null); assert.equal(tenth.avgTicket, null);
    assert.equal(tenth.byCategory.find((row) => row.slug === 'gold-plain').value, null);
    assert.equal(tenth.byCategory.find((row) => row.slug === 'diamond-jewellery').value, 200);
    assert.ok(tenth.byCategory.every((row) => row.pct === null), 'No share of an unknown day total');
    assert.equal(overview.dailyTrend.find((row) => row.date === '2026-09-11').value, -20);
    assert.equal(overview.trend.find((row) => row.month === '2026-09').value, null);

    const showrooms = await showroomsByRange({ user: admin, ...window });
    const row = (code) => showrooms.rows.find((item) => item.branch_code === code);
    assert.equal(row('A').coverage, true); assert.equal(row('A').value, null);
    assert.equal(row('A').avg_ticket, null); assert.equal(row('A').ratio_pct, null);
    assert.equal(row('A').by_category.find((item) => item.slug === 'gold-plain').value, null);
    assert.equal(row('A').by_category.find((item) => item.slug === 'diamond-jewellery').value, 200);
    assert.equal(row('G').value, 400); assert.equal(row('E').value, 0);
    assert.equal(showrooms.rangeTotal.value, null, 'A network total including an unknown showroom is unknown');
    assert.equal((await showroomsByRange({ user: admin, ...window, branchCodes: ['G', 'E'] })).filteredTotal.value, 400);

    assert.equal((await pulseInsights({ user: admin, ...window, branchCodes: ['A'] })).thisMtd.totals.value, null);
    assert.equal((await pulseInsights({ user: admin, ...window, branchCodes: ['G'] })).thisMtd.totals.value, 400);
    assert.equal((await daySnapshot({ user: admin, date: '2026-09-10', branchCode: 'A' })).totals.value, null);
    assert.equal((await daySnapshot({ user: admin, date: '2026-09-10', branchCode: 'G' })).totals.value, 400);

    const heads = await branchHeadActuals({ user: admin, ...window, selection: await reportingSelection(admin, null, null), client: pool });
    const noUnclassified = { value: 0, pieces: 0 };
    assert.deepEqual(heads.get(7), { total: null, diamond: 200, antique: 0, pieces: 6, totalExact: null,
        categories: { gold_plain: null, diamond: 200, pjws: 0, others: 0 }, unclassified: noUnclassified });
    assert.deepEqual(heads.get(13), { total: 400, diamond: 0, antique: 0, pieces: 1, totalExact: '400',
        categories: { gold_plain: 400, diamond: 0, pjws: 0, others: 0 }, unclassified: noUnclassified });
    assert.deepEqual(heads.get(11), { total: 0, diamond: 0, antique: 0, pieces: 2, totalExact: '0',
        categories: { gold_plain: 0, diamond: 0, pjws: 0, others: 0 }, unclassified: noUnclassified });
    assert.equal(heads.has(8), false, 'A showroom without observed lines has no actuals, not zero');
}, { data: [...facts, fact(7, '2026-09-10', '2026/7/INV002', null)] }));

/* DASH-06: comparison windows never overlap the selection. */
test('a range as long as its comparison shift has no last-month delta; month to date compares the same elapsed days', async () => fixture(async (calls) => {
    clearCache();
    const fy = await pulseInsights({ user: admin, from: '2026-04-01', to: '2026-09-13' });
    assert.deepEqual(fy.lmMtd.window, { from: null, to: null, available: false, reason: 'range_overlaps_comparison' });
    assert.equal(fy.lmMtd.coverage.completeness, 'unavailable');
    assert.equal(fy.growth.mom.value, null); assert.equal(fy.growth.momBasis, 'comparison-unavailable');
    assert.ok(fy.growth.mom.byCategory.every((category) => category.pct === null));
    assert.equal(fy.comparable.mom.basis, 'comparison-unavailable');
    assert.equal(fy.comparable.mom.growth.value, null);
    assert.deepEqual(fy.comparable.mom.window,
        { from: null, to: null, available: false, reason: 'range_overlaps_comparison', elapsedDays: 166, comparisonDays: null });
    assert.ok(calls.every(({ params }) => params[0] !== '2026-03-01'), 'The overlapping window is never queried');
    assert.deepEqual(fy.lyMtd.window, { from: '2025-04-01', to: '2025-09-13' });
    assert.notEqual(fy.growth.yoyBasis, 'comparison-unavailable');

    const mtd = await pulseInsights({ user: admin, from: '2026-09-01', to: '2026-09-14' });
    assert.deepEqual(mtd.lmMtd.window, { from: '2026-08-01', to: '2026-08-14' });
    assert.deepEqual(mtd.comparable.mom.window,
        { from: '2026-08-01', to: '2026-08-14', available: true, reason: null, elapsedDays: 14, comparisonDays: 14 });

    const res = response();
    await getPulse({ user: admin, query: { from: '2026-04-01', to: '2026-09-13' } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.growth.mom.value, null);
    assert.equal(res.body.comparable.mom.basis, 'comparison-unavailable');
}));

/* DASH-09: every statement of a report reads one REPEATABLE READ snapshot. */
test('overview, pulse, day and showroom rows each read one repeatable-read snapshot and release it', async () => fixture(async (calls, events) => {
    const reports = [
        () => overviewInsights({ user: admin, ...window }),
        () => pulseInsights({ user: admin, ...window }),
        () => daySnapshot({ user: admin, date: '2026-09-10' }),
        () => showroomsByRange({ user: admin, ...window, branchCodes: ['G', 'A'] }),
        () => showroomsByRange({ user: admin, ...window, branchCode: 'A' }),
        () => showroomsByRangeExportXlsx({ user: admin, ...window, branchCodes: ['G', 'A'] }),
    ];
    for (const load of reports) {
        calls.length = 0; events.length = 0;
        const report = await load();
        assert.deepEqual(events, ['CONNECT', 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', 'COMMIT', 'RELEASE']);
        assert.ok(calls.length > 1, 'Several statements were read');
        assert.ok(calls.every((call) => call.snapshot), 'Roster, selection and facts all ran on the snapshot client');
        if (report.metadata) assert.equal(report.metadata.readConsistency, 'repeatable_read_request');
    }
}));

test('a failed statement rolls the snapshot back, releases the connection and fails the report', async () => fixture(async (calls, events) => {
    await assert.rejects(overviewInsights({ user: admin, ...window }), /synthetic read failure/);
    assert.deepEqual(events, ['CONNECT', 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', 'ROLLBACK', 'RELEASE']);
}, { failOn: /AS net_weight_g/ }));

/* DASH-03: one reader, one window, one number. */
test('a showroom target sale actual equals its showroom row, its pulse total and the export for the same window', async () => {
    const month = { from: '2025-03-01', to: '2025-03-31' };
    await fixture(async () => {
        const dashboard = await getDashboard({ month: '2025-03', user: admin });
        assert.deepEqual(dashboard.actualWindow, { ...month, available: true });
        assert.deepEqual(dashboard.selection, { branchCodes: null, valid: true });
        const store = (code) => dashboard.stores.find((row) => row.branch_code === code);
        const showrooms = await showroomsByRange({ user: admin, ...month });
        const row = (code) => showrooms.rows.find((item) => item.branch_code === code);
        for (const [code, sale] of [['A', 140], ['G', 370]]) {
            assert.equal(store(code).heads.sale.actual, sale, `${code} target sale actual`);
            assert.equal(row(code).value, sale, `${code} showroom row`);
            assert.equal((await pulseInsights({ user: admin, ...month, branchCodes: [code] })).thisMtd.totals.value, sale, `${code} pulse`);
        }
        assert.equal(store('G').heads.diamond.actual, 300); assert.equal(store('G').heads.antique.actual, 70);
        assert.equal(store('A').heads.diamond.actual, 0);
        assert.equal(store('E').heads.sale.actual, null); assert.equal(row('E').value, null);
        const network = dashboard.stores.reduce((sum, item) => sum + (item.heads.sale.actual ?? 0), 0);
        assert.equal(network, 510);
        assert.equal(showrooms.rangeTotal.value, network);
        assert.equal((await pulseInsights({ user: admin, ...month })).thisMtd.totals.value, network);
        const overview = await overviewInsights({ user: admin, ...month });
        assert.equal(overview.totals.value, network);
        assert.equal(overview.categories.reduce((sum, category) => sum + category.value, 0), network);
        const exported = await showroomsByRangeExportXlsx({ user: admin, ...month });
        const book = XLSX.read(exported.buffer, { type: 'buffer' });
        const sheet = XLSX.utils.sheet_to_json(book.Sheets.Overall);
        assert.equal(sheet.reduce((sum, item) => sum + (item['Total ₹'] ?? 0), 0), network);
        const headline = XLSX.utils.sheet_to_json(book.Sheets.Headline, { defval: null });
        assert.equal(headline.find((item) => item.Measure === 'Total sales ₹').Value, network, 'Headline total equals the Overall sum');
        const narrowed = await getDashboard({ month: '2025-03', user: admin, branchCodes: ['g'] });
        assert.deepEqual(narrowed.stores.map((item) => item.branch_code), ['G']);
        assert.deepEqual(narrowed.selection, { branchCodes: ['G'], valid: true });
    }, { data: march });

    const unknown = [...march, fact(7, '2025-03-20', '2024/7/INV011', null)];
    await fixture(async () => {
        const dashboard = await getDashboard({ month: '2025-03', user: admin });
        assert.equal(dashboard.stores.find((row) => row.branch_code === 'A').heads.sale.actual, null);
        assert.equal(dashboard.stores.find((row) => row.branch_code === 'G').heads.sale.actual, 370);
        const showrooms = await showroomsByRange({ user: admin, ...month });
        assert.equal(showrooms.rows.find((row) => row.branch_code === 'A').value, null);
        assert.equal((await pulseInsights({ user: admin, ...month, branchCodes: ['A'] })).thisMtd.totals.value, null);
    }, { data: unknown });

    // Owner decision OQ-13: an RSO sees their own sales on sales reports and their
    // showroom's total on targets, labelled as the showroom total.
    const shared = [...march, fact(7, '2025-03-20', '2024/7/INV011', 60, 43)];
    await fixture(async () => {
        const rso = { role: 'user', branch_ids: [7], emp_code: 'EMP-42' };
        const own = await getDashboard({ month: '2025-03', user: rso });
        assert.deepEqual(own.stores.map((row) => row.branch_code), ['A']);
        assert.equal(own.stores[0].heads.sale.actual, 200);
        assert.equal(own.stores[0].scope, 'showroom_total');
        assert.deepEqual(own.storeScope, { scope: 'showroom_total', label: 'Showroom total (all RSOs)', viewerSalesScope: 'own_sales' });
        assert.equal((await pulseInsights({ user: rso, ...month })).thisMtd.totals.value, 140);
        assert.equal((await getDashboard({ month: '2025-03', user: admin })).storeScope.viewerSalesScope, 'showroom_sales');
    }, { data: shared });
});

/* DASH-05 / DASH-01: Kitty is beside sales, never inside it. */
const kittyMarch = [
    { month: '2025-03-01', branch: 7, rso_key: 'E:42', new_value_total: 1000, new_acc_total: 4, pre_value_total: 200, pre_acc_total: 1,
        net_value_total: 800, net_acc_total: 3, synced_at: '2025-04-01T05:00:00.000Z' },
    { month: '2025-03-01', branch: 13, rso_key: 'E:44', new_value_total: null, new_acc_total: 2, pre_value_total: 0, pre_acc_total: 0,
        net_value_total: null, net_acc_total: 2, synced_at: '2025-04-02T05:00:00.000Z' },
    { month: '2025-03-01', branch: null, rso_key: 'E:99', new_value_total: 70, new_acc_total: 1, pre_value_total: 0, pre_acc_total: 0,
        net_value_total: 70, net_acc_total: 1, synced_at: '2025-04-02T06:00:00.000Z' },   // store code resolved to no showroom
    { month: '2025-03-01', branch: 8, rso_key: 'E:45', new_value_total: 999, new_acc_total: 9, pre_value_total: 0, pre_acc_total: 0,
        net_value_total: 999, net_acc_total: 9, synced_at: '2025-04-03T05:00:00.000Z' },  // showroom B had not opened in March 2025
];
const collectionsMarch = [{ month: '2025-03-01', branch: 7, collection_value: 500, synced_at: '2025-04-01T06:00:00.000Z' }];

test('Kitty rows never change any sales total, and each store carries four heads, category actuals and a strict Kitty summary', async () => {
    const month = { from: '2025-03-01', to: '2025-03-31' };
    const salesFigures = async () => {
        const overview = await overviewInsights({ user: admin, ...month });
        const dashboard = await getDashboard({ month: '2025-03', user: admin });
        return {
            overview: overview.totals.value, categories: overview.categories.map((category) => category.value),
            daily: overview.dailyTrend.map((day) => day.value),
            pulse: (await pulseInsights({ user: admin, ...month })).thisMtd.totals.value,
            day: (await daySnapshot({ user: admin, date: '2025-03-10' })).totals.value,
            showrooms: (await showroomsByRange({ user: admin, ...month })).rangeTotal.value,
            storeSales: dashboard.stores.map((store) => store.heads.sale.actual),
            storeCategories: dashboard.stores.map((store) => store.category_actuals),
        };
    };
    const withoutKitty = await fixture(salesFigures, { data: march });
    const withKitty = await fixture(salesFigures, { data: march, kitty: kittyMarch, collections: collectionsMarch });
    assert.deepEqual(withKitty, withoutKitty, 'Kitty and collection rows are never added to sales');

    await fixture(async () => {
        const dashboard = await getDashboard({ month: '2025-03', user: admin });
        const store = (code) => dashboard.stores.find((row) => row.branch_code === code);
        for (const row of dashboard.stores) {
            assert.deepEqual(Object.keys(row.heads), ['sale', 'diamond', 'antique', 'kitty']);
            assert.deepEqual(Object.keys(row.category_actuals), ['gold_plain', 'diamond', 'pjws', 'others']);
            assert.equal(row.scope, 'showroom_total');
        }
        assert.deepEqual(store('A').category_actuals, { gold_plain: 140, diamond: 0, pjws: 0, others: 0 });
        assert.deepEqual(store('G').category_actuals, { gold_plain: 0, diamond: 300, pjws: 70, others: 0 });
        assert.equal(Object.values(store('G').category_actuals).reduce((sum, value) => sum + value, 0), store('G').heads.sale.actual);
        assert.deepEqual(store('B').category_actuals, { gold_plain: null, diamond: null, pjws: null, others: null }, 'Not open: no figures, not zeros');

        const a = store('A').kitty;
        assert.deepEqual({ grossNewValue: a.grossNewValue, newAccounts: a.newAccounts, preMaturedValue: a.preMaturedValue,
            preMaturedAccounts: a.preMaturedAccounts, netValue: a.netValue, netAccounts: a.netAccounts, collectionValue: a.collectionValue },
        { grossNewValue: 1000, newAccounts: 4, preMaturedValue: 200, preMaturedAccounts: 1, netValue: 800, netAccounts: 3, collectionValue: 500 });
        assert.equal(a.syncedAt, '2025-04-01T05:00:00.000Z');
        assert.equal(a.granularity, 'month'); assert.equal(a.includedInTotalSales, false);
        assert.deepEqual(a.linkedInvoiceSales, { available: false, reason: 'source_not_configured' });
        assert.deepEqual(a.sources, { kitty: 'kitty.monthly_performance', collection: 'collections.daily_performance' });
        assert.equal(store('A').heads.kitty.actual, a.grossNewValue, 'The Kitty head and the summary are one number');

        assert.equal(store('G').kitty.observed, true);
        assert.equal(store('G').kitty.grossNewValue, null, 'A NULL new_value_total is unknown, not 0');
        assert.equal(store('G').kitty.newAccounts, 2);
        assert.equal(store('G').heads.kitty.actual, null); assert.equal(store('G').heads.kitty.coverage, true);
        assert.equal(store('E').kitty.observed, false); assert.equal(store('E').kitty.grossNewValue, null);
        assert.equal(store('B').kitty.grossNewValue, null, 'A showroom not open in the month has no Kitty figure');

        const summary = dashboard.kittySummary;
        assert.equal(summary.grossNewValue, null); assert.equal(summary.newAccounts, 6);
        assert.equal(summary.preMaturedValue, 200); assert.equal(summary.netValue, null); assert.equal(summary.netAccounts, 5);
        assert.equal(summary.collectionValue, 500);
        assert.equal(summary.showrooms, 3); assert.equal(summary.observedShowrooms, 2);
        assert.equal(summary.unattributedRows, 1);
        assert.equal(summary.syncedAt, '2025-04-02T05:00:00.000Z');
        assert.equal(dashboard.kittySyncedAt, summary.syncedAt);
        assert.deepEqual(summary.linkedInvoiceSales, { available: false, reason: 'source_not_configured' });

        const narrowed = await getDashboard({ month: '2025-03', user: admin, branchCodes: ['A'] });
        assert.equal(narrowed.kittySummary.grossNewValue, 1000); assert.equal(narrowed.kittySummary.netValue, 800);
        assert.equal(narrowed.kittySummary.unattributedRows, null, 'A narrowed selection does not count other stores');
    }, { data: march, kitty: kittyMarch, collections: collectionsMarch });
});

/* DASH-11 */
test('freshness is the latest load of the selected showrooms only, on overview, pulse and day, and null without a record', async () => fixture(async (calls) => {
    const args = { user: admin, from: '2026-09-10', to: '2026-09-12', branchCodes: ['A', 'G'] };
    const overview = await overviewInsights(args);
    const pulse = await pulseInsights(args);
    const expected = { lastSyncAt: '2026-09-12T10:00:00.000Z', oldestBranchSyncAt: '2026-09-11T09:00:00.000Z',
        source: 'sales.branch_day_sync', basis: 'latest_load_of_each_selected_showroom_in_window',
        eligibleShowrooms: 2, showroomsWithSyncRecord: 2 };
    assert.deepEqual(overview.freshness, expected, "An unselected showroom's later sync is ignored");
    assert.deepEqual(pulse.freshness, expected);
    const day = await daySnapshot({ user: admin, date: '2026-09-10', branchCodes: ['A', 'G'] });
    assert.equal(day.freshness.lastSyncAt, '2026-09-10T08:00:00.000Z');
    assert.equal(day.freshness.showroomsWithSyncRecord, 1); assert.equal(day.freshness.eligibleShowrooms, 2);
    const unsynced = await pulseInsights({ ...args, to: '2026-09-11', branchCodes: ['G'] });   // G's only load is for the 12th
    assert.equal(unsynced.freshness.lastSyncAt, null, 'No sync record in the window is unknown, never a guess');
    assert.equal(unsynced.freshness.oldestBranchSyncAt, null);
    const readers = calls.filter(({ sql }) => /FROM sales\.branch_day_sync/.test(sql));
    assert.ok(readers.length >= 4);
    for (const { sql } of readers) {
        assert.match(sql, /FROM core\.v_active_branches reporting_expected/);
        assert.match(sql, /reporting_expected\.is_active = TRUE/, 'ROSTER read filters is_active itself');
    }
    clearCache();
    const reply = response();
    await getDay({ user: admin, query: { date: '2026-09-10', branchCodes: 'A,G' } }, reply);
    assert.deepEqual(reply.body.freshness, { refreshed: false, lastSyncAt: SYNCED_AT });
    assert.equal(reply.body.branchFreshness.lastSyncAt, '2026-09-10T08:00:00.000Z');
}, { syncs: [
    { code: 'A', date: '2026-09-10', at: '2026-09-10T08:00:00.000Z' },
    { code: 'A', date: '2026-09-11', at: '2026-09-11T09:00:00.000Z' },
    { code: 'G', date: '2026-09-12', at: '2026-09-12T10:00:00.000Z' },
    { code: 'E', date: '2026-09-12', at: '2026-09-13T01:00:00.000Z' },   // unselected showroom, later
    { code: 'A', date: '2026-09-13', at: '2026-09-14T00:00:00.000Z' },   // outside the window
] }));

/* DASH-12, with W8-06's fifth bucket (OQ-13 engineering default: unmapped
   category sales are a visible 'Unclassified' bucket, never dropped). */
test('unclassified sales are a fifth bucket on pulse, day, showroom rows and the export, and stay disclosed inside Others on the four-bucket split', async () => fixture(async () => {
    const args = { user: admin, from: '2026-09-10', to: '2026-09-10', branchCodes: ['A'] };
    const overview = await overviewInsights(args);
    const others = overview.categories.find((category) => category.key === 'others');
    assert.equal(others.value, 150); assert.deepEqual(others.unclassified, { value: 100, pieces: 1, includedIn: 'others' });
    assert.equal(overview.categories.reduce((sum, category) => sum + category.value, 0), overview.totals.value, 'The four buckets still reconcile');
    assert.equal('unclassified' in overview.categories.find((category) => category.key === 'gold-plain'), false);
    for (const categories of [(await pulseInsights(args)).thisMtd.byCategory, (await daySnapshot({ ...args, date: args.from })).byCategory]) {
        const bucket = categories.find((category) => category.slug === 'others');
        assert.equal(bucket.value, 150); assert.deepEqual(bucket.unclassified, { value: 100, pieces: 1, includedIn: 'others' });
    }
    const showroom = (await showroomsByRange(args)).rows[0].by_category.find((category) => category.slug === 'others');
    assert.equal(showroom.value, 150); assert.deepEqual(showroom.unclassified, { value: 100, pieces: 1, includedIn: 'others' });
    const book = XLSX.read((await showroomsByRangeExportXlsx(args)).buffer, { type: 'buffer' });
    const overall = XLSX.utils.sheet_to_json(book.Sheets.Overall, { defval: null })[0];
    assert.equal(overall['Others ₹'], 50, 'Others is mapped Others only'); assert.equal(overall['Unclassified ₹'], 100);
    const headline = XLSX.utils.sheet_to_json(book.Sheets.Headline, { defval: null });
    assert.equal(headline.find((row) => row.Measure === 'Unclassified ₹').Value, 100);
    assert.equal(headline.find((row) => row.Measure === 'Others ₹').Value, 50);
    assert.equal(headline.some((row) => row.Measure === 'Others: unclassified ₹'), false);
    /* W8-06: the five disjoint buckets reconcile to the total on every dashboard payload. */
    for (const report of [(await pulseInsights(args)).thisMtd, await daySnapshot({ ...args, date: args.from })]) {
        const five = Object.fromEntries(report.buckets.map((entry) => [entry.slug, entry.value]));
        assert.deepEqual(five, { 'gold-plain': 30, 'diamond-jewellery': 0, pjws: 0, others: 50, unclassified: 100 });
        assert.equal(report.buckets.reduce((sum, entry) => sum + entry.value, 0), report.totals.value);
    }
    const showroomBuckets = (await showroomsByRange(args)).rows[0].buckets;
    assert.equal(showroomBuckets.find((entry) => entry.slug === 'unclassified').value, 100);
    assert.equal(showroomBuckets.find((entry) => entry.slug === 'others').value, 50);
    const empty = await pulseInsights({ ...args, branchCodes: ['B'] });
    assert.equal(empty.thisMtd.byCategory.find((category) => category.slug === 'others').unclassified, null, 'No records: no disclosure figure');
    assert.ok(empty.thisMtd.buckets.every((entry) => entry.value === null), 'No records: no bucket figures, never 0');
}, { data: [fact(7, '2026-09-10', '2026/7/INV001', 100, 42, null), fact(7, '2026-09-10', '2026/7/INV001', 50, 42, 'others'),
    fact(7, '2026-09-10', '2026/7/INV001', 30)] }));

/* U154: the showroom and RSO drills carry the five disjoint buckets beside
   every byCategory they emit (the selected totals, each trend month and
   trendTotals), so their category grids show Unclassified as its own cell. */
test('branch and RSO detail carry five buckets that reconcile to totals.value, on every trend month and on trendTotals', async () => fixture(async (calls) => {
    const sum = (buckets) => buckets.reduce((total, entry) => total + entry.value, 0);
    const args = { user: admin, from: '2026-09-10', to: '2026-09-10' };
    const reports = [['branch', await branchDetail({ ...args, code: 'A' })],
        ['rso', await rsoDetail({ ...args, name: '42', branchCodes: ['A'] })]];
    for (const [label, report] of reports) {
        assert.deepEqual(report.buckets.map((entry) => entry.slug), ['gold-plain', 'diamond-jewellery', 'pjws', 'others', 'unclassified'], label);
        assert.deepEqual(Object.fromEntries(report.buckets.map((entry) => [entry.slug, entry.value])),
            { 'gold-plain': 30, 'diamond-jewellery': 0, pjws: 0, others: 50, unclassified: 100 }, `${label}: Unclassified is its own bucket, Others is mapped Others only`);
        assert.equal(sum(report.buckets), report.totals.value, `${label}: the five buckets reconcile to totals.value`);
        assert.equal(report.totals.value, 180);
        assert.equal(report.buckets.find((entry) => entry.slug === 'unclassified').pct, 55.6);
        const others = report.byCategory.find((category) => category.slug === 'others');
        assert.equal(others.value, 150, `${label}: the four-bucket split still holds Unclassified inside Others`);
        assert.deepEqual(others.unclassified, { value: 100, pieces: 1, includedIn: 'others' });
        const bucketOf = (slug) => report.buckets.find((entry) => entry.slug === slug);
        assert.equal(bucketOf('unclassified').pieces, 1, `${label}: Unclassified pieces come from the scan`);
        assert.equal(bucketOf('others').pieces, 1, `${label}: mapped Others pieces`);
        assert.equal(bucketOf('unclassified').net_weight_g, 1.5, `${label}: Unclassified weight`);
        assert.equal(bucketOf('gold-plain').net_weight_g, 2.5, `${label}: bucket weights`);
        assert.equal(report.byCategory.find((category) => category.slug === 'gold-plain').net_weight_g, 2.5, `${label}: byCategory weights are selected, not null`);
        assert.equal(others.net_weight_g, 1.5, `${label}: the four-bucket Others weight includes Unclassified`);
        assert.equal(sum(report.trendTotals.buckets), report.trendTotals.value, `${label}: trendTotals buckets reconcile`);
        assert.equal(report.trendTotals.value, 220);
        const august = report.trend.find((month) => month.month === '2026-08');
        assert.deepEqual(Object.fromEntries(august.buckets.map((entry) => [entry.slug, entry.value])),
            { 'gold-plain': 0, 'diamond-jewellery': 0, pjws: 0, others: 0, unclassified: 40 });
        for (const month of report.trend) {
            if (month.coverage) assert.equal(sum(month.buckets), month.value, `${label} ${month.month}: buckets reconcile`);
            else assert.ok(month.buckets.every((entry) => entry.value === null), `${label} ${month.month}: no records, no bucket figures, never 0`);
        }
        assert.equal(report.metadata.categoryBuckets, 'five_disjoint_buckets_unclassified_separate');
    }
    const categoryScans = calls.filter(({ sql }) => /AS cat\b/.test(sql) && /FROM sales\.v_transactions/.test(sql));
    assert.ok(categoryScans.length >= 6, 'three category scans per drill');
    /* reportBuckets() reads mapped Others from bucketColumns() and Unclassified
       from unclassifiedColumns(), so every scan must select both sides. */
    for (const alias of ['classified_value', 'classified_pieces', 'unclassified_value', 'unclassified_pieces', 'unclassified_net_weight_g', 'net_weight_g', 'dmd_carat'])
        assert.ok(categoryScans.every(({ sql }) => new RegExp(`\\bAS ${alias}\\b`).test(sql)), `every drill category scan selects ${alias}`);
    const empty = await branchDetail({ ...args, code: 'B' });
    assert.ok(empty.buckets.every((entry) => entry.value === null), 'A showroom without records has no bucket figures, never 0');
}, { data: [fact(7, '2026-09-10', '2026/7/INV001', 100, 42, null, 'INV001', { nw: 1.5 }), fact(7, '2026-09-10', '2026/7/INV001', 50, 42, 'others'),
    fact(7, '2026-09-10', '2026/7/INV001', 30, 42, 'gold-plain', 'INV001', { nw: 2.5 }), fact(7, '2026-08-10', '2026/7/INV002', 40, 42, null)] }));

/* W8-06, OQ-01: FTD = For The Day, the selected period's contract for one IST date. */
test('pulse returns ftd for an explicit asOf, compared with the same date last month and last year', async () => fixture(async () => {
    const report = await pulseInsights({ user: admin, asOf: '2026-09-10', from: '2026-09-01', to: '2026-09-13', branchCodes: ['A'] });
    assert.equal(report.ftd.date, '2026-09-10');
    assert.deepEqual(report.ftd.thisMtd.window, { from: '2026-09-10', to: '2026-09-10' });
    assert.equal(report.ftd.thisMtd.totals.value, 250);
    assert.deepEqual(report.ftd.comparable.mom.window, { from: '2026-08-10', to: '2026-08-10', available: true, reason: null, elapsedDays: 1, comparisonDays: 1 });
    assert.equal(report.ftd.comparable.mom.lmMtd.value, 100);
    assert.equal(report.ftd.comparable.mom.growth.value, 150);
    assert.equal(report.ftd.comparable.yoy.window.from, '2025-09-10');
    assert.equal(report.thisMtd.totals.value, 195, 'The selected period is unchanged');
    assert.equal((await pulseInsights({ user: admin, from: '2026-09-01', to: '2026-09-13', branchCodes: ['A'] })).ftd, null, 'No asOf: no FTD');
    const single = await pulseInsights({ user: admin, asOf: '2026-09-10', from: '2026-09-10', to: '2026-09-10', branchCodes: ['A'] });
    assert.equal(single.ftd.thisMtd, single.thisMtd, 'A one-day selection is the FTD: one read');
    await assert.rejects(pulseInsights({ user: admin, asOf: '2026-02-30', branchCodes: ['A'] }), (error) => error.status === 400);
}));

/* W8-06: elapsed complete months compare with complete months (ERP §6E); a
   month still trading today compares the same elapsed days. */
test('an elapsed calendar month compares with the whole previous month; a partial or still-trading one with the same days', async () => fixture(async () => {
    const june = await pulseInsights({ user: admin, from: '2026-06-01', to: '2026-06-30', branchCodes: ['A'] });
    assert.deepEqual(june.comparable.mom.window, { from: '2026-05-01', to: '2026-05-31', available: true, reason: null, elapsedDays: 30, comparisonDays: 31 });
    assert.match(june.metadata.comparisonRule, /^elapsed_complete_months_vs_complete_months;/);
    const partial = await pulseInsights({ user: admin, from: '2026-09-01', to: '2026-09-13', branchCodes: ['A'] });
    assert.deepEqual(partial.comparable.mom.window, { from: '2026-08-01', to: '2026-08-13', available: true, reason: null, elapsedDays: 13, comparisonDays: 13 });
    /* The current IST month to its month end (the default filter on 30-Sep is
       01–30 Sep) is still trading: both bounds one month back, day clamped. */
    const back = (value) => {
        const [year, month, day] = value.split('-').map(Number);
        const first = new Date(Date.UTC(year, month - 2, 1));
        const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
        return `${first.toISOString().slice(0, 8)}${String(Math.min(day, last)).padStart(2, '0')}`;
    };
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const first = `${today.slice(0, 7)}-01`;
    const end = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const current = await pulseInsights({ user: admin, from: first, to: end, branchCodes: ['A'] });
    assert.equal(current.comparable.mom.window.from, back(first));
    assert.equal(current.comparable.mom.window.to, back(end), `${first}..${end} on ${today} keeps the same-day clamp`);
}));

/* DASH-26 */
test('pulse and day categories carry strict grams and carats, and the pjws bucket reads Antique / PJWS', async () => fixture(async () => {
    const args = { user: admin, from: '2026-09-10', to: '2026-09-10', branchCodes: ['A'] };
    for (const categories of [(await pulseInsights(args)).thisMtd.byCategory, (await daySnapshot({ ...args, date: args.from })).byCategory]) {
        const bucket = (slug) => categories.find((category) => category.slug === slug);
        assert.equal(bucket('diamond-jewellery').dmd_carat, 1.5); assert.equal(bucket('diamond-jewellery').weight_unit, 'ct');
        assert.equal(bucket('pjws').net_weight_g, 10.25); assert.equal(bucket('pjws').label, 'Antique / PJWS');
        assert.equal(bucket('gold-plain').net_weight_g, null, 'An unknown weight line makes the weight unknown');
        assert.equal(bucket('others').net_weight_g, 0, 'An observed day with no Others lines weighs 0 g');
    }
    const overview = await overviewInsights(args);
    assert.equal(overview.categories.find((category) => category.key === 'pjws').label, 'Antique / PJWS');
    const book = XLSX.read((await showroomsByRangeExportXlsx(args)).buffer, { type: 'buffer' });
    assert.ok(Object.hasOwn(XLSX.utils.sheet_to_json(book.Sheets.Overall, { defval: null })[0], 'Antique / PJWS ₹'));
}, { data: [
    fact(7, '2026-09-10', '2026/7/INV001', 500, 42, 'diamond-jewellery', 'INV001', { nw: 2, dmdwt: 1.5 }),
    fact(7, '2026-09-10', '2026/7/INV001', 300, 42, 'pjws', 'INV001', { nw: 10.25, dmdwt: 0 }),
    fact(7, '2026-09-10', '2026/7/INV001', 200, 42, 'gold-plain', 'INV001', { nw: null, dmdwt: 0 }),
] }));

/* DASH-20 */
test('the daily and monthly series include every calendar slot, and a slot without records is null, not zero', async () => fixture(async (calls) => {
    const overview = await overviewInsights({ user: admin, from: '2026-09-10', to: '2026-09-12', branchCodes: ['A'] });
    assert.deepEqual(overview.dailyTrend.map((day) => day.date), ['2026-09-12', '2026-09-11', '2026-09-10']);
    const gap = overview.dailyTrend[1];
    assert.equal(gap.observed, false);
    assert.equal(gap.value, null); assert.equal(gap.bills, null); assert.equal(gap.pieces, null); assert.equal(gap.avgTicket, null);
    assert.ok(gap.byCategory.every((category) => category.value === null && category.pieces === null && category.pct === null));
    assert.equal(overview.dailyTrend[0].value, 50); assert.equal(overview.dailyTrend[0].observed, true);
    assert.equal(overview.totals.value, 150);
    assert.equal(overview.trend.length, 13);
    assert.equal(overview.trend.find((month) => month.month === '2026-08').value, null);
    assert.equal(overview.trend.find((month) => month.month === '2025-09').value, null);
    assert.equal(overview.trend.find((month) => month.month === '2026-09').value, 150);
    assert.ok(calls.filter(({ sql }) => /AS date|AS month/.test(sql)).every(({ sql }) => /generate_series/.test(sql)));
}, { data: [fact(7, '2026-09-10', '2026/7/INV001', 100), fact(7, '2026-09-12', '2026/7/INV002', 50, 42, 'gold-plain', 'INV002')] }));

/* DASH-19 */
test('pulse totals split returns from gross sales without changing the net, and an undirected line makes the split unknown', async () => {
    const lines = [fact(7, '2026-09-10', '2026/7/INV001', 1000, 42, 'gold-plain', 'INV001', { qty: 1 }),
        fact(7, '2026-09-11', '2026/7/INV001', -200, 42, 'gold-plain', 'INV001', { qty: -1 })];
    const args = { user: admin, from: '2026-09-10', to: '2026-09-11', branchCodes: ['A'] };
    await fixture(async (calls) => {
        const totals = (await pulseInsights(args)).thisMtd.totals;
        assert.equal(totals.value, 800);
        assert.equal(totals.grossSaleValue, 1000); assert.equal(totals.returnValue, -200);
        assert.equal(totals.returnLines, 1); assert.equal(totals.undirectedLines, 0); assert.equal(totals.returnRatioPct, 20);
        const scan = calls.find(({ sql }) => /AS return_ratio_pct/.test(sql));
        assert.match(scan.sql, /ROUND\(ABS\(/, 'The ratio is rounded in SQL NUMERIC');
        assert.match(scan.sql, /FILTER \(WHERE qty < 0\)/);
    }, { data: lines });
    await fixture(async () => {
        const totals = (await pulseInsights(args)).thisMtd.totals;
        assert.equal(totals.value, 805);
        assert.equal(totals.grossSaleValue, null); assert.equal(totals.returnValue, null); assert.equal(totals.returnRatioPct, null);
        assert.equal(totals.undirectedLines, 1); assert.equal(totals.returnLines, 1);
    }, { data: [...lines, fact(7, '2026-09-11', '2026/7/INV003', 5, 42, 'gold-plain', 'INV003', { qty: 0 })] });
});

test('report controllers forward all branch filters and normalized cache selection', async () => fixture(async (calls) => {
    clearCache();
    const req = (query) => ({ user: admin, query: { from: '2025-03-01', to: '2025-03-11', ...query } });
    const first = response(); await getOverviewInsights(req({ branchCodes: 'G,A,A' }), first);
    const count = calls.length;
    const repeated = response(); await getOverviewInsights(req({ branchCodes: ['A', 'G'] }), repeated);
    assert.equal(calls.length, count, 'Equivalent sorted/deduplicated selection shares cache');
    assert.deepEqual(repeated.body.selection.branchCodes, ['A', 'G']);
    const narrower = response(); await getOverviewInsights(req({ branchCode: 'A' }), narrower);
    assert.ok(calls.length > count, 'Different selection cannot reuse prior cache');
    assert.deepEqual(narrower.body.selection.branchCodes, ['A']);
    const pulse = response(); await getPulse(req({ branchCodes: 'B,A' }), pulse);
    assert.deepEqual(pulse.body.selection.branchCodes, ['A', 'B']);
    const day = response(); await getDay({ user: admin, query: { date: '2025-03-10', branchCodes: 'G,A' } }, day);
    assert.deepEqual(day.body.selection.branchCodes, ['A', 'G']);
    assert.deepEqual(day.body.freshness, { refreshed: false, lastSyncAt: SYNCED_AT }, 'A date outside the live window is served without a sync');
    assert.equal(day.body.branchFreshness.source, 'sales.branch_day_sync');
    const invalid = response();
    const beforeInvalid = calls.length;
    await getDay({ user: admin, query: { date: '2025-03-10', branchCodes: { nested: 'A' } } }, invalid);
    assert.equal(invalid.statusCode, 400);
    assert.equal(calls.length, beforeInvalid, 'Malformed filter is rejected before database queries');
}));

/* DASH-10: the Main Dashboard picker no longer loads the overview. */
test('reporting roster lists the authorized active roster, flags the selection and caches by scope and selection', async () => fixture(async (calls) => {
    clearCache();
    const first = response(); await getReportingRoster({ user: admin, query: { branchCodes: 'g, a' } }, first);
    assert.equal(first.statusCode, 200);
    assert.deepEqual(first.body.roster.map((row) => row.code), ['A', 'B', 'C', 'D', 'E', 'G']);
    assert.deepEqual(first.body.roster.filter((row) => row.selected).map((row) => row.code), ['A', 'G']);
    assert.deepEqual(first.body.roster.find((row) => row.code === 'A'), { id: 7, code: 'A', name: 'Observed', active_since: '2024-01-01', selected: true });
    assert.equal(first.body.roster.find((row) => row.code === 'C').active_since, null);
    assert.deepEqual(first.body.selection, { branchCodes: ['A', 'G'], valid: true });
    const count = calls.length;
    const repeated = response(); await getReportingRoster({ user: admin, query: { branchCodes: ['A', 'G'] } }, repeated);
    assert.equal(calls.length, count, 'An equivalent selection is served from the cache');
    const manager = response(); await getReportingRoster({ user: { role: 'manager', branch_ids: [7] }, query: { branchCodes: 'A,G' } }, manager);
    assert.ok(calls.length > count, 'Another scope is never served the admin roster');
    assert.deepEqual(manager.body.roster.map((row) => row.code), ['A']);
    assert.ok(manager.body.roster.every((row) => row.selected === false));
    assert.deepEqual(manager.body.selection, { branchCodes: ['A', 'G'], valid: false });
    assert.ok(calls.every(({ sql }) => !/sales\.v_transactions/.test(sql)), 'The roster needs no sales scan');
    const invalid = response(); await getReportingRoster({ user: admin, query: { branchCodes: { nested: 'A' } } }, invalid);
    assert.equal(invalid.statusCode, 400);
}));

test('RSO and vendor dependencies retain multi-showroom authorization and canonical invoice scope', async () => fixture(async (calls) => {
    for (const load of [rsoList, vendorList]) {
        const result = await load({ user: admin, ...window, branchCodes: ['A', 'E'] });
        assert.equal(result.rows.reduce((sum, row) => sum + row.value, 0), 195);
        const denied = await load({ user: { role: 'manager', branch_ids: [7] }, ...window, branchCodes: ['A', 'G'] });
        assert.equal(denied.total, 0); assert.deepEqual(denied.rows, []);
    }
    for (const handler of [getRsos, getVendors]) {
        const res = { status() { return this; }, json(value) { this.body = value; } };
        await handler({ user: admin, query: { ...window, branchCodes: 'E,A' } }, res);
        assert.equal(res.body.rows.reduce((sum, row) => sum + row.value, 0), 195);
    }
    assert.ok(calls.filter(({ sql }) => /AS group_key/.test(sql)).every(({ sql }) => /unique_bill_id/.test(sql)));
}));


test('pulse controller keeps no-range yesterday-MTD and rejects invalid explicit dates before SQL',async()=>fixture(async calls=>{
    const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date());
    const previous=new Date(`${today}T00:00:00Z`);previous.setUTCDate(previous.getUTCDate()-1);
    const yesterday=previous.toISOString().slice(0,10);
    const result=response();await getPulse({user:{...admin,id:900033},query:{}},result);
    assert.equal(result.statusCode,200);assert.equal(result.body.rangeMode,false);
    assert.deepEqual(result.body.thisMtd.window,{from:`${yesterday.slice(0,7)}-01`,to:yesterday});
    const explicit=response();await getPulse({user:admin,query:{asOf:'2024-03-31'}},explicit);
    assert.equal(explicit.body.rangeMode,false);assert.deepEqual(explicit.body.lmMtd.window,{from:'2024-02-01',to:'2024-02-29'});
    const before=calls.length;
    for(const query of [{asOf:'bad'},{from:'0000-01-01',to:'0000-01-31'},{from:'2025-02-30',to:'2025-03-01'}]){
        const invalid=response();await getPulse({user:admin,query},invalid);assert.equal(invalid.statusCode,400);
    }
    const day=response();await getDay({user:admin,query:{date:'2026-02-30'}},day);assert.equal(day.statusCode,400);
    assert.equal(calls.length,before);
}));
