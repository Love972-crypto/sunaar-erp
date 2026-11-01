/* Read-only source conformance: no database imports, writes, sync flags or
 * fallback manifests. Credentials come only from the process environment.
 * A fixture file is synthetic/local evidence, never production certification. */
import { readFile } from 'node:fs/promises';
import { createReportSourceAdapter } from '../src/services/reportSourceAdapter.service.js';
import { inspectReportSourceCoverage } from '../src/services/reportSourceCoverage.service.js';
import { projectVerifiedSalesRows } from '../src/utils/salesReportProjection.js';
import { projectVerifiedKittyRows } from '../src/utils/kittyReportProjection.js';
import { planReportMonth } from '../src/utils/reportSyncPlanning.js';
import { bindReportConfigRevision } from '../src/utils/reportSourceConfig.js';

const requireConfiguration = input => {
    const scope = input?.request, cfg = input?.configuration;
    const fail = () => { throw Object.assign(new Error(), { code: 'REPORT_SOURCE_CONFIGURATION_MISMATCH' }); };
    if (!scope || !cfg || Array.isArray(cfg) || !scope.projectionRevision || !scope.sourceEpoch || !scope.coveredThrough) fail();
    if (scope.pipeline === 'kitty' && (!Number.isInteger(cfg.periods_count) || !Number.isInteger(cfg.default_cutoff)
        || !Array.isArray(cfg.scheme_cutoffs))) fail();
    const streams = planReportMonth({ month: scope.fromDate.slice(0, 7), activeSince: scope.activeSince,
        through: scope.coveredThrough, includeOpenWindows: true,
        ...(scope.pipeline === 'kitty' ? { periods: cfg.periods_count, defaultCutoff: cfg.default_cutoff, cutoffRows: cfg.scheme_cutoffs } : {}) });
    const stream = streams.find(s => s.pipeline === scope.pipeline && s.windowKind === scope.windowKind
        && s.windows.some(w => w.start === scope.fromDate && w.end === scope.toDate));
    if (!stream || cfg.base_config_revision !== stream.configRevision
        || scope.configRevision !== bindReportConfigRevision({ baseConfigRevision: stream.configRevision,
            sourceId: scope.sourceId, sourceEpoch: scope.sourceEpoch, projectionRevision: scope.projectionRevision, branchCode: scope.branchCode })) fail();
};

const usage = 'Usage: node scripts/check-report-source.mjs --capabilities | --request /absolute/request.json | --fixture /absolute/envelope.json';
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--help') { console.log(usage); process.exit(0); }
if (!(args.length === 1 && args[0] === '--capabilities') && !(args.length === 2 && ['--request', '--fixture'].includes(args[0]))) {
    console.error(usage); process.exit(2);
}
const started = Date.now();
try {
    let proof, input, capabilities;
    if (args[0] === '--capabilities') {
        capabilities = await createReportSourceAdapter().capabilities();
    } else {
        const bytes = await readFile(args[1]);
        if (bytes.length > 32 * 1024 * 1024) throw Object.assign(new Error(), { code: 'REPORT_SOURCE_RESPONSE_TOO_LARGE' });
        input = JSON.parse(bytes.toString('utf8'));
        requireConfiguration(input);
        if (args[0] === '--fixture') {
            if (input.next_cursor !== null) throw Object.assign(new Error(), { code: 'REPORT_SOURCE_FIXTURE_NOT_TERMINAL' });
            const result = inspectReportSourceCoverage(input);
            if (!result.canReplace) throw Object.assign(new Error(), { code: result.reason });
            proof = result.proof;
        } else {
            const adapter = createReportSourceAdapter();
            capabilities = await adapter.capabilities();
            proof = await adapter.snapshot({ request: input.request, configuration: input.configuration });
        }
        const scope = input.request;
        if (!scope?.projectionRevision || !scope.sourceEpoch || !scope.coveredThrough)
            throw Object.assign(new Error(), { code: 'REPORT_SOURCE_FULL_PROJECTION_REQUIRED' });
        if (scope.pipeline === 'sales') projectVerifiedSalesRows(proof.rows, scope);
        else projectVerifiedKittyRows(proof.rows, { ...scope, month: scope.fromDate.slice(0, 7),
            cutoffRows: input.configuration?.scheme_cutoffs, defaultCutoff: input.configuration?.default_cutoff });
    }
    console.log(JSON.stringify({ state: 'passed', evidence: args[0] === '--fixture' ? 'local_fixture_only' : 'authenticated_source_read',
        durationMs: Date.now() - started, capabilities,
        ...(proof ? { pipeline: proof.pipeline, branchCode: proof.branchCode, windowKind: proof.windowKind,
            fromDate: proof.fromDate, toDate: proof.toDate, coveredThrough: proof.coveredThrough,
            expectedRowCount: proof.expectedRowCount, contentSha256: proof.contentSha256, asOf: proof.asOf,
            publication: 'not_performed' } : {}) }, null, 2));
} catch (error) {
    const code = /^[A-Z][A-Z0-9_]{0,79}$/.test(error.code || '') ? error.code : 'REPORT_SOURCE_CONFORMANCE_FAILED';
    console.error(JSON.stringify({ state: 'failed', errorCode: code, durationMs: Date.now() - started }));
    process.exitCode = 1;
}
