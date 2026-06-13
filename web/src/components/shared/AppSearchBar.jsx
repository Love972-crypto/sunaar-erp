import { IconSearch, IconX } from '../ui/Icons.jsx';
import './search-bar.css';

/* AppSearchBar — THE search input for toolbars and section headers.
 * One component everywhere (owner mandate): 36px, leading icon, clear
 * button, Escape clears. Debouncing stays at the page level.
 *
 * Props: value, onChange(string), placeholder, ariaLabel, className,
 *        autoFocus, width (CSS width override, e.g. '100%').
 */
export const AppSearchBar = ({
    value,
    onChange,
    placeholder = 'Search…',
    ariaLabel,
    className = '',
    autoFocus = false,
    width,
}) => (
    <span
        className={`app-searchbar ${className}`.trim()}
        style={width ? { width } : undefined}
    >
        <span className="app-searchbar__icon" aria-hidden><IconSearch size={14} /></span>
        <input
            value={value}
            onChange={(e) => onChange?.(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape' && value) { e.stopPropagation(); onChange?.(''); } }}
            placeholder={placeholder}
            aria-label={ariaLabel || placeholder}
            autoFocus={autoFocus}
            type="text"
            spellCheck={false}
        />
        {value ? (
            <button
                type="button"
                className="app-searchbar__clear"
                onClick={() => onChange?.('')}
                aria-label="Clear search"
            >
                <IconX size={12} />
            </button>
        ) : null}
    </span>
);

export default AppSearchBar;
