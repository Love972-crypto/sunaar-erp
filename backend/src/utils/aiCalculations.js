/* Deterministic scenarios only. Model text must never be the calculator. */
const DAY_MS = 86_400_000;
const failure = (message) => Object.assign(new Error(message), { status: 400, code: 'AI_CONTEXT_INVALID', expose: true });
export const aiFiniteNumber = (value) => {
    if (typeof value !== 'number' && typeof value !== 'string') return null;
    if (typeof value === 'string' && !value.trim()) return null;
    const number = Number(value);
    // Money is represented in rupees, so retain headroom for exact integer paisa.
    return Number.isFinite(number) && Math.abs(number) <= Number.MAX_SAFE_INTEGER / 100 ? number : null;
};
export const aiTodayIst = (now = new Date()) => {
    const date = now instanceof Date ? now : new Date(now);
    if (!Number.isFinite(date.getTime())) throw failure('Invalid calculation date.');
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(date);
};
export const aiMonthPeriod = (month, now = new Date()) => {
    if (typeof month !== 'string' || !/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)) throw failure('Choose a month in YYYY-MM format.');
    const [year, monthNumber] = month.split('-').map(Number);
    const from = `${month}-01`;
    const to = new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
    const today = aiTodayIst(now);
    return { month, from, to, today, through: today < from ? null : today > to ? to : today,
        status: today < from ? 'future' : today > to ? 'closed' : 'current' };
};

const money = (value) => Math.round((value + Number.EPSILON) * 100) / 100;

/** Remaining days are CALENDAR days including today. No assumed shop calendar,
 * conversion rate or average bill is fabricated. A supplied bill average must
 * be independently verified for the same permitted scope and period. */
export const calculateTargetEffort = ({
    month, target, actual, targetKind = 'absolute', coverageComplete = false,
    averageBill = null, averageBillVerified = false, now = new Date(),
} = {}) => {
    const period = aiMonthPeriod(month, now);
    const amount = aiFiniteNumber(target), achieved = aiFiniteNumber(actual);
    const base = {
        kind: 'absolute_target_effort', period, unit: 'INR', target: amount,
        actual: coverageComplete ? achieved : null, remaining: null, remainingDays: null,
        dailySales: null, dailyBills: null, status: 'unavailable',
        assumptions: ['Calendar days including today; showroom working days are not available.',
            'A daily-effort scenario is not a sales guarantee. Bills are not customers or calls.'],
    };
    if (targetKind !== 'absolute') return { ...base, status: 'ratio_target', target: null };
    if (amount === null || amount <= 0) return { ...base, status: 'no_target' };
    if (period.status === 'future') return { ...base, status: 'future_period', actual: null };
    if (!coverageComplete || achieved === null) return { ...base, status: 'incomplete_evidence', actual: null };
    const rawRemaining = Math.max(0, amount - achieved);
    if (aiFiniteNumber(rawRemaining) === null) return { ...base, status: 'incomplete_evidence' };
    const remaining = money(rawRemaining);
    const remainingDays = period.status === 'closed' ? 0
        : Math.round((Date.parse(`${period.to}T00:00:00Z`) - Date.parse(`${period.today}T00:00:00Z`)) / DAY_MS) + 1;
    if (period.status === 'closed') return { ...base, remaining, remainingDays, status: remaining > 0 ? 'period_closed' : 'achieved' };
    if (remaining === 0) return { ...base, remaining, remainingDays, dailySales: 0, status: 'achieved' };
    const average = aiFiniteNumber(averageBill);
    // Round required money UP to the next paisa so the daily scenario does not
    // promise the target using a rounded amount that sums below the shortfall.
    const dailySales = Math.ceil((remaining / remainingDays) * 100) / 100;
    return { ...base, remaining, remainingDays, dailySales,
        dailyBills: averageBillVerified && average !== null && average > 0
            ? Math.ceil(remaining / remainingDays / average) : null,
        status: 'ready' };
};

/** The selected period is server-owned context, but a month name carries digits
 * ("September 2026"). Without an approved placeholder the model either writes a
 * literal year — which grounding correctly rejects — or cannot name the period
 * at all. Publish it as a text fact so naming the month stays verifiable. */
export const formatAiMonthLabel = (month) => {
    if (typeof month !== 'string' || !/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)) throw failure('Choose a month in YYYY-MM format.');
    const [year, monthNumber] = month.split('-').map(Number);
    return new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
        .format(new Date(Date.UTC(year, monthNumber - 1, 1)));
};

export const formatAiFact = (value, unit = 'INR') => {
    const number = aiFiniteNumber(value);
    if (number === null) throw failure('Invalid evidence value.');
    if (unit === 'INR') return new Intl.NumberFormat('en-IN', {
        style: 'currency', currency: 'INR', maximumFractionDigits: 2,
    }).format(number);
    const formatted = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(number);
    return unit === '%' ? `${formatted}%` : unit === 'days' ? `${formatted} calendar days`
        : unit === 'bills' ? `${formatted} bills` : formatted;
};
