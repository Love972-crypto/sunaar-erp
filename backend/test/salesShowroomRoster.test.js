import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { pool } from '../src/config/db.js';
import { showroomsByRange, showroomsByRangeExportXlsx, pulseInsights } from '../src/services/salesInsights.service.js';
import { stubReportingConnection } from './helpers/reportingConnection.js';

const range = { from: '2025-03-01', to: '2026-09-13' };
const admin = { role: 'super_admin' };
const roster = [
    { id: 7, code: 'A', name: 'Observed showroom', active_since: '2025-01-01' },
    { id: 8, code: 'B', name: 'Missing showroom', active_since: '2026-01-01' },
    { id: 9, code: 'C', name: 'Registered showroom', active_since: null },
    { id: 10, code: 'D', name: 'Future showroom', active_since: '2027-01-01' },
    { id: 11, code: 'E', name: 'Observed zero', active_since: '2025-01-01' },
    { id: 12, code: 'F', name: 'Inactive showroom', active_since: '2025-01-01', inactive: true },
    { id: 13, code: 'G', name: 'Other showroom', active_since: '2025-01-01' },
];
const fact = (branch, date, key, value, rso = 42, slug = 'gold-plain') =>
    ({ branch, date, key, value, rso, slug, invno: 'INV-001' });
const facts = [
    fact(7, '2025-03-10', '2024/7/INV-001', 100),
    fact(7, '2025-03-10', '2024/7/INV-001', 50),
    fact(7, '2025-03-11', '2024/7/INV-001', -10),
    fact(7, '2026-08-10', '2026/7/INV-001', 200, 43, 'diamond-jewellery'),
    fact(11, '2026-08-10', '2026/11/INV-001', 25),
    fact(11, '2026-08-10', '2026/11/INV-001', -25),
    fact(13, '2026-08-10', '2026/13/INV-001', 400, 44, 'pjws'),
    fact(8, '2025-12-31', '2025/8/INV-001', 99999), // before opening
    fact(10, '2026-09-01', '2026/10/INV-001', 99999), // future branch
    fact(12, '2026-09-01', '2026/12/INV-001', 99999), // inactive
    fact(99, '2026-09-01', '2026/99/INV-001', 99999), // outside roster
];

// SQL contract + synthetic relational fixture. It does not execute PostgreSQL.
async function withFixture(run, { factRows = facts, rosterRows = roster } = {}) {
    const original = pool.query;
    // withReportingSnapshot reads through one pool.connect client; route it to this fixture.
    const restoreConnection = stubReportingConnection(pool);
    const calls = [];
    const sum = (members) => members.reduce((total, row) => total + row.value, 0);
    /* The export's Headline sheet reads pulse on the same snapshot: its totals,
       category split and per-showroom roster statements scan the unaliased view. */
    const pulseRows = (sql, params) => {
        assert.match(sql, /reporting_(?:branch|expected)\.is_active = TRUE/);
        let lines = factRows.filter((f) => {
            const branch = rosterRows.find((b) => !b.inactive && b.id === f.branch);
            return branch?.active_since && f.date >= branch.active_since && f.date >= params[0] && f.date <= params[1];
        });
        for (const match of sql.matchAll(/_branch_id = ANY\(\$(\d+)::int\[\]\)/g)) lines = lines.filter((r) => params[Number(match[1]) - 1].includes(r.branch));
        const employee = sql.match(/\)::int = \$(\d+)::int/);
        if (employee) lines = lines.filter((r) => r.rso === params[Number(employee[1]) - 1]);
        if (/1=0/.test(sql)) lines = [];
        if (/SELECT reporting_expected\.id/.test(sql)) return { rows: rosterRows.filter((b) => !b.inactive && params.at(-1).includes(b.id))
            .map((b) => ({ id: b.id, observed: lines.some((line) => line.branch === b.id), last_sync_at: null })) };
        if (/AS cat/.test(sql)) return { rows: [...Map.groupBy(lines, (r) => r.slug ?? 'others')].map(([cat, members]) => ({
            cat, pieces: members.length, value: sum(members), net_weight_g: 0, dmd_carat: 0,
            unclassified_value: sum(members.filter((r) => r.slug == null)), unclassified_pieces: members.filter((r) => r.slug == null).length })) };
        const bills = new Set(lines.map((r) => r.key)).size;
        const value = lines.length ? sum(lines) : null;
        const gross = sum(lines.filter((r) => r.value >= 0)), returned = sum(lines.filter((r) => r.value < 0));
        return { rows: [{ pieces: lines.length, bills, value, avg_ticket: bills && value != null ? value / bills : null,
            branches: new Set(lines.map((r) => r.branch)).size, active_days: new Set(lines.map((r) => r.date)).size,
            rsos: new Set(lines.map((r) => r.rso)).size, gross_sale_value: gross, return_value: returned,
            return_lines: lines.filter((r) => r.value < 0).length, undirected_lines: 0,
            return_ratio_pct: gross > 0 ? Number((Math.abs(returned) * 100 / gross).toFixed(1)) : null }] };
    };
    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });
        if (/SELECT id, code, name, active_since/.test(sql)) {
            assert.match(sql, /FROM core\.v_active_branches/);
            return { rows: rosterRows.filter((r) => !r.inactive && (params[0] == null || params[0].includes(r.id))) };
        }
        if (/SELECT id FROM core.branches/.test(sql)) {
            const row = rosterRows.find((r) => !r.inactive && r.code === params[0].toUpperCase());
            return { rows: row ? [{ id: row.id }] : [] };
        }
        if (/SELECT reporting_expected\.id/.test(sql) || /FROM sales\.v_transactions (?!ss\b)/.test(sql)) return pulseRows(sql, params);
        assert.match(sql, /FROM sales\.v_transactions ss/);
        assert.match(sql, /b\.active_since IS NOT NULL AND ss\.sale_date >= b\.active_since/);
        let expected = rosterRows.filter((r) => !r.inactive);
        if (!/AS slug/.test(sql)) {
            assert.match(sql, /FROM core\.v_active_branches b/);
            assert.match(sql, /b\.is_active = TRUE/);
            assert.match(sql, /FROM roster b\s+LEFT JOIN scoped_sales ss/);
            if (params[2] !== null) expected = expected.filter((r) => params[2].includes(r.id));
        }
        let rows = factRows.filter((f) => {
            const branch = expected.find((b) => b.id === f.branch);
            return branch?.active_since && f.date >= branch.active_since && f.date >= params[0] && f.date <= params[1];
        });
        for (const match of sql.matchAll(/ss\._branch_id = ANY\(\$(\d+)::int\[\]\)/g)) {
            rows = rows.filter((r) => params[Number(match[1]) - 1].includes(r.branch));
        }
        const employee = sql.match(/\)::int = \$(\d+)::int/);
        if (employee) rows = rows.filter((r) => r.rso === params[Number(employee[1]) - 1]);
        if (/AND 1=0/.test(sql)) rows = [];
        if (/AS slug/.test(sql)) {
            assert.match(sql, /ss\._main_category IS NULL/, 'Others discloses its unclassified lines');
            const groups = new Map();
            for (const row of rows) {
                const slug = row.slug ?? 'others';
                const key = `${row.branch}/${slug}`;
                const value = groups.get(key) || { _branch_id: row.branch, slug, value: 0, pieces: 0, unclassified_value: 0, unclassified_pieces: 0 };
                value.value += row.value; value.pieces += 1;
                if (row.slug == null) { value.unclassified_value += row.value; value.unclassified_pieces += 1; }
                groups.set(key, value);
            }
            return { rows: [...groups.values()] };
        }
        const canonical = /COUNT\(DISTINCT ss\.unique_bill_id\)/.test(sql);
        let branches = expected.map((b) => {
            const present = rows.filter((r) => r.branch === b.id);
            const coverage = present.length > 0;
            const bills = coverage ? new Set(present.map((r) => canonical ? r.key : r.invno)).size : null;
            const value = coverage ? present.reduce((sum, r) => sum + r.value, 0) : null;
            return { _branch_id: b.id, branch_code: b.code, branch_name: b.name, active_since: b.active_since,
                coverage, coverage_state: b.active_since === null ? 'registered' : b.active_since > params[1] ? 'not_open'
                    : coverage ? 'data_present' : 'missing', value, bills, pieces: coverage ? present.length : null,
                avg_ticket: coverage ? value / bills : null };
        });
        const branch = sql.match(/WHERE _branch_id = \$(\d+)/);
        if (branch) branches = branches.filter((r) => r._branch_id === params[Number(branch[1]) - 1]);
        const multiple = sql.match(/WHERE _branch_id = ANY\(\$(\d+)::int\[\]\)/);
        if (multiple) branches = branches.filter((r) => params[Number(multiple[1]) - 1].includes(r._branch_id));
        const search = sql.match(/UPPER\(branch_code\) LIKE UPPER\(\$(\d+)\)/);
        if (search) {
            const q = params[Number(search[1]) - 1].replace(/%/g, '').toUpperCase();
            branches = branches.filter((r) => `${r.branch_code} ${r.branch_name}`.toUpperCase().includes(q));
        }
        if (/WHERE 1=0/.test(sql)) branches = [];
        if (/SELECT \* FROM per_branch/.test(sql)) {
            branches.sort((a, b) => (a.value == null) - (b.value == null)
                || (sql.includes('value ASC') ? a.value - b.value : b.value - a.value)
                || a.branch_code.localeCompare(b.branch_code));
            return { rows: branches.slice(params.at(-1), params.at(-1) + params.at(-2)) };
        }
        const observed = branches.filter((r) => r.coverage);
        const sum = (key) => observed.length ? observed.reduce((s, r) => s + r[key], 0) : null;
        return { rows: [{ total: branches.length, total_value: sum('value'), total_bills: sum('bills'), total_pieces: sum('pieces'),
            observed_showrooms: observed.length, eligible_showrooms: branches.filter((r) => ['data_present', 'missing'].includes(r.coverage_state)).length,
            missing_showrooms: branches.filter((r) => r.coverage_state === 'missing').length,
            registered_showrooms: branches.filter((r) => r.coverage_state === 'registered').length,
            not_open_showrooms: branches.filter((r) => r.coverage_state === 'not_open').length }] };
    };
    try { return await run(calls); } finally { pool.query = original; restoreConnection(); }
}

test('multiple showroom list and workbook selections are equivalent and fail closed as a set', async () => withFixture(async () => {
    const selection = { user: admin, ...range, branchCodes: ['E', 'A', 'A'] };
    const result = await showroomsByRange(selection);
    assert.deepEqual(result.rows.map((row) => row.branch_code), ['A', 'E']);
    assert.equal(result.filteredTotal.value, 340); assert.equal(result.rangeTotal.value, 740);
    const { buffer } = await showroomsByRangeExportXlsx(selection);
    const workbook = XLSX.read(buffer, { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json(workbook.Sheets.Overall, { header: 1 });
    assert.deepEqual(rows.slice(1).map((row) => row[0]), ['A', 'E']);
    /* The applied filters live on the first sheet, Report info (SEC-19). */
    const info = XLSX.utils.sheet_to_json(workbook.Sheets['Report info'], { header: 1 });
    assert.equal(info.find((row) => row[0] === 'Filter: Showroom')[1], 'A, E');
    for (const branchCodes of [['A', 'UNKNOWN'], ['A', 'G']]) {
        const denied = await showroomsByRange({ ...range, user: { role: 'manager', branch_ids: [7] }, branchCodes });
        assert.equal(denied.total, 0); assert.deepEqual(denied.rows, []);
    }
}));

test('active roster retains missing, registered and not-open rows without manufacturing zero sales', async () => {
    await withFixture(async () => {
        const result = await showroomsByRange({ user: admin, ...range });
        assert.equal(result.total, 6);
        assert.deepEqual(result.rows.map((r) => r._branch_id).sort((a, b) => a - b), [7, 8, 9, 10, 11, 13]);
        for (const [id, state] of [[8, 'missing'], [9, 'registered'], [10, 'not_open']]) {
            const row = result.rows.find((r) => r._branch_id === id);
            assert.equal(row.coverage, false); assert.equal(row.coverage_state, state);
            for (const key of ['value', 'bills', 'pieces', 'avg_ticket', 'ratio_pct']) assert.equal(row[key], null);
            assert.ok(row.by_category.every((c) => c.value === null && c.pieces === null && c.pct === null));
            assert.equal(row.by_category.find((c) => c.slug === 'others').unclassified, null, 'No records: no unclassified figure');
        }
        const zero = result.rows.find((r) => r._branch_id === 11);
        assert.ok(zero.by_category.every((category) => category.pct === null), 'Observed net-zero category share is unavailable');
        assert.equal(zero.coverage, true); assert.equal(zero.value, 0); assert.equal(zero.avg_ticket, 0);
        assert.deepEqual(zero.by_category.find((c) => c.slug === 'others').unclassified, { value: 0, pieces: 0, includedIn: 'others' });
        assert.deepEqual(result.coverage, { basis: 'observed_records', completeness: 'unverified', showrooms: 6,
            observedShowrooms: 3, eligibleShowrooms: 4, missingShowrooms: 1, registeredShowrooms: 1, notOpenShowrooms: 1 });
    });
});

test('canonical FY/branch/invoice identity counts repeated numbers separately and multiple lines/returns once', async () => {
    await withFixture(async (calls) => {
        const result = await showroomsByRange({ user: admin, ...range });
        const first = result.rows.find((r) => r._branch_id === 7);
        assert.equal(first.value, 340); assert.equal(first.bills, 2); assert.equal(first.pieces, 4);
        assert.equal(first.avg_ticket, 170);
        assert.deepEqual(result.rangeTotal, { value: 740, bills: 4, pieces: 7 });
        assert.ok(calls.filter(({ sql }) => /WITH roster/.test(sql)).every(({ sql }) =>
            /COUNT\(DISTINCT ss.unique_bill_id\)/.test(sql) && !/COUNT\(DISTINCT ss.invno\)/.test(sql)));
    });
});

test('RSO and manager scopes apply to both observed facts and authorized roster, including branches with no own facts', async () => {
    await withFixture(async () => {
        const employee = await showroomsByRange({ user: { role: 'user', branch_ids: [7, 8], emp_code: 'E42' }, ...range });
        assert.equal(employee.total, 2); assert.equal(employee.rows[0].value, 140); assert.equal(employee.rows[0].bills, 1);
        assert.equal(employee.rows[1].coverage_state, 'missing');
        assert.equal(employee.rows[0].by_category.reduce((sum, c) => sum + c.value, 0), 140);
        const manager = await showroomsByRange({ user: { role: 'manager', branch_ids: [7, 8] }, ...range });
        assert.equal(manager.rows[0].value, 340); assert.equal(manager.total, 2);
        const noIdentity = await showroomsByRange({ user: { role: 'user', branch_ids: [7] }, ...range });
        assert.equal(noIdentity.rows[0].value, null);
        assert.deepEqual(await showroomsByRange({ ...range }).then((r) => r.rows), []);
    });
});

test('selected and searched totals narrow while network shares and export use the same declared scope', async () => {
    await withFixture(async () => {
        const selected = await showroomsByRange({ user: admin, ...range, branchCode: 'A', q: 'Observed' });
        assert.equal(selected.total, 1); assert.equal(selected.filteredTotal.value, 340);
        assert.equal(selected.rangeTotal.value, 740); assert.equal(selected.rows[0].ratio_pct, 45.9);
        const file = await showroomsByRangeExportXlsx({ user: admin, ...range, branchCode: 'A', q: 'Observed' });
        const book = XLSX.read(file.buffer, { type: 'buffer' });
        const rows = XLSX.utils.sheet_to_json(book.Sheets.Overall);
        assert.equal(rows.length, 1); assert.equal(rows[0]['Total ₹'], 340); assert.equal(rows[0].Bills, 2);
        assert.equal(rows[0]['Share %'], selected.rows[0].ratio_pct);
        assert.equal(rows[0].Coverage, 'Observed records');
        const headline = XLSX.utils.sheet_to_json(book.Sheets.Headline, { defval: null });
        assert.equal(headline.find((row) => row.Measure === 'Total sales ₹').Value, 340, 'The Headline covers the searched showrooms only');
    });
});

test('missing-only results and workbook cells remain unavailable, while empty filters do not fabricate totals', async () => {
    await withFixture(async () => {
        const result = await showroomsByRange({ user: { role: 'manager', branch_ids: [8, 9, 10] }, ...range });
        assert.equal(result.total, 3); assert.deepEqual(result.rangeTotal, { value: null, bills: null, pieces: null });
        const file = await showroomsByRangeExportXlsx({ user: admin, ...range, branchCode: 'B' });
        const book = XLSX.read(file.buffer, { type: 'buffer' });
        const row = XLSX.utils.sheet_to_json(book.Sheets.Overall, { defval: null })[0];
        assert.equal(row.Coverage, 'No data'); assert.equal(row['Total ₹'], null); assert.equal(row['Gold ₹'], null);
        assert.equal(row['Unclassified ₹'], null);
        assert.equal(row['Active Since'], '2026-01-01');
        const headline = XLSX.utils.sheet_to_json(book.Sheets.Headline, { defval: null });
        assert.equal(headline.find((item) => item.Measure === 'Total sales ₹').Value, null, 'A showroom without records has no headline total');
        const empty = await showroomsByRange({ user: admin, ...range, q: 'unmatched' });
        assert.equal(empty.total, 0); assert.equal(empty.pages, 0); assert.equal(empty.filteredTotal.value, null);
    });
});

test('new roster rows appear automatically and null-valued rows sort after observed rows on both value orders', async () => {
    await withFixture(async (calls) => {
        const result = await showroomsByRange({ user: admin, ...range, sortBy: 'value_asc' });
        assert.equal(result.total, 7);
        assert.equal(result.rows[0].branch_code, 'E');
        assert.ok(result.rows.some((r) => r.branch_code === 'NEW' && r.coverage_state === 'registered'));
        assert.match(calls.find(({ sql }) => /SELECT \* FROM per_branch/.test(sql)).sql, /value ASC NULLS LAST/);
    }, { rosterRows: [...roster, { id: 14, code: 'NEW', name: 'Newly registered showroom', active_since: null }] });
});

/* DASH-13 */
test('the workbook states its title, IST timezone, generation time and access scope; its Headline equals the Overall sum and the pulse total', async () => withFixture(async () => {
    const generatedAt = new Date('2026-09-14T06:30:15.000Z');
    const head = (base_target, base_achievement_pct) => ({ base_target, base_achievement_pct, target: 99999, achievement_pct: 1 });
    const targetDashboard = {
        actualWindow: { from: '2026-09-01', to: '2026-09-13', available: true },
        stores: [{ branch_id: 7, heads: { sale: head(1000, 34), diamond: head(200, 0), antique: head(null, null), kitty: head(500, 20) },
            kitty: { grossNewValue: 100 } }],
    };
    const file = await showroomsByRangeExportXlsx({ user: admin, ...range, generatedAt, targetDashboard });
    const book = XLSX.read(file.buffer, { type: 'buffer' });
    /* Title, timezone, generation time, scope and as-of are on the first
       sheet, Report info (SEC-19); Summary keeps the totals and bases. */
    assert.deepEqual(book.SheetNames, ['Report info', 'Headline', 'Overall', 'By Category', 'Summary']);
    const info = new Map(XLSX.utils.sheet_to_json(book.Sheets['Report info'], { header: 1 }).slice(1));
    assert.equal(info.get('Report'), 'Sales Overview — Showroom Performance');
    assert.equal(info.get('Timezone'), 'Asia/Kolkata (IST)');
    assert.equal(info.get('Generated (ISO 8601)'), '2026-09-14T12:00:15+05:30');
    assert.equal(Date.parse(info.get('Generated (ISO 8601)')), generatedAt.getTime(), 'Generated at is parseable and exact');
    assert.match(info.get('Generated (IST)'), /14.*2026.*IST$/);
    assert.equal(info.get('Access scope'), 'All authorized showrooms');
    assert.equal(info.get('Sales data as of'), 'Sync time unavailable');
    const summary = new Map(XLSX.utils.sheet_to_json(book.Sheets.Summary, { header: 1 }).slice(1));
    assert.equal(summary.get('Filtered source lines'), 7);
    assert.equal(summary.has('Filtered pieces'), false);
    assert.match(summary.get('Others'), /unmapped category records/);
    assert.match(summary.get('Target columns'), /^Month 2026-09: base \(first\) tier targets; achievement uses actuals 2026-09-01 to 2026-09-13/);
    assert.match(summary.get('Kitty'), /never included in Total Sales/);

    const overall = XLSX.utils.sheet_to_json(book.Sheets.Overall, { defval: null });
    const headline = XLSX.utils.sheet_to_json(book.Sheets.Headline, { defval: null });
    const headlineTotal = headline.find((row) => row.Measure === 'Total sales ₹').Value;
    assert.equal(headlineTotal, overall.reduce((total, row) => total + (row['Total ₹'] ?? 0), 0));
    assert.equal(headlineTotal, (await pulseInsights({ user: admin, ...range, branchCodes: overall.map((row) => row.Code) })).thisMtd.totals.value);
    assert.equal(headlineTotal, 740);
    assert.equal(headline.find((row) => row.Measure === 'Return value ₹').Value, -35);
    assert.equal(headline.find((row) => row.Measure === 'Antique / PJWS ₹').Value, 400);
    assert.match(headline.find((row) => row.Section === 'vs last month (same showrooms)').Basis, /^Comparison unavailable/);

    const a = overall.find((row) => row.Code === 'A');
    assert.equal(a['Sale target ₹ (2026-09)'], 1000, 'Base tier, not the active tier');
    assert.equal(a['Sale achievement % (2026-09)'], 34);
    assert.equal(a['Antique / PJWS target ₹ (2026-09)'], null);
    assert.equal(a['Kitty gross new ₹ (2026-09)'], 100);
    assert.equal(a['Kitty target ₹ (2026-09)'], 500); assert.equal(a['Kitty achievement % (2026-09)'], 20);
    assert.ok(Object.hasOwn(a, 'Antique / PJWS ₹')); assert.ok(Object.hasOwn(a, 'Unclassified ₹'));
    assert.equal(overall.find((row) => row.Code === 'E')['Sale target ₹ (2026-09)'], null, 'No target: blank, never 0');

    const unavailable = XLSX.read((await showroomsByRangeExportXlsx({ user: admin, ...range, targetDashboardStatus: 'unavailable' })).buffer, { type: 'buffer' });
    assert.match(new Map(XLSX.utils.sheet_to_json(unavailable.Sheets.Summary, { header: 1 }).slice(1)).get('Target columns'), /^Not available/);

    const rso = { role: 'user', branch_ids: [7], emp_code: 'E42' };
    const empty = XLSX.read((await showroomsByRangeExportXlsx({ user: rso, ...range, q: 'unmatched', generatedAt })).buffer, { type: 'buffer' });
    assert.equal(XLSX.utils.sheet_to_json(empty.Sheets.Headline, { header: 1 })[1][0], 'No showrooms in this range for the current filters.');
    const emptyInfo = new Map(XLSX.utils.sheet_to_json(empty.Sheets['Report info'], { header: 1 }).slice(1));
    assert.equal(emptyInfo.get('Access scope'), 'Own sales in assigned showrooms');
    const emptySummary = new Map(XLSX.utils.sheet_to_json(empty.Sheets.Summary, { header: 1 }).slice(1));
    assert.match(emptySummary.get('Target columns'), /^Not included/);
}));
