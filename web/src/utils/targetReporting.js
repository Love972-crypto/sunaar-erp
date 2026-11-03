/* Target reporting arithmetic shared by the Main, Sales and Achievement
 * dashboards. Display only: incentive and payout math never read this module.
 *
 * - Money is summed in integer paise (BigInt), so decimal strings such as
 *   '0.10' + '0.20' give exactly '0.30', and percentages are divided from the
 *   same integers. The web build targets es2018, so no BigInt literals.
 * - Unknown amounts stay null. They are never counted as zero.
 * - Overall achievement = Σ known actual ÷ Σ positive target over the same
 *   showrooms, never an average of percentages. The target is each head's
 *   base (first) tier (owner decision OQ-13, 14-Sep-2026). */

const ZERO = BigInt(0);
const ONE = BigInt(1);
const TWO = BigInt(2);
const TEN = BigInt(10);
const HUNDRED = BigInt(100);

const DECIMAL = /^([+-]?)(\d*)(?:\.(\d*))?$/;
const EXPONENT = /^[+-]?(?:\d+\.?\d*|\.\d+)e[+-]?\d+$/i;

const absolute = (value) => (value < ZERO ? -value : value);

/** Exact paise for a rupee amount (number or decimal string), rounded half
 *  away from zero at the third decimal; null when unknown or not a number. */
export function toPaise(value) {
    if (value == null || value === '' || typeof value === 'boolean' || typeof value === 'object') return null;
    if (typeof value === 'number' && !Number.isFinite(value)) return null;
    const text = String(value).trim();
    const match = DECIMAL.exec(text);
    if (!match || (!match[2] && !match[3])) {
        if (!EXPONENT.test(text)) return null;
        const number = Number(text);
        return Number.isFinite(number) ? BigInt(Math.round(number * 100)) : null;
    }
    const fraction = match[3] || '';
    const whole = BigInt(match[2] || '0');
    const cents = BigInt(`${fraction}00`.slice(0, 2));
    const roundUp = fraction.length > 2 && fraction[2] >= '5' ? ONE : ZERO;
    const magnitude = whole * HUNDRED + cents + roundUp;
    return match[1] === '-' ? -magnitude : magnitude;
}

/** Paise → rupee number for display and existing number-based callers. */
export const paiseToNumber = (paise) => (paise == null ? null : Number(paise) / 100);

/** Paise → exact decimal string with two places, e.g. '0.30' or '-12.05'. */
export function paiseToDecimal(paise) {
    if (paise == null) return null;
    const magnitude = absolute(paise);
    const rupees = (magnitude / HUNDRED).toString();
    const cents = (magnitude % HUNDRED).toString().padStart(2, '0');
    return `${paise < ZERO ? '-' : ''}${rupees}.${cents}`;
}

/** Σ of known paise values; null when none is known (strict: null when any is unknown). */
export function sumPaise(values, { strict = false } = {}) {
    let total = null;
    for (const value of values || []) {
        if (value == null) {
            if (strict) return null;
            continue;
        }
        total = (total ?? ZERO) + value;
    }
    return total;
}

/** Σ of money values as an exact decimal string; unknown values are skipped
 *  (or make the whole sum null with { strict: true }). */
export const sumMoney = (values, options) => paiseToDecimal(sumPaise((values || []).map(toPaise), options));

/** numerator ÷ denominator × 100, rounded half away from zero; null unless the
 *  numerator is known and the denominator is positive. Accepts paise (bigint). */
export function ratioPercent(numerator, denominator, decimals = 1) {
    if (numerator == null || denominator == null || denominator <= ZERO) return null;
    const scale = TEN ** BigInt(decimals);
    const scaled = absolute(numerator) * HUNDRED * scale;
    const rounded = (TWO * scaled + denominator) / (TWO * denominator);
    const signed = numerator < ZERO ? -rounded : rounded;
    return Number(signed) / Number(scale);
}

/** Share of `part` in `whole` for money values (numbers or decimal strings). */
export const moneyShare = (part, whole, decimals = 1) => ratioPercent(toPaise(part), toPaise(whole), decimals);

const headOf = (row, slug) => row?.heads?.[slug] || null;

/** True when a head has any saved target, whatever its current value. */
export function isTargetConfigured(head) {
    if (!head) return false;
    return head.state === 'set'
        || (Array.isArray(head.tiers) && head.tiers.length > 0)
        || head.target != null
        || head.base_target != null
        || (Boolean(head.is_ratio) && head.param != null);
}

/** Base (first) tier target. A server-supplied base_target wins, including an
 *  explicit null; otherwise the tier with the lowest tier number, otherwise
 *  the head's single target. */
export function baseTarget(head) {
    if (!head) return null;
    if (Object.hasOwn(head, 'base_target')) return head.base_target ?? null;
    const tiers = Array.isArray(head.tiers) ? head.tiers.filter((tier) => tier && tier.tier != null) : [];
    if (tiers.length) {
        const first = tiers.reduce((lowest, tier) => (Number(tier.tier) < Number(lowest.tier) ? tier : lowest));
        return first.target ?? null;
    }
    return head.target ?? null;
}

/** The base tier record for display (null when the head has no tiers). */
export function baseTier(head) {
    const tiers = Array.isArray(head?.tiers) ? head.tiers.filter((tier) => tier && tier.tier != null) : [];
    if (!tiers.length) return null;
    return tiers.reduce((lowest, tier) => (Number(tier.tier) < Number(lowest.tier) ? tier : lowest));
}

/** A head's achievement against its base tier; null when unknown or untargeted. */
export function headAchievement(head) {
    if (!head || head.pending) return null;
    return ratioPercent(toPaise(head.actual), toPaise(baseTarget(head)));
}

/** targeted = positive base target; included = targeted with a known actual. */
export function targetCoverage(stores, slug) {
    let targeted = 0;
    let included = 0;
    for (const row of stores || []) {
        const head = headOf(row, slug);
        const target = toPaise(baseTarget(head));
        if (target == null || target <= ZERO) continue;
        targeted += 1;
        if (toPaise(head.actual) != null) included += 1;
    }
    return { targeted, included, excluded: targeted - included };
}

/** '2 of 3 targeted showrooms · 1 without actual records'. */
export function describeTargetCoverage({ targeted = 0, included = 0, excluded = 0 } = {}) {
    if (!targeted) return 'No showroom has a positive target';
    const base = `${included} of ${targeted} targeted showroom${targeted === 1 ? '' : 's'}`;
    return excluded > 0 ? `${base} · ${excluded} without actual records` : base;
}

/** Every ratio pairs its own known numerator and denominator before summing. */
export function summarizeTargetHead(stores, previous, slug) {
    const rows = stores || [];
    const actualPaise = sumPaise(rows.map((row) => toPaise(headOf(row, slug)?.actual)));
    const included = rows.filter((row) => {
        const head = headOf(row, slug);
        const target = toPaise(baseTarget(head));
        return toPaise(head?.actual) != null && target != null && target > ZERO;
    });
    const targetActualPaise = sumPaise(included.map((row) => toPaise(headOf(row, slug).actual)));
    const targetPaise = sumPaise(included.map((row) => toPaise(baseTarget(headOf(row, slug)))));

    const mixed = rows.filter((row) => toPaise(headOf(row, slug)?.actual) != null && toPaise(headOf(row, 'sale')?.actual) != null);
    const mix = ratioPercent(
        sumPaise(mixed.map((row) => toPaise(headOf(row, slug).actual))),
        sumPaise(mixed.map((row) => toPaise(headOf(row, 'sale').actual))),
    );

    const previousById = new Map((previous || []).map((row) => [String(row.branch_id), row]));
    const comparable = previous == null ? [] : rows.filter((row) => toPaise(headOf(row, slug)?.actual) != null
        && previousById.has(String(row.branch_id))
        && toPaise(headOf(previousById.get(String(row.branch_id)), slug)?.actual) != null);
    const currentComparable = sumPaise(comparable.map((row) => toPaise(headOf(row, slug).actual)));
    const previousComparable = sumPaise(comparable.map((row) => toPaise(headOf(previousById.get(String(row.branch_id)), slug).actual)));

    return {
        actual: paiseToNumber(actualPaise),
        targetActual: paiseToNumber(targetActualPaise),
        target: paiseToNumber(targetPaise),
        actualExact: paiseToDecimal(actualPaise),
        targetActualExact: paiseToDecimal(targetActualPaise),
        targetExact: paiseToDecimal(targetPaise),
        achievement: ratioPercent(targetActualPaise, targetPaise),
        targetBasis: 'base_tier',
        mix,
        isRatio: rows.some((row) => headOf(row, slug)?.is_ratio),
        /* Legacy name kept for existing callers: showrooms with BOTH a known
           actual and a positive target (the included count). */
        targetedShowrooms: included.length,
        coverage: targetCoverage(rows, slug),
        comparedShowrooms: comparable.length,
        momPct: currentComparable != null && previousComparable != null && previousComparable > ZERO
            ? ratioPercent(currentComparable - previousComparable, previousComparable) : null,
    };
}

/** Target shortfall and the daily run-rate needed to close it.
 *  null when the target is not positive or the actual is unknown. A met target
 *  gives shortfall 0 and run-rate 0; without remaining days the run-rate is null. */
export function shortfallRunRate(target, actual, remainingDays) {
    const targetPaise = toPaise(target);
    const actualPaise = toPaise(actual);
    if (targetPaise == null || targetPaise <= ZERO || actualPaise == null) return null;
    const gap = targetPaise - actualPaise;
    const shortfallPaise = gap > ZERO ? gap : ZERO;
    const days = Number(remainingDays);
    const hasDays = Number.isInteger(days) && days > 0;
    let runRatePaise = null;
    if (shortfallPaise === ZERO) runRatePaise = ZERO;
    else if (hasDays) {
        const divisor = BigInt(days);
        runRatePaise = (TWO * shortfallPaise + divisor) / (TWO * divisor);
    }
    return {
        shortfall: paiseToNumber(shortfallPaise),
        shortfallExact: paiseToDecimal(shortfallPaise),
        runRate: paiseToNumber(runRatePaise),
        runRateExact: paiseToDecimal(runRatePaise),
        remainingDays: hasDays ? days : null,
        met: shortfallPaise === ZERO,
    };
}

const MONTH = /^(\d{4})-(\d{2})$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
/* setUTCFullYear, because Date.UTC maps years 0-99 to 1900-1999. */
const daysInMonth = (year, month) => {
    const end = new Date(0);
    end.setUTCFullYear(year, month, 0);
    return end.getUTCDate();
};

/** IST business days left in a target month, counting today (its sales are
 *  still open): the running month → today…month end; a past month → 0; a
 *  future month → every day of it; malformed input → null. */
export function remainingTargetDays(month, todayYmd) {
    const target = MONTH.exec(String(month || ''));
    const today = DAY.exec(String(todayYmd || ''));
    if (!target || !today) return null;
    const year = Number(target[1]);
    const monthNumber = Number(target[2]);
    if (monthNumber < 1 || monthNumber > 12) return null;
    const length = daysInMonth(year, monthNumber);
    const current = `${today[1]}-${today[2]}`;
    if (month < current) return 0;
    if (month > current) return length;
    return length - Number(today[3]) + 1;
}

/** From Nov 2026 a showroom's Sale counts Gold Plain + Diamond + Antique / PJWS
 *  and only the Others categories the month includes (server
 *  metadata.storeSaleScope). Returns the dashboard sentence, or null before
 *  the rule. When last month counted every line, the comparison says so. */
export function saleScopeNote(scope, previousScope) {
    if (!scope?.applied) return null;
    const others = Array.isArray(scope.includedOthers) ? scope.includedOthers : [];
    const base = others.length
        ? `Sale counts Gold Plain, Diamond and Antique / PJWS plus ${others.length === 1 ? 'one Others category' : `${others.length} Others categories`} (${others.join(', ')}).`
        : 'Sale counts Gold Plain, Diamond and Antique / PJWS only; Others are not counted.';
    const mixed = previousScope && !previousScope.applied
        ? ' Last month counted every sale line, so the comparison is not like for like.'
        : '';
    return base + mixed;
}
