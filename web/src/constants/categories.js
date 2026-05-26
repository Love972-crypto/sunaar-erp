/* ───────────────────────────────────────────────────────────────────────
   Canonical master-category slug → display-label map.

   These 4 slugs are the single source of truth across the whole app:
     - DB:        core.categories.main_category CHECK constraint
                  (gold-plain | diamond-jewellery | pjws | others)
     - Backend:   vendors.products.master_category CHECK constraint
                  + master-name lookup (Phase A) keys
     - Frontend:  vendor add/edit forms, admin VendorsList, catalog filters,
                  bulk-upload templates.

   Anything that needs a human-readable label for one of these slugs
   must import CATEGORY_DISPLAY from here — never hardcode again.

   Note: the "pjws" slug renders as "PJWS Jewellery" everywhere because
   that is what the showroom calls this product line. Old code referred
   to it as "antique" — that is a legacy alias and must not be used in
   new code.
   ─────────────────────────────────────────────────────────────────── */

export const CATEGORY_DISPLAY = {
    'gold-plain':        'Gold Plain',
    'diamond-jewellery': 'Diamond Jewellery',
    'pjws':              'PJWS Jewellery',
    'others':            'Others',
};

/** Stable ordering used by dropdowns + filter chips. */
export const CATEGORY_SLUGS = [
    'gold-plain',
    'diamond-jewellery',
    'pjws',
    'others',
];

/** Full {value,label}[] option list — use this in filter popovers etc.
 *  For vendor-aware dropdowns build a subset from user.main_categories. */
export const CATEGORY_OPTIONS = CATEGORY_SLUGS.map((slug) => ({
    value: slug,
    label: CATEGORY_DISPLAY[slug],
}));

/** Get display label for a slug; falls back to the raw slug if unknown. */
export const catLabel = (slug) => CATEGORY_DISPLAY[slug] || slug;

/** Build a vendor-scoped option list from a vendor's allowed slugs.
 *  Unknown slugs are filtered out (defensive — backend already strips). */
export const buildVendorCategoryOptions = (allowedSlugs) =>
    (Array.isArray(allowedSlugs) ? allowedSlugs : [])
        .filter((s) => CATEGORY_DISPLAY[s])
        .map((slug) => ({ value: slug, label: CATEGORY_DISPLAY[slug] }));
