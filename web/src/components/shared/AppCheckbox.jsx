import { forwardRef, useCallback, useEffect, useRef } from 'react';

/* Shared checkbox (U107). The root element always carries .app-checkbox:
 *
 *   default: <label class="app-checkbox"> wrapping the input and an optional
 *            visible label span. The label is the hit area, so below the
 *            phone breakpoint it is at least 44x44px while the box itself
 *            stays small (shared.css).
 *   inline:  only the styled <input class="app-checkbox app-checkbox--inline">.
 *            Use it inside a label that is already clickable, such as a
 *            showroom card, to avoid nesting one label in another; that
 *            enclosing label is then the hit area.
 *
 * onChange receives (checked, event). With no visible label, pass aria-label;
 * it lands on the input with every other extra prop. indeterminate is a DOM
 * property only, so it is applied through the input's ref. */
export const AppCheckbox = forwardRef(({
    checked,
    onChange,
    disabled = false,
    indeterminate = false,
    label,
    inline = false,
    className = '',
    ...rest
}, forwardedRef) => {
    const inputRef = useRef(null);
    const mixed = Boolean(indeterminate);

    const setRef = useCallback((node) => {
        inputRef.current = node;
        if (node) node.indeterminate = mixed;
        if (typeof forwardedRef === 'function') forwardedRef(node);
        else if (forwardedRef) forwardedRef.current = node;
    }, [forwardedRef, mixed]);

    /* A click clears the DOM flag; re-apply the prop after every render. */
    useEffect(() => {
        if (inputRef.current) inputRef.current.indeterminate = mixed;
    });

    const handleChange = (event) => {
        onChange?.(event.target.checked, event);
    };

    const input = (
        <input
            {...rest}
            ref={setRef}
            type="checkbox"
            className={inline
                ? ['app-checkbox', 'app-checkbox--inline', 'app-checkbox__input', disabled ? 'is-disabled' : '', className].filter(Boolean).join(' ')
                : 'app-checkbox__input'}
            checked={checked}
            onChange={handleChange}
            disabled={disabled}
        />
    );

    if (inline) return input;

    const hasLabel = label !== undefined && label !== null && label !== false && label !== '';
    return (
        <label className={['app-checkbox', hasLabel ? '' : 'app-checkbox--box-only', disabled ? 'is-disabled' : '', className].filter(Boolean).join(' ')}>
            {input}
            {hasLabel && <span className="app-checkbox__label">{label}</span>}
        </label>
    );
});

AppCheckbox.displayName = 'AppCheckbox';

export default AppCheckbox;
