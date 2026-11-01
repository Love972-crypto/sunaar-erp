import { pool } from '../config/db.js';
import { DEFAULT_CUTOFF } from './kittyStorage.service.js';
import { enqueueJobs,reconcileVerifiedMonth } from './reportSyncJobs.service.js';
import { planReportMonth, reportMonthsSinceOpening, shiftReportDay } from '../utils/reportSyncPlanning.js';
import { bindReportConfigRevision,reportProjectionRevision } from '../utils/reportSourceConfig.js';

const DISCOVERY_LOCK = 'integrations:report-sync:discovery:v1';
const streamKey = stream => [stream.pipeline, stream.windowKind ?? stream.window_kind, stream.configRevision ?? stream.config_revision].join('|');

/** Shadow discovery is automatic, bounded, restart-safe and roster-owned.
 * It creates control records only. No source request or financial-table write
 * is allowed here. Source adapters and verified publication remain gated. */
export const discoverReportSyncJobs = async ({ now = new Date(), branchLimit = 10, enqueue = enqueueJobs, db = pool } = {}) => {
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

/** Fast roster-owned discovery for incomplete observations of today's sales
 * and Kitty. The full month prefix is queued so planned_through never jumps
 * across a missing calendar day. It cannot activate verified publication. */
export const discoverObservedCurrentDayJobs = async ({pipeline=null,now=new Date(),limit=500,db=pool,enqueue=enqueueJobs}={})=>{
    if(![null,'sales','kitty'].includes(pipeline)||!Number.isSafeInteger(limit)||limit<1||limit>500
        ||!(now instanceof Date)||!Number.isFinite(+now))throw new Error('Invalid current-day discovery input.');
    const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(now),month=date.slice(0,7);
    const client=await db.connect();let locked=false,broken=null,inRead=false;
    const lockName='integrations:report-sync:current-day-discovery:v1';
    const summary={state:'observed_partial',date,branches:0,windows:0,issues:[],sourceProofAvailable:false};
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
        const settings=(await client.query(`SELECT s.kitty_periods_count AS k FROM targets.incentive_settings s
            JOIN targets.schemes sc ON sc.id=s.scheme_id WHERE sc.period_month=$1::date LIMIT 2`,[`${month}-01`])).rows;
        const cutoffRows=(await client.query(`SELECT scheme_name,prematured_inst_no FROM kitty.scheme_cutoffs
            WHERE period_month=$1::date ORDER BY scheme_name LIMIT 10001`,[`${month}-01`])).rows;
        await client.query('ROLLBACK');inRead=false;
        const configurationError=settings.length>1?'REPORT_CONFIG_AMBIGUOUS':cutoffRows.length>10000?'REPORT_CONFIG_LIMIT_EXCEEDED':null;
        const periods=settings.length?Number(settings[0].k):1,pipelines=pipeline?[pipeline]:['sales','kitty'];
        // Four plans in flight leave connections for the API and publications.
        for(let offset=0;offset<roster.length;offset+=4){
            const settled=await Promise.allSettled(roster.slice(offset,offset+4).map(async branch=>{
                let errorCode=null;
                try{
                    if(broken)throw broken;
                    if(configurationError)throw Object.assign(new Error('Current month configuration unavailable.'),{code:configurationError});
                    const streams=planReportMonth({month,activeSince:branch.active_since,through:date,periods,cutoffRows,defaultCutoff:DEFAULT_CUTOFF});
                    for(const stream of streams.filter(s=>s.windowKind==='day'&&pipelines.includes(s.pipeline))){
                        const result=await enqueue({...stream,branchId:Number(branch.id),mode:'observed'},{db});
                        summary.windows+=Number(result.inserted);
                    }
                }catch(error){
                    if(broken)throw broken;
                    errorCode=/^[A-Z][A-Z0-9_]{0,79}$/.test(error.code||'')?error.code:'REPORT_CURRENT_DAY_DISCOVERY_FAILED';
                    summary.issues.push({branchId:Number(branch.id),branchCode:branch.code,errorCode});
                }
                await client.query(`INSERT INTO integrations.sync_checkpoints
                    (pipeline,branch_id,window_kind,config_revision,baseline_from,planned_through,last_discovery_at,last_discovery_error)
                    SELECT pipeline,$1,'discovery','current-day-v1',$2::date,NULL,clock_timestamp(),$3
                    FROM unnest($4::text[]) AS pipeline
                    ON CONFLICT(pipeline,branch_id,window_kind,config_revision) DO UPDATE SET
                        baseline_from=EXCLUDED.baseline_from,last_discovery_at=EXCLUDED.last_discovery_at,
                        last_discovery_error=EXCLUDED.last_discovery_error,updated_at=clock_timestamp()`,[branch.id,branch.active_since,errorCode,pipelines]);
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
