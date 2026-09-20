import { trainingLibraryFilters, trainingLibraryPage } from './trainingLibraryModel.js';
import { normalizeResource } from './trainingPageUtils.js';

export const TRAINING_FORM_LIMITS = { driveLink: 1000, title: 180, topic: 100, description: 2000 };
export const trainingManagementActorKey = user => JSON.stringify([
    user?.account_type ?? '', String(user?.id ?? ''), user?.role ?? '',
    [...new Set((Array.isArray(user?.branch_ids) ? user.branch_ids : []).map(String))].sort(),
]);
export const trainingManageFilters = params => {
    const { q, type } = trainingLibraryFilters(params);
    return { q, type, status: ['draft', 'published', 'archived'].includes(params.get('status')) ? params.get('status') : '' };
};
export const trainingManageParams = (current, filters, page = 1) => {
    const next = new URLSearchParams(current);
    for (const key of ['q', 'type', 'status', 'page']) next.delete(key);
    for (const key of ['q', 'type', 'status']) if (filters[key]) next.set(key, filters[key]);
    if (trainingLibraryPage(page) > 1) next.set('page', String(page));
    return next;
};
export const trainingResourceForm = resource => ({
    driveLink: '', title: resource?.title ?? '', topic: resource?.topic ?? '',
    description: resource?.description ?? '', status: resource?.status ?? 'draft',
});
export const trainingFormFingerprint = form => JSON.stringify(Object.fromEntries(
    Object.entries(form).map(([key, value]) => [key, String(value ?? '').trim()]),
));
export const validateTrainingResourceForm = (form, { create = false, verified = false } = {}) => {
    const errors = {};
    const labels = { driveLink: 'Google Drive link', title: 'Resource title', topic: 'Topic', description: 'Description' };
    for (const [key, limit] of Object.entries(TRAINING_FORM_LIMITS)) {
        if (key === 'driveLink' && !create) continue;
        const value = String(form[key] ?? '').trim();
        if (!value && key !== 'description') errors[key] = `${labels[key]} is required`;
        else if (value.length > limit) errors[key] = `${labels[key]} must be ${limit} characters or fewer`;
    }
    if (create && !errors.driveLink && !verified) errors.driveLink = 'Verify the Drive link before creating the resource';
    if (!['draft', 'published'].includes(form.status)) errors.status = 'Choose Draft or Published';
    return errors;
};
export const trainingResourcePayload = (form, selected = null) => ({
    title: form.title.trim(), topic: form.topic.trim(), description: form.description.trim(), status: form.status,
    ...(selected ? { expectedRevision: selected.revision } : { driveUrl: form.driveLink.trim() }),
});
export const decodeManagedTrainingResource = (value, expectedId) => {
    const fail = () => { throw new Error('Resource details are incomplete. Refresh and try again.'); };
    if (!value || typeof value !== 'object' || Array.isArray(value)) return fail();
    // Validate the wire contract before UI defaults can turn a truncated write
    // acknowledgement into a complete-looking resource and clear its draft.
    const rawId = value.id ?? value.resourceId ?? value.resource_id;
    const rawType = value.type ?? value.resourceType ?? value.resource_type;
    if (!['number', 'string'].includes(typeof rawId) || (typeof rawId === 'number' && !Number.isSafeInteger(rawId))
        || !['video', 'pdf', 'document'].includes(rawType)
        || !['draft', 'published', 'archived'].includes(value.status)
        || typeof value.title !== 'string' || typeof value.topic !== 'string'
        || !Object.hasOwn(value, 'description') || (value.description != null && typeof value.description !== 'string')) return fail();
    const row = normalizeResource(value);
    if (!/^\d+$/.test(String(row.id)) || !/[1-9]/.test(String(row.id))
        || (expectedId != null && String(row.id) !== String(expectedId))
        || typeof row.revision !== 'string' || !/^\d+:\d{14}\.\d{6}$/.test(row.revision)
        || !['video', 'pdf', 'document'].includes(row.type)
        || !['draft', 'published', 'archived'].includes(row.status)) return fail();
    for (const key of ['title', 'topic', 'description', 'fileName', 'mimeType']) if (typeof row[key] !== 'string') return fail();
    if (!row.title.trim()) return fail();
    return row;
};
export const emptyTrainingManagementDraft = () => ({
    drawerMode: '', selected: null, form: trainingResourceForm(), initialForm: trainingResourceForm(),
    formErrors: {}, validatedFile: null, submitAttempted: false, formFailure: '',
    archiveTarget: null, archiveFailure: '', conflict: '', latestResource: null, operation: '',
});
