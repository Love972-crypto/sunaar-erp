import { forwardRef, useId, useState } from 'react';
import { IconEye, IconEyeOff } from '../ui/Icons.jsx';

export const AppInput = forwardRef(({
    id,
    label,
    value,
    onChange,
    type = 'text',
    error,
    hint,
    prefix,
    suffix,
    className = '',
    inputClassName = '',
    layout = 'field',
    disabled = false,
    required = false,
    'aria-describedby': externalDescription,
    'aria-invalid': externalInvalid,
    ...rest
}, forwardedRef) => {
    const generatedId = useId();
    const inputId = id || generatedId;
    const hintId = hint ? `${inputId}-hint` : undefined;
    const errorId = error ? `${inputId}-error` : undefined;
    const [showPassword, setShowPassword] = useState(false);
    const isPassword = type === 'password';
    const resolvedType = isPassword && showPassword ? 'text' : type;
    const describedBy = [externalDescription, error ? errorId : hintId].filter(Boolean).join(' ') || undefined;

    const handleChange = (event) => {
        onChange?.(event.target.value, event);
    };

    // Table editors and existing labels can own the field layout while the
    // shared control continues to own input behavior and appearance.
    if (layout === 'inline' && !label && !hint && !error && !prefix && !suffix && !isPassword) {
        return (
            <input
                ref={forwardedRef}
                id={inputId}
                className={['app-input', 'app-input--inline', className, inputClassName].filter(Boolean).join(' ')}
                type={type}
                value={value}
                onChange={handleChange}
                disabled={disabled}
                required={required}
                aria-invalid={externalInvalid}
                aria-describedby={externalDescription}
                {...rest}
            />
        );
    }

    return (
        <div className={['app-field', error ? 'is-error' : '', disabled ? 'is-disabled' : '', className].filter(Boolean).join(' ')}>
            {label && (
                <label className="app-field__label" htmlFor={inputId}>
                    {label}
                    {required && <span aria-hidden> *</span>}
                </label>
            )}
            <div className="app-input-shell">
                {prefix && <span className="app-input__affix app-input__affix--start" aria-hidden>{prefix}</span>}
                <input
                    ref={forwardedRef}
                    id={inputId}
                    className={['app-input', prefix ? 'has-prefix' : '', (suffix || isPassword) ? 'has-suffix' : '', inputClassName].filter(Boolean).join(' ')}
                    type={resolvedType}
                    value={value}
                    onChange={handleChange}
                    disabled={disabled}
                    required={required}
                    aria-invalid={error ? 'true' : externalInvalid}
                    aria-describedby={describedBy}
                    {...rest}
                />
                {isPassword ? (
                    <button
                        type="button"
                        className="app-input__action"
                        onClick={() => setShowPassword((current) => !current)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        aria-pressed={showPassword}
                        disabled={disabled}
                    >
                        {showPassword ? <IconEyeOff size={16} /> : <IconEye size={16} />}
                    </button>
                ) : suffix ? (
                    <span className="app-input__affix app-input__affix--end">{suffix}</span>
                ) : null}
            </div>
            {hint && !error && <p id={hintId} className="app-field__hint">{hint}</p>}
            {error && <p id={errorId} className="app-field__error" role="alert">{error}</p>}
        </div>
    );
});

AppInput.displayName = 'AppInput';

export default AppInput;
