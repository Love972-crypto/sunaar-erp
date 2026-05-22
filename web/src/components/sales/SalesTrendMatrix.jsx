const toNumber = (value) => {
    const n = Number(value || 0);
    return Number.isFinite(n) ? n : 0;
};

const activate = (event, onSelect, row) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    onSelect?.(row);
};

const accentForRank = (rank = 1) => {
    const accents = ['var(--sapphire)', 'var(--emerald)', 'var(--gold-deep)', 'var(--ruby)'];
    return accents[(Math.max(rank, 1) - 1) % accents.length];
};

export const SalesTrendMatrix = ({
    rows = [],
    getKey,
    titleFor,
    valueFor,
    valueLabelFor,
    scaleLabelFor,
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
    const rangeTotal = values.reduce((acc, value) => acc + value, 0);
    const sortedKeys = [...visibleRows]
        .sort((a, b) => Math.abs(toNumber(valueFor?.(b))) - Math.abs(toNumber(valueFor?.(a))))
        .map((row, index) => [getKey?.(row), index + 1]);
    const rankMap = new Map(sortedKeys);
    const maxRow = visibleRows.find((row) => Math.abs(toNumber(valueFor?.(row))) === maxValue) || visibleRows[0];
    const minRow = visibleRows.find((row) => Math.abs(toNumber(valueFor?.(row))) === minValue) || visibleRows[visibleRows.length - 1];
    const scaleLabel = (value) => scaleLabelFor?.(value) || `${Math.round((value / maxValue) * 100)}%`;
    const axisTicks = [maxValue, maxValue * 0.75, maxValue * 0.5, maxValue * 0.25, 0];

    if (!visibleRows.length) {
        return <div className="sales-trend-matrix-empty">{emptyLabel}</div>;
    }

    return (
        <>
            <div className="sales-trend-chart" aria-label="Sales bar chart">
                <div className="sales-trend-chart__head">
                    <strong>Bar chart</strong>
                    <span>
                        Peak {titleFor?.(maxRow)} {valueLabelFor?.(maxRow)} / Low {titleFor?.(minRow)} {valueLabelFor?.(minRow)}
                    </span>
                </div>
                <div className="sales-bar-chart" aria-label="Sales bar chart">
                    <div className="sales-bar-chart__axis" aria-hidden="true">
                        {axisTicks.map((tick, index) => (
                            <span key={`${tick}-${index}`}>{scaleLabel(tick)}</span>
                        ))}
                    </div>
                    <div
                        className="sales-bar-chart__stage"
                        style={{ '--sales-chart-min': `${Math.max(visibleRows.length * 6.5, 40)}rem` }}
                    >
                        <div className="sales-bar-chart__grid" aria-hidden="true">
                            <span />
                            <span />
                            <span />
                            <span />
                            <span />
                        </div>
                        <div className="sales-bar-chart__bars" role="list">
                            {visibleRows.map((row) => {
                                const key = getKey?.(row);
                                const value = Math.abs(toNumber(valueFor?.(row)));
                                const rank = rankMap.get(key) || 1;
                                const share = Math.max(0, Math.min(100, (value / maxValue) * 100));
                                const active = !!isActive?.(row);

                                return (
                                    <article
                                        key={`bar-${key}`}
                                        role="button"
                                        tabIndex={0}
                                        aria-label={`${titleFor?.(row)} ${valueLabelFor?.(row)} ${metaFor?.(row)}`}
                                        className={`sales-bar-chart__item${active ? ' is-active' : ''}`}
                                        style={{
                                            '--sales-bar-height': `${value > 0 ? Math.max(8, share) : 0}%`,
                                            '--sales-card-accent': accentForRank(rank),
                                        }}
                                        onClick={() => onSelect?.(row)}
                                        onKeyDown={(event) => activate(event, onSelect, row)}
                                        title={active ? 'Collapse breakdown' : 'Open breakdown'}
                                    >
                                        <span className="sales-bar-chart__value">
                                            <strong>{valueLabelFor?.(row)}</strong>
                                            <em>{rangeTotal > 0 ? `${((value / rangeTotal) * 100).toFixed(1)}% sales` : '0% sales'}</em>
                                        </span>
                                        <span className="sales-bar-chart__bar" aria-hidden="true">
                                            <i />
                                        </span>
                                        <span className="sales-bar-chart__label">
                                            <strong>{titleFor?.(row)}</strong>
                                            <em>{noteFor?.(row)}</em>
                                        </span>
                                    </article>
                                );
                            })}
                        </div>
                    </div>
                </div>
            </div>
        </>
    );
};

export default SalesTrendMatrix;
