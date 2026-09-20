import { useEffect, useId, useRef, useState } from 'react';
import { IconSearch, IconX } from '../ui/Icons.jsx';
import './search-bar.css';

/* Shared search: unlabelled toolbars retain their original span/width.
 * Applied filter forms may add a label, validation and guarded Enter action.
 * Debouncing and committed-filter ownership remain with the caller. */
export const AppSearchBar = ({
    id, label, value, onChange, onSubmit, disabled = false, error, maxLength,
    placeholder = 'Search…', ariaLabel, className = '', autoFocus = false, width,
}) => {
    const generatedId = useId();
    const inputId = id || (label || error ? `search-${generatedId}` : undefined);
    const errorId = error ? `${inputId}-error` : undefined;
    const inputRef = useRef(null);
    const composingRef = useRef(false);
    const [compositionValue, setCompositionValue] = useState(null);
    useEffect(() => { if (disabled) { composingRef.current = false; setCompositionValue(null); } }, [disabled]);
    const clear = () => {
        if (disabled) return;
        composingRef.current = false; setCompositionValue(null);
        onChange?.(''); inputRef.current?.focus();
    };
    const search = <span className={`app-searchbar ${disabled ? 'is-disabled' : ''} ${className}`.trim()} style={width ? { width } : undefined}>
        <span className="app-searchbar__icon" aria-hidden><IconSearch size={14} /></span>
        <input ref={inputRef} id={inputId} value={compositionValue ?? value} disabled={disabled} maxLength={maxLength}
            onChange={(event) => {
                if (disabled) return;
                if (composingRef.current || event.nativeEvent.isComposing) setCompositionValue(event.target.value);
                else onChange?.(event.target.value);
            }}
            onCompositionStart={(event) => { if (!disabled) { composingRef.current = true; setCompositionValue(event.target.value); } }}
            onCompositionEnd={(event) => { composingRef.current = false; setCompositionValue(null); if (!disabled) onChange?.(event.target.value); }}
            onKeyDown={(event) => {
                if (disabled) return;
                if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229 || event.nativeEvent.keyCode === 229) return;
                if (event.key === 'Escape' && value) { event.stopPropagation(); clear(); }
                else if (event.key === 'Enter' && typeof onSubmit === 'function') { event.preventDefault(); onSubmit(event); }
            }}
            placeholder={placeholder} aria-label={ariaLabel || (label ? undefined : placeholder)} aria-invalid={error ? 'true' : undefined} aria-describedby={errorId}
            autoFocus={autoFocus} type="text" spellCheck={false} />
        {value ? <button type="button" className="app-searchbar__clear" onClick={clear} disabled={disabled} aria-label="Clear search"><IconX size={12} /></button> : null}
    </span>;
    if (!label && !error) return search;
    return <div className={['app-field', 'app-searchbar-field', disabled ? 'is-disabled' : '', error ? 'is-error' : ''].filter(Boolean).join(' ')}>
        {label && <label className="app-field__label" htmlFor={inputId} title={typeof label === 'string' ? label : undefined}>{label}</label>}
        {search}
        {error && <p id={errorId} className="app-field__error" role="alert">{error}</p>}
    </div>;
};
export default AppSearchBar;
