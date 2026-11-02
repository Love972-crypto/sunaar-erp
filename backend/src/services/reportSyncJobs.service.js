/** Durable control state only. No schema preparation and no legacy source call.
 * Network I/O happens outside transactions. Verified publication requires a
 * validator-issued proof; observed publication has a separate partial receipt.
 * Default work is shadow until the caller explicitly selects observed/live. */
import crypto from 'node:crypto';
import { pool } from '../config/db.js';
import { assertValidatedReportProof } from './reportSourceCoverage.service.js';
import { bindReportConfigRevision, reportProjectionRevision } from '../utils/reportSourceConfig.js';
import { verifiedReportPublicationEnabled } from '../utils/reportPublicationMode.js';
import { OBSERVED_RECENT_DAYS, OBSERVED_RETRY_SECONDS, OBSERVED_BATCH_INTERVAL_SECONDS,
    recentFromDate, observedRetrySeconds } from '../utils/reportSyncFreshness.js';

const fail = (code, message) => Object.assign(new Error(message), { code });
const invalid = () => { throw fail('REPORT_SYNC_INPUT_INVALID', 'Invalid report sync control input.'); };
const integer = (value, low, high) => {
    const n = Number(value);
    if (value == null || typeof value === 'boolean' || value === '' || !Number.isSafeInteger(n) || n < low || n > high) invalid();
    return n;
};
const day = (value) => {
    if (typeof value !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) invalid();
    const parsed = new Date(`${value}T00:00:00Z`);
    if (!Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== value) invalid();
    return value;
};
const addDay = (value, n = 1) => new Date(Date.parse(`${value}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const pipelineOf = (value, nullable = false) => { if (nullable && value == null) return null; if (!['sales','kitty'].includes(value)) invalid(); return value; };
const kindOf = (value) => { if (!['day','period','month','range'].includes(value)) invalid(); return value; };
const label = (value, max = 128) => { if (typeof value !== 'string' || !new RegExp(`^[A-Za-z0-9][A-Za-z0-9:_.-]{0,${max - 1}}$`).test(value)) invalid(); return value; };
const modeOf = (value) => { if (!['shadow','observed','live'].includes(value)) invalid(); return value; };
const errorCodeOf = (value, fallback) => typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(value) ? value : fallback;
const streamArgs = (j) => [j.pipeline, j.branch_id, j.window_kind, j.config_revision];
const streamWhere = 'pipeline=$1 AND branch_id=$2 AND window_kind=$3 AND config_revision=$4';
const jobSelect = 'j.*, j.window_start::text AS window_start, j.window_end::text AS window_end';
const checkpointSelect = 'c.*, c.baseline_from::text AS baseline_from, c.planned_through::text AS planned_through, c.verified_through::text AS verified_through';
const tx = async (db, work) => {
    const client = await db.connect(); let broken;
    try {
        await client.query('BEGIN');
        await client.query("SET LOCAL lock_timeout='3s'");
        await client.query("SET LOCAL statement_timeout='60s'");
        const result = await work(client);
        await client.query('COMMIT'); return result;
    } catch (error) { try { await client.query('ROLLBACK'); } catch (e) { broken = e; } throw error; }
    finally { client.release(broken); }
};

/** Upsert one bounded, contiguous planning segment. The cursor and jobs commit
 * together. Repeating a plan neither resets retries nor creates attempt rows. */
export const enqueueJobs = async ({ pipeline, branchId, windowKind, windows, configRevision,
    baselineFrom, plannedThrough, mode = 'shadow', sourceId = null, baseConfigRevision=null, projectionRevision=null,sourceEpoch=null }, { db = pool } = {}) => {
    pipelineOf(pipeline); integer(branchId, 1, 2147483647); kindOf(windowKind); label(configRevision); modeOf(mode);
    day(baselineFrom); day(plannedThrough);
    if (sourceId != null) label(sourceId);
    if (mode === 'live' && (sourceId == null||!/^[a-f0-9]{64}$/.test(baseConfigRevision||'')
        ||projectionRevision!==reportProjectionRevision(pipeline))) invalid();
    if(mode==='live')label(sourceEpoch);
    else if(baseConfigRevision!=null||projectionRevision!=null||sourceEpoch!=null)invalid();
    if (mode === 'observed' && windowKind !== 'day') invalid();
    if (!Array.isArray(windows) || !windows.length || windows.length > 366
        || (mode==='shadow'&&plannedThrough>=today())||(mode==='observed'&&plannedThrough>today())) invalid();
    const sorted = windows.map(w => ({ start: day(w.start), end: day(w.end) })).sort((a,b) => a.start.localeCompare(b.start));
    sorted.forEach((w,i) => {
        if (w.start > w.end || (windowKind === 'day' && w.start !== w.end) || w.end > plannedThrough
            || (i && sorted[i-1].end >= w.start)) invalid();
        if(mode==='live'&&(w.start>today()||(w.end>today()&&!['month','period'].includes(windowKind))
            ||w.start.slice(0,7)!==w.end.slice(0,7)))invalid();
    });
    return tx(db, async client => {
        const roster = (await client.query(`SELECT id, code, active_since::text AS active_since FROM core.v_active_branches
            WHERE id=$1 AND is_active=TRUE AND sells=TRUE AND active_since IS NOT NULL`, [branchId])).rows[0];
        if (!roster || roster.active_since > plannedThrough) throw fail('REPORT_SYNC_BRANCH_INELIGIBLE', 'Showroom is not trading in this window.');
        if(mode==='live'&&configRevision!==bindReportConfigRevision({baseConfigRevision,sourceId,sourceEpoch,projectionRevision,branchCode:roster.code}))invalid();
        const baseline = baselineFrom < roster.active_since ? roster.active_since : baselineFrom;
        if (baseline > plannedThrough || sorted.some(w => w.start < baseline)) invalid();
        const keys = [pipeline, branchId, windowKind, configRevision];
        await client.query(`INSERT INTO integrations.sync_checkpoints(pipeline,branch_id,window_kind,config_revision,baseline_from,planned_through)
            VALUES($1,$2,$3,$4,$5::date,$5::date) ON CONFLICT DO NOTHING`, [...keys, baseline]);
        const cp = (await client.query(`SELECT ${checkpointSelect} FROM integrations.sync_checkpoints c WHERE ${streamWhere} FOR UPDATE`, keys)).rows[0];
        if (cp.baseline_from !== baseline) throw fail('REPORT_SYNC_BASELINE_CHANGED', 'Planning baseline changed; explicit reconciliation is required.');
        const existing = (await client.query(`SELECT COUNT(*)::int AS count FROM integrations.sync_jobs WHERE ${streamWhere}`, keys)).rows[0].count;
        let next = existing ? addDay(cp.planned_through) : baseline;
        for (const w of sorted) {
            if (w.end < next) continue;
            if (w.start !== next) throw fail('REPORT_SYNC_PLAN_GAP', 'Planning cannot skip or overlap a calendar window.');
            next = addDay(w.end);
        }
        if (plannedThrough > cp.planned_through || !existing) {
            if (next !== addDay(plannedThrough)) throw fail('REPORT_SYNC_PLAN_GAP', 'Planning cursor must match the queued windows.');
        }
        const payload=JSON.stringify(sorted);
        const overlap=await client.query(`SELECT 1 FROM integrations.sync_jobs j
            JOIN jsonb_to_recordset($5::jsonb) AS w(start date,"end" date)
              ON j.window_start<=w."end" AND j.window_end>=w.start
            WHERE ${streamWhere} AND (j.window_start<>w.start OR j.window_end<>w."end") LIMIT 1`,[...keys,payload]);
        if(overlap.rowCount)throw fail('REPORT_SYNC_PLAN_OVERLAP','An existing job has different window bounds.');
        const result=await client.query(`INSERT INTO integrations.sync_jobs(pipeline,branch_id,window_kind,config_revision,window_start,window_end,mode,source_id,base_config_revision,projection_revision,source_epoch)
            SELECT $1,$2,$3,$4,w.start,w."end",$6,$7,$8,$9,$10 FROM jsonb_to_recordset($5::jsonb) AS w(start date,"end" date)
            ON CONFLICT DO NOTHING`,[...keys,payload,mode,sourceId,baseConfigRevision,projectionRevision,sourceEpoch]);
        const inserted=result.rowCount;
        await client.query(`UPDATE integrations.sync_checkpoints SET planned_through=GREATEST(planned_through,$5::date),
            updated_at=clock_timestamp() WHERE ${streamWhere}`, [...keys, plannedThrough]);
        return { inserted, pipeline, branchId: Number(branchId), baselineFrom: baseline, plannedThrough: plannedThrough > cp.planned_through ? plannedThrough : cp.planned_through };
    });
};

const leaseInput = ({ jobId, leaseToken, leaseGeneration }) => {
    integer(jobId,1,Number.MAX_SAFE_INTEGER); integer(leaseGeneration,1,Number.MAX_SAFE_INTEGER);
    if (typeof leaseToken !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(leaseToken)) invalid();
};
const backoff = (attempts) => Math.min(86400, 30 * 2 ** Math.min(12, Math.max(0, Number(attempts) - 1)));

/** Expired owners lose their fence. No attempt limit silently abandons work. */
export const recoverExpiredLeases = async ({ limit = 100 } = {}, { db = pool } = {}) => {
    limit = integer(limit,1,1000);
    const expired = (await db.query(`SELECT ${jobSelect} FROM integrations.sync_jobs j
        WHERE status='leased' AND lease_expires_at<=clock_timestamp() ORDER BY lease_expires_at,id LIMIT $1`, [limit])).rows;
    let recovered = 0;
    for (const candidate of expired) recovered += await tx(db, async client => {
        const cp = await client.query(`SELECT 1 FROM integrations.sync_checkpoints WHERE ${streamWhere} FOR UPDATE SKIP LOCKED`, streamArgs(candidate));
        if (!cp.rowCount) return 0;
        const job = (await client.query(`SELECT ${jobSelect} FROM integrations.sync_jobs j WHERE id=$1
            AND status='leased' AND lease_expires_at<=clock_timestamp() FOR UPDATE SKIP LOCKED`, [candidate.id])).rows[0];
        if (!job) return 0;
        await client.query(`UPDATE integrations.sync_attempts SET finished_at=clock_timestamp(),outcome='lease_expired',error_code='LEASE_EXPIRED'
            WHERE job_id=$1 AND lease_generation=$2 AND finished_at IS NULL`, [job.id,job.lease_generation]);
        await client.query(`UPDATE integrations.sync_jobs SET status='retry',last_error_code='LEASE_EXPIRED',
            lease_token=NULL,lease_owner=NULL,lease_expires_at=NULL,next_attempt_at=clock_timestamp()+($2::int*interval '1 second'),updated_at=clock_timestamp()
            WHERE id=$1`, [job.id,backoff(job.attempt_count)]);
        return 1;
    });
    return { recovered };
};

/** One branch/pipeline at a time across every process. Oldest-dispatched stream
 * gets a turn; three recent-window slots then one oldest-window slot prevent
 * both current refresh and historical repair from starving the other. */
export const claimJob = async ({ workerId, leaseSeconds = 120, pipeline = null, mode = 'shadow',sourceId=null,maxConcurrent=4 }, { db = pool } = {}) => {
    label(workerId,120); leaseSeconds = integer(leaseSeconds,30,600); pipelineOf(pipeline,true); modeOf(mode);
    if(mode==='observed') invalid(); // Observations always share a bounded global source batch.
    if(mode==='live')return claimVerifiedJob({workerId,leaseSeconds,pipeline,sourceId,maxConcurrent},{db});
    return tx(db, async client => {
        const cp = (await client.query(`SELECT ${checkpointSelect} FROM integrations.sync_checkpoints c
            JOIN core.v_active_branches b ON b.id=c.branch_id AND b.is_active=TRUE AND b.sells=TRUE AND b.active_since IS NOT NULL
            WHERE c.retired_at IS NULL AND ($1::text IS NULL OR c.pipeline=$1) AND NOT EXISTS (SELECT 1 FROM integrations.sync_jobs held
                WHERE held.pipeline=c.pipeline AND held.branch_id=c.branch_id AND held.status='leased')
            AND EXISTS (SELECT 1 FROM integrations.sync_jobs j WHERE j.pipeline=c.pipeline AND j.branch_id=c.branch_id
                AND j.window_kind=c.window_kind AND j.config_revision=c.config_revision AND j.mode=$2 AND j.retired_at IS NULL
                AND j.status IN ('pending','retry','source_blocked') AND j.next_attempt_at<=clock_timestamp()
                AND j.window_start>=b.active_since AND j.window_end<$3::date)
            ORDER BY c.last_dispatched_at ASC NULLS FIRST,c.updated_at,c.branch_id,c.pipeline,c.window_kind,c.config_revision
            LIMIT 1 FOR UPDATE OF c SKIP LOCKED`, [pipeline,mode,today()])).rows[0];
        if (!cp) return null;
        // Also coordinates sibling checkpoint streams (different grains/configs).
        const gate = (await client.query("SELECT pg_try_advisory_xact_lock(hashtext('report-sync:' || $1),$2::int) AS acquired", [cp.pipeline,cp.branch_id])).rows[0];
        if (!gate.acquired) return null;
        if ((await client.query("SELECT 1 FROM integrations.sync_jobs WHERE pipeline=$1 AND branch_id=$2 AND status='leased'", [cp.pipeline,cp.branch_id])).rowCount) return null;
        const job = (await client.query(`SELECT ${jobSelect} FROM integrations.sync_jobs j WHERE ${streamWhere}
            AND mode=$5 AND retired_at IS NULL AND status IN ('pending','retry','source_blocked') AND next_attempt_at<=clock_timestamp()
            AND window_start>=(SELECT active_since FROM core.v_active_branches WHERE id=$2) AND window_end<$6::date
            ORDER BY CASE WHEN MOD($7::bigint,4)<3 THEN j.window_end END DESC NULLS LAST,j.window_start,j.id
            LIMIT 1 FOR UPDATE SKIP LOCKED`, [...streamArgs(cp),mode,today(),cp.dispatch_count])).rows[0];
        if (!job) return null;
        const token = crypto.randomUUID();
        const leased = (await client.query(`UPDATE integrations.sync_jobs j SET status='leased',lease_token=$2::uuid,lease_owner=$3,
            lease_expires_at=clock_timestamp()+($4::int*interval '1 second'),lease_generation=lease_generation+1,
            attempt_count=attempt_count+1,updated_at=clock_timestamp() WHERE id=$1 RETURNING ${jobSelect}`, [job.id,token,workerId,leaseSeconds])).rows[0];
        await client.query(`INSERT INTO integrations.sync_attempts(job_id,lease_generation,worker_id) VALUES($1,$2,$3)`, [leased.id,leased.lease_generation,workerId]);
        await client.query(`UPDATE integrations.sync_checkpoints SET last_dispatched_at=clock_timestamp(),dispatch_count=dispatch_count+1
            WHERE ${streamWhere}`, streamArgs(cp));
        return leased;
    });
};

export const renewLease = async ({ jobId, leaseToken, leaseGeneration, leaseSeconds = 120 }, { db = pool } = {}) => {
    leaseInput({jobId,leaseToken,leaseGeneration}); leaseSeconds = integer(leaseSeconds,30,600);
    const result = await db.query(`UPDATE integrations.sync_jobs SET lease_expires_at=clock_timestamp()+($4::int*interval '1 second')
        WHERE id=$1 AND lease_token=$2::uuid AND lease_generation=$3 AND status='leased' AND retired_at IS NULL AND lease_expires_at>clock_timestamp()`,
    [jobId,leaseToken,leaseGeneration,leaseSeconds]);
    return { renewed: result.rowCount === 1 };
};

/** Authenticated workers share a global source cap and a durable 3:1 recent /
 * historical schedule. Due successes are rechecked; no window is abandoned. */
const claimVerifiedJob=async({workerId,leaseSeconds,pipeline,sourceId,maxConcurrent},{db})=>{
    if(sourceId!=null)label(sourceId);maxConcurrent=integer(maxConcurrent,1,4);
    return tx(db,async client=>{
        await client.query("SELECT pg_advisory_xact_lock(hashtext('report-sync-live-claim'),0)");
        const held=Number((await client.query("SELECT COUNT(*) AS count FROM integrations.sync_jobs WHERE mode='live' AND status='leased'")).rows[0].count);
        if(held>=maxConcurrent)return null;
        const latest=(await client.query('SELECT dispatch_sequence FROM integrations.sync_attempts WHERE dispatch_sequence IS NOT NULL ORDER BY dispatch_sequence DESC LIMIT 1')).rows[0];
        const sequence=latest?integer(latest.dispatch_sequence,1,Number.MAX_SAFE_INTEGER-1)+1:1,preferRecent=sequence%4!==0;
        const cutoff=addDay(today(),-7);
        const job=(await client.query(`SELECT ${jobSelect},b.code AS branch_code FROM integrations.sync_jobs j
            JOIN integrations.sync_checkpoints c ON c.pipeline=j.pipeline AND c.branch_id=j.branch_id AND c.window_kind=j.window_kind AND c.config_revision=j.config_revision
            JOIN core.v_active_branches b ON b.id=j.branch_id
            WHERE j.mode='live' AND j.retired_at IS NULL AND c.retired_at IS NULL AND j.base_config_revision IS NOT NULL
                AND j.projection_revision IS NOT NULL AND j.source_epoch IS NOT NULL
                AND j.status IN ('pending','retry','source_blocked','verified','snapshot_verified') AND j.next_attempt_at<=clock_timestamp()
                AND b.is_active=TRUE AND b.sells=TRUE AND b.active_since IS NOT NULL AND j.window_start>=b.active_since AND j.window_start<=$3::date
                AND ($1::text IS NULL OR j.pipeline=$1) AND ($2::text IS NULL OR j.source_id=$2)
                AND NOT EXISTS(SELECT 1 FROM integrations.sync_jobs held WHERE held.pipeline=j.pipeline AND held.branch_id=j.branch_id AND held.status='leased')
            ORDER BY CASE WHEN (j.window_end>=$4::date)=$5::boolean THEN 0 ELSE 1 END,
                c.last_dispatched_at ASC NULLS FIRST,j.next_attempt_at,j.window_end DESC,j.id
            LIMIT 1 FOR UPDATE OF c,j SKIP LOCKED`,[pipeline,sourceId,today(),cutoff,preferRecent])).rows[0];
        if(!job)return null;
        const gate=(await client.query("SELECT pg_try_advisory_xact_lock(hashtext('report-sync:'||$1),$2::int) AS acquired",[job.pipeline,job.branch_id])).rows[0];
        if(!gate.acquired)return null;
        if(job.projection_revision!==reportProjectionRevision(job.pipeline)||job.config_revision!==bindReportConfigRevision({baseConfigRevision:job.base_config_revision,
            sourceId:job.source_id,sourceEpoch:job.source_epoch,projectionRevision:job.projection_revision,branchCode:job.branch_code})){
            await client.query("UPDATE integrations.sync_jobs SET status='source_blocked',last_error_code='REPORT_SOURCE_CONFIG_CHANGED',next_attempt_at=clock_timestamp()+interval '5 minutes',updated_at=clock_timestamp() WHERE id=$1",[job.id]);
            return null;
        }
        const token=crypto.randomUUID();
        const leased=(await client.query(`UPDATE integrations.sync_jobs j SET status='leased',lease_token=$2::uuid,lease_owner=$3,
            lease_expires_at=clock_timestamp()+($4::int*interval '1 second'),lease_generation=lease_generation+1,attempt_count=attempt_count+1,updated_at=clock_timestamp()
            WHERE id=$1 RETURNING ${jobSelect}`,[job.id,token,workerId,leaseSeconds])).rows[0];
        await client.query(`INSERT INTO integrations.sync_attempts(job_id,lease_generation,worker_id,dispatch_sequence,dispatch_lane)
            VALUES($1,$2,$3,$4,$5)`,[leased.id,leased.lease_generation,workerId,sequence,job.window_end>=cutoff?'recent':'backfill']);
        await client.query(`UPDATE integrations.sync_checkpoints SET last_dispatched_at=clock_timestamp(),dispatch_count=dispatch_count+1 WHERE ${streamWhere}`,streamArgs(job));
        return leased;
    });
};

/** Explicit activation is confined to eligible, closed daily shadow windows.
 * Existing retry timing survives promotion; aggregate/live jobs are untouched. */
export const promoteObservedDailyJobs = async ({pipeline=null,limit=500}={}, {db=pool}={}) => {
    pipelineOf(pipeline,true);limit=integer(limit,1,500);
    const result=await db.query(`WITH selected AS (
        SELECT j.id FROM integrations.sync_jobs j JOIN core.v_active_branches b ON b.id=j.branch_id
        WHERE j.mode='shadow' AND j.retired_at IS NULL AND j.window_kind='day' AND j.status IN ('pending','retry','source_blocked')
            AND j.last_verified_proof IS NULL AND b.is_active=TRUE AND b.sells=TRUE AND b.active_since IS NOT NULL
            AND j.window_start>=b.active_since AND j.window_end<$2::date AND ($1::text IS NULL OR j.pipeline=$1)
        ORDER BY j.window_end DESC,j.id LIMIT $3 FOR UPDATE OF j SKIP LOCKED)
        UPDATE integrations.sync_jobs j SET mode='observed',updated_at=clock_timestamp()
        FROM selected s WHERE j.id=s.id`,[pipeline,today(),limit]);
    return {promoted:result.rowCount};
};

/** Upgrade existing six-hour recent retries without restarting their clock.
 * Each due time is anchored to its immutable completed attempt. This single
 * statement never takes checkpoint locks after job locks, and skips a lease
 * acquired concurrently. Retired configurations and historical days stay put. */
export const rescheduleRecentObservedRetries = async ({pipeline=null,limit=3000}={}, {db=pool}={}) => {
    pipelineOf(pipeline,true);limit=integer(limit,1,3000);
    const date=today();
    const result=await db.query(`WITH selected AS (
        SELECT j.id,a.finished_at+($4::int*interval '1 second') AS due_at
        FROM integrations.sync_jobs j
        JOIN integrations.sync_checkpoints c ON c.pipeline=j.pipeline AND c.branch_id=j.branch_id
            AND c.window_kind=j.window_kind AND c.config_revision=j.config_revision
        JOIN core.v_active_branches b ON b.id=j.branch_id
        JOIN integrations.sync_attempts a ON a.job_id=j.id AND a.lease_generation=j.lease_generation
        WHERE j.mode='observed' AND j.window_kind='day' AND j.retired_at IS NULL AND c.retired_at IS NULL
            AND j.status IN ('retry','source_blocked','observed_partial') AND a.finished_at IS NOT NULL
            AND b.is_active=TRUE AND b.sells=TRUE AND b.active_since IS NOT NULL
            AND j.window_start>=b.active_since AND j.window_start>=$2::date AND j.window_end<=$3::date
            AND ($1::text IS NULL OR j.pipeline=$1)
            AND j.next_attempt_at>a.finished_at+($4::int*interval '1 second')
        ORDER BY j.next_attempt_at,j.id LIMIT $5 FOR UPDATE OF j SKIP LOCKED)
        UPDATE integrations.sync_jobs j SET next_attempt_at=s.due_at,updated_at=clock_timestamp()
        FROM selected s WHERE j.id=s.id AND j.retired_at IS NULL
            AND j.status IN ('retry','source_blocked','observed_partial') AND j.next_attempt_at>s.due_at`,
    [pipeline,recentFromDate(date),date,OBSERVED_RETRY_SECONDS,limit]);
    return {rescheduled:result.rowCount};
};

/** One source response can serve up to 500 branch-day jobs. A global gate plus
 * persisted leases/cooldown prevents overlapping fetches after process restarts.
 * Config revisions remain per branch and must be checked by the source adapter. */
export const claimObservedBatch = async ({workerId,leaseSeconds=600,limit=500,pipeline=null,minIntervalSeconds=OBSERVED_BATCH_INTERVAL_SECONDS}, {db=pool}={}) => {
    label(workerId,120);leaseSeconds=integer(leaseSeconds,30,600);limit=integer(limit,1,500);
    minIntervalSeconds=integer(minIntervalSeconds,0,86400);pipelineOf(pipeline,true);
    const date=today(),recentFrom=recentFromDate(date);
    return tx(db,async client=>{
        const gate=(await client.query("SELECT pg_try_advisory_xact_lock(hashtext('report-sync-observed-batch-claim'),0) AS acquired")).rows[0];
        if(!gate.acquired)return null;
        // Expired leases also block until the reaper atomically records their loss.
        if((await client.query("SELECT 1 FROM integrations.sync_jobs WHERE mode='observed' AND status='leased' LIMIT 1")).rowCount)return null;
        if(minIntervalSeconds && (await client.query(`SELECT 1 FROM integrations.sync_attempts a
            JOIN integrations.sync_jobs j ON j.id=a.job_id AND j.mode='observed'
            WHERE a.started_at>clock_timestamp()-($1::int*interval '1 second') LIMIT 1`,[minIntervalSeconds])).rowCount)return null;
        const eligible=`j.mode='observed' AND j.retired_at IS NULL AND j.window_kind='day' AND j.status IN ('pending','retry','source_blocked','observed_partial')
            AND j.next_attempt_at<=clock_timestamp() AND b.is_active=TRUE AND b.sells=TRUE AND b.active_since IS NOT NULL
            AND j.window_start>=b.active_since AND j.window_end<=$2::date
            AND NOT EXISTS(SELECT 1 FROM integrations.sync_jobs held WHERE held.pipeline=j.pipeline AND held.branch_id=j.branch_id AND held.status='leased')`;
        // Persisted sequence survives restart; one shared source batch owns a
        // single slot regardless of whether it contains 1 or 500 branches.
        const previous=(await client.query(`SELECT observation->>'batchSequence' AS sequence FROM integrations.sync_attempts
            WHERE observation ? 'batchId' ORDER BY id DESC LIMIT 1`)).rows[0];
        const batchSequence=previous?.sequence==null?1:integer(previous.sequence,1,Number.MAX_SAFE_INTEGER-1)+1;
        // Six recent pipeline/day groups (two pipelines, three days), then a
        // reserved historical turn. Neither lane can permanently starve.
        const preferRecent=batchSequence%(OBSERVED_RECENT_DAYS*2+1)!==0;
        const seed=(await client.query(`SELECT j.pipeline,j.window_start::text AS date FROM integrations.sync_jobs j
            JOIN core.v_active_branches b ON b.id=j.branch_id JOIN integrations.sync_checkpoints c
              ON c.pipeline=j.pipeline AND c.branch_id=j.branch_id AND c.window_kind=j.window_kind AND c.config_revision=j.config_revision
            LEFT JOIN LATERAL (SELECT a.started_at FROM integrations.sync_attempts a
                WHERE a.job_id=j.id AND j.window_end>=$4::date ORDER BY a.lease_generation DESC LIMIT 1) last_attempt ON TRUE
            WHERE ${eligible} AND c.retired_at IS NULL AND ($1::text IS NULL OR j.pipeline=$1)
            ORDER BY CASE WHEN (j.window_end>=$4::date)=$3::boolean THEN 0 ELSE 1 END,
                CASE WHEN j.window_end>=$4::date THEN last_attempt.started_at END ASC NULLS FIRST,
                CASE WHEN j.window_end<$4::date THEN c.last_dispatched_at END ASC NULLS FIRST,
                CASE WHEN j.window_end>=$4::date THEN j.window_end END DESC NULLS LAST,
                j.next_attempt_at,j.window_end DESC,j.id LIMIT 1`,[pipeline,date,preferRecent,recentFrom])).rows[0];
        if(!seed)return null;
        // Pick exactly one revision per branch, then lock its checkpoint before its job.
        const candidates=(await client.query(`WITH ranked AS (
            SELECT j.id,j.pipeline,j.branch_id,j.window_kind,j.config_revision,
                ROW_NUMBER() OVER(PARTITION BY j.branch_id ORDER BY j.created_at DESC,j.id DESC) AS rank
            FROM integrations.sync_jobs j JOIN core.v_active_branches b ON b.id=j.branch_id
            WHERE ${eligible} AND j.pipeline=$1 AND j.window_start=$3::date AND j.window_end=$3::date)
            SELECT r.* FROM ranked r JOIN integrations.sync_checkpoints c
              ON c.pipeline=r.pipeline AND c.branch_id=r.branch_id AND c.window_kind=r.window_kind AND c.config_revision=r.config_revision
            WHERE r.rank=1 AND c.retired_at IS NULL ORDER BY c.last_dispatched_at ASC NULLS FIRST,r.branch_id LIMIT $4 FOR UPDATE OF c SKIP LOCKED`,[seed.pipeline,date,seed.date,limit])).rows;
        if(!candidates.length)return null;
        const gates=(await client.query(`SELECT id,pg_try_advisory_xact_lock(hashtext('report-sync:' || $1),id) AS acquired
            FROM unnest($2::int[]) AS id ORDER BY id`,[seed.pipeline,candidates.map(j=>j.branch_id)])).rows;
        const acquired=new Set(gates.filter(g=>g.acquired).map(g=>Number(g.id)));
        const selected=candidates.filter(j=>acquired.has(Number(j.branch_id))).map(j=>({id:String(j.id),token:crypto.randomUUID()}));
        if(!selected.length)return null;
        const jobs=(await client.query(`UPDATE integrations.sync_jobs j SET status='leased',lease_token=s.token,lease_owner=$2,
            lease_expires_at=clock_timestamp()+($3::int*interval '1 second'),lease_generation=j.lease_generation+1,
            attempt_count=j.attempt_count+1,updated_at=clock_timestamp()
            FROM jsonb_to_recordset($1::jsonb) AS s(id bigint,token uuid)
            WHERE j.id=s.id AND j.mode='observed' AND j.retired_at IS NULL AND j.status IN ('pending','retry','source_blocked','observed_partial')
              AND j.next_attempt_at<=clock_timestamp() AND NOT EXISTS(SELECT 1 FROM integrations.sync_jobs held
                  WHERE held.pipeline=j.pipeline AND held.branch_id=j.branch_id AND held.status='leased')
            RETURNING ${jobSelect}`,[JSON.stringify(selected),workerId,leaseSeconds])).rows;
        if(!jobs.length)return null;
        const batchId=crypto.randomUUID(),ids=jobs.map(j=>String(j.id));
        const schedulingLane=seed.date===date?'current':seed.date>=recentFrom?'recent':'backfill';
        await client.query(`INSERT INTO integrations.sync_attempts(job_id,lease_generation,worker_id,observation)
            SELECT id,lease_generation,$2,jsonb_build_object('batchId',$3::text,'batchSequence',$4::bigint,'schedulingLane',$5::text)
            FROM integrations.sync_jobs WHERE id=ANY($1::bigint[])`,[ids,workerId,batchId,batchSequence,schedulingLane]);
        await client.query(`UPDATE integrations.sync_checkpoints c SET last_dispatched_at=clock_timestamp(),dispatch_count=c.dispatch_count+1
            FROM integrations.sync_jobs j WHERE j.id=ANY($1::bigint[]) AND c.pipeline=j.pipeline AND c.branch_id=j.branch_id
                AND c.window_kind=j.window_kind AND c.config_revision=j.config_revision`,[ids]);
        return {...seed,batchId,batchSequence,schedulingLane,jobs};
    });
};

export const renewObservedBatch = async ({leases,leaseSeconds=600},{db=pool}={}) => {
    leaseSeconds=integer(leaseSeconds,30,600);
    if(!Array.isArray(leases)||!leases.length||leases.length>500)invalid();
    leases.forEach(leaseInput);
    const ids=leases.map(l=>String(l.jobId));if(new Set(ids).size!==ids.length)invalid();
    const result=await db.query(`UPDATE integrations.sync_jobs j SET lease_expires_at=clock_timestamp()+($2::int*interval '1 second')
        FROM jsonb_to_recordset($1::jsonb) AS l("jobId" bigint,"leaseToken" uuid,"leaseGeneration" bigint)
        WHERE j.id=l."jobId" AND j.lease_token=l."leaseToken" AND j.lease_generation=l."leaseGeneration"
            AND j.mode='observed' AND j.status='leased' AND j.retired_at IS NULL AND j.lease_expires_at>clock_timestamp() RETURNING j.id`,[JSON.stringify(leases),leaseSeconds]);
    const renewed=new Set(result.rows.map(r=>String(r.id)));
    return {renewed:renewed.size,lostJobIds:ids.filter(id=>!renewed.has(id))};
};

const observationWarnings=new Set(['SOURCE_REPORT_INCOMPLETE']);
const timestampOf=value=>{
    const parsed=value instanceof Date?value:new Date(value);
    if((!(value instanceof Date)&&typeof value!=='string')||!Number.isFinite(+parsed))invalid();
    const iso=parsed.toISOString();if(typeof value==='string'&&value!==iso)invalid();return iso;
};
const observationOf=(value,sourceStartedAt)=>{
    if(!value||typeof value!=='object'||Array.isArray(value))invalid();
    const keys=new Set(['batchId','sourceRows','contentSha256','sourceWarnings','sourceStartedAt','sourceFinishedAt','configRevision']);
    if(Object.keys(value).some(key=>!keys.has(key)))invalid();
    leaseInput({jobId:1,leaseGeneration:1,leaseToken:value.batchId});
    const sourceRows=integer(value.sourceRows,1,10000000);
    if(typeof value.contentSha256!=='string'||!/^[0-9a-f]{64}$/.test(value.contentSha256))invalid();
    if(!Array.isArray(value.sourceWarnings)||value.sourceWarnings.length>10||value.sourceWarnings.some(w=>!observationWarnings.has(w)))invalid();
    const started=timestampOf(sourceStartedAt),finished=timestampOf(value.sourceFinishedAt);
    if(started!==timestampOf(value.sourceStartedAt)||finished<started||Date.parse(finished)>Date.now()+30000||Date.now()-Date.parse(started)>1800000)invalid();
    if(value.configRevision!=null)label(value.configRevision);
    return Object.freeze({batchId:value.batchId,sourceRows,contentSha256:value.contentSha256,
        sourceWarnings:Object.freeze([...new Set(value.sourceWarnings)]),sourceStartedAt:started,sourceFinishedAt:finished,
        ...(value.configRevision!=null?{configRevision:value.configRevision}:{})});
};

/** Additive facts and their observation receipt commit atomically. This path
 * cannot certify completeness, erase data, or advance any verified cursor.
 * The domain callback must enforce insert-only reconciliation under its locks. */
export const finalizeObservedAttempt = async ({jobId,leaseToken,leaseGeneration,sourceStartedAt,observation,persist,retryAfterSeconds},{db=pool}={})=>{
    leaseInput({jobId,leaseToken,leaseGeneration});if(retryAfterSeconds!=null)retryAfterSeconds=integer(retryAfterSeconds,1,86400);
    if(typeof persist!=='function')throw fail('REPORT_SYNC_PUBLISHER_REQUIRED','Observed publication requires the transactional domain publisher.');
    const metadata=observationOf(observation,sourceStartedAt);
    const candidate=(await db.query('SELECT * FROM integrations.sync_jobs WHERE id=$1',[jobId])).rows[0];
    if(!candidate)throw fail('REPORT_SYNC_LEASE_LOST','Report sync lease is no longer owned.');
    return tx(db,async client=>{
        await client.query(`SELECT 1 FROM integrations.sync_checkpoints WHERE ${streamWhere} FOR UPDATE`,streamArgs(candidate));
        const job=(await client.query(`SELECT ${jobSelect} FROM integrations.sync_jobs j WHERE id=$1 AND lease_token=$2::uuid
            AND lease_generation=$3 AND status='leased' AND retired_at IS NULL AND lease_expires_at>clock_timestamp() FOR UPDATE`,[jobId,leaseToken,leaseGeneration])).rows[0];
        if(!job)throw fail('REPORT_SYNC_LEASE_LOST','Report sync lease is no longer owned.');
        if(job.mode!=='observed'||job.window_kind!=='day'||job.window_end>today()||job.last_verified_proof!=null)invalid();
        if(metadata.configRevision!=null&&metadata.configRevision!==job.config_revision)invalid();
        const attempt=(await client.query(`SELECT started_at,observation FROM integrations.sync_attempts
            WHERE job_id=$1 AND lease_generation=$2 AND finished_at IS NULL`,[jobId,leaseGeneration])).rows[0];
        if(!attempt||attempt.observation?.batchId!==metadata.batchId||Date.parse(metadata.sourceStartedAt)<+new Date(attempt.started_at)-30000)invalid();
        await client.query('SELECT id FROM core.branches WHERE id=$1 FOR SHARE',[job.branch_id]);
        const branch=(await client.query(`SELECT active_since::text AS active_since FROM core.v_active_branches
            WHERE id=$1 AND is_active=TRUE AND sells=TRUE AND active_since IS NOT NULL`,[job.branch_id])).rows[0];
        if(!branch||job.window_start<branch.active_since)throw fail('REPORT_SYNC_BRANCH_INELIGIBLE','Showroom is no longer eligible.');
        const saved=await persist(client);
        const observedRows=integer(saved?.observedRows,1,10000000),existingRows=integer(saved?.existingRows,0,10000000),insertedRows=integer(saved?.insertedRows,0,10000000);
        const updatedRows=saved?.updatedRows==null?0:integer(saved.updatedRows,0,existingRows);
        const refreshedRows=saved?.refreshedRows==null?0:integer(saved.refreshedRows,0,existingRows);
        if(refreshedRows>0&&job.pipeline!=='kitty')invalid();
        const sourceOwnershipConflicts=saved?.sourceOwnershipConflicts==null?0:integer(saved.sourceOwnershipConflicts,0,existingRows);
        if(sourceOwnershipConflicts>0&&(job.pipeline!=='sales'||job.window_end!==today()))invalid();
        if(saved.sourceProofAvailable!==false||observedRows!==metadata.sourceRows||existingRows+insertedRows!==observedRows)
            throw fail('REPORT_SYNC_PERSISTENCE_MISMATCH','Stored observation counts do not match the scoped source response.');
        observationOf(metadata,sourceStartedAt); // A long callback cannot publish expired staged data.
        const sourceOwnerReviewRequired=sourceOwnershipConflicts>0||job.last_observation?.sourceOwnerReviewRequired===true;
        const reviewCode=sourceOwnerReviewRequired?'SALES_OBSERVED_OWNER_REVIEW_REQUIRED':null;
        const receipt={...metadata,observedRows,existingRows,insertedRows,updatedRows,sourceOwnershipConflicts,sourceOwnerReviewRequired,sourceProofAvailable:false,
            ...(refreshedRows>0?{refreshedRows}:{}),
            ...(attempt.observation.batchSequence!=null?{batchSequence:attempt.observation.batchSequence,schedulingLane:attempt.observation.schedulingLane}:{})};
        const delay=retryAfterSeconds??observedRetrySeconds(job.window_end,today());
        const changed=await client.query(`UPDATE integrations.sync_jobs SET status='observed_partial',last_error_code=$6,last_observation=$4::jsonb,
            lease_token=NULL,lease_owner=NULL,lease_expires_at=NULL,next_attempt_at=clock_timestamp()+($5::int*interval '1 second'),updated_at=clock_timestamp()
            WHERE id=$1 AND lease_token=$2::uuid AND lease_generation=$3 AND status='leased' AND lease_expires_at>clock_timestamp()`,
        [jobId,leaseToken,leaseGeneration,JSON.stringify(receipt),delay,reviewCode]);
        if(!changed.rowCount)throw fail('REPORT_SYNC_LEASE_LOST','Lease expired during publication; writes rolled back.');
        const recorded=await client.query(`UPDATE integrations.sync_attempts SET finished_at=clock_timestamp(),outcome='observed_partial',observation=$3::jsonb,proof=NULL,error_code=$4
            WHERE job_id=$1 AND lease_generation=$2 AND finished_at IS NULL`,[jobId,leaseGeneration,JSON.stringify(receipt),reviewCode]);
        if(recorded.rowCount!==1)throw fail('REPORT_SYNC_LEASE_LOST','Report sync attempt is no longer owned.');
        return {jobId:String(jobId),outcome:'observed_partial',observedRows,existingRows,insertedRows,updatedRows,
            ...(refreshedRows>0?{refreshedRows}:{}),sourceOwnershipConflicts,sourceOwnerReviewRequired,observation:receipt};
    });
};

/** Replacement live jobs must already exist before any prior configuration or
 * legacy stream is retired. In-flight owners lose their token/generation and
 * their unfinished attempt is recorded; financial rows are never touched. */
export const reconcileVerifiedMonth=async({pipeline,branchId,month,sourceId,sourceEpoch,currentStreams},{db=pool}={})=>{
    pipelineOf(pipeline);integer(branchId,1,2147483647);label(sourceId);label(sourceEpoch);day(`${month}-01`);
    if(!Array.isArray(currentStreams)||!currentStreams.length||currentStreams.length>4)invalid();
    const keep=currentStreams.map(stream=>{kindOf(stream.windowKind);label(stream.configRevision);return{kind:stream.windowKind,revision:stream.configRevision};});
    if(new Set(keep.map(s=>s.kind)).size!==keep.length)invalid();
    return tx(db,async client=>{
        await client.query("SELECT pg_advisory_xact_lock(hashtext('report-sync:'||$1),$2::int)",[pipeline,branchId]);
        const cps=(await client.query(`SELECT ${checkpointSelect} FROM integrations.sync_checkpoints c
            WHERE pipeline=$1 AND branch_id=$2 AND window_kind<>'discovery' AND baseline_from>=($3::date)
                AND baseline_from<($3::date+interval '1 month') ORDER BY window_kind,config_revision FOR UPDATE`,[pipeline,branchId,`${month}-01`])).rows;
        const jobs=(await client.query(`SELECT id,mode,source_id,source_epoch,window_kind,config_revision FROM integrations.sync_jobs
            WHERE pipeline=$1 AND branch_id=$2 AND window_start>=$3::date AND window_start<($3::date+interval '1 month')
            ORDER BY id LIMIT 10001 FOR UPDATE`,[pipeline,branchId,`${month}-01`])).rows;
        if(jobs.length>10000)throw fail('REPORT_SYNC_RETIREMENT_LIMIT','Too many configuration revisions require explicit review.');
        for(const key of keep)if(!jobs.some(job=>job.mode==='live'&&job.source_id===sourceId&&job.source_epoch===sourceEpoch
            &&job.window_kind===key.kind&&job.config_revision===key.revision))throw fail('REPORT_SYNC_REPLACEMENT_MISSING','Current source jobs must exist before retirement.');
        let retired=0;
        for(const cp of cps){
            const current=keep.some(key=>key.kind===cp.window_kind&&key.revision===cp.config_revision);
            const ids=jobs.filter(job=>job.window_kind===cp.window_kind&&job.config_revision===cp.config_revision).map(job=>String(job.id));
            if(current){
                await client.query(`UPDATE integrations.sync_checkpoints SET retired_at=NULL,retirement_reason=NULL WHERE ${streamWhere} AND retired_at IS NOT NULL`,streamArgs(cp));
                if(ids.length)await client.query(`UPDATE integrations.sync_jobs SET retired_at=NULL,retirement_reason=NULL,status='pending',last_error_code=NULL,
                    next_attempt_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=ANY($1::bigint[]) AND retired_at IS NOT NULL`,[ids]);
                continue;
            }
            const reason=jobs.some(job=>ids.includes(String(job.id))&&job.mode!=='live')?'AUTHORITATIVE_SOURCE_ENABLED':'CONFIG_SUPERSEDED';
            if(ids.length){
                await client.query(`UPDATE integrations.sync_attempts a SET finished_at=clock_timestamp(),outcome='retry',error_code=$2
                    FROM integrations.sync_jobs j WHERE j.id=ANY($1::bigint[]) AND j.status='leased' AND a.job_id=j.id
                        AND a.lease_generation=j.lease_generation AND a.finished_at IS NULL`,[ids,reason]);
                retired+=(await client.query(`UPDATE integrations.sync_jobs SET retired_at=clock_timestamp(),retirement_reason=$2,
                    lease_generation=lease_generation+CASE WHEN status='leased' THEN 1 ELSE 0 END,
                    status=CASE WHEN status='leased' THEN 'retry' ELSE status END,lease_token=NULL,lease_owner=NULL,lease_expires_at=NULL,
                    updated_at=clock_timestamp() WHERE id=ANY($1::bigint[]) AND retired_at IS NULL`,[ids,reason])).rowCount;
            }
            await client.query(`UPDATE integrations.sync_checkpoints SET retired_at=COALESCE(retired_at,clock_timestamp()),retirement_reason=$5
                WHERE ${streamWhere}`, [...streamArgs(cp),reason]);
        }
        return{retired};
    });
};

/** Success is impossible without a branded validated proof and an atomic domain
 * publisher. A lease lost before or during publication rolls back its facts.
 * persist(client,proof) returns {rowCount,contentSha256} for the stored result. */
export const finishAttempt = async ({ jobId, leaseToken, leaseGeneration, outcome, errorCode,
    retryAfterSeconds, proof, persist }, { db = pool } = {}) => {
    leaseInput({jobId,leaseToken,leaseGeneration});
    if (!['retry','source_blocked','verified'].includes(outcome)) invalid();
    if (retryAfterSeconds != null) retryAfterSeconds = integer(retryAfterSeconds,1,86400);
    if (outcome === 'verified' && typeof persist !== 'function') throw fail('REPORT_SYNC_PUBLISHER_REQUIRED', 'Verified publication requires the transactional domain publisher.');
    const candidate = (await db.query('SELECT * FROM integrations.sync_jobs WHERE id=$1',[jobId])).rows[0];
    if (!candidate) throw fail('REPORT_SYNC_LEASE_LOST','Report sync lease is no longer owned.');
    return tx(db, async client => {
        const cp = (await client.query(`SELECT ${checkpointSelect} FROM integrations.sync_checkpoints c WHERE ${streamWhere} FOR UPDATE`,streamArgs(candidate))).rows[0];
        const job = (await client.query(`SELECT ${jobSelect} FROM integrations.sync_jobs j WHERE id=$1 AND lease_token=$2::uuid
            AND lease_generation=$3 AND status='leased' AND retired_at IS NULL AND lease_expires_at>clock_timestamp() FOR UPDATE`,[jobId,leaseToken,leaseGeneration])).rows[0];
        if (!job) throw fail('REPORT_SYNC_LEASE_LOST','Report sync lease is no longer owned.');
        let receipt = null,effectiveOutcome=outcome;
        if (outcome === 'verified') {
            if (job.mode !== 'live') throw fail('REPORT_SYNC_SHADOW_PUBLICATION','Only explicitly configured live jobs may publish source proof.');
            await client.query('SELECT id FROM core.branches WHERE id=$1 FOR SHARE',[job.branch_id]);
            const branch = (await client.query(`SELECT id,code,active_since::text AS active_since FROM core.v_active_branches
                WHERE id=$1 AND is_active=TRUE AND sells=TRUE AND active_since IS NOT NULL`,[job.branch_id])).rows[0];
            if (!branch || job.window_start<branch.active_since) throw fail('REPORT_SYNC_BRANCH_INELIGIBLE','Showroom is no longer eligible.');
            if(job.projection_revision!==reportProjectionRevision(job.pipeline)||job.config_revision!==bindReportConfigRevision({baseConfigRevision:job.base_config_revision,
                sourceId:job.source_id,sourceEpoch:job.source_epoch,projectionRevision:job.projection_revision,branchCode:branch.code}))
                throw fail('REPORT_SYNC_SOURCE_BINDING_CHANGED','Source/configuration binding no longer matches this showroom.');
            const coveredThrough=job.window_end<today()?job.window_end:today();
            const expectedScope={pipeline:job.pipeline,sourceId:job.source_id,branchId:Number(job.branch_id),branchCode:branch.code,
                windowKind:job.window_kind,fromDate:job.window_start,toDate:job.window_end,configRevision:job.config_revision,activeSince:branch.active_since,
                projectionRevision:job.projection_revision,sourceEpoch:job.source_epoch,coveredThrough};
            assertValidatedReportProof(proof,expectedScope,{now:new Date(),previousProof:job.last_verified_proof});
            const sourceDay=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date(proof.asOf));
            effectiveOutcome=job.window_end>=today()?'snapshot_verified':'verified';
            if(effectiveOutcome==='verified'&&sourceDay<=job.window_end)throw fail('REPORT_SYNC_WINDOW_NOT_CLOSED_AT_SOURCE','The source snapshot predates the end of the complete window.');
            const saved = await persist(client,proof);
            if (saved?.rowCount !== proof.expectedRowCount || saved?.contentSha256 !== proof.contentSha256)
                throw fail('REPORT_SYNC_PERSISTENCE_MISMATCH','Stored data does not match the validated source proof.');
            assertValidatedReportProof(proof,expectedScope,{now:new Date(),previousProof:job.last_verified_proof});
            // Only validator-owned public metadata, never its non-enumerable rows.
            receipt = {...JSON.parse(JSON.stringify(proof)),publicationState:effectiveOutcome};
        }
        const code = outcome==='verified' ? null : errorCodeOf(errorCode,outcome==='source_blocked'?'SOURCE_CONTRACT_UNAVAILABLE':'SYNC_ATTEMPT_FAILED');
        const delay = retryAfterSeconds ?? (outcome==='verified'?(effectiveOutcome==='snapshot_verified'?300:21600):outcome==='source_blocked'?3600:backoff(job.attempt_count));
        const changed = await client.query(`UPDATE integrations.sync_jobs SET status=$4,last_error_code=$5,last_verified_proof=COALESCE($6::jsonb,last_verified_proof),
            lease_token=NULL,lease_owner=NULL,lease_expires_at=NULL,next_attempt_at=clock_timestamp()+($7::int*interval '1 second'),updated_at=clock_timestamp()
            WHERE id=$1 AND lease_token=$2::uuid AND lease_generation=$3 AND status='leased' AND retired_at IS NULL AND lease_expires_at>clock_timestamp()`,
        [jobId,leaseToken,leaseGeneration,effectiveOutcome,code,receipt?JSON.stringify(receipt):null,delay]);
        if (!changed.rowCount) throw fail('REPORT_SYNC_LEASE_LOST','Lease expired during publication; writes rolled back.');
        await client.query(`UPDATE integrations.sync_attempts SET finished_at=clock_timestamp(),outcome=$3,error_code=$4,proof=$5::jsonb
            WHERE job_id=$1 AND lease_generation=$2 AND finished_at IS NULL`,[jobId,leaseGeneration,effectiveOutcome,code,receipt?JSON.stringify(receipt):null]);
        if (effectiveOutcome==='verified') {
            const windows=(await client.query(`SELECT window_start::text AS start,window_end::text AS end,last_verified_proof FROM integrations.sync_jobs
                WHERE ${streamWhere} AND retired_at IS NULL AND window_end<$5::date ORDER BY window_start`,[...streamArgs(job),today()])).rows;
            let next=cp.baseline_from,through=null;
            for (const window of windows) {
                if (window.start!==next || window.last_verified_proof?.publicationState!=='verified'
                    ||window.last_verified_proof?.coveredThrough!==window.end) break;
                through=window.end;next=addDay(window.end);
            }
            await client.query(`UPDATE integrations.sync_checkpoints SET verified_through=$5::date,updated_at=clock_timestamp()
                WHERE ${streamWhere}`,[...streamArgs(job),through]);
        }
        return { jobId:String(jobId),outcome:effectiveOutcome,errorCode:code };
    });
};

export const listCheckpointStreams = async ({ pipeline = null, limit = 1000 } = {}, { db = pool } = {}) => {
    pipelineOf(pipeline,true);limit=integer(limit,1,5000);
    return (await db.query(`SELECT ${checkpointSelect} FROM integrations.sync_checkpoints c
        JOIN core.v_active_branches b ON b.id=c.branch_id AND b.is_active=TRUE AND b.sells=TRUE
        WHERE c.retired_at IS NULL AND ($1::text IS NULL OR c.pipeline=$1) ORDER BY c.updated_at,c.branch_id LIMIT $2`,[pipeline,limit])).rows;
};
export const getSyncControlStatus = async ({ pipeline = null } = {}, { db = pool } = {}) => {
    pipelineOf(pipeline,true);
    const client=await db.connect();let broken;
    try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query("SET LOCAL statement_timeout='15s'");
    const rows=(await client.query(`SELECT j.pipeline,j.mode,j.status,COUNT(*)::int AS jobs,MIN(j.window_start)::text AS oldest_window,
        MIN(next_attempt_at) FILTER (WHERE status IN ('pending','retry','source_blocked','observed_partial','verified','snapshot_verified')) AS oldest_due,
        COUNT(*) FILTER (WHERE status='leased' AND lease_expires_at<=clock_timestamp())::int AS expired_leases
        FROM integrations.sync_jobs j JOIN core.v_active_branches b ON b.id=j.branch_id
        WHERE j.retired_at IS NULL AND b.is_active=TRUE AND b.sells=TRUE AND b.active_since IS NOT NULL AND j.window_start>=b.active_since
        AND ($1::text IS NULL OR j.pipeline=$1) GROUP BY j.pipeline,j.mode,j.status ORDER BY j.pipeline,j.mode,j.status`,[pipeline])).rows;
    const discoveryCoverage=(await client.query(`WITH expected AS (SELECT id FROM core.v_active_branches
        WHERE is_active=TRUE AND sells=TRUE AND active_since IS NOT NULL AND active_since<=$2::date)
        SELECT p.pipeline,COUNT(b.id)::int AS expected_branches,
            COUNT(c.last_discovery_at)::int AS discovered_branches,
            COUNT(*) FILTER(WHERE b.id IS NOT NULL AND c.last_discovery_at IS NULL)::int AS never_discovered_branches,
            COUNT(c.last_discovery_error)::int AS issue_branches,
            MIN(c.last_discovery_at) AS oldest_discovery_at,MAX(c.last_discovery_at) AS latest_discovery_at
        FROM (VALUES('sales'),('kitty')) AS p(pipeline) LEFT JOIN expected b ON TRUE
        LEFT JOIN LATERAL (SELECT d.last_discovery_at,d.last_discovery_error FROM integrations.sync_checkpoints d
            WHERE d.pipeline=p.pipeline AND d.branch_id=b.id AND d.window_kind='discovery'
                AND d.config_revision=ANY($3::text[])
            ORDER BY d.last_discovery_at DESC NULLS LAST LIMIT 1) c ON TRUE
        WHERE ($1::text IS NULL OR p.pipeline=$1) GROUP BY p.pipeline ORDER BY p.pipeline`,
        [pipeline,today(),verifiedReportPublicationEnabled()?['verified-v1']:['discovery-v1','current-day-v1']])).rows;
    const discoveryIssues=(await client.query(`SELECT c.pipeline,c.branch_id,b.code AS branch_code,c.config_revision AS discovery_kind,c.last_discovery_error AS error_code,c.last_discovery_at
        FROM integrations.sync_checkpoints c JOIN core.v_active_branches b ON b.id=c.branch_id
        WHERE b.is_active=TRUE AND b.sells=TRUE AND b.active_since IS NOT NULL AND b.active_since<=$2::date
            AND c.window_kind='discovery' AND c.config_revision IN ('discovery-v1','current-day-v1','verified-v1','report-source-v1') AND c.last_discovery_error IS NOT NULL
            AND ($1::text IS NULL OR c.pipeline=$1)
        ORDER BY c.last_discovery_at DESC,c.branch_id,c.pipeline LIMIT 100`,[pipeline,today()])).rows;
    // Keep failed observations visible during their retry cooldown as well as
    // when due. Only fixed codes/scope/timing are exposed, never source payloads.
    const observedIssuesWhere=`j.mode IN ('observed','live') AND j.retired_at IS NULL AND j.status IN ('retry','source_blocked','observed_partial') AND j.last_error_code IS NOT NULL
        AND b.is_active=TRUE AND b.sells=TRUE AND b.active_since IS NOT NULL AND j.window_start>=b.active_since
        AND j.window_start<=$2::date AND ($1::text IS NULL OR j.pipeline=$1)`;
    const issueCounts=(await client.query(`SELECT COUNT(*)::int AS total,
        COUNT(*) FILTER(WHERE j.next_attempt_at<=NOW())::int AS due
        FROM integrations.sync_jobs j JOIN core.v_active_branches b ON b.id=j.branch_id
        WHERE ${observedIssuesWhere}`,[pipeline,today()])).rows[0];
    const queueIssues=(await client.query(`SELECT j.id AS job_id,j.pipeline,j.mode,j.branch_id,b.code AS branch_code,
        j.window_start::text AS from_date,j.window_end::text AS to_date,j.status,j.last_error_code AS error_code,
        j.attempt_count,j.next_attempt_at,j.next_attempt_at<=NOW() AS is_due,j.updated_at
        FROM integrations.sync_jobs j JOIN core.v_active_branches b ON b.id=j.branch_id
        WHERE ${observedIssuesWhere} ORDER BY j.next_attempt_at,j.updated_at,j.id LIMIT 100`,[pipeline,today()])).rows;
    // The details list is bounded, but a 500-showroom attention filter must
    // never mistake absence from that sample for absence of an incident.
    const branchIssueCounts=(await client.query(`SELECT branch_id,SUM(issue_count)::int AS count FROM (
        SELECT j.branch_id,COUNT(*)::int AS issue_count FROM integrations.sync_jobs j
            JOIN core.v_active_branches b ON b.id=j.branch_id WHERE ${observedIssuesWhere} GROUP BY j.branch_id
        UNION ALL
        SELECT c.branch_id,COUNT(*)::int AS issue_count FROM integrations.sync_checkpoints c
            JOIN core.v_active_branches b ON b.id=c.branch_id
            WHERE b.is_active=TRUE AND b.sells=TRUE AND b.active_since IS NOT NULL AND b.active_since<=$2::date
                AND c.window_kind='discovery' AND c.config_revision=ANY($3::text[]) AND c.last_discovery_error IS NOT NULL
                AND ($1::text IS NULL OR c.pipeline=$1) GROUP BY c.branch_id
        ) incidents GROUP BY branch_id ORDER BY branch_id`, [pipeline,today(),verifiedReportPublicationEnabled()
            ?['verified-v1','report-source-v1']:['discovery-v1','current-day-v1','report-source-v1']])).rows;
    const sourceStatus=(await client.query(`SELECT j.pipeline,j.source_id,j.source_epoch,COUNT(*)::int AS jobs,
        COUNT(*) FILTER(WHERE j.last_verified_proof IS NULL)::int AS never_proven_jobs,
        COUNT(*) FILTER(WHERE j.status='snapshot_verified')::int AS current_snapshot_jobs,
        MAX((j.last_verified_proof->>'asOf')::timestamptz) AS latest_proof_at,
        MIN((j.last_verified_proof->>'asOf')::timestamptz) AS oldest_proof_at,
        MAX(j.updated_at) FILTER(WHERE j.last_error_code IS NOT NULL) AS last_issue_at
        FROM integrations.sync_jobs j JOIN core.v_active_branches b ON b.id=j.branch_id
        WHERE j.mode='live' AND j.retired_at IS NULL AND b.is_active=TRUE AND b.sells=TRUE AND b.active_since IS NOT NULL
            AND j.window_start>=b.active_since AND ($1::text IS NULL OR j.pipeline=$1)
        GROUP BY j.pipeline,j.source_id,j.source_epoch ORDER BY j.pipeline,j.source_id,j.source_epoch`,[pipeline])).rows;
    await client.query('ROLLBACK');
    return { rows, discoveryCoverage, discoveryIssues, discoveryIssueLimit:100,
        queueIssues,queueIssueCount:issueCounts.total,queueDueIssueCount:issueCounts.due,queueIssueLimit:100,branchIssueCounts,sourceStatus };
    } catch(error) { try{await client.query('ROLLBACK');}catch(e){broken=e;}throw error; }
    finally{client.release(broken);}
};
