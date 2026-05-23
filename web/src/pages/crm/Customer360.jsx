import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { crmApi } from '../../api/crm.js';
import { AnimatedRupee, AppButton } from '../../components/shared/index.js';
import { IconArrowL, IconCalendar, IconClock, IconReports, IconShield } from '../../components/ui/Icons.jsx';
import { AsyncContentRegion, CardGridSkeleton } from '../../components/ui/AsyncContentRegion.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import {
    CrmBadge,
    CrmBarList,
    CrmEmptyState,
    CrmErrorBanner,
    CrmExpandableRow,
    CrmKpiCard,
    CrmKpiGrid,
    CrmMetricGrid,
    CrmPanel,
    CrmRows,
    CrmStatPills,
    CrmTrendSummary,
    SectionHeader,
    fmtN,
    fmtRs,
    fmtRsFull,
    formatDate,
    safePct,
} from './components/CrmShared.jsx';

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

const BillRow = ({ bill, isOpen, onToggle }) => {
    const gross = Number(bill.gross_amt) || 0;
    const returned = Number(bill.return_amt) || 0;
    const net = Number(bill.net_amt) || 0;
    const status = bill.sale_fully_returned
        ? 'Full return'
        : bill.is_partial_return
            ? 'Partial return'
            : 'Closed';
    const modes = PAYMENT_MODES
        .map((mode) => ({ ...mode, amount: Number(bill[mode.key]) || 0 }))
        .filter((mode) => mode.amount > 0)
        .sort((a, b) => b.amount - a.amount);
    const paid = modes.reduce((acc, mode) => acc + mode.amount, 0);

    return (
        <CrmExpandableRow
            id={`crm-bill-${bill.unique_bill_id}`}
            badge={bill.branch_code || '-'}
            title={`Bill ${bill.invoice_no || '-'}`}
            subtitle={`${formatDate(bill.bill_first_date)} | ${bill.rso_name || '-'} | ${status}`}
            value={<AnimatedRupee value={net} />}
            valueTitle={fmtRsFull(net)}
            valueSub={status}
            isOpen={isOpen}
            onToggle={onToggle}
        >
            <CrmMetricGrid
                items={[
                    { label: 'Bill number', value: bill.invoice_no || '-' },
                    { label: 'Date', value: formatDate(bill.bill_first_date) },
                    { label: 'Branch', value: bill.branch_code || '-' },
                    { label: 'RSO', value: bill.rso_name || '-' },
                    { label: 'Gross', value: <AnimatedRupee value={gross} />, title: fmtRsFull(gross) },
                    { label: 'Return', value: returned > 0 ? <>-<AnimatedRupee value={returned} /></> : '-', title: fmtRsFull(returned), tone: returned > 0 ? 'var(--ruby)' : undefined },
                    { label: 'Net', value: <AnimatedRupee value={net} />, title: fmtRsFull(net) },
                    { label: 'Status', value: status, tone: bill.sale_fully_returned ? 'var(--ruby)' : undefined },
                ]}
            />
            {modes.length > 0 ? (
                <CrmBarList
                    rows={modes.map((mode) => ({
                        key: mode.key,
                        label: mode.label,
                        value: fmtRs(mode.amount),
                        pct: safePct(mode.amount, paid),
                        tone: mode.key === 'cash' ? 'var(--emerald)' : mode.key === 'upi' ? 'var(--sapphire)' : 'var(--gold-deep)',
                    }))}
                />
            ) : (
                <CrmEmptyState>No payment mode split for this bill.</CrmEmptyState>
            )}
        </CrmExpandableRow>
    );
};

export default function Customer360() {
    const navigate = useNavigate();
    const params = useParams();
    const uniqueCustomerId = params['*'] || '';
    const [data, setData] = useState(null);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState(null);
    const [openBills, setOpenBills] = useState({});

    const id = data?.identity || {};
    const lifetime = data?.lifetime || {};
    const bills = data?.bills || [];
    const categoryMix = data?.category_mix || [];

    usePageHeaderSet({
        label: 'CRM',
        title: id.customer_name || 'Customer Profile',
        tag: id.customer_id
            ? `ID ${id.customer_id} | ${id.branch_code || '-'}${id.branch_name ? ` | ${id.branch_name}` : ''}`
            : 'Customer profile, purchase timeline, returns and payment behavior.',
    });

    const load = async () => {
        setBusy(true);
        setErr(null);
        try {
            const d = await crmApi.customer(uniqueCustomerId);
            setData(d);
        } catch (e) {
            const message = getApiErrorMessage(e, 'Could not load customer profile.');
            setErr(message);
            toast.error(message);
        } finally {
            setBusy(false);
        }
    };

    useEffect(() => {
        load();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [uniqueCustomerId]);

    const categoryTotal = useMemo(
        () => categoryMix.reduce((acc, row) => acc + (Number(row.gross_value) || 0), 0),
        [categoryMix],
    );

    return (
        <div className="page sales-page crm-customer-page">
            <AppButton
                variant="ghost"
                size="sm"
                onClick={() => navigate(-1)}
                icon={<IconArrowL size={13} />}
                className="sales-back-button"
            >
                Back
            </AppButton>

            {err && <CrmErrorBanner message={err} onRetry={load} />}

            <AsyncContentRegion
                busy={busy}
                ready={!!data}
                minHeight={520}
                skeleton={<CardGridSkeleton cards={8} />}
            >
                {data && (
                    <>
                        <SectionHeader accent="var(--accent)">Customer Pulse</SectionHeader>
                        <div className="crm-profile-title">
                            {id.kitty && <CrmBadge tone="var(--sapphire)">Kitty</CrmBadge>}
                            {id.billing && <CrmBadge tone="var(--emerald)">Billing</CrmBadge>}
                        </div>

                        <CrmPanel title="Identity">
                            <div className="crm-identity-grid">
                                <div className="crm-identity-item">
                                    <span>Mobile</span>
                                    <strong>{id.mobile || '-'}</strong>
                                </div>
                                <div className="crm-identity-item">
                                    <span>Email</span>
                                    <strong>{id.email || '-'}</strong>
                                </div>
                                <div className="crm-identity-item">
                                    <span>Walked-in</span>
                                    <strong>{formatDate(id.created_date)}</strong>
                                </div>
                                <div className="crm-identity-item">
                                    <span>RSO</span>
                                    <strong>{id.rso_name || '-'}{id.rso_emp_code ? ` | #${id.rso_emp_code}` : ''}</strong>
                                </div>
                            </div>
                        </CrmPanel>

                        <CrmKpiGrid className="crm-kpi-grid">
                            <CrmKpiCard
                                label="Total bills"
                                value={fmtN(lifetime.total_bills)}
                                sub={`${fmtN(lifetime.bills_with_return)} with return | ${fmtN(lifetime.bills_fully_returned)} full`}
                                accent="var(--sapphire)"
                                icon={<IconReports />}
                            />
                            <CrmKpiCard
                                label="Gross purchase"
                                value={lifetime.lifetime_gross}
                                valueTitle={fmtRsFull(lifetime.lifetime_gross)}
                                currency
                                sub={fmtRsFull(lifetime.lifetime_gross)}
                                accent="var(--gold-deep)"
                                icon={<IconShield />}
                            />
                            <CrmKpiCard
                                label="Return value"
                                value={<>-<AnimatedRupee value={lifetime.lifetime_return} /></>}
                                valueTitle={fmtRsFull(lifetime.lifetime_return)}
                                sub={fmtRsFull(lifetime.lifetime_return)}
                                accent="var(--ruby)"
                                icon={<IconClock />}
                            />
                            <CrmKpiCard
                                label="Net purchase"
                                value={lifetime.lifetime_net}
                                valueTitle={fmtRsFull(lifetime.lifetime_net)}
                                currency
                                sub={`First ${formatDate(lifetime.first_purchase)} | Last ${formatDate(lifetime.last_purchase)}`}
                                accent="var(--emerald)"
                                icon={<IconCalendar />}
                            />
                        </CrmKpiGrid>

                        <CrmPanel
                            title="Category Mix"
                            meta={
                                categoryMix.length > 0 ? (
                                    <CrmTrendSummary
                                        label={`TOTAL | ${categoryMix.length} ${categoryMix.length === 1 ? 'CATEGORY' : 'CATEGORIES'}`}
                                        value={categoryTotal}
                                        valueTitle={fmtRsFull(categoryTotal)}
                                        currency
                                        stats={[
                                            { value: <strong>{fmtN(categoryMix.reduce((a, row) => a + (Number(row.pieces) || 0), 0))}</strong>, label: 'pcs' },
                                            { value: <strong>{fmtRs(categoryMix.reduce((a, row) => a + (Number(row.return_value) || 0), 0))}</strong>, label: 'returns' },
                                        ]}
                                    />
                                ) : null
                            }
                        >
                            {categoryMix.length > 0 ? (
                                <CrmBarList
                                    rows={categoryMix.map((row) => {
                                        const gross = Number(row.gross_value) || 0;
                                        return {
                                            key: row.cat,
                                            label: String(row.cat || 'others').replace(/-/g, ' '),
                                            value: fmtRs(gross),
                                            pct: safePct(gross, categoryTotal),
                                            tone: row.cat === 'gold-plain'
                                                ? 'var(--gold-deep)'
                                                : row.cat === 'diamond-jewellery'
                                                    ? 'var(--sapphire)'
                                                    : row.cat === 'pjws'
                                                        ? 'var(--ruby)'
                                                        : 'var(--text-muted)',
                                        };
                                    })}
                                />
                            ) : (
                                <CrmEmptyState>No category mix yet.</CrmEmptyState>
                            )}
                        </CrmPanel>

                        <CrmPanel
                            title={`Bills (${fmtN(bills.length)})`}
                            meta={
                                <CrmStatPills
                                    items={[
                                        `${fmtN(bills.length)} bills`,
                                        `Net ${fmtRs(lifetime.lifetime_net)}`,
                                        `Returns ${fmtRs(lifetime.lifetime_return)}`,
                                    ]}
                                />
                            }
                        >
                            <CrmRows>
                                {bills.map((bill) => (
                                    <BillRow
                                        key={bill.unique_bill_id}
                                        bill={bill}
                                        isOpen={!!openBills[bill.unique_bill_id]}
                                        onToggle={() => setOpenBills((s) => ({
                                            ...s,
                                            [bill.unique_bill_id]: !s[bill.unique_bill_id],
                                        }))}
                                    />
                                ))}
                                {!bills.length && <CrmEmptyState>No purchases yet. This customer is not converted.</CrmEmptyState>}
                            </CrmRows>
                        </CrmPanel>
                    </>
                )}
            </AsyncContentRegion>
        </div>
    );
}
