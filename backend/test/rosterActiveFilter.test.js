/* W2-10 — roster reads in the 24 audited services.
 *
 * Production core.v_active_branches exposes is_active but applies no WHERE
 * (db/migrations/2026_08_19_branch_roster.sql). A read that treats it as the
 * roster (list, count, completeness, healer queue, report or authorization
 * scope) must state is_active = TRUE itself (AGENTS.md rules 26-32). A join
 * that only resolves a past record's branch must not, and says HISTORICAL.
 *
 *  1. A source audit classifies every core.v_active_branches / core.branches
 *     read in the 24 files and fails on an unclassified or uncounted read.
 *  2. Offline fixtures run the real services against a fake pool that applies
 *     only the roster predicates each statement states, with one closed
 *     showroom (OLD) and one registered, not-yet-trading showroom (NEW).
 *  3. When ROSTER_ACTIVE_TEST_URL names a fresh, empty loopback database, the
 *     seven healer detectors, workers and queue lists also run on PostgreSQL
 *     with the production-shaped view. */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';
import * as salesHealing from '../src/services/salesHealing.service.js';
import * as paymentsHealing from '../src/services/paymentsHealing.service.js';
import * as kittyHealing from '../src/services/kittyHealing.service.js';
import * as collectionsHealing from '../src/services/collectionsHealing.service.js';
import * as ledgerHealing from '../src/services/ledgerHealing.service.js';
import * as schemeCallingHealing from '../src/services/schemeCallingHealing.service.js';
import * as crmHealing from '../src/services/crmHealing.service.js';
import { replaceDay as replacePaymentsDay, replaceMonth as replacePaymentsMonth } from '../src/services/paymentsStorage.service.js';
import { computeLedgerForDate } from '../src/services/ledgerStorage.service.js';
import { syncSchemeCallingSource } from '../src/services/schemeCallingSource.service.js';
import { invalidateRoster, relinkAllBranches, relinkBranch, rosterFor } from '../src/services/branchRoster.service.js';
import { reportingSelection } from '../src/services/reportingScope.service.js';
import { legacyBranchOfficeMappings } from '../src/services/legacyBranchOfficeMappings.service.js';
import { paymentBillCtes } from '../src/services/paymentBillContract.js';
import { listShowrooms, transactionsList } from '../src/services/paymentsInsights.service.js';
import { stockAllBranches } from '../src/services/reports.service.js';
import { rsoAuditSummary } from '../src/services/salesAudit.service.js';
import { categoryInsights, deadStockList, overviewBranchList, overviewInsights, showroomList } from '../src/services/insights.service.js';

const disposable = await requireDisposableUrl('ROSTER_ACTIVE_TEST_URL', /^sunaar_roster_active_test_[a-z0-9_]+$/, { appPool: pool });
after(async () => {
    if (!disposable.enabled) return;
    await pool.end();
    await disposable.close();
});

/* ─── Fixture roster ────────────────────────────────────────────────────── */

const ROSTER = Object.freeze([
    { id: 1, code: 'CHK', name: 'Trading showroom', city: 'Fixture city', is_active: true, active_since: '2022-03-31' },
    { id: 8, code: 'N18', name: 'Newly opened showroom', city: 'Fixture city', is_active: true, active_since: '2026-08-15' },
    { id: 9, code: 'NEW', name: 'Registered showroom', city: 'Fixture city', is_active: true, active_since: null },
    { id: 12, code: 'OLD', name: 'Closed showroom', city: 'Fixture city', is_active: false, active_since: '2021-01-01' },
]);
const branch = (code) => ROSTER.find((row) => row.code === code);
const CLOSED = branch('OLD');
const REGISTERED = branch('NEW');
const ACTIVE_CODES = ['CHK', 'N18', 'NEW'];
/* A warehouse (sells = FALSE, like KHO: migration 2026_09_28_branch_sells.sql) is on the active
   roster but never sells. Added 2026-09-24 for the fixtures that cover roster membership where
   selling reads (payments, sales audit) must drop it and stock reads must keep it. The shared
   ROSTER stays warehouse-free so the healer fixtures keep their original premise. */
const WAREHOUSE = Object.freeze({ id: 15, code: 'WHS', name: 'Central warehouse', city: 'Fixture city', is_active: true, active_since: '2020-01-01', sells: false });
const ROSTER_WITH_WAREHOUSE = Object.freeze([...ROSTER, WAREHOUSE]);
const admin = { role: 'admin', sub: 7, full_name: 'Fixture reviewer' };
const codesOf = (rows) => rows.map((row) => row.code);

/* ─── SQL clause helpers ────────────────────────────────────────────────── */

// SQL keywords are upper case in these services; prose comments say "from".
const ROSTER_READS = /\b(?:FROM|JOIN)\s+core\.(?:v_active_branches|branches)\b/g;
const ROSTER_PREDICATE = /\bis_active\s*(?:=\s*TRUE|IS NOT TRUE)\b/i;
const firstRosterRead = (sql) => sql.search(/\b(?:FROM|JOIN)\s+core\.(?:v_active_branches|branches)\b/);

/** The clause a roster read belongs to: its FROM/JOIN up to the next JOIN,
 *  GROUP BY, ORDER BY, ON CONFLICT or the end of the SQL string. */
const statementWindow = (text, index) => {
    const head = /^(?:FROM|JOIN)\s+core\.\w+/.exec(text.slice(index))[0];
    const rest = text.slice(index + head.length, index + head.length + 500);
    const stop = rest.search(/\bJOIN\b|\bGROUP BY\b|\bORDER BY\b|\bON CONFLICT\b|`|'[);]/);
    return head + (stop < 0 ? rest : rest.slice(0, stop));
};

/** Roster rows a read returns, narrowed only by what its own clause states. */
const rosterRowsFor = (sql, params = [], index = firstRosterRead(sql), roster = ROSTER) => {
    const clause = statementWindow(sql, index);
    let rows = [...roster];
    if (/\bis_active\s*=\s*TRUE\b/i.test(clause)) rows = rows.filter((row) => row.is_active === true);
    // Only the stated predicate drops a warehouse; a row without the flag is a showroom (column default TRUE).
    if (/\bsells\s*=\s*TRUE\b/i.test(clause)) rows = rows.filter((row) => row.sells !== false);
    if (/\bactive_since IS NOT NULL\b/i.test(clause)) rows = rows.filter((row) => row.active_since !== null);
    const openedBy = /\bactive_since\s*<=\s*\$(\d+)::date/i.exec(clause);
    if (openedBy) rows = rows.filter((row) => row.active_since !== null && row.active_since <= params[Number(openedBy[1]) - 1]);
    const scoped = /\bid\s*=\s*ANY\(\$(\d+)::int\[\]\)/i.exec(clause);
    const scope = scoped ? params[Number(scoped[1]) - 1] : null;
    if (Array.isArray(scope)) rows = rows.filter((row) => scope.map(Number).includes(row.id));
    return rows;
};

const result = (rows = [], rowCount = rows.length) => ({ rows, rowCount });

/** Replace the shared pool for one fixture. `answer(sql, params)` returns a
 *  result for statements it recognises; anything else is an empty result. */
const withFakePool = async (answer, work) => {
    const calls = [];
    const original = { query: pool.query, connect: pool.connect };
    const query = async (sql, params = []) => {
        const text = String(typeof sql === 'string' ? sql : sql?.text ?? '');
        calls.push({ sql: text, params });
        return (await answer(text, params)) ?? result();
    };
    pool.query = query;
    pool.connect = async () => ({ query, release: () => {} });
    try { return await work(calls); } finally {
        pool.query = original.query;
        pool.connect = original.connect;
    }
};

/* ─── 1. Source audit ───────────────────────────────────────────────────── */

const AUDITED = {
    'account.service.js': { roster: 0, historical: 1 },
    'advanceOrdersDetail.service.js': { roster: 0, historical: 1 },
    'advanceOrdersStorage.service.js': { roster: 0, historical: 1 },
    // 2 -> 3 on 2026-09-24: SELLING_ROSTER_SQL (is_active = TRUE AND sells = TRUE) is a new filtered read.
    'branchRoster.service.js': { roster: 3, historical: 1 },
    'collectionsHealing.service.js': { roster: 3, historical: 0 },
    'collectionsStorage.service.js': { roster: 0, historical: 1 },
    'crmDataFill.service.js': { roster: 0, historical: 5 },
    'crmHealing.service.js': { roster: 3, historical: 0 },
    'insights.service.js': { roster: 0, historical: 1 },
    'kittyHealing.service.js': { roster: 3, historical: 0 },
    'ledgerHealing.service.js': { roster: 3, historical: 0 },
    'ledgerStorage.service.js': { roster: 1, historical: 0 },
    'legacyBranchOfficeMappings.service.js': { roster: 1, historical: 0 },
    'paymentBillContract.js': { roster: 1, historical: 0 },
    'paymentsHealing.service.js': { roster: 3, historical: 0 },
    'paymentsInsights.service.js': { roster: 2, historical: 0 },
    'paymentsStorage.service.js': { roster: 0, historical: 1 },
    'reportingScope.service.js': { roster: 1, historical: 0 },
    'reports.service.js': { roster: 1, historical: 0 },
    'salesAudit.service.js': { roster: 1, historical: 1 },
    'salesHealing.service.js': { roster: 3, historical: 0 },
    'salesStorage.service.js': { roster: 1, historical: 1 },
    'schemeCallingHealing.service.js': { roster: 3, historical: 0 },
    'schemeCallingSource.service.js': { roster: 4, historical: 1 },
};

test('every roster read in the 24 audited services is ROSTER (filtered) or HISTORICAL (commented)', async () => {
    assert.equal(Object.keys(AUDITED).length, 24);
    for (const [file, expected] of Object.entries(AUDITED)) {
        const source = await readFile(new URL(`../src/services/${file}`, import.meta.url), 'utf8');
        const found = { roster: 0, historical: 0 };
        for (const match of source.matchAll(ROSTER_READS)) {
            const clause = statementWindow(source, match.index);
            const label = `${file}: ${clause.replace(/\s+/g, ' ').slice(0, 140)}`;
            if (ROSTER_PREDICATE.test(clause)) { found.roster += 1; continue; }
            const preceding = source.slice(0, match.index).split('\n').slice(-10).join('\n');
            assert.match(preceding, /HISTORICAL/, `unclassified roster read — filter is_active or mark it HISTORICAL: ${label}`);
            assert.doesNotMatch(clause, /is_active/i, `a HISTORICAL join must not filter: ${label}`);
            found.historical += 1;
        }
        assert.deepEqual(found, expected, `${file} roster read count changed; classify the new read`);
        // An unqualified name resolves to core.branches through search_path and would escape this audit.
        assert.doesNotMatch(source, /\b(?:FROM|JOIN)\s+(?:v_active_branches|branches)\b/, `${file} must schema-qualify branch reads`);
    }
});

/* ─── 2a. Healer families (offline) ─────────────────────────────────────── */

const HEALERS = [
    { name: 'sales', service: salesHealing, queue: 'sales.branch_heal_queue' },
    { name: 'payments', service: paymentsHealing, queue: 'payments.branch_heal_queue' },
    { name: 'kitty', service: kittyHealing, queue: 'kitty.branch_heal_queue' },
    { name: 'collections', service: collectionsHealing, queue: 'collections.branch_heal_queue' },
    { name: 'ledger', service: ledgerHealing, queue: 'analytics.ledger_branch_heal_queue' },
    { name: 'scheme-calling', service: schemeCallingHealing, queue: 'kitty.scheme_calling_heal_queue' },
    { name: 'crm', service: crmHealing, queue: 'crm.branch_heal_queue' },
];
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const cellFor = (row, status = 'pending') => {
    const day = new Date('2026-09-01T00:00:00Z');
    return { sale_date: day, invoice_date: day, ledger_date: day, branch_code: row.code,
        _branch_id: row.id, branch_id: row.id, status, attempt_count: 0 };
};

/** Queue rows a heal-queue read returns: every stored cell, unless the
 *  statement joins the roster; then only the predicates of that join apply. */
const visibleCells = (sql, cells) => {
    const index = sql.search(/\bJOIN\s+core\.v_active_branches\b/);
    if (index < 0) return cells;
    const clause = statementWindow(sql, index);
    return cells.filter((cell) => {
        const row = ROSTER.find((candidate) => candidate.id === cell.branch_id);
        if (/\bis_active\s*=\s*TRUE\b/i.test(clause) && row.is_active !== true) return false;
        if (/\bactive_since IS NOT NULL\b/i.test(clause) && row.active_since === null) return false;
        return true;
    });
};

/** A healer's tables: every roster branch the detector admits is live and has
 *  a missing cell; the queue already holds `cells`. */
const healerDatabase = (healer, cells) => (sql, params) => {
    const queue = escapeRegExp(healer.queue);
    if (new RegExp(`INSERT INTO ${queue}\\b`).test(sql)) {
        return result(rosterRowsFor(sql, params).map((row) => cellFor(row)));
    }
    if (new RegExp(`FROM ${queue} q\\b`).test(sql)) {
        const visible = visibleCells(sql, cells).map((cell) => /q\.sale_date::text AS sale_date/.test(sql)
            ? { ...cell, sale_date: cell.sale_date.toISOString().slice(0, 10) } : cell);
        const counted = /COUNT\(\*\)::int AS (n|count)\b/.exec(sql);
        if (!counted) return result(visible);
        const totals = new Map();
        for (const cell of visible) totals.set(cell.status, (totals.get(cell.status) || 0) + 1);
        return result([...totals].map(([status, total]) => ({ status, [counted[1]]: total })));
    }
    return undefined;
};

test('each healer family queues, works and counts only active, opened showrooms (offline fixture)', async (t) => {
    for (const healer of HEALERS) {
        await t.test(healer.name, async () => {
            await withFakePool(healerDatabase(healer, []), async (calls) => {
                const detected = await healer.service.detectAndQueueMissing();
                const detect = calls.find((call) => new RegExp(`INSERT INTO ${escapeRegExp(healer.queue)}\\b`).test(call.sql));
                assert.ok(detect, 'the detector queues through one roster-driven statement');
                assert.match(statementWindow(detect.sql, firstRosterRead(detect.sql)), /\bis_active\s*=\s*TRUE\b/i);
                const today = healer.name === 'scheme-calling' ? detect.params[0] : null;
                const expected = ROSTER.filter((row) => row.is_active && row.active_since !== null && (!today || row.active_since <= today));
                assert.ok(expected.some((row) => row.code === 'CHK'));
                assert.equal(detected.queued, expected.length, 'a closed or not-yet-trading showroom is never queued');
                if (detected.branches) assert.ok(!detected.branches.some((row) => row.branch_id === CLOSED.id));
            });

            // A closed and a registered showroom's cells are due, but neither is worked.
            await withFakePool(healerDatabase(healer, [cellFor(CLOSED), cellFor(REGISTERED)]), async (calls) => {
                const processed = await healer.service.processHealQueue();
                assert.equal(processed.attempts, 0);
                assert.equal(processed.stuck, 0);
                // The due read (a pre-pass such as crm's prune can also name the queue).
                const due = calls.find((call) => new RegExp(`FROM ${escapeRegExp(healer.queue)} q\\b`).test(call.sql)
                    && /next_attempt_at <= NOW\(\)/.test(call.sql));
                assert.ok(due, 'the worker reads due cells');
                assert.match(statementWindow(due.sql, due.sql.search(/\bJOIN\s+core\.v_active_branches\b/)), /\bis_active\s*=\s*TRUE\b/i);
                assert.ok(!calls.some((call) => /status\s*=\s*'stuck'/i.test(call.sql)), 'no cell is escalated');
            });

            // Sync Health lists and counts the active cell only.
            await withFakePool(healerDatabase(healer, [cellFor(branch('CHK')), cellFor(CLOSED), cellFor(REGISTERED)]), async () => {
                if (healer.service.listHealQueue) {
                    const listed = await healer.service.listHealQueue({ status: 'all' });
                    // crm's diagnostics list returns its rows only (no counts).
                    const rows = Array.isArray(listed) ? listed : listed.rows;
                    assert.deepEqual(rows.map((row) => row.branch_id), [1]);
                    if (!Array.isArray(listed)) assert.deepEqual(listed.counts, { pending: 1, healed: 0, stuck: 0 });
                } else {
                    const status = await healer.service.healingStatus();
                    assert.deepEqual(status.rows.map((row) => row.branch_id), [1]);
                    assert.deepEqual(status.summary, [{ status: 'pending', count: 1 }]);
                }
            });
        });
    }
});

/* ─── 2b. Completeness checks (offline) ─────────────────────────────────── */

test('ledger completeness never names, logs or queues a closed showroom as missing', async () => {
    await withFakePool((sql, params) => {
        if (/AS open_rows/.test(sql)) return result([{ open_rows: '4', close_rows: '4', close_branches: '1' }]);
        if (/FROM sales\.sync_log/.test(sql)) return result([{ ok: 1 }]);
        if (/FROM core\.v_active_branches v/.test(sql)) return result(rosterRowsFor(sql, params).map(({ id, code }) => ({ id, code })));
        if (/INSERT INTO analytics\.ledger_sync_log/.test(sql)) return result([{ id: 71 }]);
        return undefined;
    }, async (calls) => {
        const warn = console.warn;
        console.warn = () => {};
        let built;
        try { built = await computeLedgerForDate('2026-09-10', { source: 'fixture' }); } finally { console.warn = warn; }
        const read = calls.find((call) => /FROM core\.v_active_branches v/.test(call.sql));
        assert.match(statementWindow(read.sql, firstRosterRead(read.sql)), /\bv\.is_active = TRUE\b/);
        assert.deepEqual(codesOf(built.missing_branches), ['CHK', 'N18']);
        const log = calls.find((call) => /UPDATE analytics\.ledger_sync_log/.test(call.sql) && call.params.includes('partial'));
        assert.match(log.params[3], /CHK, N18$/);
        const queued = calls.find((call) => /INSERT INTO analytics\.ledger_branch_heal_queue/.test(call.sql));
        assert.deepEqual(queued.params, ['2026-09-10', [1, 8]]);
    });
});

test('scheme-calling sync covers, flags and tasks only the active roster; a closed showroom keeps its accounts', async () => {
    const sourceRow = (code, account) => ({
        Branch_ID: 1, Branch_Name: code, Customer_Name: 'Fixture customer', Mobile_Number: '0000000000',
        SchemeGroupId: `G-${account}`, SCHEMEACNO: `A-${account}`, Scheme_Type: 'YGS 8', Scheme_Amount: '1000',
        Enrollment_Date: '01-Jan-2026', Maturity_Date: '01-Sep-2026', Acc_CloseDate: '', Maturity_Type: 'OPEN',
        RSO_ID: 1, RSO_Name: 'FIXTURE-101', Customer_ID: `C-${account}`, Installment_Amount: 100,
        Total_Installments: 8, Paid_Installments: 1, Maturity_Amount: 800, DRAWNO: 2, DRAWDATE: '15-Feb-2026',
        Drawstatus: 'Open', GroupStatus: 'Active', LastpaymentDate: '02-Feb-2026',
    });
    await withFakePool((sql, params) => {
        if (/INSERT INTO kitty\.scheme_calling_sync_log/.test(sql)) return result([{ id: 5 }]);
        if (/FROM core\.(?:v_active_branches|branches)\b/.test(sql) && /^\s*SELECT id, code/.test(sql)) return result(rosterRowsFor(sql, params));
        return undefined;
    }, async (calls) => {
        const log = console.log;
        console.log = () => {};
        let synced;
        try {
            synced = await syncSchemeCallingSource({ source: 'fixture', now: new Date('2026-09-14T06:30:00Z'),
                fetchRows: async () => [sourceRow('CHK', 1), sourceRow('OLD', 2)] });
        } finally { console.log = log; }

        const rosterRead = calls.find((call) => /FROM core\.v_active_branches\s+WHERE is_active=TRUE/.test(call.sql));
        assert.ok(rosterRead, 'the expected set is the filtered roster');
        const resolution = calls.find((call) => /FROM core\.branches WHERE code IS NOT NULL/.test(call.sql));
        assert.doesNotMatch(resolution.sql, /is_active/, 'historical code resolution keeps closed showrooms');

        const coverage = calls.filter((call) => /INSERT INTO kitty\.scheme_calling_branch_sync/.test(call.sql));
        assert.deepEqual(coverage.map((call) => [call.params[1], call.params[3]]), [['CHK', 'covered'], ['N18', 'missing'], ['NEW', 'not_trading']]);
        const healQueue = calls.filter((call) => /INSERT INTO kitty\.scheme_calling_heal_queue/.test(call.sql));
        assert.deepEqual(healQueue.map((call) => call.params[0]), [8]);
        assert.equal(synced.status, 'partial');
        assert.deepEqual(synced.missingBranches, [{ id: 8, code: 'N18' }]);

        const accounts = calls.find((call) => /INSERT INTO kitty\.scheme_customer_accounts/.test(call.sql));
        const width = accounts.params.length / 2;
        assert.deepEqual([0, 1].map((row) => [accounts.params[row * width + 2], accounts.params[row * width + 1]]).sort(),
            [['CHK', 1], ['OLD', 12]]);

        const tasks = calls.find((call) => /INSERT INTO crm\.scheme_call_tasks/.test(call.sql));
        assert.match(tasks.sql, /roster\.is_active=TRUE/);
        const retireInactive = calls.find((call) => /UPDATE crm\.scheme_call_tasks t\s+SET source_active=FALSE, updated_at=NOW\(\)\s+FROM core\.v_active_branches roster/.test(call.sql));
        assert.match(retireInactive.sql, /roster\.is_active IS NOT TRUE\s+OR roster\.active_since IS NULL OR roster\.active_since > \$2::date/);
        const retireAbsent = calls.find((call) => /NOT EXISTS/.test(call.sql) && /UPDATE crm\.scheme_call_tasks t/.test(call.sql));
        assert.deepEqual(retireAbsent.params[1], [1, 12]);
        assert.match(retireAbsent.sql, /roster\.is_active=TRUE/);
    });
});

/* ─── 2c. Report and authorization scopes (offline) ─────────────────────── */

test('roster helpers and report scopes never offer a closed showroom; historical relinking still resolves it', async () => {
    const answer = (sql, params) => {
        if (/UPDATE .* SET _branch_id = \$2/s.test(sql)) return result([], 0);
        if (/WHERE UPPER\(TRIM\(code\)\) = \$1/.test(sql)) return result(rosterRowsFor(sql, params).filter((row) => row.code === params[0]));
        if (/FROM core\.(?:v_active_branches|branches)\b/.test(sql)) return result(rosterRowsFor(sql, params));
        return undefined;
    };
    await withFakePool(answer, async (calls) => {
        invalidateRoster();
        assert.deepEqual(codesOf(await rosterFor(admin)), ACTIVE_CODES);
        assert.deepEqual(codesOf(await rosterFor({ role: 'manager', branch_ids: [1, 12] })), ['CHK']);
        invalidateRoster();

        calls.length = 0;
        await relinkAllBranches();
        const resolved = calls.filter((call) => /SELECT id FROM core\.branches WHERE UPPER\(TRIM\(code\)\) = \$1/.test(call.sql));
        assert.deepEqual(resolved.map((call) => call.params[0]), ACTIVE_CODES);
        assert.match(calls[0].sql, /FROM core\.branches WHERE is_active = TRUE/);

        calls.length = 0;
        await relinkBranch('old');
        const relinks = calls.filter((call) => /SET _branch_id = \$2/.test(call.sql));
        assert.ok(relinks.length > 0 && relinks.every((call) => call.params[0] === 'OLD' && call.params[1] === CLOSED.id),
            'a closed showroom\'s late rows still resolve to it');
    });

    const client = { query: async (sql, params = []) => result(rosterRowsFor(sql, params)) };
    const all = await reportingSelection(admin, null, null, { client });
    assert.deepEqual(codesOf(all.roster), ACTIVE_CODES);
    const closed = await reportingSelection(admin, null, ['OLD'], { client });
    assert.equal(closed.public.valid, false);
    assert.deepEqual(closed.ids, []);
    assert.deepEqual((await reportingSelection({ role: 'manager', branch_ids: [1, 12] }, null, null, { client })).ids, [1]);

    const evidence = [{ branch_id: 1, store_code: '2-CHK' }, { branch_id: 12, store_code: '2-OLD' }, { branch_id: 8, store_code: '8-N18' }];
    const mappingClient = { query: async (sql) => {
        assert.match(statementWindow(sql, firstRosterRead(sql)), /\bb\.is_active=TRUE\b/);
        const active = ROSTER.filter((row) => row.is_active).map((row) => row.id);
        return result(evidence.filter((row) => active.includes(row.branch_id))
            .map((row) => ({ branch_id: row.branch_id, boid: Number(row.store_code.split('-')[0]) })));
    } };
    const resolve = await legacyBranchOfficeMappings({ client: mappingClient });
    assert.deepEqual(resolve(1), { boid: 2, status: 'mapped' }, 'a closed showroom\'s old office id cannot make an active one ambiguous');
    assert.deepEqual(resolve(12), { boid: null, status: 'mapping_missing' });

    const { cte } = paymentBillCtes({ from: '2026-09-01', to: '2026-09-30' }, [1]);
    assert.equal([...cte.matchAll(/FROM core\.v_active_branches rb WHERE rb\.id=\w+\._branch_id\s+AND rb\.is_active=TRUE/g)].length, 2);
});

test('payments catalog and scoped reads, stock source and sales audit resolve scope from the active roster', async () => {
    const quiet = { log: console.log, warn: console.warn };
    console.log = () => {};
    console.warn = () => {};
    try {
        const payments = [{ branch_id: 1, last_payment_date: '2026-09-01', payment_rows: 3 }, { branch_id: 12, last_payment_date: '2026-09-02', payment_rows: 9 }];
        await withFakePool((sql, params) => {
            if (/FROM payments\.v_collections p JOIN core\.v_active_branches b/.test(sql)) {
                assert.match(statementWindow(sql, firstRosterRead(sql)), /\bb\.is_active=TRUE\b/);
                return result(payments.filter((row) => params[0].includes(row.branch_id) && ROSTER.find((r) => r.id === row.branch_id).is_active));
            }
            // 2026-09-24: reportingSelection also selects sells; payments reads selling showrooms only.
            if (/SELECT id, code, name, active_since, sells\s+FROM core\.v_active_branches/.test(sql)) {
                return result(rosterRowsFor(sql, params, undefined, ROSTER_WITH_WAREHOUSE));
            }
            return undefined;
        }, async (calls) => {
            const catalog = await listShowrooms({ user: admin });
            assert.ok(!codesOf(catalog).includes(WAREHOUSE.code), 'a warehouse takes no payments and is not a payments showroom');
            assert.deepEqual(codesOf(catalog), ACTIVE_CODES);
            assert.equal(catalog.find((row) => row.code === 'CHK').payment_rows, 3);

            calls.length = 0;
            const scoped = await transactionsList({ user: { role: 'branch_manager', branch_ids: [1, 12] }, from: '2026-09-01', to: '2026-09-30' });
            assert.deepEqual(scoped.selection, { branchCodes: null, valid: true });
            const count = calls.find((call) => /SELECT COUNT\(\*\)::int AS total\s+FROM payments\.v_collections/.test(call.sql));
            assert.match(statementWindow(count.sql, firstRosterRead(count.sql)), /\breporting_branch\.is_active = TRUE\b/);
            assert.deepEqual(count.params[2], [1]);
        });

        const stop = new Error('fixture stop after the roster read');
        await withFakePool((sql, params) => {
            if (/FROM core\.v_active_branches WHERE is_active=TRUE/.test(sql)) return result(rosterRowsFor(sql, params));
            throw stop;
        }, async (calls) => {
            await assert.rejects(stockAllBranches({ bypassCache: true }, async () => assert.fail('the source is never read in this fixture')), stop);
            const [date, attempted] = calls[1].params;
            assert.deepEqual(attempted, ROSTER.filter((row) => row.is_active && row.active_since && row.active_since <= date).map((row) => String(row.id)));
            assert.ok(!attempted.includes(String(CLOSED.id)));
        });

        await withFakePool((sql, params) => {
            if (/SELECT 1 FROM sales\.system_flags/.test(sql)) return result([{ ok: 1 }]);
            if (/AS total_groups/.test(sql)) return result([{ total_groups: 0 }]);
            if (/SELECT COUNT\(\*\)::int AS total FROM items/.test(sql)) return result([{ total: 0 }]);
            if (/SELECT id, code, name, active_since, sells\s+FROM core\.v_active_branches/.test(sql)) {
                return result(rosterRowsFor(sql, params, undefined, ROSTER_WITH_WAREHOUSE));
            }
            return undefined;
        }, async (calls) => {
            const audit = await rsoAuditSummary({ user: admin, from: '2026-09-01', to: '2026-09-30' });
            assert.deepEqual(codesOf(audit.showrooms), ACTIVE_CODES, 'the sales audit lists selling showrooms: no closed one, no warehouse');
            assert.equal((await rsoAuditSummary({ user: admin, from: '2026-09-01', to: '2026-09-30', branchCodes: [WAREHOUSE.code] })).selection.valid, false,
                'a warehouse cannot be selected on the sales audit');
            assert.equal((await rsoAuditSummary({ user: admin, from: '2026-09-01', to: '2026-09-30', branchCodes: ['OLD'] })).selection.valid, false);
            const items = calls.find((call) => /AS total_groups/.test(call.sql)).sql;
            const historical = statementWindow(items, items.search(/JOIN core\.branches b ON b\.id=l\.branch_id/));
            assert.doesNotMatch(historical, /is_active/, 'captured evidence of a closed showroom still resolves');
            const roster = statementWindow(items, items.search(/JOIN core\.v_active_branches rb/));
            assert.match(roster, /\brb\.is_active=TRUE\b/);
        });
    } finally {
        console.log = quiet.log;
        console.warn = quiet.warn;
    }
});

test('stock insights label joins are HISTORICAL while the active roster decides every row in scope', async () => {
    const columns = ['NW', 'Carat', 'AGE', 'AGE_HO', 'Stock_Value', 'Product', 'KT', 'VENDERNAME', 'Mkg_Code', 'MFG_Type'];
    await withFakePool((sql, params) => {
        // 2026-09-24: reportingSelection also selects sells; stock keeps a warehouse on its roster.
        if (/SELECT id, code, name, active_since, sells\s+FROM core\.v_active_branches/.test(sql)) {
            return result(rosterRowsFor(sql, params, undefined, ROSTER_WITH_WAREHOUSE));
        }
        if (/information_schema\.columns/.test(sql)) return result(columns.map((column_name) => ({ column_name })));
        if (/to_regclass/.test(sql)) return result([{ available: false }]);
        return undefined;
    }, async (calls) => {
        // Scoped to every fixture showroom, including the closed one and (2026-09-24) a warehouse:
        // stock keeps a warehouse, which holds stock though it never sells.
        const args = { user: { role: 'manager', branch_ids: ROSTER_WITH_WAREHOUSE.map((row) => row.id) }, date: '2026-01-15', cat: 'gold-plain' };
        const branchList = await overviewBranchList(args);
        assert.deepEqual(codesOf(branchList.rows).sort(), [...ACTIVE_CODES, WAREHOUSE.code].sort());
        for (const reader of [categoryInsights, overviewInsights, showroomList, deadStockList]) await reader(args);

        const labelled = calls.filter((call) => /LEFT JOIN core\.v_active_branches b ON b\.id = ss\._branch_id/.test(call.sql));
        assert.equal(labelled.length, 5, 'five insight queries label snapshot rows');
        for (const { sql, params } of labelled) {
            assert.match(sql, /LEFT JOIN core\.v_active_branches b ON b\.id = ss\._branch_id(?!\s+AND)/, 'the label join states no extra predicate');
            assert.doesNotMatch(sql, /\bb\.is_active\b/, 'the label alias is never filtered');
            assert.match(sql, /\brb\.is_active=TRUE\b/, 'scope still carries the active roster predicate');
            assert.deepEqual(params.find(Array.isArray), ROSTER_WITH_WAREHOUSE.filter((row) => row.is_active).map((row) => row.id));
        }
    });
});

/* ─── 2d. Historical resolution (offline) ───────────────────────────────── */

test('payments storage resolves a closed showroom\'s late rows to its own id (HISTORICAL cache)', async () => {
    const quiet = { log: console.log, warn: console.warn };
    console.log = () => {};
    console.warn = () => {};
    // replaceDay/replaceMonth refresh the matviews fire-and-forget; let that
    // settle while the fake pool is still installed.
    const settle = () => new Promise((resolve) => setTimeout(resolve, 25));
    const sourceRow = (code, doc) => ({ Branch: code, Doc_ID: doc, Invoice_Date: '10-Sep-2026', Invoice_No: `INV-${doc}`, Invoice_Amt: 1000 });
    const stored = (calls) => calls.filter((call) => /INSERT INTO payments\.collections \(/.test(call.sql)).flatMap((call) => {
        const columns = /INSERT INTO payments\.collections \(([^)]+)\)/.exec(call.sql)[1].split(',').map((name) => name.trim());
        const rows = [];
        for (let at = 0; at < call.params.length; at += columns.length) {
            const row = Object.fromEntries(columns.map((name, index) => [name, call.params[at + index]]));
            rows.push([row.code, row._branch_id]);
        }
        return rows;
    });
    try {
        await withFakePool((sql, params) => {
            if (/UPPER\(TRIM\(code\)\) AS code FROM core\.branches\b/.test(sql)) {
                return result(rosterRowsFor(sql, params).map(({ id, code }) => ({ id, code })));
            }
            return undefined;
        }, async (calls) => {
            await replacePaymentsDay('2026-09-10', [sourceRow('OLD', 'D1'), sourceRow('CHK', 'D2'), sourceRow('ZZZ', 'D3')], 'fixture');
            await settle();
            const cache = calls.find((call) => /UPPER\(TRIM\(code\)\) AS code FROM core\.branches\b/.test(call.sql));
            assert.ok(cache, 'the cache reads the schema-qualified branch table');
            assert.doesNotMatch(cache.sql, /is_active/, 'historical resolution never filters the roster');
            assert.deepEqual(stored(calls), [['OLD', CLOSED.id], ['CHK', 1], ['ZZZ', null]],
                'a closed showroom keeps its id; an unknown code stays unresolved, never guessed');

            calls.length = 0;
            await replacePaymentsMonth('2026-09', [sourceRow('OLD', 'D4')], 'fixture');
            await settle();
            assert.deepEqual(stored(calls), [['OLD', CLOSED.id]]);
        });
    } finally {
        console.log = quiet.log;
        console.warn = quiet.warn;
    }
});

/* ─── 3. PostgreSQL proof (fresh loopback database only) ────────────────── */

const codeQueue = (table, dateColumn) => `CREATE TABLE ${table}(${dateColumn} date NOT NULL, branch_code text NOT NULL,
    first_detected_at timestamptz NOT NULL DEFAULT NOW(), last_attempt_at timestamptz, next_attempt_at timestamptz NOT NULL DEFAULT NOW(),
    attempt_count integer NOT NULL DEFAULT 0, status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','healed','stuck')),
    last_error text, healed_at timestamptz, healed_value numeric(18,2), PRIMARY KEY(${dateColumn}, branch_code));`;
const MONTH = `(date_trunc('month', CURRENT_DATE) - interval '1 month')::date`;
const facts = (table, dates) => `INSERT INTO ${table} SELECT v.d, ids.id FROM unnest(ARRAY[1,2,3,12]) AS ids(id)
    CROSS JOIN (VALUES ${dates.map((date) => `(${date})`).join(',')}) AS v(d);`;

const PG_FIXTURE = `
    CREATE SCHEMA core; CREATE SCHEMA sales; CREATE SCHEMA payments; CREATE SCHEMA kitty;
    CREATE SCHEMA collections; CREATE SCHEMA analytics; CREATE SCHEMA inventory; CREATE SCHEMA crm;
    CREATE TABLE core.branches(id integer PRIMARY KEY, code text NOT NULL UNIQUE, name text, city text, is_active boolean NOT NULL, active_since date, sells boolean NOT NULL DEFAULT TRUE);
    CREATE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.city,b.is_active,b.active_since,b.sells FROM core.branches b; -- production shape: no WHERE, is_active and sells exposed
    CREATE TABLE sales.transactions(sale_date date NOT NULL, _branch_id integer NOT NULL);
    CREATE TABLE sales.branch_day_sync(sale_date date NOT NULL, branch_code text NOT NULL, value_total numeric(18,2), PRIMARY KEY(sale_date, branch_code));
    ${codeQueue('sales.branch_heal_queue', 'sale_date')}
    CREATE TABLE payments.collections(invoice_date date NOT NULL, _branch_id integer NOT NULL);
    CREATE TABLE payments.branch_day_sync(invoice_date date NOT NULL, branch_code text NOT NULL, value_total numeric(18,2), PRIMARY KEY(invoice_date, branch_code));
    ${codeQueue('payments.branch_heal_queue', 'invoice_date')}
    CREATE TABLE kitty.monthly_performance(period_month date NOT NULL, _branch_id integer NOT NULL);
    CREATE TABLE kitty.branch_day_sync(sale_date date NOT NULL, branch_code text NOT NULL, value_total numeric(18,2), PRIMARY KEY(sale_date, branch_code));
    ${codeQueue('kitty.branch_heal_queue', 'sale_date')}
    CREATE TABLE collections.daily_performance(collection_date date NOT NULL, _branch_id integer NOT NULL);
    CREATE TABLE collections.branch_day_sync(sale_date date NOT NULL, branch_code text NOT NULL, value_total numeric(18,2), PRIMARY KEY(sale_date, branch_code));
    ${codeQueue('collections.branch_heal_queue', 'sale_date')}
    CREATE TABLE inventory.stock_snapshots(snapshot_date date NOT NULL, _branch_id integer NOT NULL);
    CREATE TABLE analytics.ledger_branch_day_sync(ledger_date date NOT NULL, _branch_id integer NOT NULL, cats_count integer, PRIMARY KEY(ledger_date, _branch_id));
    CREATE TABLE analytics.ledger_branch_heal_queue(ledger_date date NOT NULL, _branch_id integer NOT NULL,
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','healed','stuck')), attempt_count integer NOT NULL DEFAULT 0,
        first_detected_at timestamptz NOT NULL DEFAULT NOW(), last_attempt_at timestamptz, next_attempt_at timestamptz NOT NULL DEFAULT NOW(),
        last_error text, healed_at timestamptz, healed_rows integer, PRIMARY KEY(ledger_date, _branch_id));
    CREATE TABLE kitty.scheme_calling_branch_sync(branch_id integer PRIMARY KEY REFERENCES core.branches(id), coverage_state text NOT NULL);
    CREATE TABLE kitty.scheme_calling_heal_queue(branch_id integer PRIMARY KEY REFERENCES core.branches(id), branch_code text NOT NULL,
        first_detected_at timestamptz NOT NULL DEFAULT NOW(), last_attempt_at timestamptz, next_attempt_at timestamptz NOT NULL DEFAULT NOW(),
        attempt_count integer NOT NULL DEFAULT 0, status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','healed','stuck')),
        last_error text, healed_at timestamptz);
    CREATE TABLE crm.branch_day_sync(created_date date NOT NULL, branch_id integer NOT NULL, branch_code text,
        customer_count integer NOT NULL DEFAULT 0, PRIMARY KEY(created_date, branch_id));
    CREATE TABLE crm.branch_heal_queue(created_date date NOT NULL, branch_id integer NOT NULL,
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','healed','stuck')), attempt_count integer NOT NULL DEFAULT 0,
        first_detected_at timestamptz NOT NULL DEFAULT NOW(), last_attempt_at timestamptz, next_attempt_at timestamptz NOT NULL DEFAULT NOW(),
        healed_at timestamptz, healed_count integer, last_error text, PRIMARY KEY(created_date, branch_id));

    INSERT INTO core.branches VALUES
        (1,'CHK','Peer one','Fixture city',TRUE,CURRENT_DATE-400), (2,'MMK','Peer two','Fixture city',TRUE,CURRENT_DATE-400),
        (3,'DLK','Missing active','Fixture city',TRUE,CURRENT_DATE-400), (9,'NEW','Registered','Fixture city',TRUE,NULL),
        (12,'OLD','Closed','Fixture city',FALSE,CURRENT_DATE-400);
    ${facts('sales.transactions', ['CURRENT_DATE-60', 'CURRENT_DATE-3'])}
    ${facts('payments.collections', ['CURRENT_DATE-60', 'CURRENT_DATE-3'])}
    ${facts('collections.daily_performance', ['CURRENT_DATE-100', 'CURRENT_DATE-3'])}
    ${facts('kitty.monthly_performance', [`date_trunc('month', CURRENT_DATE-100)::date`, `date_trunc('month', CURRENT_DATE)::date`])}
    ${facts('inventory.stock_snapshots', ['CURRENT_DATE-25', 'CURRENT_DATE-3'])}
    INSERT INTO sales.branch_day_sync VALUES (CURRENT_DATE-5,'CHK',10), (CURRENT_DATE-5,'MMK',10);
    INSERT INTO payments.branch_day_sync VALUES (CURRENT_DATE-5,'CHK',10), (CURRENT_DATE-5,'MMK',10);
    INSERT INTO kitty.branch_day_sync VALUES (${MONTH},'CHK',10), (${MONTH},'MMK',10);
    INSERT INTO collections.branch_day_sync VALUES (${MONTH},'CHK',10), (${MONTH},'MMK',10);
    INSERT INTO analytics.ledger_branch_day_sync VALUES (CURRENT_DATE-5,1,4), (CURRENT_DATE-5,2,4);
    INSERT INTO kitty.scheme_calling_branch_sync VALUES (1,'covered'), (2,'covered'), (3,'missing'), (12,'missing');
    -- CRM works at month grain: two peers enrolled customers last month; DLK,
    -- the closed OLD and the registered NEW were live the month before, so
    -- only the roster decides which of them is expected last month.
    INSERT INTO crm.branch_day_sync(created_date, branch_id, branch_code, customer_count) VALUES
        (${MONTH}+4,1,'CHK',10), (${MONTH}+4,2,'MMK',10),
        ((${MONTH}-interval '1 month')::date+4,3,'DLK',3), ((${MONTH}-interval '1 month')::date+4,12,'OLD',3),
        ((${MONTH}-interval '1 month')::date+4,9,'NEW',3);

    -- The closed showroom's settled cells must not be re-armed by any detector.
    INSERT INTO sales.branch_heal_queue(sale_date,branch_code,status,first_detected_at,last_attempt_at) VALUES (CURRENT_DATE-5,'OLD','stuck',NOW()-interval '2 days',NOW()-interval '1 day');
    INSERT INTO payments.branch_heal_queue(invoice_date,branch_code,status,first_detected_at,last_attempt_at) VALUES (CURRENT_DATE-5,'OLD','stuck',NOW()-interval '2 days',NOW()-interval '1 day');
    INSERT INTO kitty.branch_heal_queue(sale_date,branch_code,status,first_detected_at,last_attempt_at) VALUES (${MONTH},'OLD','stuck',NOW()-interval '2 days',NOW()-interval '1 day');
    INSERT INTO collections.branch_heal_queue(sale_date,branch_code,status,first_detected_at,last_attempt_at) VALUES (${MONTH},'OLD','stuck',NOW()-interval '2 days',NOW()-interval '1 day');
    INSERT INTO analytics.ledger_branch_heal_queue(ledger_date,_branch_id,status,first_detected_at,last_attempt_at) VALUES (CURRENT_DATE-5,12,'stuck',NOW()-interval '2 days',NOW()-interval '1 day');
    INSERT INTO kitty.scheme_calling_heal_queue(branch_id,branch_code,status,first_detected_at) VALUES (12,'OLD','healed',NOW()-interval '2 days');
    INSERT INTO crm.branch_heal_queue(created_date,branch_id,status,first_detected_at,last_attempt_at) VALUES (${MONTH},12,'stuck',NOW()-interval '2 days',NOW()-interval '1 day');`;

const PG_QUEUES = [
    { name: 'sales', service: salesHealing, table: 'sales.branch_heal_queue', key: 'branch_code', date: 'sale_date', cell: 'CURRENT_DATE-5' },
    { name: 'payments', service: paymentsHealing, table: 'payments.branch_heal_queue', key: 'branch_code', date: 'invoice_date', cell: 'CURRENT_DATE-5' },
    { name: 'kitty', service: kittyHealing, table: 'kitty.branch_heal_queue', key: 'branch_code', date: 'sale_date', cell: MONTH },
    { name: 'collections', service: collectionsHealing, table: 'collections.branch_heal_queue', key: 'branch_code', date: 'sale_date', cell: MONTH },
    { name: 'ledger', service: ledgerHealing, table: 'analytics.ledger_branch_heal_queue', key: '_branch_id', date: 'ledger_date', cell: 'CURRENT_DATE-5' },
    { name: 'scheme-calling', service: schemeCallingHealing, table: 'kitty.scheme_calling_heal_queue', key: 'branch_id', date: null, cell: null },
    { name: 'crm', service: crmHealing, table: 'crm.branch_heal_queue', key: 'branch_id', date: 'created_date', cell: MONTH },
];

test('actual PostgreSQL: healers never queue, work or count a closed or unopened showroom', { skip: disposable.skip }, async () => {
    assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, disposable.database);
    await pool.query(PG_FIXTURE);
    assert.deepEqual((await pool.query('SELECT id, is_active FROM core.v_active_branches WHERE id = 12')).rows, [{ id: 12, is_active: false }]);

    const byCode = (queue) => queue.key !== 'branch_code' ? { active: 3, closed: 12, registered: 9 } : { active: 'DLK', closed: 'OLD', registered: 'NEW' };
    for (const queue of PG_QUEUES) {
        const ids = byCode(queue);
        assert.equal((await queue.service.detectAndQueueMissing()).queued, 1, `${queue.name} queues only the missing active showroom`);
        const stored = (await pool.query(`SELECT ${queue.key} AS branch, status FROM ${queue.table} ORDER BY ${queue.key}`)).rows;
        assert.deepEqual(stored, [{ branch: ids.active, status: 'pending' }, { branch: ids.closed, status: queue.name === 'scheme-calling' ? 'healed' : 'stuck' }],
            `${queue.name}: the closed showroom is neither queued nor re-armed`);
    }

    // Park the active cell; make the closed and the registered showroom's cells due.
    for (const queue of PG_QUEUES) {
        const ids = byCode(queue);
        await pool.query(`UPDATE ${queue.table} SET next_attempt_at = NOW() + interval '1 day' WHERE ${queue.key} = $1`, [ids.active]);
        await pool.query(`UPDATE ${queue.table} SET status = 'pending', next_attempt_at = NOW() - interval '1 minute' WHERE ${queue.key} = $1`, [ids.closed]);
        if (queue.date) {
            await pool.query(`INSERT INTO ${queue.table}(${queue.date}, ${queue.key}, next_attempt_at) VALUES (${queue.cell}, $1, NOW() - interval '1 minute')`, [ids.registered]);
        } else {
            await pool.query(`INSERT INTO ${queue.table}(branch_id, branch_code, next_attempt_at) VALUES (9, 'NEW', NOW() - interval '1 minute')`);
        }
    }
    for (const queue of PG_QUEUES) {
        const processed = await queue.service.processHealQueue();
        assert.equal(processed.attempts, 0, `${queue.name} works no closed or unopened showroom`);
        assert.equal((await pool.query(`SELECT COALESCE(SUM(attempt_count), 0)::int AS attempts FROM ${queue.table}`)).rows[0].attempts, 0);
    }
    for (const queue of PG_QUEUES) {
        const ids = byCode(queue);
        if (queue.service.listHealQueue) {
            const listed = await queue.service.listHealQueue({ status: 'all' });
            const rows = Array.isArray(listed) ? listed : listed.rows; // crm lists rows only
            assert.deepEqual(rows.map((row) => row[queue.key]), [ids.active], queue.name);
            if (!Array.isArray(listed)) assert.deepEqual(listed.counts, { pending: 1, healed: 0, stuck: 0 }, queue.name);
            else assert.deepEqual(rows.map((row) => row.status), ['pending'], queue.name);
        } else {
            const status = await queue.service.healingStatus();
            assert.deepEqual(status.rows.map((row) => row.branch_id), [ids.active]);
            assert.deepEqual(status.summary, [{ status: 'pending', count: 1 }]);
        }
    }
});
