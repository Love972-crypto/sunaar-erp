import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useSearchParams, Navigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { orgApi } from '../../api/org.js';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { SearchableSelect } from '../../components/ui/SearchableSelect.jsx';
import { AppDatePicker } from '../../components/shared/AppDatePicker.jsx';
import { StockDrilldownModal } from '../../components/stock/StockDrilldownModal.jsx';
import {
    IconPlus, IconEdit, IconTrash, IconCheck, IconX,
    IconLayers, IconRotate, IconBox, IconCircle,
    IconExpand, IconInfo,
} from '../../components/ui/Icons.jsx';
import { AppButton, AppPagination, EntityEmptyState } from '../../components/shared/index.js';
import { AsyncContentRegion } from '../../components/ui/AsyncContentRegion.jsx';
import { buildNormCatalogUrl, normHasCoverage } from '../../utils/stockNormProcurement.js';
import { useClientPager } from '../../components/shared/useClientPager.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useInitialPageLoad } from '../../context/PageLoadingContext.jsx';
import { canEditNorms, canExportStock, filterAllowedBranches, canApproveVendorOrders, isShowroomOrderRole } from '../../utils/permissions.js';
import { prettyDate } from '../../utils/numberFormat.js';
import '../../styles/stock-pages.css';
import '../../styles/norm-procurement.css';
import { AppInput } from '../../components/shared/AppInput.jsx';
import { AppTextarea } from '../../components/shared/AppTextarea.jsx';

/* Per-main-category metadata: heading, blurb, icon, weight unit.
   Diamond is bucketed by CARAT (ct), everything else by GRAMS (g). */
const CAT_META = {
    'gold-plain': {
        label: 'Gold Plain',
        desc:  'Per-product piece-count targets for plain gold ornaments.',
        icon:  IconCircle,
        unit:  'g',
        unitLong: 'grams',
    },
    'diamond-jewellery': {
        label: 'Diamond',
        desc:  'Per-product targets for diamond-set jewellery (by carat).',
        icon:  IconLayers,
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
        icon:  IconBox,
        unit:  'g',
        unitLong: 'grams',
    },
};

const fmtN = (n) => Number(n || 0).toLocaleString('en-IN');
const fmtD = (n, digits = 2) =>
    Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: digits });
const ALL_BRANCHES = '__all__';
const maxToday = () => new Date().toISOString().slice(0, 10);
const STOCK_CAT_BY_MAIN = {
    'gold-plain': 'gold-plain',
    'diamond-jewellery': 'diamond',
    pjws: 'pjws',
    others: 'other',
};

export const StockNorms = () => {
    const { main } = useParams();
    const [searchParams] = useSearchParams();
    if (!CAT_META[main]) return <Navigate to="/stock/norms/gold-plain" replace />;
    const meta = CAT_META[main];

    const { user } = useAuth();
    const canEdit  = canEditNorms(user);
    const allowExport = canExportStock(user);
    const canOrder = canApproveVendorOrders(user) || isShowroomOrderRole(user);

    usePageHeaderSet({
        label: 'Stock',
        title: `${meta.label} Product Norms`,
        tag: meta.desc,
    });

    // Sidebar always shows PRODUCTS (top-level). MFG types are managed
    // inside each product via a tab inside the right-pane header.
    const normType = 'product';
    const typeLabel = 'Product';

    // Per-product tab: 'product' (default slab × branch matrix) | 'mfg_type'
    const [productTab, setProductTab] = useState(() => searchParams.get('tab') === 'mfg_type' ? 'mfg_type' : 'product');

    // ─── MFG-Type tab state ────────────────────────────────────────────
    const [mfgGridState, setMfgGrid] = useState(null);
    const [busyMfgGrid, setBusyMfgGrid] = useState(false);
    const [mfgActiveId, setMfgActiveId] = useState(null);
    const [mfgDirty, setMfgDirty] = useState({}); // key "mfgId-slabId-branchId"
    const [mfgSaving, setMfgSaving] = useState(false);

    const [mfgDrawer, setMfgDrawer] = useState({ open: false });
    const [mfgForm, setMfgForm] = useState({ selected: [], manual: '' });
    const [mfgSuggestions, setMfgSuggestions] = useState([]);
    const [mfgSuggCol, setMfgSuggCol] = useState(null);
    const [busyMfgSugg, setBusyMfgSugg] = useState(false);

    const [products, setProducts] = useState([]);
    const [busyList, setBusyList] = useState(false);
    const [activeId, setActiveId] = useState(null);
    /* Free-text filter for the desktop Products sidebar (mobile uses the
       SearchableSelect picker instead, so this is hidden under 980px). */
    const productPager = useClientPager(products, { searchKeys: ['name'] });
    const productSearch = productPager.q;
    const setProductSearch = productPager.setQ;

    const [gridState, setGrid]       = useState(null);
    const [busyGrid, setBusyGrid] = useState(false);
    const [listError, setListError] = useState('');
    const [gridError, setGridError] = useState('');
    const [mfgError, setMfgError] = useState('');
    const listRequest = useRef(0);
    const gridRequest = useRef(0);
    const mfgRequest = useRef(0);
    const routeRef = useRef(main);
    routeRef.current = main;
    const [dirty, setDirty]     = useState({});
    const [saving, setSaving]   = useState(false);
    const [drill, setDrill]     = useState(null);
    /* Edit-lock: norm cells stay read-only until user clicks Edit. */
    const [productEditing, setProductEditing] = useState(false);
    const [mfgEditing, setMfgEditing] = useState(false);
    const editingProduct = canEdit && productEditing;
    const editingMfg     = canEdit && mfgEditing;
    const [mobileBranchId, setMobileBranchId] = useState('');
    /* Per-branch expand state for mobile collapsible cards. */
    const [openMobBranch, setOpenMobBranch] = useState({});
    const toggleMobBranch = (id) =>
        setOpenMobBranch((s) => ({ ...s, [id]: !s[id] }));
    /* Per-MFG-type expand state inside an open branch on mobile. Keyed
       by `${branchId}-${mfgId}` so each branch tracks its own open MFG
       independently. */
    const [openMobMfg, setOpenMobMfg] = useState({});
    const toggleMobMfg = (key) =>
        setOpenMobMfg((s) => ({ ...s, [key]: !s[key] }));
    /* Per-branch expand state for the "VS Product Norm" reconciliation
       block on mobile (keyed by branch id). */
    const [openMobChecks, setOpenMobChecks] = useState({});
    const toggleMobChecks = (id) =>
        setOpenMobChecks((s) => ({ ...s, [id]: !s[id] }));
    // Default = TODAY (local timezone, not UTC). YYYY-MM-DD.
    const [asOfDate, setAsOfDate] = useState(() => {
        const restored = searchParams.get('date');
        if (/^\d{4}-\d{2}-\d{2}$/.test(restored || '')) return restored;
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    });
    const gridContext = `${main}|${activeId}|${asOfDate}`;
    const contextRef = useRef(gridContext);
    contextRef.current = gridContext;
    const grid = gridState?._requestKey === gridContext ? gridState : null;
    const mfgGrid = mfgGridState?._requestKey === gridContext ? mfgGridState : null;
    // The first list begins in an effect and its selected grid begins later.
    // Keep that initial chain registered even between the two requests; after
    // it settles, the shared route tracker ignores subsequent local refreshes.
    useInitialPageLoad(
        listRequest.current === 0 || busyList || Boolean(activeId && (
            productTab === 'mfg_type' ? !mfgGrid && !mfgError : !grid && !gridError
        )),
        'region',
    );

    const [productDrawer, setProductDrawer] = useState({ open: false, editing: null });
    const [productForm, setProductForm]     = useState({ name: '', selected: [], manual: '' });
    const [productErr, setProductErr]       = useState({});
    const [suggestions, setSuggestions]     = useState([]);
    const [suggCol, setSuggCol]             = useState(null);
    const [busySugg, setBusySugg]           = useState(false);

    const [slabDrawer, setSlabDrawer] = useState({ open: false, editing: null });
    const [slabForm, setSlabForm]     = useState({ min_weight: '', max_weight: '', avg_weight: '' });
    const [slabRows, setSlabRows]     = useState([{ min_weight: '', max_weight: '', avg_weight: '' }]);
    const [slabErr, setSlabErr]       = useState({});
    const [slabRowsErr, setSlabRowsErr] = useState([]);
    const [savingSlabs, setSavingSlabs] = useState(false);

    const [confirmDel, setConfirmDel] = useState({ open: false, kind: '', row: null });
    const [delBusy, setDelBusy]       = useState(false);

    /* Stock-turn divisor draft (sync'd with grid.product.stock_turn_divisor).
       Saved to backend on blur/Enter. Empty string = clear divisor. */
    const [divisorDraft, setDivisorDraft] = useState('');
    const [divisorSaving, setDivisorSaving] = useState(false);

    // ─── Reset everything when route or norm-type changes ────────────
    useEffect(() => {
        setProducts([]);
        setActiveId(null);
        setGrid(null);
        setDirty({});
    }, [main, normType]);

    // ─── Load products for THIS main category + norm type ─────────────
    const loadProducts = async (selectId) => {
        const request = ++listRequest.current;
        setBusyList(true);
        setListError('');
        try {
            const list = await orgApi.normsListProducts(main, normType);
            if (request !== listRequest.current || routeRef.current !== main) return;
            setProducts(list);
            if (list.length) {
                const id = selectId ?? activeId ?? (Number(searchParams.get('product')) || list[0].id);
                const selectedIndex = list.findIndex((p) => p.id === id);
                if (selectedIndex >= 0) {
                    setActiveId(id);
                    productPager.setPage(Math.floor(selectedIndex / productPager.pageSize) + 1);
                } else {
                    setActiveId(list[0].id);
                    productPager.setPage(1);
                }
            } else {
                setActiveId(null);
                setGrid(null);
            }
        } catch (err) {
            if (request === listRequest.current && routeRef.current === main) {
                setListError(getApiErrorMessage(err, 'Could not load products.'));
            }
        } finally { if (request === listRequest.current && routeRef.current === main) setBusyList(false); }
    };
    useEffect(() => { loadProducts(); /* eslint-disable-line */ }, [main, normType]);

    // ─── Load grid for active product ────────────────────────────────
    const loadGrid = async () => {
        if (!activeId) { setGrid(null); return; }
        const request = ++gridRequest.current;
        const requestKey = gridContext;
        setBusyGrid(true);
        setGridError('');
        setDirty({});
        try {
            const g = await orgApi.normsGrid(activeId, asOfDate);
            if (request !== gridRequest.current || contextRef.current !== requestKey) return;
            // Apply branch-level access control: non-admin users only see
            // branches in their branch_ids list.
            g.branches = filterAllowedBranches(user, g.branches);
            setGrid({ ...g, _requestKey: requestKey });
        } catch (err) {
            if (request === gridRequest.current && contextRef.current === requestKey) {
                setGridError(getApiErrorMessage(err, 'Could not load grid.'));
            }
        } finally { if (request === gridRequest.current && contextRef.current === requestKey) setBusyGrid(false); }
    };
    useEffect(() => { loadGrid(); /* eslint-disable-line */ }, [activeId, asOfDate]);

    /* Reset edit-lock when switching tab / product / main category — never
       carry an open editor across contexts. */
    useEffect(() => {
        setProductEditing(false);
        setMfgEditing(false);
        setDirty({});
        setMfgDirty({});
    }, [main, activeId, productTab]);

    /* Sync the divisor input draft whenever the grid (and its product)
       reloads. Empty string = no divisor set. */
    useEffect(() => {
        const v = grid?.product?.stock_turn_divisor;
        setDivisorDraft(v == null ? '' : String(v));
    }, [grid?.product?.id, grid?.product?.stock_turn_divisor]);

    const saveStockDivisor = async () => {
        if (!grid?.product?.id) return;
        /* Compare numeric draft against current value so we don't fire
           pointless PUTs on every blur. */
        const current = grid.product.stock_turn_divisor;
        const draftN  = divisorDraft === '' ? null : Math.max(0, Math.floor(Number(divisorDraft) || 0));
        const normCurrent = current == null ? null : Number(current);
        const normDraft   = draftN === 0 ? null : draftN;
        if (normCurrent === normDraft) return;
        setDivisorSaving(true);
        try {
            await orgApi.normsUpdateProduct(grid.product.id, { stock_turn_divisor: normDraft });
            await loadGrid();
            await loadProducts(activeId);
            toast.success(normDraft ? `Stock turn set to ${normDraft}.` : 'Stock turn cleared.');
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not save stock turn.'));
            /* Revert draft on failure */
            setDivisorDraft(normCurrent == null ? '' : String(normCurrent));
        } finally { setDivisorSaving(false); }
    };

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

    /* Does this showroom have a stock snapshot at all for the selected
       date? If not, its "actual" is UNKNOWN — not zero. Rendering the
       difference anyway invents a shortage the size of the whole norm
       (N18 showed -4,421 pcs on 16-18 Aug 2026 with no measurement behind
       it), and suggestNorm then recommends halving a new showroom's stock.
       Missing coverage data at all (older API) degrades to "covered", so
       the grid behaves exactly as before rather than blanking out. */
    const isCovered = (branchId) => normHasCoverage(productTab === 'mfg_type' ? mfgGrid : grid, branchId);

    const getActual = (slabId, branchId) =>
        Number(grid?.actuals?.[slabId]?.[branchId] || 0);

    const getActualMetric = (slabId, branchId) =>
        grid?.actualMetrics?.[slabId]?.[branchId] || { pcs: getActual(slabId, branchId), netWeight: 0, carat: 0 };

    const getSalesMetric = (slabId, branchId) =>
        grid?.sales3m?.[slabId]?.[branchId] || { count: 0, qty: 0, netWeight: 0, carat: 0 };

    const isDiamondNorm = meta.unit === 'ct';
    const metricLabel = isDiamondNorm ? 'Carat' : 'Net weight';
    const metricShortLabel = isDiamondNorm ? 'Carat' : 'NW';
    const metricValue = (m) => Number((isDiamondNorm ? m?.carat : m?.netWeight) || 0);
    const metricValueText = (m) => `${fmtD(metricValue(m), 2)} ${meta.unit}`;
    /* Pcs = signed SUM(t.qty) from backend. Returns subtract, so 2 sales
       + 2 returns = 0 net. Don't fall back to count here — count is the
       raw row count (15 in that case) which is wrong as a "pcs" figure. */
    const salesPieces = (m) => Number(m?.qty || 0);
    const metricLine = (m) => isDiamondNorm
        ? `Carat ${fmtD(m?.carat, 2)}ct`
        : `NW ${fmtD(m?.netWeight, 2)}g`;
    /* Sales reference window label — derived dynamically from the actual
       date range that came back in the response. If the data spans April-
       March, render as "FY YY-YY"; otherwise show the raw range. Falls
       back to the backend-provided label, then "FY". */
    const computeFyLabel = (fromYmd, toYmd) => {
        if (!fromYmd || !toYmd) return null;
        const fromM = String(fromYmd).match(/^(\d{4})-(\d{2})-(\d{2})$/);
        const toM   = String(toYmd).match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (!fromM || !toM) return null;
        const startYear  = Number(fromM[1]);
        const startMonth = Number(fromM[2]);
        const startDay   = Number(fromM[3]);
        const endYear    = Number(toM[1]);
        const endMonth   = Number(toM[2]);
        const endDay     = Number(toM[3]);
        const isFy =
            startMonth === 4 && startDay === 1 &&
            endMonth === 3   && endDay === 31  &&
            endYear === startYear + 1;
        if (!isFy) return null;
        return `FY ${String(startYear).slice(-2)}-${String(endYear).slice(-2)}`;
    };
    /* Base FY (e.g. "FY 25-26") derived from data range; backend label
       is a fallback. The displayed label is prefixed with TURN (when
       stock-turn divisor is set on this product) or SALE (raw FY sales). */
    const baseFyLabel =
        computeFyLabel(grid?.meta?.salesRange?.from, grid?.meta?.salesRange?.to)
        || grid?.meta?.salesFyLabel
        || 'FY';
    /* Defined AFTER stockDivisor below (see next block). */
    /* Stock-turn divisor. When set (>0) the FY sales values (pcs, weight,
       carat) are divided by this number for display — that's the target
       stock-on-hand for the product. When null/0/empty, raw FY sales
       are shown. Saved on the product row in the backend. */
    const stockDivisor = Math.max(0, Number(grid?.product?.stock_turn_divisor) || 0);
    /* Final sales line label: prefix shows whether values are TURN target
       (divisor set) or raw SALE (no divisor). */
    const salesWinLabel = `${stockDivisor > 0 ? 'TURN' : 'SALE'} ${baseFyLabel}`;
    const applyDivisor = (n) => {
        const v = Number(n || 0);
        return stockDivisor > 0 ? v / stockDivisor : v;
    };
    /* Pcs always rounds UP when divisor is applied so target stock never
       falls below the real demand (e.g. 24/5 = 4.8 → 5 pcs target). */
    const salesPiecesDivided = (m) => {
        const v = applyDivisor(salesPieces(m));
        return stockDivisor > 0 ? Math.ceil(v) : v;
    };
    const salesWeightDivided = (m) => applyDivisor(Number(m?.netWeight || 0));
    const salesCaratDivided  = (m) => applyDivisor(Number(m?.carat || 0));
    /* Computed avg weight (boundary formula from backend). Returns
       { value, tier, confidence } or null. The backend now computes a
       single value per SLAB (same for every branch) using:
         · top slab (largest max)  →  min × 1.20
         · other slabs             →  max × 0.80
       See docs/AVG_WEIGHT_HOW_IT_WORKS.html for the worked example. */
    const getAvgWeight = (slabId, branchId) =>
        grid?.avgWeight?.[slabId]?.[branchId] || null;

    /* Pure-frontend mirror of the backend formula — used in the slab
       column header where there is no branch context. User-driven
       only: returns the stored `avg_weight` when set, otherwise null
       so the UI can render an "—" placeholder instead of a misleading
       number. Keep this in sync with backend getProductGrid /
       getMfgTypeGrid. */
    const slabAvg = (s) => {
        if (!s) return null;
        const stored = s.avg_weight === null || s.avg_weight === undefined
            ? null : Number(s.avg_weight);
        if (stored !== null && Number.isFinite(stored)) return stored;
        return null;
    };
    /* norm_weight = norm_pcs × avg_weight. For display below the norm
       input — shows the target stock weight per cell. */
    const getNormWeight = (slabId, branchId) => {
        const a = getAvgWeight(slabId, branchId);
        if (!a) return null;
        const pcs = Number(getCell(slabId, branchId)) || 0;
        return pcs * a.value;
    };
    /* Friendly tier description for tooltip. */
    const tierLabel = (a) => {
        if (!a) return '';
        switch (a.tier) {
            case 'sales':            return 'FY sales avg (strong)';
            case 'stock':            return 'current stock avg (strong)';
            case 'sales-thin':       return 'FY sales avg (thin data)';
            case 'stock-thin':       return 'current stock avg (thin data)';
            case 'prev-slab-uplift': return 'previous slab avg × 1.5 (fallback)';
            case 'midpoint':         return 'slab midpoint (no data)';
            default:                 return a.tier;
        }
    };
    /* salesLineText: plain string version (for title attributes / a11y).
       salesLine: JSX with color-coded label / pcs / weight or carat so
       the three values are visually distinguishable. */
    const salesLineText = (m) => isDiamondNorm
        ? `${salesWinLabel} ${fmtN(salesPiecesDivided(m))} pcs | Carat ${fmtD(salesCaratDivided(m), 2)}ct`
        : `${salesWinLabel} ${fmtN(salesPiecesDivided(m))} pcs | NW ${fmtD(salesWeightDivided(m), 2)}g`;
    const salesLine = (m) => (
        <>
            <span className="ng-sales-label">{salesWinLabel}</span>
            <span className="ng-sales-pcs">{fmtN(salesPiecesDivided(m))} pcs</span>
            {isDiamondNorm ? (
                <span className="ng-sales-wt">{fmtD(salesCaratDivided(m), 2)} ct</span>
            ) : (
                <span className="ng-sales-wt">{fmtD(salesWeightDivided(m), 2)} g</span>
            )}
        </>
    );
    /* Zero-state flag — when pcs AND weight (or carat) are both 0, the
       parent .ng-stack-sales gets .is-zero class which turns everything
       red so cells with no FY sales activity stand out. */
    const salesIsZero = (m) => {
        const pcs = Math.abs(salesPiecesDivided(m));
        const wt  = Math.abs(isDiamondNorm ? salesCaratDivided(m) : salesWeightDivided(m));
        return pcs <= 0 && wt <= 0;
    };
    const metricTotal = (scope, id, fallbackPcs = 0) =>
        grid?.actualMetricTotals?.[scope]?.[id] || { pcs: fallbackPcs, netWeight: 0, carat: 0 };
    const salesTotal = (scope, id) =>
        grid?.sales3mTotals?.[scope]?.[id] || { count: 0, qty: 0, netWeight: 0, carat: 0 };

    /* Is this showroom old enough for the sales reference window to mean
       anything? A branch that opened after the window started has no sales
       in it BY CONSTRUCTION, not because it sells slowly. */
    const tooNewToJudge = (branch) => {
        const since = branch?.active_since || branch?.activeSince;
        if (!since) return true;                       // registered, never traded
        /* The sales reference window the suggestion is built on — the API
           reports it as meta.salesRange. No window reported → assume the
           branch is judgeable, so this can only ever suppress advice we
           know to be unfounded, never withhold advice we could give. */
        const winStart = grid?.meta?.salesRange?.from;
        return !!winStart && String(since).slice(0, 10) > String(winStart).slice(0, 10);
    };

    const suggestNorm = ({ norm, actual, salesMetric, branch }) => {
        /* Refuse to advise rather than advise wrongly. Without this the
           "no sales but stock on hand" branch below fires for every brand-new
           showroom and recommends HALVING the opening stock of a showroom
           that has simply not been open long enough to sell any of it. */
        if (branch && (tooNewToJudge(branch) || !isCovered(branch.id))) {
            return {
                value: norm,
                reason: 'Too new to judge',
                tone: 'is-calm',
                title: `${branch.code || 'This showroom'} opened after the ${salesWinLabel} window started, so it has no comparable sales history yet.`,
            };
        }

        const rawSales = Math.max(0, salesPieces(salesMetric));
        let suggested = 0;
        let formulaTitle = '';

        if (stockDivisor > 0 && rawSales > 0) {
            /* Stock-turn mode: target = annual_sales / turns. Round to
               nearest whole piece (min 1 if any sales happened). */
            suggested = Math.max(1, Math.round(rawSales / stockDivisor));
            formulaTitle = `Suggested ${fmtN(suggested)} pcs = ${salesWinLabel} sales (${fmtN(rawSales)}) / stock turn (${stockDivisor}).`;
        } else if (rawSales <= 0 && actual > 0) {
            /* No sales but stock on hand — suggest trimming. */
            suggested = Math.max(1, Math.ceil(actual * 0.5));
            formulaTitle = `Suggested ${fmtN(suggested)} pcs based on current actual stock (no sales in ${salesWinLabel}).`;
        } else if (rawSales > 0) {
            /* Fallback when no stock turn is set: assume 12-month window
               velocity with a 45-day cover. */
            const monthlyVelocity = rawSales / 12;
            const coverTarget = Math.ceil(monthlyVelocity * 1.5);
            const lowStockBuffer = actual < coverTarget ? 1 : 0;
            suggested = Math.max(1, coverTarget + lowStockBuffer);
            formulaTitle = `Suggested ${fmtN(suggested)} pcs from ${salesWinLabel} pcs with a 45-day cover target. Set "Stock turn" above for a target-stock formula.`;
        }

        let reason = rawSales <= 0 ? 'No movement' : 'Hold norm';
        let tone = rawSales <= 0 ? 'is-calm' : 'is-hold';

        if (suggested > norm) {
            reason = 'Raise norm';
            tone = 'is-raise';
        } else if (suggested < norm) {
            reason = 'Reduce norm';
            tone = 'is-trim';
        } else if (rawSales <= 0 && actual > 0) {
            reason = 'Slow move';
            tone = 'is-hold';
        }

        return {
            value: suggested,
            reason,
            tone,
            title: formulaTitle || `Suggested ${fmtN(suggested)} pcs.`,
        };
    };

    const openNormDrill = ({ branch, slab, title, mfgName }) => {
        if (!activeProduct) return;
        setDrill({
            title,
            subtitle: [
                activeProduct.name,
                branch ? `${branch.code} - ${branch.name}` : null,
                slab ? `${Number(slab.min_weight)}-${Number(slab.max_weight)}${meta.unit}` : null,
            ].filter(Boolean).join(' | '),
            filters: {
                product: activeProduct.name,
                mfgType: mfgName,
                branchId: branch?.id,
                branchCode: branch?.code,
                slabMin: slab?.min_weight,
                slabMax: slab?.max_weight,
            },
        });
    };

    const totals = useMemo(() => {
        if (!grid) return {
            norm:   { byBranch: {}, bySlab: {}, grand: 0 },
            actual: { byBranch: {}, bySlab: {}, grand: 0 },
            normWt: { byBranch: {}, bySlab: {}, grand: 0 },
        };
        const normBranch = {}, normSlab = {};
        const actBranch  = {}, actSlab  = {};
        /* Aggregate norm WEIGHTS by summing each cell's norm_pcs × avg_weight. */
        const wtBranch = {}, wtSlab = {};
        let normGrand = 0, actGrand = 0, wtGrand = 0;
        for (const s of grid.slabs) {
            let normRow = 0, actRow = 0, wtRow = 0;
            for (const b of grid.branches) {
                const n = Number(getCell(s.id, b.id)) || 0;
                const a = getActual(s.id, b.id);
                const avg = grid?.avgWeight?.[s.id]?.[b.id];
                const cellWt = avg ? n * avg.value : 0;
                normRow += n; actRow += a; wtRow += cellWt;
                normBranch[b.id] = (normBranch[b.id] || 0) + n;
                actBranch[b.id]  = (actBranch[b.id]  || 0) + a;
                wtBranch[b.id]   = (wtBranch[b.id]   || 0) + cellWt;
            }
            normSlab[s.id] = normRow;
            actSlab[s.id]  = actRow;
            wtSlab[s.id]   = wtRow;
            normGrand += normRow;
            actGrand  += actRow;
            wtGrand   += wtRow;
        }
        return {
            norm:   { byBranch: normBranch, bySlab: normSlab, grand: normGrand },
            actual: { byBranch: actBranch,  bySlab: actSlab,  grand: actGrand  },
            normWt: { byBranch: wtBranch,   bySlab: wtSlab,   grand: wtGrand   },
        };
        // eslint-disable-next-line
    }, [grid, dirty]);

    const diffClass = (d) => d > 0 ? 'is-pos' : (d < 0 ? 'is-neg' : 'is-zero');
    const diffFmt   = (d) => d > 0 ? `+${fmtN(d)}` : fmtN(d);

    const renderNormDecisionCards = ({
        slab, branch, normV, actV, actMetric, salesMetric, diffV,
        editable = true, drillTitle, normWeightOverride,
        /* Optional overrides — when present, caller (e.g. MFG Type cells)
           supplies its own input value, change handler, and avg metadata
           instead of the function's default Product-Norms closures. */
        normInputValue,
        onNormInputChange,
        normInputReadOnly,
        avgOverride,
        onDrillOverride,
        editingOverride,
        mfgName,
    }) => {
        const slabRange = slab ? `${Number(slab.min_weight)}-${Number(slab.max_weight)}${meta.unit}` : '';
        const branchLabel = branch?.code ? `${branch.code} ` : '';
        const actualTitle = drillTitle || `${branchLabel}${slabRange ? `${slabRange} ` : ''}actual stock`;
        const canOpenDrill = editable && slab && branch;

        /* Two-column layout (user spec):
             LEFT  (Stock side):  Norms · Actual Pcs · Actual Weight · Norm Weight · Difference
             RIGHT (Sales side):  Actual Sale (FY) · Actual Weight/Ct ·
                                  Turn Sales · Turn Weight/Ct
           Right-side values come from the FY sales metric. "Actual Sale"
           is raw FY pcs/weight; "Turn" applies stock_turn_divisor when set
           (mirrors the salesLineDivided helpers used elsewhere). */
        const usingOverride = avgOverride !== undefined;
        const avg = usingOverride
            ? avgOverride
            : (editable && slab && branch ? getAvgWeight(slab.id, branch.id) : null);
        const normWeight = usingOverride
            ? (avg ? (Number(normInputValue ?? normV) || 0) * Number(avg.value || 0) : null)
            : (editable && slab && branch ? getNormWeight(slab.id, branch.id) : null);
        const isEditingCtx = editingOverride !== undefined ? editingOverride : editingProduct;
        const handleDrill = onDrillOverride
            || (canOpenDrill ? (() => openNormDrill({ branch, slab, title: actualTitle, mfgName })) : null);
        const covered = isCovered(branch?.id);
        const catalogUrl = canOrder && activeProduct && slab && branch && !isEditingCtx
            ? buildNormCatalogUrl({
                main, product: activeProduct, slab, branch, date: asOfDate,
                topSlabId: (productTab === 'mfg_type' ? mfgGrid : grid)?.meta?.topSlabId,
                source: productTab === 'mfg_type' ? 'mfg' : 'product',
                mfgName: productTab === 'mfg_type' ? (mfgName || 'MFG type') : undefined,
            }) : null;
        const actWeight = isDiamondNorm
            ? Number(actMetric?.carat || 0)
            : Number(actMetric?.netWeight || 0);
        const saleRawPcs = salesPieces(salesMetric);
        const saleRawWt  = isDiamondNorm
            ? Number(salesMetric?.carat || 0)
            : Number(salesMetric?.netWeight || 0);
        const turnPcs = salesPiecesDivided(salesMetric);
        const turnWt  = isDiamondNorm
            ? salesCaratDivided(salesMetric)
            : salesWeightDivided(salesMetric);
        const unit = meta.unit;
        const wtLabel = isDiamondNorm ? 'Carat' : 'Weight';
        return (
            <div className={`ng-stack ng-stack-2col ${editable && isEditingCtx ? 'is-editing' : 'is-viewing'}`}>
                {/* LEFT — Stock side */}
                <div className="ng-col ng-col-stock">
                    <div className="ng-row">
                        <span className="ng-row-label">NORM PCS</span>
                        {catalogUrl ? (
                            <AppButton variant="ghost" size="sm" className="ng-row-value ng-stack-norm-ro norm-procurement-link"
                                to={catalogUrl} title={`Browse available vendor products for ${activeProduct.name}, ${slabRange}`}
                                aria-label={`Browse vendor products for ${branch.code}, ${activeProduct.name}, ${slabRange}, norm ${fmtN(normV)} pieces`}>
                                {fmtN(normV)}
                            </AppButton>
                        ) : editable ? (
                            <AppInput layout="inline" aria-label={`Norm target pieces for ${branch.code || branch.name}`}
                                className="ng-row-value ng-stack-norm"
                                type="text"
                                inputMode="numeric"
                                value={normInputValue !== undefined
                                    ? normInputValue
                                    : getCell(slab.id, branch.id)}
                                onChange={(_value, e) => {
                                    if (!isEditingCtx) return;
                                    if (onNormInputChange) onNormInputChange(e.target.value);
                                    else setCell(slab.id, branch.id, e.target.value);
                                }}
                                onFocus={(e) => e.target.select()}
                                readOnly={normInputReadOnly !== undefined ? normInputReadOnly : !isEditingCtx}
                                title={!canEdit ? 'Read only - your role cannot edit norms' : (isEditingCtx ? 'Norm target pcs' : 'Click Edit to change')}
                            />
                        ) : (
                            <span className="ng-row-value ng-stack-norm-ro">{fmtN(normV)}</span>
                        )}
                    </div>
                    <div className="ng-row">
                        <span className="ng-row-label">ACTUAL PCS</span>
                        {!covered ? <span className="ng-row-value norm-no-data">No data</span> : handleDrill ? (
                            <AppButton variant="ghost" size="sm" type="button"
                                    className="ng-row-value ng-stack-act stock-metric-link"
                                    title="Open tag-level actual stock"
                                    onClick={handleDrill}>
                                {fmtN(actV)}
                            </AppButton>
                        ) : (
                            <span className="ng-row-value ng-stack-act">{fmtN(actV)}</span>
                        )}
                    </div>
                    <div className="ng-row">
                        <span className="ng-row-label">ACTUAL {wtLabel.toUpperCase()}</span>
                        <span className="ng-row-value ng-stack-actwt"
                              title={`Current stock ${wtLabel.toLowerCase()} = ${fmtD(actWeight, 3)} ${unit}`}>
                            {covered ? `${fmtD(actWeight, 2)} ${unit}` : 'No data'}
                        </span>
                    </div>
                    {/* Norm weight (calculated) — sits above DIFFERENCE so the
                        stock-side reads top-to-bottom as:
                          Norm pcs → Actual pcs → Actual wt → Norm wt → Diff. */}
                    {editable && avg && (
                        <div className="ng-row">
                            <span className="ng-row-label">NORM {wtLabel.toUpperCase()}</span>
                            <span className={`ng-row-value ng-norm-weight is-${avg.confidence}`}
                                  title={`Norm ${wtLabel.toLowerCase()} = ${fmtN(Number(normInputValue !== undefined ? normInputValue : getCell(slab.id, branch.id)) || 0)} pcs × ${fmtD(avg.value, 2)}${unit} avg\nAvg source: ${tierLabel(avg)}`}>
                                {fmtD(normWeight || 0, 2)} {unit}
                            </span>
                        </div>
                    )}
                    {!editable && Number.isFinite(normWeightOverride) && (
                        <div className="ng-row">
                            <span className="ng-row-label">NORM {wtLabel.toUpperCase()}</span>
                            <span className="ng-row-value ng-norm-weight is-high"
                                  title="Sum of cell norm weights (norm pcs × avg weight) across this total.">
                                {fmtD(normWeightOverride, 2)} {unit}
                            </span>
                        </div>
                    )}
                    <div className="ng-row ng-row-diff-last">
                        <span className="ng-row-label">DIFFERENCE</span>
                        {covered && catalogUrl && diffV < 0 ? (
                            <AppButton variant="ghost" size="sm" className="ng-row-value ng-stack-diff is-neg norm-procurement-link"
                                to={catalogUrl} title={`Browse vendor products to review a shortage of ${fmtN(-diffV)} pcs`}
                                aria-label={`Review ${fmtN(-diffV)} piece shortage for ${branch.code}, ${activeProduct.name}, ${slabRange}`}>
                                {diffFmt(diffV)} <span className="norm-procurement-cue">Browse</span>
                            </AppButton>
                        ) : covered ? (
                            <span className={`ng-row-value ng-stack-diff ${diffClass(diffV)}`}
                                  title="Actual stock pcs − Norm pcs">
                                {diffFmt(diffV)}
                            </span>
                        ) : (
                            <span className="ng-row-value ng-stack-diff is-zero"
                                  title={`No stock snapshot captured for ${branch?.code || 'this showroom'} on this date — the difference cannot be measured.`}>
                                No data
                            </span>
                        )}
                    </div>
                </div>

                {/* RIGHT — Sales side (FY).
                    TURN SALES / TURN WEIGHT rows only render when a non-zero
                    stock_turn_divisor is set on the product. With no divisor
                    the "turn" concept doesn't apply, so we keep the section
                    clean (just the two raw FY rows). */}
                <div className={`ng-col ng-col-sales ${salesIsZero(salesMetric) ? 'is-zero' : ''}`}>
                    <div className="ng-row">
                        <span className="ng-row-label">ACTUAL SALE ({baseFyLabel})</span>
                        <span className="ng-row-value ng-sale-pcs">{fmtN(saleRawPcs)} pcs</span>
                    </div>
                    <div className="ng-row">
                        <span className="ng-row-label">ACTUAL {wtLabel.toUpperCase()}</span>
                        <span className="ng-row-value ng-sale-wt">{fmtD(saleRawWt, 2)} {unit}</span>
                    </div>
                    {stockDivisor > 0 && (
                        <>
                            <div className="ng-row">
                                <span className="ng-row-label">TURN SALES (÷ {stockDivisor})</span>
                                <span className="ng-row-value ng-turn-pcs"
                                      title={`Sale pcs ÷ ${stockDivisor} (rounded up)`}>
                                    {fmtN(turnPcs)} pcs
                                </span>
                            </div>
                            <div className="ng-row">
                                <span className="ng-row-label">TURN {wtLabel.toUpperCase()} (÷ {stockDivisor})</span>
                                <span className="ng-row-value ng-turn-wt"
                                      title={`Sale ${wtLabel.toLowerCase()} ÷ ${stockDivisor}`}>
                                    {fmtD(turnWt, 2)} {unit}
                                </span>
                            </div>
                        </>
                    )}
                </div>
            </div>
        );
    };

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
            setProductEditing(false);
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
            const r = await orgApi.normsProductSuggestions(main, normType);
            setSuggestions(r.suggestions || []);
            setSuggCol(r.column);
        } catch (err) {
            setSuggestions([]); setSuggCol(null);
            console.warn('Could not load product suggestions:', err.message);
        } finally { setBusySugg(false); }
    };

    const openAddProduct  = () => {
        setProductDrawer({ open: true, editing: null });
        setProductForm({ name: '', selected: [], manual: '' });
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

        // ─── ADD: bulk-create from multi-select + manual entry ──────
        const selected = productForm.selected || [];
        const manual   = (productForm.manual || '')
            .split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
        const combined = Array.from(new Set([...selected, ...manual]));
        if (!combined.length) {
            setProductErr({ selected: `Pick at least one ${typeLabel.toLowerCase()} from the dropdown or type one below.` });
            return;
        }
        try {
            const r = await orgApi.normsBulkCreateProducts({ main_category: main, norm_type: normType, names: combined });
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
        setSlabRows([{ min_weight: '', max_weight: '', avg_weight: '' }]);
        setSlabRowsErr([]);
        setSlabErr({});
    };
    const openEditSlab = (s) => {
        setSlabDrawer({ open: true, editing: s });
        setSlabForm({
            min_weight: String(s.min_weight ?? ''),
            max_weight: String(s.max_weight ?? ''),
            /* avg_weight is nullable — show empty when not stored. The
               cell still falls back to the boundary formula at render time. */
            avg_weight: s.avg_weight === null || s.avg_weight === undefined
                ? ''
                : String(s.avg_weight),
        });
        setSlabErr({});
    };
    const closeSlabDrawer = () => { if (!savingSlabs) setSlabDrawer({ open: false, editing: null }); };

    const addSlabRow = () => {
        // Auto-fill min from previous row's max (e.g. 0-5, 5-10, 10-15...)
        const last = slabRows[slabRows.length - 1];
        const nextMin = last?.max_weight && Number.isFinite(Number(last.max_weight))
            ? String(last.max_weight)
            : '';
        setSlabRows([...slabRows, { min_weight: nextMin, max_weight: '', avg_weight: '' }]);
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
            const minRaw = slabForm.min_weight;
            const maxRaw = slabForm.max_weight;
            const avRaw  = slabForm.avg_weight;
            const lo = Number(minRaw);
            const hi = Number(maxRaw);
            const av = Number(avRaw);
            /* All-or-nothing rule (matches Add mode). If user fills any
               one field, the other two become mandatory. An entirely
               empty form is also a hard error — every field is required
               for the slab to exist. */
            const errs = {};
            if (minRaw === '' || !Number.isFinite(lo) || lo < 0) {
                errs.min_weight = 'Required (number).';
            }
            if (maxRaw === '' || !Number.isFinite(hi) || hi < lo) {
                errs.max_weight = 'Required (≥ Min).';
            }
            if (avRaw === '' || !Number.isFinite(av) || av < 0) {
                errs.avg_weight = 'Required (number).';
            }
            setSlabErr(errs);
            if (Object.keys(errs).length) {
                toast.error('Fill every field (numbers only).');
                return;
            }
            try {
                await orgApi.normsUpdateSlab(slabDrawer.editing.id, {
                    min_weight: lo,
                    max_weight: hi,
                    avg_weight: av,
                });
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
            const avRaw = r.avg_weight;
            const av    = avRaw === '' ? null : Number(avRaw);
            /* "All-or-nothing" rule (user spec): the moment any field is
               filled in a row, every field becomes mandatory. An entirely
               empty row is treated as a hard error too because we never
               want to create a slab with all-blank inputs. */
            const anyFilled = String(r.min_weight) !== ''
                          || String(r.max_weight) !== ''
                          || avRaw !== '';
            const e = {};
            if (!anyFilled) {
                e.min_weight = 'Required';
                e.max_weight = 'Required';
                e.avg_weight = 'Required';
                return e;
            }
            if (r.min_weight === '' || !Number.isFinite(lo) || lo < 0) {
                e.min_weight = 'Required (number)';
            }
            if (r.max_weight === '' || !Number.isFinite(hi) || hi < lo) {
                e.max_weight = 'Required (≥ Min)';
            }
            if (avRaw === '' || !Number.isFinite(av) || av < 0) {
                e.avg_weight = 'Required (number)';
            }
            return e;
        });
        const hasError = errors.some((e) => Object.keys(e).length > 0);
        setSlabRowsErr(errors);
        if (hasError) {
            toast.error('Fill every field in each row (numbers only).');
            return;
        }

        setSavingSlabs(true);
        let created = 0;
        try {
            for (const r of slabRows) {
                await orgApi.normsCreateSlab(activeId, {
                    min_weight: Number(r.min_weight),
                    max_weight: Number(r.max_weight),
                    avg_weight: Number(r.avg_weight),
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

    /* ───── MFG-Type tab: load grid + save + add drawer ──────────── */
    const loadMfgGrid = async () => {
        if (!activeId) { setMfgGrid(null); return; }
        const request = ++mfgRequest.current;
        const requestKey = gridContext;
        setBusyMfgGrid(true);
        setMfgError('');
        setMfgDirty({});
        try {
            const g = await orgApi.mfgGrid(activeId, asOfDate);
            if (request !== mfgRequest.current || contextRef.current !== requestKey) return;
            g.branches = filterAllowedBranches(user, g.branches);
            setMfgGrid({ ...g, _requestKey: requestKey });
            // Auto-select first mfg type if available
            if (g.mfgTypes?.length) {
                setMfgActiveId((cur) => g.mfgTypes.some((m) => m.id === cur) ? cur : g.mfgTypes[0].id);
            } else {
                setMfgActiveId(null);
            }
        } catch (err) {
            if (request === mfgRequest.current && contextRef.current === requestKey) {
                setMfgError(getApiErrorMessage(err, 'Could not load MFG grid.'));
            }
        } finally { if (request === mfgRequest.current && contextRef.current === requestKey) setBusyMfgGrid(false); }
    };
    useEffect(() => {
        if (productTab === 'mfg_type' && activeId) loadMfgGrid();
        // eslint-disable-next-line
    }, [productTab, activeId, asOfDate]);

    const getMfgCell = (mfgId, slabId, branchId) => {
        const k = `${mfgId}-${slabId}-${branchId}`;
        if (mfgDirty[k] !== undefined) return mfgDirty[k];
        return mfgGrid?.values?.[mfgId]?.[slabId]?.[branchId] ?? 0;
    };
    const setMfgCell = (mfgId, slabId, branchId, raw) => {
        if (!canEdit) return;
        const cleaned = String(raw ?? '').replace(/[^0-9]/g, '');
        const k = `${mfgId}-${slabId}-${branchId}`;
        setMfgDirty((d) => ({ ...d, [k]: cleaned === '' ? 0 : Number(cleaned) }));
    };
    const getMfgActual = (mfgId, slabId, branchId) =>
        Number(mfgGrid?.actuals?.[mfgId]?.[slabId]?.[branchId] || 0);
    /* Same key shape as getMfgActual but returns SUM(weight) — backend
       fills the appropriate column for the category (NW or Carat). The
       MFG cell's "ACTUAL WEIGHT/CARAT" row uses this. */
    const getMfgActualWeight = (mfgId, slabId, branchId) =>
        Number(mfgGrid?.actualsWeight?.[mfgId]?.[slabId]?.[branchId] || 0);
    const getMfgSales = (mfgId, slabId, branchId) =>
        mfgGrid?.sales?.[mfgId]?.[slabId]?.[branchId] || { count: 0, qty: 0, netWeight: 0, carat: 0 };
    /* Avg weight per cell (4-tier hybrid from backend). For MFG tab. */
    const getMfgAvgWeight = (mfgId, slabId, branchId) =>
        mfgGrid?.avgWeight?.[mfgId]?.[slabId]?.[branchId] || null;
    /* Aggregated MFG sales totals from the backend (added in this round). */
    const getMfgSalesByBranch = (mfgId, branchId) =>
        mfgGrid?.salesTotals?.byMfgBranch?.[mfgId]?.[branchId]
        || { count: 0, qty: 0, netWeight: 0, carat: 0 };
    const getMfgSalesBySlab = (mfgId, slabId) =>
        mfgGrid?.salesTotals?.byMfgSlab?.[mfgId]?.[slabId]
        || { count: 0, qty: 0, netWeight: 0, carat: 0 };
    const getMfgSalesTotal = (mfgId) =>
        mfgGrid?.salesTotals?.byMfg?.[mfgId]
        || { count: 0, qty: 0, netWeight: 0, carat: 0 };
    const getMfgSalesGrand = () =>
        mfgGrid?.salesTotals?.grand
        || { count: 0, qty: 0, netWeight: 0, carat: 0 };
    const getParentNorm = (slabId, branchId) =>
        Number(mfgGrid?.productVals?.[slabId]?.[branchId] || 0);

    /* Sum of MFG-Type norms per (slab, branch) — used to validate vs parent */
    const mfgSums = useMemo(() => {
        if (!mfgGrid) return {};
        const sums = {};  // { slabId: { branchId: sum } }
        for (const m of mfgGrid.mfgTypes || []) {
            for (const s of mfgGrid.slabs || []) {
                for (const b of mfgGrid.branches || []) {
                    const v = Number(getMfgCell(m.id, s.id, b.id)) || 0;
                    ((sums[s.id] ??= {})[b.id] = (sums[s.id]?.[b.id] || 0) + v);
                }
            }
        }
        return sums;
        // eslint-disable-next-line
    }, [mfgGrid, mfgDirty]);

    const mfgDirtyCount = Object.keys(mfgDirty).length;
    const onSaveMfg = async () => {
        if (!mfgDirtyCount) return;
        setMfgSaving(true);
        try {
            const items = Object.entries(mfgDirty).map(([key, pcs]) => {
                const [mfgId, slabId, branchId] = key.split('-').map(Number);
                return { mfg_type_id: mfgId, slab_id: slabId, branch_id: branchId, norm_pcs: Number(pcs) || 0 };
            });
            await orgApi.mfgSaveValues(items);
            toast.success(`Saved ${items.length} cell${items.length === 1 ? '' : 's'}.`);
            setMfgDirty({});
            setMfgEditing(false);
            loadMfgGrid();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Save failed.'));
        } finally { setMfgSaving(false); }
    };

    const loadMfgSuggestions = async () => {
        if (!activeId) return;
        setBusyMfgSugg(true);
        try {
            const r = await orgApi.mfgSuggestions(activeId);
            setMfgSuggestions(r.suggestions || []);
            setMfgSuggCol(r.column);
        } catch (err) {
            setMfgSuggestions([]); setMfgSuggCol(null);
        } finally { setBusyMfgSugg(false); }
    };
    const openAddMfg = () => {
        setMfgDrawer({ open: true });
        setMfgForm({ selected: [], manual: '' });
        loadMfgSuggestions();
    };
    const closeAddMfg = () => setMfgDrawer({ open: false });
    const submitMfgAdd = async (e) => {
        e?.preventDefault?.();
        const selected = mfgForm.selected || [];
        const manual = (mfgForm.manual || '').split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
        const combined = Array.from(new Set([...selected, ...manual]));
        if (!combined.length) {
            toast.error('Pick at least one MFG type or type a name.');
            return;
        }
        try {
            const r = await orgApi.normsBulkCreateProducts({
                main_category: main,
                norm_type: 'mfg_type',
                names: combined,
            });
            toast.success(`Added ${r.added} MFG type${r.added === 1 ? '' : 's'}${r.skipped ? ` - ${r.skipped} already existed` : ''}.`);
            closeAddMfg();
            loadMfgGrid();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Save failed.'));
        }
    };
    const mobileProductOptions = useMemo(
        () => products.map((p) => ({
            value: p.id,
            label: p.name,
            hint: `${p.slab_count} slab${p.slab_count === 1 ? '' : 's'} | Norm ${fmtN(p.norm_total)} | Actual ${fmtN(p.actual_total || 0)}`,
        })),
        [products],
    );

    const mobileBranchSource = useMemo(
        () => productTab === 'mfg_type'
            ? (mfgGrid?.branches || [])
            : (grid?.branches || []),
        [productTab, mfgGrid, grid],
    );

    useEffect(() => {
        const branches = mobileBranchSource;
        if (!branches.length) {
            setMobileBranchId('');
            return;
        }
        setMobileBranchId((current) =>
            current === ALL_BRANCHES || branches.some((b) => String(b.id) === String(current))
                ? current
                : ALL_BRANCHES,
        );
    }, [mobileBranchSource]);

    const mobileBranch = useMemo(
        () => mobileBranchSource.find((b) => String(b.id) === String(mobileBranchId)) || null,
        [mobileBranchSource, mobileBranchId],
    );
    const mobileBranches = useMemo(() => {
        const branches = mobileBranchSource;
        if (!branches.length) return [];
        if (mobileBranchId === ALL_BRANCHES) return branches;
        return mobileBranch ? [mobileBranch] : branches;
    }, [mobileBranchSource, mobileBranch, mobileBranchId]);
    const mobileBranchOptions = useMemo(() => [
        { value: ALL_BRANCHES, label: 'All showrooms', hint: 'Select all branches' },
        ...mobileBranchSource.map((b) => ({
            value: String(b.id),
            label: `${b.code} - ${b.name}`,
            hint: 'Showroom',
        })),
    ], [mobileBranchSource]);

    const mfgMobileTotals = useMemo(() => {
        if (!mfgGrid) return {
            norm: { byBranch: {}, grand: 0 },
            actual: { byBranch: {}, grand: 0 },
        };
        const normBranch = {};
        const actBranch = {};
        let normGrand = 0;
        let actGrand = 0;

        for (const mfg of mfgGrid.mfgTypes || []) {
            for (const s of mfgGrid.slabs || []) {
                for (const b of mfgGrid.branches || []) {
                    const k = `${mfg.id}-${s.id}-${b.id}`;
                    const n = Number(mfgDirty[k] ?? mfgGrid.values?.[mfg.id]?.[s.id]?.[b.id] ?? 0) || 0;
                    const a = Number(mfgGrid.actuals?.[mfg.id]?.[s.id]?.[b.id] || 0);
                    normBranch[b.id] = (normBranch[b.id] || 0) + n;
                    actBranch[b.id] = (actBranch[b.id] || 0) + a;
                    normGrand += n;
                    actGrand += a;
                }
            }
        }
        return {
            norm: { byBranch: normBranch, grand: normGrand },
            actual: { byBranch: actBranch, grand: actGrand },
        };
    }, [mfgGrid, mfgDirty]);

    const mfgTypeTotals = useMemo(() => {
        if (!mfgGrid) return {};
        const out = {};
        for (const mfg of mfgGrid.mfgTypes || []) {
            let norm = 0;
            let actual = 0;
            let actualWt = 0;
            const byBranch = {};
            for (const s of mfgGrid.slabs || []) {
                for (const b of mfgGrid.branches || []) {
                    const k = `${mfg.id}-${s.id}-${b.id}`;
                    const n = Number(mfgDirty[k] ?? mfgGrid.values?.[mfg.id]?.[s.id]?.[b.id] ?? 0) || 0;
                    const a = Number(mfgGrid.actuals?.[mfg.id]?.[s.id]?.[b.id] || 0);
                    const aw = Number(mfgGrid.actualsWeight?.[mfg.id]?.[s.id]?.[b.id] || 0);
                    norm     += n;
                    actual   += a;
                    actualWt += aw;
                    byBranch[b.id] = byBranch[b.id] || { norm: 0, actual: 0, actualWt: 0, diff: 0 };
                    byBranch[b.id].norm     += n;
                    byBranch[b.id].actual   += a;
                    byBranch[b.id].actualWt += aw;
                    byBranch[b.id].diff = byBranch[b.id].actual - byBranch[b.id].norm;
                }
            }
            out[mfg.id] = { norm, actual, actualWt, diff: actual - norm, byBranch };
        }
        return out;
    }, [mfgGrid, mfgDirty]);

    return (
        <div className="page stx stock-norms-page stock-matrix-page stock-overview-page">
            <div className="norms-layout rise d2">
                {/* ─── Left: Product list ─── */}
                <aside className="norms-sidebar">
                    <header>
                        <h3>{typeLabel}s</h3>
                        {canEdit && (
                            <AppButton
                                variant="secondary"
                                size="sm"
                                className="stock-norm-sidebar-add"
                                icon={<IconPlus size={13}/>}
                                onClick={openAddProduct}
                                aria-label={`Add ${typeLabel.toLowerCase()}`}
                                title={`Add ${typeLabel.toLowerCase()}`}
                            >
                                Add
                            </AppButton>
                        )}
                    </header>
                    <div className="mobile-product-picker">
                        <div className="mobile-picker-head">
                            <span>{typeLabel}</span>
                        </div>
                        <div className="mobile-product-select">
                            <SearchableSelect
                                value={activeId || ''}
                                onChange={(v) => setActiveId(v ? Number(v) : null)}
                                options={mobileProductOptions}
                                placeholder={`Search ${typeLabel.toLowerCase()}...`}
                                disabled={!products.length}
                                allowClear={false}
                            />
                        </div>
                        {activeProduct && grid && (
                            <div className="norm-mobile-overview">
                                <span>Norm <strong>{fmtN(totals.norm.grand)}</strong> pcs</span>
                                <span>Actual <strong>{normHasCoverage(grid) ? fmtN(totals.actual.grand) : 'No data'}</strong></span>
                            </div>
                        )}
                    </div>
                    <div className="norms-search">
                        <AppInput layout="inline"
                            type="search"
                            value={productSearch}
                            onChange={(_value, e) => setProductSearch(e.target.value)}
                            placeholder={`Search ${typeLabel.toLowerCase()}s...`}
                            aria-label={`Search ${typeLabel.toLowerCase()}s`}
                        />
                        {productSearch && (
                            <AppButton variant="ghost" size="sm" type="button"
                                    className="norms-search-clear"
                                    onClick={() => setProductSearch('')}
                                    aria-label="Clear search">
                                <IconX size={12}/>
                            </AppButton>
                        )}
                    </div>
                    {(() => {
                        const filtered = productPager.filtered;
                        return (
                    <>
                    <div className="norms-product-list">
                        {busyList && products.length === 0 && <div className="np-empty">Loading...</div>}
                        {listError && <EntityEmptyState title="Could not load products" hint={listError}
                            action={<AppButton variant="secondary" onClick={() => loadProducts()}>Retry</AppButton>} />}
                        {!busyList && !listError && products.length === 0 && (
                            <div className="np-empty">No {typeLabel.toLowerCase()}s yet for {meta.label}. Add one to start.</div>
                        )}
                        {!busyList && products.length > 0 && filtered.length === 0 && (
                            <div className="np-empty">No {typeLabel.toLowerCase()}s match &ldquo;{productSearch}&rdquo;.</div>
                        )}
                        {productPager.pageRows.map((p) => {
                            return (
                            <div
                                key={p.id}
                                role="button"
                                tabIndex={0}
                                className={`np-item ${p.id === activeId ? 'is-active' : ''}`}
                                onClick={() => setActiveId(p.id)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                        e.preventDefault();
                                        setActiveId(p.id);
                                    }
                                }}>
                                <div className="np-item-main">
                                    <span className="np-name">{p.name}</span>
                                    <span className="np-meta">
                                        {p.slab_count} slab{p.slab_count === 1 ? '' : 's'}
                                    </span>
                                    <div className="np-stats">
                                        <span className="np-stat np-stat-norm" title="Norm (target)">
                                            <em>Norm</em> {fmtN(p.norm_total)}
                                        </span>
                                        <span className="np-stat np-stat-act" title="Captured pieces in the latest snapshot; open the product for date and showroom coverage">
                                            <em>Latest captured</em> {p.actual_total == null ? 'No data' : fmtN(p.actual_total)}
                                        </span>
                                    </div>
                                </div>
                                {canEdit && (
                                    <div className="np-actions">
                                        <AppButton variant="ghost" size="sm" type="button" className="np-icon"
                                                onClick={(e) => { e.stopPropagation(); openEditProduct(p); }}
                                                aria-label="Edit">
                                            <IconEdit size={12}/>
                                        </AppButton>
                                        <AppButton variant="ghost" size="sm" type="button" className="np-icon danger"
                                                onClick={(e) => { e.stopPropagation(); setConfirmDel({ open: true, kind: 'product', row: p }); }}
                                                aria-label="Delete">
                                            <IconTrash size={12}/>
                                        </AppButton>
                                    </div>
                                )}
                            </div>
                            );
                        })}
                    </div>
                    <AppPagination
                        page={productPager.page}
                        pageCount={productPager.pages}
                        totalRecords={productPager.filteredTotal}
                        onChange={productPager.setPage}
                        loading={busyList}
                        ariaLabel={`${typeLabel} pagination`}
                    />
                    </>
                        );
                    })()}
                </aside>

                {/* ─── Right: Grid ─── */}
                <section className="norms-main">
                    {activeProduct ? (
                        <>
                            <header className="norms-main-head">
                                <div>
                                    <h3>{activeProduct.name}</h3>
                                    <p>{grid?.slabs?.length || 0} weight slab{(grid?.slabs?.length === 1) ? '' : 's'} - {grid?.branches?.length || 0} branches</p>
                                    {canEdit && (
                                        <div className="norms-divisor-field"
                                             title="Divide FY sales by this number for stock-turn target. Empty / 0 = raw FY sales.">
                                            <label htmlFor="stock-turn-divisor">Stock turn</label>
                                            <AppInput layout="inline"
                                                id="stock-turn-divisor"
                                                type="number"
                                                inputMode="numeric"
                                                min="0"
                                                step="1"
                                                value={divisorDraft}
                                                placeholder="Raw"
                                                disabled={divisorSaving || !grid?.product?.id}
                                                onChange={(_value, e) => setDivisorDraft(e.target.value.replace(/[^\d]/g, ''))}
                                                onBlur={saveStockDivisor}
                                                onKeyDown={(e) => {
                                                    if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); }
                                                }}
                                            />
                                            {stockDivisor > 0 && (
                                                <span className="norms-divisor-hint">
                                                    {salesWinLabel} sales &divide; {stockDivisor}
                                                </span>
                                            )}
                                            <a href="/AVG_WEIGHT_HOW_IT_WORKS.html"
                                               target="_blank"
                                               rel="noopener noreferrer"
                                               className="norms-help-btn"
                                               aria-label="How is avg weight calculated? — open guide"
                                               title="How is avg weight calculated? — click to open the full guide">
                                                <IconInfo size={14}/>
                                            </a>
                                        </div>
                                    )}
                                </div>
                                <div className="norms-main-actions">
                                    <div className="norm-type-tabs">
                                        <AppButton variant="ghost" size="sm" type="button"
                                                className={`norm-type-tab ${productTab === 'product' ? 'is-active' : ''}`}
                                                onClick={() => setProductTab('product')}>
                                            Product Norms
                                        </AppButton>
                                        <AppButton variant="ghost" size="sm" type="button"
                                                className={`norm-type-tab ${productTab === 'mfg_type' ? 'is-active' : ''}`}
                                                onClick={() => setProductTab('mfg_type')}>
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
                                    {canEdit && productTab === 'product' && (
                                        <AppButton
                                            variant="secondary"
                                            size="sm"
                                            className="norm-icon-action"
                                            icon={<IconPlus size={12}/>}
                                            onClick={openAddSlab}
                                            aria-label="Add slab"
                                            title="Add slab"
                                        >
                                            Add Slab
                                        </AppButton>
                                    )}
                                    {canEdit && productTab === 'mfg_type' && (
                                        <AppButton
                                            variant="secondary"
                                            size="sm"
                                            className="norm-icon-action"
                                            icon={<IconPlus size={12}/>}
                                            onClick={openAddMfg}
                                            aria-label="Add MFG Type"
                                            title="Add MFG Type"
                                        >
                                            Add MFG Type
                                        </AppButton>
                                    )}
                                    <AppButton
                                        variant="secondary"
                                        size="sm"
                                        className="norm-icon-action"
                                        icon={<IconRotate size={12}/>}
                                        onClick={productTab === 'mfg_type' ? loadMfgGrid : loadGrid}
                                        loading={productTab === 'mfg_type' ? busyMfgGrid : busyGrid}
                                        aria-label="Reload norms"
                                        title="Reload"
                                    >
                                        Reload
                                    </AppButton>
                                    {/* Tab-aware Edit / Cancel / Save: one canonical set for both
                                        Product Norms and MFG Type Norms tabs. The MFG-tab-header used
                                        to render its own copy — that was confusing, so it now only
                                        carries Add MFG Type. */}
                                    {(() => {
                                        const isMfgTab     = productTab === 'mfg_type';
                                        const editing      = isMfgTab ? mfgEditing      : productEditing;
                                        const setEditing   = isMfgTab ? setMfgEditing   : setProductEditing;
                                        const clearDirty   = isMfgTab ? () => setMfgDirty({}) : () => setDirty({});
                                        const activeDirty  = isMfgTab ? mfgDirtyCount   : dirtyCount;
                                        const activeSaving = isMfgTab ? mfgSaving       : saving;
                                        const activeSave   = isMfgTab ? onSaveMfg       : onSave;
                                        return (
                                            <>
                                                {canEdit && !editing && (
                                                    <AppButton
                                                        variant="secondary"
                                                        size="sm"
                                                        className="norm-icon-action"
                                                        icon={<IconEdit size={12}/>}
                                                        onClick={() => setEditing(true)}
                                                        aria-label="Edit norms"
                                                        title="Edit"
                                                    >
                                                        Edit
                                                    </AppButton>
                                                )}
                                                {canEdit && editing && (
                                                    <AppButton
                                                        variant="secondary"
                                                        size="sm"
                                                        className="norm-icon-action"
                                                        icon={<IconX size={12}/>}
                                                        onClick={() => { clearDirty(); setEditing(false); }}
                                                        disabled={activeSaving}
                                                        aria-label="Cancel editing"
                                                        title="Cancel"
                                                    >
                                                        Cancel
                                                    </AppButton>
                                                )}
                                                {canEdit && editing && (
                                                    <AppButton
                                                        variant="primary"
                                                        size="sm"
                                                        className="norm-icon-action"
                                                        icon={<IconCheck size={12}/>}
                                                        onClick={activeSave}
                                                        disabled={!activeDirty || activeSaving}
                                                        loading={activeSaving}
                                                        aria-label={activeSaving ? 'Saving norms' : `Save norms${activeDirty ? ` (${activeDirty})` : ''}`}
                                                        title={activeSaving ? 'Saving...' : `Save${activeDirty ? ` (${activeDirty})` : ''}`}
                                                    >
                                                        {!!activeDirty && <span className="norm-action-badge">{activeDirty}</span>}
                                                    </AppButton>
                                                )}
                                            </>
                                        );
                                    })()}
                                </div>
                            </header>

                            <div className="norm-workflow-note">
                                <p>{canOrder ? 'Norm / shortage → vendor matches. Actual → stock tags.' : 'Actual pieces open showroom stock. Norm targets are reviewed against the selected snapshot.'}</p>
                                {(productTab === 'mfg_type' ? mfgGrid : grid)?.meta?.snapshotDate && <p>Stock snapshot: {prettyDate((productTab === 'mfg_type' ? mfgGrid : grid).meta.snapshotDate)}.</p>}
                                {(productTab === 'mfg_type' ? mfgGrid : grid) && !isCovered() && <p>Missing snapshots show No data, not shortages.</p>}
                                {productTab === 'mfg_type' && <p>Vendor matches use product + slab; manufacturing type is unavailable.</p>}
                            </div>
                            {productTab === 'product' && gridError && <EntityEmptyState title="Could not refresh product norms" hint={gridError}
                                action={<AppButton variant="secondary" onClick={loadGrid}>Retry</AppButton>} />}
                            {productTab === 'product' && busyGrid && !grid && <AsyncContentRegion busy ready={false} className="norms-grid-wrap" minHeight="var(--table-min)" />}

                            {productTab === 'product' && grid && grid.slabs.length === 0 && (
                                <div className="norms-empty">
                                    <p>No weight slabs yet for <b>{activeProduct.name}</b>.</p>
                                    <p>Click <b>Add Slab</b> to define your first weight range (e.g. 0{meta.unit}-10{meta.unit}).</p>
                                </div>
                            )}

                            {productTab === 'product' && grid && grid.slabs.length > 0 && (
                                <>
                                <div className={`norms-grid-wrap ${busyGrid ? 'is-loading-shell' : ''}`} aria-busy={busyGrid || undefined}>
                                    <div className="norms-mobile-view">
                                        {mobileBranches.length > 0 && (
                                            <>
                                                <div className="mobile-branch-switch">
                                                    <label htmlFor="product-norm-branch">Showroom</label>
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
                                                        const bMetric = metricTotal('byBranch', branch.id, bAct);
                                                        const bSales = salesTotal('byBranch', branch.id);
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
                                                                    <span><em>Norm</em>{fmtN(bNorm)}</span>
                                                                    <span><em>Actual</em>{isCovered(branch.id) ? fmtN(bAct) : 'No data'}</span>
                                                                    <span className={isCovered(branch.id) ? diffClass(bDiff) : ''}><em>Diff</em>{isCovered(branch.id) ? diffFmt(bDiff) : 'No data'}</span>
                                                                </div>
                                                                {bOpen && (
                                                                <div className="mobile-norm-list">
                                                                    {grid.slabs.map((s) => {
                                                                        const key = `${s.id}-${branch.id}`;
                                                                        const isDirty = dirty[key] !== undefined;
                                                                        const normV = Number(getCell(s.id, branch.id)) || 0;
                                                                        const actV = getActual(s.id, branch.id);
                                                                        const actMetric = getActualMetric(s.id, branch.id);
                                                                        const salesMetric = getSalesMetric(s.id, branch.id);
                                                                        const diffV = actV - normV;
                                                                        return (
                                                                            <article key={s.id} className={`mobile-norm-card ${isDirty ? 'is-dirty' : ''}`}>
                                                                                <div className="mobile-norm-card-head">
                                                                                    <div>
                                                                                        <span className="mobile-norm-kicker">Weight slab ({meta.unit})</span>
                                                                                        <strong>{Number(s.min_weight)} - {Number(s.max_weight)}</strong>
                                                                                    </div>
                                                                                    {canEdit && mobileBranchId !== ALL_BRANCHES && (
                                                                                        <div className="mobile-norm-actions">
                                                                                            <AppButton variant="ghost" size="sm" type="button" className="np-icon"
                                                                                                    onClick={() => openEditSlab(s)} aria-label="Edit slab">
                                                                                                <IconEdit size={11}/>
                                                                                            </AppButton>
                                                                                            <AppButton variant="ghost" size="sm" type="button" className="np-icon danger"
                                                                                                    onClick={() => setConfirmDel({ open: true, kind: 'slab', row: s })}
                                                                                                    aria-label="Delete slab">
                                                                                                <IconTrash size={11}/>
                                                                                            </AppButton>
                                                                                        </div>
                                                                                    )}
                                                                                </div>
                                                                                <div className="mobile-norm-decision">
                                                                                    {renderNormDecisionCards({
                                                                                        slab: s,
                                                                                        branch,
                                                                                        normV,
                                                                                        actV,
                                                                                        actMetric,
                                                                                        salesMetric,
                                                                                        diffV,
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
                                                <th className="ng-slab-col">Weight Slab ({meta.unit})</th>
                                                {grid.branches.map((b) => (
                                                    <th key={b.id} className="ng-branch">
                                                        <span className="ng-branch-code">{b.code}</span>
                                                        <span className="ng-branch-name">{b.name}</span>
                                                    </th>
                                                ))}
                                                <th className="ng-total-col">Total</th>
                                                <th className="ng-action-col">Actions</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {grid.slabs.map((s) => {
                                                const rowNorm = totals.norm.bySlab[s.id]   || 0;
                                                const rowAct  = totals.actual.bySlab[s.id] || 0;
                                                const rowDiff = rowAct - rowNorm;
                                                const rowMetric = metricTotal('bySlab', s.id, rowAct);
                                                const rowSales = salesTotal('bySlab', s.id);
                                                return (
                                                <tr key={s.id}>
                                                    <td className="ng-slab">
                                                        <span className="ng-slab-range">{Number(s.min_weight)} - {Number(s.max_weight)}</span>
                                                        {slabAvg(s) !== null ? (
                                                            <span className="ng-slab-avg"
                                                                  title={`Avg weight (stored on the slab) = ${fmtD(slabAvg(s), 2)} ${meta.unit}`}>
                                                                avg {fmtD(slabAvg(s), 2)} {meta.unit}
                                                            </span>
                                                        ) : (
                                                            <span className="ng-slab-avg"
                                                                  style={{ color: '#a4302a' }}
                                                                  title="Avg weight not set. Edit this slab to add an Avg weight.">
                                                                avg — not set
                                                            </span>
                                                        )}
                                                    </td>
                                                    {grid.branches.map((b) => {
                                                        const key     = `${s.id}-${b.id}`;
                                                        const isDirty = dirty[key] !== undefined;
                                                        const normV   = Number(getCell(s.id, b.id)) || 0;
                                                        const actV    = getActual(s.id, b.id);
                                                        const actMetric = getActualMetric(s.id, b.id);
                                                        const salesMetric = getSalesMetric(s.id, b.id);
                                                        const diffV   = actV - normV;
                                                        return (
                                                            <td key={b.id} className={`ng-cell ${isDirty ? 'is-dirty' : ''} ${editingProduct ? '' : 'is-readonly'}`}>
                                                                {renderNormDecisionCards({
                                                                    slab: s,
                                                                    branch: b,
                                                                    normV,
                                                                    actV,
                                                                    actMetric,
                                                                    salesMetric,
                                                                    diffV,
                                                                })}
                                                            </td>
                                                        );
                                                    })}
                                                    <td className="ng-total ng-total-decision">
                                                        {renderNormDecisionCards({
                                                            slab: s,
                                                            normV: rowNorm,
                                                            actV: rowAct,
                                                            actMetric: rowMetric,
                                                            salesMetric: rowSales,
                                                            diffV: rowDiff,
                                                            editable: false,
                                                            drillTitle: `${Number(s.min_weight)}-${Number(s.max_weight)}${meta.unit} actual stock`,
                                                            normWeightOverride: totals.normWt.bySlab[s.id],
                                                        })}
                                                    </td>
                                                    <td className="ng-action">
                                                        {canEdit && (
                                                            <>
                                                                <AppButton variant="ghost" size="sm" type="button" className="np-icon"
                                                                        onClick={() => openEditSlab(s)} aria-label="Edit slab">
                                                                    <IconEdit size={11}/>
                                                                </AppButton>
                                                                <AppButton variant="ghost" size="sm" type="button" className="np-icon danger"
                                                                        onClick={() => setConfirmDel({ open: true, kind: 'slab', row: s })}
                                                                        aria-label="Delete slab">
                                                                    <IconTrash size={11}/>
                                                                </AppButton>
                                                            </>
                                                        )}
                                                    </td>
                                                </tr>
                                            );})}
                                            <tr className="ng-totals-row">
                                                <td className="ng-slab"><strong>TOTAL</strong></td>
                                                {grid.branches.map((b) => {
                                                    const n = totals.norm.byBranch[b.id]   || 0;
                                                    const a = totals.actual.byBranch[b.id] || 0;
                                                    const d = a - n;
                                                    const totalMetric = metricTotal('byBranch', b.id, a);
                                                    const totalSales = salesTotal('byBranch', b.id);
                                                    return (
                                                        <td key={b.id} className="ng-total ng-total-decision">
                                                            {renderNormDecisionCards({
                                                                branch: b,
                                                                normV: n,
                                                                actV: a,
                                                                actMetric: totalMetric,
                                                                salesMetric: totalSales,
                                                                diffV: d,
                                                                editable: false,
                                                                drillTitle: `${b.code} actual stock`,
                                                                normWeightOverride: totals.normWt.byBranch[b.id],
                                                            })}
                                                        </td>
                                                    );
                                                })}
                                                <td className="ng-grand ng-total-decision">
                                                    {renderNormDecisionCards({
                                                        normV: totals.norm.grand,
                                                        actV: totals.actual.grand,
                                                        actMetric: grid?.actualMetricTotals?.grand,
                                                        salesMetric: grid?.sales3mTotals?.grand,
                                                        diffV: totals.actual.grand - totals.norm.grand,
                                                        editable: false,
                                                        drillTitle: `${activeProduct.name} actual stock`,
                                                        normWeightOverride: totals.normWt.grand,
                                                    })}
                                                </td>
                                                <td />
                                            </tr>
                                        </tbody>
                                    </table>
                                </div>
                                </>
                            )}

                            {/* ─── MFG Type Norms tab content ─── */}
                            {productTab === 'mfg_type' && (
                                <div className="mfg-tab">
                                    {mfgError && <EntityEmptyState title="Could not refresh MFG norms" hint={mfgError}
                                        action={<AppButton variant="secondary" onClick={loadMfgGrid}>Retry</AppButton>} />}
                                    {busyMfgGrid && !mfgGrid && <AsyncContentRegion busy ready={false} className="norms-grid-wrap" minHeight="var(--table-min)" />}

                                    {mfgGrid && (mfgGrid.slabs || []).length === 0 && (
                                        <div className="norms-empty">
                                            No weight slabs on this product yet. Add slabs in <b>Product Norms</b> tab first.
                                        </div>
                                    )}

                                    {mfgGrid && (mfgGrid.mfgTypes || []).length === 0 && (mfgGrid.slabs || []).length > 0 && (
                                        <div className="norms-empty">
                                            No MFG types yet for <b>{activeProduct.name}</b>.
                                            {canEdit && <> Click <b>Add MFG Type</b> to start.</>}
                                        </div>
                                    )}

                                    {mfgGrid && (mfgGrid.mfgTypes || []).length > 0 && (mfgGrid.slabs || []).length > 0 && (
                                        <div className={`norms-grid-wrap ${busyMfgGrid ? 'is-loading-shell' : ''}`} aria-busy={busyMfgGrid || undefined}>
                                            <div className="norms-mobile-view mfg-mobile-view">
                                                {mobileBranches.length > 0 && (
                                                    <>
                                                        <div className="mobile-branch-switch">
                                                            <label htmlFor="mfg-norm-branch">Showroom</label>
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
                                                                const bNorm = mfgMobileTotals.norm.byBranch[branch.id] || 0;
                                                                const bAct = mfgMobileTotals.actual.byBranch[branch.id] || 0;
                                                                const bDiff = bAct - bNorm;
                                                                const bOpen = !!openMobBranch[`mfg-${branch.id}`];
                                                                return (
                                                                    <section key={branch.id} className={`mobile-branch-group ${bOpen ? 'is-open' : ''}`}>
                                                                        <AppButton variant="ghost" size="sm" contentLayout="grid" type="button"
                                                                                className="mobile-branch-group-head mobile-branch-toggle"
                                                                                aria-expanded={bOpen}
                                                                                onClick={() => toggleMobBranch(`mfg-${branch.id}`)}>
                                                                            <div>
                                                                                <span>Branch</span>
                                                                                <strong>{branch.code} - {branch.name}</strong>
                                                                            </div>
                                                                            <span className="mobile-branch-chev" aria-hidden>
                                                                                <IconExpand open={bOpen} />
                                                                            </span>
                                                                        </AppButton>
                                                                        <div className="mobile-norm-total is-branch">
                                                                            <span><em>Norm</em>{fmtN(bNorm)}</span>
                                                                            <span><em>Actual</em>{isCovered(branch.id) ? fmtN(bAct) : 'No data'}</span>
                                                                            <span className={isCovered(branch.id) ? diffClass(bDiff) : ''}><em>Diff</em>{isCovered(branch.id) ? diffFmt(bDiff) : 'No data'}</span>
                                                                        </div>

                                                                        {bOpen && (
                                                                        <>
                                                                        <div className="mobile-mfg-type-list">
                                                                            {mfgGrid.mfgTypes.map((mfg) => {
                                                                                let mfgNorm = 0;
                                                                                let mfgAct = 0;
                                                                                for (const s of mfgGrid.slabs) {
                                                                                    mfgNorm += Number(getMfgCell(mfg.id, s.id, branch.id)) || 0;
                                                                                    mfgAct += getMfgActual(mfg.id, s.id, branch.id);
                                                                                }
                                                                                const mfgDiff = mfgAct - mfgNorm;
                                                                                const mfgKey = `${branch.id}-${mfg.id}`;
                                                                                const mOpen = !!openMobMfg[mfgKey];
                                                                                return (
                                                                                    <section key={mfg.id} className={`mobile-mfg-type ${mOpen ? 'is-open' : ''}`}>
                                                                                        <AppButton variant="ghost" size="sm" contentLayout="grid" type="button"
                                                                                                className="mobile-mfg-type-toggle"
                                                                                                aria-expanded={mOpen}
                                                                                                onClick={() => toggleMobMfg(mfgKey)}>
                                                                                            <div>
                                                                                                <span>MFG Type</span>
                                                                                                <strong>{mfg.name}</strong>
                                                                                            </div>
                                                                                            <span className="mobile-branch-chev" aria-hidden>
                                                                                                <IconExpand open={mOpen} />
                                                                                            </span>
                                                                                        </AppButton>
                                                                                        {mOpen && (
                                                                                        <>
                                                                                        <div className="mobile-norm-total is-branch">
                                                                                            <span><em>Norm</em>{fmtN(mfgNorm)}</span>
                                                                                            <span><em>Actual</em>{isCovered(branch.id) ? fmtN(mfgAct) : 'No data'}</span>
                                                                                            <span className={isCovered(branch.id) ? diffClass(mfgDiff) : ''}><em>Diff</em>{isCovered(branch.id) ? diffFmt(mfgDiff) : 'No data'}</span>
                                                                                        </div>
                                                                                        <div className="mobile-norm-list">
                                                                                            {mfgGrid.slabs.map((s) => {
                                                                                                const key = `${mfg.id}-${s.id}-${branch.id}`;
                                                                                                const isDirty = mfgDirty[key] !== undefined;
                                                                                                const normV = Number(getMfgCell(mfg.id, s.id, branch.id)) || 0;
                                                                                                const actV = getMfgActual(mfg.id, s.id, branch.id);
                                                                                                const diffV = actV - normV;
                                                                                                return (
                                                                                                    <article key={s.id} className={`mobile-norm-card ${isDirty ? 'is-dirty' : ''}`}>
                                                                                                        <div className="mobile-norm-card-head">
                                                                                                            <div>
                                                                                                                <span className="mobile-norm-kicker">Weight slab ({meta.unit})</span>
                                                                                                                <strong>{Number(s.min_weight)} - {Number(s.max_weight)}</strong>
                                                                                                            </div>
                                                                                                        </div>
                                                                                                                                                                        <div className="mobile-norm-decision">
                                                                                                            {renderNormDecisionCards({
                                                                                                                slab: s, branch, normV, actV, diffV, mfgName: mfg.name,
                                                                                                                actMetric: isDiamondNorm
                                                                                                                    ? { pcs: actV, carat: getMfgActualWeight(mfg.id, s.id, branch.id) }
                                                                                                                    : { pcs: actV, netWeight: getMfgActualWeight(mfg.id, s.id, branch.id) },
                                                                                                                salesMetric: getMfgSales(mfg.id, s.id, branch.id),
                                                                                                                normInputValue: getMfgCell(mfg.id, s.id, branch.id),
                                                                                                                onNormInputChange: (value) => setMfgCell(mfg.id, s.id, branch.id, value),
                                                                                                                avgOverride: getMfgAvgWeight(mfg.id, s.id, branch.id),
                                                                                                                editingOverride: editingMfg,
                                                                                                            })}
                                                                                                        </div>
                                                                                                    </article>
                                                                                                );
                                                                                            })}
                                                                                        </div>
                                                                                        </>
                                                                                        )}
                                                                                    </section>
                                                                                );
                                                                            })}
                                                                        </div>

                                                                        {(() => {
                                                                            const cOpen = !!openMobChecks[branch.id];
                                                                            let offCount = 0;
                                                                            for (const s of mfgGrid.slabs) {
                                                                                const sum = mfgSums[s.id]?.[branch.id] || 0;
                                                                                const parent = getParentNorm(s.id, branch.id);
                                                                                if (parent !== 0 && sum - parent !== 0) offCount += 1;
                                                                            }
                                                                            const status = offCount === 0 ? 'ok' : 'off';
                                                                            return (
                                                                            <section className={`mobile-mfg-checks-card ${cOpen ? 'is-open' : ''} is-${status}`}>
                                                                                <AppButton variant="ghost" size="sm" contentLayout="grid" type="button"
                                                                                        className="mobile-mfg-checks-toggle"
                                                                                        aria-expanded={cOpen}
                                                                                        onClick={() => toggleMobChecks(branch.id)}>
                                                                                    <div>
                                                                                        <span>Check</span>
                                                                                        <strong>VS Product Norm</strong>
                                                                                    </div>
                                                                                    <span className={`mobile-mfg-checks-badge is-${status}`}>
                                                                                        {status === 'ok' ? 'All match' : `${offCount} off`}
                                                                                    </span>
                                                                                    <span className="mobile-branch-chev" aria-hidden>
                                                                                        <IconExpand open={cOpen} />
                                                                                    </span>
                                                                                </AppButton>
                                                                                {cOpen && (
                                                                                <div className="mobile-mfg-checks-list">
                                                                                    {mfgGrid.slabs.map((s) => {
                                                                                        const sum = mfgSums[s.id]?.[branch.id] || 0;
                                                                                        const parent = getParentNorm(s.id, branch.id);
                                                                                        const delta = sum - parent;
                                                                                        const cls = parent === 0
                                                                                            ? 'is-zero'
                                                                                            : (delta === 0 ? 'is-pos' : (delta > 0 ? 'is-neg' : 'is-warn'));
                                                                                        return (
                                                                                            <div key={s.id} className={`mobile-mfg-check ${cls}`}>
                                                                                                <strong>{Number(s.min_weight)} - {Number(s.max_weight)}</strong>
                                                                                                <span className="mobile-mfg-check-vals">
                                                                                                    <em className="sum">{fmtN(sum)}</em>
                                                                                                    <em className="sep">/</em>
                                                                                                    <em className="parent">{fmtN(parent)}</em>
                                                                                                </span>
                                                                                                {delta !== 0 && parent !== 0 && (
                                                                                                    <span className="mobile-mfg-check-delta">{delta > 0 ? '+' : ''}{fmtN(delta)}</span>
                                                                                                )}
                                                                                            </div>
                                                                                        );
                                                                                    })}
                                                                                </div>
                                                                                )}
                                                                            </section>
                                                                            );
                                                                        })()}
                                                                        </>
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
                                                        <th className="ng-slab-col">MFG Type / Weight Slab ({meta.unit})</th>
                                                        {mfgGrid.branches.map((b) => (
                                                            <th key={b.id} className="ng-branch">
                                                                <span className="ng-branch-code">{b.code}</span>
                                                                <span className="ng-branch-name">{b.name}</span>
                                                            </th>
                                                        ))}
                                                        <th className="ng-total-col">Total</th>
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    {mfgGrid.mfgTypes.map((mfg) => (
                                                        <Fragment key={mfg.id}>
                                                            <tr className="mfg-group-row">
                                                                <td className="ng-slab mfg-group-label">
                                                                    <strong>{mfg.name}</strong>
                                                                    <span>Total per branch</span>
                                                                </td>
                                                                {mfgGrid.branches.map((b) => {
                                                                    const branchTotal = mfgTypeTotals[mfg.id]?.byBranch?.[b.id] || { norm: 0, actual: 0, actualWt: 0, diff: 0 };
                                                                    return (
                                                                        <td key={b.id} className="ng-total ng-total-decision mfg-group-total mfg-group-branch-total">
                                                                            {renderNormDecisionCards({
                                                                                slab: null,
                                                                                normV: branchTotal.norm,
                                                                                actV: branchTotal.actual,
                                                                                actMetric: isDiamondNorm
                                                                                    ? { pcs: branchTotal.actual, netWeight: 0,                  carat: branchTotal.actualWt }
                                                                                    : { pcs: branchTotal.actual, netWeight: branchTotal.actualWt, carat: 0 },
                                                                                salesMetric: getMfgSalesByBranch(mfg.id, b.id),
                                                                                diffV: branchTotal.diff,
                                                                                editable: false,
                                                                                drillTitle: `MFG ${mfg.name || ''} · ${b.code || ''} total`,
                                                                                avgOverride: null,
                                                                            })}
                                                                        </td>
                                                                    );
                                                                })}
                                                                <td className="ng-total ng-total-decision mfg-group-total">
                                                                    {renderNormDecisionCards({
                                                                        slab: null,
                                                                        normV: mfgTypeTotals[mfg.id]?.norm || 0,
                                                                        actV: mfgTypeTotals[mfg.id]?.actual || 0,
                                                                        actMetric: isDiamondNorm
                                                                            ? { pcs: mfgTypeTotals[mfg.id]?.actual || 0, netWeight: 0,                                       carat: mfgTypeTotals[mfg.id]?.actualWt || 0 }
                                                                            : { pcs: mfgTypeTotals[mfg.id]?.actual || 0, netWeight: mfgTypeTotals[mfg.id]?.actualWt || 0, carat: 0 },
                                                                        salesMetric: getMfgSalesTotal(mfg.id),
                                                                        diffV: mfgTypeTotals[mfg.id]?.diff || 0,
                                                                        editable: false,
                                                                        drillTitle: `MFG ${mfg.name || ''} grand total`,
                                                                        avgOverride: null,
                                                                    })}
                                                                </td>
                                                            </tr>
                                                            {mfgGrid.slabs.map((s) => {
                                                                let rowNorm = 0;
                                                                let rowAct = 0;
                                                                let rowActWt = 0;
                                                                return (
                                                                <tr key={`${mfg.id}-${s.id}`}>
                                                                    <td className="ng-slab">
                                                                        <span className="ng-slab-range">
                                                                            {Number(s.min_weight)} - {Number(s.max_weight)}
                                                                        </span>
                                                                        {slabAvg(s) !== null ? (
                                                                            <span className="ng-slab-avg"
                                                                                  title={`Avg weight = ${fmtD(slabAvg(s), 2)} ${meta.unit}`}>
                                                                                avg {fmtD(slabAvg(s), 2)} {meta.unit}
                                                                            </span>
                                                                        ) : (
                                                                            <span className="ng-slab-avg"
                                                                                  style={{ color: '#a4302a' }}
                                                                                  title="Avg weight not set. Edit this slab to add an Avg weight.">
                                                                                avg — not set
                                                                            </span>
                                                                        )}
                                                                    </td>
                                                                    {mfgGrid.branches.map((b) => {
                                                                        const k = `${mfg.id}-${s.id}-${b.id}`;
                                                                        const isDirty = mfgDirty[k] !== undefined;
                                                                        const normV = Number(getMfgCell(mfg.id, s.id, b.id)) || 0;
                                                                        const actV  = getMfgActual(mfg.id, s.id, b.id);
                                                                        const actWt = getMfgActualWeight(mfg.id, s.id, b.id);
                                                                        const diffV = actV - normV;
                                                                        rowNorm   += normV;
                                                                        rowAct    += actV;
                                                                        rowActWt  += actWt;
                                                                        return (
                                                                            <td key={b.id} className={`ng-cell ${isDirty ? 'is-dirty' : ''} ${editingMfg ? '' : 'is-readonly'}`}>
                                                                                {renderNormDecisionCards({
                                                                                    slab: s,
                                                                                    branch: b,
                                                                                    normV,
                                                                                    actV,
                                                                                    /* Backend now returns SUM(weight) per (mfg,
                                                                                       slab, branch). For diamond the column is
                                                                                       Carat; otherwise NW. We populate the
                                                                                       appropriate key so the right-side card
                                                                                       picks up the same unit. */
                                                                                    actMetric: isDiamondNorm
                                                                                        ? { pcs: actV, netWeight: 0,    carat: actWt }
                                                                                        : { pcs: actV, netWeight: actWt, carat: 0   },
                                                                                    salesMetric: getMfgSales(mfg.id, s.id, b.id),
                                                                                    diffV,
                                                                                    editable: true,
                                                                                    drillTitle: `${b.code || ''} ${Number(s.min_weight)}-${Number(s.max_weight)}${meta.unit} MFG ${mfg.name || ''} stock`,
                                                                                    /* Override defaults so the cell wires up to
                                                                                       MFG-specific value/setter/avg accessors. */
                                                                                    normInputValue: getMfgCell(mfg.id, s.id, b.id),
                                                                                    onNormInputChange: (val) => setMfgCell(mfg.id, s.id, b.id, val),
                                                                                    avgOverride: getMfgAvgWeight(mfg.id, s.id, b.id),
                                                                                    editingOverride: editingMfg,
                                                                                    mfgName: mfg.name,
                                                                                    onDrillOverride: null,
                                                                                })}
                                                                            </td>
                                                                        );
                                                                    })}
                                                                    <td className="ng-total ng-total-decision">
                                                                        {renderNormDecisionCards({
                                                                            slab: s,
                                                                            normV: rowNorm,
                                                                            actV: rowAct,
                                                                            actMetric: isDiamondNorm
                                                                                ? { pcs: rowAct, netWeight: 0,        carat: rowActWt }
                                                                                : { pcs: rowAct, netWeight: rowActWt, carat: 0        },
                                                                            salesMetric: getMfgSalesBySlab(mfg.id, s.id),
                                                                            diffV: rowAct - rowNorm,
                                                                            editable: false,
                                                                            drillTitle: `MFG ${mfg.name || ''} ${Number(s.min_weight)}-${Number(s.max_weight)}${meta.unit} total`,
                                                                            avgOverride: null,
                                                                        })}
                                                                    </td>
                                                                </tr>
                                                                );
                                                            })}
                                                        </Fragment>
                                                    ))}

                                                    <tr className="mfg-compare-head">
                                                        <td className="ng-slab"><strong>Check</strong></td>
                                                        <td className="mfg-compare-title" colSpan={mfgGrid.branches.length + 1}>
                                                            <strong>MFG total vs product norm</strong>
                                                            <span>Each cell shows MFG total, product norm, and balance.</span>
                                                        </td>
                                                    </tr>
                                                    {mfgGrid.slabs.map((s) => {
                                                        let sumNorm = 0;
                                                        let sumParent = 0;
                                                        return (
                                                        <tr key={`sum-${s.id}`} className="mfg-sum-row">
                                                            <td className="ng-slab" style={{ fontSize: 11 }}>
                                                                <span className="mfg-sum-slab">
                                                                    <em>Slab</em>
                                                                    {Number(s.min_weight)} - {Number(s.max_weight)}
                                                                </span>
                                                            </td>
                                                            {mfgGrid.branches.map((b) => {
                                                                const sum = mfgSums[s.id]?.[b.id] || 0;
                                                                const parent = getParentNorm(s.id, b.id);
                                                                sumNorm += sum;
                                                                sumParent += parent;
                                                                const delta = sum - parent;
                                                                const compareClass = parent === 0
                                                                    ? 'is-zero'
                                                                    : (delta === 0 ? 'is-zero' : (delta > 0 ? 'is-neg' : 'is-warn'));
                                                                return (
                                                                    <td key={b.id} className="mfg-sum-cell"
                                                                        title={parent === 0
                                                                            ? 'No product norm set'
                                                                            : delta === 0 ? 'Matches product norm'
                                                                                : delta > 0 ? `Over by ${delta}` : `Under by ${Math.abs(delta)} (suggest +${Math.abs(delta)})`}>
                                                                        <div className="ng-stack mfg-compare-stack">
                                                                            <span className="ng-stack-norm-ro">{fmtN(sum)}</span>
                                                                            <span className="mfg-parent-pill">{fmtN(parent)}</span>
                                                                            <span className={`ng-stack-diff ${compareClass}`}>
                                                                                {delta === 0 ? 'Match' : diffFmt(delta)}
                                                                            </span>
                                                                        </div>
                                                                    </td>
                                                                );
                                                            })}
                                                            <td className="ng-grand mfg-sum-cell">
                                                                <div className="ng-stack mfg-compare-stack">
                                                                    <span className="ng-stack-norm-ro">{fmtN(sumNorm)}</span>
                                                                    <span className="mfg-parent-pill">{fmtN(sumParent)}</span>
                                                                    <span className={`ng-stack-diff ${
                                                                        sumParent === 0
                                                                            ? 'is-zero'
                                                                            : (sumNorm - sumParent === 0 ? 'is-zero' : (sumNorm - sumParent > 0 ? 'is-neg' : 'is-warn'))
                                                                    }`}>
                                                                        {sumNorm - sumParent === 0 ? 'Match' : diffFmt(sumNorm - sumParent)}
                                                                    </span>
                                                                </div>
                                                            </td>
                                                        </tr>
                                                        );
                                                    })}
                                                </tbody>
                                            </table>
                                        </div>
                                    )}
                                </div>
                            )}
                        </>
                    ) : (
                        <div className="norms-empty norms-empty-center">
                            <h3>Select a {typeLabel.toLowerCase()}</h3>
                            <p>Pick a {meta.label} {typeLabel.toLowerCase()} from the left to set its weight-slab norms,
                               or add a new one to get started.</p>
                            {canEdit && (
                                <AppButton variant="primary" size="sm" type="submit" className="btn btn-primary" onClick={openAddProduct}
                                        style={{ marginTop: 12, padding: '11px 18px' }}>
                                    <IconPlus size={13}/> Add First {typeLabel}
                                </AppButton>
                            )}
                        </div>
                    )}
                </section>
            </div>

            {/* ─── Product Add/Edit Drawer ─── */}
            <FormDrawer
                open={productDrawer.open}
                title={productDrawer.editing
                    ? `Edit ${typeLabel}`
                    : `Add ${meta.label} ${typeLabel}s`}
                sub={productDrawer.editing
                    ? `Rename this ${typeLabel.toLowerCase()}.`
                    : (normType === 'mfg_type'
                        ? `Type ${meta.label} MFG-Type names below. One or more, comma or newline separated.`
                        : 'Pick one or more products from your stock data, or type names manually below.')}
                onClose={closeProductDrawer}
                footer={
                    <>
                        <AppButton variant="ghost" size="sm" type="submit" className="btn btn-ghost" onClick={closeProductDrawer}
                                style={{ padding: '11px 22px', fontSize: 12 }}>
                            <IconX size={13}/> Cancel
                        </AppButton>
                        <AppButton variant="primary" size="sm" type="submit" className="btn btn-primary" onClick={submitProduct}
                                style={{ padding: '11px 22px', fontSize: 12 }}>
                            <IconCheck size={13}/> {productDrawer.editing
                                ? 'Save'
                                : `Add ${
                                    (productForm.selected?.length || 0) +
                                    (productForm.manual || '').split(/[,\n]/).map((s) => s.trim()).filter(Boolean).length
                                }`}
                        </AppButton>
                    </>
                }
            >
                <form onSubmit={submitProduct} className="drawer-form" noValidate>
                    {productDrawer.editing ? (
                        /* ─── EDIT: simple rename ────────────────────────── */
                        <label className="d-field">
                            <span>Product name</span>
                            <AppInput layout="inline" type="text" autoFocus
                                   value={productForm.name}
                                   onChange={(_value, e) => {
                                       setProductForm({ ...productForm, name: e.target.value });
                                       if (productErr.name) setProductErr({});
                                   }}
                                   placeholder="e.g. Bangle Gents" />
                            {productErr.name && <em>{productErr.name}</em>}
                        </label>
                    ) : (
                        /* ─── ADD: multi-select from stock + manual entry ── */
                        <>
                            <div className="d-field">
                                <span>
                                    Pick {meta.label} {typeLabel.toLowerCase()}
                                    {typeLabel.toLowerCase().endsWith('s') ? '' : 's'} from stock data
                                </span>
                                <SearchableSelect
                                    multi
                                    value={productForm.selected}
                                    onChange={(v) => {
                                        setProductForm({ ...productForm, selected: v });
                                        if (productErr.selected) setProductErr({});
                                    }}
                                    options={suggestions.map((s) => ({ value: s, label: s }))}
                                    placeholder={busySugg
                                        ? 'Loading...'
                                        : `Search stock ${typeLabel.toLowerCase()}s...`}
                                />
                                <p style={{
                                    marginTop: 8, fontFamily: 'var(--font)', fontSize: 11,
                                    color: 'var(--text-muted)', lineHeight: 1.5,
                                }}>
                                    {busySugg
                                        ? `Fetching unique ${typeLabel.toLowerCase()} names from stock data...`
                                        : suggestions.length === 0
                                            ? (suggCol
                                                ? <>No <b>new</b> {meta.label} {typeLabel.toLowerCase()}s auto-detected
                                                   {' '}(from column <code>{suggCol}</code>). Either all are already added,
                                                   or the column is empty for this category.</>
                                                : <>Could not detect a <b>{typeLabel}</b> column in stock data.
                                                   {normType === 'mfg_type' && ' Looking for: MFG, MFG_Type, Manufacturer, Maker, Brand.'}
                                                   {' '}Type names manually below.</>)
                                        : <>{suggestions.length} unique {typeLabel.toLowerCase()}{suggestions.length === 1 ? '' : 's'} found
                                            {suggCol ? <> (from column <code>{suggCol}</code>)</> : null}.</>}
                                </p>
                            </div>

                            <div className="d-field" style={{ marginTop: 12 }}>
                                <span>OR type {typeLabel.toLowerCase()} names manually</span>
                                <AppTextarea aria-label={`OR type ${typeLabel.toLowerCase()} names manually`}
                                    value={productForm.manual}
                                    onChange={(_value, e) => {
                                        setProductForm({ ...productForm, manual: e.target.value });
                                        if (productErr.selected) setProductErr({});
                                    }}
                                    placeholder={normType === 'mfg_type'
                                        ? 'Comma or newline separated. e.g. Casting, Jhumka Wala, Machine Cut'
                                        : 'Comma or newline separated. e.g. Baby Bangle, Bangle Gents'}
                                    rows={3}
                                />
                                {productErr.selected && <em>{productErr.selected}</em>}
                            </div>
                        </>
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
                        <AppButton variant="ghost" size="sm" type="submit" className="btn btn-ghost" onClick={closeSlabDrawer}
                                disabled={savingSlabs}
                                style={{ padding: '11px 22px', fontSize: 12 }}>
                            <IconX size={13}/> Cancel
                        </AppButton>
                        <AppButton variant="primary" size="sm" type="submit" className="btn btn-primary" onClick={submitSlab}
                                disabled={savingSlabs}
                                style={{ padding: '11px 22px', fontSize: 12 }}>
                            <IconCheck size={13}/>
                            {savingSlabs
                                ? 'Saving...'
                                : (slabDrawer.editing ? 'Save' : `Save ${slabRows.length} Slab${slabRows.length === 1 ? '' : 's'}`)}
                        </AppButton>
                    </>
                }
            >
                <form onSubmit={submitSlab} className="drawer-form" noValidate>
                    {slabDrawer.editing ? (
                        <>
                            {/* Edit mode reuses the Add-mode horizontal row
                                so users see Min · Max · Avg side-by-side in
                                a single compact card. No idx / no delete
                                button since this is a single-slab edit. */}
                            <div className="slab-rows">
                                <div className="slab-row slab-row-edit">
                                    <div className={`slab-row-field ${slabErr.min_weight ? 'is-err' : ''}`}>
                                        <span>Min ({meta.unit})</span>
                                        <AppInput layout="inline" aria-label="Minimum weight" type="number" step="0.001" min="0"
                                               inputMode="decimal"
                                               autoFocus
                                               value={slabForm.min_weight}
                                               onChange={(_value, e) => {
                                                   setSlabForm({ ...slabForm, min_weight: e.target.value });
                                                   if (slabErr.min_weight) setSlabErr({ ...slabErr, min_weight: null });
                                               }}
                                               placeholder="0" />
                                    </div>
                                    <div className="slab-row-sep">to</div>
                                    <div className={`slab-row-field ${slabErr.max_weight ? 'is-err' : ''}`}>
                                        <span>Max ({meta.unit})</span>
                                        <AppInput layout="inline" aria-label="Maximum weight" type="number" step="0.001" min="0"
                                               inputMode="decimal"
                                               value={slabForm.max_weight}
                                               onChange={(_value, e) => {
                                                   setSlabForm({ ...slabForm, max_weight: e.target.value });
                                                   if (slabErr.max_weight) setSlabErr({ ...slabErr, max_weight: null });
                                               }}
                                               placeholder="10" />
                                    </div>
                                    <div className={`slab-row-field ${slabErr.avg_weight ? 'is-err' : ''}`}>
                                        <span>Avg ({meta.unit})</span>
                                        <AppInput layout="inline" aria-label="Average weight" type="number" step="0.001" min="0"
                                               inputMode="decimal"
                                               value={slabForm.avg_weight}
                                               onChange={(_value, e) => {
                                                   setSlabForm({ ...slabForm, avg_weight: e.target.value });
                                                   if (slabErr.avg_weight) setSlabErr({ ...slabErr, avg_weight: null });
                                               }}
                                               placeholder="4" />
                                    </div>
                                </div>
                            </div>
                            {(slabErr.min_weight || slabErr.max_weight || slabErr.avg_weight) && (
                                <p className="slab-row-errmsg">
                                    {slabErr.min_weight || slabErr.max_weight || slabErr.avg_weight}
                                </p>
                            )}
                            <p style={{
                                marginTop: 10,
                                fontFamily: 'var(--font)',
                                fontSize: 11,
                                color: 'var(--text-muted)',
                                lineHeight: 1.5,
                            }}>
                                All three fields are required — only numbers allowed. The Avg drives
                                Norm Weight (<b>norm pcs × avg</b>) on every cell of this slab.
                            </p>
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
                                                <AppInput layout="inline" aria-label={`Slab ${idx + 1} minimum weight`} type="number" step="0.001" min="0"
                                                       inputMode="decimal"
                                                       autoFocus={idx === slabRows.length - 1}
                                                       value={r.min_weight}
                                                       onChange={(_value, e) => updateSlabRow(idx, 'min_weight', e.target.value)}
                                                       placeholder="0" />
                                            </div>
                                            <div className="slab-row-sep">to</div>
                                            <div className={`slab-row-field ${err.max_weight ? 'is-err' : ''}`}>
                                                <span>Max ({meta.unit})</span>
                                                <AppInput layout="inline" aria-label={`Slab ${idx + 1} maximum weight`} type="number" step="0.001" min="0"
                                                       inputMode="decimal"
                                                       value={r.max_weight}
                                                       onChange={(_value, e) => updateSlabRow(idx, 'max_weight', e.target.value)}
                                                       placeholder={String((idx + 1) * 5)} />
                                            </div>
                                            <div className={`slab-row-field ${err.avg_weight ? 'is-err' : ''}`}>
                                                <span>Avg ({meta.unit})</span>
                                                <AppInput layout="inline" aria-label={`Slab ${idx + 1} average weight`} type="number" step="0.001" min="0"
                                                       inputMode="decimal"
                                                       value={r.avg_weight}
                                                       onChange={(_value, e) => updateSlabRow(idx, 'avg_weight', e.target.value)}
                                                       placeholder="4" />
                                            </div>
                                            <AppButton variant="ghost" size="sm" type="button"
                                                    className="slab-row-x"
                                                    onClick={() => removeSlabRow(idx)}
                                                    disabled={slabRows.length <= 1}
                                                    aria-label="Remove this row"
                                                    title="Remove">
                                                <IconX size={12}/>
                                            </AppButton>
                                        </div>
                                    );
                                })}
                            </div>

                            <AppButton variant="ghost" size="sm" type="button" className="btn btn-ghost slab-add-row"
                                    onClick={addSlabRow}
                                    disabled={savingSlabs}
                                    style={{ padding: '10px 16px', fontSize: 11, marginTop: 10 }}>
                                <IconPlus size={12}/> Add another row
                            </AppButton>

                            <p style={{
                                marginTop: 10,
                                fontFamily: 'var(--font)',
                                fontSize: 11,
                                color: 'var(--text-muted)',
                                lineHeight: 1.5,
                            }}>
                                Tip: <b>Min</b>, <b>Max</b> and <b>Avg</b> are required for every row — only numbers allowed.
                                When you add the next row, its Min auto-fills from the previous row's Max (e.g. 0-5, 5-10, 10-15).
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

            {/* ─── MFG-Type Add Drawer ─── */}
            <FormDrawer
                open={mfgDrawer.open}
                title={`Add MFG Types for ${activeProduct?.name || ''}`}
                sub="Pick from stock data (MFG_Type column) or type names manually."
                onClose={closeAddMfg}
                footer={
                    <>
                        <AppButton variant="ghost" size="sm" type="submit" className="btn btn-ghost" onClick={closeAddMfg}
                                style={{ padding: '11px 22px', fontSize: 12 }}>
                            <IconX size={13}/> Cancel
                        </AppButton>
                        <AppButton variant="primary" size="sm" type="submit" className="btn btn-primary" onClick={submitMfgAdd}
                                style={{ padding: '11px 22px', fontSize: 12 }}>
                            <IconCheck size={13}/> Add {(mfgForm.selected?.length || 0)
                                + (mfgForm.manual || '').split(/[,\n]/).map((s) => s.trim()).filter(Boolean).length}
                        </AppButton>
                    </>
                }
            >
                <form onSubmit={submitMfgAdd} className="drawer-form" noValidate>
                    <div className="d-field">
                        <span>Pick MFG Types from stock data</span>
                        <SearchableSelect
                            multi
                            value={mfgForm.selected}
                            onChange={(v) => setMfgForm({ ...mfgForm, selected: v })}
                            options={mfgSuggestions.map((s) => ({ value: s, label: s }))}
                            placeholder={busyMfgSugg ? 'Loading...' : 'Search MFG Types...'}
                        />
                        <p style={{
                            marginTop: 8, fontFamily: 'var(--font)', fontSize: 11,
                            color: 'var(--text-muted)', lineHeight: 1.5,
                        }}>
                            {busyMfgSugg
                                ? 'Fetching unique MFG Types from stock data...'
                                : mfgSuggestions.length === 0
                                    ? (mfgSuggCol
                                        ? <>No <b>new</b> MFG Types for {activeProduct?.name} in stock data
                                            {' '}(from column <code>{mfgSuggCol}</code>). Either all are already added
                                            or no stock has this product.</>
                                        : <>Could not detect an MFG column in stock data. Looking for:
                                            MFG, MFG_Type, Manufacturer, Maker, Brand.</>)
                                : <>{mfgSuggestions.length} unique MFG Type{mfgSuggestions.length === 1 ? '' : 's'} found
                                    {mfgSuggCol ? <> (from column <code>{mfgSuggCol}</code>)</> : null}.</>}
                        </p>
                    </div>

                    <div className="d-field" style={{ marginTop: 12 }}>
                        <span>OR type MFG Type names manually</span>
                        <AppTextarea aria-label="OR type MFG Type names manually"
                            value={mfgForm.manual}
                            onChange={(_value, e) => setMfgForm({ ...mfgForm, manual: e.target.value })}
                            placeholder="Comma or newline separated. e.g. Casting, Jhumka Wala, Machine Cut"
                            rows={3}
                        />
                    </div>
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

export default StockNorms;
