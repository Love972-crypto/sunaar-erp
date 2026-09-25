import { Tools } from '../../anvatrix/Chrome.jsx';
import { prettyMonth } from '../../utils/numberFormat.js';

/* Month control for target pages. Uses Anvatrix Tools so phone filters open
   in the shared Filters sheet; a pick updates the page immediately. */
export function TargetMonthFilter({ month, max, disabled = false, onChange }) {
    /* tgx-month-tools (targets-bridge.css): the inline Month follows the
       viewport, like the Filters button, not this narrow toolbar slot. On a
       phone the Month itself moves into the Filters sheet, so the bar names
       the month on show instead of standing empty. */
    return (
        <div className="tgx-month-tools">
            <Tools
                leading={<span className="tgx-month-now">{`Month · ${prettyMonth(month)}`}</span>}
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
        </div>
    );
}

export default TargetMonthFilter;
