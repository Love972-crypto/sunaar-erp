/* Norms and the vendor catalogue share product names from the master list.
   A slab is a per-piece range; category totals are deliberately not ranges. */
export const buildNormCatalogUrl = ({ main, product, slab, branch, date, source = 'product', topSlabId, mfgName }) => {
    const params = new URLSearchParams({
        master_category: main,
        product_name: product.name,
        norm_source: source,
        norm_date: date,
        norm_product_id: String(product.id),
    });
    if (branch?.id) {
        params.set('branch_id', String(branch.id));
        params.set('norm_branch', `${branch.code} - ${branch.name}`);
    }
    if (slab) {
        params.set('norm_slab_id', String(slab.id));
        const field = main === 'diamond-jewellery' ? 'carat' : 'net_weight';
        params.set(`${field}_min`, String(slab.min_weight));
        params.set(`${field}_max`, String(slab.max_weight));
        params.set('range_max_exclusive', String(
            Number(slab.min_weight) !== Number(slab.max_weight)
            && String(slab.id) !== String(topSlabId),
        ));
    }
    if (mfgName) params.set('norm_mfg_name', mfgName);
    return `/vendors/products?${params}`;
};

export const normHasCoverage = (grid, branchId) => {
    if (!grid) return false;
    if (branchId != null) return grid.coverage?.[branchId] === true;
    return !!grid.branches?.length && grid.branches.every((branch) => grid.coverage?.[branch.id] === true);
};

export const normReturnUrl = (params) => {
    const main = params.get('master_category');
    if (!['gold-plain', 'diamond-jewellery', 'pjws', 'others'].includes(main)) return null;
    const source = params.get('norm_source');
    if (!['product', 'category', 'mfg'].includes(source)) return null;
    const back = new URLSearchParams();
    const productId = params.get('norm_product_id');
    const date = params.get('norm_date');
    if (/^\d+$/.test(productId || '')) back.set('product', productId);
    if (/^\d{4}-\d{2}-\d{2}$/.test(date || '')) back.set('date', date);
    if (source === 'mfg') back.set('tab', 'mfg_type');
    return `/stock/${source === 'category' ? 'cat-norms' : 'norms'}/${main}?${back}`;
};
