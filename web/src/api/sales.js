import { api } from './client.js';

const buildQS = (params = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
        if (v !== null && v !== undefined && v !== '') q.set(k, v);
    }
    const s = q.toString();
    return s ? `?${s}` : '';
};

const paginated = (path, { from, to, cat, page, perPage, q, sortBy, withMix, withBranch, branchCode } = {}) =>
    api.get(`${path}${buildQS({ from, to, cat, page, perPage, q, sortBy, withMix, withBranch, branchCode })}`,
            { timeout: 60_000 }).then((r) => r.data);

export const salesApi = {
    /* Admin / sync */
    status:       ()                  => api.get('/sales/status').then(r => r.data),
    syncMonth:    (month)             => api.post('/sales/sync-month',   { month }).then(r => r.data),
    syncCurrent:  ()                  => api.post('/sales/sync-current', {}).then(r => r.data),
    backfill:     (body)              => api.post('/sales/backfill', body).then(r => r.data),

    /* Analytics */
    overview:     ({ from, to } = {}) =>
        api.get(`/sales/insights${buildQS({ from, to })}`,
                { timeout: 60_000 }).then(r => r.data),
    category:     (cat, { from, to } = {}) =>
        api.get(`/sales/insights/${cat}${buildQS({ from, to })}`,
                { timeout: 60_000 }).then(r => r.data),

    /* CEO pulse — MTD vs LM-MTD vs LY-MTD by default.
     * Pass from + to to compare a custom range vs same range last month
     * and last year (instead of MTD). */
    pulse:        ({ asOf, from, to, cat } = {}) =>
        api.get(`/sales/pulse${buildQS({ asOf, from, to, cat })}`, { timeout: 60_000 }).then(r => r.data),

    /* Single-day snapshot (yesterday / today live) */
    day:          ({ date, cat } = {}) =>
        api.get(`/sales/day${buildQS({ date, cat })}`, { timeout: 60_000 }).then(r => r.data),

    /* Branch × 13-month grid + main-cat mix */
    branchesTrend: ({ from, to, cat } = {}) =>
        api.get(`/sales/branches-trend${buildQS({ from, to, cat })}`,
                { timeout: 90_000 }).then(r => r.data),

    /* RSO detail — totals, 13-month trend with cat mix, branches, sub-cats */
    rsoDetail: (name, { from, to } = {}) =>
        api.get(`/sales/rso/${encodeURIComponent(name)}${buildQS({ from, to })}`,
                { timeout: 60_000 }).then(r => r.data),

    /* Branch detail — totals, 13-month trend with cat mix, top RSOs, sub-cats */
    branchDetail: (code, { from, to } = {}) =>
        api.get(`/sales/branch/${encodeURIComponent(code)}${buildQS({ from, to })}`,
                { timeout: 60_000 }).then(r => r.data),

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
     *   analysis to specific main categories. Empty / all-4 = no filter. */
    vendorTurn:   ({ from, to, page, perPage, q, sortBy, minPieces, verdicts, mainCategories } = {}) =>
        api.get(`/sales/vendor-turn${buildQS({
                    from, to, page, perPage, q, sortBy, minPieces,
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
    vendorTurnExportXlsx: ({ from, to, q, sortBy, minPieces, verdicts, mainCategories } = {}) =>
        api.get(`/sales/vendor-turn/export.xlsx${buildQS({
                    from, to, q, sortBy, minPieces,
                    verdicts: Array.isArray(verdicts) && verdicts.length > 0
                              ? verdicts.join(',') : undefined,
                    mainCategories: Array.isArray(mainCategories) && mainCategories.length > 0
                              ? mainCategories.join(',') : undefined,
                })}`,
                { responseType: 'blob', timeout: 120_000 }).then(r => r.data),

    /* === Vendor Turn 2 (VBI) === Peer-normalized 0-100 score + action labels.
     * Lives at /sales/vendor-turn-2. See docs/vbi/ for full design. */
    vendorTurn2: ({ page, perPage, q, sortBy, minPieces, confidenceMin, actions, mainCategories } = {}) =>
        api.get(`/sales/vendor-turn-2${buildQS({
                    page, perPage, q, sortBy, minPieces, confidenceMin,
                    actions: Array.isArray(actions) && actions.length > 0
                              ? actions.join(',') : undefined,
                    mainCategories: Array.isArray(mainCategories) && mainCategories.length > 0
                              ? mainCategories.join(',') : undefined,
                })}`,
                { timeout: 90_000 }).then((r) => r.data),

    vendorTurn2Breakdown: ({ canonicalVendorId } = {}) =>
        api.get(`/sales/vendor-turn-2/breakdown${buildQS({ canonicalVendorId })}`,
                { timeout: 60_000 }).then((r) => r.data),

    vendorTurn2ExportXlsx: ({ q, sortBy, minPieces, confidenceMin, actions, mainCategories } = {}) =>
        api.get(`/sales/vendor-turn-2/export.xlsx${buildQS({
                    q, sortBy, minPieces, confidenceMin,
                    actions: Array.isArray(actions) && actions.length > 0
                              ? actions.join(',') : undefined,
                    mainCategories: Array.isArray(mainCategories) && mainCategories.length > 0
                              ? mainCategories.join(',') : undefined,
                })}`,
                { responseType: 'blob', timeout: 120_000 }).then((r) => r.data),

    vendorTurn2Health:  () => api.get('/sales/vendor-turn-2/health').then((r) => r.data),
    vendorTurn2Refresh: ({ force } = {}) =>
        api.post('/sales/vendor-turn-2/refresh', { force: !!force }, { timeout: 300_000 }).then((r) => r.data),

    /* Showrooms-by-range — paginated branch list with totals for any date
     * window. Used by the Sales Overview showroom grid. */
    showroomsByRange: ({ from, to, page, perPage, q, sortBy } = {}) =>
        api.get(`/sales/showrooms-range${buildQS({ from, to, page, perPage, q, sortBy })}`,
                { timeout: 60_000 }).then(r => r.data),

    /* XLSX export for the showrooms-by-range grid — returns a Blob. */
    showroomsByRangeExportXlsx: ({ from, to, q, sortBy } = {}) =>
        api.get(`/sales/showrooms-range/export.xlsx${buildQS({ from, to, q, sortBy })}`,
                { responseType: 'blob', timeout: 120_000 }).then(r => r.data),

    rsoAudit: ({ from, to, page, perPage, q, rso, sale_date, invno, tagid } = {}) =>
        api.get(`/sales/rso-audit${buildQS({ from, to, page, perPage, q, rso, sale_date, invno, tagid })}`,
                { timeout: 60_000 }).then(r => r.data),

    /* Net-status summary: one row per (sale_date, invno, tagid).
     * status ∈ { active | resolved | reviewed | all }. */
    rsoAuditSummary: ({ from, to, page, perPage, q, status } = {}) =>
        api.get(`/sales/rso-audit/summary${buildQS({ from, to, page, perPage, q, status })}`,
                { timeout: 60_000 }).then(r => r.data),

    /* Admin: mark / unmark a change group as reviewed. */
    rsoAuditMarkReviewed: (body) =>
        api.post('/sales/rso-audit/review', body).then(r => r.data),
    rsoAuditUnmarkReviewed: (body) =>
        api.delete('/sales/rso-audit/review', { data: body }).then(r => r.data),

    /* What Is Sold — next-day Diamond / PJWS replenishment queue. */
    whatIsSold: ({ from, to, category, branch, vendor, status, q, page, perPage, sortBy } = {}) =>
        api.get(`/sales/what-is-sold${buildQS({
                    from, to, category, branch, vendor, status, q, page, perPage, sortBy,
                })}`,
                { timeout: 90_000 }).then((r) => r.data),

    whatIsSoldAction: (body) =>
        api.post('/sales/what-is-sold/actions', body).then((r) => r.data),

    whatIsSoldVendorMapping: (body) =>
        api.post('/sales/what-is-sold/vendor-mapping', body).then((r) => r.data),

    whatIsSoldSendToVendor: (body) =>
        api.post('/sales/what-is-sold/send-to-vendor', body, { timeout: 120_000 }).then((r) => r.data),

    whatIsSoldHistory: ({ saleDate, branchCode, invoiceNo, tagId } = {}) =>
        api.get(`/sales/what-is-sold/actions/history${buildQS({
                    saleDate, branchCode, invoiceNo, tagId,
                })}`).then((r) => r.data),

    whatIsSoldExportXlsx: ({ from, to, category, branch, vendor, status, q, sortBy } = {}) =>
        api.get(`/sales/what-is-sold/export.xlsx${buildQS({
                    from, to, category, branch, vendor, status, q, sortBy,
                })}`,
                { responseType: 'blob', timeout: 120_000 }).then((r) => r.data),
};
