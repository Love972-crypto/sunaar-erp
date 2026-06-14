import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import toast from 'react-hot-toast';

import { targetsApi, downloadBlob } from '../../api/targets.js';
import { PageContainer, AppButton, SectionCard, Pager, KpiCard, BrandLoader } from '../../components/shared/index.js';
import { IconChevR, IconChevD, IconRupee, IconUsers, IconCoins, IconAward, IconGem, IconStore } from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { compactRs, prettyMonth } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import '../../styles/targets.css';
import '../../styles/targets-pages.css';

const currentMonth = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
const rs = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;

/* Tabs — RSO uses the saved/finalized snapshot engine; the three non-RSO
   classes are store-level live computes (see Set Staff Incentive). */
const TABS = [
    { v: 'rso',            label: 'RSO',              unit: 'RSO' },
    { v: 'store_manager',  label: 'Showroom Manager', unit: 'manager' },
    { v: 'floor_manager',  label: 'Floor Manager',    unit: 'floor mgr' },
    { v: 'other_staff',    label: 'Other Staff',      unit: 'staff' },
];

/* Incentive-head palette — aligned with the app's category colours. */
const HEAD_DEFS_RSO = [
    { key: 'diamond',       label: 'Diamond',         tone: '#06b6d4' },
    { key: 'antique',       label: 'Antique / PJWS',  tone: '#8b5cf6' },
    { key: 'kitty',         label: 'Kitty',           tone: '#f59e0b' },
    { key: 'collection',    label: 'Collection',      tone: '#10b981' },
    { key: 'special_other', label: 'Special (other)', tone: '#f43f5e' },
];
const HEAD_DEFS_STAFF = [
    { key: 'sale',    label: 'Sale',           tone: '#6366f1' },
    { key: 'diamond', label: 'Diamond',        tone: '#06b6d4' },
    { key: 'antique', label: 'Antique / PJWS', tone: '#8b5cf6' },
    { key: 'kitty',   label: 'Kitty',          tone: '#f59e0b' },
];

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
                {h.target == null && h.actual != null && <>value {compactRs(h.actual)} · </>}
                {bits.join(' · ')}
                {h.gates?.length ? ` · gate: ${h.gates.join(', ')}` : ''}
            </div>
        </div>
    );
};

const PayRow = ({ row, open, onToggle, headDefs }) => (
    <div className={`tva-rso-card ${open ? 'is-open' : ''}`}>
        <button type="button" className="tva-perf-head" onClick={onToggle} aria-expanded={open}>
            <span className="tva-perf-id tgx-code tgx-code--emp">{row.emp_code || '—'}</span>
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
                        {headDefs.map((hd) => <HeadLine key={hd.key} label={hd.label} h={row.heads?.[hd.key]} />)}
                    </div>
                    {row.scoring?.params?.length > 0 && (
                        <div className="tgx-score-block">
                            <div className="tgx-score-block__head">
                                <span className="tva-mini__label"><strong>Scoring</strong></span>
                                <span className="tva-pill tva-pill--good">Score {row.scoring.total_score_pct}% → payout {row.scoring.payout_pct}%</span>
                            </div>
                            <div className="tva-perf-grid">
                                {row.scoring.params.map((p) => (
                                    <div className="tva-mini" key={p.param_key}>
                                        <div className="tva-mini__top">
                                            <span className="tva-mini__label">{p.label}</span>
                                            <span className="tva-pill">{p.score}</span>
                                        </div>
                                        <div className="tva-mini__sub">
                                            ach {p.ach_pct == null ? '—' : `${p.ach_pct}%`} · w {p.weightage}
                                            {p.section === 2
                                                ? ` · ${p.actual} / ${p.target}`
                                                : ` · actual ${compactRs(p.actual)} vs ${p.target_pct}%${p.base != null ? ` of ${compactRs(p.base)}` : ''}`}
                                        </div>
                                    </div>
                                ))}
                            </div>
                            {row.base_incentive != null && (
                                <div className="tgx-score-block__foot">
                                    Base incentive {rs(row.base_incentive)} × payout {row.scoring.payout_pct}% = <strong>{rs(row.total)}</strong>
                                </div>
                            )}
                        </div>
                    )}
                </motion.div>
            )}
        </AnimatePresence>
    </div>
);

/* One breakdown line — label · share-bar · ₹ · % of total · optional meta. */
const BreakdownBar = ({ label, value, total, tone, meta }) => {
    const pct = total > 0 ? Math.round((value / total) * 1000) / 10 : 0;
    return (
        <div className="tgx-bd-row">
            <span className="tgx-bd-label">{label}</span>
            <span className="tgx-bd-track" aria-hidden>
                <span className="tgx-bd-fill" style={{ width: `${Math.min(100, pct)}%`, background: tone }} />
            </span>
            <span className="tgx-bd-val tgx-ach">{rs(value)}</span>
            <span className="tgx-bd-pct">{pct}%</span>
            {meta != null && <span className="tgx-bd-meta">{meta}</span>}
        </div>
    );
};

/* One showroom row — collapsed = share bar of grand total; expanded = head split. */
const ShowroomBar = ({ s, grand, open, onToggle, headDefs, unit }) => {
    const pct = grand > 0 ? Math.round((s.total / grand) * 1000) / 10 : 0;
    const heads = headDefs
        .map((h) => ({ ...h, value: s.heads?.[h.key] || 0 }))
        .filter((h) => h.value > 0)
        .sort((a, b) => b.value - a.value);
    return (
        <div className={`tgx-shroom ${open ? 'is-open' : ''}`}>
            <button type="button" className="tgx-shroom__head" onClick={onToggle} aria-expanded={open}>
                <span className="tgx-bd-label">{s.code}</span>
                <span className="tgx-bd-track" aria-hidden>
                    <span className="tgx-bd-fill" style={{ width: `${Math.min(100, pct)}%`, background: '#6366f1' }} />
                </span>
                <span className="tgx-bd-val tgx-ach">{rs(s.total)}</span>
                <span className="tgx-bd-pct">{pct}%</span>
                <span className="tgx-shroom__chev">{open ? <IconChevD size={15} /> : <IconChevR size={15} />}</span>
                <span className="tgx-bd-meta">{s.paid}/{s.rsos} {unit} paid</span>
            </button>
            <AnimatePresence initial={false}>
                {open && (
                    <motion.div key="body" className="tgx-shroom__body"
                        initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.2, ease: [0.4, 0, 0.2, 1] }}>
                        <div className="tgx-shroom__heads">
                            {heads.length
                                ? heads.map((h) => (
                                    <BreakdownBar key={h.key} label={h.label} value={h.value} total={s.total} tone={h.tone} />
                                  ))
                                : <div className="tva-empty">No head split for this showroom.</div>}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
};

export default function RsoIncentivePayout() {
    const [params, setParams] = useSearchParams();
    const month = params.get('month') || currentMonth();

    usePageHeaderSet({
        label: 'Sales', title: 'Incentive (₹)',
        tag: 'Computed ₹ incentive from the locked config + live actuals — RSO, Showroom Manager, Floor Manager & Other Staff.',
    });

    const { user } = useAuth();
    const isAdmin = ['super_admin', 'admin'].includes(user?.role);
    /* RSO see only their own RSO incentive; staff tabs are for managers/admins. */
    const showStaffTabs = ['super_admin', 'admin', 'branch_manager', 'manager'].includes(user?.role);
    const tabs = showStaffTabs ? TABS : TABS.filter((t) => t.v === 'rso');

    const [tab, setTab] = useState('rso');
    const tabDef = TABS.find((t) => t.v === tab) || TABS[0];
    const isRso = tab === 'rso';
    const headDefs = isRso ? HEAD_DEFS_RSO : HEAD_DEFS_STAFF;

    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [q, setQ] = useState('');
    const [page, setPage] = useState(1);
    const [perPage, setPerPage] = useState(25);
    const [openKeys, setOpenKeys] = useState(() => new Set());
    const [openShrooms, setOpenShrooms] = useState(() => new Set());
    const [live, setLive] = useState(false);          // admin: view live numbers even when finalized (RSO only)
    const [finalizing, setFinalizing] = useState(false);
    const [branchMap, setBranchMap] = useState({});   // branch_id → code, for the showroom breakdown
    const [branchReady, setBranchReady] = useState(false);
    const [shPage, setShPage] = useState(1);

    useEffect(() => {
        let alive = true;
        targetsApi.branches()
            .then((bs) => { if (alive) setBranchMap(Object.fromEntries((bs || []).map((b) => [b.id, b.code]))); })
            .catch(() => {})
            .finally(() => { if (alive) setBranchReady(true); });
        return () => { alive = false; };
    }, []);

    const load = useCallback(async () => {
        setLoading(true); setError(null);
        try { setData(await targetsApi.incentivePayout(month, live, tab)); }
        catch (e) { setError(getApiErrorMessage(e)); }
        finally { setLoading(false); }
    }, [month, live, tab]);
    useEffect(() => { load(); }, [load]);
    useEffect(() => { setPage(1); setOpenKeys(new Set()); }, [q, month, tab]);
    useEffect(() => { setShPage(1); setOpenShrooms(new Set()); }, [month, live, tab]);

    /* Keep it live: recompute every 10 min while open — a finalized RSO snapshot
       is frozen, so don't poll it; staff tabs are always live. */
    useEffect(() => {
        if (data?.finalized && !live) return;
        const id = setInterval(() => {
            targetsApi.incentivePayout(month, live, tab).then(setData).catch(() => {});
        }, 10 * 60 * 1000);
        return () => clearInterval(id);
    }, [month, live, tab, data?.finalized]);

    const finalize = async () => {
        if (!window.confirm(`${prettyMonth(month)} ka ${tabDef.label} incentive finalize & save karein? Yeh us mahine ka payout freeze kar dega (baad mein Re-finalize se update ho sakta hai).`)) return;
        setFinalizing(true);
        try {
            const r = await targetsApi.finalizeIncentive(month, tab);
            toast.success(`Finalized — ${r.count} ${tabDef.unit}${r.count === 1 ? '' : 's'} · ${rs(r.grandTotal)}`);
            setLive(false); load();
        } catch (e) { toast.error(getApiErrorMessage(e)); }
        finally { setFinalizing(false); }
    };

    const toggle = (k) => setOpenKeys((s) => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n; });
    const toggleShroom = (c) => setOpenShrooms((s) => { const n = new Set(s); n.has(c) ? n.delete(c) : n.add(c); return n; });

    const rows = useMemo(() => {
        const src = data?.rows || [];
        const n = q.trim().toLowerCase();
        return n ? src.filter((r) => `${r.name || ''} ${r.emp_code || ''} ${r.branch_code || ''}`.toLowerCase().includes(n)) : src;
    }, [data, q]);
    const pageRows = rows.slice((page - 1) * perPage, (page - 1) * perPage + perPage);

    /* ── Analysis (client-side from the full, unfiltered payout) ── */
    const allRows = data?.rows || [];
    const grand = Number(data?.grandTotal) || 0;

    const headTotals = useMemo(() => {
        const sum = (h) => allRows.reduce((a, r) => a + Number(r.heads?.[h]?.total || 0), 0);
        return headDefs
            .map((h) => ({ ...h, value: sum(h.key) }))
            .filter((h) => h.value > 0)
            .sort((a, b) => b.value - a.value);
    }, [data, headDefs]);

    const byShowroom = useMemo(() => {
        const m = {};
        allRows.forEach((r) => {
            if (r.branch_id == null) return;
            const code = branchMap[r.branch_id] || r.branch_code || `#${r.branch_id}`;
            const e = (m[code] ||= { code, total: 0, rsos: 0, paid: 0, heads: {} });
            e.total += Number(r.total || 0);
            e.rsos += 1;
            if (Number(r.total) > 0) e.paid += 1;
            headDefs.forEach((h) => { e.heads[h.key] = (e.heads[h.key] || 0) + Number(r.heads?.[h.key]?.total || 0); });
        });
        return Object.values(m).filter((s) => s.total > 0).sort((a, b) => b.total - a.total);
    }, [data, branchMap, headDefs]);

    const SH_PER = 8;
    const shPages = Math.max(1, Math.ceil(byShowroom.length / SH_PER));
    const shPageSafe = Math.min(shPage, shPages);
    const shroomRows = byShowroom.slice((shPageSafe - 1) * SH_PER, (shPageSafe - 1) * SH_PER + SH_PER);

    const topEarner = allRows.length ? allRows.reduce((b, r) => (r.total > (b?.total || 0) ? r : b), null) : null;

    const download = () => {
        const head = ['Emp Code', 'Name', 'Branch', ...headDefs.map((h) => h.label), 'Total'];
        const lines = (data?.rows || []).map((r) => [
            r.emp_code || '', `"${(r.name || '').replace(/"/g, '""')}"`, r.branch_code || '',
            ...headDefs.map((h) => r.heads?.[h.key]?.total || 0), r.total || 0,
        ].join(','));
        const csv = head.join(',') + '\n' + lines.join('\n') + '\n';
        downloadBlob(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }), `incentive-${tab}-${month}.csv`);
    };

    return (
        <PageContainer className="tgx tgx--payout">
            <div className="tva-toolbar">
                <input type="month" className="sov-date" value={month} max={currentMonth()}
                    onChange={(e) => setParams({ month: e.target.value || currentMonth() })} aria-label="Select month" />
                {data?.scheme && <span className={`tva-status tva-status--${data.scheme.status}`}>{data.locked ? 'Locked' : 'Draft'} · {prettyMonth(month)}</span>}
                {data?.finalized && !live && <span className="tva-status tva-status--locked">✓ Finalized{data.finalized_at ? ` · ${new Date(data.finalized_at).toLocaleDateString('en-IN')}` : ''}</span>}
                {live && <span className="tva-status tva-status--draft">Live (unsaved)</span>}
                {!isRso && !data?.finalized && !live && <span className="tva-status tva-status--draft">Live · config-driven</span>}
                <span className="tva-toolbar__spacer" />
                <AppButton variant="ghost" size="sm" loading={loading} onClick={load}>Refresh</AppButton>
                {isAdmin && data?.finalized && (
                    <AppButton variant="ghost" size="sm" onClick={() => setLive((v) => !v)}>{live ? 'View saved' : 'View live'}</AppButton>
                )}
                {isAdmin && (
                    <AppButton variant="primary" size="sm" loading={finalizing} onClick={finalize}>{data?.finalized ? 'Re-finalize' : 'Finalize & Save'}</AppButton>
                )}
                {isAdmin && (
                    <Link to={isRso ? `/targets/incentive?month=${month}` : `/targets/staff-incentive?month=${month}`}>
                        <AppButton variant="ghost" size="sm">{isRso ? 'Incentive config' : 'Staff config'}</AppButton>
                    </Link>
                )}
                {data?.rows?.length > 0 && <AppButton variant="ghost" size="sm" onClick={download}>Download CSV</AppButton>}
            </div>

            {/* class tabs */}
            <div className="tva-tabs" role="tablist"
                 style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', margin: 'var(--space-2) 0 var(--space-3)' }}>
                {tabs.map((t) => (
                    <AppButton key={t.v} role="tab" aria-selected={tab === t.v}
                        variant={tab === t.v ? 'primary' : 'ghost'} size="sm"
                        onClick={() => { if (tab !== t.v) { setTab(t.v); setLive(false); } }}>
                        {t.label}
                    </AppButton>
                ))}
            </div>

            {loading && <BrandLoader label="Computing payout…" className="tgx-loader" />}
            {!loading && error && <div className="tva-empty">{error}</div>}

            {!loading && !error && (
                <>
                    {(() => {
                        const all = data?.rows || [];
                        const paid = all.filter((r) => r.total > 0);
                        const avg = paid.length ? (data.grandTotal || 0) / paid.length : 0;
                        const unitCap = tabDef.unit.charAt(0).toUpperCase() + tabDef.unit.slice(1);
                        return (
                            <div className="kpi-strip tgx-kpis">
                                <KpiCard
                                    accent="indigo"
                                    icon={<IconRupee size={16} />}
                                    label={`Total incentive · ${prettyMonth(month)}`}
                                    value={rs(data?.grandTotal)}
                                    sub={data?.finalized && !live ? '✓ Finalized' : 'Live estimate'}
                                />
                                {all.length >= 1 && (
                                    <>
                                        <KpiCard
                                            accent="blue"
                                            icon={<IconUsers size={16} />}
                                            label={`${unitCap} paid`}
                                            value={paid.length}
                                            sub={`of ${all.length} total`}
                                        />
                                        <KpiCard
                                            accent="violet"
                                            icon={<IconCoins size={16} />}
                                            label={`Avg / paid ${tabDef.unit}`}
                                            value={rs(avg)}
                                            sub="mean incentive"
                                        />
                                        {topEarner && topEarner.total > 0 && (
                                            <KpiCard
                                                accent="amber"
                                                icon={<IconAward size={16} />}
                                                label="Top earner"
                                                value={rs(topEarner.total)}
                                                sub={`${topEarner.name || '—'}${topEarner.branch_code ? ` · ${topEarner.branch_code}` : ''}`}
                                            />
                                        )}
                                    </>
                                )}
                            </div>
                        );
                    })()}

                    {grand > 0 && (
                        <SectionCard
                            id="tgx-by-head"
                            title={<span className="tgx-sc-ttl"><IconGem size={15} /> Incentive by head</span>}
                            sub={`share of ${rs(grand)} · ${prettyMonth(month)}`}
                            defaultOpen
                        >
                            <div className="tgx-bd-list">
                                {headTotals.length
                                    ? headTotals.map((h) => (
                                        <BreakdownBar key={h.key} label={h.label} value={h.value} total={grand} tone={h.tone} />
                                      ))
                                    : <div className="tva-empty">No head breakdown.</div>}
                            </div>
                        </SectionCard>
                    )}

                    {grand > 0 && (
                        <SectionCard
                            id="tgx-by-showroom"
                            title={<span className="tgx-sc-ttl"><IconStore size={15} /> Incentive by showroom</span>}
                            sub={`${byShowroom.length} showroom${byShowroom.length === 1 ? '' : 's'} · ${prettyMonth(month)}`}
                            defaultOpen
                        >
                            <div className="tgx-bd-list">
                                {!branchReady ? (
                                    <div className="tva-empty">Resolving showrooms…</div>
                                ) : shroomRows.length ? (
                                    <>
                                        {shroomRows.map((s) => (
                                            <ShowroomBar key={s.code} s={s} grand={grand} headDefs={headDefs} unit={tabDef.unit}
                                                open={openShrooms.has(s.code)} onToggle={() => toggleShroom(s.code)} />
                                        ))}
                                        {shPages > 1 && (
                                            <div className="tgx-bd-pager">
                                                <Pager page={shPageSafe} pages={shPages} onPage={setShPage} />
                                            </div>
                                        )}
                                    </>
                                ) : (
                                    <div className="tva-empty">No showroom breakdown.</div>
                                )}
                            </div>
                        </SectionCard>
                    )}

                    <SectionCard
                        id="tgx-payout-list"
                        title={`Payout by ${tabDef.label}`}
                        sub={`${rows.length} ${tabDef.unit}${rows.length === 1 ? '' : 's'} · ${prettyMonth(month)}`}
                        right={
                            <input type="search" className="tva-input tva-search" placeholder="Search name / emp code…"
                                value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
                        }
                    >
                        {rows.length === 0 ? (
                            <div className="tva-empty">
                                {q ? `No match for “${q}”.`
                                    : isRso ? 'No RSO incentive for this month — set targets + incentive config first.'
                                        : `No ${tabDef.label} incentive for this month — set store targets + Staff incentive config first.`}
                            </div>
                        ) : (
                            <>
                                <div className="tva-rso-list">
                                    {pageRows.map((r) => (
                                        <PayRow key={r.rso_key} row={r} headDefs={headDefs} open={openKeys.has(r.rso_key)} onToggle={() => toggle(r.rso_key)} />
                                    ))}
                                </div>
                                {rows.length > perPage && (
                                    <div className="tgx-pgr">
                                        <Pager page={page} pages={Math.max(1, Math.ceil(rows.length / perPage))} onPage={setPage} />
                                        <label className="tgx-rows">
                                            Rows
                                            <select value={perPage} onChange={(e) => { setPerPage(Number(e.target.value)); setPage(1); }}>
                                                {[25, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}
                                            </select>
                                        </label>
                                    </div>
                                )}
                            </>
                        )}
                        <p className="tva-card__hint" style={{ marginTop: 'var(--space-3)' }}>
                            {isRso
                                ? (data?.finalized && !live
                                    ? <>Saved snapshot — finalized payout for {prettyMonth(month)} (frozen). {isAdmin && 'Admin “Re-finalize” se dobara compute + save; “View live” se abhi ke numbers.'}</>
                                    : <>Live — RSO incentive config (slabs + gates + tag bonus + special tags + kitty negative cut) × actual sales/kitty/collection. {isAdmin && '“Finalize & Save” se mahine ka payout freeze hota hai.'}</>)
                                : (data?.finalized && !live
                                    ? <>Saved snapshot — finalized {tabDef.label} payout for {prettyMonth(month)} (frozen). {isAdmin && 'Admin “Re-finalize” se dobara compute + save; “View live” se abhi ke numbers.'}</>
                                    : <>Live — har {tabDef.unit} ko apne showroom ki performance pe incentive: Sale ach%, Diamond/Antique (% of total sale), Kitty ach% × Staff incentive config ke slabs. Gate: store sale &lt; 80% → Diamond &amp; Antique ek slab neeche. {isAdmin && '“Finalize & Save” se freeze; slabs “Staff config” se badlo.'}</>)}
                        </p>
                    </SectionCard>
                </>
            )}
        </PageContainer>
    );
}
