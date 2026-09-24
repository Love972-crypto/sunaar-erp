import { pool } from '../config/db.js';
import { stockCalendarDay, stockDate, stockToday } from './stockReporting.rules.js';
/* One source for the interim reference prefix and its check: the pure rules
   module, which orderCapacity.rules.js also reads so it never pulls in
   config/db.js just for a string check. Re-exported here so every existing
   importer of this service keeps working. */
export { INTERIM_STOCK_REFERENCE_PREFIX, isInterimStockReference } from './stockProofReference.rules.js';

/** ROSTER predicate: production core.v_active_branches has no is_active filter,
 * so a trading showroom row must be active and open on the report date. */
export const stockTradingSql = (alias = 'ss', dateExpression = '$1::date') =>
    `EXISTS (SELECT 1 FROM core.v_active_branches rb WHERE rb.id=${alias ? `${alias}.` : ''}_branch_id
        AND rb.is_active=TRUE AND rb.active_since IS NOT NULL AND rb.active_since<=${dateExpression})`;

/** Content fingerprint v2. It hashes only source-owned content plus the stable
 * identity (_branch_id, _tag_id, snapshot_date). App-derived helper columns
 * (_branch_code, _category, _main_category) are rewritten by relinks after a
 * branch rename or category edit, and a new SP column is added as NULL on every
 * historical row; neither changes what the source delivered, so neither may
 * revoke a proof. Any change to a source value still changes the hash. */
export const STOCK_FINGERPRINT_VERSION = 2;
export const EMPTY_STOCK_FINGERPRINT = 'd41d8cd98f00b204e9800998ecf8427e';
export const stockContentFingerprintSql = (alias = 'ss') =>
    `md5(COALESCE(string_agg(jsonb_strip_nulls(to_jsonb(${alias}) - ARRAY['id','created_at','source','_branch_code','_category','_main_category'])::text,E'\\n' ORDER BY ${alias}._tag_id),''))`;
/** Fingerprint v1, kept only to verify publications written before v2. */
export const legacyStockFingerprintSql = (alias = 'ss') =>
    `md5(COALESCE(string_agg((to_jsonb(${alias})-'id'-'created_at'-'source')::text,E'\\n' ORDER BY ${alias}._tag_id),''))`;
/** A publication without fingerprint_version predates v2 and is verified with v1. */
export const isLegacyStockProof = proof => proof?.fingerprint_version == null || Number(proof.fingerprint_version) === 1;

/* Two kinds of source proof, told apart by the publication's coverage_contract:
     verified  a source-owned sunaar.stock.v1 manifest (stockSourceCoverage.service.js);
     interim   owner decision OQ-08 (2026-09-14), per-showroom interim completeness:
               the showroom's own stock fetch succeeded today with rows. Storage
               publishes it at fetch time (stockStorage.service.js), valid until the
               end of that India business day, with a source reference that starts
               with INTERIM_STOCK_REFERENCE_PREFIX.
   Both let a showroom order. Interim is never reported as verified: its proof
   state is 'interim', its certification is 'interim', and every stamped scope
   carries the interim reference. A later verified manifest replaces it. */
export const VERIFIED_STOCK_CONTRACT = 'sunaar.stock.v1';
export const INTERIM_STOCK_CONTRACT = 'sunaar.stock.interim.v1';
export const INTERIM_STOCK_POLICY = 'owner_interim_policy';
export const INTERIM_COMPLETENESS_LABEL = 'Interim completeness';
export const stockProofCertification = proof => proof?.coverage_contract === VERIFIED_STOCK_CONTRACT ? 'verified'
    : proof?.coverage_contract === INTERIM_STOCK_CONTRACT ? 'interim' : null;
/** Source health of one showroom from its latest source event today, for the
 * capacity health view and map. `event` is {event_type, valid_until,
 * coverage_contract} or null: 'missing' without one, 'incomplete' for a
 * revocation, 'stale' once the proof expired, then 'interim' for an OQ-08
 * interim publication and 'complete' for any other publication. Interim is
 * never reported as complete. */
export const stockSourceHealthState = (event, now = new Date()) => !event ? 'missing'
    : event.event_type === 'capacity_stock_source_unverified' ? 'incomplete'
        : !(Date.parse(event.valid_until) > now.getTime()) ? 'stale'
            : event.coverage_contract === INTERIM_STOCK_CONTRACT ? 'interim' : 'complete';

export const readStockProofRosterTx = async client => {
    // ROSTER read: production core.v_active_branches has no is_active filter.
    const { rows } = await client.query(`SELECT id,code,name,active_since FROM core.v_active_branches
        WHERE is_active=TRUE ORDER BY code,id`);
    return rows.map(branch=>({...branch,id:Number(branch.id),activeSince:stockCalendarDay(branch.active_since)}));
};

/** The caller pins its transaction and supplies its authorized/operational
 * roster. A source event is evidence only when the persisted content still
 * matches it. A later failed attempt explicitly revokes an older claim for
 * that exact branch/date, including unchanged rows and certified empty stock
 * (an interim claim survives a later failed or omitting fetch: see
 * stockStorage.service.js).
 *
 * Branch states: not_trading | not_open | missing (no rows, no proof) |
 * unverified (rows, no proof) | stale (proof expired) | complete (verified
 * manifest with pieces) | confirmed_zero (verified manifest of zero pieces) |
 * interim (OQ-08 interim completeness; always has pieces). `complete` is true
 * for complete, confirmed_zero and interim; `certification` says which proof. */
export const readStockSnapshotProofTx = async (client,{date,roster,now=new Date(),proofOnly=false}) => {
    const ids=roster.map(branch=>Number(branch.id));
    const eventTable=await client.query(`SELECT to_regclass('audit.stock_order_events') IS NOT NULL AS available`);
    const events=eventTable.rows[0]?.available?await client.query(`SELECT DISTINCT ON (after_state->>'branch_id')
        event_type,after_state,reason,id FROM audit.stock_order_events
        WHERE event_type IN ('capacity_stock_source_published','capacity_stock_source_unverified')
        AND after_state->>'snapshot_date'=$1 AND after_state->>'branch_id'=ANY($2::text[])
        ORDER BY after_state->>'branch_id',id DESC`,[date,ids.map(String)]):{rows:[]};
    // Historical repair only needs to distinguish proven/unproven cells.
    // Without a publication, scanning that day's raw tags cannot prove it.
    const published=events.rows.filter(event=>event.event_type==='capacity_stock_source_published');
    const factIds=proofOnly?published.map(event=>Number(event.after_state.branch_id)):ids;
    // The v1 expression is computed only when a pre-v2 publication needs it.
    const legacy=published.some(event=>isLegacyStockProof(event.after_state));
    const facts=factIds.length?await client.query(`SELECT ss._branch_id AS branch_id,COUNT(*)::int AS pieces,
        ${stockContentFingerprintSql('ss')} AS fingerprint${legacy?`,
        ${legacyStockFingerprintSql('ss')} AS legacy_fingerprint`:''}
        FROM inventory.stock_snapshots ss WHERE ss.snapshot_date=$1::date AND ss._branch_id=ANY($2::int[])
        AND ${stockTradingSql()} GROUP BY ss._branch_id`,[date,factIds]):{rows:[]};
    const factMap=new Map(facts.rows.map(row=>[Number(row.branch_id),row]));
    const eventMap=new Map(events.rows.map(row=>[Number(row.after_state?.branch_id),row]));
    const branches=roster.map(branch=>{
        const activeSince=stockCalendarDay(branch.activeSince ?? branch.active_since);
        const fact=factMap.get(branch.id),event=eventMap.get(branch.id),proof=event?.after_state;
        const trading=Boolean(activeSince && date>=activeSince);
        const sourceColumns=['tag','branch','category'].map(key=>proof?.source_columns?.[key]);
        const validColumns=sourceColumns.every(column=>typeof column==='string'&&column.trim())&&new Set(sourceColumns).size===3;
        // Verify each proof with the expression it was published under. An
        // unknown version is never evidence.
        const version=isLegacyStockProof(proof)?'legacy':Number(proof?.fingerprint_version)===STOCK_FINGERPRINT_VERSION?'current':null;
        const persistedFingerprint=!fact?EMPTY_STOCK_FINGERPRINT:version==='legacy'?fact.legacy_fingerprint:version==='current'?fact.fingerprint:undefined;
        const certification=stockProofCertification(proof);
        const matched=trading && event?.event_type==='capacity_stock_source_published'
            && certification!==null && proof.complete===true
            && validColumns
            && proof.snapshot_date===date && Number(proof.branch_id)===branch.id && event.reason
            && Number.isSafeInteger(proof.distinct_tags) && proof.distinct_tags===Number(fact?.pieces ?? 0)
            // Interim completeness needs a fetch that returned rows; only a verified manifest can prove zero.
            && (certification==='verified' || proof.distinct_tags>0)
            && version!==null && typeof proof.fingerprint==='string' && proof.fingerprint===persistedFingerprint
            && Number.isFinite(Date.parse(proof.as_of)) && stockToday(new Date(proof.as_of))===date
            && Date.parse(proof.as_of)<=now.getTime() && Date.parse(proof.valid_until)>Date.parse(proof.as_of);
        const stale=Boolean(matched && date===stockToday(now) && Date.parse(proof.valid_until)<=now.getTime());
        const pieces=trading && (fact || (matched && !stale))?Number(fact?.pieces ?? 0):null;
        const state=!activeSince?'not_trading':!trading?'not_open'
            :matched?(stale?'stale':certification==='interim'?'interim':pieces===0?'confirmed_zero':'complete')
            :fact?'unverified':'missing';
        return {branchId:branch.id,code:branch.code,name:branch.name,activeSince,
            sells:branch.sells !== false,
            coverage:trading && Boolean(fact || (matched && !stale)),state,complete:Boolean(matched && !stale),
            certification:matched?certification:null,pieces,
            asOf:matched?proof.as_of:null,validUntil:matched?proof.valid_until:null};
    });
    const expected=branches.filter(branch=>!['not_trading','not_open'].includes(branch.state));
    const coverage={date,totalBranches:branches.length,expectedBranches:expected.length,
        coveredBranches:expected.filter(branch=>branch.coverage).length,completeBranches:expected.filter(branch=>branch.complete).length,
        // Interim showrooms count as complete (OQ-08); this says how many rest on the interim policy.
        interimBranches:expected.filter(branch=>branch.complete && branch.certification==='interim').length,
        complete:expected.length>0 && expected.every(branch=>branch.complete),
        missingBranchIds:expected.filter(branch=>!branch.coverage).map(branch=>branch.branchId),branches};
    return {facts,events,coverage,incomplete:expected.filter(branch=>!branch.complete)};
};

/** Operational completeness probe. Errors propagate: an unavailable database
 * cannot establish that there are no expected trading showrooms.
 *   captured   showrooms with verified or interim proof;
 *   interim    how many of the captured rest on interim completeness (OQ-08);
 *   missing    every expected showroom without proof, with its state;
 *   unfetched  those with no stock rows at all today (state 'missing'): the SP
 *              omitted them, so only a new fetch can help;
 *   unproven   those with rows but no current proof (unverified or stale). */
export const getStockSnapshotGap = async ({date,db=pool,now=new Date()}={}) => {
    date=stockDate(date,now);
    const client=await db.connect();
    try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const roster=await readStockProofRosterTx(client);
        const {coverage,incomplete}=await readStockSnapshotProofTx(client,{date,roster,now});
        await client.query('COMMIT');
        const missing=incomplete.map(branch=>({id:branch.branchId,code:branch.code,state:branch.state}));
        return {expected:coverage.expectedBranches,captured:coverage.completeBranches,interim:coverage.interimBranches,
            missing,unfetched:missing.filter(branch=>branch.state==='missing'),unproven:missing.filter(branch=>branch.state!=='missing'),
            hasAnyRows:coverage.coveredBranches>0,complete:coverage.expectedBranches===0 || coverage.complete};
    } catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
    finally{client.release();}
};
