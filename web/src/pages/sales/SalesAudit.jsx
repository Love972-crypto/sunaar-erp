import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';

import { salesApi } from '../../api/sales.js';
import {
    IconShield, IconSearch, IconRotate, IconDownload, IconCalendar,
} from '../../components/ui/Icons.jsx';
import { Pagination } from '../../components/ui/Pagination.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { canExportStock } from '../../utils/permissions.js';
import { toCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';

const todayYMD = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
};
const firstOfMonth = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-01`;
};

const PAGE_SIZE = 50;
const fmtN = (n) => Number(n || 0).toLocaleString('en-IN');
const fmtTime = (s) => {
    if (!s) return '-';
    const d = new Date(s);
    return d.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
};

export const SalesAudit = () => {
    const { user } = useAuth();
    const allowExport = canExportStock(user);

    const [from, setFrom]               = useState(firstOfMonth());
    const [to, setTo]                   = useState(todayYMD());
    const [rsoFilter, setRsoFilter]     = useState('');
    const [rsoDQ, setRsoDQ]             = useState('');
    const [q, setQ]                     = useState('');
    const [dQ, setDQ]                   = useState('');
    const [page, setPage]               = useState(1);
    const [data, setData]               = useState(null);
    const [busy, setBusy]               = useState(false);
    const [busyExport, setBusyExport]   = useState(false);

    const load = async (nextPage = page) => {
        setBusy(true);
        try {
            const r = await salesApi.rsoAudit({
                from, to, page: nextPage, perPage: PAGE_SIZE,
                q: dQ, rso: rsoDQ,
            });
            setData(r);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load audit log.'));
        } finally { setBusy(false); }
    };

    useEffect(() => { const t = setTimeout(() => setDQ(q.trim()),       250); return () => clearTimeout(t); }, [q]);
    useEffect(() => { const t = setTimeout(() => setRsoDQ(rsoFilter.trim()), 250); return () => clearTimeout(t); }, [rsoFilter]);

    useEffect(() => { setPage(1); load(1); /* eslint-disable-line */ }, [from, to, dQ, rsoDQ]);
    useEffect(() => { if (page > 1) load(page); /* eslint-disable-line */ }, [page]);

    const exportCsv = async () => {
        if (!allowExport) return;
        setBusyExport(true);
        try {
            const all = await fetchAllPages(
                (args) => salesApi.rsoAudit(args),
                { from, to, q: dQ, rso: rsoDQ },
            );
            if (!all.rows.length) { toast.error('Nothing to export.'); return; }
            const cols = [
                { key: 'sale_date',   label: 'Sale date',  format: (v) => String(v).slice(0,10) },
                { key: 'invno',       label: 'Bill (INVNO)' },
                { key: 'tagid',       label: 'Tag ID' },
                { key: 'old_rso',     label: 'Old RSO' },
                { key: 'new_rso',     label: 'New RSO' },
                { key: 'detected_at', label: 'Detected at', format: (v) => fmtTime(v) },
            ];
            downloadCsv(`sales-rso-audit-${from}-to-${to}.csv`, toCsv(all.rows, cols));
            toast.success(`${all.rows.length} rows downloaded.`);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Export failed.'));
        } finally { setBusyExport(false); }
    };

    const head = data?.head || {};

    return (
        <div className="page sales-page sales-audit-page">
            <section className="greet rise d1">
                <div className="label"><IconShield size={11}/> &nbsp;Sales - Audit Log</div>
                <h1 className="name">RSO Change Audit</h1>
                <p className="tag">
                    Every recorded RSO reassignment on existing sales rows. Detects mid-month
                    credit-grabbing and roster manipulation. Captured automatically on each daily sync.
                </p>
            </section>

            {/* Filters */}
            <section className="rise d2" style={{ display: 'flex', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap', marginBottom: 18 }}>
                <label className="date-field">
                    <span><IconCalendar size={11}/> &nbsp;From</span>
                    <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
                </label>
                <label className="date-field">
                    <span><IconCalendar size={11}/> &nbsp;To</span>
                    <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
                </label>
                <label className="date-field" style={{ minWidth: 220 }}>
                    <span>RSO filter</span>
                    <div className="search-control">
                        <input type="text" placeholder="Old OR new RSO name..."
                               value={rsoFilter} onChange={(e) => setRsoFilter(e.target.value)} />
                        <span><IconSearch size={14}/></span>
                    </div>
                </label>
                <label className="date-field" style={{ minWidth: 220, flex: 1 }}>
                    <span>Search (bill / tag / RSO)</span>
                    <div className="search-control">
                        <input type="text" placeholder="Bill #, tag ID or RSO..."
                               value={q} onChange={(e) => setQ(e.target.value)} />
                        <span><IconSearch size={14}/></span>
                    </div>
                </label>
                <button className="btn btn-ghost" onClick={() => load(page)} disabled={busy}
                        style={{ padding: '11px 16px', fontSize: 11 }}>
                    <IconRotate size={13}/> {busy ? 'Loading…' : 'Reload'}
                </button>
                {allowExport && (
                    <button className="btn-download" onClick={exportCsv} disabled={busyExport}>
                        <IconDownload size={13}/> {busyExport ? 'Exporting…' : 'Download CSV'}
                    </button>
                )}
            </section>

            {/* Headline KPI strip */}
            <section className="kpi-grid rise d2" style={{ marginBottom: 18 }}>
                <article className="kpi-card">
                    <div className="label">Total RSO changes</div>
                    <div className="value">{fmtN(head.total_changes)}</div>
                    <p className="hint">In the selected range.</p>
                </article>
                <article className="kpi-card">
                    <div className="label">Bills affected</div>
                    <div className="value">{fmtN(head.bills_affected)}</div>
                    <p className="hint">Unique invoices with changes.</p>
                </article>
                <article className="kpi-card">
                    <div className="label">Tags affected</div>
                    <div className="value">{fmtN(head.tags_affected)}</div>
                    <p className="hint">Unique tag IDs reassigned.</p>
                </article>
                <article className="kpi-card">
                    <div className="label">RSOs who got credit</div>
                    <div className="value">{fmtN(head.rsos_who_got_credit)}</div>
                    <p className="hint">Distinct "new RSO" names.</p>
                </article>
            </section>

            {/* Audit table */}
            <section className="rise d3 panel" style={{ marginBottom: 18 }}>
                <div className="panel-head">
                    <h3>Change history</h3>
                    <p>Latest changes first. Each row = one (bill, tag) whose RSO flipped between two daily syncs.</p>
                </div>
                {busy && <div className="empty">Loading audit log…</div>}
                {!busy && data && (
                    <>
                        <div className="result-meta" style={{ marginBottom: 8 }}>
                            <span><strong>{fmtN(data.total)}</strong> changes</span>
                            {(dQ || rsoDQ) && <span>filtered</span>}
                            <span>Showing {data.rows?.length || 0} on this page</span>
                        </div>
                        <div className="table-wrap">
                            <table className="data-table">
                                <thead>
                                    <tr>
                                        <th>Sale date</th>
                                        <th>Bill</th>
                                        <th>Tag</th>
                                        <th>Old RSO</th>
                                        <th>→</th>
                                        <th>New RSO</th>
                                        <th>Detected at</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {(data.rows || []).map((r) => (
                                        <tr key={r.id}>
                                            <td>{String(r.sale_date).slice(0,10)}</td>
                                            <td><strong>{r.invno}</strong></td>
                                            <td>{r.tagid}</td>
                                            <td><span style={{ color: '#dc2626', fontWeight: 600 }}>{r.old_rso || '(unset)'}</span></td>
                                            <td style={{ color: 'var(--text-muted)' }}>→</td>
                                            <td><span style={{ color: '#16a34a', fontWeight: 600 }}>{r.new_rso || '(unset)'}</span></td>
                                            <td>{fmtTime(r.detected_at)}</td>
                                        </tr>
                                    ))}
                                    {(!data.rows || data.rows.length === 0) && (
                                        <tr><td colSpan={7} className="empty">No RSO changes detected in this range. ✓</td></tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                        {data.total > PAGE_SIZE && (
                            <Pagination page={data.page} pages={data.pages} total={data.total}
                                        perPage={data.perPage} onPage={setPage} />
                        )}
                    </>
                )}
            </section>
        </div>
    );
};

export default SalesAudit;
