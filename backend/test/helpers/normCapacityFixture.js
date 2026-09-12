export const capacityQueryFixture = (sql, params = [], options = {}) => {
    const rows = (value) => ({ rows: value, rowCount: value.length });
    if (sql.includes("hashtext('inventory.norm_order_admission')")) return rows([{}]);
    if (sql.includes('FROM core.v_active_branches')) return rows([{ id: params[0], code: 'TEST', active_since: '2020-01-01' }]);
    if (sql.includes('MAX(snapshot_date)::text AS snapshot_date')) return rows([{
        snapshot_date: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()),
    }]);
    if (sql.includes('SELECT EXISTS (SELECT 1 FROM inventory.stock_snapshots')) return rows([{ covered: true }]);
    if (sql.includes('information_schema.columns')) return rows([{ column_name: 'Product' }]);
    if (sql.includes('FROM inventory.stock_norm_products n')) return rows(JSON.parse(params[1]).map((key, index) => ({
        ...key, norm_product_id: index + 1, slab_id: index + 1,
        min_weight: 0, max_weight: 100, avg_weight: 50, norm_pcs: options.normPcs ?? 1000,
    })));
    if (sql.includes('current_stock AS MATERIALIZED')) return rows(options.actualRows || []);
    if (sql.includes('FROM vendors.orders o JOIN vendors.order_items oi')) return rows(options.commitmentRows || []);
    return undefined;
};
