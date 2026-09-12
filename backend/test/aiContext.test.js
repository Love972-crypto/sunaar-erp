import test from 'node:test';
import assert from 'node:assert/strict';
import { listAiPages, normalizeAiPageContext } from '../src/config/aiPages.js';
import { buildAiContext, readAiTargetCoverage, readAiNonSellingBranches, readAiRsoAssignments, readAiTeamMembership, readAiSupplementalActuals, resolveAiPageContext } from '../src/services/aiContext.service.js';

const ADMIN = { account_type: 'admin', sub: '1', role: 'admin', is_active: true, branch_ids: [] };
const CEO = { ...ADMIN, role: 'super_admin' };
const MANAGER = { account_type: 'employee', sub: '2', role: 'manager', is_active: true, branch_ids: [1], emp_code: '20' };
const RSO = { account_type: 'employee', sub: '3', role: 'user', is_active: true, branch_ids: [1], emp_code: '007' };
const NOW = new Date('2026-09-21T06:30:00Z');
const FILTERS = { month: '2026-09', tab: 'showrooms', search: '', selectedEntity: null };
const input = (overrides = {}) => ({ actor: ADMIN, pageKey: 'targets.achievement', filters: FILTERS, now: NOW, ...overrides });
const ready = { complete: true, syncedAt: '2026-09-21T06:00:00.000Z' };
const sources = () => ({ sales: ready, kitty: ready, collection: ready });
const branch = (id, activeSince = '2026-01-01') => ({ id, code: `B${id}`, name: `Branch ${id}`, activeSince });
const head = (overrides = {}) => ({ target: 1_000_000, actual: 600_000, method: 'absolute', achievement_pct: 60, ...overrides });
const store = (id, overrides = {}) => ({ branch_id: id, branch_code: `B${id}`, heads: { sale: head(), ...overrides } });
const rso = (key, id = 1, overrides = {}) => ({ rso_key: key, rso_name: `Person ${key}`, emp_code: key.slice(2),
    branch_id: id, branch_code: `B${id}`, salary: 55555, password_hash: 'SECRET', heads: { sale: head({ multiple: 30 }) }, ...overrides });
const fixture = (overrides = {}) => {
    const calls = [];
    return { calls, readers: {
        rosterFor: async (actor) => { calls.push(['roster', actor]); return [branch(1)]; },
        getDashboard: async (args) => { calls.push(['dashboard', args]); return { scheme: { id: 1, note: 'SECRET' }, stores: [store(1)], rsos: [rso('E:7')] }; },
        readCoverage: async (args) => { calls.push(['coverage', args]); return { branches: { 1: sources() }, rso: sources() }; },
        readRsoAssignments: async (args) => { calls.push(['assignments', args]); return [{ key: 'E:7', branchId: 1 }]; },
        readTeamMembership: async () => [{ memberId: '7', key: 'E:7', branchId: 1 }, { memberId: '8', key: 'E:8', branchId: 1 }, { memberId: '9', key: 'E:9', branchId: 2 }],
        ...overrides,
    } };
};

test('unknown/public/vendor pages and role intersections fail before readers', async () => {
    const { readers, calls } = fixture();
    const cases = [
        { actor: null }, { actor: { ...ADMIN, is_active: false } },
        { actor: { ...ADMIN, role: 'vendor', account_type: 'vendor' } },
        { actor: { ...ADMIN, role: 'user' } }, { actor: { ...MANAGER, sub: undefined } },
        { actor: { ...MANAGER, id: '999' } }, { pageKey: '/login' }, { pageKey: 'unknown' },
        { pageKey: 'crm.mis', filters: {} }, { pageKey: 'payments.view', filters: { routeParams: { view: 'dashboard' } } },
        { pageKey: 'stock.dashboard', actor: RSO, filters: {} },
        { pageKey: 'targets.achievement', actor: { ...MANAGER, role: 'inventory' } },
    ];
    for (const change of cases) await assert.rejects(buildAiContext(input(change), readers), { status: 403 });
    assert.equal(calls.length, 0);
    assert.ok(listAiPages(CEO).some((entry) => entry.pageKey === 'crm.mis'));
    assert.ok(!listAiPages(ADMIN).some((entry) => entry.pageKey === 'crm.mis'));
    assert.ok(!listAiPages(RSO).some((entry) => entry.pageKey === 'stock.dashboard'));
    assert.ok(listAiPages({ ...MANAGER, role: 'inventory' }).some((entry) => entry.pageKey === 'training.library'));
});

test('strict bounded filters reject missing month, aliases and injected object keys', async () => {
    const { readers, calls } = fixture();
    for (const filters of [
        {}, { ...FILTERS, month: '2026-13' }, { ...FILTERS, tab: 'rso' },
        { ...FILTERS, search: 'a'.repeat(121) }, { ...FILTERS, role: 'super_admin' },
        { ...FILTERS, search: { $ne: null } }, { ...FILTERS, search: 'a\nb' },
        { ...FILTERS, selectedEntity: { type: 'showroom', id: '1', role: 'super_admin' } },
        { ...FILTERS, selectedEntity: { type: 'rso', id: 'E:7' } },
    ]) await assert.rejects(buildAiContext(input({ filters }), readers), { status: 400 });
    assert.equal(calls.length, 0);
    assert.throws(() => normalizeAiPageContext({ actor: CEO, pageKey: 'sales.category', filters: { routeParams: { cat: 'achievement' } } }), { status: 400 });
    assert.throws(() => normalizeAiPageContext({ actor: CEO, pageKey: 'crm.customer', filters: { routeParams: { '*': '../../secret' } } }), { status: 400 });
});

test('history context hash binds identity, current authorization and normalized filters', () => {
    const base = normalizeAiPageContext(input({ actor: { ...MANAGER, branch_ids: [2, 1] } }));
    assert.equal(base.contextKey, normalizeAiPageContext(input({ actor: { ...MANAGER, branch_ids: [1, 2, 1] }, filters: { ...FILTERS, search: '  ' } })).contextKey);
    for (const actor of [
        { ...MANAGER, sub: '9', branch_ids: [1, 2] }, { ...MANAGER, role: 'floor_manager', branch_ids: [1, 2] },
        { ...MANAGER, branch_ids: [1] }, { ...MANAGER, emp_code: '21', branch_ids: [1, 2] },
    ]) assert.notEqual(base.contextKey, normalizeAiPageContext(input({ actor })).contextKey);
    assert.notEqual(base.contextKey, normalizeAiPageContext(input({ actor: { ...MANAGER, branch_ids: [1, 2] }, filters: { ...FILTERS, month: '2026-08' } })).contextKey);
    assert.notEqual(base.contextKey, normalizeAiPageContext(input({ actor: { ...MANAGER, branch_ids: [1, 2] }, filters: { ...FILTERS, tab: 'rsos' } })).contextKey);
});

test('RSO history authorization changes on team transfer even when manager identity is unchanged', async () => {
    let members = [{ memberId: '8', key: 'E:8', branchId: 1 }];
    let financialReads = 0;
    const readers = { readTeamMembership: async () => members,
        getDashboard: async () => { financialReads += 1; throw new Error('Must not read metrics'); } };
    const request = input({ actor: MANAGER, filters: { ...FILTERS, tab: 'rsos' } });
    const first = await resolveAiPageContext(request, readers);
    const focused = { ...request, filters: { ...request.filters, selectedEntity: { type: 'rso', id: 'E:8' } } };
    await resolveAiPageContext(focused, readers);
    members = [{ memberId: '8', key: 'E:8', branchId: 2 }];
    const transferred = await resolveAiPageContext(request, readers);
    assert.notEqual(first.contextKey, transferred.contextKey);
    await assert.rejects(resolveAiPageContext(focused, readers), { status: 403 });
    assert.equal(financialReads, 0);
});

test('RSO live context and history authorization share the same fresh membership key', async () => {
    const { readers } = fixture();
    const request = input({ actor: RSO, filters: { ...FILTERS, tab: 'rsos' } });
    const resolved = await resolveAiPageContext(request, readers);
    const context = await buildAiContext(request, readers);
    assert.equal(context.contextKey, resolved.contextKey);
    assert.equal(context.authorizationRevision, resolved.authorizationRevision);
    const changedPeer = { ...readers, readTeamMembership: async () => [
        { memberId: '7', key: 'E:7', branchId: 1 }, { memberId: '99', key: 'E:99', branchId: 1 },
    ] };
    assert.equal(resolved.contextKey, (await resolveAiPageContext(request, changedPeer)).contextKey);
});

test('team authorization lookup is read-only, active-roster scoped and narrowed to own RSO when required', async () => {
    const scope = { branchIds: [1], ownRsoOnly: true, ownRsoKey: 'E:7' };
    const result = await readAiTeamMembership({ scope, query: async (sql, params) => {
        assert.match(sql, /core\.v_active_branches/);
        assert.match(sql, /e\.is_active=TRUE/);
        assert.match(sql, /LIMIT 10001/);
        assert.ok(!/salary|full_name|password|\b(UPDATE|CREATE|INSERT|DELETE)\b/i.test(sql));
        assert.deepEqual(params, [[1], '7']);
        return { rows: [{ id: 70, emp_code: '007', branch_id: 1, active_since: '2026-01-01' }] };
    } });
    assert.deepEqual(result, [{ memberId: '70', key: 'E:7', branchId: 1, activeSince: '2026-01-01' }]);
});

test('guidance-only pages bind dynamic entities without retrieving records or claiming lesson content', async () => {
    const { readers, calls } = fixture();
    const result = await buildAiContext({ actor: RSO, pageKey: 'training.resource', filters: { routeParams: { resourceId: '12' } } }, readers);
    assert.equal(result.page.mode, 'guidance');
    assert.equal(result.page.path, '/training/12');
    assert.equal(result.numericFacts.length, 0);
    assert.equal(result.calculations.length, 0);
    assert.match(result.limitations.join(' '), /No live page data or lesson content/);
    assert.equal(calls.length, 0);
    const other = normalizeAiPageContext({ actor: RSO, pageKey: 'training.resource', filters: { routeParams: { resourceId: '13' } } });
    assert.notEqual(result.contextKey, other.contextKey);
});

test('forged own-RSO and branch selections are denied before any data retrieval', async () => {
    const { readers, calls } = fixture();
    await assert.rejects(buildAiContext(input({ actor: RSO, filters: { ...FILTERS, tab: 'rsos', selectedEntity: { type: 'rso', id: 'E:8' } } }), readers), { status: 403 });
    await assert.rejects(buildAiContext(input({ actor: { ...RSO, emp_code: null }, filters: { ...FILTERS, tab: 'rsos', selectedEntity: { type: 'rso', id: 'E:7' } } }), readers), { status: 403 });
    await assert.rejects(buildAiContext(input({ actor: MANAGER, filters: { ...FILTERS, selectedEntity: { type: 'showroom', id: '2' } } }), readers), { status: 403 });
    assert.equal(calls.length, 0);
});

test('Achievement projection strips salaries, raw scheme/row fields and preserves signed values', async () => {
    const { readers } = fixture({ getDashboard: async () => ({ scheme: { id: 1, password_hash: 'SECRET', note: 'SECRET' },
        stores: [{ ...store(1), salary: 111, notes: 'SECRET', heads: { sale: head({ target: 100, actual: -50, achievement_pct: -50, raw_row: 'SECRET' }) } }] }) });
    const result = await buildAiContext(input(), readers);
    const sale = result.evidence.find((entry) => entry.metric?.slug === 'sale');
    assert.equal(sale.metric.actual, -50);
    assert.equal(sale.metric.target, 100);
    assert.equal(result.calculations.find((entry) => entry.head === 'sale').remaining, 150);
    assert.ok(result.numericFacts.some((fact) => fact.id === 'showroom_1_sale_actual' && fact.value === -50));
    assert.ok(result.numericFacts.every((fact) => result.evidence.some((entry) => entry.id === fact.evidenceId)));
    const serialized = JSON.stringify(result);
    for (const secret of ['SECRET', 'password_hash', 'salary', 'multiple', 'raw_row']) assert.ok(!serialized.includes(secret));
});

test('roster retains absent, not-trading, pre-opening and verified-zero branches separately', async () => {
    const { readers } = fixture({
        rosterFor: async () => [branch(1), branch(2), branch(3, null), branch(4, '2026-09-25'), branch(5)],
        getDashboard: async () => ({ scheme: { id: 1 }, stores: [store(1, { sale: head({ actual: 0 }) }), store(2), store(3), store(4)] }),
        readCoverage: async () => ({ branches: { 1: sources(), 2: { sales: { complete: false } }, 3: sources(), 4: sources() }, rso: sources() }),
    });
    const result = await buildAiContext(input(), readers);
    const metric = (id) => result.evidence.find((entry) => entry.entity?.id === id && entry.metric?.slug === 'sale').metric;
    assert.equal(metric('1').actual, 0);
    assert.equal(metric('1').status, 'covered_zero');
    assert.equal(metric('2').actual, null);
    assert.equal(metric('2').target, 1_000_000);
    assert.equal(metric('2').achievementPct, null);
    assert.equal(metric('3').status, 'not_trading');
    assert.equal(metric('3').actual, null);
    assert.equal(metric('4').status, 'pre_opening');
    assert.equal(metric('4').actual, null);
    assert.equal(metric('5').targetStatus, 'not_set');
    assert.ok(!result.numericFacts.some((fact) => /^showroom_[2345]_sale_(actual|daily_sales|achievement)$/.test(fact.id)));
});

test('ratio configuration remains visible but derived targets and effort are masked with missing sales', async () => {
    const { readers } = fixture({
        getDashboard: async () => ({ scheme: { id: 1 }, stores: [store(1, { diamond: head({ is_ratio: true, param: 10, target: 60000, actual: 1000, actual_ratio: 1 }) })] }),
        readCoverage: async () => ({ branches: {}, rso: {} }),
    });
    const result = await buildAiContext(input(), readers);
    const metric = result.evidence.find((entry) => entry.metric?.slug === 'diamond').metric;
    assert.equal(metric.target, null);
    assert.equal(metric.configuredRatio, 10);
    assert.equal(metric.actual, null);
    assert.equal(metric.actualRatio, null);
    assert.equal(result.calculations.find((entry) => entry.head === 'diamond').status, 'ratio_target');
});

test('RSO scope rechecks current membership, removes other people and does not substitute branch coverage', async () => {
    const { readers } = fixture({
        getDashboard: async () => ({ scheme: { id: 1 }, rsos: [rso('E:7'), rso('E:8'), rso('E:9')] }),
        readRsoAssignments: async () => [{ key: 'E:7', branchId: 1 }, { key: 'E:8', branchId: 1 }, { key: 'E:9', branchId: 2 }],
        readCoverage: async () => ({ branches: { 1: sources() }, rso: { sales: { complete: false } } }),
    });
    const result = await buildAiContext(input({ actor: RSO, filters: { ...FILTERS, tab: 'rsos' } }), readers);
    const entities = result.evidence.filter((entry) => entry.entity);
    assert.ok(entities.every((entry) => entry.entity.id === 'E:7'));
    assert.equal(entities[0].metric.actual, null);
    assert.equal(entities[0].entity.label, 'Your performance');
    assert.ok(!JSON.stringify(result).includes('55555'));
    const manager = await buildAiContext(input({ actor: MANAGER, filters: { ...FILTERS, tab: 'rsos' } }), readers);
    assert.ok(!manager.evidence.some((entry) => entry.entity?.id === 'E:9'));
});

test('empty scope, selected unavailable entity and no scheme have explicit outcomes', async () => {
    const empty = fixture({ rosterFor: async () => [] });
    const noScope = await buildAiContext(input({ actor: { ...MANAGER, branch_ids: [] } }), empty.readers);
    assert.equal(noScope.numericFacts.length, 0);
    assert.equal(empty.calls.length, 0);
    assert.match(noScope.limitations.join(' '), /No active roster/);
    const { readers } = fixture({ getDashboard: async () => ({ scheme: null, stores: [], rsos: [] }) });
    const noScheme = await buildAiContext(input(), readers);
    assert.equal(noScheme.numericFacts.length, 0);
    assert.match(noScheme.limitations.join(' '), /No target scheme/);
    await assert.rejects(buildAiContext(input({ filters: { ...FILTERS, tab: 'rsos', selectedEntity: { type: 'rso', id: 'E:8' } } }), readers), { status: 403 });
});

test('search and selected entity narrow evidence; bounded rows never claim full network totals', async () => {
    const allBranches = Array.from({ length: 12 }, (_, index) => branch(index + 1));
    const { readers } = fixture({
        rosterFor: async () => allBranches,
        getDashboard: async () => ({ scheme: { id: 1 }, stores: allBranches.map((entry) => store(entry.id)) }),
        readCoverage: async () => ({ branches: Object.fromEntries(allBranches.map((entry) => [entry.id, sources()])), rso: sources() }),
    });
    const bounded = await buildAiContext(input(), readers);
    assert.equal(new Set(bounded.evidence.filter((entry) => entry.entity).map((entry) => entry.entity.id)).size, 10);
    assert.match(bounded.limitations.join(' '), /not a complete network subtotal/);
    const focused = await buildAiContext(input({ filters: { ...FILTERS, selectedEntity: { type: 'showroom', id: '12' } } }), readers);
    assert.ok(focused.evidence.filter((entry) => entry.entity).every((entry) => entry.entity.id === '12'));
    const searched = await buildAiContext(input({ filters: { ...FILTERS, search: 'Branch 12' } }), readers);
    assert.ok(searched.evidence.filter((entry) => entry.entity).every((entry) => entry.entity.id === '12'));
});

test('coverage reader uses fixed read-only SQL, scope params, active_since and independent source failure', async () => {
    const calls = [];
    const query = async (sql, params) => {
        calls.push({ sql, params });
        assert.match(sql, /core\.v_active_branches/);
        assert.match(sql, /active_since/);
        assert.ok(!/\b(CREATE|UPDATE|INSERT|DELETE|ALTER|DROP|CALL)\b/i.test(sql));
        assert.deepEqual(params, ['2026-09-01', '2026-09-21', [1], null]);
        if (sql.includes('kitty.branch_day_sync')) {
            assert.match(sql, /r\.active_since <= \$1::date/);
            throw new Error('missing optional table');
        }
        if (sql.includes('collections.branch_day_sync')) assert.match(sql, /p\.collection_date < r\.active_since/);
        return { rows: [{ branch_id: 1, complete: true, synced_at: NOW,
            rso_complete: false, rso_synced_at: NOW }, { branch_id: 99, complete: true }] };
    };
    const result = await readAiTargetCoverage({ query, period: { from: '2026-09-01', through: '2026-09-21' }, branchIds: [1], now: NOW });
    assert.equal(calls.length, 3);
    assert.equal(result.branches[1].sales.complete, true);
    assert.equal(result.branches[99], undefined);
    assert.equal(result.rso.sales.complete, false);
    assert.deepEqual(result.unavailableSources, ['kitty']);
    assert.equal(result.rso.kitty.complete, false);
    await readAiTargetCoverage({ query, period: { through: null }, branchIds: [1] });
    assert.equal(calls.length, 3);
});

test('fresh RSO assignment lookup only selects the bounded employee keys', async () => {
    const result = await readAiRsoAssignments({ keys: ['E:7', 'E:7', 'invalid'], query: async (sql, params) => {
        assert.match(sql, /^SELECT emp_code, branch_id/);
        assert.match(sql, /is_active=TRUE/);
        assert.ok(!/\b(UPDATE|INSERT|CREATE|DELETE)\b/i.test(sql));
        assert.deepEqual(params, [['7']]);
        return { rows: [{ emp_code: '007', branch_id: 1 }] };
    } });
    assert.deepEqual(result, [{ key: 'E:7', branchId: 1 }]);
});

test('current-period freshness masks stale or future-dated source evidence; closed periods do not age out', async () => {
    let syncStamp = '2026-09-21T04:00:00.000Z';
    const query = async () => ({ rows: [{ branch_id: 1, complete: true, synced_at: syncStamp,
        rso_complete: true, rso_synced_at: syncStamp }] });
    const args = { query, period: { from: '2026-09-01', through: '2026-09-21' }, branchIds: [1], now: NOW };
    const stale = await readAiTargetCoverage(args);
    assert.equal(stale.branches[1].sales.complete, false);
    assert.equal(stale.branches[1].sales.status, 'stale');
    assert.equal(stale.branches[1].sales.syncedAt, syncStamp);
    assert.equal(stale.rso.sales.status, 'stale');
    syncStamp = '2026-09-21T05:30:00.000Z';
    assert.equal((await readAiTargetCoverage(args)).branches[1].sales.complete, true);
    syncStamp = '2026-09-21T08:00:00.000Z';
    assert.equal((await readAiTargetCoverage(args)).branches[1].sales.status, 'stale');
    syncStamp = '2026-08-31T06:00:00.000Z';
    const historic = await readAiTargetCoverage({ ...args, period: { from: '2026-08-01', through: '2026-08-31' } });
    assert.equal(historic.branches[1].sales.complete, true);
    const { readers } = fixture({ readCoverage: async () => stale });
    const context = await buildAiContext(input(), readers);
    const sale = context.evidence.find((entry) => entry.metric?.slug === 'sale');
    assert.equal(sale.metric.actual, null);
    assert.equal(sale.metric.status, 'source_stale');
    assert.ok(!context.numericFacts.some((fact) => fact.id === 'showroom_1_sale_actual'));
    assert.equal(context.calculations.find((entry) => entry.head === 'sale').dailySales, null);
});

test('optional-source failures and mismatched dashboard zeros are withheld; independently verified zero remains zero', async () => {
    for (const verification of ['failed', 'missing', 'mismatch', 'zero']) {
        const { readers } = fixture({
            getDashboard: async () => ({ scheme: { id: 1 }, stores: [store(1, { kitty: head({ actual: 0, achievement_pct: 0 }) })] }),
            readSupplementalActuals: async () => {
                if (verification === 'failed') throw new Error('SECRET optional table failure');
                return verification === 'missing' ? {} : { 'showroom:1:kitty': verification === 'zero' ? 0 : 25000 };
            },
        });
        const context = await buildAiContext(input(), readers);
        const kitty = context.evidence.find((entry) => entry.metric?.slug === 'kitty').metric;
        const sale = context.evidence.find((entry) => entry.metric?.slug === 'sale').metric;
        assert.equal(sale.actual, 600000);
        assert.equal(kitty.actual, verification === 'zero' ? 0 : null);
        assert.equal(kitty.coverage, verification === 'zero');
        assert.equal(kitty.status, verification === 'zero' ? 'covered_zero' : 'source_incomplete');
        assert.equal(kitty.achievementPct, verification === 'zero' ? 0 : null);
        assert.equal(context.numericFacts.some((fact) => fact.id === 'showroom_1_kitty_actual'), verification === 'zero');
        if (verification !== 'zero') assert.equal(context.calculations.find((entry) => entry.head === 'kitty').dailySales, null);
        assert.ok(!JSON.stringify(context).includes('SECRET'));
    }
});

test('supplemental verification receives only authorized, filtered and bounded entities; never substitutes its actual', async () => {
    let verifiedRows;
    const { readers } = fixture({
        getDashboard: async () => ({ scheme: { id: 1 }, rsos: ['E:7', 'E:8'].map((key) => rso(key, 1,
            { heads: { sale: head(), kitty: head({ actual: 100 }), collection: head({ actual: 0 }) } })) }),
        readRsoAssignments: async () => [{ key: 'E:7', branchId: 1 }, { key: 'E:8', branchId: 1 }],
        readSupplementalActuals: async ({ rows }) => {
            verifiedRows = rows;
            return { 'rso:E:7:kitty': 101, 'rso:E:7:collection': 0 };
        },
    });
    const context = await buildAiContext(input({ actor: RSO, filters: { ...FILTERS, tab: 'rsos' } }), readers);
    assert.deepEqual(verifiedRows.map((row) => row.entity.id), ['E:7']);
    assert.equal(context.evidence.find((entry) => entry.metric?.slug === 'kitty').metric.actual, null);
    assert.equal(context.evidence.find((entry) => entry.metric?.slug === 'collection').metric.actual, 0);
    assert.ok(!context.numericFacts.some((fact) => fact.value === 101));
    assert.ok(!JSON.stringify(verifiedRows).includes('salary'));
});

test('supplemental reader uses source-equivalent fixed SQL, exact entity keys and independent source failure', async () => {
    const calls = [];
    const rows = [{ entity: { type: 'rso', id: 'E:7' }, heads: [
        { slug: 'kitty', coverage: true }, { slug: 'collection', coverage: true },
    ] }, { entity: { type: 'rso', id: 'E:8' }, heads: [{ slug: 'kitty', coverage: false }] }];
    const period = { from: '2026-09-01', through: '2026-09-21' };
    const query = async (sql, params) => {
        calls.push(sql);
        assert.match(sql, /WITH wanted AS \(SELECT unnest\(\$2::text\[\]\)/);
        assert.match(sql, /p\.rso_key=w\.entity_id/);
        assert.ok(!/\b(CREATE|UPDATE|INSERT|DELETE|ALTER|DROP|CALL)\b/i.test(sql));
        assert.deepEqual(params, ['2026-09-01', ['E:7']]);
        if (sql.includes('kitty.monthly_performance')) {
            assert.match(sql, /SUM\(p\.new_value_total\)/);
            throw new Error('kitty unavailable');
        }
        assert.match(sql, /SUM\(p\.collection_value\)/);
        return { rows: [{ entity_id: 'E:7', actual: 0 }, { entity_id: 'E:99', actual: 99999 }] };
    };
    assert.deepEqual(await readAiSupplementalActuals({ query, period, rows }), { 'rso:E:7:collection': 0 });
    assert.equal(calls.length, 2);
    await readAiSupplementalActuals({ query, period: { ...period, through: null }, rows });
    assert.equal(calls.length, 2);
});

test('data-read failure returns a safe service error without database details', async () => {
    const { readers } = fixture({ getDashboard: async () => { throw new Error('SECRET connection info'); } });
    await assert.rejects(buildAiContext(input(), readers), (error) => {
        assert.equal(error.status, 503);
        assert.equal(error.code, 'AI_DATA_UNAVAILABLE');
        assert.equal(error.expose, true);
        assert.ok(!error.message.includes('SECRET'));
        return true;
    });
});

/* The model must be able to name the selected month. Grounding rejects any
   literal digit in prose, so without an approved placeholder a correct answer
   that merely says "September 2026" is thrown away. Live Gemini answers failed
   this way on roughly 60% of Achievement questions before the fact existed. */
test('the selected period is an approved text fact only when business facts exist', async () => {
    const { readers } = fixture();
    const live = await buildAiContext(input(), readers);
    const period = live.numericFacts.find((entry) => entry.id === 'selected_period_label');
    assert.ok(period, 'a live Achievement context publishes the period label');
    assert.equal(period.formattedValue, 'September 2026');
    assert.equal(period.unit, 'text');
    assert.equal(period.value, null);
    assert.ok(live.evidence.some((entry) => entry.id === period.evidenceId && entry.source === 'page_filters'));
    assert.ok(live.numericFacts.filter((entry) => entry.id === 'selected_period_label').length === 1);

    // Real showrooms carry digits in their names (N18). Without an approved name
    // fact the model cannot lawfully say which record it means, because literal
    // digits are rejected, and every answer naming that record is discarded.
    const name = live.numericFacts.find((entry) => entry.id.startsWith('name_'));
    assert.ok(name, 'each included record publishes its display name');
    assert.equal(name.unit, 'text');
    assert.equal(name.value, null);
    assert.equal(name.formattedValue, 'Branch 1');
    assert.ok(live.evidence.some((entry) => entry.id === name.evidenceId));
    const names = live.numericFacts.filter((entry) => entry.id.startsWith('name_'));
    assert.equal(names.length, new Set(names.map((entry) => entry.id)).size, 'one name fact per record');

    // Nothing to report must still publish no facts whatsoever.
    const { readers: empty } = fixture({ getDashboard: async () => ({ scheme: null, stores: [], rsos: [] }) });
    const noScheme = await buildAiContext(input(), empty);
    assert.equal(noScheme.numericFacts.length, 0);
    assert.ok(!noScheme.evidence.some((entry) => entry.id === 'selected_period'));

    const { readers: noRoster } = fixture({ rosterFor: async () => [] });
    const noScope = await buildAiContext(input({ actor: { ...MANAGER, branch_ids: [] } }), noRoster);
    assert.equal(noScope.numericFacts.length, 0);
    assert.ok(!noScope.evidence.some((entry) => entry.id === 'selected_period'));
});

/* A branch that never sells fails the GLOBAL completeness check forever, which
   withholds every representative figure on a perfectly synchronised day. The
   exclusion is owner-declared, applies only to the global aggregate, and must
   never remove a branch from the roster itself. */
test('non-selling branches are excluded from global completeness only, never from the roster', async () => {
    let globalSql = '';
    let params = null;
    const query = async (sql, values) => {
        globalSql = sql; params = values;
        return { rows: [{ branch_id: 1, complete: true, synced_at: NOW, rso_complete: true, rso_synced_at: NOW }] };
    };
    const result = await readAiTargetCoverage({ query, period: { from: '2026-09-01', through: '2026-09-21' },
        branchIds: null, now: NOW, nonSellingBranches: ['KHO'] });
    assert.deepEqual(params, ['2026-09-01', '2026-09-21', null, ['KHO']]);
    // Only the global aggregate filters; the per-branch roster CTE must not.
    assert.match(globalSql, /all_sources AS \([\s\S]*?code = ANY\(\$4::text\[\]\)/);
    assert.ok(!/FROM roster r[\s\S]*?\$4::text\[\]/.test(globalSql.split('all_sources')[0]),
        'the roster projection never filters on the non-selling list');
    assert.equal(result.rso.sales.complete, true);

    // An empty or absent list must send NULL so the aggregate skips nothing.
    for (const list of [[], null, undefined]) {
        await readAiTargetCoverage({ query, period: { from: '2026-09-01', through: '2026-09-21' },
            branchIds: null, now: NOW, nonSellingBranches: list });
        assert.equal(params[3], null);
    }

    // The reader itself accepts only well-formed codes and never throws.
    const reader = async (value) => readAiNonSellingBranches({ query: async () => ({ rows: value === null ? [] : [{ value }] }) });
    assert.deepEqual(await reader('KHO'), ['KHO']);
    assert.deepEqual(await reader(' kho , MC3 ,KHO'), ['KHO', 'MC3']);
    assert.deepEqual(await reader("KHO';DROP TABLE x--"), []);
    assert.deepEqual(await reader(''), []);
    assert.deepEqual(await reader(null), []);
    assert.deepEqual(await readAiNonSellingBranches({ query: async () => { throw new Error('no table'); } }), []);
});
