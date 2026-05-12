const FIELD_LABELS = {
    emp_code: 'Employee Code',
    full_name: 'Name',
    email_id: 'Email',
    branch_id: 'Branch',
    branch_ids: 'Branches',
    branch_code: 'Branch Code',
    main_category: 'Main Category',
    category_name: 'Category Name',
    gmap_link: 'Google Map Link',
    is_active: 'Status',
    account_type: 'Account Type',
    new_password: 'New Password',
    reset_token: 'Reset Token',
    tag_id: 'Tag ID',
    item_code: 'Item Code',
    vendor_tagno: 'Vendor Tag Number',
    min_weight: 'Minimum Weight',
    max_weight: 'Maximum Weight',
    norm_pcs: 'Norm Pieces',
};

const titleFromSnake = (value) =>
    value
        .split('_')
        .map((part) => part ? `${part[0].toUpperCase()}${part.slice(1)}` : '')
        .join(' ');

export const cleanUiText = (value, fallback = 'Something went wrong.') => {
    const raw = String(value || fallback);

    return raw
        .replace(/\b([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\b/g, (match) => FIELD_LABELS[match] || titleFromSnake(match))
        .replace(/\bPostgreSQL\b/gi, 'data service')
        .replace(/\bJewelDB\b/gi, 'business data')
        .replace(/\bbackend\b/gi, 'system')
        .replace(/\bstored procedures?\b/gi, 'report jobs')
        .replace(/\bforeign key\b/gi, 'linked record')
        .replace(/\bconstraint\b/gi, 'validation rule')
        .replace(/\bDB\b/g, 'data')
        .replace(/\s+/g, ' ')
        .trim();
};

export const getApiErrorMessage = (err, fallback = 'Something went wrong.') => {
    const data = err?.response?.data || {};
    return cleanUiText(data.message || data.detail || err?.message, fallback);
};
