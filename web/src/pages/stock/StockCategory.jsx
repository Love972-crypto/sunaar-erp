import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { stockApi } from '../../api/stock.js';
import {
    IconRing, IconGem, IconCircle, IconBox, IconLayers,
    IconCalendar, IconSearch, IconRotate,
} from '../../components/ui/Icons.jsx';
import { Pagination } from '../../components/ui/Pagination.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';

const todayYMD = () => new Date().toISOString().slice(0, 10);
const PAGE_SIZE = 20;

const fmtN = (n) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });

const fmtCellValue = (v) => {
    if (v === null || v === undefined) return '-';
    if (v instanceof Date) return v.toLocaleDateString('en-IN');
    if (typeof v === 'object') return JSON.stringify(v);
    if (typeof v === 'number') return v.toLocaleString('en-IN', { maximumFractionDigits: 2 });
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) {
        const d = new Date(v); if (!isNaN(d)) return d.toLocaleDateString('en-IN');
    }
    return String(v);
};

const isNumericColumn = (rows, col) => {
    for (let i = 0; i < Math.min(rows.length, 20); i++) {
        const v = rows[i]?.[col];
        if (v === null || v === undefined || v === '') continue;
        if (typeof v !== 'number') return false;
    }
    return true;
};

const META = {
    'gold-plain': { label: 'Gold Plain',  icon: IconRing,   desc: 'Plain gold ornaments - chains, bangles, kadas, plain rings.' },
    'diamond':    { label: 'Diamond',     icon: IconGem,    desc: 'Diamond-set items across every branch.' },
    'pjws':       { label: 'PJWS',        icon: IconCircle, desc: 'Precious Jewel With Stone - coloured-stone fine jewellery.' },
    'other':      { label: 'Other Stock', icon: IconBox,    desc: 'Items not classified under the three buckets above.' },
};

export const StockCategory = () => {
    const { cat } = useParams();
    const meta = META[cat] || { label: cat, icon: IconLayers, desc: '' };
    const Icon = meta.icon;

    const [date, setDate]     = useState(todayYMD());
    const [q, setQ]           = useState('');
    const [debouncedQ, setDQ] = useState('');
    const [data, setData]     = useState(null);
    const [busy, setBusy]     = useState(false);
    const [page, setPage]     = useState(1);

    useEffect(() => {
        const t = setTimeout(() => setDQ(q.trim()), 250);
        return () => clearTimeout(t);
    }, [q]);

    const load = async (nextPage = page) => {
        setBusy(true);
        try {
            const res = await stockApi.byCategory(cat, {
                date,
                q: debouncedQ,
                page: nextPage,
                perPage: PAGE_SIZE,
            });
            setData(res);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load stock.'));
        } finally { setBusy(false); }
    };

    useEffect(() => {
        setPage(1);
        load(1);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cat, date, debouncedQ]);

    useEffect(() => {
        if (page === 1) return;
        load(page);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [page]);

    // Derive numeric column summaries (top 4 columns by total)
    const numericSummary = useMemo(() => {
        if (!data?.rows?.length) return [];
        const sample = data.rows.slice(0, 200);
        const cols = data.columns.filter((c) => isNumericColumn(sample, c) && !c.startsWith('_'));
        const sums = cols.map((c) => {
            let sum = 0, count = 0;
            for (const r of data.rows) {
                const v = r[c];
                if (typeof v === 'number' && !isNaN(v)) { sum += v; count += 1; }
            }
            return { col: c, sum, count };
        });
        sums.sort((a, b) => Math.abs(b.sum) - Math.abs(a.sum));
        return sums.slice(0, 4);
    }, [data]);

    return (
        <div className="page">
            <section className="greet rise d1">
                <div className="label"><Icon size={11}/> &nbsp;Stock - {meta.label}</div>
                <h1 className="name">{meta.label}</h1>
                <p className="tag">{meta.desc}</p>
            </section>

            {/* Controls */}
            <section className="rise d2 panel" style={{ marginBottom: 18 }}>
                <div className="report-head" style={{ marginBottom: 6 }}>
                    <div>
                        <h3>Filters</h3>
                        <p>Search within day-wise stock data and adjust the snapshot date.</p>
                    </div>
                    <div className="report-controls">
                        <label className="date-field">
                            <span>Date</span>
                            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
                        </label>
                        <label className="date-field" style={{ flex: 2, minWidth: 220 }}>
                            <span>Search</span>
                            <div className="search-control">
                                <input
                                    type="text"
                                    placeholder="Tag, branch, or any field..."
                                    value={q}
                                    onChange={(e) => setQ(e.target.value)}
                                />
                                <span>
                                    <IconSearch size={14}/>
                                </span>
                            </div>
                        </label>
                        <button className="btn btn-ghost" onClick={() => load(page)} disabled={busy}
                                style={{ padding: '11px 16px', fontSize: 11 }}>
                            <IconRotate size={13}/> {busy ? 'Loading...' : 'Reload'}
                        </button>
                    </div>
                </div>
            </section>

            {/* KPI strip */}
            <section className="kpi-grid rise d2" style={{ marginBottom: 18 }}>
                <article className="kpi-card">
                    <div className="label">Total tags</div>
                    <div className="value">{fmtN(data?.total)}</div>
                    <p className="hint">For {date}{debouncedQ ? ` - matching "${debouncedQ}"` : ''}</p>
                </article>
                <article className="kpi-card">
                    <div className="label">Branches</div>
                    <div className="value">{fmtN(data?.branches)}</div>
                    <p className="hint">Distinct branches contributing.</p>
                </article>
                {numericSummary.slice(0, 2).map((s) => (
                    <article key={s.col} className="kpi-card">
                        <div className="label">Sum {s.col}</div>
                        <div className="value">{fmtN(s.sum)}</div>
                        <p className="hint">Across {fmtN(s.count)} rows.</p>
                    </article>
                ))}
                {Array.from({ length: Math.max(0, 2 - numericSummary.length) }).map((_, i) => (
                    <article key={`empty-${i}`} className="kpi-card">
                        <div className="label">-</div>
                        <div className="value">-</div>
                        <p className="hint">Numeric column not detected.</p>
                    </article>
                ))}
            </section>

            {/* Result table */}
            <section className="rise d3 panel">
                {busy && (
                    <div className="running-card" style={{ margin: 0 }}>
                        <div className="running-head">
                            <div className="spinner" aria-hidden />
                            <div>
                                <div className="running-title">Loading {meta.label}...</div>
                                <div className="running-sub">Loading day-wise stock data.</div>
                            </div>
                        </div>
                    </div>
                )}

                {!busy && data && data.rowCount === 0 && (
                    <div className="empty">No {meta.label.toLowerCase()} rows for {date}.</div>
                )}

                {!busy && data && data.rowCount > 0 && (
                    <>
                        <div className="result-meta">
                            <span><strong>{fmtN(data.rowCount)}</strong> rows on page</span>
                            <span>Total - {fmtN(data.total)}</span>
                            <span>Branches - {fmtN(data.branches)}</span>
                        </div>
                        <div className="table-wrap result-fade" style={{ marginTop: 8 }}>
                            <table className="data-table">
                                <thead>
                                    <tr>
                                        <th>Tag</th>
                                        <th>Branch</th>
                                        {data.columns.map((c) => (
                                            <th key={c}
                                                className={isNumericColumn(data.rows, c) ? 'num' : ''}>{c}</th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {data.rows.map((row, i) => (
                                        <tr key={i}>
                                            <td>{row._tag_id || '-'}</td>
                                            <td>{row._branch_code || '-'}</td>
                                            {data.columns.map((c) => (
                                                <td key={c} className={isNumericColumn(data.rows, c) ? 'num' : ''}>
                                                    {fmtCellValue(row[c])}
                                                </td>
                                            ))}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        <Pagination
                            page={page}
                            pages={data.pagination?.pages || Math.max(1, Math.ceil((data.total || 0) / PAGE_SIZE))}
                            total={data.total || 0}
                            perPage={data.pagination?.perPage || PAGE_SIZE}
                            onPage={setPage}
                        />
                    </>
                )}
            </section>
        </div>
    );
};

export default StockCategory;
