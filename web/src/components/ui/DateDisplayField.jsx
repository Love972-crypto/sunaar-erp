import { DateField } from '../../anvatrix/Fields.jsx';

/* Compatibility wrapper — product screens use Anvatrix DateField directly
   (Tools type:"date", FieldGrid, etc.). This module keeps older imports on
   the designed calendar popover without Pearl date-display-field chrome. */
export const DATE_PLACEHOLDER_FILTER = 'Any day';
export const DATE_PLACEHOLDER_FORM = 'Choose a date';

export const DateDisplayField = ({
    label,
    value,
    onChange,
    min,
    max,
    disabled = false,
    error,
    hint,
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
        help={hint}
        placeholder={placeholder}
    />
);

export default DateDisplayField;
