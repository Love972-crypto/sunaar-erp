/** The legacy stock SP is known to omit unreachable branches silently. A
 * successful request or a nonempty branch is therefore not completeness proof.
 * This parser accepts only the explicit source-owned v1 manifest recordset.
 * The application must never manufacture these rows from its own tag counts. */
const isoDay = value => new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date(value));
const code = value => String(value??'').trim().toUpperCase();
const validCount = value => typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=2147483647;

export const inspectStockSourceCoverage = (result,roster,{now=new Date()}={}) => {
    const rows=Array.isArray(result.recordset)?result.recordset:[];
    const manifests=(result.recordsets||[]).slice(1).flat().filter(row=>row?.coverage_contract==='sunaar.stock.v1');
    const today=isoDay(now),coverage=[],diagnostics=[];
    const globalColumns=new Set();
    for(const branch of roster) {
        if(!branch.active_since||String(branch.active_since).slice(0,10)>today) {diagnostics.push({branch_id:branch.id,code:branch.code,state:'not_trading'});continue;}
        const found=manifests.filter(row=>code(row.branch_code)===code(branch.code));
        const block=reason=>diagnostics.push({branch_id:branch.id,code:branch.code,state:'unverified',reason});
        if(found.length!==1) {block(found.length?'SOURCE_MANIFEST_AMBIGUOUS':'SOURCE_MANIFEST_MISSING');continue;}
        const metadata=found[0],asOf=new Date(metadata.as_of),until=new Date(metadata.valid_until);
        const date=metadata.snapshot_date instanceof Date?metadata.snapshot_date.toISOString().slice(0,10):String(metadata.snapshot_date??'').slice(0,10);
        if(metadata.complete!==true||!validCount(metadata.expected_distinct_tags)||!metadata.source_reference||String(metadata.source_reference).length>500||!Number.isFinite(asOf.getTime())||!Number.isFinite(until.getTime())||asOf>now||until<=now||date!==today||date!==isoDay(asOf)||date<String(branch.active_since).slice(0,10)) {block('SOURCE_MANIFEST_INVALID');continue;}
        const columns=[metadata.tag_column,metadata.branch_column,metadata.category_column];
        if(columns.some(column=>typeof column!=='string'||!column.trim())||new Set(columns).size!==3) {block('SOURCE_COLUMNS_REQUIRED');continue;}
        const key=JSON.stringify(columns);globalColumns.add(key);
        const pieces=rows.filter(row=>code(row[metadata.branch_column])===code(branch.code));
        if(pieces.some(row=>columns.some(column=>!Object.hasOwn(row,column)))) {block('SOURCE_COLUMNS_MISSING');continue;}
        const tags=pieces.map(row=>row[metadata.tag_column]);
        if(tags.some(tag=>tag==null||!String(tag).trim()||String(tag).trim().length>120)||new Set(tags.map(tag=>String(tag).trim())).size!==tags.length||tags.length!==metadata.expected_distinct_tags) {block('SOURCE_TAG_COUNT_MISMATCH');continue;}
        coverage.push({coverage_contract:'sunaar.stock.v1',branch_id:Number(branch.id),branch_code:branch.code,snapshot_date:date,complete:true,expected_distinct_tags:metadata.expected_distinct_tags,source_reference:String(metadata.source_reference),as_of:asOf.toISOString(),valid_until:until.toISOString(),tag_column:columns[0],branch_column:columns[1],category_column:columns[2]});
        diagnostics.push({branch_id:branch.id,code:branch.code,state:'complete',distinct_tags:tags.length});
    }
    if(globalColumns.size>1) return {coverage:[],diagnostics:diagnostics.map(row=>row.state==='complete'?{...row,state:'unverified',reason:'SOURCE_COLUMNS_AMBIGUOUS'}:row)};
    return {coverage,diagnostics};
};
