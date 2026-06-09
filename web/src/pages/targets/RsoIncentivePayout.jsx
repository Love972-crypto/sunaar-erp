import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import toast from 'react-hot-toast';

import { targetsApi, downloadBlob } from '../../api/targets.js';
import { PageContainer, AppButton, AppPagination } from '../../components/shared/index.js';
import { IconChevR, IconChevD } from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { compactRs, prettyMonth } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import '../../styles/targets.css';

const currentMonth = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
const rs = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;

/* One head's payout line inside the expanded panel. */
const HeadLine = ({ label, h }) => {
    if (!h) return null;
    const bits = [];
    if (h.slab_pay != null)      bits.push(`slab ${rs(h.slab_pay)}${h.slab_rate != null ? ` @${h.slab_rate}%` : ''}`);
    if (h.tag_bonus_pay)         bits.push(`tag +${rs(h.tag_bonus_pay)}`);
    if (h.special_pay)           bits.push(`special ${rs(h.special_pay)}`);
    if (h.pay != null)           bits.push(`${rs(h.pay)}`);
    if (h.negative_cut)          bits.push(`− cut ${rs(h.negative_cut)}`);
    return (
        <div className="tva-mini">
            <div className="tva-mini__top">
                <span className="tva-mini__label">{label}{h.slab_down ? <span className="tva-tag">−{h.slab_down} slab</span> : null}</span>
                <span className="tva-pill tva-pill--good">{rs(h.total)}</span>
            </div>
            <div className="tva-mini__sub">
                {h.achievement_pct != null && <>ach {h.achievement_pct}% · </>}
                {h.target != null && <>target {compactRs(h.target)} · actual {compactRs(h.actual)} · </>}
                {bits.join(' · ')}
                {h.gates?.length ? ` · gate: ${h.gates.join(', ')}` : ''}
            </div>
        </div>
    );
};

const PayRow = ({ row, open, onToggle }) => (
    <div className={`tva-rso-card ${open ? 'is-open' : ''}`}>
        <button type="button" className="tva-perf-head" onClick={onToggle} aria-expanded={open}>
            <span className="tva-perf-id">{row.emp_code || '—'}</span>
            <span className="tva-perf-name">
                <span className="tva-rso-name__text">{row.name}</span>
                {row.branch_code && <span className="tva-perf-branch">{row.branch_code}</span>}
            </span>
            <span className="tva-perf-metric">
                <span className="tva-pill tva-pill--good">{rs(row.total)}</span>
            </span>
            <span className="tva-rso-chev">{open ? <IconChevD size={16} /> : <IconChevR size={16} />}</span>
        </button>
        <AnimatePresence initial={false}>
            {open && (
                <motion.div key="body" className="tva-rso-body"
                    initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.22, ease: [0.4, 0, 0.2, 1] }}>
                    <div className="tva-perf-grid">
                        <HeadLine label="Diamond"        h={row.heads?.diamond} />
                        <HeadLine label="Antique / PJWS" h={row.heads?.antique} />
                        <HeadLine label="Kitty"          h={row.heads?.kitty} />
                        <HeadLine label="Collection"     h={row.heads?.collection} />
                        <HeadLine label="Special (other cats)" h={row.heads?.special_other} />
                    </div>
                </motion.div>
            )}
        </AnimatePresence>
    </div>
);

export default function RsoIncentivePayout() {
    const [params, setParams] = useSearchParams();
    const month = params.get('month') || currentMonth();

    usePageHeaderSet({
        label: 'Performance', title: 'RSO Incentive (payout)',
        tag: 'Each RSO’s computed ₹ incentive from the locked config + live actuals.',
    });

    const { user } = useAuth();
    const isAdmin = ['super_admin', 'admin'].includes(user?.role);

    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [q, setQ] = useState('');
    const [page, setPage] = useState(1);
    const [perPage, setPerPage] = useState(25);
    const [openKeys, setOpenKeys] = useState(() => new Set());
    const [live, setLive] = useState(false);          // admin: view live numbers even when finalized
    const [finalizing, setFinalizing] = useState(false);

    const load = useCallback(async () => {
        setLoading(true); setError(null);
        try { setData(await targetsApi.incentivePayout(month, live)); }
        catch (e) { setError(getApiErrorMessage(e)); }
        finally { setLoading(false); }
    }, [month, live]);
    useEffect(() => { load(); }, [load]);
    useEffect(() => { setPage(1); }, [q, month]);

    /* Keep it live: recompute every 10 min while open — but a finalized snapshot
       is frozen, so don't poll it. */
    useEffect(() => {
        if (data?.finalized && !live) return;
        const id = setInterval(() => {
            targetsApi.incentivePayout(month, live).then(setData).catch(() => {});
        }, 10 * 60 * 1000);
        return () => clearInterval(id);
    }, [month, live, data?.finalized]);

    const finalize = async () => {
        if (!window.confirm(`${prettyMonth(month)} ka incentive finalize & save karein? Yeh us mahine ka payout freeze kar dega (baad mein Re-finalize se update ho sakta hai).`)) return;
        setFinalizing(true);
        try {
            const r = await targetsApi.finalizeIncentive(month);
            toast.success(`Finalized — ${r.count} RSOs · ${rs(r.grandTotal)}`);
            setLive(false); load();
        } catch (e) { toast.error(getApiErrorMessage(e)); }
        finally { setFinalizing(false); }
    };

    const toggle = (k) => setOpenKeys((s) => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n; });

    const rows = useMemo(() => {
        const src = data?.rows || [];
        const n = q.trim().toLowerCase();
        return n ? src.filter((r) => `${r.name || ''} ${r.emp_code || ''} ${r.branch_code || ''}`.toLowerCase().includes(n)) : src;
    }, [data, q]);
    const pageRows = rows.slice((page - 1) * perPage, (page - 1) * perPage + perPage);

    const download = () => {
        const head = ['Emp Code', 'Name', 'Branch', 'Diamond', 'Antique/PJWS', 'Kitty', 'Collection', 'Special(other)', 'Total'];
        const lines = (data?.rows || []).map((r) => [
            r.emp_code || '', `"${(r.name || '').replace(/"/g, '""')}"`, r.branch_code || '',
            r.heads?.diamond?.total || 0, r.heads?.antique?.total || 0, r.heads?.kitty?.total || 0,
            r.heads?.collection?.total || 0, r.heads?.special_other?.total || 0, r.total || 0,
        ].join(','));
        const csv = head.join(',') + '\n' + lines.join('\n') + '\n';
        downloadBlob(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }), `rso-incentive-${month}.csv`);
    };

    return (
        <PageContainer>
            <div className="tva-toolbar">
                <input type="month" className="tva-input" style={{ width: 'auto' }} value={month} max={currentMonth()}
                    onChange={(e) => setParams({ month: e.target.value || currentMonth() })} aria-label="Select month" />
                {data?.scheme && <span className={`tva-status tva-status--${data.scheme.status}`}>{data.locked ? 'Locked' : 'Draft'} · {prettyMonth(month)}</span>}
                {data?.finalized && !live && <span className="tva-status tva-status--locked">✓ Finalized{data.finalized_at ? ` · ${new Date(data.finalized_at).toLocaleDateString('en-IN')}` : ''}</span>}
                {live && <span className="tva-status tva-status--draft">Live (unsaved)</span>}
                <span className="tva-toolbar__spacer" />
                <AppButton variant="ghost" size="sm" loading={loading} onClick={load}>Refresh</AppButton>
                {isAdmin && data?.finalized && (
                    <AppButton variant="ghost" size="sm" onClick={() => setLive((v) => !v)}>{live ? 'View saved' : 'View live'}</AppButton>
                )}
                {isAdmin && (
                    <AppButton variant="primary" size="sm" loading={finalizing} onClick={finalize}>{data?.finalized ? 'Re-finalize' : 'Finalize & Save'}</AppButton>
                )}
                {isAdmin && <Link to={`/targets/incentive?month=${month}`}><AppButton variant="ghost" size="sm">Incentive config</AppButton></Link>}
                {data?.rows?.length > 0 && <AppButton variant="ghost" size="sm" onClick={download}>Download CSV</AppButton>}
            </div>

            {loading && <div className="tva-empty">Computing…</div>}
            {!loading && error && <div className="tva-empty">{error}</div>}

            {!loading && !error && (
                <>
                    {(() => {
                        const all = data?.rows || [];
                        const paid = all.filter((r) => r.total > 0);
                        const avg = paid.length ? (data.grandTotal || 0) / paid.length : 0;
                        return (
                            <div className="tva-kpis">
                                <div className="tva-kpi">
                                    <div className="tva-kpi__label">Total incentive · {prettyMonth(month)}</div>
                                    <div className="tva-kpi__value">{rs(data?.grandTotal)}</div>
                                    <div className="tva-kpi__sub">{data?.finalized && !live ? '✓ Finalized' : 'Live estimate'}</div>
                                </div>
                                {all.length > 1 && (
                                    <>
                                        <div className="tva-kpi">
                                            <div className="tva-kpi__label">RSOs paid</div>
                                            <div className="tva-kpi__value">{paid.length}</div>
                                            <div className="tva-kpi__sub">of {all.length} total</div>
                                        </div>
                                        <div className="tva-kpi">
                                            <div className="tva-kpi__label">Avg / paid RSO</div>
                                            <div className="tva-kpi__value">{rs(avg)}</div>
                                            <div className="tva-kpi__sub">mean incentive</div>
                                        </div>
                                    </>
                                )}
                            </div>
                        );
                    })()}

                    <section className="tva-card">
                        <div className="tva-card__head">
                            <input type="search" className="tva-input tva-search" placeholder="Search name / emp code…"
                                value={q} onChange={(e) => setQ(e.target.value)} />
                        </div>
                        {rows.length === 0 ? (
                            <div className="tva-empty">{q ? `No match for “${q}”.` : 'No RSO incentive for this month — set targets + incentive config first.'}</div>
                        ) : (
                            <>
                                <div className="tva-rso-list">
                                    {pageRows.map((r) => (
                                        <PayRow key={r.rso_key} row={r} open={openKeys.has(r.rso_key)} onToggle={() => toggle(r.rso_key)} />
                                    ))}
                                </div>
                                {rows.length > perPage && (
                                    <AppPagination
                                        currentPage={page} totalPages={Math.max(1, Math.ceil(rows.length / perPage))}
                                        totalItems={rows.length} pageSize={perPage}
                                        onPageChange={setPage} onPageSizeChange={(n) => { setPerPage(n); setPage(1); }}
                                        pageSizeOptions={[25, 50, 100]}
                                    />
                                )}
                            </>
                        )}
                        <p className="tva-card__hint" style={{ marginTop: 'var(--space-3)' }}>
                            {data?.finalized && !live
                                ? <>Saved snapshot — finalized payout for {prettyMonth(month)} (frozen). {isAdmin && 'Admin “Re-finalize” se dobara compute + save hota hai; “View live” se abhi ke numbers.'}</>
                                : <>Computed live from the month’s incentive config (slabs + gates + tag bonus + special tags + kitty negative cut) and actual sales/kitty/collection. {isAdmin && '“Finalize & Save” se mahine ka payout freeze hota hai.'}</>}
                        </p>
                    </section>
                </>
            )}
        </PageContainer>
    );
}
