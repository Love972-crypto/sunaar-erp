import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams, Navigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { useQuery } from '@tanstack/react-query';

import { orgApi } from '../../api/org.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { queryClient } from '../../api/queryClient.js';
import { SelectField, TextField } from '../../anvatrix/Fields.jsx';
import { StockDrilldownModal } from '../../components/stock/StockDrilldownModal.jsx';
import {
    IconRotate,
    IconExpand,
    IconLayers, IconBox, IconCircle,
} from '../../components/ui/Icons.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { PageHeader, Tools } from '../../anvatrix/Chrome.jsx';
import { Banner, EmptyState, SkeletonRows } from '../../anvatrix/Data.jsx';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { canEditNormStructure, canExportStock, filterAllowedBranches } from '../../utils/permissions.js';
import { IconEye, IconEyeOff } from '../../components/ui/Icons.jsx';
import { stockToday, stockCoverageText } from '../../utils/stockReporting.js';
import { normMfgActorKey as normActorKey } from './normMfgEditorModel.js';
import { normDecimal, normValueTitle, normValueLabel, normSourceLabel, normTurnValue, categoryNormTotals, decodeCategoryNormGrid, confirmNormVisibility, cellDifference, rowTurnTotals } from './categoryNormModel.js';
import { totalDifference } from './categoryNormCoverage.js';
import { prettyDate } from '../../utils/numberFormat.js';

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

const fmt = normValueLabel;
const diffClass = d => normDecimal(d) === null ? '' : Number(d) > 0 ? 'is-pos' : Number(d) < 0 ? 'is-neg' : 'is-zero';
const diffFmt = (d, dp = 3) => (Number(d) > 0 ? '+' : '') + fmt(d, dp);
const withUnit = (label, value, unit) => (normDecimal(value) === null ? 'Not available' : `${label} ${unit}`);
const ALL_BRANCHES = '__all__';
const maxToday = stockToday;
const MONITORING_NOTICE = 'These targets are for monitoring; ordering limits use Product PCS norms.';

export const StockCategoryNorms = () => {
    const { main } = useParams();
    if (!CAT_META[main]) return <Navigate to="/stock/cat-norms/gold-plain" replace />;
    const meta = CAT_META[main];

    const { user } = useAuth();
    /* Visibility is norm structure shared by every showroom: admin and inventory only. */
    const canEditStructure = canEditNormStructure(user);

    /* Drill modal state — opened by clicking actual pcs in a cell. */
    const [drill, setDrill] = useState(null);
    const allowExport = canExportStock(user);
    const openMatrixDrill = ({ product, branch }) => {
        if (!product || !branch || normDecimal(getActual(product.id, branch.id)) === null) return;
        const isMfg = normType === 'mfg_type';
        setDrill({
            title: `${branch.code} ${product.name} actual stock`,
            subtitle: `${product.name} | ${branch.code} - ${branch.name}`,
            filters: isMfg
                ? { mfgType: product.name, branchId: branch.id, branchCode: branch.code }
                : { product: product.name, branchId: branch.id, branchCode: branch.code },
        });
    };
    /* Per-branch expand state for mobile collapsible cards. */
    const [openMobBranch, setOpenMobBranch] = useState({});
    const toggleMobBranch = (id) =>
        setOpenMobBranch((s) => ({ ...s, [id]: !s[id] }));
    const [mobileBranchId, setMobileBranchId] = useState('');
    const [showHidden, setShowHidden] = useState(false);  // panel toggle
    // Tab: 'product' (default) | 'mfg_type' — switches rows in the matrix
    const [normType, setNormType] = useState('product');
    const [asOfDate, setAsOfDate] = useState(stockToday);
    const actor = normActorKey(user);
    const gridKey = useMemo(() => ['stock', 'cat-norms', actor, { main, asOfDate, normType }], [actor, main, asOfDate, normType]);
    const gridQ = useApiQuery(gridKey, async () => {
        const raw = await orgApi.catNormsGrid(main, asOfDate, normType);
        const g = decodeCategoryNormGrid(raw, { main, date: asOfDate, normType });
        return { ...g, branches: filterAllowedBranches(user, g.branches) };
    });
    const grid = gridQ.data, busy = gridQ.isFetching, loadErr = gridQ.error;
    const visibilityKey = useMemo(() => ['stock', 'norm-visibility', actor], [actor]);
    const { data: visibility } = useQuery({ queryKey: visibilityKey, enabled: false,
        queryFn: () => ({ pending: null, error: '' }), initialData: () => ({ pending: null, error: '' }), staleTime: Infinity, gcTime: Infinity });
    const mounted = useRef(true), visibleActor = useRef(actor);
    visibleActor.current = actor;
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const load = () => gridQ.refetch();
    useEffect(() => { setDrill(null); }, [actor, main, normType, asOfDate]);
    const getActual = (productId, branchId) => grid?.actuals?.[productId]?.[branchId] ?? null;
    const getAutoNorm = (productId, branchId) => grid?.autoNorms?.[productId]?.[branchId] ?? null;
    const getActualState = (productId, branchId) => grid?.actualStates?.[productId]?.[branchId];
    /* Never at a warehouse: its stock is not a surplus against a selling norm. */
    const getDifference = (productId, branchId) => cellDifference(grid, productId, branchId);
    const isDiamond = meta.unit === 'ct';
    const getSalesMetric = (productId, branchId) => grid?.sales?.[productId]?.[branchId] ?? null;
    const productById = useMemo(() => Object.fromEntries((grid?.products || []).map(p => [p.id, p])), [grid]);
    const productDivisor = productId => Number(productById[productId]?.stock_turn_divisor) > 0 ? Number(productById[productId].stock_turn_divisor) : null;
    const getSalesValue = (productId, branchId) => {
        const metric = getSalesMetric(productId, branchId);
        return normTurnValue(isDiamond ? metric?.carat : metric?.netWeight, productDivisor(productId));
    };
    const canHideProduct = product => canEditStructure && product.configured === true && grid?.meta?.configuration?.canHide === true;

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
        sourceState,
        /* A row TOTAL passes the sum of its cells' turn figures (rowTurnTotals);
           a cell works its own out from its sales. */
        turnTotal = null,
    }) => {
        const unit       = meta.unit;
        const isDiamondCt = isDiamond;
        const wtLabel     = isDiamondCt ? 'Carat' : 'Weight';
        const saleQty = salesMetric?.qty ?? null;
        const saleWt = (isDiamondCt ? salesMetric?.carat : salesMetric?.netWeight) ?? null;
        const d = Number(divisor) > 0 ? Number(divisor) : null;
        const turnQty = turnTotal ? turnTotal.qty : normTurnValue(saleQty, d, true);
        const turnWt = turnTotal ? turnTotal.weight : normTurnValue(saleWt, d);
        const salesZero = normDecimal(saleQty) !== null && normDecimal(saleWt) !== null && Number(saleQty) === 0 && Number(saleWt) === 0;
        return (
            <div className="ng-stack ng-stack-2col is-viewing">
                {/* LEFT — Stock side */}
                <div className="ng-col ng-col-stock">
                    <div className="ng-row">
                        <span className="ng-row-label">AUTO NORM</span>
                        <span className={`ng-row-value ${normDecimal(autoNormV) === null ? 'cn-unavailable-metric' : 'ng-stack-norm-ro'}`}
                              data-unknown={normDecimal(autoNormV) === null || undefined}
                              title={`${normValueTitle(autoNormV, unit)}. ${autoNormTitle || 'Auto norm = sum of slab piece targets × stored average weights. Missing targets are not set.'}`}>
                            {withUnit(fmt(autoNormV, 3), autoNormV, unit)}
                        </span>
                    </div>
                    <div className="ng-row">
                        <span className="ng-row-label">ACTUAL {wtLabel.toUpperCase()}</span>
                        {onDrill && normDecimal(actV) !== null ? (
                            <Button variant="ghost" type="button"
                                    className="ng-row-value ng-stack-act stock-metric-link"
                                    title={`${drillTitle || 'Open tag-level actual stock'}: ${normValueTitle(actV, unit)}`}
                                    onClick={onDrill}>
                                {withUnit(fmt(actV, 3), actV, unit)}
                            </Button>
                        ) : (
                            <span className={`ng-row-value ${normDecimal(actV) === null ? 'cn-unavailable-metric' : 'ng-stack-act'}`}
                                  data-unknown={normDecimal(actV) === null || undefined}
                                  title={normValueTitle(actV, unit)}>
                                {withUnit(fmt(actV, 3), actV, unit)}
                            </span>
                        )}
                    </div>
                    <div className="ng-row ng-row-diff-last">
                        <span className="ng-row-label">DIFFERENCE</span>
                        <span className={`ng-row-value ng-stack-diff ${diffClass(diffV)}`}
                              data-unknown={normDecimal(diffV) === null || undefined}
                              title={`${normValueTitle(diffV, unit)}. Difference requires a complete stock source and configured auto norm.`}>
                            {withUnit(diffFmt(diffV, 3), diffV, unit)}
                        </span>
                    </div>
                    {sourceState && <small className="cn-source-cell">{normSourceLabel(sourceState)}</small>}
                </div>

                {/* RIGHT — Sales side (FY) */}
                <div className={`ng-col ng-col-sales ${salesZero ? 'is-zero' : ''}`}>
                    <div className="ng-row">
                        <span className="ng-row-label">ACTUAL SALE ({baseFyLabel})</span>
                        <span className="ng-row-value ng-sale-pcs" data-unknown={normDecimal(saleQty) === null || undefined} title={normValueTitle(saleQty, 'pcs')}>{withUnit(fmt(saleQty, 0), saleQty, 'pcs')}</span>
                    </div>
                    <div className="ng-row">
                        <span className="ng-row-label">ACTUAL {wtLabel.toUpperCase()}</span>
                        <span className="ng-row-value ng-sale-wt" data-unknown={normDecimal(saleWt) === null || undefined} title={normValueTitle(saleWt, unit)}>{withUnit(fmt(saleWt, 3), saleWt, unit)}</span>
                    </div>
                    {d > 0 && (
                        <>
                            <div className="ng-row">
                                <span className="ng-row-label">TURN SALES ≈ (÷ {d})</span>
                                <span className="ng-row-value ng-turn-pcs"
                                      data-unknown={normDecimal(turnQty) === null || undefined}
                                      title={turnTotal ? `Sum of the TURN SALES of this row, each showroom rounded up. Sale pieces: ${normValueTitle(saleQty, 'pcs')}` : `Approximate: signed sale pieces ÷ ${d}, rounded up. Source: ${normValueTitle(saleQty, 'pcs')}`}>
                                    {withUnit(fmt(turnQty, 0), turnQty, 'pcs')}
                                </span>
                            </div>
                            <div className="ng-row">
                                <span className="ng-row-label">TURN {wtLabel.toUpperCase()} ≈ (÷ {d})</span>
                                <span className="ng-row-value ng-turn-wt"
                                      data-unknown={normDecimal(turnWt) === null || undefined}
                                      title={turnTotal ? `Sum of the TURN ${wtLabel.toUpperCase()} of this row. Sale ${wtLabel.toLowerCase()}: ${normValueTitle(saleWt, unit)}` : `Approximate: signed sale ${wtLabel.toLowerCase()} ÷ ${d}. Source: ${normValueTitle(saleWt, unit)}`}>
                                    {withUnit(fmt(turnWt, 3), turnWt, unit)}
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

    const totals = useMemo(() => categoryNormTotals(grid, visibleProducts), [grid, visibleProducts]);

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

    /* Hiding changes the matrix and its totals for every showroom, so it is a
       recorded norm change: the reason drawer comes first, then the save. */
    const [visibilityDraft, setVisibilityDraft] = useState(null);
    const requestVisibility = product => {
        if (!canHideProduct(product) || queryClient.getQueryData(visibilityKey)?.pending) return;
        setVisibilityDraft({ product, reason: '', error: '' });
    };
    const confirmVisibility = event => {
        event?.preventDefault?.();
        if (!visibilityDraft) return;
        const reason = visibilityDraft.reason.trim();
        if (reason.length < 3 || reason.length > 1000) {
            setVisibilityDraft(current => current && ({ ...current,
                error: reason.length > 1000 ? 'Keep the reason within 1,000 characters.' : 'Enter a reason of at least 3 characters.' }));
            return;
        }
        const { product } = visibilityDraft;
        setVisibilityDraft(null);
        toggleHide(product, reason);
    };
    const toggleHide = async (product, reason) => {
        const cache = queryClient.getQueryCache();
        const owner = cache.find({ queryKey: visibilityKey, exact: true });
        const gridOwner = cache.find({ queryKey: gridKey, exact: true });
        if (!canHideProduct(product) || !owner || queryClient.getQueryData(visibilityKey)?.pending) return;
        const current = () => cache.find({ queryKey: visibilityKey, exact: true }) === owner;
        const update = patch => { if (current()) queryClient.setQueryData(visibilityKey, state => ({ ...state, ...patch })); };
        update({ pending: product.id, error: '' });
        try {
            const raw = await orgApi.normsUpdateProduct(product.id, { is_hidden: !product.is_hidden, reason });
            if (!current()) return;
            const hidden = confirmNormVisibility(raw, product, main);
            if (cache.find({ queryKey: gridKey, exact: true }) === gridOwner) queryClient.setQueryData(gridKey, g => g ? ({ ...g,
                products: g.products.map(p => String(p.id) === String(product.id) ? { ...p, is_hidden: hidden } : p) }) : g);
            queryClient.invalidateQueries({ queryKey: ['stock', 'cat-norms', actor] });
            if (mounted.current && visibleActor.current === actor) toast.success(hidden ? `${product.name} hidden.` : `${product.name} unhidden.`);
        } catch (error) {
            update({ error: getApiErrorMessage(error, 'The visibility change was not confirmed. Reload to check the saved result.') });
        } finally { update({ pending: null }); }
    };

    return (
        <div className="page stx stock-norms-page stock-matrix-page stock-overview-page stock-category-norms">
            <PageHeader
                title={`${meta.label} Category Norms`}
                subtitle={`${meta.desc} Unit: ${meta.unitLong}.`}
            />
            <div className="norms-layout rise d2">
                <section className="norms-main stock-matrix-main is-full">
                    <header className="norms-main-head">
                        <div>
                            <h3>{meta.label} Category Matrix</h3>
                            <p>
                                {grid ? (
                                    <>
                                        {grid.products.length} {normType === 'mfg_type' ? 'MFG types' : 'products'}
                                        {' '}· {grid.branches.length} branches · unit <b>{meta.unit}</b>
                                        {grid.meta?.snapshotDate &&
                                            <> · actuals as of {prettyDate(grid.meta.snapshotDate)}</>}
                                    </>
                                ) : 'Not available'}
                            </p>
                            <p>{MONITORING_NOTICE}</p>
                        </div>
                    </header>
                    <Tools
                        ariaLabel="Category norm tools"
                        leading={(
                            <div className="norm-type-tabs">
                                <Button variant="ghost" type="button"
                                        className={`norm-type-tab ${normType === 'product' ? 'is-active' : ''}`}
                                        onClick={() => setNormType('product')}>
                                    Product Norms
                                </Button>
                                <Button variant="ghost" type="button"
                                        className={`norm-type-tab ${normType === 'mfg_type' ? 'is-active' : ''}`}
                                        onClick={() => setNormType('mfg_type')}>
                                    MFG Type Norms
                                </Button>
                            </div>
                        )}
                        filters={[{
                            type: 'date',
                            key: 'asOf',
                            label: 'Actuals as of',
                            ariaLabel: 'Actuals as of',
                            value: asOfDate,
                            max: maxToday(),
                            onChange: (value) => setAsOfDate(value || maxToday()),
                        }]}
                        actions={(
                            <>
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    className="norm-icon-action"
                                    icon={showHidden ? <IconEyeOff size={12}/> : <IconEye size={12}/>}
                                    onClick={() => setShowHidden((s) => !s)}
                                    aria-label={showHidden ? 'Hide hidden products panel' : `Show hidden products (${hiddenProducts.length})`}
                                    title={showHidden ? 'Hide hidden products panel' : `Hidden (${hiddenProducts.length})`}
                                >
                                    {!!hiddenProducts.length && <span className="norm-action-badge">{hiddenProducts.length}</span>}
                                </Button>
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    className="norm-icon-action"
                                    icon={<IconRotate size={12}/>}
                                    onClick={load}
                                    loading={busy}
                                    aria-label="Reload norms"
                                    title="Reload"
                                />
                            </>
                        )}
                    />

                    {grid && <p>{stockCoverageText(grid.coverage)}</p>}
                    {/* The owner's own notice (their committed design) - restored 24-Sep-2026 after a
                       repair pass removed it along with the disclosure lines that pass had added. */}
                    {grid && <p>{baseFyLabel} sales are observed records; full-year completeness is unverified. Returns keep their sign. Turn values are approximate.</p>}
                    {grid?.meta?.warnings?.map(message => <p key={message}>{message}</p>)}
                    {grid && gridQ.refreshError && <Banner tone="danger" title="Refresh failed" body={`The previous matrix remains visible. ${gridQ.refreshError}`} />}
                    {visibility.pending && <Banner title="Saving product visibility" body="The matrix will update when the change is confirmed." />}
                    {visibility.error && <Banner tone="danger" title="Visibility was not saved" body={visibility.error} />}
                    <div className="cn-matrix-region">
                    {busy && !grid && <SkeletonRows count={8} />}
                    {loadErr && !grid && <Banner tone="danger" title="Could not load the grid" body={loadErr}
                        action={<Button variant="secondary" onClick={load}>Retry</Button>} />}
                    {grid && (!grid.products.length || !grid.branches.length) && <EmptyState
                        title={!grid.branches.length ? 'No authorized showrooms' : 'No configured or observed rows'}
                        body={!grid.branches.length ? 'The active showroom roster has no entries in your account scope.' : 'Configure product norms to add targets. Missing source records do not prove zero stock.'} />}

                    {grid && grid.products.length > 0 && grid.branches.length > 0 && (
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
                                                    {canHideProduct(p) && (
                                                        <Button variant="ghost" type="button"
                                                                className="cn-unhide-btn" disabled={!!visibility.pending} aria-label={`Unhide ${p.name}`}
                                                                onClick={() => requestVisibility(p)}
                                                                title="Unhide - show in matrix">
                                                            <IconEye size={12}/> Unhide
                                                        </Button>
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
                                            <SelectField
                                                label="Showroom"
                                                ariaLabel="Showroom"
                                                value={mobileBranchId || ALL_BRANCHES}
                                                onChange={(v) => setMobileBranchId(v || ALL_BRANCHES)}
                                                options={mobileBranchOptions}
                                                placeholder="Search showroom..."
                                            />
                                        </div>
                                        <div className="mobile-branch-groups">
                                            {mobileBranches.map((branch) => {
                                                const bNorm = totals.byBranch[branch.id]?.norm ?? null;
                                                const bAct = totals.byBranch[branch.id]?.actual ?? null;
                                                const bDiff = totalDifference(totals.byBranch[branch.id]);
                                                const bOpen = !!openMobBranch[branch.id];
                                                return (
                                                    <section key={branch.id} className={`mobile-branch-group ${bOpen ? 'is-open' : ''}`}>
                                                        <Button variant="ghost" type="button"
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
                                                        </Button>
                                                        <div className="mobile-norm-total is-branch">
                                                            <span title={normValueTitle(bNorm, meta.unit)}><em>Norm</em>{fmt(bNorm)}</span>
                                                            <span title={normValueTitle(bAct, meta.unit)}><em>Actual</em>{fmt(bAct)}</span>
                                                            <span className={diffClass(bDiff)} title={normValueTitle(bDiff, meta.unit)}><em>Diff</em>{diffFmt(bDiff)}</span>
                                                        </div>
                                                        {bOpen && (
                                                        <div className="mobile-norm-list">
                                                            {visibleProducts.map((p) => {
                                                                const autoNormV = getAutoNorm(p.id, branch.id);
                                                                const actV = getActual(p.id, branch.id);
                                                                const diffV = getDifference(p.id, branch.id);
                                                                return (
                                                                    <article key={p.id} className="mobile-norm-card">
                                                                        <div className="mobile-norm-card-head">
                                                                            <div>
                                                                                <span className="mobile-norm-kicker">{normType === 'mfg_type' ? 'MFG type' : 'Product'}</span>
                                                                                <strong>{p.name}</strong>{!p.configured && <small className="cn-source-cell">Unconfigured</small>}
                                                                            </div>
                                                                            {canHideProduct(p) && <Button variant="ghost" icon={<IconEyeOff size={12}/>} disabled={!!visibility.pending}
                                                                                aria-label={`Hide ${p.name}`} onClick={() => requestVisibility(p)} />}
                                                                        </div>
                                                                        <div className="mobile-norm-metrics">
                                                                            <span title={normValueTitle(autoNormV, meta.unit)}><em>Auto Norm</em>{withUnit(fmt(autoNormV, 3), autoNormV, meta.unit)}</span>
                                                                            <Button variant="ghost" type="button"
                                                                                    className="mobile-norm-act-btn" disabled={normDecimal(actV) === null} title={normValueTitle(actV, meta.unit)}
                                                                                    onClick={() => openMatrixDrill({ product: p, branch })}>
                                                                                <em>Actual</em>{fmt(actV)}
                                                                            </Button>
                                                                            <span className={diffClass(diffV)} title={normValueTitle(diffV, meta.unit)}><em>Diff</em>{diffFmt(diffV)}</span>
                                                                        </div>
                                                                        <small className="cn-source-cell">{normSourceLabel(getActualState(p.id, branch.id)?.state)}</small>
                                                                        <div className={`mobile-norm-sales ng-stack-sales ${normDecimal(getSalesValue(p.id, branch.id)) === null ? 'is-unknown' : Number(getSalesValue(p.id, branch.id)) === 0 ? 'is-zero' : ''}`}
                                                                             title={`${productDivisor(p.id) > 0 ? 'Approximate turn from ' : 'Observed sales: '}${normValueTitle(isDiamond ? getSalesMetric(p.id, branch.id)?.carat : getSalesMetric(p.id, branch.id)?.netWeight, meta.unit)}. FY source unverified.`}>
                                                                            <span className="ng-sales-label">{salesWinLabel(p.id)}{productDivisor(p.id) > 0 ? ' ≈' : ''}</span>
                                                                            <span className="ng-sales-wt">{withUnit(fmt(getSalesValue(p.id, branch.id), 3), getSalesValue(p.id, branch.id), meta.unit)}</span>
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
                                        <th className="ng-slab-col">{normType === 'mfg_type' ? 'MFG type' : 'Product'}</th>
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
                                        const rN = totals.byProduct[p.id]?.norm ?? null;
                                        const rA = totals.byProduct[p.id]?.actual ?? null;
                                        const rD = totalDifference(totals.byProduct[p.id]);
                                        return (
                                        <tr key={p.id}>
                                            <td className="ng-slab">
                                                <div className="cn-prod-row">
                                                    <span className="ng-slab-range">
                                                        {p.name}{!p.configured && <small className="cn-source-cell">Unconfigured</small>}
                                                    </span>
                                                    {canHideProduct(p) && (
                                                        <Button variant="ghost" type="button"
                                                                className="cn-hide-btn" disabled={!!visibility.pending} aria-label={`Hide ${p.name}`}
                                                                onClick={() => requestVisibility(p)}
                                                                title="Hide from matrix (kept in 'Show hidden' panel)">
                                                            <IconEyeOff size={11}/>
                                                        </Button>
                                                    )}
                                                </div>
                                            </td>
                                            {grid.branches.map((b) => {
                                                const autoNormV = getAutoNorm(p.id, b.id);
                                                const actV  = getActual(p.id, b.id);
                                                const diffV = getDifference(p.id, b.id);
                                                return (
                                                    <td key={b.id} className="ng-cell is-readonly">
                                                        {renderCatNormCell({
                                                            autoNormV,
                                                            actV,
                                                            diffV,
                                                            salesMetric: getSalesMetric(p.id, b.id),
                                                            divisor: productDivisor(p.id),
                                                            sourceState: getActualState(p.id, b.id)?.state,
                                                            onDrill: () => openMatrixDrill({ product: p, branch: b }),
                                                            drillTitle: `${b.code} ${p.name} actual stock`,
                                                            autoNormTitle: normDecimal(autoNormV) === null ? 'Not set: store piece targets with average weights on Product Norms. A set pcs without avg stays not set.' : 'Computed as sum of slab piece targets × stored average weights for every slab that has both.',
                                                        })}
                                                    </td>
                                                );
                                            })}
                                            <td className="ng-total ng-total-decision">
                                                {renderCatNormCell({
                                                    autoNormV: rN,
                                                    actV: rA,
                                                    diffV: rD,
                                                    salesMetric: totals.byProduct[p.id]?.sales,
                                                    divisor: productDivisor(p.id),
                                                    turnTotal: rowTurnTotals(grid, p, isDiamond ? 'carat' : 'netWeight'),
                                                    onDrill: null,
                                                    autoNormTitle: `Total of the showrooms where this ${normType === 'mfg_type' ? 'MFG type' : 'product'} shows a difference; difference = actual − norm. With none, the sums of its selling, trading showrooms (never the warehouse) and no difference.`,
                                                })}
                                            </td>
                                        </tr>
                                        );
                                    })}
                                    <tr className="ng-totals-row">
                                        <td className="ng-slab"><strong>TOTAL</strong></td>
                                        {grid.branches.map((b) => {
                                            const n = totals.byBranch[b.id]?.norm ?? null;
                                            const a = totals.byBranch[b.id]?.actual ?? null;
                                            const d = totalDifference(totals.byBranch[b.id]);
                                            const branchSales = totals.byBranch[b.id]?.sales;
                                            return (
                                                <td key={b.id} className="ng-total ng-total-decision">
                                                    {renderCatNormCell({
                                                        autoNormV: n,
                                                        actV: a,
                                                        diffV: d,
                                                        salesMetric: branchSales,
                                                        /* Branch totals roll up across products; no single
                                                           divisor applies. Skip the TURN rows for clarity. */
                                                        divisor: 0,
                                                        onDrill: null,
                                                        autoNormTitle: `${b.code} ${b.name}: total of the rows that show a difference; difference = actual − norm. With none (a warehouse, a showroom not trading or not complete), the sums of the column and no difference.`,
                                                    })}
                                                </td>
                                            );
                                        })}
                                        <td className="ng-grand ng-total-decision">
                                            {renderCatNormCell({
                                                autoNormV: totals.grand.norm,
                                                actV: totals.grand.actual,
                                                diffV: totalDifference(totals.grand),
                                                salesMetric: totals.grand.sales,
                                                divisor: 0,
                                                onDrill: null,
                                                autoNormTitle: `Grand total of every cell that shows a difference; difference = actual − norm. With none (no showroom complete yet), the sums of the selling, trading showrooms and no difference.`,
                                            })}
                                        </td>
                                    </tr>
                                </tbody>
                            </table>
                        </div>
                    )}
                    </div>
                </section>
            </div>

            <FormDrawer open={Boolean(visibilityDraft)} onClose={() => setVisibilityDraft(null)}
                title={visibilityDraft?.product?.is_hidden ? 'Unhide product' : 'Hide product'}
                sub="This changes the category matrix and its totals for every showroom. Your reason is recorded with your name in the norm change history."
                footer={<><Button variant="ghost" onClick={() => setVisibilityDraft(null)}>Cancel</Button>
                    <Button variant="primary" onClick={confirmVisibility}>{visibilityDraft?.product?.is_hidden ? 'Unhide with reason' : 'Hide with reason'}</Button></>}>
                <form noValidate onSubmit={confirmVisibility} className="drawer-form">
                    <p>{visibilityDraft?.product?.is_hidden
                        ? `${visibilityDraft?.product?.name || 'This product'} returns to the matrix and its totals.`
                        : `${visibilityDraft?.product?.name || 'This product'} leaves the matrix and its totals. It stays in the hidden products panel.`}</p>
                    <TextField label="Reason for this change" required multiline rows={3} value={visibilityDraft?.reason || ''}
                        error={visibilityDraft?.error} help="3 to 1,000 characters."
                        onChange={value => setVisibilityDraft(current => current && ({ ...current, reason: value, error: '' }))} />
                </form>
            </FormDrawer>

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
