/* Merch norms — the Stock overview / Stock value views' stock sums (source.js readOverview), kept
 * per stock date for a few minutes so every open does not read the database again.
 *
 * The norms on the Stock overview are not made here: the page reads the ERP's own
 * Weight / Carat Norm answer (/api/org/cat-norms/:main) and totals it with the ERP page's own code
 * (web/src/pages/stock/categoryNormModel.js), so the numbers are the same as on that page.
 *
 * read(date) → { stockDate, columns, rows }. Shared by the API and the laptop bridge.
 */
export function createOverviewCache({ read, ttlMs = 10 * 60e3, max = 6 }) {
    const kept = new Map();   // date ('' = latest) → { at, promise }
    return function overview({ date = '' } = {}) {
        if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Object.assign(new Error('date must be YYYY-MM-DD.'), { status: 400 });
        const hit = kept.get(date);
        if (hit && Date.now() - hit.at < ttlMs) return hit.promise;
        const promise = read(date).catch((e) => { kept.delete(date); throw e; });
        kept.set(date, { at: Date.now(), promise });
        while (kept.size > max) kept.delete(kept.keys().next().value);
        return promise;
    };
}

/* What is sold → Compare with: sales sums of a span of days (source.js readSalesSums), kept a few
 * minutes per span. A span is at most 400 days, and from must not be after to.
 * read(from, to) → { from, to, columns, rows }. Shared by the API and the laptop bridge. */
export function createSalesSumsCache({ read, ttlMs = 10 * 60e3, max = 8 }) {
    const kept = new Map();   // 'from|to' → { at, promise }
    const day = (d) => Date.parse(d + 'T00:00:00Z');
    return function salesSums({ from = '', to = '' } = {}) {
        const bad = (m) => Object.assign(new Error(m), { status: 400 });
        if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || Number.isNaN(day(from)) || Number.isNaN(day(to))) throw bad('from and to must be YYYY-MM-DD.');
        if (from > to) throw bad('from must not be after to.');
        if ((day(to) - day(from)) / 864e5 > 400) throw bad('At most 400 days.');
        const key = from + '|' + to, hit = kept.get(key);
        if (hit && Date.now() - hit.at < ttlMs) return hit.promise;
        const promise = read(from, to).catch((e) => { kept.delete(key); throw e; });
        kept.set(key, { at: Date.now(), promise });
        while (kept.size > max) kept.delete(kept.keys().next().value);
        return promise;
    };
}
