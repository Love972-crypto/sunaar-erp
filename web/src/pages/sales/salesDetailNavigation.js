import { normalizeShowrooms, writeReportingFilters } from '../../utils/salesReporting.js';

const labels = {'gold-plain':'Gold Plain',diamond:'Diamond',pjws:'PJWS',other:'Other Sales'};
const categoryCode = value => typeof value === 'string' && Object.hasOwn(labels,value.trim().toLowerCase()) ? value.trim().toLowerCase() : null;
export function salesDetailCategory(params) {
    const raw = params.get('cat');
    const cat = categoryCode(raw);
    return {cat:cat || raw || null,label:cat?labels[cat]:'All categories',
        error:raw && !cat?'This sales category is unavailable. Return to sales to choose a category.':null};
}

export function showroomDetailLink(code, filters) {
    const params = writeReportingFilters(new URLSearchParams(), { ...filters, branchCodes: [code] });
    params.set('originBranches', normalizeShowrooms(filters.branchCodes).join(','));
    const cat=categoryCode(filters.cat);
    if(cat){params.set('cat',cat);params.set('originCategory',cat);}
    return `/sales/branch/${encodeURIComponent(code)}?${params}`;
}

export function salesDetailBackLink(params, filters) {
    const branchCodes = params.has('originBranches') ? normalizeShowrooms(params.get('originBranches')) : filters.branchCodes;
    const cat=categoryCode(params.get('originCategory')) || categoryCode(params.get('cat')) || categoryCode(filters.cat);
    return `/sales/${cat || 'dashboard'}?${writeReportingFilters(new URLSearchParams(), { ...filters, branchCodes })}`;
}

export function showroomRsoLink(row, code, params, filters) {
    const identity = row.emp_code != null ? `${row.name}-${row.emp_code}` : row.name;
    const next = writeReportingFilters(new URLSearchParams(), { ...filters, branchCodes: [code] });
    next.set('originBranches', params.has('originBranches') ? params.get('originBranches') : code);
    const cat=categoryCode(params.get('cat')) || categoryCode(filters.cat);
    if(cat){next.set('cat',cat);next.set('originCategory',categoryCode(params.get('originCategory')) || cat);}
    return `/sales/rso/${encodeURIComponent(identity)}?${next}`;
}
