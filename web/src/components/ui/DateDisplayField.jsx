import { useRef } from 'react';
import { IconCalendar } from './Icons.jsx';
import { prettyDate } from '../../utils/numberFormat.js';
import './date-display-field.css';

export const DateDisplayField = ({ label, value, onChange, className = '', min, max, disabled = false }) => {
    const inputRef = useRef(null);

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
            {label && <span><IconCalendar size={11}/> &nbsp;{label}</span>}
            <div
                className="date-display-input-wrap"
                role="button"
                tabIndex={disabled ? -1 : 0}
                onPointerDown={onWrapperPointerDown}
                onKeyDown={onWrapperKeyDown}
                aria-label={`${label || 'Date'}: ${prettyDate(value)}`}
                aria-disabled={disabled}
            >
                <strong>{prettyDate(value)}</strong>
                <input
                    ref={inputRef}
                    type="date"
                    value={value || ''}
                    min={min}
                    max={max}
                    disabled={disabled}
                    onChange={(e) => onChange?.(e.target.value)}
                    aria-label={label || 'Date'}
                    tabIndex={-1}
                />
            </div>
        </label>
    );
};
