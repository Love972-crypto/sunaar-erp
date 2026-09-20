/* One slab boundary contract for norm reports and the order capacity engine.
 *
 *   A slab owns every value v with min <= v < max.
 *   The top slab (the product's greatest max_weight) also owns v = max.
 *   A zero-width slab (min = max) owns exactly v = max. This keeps the
 *   existing exact-weight policy identical in both engines; rejecting new
 *   zero-width slabs is norm validation (W9-04), not a boundary rule.
 *
 * Two slabs of one product that own a common value overlap. Slabs sharing the
 * greatest max_weight are a tie for top and always count as a conflict.
 * Resolution never picks one of several owners: it reports SLAB_AMBIGUOUS. */

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

const finite = (value) => {
    if (value == null || value === '' || typeof value === 'boolean') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
};

const slabIdOf = (slab) => {
    const id = slab?.id ?? slab?.slab_id;
    return id == null ? null : Number(id);
};

/** Does this slab own the value? `isTop` marks the product's top slab. */
export const slabContains = ({ min, max, isTop = false }, value) => {
    const v = finite(value), lo = finite(min), hi = finite(max);
    if (v === null || lo === null || hi === null || hi < lo) return false;
    return v >= lo && (v < hi || (v === hi && (isTop === true || lo === hi)));
};

export const isZeroWidthSlab = (slab) => {
    const lo = finite(slab?.min_weight ?? slab?.min), hi = finite(slab?.max_weight ?? slab?.max);
    return lo !== null && lo === hi;
};

/** The greatest max_weight among the slabs, or null when none is measurable. */
export const topSlabWeight = (slabs) => {
    const weights = (slabs || []).map((slab) => finite(slab?.max_weight ?? slab?.max)).filter((weight) => weight !== null);
    return weights.length ? Math.max(...weights) : null;
};

/** Slabs of ONE product with their numeric bounds and top flag. */
export const slabIntervals = (slabs) => {
    const top = topSlabWeight(slabs);
    return (slabs || []).map((slab) => {
        const min = finite(slab?.min_weight ?? slab?.min), max = finite(slab?.max_weight ?? slab?.max);
        return { id: slabIdOf(slab), slab, min, max, isTop: max !== null && max === top };
    }).filter((entry) => entry.min !== null && entry.max !== null && entry.max >= entry.min);
};

/** True when two intervals ({min,max,isTop}) own at least one common value. */
export const slabsOverlap = (a, b) => {
    const closedMax = (entry) => (entry.isTop === true || Number(entry.min) === Number(entry.max) ? [entry.max] : []);
    // Any common value makes one of these points common: the greater minimum
    // (for intersecting half-open parts) or an owned maximum.
    const points = [a.min, b.min, ...closedMax(a), ...closedMax(b)];
    return points.some((point) => slabContains(a, point) && slabContains(b, point));
};

/** Resolve a measurement against the slabs of one product. */
export const resolveSlab = (slabs, value) => {
    const v = finite(value);
    if (v === null) return { code: 'MEASUREMENT_UNAVAILABLE', slab_ids: [] };
    const owners = slabIntervals(slabs).filter((entry) => slabContains(entry, v));
    if (!owners.length) return { code: 'NO_SLAB_MATCH', slab_ids: [] };
    if (owners.length > 1) return { code: 'SLAB_AMBIGUOUS', slab_ids: owners.map((entry) => entry.id).sort((x, y) => x - y) };
    return { slab: owners[0].slab, slab_id: owners[0].id };
};

/** Every conflict among the slabs of one product: pairs owning a common value
 *  ('overlap') and several slabs sharing the greatest max_weight ('tie_top'). */
export const slabConflicts = (slabs) => {
    const entries = slabIntervals(slabs);
    const conflicts = [];
    const top = topSlabWeight(entries.map((entry) => entry.slab));
    const tied = entries.filter((entry) => entry.max === top);
    if (tied.length > 1) conflicts.push({ type: 'tie_top', slab_ids: tied.map((entry) => entry.id).sort((x, y) => x - y) });
    for (let i = 0; i < entries.length; i += 1) {
        for (let j = i + 1; j < entries.length; j += 1) {
            if (slabsOverlap(entries[i], entries[j])) {
                conflicts.push({ type: 'overlap', slab_ids: [entries[i].id, entries[j].id].sort((x, y) => x - y) });
            }
        }
    }
    return conflicts;
};

/** Ids of slabs that would conflict with `candidate` among `siblings` (the
 *  product's other slabs). A candidate without an id is treated as new. */
export const conflictingSlabIds = (candidate, siblings) => {
    const candidateId = slabIdOf(candidate);
    const others = (siblings || []).filter((slab) => candidateId === null || slabIdOf(slab) !== candidateId);
    const marker = candidateId ?? -1;
    const conflicts = slabConflicts([...others, { ...candidate, id: marker }]);
    const ids = new Set();
    for (const conflict of conflicts) {
        if (!conflict.slab_ids.includes(marker)) continue;
        for (const id of conflict.slab_ids) if (id !== marker) ids.add(id);
    }
    return [...ids].sort((x, y) => x - y);
};

/** Unowned measurement ranges between the slabs of one product, as half-open
 *  [from, to) pairs. Values below the lowest minimum are not reported. */
export const slabGaps = (slabs) => {
    const entries = slabIntervals(slabs).sort((a, b) => a.min - b.min || a.max - b.max);
    const gaps = [];
    let covered = null;
    for (const entry of entries) {
        if (covered !== null && entry.min > covered) gaps.push({ from: covered, to: entry.min });
        covered = covered === null ? entry.max : Math.max(covered, entry.max);
    }
    return gaps;
};

const boundsSql = (alias) => {
    if (typeof alias === 'string') {
        if (!IDENTIFIER.test(alias)) throw new Error(`Invalid slab alias ${alias}.`);
        return { min: `${alias}.min_weight`, max: `${alias}.max_weight` };
    }
    if (!alias?.min || !alias?.max) throw new Error('Slab bounds need min and max SQL expressions.');
    return { min: alias.min, max: alias.max };
};

/** SQL form of slabContains. `alias` is a table alias with min_weight and
 *  max_weight columns, or {min, max} SQL expressions (for example bound
 *  parameters). `isTopExpr` is a boolean SQL expression. A NULL value yields
 *  NULL, which a WHERE or FILTER clause treats as not owned. */
export const slabContainsSql = (valueExpr, alias, isTopExpr = 'FALSE') => {
    const { min, max } = boundsSql(alias);
    return `(${valueExpr} >= ${min} AND (${valueExpr} < ${max} OR (${valueExpr} = ${max} AND ((${isTopExpr}) OR ${min} = ${max}))))`;
};

/** SQL: is the slab row `alias` its product's top slab (ties included)? */
export const slabIsTopSql = (alias, slabsTable = 'inventory.stock_norm_slabs') => {
    if (!IDENTIFIER.test(alias)) throw new Error(`Invalid slab alias ${alias}.`);
    if (!/^[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*$/.test(slabsTable)) throw new Error(`Invalid slab table ${slabsTable}.`);
    return `(${alias}.max_weight = (SELECT MAX(top_slab.max_weight) FROM ${slabsTable} top_slab WHERE top_slab.product_id = ${alias}.product_id))`;
};
