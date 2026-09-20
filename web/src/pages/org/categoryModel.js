export const CATEGORY_MAIN_OPTIONS = [
    { value: 'gold-plain', label: 'Gold Plain' }, { value: 'diamond-jewellery', label: 'Diamond Jewellery' },
    { value: 'pjws', label: 'PJWS' }, { value: 'others', label: 'Others' },
];
export const categoryMainLabel = (value) => CATEGORY_MAIN_OPTIONS.find((option) => option.value === value)?.label || value || 'Not recorded';
export const categoryStatus = (value) => value === true ? 'Active' : value === false ? 'Inactive' : 'Not recorded';
/* is_active belongs to the form (GAP-06): deleting a category, or correcting
   its spelling, silently re-labels every past stock row that carried the name
   as "Others", value included, so the safe correction is to switch the wrong
   category OFF and add the right one. The server already accepts is_active and
   the stock re-link never reads it, so history survives untouched. A record
   with no recorded status is treated as active, exactly as the list does. */
export const categoryForm = (row) => ({ main_category: row ? row.main_category || '' : 'gold-plain', category_name: row?.category_name || '', is_active: row ? row.is_active !== false : true });
export const categoryFingerprint = (form) => JSON.stringify({ main_category: form?.main_category || '', category_name: form?.category_name || '', is_active: form?.is_active !== false });
export const validateCategory = (form) => {
    const errors = {};
    if (!CATEGORY_MAIN_OPTIONS.some((option) => option.value === form.main_category)) errors.main_category = 'Main category is required.';
    const name = String(form.category_name || '').trim();
    if (!name) errors.category_name = 'Category name is required.';
    else if (name.length < 2) errors.category_name = 'Use at least 2 characters.';
    // An absent status is the default (active); a present one must be a real yes or no.
    if (form.is_active !== undefined && typeof form.is_active !== 'boolean') errors.is_active = 'Choose whether this category is active.';
    return errors;
};
export const categoryFilters = (params) => ({ q: params.get('q') || '', main: [...new Set((params.get('main') || '').split(',').filter((value) => CATEGORY_MAIN_OPTIONS.some((option) => option.value === value)))].sort() });
export const categoryFilterParams = (params, filters, page = 1) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries({ q: filters.q.trim(), main: [...filters.main].sort().join(',') })) { if (value) next.set(key, value); else next.delete(key); }
    next.set('page', String(page)); return next;
};
/* Session draft sanitizer for the category add/edit drawer, passed to
   useOrgDirectoryDraft (moved here from the page, as userModel.js does with
   sanitizeUserDirectoryDraft). The draft is owned by useOwnedDraft: an
   Infinity-gcTime observer keeps it for the whole session instead of the
   cache's 5-minute collection. Only the form fields and the edited record's
   own whitelisted columns are stored; any other key is dropped. */
export const CATEGORY_DRAFT_ROW_FIELDS = ['id', 'main_category', 'category_name', 'is_active', 'created_at', 'updated_at'];
export const categoryDraftRow = (row) => row && typeof row === 'object'
    ? Object.fromEntries(CATEGORY_DRAFT_ROW_FIELDS.filter((key) => row[key] !== undefined).map((key) => [key, row[key]])) : null;
// Each field keeps the type of its new-form default, so the boolean status survives a session draft.
export const categoryDraftForm = (value) => Object.fromEntries(Object.entries(categoryForm()).map(([key, fallback]) => [key, typeof value?.[key] === typeof fallback ? value[key] : fallback]));
export const emptyCategoryDraft = () => ({ drawer: { open: false, editing: null }, form: categoryForm(), baseline: categoryForm(), dirty: false });
export const sanitizeCategoryDraft = (state) => {
    const drawer = { open: Boolean(state?.drawer?.open), editing: categoryDraftRow(state?.drawer?.editing) };
    const form = categoryDraftForm(state?.form);
    const baseline = categoryDraftForm(state?.baseline);
    return { drawer, form, baseline, dirty: drawer.open && categoryFingerprint(form) !== categoryFingerprint(baseline) };
};
