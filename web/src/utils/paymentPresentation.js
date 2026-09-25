import { compactRs } from './numberFormat.js';

export const paymentNumber = value => typeof value === 'boolean' || value == null || (typeof value === 'string' && !value.trim())
    || !Number.isFinite(Number(value)) ? null : Number(value);
export const paymentMoney = value => paymentNumber(value) == null ? 'No data' : compactRs(value);
/* The exact ₹: a whole amount stays whole (₹500), paise always take two
   places (₹1,00,000.50 - "₹1,00,000.5" is misread in a reconciliation). The
   binary noise of summed paise (0.1 + 0.2) is dropped at 15 significant digits. */
const exactRs = (n) => {
    const v = Number.isInteger(n) ? n : Number(n.toPrecision(15));
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 20 }).format(v);
};
export const paymentMoneyTitle = value => paymentNumber(value) == null ? 'No data' : exactRs(Number(value));
export const paymentCount = value => paymentNumber(value) == null ? 'No data' : Number(value).toLocaleString('en-IN');
/* The exact ₹ behind a compact figure (PAYM-03), paise kept: a ₹1,234.56
   bill difference must be reconcilable against the ERP, not read as ₹1.23k.
   null when the amount is unknown: a missing amount has no exact figure. */
export const paymentExact = value => paymentNumber(value) == null ? null : paymentMoneyTitle(value);
/* One amount however it is spelt: −₹500, -₹500 or ₹-500, and ₹617.5 on a tile
   against the exact ₹617.50. */
const plainFigure = (text) => {
    const s = String(text);
    const body = s.replace(/[−-]/g, '').replace(/(\.\d*?)0+(?=\D*$)/, '$1').replace(/\.(?=\D*$)/, '');
    return `${/[−-]/.test(s) ? '-' : ''}${body}`;
};
const sameFigure = (a, b) => plainFigure(a) === plainFigure(b);
/* A tile has no hover on a phone, so its caption leads with the exact ₹ -
   only when the figure on the tile (`shown`, paymentMoney's by default)
   hides something (₹1.2K for ₹1,234.56). A tile already showing ₹617.28 or
   −₹500 is exact, so the caption does not repeat it. */
export const paymentExactCaption = (value, caption, shown = paymentMoney(value)) => {
    const exact = paymentExact(value);
    const lead = exact && !sameFigure(exact, shown) ? `Exact ${exact}` : null;
    return [lead, caption].filter(Boolean).join(' · ');
};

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

/** The showroom CSV (PAYM-01, restored from 724b0c0^): every selected
 *  showroom's collection AND its reconciliation - sales net, payment
 *  vouchers, the difference and the bill counts per comparison group - plus
 *  why a showroom is blank ("Trading date not set", "Source unavailable" …).
 *  An unknown figure stays blank, never 0; a reported 0 stays 0. `modes` are
 *  the method codes the report carries, one ₹ column each. */
export function paymentShowroomCsv(branches = [], health = [], modes = []) {
    const merged = mergePaymentShowrooms(branches, health);
    const observed = merged.filter(row => row._hasCollection).length;
    const codes = [...new Set([...modes, ...merged.flatMap(row => (row.method_mix || []).map(method => method.mode))]
        .map(mode => String(mode || '').toUpperCase()).filter(Boolean))];
    const rows = merged.map((row, index) => {
        const methods = {};
        for (const method of row.method_mix || []) {
            const code = String(method.mode || '').toUpperCase();
            if (code) methods[`mode_${code}`] = paymentNumber(method.value);
        }
        return {
            rank: index + 1, code: row.code, name: row.name, coverage: paymentCoverageLabel(row), comparison: paymentShowroomStatus(row).label,
            collection: paymentNumber(row.value), bills: paymentNumber(row.bills), customers: paymentNumber(row.customers),
            sale_net: paymentNumber(row.sale_net_value), pay_net: paymentNumber(row.pay_net_value), value_diff: paymentNumber(row.value_diff),
            bills_match: paymentNumber(row.bills_match), bills_diff_grn: paymentNumber(row.bills_diff_grn),
            bills_return_differences: paymentNumber(row.bills_return_differences), bills_diff_oth: paymentNumber(row.bills_diff_other),
            bills_missing: paymentNumber(row.bills_missing), bills_only_pay: paymentNumber(row.bills_only_pay), bills_only_sales: paymentNumber(row.bills_only_sales),
            ...methods,
        };
    });
    const cols = [
        { key: 'rank', label: 'Rank' },
        { key: 'code', label: 'Code', text: true },
        { key: 'name', label: 'Showroom' },
        { key: 'coverage', label: 'Collection coverage' },
        { key: 'comparison', label: 'Comparison status' },
        { key: 'collection', label: 'Collection (₹)' },
        { key: 'bills', label: 'Bills' },
        { key: 'customers', label: 'Customers' },
        { key: 'sale_net', label: 'Sales Net (₹)' },
        { key: 'pay_net', label: 'Payments Net (₹)' },
        { key: 'value_diff', label: 'Diff (₹)' },
        { key: 'bills_match', label: 'Bills Match' },
        { key: 'bills_diff_grn', label: 'Bills with returns' },
        { key: 'bills_return_differences', label: 'Return differences' },
        { key: 'bills_diff_oth', label: 'Bills Other Diff' },
        { key: 'bills_missing', label: 'Bills Missing' },
        { key: 'bills_only_pay', label: 'Voucher-only bills' },
        { key: 'bills_only_sales', label: 'Sales-only bills' },
        ...codes.map(code => ({ key: `mode_${code}`, label: `${code} (₹)` })),
    ];
    return {
        rows, cols,
        coverage: `${observed.toLocaleString('en-IN')} of ${merged.length.toLocaleString('en-IN')} selected showrooms have observed collection records · source completeness unverified`,
    };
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
    /* Exact ₹ (PAYM-03): this sentence sits in the opened bill, beside the
       exact sales net and vouchers it compares. */
    const direction = diff > 0
        ? `Recorded sales net is ${paymentMoneyTitle(diff)} higher than recorded payment vouchers.`
        : diff < 0 ? `Recorded payment vouchers are ${paymentMoneyTitle(Math.abs(diff))} higher than recorded sales net.`
            : 'Recorded sales net and payment vouchers have the same amount.';
    return {
        headline: diff === 0 ? 'Recorded amounts match' : 'Source amounts need reconciliation',
        body: `${direction} The difference alone does not establish an unpaid balance, refund, fee or rounding adjustment.`,
        action: 'Review the original invoice, vouchers, returns and allocations with the showroom before making any correction.',
    };
}
