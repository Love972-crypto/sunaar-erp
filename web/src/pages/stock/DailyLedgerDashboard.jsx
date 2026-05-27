/* ───────────────────────────────────────────────────────────────────────
   Daily Stock Movement Ledger — Dashboard
   Route: /stock/daily-ledger

   Phase 2 shell (E1 + E2):
     - Page chrome (PageContainer + page header via PageHeaderContext)
     - Filter toolbar (snapshot date, branch, main_category, export button)
     - KPI strip (7 tiles, mirrors StockDashboard `stock-overview-kpi-grid`)
     - AsyncContentRegion placeholder where E3 will plug in expandable
       LedgerBranchRow + LedgerCategoryGrid components
     - Anomalies card placeholder where E4 will plug in the inline card

   This file deliberately does NOT contain expandable-row rendering or
   anomaly-card markup yet — those are owned by E3 and E4 respectively.
   It DOES set up `openBranches` state per U7 (Map-style) so E3 can
   read+toggle it without further plumbing.

   Per locked plan: NO AppDataTable. The expansion pattern mirrors
   SalesShowroomCadenceRow (sales/SalesDashboard.jsx:1188).
   ─────────────────────────────────────────────────────────────────────── */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { motion } from 'framer-motion';

import { DateDisplayField } from '../../components/ui/DateDisplayField.jsx';
import { AsyncContentRegion } from '../../components/ui/AsyncContentRegion.jsx';
import { IconDownload, IconRotate } from '../../components/ui/Icons.jsx';
import {
    AppButton,
    EntityEmptyState,
    EntityFilterPopover,
    PageContainer,
} from '../../components/shared/index.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { fullN } from '../../utils/numberFormat.js';
import { LedgerBranchRow, ReconPill } from './ledger/LedgerBranchRow.jsx';
import { LedgerAnomaliesCard } from './ledger/LedgerAnomaliesCard.jsx';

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

/* Inline SVG icons — kept local so this page doesn't pull a fresh icon
   import per metric. Matches the `MetricSvg` pattern from StockDashboard. */
const MetricSvg = ({ children, size = 15 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24"
         fill="none" stroke="currentColor" strokeWidth="1.7"
         strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        {children}
    </svg>
);

const IconStockTags = (props) => (
    <MetricSvg {...props}>
        <path d="M4 5h10l6 6v8H4z" />
        <path d="M14 5v6h6" />
        <path d="M8 15h8" />
        <path d="M8 18h5" />
    </MetricSvg>
);

const IconArrowDown = (props) => (
    <MetricSvg {...props}>
        <path d="M12 5v14" />
        <path d="M6 13l6 6 6-6" />
    </MetricSvg>
);

const IconArrowUp = (props) => (
    <MetricSvg {...props}>
        <path d="M12 19V5" />
        <path d="M6 11l6-6 6 6" />
    </MetricSvg>
);

const IconSwap = (props) => (
    <MetricSvg {...props}>
        <path d="M7 16h13" />
        <path d="M16 12l4 4-4 4" />
        <path d="M17 8H4" />
        <path d="M8 12L4 8l4-4" />
    </MetricSvg>
);

const IconAlert = (props) => (
    <MetricSvg {...props}>
        <path d="M12 4l9 16H3z" />
        <path d="M12 9v5" />
        <path d="M12 17h.01" />
    </MetricSvg>
);

/* StockMetricCard — copied verbatim from StockDashboard so the KPI tiles
   inherit the exact same glass-card visual treatment. Kept inline rather
   than extracted to a shared component, since the rulebook §6.3 says
   "no new shared components". */
const StockMetricCard = ({ label, value, suffix, hint, icon, tone }) => (
    <article className="stock-overview-kpi" data-tone={tone}>
        <span className="stock-overview-kpi__copy">
            <strong>
                {value}
                {suffix && <em>{suffix}</em>}
            </strong>
            <span className="stock-overview-kpi__label">{label}</span>
            {hint && <span className="stock-overview-kpi__hint">{hint}</span>}
        </span>
        <span className="stock-overview-kpi__icon" aria-hidden>{icon}</span>
    </article>
);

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

    /* Per-branch expansion state — Map-style object keyed by branch code
       or branch id. E3 will read+toggle this when rendering branch rows. */
    const [openBranches, setOpenBranches] = useState({});
    const toggleBranch = useCallback(
        (key) => setOpenBranches((prev) => ({ ...prev, [key]: !prev[key] })),
        [],
    );

    const [data, setData]       = useState(null);
    const [busy, setBusy]       = useState(false);
    const [error, setError]     = useState('');
    /* `pipelineMissing` separates the "endpoint not built yet" 404 case
       from a generic load failure — when true we render the friendlier
       "first ledger appears after 00:35 IST cron" message instead of
       the standard retry empty-state. */
    const [pipelineMissing, setPipelineMissing] = useState(false);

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

    /* ─── Loader ─────────────────────────────────────────────────────── */
    const load = useCallback(async (forDate) => {
        setBusy(true);
        setError('');
        setPipelineMissing(false);
        try {
            const token   = localStorage.getItem('sunaar.token');
            const baseURL = import.meta.env.VITE_API_BASE_URL || '/api';
            const params  = new URLSearchParams({ date: forDate });
            if (branchFilter  !== 'all') params.set('branchId',      branchFilter);
            if (mainCatFilter !== 'all') params.set('mainCategory',  mainCatFilter);

            const res = await fetch(`${baseURL}/stock/daily-ledger?${params}`, {
                headers: token ? { Authorization: `Bearer ${token}` } : {},
            });

            if (res.status === 404) {
                setData(null);
                setPipelineMissing(true);
                return;
            }
            if (!res.ok) {
                throw new Error(`HTTP ${res.status}`);
            }
            const json = await res.json();
            setData(json);
        } catch (err) {
            const message = err?.message || 'Could not load ledger.';
            setError(message);
            toast.error(message);
        } finally {
            setBusy(false);
        }
    }, [branchFilter, mainCatFilter]);

    useEffect(() => { load(date); }, [date, load]);

    /* Export — placeholder that calls the export endpoint and triggers a
       browser download. The backend XLSX endpoint is owned by D2; this
       handler will succeed once that lands. Until then it 404s and we
       show a toast. */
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

    /* ─── Filter chip options ────────────────────────────────────────── */
    const branchOptions = useMemo(() => {
        const fromApi = (data?.branches || []).map((b) => ({
            value: String(b._branch_id ?? b.branchId ?? b.id ?? b.code ?? b.name),
            label: b.branch_name || b.name || b.branch_code || b.code || `Branch ${b._branch_id ?? b.branchId}`,
        }));
        return [{ value: 'all', label: 'All branches' }, ...fromApi];
    }, [data]);

    const totals = data?.totals || {};
    const ready = !!data || !!error || pipelineMissing;
    const isEmpty = !pipelineMissing && !!data && !(data.branches?.length);

    return (
        <PageContainer className="daily-ledger-page">
            {/* ── Filter bar ──────────────────────────────────────────── */}
            <section className="ledger-toolbar stock-overview-toolbar">
                <DateDisplayField
                    label="Snapshot date"
                    value={date}
                    onChange={setDate}
                    className="stock-date-field"
                    max={yesterdayIST_YMD()}
                />
                <EntityFilterPopover
                    title="Filter branch"
                    triggerLabel={
                        branchFilter === 'all'
                            ? 'Branch: All'
                            : `Branch: ${branchOptions.find((o) => o.value === branchFilter)?.label || branchFilter}`
                    }
                    sections={[{
                        key: 'branch',
                        label: 'Branch',
                        selected: [branchFilter],
                        options: branchOptions,
                        onChange: (next) => {
                            const picked = next[next.length - 1];
                            if (picked) setBranchFilter(picked);
                        },
                    }]}
                />
                <EntityFilterPopover
                    title="Filter main category"
                    triggerLabel={
                        mainCatFilter === 'all'
                            ? 'Category: All'
                            : `Category: ${MAIN_CATEGORY_OPTIONS.find((o) => o.value === mainCatFilter)?.label || mainCatFilter}`
                    }
                    sections={[{
                        key: 'main_category',
                        label: 'Main category',
                        selected: [mainCatFilter],
                        options: MAIN_CATEGORY_OPTIONS,
                        onChange: (next) => {
                            const picked = next[next.length - 1];
                            if (picked) setMainCatFilter(picked);
                        },
                    }]}
                />
                <AppButton
                    variant="secondary"
                    size="sm"
                    icon={<IconRotate size={13} />}
                    loading={busy}
                    onClick={() => load(date)}
                >
                    Refresh
                </AppButton>
                <AppButton
                    variant="secondary"
                    size="sm"
                    icon={<IconDownload size={13} />}
                    onClick={handleExport}
                    disabled={!data}
                >
                    Export
                </AppButton>
            </section>

            {/* ── KPI strip ───────────────────────────────────────────── */}
            <section className="stock-overview-kpi-grid" aria-label="Daily ledger totals">
                <StockMetricCard
                    label="Opening Pcs"
                    value={fmtN(totals.open_pcs)}
                    hint={`${fmtWt(totals.open_net_weight)} g`}
                    icon={<IconStockTags size={15} />}
                    tone="blue"
                />
                <StockMetricCard
                    label="+ Arrivals"
                    value={fmtN(totals.new_arrival_pcs)}
                    hint={`${fmtWt(totals.new_arrival_weight)} g`}
                    icon={<IconArrowDown size={15} />}
                    tone="green"
                />
                <StockMetricCard
                    label="+ Returns"
                    value={fmtN(totals.customer_return_pcs)}
                    hint={`${fmtWt(totals.customer_return_weight)} g`}
                    icon={<IconArrowDown size={15} />}
                    tone="teal"
                />
                <StockMetricCard
                    label="– Sales"
                    value={fmtN(totals.sale_pcs)}
                    hint={`${fmtWt(totals.sale_weight)} g`}
                    icon={<IconArrowUp size={15} />}
                    tone="orange"
                />
                <StockMetricCard
                    label="Net Transfer"
                    value={fmtN(Number(totals.transfer_in_pcs || 0) - Number(totals.transfer_out_pcs || 0))}
                    hint={`${fmtN(totals.transfer_in_pcs)} in · ${fmtN(totals.transfer_out_pcs)} out`}
                    icon={<IconSwap size={15} />}
                    tone="violet"
                />
                <StockMetricCard
                    label="– Unknown"
                    value={fmtN(totals.unknown_out_pcs)}
                    hint={`${fmtWt(totals.unknown_out_weight)} g unaccounted`}
                    icon={<IconAlert size={15} />}
                    tone="rose"
                />
                <StockMetricCard
                    label="Closing Pcs"
                    value={fmtN(totals.close_pcs)}
                    hint={`${fmtWt(totals.close_net_weight)} g`}
                    icon={<IconStockTags size={15} />}
                    tone="blue"
                />
            </section>

            {/* ── Expandable branch rows region (E3 owns content) ─────── */}
            <AsyncContentRegion
                busy={busy}
                ready={ready}
                minHeight={420}
                className="ledger-branches-region"
            >
                {pipelineMissing && (
                    <EntityEmptyState
                        title="Pipeline not yet running"
                        hint="The first daily ledger will appear after tonight's 00:35 IST cron run."
                    />
                )}
                {!pipelineMissing && error && !data && (
                    <EntityEmptyState
                        title="Could not load ledger"
                        hint={error}
                        action={(
                            <AppButton
                                variant="secondary"
                                size="sm"
                                icon={<IconRotate size={13} />}
                                onClick={() => load(date)}
                            >
                                Retry
                            </AppButton>
                        )}
                    />
                )}
                {!pipelineMissing && !error && isEmpty && (
                    <EntityEmptyState
                        title="No branch data for this date"
                        hint="Try another snapshot date — ledger is only available for dates with both opening and closing snapshots."
                    />
                )}
                {!pipelineMissing && !error && !isEmpty && (
                    <motion.div
                        role="list"
                        initial="hidden"
                        animate="show"
                        variants={{ show: { transition: { staggerChildren: 0.04 } } }}
                        className="ledger-rows"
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
                        {/* TOTAL footer — BLOCKER B2 fix */}
                        {data?.totals && data?.branches?.length > 0 && (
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
                )}
            </AsyncContentRegion>

            {/* ── Anomalies card region (E4) ──────────────────────────── */}
            {data?.anomalies && (
                <LedgerAnomaliesCard anomalies={data.anomalies} ledgerDate={date} />
            )}
        </PageContainer>
    );
};

export default DailyLedgerDashboard;
