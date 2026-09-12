import { useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams, Navigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { orgApi } from '../../api/org.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { queryClient } from '../../api/queryClient.js';
import { SearchableSelect } from '../../components/ui/SearchableSelect.jsx';
import { AppDatePicker } from '../../components/shared/AppDatePicker.jsx';
import { StockDrilldownModal } from '../../components/stock/StockDrilldownModal.jsx';
import {
    IconRotate,
    IconExpand,
    IconLayers, IconBox, IconCircle,
} from '../../components/ui/Icons.jsx';
import { AppButton, EntityEmptyState } from '../../components/shared/index.js';
import { AsyncContentRegion } from '../../components/ui/AsyncContentRegion.jsx';
import { buildNormCatalogUrl, normHasCoverage } from '../../utils/stockNormProcurement.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { canEditNorms, canExportStock, filterAllowedBranches, canApproveVendorOrders, isShowroomOrderRole } from '../../utils/permissions.js';
import { IconEye, IconEyeOff } from '../../components/ui/Icons.jsx';
import { prettyDate } from '../../utils/numberFormat.js';
import '../../styles/stock-pages.css';
import '../../styles/norm-procurement.css';

/* Maps norm main_category → stock drill cat (used by StockDrilldownModal). */
const STOCK_CAT_BY_MAIN = {
    'gold-plain': 'gold-plain',
    'diamond-jewellery': 'diamond',
    pjws: 'pjws',
    others: 'other',
};

/* Same shape as StockNorms — reuse the .stock-norms-page styling. */
const CAT_META = {
    'gold-plain':         { label: 'Gold Plain', desc: 'Branch-wise weight targets per product.', icon: IconCircle, unit: 'g',  unitLong: 'grams' },
    'diamond-jewellery':  { label: 'Diamond',    desc: 'Branch-wise carat targets per product.',  icon: IconLayers, unit: 'ct', unitLong: 'carat' },
    'pjws':               { label: 'PJWS',       desc: 'Branch-wise weight targets per product.', icon: IconCircle, unit: 'g',  unitLong: 'grams' },
    'others':             { label: 'Others',     desc: 'Branch-wise weight targets per product.', icon: IconBox,    unit: 'g',  unitLong: 'grams' },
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
    const [searchParams] = useSearchParams();
    if (!CAT_META[main]) return <Navigate to="/stock/cat-norms/gold-plain" replace />;
    const meta = CAT_META[main];

    const { user } = useAuth();
    const canEdit  = canEditNorms(user);
    const canOrder = canApproveVendorOrders(user) || isShowroomOrderRole(user);

    usePageHeaderSet({
        label: 'Stock',
        title: `${meta.label} Category Norms`,
        tag: `${meta.desc} Unit: ${meta.unitLong}.`,
    });

    const [saving, setSaving] = useState(false);
    const [dirty, setDirty]   = useState({});  // key "productId-branchId" -> typed string
    /* Edit-lock: norm cells stay read-only until user clicks Edit.
       effectiveEdit gates the actual cell inputs; canEdit alone still
       controls structural actions (hide/unhide). */
    const [editing, setEditing] = useState(false);
    /* Drill modal state — opened by clicking actual pcs in a cell. */
    const [drill, setDrill] = useState(null);
    const allowExport = canExportStock(user);
    const openMatrixDrill = ({ product, branch }) => {
        if (!product || !branch) return;
        const isMfg = normType === 'mfg_type';
        setDrill({
            title: `${branch.code} ${product.name} actual stock`,
            subtitle: `${product.name} | ${branch.code} - ${branch.name}`,
            filters: isMfg
                ? { mfgType: product.name, branchId: branch.id, branchCode: branch.code }
                : { product: product.name, branchId: branch.id, branchCode: branch.code },
        });
    };
    const effectiveEdit = canEdit && editing;
    /* Per-branch expand state for mobile collapsible cards. */
    const [openMobBranch, setOpenMobBranch] = useState({});
    const toggleMobBranch = (id) =>
        setOpenMobBranch((s) => ({ ...s, [id]: !s[id] }));
    const [mobileBranchId, setMobileBranchId] = useState('');
    const [showHidden, setShowHidden] = useState(false);  // panel toggle
    // Tab: 'product' (default) | 'mfg_type' — switches rows in the matrix
    const [normType, setNormType] = useState('product');
    // Default = TODAY (local timezone). YYYY-MM-DD.
    const [asOfDate, setAsOfDate] = useState(() => {
        const restored = searchParams.get('date');
        if (/^\d{4}-\d{2}-\d{2}$/.test(restored || '')) return restored;
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    });

    /* Cat-norms matrix (React Query). The branch ACL filter runs inside the
       fetcher so the cached grid is already scoped to the user's branches.
       Key carries main / date / norm-type — each variant caches on its own. */
    const gridKey = ['stock', 'cat-norms', { main, asOfDate, normType, userId: user?.id, role: user?.role, branchIds: user?.branch_ids, branchId: user?.branch_id }];
    const gridQ = useApiQuery(
        gridKey,
        async () => {
            const g = await orgApi.catNormsGrid(main, asOfDate, normType);
            g.branches = filterAllowedBranches(user, g.branches);
            return g;
        },
    );
    const grid = gridQ.data;
    const busy = gridQ.isFetching;
    const loadErr = gridQ.error;
    const isCovered = (branchId) => normHasCoverage(grid, branchId);
    const catalogFor = (product, branch) => canOrder && normType === 'product'
        ? buildNormCatalogUrl({ main, product, branch, date: asOfDate, source: 'category' }) : null;
    /* Manual reload also drops unsaved edits (matches the old loader, which
       reset `dirty` at the start of every fetch). */
    const load = () => { setDirty({}); return gridQ.refetch(); };
    useEffect(() => { if (gridQ.error) toast.error(gridQ.error); }, [gridQ.error]);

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
    /* Auto norm = sum across slabs of (norm_pcs × avg_weight) — computed
       by backend from Product Norms data. Read-only reference value. */
    const getAutoNorm = (productId, branchId) =>
        Number(grid?.autoNorms?.[productId]?.[branchId] || 0);

    /* FY sales per (product, branch). Divided by the product's
       stock_turn_divisor (when set) so the cell shows target stock. */
    const isDiamond = (grid?.meta?.unit || meta.unit) === 'ct';
    const getSalesMetric = (productId, branchId) =>
        grid?.sales?.[productId]?.[branchId] || { count: 0, qty: 0, netWeight: 0, carat: 0 };
    const productById = useMemo(() => {
        const m = {};
        for (const p of grid?.products || []) m[p.id] = p;
        return m;
    }, [grid]);
    const productDivisor = (productId) =>
        Math.max(0, Number(productById[productId]?.stock_turn_divisor) || 0);
    const getSalesValue = (productId, branchId) => {
        const m = getSalesMetric(productId, branchId);
        const raw = Number((isDiamond ? m.carat : m.netWeight) || 0);
        const d = productDivisor(productId);
        return d > 0 ? raw / d : raw;
    };
    /* Base FY label (e.g. "FY 25-26") from the data range. Per-cell label
       prefixes TURN (divisor set on that product) or SALE (raw FY sales). */
    const baseFyLabel = (() => {
        const from = grid?.meta?.salesRange?.from;
        const to   = grid?.meta?.salesRange?.to;
        if (from && to) {
            const fm = String(from).match(/^(\d{4})-04-01$/);
            const tm = String(to).match(/^(\d{4})-03-31$/);
            if (fm && tm && Number(tm[1]) === Number(fm[1]) + 1) {
                return `FY ${String(fm[1]).slice(-2)}-${String(tm[1]).slice(-2)}`;
            }
        }
        return grid?.meta?.salesFyLabel || 'FY';
    })();
    const salesWinLabel = (productId) =>
        `${productDivisor(productId) > 0 ? 'TURN' : 'SALE'} ${baseFyLabel}`;

    /* Render a two-column "Stock vs Sales" mini-card for a Cat-Norms
       grid cell or total. Mirrors the Product-Norms cell shape so the
       page reads consistently across grids.

       Important: in the Cat-Norms grid, `actV` arrives as WEIGHT (or
       carat for diamond), not pcs — the backend already computes
       SUM(NW)/SUM(Carat) per (product/mfg, branch). Diff is therefore
       a same-unit weight subtraction (Actual WT − Auto Norm WT).

       LEFT (Stock side):
         - AUTO NORM        (weight target — sum across slabs of Product Norm × avg)
         - ACTUAL WT/Carat  (clickable drill into tag-level stock)
         - DIFFERENCE       (Actual WT − Auto Norm, same unit)

       RIGHT (Sales side):
         - ACTUAL SALE  raw FY sales pcs
         - ACTUAL WT/Ct raw FY sales weight (or carat for diamond)
         - TURN SALES   pcs ÷ stock_turn_divisor   (only when divisor > 0)
         - TURN WT/Ct   weight ÷ stock_turn_divisor (only when divisor > 0)
       Long FY labels truncate via the shared ng-row-label CSS. */
    const renderCatNormCell = ({
        autoNormV, actV, diffV,
        salesMetric,
        divisor,
        onDrill,
        drillTitle,
        autoNormTitle,
        branch,
        product,
    }) => {
        const unit       = meta.unit;
        const isDiamondCt = isDiamond;
        const wtLabel     = isDiamondCt ? 'Carat' : 'Weight';
        const saleQty     = Number(salesMetric?.qty || 0);
        const saleWt      = Number((isDiamondCt ? salesMetric?.carat : salesMetric?.netWeight) || 0);
        const d           = Number(divisor || 0);
        const turnQty     = d > 0 ? Math.ceil(saleQty / d) : 0;
        const turnWt      = d > 0 ? saleWt / d : 0;
        const salesZero   = saleQty <= 0 && Math.abs(saleWt) <= 0;
        const covered = isCovered(branch?.id);
        const catalogUrl = product && branch ? catalogFor(product, branch) : null;
        return (
            <div className="ng-stack ng-stack-2col is-viewing">
                {/* LEFT — Stock side */}
                <div className="ng-col ng-col-stock">
                    <div className="ng-row">
                        <span className="ng-row-label">AUTO NORM</span>
                        {catalogUrl ? <AppButton variant="ghost" size="sm" className="ng-row-value ng-stack-norm-ro norm-procurement-link"
                            to={catalogUrl} title={`Browse vendor products for ${product.name}; this target is a total ${unit}, not a per-item range`}>
                            {fmt(autoNormV, 3)} {unit}
                        </AppButton> : <span className="ng-row-value ng-stack-norm-ro"
                              title={autoNormTitle || `Auto norm = sum across slabs of (Product Norm pcs × avg weight). Computed from Product Norms.`}>
                            {fmt(autoNormV, 3)} {unit}
                        </span>}
                    </div>
                    <div className="ng-row">
                        <span className="ng-row-label">ACTUAL {wtLabel.toUpperCase()}</span>
                        {!covered ? <span className="ng-row-value norm-no-data">No data</span> : onDrill ? (
                            <AppButton variant="ghost" size="sm" type="button"
                                    className="ng-row-value ng-stack-act stock-metric-link"
                                    title={drillTitle || `Open tag-level actual stock — total ${fmt(actV, 3)} ${unit}`}
                                    onClick={onDrill}>
                                {fmt(actV, 3)} {unit}
                            </AppButton>
                        ) : (
                            <span className="ng-row-value ng-stack-act"
                                  title={`Current stock ${wtLabel.toLowerCase()} = ${fmt(actV, 3)} ${unit}`}>
                                {fmt(actV, 3)} {unit}
                            </span>
                        )}
                    </div>
                    <div className="ng-row ng-row-diff-last">
                        <span className="ng-row-label">DIFFERENCE</span>
                        {!covered ? <span className="ng-row-value norm-no-data">No data</span> : catalogUrl && diffV < 0 ? (
                            <AppButton variant="ghost" size="sm" className="ng-row-value ng-stack-diff is-neg norm-procurement-link"
                                to={catalogUrl} title={`Browse ${product.name} vendor products to review this ${unit} shortage`}>
                                {diffFmt(diffV, 3)} {unit} <span className="norm-procurement-cue">Browse</span>
                            </AppButton>
                        ) : <span className={`ng-row-value ng-stack-diff ${diffClass(diffV)}`}
                              title={`Actual ${wtLabel.toLowerCase()} − Auto Norm (same unit)`}>
                            {diffFmt(diffV, 3)} {unit}
                        </span>}
                    </div>
                </div>

                {/* RIGHT — Sales side (FY) */}
                <div className={`ng-col ng-col-sales ${salesZero ? 'is-zero' : ''}`}>
                    <div className="ng-row">
                        <span className="ng-row-label">ACTUAL SALE ({baseFyLabel})</span>
                        <span className="ng-row-value ng-sale-pcs">{fmt(saleQty, 0)} pcs</span>
                    </div>
                    <div className="ng-row">
                        <span className="ng-row-label">ACTUAL {wtLabel.toUpperCase()}</span>
                        <span className="ng-row-value ng-sale-wt">{fmt(saleWt, 3)} {unit}</span>
                    </div>
                    {d > 0 && (
                        <>
                            <div className="ng-row">
                                <span className="ng-row-label">TURN SALES (÷ {d})</span>
                                <span className="ng-row-value ng-turn-pcs"
                                      title={`Sale pcs ÷ ${d} (rounded up)`}>
                                    {fmt(turnQty, 0)} pcs
                                </span>
                            </div>
                            <div className="ng-row">
                                <span className="ng-row-label">TURN {wtLabel.toUpperCase()} (÷ {d})</span>
                                <span className="ng-row-value ng-turn-wt"
                                      title={`Sale ${wtLabel.toLowerCase()} ÷ ${d}`}>
                                    {fmt(turnWt, 3)} {unit}
                                </span>
                            </div>
                        </>
                    )}
                </div>
            </div>
        );
    };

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
            sales:  { byBranch: {}, byProd: {}, grand: 0 },
        };
        const nByBranch = {}, nByProd = {};
        const aByBranch = {}, aByProd = {};
        const sByBranch = {}, sByProd = {};
        let nGrand = 0, aGrand = 0, sGrand = 0;
        /* Norm column is now AUTO (computed) — manual norm is no longer
           editable in matrix. Totals use auto values too. */
        for (const p of visibleProducts) {
            let nRow = 0, aRow = 0, sRow = 0;
            for (const b of grid.branches) {
                const n = getAutoNorm(p.id, b.id);    // AUTO instead of manual
                const a = getActual(p.id, b.id);
                const s = getSalesValue(p.id, b.id);   // already /divisor when set
                nRow += n; aRow += a; sRow += s;
                nByBranch[b.id] = (nByBranch[b.id] || 0) + n;
                aByBranch[b.id] = (aByBranch[b.id] || 0) + a;
                sByBranch[b.id] = (sByBranch[b.id] || 0) + s;
            }
            nByProd[p.id] = nRow;
            aByProd[p.id] = aRow;
            sByProd[p.id] = sRow;
            nGrand += nRow;
            aGrand += aRow;
            sGrand += sRow;
        }
        return {
            norm:   { byBranch: nByBranch, byProd: nByProd, grand: nGrand },
            actual: { byBranch: aByBranch, byProd: aByProd, grand: aGrand },
            sales:  { byBranch: sByBranch, byProd: sByProd, grand: sGrand },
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
            // Optimistically flip the cached grid for snappy UX, then reconcile.
            queryClient.setQueryData(gridKey, (g) => g ? ({
                ...g,
                products: g.products.map((p) =>
                    p.id === product.id ? { ...p, is_hidden: !p.is_hidden } : p,
                ),
            }) : g);
            queryClient.invalidateQueries({ queryKey: ['stock', 'cat-norms'] });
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
            queryClient.invalidateQueries({ queryKey: ['stock', 'cat-norms'] });
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Save failed.'));
        } finally { setSaving(false); }
    };

    return (
        <div className="page stx stock-norms-page stock-matrix-page stock-overview-page">
            <div className="norms-layout rise d2">
                <section className="norms-main stock-matrix-main is-full">
                    <header className="norms-main-head">
                        <div>
                            <h3>{meta.label} Category Matrix</h3>
                            <p>
                                {grid?.products?.length || 0} {normType === 'mfg_type' ? 'MFG types' : 'products'}
                                {' '}· {grid?.branches?.length || 0} branches · unit <b>{meta.unit}</b>
                                {grid?.meta?.snapshotDate &&
                                    <> · actuals as of {prettyDate(grid.meta.snapshotDate)}</>}
                            </p>
                        </div>
                        <div className="norms-main-actions">
                            <div className="norm-type-tabs">
                                <AppButton variant="ghost" size="sm" type="button"
                                        className={`norm-type-tab ${normType === 'product' ? 'is-active' : ''}`}
                                        onClick={() => setNormType('product')}>
                                    Product Norms
                                </AppButton>
                                <AppButton variant="ghost" size="sm" type="button"
                                        className={`norm-type-tab ${normType === 'mfg_type' ? 'is-active' : ''}`}
                                        onClick={() => setNormType('mfg_type')}>
                                    MFG Type Norms
                                </AppButton>
                            </div>
                            <AppDatePicker
                                label="Snapshot date"
                                value={asOfDate}
                                max={maxToday()}
                                onChange={(value) => setAsOfDate(value || maxToday())}
                                className="norms-date-picker"
                            />
                            <AppButton
                                variant="secondary"
                                size="sm"
                                className="norm-icon-action"
                                icon={showHidden ? <IconEyeOff size={12}/> : <IconEye size={12}/>}
                                onClick={() => setShowHidden((s) => !s)}
                                aria-label={showHidden ? 'Hide hidden products panel' : `Show hidden products (${hiddenProducts.length})`}
                                title={showHidden ? 'Hide hidden products panel' : `Hidden (${hiddenProducts.length})`}
                            >
                                {!!hiddenProducts.length && <span className="norm-action-badge">{hiddenProducts.length}</span>}
                            </AppButton>
                            <AppButton
                                variant="secondary"
                                size="sm"
                                className="norm-icon-action"
                                icon={<IconRotate size={12}/>}
                                onClick={load}
                                loading={busy}
                                aria-label="Reload norms"
                                title="Reload"
                            />

                            {/* Edit / Cancel / Save removed — matrix Norm is now AUTO
                                (computed from Product Norms), no manual entry needed.
                                To edit norms, use the Product Norms page. */}
                        </div>
                    </header>

                    <div className="norm-workflow-note">
                        <p>{normType === 'product'
                            ? 'Norm / shortage → exact vendor product. Category totals are not per-piece weight filters.'
                            : 'Vendor uploads do not include manufacturing type. Match product and slab in Product Norms.'}</p>
                        {grid && !isCovered() && <p>Missing snapshots show No data, not shortages.</p>}
                    </div>
                    {gridQ.backgroundError && <EntityEmptyState title="Could not refresh category norms" hint="The last loaded snapshot remains visible. Retry to confirm current stock."
                        action={<AppButton variant="secondary" onClick={load}>Retry</AppButton>} />}
                    {busy && !grid && <AsyncContentRegion busy ready={false} className="norms-grid-wrap" minHeight="var(--table-min)" />}

                    {!busy && !grid && (
                        <EntityEmptyState
                            title="Could not load the grid"
                            hint={loadErr || 'Check your connection, then try again.'}
                            action={(
                                <AppButton variant="secondary" size="sm" icon={<IconRotate size={12}/>} onClick={load}>
                                    Retry
                                </AppButton>
                            )}
                        />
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
                                                        <AppButton variant="ghost" size="sm" type="button"
                                                                className="cn-unhide-btn"
                                                                onClick={() => toggleHide(p)}
                                                                title="Unhide - show in matrix">
                                                            <IconEye size={12}/> Unhide
                                                        </AppButton>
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
                                                        <AppButton variant="ghost" size="sm" contentLayout="grid" type="button"
                                                                className="mobile-branch-group-head mobile-branch-toggle"
                                                                aria-expanded={bOpen}
                                                                onClick={() => toggleMobBranch(branch.id)}>
                                                            <div>
                                                                <span>Branch</span>
                                                                <strong>{branch.code} - {branch.name}</strong>
                                                            </div>
                                                            <span className="mobile-branch-chev" aria-hidden>
                                                                <IconExpand open={bOpen} />
                                                            </span>
                                                        </AppButton>
                                                        <div className="mobile-norm-total is-branch">
                                                            <span><em>Norm</em>{fmt(bNorm)}</span>
                                                            <span><em>Actual</em>{isCovered(branch.id) ? fmt(bAct) : 'No data'}</span>
                                                            <span className={isCovered(branch.id) ? diffClass(bDiff) : ''}><em>Diff</em>{isCovered(branch.id) ? diffFmt(bDiff) : 'No data'}</span>
                                                        </div>
                                                        {bOpen && (
                                                        <div className="mobile-norm-list">
                                                            {visibleProducts.map((p) => {
                                                                const autoNormV = getAutoNorm(p.id, branch.id);
                                                                const actV = getActual(p.id, branch.id);
                                                                const diffV = actV - autoNormV;
                                                                return (
                                                                    <article key={p.id} className="mobile-norm-card">
                                                                        <div className="mobile-norm-card-head">
                                                                            <div>
                                                                                <span className="mobile-norm-kicker">Product</span>
                                                                                <strong>{p.name}</strong>
                                                                            </div>
                                                                        </div>
                                                                        <div className="mobile-norm-decision">
                                                                            {renderCatNormCell({
                                                                                product: p, branch, autoNormV, actV, diffV,
                                                                                salesMetric: getSalesMetric(p.id, branch.id),
                                                                                divisor: productDivisor(p.id),
                                                                                onDrill: () => openMatrixDrill({ product: p, branch }),
                                                                            })}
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
                                        <th className="ng-slab-col">Product</th>
                                        {grid.branches.map((b) => (
                                            <th key={b.id} className="ng-branch">
                                                <span className="ng-branch-code">{b.code}</span>
                                                <span className="ng-branch-name">{b.name}</span>
                                            </th>
                                        ))}
                                        <th className="ng-total-col">Total</th>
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
                                                        <AppButton variant="ghost" size="sm" type="button"
                                                                className="cn-hide-btn"
                                                                onClick={() => toggleHide(p)}
                                                                title="Hide from matrix (kept in 'Show hidden' panel)">
                                                            <IconEyeOff size={11}/>
                                                        </AppButton>
                                                    )}
                                                </div>
                                            </td>
                                            {grid.branches.map((b) => {
                                                const autoNormV = getAutoNorm(p.id, b.id);
                                                const actV  = getActual(p.id, b.id);
                                                const diffV = actV - autoNormV;
                                                return (
                                                    <td key={b.id} className="ng-cell is-readonly">
                                                        {renderCatNormCell({
                                                            product: p, branch: b,
                                                            autoNormV,
                                                            actV,
                                                            diffV,
                                                            salesMetric: getSalesMetric(p.id, b.id),
                                                            divisor: productDivisor(p.id),
                                                            onDrill: () => openMatrixDrill({ product: p, branch: b }),
                                                            drillTitle: `${b.code} ${p.name} actual stock`,
                                                            autoNormTitle: autoNormV > 0
                                                                ? 'Auto norm = sum across slabs of (Product Norm pcs × avg weight). Computed from Product Norms page.'
                                                                : 'Auto = 0. Set Product Norms (slab × branch pcs) first to populate this.',
                                                        })}
                                                    </td>
                                                );
                                            })}
                                            <td className="ng-total ng-total-decision">
                                                {renderCatNormCell({
                                                    autoNormV: rN,
                                                    actV: rA,
                                                    diffV: rD,
                                                    /* Per-product row total — sum sales across branches.
                                                       We don't have a per-product aggregated metric, so
                                                       reconstruct from the totals helper. The weight
                                                       portion uses the existing sum; qty is approximated
                                                       from getSalesMetric.qty summed across branches. */
                                                    salesMetric: (() => {
                                                        let qty = 0, nw = 0, ct = 0;
                                                        for (const b of grid.branches) {
                                                            const m = getSalesMetric(p.id, b.id);
                                                            qty += Number(m.qty || 0);
                                                            nw  += Number(m.netWeight || 0);
                                                            ct  += Number(m.carat || 0);
                                                        }
                                                        return { qty, netWeight: nw, carat: ct };
                                                    })(),
                                                    divisor: productDivisor(p.id),
                                                    onDrill: null,
                                                    autoNormTitle: `Per-product total across visible branches.`,
                                                })}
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
                                            /* Per-branch totals — sum sales metric across visible products. */
                                            const branchSales = (() => {
                                                let qty = 0, nw = 0, ct = 0;
                                                for (const p of visibleProducts) {
                                                    const m = getSalesMetric(p.id, b.id);
                                                    qty += Number(m.qty || 0);
                                                    nw  += Number(m.netWeight || 0);
                                                    ct  += Number(m.carat || 0);
                                                }
                                                return { qty, netWeight: nw, carat: ct };
                                            })();
                                            return (
                                                <td key={b.id} className="ng-total ng-total-decision">
                                                    {renderCatNormCell({
                                                        branch: b,
                                                        autoNormV: n,
                                                        actV: a,
                                                        diffV: d,
                                                        salesMetric: branchSales,
                                                        /* Branch totals roll up across products; no single
                                                           divisor applies. Skip the TURN rows for clarity. */
                                                        divisor: 0,
                                                        onDrill: null,
                                                        autoNormTitle: `${b.code} ${b.name} — column total across visible products.`,
                                                    })}
                                                </td>
                                            );
                                        })}
                                        <td className="ng-grand ng-total-decision">
                                            {renderCatNormCell({
                                                autoNormV: totals.norm.grand,
                                                actV: totals.actual.grand,
                                                diffV: totals.actual.grand - totals.norm.grand,
                                                salesMetric: (() => {
                                                    let qty = 0, nw = 0, ct = 0;
                                                    for (const p of visibleProducts) {
                                                        for (const b of grid.branches) {
                                                            const m = getSalesMetric(p.id, b.id);
                                                            qty += Number(m.qty || 0);
                                                            nw  += Number(m.netWeight || 0);
                                                            ct  += Number(m.carat || 0);
                                                        }
                                                    }
                                                    return { qty, netWeight: nw, carat: ct };
                                                })(),
                                                divisor: 0,
                                                onDrill: null,
                                                autoNormTitle: `Grand total across all visible products and branches.`,
                                            })}
                                        </td>
                                    </tr>
                                </tbody>
                            </table>
                        </div>
                    )}
                </section>
            </div>

            <StockDrilldownModal
                open={!!drill}
                onClose={() => setDrill(null)}
                cat={STOCK_CAT_BY_MAIN[main]}
                date={asOfDate}
                unit={meta.unit}
                allowExport={allowExport}
                title={drill?.title}
                subtitle={drill?.subtitle}
                filters={drill?.filters || {}}
            />
        </div>
    );
};

export default StockCategoryNorms;
