import { useId } from 'react';
import { SearchableSelect } from '../ui/SearchableSelect.jsx';

/* `optionsError`, `optionsErrorLabel` and `onRetryOptions` flow through
   ...selectProps to SearchableSelect: pass them when the option list comes from
   a request that can fail, so a broken fetch reads as a failure with a Retry
   rather than "No matches." */
export const AppDropdown = ({
    id,
    label,
    hint,
    error,
    required = false,
    multiple = false,
    searchable = true,
    className = '',
    ...selectProps
}) => {
    const generatedId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
    const controlId = id || `app-dropdown-${generatedId}`;
    const labelId = label ? `${controlId}-label` : undefined;
    const hintId = hint && !error ? `${controlId}-hint` : undefined;
    const errorId = error ? `${controlId}-error` : undefined;
    const describedBy = [selectProps['aria-describedby'], hintId]
        .filter(Boolean)
        .join(' ') || undefined;

    return (
        <div className={[
            'app-field app-dropdown-field',
            error ? 'is-error' : '',
            selectProps.disabled ? 'is-disabled' : '',
            className,
        ].filter(Boolean).join(' ')}>
            {label && (
                <label id={labelId} className="app-field__label" htmlFor={controlId}>
                    {label}
                    {required && <span aria-hidden> *</span>}
                </label>
            )}
            <SearchableSelect
                {...selectProps}
                id={controlId}
                multi={multiple}
                searchable={searchable}
                error={error}
                errorId={errorId}
                required={required}
                ariaLabel={selectProps['aria-label']}
                ariaLabelledBy={labelId || selectProps['aria-labelledby']}
                ariaDescribedBy={describedBy}
                searchAriaLabel={selectProps.searchAriaLabel
                    || (typeof label === 'string' ? `Search ${label}` : undefined)}
            />
            {hint && !error && <p id={hintId} className="app-field__hint">{hint}</p>}
        </div>
    );
};

export default AppDropdown;
