import { DateDisplayField } from '../ui/DateDisplayField.jsx';

export const SalesDateField = ({ label, value, onChange }) => (
    <DateDisplayField label={label} value={value} onChange={onChange} className="sales-date-field" />
);
