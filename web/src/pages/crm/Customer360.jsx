/* Customer relationship workspace: verified purchases, kitty lifecycles,
 * occasions, orders and existing call activity. Route identity is the raw
 * "branch_id/customer_id" splat; the API client encodes it for transport.
 * Existing bill calculations remain owned by the CRM insight service.
 */

import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { crmApi } from '../../api/crm.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { SectionCard as Section, PageContainer, ResponsiveGrid } from '../../components/shared/index.js';
import { IconArrowL, IconRefresh, IconReceipt, IconReports, IconReturn, IconRupee } from '../../components/ui/Icons.jsx';
import {
    CrmKpiCard, CrmErrorBanner, CrmEmptyState,
    CrmMetrics, CrmBars, SoftChip, RsoCell,
    CATS,
    safePct, formatDate,
} from './components/CrmShared.jsx';
import '../../styles/crm-pages.css';
import { AppButton } from '../../components/shared/AppButton.jsx';
import CustomerPurchases from './components/CustomerPurchases.jsx';
import { CustomerActivity, CustomerKittyAccounts, CustomerOverview } from './components/CustomerRelationship.jsx';
import { CustomerCallRecords, useCustomerCallLog } from './components/CustomerCallLog.jsx';
import './CrmCalling.css';
import './Customer360.css';

const VIEWS = [['overview', 'Overview'], ['purchases', 'Purchases'], ['kitty', 'Kitty Accounts'], ['activity', 'Call History']];
const numberFormatter = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 2 });
const moneyFormatter = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', notation: 'compact', maximumFractionDigits: 2 });
const fullMoneyFormatter = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const percentFormatter = new Intl.NumberFormat('en-IN', { style: 'percent', maximumFractionDigits: 1 });
const fmtN = (value) => value == null ? 'No data' : numberFormatter.format(Number(value));
const fmtRs = (value) => value == null ? 'No data' : moneyFormatter.format(Number(value));
const fmtRsFull = (value) => value == null ? 'No data' : fullMoneyFormatter.format(Number(value));
const fmtRsLoss = (value) => value == null ? 'No data' : fmtRs(Number(value) === 0 ? 0 : -Math.abs(Number(value)));
const pctStr = (value, total) => value == null || total == null ? 'Unknown share' : Number(total) > 0 ? percentFormatter.format(Number(value) / Number(total)) : '0%';

export default function Customer360() {
    const navigate = useNavigate();
    const location = useLocation();
    const params = useParams();
    const uniqueCustomerId = params['*'] || '';
    const [view, setView] = useState('overview');

    /* Keyed by the route param → switching customers refetches automatically
       (React Query handles the null-while-loading, so no manual setData(null)
       reset effect is needed). Initial states stay inside the shared table. */
    const q = useApiQuery(
        ['crm', 'customer360', { id: uniqueCustomerId }],
        () => crmApi.customerOverview(uniqueCustomerId),
    );
    const data = q.data;
    const busy = q.isFetching;
    const err = q.error;
    const load = q.refetch;
    /* Hiding a route is not authorization — the server decides. This only
       changes what the page SAYS when the server has already refused. */
    const forbidden = Boolean(err && /restricted to the owner|permission/i.test(err));

    const id = data?.identity || {};
    const lifetime = data?.lifetime || {};
    const bills = data?.bills || [];
    const categoryMix = data?.category_mix || [];

    /* Persisted general calling for this exact customer. Suggestions stay
       advisory until one is logged, which creates the real task first. */
    const callLog = useCustomerCallLog(uniqueCustomerId);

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
        const requestedView = location.state?.customerView;
        setView(VIEWS.some(([key]) => key === requestedView) ? requestedView : 'overview');
    }, [uniqueCustomerId, location.state?.customerView]);

    /* Surface load failures the way the old loader did (toast on error). */
    useEffect(() => { if (q.error) toast.error(q.error); }, [q.error]);

    const categoryTotal = useMemo(
        () => categoryMix.reduce((acc, row) => acc + (Number(row.gross_value) || 0), 0),
        [categoryMix],
    );

    return (
        <PageContainer className="crx crm-customer-page customer360-workspace">

            {/* ── Toolbar: back · flags · refresh ── */}
            <div className="sov-toolbar" role="group" aria-label="Customer profile">
                <AppButton variant="ghost" size="sm"
                    type="button"
                    className="sov-iconbtn"
                    onClick={() => location.state?.from?.startsWith('/crm/') ? navigate(location.state.from) : navigate('/crm/customer-mis')}
                    aria-label="Back"
                    title="Back"
                >
                    <IconArrowL size={15} />
                </AppButton>

                {id.customer_id && (
                    <SoftChip title="Customer ID">{`ID ${id.customer_id}`}</SoftChip>
                )}
                {id.branch_code && (
                    <span className="sov-code" title={id.branch_name || 'Branch'}>{id.branch_code}</span>
                )}

                <div className="sov-toolbar__end">
                    {data && (id.kitty || data.kitty?.accounts?.length > 0) && <span className="crx-badge crx-badge--kitty">Kitty</span>}
                    {data && id.billing && <span className="crx-badge crx-badge--billing">Billing</span>}
                    <AppButton variant="ghost" size="sm"
                        type="button"
                        className={`sov-iconbtn ${busy ? 'is-busy' : ''}`}
                        onClick={load}
                        disabled={busy}
                        aria-label="Refresh"
                        title="Refresh"
                    >
                        <IconRefresh size={15} />
                    </AppButton>
                </div>
            </div>

            {q.backgroundError && <CrmErrorBanner message={`Refresh failed. Showing the last loaded profile. ${q.backgroundError}`} onRetry={load} />}

            {/* First paint used to be a section titled "Purchases" with no sign
                the profile was still loading. */}
            {!data && !err && (
                <div className="customer360-boot" role="status" aria-live="polite">
                    <span className="sr-only">Loading customer profile…</span>
                    <div className="customer360-boot__identity" aria-hidden>
                        <span /><span /><span />
                    </div>
                    <ResponsiveGrid mobile={2} tablet={2} desktop={4}>
                        {[0, 1, 2, 3].map((index) => <div className="customer360-boot__kpi" key={index} aria-hidden />)}
                    </ResponsiveGrid>
                </div>
            )}

            {/* A failed profile load is a page-level failure. It used to be
                reported inside a table captioned "Customer purchases". */}
            {!data && err && (
                <Section id="crx-error" title={forbidden ? 'Profile restricted' : 'Profile could not be loaded'}>
                    <div className="customer360-failure" role="alert">
                        <p>{err}</p>
                        {forbidden ? (
                            <p className="customer360-note">
                                Customer profiles are limited to the owner. Ask for access if you need this customer.
                            </p>
                        ) : (
                            <AppButton variant="secondary" onClick={load} disabled={busy}>Try again</AppButton>
                        )}
                    </div>
                </Section>
            )}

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
            <ResponsiveGrid mobile={2} tablet={2} desktop={4}>
                <CrmKpiCard
                    accent="neutral"
                    icon={<IconReceipt size={16} />}
                    label="Total Bills"
                    value={fmtN(lifetime.total_bills)}
                    sub={lifetime.total_bills == null ? 'Purchase source coverage is incomplete' : `${fmtN(lifetime.bills_with_return)} with return · ${fmtN(lifetime.bills_fully_returned)} full`}
                />
                <CrmKpiCard
                    accent="neutral"
                    icon={<IconReports size={16} />}
                    label="Gross Purchase"
                    value={fmtRs(lifetime.lifetime_gross)}
                    title={fmtRsFull(lifetime.lifetime_gross)}
                    sub={lifetime.total_bills == null ? 'Available history is incomplete' : `available history · ${fmtN(lifetime.total_bills)} bills`}
                />
                <CrmKpiCard
                    accent="neutral"
                    icon={<IconReturn size={16} />}
                    label="Return Value"
                    value={fmtRsLoss(lifetime.lifetime_return)}
                    title={fmtRsFull(lifetime.lifetime_return)}
                    sub={`${pctStr(lifetime.lifetime_return, lifetime.lifetime_gross)} of gross`}
                />
                <CrmKpiCard
                    accent="neutral"
                    icon={<IconRupee size={16} />}
                    label="Net Purchase"
                    value={fmtRs(lifetime.lifetime_net)}
                    title={fmtRsFull(lifetime.lifetime_net)}
                    sub="Recorded gross minus returns"
                />
            </ResponsiveGrid>

            <div className="customer360-tabs" role="group" aria-label="Customer profile sections">
                {VIEWS.map(([key, label]) => <AppButton key={key} variant="ghost" aria-pressed={view === key} onClick={() => setView(key)}>{label}</AppButton>)}
            </div>
            {view === 'overview' && <CustomerOverview key={uniqueCustomerId} data={data}
                onLogCall={callLog.logSuggestion} preparingKey={callLog.preparing}
                callRecords={<CustomerCallRecords log={callLog} />} />}
            {view === 'kitty' && <CustomerKittyAccounts key={uniqueCustomerId} kitty={data.kitty} />}
            {view === 'activity' && <CustomerActivity key={uniqueCustomerId} activity={data.activity} />}

            {/* ── Category mix ── */}
            {view === 'overview' && <Section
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
                                tone: 'var(--color-primary)',
                                meta: `${fmtN(row.pieces)} pcs${Number(row.return_value) > 0 ? ` · ${fmtRsLoss(row.return_value)} ret` : ''}`,
                                title: fmtRsFull(gross),
                            };
                        })}
                    />
                ) : (
                    <CrmEmptyState>No category mix yet.</CrmEmptyState>
                )}
            </Section>}
            </>
            )}

            {/* Purchases render on their own tab, and while the profile is
                still loading. A failed load is reported above instead. */}
            {((!data && !err) || (data && view === 'purchases')) && (
                <Section id="crx-bills" title="Purchases" sub="Bills, item details, returns and payment methods">
                    <CustomerPurchases key={uniqueCustomerId} customerId={uniqueCustomerId}
                        bills={bills} billsPagination={data?.bills_pagination}
                        loading={!data && !err} refreshing={busy && !!data}
                        error={err} onRetry={load} financialUnknown={data?.source_quality?.financial_amount_basis === 'unknown'} />
                </Section>
            )}

            {/* Rendered once for the whole page so a second copy can never
                open with a stale task snapshot. */}
            {callLog.editor}
        </PageContainer>
    );
}
