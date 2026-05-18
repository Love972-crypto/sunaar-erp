import { useEffect, useMemo, useState } from 'react';
import { useParams, Navigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { orgApi } from '../../api/org.js';
import { SearchableSelect } from '../../components/ui/SearchableSelect.jsx';
import { DateDisplayField } from '../../components/ui/DateDisplayField.jsx';
import {
    IconCheck, IconRotate, IconEdit, IconX,
    IconChevR, IconChevD,
    IconRing, IconGem, IconCircle,
} from '../../components/ui/Icons.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { canEditNorms, filterAllowedBranches } from '../../utils/permissions.js';
import { IconEye, IconEyeOff } from '../../components/ui/Icons.jsx';
import { prettyDate } from '../../utils/numberFormat.js';

/* Same shape as StockNorms — reuse the .stock-norms-page styling. */
const CAT_META = {
    'gold-plain':         { label: 'Gold Plain', desc: 'Branch-wise weight targets per product.', icon: IconRing,   unit: 'g',  unitLong: 'grams' },
    'diamond-jewellery':  { label: 'Diamond',    desc: 'Branch-wise carat targets per product.',  icon: IconGem,    unit: 'ct', unitLong: 'carat' },
    'pjws':               { label: 'PJWS',       desc: 'Branch-wise weight targets per product.', icon: IconCircle, unit: 'g',  unitLong: 'grams' },
    'others':             { label: 'Others',     desc: 'Branch-wise weight targets per product.', icon: IconCircle, unit: 'g',  unitLong: 'grams' },
};

const fmt = (n, dp = 3) => {
    const x = Number(n || 0);
    return x.toLocaleString('en-IN', { minimumFractionDigits: dp, maximumFractionDigits: dp });
};
const diffClass = (d) => d > 0 ? 'is-pos' : (d < 0 ? 'is-neg' : 'is-zero');
const diffFmt   = (d, dp = 3) => (d > 0 ? '+' : '') + fmt(d, dp);
const ALL_BRANCHES = '__all__';
const maxToday = () => new Date().toISOString().slice(0, 10);

export const StockCategoryNorms = () => {
    const { main } = useParams();
    if (!CAT_META[main]) return <Navigate to="/stock/cat-norms/gold-plain" replace />;
    const meta = CAT_META[main];
    const Icon = meta.icon;

    const { user } = useAuth();
    const canEdit  = canEditNorms(user);

    const [grid, setGrid]     = useState(null);
    const [busy, setBusy]     = useState(false);
    const [saving, setSaving] = useState(false);
    const [dirty, setDirty]   = useState({});  // key "productId-branchId" -> typed string
    /* Edit-lock: norm cells stay read-only until user clicks Edit.
       effectiveEdit gates the actual cell inputs; canEdit alone still
       controls structural actions (hide/unhide). */
    const [editing, setEditing] = useState(false);
    const effectiveEdit = canEdit && editing;
    /* Per-branch expand state for mobile collapsible cards. */
    const [openMobBranch, setOpenMobBranch] = useState({});
    const toggleMobBranch = (id) =>
        setOpenMobBranch((s) => ({ ...s, [id]: !s[id] }));
    const [loadErr, setLoadErr] = useState(null);
    const [mobileBranchId, setMobileBranchId] = useState('');
    const [showHidden, setShowHidden] = useState(false);  // panel toggle
    // Tab: 'product' (default) | 'mfg_type' — switches rows in the matrix
    const [normType, setNormType] = useState('product');
    // Default = TODAY (local timezone). YYYY-MM-DD.
    const [asOfDate, setAsOfDate] = useState(() => {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    });

    const load = async () => {
        setBusy(true);
        setDirty({});
        setLoadErr(null);
        try {
            const g = await orgApi.catNormsGrid(main, asOfDate, normType);
            g.branches = filterAllowedBranches(user, g.branches);
            setGrid(g);
        } catch (err) {
            const msg = getApiErrorMessage(err, 'Could not load grid.');
            setLoadErr(msg);
            toast.error(msg);
        } finally { setBusy(false); }
    };
    useEffect(() => { load(); /* eslint-disable-line */ }, [main, asOfDate, normType]);

    /* Reset edit-lock when context changes — never carry an open editor
       across category / tab / date switches. */
    useEffect(() => {
        setEditing(false);
        setDirty({});
    }, [main, normType, asOfDate]);

    const getNorm = (productId, branchId) => {
        const k = `${productId}-${branchId}`;
        if (dirty[k] !== undefined) return dirty[k];
        const v = grid?.norms?.[productId]?.[branchId] ?? 0;
        return v === 0 ? 0 : Number(v);
    };
    const setNorm = (productId, branchId, raw) => {
        // Accept digits and one decimal point (carat/grams support fractions)
        let cleaned = String(raw ?? '').replace(/[^0-9.]/g, '');
        const firstDot = cleaned.indexOf('.');
        if (firstDot !== -1) {
            cleaned = cleaned.slice(0, firstDot + 1) + cleaned.slice(firstDot + 1).replace(/\./g, '');
        }
        const k = `${productId}-${branchId}`;
        setDirty((d) => ({ ...d, [k]: cleaned }));
    };
    const numericNorm = (productId, branchId) => {
        const v = getNorm(productId, branchId);
        const n = Number(v);
        return Number.isFinite(n) ? n : 0;
    };
    const getActual = (productId, branchId) =>
        Number(grid?.actuals?.[productId]?.[branchId] || 0);

    // Split products into visible (matrix shows) and hidden (panel shows)
    const visibleProducts = useMemo(
        () => (grid?.products || []).filter((p) => !p.is_hidden),
        [grid],
    );
    const hiddenProducts = useMemo(
        () => (grid?.products || []).filter((p) => p.is_hidden),
        [grid],
    );

    const totals = useMemo(() => {
        if (!grid) return {
            norm:   { byBranch: {}, byProd: {}, grand: 0 },
            actual: { byBranch: {}, byProd: {}, grand: 0 },
        };
        const nByBranch = {}, nByProd = {};
        const aByBranch = {}, aByProd = {};
        let nGrand = 0, aGrand = 0;
        // Totals exclude hidden products
        for (const p of visibleProducts) {
            let nRow = 0, aRow = 0;
            for (const b of grid.branches) {
                const n = numericNorm(p.id, b.id);
                const a = getActual(p.id, b.id);
                nRow += n; aRow += a;
                nByBranch[b.id] = (nByBranch[b.id] || 0) + n;
                aByBranch[b.id] = (aByBranch[b.id] || 0) + a;
            }
            nByProd[p.id] = nRow;
            aByProd[p.id] = aRow;
            nGrand += nRow;
            aGrand += aRow;
        }
        return {
            norm:   { byBranch: nByBranch, byProd: nByProd, grand: nGrand },
            actual: { byBranch: aByBranch, byProd: aByProd, grand: aGrand },
        };
        // eslint-disable-next-line
    }, [grid, dirty, visibleProducts]);

    const dirtyCount = Object.keys(dirty).length;

    useEffect(() => {
        const branches = grid?.branches || [];
        if (!branches.length) {
            setMobileBranchId('');
            return;
        }
        setMobileBranchId((current) =>
            current === ALL_BRANCHES || branches.some((b) => String(b.id) === String(current))
                ? current
                : ALL_BRANCHES,
        );
    }, [grid]);

    const mobileBranch = useMemo(
        () => grid?.branches?.find((b) => String(b.id) === String(mobileBranchId)) || null,
        [grid, mobileBranchId],
    );
    const mobileBranches = useMemo(() => {
        const branches = grid?.branches || [];
        if (!branches.length) return [];
        if (mobileBranchId === ALL_BRANCHES) return branches;
        return mobileBranch ? [mobileBranch] : branches;
    }, [grid, mobileBranch, mobileBranchId]);
    const mobileBranchOptions = useMemo(() => [
        { value: ALL_BRANCHES, label: 'All showrooms', hint: 'Select all branches' },
        ...(grid?.branches || []).map((b) => ({
            value: String(b.id),
            label: `${b.code} - ${b.name}`,
            hint: 'Showroom',
        })),
    ], [grid]);

    const toggleHide = async (product) => {
        if (!canEdit) return;
        try {
            await orgApi.normsUpdateProduct(product.id, { is_hidden: !product.is_hidden });
            // Optimistically flip locally for snappy UX, then refetch.
            setGrid((g) => g ? ({
                ...g,
                products: g.products.map((p) =>
                    p.id === product.id ? { ...p, is_hidden: !p.is_hidden } : p,
                ),
            }) : g);
            toast.success(product.is_hidden ? `${product.name} unhidden.` : `${product.name} hidden.`);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not toggle hide.'));
        }
    };

    const onSave = async () => {
        if (!dirtyCount) return;
        setSaving(true);
        try {
            const items = Object.entries(dirty).map(([key, raw]) => {
                const [productId, branchId] = key.split('-').map(Number);
                const val = Number(raw) || 0;
                return { product_id: productId, branch_id: branchId, norm_value: val };
            });
            await orgApi.catNormsSave(items);
            toast.success(`Saved ${items.length} cell${items.length === 1 ? '' : 's'}.`);
            setDirty({});
            setEditing(false);
            load();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Save failed.'));
        } finally { setSaving(false); }
    };

    return (
        <div className="page stock-norms-page">
            <section className="greet rise d1">
                <div className="label"><Icon size={11}/> &nbsp;Norms - {meta.label}</div>
                <h1 className="name">{meta.label} Norms</h1>
                <p className="tag">{meta.desc} (Unit: {meta.unitLong})</p>
            </section>

            <div className="norms-layout rise d2">
                <section className="norms-main" style={{ gridColumn: '1 / -1' }}>
                    <header className="norms-main-head">
                        <div>
                            <h3>{meta.label} Norm Matrix</h3>
                            <p>
                                {grid?.products?.length || 0} {normType === 'mfg_type' ? 'MFG types' : 'products'}
                                {' '}· {grid?.branches?.length || 0} branches · unit <b>{meta.unit}</b>
                                {grid?.meta?.snapshotDate &&
                                    <> · actuals as of {prettyDate(grid.meta.snapshotDate)}</>}
                            </p>
                        </div>
                        <div className="norms-main-actions">
                            <div className="norm-type-tabs">
                                <button type="button"
                                        className={`norm-type-tab ${normType === 'product' ? 'is-active' : ''}`}
                                        onClick={() => setNormType('product')}>
                                    Product Norms
                                </button>
                                <button type="button"
                                        className={`norm-type-tab ${normType === 'mfg_type' ? 'is-active' : ''}`}
                                        onClick={() => setNormType('mfg_type')}>
                                    MFG Type Norms
                                </button>
                            </div>
                            <DateDisplayField
                                value={asOfDate}
                                max={maxToday()}
                                onChange={(value) => setAsOfDate(value || maxToday())}
                                className="norms-date-picker"
                            />
                            <button className="btn btn-ghost norm-icon-action"
                                    onClick={() => setShowHidden((s) => !s)}
                                    aria-label={showHidden ? 'Hide hidden products panel' : `Show hidden products (${hiddenProducts.length})`}
                                    title={showHidden ? 'Hide hidden products panel' : `Hidden (${hiddenProducts.length})`}
                                    style={{ padding: '9px 14px', fontSize: 11 }}
                            >
                                {showHidden ? <IconEyeOff size={12}/> : <IconEye size={12}/>}
                                <span className="norm-action-text">{showHidden ? 'Hide panel' : `Hidden (${hiddenProducts.length})`}</span>
                                {!!hiddenProducts.length && <span className="norm-action-badge">{hiddenProducts.length}</span>}
                            </button>
                            <button className="btn btn-ghost norm-icon-action" onClick={load} disabled={busy}
                                    aria-label="Reload norms" title="Reload"
                                    style={{ padding: '9px 14px', fontSize: 11 }}>
                                <IconRotate size={12}/> <span className="norm-action-text">Reload</span>
                            </button>
                            {canEdit && !editing && (
                                <button className="btn btn-ghost norm-icon-action" onClick={() => setEditing(true)}
                                        aria-label="Edit norms" title="Edit"
                                        style={{ padding: '9px 14px', fontSize: 11 }}>
                                    <IconEdit size={12}/> <span className="norm-action-text">Edit</span>
                                </button>
                            )}
                            {canEdit && editing && (
                                <button className="btn btn-ghost norm-icon-action"
                                        onClick={() => { setDirty({}); setEditing(false); }}
                                        disabled={saving}
                                        aria-label="Cancel editing" title="Cancel"
                                        style={{ padding: '9px 14px', fontSize: 11 }}>
                                    <IconX size={12}/> <span className="norm-action-text">Cancel</span>
                                </button>
                            )}
                            {canEdit && editing && (
                                <button className="btn btn-primary norm-icon-action" onClick={onSave}
                                        disabled={!dirtyCount || saving}
                                        aria-label={saving ? 'Saving norms' : `Save norms${dirtyCount ? ` (${dirtyCount})` : ''}`}
                                        title={saving ? 'Saving...' : `Save${dirtyCount ? ` (${dirtyCount})` : ''}`}
                                        style={{ padding: '9px 16px', fontSize: 11 }}>
                                    <IconCheck size={12}/> <span className="norm-action-text">{saving ? 'Saving...' : `Save${dirtyCount ? ` (${dirtyCount})` : ''}`}</span>
                                    {!!dirtyCount && <span className="norm-action-badge">{dirtyCount}</span>}
                                </button>
                            )}
                        </div>
                    </header>

                    {busy && !grid && <div className="norms-grid-wrap is-loading-shell" aria-busy="true" />}

                    {!busy && loadErr && (
                        <div className="norms-empty">
                            <p><b>Could not load the grid.</b></p>
                            <p style={{ color: 'var(--text-muted)', marginTop: 6 }}>{loadErr}</p>
                            <p style={{ marginTop: 12, fontSize: 12 }}>
                                Check that the backend is running and the DB migration has been applied
                                (<code>npm run migrate</code> from the backend folder).
                            </p>
                            <button className="btn btn-ghost" onClick={load}
                                    style={{ marginTop: 12, padding: '9px 16px', fontSize: 11 }}>
                                <IconRotate size={12}/> Retry
                            </button>
                        </div>
                    )}

                    {grid && grid.products.length === 0 && (
                        <div className="norms-empty">
                            {normType === 'mfg_type' ? (
                                <>
                                    <p>No MFG types yet for <b>{meta.label}</b>.</p>
                                    <p>Open any product in <b>{meta.label} Product Norms</b> page → switch to <b>MFG Type Norms</b> tab → Add.</p>
                                </>
                            ) : (
                                <>
                                    <p>No products yet for <b>{meta.label}</b>.</p>
                                    <p>Add some on the <b>{meta.label} Product Norms</b> page first.</p>
                                </>
                            )}
                        </div>
                    )}

                    {grid && grid.products.length > 0 && (
                        <div className="norms-grid-wrap">
                            {grid.meta?.snapshotDate ? (
                                <div className="ng-legend">
                                    <span className="ng-legend-item"><span className="ng-dot ng-dot-norm"/> Norm ({meta.unit})</span>
                                    <span className="ng-legend-item"><span className="ng-dot ng-dot-act"/> Actual <em>(stock as of {prettyDate(grid.meta.snapshotDate)})</em></span>
                                    <span className="ng-legend-item"><span className="ng-dot ng-dot-diff"/> Diff = Actual - Norm</span>
                                </div>
                            ) : (
                                <div className="ng-legend ng-legend-warn">
                                    Actuals not available - run the Stock report at least once.
                                </div>
                            )}

                            {showHidden && (
                                <div className="cn-hidden-panel">
                                    <div className="cn-hidden-head">
                                        <strong>Hidden products ({hiddenProducts.length})</strong>
                                        <small>Excluded from the matrix and totals. Click <IconEye size={11}/> to unhide.</small>
                                    </div>
                                    {hiddenProducts.length === 0 ? (
                                        <div className="cn-hidden-empty">No hidden products.</div>
                                    ) : (
                                        <div className="cn-hidden-list">
                                            {hiddenProducts.map((p) => (
                                                <div key={p.id} className="cn-hidden-row">
                                                    <span>{p.name}</span>
                                                    {canEdit && (
                                                        <button type="button"
                                                                className="cn-unhide-btn"
                                                                onClick={() => toggleHide(p)}
                                                                title="Unhide - show in matrix">
                                                            <IconEye size={12}/> Unhide
                                                        </button>
                                                    )}
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            )}

                            <div className="norms-mobile-view">
                                {mobileBranches.length > 0 && (
                                    <>
                                        <div className="mobile-branch-switch">
                                            <label htmlFor="category-norm-branch">Showroom</label>
                                            <SearchableSelect
                                                value={mobileBranchId || ALL_BRANCHES}
                                                onChange={(v) => setMobileBranchId(v || ALL_BRANCHES)}
                                                options={mobileBranchOptions}
                                                placeholder="Search showroom..."
                                                allowClear={false}
                                            />
                                        </div>
                                        <div className="mobile-branch-groups">
                                            {mobileBranches.map((branch) => {
                                                const bNorm = totals.norm.byBranch[branch.id] || 0;
                                                const bAct = totals.actual.byBranch[branch.id] || 0;
                                                const bDiff = bAct - bNorm;
                                                const bOpen = !!openMobBranch[branch.id];
                                                return (
                                                    <section key={branch.id} className={`mobile-branch-group ${bOpen ? 'is-open' : ''}`}>
                                                        <button type="button"
                                                                className="mobile-branch-group-head mobile-branch-toggle"
                                                                aria-expanded={bOpen}
                                                                onClick={() => toggleMobBranch(branch.id)}>
                                                            <div>
                                                                <span>Branch</span>
                                                                <strong>{branch.code} - {branch.name}</strong>
                                                            </div>
                                                            <span className="mobile-branch-chev" aria-hidden>
                                                                {bOpen ? <IconChevD size={12}/> : <IconChevR size={12}/>}
                                                            </span>
                                                        </button>
                                                        <div className="mobile-norm-total is-branch">
                                                            <span><em>Norm</em>{fmt(bNorm)}</span>
                                                            <span><em>Actual</em>{fmt(bAct)}</span>
                                                            <span className={diffClass(bDiff)}><em>Diff</em>{diffFmt(bDiff)}</span>
                                                        </div>
                                                        {bOpen && (
                                                        <div className="mobile-norm-list">
                                                            {visibleProducts.map((p) => {
                                                                const key = `${p.id}-${branch.id}`;
                                                                const isDirty = dirty[key] !== undefined;
                                                                const normV = numericNorm(p.id, branch.id);
                                                                const actV = getActual(p.id, branch.id);
                                                                const diffV = actV - normV;
                                                                return (
                                                                    <article key={p.id} className={`mobile-norm-card ${isDirty ? 'is-dirty' : ''}`}>
                                                                        <div className="mobile-norm-card-head">
                                                                            <div>
                                                                                <span className="mobile-norm-kicker">Product</span>
                                                                                <strong>{p.name}</strong>
                                                                            </div>
                                                                        </div>
                                                                        <div className="mobile-norm-metrics">
                                                                            <label>
                                                                                <span>Norm ({meta.unit})</span>
                                                                                <input
                                                                                    type="text"
                                                                                    inputMode="decimal"
                                                                                    value={String(getNorm(p.id, branch.id))}
                                                                                    onChange={(e) => effectiveEdit && setNorm(p.id, branch.id, e.target.value)}
                                                                                    onFocus={(e) => e.target.select()}
                                                                                    readOnly={!effectiveEdit}
                                                                                />
                                                                            </label>
                                                                            <span><em>Actual</em>{fmt(actV)}</span>
                                                                            <span className={diffClass(diffV)}><em>Diff</em>{diffFmt(diffV)}</span>
                                                                        </div>
                                                                    </article>
                                                                );
                                                            })}
                                                        </div>
                                                        )}
                                                    </section>
                                                );
                                            })}
                                        </div>
                                    </>
                                )}
                            </div>

                            <table className="norms-grid">
                                <thead>
                                    <tr>
                                        <th className="ng-slab-col" rowSpan={2}>Product</th>
                                        <th colSpan={grid.branches.length} className="ng-group">Norm / Actual / Diff ({meta.unit}) - per branch</th>
                                        <th rowSpan={2} className="ng-total-col">Total</th>
                                    </tr>
                                    <tr>
                                        {grid.branches.map((b) => (
                                            <th key={b.id} className="ng-branch">
                                                <span className="ng-branch-code">{b.code}</span>
                                                <span className="ng-branch-name">{b.name}</span>
                                            </th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {visibleProducts.map((p) => {
                                        const rN = totals.norm.byProd[p.id]   || 0;
                                        const rA = totals.actual.byProd[p.id] || 0;
                                        const rD = rA - rN;
                                        return (
                                        <tr key={p.id}>
                                            <td className="ng-slab">
                                                <div className="cn-prod-row">
                                                    <span className="ng-slab-range">
                                                        {p.name}
                                                    </span>
                                                    {canEdit && (
                                                        <button type="button"
                                                                className="cn-hide-btn"
                                                                onClick={() => toggleHide(p)}
                                                                title="Hide from matrix (kept in 'Show hidden' panel)">
                                                            <IconEyeOff size={11}/>
                                                        </button>
                                                    )}
                                                </div>
                                            </td>
                                            {grid.branches.map((b) => {
                                                const key = `${p.id}-${b.id}`;
                                                const isDirty = dirty[key] !== undefined;
                                                const normV = numericNorm(p.id, b.id);
                                                const actV  = getActual(p.id, b.id);
                                                const diffV = actV - normV;
                                                return (
                                                    <td key={b.id} className={`ng-cell ${isDirty ? 'is-dirty' : ''} ${effectiveEdit ? '' : 'is-readonly'}`}>
                                                        <div className="ng-stack">
                                                            <input
                                                                className="ng-stack-norm"
                                                                type="text"
                                                                inputMode="decimal"
                                                                value={String(getNorm(p.id, b.id))}
                                                                onChange={(e) => effectiveEdit && setNorm(p.id, b.id, e.target.value)}
                                                                onFocus={(e) => e.target.select()}
                                                                readOnly={!effectiveEdit}
                                                                title={!canEdit ? 'Read only - your role cannot edit norms' : (effectiveEdit ? `Norm (${meta.unitLong})` : 'Click Edit to change')}
                                                            />
                                                            <span className="ng-stack-act" title={`Actual stock (${meta.unitLong})`}>
                                                                {fmt(actV)}
                                                            </span>
                                                            <span className={`ng-stack-diff ${diffClass(diffV)}`} title="Actual - Norm">
                                                                {diffFmt(diffV)}
                                                            </span>
                                                        </div>
                                                    </td>
                                                );
                                            })}
                                            <td className="ng-total">
                                                <div className="ng-stack ng-stack-total">
                                                    <span className="ng-stack-norm-ro">{fmt(rN)}</span>
                                                    <span className="ng-stack-act">{fmt(rA)}</span>
                                                    <span className={`ng-stack-diff ${diffClass(rD)}`}>{diffFmt(rD)}</span>
                                                </div>
                                            </td>
                                        </tr>
                                        );
                                    })}
                                    <tr className="ng-totals-row">
                                        <td className="ng-slab"><strong>TOTAL</strong></td>
                                        {grid.branches.map((b) => {
                                            const n = totals.norm.byBranch[b.id]   || 0;
                                            const a = totals.actual.byBranch[b.id] || 0;
                                            const d = a - n;
                                            return (
                                                <td key={b.id} className="ng-total">
                                                    <div className="ng-stack ng-stack-total">
                                                        <span className="ng-stack-norm-ro">{fmt(n)}</span>
                                                        <span className="ng-stack-act">{fmt(a)}</span>
                                                        <span className={`ng-stack-diff ${diffClass(d)}`}>{diffFmt(d)}</span>
                                                    </div>
                                                </td>
                                            );
                                        })}
                                        <td className="ng-grand">
                                            <div className="ng-stack ng-stack-total">
                                                <span className="ng-stack-norm-ro">{fmt(totals.norm.grand)}</span>
                                                <span className="ng-stack-act">{fmt(totals.actual.grand)}</span>
                                                <span className={`ng-stack-diff ${diffClass(totals.actual.grand - totals.norm.grand)}`}>
                                                    {diffFmt(totals.actual.grand - totals.norm.grand)}
                                                </span>
                                            </div>
                                        </td>
                                    </tr>
                                </tbody>
                            </table>
                        </div>
                    )}
                </section>
            </div>
        </div>
    );
};

export default StockCategoryNorms;
