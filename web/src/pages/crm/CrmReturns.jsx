/* CRM Returns Analysis — wapas kaun laata hai, kitna.
 *
 * Answers, in order: kitne bills pe return aaya (partial/full), kitna
 * paisa wapas gaya, net kya bacha, kitne customer returner hain — fir
 * top returners (drill = Customer 360) aur full-bill returns.
 *
 * Data: /crm/returns (kpis + top_returners + full_bill_returns),
 * branch-scoped server-side. Return value = gross − net (the
 * v_bill_net sign-bug workaround lives in the backend, not here).
 *
 * UI contract: .sov toolbar/tables + master KpiCard/SectionCard. Each
 * section owns its loading, error and stale state (OQ-18): table-row
 * skeletons on first load, never a page loader. Styles: styles/crm-pages.css.
 *
 * Missing is not zero (W5-09, U241): the backend sends null for a KPI it
 * could not work out (crmInsights.service.js returns summary) and for
 * full_bill_pagination.largest_return. Every such figure reads "No data" —
 * never ₹0, 0 or 0.0%. A real 0 still reads 0.
 */

import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { crmApi } from '../../api/crm.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { AppPagination, SectionCard as Section } from '../../components/shared/index.js';
import { IconReceipt, IconReturn, IconRupee, IconUsers } from '../../components/ui/Icons.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import {
    CrmToolbar, CrmKpiCard, CrmEmptyState,
    ShareBar, RsoCell, SoftChip,
    firstOfMonthYMD, todayYMD,
    fmtN, fmtRs, fmtRsFull, fmtRsLoss, safePct, pctStr, formatDate, isKnownNumber,
    NO_DATA, countText, pctText,
} from './components/CrmShared.jsx';
import '../../styles/crm-pages.css';

/* ─── Missing-data presentation (same rule as CrmDashboard) ───────────
   NO_DATA, countText and pctText come from CrmShared.jsx, as they do on the
   three pages U261 covered (CLEANUP-R3-G7-FU3); only the money forms this page
   alone needs stay local. All of them follow the same rule: a figure the API
   did not send reads NO_DATA, never 0. */

const moneyText  = (value) => (isKnownNumber(value) ? fmtRs(value) : NO_DATA);
const moneyTitle = (value) => (isKnownNumber(value) ? fmtRsFull(value) : NO_DATA);
const lossText   = (value) => (isKnownNumber(value) ? fmtRsLoss(value) : NO_DATA);

export default function CrmReturns() {
    usePageHeaderSet({
        label: 'CRM',
        title: 'Returns Analysis',
        tag: 'Customer return behavior, full-bill returns and net impact.',
    });

    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const [from, setFrom] = useState(searchParams.get('from') || firstOfMonthYMD());
    const [to, setTo] = useState(searchParams.get('to') || todayYMD());
    const [page, setPage] = useState(() => Math.max(1, Math.trunc(Number(searchParams.get('page')) || 1)));

    const updateFrom = (value) => { setFrom(value); setPage(1); };
    const updateTo = (value) => { setTo(value); setPage(1); };

    useEffect(() => {
        const sp = new URLSearchParams(searchParams);
        sp.set('from', from);
        sp.set('to', to);
        sp.set('page', String(page));
        setSearchParams(sp, { replace: true });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [from, to, page]);

    /* React Query: cached 60s, instant on revisit. Key varies by range so each
       window caches independently. (No mutations on this page → no invalidate.) */
    const q = useApiQuery(
        ['crm', 'returns', { from, to, page, perPage: PAGINATION_PAGE_SIZE }],
        () => crmApi.returns({ from, to, page, perPage: PAGINATION_PAGE_SIZE }),
        { placeholderData: (prev) => prev },
    );
    const data = q.data;
    const busy = q.isFetching;
    const err  = q.error;
    const load = q.refetch;

    /* Surface load failures the way the old loader did (toast on error). */
    useEffect(() => { if (q.error) toast.error(q.error); }, [q.error]);

    /* ── derived ── */
    const kpis = data?.kpis || {};
    const top = data?.top_returners || [];
    const full = data?.full_bill_returns || [];
    const fullPagination = data?.full_bill_pagination;
    const fullTotal = Number(fullPagination?.total) || 0;
    const fullPages = fullTotal > 0
        ? Math.max(1, Number(fullPagination?.pages) || Math.ceil(fullTotal / PAGINATION_PAGE_SIZE))
        : 0;

    useEffect(() => {
        if (!data || q.isFetching) return;
        const responsePage = Math.max(1, Math.trunc(Number(fullPagination?.page) || page));
        const nextPage = Math.min(responsePage, fullPages || 1);
        if (page !== nextPage) setPage(nextPage);
    }, [data, fullPagination?.page, fullPages, page, q.isFetching]);

    const maxReturner = useMemo(
        () => Math.max(1, ...top.map((r) => Number(r.total_return_value) || 0)),
        [top],
    );
    /* Known only when every listed returner's value is known; an empty list
       has no returned value to show (never ₹0). */
    const topReturnTotal = useMemo(
        () => (top.length && top.every((row) => isKnownNumber(row.total_return_value))
            ? top.reduce((a, row) => a + Number(row.total_return_value), 0)
            : null),
        [top],
    );
    /* unique_customer_id carries a slash — splat route takes it RAW. */
    const openCustomer = (id) => navigate(`/crm/customer/${id}`);

    const rangeLabel = `${formatDate(from)} → ${formatDate(to)}`;

    /* GAP-04 (owner decision 20-Sep-2026, batch 14): this table is a capped
       LEADERBOARD, not the returner register, so it must never be captioned or
       totalled as if it held every returner — the Returners KPI a few
       centimetres above it counts them all. The server states the cap
       (top_returners_limit); when the window has fewer returners than the cap
       nothing is hidden and the sub-line says so plainly. The money figure is
       always named as "returned by these N", never as the window's return
       value, which the Return Value card already carries. */
    const topLimit = Number(data?.top_returners_limit) || 0;
    const capped = topLimit > 0 && top.length >= topLimit;
    const returnersSub = !data ? rangeLabel : (() => {
        const shown = fmtN(top.length);
        const head = capped
            ? `Top ${shown} of ${countText(kpis.returners)} returners`
            : `${shown} returners`;
        const money = top.length ? ` · ${moneyText(topReturnTotal)} returned by these ${shown}` : '';
        return `${head}${money} · ${rangeLabel}`;
    })();


    /* ── render ── */
    return (
        <div className="page crx crm-returns-page">

            <CrmToolbar
                from={from} to={to} onFrom={updateFrom} onTo={updateTo}
                onRefresh={load} busy={busy}
                ariaLabel="Returns window"
            />

            {/* ── KPI row — the return verdict. Each card waits on its own
                (OQ-18): skeletons on first load, never a figure. A failed
                first read leaves the sections' error and retry instead. ── */}
            {(data || !err) && (
            <div className="sov-kpis">
                <CrmKpiCard
                    loading={!data}
                    accent="amber"
                    icon={<IconReceipt size={16} />}
                    label="Bills with Return"
                    value={countText(kpis.bills_with_return)}
                    sub={`${countText(kpis.bills_partial_return)} partial · ${countText(kpis.bills_fully_returned)} full`}
                />
                <CrmKpiCard
                    loading={!data}
                    accent="rose"
                    icon={<IconReturn size={16} />}
                    label="Return Value"
                    value={lossText(kpis.return_value)}
                    title={moneyTitle(kpis.return_value)}
                    sub={isKnownNumber(kpis.return_pct)
                        ? `${pctText(kpis.return_pct)} of gross ${moneyText(kpis.gross_value)}`
                        : `Return rate ${NO_DATA} · gross ${moneyText(kpis.gross_value)}`}
                />
                <CrmKpiCard
                    loading={!data}
                    accent="emerald"
                    icon={<IconRupee size={16} />}
                    label="Net After Returns"
                    value={moneyText(kpis.net_value)}
                    title={moneyTitle(kpis.net_value)}
                    sub="gross minus return value"
                />
                <CrmKpiCard
                    loading={!data}
                    accent="indigo"
                    icon={<IconUsers size={16} />}
                    label="Returners"
                    value={countText(kpis.returners)}
                    sub={isKnownNumber(kpis.full_returners) ? `${fmtN(kpis.full_returners)} returned a whole bill` : `Whole-bill returners ${NO_DATA}`}
                />
            </div>
            )}

            {/* ── Top returners (row click = Customer 360) ── */}
            <Section
                id="crx-returners"
                loading={!data && !err} skeletonRows={8}
                error={!data ? err : null} errorTitle="Top returners could not load"
                backgroundError={data && err ? err : null} onRetry={load} retrying={busy}
                title="Top Returners"
                sub={returnersSub}
            >
                {data && (
                <div className={`sov-table sov-table--returners ${busy ? 'is-busy' : ''}`} role="table" aria-label="Top returners">
                    <div className="sov-tr sov-tr--head" role="row">
                        <span role="columnheader">Customer</span>
                        <span role="columnheader" className="hide-md">Branch</span>
                        <span role="columnheader" className="num hide-sm">Bills</span>
                        <span role="columnheader" className="num">Ret bills</span>
                        <span role="columnheader" className="num hide-md">Ret-bill %</span>
                        <span role="columnheader" className="num hide-sm">Lifetime net</span>
                        <span role="columnheader" className="num">Return value</span>
                    </div>

                    {top.map((row) => {
                        const returnValue = Number(row.total_return_value) || 0;
                        const lifetimeNet = Number(row.lifetime_net_purchase) || 0;
                        const totalBills = Number(row.total_bills) || 0;
                        const returnBills = Number(row.return_bills) || 0;
                        return (
                            <button
                                type="button"
                                key={row.unique_customer_id}
                                className="sov-tr sov-tr--click"
                                role="row"
                                onClick={() => openCustomer(row.unique_customer_id)}
                                title={`Open customer ${row.customer_id || ''} profile`}
                            >
                                <span className="sov-entity" role="cell">
                                    <SoftChip>{row.customer_id || '—'}</SoftChip>
                                    <span className="sov-entity__name">{row.customer_name || 'Customer'}</span>
                                </span>
                                <span className="hide-md" role="cell">
                                    <span className="sov-code">{row.branch_code || '—'}</span>
                                </span>
                                <span className="num hide-sm" role="cell">{fmtN(totalBills)}</span>
                                <span className="num" role="cell">{fmtN(returnBills)}</span>
                                <span className="num hide-md" role="cell">{pctStr(returnBills, totalBills)}</span>
                                <span className="num hide-sm" role="cell" title={fmtRsFull(lifetimeNet)}>{fmtRs(lifetimeNet)}</span>
                                <span className="num strong crx-neg" role="cell" title={fmtRsFull(returnValue)}>
                                    <ShareBar pct={safePct(returnValue, maxReturner)} />
                                    {fmtRsLoss(returnValue)}
                                </span>
                            </button>
                        );
                    })}

                    {!top.length && <CrmEmptyState>No returns in this window.</CrmEmptyState>}
                </div>
                )}
            </Section>

            {/* ── Full-bill returns ── */}
            <Section
                id="crx-fullreturns"
                loading={!data && !err} skeletonRows={8}
                error={!data ? err : null} errorTitle="Full-bill returns could not load"
                backgroundError={data && err ? err : null} onRetry={load} retrying={busy}
                title="Full-Bill Returns"
                sub={data
                    ? `${fmtN(fullTotal)} bills${fullTotal ? ` · largest ${moneyText(fullPagination?.largest_return)}` : ''}`
                    : undefined}
                /* No pager until the first answer: never "Records: 0" while loading. */
                footer={data ? (
                    <AppPagination
                        page={page}
                        pageCount={fullPages}
                        totalRecords={fullTotal}
                        onChange={setPage}
                        loading={busy}
                        ariaControls="crx-fullreturns-list"
                        ariaLabel="Full-bill returns pagination"
                    />
                ) : undefined}
            >
                {/* GAP-05 made this a horizontal scroll container at <=760px, and every
                    cell in its rows is a plain <span>, so it has no focusable descendant:
                    without a tabindex a keyboard user on a narrow window cannot scroll it
                    and cannot reach the Return column (axe scrollable-region-focusable,
                    WCAG 2.1.1). role="table" + aria-label already name it. */}
                {data && (
                <div id="crx-fullreturns-list" tabIndex={0} className={`sov-table sov-table--fullreturns ${busy ? 'is-busy' : ''}`} role="table" aria-label="Full-bill returns">
                    <div className="sov-tr sov-tr--head" role="row">
                        <span role="columnheader">Bill</span>
                        <span role="columnheader">Date</span>
                        <span role="columnheader">Customer</span>
                        <span role="columnheader" className="hide-sm">Branch</span>
                        <span role="columnheader" className="hide-md">RSO</span>
                        <span role="columnheader" className="num hide-sm">Gross</span>
                        <span role="columnheader" className="num">Return</span>
                    </div>

                    {full.map((row) => {
                        const gross = Number(row.gross_amt) || 0;
                        const returnAmt = Number(row.return_amt) || 0;
                        return (
                            <div key={row.unique_bill_id} className="sov-tr" role="row">
                                <span role="cell">
                                    <SoftChip title={`Bill ${row.invoice_no || ''}`}>{row.invoice_no || '—'}</SoftChip>
                                </span>
                                <span className="crx-plain" role="cell">{formatDate(row.bill_first_date)}</span>
                                <span className="sov-entity" role="cell">
                                    <SoftChip title="Customer ID">{row.customer_id || '—'}</SoftChip>
                                    <span className="sov-entity__name">{row.customer_name || 'Customer'}</span>
                                </span>
                                <span className="hide-sm" role="cell">
                                    <span className="sov-code">{row.branch_code || '—'}</span>
                                </span>
                                <span className="hide-md" role="cell">
                                    <RsoCell raw={row.rso_name} />
                                </span>
                                <span className="num hide-sm" role="cell" title={fmtRsFull(gross)}>{fmtRs(gross)}</span>
                                <span className="num strong crx-neg" role="cell" title={fmtRsFull(returnAmt)}>{fmtRsLoss(returnAmt)}</span>
                            </div>
                        );
                    })}

                    {!full.length && <CrmEmptyState>No full-bill returns in this window.</CrmEmptyState>}
                </div>
                )}
            </Section>
        </div>
    );
}
