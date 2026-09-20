/** Keep every period slot; absent observations never become a measured zero. */
export function salesTrendGeometry(data, { xKey = 'date', width = 800, height = 220, preserveMissing = false } = {}) {
    const sorted = [...(data || [])].sort((a, b) => String(a[xKey]).localeCompare(String(b[xKey])));
    const left = 56, right = 28, top = 16, bottom = 36;
    const innerWidth = Math.max(0, width - left - right), innerHeight = height - top - bottom;
    const number = value => preserveMissing && (value == null || value === '' || !Number.isFinite(Number(value))) ? null : Number(value) || 0;
    const values = sorted.map(row => number(row.value)).filter(value => value !== null);
    const stats = values.length ? { min: Math.min(...values), max: Math.max(...values), avg: values.reduce((a, b) => a + b, 0) / values.length } : null;
    const min = preserveMissing ? Math.min(stats?.min ?? 0, 0) : 0;
    const max = preserveMissing ? Math.max(stats?.max ?? 0, min === 0 ? 1 : 0) : Math.max(stats?.max ?? 0, 1);
    const y = value => top + innerHeight - ((value - min) / (max - min)) * innerHeight;
    const baseY = y(0);
    const points = sorted.map((row, i) => {
        const value = number(row.value);
        return { ...row, x: left + (sorted.length > 1 ? i / (sorted.length - 1) * innerWidth : innerWidth / 2),
            y: value === null ? null : y(value), xv: row[xKey], value, bills: number(row.bills),
            pieces: number(row.pieces), avgTicket: number(row.avgTicket), byCategory: row.byCategory || [] };
    });
    const segments = [];
    let current = [];
    for (const point of points) {
        if (point.value === null) { if (current.length) segments.push(current); current = []; }
        else current.push(point);
    }
    if (current.length) segments.push(current);
    const path = segment => segment.map((point, i) => `${i ? 'L' : 'M'}${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join(' ');
    return { sorted, points, stats, baseY, innerWidth,
        linePath: segments.map(path).join(' '),
        areaPath: segments.map(segment => `${path(segment)} L ${segment.at(-1).x.toFixed(1)} ${baseY} L ${segment[0].x.toFixed(1)} ${baseY} Z`).join(' '),
        yTicks: [1, .75, .5, .25, 0].map(ratio => { const value = min + (max - min) * ratio; return { v: value, y: y(value) }; }),
    };
}
