/* CRM Overview — Anvatrix lists. Same dashboard APIs; walk-ins stay separate. */

import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { crmApi } from '../../api/crm.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { withoutAdminRso } from '../../utils/rso.js';
import { useClientPager } from '../../components/shared/useClientPager.js';
import { Surface, PageHeader } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows, Stat } from '../../anvatrix/Data.jsx';
import { SearchField } from '../../anvatrix/Fields.jsx';
import { MISSING } from '../../anvatrix/format.js';
import {
    RegistrationBasisNote,
    CrmToolbar,
    firstOfMonthYMD, todayYMD,
    fmtN, fmtRs, fmtRsFull, fmtRsLoss, formatDate,
    NO_DATA, known, countText, pctOf, pctText, knownOr,
} from './components/CrmShared.jsx';
import {
    useWalkinMetrics, walkinBasisSentence, walkinCoverage, walkinRowsById, walkinShowroom, WALKIN_BASIS,
    WalkinKpiCard,
} from './components/CrmWalkins.jsx';

const prettyRange = (from, to) => `${formatDate(from)} → ${formatDate(to)}`;

const REGISTERED_LABEL = 'Customer IDs registered';
const BASIS_SUBJECT = 'Customer IDs registered counts CRM customer IDs created in the window, not showroom visits.';
const WALKIN_COLUMN_TITLE = 'Walk-ins — reception register visits, counted separately and never added to customer IDs';
const WALKIN_NON_FIGURES = new Set(['No data', 'Loading', 'Could not load', 'Partial']);

const moneyText = (value) => (known(value) ? fmtRs(value) : NO_DATA);
const moneyTitle = (value) => (known(value) ? fmtRsFull(value) : NO_DATA);
const lossText = (value) => (known(value) ? fmtRsLoss(value) : NO_DATA);
/* CRMD-01 (restored 25-Sep-2026): a compact figure (₹17k) carries its exact
   rupees (₹17,000) as a tooltip, as every money figure did before batch 18.
   A missing figure stays the plain "No data" word with no tooltip. */
const exactMoney = (value, text) => (known(value) ? <span title={moneyTitle(value)}>{text}</span> : text);
const money = (value) => exactMoney(value, moneyText(value));
const loss = (value) => exactMoney(value, lossText(value));
const coldOf = (registered, converted) => (known(registered) && known(converted)
    ? Math.max(Number(registered) - Number(converted), 0)
    : null);

const COVERAGE_LABEL = {
    observed_source: 'Customers and bills observed',
    customers_only: 'Customer IDs observed · no bills in this window',
    bills_only: 'Bills observed · no customer IDs in this window',
    no_observed_source: 'No customers or bills in this window',
    registered_not_trading: 'Trading date not set',
    not_yet_trading: 'Not open in this window',
    inactive_showroom: 'Showroom no longer active',
    unassigned_showroom: 'No showroom on record',
};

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

const TOTAL_KEYS = ['walked_in', 'converted', 'kitty_count', 'bills', 'gross_value', 'return_value', 'net_value'];

function Section({ id, title, sub, children, loading, empty, emptyTitle, emptyBody, actions }) {
    return (
        <section className="ax-section" id={id} aria-label={title}>
            <div className="ax-pagehead" style={{ marginBottom: 'var(--space-2)' }}>
                <div>
                    <h2 className="ax-section-title">{title}</h2>
                    {sub ? <p className="ax-section-sub">{sub}</p> : null}
                </div>
                {actions || null}
            </div>
            {loading ? <SkeletonRows count={6} /> : null}
            {!loading && empty ? <EmptyState title={emptyTitle} body={emptyBody} /> : null}
            {!loading && !empty ? children : null}
        </section>
    );
}

export default function CrmDashboard() {
    const navigate = useNavigate();
    const { user } = useAuth();
    const canDrill = user?.role === 'super_admin';
    const [searchParams, setSearchParams] = useSearchParams();
    const [from, setFrom] = useState(searchParams.get('from') || firstOfMonthYMD());
    const [to, setTo] = useState(searchParams.get('to') || todayYMD());

    useEffect(() => {
        const sp = new URLSearchParams(searchParams);
        sp.set('from', from);
        sp.set('to', to);
        setSearchParams(sp, { replace: true });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [from, to]);

    const q = useApiQuery(
        ['crm', 'dashboard', { from, to }],
        () => crmApi.dashboard({ from, to }),
        { refetchInterval: 60_000 },
    );
    const data = q.data;
    const busy = q.isFetching;
    const err = q.error;
    const load = q.refetch;
    const firstLoad = !data && !err;

    useEffect(() => { if (q.error) toast.error(q.error); }, [q.error]);

    const walkins = useWalkinMetrics({ from, to });
    const walkinRows = useMemo(() => walkinRowsById(walkins.data), [walkins.data]);
    const refreshAll = () => { load(); walkins.refetch(); };

    const kpis = data?.kpis || {};
    const branches = data?.branches || [];
    const rsos = useMemo(
        () => withoutAdminRso(data?.rsos || []),
        [data],
    );

    const branchPager = useClientPager(branches, { searchKeys: ['code', 'name'] });
    const rsoPager = useClientPager(rsos, { searchKeys: ['rso_name', 'rso_emp_code'] });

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

    const noDataCount = useMemo(
        () => branches.filter((row) => !known(row.walked_in) && !known(row.bills)).length,
        [branches],
    );

    const serverRsoTotals = data?.rso_totals ?? null;
    const rsoTotals = useMemo(() => {
        if (!rsoPager.qx && serverRsoTotals) {
            return {
                complete: true,
                customersFromServer: true,
                rsos: known(serverRsoTotals.rsos) ? Number(serverRsoTotals.rsos) : rsos.length,
                net: known(serverRsoTotals.net_value) ? Number(serverRsoTotals.net_value) : null,
                returns: known(serverRsoTotals.return_value) ? Number(serverRsoTotals.return_value) : null,
                bills: known(serverRsoTotals.bills) ? Number(serverRsoTotals.bills) : null,
                withRet: known(serverRsoTotals.bills_with_return) ? Number(serverRsoTotals.bills_with_return) : null,
                customers: known(serverRsoTotals.customers) ? Number(serverRsoTotals.customers) : null,
            };
        }
        const rows = rsoPager.qx ? rsoPager.filtered : rsos;
        const sumOf = (key) => {
            let total = null;
            for (const row of rows) if (known(row[key])) total = (total ?? 0) + Number(row[key]);
            return total;
        };
        return {
            complete: !rsoPager.qx,
            customersFromServer: false,
            rsos: rows.length,
            net: sumOf('net_value'),
            returns: sumOf('return_value'),
            bills: sumOf('bills'),
            withRet: sumOf('bills_with_return'),
            customers: null,
        };
    }, [serverRsoTotals, rsos, rsoPager.qx, rsoPager.filtered]);
    const rsoTotalGross = known(rsoTotals.net) && known(rsoTotals.returns) ? rsoTotals.net + rsoTotals.returns : null;
    const rsoTotalAvgTicket = known(rsoTotals.net) && known(rsoTotals.bills) && rsoTotals.bills > 0
        ? rsoTotals.net / rsoTotals.bills : null;
    const rsoTotalRetPct = pctOf(rsoTotals.returns, rsoTotalGross);
    const adminCounter = data?.rso_admin_counter ?? null;
    const adminExcludedNote = known(adminCounter?.net_value)
        ? ` · excludes ADMIN counter login (${moneyText(adminCounter.net_value)})`
        : '';

    const nonConversion = knownOr(kpis.non_conversion, coldOf(kpis.walked_in, kpis.converted));
    const conversionPct = knownOr(kpis.conversion_pct, pctOf(kpis.converted, kpis.walked_in));
    const returnPct = knownOr(kpis.return_pct, pctOf(kpis.return_value, kpis.gross_purchase_value));

    const funnelSegs = useMemo(() => [
        { key: 'bill', label: 'Bought (bill)', n: knownOr(kpis.bill_total, null) },
        { key: 'kitty', label: 'Kitty-only', n: knownOr(kpis.kitty_only, null) },
        { key: 'cold', label: 'Not converted', n: nonConversion },
    ], [kpis, nonConversion]);

    const rangeLabel = prettyRange(from, to);
    const walkinTotal = walkinTotalOf(walkins);

    const funnelItems = [
        {
            id: 'registered',
            title: REGISTERED_LABEL,
            figure: countText(kpis.walked_in),
            facts: [
                { k: 'Basis', v: 'CRM customer IDs created · not visits' },
                { k: 'Count', v: countText(kpis.walked_in) },
            ],
        },
        ...funnelSegs.map((s) => ({
            id: s.key,
            title: s.label,
            figure: countText(s.n),
            facts: [
                { k: 'Count', v: countText(s.n) },
                { k: 'Of registered', v: pctText(pctOf(s.n, kpis.walked_in)) },
            ],
        })),
    ];

    const branchItems = branchPager.pageRows.map((row) => {
        const code = row.code || '—';
        const label = row.name && row.name !== code
            ? row.name
            : (row.code || COVERAGE_LABEL[row.coverage_state] || code);
        const key = String(row.branch_id ?? `${row.coverage_state || 'showroom'}-${code}`);
        const registered = row.walked_in;
        const converted = row.converted;
        const cold = knownOr(row.non_conversion, coldOf(registered, converted));
        const convPct = knownOr(row.conversion_pct, pctOf(converted, registered));
        const retPct = knownOr(row.return_pct, pctOf(row.return_value, row.gross_value));
        const coverage = COVERAGE_LABEL[row.coverage_state] || 'Coverage not reported';
        const walkin = walkinShowroom(walkins, walkinRows, row.branch_id);
        return {
            id: key,
            title: label,
            meta: code,
            figure: money(row.net_value),
            facts: [
                { k: REGISTERED_LABEL, v: countText(registered) },
                { k: WALKIN_COLUMN_TITLE, v: walkin.value },
                { k: 'Converted', v: countText(converted) },
                { k: 'Conv %', v: pctText(convPct) },
                { k: 'Kitty', v: countText(row.kitty_count) },
                { k: 'Non-conversion', v: countText(cold) },
                { k: 'Bills', v: countText(row.bills) },
                { k: 'Net', v: money(row.net_value) },
                { k: 'Ret %', v: pctText(retPct) },
                { k: 'Coverage', v: coverage },
                { k: 'Gross purchase', v: money(row.gross_value) },
                { k: 'Return value', v: loss(row.return_value) },
                { k: 'Bills with return', v: countText(row.bills_with_return) },
                { k: 'Walk-in state', v: walkin.state },
            ],
            actions: canDrill ? (
                <Button
                    label="Open showroom purchase report"
                    variant="outline"
                    size="sm"
                    disabled={!row.branch_id}
                    onClick={() => navigate('/crm/customer-mis', {
                        state: {
                            customerMis: {
                                filters: { from, to, branchIds: [String(row.branch_id)], cohort: 'all', recency: 'all', q: '' },
                                page: 1,
                                showroomPage: 1,
                            },
                        },
                    })}
                />
            ) : undefined,
        };
    });

    if (branchPager.filtered.length > 0) {
        branchItems.push({
            id: 'branch-total',
            title: `Total · ${branchPager.filtered.length} showrooms`,
            figure: money(totals.net_value),
            facts: [
                { k: REGISTERED_LABEL, v: countText(totals.walked_in) },
                { k: WALKIN_COLUMN_TITLE, v: walkinTotal.value },
                { k: 'Converted', v: countText(totals.converted) },
                { k: 'Conv %', v: pctText(totalConvPct) },
                { k: 'Kitty', v: countText(totals.kitty_count) },
                { k: 'Non-conversion', v: countText(totalCold) },
                { k: 'Bills', v: countText(totals.bills) },
                { k: 'Net', v: money(totals.net_value) },
                { k: 'Ret %', v: pctText(totalRetPct) },
                { k: 'Walk-in total state', v: walkinTotal.state },
            ],
        });
    }

    const rsoItems = rsoPager.pageRows.map((row, index) => {
        const key = `${row.rso_name || '_'}-${row.rso_emp_code || index}`;
        const net = known(row.net_value) ? Number(row.net_value) : null;
        const returns = known(row.return_value) ? Number(row.return_value) : null;
        const bills = known(row.bills) ? Number(row.bills) : null;
        const customers = known(row.customers) ? Number(row.customers) : null;
        const withRet = known(row.bills_with_return) ? Number(row.bills_with_return) : null;
        const gross = net !== null && returns !== null ? net + returns : null;
        const avgTicket = net !== null && bills ? net / bills : null;
        const retPct = pctOf(returns, gross);
        return {
            id: key,
            title: row.rso_name || row.rso_emp_code || 'RSO',
            meta: row.rso_emp_code || '—',
            figure: money(net),
            facts: [
                { k: 'Net', v: money(net) },
                { k: 'Returns', v: loss(returns) },
                { k: 'Bills', v: countText(bills) },
                { k: 'With return', v: countText(withRet) },
                { k: 'Customers', v: countText(customers) },
                { k: 'Avg ticket', v: money(avgTicket) },
                { k: 'Ret %', v: pctText(retPct) },
                {
                    k: 'Avg bills/customer',
                    v: bills !== null && customers ? (bills / customers).toFixed(2) : NO_DATA,
                },
            ],
        };
    });

    if (rsoPager.filtered.length > 0) {
        rsoItems.push({
            id: 'rso-total',
            title: rsoTotals.complete
                ? `Total · ${fmtN(rsoTotals.rsos)} RSOs`
                : `Total of the ${fmtN(rsoTotals.rsos)} matching RSOs`,
            figure: money(rsoTotals.net),
            facts: [
                { k: 'Net', v: money(rsoTotals.net) },
                { k: 'Returns', v: loss(rsoTotals.returns) },
                { k: 'Bills', v: countText(rsoTotals.bills) },
                { k: 'With return', v: countText(rsoTotals.withRet) },
                {
                    k: 'Customers',
                    v: rsoTotals.customersFromServer ? countText(rsoTotals.customers) : NO_DATA,
                },
                { k: 'Avg ticket', v: money(rsoTotalAvgTicket) },
                { k: 'Ret %', v: pctText(rsoTotalRetPct) },
            ],
        });
    }

    return (
        <Surface>
            <div className="crx crm-dashboard-page" data-walkin-basis={WALKIN_BASIS}>
                <PageHeader
                    title="CRM Overview"
                    subtitle="Customer IDs registered, conversion, returns and showroom follow-up pulse."
                    primary={(
                        <Button
                            label={busy || walkins.isFetching ? 'Refreshing…' : 'Refresh'}
                            variant="secondary"
                            disabled={busy || walkins.isFetching}
                            onClick={refreshAll}
                        />
                    )}
                />

                <CrmToolbar
                    ariaLabel="CRM overview dates"
                    from={from}
                    to={to}
                    onFrom={(value) => setFrom(value || firstOfMonthYMD())}
                    onTo={(value) => setTo(value || todayYMD())}
                    search={branchPager.q}
                    onSearch={branchPager.setQ}
                    searchLabel="Search showrooms"
                    searchPlaceholder="Search showroom…"
                />

                <RegistrationBasisNote
                    basis={data?.basis}
                    subject={BASIS_SUBJECT}
                    walkinSentence={walkinBasisSentence(walkins)}
                />

                {err && (
                    <Banner
                        tone="danger"
                        title="CRM overview could not load"
                        body={String(err)}
                        action={<Button label="Retry" variant="ghost" onClick={load} />}
                    />
                )}

                {!err && (
                    <>
                        <div className="ax-field-grid">
                            {firstLoad ? <SkeletonRows count={7} /> : (
                                <>
                                    <Stat
                                        label={REGISTERED_LABEL}
                                        value={countText(kpis.walked_in)}
                                        missing={!known(kpis.walked_in) ? MISSING.noData : undefined}
                                        caption="CRM customer IDs created · not visits"
                                    />
                                    {/* Beside the customer-ID figure, never added to it (U260). */}
                                    <WalkinKpiCard query={walkins} />
                                    <Stat
                                        label="Converted"
                                        value={countText(kpis.converted)}
                                        missing={!known(kpis.converted) ? MISSING.noData : undefined}
                                        caption={known(kpis.converted)
                                            ? `${pctText(conversionPct)} · ${countText(kpis.bill_total)} bill · ${countText(kpis.kitty_total)} kitty`
                                            : NO_DATA}
                                    />
                                    <Stat
                                        label="Kitty"
                                        value={countText(kpis.kitty_total)}
                                        missing={!known(kpis.kitty_total) ? MISSING.noData : undefined}
                                        caption={known(kpis.kitty_total)
                                            ? `${countText(kpis.kitty_only)} kitty-only · ${countText(kpis.bill_and_kitty)} also bought`
                                            : NO_DATA}
                                    />
                                    <Stat
                                        label="Non-conversion"
                                        value={countText(nonConversion)}
                                        missing={!known(nonConversion) ? MISSING.noData : undefined}
                                        caption="cold leads needing follow-up"
                                    />
                                    <Stat
                                        label="Net Purchase"
                                        value={money(kpis.net_purchase_value)}
                                        missing={!known(kpis.net_purchase_value) ? MISSING.noData : undefined}
                                        caption={`gross ${moneyText(kpis.gross_purchase_value)} · ${countText(kpis.bills)} bills`}
                                    />
                                    <Stat
                                        label="Return Value"
                                        value={loss(kpis.return_value)}
                                        missing={!known(kpis.return_value) ? MISSING.noData : undefined}
                                        caption={`${returnPct === null ? `Return rate ${NO_DATA}` : `${returnPct.toFixed(1)}% of gross`} · ${countText(kpis.bills_with_return)} bills`}
                                    />
                                </>
                            )}
                        </div>

                        <Section
                            id="crx-funnel"
                            title="Registration-to-purchase funnel"
                            sub={rangeLabel}
                            loading={firstLoad}
                            actions={canDrill ? (
                                <Button
                                    label="Open non-conversion list"
                                    variant="outline"
                                    size="sm"
                                    onClick={() => navigate('/crm/non-conversion')}
                                />
                            ) : undefined}
                        >
                            <RecordList items={funnelItems} />
                        </Section>

                        <Section
                            id="crx-showrooms"
                            title="Showroom Pulse"
                            sub={firstLoad ? rangeLabel : branchPager.qx
                                ? `${branchPager.filtered.length} of ${branchPager.total} matching “${branchPager.q}” · ${rangeLabel}`
                                : `${branches.length} showrooms${noDataCount ? ` · ${noDataCount} with no data` : ''} · ${rangeLabel}`}
                            loading={firstLoad}
                            empty={!firstLoad && !branchPager.filtered.length}
                            emptyTitle={branchPager.qx ? 'No matching showroom' : 'No showroom data'}
                            emptyBody={branchPager.qx
                                ? `No showroom matches “${branchPager.q}”.`
                                : 'No showroom CRM data for this window.'}
                        >
                            <div id="crx-showrooms-table" className={busy ? 'is-busy' : undefined}>
                                <RecordList items={branchItems} />
                                {branchPager.filteredTotal ? (
                                    <Pager
                                        page={branchPager.page}
                                        pages={branchPager.pages}
                                        records={branchPager.filteredTotal}
                                        onGo={branchPager.setPage}
                                    />
                                ) : null}
                            </div>
                        </Section>

                        <Section
                            id="crx-rsos"
                            title="RSO Pulse"
                            sub={firstLoad ? 'by emp code' : rsoPager.qx
                                ? `${rsoPager.filtered.length} of ${rsoPager.total} matching “${rsoPager.q}” · by emp code`
                                : `Every RSO who billed in this window · ${rsos.length} RSOs · by emp code${adminExcludedNote}`}
                            loading={firstLoad}
                            empty={!firstLoad && !rsoPager.filtered.length}
                            emptyTitle={rsoPager.qx ? 'No matching RSO' : 'No RSO data'}
                            emptyBody={rsoPager.qx
                                ? `No RSO matches “${rsoPager.q}”.`
                                : 'No RSO CRM data for this window.'}
                            actions={rsoPager.total > 0 ? (
                                <SearchField
                                    label="Search RSOs"
                                    value={rsoPager.q}
                                    onChange={rsoPager.setQ}
                                    placeholder="Search RSO…"
                                />
                            ) : undefined}
                        >
                            <div id="crx-rsos-table" className={busy ? 'is-busy' : undefined}>
                                <RecordList items={rsoItems} />
                                {rsoPager.filteredTotal ? (
                                    <Pager
                                        page={rsoPager.page}
                                        pages={rsoPager.pages}
                                        records={rsoPager.filteredTotal}
                                        onGo={rsoPager.setPage}
                                    />
                                ) : null}
                            </div>
                        </Section>
                    </>
                )}
            </div>
        </Surface>
    );
}
