/* ───────────────────────────────────────────────────────────────────────
   Daily Stock Movement Ledger — Dashboard
   Route: /stock/daily-ledger

   IA (owner mandate): decision numbers first (Opening / In / Out /
   Unknown / Closing KpiCards), then the day's movement detail (one
   compact table — the ledger equation made visible), then per-showroom
   expandable rows with the 4-category breakdown + TOTAL footer, then
   the anomalies card. Filters (date / branch / category), export,
   anomaly review actions and the expandable-row pattern are all
   preserved from the previous version — presentation only moved to
   the approved .sov/.stx language (styles/stock-pages.css).
   ─────────────────────────────────────────────────────────────────────── */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { motion } from 'framer-motion';

import { useApiQuery } from '../../hooks/useApiQuery.js';

import { IconDownload, IconRefresh, IconBox, IconTruck, IconTrendUp, IconLayers, IconReports } from '../../components/ui/Icons.jsx';
import {
    AppButton,
    AppDropdown,
    AppFilterBar,
    AppPagination,
    AppSearchBar,
    BrandLoader,
    EntityEmptyState,
    KpiCard,
    SectionCard as Section,
} from '../../components/shared/index.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { fullN } from '../../utils/numberFormat.js';
import { LedgerBranchRow, ReconPill } from './ledger/LedgerBranchRow.jsx';
import { LedgerAnomaliesCard } from './ledger/LedgerAnomaliesCard.jsx';
import '../../styles/stock-pages.css';
import { AppDatePicker } from '../../components/shared/AppDatePicker.jsx';

/* ─── Local helpers ───────────────────────────────────────────────────── */

/* Yesterday in IST, as YYYY-MM-DD. The ledger needs the D+1 snapshot
   to produce trading-day D's closing, so the latest ledger date that
   can possibly exist right now is yesterday. Defaulting to today
   would always render an empty page until midnight. */
const yesterdayIST_YMD = () => {
    /* Build "now" in IST regardless of the user's local TZ by adding
       IST offset (+05:30) to UTC, then trimming back one day. */
    const nowUtcMs = Date.now();
    const istMs    = nowUtcMs + (5 * 60 + 30) * 60_000;
    const ist      = new Date(istMs - 24 * 60 * 60_000);
    return `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, '0')}-${String(ist.getUTCDate()).padStart(2, '0')}`;
};

const fmtN  = (v) => fullN(v, 0);
const fmtWt = (v) => fullN(v, 3);

const MAIN_CATEGORY_OPTIONS = [
    { value: 'all',                label: 'All categories' },
    { value: 'gold-plain',         label: 'Gold Plain' },
    { value: 'diamond-jewellery',  label: 'Diamond' },
    { value: 'pjws',               label: 'PJWS' },
    { value: 'others',             label: 'Others' },
];

/* ─── Page ────────────────────────────────────────────────────────────── */
export const DailyLedgerDashboard = () => {
    usePageHeaderSet({
        label: 'Stock',
        title: 'Daily Stock Ledger',
        tag: 'Per-branch × per-category open / arrival / sale / return / transfer / close reconciliation.',
    });

    /* Date persists in URL so deep links + back-button work. */
    const [searchParams, setSearchParams] = useSearchParams();
    const [date, setDate] = useState(searchParams.get('date') || yesterdayIST_YMD());
    const [branchFilter, setBranchFilter] = useState('all');
    const [mainCatFilter, setMainCatFilter] = useState('all');
    const [branchPage, setBranchPage] = useState(1);
    const [branchSearch, setBranchSearch] = useState('');
    const [branchQuery, setBranchQuery] = useState('');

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

    /* ─── Loader (React Query) ───────────────────────────────────────────
       Key carries date, filters, branch search, and page — every param that shapes the
       response — so each variant caches on its own and a revisit within the
       cache window paints instantly with no loader.

       A 404 means "pipeline not built / no run yet"; we surface that via a
       sentinel ({ __pipelineMissing }) instead of throwing, so the friendly
       cron-timing empty-state shows rather than the generic retry one. Any
       other non-OK status throws → `error`. */
    const ledgerQ = useApiQuery(
        ['stock', 'daily-ledger', { date, branchId: branchFilter, mainCategory: mainCatFilter, page: branchPage, q: branchQuery }],
        async () => {
            const token   = localStorage.getItem('sunaar.token');
            const baseURL = import.meta.env.VITE_API_BASE_URL || '/api';
            const params  = new URLSearchParams({ date, page: branchPage, perPage: PAGINATION_PAGE_SIZE });
            if (branchFilter  !== 'all') params.set('branchId',      branchFilter);
            if (mainCatFilter !== 'all') params.set('mainCategory',  mainCatFilter);
            if (branchQuery) params.set('q', branchQuery);

            const res = await fetch(`${baseURL}/stock/daily-ledger?${params}`, {
                headers: token ? { Authorization: `Bearer ${token}` } : {},
            });
            if (res.status === 404) return { __pipelineMissing: true };
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return res.json();
        },
        { placeholderData: (prev) => prev },
    );
    const pipelineMissing = !!ledgerQ.data?.__pipelineMissing;
    const data  = pipelineMissing ? null : ledgerQ.data;
    const busy  = ledgerQ.isFetching;
    const error = ledgerQ.error || '';
    const load  = () => ledgerQ.refetch();

    useEffect(() => { if (ledgerQ.error) toast.error(ledgerQ.error); }, [ledgerQ.error]);

    /* Export — calls the export endpoint and triggers a browser download. */
    const handleExport = useCallback(async () => {
        try {
            const token   = localStorage.getItem('sunaar.token');
            const baseURL = import.meta.env.VITE_API_BASE_URL || '/api';
            const res = await fetch(
                `${baseURL}/stock/daily-ledger/export.xlsx?date=${date}`,
                { headers: token ? { Authorization: `Bearer ${token}` } : {} },
            );
            if (!res.ok) {
                toast.error(res.status === 404
                    ? 'Export endpoint not yet available.'
                    : `Export failed (HTTP ${res.status}).`);
                return;
            }
            const blob = await res.blob();
            const url  = URL.createObjectURL(blob);
            const a    = document.createElement('a');
            a.href = url;
            a.download = `daily-ledger-${date}.xlsx`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
        } catch (err) {
            toast.error(err?.message || 'Export failed.');
        }
    }, [date]);

    /* ─── Filter options ─────────────────────────────────────────────── */
    const branchOptions = useMemo(() => {
        const fromApi = (data?.branch_options || data?.branches || []).map((b) => ({
            value: String(b._branch_id ?? b.branchId ?? b.id ?? b.code ?? b.name),
            label: b.branch_name || b.name || b.branch_code || b.code || `Branch ${b._branch_id ?? b.branchId}`,
        }));
        return [{ value: 'all', label: 'All branches' }, ...fromApi];
    }, [data]);

    const totals = data?.totals || {};
    const isEmpty = !pipelineMissing && !!data && Number(data.branch_total ?? data.branches?.length ?? 0) === 0;

    /* The ledger equation, derived once for KPIs + movement table. */
    const flows = useMemo(() => {
        const n = (k) => Number(totals?.[k] || 0);
        const w = (k) => (totals?.[k] === undefined || totals?.[k] === null) ? null : Number(totals[k]);
        return {
            rows: [
                { key: 'arr',  label: 'New arrivals',     dir: 'in',  pcs: n('new_arrival_pcs'),     wt: w('new_arrival_weight') },
                { key: 'ret',  label: 'Customer returns', dir: 'in',  pcs: n('customer_return_pcs'), wt: w('customer_return_weight') },
                { key: 'tin',  label: 'Transfers in',     dir: 'in',  pcs: n('transfer_in_pcs'),     wt: w('transfer_in_weight') },
                { key: 'sale', label: 'Sales',            dir: 'out', pcs: n('sale_pcs'),            wt: w('sale_weight') },
                { key: 'tout', label: 'Transfers out',    dir: 'out', pcs: n('transfer_out_pcs'),    wt: w('transfer_out_weight') },
                { key: 'unk',  label: 'Unknown out',      dir: 'out', pcs: n('unknown_out_pcs'),     wt: w('unknown_out_weight'), risk: true },
            ],
            open: n('open_pcs'),
            close: n('close_pcs'),
            inSum: n('new_arrival_pcs') + n('customer_return_pcs') + n('transfer_in_pcs'),
            outSum: n('sale_pcs') + n('transfer_out_pcs') + n('unknown_out_pcs'),
        };
    }, [totals]);

    const maxFlow = Math.max(1, ...flows.rows.map((f) => Math.abs(f.pcs)));

    useEffect(() => {
        if (busy || !data) return;
        const pageCount = Number(data.total) > 0 ? Math.max(1, Number(data.pages) || 1) : 1;
        const validPage = Math.min(Math.max(1, branchPage), pageCount);
        if (validPage !== branchPage) setBranchPage(validPage);
    }, [branchPage, busy, data]);

    return (
        <div className="page stx daily-ledger-page">

            {/* ── Toolbar — date · category chips · branch · refresh · export ── */}
            <AppFilterBar className="daily-ledger-filters" mobileTitle="Ledger filters" applyLabel="Show results"
                activeCount={Number(branchFilter !== 'all') + Number(mainCatFilter !== 'all')}
                actions={<div className="sov-toolbar__end">
                    <AppButton variant="ghost" size="sm" type="button" className={`sov-iconbtn ${busy ? 'is-busy' : ''}`}
                        onClick={() => load(date)} disabled={busy} aria-label="Refresh" title="Refresh"><IconRefresh size={15} /></AppButton>
                    <AppButton variant="ghost" size="sm" type="button" className="sov-iconbtn"
                        onClick={handleExport} disabled={!data} aria-label="Export XLSX" title="Export XLSX"><IconDownload size={15} /></AppButton>
                </div>}>
                <div className="sov-toolbar__dates">
                    <AppDatePicker
                          value={date} max={yesterdayIST_YMD()}
                        onChange={(nextValue) => nextValue && setDate(nextValue)}
                        label="Ledger date"
                    />
                </div>
                <AppDropdown label="Category" value={mainCatFilter} options={MAIN_CATEGORY_OPTIONS}
                    allowClear={false} searchable={false} onChange={setMainCatFilter} />
                <AppDropdown label="Branch" value={branchFilter} options={branchOptions}
                    allowClear={false} onChange={(value) => { if (value) setBranchFilter(value); }} />
            </AppFilterBar>
            {ledgerQ.backgroundError && <div className="stock-notice" role="status">Ledger refresh failed. Showing the last loaded report; use Refresh to retry.</div>}
            {/* House totals below are the sum of the showrooms that produced a
                ledger row. Say which showrooms did not, or the headline reads
                as the whole house when it is not. */}
            {data && !data.coverage && branchFilter === 'all' && (
                <div className="stock-notice" role="status">
                    <strong>Showroom coverage unknown</strong>
                    <span>The showroom register could not be read, so these totals cannot be confirmed complete.</span>
                </div>
            )}
            {data?.coverage && !data.coverage.complete && (
                <div className="stock-notice" role="status">
                    <strong>Showroom coverage {data.coverage.coveredShowrooms} of {data.coverage.eligibleShowrooms}</strong>
                    <span>
                        No ledger row for {data.coverage.missingShowrooms.map((b) => b.code).join(', ')}.
                        {' '}House totals below exclude {data.coverage.missingShowrooms.length === 1 ? 'it' : 'them'} — they are not zero.
                    </span>
                </div>
            )}

            {!data && ledgerQ.loading && !pipelineMissing ? (
                <BrandLoader label="Loading daily ledger…" className="stx-pageloader" />
            ) : pipelineMissing ? (
                <EntityEmptyState
                    title="Pipeline not yet running"
                    hint="The first daily ledger will appear after tonight's 00:35 IST cron run."
                />
            ) : !data ? (
                <EntityEmptyState
                    title="Could not load ledger"
                    hint={error || 'Check your connection, then try again.'}
                    action={(
                        <AppButton
                            variant="secondary"
                            size="sm"
                            icon={<IconRefresh size={13} />}
                            onClick={() => load(date)}
                        >
                            Retry
                        </AppButton>
                    )}
                />
            ) : isEmpty ? (
                <EntityEmptyState
                    title="No branch data for this date"
                    hint="Try another snapshot date — ledger is only available for dates with both opening and closing snapshots."
                />
            ) : (
            <>
            {/* ── KPI row — the ledger equation's decision numbers ── */}
            <div className="sov-kpis">
                <KpiCard
                    accent="blue"
                    icon={<IconBox size={16} />}
                    label="Opening Pcs"
                    value={fmtN(flows.open)}
                    sub={`${fmtWt(totals.open_net_weight)} g at day start`}
                />
                <KpiCard
                    accent="emerald"
                    icon={<IconTrendUp size={16} />}
                    label="Inflows"
                    value={`+${fmtN(flows.inSum)}`}
                    sub={`arr ${fmtN(totals.new_arrival_pcs)} · ret ${fmtN(totals.customer_return_pcs)} · tin ${fmtN(totals.transfer_in_pcs)}`}
                />
                <KpiCard
                    accent="amber"
                    icon={<IconTruck size={16} />}
                    label="Outflows"
                    value={`−${fmtN(flows.outSum)}`}
                    sub={`sale ${fmtN(totals.sale_pcs)} · tout ${fmtN(totals.transfer_out_pcs)} · unk ${fmtN(totals.unknown_out_pcs)}`}
                />
                <KpiCard
                    accent="rose"
                    icon={<IconLayers size={16} />}
                    label="Unknown Out"
                    value={fmtN(totals.unknown_out_pcs)}
                    sub={`${fmtWt(totals.unknown_out_weight)} g unaccounted`}
                />
                <KpiCard
                    accent="indigo"
                    icon={<IconReports size={16} />}
                    label="Closing Pcs"
                    value={fmtN(flows.close)}
                    sub={`${fmtWt(totals.close_net_weight)} g at day end`}
                />
            </div>

            {/* ── Day movement — the equation made visible ── */}
            <Section
                id="stx-flows"
                title="Day Movement"
                sub={`open ${fmtN(flows.open)} + in ${fmtN(flows.inSum)} − out ${fmtN(flows.outSum)} → close ${fmtN(flows.close)}`}
                right={totals.recon_status ? <ReconPill status={totals.recon_status} /> : null}
            >
                <div className="sov-table stx-t--flows" role="table" aria-label="Day movement">
                    <div className="sov-tr sov-tr--head" role="row">
                        <span role="columnheader" aria-label="Direction" />
                        <span role="columnheader">Flow</span>
                        <span role="columnheader" className="hide-sm" aria-label="Share of movement" />
                        <span role="columnheader" className="num">Pieces</span>
                        <span role="columnheader" className="num">Weight</span>
                    </div>
                    {flows.rows.map((f) => (
                        <div key={f.key} className="sov-tr" role="row">
                            <span role="cell">
                                <span
                                    className="stx-bdot"
                                    style={{ background: f.risk ? 'var(--color-danger)' : f.dir === 'in' ? 'var(--color-success)' : 'var(--color-warning)' }}
                                    aria-hidden
                                />
                            </span>
                            <span className="sov-entity" role="cell">
                                <span className="sov-entity__name">{f.label}</span>
                            </span>
                            <span className="hide-sm" role="cell">
                                <span className="sov-sharebar" aria-hidden>
                                    <span
                                        className="sov-sharebar__fill"
                                        style={{
                                            width: `${(Math.abs(f.pcs) / maxFlow) * 100}%`,
                                            background: f.risk ? 'var(--color-danger)' : f.dir === 'in' ? 'var(--color-success)' : 'var(--color-warning)',
                                        }}
                                    />
                                </span>
                            </span>
                            <span
                                className="num strong"
                                role="cell"
                                style={{ color: f.pcs === 0 ? undefined : f.risk ? 'var(--color-danger)' : f.dir === 'in' ? 'var(--color-success)' : 'var(--color-warning)' }}
                            >
                                {f.dir === 'in' ? '+' : '−'}{fmtN(Math.abs(f.pcs))}
                            </span>
                            <span className="num" role="cell">{f.wt == null ? '—' : `${fmtWt(Math.abs(f.wt))} g`}</span>
                        </div>
                    ))}
                </div>
            </Section>

            {/* ── Per-showroom movement rows ── */}
            <Section
                id="stx-ledger-branches"
                title="Showroom Movement"
                sub={`${data?.coverage
                    ? `${fmtN(data.coverage.coveredShowrooms)} of ${fmtN(data.coverage.eligibleShowrooms)} showrooms`
                    : `${fmtN(data?.branch_total ?? data?.branches?.length ?? 0)} showrooms`} · open → close per category`}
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
                >
                    {(data?.branches || []).map((branch) => {
                        const branchKey = String(branch._branch_id);
                        return (
                            <LedgerBranchRow
                                key={branchKey}
                                row={branch}
                                isOpen={!!openBranches[branchKey]}
                                onToggle={() => toggleBranch(branchKey)}
                            />
                        );
                    })}
                    {Number(data?.total) === 0 && (
                        <div className="sov-empty">No showrooms match “{branchSearch.trim()}”.</div>
                    )}
                    {/* TOTAL footer — BLOCKER B2 fix */}
                    {data?.totals && Number(data?.branch_total ?? data?.branches?.length ?? 0) > 0 && (
                        <article className="ledger-row is-total" role="listitem">
                            <div className="ledger-row__head ledger-row__head--total">
                                <span className="ledger-row__code">TOTAL</span>
                                <span className="ledger-row__main">
                                    <strong>All branches</strong>
                                    <span>
                                        Open {fmtN(data.totals.open_pcs)} → Close {fmtN(data.totals.close_pcs)} pcs
                                        {' · '}
                                        {fmtWt(data.totals.close_net_weight)} g
                                    </span>
                                </span>
                                <span className="ledger-row__recon"><ReconPill status={data.totals.recon_status} /></span>
                                <span className="ledger-row__chev" aria-hidden />
                            </div>
                        </article>
                    )}
                </motion.div>
            </Section>

            {/* ── Anomalies card (E4) ── */}
            {data?.anomalies && (
                <LedgerAnomaliesCard anomalies={data.anomalies} ledgerDate={date} />
            )}
            </>
            )}
        </div>
    );
};

export default DailyLedgerDashboard;
