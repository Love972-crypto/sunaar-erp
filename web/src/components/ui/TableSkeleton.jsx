/**
 * Placeholder table — keeps paginated sections at stable height while data loads.
 * The default class is the Pearl table skin (app-data-table__table), so a
 * skeleton with no caller class (the AppShell route fallback) matches
 * AppDataTable instead of the legacy cream .data-table.
 */
import '../shared/AppDataTable.css';

export const TableSkeleton = ({
    columns = 5,
    rows = 8,
    headers = null,
    className = 'app-data-table__table',
}) => {
    const colCount = Array.isArray(columns) ? columns.length : Math.max(1, Number(columns) || 5);
    const headerCells = Array.isArray(columns)
        ? columns
        : (headers || Array.from({ length: colCount }, () => null));

    return (
        <table className={`${className} table-skeleton`} aria-hidden="true">
            <thead>
                <tr>
                    {headerCells.map((h, i) => (
                        <th key={i}>
                            {typeof h === 'string' ? h : <span className="sk-th" />}
                        </th>
                    ))}
                </tr>
            </thead>
            <tbody>
                {Array.from({ length: rows }).map((_, ri) => (
                    <tr key={ri} className="sk-tr">
                        {Array.from({ length: colCount }).map((_, ci) => (
                            <td key={ci}>
                                <span className="sk-cell" style={{ width: ci === 0 ? '72%' : `${55 + (ci % 3) * 12}%` }} />
                            </td>
                        ))}
                    </tr>
                ))}
            </tbody>
        </table>
    );
};

export default TableSkeleton;
