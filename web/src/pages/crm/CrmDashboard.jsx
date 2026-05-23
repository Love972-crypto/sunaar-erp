import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { crmApi } from '../../api/crm.js';
import { AnimatedRupee, AppButton } from '../../components/shared/index.js';
import { IconCalendar, IconClock, IconReports, IconRotate, IconShield } from '../../components/ui/Icons.jsx';
import { AsyncContentRegion, CardGridSkeleton } from '../../components/ui/AsyncContentRegion.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import {
    CrmBarList,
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
    CrmTrendSummary,
    SectionHeader,
    firstOfMonthYMD,
    fmtN,
    fmtRs,
    fmtRsFull,
    safePct,
    todayYMD,
} from './components/CrmShared.jsx';

const ConversionPill = ({ pct }) => {
    const n = Number(pct) || 0;
    const tone = n >= 60 ? 'var(--emerald)' : n >= 45 ? 'var(--gold-deep)' : 'var(--ruby)';
    return (
        <span
            style={{
                color: tone,
                fontWeight: 'var(--font-weight-heading)',
                fontFamily: 'var(--font)',
                fontSize: 'var(--fs-label)',
                fontVariantNumeric: 'tabular-nums',
            }}
        >
            {n.toFixed(1)}%
        </span>
    );
};

const ShowroomRow = ({ row, isOpen, onToggle, onOpenProfile }) => {
    const code = row.code || '-';
    const walked = Number(row.walked_in) || 0;
    const converted = Number(row.converted) || 0;
    const nonConverted = Math.max(walked - converted, 0);
    const bills = Number(row.bills) || 0;
    const gross = Number(row.gross_value) || 0;
    const returned = Number(row.return_value) || 0;
    const net = Number(row.net_value) || 0;
    const convPct = Number(row.conversion_pct) || safePct(converted, walked);
    const returnPct = Number(row.return_pct) || safePct(returned, gross);

    return (
        <CrmExpandableRow
            id={`crm-showroom-${row.branch_id || code}`}
            badge={code}
            title={row.name && row.name !== code ? row.name : code}
            subtitle={`${fmtN(walked)} walked | ${fmtN(converted)} converted | ${fmtN(row.kitty_count)} kitty | ${fmtN(bills)} bills`}
            value={<AnimatedRupee value={net} />}
            valueTitle={fmtRsFull(net)}
            valueSub={<ConversionPill pct={convPct} />}
            isOpen={isOpen}
            onToggle={onToggle}
        >
            <CrmMetricGrid
                items={[
                    { label: 'Walked-in', value: fmtN(walked) },
                    { label: 'Converted', value: fmtN(converted), tone: 'var(--emerald)' },
                    { label: 'Conversion', value: <ConversionPill pct={convPct} /> },
                    { label: 'Kitty', value: fmtN(row.kitty_count), tone: 'var(--sapphire)' },
                    { label: 'Non-conversion', value: fmtN(nonConverted), tone: 'var(--ruby)' },
                    { label: 'Bills', value: fmtN(bills) },
                    { label: 'Gross purchase', value: <AnimatedRupee value={gross} />, title: fmtRsFull(gross) },
                    { label: 'Return value', value: <>-<AnimatedRupee value={returned} /></>, title: fmtRsFull(returned), tone: 'var(--ruby)' },
                    { label: 'Net purchase', value: <AnimatedRupee value={net} />, title: fmtRsFull(net) },
                    { label: 'Return rate', value: `${returnPct.toFixed(1)}%` },
                    { label: 'Bills with return', value: fmtN(row.bills_with_return) },
                ]}
            />
            <CrmBarList
                rows={[
                    {
                        key: 'converted',
                        label: 'Converted',
                        value: fmtN(converted),
                        pct: safePct(converted, walked),
                        tone: 'var(--emerald)',
                    },
                    {
                        key: 'non-conversion',
                        label: 'Non-conversion',
                        value: fmtN(nonConverted),
                        pct: safePct(nonConverted, walked),
                        tone: 'var(--ruby)',
                    },
                    {
                        key: 'kitty',
                        label: 'Kitty',
                        value: fmtN(row.kitty_count),
                        pct: safePct(row.kitty_count, walked),
                        tone: 'var(--sapphire)',
                    },
                ]}
            />
            <CrmProfileAction
                label="Open showroom CRM detail"
                onClick={() => onOpenProfile?.(code)}
            />
        </CrmExpandableRow>
    );
};

const RsoRow = ({ row, isOpen, onToggle }) => {
    const key = row.rso_emp_code || row.rso_name || 'RSO';
    const net = Number(row.net_value) || 0;
    const returns = Number(row.return_value) || 0;
    const bills = Number(row.bills) || 0;
    const customers = Number(row.customers) || 0;
    const gross = net + returns;

    return (
        <CrmExpandableRow
            id={`crm-rso-${String(key).replace(/[^a-z0-9]+/gi, '_')}`}
            badge={row.rso_emp_code ? `#${row.rso_emp_code}` : 'RSO'}
            title={row.rso_name || '(UNASSIGNED)'}
            subtitle={`${fmtN(bills)} bills | ${fmtN(customers)} customers | ${fmtN(row.bills_with_return)} with return`}
            value={<AnimatedRupee value={net} />}
            valueTitle={fmtRsFull(net)}
            isOpen={isOpen}
            onToggle={onToggle}
        >
            <CrmMetricGrid
                items={[
                    { label: 'Bills', value: fmtN(bills) },
                    { label: 'Customers', value: fmtN(customers) },
                    { label: 'Avg bills/customer', value: customers > 0 ? (bills / customers).toFixed(2) : '-' },
                    { label: 'Net purchase', value: <AnimatedRupee value={net} />, title: fmtRsFull(net) },
                    { label: 'Return value', value: <>-<AnimatedRupee value={returns} /></>, title: fmtRsFull(returns), tone: 'var(--ruby)' },
                    { label: 'Bills with return', value: fmtN(row.bills_with_return) },
                    { label: 'Avg ticket', value: bills > 0 ? fmtRs(net / bills) : '-', title: bills > 0 ? fmtRsFull(net / bills) : undefined },
                    { label: 'Return rate', value: gross > 0 ? `${safePct(returns, gross).toFixed(1)}%` : '-' },
                ]}
            />
        </CrmExpandableRow>
    );
};

export default function CrmDashboard() {
    usePageHeaderSet({
        label: 'CRM',
        title: 'CRM Overview',
        tag: 'Customer walk-ins, conversion, returns and showroom follow-up pulse.',
    });

    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const [from, setFrom] = useState(searchParams.get('from') || firstOfMonthYMD());
    const [to, setTo] = useState(searchParams.get('to') || todayYMD());
    const [data, setData] = useState(null);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState(null);
    const [openBranches, setOpenBranches] = useState({});
    const [openRsos, setOpenRsos] = useState({});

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
            const d = await crmApi.dashboard({ from, to });
            setData(d);
        } catch (e) {
            const message = getApiErrorMessage(e, 'Could not load CRM dashboard.');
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
    const branches = data?.branches || [];
    const rsos = data?.rsos || [];

    const totals = useMemo(() => branches.reduce((acc, r) => ({
        walked_in: acc.walked_in + (Number(r.walked_in) || 0),
        converted: acc.converted + (Number(r.converted) || 0),
        bills: acc.bills + (Number(r.bills) || 0),
        gross_value: acc.gross_value + (Number(r.gross_value) || 0),
        return_value: acc.return_value + (Number(r.return_value) || 0),
        net_value: acc.net_value + (Number(r.net_value) || 0),
    }), {
        walked_in: 0,
        converted: 0,
        bills: 0,
        gross_value: 0,
        return_value: 0,
        net_value: 0,
    }), [branches]);

    return (
        <div className="page sales-page crm-dashboard-page">
            <CrmRangeControls
                from={from}
                to={to}
                onFromChange={setFrom}
                onToChange={setTo}
                onRefresh={load}
                busy={busy}
            />

            {err && <CrmErrorBanner message={err} onRetry={load} />}

            <SectionHeader accent="var(--accent)">Customer Pulse</SectionHeader>
            <CrmKpiGrid className="crm-kpi-grid">
                <CrmKpiCard
                    label="Walked-in"
                    value={fmtN(kpis.walked_in)}
                    sub="New customer IDs created"
                    accent="var(--sapphire)"
                    icon={<IconReports />}
                />
                <CrmKpiCard
                    label="Converted"
                    value={fmtN(kpis.converted)}
                    sub={`${Number(kpis.conversion_pct || 0).toFixed(1)}% | ${fmtN(kpis.bill_total)} bills | ${fmtN(kpis.kitty_total)} kitty`}
                    accent="var(--emerald)"
                    icon={<IconShield />}
                />
                <CrmKpiCard
                    label="Kitty"
                    value={fmtN(kpis.kitty_total)}
                    sub={`${fmtN(kpis.kitty_only)} kitty-only | ${fmtN(kpis.bill_and_kitty)} also bought`}
                    accent="var(--sapphire)"
                    icon={<IconCalendar />}
                />
                <CrmKpiCard
                    label="Non-conversion"
                    value={fmtN(kpis.non_conversion)}
                    sub="Cold leads needing follow-up"
                    accent="var(--ruby)"
                    icon={<IconClock />}
                />
                <CrmKpiCard
                    label="Net purchase"
                    value={kpis.net_purchase_value}
                    valueTitle={fmtRsFull(kpis.net_purchase_value)}
                    currency
                    sub={`Gross ${fmtRs(kpis.gross_purchase_value)} | ${fmtN(kpis.bills)} bills`}
                    accent="var(--gold-deep)"
                    icon={<IconReports />}
                />
                <CrmKpiCard
                    label="Return value"
                    value={<>-<AnimatedRupee value={kpis.return_value} /></>}
                    valueTitle={fmtRsFull(kpis.return_value)}
                    sub={`${Number(kpis.return_pct || 0).toFixed(1)}% of gross | ${fmtN(kpis.bills_with_return)} bills`}
                    accent="var(--ruby)"
                    icon={<IconRotate />}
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
                            className="crm-showroom-panel"
                            title="Showroom Pulse"
                            meta={
                                <CrmTrendSummary
                                    label={`TOTAL | ${branches.length} ${branches.length === 1 ? 'SHOWROOM' : 'SHOWROOMS'}`}
                                    value={totals.net_value}
                                    valueTitle={fmtRsFull(totals.net_value)}
                                    currency
                                    stats={[
                                        { value: <strong>{fmtN(totals.walked_in)}</strong>, label: 'walked' },
                                        { value: <strong>{fmtN(totals.converted)}</strong>, label: 'converted' },
                                        { value: <strong>{safePct(totals.converted, totals.walked_in).toFixed(1)}%</strong>, label: 'conv' },
                                        { value: <strong>{fmtN(totals.bills)}</strong>, label: 'bills' },
                                        { value: <strong>{safePct(totals.return_value, totals.gross_value).toFixed(1)}%</strong>, label: 'returns' },
                                    ]}
                                />
                            }
                        >
                            <CrmRows>
                                {branches.map((row) => (
                                    <ShowroomRow
                                        key={row.branch_id || row.code}
                                        row={row}
                                        isOpen={!!openBranches[row.code]}
                                        onToggle={() => setOpenBranches((s) => ({ ...s, [row.code]: !s[row.code] }))}
                                        onOpenProfile={(code) => toast(`Showroom CRM detail for ${code} coming soon`)}
                                    />
                                ))}
                                {!branches.length && <CrmEmptyState>No showroom CRM data for this window.</CrmEmptyState>}
                            </CrmRows>
                        </CrmPanel>

                        <CrmPanel
                            className="crm-rso-panel"
                            title="RSO Pulse"
                            meta={
                                <CrmStatPills
                                    items={[
                                        `${fmtN(rsos.length)} shown`,
                                        `Net ${fmtRs(rsos.reduce((a, r) => a + (Number(r.net_value) || 0), 0))}`,
                                    ]}
                                />
                            }
                        >
                            <CrmRows>
                                {rsos.map((row, index) => {
                                    const key = `${row.rso_name || '_'}-${row.rso_emp_code || index}`;
                                    return (
                                        <RsoRow
                                            key={key}
                                            row={row}
                                            isOpen={!!openRsos[key]}
                                            onToggle={() => setOpenRsos((s) => ({ ...s, [key]: !s[key] }))}
                                        />
                                    );
                                })}
                                {!rsos.length && <CrmEmptyState>No RSO CRM data for this window.</CrmEmptyState>}
                            </CrmRows>
                        </CrmPanel>

                        <div className="sales-daily-row__actions">
                            <AppButton
                                variant="secondary"
                                size="sm"
                                onClick={() => navigate('/crm/non-conversion')}
                            >
                                Open non-conversion list
                            </AppButton>
                        </div>
                    </>
                )}
            </AsyncContentRegion>
        </div>
    );
}
