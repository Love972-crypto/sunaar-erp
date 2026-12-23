/* Merch norms (ERP) — colour scheme v2 for the Norms view (owner 2026-12-16: "ye hr ek cheez pe apply krro
 * norms transfer orderlist ... sbi pr"). The Norms view is the merch site's own build (site-original), which
 * is left untouched on disk; export-erp.mjs passes its stylesheet through recolor() for the ERP page only.
 *
 * Rule: every forest / olive / sage colour (hue 70°–175°) turns to the same lightness and saturation in
 * midnight navy (hue 222°), so the site keeps its depth and contrast but matches the other views' trays.
 * Golds, coppers, reds and creams keep their hue.
 *
 * The status colours are left exactly as the site first had them (owner 2026-12-16: "jaise starting me tha jo
 * colour coding pehle me the vaisi hi krdo norms k part me jaha km jaha jayaada"): green = below norm,
 * terracotta red = above norm, sage = equal. This undoes the earlier navy "below" tint ("Haan, badal do").
 * Kept as they are: every rule whose selector names below / above / equal (cell-, tone-, weight-, actual-,
 * stock-badge, legend dots) and every --stock-below-* / --stock-above-* / --stock-equal-* custom property.
 */
const STATUS = /(below|above|equal)/;
const FROM = [70, 175], TO = 222;

const hex2 = (n) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0');
function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
    if (max === min) return [0, 0, l];
    const d = max - min, s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [h * 60, s, l];
}
function hslToRgb(h, s, l) {
    h /= 360;
    if (!s) return [l * 255, l * 255, l * 255];
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
    const f = (t) => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
    return [f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255];
}
/** [r, g, b] → the navy twin when it is a green / olive, else null (keep). */
function shift(r, g, b) {
    const [h, s, l] = rgbToHsl(r, g, b);
    if (s < 0.03 || h < FROM[0] || h > FROM[1]) return null;
    /* Navy reads darker than green at the same HSL lightness: nudge dark tones up a touch, keep light ones. */
    return hslToRgb(TO, Math.min(1, s * 1.05), l < 0.35 ? l * 1.06 : l);
}
function recolorValue(v) {
    v = v.replace(/#([0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})\b/g, (m, x) => {
        const long = x.length <= 4 ? x.split('').map((c) => c + c).join('') : x;
        const out = shift(parseInt(long.slice(0, 2), 16), parseInt(long.slice(2, 4), 16), parseInt(long.slice(4, 6), 16));
        return out ? '#' + out.map(hex2).join('') + long.slice(6) : m;
    });
    return v.replace(/rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)((?:\s*[,/]\s*[\d.]+%?)?)\s*\)/g, (m, r, g, b, a) => {
        const out = shift(+r, +g, +b);
        return out ? `rgb(${out.map(Math.round).join(' ')}${a ? ' / ' + a.replace(/^\s*[,/]\s*/, '') : ''})` : m;
    });
}

/** One rule body: every declaration turned navy except the status custom properties. */
const recolorBody = (body) => body.split(';').map((d) => {
    const i = d.indexOf(':');
    return i > 0 && STATUS.test(d.slice(0, i)) ? d : recolorValue(d);
}).join(';');

/** The site's stylesheet with its greens turned navy; the status colours keep the site's own. */
export function recolor(css) {
    return css.replace(/([^{}]*)\{([^{}]*)\}/g, (all, sel, body) => `${sel}{${STATUS.test(sel) ? body : recolorBody(body)}}`);
}
