/* Weight slabs added in the Norms page's Edit norms (owner 2026-12-19: "naya weight slab dal na ho toh").
 *
 * Kept in config/local-slabs.json (config.js reads and writes it), never in the database:
 *   { "<division id>": { "slabs": [[from, to], …], "base": [[from, to], …] } }
 * The division id is the merch build's own, by master ID: "<collection>:p<product id>-g<gender id>".
 * "slabs" replaces the division's weight slabs from divisions.json; "base" is what divisions.json gave when
 * the first slab was added, so the page can tell which slabs are new and "Undo slab changes" can drop the entry.
 *
 * A new slab [from, to) goes in a gap between slabs, or inside one slab, which is split around it
 * (35–1000 g + 40–50 g → 35–40, 40–50, 50–1000 g). A range across two slabs, or across a slab and a gap,
 * is refused: the stock of the slabs it touches would be split two ways.
 */

const r3 = (v) => Math.round(v * 1000) / 1000;
const fmt = (v) => String(r3(v));
export const slabLabel = ([from, to]) => `${fmt(from)}–${fmt(to)} g`;

/** Grams from a number or a text box ("40", "40.5"); null when it is not a number. */
export const grams = (v) => {
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v.trim()) : NaN;
    return Number.isFinite(n) ? r3(n) : null;
};

/** Is this a list of [from, to] slabs in order, without overlaps? */
export function isSlabList(list) {
    if (!Array.isArray(list) || !list.length) return false;
    let last = -Infinity;
    for (const s of list) {
        if (!Array.isArray(s) || s.length < 2) return false;
        const [from, to] = s;
        if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to <= from || from < last) return false;
        last = to;
    }
    return true;
}

/**
 * The slab list with [from, to) added. Throws an Error whose message is shown on the page.
 * @returns {{ slabs: number[][], split: number[]|null }}
 */
export function addSlab(slabs, fromIn, toIn) {
    const from = grams(fromIn), to = grams(toIn);
    if (from === null || to === null) throw new Error('Enter From and To in grams, for example 40 and 50.');
    if (from < 0) throw new Error('From cannot be below 0 g.');
    if (to <= from) throw new Error('To must be more than From.');
    if (to > 100000) throw new Error('To cannot be more than 100000 g.');
    const list = slabs.map(([f, t]) => [r3(f), r3(t)]).sort((a, b) => a[0] - b[0]);
    if (list.some(([f, t]) => f === from && t === to)) throw new Error(`${slabLabel([from, to])} is already a slab.`);
    const hit = list.filter(([f, t]) => from < t && to > f);
    if (!hit.length) return { slabs: [...list, [from, to]].sort((a, b) => a[0] - b[0]), split: null };
    if (hit.length === 1 && hit[0][0] <= from && to <= hit[0][1]) {
        const [f, t] = hit[0];
        const parts = [...(from > f ? [[f, from]] : []), [from, to], ...(t > to ? [[to, t]] : [])];
        return { slabs: list.flatMap((s) => (s === hit[0] ? parts : [s])), split: [f, t] };
    }
    throw new Error(`${slabLabel([from, to])} runs across ${hit.map(slabLabel).join(' and ')}. Pick a range inside one slab, or in a gap between slabs.`);
}
