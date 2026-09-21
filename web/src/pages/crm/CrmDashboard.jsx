/* CRM Overview — customer IDs registered, conversion and returns.
 *
 * Answers, in order: kitne customer ID REGISTER hue, kitne CONVERT hue
 * (bill / kitty), kitne THANDE pade hain (non-conversion), aur paisa
 * (net purchase after returns) — phir showroom-wise & RSO-wise pulse.
 *
 * Label basis (owner decision OQ-03, batch 6; W10-06): the legacy "walked-in"
 * figure counts CRM customer IDs by their created date. It is NOT a visit
 * count, so every figure here reads "Customer IDs registered", never
 * walk-ins. The API field keeps its legacy name (kpis.walked_in, rows'
 * walked_in) and names the basis in its `basis` field (U261); the page
 * states it in the shared RegistrationBasisNote (CrmShared).
 * Walk-ins come only from imported reception register visits (U260): the
 * "Walk-ins (reception register)" card and each showroom's detail row read
 * GET /crm/visits/metrics as their own query (components/CrmWalkins.jsx), so
 * a walk-in failure reads "Could not load" on those only. The walk-in figure
 * shows only when every expected showroom is imported; otherwise "Partial"
 * names the gaps, or "No data". The basis note follows totals.coverage.
 * Walk-ins are never mixed into customer-ID, conversion or non-conversion
 * figures.
 *
 * Data: /crm/dashboard (kpis + branches + rsos), branch-scoped
 * server-side for non-admin roles. ADMIN counter login is filtered out
 * of the RSO list client-side (utils/rso.js — owner-locked rule).
 *
 * Missing is not zero (W5-09): the showroom grid lists every active
 * showroom in scope, including one with no customers or bills, and any
 * unknown count, amount or percentage reads "No data" — never 0 or 0.0%.
 * Each showroom's coverage_state is shown in its detail row.
 *
 * UI contract: .sov toolbar/tables + master KpiCard/SectionCard. First load
 * renders the page's own layout as skeletons (KpiCard loading, SectionCard
 * loading) until data EXISTS, so no zero-value figure ever flashes (W7-02).
 * A load failure shows one error banner with retry. Styles:
 * styles/crm-pages.css.
 *
 * Access (owner answer U254, 19-Sep-2026): super_admin and admin open this
 * page. Its two drill-throughs, the non-conversion list and the showroom
 * Customer MIS, stay super_admin only, so admin sees the figures without the
 * buttons that would lead to an access-denied page.
 */

import { Fragment, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { crmApi } from '../../api/crm.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { withoutAdminRso } from '../../utils/rso.js';
import {
    AppPagination, SectionCard as Section, AppButton, AppSearchBar,
} from '../../components/shared/index.js';
import { useClientPager } from '../../components/shared/useClientPager.js';
import {
    IconUsers, IconUserCheck, IconUserX, IconCoins, IconRupee, IconReturn,
} from '../../components/ui/Icons.jsx';
import {
    CrmToolbar, CrmKpiCard, CrmErrorBanner, CrmEmptyState,
    CrmMetrics, CrmBars, ShareBar, RsoCell, ChevCell, RegistrationBasisNote,
    TONES, firstOfMonthYMD, todayYMD,
    fmtN, fmtRs, fmtRsFull, fmtRsLoss, safePct, formatDate,
    NO_DATA, known, countText, pctOf, pctText, knownOr,
} from './components/CrmShared.jsx';
import {
    useWalkinMetrics, walkinBasisSentence, walkinCoverage, walkinRowsById, walkinShowroom, WALKIN_BASIS,
    WalkinKpiCard, WalkinShowroomMetrics,
} from './components/CrmWalkins.jsx';
import '../../styles/crm-pages.css';

const prettyRange = (from, to) => `${formatDate(from)} → ${formatDate(to)}`;

/* ─── Label basis (OQ-03) ───────────────────────────────────────────── */

const REGISTERED_LABEL = 'Customer IDs registered';
/* What the registration count rests on (the note's own sentence); the lead
   and the walk-in sentence come from RegistrationBasisNote and
   walkinBasisSentence (U260). */
const BASIS_SUBJECT = 'Customer IDs registered counts CRM customer IDs created in the window, not showroom visits.';
/* OB-20: the Walk-ins column's own label, so the narrow "Walk-ins" head still
   says what the figure is and where it comes from. */
const WALKIN_COLUMN_TITLE = 'Walk-ins — reception register visits, counted separately and never added to customer IDs';
/* walkinShowroom answers with a figure or with one of these words. They are
   NOT figures, and none of them may ever be read as 0: a showroom with no
   reception register rows says "No data", a register read still in flight says
   "Loading" and a failed one says "Could not load". */
const WALKIN_NON_FIGURES = new Set(['No data', 'Loading', 'Could not load', 'Partial']);

/* ─── Missing-data presentation ─────────────────────────────────────── */

/* NO_DATA, known, countText, pctOf, pctText and knownOr come from
   CrmShared (U261): a figure the API did not send reads "No data", never 0.
   The money variants below are this page's own. */
const moneyText  = (value) => (known(value) ? fmtRs(value) : NO_DATA);
const moneyTitle = (value) => (known(value) ? fmtRsFull(value) : NO_DATA);
const lossText   = (value) => (known(value) ? fmtRsLoss(value) : NO_DATA);
const coldOf = (registered, converted) => (known(registered) && known(converted)
    ? Math.max(Number(registered) - Number(converted), 0)
    : null);

/* What each showroom row's figures rest on (backend coverage_state). */
const COVERAGE_LABEL = {
    observed_source:        'Customers and bills observed',
    customers_only:         'Customer IDs observed · no bills in this window',
    bills_only:             'Bills observed · no customer IDs in this window',
    no_observed_source:     'No customers or bills in this window',
    registered_not_trading: 'Trading date not set',
    not_yet_trading:        'Not open in this window',
    inactive_showroom:      'Showroom no longer active',
    unassigned_showroom:    'No showroom on record',
};

/* Numeric grid cell: a missing figure renders a muted "No data". */
const NumCell = ({ missing, className = '', title, children }) => (
    <span
        className={['num', className, missing ? 'sov-muted' : ''].filter(Boolean).join(' ')}
        role="cell"
        title={missing ? NO_DATA : title}
    >
        {missing ? NO_DATA : children}
    </span>
);

/* OB-20: the walk-in cell says exactly what walkinShowroom answered, and
   nothing else. A figure is a figure; every other answer is that answer's own
   words in quiet muted text, with the import state it rests on in the title.
   It deliberately does NOT go through NumCell, whose `missing` substitutes
   "No data" for whatever it was given — that would turn "Loading" and "Could
   not load" into "No data", which is a different claim. */
/* OB-20: the Walk-ins column's TOTAL row. It follows the walk-in card's own
   coverage rule (U260) and is NEVER a sum of the rows: with a partial import
   there is no honest total, so the cell reads "Partial" and not a number. */
const walkinTotalOf = (query) => {
    if (query.error) return { value: 'Could not load', state: 'Reception register figures are unavailable' };
    if (!query.data) return { value: 'Loading', state: 'Loading' };
    const coverage = walkinCoverage(query.data);
    if (coverage === 'complete') {
        const visits = query.data.kpis?.walkin_visits;
        return known(visits)
            ? { value: fmtN(visits), state: 'Register visits · not customer IDs' }
            : { value: 'No data', state: 'No walk-in total reported' };
    }
    if (coverage === 'partial') return { value: 'Partial', state: 'Only part of the period is imported, so no total is shown' };
    return { value: 'No data', state: 'No reception register imported for this period' };
};

const WalkinCell = ({ walkin }) => {
    const figure = !WALKIN_NON_FIGURES.has(walkin.value);
    return (
        <span className={['num', 'hide-md', figure ? '' : 'sov-muted'].filter(Boolean).join(' ')}
            role="cell" data-walkin-basis={WALKIN_BASIS}
            title={figure ? `${WALKIN_COLUMN_TITLE} · ${walkin.state}` : walkin.state}>
            {walkin.value}
        </span>
    );
};

const TOTAL_KEYS = ['walked_in', 'converted', 'kitty_count', 'bills', 'gross_value', 'return_value', 'net_value'];

export default function CrmDashboard() {
    usePageHeaderSet({
        label: 'CRM',
        title: 'CRM Overview',
        tag: 'Customer IDs registered, conversion, returns and showroom follow-up pulse.',
    });

    const navigate = useNavigate();
    const { user } = useAuth();
    /* The drill-through pages are SUPER_ADMIN_ONLY in App.jsx (U254). */
    const canDrill = user?.role === 'super_admin';
    const [searchParams, setSearchParams] = useSearchParams();
    const [from, setFrom] = useState(searchParams.get('from') || firstOfMonthYMD());
    const [to, setTo] = useState(searchParams.get('to') || todayYMD());
    const [openBranches, setOpenBranches] = useState({});
    const [openRsos, setOpenRsos] = useState({});

    useEffect(() => {
        const sp = new URLSearchParams(searchParams);
        sp.set('from', from);
        sp.set('to', to);
        setSearchParams(sp, { replace: true });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [from, to]);

    /* React Query: cached 60s, instant on revisit. Key varies by range so each
       window caches independently. (No mutations on this page → no invalidate.) */
    const q = useApiQuery(
        ['crm', 'dashboard', { from, to }],
        () => crmApi.dashboard({ from, to }),
        { refetchInterval: 60_000 },   // auto-refresh while viewing
    );
    const data = q.data;
    const busy = q.isFetching;
    const err  = q.error;
    const load = q.refetch;
    /* First load: the page's own layout as skeletons, never zero figures. */
    const firstLoad = !data && !err;

    /* Surface load failures the way the old loader did (toast on error). */
    useEffect(() => { if (q.error) toast.error(q.error); }, [q.error]);

    /* Walk-ins (reception register): an independent query. Its failure shows
       on the walk-in card and detail rows only; the page never waits on it.
       This page has no showroom filter, so the server's own scope applies. */
    const walkins = useWalkinMetrics({ from, to });
    const walkinRows = useMemo(() => walkinRowsById(walkins.data), [walkins.data]);
    const refreshAll = () => { load(); walkins.refetch(); };

    /* ── derived ── */
    const kpis = data?.kpis || {};
    const branches = data?.branches || [];
    /* ADMIN (shared counter login) is NOT an RSO — never in RSO lists. The
       server now excludes it from the board and reports it separately
       (GAP-04); this stays as the second guard for an older response. */
    const rsos = useMemo(
        () => withoutAdminRso(data?.rsos || []),
        [data],
    );

    /* Showroom + RSO pulse — searchable + canonical client pagination. */
    const branchPager = useClientPager(branches, { searchKeys: ['code', 'name'] });
    const rsoPager    = useClientPager(rsos,     { searchKeys: ['rso_name', 'rso_emp_code'] });

    /* Totals follow the FILTERED set: a search narrows the grand total to the
       matching rows; with no search it's every row (the true grand total).
       Only known figures are added; a column no showroom reported stays null
       and reads "No data". */
    const totals = useMemo(() => {
        const sums = Object.fromEntries(TOTAL_KEYS.map((key) => [key, null]));
        for (const row of branchPager.filtered) {
            for (const key of TOTAL_KEYS) {
                if (known(row[key])) sums[key] = (sums[key] ?? 0) + Number(row[key]);
            }
        }
        return sums;
    }, [branchPager.filtered]);
    const totalConvPct = pctOf(totals.converted, totals.walked_in);
    const totalCold = coldOf(totals.walked_in, totals.converted);
    const totalRetPct = pctOf(totals.return_value, totals.gross_value);

    /* Active showrooms that reported neither customers nor bills this window. */
    const noDataCount = useMemo(
        () => branches.filter((row) => !known(row.walked_in) && !known(row.bills)).length,
        [branches],
    );

    /* RSO totals (GAP-04, owner decision 20-Sep-2026 batch 14).
       With no search the figures come from the SERVER's own aggregate over
       every RSO in scope — including a DISTINCT customer count, so a shopper
       billed by several salespeople is counted once. Adding the rows' own
       customer column up would count them twice, which is exactly the bug
       this replaced, so that column is never summed here.
       A search narrows the list: only the additive columns are summed over
       the matching rows, a distinct customer count is not additive and is
       left blank, and the footer says the rows are the matching ones. Only
       KNOWN figures are added; a column no RSO reported stays null and reads
       "No data" (never 0). */
    const serverRsoTotals = data?.rso_totals ?? null;
    const rsoTotals = useMemo(() => {
        /* With no search, the SERVER's aggregate over every RSO in scope is
           the total, distinct customer count included. */
        if (!rsoPager.qx && serverRsoTotals) {
            return {
                complete:  true,
                customersFromServer: true,
                rsos:      known(serverRsoTotals.rsos) ? Number(serverRsoTotals.rsos) : rsos.length,
                net:       known(serverRsoTotals.net_value) ? Number(serverRsoTotals.net_value) : null,
                returns:   known(serverRsoTotals.return_value) ? Number(serverRsoTotals.return_value) : null,
                bills:     known(serverRsoTotals.bills) ? Number(serverRsoTotals.bills) : null,
                withRet:   known(serverRsoTotals.bills_with_return) ? Number(serverRsoTotals.bills_with_return) : null,
                customers: known(serverRsoTotals.customers) ? Number(serverRsoTotals.customers) : null,
            };
        }
        /* Otherwise (a search, or a response that carries no aggregate) only
           the ADDITIVE columns can be totalled, over the rows on hand. A
           distinct customer count is not additive, so that cell is left empty
           rather than showing a figure that double-counts a shopper billed by
           several salespeople. */
        const rows = rsoPager.qx ? rsoPager.filtered : rsos;
        const sumOf = (key) => {
            let total = null;
            for (const row of rows) if (known(row[key])) total = (total ?? 0) + Number(row[key]);
            return total;
        };
        return {
            complete:  !rsoPager.qx,
            customersFromServer: false,
            rsos:      rows.length,
            net:       sumOf('net_value'),
            returns:   sumOf('return_value'),
            bills:     sumOf('bills'),
            withRet:   sumOf('bills_with_return'),
            customers: null,
        };
    }, [serverRsoTotals, rsos, rsoPager.qx, rsoPager.filtered]);
    const rsoTotalGross = known(rsoTotals.net) && known(rsoTotals.returns) ? rsoTotals.net + rsoTotals.returns : null;
    const rsoTotalAvgTicket = known(rsoTotals.net) && known(rsoTotals.bills) && rsoTotals.bills > 0
        ? rsoTotals.net / rsoTotals.bills : null;
    const rsoTotalRetPct = pctOf(rsoTotals.returns, rsoTotalGross);
    /* The shared ADMIN counter login the list leaves out (owner-locked: it is
       not an RSO). Naming it, with its value, is what lets a reader reconcile
       the RSO total with the Net Purchase card above instead of wondering why
       the two figures differ. Absent when ADMIN billed nothing in the window. */
    const adminCounter = data?.rso_admin_counter ?? null;
    const adminExcludedNote = known(adminCounter?.net_value)
        ? ` · excludes ADMIN counter login (${moneyText(adminCounter.net_value)})`
        : '';

    /* KPI figures that may be derived locally when the server omits them. */
    const nonConversion = knownOr(kpis.non_conversion, coldOf(kpis.walked_in, kpis.converted));
    const conversionPct = knownOr(kpis.conversion_pct, pctOf(kpis.converted, kpis.walked_in));
    const returnPct = knownOr(kpis.return_pct, pctOf(kpis.return_value, kpis.gross_purchase_value));

    /* funnel: bill buyers · kitty-only · not converted (of customer IDs registered) */
    const funnel = useMemo(() => {
        const segs = [
            { key: 'bill',  label: 'Bought (bill)', n: knownOr(kpis.bill_total, null), tone: TONES.emerald },
            { key: 'kitty', label: 'Kitty-only',    n: knownOr(kpis.kitty_only, null), tone: TONES.sky },
            { key: 'cold',  label: 'Not converted', n: nonConversion,                  tone: TONES.rose },
        ];
        const sum = segs.reduce((a, s) => a + (s.n ?? 0), 0);
        return { segs, sum };
    }, [kpis, nonConversion]);

    const rangeLabel = prettyRange(from, to);

    /* ── render ── */
    return (
        <div className="page crx crm-dashboard-page">

            <CrmToolbar
                from={from} to={to} onFrom={setFrom} onTo={setTo}
                onRefresh={refreshAll} busy={busy || walkins.isFetching}
            />

            {/* Label basis (OQ-03): shown in every state, loading included. */}
            <RegistrationBasisNote basis={data?.basis} subject={BASIS_SUBJECT} walkinSentence={walkinBasisSentence(walkins)} />

            {err && <CrmErrorBanner message={err} onRetry={load} />}

            {/* Skeleton layout until data EXISTS — gating on `busy` would
               flash zero-value KPIs on the first paint. A failed first load
               shows only the error banner above. */}
            {!err && (
            <>
            {/* ── KPI row — registration to purchase in six numbers ── */}
            <div className="sov-kpis">
                <CrmKpiCard
                    accent="indigo"
                    icon={<IconUsers size={16} />}
                    label={REGISTERED_LABEL}
                    loading={firstLoad}
                    value={countText(kpis.walked_in)}
                    sub="CRM customer IDs created · not visits"
                />
                {/* Beside the customer-ID figure, never added to it (U260). */}
                <WalkinKpiCard query={walkins} />
                <CrmKpiCard
                    accent="emerald"
                    icon={<IconUserCheck size={16} />}
                    label="Converted"
                    loading={firstLoad}
                    value={countText(kpis.converted)}
                    sub={known(kpis.converted)
                        ? `${pctText(conversionPct)} · ${countText(kpis.bill_total)} bill · ${countText(kpis.kitty_total)} kitty`
                        : NO_DATA}
                />
                <CrmKpiCard
                    accent="cyan"
                    icon={<IconCoins size={16} />}
                    label="Kitty"
                    loading={firstLoad}
                    value={countText(kpis.kitty_total)}
                    sub={known(kpis.kitty_total)
                        ? `${countText(kpis.kitty_only)} kitty-only · ${countText(kpis.bill_and_kitty)} also bought`
                        : NO_DATA}
                />
                <CrmKpiCard
                    accent="amber"
                    icon={<IconUserX size={16} />}
                    label="Non-conversion"
                    loading={firstLoad}
                    value={countText(nonConversion)}
                    sub="cold leads needing follow-up"
                />
                <CrmKpiCard
                    accent="teal"
                    icon={<IconRupee size={16} />}
                    label="Net Purchase"
                    loading={firstLoad}
                    value={moneyText(kpis.net_purchase_value)}
                    title={moneyTitle(kpis.net_purchase_value)}
                    sub={`gross ${moneyText(kpis.gross_purchase_value)} · ${countText(kpis.bills)} bills`}
                />
                <CrmKpiCard
                    accent="rose"
                    icon={<IconReturn size={16} />}
                    label="Return Value"
                    loading={firstLoad}
                    value={lossText(kpis.return_value)}
                    title={moneyTitle(kpis.return_value)}
                    sub={`${returnPct === null ? `Return rate ${NO_DATA}` : `${returnPct.toFixed(1)}% of gross`} · ${countText(kpis.bills_with_return)} bills`}
                />
            </div>

            {/* ── Registration-to-purchase funnel — read it in 3 seconds ── */}
            <Section
                id="crx-funnel"
                title="Registration-to-purchase funnel"
                sub={rangeLabel}
                loading={firstLoad}
                skeletonRows={2}
                right={canDrill ? (
                    <AppButton
                        variant="secondary"
                        size="sm"
                        onClick={() => navigate('/crm/non-conversion')}
                    >
                        Open non-conversion list
                    </AppButton>
                ) : undefined}
            >
                <div className="crx-funnel">
                    <div className="crx-funnel__bar" role="img" aria-label="Registration-to-purchase split">
                        {funnel.segs.filter((s) => s.n > 0).map((s) => (
                            <span
                                key={s.key}
                                className="crx-funnel__seg"
                                style={{ width: `${safePct(s.n, funnel.sum)}%`, background: s.tone }}
                                title={`${s.label} — ${countText(s.n)} (${pctText(pctOf(s.n, kpis.walked_in))} of customer IDs registered)`}
                            />
                        ))}
                    </div>
                    <div className="crx-funnel__legend">
                        <span className="crx-funnel__item">
                            <span className="crx-funnel__dot" style={{ background: TONES.indigo }} />
                            {REGISTERED_LABEL} <strong>{countText(kpis.walked_in)}</strong>
                        </span>
                        {funnel.segs.map((s) => (
                            <span key={s.key} className="crx-funnel__item">
                                <span className="crx-funnel__dot" style={{ background: s.tone }} />
                                {s.label} <strong>{countText(s.n)}</strong> · {pctText(pctOf(s.n, kpis.walked_in))}
                            </span>
                        ))}
                    </div>
                </div>
            </Section>

            {/* ── Showroom pulse ── */}
            <Section
                id="crx-showrooms"
                title="Showroom Pulse"
                sub={firstLoad ? rangeLabel : branchPager.qx
                    ? `${branchPager.filtered.length} of ${branchPager.total} matching “${branchPager.q}” · ${rangeLabel}`
                    : `${branches.length} showrooms${noDataCount ? ` · ${noDataCount} with no data` : ''} · ${rangeLabel}`}
                loading={firstLoad}
                skeletonRows={6}
                right={branchPager.total > 0 ? (
                    <div className="crx-tools">
                        <AppSearchBar
                            value={branchPager.q} onChange={branchPager.setQ}
                            placeholder="Search showroom…" ariaLabel="Search showrooms"
                        />
                    </div>
                ) : undefined}
                footer={firstLoad ? undefined : (
                    <AppPagination
                        page={branchPager.page}
                        pageCount={branchPager.filteredTotal ? branchPager.pages : 0}
                        totalRecords={branchPager.filteredTotal}
                        onChange={branchPager.setPage}
                        loading={busy}
                        ariaControls="crx-showrooms-table"
                        ariaLabel="CRM showroom pagination"
                    />
                )}
            >
                <div id="crx-showrooms-table" className={`sov-table sov-table--exp sov-table--crmshowrooms ${busy ? 'is-busy' : ''}`} role="table" aria-label="Showroom CRM pulse">
                    <div className="sov-tr sov-tr--head" role="row">
                        <span role="columnheader">Showroom</span>
                        {/* Customer IDs registered: the full label is the title and accessible
                           name; the 48-52px phone track only fits "IDs reg.". */}
                        <span role="columnheader" className="num" title={REGISTERED_LABEL} aria-label={REGISTERED_LABEL}>IDs reg.</span>
                        {/* OB-20 (owner decision, 20-Sep-2026): walk-ins per showroom
                           in the table, not only in the expanded row. It is a
                           RECEPTION REGISTER figure and never a customer ID, so it
                           keeps its own label and its own basis; a showroom with no
                           register rows reads "No data", never 0. hide-md, like the
                           other secondary counts, so the phone template is unchanged
                           and the figure stays reachable in the expanded row. */}
                        <span role="columnheader" className="num hide-md" data-walkin-basis={WALKIN_BASIS}
                            title={WALKIN_COLUMN_TITLE} aria-label={WALKIN_COLUMN_TITLE}>Walk-ins</span>
                        <span role="columnheader" className="num hide-sm">Conv</span>
                        <span role="columnheader" className="num">Conv %</span>
                        <span role="columnheader" className="num hide-md">Kitty</span>
                        <span role="columnheader" className="num hide-md">Cold</span>
                        <span role="columnheader" className="num hide-md">Bills</span>
                        <span role="columnheader" className="num">Net</span>
                        <span role="columnheader" className="num hide-sm">Ret %</span>
                        <span role="columnheader" aria-hidden />
                    </div>

                    {branchPager.pageRows.map((row) => {
                        const code = row.code || '—';
                        const label = row.name && row.name !== code
                            ? row.name
                            : (row.code || COVERAGE_LABEL[row.coverage_state] || code);
                        const key = row.branch_id ?? `${row.coverage_state || 'showroom'}-${code}`;
                        const registered = row.walked_in;
                        const converted = row.converted;
                        const cold = knownOr(row.non_conversion, coldOf(registered, converted));
                        const convPct = knownOr(row.conversion_pct, pctOf(converted, registered));
                        const retPct = knownOr(row.return_pct, pctOf(row.return_value, row.gross_value));
                        const coverage = COVERAGE_LABEL[row.coverage_state] || 'Coverage not reported';
                        /* OB-20: the showroom's walk-in figure and the state it
                           rests on. walkinShowroom answers "No data" (never 0) for
                           a showroom with no reception register rows, "Loading"
                           while the metrics are in flight and "Could not load" when
                           that read failed - each of them a non-figure, so the cell
                           is marked missing and reads as quiet muted text. */
                        const walkin = walkinShowroom(walkins, walkinRows, row.branch_id);
                        const open = !!openBranches[key];
                        return (
                            <Fragment key={key}>
                                <button
                                    type="button"
                                    className={`sov-tr sov-tr--click ${open ? 'is-open' : ''}`}
                                    role="row"
                                    aria-expanded={open}
                                    onClick={() => setOpenBranches((s) => ({ ...s, [key]: !s[key] }))}
                                    title={`${label} — detail`}
                                >
                                    <span className="sov-entity" role="cell">
                                        <span className="sov-code">{code}</span>
                                        <span className="sov-entity__name">{label}</span>
                                    </span>
                                    <NumCell missing={!known(registered)}>{fmtN(registered)}</NumCell>
                                    {/* The same helper the expanded row uses, so the
                                       cell and the detail can never disagree. */}
                                    <WalkinCell walkin={walkin} />
                                    <NumCell missing={!known(converted)} className="hide-sm">{fmtN(converted)}</NumCell>
                                    <NumCell missing={convPct === null}>
                                        <ShareBar pct={convPct} />
                                        {pctText(convPct)}
                                    </NumCell>
                                    <NumCell missing={!known(row.kitty_count)} className="hide-md">{fmtN(row.kitty_count)}</NumCell>
                                    <NumCell missing={cold === null} className="hide-md">{fmtN(cold)}</NumCell>
                                    <NumCell missing={!known(row.bills)} className="hide-md">{fmtN(row.bills)}</NumCell>
                                    <NumCell missing={!known(row.net_value)} className="strong" title={moneyTitle(row.net_value)}>{moneyText(row.net_value)}</NumCell>
                                    <NumCell missing={retPct === null} className="hide-sm">{pctText(retPct)}</NumCell>
                                    <ChevCell />
                                </button>
                                {open && (
                                    <div className="crx-exp" role="row">
                                        <CrmMetrics
                                            items={[
                                                { label: 'Coverage', value: coverage },
                                                { label: 'Gross purchase', value: moneyText(row.gross_value), title: moneyTitle(row.gross_value) },
                                                { label: 'Return value', value: lossText(row.return_value), title: moneyTitle(row.return_value), tone: known(row.return_value) ? TONES.rose : undefined },
                                                { label: 'Return rate', value: pctText(retPct) },
                                                { label: 'Bills with return', value: countText(row.bills_with_return) },
                                                { label: 'Kitty', value: countText(row.kitty_count) },
                                                { label: 'Non-conversion', value: countText(cold), tone: cold === null ? undefined : TONES.rose },
                                            ]}
                                        />
                                        {/* Walk-ins stay a separate block: the row's state
                                           decides whether a figure shows (U260). */}
                                        <WalkinShowroomMetrics query={walkins} rowsById={walkinRows} branchId={row.branch_id} />
                                        <CrmBars
                                            rows={[
                                                { key: 'conv', label: 'Converted', value: countText(converted), pct: pctOf(converted, registered), tone: TONES.emerald },
                                                { key: 'cold', label: 'Non-conversion', value: countText(cold), pct: pctOf(cold, registered), tone: TONES.rose },
                                                { key: 'kitty', label: 'Kitty', value: countText(row.kitty_count), pct: pctOf(row.kitty_count, registered), tone: TONES.sky },
                                            ]}
                                        />
                                        {canDrill && (
                                            <div>
                                                <AppButton
                                                    variant="secondary"
                                                    size="sm"
                                                    disabled={!row.branch_id}
                                                    onClick={() => navigate('/crm/customer-mis', { state: { customerMis: {
                                                        filters: { from, to, branchIds: [String(row.branch_id)], cohort: 'all', recency: 'all', q: '' },
                                                        page: 1, showroomPage: 1,
                                                    } } })}
                                                >
                                                    Open showroom purchase report
                                                </AppButton>
                                            </div>
                                        )}
                                    </div>
                                )}
                            </Fragment>
                        );
                    })}

                    {branchPager.filtered.length > 0 && (
                        <div className="sov-tr crx-total" role="row">
                            <span className="crx-total__label" role="cell">Total · {branchPager.filtered.length} showrooms</span>
                            <NumCell missing={!known(totals.walked_in)}>{fmtN(totals.walked_in)}</NumCell>
                            {/* OB-20: the total row carries the Walk-ins cell too, or the
                                eleven-track grid would shift every figure after it one
                                column left. Its value is the register's own total, never
                                a sum of the rows. */}
                            <WalkinCell walkin={walkinTotalOf(walkins)} />
                            <NumCell missing={!known(totals.converted)} className="hide-sm">{fmtN(totals.converted)}</NumCell>
                            <NumCell missing={totalConvPct === null}>{pctText(totalConvPct)}</NumCell>
                            <NumCell missing={!known(totals.kitty_count)} className="hide-md">{fmtN(totals.kitty_count)}</NumCell>
                            <NumCell missing={totalCold === null} className="hide-md">{fmtN(totalCold)}</NumCell>
                            <NumCell missing={!known(totals.bills)} className="hide-md">{fmtN(totals.bills)}</NumCell>
                            <NumCell missing={!known(totals.net_value)} className="strong" title={moneyTitle(totals.net_value)}>{moneyText(totals.net_value)}</NumCell>
                            <NumCell missing={totalRetPct === null} className="hide-sm">{pctText(totalRetPct)}</NumCell>
                            <span role="cell" aria-hidden />
                        </div>
                    )}
                    {!branchPager.filtered.length && (
                        <CrmEmptyState>{branchPager.qx ? `No showroom matches “${branchPager.q}”.` : 'No showroom CRM data for this window.'}</CrmEmptyState>
                    )}
                </div>
            </Section>

            {/* ── RSO pulse (emp_code-keyed, ADMIN excluded) ── */}
            <Section
                id="crx-rsos"
                title="RSO Pulse"
                sub={firstLoad ? 'by emp code' : rsoPager.qx
                    ? `${rsoPager.filtered.length} of ${rsoPager.total} matching “${rsoPager.q}” · by emp code`
                    : `Every RSO who billed in this window · ${rsos.length} RSOs · by emp code${adminExcludedNote}`}
                loading={firstLoad}
                skeletonRows={6}
                right={rsoPager.total > 0 ? (
                    <div className="crx-tools">
                        <AppSearchBar
                            value={rsoPager.q} onChange={rsoPager.setQ}
                            placeholder="Search RSO…" ariaLabel="Search RSOs"
                        />
                    </div>
                ) : undefined}
                footer={firstLoad ? undefined : (
                    <AppPagination
                        page={rsoPager.page}
                        pageCount={rsoPager.filteredTotal ? rsoPager.pages : 0}
                        totalRecords={rsoPager.filteredTotal}
                        onChange={rsoPager.setPage}
                        loading={busy}
                        ariaControls="crx-rsos-table"
                        ariaLabel="CRM RSO pagination"
                    />
                )}
            >
                <div id="crx-rsos-table" className={`sov-table sov-table--exp sov-table--crmrsos ${busy ? 'is-busy' : ''}`} role="table" aria-label="RSO CRM pulse">
                    <div className="sov-tr sov-tr--head" role="row">
                        <span role="columnheader">RSO</span>
                        <span role="columnheader" className="num">Net</span>
                        <span role="columnheader" className="num hide-sm">Returns</span>
                        <span role="columnheader" className="num">Bills</span>
                        <span role="columnheader" className="num hide-md">With ret</span>
                        <span role="columnheader" className="num hide-md">Customers</span>
                        <span role="columnheader" className="num hide-sm">Avg ticket</span>
                        <span role="columnheader" className="num hide-md">Ret %</span>
                        <span role="columnheader" aria-hidden />
                    </div>

                    {rsoPager.pageRows.map((row, index) => {
                        const key = `${row.rso_name || '_'}-${row.rso_emp_code || index}`;
                        /* Missing is not zero (W5-09): a figure the API did not
                           send reads "No data", never Rs 0 or 0 bills. */
                        const net = known(row.net_value) ? Number(row.net_value) : null;
                        const returns = known(row.return_value) ? Number(row.return_value) : null;
                        const bills = known(row.bills) ? Number(row.bills) : null;
                        const customers = known(row.customers) ? Number(row.customers) : null;
                        const withRet = known(row.bills_with_return) ? Number(row.bills_with_return) : null;
                        const gross = net !== null && returns !== null ? net + returns : null;
                        const avgTicket = net !== null && bills ? net / bills : null;
                        const retPct = pctOf(returns, gross);
                        const open = !!openRsos[key];
                        return (
                            <Fragment key={key}>
                                <button
                                    type="button"
                                    className={`sov-tr sov-tr--click ${open ? 'is-open' : ''}`}
                                    role="row"
                                    aria-expanded={open}
                                    onClick={() => setOpenRsos((s) => ({ ...s, [key]: !s[key] }))}
                                >
                                    <span role="cell">
                                        <RsoCell raw={row.rso_name} empCode={row.rso_emp_code} />
                                    </span>
                                    <NumCell missing={net === null} className="strong" title={moneyTitle(net)}>{moneyText(net)}</NumCell>
                                    <NumCell missing={returns === null} className="crx-neg hide-sm" title={moneyTitle(returns)}>{lossText(returns)}</NumCell>
                                    <NumCell missing={bills === null}>{fmtN(bills)}</NumCell>
                                    <NumCell missing={withRet === null} className="hide-md">{fmtN(withRet)}</NumCell>
                                    <NumCell missing={customers === null} className="hide-md">{fmtN(customers)}</NumCell>
                                    <NumCell missing={avgTicket === null} className="hide-sm" title={moneyTitle(avgTicket)}>{moneyText(avgTicket)}</NumCell>
                                    <NumCell missing={retPct === null} className="hide-md">{pctText(retPct)}</NumCell>
                                    <ChevCell />
                                </button>
                                {open && (
                                    <div className="crx-exp" role="row">
                                        <CrmMetrics
                                            items={[
                                                { label: 'Bills', value: countText(bills) },
                                                { label: 'Customers', value: countText(customers) },
                                                { label: 'Avg bills/customer', value: bills !== null && customers ? (bills / customers).toFixed(2) : NO_DATA },
                                                { label: 'Net purchase', value: moneyText(net), title: moneyTitle(net) },
                                                { label: 'Return value', value: lossText(returns), title: moneyTitle(returns), tone: TONES.rose },
                                                { label: 'Bills with return', value: countText(withRet) },
                                                { label: 'Avg ticket', value: moneyText(avgTicket), title: moneyTitle(avgTicket) },
                                                { label: 'Return rate', value: pctText(retPct) },
                                            ]}
                                        />
                                    </div>
                                )}
                            </Fragment>
                        );
                    })}

                    {rsoPager.filtered.length > 0 && (
                        <div className="sov-tr crx-total" role="row" data-rso-total={rsoTotals.complete ? 'all' : 'matching'}>
                            <span className="crx-total__label" role="cell">
                                {rsoTotals.complete
                                    ? `Total · ${fmtN(rsoTotals.rsos)} RSOs`
                                    : `Total of the ${fmtN(rsoTotals.rsos)} matching RSOs`}
                            </span>
                            <NumCell missing={!known(rsoTotals.net)} className="strong" title={moneyTitle(rsoTotals.net)}>{moneyText(rsoTotals.net)}</NumCell>
                            <NumCell missing={!known(rsoTotals.returns)} className="crx-neg hide-sm" title={moneyTitle(rsoTotals.returns)}>{lossText(rsoTotals.returns)}</NumCell>
                            <NumCell missing={!known(rsoTotals.bills)}>{fmtN(rsoTotals.bills)}</NumCell>
                            <NumCell missing={!known(rsoTotals.withRet)} className="hide-md">{fmtN(rsoTotals.withRet)}</NumCell>
                            {/* A distinct customer count is not additive: with a search
                                narrowing the rows there is no honest figure to show, so the
                                cell is left empty exactly as this row already leaves Ret-%. */}
                            {rsoTotals.customersFromServer
                                ? <NumCell missing={!known(rsoTotals.customers)} className="hide-md" title="Distinct customers — one shopper billed by several RSOs counts once">{fmtN(rsoTotals.customers)}</NumCell>
                                : <span className="num hide-md" role="cell" aria-hidden />}
                            <NumCell missing={rsoTotalAvgTicket === null} className="hide-sm" title={moneyTitle(rsoTotalAvgTicket)}>{moneyText(rsoTotalAvgTicket)}</NumCell>
                            <NumCell missing={rsoTotalRetPct === null} className="hide-md">{pctText(rsoTotalRetPct)}</NumCell>
                            <span role="cell" aria-hidden />
                        </div>
                    )}
                    {!rsoPager.filtered.length && (
                        <CrmEmptyState>{rsoPager.qx ? `No RSO matches “${rsoPager.q}”.` : 'No RSO CRM data for this window.'}</CrmEmptyState>
                    )}
                </div>
            </Section>
            </>
            )}
        </div>
    );
}
