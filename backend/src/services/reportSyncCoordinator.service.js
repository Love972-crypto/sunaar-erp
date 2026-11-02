import { pool } from '../config/db.js';
import { DEFAULT_CUTOFF } from './kittyStorage.service.js';
import { enqueueJobs,reconcileVerifiedMonth } from './reportSyncJobs.service.js';
import { reconcileObservedMonth } from './observedReportReconciliation.service.js';
import { recentFromDate } from '../utils/reportSyncFreshness.js';
import { planReportMonth, reportMonthsSinceOpening, reportMonthEnd, shiftReportDay } from '../utils/reportSyncPlanning.js';
import { bindReportConfigRevision,reportProjectionRevision } from '../utils/reportSourceConfig.js';
import { verifiedReportPublicationEnabled } from '../utils/reportPublicationMode.js';

const DISCOVERY_LOCK = 'integrations:report-sync:discovery:v1';
const streamKey = stream => [stream.pipeline, stream.windowKind ?? stream.window_kind, stream.configRevision ?? stream.config_revision].join('|');

const observedSnapshotKey = (branchId,pipeline,month) => `${branchId}|${pipeline}|${month}`;
/** This is a write-elision check, never permission to publish. Every expected
 * day and its checkpoint must exist in the same roster/configuration snapshot.
 * A changed, incomplete, retired or protected scope takes the locked path. */
const observedPlanAlreadyActive = (snapshot,branchId,pipeline,month,stream) => {
    if(!snapshot.complete||verifiedReportPublicationEnabled())return false;
    const key=observedSnapshotKey(branchId,pipeline,month);
    const checkpoints=snapshot.checkpoints.get(key)||[],groups=snapshot.jobs.get(key)||[];
    if(checkpoints.some(cp=>cp.verified||cp.retirement_reason==='AUTHORITATIVE_SOURCE_ENABLED')
        ||groups.some(group=>group.authority_unsafe))return false;
    const dailyCheckpoints=checkpoints.filter(cp=>cp.window_kind==='day');
    if(dailyCheckpoints.some(cp=>!cp.retired&&cp.config_revision!==stream.configRevision))return false;
    const current=dailyCheckpoints.filter(cp=>cp.config_revision===stream.configRevision);
    if(current.length!==1||current[0].retired||current[0].baseline_from!==stream.baselineFrom
        ||current[0].planned_through<stream.plannedThrough)return false;
    const daily=groups.filter(group=>group.window_kind==='day');
    if(daily.some(group=>!group.retired&&group.config_revision!==stream.configRevision))return false;
    const matching=daily.filter(group=>group.config_revision===stream.configRevision);
    if(!matching.length||matching.some(group=>group.retired||!['shadow','observed'].includes(group.mode)))return false;
    const dates=new Set();
    for(const group of matching){
        if(group.starts.length!==group.ends.length)return false;
        for(let i=0;i<group.starts.length;i++){
            if(group.starts[i]!==group.ends[i]||dates.has(group.starts[i]))return false;
            dates.add(group.starts[i]);
        }
    }
    return dates.size===stream.windows.length&&stream.windows.every(window=>dates.has(window.start));
};

/** Shadow discovery is automatic, bounded, restart-safe and roster-owned.
 * It creates control records only. No source request or financial-table write
 * is allowed here. Source adapters and verified publication remain gated. */
export const discoverReportSyncJobs = async ({ now = new Date(), branchLimit = 10, enqueue = enqueueJobs,
    reconcile = reconcileObservedMonth, db = pool } = {}) => {
    if (!Number.isInteger(branchLimit) || branchLimit < 1 || branchLimit > 50) throw new Error('Invalid discovery branch limit.');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
    const through = shiftReportDay(today, -1);
    const client = await db.connect();
    let locked = false, broken = null;
    const onError = error => { broken = error; };
    client.on?.('error', onError);
    try {
        await client.query("SET statement_timeout = '15s'");
        const ready = await client.query(`SELECT to_regclass('integrations.sync_jobs') IS NOT NULL
            AND to_regclass('integrations.sync_checkpoints') IS NOT NULL
            AND to_regclass('integrations.sync_attempts') IS NOT NULL AS ready`);
        if (!ready.rows[0]?.ready) return { state: 'storage_not_configured', mode: 'shadow', branches: 0, windows: 0 };
        const lock = await client.query('SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked', [DISCOVERY_LOCK]);
        locked = lock.rows[0]?.locked === true;
        if (!locked) return { state: 'already_running', mode: 'shadow', branches: 0, windows: 0 };
        const { rows: roster } = await client.query(`SELECT v.id, v.code, v.active_since::text AS active_since
            FROM core.v_active_branches v
            LEFT JOIN integrations.sync_checkpoints c ON c.branch_id = v.id AND c.window_kind = 'discovery' AND c.config_revision='discovery-v1'
            WHERE v.is_active = TRUE AND v.sells = TRUE
              AND v.active_since IS NOT NULL AND v.active_since <= $1::date
            GROUP BY v.id, v.code, v.active_since
            ORDER BY MAX(c.last_discovery_at) ASC NULLS FIRST, v.id
            LIMIT $2`, [through, branchLimit]);
        const summary = { state: 'source_contract_required', mode: 'shadow', through, branches: 0, streams: 0, windows: 0, issues: [] };
        const monthConfig = new Map();
        // Two configuration reads per bounded branch batch, not two queries per
        // historical month per showroom. A database failure is never K=1.
        if (roster.length) {
            const oldestMonth = roster.map(branch => branch.active_since.slice(0, 7)).sort()[0];
            const configBounds = [`${oldestMonth}-01`, `${through.slice(0, 7)}-01`];
            const settings = await client.query(`SELECT sc.period_month::text AS month_start, s.kitty_periods_count AS k
                FROM targets.incentive_settings s JOIN targets.schemes sc ON sc.id = s.scheme_id
                WHERE sc.period_month BETWEEN $1::date AND $2::date LIMIT 100001`, configBounds);
            const cutoffs = await client.query(`SELECT period_month::text AS month_start, scheme_name, prematured_inst_no
                FROM kitty.scheme_cutoffs WHERE period_month BETWEEN $1::date AND $2::date
                ORDER BY period_month, scheme_name LIMIT 100001`, configBounds);
            if (settings.rows.length > 100000 || cutoffs.rows.length > 100000) throw Object.assign(new Error('Report configuration exceeds the discovery batch limit.'), { code: 'REPORT_CONFIG_LIMIT_EXCEEDED' });
            for (const row of settings.rows) {
                const month = row.month_start.slice(0, 7);
                const cfg = monthConfig.get(month) || { periods: 1, cutoffRows: [], settingsRows: 0 };
                cfg.periods = Number(row.k); cfg.settingsRows += 1;
                monthConfig.set(month, cfg);
            }
            for (const row of cutoffs.rows) {
                const month = row.month_start.slice(0, 7);
                const cfg = monthConfig.get(month) || { periods: 1, cutoffRows: [], settingsRows: 0 };
                cfg.cutoffRows.push(row); monthConfig.set(month, cfg);
            }
        }
        for (const branch of roster) {
            if (broken) throw broken;
            let discoveryError = null;
            try {
            const { rows: existing } = await client.query(`SELECT pipeline, window_kind, config_revision,
                planned_through::text AS planned_through FROM integrations.sync_checkpoints WHERE branch_id = $1 AND window_kind <> 'discovery'`, [branch.id]);
            const checkpoints = new Map(existing.map(row => [streamKey(row), row.planned_through]));
            for (const month of reportMonthsSinceOpening(branch.active_since, through)) {
                const cfg = monthConfig.get(month) || { periods: 1, cutoffRows: [], settingsRows: 0 };
                if (cfg.settingsRows > 1) throw Object.assign(new Error('Ambiguous Kitty period configuration.'), { code: 'REPORT_CONFIG_AMBIGUOUS' });
                const streams = planReportMonth({ month, activeSince: branch.active_since, through, defaultCutoff: DEFAULT_CUTOFF, ...cfg });
                let planned = false;
                for (const stream of streams) {
                    const cursor = checkpoints.get(streamKey(stream));
                    const windows = stream.windows.filter(window => !cursor || window.end > cursor);
                    if (!windows.length) continue;
                    if (broken) throw broken;
                    await enqueue({ ...stream, windows, branchId: Number(branch.id), mode: 'shadow' }, { db });
                    summary.streams += 1;
                    summary.windows += windows.length;
                    planned = true;
                }
                // A reverted configuration can reuse an already-planned hash.
                // Reconcile even when its cursor produced no new windows. The
                // fast discovery below owns this month's open-day prefix.
                if (month < today.slice(0,7)) for (const stream of streams.filter(s=>s.windowKind==='day')) {
                    await reconcile({pipeline:stream.pipeline,branchId:Number(branch.id),month,
                        currentConfigRevision:stream.configRevision,through:stream.plannedThrough},{db});
                }
                if (planned) break; // one month per showroom per tick; older history remains discoverable
            }
            } catch (error) {
                if (broken) throw broken;
                discoveryError = /^[A-Z][A-Z0-9_]{0,79}$/.test(error.code || '') ? error.code : 'REPORT_DISCOVERY_FAILED';
                summary.issues.push({ branchId: Number(branch.id), branchCode: branch.code, errorCode: discoveryError });
            }
            // Dedicated discovery checkpoints have NO planned/verified date.
            // A failed new showroom still gets a durable issue and rotates out
            // of the head of the queue, instead of starving the next showroom.
            await client.query(`INSERT INTO integrations.sync_checkpoints
                (pipeline, branch_id, window_kind, config_revision, baseline_from, planned_through, last_discovery_at, last_discovery_error)
                SELECT pipeline, $1, 'discovery', 'discovery-v1', $2::date, NULL, clock_timestamp(), $3
                FROM unnest(ARRAY['sales','kitty']::text[]) AS pipeline
                ON CONFLICT (pipeline, branch_id, window_kind, config_revision) DO UPDATE SET
                    baseline_from = EXCLUDED.baseline_from, last_discovery_at = EXCLUDED.last_discovery_at,
                    last_discovery_error = EXCLUDED.last_discovery_error, updated_at = clock_timestamp()`, [branch.id, branch.active_since, discoveryError]);
            summary.branches += 1;
        }
        return summary;
    } finally {
        if (!broken) {
            try {
                if (locked) await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [DISCOVERY_LOCK]);
                await client.query('RESET statement_timeout');
            } catch (error) { broken = error; }
        }
        client.removeListener?.('error', onError);
        client.release(broken || undefined);
    }
};

/** Fast roster-owned discovery covers every month intersecting the three-day
 * freshness window, including month/year rollover. Full monthly prefixes
 * preserve contiguous planning; this cannot activate verified publication. */
export const discoverObservedCurrentDayJobs = async ({pipeline=null,now=new Date(),limit=500,db=pool,enqueue=enqueueJobs,
    reconcile=reconcileObservedMonth}={})=>{
    if(![null,'sales','kitty'].includes(pipeline)||!Number.isSafeInteger(limit)||limit<1||limit>500
        ||!(now instanceof Date)||!Number.isFinite(+now))throw new Error('Invalid current-day discovery input.');
    const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(now);
    const fromDate=recentFromDate(date),months=[...new Set([fromDate.slice(0,7),date.slice(0,7)])];
    const client=await db.connect();let locked=false,broken=null,inRead=false;
    const lockName='integrations:report-sync:current-day-discovery:v1';
    const summary={state:'observed_partial',date,fromDate,branches:0,windows:0,unchangedStreams:0,issues:[],sourceProofAvailable:false};
    const onError=error=>{broken=error;};client.on?.('error',onError);
    try{
        await client.query("SET statement_timeout='15s'");
        const ready=(await client.query(`SELECT to_regclass('integrations.sync_jobs') IS NOT NULL
            AND to_regclass('integrations.sync_checkpoints') IS NOT NULL AS ready`)).rows[0]?.ready;
        if(!ready)return{...summary,state:'storage_not_configured'};
        locked=(await client.query('SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked',[lockName])).rows[0]?.locked===true;
        if(!locked)return{...summary,state:'already_running'};
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');inRead=true;
        const roster=(await client.query(`SELECT v.id,v.code,v.active_since::text AS active_since FROM core.v_active_branches v
            LEFT JOIN integrations.sync_checkpoints c ON c.branch_id=v.id AND c.pipeline=COALESCE($3::text,'sales')
                AND c.window_kind='discovery' AND c.config_revision='current-day-v1'
            WHERE v.is_active=TRUE AND v.sells=TRUE AND v.active_since IS NOT NULL AND v.active_since<=$1::date
            ORDER BY c.last_discovery_at ASC NULLS FIRST,v.id LIMIT $2`,[date,limit,pipeline])).rows;
        const monthStarts=months.map(month=>`${month}-01`);
        const settings=(await client.query(`SELECT sc.period_month::text AS month_start,s.kitty_periods_count AS k
            FROM targets.incentive_settings s JOIN targets.schemes sc ON sc.id=s.scheme_id
            WHERE sc.period_month=ANY($1::date[]) LIMIT 10001`,[monthStarts])).rows;
        const cutoffRows=(await client.query(`SELECT period_month::text AS month_start,scheme_name,prematured_inst_no
            FROM kitty.scheme_cutoffs WHERE period_month=ANY($1::date[])
            ORDER BY period_month,scheme_name LIMIT 10001`,[monthStarts])).rows;
        // Read the whole bounded roster once. Group day keys per revision so
        // unchanged 500-showroom planning does not transfer thousands of job
        // objects or repeat enqueue/reconciliation transactions every minute.
        const branchIds=roster.map(branch=>Number(branch.id));
        const snapshotCheckpoints=(await client.query(`SELECT branch_id,pipeline,window_kind,config_revision,
            baseline_from::text AS baseline_from,planned_through::text AS planned_through,
            retired_at IS NOT NULL AS retired,verified_through IS NOT NULL AS verified,retirement_reason
            FROM integrations.sync_checkpoints WHERE branch_id=ANY($1::int[]) AND window_kind<>'discovery'
              AND baseline_from>=$2::date AND baseline_from<$3::date LIMIT 20001`,
        [branchIds,monthStarts[0],shiftReportDay(reportMonthEnd(months.at(-1)),1)])).rows;
        const snapshotJobs=(await client.query(`WITH months AS (SELECT unnest($2::date[]) AS month_start)
            SELECT j.branch_id,j.pipeline,m.month_start::text AS month_start,j.window_kind,j.config_revision,j.mode,
                j.retired_at IS NOT NULL AS retired,
                BOOL_OR(j.mode='live' OR j.last_verified_proof IS NOT NULL
                    OR j.retirement_reason='AUTHORITATIVE_SOURCE_ENABLED') AS authority_unsafe,
                ARRAY_AGG(j.window_start::text ORDER BY j.window_start,j.window_end) FILTER(WHERE j.window_kind='day') AS starts,
                ARRAY_AGG(j.window_end::text ORDER BY j.window_start,j.window_end) FILTER(WHERE j.window_kind='day') AS ends
            FROM integrations.sync_jobs j JOIN months m ON j.window_start<m.month_start+interval '1 month' AND j.window_end>=m.month_start
            WHERE j.branch_id=ANY($1::int[])
            GROUP BY j.branch_id,j.pipeline,m.month_start,j.window_kind,j.config_revision,j.mode,(j.retired_at IS NOT NULL)
            LIMIT 20001`,[branchIds,monthStarts])).rows;
        await client.query('ROLLBACK');inRead=false;
        if(settings.length>10000||cutoffRows.length>10000)throw Object.assign(new Error('Recent report configuration exceeds the limit.'),{code:'REPORT_CONFIG_LIMIT_EXCEEDED'});
        const configs=new Map(months.map(month=>{
            const selected=settings.filter(row=>row.month_start.slice(0,7)===month);
            return [month,{periods:selected.length?Number(selected[0].k):1,
                cutoffRows:cutoffRows.filter(row=>row.month_start.slice(0,7)===month),
                errorCode:selected.length>1?'REPORT_CONFIG_AMBIGUOUS':null}];
        }));
        const snapshot={complete:snapshotCheckpoints.length<=20000&&snapshotJobs.length<=20000,checkpoints:new Map(),jobs:new Map()};
        for(const cp of snapshotCheckpoints){
            const key=observedSnapshotKey(cp.branch_id,cp.pipeline,cp.baseline_from.slice(0,7));
            if(!snapshot.checkpoints.has(key))snapshot.checkpoints.set(key,[]);
            snapshot.checkpoints.get(key).push(cp);
        }
        for(const group of snapshotJobs){
            const key=observedSnapshotKey(group.branch_id,group.pipeline,group.month_start.slice(0,7));
            if(!snapshot.jobs.has(key))snapshot.jobs.set(key,[]);
            snapshot.jobs.get(key).push(group);
        }
        const pipelines=pipeline?[pipeline]:['sales','kitty'];
        const heartbeats=[];
        // Four plans in flight leave connections for the API and publications.
        for(let offset=0;offset<roster.length;offset+=4){
            const settled=await Promise.allSettled(roster.slice(offset,offset+4).map(async branch=>{
                const outcomes=[];
                for(const selectedPipeline of pipelines){
                    let errorCode=null;
                    for(const month of months){
                        try{
                            if(broken)throw broken;
                            const through=month===date.slice(0,7)?date:reportMonthEnd(month);
                            if(branch.active_since>through)continue;
                            const cfg=configs.get(month);
                            if(selectedPipeline==='kitty'&&cfg.errorCode)throw Object.assign(new Error('Kitty configuration unavailable.'),{code:cfg.errorCode});
                            const streams=planReportMonth({month,activeSince:branch.active_since,through,
                                ...(selectedPipeline==='kitty'?cfg:{}),defaultCutoff:DEFAULT_CUTOFF});
                            for(const stream of streams.filter(s=>s.windowKind==='day'&&s.pipeline===selectedPipeline)){
                                if(observedPlanAlreadyActive(snapshot,Number(branch.id),selectedPipeline,month,stream)){
                                    summary.unchangedStreams++;continue;
                                }
                                const result=await enqueue({...stream,branchId:Number(branch.id),mode:'observed'},{db});
                                summary.windows+=Number(result.inserted);
                                await reconcile({pipeline:selectedPipeline,branchId:Number(branch.id),month,
                                    currentConfigRevision:stream.configRevision,through:stream.plannedThrough},{db});
                            }
                        }catch(error){
                            if(broken)throw broken;
                            const monthError=/^[A-Z][A-Z0-9_]{0,79}$/.test(error.code||'')?error.code:'REPORT_CURRENT_DAY_DISCOVERY_FAILED';
                            errorCode??=monthError;
                            summary.issues.push({branchId:Number(branch.id),branchCode:branch.code,pipeline:selectedPipeline,month,errorCode:monthError});
                        }
                    }
                    outcomes.push({pipeline:selectedPipeline,errorCode});
                }
                return {branch,outcomes};
            }));
            const rejected=settled.find(result=>result.status==='rejected');if(rejected)throw rejected.reason;
            for(const result of settled){
                const {branch,outcomes}=result.value;
                for(const outcome of outcomes)heartbeats.push({branch_id:Number(branch.id),baseline_from:branch.active_since,
                    pipeline:outcome.pipeline,error_code:outcome.errorCode});
                summary.branches++;
            }
        }
        // At most 500 showrooms times two pipelines. Persist the whole bounded
        // discovery heartbeat in one statement, instead of 1,000 round trips.
        if(heartbeats.length)await client.query(`INSERT INTO integrations.sync_checkpoints
            (pipeline,branch_id,window_kind,config_revision,baseline_from,planned_through,last_discovery_at,last_discovery_error)
            SELECT h.pipeline,h.branch_id,'discovery','current-day-v1',h.baseline_from,NULL,clock_timestamp(),h.error_code
            FROM jsonb_to_recordset($1::jsonb) AS h(branch_id integer,baseline_from date,pipeline text,error_code text)
            ON CONFLICT(pipeline,branch_id,window_kind,config_revision) DO UPDATE SET
                baseline_from=EXCLUDED.baseline_from,last_discovery_at=EXCLUDED.last_discovery_at,
                last_discovery_error=EXCLUDED.last_discovery_error,updated_at=clock_timestamp()`,[JSON.stringify(heartbeats)]);
        return summary;
    }finally{
        if(!broken){try{if(inRead)await client.query('ROLLBACK');if(locked)await client.query('SELECT pg_advisory_unlock(hashtextextended($1,0))',[lockName]);await client.query('RESET statement_timeout');}catch(error){broken=error;}}
        client.removeListener?.('error',onError);client.release(broken||undefined);
    }
};

/** Called only after the configured authenticated adapter verifies capability
 * identity. All current windows plus one missing historical month per showroom
 * are planned in a bounded roster round; existing jobs recur without inserts. */
export const discoverVerifiedReportJobs=async({source,now=new Date(),limit=500,db=pool,enqueue=enqueueJobs,reconcile=reconcileVerifiedMonth}={})=>{
    if(!source||source.capabilitiesVerified!==true||!Number.isSafeInteger(limit)||limit<1||limit>500
        ||!(now instanceof Date)||!Number.isFinite(+now))throw Object.assign(new Error('Verified source discovery requires authenticated capabilities.'),{code:'REPORT_SOURCE_CAPABILITIES_REQUIRED'});
    for(const pipeline of ['sales','kitty'])if(source.projectionRevisions?.[pipeline]!==reportProjectionRevision(pipeline))
        throw Object.assign(new Error('Source projection is incompatible.'),{code:'REPORT_SOURCE_PROJECTION_MISMATCH'});
    // Validate source labels without persisting any endpoint/token fields.
    bindReportConfigRevision({baseConfigRevision:'a'.repeat(64),sourceId:source.sourceId,sourceEpoch:source.sourceEpoch,
        projectionRevision:source.projectionRevisions.sales,branchCode:'VALIDATION'});
    const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(now),currentMonth=date.slice(0,7);
    const summary={state:'live_planned',branches:0,windows:0,retired:0,issues:[],sourceId:source.sourceId,sourceEpoch:source.sourceEpoch};
    const client=await db.connect(),lockName='integrations:report-sync:verified-discovery:v1';let locked=false,broken=null,inRead=false;
    const onError=error=>{broken=error;};client.on?.('error',onError);
    try{
        await client.query("SET statement_timeout='15s'");
        locked=(await client.query('SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked',[lockName])).rows[0]?.locked===true;
        if(!locked)return{...summary,state:'already_running'};
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');inRead=true;
        const roster=(await client.query(`SELECT v.id,v.code,v.active_since::text AS active_since FROM core.v_active_branches v
            LEFT JOIN integrations.sync_checkpoints c ON c.branch_id=v.id AND c.pipeline='sales' AND c.window_kind='discovery' AND c.config_revision='verified-v1'
            WHERE v.is_active=TRUE AND v.sells=TRUE AND v.active_since IS NOT NULL AND v.active_since<=$1::date
            ORDER BY c.last_discovery_at ASC NULLS FIRST,v.id LIMIT $2`,[date,limit])).rows;
        const oldest=roster.map(branch=>branch.active_since.slice(0,7)).sort()[0]||currentMonth;
        const params=[`${oldest}-01`,`${currentMonth}-01`];
        const settings=(await client.query(`SELECT sc.period_month::text AS month_start,s.kitty_periods_count AS k
            FROM targets.incentive_settings s JOIN targets.schemes sc ON sc.id=s.scheme_id WHERE sc.period_month BETWEEN $1::date AND $2::date LIMIT 100001`,params)).rows;
        const cutoffs=(await client.query(`SELECT period_month::text AS month_start,scheme_name,prematured_inst_no FROM kitty.scheme_cutoffs
            WHERE period_month BETWEEN $1::date AND $2::date ORDER BY period_month,scheme_name LIMIT 100001`,params)).rows;
        const existing=(await client.query(`SELECT pipeline,branch_id,window_kind,config_revision,baseline_from::text AS baseline_from,
            planned_through::text AS planned_through,retired_at FROM integrations.sync_checkpoints
            WHERE branch_id=ANY($1::int[]) AND window_kind<>'discovery' LIMIT 200001`,[roster.map(branch=>branch.id)])).rows;
        await client.query('ROLLBACK');inRead=false;
        if(settings.length>100000||cutoffs.length>100000||existing.length>200000)throw Object.assign(new Error('Verified discovery exceeds its bounded inventory.'),{code:'REPORT_CONFIG_LIMIT_EXCEEDED'});
        const configs=new Map(),byBranch=new Map();
        for(const row of settings){const month=row.month_start.slice(0,7),cfg=configs.get(month)||{periods:1,cutoffRows:[],count:0};cfg.periods=Number(row.k);cfg.count++;configs.set(month,cfg);}
        for(const row of cutoffs){const month=row.month_start.slice(0,7),cfg=configs.get(month)||{periods:1,cutoffRows:[],count:0};cfg.cutoffRows.push(row);configs.set(month,cfg);}
        for(const row of existing){if(!byBranch.has(Number(row.branch_id)))byBranch.set(Number(row.branch_id),[]);byBranch.get(Number(row.branch_id)).push(row);}
        for(let offset=0;offset<roster.length;offset+=4){
            const settled=await Promise.allSettled(roster.slice(offset,offset+4).map(async branch=>{
                let errorCode=null;
                try{
                    if(broken)throw broken;
                    const previous=byBranch.get(Number(branch.id))||[],checkpoints=new Map(previous.map(cp=>[streamKey(cp),cp]));
                    let historicalPlanned=false;
                    for(const month of reportMonthsSinceOpening(branch.active_since,date)){
                        if(month!==currentMonth&&historicalPlanned)break;
                        const cfg=configs.get(month)||{periods:1,cutoffRows:[],count:0};
                        if(cfg.count>1)throw Object.assign(new Error('Ambiguous month configuration.'),{code:'REPORT_CONFIG_AMBIGUOUS'});
                        const streams=planReportMonth({month,activeSince:branch.active_since,through:date,defaultCutoff:DEFAULT_CUTOFF,...cfg,includeOpenWindows:month===currentMonth})
                            .map(stream=>({...stream,baseConfigRevision:stream.configRevision,projectionRevision:source.projectionRevisions[stream.pipeline],sourceId:source.sourceId,sourceEpoch:source.sourceEpoch,
                                configRevision:bindReportConfigRevision({baseConfigRevision:stream.configRevision,sourceId:source.sourceId,sourceEpoch:source.sourceEpoch,
                                    projectionRevision:source.projectionRevisions[stream.pipeline],branchCode:branch.code})}));
                        let changed=false;
                        for(const stream of streams){
                            const cp=checkpoints.get(streamKey(stream));
                            const windows=stream.windows.filter(window=>!cp||window.end>cp.planned_through);
                            if(windows.length){const result=await enqueue({...stream,windows,branchId:Number(branch.id),mode:'live'},{db});summary.windows+=Number(result.inserted);changed=true;}
                        }
                        for(const pipeline of ['sales','kitty']){
                            const currentStreams=streams.filter(s=>s.pipeline===pipeline),keys=new Set(currentStreams.map(streamKey));
                            const old=previous.filter(cp=>cp.pipeline===pipeline&&cp.baseline_from.slice(0,7)===month);
                            const requiresReconcile=changed||old.some(cp=>keys.has(streamKey(cp))?cp.retired_at!=null:cp.retired_at==null);
                            if(requiresReconcile){const result=await reconcile({pipeline,branchId:Number(branch.id),month,sourceId:source.sourceId,sourceEpoch:source.sourceEpoch,currentStreams},{db});summary.retired+=result.retired;changed=true;}
                        }
                        if(month!==currentMonth&&changed)historicalPlanned=true;
                    }
                }catch(error){if(broken)throw broken;errorCode=/^[A-Z][A-Z0-9_]{0,79}$/.test(error.code||'')?error.code:'REPORT_VERIFIED_DISCOVERY_FAILED';summary.issues.push({branchId:Number(branch.id),branchCode:branch.code,errorCode});}
                await client.query(`INSERT INTO integrations.sync_checkpoints(pipeline,branch_id,window_kind,config_revision,baseline_from,planned_through,last_discovery_at,last_discovery_error)
                    SELECT pipeline,$1,'discovery','verified-v1',$2::date,NULL,clock_timestamp(),$3 FROM unnest(ARRAY['sales','kitty']) AS pipeline
                    ON CONFLICT(pipeline,branch_id,window_kind,config_revision) DO UPDATE SET baseline_from=EXCLUDED.baseline_from,
                        last_discovery_at=EXCLUDED.last_discovery_at,last_discovery_error=EXCLUDED.last_discovery_error,updated_at=clock_timestamp()`,[branch.id,branch.active_since,errorCode]);
                summary.branches++;
            }));
            const rejected=settled.find(result=>result.status==='rejected');if(rejected)throw rejected.reason;
        }
        return summary;
    }finally{
        if(!broken){try{if(inRead)await client.query('ROLLBACK');if(locked)await client.query('SELECT pg_advisory_unlock(hashtextextended($1,0))',[lockName]);await client.query('RESET statement_timeout');}catch(error){broken=error;}}
        client.removeListener?.('error',onError);client.release(broken||undefined);
    }
};
