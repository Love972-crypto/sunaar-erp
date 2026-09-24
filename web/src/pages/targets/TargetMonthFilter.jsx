import { Tools } from '../../anvatrix/Chrome.jsx';
import { prettyMonth } from '../../utils/numberFormat.js';

/* Month control for target pages. Uses Anvatrix Tools so phone filters open
   in the shared Filters sheet; a pick updates the page immediately. */
export function TargetMonthFilter({ month, max, disabled = false, onChange }) {
    return (
        <Tools
            filters={[{
                type: 'month',
                key: 'month',
                label: 'Month',
                ariaLabel: `Month · ${prettyMonth(month)}`,
                value: month,
                max,
                disabled,
                onChange,
            }]}
        />
    );
}

export default TargetMonthFilter;
