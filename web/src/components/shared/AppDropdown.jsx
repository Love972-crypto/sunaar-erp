import { SearchableSelect } from '../ui/SearchableSelect.jsx';

export const AppDropdown = ({
    label,
    hint,
    error,
    required = false,
    multiple = false,
    className = '',
    ...selectProps
}) => (
    <div className={['app-field app-dropdown-field', error ? 'is-error' : '', className].filter(Boolean).join(' ')}>
        {label && (
            <span className="app-field__label">
                {label}
                {required && <span aria-hidden> *</span>}
            </span>
        )}
        <SearchableSelect multi={multiple} error={error} {...selectProps} />
        {hint && !error && <p className="app-field__hint">{hint}</p>}
    </div>
);

export default AppDropdown;
