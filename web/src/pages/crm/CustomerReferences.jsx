/* Customer References — the showroom referral register.
 *
 * Every walk-in reference an RSO logs (via n8n or the Excel import):
 * kis showroom, kis RSO ne, kisne reference di, aur referred customer +
 * mobile. Decision numbers first (KPIs), then showroom + RSO breakdowns,
 * then the full searchable/paginated list.
 *
 * Data: /customer-references/overview + /customer-references (paged),
 * branch-scoped server-side. Reuses the .crx (CRM) shared toolbar/KPI/
 * RSO-cell pieces so it speaks the same visual language. ONE BrandLoader
 * gated on data EXISTENCE. Styles: styles/crm-pages.css (.crx).
 */

import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { customerReferenceApi } from '../../api/customerReference.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { toCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';
import {
    BrandLoader, SectionCard as Section, AppSearchBar, AppButton,
    AppInput, AppDropdown, AppPagination,
} from '../../components/shared/index.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { useClientPager } from '../../components/shared/useClientPager.js';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { SearchableSelect } from '../../components/ui/SearchableSelect.jsx';
import { BulkUploadDialog } from '../../components/ui/BulkUploadDialog.jsx';
import {
    IconDownload, IconSend, IconStore, IconUsers, IconCard,
    IconPlus, IconCheck, IconX, IconUpload,
} from '../../components/ui/Icons.jsx';
import {
    CrmToolbar, CrmKpiCard, CrmErrorBanner, CrmEmptyState, CrmBreakdown,
    RsoCell, SoftChip, TONES,
    todayYMD, fmtN, formatDate, safePct,
} from './components/CrmShared.jsx';
import '../../styles/crm-pages.css';

/* References are a historical register (data spans months/years), so the
   page opens on a WIDE default window — last 12 months — instead of the
   month-view used by daily-pulse pages. Otherwise a fresh upload of older
   data looks empty under a "This Month" default. */
const wideFromYMD = () => {
    const d = new Date();
    d.setFullYear(d.getFullYear() - 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const emptyForm = () => ({
    showroom: '', emp_code: '', date: todayYMD(),
    referrer: '', referred_name: '', mobile: '',
});

/* Indian mobile rule (owner 2026-06-13): 10 digits, first 6-9, and no
   single digit repeated 6+ times (9922000000 / 9182888888 → invalid).
   Returns '' when valid, else the reason to show under the field. */
const mobileFormatError = (raw) => {
    const d = String(raw || '').replace(/\D/g, '');
    if (!d) return 'Mobile number required.';
    if (!/^[6-9][0-9]{9}$/.test(d)) return '10-digit number starting 6–9.';
    const counts = {};
    for (const c of d) { counts[c] = (counts[c] || 0) + 1; }
    if (Object.values(counts).some((n) => n >= 6)) return 'Same digit can’t repeat 6 times.';
    return '';
};

export default function CustomerReferences() {
    usePageHeaderSet({
        label: 'References',
        title: 'Customer References',
        tag: 'Showroom referral register — who referred whom, logged RSO-wise.',
    });

    const { user } = useAuth();
    const canBulk = ['super_admin', 'admin'].includes(user?.role);   // historical upload — owner-locked
    const [bulkOpen, setBulkOpen] = useState(false);

    const [searchParams, setSearchParams] = useSearchParams();
    const [from, setFrom] = useState(searchParams.get('from') || wideFromYMD());
    const [to,   setTo]   = useState(searchParams.get('to')   || todayYMD());
    const [q, setQ]       = useState(searchParams.get('q') || '');
    const [qDebounced, setQDebounced] = useState(q.trim());
    const [branchId, setBranchId] = useState(searchParams.get('branchId') || '');
    const [page, setPage] = useState(() => Math.max(1, Math.trunc(Number(searchParams.get('page')) || 1)));

    useEffect(() => {
        const id = setTimeout(() => setQDebounced(q.trim()), 300);
        return () => clearTimeout(id);
    }, [q]);

    useEffect(() => { setPage(1); }, [from, to, qDebounced, branchId]);

    useEffect(() => {
        const sp = new URLSearchParams(searchParams);
        sp.set('from', from);
        sp.set('to', to);
        if (qDebounced) sp.set('q', qDebounced); else sp.delete('q');
        if (branchId) sp.set('branchId', branchId); else sp.delete('branchId');
        sp.set('page', String(page));
        setSearchParams(sp, { replace: true });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [from, to, qDebounced, branchId, page]);

    /* Overview reloads only when the date window changes (not on paging). */
    const overviewQ = useApiQuery(
        ['crm', 'customer-references-overview', { from, to }],
        () => customerReferenceApi.overview({ from, to }),
    );
    const overview = overviewQ.data;

    /* Paged register — page/q/branchId/canonical page size all live in the key so each
       variant caches independently; the current page stays visible while the
       next loads (placeholderData). */
    const listQ = useApiQuery(
        ['crm', 'customer-references', { from, to, page, perPage: PAGINATION_PAGE_SIZE, q: qDebounced, branchId }],
        () => customerReferenceApi.list({ from, to, page, perPage: PAGINATION_PAGE_SIZE, q: qDebounced, branchId }),
        { placeholderData: (prev) => prev },
    );
    const data = listQ.data;
    const busy = listQ.isFetching;
    const err  = listQ.error;
    const load = listQ.refetch;

    /* Surface load failures the way the old loaders did (toast on error). */
    useEffect(() => { if (overviewQ.error) toast.error(overviewQ.error); }, [overviewQ.error]);
    useEffect(() => { if (listQ.error)     toast.error(listQ.error); }, [listQ.error]);

    const rows = data?.rows || [];
    const total = Number(data?.total) || 0;
    const totalPages = total > 0 ? Math.max(1, Math.ceil(total / PAGINATION_PAGE_SIZE)) : 0;

    useEffect(() => {
        if (!data || listQ.isFetching) return;
        const responsePage = Math.max(1, Math.trunc(Number(data.page) || page));
        const nextPage = Math.min(responsePage, totalPages || 1);
        if (page !== nextPage) setPage(nextPage);
    }, [data, listQ.isFetching, page, totalPages]);
    const totals = overview?.totals;

    /* % = share of TOTAL references (bars sum to ~100% → a real distribution),
       not % of the biggest showroom. */
    const showroomBars = useMemo(() => {
        const list = overview?.byShowroom || [];
        const sum = list.reduce((a, s) => a + (s.references_count || 0), 0);
        return list.map((s) => ({
            key: s.branch_id,
            label: s.showroom_code,
            value: fmtN(s.references_count),
            pct: safePct(s.references_count, sum),
            tone: TONES.indigo,
            meta: `${s.rso_count} RSO`,
            title: `${s.showroom_name}: ${s.references_count} references · ${safePct(s.references_count, sum)}% of total · ${s.rso_count} RSOs`,
        }));
    }, [overview]);

    /* Showroom filter options — from the (unfiltered) overview, so the picker
       lists every showroom the user can see, not just the current filter. */
    const filterShowrooms = useMemo(
        () => (overview?.byShowroom || []).map((s) => ({ id: String(s.branch_id), code: s.showroom_code })),
        [overview],
    );
    const shopFilterOptions = useMemo(
        () => [{ value: '', label: 'All showrooms' },
               ...filterShowrooms.map((s) => ({ value: s.id, label: s.code }))],
        [filterShowrooms],
    );

    /* RSO leaderboard — searchable + paginated client-side (overview returns
       the full RSO array; it grows to 200+, so search + page it). */
    const rsoLeader = useClientPager(overview?.byRso || [], {
        searchKeys: ['rso_name', 'rso_emp_code', 'showroom_code'],
    });

    /* Export ALL rows in the current date range + filters in canonical
       fixed-size pages so a server-side page cap cannot truncate the CSV. */
    const exportCsv = async () => {
        if (!total) return;
        const tid = toast.loading(`Preparing ${fmtN(total)} rows…`);
        try {
            const all = await fetchAllPages(
                async (args) => {
                    const response = await customerReferenceApi.list(args);
                    return {
                        ...response,
                        pages: Number(response.pages)
                            || Math.max(1, Math.ceil((Number(response.total) || 0) / PAGINATION_PAGE_SIZE)),
                    };
                },
                { from, to, q: qDebounced, branchId },
                { perPage: PAGINATION_PAGE_SIZE },
            );
            const allRows = all.rows;
            const cols = [
                { key: 'ref_date',       label: 'Date', format: formatDate },
                { key: 'showroom_code',  label: 'Showroom' },
                { key: 'rso_emp_code',   label: 'RSO Emp Code' },
                { key: 'rso_name',       label: 'RSO Name' },
                { key: 'referrer_name',  label: 'Referred By' },
                { key: 'referred_name',  label: 'Referred Customer' },
                { key: 'referred_mobile', label: 'Mobile' },
            ];
            downloadCsv(`customer-references-${from}-to-${to}.csv`, toCsv(allRows, cols));
            toast.success(`${allRows.length} rows downloaded.`, { id: tid });
        } catch (e) {
            toast.error(getApiErrorMessage(e, 'Could not prepare download.'), { id: tid });
        }
    };

    /* ── Add-Reference drawer (in-app form → ingest_referral) ───────── */
    const [drawerOpen, setDrawerOpen] = useState(false);
    const [opts, setOpts]   = useState(null);     // { showrooms, rsos }
    const [form, setForm]   = useState(emptyForm);
    const [saving, setSaving] = useState(false);
    const [attempted, setAttempted] = useState(false);

    const [mobileDup, setMobileDup] = useState(null);   // null | { exists, existing }

    const openDrawer = () => {
        setForm(emptyForm());
        setAttempted(false);
        setMobileDup(null);
        setDrawerOpen(true);
        if (!opts) {
            customerReferenceApi.formOptions()
                .then(setOpts)
                .catch((e) => toast.error(getApiErrorMessage(e, 'Could not load showroom / RSO list.')));
        }
    };

    /* Live "already a reference?" check — debounced on the mobile field so
       the RSO sees the duplicate BEFORE filling/submitting (owner rule:
       a number that's already referred must not be submitted again). */
    useEffect(() => {
        if (!drawerOpen) return undefined;
        const digits = (form.mobile || '').replace(/\D/g, '');
        // Only ask the server once the number is a VALID Indian mobile —
        // no point dup-checking a malformed number.
        if (mobileFormatError(digits)) { setMobileDup(null); return undefined; }
        let alive = true;
        const id = setTimeout(() => {
            customerReferenceApi.checkMobile(digits)
                .then((r) => { if (alive) setMobileDup(r); })
                .catch(() => { if (alive) setMobileDup(null); });
        }, 350);
        return () => { alive = false; clearTimeout(id); };
    }, [form.mobile, drawerOpen]);

    const setField = (k) => (v) => setForm((f) => {
        const next = { ...f, [k]: v };
        if (k === 'showroom') next.emp_code = '';   // showroom change → reset RSO
        return next;
    });

    const showroomOptions = useMemo(
        () => (opts?.showrooms || []).map((s) => ({
            value: s.showroom_code, label: `${s.showroom_name} (${s.showroom_code})`,
        })),
        [opts],
    );
    const rsoOptions = useMemo(() => {
        const list = opts?.rsos || [];
        const scoped = form.showroom ? list.filter((r) => r.showroom_code === form.showroom) : list;
        return scoped.map((r) => ({ value: String(r.emp_code), label: `${r.emp_code} — ${r.rso_name}` }));
    }, [opts, form.showroom]);

    /* When the scoped options leave only ONE choice (typical for an RSO —
       their single showroom + just themselves), pre-select it so they only
       fill the referrer/customer fields. */
    useEffect(() => {
        if (showroomOptions.length === 1 && !form.showroom) {
            setForm((f) => ({ ...f, showroom: showroomOptions[0].value }));
        }
    }, [showroomOptions]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => {
        if (rsoOptions.length === 1 && form.showroom && !form.emp_code) {
            setForm((f) => ({ ...f, emp_code: rsoOptions[0].value }));
        }
    }, [rsoOptions, form.showroom]); // eslint-disable-line react-hooks/exhaustive-deps

    const mobileDigits = (form.mobile || '').replace(/\D/g, '');
    const mobileFmtErr = mobileFormatError(mobileDigits);
    const dupMessage = mobileDup?.exists
        ? (() => {
            const e = mobileDup.existing || {};
            const bits = [
                e.ref_date ? String(e.ref_date).slice(0, 10) : '',
                e.rso_name || (e.rso_emp_code ? `RSO ${e.rso_emp_code}` : ''),
                e.showroom_code || '',
            ].filter(Boolean).join(' · ');
            return `Already a reference${bits ? ` (${bits})` : ''}.`;
        })()
        : '';
    const formErrors = {
        showroom:      !form.showroom ? 'Select a showroom.' : '',
        emp_code:      !form.emp_code ? 'Select the RSO.' : '',
        referrer:      !form.referrer.trim() ? 'Who gave the reference?' : '',
        referred_name: !form.referred_name.trim() ? 'Customer name required.' : '',
        mobile:        mobileFmtErr || dupMessage || '',
    };
    const isValid = !Object.values(formErrors).some(Boolean);
    /* Mobile feedback: nag only once 10 digits typed (or after a submit
       attempt) — format error first, then the duplicate warning. */
    const mobileShownError = (attempted || mobileDigits.length >= 10) ? (mobileFmtErr || dupMessage) : '';
    const mobileIsFresh = !mobileFmtErr && mobileDup && mobileDup.exists === false;
    const showErr = (k) => (attempted ? formErrors[k] : '');

    const submitReferral = async (e) => {
        e?.preventDefault?.();
        setAttempted(true);
        if (!isValid) return;
        setSaving(true);
        try {
            const rso = (opts?.rsos || []).find((r) => String(r.emp_code) === String(form.emp_code));
            const receipt = await customerReferenceApi.create({
                showroom:      form.showroom,
                date:          todayYMD(),   // auto: the day the form is filled
                emp_code:      form.emp_code,
                emp_name:      rso?.rso_name || '',
                referrer:      form.referrer.trim(),
                referred_name: form.referred_name.trim(),
                mobile:        form.mobile.trim(),
            });
            toast.success(receipt?.action === 'updated'
                ? 'Already logged — details updated.'
                : 'Reference saved.');
            setDrawerOpen(false);
            queryClient.invalidateQueries({ queryKey: ['crm', 'customer-references'] });
            queryClient.invalidateQueries({ queryKey: ['crm', 'customer-references-overview'] });
        } catch (e2) {
            toast.error(getApiErrorMessage(e2, 'Could not save reference.'));
        } finally {
            setSaving(false);
        }
    };

    /* Bulk historical upload (super_admin/admin). Returns a row-level
       report; surface inserted/updated + a preview of skipped rows. */
    const onBulkUpload = async (file) => {
        try {
            const r = await customerReferenceApi.bulk(file);
            const done = (Number(r.inserted) || 0) + (Number(r.updated) || 0);
            if (done > 0) toast.success(`Imported ${done} reference(s)${r.updated ? ` (${r.updated} updated)` : ''}.`);
            const errs = r.errors || [];
            if (errs.length) {
                const preview = errs.slice(0, 6).map((e) => `Row ${e.row}: ${e.message}`).join('\n');
                toast.error(
                    <span style={{ whiteSpace: 'pre-line' }}>
                        {`${errs.length} row(s) skipped:\n${preview}${errs.length > 6 ? '\n…' : ''}`}
                    </span>,
                    { duration: 11000 },
                );
            } else if (done === 0) {
                toast('No rows imported (file empty or all duplicates).');
            }
            setBulkOpen(false);
            queryClient.invalidateQueries({ queryKey: ['crm', 'customer-references'] });
            queryClient.invalidateQueries({ queryKey: ['crm', 'customer-references-overview'] });
        } catch (e) {
            toast.error(getApiErrorMessage(e, 'Upload failed.'));
        }
    };

    return (
        <div className="page crx cref-page">

            <CrmToolbar
                from={from} to={to} onFrom={setFrom} onTo={setTo}
                onRefresh={load} busy={busy}
                ariaLabel="Reference date window"
                end={
                    <>
                        <AppButton
                            variant="primary" size="sm"
                            onClick={openDrawer}
                            icon={<IconPlus size={13} />}
                        >
                            Add Reference
                        </AppButton>
                        {canBulk && (
                            <AppButton
                                variant="secondary" size="sm"
                                onClick={() => setBulkOpen(true)}
                                icon={<IconUpload size={13} />}
                            >
                                Upload Excel
                            </AppButton>
                        )}
                        <AppButton
                            variant="secondary" size="sm"
                            onClick={exportCsv} disabled={!rows.length}
                            icon={<IconDownload size={13} />}
                        >
                            Export CSV
                        </AppButton>
                    </>
                }
            />

            {data && (
            <>
                {/* ── KPI row ── */}
                <div className="sov-kpis">
                    <CrmKpiCard
                        accent="indigo" icon={<IconSend size={16} />}
                        label="Total References"
                        value={fmtN(totals?.total)}
                        sub={`${fmtN(totals?.unique_mobiles)} unique numbers`}
                    />
                    <CrmKpiCard
                        accent="violet" icon={<IconStore size={16} />}
                        label="Showrooms"
                        value={fmtN(totals?.showrooms)}
                        sub="contributing references"
                    />
                    <CrmKpiCard
                        accent="sky" icon={<IconUsers size={16} />}
                        label="Active RSOs"
                        value={fmtN(totals?.rsos)}
                        sub="logged at least one"
                    />
                    <CrmKpiCard
                        accent="emerald" icon={<IconCard size={16} />}
                        label="Unique Mobiles"
                        value={fmtN(totals?.unique_mobiles)}
                        sub="distinct referred customers"
                    />
                </div>

                {/* ── Showroom breakdown — searchable + paginated (5→200 showrooms) ── */}
                <CrmBreakdown
                    id="cref-showrooms"
                    title="Showroom-wise"
                    sub={`${overview?.byShowroom?.length || 0} showrooms`}
                    rows={showroomBars}
                    searchable
                    searchPlaceholder="Search showroom…"
                    emptyText="No references in this window."
                />

                {/* ── RSO leaderboard — searchable + paginated (200+ RSOs) ── */}
                <Section
                    id="cref-rsos"
                    title="RSO Leaderboard"
                    sub={rsoLeader.qx
                        ? `${rsoLeader.filtered.length} of ${rsoLeader.total} matching “${rsoLeader.q}”`
                        : `${overview?.byRso?.length || 0} RSOs · most references first`}
                    defaultOpen
                    right={rsoLeader.total > 0 ? (
                        <div className="crx-tools">
                            <AppSearchBar
                                value={rsoLeader.q} onChange={rsoLeader.setQ}
                                placeholder="Search RSO…" ariaLabel="Search RSO leaderboard"
                            />
                        </div>
                    ) : undefined}
                    footer={(
                        <AppPagination
                            page={rsoLeader.page}
                            pageCount={rsoLeader.filteredTotal ? rsoLeader.pages : 0}
                            totalRecords={rsoLeader.filteredTotal}
                            onChange={rsoLeader.setPage}
                            loading={overviewQ.isFetching}
                            ariaControls="cref-rso-table"
                            ariaLabel="RSO leaderboard pagination"
                        />
                    )}
                >
                    <div id="cref-rso-table" className="sov-table sov-table--refrso" role="table" aria-label="RSO leaderboard">
                        <div className="sov-tr sov-tr--head" role="row">
                            <span role="columnheader">RSO</span>
                            <span role="columnheader" className="hide-sm">Showroom</span>
                            <span role="columnheader" className="num">References</span>
                        </div>
                        {overviewQ.error ? (
                            <CrmErrorBanner message={overviewQ.error} onRetry={overviewQ.refetch} />
                        ) : overviewQ.loading ? (
                            <BrandLoader label="Loading RSO leaderboard…" className="sov-pageloader" />
                        ) : rsoLeader.pageRows.map((r) => (
                            <div className="sov-tr" role="row" key={`${r.rso_emp_code}-${r.showroom_code}`}>
                                <span role="cell">
                                    <RsoCell name={r.rso_name} empCode={r.rso_emp_code} />
                                </span>
                                <span className="hide-sm" role="cell">
                                    <span className="sov-code">{r.showroom_code}</span>
                                </span>
                                <span className="num strong" role="cell">{fmtN(r.references_count)}</span>
                            </div>
                        ))}
                        {!overviewQ.loading && !overviewQ.error && !rsoLeader.filtered.length &&
                            <CrmEmptyState>{rsoLeader.qx ? `No RSO matches “${rsoLeader.q}”.` : 'No RSO activity in this window.'}</CrmEmptyState>}
                    </div>
                </Section>
            </>
            )}

                {/* ── Full register ── */}
                <Section
                    id="cref-list"
                    title="All References"
                    sub={`${fmtN(total)} references${qDebounced ? ` · matching “${qDebounced}”` : ''}`}
                    right={
                        <div className="crx-tools">
                            <AppSearchBar
                                value={q} onChange={setQ}
                                placeholder="Search customer, referrer, mobile or RSO…"
                                ariaLabel="Search references"
                            />
                            {filterShowrooms.length > 1 && (
                                <span className="crx-shopfilter" aria-label="Filter by showroom">
                                    <SearchableSelect
                                        value={branchId}
                                        onChange={setBranchId}
                                        options={shopFilterOptions}
                                        placeholder="All showrooms"
                                        allowClear={false}
                                    />
                                </span>
                            )}
                        </div>
                    }
                    footer={(
                        <AppPagination
                            page={page}
                            pageCount={data ? totalPages : 0}
                            totalRecords={data ? total : 0}
                            onChange={setPage}
                            loading={busy}
                            ariaControls="cref-list-rows"
                            ariaLabel="Customer references pagination"
                        />
                    )}
                >
                    <div id="cref-list-rows">
                    {err && <CrmErrorBanner message={err} onRetry={load} />}

                    {!data ? (
                        !err && <BrandLoader label="Loading references…" className="sov-pageloader" />
                    ) : (
                    <div className={`sov-table sov-table--refs ${busy ? 'is-busy' : ''}`} role="table" aria-label="Customer references">
                        <div className="sov-tr sov-tr--head" role="row">
                            <span role="columnheader" className="hide-sm">Date</span>
                            <span role="columnheader" className="hide-sm">Showroom</span>
                            <span role="columnheader">RSO</span>
                            <span role="columnheader" className="hide-md">Referred By</span>
                            <span role="columnheader">Referred Customer</span>
                            <span role="columnheader">Mobile</span>
                        </div>

                        {rows.map((row) => (
                            <div className="sov-tr" role="row" key={row.id}>
                                <span className="crx-plain hide-sm" role="cell">{formatDate(row.ref_date)}</span>
                                <span className="hide-sm" role="cell">
                                    <span className="sov-code">{row.showroom_code || '—'}</span>
                                </span>
                                <span role="cell">
                                    <RsoCell name={row.rso_name} empCode={row.rso_emp_code} />
                                </span>
                                <span className="hide-md" role="cell">
                                    <span className="sov-entity__name" title={row.referrer_name || ''}>
                                        {row.referrer_name || '—'}
                                    </span>
                                </span>
                                <span role="cell">
                                    <span className="sov-entity__name" title={row.referred_name || ''}>
                                        {row.referred_name || '—'}
                                    </span>
                                </span>
                                <span className="crx-plain" role="cell">{row.referred_mobile || '—'}</span>
                            </div>
                        ))}

                        {!rows.length && <CrmEmptyState>No references in this window.</CrmEmptyState>}
                    </div>
                    )}
                    </div>
                </Section>

            {/* ── Add-Reference drawer ── */}
            <FormDrawer
                open={drawerOpen}
                title="Add Reference"
                sub="Log a walk-in customer reference."
                onClose={() => !saving && setDrawerOpen(false)}
                width={460}
                footer={(
                    <div className="entity-form-foot">
                        {attempted && !isValid && (
                            <span className="entity-form-foot__hint" role="status">
                                Fix the highlighted fields to save.
                            </span>
                        )}
                        <div className="entity-form-foot__actions">
                            <AppButton variant="ghost" size="md" onClick={() => setDrawerOpen(false)}
                                       disabled={saving} icon={<IconX size={13} />}>
                                Cancel
                            </AppButton>
                            <AppButton variant="primary" size="md" onClick={submitReferral}
                                       loading={saving} icon={<IconCheck size={13} />} type="submit">
                                {saving ? 'Saving…' : 'Save Reference'}
                            </AppButton>
                        </div>
                    </div>
                )}
            >
                <form onSubmit={submitReferral} className="drawer-form" noValidate>
                    <AppDropdown
                        label="Showroom" required
                        value={form.showroom}
                        onChange={setField('showroom')}
                        options={showroomOptions}
                        placeholder={opts ? 'Select showroom…' : 'Loading…'}
                        error={showErr('showroom')}
                    />
                    <AppDropdown
                        label="RSO (who logged it)" required
                        value={form.emp_code}
                        onChange={setField('emp_code')}
                        options={rsoOptions}
                        disabled={!form.showroom}
                        placeholder={!form.showroom
                            ? 'Select showroom first…'
                            : (rsoOptions.length ? 'Select RSO…' : 'No RSO in this showroom')}
                        error={showErr('emp_code')}
                    />
                    <AppInput
                        label="Who gave the reference?" required
                        value={form.referrer}
                        onChange={setField('referrer')}
                        error={showErr('referrer')}
                        placeholder="Referrer name"
                        autoComplete="off"
                    />
                    <AppInput
                        label="Referred customer name" required
                        value={form.referred_name}
                        onChange={setField('referred_name')}
                        error={showErr('referred_name')}
                        placeholder="Customer name"
                        autoComplete="off"
                    />
                    <AppInput
                        label="Referred customer mobile" required type="tel"
                        value={form.mobile}
                        onChange={setField('mobile')}
                        error={mobileShownError}
                        hint={!mobileShownError && mobileIsFresh ? 'Number is new — not referred yet.' : undefined}
                        placeholder="10-digit mobile, starts 6–9"
                        inputMode="numeric"
                        maxLength={10}
                        autoComplete="off"
                    />
                </form>
            </FormDrawer>

            {/* Bulk historical upload — super_admin / admin only */}
            {canBulk && (
                <BulkUploadDialog
                    open={bulkOpen}
                    title="Upload Customer References"
                    templateNote="Upload your existing references Excel/CSV. Columns must match the template. Duplicate or invalid mobile numbers are skipped and reported."
                    acceptedColumns={[
                        'Date', 'Showroom Code', 'Emp ID', 'Emp Name',
                        'Who gave the reference?', 'Referred Customer Name', 'Referred Customer Mobile',
                    ]}
                    onClose={() => setBulkOpen(false)}
                    onDownloadTemplate={() => customerReferenceApi.template()}
                    onUpload={onBulkUpload}
                />
            )}
        </div>
    );
}
