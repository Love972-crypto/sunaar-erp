import { IconCalendar } from './Icons.jsx';
import { prettyDate } from '../../utils/numberFormat.js';

export const DateDisplayField = ({ label, value, onChange, className = '', min, max, disabled = false }) => (
    <label className={`date-field date-display-field ${className}`.trim()}>
        <span><IconCalendar size={11}/> &nbsp;{label}</span>
        <div className="date-display-input-wrap">
            <strong>{prettyDate(value)}</strong>
            <input
                type="date"
                value={value}
                min={min}
                max={max}
                disabled={disabled}
                onChange={(e) => onChange(e.target.value)}
                aria-label={label}
            />
        </div>
    </label>
);
