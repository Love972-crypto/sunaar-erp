import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useModalFocus } from '../../hooks/useModalFocus.js';
import toast from 'react-hot-toast';

import { stockApi } from '../../api/stock.js';
import { AppButton } from '../shared/AppButton.jsx';
import { AppInput } from '../shared/AppInput.jsx';
import { AppPagination } from '../shared/AppPagination.jsx';
import { IconDownload, IconRotate, IconSearch, IconX } from '../ui/Icons.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { toCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';
import { prettyDate } from '../../utils/numberFormat.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';

const fmtN = (n, digits = 2) =>
    Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: digits });

const fmtCompact = (n, digits = 2) =>
    new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: digits }).format(Number(n || 0));

const isStockValueColumn = (column) => /stock[\s_-]*value/i.test(String(column || ''));

const fmtCellValue = (v, column) => {
    if (v === null || v === undefined || v === '') return '-';
    if (isStockValueColumn(column)) return `Rs ${fmtN(v, 0)}`;
    if (v instanceof Date) return prettyDate(v);
    if (typeof v === 'object') return JSON.stringify(v);
    if (typeof v === 'number') return v.toLocaleString('en-IN', { maximumFractionDigits: 2 });
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) {
        const d = new Date(v); if (!isNaN(d)) return prettyDate(d);
    }
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return prettyDate(v);
    return String(v);
};

const isNumericColumn = (rows, col) => {
    for (let i = 0; i < Math.min(rows.length, 20); i += 1) {
        const v = rows[i]?.[col];
        if (v === null || v === undefined || v === '') continue;
        if (typeof v !== 'number') return false;
    }
    return true;
};

export const StockDrilldownModal = ({
    open,
    onClose,
    cat,
    date,
    title = 'Stock Drill-down',
    subtitle,
    filters = {},
    unit = 'g',
    allowExport = false,
}) => {
    const dialogRef = useRef(null);
    const titleId = useId();
    useModalFocus({ open, surfaceRef: dialogRef, onClose });
    const filterKey = useMemo(() => JSON.stringify(filters || {}), [filters]);
    const [q, setQ] = useState('');
    const [debouncedQ, setDebouncedQ] = useState('');
    const [page, setPage] = useState(1);
    const [data, setData] = useState(null);
    const [busy, setBusy] = useState(false);
    const [loadError, setLoadError] = useState('');
    const [busyExport, setBusyExport] = useState(false);

    useEffect(() => {
        const t = setTimeout(() => setDebouncedQ(q.trim()), 250);
        return () => clearTimeout(t);
    }, [q]);

    useEffect(() => {
        if (!open) return;
        setPage(1);
    }, [open, cat, date, debouncedQ, filterKey]);

    const loadRows = async (nextPage = page) => {
        if (!open || !cat) return;
        setBusy(true);
        setLoadError('');
        try {
            const res = await stockApi.byCategory(cat, {
                date,
                q: debouncedQ,
                page: nextPage,
                perPage: PAGINATION_PAGE_SIZE,
                ...(filters || {}),
            });
            setData(res);
        } catch (err) {
            const message = getApiErrorMessage(err, 'Could not load stock drill-down.');
            setLoadError(message);
            toast.error(message);
        } finally {
            setBusy(false);
        }
    };

    useEffect(() => {
        if (!open) return;
        loadRows(1);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, cat, date, debouncedQ, filterKey]);

    useEffect(() => {
        if (!data || busy) return;
        const responsePage = Math.max(1, Number.parseInt(data.pagination?.page ?? data.page, 10) || 1);
        const lastPage = Math.max(1, Number.parseInt(
            data.pagination?.pages ?? data.pages ?? Math.ceil((data.total || 0) / PAGINATION_PAGE_SIZE),
            10,
        ) || 1);
        const validPage = Math.min(responsePage, lastPage);
        if (page !== validPage) setPage(validPage);
    }, [busy, data, page]);

    const handlePage = (nextPage) => {
        setPage(nextPage);
        loadRows(nextPage);
    };

    const handleExport = async () => {
        if (!allowExport || !cat) return;
        setBusyExport(true);
        try {
            const all = await fetchAllPages(
                (args) => stockApi.byCategory(cat, args),
                { date, q: debouncedQ, ...(filters || {}) },
                { perPage: PAGINATION_PAGE_SIZE },
            );
            const cols = [
                { key: '_tag_id', label: 'Tag' },
                { key: '_branch_code_now', label: 'Branch' },
                { key: '_branch_name_now', label: 'Showroom' },
                ...((all.columns || []).map((c) => ({
                    key: c,
                    label: c,
                    format: (v) => (v === null || v === undefined) ? '' : String(v),
                }))),
            ];
            downloadCsv(`stock-drilldown-${cat}-${date || 'latest'}.csv`, toCsv(all.rows || [], cols));
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'CSV export failed.'));
        } finally {
            setBusyExport(false);
        }
    };

    if (!open) return null;

    const rows = data?.rows || [];
    const columns = data?.columns || [];
    const metrics = data?.metrics || {};
    const isCaratUnit = unit === 'ct';
    const stockValueColumn = columns.find(isStockValueColumn);
    const stockValue = Number(
        metrics.stockValue ??
        metrics.stock_value ??
        metrics.value ??
        (stockValueColumn ? rows.reduce((sum, row) => sum + (Number(row?.[stockValueColumn]) || 0), 0) : 0),
    ) || 0;

    return (
        <div className="modal-scrim stock-drill-scrim" role="presentation">
            <div ref={dialogRef} tabIndex={-1} className="modal-card glass stock-drill-modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
                <header className="stock-drill-head">
                    <div>
                        <h2 id={titleId}>{title}</h2>
                        {subtitle && <p>{subtitle}</p>}
                    </div>
                    <AppButton
                        variant="ghost"
                        size="sm"
                        className="stock-drill-close"
                        icon={<IconX size={14} />}
                        onClick={onClose}
                        aria-label="Close stock drill-down"
                    >
                        Close
                    </AppButton>
                </header>

                <div className="stock-drill-toolbar">
                    <div className="stock-drill-summary" aria-label="Selection totals">
                        <span><em>Tags</em><strong>{fmtN(metrics.pieces ?? data?.total, 0)}</strong></span>
                        {isCaratUnit ? (
                            <span><em>Carat</em><strong>{fmtN(metrics.carat, 2)} ct</strong></span>
                        ) : (
                            <span><em>Net weight</em><strong>{fmtN(metrics.netWeight, 2)} g</strong></span>
                        )}
                        <span><em>Stock value</em><strong>Rs {fmtCompact(stockValue)}</strong></span>
                    </div>

                    <div className="stock-drill-controls">
                        <AppInput
                            value={q}
                            onChange={setQ}
                            placeholder="Tag, branch, product..."
                            prefix={<IconSearch size={14} />}
                            aria-label="Search tags"
                        />
                        <div className="stock-drill-actions">
                            <AppButton variant="secondary" size="sm" icon={<IconRotate size={13} />} loading={busy} onClick={() => loadRows(page)}>
                                Reload
                            </AppButton>
                            {allowExport && (
                                <AppButton variant="secondary" size="sm" icon={<IconDownload size={13} />} loading={busyExport} onClick={handleExport}>
                                    Download CSV
                                </AppButton>
                            )}
                        </div>
                    </div>
                </div>

                <div id="stock-drill-results">
                {busy && !data && (
                    <div className="stock-drill-state">Loading tag-level rows...</div>
                )}

                {!busy && loadError && data && (
                    /* A failed RELOAD used to be invisible because this block was
                       gated on `!data` — the operator kept reading the previous
                       rows with no hint they were stale. */
                    <div className="stx-alert is-warn" role="status">
                        <span>Refresh failed. These are the last loaded rows.</span>
                        <AppButton variant="secondary" size="sm" loading={busy} onClick={() => loadRows(page)}>Try again</AppButton>
                    </div>
                )}

                {!busy && loadError && !data && (
                    <div className="stock-drill-state" role="alert">
                        <p>{loadError}</p>
                        <AppButton variant="secondary" size="sm" onClick={() => loadRows(page)}>
                            Try again
                        </AppButton>
                    </div>
                )}

                {!busy && data && rows.length === 0 && (
                    <div className="stock-drill-state">No tags found for this selection.</div>
                )}

                {data && rows.length > 0 && (
                    <>
                        <div className="stock-drill-meta">
                            <span><em>Rows</em><strong>{fmtN(rows.length, 0)}</strong></span>
                            <span><em>Total</em><strong>{fmtN(data.total, 0)}</strong></span>
                            <span><em>Branches</em><strong>{fmtN(data.branches, 0)}</strong></span>
                        </div>
                        <div className={`table-wrap stock-drill-table ${busy ? 'is-busy' : ''}`}>
                            <table className="data-table">
                                <thead>
                                    <tr>
                                        <th>Tag</th>
                                        <th>Branch</th>
                                        <th>Showroom</th>
                                        {columns.map((c) => (
                                            <th key={c} className={isNumericColumn(rows, c) ? 'num' : ''}>
                                                {isStockValueColumn(c) ? 'Stock Value' : c}
                                            </th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {rows.map((row, i) => (
                                        <tr key={`${row._tag_id || 'row'}-${i}`}>
                                            <td>{row._tag_id || '-'}</td>
                                            <td>{row._branch_code_now || row._branch_code || '-'}</td>
                                            <td>{row._branch_name_now || '-'}</td>
                                            {columns.map((c) => (
                                                <td key={c} className={isNumericColumn(rows, c) ? 'num' : ''}>
                                                    {fmtCellValue(row[c], c)}
                                                </td>
                                            ))}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </>
                )}
                </div>
                <AppPagination
                    page={data ? (data.pagination?.page ?? data.page ?? page) : page}
                    pageCount={data
                        ? (data.pagination?.pages ?? data.pages ?? Math.max(1, Math.ceil((data.total || 0) / PAGINATION_PAGE_SIZE)))
                        : 0}
                    totalRecords={data?.total || 0}
                    onChange={handlePage}
                    loading={busy}
                    ariaControls="stock-drill-results"
                    ariaLabel="Stock drill-down pagination"
                />
            </div>
        </div>
    );
};

export default StockDrilldownModal;
