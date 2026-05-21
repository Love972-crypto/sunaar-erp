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
    const maxValue = Math.max(...visibleRows.map((row) => Math.abs(toNumber(valueFor?.(row)))), 1);

    if (!visibleRows.length) {
        return <div className="sales-trend-matrix-empty">{emptyLabel}</div>;
    }

    return (
        <div className="sales-trend-matrix" role="list">
            {visibleRows.map((row) => {
                const key = getKey?.(row);
                const value = toNumber(valueFor?.(row));
                const share = Math.max(4, Math.min(100, (Math.abs(value) / maxValue) * 100));
                const active = !!isActive?.(row);

                return (
                    <article
                        key={key}
                        role="button"
                        tabIndex={0}
                        className={`sales-trend-card${active ? ' is-active' : ''}`}
                        style={{ '--sales-trend-share': `${share}%` }}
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
                        <span className="sales-trend-card__bar" aria-hidden>
                            <span />
                        </span>
                    </article>
                );
            })}
        </div>
    );
};

export default SalesTrendMatrix;
