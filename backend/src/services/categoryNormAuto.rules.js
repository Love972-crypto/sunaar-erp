/**
 * Product-mode category AUTO NORM: Σ(norm_pcs × avg_weight) over slabs that
 * have both fields. Mirrors the product SQL in categoryNormRead.service.js.
 *
 * Rules (aligned with product-list NORM WEIGHT cells):
 * - Sum only complete pcs × avg pairs.
 * - Slabs missing pcs, or with pcs but no usable avg, are skipped — they do
 *   not wipe complete pairs on other slabs.
 * - No complete pairs → null (missing is not zero).
 * - Real zero pcs × avg → "0" (caller may display 0.000 with the unit).
 * - The same pass reports counted / total slabs (categoryProductAutoNormSlabs)
 *   so a partial norm can be disclosed, never passed off as complete.
 *
 * MFG mode uses the same usableSlab predicate in categoryNormRead.service.js
 * (since 5-Oct-2026, OWNER_DECISIONS batch 26), summed over every slab of the
 * category's active products, and reports counted / total the same way.
 */
const usableAvg = (avg) => {
    if (avg == null || avg === '') return false;
    const text = String(avg).trim();
    if (!/^[0-9]+([.][0-9]+)?$/.test(text)) return false;
    return Number(text) >= 0;
};

const usablePcs = (pcs) => {
    if (pcs == null || pcs === '') return false;
    const text = String(pcs).trim();
    if (!/^[0-9]+$/.test(text)) return false;
    return Number(text) >= 0;
};

/** Multiply non-negative decimal strings without float drift. */
const multiply = (pcs, avg) => {
    const pcsText = String(pcs).trim();
    const avgText = String(avg).trim();
    const [whole, fraction = ''] = avgText.split('.');
    const scale = fraction.length;
    const digits = BigInt(pcsText) * BigInt(whole + fraction.padEnd(scale, '0'));
    const raw = digits.toString().padStart(scale + 1, '0');
    return scale ? `${raw.slice(0, -scale)}.${raw.slice(-scale)}` : raw;
};

const add = (left, right) => {
    const scale = Math.max(
        (String(left).split('.')[1] || '').length,
        (String(right).split('.')[1] || '').length,
    );
    const toInt = (value) => {
        const [whole, fraction = ''] = String(value).split('.');
        return BigInt(whole + fraction.padEnd(scale, '0'));
    };
    const sum = (toInt(left) + toInt(right)).toString().padStart(scale + 1, '0');
    return scale ? `${sum.slice(0, -scale)}.${sum.slice(-scale)}` : sum;
};

/** A slab counts toward the auto norm only when it has both a usable piece
 *  target and a usable average weight. The ONE predicate for the sum and the
 *  count below (mirrors `usableSlab` in categoryNormRead.service.js). */
const usableSlab = cell => usablePcs(cell?.norm_pcs) && usableAvg(cell?.avg_weight);

/**
 * The auto norm together with how many of the product's slabs it covers.
 * Disclosure (24-Sep-2026): skipping incomplete slabs keeps a useful figure,
 * but a norm made of 3 of 5 slabs understates what the showroom needs, so the
 * caller must be able to say "3 of 5 slabs". `counted` and `value` come from
 * the same loop and the same predicate, so they cannot disagree:
 * counted 0 ⇔ value null; counted === total ⇔ complete.
 *
 * @param {Array<{ norm_pcs?: unknown, avg_weight?: unknown }>} cells
 * @returns {{ value: string|null, counted: number, total: number }}
 */
export const categoryProductAutoNormSlabs = (cells = []) => {
    let sum = null, counted = 0;
    for (const cell of cells) {
        if (!usableSlab(cell)) continue;
        counted += 1;
        const part = multiply(cell.norm_pcs, cell.avg_weight);
        sum = sum == null ? part : add(sum, part);
    }
    return { value: sum, counted, total: cells.length };
};

/**
 * @param {Array<{ norm_pcs?: unknown, avg_weight?: unknown }>} cells
 * @returns {string|null} exact decimal text, or null when not set
 */
export const categoryProductAutoNorm = (cells = []) => categoryProductAutoNormSlabs(cells).value;
