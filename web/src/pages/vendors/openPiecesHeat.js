/* Open pieces by vendor and age (Order Exceptions): the heat scale and the
   aged-pieces badge (VOX-01, restored 25-Sep-2026 on the owner's "sab wapas
   lao"). The page draws the shading; these say how dark and what to flag. */
import { fullN } from '../../utils/numberFormat.js';

/* Shaded steps above an unshaded 0; the page maps each to a HEAT_MIX share. */
export const HEAT_STEPS = 4;

const pcsOf = (cell) => (cell?.pcs == null ? null : Number(cell.pcs));

/** One shading scale for every vendor: the largest day-bucket cell across
 *  all of them (not only the page on screen). Unknown cells count as nothing. */
export const heatScaleMax = (groups, bucketKeys) => (Array.isArray(groups) ? groups : []).reduce(
    (top, group) => bucketKeys.reduce((inner, key) => {
        const pcs = pcsOf(group?.buckets?.[key]);
        return Number.isFinite(pcs) ? Math.max(inner, pcs) : inner;
    }, top),
    0,
);

/** 0 for an empty or unrecorded cell (it is printed, never shaded), else
 *  1..4 by its share of the scale: the largest cell is the strongest
 *  shade (darkest on light, brightest on dark). */
export const heatLevel = (pcs, max) => {
    if (pcs == null || pcs === '') return 0;
    const value = Number(pcs);
    if (!(value > 0) || !(max > 0)) return 0;
    return Math.min(HEAT_STEPS, Math.max(1, Math.ceil((value / max) * HEAT_STEPS)));
};

/** The oldest aged bucket that holds pieces, so a closed vendor card shows
 *  it: over 30 days is danger, 16–30 days is warning. Nothing for pieces 15
 *  days old or younger, or when the count was not recorded. */
export const agedPiecesBadge = (buckets) => {
    const over30 = pcsOf(buckets?.['31+']);
    if (over30 > 0) return { label: `${fullN(over30)} pcs over 30 days`, tone: 'danger' };
    const mid = pcsOf(buckets?.['16-30']);
    if (mid > 0) return { label: `${fullN(mid)} pcs at 16–30 days`, tone: 'warning' };
    return null;
};
