export const STAFF_ROLE_OPTIONS = [{ value: 'other_staff', label: 'Other Staff' }, { value: 'floor_manager', label: 'Floor Manager (legacy)' }];
export const STAFF_STATUS_OPTIONS = [{ value: 'true', label: 'Active' }, { value: 'false', label: 'Inactive' }];
export const staffRole = (value) => STAFF_ROLE_OPTIONS.find((option) => option.value === value)?.label || value || 'Not recorded';
export const staffStatus = (value) => value === true ? 'Active' : value === false ? 'Inactive' : 'Not recorded';
export const staffBranch = (row) => row?.branch_code ? [row.branch_code, row.branch_name].filter(Boolean).join(' · ') : row?.branch_id ? `Showroom ${row.branch_id} · details unavailable` : 'Not assigned';
export const staffForm = (row) => ({
    emp_code: row?.emp_code || '', full_name: row?.full_name || '', staff_role: row ? row.staff_role || '' : 'other_staff',
    branch_id: row?.branch_id ? String(row.branch_id) : '', is_active: row ? (row.is_active === true ? 'true' : row.is_active === false ? 'false' : '') : 'true',
});
export const staffFingerprint = (form) => JSON.stringify(staffForm({ ...form, is_active: form.is_active === 'true' ? true : form.is_active === 'false' ? false : null }));
export const staffRecordFingerprint = (row) => JSON.stringify([staffFingerprint(staffForm(row)), row?.updated_at || null]);
export const staffPayload = (form) => ({
    emp_code: String(form.emp_code || '').trim().toUpperCase(), full_name: String(form.full_name || '').trim(), staff_role: form.staff_role, branch_id: Number(form.branch_id),
    ...(form.is_active === 'true' || form.is_active === 'false' ? { is_active: form.is_active === 'true' } : {}),
});
export const validateStaffForm = (form, { branches = [], rosterReady = false, currentBranchId = '' } = {}) => {
    const errors = {};
    if (!String(form.full_name || '').trim()) errors.full_name = 'Name is required.';
    if (!String(form.emp_code || '').trim()) errors.emp_code = 'Employee code is required.';
    if (!STAFF_ROLE_OPTIONS.some((option) => option.value === form.staff_role)) errors.staff_role = 'Choose the recorded staff role.';
    const branchId = Number(form.branch_id);
    if (!Number.isSafeInteger(branchId) || branchId <= 0) errors.branch_id = 'Showroom is required.';
    else if (String(currentBranchId) !== String(form.branch_id)) {
        if (!rosterReady) errors.branch_id = 'Refresh the showroom roster before assigning a showroom.';
        else if (!branches.some((branch) => String(branch.id) === String(form.branch_id))) errors.branch_id = 'Choose a showroom from the active roster.';
    }
    return errors;
};
const values = (params, key, allowed) => [...new Set((params.get(key) || '').split(',').filter((value) => allowed(value)))].sort();
export const staffFilters = (params) => ({
    q: params.get('q') || '', role: values(params, 'role', (value) => STAFF_ROLE_OPTIONS.some((option) => option.value === value)),
    is_active: values(params, 'is_active', (value) => ['true', 'false'].includes(value)),
    branch_id: values(params, 'branch_id', (value) => /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value))),
});
export const staffFilterParams = (params, filters, page = 1) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries({ q: filters.q.trim(), role: [...filters.role].sort().join(','), is_active: [...filters.is_active].sort().join(','), branch_id: [...filters.branch_id].sort().join(',') })) {
        if (value) next.set(key, value); else next.delete(key);
    }
    next.set('page', String(page)); return next;
};
/* Session draft sanitizer for the staff add/edit drawer, passed to
   useOrgDirectoryDraft (moved here from the page, as userModel.js does with
   sanitizeUserDirectoryDraft). The draft is owned by useOwnedDraft: an
   Infinity-gcTime observer keeps it for the whole session instead of the
   cache's 5-minute collection. Only the form fields and the edited record's
   own whitelisted columns are stored; any other key is dropped. */
export const STAFF_DRAFT_ROW_FIELDS = ['id', 'emp_code', 'full_name', 'staff_role', 'role_display', 'branch_id', 'branch_code', 'branch_name', 'is_active', 'created_at', 'updated_at'];
export const staffDraftRow = (row) => row && typeof row === 'object'
    ? Object.fromEntries(STAFF_DRAFT_ROW_FIELDS.filter((key) => row[key] !== undefined).map((key) => [key, row[key]])) : null;
export const staffDraftForm = (value) => Object.fromEntries(Object.entries(staffForm()).map(([key, fallback]) => [key, typeof value?.[key] === 'string' ? value[key] : fallback]));
export const emptyStaffDraft = () => ({ drawer: { open: false, editing: null }, form: staffForm(), baseline: staffForm(), dirty: false });
export const sanitizeStaffDraft = (state) => {
    const drawer = { open: Boolean(state?.drawer?.open), editing: staffDraftRow(state?.drawer?.editing) };
    const form = staffDraftForm(state?.form);
    const baseline = staffDraftForm(state?.baseline);
    return { drawer, form, baseline, dirty: drawer.open && staffFingerprint(form) !== staffFingerprint(baseline) };
};
