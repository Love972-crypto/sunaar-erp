/* CRM Returns Analysis — Anvatrix lists. Same returns APIs; missing stays words. */

import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { crmApi } from '../../api/crm.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { Surface, PageHeader } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows, Stat } from '../../anvatrix/Data.jsx';
import { MISSING } from '../../anvatrix/format.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import {
    CrmToolbar,
    firstOfMonthYMD, todayYMD,
    fmtN, fmtRs, fmtRsFull, fmtRsLoss, safePct, pctStr, formatDate, isKnownNumber,
    NO_DATA, countText, pctText,
} from './components/CrmShared.jsx';

const moneyText = (value) => (isKnownNumber(value) ? fmtRs(value) : NO_DATA);
const moneyTitle = (value) => (isKnownNumber(value) ? fmtRsFull(value) : NO_DATA);
const lossText = (value) => (isKnownNumber(value) ? fmtRsLoss(value) : NO_DATA);

function Section({ id, title, sub, children, loading, empty, emptyTitle, emptyBody, actions }) {
    return (
        <section className="ax-section" id={id} aria-label={title}>
            <div className="ax-pagehead" style={{ marginBottom: 'var(--space-2)' }}>
                <div>
                    <h2 className="ax-section-title">{title}</h2>
                    {sub ? <p className="ax-section-sub">{sub}</p> : null}
                </div>
                {actions ? <div className="ax-pagehead-actions">{actions}</div> : null}
            </div>
            {loading ? <SkeletonRows count={6} /> : null}
            {!loading && empty ? <EmptyState title={emptyTitle} body={emptyBody} /> : null}
            {!loading && !empty ? children : null}
        </section>
    );
}

export default function CrmReturns() {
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

    const q = useApiQuery(
        ['crm', 'returns', { from, to, page, perPage: PAGINATION_PAGE_SIZE }],
        () => crmApi.returns({ from, to, page, perPage: PAGINATION_PAGE_SIZE }),
        { placeholderData: (prev) => prev },
    );
    const data = q.data;
    const busy = q.isFetching;
    const err = q.error;
    const load = q.refetch;

    useEffect(() => { if (q.error) toast.error(q.error); }, [q.error]);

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
        () => (top.length && top.every((row) => isKnownNumber(row.total_return_value))
            ? top.reduce((a, row) => a + Number(row.total_return_value), 0)
            : null),
        [top],
    );
    const openCustomer = (id) => navigate(`/crm/customer/${id}`);

    const rangeLabel = `${formatDate(from)} → ${formatDate(to)}`;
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

    const returnerItems = top.map((row) => {
        const returnValue = Number(row.total_return_value) || 0;
        const lifetimeNet = Number(row.lifetime_net_purchase) || 0;
        const totalBills = Number(row.total_bills) || 0;
        const returnBills = Number(row.return_bills) || 0;
        return {
            id: row.unique_customer_id,
            title: row.customer_name || 'Customer',
            meta: `${row.customer_id || '—'} · ${row.branch_code || '—'}`,
            figure: lossText(returnValue),
            facts: [
                { k: 'Bills', v: fmtN(totalBills) },
                { k: 'Return bills', v: fmtN(returnBills) },
                { k: 'Return-bill %', v: pctStr(returnBills, totalBills) },
                { k: 'Lifetime net', v: fmtRs(lifetimeNet) },
                { k: 'Return value', v: lossText(returnValue) },
                { k: 'Share of largest returner', v: `${safePct(returnValue, maxReturner).toFixed(1)}%` },
            ],
            actions: (
                <Button
                    label="Open customer"
                    variant="outline"
                    size="sm"
                    onClick={() => openCustomer(row.unique_customer_id)}
                />
            ),
        };
    });

    const fullItems = full.map((row) => {
        const gross = Number(row.gross_amt) || 0;
        const returnAmt = Number(row.return_amt) || 0;
        return {
            id: row.unique_bill_id,
            title: row.invoice_no || '—',
            meta: `${formatDate(row.bill_first_date)} · ${row.customer_name || 'Customer'}`,
            figure: lossText(returnAmt),
            facts: [
                { k: 'Customer ID', v: row.customer_id || '—' },
                { k: 'Showroom', v: row.branch_code || '—' },
                { k: 'RSO', v: row.rso_name || '—' },
                { k: 'Gross', v: fmtRs(gross) },
                { k: 'Return', v: lossText(returnAmt) },
            ],
        };
    });

    return (
        <Surface>
            <div className="crx crm-returns-page">
                <PageHeader
                    title="Returns Analysis"
                    subtitle="Customer return behavior, full-bill returns and net impact."
                    primary={(
                        <Button
                            label={busy ? 'Refreshing…' : 'Refresh'}
                            variant="secondary"
                            disabled={busy}
                            onClick={load}
                        />
                    )}
                />

                <CrmToolbar
                    ariaLabel="Returns dates"
                    from={from}
                    to={to}
                    onFrom={(value) => updateFrom(value || firstOfMonthYMD())}
                    onTo={(value) => updateTo(value || todayYMD())}
                />

                {err && !data && (
                    <Banner
                        tone="danger"
                        title="Returns could not load"
                        body={String(err)}
                        action={<Button label="Retry" variant="ghost" onClick={load} />}
                    />
                )}

                {(data || !err) && (
                    <div className="ax-field-grid">
                        {!data ? <SkeletonRows count={4} /> : (
                            <>
                                <Stat
                                    label="Bills with Return"
                                    value={countText(kpis.bills_with_return)}
                                    missing={!isKnownNumber(kpis.bills_with_return) ? MISSING.noData : undefined}
                                    caption={`${countText(kpis.bills_partial_return)} partial · ${countText(kpis.bills_fully_returned)} full`}
                                />
                                <Stat
                                    label="Return Value"
                                    value={lossText(kpis.return_value)}
                                    missing={!isKnownNumber(kpis.return_value) ? MISSING.noData : undefined}
                                    caption={isKnownNumber(kpis.return_pct)
                                        ? `${pctText(kpis.return_pct)} of gross ${moneyText(kpis.gross_value)}`
                                        : `Return rate ${NO_DATA} · gross ${moneyText(kpis.gross_value)}`}
                                />
                                <Stat
                                    label="Net After Returns"
                                    value={moneyText(kpis.net_value)}
                                    missing={!isKnownNumber(kpis.net_value) ? MISSING.noData : undefined}
                                    caption="gross minus return value"
                                />
                                <Stat
                                    label="Returners"
                                    value={countText(kpis.returners)}
                                    missing={!isKnownNumber(kpis.returners) ? MISSING.noData : undefined}
                                    caption={isKnownNumber(kpis.full_returners) ? `${fmtN(kpis.full_returners)} returned a whole bill` : `Whole-bill returners ${NO_DATA}`}
                                />
                            </>
                        )}
                    </div>
                )}

                <Section
                    id="crx-returners"
                    title="Top Returners"
                    sub={returnersSub}
                    loading={!data && !err}
                    empty={Boolean(data) && !top.length}
                    emptyTitle="No returns in this window"
                    emptyBody="No returners were observed for this selection."
                >
                    {data && err ? (
                        <Banner title="Refresh failed" body="Previously loaded returners remain visible." action={<Button label="Retry" variant="ghost" onClick={load} />} />
                    ) : null}
                    {returnerItems.length ? <RecordList items={returnerItems} /> : null}
                </Section>

                <Section
                    id="crx-fullreturns"
                    title="Full-Bill Returns"
                    sub={data
                        ? `${fmtN(fullTotal)} bills${fullTotal ? ` · largest ${moneyText(fullPagination?.largest_return)}` : ''}`
                        : undefined}
                    loading={!data && !err}
                    empty={Boolean(data) && !full.length}
                    emptyTitle="No full-bill returns"
                    emptyBody="No full-bill returns in this window."
                >
                    {data && err ? (
                        <Banner title="Refresh failed" body="Previously loaded full-bill returns remain visible." action={<Button label="Retry" variant="ghost" onClick={load} />} />
                    ) : null}
                    {fullItems.length ? (
                        <>
                            <RecordList items={fullItems} />
                            <Pager
                                page={page}
                                pages={Math.max(1, fullPages)}
                                records={fullTotal}
                                onGo={setPage}
                            />
                        </>
                    ) : null}
                </Section>
            </div>
        </Surface>
    );
}
