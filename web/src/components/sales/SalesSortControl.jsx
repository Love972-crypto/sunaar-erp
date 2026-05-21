import { EntityFilterPopover } from '../shared/index.js';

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
    const current = options.find((option) => option.value === value)?.label || options[0]?.label || 'Value';

    return (
        <EntityFilterPopover
            className="sales-sort-filter stock-sort-filter"
            title={title}
            triggerLabel={`Sort: ${current}`}
            closeOnSelect
            hideFooter
            sections={[{
                key: 'sort',
                label: 'Sort by',
                selected: [value],
                options,
                onChange: (next) => {
                    const selected = next[next.length - 1];
                    if (selected) onChange?.(selected);
                },
            }]}
        />
    );
}

export default SalesSortControl;
