/* Shared gate arithmetic for staff payouts and their what-if projections.
   An untouched legacy staff plan keeps its two historical conditions. */
export const legacyStaffGates = () => ['diamond', 'antique'].map((head_slug) => ({
    head_slug, gate_metric: 'store_total_sale', gate_category: null,
    threshold_pct: 80, slabs_down: 1, direction: 'down',
}));

export const staffGateKey = (gate) => {
    if (gate.gate_metric === 'store_total_sale') return 'sale';
    if (gate.gate_metric === 'kitty_vs_store_kitty') return 'kitty';
    if (gate.gate_metric === 'collection') return 'collection';
    if (gate.gate_metric === 'store_category_sale') {
        const category = gate.gate_category || gate.head_slug;
        const heads = { sale: 'sale', diamond: 'diamond', 'diamond-jewellery': 'diamond', antique: 'antique', pjws: 'antique' };
        return Object.prototype.hasOwnProperty.call(heads, category) ? heads[category] : null;
    }
    return null;
};

/** Match the RSO rule: strongest shift in each direction, never a sum of
 *  same-direction rules. Unknown achievement never triggers a condition. */
export const incentiveGateShift = (rules, metricOf) => {
    let down = 0, up = 0;
    const fired = [];
    for (const gate of rules || []) {
        const value = metricOf(gate);
        if (value == null || !Number.isFinite(Number(value))) continue;
        const count = Number(gate.slabs_down) || 1;
        if (gate.direction === 'up') {
            if (value >= Number(gate.threshold_pct)) { up = Math.max(up, count); fired.push(gate); }
        } else if (value < Number(gate.threshold_pct)) {
            down = Math.max(down, count); fired.push(gate);
        }
    }
    return { down, up, fired };
};

export const staffGateNote = (gate) => {
    const category = staffGateKey(gate);
    const categoryName = { diamond: 'Diamond', antique: 'Antique / PJWS', sale: 'total sale' }[category];
    const metric = gate.gate_metric === 'store_total_sale' ? 'store sale'
        : gate.gate_metric === 'store_category_sale' ? `store ${categoryName || gate.gate_category} target`
        : gate.gate_metric === 'kitty_vs_store_kitty' ? 'store Kitty target'
        : gate.gate_metric === 'collection' ? 'store collection target' : gate.gate_metric;
    return gate.direction === 'up'
        ? `${metric} ≥ ${gate.threshold_pct}% ↑${Number(gate.slabs_down) || 1}`
        : `${metric} < ${gate.threshold_pct}%`;
};

/** The same ladder/clamp/pay operation is used by actual and what-if staff
 *  payouts. A gate cannot create an earned slab below the ladder floor. */
export const staffHeadPayout = (ladder, value, base, rules, metricOf, forced = null) => {
    if (!ladder?.length) return null;
    let idx = forced ?? -1;
    if (forced == null && value != null) {
        for (let i = 0; i < ladder.length; i++) if (value >= Number(ladder[i].threshold_pct)) idx = i;
    }
    if (idx < 0) return { idx, effIdx: -1, rate: null, rateType: null, pay: 0, down: 0, up: 0, fired: [] };
    const shift = incentiveGateShift(rules, metricOf);
    const effIdx = Math.min(ladder.length - 1, Math.max(0, idx - shift.down + shift.up));
    const slab = ladder[effIdx];
    const rate = Number(slab.rate || 0);
    return { idx, effIdx, rate, rateType: slab.rate_type === 'pct' ? 'pct' : 'flat',
        pay: slab.rate_type === 'pct' ? (Number(base) || 0) * rate / 100 : rate,
        down: Math.max(0, idx - effIdx), up: Math.max(0, effIdx - idx), fired: shift.fired };
};
