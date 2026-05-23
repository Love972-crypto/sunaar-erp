import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { crmApi } from '../../api/crm.js';
import { AppButton, AppInput, AppPagination } from '../../components/shared/index.js';
import { IconDownload, IconSearch } from '../../components/ui/Icons.jsx';
import { AsyncContentRegion, CardGridSkeleton } from '../../components/ui/AsyncContentRegion.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { toCsv, downloadCsv } from '../../utils/csv.js';
import {
    CrmEmptyState,
    CrmErrorBanner,
    CrmExpandableRow,
    CrmMetricGrid,
    CrmProfileAction,
    CrmRangeControls,
    CrmRows,
    CrmStatPills,
    SectionHeader,
    firstOfMonthYMD,
    fmtN,
    formatDate,
    todayYMD,
} from './components/CrmShared.jsx';

const PER_PAGE = 50;

export default function CrmNonConversion() {
    usePageHeaderSet({
        label: 'CRM',
        title: 'Non-Conversion',
        tag: 'Cold leads: walked-in customers with no bill and no kitty scheme.',
    });

    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const [from, setFrom] = useState(searchParams.get('from') || firstOfMonthYMD());
    const [to, setTo] = useState(searchParams.get('to') || todayYMD());
    const [q, setQ] = useState(searchParams.get('q') || '');
    const [qDebounced, setQDebounced] = useState(q.trim());
    const [page, setPage] = useState(Number(searchParams.get('page')) || 1);
    const [data, setData] = useState(null);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState(null);
    const [openRows, setOpenRows] = useState({});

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

    const load = async () => {
        setBusy(true);
        setErr(null);
        try {
            const d = await crmApi.nonConversion({
                from,
                to,
                page,
                perPage: PER_PAGE,
                q: qDebounced,
            });
            setData(d);
        } catch (e) {
            const message = getApiErrorMessage(e, 'Could not load non-conversion list.');
            setErr(message);
            toast.error(message);
        } finally {
            setBusy(false);
        }
    };

    useEffect(() => {
        load();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [from, to, page, qDebounced]);

    const rows = data?.rows || [];
    const total = Number(data?.total) || 0;
    const totalPages = Math.max(1, Math.ceil(total / PER_PAGE));

    const exportCsv = () => {
        if (!rows.length) return;
        const cols = [
            { key: 'customer_id', label: 'Customer ID' },
            { key: 'customer_name', label: 'Name' },
            { key: 'mobile', label: 'Mobile' },
            { key: 'email', label: 'Email' },
            { key: 'branch_code', label: 'Branch' },
            { key: 'rso_name', label: 'RSO' },
            { key: 'created_date', label: 'Walked-in Date', format: formatDate },
            { key: 'days_since_walkin', label: 'Days Since' },
        ];
        downloadCsv(`non-conversion-${from}-to-${to}-p${page}.csv`, toCsv(rows, cols));
        toast.success(`${rows.length} rows downloaded.`);
    };

    return (
        <div className="page sales-page crm-non-conversion-page">
            <CrmRangeControls
                from={from}
                to={to}
                onFromChange={setFrom}
                onToChange={setTo}
                onRefresh={load}
                busy={busy}
            >
                <AppButton
                    variant="secondary"
                    size="sm"
                    onClick={exportCsv}
                    disabled={!rows.length}
                    icon={<IconDownload size={13} />}
                >
                    Export CSV
                </AppButton>
            </CrmRangeControls>

            {err && <CrmErrorBanner message={err} onRetry={load} />}

            <SectionHeader accent="var(--accent)">Cold Lead List</SectionHeader>
            <section className="report-controls is-sticky">
                <div className="sales-toolbar-search">
                    <AppInput
                        placeholder="Search name, mobile, or customer ID..."
                        value={q}
                        onChange={setQ}
                        prefix={<IconSearch size={14} />}
                        aria-label="Search non-conversion customers"
                    />
                </div>
            </section>

            <CrmStatPills
                items={[
                    busy ? 'Loading...' : `${fmtN(total)} non-converters`,
                    qDebounced ? `Matching "${qDebounced}"` : '',
                    `Page ${fmtN(page)} of ${fmtN(totalPages)}`,
                ]}
            />

            <AsyncContentRegion
                busy={busy}
                ready={!!data}
                minHeight={520}
                skeleton={<CardGridSkeleton cards={8} />}
            >
                {data && (
                    <>
                        <CrmRows>
                            {rows.map((row) => (
                                <CrmExpandableRow
                                    key={row.unique_customer_id}
                                    id={`crm-non-conversion-${row.unique_customer_id}`}
                                    badge={row.branch_code || '-'}
                                    title={row.customer_name || 'Customer'}
                                    subtitle={`ID ${row.customer_id || '-'} | ${row.mobile || '-'} | RSO ${row.rso_name || '-'}`}
                                    value={`${fmtN(row.days_since_walkin)}d`}
                                    valueSub="Since walk-in"
                                    isOpen={!!openRows[row.unique_customer_id]}
                                    onToggle={() => setOpenRows((s) => ({
                                        ...s,
                                        [row.unique_customer_id]: !s[row.unique_customer_id],
                                    }))}
                                >
                                    <CrmMetricGrid
                                        items={[
                                            { label: 'Customer ID', value: row.customer_id || '-' },
                                            { label: 'Mobile', value: row.mobile || '-' },
                                            { label: 'Email', value: row.email || '-' },
                                            { label: 'Branch', value: row.branch_code || '-' },
                                            { label: 'RSO', value: row.rso_name || '-' },
                                            { label: 'Walked-in', value: formatDate(row.created_date) },
                                            { label: 'Days since', value: `${fmtN(row.days_since_walkin)}d`, tone: 'var(--ruby)' },
                                        ]}
                                    />
                                    <CrmProfileAction onClick={() => navigate(`/crm/customer/${row.unique_customer_id}`)} />
                                </CrmExpandableRow>
                            ))}
                            {!rows.length && <CrmEmptyState>No non-converters in this window.</CrmEmptyState>}
                        </CrmRows>

                        {total > 0 && (
                            <AppPagination
                                currentPage={page}
                                totalPages={totalPages}
                                totalItems={total}
                                pageSize={PER_PAGE}
                                onPageChange={setPage}
                                showRowsPerPage={false}
                            />
                        )}
                    </>
                )}
            </AsyncContentRegion>
        </div>
    );
}
