/** Stock repair uses source proof, never nonzero row counts. The source is
 * today-only: unresolved historical cells remain visible without retry loops.
 * A session advisory lease serializes workers; the capacity gate is held only
 * for database decisions, never while the upstream source is running.
 *
 * OQ-08 (owner decision 2026-09-14): a showroom whose own fetch succeeded
 * today with rows holds interim completeness, which heals its cell exactly as
 * a verified manifest does. A heal fetch goes through storage, where the
 * latest same-day fetch replaces each returned showroom's rows, so re-fetching
 * never piles up sold or moved tags. A failed heal fetch never revokes an
 * interim proof. */
import { pool } from '../config/db.js';
import { stockAllBranches } from './reports.service.js';
import { lockCapacityTx } from './orderCapacity.service.js';
import { describeStockProofFailure, invalidateStockSourceTx, readStockPublicationCeilingTx } from './stockStorage.service.js';
import { readStockProofRosterTx, readStockSnapshotProofTx } from './stockSnapshotProof.service.js';
import { stockCalendarDay, stockToday } from './stockReporting.rules.js';

const BACKOFF_MINUTES=[10,30,60,120,360,720,1440];
const MAX_ATTEMPTS=BACKOFF_MINUTES.length;
const bounded=(value,fallback,max)=>Number.isSafeInteger(Number(value))&&Number(value)>0?Math.min(Number(value),max):fallback;
const LOOKBACK_DAYS=bounded(process.env.STOCK_HEAL_LOOKBACK_DAYS,30,90);
const MAX_HEALS_PER_CYCLE=bounded(process.env.STOCK_HEAL_MAX_PER_CYCLE,5,25);
const HISTORICAL_REASON='No verified or interim stock proof for this date; the today-only source cannot backfill a historical snapshot.';
const TODAY_REASON='No verified or interim stock proof for this showroom today.';
/** A today cell still open after a heal fetch, in words for the queue. An
 * unmapped category names its categories: only mapping them unblocks the showroom. */
const pendingReason=(branch,failure,attempts)=>failure?`Stock source proof rejected (${describeStockProofFailure(failure)}); attempt ${attempts}.`
    :branch.state==='missing'?`No stock rows for this showroom in the latest source fetch; attempt ${attempts}.`
        :`Stock rows present without verified or interim proof (${branch.state}); attempt ${attempts}.`;
const dayBefore=(date,days)=>{
    const value=new Date(`${date}T00:00:00Z`);value.setUTCDate(value.getUTCDate()-days);return value.toISOString().slice(0,10);
};
const withStockState=async(client,read)=>{
    try {await client.query('BEGIN');await lockCapacityTx(client);const result=await read();await client.query('COMMIT');return result;}
    catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
};

/** Shared read-only detector for the worker and diagnostic. Every trading
 * roster cell is expected, even if neither this branch nor its peers ever
 * returned facts. The lookback is bounded; opening dates floor every cell. */
const readGapsTx=async(client,{now=new Date(),lookbackDays=LOOKBACK_DAYS}={})=>{
    const today=stockToday(now),roster=await readStockProofRosterTx(client),cells=[];
    for(let offset=0;offset<bounded(lookbackDays,LOOKBACK_DAYS,90);offset+=1){
        const date=dayBefore(today,offset);
        const expected=roster.filter(branch=>branch.activeSince&&branch.activeSince<=date);
        if(!expected.length)continue;
        const {incomplete}=await readStockSnapshotProofTx(client,{date,roster:expected,now,proofOnly:true});
        cells.push(...incomplete.map(branch=>({snapshot_date:date,_branch_id:branch.branchId,_branch_code:branch.code,state:branch.state})));
    }
    return cells;
};
export const readStockHealGaps=async({db=pool,...options}={})=>{
    const client=await db.connect();
    try {await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');const rows=await readGapsTx(client,options);await client.query('COMMIT');return rows;}
    catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}finally{client.release();}
};

export const detectAndQueueMissing=async({db=pool,now=new Date(),lookbackDays=LOOKBACK_DAYS}={})=>{
    const client=await db.connect();
    try{return await withStockState(client,async()=>{
        const cells=await readGapsTx(client,{now,lookbackDays}),today=stockToday(now);
        if(!cells.length)return {queued:0};
        const result=await client.query(`INSERT INTO inventory.branch_heal_queue(snapshot_date,_branch_id,_branch_code,status,last_error)
            SELECT x.snapshot_date::date,x.branch_id,x.branch_code,
                CASE WHEN x.snapshot_date=$2 THEN 'pending' ELSE 'stuck' END,
                CASE WHEN x.snapshot_date=$2 THEN $4 ELSE $3 END
            FROM jsonb_to_recordset($1::jsonb) AS x(snapshot_date text,branch_id integer,branch_code text)
            ON CONFLICT(snapshot_date,_branch_id) DO UPDATE SET status=EXCLUDED.status,
                _branch_code=EXCLUDED._branch_code,last_error=EXCLUDED.last_error,
                healed_at=NULL,healed_rows=NULL,next_attempt_at=NOW(),attempt_count=0
            WHERE inventory.branch_heal_queue.status='healed'
            RETURNING snapshot_date,_branch_id`,
        [JSON.stringify(cells.map(cell=>({snapshot_date:cell.snapshot_date,branch_id:cell._branch_id,branch_code:cell._branch_code}))),today,HISTORICAL_REASON,TODAY_REASON]);
        return {queued:result.rowCount};
    });}finally{client.release();}
};

const reapHealedRowsTx=async(client,{now})=>{
    const today=stockToday(now),roster=await readStockProofRosterTx(client);
    // ROSTER read (healer queue): production core.v_active_branches has no is_active filter.
    const dates=await client.query(`SELECT DISTINCT q.snapshot_date FROM inventory.branch_heal_queue q
        JOIN core.v_active_branches b ON b.id=q._branch_id AND b.is_active=TRUE
        WHERE q.status IN ('pending','stuck') AND b.active_since IS NOT NULL AND b.active_since<=q.snapshot_date
        AND q.snapshot_date BETWEEN $1::date AND $2::date`,[dayBefore(today,LOOKBACK_DAYS-1),today]);
    let reaped=0;
    for(const row of dates.rows){
        const date=stockCalendarDay(row.snapshot_date);
        const {coverage}=await readStockSnapshotProofTx(client,{date,roster,now,proofOnly:true});
        const complete=coverage.branches.filter(branch=>branch.complete);
        if(!complete.length)continue;
        const result=await client.query(`UPDATE inventory.branch_heal_queue q SET status='healed',healed_at=NOW(),healed_rows=x.pieces,last_error=NULL
            FROM jsonb_to_recordset($2::jsonb) AS x(branch_id integer,pieces integer)
            WHERE q.snapshot_date=$1::date AND q._branch_id=x.branch_id AND q.status IN ('pending','stuck')`,
        [date,JSON.stringify(complete.map(branch=>({branch_id:branch.branchId,pieces:branch.pieces})))]);
        reaped+=result.rowCount;
    }
    return reaped;
};

export const processHealQueue=async({db=pool,fetchStock=stockAllBranches,clock=()=>new Date()}={})=>{
    const client=await db.connect();let leased=false;
    try{
        const lease=await client.query('SELECT pg_try_advisory_lock(19860913, 2) AS acquired');
        leased=lease.rows[0]?.acquired===true;
        if(!leased)return {reaped:0,attempts:0,healed:0,stillPending:0,stuck:0,busy:true};
        const initial=await withStockState(client,async()=>{
            const now=clock(),today=stockToday(now),reaped=await reapHealedRowsTx(client,{now});
            // ROSTER read (healer queue): production core.v_active_branches has no is_active filter.
            const due=await client.query(`SELECT q.snapshot_date,q._branch_id,q.attempt_count FROM inventory.branch_heal_queue q
                JOIN core.v_active_branches b ON b.id=q._branch_id AND b.is_active=TRUE
                WHERE q.status='pending' AND q.next_attempt_at<=NOW() AND q.snapshot_date<=$1::date
                AND b.active_since IS NOT NULL AND b.active_since<=q.snapshot_date
                ORDER BY (q.snapshot_date=$1::date) DESC,q.next_attempt_at,q._branch_id LIMIT $2 FOR UPDATE OF q`,[today,MAX_HEALS_PER_CYCLE]);
            const cells=due.rows.map(row=>({...row,snapshot_date:stockCalendarDay(row.snapshot_date)}));
            let stuck=0;
            for(const cell of cells.filter(cell=>cell.snapshot_date<today)){
                await client.query(`UPDATE inventory.branch_heal_queue SET status='stuck',last_attempt_at=NOW(),
                    attempt_count=attempt_count+1,last_error=$3 WHERE snapshot_date=$1::date AND _branch_id=$2 AND status='pending'`,
                [cell.snapshot_date,cell._branch_id,HISTORICAL_REASON]);stuck+=1;
            }
            const todayCells=cells.filter(cell=>cell.snapshot_date===today);
            const publishedCeiling=await readStockPublicationCeilingTx(client,today,todayCells.map(cell=>Number(cell._branch_id)));
            return {reaped,stuck,today,publishedCeiling,cells:todayCells};
        });
        const result={reaped:initial.reaped,attempts:initial.stuck,healed:0,stillPending:0,stuck:initial.stuck};
        if(!initial.cells.length)return result;
        let syncError=null,revoke=true,rejected=new Map();
        // The capacity transaction has committed before this network call.
        try{
            const fetched=await fetchStock({bypassCache:true,source:'auto-heal',awaitStorage:true});
            // Storage isolates proof failures per branch instead of throwing;
            // each branch keeps its own rejection code as its queue error.
            rejected=new Map((fetched?._storage?.proofFailures || []).map(failure=>[Number(failure.branch_id),failure]));
        }
        catch(error){syncError=error.message || 'Stock source attempt failed.';revoke=error.code!=='SOURCE_VERSION_OUT_OF_ORDER';}
        return await withStockState(client,async()=>{
            const now=clock(),today=stockToday(now),roster=await readStockProofRosterTx(client);
            // A failed heal fetch leaves an interim proof from an earlier successful fetch in place (OQ-08).
            if(syncError&&revoke)await invalidateStockSourceTx(client,initial.today,initial.cells.map(cell=>Number(cell._branch_id)),
                {source:'auto-heal',reason:syncError,publishedCeiling:initial.publishedCeiling,keepInterim:true});
            // One date: read the row facts too, so the queue says whether the fetch returned the showroom at all.
            const {coverage}=await readStockSnapshotProofTx(client,{date:initial.today,roster,now});
            const eligible=new Map(coverage.branches.filter(branch=>!['not_trading','not_open'].includes(branch.state)).map(branch=>[branch.branchId,branch]));
            for(const cell of initial.cells){
                const branch=eligible.get(Number(cell._branch_id));if(!branch)continue;
                const current=await client.query(`SELECT attempt_count FROM inventory.branch_heal_queue
                    WHERE snapshot_date=$1::date AND _branch_id=$2 AND status='pending' FOR UPDATE`,[cell.snapshot_date,cell._branch_id]);
                if(!current.rowCount)continue;
                const attempts=Number(current.rows[0].attempt_count)+1;result.attempts+=1;
                if(branch.complete){
                    await client.query(`UPDATE inventory.branch_heal_queue SET status='healed',healed_at=NOW(),healed_rows=$3,
                        last_attempt_at=NOW(),attempt_count=$4,last_error=NULL WHERE snapshot_date=$1::date AND _branch_id=$2`,
                    [cell.snapshot_date,cell._branch_id,branch.pieces,attempts]);result.healed+=1;
                }else{
                    const exhausted=attempts>=MAX_ATTEMPTS||cell.snapshot_date<today;
                    const minutes=BACKOFF_MINUTES[Math.min(attempts-1,BACKOFF_MINUTES.length-1)];
                    const failure=rejected.get(Number(cell._branch_id));
                    const error=cell.snapshot_date<today?HISTORICAL_REASON:syncError || pendingReason(branch,failure,attempts);
                    await client.query(`UPDATE inventory.branch_heal_queue SET status=$3,attempt_count=$4,last_attempt_at=NOW(),
                        next_attempt_at=NOW()+($5::text||' minutes')::interval,last_error=$6,healed_at=NULL,healed_rows=NULL
                        WHERE snapshot_date=$1::date AND _branch_id=$2`,
                    [cell.snapshot_date,cell._branch_id,exhausted?'stuck':'pending',attempts,minutes,error]);
                    if(exhausted)result.stuck+=1;else result.stillPending+=1;
                }
            }
            // One source fetch covers every showroom. Clear any other queued
            // cells it proved as well, instead of leaving false pending work.
            result.reaped+=await reapHealedRowsTx(client,{now});
            return result;
        });
    }finally{
        let releaseError;
        if(leased){
            try{const unlocked=await client.query('SELECT pg_advisory_unlock(19860913, 2) AS released');if(unlocked.rows[0]?.released!==true)releaseError=new Error('Stock worker lease release was not confirmed.');}
            catch(error){releaseError=error;}
        }
        client.release(releaseError);
    }
};

export const listHealQueue=async({status='active',limit=200}={})=>{
    const cap=bounded(limit,200,1000),states={pending:['pending'],stuck:['stuck'],healed:['healed'],active:['pending','stuck']};
    const allowed=states[status] || ['pending','stuck','healed'];
    // ROSTER read (healer queue list and counts): production core.v_active_branches has no is_active filter.
    const eligible=`JOIN core.v_active_branches b ON b.id=q._branch_id AND b.is_active=TRUE
        WHERE b.active_since IS NOT NULL AND b.active_since<=q.snapshot_date AND q.snapshot_date<=$1::date`;
    const {rows}=await pool.query(`SELECT q.snapshot_date,q._branch_id,q.status,q.attempt_count,q.first_detected_at,
        q.last_attempt_at,q.next_attempt_at,q.healed_at,q.healed_rows,q.last_error FROM inventory.branch_heal_queue q
        ${eligible} AND q.status=ANY($2::text[]) ORDER BY q.status,
        CASE WHEN q.status='pending' THEN q.next_attempt_at END ASC NULLS LAST,q.first_detected_at DESC LIMIT $3`,[stockToday(),allowed,cap]);
    const summary=await pool.query(`SELECT q.status,COUNT(*)::int AS n FROM inventory.branch_heal_queue q ${eligible} GROUP BY q.status`,[stockToday()]);
    const counts={pending:0,healed:0,stuck:0};for(const row of summary.rows)counts[row.status]=Number(row.n);
    return {rows,counts};
};
export const runHealingNow=async()=>({detect:await detectAndQueueMissing(),proc:await processHealQueue()});
