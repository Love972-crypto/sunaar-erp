import test, { before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

// Operator-supplied private capture, never committed source/customer fixtures.
// All persistence goes to a fresh loopback database and output is counts/codes.
mock.module(new URL('../src/config/mssql.js', import.meta.url).href, { namedExports: {
    sql: { VarChar: () => null, Int: null }, resetPool() {},
    getPool: async () => { throw Object.assign(new Error('SOURCE_CALL_FORBIDDEN_IN_FIXTURE'), { code: 'SOURCE_CALL_FORBIDDEN_IN_FIXTURE' }); },
} });
const { strictObservedKittyRows, observedRowsHash } = await import('../src/services/observedReportRecovery.service.js');
const { persistObservedKittyDayTx, cutoffFingerprint, normaliseBranchCode, isSummary } = await import('../src/services/kittyStorage.service.js');
const disposable = await requireDisposableUrl('KITTY_OBSERVED_SOURCE_TEST_URL', /^sunaar_kitty_observed_source_test_[a-z0-9_]+$/, { appPool: pool });
const privatePath = process.env.KITTY_OBSERVED_SOURCE_FIXTURE;
const skip = disposable.skip || (!privatePath ? 'Set KITTY_OBSERVED_SOURCE_FIXTURE to a private paired source capture; no source procedure is called.' : false);
let fixture, roster;
const cutoffRows = [{ scheme_name: '*', prematured_inst_no: 6 }];
before(async () => {
    if (skip) return;
    fixture = JSON.parse(await fs.readFile(privatePath, 'utf8'));
    const audit = JSON.parse(await fs.readFile(new URL('../../docs/implementation/evidence/report-sync-health-october-20261101.json', import.meta.url), 'utf8'));
    roster = audit.branches.map(branch => ({ id: branch.id, code: branch.code, active_since: branch.activeSince, sells: branch.sells }));
    await pool.query(`CREATE SCHEMA core;
        CREATE TABLE core.branches(id int PRIMARY KEY,code text UNIQUE NOT NULL,is_active boolean NOT NULL,sells boolean NOT NULL,active_since date);
        CREATE VIEW core.v_active_branches AS SELECT * FROM core.branches;`);
    for (const branch of roster) await pool.query('INSERT INTO core.branches VALUES($1,$2,TRUE,$3,$4::date)', [branch.id, branch.code, branch.sells, branch.active_since]);
    await pool.query(await fs.readFile(new URL('../db/kitty-schema.sql', import.meta.url), 'utf8'));
    await pool.query(await fs.readFile(new URL('../db/migrations/2026_10_01_kitty_day_windows.sql', import.meta.url), 'utf8'));
    await pool.query('INSERT INTO kitty.scheme_cutoffs(period_month,scheme_name,prematured_inst_no) VALUES($1::date,$2,$3)', [`${fixture.date.slice(0, 7)}-01`, '*', 6]);
});
after(async () => { await pool.end(); await disposable.close(); });

test('paired private Kitty source passes real preflight, existing stitch and transactional publisher for every present eligible branch', { skip }, async () => {
    const reports = fixture.reports.filter(report => report.pipeline === 'kitty');
    assert.equal(reports.length, 2, 'PAIRED_REPORTS_REQUIRED');
    assert.equal(observedRowsHash(reports[0].rows), observedRowsHash(reports[1].rows), 'SOURCE_RESPONSES_CHANGED');
    const pick = (row, field) => row[Object.keys(row).find(key => key.toUpperCase() === field)];
    const eligible = new Map(roster.filter(branch => branch.sells && branch.active_since && branch.active_since <= fixture.date).map(branch => [branch.code, branch]));
    const grouped = new Map();
    let summaryRows = 0, unrecognizedRows = 0;
    for (const row of reports[0].rows) {
        const rawBranch = pick(row, 'BO_CODE'), rso = pick(row, 'RSO_NAME');
        if (String(rawBranch).trim().toUpperCase() === 'XXTOTAL' || isSummary(rawBranch) || isSummary(rso)) { summaryRows += 1; continue; }
        const code = normaliseBranchCode(rawBranch);
        if (!eligible.has(code)) { unrecognizedRows += 1; continue; }
        if (!grouped.has(code)) grouped.set(code, []);
        grouped.get(code).push(row);
    }
    const counts = { sourceReports: 2, sourceRows: reports[0].rows.length, presentEligibleBranches: grouped.size,
        summaryRows, unrecognizedRows, publishedBranches: 0, insertedRows: 0, rejectedBranches: 0, errorCodes: {} };
    for (const [code, rows] of grouped) {
        const client = await pool.connect();
        try {
            const serviceRows = strictObservedKittyRows(new Map([[6, rows]]), { default: 6, perScheme: {} });
            await client.query('BEGIN');
            await client.query("SET LOCAL statement_timeout='10s'");
            await client.query("SET LOCAL lock_timeout='2s'");
            const receipt = await persistObservedKittyDayTx(client, { date: fixture.date, branch: eligible.get(code), serviceRows,
                sourceStartedAt: fixture.startedAt, expectedCutoffFingerprint: cutoffFingerprint(fixture.date.slice(0, 7), cutoffRows),
                source: 'saved-source-compatibility-test' });
            assert.equal(receipt.sourceProofAvailable, false, 'OBSERVATION_MUST_REMAIN_UNVERIFIED');
            await client.query('COMMIT');
            counts.publishedBranches += 1; counts.insertedRows += receipt.insertedRows;
        } catch (error) {
            await client.query('ROLLBACK');
            counts.rejectedBranches += 1;
            const fixedCode = /^[A-Z][A-Z0-9_]{0,79}$/.test(error.code || '') ? error.code : 'COMPATIBILITY_CHECK_FAILED';
            counts.errorCodes[fixedCode] = (counts.errorCodes[fixedCode] || 0) + 1;
        } finally { client.release(); }
    }
    console.log(JSON.stringify({ kittyObservedSourceCompatibility: counts }));
    if (process.env.KITTY_OBSERVED_SOURCE_EVIDENCE) await fs.writeFile(process.env.KITTY_OBSERVED_SOURCE_EVIDENCE,
        JSON.stringify({ date: fixture.date, sourceProofAvailable: false, ...counts }, null, 2));
    assert.equal(counts.unrecognizedRows, 0, 'UNRECOGNIZED_SOURCE_SCOPE');
    assert.equal(counts.rejectedBranches, 0, 'BRANCH_PUBLISHER_COMPATIBILITY_FAILED');
    assert.equal(counts.insertedRows + counts.summaryRows, counts.sourceRows, 'SOURCE_ROW_ACCOUNTING_FAILED');
    const logs = (await pool.query("SELECT COUNT(*)::int AS n,COUNT(*) FILTER(WHERE status='partial')::int AS partial FROM kitty.sync_log")).rows[0];
    assert.equal(logs.n, counts.publishedBranches, 'ATOMIC_RECEIPT_COUNT_MISMATCH');
    assert.equal(logs.partial, logs.n, 'SOURCE_COMPLETENESS_MUST_NOT_BE_INFERRED');
});
