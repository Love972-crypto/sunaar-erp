import { DateDisplayField } from '../ui/DateDisplayField.jsx';

/* `placeholder` is optional and passes straight through. Without it
   DateDisplayField picks the wording from where it is mounted — "Any day"
   inside an .app-filter-bar / .entity-filter / [role=search], "Choose a date"
   elsewhere — which a call site could not override before (DESIGN-R2-G2-FU4). */
export const AppDatePicker = ({
    label,
    value,
    onChange,
    min,
    max,
    disabled = false,
    className = '',
    id,
    error,
    hint,
    helper,
    placeholder,
    'aria-describedby': describedBy,
}) => (
    <DateDisplayField
        label={label}
        value={value}
        onChange={onChange}
        min={min}
        max={max}
        disabled={disabled}
        id={id}
        error={error}
        hint={hint ?? helper}
        placeholder={placeholder}
        aria-describedby={describedBy}
        className={['app-date-picker', className].filter(Boolean).join(' ')}
    />
);

export default AppDatePicker;
