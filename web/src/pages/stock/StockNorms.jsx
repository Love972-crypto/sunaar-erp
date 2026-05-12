import { useEffect, useMemo, useState } from 'react';
import { useParams, Navigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { orgApi } from '../../api/org.js';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { SearchableSelect } from '../../components/ui/SearchableSelect.jsx';
import {
    IconPlus, IconEdit, IconTrash, IconCheck, IconX,
    IconLayers, IconRotate, IconRing, IconGem, IconCircle,
} from '../../components/ui/Icons.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';

/* Per-main-category metadata: heading, blurb, icon, weight unit.
   Diamond is bucketed by CARAT (ct), everything else by GRAMS (g). */
const CAT_META = {
    'gold-plain': {
        label: 'Gold Plain',
        desc:  'Per-product piece-count targets for plain gold ornaments.',
        icon:  IconRing,
        unit:  'g',
        unitLong: 'grams',
    },
    'diamond-jewellery': {
        label: 'Diamond',
        desc:  'Per-product targets for diamond-set jewellery (by carat).',
        icon:  IconGem,
        unit:  'ct',
        unitLong: 'carat',
    },
    'pjws': {
        label: 'PJWS',
        desc:  'Per-product targets for precious-jewel-with-stone pieces.',
        icon:  IconCircle,
        unit:  'g',
        unitLong: 'grams',
    },
    'others': {
        label: 'Others',
        desc:  'Per-product targets for items in the Others main-category.',
        icon:  IconCircle,
        unit:  'g',
        unitLong: 'grams',
    },
};

const fmtN = (n) => Number(n || 0).toLocaleString('en-IN');

export const StockNorms = () => {
    const { main } = useParams();
    if (!CAT_META[main]) return <Navigate to="/stock/norms/gold-plain" replace />;
    const meta = CAT_META[main];
    const Icon = meta.icon;

    const [products, setProducts] = useState([]);
    const [busyList, setBusyList] = useState(false);
    const [activeId, setActiveId] = useState(null);

    const [grid, setGrid]       = useState(null);
    const [busyGrid, setBusyGrid] = useState(false);
    const [dirty, setDirty]     = useState({});
    const [saving, setSaving]   = useState(false);
    // Default = TODAY (local timezone, not UTC). YYYY-MM-DD.
    const [asOfDate, setAsOfDate] = useState(() => {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    });

    const [productDrawer, setProductDrawer] = useState({ open: false, editing: null });
    const [productForm, setProductForm]     = useState({ name: '', selected: [] });
    const [productErr, setProductErr]       = useState({});
    const [suggestions, setSuggestions]     = useState([]);
    const [suggCol, setSuggCol]             = useState(null);
    const [busySugg, setBusySugg]           = useState(false);

    const [slabDrawer, setSlabDrawer] = useState({ open: false, editing: null });
    const [slabForm, setSlabForm]     = useState({ min_weight: '', max_weight: '' });
    const [slabRows, setSlabRows]     = useState([{ min_weight: '', max_weight: '' }]);
    const [slabErr, setSlabErr]       = useState({});
    const [slabRowsErr, setSlabRowsErr] = useState([]);
    const [savingSlabs, setSavingSlabs] = useState(false);

    const [confirmDel, setConfirmDel] = useState({ open: false, kind: '', row: null });
    const [delBusy, setDelBusy]       = useState(false);

    // ─── Reset everything when route changes (different main category) ──
    useEffect(() => {
        setProducts([]);
        setActiveId(null);
        setGrid(null);
        setDirty({});
    }, [main]);

    // ─── Load products for THIS main category ───────────────────────────
    const loadProducts = async (selectId) => {
        setBusyList(true);
        try {
            const list = await orgApi.normsListProducts(main);
            setProducts(list);
            if (list.length) {
                const id = selectId ?? activeId ?? list[0].id;
                if (list.find((p) => p.id === id)) setActiveId(id);
                else setActiveId(list[0].id);
            } else {
                setActiveId(null);
                setGrid(null);
            }
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load products.'));
        } finally { setBusyList(false); }
    };
    useEffect(() => { loadProducts(); /* eslint-disable-line */ }, [main]);

    // ─── Load grid for active product ────────────────────────────────
    const loadGrid = async () => {
        if (!activeId) { setGrid(null); return; }
        setBusyGrid(true);
        setDirty({});
        try {
            const g = await orgApi.normsGrid(activeId, asOfDate);
            setGrid(g);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load grid.'));
        } finally { setBusyGrid(false); }
    };
    useEffect(() => { loadGrid(); /* eslint-disable-line */ }, [activeId, asOfDate]);

    const getCell = (slabId, branchId) => {
        const k = `${slabId}-${branchId}`;
        if (dirty[k] !== undefined) return dirty[k];
        return grid?.values?.[slabId]?.[branchId] ?? 0;
    };

    const setCell = (slabId, branchId, raw) => {
        const cleaned = String(raw ?? '').replace(/[^0-9]/g, '');
        const k = `${slabId}-${branchId}`;
        setDirty((d) => ({ ...d, [k]: cleaned === '' ? 0 : Number(cleaned) }));
    };

    const getActual = (slabId, branchId) =>
        Number(grid?.actuals?.[slabId]?.[branchId] || 0);

    const totals = useMemo(() => {
        if (!grid) return {
            norm:   { byBranch: {}, bySlab: {}, grand: 0 },
            actual: { byBranch: {}, bySlab: {}, grand: 0 },
        };
        const normBranch = {}, normSlab = {};
        const actBranch  = {}, actSlab  = {};
        let normGrand = 0, actGrand = 0;
        for (const s of grid.slabs) {
            let normRow = 0, actRow = 0;
            for (const b of grid.branches) {
                const n = Number(getCell(s.id, b.id)) || 0;
                const a = getActual(s.id, b.id);
                normRow += n; actRow += a;
                normBranch[b.id] = (normBranch[b.id] || 0) + n;
                actBranch[b.id]  = (actBranch[b.id]  || 0) + a;
            }
            normSlab[s.id] = normRow;
            actSlab[s.id]  = actRow;
            normGrand += normRow;
            actGrand  += actRow;
        }
        return {
            norm:   { byBranch: normBranch, bySlab: normSlab, grand: normGrand },
            actual: { byBranch: actBranch,  bySlab: actSlab,  grand: actGrand  },
        };
        // eslint-disable-next-line
    }, [grid, dirty]);

    const diffClass = (d) => d > 0 ? 'is-pos' : (d < 0 ? 'is-neg' : 'is-zero');
    const diffFmt   = (d) => d > 0 ? `+${fmtN(d)}` : fmtN(d);

    const dirtyCount = Object.keys(dirty).length;

    const onSave = async () => {
        if (!dirtyCount) return;
        setSaving(true);
        try {
            const items = Object.entries(dirty).map(([key, pcs]) => {
                const [slabId, branchId] = key.split('-').map(Number);
                return { slab_id: slabId, branch_id: branchId, norm_pcs: Number(pcs) || 0 };
            });
            await orgApi.normsSaveValues(items);
            toast.success(`Saved ${items.length} cell${items.length === 1 ? '' : 's'}.`);
            setDirty({});
            loadGrid();
            loadProducts(activeId);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Save failed.'));
        } finally { setSaving(false); }
    };

    /* ─── Product CRUD ──────────────────────────────────────────── */
    const loadSuggestions = async () => {
        setBusySugg(true);
        try {
            const r = await orgApi.normsProductSuggestions(main);
            setSuggestions(r.suggestions || []);
            setSuggCol(r.column);
        } catch (err) {
            setSuggestions([]); setSuggCol(null);
            console.warn('Could not load product suggestions:', err.message);
        } finally { setBusySugg(false); }
    };

    const openAddProduct  = () => {
        setProductDrawer({ open: true, editing: null });
        setProductForm({ name: '', selected: [] });
        setProductErr({});
        loadSuggestions();
    };
    const openEditProduct = (p) => {
        setProductDrawer({ open: true, editing: p });
        setProductForm({ name: p.name, selected: [] });
        setProductErr({});
    };
    const closeProductDrawer = () => { if (!saving) setProductDrawer({ open: false, editing: null }); };

    const submitProduct = async (e) => {
        e.preventDefault();

        // ─── EDIT: single rename via text input ─────────────────────
        if (productDrawer.editing) {
            if (!productForm.name?.trim()) { setProductErr({ name: 'Product name is required.' }); return; }
            try {
                await orgApi.normsUpdateProduct(productDrawer.editing.id, { name: productForm.name.trim() });
                toast.success('Product updated.');
                setProductDrawer({ open: false, editing: null });
                loadProducts();
            } catch (err) {
                toast.error(getApiErrorMessage(err, 'Save failed.'));
            }
            return;
        }

        // ─── ADD: bulk-create from multi-select ─────────────────────
        const selected = productForm.selected || [];
        if (!selected.length) { setProductErr({ selected: 'Pick at least one product from the dropdown.' }); return; }
        try {
            const r = await orgApi.normsBulkCreateProducts({ main_category: main, names: selected });
            toast.success(r.added
                ? `Added ${r.added} product${r.added === 1 ? '' : 's'}${r.skipped ? ` - ${r.skipped} already existed` : ''}.`
                : 'Selected products already exist in this category.');
            setProductDrawer({ open: false, editing: null });
            // After bulk add, refresh list and select the first newly-added
            const firstNew = r.items?.[0];
            loadProducts(firstNew?.id);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Save failed.'));
        }
    };

    /* ─── Slab CRUD ─────────────────────────────────────────────── */
    const openAddSlab  = () => {
        setSlabDrawer({ open: true, editing: null });
        // Multi-row mode: start with one empty row
        setSlabRows([{ min_weight: '', max_weight: '' }]);
        setSlabRowsErr([]);
        setSlabErr({});
    };
    const openEditSlab = (s) => {
        setSlabDrawer({ open: true, editing: s });
        setSlabForm({ min_weight: String(s.min_weight), max_weight: String(s.max_weight) });
        setSlabErr({});
    };
    const closeSlabDrawer = () => { if (!savingSlabs) setSlabDrawer({ open: false, editing: null }); };

    const addSlabRow = () => {
        // Auto-fill min from previous row's max (e.g. 0-5, 5-10, 10-15...)
        const last = slabRows[slabRows.length - 1];
        const nextMin = last?.max_weight && Number.isFinite(Number(last.max_weight))
            ? String(last.max_weight)
            : '';
        setSlabRows([...slabRows, { min_weight: nextMin, max_weight: '' }]);
        setSlabRowsErr([]);
    };
    const removeSlabRow = (idx) => {
        if (slabRows.length <= 1) return;
        setSlabRows(slabRows.filter((_, i) => i !== idx));
        setSlabRowsErr([]);
    };
    const updateSlabRow = (idx, key, val) => {
        const next = slabRows.map((r, i) => (i === idx ? { ...r, [key]: val } : r));
        setSlabRows(next);
        if (slabRowsErr[idx]?.[key]) {
            const e = [...slabRowsErr];
            e[idx] = { ...(e[idx] || {}), [key]: null };
            setSlabRowsErr(e);
        }
    };

    const submitSlab = async (e) => {
        e?.preventDefault?.();

        // ─── EDIT MODE: single row update via slabForm ─────────────
        if (slabDrawer.editing) {
            const lo = Number(slabForm.min_weight);
            const hi = Number(slabForm.max_weight);
            const errs = {};
            if (!Number.isFinite(lo) || lo < 0)  errs.min_weight = 'Enter a valid minimum weight.';
            if (!Number.isFinite(hi) || hi < lo) errs.max_weight = 'Max must be ≥ Min.';
            setSlabErr(errs);
            if (Object.keys(errs).length) return;
            try {
                await orgApi.normsUpdateSlab(slabDrawer.editing.id, { min_weight: lo, max_weight: hi });
                toast.success('Slab updated.');
                setSlabDrawer({ open: false, editing: null });
                loadGrid();
                loadProducts(activeId);
            } catch (err) {
                toast.error(getApiErrorMessage(err, 'Save failed.'));
            }
            return;
        }

        // ─── ADD MODE: validate all rows, create in sequence ───────
        const errors = slabRows.map((r) => {
            const lo = Number(r.min_weight);
            const hi = Number(r.max_weight);
            const e = {};
            if (r.min_weight === '' || !Number.isFinite(lo) || lo < 0) e.min_weight = 'Invalid';
            if (r.max_weight === '' || !Number.isFinite(hi) || hi < lo) e.max_weight = 'Max must be ≥ Min';
            return e;
        });
        const hasError = errors.some((e) => Object.keys(e).length > 0);
        setSlabRowsErr(errors);
        if (hasError) {
            toast.error('Fix the highlighted rows first.');
            return;
        }

        setSavingSlabs(true);
        let created = 0;
        try {
            for (const r of slabRows) {
                await orgApi.normsCreateSlab(activeId, {
                    min_weight: Number(r.min_weight),
                    max_weight: Number(r.max_weight),
                });
                created += 1;
            }
            toast.success(`Added ${created} slab${created === 1 ? '' : 's'}.`);
            setSlabDrawer({ open: false, editing: null });
            loadGrid();
            loadProducts(activeId);
        } catch (err) {
            toast.error(`${created} added, then failed: ${getApiErrorMessage(err, 'Save failed.')}`);
            // Reload partial state so user sees what got saved
            loadGrid();
            loadProducts(activeId);
        } finally {
            setSavingSlabs(false);
        }
    };

    const onDelete = async () => {
        if (!confirmDel.row) return;
        setDelBusy(true);
        try {
            if (confirmDel.kind === 'product') {
                await orgApi.normsDeleteProduct(confirmDel.row.id);
                toast.success('Product deleted.');
            } else {
                await orgApi.normsDeleteSlab(confirmDel.row.id);
                toast.success('Slab deleted.');
            }
            setConfirmDel({ open: false, kind: '', row: null });
            if (confirmDel.kind === 'product') {
                setActiveId(null);
                loadProducts();
            } else {
                loadGrid();
                loadProducts(activeId);
            }
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Delete failed.'));
        } finally { setDelBusy(false); }
    };

    const activeProduct = useMemo(
        () => products.find((p) => p.id === activeId) || null,
        [products, activeId],
    );

    return (
        <div className="page stock-norms-page">
            <section className="greet rise d1">
                <div className="label"><Icon size={11}/> &nbsp;Product Norms - {meta.label}</div>
                <h1 className="name">{meta.label} Product Norms</h1>
                <p className="tag">{meta.desc}</p>
            </section>

            <div className="norms-layout rise d2">
                {/* ─── Left: Product list ─── */}
                <aside className="norms-sidebar">
                    <header>
                        <h3>Products</h3>
                        <button className="btn btn-primary" onClick={openAddProduct}
                                style={{ padding: '8px 14px', fontSize: 11 }}>
                            <IconPlus size={12}/> Add
                        </button>
                    </header>
                    <div className="norms-product-list">
                        {busyList && products.length === 0 && <div className="np-empty">Loading...</div>}
                        {!busyList && products.length === 0 && (
                            <div className="np-empty">No products yet for {meta.label}. Add one to start.</div>
                        )}
                        {products.map((p) => {
                            const diff = (p.actual_total || 0) - (p.norm_total || 0);
                            return (
                            <button
                                key={p.id}
                                className={`np-item ${p.id === activeId ? 'is-active' : ''}`}
                                onClick={() => setActiveId(p.id)}>
                                <div className="np-item-main">
                                    <span className="np-name">{p.name}</span>
                                    <span className="np-meta">
                                        {p.slab_count} slab{p.slab_count === 1 ? '' : 's'}
                                    </span>
                                    <div className="np-stats">
                                        <span className="np-stat np-stat-norm" title="Norm (target)">
                                            <em>Norm</em> {fmtN(p.norm_total)}
                                        </span>
                                        <span className="np-stat np-stat-act" title="Actual stock">
                                            <em>Actual</em> {fmtN(p.actual_total || 0)}
                                        </span>
                                        <span className={`np-stat np-stat-diff ${diffClass(diff)}`} title="Actual - Norm">
                                            {diffFmt(diff)}
                                        </span>
                                    </div>
                                </div>
                                <div className="np-actions">
                                    <button type="button" className="np-icon"
                                            onClick={(e) => { e.stopPropagation(); openEditProduct(p); }}
                                            aria-label="Edit">
                                        <IconEdit size={12}/>
                                    </button>
                                    <button type="button" className="np-icon danger"
                                            onClick={(e) => { e.stopPropagation(); setConfirmDel({ open: true, kind: 'product', row: p }); }}
                                            aria-label="Delete">
                                        <IconTrash size={12}/>
                                    </button>
                                </div>
                            </button>
                            );
                        })}
                    </div>
                </aside>

                {/* ─── Right: Grid ─── */}
                <section className="norms-main">
                    {activeProduct ? (
                        <>
                            <header className="norms-main-head">
                                <div>
                                    <h3>{activeProduct.name}</h3>
                                    <p>{grid?.slabs?.length || 0} weight slab{(grid?.slabs?.length === 1) ? '' : 's'} - {grid?.branches?.length || 0} branches</p>
                                </div>
                                <div className="norms-main-actions">
                                    <label className="norms-date-picker" title="Stock date for actuals">
                                        <span>Actual as of</span>
                                        <input type="date"
                                               value={asOfDate}
                                               max={new Date().toISOString().slice(0, 10)}
                                               onChange={(e) => setAsOfDate(e.target.value || new Date().toISOString().slice(0, 10))} />
                                    </label>
                                    <button className="btn btn-ghost" onClick={openAddSlab}
                                            style={{ padding: '9px 14px', fontSize: 11 }}>
                                        <IconPlus size={12}/> Add Slab
                                    </button>
                                    <button className="btn btn-ghost" onClick={loadGrid} disabled={busyGrid}
                                            style={{ padding: '9px 14px', fontSize: 11 }}>
                                        <IconRotate size={12}/> Reload
                                    </button>
                                    <button className="btn btn-primary" onClick={onSave}
                                            disabled={!dirtyCount || saving}
                                            style={{ padding: '9px 16px', fontSize: 11 }}>
                                        <IconCheck size={12}/> {saving ? 'Saving...' : `Save${dirtyCount ? ` (${dirtyCount})` : ''}`}
                                    </button>
                                </div>
                            </header>

                            {busyGrid && !grid && <div className="np-empty">Loading grid...</div>}

                            {grid && grid.slabs.length === 0 && (
                                <div className="norms-empty">
                                    <p>No weight slabs yet for <b>{activeProduct.name}</b>.</p>
                                    <p>Click <b>Add Slab</b> to define your first weight range (e.g. 0{meta.unit}-10{meta.unit}).</p>
                                </div>
                            )}

                            {grid && grid.slabs.length > 0 && (
                                <div className="norms-grid-wrap">
                                    {grid.meta?.snapshotDate ? (
                                        <div className="ng-legend">
                                            <span className="ng-legend-item"><span className="ng-dot ng-dot-norm"/> Norm</span>
                                            <span className="ng-legend-item"><span className="ng-dot ng-dot-act"/> Actual <em>(stock as of {new Date(grid.meta.snapshotDate).toLocaleDateString('en-IN')})</em></span>
                                            <span className="ng-legend-item"><span className="ng-dot ng-dot-diff"/> Diff = Actual - Norm</span>
                                        </div>
                                    ) : (
                                        <div className="ng-legend ng-legend-warn">
                                            Actuals not available - run the Stock report at least once
                                            (need a product + net-weight column in stock data).
                                        </div>
                                    )}
                                    <table className="norms-grid">
                                        <thead>
                                            <tr>
                                                <th className="ng-slab-col" rowSpan={2}>Weight Slab ({meta.unit})</th>
                                                <th colSpan={grid.branches.length} className="ng-group">Norm / Actual / Diff - per branch</th>
                                                <th rowSpan={2} className="ng-total-col">Total</th>
                                                <th rowSpan={2} className="ng-action-col">Actions</th>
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
                                            {grid.slabs.map((s) => {
                                                const rowNorm = totals.norm.bySlab[s.id]   || 0;
                                                const rowAct  = totals.actual.bySlab[s.id] || 0;
                                                const rowDiff = rowAct - rowNorm;
                                                return (
                                                <tr key={s.id}>
                                                    <td className="ng-slab">
                                                        <span className="ng-slab-range">{Number(s.min_weight)} - {Number(s.max_weight)}</span>
                                                    </td>
                                                    {grid.branches.map((b) => {
                                                        const key     = `${s.id}-${b.id}`;
                                                        const isDirty = dirty[key] !== undefined;
                                                        const normV   = Number(getCell(s.id, b.id)) || 0;
                                                        const actV    = getActual(s.id, b.id);
                                                        const diffV   = actV - normV;
                                                        return (
                                                            <td key={b.id} className={`ng-cell ${isDirty ? 'is-dirty' : ''}`}>
                                                                <div className="ng-stack">
                                                                    <input
                                                                        className="ng-stack-norm"
                                                                        type="text"
                                                                        inputMode="numeric"
                                                                        value={getCell(s.id, b.id)}
                                                                        onChange={(e) => setCell(s.id, b.id, e.target.value)}
                                                                        onFocus={(e) => e.target.select()}
                                                                        title="Norm (target pcs)"
                                                                    />
                                                                    <span className="ng-stack-act" title="Actual stock pcs">{fmtN(actV)}</span>
                                                                    <span className={`ng-stack-diff ${diffClass(diffV)}`} title="Actual - Norm">
                                                                        {diffFmt(diffV)}
                                                                    </span>
                                                                </div>
                                                            </td>
                                                        );
                                                    })}
                                                    <td className="ng-total">
                                                        <div className="ng-stack ng-stack-total">
                                                            <span className="ng-stack-norm-ro">{fmtN(rowNorm)}</span>
                                                            <span className="ng-stack-act">{fmtN(rowAct)}</span>
                                                            <span className={`ng-stack-diff ${diffClass(rowDiff)}`}>{diffFmt(rowDiff)}</span>
                                                        </div>
                                                    </td>
                                                    <td className="ng-action">
                                                        <button type="button" className="np-icon"
                                                                onClick={() => openEditSlab(s)} aria-label="Edit slab">
                                                            <IconEdit size={11}/>
                                                        </button>
                                                        <button type="button" className="np-icon danger"
                                                                onClick={() => setConfirmDel({ open: true, kind: 'slab', row: s })}
                                                                aria-label="Delete slab">
                                                            <IconTrash size={11}/>
                                                        </button>
                                                    </td>
                                                </tr>
                                            );})}
                                            <tr className="ng-totals-row">
                                                <td className="ng-slab"><strong>TOTAL</strong></td>
                                                {grid.branches.map((b) => {
                                                    const n = totals.norm.byBranch[b.id]   || 0;
                                                    const a = totals.actual.byBranch[b.id] || 0;
                                                    const d = a - n;
                                                    return (
                                                        <td key={b.id} className="ng-total">
                                                            <div className="ng-stack ng-stack-total">
                                                                <span className="ng-stack-norm-ro">{fmtN(n)}</span>
                                                                <span className="ng-stack-act">{fmtN(a)}</span>
                                                                <span className={`ng-stack-diff ${diffClass(d)}`}>{diffFmt(d)}</span>
                                                            </div>
                                                        </td>
                                                    );
                                                })}
                                                <td className="ng-grand">
                                                    <div className="ng-stack ng-stack-total">
                                                        <span className="ng-stack-norm-ro">{fmtN(totals.norm.grand)}</span>
                                                        <span className="ng-stack-act">{fmtN(totals.actual.grand)}</span>
                                                        <span className={`ng-stack-diff ${diffClass(totals.actual.grand - totals.norm.grand)}`}>
                                                            {diffFmt(totals.actual.grand - totals.norm.grand)}
                                                        </span>
                                                    </div>
                                                </td>
                                                <td />
                                            </tr>
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </>
                    ) : (
                        <div className="norms-empty norms-empty-center">
                            <h3>Select a product</h3>
                            <p>Pick a {meta.label} product from the left to set its weight-slab norms,
                               or add a new one to get started.</p>
                            <button className="btn btn-primary" onClick={openAddProduct}
                                    style={{ marginTop: 12, padding: '11px 18px' }}>
                                <IconPlus size={13}/> Add First Product
                            </button>
                        </div>
                    )}
                </section>
            </div>

            {/* ─── Product Add/Edit Drawer ─── */}
            <FormDrawer
                open={productDrawer.open}
                title={productDrawer.editing ? 'Edit Product' : `Add ${meta.label} Products`}
                sub={productDrawer.editing
                    ? 'Rename this product.'
                    : 'Pick one or more products from your stock data. They will be added in one go.'}
                onClose={closeProductDrawer}
                footer={
                    <>
                        <button className="btn btn-ghost" onClick={closeProductDrawer}
                                style={{ padding: '11px 22px', fontSize: 12 }}>
                            <IconX size={13}/> Cancel
                        </button>
                        <button className="btn btn-primary" onClick={submitProduct}
                                style={{ padding: '11px 22px', fontSize: 12 }}>
                            <IconCheck size={13}/> {productDrawer.editing
                                ? 'Save'
                                : `Add ${productForm.selected?.length || 0}`}
                        </button>
                    </>
                }
            >
                <form onSubmit={submitProduct} className="drawer-form">
                    {productDrawer.editing ? (
                        /* ─── EDIT: simple rename ────────────────────────── */
                        <label className="d-field">
                            <span>Product name</span>
                            <input type="text" autoFocus
                                   value={productForm.name}
                                   onChange={(e) => {
                                       setProductForm({ ...productForm, name: e.target.value });
                                       if (productErr.name) setProductErr({});
                                   }}
                                   placeholder="e.g. Bangle Gents" />
                            {productErr.name && <em>{productErr.name}</em>}
                        </label>
                    ) : (
                        /* ─── ADD: multi-select from stock data ──────────── */
                        <div className="d-field">
                            <span>Pick products from stock data</span>
                            <SearchableSelect
                                multi
                                value={productForm.selected}
                                onChange={(v) => {
                                    setProductForm({ ...productForm, selected: v });
                                    if (productErr.selected) setProductErr({});
                                }}
                                options={suggestions.map((s) => ({ value: s, label: s }))}
                                placeholder={busySugg ? 'Loading...' : 'Search stock products...'}
                                error={productErr.selected}
                            />
                            <p style={{
                                marginTop: 8,
                                fontFamily: 'var(--font)',
                                fontSize: 11,
                                color: 'var(--text-muted)',
                                lineHeight: 1.5,
                            }}>
                                {busySugg
                                    ? 'Fetching unique product names from stock data...'
                                    : suggestions.length === 0
                                        ? (suggCol
                                            ? <>No {meta.label} products found in current stock data.
                                               Run the Stock report first, then open this drawer again.</>
                                            : <>Could not detect a product column in stock data.
                                               Run the Stock report at least once so the column appears.</>)
                                        : <>{suggestions.length} unique product{suggestions.length === 1 ? '' : 's'} found in stock data.
                                            Select multiple products to add them together.</>}
                            </p>
                        </div>
                    )}
                </form>
            </FormDrawer>

            {/* ─── Slab Add/Edit Drawer ─── */}
            <FormDrawer
                open={slabDrawer.open}
                title={slabDrawer.editing ? 'Edit Weight Slab' : 'Add Weight Slabs'}
                sub={slabDrawer.editing
                    ? `Update the weight range (${meta.unitLong}).`
                    : `Add one or more weight ranges in ${meta.unitLong} (e.g. 0-5, 5-10, 10-15).`}
                onClose={closeSlabDrawer}
                footer={
                    <>
                        <button className="btn btn-ghost" onClick={closeSlabDrawer}
                                disabled={savingSlabs}
                                style={{ padding: '11px 22px', fontSize: 12 }}>
                            <IconX size={13}/> Cancel
                        </button>
                        <button className="btn btn-primary" onClick={submitSlab}
                                disabled={savingSlabs}
                                style={{ padding: '11px 22px', fontSize: 12 }}>
                            <IconCheck size={13}/>
                            {savingSlabs
                                ? 'Saving...'
                                : (slabDrawer.editing ? 'Save' : `Save ${slabRows.length} Slab${slabRows.length === 1 ? '' : 's'}`)}
                        </button>
                    </>
                }
            >
                <form onSubmit={submitSlab} className="drawer-form">
                    {slabDrawer.editing ? (
                        <>
                            <label className="d-field">
                                <span>Min weight ({meta.unit})</span>
                                <input type="number" step="0.001" min="0" autoFocus
                                       value={slabForm.min_weight}
                                       onChange={(e) => { setSlabForm({ ...slabForm, min_weight: e.target.value }); if (slabErr.min_weight) setSlabErr({ ...slabErr, min_weight: null }); }}
                                       placeholder="0" />
                                {slabErr.min_weight && <em>{slabErr.min_weight}</em>}
                            </label>
                            <label className="d-field">
                                <span>Max weight ({meta.unit})</span>
                                <input type="number" step="0.001" min="0"
                                       value={slabForm.max_weight}
                                       onChange={(e) => { setSlabForm({ ...slabForm, max_weight: e.target.value }); if (slabErr.max_weight) setSlabErr({ ...slabErr, max_weight: null }); }}
                                       placeholder="10" />
                                {slabErr.max_weight && <em>{slabErr.max_weight}</em>}
                            </label>
                        </>
                    ) : (
                        <>
                            <div className="slab-rows">
                                {slabRows.map((r, idx) => {
                                    const err = slabRowsErr[idx] || {};
                                    return (
                                        <div key={idx} className="slab-row">
                                            <div className="slab-row-idx">{idx + 1}</div>
                                            <div className={`slab-row-field ${err.min_weight ? 'is-err' : ''}`}>
                                                <span>Min ({meta.unit})</span>
                                                <input type="number" step="0.001" min="0"
                                                       autoFocus={idx === slabRows.length - 1}
                                                       value={r.min_weight}
                                                       onChange={(e) => updateSlabRow(idx, 'min_weight', e.target.value)}
                                                       placeholder="0" />
                                            </div>
                                            <div className="slab-row-sep">to</div>
                                            <div className={`slab-row-field ${err.max_weight ? 'is-err' : ''}`}>
                                                <span>Max ({meta.unit})</span>
                                                <input type="number" step="0.001" min="0"
                                                       value={r.max_weight}
                                                       onChange={(e) => updateSlabRow(idx, 'max_weight', e.target.value)}
                                                       placeholder={String((idx + 1) * 5)} />
                                            </div>
                                            <button type="button"
                                                    className="slab-row-x"
                                                    onClick={() => removeSlabRow(idx)}
                                                    disabled={slabRows.length <= 1}
                                                    aria-label="Remove this row"
                                                    title="Remove">
                                                <IconX size={12}/>
                                            </button>
                                        </div>
                                    );
                                })}
                            </div>

                            <button type="button" className="btn btn-ghost slab-add-row"
                                    onClick={addSlabRow}
                                    disabled={savingSlabs}
                                    style={{ padding: '10px 16px', fontSize: 11, marginTop: 10 }}>
                                <IconPlus size={12}/> Add another row
                            </button>

                            <p style={{
                                marginTop: 10,
                                fontFamily: 'var(--font)',
                                fontSize: 11,
                                color: 'var(--text-muted)',
                                lineHeight: 1.5,
                            }}>
                                Tip: when you add the next row, its <b>Min</b>
                                {' '}will auto-fill from the previous row's <b>Max</b>. e.g. 0-5, 5-10, 10-15.
                            </p>
                        </>
                    )}
                </form>
            </FormDrawer>

            <ConfirmDialog
                open={confirmDel.open}
                busy={delBusy}
                title={confirmDel.kind === 'product' ? 'Delete product?' : 'Delete weight slab?'}
                message={
                    confirmDel.kind === 'product'
                        ? `"${confirmDel.row?.name}" and all its slabs + norms will be deleted permanently.`
                        : `The slab ${confirmDel.row?.min_weight}-${confirmDel.row?.max_weight}g and its norms will be deleted.`
                }
                confirmLabel="Delete"
                onCancel={() => !delBusy && setConfirmDel({ open: false, kind: '', row: null })}
                onConfirm={onDelete}
            />
        </div>
    );
};

export default StockNorms;
