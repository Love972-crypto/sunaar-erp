import { AppCheckbox } from './AppCheckbox.jsx';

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
                /* CLEANUP-R3-G2-FU4: the shared checkbox in its `inline` variant,
                   because .mobile-data-card__select is already the clickable
                   <label> and the 44px hit area — a wrapped AppCheckbox would
                   nest one label inside another. */
                <label className="mobile-data-card__select">
                    <AppCheckbox
                        inline
                        checked={selected}
                        disabled={selectionDisabled}
                        onChange={(checked) => onSelect?.(checked)}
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
