// Isolated catalog-eligibility regression fixture. Capacity-specific scenarios
// use their own independent dataset in orderCapacity.test.js.
export const capacityFixture = (sql, params = [], options = {}) => {
    /* normPcs lowers the norm below stock + commitments to put the scope over
       norm (OQ-10b); committed forces the line to hold its commitment already. */
    const { branchId=4,vendorId=2,productId=3,quantity=2,status='draft_cart',category='gold-plain',replacementCode=null,normPcs=100,committed=null }=options;
    const holdsCommitment = committed ?? status==='pending_approval';
    const result = (rows) => ({rows,rowCount:rows.length});
    if (sql.includes('pg_advisory_xact_lock(19860913')) return result([{}]);
    if (/FROM vendors\.order_requests/.test(sql)) return result([]);
    if (/INSERT INTO vendors\.order_requests/.test(sql)) return result([{id:1}]);
    if (/UPDATE vendors\.order_requests/.test(sql)) return result([]);
    if (/FROM core\.v_active_branches WHERE/.test(sql)) return result([{id:branchId,code:'TEST',active_since:'2020-01-01'}]);
    if (/SELECT oi\.\*,c\.id AS commitment_id/.test(sql)) return result([{id:8,product_id:replacementCode?null:productId,quantity,
        snapshot_master_category:category,snapshot_vendor_tag_id:replacementCode || 'CODE',snapshot_net_weight:20,snapshot_diamond_carat:1,
        ...(holdsCommitment?{commitment_id:7,commitment_scope_id:10,committed_pcs:quantity,cancelled_pcs:0,reflected_pcs:0}:{})}]);
    if (/FROM inventory\.vendor_product_norm_mappings m/.test(sql)) return result([{id:9,vendor_id:vendorId,vendor_product_id:replacementCode?null:productId,
        replacement_product_code:replacementCode,norm_product_id:11,main_category:category,norm_type:'product',norm_product_active:true}]);
    if (/MAX\(max_weight\) OVER/.test(sql)) return result([{id:12,product_id:11,min_weight:0,max_weight:50,top_weight:50}]);
    if (/SELECT s\.\*,v\.norm_pcs/.test(sql)) return result([{id:10,branch_id:branchId,norm_product_id:11,norm_slab_id:12,
        measurement_basis:category.includes('diamond')?'diamond_carat':'net_weight_g',state:'active',min_weight:0,max_weight:50,upper_inclusive:true,norm_pcs:normPcs,
        stock_category_value:category==='diamond'?'diamond-jewellery':category,
        stock_state:'complete',stock_pcs:70,stock_source_reference:'isolated-test',stock_snapshot_fingerprint:'fixture',stock_snapshot_date:new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date(Date.now()-1000)),
        stock_as_of:new Date(Date.now()-1000).toISOString(),stock_valid_until:new Date(Date.now()+3600000).toISOString()}]);
    if (/AS unresolved/.test(sql)) return result([{unresolved:false}]);
    if (/SELECT s\.\* FROM inventory\.order_capacity_scopes s WHERE s\.branch_id/.test(sql)) return result([]);
    if (/SUM\(committed_pcs-cancelled_pcs-reflected_pcs\)/.test(sql)) return result([{scope_id:10,pcs:20}]);
    if (/SELECT ss\._tag_id FROM inventory\.stock_snapshots/.test(sql)) return result(Array.from({length:70},(_,i)=>({_tag_id:`BASE-${i}`})));
    if (/SELECT \* FROM inventory\.order_commitments/.test(sql)) return result([]);
    if (/FROM inventory\.stock_receipts r/.test(sql)) return result([{present:false}]);
    if (/(INSERT INTO|UPDATE) inventory\.order_commitments|INSERT INTO audit\.stock_order_events/.test(sql)) return result([]);
    return undefined;
};
