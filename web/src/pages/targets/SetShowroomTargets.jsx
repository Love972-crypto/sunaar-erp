import { useTargetOperation } from './useTargetOperation.js';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import toast from 'react-hot-toast';

import { targetsApi, downloadBlob } from '../../api/targets.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQueries } from '../../hooks/useApiQuery.js';
import { PageContainer, AppButton, AppDropdown, AppPagination, SectionCard, BrandLoader } from '../../components/shared/index.js';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { IconChevR, IconChevD } from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { compactRs, prettyMonth } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import '../../styles/targets.css';
import '../../styles/targets-pages.css';
import { AppInput } from '../../components/shared/AppInput.jsx';

const ADMIN_ROLES = ['super_admin', 'admin'];
/* Sale = ₹ only. Diamond / Antique-PJWS / Kitty: multiple ₹-or-% tiers. */
const CAT_HEADS = [
    { slug: 'diamond', label: 'Diamond',        defMethod: 'ratio_of_total_sale' },
    { slug: 'antique', label: 'Antique / PJWS', defMethod: 'ratio_of_total_sale' },
    { slug: 'kitty',   label: 'Kitty',          defMethod: 'absolute' },
];

const currentMonth = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
const prevMonth = (yyyyMM) => {
    const [y, m] = yyyyMM.split('-').map(Number);
    const d = m === 1 ? { y: y - 1, m: 12 } : { y, m: m - 1 };
    return `${d.y}-${String(d.m).padStart(2, '0')}`;
};
const blankTier = (method) => ({ method, param: '' });
/* DB numerics arrive as "9.0000" strings — show clean numbers in inputs. */
const numClean = (v) => {
    if (v == null || v === '') return '';
    const n = Number(v);
    return Number.isFinite(n) ? String(n) : String(v);
};

export default function SetShowroomTargets() {
    const operation = useTargetOperation();
    const { user } = useAuth();
    const isAdmin = ADMIN_ROLES.includes(user?.role);
    const [params, setParams] = useSearchParams();
    const month = params.get('month') || currentMonth();
    const fileRef = useRef(null);

    usePageHeaderSet({
        label: 'Performance', title: 'Set Showroom Targets',
        tag: 'Sale (₹) + Diamond / Antique-PJWS / Kitty (₹ or % of total sale).',
    });

    const [storeState, setStoreState] = useState({});
    const [seededFrom, setSeededFrom] = useState(null);
    const [saving, setSaving]     = useState(false);
    const [page, setPage]         = useState(1);
    const [openKeys, setOpenKeys] = useState(() => new Set());
    const [q, setQ]   = useState('');
    const [dq, setDq] = useState('');
    const [confirmClear, setConfirmClear] = useState(false);
    const [clearing, setClearing] = useState(false);
    const [importing, setImporting] = useState(false);
    const [editing, setEditing] = useState(false);
    const canEdit = isAdmin;                // only super_admin/admin may edit targets

    /* Branches (reference — rarely changes, cache 10 min) + this month's store
       targets, in parallel. Both seed the editable storeState below. */
    const loadQ = useApiQueries([
        { key: ['targets', 'branches'],            fetcher: () => targetsApi.branches(), options: { staleTime: 10 * 60 * 1000 } },
        { key: ['targets', 'store', { month }],    fetcher: () => targetsApi.store(month) },
    ]);
    const branches = loadQ.results[0] || [];
    const store    = loadQ.results[1];
    const loading = loadQ.loading;
    const scheme  = store?.scheme || null;
    const isLocked = scheme?.status === 'locked';
    const locked = !editing;               // inputs read-only unless in edit mode

    useEffect(() => { if (loadQ.error) toast.error(loadQ.error); }, [loadQ.error]);

    /* Build the editable storeState from branches + store rows. */
    const seedStore = (br, st) => {
        const ss = {};
        for (const b of br) ss[b.id] = { sale: '', diamond: [], antique: [], kitty: [] };
        for (const r of (st?.rows || [])) {
            if (!ss[r.branch_id]) ss[r.branch_id] = { sale: '', diamond: [], antique: [], kitty: [] };
            if (r.head_slug === 'sale') ss[r.branch_id].sale = numClean(r.param);
            else if (ss[r.branch_id][r.head_slug]) ss[r.branch_id][r.head_slug].push({ method: r.method, param: numClean(r.param) });
        }
        for (const b of br) for (const h of CAT_HEADS)
            if (ss[b.id][h.slug].length === 0) ss[b.id][h.slug] = [blankTier(h.defMethod)];
        setStoreState(ss);
    };

    /* Seed during render whenever fresh data arrives (first load — incl. a
       cached revisit, so no loader frame — or a mutation refetch). Lands in
       read-only after a (re)load, exactly as the old load() did. Keyed on the
       store object identity (branches is reference data that rarely changes). */
    if (!editing && branches.length && store && store !== seededFrom) {
        setSeededFrom(store);
        seedStore(branches, store);
        setEditing(false);
    }

    /* Cancel an edit → drop unsaved changes by re-seeding from current data. */
    const cancelEdit = () => { if (operation.busy) return; setEditing(false); if (branches.length && store) seedStore(branches, store); };

    /* Post-mutation refresh: re-pull this month's store targets + the
       achievement dashboard that reads them. */
    const invalidate = () => {
        queryClient.invalidateQueries({ queryKey: ['targets', 'store', { month }] });
        queryClient.invalidateQueries({ queryKey: ['targets', 'dashboard'] });
    };

    useEffect(() => { const t = setTimeout(() => { setDq(q.trim().toLowerCase()); setPage(1); }, 300); return () => clearTimeout(t); }, [q]);

    const setSale = (bid, val) => setStoreState((s) => ({ ...s, [bid]: { ...s[bid], sale: val } }));
    const setTier = (bid, head, idx, patch) =>
        setStoreState((s) => ({ ...s, [bid]: { ...s[bid], [head]: s[bid][head].map((t, i) => i === idx ? { ...t, ...patch } : t) } }));
    const addTier = (bid, head, defMethod) =>
        setStoreState((s) => ({ ...s, [bid]: { ...s[bid], [head]: [...s[bid][head], blankTier(defMethod)] } }));
    const removeTier = (bid, head, idx) =>
        setStoreState((s) => ({ ...s, [bid]: { ...s[bid], [head]: s[bid][head].filter((_, i) => i !== idx) } }));

    const tierResolved = (bid, tier) => {
        if (tier.param === '' || tier.param == null) return null;
        if (tier.method === 'ratio_of_total_sale') return Math.round(Number(storeState[bid]?.sale || 0) * Number(tier.param) / 100);
        return Number(tier.param);
    };

    const saveStore = async () => {
        if (!operation.start()) return;
        try {
        setSaving(true);
        try {
            const rows = [];
            for (const b of branches) {
                const st = storeState[b.id]; if (!st) continue;
                if (st.sale !== '' && st.sale != null) rows.push({ branch_id: b.id, head_slug: 'sale', method: 'absolute', param: Number(st.sale) });
                for (const h of CAT_HEADS) for (const t of (st[h.slug] || []))
                    if (t.param !== '' && t.param != null) rows.push({ branch_id: b.id, head_slug: h.slug, method: t.method, param: Number(t.param) });
            }
            await targetsApi.saveStore(month, rows);
            toast.success('Showroom targets saved');
            setEditing(false);
            invalidate();
        } catch (e) { operation.fail(getApiErrorMessage(e)); toast.error(getApiErrorMessage(e)); }
        finally { setSaving(false); }
    
        } finally { operation.finish(); }
    };

    const copyLastMonth = async () => {
        if (!operation.start()) return;
        try {
        try { await targetsApi.copy(prevMonth(month), month); toast.success(`Copied from ${prettyMonth(prevMonth(month))}`); invalidate(); }
        catch (e) { operation.fail(getApiErrorMessage(e)); toast.error(getApiErrorMessage(e)); }
    
        } finally { operation.finish(); }
    };
    const toggleLock = async () => {
        if (!operation.start()) return;
        try {
        try {
            if (isLocked) { await targetsApi.unlock(month); toast.success('Unlocked'); }
            else          { await targetsApi.lock(month);   toast.success('Locked'); }
            invalidate();
        } catch (e) { operation.fail(getApiErrorMessage(e)); toast.error(getApiErrorMessage(e)); }
    
        } finally { operation.finish(); }
    };
    const doClear = async () => {
        if (!operation.start()) return;
        try {
        setClearing(true);
        try { const r = await targetsApi.clearStore(month); toast.success(`Cleared ${r.cleared} row(s)`); setConfirmClear(false); invalidate(); }
        catch (e) { operation.fail(getApiErrorMessage(e)); toast.error(getApiErrorMessage(e)); }
        finally { setClearing(false); }
    
        } finally { operation.finish(); }
    };
    const downloadTemplate = async () => {
        try { downloadBlob(await targetsApi.storeTemplate(), 'showroom-targets-template.xlsx'); }
        catch (e) { toast.error(getApiErrorMessage(e)); }
    };
    const onImportFile = async (e) => {
        if (!operation.start()) return;
        try {
        const file = e.target.files?.[0]; e.target.value = '';
        if (!file) return;
        setImporting(true);
        const tid = toast.loading('Uploading & importing…');
        try { const r = await targetsApi.storeImport(month, file); toast.success(`Imported ${r.imported} row(s)`, { id: tid }); invalidate(); }
        catch (err) { operation.fail(getApiErrorMessage(err)); toast.error(getApiErrorMessage(err), { id: tid }); }
        finally { setImporting(false); }
    
        } finally { operation.finish(); }
    };

    const branchName = (b) => b.name || b.code;
    const toggle = (id) => setOpenKeys((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
    const catCount = (bid) => ['diamond', 'antique', 'kitty']
        .reduce((n, h) => n + (storeState[bid]?.[h] || []).filter((t) => t.param !== '' && t.param != null).length, 0);

    const filtered = dq
        ? branches.filter((b) => `${b.name || ''} ${b.code || ''}`.toLowerCase().includes(dq))
        : branches;
    const totalPages = Math.max(1, Math.ceil(filtered.length / PAGINATION_PAGE_SIZE));
    const pageBranches = filtered.slice(
        (page - 1) * PAGINATION_PAGE_SIZE,
        page * PAGINATION_PAGE_SIZE,
    );
    useEffect(() => {
        if (page > totalPages) setPage(totalPages);
    }, [page, totalPages]);

    return (
        <PageContainer as="section" className="tgx">
            {editing && <p className="tva-note" role="status">Save or cancel your edits before changing the month or record page. Background refreshes keep your changes.</p>}
            {operation.error && <p className="tva-note" role="alert">{operation.error}</p>}
            {loadQ.error && <div className="tva-note" role="alert"><span>Could not load this configuration. {loadQ.error}</span><AppButton variant="secondary" onClick={loadQ.refetchAll}>Retry</AppButton></div>}

            <div className="tva-toolbar">
                <AppInput disabled={operation.busy || editing} layout="inline" type="month" className="sov-date"
                    value={month} onChange={(_value, e) => setParams({ month: e.target.value })} aria-label="Select month" />
                {scheme && <span className={`tva-status tva-status--${scheme.status}`}>{isLocked ? 'Locked' : 'Draft'} · {prettyMonth(month)}</span>}
                <span className="tva-toolbar__spacer" />
                <AppButton disabled={operation.busy || editing} to={`/targets?month=${month}`} variant="ghost" size="sm">Dashboard</AppButton>
                <AppButton disabled={operation.busy || editing} to={`/targets/set/rso?month=${month}`} variant="ghost" size="sm">RSO targets</AppButton>
                {isAdmin && <AppButton disabled={operation.busy} variant="secondary" size="sm" onClick={copyLastMonth}>Copy {prettyMonth(prevMonth(month))}</AppButton>}
                {isAdmin && <AppButton disabled={operation.busy} variant={isLocked ? 'secondary' : 'primary'} size="sm" onClick={toggleLock}>{isLocked ? 'Unlock' : 'Lock month'}</AppButton>}
            </div>

            {isLocked && (
                <div className="tva-note">
                    This month is <strong>locked</strong>. {isAdmin ? 'You can still amend targets as an admin.' : 'Ask an admin to unlock to edit.'}
                </div>
            )}

            {loadQ.error ? null : loading ? <BrandLoader label="Loading showroom targets…" className="tgx-loader" /> : (
                <SectionCard
                    id="tgx-store-targets"
                    title="Showroom targets"
                    sub={`${filtered.length} showrooms · ${prettyMonth(month)}`}
                    right={
                        <div className="tgx-tools">
                            <AppInput disabled={operation.busy} layout="inline" type="search" className="tva-input tva-search" placeholder="Search showroom…"
                                value={q} onChange={(_value, e) => setQ(e.target.value)} aria-label="Search showroom" />
                            <AppButton disabled={operation.busy} variant="ghost" size="sm" onClick={downloadTemplate}>Excel template</AppButton>
                            <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" hidden onChange={onImportFile} />
                            {!editing && canEdit && <AppButton disabled={operation.busy || loading || Boolean(loadQ.error)} variant="primary" size="sm" onClick={() => setEditing(true)}>Edit</AppButton>}
                            {editing && (
                                <>
                                    {isAdmin && <AppButton disabled={operation.busy} variant="ghost" size="sm" className="tgx-btn-danger" onClick={() => setConfirmClear(true)}>Clear all</AppButton>}
                                    <AppButton variant="ghost" size="sm" loading={importing} onClick={() => fileRef.current?.click()} disabled={(importing) || operation.busy}>Import Excel</AppButton>
                                    <AppButton disabled={operation.busy} variant="ghost" size="sm" onClick={cancelEdit}>Cancel</AppButton>
                                    <AppButton disabled={operation.busy} variant="primary" size="sm" loading={saving} onClick={saveStore}>Save showrooms</AppButton>
                                </>
                            )}
                        </div>
                    }
                    footer={(
                        <AppPagination
                            page={page}
                            pageCount={filtered.length ? totalPages : 0}
                            totalRecords={filtered.length}
                            onChange={setPage}
                            ariaControls="tgx-store-target-list"
                            ariaLabel="Showroom target pagination"
                        />
                    )}
                >
                    <div id="tgx-store-target-list" className="tva-rso-list">
                        {pageBranches.length === 0 ? (
                            <div className="tva-empty">{dq ? `No showroom matches “${q}”.` : 'No showrooms.'}</div>
                        ) : pageBranches.map((b) => {
                            const st = storeState[b.id] || { sale: '', diamond: [], antique: [], kitty: [] };
                            const open = openKeys.has(b.id);
                            const cc = catCount(b.id);
                            return (
                                <div className={`tva-rso-card ${open ? 'is-open' : ''}`} key={b.id}>
                                    <AppButton disabled={operation.busy} variant="ghost" size="sm" contentLayout="grid" type="button" className="tva-store-head" onClick={() => toggle(b.id)} aria-expanded={open}>
                                        <span className="tva-rso-emp tgx-code">{b.code}</span>
                                        <span className="tva-rso-name"><span className="tva-rso-name__text">{branchName(b)}</span></span>
                                        <span className="tva-rso-sum">
                                            {st.sale !== '' && st.sale != null ? `Sale ${compactRs(Number(st.sale))}` : 'Sale —'} · {cc} cat target{cc === 1 ? '' : 's'}
                                        </span>
                                        <span className="tva-rso-chev">{open ? <IconChevD size={16} /> : <IconChevR size={16} />}</span>
                                    </AppButton>
                                    <AnimatePresence initial={false}>
                                        {open && (
                                            <motion.div key="body" className="tva-rso-body"
                                                initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}
                                                transition={{ duration: 0.22, ease: [0.4, 0, 0.2, 1] }}>
                                                <div className="tva-store-grid" style={{ paddingTop: 'var(--space-4)', paddingBottom: 'var(--space-4)' }}>
                                                    <div className="tva-head-box">
                                                        <div className="tva-head-box__title">Sale (Total) — ₹</div>
                                                        <AppInput layout="inline" aria-label={`${b.code || b.name} sale target`} type="number" className="tva-input" value={st.sale} disabled={(locked) || operation.busy}
                                                            placeholder="₹ target" onChange={(_value, e) => setSale(b.id, e.target.value)} />
                                                    </div>
                                                    {CAT_HEADS.map((h) => (
                                                        <div className="tva-head-box" key={h.slug}>
                                                            <div className="tva-head-box__title">
                                                                {h.label}
                                                                {!locked && <AppButton disabled={operation.busy} variant="ghost" size="sm" type="button" className="tva-linkbtn" onClick={() => addTier(b.id, h.slug, h.defMethod)}>+ add</AppButton>}
                                                            </div>
                                                            {st[h.slug].map((t, idx) => {
                                                                const res = tierResolved(b.id, t);
                                                                return (
                                                                    <div className="tva-tier-row" key={idx}>
                                                                        <AppDropdown className="tva-dropdown tva-dropdown--sm" value={t.method} disabled={(locked) || operation.busy}
                                                                            onChange={(nextValue) => setTier(b.id, h.slug, idx, { method: nextValue })}
                                                                            options={[{ value: 'ratio_of_total_sale', label: '%' }, { value: 'absolute', label: '₹' }]}
                                                                            searchable={false} allowClear={false}
                                                                            aria-label={`${h.label} tier ${idx + 1} method`} />
                                                                        <AppInput layout="inline" aria-label={`${h.label} tier ${idx + 1} target`} type="number" className="tva-input tva-input--sm" value={t.param} disabled={(locked) || operation.busy}
                                                                            placeholder={t.method === 'ratio_of_total_sale' ? '%' : '₹'}
                                                                            onChange={(_value, e) => setTier(b.id, h.slug, idx, { param: e.target.value })} />
                                                                        <span className="tva-resolved" style={{ minWidth: '4.5rem' }}>
                                                                            {t.method === 'ratio_of_total_sale' && res != null ? `= ${compactRs(res)}` : ''}
                                                                        </span>
                                                                        {!locked && st[h.slug].length > 1 && (
                                                                            <AppButton disabled={operation.busy} variant="ghost" size="sm" type="button" className="tva-linkbtn tva-linkbtn--danger" onClick={() => removeTier(b.id, h.slug, idx)} aria-label="Remove">✕</AppButton>
                                                                        )}
                                                                    </div>
                                                                );
                                                            })}
                                                        </div>
                                                    ))}
                                                </div>
                                            </motion.div>
                                        )}
                                    </AnimatePresence>
                                </div>
                            );
                        })}
                    </div>

                    <p className="tva-card__hint" style={{ marginTop: 'var(--space-3)' }}>
                        Sale is ₹ only. Diamond / Antique-PJWS / Kitty can be ₹ or % of total sale, and can have multiple
                        entries (e.g. Diamond 9% / 10% / 12.5%). Incentive is set separately, later.
                    </p>
                </SectionCard>
            )}

            <ConfirmDialog
                open={confirmClear}
                title={`Clear all showroom targets — ${prettyMonth(month)}`}
                message="This permanently deletes every showroom target for this month. This cannot be undone."
                confirmLabel="Clear all"
                tone="danger"
                busy={clearing}
                onConfirm={doClear}
                onCancel={() => setConfirmClear(false)}
            />
        </PageContainer>
    );
}
