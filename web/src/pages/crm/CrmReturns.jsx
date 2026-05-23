import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { crmApi } from '../../api/crm.js';
import { AnimatedRupee } from '../../components/shared/index.js';
import { IconClock, IconReports, IconRotate, IconShield } from '../../components/ui/Icons.jsx';
import { AsyncContentRegion, CardGridSkeleton } from '../../components/ui/AsyncContentRegion.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import {
    CrmEmptyState,
    CrmErrorBanner,
    CrmExpandableRow,
    CrmKpiCard,
    CrmKpiGrid,
    CrmMetricGrid,
    CrmPanel,
    CrmProfileAction,
    CrmRangeControls,
    CrmRows,
    CrmStatPills,
    SectionHeader,
    firstOfMonthYMD,
    fmtN,
    fmtRs,
    fmtRsFull,
    formatDate,
    safePct,
    todayYMD,
} from './components/CrmShared.jsx';

const ReturnerRow = ({ row, isOpen, onToggle, onOpenProfile }) => {
    const returnValue = Number(row.total_return_value) || 0;
    const lifetimeNet = Number(row.lifetime_net_purchase) || 0;
    const totalBills = Number(row.total_bills) || 0;
    const returnBills = Number(row.return_bills) || 0;

    return (
        <CrmExpandableRow
            id={`crm-returner-${row.unique_customer_id}`}
            badge={row.branch_code || '-'}
            title={row.customer_name || 'Customer'}
            subtitle={`ID ${row.customer_id || '-'} | ${fmtN(returnBills)} return bills | ${fmtN(totalBills)} total bills`}
            value={<>-<AnimatedRupee value={returnValue} /></>}
            valueTitle={fmtRsFull(returnValue)}
            valueSub="Return value"
            isOpen={isOpen}
            onToggle={onToggle}
        >
            <CrmMetricGrid
                items={[
                    { label: 'Customer ID', value: row.customer_id || '-' },
                    { label: 'Branch', value: row.branch_code || '-' },
                    { label: 'Total bills', value: fmtN(totalBills) },
                    { label: 'Return bills', value: fmtN(returnBills), tone: 'var(--ruby)' },
                    { label: 'Return value', value: <>-<AnimatedRupee value={returnValue} /></>, title: fmtRsFull(returnValue), tone: 'var(--ruby)' },
                    { label: 'Lifetime net', value: <AnimatedRupee value={lifetimeNet} />, title: fmtRsFull(lifetimeNet) },
                    { label: 'Return-bill rate', value: `${safePct(returnBills, totalBills).toFixed(1)}%` },
                ]}
            />
            <CrmProfileAction onClick={() => onOpenProfile?.(row.unique_customer_id)} />
        </CrmExpandableRow>
    );
};

const FullReturnRow = ({ row, isOpen, onToggle }) => {
    const gross = Number(row.gross_amt) || 0;
    const returnAmt = Number(row.return_amt) || 0;

    return (
        <CrmExpandableRow
            id={`crm-full-return-${row.unique_bill_id}`}
            badge={row.branch_code || '-'}
            title={row.customer_name || 'Customer'}
            subtitle={`Bill ${row.invoice_no || '-'} | ${formatDate(row.bill_first_date)} | RSO ${row.rso_name || '-'}`}
            value={<>-<AnimatedRupee value={returnAmt} /></>}
            valueTitle={fmtRsFull(returnAmt)}
            valueSub="Full return"
            isOpen={isOpen}
            onToggle={onToggle}
        >
            <CrmMetricGrid
                items={[
                    { label: 'Bill number', value: row.invoice_no || '-' },
                    { label: 'Customer ID', value: row.customer_id || '-' },
                    { label: 'Date', value: formatDate(row.bill_first_date) },
                    { label: 'Branch', value: row.branch_code || '-' },
                    { label: 'RSO', value: row.rso_name || '-' },
                    { label: 'Gross', value: <AnimatedRupee value={gross} />, title: fmtRsFull(gross) },
                    { label: 'Return', value: <>-<AnimatedRupee value={returnAmt} /></>, title: fmtRsFull(returnAmt), tone: 'var(--ruby)' },
                ]}
            />
        </CrmExpandableRow>
    );
};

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
    const [openReturners, setOpenReturners] = useState({});
    const [openFullReturns, setOpenFullReturns] = useState({});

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

    const kpis = data?.kpis || {};
    const top = data?.top_returners || [];
    const full = data?.full_bill_returns || [];

    return (
        <div className="page sales-page crm-returns-page">
            <CrmRangeControls
                from={from}
                to={to}
                onFromChange={setFrom}
                onToChange={setTo}
                onRefresh={load}
                busy={busy}
            />

            {err && <CrmErrorBanner message={err} onRetry={load} />}

            <SectionHeader accent="var(--accent)">Return Pulse</SectionHeader>
            <CrmKpiGrid className="crm-kpi-grid">
                <CrmKpiCard
                    label="Bills with return"
                    value={fmtN(kpis.bills_with_return)}
                    sub={`${fmtN(kpis.bills_partial_return)} partial | ${fmtN(kpis.bills_fully_returned)} full`}
                    accent="var(--ruby)"
                    icon={<IconRotate />}
                />
                <CrmKpiCard
                    label="Return value"
                    value={<>-<AnimatedRupee value={kpis.return_value} /></>}
                    valueTitle={fmtRsFull(kpis.return_value)}
                    sub={`${Number(kpis.return_pct || 0).toFixed(1)}% of gross ${fmtRs(kpis.gross_value)}`}
                    accent="var(--ruby)"
                    icon={<IconReports />}
                />
                <CrmKpiCard
                    label="Net after returns"
                    value={kpis.net_value}
                    valueTitle={fmtRsFull(kpis.net_value)}
                    currency
                    sub="Gross minus return value"
                    accent="var(--gold-deep)"
                    icon={<IconShield />}
                />
                <CrmKpiCard
                    label="Returners"
                    value={fmtN(kpis.returners)}
                    sub={`${fmtN(kpis.full_returners)} returned a whole bill`}
                    accent="var(--sapphire)"
                    icon={<IconClock />}
                />
            </CrmKpiGrid>

            <AsyncContentRegion
                busy={busy}
                ready={!!data}
                minHeight={520}
                skeleton={<CardGridSkeleton cards={8} />}
            >
                {data && (
                    <>
                        <CrmPanel
                            title="Top Returners"
                            meta={
                                <CrmStatPills
                                    items={[
                                        `${fmtN(top.length)} customers`,
                                        `Return value ${fmtRs(top.reduce((a, row) => a + (Number(row.total_return_value) || 0), 0))}`,
                                    ]}
                                />
                            }
                        >
                            <CrmRows>
                                {top.map((row) => (
                                    <ReturnerRow
                                        key={row.unique_customer_id}
                                        row={row}
                                        isOpen={!!openReturners[row.unique_customer_id]}
                                        onToggle={() => setOpenReturners((s) => ({
                                            ...s,
                                            [row.unique_customer_id]: !s[row.unique_customer_id],
                                        }))}
                                        onOpenProfile={(id) => navigate(`/crm/customer/${id}`)}
                                    />
                                ))}
                                {!top.length && <CrmEmptyState>No returns in this window.</CrmEmptyState>}
                            </CrmRows>
                        </CrmPanel>

                        <CrmPanel
                            title="Full-Bill Returns"
                            meta={
                                <CrmStatPills
                                    items={[
                                        `${fmtN(full.length)} bills`,
                                        full.length ? `Largest ${fmtRs(Math.max(...full.map((row) => Number(row.return_amt) || 0)))}` : '',
                                    ]}
                                />
                            }
                        >
                            <CrmRows>
                                {full.map((row) => (
                                    <FullReturnRow
                                        key={row.unique_bill_id}
                                        row={row}
                                        isOpen={!!openFullReturns[row.unique_bill_id]}
                                        onToggle={() => setOpenFullReturns((s) => ({
                                            ...s,
                                            [row.unique_bill_id]: !s[row.unique_bill_id],
                                        }))}
                                    />
                                ))}
                                {!full.length && <CrmEmptyState>No full-bill returns in this window.</CrmEmptyState>}
                            </CrmRows>
                        </CrmPanel>
                    </>
                )}
            </AsyncContentRegion>
        </div>
    );
}
