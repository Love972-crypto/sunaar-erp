import { parseRso } from './rso.js';

export const KITTY_REPORT_PROJECTION_REVISION = 'sunaar.kitty-performance.v1';
const fail = () => { throw Object.assign(new Error('Kitty source projection is incomplete, inconsistent or outside its storage bounds.'), { code: 'KITTY_VERIFIED_PROJECTION_INVALID' }); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const namesEqual = (actual, expected) => actual.length === expected.length && actual.every(name => expected.includes(name));
const decimal = value => typeof value === 'string' && value.length <= 80 && value !== '-0' && /^-?(?:0|[1-9]\d*)(?:\.\d*[1-9])?$/.test(value);
const cents = value => {
    if (!decimal(value)) fail();
    const negative = value.startsWith('-'), [whole, fraction = ''] = (negative ? value.slice(1) : value).split('.');
    if (fraction.length > 2) fail();
    const result = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
    if (result > 999999999999999999n) fail();
    return negative ? -result : result;
};
const count = value => {
    if (!decimal(value) || value.includes('.')) fail();
    const result = BigInt(value);
    if (result < -2147483648n || result > 2147483647n) fail();
    return result;
};
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 250
    && value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
const totals = ['new_acc_total', 'new_value_total', 'pre_acc_total', 'pre_value_total', 'net_acc_total', 'net_value_total'];
const parts = ['new_acc', 'new_value', 'pre_acc', 'pre_value', 'cutoff'];

/** Projection v1 is an exact source contract, separate from legacy stitching.
 * All schemes (including zero-valued schemes) must occur in every source row.
 * Canonical decimal strings remain strings through JSON and SQL NUMERIC.
 * Source owns completeness of the scheme universe; ERP additionally requires
 * every explicitly configured scheme and validates its effective cutoff. */
export const projectVerifiedKittyRows = (rows, { branchId, branchCode, month, cutoffRows = [], defaultCutoff = 6 } = {}) => {
    if (!Array.isArray(rows) || rows.length > 100000 || !Number.isSafeInteger(branchId) || branchId < 1
        || !/^[A-Z0-9][A-Z0-9_-]{0,39}$/.test(branchCode || '') || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month || '')
        || !Number.isInteger(defaultCutoff) || defaultCutoff < 1 || defaultCutoff > 32767) fail();
    const cutoffs = new Map();
    for (const entry of cutoffRows) {
        const cutoff = Number(entry.prematured_inst_no);
        if (!text(entry.scheme_name) || cutoffs.has(entry.scheme_name) || !Number.isInteger(cutoff) || cutoff < 1 || cutoff > 32767) fail();
        cutoffs.set(entry.scheme_name, cutoff);
    }
    const fallback = cutoffs.get('*') ?? defaultCutoff, keys = new Set();
    let universe;
    return rows.map(row => {
        const attrs = row?.attributes, metrics = row?.metrics;
        if (!object(attrs) || !object(metrics) || row.branch_id !== branchId || row.branch_code !== branchCode
            || !namesEqual(Object.keys(attrs), ['projection', 'rso_name_raw', 'emp_code', 'scheme_names'])
            || attrs.projection !== KITTY_REPORT_PROJECTION_REVISION || !text(attrs.rso_name_raw)
            || !/^[1-9]\d*$/.test(attrs.emp_code || '') || !Array.isArray(attrs.scheme_names)
            || !attrs.scheme_names.length || attrs.scheme_names.length > 500) fail();
        const identity = parseRso(attrs.rso_name_raw), employee = Number(attrs.emp_code);
        if (!Number.isSafeInteger(employee) || employee !== identity.emp_code || row.rso_source_key !== `E:${attrs.emp_code}`
            || keys.has(row.rso_source_key)) fail();
        keys.add(row.rso_source_key);
        const names = attrs.scheme_names;
        if (names.some(name => !text(name) || name === '*') || new Set(names).size !== names.length
            || [...cutoffs.keys()].some(name => name !== '*' && !names.includes(name))) fail();
        if (universe && !namesEqual(names, universe)) fail();
        universe = names;
        const expected = [...totals, ...names.flatMap(name => parts.map(part => `scheme:${name}:${part}`))];
        if (!namesEqual(Object.keys(metrics), expected)) fail();
        const schemes = Object.create(null);
        let newAcc = 0n, preAcc = 0n, newValue = 0n, preValue = 0n;
        for (const name of names) {
            const values = Object.fromEntries(parts.map(part => [part, metrics[`scheme:${name}:${part}`]]));
            const acc = count(values.new_acc), pre = count(values.pre_acc), value = cents(values.new_value), preVal = cents(values.pre_value);
            const cutoff = count(values.cutoff);
            if (cutoff !== BigInt(cutoffs.get(name) ?? fallback)) fail();
            newAcc += acc; preAcc += pre; newValue += value; preValue += preVal;
            schemes[name] = values;
        }
        if (count(metrics.new_acc_total) !== newAcc || count(metrics.pre_acc_total) !== preAcc
            || count(metrics.net_acc_total) !== newAcc - preAcc || cents(metrics.new_value_total) !== newValue
            || cents(metrics.pre_value_total) !== preValue || cents(metrics.net_value_total) !== newValue - preValue) fail();
        return { period_month: `${month}-01`, store_code: branchCode, code: branchCode, _branch_id: branchId,
            rso_name_raw: attrs.rso_name_raw, rso_name: identity.name, emp_code: attrs.emp_code, rso_key: row.rso_source_key,
            ...Object.fromEntries(totals.map(name => [name, metrics[name]])), schemes, raw_row: row };
    });
};
