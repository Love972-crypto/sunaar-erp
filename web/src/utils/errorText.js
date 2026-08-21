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

/* Last-resort copy per status, used only when the response carries no JSON
 * message of its own — an nginx error page, a rate-limit reply, a blob
 * response (CSV export) that failed, etc. Without these the user saw axios's
 * own "Request failed with status code 429", which reads like a mystery
 * code rather than something they can act on. */
const STATUS_FALLBACKS = {
    400: 'That request was not valid. Check the fields and try again.',
    401: 'Your session has ended. Please sign in again.',
    403: 'You do not have permission to do that.',
    404: 'That record could not be found.',
    409: 'That change conflicts with an existing record. Refresh and try again.',
    413: 'That upload is too large. Try fewer or smaller files.',
    422: 'Some fields need fixing before this can be saved.',
    429: 'Too many attempts. Please wait a few minutes and try again.',
    500: 'Something went wrong on our side. Please try again.',
    502: 'The server is not reachable right now. Please try again in a moment.',
    503: 'The service is temporarily unavailable. Please try again in a moment.',
    504: 'The server took too long to respond. Please try again.',
};

/* axios fills err.message with these when the body has nothing useful.
 * They must never reach a user. */
const isAxiosBoilerplate = (msg) =>
    !msg
    || /^Request failed with status code \d+$/i.test(msg)
    || /^Network Error$/i.test(msg)
    || /^timeout of \d+ms exceeded$/i.test(msg);

export const getApiErrorMessage = (err, fallback = 'Something went wrong.') => {
    const res  = err?.response;
    const data = res?.data;

    /* A non-JSON body (rate limiter, proxy error page) arrives as a string —
     * axios leaves it as-is when JSON.parse fails. Use it when it looks like
     * a sentence, not when it's an HTML document. */
    if (typeof data === 'string') {
        const text = data.trim();
        if (text && text.length <= 300 && !text.startsWith('<')) {
            return cleanUiText(text, fallback);
        }
    } else if (data && typeof data === 'object') {
        const message = data.message || data.detail;
        if (message) return cleanUiText(message, fallback);
    }

    if (res?.status && STATUS_FALLBACKS[res.status]) {
        return cleanUiText(STATUS_FALLBACKS[res.status], fallback);
    }

    /* No response at all — offline, DNS failure, or a request that timed out
     * before the server answered. */
    if (!res) {
        if (err?.code === 'ECONNABORTED') {
            return 'That took too long to respond. Please try again.';
        }
        if (err?.code === 'ERR_NETWORK' || /^Network Error$/i.test(err?.message || '')) {
            return 'No connection to the server. Check your internet and try again.';
        }
    }

    return cleanUiText(isAxiosBoilerplate(err?.message) ? fallback : err.message, fallback);
};
