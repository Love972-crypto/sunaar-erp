/**
 * Compact, digit-first breakdown for dense dashboard cells.
 *
 * Each item must provide a visible label and value. Colour is optional
 * and is only a secondary cue; the numbers remain understandable without it.
 */
export const MetricSplit = ({
    items = [],
    className = '',
    ariaLabel = 'Metric breakdown',
    emptyText = '—',
}) => {
    const visible = items.filter((item) => (
        item
        && item.value !== null
        && item.value !== undefined
        && item.value !== ''
    ));
    const classes = ['metric-split', className].filter(Boolean).join(' ');

    if (!visible.length) {
        return <span className={`${classes} metric-split--empty`}>{emptyText}</span>;
    }

    return (
        <span className={classes} role="list" aria-label={ariaLabel}>
            {visible.map((item, index) => (
                <span
                    key={item.key ?? item.label ?? index}
                    className="metric-split__item"
                    role="listitem"
                    title={item.title}
                >
                    {item.color && (
                        <span
                            className="metric-split__dot"
                            style={{ '--metric-split-color': item.color }}
                            aria-hidden
                        />
                    )}
                    <span className="metric-split__label">{item.label}</span>
                    <strong className="metric-split__value">{item.value}</strong>
                </span>
            ))}
        </span>
    );
};

export default MetricSplit;
