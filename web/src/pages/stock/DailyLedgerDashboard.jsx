/* ───────────────────────────────────────────────────────────────────────
   Daily Stock Movement Ledger — Dashboard
   Route: /stock/daily-ledger (super_admin)

   Anvatrix Surface: FieldGrid filters, Stat totals, RecordList movement
   and showroom rows (warehouses tagged), Pager at 50. Missing figures
   render as words, never 0. Same /stock/daily-ledger API and export.
   ─────────────────────────────────────────────────────────────────────── */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { api } from '../../api/client.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { Surface, PageHeader, Tools } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows, Stat } from '../../anvatrix/Data.jsx';
import { MISSING, formatDate } from '../../anvatrix/format.js';
import { fullN, prettyDate } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { CAT_META, CAT_ORDER } from './ledger/ledgerCats.js';
import { LedgerAnomaliesCard } from './ledger/LedgerAnomaliesCard.jsx';
import { branchMovement, branchMovementTotal, branchMovementTotalText, signedPcs } from './ledger/ledgerFlows.js';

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
const LOAD_FALLBACK = 'Could not load the daily ledger.';

const fmtN  = (v) => fullN(v, 0);
const fmtWt = (v) => fullN(v, 3);
const sumKnown = (...values) => (values.every(known) ? values.reduce((sum, v) => sum + Number(v), 0) : null);

/** Status words beside RecordList meta — token color only for danger/success/warning/info. */
const statusMeta = (label, tone) => {
    if (!label) return null;
    const color = tone === 'danger' ? 'var(--danger)'
        : tone === 'success' ? 'var(--success)'
            : tone === 'warning' ? 'var(--warning)'
                : tone === 'info' ? 'var(--info)'
                    : undefined;
    return <span className="ax-list-meta" style={color ? { color } : undefined}>{label}</span>;
};
const withStatus = (base, status) => (
    <>
        {base}
        {status ? <>{base ? ' · ' : ''}{status}</> : null}
    </>
);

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
        no_data: b.no_data === true,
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

/* ─── Showroom movement by category (LED-01, restored 25-Sep-2026) ───────
   Inside each showroom card: per visible category, what came in and what
   went out, with the unexplained out (the stock-loss signal) in the danger
   tone whenever pieces left that way. A category with no ledger rows reads
   No data; ledgerFlows.js holds the figures. */
const RISK_TITLES = {
    unexp: 'Left stock with no sale, return or transfer. Review as a stock adjustment.',
    unv: 'More verified receipts than arrivals in this category. See Anomalies.',
};
const MovementLine = ({ direction, sum, parts }) => (
    <div className="ax-list-fact-v" data-ledger-direction={direction.toLowerCase()}>
        {`${direction} ${signedPcs(direction === 'Out' && sum !== null ? -sum : sum)}: `}
        {parts.map((part, index) => (
            <span key={part.key}>
                {index ? ' · ' : ''}
                <span
                    data-flow={part.key}
                    style={part.risk ? { color: 'var(--danger)' } : undefined}
                    title={part.risk ? RISK_TITLES[part.key] : undefined}
                >
                    {`${part.label} ${signedPcs(part.pcs)}`}
                </span>
            </span>
        ))}
    </div>
);
const CategoryMovement = ({ code, cells }) => (
    <div
        role="group"
        aria-label={`${code || 'Showroom'} movement by category`}
        style={{ display: 'grid', gap: 'var(--space-3)', paddingBottom: 'var(--space-2)' }}
    >
        {cells.map((cell) => (
            <div key={cell.slug} role="group" aria-label={`${cell.label} movement`} data-ledger-category={cell.slug}>
                <div className="ax-list-fact-k">{cell.label} movement</div>
                {cell.missing ? (
                    <div className="ax-list-fact-v">{MISSING.noData}</div>
                ) : (
                    <>
                        <MovementLine direction="In" sum={cell.inSum} parts={cell.inParts} />
                        <MovementLine direction="Out" sum={cell.outSum} parts={cell.outParts} />
                    </>
                )}
            </div>
        ))}
    </div>
);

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
    const items = shownRows.map((row) => ({
        id: `${row._tag_id}-${row.to_branch_id}-${row.main_category}`,
        title: String(row._tag_id || MISSING.noData),
        meta: row.to_branch_code
            ? `${row.to_branch_code} · ${row.to_branch_name || ''}`.trim()
            : MISSING.noData,
        figure: known(row.net_weight) ? `${fmtWt(row.net_weight)} g` : MISSING.noData,
        facts: [
            { k: 'Category', v: CAT_META[row.main_category]?.label || row.main_category || MISSING.noData },
            { k: 'Receipt', v: row.receipt_reference || MISSING.noData },
            { k: 'Proof snapshot', v: row.proof_snapshot_date ? prettyDate(row.proof_snapshot_date) : MISSING.noData },
        ],
    }));

    if (unavailable) {
        return (
            <Banner
                tone="warning"
                title="Receipt verification unavailable"
                body="Verified inward tags cannot be listed for this ledger."
            />
        );
    }
    if (drillQ.error) {
        return (
            <Banner
                tone="danger"
                title="Could not load receipt tags"
                body={String(drillQ.error.message || drillQ.error)}
                action={<Button label="Retry" variant="ghost" onClick={() => drillQ.refetch()} />}
            />
        );
    }
    if (drillQ.loading && !drillQ.data) {
        return <SkeletonRows count={3} />;
    }
    return (
        <div className="ax-section" id="ledger-verified-drill" role="region" aria-label="Verified inward receipt tags">
            <RecordList items={items} empty="No arrival in this scope has a reflected receipt reconciliation." />
            {rows.length > 0 ? (
                <Pager
                    page={page}
                    pages={pageCount}
                    records={rows.length}
                    recordLabel="Tags"
                    onGo={setPage}
                />
            ) : null}
            {rows.length >= DRILL_LIMIT ? (
                <p className="ax-muted" style={{ marginTop: 'var(--space-2)' }}>Showing the first {fullN(DRILL_LIMIT)} tags.</p>
            ) : null}
        </div>
    );
};

/* ─── Page ────────────────────────────────────────────────────────────── */
export const DailyLedgerDashboard = () => {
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

    /* Sync date back to URL (no history spam). */
    useEffect(() => {
        const sp = new URLSearchParams(searchParams);
        if (sp.get('date') !== date) {
            sp.set('date', date);
            setSearchParams(sp, { replace: true });
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [date]);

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

    const resetFilters = () => {
        setMainCatFilter('all');
        setBranchFilter('all');
    };

    const partText = (v) => (known(v) ? fmtN(v) : MISSING.noData);
    const weightText = (v) => (known(v) ? `${fmtWt(v)} g` : 'weight not reported');

    useEffect(() => {
        if (busy || !data) return;
        const pageCount = Number(data.total) > 0 ? Math.max(1, Number(data.pages) || 1) : 1;
        const validPage = Math.min(Math.max(1, branchPage), pageCount);
        if (validPage !== branchPage) setBranchPage(validPage);
    }, [branchPage, busy, data]);

    const isEmpty = !!data && known(data.branch_total) && Number(data.branch_total) === 0;

    const totals = data?.totals || null;
    const verificationAvailable = data?.receipt_verification?.available === true;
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

    const figureOrMissing = (v, fmt = fmtN) => (known(v) ? fmt(v) : undefined);
    const missingFig = (v) => (known(v) ? undefined : MISSING.noData);
    const MAIN_CATEGORY_SELECT = MAIN_CATEGORY_OPTIONS.map((o) => ({ value: o.value, label: o.label }));
    const branchSelect = branchOptions.map((o) => ({ value: o.value, label: o.label, meta: o.no_data ? 'No data' : (o.closed ? 'Closed' : undefined) }));

    const flowItems = flows.rows.map((f) => ({
        id: f.key,
        title: f.label,
        meta: withStatus(
            f.hint || (f.dir === 'in' ? 'Inflow' : 'Outflow'),
            f.conflict ? statusMeta('Verification mismatch', 'warning') : (f.risk ? statusMeta('Review', 'danger') : null),
        ),
        figure: known(f.pcs) ? `${f.dir === 'out' || f.pcs < 0 ? '−' : '+'}${fmtN(Math.abs(f.pcs))}` : MISSING.noData,
        facts: [
            { k: 'Pieces', v: known(f.pcs) ? fmtN(f.pcs) : MISSING.noData },
            { k: 'Weight', v: known(f.wt) ? `${fmtWt(Math.abs(f.wt))} g` : MISSING.noData },
        ],
    }));

    const branchItems = (data?.branches || []).map((branch) => {
        const warehouse = branch.sells === false;
        if (branch.no_data) {
            return {
                id: String(branch._branch_id),
                title: branch.branch_name || branch.branch_code || `Showroom ${branch._branch_id}`,
                meta: withStatus(
                    branch.branch_code || '',
                    warehouse ? statusMeta('Warehouse', 'neutral') : statusMeta('No data', 'warning'),
                ),
                figure: MISSING.noData,
                facts: [{ k: 'Coverage', v: 'No data for this date' }, { k: 'Type', v: warehouse ? 'Warehouse' : 'Selling showroom' }],
            };
        }
        const reconTone = branch.recon_status === 'FAIL' ? 'danger' : branch.recon_status === 'OK' ? 'success' : 'warning';
        /* LED-01 / LED-02: the showroom's movement per visible category and
           its total (the plain sum of those cells, "partial" when one is
           missing or incomplete). */
        const movement = branchMovement(branch.categories, visibleCategories, { verificationAvailable });
        const movementTotal = branchMovementTotal(movement);
        return {
            id: String(branch._branch_id),
            title: branch.branch_name || branch.branch_code || `Showroom ${branch._branch_id}`,
            meta: withStatus(
                branch.branch_code || '',
                warehouse
                    ? statusMeta('Warehouse', 'neutral')
                    : (branch.recon_status ? statusMeta(String(branch.recon_status), reconTone) : 'NO STATUS'),
            ),
            figure: known(branch.close_pcs) ? fmtN(branch.close_pcs) : MISSING.noData,
            facts: [
                { k: 'Type', v: warehouse ? 'Warehouse' : 'Selling showroom' },
                { k: 'Open', v: known(branch.open_pcs) ? fmtN(branch.open_pcs) : MISSING.noData },
                { k: 'Close', v: known(branch.close_pcs) ? fmtN(branch.close_pcs) : MISSING.noData },
                { k: 'Close weight', v: known(branch.close_net_weight) ? `${fmtWt(branch.close_net_weight)} g` : MISSING.noData },
                { k: movementTotal.label, v: branchMovementTotalText(movementTotal) },
                /* Every visible category gets a cell; one the showroom has no
                   ledger rows for reads No data, never a silent gap or a 0. */
                ...visibleCategories.map((slug) => {
                    const c = (branch.categories || []).find((row) => row.main_category === slug);
                    const meta = CAT_META[slug] || { label: slug, weightLabel: 'g' };
                    if (!c) return { k: meta.label, v: MISSING.noData };
                    const wt = meta.weightKey === 'carat' ? c.close_carat : c.close_net_weight;
                    return {
                        k: meta.label,
                        v: `open ${known(c.open_pcs) ? fmtN(c.open_pcs) : MISSING.noData} → close ${known(c.close_pcs) ? fmtN(c.close_pcs) : MISSING.noData}${known(wt) ? ` · ${fmtWt(wt)} ${meta.weightLabel}` : ''}`,
                    };
                }),
            ],
            detail: <CategoryMovement code={branch.branch_code} cells={movement} />,
        };
    });

    return (
        <Surface className="daily-ledger-page">
            <PageHeader
                title="Daily stock ledger"
                subtitle={`Open / inward / sale / return / transfer / close · ${formatDate(date)}`}
                primary={<Button label={exportBusy ? 'Exporting…' : 'Export XLSX'} variant="secondary" disabled={!data || exportBusy} onClick={handleExport} />}
                secondary={<Button label={busy && !firstLoad ? 'Refreshing…' : 'Refresh'} variant="ghost" disabled={busy} onClick={load} />}
            />

            <Tools
                ariaLabel="Ledger filters"
                search={branchSearch}
                searchLabel="Search showroom"
                searchPlaceholder="Code or name"
                onSearch={setBranchSearch}
                filters={[
                    {
                        type: 'date',
                        key: 'date',
                        label: 'Ledger date',
                        value: date,
                        onChange: (value) => { if (value) setDate(value); },
                    },
                    {
                        type: 'select',
                        key: 'category',
                        label: 'Category',
                        value: mainCatFilter,
                        options: MAIN_CATEGORY_SELECT,
                        onChange: (value) => setMainCatFilter(value || 'all'),
                    },
                    {
                        type: 'select',
                        key: 'showroom',
                        label: 'Showroom',
                        value: String(branchFilter),
                        options: branchSelect,
                        onChange: (value) => setBranchFilter(value ? String(value) : 'all'),
                    },
                ]}
                actions={<Button label="Reset filters" variant="ghost" onClick={resetFilters} />}
            />
            {computedAt ? <p className="ax-muted">Ledger computed {computedAt}</p> : null}
            {pending ? <p className="ax-muted" role="status">Updating the ledger to {selectedScope || 'all showrooms and categories'}.</p> : null}

            {staleError && data ? (
                <Banner tone="warning" title="Refresh failed" body={computedAt ? `Showing data computed at ${computedAt}` : 'Showing the last loaded ledger'} action={<Button label="Retry" variant="ghost" onClick={load} />} />
            ) : null}

            {loadError ? (
                <Banner tone="danger" title="Could not load the daily ledger" body={loadError} action={<Button label="Retry" variant="ghost" onClick={load} />} />
            ) : pipelineMissing ? (
                missingShowroom ? (
                    <EmptyState title={NO_DATA} body={`The ledger for ${prettyDate(date)} was built without ${missingShowroomLabel}, so it has no figures for this date.`} action={<Button label="Reset filters" variant="ghost" onClick={resetFilters} />} />
                ) : filteredMissing ? (
                    <EmptyState title="No ledger rows for this filter" body={`No ledger rows for ${missingScope || 'this filter'} on ${prettyDate(date)}.`} action={<Button label="Reset filters" variant="ghost" onClick={resetFilters} />} />
                ) : (
                    <EmptyState title="No ledger for this date" body={`The ledger for ${prettyDate(date)} appears after the 00:35 IST build. Choose an earlier date.`} />
                )
            ) : isEmpty ? (
                <EmptyState title="No branch data for this date" body="Try another snapshot date — ledger is only available for dates with both opening and closing snapshots." />
            ) : (
                <>
                    {coverageText ? <Banner tone="warning" title="Roster coverage" body={coverageText} /> : null}

                    {firstLoad ? <SkeletonRows count={4} /> : (
                        <div className="ax-field-grid">
                            <Stat label="Opening pcs" value={figureOrMissing(flows.open)} missing={missingFig(flows.open)} caption={`${known(totals?.open_net_weight) ? `${fmtWt(totals.open_net_weight)} g` : 'weight not reported'} at day start`} />
                            <Stat label="Inflows" value={figureOrMissing(flows.inSum, (v) => `+${fmtN(v)}`)} missing={missingFig(flows.inSum)} caption={verificationAvailable ? `verified ${partText(totals?.verified_inward_pcs)} · unverified ${partText(totals?.unverified_arrival_pcs)}` : `arrivals · returns · transfers in`} />
                            <Stat label="Outflows" value={figureOrMissing(flows.outSum, (v) => `−${fmtN(v)}`)} missing={missingFig(flows.outSum)} caption={`sales ${partText(totals?.sale_pcs)} · transfers out ${partText(totals?.transfer_out_pcs)} · unexplained ${partText(totals?.unknown_out_pcs)}`} />
                            {/* LED-03 (restored 25-Sep-2026): the owner's decision tile between
                                Out and Closing — pieces that left with no sale, return or
                                transfer, and their weight. */}
                            <Stat label="Unexplained out" value={figureOrMissing(totals?.unknown_out_pcs)} missing={missingFig(totals?.unknown_out_pcs)} caption={`${weightText(totals?.unknown_out_weight)} · adjustment candidates`} />
                            <Stat label="Closing pcs" value={figureOrMissing(flows.close)} missing={missingFig(flows.close)} caption={`${known(totals?.close_net_weight) ? `${fmtWt(totals.close_net_weight)} g` : 'weight not reported'} · recon ${totals?.recon_status || 'NO STATUS'}`} />
                        </div>
                    )}

                    <section className="ax-section" id="stx-flows">
                        <h2 className="ax-section-title">Day movement</h2>
                        <p className="ax-section-sub">
                            {!data ? `Loading ${prettyDate(date)}` : pending
                                ? `Updating to ${selectedScope || 'all showrooms and categories'}…`
                                : `open ${partText(flows.open)} + in ${partText(flows.inSum)} − out ${partText(flows.outSum)} → close ${partText(flows.close)}`}
                        </p>
                        {firstLoad ? <SkeletonRows count={5} /> : <RecordList items={flowItems} empty="No movement rows" />}
                        <p className="ax-muted">
                            {verificationAvailable
                                ? 'Verified inward counts arrivals whose tag has a reflected receipt reconciliation.'
                                : 'Receipt verification is unavailable for this ledger, so arrivals are not split.'}
                        </p>
                        {verificationAvailable ? (
                            <div className="ax-inline-actions">
                                <Button label={drillOpen ? 'Hide receipt tags' : 'View receipt tags'} variant="ghost" onClick={() => setDrillOpen((open) => !open)} />
                            </div>
                        ) : null}
                        {verificationAvailable && drillOpen ? (
                            <VerifiedInwardDrill date={shownDate} branchFilter={shownBranchId || 'all'} mainCatFilter={shownCategory || 'all'} />
                        ) : null}
                    </section>

                    <section className="ax-section" id="stx-ledger-branches">
                        <h2 className="ax-section-title">Showroom movement</h2>
                        <p className="ax-section-sub">
                            {data
                                ? [
                                    `${known(data.branch_total) ? fmtN(data.branch_total) : MISSING.noData} showrooms`,
                                    data.coverage?.missingShowrooms?.length
                                        ? `${fmtN(data.coverage.missingShowrooms.length)} with no data`
                                        : null,
                                    'warehouses tagged',
                                ].filter(Boolean).join(' · ')
                                : 'Showrooms · open → close per category'}
                        </p>
                        {firstLoad ? <SkeletonRows count={6} /> : (
                            <>
                                <RecordList items={branchItems} empty={`No showrooms match “${data?.__params?.q || shownQuery || branchSearch.trim()}”.`} />
                                {totals && Number(data?.branch_total ?? 0) > 0 ? (
                                    <p className="ax-muted">
                                        TOTAL · {totalLabel}: open {partText(totals.open_pcs)} → close {partText(totals.close_pcs)} pcs · {weightText(totals.close_net_weight)} · recon {totals.recon_status || 'NO STATUS'}
                                        {shownQuery ? ' · search narrows the list, not this total' : ''}
                                    </p>
                                ) : null}
                                <Pager
                                    page={branchPage}
                                    pages={Number(data?.total) > 0 ? Number(data?.pages) || 1 : 0}
                                    records={Number(data?.total) || 0}
                                    recordLabel="Showrooms"
                                    onGo={setBranchPage}
                                />
                            </>
                        )}
                    </section>

                    {data ? (
                        <LedgerAnomaliesCard anomalies={data.anomalies} ledgerDate={shownDate} busy={pending} className={pending ? 'is-updating' : ''} />
                    ) : (
                        <SkeletonRows count={2} />
                    )}
                </>
            )}
        </Surface>
    );

};

export default DailyLedgerDashboard;
