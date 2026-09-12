/* CRM Non-Conversion — the cold-lead call list.
 *
 * Registered customers with NO bill and NO kitty in the window: naam,
 *
 * SOURCE NOTE (owner rule): `created_date` / `days_since_walkin` are
 * REGISTRATION facts — the date the customer ID was created. They are not
 * reception visits; the Reception register is not connected. Labels say
 * "Registered" for that reason. API field names are unchanged.
 * mobile, branch, RSO, kitne din se thande. Row click = Customer 360.
 *
 * Data: /crm/non-conversion (paged + searchable q), branch-scoped
 * server-side. unique_customer_id is "branch_id/customer_id" — the
 * /crm/customer/* splat route takes it RAW (slashes intact).
 *
 * UI contract: .sov toolbar/table + AppSearchBar + canonical attached
 * pagination footer; CSV export preserved; ONE BrandLoader gated on
 * data EXISTENCE. Styles: styles/crm-pages.css.
 */

import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { crmApi } from '../../api/crm.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { toCsv, downloadCsv } from '../../utils/csv.js';
import { BrandLoader, SectionCard as Section, AppPagination, AppSearchBar, AppButton } from '../../components/shared/index.js';
import { IconDownload } from '../../components/ui/Icons.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import {
    CrmToolbar, CrmErrorBanner, CrmStaleNotice, CrmEmptyState,
    RsoCell, SoftChip,
    firstOfMonthYMD, todayYMD,
    fmtN, formatDate,
} from './components/CrmShared.jsx';
import '../../styles/crm-pages.css';

export default function CrmNonConversion() {
    usePageHeaderSet({
        label: 'CRM',
        title: 'Non-Conversion',
        tag: 'Cold leads: registered customers with no bill and no kitty scheme.',
    });

    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const [from, setFrom] = useState(searchParams.get('from') || firstOfMonthYMD());
    const [to, setTo] = useState(searchParams.get('to') || todayYMD());
    const [q, setQ] = useState(searchParams.get('q') || '');
    const [qDebounced, setQDebounced] = useState(q.trim());
    const [page, setPage] = useState(() => Math.max(1, Math.trunc(Number(searchParams.get('page')) || 1)));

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
    const stale = listQ.backgroundError;
    const load = listQ.refetch;

    /* Surface load failures the way the old loader did (toast on error). */
    useEffect(() => { if (listQ.error) toast.error(listQ.error); }, [listQ.error]);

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

    const exportCsv = () => {
        if (!rows.length) return;
        const cols = [
            { key: 'customer_id', label: 'Customer ID' },
            { key: 'customer_name', label: 'Name' },
            { key: 'mobile', label: 'Mobile' },
            { key: 'email', label: 'Email' },
            { key: 'branch_code', label: 'Branch' },
            { key: 'rso_name', label: 'RSO' },
            { key: 'created_date', label: 'Registered Date', format: formatDate },
            { key: 'days_since_walkin', label: 'Days Since Registration' },
        ];
        downloadCsv(`non-conversion-${from}-to-${to}-p${page}.csv`, toCsv(rows, cols));
        toast.success(`${rows.length} rows downloaded.`);
    };

    /* unique_customer_id carries a slash ("25/2215") — the splat route
       wants it RAW, so no encodeURIComponent here. */
    const openCustomer = (row) => navigate(`/crm/customer/${row.unique_customer_id}`);

    return (
        <div className="page crx crm-non-conversion-page">

            <CrmToolbar
                from={from} to={to} onFrom={setFrom} onTo={setTo}
                onRefresh={load} busy={busy}
                ariaLabel="Walk-in window"
                end={
                    <AppButton
                        variant="secondary"
                        size="sm"
                        onClick={exportCsv}
                        disabled={!rows.length}
                        icon={<IconDownload size={13} />}
                    >
                        Export CSV
                    </AppButton>
                }
            />

            <Section
                id="crx-coldleads"
                title="Cold Leads"
                sub={`${fmtN(total)} non-converters${qDebounced ? ` · matching “${qDebounced}”` : ''}`}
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
                footer={(
                    <AppPagination
                        page={page}
                        pageCount={data ? totalPages : 0}
                        totalRecords={data ? total : 0}
                        onChange={setPage}
                        loading={busy}
                        ariaControls="crx-coldleads-list"
                        ariaLabel="Cold leads pagination"
                    />
                )}
            >
                <div id="crx-coldleads-list">
                {err && <CrmErrorBanner message={err} onRetry={load} />}
                {stale && !err && <CrmStaleNotice message={stale} onRetry={load} busy={busy} />}

                {/* ONE Brand loader until data EXISTS. */}
                {!data ? (
                    !err && <BrandLoader label="Loading cold leads…" className="sov-pageloader" />
                ) : (
                <div className={`sov-table sov-table--coldleads ${busy ? 'is-busy' : ''}`} role="table" aria-label="Non-converted customers">
                    <div className="sov-tr sov-tr--head" role="row">
                        <span role="columnheader">Customer</span>
                        <span role="columnheader">Mobile</span>
                        <span role="columnheader" className="hide-md">Email</span>
                        <span role="columnheader" className="hide-sm">Branch</span>
                        <span role="columnheader" className="hide-sm">RSO</span>
                        <span role="columnheader" className="hide-md">Registered</span>
                        <span role="columnheader" className="num" title="Days since the customer ID was registered">Days</span>
                    </div>

                    {rows.map((row) => (
                        <AppButton variant="ghost" size="sm" contentLayout="grid"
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
                            <span className="crx-plain hide-md" role="cell">{formatDate(row.created_date)}</span>
                            <span className="num strong crx-neg" role="cell">{fmtN(row.days_since_walkin)}d</span>
                        </AppButton>
                    ))}

                    {!rows.length && <CrmEmptyState>No non-converters in this window.</CrmEmptyState>}
                </div>
                )}
                </div>
            </Section>
        </div>
    );
}
