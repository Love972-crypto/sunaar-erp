import { useEffect, useRef, useState } from 'react';
import { IconChevD, IconSearch, IconX } from './Icons.jsx';
import { Pagination } from './Pagination.jsx';
import { TableSkeleton } from './TableSkeleton.jsx';
import { CardGridSkeleton } from './AsyncContentRegion.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';

/**
 * Professional table with built-in search + pagination.
 * Mobile (< 720px): rows collapse into stacked cards.
 *
 * Props:
 *   columns:   [{ key, header, render?(row), align?: 'right', width? }, ...]
 *   rows:      array
 *   total:     number      (total across all pages)
 *   page:      number
 *   pages:     number
 *   perPage:   number
 *   onPerPage: (perPage) => void
 *   onPage:    (page) => void
 *   onSearch:  (q) => void
 *   searchValue: string
 *   loading:   boolean
 *   actions:   (row) => ReactNode      (right-side action buttons per row)
 *   rightSlot: ReactNode               (header right side - e.g. Add button)
 *   emptyText: string
 */
export const DataTable = ({
    columns, rows = [], total = 0, page = 1, pages = 1, perPage = PAGINATION_PAGE_SIZE,
    onPage, onPerPage, onSearch, searchValue = '', loading = false,
    actions, rightSlot, emptyText = 'No records.',
    title, subtitle,
}) => {
    const [q, setQ] = useState(searchValue);
    const [toolsOpen, setToolsOpen] = useState(false);
    const mobileTitleColumn = columns[0];
    const mobileMetaColumn = columns[1];
    const mobileDetailColumns = columns.length > 2 ? columns.slice(2) : [];

    // Live debounced search - fires onSearch ~250ms after typing stops,
    // so user never has to press Enter.
    const onSearchRef = useRef(onSearch);
    useEffect(() => { onSearchRef.current = onSearch; }, [onSearch]);
    const firstRunRef = useRef(true);
    useEffect(() => {
        if (firstRunRef.current && q === searchValue) {
            firstRunRef.current = false;
            return;
        }
        const t = setTimeout(() => onSearchRef.current?.(q), 250);
        return () => clearTimeout(t);
    }, [q]); // eslint-disable-line

    return (
        <div className="dt rise d1">
            <div className="dt-head">
                <div>
                    {title && <h3 className="dt-title">{title}</h3>}
                    {subtitle && <p className="dt-sub">{subtitle}</p>}
                </div>
                <div className="dt-controls">
                    {onSearch && (
                        <div className="dt-search">
                            <IconSearch size={14}/>
                            <input
                                type="text"
                                placeholder="Search..."
                                value={q}
                                onChange={(e) => setQ(e.target.value)}
                            />
                            {q && (
                                <button type="button" className="dt-search-clear"
                                        onClick={() => setQ('')} aria-label="Clear">
                                    <IconX size={12}/>
                                </button>
                            )}
                        </div>
                    )}
                    {rightSlot && <div className="dt-tools-desktop">{rightSlot}</div>}
                    {rightSlot && (
                        <button
                            type="button"
                            className={`dt-tools-toggle ${toolsOpen ? 'is-open' : ''}`}
                            onClick={() => setToolsOpen((v) => !v)}
                            aria-expanded={toolsOpen}
                        >
                            Filters & actions <IconChevD size={12} />
                        </button>
                    )}
                </div>
            </div>
            {rightSlot && (
                <div className={`dt-tools-mobile ${toolsOpen ? 'is-open' : ''}`}>
                    {rightSlot}
                </div>
            )}

            {/* Desktop / tablet table */}
            <div className={`dt-wrap async-table-region ${loading ? 'is-busy' : ''}`}>
                {loading && rows.length === 0 && (
                    <TableSkeleton
                        columns={columns.map((c) => c.header)}
                        rows={8}
                        className="dt-table table-skeleton"
                    />
                )}
                {(!loading || rows.length > 0) && (
                <table className="dt-table">
                    <thead>
                        <tr>
                            {columns.map((c) => (
                                <th key={c.key}
                                    style={{ width: c.width, textAlign: c.align || 'left' }}>
                                    {c.header}
                                </th>
                            ))}
                            {actions && <th style={{ width: 100, textAlign: 'right' }}>Actions</th>}
                        </tr>
                    </thead>
                    <tbody>
                        {!loading && rows.length === 0 && (
                            <tr><td colSpan={columns.length + (actions ? 1 : 0)} className="dt-state">{emptyText}</td></tr>
                        )}
                        {rows.map((row, i) => (
                            <tr key={row.id ?? row._key ?? i}>
                                {columns.map((c) => (
                                    <td key={c.key} style={{ textAlign: c.align || 'left' }}>
                                        {c.render ? c.render(row) : (row[c.key] ?? '-')}
                                    </td>
                                ))}
                                {actions && (
                                    <td style={{ textAlign: 'right' }}>
                                        <div className="dt-actions">{actions(row)}</div>
                                    </td>
                                )}
                            </tr>
                        ))}
                    </tbody>
                </table>
                )}
            </div>

            {/* Mobile cards */}
            <div
                className={`dt-cards async-content-region ${loading ? 'is-busy' : ''} ${loading && rows.length === 0 ? 'is-loading-shell' : ''}`}
                style={loading && rows.length === 0 ? { minHeight: 240 } : undefined}
            >
                {loading && rows.length === 0 && <CardGridSkeleton cards={5} />}
                {!loading && rows.length === 0 && <div className="dt-state">{emptyText}</div>}
                {rows.map((row, i) => (
                    <div key={row.id ?? row._key ?? i} className="dt-card">
                        {mobileTitleColumn && (
                            <div className="dt-card-top">
                                <div className="dt-card-title">
                                    {mobileTitleColumn.render
                                        ? mobileTitleColumn.render(row)
                                        : (row[mobileTitleColumn.key] ?? '-')}
                                </div>
                                {mobileMetaColumn && (
                                    <div className="dt-card-meta">
                                        {mobileMetaColumn.render
                                            ? mobileMetaColumn.render(row)
                                            : (row[mobileMetaColumn.key] ?? '-')}
                                    </div>
                                )}
                            </div>
                        )}
                        {mobileDetailColumns.map((c) => (
                            <div key={c.key} className="dt-card-row">
                                <span className="dt-card-key">{c.header}</span>
                                <span className="dt-card-val">
                                    {c.render ? c.render(row) : (row[c.key] ?? '-')}
                                </span>
                            </div>
                        ))}
                        {actions && <div className="dt-card-actions">{actions(row)}</div>}
                    </div>
                ))}
            </div>

            <Pagination page={page} pages={pages} total={total} perPage={perPage}
                        onPage={onPage} onPerPage={onPerPage} loading={loading} attached />
        </div>
    );
};

export default DataTable;
