/* One set of gate choices for RSO and staff configuration. Rules remain
 * monthly data; these are editor options, not payout policy. */
export const GATE_METRICS = [
    { value: 'store_total_sale', label: 'Store total sale' },
    { value: 'store_category_sale', label: 'Store category sale' },
    { value: 'kitty_vs_store_kitty', label: 'Kitty vs store kitty target' },
    { value: 'collection', label: 'Collection target' },
];
export const GATE_DIRECTIONS = [
    { value: 'down', label: 'Down — if below %' },
    { value: 'up', label: 'Up — if ≥ %' },
];
export const GATE_CATEGORIES = [
    { value: '', label: '(all categories)' },
    { value: 'gold-plain', label: 'Gold Plain' },
    { value: 'diamond-jewellery', label: 'Diamond' },
    { value: 'pjws', label: 'Antique / PJWS' },
    { value: 'others', label: 'Others' },
];
export const blankIncentiveGate = () => ({
    head_slug: 'diamond', gate_metric: 'store_total_sale', gate_category: '',
    threshold_pct: 80, slabs_down: 1, direction: 'down',
});

export const gateFieldId = (prefix, index, field) => `${prefix}-${index}-${field}`;

/** Preserve unknown stored choices as visible options until the owner edits
 * them; never display a different category from the saved rule. */
export const gateCategoryOptions = (value, staff = false) => {
    const choices = staff ? [
        { value: '', label: 'Selected head' },
        ...GATE_CATEGORIES.filter((item) => ['diamond-jewellery', 'pjws'].includes(item.value)),
    ] : GATE_CATEGORIES;
    const alias = value === 'diamond' ? 'Diamond' : value === 'antique' ? 'Antique / PJWS' : value;
    return value && !choices.some((item) => item.value === value)
        ? [...choices, { value, label: alias }]
        : choices;
};
