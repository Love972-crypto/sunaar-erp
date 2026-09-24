import { SelectField } from '../../anvatrix/Fields.jsx';

export const SALES_SORT_OPTIONS = [
    { value: 'value', label: 'Value' },
    { value: 'pieces', label: 'Pieces' },
    { value: 'avg_ticket', label: 'Avg ticket' },
];

export function SalesSortControl({
    value,
    onChange,
    options = SALES_SORT_OPTIONS,
    title = 'Sort records',
}) {
    return (
        <SelectField
            label={title}
            value={value}
            options={options}
            onChange={(next) => { if (next) onChange?.(next); }}
        />
    );
}

export default SalesSortControl;
