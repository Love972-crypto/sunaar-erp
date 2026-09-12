/* Read-only detail readers for Sales/Home. All data access is injected so
   coverage, permission and cache contracts can be tested without databases.
   This module never synchronizes data, creates schemas or persists reports. */
import { empCodeKey, rsoKeyOf } from '../utils/rso.js';

const READ_ROLES = new Set(['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user']);
const CATEGORIES = [
    { slug: 'gold-plain', label: 'Gold Plain', unit: 'g' },
    { slug: 'diamond-jewellery', label: 'Diamond', unit: 'ct' },
    { slug: 'pjws', label: 'PJWS', unit: 'g' },
    { slug: 'others', label: 'Other Sales', unit: 'g' },
];
const ROSTER_SQL = `SELECT id, code, name, to_char(active_since, 'YYYY-MM-DD') AS active_since
    FROM core.v_active_branches
    WHERE is_active = TRUE AND ($1::int[] IS NULL OR id = ANY($1::int[])) ORDER BY code`;
const ownEmpSql = `AND COALESCE(substring(rsoname from '([0-9]+)[[:space:]]*$'),
    substring(rsoname from '^[[:space:]]*([0-9]+)'))::int = $3::int`;
const failure = (message, status = 400) => Object.assign(new Error(message), { status });
const finite = (value) => {
    if ((typeof value !== 'number' && typeof value !== 'string') || String(value).trim() === '') return null;
    const number = Number(String(value).replace(/,/g, '').trim());
    return Number.isFinite(number) ? number : null;
};
const validDate = (raw) => {
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};
export const validateSalesRange = (from, to = from) => {
    if (!validDate(from) || !validDate(to)) throw failure('Choose a valid date range.');
    const range = { from: from.trim(), to: to.trim() };
    if (range.from > range.to) throw failure('Choose a valid date range.');
    return range;
};
const identity = (branch) => ({
    branchId: Number(branch.id), code: branch.code, name: branch.name, activeSince: branch.active_since || null,
});
const eligibility = (branch, date) => !branch.activeSince ? 'not-trading'
    : branch.activeSince > date ? 'not-open' : null;
const moneyCoverage = (rows, key, eligible) => {
    const covered = rows.filter((row) => row[key].coverage);
    const count = covered.length;
    return { complete: eligible > 0 && count === eligible, coveredShowrooms: count, eligibleShowrooms: eligible };
};

/* Cache contains private raw report results; users are filtered AFTER lookup.
   Bounds apply to completed entries and to distinct queued/in-flight windows. */
export const createKittyRangeReader = ({ runReport, now = Date.now, ttlMs = 60_000, maxEntries = 32, concurrency = 2 }) => {
    const cache = new Map(), pending = new Map(), queue = [];
    let active = 0;
    const start = () => {
        while (active < concurrency && queue.length) {
            const job = queue.shift();
            active += 1;
            Promise.resolve().then(job.run).then(job.resolve, job.reject).finally(() => { active -= 1; start(); });
        }
    };
    return (from, to) => {
        validateSalesRange(from, to);
        const key = `${from}|${to}`;
        const hit = cache.get(key);
        if (hit && now() - hit.at < ttlMs) return Promise.resolve(hit.data);
        if (hit) cache.delete(key);
        if (pending.has(key)) return pending.get(key);
        if (pending.size >= maxEntries) return Promise.reject(failure('Kitty reports are busy. Try again shortly.', 503));
        const promise = new Promise((resolve, reject) => {
            queue.push({ resolve, reject, run: async () => {
                const dmy = (date) => date.split('-').reverse().join('/');
                // NEWVALUE is cutoff-independent. The pure report runner's
                // default cutoff is sufficient; no cutoff config needs writing.
                const result = await runReport({ fromDate: dmy(from), toDate: dmy(to), prematuredInstNo: 6 });
                const at = now();
                const data = { rows: Array.isArray(result?.recordset) ? result.recordset : [], asOf: new Date(at).toISOString() };
                cache.set(key, { at, data });
                while (cache.size > maxEntries) cache.delete(cache.keys().next().value);
                return data;
            } });
        }).finally(() => pending.delete(key));
        pending.set(key, promise);
        start();
        return promise;
    };
};

/* Sum scheme NEWVALUE columns only. GRANDVALUE and cross-scheme TOTAL
   columns are not scheme values. PRE values and collection are unrelated.
   Null/malformed cells are not converted to zero. */
export const parseKittyGrossRows = (rows, normalizeBranchCode) => {
    const keys = [...new Set(rows.flatMap((row) => Object.keys(row || {})))];
    const find = (names) => keys.find((key) => names.includes(key.trim().toUpperCase()));
    const branchKey = find(['BO_CODE', 'BOCODE', 'BO CODE', 'STORE_CODE', 'CODE']);
    const rsoKey = find(['RSO_NAME', 'RSONAME', 'RSO NAME', 'RSO']);
    const metricColumns = (metric) => keys.filter((key) => {
        const match = /^(.*?)[ _]*(NEWACC|NEWVALUE)$/i.exec(key.trim());
        if (!match || match[2].toUpperCase() !== metric) return false;
        const scheme = match[1].trim();
        return scheme && !/^(?:(?:grand|all)[ _-]*)?(?:total|schemes?)$|^grand$/i.test(scheme);
    });
    const values = metricColumns('NEWVALUE'), accounts = metricColumns('NEWACC');
    if (!branchKey || !rsoKey || !values.length || !rows.length) return { available: false, rows: [] };
    const seen = new Set();
    const sum = (row, columns) => {
        if (!columns.length) return null;
        const numbers = columns.map((column) => finite(row[column]));
        return numbers.some((value) => value == null) ? null : numbers.reduce((total, value) => total + value, 0);
    };
    const parsed = [];
    for (const row of rows) {
        const rawBranch = String(row[branchKey] ?? '').trim();
        const rso = String(row[rsoKey] ?? '').trim();
        if (!rawBranch || !rso || /^\s*(total|grand\s*total)\b/i.test(rawBranch) || /^\s*(total|grand\s*total)\b/i.test(rso)) continue;
        const code = normalizeBranchCode(rawBranch);
        const key = `${code}|${rso}`;
        if (seen.has(key)) continue;
        seen.add(key);
        parsed.push({ code, rsoKey: rsoKeyOf(rso), value: sum(row, values), accounts: sum(row, accounts) });
    }
    return { available: parsed.length > 0, rows: parsed };
};

export const createSalesExpansionService = ({ query, runKittyReport, normalizeBranchCode, now = Date.now }) => {
    const readKitty = createKittyRangeReader({ runReport: runKittyReport, now });
    const scopedRoster = async (user, branchCode) => {
        if (!READ_ROLES.has(user?.role)) throw failure('You do not have access to this report.', 403);
        const admin = ['super_admin', 'admin'].includes(user.role);
        const ownKey = user.role === 'user' ? empCodeKey(user.emp_code) : null;
        const ids = admin ? null : (Array.isArray(user.branch_ids) ? user.branch_ids : [])
            .map(Number).filter((id) => Number.isInteger(id) && id > 0);
        const selected = typeof branchCode === 'string' ? branchCode.trim().toUpperCase() : '';
        const mode = user.role === 'user' ? 'own-rso' : admin ? 'network' : 'branches';
        const scope = { mode, label: mode === 'own-rso' ? 'Your RSO activity' : 'Visible showrooms', branchCode: selected || null };
        if ((!admin && !ids.length) || (user.role === 'user' && !ownKey)) return { rows: [], ownKey, scope };
        const result = await query(ROSTER_SQL, [ids]);
        const rows = result.rows.filter((row) => (admin || ids.includes(Number(row.id)))
            && (!selected || String(row.code).toUpperCase() === selected)).map(identity);
        return { rows, ownKey, scope };
    };

    const dailyShowrooms = async ({ user, date, branchCode } = {}) => {
        const range = validateSalesRange(date);
        const { rows: roster, ownKey, scope } = await scopedRoster(user, branchCode);
        const eligible = roster.filter((branch) => !eligibility(branch, range.to));
        const params = [range.from, eligible.map((branch) => branch.branchId)];
        if (ownKey) params.push(Number(ownKey.slice(2)));
        const aggregates = eligible.length ? await query(`
            SELECT _branch_id AS branch_id, COALESCE(_main_category, 'others') AS slug,
                   GROUPING(COALESCE(_main_category, 'others'))::int AS is_total,
                   COUNT(*)::int AS pieces, COUNT(DISTINCT invno)::int AS bills,
                   SUM(finalsalepricewithtax)::float AS value,
                   SUM(nw)::float AS net_weight, SUM(dmdwt)::float AS dmd_carat,
                   MAX(synced_at) AS synced_at
              FROM sales.transactions
             WHERE sale_date = $1::date AND _branch_id = ANY($2::int[])
               ${ownKey ? ownEmpSql : ''}
             GROUP BY GROUPING SETS ((_branch_id), (_branch_id, COALESCE(_main_category, 'others')))`, params) : { rows: [] };
        const groups = new Map();
        for (const row of aggregates.rows) {
            const id = Number(row.branch_id);
            if (!groups.has(id)) groups.set(id, { categories: new Map() });
            if (Number(row.is_total) === 1) groups.get(id).total = row;
            else groups.get(id).categories.set(row.slug, row);
        }
        const rows = roster.map((branch) => {
            const group = groups.get(branch.branchId);
            const ineligible = eligibility(branch, range.to);
            const covered = !ineligible && finite(group?.total?.value) != null;
            const status = ineligible || (covered ? 'available' : 'no-data');
            const value = covered ? finite(group.total.value) : null;
            const bills = covered ? finite(group.total.bills) : null;
            const pieces = covered ? finite(group.total.pieces) : null;
            return { ...branch, status, coverage: covered, sales: {
                value, bills, pieces, avgTicket: covered && bills != null ? bills > 0 ? value / bills : 0 : null,
                coverage: covered, status,
                byCategory: CATEGORIES.map((category) => {
                    const data = group?.categories.get(category.slug);
                    const categoryValue = covered ? data ? finite(data.value) : 0 : null;
                    return { ...category, value: categoryValue,
                        pct: categoryValue != null && value > 0 ? Number(((categoryValue / value) * 100).toFixed(1)) : null,
                        pieces: covered ? data ? finite(data.pieces) : 0 : null,
                        weight: covered ? data ? finite(data[category.unit === 'ct' ? 'dmd_carat' : 'net_weight']) : 0 : null,
                    };
                }),
            } };
        });
        const sourceTimes = rows.filter((row) => row.sales.coverage)
            .map((row) => groups.get(row.branchId)?.total?.synced_at)
            .filter(Boolean).map((value) => new Date(value))
            .filter((value) => Number.isFinite(value.getTime())).map((value) => value.toISOString()).sort();
        return { date: range.from, asOf: sourceTimes[0] || null, scope,
            coverage: moneyCoverage(rows, 'sales', eligible.length), rows };
    };

    const kittyRange = async ({ user, from, to, branchCode } = {}) => {
        const range = validateSalesRange(from, to);
        const { rows: roster, ownKey, scope } = await scopedRoster(user, branchCode);
        const eligible = roster.filter((branch) => !eligibility(branch, range.to));
        // Never request a showroom's pre-opening interval. Share source calls
        // across branches having the same effective start, and across users.
        const starts = [...new Set(eligible.map((branch) => branch.activeSince > range.from ? branch.activeSince : range.from))];
        const windows = new Map(await Promise.all(starts.map(async (start) => {
            try {
                const result = await readKitty(start, range.to);
                return [start, { ...parseKittyGrossRows(result.rows, normalizeBranchCode), asOf: result.asOf }];
            } catch {
                return [start, { available: false, rows: [], asOf: null }];
            }
        })));
        const rows = roster.map((branch) => {
            const ineligible = eligibility(branch, range.to);
            const start = branch.activeSince > range.from ? branch.activeSince : range.from;
            const source = windows.get(start);
            const matches = !ineligible && source?.available ? source.rows.filter((row) => row.code === normalizeBranchCode(branch.code)
                && (!ownKey || row.rsoKey === ownKey)) : [];
            const covered = !ineligible && matches.length > 0 && matches.every((row) => row.value != null);
            const status = ineligible || (!source?.available ? 'unavailable' : covered ? 'available' : 'no-data');
            const value = covered ? matches.reduce((sum, row) => sum + row.value, 0) : null;
            const accounts = covered && matches.every((row) => row.accounts != null)
                ? matches.reduce((sum, row) => sum + row.accounts, 0) : null;
            return { ...branch, status, coverage: covered, kitty: { value, accounts, coverage: covered, status } };
        });
        const covered = rows.filter((row) => row.kitty.coverage);
        const coverage = moneyCoverage(rows, 'kitty', eligible.length);
        const timestamps = [...windows.values()].map((window) => window.asOf).filter(Boolean).sort();
        return { range, asOf: timestamps[0] || null, scope, summary: {
            value: covered.length ? covered.reduce((sum, row) => sum + row.kitty.value, 0) : null,
            accounts: covered.length && covered.every((row) => row.kitty.accounts != null)
                ? covered.reduce((sum, row) => sum + row.kitty.accounts, 0) : null,
            ...coverage, status: coverage.complete ? 'complete' : covered.length ? 'partial' : 'unavailable',
        }, rows };
    };
    return { dailyShowrooms, kittyRange };
};
