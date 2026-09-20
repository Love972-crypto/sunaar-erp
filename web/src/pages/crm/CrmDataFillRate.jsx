/* Data Fill Rate — how complete is each RSO's / showroom's customer data.
 *
 * Reads crm.customers (fed by the "New Customers — Date-Wise" report + daily
 * cron). For customers created in the window, it measures what % have each
 * profile field actually filled — name, mobile, email, address, DOB, DOA,
 * marital status — per showroom and per RSO. Branch-scoped server-side.
 * Reuses the .crx (CRM) shared pieces. Styles: crm-pages.css.
 */

import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { crmApi } from '../../api/crm.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { fetchAllPages, toReportCsv, downloadCsv } from '../../utils/csv.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import {
    AppPagination, SectionCard as Section, AppButton,
} from '../../components/shared/index.js';
import { IconDownload, IconUsers, IconCard, IconUserCheck } from '../../components/ui/Icons.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import {
    CrmToolbar, CrmKpiCard, CrmEmptyState, CrmBars, RsoCell,
    TONES, todayYMD, fmtN, safePct,
} from './components/CrmShared.jsx';
import '../../styles/crm-pages.css';

const fyStartYMD = () => {
    const d = new Date();
    const y = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
    return `${y}-04-01`;
};

/* An overall fill % the API did not send reads "No data", never 0%. */
const fillPctText = (pct) => (pct !== null && pct !== undefined && pct !== '' && Number.isFinite(Number(pct)) ? `${pct}%` : 'No data');

/* A cell reads "—" when the field applies to nobody in the window (a_<field>
   is 0) — for any of the tracked profile fields, not only anniversary. The
   wording is the page's visible legend AND the cell's title, never a tooltip
   alone: a phone shows no tooltip (GAP-14). */
const NA_MEANING = 'Not applicable — this field applies to no customer in this window';

/* Colour a fill % — green ≥80, amber 50–79, red <50, muted when no customers. */
const pctClass = (pct, total) => {
    if (!total) return 'df-pct df-pct--none';
    if (pct >= 80) return 'df-pct df-pct--good';
    if (pct >= 50) return 'df-pct df-pct--mid';
    return 'df-pct df-pct--low';
};
const toneFor = (pct) => (pct >= 80 ? TONES.emerald : pct >= 50 ? TONES.amber : TONES.rose);

export default function CrmDataFillRate() {
    usePageHeaderSet({
        label: 'Data',
        title: 'Data Fill Rate',
        tag: 'Customer-data quality — % of records with VALID data per RSO / showroom.',
    });

    const [searchParams, setSearchParams] = useSearchParams();
    const [from, setFrom] = useState(searchParams.get('from') || fyStartYMD());
    const [to,   setTo]   = useState(searchParams.get('to')   || todayYMD());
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
        sp.set('from', from); sp.set('to', to);
        sp.set('showroomPage', String(showroomPage));
        sp.set('rsoPage', String(rsoPage));
        setSearchParams(sp, { replace: true });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [from, to, showroomPage, rsoPage]);

    /* React Query: cached 60s, instant on revisit. Key varies by range so each
       window caches independently. (No mutations on this page → no invalidate.) */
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
    const err  = q.error;
    const load = q.refetch;

    /* Surface load failures the way the old loader did (toast on error). */
    useEffect(() => { if (q.error) toast.error(q.error); }, [q.error]);

    const fields  = data?.fields || [];
    const totals  = data?.totals;
    const byShow  = data?.byShowroom || [];
    const byRso   = data?.byRso || [];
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
    const pctOf   = (row, key) => safePct(row?.[`f_${key}`], row?.[`a_${key}`]);
    const isNA    = (row, key) => !(Number(row?.[`a_${key}`]) > 0);  // field applies to nobody here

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

    /* House-wide per-field completeness. */
    const fieldBars = useMemo(() => fields.map((fl) => {
        const pct = pctOf(totals, fl.key);
        const a = totals?.[`a_${fl.key}`];
        return {
            key: fl.key, label: fl.label, value: fmtN(totals?.[`f_${fl.key}`]),
            pct, tone: toneFor(pct),
            meta: fl.key === 'anniversary' ? 'of married' : '',
            title: `${fl.label}: ${fmtN(totals?.[`f_${fl.key}`])} of ${fmtN(a)} valid (${pct}%)`,
        };
    }), [fields, totals]);

    /* Per-showroom overall fill %. */
    const showroomBars = useMemo(() => byShow.map((s) => ({
        key: s.branch_id, label: s.showroom_code, value: fmtN(s.total),
        pct: s.fill_pct, tone: toneFor(s.fill_pct),
        meta: `${s.fill_pct}%`,
        title: `${s.showroom_name}: ${fmtN(s.total)} customers · ${s.fill_pct}% data filled`,
    })), [byShow]);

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
                    rso_emp_code: r.rso_emp_code ?? '', rso_name: r.rso_name || '',
                    showroom_code: r.showroom_code || '', total: r.total, overall_pct: r.fill_pct,
                };
                for (const fl of fields) o[`${fl.key}_pct`] = isNA(r, fl.key) ? '' : pctOf(r, fl.key);
                return o;
            });
            const cols = [
                { key: 'rso_emp_code', label: 'RSO Emp', text: true },
                { key: 'rso_name',     label: 'RSO Name' },
                { key: 'showroom_code', label: 'Showroom', text: true },
                { key: 'total',        label: 'Customers' },
                ...fields.map((fl) => ({ key: `${fl.key}_pct`, label: `${fl.label} %` })),
                { key: 'overall_pct',  label: 'Overall %' },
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

    return (
        <div className="page crx cref-page">
            <CrmToolbar
                from={from} to={to} onFrom={updateFrom} onTo={updateTo}
                onRefresh={load} busy={busy}
                ariaLabel="Customer-creation date window"
                end={
                    <AppButton variant="secondary" size="sm" onClick={exportCsv}
                               loading={exporting} disabled={!rsoTotal} icon={<IconDownload size={13} />}>
                        Export CSV
                    </AppButton>
                }
            />

            {/* KPI row: each card waits on its own (OQ-18), skeletons on first
                load and never a figure. A failed first read leaves the
                sections' error and retry instead of a row of No data. */}
            {(data || !err) && (
                <div className="sov-kpis">
                    <CrmKpiCard loading={!data} accent="indigo" icon={<IconUsers size={16} />}
                        label="Customers" value={fmtN(totals?.total)}
                        sub={totals?.dummy_excluded
                            ? `real (${fmtN(totals.dummy_excluded)} dummy nos. excluded)`
                            : 'created in this window'} />
                    <CrmKpiCard loading={!data} accent="violet" icon={<IconUserCheck size={16} />}
                        label="Overall Validity" value={fillPctText(totals?.fill_pct)}
                        sub="valid across tracked fields" />
                    <CrmKpiCard loading={!data} accent="sky" icon={<IconCard size={16} />}
                        label="Valid Mobile" value={`${pctOf(totals, 'mobile')}%`}
                        sub={`${fmtN(totals?.f_mobile)} valid numbers`} />
                    <CrmKpiCard loading={!data} accent="emerald" icon={<IconCard size={16} />}
                        label="Valid Email" value={`${pctOf(totals, 'email')}%`}
                        sub={`${fmtN(totals?.f_email)} valid emails`} />
                </div>
            )}

                {/* House-wide field completeness */}
                <Section id="df-fields" title="Field Validity"
                    sub={data ? `${fmtN(totals?.total)} customers · ${fillPctText(totals?.fill_pct)} overall valid` : undefined} defaultOpen
                    loading={!data && !err} skeletonRows={6}
                    error={!data ? err : null} errorTitle="Field validity could not load"
                    backgroundError={data && err ? err : null} onRetry={load} retrying={busy}>
                    {data && (Number(totals?.total) > 0
                        ? <CrmBars rows={fieldBars} />
                        : <CrmEmptyState>No customers created in this window.</CrmEmptyState>)}
                </Section>

                {/* Showroom-wise */}
                {/* The card owns its loading, error and stale states (OQ-18):
                    bar skeletons on first load, never a page loader. */}
                <Section id="df-showrooms" title="Showroom-wise"
                    sub={data ? `${showroomTotal} showrooms · % of data filled` : undefined} defaultOpen
                    loading={!data && !err} skeletonRows={6}
                    error={!data ? err : null} errorTitle="Showroom data could not load"
                    backgroundError={data && err ? err : null} onRetry={load} retrying={busy}
                    /* No pager until the first answer: never "Records: 0" while loading. */
                    footer={data ? (
                        <AppPagination
                            page={showroomPage}
                            pageCount={showroomPages}
                            totalRecords={showroomTotal}
                            onChange={setShowroomPage}
                            loading={busy}
                            ariaControls="df-showrooms"
                            ariaLabel="Data-fill showrooms pagination"
                        />
                    ) : undefined}>
                    {data && (showroomBars.length
                        ? <CrmBars rows={showroomBars} />
                        : <CrmEmptyState>No customers in this window.</CrmEmptyState>)}
                </Section>

                {/* RSO leaderboard — per-field fill matrix */}
                <Section id="df-rsos" title="RSO Leaderboard"
                    sub={data ? `${rsoTotal} RSOs · most customers first` : undefined} defaultOpen={false}
                    loading={!data && !err} skeletonRows={8}
                    error={!data ? err : null} errorTitle="RSO data could not load"
                    backgroundError={data && err ? err : null} onRetry={load} retrying={busy}
                    footer={data ? (
                        <AppPagination
                            page={rsoPage}
                            pageCount={rsoPages}
                            totalRecords={rsoTotal}
                            onChange={setRsoPage}
                            loading={busy}
                            ariaControls="df-rsos"
                            ariaLabel="Data-fill RSO pagination"
                        />
                    ) : undefined}>
                    {data && (byRso.length ? (
                        <div className="df-tablewrap">
                            <table className="df-table">
                                <thead>
                                    <tr>
                                        <th>RSO</th>
                                        <th>Showroom</th>
                                        <th>Cust</th>
                                        {fields.map((fl) => <th key={fl.key}>{fl.label}</th>)}
                                        <th>Overall</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {byRso.map((r) => (
                                        <tr key={`${r.rso_emp_code}-${r.showroom_code}`}>
                                            <td className="df-rso"><RsoCell name={r.rso_name} empCode={r.rso_emp_code} /></td>
                                            <td><span className="sov-code">{r.showroom_code}</span></td>
                                            <td>{fmtN(r.total)}</td>
                                            {fields.map((fl) => (
                                                isNA(r, fl.key)
                                                    ? <td key={fl.key} className="df-pct df-pct--none" title={NA_MEANING}>—</td>
                                                    : <td key={fl.key} className={pctClass(pctOf(r, fl.key), r[`a_${fl.key}`])}>{pctOf(r, fl.key)}%</td>
                                            ))}
                                            <td className={pctClass(r.fill_pct, r.total)}><strong>{r.fill_pct}%</strong></td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    ) : <CrmEmptyState>No RSO data in this window.</CrmEmptyState>)}
                    {/* GAP-14: the dash used to be explained by a tooltip only,
                        which a phone can never open. The meaning is on the page,
                        and it covers every tracked field — not just anniversary. */}
                    {data && byRso.length ? (
                        <p className="df-legend" role="note" data-df-legend>
                            <span className="df-legend__mark" aria-hidden>—</span>{' '}{NA_MEANING}
                        </p>
                    ) : null}
                </Section>
        </div>
    );
}
