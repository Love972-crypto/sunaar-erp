export const MobileDataCard = ({
    title,
    meta,
    fields = [],
    actions,
    selected = false,
    selectable = false,
    selectionDisabled = false,
    onSelect,
    selectionLabel = 'Select record',
    className = '',
}) => (
    <article className={['mobile-data-card', selected ? 'is-selected' : '', className].filter(Boolean).join(' ')}>
        <header className="mobile-data-card__head">
            {selectable && (
                <label className="mobile-data-card__select">
                    <input
                        type="checkbox"
                        checked={selected}
                        disabled={selectionDisabled}
                        onChange={(event) => onSelect?.(event.target.checked)}
                    />
                    <span className="sr-only">{selectionLabel}</span>
                </label>
            )}
            <div className="mobile-data-card__identity">
                <div className="mobile-data-card__title">{title}</div>
                {meta && <div className="mobile-data-card__meta">{meta}</div>}
            </div>
        </header>
        {fields.length > 0 && (
            <dl className="mobile-data-card__list">
                {fields.map((field) => (
                    <div className="mobile-data-card__row" key={field.key || field.label}>
                        <dt>{field.label}</dt>
                        <dd>{field.value ?? '-'}</dd>
                    </div>
                ))}
            </dl>
        )}
        {actions && <footer className="mobile-data-card__actions">{actions}</footer>}
    </article>
);

export default MobileDataCard;
