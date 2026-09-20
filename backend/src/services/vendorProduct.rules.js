// Catalog availability is a reported nonnegative count; order quantities stay positive.
export const catalogNumber = (value, { integer = false, min = 0, max = Number.MAX_SAFE_INTEGER } = {}) => {
    if (typeof value !== 'number' && typeof value !== 'string') return NaN;
    if (typeof value === 'string' && !(integer ? /^\d+$/ : /^(?:\d+(?:\.\d*)?|\.\d+)$/).test(value.trim())) return NaN;
    const number = Number(value);
    return Number.isFinite(number) && number >= min && number <= max
        && (!integer || Number.isSafeInteger(number)) ? number : NaN;
};

export const catalogPieces = (value) => catalogNumber(value, { integer: true, max: 2147483647 });
