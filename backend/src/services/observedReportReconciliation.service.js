/** Retire obsolete observation plans without changing business data or proof.
 * Replacement jobs must exist before the old revision loses its lease. */
import { pool } from '../config/db.js';
import { DEFAULT_CUTOFF } from './kittyStorage.service.js';
import { planReportMonth, reportMonthEnd, shiftReportDay } from '../utils/reportSyncPlanning.js';
import { verifiedReportPublicationEnabled } from '../utils/reportPublicationMode.js';

const fail = code => Object.assign(new Error('Observed report planning could not be reconciled.'), { code });
const reject = code => { throw fail(code); };
const validDay = value => typeof value === 'string' && /^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

/** The caller first enqueues the current, contiguous day plan. This function
 * independently checks its revision under configuration locks. Reverting a
 * configuration reactivates its original jobs rather than choosing a revision
 * by creation time. Repeating the same plan preserves active retry cooldowns.
 *
 * Lock order matches queue finalization: checkpoints, jobs, roster, then Kitty
 * configuration. The branch claim gate prevents a new claim during retirement;
 * an already-running source request is fenced through its lease generation. */
export const reconcileObservedMonth = async ({ pipeline, branchId, month, currentConfigRevision, through }, { db = pool } = {}) => {
    const monthStart = `${month}-01`;
    if (!['sales', 'kitty'].includes(pipeline) || !Number.isSafeInteger(branchId) || branchId < 1 || branchId > 2147483647
        || !validDay(monthStart) || !validDay(through) || through.slice(0, 7) !== month || through > today()
        || !/^[a-f0-9]{64}$/.test(currentConfigRevision || '')) reject('REPORT_SYNC_INPUT_INVALID');
    if (verifiedReportPublicationEnabled()) reject('REPORT_LEGACY_PUBLICATION_DISABLED');
    const nextMonth = shiftReportDay(reportMonthEnd(month), 1);
    const client = await db.connect(); let broken;
    try {
        await client.query('BEGIN');
        await client.query("SET LOCAL lock_timeout='3s'");
        await client.query("SET LOCAL statement_timeout='60s'");
        await client.query("SELECT pg_advisory_xact_lock(hashtext('report-sync:'||$1),$2::int)", [pipeline, branchId]);
        // Lock all month streams in the same order as authoritative retirement;
        // only daily, non-authoritative rows below may actually be modified.
        const checkpoints = (await client.query(`SELECT window_kind,config_revision,baseline_from::text AS baseline_from,
            planned_through::text AS planned_through,verified_through,retired_at,retirement_reason
            FROM integrations.sync_checkpoints WHERE pipeline=$1 AND branch_id=$2 AND window_kind<>'discovery'
              AND baseline_from>=$3::date AND baseline_from<$4::date
            ORDER BY window_kind,config_revision LIMIT 10001 FOR UPDATE`, [pipeline, branchId, monthStart, nextMonth])).rows;
        const jobs = (await client.query(`SELECT id,window_kind,config_revision,window_start::text AS window_start,
            window_end::text AS window_end,mode,status,lease_generation,last_verified_proof,retired_at,retirement_reason
            FROM integrations.sync_jobs WHERE pipeline=$1 AND branch_id=$2
              AND window_start<$4::date AND window_end>=$3::date
            ORDER BY id LIMIT 10001 FOR UPDATE`, [pipeline, branchId, monthStart, nextMonth])).rows;
        if (jobs.length > 10000 || checkpoints.length > 10000) reject('REPORT_SYNC_RETIREMENT_LIMIT');
        if (verifiedReportPublicationEnabled() || jobs.some(job => job.mode === 'live' || job.last_verified_proof != null
            || job.retirement_reason === 'AUTHORITATIVE_SOURCE_ENABLED')
            || checkpoints.some(cp => cp.verified_through != null || cp.retirement_reason === 'AUTHORITATIVE_SOURCE_ENABLED')) {
            reject('REPORT_LEGACY_PUBLICATION_DISABLED');
        }
        await client.query('SELECT id FROM core.branches WHERE id=$1 FOR SHARE', [branchId]);
        const branch = (await client.query(`SELECT active_since::text AS active_since FROM core.v_active_branches
            WHERE id=$1 AND is_active=TRUE AND sells=TRUE AND active_since IS NOT NULL`, [branchId])).rows[0];
        if (!branch || branch.active_since > through) reject('REPORT_SYNC_BRANCH_INELIGIBLE');
        let periods = 1, cutoffRows = [];
        if (pipeline === 'kitty') {
            const [year, monthNo] = month.split('-').map(Number);
            await client.query("SELECT pg_advisory_xact_lock(hashtext('kitty.scheme_cutoffs'),$1)", [year * 100 + monthNo]);
            // Row locks cannot protect an absent settings/cutoff row against an
            // insert. These brief SHARE locks also cover that configuration race.
            await client.query('LOCK TABLE kitty.scheme_cutoffs, targets.schemes, targets.incentive_settings IN SHARE MODE');
            const settings = (await client.query(`SELECT s.kitty_periods_count AS k FROM targets.incentive_settings s
                JOIN targets.schemes sc ON sc.id=s.scheme_id WHERE sc.period_month=$1::date LIMIT 2`, [monthStart])).rows;
            if (settings.length > 1) reject('REPORT_CONFIG_AMBIGUOUS');
            periods = settings.length ? Number(settings[0].k) : 1;
            cutoffRows = (await client.query(`SELECT scheme_name,prematured_inst_no FROM kitty.scheme_cutoffs
                WHERE period_month=$1::date ORDER BY scheme_name LIMIT 10001`, [monthStart])).rows;
            if (cutoffRows.length > 10000) reject('REPORT_CONFIG_LIMIT_EXCEEDED');
        }
        let current;
        try {
            current = planReportMonth({ month, activeSince: branch.active_since, through, periods, cutoffRows, defaultCutoff: DEFAULT_CUTOFF })
                .find(stream => stream.pipeline === pipeline && stream.windowKind === 'day');
        } catch { reject('OBSERVATION_CONFIGURATION_CHANGED'); }
        if (!current || current.configRevision !== currentConfigRevision) reject('OBSERVATION_CONFIGURATION_CHANGED');
        const currentCheckpoint = checkpoints.find(cp => cp.window_kind === 'day' && cp.config_revision === currentConfigRevision);
        const daily = jobs.filter(job => job.window_kind === 'day');
        const replacement = daily.filter(job => job.config_revision === currentConfigRevision);
        const replacementDates = new Set(replacement.filter(job => job.window_start === job.window_end).map(job => job.window_start));
        if (!currentCheckpoint || currentCheckpoint.baseline_from !== current.baselineFrom
            || currentCheckpoint.planned_through < through
            || current.windows.some(window => !replacementDates.has(window.start))
            || daily.some(job => job.config_revision !== currentConfigRevision && job.window_start >= current.baselineFrom
                && !replacementDates.has(job.window_start))) {
            reject('REPORT_SYNC_REPLACEMENT_MISSING');
        }
        const obsolete = daily.filter(job => job.config_revision !== currentConfigRevision && job.retired_at == null);
        const obsoleteIds = obsolete.map(job => String(job.id));
        if (obsoleteIds.length) {
            const finished = await client.query(`UPDATE integrations.sync_attempts a SET finished_at=clock_timestamp(),
                outcome='retry',error_code='CONFIG_SUPERSEDED' FROM integrations.sync_jobs j
                WHERE j.id=ANY($1::bigint[]) AND j.status='leased' AND a.job_id=j.id
                  AND a.lease_generation=j.lease_generation AND a.finished_at IS NULL`, [obsoleteIds]);
            if (finished.rowCount !== obsolete.filter(job => job.status === 'leased').length) reject('REPORT_SYNC_LEASE_LOST');
            await client.query(`UPDATE integrations.sync_jobs SET retired_at=clock_timestamp(),retirement_reason='CONFIG_SUPERSEDED',
                lease_generation=lease_generation+CASE WHEN status='leased' THEN 1 ELSE 0 END,
                status=CASE WHEN status='leased' THEN 'retry' ELSE status END,
                lease_token=NULL,lease_owner=NULL,lease_expires_at=NULL,updated_at=clock_timestamp()
                WHERE id=ANY($1::bigint[])`, [obsoleteIds]);
        }
        await client.query(`UPDATE integrations.sync_checkpoints SET retired_at=clock_timestamp(),
            retirement_reason='CONFIG_SUPERSEDED',updated_at=clock_timestamp()
            WHERE pipeline=$1 AND branch_id=$2 AND window_kind='day' AND config_revision<>$5
              AND baseline_from>=$3::date AND baseline_from<$4::date AND retired_at IS NULL`,
        [pipeline, branchId, monthStart, nextMonth, currentConfigRevision]);
        const restoredIds = replacement.filter(job => job.retired_at != null).map(job => String(job.id));
        if (restoredIds.length) {
            await client.query(`UPDATE integrations.sync_jobs SET retired_at=NULL,retirement_reason=NULL,status='pending',
                last_error_code=CASE WHEN last_observation->>'sourceOwnerReviewRequired'='true'
                    THEN 'SALES_OBSERVED_OWNER_REVIEW_REQUIRED' ELSE NULL END,
                next_attempt_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=ANY($1::bigint[])`, [restoredIds]);
        }
        await client.query(`UPDATE integrations.sync_checkpoints SET retired_at=NULL,retirement_reason=NULL,updated_at=clock_timestamp()
            WHERE pipeline=$1 AND branch_id=$2 AND window_kind='day' AND config_revision=$3 AND retired_at IS NOT NULL`,
        [pipeline, branchId, currentConfigRevision]);
        await client.query('COMMIT');
        return { retired: obsoleteIds.length, reactivated: restoredIds.length, pipeline, branchId, month, configRevision: currentConfigRevision };
    } catch (error) {
        try { await client.query('ROLLBACK'); } catch (rollbackError) { broken = rollbackError; }
        throw error;
    } finally { client.release(broken); }
};
