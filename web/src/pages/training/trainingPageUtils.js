const firstValue = (source, keys, fallback = '') => {
    for (const key of keys) {
        if (source?.[key] !== undefined && source?.[key] !== null) return source[key];
    }
    return fallback;
};

export const normalizeResource = (resource = {}) => ({
    ...resource,
    id: firstValue(resource, ['id', 'resourceId', 'resource_id']),
    title: firstValue(resource, ['title', 'name', 'sourceName', 'source_name', 'fileName', 'file_name'], 'Untitled resource'),
    topic: firstValue(resource, ['topic'], 'General'),
    description: firstValue(resource, ['description'], ''),
    type: firstValue(resource, ['type', 'resourceType', 'resource_type'], 'document'),
    status: firstValue(resource, ['status'], 'draft'),
    mimeType: firstValue(resource, ['mimeType', 'mime_type', 'driveMimeType', 'drive_mime_type'], ''),
    fileName: firstValue(resource, ['fileName', 'file_name', 'sourceName', 'source_name', 'name'], ''),
    durationSeconds: Number(firstValue(resource, ['durationSeconds', 'duration_seconds'], 0)) || 0,
    createdAt: firstValue(resource, ['createdAt', 'created_at'], ''),
    updatedAt: firstValue(resource, ['updatedAt', 'updated_at'], ''),
});

export const normalizeSession = (session = {}) => ({
    ...session,
    id: firstValue(session, ['id', 'sessionId', 'session_id']),
    userName: firstValue(session, ['userName', 'user_name', 'viewerName', 'viewer_name'], 'Unknown user'),
    employeeCode: firstValue(session, ['employeeCode', 'employee_code'], '-'),
    role: firstValue(session, ['role', 'roleSnapshot', 'role_snapshot'], '-'),
    branchIds: firstValue(session, ['branchIds', 'branch_ids', 'branchSnapshots', 'branch_snapshots'], []),
    branches: firstValue(session, ['branches', 'userBranches', 'user_branches'], []),
    resourceTitle: firstValue(session, ['resourceTitle', 'resource_title', 'title'], 'Untitled resource'),
    resourceType: firstValue(session, ['resourceType', 'resource_type', 'type'], 'document'),
    startedAt: firstValue(session, ['startedAt', 'started_at'], ''),
    endedAt: firstValue(session, ['endedAt', 'ended_at'], ''),
    activeSeconds: Number(firstValue(session, ['activeSeconds', 'active_seconds'], 0)) || 0,
    elapsedSeconds: Number(firstValue(session, ['elapsedSeconds', 'elapsed_seconds'], 0)) || 0,
    lastPositionSeconds: Number(firstValue(session, ['lastPositionSeconds', 'last_position_seconds'], 0)) || 0,
    endReason: firstValue(session, ['endReason', 'end_reason'], 'active'),
});

export const typeLabel = (type) => ({
    video: 'Video',
    pdf: 'PDF',
    document: 'Document',
}[type] || 'Document');

export const statusLabel = (status) => ({
    draft: 'Draft',
    published: 'Published',
    archived: 'Archived',
}[status] || status || 'Draft');

/* Missing and zero are different: an absent metric must read "No data", while
   a real 0 is a measurement we made (STATE_PATTERNS: missing is not zero). */
const isAbsent = (value) => value === null || value === undefined || value === ''
    || !Number.isFinite(Number(value));

export const formatDuration = (seconds) => {
    if (isAbsent(seconds)) return 'No data';
    const value = Math.max(0, Math.round(Number(seconds)));
    if (value < 60) return `${value} sec`;
    const hours = Math.floor(value / 3600);
    const minutes = Math.floor((value % 3600) / 60);
    const remainder = value % 60;
    if (hours) return `${hours} hr ${minutes} min`;
    return remainder ? `${minutes} min ${remainder} sec` : `${minutes} min`;
};

export const formatDateTime = (value) => {
    if (!value) return '-';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '-';
    return new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
    }).format(date);
};

export const formatCount = (value) => (isAbsent(value)
    ? 'No data'
    : new Intl.NumberFormat('en-IN').format(Number(value)));

export const friendlyError = (error, fallback = 'Something went wrong. Try again.', { context } = {}) => {
    const status = error?.response?.status;
    const code = error?.response?.data?.code;
    if (status === 401) return 'Your session expired. Sign in again.';
    if (status === 403) return 'You do not have access to this resource.';
    if (status === 404) return 'We could not find this resource. It may have been archived.';
    if (status === 413) return 'This Google document is too large to export as a PDF.';
    if (context === 'viewer' && [
        'DRIVE_ACCESS_DENIED',
        'DRIVE_FILE_NOT_FOUND',
        'DRIVE_TIMEOUT',
    ].includes(code)) {
        return 'This training file is unavailable. Ask an administrator to check its Drive sharing.';
    }
    const message = error?.response?.data?.message || error?.response?.data?.error;
    return typeof message === 'string' && message.length <= 180 ? message : fallback;
};

export const isoToday = () => {
    const parts = new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).formatToParts(new Date());
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
};

export const thisMonthRange = () => {
    const today = isoToday();
    return { from: `${today.slice(0, 7)}-01`, to: today };
};

export const branchText = (branchIds, branches = []) => {
    if (Array.isArray(branches) && branches.length) {
        return branches.map((branch) => {
            if (!branch || typeof branch !== 'object') return String(branch);
            const name = branch.name || branch.location || branch.code || branch.id;
            return branch.code && String(name) !== String(branch.code) ? `${name} (${branch.code})` : String(name);
        }).join(', ');
    }
    if (Array.isArray(branchIds)) return branchIds.length ? branchIds.join(', ') : '-';
    if (branchIds && typeof branchIds === 'object') return Object.values(branchIds).join(', ') || '-';
    return branchIds || '-';
};
