import { compactRs as compactMoney, fullN as numberLabel, formatPct as percentLabel } from './numberFormat.js';
export { businessToday as stockToday } from './salesReporting.js';

export const stockNumber = value => !['number','string'].includes(typeof value) || (typeof value==='string' && !value.trim()) || !Number.isFinite(Number(value)) ? null : Number(value);
export const stockMoney = value => stockNumber(value) == null ? 'No data' : compactMoney(value);
export const stockNumberLabel = (value,digits=0) => stockNumber(value) == null ? 'No data' : numberLabel(value,digits);
export const stockPercentLabel = value => stockNumber(value) == null ? 'No data' : Number(value) === 0 ? '0%' : percentLabel(value);
// Keep original digits beyond Number's safe range. Intl supplies the locale's
// grouping sizes/separator; no BigInt runtime is required by the browser.
const moneyGrouping = new Intl.NumberFormat('en-IN').formatToParts(123456789);
const integerGroups = moneyGrouping.filter(part=>part.type==='integer').map(part=>part.value.length);
const moneyGroupSeparator = moneyGrouping.find(part=>part.type==='group')?.value || ',';
const exactMoneyInteger = whole => {
    const negative=whole.startsWith('-');
    let digits=whole.replace(/^-/, '').replace(/^0+(?=\d)/, '');
    const groups=[];
    let size=integerGroups[integerGroups.length-1];
    while (digits.length>size) {
        groups.unshift(digits.slice(-size));
        digits=digits.slice(0,-size);
        size=integerGroups[integerGroups.length-2] || size;
    }
    groups.unshift(digits);
    return (negative?'-':'')+groups.join(moneyGroupSeparator);
};
export const stockMoneyTitle = value => {
    if (stockNumber(value) == null) return 'No data';
    const [whole,fraction] = String(value).split('.');
    if (!/^-?[0-9]+$/.test(whole)) return `₹${value}`;
    return `₹${exactMoneyInteger(whole)}${fraction ? `.${fraction}` : ''}`;
};
/* CSV cell for a source number: '' when unknown, otherwise the trimmed source
   text with full digit precision (never Number(), which would round beyond
   2^53). A leading '+' is dropped, so '+0.025' reaches toCsv as '0.025' and
   passes escapeCell's numeric exemption instead of the formula guard (U142). */
export const stockCsvNumber = value => stockNumber(value) == null ? '' : String(value).trim().replace(/^\+(?=[\d.])/, '');
export const stockSum = values => values.length && values.every(value => stockNumber(value) != null)
    ? values.reduce((sum,value)=>sum+Number(value),0) : null;
const integerDigits = value => value.replace(/^0+(?=\d)/, '');
const compareDigits = (left,right) => left.length-right.length || (left<right?-1:left>right?1:0);
const addDigits = (left,right) => {
    let i=left.length-1,j=right.length-1,carry=0,result='';
    while (i>=0 || j>=0 || carry) {
        const digit=(i>=0?Number(left[i--]):0)+(j>=0?Number(right[j--]):0)+carry;
        result=String(digit%10)+result;
        carry=Math.floor(digit/10);
    }
    return result;
};
// left >= right; each operation stays within a single decimal digit.
const subtractDigits = (left,right) => {
    let i=left.length-1,j=right.length-1,borrow=0,result='';
    while (i>=0) {
        let digit=Number(left[i--])-(j>=0?Number(right[j--]):0)-borrow;
        borrow=digit<0?1:0;
        if (borrow) digit+=10;
        result=String(digit)+result;
    }
    return integerDigits(result);
};
/** Source money/weight totals retain decimal precision; ratios below are
 * intentionally rounded display calculations and never change source totals. */
export const stockDecimalSum = values => {
    if (!Array.isArray(values) || values.length===0) return null;
    const parts=values.map(value=>{
        if (!['number','string'].includes(typeof value)) return null;
        if (typeof value==='number' && (!Number.isFinite(value) || (Number.isInteger(value)&&!Number.isSafeInteger(value)))) return null;
        const text=String(value).trim();
        if (!/^[+-]?[0-9]+(?:\.[0-9]+)?$/.test(text)) return null;
        const negative=text.startsWith('-');
        const [whole,fraction='']=text.replace(/^[+-]/,'').split('.');
        return {negative,whole,fraction};
    });
    if (parts.some(part=>part===null)) return null;
    const scale=Math.max(...parts.map(part=>part.fraction.length));
    let magnitude='0',negative=false;
    for (const part of parts) {
        const digits=integerDigits(part.whole+part.fraction.padEnd(scale,'0'));
        if (negative===part.negative) magnitude=addDigits(magnitude,digits);
        else {
            const comparison=compareDigits(magnitude,digits);
            if (comparison>=0) magnitude=subtractDigits(magnitude,digits);
            else { magnitude=subtractDigits(digits,magnitude); negative=part.negative; }
        }
        if (magnitude==='0') negative=false;
    }
    const absolute=magnitude.padStart(scale+1,'0');
    return (negative?'-':'')+(scale?absolute.slice(0,-scale)+'.'+absolute.slice(-scale):absolute);
};
export const stockRatio = (value,total) => stockNumber(value) == null || stockNumber(total) == null || Number(total)<=0 ? null : Number(value)/Number(total)*100;
/* OQ-08: interim completeness and a verified zero carry their own labels, never 'Source unverified'. */
export const stockStateLabel = state => ({complete:'Complete source',confirmed_zero:'Verified zero stock',interim:'Interim completeness',unverified:'Source unverified',missing:'No data',stale:'Source expired',not_trading:'Not yet trading',not_open:'Not open on this date'})[state] || 'Source unverified';
export const stockCoverageText = coverage => !coverage ? 'Source coverage is not available.'
    : `${coverage.completeBranches} of ${coverage.expectedBranches} trading ${coverage.expectedBranches===1?'showroom has':'showrooms have'} complete source coverage.${coverage.interimBranches?` ${coverage.interimBranches} of them ${coverage.interimBranches===1?'rests':'rest'} on interim completeness (today's fetch, no source manifest).`:''} ${coverage.coveredBranches} ${coverage.coveredBranches===1?'has':'have'} observed data. ${coverage.totalBranches-coverage.expectedBranches} ${coverage.totalBranches-coverage.expectedBranches===1?'is':'are'} not yet trading on this date.`;
/* U245 moved every stock export to a server-built XLSX (requireExport('stock')),
   which holds the one-snapshot invariant inside its own read. The client-side
   paging exporters that used to live here — stockExportPages, stockExportRows
   and stockExportColumns, plus their snapshotRows helper — had no production
   caller left and are deleted, so nothing suggests a second, weaker place to
   enforce it (CLEANUP-R2-G7-FU2). A client export, if one ever returns, should
   go through utils/csv.js fetchAllPages and the server's sourceVersion. */
