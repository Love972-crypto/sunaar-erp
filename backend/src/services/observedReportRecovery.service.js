/** Automatic recovery of OBSERVATIONS, never source completeness. Two stable
 * reads of one day report serve every leased showroom. Closed days are
 * insert-only; today's Kitty counters may grow monotonically. */
import sql from 'mssql';
import { createHash } from 'node:crypto';
import { pool } from '../config/db.js';
import { executeCompleteReport } from '../lib/reportSourceGuard.js';
import { assertReportRecordset } from '../utils/reportResult.js';
import { planReportMonth } from '../utils/reportSyncPlanning.js';
import { discoverObservedCurrentDayJobs } from './reportSyncCoordinator.service.js';
import { DEFAULT_CUTOFF, SAME_ALL, cutoffFingerprint, normaliseBranchCode, persistObservedKittyDayTx } from './kittyStorage.service.js';
import { stitchKittyRows, buildKittyColumnIndex, indexKittyRows } from './kitty.service.js';
import { persistObservedSalesDayTx } from './salesStorage.service.js';
import { promoteObservedDailyJobs, rescheduleRecentObservedRetries, claimObservedBatch, renewObservedBatch, recoverExpiredLeases,
    finalizeObservedAttempt, finishAttempt } from './reportSyncJobs.service.js';
import { bustPrefix, bustNamespace } from '../lib/responseCache.js';
import { OBSERVED_BATCH_INTERVAL_SECONDS, observedRetrySeconds } from '../utils/reportSyncFreshness.js';

const reject = code => { throw Object.assign(new Error(code), { code }); };
const fixedCode = error => /^[A-Z][A-Z0-9_]{0,79}$/.test(error?.code || '') ? error.code : 'OBSERVED_RECOVERY_FAILED';
const leaseOf = job => ({ jobId: job.id, leaseToken: job.lease_token, leaseGeneration: job.lease_generation });
const dmy = day => `${day.slice(8,10)}/${day.slice(5,7)}/${day.slice(0,4)}`;
const pick = (row, key) => row[Object.keys(row).find(name => name.toUpperCase() === key)];
/** Transport equality only, NOT a source manifest. Unlike the financial
 * manifest canonicalizer, legacy MSSQL values can be finite JS decimals/Date.
 * Reject nonfinite/unsupported values before serialization can hide them. */
export const observedRowsHash = rows => {
    const canonical=(value,depth=0)=>{
        if(depth>30)reject('OBSERVATION_SOURCE_VALUE_INVALID');
        if(value===null||typeof value==='string'||typeof value==='boolean')return JSON.stringify(value);
        if(typeof value==='number'){
            if(!Number.isFinite(value))reject('OBSERVATION_SOURCE_VALUE_INVALID');
            return JSON.stringify(value);
        }
        if(value instanceof Date){if(!Number.isFinite(value.getTime()))reject('OBSERVATION_SOURCE_VALUE_INVALID');return JSON.stringify(value.toISOString());}
        if(Array.isArray(value)){
            if(Object.getOwnPropertyNames(value).length!==value.length+1)reject('OBSERVATION_SOURCE_VALUE_INVALID');
            return `[${Array.from({length:value.length},(_,i)=>{
                const descriptor=Object.getOwnPropertyDescriptor(value,i);
                if(!descriptor||!Object.hasOwn(descriptor,'value'))reject('OBSERVATION_SOURCE_VALUE_INVALID');
                return canonical(descriptor.value,depth+1);
            }).join(',')}]`;
        }
        if(value&&typeof value==='object'&&[Object.prototype,null].includes(Object.getPrototypeOf(value))){
            if(Object.getOwnPropertySymbols(value).length||Object.getOwnPropertyNames(value).length!==Object.keys(value).length)reject('OBSERVATION_SOURCE_VALUE_INVALID');
            return `{${Object.keys(value).sort().map(key=>{
                const descriptor=Object.getOwnPropertyDescriptor(value,key);
                if(!descriptor||!Object.hasOwn(descriptor,'value'))reject('OBSERVATION_SOURCE_VALUE_INVALID');
                return `${JSON.stringify(key)}:${canonical(descriptor.value,depth+1)}`;
            }).join(',')}}`;
        }
        reject('OBSERVATION_SOURCE_VALUE_INVALID');
    };
    if(!Array.isArray(rows))reject('OBSERVATION_SOURCE_VALUE_INVALID');
    return createHash('sha256').update(`[${rows.map(row=>canonical(row)).sort().join(',')}]`).digest('hex');
};
const hashRows=observedRowsHash;

export const loadObservedRecoveryScope = async (date, { pipeline = 'kitty', db = pool } = {}) => {
    if (!['sales', 'kitty'].includes(pipeline)) reject('REPORT_SYNC_INPUT_INVALID');
    const client = await db.connect(); let broken;
    try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        await client.query("SET LOCAL statement_timeout='15s'");
        const month = `${date.slice(0,7)}-01`;
        const roster = (await client.query(`SELECT id,code,active_since::text AS active_since
            FROM core.v_active_branches WHERE is_active=TRUE AND sells=TRUE
              AND active_since IS NOT NULL AND active_since<=$1::date`, [date])).rows;
        // Sales has no dependency on Kitty configuration. A missing, invalid
        // or concurrently edited Kitty setting must not prevent a Sales read.
        if (pipeline === 'sales') {
            await client.query('ROLLBACK');
            return { roster, cutoffRows: [], periods: 1, cfg: { default: DEFAULT_CUTOFF, perScheme: {} }, cutoffFingerprint: null };
        }
        const cutoffs = (await client.query(`SELECT scheme_name,prematured_inst_no FROM kitty.scheme_cutoffs
            WHERE period_month=$1::date ORDER BY scheme_name`, [month])).rows;
        const settings = (await client.query(`SELECT s.kitty_periods_count AS k FROM targets.incentive_settings s
            JOIN targets.schemes sc ON sc.id=s.scheme_id WHERE sc.period_month=$1::date`, [month])).rows;
        if (settings.length>1) reject('OBSERVATION_CONFIGURATION_AMBIGUOUS');
        const periods = settings.length ? Number(settings[0].k) : 1;
        const cfg = { default:DEFAULT_CUTOFF, perScheme:{} };
        for(const row of cutoffs) {
            if(row.scheme_name===SAME_ALL) cfg.default=Number(row.prematured_inst_no);
            else cfg.perScheme[row.scheme_name]=Number(row.prematured_inst_no);
        }
        await client.query('ROLLBACK');
        return { roster,cutoffRows:cutoffs,periods,cfg,cutoffFingerprint:cutoffFingerprint(date.slice(0,7),cutoffs) };
    } catch(error) { try{await client.query('ROLLBACK');}catch(e){broken=e;}throw error; }
    finally{client.release(broken);}
};

/** Separate one-connection source pool with a hard deadline. Never reset the
 * normal reports pool or retry a thrown/timeout response as if it had rows. */
export const createObservedReportSource = async () => {
    const source = new sql.ConnectionPool({server:process.env.SQL_SERVER,database:process.env.SQL_DATABASE,
        user:process.env.SQL_USER,password:process.env.SQL_PASSWORD,port:Number(process.env.SQL_PORT||1433),
        connectionTimeout:15000,requestTimeout:180000,pool:{max:1,min:0},
        options:{encrypt:process.env.SQL_ENCRYPT==='true',trustServerCertificate:process.env.SQL_TRUST_CERT!=='false',readOnlyIntent:true}});
    try { await source.connect(); } catch(error) { await source.close().catch(()=>{});throw error; }
    return {
        close:()=>source.close(),
        read:async ({pipeline,date,cutoff})=>{
            const request=source.request();
            const procedure=pipeline==='sales'?'SP_GetTagWiseSaleDetailsHo':'SP_RSO-Wise-New-AND-PreMatured-Reports_HO';
            if(pipeline==='sales') request.input('DateFrom',sql.VarChar(20),dmy(date)).input('DateTo',sql.VarChar(20),dmy(date));
            else request.input('FromDateInpuT',sql.VarChar(20),dmy(date)).input('ToDateInput',sql.VarChar(20),dmy(date)).input('PreMaturedINSTNO',sql.Int,cutoff);
            let result,sourceWarnings=[];
            try{result=await executeCompleteReport(request,procedure);}
            catch(error){
                if(error.code!=='SOURCE_REPORT_INCOMPLETE'||error.reason!=='source-warning'||!error.partialResult)throw error;
                result=error.partialResult;sourceWarnings=['SOURCE_REPORT_INCOMPLETE'];
            }
            assertReportRecordset(result);
            if(result.recordset.length>250000)reject('OBSERVATION_SOURCE_LIMIT_EXCEEDED');
            return {rows:result.recordset,sourceWarnings};
        },
    };
};

const indexObservedRead = (read,pipeline) => {
    const byBranch=new Map();
    const boKey=pipeline==='kitty'?buildKittyColumnIndex(read.rows).boKey:null;
    for(const row of read.rows){
        if(!row||typeof row!=='object'||Array.isArray(row))reject('OBSERVATION_SOURCE_ROW_INVALID');
        const code=pipeline==='sales'?String(pick(row,'CODE')??'').trim().toUpperCase():normaliseBranchCode(row[boKey]);
        if(!code)continue; // Unassignable summaries are never a branch observation.
        if(!byBranch.has(code))byBranch.set(code,[]);
        byBranch.get(code).push(row);
    }
    return {...read,byBranch};
};

/** Strict preflight before the legacy stitcher, which otherwise falls back to
 * default PRE values when a configured-cutoff RSO is absent. */
export const strictObservedKittyRows = (rowsByCutoff,cfg) => {
    const base=rowsByCutoff.get(cfg.default)||[];
    if(!base.length)reject('OBSERVATION_BRANCH_UNAVAILABLE');
    const baseIndex=buildKittyColumnIndex(base);
    if(!baseIndex.boKey||!baseIndex.rsoKey||!Object.keys(baseIndex.schemes).length)reject('OBSERVATION_COLUMNS_MISSING');
    const indexed=new Map();
    for(const [cutoff,rows] of rowsByCutoff){
        const index=buildKittyColumnIndex(rows);
        if(JSON.stringify(index)!==JSON.stringify(baseIndex))reject('OBSERVATION_COLUMNS_CHANGED');
        const keys=new Set();
        for(const row of rows){
            const key=`${String(row[index.boKey]??'').trim()}|${String(row[index.rsoKey]??'').trim()}`;
            if(!String(row[index.boKey]??'').trim()||!String(row[index.rsoKey]??'').trim()||keys.has(key))reject('OBSERVATION_IDENTITY_AMBIGUOUS');
            keys.add(key);
            for(const cols of Object.values(baseIndex.schemes))for(const metric of ['NEWACC','NEWVALUE','PREACC','PREVALUE']){
                const value=row[cols[metric]],text=typeof value==='number'?String(value):typeof value==='string'?value.trim().replace(/,/g,''):'';
                if(!cols[metric]||!text||!/^[-+]?\d+(?:\.\d+)?$/.test(text)||!Number.isFinite(Number(text))
                    ||Math.abs(Number(text))>Number.MAX_SAFE_INTEGER/100
                    ||(metric.endsWith('ACC')&&!Number.isSafeInteger(Number(text))))reject('OBSERVATION_METRIC_INVALID');
            }
        }
        const map=indexKittyRows(rows,index);
        if(map.size!==base.length||base.some(row=>!map.has(`${String(row[baseIndex.boKey]).trim()}|${String(row[baseIndex.rsoKey]).trim()}`)))reject('OBSERVATION_CUTOFF_ROWS_MISSING');
        for(const row of base){
            const peer=map.get(`${String(row[baseIndex.boKey]).trim()}|${String(row[baseIndex.rsoKey]).trim()}`);
            for(const cols of Object.values(baseIndex.schemes))for(const metric of ['NEWACC','NEWVALUE']){
                if(Number(String(peer[cols[metric]]).replace(/,/g,''))!==Number(String(row[cols[metric]]).replace(/,/g,'')))reject('OBSERVATION_SOURCE_CHANGED');
            }
        }
        indexed.set(cutoff,map);
    }
    return stitchKittyRows(base,cfg,indexed).serviceRows;
};

const defaults={loadScope:loadObservedRecoveryScope,createSource:createObservedReportSource,
    discoverCurrentDay:discoverObservedCurrentDayJobs,
    today:()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date()),
    queue:{promoteObservedDailyJobs,rescheduleRecentObservedRetries,claimObservedBatch,renewObservedBatch,recoverExpiredLeases,finalizeObservedAttempt,finishAttempt},
    publishers:{sales:persistObservedSalesDayTx,kitty:persistObservedKittyDayTx},
    bustCaches:()=>{bustPrefix('sales:');bustNamespace('targets:dashboard');}};

/** Dependencies are injectable for failure tests; production has no source
 * adapter that can mark these observations verified. */
export const createObservedRecoveryWorker = (overrides={}) => {
    const deps={...defaults,...overrides};
    return async ({pipeline=null,workerId=`observed-${process.pid}`,minIntervalSeconds=OBSERVED_BATCH_INTERVAL_SECONDS}={})=>{
        await deps.queue.recoverExpiredLeases({limit:500});
        const discovery=await deps.discoverCurrentDay({pipeline,limit:500});
        await deps.queue.promoteObservedDailyJobs({pipeline,limit:500});
        await deps.queue.rescheduleRecentObservedRetries({pipeline,limit:3000});
        const batch=await deps.queue.claimObservedBatch({workerId,leaseSeconds:600,limit:500,pipeline,minIntervalSeconds});
        if(!batch)return {state:'idle',mode:'observed',sourceProofAvailable:false,
            ...(discovery?.issues?.length?{discoveryIssues:discovery.issues}:{})};
        const currentDay=batch.date===deps.today(),retryAfterSeconds=observedRetrySeconds(batch.date,deps.today());
        const summary={state:'observed_partial',mode:'observed',pipeline:batch.pipeline,date:batch.date,
            branches:batch.jobs.length,insertedRows:0,updatedRows:0,refreshedRows:0,observedBranches:0,issues:[],sourceCalls:0,sourceProofAvailable:false,
            ...(discovery?.issues?.length?{discoveryIssues:discovery.issues}:{})};
        const remaining=new Map(batch.jobs.map(job=>[String(job.id),job]));
        let source,timer,renewing=false,leaseError=null,renewal=Promise.resolve();
        const lostLeases=new Set();
        const renew=async()=>{
            if(renewing||!remaining.size)return;
            renewing=true;
            try{const result=await deps.queue.renewObservedBatch({leases:[...remaining.values()].map(leaseOf),leaseSeconds:600});
                for(const id of result.lostJobIds||[])if(remaining.has(String(id)))lostLeases.add(String(id));
            }catch(error){leaseError=error;}finally{renewing=false;}
        };
        const recordFailure=async(job,error)=>{
            const errorCode=fixedCode(error);
            try{await deps.queue.finishAttempt({...leaseOf(job),outcome:'source_blocked',errorCode,retryAfterSeconds});}
            catch(failure){summary.issues.push({branchId:Number(job.branch_id),errorCode:fixedCode(failure)});}
            summary.issues.push({branchId:Number(job.branch_id),errorCode});remaining.delete(String(job.id));
        };
        try{
            timer=setInterval(()=>{if(!renewing)renewal=renew();},30000);timer.unref?.();
            const scope=await deps.loadScope(batch.date,{pipeline:batch.pipeline});
            const byId=new Map(scope.roster.map(branch=>[Number(branch.id),branch]));
            const admitted=[];
            for(const job of batch.jobs){
                const branch=byId.get(Number(job.branch_id));
                try{
                    if(!branch)reject('OBSERVATION_BRANCH_INELIGIBLE');
                    const stream=planReportMonth({month:batch.date.slice(0,7),activeSince:branch.active_since,through:batch.date,
                        ...(batch.pipeline==='kitty'?{periods:scope.periods,cutoffRows:scope.cutoffRows}:{}),defaultCutoff:DEFAULT_CUTOFF})
                        .find(row=>row.pipeline===batch.pipeline&&row.windowKind==='day');
                    if(!stream||stream.configRevision!==job.config_revision)reject('OBSERVATION_CONFIGURATION_CHANGED');
                    admitted.push({job,branch});
                }catch(error){await recordFailure(job,error);}
            }
            if(!admitted.length)return summary;
            const sourceStartedAt=new Date().toISOString();
            source=await deps.createSource();
            const reads=new Map();
            const fetchPair=async cutoff=>{
                if(leaseError)throw leaseError;
                const first=indexObservedRead(await source.read({pipeline:batch.pipeline,date:batch.date,cutoff}),batch.pipeline);summary.sourceCalls++;
                const second=indexObservedRead(await source.read({pipeline:batch.pipeline,date:batch.date,cutoff}),batch.pipeline);summary.sourceCalls++;
                reads.set(cutoff,[first,second]);
            };
            const baseCutoff=batch.pipeline==='kitty'?scope.cfg.default:null;
            await fetchPair(baseCutoff);
            if(batch.pipeline==='kitty'){
                const index=buildKittyColumnIndex(reads.get(baseCutoff)[0].rows);
                const cutoffs=[...new Set([baseCutoff,...Object.keys(index.schemes).map(name=>Number(scope.cfg.perScheme[name]??scope.cfg.default))])];
                if(cutoffs.length>3)reject('OBSERVATION_CUTOFF_LIMIT_EXCEEDED');
                for(const cutoff of cutoffs)if(cutoff!==baseCutoff)await fetchPair(cutoff);
                if(cutoffs.length>1){
                    reads.get(baseCutoff).push(indexObservedRead(await source.read({pipeline:batch.pipeline,date:batch.date,cutoff:baseCutoff}),batch.pipeline));
                    summary.sourceCalls++;
                }
            }
            await source.close();source=null;
            const sourceFinishedAt=new Date().toISOString();
            const sourceWarnings=[...new Set([...reads.values()].flatMap(pair=>pair.flatMap(read=>read.sourceWarnings||[])))];
            for(const {job,branch} of admitted){
                try{
                    if(leaseError)throw leaseError;
                    if(lostLeases.has(String(job.id)))reject('REPORT_SYNC_LEASE_LOST');
                    const perCutoff=new Map();
                    for(const [cutoff,pair] of reads){
                        const first=pair[0].byBranch.get(branch.code)||[],second=pair[1].byBranch.get(branch.code)||[];
                        if(!first.length||!second.length)reject('OBSERVATION_BRANCH_UNAVAILABLE');
                        if(hashRows(first)!==hashRows(second)
                            ||pair.slice(2).some(read=>hashRows(read.byBranch.get(branch.code)||[])!==hashRows(first)))reject('OBSERVATION_SOURCE_CHANGED');
                        perCutoff.set(cutoff,first);
                    }
                    const spRows=perCutoff.get(baseCutoff);
                    const serviceRows=batch.pipeline==='kitty'?strictObservedKittyRows(perCutoff,scope.cfg):undefined;
                    const observation={batchId:batch.batchId,sourceRows:serviceRows?.length??spRows.length,contentSha256:hashRows([...perCutoff].map(([cutoff,rows])=>({cutoff,rows}))),
                        sourceWarnings,sourceStartedAt,sourceFinishedAt};
                    const outcome=await deps.queue.finalizeObservedAttempt({...leaseOf(job),sourceStartedAt,observation,retryAfterSeconds,
                        persist:client=>deps.publishers[batch.pipeline](client,{date:batch.date,branch,spRows,serviceRows,
                            sourceStartedAt,expectedCutoffFingerprint:scope.cutoffFingerprint,source:'observed-report-recovery',allowOpenDay:currentDay})});
                    summary.insertedRows+=Number(outcome.insertedRows??outcome.observation?.insertedRows??0);
                    summary.updatedRows+=Number(outcome.updatedRows??outcome.observation?.updatedRows??0);
                    summary.refreshedRows+=Number(outcome.refreshedRows??outcome.observation?.refreshedRows??0);
                    if(Number(outcome.sourceOwnershipConflicts??outcome.observation?.sourceOwnershipConflicts??0)>0)
                        summary.issues.push({branchId:Number(job.branch_id),errorCode:'SALES_OBSERVED_OWNER_REVIEW_REQUIRED'});
                    summary.observedBranches++;remaining.delete(String(job.id));
                }catch(error){await recordFailure(job,error);}
            }
            // An unchanged Kitty observation can make yesterday's open
            // snapshot readable; invalidate cached No data for that transition.
            if(summary.insertedRows>0||summary.updatedRows>0||summary.refreshedRows>0){
                try{deps.bustCaches();}catch{summary.cacheRefreshPending=true;}
            }
            return summary;
        }catch(error){
            for(const job of remaining.values())await recordFailure(job,error);
            summary.state='source_blocked';return summary;
        }finally{if(timer)clearInterval(timer);await renewal;if(source)await source.close().catch(()=>{});}
    };
};

export const runObservedReportRecovery = createObservedRecoveryWorker();
