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
 * UI contract: .sov toolbar/tables + master KpiCard/SectionCard, ONE
 * BrandLoader gated on data EXISTENCE. Styles: styles/crm-pages.css.
 */

import { AppButton } from '../../components/shared/AppButton.jsx';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { crmApi } from '../../api/crm.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { AppPagination, BrandLoader, SectionCard as Section } from '../../components/shared/index.js';
import { IconReceipt, IconReturn, IconRupee, IconUsers } from '../../components/ui/Icons.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import {
    CrmToolbar, CrmKpiCard, CrmErrorBanner, CrmStaleNotice, CrmEmptyState,
    ShareBar, RsoCell, SoftChip,
    firstOfMonthYMD, todayYMD,
    fmtN, fmtRs, fmtRsFull, fmtRsLoss, safePct, pctStr, formatDate,
} from './components/CrmShared.jsx';
import '../../styles/crm-pages.css';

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
    const stale = q.backgroundError;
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
    const topReturnTotal = useMemo(
        () => top.reduce((a, row) => a + (Number(row.total_return_value) || 0), 0),
        [top],
    );

    /* unique_customer_id carries a slash — splat route takes it RAW. */
    const openCustomer = (id) => navigate(`/crm/customer/${id}`);

    const rangeLabel = `${formatDate(from)} → ${formatDate(to)}`;

    /* ── render ── */
    return (
        <div className="page crx crm-returns-page">

            <CrmToolbar
                from={from} to={to} onFrom={updateFrom} onTo={updateTo}
                onRefresh={load} busy={busy}
                ariaLabel="Returns window"
            />

            {data && (

            <>
            {/* ── KPI row — the return verdict ── */}
            <div className="sov-kpis">
                <CrmKpiCard
                    accent="amber"
                    icon={<IconReceipt size={16} />}
                    label="Bills with Return"
                    value={fmtN(kpis.bills_with_return)}
                    sub={`${fmtN(kpis.bills_partial_return)} partial · ${fmtN(kpis.bills_fully_returned)} full`}
                />
                <CrmKpiCard
                    accent="rose"
                    icon={<IconReturn size={16} />}
                    label="Return Value"
                    value={fmtRsLoss(kpis.return_value)}
                    title={fmtRsFull(kpis.return_value)}
                    sub={`${Number(kpis.return_pct || 0).toFixed(1)}% of gross ${fmtRs(kpis.gross_value)}`}
                />
                <CrmKpiCard
                    accent="emerald"
                    icon={<IconRupee size={16} />}
                    label="Net After Returns"
                    value={fmtRs(kpis.net_value)}
                    title={fmtRsFull(kpis.net_value)}
                    sub="gross minus return value"
                />
                <CrmKpiCard
                    accent="indigo"
                    icon={<IconUsers size={16} />}
                    label="Returners"
                    value={fmtN(kpis.returners)}
                    sub={`${fmtN(kpis.full_returners)} returned a whole bill`}
                />
            </div>

            {/* ── Top returners (row click = Customer 360) ── */}
            <Section
                id="crx-returners"
                title="Top Returners"
                sub={`${fmtN(top.length)} customers · ${fmtRs(topReturnTotal)} returned · ${rangeLabel}`}
            >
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
                            <AppButton variant="ghost" size="sm" contentLayout="grid"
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
                            </AppButton>
                        );
                    })}

                    {!top.length && <CrmEmptyState>No returns in this window.</CrmEmptyState>}
                </div>
            </Section>
            </>
            )}

            {/* ── Full-bill returns ── */}
            <Section
                id="crx-fullreturns"
                title="Full-Bill Returns"
                sub={`${fmtN(fullTotal)} bills${fullTotal ? ` · largest ${fmtRs(fullPagination?.largest_return)}` : ''}`}
                footer={(
                    <AppPagination
                        page={page}
                        pageCount={data ? fullPages : 0}
                        totalRecords={data ? fullTotal : 0}
                        onChange={setPage}
                        loading={busy}
                        ariaControls="crx-fullreturns-list"
                        ariaLabel="Full-bill returns pagination"
                    />
                )}
            >
                {err && <CrmErrorBanner message={err} onRetry={load} />}
                {stale && !err && <CrmStaleNotice message={stale} onRetry={load} busy={busy} />}
                {!data ? (
                    !err && <BrandLoader label="Loading returns analysis…" className="sov-pageloader" />
                ) : (
                <div id="crx-fullreturns-list" className={`sov-table sov-table--fullreturns ${busy ? 'is-busy' : ''}`} role="table" aria-label="Full-bill returns">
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
