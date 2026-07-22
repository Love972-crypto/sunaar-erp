/* Customer 360 — ek customer ki poori kahani.
 *
 * Identity (mobile/email/RSO/walk-in), lifetime money (gross → returns
 * → net), category mix, fir har bill ka detail + payment-mode split.
 *
 * Data: /crm/customer/:uniqueCustomerId where the id is the RAW
 * "branch_id/customer_id" splat (slashes intact — never encode the
 * route param when linking here).
 *
 * UI contract: .sov toolbar/tables + master KpiCard/SectionCard, ONE
 * BrandLoader gated on data EXISTENCE, state reset on param change
 * (mounted component switching customers must re-fire the loader).
 * Styles: styles/crm-pages.css.
 */

import { Fragment, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { crmApi } from '../../api/crm.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { BrandLoader, SectionCard as Section, AppPagination } from '../../components/shared/index.js';
import { useClientPager } from '../../components/shared/useClientPager.js';
import { IconArrowL, IconRefresh, IconReceipt, IconReports, IconReturn, IconRupee } from '../../components/ui/Icons.jsx';
import {
    CrmKpiCard, CrmErrorBanner, CrmEmptyState,
    CrmMetrics, CrmBars, ChevCell, SoftChip, RsoCell,
    TONES, CATS,
    fmtN, fmtRs, fmtRsFull, fmtRsLoss, safePct, pctStr, formatDate,
} from './components/CrmShared.jsx';
import '../../styles/crm-pages.css';

const PAYMENT_MODES = [
    { key: 'cash', label: 'Cash' },
    { key: 'cc', label: 'CC' },
    { key: 'cheque', label: 'Cheque' },
    { key: 'cn', label: 'CN' },
    { key: 'neft', label: 'NEFT' },
    { key: 'upi', label: 'UPI' },
    { key: 'app', label: 'App' },
    { key: 'adv', label: 'Advance' },
    { key: 'bok', label: 'Booking' },
    { key: 'gep', label: 'GEP' },
    { key: 'sls', label: 'SLS' },
    { key: 'credit', label: 'Credit' },
];

const MODE_TONES = { cash: TONES.emerald, upi: TONES.sky, cc: TONES.indigo, credit: TONES.rose };

const billStatus = (bill) => {
    if (bill.sale_fully_returned) return { label: 'Full return', cls: 'crx-pill--full' };
    if (bill.is_partial_return) return { label: 'Partial', cls: 'crx-pill--partial' };
    return { label: 'Closed', cls: 'crx-pill--closed' };
};

export default function Customer360() {
    const navigate = useNavigate();
    const params = useParams();
    const uniqueCustomerId = params['*'] || '';
    const [openBills, setOpenBills] = useState({});

    /* Keyed by the route param → switching customers refetches automatically
       (React Query handles the null-while-loading, so no manual setData(null)
       reset effect is needed). The page-level BrandLoader gates on `!data`. */
    const q = useApiQuery(
        ['crm', 'customer', { id: uniqueCustomerId }],
        () => crmApi.customer(uniqueCustomerId),
    );
    const data = q.data;
    const busy = q.isFetching;
    const err = q.error;
    const load = q.refetch;

    const id = data?.identity || {};
    const lifetime = data?.lifetime || {};
    const bills = data?.bills || [];
    const categoryMix = data?.category_mix || [];
    const {
        page: billsPage,
        setPage: setBillsPage,
        pages: billsPages,
        pageRows: visibleBills,
    } = useClientPager(bills);

    usePageHeaderSet({
        label: 'CRM',
        title: id.customer_name || 'Customer Profile',
        tag: id.customer_id
            ? `ID ${id.customer_id} | ${id.branch_code || '-'}${id.branch_name ? ` | ${id.branch_name}` : ''}`
            : 'Customer profile, purchase timeline, returns and payment behavior.',
    });

    /* Param change on a mounted component → collapse any expanded bills so the
       new customer starts clean (the data swap itself is handled by the query). */
    useEffect(() => {
        setOpenBills({});
        setBillsPage(1);
    }, [uniqueCustomerId, setBillsPage]);

    /* Surface load failures the way the old loader did (toast on error). */
    useEffect(() => { if (q.error) toast.error(q.error); }, [q.error]);

    const categoryTotal = useMemo(
        () => categoryMix.reduce((acc, row) => acc + (Number(row.gross_value) || 0), 0),
        [categoryMix],
    );

    return (
        <div className="page crx crm-customer-page">

            {/* ── Toolbar: back · flags · refresh ── */}
            <div className="sov-toolbar" role="group" aria-label="Customer profile">
                <button
                    type="button"
                    className="sov-iconbtn"
                    onClick={() => navigate(-1)}
                    aria-label="Back"
                    title="Back"
                >
                    <IconArrowL size={15} />
                </button>

                {id.customer_id && (
                    <SoftChip title="Customer ID">{`ID ${id.customer_id}`}</SoftChip>
                )}
                {id.branch_code && (
                    <span className="sov-code" title={id.branch_name || 'Branch'}>{id.branch_code}</span>
                )}

                <div className="sov-toolbar__end">
                    {data && id.kitty && <span className="crx-badge crx-badge--kitty">Kitty</span>}
                    {data && id.billing && <span className="crx-badge crx-badge--billing">Billing</span>}
                    <button
                        type="button"
                        className={`sov-iconbtn ${busy ? 'is-busy' : ''}`}
                        onClick={load}
                        disabled={busy}
                        aria-label="Refresh"
                        title="Refresh"
                    >
                        <IconRefresh size={15} />
                    </button>
                </div>
            </div>

            {data && (
            <>
            {/* ── Identity ── */}
            <Section
                id="crx-identity"
                title="Identity"
                sub={id.branch_name ? `${id.branch_code || ''} · ${id.branch_name}` : undefined}
            >
                <CrmMetrics
                    items={[
                        { label: 'Mobile', value: id.mobile || '—' },
                        { label: 'Email', value: id.email || '—' },
                        { label: 'Walked-in', value: formatDate(id.created_date) },
                        {
                            label: 'RSO',
                            value: id.rso_name
                                ? <RsoCell raw={id.rso_name} empCode={id.rso_emp_code} />
                                : '—',
                        },
                        { label: 'First purchase', value: formatDate(lifetime.first_purchase) },
                        { label: 'Last purchase', value: formatDate(lifetime.last_purchase) },
                    ]}
                />
            </Section>

            {/* ── Lifetime KPIs ── */}
            <div className="sov-kpis">
                <CrmKpiCard
                    accent="indigo"
                    icon={<IconReceipt size={16} />}
                    label="Total Bills"
                    value={fmtN(lifetime.total_bills)}
                    sub={`${fmtN(lifetime.bills_with_return)} with return · ${fmtN(lifetime.bills_fully_returned)} full`}
                />
                <CrmKpiCard
                    accent="amber"
                    icon={<IconReports size={16} />}
                    label="Gross Purchase"
                    value={fmtRs(lifetime.lifetime_gross)}
                    title={fmtRsFull(lifetime.lifetime_gross)}
                    sub={`lifetime · ${fmtN(lifetime.total_bills)} bills`}
                />
                <CrmKpiCard
                    accent="rose"
                    icon={<IconReturn size={16} />}
                    label="Return Value"
                    value={fmtRsLoss(lifetime.lifetime_return)}
                    title={fmtRsFull(lifetime.lifetime_return)}
                    sub={`${pctStr(lifetime.lifetime_return, lifetime.lifetime_gross)} of gross`}
                />
                <CrmKpiCard
                    accent="emerald"
                    icon={<IconRupee size={16} />}
                    label="Net Purchase"
                    value={fmtRs(lifetime.lifetime_net)}
                    title={fmtRsFull(lifetime.lifetime_net)}
                    sub="lifetime gross minus returns"
                />
            </div>

            {/* ── Category mix ── */}
            <Section
                id="crx-catmix"
                title="Category Mix"
                sub={categoryMix.length
                    ? `${fmtRs(categoryTotal)} gross · ${fmtN(categoryMix.reduce((a, row) => a + (Number(row.pieces) || 0), 0))} pcs`
                    : undefined}
            >
                {categoryMix.length > 0 ? (
                    <CrmBars
                        rows={categoryMix.map((row) => {
                            const gross = Number(row.gross_value) || 0;
                            const cat = CATS[row.cat];
                            return {
                                key: row.cat,
                                label: cat?.label || String(row.cat || 'others').replace(/-/g, ' '),
                                value: fmtRs(gross),
                                pct: safePct(gross, categoryTotal),
                                tone: cat?.color || TONES.violet,
                                meta: `${fmtN(row.pieces)} pcs${Number(row.return_value) > 0 ? ` · ${fmtRsLoss(row.return_value)} ret` : ''}`,
                                title: fmtRsFull(gross),
                            };
                        })}
                    />
                ) : (
                    <CrmEmptyState>No category mix yet.</CrmEmptyState>
                )}
            </Section>
            </>
            )}

            {/* ── Bills (expand a row for the payment-mode split) ── */}
            <Section
                id="crx-bills"
                title="Bills"
                sub={`${fmtN(bills.length)} bills · net ${fmtRs(lifetime.lifetime_net)} · returns ${fmtRs(lifetime.lifetime_return)}`}
                footer={(
                    <AppPagination
                        page={billsPage}
                        pageCount={data ? billsPages : 0}
                        totalRecords={data ? bills.length : 0}
                        onChange={setBillsPage}
                        loading={busy}
                        ariaControls="crx-bills-rows"
                        ariaLabel="Customer bills pagination"
                    />
                )}
            >
                <div id="crx-bills-rows">
                    {err && <CrmErrorBanner message={err} onRetry={load} />}
                    {!data ? (
                        !err && <BrandLoader label="Loading customer profile…" className="sov-pageloader" />
                    ) : (
                    <div className={`sov-table sov-table--exp sov-table--bills ${busy ? 'is-busy' : ''}`} role="table" aria-label="Customer bills">
                    <div className="sov-tr sov-tr--head" role="row">
                        <span role="columnheader">Bill</span>
                        <span role="columnheader">Date</span>
                        <span role="columnheader" className="hide-md">Branch</span>
                        <span role="columnheader" className="hide-md">RSO</span>
                        <span role="columnheader" className="num hide-sm">Gross</span>
                        <span role="columnheader" className="num hide-sm">Return</span>
                        <span role="columnheader" className="num">Net</span>
                        <span role="columnheader">Status</span>
                        <span role="columnheader" aria-hidden />
                    </div>

                    {visibleBills.map((bill) => {
                        const gross = Number(bill.gross_amt) || 0;
                        const returned = Number(bill.return_amt) || 0;
                        const net = Number(bill.net_amt) || 0;
                        const status = billStatus(bill);
                        const open = !!openBills[bill.unique_bill_id];
                        const modes = PAYMENT_MODES
                            .map((mode) => ({ ...mode, amount: Number(bill[mode.key]) || 0 }))
                            .filter((mode) => mode.amount > 0)
                            .sort((a, b) => b.amount - a.amount);
                        const paid = modes.reduce((acc, mode) => acc + mode.amount, 0);
                        return (
                            <Fragment key={bill.unique_bill_id}>
                                <button
                                    type="button"
                                    className={`sov-tr sov-tr--click ${open ? 'is-open' : ''}`}
                                    role="row"
                                    aria-expanded={open}
                                    onClick={() => setOpenBills((s) => ({
                                        ...s,
                                        [bill.unique_bill_id]: !s[bill.unique_bill_id],
                                    }))}
                                    title={`Bill ${bill.invoice_no || ''} — payment split`}
                                >
                                    <span role="cell">
                                        <SoftChip title={`Bill ${bill.invoice_no || ''}`}>{bill.invoice_no || '—'}</SoftChip>
                                    </span>
                                    <span className="crx-plain" role="cell">{formatDate(bill.bill_first_date)}</span>
                                    <span className="hide-md" role="cell">
                                        <span className="sov-code">{bill.branch_code || '—'}</span>
                                    </span>
                                    <span className="hide-md" role="cell">
                                        <RsoCell raw={bill.rso_name} />
                                    </span>
                                    <span className="num hide-sm" role="cell" title={fmtRsFull(gross)}>{fmtRs(gross)}</span>
                                    <span className={`num hide-sm ${returned > 0 ? 'crx-neg' : ''}`} role="cell" title={fmtRsFull(returned)}>
                                        {returned > 0 ? fmtRsLoss(returned) : '—'}
                                    </span>
                                    <span className="num strong" role="cell" title={fmtRsFull(net)}>{fmtRs(net)}</span>
                                    <span role="cell"><span className={`crx-pill ${status.cls}`}>{status.label}</span></span>
                                    <ChevCell />
                                </button>
                                {open && (
                                    <div className="crx-exp" role="row">
                                        <CrmMetrics
                                            items={[
                                                { label: 'Bill number', value: bill.invoice_no || '—' },
                                                { label: 'Date', value: formatDate(bill.bill_first_date) },
                                                { label: 'Branch', value: bill.branch_code || '—' },
                                                { label: 'RSO', value: bill.rso_name ? <RsoCell raw={bill.rso_name} /> : '—' },
                                                { label: 'Gross', value: fmtRs(gross), title: fmtRsFull(gross) },
                                                { label: 'Return', value: returned > 0 ? fmtRsLoss(returned) : '—', title: fmtRsFull(returned), tone: returned > 0 ? '#be123c' : undefined },
                                                { label: 'Net', value: fmtRs(net), title: fmtRsFull(net) },
                                                { label: 'Status', value: status.label, tone: bill.sale_fully_returned ? '#be123c' : undefined },
                                            ]}
                                        />
                                        {modes.length > 0 ? (
                                            <CrmBars
                                                rows={modes.map((mode) => ({
                                                    key: mode.key,
                                                    label: mode.label,
                                                    value: fmtRs(mode.amount),
                                                    pct: safePct(mode.amount, paid),
                                                    tone: MODE_TONES[mode.key] || TONES.amber,
                                                    title: fmtRsFull(mode.amount),
                                                }))}
                                            />
                                        ) : (
                                            <CrmEmptyState>No payment mode split for this bill.</CrmEmptyState>
                                        )}
                                    </div>
                                )}
                            </Fragment>
                        );
                    })}

                    {!bills.length && <CrmEmptyState>No purchases yet. This customer is not converted.</CrmEmptyState>}
                    </div>
                    )}
                </div>
            </Section>
        </div>
    );
}
