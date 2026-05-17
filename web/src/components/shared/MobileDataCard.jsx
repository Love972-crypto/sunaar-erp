export const MobileDataCard = ({
    title,
    meta,
    fields = [],
    actions,
    className = '',
}) => (
    <article className={['mobile-data-card', className].filter(Boolean).join(' ')}>
        <header className="mobile-data-card__head">
            <div className="mobile-data-card__title">{title}</div>
            {meta && <div className="mobile-data-card__meta">{meta}</div>}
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
