const toNumber = (value) => {
    const n = Number(value || 0);
    return Number.isFinite(n) ? n : 0;
};

const activate = (event, onSelect, row) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    onSelect?.(row);
};

export const SalesTrendMatrix = ({
    rows = [],
    getKey,
    titleFor,
    valueFor,
    valueLabelFor,
    metaFor,
    noteFor,
    onSelect,
    isActive,
    emptyLabel = 'No trend data.',
    limit = 14,
}) => {
    const visibleRows = rows.slice(0, limit);
    const values = visibleRows.map((row) => Math.abs(toNumber(valueFor?.(row))));
    const maxValue = Math.max(...values, 1);
    const minValue = Math.min(...values, maxValue);
    const sortedKeys = [...visibleRows]
        .sort((a, b) => Math.abs(toNumber(valueFor?.(b))) - Math.abs(toNumber(valueFor?.(a))))
        .map((row, index) => [getKey?.(row), index + 1]);
    const rankMap = new Map(sortedKeys);
    const chartRows = [...visibleRows].reverse();
    const chartRange = Math.max(maxValue - minValue, 1);
    const chartPoints = chartRows.map((row, index) => {
        const value = Math.abs(toNumber(valueFor?.(row)));
        const x = chartRows.length <= 1 ? 50 : (index / (chartRows.length - 1)) * 100;
        const y = 38 - ((value - minValue) / chartRange) * 30;
        return `${x.toFixed(2)},${y.toFixed(2)}`;
    }).join(' ');
    const maxRow = visibleRows.find((row) => Math.abs(toNumber(valueFor?.(row))) === maxValue) || visibleRows[0];
    const minRow = visibleRows.find((row) => Math.abs(toNumber(valueFor?.(row))) === minValue) || visibleRows[visibleRows.length - 1];

    if (!visibleRows.length) {
        return <div className="sales-trend-matrix-empty">{emptyLabel}</div>;
    }

    return (
        <>
            <div className="sales-trend-chart" aria-label="Trend line">
                <div className="sales-trend-chart__head">
                    <strong>Trend signal</strong>
                    <span>
                        Peak {titleFor?.(maxRow)} {valueLabelFor?.(maxRow)} / Low {titleFor?.(minRow)} {valueLabelFor?.(minRow)}
                    </span>
                </div>
                <svg viewBox="0 0 100 44" preserveAspectRatio="none" role="img" aria-label="Sales value line chart">
                    <polyline className="sales-trend-chart__area" points={`0,42 ${chartPoints} 100,42`} />
                    <polyline className="sales-trend-chart__line" points={chartPoints} />
                </svg>
            </div>
            <div className="sales-trend-matrix" role="list">
                {visibleRows.map((row) => {
                    const key = getKey?.(row);
                    const value = toNumber(valueFor?.(row));
                    const share = Math.max(0, Math.min(100, (Math.abs(value) / maxValue) * 100));
                    const active = !!isActive?.(row);

                    return (
                        <article
                            key={key}
                            role="button"
                            tabIndex={0}
                            className={`sales-trend-card${active ? ' is-active' : ''}`}
                            onClick={() => onSelect?.(row)}
                            onKeyDown={(event) => activate(event, onSelect, row)}
                            title={active ? 'Collapse breakdown' : 'Open breakdown'}
                        >
                            <span className="sales-trend-card__head">
                                <strong>{titleFor?.(row)}</strong>
                                <span>{noteFor?.(row)}</span>
                            </span>
                            <span className="sales-trend-card__value">{valueLabelFor?.(row)}</span>
                            <span className="sales-trend-card__meta">{metaFor?.(row)}</span>
                            <span className="sales-trend-card__numbers">
                                <span><b>Rank</b><strong>#{rankMap.get(key) || '-'}</strong></span>
                                <span><b>Peak</b><strong>{share.toFixed(0)}%</strong></span>
                            </span>
                        </article>
                    );
                })}
            </div>
        </>
    );
};

export default SalesTrendMatrix;
