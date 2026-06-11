import { useId, useRef } from 'react';
import { IconCalendar } from './Icons.jsx';
import { prettyDate, prettyMonth } from '../../utils/numberFormat.js';

/* Standard date field used app-wide (via AppDatePicker / SalesDateField).
   Renders a consistently-formatted display box ("01-Jun-2026" for days,
   "Jun 2026" for months) backed by a hidden native picker — so every date
   control looks identical regardless of page or browser locale.
   `type` is 'date' (default) or 'month'. */
export const DateDisplayField = ({ label, value, onChange, className = '', min, max, disabled = false, type = 'date' }) => {
    const inputRef = useRef(null);
    const reactId = useId().replace(/:/g, '');
    const inputId = `date-${reactId}`;
    const labelId = label ? `${inputId}-label` : undefined;
    const valueId = `${inputId}-value`;
    const displayValue = type === 'month' ? prettyMonth(value) : prettyDate(value);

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
        <label className={`date-field date-display-field ${label ? '' : 'no-label'} ${className}`.trim()}>
            {label && <span id={labelId} className="date-display-label"><IconCalendar size={11}/> &nbsp;{label}</span>}
            <div
                className="date-display-input-wrap"
                role="button"
                aria-haspopup="dialog"
                tabIndex={disabled ? -1 : 0}
                onPointerDown={onWrapperPointerDown}
                onKeyDown={onWrapperKeyDown}
                aria-label={label ? undefined : `${type === 'month' ? 'Month' : 'Date'}: ${displayValue}`}
                aria-labelledby={labelId ? `${labelId} ${valueId}` : undefined}
                aria-disabled={disabled}
            >
                <strong id={valueId}>{displayValue}</strong>
                <input
                    id={inputId}
                    ref={inputRef}
                    type={type}
                    value={value || ''}
                    min={min}
                    max={max}
                    disabled={disabled}
                    onChange={(e) => onChange?.(e.target.value)}
                    aria-label={label || (type === 'month' ? 'Month' : 'Date')}
                    tabIndex={-1}
                />
            </div>
        </label>
    );
};
