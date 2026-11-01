import { api } from './client.js';

const buildQS = (params = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
        if (v !== null && v !== undefined && v !== '') q.set(k, v);
    }
    const s = q.toString();
    return s ? `?${s}` : '';
};

/* Showroom codes as the server normalizes them (trimmed, upper-case, unique,
   sorted) so equivalent selections share one query and one server cache key. */
const showroomCodesParam = (codes) => {
    const list = (Array.isArray(codes) ? codes : String(codes ?? '').split(','))
        .map((code) => String(code).trim().toUpperCase()).filter(Boolean);
    return list.length ? [...new Set(list)].sort().join(',') : undefined;
};

const paginated = (path,{ from, to, cat, page, perPage, q, sortBy, withMix, withBranch, branchCode, branchCodes } = {}) =>
    api.get(`${path}${buildQS({ from, to, cat, page, perPage, q, sortBy, withMix, withBranch, branchCode, branchCodes })}`,
            { timeout: 60_000 }).then((r) => r.data);

export const salesApi = {
    /* Admin / sync */
    status:       ()                  => api.get('/sales/status').then(r => r.data),
    syncHealth:   ({from,to}={})      => api.get(`/sales/sync-health${buildQS({from,to})}`, {timeout:60_000}).then(r=>r.data),
    syncMonth:    (month)             => api.post('/sales/sync-month',   { month }).then(r => r.data),
    syncCurrent:  ()                  => api.post('/sales/sync-current', {}).then(r => r.data),
    backfill:     (body)              => api.post('/sales/backfill', body).then(r => r.data),

    /* Analytics */
    /* branchCode scopes the WHOLE payload to one showroom — KPIs, category
       mix, RSOs and both trend series. `branches[]` deliberately stays the
       full roster so it can drive the showroom picker while one is picked. */
    overview:     ({ from, to, branchCode, branchCodes } = {}) =>
        api.get(`/sales/insights${buildQS({ from, to, branchCode, branchCodes })}`,
                { timeout: 60_000 }).then(r => r.data),
    category:     (cat, { from, to, branchCode, branchCodes } = {}) =>
        api.get(`/sales/insights/${encodeURIComponent(cat)}${buildQS({ from, to, branchCode, branchCodes })}`,
                { timeout: 60_000 }).then(r => r.data),

    /* CEO pulse — MTD vs LM-MTD vs LY-MTD by default.
     * Pass from + to to compare a custom range vs same range last month
     * and last year (instead of MTD). */
    pulse:        ({ asOf, from, to, cat, branchCode, branchCodes } = {}) =>
        api.get(`/sales/pulse${buildQS({ asOf, from, to, cat, branchCode, branchCodes })}`, { timeout: 60_000 }).then(r => r.data),

    /* Kitty gross new / new accounts / JewelDB collection for a range, with the
       stored month or period window that answers it (never split by day). */
    kittyWindow:  ({ from, to, branchCodes } = {}) =>
        api.get(`/sales/kitty-window${buildQS({ from, to, branchCodes })}`, { timeout: 60_000 }).then(r => r.data),

    /* Single-day snapshot (yesterday / today live) */
    day:          ({ date, cat, branchCode, branchCodes } = {}) =>
        api.get(`/sales/day${buildQS({ date, cat, branchCode, branchCodes })}`, { timeout: 60_000 }).then(r => r.data),

    /* Authorized active showrooms for a picker, plus whether the chosen
     * branchCodes are valid for this account — no sales scan. Response:
     * { roster: [{ id, code, name, active_since, selected }], selection: { branchCodes, valid } }. */
    reportingRoster: ({ branchCodes } = {}) =>
        api.get(`/sales/reporting-roster${buildQS({ branchCodes: showroomCodesParam(branchCodes) })}`).then(r => r.data),

    /* Branch × 13-month grid + main-cat mix */
    branchesTrend: ({ from, to, cat, branchCode, branchCodes } = {}) =>
        api.get(`/sales/branches-trend${buildQS({ from, to, cat, branchCode, branchCodes })}`,
                { timeout: 90_000 }).then(r => r.data),

    /* The Main Dashboard's founder figures on their OWN call (owner batch 10,
     * OB-21): old gold received from the payments GEP mode and Customer ID
     * conversion, admin and above. It used to ride on branchesTrend, so a slow
     * founder read held up the 13-month trend; now each loads on its own. */
    founderInsights: ({ from, to, branchCode, branchCodes } = {}) =>
        api.get(`/sales/founder-insights${buildQS({ from, to, branchCode, branchCodes })}`,
                { timeout: 90_000 }).then(r => r.data),

    /* RSO detail — totals, 13-month trend with cat mix, branches, sub-cats */
    rsoDetail: (name, { from, to, branchCode, branchCodes, cat } = {}) =>
        api.get(`/sales/rso/${encodeURIComponent(name)}${buildQS({ from, to, branchCode, branchCodes, cat })}`,
                { timeout: 60_000 }).then(r => r.data),

    /* Branch detail — totals, 13-month trend with cat mix, top RSOs, sub-cats */
    branchDetail: (code, { from, to, cat } = {}) =>
        api.get(`/sales/branch/${encodeURIComponent(code)}${buildQS({ from, to, cat })}`,
                { timeout: 60_000 }).then(r => r.data),

    /* Showroom BILLS section (owner batch 10): one row per real sale bill
     * (OQ-14), filtered, sorted and paginated on the server, fixed 15 rows.
     * `all: true` is the EXPORT read - the same route and the same guard, so
     * export rights equal view rights - and returns up to the service's
     * export cap with `truncated` set when the list was cut. */
    branchBills: (code, { from, to, cat, bucket, q, sortBy, page, all } = {}) =>
        api.get(`/sales/branch/${encodeURIComponent(code)}/bills${buildQS({
            from, to, cat, bucket, q, sortBy, page, all: all ? 1 : undefined,
        })}`, { timeout: 60_000 }).then(r => r.data),

    /* New vs existing customer business (owner batch 11, OB-22): the buckets
     * for a window, the company totals and one paginated grain (showroom or
     * RSO). `all: true` is the EXPORT read - the same route and guard, so
     * export rights equal view rights. */
    newVsExisting: ({ from, to, branchCodes, branchIds, basis, groupBy, q, sortBy, page, all } = {}) =>
        api.get(`/sales/new-vs-existing${buildQS({
            from, to, branchCodes: showroomCodesParam(branchCodes),
            /* The Customer MIS names showrooms by id; the Sales Dashboard by code. */
            branchIds: Array.isArray(branchIds) ? branchIds.join(',') || undefined : branchIds || undefined,
            basis, groupBy, q, sortBy, page, all: all ? 1 : undefined,
        })}`, { timeout: 90_000 }).then(r => r.data),

    /* Paginated lists */
    rsos:         (args = {}) => paginated('/sales/rsos',         args),
    branches:     (args = {}) => paginated('/sales/branches',     args),
    products:     (args = {}) => paginated('/sales/products',     args),
    vendors:      (args = {}) => paginated('/sales/vendors',      args),
    transactions: (args = {}) => paginated('/sales/transactions', args),

    /* Vendor Turn — sir's sell-through ÷ months rotation analysis.
     * Lifetime metrics + window-narrowed revenue (from/to apply only to
     * the *value_window* column, not the turn formula itself).
     * verdicts: array of 'green'|'amber'|'red' to filter, joined as CSV.
     * mainCategories: array of canonical slugs to scope the rotation
     *   analysis to specific main categories. Empty / all-4 = no filter.
     * basis: 'pieces' (default) | 'weight'. Weight reads Net Weight for
     *   Gold Plain / PJWS and Carat for Diamond. It needs exactly ONE
     *   weight-capable category in scope (grams and carats cannot be
     *   summed), so the response echoes weightAvailable / weightUnit /
     *   weightNote — always branch on those rather than on the request. */
    vendorTurn:   ({ from, to, page, perPage, q, sortBy, minPieces, verdicts, mainCategories, basis } = {}) =>
        api.get(`/sales/vendor-turn${buildQS({
                    from, to, page, perPage, q, sortBy, minPieces, basis,
                    verdicts: Array.isArray(verdicts) && verdicts.length > 0
                              ? verdicts.join(',') : undefined,
                    mainCategories: Array.isArray(mainCategories) && mainCategories.length > 0
                              ? mainCategories.join(',') : undefined,
                })}`,
                { timeout: 90_000 }).then(r => r.data),

    /* Per-vendor category breakdown — 4 categories, each with its own
     * full Vendor Turn row (or null if the vendor has no activity in
     * that category). Used by the in-card nested expansion. */
    vendorTurnBreakdown: ({ vendor, from, to } = {}) =>
        api.get(`/sales/vendor-turn/breakdown${buildQS({ vendor, from, to })}`,
                { timeout: 60_000 }).then((r) => r.data),

    /* Multi-sheet XLSX download — Overall + Diamond + Gold-plain + PJWS +
     * Others. Returns a Blob; caller is responsible for triggering the
     * browser download (Blob URL + anchor click). */
    vendorTurnExportXlsx: ({ from, to, q, sortBy, minPieces, verdicts, mainCategories, basis } = {}) =>
        api.get(`/sales/vendor-turn/export.xlsx${buildQS({
                    from, to, q, sortBy, minPieces, basis,
                    verdicts: Array.isArray(verdicts) && verdicts.length > 0
                              ? verdicts.join(',') : undefined,
                    mainCategories: Array.isArray(mainCategories) && mainCategories.length > 0
                              ? mainCategories.join(',') : undefined,
                })}`,
                { responseType: 'blob', timeout: 120_000 }).then(r => r.data),

    /* Showrooms-by-range — paginated branch list with totals for any date
     * window. Used by the Sales Overview showroom grid. */
    showroomsByRange: ({ from, to, page, perPage, q, sortBy, branchCode, branchCodes } = {}) =>
        api.get(`/sales/showrooms-range${buildQS({ from, to, page, perPage, q, sortBy, branchCode, branchCodes })}`,
                { timeout: 60_000 }).then(r => r.data),

    /* XLSX export for the showrooms-by-range grid — returns a Blob. */
    showroomsByRangeExportXlsx: ({ from, to, q, sortBy, branchCode, branchCodes } = {}) =>
        api.get(`/sales/showrooms-range/export.xlsx${buildQS({ from, to, q, sortBy, branchCode, branchCodes })}`,
                { responseType: 'blob', timeout: 120_000 }).then(r => r.data),

    rsoAudit: ({ from, to, branchCodes, page, perPage, q, group_id, sale_date, invno, tagid } = {}) =>
        api.get(`/sales/rso-audit${buildQS({ from, to, branchCodes, page, perPage, q, group_id, sale_date, invno, tagid })}`,
                { timeout: 60_000 }).then(r => r.data),

    /* Net-status summary: one row per (sale_date, invno, tagid).
     * status ∈ { active | resolved | reviewed | all }. */
    rsoAuditSummary: ({ from, to, branchCodes, page, perPage, q, status } = {}) =>
        api.get(`/sales/rso-audit/summary${buildQS({ from, to, branchCodes, page, perPage, q, status })}`,
                { timeout: 60_000 }).then(r => r.data),

    /* Admin: mark / unmark a change group as reviewed. */
    rsoAuditExport: ({ from, to, branchCodes, q, status } = {}) =>
        api.get(`/sales/rso-audit/export${buildQS({ from, to, branchCodes, q, status })}`, { timeout: 120_000 }).then(r => r.data),

    rsoAuditMarkReviewed: (body) =>
        api.post('/sales/rso-audit/review', body, { timeout: 20_000 }).then(r => r.data),
    rsoAuditUnmarkReviewed: (body) =>
        api.delete('/sales/rso-audit/review', { data: body, timeout: 20_000 }).then(r => r.data),

    /* What Is Sold — next-day Diamond / PJWS replenishment queue. A row is one
     * design: the pieces of one showroom, recipient and vendor tag id
     * (owner, 18-Oct-2026); row.pieceKeys names every piece, its own first. */
    whatIsSold: ({ from, to, category, branch, vendor, status, q, page, perPage, sortBy } = {}) =>
        api.get(`/sales/what-is-sold${buildQS({
                    from, to, category, branch, vendor, status, q, page, perPage, sortBy,
                })}`,
                { timeout: 90_000 }).then((r) => r.data),

    /* Every ready design (one row per vendor tag id) of the list's filters, on
     * all pages, in the list's order: { rows, total, truncated, limit }. status
     * and page do not apply; rows past the limit are dropped and truncated is set.
     * portalVendorId (optional) keeps one portal vendor's designs, before the limit. */
    whatIsSoldReadyRows: ({ from, to, category, branch, vendor, q, sortBy, portalVendorId } = {}) =>
        api.get(`/sales/what-is-sold/ready-rows${buildQS({
                    from, to, category, branch, vendor, q, sortBy, portalVendorId,
                })}`,
                { timeout: 90_000 }).then((r) => r.data),

    whatIsSoldAction: (body) =>
        api.post('/sales/what-is-sold/actions', body).then((r) => r.data),

    /* Dry run of a send: the server checks norm capacity and always rolls back. */
    whatIsSoldCapacityPreview: (body) =>
        api.post('/sales/what-is-sold/capacity-preview', body).then((r) => r.data),

    whatIsSoldVendorMapping: (body) =>
        api.post('/sales/what-is-sold/vendor-mapping', body).then((r) => r.data),

    whatIsSoldSendToVendor: (body, requestKey) =>
        api.post('/sales/what-is-sold/send-to-vendor', body, {
            timeout: 120_000, headers: { 'Idempotency-Key': requestKey },
        }).then((r) => r.data),

    whatIsSoldHistory: ({ saleDate, branchCode, invoiceNo, tagId } = {}) =>
        api.get(`/sales/what-is-sold/actions/history${buildQS({
                    saleDate, branchCode, invoiceNo, tagId,
                })}`).then((r) => r.data),

    /* Photos of one sold piece (owner request 4-Oct-2026, at most 5). The
     * piece is named by its sale key, like the history read. Every call
     * answers { photos: [{ id, url, ... }], limit, remaining }; each url is a
     * short-lived signed link a plain <img> can load. */
    whatIsSoldPhotos: ({ saleDate, branchCode, invoiceNo, tagId } = {}) =>
        api.get(`/sales/what-is-sold/photos${buildQS({
                    saleDate, branchCode, invoiceNo, tagId,
                })}`).then((r) => r.data),

    /* Multipart: the piece fields, then one `photos` part per file.
     * onUploadProgress receives axios progress events. */
    whatIsSoldAddPhotos: ({ saleDate, branchCode, invoiceNo, tagId } = {}, files = [], { onUploadProgress } = {}) => {
        const form = new FormData();
        form.append('saleDate', saleDate ?? '');
        form.append('branchCode', branchCode ?? '');
        form.append('invoiceNo', invoiceNo ?? '');
        form.append('tagId', tagId ?? '');
        for (const file of files) form.append('photos', file);
        return api.post('/sales/what-is-sold/photos', form, { timeout: 120_000, onUploadProgress })
            .then((r) => r.data);
    },

    whatIsSoldRemovePhoto: (photoId, { saleDate, branchCode, invoiceNo, tagId } = {}) =>
        api.delete(`/sales/what-is-sold/photos/${encodeURIComponent(photoId)}${buildQS({
                    saleDate, branchCode, invoiceNo, tagId,
                })}`).then((r) => r.data),

    whatIsSoldExportXlsx: ({ from, to, category, branch, vendor, status, q, sortBy } = {}) =>
        api.get(`/sales/what-is-sold/export.xlsx${buildQS({
                    from, to, category, branch, vendor, status, q, sortBy,
                })}`,
                { responseType: 'blob', timeout: 120_000 }).then((r) => r.data),
};
