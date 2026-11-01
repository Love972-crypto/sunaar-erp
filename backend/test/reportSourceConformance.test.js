import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { inspectReportSourceCoverage, reportContentSha256 } from '../src/services/reportSourceCoverage.service.js';
import { SALES_REPORT_FIELD_SPEC, projectVerifiedSalesRows } from '../src/utils/salesReportProjection.js';
import { projectVerifiedKittyRows } from '../src/utils/kittyReportProjection.js';

const examples = JSON.parse(await readFile(new URL('../../docs/report-source/examples.json', import.meta.url), 'utf8'));
const spec = JSON.parse(await readFile(new URL('../../docs/report-source/field-spec.json', import.meta.url), 'utf8'));
const cli = fileURLToPath(new URL('../scripts/check-report-source.mjs', import.meta.url));
const fresh = pipeline => {
    const input = structuredClone(examples[pipeline]);
    input.manifest.as_of = new Date(Date.now() - 1000).toISOString();
    input.manifest.valid_until = new Date(Date.now() + 60000).toISOString();
    return input;
};

test('DBA specification matches the full implemented Sales projection; both examples have exact hashes and project', () => {
    assert.deepEqual(spec.sales, SALES_REPORT_FIELD_SPEC);
    for (const pipeline of ['sales', 'kitty']) {
        const input = fresh(pipeline), checked = inspectReportSourceCoverage(input);
        assert.equal(checked.canReplace, true); assert.equal(reportContentSha256(input.rows), input.manifest.content_sha256);
        const projected = pipeline === 'sales' ? projectVerifiedSalesRows(checked.proof.rows, input.request)
            : projectVerifiedKittyRows(checked.proof.rows, { ...input.request, month: '2026-10', cutoffRows: input.configuration.scheme_cutoffs });
        assert.equal(projected.length, 1);
    }
});

test('read-only conformance CLI accepts full fixture, rejects missing projection and never emits raw rows', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'sunaar-source-fixture-'));
    const file = path.join(dir, 'envelope.json');
    try {
        const input = fresh('sales'); await writeFile(file, JSON.stringify(input));
        const good = spawnSync(process.execPath, [cli, '--fixture', file], { encoding: 'utf8', timeout: 10000 });
        assert.equal(good.status, 0, good.stderr);
        const result = JSON.parse(good.stdout); assert.equal(result.evidence, 'local_fixture_only');
        assert.equal(result.expectedRowCount, 1); assert.equal(result.publication, 'not_performed');
        assert.ok(!good.stdout.includes('SYNTHETIC-INVOICE')); assert.ok(!good.stdout.includes('SYNTHETIC-100001'));
        delete input.rows[0].attributes.rsoname;
        input.manifest.content_sha256 = reportContentSha256(input.rows);
        await writeFile(file, JSON.stringify(input));
        const bad = spawnSync(process.execPath, [cli, '--fixture', file], { encoding: 'utf8', timeout: 10000 });
        assert.equal(bad.status, 1); assert.equal(JSON.parse(bad.stderr).errorCode, 'SALES_VERIFIED_PROJECTION_INVALID');
        assert.ok(!bad.stderr.includes('SYNTHETIC-INVOICE'));
        const kitty = fresh('kitty'); delete kitty.configuration.default_cutoff;
        await writeFile(file, JSON.stringify(kitty));
        const missing = spawnSync(process.execPath, [cli, '--fixture', file], { encoding: 'utf8', timeout: 10000 });
        assert.equal(missing.status, 1); assert.equal(JSON.parse(missing.stderr).errorCode, 'REPORT_SOURCE_CONFIGURATION_MISMATCH');
        const wrong = fresh('sales'); wrong.configuration.base_config_revision = 'a'.repeat(64);
        await writeFile(file, JSON.stringify(wrong));
        const mismatch = spawnSync(process.execPath, [cli, '--fixture', file], { encoding: 'utf8', timeout: 10000 });
        assert.equal(mismatch.status, 1); assert.equal(JSON.parse(mismatch.stderr).errorCode, 'REPORT_SOURCE_CONFIGURATION_MISMATCH');
    } finally { await unlink(file).catch(() => {}); await rmdir(dir); }
});
