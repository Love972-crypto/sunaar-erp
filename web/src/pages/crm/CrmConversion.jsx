/* CRM Conversion Funnel — Anvatrix lists. Same conversion APIs; walk-ins stay separate. */

import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { crmApi } from '../../api/crm.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { prettyMonth } from '../../utils/numberFormat.js';
import { Surface, PageHeader } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, RecordList, SkeletonRows, Stat } from '../../anvatrix/Data.jsx';
import { MISSING } from '../../anvatrix/format.js';
import {
    RegistrationBasisNote,
    CrmToolbar,
    firstOfMonthYMD, todayYMD,
    fmtN, formatDate,
    known, countText, pctOf, pctText, knownOr,
} from './components/CrmShared.jsx';
import { useWalkinMetrics, walkinBasisSentence, WalkinKpiCard } from './components/CrmWalkins.jsx';

const REGISTERED_LABEL = 'Customer IDs registered';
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

const COHORT_KEYS = ['walked_in', 'ever_converted', 'bill_converted', 'kitty_only', 'conv_7d', 'conv_30d', 'conv_90d', 'conv_365d'];

function Section({ id, title, sub, children, loading, empty, emptyTitle, emptyBody }) {
    return (
        <section className="ax-section" id={id} aria-label={title}>
            <div className="ax-pagehead" style={{ marginBottom: 'var(--space-2)' }}>
                <div>
                    <h2 className="ax-section-title">{title}</h2>
                    {sub ? <p className="ax-section-sub">{sub}</p> : null}
                </div>
            </div>
            {loading ? <SkeletonRows count={6} /> : null}
            {!loading && empty ? <EmptyState title={emptyTitle} body={emptyBody} /> : null}
            {!loading && !empty ? children : null}
        </section>
    );
}

export default function CrmConversion() {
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

    const q = useApiQuery(
        ['crm', 'conversion', { from, to }],
        () => crmApi.conversion({ from, to }),
    );
    const data = q.data;
    const busy = q.isFetching;
    const err = q.error;
    const load = q.refetch;
    const firstLoad = !data && !err;

    useEffect(() => { if (q.error) toast.error(q.error); }, [q.error]);

    const walkins = useWalkinMetrics({ from, to });
    const refreshAll = () => { load(); walkins.refetch(); };

    const cohort = useMemo(() => data?.cohort || [], [data]);
    const histogram = useMemo(() => data?.histogram || [], [data]);
    const histogramMap = useMemo(
        () => Object.fromEntries(histogram.map((h) => [h.bucket, Number(h.n) || 0])),
        [histogram],
    );
    const histogramTotal = histogram.reduce((acc, h) => acc + (Number(h.n) || 0), 0);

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

    const cohortItems = cohort.map((row) => {
        const month = row.walkin_month;
        const registered = row.walked_in;
        const ever = row.ever_converted;
        const notConv = notConvertedOf(registered, ever);
        const pctEver = knownOr(row.pct_ever, pctOf(ever, registered));
        return {
            id: String(month),
            title: prettyMonth(month),
            meta: String(month || ''),
            figure: pctText(pctEver),
            facts: [
                { k: REGISTERED_LABEL, v: countText(registered) },
                { k: 'Ever converted', v: countText(ever) },
                { k: 'Ever %', v: pctText(pctEver) },
                { k: 'Bill converted', v: countText(row.bill_converted) },
                { k: 'Kitty-only', v: countText(row.kitty_only) },
                { k: '≤7 days', v: countText(row.conv_7d) },
                { k: '≤30 days', v: countText(row.conv_30d) },
                { k: '≤90 days', v: countText(row.conv_90d) },
                { k: '≤365 days', v: countText(row.conv_365d) },
                { k: 'Not converted', v: countText(notConv) },
            ],
        };
    });

    const totalItem = cohort.length ? [{
        id: 'cohort-total',
        title: `Total · ${monthsText}`,
        figure: pctText(pctOf(totals.ever_converted, totals.walked_in)),
        facts: [
            { k: REGISTERED_LABEL, v: countText(totals.walked_in) },
            { k: 'Ever converted', v: countText(totals.ever_converted) },
            { k: 'Ever %', v: pctText(pctOf(totals.ever_converted, totals.walked_in)) },
            { k: 'Bill converted', v: countText(totals.bill_converted) },
            { k: 'Kitty-only', v: countText(totals.kitty_only) },
            { k: '≤7 days', v: countText(totals.conv_7d) },
            { k: '≤30 days', v: countText(totals.conv_30d) },
            { k: '≤90 days', v: countText(totals.conv_90d) },
            { k: '≤365 days', v: countText(totals.conv_365d) },
            { k: 'Not converted', v: countText(notConvertedOf(totals.walked_in, totals.ever_converted)) },
        ],
    }] : [];

    return (
        <Surface>
            <div className="crx crm-conversion-page">
            <PageHeader
                title="Conversion Funnel"
                subtitle="Customer ID registration cohorts, time-to-first-purchase and kitty conversion split."
                primary={(
                    <Button
                        label={busy || walkins.isFetching ? 'Refreshing…' : 'Refresh'}
                        variant="secondary"
                        disabled={busy || walkins.isFetching}
                        onClick={refreshAll}
                    />
                )}
            />

            <CrmToolbar
                ariaLabel="Conversion dates"
                from={from}
                to={to}
                onFrom={(value) => setFrom(value || firstOfMonthYMD())}
                onTo={(value) => setTo(value || todayYMD())}
            />

            <RegistrationBasisNote basis={data?.basis} subject={BASIS_SUBJECT} walkinSentence={walkinBasisSentence(walkins)} />

            {err && (
                <Banner
                    tone="danger"
                    title="Conversion could not load"
                    body={String(err)}
                    action={<Button label="Retry" variant="ghost" onClick={load} />}
                />
            )}

            {!err && (
                <>
                    <div className="ax-field-grid">
                        {firstLoad ? <SkeletonRows count={5} /> : (
                            <>
                                <Stat
                                    label={REGISTERED_LABEL}
                                    value={countText(totals.walked_in)}
                                    missing={!known(totals.walked_in) ? MISSING.noData : undefined}
                                    caption={`${monthsText} · not visits`}
                                />
                                {/* Beside the customer-ID cohort, never added to it (U260). */}
                                <WalkinKpiCard query={walkins} />
                                <Stat
                                    label="Ever Converted"
                                    value={pctText(pctOf(totals.ever_converted, totals.walked_in))}
                                    missing={pctOf(totals.ever_converted, totals.walked_in) == null ? MISSING.noData : undefined}
                                    caption={`${countText(totals.ever_converted)} customers · bill or kitty`}
                                />
                                <Stat
                                    label="30-Day Bill Conversion"
                                    value={pctText(pctOf(totals.conv_30d, totals.walked_in))}
                                    missing={pctOf(totals.conv_30d, totals.walked_in) == null ? MISSING.noData : undefined}
                                    caption={`${countText(totals.conv_30d)} bought within 30 days of ID registration`}
                                />
                                <Stat
                                    label="Kitty-only"
                                    value={countText(totals.kitty_only)}
                                    missing={!known(totals.kitty_only) ? MISSING.noData : undefined}
                                    caption="committed, not redeemed yet"
                                />
                            </>
                        )}
                    </div>

                    <Section
                        id="crx-histogram"
                        title="Time-to-First-Purchase"
                        sub={firstLoad ? rangeLabel : `${fmtN(histogramTotal)} customer ${histogramTotal === 1 ? 'ID' : 'IDs'} · ${rangeLabel}`}
                        loading={firstLoad}
                        empty={!firstLoad && histogramTotal === 0}
                        emptyTitle="No histogram data"
                        emptyBody="No histogram data for this window."
                    >
                        <RecordList
                            items={BUCKET_ORDER.map((key) => {
                                const n = histogramMap[key] || 0;
                                const pct = histogramTotal > 0 ? (n / histogramTotal) * 100 : 0;
                                return {
                                    id: key,
                                    title: BUCKET_LABEL[key],
                                    figure: fmtN(n),
                                    facts: [
                                        { k: 'Customer IDs', v: fmtN(n) },
                                        { k: 'Share of histogram', v: `${pct.toFixed(1)}%` },
                                    ],
                                };
                            })}
                        />
                    </Section>

                    <Section
                        id="crx-cohort"
                        title="Cohort Cadence"
                        sub={firstLoad ? 'conversion by window' : `${monthsText} · conversion by window`}
                        loading={firstLoad}
                        empty={!firstLoad && !cohort.length}
                        emptyTitle="No customer IDs registered"
                        emptyBody="No customer IDs registered in this window."
                    >
                        <RecordList items={[...cohortItems, ...totalItem]} />
                    </Section>
                </>
            )}
            </div>
        </Surface>
    );
}
