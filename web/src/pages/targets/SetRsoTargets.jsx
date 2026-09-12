import { useTargetOperation } from './useTargetOperation.js';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import toast from 'react-hot-toast';

import { targetsApi, downloadBlob } from '../../api/targets.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { PageContainer, AppButton, AppPagination, SectionCard, BrandLoader } from '../../components/shared/index.js';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { IconChevR, IconChevD } from '../../components/ui/Icons.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { compactN, compactRs, prettyMonth } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import '../../styles/targets.css';
import '../../styles/targets-pages.css';
import { AppInput } from '../../components/shared/AppInput.jsx';

const ADMIN_ROLES = ['super_admin', 'admin'];
/* × (salary-multiple) heads + a ₹ Collection head. antique = PJWS. */
const MULT_HEADS = [
    { slug: 'sale',    label: 'Sale' },
    { slug: 'diamond', label: 'Diamond' },
    { slug: 'antique', label: 'Antique / PJWS' },
    { slug: 'kitty',   label: 'Kitty' },
];
const EMPTY_PAGE = Object.freeze({ rows: [], total: 0, page: 1, perPage: PAGINATION_PAGE_SIZE, pages: 1 });

const currentMonth = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
const prevMonth = (yyyyMM) => {
    const [y, m] = yyyyMM.split('-').map(Number);
    const d = m === 1 ? { y: y - 1, m: 12 } : { y, m: m - 1 };
    return `${d.y}-${String(d.m).padStart(2, '0')}`;
};
/* DB numerics arrive as "9.0000" strings — show clean numbers in inputs. */
const numClean = (v) => {
    if (v == null || v === '') return '';
    const n = Number(v);
    return Number.isFinite(n) ? String(n) : String(v);
};

export default function SetRsoTargets() {
    const operation = useTargetOperation();
    const { user } = useAuth();
    const isAdmin = ADMIN_ROLES.includes(user?.role);
    const [params, setParams] = useSearchParams();
    const month = params.get('month') || currentMonth();
    const fileRef = useRef(null);

    usePageHeaderSet({
        label: 'Performance', title: 'Set RSO Targets',
        tag: 'Tracked by emp code. Branch from the user record. Tap a row to set targets.',
    });

    const [rows, setRows]     = useState([]);
    const [seededFrom, setSeededFrom] = useState(null);
    const [page, setPage]     = useState(1);
    const [q, setQ]   = useState('');
    const [dq, setDq] = useState('');
    const [showMissing, setShowMissing] = useState(false);
    const [showUntargeted, setShowUntargeted] = useState(false);
    const [showInactive, setShowInactive] = useState(false);
    const [missingPage, setMissingPage] = useState(1);
    const [untargetedPage, setUntargetedPage] = useState(1);
    const [inactivePage, setInactivePage] = useState(1);
    const [openKeys, setOpenKeys] = useState(() => new Set());
    const [saving, setSaving]   = useState(false);
    const [confirmClear, setConfirmClear] = useState(false);
    const [clearing, setClearing] = useState(false);
    const [importing, setImporting] = useState(false);
    const [editing, setEditing] = useState(false);
    const canEdit = isAdmin;   // only super_admin/admin may edit targets

    // Correction queues report their own errors; failed reads are never empty successes.
    const gridQ = useApiQuery(['targets', 'rso', { month, page, perPage: PAGINATION_PAGE_SIZE, q: dq }], () => targetsApi.rso(month, page, PAGINATION_PAGE_SIZE, dq));
    const missingQ = useApiQuery(['targets', 'rso-missing', { month, page: missingPage }], () => targetsApi.rsoMissing(month, missingPage), { staleTime: 10 * 60 * 1000, retry: 0 });
    const untargetedQ = useApiQuery(['targets', 'rso-untargeted', { month, status: 'active', page: untargetedPage }], () => targetsApi.rsoUntargeted(month, 'active', untargetedPage), { staleTime: 10 * 60 * 1000, retry: 0 });
    const inactiveQ = useApiQuery(['targets', 'rso-untargeted', { month, status: 'inactive', page: inactivePage }], () => targetsApi.rsoUntargeted(month, 'inactive', inactivePage), { staleTime: 10 * 60 * 1000, retry: 0 });
    const incentiveQ = useApiQuery(['targets', 'incentive', { month }], () => targetsApi.incentive(month), { enabled: isAdmin, staleTime: 5 * 60 * 1000, retry: 0 });
    const queries = [gridQ, missingQ, untargetedQ, inactiveQ, incentiveQ];
    const loadQ = { loading: gridQ.loading, error: gridQ.error, isFetching: queries.some((query) => query.isFetching), refetchAll: () => queries.forEach((query, index) => { if (index < 4 || isAdmin) query.refetch(); }) };
    const [grid, miss, untgt, inactiveResult, incCfg] = queries.map((query) => query.data);
    const loading = loadQ.loading;
    const scheme  = grid?.scheme || null;
    const total   = grid?.total || 0;
    const missing = miss && Array.isArray(miss.rows) ? miss : EMPTY_PAGE;
    const untargeted = untgt && Array.isArray(untgt.rows) ? untgt : EMPTY_PAGE;
    const inactive = inactiveResult && Array.isArray(inactiveResult.rows) ? inactiveResult : EMPTY_PAGE;
    const kPeriods = Math.max(1, Math.trunc(Number(incCfg?.settings?.kitty_periods_count) || 1));

    useEffect(() => { if (loadQ.error) toast.error(loadQ.error); }, [loadQ.error]);

    useEffect(() => {
        setMissingPage(1);
        setUntargetedPage(1);
        setInactivePage(1);
    }, [month]);

    /* Map a grid response into editable rows. */
    const seedRows = (g) => (g.rows || []).map((r) => ({
        emp_code: r.emp_code, rso_key: r.rso_key, user_exists: r.user_exists,
        rso_name: r.rso_name, branch_code: r.branch_code,
        salary: numClean(r.salary),
        sale: numClean(r.heads?.sale?.multiple), diamond: numClean(r.heads?.diamond?.multiple),
        antique: numClean(r.heads?.antique?.multiple), kitty: numClean(r.heads?.kitty?.multiple),
        collection: numClean(r.heads?.collection?.param),
    }));

    /* Seed the editable grid rows during render whenever fresh grid data
       arrives (first load — incl. a cached revisit, so no loader frame — a
       page/search change, or a mutation refetch). Lands in read-only, same as
       the old load(). */
    if (!editing && grid && grid !== seededFrom) {
        setSeededFrom(grid);
        setRows(seedRows(grid));
        setEditing(false);
    }

    /* Post-mutation refresh: every page-variant of this month's grid + the
       two alert lists + the achievement dashboard that reads these targets. */
    const invalidate = () => {
        queryClient.invalidateQueries({ queryKey: ['targets', 'rso'] });
        queryClient.invalidateQueries({ queryKey: ['targets', 'rso-missing'] });
        queryClient.invalidateQueries({ queryKey: ['targets', 'rso-untargeted'] });
        queryClient.invalidateQueries({ queryKey: ['targets', 'dashboard'] });
    };

    const setActive = async (u, isActive) => {
        if (!operation.start()) return;
        try {
        try {
            await targetsApi.setRsoActive(u.rso_key, isActive, u.name);
            toast.success(isActive ? `${u.name} restored` : `${u.name} marked inactive`);
            invalidate();
        } catch (e) { operation.fail(getApiErrorMessage(e)); toast.error(getApiErrorMessage(e)); }
    
        } finally { operation.finish(); }
    };

    /* Add an untargeted RSO to the RSO targets list (creates a salary row by
       emp code; no user/showroom yet) → it appears in RSO targets + incentive,
       and leaves this alert. Set their actual targets via the grid below. */
    const addToTargets = async (u) => {
        if (!operation.start()) return;
        try {
        try {
            await targetsApi.saveRso(month, [{ emp_code: u.rso_key.replace(/^E:/, ''), rso_name: u.name, salary: '', heads: [] }]);
            toast.success(`${u.name} added — set their targets below`);
            invalidate();
        } catch (e) { operation.fail(getApiErrorMessage(e)); toast.error(getApiErrorMessage(e)); }
    
        } finally { operation.finish(); }
    };
    /* debounce the search box → dq, and jump back to page 1 on a new query */
    useEffect(() => { const t = setTimeout(() => { setDq(q.trim()); setPage(1); }, 300); return () => clearTimeout(t); }, [q]);

    const setCell = (idx, patch) => setRows((rs) => rs.map((r, i) => i === idx ? { ...r, ...patch } : r));
    const toggle = (key) => setOpenKeys((s) => { const n = new Set(s); n.has(key) ? n.delete(key) : n.add(key); return n; });

    const saveRso = async () => {
        if (!operation.start()) return;
        try {
        setSaving(true);
        try {
            const payload = rows.map((r) => {
                const heads = [];
                for (const h of MULT_HEADS)
                    if (r[h.slug] !== '' && r[h.slug] != null)
                        heads.push({ head_slug: h.slug, method: 'salary_multiple', multiple: Number(r[h.slug]) });
                if (r.collection !== '' && r.collection != null)
                    heads.push({ head_slug: 'collection', method: 'absolute', param: Number(r.collection) });
                return { emp_code: r.emp_code, rso_name: r.rso_name, branch_id: null,
                    salary: r.salary === '' ? 0 : Number(r.salary), heads };
            });
            await targetsApi.saveRso(month, payload);
            toast.success('RSO targets saved');
            setEditing(false);
            invalidate();
        } catch (e) { operation.fail(getApiErrorMessage(e)); toast.error(getApiErrorMessage(e)); }
        finally { setSaving(false); }
    
        } finally { operation.finish(); }
    };

    /* Cancel an edit → drop unsaved changes by re-seeding from current grid. */
    const cancelEdit = () => { if (operation.busy) return; setEditing(false); if (grid) setRows(seedRows(grid)); };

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
            if (scheme?.status === 'locked') { await targetsApi.unlock(month); toast.success('Unlocked'); }
            else                            { await targetsApi.lock(month);   toast.success('Locked'); }
            invalidate();
        } catch (e) { operation.fail(getApiErrorMessage(e)); toast.error(getApiErrorMessage(e)); }
    
        } finally { operation.finish(); }
    };
    const doClear = async () => {
        if (!operation.start()) return;
        try {
        setClearing(true);
        try { const r = await targetsApi.clearRso(month); toast.success(`Cleared ${r.cleared} row(s)`); setConfirmClear(false); invalidate(); }
        catch (e) { operation.fail(getApiErrorMessage(e)); toast.error(getApiErrorMessage(e)); }
        finally { setClearing(false); }
    
        } finally { operation.finish(); }
    };
    const downloadTemplate = async () => {
        try { downloadBlob(await targetsApi.rsoTemplate(month), 'rso-targets-template.xlsx'); }
        catch (e) { toast.error(getApiErrorMessage(e)); }
    };
    const onImportFile = async (e) => {
        if (!operation.start()) return;
        try {
        const file = e.target.files?.[0]; e.target.value = '';
        if (!file) return;
        setImporting(true);
        const tid = toast.loading('Uploading & importing…');
        try {
            const r = await targetsApi.rsoImport(month, file);
            toast.success(`Imported ${r.imported} row(s)${r.kitty_periods ? ` · Kitty periods: ${r.kitty_periods}` : ''}`, { id: tid });
            queryClient.invalidateQueries({ queryKey: ['targets', 'incentive'] });   // periods chip + config page
            invalidate();
        }
        catch (err) { operation.fail(getApiErrorMessage(err)); toast.error(getApiErrorMessage(err), { id: tid }); }
        finally { setImporting(false); }
    
        } finally { operation.finish(); }
    };

    const totalPages = total > 0 ? Math.ceil(total / PAGINATION_PAGE_SIZE) : 0;
    const missingPageCount = missing.total > 0
        ? Number(missing.pages) || Math.ceil(missing.total / PAGINATION_PAGE_SIZE)
        : 0;
    const untargetedPageCount = untargeted.total > 0
        ? Number(untargeted.pages) || Math.ceil(untargeted.total / PAGINATION_PAGE_SIZE)
        : 0;
    const inactivePageCount = inactive.total > 0
        ? Number(inactive.pages) || Math.ceil(inactive.total / PAGINATION_PAGE_SIZE)
        : 0;
    const validMissingPage = Math.min(Math.max(1, missingPage), missingPageCount || 1);
    const validUntargetedPage = Math.min(Math.max(1, untargetedPage), untargetedPageCount || 1);
    const validInactivePage = Math.min(Math.max(1, inactivePage), inactivePageCount || 1);
    const visibleMissing = missing.rows;
    const visibleUntargeted = untargeted.rows;
    const visibleInactive = inactive.rows;

    useEffect(() => {
        if (loadQ.isFetching) return;
        if (grid) {
            const responsePage = Math.max(1, Number.parseInt(grid.page, 10) || 1);
            const validPage = Math.min(responsePage, totalPages || 1);
            if (page !== validPage) setPage(validPage);
        }
        if (missingPage !== validMissingPage) setMissingPage(validMissingPage);
        if (untargetedPage !== validUntargetedPage) setUntargetedPage(validUntargetedPage);
        if (inactivePage !== validInactivePage) setInactivePage(validInactivePage);
    }, [grid, inactivePage, loadQ.isFetching, missingPage, page, totalPages, untargetedPage, validInactivePage, validMissingPage, validUntargetedPage]);

    return (
        <PageContainer as="section" className="tgx">
            {editing && <p className="tva-note" role="status">Save or cancel your edits before changing the month or record page. Background refreshes keep your changes.</p>}
            {operation.error && <p className="tva-note" role="alert">{operation.error}</p>}
            {[[missingQ, 'RSOs missing employee codes'], [untargetedQ, 'RSOs without targets'], [inactiveQ, 'Inactive RSOs'], [incentiveQ, 'Kitty period configuration']].map(([query, label]) => (query.error || query.backgroundError) && (
                <div className="tva-note" role="alert" key={label}><span>{label}: {query.data ? 'Refresh failed; previously loaded records remain visible.' : 'Could not load records.'}</span><AppButton variant="secondary" loading={query.isFetching} onClick={query.refetch}>Retry</AppButton></div>
            ))}
            {loadQ.error && <div className="tva-note" role="alert"><span>Could not load this configuration. {loadQ.error}</span><AppButton variant="secondary" onClick={loadQ.refetchAll}>Retry</AppButton></div>}

            <div className="tva-toolbar">
                <AppInput disabled={operation.busy || editing} layout="inline" type="month" className="sov-date"
                    value={month} onChange={(_value, e) => { setPage(1); setParams({ month: e.target.value }); }} aria-label="Select month" />
                {scheme && <span className={`tva-status tva-status--${scheme.status}`}>{scheme.status === 'locked' ? 'Locked' : 'Draft'} · {prettyMonth(month)}</span>}
                {isAdmin && kPeriods > 1 && (
                    <Link to={`/targets/incentive?month=${month}`} title={`Kitty target splits into ${kPeriods} windows this month (monthly ÷ ${kPeriods}). Change it in Set RSO Incentive, or via the "Kitty Periods" column in the Excel template.`}>
                        <span className="tva-status tva-status--draft">Kitty ÷ {kPeriods}</span>
                    </Link>
                )}
                <span className="tva-toolbar__spacer" />
                <AppButton disabled={operation.busy || editing} to={`/targets?month=${month}`} variant="ghost" size="sm">Dashboard</AppButton>
                <AppButton disabled={operation.busy || editing} to={`/targets/set/showroom?month=${month}`} variant="ghost" size="sm">Showroom targets</AppButton>
                {isAdmin && <AppButton disabled={operation.busy} variant="secondary" size="sm" onClick={copyLastMonth}>Copy {prettyMonth(prevMonth(month))}</AppButton>}
                {isAdmin && <AppButton disabled={operation.busy} variant={scheme?.status === 'locked' ? 'secondary' : 'primary'} size="sm" onClick={toggleLock}>{scheme?.status === 'locked' ? 'Unlock' : 'Lock month'}</AppButton>}
            </div>

            {missing.total > 0 && (
                <div className="tva-card tva-alert">
                    <div className="tva-card__head" style={{ marginBottom: showMissing ? 'var(--space-3)' : 0 }}>
                        <h2 className="tva-card__title" style={{ color: 'var(--color-amber-600)' }}>
                            {missing.total} RSO{missing.total === 1 ? '' : 's'} in sales without an emp code
                        </h2>
                        <AppButton disabled={operation.busy} variant="ghost" size="sm" type="button" className="tva-linkbtn" onClick={() => setShowMissing((v) => !v)}>{showMissing ? 'Hide' : 'Show'}</AppButton>
                    </div>
                    {showMissing && (
                        <div className="tva-table-wrap">
                            <table className="tva-table" id="tgx-rso-missing-list">
                                <thead><tr><th>RSO name (as in sales)</th><th>Sale this month</th></tr></thead>
                                <tbody>{visibleMissing.map((m, i) => <tr key={`${validMissingPage}-${i}`}><td>{m.rsoname}</td><td>{compactRs(m.value)}</td></tr>)}</tbody>
                            </table>
                            <AppPagination
                                page={validMissingPage}
                                pageCount={missingPageCount}
                                totalRecords={missing.total}
                                onChange={setMissingPage}
                                loading={loadQ.isFetching}
                                ariaControls="tgx-rso-missing-list"
                                ariaLabel="Missing employee code pagination"
                            />
                            <p className="tva-card__hint" style={{ marginTop: 'var(--space-2)' }}>
                                Fix these at the source — the RSO name in sales/POS must carry the emp code (e.g. VIPIN-310) to be tracked.
                            </p>
                        </div>
                    )}
                </div>
            )}

            {(untargeted.total > 0 || inactive.total > 0) && (
                <div className="tva-card tva-alert tva-alert--info">
                    <div className="tva-card__head" style={{ marginBottom: showUntargeted ? 'var(--space-3)' : 0 }}>
                        <h2 className="tva-card__title" style={{ color: 'var(--color-blue-600)' }}>
                            {untargeted.total > 0
                                ? `${untargeted.total} RSO${untargeted.total === 1 ? '' : 's'} with sales/kitty this month but no target set`
                                : `${inactive.total} RSO${inactive.total === 1 ? '' : 's'} dismissed (no target)`}
                        </h2>
                        <AppButton disabled={operation.busy} variant="ghost" size="sm" type="button" className="tva-linkbtn" onClick={() => setShowUntargeted((v) => !v)}>{showUntargeted ? 'Hide' : 'Show'}</AppButton>
                    </div>
                    {showUntargeted && (
                        <div className="tva-table-wrap">
                            {untargeted.total > 0 && (
                                <>
                                <table className="tva-table" id="tgx-rso-untargeted-list">
                                    <thead><tr><th>RSO</th><th>Emp code</th><th>Showroom</th><th>Sale</th><th>Kitty</th><th aria-label="action" /></tr></thead>
                                    <tbody>{visibleUntargeted.map((u) => (
                                        <tr key={u.rso_key}>
                                            <td>{u.name}</td><td>{u.rso_key.replace(/^E:/, '')}</td>
                                            <td>{(u.branch_codes || []).join(', ') || '—'}</td>
                                            <td>{compactRs(u.value)}</td><td>{compactRs(u.kitty)}</td>
                                            <td>{canEdit && (
                                                <span style={{ display: 'inline-flex', gap: 'var(--space-3)' }}>
                                                    <AppButton disabled={operation.busy} variant="ghost" size="sm" type="button" className="tva-linkbtn" onClick={() => addToTargets(u)}>Add</AppButton>
                                                    <AppButton disabled={operation.busy} variant="ghost" size="sm" type="button" className="tva-linkbtn tva-linkbtn--danger" onClick={() => setActive(u, false)}>Mark inactive</AppButton>
                                                </span>
                                            )}</td>
                                        </tr>
                                    ))}</tbody>
                                </table>
                                <AppPagination
                                    page={validUntargetedPage}
                                    pageCount={untargetedPageCount}
                                    totalRecords={untargeted.total}
                                    onChange={setUntargetedPage}
                                    loading={loadQ.isFetching}
                                    ariaControls="tgx-rso-untargeted-list"
                                    ariaLabel="Untargeted RSO pagination"
                                />
                                </>
                            )}
                            <p className="tva-card__hint" style={{ marginTop: 'var(--space-2)' }}>
                                Set their targets (via Excel or by creating the user) — they match by emp code.
                                {canEdit && ' To stop tracking an RSO, use “Mark inactive” — they disappear from this list.'}
                            </p>
                            {inactive.total > 0 && (
                                <div style={{ marginTop: 'var(--space-3)' }}>
                                    <AppButton disabled={operation.busy} variant="ghost" size="sm" type="button" className="tva-linkbtn" onClick={() => setShowInactive((v) => !v)}>
                                        {showInactive ? 'Hide' : 'Show'} {inactive.total} inactive
                                    </AppButton>
                                    {showInactive && (
                                        <>
                                        <table className="tva-table" id="tgx-rso-inactive-list" style={{ marginTop: 'var(--space-2)' }}>
                                            <thead><tr><th>RSO</th><th>Emp code</th><th>Showroom</th><th>Sale</th><th>Kitty</th><th aria-label="action" /></tr></thead>
                                            <tbody>{visibleInactive.map((u) => (
                                                <tr key={u.rso_key}>
                                                    <td>{u.name}</td><td>{u.rso_key.replace(/^E:/, '')}</td>
                                                    <td>{(u.branch_codes || []).join(', ') || '—'}</td>
                                                    <td>{compactRs(u.value)}</td><td>{compactRs(u.kitty)}</td>
                                                    <td>{canEdit && <AppButton disabled={operation.busy} variant="ghost" size="sm" type="button" className="tva-linkbtn" onClick={() => setActive(u, true)}>Restore</AppButton>}</td>
                                                </tr>
                                            ))}</tbody>
                                        </table>
                                        <AppPagination
                                            page={validInactivePage}
                                            pageCount={inactivePageCount}
                                            totalRecords={inactive.total}
                                            onChange={setInactivePage}
                                            loading={loadQ.isFetching}
                                            ariaControls="tgx-rso-inactive-list"
                                            ariaLabel="Inactive RSO pagination"
                                        />
                                        </>
                                    )}
                                </div>
                            )}
                        </div>
                    )}
                </div>
            )}

            {scheme?.status === 'locked' && (
                <div className="tva-note">
                    This month is <strong>locked</strong>. {isAdmin ? 'You can still amend targets as an admin.' : 'Ask an admin to unlock to edit.'}
                </div>
            )}

            <SectionCard
                id="tgx-rso-targets"
                title="RSO targets"
                sub={loading ? 'loading…' : `${total} RSOs · ${prettyMonth(month)}`}
                right={
                    <div className="tgx-tools">
                        <AppInput disabled={operation.busy || editing} layout="inline" type="search" className="tva-input tva-search" placeholder="Search name / emp code…"
                            value={q} onChange={(_value, e) => setQ(e.target.value)} aria-label="Search RSO" />
                        <AppButton disabled={operation.busy} variant="ghost" size="sm" onClick={downloadTemplate}>Excel template</AppButton>
                        <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" hidden onChange={onImportFile} />
                        {!editing && canEdit && <AppButton disabled={operation.busy || loading || Boolean(loadQ.error)} variant="primary" size="sm" onClick={() => setEditing(true)}>Edit</AppButton>}
                        {editing && (
                            <>
                                {isAdmin && <AppButton disabled={operation.busy} variant="ghost" size="sm" className="tgx-btn-danger" onClick={() => setConfirmClear(true)}>Clear all</AppButton>}
                                <AppButton variant="ghost" size="sm" loading={importing} onClick={() => fileRef.current?.click()} disabled={(importing) || operation.busy}>Import Excel</AppButton>
                                <AppButton disabled={operation.busy} variant="ghost" size="sm" onClick={cancelEdit}>Cancel</AppButton>
                                <AppButton disabled={operation.busy} variant="primary" size="sm" loading={saving} onClick={saveRso}>Save this page</AppButton>
                            </>
                        )}
                    </div>
                }
                footer={(
                    <AppPagination
                        page={grid ? grid.page || page : page}
                        pageCount={grid ? totalPages : 0}
                        totalRecords={grid ? total : 0}
                        onChange={editing || operation.busy ? undefined : setPage}
                        loading={loading || loadQ.isFetching}
                        ariaControls="tgx-rso-targets"
                        ariaLabel="RSO target pagination"
                    />
                )}
            >
                {loadQ.error ? null : loading ? <BrandLoader label="Loading RSO targets…" className="tgx-loader" />
                : rows.length === 0 ? (
                    dq ? (
                        <div className="tva-empty">No RSO matches “{dq}”.</div>
                    ) : (
                        <div className="tva-empty">
                            No RSOs yet. Either <Link to="/org/users">add users (role User)</Link> with an emp code &amp; branch,
                            or download the Excel template, fill emp codes + targets (branch can stay blank) and import — they’ll
                            auto-map by emp code when you add the user later.
                        </div>
                    )
                ) : (
                    <>
                        <div className="tva-rso-list">
                            {rows.map((r, idx) => {
                                const open = openKeys.has(r.rso_key);
                                const sal = Number(r.salary || 0);
                                const setCount = MULT_HEADS.filter((h) => r[h.slug] !== '' && r[h.slug] != null).length
                                    + (r.collection !== '' && r.collection != null ? 1 : 0);
                                const disabled = !editing;
                                return (
                                    <div className={`tva-rso-card ${open ? 'is-open' : ''}`} key={r.rso_key || `na-${idx}`}>
                                        <AppButton disabled={operation.busy} variant="ghost" size="sm" contentLayout="grid" type="button" className="tva-rso-head" onClick={() => toggle(r.rso_key)} aria-expanded={open}>
                                            <span className="tva-rso-emp tgx-code tgx-code--emp">{r.emp_code}</span>
                                            <span className="tva-rso-name">
                                                <span className="tva-rso-name__text">{r.rso_name || '—'}</span>
                                                {!r.user_exists && <span className="tva-pill tva-pill--mid tva-rso-name__flag">user not added</span>}
                                            </span>
                                            <span className="tva-rso-branch">{r.branch_code || '—'}</span>
                                            <span className="tva-rso-sum">{setCount ? `${setCount} target${setCount > 1 ? 's' : ''}${sal ? ` · ₹${compactN(sal)} sal` : ''}` : 'no targets yet'}</span>
                                            <span className="tva-rso-chev">{open ? <IconChevD size={16} /> : <IconChevR size={16} />}</span>
                                        </AppButton>
                                        <AnimatePresence initial={false}>
                                            {open && (
                                                <motion.div
                                                    key="body" className="tva-rso-body"
                                                    initial={{ height: 0, opacity: 0 }}
                                                    animate={{ height: 'auto', opacity: 1 }}
                                                    exit={{ height: 0, opacity: 0 }}
                                                    transition={{ duration: 0.22, ease: [0.4, 0, 0.2, 1] }}
                                                >
                                                    <div className="tva-field-grid">
                                                        <label className="tva-field">
                                                            <span className="tva-field__label">Salary (₹)</span>
                                                            <AppInput layout="inline" type="number" className="tva-input" value={r.salary} disabled={(disabled) || operation.busy}
                                                                onChange={(_value, e) => setCell(idx, { salary: e.target.value })} />
                                                        </label>
                                                        {MULT_HEADS.map((h) => (
                                                            <label className="tva-field" key={h.slug}>
                                                                <span className="tva-field__label">{h.label} ×</span>
                                                                <AppInput layout="inline" type="number" className="tva-input" value={r[h.slug]} disabled={(disabled) || operation.busy}
                                                                    placeholder="× of salary" onChange={(_value, e) => setCell(idx, { [h.slug]: e.target.value })} />
                                                            </label>
                                                        ))}
                                                        <label className="tva-field">
                                                            <span className="tva-field__label">Collection (₹)</span>
                                                            <AppInput layout="inline" type="number" className="tva-input" value={r.collection} disabled={(disabled) || operation.busy}
                                                                placeholder="₹ value" onChange={(_value, e) => setCell(idx, { collection: e.target.value })} />
                                                        </label>
                                                    </div>
                                                    <div className="tva-chips">
                                                        {MULT_HEADS.filter((h) => r[h.slug] !== '' && r[h.slug] != null).map((h) => (
                                                            <span className="tva-chip" key={h.slug}>{h.label}: <strong>{compactRs(sal * Number(r[h.slug]))}</strong></span>
                                                        ))}
                                                        {r.collection !== '' && r.collection != null && (
                                                            <span className="tva-chip">Collection: <strong>{compactRs(Number(r.collection))}</strong></span>
                                                        )}
                                                        {setCount === 0 && <span className="tva-resolved">Salary × multiple = target. Collection is a ₹ value.</span>}
                                                    </div>
                                                </motion.div>
                                            )}
                                        </AnimatePresence>
                                    </div>
                                );
                            })}
                        </div>

                        <p className="tva-card__hint" style={{ marginTop: 'var(--space-3)' }}>
                            Tap a row to set its targets. Branch comes from the user record; calculations run on the emp code.
                            Press <strong>Save this page</strong> before moving to another page.
                        </p>
                    </>
                )}
            </SectionCard>

            <ConfirmDialog
                open={confirmClear}
                title={`Clear all RSO targets — ${prettyMonth(month)}`}
                message="This permanently deletes every RSO salary & target for this month. This cannot be undone."
                confirmLabel="Clear all"
                tone="danger"
                busy={clearing}
                onConfirm={doClear}
                onCancel={() => setConfirmClear(false)}
            />
        </PageContainer>
    );
}
