/** Last 13 calendar months (YYYY-MM), newest last — for empty showroom grid headers. */
export const last13MonthKeys = () => {
    const keys = [];
    const d = new Date();
    for (let i = 0; i < 13; i++) {
        keys.unshift(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
        d.setMonth(d.getMonth() - 1);
    }
    return keys;
};

export const resolveGridMonths = (months) =>
    (months?.length ? months : last13MonthKeys());

/** Inclusive calendar bounds for a YYYY-MM month key. */
export const monthDateRange = (monthKey) => {
    const [y, m] = String(monthKey).split('-').map(Number);
    const lastDay = new Date(y, m, 0).getDate();
    const mm = String(m).padStart(2, '0');
    return {
        from: `${y}-${mm}-01`,
        to:   `${y}-${mm}-${String(lastDay).padStart(2, '0')}`,
    };
};

/** Showroom rows for one month from branchTrendGrid payload. */
export const showroomRowsForMonth = (grid, monthKey) =>
    (grid?.rows || [])
        .map((b) => {
            const cell = (b.monthly || []).find((x) => x.month === monthKey);
            return {
                code:   b.code,
                name:   b.name,
                value:  cell?.value  || 0,
                pieces: cell?.pieces || 0,
                bills:  cell?.bills  || 0,
            };
        })
        .filter((r) => r.value > 0 || r.pieces > 0)
        .sort((a, b) => b.value - a.value);
