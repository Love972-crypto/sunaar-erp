/* CRM Data Fill Rate — Anvatrix lists. Same data-fill APIs; missing stays words. */

import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { crmApi } from '../../api/crm.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { fetchAllPages, toReportCsv, downloadCsv } from '../../utils/csv.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { Surface, PageHeader } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows, Stat } from '../../anvatrix/Data.jsx';
import { MISSING } from '../../anvatrix/format.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import {
    CrmToolbar, todayYMD, countText, known, safePct,
} from './components/CrmShared.jsx';

const fyStartYMD = () => {
    const d = new Date();
    const y = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
    return `${y}-04-01`;
};

const fillPctText = (pct) => (pct !== null && pct !== undefined && pct !== '' && Number.isFinite(Number(pct))
    ? `${pct}%`
    : 'No data');

const NA_MEANING = 'Not applicable — this field applies to no customer in this window';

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

export default function CrmDataFillRate() {
    const [searchParams, setSearchParams] = useSearchParams();
    const [from, setFrom] = useState(searchParams.get('from') || fyStartYMD());
    const [to, setTo] = useState(searchParams.get('to') || todayYMD());
    const [showroomPage, setShowroomPage] = useState(() => Math.max(1, Math.trunc(Number(searchParams.get('showroomPage')) || 1)));
    const [rsoPage, setRsoPage] = useState(() => Math.max(1, Math.trunc(Number(searchParams.get('rsoPage')) || 1)));
    const [exporting, setExporting] = useState(false);

    const updateFrom = (value) => {
        setFrom(value);
        setShowroomPage(1);
        setRsoPage(1);
    };
    const updateTo = (value) => {
        setTo(value);
        setShowroomPage(1);
        setRsoPage(1);
    };

    useEffect(() => {
        const sp = new URLSearchParams(searchParams);
        sp.set('from', from);
        sp.set('to', to);
        sp.set('showroomPage', String(showroomPage));
        sp.set('rsoPage', String(rsoPage));
        setSearchParams(sp, { replace: true });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [from, to, showroomPage, rsoPage]);

    const q = useApiQuery(
        ['crm', 'data-fill', {
            from, to,
            showroomPage, showroomPerPage: PAGINATION_PAGE_SIZE,
            rsoPage, rsoPerPage: PAGINATION_PAGE_SIZE,
        }],
        () => crmApi.dataFill({
            from, to,
            showroomPage, showroomPerPage: PAGINATION_PAGE_SIZE,
            rsoPage, rsoPerPage: PAGINATION_PAGE_SIZE,
        }),
        { placeholderData: (prev) => prev },
    );
    const data = q.data;
    const busy = q.isFetching;
    const err = q.error;
    const load = q.refetch;
    const firstLoad = !data && !err;

    useEffect(() => { if (q.error) toast.error(q.error); }, [q.error]);

    const fields = data?.fields || [];
    const totals = data?.totals;
    const byShow = data?.byShowroom || [];
    const byRso = data?.byRso || [];
    const showroomPagination = data?.byShowroomPagination;
    const rsoPagination = data?.byRsoPagination;
    const showroomTotal = Number(showroomPagination?.total) || 0;
    const rsoTotal = Number(rsoPagination?.total) || 0;
    const showroomPages = showroomTotal > 0
        ? Math.max(1, Number(showroomPagination?.pages) || Math.ceil(showroomTotal / PAGINATION_PAGE_SIZE))
        : 0;
    const rsoPages = rsoTotal > 0
        ? Math.max(1, Number(rsoPagination?.pages) || Math.ceil(rsoTotal / PAGINATION_PAGE_SIZE))
        : 0;
    const pctOf = (row, key) => safePct(row?.[`f_${key}`], row?.[`a_${key}`]);
    const isNA = (row, key) => !(Number(row?.[`a_${key}`]) > 0);

    useEffect(() => {
        if (!data || q.isFetching) return;
        const responsePage = Math.max(1, Math.trunc(Number(showroomPagination?.page) || showroomPage));
        const nextPage = Math.min(responsePage, showroomPages || 1);
        if (showroomPage !== nextPage) setShowroomPage(nextPage);
    }, [data, q.isFetching, showroomPage, showroomPages, showroomPagination?.page]);

    useEffect(() => {
        if (!data || q.isFetching) return;
        const responsePage = Math.max(1, Math.trunc(Number(rsoPagination?.page) || rsoPage));
        const nextPage = Math.min(responsePage, rsoPages || 1);
        if (rsoPage !== nextPage) setRsoPage(nextPage);
    }, [data, q.isFetching, rsoPage, rsoPages, rsoPagination?.page]);

    const fieldItems = useMemo(() => fields.map((fl) => {
        const pct = pctOf(totals, fl.key);
        const a = totals?.[`a_${fl.key}`];
        return {
            id: fl.key,
            title: fl.label,
            meta: fl.key === 'anniversary' ? 'of married' : undefined,
            figure: fillPctText(pct),
            facts: [
                { k: 'Valid', v: countText(totals?.[`f_${fl.key}`]) },
                { k: 'Applicable', v: countText(a) },
                { k: 'Fill %', v: fillPctText(pct) },
            ],
        };
    }), [fields, totals]);

    const showroomItems = useMemo(() => byShow.map((s) => ({
        id: String(s.branch_id),
        title: s.showroom_name || s.showroom_code || 'Showroom',
        meta: s.showroom_code || '—',
        figure: fillPctText(s.fill_pct),
        facts: [
            { k: 'Customers', v: countText(s.total) },
            { k: 'Fill %', v: fillPctText(s.fill_pct) },
        ],
    })), [byShow]);

    const rsoItems = useMemo(() => byRso.map((r) => ({
        id: `${r.rso_emp_code}-${r.showroom_code}`,
        title: r.rso_name || r.rso_emp_code || 'RSO',
        meta: `${r.rso_emp_code || '—'} · ${r.showroom_code || '—'}`,
        figure: fillPctText(r.fill_pct),
        facts: [
            { k: 'Customers', v: countText(r.total) },
            ...fields.map((fl) => ({
                k: fl.label,
                /* Not applicable reads "—", the mark the legend under the list explains; never "No data". */
                v: isNA(r, fl.key) ? '—' : fillPctText(pctOf(r, fl.key)),
            })),
            { k: 'Overall', v: fillPctText(r.fill_pct) },
        ],
    })), [byRso, fields]);

    const exportCsv = async () => {
        if (!rsoTotal || exporting) return;
        setExporting(true);
        try {
            const all = await fetchAllPages(
                async ({ page: exportPage, perPage }) => {
                    const response = await crmApi.dataFill({
                        from,
                        to,
                        showroomPage: 1,
                        showroomPerPage: perPage,
                        rsoPage: exportPage,
                        rsoPerPage: perPage,
                    });
                    const pagination = response.byRsoPagination || {};
                    return {
                        rows: response.byRso || [],
                        page: pagination.page || exportPage,
                        pages: pagination.pages || 1,
                        total: pagination.total || 0,
                    };
                },
                {},
                { perPage: PAGINATION_PAGE_SIZE },
            );
            const flat = all.rows.map((r) => {
                const o = {
                    rso_emp_code: r.rso_emp_code ?? '',
                    rso_name: r.rso_name || '',
                    showroom_code: r.showroom_code || '',
                    total: r.total,
                    overall_pct: r.fill_pct,
                };
                for (const fl of fields) o[`${fl.key}_pct`] = isNA(r, fl.key) ? '' : pctOf(r, fl.key);
                return o;
            });
            const cols = [
                { key: 'rso_emp_code', label: 'RSO Emp', text: true },
                { key: 'rso_name', label: 'RSO Name' },
                { key: 'showroom_code', label: 'Showroom', text: true },
                { key: 'total', label: 'Customers' },
                ...fields.map((fl) => ({ key: `${fl.key}_pct`, label: `${fl.label} %` })),
                { key: 'overall_pct', label: 'Overall %' },
            ];
            const meta = {
                report: 'Customer data fill rate — RSO leaderboard',
                scope: 'Customers within your access',
                filters: [['Customer created from', from], ['Customer created to', to]],
                dateBasis: 'Customer creation date in the chosen India calendar window, end day inclusive',
                coverage: 'Customers created in the CRM customer register',
                notes: [
                    ['Dummy mobile numbers', totals?.dummy_excluded ? `${totals.dummy_excluded} excluded` : null],
                    ['Blank field %', 'The field applies to no customer of that RSO (for example anniversary with no married customers)'],
                ],
            };
            downloadCsv(`crm-data-fill-${from}-to-${to}.csv`, toReportCsv(meta, flat, cols));
            toast.success(`${flat.length} RSOs downloaded.`);
        } catch (error) {
            toast.error(getApiErrorMessage(error, 'CSV export failed.'));
        } finally {
            setExporting(false);
        }
    };

    const mobileKnown = totals && Number.isFinite(Number(pctOf(totals, 'mobile')));
    const emailKnown = totals && Number.isFinite(Number(pctOf(totals, 'email')));

    return (
        <Surface>
            <div className="crx cref-page">
                <PageHeader
                    title="Data Fill Rate"
                    subtitle="Customer-data quality — % of records with VALID data per RSO / showroom."
                    primary={(
                        <Button
                            label={busy ? 'Refreshing…' : 'Refresh'}
                            variant="secondary"
                            disabled={busy}
                            onClick={load}
                        />
                    )}
                    secondary={(
                        <Button
                            label={exporting ? 'Preparing…' : 'Export CSV'}
                            variant="outline"
                            disabled={!rsoTotal || exporting}
                            onClick={exportCsv}
                        />
                    )}
                />

                <CrmToolbar
                    ariaLabel="Data fill rate dates"
                    from={from}
                    to={to}
                    onFrom={(value) => updateFrom(value || fyStartYMD())}
                    onTo={(value) => updateTo(value || todayYMD())}
                />

                {err && !data && (
                    <Banner
                        tone="danger"
                        title="Data fill rate could not load"
                        body={String(err)}
                        action={<Button label="Retry" variant="ghost" onClick={load} />}
                    />
                )}

                {(data || !err) && (
                    <div className="ax-field-grid">
                        {firstLoad ? <SkeletonRows count={4} /> : (
                            <>
                                <Stat
                                    label="Customers"
                                    value={countText(totals?.total)}
                                    missing={totals?.total == null ? MISSING.noData : undefined}
                                    caption={known(totals?.dummy_excluded)
                                        ? `real (${countText(totals.dummy_excluded)} dummy nos. excluded)`
                                        : 'created in this window'}
                                />
                                <Stat
                                    label="Overall Validity"
                                    value={fillPctText(totals?.fill_pct)}
                                    missing={totals?.fill_pct == null || totals?.fill_pct === '' ? MISSING.noData : undefined}
                                    caption="valid across tracked fields"
                                />
                                <Stat
                                    label="Valid Mobile"
                                    value={mobileKnown ? `${pctOf(totals, 'mobile')}%` : 'No data'}
                                    missing={!mobileKnown ? MISSING.noData : undefined}
                                    caption={known(totals?.f_mobile)
                                        ? `${countText(totals.f_mobile)} valid numbers`
                                        : 'No data'}
                                />
                                <Stat
                                    label="Valid Email"
                                    value={emailKnown ? `${pctOf(totals, 'email')}%` : 'No data'}
                                    missing={!emailKnown ? MISSING.noData : undefined}
                                    caption={known(totals?.f_email)
                                        ? `${countText(totals.f_email)} valid emails`
                                        : 'No data'}
                                />
                            </>
                        )}
                    </div>
                )}

                <Section
                    id="df-fields"
                    title="Field Validity"
                    sub={data
                        ? `${known(totals?.total) ? `${countText(totals.total)} customers` : 'No data'} · ${
                            known(totals?.fill_pct) ? `${fillPctText(totals.fill_pct)} overall valid` : 'No data'
                        }`
                        : undefined}
                    loading={firstLoad}
                    empty={!firstLoad && !(Number(totals?.total) > 0)}
                    emptyTitle="No customers"
                    emptyBody="No customers created in this window."
                >
                    <RecordList items={fieldItems} />
                </Section>

                <Section
                    id="df-showrooms"
                    title="Showroom-wise"
                    sub={data ? `${showroomTotal} showrooms · % of data filled` : undefined}
                    loading={firstLoad}
                    empty={!firstLoad && !showroomItems.length}
                    emptyTitle="No customers"
                    emptyBody="No customers in this window."
                >
                    <div id="df-showrooms" className={busy ? 'is-busy' : undefined}>
                        <RecordList items={showroomItems} />
                        {showroomPages > 0 ? (
                            <Pager
                                page={showroomPage}
                                pages={showroomPages}
                                records={showroomTotal}
                                onGo={setShowroomPage}
                            />
                        ) : null}
                    </div>
                </Section>

                <Section
                    id="df-rsos"
                    title="RSO Leaderboard"
                    sub={data ? `${rsoTotal} RSOs · most customers first` : undefined}
                    loading={firstLoad}
                    empty={!firstLoad && !rsoItems.length}
                    emptyTitle="No RSO data"
                    emptyBody="No RSO data in this window."
                >
                    <div id="df-rsos" className={busy ? 'is-busy' : undefined}>
                        <RecordList items={rsoItems} />
                        {rsoPages > 0 ? (
                            <Pager
                                page={rsoPage}
                                pages={rsoPages}
                                records={rsoTotal}
                                onGo={setRsoPage}
                            />
                        ) : null}
                        {rsoItems.length ? (
                            <p className="ax-section-sub" role="note" data-df-legend>
                                — {NA_MEANING}
                            </p>
                        ) : null}
                    </div>
                </Section>
            </div>
        </Surface>
    );
}
