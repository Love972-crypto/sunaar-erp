import { forwardRef, useId } from 'react';

export const AppTextarea = forwardRef(({
    id,
    label,
    value,
    onChange,
    error,
    hint,
    className = '',
    textareaClassName = '',
    disabled = false,
    required = false,
    rows = 3,
    ...rest
}, forwardedRef) => {
    const generatedId = useId();
    const inputId = id || generatedId;
    const hintId = hint ? `${inputId}-hint` : undefined;
    const errorId = error ? `${inputId}-error` : undefined;
    const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;

    const handleChange = (event) => {
        onChange?.(event.target.value, event);
    };

    return (
        <div className={[
            'app-field',
            'app-textarea-field',
            error ? 'is-error' : '',
            disabled ? 'is-disabled' : '',
            className,
        ].filter(Boolean).join(' ')}>
            {label && (
                <label className="app-field__label" htmlFor={inputId}>
                    {label}
                    {required && <span aria-hidden> *</span>}
                </label>
            )}
            <div className="app-input-shell app-textarea-shell">
                <textarea
                    ref={forwardedRef}
                    id={inputId}
                    className={['app-input', 'app-textarea', textareaClassName].filter(Boolean).join(' ')}
                    value={value}
                    onChange={handleChange}
                    disabled={disabled}
                    required={required}
                    rows={rows}
                    aria-invalid={error ? 'true' : undefined}
                    aria-describedby={describedBy}
                    {...rest}
                />
            </div>
            {hint && !error && <p id={hintId} className="app-field__hint">{hint}</p>}
            {error && <p id={errorId} className="app-field__error" role="alert">{error}</p>}
        </div>
    );
});

AppTextarea.displayName = 'AppTextarea';

export default AppTextarea;
