import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, Navigate, Link, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';

import { orgApi } from '../../api/org.js';
import { invalidateOrderCapacityViews } from '../../api/queryClient.js';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { ConfirmWithReasonDialog } from '../../components/ui/ConfirmWithReasonDialog.jsx';
import { SearchableSelect } from '../../components/ui/SearchableSelect.jsx';
import { DateDisplayField } from '../../components/ui/DateDisplayField.jsx';
import { StockDrilldownModal } from '../../components/stock/StockDrilldownModal.jsx';
import { NormOrderDrawer } from '../../components/stock/NormOrderDrawer.jsx';
import { VendorCartDrawer } from '../../components/vendor/VendorCartDrawer.jsx';
import {
    IconPlus, IconEdit, IconTrash, IconCheck, IconX,
    IconLayers, IconRotate, IconBox, IconCircle,
    IconExpand, IconInfo, IconClock,
} from '../../components/ui/Icons.jsx';
import {
    AppButton, AppInput, AppTextarea, AppPagination, AppDataTable, MobileDataCard,
    AppDropdown,
} from '../../components/shared/index.js';
import { useClientPager } from '../../components/shared/useClientPager.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { stockApi } from '../../api/stock.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { canApproveNormIncreases, canEditNorms, canEditNormStructure, canExportStock, filterAllowedBranches } from '../../utils/permissions.js';
import { prettyDate } from '../../utils/numberFormat.js';
import { useNormMfgEditor, retainedNormMfgContext } from './useNormMfgEditor.js';
import { mfgCellKey, mfgDraftPayload } from './normMfgEditorModel.js';
import { normSourceLabel } from './categoryNormModel.js';
import { NORM_COVERAGE_ROLES, blockReason } from './components/NormCoverageSection.jsx';
import '../../styles/stock-pages.css';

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
const maxToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const STOCK_CAT_BY_MAIN = {
    'gold-plain': 'gold-plain',
    'diamond-jewellery': 'diamond',
    pjws: 'pjws',
    others: 'other',
};

/* Every norm change carries a reason (3-1,000 characters) that the server
   records with the account name in the norm change history. */
const NORM_REASON_MAX = 1000;
const reasonProblem = (text) => {
    const length = String(text || '').trim().length;
    if (length < 3) return 'Enter a reason of at least 3 characters.';
    if (length > NORM_REASON_MAX) return 'Keep the reason within 1,000 characters.';
    return '';
};
const plural = (count, word) => `${fmtN(count)} ${word}${Number(count) === 1 ? '' : 's'}`;
const EMPTY_REASON = Object.freeze({ open: false, kind: '', text: '', reasonError: '', error: '', meta: null });
const EMPTY_DELETE = Object.freeze({ open: false, kind: '', row: null, reason: '', reasonError: '', error: '', dependency: null, valueCount: null });
const EMPTY_HISTORY = Object.freeze({ rows: [], page: 1, pages: 1, total: 0, loading: false, error: '' });
const HISTORY_TIME = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
/* MFG and category targets never cap vendor ordering (owner decision OQ-12). */
const MONITORING_NOTICE = 'These targets are for monitoring; ordering limits use Product PCS norms.';

/* ─── Norm governance (W9-04, owner decision OQ-12) ───────────────────
   A branch manager's higher Product PCS norm is a proposal until inventory or
   admin approves it; a lower norm applies at once. Structure editors save a
   product's whole slab layout, and ordered lines move with it after a preview.
   The endpoints are orgApi.normsProposals, normsApproveProposal,
   normsRejectProposal and normsSaveSlabLayout. */
const PROPOSAL_STATUS_OPTIONS = [
    { value: 'pending', label: 'Awaiting approval' },
    { value: 'approved', label: 'Approved' },
    { value: 'rejected', label: 'Rejected' },
    { value: 'withdrawn', label: 'Withdrawn' },
    { value: 'superseded', label: 'Replaced by a later change' },
    { value: 'all', label: 'All proposals' },
];
const PROPOSAL_STATUS_TEXT = {
    pending: 'Awaiting approval', approved: 'Approved', rejected: 'Rejected', withdrawn: 'Withdrawn', superseded: 'Replaced',
};
const PROPOSAL_STATUS_PILL = { pending: 'pill-info', approved: 'pill-success', rejected: 'pill-danger', withdrawn: 'pill-muted', superseded: 'pill-muted' };
const piecesText = (value) => (value === null || value === undefined ? 'Not set' : `${fmtN(value)} pcs`);
/* A higher norm than the saved one, or any pieces where none is saved, waits for approval. */
const isNormIncrease = (saved, next) => Number(next) > (saved === null || saved === undefined ? 0 : Number(saved));
const REMAP_BLOCK_TEXT = {
    CAPACITY_SCOPE_NOT_REVIEWED: 'the showroom has no reviewed stock scope for the slab this line now belongs to',
    CAPACITY_SCOPE_INACTIVE: 'the destination stock scope is inactive',
    STOCK_CATEGORY_MISMATCH: 'the destination scope counts another stock category',
    NORM_MISSING: 'the line’s weight falls in no slab of the new layout',
    NORM_AMBIGUOUS: 'the line’s weight falls in two slabs of the new layout',
    MEASUREMENT_UNAVAILABLE: 'the line has no weight to place it',
    REMAP_NORM_PRODUCT_MISMATCH: 'the line is mapped to another norm product',
};
const EMPTY_LAYOUT = Object.freeze({ open: false, rows: [], reason: '', reasonError: '', rowErrors: [], error: '', valueCount: null,
    remap: null, acknowledge: false, busy: false, dirty: false });
const EMPTY_PRODUCT_STATE = Object.freeze({ open: false, product: null, reason: '', reasonError: '', error: '', blocked: null, busy: false });
/* Names found in stock but not configured arrive as read-only `unconfigured:` rows. */
const isUnconfiguredId = (id) => String(id ?? '').startsWith('unconfigured:');
const isUnconfiguredProduct = (product) => Boolean(product) && (product.configured === false || isUnconfiguredId(product.id));
const NOT_TRADING = new Set(['not_trading', 'not_open']);
const ACTUAL_STATE_TEXT = {
    incomplete: 'Not every trading showroom has verified stock today.',
    source_field_missing: 'The stock source field is unavailable.',
    ambiguous_name: 'Another product has the same name.',
    measurement_unknown: 'Some pieces have no valid weight.',
    not_applicable: 'Actual stock is shown per product.',
};
/* A showroom's actuals are known only when its grid says coverage is true.
   A total is known only when every showroom trading on the date is covered. */
const gridCovered = (source, branchId) => {
    if (!source) return false;
    if (branchId != null) return source.coverage?.[branchId] === true;
    const trading = (source.branches || []).filter(branch => !NOT_TRADING.has(source.coverageStates?.[branch.id]));
    return trading.length > 0 && trading.every(branch => source.coverage?.[branch.id] === true);
};
/* Norm sums count only cells that are set. None set → 'not_set'; some set →
   'partial' (shown as "Not available"); all set → the sum. setSum is the sum of
   the set cells, or null when none is set. */
const normCellSum = (cells) => {
    const set = cells.filter(value => value !== null && value !== undefined && value !== '');
    if (!set.length) return { state: 'not_set', value: null, setSum: null };
    const setSum = set.reduce((total, value) => total + Number(value), 0);
    return set.length < cells.length ? { state: 'partial', value: null, setSum } : { state: 'set', value: setSum, setSum };
};
const normSumText = (sum) => (sum.state === 'set' ? fmtN(sum.value) : sum.state === 'partial' ? 'Not available' : 'Not set');

/* ─── Ordering position: grid capacity rows (W5-04) ──────────────────
   Norm Coverage has its own screen at /stock/norm-coverage/:main (design
   D-Norm-coverage-to-order-t-1); its roles and block wording are shared from
   components/NormCoverageSection.jsx so the grid cells cannot drift from it. */
const CHANGE_DAY = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' });

export const StockNorms = () => {
    const { main } = useParams();
    if (!CAT_META[main]) return <Navigate to="/stock/norms/gold-plain" replace />;
    const meta = CAT_META[main];

    const { user } = useAuth();
    const canEdit  = canEditNorms(user);
    /* Products, MFG types, slabs and stock turn are shared by every showroom:
       only admin and inventory see those controls. Branch managers keep values. */
    const canEditStructure = canEditNormStructure(user);
    const allowExport = canExportStock(user);
    const canViewCapacity = NORM_COVERAGE_ROLES.has(user?.role);
    const navigate = useNavigate();
    /* OQ-12: a branch manager's higher norm waits for inventory or admin
       (allowNormApprove on the server); decreases apply at once. */
    const canApproveIncreases = canApproveNormIncreases(user);
    const increasesNeedApproval = user?.role === 'branch_manager';
    const queryClient = useQueryClient();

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
    const [productTab, setProductTab] = useState('product');

    // ─── MFG-Type tab state ────────────────────────────────────────────
    const [mfgDrawer, setMfgDrawer] = useState({ open: false });
    const [mfgForm, setMfgForm] = useState({ selected: [], manual: '' });
    const [mfgSuggestions, setMfgSuggestions] = useState([]);
    const [mfgSuggCol, setMfgSuggCol] = useState(null);
    const [busyMfgSugg, setBusyMfgSugg] = useState(false);

    const [products, setProducts] = useState([]);
    const [busyList, setBusyList] = useState(false);
    const [listError, setListError] = useState('');
    const [activeId, setActiveId] = useState(() => retainedNormMfgContext(user, main)?.productId ?? null);
    /* Free-text filter for the desktop Products sidebar (mobile uses the
       SearchableSelect picker instead, so this is hidden under 980px). */
    const productPager = useClientPager(products, { searchKeys: ['name'] });
    const productSearch = productPager.q;
    const setProductSearch = productPager.setQ;

    const [grid, setGrid]       = useState(null);
    const [busyGrid, setBusyGrid] = useState(false);
    const [gridError, setGridError] = useState('');
    const [dirty, setDirty]     = useState({});
    const [saving, setSaving]   = useState(false);
    const [drill, setDrill]     = useState(null);
    const [orderSelection, setOrderSelection] = useState(null);
    const [orderCartBranch, setOrderCartBranch] = useState(null);
    /* Current incoming, allowance and over norm per product-grid cell, scoped to
       this viewer's showrooms by the server. Loads beside the grid, never
       blocking it; a failure reads "Unknown — could not load" in each cell.
       The key sits under the ['stock', 'norm-coverage'] order-capacity prefix, so
       sending, cancelling or receiving an order anywhere (cart, order drawer,
       receipts, capacity review) refreshes these rows with the coverage table. */
    const capacityKey = (productId) => ['stock', 'norm-coverage', 'grid-capacity', productId, user?.id, user?.role, user?.branch_ids];
    /* The grid read already carries these rows for this viewer (W5-04) and seeds
       this query, so opening a product costs one request; the query waits for
       that grid. A server whose grid carries no capacity is asked directly. */
    const capacityEnabled = canViewCapacity && productTab === 'product' && activeId != null && !isUnconfiguredId(activeId)
        && grid != null && String(grid.product?.id) === String(activeId);
    const gridCapacity = useApiQuery(capacityKey(activeId), () => stockApi.normGridCapacity(activeId), { enabled: capacityEnabled, retry: false });
    const productFormRef = useRef(null), slabFormRef = useRef(null), reasonFormRef = useRef(null), deleteFormRef = useRef(null);
    const mfgNameRef = useRef(null);
    const [mfgNameError, setMfgNameError] = useState('');
    const productSavingRef = useRef(false), slabSavingRef = useRef(false);
    const productsRequestRef = useRef(0), gridRequestRef = useRef(0);
    const [savingProduct, setSavingProduct] = useState(false);
    const [discardEditor, setDiscardEditor] = useState(null);
    const focusInvalid = ref => requestAnimationFrame(() => ref.current?.querySelector('[aria-invalid="true"]')?.focus());
    /* Edit-lock: norm cells stay read-only until user clicks Edit. */
    const [productEditing, setProductEditing] = useState(false);
    const editingProduct = canEdit && productEditing;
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
    const [asOfDate, setAsOfDate] = useState(() => retainedNormMfgContext(user, main)?.date || maxToday());
    const mfgEditor = useNormMfgEditor({ user, main, productId: activeId, date: asOfDate,
        enabled: productTab === 'mfg_type' && !isUnconfiguredId(activeId), canEdit });
    const { grid: mfgGrid, dirty: mfgDirty, loading: busyMfgGrid, saving: mfgSaving,
        editing: mfgEditing, error: mfgLoadError, saveError: mfgSaveError, conflict: mfgConflict, cellErrors: mfgCellErrors } = mfgEditor.state;
    const editingMfg = canEdit && mfgEditing;
    const setMfgEditing = mfgEditor.setEditing;
    const [mfgTransition, setMfgTransition] = useState(null);
    const mfgFailureRef = useRef(null);
    const [mfgReviewScope, setMfgReviewScope] = useState(null);
    const mfgReviewRows = useMemo(() => (mfgConflict?.current || []).map(cell => {
        const id = mfgCellKey(cell.mfg_type_id, cell.slab_id, cell.branch_id);
        const branch = mfgGrid.branches.find(row => String(row.id) === String(cell.branch_id));
        const type = mfgGrid.mfgTypes.find(row => String(row.id) === String(cell.mfg_type_id));
        const slab = mfgGrid.slabs.find(row => String(row.id) === String(cell.slab_id));
        return { ...cell, id, label: `${branch?.code || cell.branch_id} · ${type?.name || cell.mfg_type_id} · ${slab?.min_weight}–${slab?.max_weight} ${meta.unit}`,
            savedLabel: cell.norm_pcs === null ? 'Not set' : `${fmtN(cell.norm_pcs)} pcs`, draftLabel: `${fmtN(mfgDirty[id])} pcs` };
    }), [mfgConflict, mfgGrid, mfgDirty, meta.unit]);
    const mfgReviewPager = useClientPager(mfgReviewRows);
    useEffect(() => {
        const retained = mfgEditor.read();
        if (!retained.saving && !Object.keys(retained.dirty).length) return;
        setProductTab('mfg_type');
        const cells = Object.keys(retained.dirty).map(key => key.split('-'));
        setOpenMobBranch(current => ({ ...current, ...Object.fromEntries(cells.map(ids => [`mfg-${ids[2]}`, true])) }));
        setOpenMobMfg(current => ({ ...current, ...Object.fromEntries(cells.map(ids => [`${ids[2]}-${ids[0]}`, true])) }));
    }, [mfgEditor.scopeKey]);
    const requestMfgTransition = (action, reason) => {
        if (mfgEditor.read().saving) { toast.error('Wait for the MFG norm save to finish.'); return; }
        if (Object.keys(mfgEditor.read().dirty).length) setMfgTransition({ action, reason, scope: mfgEditor.scopeKey });
        else action();
    };
    const chooseProduct = id => { if (String(id) !== String(activeId)) requestMfgTransition(() => setActiveId(id), 'switch products'); };
    const chooseProductTab = tab => {
        // A remounted route may reopen the same pending matrix for review.
        if (tab === 'mfg_type' && mfgEditor.read().saving) { setProductTab(tab); return; }
        if (tab !== productTab) requestMfgTransition(() => setProductTab(tab), 'switch norm tabs');
    };
    const chooseNormDate = value => { const next = value || maxToday(); if (next !== asOfDate) requestMfgTransition(() => setAsOfDate(next), 'change the snapshot date'); };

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

    /* Deleting structure needs a reason, is refused while capacity scopes or
       vendor mappings reference it, and asks how many saved values go with it. */
    const [deleteDraft, setDeleteDraft] = useState(EMPTY_DELETE);
    const [delBusy, setDelBusy]       = useState(false);
    /* One reason drawer for product and MFG value saves and the stock turn. */
    const [reasonDraft, setReasonDraft] = useState(EMPTY_REASON);
    const [reasonBusy, setReasonBusy] = useState(false);
    const [slabReason, setSlabReason] = useState('');
    const [slabReasonError, setSlabReasonError] = useState('');
    const [mfgReasonError, setMfgReasonError] = useState('');
    const [historySlab, setHistorySlab] = useState(null);
    const [history, setHistory] = useState(EMPTY_HISTORY);
    const historyRequestRef = useRef(0);

    /* OQ-12 approvals: the proposal queue (fixed 15 per page) and one action. */
    const [proposalsOpen, setProposalsOpen] = useState(false);
    const [proposalStatus, setProposalStatus] = useState('pending');
    const [proposalPage, setProposalPage] = useState(1);
    const [proposalAction, setProposalAction] = useState(null);
    const [proposalBusy, setProposalBusy] = useState(false);
    const proposalsQ = useApiQuery(['stock', 'norm-proposals', main, proposalStatus, proposalPage, user?.id, user?.role],
        () => orgApi.normsProposals({ main_category: main, status: proposalStatus, page: proposalPage }),
        { enabled: canEdit, retry: false });
    const pendingProposalCount = Number.isSafeInteger(proposalsQ.data?.counts?.pending) ? proposalsQ.data.counts.pending : null;
    /* Deactivate / reactivate a product with a reason (W1-04 follow-up). */
    const [productState, setProductState] = useState(EMPTY_PRODUCT_STATE);
    /* Whole slab layout editor with the commitment remap preview (W4-03 follow-up). */
    const [layout, setLayout] = useState(EMPTY_LAYOUT);
    const [layoutNotice, setLayoutNotice] = useState(null);
    const layoutFormRef = useRef(null);

    /* Stock-turn divisor draft (sync'd with grid.product.stock_turn_divisor).
       Saved to backend on blur/Enter. Empty string = clear divisor. */
    const [divisorDraft, setDivisorDraft] = useState('');
    const [divisorSaving, setDivisorSaving] = useState(false);

    // ─── Reset everything when route or norm-type changes ────────────
    useEffect(() => {
        setProposalPage(1);
        setLayoutNotice(null);
        setProducts([]);
        const retained = retainedNormMfgContext(user, main);
        setActiveId(retained?.productId ?? null);
        setAsOfDate(retained?.date || maxToday());
        setGrid(null);
        setDirty({});
    }, [main, normType]);

    // ─── Load products for THIS main category + norm type ─────────────
    const loadProducts = async (selectId) => {
        const requestId = ++productsRequestRef.current;
        setListError('');
        setBusyList(true);
        try {
            const list = await orgApi.normsListProducts(main, normType);
            if (requestId !== productsRequestRef.current) return;
            setProducts(list);
            if (list.length) {
                /* Default to the first configured product; unconfigured rows follow them. */
                const firstConfigured = list.find((p) => !isUnconfiguredProduct(p)) || list[0];
                const id = selectId ?? retainedNormMfgContext(user, main)?.productId ?? activeId ?? firstConfigured.id;
                const selectedIndex = list.findIndex((p) => String(p.id) === String(id));
                const index = selectedIndex >= 0 ? selectedIndex : list.indexOf(firstConfigured);
                setActiveId(list[index].id);
                productPager.setPage(Math.floor(index / productPager.pageSize) + 1);
            } else {
                setActiveId(null);
                setGrid(null);
            }
        } catch (err) {
            if (requestId === productsRequestRef.current) setListError(getApiErrorMessage(err, 'Could not load products.'));
        } finally { if (requestId === productsRequestRef.current) setBusyList(false); }
    };
    useEffect(() => { loadProducts(); /* eslint-disable-line */ }, [main, normType]);

    // ─── Load grid for active product ────────────────────────────────
    const loadGrid = async () => {
        const requestId = ++gridRequestRef.current;
        setGridError('');
        if (!activeId || isUnconfiguredId(activeId)) { setGrid(null); return; }
        setBusyGrid(true);
        setDirty({});
        try {
            const g = await orgApi.normsGrid(activeId, asOfDate);
            if (requestId !== gridRequestRef.current) return;
            // Apply branch-level access control: non-admin users only see
            // branches in their branch_ids list.
            g.branches = filterAllowedBranches(user, g.branches);
            /* Seed the ordering position the grid carried (W5-04) before the
               capacity query is enabled, so it serves these rows without a fetch. */
            if (Object.hasOwn(g, 'capacity')) {
                queryClient.setQueryData(capacityKey(activeId), {
                    product_id: g.product?.id ?? activeId,
                    capacity_relevant: true,
                    available: g.meta?.capacityAvailable !== false && g.capacity !== null,
                    branch_ids: (g.branches || []).map(branch => branch.id),
                    capacity: g.capacity || {},
                    lastModified: g.lastModified || {},
                });
            }
            setGrid(g);
        } catch (err) {
            if (requestId === gridRequestRef.current) setGridError(getApiErrorMessage(err, 'Could not load grid.'));
        } finally { if (requestId === gridRequestRef.current) setBusyGrid(false); }
    };
    useEffect(() => { loadGrid(); /* eslint-disable-line */ }, [activeId, asOfDate]);
    /* Norm and slab changes move the ordering position, so the capacity rows reload with the grid. */
    const reloadProductGrid = () => {
        loadGrid();
        if (capacityEnabled && !Object.hasOwn(grid || {}, 'capacity')) gridCapacity.refetch();
    };

    /* Reset edit-lock when switching tab / product / main category — never
       carry an open editor across contexts. */
    useEffect(() => {
        setProductEditing(false);
        setDirty({});
    }, [main, activeId, productTab]);

    /* Sync the divisor input draft whenever the grid (and its product)
       reloads. Empty string = no divisor set. */
    useEffect(() => {
        const v = grid?.product?.stock_turn_divisor;
        setDivisorDraft(v == null ? '' : String(v));
    }, [grid?.product?.id, grid?.product?.stock_turn_divisor]);

    /* Blur/Enter on a changed stock turn asks for a reason before saving;
       cancelling that drawer restores the saved value. */
    const saveStockDivisor = () => {
        if (!grid?.product?.id || !canEditStructure || divisorSaving || reasonDraft.open) return;
        /* Compare numeric draft against current value so we don't fire
           pointless PUTs on every blur. */
        const current = grid.product.stock_turn_divisor;
        const draftN  = divisorDraft === '' ? null : Math.max(0, Math.floor(Number(divisorDraft) || 0));
        const normCurrent = current == null ? null : Number(current);
        const normDraft   = draftN === 0 ? null : draftN;
        if (normCurrent === normDraft) return;
        setReasonDraft({ ...EMPTY_REASON, open: true, kind: 'divisor',
            meta: { productId: grid.product.id, productName: grid.product.name, from: normCurrent, to: normDraft } });
    };
    const commitStockDivisor = async ({ productId, to }, reason) => {
        setDivisorSaving(true);
        try {
            await orgApi.normsUpdateProduct(productId, { stock_turn_divisor: to, reason });
            toast.success(to ? `Stock turn set to ${to}.` : 'Stock turn cleared.');
            loadGrid();
            loadProducts(activeId);
        } finally { setDivisorSaving(false); }
    };

    const getCell = (slabId, branchId) => {
        const k = `${slabId}-${branchId}`;
        if (dirty[k] !== undefined) return dirty[k];
        return grid?.values?.[slabId]?.[branchId] ?? null;
    };

    const setCell = (slabId, branchId, raw) => {
        const cleaned = String(raw ?? '');
        if (!/^\d*$/.test(cleaned) || Number(cleaned) > 2147483647) { toast.error('Enter a non-negative whole number of pieces.'); return; }
        const k = `${slabId}-${branchId}`;
        setDirty((d) => ({ ...d, [k]: cleaned === '' ? '' : Number(cleaned) }));
    };

    /* Does this showroom have a stock snapshot at all for the selected
       date? If not, its "actual" is UNKNOWN — not zero. Rendering the
       difference anyway invents a shortage the size of the whole norm
       (N18 showed -4,421 pcs on 16-18 Aug 2026 with no measurement behind
       it), and suggestNorm then recommends halving a new showroom's stock.
       Missing coverage metadata stays unknown until a complete response
       establishes that showroom's snapshot coverage. */
    const isCovered = (branchId) => gridCovered(grid, branchId);
    /* The MFG views use the MFG response's own coverage for the same date. */
    const mfgCovered = (branchId) => (mfgGrid?.coverage ? gridCovered(mfgGrid, branchId) : isCovered(branchId));
    const noDataTitle = (source, branch) => branch
        ? `${branch.code}: ${normSourceLabel(source?.coverageStates?.[branch.id] || 'missing')}. Actual stock is not known for this date.`
        : 'Not every trading showroom has verified stock for this date.';
    /* One line under the header: verified coverage and any source warnings. */
    const sourceNote = (() => {
        const source = productTab === 'mfg_type' ? mfgGrid : grid;
        const coverage = source?.meta?.sourceCoverage;
        const parts = coverage && !coverage.complete
            ? [`Verified stock for ${fmtN(coverage.completeBranches)} of ${fmtN(coverage.expectedBranches)} trading showrooms on ${prettyDate(coverage.date)}. Other actuals read No data.`]
            : [];
        /* Owner decision OQ-08: a showroom whose own fetch succeeded today with rows counts, labelled interim. */
        if (Number(coverage?.interimBranches) > 0) {
            parts.push(`Interim completeness for ${plural(coverage.interimBranches, 'showroom')}: today's stock fetch succeeded with rows, but it is not a verified manifest.`);
        }
        if (productTab === 'product' && canViewCapacity && asOfDate !== maxToday()) {
            parts.push('Incoming, allowance and over norm show the current ordering position, not the selected date.');
        }
        return [...parts, ...(source?.meta?.warnings || [])].join(' ');
    })();

    /* Unknown (null) unless the showroom is covered. A missing cell in a
       covered showroom is a measured zero. */
    const getActual = (slabId, branchId) => {
        if (!isCovered(branchId)) return null;
        const value = grid?.actuals?.[slabId]?.[branchId];
        return value === undefined ? 0 : value === null ? null : Number(value);
    };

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

    const openNormDrill = ({ branch, slab, title }) => {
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
                branchId: branch?.id,
                branchCode: branch?.code,
                slabMin: slab?.min_weight,
                slabMax: slab?.max_weight,
            },
        });
    };

    const totals = useMemo(() => {
        if (!grid) return {
            norm:   { byBranch: {}, bySlab: {}, grand: null },
            actual: { byBranch: {}, bySlab: {}, grand: null },
            normWt: { byBranch: {}, bySlab: {}, grand: 0 },
        };
        /* Norm totals sum the set cells; with no cell set a total is null
           ("Norm not set"), never 0. Actual totals are null unless every
           included showroom is covered. */
        const normBranch = {}, normSlab = {};
        const actBranch  = {}, actSlab  = {};
        /* Aggregate norm WEIGHTS by summing each cell's norm_pcs × avg_weight. */
        const wtBranch = {}, wtSlab = {};
        const cellsByBranch = {}, cellsBySlab = {}, allCells = [];
        let wtGrand = 0;
        for (const s of grid.slabs) {
            let wtRow = 0;
            for (const b of grid.branches) {
                const cell = getCell(s.id, b.id);
                const n = Number(cell) || 0;
                const avg = grid?.avgWeight?.[s.id]?.[b.id];
                const cellWt = avg ? n * avg.value : 0;
                (cellsByBranch[b.id] ??= []).push(cell);
                (cellsBySlab[s.id] ??= []).push(cell);
                allCells.push(cell);
                wtRow += cellWt;
                wtBranch[b.id] = (wtBranch[b.id] || 0) + cellWt;
            }
            wtSlab[s.id] = wtRow;
            wtGrand += wtRow;
        }
        const sumActuals = (cells) => (cells.some(value => value == null) ? null : cells.reduce((total, value) => total + value, 0));
        const trading = grid.branches.filter(b => !NOT_TRADING.has(grid.coverageStates?.[b.id]));
        const allCovered = isCovered(null);
        for (const b of grid.branches) {
            normBranch[b.id] = normCellSum(cellsByBranch[b.id] || []).setSum;
            actBranch[b.id] = isCovered(b.id) ? sumActuals(grid.slabs.map(s => getActual(s.id, b.id))) : null;
        }
        for (const s of grid.slabs) {
            normSlab[s.id] = normCellSum(cellsBySlab[s.id] || []).setSum;
            actSlab[s.id] = allCovered ? sumActuals(trading.map(b => getActual(s.id, b.id))) : null;
        }
        return {
            norm:   { byBranch: normBranch, bySlab: normSlab, grand: normCellSum(allCells).setSum },
            actual: { byBranch: actBranch,  bySlab: actSlab,  grand: allCovered ? sumActuals(grid.slabs.map(s => actSlab[s.id])) : null },
            normWt: { byBranch: wtBranch,   bySlab: wtSlab,   grand: wtGrand   },
        };
        // eslint-disable-next-line
    }, [grid, dirty]);

    const diffClass = (d) => d > 0 ? 'is-pos' : (d < 0 ? 'is-neg' : 'is-zero');
    const diffFmt   = (d) => d > 0 ? `+${fmtN(d)}` : fmtN(d);

    /* INCOMING, ALLOWANCE and OVER NORM for one product-grid cell (STOCK-13).
       Blocked or unknown values read "Unknown — reason", never 0; a zero norm
       is data, so its allowance reads 0. */
    const renderCapacityRows = (slab, branch) => {
        const data = gridCapacity.data;
        const unknownValue = (reason, title) => ({ text: `Unknown — ${reason}`, title: title || `Unknown — ${reason}`, tone: 'is-zero' });
        const same = (value) => [['INCOMING', value], ['ALLOWANCE', value], ['OVER NORM', value]];
        let rows;
        if (!data && gridCapacity.error) {
            rows = same(unknownValue('could not load', gridCapacity.error));
        } else if (!data) {
            rows = same({ text: 'Checking…', title: 'Loading the current ordering position.', tone: 'is-zero' });
        } else if (data.available === false) {
            rows = same(unknownValue('order controls not installed', 'Stock order controls are not installed on this server.'));
        } else {
            const cell = data.capacity?.[slab.id]?.[branch.id];
            if (!cell) {
                rows = same(unknownValue('not evaluated', 'This showroom slab was not evaluated. Reload the norms.'));
            } else {
                const reason = blockReason(cell.blocked_code);
                const incoming = cell.commitments == null
                    ? unknownValue('stock scope not reviewed', cell.blocked_message)
                    : cell.commitments_complete === false
                        ? unknownValue('orders unreconciled', cell.blocked_message)
                        : { text: `${fmtN(cell.commitments)} pcs`, title: 'Remaining pieces on open, dispatched and completed-but-unverified orders.', tone: 'is-zero' };
                const allowance = cell.allowance != null
                    ? { text: `${fmtN(cell.allowance)} pcs`, title: 'Norm − verified stock − incoming, never below zero. Checked again when an order is sent.', tone: cell.allowance > 0 ? 'is-pos' : 'is-zero' }
                    : cell.blocked_code === 'NORM_ZERO'
                        ? { text: '0 — norm is zero', title: cell.blocked_message, tone: 'is-zero' }
                        : unknownValue(reason, cell.blocked_message);
                const over = cell.over_norm != null
                    ? { text: `${fmtN(cell.over_norm)} pcs`, title: 'Verified stock + incoming − norm, never below zero.', tone: cell.over_norm > 0 ? 'is-neg' : 'is-zero' }
                    : unknownValue(reason, cell.blocked_message);
                rows = [['INCOMING', incoming], ['ALLOWANCE', allowance], ['OVER NORM', over]];
            }
        }
        const change = data?.lastModified?.[slab.id]?.[branch.id];
        const changeAt = change?.at ? new Date(change.at) : null;
        return (
            <>
                {rows.map(([label, value]) => (
                    <div className="ng-row" key={label}>
                        <span className="ng-row-label">{label}</span>
                        <span className={`ng-row-value ng-stack-diff ${value.tone}`} title={value.title}>{value.text}</span>
                    </div>
                ))}
                {data && data.available !== false && (
                    <div className="ng-row">
                        <span className="ng-row-label">LAST CHANGE</span>
                        <span className="ng-row-value"
                              title={changeAt ? `Norm changed ${HISTORY_TIME.format(changeAt)} IST by ${change.actor_name || 'an unnamed account'}` : 'No norm change has been recorded for this cell.'}>
                            {changeAt ? `${CHANGE_DAY.format(changeAt)} · ${change.actor_name || 'Unnamed account'}` : 'Not recorded'}
                        </span>
                    </div>
                )}
            </>
        );
    };

    /* A showroom's increase awaiting approval (OQ-12). The saved norm above it
       stays the ordering norm until inventory or admin approve the proposal. */
    const slabRangeText = (source) => (source?.min_weight == null ? 'removed slab'
        : `${Number(source.min_weight)}-${Number(source.max_weight)} ${meta.unit}`);
    const renderPendingProposal = (slab, branch, isEditingCtx) => {
        const pending = grid?.pendingProposals?.[slab.id]?.[branch.id];
        if (!pending) return null;
        const title = `${pending.proposed_by_name || 'A branch manager'} proposed ${piecesText(pending.proposed_pcs)} (saved: ${piecesText(pending.before_pcs)})`
            + `${pending.reason ? `. Reason: ${pending.reason}` : ''}. The saved norm sets the allowance until inventory or admin approve.`;
        const proposal = { ...pending, branch_code: branch.code, branch_id: branch.id, product_name: grid?.product?.name || activeProduct?.name,
            min_weight: slab.min_weight, max_weight: slab.max_weight, proposed_by: { name: pending.proposed_by_name } };
        return (
            <>
                <div className="ng-row">
                    <span className="ng-row-label">PROPOSED</span>
                    <span className="ng-row-value" title={title}>{piecesText(pending.proposed_pcs)} · awaiting approval</span>
                </div>
                {!isEditingCtx && ((pending.can_approve && canApproveIncreases) || pending.can_withdraw) && (
                    <div className="ng-row">
                        {pending.can_approve && canApproveIncreases && (
                            <>
                                <AppButton variant="text" onClick={() => setProposalAction({ kind: 'approve', proposal })}
                                    aria-label={`Approve ${branch.code} ${slabRangeText(slab)} increase`}>Approve</AppButton>
                                <AppButton variant="text" onClick={() => setProposalAction({ kind: 'reject', proposal })}
                                    aria-label={`Reject ${branch.code} ${slabRangeText(slab)} increase`}>Reject</AppButton>
                            </>
                        )}
                        {pending.can_withdraw && (
                            <AppButton variant="text" onClick={() => setProposalAction({ kind: 'withdraw', proposal })}
                                aria-label={`Withdraw ${branch.code} ${slabRangeText(slab)} proposal`}>Withdraw</AppButton>
                        )}
                    </div>
                )}
            </>
        );
    };

    const renderNormDecisionCards = ({
        slab, branch, normV, actV, actMetric, salesMetric, diffV,
        editable = true, drillTitle, normWeightOverride,
        /* Optional overrides — when present, caller (e.g. MFG Type cells)
           supplies its own input value, change handler, and avg metadata
           instead of the function's default Product-Norms closures. */
        normInputValue,
        onNormInputChange,
        normInputReadOnly,
        normInputIdentity,
        avgOverride,
        onDrillOverride,
        editingOverride,
        /* MFG cells and the product summary pass their own coverage. */
        coveredOverride,
        coverageSource = grid,
    }) => {
        const slabRange = slab ? `${Number(slab.min_weight)}-${Number(slab.max_weight)}${meta.unit}` : '';
        const branchLabel = branch?.code ? `${branch.code} ` : '';
        const actualTitle = drillTitle || `${branchLabel}${slabRange ? `${slabRange} ` : ''}actual stock`;
        const canOpenDrill = editable && slab && branch;
        const stockKnown = (coveredOverride !== undefined ? coveredOverride : isCovered(branch?.id)) && actV != null;
        const unknownTitle = noDataTitle(coverageSource, branch);
        const normKnown = normInputValue !== undefined ? normInputValue !== null : editable && slab && branch ? getCell(slab.id, branch.id) !== null : normV != null;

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
            || (canOpenDrill ? (() => openNormDrill({ branch, slab, title: actualTitle })) : null);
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
                        {editable && isEditingCtx ? (
                            <AppInput className="norm-grid-field" inputClassName="ng-stack-norm" aria-label={`${branch.code} norm pcs`}
                                data-mfg-cell={normInputIdentity} aria-invalid={normInputIdentity && mfgCellErrors[normInputIdentity] ? 'true' : undefined}
                                aria-describedby={normInputIdentity && mfgCellErrors[normInputIdentity] ? 'mfg-matrix-failure' : undefined}
                                inputMode="numeric" value={(normInputValue !== undefined ? normInputValue : getCell(slab.id, branch.id)) ?? ''}
                                onChange={value => { if (onNormInputChange) onNormInputChange(value); else setCell(slab.id, branch.id, value); }}
                                onFocus={event => event.target.select()} readOnly={normInputReadOnly === true}
                                disabled={Boolean(normInputIdentity) && (mfgSaving || busyMfgGrid || Boolean(mfgConflict))} />
                        ) : <span className="ng-row-value ng-stack-norm-ro">{normKnown ? fmtN(editable ? (normInputValue !== undefined ? normInputValue : getCell(slab.id, branch.id)) : normV) : 'Not set'}</span>}
                    </div>
                    {editable && slab && branch && !usingOverride && renderPendingProposal(slab, branch, isEditingCtx)}
                    <div className="ng-row">
                        <span className="ng-row-label">ACTUAL PCS</span>
                        {handleDrill ? (
                            <AppButton variant="ghost" type="button"
                                    className="ng-row-value ng-stack-act stock-metric-link"
                                    title={stockKnown ? 'Open tag-level actual stock' : unknownTitle}
                                    onClick={handleDrill}>
                                {stockKnown ? fmtN(actV) : 'No data'}
                            </AppButton>
                        ) : (
                            <span className="ng-row-value ng-stack-act" title={stockKnown ? undefined : unknownTitle}>{stockKnown ? fmtN(actV) : 'No data'}</span>
                        )}
                    </div>
                    <div className="ng-row">
                        <span className="ng-row-label">ACTUAL {wtLabel.toUpperCase()}</span>
                        <span className="ng-row-value ng-stack-actwt"
                              title={stockKnown ? `Current stock ${wtLabel.toLowerCase()} = ${fmtD(actWeight, 3)} ${unit}` : unknownTitle}>
                            {stockKnown ? `${fmtD(actWeight, 2)} ${unit}` : 'No data'}
                        </span>
                    </div>
                    {/* Norm weight (calculated) — sits above DIFFERENCE so the
                        stock-side reads top-to-bottom as:
                          Norm pcs → Actual pcs → Actual wt → Norm wt → Diff. */}
                    {editable && avg && normKnown && (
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
                        {stockKnown && normKnown && diffV != null ? (
                            <span className={`ng-row-value ng-stack-diff ${diffClass(diffV)}`}
                                  title="Actual stock pcs − Norm pcs">
                                {diffFmt(diffV)}
                            </span>
                        ) : (
                            <span className="ng-row-value ng-stack-diff is-zero"
                                  title={!stockKnown ? `${unknownTitle} The difference cannot be measured.` : 'No norm is set here, so there is no difference to show.'}>
                                {!stockKnown ? 'No data' : 'Norm not set'}
                            </span>
                        )}
                    </div>
                    {canViewCapacity && editable && slab && branch && !usingOverride && renderCapacityRows(slab, branch)}
                    {editable && slab && branch && !usingOverride && !isEditingCtx && !busyGrid && !gridError && ['super_admin','admin','inventory','manager','branch_manager','floor_manager'].includes(user?.role) && (
                        <AppButton variant="text" onClick={() => setOrderSelection({ slab, branch, productName: grid?.product?.name || activeProduct?.name, categoryLabel: meta.label, unit: meta.unit })}>View mapped vendors</AppButton>
                    )}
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

    /* Save opens the reason drawer; the drawer's confirm performs the save. */
    const onSave = () => {
        if (!dirtyCount || saving) return;
        if (Object.values(dirty).some(value => value === '')) { toast.error('Enter a norm for each edited cell. Use 0 for an explicit zero norm.'); return; }
        /* OQ-12: a branch manager's increases become proposals; say so before the save. */
        const increases = increasesNeedApproval ? Object.entries(dirty).filter(([key, value]) => {
            const [slabId, branchId] = key.split('-');
            return isNormIncrease(grid?.values?.[slabId]?.[branchId] ?? null, value);
        }).length : 0;
        setReasonDraft({ ...EMPTY_REASON, open: true, kind: 'values', meta: { count: dirtyCount, productName: activeProduct?.name, increases } });
    };
    const saveProductValues = async (reason) => {
        setSaving(true);
        try {
            const items = Object.entries(dirty).map(([key, pcs]) => {
                const [slabId, branchId] = key.split('-').map(Number);
                return { slab_id: slabId, branch_id: branchId, norm_pcs: Number(pcs) };
            });
            const result = await orgApi.normsSaveValues(items, reason);
            const changed = Number.isSafeInteger(result?.changed) ? result.changed : items.length;
            const proposed = Number.isSafeInteger(result?.proposed) ? result.proposed : 0;
            toast.success([
                changed ? `Saved ${plural(changed, 'changed cell')}.` : null,
                proposed ? `${plural(proposed, 'increase')} sent to inventory or admin for approval; the saved norm stays until then.` : null,
            ].filter(Boolean).join(' ') || 'No norm values changed.');
            setDirty({});
            setProductEditing(false);
            reloadProductGrid();
            loadProducts(activeId);
            /* A changed norm moves allowances in the coverage table and order drawer. */
            if (changed) invalidateOrderCapacityViews(queryClient);
            if (proposed) proposalsQ.refetch();
        } finally { setSaving(false); }
    };
    const requestMfgSave = () => {
        if (!mfgDirtyCount || mfgSaving) return;
        /* Cell problems come before the reason: the editor marks and focuses
           the invalid cells and sends nothing, so nobody types a reason for a
           save that cannot run. */
        const draft = mfgEditor.read();
        if (Object.keys(mfgDraftPayload(draft.dirty, draft.grid).errors).length) { onSaveMfg(); return; }
        setReasonDraft({ ...EMPTY_REASON, open: true, kind: 'mfg', meta: { count: mfgDirtyCount, productName: activeProduct?.name } });
    };
    const closeReasonDrawer = () => {
        if (reasonBusy) return;
        if (reasonDraft.kind === 'divisor') setDivisorDraft(reasonDraft.meta?.from == null ? '' : String(reasonDraft.meta.from));
        setReasonDraft(EMPTY_REASON);
    };
    const confirmReason = async (event) => {
        event?.preventDefault?.();
        if (reasonBusy || !reasonDraft.open) return;
        const problem = reasonProblem(reasonDraft.text);
        if (problem) { setReasonDraft(current => ({ ...current, reasonError: problem })); focusInvalid(reasonFormRef); return; }
        const reason = reasonDraft.text.trim();
        if (reasonDraft.kind === 'mfg') {
            /* The MFG editor owns its saving state, errors and conflict review;
               the reason is passed to exactly this save request. */
            setReasonDraft(EMPTY_REASON);
            await onSaveMfg(reason);
            return;
        }
        setReasonBusy(true);
        try {
            if (reasonDraft.kind === 'values') await saveProductValues(reason);
            if (reasonDraft.kind === 'divisor') await commitStockDivisor(reasonDraft.meta, reason);
            setReasonDraft(EMPTY_REASON);
        } catch (err) {
            setReasonDraft(current => ({ ...current, error: getApiErrorMessage(err, 'The change was not saved. Your edits are kept.') }));
        } finally { setReasonBusy(false); }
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

    /* An unconfigured stock name opens the drawer with that name filled in. */
    const openAddProduct  = (prefill) => {
        const manual = typeof prefill === 'string' ? prefill : '';
        setProductDrawer({ open: true, editing: null, prefill: manual });
        setProductForm({ name: '', selected: [], manual, reason: '' });
        setProductErr({});
        loadSuggestions();
    };
    const openEditProduct = (p) => {
        setProductDrawer({ open: true, editing: p });
        setProductForm({ name: p.name, selected: [], reason: '' });
        setProductErr({});
    };
    const closeProductDrawer = () => {
        if (savingProduct) return;
        const changed = Boolean(productForm.reason?.trim()) || (productDrawer.editing ? productForm.name !== productDrawer.editing.name
            : Boolean(productForm.selected?.length) || (productForm.manual || '').trim() !== (productDrawer.prefill || ''));
        if (changed) setDiscardEditor('product'); else setProductDrawer({ open: false, editing: null });
    };

    const submitProduct = async (e) => {
        e?.preventDefault?.();
        if (productSavingRef.current) return;

        // ─── EDIT: single rename via text input ─────────────────────
        const reasonIssue = reasonProblem(productForm.reason);
        if (productDrawer.editing) {
            if (!productForm.name?.trim()) { setProductErr({ name: 'Product name is required.' }); focusInvalid(productFormRef); return; }
            if (reasonIssue) { setProductErr({ reason: reasonIssue }); focusInvalid(productFormRef); return; }
            productSavingRef.current = true; setSavingProduct(true);
            try {
                await orgApi.normsUpdateProduct(productDrawer.editing.id, { name: productForm.name.trim(), reason: productForm.reason.trim() });
                toast.success('Product updated.');
                setProductDrawer({ open: false, editing: null });
                loadProducts();
            } catch (err) {
                toast.error(getApiErrorMessage(err, 'Save failed.'));
            } finally { productSavingRef.current = false; setSavingProduct(false); }
            return;
        }

        // ─── ADD: bulk-create from multi-select + manual entry ──────
        const selected = productForm.selected || [];
        const manual   = (productForm.manual || '')
            .split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
        const combined = Array.from(new Set([...selected, ...manual]));
        if (!combined.length) {
            setProductErr({ selected: `Pick at least one ${typeLabel.toLowerCase()} from the dropdown or type one below.` });
            focusInvalid(productFormRef);
            return;
        }
        if (reasonIssue) { setProductErr({ reason: reasonIssue }); focusInvalid(productFormRef); return; }
        productSavingRef.current = true; setSavingProduct(true);
        try {
            const r = await orgApi.normsBulkCreateProducts({ main_category: main, norm_type: normType, names: combined, reason: productForm.reason.trim() });
            toast.success(r.added
                ? `Added ${r.added} product${r.added === 1 ? '' : 's'}${r.skipped ? ` - ${r.skipped} already existed` : ''}.`
                : 'Selected products already exist in this category.');
            setProductDrawer({ open: false, editing: null });
            // After bulk add, refresh list and select the first newly-added
            const firstNew = r.items?.[0];
            loadProducts(firstNew?.id);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Save failed.'));
        } finally { productSavingRef.current = false; setSavingProduct(false); }
    };

    /* ─── Slab CRUD ─────────────────────────────────────────────── */
    /* Mirrors the server's shared slab rule so the field shows the problem
       first: a slab counts from its minimum up to, but not including, its
       maximum; the top slab also owns its maximum; a legacy exact-weight slab
       owns only its weight. Ranges may touch but never own a common value, so
       two slabs cannot share the top maximum. The new range always has width. */
    const slabOverlapFor = (lo, hi, others) => {
        const top = Math.max(hi, ...others.map(s => Number(s.max_weight)));
        const hit = others.find(s => {
            const min = Number(s.min_weight), max = Number(s.max_weight);
            if (min === max) return lo <= min && (min < hi || (min === hi && hi === top));
            return (lo < max && min < hi) || (hi === top && max === top);
        });
        return hit ? `Overlaps ${Number(hit.min_weight)}–${Number(hit.max_weight)} ${meta.unit}.` : null;
    };
    const slabWarnings = (source) => {
        const unit = meta.unit, info = source?.meta || {};
        const byId = new Map((source?.slabs || []).map(s => [String(s.id), s]));
        const range = s => (s ? `${Number(s.min_weight)}–${Number(s.max_weight)} ${unit}` : 'a removed');
        return [
            ...(info.slabGaps || []).map(gap => `Gap: pieces from ${Number(gap.from)} up to ${Number(gap.to)} ${unit} match no slab and are not counted.`),
            ...(info.slabOverlaps || []).map(overlap => `Overlap: the ${range(byId.get(String(overlap.slab_ids?.[0])))} and ${range(byId.get(String(overlap.slab_ids?.[1])))} slabs overlap, so a piece can count twice. Edit one range.`),
            ...(info.zeroWidthSlabIds || []).map(id => {
                const slab = byId.get(String(id));
                return `The exact-weight ${range(slab)} slab counts only pieces of exactly ${slab ? `${Number(slab.max_weight)} ${unit}` : 'its weight'}. New slabs need a range; edit this one to a range.`;
            }),
        ];
    };
    const productSlabWarnings = slabWarnings(grid);
    const openAddSlab  = () => {
        setSlabDrawer({ open: true, editing: null });
        // Multi-row mode: start with one empty row
        setSlabRows([{ min_weight: '', max_weight: '', avg_weight: '' }]);
        setSlabRowsErr([]);
        setSlabErr({});
        setSlabReason(''); setSlabReasonError('');
    };
    const openEditSlab = (s) => {
        setSlabDrawer({ open: true, editing: s });
        setSlabReason(''); setSlabReasonError('');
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
    const closeSlabDrawer = () => {
        if (savingSlabs) return;
        const changed = slabDrawer.editing ? ['min_weight','max_weight','avg_weight'].some(field => String(slabDrawer.editing[field] ?? '') !== slabForm[field])
            : slabRows.some(row => Object.values(row).some(value => value !== ''));
        if (changed || slabReason.trim()) setDiscardEditor('slab'); else setSlabDrawer({ open: false, editing: null });
    };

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
        if (slabSavingRef.current) return;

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
            if (maxRaw === '' || !Number.isFinite(hi) || hi <= lo) {
                errs.max_weight = 'Required (greater than Min).';
            }
            if (avRaw === '' || !Number.isFinite(av) || av < 0) {
                errs.avg_weight = 'Required (number).';
            } else if (av < lo || av > hi) {
                errs.avg_weight = 'Avg must be between Min and Max.';
            }
            if (!Object.keys(errs).length) {
                const overlap = slabOverlapFor(lo, hi, (grid?.slabs || []).filter(s => s.id !== slabDrawer.editing.id));
                if (overlap) errs.max_weight = overlap;
            }
            setSlabErr(errs);
            if (Object.keys(errs).length) {
                toast.error('Fill every field (numbers only).');
                focusInvalid(slabFormRef);
                return;
            }
            const reasonIssue = reasonProblem(slabReason);
            setSlabReasonError(reasonIssue);
            if (reasonIssue) { focusInvalid(slabFormRef); return; }
            slabSavingRef.current = true; setSavingSlabs(true);
            try {
                await orgApi.normsUpdateSlab(slabDrawer.editing.id, {
                    min_weight: lo,
                    max_weight: hi,
                    avg_weight: av,
                    reason: slabReason.trim(),
                });
                toast.success('Slab updated.');
                setSlabDrawer({ open: false, editing: null });
                reloadProductGrid();
                loadProducts(activeId);
            } catch (err) {
                toast.error(getApiErrorMessage(err, 'Save failed.'));
            } finally { slabSavingRef.current = false; setSavingSlabs(false); }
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
            if (r.max_weight === '' || !Number.isFinite(hi) || hi <= lo) {
                e.max_weight = 'Required (greater than Min)';
            }
            if (avRaw === '' || !Number.isFinite(av) || av < 0) {
                e.avg_weight = 'Required (number)';
            } else if (av < lo || av > hi) {
                e.avg_weight = 'Avg must be between Min and Max.';
            }
            return e;
        });
        /* Overlap is checked once every field is valid, against saved slabs and earlier rows. */
        if (!errors.some((e) => Object.keys(e).length > 0)) {
            const accepted = [...(grid?.slabs || [])];
            slabRows.forEach((r, index) => {
                const overlap = slabOverlapFor(Number(r.min_weight), Number(r.max_weight), accepted);
                if (overlap) errors[index] = { ...errors[index], max_weight: overlap };
                accepted.push({ id: `row-${index}`, min_weight: r.min_weight, max_weight: r.max_weight });
            });
        }
        const hasError = errors.some((e) => Object.keys(e).length > 0);
        setSlabRowsErr(errors);
        if (hasError) {
            toast.error('Fill every field in each row (numbers only).');
            focusInvalid(slabFormRef);
            return;
        }
        const reasonIssue = reasonProblem(slabReason);
        setSlabReasonError(reasonIssue);
        if (reasonIssue) { focusInvalid(slabFormRef); return; }

        slabSavingRef.current = true; setSavingSlabs(true);
        let created = 0;
        try {
            for (const r of slabRows) {
                await orgApi.normsCreateSlab(activeId, {
                    min_weight: Number(r.min_weight),
                    max_weight: Number(r.max_weight),
                    avg_weight: Number(r.avg_weight),
                    reason: slabReason.trim(),
                });
                created += 1;
            }
            toast.success(`Added ${created} slab${created === 1 ? '' : 's'}.`);
            setSlabDrawer({ open: false, editing: null });
            reloadProductGrid();
            loadProducts(activeId);
        } catch (err) {
            toast.error(`${created} slab${created === 1 ? '' : 's'} confirmed. The next result was not confirmed: ${getApiErrorMessage(err, 'Retry these same ranges safely.')}`);
            // Reload partial state so user sees what got saved
            reloadProductGrid();
            loadProducts(activeId);
        } finally {
            slabSavingRef.current = false;
            setSavingSlabs(false);
        }
    };

    const requestDelete = (kind, row) => { if (canEditStructure) setDeleteDraft({ ...EMPTY_DELETE, open: true, kind, row }); };
    const closeDeleteDrawer = () => { if (!delBusy) setDeleteDraft(EMPTY_DELETE); };
    const onDelete = async (event) => {
        event?.preventDefault?.();
        const { kind, row, reason, valueCount, dependency } = deleteDraft;
        if (!row || delBusy || dependency) return;
        const problem = reasonProblem(reason);
        if (problem) { setDeleteDraft(current => ({ ...current, reasonError: problem })); focusInvalid(deleteFormRef); return; }
        setDelBusy(true);
        try {
            const body = { reason: reason.trim(), ...(valueCount != null ? { confirm_value_count: valueCount } : {}) };
            if (kind === 'product') await orgApi.normsDeleteProduct(row.id, body);
            else await orgApi.normsDeleteSlab(row.id, body);
            toast.success(kind === 'product' ? 'Product deleted.' : 'Slab deleted.');
            setDeleteDraft(EMPTY_DELETE);
            if (kind === 'product') {
                setActiveId(null);
                loadProducts();
            } else {
                reloadProductGrid();
                loadProducts(activeId);
            }
        } catch (err) {
            const data = err?.response?.data;
            if (data?.code === 'NORM_DELETE_CONFIRMATION_REQUIRED' && Number.isSafeInteger(data.details?.value_count)) {
                setDeleteDraft(current => ({ ...current, valueCount: data.details.value_count, error: '' }));
            } else if (data?.code === 'NORM_HAS_DEPENDENCIES') {
                setDeleteDraft(current => ({ ...current, error: '', dependency: {
                    message: getApiErrorMessage(err, 'This norm is still used by stock ordering.'), details: data.details || null } }));
            } else if (data?.code === 'NORM_REASON_REQUIRED') {
                setDeleteDraft(current => ({ ...current, reasonError: getApiErrorMessage(err, 'Enter a reason for this delete.') }));
            } else {
                setDeleteDraft(current => ({ ...current, error: getApiErrorMessage(err, 'Delete failed.') }));
            }
        } finally { setDelBusy(false); }
    };

    /* ─── Deactivate / reactivate a product (W1-04 follow-up) ─────────── */
    /* A deactivated product keeps its slabs, norms and history but can no
       longer be ordered; its reviewed scopes are parked for re-review. A
       product with outstanding ordered pieces stays blocked until they are
       received or cancelled (owner decision): commitments never move to
       another product, so no remap is offered here. */
    const openProductState = (product) => { if (canEditStructure) setProductState({ ...EMPTY_PRODUCT_STATE, open: true, product }); };
    const closeProductState = () => setProductState(EMPTY_PRODUCT_STATE);
    const submitProductState = async (event) => {
        event?.preventDefault?.();
        const { product, reason, busy, blocked } = productState;
        if (!product || busy || blocked) return;
        const problem = reasonProblem(reason);
        if (problem) { setProductState(current => ({ ...current, reasonError: problem })); return; }
        const activate = product.is_active === false;
        setProductState(current => ({ ...current, busy: true, error: '' }));
        try {
            await orgApi.normsUpdateProduct(product.id, { is_active: activate, reason: reason.trim() });
            toast.success(activate ? `${product.name} is active again. Re-review its stock scopes before ordering.` : `${product.name} deactivated. It can no longer be ordered.`);
            setProductState(EMPTY_PRODUCT_STATE);
            loadProducts(activeId);
            if (String(product.id) === String(activeId)) reloadProductGrid();
            invalidateOrderCapacityViews(queryClient);
        } catch (err) {
            const data = err?.response?.data;
            if (data?.code === 'NORM_PRODUCT_HAS_OBLIGATIONS') {
                const scopes = Array.isArray(data.details?.scopes) ? data.details.scopes : [];
                setProductState(current => ({ ...current, busy: false, blocked: {
                    message: getApiErrorMessage(err, 'This product still has outstanding ordered pieces.'),
                    scopes: scopes.length, pcs: scopes.reduce((total, scope) => total + (Number(scope.outstanding_pcs) || 0), 0),
                } }));
                return;
            }
            setProductState(current => ({ ...current, busy: false,
                ...(data?.code === 'NORM_REASON_REQUIRED' ? { reasonError: getApiErrorMessage(err, 'Enter a reason.') } : { error: getApiErrorMessage(err, 'The product was not changed.') }) }));
        }
    };

    /* ─── Norm increase proposals (OQ-12) ─────────────────────────────── */
    const proposalLabel = (proposal) => `${proposal.branch_code || `Showroom ${proposal.branch_id}`} · ${proposal.product_name || 'Removed product'} · ${slabRangeText(proposal)}`;
    const resolveProposal = async (reason) => {
        if (!proposalAction || proposalBusy) return;
        const { kind, proposal } = proposalAction;
        setProposalBusy(true);
        let settled = false;
        try {
            const result = kind === 'approve'
                ? await orgApi.normsApproveProposal(proposal.id, reason)
                : await orgApi.normsRejectProposal(proposal.id, reason);
            toast.success(result.status === 'approved' ? `Approved. ${proposalLabel(proposal)} is now ${piecesText(result.norm_pcs)}.`
                : result.status === 'withdrawn' ? 'Proposal withdrawn. The saved norm is unchanged.'
                    : 'Proposal rejected. The saved norm is unchanged.');
            if (result.status === 'approved') invalidateOrderCapacityViews(queryClient);
            settled = true;
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'The proposal was not updated.'));
            /* Someone else already decided it, or the norm moved on: show the current state. */
            settled = ['NORM_PROPOSAL_RESOLVED', 'NORM_PROPOSAL_STALE', 'NORM_PROPOSAL_NOT_FOUND'].includes(err?.response?.data?.code);
        } finally { setProposalBusy(false); }
        if (!settled) return;
        setProposalAction(null);
        proposalsQ.refetch();
        if (activeId && !isUnconfiguredId(activeId)) {
            loadProducts(activeId);
            /* Never drop unsaved grid edits to show the change; saving reloads the grid. */
            if (!Object.keys(dirty).length) loadGrid();
        }
    };
    const proposalDialog = (() => {
        if (!proposalAction) return null;
        const { kind, proposal } = proposalAction;
        const change = `${piecesText(proposal.before_pcs)} → ${piecesText(proposal.proposed_pcs)}`;
        const by = proposal.proposed_by?.name || proposal.proposed_by_name || 'A branch manager';
        const why = proposal.reason ? ` Their reason: “${proposal.reason}”.` : '';
        if (kind === 'approve') {
            return { title: 'Approve norm increase?', confirmLabel: 'Approve increase', tone: 'primary',
                message: `${proposalLabel(proposal)}: ${change}. ${by} proposed it.${why} The ordering allowance grows as soon as you approve. Your reason is recorded in the norm change history.` };
        }
        if (kind === 'reject') {
            return { title: 'Reject norm increase?', confirmLabel: 'Reject increase', tone: 'danger',
                message: `${proposalLabel(proposal)}: ${change}. ${by} proposed it.${why} The saved norm stays as it is. Your reason is shown to the showroom.` };
        }
        return { title: 'Withdraw your proposal?', confirmLabel: 'Withdraw proposal', tone: 'danger',
            message: `${proposalLabel(proposal)}: ${change}. The saved norm stays as it is. You can propose again later.` };
    })();
    const proposalColumns = [
        { key: 'showroom', header: 'Showroom', render: row => row.branch_code ? `${row.branch_code}${row.branch_name ? ` - ${row.branch_name}` : ''}` : `Showroom ${row.branch_id}` },
        { key: 'slab', header: 'Product · slab', render: row => `${row.product_name || 'Removed product'} · ${slabRangeText(row)}` },
        { key: 'change', header: 'Saved → proposed', render: row => `${piecesText(row.before_pcs)} → ${piecesText(row.proposed_pcs)}`
            + (row.status === 'pending' && row.current_pcs !== row.before_pcs ? ` (saved now ${piecesText(row.current_pcs)})` : '') },
        { key: 'by', header: 'Proposed by', render: row => row.proposed_by?.name || 'Unnamed account' },
        { key: 'reason', header: 'Reason', render: row => row.reason || 'No reason recorded' },
        { key: 'when', header: 'When', render: row => historyWhen(row.created_at) },
        { key: 'status', header: 'Status', render: row => (
            <span title={row.resolution ? `${PROPOSAL_STATUS_TEXT[row.status] || row.status} by ${row.resolution.actor_name || 'an unnamed account'}${row.resolution.reason ? `: ${row.resolution.reason}` : ''}` : undefined}>
                <span className={`pill ${PROPOSAL_STATUS_PILL[row.status] || 'pill-muted'}`}>{PROPOSAL_STATUS_TEXT[row.status] || row.status}</span>
                {row.resolution?.actor_name ? ` ${row.resolution.actor_name}` : ''}
            </span>
        ) },
    ];
    const proposalRowActions = (row) => (row.can_approve || row.can_reject || row.can_withdraw ? (
        <>
            {row.can_approve && <AppButton variant="text" onClick={() => setProposalAction({ kind: 'approve', proposal: row })}>Approve</AppButton>}
            {row.can_reject && <AppButton variant="text" onClick={() => setProposalAction({ kind: 'reject', proposal: row })}>Reject</AppButton>}
            {row.can_withdraw && <AppButton variant="text" onClick={() => setProposalAction({ kind: 'withdraw', proposal: row })}>Withdraw</AppButton>}
        </>
    ) : null);

    /* ─── Whole slab layout (W4-03 follow-up) ──────────────────────────── */
    /* One save for every slab of the product: edit ranges, add rows, remove
       rows. Ordered lines that change slab are previewed and move with the
       layout in the same save; removed slabs name their saved norm values. */
    const layoutRowOf = (slab) => ({ key: `slab-${slab.id}`, id: slab.id, min_weight: String(Number(slab.min_weight)),
        max_weight: String(Number(slab.max_weight)), avg_weight: slab.avg_weight == null ? '' : String(Number(slab.avg_weight)) });
    const openLayout = () => {
        if (!canEditStructure || !grid) return;
        setLayout({ ...EMPTY_LAYOUT, open: true, rows: (grid.slabs || []).map(layoutRowOf) });
    };
    const closeLayout = () => { if (!layout.busy) setLayout(EMPTY_LAYOUT); };
    /* Any edit invalidates a preview and a value-count confirmation. */
    const editLayout = (change) => setLayout(current => ({ ...change(current), dirty: true, remap: null, acknowledge: false, valueCount: null, error: '' }));
    const updateLayoutRow = (index, field, value) => editLayout(current => ({ ...current,
        rows: current.rows.map((row, at) => (at === index ? { ...row, [field]: value } : row)),
        rowErrors: current.rowErrors.map((errors, at) => (at === index ? { ...errors, [field]: null } : errors)) }));
    const addLayoutRow = () => editLayout(current => {
        const last = current.rows[current.rows.length - 1];
        return { ...current, rows: [...current.rows, { key: `new-${Date.now()}-${current.rows.length}`, id: null,
            min_weight: last?.max_weight ?? '', max_weight: '', avg_weight: '' }] };
    });
    const removeLayoutRow = (index) => editLayout(current => ({ ...current, rows: current.rows.filter((_, at) => at !== index),
        rowErrors: current.rowErrors.filter((_, at) => at !== index) }));
    const layoutRowProblems = (rows) => {
        const errors = rows.map((row) => {
            const lo = Number(row.min_weight), hi = Number(row.max_weight), avg = Number(row.avg_weight);
            const problems = {};
            if (row.min_weight === '' || !Number.isFinite(lo) || lo < 0) problems.min_weight = 'Required (number).';
            if (row.max_weight === '' || !Number.isFinite(hi)) problems.max_weight = 'Required (number).';
            else if (hi <= lo) problems.max_weight = 'Must be greater than Min. Exact-weight slabs are not allowed.';
            if (row.avg_weight === '' || !Number.isFinite(avg) || avg < 0) problems.avg_weight = 'Required (number).';
            else if (!problems.min_weight && !problems.max_weight && (avg < lo || avg > hi)) problems.avg_weight = 'Avg must be between Min and Max.';
            return problems;
        });
        if (errors.every(problems => !Object.keys(problems).length)) {
            rows.forEach((row, index) => {
                const overlap = slabOverlapFor(Number(row.min_weight), Number(row.max_weight), rows.filter((_, at) => at !== index));
                if (overlap) errors[index] = { ...errors[index], max_weight: overlap };
            });
        }
        return errors;
    };
    const submitLayout = async ({ apply = false, acknowledge = layout.acknowledge } = {}) => {
        if (layout.busy || !activeId) return;
        const rowErrors = layoutRowProblems(layout.rows);
        const reasonError = reasonProblem(layout.reason);
        if (rowErrors.some(problems => Object.keys(problems).length) || reasonError) {
            setLayout(current => ({ ...current, rowErrors, reasonError }));
            focusInvalid(layoutFormRef);
            return;
        }
        const body = {
            slabs: layout.rows.map((row, index) => ({ ...(row.id ? { id: row.id } : {}), min_weight: Number(row.min_weight),
                max_weight: Number(row.max_weight), avg_weight: Number(row.avg_weight), sort_order: index })),
            reason: layout.reason.trim(),
            ...(layout.valueCount != null ? { confirm_value_count: layout.valueCount } : {}),
            ...(apply && layout.remap ? { remap: { expected_fingerprint: layout.remap.fingerprint, acknowledge_baseline_loss: acknowledge === true } }
                : acknowledge ? { remap: { acknowledge_baseline_loss: true } } : {}),
        };
        setLayout(current => ({ ...current, busy: true, error: '', rowErrors, reasonError: '' }));
        try {
            const result = await orgApi.normsSaveSlabLayout(activeId, body);
            toast.success(result.changed
                ? `Slab layout saved${result.remap?.moved ? `; ${plural(result.remap.moved, 'ordered line')} moved with it` : ''}.`
                : 'The slab layout did not change.');
            setLayout(EMPTY_LAYOUT);
            if (result.review_required_scopes?.length) setLayoutNotice({ productId: activeId, scopes: result.review_required_scopes });
            reloadProductGrid();
            loadProducts(activeId);
            if (result.changed) invalidateOrderCapacityViews(queryClient);
        } catch (err) {
            const data = err?.response?.data;
            const message = getApiErrorMessage(err, 'The slab layout was not saved. Your edits are kept.');
            if (data?.code === 'NORM_SLAB_REMAP_REQUIRED' && data.details?.remap) {
                setLayout(current => ({ ...current, busy: false, remap: data.details.remap, acknowledge: data.details.remap.acknowledge_baseline_loss === true }));
            } else if (data?.code === 'NORM_DELETE_CONFIRMATION_REQUIRED' && Number.isSafeInteger(data.details?.value_count)) {
                setLayout(current => ({ ...current, busy: false, valueCount: data.details.value_count }));
            } else if (data?.code === 'NORM_REASON_REQUIRED') {
                setLayout(current => ({ ...current, busy: false, reasonError: message }));
            } else {
                /* A changed preview or blocked lines: drop the preview; saving again previews the current state. */
                setLayout(current => ({ ...current, busy: false, error: message,
                    ...(String(data?.code || '').startsWith('REMAP_') ? { remap: null, acknowledge: false } : {}) }));
            }
        }
    };
    const layoutSlabText = (slabId, fallback) => {
        const slab = (grid?.slabs || []).find(row => String(row.id) === String(slabId));
        return slab ? slabRangeText(slab) : fallback ? slabRangeText(fallback) : 'a new slab';
    };
    const layoutRemapLines = layout.remap?.lines || [];
    const layoutMoving = layoutRemapLines.filter(line => line.moves);
    const layoutLinePager = useClientPager(layoutRemapLines);
    const layoutBlockedPager = useClientPager(layout.remap?.blocked_lines || []);
    const branchCodeOf = (branchId) => (grid?.branches || []).find(branch => String(branch.id) === String(branchId))?.code || `Showroom ${branchId}`;

    /* ─── Slab change history (fixed 15 per page, newest first) ───── */
    const loadSlabHistory = async (slab, page = 1) => {
        const requestId = ++historyRequestRef.current;
        setHistory(current => ({ ...current, page, loading: true, error: '' }));
        try {
            const res = await orgApi.normsSlabHistory(slab.id, page);
            if (requestId !== historyRequestRef.current) return;
            setHistory({ rows: Array.isArray(res?.data) ? res.data : [], page: res?.pagination?.page || page,
                pages: res?.pagination?.pages || 1, total: res?.pagination?.total || 0, loading: false, error: '' });
        } catch (err) {
            if (requestId === historyRequestRef.current) {
                setHistory(current => ({ ...current, loading: false, error: getApiErrorMessage(err, 'Could not load the change history.') }));
            }
        }
    };
    const openSlabHistory = (slab) => { setHistorySlab(slab); setHistory({ ...EMPTY_HISTORY, loading: true }); loadSlabHistory(slab, 1); };
    const closeSlabHistory = () => { historyRequestRef.current += 1; setHistorySlab(null); };
    const historyBranch = (branchId) => {
        if (branchId == null) return 'All showrooms';
        const branch = [...(grid?.branches || []), ...(mfgGrid?.branches || [])].find(row => String(row.id) === String(branchId));
        return branch ? `${branch.code}${branch.name ? ` - ${branch.name}` : ''}` : `Showroom ${branchId}`;
    };
    const historySlabText = (state) => state
        ? `${fmtD(state.min_weight, 3)}-${fmtD(state.max_weight, 3)} ${meta.unit}, ${state.avg_weight == null ? 'avg not set' : `avg ${fmtD(state.avg_weight, 3)} ${meta.unit}`}`
        : 'Not set';
    const historyChange = (row) => {
        if (row.event_type === 'norm_slab_changed') return `Slab ${row.action}`;
        if (row.event_type === 'mfg_norm_value_changed') {
            const mfgId = row.after?.mfg_type_id ?? row.before?.mfg_type_id;
            const mfg = (mfgGrid?.mfgTypes || []).find(type => String(type.id) === String(mfgId));
            return `MFG pieces · ${mfg?.name || `MFG type ${mfgId}`}`;
        }
        /* An approved increase (OQ-12) is recorded under the approver, with its proposer. */
        if (row.after?.proposal_id) return `Norm pieces · approved proposal from ${row.after.proposed_by_name || 'a branch manager'}`;
        return 'Norm pieces';
    };
    const historyValue = (row) => {
        if (row.event_type === 'norm_slab_changed') {
            if (row.action === 'created') return `Created ${historySlabText(row.after)}`;
            if (row.action === 'deleted') return `${historySlabText(row.before)} → deleted with ${plural(row.after?.deleted_value_count ?? 0, 'saved value')}`;
            return `${historySlabText(row.before)} → ${historySlabText(row.after)}`;
        }
        const pieces = (state) => state?.norm_pcs == null ? 'Not set' : `${fmtN(state.norm_pcs)} pcs`;
        return `${pieces(row.before)} → ${pieces(row.after)}`;
    };
    const historyWhen = (value) => { const date = new Date(value); return Number.isNaN(date.getTime()) ? 'Unknown time' : HISTORY_TIME.format(date); };
    const historyActor = (row) => row.actor_name || `${row.actor_type || 'Account'} #${row.actor_id ?? 'unknown'}`;
    const historyColumns = [
        { key: 'created_at', header: 'When', render: row => historyWhen(row.created_at) },
        { key: 'change', header: 'Change', render: historyChange },
        { key: 'branch', header: 'Showroom', render: row => historyBranch(row.branch_id) },
        { key: 'value', header: 'Before → after', render: historyValue },
        { key: 'actor', header: 'Changed by', render: historyActor },
        { key: 'reason', header: 'Reason', render: row => row.reason || 'No reason recorded' },
    ];

    const activeProduct = useMemo(
        () => products.find((p) => p.id === activeId) || null,
        [products, activeId],
    );

    /* ───── MFG-Type tab: load grid + save + add drawer ──────────── */
    const loadMfgGrid = () => requestMfgTransition(() => { mfgEditor.discard(); mfgEditor.reload(); }, 'reload this matrix');

    const getMfgCell = (mfgId, slabId, branchId) => {
        const k = `${mfgId}-${slabId}-${branchId}`;
        if (mfgDirty[k] !== undefined) return mfgDirty[k];
        return mfgGrid?.values?.[mfgId]?.[slabId]?.[branchId] ?? null;
    };
    const setMfgCell = (mfgId, slabId, branchId, raw) => {
        const error = mfgEditor.setCell(mfgId, slabId, branchId, String(raw ?? ''));
        if (error) toast.error(error);
    };
    /* Null for an uncovered showroom (and for a cell the server left unknown);
       a missing cell in a covered showroom is a measured zero. */
    const getMfgActual = (mfgId, slabId, branchId) => {
        if (!mfgCovered(branchId)) return null;
        const value = mfgGrid?.actuals?.[mfgId]?.[slabId]?.[branchId];
        return value === undefined ? 0 : value === null ? null : Number(value);
    };
    /* Same key shape as getMfgActual but returns SUM(weight) — backend
       fills the appropriate column for the category (NW or Carat). The
       MFG cell's "ACTUAL WEIGHT/CARAT" row uses this. */
    const getMfgActualWeight = (mfgId, slabId, branchId) => {
        if (!mfgCovered(branchId)) return null;
        const value = mfgGrid?.actualsWeight?.[mfgId]?.[slabId]?.[branchId];
        return value === undefined ? 0 : value === null ? null : Number(value);
    };
    const sumKnown = (values) => (values.some(value => value == null) ? null : values.reduce((total, value) => total + value, 0));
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
    /* The saved product norm for a (slab, branch), or null when none is set. */
    const getParentNorm = (slabId, branchId) => {
        const value = mfgGrid?.productVals?.[slabId]?.[branchId];
        return value === null || value === undefined ? null : Number(value);
    };

    /* Sum of the set MFG-Type norms per (slab, branch), or null when no MFG
       norm is set there — used to check MFG norms against the product norm. */
    const mfgSums = useMemo(() => {
        if (!mfgGrid) return {};
        const sums = {};  // { slabId: { branchId: sum | null } }
        for (const s of mfgGrid.slabs || []) {
            for (const b of mfgGrid.branches || []) {
                (sums[s.id] ??= {})[b.id] = normCellSum((mfgGrid.mfgTypes || []).map(m => getMfgCell(m.id, s.id, b.id))).setSum;
            }
        }
        return sums;
        // eslint-disable-next-line
    }, [mfgGrid, mfgDirty]);

    /* MFG total against the product norm: known only when both are set. */
    const mfgCheckDelta = (sum, parent) => (sum == null || parent == null ? null : sum - parent);

    const mfgDirtyCount = Object.keys(mfgDirty).length;
    /* `reason` comes from the reason drawer. The validation-only call in
       requestMfgSave passes none: the editor then marks the invalid cells and
       returns before any request is sent. */
    const onSaveMfg = async (reason) => {
        const result = await mfgEditor.save(reason);
        if (!mfgEditor.isVisible() || !mfgEditor.isCurrent()) return;
        if (result.saved) toast.success(`Saved ${result.saved} MFG norm cell${result.saved === 1 ? '' : 's'}.`);
        else if (result.invalid || result.failed) requestAnimationFrame(() => {
            const field = result.invalid && [...document.querySelectorAll('[data-mfg-cell]')]
                .find(element => element.dataset.mfgCell === result.invalid && element.getClientRects().length);
            (field || mfgFailureRef.current)?.focus();
        });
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
        setMfgNameError('');
        setMfgReasonError('');
        setMfgDrawer({ open: true });
        setMfgForm({ selected: [], manual: '', reason: '' });
        loadMfgSuggestions();
    };
    const closeAddMfg = () => { if (mfgForm.selected?.length || mfgForm.manual?.trim() || mfgForm.reason?.trim()) setDiscardEditor('mfg'); else setMfgDrawer({ open: false }); };
    const submitMfgAdd = async (e) => {
        e?.preventDefault?.();
        const selected = mfgForm.selected || [];
        const manual = (mfgForm.manual || '').split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
        const combined = Array.from(new Set([...selected, ...manual]));
        if (!combined.length) {
            setMfgNameError('Pick at least one MFG type or type a name.');
            mfgNameRef.current?.focus();
            return;
        }
        const reasonIssue = reasonProblem(mfgForm.reason);
        setMfgReasonError(reasonIssue);
        if (reasonIssue) return;
        try {
            const r = await orgApi.normsBulkCreateProducts({
                main_category: main,
                norm_type: 'mfg_type',
                names: combined,
                reason: mfgForm.reason.trim(),
            });
            toast.success(`Added ${r.added} MFG type${r.added === 1 ? '' : 's'}${r.skipped ? ` - ${r.skipped} already existed` : ''}.`);
            setMfgDrawer({ open: false });
            loadMfgGrid();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Save failed.'));
        }
    };
    const mobileProductOptions = useMemo(
        () => products.map((p) => ({
            value: p.id,
            label: p.name,
            hint: isUnconfiguredProduct(p) ? 'Found in stock · not configured'
                : `${p.slab_count} slab${p.slab_count === 1 ? '' : 's'} | Norm ${p.norm_total == null ? 'not set' : fmtN(p.norm_total)} | Actual ${p.actual_total == null ? 'no data' : fmtN(p.actual_total)}`,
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

    /* Per showroom on mobile: MFG norm sums count only set cells, and the
       actual total is null unless the showroom is covered (BUGF-02). */
    const mfgMobileTotals = useMemo(() => {
        const byBranch = {};
        if (!mfgGrid) return { byBranch };
        for (const b of mfgGrid.branches || []) {
            const cells = [], actuals = [];
            for (const mfg of mfgGrid.mfgTypes || []) {
                for (const s of mfgGrid.slabs || []) {
                    cells.push(getMfgCell(mfg.id, s.id, b.id));
                    actuals.push(getMfgActual(mfg.id, s.id, b.id));
                }
            }
            byBranch[b.id] = { norm: normCellSum(cells), actual: mfgCovered(b.id) ? sumKnown(actuals) : null };
        }
        return { byBranch };
        // eslint-disable-next-line
    }, [mfgGrid, mfgDirty, grid]);

    /* Mobile MFG totals: Actual and Diff read "No data" for an uncovered
       showroom, and Diff also needs every norm cell set. */
    const renderMfgMobileTotals = ({ norm, actual, covered, branch }) => {
        const known = covered && actual != null;
        const diff = known && norm.state === 'set' ? actual - norm.value : null;
        const unknown = known ? undefined : noDataTitle(mfgGrid, branch);
        return (
            <div className="mobile-norm-total is-branch">
                <span><em>Norm</em>{normSumText(norm)}</span>
                <span title={unknown}><em>Actual</em>{known ? fmtN(actual) : 'No data'}</span>
                <span className={diff == null ? 'is-zero' : diffClass(diff)} title={unknown}>
                    <em>Diff</em>{!known ? 'No data' : diff == null ? normSumText(norm) : diffFmt(diff)}
                </span>
            </div>
        );
    };

    const mfgTypeTotals = useMemo(() => {
        if (!mfgGrid) return {};
        const out = {};
        /* Desktop MFG totals: a norm total with no set cell is null ("Norm not
           set"). An actual total is null when any member is unknown, and the
           all-showroom total counts trading showrooms only, all of them covered. */
        const trading = (mfgGrid.branches || []).filter(b => !NOT_TRADING.has(mfgGrid.coverageStates?.[b.id]));
        const allCovered = mfgCovered(null);
        for (const mfg of mfgGrid.mfgTypes || []) {
            const cells = [];
            const byBranch = {};
            for (const s of mfgGrid.slabs || []) {
                for (const b of mfgGrid.branches || []) {
                    const cell = getMfgCell(mfg.id, s.id, b.id);
                    const entry = (byBranch[b.id] ??= { cells: [], actuals: [], weights: [] });
                    cells.push(cell);
                    entry.cells.push(cell);
                    entry.actuals.push(getMfgActual(mfg.id, s.id, b.id));
                    entry.weights.push(getMfgActualWeight(mfg.id, s.id, b.id));
                }
            }
            for (const entry of Object.values(byBranch)) {
                entry.norm = normCellSum(entry.cells).setSum;
                entry.actual = sumKnown(entry.actuals);
                entry.actualWt = sumKnown(entry.weights);
                entry.diff = entry.norm == null || entry.actual == null ? null : entry.actual - entry.norm;
            }
            const norm = normCellSum(cells).setSum;
            const actual = allCovered ? sumKnown(trading.map(b => byBranch[b.id]?.actual ?? null)) : null;
            const actualWt = allCovered ? sumKnown(trading.map(b => byBranch[b.id]?.actualWt ?? null)) : null;
            out[mfg.id] = { norm, actual, actualWt, diff: norm == null || actual == null ? null : actual - norm, byBranch };
        }
        return out;
    }, [mfgGrid, mfgDirty]);

    return (
        <div className="page stx stock-norms-page stock-matrix-page stock-overview-page">
            <div className="norms-layout rise d2">
                {/* ─── Left: Product list ─── */}
                <aside className="norms-sidebar">
                    {listError && <p role="alert">{listError} <AppButton variant="text" onClick={() => loadProducts()}>Retry products</AppButton></p>}
                    <header>
                        <h3>{typeLabel}s</h3>
                        {canEditStructure && (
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
                                /* Configured ids are numbers; a stock name that is not configured keeps its `unconfigured:` id. */
                                onChange={(v) => chooseProduct(!v ? null : isUnconfiguredId(v) ? String(v) : Number(v))}
                                options={mobileProductOptions}
                                placeholder={`Search ${typeLabel.toLowerCase()}...`}
                                disabled={!products.length || mfgSaving}
                                allowClear={false}
                            />
                        </div>
                        {activeProduct && !isUnconfiguredProduct(activeProduct) && (
                            <div className="mobile-product-summary-decision">
                                {renderNormDecisionCards({
                                    normV: activeProduct.norm_total ?? null,
                                    actV: activeProduct.actual_total ?? null,
                                    actMetric: grid?.actualMetricTotals?.grand || {
                                        pcs: activeProduct.actual_total ?? null,
                                        netWeight: 0,
                                        carat: 0,
                                    },
                                    salesMetric: grid?.sales3mTotals?.grand || {
                                        count: 0,
                                        qty: 0,
                                        netWeight: 0,
                                        carat: 0,
                                    },
                                    diffV: activeProduct.actual_total == null || activeProduct.norm_total == null
                                        ? null : Number(activeProduct.actual_total) - Number(activeProduct.norm_total),
                                    editable: false,
                                    /* Today's company-wide actual: unknown unless every trading showroom is verified. */
                                    coveredOverride: activeProduct.actual_total != null,
                                    drillTitle: `${activeProduct.name} actual stock`,
                                })}
                            </div>
                        )}
                    </div>
                    <div className="norms-search">
                        <AppInput label="Search products"
                            type="search"
                            value={productSearch}
                            onChange={setProductSearch}
                            placeholder={`Search ${typeLabel.toLowerCase()}s...`}
                            aria-label={`Search ${typeLabel.toLowerCase()}s`}
                        />
                        {productSearch && (
                            <AppButton variant="ghost" type="button"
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
                        {!busyList && products.length === 0 && (
                            <div className="np-empty">No {typeLabel.toLowerCase()}s yet for {meta.label}. Add one to start.</div>
                        )}
                        {!busyList && products.length > 0 && filtered.length === 0 && (
                            <div className="np-empty">No {typeLabel.toLowerCase()}s match &ldquo;{productSearch}&rdquo;.</div>
                        )}
                        {productPager.pageRows.map((p) => {
                            const unconfigured = isUnconfiguredProduct(p);
                            const diff = p.actual_total == null || p.norm_total == null ? null : Number(p.actual_total) - Number(p.norm_total);
                            return (
                            <div
                                key={p.id}
                                role="button"
                                tabIndex={0}
                                className={`np-item ${p.id === activeId ? 'is-active' : ''}`}
                                aria-disabled={mfgSaving || undefined}
                                onClick={() => chooseProduct(p.id)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                        e.preventDefault();
                                        chooseProduct(p.id);
                                    }
                                }}>
                                <div className="np-item-main">
                                    <span className="np-name">{p.name}</span>
                                    <span className="np-meta">
                                        {unconfigured ? 'Found in stock · not configured' : `${p.slab_count} slab${p.slab_count === 1 ? '' : 's'}`}
                                        {!unconfigured && p.is_active === false && (
                                            <> <span className="pill pill-muted" title="Deactivated: kept with its history, but it cannot be ordered.">Inactive</span></>
                                        )}
                                    </span>
                                    {!unconfigured && (
                                        <div className="np-stats">
                                            <span className="np-stat np-stat-norm" title={p.norm_total == null ? 'No showroom norm is set' : 'Norm (target)'}>
                                                <em>Norm</em> {p.norm_total == null ? 'Not set' : fmtN(p.norm_total)}
                                            </span>
                                            <span className="np-stat np-stat-act"
                                                  title={p.actual_total == null ? (ACTUAL_STATE_TEXT[p.actual_state] || 'Actual stock is not known.') : 'Actual stock today'}>
                                                <em>Actual</em> {p.actual_total == null ? '—' : fmtN(p.actual_total)}
                                            </span>
                                            {diff !== null && (
                                                <span className={`np-stat np-stat-diff ${diffClass(diff)}`} title="Actual - Norm">
                                                    {diffFmt(diff)}
                                                </span>
                                            )}
                                        </div>
                                    )}
                                </div>
                                {canEditStructure && !unconfigured && (
                                    <div className="np-actions">
                                        <AppButton variant="ghost" type="button" className="np-icon"
                                                onClick={(e) => { e.stopPropagation(); openEditProduct(p); }}
                                                aria-label="Edit">
                                            <IconEdit size={12}/>
                                        </AppButton>
                                        <AppButton variant="ghost" type="button" className="np-icon"
                                                onClick={(e) => { e.stopPropagation(); openProductState(p); }}
                                                aria-label={p.is_active === false ? `Reactivate ${p.name}` : `Deactivate ${p.name}`}
                                                title={p.is_active === false ? 'Reactivate' : 'Deactivate'}>
                                            {p.is_active === false ? <IconRotate size={12}/> : <IconX size={12}/>}
                                        </AppButton>
                                        <AppButton variant="ghost" type="button" className="np-icon danger"
                                                onClick={(e) => { e.stopPropagation(); requestDelete('product', p); }}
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
                    {gridError && <p role="alert">{gridError} <AppButton variant="text" onClick={loadGrid}>Retry norm grid</AppButton></p>}
                    {activeProduct && isUnconfiguredProduct(activeProduct) ? (
                        <div className="norms-empty norms-empty-center" role="status">
                            <h3>{activeProduct.name}</h3>
                            <p>Found in stock{activeProduct.actual_date ? ` on ${prettyDate(activeProduct.actual_date)}` : ''}, but not configured as a {meta.label} norm product.</p>
                            <p>Norms, slabs and ordering limits need a configured product. Names found in stock are never added automatically.</p>
                            {canEditStructure && (
                                <AppButton variant="primary" icon={<IconPlus size={13}/>} onClick={() => openAddProduct(activeProduct.name)}>
                                    Create product
                                </AppButton>
                            )}
                        </div>
                    ) : activeProduct ? (
                        <>
                            <header className="norms-main-head">
                                <div>
                                    <h3>{activeProduct.name}</h3>
                                    <p>{grid?.slabs?.length || 0} weight slab{(grid?.slabs?.length === 1) ? '' : 's'} - {grid?.branches?.length || 0} branches</p>
                                    {productTab === 'mfg_type' && <p className="norms-monitoring-note stx-alert" role="note">{MONITORING_NOTICE}</p>}
                                    {sourceNote && <p className="norms-source-note" role="note">{sourceNote}</p>}
                                    {canEditStructure && (
                                        <div className="norms-divisor-field"
                                             title="Divide FY sales by this number for stock-turn target. Empty / 0 = raw FY sales.">
                                            <AppInput label="Stock turn"
                                                id="stock-turn-divisor"
                                                type="number"
                                                inputMode="numeric"
                                                min="0"
                                                step="1"
                                                value={divisorDraft}
                                                placeholder="Raw"
                                                disabled={divisorSaving || !grid?.product?.id}
                                                onChange={value => { if (/^\d*$/.test(value)) setDivisorDraft(value); }}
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
                                        <AppButton variant="ghost" type="button"
                                                className={`norm-type-tab ${productTab === 'product' ? 'is-active' : ''}`}
                                                disabled={mfgSaving} onClick={() => chooseProductTab('product')}>
                                            Product Norms
                                        </AppButton>
                                        <AppButton variant="ghost" type="button"
                                                className={`norm-type-tab ${productTab === 'mfg_type' ? 'is-active' : ''}`}
                                                disabled={mfgSaving && productTab === 'mfg_type'} onClick={() => chooseProductTab('mfg_type')}>
                                            MFG Type Norms
                                        </AppButton>
                                    </div>
                                    <DateDisplayField
                                        value={asOfDate}
                                        max={maxToday()}
                                        onChange={chooseNormDate} disabled={mfgSaving}
                                        className="norms-date-picker"
                                    />
                                    {canEditStructure && productTab === 'product' && (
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
                                    {canEditStructure && productTab === 'product' && (grid?.slabs?.length ?? 0) > 0 && (
                                        <AppButton
                                            variant="secondary"
                                            size="sm"
                                            className="norm-icon-action"
                                            icon={<IconLayers size={12}/>}
                                            onClick={openLayout}
                                            disabled={busyGrid || productEditing}
                                            aria-label="Edit slab layout"
                                            title="Edit every slab of this product in one save"
                                        >
                                            Edit layout
                                        </AppButton>
                                    )}
                                    {canEdit && productTab === 'product' && (
                                        <AppButton
                                            variant="secondary"
                                            size="sm"
                                            className="norm-icon-action"
                                            icon={<IconClock size={12}/>}
                                            onClick={() => setProposalsOpen(true)}
                                            aria-label={`Norm increase approvals${pendingProposalCount ? `, ${pendingProposalCount} awaiting` : ''}`}
                                            title={canApproveIncreases ? 'Norm increases awaiting approval' : 'Your norm increase proposals'}
                                        >
                                            Approvals
                                            {pendingProposalCount ? <span className="norm-action-badge">{pendingProposalCount}</span> : null}
                                        </AppButton>
                                    )}
                                    {canEditStructure && productTab === 'mfg_type' && (
                                        <AppButton
                                            variant="secondary"
                                            size="sm"
                                            className="norm-icon-action"
                                            icon={<IconPlus size={12}/>}
                                            disabled={mfgSaving || busyMfgGrid}
                                            onClick={() => requestMfgTransition(openAddMfg, 'add a manufacturer type')}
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
                                        onClick={productTab === 'mfg_type' ? loadMfgGrid : reloadProductGrid}
                                        disabled={mfgSaving}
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
                                        const clearDirty   = isMfgTab ? mfgEditor.discard : () => setDirty({});
                                        const activeDirty  = isMfgTab ? mfgDirtyCount   : dirtyCount;
                                        const activeSaving = isMfgTab ? mfgSaving       : saving;
                                        const activeSave   = isMfgTab ? requestMfgSave  : onSave;
                                        return (
                                            <>
                                                {canEdit && !editing && (
                                                    <AppButton
                                                        variant="secondary"
                                                        size="sm"
                                                        className="norm-icon-action"
                                                        icon={<IconEdit size={12}/>}
                                                        onClick={() => setEditing(true)}
                                                        disabled={isMfgTab && (busyMfgGrid || !mfgGrid || Boolean(mfgLoadError))}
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
                                                        onClick={() => { if (isMfgTab) requestMfgTransition(clearDirty, 'cancel MFG editing'); else { clearDirty(); setEditing(false); } }}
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
                                                        disabled={!activeDirty || activeSaving || (isMfgTab && (busyMfgGrid || Boolean(mfgLoadError) || Boolean(mfgConflict)))}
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

                            {productTab === 'product' && layoutNotice && String(layoutNotice.productId) === String(activeId) && (
                                <div className="stx-alerts" role="status">
                                    <p className="stx-alert is-warn">
                                        {plural(layoutNotice.scopes.length, 'stock scope')} of this product need re-review before ordering resumes.
                                        {' '}Re-review first the scope{layoutNotice.scopes.filter(scope => scope.interval_shrinks).length === 1 ? '' : 's'} whose slab got narrower.
                                        {' '}
                                        {[...new Set(layoutNotice.scopes.map(scope => scope.branch_id))].filter(id => id != null).map(branchId => (
                                            <Fragment key={branchId}>
                                                <Link to={`/vendors/capacity-review?tab=scopes&branch_id=${branchId}`}>Review {branchCodeOf(branchId)} scopes</Link>{' '}
                                            </Fragment>
                                        ))}
                                        <AppButton variant="text" onClick={() => setLayoutNotice(null)}>Dismiss</AppButton>
                                    </p>
                                </div>
                            )}

                            {productTab === 'product' && busyGrid && !grid && <div className="norms-grid-wrap is-loading-shell" aria-busy="true" />}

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
                                                {productSlabWarnings.length > 0 && (
                                                    <div className="stx-alerts" role="note">
                                                        {productSlabWarnings.map(text => <p key={text} className="stx-alert is-warn">{text}</p>)}
                                                    </div>
                                                )}
                                                <div className="mobile-branch-groups">
                                                    {mobileBranches.map((branch) => {
                                                        /* No set cell gives normV null, shown as "Norm not set" (BUGF-02). */
                                                        const bNorm = totals.norm.byBranch[branch.id] ?? null;
                                                        const bAct = totals.actual.byBranch[branch.id] ?? null;
                                                        const bDiff = bAct == null || bNorm == null ? null : bAct - bNorm;
                                                        const bMetric = metricTotal('byBranch', branch.id, bAct);
                                                        const bSales = salesTotal('byBranch', branch.id);
                                                        const bOpen = !!openMobBranch[branch.id];
                                                        return (
                                                            <section key={branch.id} className={`mobile-branch-group ${bOpen ? 'is-open' : ''}`}>
                                                                <AppButton variant="ghost" type="button"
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
                                                                <div className="mobile-showroom-decision">
                                                                    {renderNormDecisionCards({
                                                                        branch,
                                                                        normV: bNorm,
                                                                        actV: bAct,
                                                                        actMetric: bMetric,
                                                                        salesMetric: bSales,
                                                                        diffV: bDiff,
                                                                        editable: false,
                                                                        drillTitle: `${branch.code} actual stock`,
                                                                    })}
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
                                                                        const diffV = actV == null ? null : actV - normV;
                                                                        return (
                                                                            <article key={s.id} className={`mobile-norm-card ${isDirty ? 'is-dirty' : ''}`}>
                                                                                <div className="mobile-norm-card-head">
                                                                                    <div>
                                                                                        <span className="mobile-norm-kicker">Weight slab ({meta.unit})</span>
                                                                                        <strong>{Number(s.min_weight)} - {Number(s.max_weight)}</strong>
                                                                                    </div>
                                                                                    {mobileBranchId !== ALL_BRANCHES && (
                                                                                        <div className="mobile-norm-actions">
                                                                                            <AppButton variant="ghost" type="button" className="np-icon"
                                                                                                    onClick={() => openSlabHistory(s)} aria-label="Slab change history" title="Change history">
                                                                                                <IconClock size={11}/>
                                                                                            </AppButton>
                                                                                            {canEditStructure && (
                                                                                                <>
                                                                                                    <AppButton variant="ghost" type="button" className="np-icon"
                                                                                                            onClick={() => openEditSlab(s)} aria-label="Edit slab">
                                                                                                        <IconEdit size={11}/>
                                                                                                    </AppButton>
                                                                                                    <AppButton variant="ghost" type="button" className="np-icon danger"
                                                                                                            onClick={() => requestDelete('slab', s)}
                                                                                                            aria-label="Delete slab">
                                                                                                        <IconTrash size={11}/>
                                                                                                    </AppButton>
                                                                                                </>
                                                                                            )}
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
                                                        {grid.coverageStates?.[b.id] === 'interim' && (
                                                            <span className="pill pill-soft" title="Interim completeness: today's stock fetch succeeded with rows, but it is not a verified manifest.">Interim</span>
                                                        )}
                                                    </th>
                                                ))}
                                                <th className="ng-total-col">Total</th>
                                                <th className="ng-action-col">Actions</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {grid.slabs.map((s) => {
                                                const rowNorm = totals.norm.bySlab[s.id]   ?? null;
                                                const rowAct  = totals.actual.bySlab[s.id] ?? null;
                                                const rowDiff = rowAct == null || rowNorm == null ? null : rowAct - rowNorm;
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
                                                            <span className="ng-slab-avg is-missing"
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
                                                        const diffV   = actV == null ? null : actV - normV;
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
                                                        <AppButton variant="ghost" type="button" className="np-icon"
                                                                onClick={() => openSlabHistory(s)} aria-label="Slab change history" title="Change history">
                                                            <IconClock size={11}/>
                                                        </AppButton>
                                                        {canEditStructure && (
                                                            <>
                                                                <AppButton variant="ghost" type="button" className="np-icon"
                                                                        onClick={() => openEditSlab(s)} aria-label="Edit slab">
                                                                    <IconEdit size={11}/>
                                                                </AppButton>
                                                                <AppButton variant="ghost" type="button" className="np-icon danger"
                                                                        onClick={() => requestDelete('slab', s)}
                                                                        aria-label="Delete slab">
                                                                    <IconTrash size={11}/>
                                                                </AppButton>
                                                            </>
                                                        )}
                                                    </td>
                                                </tr>
                                            );})}
                                            {productSlabWarnings.length > 0 && (
                                                <tr className="ng-slab-warning-row">
                                                    <td colSpan={grid.branches.length + 3} role="note">
                                                        <div className="stx-alerts">
                                                            {productSlabWarnings.map(text => <p key={text} className="stx-alert is-warn">{text}</p>)}
                                                        </div>
                                                    </td>
                                                </tr>
                                            )}
                                            <tr className="ng-totals-row">
                                                <td className="ng-slab"><strong>TOTAL</strong></td>
                                                {grid.branches.map((b) => {
                                                    const n = totals.norm.byBranch[b.id]   ?? null;
                                                    const a = totals.actual.byBranch[b.id] ?? null;
                                                    const d = a == null || n == null ? null : a - n;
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
                                                        diffV: totals.actual.grand == null || totals.norm.grand == null ? null : totals.actual.grand - totals.norm.grand,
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
                                    {mfgGrid?.meta?.unconfiguredMfgTypes?.length > 0 && (
                                        <p className="norms-monitoring-note stx-alert" role="note">
                                            Found in this product&apos;s stock but not configured: {mfgGrid.meta.unconfiguredMfgTypes.join(', ')}.
                                            {canEditStructure ? ' Add them with Add MFG Type to set their norms.' : ' Ask inventory to add them before setting norms.'}
                                        </p>
                                    )}
                                    {(mfgLoadError || mfgSaveError) && <div id="mfg-matrix-failure" ref={mfgFailureRef} className="norms-empty" role="alert" tabIndex={-1}>
                                        <p>{mfgSaveError || mfgLoadError}</p>
                                        {mfgLoadError && <AppButton variant="secondary" size="sm" onClick={loadMfgGrid} disabled={mfgSaving}>Retry MFG grid</AppButton>}
                                        {mfgConflict && <AppButton variant="secondary" onClick={() => setMfgReviewScope(mfgEditor.scopeKey)}>Review saved values</AppButton>}
                                    </div>}
                                    {busyMfgGrid && !mfgGrid && <div className="norms-grid-wrap is-loading-shell" aria-busy="true" />}

                                    {mfgGrid && (mfgGrid.slabs || []).length === 0 && (
                                        <div className="norms-empty">
                                            No weight slabs on this product yet. Add slabs in <b>Product Norms</b> tab first.
                                        </div>
                                    )}

                                    {mfgGrid && (mfgGrid.mfgTypes || []).length === 0 && (mfgGrid.slabs || []).length > 0 && (
                                        <div className="norms-empty">
                                            No MFG types yet for <b>{activeProduct.name}</b>.
                                            {canEditStructure && <> Click <b>Add MFG Type</b> to start.</>}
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
                                                                const bTotals = mfgMobileTotals.byBranch[branch.id] || { norm: normCellSum([]), actual: null };
                                                                const bCovered = mfgCovered(branch.id);
                                                                const bOpen = !!openMobBranch[`mfg-${branch.id}`];
                                                                return (
                                                                    <section key={branch.id} className={`mobile-branch-group ${bOpen ? 'is-open' : ''}`}>
                                                                        <AppButton variant="ghost" type="button"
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
                                                                        {renderMfgMobileTotals({ norm: bTotals.norm, actual: bTotals.actual, covered: bCovered, branch })}

                                                                        {bOpen && (
                                                                        <>
                                                                        <div className="mobile-mfg-type-list">
                                                                            {mfgGrid.mfgTypes.map((mfg) => {
                                                                                const mfgNorm = normCellSum(mfgGrid.slabs.map(s => getMfgCell(mfg.id, s.id, branch.id)));
                                                                                const mfgAct = bCovered ? sumKnown(mfgGrid.slabs.map(s => getMfgActual(mfg.id, s.id, branch.id))) : null;
                                                                                const mfgKey = `${branch.id}-${mfg.id}`;
                                                                                const mOpen = !!openMobMfg[mfgKey];
                                                                                return (
                                                                                    <section key={mfg.id} className={`mobile-mfg-type ${mOpen ? 'is-open' : ''}`}>
                                                                                        <AppButton variant="ghost" type="button"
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
                                                                                        {renderMfgMobileTotals({ norm: mfgNorm, actual: mfgAct, covered: bCovered, branch })}
                                                                                        <div className="mobile-norm-list">
                                                                                            {mfgGrid.slabs.map((s) => {
                                                                                                const key = `${mfg.id}-${s.id}-${branch.id}`;
                                                                                                const isDirty = mfgDirty[key] !== undefined;
                                                                                                const normCell = getMfgCell(mfg.id, s.id, branch.id);
                                                                                                const normSet = normCell !== null && normCell !== undefined && normCell !== '';
                                                                                                const actV = getMfgActual(mfg.id, s.id, branch.id);
                                                                                                const diffV = actV != null && normSet ? actV - Number(normCell) : null;
                                                                                                return (
                                                                                                    <article key={s.id} className={`mobile-norm-card ${isDirty ? 'is-dirty' : ''}`}>
                                                                                                        <div className="mobile-norm-card-head">
                                                                                                            <div>
                                                                                                                <span className="mobile-norm-kicker">Weight slab ({meta.unit})</span>
                                                                                                                <strong>{Number(s.min_weight)} - {Number(s.max_weight)}</strong>
                                                                                                            </div>
                                                                                                        </div>
                                                                                                        <div className="mobile-norm-metrics">
                                                                                                            <AppInput label="Norm" inputMode="numeric"
                                                                                                                aria-label={`${branch.code} ${mfg.name} ${s.min_weight}-${s.max_weight} norm pcs`}
                                                                                                                data-mfg-cell={mfgCellKey(mfg.id, s.id, branch.id)}
                                                                                                                aria-invalid={mfgCellErrors[mfgCellKey(mfg.id, s.id, branch.id)] ? 'true' : undefined}
                                                                                                                aria-describedby={mfgCellErrors[mfgCellKey(mfg.id, s.id, branch.id)] ? 'mfg-matrix-failure' : undefined}
                                                                                                                value={getMfgCell(mfg.id, s.id, branch.id) ?? ''}
                                                                                                                onChange={value => editingMfg && setMfgCell(mfg.id, s.id, branch.id, value)}
                                                                                                                onFocus={event => event.target.select()} readOnly={!editingMfg} disabled={mfgSaving || busyMfgGrid || Boolean(mfgConflict)} />
                                                                                                            <span title={actV == null ? noDataTitle(mfgGrid, branch) : undefined}><em>Actual</em>{actV == null ? 'No data' : fmtN(actV)}</span>
                                                                                                            <span className={diffV == null ? 'is-zero' : diffClass(diffV)}>
                                                                                                                <em>Diff</em>{actV == null ? 'No data' : !normSet ? 'Not set' : diffFmt(diffV)}
                                                                                                            </span>
                                                                                                        </div>
                                                                                                        <div className="mobile-norm-sales">
                                                                                                            {salesLine(getMfgSales(mfg.id, s.id, branch.id))}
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
                                                                            let offCount = 0, knownCount = 0;
                                                                            for (const s of mfgGrid.slabs) {
                                                                                const delta = mfgCheckDelta(mfgSums[s.id]?.[branch.id] ?? null, getParentNorm(s.id, branch.id));
                                                                                if (delta != null) knownCount += 1;
                                                                                if (delta != null && delta !== 0) offCount += 1;
                                                                            }
                                                                            const status = !knownCount ? 'unset' : offCount === 0 ? 'ok' : 'off';
                                                                            return (
                                                                            <section className={`mobile-mfg-checks-card ${cOpen ? 'is-open' : ''} is-${status}`}>
                                                                                <AppButton variant="ghost" type="button"
                                                                                        className="mobile-mfg-checks-toggle"
                                                                                        aria-expanded={cOpen}
                                                                                        onClick={() => toggleMobChecks(branch.id)}>
                                                                                    <div>
                                                                                        <span>Check</span>
                                                                                        <strong>VS Product Norm</strong>
                                                                                    </div>
                                                                                    <span className={`mobile-mfg-checks-badge is-${status}`}>
                                                                                        {status === 'unset' ? 'Not set' : status === 'ok' ? 'All match' : `${offCount} off`}
                                                                                    </span>
                                                                                    <span className="mobile-branch-chev" aria-hidden>
                                                                                        <IconExpand open={cOpen} />
                                                                                    </span>
                                                                                </AppButton>
                                                                                {cOpen && (
                                                                                <div className="mobile-mfg-checks-list">
                                                                                    {mfgGrid.slabs.map((s) => {
                                                                                        const sum = mfgSums[s.id]?.[branch.id] ?? null;
                                                                                        const parent = getParentNorm(s.id, branch.id);
                                                                                        const delta = mfgCheckDelta(sum, parent);
                                                                                        const cls = delta == null
                                                                                            ? 'is-zero'
                                                                                            : (delta === 0 ? 'is-pos' : (delta > 0 ? 'is-neg' : 'is-warn'));
                                                                                        return (
                                                                                            <div key={s.id} className={`mobile-mfg-check ${cls}`}>
                                                                                                <strong>{Number(s.min_weight)} - {Number(s.max_weight)}</strong>
                                                                                                <span className="mobile-mfg-check-vals">
                                                                                                    <em className="sum">{sum == null ? 'Not set' : fmtN(sum)}</em>
                                                                                                    <em className="sep">/</em>
                                                                                                    <em className="parent">{parent == null ? 'Not set' : fmtN(parent)}</em>
                                                                                                </span>
                                                                                                {delta != null && delta !== 0 && (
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
                                                                    const branchTotal = mfgTypeTotals[mfg.id]?.byBranch?.[b.id] || { norm: null, actual: null, actualWt: null, diff: null };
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
                                                                                coveredOverride: mfgCovered(b.id),
                                                                                coverageSource: mfgGrid,
                                                                            })}
                                                                        </td>
                                                                    );
                                                                })}
                                                                <td className="ng-total ng-total-decision mfg-group-total">
                                                                    {renderNormDecisionCards({
                                                                        slab: null,
                                                                        normV: mfgTypeTotals[mfg.id]?.norm ?? null,
                                                                        actV: mfgTypeTotals[mfg.id]?.actual ?? null,
                                                                        actMetric: isDiamondNorm
                                                                            ? { pcs: mfgTypeTotals[mfg.id]?.actual || 0, netWeight: 0,                                       carat: mfgTypeTotals[mfg.id]?.actualWt || 0 }
                                                                            : { pcs: mfgTypeTotals[mfg.id]?.actual || 0, netWeight: mfgTypeTotals[mfg.id]?.actualWt || 0, carat: 0 },
                                                                        salesMetric: getMfgSalesTotal(mfg.id),
                                                                        diffV: mfgTypeTotals[mfg.id]?.diff ?? null,
                                                                        editable: false,
                                                                        drillTitle: `MFG ${mfg.name || ''} grand total`,
                                                                        avgOverride: null,
                                                                        coveredOverride: mfgCovered(null),
                                                                        coverageSource: mfgGrid,
                                                                    })}
                                                                </td>
                                                            </tr>
                                                            {mfgGrid.slabs.map((s) => {
                                                                /* Row total: norms sum the set cells; the actual is known only
                                                                   when every trading showroom is covered and measured. */
                                                                const rowCells = mfgGrid.branches.map(b => getMfgCell(mfg.id, s.id, b.id));
                                                                const rowNorm = normCellSum(rowCells).setSum;
                                                                const rowTrading = mfgGrid.branches.filter(b => !NOT_TRADING.has(mfgGrid.coverageStates?.[b.id]));
                                                                const rowAct = mfgCovered(null) ? sumKnown(rowTrading.map(b => getMfgActual(mfg.id, s.id, b.id))) : null;
                                                                const rowActWt = mfgCovered(null) ? sumKnown(rowTrading.map(b => getMfgActualWeight(mfg.id, s.id, b.id))) : null;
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
                                                                            <span className="ng-slab-avg is-missing"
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
                                                                        const diffV = actV == null ? null : actV - normV;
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
                                                                                    normInputIdentity: mfgCellKey(mfg.id, s.id, b.id),
                                                                                    onNormInputChange: (val) => setMfgCell(mfg.id, s.id, b.id, val),
                                                                                    avgOverride: getMfgAvgWeight(mfg.id, s.id, b.id),
                                                                                    editingOverride: editingMfg,
                                                                                    onDrillOverride: null,
                                                                                    coveredOverride: mfgCovered(b.id),
                                                                                    coverageSource: mfgGrid,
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
                                                                            diffV: rowNorm == null || rowAct == null ? null : rowAct - rowNorm,
                                                                            editable: false,
                                                                            coveredOverride: mfgCovered(null),
                                                                            coverageSource: mfgGrid,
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
                                                        /* Check row: sums of set norms only; "Not set" when none is set. */
                                                        const setSumOf = values => normCellSum(values).setSum;
                                                        const sumNorm = setSumOf(mfgGrid.branches.map(b => mfgSums[s.id]?.[b.id] ?? null));
                                                        const sumParent = setSumOf(mfgGrid.branches.map(b => getParentNorm(s.id, b.id)));
                                                        const sumDelta = mfgCheckDelta(sumNorm, sumParent);
                                                        return (
                                                        <tr key={`sum-${s.id}`} className="mfg-sum-row">
                                                            <td className="ng-slab" style={{ fontSize: 11 }}>
                                                                <span className="mfg-sum-slab">
                                                                    <em>Slab</em>
                                                                    {Number(s.min_weight)} - {Number(s.max_weight)}
                                                                </span>
                                                            </td>
                                                            {mfgGrid.branches.map((b) => {
                                                                const sum = mfgSums[s.id]?.[b.id] ?? null;
                                                                const parent = getParentNorm(s.id, b.id);
                                                                const delta = mfgCheckDelta(sum, parent);
                                                                const compareClass = delta == null
                                                                    ? 'is-zero'
                                                                    : (delta === 0 ? 'is-zero' : (delta > 0 ? 'is-neg' : 'is-warn'));
                                                                return (
                                                                    <td key={b.id} className="mfg-sum-cell"
                                                                        title={parent == null
                                                                            ? 'No product norm set'
                                                                            : sum == null ? 'No MFG norm set'
                                                                            : delta === 0 ? 'Matches product norm'
                                                                                : delta > 0 ? `Over by ${delta}` : `Under by ${Math.abs(delta)} (suggest +${Math.abs(delta)})`}>
                                                                        <div className="ng-stack mfg-compare-stack">
                                                                            <span className="ng-stack-norm-ro">{sum == null ? 'Not set' : fmtN(sum)}</span>
                                                                            <span className="mfg-parent-pill">{parent == null ? 'Not set' : fmtN(parent)}</span>
                                                                            <span className={`ng-stack-diff ${compareClass}`}>
                                                                                {delta == null ? 'Not set' : delta === 0 ? 'Match' : diffFmt(delta)}
                                                                            </span>
                                                                        </div>
                                                                    </td>
                                                                );
                                                            })}
                                                            <td className="ng-grand mfg-sum-cell">
                                                                <div className="ng-stack mfg-compare-stack">
                                                                    <span className="ng-stack-norm-ro">{sumNorm == null ? 'Not set' : fmtN(sumNorm)}</span>
                                                                    <span className="mfg-parent-pill">{sumParent == null ? 'Not set' : fmtN(sumParent)}</span>
                                                                    <span className={`ng-stack-diff ${
                                                                        sumDelta == null || sumDelta === 0
                                                                            ? 'is-zero'
                                                                            : (sumDelta > 0 ? 'is-neg' : 'is-warn')
                                                                    }`}>
                                                                        {sumDelta == null ? 'Not set' : sumDelta === 0 ? 'Match' : diffFmt(sumDelta)}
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
                            {canEditStructure && (
                                <AppButton variant="primary" onClick={openAddProduct}
                                        style={{ marginTop: 12, padding: '11px 18px' }}>
                                    <IconPlus size={13}/> Add First {typeLabel}
                                </AppButton>
                            )}
                        </div>
                    )}
                </section>
            </div>

            {/* Norm Coverage moved to its own screen (design D-Norm-coverage-to-order-t-1). */}
            {canViewCapacity && (
                <div className="norm-coverage-link">
                    <p>See what each showroom slab of {meta.label} can order: norm, stock, incoming and orderable pieces.</p>
                    <AppButton variant="secondary" size="sm" onClick={() => navigate(`/stock/norm-coverage/${main}`)}>
                        Open norm coverage
                    </AppButton>
                </div>
            )}

            {/* ─── Product Add/Edit Drawer ─── */}
            {orderSelection && <NormOrderDrawer key={`${orderSelection.branch.id}:${orderSelection.slab.id}`}
                selection={orderSelection} onClose={() => setOrderSelection(null)}
                onOpenCart={branchId => { setOrderSelection(null); setOrderCartBranch(branchId); }} />}
            <VendorCartDrawer open={orderCartBranch !== null} initialBranchId={orderCartBranch}
                onClose={() => setOrderCartBranch(null)} />

            <FormDrawer open={productDrawer.open} onClose={closeProductDrawer}
                title={productDrawer.editing ? `Edit ${typeLabel}` : `Add ${meta.label} ${typeLabel}s`}
                sub="Select stock product names or enter them manually. Product names do not establish an ordering mapping."
                footer={<><AppButton variant="ghost" onClick={closeProductDrawer} disabled={savingProduct}>Cancel</AppButton>
                    <AppButton variant="primary" onClick={submitProduct} loading={savingProduct}>{productDrawer.editing ? 'Save product' : 'Add products'}</AppButton></>}>
                <form ref={productFormRef} noValidate onSubmit={submitProduct} className="drawer-form">
                    {productDrawer.editing ? <AppInput label="Product name" required autoFocus value={productForm.name}
                        error={productErr.name} disabled={savingProduct} onChange={value => { setProductForm(current => ({ ...current, name: value })); setProductErr({}); }} /> : <>
                        <div className="app-field"><span id="norm-stock-products-label" className="app-field__label">Products from stock data</span>
                        <SearchableSelect ariaLabelledBy="norm-stock-products-label" multi value={productForm.selected} disabled={savingProduct || busySugg}
                            onChange={value => { setProductForm(current => ({ ...current, selected: value })); setProductErr({}); }}
                            options={suggestions.map(value => ({ value, label: value }))} placeholder={busySugg ? 'Loading products...' : 'Search stock products...'} /></div>
                        <AppTextarea label="Product names" value={productForm.manual || ''} rows={3}
                            hint="Enter one name per line, or separate names with commas." error={productErr.selected} disabled={savingProduct}
                            onChange={value => { setProductForm(current => ({ ...current, manual: value })); setProductErr({}); }} />
                    </>}
                    <AppTextarea label="Reason for this change" required value={productForm.reason || ''} rows={2}
                        hint="Products apply to every showroom. Recorded with your name in the norm change history." error={productErr.reason} disabled={savingProduct}
                        onChange={value => { setProductForm(current => ({ ...current, reason: value })); setProductErr({}); }} />
                </form>
            </FormDrawer>

            <FormDrawer open={slabDrawer.open} onClose={closeSlabDrawer}
                title={slabDrawer.editing ? 'Edit Weight Slab' : 'Add Weight Slabs'}
                sub={`Min, Max and Avg are required in ${meta.unitLong}. Avg determines the norm weight.`}
                footer={<><AppButton variant="ghost" onClick={closeSlabDrawer} disabled={savingSlabs}>Cancel</AppButton>
                    <AppButton variant="primary" onClick={submitSlab} loading={savingSlabs}>{slabDrawer.editing ? 'Save slab' : `Save ${slabRows.length} slab${slabRows.length === 1 ? '' : 's'}`}</AppButton></>}>
                <form ref={slabFormRef} noValidate onSubmit={submitSlab} className="drawer-form">
                    <div className="norm-slab-editor">
                        {(slabDrawer.editing ? [slabForm] : slabRows).map((row, index) => <fieldset key={index} className="norm-slab-editor__row">
                            <legend>Slab {index + 1}</legend>
                            {['min_weight', 'max_weight', 'avg_weight'].map((field, fieldIndex) => <AppInput key={field}
                                label={`${['Min', 'Max', 'Avg'][fieldIndex]} (${meta.unit})`} required inputMode="decimal" value={row[field]}
                                error={slabDrawer.editing ? slabErr[field] : slabRowsErr[index]?.[field]} disabled={savingSlabs}
                                autoFocus={index === 0 && fieldIndex === 0}
                                onChange={value => { if (slabDrawer.editing) { setSlabForm(current => ({ ...current, [field]: value })); setSlabErr(current => ({ ...current, [field]: null })); }
                                    else updateSlabRow(index, field, value); }} />)}
                            {!slabDrawer.editing && <AppButton variant="ghost" onClick={() => removeSlabRow(index)} disabled={savingSlabs || slabRows.length <= 1}
                                aria-label={`Remove slab ${index + 1}`}>Remove row</AppButton>}
                        </fieldset>)}
                    </div>
                    {!slabDrawer.editing && <AppButton variant="secondary" onClick={addSlabRow} disabled={savingSlabs}>Add another row</AppButton>}
                    <AppTextarea label="Reason for this change" required value={slabReason} rows={2} error={slabReasonError}
                        hint="Slabs apply to every showroom. Recorded with your name in the norm change history." disabled={savingSlabs}
                        onChange={value => { setSlabReason(value); setSlabReasonError(''); }} />
                </form>
            </FormDrawer>

            <FormDrawer open={Boolean(mfgConflict) && mfgReviewScope === mfgEditor.scopeKey}
                title="Review MFG norm changes" sub="Compare the saved values with your draft. Keeping your changes does not save them; review the matrix and choose Save norms when ready."
                onClose={() => setMfgReviewScope(null)} footer={<>
                    <AppButton variant="secondary" onClick={() => { mfgEditor.resolveConflict(false); setMfgReviewScope(null); }}>Use saved values</AppButton>
                    <AppButton variant="primary" onClick={() => { mfgEditor.resolveConflict(true); setMfgReviewScope(null); }}>Keep my changes</AppButton>
                </>}>
                <AppDataTable caption="MFG norm conflict comparison" rows={mfgReviewPager.pageRows} getRowId={row => row.id}
                    columns={[{ key: 'label', header: 'Norm cell' }, { key: 'savedLabel', header: 'Saved now' }, { key: 'draftLabel', header: 'Your draft' }]}
                    minRows={15} mobileCard={row => <MobileDataCard title={row.label} fields={[{ label: 'Saved now', value: row.savedLabel }, { label: 'Your draft', value: row.draftLabel }]} />}
                    pagination={{ page: mfgReviewPager.page, pageCount: mfgReviewPager.pages, totalRecords: mfgReviewPager.filteredTotal, onChange: mfgReviewPager.setPage }} />
            </FormDrawer>
            <ConfirmDialog open={Boolean(mfgTransition) && mfgTransition.scope === mfgEditor.scopeKey} title="Discard MFG norm changes?"
                message={`Your unsaved MFG norm cells for ${activeProduct?.name || 'this product'} will be discarded before you ${mfgTransition?.reason || 'continue'}.`}
                confirmLabel="Discard MFG changes" cancelLabel="Keep editing" tone="warning" busy={mfgSaving}
                onCancel={() => setMfgTransition(null)} onConfirm={() => {
                    if (mfgEditor.read().saving || mfgTransition?.scope !== mfgEditor.scopeKey) return;
                    const action = mfgTransition.action; mfgEditor.discard(); setMfgTransition(null); action();
                }} />
            <ConfirmDialog open={Boolean(discardEditor)} title="Discard norm changes?" message="Your unsaved changes in this editor will be discarded."
                confirmLabel="Discard changes" tone="warning" onCancel={() => setDiscardEditor(null)} onConfirm={() => {
                    if (discardEditor === 'product') setProductDrawer({ open: false, editing: null });
                    if (discardEditor === 'slab') setSlabDrawer({ open: false, editing: null });
                    if (discardEditor === 'mfg') setMfgDrawer({ open: false });
                    setDiscardEditor(null);
                }} />
            <FormDrawer open={deleteDraft.open} onClose={closeDeleteDrawer}
                title={deleteDraft.kind === 'product' ? 'Delete product' : 'Delete weight slab'}
                sub="Norm structure is shared by every showroom. Deleted values stay in the norm change history."
                footer={<><AppButton variant="ghost" onClick={closeDeleteDrawer} disabled={delBusy}>Cancel</AppButton>
                    <AppButton variant="danger" icon={<IconTrash size={13}/>} onClick={onDelete} loading={delBusy} disabled={Boolean(deleteDraft.dependency)}>
                        {deleteDraft.valueCount ? `Delete with ${plural(deleteDraft.valueCount, 'value')}` : `Delete ${deleteDraft.kind === 'product' ? 'product' : 'slab'}`}
                    </AppButton></>}>
                <form ref={deleteFormRef} noValidate onSubmit={onDelete} className="drawer-form">
                    <p>{deleteDraft.kind === 'product'
                        ? `"${deleteDraft.row?.name || ''}", its slabs and their norms will be deleted for every showroom.`
                        : `The ${Number(deleteDraft.row?.min_weight)}-${Number(deleteDraft.row?.max_weight)} ${meta.unit} slab and its norms will be deleted for every showroom.`}</p>
                    {deleteDraft.dependency && (
                        <div role="alert">
                            <p><strong>This cannot be deleted.</strong> {deleteDraft.dependency.message}</p>
                            {deleteDraft.dependency.details && (
                                <p>Linked to {plural(deleteDraft.dependency.details.scopes, 'capacity scope')}, {plural(deleteDraft.dependency.details.mappings, 'vendor mapping')} and {fmtN(deleteDraft.dependency.details.outstanding_pcs)} outstanding ordered pcs.</p>
                            )}
                            <p>{deleteDraft.kind === 'product'
                                ? 'A product used by stock ordering can only be deactivated, so its order history stays attached. Use Deactivate beside the product instead.'
                                : 'A slab used by a reviewed stock scope stays. Use Edit layout to change its range; ordered lines move with the new layout after a preview.'}</p>
                        </div>
                    )}
                    {deleteDraft.valueCount != null && !deleteDraft.dependency && (
                        <p role="alert">This also deletes {plural(deleteDraft.valueCount, 'saved norm value')} across showrooms. Choose Delete with {plural(deleteDraft.valueCount, 'value')} to confirm.</p>
                    )}
                    {deleteDraft.error && <p role="alert">{deleteDraft.error}</p>}
                    <AppTextarea label="Reason for deleting" required rows={3} value={deleteDraft.reason} error={deleteDraft.reasonError}
                        hint="Recorded with your name in the norm change history." disabled={delBusy || Boolean(deleteDraft.dependency)}
                        onChange={value => setDeleteDraft(current => ({ ...current, reason: value, reasonError: '' }))} />
                </form>
            </FormDrawer>

            <FormDrawer open={reasonDraft.open} onClose={closeReasonDrawer}
                title={reasonDraft.kind === 'divisor' ? 'Change stock turn' : reasonDraft.kind === 'mfg' ? 'Save MFG norm changes' : 'Save norm changes'}
                sub="Norms set ordering allowances. Your reason is recorded with your name in the norm change history."
                footer={<><AppButton variant="ghost" onClick={closeReasonDrawer} disabled={reasonBusy}>Cancel</AppButton>
                    <AppButton variant="primary" icon={<IconCheck size={13}/>} onClick={confirmReason} loading={reasonBusy}>
                        {reasonDraft.meta?.increases ? 'Save and send for approval' : 'Save with reason'}
                    </AppButton></>}>
                <form ref={reasonFormRef} noValidate onSubmit={confirmReason} className="drawer-form">
                    <p>{reasonDraft.kind === 'divisor'
                        ? `Stock turn for ${reasonDraft.meta?.productName || 'this product'}: ${reasonDraft.meta?.from ?? 'raw sales'} → ${reasonDraft.meta?.to ?? 'raw sales'}. This applies to every showroom.`
                        : `${plural(reasonDraft.meta?.count ?? 0, `edited ${reasonDraft.kind === 'mfg' ? 'MFG ' : ''}cell`)} for ${reasonDraft.meta?.productName || 'this product'}. Cells whose value did not change are not recorded.`}</p>
                    {reasonDraft.kind === 'values' && increasesNeedApproval && (
                        <p className="stx-alert" role="note">
                            {reasonDraft.meta?.increases
                                ? `${plural(reasonDraft.meta.increases, 'increase')} will be sent to inventory or admin for approval. The saved norm, and the ordering allowance, stay as they are until one of them approves. Lower norms apply now.`
                                : 'Lower norms apply now. Any increase would wait for inventory or admin approval.'}
                        </p>
                    )}
                    {reasonDraft.error && <p role="alert">{reasonDraft.error}</p>}
                    <AppTextarea label="Reason for this change" required rows={3} value={reasonDraft.text} error={reasonDraft.reasonError}
                        hint="3 to 1,000 characters." disabled={reasonBusy}
                        onChange={value => setReasonDraft(current => ({ ...current, text: value, reasonError: '' }))} />
                </form>
            </FormDrawer>

            <FormDrawer open={Boolean(historySlab)} onClose={closeSlabHistory} width={760}
                title="Slab change history"
                sub={historySlab ? `${activeProduct?.name || 'Product'} · ${Number(historySlab.min_weight)}-${Number(historySlab.max_weight)} ${meta.unit}. Newest first. Showroom values outside your access are not shown.` : ''}
                footer={<AppButton variant="ghost" onClick={closeSlabHistory}>Close history</AppButton>}>
                <AppDataTable caption="Slab change history" rows={history.rows} getRowId={row => row.id} columns={historyColumns}
                    loading={history.loading && !history.rows.length} refreshing={history.loading && history.rows.length > 0}
                    error={history.error || undefined} onRetry={() => historySlab && loadSlabHistory(historySlab, history.page)}
                    emptyTitle="No recorded changes" emptyMessage="Changes to this slab and its showroom norms appear here once they are saved with a reason."
                    minRows={15}
                    mobileCard={row => <MobileDataCard title={historyChange(row)} fields={[
                        { label: 'When', value: historyWhen(row.created_at) },
                        { label: 'Showroom', value: historyBranch(row.branch_id) },
                        { label: 'Before → after', value: historyValue(row) },
                        { label: 'Changed by', value: historyActor(row) },
                        { label: 'Reason', value: row.reason || 'No reason recorded' },
                    ]} />}
                    pagination={{ page: history.page, pageCount: history.pages, totalRecords: history.total,
                        onChange: page => historySlab && loadSlabHistory(historySlab, page) }} />
            </FormDrawer>

            {/* ─── Norm increase approvals (owner decision OQ-12) ─── */}
            <FormDrawer open={proposalsOpen} onClose={() => setProposalsOpen(false)} width={900}
                title={canApproveIncreases ? 'Norm increase approvals' : 'Your norm increase proposals'}
                sub={`${meta.label} Product PCS norms. A higher showroom norm sets the ordering allowance only after inventory or admin approve it; a lower norm applies at once. Newest first.`}
                footer={<AppButton variant="ghost" onClick={() => setProposalsOpen(false)}>Close approvals</AppButton>}>
                <div className="drawer-form">
                    <AppDropdown label="Show" value={proposalStatus} options={PROPOSAL_STATUS_OPTIONS} searchable={false} allowClear={false}
                        onChange={(value) => { setProposalStatus(value || 'pending'); setProposalPage(1); }} />
                    {proposalsQ.backgroundError && (
                        <p className="stx-alert is-warn" role="status">The latest refresh failed. Showing the last loaded proposals.</p>
                    )}
                    <AppDataTable caption="Norm increase proposals" rows={proposalsQ.data?.data || []} getRowId={row => row.id}
                        columns={proposalColumns} actions={proposalRowActions}
                        loading={proposalsQ.loading} refreshing={proposalsQ.isFetching && !proposalsQ.loading}
                        error={proposalsQ.error || undefined} onRetry={proposalsQ.refetch} minRows={15}
                        emptyTitle={proposalStatus === 'pending' ? 'Nothing awaiting approval' : 'No proposals to show'}
                        emptyMessage={proposalStatus === 'pending'
                            ? (canApproveIncreases ? 'Showroom norm increases appear here until you approve or reject them.' : 'Norm increases you save wait here until inventory or admin decide.')
                            : 'Choose another status to see earlier proposals.'}
                        mobileCard={row => ({
                            title: `${row.branch_code || `Showroom ${row.branch_id}`} · ${row.product_name || 'Removed product'}`,
                            meta: slabRangeText(row),
                            fields: [
                                { key: 'change', label: 'Saved → proposed', value: `${piecesText(row.before_pcs)} → ${piecesText(row.proposed_pcs)}` },
                                { key: 'by', label: 'Proposed by', value: row.proposed_by?.name || 'Unnamed account' },
                                { key: 'reason', label: 'Reason', value: row.reason || 'No reason recorded' },
                                { key: 'when', label: 'When', value: historyWhen(row.created_at) },
                                { key: 'status', label: 'Status', value: `${PROPOSAL_STATUS_TEXT[row.status] || row.status}${row.resolution?.actor_name ? ` · ${row.resolution.actor_name}` : ''}` },
                            ],
                        })}
                        pagination={{
                            page: proposalsQ.data?.pagination?.page || proposalPage,
                            pageCount: proposalsQ.data?.pagination?.pages || 0,
                            totalRecords: proposalsQ.data?.pagination?.total || 0,
                            onChange: setProposalPage,
                            loading: proposalsQ.isFetching,
                            ariaLabel: 'Norm proposal pagination',
                        }} />
                </div>
            </FormDrawer>
            <ConfirmWithReasonDialog open={Boolean(proposalDialog)} title={proposalDialog?.title} message={proposalDialog?.message}
                confirmLabel={proposalDialog?.confirmLabel} tone={proposalDialog?.tone} busy={proposalBusy}
                reasonLabel="Reason (required)" placeholder="Recorded with your name in the norm change history."
                onCancel={() => { if (!proposalBusy) setProposalAction(null); }} onConfirm={resolveProposal} />

            {/* ─── Deactivate / reactivate product ─── */}
            <FormDrawer open={productState.open} onClose={closeProductState} busy={productState.busy}
                isDirty={Boolean(productState.reason.trim())}
                title={productState.product?.is_active === false ? 'Reactivate product' : 'Deactivate product'}
                sub="Products apply to every showroom. The change is recorded with your name and reason in the norm change history."
                footer={({ requestClose }) => (<>
                    <AppButton variant="ghost" onClick={requestClose} disabled={productState.busy}>Cancel</AppButton>
                    <AppButton variant={productState.product?.is_active === false ? 'primary' : 'danger'} onClick={submitProductState}
                        loading={productState.busy} disabled={Boolean(productState.blocked)}>
                        {productState.product?.is_active === false ? 'Reactivate product' : 'Deactivate product'}
                    </AppButton>
                </>)}>
                <form noValidate onSubmit={submitProductState} className="drawer-form">
                    <p>{productState.product?.is_active === false
                        ? `"${productState.product?.name || ''}" becomes orderable again once its stock scopes are re-reviewed. Its slabs and norms are unchanged.`
                        : `"${productState.product?.name || ''}" stops being orderable in every showroom. Its slabs, norms and history stay, and its reviewed stock scopes are parked for re-review.`}</p>
                    {productState.blocked && (
                        <div role="alert">
                            <p><strong>This product cannot be deactivated yet.</strong> {productState.blocked.message}</p>
                            <p>{fmtN(productState.blocked.pcs)} ordered pcs in {plural(productState.blocked.scopes, 'stock scope')} are still outstanding. They must be received or cancelled first; ordered lines never move to another product.</p>
                        </div>
                    )}
                    {productState.error && <p role="alert">{productState.error}</p>}
                    <AppTextarea label="Reason for this change" required rows={3} value={productState.reason} error={productState.reasonError}
                        hint="3 to 1,000 characters." disabled={productState.busy || Boolean(productState.blocked)}
                        onChange={value => setProductState(current => ({ ...current, reason: value, reasonError: '' }))} />
                </form>
            </FormDrawer>

            {/* ─── Whole slab layout with the commitment remap preview ─── */}
            <FormDrawer open={layout.open} onClose={closeLayout} busy={layout.busy} width={860}
                isDirty={layout.dirty || Boolean(layout.reason.trim())}
                discardTitle="Discard slab layout changes?" discardMessage="Your slab rows, reason and preview have not been saved. Discard them?"
                title={`Edit slab layout · ${activeProduct?.name || 'Product'}`}
                sub={`Every slab of this product in one save. A slab counts pieces from its minimum up to, but not including, its maximum; the highest slab also includes its maximum. Exact-weight slabs are not allowed. Values in ${meta.unitLong}.`}
                footer={({ requestClose }) => (<>
                    <AppButton variant="ghost" onClick={requestClose} disabled={layout.busy}>Cancel</AppButton>
                    {layout.remap ? (
                        <AppButton variant="primary" icon={<IconCheck size={13}/>} onClick={() => submitLayout({ apply: true })} loading={layout.busy}
                            disabled={!layout.remap.can_apply || (layout.remap.requires_acknowledgement && !layout.remap.acknowledge_baseline_loss)}>
                            {`Save layout and move ${plural(layoutMoving.length, 'ordered line')}`}
                        </AppButton>
                    ) : (
                        <AppButton variant="primary" icon={<IconCheck size={13}/>} onClick={() => submitLayout()} loading={layout.busy}>
                            {layout.valueCount ? `Save and delete ${plural(layout.valueCount, 'saved value')}` : 'Save layout'}
                        </AppButton>
                    )}
                </>)}>
                <form ref={layoutFormRef} noValidate onSubmit={(event) => { event.preventDefault(); submitLayout({ apply: Boolean(layout.remap) }); }} className="drawer-form">
                    <div className="norm-slab-editor">
                        {layout.rows.map((row, index) => (
                            <fieldset key={row.key} className="norm-slab-editor__row">
                                <legend>{row.id ? `Slab ${index + 1}` : `New slab ${index + 1}`}</legend>
                                {['min_weight', 'max_weight', 'avg_weight'].map((field, fieldIndex) => (
                                    <AppInput key={field} label={`${['Min', 'Max', 'Avg'][fieldIndex]} (${meta.unit})`} required inputMode="decimal"
                                        value={row[field]} error={layout.rowErrors[index]?.[field]} disabled={layout.busy}
                                        onChange={value => updateLayoutRow(index, field, value)} />
                                ))}
                                <AppButton variant="ghost" onClick={() => removeLayoutRow(index)} disabled={layout.busy || layout.rows.length <= 1}
                                    aria-label={`Remove slab ${index + 1}`}>Remove row</AppButton>
                            </fieldset>
                        ))}
                    </div>
                    <AppButton variant="secondary" onClick={addLayoutRow} disabled={layout.busy}>Add another row</AppButton>
                    <AppTextarea label="Reason for this change" required value={layout.reason} rows={2} error={layout.reasonError}
                        hint="Slabs apply to every showroom. Recorded with your name in the norm change history and with any moved order line."
                        disabled={layout.busy} onChange={value => setLayout(current => ({ ...current, reason: value, reasonError: '' }))} />
                    {layout.valueCount != null && !layout.remap && (
                        <p className="stx-alert is-warn" role="alert">
                            Removing slabs also deletes {plural(layout.valueCount, 'saved norm value')} across showrooms. They stay in the norm change history. Save again to confirm.
                        </p>
                    )}
                    {layout.error && <p className="stx-alert is-bad" role="alert">{layout.error}</p>}
                    {layout.remap && (
                        <section aria-label="Ordered lines that move with this layout" className="stx-alerts">
                            <p className="stx-alert is-warn" role="status">
                                This layout changes slabs that hold {fmtN(layout.remap.outstanding_pcs)} outstanding ordered pcs
                                in {plural((layout.remap.scopes || []).length, 'stock scope')}. {plural(layoutMoving.length, 'ordered line')} move to the slab
                                their weight now falls in; the rest stay. Pieces stay counted as incoming, and every changed scope needs re-review before ordering resumes.
                            </p>
                            {!layout.remap.can_apply && (
                                <p className="stx-alert is-bad" role="alert">
                                    {(layout.remap.blocked_lines || []).length
                                        ? `${plural(layout.remap.blocked_lines.length, 'ordered line')} cannot move, so nothing can be saved yet.`
                                        : `Orders ${(layout.remap.pending_receipt_order_ids || []).join(', ')} have received pieces that are not yet verified. Verify, reconcile or reject them first.`}
                                </p>
                            )}
                            {layout.remap.requires_acknowledgement && (
                                <label className="stx-alert is-warn">
                                    <input type="checkbox" checked={layout.acknowledge} disabled={layout.busy}
                                        onChange={(event) => { const checked = event.target.checked; setLayout(current => ({ ...current, acknowledge: checked })); submitLayout({ acknowledge: checked }); }} />
                                    {' '}Starting stock for {plural(layout.remap.baseline_loss?.commitments ?? 0, 'moved line')} ({fmtN(layout.remap.baseline_loss?.pcs ?? 0)} pcs)
                                    cannot be proven for its new scope. Move them anyway; their receipts will need independent evidence.
                                </label>
                            )}
                            {(layout.remap.blocked_lines || []).length > 0 && (
                                <AppDataTable caption="Ordered lines that cannot move" rows={layoutBlockedPager.pageRows}
                                    getRowId={(line, index) => `${line.commitment_id ?? line.order_line_id ?? index}`} minRows={1}
                                    columns={[
                                        { key: 'line', header: 'Order · line', render: line => `Order ${line.order_id ?? '—'} · line ${line.order_line_id ?? line.line_id ?? '—'}` },
                                        { key: 'showroom', header: 'Showroom', render: line => (line.branch_id == null ? 'Not known' : branchCodeOf(line.branch_id)) },
                                        { key: 'measurement', header: 'Weight', render: line => (line.measurement == null ? 'Unknown' : `${fmtD(line.measurement, 3)} ${meta.unit}`) },
                                        { key: 'why', header: 'Why it cannot move', render: line => REMAP_BLOCK_TEXT[line.code] || line.code },
                                    ]}
                                    mobileCard={line => ({ title: `Order ${line.order_id ?? '—'} · line ${line.order_line_id ?? '—'}`,
                                        fields: [{ key: 'why', label: 'Why it cannot move', value: REMAP_BLOCK_TEXT[line.code] || line.code }] })}
                                    pagination={{ page: layoutBlockedPager.page, pageCount: layoutBlockedPager.pages, totalRecords: layoutBlockedPager.filteredTotal,
                                        onChange: layoutBlockedPager.setPage, ariaLabel: 'Blocked order line pagination' }} />
                            )}
                            <AppDataTable caption="Ordered lines under the new layout" rows={layoutLinePager.pageRows}
                                getRowId={line => line.commitment_id} minRows={1}
                                columns={[
                                    { key: 'order', header: 'Order · line', render: line => `${line.order_no || `Order ${line.order_id}`} · line ${line.order_line_id}` },
                                    { key: 'showroom', header: 'Showroom', render: line => (line.branch_id == null ? 'Not known' : branchCodeOf(line.branch_id)) },
                                    { key: 'pcs', header: 'Outstanding', render: line => `${fmtN(line.remaining_pcs)} pcs` },
                                    { key: 'weight', header: 'Weight', render: line => `${fmtD(line.measurement, 3)} ${meta.unit}` },
                                    { key: 'move', header: 'Slab', render: line => (line.moves
                                        ? `${layoutSlabText(line.from_norm_slab_id)} → ${layoutSlabText(line.to_norm_slab_id, line.to_slab)}`
                                        : `Stays in ${layoutSlabText(line.from_norm_slab_id)}`) },
                                ]}
                                mobileCard={line => ({ title: `${line.order_no || `Order ${line.order_id}`} · line ${line.order_line_id}`,
                                    fields: [
                                        { key: 'pcs', label: 'Outstanding', value: `${fmtN(line.remaining_pcs)} pcs` },
                                        { key: 'move', label: 'Slab', value: line.moves ? `${layoutSlabText(line.from_norm_slab_id)} → ${layoutSlabText(line.to_norm_slab_id, line.to_slab)}` : `Stays in ${layoutSlabText(line.from_norm_slab_id)}` },
                                    ] })}
                                pagination={{ page: layoutLinePager.page, pageCount: layoutLinePager.pages, totalRecords: layoutLinePager.filteredTotal,
                                    onChange: layoutLinePager.setPage, ariaLabel: 'Ordered line pagination' }} />
                        </section>
                    )}
                </form>
            </FormDrawer>

            {/* ─── MFG-Type Add Drawer ─── */}
            <FormDrawer
                open={mfgDrawer.open}
                title={`Add MFG Types for ${activeProduct?.name || ''}`}
                sub="Pick from stock data (MFG_Type column) or type names manually."
                onClose={closeAddMfg}
                footer={
                    <>
                        <AppButton variant="ghost" className="btn btn-ghost" onClick={closeAddMfg}
                                style={{ padding: '11px 22px', fontSize: 12 }}>
                            <IconX size={13}/> Cancel
                        </AppButton>
                        <AppButton variant="primary" onClick={submitMfgAdd}
                                style={{ padding: '11px 22px', fontSize: 12 }}>
                            <IconCheck size={13}/> Add {(mfgForm.selected?.length || 0)
                                + (mfgForm.manual || '').split(/[,\n]/).map((s) => s.trim()).filter(Boolean).length}
                        </AppButton>
                    </>
                }
            >
                <form noValidate onSubmit={submitMfgAdd} className="drawer-form">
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

                    <AppTextarea ref={mfgNameRef} label="MFG Type names" value={mfgForm.manual} rows={3} error={mfgNameError}
                        onChange={value => { setMfgForm(current => ({ ...current, manual: value })); setMfgNameError(''); }}
                        hint="Enter one name per line, or separate names with commas." />
                    <AppTextarea label="Reason for this change" required value={mfgForm.reason || ''} rows={2} error={mfgReasonError}
                        onChange={value => { setMfgForm(current => ({ ...current, reason: value })); setMfgReasonError(''); }}
                        hint="MFG types apply to every product and showroom in this category. Recorded in the norm change history." />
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
