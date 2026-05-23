import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { crmApi } from '../../api/crm.js';
import { IconCalendar, IconClock, IconReports, IconShield } from '../../components/ui/Icons.jsx';
import { AsyncContentRegion, CardGridSkeleton } from '../../components/ui/AsyncContentRegion.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { prettyMonth } from '../../utils/numberFormat.js';
import {
    CrmBarList,
    CrmEmptyState,
    CrmErrorBanner,
    CrmExpandableRow,
    CrmKpiCard,
    CrmKpiGrid,
    CrmMetricGrid,
    CrmPanel,
    CrmRangeControls,
    CrmRows,
    CrmTrendSummary,
    SectionHeader,
    firstOfMonthYMD,
    fmtN,
    safePct,
    todayYMD,
} from './components/CrmShared.jsx';

const BUCKET_LABEL = {
    same_day: 'Same day',
    '1_to_7': '1-7 days',
    '8_to_30': '8-30 days',
    '31_to_90': '31-90 days',
    '91_to_365': '91-365 days',
    '365_plus': '365+ days',
    pre_walkin: 'Bought before walk-in',
    kitty_only: 'Kitty-only',
    never: 'Never bought',
};

const BUCKET_ORDER = [
    'same_day',
    '1_to_7',
    '8_to_30',
    '31_to_90',
    '91_to_365',
    '365_plus',
    'pre_walkin',
    'kitty_only',
    'never',
];

const bucketTone = (key) => {
    if (key === 'never') return 'var(--ruby)';
    if (key === 'kitty_only') return 'var(--sapphire)';
    if (key === 'same_day') return 'var(--emerald)';
    if (key === 'pre_walkin') return 'var(--text-muted)';
    return 'var(--gold-deep)';
};

export default function CrmConversion() {
    usePageHeaderSet({
        label: 'CRM',
        title: 'Conversion Funnel',
        tag: 'Walk-in cohorts, time-to-first-purchase and kitty conversion split.',
    });

    const [searchParams, setSearchParams] = useSearchParams();
    const [from, setFrom] = useState(searchParams.get('from') || firstOfMonthYMD());
    const [to, setTo] = useState(searchParams.get('to') || todayYMD());
    const [data, setData] = useState(null);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState(null);
    const [openMonths, setOpenMonths] = useState({});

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
            const d = await crmApi.conversion({ from, to });
            setData(d);
        } catch (e) {
            const message = getApiErrorMessage(e, 'Could not load conversion funnel.');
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

    const cohort = data?.cohort || [];
    const histogram = data?.histogram || [];
    const histogramMap = useMemo(
        () => Object.fromEntries(histogram.map((h) => [h.bucket, Number(h.n) || 0])),
        [histogram],
    );
    const histogramTotal = histogram.reduce((acc, h) => acc + (Number(h.n) || 0), 0);

    const totals = useMemo(() => cohort.reduce((acc, row) => ({
        walked: acc.walked + (Number(row.walked_in) || 0),
        ever: acc.ever + (Number(row.ever_converted) || 0),
        bill: acc.bill + (Number(row.bill_converted) || 0),
        kitty: acc.kitty + (Number(row.kitty_only) || 0),
        conv7: acc.conv7 + (Number(row.conv_7d) || 0),
        conv30: acc.conv30 + (Number(row.conv_30d) || 0),
        conv90: acc.conv90 + (Number(row.conv_90d) || 0),
        conv365: acc.conv365 + (Number(row.conv_365d) || 0),
    }), {
        walked: 0,
        ever: 0,
        bill: 0,
        kitty: 0,
        conv7: 0,
        conv30: 0,
        conv90: 0,
        conv365: 0,
    }), [cohort]);

    return (
        <div className="page sales-page crm-conversion-page">
            <CrmRangeControls
                from={from}
                to={to}
                onFromChange={setFrom}
                onToChange={setTo}
                onRefresh={load}
                busy={busy}
            />

            {err && <CrmErrorBanner message={err} onRetry={load} />}

            <SectionHeader accent="var(--accent)">Conversion Pulse</SectionHeader>
            <CrmKpiGrid className="crm-kpi-grid">
                <CrmKpiCard
                    label="Walked-in cohort"
                    value={fmtN(totals.walked)}
                    sub={`${cohort.length} walk-in months`}
                    accent="var(--sapphire)"
                    icon={<IconReports />}
                />
                <CrmKpiCard
                    label="Ever converted"
                    value={`${safePct(totals.ever, totals.walked).toFixed(1)}%`}
                    sub={`${fmtN(totals.ever)} customers | bill or kitty`}
                    accent="var(--emerald)"
                    icon={<IconShield />}
                />
                <CrmKpiCard
                    label="30-day bill conversion"
                    value={`${safePct(totals.conv30, totals.walked).toFixed(1)}%`}
                    sub={`${fmtN(totals.conv30)} customers bought within 30 days`}
                    accent="var(--gold-deep)"
                    icon={<IconClock />}
                />
                <CrmKpiCard
                    label="Kitty-only"
                    value={fmtN(totals.kitty)}
                    sub="Committed, not redeemed yet"
                    accent="var(--sapphire)"
                    icon={<IconCalendar />}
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
                            title="Cohort Cadence"
                            meta={
                                <CrmTrendSummary
                                    label={`TOTAL | ${cohort.length} ${cohort.length === 1 ? 'MONTH' : 'MONTHS'}`}
                                    value={`${safePct(totals.ever, totals.walked).toFixed(1)}%`}
                                    stats={[
                                        { value: <strong>{fmtN(totals.walked)}</strong>, label: 'walked' },
                                        { value: <strong>{fmtN(totals.ever)}</strong>, label: 'ever' },
                                        { value: <strong>{fmtN(totals.bill)}</strong>, label: 'bill' },
                                        { value: <strong>{fmtN(totals.kitty)}</strong>, label: 'kitty-only' },
                                    ]}
                                />
                            }
                        >
                            <CrmRows>
                                {cohort.map((row) => {
                                    const month = row.walkin_month;
                                    return (
                                        <CrmExpandableRow
                                            key={month}
                                            id={`crm-cohort-${month}`}
                                            badge={String(month || '').slice(5) || '-'}
                                            title={prettyMonth(month)}
                                            subtitle={`${fmtN(row.walked_in)} walked | ${fmtN(row.ever_converted)} ever | ${fmtN(row.kitty_only)} kitty-only`}
                                            value={`${Number(row.pct_ever || 0).toFixed(1)}%`}
                                            valueSub="Ever"
                                            isOpen={!!openMonths[month]}
                                            onToggle={() => setOpenMonths((s) => ({ ...s, [month]: !s[month] }))}
                                        >
                                            <CrmMetricGrid
                                                items={[
                                                    { label: 'Walked-in', value: fmtN(row.walked_in) },
                                                    { label: 'Ever converted', value: fmtN(row.ever_converted), tone: 'var(--emerald)' },
                                                    { label: 'Ever rate', value: `${Number(row.pct_ever || 0).toFixed(1)}%` },
                                                    { label: 'Bill converted', value: fmtN(row.bill_converted) },
                                                    { label: 'Kitty-only', value: fmtN(row.kitty_only), tone: 'var(--sapphire)' },
                                                    { label: 'Within 7 days', value: fmtN(row.conv_7d) },
                                                    { label: 'Within 30 days', value: fmtN(row.conv_30d) },
                                                    { label: 'Within 90 days', value: fmtN(row.conv_90d) },
                                                    { label: 'Within 365 days', value: fmtN(row.conv_365d) },
                                                ]}
                                            />
                                            <CrmBarList
                                                rows={[
                                                    {
                                                        key: '7d',
                                                        label: 'Within 7 days',
                                                        value: fmtN(row.conv_7d),
                                                        pct: safePct(row.conv_7d, row.walked_in),
                                                        tone: 'var(--emerald)',
                                                    },
                                                    {
                                                        key: '30d',
                                                        label: 'Within 30 days',
                                                        value: fmtN(row.conv_30d),
                                                        pct: safePct(row.conv_30d, row.walked_in),
                                                        tone: 'var(--gold-deep)',
                                                    },
                                                    {
                                                        key: '90d',
                                                        label: 'Within 90 days',
                                                        value: fmtN(row.conv_90d),
                                                        pct: safePct(row.conv_90d, row.walked_in),
                                                        tone: 'var(--sapphire)',
                                                    },
                                                    {
                                                        key: 'never',
                                                        label: 'Not converted',
                                                        value: fmtN(Math.max((Number(row.walked_in) || 0) - (Number(row.ever_converted) || 0), 0)),
                                                        pct: safePct(Math.max((Number(row.walked_in) || 0) - (Number(row.ever_converted) || 0), 0), row.walked_in),
                                                        tone: 'var(--ruby)',
                                                    },
                                                ]}
                                            />
                                        </CrmExpandableRow>
                                    );
                                })}
                                {!cohort.length && <CrmEmptyState>No cohort data for this window.</CrmEmptyState>}
                            </CrmRows>
                        </CrmPanel>

                        <CrmPanel
                            title="Time-to-First-Purchase"
                            meta={
                                <CrmTrendSummary
                                    label="HISTOGRAM TOTAL"
                                    value={fmtN(histogramTotal)}
                                    stats={[
                                        { value: <strong>{fmtN(histogramMap.same_day || 0)}</strong>, label: 'same day' },
                                        { value: <strong>{fmtN(histogramMap.never || 0)}</strong>, label: 'never' },
                                        { value: <strong>{fmtN(histogramMap.kitty_only || 0)}</strong>, label: 'kitty-only' },
                                    ]}
                                />
                            }
                        >
                            {histogramTotal > 0 ? (
                                <CrmBarList
                                    rows={BUCKET_ORDER.map((key) => {
                                        const n = histogramMap[key] || 0;
                                        return {
                                            key,
                                            label: BUCKET_LABEL[key],
                                            value: fmtN(n),
                                            pct: safePct(n, histogramTotal),
                                            tone: bucketTone(key),
                                        };
                                    })}
                                />
                            ) : (
                                <CrmEmptyState>No histogram data for this window.</CrmEmptyState>
                            )}
                        </CrmPanel>
                    </>
                )}
            </AsyncContentRegion>
        </div>
    );
}
