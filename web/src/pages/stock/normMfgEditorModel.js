export { principalKey as normMfgActorKey } from '../../utils/principalKey.js';

export const emptyMfgEditor = () => ({ grid: null, dirty: {}, editing: false,
    loading: false, saving: false, error: '', saveError: '', conflict: null, cellErrors: {}, loadRevision: 0 });

export function retainedMfgContext(queries, actor, main) {
    const retained = queries.filter(query => query.queryKey?.[2] === actor && query.queryKey?.[3] === main
        && query.queryKey?.[4] && (query.state.data?.saving || Object.keys(query.state.data?.dirty || {}).length))
        .sort((a, b) => Number(Boolean(b.state.data.saving)) - Number(Boolean(a.state.data.saving))
            || b.state.dataUpdatedAt - a.state.dataUpdatedAt)[0];
    return retained ? { productId: retained.queryKey[4], date: retained.queryKey[5] } : null;
}

const validId = value => ['number', 'string'].includes(typeof value)
    && /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0;
export const mfgCellKey = (mfgId, slabId, branchId) => `${mfgId}-${slabId}-${branchId}`;
const validRevision = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 19) === value.slice(0, 19);
export const mfgPieceInput = value => typeof value === 'string' && /^\d*$/.test(value)
    && (value === '' || (Number.isSafeInteger(Number(value)) && Number(value) <= 2147483647));

export function decodeMfgGrid(value, productId, main) {
    const fail = () => { throw new Error('MFG norm details are incomplete. Reload this product and try again.'); };
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || !validId(value.product?.id) || String(value.product.id) !== String(productId)
        || value.product.main_category !== main) return fail();
    for (const name of ['branches', 'slabs', 'mfgTypes']) {
        if (!Array.isArray(value[name]) || value[name].some(row => !row || !validId(row.id))) return fail();
        if (new Set(value[name].map(row => String(row.id))).size !== value[name].length) return fail();
    }
    if (!value.values || typeof value.values !== 'object' || Array.isArray(value.values)
        || !value.revisions || typeof value.revisions !== 'object' || Array.isArray(value.revisions)
        || value.slabs.some(row => String(row.product_id) !== String(productId))) return fail();
    for (const [mfg, slabs] of Object.entries(value.values)) for (const [slab, branches] of Object.entries(slabs || {})) {
        for (const [branch, pcs] of Object.entries(branches || {})) {
            if (!Number.isSafeInteger(pcs) || pcs < 0 || pcs > 2147483647 || !validRevision(value.revisions?.[mfg]?.[slab]?.[branch])) return fail();
        }
    }
    for (const [mfg, slabs] of Object.entries(value.revisions)) for (const [slab, branches] of Object.entries(slabs || {})) {
        for (const [branch, revision] of Object.entries(branches || {})) {
            if (!validRevision(revision) || !Number.isSafeInteger(value.values?.[mfg]?.[slab]?.[branch])) return fail();
        }
    }
    return value;
}

export function mfgDraftPayload(dirty, grid) {
    const items = [], errors = {};
    const mfgs = new Set((grid?.mfgTypes || []).map(row => String(row.id)));
    const slabs = new Set((grid?.slabs || []).map(row => String(row.id)));
    const branches = new Set((grid?.branches || []).map(row => String(row.id)));
    for (const [key, raw] of Object.entries(dirty || {}).sort(([a], [b]) => a.localeCompare(b))) {
        const ids = key.split('-');
        if (ids.length !== 3 || !mfgs.has(ids[0]) || !slabs.has(ids[1]) || !branches.has(ids[2])) {
            errors[key] = 'This cell no longer belongs to the selected product and showroom. Reload before saving.';
        } else if (!mfgPieceInput(String(raw)) || raw === '' || typeof raw === 'boolean' || raw == null) {
            errors[key] = 'Enter whole pieces for every edited cell. Use 0 for an explicit zero norm.';
        } else {
            const revision = grid?.revisions?.[ids[0]]?.[ids[1]]?.[ids[2]] ?? null;
            if ((revision !== null && !validRevision(revision)) || (grid?.values?.[ids[0]]?.[ids[1]]?.[ids[2]] != null && revision === null)) {
                errors[key] = 'Reload the saved version of this cell before editing it.';
            } else items.push({ mfg_type_id: Number(ids[0]), slab_id: Number(ids[1]), branch_id: Number(ids[2]), norm_pcs: Number(raw), expected_revision: revision });
        }
    }
    return { items, errors };
}

export function confirmMfgSave(value, expected) {
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || !Number.isSafeInteger(value.saved) || value.saved !== expected.length) {
        throw new Error('The saved cell count was not confirmed. Your changes are retained.');
    }
    const cells = decodeMfgCurrent(value.cells, expected, false);
    const intended = new Map(expected.map(cell => [mfgCellKey(cell.mfg_type_id, cell.slab_id, cell.branch_id), cell]));
    if (cells.some(cell => { const before = intended.get(mfgCellKey(cell.mfg_type_id, cell.slab_id, cell.branch_id));
        return cell.norm_pcs !== before.norm_pcs || cell.revision === before.expected_revision; })) {
        throw new Error('The saved values were not confirmed. Your changes are retained.');
    }
    return cells;
}

export function decodeMfgCurrent(cells, expected, allowAbsent = true) {
    const fail = () => { throw new Error('The saved MFG cell versions were not confirmed. Your changes are retained.'); };
    if (!Array.isArray(cells) || cells.length !== expected.length) return fail();
    const ids = new Set(expected.map(cell => mfgCellKey(cell.mfg_type_id, cell.slab_id, cell.branch_id)));
    for (const cell of cells) {
        if (!cell || ![cell.mfg_type_id, cell.slab_id, cell.branch_id].every(validId)) return fail();
        const key = mfgCellKey(cell.mfg_type_id, cell.slab_id, cell.branch_id);
        if (!ids.delete(key)) return fail();
        if (allowAbsent && cell.norm_pcs === null && cell.revision === null) continue;
        if (!Number.isSafeInteger(cell.norm_pcs) || cell.norm_pcs < 0 || cell.norm_pcs > 2147483647 || !validRevision(cell.revision)) return fail();
    }
    return cells;
}

export function applyMfgCurrent(grid, cells) {
    const values = { ...grid.values }, revisions = { ...grid.revisions };
    for (const cell of cells) {
        for (const [map, value] of [[values, cell.norm_pcs], [revisions, cell.revision]]) {
            map[cell.mfg_type_id] = { ...map[cell.mfg_type_id], [cell.slab_id]: { ...map[cell.mfg_type_id]?.[cell.slab_id] } };
            if (value === null) delete map[cell.mfg_type_id][cell.slab_id][cell.branch_id];
            else map[cell.mfg_type_id][cell.slab_id][cell.branch_id] = value;
        }
    }
    return { ...grid, values, revisions };
}
