import { DateField } from '../../anvatrix/Fields.jsx';

/* Thin alias — Anvatrix DateField is the designed date control. */
export const SalesDateField = ({ label, value, onChange, min, max, disabled, error, placeholder }) => (
    <DateField
        label={label}
        value={value}
        onChange={onChange}
        min={min}
        max={max}
        disabled={disabled}
        error={error}
        placeholder={placeholder}
    />
);

export default SalesDateField;
