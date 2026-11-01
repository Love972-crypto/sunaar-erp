import { pool } from '../config/db.js';
import { createReportSourceAdapter } from './reportSourceAdapter.service.js';
import { discoverVerifiedReportJobs } from './reportSyncCoordinator.service.js';
import { claimJob, renewLease, recoverExpiredLeases, finishAttempt } from './reportSyncJobs.service.js';
import * as salesStorage from './salesStorage.service.js';
import * as kittyStorage from './kittyStorage.service.js';
import { planReportMonth } from '../utils/reportSyncPlanning.js';
import { bindReportConfigRevision, loadReportSourceConfiguration } from '../utils/reportSourceConfig.js';
import { verifiedReportPublicationEnabled } from '../utils/reportPublicationMode.js';
import { bustPrefix, bustNamespace } from '../lib/responseCache.js';

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const fail = code => { throw Object.assign(new Error('Verified report scope is no longer eligible.'), { code }); };
const codeOf = error => /^[A-Z][A-Z0-9_]{0,79}$/.test(error?.reason || error?.code || '') ? error.reason || error.code : 'REPORT_SYNC_FAILED';
const leaseOf = job => ({ jobId: job.id, leaseToken: job.lease_token, leaseGeneration: job.lease_generation });

export const loadVerifiedReportJobContext = async (job, { db = pool } = {}) => {
    const client = await db.connect(); let broken;
    try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        await client.query("SET LOCAL statement_timeout='15s'");
        const branch = (await client.query(`SELECT id,code,active_since::text AS active_since FROM core.v_active_branches
            WHERE id=$1 AND is_active=TRUE AND sells=TRUE AND active_since IS NOT NULL`, [job.branch_id])).rows[0];
        if (!branch || branch.active_since > job.window_start) fail('REPORT_SYNC_BRANCH_INELIGIBLE');
        const month = job.window_start.slice(0, 7), monthStart = `${month}-01`;
        let periods = 1, cutoffRows = [];
        if (job.pipeline === 'kitty') {
            const settings = (await client.query(`SELECT s.kitty_periods_count AS k FROM targets.incentive_settings s
                JOIN targets.schemes sc ON sc.id=s.scheme_id WHERE sc.period_month=$1::date LIMIT 2`, [monthStart])).rows;
            if (settings.length > 1) fail('REPORT_CONFIG_AMBIGUOUS');
            periods = settings.length ? Number(settings[0].k) : 1;
            cutoffRows = (await client.query(`SELECT scheme_name,prematured_inst_no FROM kitty.scheme_cutoffs
                WHERE period_month=$1::date ORDER BY scheme_name LIMIT 10001`, [monthStart])).rows;
            if (cutoffRows.length > 10000) fail('REPORT_CONFIG_LIMIT_EXCEEDED');
        }
        const day = today(), coveredThrough = job.window_end < day ? job.window_end : day;
        const plan = planReportMonth({ month, activeSince: branch.active_since, through: day, periods,
            cutoffRows, defaultCutoff: kittyStorage.DEFAULT_CUTOFF, includeOpenWindows: true });
        const stream = plan.find(s => s.pipeline === job.pipeline && s.windowKind === job.window_kind);
        if (!stream || !stream.windows.some(w => w.start === job.window_start && w.end === job.window_end)
            || stream.configRevision !== job.base_config_revision) fail('REPORT_SYNC_CONFIGURATION_CHANGED');
        if (bindReportConfigRevision({ baseConfigRevision: stream.configRevision, sourceId: job.source_id,
            sourceEpoch: job.source_epoch, projectionRevision: job.projection_revision, branchCode: branch.code }) !== job.config_revision)
            fail('REPORT_SYNC_CONFIGURATION_CHANGED');
        const request = { pipeline: job.pipeline, sourceId: job.source_id, sourceEpoch: job.source_epoch,
            projectionRevision: job.projection_revision, branchId: Number(branch.id), branchCode: branch.code,
            windowKind: job.window_kind, fromDate: job.window_start, toDate: job.window_end,
            coveredThrough, activeSince: branch.active_since, configRevision: job.config_revision };
        const configuration = { base_config_revision: stream.configRevision,
            ...(job.pipeline === 'kitty' ? { periods_count: periods, default_cutoff: kittyStorage.DEFAULT_CUTOFF,
                scheme_cutoffs: cutoffRows.map(r => ({ scheme_name: r.scheme_name, prematured_inst_no: Number(r.prematured_inst_no) })) } : {}) };
        await client.query('ROLLBACK'); return { request, configuration, baseConfigRevision: stream.configRevision };
    } catch (error) { try { await client.query('ROLLBACK'); } catch (e) { broken = e; } throw error; }
    finally { client.release(broken); }
};

/** Global capability failures remain visible even before a job can be claimed. */
export const recordReportSourceState = async (errorCode, { db = pool } = {}) => {
    if (errorCode !== null && !/^[A-Z][A-Z0-9_]{0,79}$/.test(errorCode)) fail('REPORT_SYNC_STATE_INVALID');
    await db.query(`INSERT INTO integrations.sync_checkpoints
        (pipeline,branch_id,window_kind,config_revision,baseline_from,last_discovery_at,last_discovery_error)
        SELECT p.pipeline,b.id,'discovery','report-source-v1',b.active_since,clock_timestamp(),$1
        FROM core.v_active_branches b CROSS JOIN (VALUES('sales'),('kitty')) p(pipeline)
        WHERE b.is_active=TRUE AND b.sells=TRUE AND b.active_since IS NOT NULL AND b.active_since<=$2::date
        ON CONFLICT(pipeline,branch_id,window_kind,config_revision) DO UPDATE SET
            baseline_from=EXCLUDED.baseline_from,last_discovery_at=EXCLUDED.last_discovery_at,
            last_discovery_error=EXCLUDED.last_discovery_error,updated_at=clock_timestamp()`, [errorCode, today()]);
};

const defaults = {
    enabled: verifiedReportPublicationEnabled, loadConfig: loadReportSourceConfiguration, createAdapter: createReportSourceAdapter,
    discover: discoverVerifiedReportJobs, loadContext: loadVerifiedReportJobContext, recordSourceState: recordReportSourceState,
    queue: { claimJob, renewLease, recoverExpiredLeases, finishAttempt },
    // Namespace imports let independent publisher work land without import-time races.
    publishers: { sales: (...args) => salesStorage.persistVerifiedSalesWindowTx(...args), kitty: (...args) => kittyStorage.persistVerifiedKittyWindowTx(...args) },
    prepare: async job => {
        if (job.pipeline === 'sales') await salesStorage.ensurePartition(job.window_start.slice(0, 7));
        if (job.pipeline === 'kitty' && job.window_kind === 'month') await kittyStorage.ensurePartition(job.window_start.slice(0, 7));
    },
    bustCaches: () => { bustPrefix('sales:'); bustNamespace('targets:dashboard'); },
};

export const createVerifiedReportWorker = (overrides = {}) => {
    const deps = { ...defaults, ...overrides };
    return async ({ maxJobs = 1000, timeBudgetMs = 50000, workerId = `verified-${process.pid}` } = {}) => {
        if (!deps.enabled()) return { state: 'disabled' };
        if (!Number.isSafeInteger(maxJobs) || maxJobs < 1 || maxJobs > 10000
            || !Number.isSafeInteger(timeBudgetMs) || timeBudgetMs < 1 || timeBudgetMs > 300000) fail('REPORT_SYNC_WORKER_INPUT_INVALID');
        let config, adapter, source;
        try { config = deps.loadConfig(); adapter = deps.createAdapter({ config }); source = await adapter.capabilities(); }
        catch (error) { const code = codeOf(error); await deps.recordSourceState(code); return { state: 'source_blocked', errorCode: code }; }
        await deps.recordSourceState(null);
        await deps.queue.recoverExpiredLeases({ limit: 1000 });
        const discovery = await deps.discover({ source, limit: 500 });
        const summary = { state: 'active', claimed: 0, verified: 0, snapshots: 0, failed: 0, issues: [], discovery };
        const started = Date.now(); let claimed = 0;
        const consumer = async index => {
            let idle = 0;
            while (Date.now() - started < timeBudgetMs && claimed < maxJobs) {
                claimed++; // Reserve a bounded attempt before yielding to another consumer.
                const job = await deps.queue.claimJob({ mode: 'live', workerId: `${workerId}-${index}`, sourceId: config.sourceId,
                    maxConcurrent: config.concurrency, leaseSeconds: 180 });
                if (!job) {
                    claimed--;
                    if (++idle >= 8) break;
                    // A competing short claim transaction may own the global
                    // gate; don't collapse four consumers into one on startup.
                    await new Promise(resolve => setTimeout(resolve, 25));
                    continue;
                }
                idle = 0;
                summary.claimed++;
                let heartbeat, renewing = false, renewal = Promise.resolve(), leaseLost = false;
                const renew = async () => {
                    renewing = true;
                    try { if (!(await deps.queue.renewLease({ ...leaseOf(job), leaseSeconds: 180 })).renewed) leaseLost = true; }
                    catch { leaseLost = true; } finally { renewing = false; }
                };
                try {
                    heartbeat = setInterval(() => { if (!renewing) renewal = renew(); }, 30000); heartbeat.unref?.();
                    await deps.prepare(job);
                    const context = await deps.loadContext(job), sourceStartedAt = new Date().toISOString();
                    const proof = await adapter.snapshot({ request: context.request, configuration: context.configuration, previousProof: job.last_verified_proof });
                    if (leaseLost) fail('REPORT_SYNC_LEASE_LOST');
                    const result = await deps.queue.finishAttempt({ ...leaseOf(job), outcome: 'verified', proof,
                        persist: client => deps.publishers[job.pipeline](client, proof, {
                            expectedScope: context.request, sourceStartedAt, baseConfigRevision: context.baseConfigRevision,
                        }) });
                    if (result.outcome === 'snapshot_verified') summary.snapshots++; else summary.verified++;
                } catch (error) {
                    const errorCode = codeOf(error); summary.failed++;
                    if (summary.issues.length < 100) summary.issues.push({ branchId: Number(job.branch_id), pipeline: job.pipeline, errorCode });
                    try { await deps.queue.finishAttempt({ ...leaseOf(job), outcome: 'source_blocked', errorCode,
                        retryAfterSeconds: job.window_end >= today() ? 300 : 3600 }); }
                    catch { /* lease fence won; no publication is permitted by this owner */ }
                } finally { clearInterval(heartbeat); await renewal; }
            }
        };
        const consumers = await Promise.allSettled(Array.from({ length: config.concurrency }, (_, index) => consumer(index)));
        for (const result of consumers) if (result.status === 'rejected') {
            summary.state = 'worker_error';
            if (summary.issues.length < 100) summary.issues.push({errorCode:codeOf(result.reason)});
        }
        if (summary.verified || summary.snapshots) {
            try { deps.bustCaches(); } catch { summary.cacheRefreshPending = true; }
        }
        return summary;
    };
};

export const runVerifiedReportSync = createVerifiedReportWorker();
