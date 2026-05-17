import { DateDisplayField } from '../ui/DateDisplayField.jsx';

export const AppDatePicker = ({
    label,
    value,
    onChange,
    min,
    max,
    disabled = false,
    className = '',
}) => (
    <DateDisplayField
        label={label}
        value={value}
        onChange={onChange}
        min={min}
        max={max}
        disabled={disabled}
        className={['app-date-picker', className].filter(Boolean).join(' ')}
    />
);

export default AppDatePicker;
