import { dateOnly } from '../utils/dateOnly.js';
import { planReportMonth, reportMonthEnd, shiftReportDay } from '../utils/reportSyncPlanning.js';
import { bindReportConfigRevision, reportProjectionRevision } from '../utils/reportSourceConfig.js';
import { reportContentSha256, REPORT_COVERAGE_CONTRACT } from './reportSourceCoverage.service.js';
import { DEFAULT_CUTOFF } from './kittyStorage.service.js';
import { computePeriodWindows } from '../utils/kittyPeriods.js';

const istDay = value => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(value));
const emptyHash = reportContentSha256([]);
const key = (id, kind, start, end) => [id, kind, start, end].join('|');
const descriptor = proof => ({ coverageSource: 'certified_empty', verifiedAsOf: proof.asOf });

/** Read published evidence on the caller's reporting snapshot. Publication's
 * validity deadline is not a data-retention deadline: historical closed proof
 * remains evidence as of its disclosed asOf. Open snapshots must cover TODAY.
 * Current roster/settings/source epoch are re-bound here, before discovery has
 * a chance to retire an obsolete job. Missing storage/config never means zero.
 * No source I/O, schema preparation, financial writes, or credentials. */
export const loadReportCertifiedCoverage = async (client, { pipeline, branchIds, from, to,
    today = istDay(new Date()), env = process.env, includeNonEmpty = false } = {}) => {
    const windows = [], byWindow = new Map(), roster = new Map();
    const result = {
        windows,
        exactWindow(branchId, kind, start, end, { through = end < today ? end : today, emptyOnly = true } = {}) {
            const branch = roster.get(Number(branchId));
            if (!branch || !branch.active_since || branch.active_since > through) return null;
            const eligibleStart = start < branch.active_since ? branch.active_since : start;
            const proof = byWindow.get(key(Number(branchId), kind, eligibleStart, end));
            if (!proof || proof.coveredThrough < through || (emptyOnly && proof.expectedRowCount !== 0)) return null;
            return { ...descriptor(proof), ...(proof.expectedRowCount ? { coverageSource: 'verified_source' } : {}), proof };
        },
        emptyRange(branchId, start = from, end = to) {
            const branch = roster.get(Number(branchId));
            if (!branch?.active_since || end > today || branch.active_since > end) return null;
            const eligibleStart = start < branch.active_since ? branch.active_since : start;
            let asOf = null;
            for (let day = eligibleStart; day <= end; day = shiftReportDay(day, 1)) {
                const proof = byWindow.get(key(Number(branchId), 'day', day, day));
                if (!proof || proof.expectedRowCount !== 0) return null;
                if (!asOf || proof.asOf < asOf) asOf = proof.asOf;
            }
            return asOf ? { coverageSource: 'certified_empty', verifiedAsOf: asOf } : null;
        },
    };
    const ids = [...new Set((branchIds || []).map(Number).filter(id => Number.isSafeInteger(id) && id > 0))];
    if (!['sales', 'kitty'].includes(pipeline) || !ids.length || ids.length > 10000 || !from || !to || from > to) return result;
    // Older deployments and existing small report fixtures have no control
    // schema. Probe without an exception that would abort the read transaction.
    const presence = (await client.query(`SELECT
        EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('integrations.sync_jobs')
            AND attname='source_epoch' AND NOT attisdropped) AS jobs,
        to_regclass('targets.schemes') IS NOT NULL AND to_regclass('targets.incentive_settings') IS NOT NULL
            AND to_regclass('kitty.scheme_cutoffs') IS NOT NULL AS kitty_config`)).rows[0] || {};
    if (!presence.jobs || (pipeline === 'kitty' && !presence.kitty_config)) return result;
    const branches = (await client.query(`SELECT id,code,active_since::text AS active_since
        FROM core.v_active_branches WHERE is_active=TRUE AND sells=TRUE AND id=ANY($1::int[])
            AND active_since IS NOT NULL AND active_since<=$2::date`, [ids, to])).rows;
    for (const branch of branches) roster.set(Number(branch.id), branch);
    const rows = (await client.query(`SELECT j.branch_id,j.window_kind,j.window_start::text,j.window_end::text,
        j.config_revision,j.base_config_revision,j.source_id,j.source_epoch,j.projection_revision,j.last_verified_proof
        FROM integrations.sync_jobs j JOIN integrations.sync_checkpoints c
            ON c.pipeline=j.pipeline AND c.branch_id=j.branch_id AND c.window_kind=j.window_kind AND c.config_revision=j.config_revision
        WHERE j.pipeline=$1 AND j.branch_id=ANY($2::int[]) AND c.retired_at IS NULL
            AND j.mode='live' AND j.retired_at IS NULL AND j.last_verified_proof IS NOT NULL
            AND ($5::boolean OR j.last_verified_proof->>'expectedRowCount'='0')
            AND j.window_start<=$4::date AND j.window_end>=$3::date LIMIT 200001`,
    [pipeline, ids, `${from.slice(0, 7)}-01`, reportMonthEnd(to.slice(0, 7)), includeNonEmpty])).rows;
    if (rows.length > 200000) return result;
    const configs = new Map();
    if (pipeline === 'kitty' && rows.length) {
        const bounds = [`${from.slice(0, 7)}-01`, `${to.slice(0, 7)}-01`];
        const settings = (await client.query(`SELECT sc.period_month::text AS month_start,s.kitty_periods_count AS k
            FROM targets.incentive_settings s JOIN targets.schemes sc ON sc.id=s.scheme_id
            WHERE sc.period_month BETWEEN $1::date AND $2::date LIMIT 100001`, bounds)).rows;
        const cutoffs = (await client.query(`SELECT period_month::text AS month_start,scheme_name,prematured_inst_no
            FROM kitty.scheme_cutoffs WHERE period_month BETWEEN $1::date AND $2::date LIMIT 100001`, bounds)).rows;
        if (settings.length > 100000 || cutoffs.length > 100000) return result;
        for (const row of settings) {
            const month = row.month_start.slice(0, 7), cfg = configs.get(month) || { periods: 1, cutoffRows: [], settingsRows: 0 };
            cfg.periods = Number(row.k); cfg.settingsRows += 1; configs.set(month, cfg);
        }
        for (const row of cutoffs) {
            const month = row.month_start.slice(0, 7), cfg = configs.get(month) || { periods: 1, cutoffRows: [], settingsRows: 0 };
            cfg.cutoffRows.push(row); configs.set(month, cfg);
        }
    }
    const plans = new Map();
    for (const row of rows) {
        const branch = roster.get(Number(row.branch_id)), proof = row.last_verified_proof;
        if (!branch || !proof || typeof proof !== 'object') continue;
        const month = row.window_start.slice(0, 7), cfg = configs.get(month) || { periods: 1, cutoffRows: [], settingsRows: 0 };
        if (cfg.settingsRows > 1 || row.window_end.slice(0, 7) !== month) continue;
        try {
            const projection = reportProjectionRevision(pipeline);
            if (proof.contract !== REPORT_COVERAGE_CONTRACT || proof.pipeline !== pipeline || proof.branchId !== Number(branch.id) || proof.branchCode !== branch.code
                || proof.activeSince !== dateOnly(branch.active_since) || proof.windowKind !== row.window_kind
                || proof.fromDate !== row.window_start || proof.toDate !== row.window_end
                || proof.sourceId !== row.source_id || proof.sourceEpoch !== row.source_epoch
                || proof.projectionRevision !== projection || row.projection_revision !== projection
                || proof.configRevision !== row.config_revision
                || !Number.isSafeInteger(proof.expectedRowCount) || proof.expectedRowCount < 0
                || !['verified', 'verified_empty'].includes(proof.state)
                || (proof.expectedRowCount === 0 && (proof.state !== 'verified_empty' || proof.contentSha256 !== emptyHash))
                || (proof.expectedRowCount > 0 && proof.state !== 'verified')
                || !/^[1-9][0-9]*$/.test(proof.snapshotRevision || '') || !/^[a-f0-9]{64}$/.test(proof.contentSha256 || '')
                || !Number.isFinite(Date.parse(proof.asOf)) || Date.parse(proof.asOf) > Date.now() + 60000
                || !['verified', 'snapshot_verified'].includes(proof.publicationState)) continue;
            // A configured route/restore identity immediately invalidates old
            // evidence for current reads, even before job retirement runs.
            if ((env.REPORT_SOURCE_ID && env.REPORT_SOURCE_ID !== proof.sourceId)
                || (env.REPORT_SOURCE_EPOCH && env.REPORT_SOURCE_EPOCH !== proof.sourceEpoch)
                || (env.REPORT_VERIFIED_SYNC_ENABLED === '1' && (!env.REPORT_SOURCE_ID || !env.REPORT_SOURCE_EPOCH))) continue;
            const expectedThrough = row.window_end < today ? row.window_end : today;
            if (proof.coveredThrough !== expectedThrough || proof.fromDate > expectedThrough
                || istDay(proof.asOf) < expectedThrough) continue;
            if (row.window_end < today && (proof.publicationState !== 'verified' || istDay(proof.asOf) <= row.window_end)) continue;
            if (row.window_end >= today && proof.publicationState !== 'snapshot_verified') continue;
            const planKey = `${branch.id}|${month}`;
            if (!plans.has(planKey)) plans.set(planKey, planReportMonth({ month, activeSince: branch.active_since,
                through: today, includeOpenWindows: true, defaultCutoff: DEFAULT_CUTOFF, ...cfg }));
            const stream = plans.get(planKey).find(stream => stream.pipeline === pipeline && stream.windowKind === row.window_kind
                && stream.windows.some(window => window.start === row.window_start && window.end === row.window_end));
            if (!stream || row.base_config_revision !== stream.configRevision
                || row.config_revision !== bindReportConfigRevision({ baseConfigRevision: stream.configRevision,
                    sourceId: row.source_id, sourceEpoch: row.source_epoch, projectionRevision: projection, branchCode: branch.code })) continue;
            const period = pipeline === 'kitty' && row.window_kind === 'period'
                ? computePeriodWindows(month, cfg.periods).find(window => window.end === row.window_end
                    && (window.start < branch.active_since ? branch.active_since : window.start) === row.window_start) : null;
            const stored = { ...proof, branchId: Number(branch.id), ...(period ? { periodNo: period.no, canonicalStart: period.start } : {}) };
            byWindow.set(key(stored.branchId, stored.windowKind, stored.fromDate, stored.toDate), stored);
            windows.push(stored);
        } catch { /* Invalid/ambiguous stored metadata is unknown, never zero. */ }
    }
    return result;
};
