import { forwardRef, useId, useLayoutEffect, useRef } from 'react';

export const AppTextarea = forwardRef(({
    id,
    label,
    value,
    onChange,
    error,
    hint,
    helper,
    'aria-describedby': externalDescription,
    className = '',
    textareaClassName = '',
    disabled = false,
    required = false,
    rows = 3,
    ...rest
}, forwardedRef) => {
    const generatedId = useId();
    const textareaRef = useRef(null);
    const inputId = id || generatedId;
    const helpText = hint ?? helper;
    const hintId = helpText && !error ? `${inputId}-hint` : undefined;
    const errorId = error ? `${inputId}-error` : undefined;
    const describedBy = [externalDescription, hintId, errorId].filter(Boolean).join(' ') || undefined;
    useLayoutEffect(() => {
        const field = textareaRef.current;
        if (!field) return;
        const grow = () => { field.style.height = 'auto'; field.style.height = `${field.scrollHeight}px`; };
        grow();
        let width = field.clientWidth;
        const observer = new ResizeObserver(() => {
            if (field.clientWidth !== width) { width = field.clientWidth; grow(); }
        });
        observer.observe(field);
        return () => observer.disconnect();
    }, [value, rows]);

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
                    ref={(field) => {
                        textareaRef.current = field;
                        if (typeof forwardedRef === 'function') forwardedRef(field);
                        else if (forwardedRef) forwardedRef.current = field;
                    }}
                    id={inputId}
                    className={['app-input', 'app-textarea', 'resize-none', textareaClassName].filter(Boolean).join(' ')}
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
            {helpText && !error && <p id={hintId} className="app-field__hint">{helpText}</p>}
            {error && <p id={errorId} className="app-field__error" role="alert">{error}</p>}
        </div>
    );
});

AppTextarea.displayName = 'AppTextarea';

export default AppTextarea;
