import { forwardRef, useCallback, useId, useLayoutEffect, useRef } from 'react';

function fitContent(element) {
    if (!element) return;
    element.style.height = 'auto';
    const style = getComputedStyle(element);
    element.style.height = `${element.scrollHeight + parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth)}px`;
}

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
    autoGrow = true,
    'aria-describedby': externalDescription,
    'aria-invalid': externalInvalid,
    ...rest
}, forwardedRef) => {
    const generatedId = useId();
    const inputId = id || generatedId;
    const hintId = hint ? `${inputId}-hint` : undefined;
    const errorId = error ? `${inputId}-error` : undefined;
    const describedBy = [externalDescription, error ? errorId : hintId].filter(Boolean).join(' ') || undefined;
    const textareaRef = useRef(null);
    const assignRef = useCallback((element) => {
        textareaRef.current = element;
        if (typeof forwardedRef === 'function') forwardedRef(element);
        else if (forwardedRef) forwardedRef.current = element;
    }, [forwardedRef]);

    useLayoutEffect(() => {
        if (autoGrow) fitContent(textareaRef.current);
    }, [autoGrow, value, rows]);

    useLayoutEffect(() => {
        const element = textareaRef.current;
        if (!autoGrow || !element || typeof ResizeObserver === 'undefined') return undefined;
        let width = element.getBoundingClientRect().width;
        const observer = new ResizeObserver(() => {
            const nextWidth = element.getBoundingClientRect().width;
            if (nextWidth === width) return;
            width = nextWidth;
            fitContent(element);
        });
        observer.observe(element);
        return () => observer.disconnect();
    }, [autoGrow]);

    const handleChange = (event) => {
        if (autoGrow) fitContent(event.currentTarget);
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
                    ref={assignRef}
                    id={inputId}
                    className={['app-input', 'app-textarea', textareaClassName].filter(Boolean).join(' ')}
                    value={value}
                    onChange={handleChange}
                    disabled={disabled}
                    required={required}
                    rows={rows}
                    aria-invalid={error ? 'true' : externalInvalid}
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
