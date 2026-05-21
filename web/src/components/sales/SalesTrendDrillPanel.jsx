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

export function SalesShowroomDrillTable({ rows, monthTotal, onOpenBranch }) {
    return (
        <div className="sales-drill-card-grid" role="list">
            {rows.map((r) => {
                const pct = monthTotal > 0 ? (r.value / monthTotal) * 100 : 0;
                const clickable = r.code && r.code !== '-';
                const open = () => clickable && onOpenBranch?.(r.code);
                return (
                    <article
                        key={r.code}
                        role={clickable ? 'button' : 'listitem'}
                        tabIndex={clickable ? 0 : undefined}
                        className={`sales-drill-card${clickable ? ' is-clickable' : ''}`}
                        style={{ '--sales-drill-share': `${Math.max(0, Math.min(100, pct))}%` }}
                        onClick={open}
                        onKeyDown={(e) => {
                            if (!clickable || (e.key !== 'Enter' && e.key !== ' ')) return;
                            e.preventDefault();
                            open();
                        }}
                        title={clickable ? 'Open showroom profile' : undefined}
                    >
                        <div className="sales-drill-card__head">
                            <div>
                                <strong>{r.code}</strong>
                                {r.name && <span>{r.name}</span>}
                            </div>
                            <b>{pct.toFixed(1)}%</b>
                        </div>
                        <div className="sales-drill-card__value" title={fmtRsFull(r.value)}>
                            {fmtRs(r.value)}
                        </div>
                        <div className="sales-drill-card__stats">
                            <span><strong>{fmtN(r.pieces)}</strong> pcs</span>
                            <span><strong>{fmtN(r.bills)}</strong> bills</span>
                        </div>
                        <div className="sales-drill-card__insight">
                            <span><b>Month share</b><strong>{pct.toFixed(1)}%</strong></span>
                        </div>
                    </article>
                );
            })}
        </div>
    );
}

export function SalesMonthTrendExpand({
    month, grid, monthTotal, onOpenBranch,
    categoryMixBar = null, categoryMixLegend = null,
}) {
    const rows = showroomRowsForMonth(grid, month);

    if (!rows.length) {
        return (
            <div className="sales-drill-empty">
                Showroom data is not available for this month yet.
            </div>
        );
    }

    return (
        <>
            {categoryMixBar && (
                <div className="sales-drill-mix">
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

export function SalesShowroomTrendExpand({
    categoryMixBar, categoryMixLegend,
}) {
    return (
        <div className="sales-drill-mix">
            {categoryMixBar}
            {categoryMixLegend}
        </div>
    );
}
