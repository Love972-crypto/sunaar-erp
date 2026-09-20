import { ADMIN_ROLE_OPTIONS, emptyUserDirectoryDraft, userForm, userDraftForm, userPayload, validateUserForm } from './userModel.js';
import { orgDate } from './orgReportModel.js';

export const adminForm = row => ({ ...userForm(row), role: row ? row.role || '' : 'admin', emp_code: '', branch_ids: [] });
export const emptyAdminDirectoryDraft = () => ({ ...emptyUserDirectoryDraft(), form: userDraftForm(adminForm()), baseline: userDraftForm(adminForm()) });
export const validateAdminForm = (form, context) => ({ ...validateUserForm(form, context),
    ...(!ADMIN_ROLE_OPTIONS.some(option => option.value === form.role) ? { role: 'Choose Admin or Super Admin.' } : {}) });
export const adminPayload = (form, current) => {
    const { full_name, email, role, is_active, password } = userPayload(form, current);
    return { full_name, email, role, ...(is_active !== undefined ? { is_active } : {}), ...(password ? { password } : {}) };
};
export const adminDate = value => { const formatted = orgDate(value, true); return formatted === '—' ? 'Not recorded' : `${formatted} IST`; };
const values = (params, key, allowed) => [...new Set((params.get(key) || '').split(',').filter(value => allowed.includes(value)))].sort();
export const adminFilters = params => ({ q: params.get('q') || '', role: values(params, 'role', ['admin', 'super_admin']), is_active: values(params, 'is_active', ['true', 'false']) });
export const adminFilterParams = (params, filters, page = 1) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries({ q: filters.q.trim(), role: [...filters.role].sort().join(','), is_active: [...filters.is_active].sort().join(',') })) {
        if (value) next.set(key, value); else next.delete(key);
    }
    next.set('page', String(page)); return next;
};
