/* The rupees behind the stock percentages (restored 25-Sep-2026 from the
   pre-batch-18 tables, RESTORE_LIST SK-01 / SK-02 / SKC-01 / SKC-02).

   The old tables carried these amounts in cell tooltips; the card layout
   dropped them, so a reader saw "Dead 365+ d: 12.4% by weight" but not how
   many rupees sit there. Each part keeps the compact amount on screen and the
   exact source amount (decimal carry included) for a title. An unknown
   amount reads No data, never ₹0; a real ₹0 stays ₹0.

   A total over categories is the plain sum of the amounts shown. When some
   category's amount is unknown the total adds the known ones and names how
   many of the categories it covers. Pure functions (web/test/stock-money-model). */
import { MISSING, formatMoney } from '../../anvatrix/format.js';
import {
    stockCsvNumber,
    stockDecimalSum,
    stockMoneyTitle,
    stockNumber,
    stockNumberLabel,
    stockPercentLabel,
} from '../../utils/stockReporting.js';

const known = (value) => stockNumber(value) != null;

/* { text, title }: "₹12.3L" with "₹12,34,567.89" behind it, or No data. */
export const moneyPart = (value) => (known(value)
    ? { text: formatMoney(value, { compact: true }), title: stockMoneyTitle(value) }
    : { text: MISSING.noData, title: null });

/* A weight, carat or piece count compacted from 1,000 ("12.35K g") or
   rounded to its digits ("2.35 g" for 2.345678) keeps the exact source digits
   for a title, as the pre-batch-18 cells did; one shown in full needs none. */
const compactMeasure = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 2 });
export const measurePart = (value, suffix = '', digits = 0) => {
    if (!known(value)) return { text: MISSING.noData, title: null };
    const compact = Math.abs(Number(value)) >= 1000;
    const shown = compact ? compactMeasure.format(Number(value)) : stockNumberLabel(value, digits);
    const withUnit = (text) => (suffix ? `${text} ${suffix}` : text);
    const exact = stockCsvNumber(value);
    return { text: withUnit(shown), title: exact === shown ? null : withUnit(exact) };
};

/* Sum of the known amounts, with how many of them were known. */
export const partialMoneySum = (values = []) => {
    const list = Array.isArray(values) ? values : [];
    const knownValues = list.filter(known);
    return {
        value: knownValues.length ? stockDecimalSum(knownValues) : null,
        known: knownValues.length,
        count: list.length,
    };
};
export const coverageSuffix = (sum, unitWord = 'categories') => (
    sum && sum.known > 0 && sum.known < sum.count ? ` (${sum.known} of ${sum.count} ${unitWord})` : ''
);
/* A partialMoneySum as a money part plus what it covers ("₹2.19", " (3 of 4 categories)"). */
export const sumMoneyPart = (sum, unitWord = 'categories') => ({
    ...moneyPart(sum?.value),
    suffix: coverageSuffix(sum, unitWord),
});

/* Age-mix parts: "Dead 365+ d: 12.4% by weight" plus the bucket's rupees.
   `buckets[key]` carries { pct, value } and, for a total, `sum` (a
   partialMoneySum) so a partial amount says what it covers. null when no
   bucket was reported at all. */
export const ageMixParts = (buckets, bucketDefs, basis = 'weight') => {
    const safe = buckets || {};
    if (!bucketDefs.some((bucket) => safe[bucket.key])) return null;
    return bucketDefs.map((bucket) => {
        const entry = safe[bucket.key] || {};
        const money = moneyPart(entry.sum ? entry.sum.value : entry.value);
        return {
            key: bucket.key,
            text: `${bucket.label} ${bucket.range}: ${stockPercentLabel(stockNumber(entry.pct))} by ${basis}`,
            money: { ...money, suffix: entry.sum ? coverageSuffix(entry.sum) : '' },
        };
    });
};
export const ageMixText = (parts) => (parts
    ? parts.map((part) => `${part.text} · ${part.money.text}${part.money.suffix}`).join(' · ')
    : MISSING.noData);

/* Fresh / Aging / Dead health parts, each with its rupees. Once any part is
   known all three are listed, so a missing one reads "Fresh No data" (money
   null) and never looks like 0; null when nothing is known at all. */
const HEALTH = [
    { key: 'fresh', label: 'Fresh', pct: 'freshPct', value: 'freshValue' },
    { key: 'aging', label: 'Aging', pct: 'agingPct', value: 'agingValue' },
    { key: 'dead', label: 'Dead', pct: 'deadPct', value: 'deadValue' },
];
export const healthParts = (row) => {
    const partKnown = (part) => known(row?.[part.pct]) || known(row?.[part.value]);
    if (!HEALTH.some(partKnown)) return null;
    return HEALTH.map((part) => ({
        key: part.key,
        text: `${part.label} ${stockPercentLabel(stockNumber(row[part.pct]))}`,
        money: partKnown(part) ? moneyPart(row[part.value]) : null,
    }));
};
export const healthText = (parts) => (parts
    ? parts.map((part) => (part.money ? `${part.text} (${part.money.text})` : part.text)).join(' · ')
    : MISSING.noData);
