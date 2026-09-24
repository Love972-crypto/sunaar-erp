import { DateField } from '../../anvatrix/Fields.jsx';

/* Shared date export name — Anvatrix DateField calendar (not Pearl native wrap).
   `placeholder` passes through; omit it for the designed dd-MMM-yyyy empty state. */
export const AppDatePicker = ({
    label,
    value,
    onChange,
    min,
    max,
    disabled = false,
    error,
    hint,
    helper,
    placeholder,
    className: _className,
    id: _id,
    'aria-describedby': _describedBy,
}) => (
    <DateField
        label={label}
        value={value}
        onChange={onChange}
        min={min}
        max={max}
        disabled={disabled}
        error={error}
        help={hint ?? helper}
        placeholder={placeholder}
    />
);

export default AppDatePicker;
