/* CRM Non-Conversion — the cold-lead call list.
 *
 * Customers whose customer ID was registered in the window and who have NO
 * bill and NO kitty: naam, mobile, branch, RSO, kitne din se thande. Row
 * click = Customer 360.
 *
 * Label basis (owner decision OQ-03, batch 6; W10-06): the window and the
 * date column are the CRM customer ID's created date. It is NOT a visit, so
 * the screen and the CSV say "Customer ID created", never walked-in. The API
 * keeps its legacy field name (days_since_walkin) and names the basis in its
 * `basis` field (U261); the page states it in the shared
 * RegistrationBasisNote (CrmShared) and the export in its date basis. This
 * list is not a visit register.
 * Walk-ins come only from imported reception register visits (U260): the
 * "Walk-ins (reception register)" card beside the Non-converters count reads
 * GET /crm/visits/metrics as its own query (components/CrmWalkins.jsx), so
 * its failure reads "Could not load" on that card only. The basis note and
 * the CSV "# Basis" row follow totals.coverage. No non-conversion figure is
 * ever computed from walk-ins.
 *
 * Data: /crm/non-conversion (paged + searchable q), branch-scoped
 * server-side. unique_customer_id is "branch_id/customer_id" — the
 * /crm/customer/* splat route takes it RAW (slashes intact).
 *
 * UI contract: .sov toolbar/table + AppSearchBar + canonical attached
 * pagination footer; CSV export preserved. First load renders the section's
 * layout-matched skeleton (SectionCard loading) until data EXISTS, so no
 * "0 non-converters" ever flashes (W7-02). Styles: styles/crm-pages.css.
 *
 * Contacts (W9-02, owner decisions OQ-05, OQ-06, OQ-17): the server masks
 * mobile and email for the viewer's role, and the export is built from the
 * same rows, so the file carries exactly the screen's masking. A cold lead
 * who asked not to be contacted is labelled Do not contact on screen and in
 * the file.
 */

import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { crmApi } from '../../api/crm.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { downloadCsv, fetchAllPages, toReportCsv } from '../../utils/csv.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { SectionCard as Section, AppPagination, AppSearchBar, AppButton } from '../../components/shared/index.js';
import { IconDownload, IconUserX } from '../../components/ui/Icons.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import {
    CrmToolbar, CrmKpiCard, CrmErrorBanner, CrmEmptyState,
    RsoCell, SoftChip, RegistrationBasisNote, registrationBasisOf,
    firstOfMonthYMD, todayYMD,
    fmtN, formatDate,
    NO_DATA, known,
} from './components/CrmShared.jsx';
import { useWalkinMetrics, walkinBasisSentence, WalkinKpiCard } from './components/CrmWalkins.jsx';
import '../../styles/crm-pages.css';

/* Every export states what it is and how it was filtered, so a downloaded file
   can still be read months later: the shared metadata preamble
   (utils/csv.js toReportCsv, W7-05) replaced this page's local copy. Keys,
   values and cells pass the same formula guard. */
const CONTACT_LABELS = { unknown: 'Not recorded', allowed: 'Contact allowed', do_not_call: 'Do not call', do_not_contact: 'Do not contact' };
const contactText = (contact) => (!contact ? '' : contact.storage === 'not_configured' ? 'Not set up' : CONTACT_LABELS[contact.restriction] || 'Not recorded');

/* ─── Label basis (OQ-03) ───────────────────────────────────────────── */

/* What the window and the date column rest on: CRM customer IDs by created
   date (the response's `basis`; registrationBasisOf falls back to
   crm_customer_created_date until it arrives). */
const CREATED_LABEL = 'Customer ID created';
const DAYS_LABEL = 'Days since customer ID created';
/* The note's own sentence; the lead comes from RegistrationBasisNote. The
   walk-in sentence follows the reception register's coverage (U260); the CSV
   "# Basis" row carries the same sentence. */
const BASIS_SUBJECT = 'This list holds customer IDs created in the window with no bill and no Kitty scheme, not showroom visits.';
const CUSTOMER_BASIS = 'Customer ID creation date, not showroom visits.';

export default function CrmNonConversion() {
    usePageHeaderSet({
        label: 'CRM',
        title: 'Non-Conversion',
        tag: 'Cold leads: customer IDs registered in the window with no bill and no kitty scheme.',
    });

    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const [from, setFrom] = useState(searchParams.get('from') || firstOfMonthYMD());
    const [to, setTo] = useState(searchParams.get('to') || todayYMD());
    const [q, setQ] = useState(searchParams.get('q') || '');
    const [qDebounced, setQDebounced] = useState(q.trim());
    const [page, setPage] = useState(() => Math.max(1, Math.trunc(Number(searchParams.get('page')) || 1)));
    const [exporting, setExporting] = useState(false);

    useEffect(() => {
        const id = setTimeout(() => setQDebounced(q.trim()), 300);
        return () => clearTimeout(id);
    }, [q]);

    useEffect(() => {
        setPage(1);
    }, [from, to, qDebounced]);

    useEffect(() => {
        const sp = new URLSearchParams(searchParams);
        sp.set('from', from);
        sp.set('to', to);
        if (qDebounced) sp.set('q', qDebounced);
        else sp.delete('q');
        sp.set('page', String(page));
        setSearchParams(sp, { replace: true });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [from, to, qDebounced, page]);

    /* React Query: every (range · page · canonical page size · search) variant caches
       independently; placeholderData keeps the current page on screen while the
       next loads. The DEBOUNCED query is what's in the key. (No mutations →
       no invalidate.) */
    const listQ = useApiQuery(
        ['crm', 'non-conversion', { from, to, page, perPage: PAGINATION_PAGE_SIZE, q: qDebounced }],
        () => crmApi.nonConversion({ from, to, page, perPage: PAGINATION_PAGE_SIZE, q: qDebounced }),
        { placeholderData: (prev) => prev },
    );
    const data = listQ.data;
    const busy = listQ.isFetching;
    const err  = listQ.error;
    const load = listQ.refetch;
    /* First load: the section's skeleton, never "0 non-converters". */
    const firstLoad = !data && !err;

    /* Surface load failures the way the old loader did (toast on error). */
    useEffect(() => { if (listQ.error) toast.error(listQ.error); }, [listQ.error]);

    /* Walk-ins (reception register): an independent query for the same
       window. Its failure shows on the walk-in card only. This page has no
       showroom filter, so the server's own scope applies. */
    const walkins = useWalkinMetrics({ from, to });
    const refreshAll = () => { load(); walkins.refetch(); };

    const rows = data?.rows || [];
    const total = Number(data?.total) || 0;
    const totalPages = total > 0 ? Math.max(1, Math.ceil(total / PAGINATION_PAGE_SIZE)) : 0;

    /* A filter can make a previously valid URL page too large. Wait for the
       settled response because placeholder data is stale while fetching. */
    useEffect(() => {
        if (!data || listQ.isFetching) return;
        const responsePage = Math.max(1, Math.trunc(Number(data.page) || page));
        const nextPage = Math.min(responsePage, totalPages || 1);
        if (page !== nextPage) setPage(nextPage);
    }, [data, listQ.isFetching, page, totalPages]);

    /* The whole filtered window, not the page on screen (SEC-17): every page is
       fetched before anything is written, so a partial list can never be
       downloaded as if it were the complete register. */
    const exportCsv = async () => {
        if (exporting) return;
        if (!total) { toast.error('No non-converters in this window to export.'); return; }
        const tid = toast.loading(`Preparing ${fmtN(total)} rows…`);
        setExporting(true);
        try {
            const all = await fetchAllPages(
                (args) => crmApi.nonConversion({ from, to, q: qDebounced, ...args }),
                {},
                { perPage: PAGINATION_PAGE_SIZE },
            );
            /* Customer ID and mobile are identifiers: text columns keep their
               leading zeros in a spreadsheet (W7-05). A missing date or day
               count is left blank, never 0. */
            const cols = [
                { key: 'customer_id', label: 'Customer ID', text: true },
                { key: 'customer_name', label: 'Name' },
                { key: 'mobile', label: 'Mobile', text: true },
                { key: 'email', label: 'Email' },
                { key: 'contact_restriction', label: 'Contact', format: contactText },
                { key: 'branch_code', label: 'Branch' },
                { key: 'rso_name', label: 'RSO' },
                { key: 'created_date', label: CREATED_LABEL, format: (value) => (value ? formatDate(value) : '') },
                { key: 'days_since_walkin', label: DAYS_LABEL, format: (value) => (known(value) ? Number(value) : '') },
            ];
            const meta = {
                report: 'CRM Non-Conversion — cold leads',
                scope: 'Customer IDs created in the window with no linked bill and no Kitty scheme',
                filters: [
                    [`${CREATED_LABEL} from`, from],
                    [`${CREATED_LABEL} through`, to],
                    ['Customer search', qDebounced || 'None'],
                ],
                dateBasis: `${CREATED_LABEL} date (${registrationBasisOf(data?.basis)})`,
                timezone: 'Asia/Kolkata',
                coverage: 'Customers synced from the source customer master',
                notes: [
                    ['Basis', `${CUSTOMER_BASIS} ${walkinBasisSentence(walkins)}`],
                    ['Contacts', data?.contact_masked ? 'Mobile and email masked for your role' : 'Mobile and email in full for your role'],
                    ['Contact column', 'Do not contact is recorded in the CRM; such customers must not be called'],
                ],
            };
            downloadCsv(`non-conversion-${from}-to-${to}.csv`, toReportCsv(meta, all.rows, cols));
            toast.success(`${all.rows.length} rows downloaded.`, { id: tid });
        } catch (error) {
            toast.error(getApiErrorMessage(error, 'Could not prepare the download.'), { id: tid });
        } finally {
            setExporting(false);
        }
    };

    /* unique_customer_id carries a slash ("25/2215") — the splat route
       wants it RAW, so no encodeURIComponent here. */
    const openCustomer = (row) => navigate(`/crm/customer/${row.unique_customer_id}`);

    return (
        <div className="page crx crm-non-conversion-page">

            <CrmToolbar
                from={from} to={to} onFrom={setFrom} onTo={setTo}
                onRefresh={refreshAll} busy={busy || walkins.isFetching}
                ariaLabel="Customer ID registration window"
                end={
                    <AppButton
                        variant="secondary"
                        size="sm"
                        onClick={exportCsv}
                        disabled={!total || exporting}
                        loading={exporting}
                        icon={<IconDownload size={13} />}
                    >
                        {exporting ? 'Preparing…' : 'Export CSV'}
                    </AppButton>
                }
            />

            {/* Label basis (OQ-03): shown in every state, loading included. */}
            <RegistrationBasisNote basis={data?.basis} subject={BASIS_SUBJECT} walkinSentence={walkinBasisSentence(walkins)} />

            {/* Two bases side by side, never mixed (U260): the cold-lead count
               is customer IDs; walk-ins are reception register visits. */}
            <div className="sov-kpis">
                <CrmKpiCard
                    accent="rose"
                    icon={<IconUserX size={16} />}
                    label="Non-converters"
                    loading={firstLoad}
                    value={known(data?.total) ? fmtN(data.total) : NO_DATA}
                    sub={qDebounced
                        ? 'Customer IDs matching the search · not visits'
                        : 'Customer IDs with no bill or Kitty · not visits'}
                />
                <WalkinKpiCard query={walkins} />
            </div>

            <Section
                id="crx-coldleads"
                title="Cold Leads"
                sub={data
                    ? `${fmtN(total)} non-converters${qDebounced ? ` · matching “${qDebounced}”` : ''}${data.contact_masked ? ' · contacts masked for your role' : ''}`
                    : undefined}
                loading={firstLoad}
                skeletonRows={8}
                right={
                    <div className="crx-tools">
                        <AppSearchBar
                            value={q}
                            onChange={setQ}
                            placeholder="Search name, mobile or customer ID…"
                            ariaLabel="Search non-conversion customers"
                        />
                    </div>
                }
                footer={data ? (
                    <AppPagination
                        page={page}
                        pageCount={totalPages}
                        totalRecords={total}
                        onChange={setPage}
                        loading={busy}
                        ariaControls="crx-coldleads-list"
                        ariaLabel="Cold leads pagination"
                    />
                ) : undefined}
            >
                <div id="crx-coldleads-list">
                {err && <CrmErrorBanner message={err} onRetry={load} />}

                {/* The section skeleton covers the first load; the table
                   renders once data EXISTS. */}
                {data && (
                <div className={`sov-table sov-table--coldleads ${busy ? 'is-busy' : ''}`} role="table" aria-label="Non-converted customers">
                    <div className="sov-tr sov-tr--head" role="row">
                        <span role="columnheader">Customer</span>
                        <span role="columnheader">Mobile</span>
                        <span role="columnheader" className="hide-md">Email</span>
                        <span role="columnheader" className="hide-sm">Branch</span>
                        <span role="columnheader" className="hide-sm">RSO</span>
                        <span role="columnheader" className="hide-md">{CREATED_LABEL}</span>
                        <span role="columnheader" className="num" title={DAYS_LABEL}>Days</span>
                    </div>

                    {rows.map((row) => (
                        <button
                            type="button"
                            key={row.unique_customer_id}
                            className="sov-tr sov-tr--click"
                            role="row"
                            onClick={() => openCustomer(row)}
                            title={`Open customer ${row.customer_id || ''} profile`}
                        >
                            <span className="sov-entity" role="cell">
                                <SoftChip>{row.customer_id || '—'}</SoftChip>
                                <span className="sov-entity__name">{row.customer_name || 'Customer'}</span>
                                {row.contact_restriction?.restricted && <span className="pill pill-danger" title={row.contact_restriction.reason || undefined}>
                                    {contactText(row.contact_restriction)}</span>}
                            </span>
                            <span className="crx-plain" role="cell">{row.mobile || '—'}</span>
                            <span className="hide-md" role="cell">
                                <span className="sov-entity__name" title={row.email || ''}>{row.email || '—'}</span>
                            </span>
                            <span className="hide-sm" role="cell">
                                <span className="sov-code">{row.branch_code || '—'}</span>
                            </span>
                            <span className="hide-sm" role="cell">
                                <RsoCell raw={row.rso_name} />
                            </span>
                            <span className="crx-plain hide-md" role="cell">{row.created_date ? formatDate(row.created_date) : NO_DATA}</span>
                            {known(row.days_since_walkin)
                                ? <span className="num strong crx-neg" role="cell" title={DAYS_LABEL}>{fmtN(row.days_since_walkin)}d</span>
                                : <span className="num sov-muted" role="cell">{NO_DATA}</span>}
                        </button>
                    ))}

                    {!rows.length && <CrmEmptyState>No non-converters in this window.</CrmEmptyState>}
                </div>
                )}
                </div>
            </Section>
        </div>
    );
}
