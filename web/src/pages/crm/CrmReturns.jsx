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

import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { crmApi } from '../../api/crm.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { BrandLoader, SectionCard as Section } from '../../components/shared/index.js';
import { IconReceipt, IconReturn, IconRupee, IconUsers } from '../../components/ui/Icons.jsx';
import {
    CrmToolbar, CrmKpiCard, CrmErrorBanner, CrmEmptyState,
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
    const [data, setData] = useState(null);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState(null);

    useEffect(() => {
        const sp = new URLSearchParams(searchParams);
        sp.set('from', from);
        sp.set('to', to);
        setSearchParams(sp, { replace: true });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [from, to]);

    const load = async () => {
        setBusy(true);
        setErr(null);
        try {
            const d = await crmApi.returns({ from, to });
            setData(d);
        } catch (e) {
            const message = getApiErrorMessage(e, 'Could not load returns analysis.');
            setErr(message);
            toast.error(message);
        } finally {
            setBusy(false);
        }
    };

    useEffect(() => {
        load();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [from, to]);

    /* ── derived ── */
    const kpis = data?.kpis || {};
    const top = data?.top_returners || [];
    const full = data?.full_bill_returns || [];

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
                from={from} to={to} onFrom={setFrom} onTo={setTo}
                onRefresh={load} busy={busy}
                ariaLabel="Returns window"
            />

            {err && <CrmErrorBanner message={err} onRetry={load} />}

            {/* ONE Brand loader until data EXISTS — gating on `busy`
               flashes zero KPIs on the first paint. */}
            {!data ? (
                !err && <BrandLoader label="Loading returns analysis…" className="sov-pageloader" />
            ) : (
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
            </Section>

            {/* ── Full-bill returns ── */}
            <Section
                id="crx-fullreturns"
                title="Full-Bill Returns"
                sub={`${fmtN(full.length)} bills${full.length ? ` · largest ${fmtRs(Math.max(...full.map((row) => Number(row.return_amt) || 0)))}` : ''}`}
            >
                <div className={`sov-table sov-table--fullreturns ${busy ? 'is-busy' : ''}`} role="table" aria-label="Full-bill returns">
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
            </Section>
            </>
            )}
        </div>
    );
}
