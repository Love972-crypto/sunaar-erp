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
 *
 * MFG-mode keeps the stricter "every parent slab" SQL; see categoryNormRead.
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

/**
 * @param {Array<{ norm_pcs?: unknown, avg_weight?: unknown }>} cells
 * @returns {string|null} exact decimal text, or null when not set
 */
export const categoryProductAutoNorm = (cells = []) => {
    let sum = null;
    for (const cell of cells) {
        if (!usablePcs(cell?.norm_pcs) || !usableAvg(cell?.avg_weight)) continue;
        const part = multiply(cell.norm_pcs, cell.avg_weight);
        sum = sum == null ? part : add(sum, part);
    }
    return sum;
};
