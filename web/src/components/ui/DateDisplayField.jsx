import { useId, useLayoutEffect, useRef, useState } from 'react';
import { IconCalendar } from './Icons.jsx';
import { prettyDate } from '../../utils/numberFormat.js';

/* Containers that make a date field a FILTER (an empty value means "no
   limit"), as opposed to a form field (an empty value still needs a date). */
const FILTER_SCOPE = '.app-filter-bar, .entity-filter, [role="search"]';
export const DATE_PLACEHOLDER_FILTER = 'Any day';
export const DATE_PLACEHOLDER_FORM = 'Choose a date';

/* The shared date control (design canvas .ctl, D-Calling-workspace-10): a
   sentence-case field label (the shared .app-field__label), then a 44px
   Pearl field with the calendar icon INSIDE it. An empty value shows a muted
   placeholder — "Any day" in filters, "Choose a date" in forms — never "-".
   `placeholder` overrides the automatic choice. */
export const DateDisplayField = ({ label, value, onChange, className = '', min, max, disabled = false,
    id, error, hint, placeholder, 'aria-describedby': externalDescription }) => {
    const fieldRef = useRef(null);
    const inputRef = useRef(null);
    const generatedId = useId();
    const inputId = id || generatedId;
    const helpId = error ? `${inputId}-error` : hint ? `${inputId}-hint` : undefined;
    const describedBy = [externalDescription, helpId].filter(Boolean).join(' ') || undefined;
    const [inFilter, setInFilter] = useState(false);

    useLayoutEffect(() => {
        if (placeholder !== undefined) return;
        setInFilter(Boolean(fieldRef.current?.closest(FILTER_SCOPE)));
    }, [placeholder]);

    const hasValue = typeof value === 'string' && value.trim() !== '';
    const emptyText = placeholder ?? (inFilter ? DATE_PLACEHOLDER_FILTER : DATE_PLACEHOLDER_FORM);
    const shown = hasValue ? prettyDate(value) : emptyText;

    const openPicker = () => {
        if (disabled) return;
        const input = inputRef.current;
        if (!input) return;
        input.focus({ preventScroll: true });
        if (typeof input.showPicker === 'function') {
            try {
                input.showPicker();
                return;
            } catch {
                // Some mobile browsers expose showPicker but block it in edge cases.
            }
        }
        input.click();
    };

    const onWrapperPointerDown = (e) => {
        if (e.target === inputRef.current) return;
        e.preventDefault();
        openPicker();
    };

    const onWrapperKeyDown = (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        openPicker();
    };

    return (
        <label ref={fieldRef} htmlFor={inputId} className={`date-field date-display-field ${label ? '' : 'no-label'} ${error ? 'is-error' : ''} ${className}`.trim()}>
            {label && (
                <span className="app-field__label date-display-field__label" title={typeof label === 'string' ? label : undefined}>
                    {label}
                </span>
            )}
            <div
                className="date-display-input-wrap"
                role="button"
                tabIndex={disabled ? -1 : 0}
                onPointerDown={onWrapperPointerDown}
                onKeyDown={onWrapperKeyDown}
                aria-label={`${label || 'Date'}: ${shown}`}
                aria-disabled={disabled}
                aria-invalid={error ? 'true' : undefined}
                aria-describedby={describedBy}
            >
                <IconCalendar size={14} className="date-display-input-wrap__icon" />
                <strong className={`date-display-value${hasValue ? '' : ' is-placeholder'}`}>{shown}</strong>
                <input
                    ref={inputRef}
                    id={inputId}
                    type="date"
                    value={value || ''}
                    min={min}
                    max={max}
                    disabled={disabled}
                    onChange={(e) => onChange?.(e.target.value)}
                    aria-label={label || 'Date'}
                    aria-invalid={error ? 'true' : undefined}
                    aria-describedby={describedBy}
                    tabIndex={-1}
                />
            </div>
            {error ? <p id={helpId} className="app-field__error" role="alert">{error}</p>
                : hint ? <p id={helpId} className="app-field__hint">{hint}</p> : null}
        </label>
    );
};
