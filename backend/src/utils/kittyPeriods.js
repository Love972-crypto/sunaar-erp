/** Canonical Kitty period bounds: floor(days/K), with remainder days on the
 * last windows. Pure; shared by sync and read-only coverage diagnostics. */
export const computePeriodWindows = (yyyyMM, K) => {
    const [y, m] = yyyyMM.split('-').map(Number);
    const total = new Date(y, m, 0).getDate();
    const k = Math.max(1, Math.min(Math.trunc(Number(K) || 1), total));
    const base = Math.floor(total / k);
    const rem = total - base * k;
    const windows = [];
    let day = 1;
    for (let i = 1; i <= k; i++) {
        const len = base + (i > k - rem ? 1 : 0);
        const from = day, to = Math.min(total, day + len - 1);
        windows.push({ no: i, from, to, days: to - from + 1,
            start: `${yyyyMM}-${String(from).padStart(2, '0')}`, end: `${yyyyMM}-${String(to).padStart(2, '0')}` });
        day = to + 1;
    }
    return windows;
};
