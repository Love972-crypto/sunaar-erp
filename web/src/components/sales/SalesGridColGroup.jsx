/** Fixed column widths so empty colspan rows do not collapse month headers. */
export const SalesGridColGroup = ({ months }) => (
    <colgroup>
        <col className="sales-grid-col-label" />
        {months.map((m) => (
            <col key={m} className="sales-grid-col-month" />
        ))}
        <col className="sales-grid-col-total" />
    </colgroup>
);

export default SalesGridColGroup;
