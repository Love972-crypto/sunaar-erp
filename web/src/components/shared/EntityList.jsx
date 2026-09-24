import { IconX } from '../ui/Icons.jsx';

const selectedLabel = (section, value) => {
    if (typeof section.formatValue === 'function') return section.formatValue(value);
    return section.options?.find((option) => option.value === value)?.label || value;
};

export const EntityToolbar = ({
    search,
    actions,
    className = '',
    children,
}) => (
    <div className={['entity-toolbar', className].filter(Boolean).join(' ')}>
        {search && <div className="entity-toolbar__search">{search}</div>}
        <div className="entity-toolbar__actions">
            {children}
            {actions}
        </div>
    </div>
);

export const EntityActiveFilters = ({
    groups = [],
    label = 'Active',
    className = '',
}) => {
    const total = groups.reduce((sum, group) => sum + (Array.isArray(group.selected) ? group.selected.length : 0), 0);
    if (total === 0) return null;

    const clearAll = () => groups.forEach((group) => group.onChange?.([]));

    return (
        <div className={['entity-active-filters', className].filter(Boolean).join(' ')}>
            <span className="entity-active-filters__label">{label}</span>
            {groups.flatMap((group) => (group.selected || []).map((value) => (
                <span key={`${group.key || group.label}-${value}`} className="entity-active-filters__chip">
                    <span className="entity-active-filters__kind">{group.shortLabel || group.label}</span>
                    {selectedLabel(group, value)}
                    <button
                        type="button"
                        onClick={() => group.onChange?.((group.selected || []).filter((item) => item !== value))}
                        aria-label={`Remove ${group.label} ${selectedLabel(group, value)}`}
                    >
                        <IconX size={10} />
                    </button>
                </span>
            )))}
            <button
                type="button"
                className="entity-active-filters__clear"
                onClick={clearAll}
            >
                Clear all
            </button>
        </div>
    );
};

export const EntityEmptyState = ({
    title,
    hint,
    action,
    className = '',
}) => (
    <div className={['entity-empty', className].filter(Boolean).join(' ')}>
        <p className="entity-empty__title">{title}</p>
        {hint && <p className="entity-empty__hint">{hint}</p>}
        {action}
    </div>
);

export const EntitySkeletonList = ({
    count = 5,
    className = '',
}) => (
    <div className={['entity-skeleton', className].filter(Boolean).join(' ')} aria-hidden>
        {Array.from({ length: count }).map((_, index) => (
            <div key={index} className="entity-skeleton__card" />
        ))}
    </div>
);
