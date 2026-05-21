import { useEffect, useState, Fragment } from 'react';
import toast from 'react-hot-toast';

import { salesApi } from '../../api/sales.js';
import {
    IconShield, IconSearch, IconRotate, IconDownload,
    IconCheck, IconX, IconReports, IconClock,
} from '../../components/ui/Icons.jsx';
import { SalesDateField } from '../../components/sales/SalesDateField.jsx';
import { AppPagination, AppButton } from '../../components/shared/index.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { canExportStock } from '../../utils/permissions.js';
import { toCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';
import { prettyDate } from '../../utils/numberFormat.js';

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

const isAdmin = (user) => ['super_admin', 'admin'].includes(user?.role);

/* Status pill — colour-coded chip for net_status. */
const StatusPill = ({ status }) => {
    const map = {
        active:   { label: 'Active',   tone: 'is-active' },
        resolved: { label: 'Resolved', tone: 'is-resolved' },
        reviewed: { label: 'Reviewed', tone: 'is-reviewed' },
    };
    const m = map[status] || map.active;
    return (
        <span className={`sales-status-pill ${m.tone}`}>
            <span className={`sales-status-dot ${m.tone}`} />
            {m.label}
        </span>
    );
};

export const SalesAudit = () => {
    usePageHeaderSet({
        label: 'Sales',
        title: 'Audit Log',
        tag: 'Review RSO changes with status, notes and drill-down timelines.',
    });

    const { user } = useAuth();
    const allowExport = canExportStock(user);
    const admin = isAdmin(user);

    const [from, setFrom]               = useState(firstOfMonth());
    const [to, setTo]                   = useState(todayYMD());
    const [q, setQ]                     = useState('');
    const [dQ, setDQ]                   = useState('');
    const [statusFilter, setStatusFilter] = useState('active');
    const [page, setPage]               = useState(1);
    const [perPage, setPerPage]         = useState(PAGE_SIZE);
    const [data, setData]               = useState(null);
    const [busy, setBusy]               = useState(false);
    const [busyExport, setBusyExport]   = useState(false);
    const [busyRow, setBusyRow]         = useState(null);
    const [noteFor, setNoteFor]         = useState(null);   // { key, note } when open
    const [expanded, setExpanded]       = useState({});
    const [detailRows, setDetailRows]   = useState({});
    const [detailBusy, setDetailBusy]   = useState({});
    const [detailError, setDetailError] = useState({});

    const rowKey = (r) =>
        `${String(r.sale_date).slice(0,10)}::${r.invno}::${r.tagid}`;

    const load = async (nextPage = page) => {
        setBusy(true);
        try {
            const r = await salesApi.rsoAuditSummary({
                from, to, page: nextPage, perPage,
                q: dQ, status: statusFilter,
            });
            setData(r);
            setExpanded({});
            setDetailRows({});
            setDetailBusy({});
            setDetailError({});
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load audit log.'));
        } finally { setBusy(false); }
    };

    const handlePage = (nextPage) => {
        setPage(nextPage);
        load(nextPage);
    };

    const loadDetail = async (r, key = rowKey(r)) => {
        if (detailRows[key] || detailBusy[key]) return;
        const saleDate = String(r.sale_date).slice(0, 10);
        setDetailBusy((s) => ({ ...s, [key]: true }));
        setDetailError((s) => ({ ...s, [key]: '' }));
        try {
            const detail = await salesApi.rsoAudit({
                from: saleDate,
                to: saleDate,
                page: 1,
                perPage: 200,
                sale_date: saleDate,
                invno: r.invno,
                tagid: r.tagid,
            });
            setDetailRows((s) => ({ ...s, [key]: detail.rows || [] }));
        } catch (err) {
            const message = getApiErrorMessage(err, 'Could not load change timeline.');
            setDetailError((s) => ({ ...s, [key]: message }));
            toast.error(message);
        } finally {
            setDetailBusy((s) => ({ ...s, [key]: false }));
        }
    };

    const toggleDetail = (r) => {
        const key = rowKey(r);
        const willOpen = !expanded[key];
        setExpanded((s) => ({ ...s, [key]: willOpen }));
        if (willOpen) loadDetail(r, key);
    };

    useEffect(() => { const t = setTimeout(() => setDQ(q.trim()), 250); return () => clearTimeout(t); }, [q]);
    useEffect(() => { setPage(1); load(1); /* eslint-disable-line */ }, [from, to, dQ, statusFilter, perPage]);
    useEffect(() => { if (page > 1) load(page); /* eslint-disable-line */ }, [page]);

    const exportCsv = async () => {
        if (!allowExport) return;
        setBusyExport(true);
        try {
            const all = await fetchAllPages(
                (args) => salesApi.rsoAuditSummary(args),
                { from, to, q: dQ, status: statusFilter },
            );
            if (!all.rows.length) { toast.error('Nothing to export.'); return; }
            const cols = [
                { key: 'sale_date',    label: 'Sale date',  format: (v) => String(v).slice(0,10) },
                { key: 'invno',        label: 'Bill (INVNO)' },
                { key: 'tagid',        label: 'Tag ID' },
                { key: 'branch_code',  label: 'Showroom' },
                { key: 'first_old_rso',label: 'First / Original RSO' },
                { key: 'last_new_rso', label: 'Latest / Current RSO' },
                { key: 'flips',        label: 'Flip count' },
                { key: 'net_status',   label: 'Status' },
                { key: 'first_detected', label: 'First detected', format: (v) => fmtTime(v) },
                { key: 'last_detected',  label: 'Last detected',  format: (v) => fmtTime(v) },
                { key: 'reviewer_name',  label: 'Reviewed by' },
                { key: 'reviewed_at',    label: 'Reviewed at',    format: (v) => fmtTime(v) },
                { key: 'review_note',    label: 'Review note' },
            ];
            downloadCsv(`sales-rso-audit-summary-${from}-to-${to}.csv`, toCsv(all.rows, cols));
            toast.success(`${all.rows.length} rows downloaded.`);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Export failed.'));
        } finally { setBusyExport(false); }
    };

    const markReviewed = async (r, note = null) => {
        if (!admin) return;
        const key = rowKey(r);
        setBusyRow(key);
        try {
            await salesApi.rsoAuditMarkReviewed({
                sale_date: String(r.sale_date).slice(0,10),
                invno: r.invno, tagid: r.tagid, note,
            });
            toast.success('Marked reviewed.');
            setNoteFor(null);
            await load(page);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not mark reviewed.'));
        } finally { setBusyRow(null); }
    };

    const unmarkReviewed = async (r) => {
        if (!admin) return;
        const key = rowKey(r);
        setBusyRow(key);
        try {
            await salesApi.rsoAuditUnmarkReviewed({
                sale_date: String(r.sale_date).slice(0,10),
                invno: r.invno, tagid: r.tagid,
            });
            toast.success('Review removed.');
            await load(page);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not undo review.'));
        } finally { setBusyRow(null); }
    };

    const head = data?.head || {};

    return (
        <div className="page sales-page sales-audit-page">
            <section className="greet rise d1">
                <div className="label"><IconShield size={11}/> &nbsp;Sales - Audit Log</div>
                <h1 className="name">RSO Change Audit</h1>
                <p className="tag">
                    Net-status view: each row = one (bill, tag) whose RSO changed.
                    Auto-reverted flips show as <strong>resolved</strong>; genuine changes
                    show as <strong>active</strong> until an admin marks them reviewed.
                </p>
            </section>

            {/* Filters */}
            <section className="rise d2 report-controls sales-audit-filters" style={{ marginBottom: 'var(--space-3)' }}>
                <SalesDateField label="From" value={from} onChange={setFrom} />
                <SalesDateField label="To" value={to} onChange={setTo} />
                <label className="date-field" style={{ minWidth: 240, flex: 1 }}>
                    <span>Search (bill / tag / RSO)</span>
                    <div className="search-control">
                        <input type="text" placeholder="Bill #, tag ID or RSO..."
                               value={q} onChange={(e) => setQ(e.target.value)} />
                        <span><IconSearch size={14}/></span>
                    </div>
                </label>
                <AppButton variant="ghost" size="md" onClick={() => load(page)} disabled={busy}
                           icon={<IconRotate size={13} />} loading={busy}>
                    {busy ? 'Loading…' : 'Reload'}
                </AppButton>
                {allowExport && (
                    <AppButton variant="ghost" size="md" onClick={exportCsv} disabled={busyExport}
                               icon={<IconDownload size={13} />} loading={busyExport}>
                        {busyExport ? 'Exporting…' : 'Download CSV'}
                    </AppButton>
                )}
            </section>

            {/* Status filter chips */}
            <section className="rise d2 sales-audit-status" style={{ marginBottom: 'var(--section-gap)' }}>
                <div className="seg-toggle">
                    <button type="button"
                            className={`seg-btn ${statusFilter === 'active' ? 'is-on' : ''}`}
                            onClick={() => setStatusFilter('active')}>
                        <span className="sales-status-dot is-active" aria-hidden /> Active ({fmtN(head.active_count)})
                    </button>
                    <button type="button"
                            className={`seg-btn ${statusFilter === 'resolved' ? 'is-on' : ''}`}
                            onClick={() => setStatusFilter('resolved')}>
                        <span className="sales-status-dot is-resolved" aria-hidden /> Resolved ({fmtN(head.resolved_count)})
                    </button>
                    <button type="button"
                            className={`seg-btn ${statusFilter === 'reviewed' ? 'is-on' : ''}`}
                            onClick={() => setStatusFilter('reviewed')}>
                        <span className="sales-status-dot is-reviewed" aria-hidden /> Reviewed ({fmtN(head.reviewed_count)})
                    </button>
                    <button type="button"
                            className={`seg-btn ${statusFilter === 'all' ? 'is-on' : ''}`}
                            onClick={() => setStatusFilter('all')}>
                        All ({fmtN(head.total_groups)})
                    </button>
                </div>
            </section>
            {/* Headline KPI strip */}
            <section className="kpi-grid rise d2" style={{ marginBottom: 'var(--section-gap)' }}>
                <article className="kpi-card">
                    <div className="label">Total bills with changes</div>
                    <div className="value">{fmtN(head.total_groups)}</div>
                    <p className="hint">Unique (bill, tag) groups.</p>
                                    <span className="sales-kpi-icon" aria-hidden><IconReports /></span>
</article>
                <article className="kpi-card" style={{ borderTop: 'var(--app-border-width) solid var(--danger)' }}>
                    <div className="label">Active (needs attention)</div>
                    <div className="value">{fmtN(head.active_count)}</div>
                    <p className="hint">RSO actually changed, not yet reviewed.</p>
                                    <span className="sales-kpi-icon" aria-hidden><IconShield /></span>
</article>
                <article className="kpi-card" style={{ borderTop: 'var(--app-border-width) solid var(--success)' }}>
                    <div className="label">Resolved (auto)</div>
                    <div className="value">{fmtN(head.resolved_count)}</div>
                    <p className="hint">Flip got reverted — net change = 0.</p>
                                    <span className="sales-kpi-icon" aria-hidden><IconCheck /></span>
</article>
                <article className="kpi-card" style={{ borderTop: 'var(--app-border-width) solid var(--text-muted)' }}>
                    <div className="label">Reviewed by admin</div>
                    <div className="value">{fmtN(head.reviewed_count)}</div>
                    <p className="hint">Manually OK'd.</p>
                                    <span className="sales-kpi-icon" aria-hidden><IconClock /></span>
</article>
            </section>

            {/* Audit table */}
            <section className="rise d3 panel" style={{ marginBottom: 'var(--section-gap)' }}>
                <div className="panel-head">
                    <h3>
                        {statusFilter === 'active'   ? 'Active changes (needs review)' :
                         statusFilter === 'resolved' ? 'Auto-resolved (no net change)' :
                         statusFilter === 'reviewed' ? 'Reviewed by admin' :
                                                      'All changes'}
                    </h3>
                    <p>One row per (bill, tag) — collapsed flip-history. Click "Detail" for timeline.</p>
                </div>
                {busy && !data && <div className="empty">Loading audit log…</div>}
                {data && (
                    <>
                        <div className="result-meta" style={{ marginBottom: 'var(--space-2)' }}>
                            <span><strong>{fmtN(data.total)}</strong> groups</span>
                            {dQ && <span>matching "{dQ}"</span>}
                            <span>Showing {data.rows?.length || 0} on this page</span>
                        </div>
                        <div className={`table-wrap ${busy ? 'is-busy' : ''}`}>
                            <table className="data-table">
                                <thead>
                                    <tr>
                                        <th>Sale date</th>
                                        <th>Bill</th>
                                        <th>Tag</th>
                                        <th>Showroom</th>
                                        <th>Original RSO</th>
                                        <th>→</th>
                                        <th>Current RSO</th>
                                        <th className="num">Flips</th>
                                        <th>Status</th>
                                        <th>Action</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {(data.rows || []).map((r) => {
                                        const key = rowKey(r);
                                        const isExpanded = !!expanded[key];
                                        const showNoteInput = noteFor?.key === key;
                                        return (
                                            <Fragment key={key}>
                                                <tr>
                                                    <td>{prettyDate(String(r.sale_date).slice(0,10))}</td>
                                                    <td><strong>{r.invno}</strong></td>
                                                    <td>{r.tagid}</td>
                                                    <td>
                                                        <span style={{
                                                            display: 'inline-block', padding: 'var(--space-1) var(--space-2)',
                                                            background: 'var(--color-canvas-very-subtle)', borderRadius: 'var(--radius-xs)',
                                                            fontSize: 'var(--fs-label)', fontWeight: 'var(--font-weight-label)',
                                                        }}>{r.branch_code || '—'}</span>
                                                    </td>
                                                    <td><span style={{ color: 'var(--danger)', fontWeight: 600 }}>{r.first_old_rso || '(unset)'}</span></td>
                                                    <td style={{ color: 'var(--text-muted)' }}>→</td>
                                                    <td><span style={{ color: 'var(--success)', fontWeight: 600 }}>{r.last_new_rso || '(unset)'}</span></td>
                                                    <td className="num">{r.flips}</td>
                                                    <td><StatusPill status={r.net_status} /></td>
                                                    <td>
                                                        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                                                            <button type="button"
                                                                    onClick={() => toggleDetail(r)}
                                                                    style={{
                                                                        padding: 'var(--space-1) var(--space-2)', fontSize: 'var(--fs-label)',
                                                                        background: 'transparent',
                                                                        border: '1px solid var(--border)',
                                                                        borderRadius: 'var(--radius-xs)', cursor: 'pointer',
                                                                    }}>
                                                                {isExpanded ? 'Hide' : 'Detail'}
                                                            </button>
                                                            {admin && r.net_status !== 'reviewed' && (
                                                                <button type="button"
                                                                        disabled={busyRow === key}
                                                                        onClick={() => setNoteFor({ key, note: '' })}
                                                                        style={{
                                                                            padding: 'var(--space-1) var(--space-2)', fontSize: 'var(--fs-label)',
                                                                            background: 'var(--success)', color: 'var(--text-inv)',
                                                                            border: 'none', borderRadius: 'var(--radius-xs)',
                                                                            cursor: 'pointer',
                                                                        }}>
                                                                    <IconCheck size={11}/> Mark Reviewed
                                                                </button>
                                                            )}
                                                            {admin && r.net_status === 'reviewed' && (
                                                                <button type="button"
                                                                        disabled={busyRow === key}
                                                                        onClick={() => unmarkReviewed(r)}
                                                                        style={{
                                                                            padding: 'var(--space-1) var(--space-2)', fontSize: 'var(--fs-label)',
                                                                            background: 'transparent', color: 'var(--text-muted)',
                                                                            border: '1px solid var(--border)', borderRadius: 'var(--radius-xs)',
                                                                            cursor: 'pointer',
                                                                        }}>
                                                                    <IconX size={11}/> Undo review
                                                                </button>
                                                            )}
                                                        </div>
                                                    </td>
                                                </tr>
                                                {showNoteInput && (
                                                    <tr style={{ background: 'var(--color-accent-soft)' }}>
                                                        <td colSpan={10}>
                                                            <div style={{ padding: 'var(--space-3) var(--space-2)', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                                                                <span style={{ fontSize: 12 }}>Reason / note (optional):</span>
                                                                <input type="text"
                                                                       value={noteFor.note}
                                                                       onChange={(e) => setNoteFor({ ...noteFor, note: e.target.value })}
                                                                       style={{ flex: 1, minWidth: 240, padding: 'var(--space-1-5) var(--space-3)', border: 'var(--app-border-width) solid var(--border)', borderRadius: 'var(--radius-xs)' }}
                                                                       placeholder="e.g. Manager approved transfer to Avinash"
                                                                       autoFocus />
                                                                <button type="button"
                                                                        disabled={busyRow === key}
                                                                        onClick={() => markReviewed(r, noteFor.note || null)}
                                                                        className="btn btn-ghost"
                                                                        style={{ padding: 'var(--space-2) var(--space-4)', fontSize: 'var(--fs-label)', background: 'var(--success)', color: 'var(--text-inv)' }}>
                                                                    {busyRow === key ? 'Saving…' : 'Save review'}
                                                                </button>
                                                                <button type="button"
                                                                        onClick={() => setNoteFor(null)}
                                                                        className="btn btn-ghost"
                                                                        style={{ padding: 'var(--space-2) var(--space-4)', fontSize: 11 }}>
                                                                    Cancel
                                                                </button>
                                                            </div>
                                                        </td>
                                                    </tr>
                                                )}
                                                {isExpanded && (
                                                    <tr style={{ background: 'var(--color-row-alt)' }}>
                                                        <td colSpan={10}>
                                                            <div style={{ padding: 'var(--card-pad-sm)', fontSize: 'var(--fs-label)', color: 'var(--text-muted)' }}>
                                                                <div><strong>First detected:</strong> {fmtTime(r.first_detected)}</div>
                                                                <div><strong>Last detected:</strong> {fmtTime(r.last_detected)}</div>
                                                                <div><strong>Total flips:</strong> {r.flips}</div>
                                                                {detailBusy[key] && <div className="rso-audit-loading">Loading change timeline...</div>}
                                                                {detailError[key] && <div className="rso-audit-error">{detailError[key]}</div>}
                                                                {!detailBusy[key] && !detailError[key] && (
                                                                    <div className="rso-audit-timeline">
                                                                        {(detailRows[key] || []).slice().reverse().map((d, i) => (
                                                                            <div className="rso-audit-step" key={d.id || `${key}-${i}`}>
                                                                                <div className="rso-audit-step-index">{i + 1}</div>
                                                                                <div className="rso-audit-step-body">
                                                                                    <div className="rso-audit-step-top">
                                                                                        <strong>{fmtTime(d.detected_at)}</strong>
                                                                                        <span>{prettyDate(String(d.sale_date).slice(0, 10))}</span>
                                                                                    </div>
                                                                                    <div className="rso-audit-change">
                                                                                        <span className="is-old">{d.old_rso || '(unset)'}</span>
                                                                                        <span>to</span>
                                                                                        <span className="is-new">{d.new_rso || '(unset)'}</span>
                                                                                        <small>{d.branch_code || r.branch_code || '-'}</small>
                                                                                    </div>
                                                                                </div>
                                                                            </div>
                                                                        ))}
                                                                        {!(detailRows[key] || []).length && (
                                                                            <div className="rso-audit-loading">No timeline rows found for this bill/tag.</div>
                                                                        )}
                                                                    </div>
                                                                )}
                                                                {r.reviewed_at && (
                                                                    <>
                                                                        <div style={{ marginTop: 'var(--space-1-5)' }}>
                                                                            <strong>Reviewed by:</strong> {r.reviewer_name || '—'} at {fmtTime(r.reviewed_at)}
                                                                        </div>
                                                                        {r.review_note && <div><strong>Note:</strong> {r.review_note}</div>}
                                                                    </>
                                                                )}
                                                            </div>
                                                        </td>
                                                    </tr>
                                                )}
                                            </Fragment>
                                        );
                                    })}
                                    {(!data.rows || data.rows.length === 0) && (
                                        <tr><td colSpan={10} className="empty">
                                            {statusFilter === 'active'
                                                ? 'No active RSO changes — looking clean ✓'
                                                : 'No rows in this view.'}
                                        </td></tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                        {data.total > 0 && (
                            <AppPagination
                                currentPage={data.page}
                                totalPages={data.pages}
                                totalItems={data.total}
                                pageSize={data.perPage}
                                onPageChange={handlePage}
                                onPageSizeChange={(v) => { setPage(1); setPerPage(v); }}
                            />
                        )}
                    </>
                )}
            </section>
        </div>
    );
};

export default SalesAudit;
