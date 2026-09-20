import { compactRs } from './numberFormat.js';

export const paymentNumber = value => typeof value === 'boolean' || value == null || (typeof value === 'string' && !value.trim())
    || !Number.isFinite(Number(value)) ? null : Number(value);
export const paymentMoney = value => paymentNumber(value) == null ? 'No data' : compactRs(value);
export const paymentMoneyTitle = value => paymentNumber(value) == null ? 'No data' : new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 0, maximumFractionDigits: 20 }).format(Number(value));
export const paymentCount = value => paymentNumber(value) == null ? 'No data' : Number(value).toLocaleString('en-IN');

export const paymentCoverageLabel = row => ({
    registered: 'Trading date not set', not_open: 'Not open in this period', missing: 'No data',
    data_present: 'Observed records · completeness unverified', mapping_missing: 'Source mapping not set',
    mapping_ambiguous: 'Source mapping needs review', source_error: 'Source unavailable',
    partial: 'Incomplete source period', empty_response: 'No source records', unavailable: 'Source values unavailable',
}[row?.coverageState || row?.status] || 'Coverage unverified');

/** Summaries explicitly describe the observed subset; an empty set is unknown. */
export function paymentObservedSum(rows, key) {
    const values = rows.map(row => paymentNumber(row[key])).filter(value => value != null);
    return values.length ? values.reduce((sum, value) => sum + value, 0) : null;
}

export function mergePaymentShowrooms(branches = [], health = []) {
    const healthByCode = new Map(health.map(row => [String(row.code).toUpperCase(), row]));
    const result = branches.map(branch => {
        const code = String(branch.code).toUpperCase();
        const healthRow = healthByCode.get(code);
        healthByCode.delete(code);
        return { ...healthRow, ...branch, healthCoverage: healthRow?.coverage,
            healthCoverageState: healthRow?.coverageState, _hasCollection: branch.coverage === true };
    });
    for (const row of healthByCode.values()) result.push({ ...row, value: null, bills: null, customers: null,
        method_mix: [], coverage: false, healthCoverage: row.coverage, healthCoverageState: row.coverageState, _hasCollection: false });
    return result;
}

export function paymentShowroomStatus(row) {
    if (row?.coverageState === 'registered') return { key: 'unavailable', label: 'NOT TRADING', pill: 'muted' };
    if (row?.coverageState === 'not_open') return { key: 'unavailable', label: 'NOT OPEN', pill: 'muted' };
    if (Number(row?.bills_missing) > 0) return { key: 'missing', label: 'VOUCHER MISSING', pill: 'rose' };
    if (Number(row?.bills_diff_other) > 0) return { key: 'other', label: 'DIFFERENCE', pill: 'amber' };
    if (Number(row?.bills_return_differences) > 0) return { key: 'grn', label: 'RETURN DIFFERENCE', pill: 'amber' };
    if (Number(row?.bills_only_pay) > 0 || Number(row?.bills_only_sales) > 0 || Number(row?.bills_unavailable) > 0) {
        return { key: 'unpaired', label: 'UNPAIRED RECORDS', pill: 'muted' };
    }
    const count = paymentNumber(row?.bills_total);
    if (row?.healthCoverage !== false && count > 0 && paymentNumber(row?.bills_match) === count) {
        return { key: 'matched', label: 'OBSERVED MATCH', pill: 'emerald' };
    }
    return { key: 'unavailable', label: 'NO COMPARISON', pill: 'muted' };
}

export function paymentGepRows(issued = [], applied = []) {
    const appliedByCode = new Map(applied.map(row => [String(row.code).toUpperCase(), row]));
    return issued.map(row => {
        const record = appliedByCode.get(String(row.branch_code).toUpperCase());
        const hit = record?.method_mix?.find(method => String(method.mode).toLowerCase() === 'gep');
        const amount = record?.coverage === true ? paymentNumber(hit?.value) : null;
        const issuedValue = row.coverage === true ? paymentNumber(row.total_value) : null;
        return { ...row, total_value: issuedValue, applied: amount,
            delta: issuedValue == null || amount == null ? null : issuedValue - amount };
    });
}

/** The service defines diff as sales net minus payment vouchers. A signed
 * gap identifies a reconciliation task, not its cause or an account balance. */
export function paymentDifferenceDetails(value) {
    const diff = paymentNumber(value);
    if (diff == null) return {
        headline: 'Comparison unavailable',
        body: 'Both source amounts are needed to compare this bill.',
        action: 'Reload the source records before deciding an adjustment.',
    };
    const direction = diff > 0
        ? `Recorded sales net is ${compactRs(diff)} higher than recorded payment vouchers.`
        : diff < 0 ? `Recorded payment vouchers are ${compactRs(Math.abs(diff))} higher than recorded sales net.`
            : 'Recorded sales net and payment vouchers have the same amount.';
    return {
        headline: diff === 0 ? 'Recorded amounts match' : 'Source amounts need reconciliation',
        body: `${direction} The difference alone does not establish an unpaid balance, refund, fee or rounding adjustment.`,
        action: 'Review the original invoice, vouchers, returns and allocations with the showroom before making any correction.',
    };
}
