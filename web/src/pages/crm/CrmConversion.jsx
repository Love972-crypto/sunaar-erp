/* CRM Conversion Funnel — kitni jaldi convert hote hain.
 *
 * Answers, in order: cohort me kitne NAYE customer ID bane, kitne EVER converted
 * (bill ya kitty), 30-din ki bill conversion, kitty-only commitment —
 * fir time-to-first-purchase histogram aur month-wise cohort grid.
 *
 * Data: /crm/conversion (cohort months + histogram buckets),
 * branch-scoped server-side. Locked definitions live in
 * docs/CONNECTION_AND_CONVERSION.md — don't reinterpret here.
 *
 * UI contract: .sov toolbar/tables + master KpiCard/SectionCard, ONE
 * BrandLoader gated on data EXISTENCE. Styles: styles/crm-pages.css.
 */

import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { crmApi } from '../../api/crm.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { prettyMonth } from '../../utils/numberFormat.js';
import { BrandLoader, SectionCard as Section } from '../../components/shared/index.js';
import { IconUsers, IconUserCheck, IconClock, IconCoins } from '../../components/ui/Icons.jsx';
import {
    CrmToolbar, CrmKpiCard, CrmErrorBanner, CrmStaleNotice, CrmEmptyState,
    CrmBars, ShareBar, SoftChip,
    TONES, firstOfMonthYMD, todayYMD,
    fmtN, safePct, pctStr, formatDate,
} from './components/CrmShared.jsx';
import '../../styles/crm-pages.css';

const BUCKET_LABEL = {
    same_day: 'Same day',
    '1_to_7': '1-7 days',
    '8_to_30': '8-30 days',
    '31_to_90': '31-90 days',
    '91_to_365': '91-365 days',
    '365_plus': '365+ days',
    pre_walkin: 'Bought before registration',
    kitty_only: 'Kitty-only',
    never: 'Never bought',
};

const BUCKET_ORDER = [
    'same_day', '1_to_7', '8_to_30', '31_to_90', '91_to_365', '365_plus',
    'pre_walkin', 'kitty_only', 'never',
];

const bucketTone = (key) => {
    if (key === 'never') return TONES.rose;
    if (key === 'kitty_only') return TONES.sky;
    if (key === 'same_day') return TONES.emerald;
    if (key === 'pre_walkin') return TONES.slate;
    return TONES.amber;
};

export default function CrmConversion() {
    usePageHeaderSet({
        label: 'CRM',
        title: 'Conversion Funnel',
        tag: 'New-customer cohorts, time-to-first-purchase and kitty conversion split.',
    });

    const [searchParams, setSearchParams] = useSearchParams();
    const [from, setFrom] = useState(searchParams.get('from') || firstOfMonthYMD());
    const [to, setTo] = useState(searchParams.get('to') || todayYMD());

    useEffect(() => {
        const sp = new URLSearchParams(searchParams);
        sp.set('from', from);
        sp.set('to', to);
        setSearchParams(sp, { replace: true });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [from, to]);

    /* React Query: cached 60s, instant on revisit. Key varies by range so each
       window caches independently. (No mutations on this page → no invalidate.) */
    const q = useApiQuery(
        ['crm', 'conversion', { from, to }],
        () => crmApi.conversion({ from, to }),
        /* Date-window-only key — keep the previous cohort visible while the new
           window loads instead of blanking the page to the loader. */
        { placeholderData: (previous) => previous },
    );
    const data = q.data;
    const busy = q.isFetching;
    const err  = q.error;
    const stale = q.backgroundError;
    const load = q.refetch;

    /* Surface load failures the way the old loader did (toast on error). */
    useEffect(() => { if (q.error) toast.error(q.error); }, [q.error]);

    /* ── derived ── */
    const cohort = data?.cohort || [];
    const histogram = data?.histogram || [];
    const histogramMap = useMemo(
        () => Object.fromEntries(histogram.map((h) => [h.bucket, Number(h.n) || 0])),
        [histogram],
    );
    const histogramTotal = histogram.reduce((acc, h) => acc + (Number(h.n) || 0), 0);

    const totals = useMemo(() => cohort.reduce((acc, row) => ({
        walked:  acc.walked  + (Number(row.walked_in) || 0),
        ever:    acc.ever    + (Number(row.ever_converted) || 0),
        bill:    acc.bill    + (Number(row.bill_converted) || 0),
        kitty:   acc.kitty   + (Number(row.kitty_only) || 0),
        conv7:   acc.conv7   + (Number(row.conv_7d) || 0),
        conv30:  acc.conv30  + (Number(row.conv_30d) || 0),
        conv90:  acc.conv90  + (Number(row.conv_90d) || 0),
        conv365: acc.conv365 + (Number(row.conv_365d) || 0),
    }), { walked: 0, ever: 0, bill: 0, kitty: 0, conv7: 0, conv30: 0, conv90: 0, conv365: 0 }), [cohort]);

    const rangeLabel = `${formatDate(from)} → ${formatDate(to)}`;

    /* ── render ── */
    return (
        <div className="page crx crm-conversion-page">

            <CrmToolbar
                from={from} to={to} onFrom={setFrom} onTo={setTo}
                onRefresh={load} busy={busy}
                ariaLabel="Registration window"
            />

            {err && <CrmErrorBanner message={err} onRetry={load} />}
            {stale && !err && <CrmStaleNotice message={stale} onRetry={load} busy={busy} />}

            {/* ONE Brand loader until data EXISTS — the KPI strip sums the
               cohort and would flash zeros during the first load. */}
            {!data ? (
                !err && <BrandLoader label="Loading conversion funnel…" className="sov-pageloader" />
            ) : (
            <>
            {/* ── KPI row — the funnel verdict ── */}
            <div className="sov-kpis">
                <CrmKpiCard
                    accent="indigo"
                    icon={<IconUsers size={16} />}
                    label="New-Customer Cohort"
                    value={fmtN(totals.walked)}
                    sub={`${cohort.length} registration months`}
                />
                <CrmKpiCard
                    accent="emerald"
                    icon={<IconUserCheck size={16} />}
                    label="Ever Converted"
                    value={pctStr(totals.ever, totals.walked)}
                    sub={`${fmtN(totals.ever)} customers · bill or kitty`}
                />
                <CrmKpiCard
                    accent="amber"
                    icon={<IconClock size={16} />}
                    label="30-Day Bill Conversion"
                    value={pctStr(totals.conv30, totals.walked)}
                    sub={`${fmtN(totals.conv30)} customers bought within 30 days`}
                />
                <CrmKpiCard
                    accent="cyan"
                    icon={<IconCoins size={16} />}
                    label="Kitty-only"
                    value={fmtN(totals.kitty)}
                    sub="committed, not redeemed yet"
                />
            </div>

            {/* Source disclosure (owner rule): the cohort denominator is customer
                IDs created, not counted reception visits. */}
            <p className="crx-source-note" role="note">
                Each cohort is the customer IDs registered in that month, not reception walk-ins.
                Conversion percentages are a share of those new IDs. Actual visit counts live in
                the Reception register and are not connected to this report.
            </p>

            {/* ── Time-to-first-purchase — the speed read ── */}
            <Section
                id="crx-histogram"
                title="Time-to-First-Purchase"
                sub={`${fmtN(histogramTotal)} customers · ${rangeLabel}`}
            >
                {histogramTotal > 0 ? (
                    <CrmBars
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
            </Section>

            {/* ── Cohort cadence (month-wise) ── */}
            <Section
                id="crx-cohort"
                title="Cohort Cadence"
                sub={`${cohort.length} registration months · conversion by window`}
            >
                <div className={`sov-table sov-table--cohort ${busy ? 'is-busy' : ''}`} role="table" aria-label="Registration cohort conversion">
                    <div className="sov-tr sov-tr--head" role="row">
                        <span role="columnheader">Cohort</span>
                        <span role="columnheader" className="num">New IDs</span>
                        <span role="columnheader" className="num hide-sm">Ever</span>
                        <span role="columnheader" className="num">Ever %</span>
                        <span role="columnheader" className="num hide-md">Bill</span>
                        <span role="columnheader" className="num hide-md">Kitty-only</span>
                        <span role="columnheader" className="num hide-md">≤7d</span>
                        <span role="columnheader" className="num hide-sm">≤30d</span>
                        <span role="columnheader" className="num hide-md">≤90d</span>
                        <span role="columnheader" className="num hide-md">≤365d</span>
                        <span role="columnheader" className="num hide-sm">Not conv</span>
                    </div>

                    {cohort.map((row) => {
                        const month = row.walkin_month;
                        const walked = Number(row.walked_in) || 0;
                        const ever = Number(row.ever_converted) || 0;
                        const notConv = Math.max(walked - ever, 0);
                        const pctEver = Number(row.pct_ever) || safePct(ever, walked);
                        return (
                            <div key={month} className="sov-tr" role="row">
                                <span className="sov-entity" role="cell">
                                    <SoftChip>{String(month || '').slice(5) || '—'}</SoftChip>
                                    <span className="sov-entity__name">{prettyMonth(month)}</span>
                                </span>
                                <span className="num" role="cell">{fmtN(walked)}</span>
                                <span className="num hide-sm" role="cell">{fmtN(ever)}</span>
                                <span className="num" role="cell">
                                    <ShareBar pct={pctEver} />
                                    {pctEver.toFixed(1)}%
                                </span>
                                <span className="num hide-md" role="cell">{fmtN(row.bill_converted)}</span>
                                <span className="num hide-md" role="cell">{fmtN(row.kitty_only)}</span>
                                <span className="num hide-md" role="cell">{fmtN(row.conv_7d)}</span>
                                <span className="num hide-sm" role="cell">{fmtN(row.conv_30d)}</span>
                                <span className="num hide-md" role="cell">{fmtN(row.conv_90d)}</span>
                                <span className="num hide-md" role="cell">{fmtN(row.conv_365d)}</span>
                                <span className="num crx-neg hide-sm" role="cell">{fmtN(notConv)}</span>
                            </div>
                        );
                    })}

                    {cohort.length > 0 && (
                        <div className="sov-tr crx-total" role="row">
                            <span className="crx-total__label" role="cell">Total · {cohort.length} months</span>
                            <span className="num" role="cell">{fmtN(totals.walked)}</span>
                            <span className="num hide-sm" role="cell">{fmtN(totals.ever)}</span>
                            <span className="num" role="cell">{pctStr(totals.ever, totals.walked)}</span>
                            <span className="num hide-md" role="cell">{fmtN(totals.bill)}</span>
                            <span className="num hide-md" role="cell">{fmtN(totals.kitty)}</span>
                            <span className="num hide-md" role="cell">{fmtN(totals.conv7)}</span>
                            <span className="num hide-sm" role="cell">{fmtN(totals.conv30)}</span>
                            <span className="num hide-md" role="cell">{fmtN(totals.conv90)}</span>
                            <span className="num hide-md" role="cell">{fmtN(totals.conv365)}</span>
                            <span className="num hide-sm" role="cell">{fmtN(Math.max(totals.walked - totals.ever, 0))}</span>
                        </div>
                    )}
                    {!cohort.length && <CrmEmptyState>No cohort data for this window.</CrmEmptyState>}
                </div>
            </Section>
            </>
            )}
        </div>
    );
}
