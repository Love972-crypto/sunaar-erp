import { readReportingFilters, writeReportingFilters } from '../../utils/salesReporting.js';

export const AUDIT_STATUSES = [
    { value: 'all', label: 'All audit items' }, { value: 'active', label: 'Changed · unreviewed' },
    { value: 'resolved', label: 'Returned to first value' }, { value: 'reviewed', label: 'Reviewed' },
    { value: 'unresolved', label: 'Historical identity unresolved' },
];
export const auditStatusLabel = key => AUDIT_STATUSES.find(status => status.value === key)?.label || 'Status unavailable';
export const auditBranchLabel = item => ({ inactive: 'Inactive showroom', historical_missing: 'Historical showroom unavailable',
    unmapped: 'Showroom mapping unavailable', unresolved: 'Historical showroom unresolved', registered: 'Registered · trading date not set',
    active: 'Active showroom' }[item.branch_state] || 'Showroom status unavailable');
export const auditItemLabel = item => `${item.invno || 'Invoice unavailable'} · ${item.tagid || 'Tag unavailable'}${item.source_qty != null ? ` · qty ${item.source_qty}` : ''}`;
export const auditFilters = (params, today) => ({ ...readReportingFilters(params, today), q: params.get('q') || '',
    status: AUDIT_STATUSES.some(status => status.value === params.get('status')) ? params.get('status') : 'all' });
export const writeAuditFilters = (params, filters) => {
    const next = writeReportingFilters(params, filters);
    const q = filters.q?.trim() || '';
    if (q) next.set('q', q); else next.delete('q');
    if (filters.status && filters.status !== 'all') next.set('status', filters.status); else next.delete('status');
    next.delete('page');
    return next;
};

export const validateAuditReport = report => {
    if (report?.metadata?.schemaVersion !== 2 || !Array.isArray(report.rows)
        || !Number.isSafeInteger(report.total) || report.total < 0 || report.rows.length > report.total
        || report.rows.some(row => typeof row.group_id !== 'string' || !row.group_id)
        || new Set(report.rows.map(row => row.group_id)).size !== report.rows.length)
        throw new Error('Audit identity data is unavailable. Refresh after the application update.');
    return report;
};
export const auditReviewBody = (item, note) => ({ group_id: item.group_id,
    expected_change_id: item.latest_change_id, expected_review_id: item.latest_review_id || null, note: note.trim() || null });
export const auditReviewSaveError = (error) => {
    const status = error?.response?.status;
    if (status === 409) return { conflict: true, error: 'This audit item changed. Refresh its history before reviewing it.' };
    if (status === 423) return { conflict: false, error: 'Sales data is refreshing. Try again in a moment.' };
    return { conflict: true, error: 'Review outcome is unconfirmed. Refresh this item before trying again.' };
};
export const validateAuditReview = (response, item, action) => {
    if (typeof response?.id !== 'string' || !/^[1-9]\d*$/.test(response.id)
        || response.action !== action || response.group_id !== item.group_id
        || response.source_row_id !== item.source_row_id || response.through_change_id !== item.latest_change_id)
        throw new Error('Review outcome is unconfirmed. Refresh this item before trying again.');
    return response;
};
export const auditExportRows = (report, filters) => {
    validateAuditReport(report);
    if (report.complete !== true || report.rows.length !== report.total || report.selection?.valid !== true)
        throw new Error('The complete audit export could not be verified. Try again.');
    return report.rows.map(row => ({ ...row, selected_from: filters.from, selected_to: filters.to,
        selected_showrooms: filters.branchCodes.length ? filters.branchCodes.join(', ') : 'All historical showrooms',
        selected_status: filters.status, selected_search: filters.q, date_basis: 'Source sale date',
        showroom_basis: 'Any captured showroom in the full source history',
    }));
};
/* SEC-19 (U141): identifiers (audit item, source row, bill, invoice, tag,
   showroom codes, RSO fields and change/review ids) are text columns, so a
   spreadsheet keeps 0012 as 0012. */
const AUDIT_TEXT_COLUMNS = new Set(['group_id', 'source_row_id', 'unique_bill_id', 'invno', 'tagid', 'source_code', 'branch_code',
    'first_old_rso', 'last_new_rso', 'latest_change_id', 'latest_review_id', 'through_change_id']);
export const AUDIT_EXPORT_COLUMNS = [
    ['selected_from','Selected from'],['selected_to','Selected to'],['selected_showrooms','Selected showrooms'],
    ['selected_status','Selected status'],['selected_search','Selected search'],['date_basis','Date basis'],['showroom_basis','Showroom basis'],
    ['group_id','Audit item identity'],['item_kind','Item kind'],['identity_state','Identity state'],['source_row_id','Exact source identity'],
    ['unique_bill_id','Canonical showroom/FY/invoice identity'],['sale_date','Sale date'],['invno','Source invoice'],['tagid','Tag'],
    ['source_code','Source showroom code'],['source_qty','Signed source quantity'],['branch_code','Captured showroom code'],['branch_name','Captured showroom name'],['branch_state','Current showroom state'],
    ['first_old_rso','First observed RSO field'],['last_new_rso','Latest observed RSO field'],['flips','Captured changes'],['net_status','Review status'],
    ['first_detected','First detected timestamp'],['last_detected','Last detected timestamp'],['latest_change_id','Latest change ID'],
    ['latest_review_id','Latest review event ID'],['through_change_id','Review through change ID'],['review_action','Latest review action'],
    ['review_expired','Later change after review'],['reviewer_name','Reviewer'],['reviewed_at','Review timestamp'],['review_note','Review note'],
].map(([key,label])=>(AUDIT_TEXT_COLUMNS.has(key) ? {key,label,text:true} : {key,label}));

/** The SEC-19 preamble of the audit CSV: report, scope, every filter
 *  (unfiltered ones named), date basis and coverage. toReportCsv adds the
 *  row count. */
export const auditExportMeta = filters => ({
    report: 'RSO attribution audit',
    scope: 'Admin view · any captured showroom in the full source history',
    filters: [
        ['From', filters.from], ['To', filters.to],
        ['Showrooms', filters.branchCodes?.length ? filters.branchCodes.join(', ') : 'All historical showrooms'],
        ['Status', auditStatusLabel(filters.status)],
        ['Search', String(filters.q || '').trim() || 'None'],
    ],
    dateBasis: 'Source sale date (IST), end day inclusive',
    coverage: 'Every audit item the server export returned for these filters, verified complete before download',
});

export const auditDraftKey = actor => ['sales','audit-review-draft',actor];
export const emptyAuditDraft = () => ({ form:null,operation:'',submitted:null,dirty:false });
export const sanitizeAuditDraft = state => {
    const operation=['review','refresh'].includes(state.operation)?state.operation:'';
    const original=state.form;
    const item=original?.item ? Object.fromEntries(['group_id','source_row_id','identity_state','item_kind','sale_date','invno','tagid',
        'source_code','source_qty','branch_code','branch_name','branch_state','unique_bill_id','first_old_rso','last_new_rso',
        'latest_change_id','latest_review_id','net_status'].map(key=>[key,original.item[key]])) : null;
    const form=item ? { item,action:original.action==='revoke'?'revoke':'review',note:String(original.note||'').slice(0,1000),
        error:typeof original.error==='string'?original.error:'',conflict:Boolean(original.conflict),busy:Boolean(operation) } : null;
    return {form,operation,submitted:null,dirty:Boolean(form?.note)};
};
