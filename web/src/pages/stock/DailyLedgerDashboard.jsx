/* ───────────────────────────────────────────────────────────────────────
   Daily Stock Movement Ledger — Dashboard
   Route: /stock/daily-ledger (super_admin)

   IA (owner mandate): decision numbers first (Opening / In / Out /
   Unexplained / Closing KpiCards), then the day's movement detail (one
   compact table — the ledger equation made visible), then per-showroom
   expandable rows with the category breakdown + TOTAL footer, then the
   anomalies card.

   States (W5-08): the shared api client (401 → sign-in), a KPI- and
   table-shaped skeleton on first load, one inline error with Retry (no
   toast), "Ledger computed … IST" freshness, and a stale note when a
   background refresh fails. Missing figures render "No data" / "—",
   never 0. Arrivals split into verified inward and unverified arrivals
   when receipt verification is available (RCPT-24); styles live only in
   styles/daily-ledger.css.

   Roster coverage (W5-08 / U096): the response compares the date's build
   with the active roster. A roster showroom open on the date but missing
   from the build gets a "Built for X of Y showrooms · missing: CODES"
   notice above the totals, a "No data for this date" row in Showroom
   Movement (never zeros) and a "no data" entry in the Showroom dropdown,
   which is built from branch_options. A showroom that opens later is not
   expected, so it never raises the notice.
   ─────────────────────────────────────────────────────────────────────── */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { motion } from 'framer-motion';

import { api } from '../../api/client.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import {
    IconBox,
    IconClock,
    IconDownload,
    IconInfo,
    IconLayers,
    IconRefresh,
    IconReports,
    IconTrendUp,
    IconTruck,
} from '../../components/ui/Icons.jsx';
import {
    AppButton,
    AppDataTable,
    AppDatePicker,
    AppDropdown,
    AppFilterBar,
    AppPagination,
    AppSearchBar,
    EntityEmptyState,
    KpiCard,
    MobileDataCard,
    PageContainer,
    SectionCard as Section,
} from '../../components/shared/index.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { fullN, prettyDate } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { CAT_META, CAT_ORDER, LedgerBranchRow, ReconPill, STAGGER_ITEM_VARIANTS } from './ledger/LedgerBranchRow.jsx';
import { LedgerAnomaliesCard } from './ledger/LedgerAnomaliesCard.jsx';
import '../../styles/stock-pages.css';
import '../../styles/daily-ledger.css';

/* ─── Local helpers ───────────────────────────────────────────────────── */

/* A calendar date in IST, as YYYY-MM-DD, shifted by whole days. */
const istYmd = (shiftDays = 0) => {
    /* Build "now" in IST regardless of the user's local TZ by adding
       IST offset (+05:30) to UTC, then shifting whole days. */
    const istMs = Date.now() + (5 * 60 + 30) * 60_000;
    const ist = new Date(istMs + shiftDays * 24 * 60 * 60_000);
    return `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, '0')}-${String(ist.getUTCDate()).padStart(2, '0')}`;
};
/* Yesterday in IST. The ledger needs the D+1 snapshot to produce trading-day
   D's closing, so the latest ledger date that can possibly exist right now is
   yesterday. Defaulting to today would always render an empty page until
   midnight. */
const yesterdayIST_YMD = () => istYmd(-1);
/* Today in IST. OB-13: "past" is strictly before this date, the same
   boundary backend/src/controllers/ledger.controller.js applies when it
   decides whether to offer a closed showroom at all. */
const todayIST_YMD = () => istYmd(0);

/* A figure is known only when the ledger reported a finite number. */
const known = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
const NOT_REPORTED = 'Not reported by the ledger for this date';
const LOAD_FALLBACK = 'Could not load the daily ledger.';

const fmtN  = (v) => fullN(v, 0);
const fmtWt = (v) => fullN(v, 3);
const sumKnown = (...values) => (values.every(known) ? values.reduce((sum, v) => sum + Number(v), 0) : null);

const IST_PARTS = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
});
const istStamp = (at) => {
    if (at === null || at === undefined || at === '') return null;
    const date = new Date(at);
    if (!Number.isFinite(date.getTime())) return null;
    const p = Object.fromEntries(IST_PARTS.formatToParts(date).map(({ type, value }) => [type, value]));
    return `${prettyDate(`${p.year}-${p.month}-${p.day}`)} ${p.hour}:${p.minute} IST`;
};

/* Axios blob download. The shared client carries auth and 401 handling. */
const saveBlob = (blob, filename) => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
};

const MAIN_CATEGORY_OPTIONS = [
    { value: 'all', label: 'All categories' },
    ...CAT_ORDER.map((slug) => ({ value: slug, label: CAT_META[slug].label })),
];

const KPI_DEFS = [
    { key: 'open',  label: 'Opening Pcs',     icon: <IconBox size={16} />,     accent: 'neutral' },
    { key: 'in',    label: 'Inflows',         icon: <IconTrendUp size={16} />, accent: 'neutral' },
    { key: 'out',   label: 'Outflows',        icon: <IconTruck size={16} />,   accent: 'neutral' },
    { key: 'unk',   label: 'Unexplained Out', icon: <IconLayers size={16} />,  accent: 'danger' },
    { key: 'close', label: 'Closing Pcs',     icon: <IconReports size={16} />, accent: 'neutral' },
];

const FLOW_SKELETON_ROWS = 7;
const BRANCH_SKELETON_ROWS = 5;

/* "—" with a screen-reader explanation for a figure the ledger did not report. */
const Unreported = () => (
    <span className="ledger-unreported" title={NOT_REPORTED}>
        —<span className="sr-only"> not reported</span>
    </span>
);

/* ─── Roster coverage (W5-08 / U096) ──────────────────────────────────── */
const NO_DATA = 'No data for this date';
const NO_DATA_REASON = 'The ledger build has no rows for this showroom';

/* Showroom dropdown entry from branch_options; a roster showroom the build
   missed says so in its label.

   OB-13 (owner decision, 20-Sep-2026): a showroom that has been CLOSED keeps
   its historical ledger rows, so for a PAST date the server still offers it,
   carrying closed: true, and it is labelled "Closed showroom" here — the same
   wording as Customer MIS and Capacity Review. The flag is carried on the
   option itself so the page can drop it the moment the reader moves to today
   or later, where nothing current may be filed against a closed showroom. A
   closed showroom never gains ordering scope: that reads the roster
   (is_active = TRUE) on the server and is untouched by this label. */
const CLOSED_SHOWROOM_LABEL = 'Closed showroom';
const branchOptionOf = (b) => {
    const base = b.branch_name ? `${b.branch_code} · ${b.branch_name}` : (b.branch_code || `Showroom ${b._branch_id}`);
    const closed = b.closed === true;
    return {
        value: String(b._branch_id),
        closed,
        label: closed ? `${base} · ${CLOSED_SHOWROOM_LABEL}` : (b.no_data ? `${base} · no data` : base),
    };
};

/* "Built for X of Y showrooms · missing: CODES", or null when the build
   covered every expected showroom (or the response has no coverage). */
const coverageNotice = (coverage) => {
    if (!coverage || coverage.complete !== false) return null;
    const codes = (coverage.missingShowrooms || []).map((m) => m.code || `Showroom ${m.id}`).join(', ');
    return `Built for ${fullN(coverage.coveredShowrooms, 0)} of ${fullN(coverage.eligibleShowrooms, 0)} showrooms · missing: ${codes}`;
};

/* A roster showroom open on the date that the build missed: no figures at
   all, never zeros, and nothing to expand. The visible line is only the key
   phrase, so it fits a 360px phone uncut; the reason stays in the tooltip
   and is read out to screen readers (the coverage notice above also names
   the missing showrooms). */
const NoDataBranchRow = ({ row }) => {
    const code = String(row?.branch_code || '').trim() || '—';
    const name = String(row?.branch_name || code);
    return (
        <motion.article className="ledger-row" variants={STAGGER_ITEM_VARIANTS} role="listitem" data-no-data="true">
            <div className="ledger-row__head ledger-row__head--total">
                <span className="ledger-row__code">{code}</span>
                <span className="ledger-row__main">
                    <strong title={name}>{name}</strong>
                    <span title={NO_DATA_REASON} data-no-data-line>
                        {NO_DATA}<span className="sr-only"> · {NO_DATA_REASON.toLowerCase()}</span>
                    </span>
                </span>
                <span className="ledger-row__recon">
                    <span className="ledger-recon-pill is-unknown" title={NO_DATA}>NO DATA</span>
                </span>
                <span className="ledger-row__chev" aria-hidden />
            </div>
        </motion.article>
    );
};

/* ─── Verified inward drill (RCPT-24) ─────────────────────────────────── */
const DRILL_LIMIT = 500;

const VerifiedInwardDrill = ({ date, branchFilter, mainCatFilter }) => {
    const [page, setPage] = useState(1);
    const params = useMemo(() => {
        const next = { date, eventType: 'verified_inward', limit: DRILL_LIMIT };
        if (branchFilter !== 'all') next.branchId = branchFilter;
        if (mainCatFilter !== 'all') next.mainCategory = mainCatFilter;
        return next;
    }, [date, branchFilter, mainCatFilter]);

    useEffect(() => { setPage(1); }, [params]);

    const drillQ = useApiQuery(
        ['stock', 'daily-ledger', 'events', params],
        async () => {
            try {
                const { data } = await api.get('/stock/daily-ledger/events', { params });
                return data;
            } catch (err) {
                throw new Error(getApiErrorMessage(err, 'Could not load the receipt tags.'));
            }
        },
    );

    const unavailable = drillQ.data?.available === false;
    const rows = unavailable ? [] : (drillQ.data?.rows || []);
    const pageCount = Math.max(1, Math.ceil(rows.length / PAGINATION_PAGE_SIZE));
    const shownRows = rows.slice((page - 1) * PAGINATION_PAGE_SIZE, page * PAGINATION_PAGE_SIZE);

    const columns = [
        { key: 'tag', header: 'Tag', render: (row) => <span className="ledger-drill__tag">{row._tag_id}</span> },
        {
            key: 'showroom',
            header: 'Showroom',
            render: (row) => (row.to_branch_code ? `${row.to_branch_code} · ${row.to_branch_name || ''}`.trim() : '—'),
        },
        { key: 'category', header: 'Category', render: (row) => CAT_META[row.main_category]?.label || row.main_category || '—' },
        { key: 'receipt', header: 'Receipt', render: (row) => row.receipt_reference || '—' },
        {
            key: 'proof',
            header: 'Proof snapshot',
            render: (row) => (row.proof_snapshot_date ? prettyDate(row.proof_snapshot_date) : '—'),
        },
        {
            key: 'weight',
            header: 'Net wt',
            align: 'right',
            render: (row) => (known(row.net_weight) ? `${fmtWt(row.net_weight)} g` : <Unreported />),
        },
    ];

    return (
        <div className="ledger-drill__panel" id="ledger-verified-drill" role="region" aria-label="Verified inward receipt tags">
            {unavailable ? (
                <p className="ledger-drill__caption" role="status">
                    Receipt verification is unavailable, so verified inward tags cannot be listed.
                </p>
            ) : (
                <>
                    <AppDataTable
                        caption="Verified inward receipt tags"
                        columns={columns}
                        rows={shownRows}
                        getRowId={(row) => `${row._tag_id}-${row.to_branch_id}-${row.main_category}`}
                        mobileCard={(row) => (
                            <MobileDataCard
                                title={row._tag_id}
                                fields={columns.slice(1).map((column) => ({ label: column.header, value: column.render(row) }))}
                            />
                        )}
                        density="compact"
                        minRows={3}
                        loading={drillQ.loading}
                        refreshing={Boolean(drillQ.data && drillQ.isFetching)}
                        error={drillQ.error}
                        onRetry={() => drillQ.refetch()}
                        emptyTitle="No verified inward tags"
                        emptyMessage="No arrival in this scope has a reflected receipt reconciliation."
                        pagination={rows.length > 0 ? {
                            page,
                            pageCount,
                            totalRecords: rows.length,
                            onChange: setPage,
                            ariaLabel: 'Verified inward tag pagination',
                        } : undefined}
                    />
                    {rows.length >= DRILL_LIMIT && (
                        <p className="ledger-drill__caption">Showing the first {fullN(DRILL_LIMIT)} tags.</p>
                    )}
                </>
            )}
        </div>
    );
};

/* ─── Page ────────────────────────────────────────────────────────────── */
export const DailyLedgerDashboard = () => {
    usePageHeaderSet({
        label: 'Stock',
        title: 'Daily Stock Ledger',
        tag: 'Per-branch × per-category open / inward / sale / return / transfer / close reconciliation.',
    });

    /* Date persists in URL so deep links + back-button work. */
    const [searchParams, setSearchParams] = useSearchParams();
    const [date, setDate] = useState(searchParams.get('date') || yesterdayIST_YMD());
    const [branchFilter, setBranchFilter] = useState('all');
    const [mainCatFilter, setMainCatFilter] = useState('all');
    const [branchPage, setBranchPage] = useState(1);
    const [branchSearch, setBranchSearch] = useState('');
    const [branchQuery, setBranchQuery] = useState('');
    const [drillOpen, setDrillOpen] = useState(false);
    const [knownBranches, setKnownBranches] = useState([]);

    /* Per-branch expansion state — Map-style object keyed by branch id. */
    const [openBranches, setOpenBranches] = useState({});
    const toggleBranch = useCallback(
        (key) => setOpenBranches((prev) => ({ ...prev, [key]: !prev[key] })),
        [],
    );

    /* Sync date back to URL (no history spam). */
    useEffect(() => {
        const sp = new URLSearchParams(searchParams);
        if (sp.get('date') !== date) {
            sp.set('date', date);
            setSearchParams(sp, { replace: true });
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [date]);

    /* Reset per-branch expansion whenever the date changes — different
       day's row list means old keys are no longer meaningful. */
    useEffect(() => { setOpenBranches({}); }, [date]);

    useEffect(() => {
        const timer = setTimeout(() => {
            setBranchQuery(branchSearch.trim());
            setBranchPage(1);
        }, 300);
        return () => clearTimeout(timer);
    }, [branchSearch]);

    useEffect(() => { setBranchPage(1); }, [date, branchFilter, mainCatFilter]);

    /* ─── Loader (React Query + shared api client) ───────────────────────
       The key carries every param that shapes the response. A 404 means
       "no ledger built for this date"; it resolves to a sentinel so the
       friendly empty state shows instead of the error. Any other failure
       becomes one friendly message (getApiErrorMessage), shown inline.
       A 401 never reaches here: the client interceptor signs the user out.

       Each response is tagged with its request, so the previous filter's
       rows (kept while the next filter loads) are never presented as the
       answer to a filter whose own load failed. Every label that describes
       the figures (TOTAL, category cells, drill scope) is read from that
       same response, never from the filter controls, and the figures dim
       while the selected filter is still loading. */
    const requestParams = useMemo(() => {
        const params = { date, page: branchPage, perPage: PAGINATION_PAGE_SIZE };
        if (branchFilter !== 'all') params.branchId = branchFilter;
        if (mainCatFilter !== 'all') params.mainCategory = mainCatFilter;
        if (branchQuery) params.q = branchQuery;
        return params;
    }, [date, branchPage, branchFilter, mainCatFilter, branchQuery]);
    const requestKey = JSON.stringify(requestParams);

    const ledgerQ = useApiQuery(
        ['stock', 'daily-ledger', requestParams],
        async () => {
            try {
                const { data: body } = await api.get('/stock/daily-ledger', { params: requestParams });
                return { ...body, __requestKey: requestKey, __params: requestParams };
            } catch (err) {
                if (err?.response?.status === 404) {
                    return {
                        __pipelineMissing: true,
                        __requestKey: requestKey,
                        __params: requestParams,
                        __missing: err.response.data || null,
                    };
                }
                throw new Error(getApiErrorMessage(err, LOAD_FALLBACK));
            }
        },
        { placeholderData: (prev) => prev },
    );

    const raw = ledgerQ.data;
    const isCurrent = raw?.__requestKey === requestKey;
    const loadError = ledgerQ.error || (!isCurrent ? ledgerQ.backgroundError : null);
    const staleError = isCurrent ? ledgerQ.backgroundError : null;
    const pipelineMissing = Boolean(isCurrent && raw?.__pipelineMissing);
    const data = raw && !raw.__pipelineMissing && !loadError ? raw : null;
    const busy = ledgerQ.isFetching;
    const firstLoad = !data && !loadError && !pipelineMissing;
    const load = useCallback(() => ledgerQ.refetch(), [ledgerQ]);
    const shownDate = data?.date || date;
    /* The figures on screen answer another scope: a date, showroom or
       category change is still loading. Totals, KPIs and anomalies ignore
       the register page and search, so those alone never mark them stale
       (the showroom list dims on any fetch). */
    const scopeOf = (params) => `${params?.date ?? ''}|${params?.branchId ?? ''}|${params?.mainCategory ?? ''}`;
    const pending = Boolean(data) && scopeOf(data.__params) !== scopeOf(requestParams);

    /* The Showroom dropdown comes from branch_options: every showroom with
       ledger rows for the date plus every roster showroom the build missed
       (no_data), whatever the filters. A built date's filtered 404 carries
       the same list. It is remembered, so a date that is not built keeps
       the last list instead of emptying the control. */
    const responseOptions = data?.branch_options
        || (pipelineMissing ? raw?.__missing?.branch_options : null)
        || null;
    useEffect(() => {
        if (!responseOptions) return;
        setKnownBranches(responseOptions.map(branchOptionOf));
    }, [responseOptions]);

    /* OB-13: the server only offers a closed showroom for a date already past,
       but this list is REMEMBERED across dates, so a closed showroom picked up
       on a past date must not survive a move to today or a future date. The
       filter is applied to the list the reader sees, so the guarantee holds
       whatever is remembered and whether or not the new date's build loaded. */
    const shownDateIsPast = String(date) < todayIST_YMD();
    const branchOptions = useMemo(() => {
        const options = [...knownBranches];
        for (const b of responseOptions || []) {
            const option = branchOptionOf(b);
            if (!options.some((o) => o.value === option.value)) options.push(option);
        }
        return [{ value: 'all', label: 'All showrooms' },
            ...options.filter((option) => shownDateIsPast || !option.closed)];
    }, [knownBranches, responseOptions, shownDateIsPast]);

    /* A selection that the current date no longer offers (a closed showroom
       the reader had picked on a past date, then moved to today) would leave
       the control with a value that has no option and the chip reading
       "Showroom 2". Fall back to All showrooms instead, so the filter chip,
       the dropdown and the figures always agree. */
    useEffect(() => {
        if (branchFilter === 'all') return;
        if (!branchOptions.some((option) => option.value === String(branchFilter))) setBranchFilter('all');
    }, [branchOptions, branchFilter]);

    /* ─── Export — same date / showroom / category as the screen ─────── */
    const exportPending = useRef(false);
    const [exportBusy, setExportBusy] = useState(false);
    const handleExport = useCallback(async () => {
        if (exportPending.current) return;
        exportPending.current = true;
        setExportBusy(true);
        try {
            const params = { date };
            if (branchFilter !== 'all') params.branchId = branchFilter;
            if (mainCatFilter !== 'all') params.mainCategory = mainCatFilter;
            const response = await api.get('/stock/daily-ledger/export.xlsx', { params, responseType: 'blob' });
            const scope = [
                branchFilter !== 'all' ? `branch-${branchFilter}` : '',
                mainCatFilter !== 'all' ? mainCatFilter : '',
            ].filter(Boolean).join('-');
            saveBlob(response.data, `daily-ledger-${date}${scope ? `-${scope}` : ''}.xlsx`);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not export the daily ledger.'));
        } finally {
            exportPending.current = false;
            setExportBusy(false);
        }
    }, [date, branchFilter, mainCatFilter]);

    /* ─── Labels ─────────────────────────────────────────────────────── */
    const branchLabelFor = (id) => (id === null || id === undefined || id === '' || id === 'all'
        ? null
        : (branchOptions.find((o) => o.value === String(id))?.label || `Showroom ${id}`));
    const categoryLabelFor = (slug) => (slug && slug !== 'all' ? (CAT_META[slug]?.label || slug) : null);

    /* What the controls have selected: filter chips, export and loading copy. */
    const selectedBranchLabel = branchLabelFor(branchFilter);
    const selectedCategoryLabel = categoryLabelFor(mainCatFilter);
    const selectedScope = [selectedBranchLabel, selectedCategoryLabel].filter(Boolean).join(' · ');

    /* What the figures on screen answer: read from the response that produced
       them (the backend echo, else the request it was tagged with). While the
       next filter loads, the previous figures keep their own label. */
    const shownFilters = data
        ? (data.filters || {
            branchId: data.__params?.branchId ?? null,
            mainCategory: data.__params?.mainCategory ?? null,
            q: data.__params?.q ?? null,
        })
        : null;
    const shownBranchId = shownFilters?.branchId ? String(shownFilters.branchId) : null;
    const shownCategory = shownFilters?.mainCategory || null;
    const shownQuery = shownFilters?.q || '';
    const shownBranchLabel = branchLabelFor(shownBranchId);
    const shownCategoryLabel = categoryLabelFor(shownCategory);
    const totalLabel = shownBranchLabel || shownCategoryLabel
        ? ['Filtered total', shownBranchLabel, shownCategoryLabel].filter(Boolean).join(' · ')
        : 'All branches';
    const visibleCategories = shownCategory ? [shownCategory] : CAT_ORDER;
    const computedAt = istStamp(data?.computed_at);

    /* A 404 under a showroom or category filter is usually an empty slice
       of a built date, not an unbuilt date. */
    const missingParams = pipelineMissing ? (raw.__params || {}) : {};
    const missingBuilt = pipelineMissing ? raw.__missing?.ledger_built : undefined;
    const filteredMissing = pipelineMissing
        && Boolean(missingParams.branchId || missingParams.mainCategory)
        && missingBuilt !== false;
    const missingScope = [branchLabelFor(missingParams.branchId), categoryLabelFor(missingParams.mainCategory)]
        .filter(Boolean)
        .join(' · ');
    /* The selected showroom is a roster showroom the date's build missed:
       say "No data for this date", not an empty filter. */
    const missingShowroom = filteredMissing && missingParams.branchId
        ? (raw.__missing?.coverage?.missingShowrooms || []).find((m) => String(m.id) === String(missingParams.branchId)) || null
        : null;
    const missingShowroomLabel = missingShowroom
        ? (missingShowroom.name ? `${missingShowroom.code} · ${missingShowroom.name}` : (missingShowroom.code || `Showroom ${missingShowroom.id}`))
        : null;

    /* Notice above the totals when the build missed expected showrooms. */
    const coverageText = coverageNotice(data?.coverage);

    const activeFilters = [
        selectedCategoryLabel && {
            key: 'category',
            label: `Category: ${selectedCategoryLabel}`,
            onRemove: () => setMainCatFilter('all'),
        },
        selectedBranchLabel && {
            key: 'branch',
            label: `Showroom: ${selectedBranchLabel}`,
            onRemove: () => setBranchFilter('all'),
        },
    ].filter(Boolean);
    const resetFilters = () => {
        setMainCatFilter('all');
        setBranchFilter('all');
    };

    /* ─── The ledger equation, derived once for KPIs + movement table ─ */
    const totals = data?.totals || null;
    const verificationAvailable = data?.receipt_verification?.available === true;
    /* Any cell with more verified receipts than arrivals. A grand total can
       hide a negative cell behind positive ones, so read the anomaly count. */
    const conflictCount = data?.anomalies?.arrival_verification_conflicts;
    const hasConflicts = known(conflictCount) && Number(conflictCount) > 0;
    const flows = useMemo(() => {
        const t = totals || {};
        const value = (k) => (known(t[k]) ? Number(t[k]) : null);
        const arrivals = verificationAvailable
            ? [
                {
                    key: 'vin', label: 'Verified inward', dir: 'in',
                    pcs: value('verified_inward_pcs'), wt: value('verified_inward_weight'),
                    hint: 'Arrivals whose tag has a reflected receipt reconciliation',
                },
                {
                    key: 'uarr', label: 'Unverified arrivals', dir: 'in',
                    pcs: value('unverified_arrival_pcs'), wt: value('unverified_arrival_weight'),
                    conflict: hasConflicts,
                    hint: hasConflicts
                        ? 'Arrivals with no reflected receipt reconciliation. Some showroom-category cells report more verified receipts than arrivals; see Anomalies.'
                        : 'Arrivals with no reflected receipt reconciliation',
                },
            ]
            : [{
                key: 'arr', label: 'New arrivals', dir: 'in',
                pcs: value('new_arrival_pcs'), wt: value('new_arrival_weight'),
                hint: 'Receipt verification is unavailable, so arrivals are not split',
            }];
        return {
            rows: [
                ...arrivals,
                { key: 'ret',  label: 'Customer returns', dir: 'in',  pcs: value('customer_return_pcs'), wt: value('customer_return_weight') },
                { key: 'tin',  label: 'Transfers in',     dir: 'in',  pcs: value('transfer_in_pcs'),     wt: value('transfer_in_weight') },
                { key: 'sale', label: 'Sales',            dir: 'out', pcs: value('sale_pcs'),            wt: value('sale_weight') },
                { key: 'tout', label: 'Transfers out',    dir: 'out', pcs: value('transfer_out_pcs'),    wt: value('transfer_out_weight') },
                {
                    key: 'unk', label: 'Unexplained out (adjustment candidate)', dir: 'out', risk: true,
                    pcs: value('unknown_out_pcs'), wt: value('unknown_out_weight'),
                    hint: 'Left stock with no sale, return or transfer. Review as a stock adjustment.',
                },
            ],
            open: value('open_pcs'),
            close: value('close_pcs'),
            inSum: sumKnown(t.new_arrival_pcs, t.customer_return_pcs, t.transfer_in_pcs),
            outSum: sumKnown(t.sale_pcs, t.transfer_out_pcs, t.unknown_out_pcs),
        };
    }, [totals, verificationAvailable, hasConflicts]);

    const maxFlow = Math.max(1, ...flows.rows.filter((f) => known(f.pcs)).map((f) => Math.abs(f.pcs)));
    const kpiValue = (v, prefix = '') => (known(v) ? `${prefix}${fmtN(v)}` : null);
    const kpiTitle = (v) => (known(v) ? undefined : NOT_REPORTED);
    const partText = (v) => (known(v) ? fmtN(v) : '—');
    const weightText = (v) => (known(v) ? `${fmtWt(v)} g` : 'weight not reported');

    useEffect(() => {
        if (busy || !data) return;
        const pageCount = Number(data.total) > 0 ? Math.max(1, Number(data.pages) || 1) : 1;
        const validPage = Math.min(Math.max(1, branchPage), pageCount);
        if (validPage !== branchPage) setBranchPage(validPage);
    }, [branchPage, busy, data]);

    const isEmpty = !!data && known(data.branch_total) && Number(data.branch_total) === 0;

    const kpiCards = firstLoad
        ? KPI_DEFS.map((k) => <KpiCard key={k.key} loading accent={k.accent} icon={k.icon} label={k.label} />)
        : [
            <KpiCard
                key="open" accent="neutral" icon={<IconBox size={16} />} label="Opening Pcs"
                value={kpiValue(flows.open)} title={kpiTitle(flows.open)}
                sub={`${weightText(totals?.open_net_weight)} at day start`}
            />,
            <KpiCard
                key="in" accent="neutral" icon={<IconTrendUp size={16} />} label="Inflows"
                value={kpiValue(flows.inSum, '+')} title={kpiTitle(flows.inSum)}
                sub={verificationAvailable
                    ? `verified ${partText(totals?.verified_inward_pcs)} · unverified ${partText(totals?.unverified_arrival_pcs)} · ret ${partText(totals?.customer_return_pcs)} · tin ${partText(totals?.transfer_in_pcs)}`
                    : `arr ${partText(totals?.new_arrival_pcs)} · ret ${partText(totals?.customer_return_pcs)} · tin ${partText(totals?.transfer_in_pcs)}`}
            />,
            <KpiCard
                key="out" accent="neutral" icon={<IconTruck size={16} />} label="Outflows"
                value={kpiValue(flows.outSum, '−')} title={kpiTitle(flows.outSum)}
                sub={`sale ${partText(totals?.sale_pcs)} · tout ${partText(totals?.transfer_out_pcs)} · unexp ${partText(totals?.unknown_out_pcs)}`}
            />,
            <KpiCard
                key="unk" accent="danger" icon={<IconLayers size={16} />} label="Unexplained Out"
                value={kpiValue(totals?.unknown_out_pcs)} title={kpiTitle(totals?.unknown_out_pcs)}
                sub={`${weightText(totals?.unknown_out_weight)} · adjustment candidates`}
            />,
            <KpiCard
                key="close" accent="neutral" icon={<IconReports size={16} />} label="Closing Pcs"
                value={kpiValue(flows.close)} title={kpiTitle(flows.close)}
                sub={`${weightText(totals?.close_net_weight)} at day end`}
            />,
        ];

    const flowSkeleton = (
        <div className="sov-table stx-t--flows ledger-flows" aria-hidden>
            <div className="sov-tr sov-tr--head">
                <span />
                <span>Flow</span>
                <span className="hide-sm" />
                <span className="num">Pieces</span>
                <span className="num">Weight</span>
            </div>
            {Array.from({ length: FLOW_SKELETON_ROWS }, (_, index) => (
                <div key={index} className="sov-tr ledger-flow is-skeleton">
                    <span><span className="ledger-flow__dot" /></span>
                    <span><span className="ledger-sk" /></span>
                    <span className="hide-sm"><span className="ledger-sk ledger-sk--short" /></span>
                    <span><span className="ledger-sk" /></span>
                    <span><span className="ledger-sk" /></span>
                </div>
            ))}
            <div className="ledger-drill"><span className="ledger-sk ledger-sk--short" /></div>
        </div>
    );

    const branchSkeleton = (
        <div className="ledger-rows" aria-hidden>
            {Array.from({ length: BRANCH_SKELETON_ROWS }, (_, index) => (
                <div key={index} className="ledger-row is-skeleton">
                    <div className="ledger-row__head ledger-row__head--total">
                        <span className="ledger-row__code"><span className="ledger-sk" /></span>
                        <span className="ledger-row__main">
                            <span className="ledger-sk" />
                            <span className="ledger-sk ledger-sk--short" />
                        </span>
                        <span className="ledger-row__recon"><span className="ledger-sk" /></span>
                        <span className="ledger-row__chev" />
                    </div>
                </div>
            ))}
        </div>
    );

    return (
        <PageContainer as="div" className="page stx daily-ledger-page">

            {/* ── Filters — date · category · showroom; drawer on phones ── */}
            <AppFilterBar
                className="ledger-toolbar"
                mobileTitle="Ledger filters"
                activeFilters={activeFilters}
                activeCount={activeFilters.length}
                onReset={resetFilters}
                actions={(
                    <>
                        {computedAt && (
                            <span className="ledger-toolbar__freshness" title="When the ledger build computed this date">
                                <IconClock size={12} aria-hidden />
                                Ledger computed {computedAt}
                            </span>
                        )}
                        <AppButton
                            variant="secondary"
                            size="sm"
                            className="ledger-toolbar__icon"
                            icon={<IconRefresh size={15} />}
                            onClick={load}
                            loading={busy && !firstLoad}
                            disabled={busy}
                            aria-label="Refresh ledger"
                            title="Refresh ledger"
                        />
                        <AppButton
                            variant="secondary"
                            size="sm"
                            icon={<IconDownload size={15} />}
                            onClick={handleExport}
                            loading={exportBusy}
                            disabled={!data || exportBusy}
                            title="Exports the selected date, showroom and category"
                        >
                            Export XLSX
                        </AppButton>
                    </>
                )}
            >
                <AppDatePicker
                    label="Ledger date"
                    value={date}
                    max={yesterdayIST_YMD()}
                    onChange={(value) => value && setDate(value)}
                />
                <AppDropdown
                    label="Category"
                    value={mainCatFilter}
                    onChange={(value) => setMainCatFilter(value || 'all')}
                    options={MAIN_CATEGORY_OPTIONS}
                    searchable={false}
                    allowClear={false}
                />
                <AppDropdown
                    label="Showroom"
                    value={branchFilter}
                    onChange={(value) => setBranchFilter(value ? String(value) : 'all')}
                    options={branchOptions}
                    allowClear={false}
                    searchPlaceholder="Search showroom…"
                />
            </AppFilterBar>

            <span className="sr-only" role="status" aria-live="polite">
                {pending ? `Updating the ledger to ${selectedScope || 'all showrooms and categories'}.` : ''}
            </span>

            {staleError && data && (
                <div className="sov-card__stale ledger-stale" role="status">
                    <span>
                        {computedAt
                            ? `Refresh failed · showing data computed at ${computedAt}`
                            : 'Refresh failed · showing the last loaded ledger'}
                    </span>
                    <AppButton variant="ghost" size="sm" icon={<IconRefresh size={13} />} onClick={load} loading={busy}>
                        Retry
                    </AppButton>
                </div>
            )}

            {loadError ? (
                <div className="sov-card__state sov-card__state--error ledger-load-error" role="alert">
                    <span className="sov-card__state-icon" aria-hidden><IconInfo size={16} /></span>
                    <div className="sov-card__state-copy">
                        <strong>Could not load the daily ledger</strong>
                        <span>{loadError}</span>
                    </div>
                    <AppButton variant="secondary" size="sm" icon={<IconRefresh size={13} />} onClick={load} loading={busy}>
                        Retry
                    </AppButton>
                </div>
            ) : pipelineMissing ? (
                missingShowroom ? (
                    <EntityEmptyState
                        title={NO_DATA}
                        hint={`The ledger for ${prettyDate(date)} was built without ${missingShowroomLabel}, so it has no figures for this date. Choose another showroom or date.`}
                        action={(
                            <AppButton variant="secondary" size="sm" onClick={resetFilters}>
                                Reset filters
                            </AppButton>
                        )}
                    />
                ) : filteredMissing ? (
                    <EntityEmptyState
                        title="No ledger rows for this filter"
                        hint={`No ledger rows for ${missingScope || 'this filter'} on ${prettyDate(date)}. ${missingBuilt === true
                            ? 'The ledger for this date is built, so choose another showroom or category.'
                            : 'The ledger for this date may also not be built yet.'}`}
                        action={(
                            <AppButton variant="secondary" size="sm" onClick={resetFilters}>
                                Reset filters
                            </AppButton>
                        )}
                    />
                ) : (
                    <EntityEmptyState
                        title="No ledger for this date"
                        hint={`The ledger for ${prettyDate(date)} appears after the 00:35 IST build. Choose an earlier date.`}
                    />
                )
            ) : isEmpty ? (
                <EntityEmptyState
                    title="No branch data for this date"
                    hint="Try another snapshot date — ledger is only available for dates with both opening and closing snapshots."
                />
            ) : (
            <>
            {/* ── Roster coverage — the build missed expected showrooms ── */}
            {coverageText && (
                <div className="stx-alert is-warn ledger-coverage" role="status" data-coverage-notice="true">
                    {coverageText}
                </div>
            )}

            {/* ── KPI row — the ledger equation's decision numbers ── */}
            <div className={`kpi-strip ledger-kpis${pending ? ' is-updating' : ''}`} aria-busy={pending || undefined}>
                {kpiCards}
            </div>

            {/* ── Day movement — the equation made visible ── */}
            <Section
                id="stx-flows"
                title="Day Movement"
                loading={firstLoad}
                skeleton={flowSkeleton}
                sub={!data
                    ? `Loading ${prettyDate(date)}`
                    : pending
                        ? `Updating to ${selectedScope || 'all showrooms and categories'}…`
                        : `open ${partText(flows.open)} + in ${partText(flows.inSum)} − out ${partText(flows.outSum)} → close ${partText(flows.close)}`}
                right={totals ? <ReconPill status={totals.recon_status} /> : null}
            >
                <div
                    className={`sov-table stx-t--flows ledger-flows${pending ? ' is-updating' : ''}`}
                    role="table"
                    aria-label="Day movement"
                    aria-busy={pending || undefined}
                >
                    <div className="sov-tr sov-tr--head" role="row">
                        <span role="columnheader" aria-label="Direction" />
                        <span role="columnheader">Flow</span>
                        <span role="columnheader" className="hide-sm" aria-label="Share of movement" />
                        <span role="columnheader" className="num">Pieces</span>
                        <span role="columnheader" className="num">Weight</span>
                    </div>
                    {flows.rows.map((f) => {
                        const tone = f.risk || f.conflict ? 'risk' : f.dir;
                        const negative = known(f.pcs) && f.pcs < 0;
                        const sign = f.dir === 'out' || negative ? '−' : '+';
                        return (
                            <div key={f.key} className={`sov-tr ledger-flow ledger-flow--${tone}`} role="row" data-flow={f.key}>
                                <span role="cell">
                                    <span className="ledger-flow__dot" aria-hidden />
                                </span>
                                <span className="sov-entity ledger-flow__label" role="cell">
                                    <span className="sov-entity__name" title={f.hint}>{f.label}</span>
                                    {f.conflict && <span className="ledger-flow__flag">Verification mismatch</span>}
                                </span>
                                <span className="hide-sm" role="cell">
                                    <span className="sov-sharebar ledger-flow__bar" aria-hidden>
                                        <span
                                            className="sov-sharebar__fill ledger-flow__fill"
                                            style={{ width: `${known(f.pcs) ? (Math.abs(f.pcs) / maxFlow) * 100 : 0}%` }}
                                        />
                                    </span>
                                </span>
                                <span
                                    className={`num strong ledger-flow__value${known(f.pcs) && f.pcs === 0 ? ' is-zero' : ''}`}
                                    role="cell"
                                >
                                    {known(f.pcs) ? `${f.pcs === 0 ? '' : sign}${fmtN(Math.abs(f.pcs))}` : <Unreported />}
                                </span>
                                <span className="num" role="cell">
                                    {known(f.wt) ? `${fmtWt(Math.abs(f.wt))} g` : <Unreported />}
                                </span>
                            </div>
                        );
                    })}
                </div>
                <div className="ledger-drill">
                    <span className="ledger-drill__caption">
                        {verificationAvailable
                            ? 'Verified inward counts arrivals whose tag has a reflected receipt reconciliation.'
                            : 'Receipt verification is unavailable for this ledger, so arrivals are not split.'}
                    </span>
                    {verificationAvailable && (
                        <AppButton
                            variant="secondary"
                            size="sm"
                            onClick={() => setDrillOpen((open) => !open)}
                            aria-expanded={drillOpen}
                            aria-controls="ledger-verified-drill"
                        >
                            {drillOpen ? 'Hide receipt tags' : 'View receipt tags'}
                        </AppButton>
                    )}
                </div>
                {verificationAvailable && drillOpen && (
                    <VerifiedInwardDrill
                        date={shownDate}
                        branchFilter={shownBranchId || 'all'}
                        mainCatFilter={shownCategory || 'all'}
                    />
                )}
            </Section>

            {/* ── Per-showroom movement rows ── */}
            <Section
                id="stx-ledger-branches"
                title="Showroom Movement"
                loading={firstLoad}
                skeleton={branchSkeleton}
                sub={data
                    ? `${known(data.branch_total) ? fmtN(data.branch_total) : '—'} showrooms${data.coverage?.missingShowrooms?.length
                        ? ` · ${fmtN(data.coverage.missingShowrooms.length)} with no data`
                        : ''} · open → close per category`
                    : 'Showrooms · open → close per category'}
                right={
                    <div className="stx-tools">
                        <AppSearchBar value={branchSearch} onChange={setBranchSearch} placeholder="Search showroom…" ariaLabel="Search showroom" />
                    </div>
                }
                footer={(
                    <AppPagination
                        page={branchPage}
                        pageCount={Number(data?.total) > 0 ? Number(data?.pages) || 1 : 0}
                        totalRecords={Number(data?.total) || 0}
                        onChange={setBranchPage}
                        loading={busy}
                        ariaControls="stx-ledger-branch-list"
                        ariaLabel="Daily ledger showroom pagination"
                    />
                )}
            >
                <motion.div
                    id="stx-ledger-branch-list"
                    role="list"
                    initial="hidden"
                    animate="show"
                    variants={{ show: { transition: { staggerChildren: 0.04 } } }}
                    className={`ledger-rows ${busy ? 'is-busy' : ''}`}
                    aria-busy={busy || undefined}
                >
                    {(data?.branches || []).map((branch) => {
                        const branchKey = String(branch._branch_id);
                        if (branch.no_data) return <NoDataBranchRow key={branchKey} row={branch} />;
                        return (
                            <LedgerBranchRow
                                key={branchKey}
                                row={branch}
                                isOpen={!!openBranches[branchKey]}
                                onToggle={() => toggleBranch(branchKey)}
                                categories={visibleCategories}
                                verificationAvailable={verificationAvailable}
                            />
                        );
                    })}
                    {Number(data?.total) === 0 && (
                        <div className="sov-empty ledger-rows__empty" role="status">
                            No showrooms match “{data?.__params?.q || shownQuery || branchSearch.trim()}”.
                        </div>
                    )}
                    {/* TOTAL footer — scoped by the date, showroom and category filters. */}
                    {totals && Number(data?.branch_total ?? 0) > 0 && (
                        <article className="ledger-row is-total" role="listitem">
                            <div className="ledger-row__head ledger-row__head--total">
                                <span className="ledger-row__code">TOTAL</span>
                                <span className="ledger-row__main">
                                    <strong className="ledger-total__label">{totalLabel}</strong>
                                    <span>
                                        Open {partText(totals.open_pcs)} → Close {partText(totals.close_pcs)} pcs
                                        {' · '}
                                        {weightText(totals.close_net_weight)}
                                        {shownQuery ? ' · search narrows the list, not this total' : ''}
                                    </span>
                                </span>
                                <span className="ledger-row__recon"><ReconPill status={totals.recon_status} /></span>
                                <span className="ledger-row__chev" aria-hidden />
                            </div>
                        </article>
                    )}
                </motion.div>
            </Section>

            {/* ── Anomalies card (E4) ── */}
            {data ? (
                <LedgerAnomaliesCard
                    anomalies={data.anomalies}
                    ledgerDate={shownDate}
                    busy={pending}
                    className={pending ? 'is-updating' : ''}
                />
            ) : (
                <div className="ledger-anomalies-card is-skeleton" aria-hidden>
                    <div className="ledger-anomalies-card__head">
                        <span className="ledger-anomalies-card__icon" />
                        <span className="ledger-sk" />
                    </div>
                </div>
            )}
            </>
            )}
        </PageContainer>
    );
};

export default DailyLedgerDashboard;
