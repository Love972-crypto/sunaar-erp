/* CRM Conversion Funnel — kitni jaldi convert hote hain.
 *
 * Answers, in order: cohort mein kitne customer ID REGISTER hue, kitne EVER
 * converted (bill ya kitty), 30-din ki bill conversion, kitty-only
 * commitment — fir time-to-first-purchase histogram aur month-wise cohort grid.
 *
 * Label basis (owner decision OQ-03, batch 6; W10-06): a cohort is the CRM
 * customer IDs created in a month (crm.v_customers created_date). It is NOT a
 * visit count, so the cohort reads "Customer IDs registered", never walk-ins.
 * The API keeps its legacy field names (walked_in, walkin_month, the
 * pre_walkin bucket) and names the basis in its `basis` field (U261); the
 * page states it in the shared RegistrationBasisNote (CrmShared). Walk-ins
 * come only from imported reception register visits (U260):
 * the "Walk-ins (reception register)" card reads GET /crm/visits/metrics as
 * its own query (components/CrmWalkins.jsx), so its failure reads "Could not
 * load" on that card only. The basis note follows totals.coverage. No cohort
 * or conversion figure is ever computed from walk-ins.
 *
 * Data: /crm/conversion (cohort months + histogram buckets),
 * branch-scoped server-side. Locked definitions live in
 * docs/CONNECTION_AND_CONVERSION.md — don't reinterpret here.
 *
 * Missing is not zero: a cohort figure the API did not send reads "No data",
 * and a percentage over no registered ID reads "No data", never 0.0%. An
 * empty window is a real zero (no customer ID was registered in it).
 *
 * UI contract: .sov toolbar/tables + master KpiCard/SectionCard. First load
 * renders the page's own layout as skeletons (KpiCard loading, SectionCard
 * loading) until data EXISTS, so no zero-value figure ever flashes (W7-02).
 * A load failure shows one error banner with retry. Styles:
 * styles/crm-pages.css.
 */

import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { crmApi } from '../../api/crm.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { prettyMonth } from '../../utils/numberFormat.js';
import { SectionCard as Section } from '../../components/shared/index.js';
import { IconUsers, IconUserCheck, IconClock, IconCoins } from '../../components/ui/Icons.jsx';
import {
    CrmToolbar, CrmKpiCard, CrmErrorBanner, CrmEmptyState,
    CrmBars, ShareBar, SoftChip, RegistrationBasisNote,
    TONES, firstOfMonthYMD, todayYMD,
    fmtN, safePct, formatDate,
    NO_DATA, known, countText, pctOf, pctText, knownOr,
} from './components/CrmShared.jsx';
import { useWalkinMetrics, walkinBasisSentence, WalkinKpiCard } from './components/CrmWalkins.jsx';
import '../../styles/crm-pages.css';

/* ─── Label basis (OQ-03) ───────────────────────────────────────────── */

const REGISTERED_LABEL = 'Customer IDs registered';
/* What a cohort rests on (the note's own sentence); the lead and the walk-in
   sentence come from RegistrationBasisNote and walkinBasisSentence (U260). */
const BASIS_SUBJECT = 'Each cohort is the CRM customer IDs created in a month, not showroom visits.';

const BUCKET_LABEL = {
    same_day: 'Same day',
    '1_to_7': '1-7 days',
    '8_to_30': '8-30 days',
    '31_to_90': '31-90 days',
    '91_to_365': '91-365 days',
    '365_plus': '365+ days',
    pre_walkin: 'Bought before ID registered',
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

/* ─── Missing-data presentation ─────────────────────────────────────── */

/* NO_DATA, known, countText, pctOf, pctText and knownOr come from
   CrmShared (U261): a figure the API did not send reads "No data", never 0. */

const COHORT_KEYS = ['walked_in', 'ever_converted', 'bill_converted', 'kitty_only', 'conv_7d', 'conv_30d', 'conv_90d', 'conv_365d'];

/* Cells that read "No data" in a muted tone when the figure is unknown. */
const NumCell = ({ missing, className = '', children }) => (
    <span
        className={['num', className, missing ? 'sov-muted' : ''].filter(Boolean).join(' ')}
        role="cell"
        title={missing ? NO_DATA : undefined}
    >
        {missing ? NO_DATA : children}
    </span>
);

export default function CrmConversion() {
    usePageHeaderSet({
        label: 'CRM',
        title: 'Conversion Funnel',
        tag: 'Customer ID registration cohorts, time-to-first-purchase and kitty conversion split.',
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
    );
    const data = q.data;
    const busy = q.isFetching;
    const err  = q.error;
    const load = q.refetch;
    /* First load: the page's own layout as skeletons, never zero figures. */
    const firstLoad = !data && !err;

    /* Surface load failures the way the old loader did (toast on error). */
    useEffect(() => { if (q.error) toast.error(q.error); }, [q.error]);

    /* Walk-ins (reception register): an independent query for the same
       window. Its failure shows on the walk-in card only. This page has no
       showroom filter, so the server's own scope applies. */
    const walkins = useWalkinMetrics({ from, to });
    const refreshAll = () => { load(); walkins.refetch(); };

    /* ── derived ── */
    const cohort = useMemo(() => data?.cohort || [], [data]);
    const histogram = useMemo(() => data?.histogram || [], [data]);
    /* Histogram buckets are GROUP BY counts: an absent bucket is a real 0. */
    const histogramMap = useMemo(
        () => Object.fromEntries(histogram.map((h) => [h.bucket, Number(h.n) || 0])),
        [histogram],
    );
    const histogramTotal = histogram.reduce((acc, h) => acc + (Number(h.n) || 0), 0);

    /* Totals add only known figures. An empty window is a real 0 (no
       customer ID registered); a column no month reported stays null. */
    const totals = useMemo(() => {
        const sums = Object.fromEntries(COHORT_KEYS.map((key) => [key, cohort.length ? null : 0]));
        for (const row of cohort) {
            for (const key of COHORT_KEYS) {
                if (known(row[key])) sums[key] = (sums[key] ?? 0) + Number(row[key]);
            }
        }
        return sums;
    }, [cohort]);
    const notConvertedOf = (registered, ever) => (known(registered) && known(ever)
        ? Math.max(Number(registered) - Number(ever), 0)
        : null);

    const rangeLabel = `${formatDate(from)} → ${formatDate(to)}`;
    const monthsText = `${cohort.length} registration ${cohort.length === 1 ? 'month' : 'months'}`;

    /* ── render ── */
    return (
        <div className="page crx crm-conversion-page">

            <CrmToolbar
                from={from} to={to} onFrom={setFrom} onTo={setTo}
                onRefresh={refreshAll} busy={busy || walkins.isFetching}
                ariaLabel="Customer ID registration window"
            />

            {/* Label basis (OQ-03): shown in every state, loading included. */}
            <RegistrationBasisNote basis={data?.basis} subject={BASIS_SUBJECT} walkinSentence={walkinBasisSentence(walkins)} />

            {err && <CrmErrorBanner message={err} onRetry={load} />}

            {/* Skeleton layout until data EXISTS — the KPI strip sums the
               cohort and would flash zeros during the first load. A failed
               first load shows only the error banner above. */}
            {!err && (
            <>
            {/* ── KPI row — the funnel verdict ── */}
            <div className="sov-kpis">
                <CrmKpiCard
                    accent="indigo"
                    icon={<IconUsers size={16} />}
                    label={REGISTERED_LABEL}
                    loading={firstLoad}
                    value={countText(totals.walked_in)}
                    sub={`${monthsText} · not visits`}
                />
                {/* Beside the customer-ID cohort, never added to it (U260). */}
                <WalkinKpiCard query={walkins} />
                <CrmKpiCard
                    accent="emerald"
                    icon={<IconUserCheck size={16} />}
                    label="Ever Converted"
                    loading={firstLoad}
                    value={pctText(pctOf(totals.ever_converted, totals.walked_in))}
                    sub={`${countText(totals.ever_converted)} customers · bill or kitty`}
                />
                <CrmKpiCard
                    accent="amber"
                    icon={<IconClock size={16} />}
                    label="30-Day Bill Conversion"
                    loading={firstLoad}
                    value={pctText(pctOf(totals.conv_30d, totals.walked_in))}
                    sub={`${countText(totals.conv_30d)} bought within 30 days of ID registration`}
                />
                <CrmKpiCard
                    accent="cyan"
                    icon={<IconCoins size={16} />}
                    label="Kitty-only"
                    loading={firstLoad}
                    value={countText(totals.kitty_only)}
                    sub="committed, not redeemed yet"
                />
            </div>

            {/* ── Time-to-first-purchase — the speed read ── */}
            <Section
                id="crx-histogram"
                title="Time-to-First-Purchase"
                sub={firstLoad ? rangeLabel : `${fmtN(histogramTotal)} customer ${histogramTotal === 1 ? 'ID' : 'IDs'} · ${rangeLabel}`}
                loading={firstLoad}
                skeletonRows={6}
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
                sub={firstLoad ? 'conversion by window' : `${monthsText} · conversion by window`}
                loading={firstLoad}
                skeletonRows={6}
            >
                <div className={`sov-table sov-table--cohort ${busy ? 'is-busy' : ''}`} role="table" aria-label="Registration cohort conversion">
                    <div className="sov-tr sov-tr--head" role="row">
                        <span role="columnheader">Cohort</span>
                        {/* Customer IDs registered: the full label is the title and accessible
                           name; the 48-52px phone track only fits "IDs reg.". */}
                        <span role="columnheader" className="num" title={REGISTERED_LABEL} aria-label={REGISTERED_LABEL}>IDs reg.</span>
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
                        const registered = row.walked_in;
                        const ever = row.ever_converted;
                        const notConv = notConvertedOf(registered, ever);
                        const pctEver = knownOr(row.pct_ever, pctOf(ever, registered));
                        return (
                            <div key={month} className="sov-tr" role="row">
                                <span className="sov-entity" role="cell">
                                    <SoftChip>{String(month || '').slice(5) || '—'}</SoftChip>
                                    <span className="sov-entity__name">{prettyMonth(month)}</span>
                                </span>
                                <NumCell missing={!known(registered)}>{fmtN(registered)}</NumCell>
                                <NumCell missing={!known(ever)} className="hide-sm">{fmtN(ever)}</NumCell>
                                <NumCell missing={pctEver === null}>
                                    <ShareBar pct={pctEver} />
                                    {pctText(pctEver)}
                                </NumCell>
                                <NumCell missing={!known(row.bill_converted)} className="hide-md">{fmtN(row.bill_converted)}</NumCell>
                                <NumCell missing={!known(row.kitty_only)} className="hide-md">{fmtN(row.kitty_only)}</NumCell>
                                <NumCell missing={!known(row.conv_7d)} className="hide-md">{fmtN(row.conv_7d)}</NumCell>
                                <NumCell missing={!known(row.conv_30d)} className="hide-sm">{fmtN(row.conv_30d)}</NumCell>
                                <NumCell missing={!known(row.conv_90d)} className="hide-md">{fmtN(row.conv_90d)}</NumCell>
                                <NumCell missing={!known(row.conv_365d)} className="hide-md">{fmtN(row.conv_365d)}</NumCell>
                                <NumCell missing={notConv === null} className="crx-neg hide-sm">{fmtN(notConv)}</NumCell>
                            </div>
                        );
                    })}

                    {cohort.length > 0 && (
                        <div className="sov-tr crx-total" role="row">
                            <span className="crx-total__label" role="cell">Total · {monthsText}</span>
                            <NumCell missing={!known(totals.walked_in)}>{fmtN(totals.walked_in)}</NumCell>
                            <NumCell missing={!known(totals.ever_converted)} className="hide-sm">{fmtN(totals.ever_converted)}</NumCell>
                            <NumCell missing={pctOf(totals.ever_converted, totals.walked_in) === null}>
                                {pctText(pctOf(totals.ever_converted, totals.walked_in))}
                            </NumCell>
                            <NumCell missing={!known(totals.bill_converted)} className="hide-md">{fmtN(totals.bill_converted)}</NumCell>
                            <NumCell missing={!known(totals.kitty_only)} className="hide-md">{fmtN(totals.kitty_only)}</NumCell>
                            <NumCell missing={!known(totals.conv_7d)} className="hide-md">{fmtN(totals.conv_7d)}</NumCell>
                            <NumCell missing={!known(totals.conv_30d)} className="hide-sm">{fmtN(totals.conv_30d)}</NumCell>
                            <NumCell missing={!known(totals.conv_90d)} className="hide-md">{fmtN(totals.conv_90d)}</NumCell>
                            <NumCell missing={!known(totals.conv_365d)} className="hide-md">{fmtN(totals.conv_365d)}</NumCell>
                            <NumCell missing={notConvertedOf(totals.walked_in, totals.ever_converted) === null} className="hide-sm">
                                {fmtN(notConvertedOf(totals.walked_in, totals.ever_converted))}
                            </NumCell>
                        </div>
                    )}
                    {!cohort.length && <CrmEmptyState>No customer IDs registered in this window.</CrmEmptyState>}
                </div>
            </Section>
            </>
            )}
        </div>
    );
}
