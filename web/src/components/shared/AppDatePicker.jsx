import { DateDisplayField } from '../ui/DateDisplayField.jsx';

export const AppDatePicker = ({
    label,
    value,
    onChange,
    min,
    max,
    disabled = false,
    type = 'date',
    className = '',
}) => (
    <DateDisplayField
        label={label}
        value={value}
        onChange={onChange}
        min={min}
        max={max}
        disabled={disabled}
        type={type}
        className={['app-date-picker', className].filter(Boolean).join(' ')}
    />
);

export default AppDatePicker;
