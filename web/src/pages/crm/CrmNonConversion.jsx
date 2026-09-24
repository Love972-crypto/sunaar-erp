/* CRM Non-Conversion — Anvatrix lists. Same non-conversion APIs; walk-ins stay separate. */

import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { crmApi } from '../../api/crm.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { downloadCsv, fetchAllPages, toReportCsv } from '../../utils/csv.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { Surface, PageHeader, Tools } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows, Stat } from '../../anvatrix/Data.jsx';
import { MISSING } from '../../anvatrix/format.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import {
    RegistrationBasisNote, registrationBasisOf,
    firstOfMonthYMD, todayYMD,
    fmtN, formatDate,
    NO_DATA, known,
} from './components/CrmShared.jsx';
import { useWalkinMetrics, walkinBasisSentence, WalkinKpiCard } from './components/CrmWalkins.jsx';

const CONTACT_LABELS = {
    unknown: 'Not recorded',
    allowed: 'Contact allowed',
    do_not_call: 'Do not call',
    do_not_contact: 'Do not contact',
};
const contactText = (contact) => (!contact
    ? ''
    : contact.storage === 'not_configured'
        ? 'Not set up'
        : CONTACT_LABELS[contact.restriction] || 'Not recorded');

const CREATED_LABEL = 'Customer ID created';
const DAYS_LABEL = 'Days since customer ID created';
const BASIS_SUBJECT = 'This list holds customer IDs created in the window with no bill and no Kitty scheme, not showroom visits.';
const CUSTOMER_BASIS = 'Customer ID creation date, not showroom visits.';

function Section({ id, title, sub, children, loading, empty, emptyTitle, emptyBody, actions }) {
    return (
        <section className="ax-section" id={id} aria-label={title}>
            <div className="ax-pagehead" style={{ marginBottom: 'var(--space-2)' }}>
                <div>
                    <h2 className="ax-section-title">{title}</h2>
                    {sub ? <p className="ax-section-sub">{sub}</p> : null}
                </div>
                {actions || null}
            </div>
            {loading ? <SkeletonRows count={8} /> : null}
            {!loading && empty ? <EmptyState title={emptyTitle} body={emptyBody} /> : null}
            {!loading && !empty ? children : null}
        </section>
    );
}

export default function CrmNonConversion() {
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

    const listQ = useApiQuery(
        ['crm', 'non-conversion', { from, to, page, perPage: PAGINATION_PAGE_SIZE, q: qDebounced }],
        () => crmApi.nonConversion({ from, to, page, perPage: PAGINATION_PAGE_SIZE, q: qDebounced }),
        { placeholderData: (prev) => prev },
    );
    const data = listQ.data;
    const busy = listQ.isFetching;
    const err = listQ.error;
    const load = listQ.refetch;
    const firstLoad = !data && !err;

    useEffect(() => { if (listQ.error) toast.error(listQ.error); }, [listQ.error]);

    const walkins = useWalkinMetrics({ from, to });
    const refreshAll = () => { load(); walkins.refetch(); };

    const rows = data?.rows || [];
    const total = Number(data?.total) || 0;
    const totalPages = total > 0 ? Math.max(1, Math.ceil(total / PAGINATION_PAGE_SIZE)) : 0;

    useEffect(() => {
        if (!data || listQ.isFetching) return;
        const responsePage = Math.max(1, Math.trunc(Number(data.page) || page));
        const nextPage = Math.min(responsePage, totalPages || 1);
        if (page !== nextPage) setPage(nextPage);
    }, [data, listQ.isFetching, page, totalPages]);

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

    const openCustomer = (row) => navigate(`/crm/customer/${row.unique_customer_id}`);

    const items = rows.map((row) => {
        const restricted = row.contact_restriction?.restricted;
        const days = known(row.days_since_walkin) ? `${fmtN(row.days_since_walkin)}d` : NO_DATA;
        return {
            id: row.unique_customer_id,
            title: row.customer_name || 'Customer',
            meta: (
                <>
                    {`${row.customer_id || '—'} · ${row.branch_code || '—'}`}
                    {restricted ? (
                        <>
                            {' · '}
                            <span className="ax-list-meta" style={{ color: 'var(--danger)' }}>
                                {contactText(row.contact_restriction)}
                            </span>
                        </>
                    ) : null}
                </>
            ),
            figure: days,
            facts: [
                { k: 'Mobile', v: row.mobile || '—' },
                { k: 'Email', v: row.email || '—' },
                { k: 'Branch', v: row.branch_code || '—' },
                { k: 'RSO', v: row.rso_name || '—' },
                { k: CREATED_LABEL, v: row.created_date ? formatDate(row.created_date) : NO_DATA },
                { k: DAYS_LABEL, v: days },
                ...(restricted
                    ? [{ k: 'Contact', v: contactText(row.contact_restriction) }]
                    : []),
            ],
            actions: (
                <Button
                    label="Open customer"
                    variant="outline"
                    size="sm"
                    onClick={() => openCustomer(row)}
                />
            ),
        };
    });

    const rangeLabel = `${formatDate(from)} → ${formatDate(to)}`;
    const listSub = data
        ? `${fmtN(total)} non-converters${qDebounced ? ` · matching “${qDebounced}”` : ''}${data.contact_masked ? ' · contacts masked for your role' : ''} · ${rangeLabel}`
        : rangeLabel;

    return (
        <Surface>
            <div className="crx crm-non-conversion-page">
                <PageHeader
                    title="Non-Conversion"
                    subtitle="Cold leads: customer IDs registered in the window with no bill and no kitty scheme."
                    primary={(
                        <Button
                            label={busy || walkins.isFetching ? 'Refreshing…' : 'Refresh'}
                            variant="secondary"
                            disabled={busy || walkins.isFetching}
                            onClick={refreshAll}
                        />
                    )}
                    secondary={(
                        <Button
                            label={exporting ? 'Preparing…' : 'Export CSV'}
                            variant="outline"
                            disabled={!total || exporting}
                            onClick={exportCsv}
                        />
                    )}
                />

                <Tools
                    ariaLabel="Non-conversion filters"
                    search={q}
                    searchLabel="Search"
                    searchPlaceholder="Search name, mobile or customer ID…"
                    onSearch={setQ}
                    filters={[
                        {
                            type: 'date',
                            key: 'from',
                            label: 'From',
                            value: from,
                            onChange: (value) => setFrom(value || firstOfMonthYMD()),
                        },
                        {
                            type: 'date',
                            key: 'to',
                            label: 'To',
                            value: to,
                            onChange: (value) => setTo(value || todayYMD()),
                        },
                    ]}
                />

                <RegistrationBasisNote
                    basis={data?.basis}
                    subject={BASIS_SUBJECT}
                    walkinSentence={walkinBasisSentence(walkins)}
                />

                {err && (
                    <Banner
                        tone="danger"
                        title="Non-conversion could not load"
                        body={String(err)}
                        action={<Button label="Retry" variant="ghost" onClick={load} />}
                    />
                )}

                {!err && (
                    <>
                        <div className="ax-field-grid">
                            {firstLoad ? <SkeletonRows count={2} /> : (
                                <>
                                    <Stat
                                        label="Non-converters"
                                        value={known(data?.total) ? fmtN(data.total) : NO_DATA}
                                        missing={!known(data?.total) ? MISSING.noData : undefined}
                                        caption={qDebounced
                                            ? 'Customer IDs matching the search · not visits'
                                            : 'Customer IDs with no bill or Kitty · not visits'}
                                    />
                                    {/* Beside the cold-lead count, never mixed (U260). */}
                                    <WalkinKpiCard query={walkins} />
                                </>
                            )}
                        </div>

                        <Section
                            id="crx-coldleads"
                            title="Cold Leads"
                            sub={listSub}
                            loading={firstLoad}
                            empty={!firstLoad && !rows.length}
                            emptyTitle="No non-converters"
                            emptyBody="No non-converters in this window."
                        >
                            <div id="crx-coldleads-list" className={busy ? 'is-busy' : undefined}>
                                <RecordList items={items} />
                                {totalPages > 0 ? (
                                    <Pager
                                        page={page}
                                        pages={totalPages}
                                        records={total}
                                        recordLabel="Records"
                                        onGo={setPage}
                                    />
                                ) : null}
                            </div>
                        </Section>
                    </>
                )}
            </div>
        </Surface>
    );
}
