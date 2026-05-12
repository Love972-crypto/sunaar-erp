import { useEffect, useMemo, useState } from 'react';
import { useParams, Navigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { orgApi } from '../../api/org.js';
import {
    IconCheck, IconRotate,
    IconRing, IconGem, IconCircle,
} from '../../components/ui/Icons.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';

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

export const StockCategoryNorms = () => {
    const { main } = useParams();
    if (!CAT_META[main]) return <Navigate to="/stock/cat-norms/gold-plain" replace />;
    const meta = CAT_META[main];
    const Icon = meta.icon;

    const [grid, setGrid]     = useState(null);
    const [busy, setBusy]     = useState(false);
    const [saving, setSaving] = useState(false);
    const [dirty, setDirty]   = useState({});  // key "productId-branchId" -> typed string
    const [loadErr, setLoadErr] = useState(null);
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
            const g = await orgApi.catNormsGrid(main, asOfDate);
            setGrid(g);
        } catch (err) {
            const msg = getApiErrorMessage(err, 'Could not load grid.');
            setLoadErr(msg);
            toast.error(msg);
        } finally { setBusy(false); }
    };
    useEffect(() => { load(); /* eslint-disable-line */ }, [main, asOfDate]);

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

    const totals = useMemo(() => {
        if (!grid) return {
            norm:   { byBranch: {}, byProd: {}, grand: 0 },
            actual: { byBranch: {}, byProd: {}, grand: 0 },
        };
        const nByBranch = {}, nByProd = {};
        const aByBranch = {}, aByProd = {};
        let nGrand = 0, aGrand = 0;
        for (const p of grid.products) {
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
    }, [grid, dirty]);

    const dirtyCount = Object.keys(dirty).length;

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
                                {grid?.products?.length || 0} products · {grid?.branches?.length || 0} branches · unit <b>{meta.unit}</b>
                                {grid?.meta?.snapshotDate &&
                                    <> · actuals as of {new Date(grid.meta.snapshotDate).toLocaleDateString('en-IN')}</>}
                            </p>
                        </div>
                        <div className="norms-main-actions">
                            <label className="norms-date-picker" title="Stock date for actuals">
                                <span>Actual as of</span>
                                <input type="date"
                                       value={asOfDate}
                                       max={new Date().toISOString().slice(0, 10)}
                                       onChange={(e) => setAsOfDate(e.target.value || new Date().toISOString().slice(0, 10))} />
                            </label>
                            <button className="btn btn-ghost" onClick={load} disabled={busy}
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

                    {busy && !grid && <div className="np-empty">Loading grid...</div>}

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
                            <p>No products yet for <b>{meta.label}</b>.</p>
                            <p>Add some on the <b>{meta.label} Product Norms</b> page first.</p>
                        </div>
                    )}

                    {grid && grid.products.length > 0 && (
                        <div className="norms-grid-wrap">
                            {grid.meta?.snapshotDate ? (
                                <div className="ng-legend">
                                    <span className="ng-legend-item"><span className="ng-dot ng-dot-norm"/> Norm ({meta.unit})</span>
                                    <span className="ng-legend-item"><span className="ng-dot ng-dot-act"/> Actual <em>(stock as of {new Date(grid.meta.snapshotDate).toLocaleDateString('en-IN')})</em></span>
                                    <span className="ng-legend-item"><span className="ng-dot ng-dot-diff"/> Diff = Actual - Norm</span>
                                </div>
                            ) : (
                                <div className="ng-legend ng-legend-warn">
                                    Actuals not available - run the Stock report at least once.
                                </div>
                            )}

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
                                    {grid.products.map((p) => {
                                        const rN = totals.norm.byProd[p.id]   || 0;
                                        const rA = totals.actual.byProd[p.id] || 0;
                                        const rD = rA - rN;
                                        return (
                                        <tr key={p.id}>
                                            <td className="ng-slab">
                                                <span className="ng-slab-range">{p.name}</span>
                                            </td>
                                            {grid.branches.map((b) => {
                                                const key = `${p.id}-${b.id}`;
                                                const isDirty = dirty[key] !== undefined;
                                                const normV = numericNorm(p.id, b.id);
                                                const actV  = getActual(p.id, b.id);
                                                const diffV = actV - normV;
                                                return (
                                                    <td key={b.id} className={`ng-cell ${isDirty ? 'is-dirty' : ''}`}>
                                                        <div className="ng-stack">
                                                            <input
                                                                className="ng-stack-norm"
                                                                type="text"
                                                                inputMode="decimal"
                                                                value={String(getNorm(p.id, b.id))}
                                                                onChange={(e) => setNorm(p.id, b.id, e.target.value)}
                                                                onFocus={(e) => e.target.select()}
                                                                title={`Norm (${meta.unitLong})`}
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
