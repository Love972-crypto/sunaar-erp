import { IconCalendar } from '../ui/Icons.jsx';
import { prettyDate } from '../../utils/numberFormat.js';

export const SalesDateField = ({ label, value, onChange }) => (
    <label className="date-field sales-date-field">
        <span><IconCalendar size={11}/> &nbsp;{label}</span>
        <div className="sales-date-input-wrap">
            <strong>{prettyDate(value)}</strong>
            <input
                type="date"
                value={value}
                onChange={(e) => onChange(e.target.value)}
                aria-label={label}
            />
        </div>
    </label>
);
