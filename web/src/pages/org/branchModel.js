const FIELDS = ['code', 'location', 'city', 'state', 'address', 'gmap_link'];
export const BRANCH_STATUS_OPTIONS = [{ value: 'true', label: 'Active' }, { value: 'false', label: 'Inactive' }];
export const BRANCH_SELLS_OPTIONS = [{ value: 'true', label: 'Sells (showroom)' }, { value: 'false', label: 'Does not sell (warehouse)' }];
export const branchStatus = (value) => value === true ? 'Active' : value === false ? 'Inactive' : 'Not recorded';
export const branchSellsLabel = (value) => value === true ? 'Sells' : value === false ? 'Warehouse' : 'Not recorded';
export const branchTitle = (row) => row?.name || row?.location || row?.code || 'Unnamed showroom';
/* Opening date (core.branches.opened_on): the first day the showroom traded.
   Empty means "take it from the earliest sale, stock or collection on
   record"; a showroom with no history and no opening date is refused work as
   not trading. The API returns 'YYYY-MM-DD' or null; anything else reads as
   empty here, never as a guessed date. */
export const BRANCH_OPENED_ON_HELP = 'The first day this showroom traded. Leave empty to take it from the earliest sale, stock or collection on record. Needed for a showroom with no history yet.';
export const isCalendarDate = (value) => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? ''));
    if (!match) return false;
    const [year, month, day] = match.slice(1).map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return year >= 1900 && date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
};
export const branchOpenedOn = (row) => (isCalendarDate(row?.opened_on) ? row.opened_on : '');
export const branchForm = (row) => ({
    ...Object.fromEntries(FIELDS.map((key) => [key, row?.[key] || ''])),
    is_active: row ? (row.is_active === true ? 'true' : row.is_active === false ? 'false' : '') : 'true',
    sells: row ? (row.sells === true ? 'true' : row.sells === false ? 'false' : '') : 'true',
    opened_on: branchOpenedOn(row),
});
export const branchFingerprint = (form) => JSON.stringify([...FIELDS.map((key) => form[key] || ''), form.is_active, form.sells, form.opened_on || '']);
export const branchRecordFingerprint = (row) => JSON.stringify([branchFingerprint(branchForm(row)), row?.name ?? null, row?.updated_at ?? null]);
export const branchPayload = (form, current) => ({
    ...Object.fromEntries(FIELDS.map((key) => [key, String(form[key] || '').trim()])),
    code: String(form.code || '').trim().toUpperCase(),
    ...(current?.name ? { name: current.name } : {}),
    ...(current && ['true', 'false'].includes(form.is_active) ? { is_active: form.is_active === 'true' } : {}),
    ...(['true', 'false'].includes(form.sells) ? { sells: form.sells === 'true' } : {}),
    /* Sent only when it changes the record: a new showroom with a date, or an
       edit that sets, changes or clears it (an empty string clears it). An
       untouched field is left out, so the server keeps what it has. */
    ...(String(form.opened_on || '') !== branchOpenedOn(current) ? { opened_on: String(form.opened_on || '') } : {}),
});
export const branchMapUrl = (value) => {
    try {
        const raw = String(value || '').trim();
        if (!/^https?:\/\//i.test(raw)) return null;
        const parsed = new URL(raw);
        return ['http:', 'https:'].includes(parsed.protocol) && parsed.hostname ? parsed.href : null;
    } catch { return null; }
};
export const validateBranchForm = (form) => {
    const errors = {};
    const code = String(form.code || '').trim();
    if (!code) errors.code = 'Showroom code is required.';
    else if (code.length > 20) errors.code = 'Maximum 20 characters.';
    else if (!/^[A-Z0-9_-]+$/.test(code)) errors.code = 'Only uppercase letters, numbers, dash or underscore.';
    for (const key of ['location', 'city', 'state']) {
        const label = key[0].toUpperCase() + key.slice(1);
        if (!String(form[key] || '').trim()) errors[key] = `${label} is required.`;
        else if (String(form[key]).trim().length < 2) errors[key] = 'At least 2 characters.';
    }
    const address = String(form.address || '').trim();
    if (!address) errors.address = 'Address is required.';
    else if (address.length < 10) errors.address = 'At least 10 characters — include street and landmark.';
    const map = String(form.gmap_link || '').trim();
    if (!map) errors.gmap_link = 'Map link is required.';
    else if (!branchMapUrl(map)) errors.gmap_link = 'Enter a complete http:// or https:// link.';
    else if (map.length < 12) errors.gmap_link = 'Link looks incomplete.';
    const openedOn = String(form.opened_on || '').trim();
    if (openedOn && !isCalendarDate(openedOn)) errors.opened_on = 'Pick a real calendar date, or leave it empty.';
    return errors;
};
const values = (params, key) => [...new Set((params.get(key) || '').split(',').map((value) => value.trim()).filter(Boolean))].sort();
export const branchFilters = (params) => ({ q: params.get('q') || '', code: values(params, 'code'), location: values(params, 'location'), state: values(params, 'state') });
export const branchFilterParams = (params, filters, page = 1) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries({ q: filters.q.trim(), ...Object.fromEntries(['code', 'location', 'state'].map((key) => [key, [...filters[key]].sort().join(',')])) })) {
        if (value) next.set(key, value); else next.delete(key);
    }
    next.set('page', String(page)); return next;
};
export const branchLinkingNotice = (result) => {
    const lead = result && ('inserted' in result || 'updated' in result) ? 'Import finished.' : 'Changes saved.';
    const relink = result?.relink;
    const entries = Array.isArray(relink) ? relink : relink ? [relink] : null;
    const totals = entries?.map((item) => item?.total);
    const reported = totals && totals.every((total) => Number.isSafeInteger(total) && total >= 0);
    const count = reported ? totals.reduce((sum, total) => sum + total, 0) : null;
    return count === null
        ? `${lead} Linked record counts were not reported; completion across all data sources is unverified.`
        : `${lead} ${count.toLocaleString('en-IN')} linked records reported; completion across all data sources is unverified.`;
};
/* Session draft sanitizer for the showroom add/edit drawer, passed to
   useOrgDirectoryDraft (moved here from the page, as userModel.js does with
   sanitizeUserDirectoryDraft). The draft is owned by useOwnedDraft: an
   Infinity-gcTime observer keeps it for the whole session instead of the
   cache's 5-minute collection. Only the form fields and the edited record's
   own whitelisted columns are stored; any other key is dropped. */
export const BRANCH_DRAFT_ROW_FIELDS = ['id', 'code', 'name', 'location', 'city', 'state', 'address', 'gmap_link', 'is_active', 'sells', 'opened_on', 'created_at', 'updated_at'];
export const branchDraftRow = (row) => row && typeof row === 'object'
    ? Object.fromEntries(BRANCH_DRAFT_ROW_FIELDS.filter((key) => row[key] !== undefined).map((key) => [key, row[key]])) : null;
export const branchDraftForm = (value) => Object.fromEntries(Object.entries(branchForm()).map(([key, fallback]) => [key, typeof value?.[key] === 'string' ? value[key] : fallback]));
export const emptyBranchDraft = () => ({ drawer: { open: false, editing: null }, form: branchForm(), baseline: branchForm(), dirty: false });
export const sanitizeBranchDraft = (state) => {
    const drawer = { open: Boolean(state?.drawer?.open), editing: branchDraftRow(state?.drawer?.editing) };
    const form = branchDraftForm(state?.form);
    const baseline = branchDraftForm(state?.baseline);
    return { drawer, form, baseline, dirty: drawer.open && branchFingerprint(form) !== branchFingerprint(baseline) };
};
