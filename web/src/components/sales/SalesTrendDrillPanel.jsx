import { showroomRowsForMonth } from '../../utils/salesMonths.js';
import { compactRs, fullRs } from '../../utils/numberFormat.js';

const fmtN = (n) => Number(n || 0).toLocaleString('en-IN');
const fmtRs = (n) => compactRs(n);
const fmtRsFull = (n) => fullRs(n);

const DRILL_LABEL = {
    fontSize: 9.5,
    color: 'var(--text-muted)',
    textTransform: 'uppercase',
    letterSpacing: '0.22em',
    marginBottom: 6,
    fontWeight: 600,
};

/** Showroom breakdown nested table (month slice from grid). */
export function SalesShowroomDrillTable({ rows, monthTotal, onOpenBranch }) {
    return (
        <table className="data-table" style={{ background: '#fff' }}>
            <thead>
                <tr>
                    <th>Showroom</th>
                    <th className="num">Sale value</th>
                    <th className="num">Share %</th>
                    <th className="num">Pieces</th>
                    <th className="num">Bills</th>
                </tr>
            </thead>
            <tbody>
                {rows.map((r) => {
                    const pct = monthTotal > 0 ? (r.value / monthTotal) * 100 : 0;
                    const clickable = r.code && r.code !== '—';
                    return (
                        <tr key={r.code}>
                            <td>
                                {clickable ? (
                                    <strong
                                        role="button"
                                        tabIndex={0}
                                        onClick={() => onOpenBranch?.(r.code)}
                                        onKeyDown={(e) => {
                                            if (e.key === 'Enter' || e.key === ' ') {
                                                e.preventDefault();
                                                onOpenBranch?.(r.code);
                                            }
                                        }}
                                        style={{ color: 'var(--accent)', cursor: 'pointer' }}
                                        title="Open showroom profile"
                                    >
                                        {r.code}
                                    </strong>
                                ) : (
                                    <strong>{r.code}</strong>
                                )}
                                {r.name && (
                                    <span style={{ color: 'var(--text-muted)', marginLeft: 5 }}>— {r.name}</span>
                                )}
                            </td>
                            <td className="num" title={fmtRsFull(r.value)}>{fmtRs(r.value)}</td>
                            <td className="num">{pct.toFixed(1)}%</td>
                            <td className="num">{fmtN(r.pieces)}</td>
                            <td className="num">{fmtN(r.bills)}</td>
                        </tr>
                    );
                })}
            </tbody>
        </table>
    );
}

/** Expanded row body for Monthly Trend — main-category mix + showroom breakdown. */
export function SalesMonthTrendExpand({
    month, grid, monthTotal, onOpenBranch,
    categoryMixBar = null, categoryMixLegend = null,
}) {
    const rows = showroomRowsForMonth(grid, month);

    if (!rows.length) {
        return (
            <div style={{ color: 'var(--text-muted)', fontSize: 11 }}>
                Showroom data load nahi hua — Showroom Trend grid se aata hai.
            </div>
        );
    }

    return (
        <>
            {categoryMixBar && (
                <div style={{ marginBottom: 12 }}>
                    {categoryMixBar}
                    {categoryMixLegend}
                </div>
            )}
            <div style={DRILL_LABEL}>Showroom breakdown</div>
            <SalesShowroomDrillTable
                rows={rows}
                monthTotal={monthTotal}
                onOpenBranch={onOpenBranch}
            />
        </>
    );
}

/** Expanded row body for Showroom Trend grid — main-category mix for filter range. */
export function SalesShowroomTrendExpand({
    categoryMixBar, categoryMixLegend,
}) {
    return (
        <>
            {categoryMixBar}
            {categoryMixLegend}
        </>
    );
}
