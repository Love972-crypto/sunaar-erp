/* Google Reviews — the showroom Google-review register + RSO performance.
 *
 * Reviews flow in from the n8n Google-Business workflow (live ingest). The AI
 * puts a best-guess RSO name on each review; admin/branch_manager/manager map
 * it to a real employee (emp-code) here, and the canonical name then comes live
 * from the org master. branch_manager/manager may set it ONCE per review;
 * admin/super_admin unlimited (enforced server-side). That mapping powers the
 * RSO performance breakdown.
 *
 * Data: /google-reviews/overview + /google-reviews (paged), branch-scoped
 * server-side. Reuses the .crx (CRM) shared pieces. Styles: crm-pages.css.
 */

import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { googleReviewsApi } from '../../api/googleReviews.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { toCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';
import {
    BrandLoader, SectionCard as Section, AppPagination, AppSearchBar, AppButton, AppDropdown,
} from '../../components/shared/index.js';
import { useClientPager } from '../../components/shared/useClientPager.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { SearchableSelect } from '../../components/ui/SearchableSelect.jsx';
import {
    IconDownload, IconStar, IconMessage, IconStore, IconAward, IconUsers,
    IconEdit, IconLock, IconCheck, IconX,
} from '../../components/ui/Icons.jsx';
import {
    CrmToolbar, CrmKpiCard, CrmErrorBanner, CrmEmptyState, CrmBars, CrmBreakdown, RsoCell,
    TONES, firstOfMonthYMD, todayYMD, fmtN, formatDate, safePct,
} from './components/CrmShared.jsx';
import '../../styles/crm-pages.css';

/* Compact star + score, tone by score (styles in crm-pages.css). */
const GrRating = ({ value, raw }) => {
    const n = Math.round(Number(value) || 0);
    const cls = n >= 1 && n <= 5 ? n : 0;
    return (
        <span className={`gr-rating gr-rating--${cls}`} title={raw || (value != null ? `${value} / 5` : 'No rating')}>
            <IconStar size={13} />
            {value != null ? value : '—'}
        </span>
    );
};

export default function GoogleReviews() {
    usePageHeaderSet({
        label: 'Reviews',
        title: 'Google Reviews',
        tag: 'Google reviews — ratings, replies and RSO performance.',
    });

    const { user } = useAuth();
    const isAdmin = ['super_admin', 'admin'].includes(user?.role);
    /* Plain 'user' (RSO) is VIEW-ONLY — they see their own reviews but cannot
       assign/edit. Managers can map until the review is locked once; admins
       always (server is the source of truth — this just gates the UI). */
    const canManage = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager'].includes(user?.role);
    const canEdit = (row) => canManage && (isAdmin || !row.rso_manager_locked);

    const [searchParams, setSearchParams] = useSearchParams();
    const [from, setFrom] = useState(searchParams.get('from') || firstOfMonthYMD());
    const [to,   setTo]   = useState(searchParams.get('to')   || todayYMD());
    const [q, setQ]       = useState(searchParams.get('q') || '');
    const [qDebounced, setQDebounced] = useState(q.trim());
    const [rating, setRating] = useState(searchParams.get('rating') || '');
    const [branchId, setBranchId] = useState(searchParams.get('branchId') || '');
    const [page, setPage] = useState(() => Math.max(1, Math.trunc(Number(searchParams.get('page')) || 1)));

    const [onlyUnassigned, setOnlyUnassigned] = useState(false);  // list filter
    /* Assign-RSO drawer state. */
    const [assignRow, setAssignRow] = useState(null);
    const [rsoByBranch, setRsoByBranch] = useState({});   // branch_id -> [{emp_code, rso_name}]
    const [assignEmp, setAssignEmp] = useState('');
    const [savingAssign, setSavingAssign] = useState(false);
    const [assignAll, setAssignAll] = useState(false);    // admin: dropdown shows ALL showrooms' RSOs (RSOs transfer)

    useEffect(() => {
        const id = setTimeout(() => setQDebounced(q.trim()), 300);
        return () => clearTimeout(id);
    }, [q]);

    useEffect(() => { setPage(1); }, [from, to, qDebounced, rating, branchId, onlyUnassigned]);

    useEffect(() => {
        const sp = new URLSearchParams(searchParams);
        sp.set('from', from);
        sp.set('to', to);
        if (qDebounced) sp.set('q', qDebounced); else sp.delete('q');
        if (rating) sp.set('rating', rating); else sp.delete('rating');
        if (branchId) sp.set('branchId', branchId); else sp.delete('branchId');
        sp.set('page', String(page));
        setSearchParams(sp, { replace: true });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [from, to, qDebounced, rating, branchId, page]);

    /* Overview reloads only when the date window changes (not on paging). */
    const overviewQ = useApiQuery(
        ['crm', 'google-reviews-overview', { from, to }],
        () => googleReviewsApi.overview({ from, to }),
    );
    const overview = overviewQ.data;

    /* Paged register — every filter that changes the response is in the key so
       each variant caches independently; the current page stays visible while
       the next loads (placeholderData). */
    const listQ = useApiQuery(
        ['crm', 'google-reviews', { from, to, page, perPage: PAGINATION_PAGE_SIZE, q: qDebounced, rating, branchId, unassigned: onlyUnassigned }],
        () => googleReviewsApi.list({ from, to, page, perPage: PAGINATION_PAGE_SIZE, q: qDebounced, rating, branchId, unassigned: onlyUnassigned }),
        { placeholderData: (prev) => prev },
    );
    const data = listQ.data;
    const busy = listQ.isFetching;
    const err  = listQ.error;
    const load = listQ.refetch;

    /* Pending RSO mapping (AI-named, not assigned) — manager+ only. */
    const unassignedQ = useApiQuery(
        ['crm', 'google-reviews-unassigned', { from, to }],
        () => googleReviewsApi.unassigned({ from, to }),
        { enabled: canManage },
    );
    const unassignedData = unassignedQ.data;
    const pendingShowrooms = useClientPager(unassignedData?.byShowroom || [], {
        searchKeys: ['showroom_code'],
    });
    const pendingAiNames = useClientPager(unassignedData?.byAiName || [], {
        searchKeys: ['ai_rso_name', 'showroom_code'],
    });

    /* Admin "All showrooms" RSO list (RSOs transfer between showrooms) —
       fetched lazily, only once the admin switches the drawer to "All". */
    const allRsosQ = useApiQuery(
        ['crm', 'google-reviews-rso-options', { all: true }],
        () => googleReviewsApi.rsoOptions({}),
        { enabled: assignAll && isAdmin },
    );
    const allRsos = allRsosQ.data;

    /* Surface load failures the way the old loaders did (toast on error). */
    useEffect(() => { if (overviewQ.error) toast.error(overviewQ.error); }, [overviewQ.error]);
    useEffect(() => { if (listQ.error)     toast.error(listQ.error); }, [listQ.error]);
    useEffect(() => { if (allRsosQ.error)  toast.error(allRsosQ.error); }, [allRsosQ.error]);

    const rows = data?.rows || [];
    const total = Number(data?.total) || 0;
    const totalPages = total > 0 ? Math.max(1, Math.ceil(total / PAGINATION_PAGE_SIZE)) : 0;

    /* Filters and RSO mapping can shrink the result set. Ignore placeholder
       data while fetching, then redirect a stale URL page to the last valid page. */
    useEffect(() => {
        if (!data || listQ.isFetching) return;
        const responsePage = Math.max(1, Math.trunc(Number(data.page) || page));
        const nextPage = Math.min(responsePage, totalPages || 1);
        if (page !== nextPage) setPage(nextPage);
    }, [data, listQ.isFetching, page, totalPages]);
    const totals = overview?.totals;
    const replyRate = safePct(totals?.replied, totals?.total);
    const fiveShare = safePct(totals?.five_star, totals?.total);

    const ratingBars = useMemo(() => {
        const map = Object.fromEntries((overview?.ratingDist || []).map((d) => [d.rating, d.cnt]));
        const order = [5, 4, 3, 2, 1];
        const sum = order.reduce((a, r) => a + (map[r] || 0), 0);
        const tone = { 5: TONES.emerald, 4: TONES.sky, 3: TONES.amber, 2: '#fb923c', 1: TONES.rose };
        return order.map((r) => ({
            key: r, label: `${r} ★`, value: fmtN(map[r] || 0),
            pct: safePct(map[r] || 0, sum), tone: tone[r],
            title: `${r} star: ${map[r] || 0} reviews`,
        }));
    }, [overview]);

    /* % = share of TOTAL (so the bars sum to ~100% and read as a real
       distribution), not % of the biggest showroom. */
    const showroomBars = useMemo(() => {
        const list = overview?.byShowroom || [];
        const sum = list.reduce((a, s) => a + (s.reviews_count || 0), 0);
        return list.map((s) => ({
            key: s.branch_id, label: s.showroom_code, value: fmtN(s.reviews_count),
            pct: safePct(s.reviews_count, sum), tone: TONES.indigo,
            meta: s.avg_rating != null ? `${s.avg_rating}★` : '—',
            title: `${s.showroom_name}: ${s.reviews_count} reviews · ${safePct(s.reviews_count, sum)}% of total · avg ${s.avg_rating ?? '—'}★ · ${s.replied} replied`,
        }));
    }, [overview]);

    const rsoBars = useMemo(() => {
        const list = overview?.byRso || [];
        const sum = list.reduce((a, r) => a + (r.reviews_count || 0), 0);
        return list.map((r) => ({
            key: r.rso_emp_code, label: r.rso_name || `#${r.rso_emp_code}`, value: fmtN(r.reviews_count),
            pct: safePct(r.reviews_count, sum), tone: TONES.violet,
            meta: r.avg_rating != null ? `${r.avg_rating}★` : '—',
            title: `${r.rso_name} (${r.rso_emp_code}): ${r.reviews_count} reviews · ${safePct(r.reviews_count, sum)}% of mapped · avg ${r.avg_rating ?? '—'}★ · ${r.five_star} five-star`,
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

    /* Export every fixed-size response page so backend enforcement can never
       truncate the CSV to the first response page. */
    const exportCsv = async () => {
        if (!total) return;
        const tid = toast.loading(`Preparing ${fmtN(total)} rows…`);
        try {
            const all = await fetchAllPages(
                async (args) => {
                    const response = await googleReviewsApi.list({
                        ...args,
                        from,
                        to,
                        q: qDebounced,
                        rating,
                        branchId,
                    });
                    return {
                        ...response,
                        pages: response.pages
                            ?? Math.max(1, Math.ceil((response.total || 0) / PAGINATION_PAGE_SIZE)),
                    };
                },
                {},
                { perPage: PAGINATION_PAGE_SIZE },
            );
            const allRows = all.rows;
            const cols = [
                { key: 'review_ts',     label: 'Date', format: formatDate },
                { key: 'showroom_code', label: 'Showroom' },
                { key: 'customer_name', label: 'Customer' },
                { key: 'rating',        label: 'Rating' },
                { key: 'comment',       label: 'Comment' },
                { key: 'reply',         label: 'Reply' },
                { key: 'rso_emp_code',  label: 'RSO Emp Code' },
                { key: 'assigned_rso_name', label: 'RSO Name' },
                { key: 'ai_rso_name',   label: 'AI Guess' },
            ];
            downloadCsv(`google-reviews-${from}-to-${to}.csv`, toCsv(allRows, cols));
            toast.success(`${allRows.length} rows downloaded.`, { id: tid });
        } catch (e) {
            toast.error(getApiErrorMessage(e, 'Could not prepare download.'), { id: tid });
        }
    };

    const openAssign = (row) => {
        setAssignRow(row);
        setAssignEmp(row.rso_emp_code ? String(row.rso_emp_code) : '');
        setAssignAll(false);
        if (!rsoByBranch[row.branch_id]) {
            googleReviewsApi.rsoOptions({ branchId: row.branch_id })
                .then((list) => setRsoByBranch((m) => ({ ...m, [row.branch_id]: list })))
                .catch((e) => toast.error(getApiErrorMessage(e, 'Could not load RSO list.')));
        }
    };

    const branchCodeById = useMemo(
        () => Object.fromEntries((overview?.byShowroom || []).map((s) => [s.branch_id, s.showroom_code])),
        [overview],
    );
    const showAllRsos = assignAll && isAdmin;
    const rsoDrawerOptions = useMemo(() => {
        if (!assignRow) return [];
        const list = showAllRsos ? (allRsos || []) : (rsoByBranch[assignRow.branch_id] || []);
        const opts = list.map((r) => ({
            value: String(r.emp_code),
            label: showAllRsos
                ? `${r.emp_code} — ${r.rso_name}${branchCodeById[r.branch_id] ? ` (${branchCodeById[r.branch_id]})` : ''}`
                : `${r.emp_code} — ${r.rso_name}`,
        }));
        return isAdmin ? [{ value: '', label: '— Unassign —' }, ...opts] : opts;
    }, [assignRow, rsoByBranch, isAdmin, showAllRsos, allRsos, branchCodeById]);

    const saveAssign = async () => {
        if (!assignRow) return;
        setSavingAssign(true);
        try {
            const r = await googleReviewsApi.assignRso(assignRow.id, assignEmp);
            toast.success(r.rso_emp_code ? `Mapped to ${r.rso_name}.` : 'RSO cleared.');
            setAssignRow(null);
            queryClient.invalidateQueries({ queryKey: ['crm', 'google-reviews'] });
            queryClient.invalidateQueries({ queryKey: ['crm', 'google-reviews-overview'] });
            queryClient.invalidateQueries({ queryKey: ['crm', 'google-reviews-unassigned'] });
        } catch (e) {
            toast.error(getApiErrorMessage(e, 'Could not update RSO.'));
        } finally {
            setSavingAssign(false);
        }
    };

    return (
        <div className="page crx cref-page">

            <CrmToolbar
                from={from} to={to} onFrom={setFrom} onTo={setTo}
                onRefresh={load} busy={busy}
                ariaLabel="Review date window"
                end={
                    <AppButton
                        variant="secondary" size="sm"
                        onClick={exportCsv} disabled={!rows.length}
                        icon={<IconDownload size={13} />}
                    >
                        Export CSV
                    </AppButton>
                }
            />

            {data && (
            <>
                {/* ── KPI row ── */}
                <div className="sov-kpis">
                    <CrmKpiCard
                        accent="indigo" icon={<IconStar size={16} />}
                        label="Total Reviews" value={fmtN(totals?.total)}
                        sub={`${fmtN(totals?.replied)} replied`}
                    />
                    <CrmKpiCard
                        accent="amber" icon={<IconAward size={16} />}
                        label="Average Rating"
                        value={totals?.avg_rating != null ? `${totals.avg_rating}` : '—'}
                        sub="out of 5"
                    />
                    <CrmKpiCard
                        accent="emerald" icon={<IconStar size={16} />}
                        label="5-Star Reviews" value={fmtN(totals?.five_star)}
                        sub={`${fiveShare}% of total`}
                    />
                    <CrmKpiCard
                        accent="violet" icon={<IconUsers size={16} />}
                        label="Mapped to RSO" value={fmtN(totals?.assigned)}
                        sub={`${safePct(totals?.assigned, totals?.total)}% tagged · ${replyRate}% replied`}
                    />
                </div>

                {/* ── RSO performance — searchable + paginated (200+ RSOs) ── */}
                <CrmBreakdown
                    id="gr-rso"
                    title="RSO Performance"
                    sub={`${fmtN(totals?.assigned)} of ${fmtN(totals?.total)} reviews mapped · ${overview?.byRso?.length || 0} RSOs`}
                    defaultOpen
                    rows={rsoBars}
                    searchable
                    searchPlaceholder="Search RSO…"
                    emptyText="No reviews mapped to an RSO yet — use the ✎ in the RSO column below."
                    loading={overviewQ.isFetching}
                    error={overviewQ.error}
                    onRetry={overviewQ.refetch}
                />

                {/* ── Rating distribution ── */}
                <Section
                    id="gr-ratings"
                    title="Rating Distribution"
                    sub={`${fmtN(totals?.total)} reviews · avg ${totals?.avg_rating ?? '—'}★`}
                    defaultOpen={false}
                >
                    {Number(totals?.total) > 0
                        ? <CrmBars rows={ratingBars} />
                        : <CrmEmptyState>No reviews in this window.</CrmEmptyState>}
                </Section>

                {/* ── Showroom breakdown — searchable + paginated (5→200 showrooms) ── */}
                <CrmBreakdown
                    id="gr-showrooms"
                    title="Showroom-wise"
                    sub={`${overview?.byShowroom?.length || 0} showrooms`}
                    rows={showroomBars}
                    searchable
                    searchPlaceholder="Search showroom…"
                    emptyText="No reviews in this window."
                />

                {/* ── Pending RSO mapping (AI-named, not assigned) — manager+ ── */}
                {canManage && (
                    <>
                        <Section
                            id="gr-unassigned-showrooms"
                            title="Pending RSO mapping — showroom-wise"
                            sub={pendingShowrooms.qx
                                ? `${pendingShowrooms.filteredTotal} of ${pendingShowrooms.total} matching “${pendingShowrooms.q}”`
                                : unassignedData
                                    ? `${fmtN(unassignedData.total)} AI-named reviews · ${pendingShowrooms.total} showrooms`
                                    : 'Loading…'}
                            defaultOpen
                            right={pendingShowrooms.total > 0 ? (
                                <AppSearchBar
                                    value={pendingShowrooms.q}
                                    onChange={pendingShowrooms.setQ}
                                    placeholder="Search showroom…"
                                    ariaLabel="Search pending mapping showrooms"
                                />
                            ) : undefined}
                            footer={(
                                <AppPagination
                                    page={pendingShowrooms.page}
                                    pageCount={pendingShowrooms.filteredTotal ? pendingShowrooms.pages : 0}
                                    totalRecords={pendingShowrooms.filteredTotal}
                                    onChange={pendingShowrooms.setPage}
                                    loading={unassignedQ.isFetching}
                                    ariaControls="gr-unassigned-showroom-rows"
                                    ariaLabel="Pending RSO mapping showrooms pagination"
                                />
                            )}
                        >
                            <div id="gr-unassigned-showroom-rows">
                                {unassignedQ.error ? (
                                    <CrmErrorBanner message={unassignedQ.error} onRetry={unassignedQ.refetch} />
                                ) : unassignedQ.loading ? (
                                    <BrandLoader label="Loading pending mapping showrooms…" className="sov-pageloader" />
                                ) : pendingShowrooms.filteredTotal ? (
                                    <div className="gr-uchips">
                                        {pendingShowrooms.pageRows.map((s) => (
                                            <AppButton
                                                key={s.branch_id}
                                                variant="ghost"
                                                size="sm"
                                                className="gr-uchip"
                                                onClick={() => { setBranchId(String(s.branch_id)); setQ(''); setOnlyUnassigned(true); }}
                                                title={`${s.cnt} unassigned in ${s.showroom_code}`}
                                            >
                                                {s.showroom_code} <strong>{s.cnt}</strong>
                                            </AppButton>
                                        ))}
                                    </div>
                                ) : (
                                    <CrmEmptyState>{pendingShowrooms.qx ? `No showroom matches “${pendingShowrooms.q}”.` : 'No pending RSO mappings by showroom.'}</CrmEmptyState>
                                )}
                            </div>
                        </Section>

                        <Section
                            id="gr-unassigned-ai"
                            title="Pending RSO mapping — AI-guessed RSO"
                            sub={pendingAiNames.qx
                                ? `${pendingAiNames.filteredTotal} of ${pendingAiNames.total} matching “${pendingAiNames.q}”`
                                : unassignedData
                                    ? `${fmtN(unassignedData.total)} AI-named reviews · ${pendingAiNames.total} RSO/showroom groups`
                                    : 'Loading…'}
                            defaultOpen
                            right={pendingAiNames.total > 0 ? (
                                <AppSearchBar
                                    value={pendingAiNames.q}
                                    onChange={pendingAiNames.setQ}
                                    placeholder="Search AI guess or showroom…"
                                    ariaLabel="Search AI-guessed RSO mappings"
                                />
                            ) : undefined}
                            footer={(
                                <AppPagination
                                    page={pendingAiNames.page}
                                    pageCount={pendingAiNames.filteredTotal ? pendingAiNames.pages : 0}
                                    totalRecords={pendingAiNames.filteredTotal}
                                    onChange={pendingAiNames.setPage}
                                    loading={unassignedQ.isFetching}
                                    ariaControls="gr-unassigned-ai-rows"
                                    ariaLabel="AI-guessed RSO mapping pagination"
                                />
                            )}
                        >
                            <div id="gr-unassigned-ai-rows">
                                {unassignedQ.error ? (
                                    <CrmErrorBanner message={unassignedQ.error} onRetry={unassignedQ.refetch} />
                                ) : unassignedQ.loading ? (
                                    <BrandLoader label="Loading AI-guessed RSO mappings…" className="sov-pageloader" />
                                ) : pendingAiNames.filteredTotal ? (
                                    <div className="gr-uchips">
                                        {pendingAiNames.pageRows.map((r) => (
                                            <AppButton
                                                key={`${r.branch_id}-${r.ai_rso_name}`}
                                                variant="ghost"
                                                size="sm"
                                                className="gr-uchip"
                                                onClick={() => { setBranchId(String(r.branch_id)); setQ(r.ai_rso_name); setOnlyUnassigned(true); }}
                                                title={`${r.cnt} review(s) AI-named “${r.ai_rso_name}” at ${r.showroom_code}`}
                                            >
                                                {r.ai_rso_name} <span className="sov-code sov-code--soft">{r.showroom_code}</span> <strong>{r.cnt}</strong>
                                            </AppButton>
                                        ))}
                                    </div>
                                ) : (
                                    <CrmEmptyState>{pendingAiNames.qx ? `No AI guess matches “${pendingAiNames.q}”.` : 'No AI-guessed RSO mappings are pending.'}</CrmEmptyState>
                                )}
                                <p className="gr-uhint">Click a person to filter the list below to them (unassigned only); use ✎ to assign. Once assigned, the review leaves this list.</p>
                            </div>
                        </Section>
                    </>
                )}
            </>
            )}

                {/* ── Full register ── */}
                <Section
                    id="gr-list"
                    title="All Reviews"
                    sub={`${fmtN(total)} reviews${onlyUnassigned ? ' · unassigned only' : ''}${qDebounced ? ` · matching “${qDebounced}”` : ''}`}
                    right={
                        <div className="crx-tools">
                            <AppSearchBar
                                value={q} onChange={setQ}
                                placeholder="Search customer, comment, reply or RSO…"
                                ariaLabel="Search reviews"
                            />
                            {canManage && (
                                <AppButton variant={onlyUnassigned ? 'primary' : 'ghost'} size="sm"
                                    onClick={() => setOnlyUnassigned((v) => !v)}>
                                    {onlyUnassigned ? 'Unassigned ✓' : 'Unassigned'}
                                </AppButton>
                            )}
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
                            <AppDropdown
                                className="crx-rating-field" value={rating}
                                onChange={(nextValue) => setRating(nextValue)}
                                options={[
                                    { value: '', label: 'All ratings' },
                                    ...[5, 4, 3, 2, 1].map((n) => ({ value: String(n), label: `${n} ★ only` })),
                                ]}
                                searchable={false}
                                allowClear={false}
                                aria-label="Filter by rating"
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
                            ariaControls="gr-list-rows"
                            ariaLabel="Google reviews pagination"
                        />
                    )}
                >
                    <div id="gr-list-rows">
                    {err && <CrmErrorBanner message={err} onRetry={load} />}

                    {!data ? (
                        !err && <BrandLoader label="Loading reviews…" className="sov-pageloader" />
                    ) : (
                    <div className={`sov-table sov-table--reviews ${busy ? 'is-busy' : ''}`} role="table" aria-label="Google reviews">
                        <div className="sov-tr sov-tr--head" role="row">
                            <span role="columnheader" className="hide-sm">Date</span>
                            <span role="columnheader" className="hide-sm">Showroom</span>
                            <span role="columnheader">Customer</span>
                            <span role="columnheader">Rating</span>
                            <span role="columnheader">Comment</span>
                            <span role="columnheader" className="hide-md">Reply</span>
                            <span role="columnheader">RSO</span>
                        </div>

                        {rows.map((row) => (
                            <div className="sov-tr" role="row" key={row.id}>
                                <span className="crx-plain hide-sm" role="cell">{formatDate(row.review_ts)}</span>
                                <span className="hide-sm" role="cell">
                                    <span className="sov-code">{row.showroom_code || '—'}</span>
                                </span>
                                <span role="cell">
                                    <span className="sov-entity__name" title={row.customer_name || ''}>
                                        {row.customer_name || 'Anonymous'}
                                    </span>
                                </span>
                                <span role="cell"><GrRating value={row.rating} raw={row.rating_raw} /></span>
                                <span role="cell">
                                    {row.comment
                                        ? <span className="gr-clip" title={row.comment}>{row.comment}</span>
                                        : <span className="gr-clip gr-clip--empty">No comment</span>}
                                </span>
                                <span className="hide-md" role="cell">
                                    {row.reply
                                        ? <span className="gr-clip gr-clip--reply" title={row.reply}>{row.reply}</span>
                                        : <span className="gr-clip gr-clip--empty">No reply yet</span>}
                                </span>
                                <span role="cell" className="gr-rso">
                                    {row.rso_emp_code ? (
                                        <RsoCell name={row.assigned_rso_name || row.ai_rso_name} empCode={row.rso_emp_code} />
                                    ) : (
                                        <span className="gr-rso__hint" title={row.ai_rso_name ? `AI guess: ${row.ai_rso_name}` : 'No RSO detected'}>
                                            {row.ai_rso_name ? `AI: ${row.ai_rso_name}` : '—'}
                                        </span>
                                    )}
                                    {/* Only offer mapping when there's an RSO to work with — an
                                       AI guess to confirm, or an existing assignment to change.
                                       Reviews with no RSO detected just show "—". */}
                                    {(row.rso_emp_code || row.ai_rso_name) && (
                                        canEdit(row) ? (
                                            <AppButton variant="ghost" size="sm"
                                                type="button" className="gr-rso__btn"
                                                onClick={() => openAssign(row)}
                                                title={row.rso_emp_code ? 'Change RSO' : 'Assign RSO'}
                                                aria-label={row.rso_emp_code ? 'Change RSO' : 'Assign RSO'}
                                            >
                                                <IconEdit size={13} />
                                            </AppButton>
                                        ) : row.rso_manager_locked ? (
                                            <span className="gr-rso__lock" title="Already updated once — ask an admin">
                                                <IconLock size={12} />
                                            </span>
                                        ) : null
                                    )}
                                </span>
                            </div>
                        ))}

                        {!rows.length && <CrmEmptyState>No reviews in this window.</CrmEmptyState>}
                    </div>
                    )}
                    </div>
                </Section>

            {/* ── Assign-RSO drawer ── */}
            <FormDrawer
                open={!!assignRow}
                title="Assign RSO"
                sub="Map this Google review to a real employee."
                onClose={() => !savingAssign && setAssignRow(null)}
                width={460}
                footer={(
                    <div className="entity-form-foot">
                        {!isAdmin && (
                            <span className="entity-form-foot__hint" role="status">
                                You can set this once — an admin can change it later.
                            </span>
                        )}
                        <div className="entity-form-foot__actions">
                            <AppButton variant="ghost" size="md" onClick={() => setAssignRow(null)}
                                       disabled={savingAssign} icon={<IconX size={13} />}>
                                Cancel
                            </AppButton>
                            <AppButton variant="primary" size="md" onClick={saveAssign}
                                       loading={savingAssign} icon={<IconCheck size={13} />}>
                                {savingAssign ? 'Saving…' : 'Save'}
                            </AppButton>
                        </div>
                    </div>
                )}
            >
                {assignRow && (
                    <div className="drawer-form">
                        <div className="gr-assign-review">
                            <div className="gr-assign-review__top">
                                <span className="sov-code">{assignRow.showroom_code}</span>
                                <GrRating value={assignRow.rating} raw={assignRow.rating_raw} />
                                <span className="gr-assign-review__cust">{assignRow.customer_name || 'Anonymous'}</span>
                            </div>
                            {assignRow.comment && <p className="gr-assign-review__comment">{assignRow.comment}</p>}
                            {assignRow.ai_rso_name && (
                                <p className="gr-assign-review__ai">
                                    AI guessed: <strong>{assignRow.ai_rso_name}</strong>
                                </p>
                            )}
                        </div>
                        {isAdmin && (
                            <div className="gr-assign-scope" role="tablist" aria-label="RSO list scope">
                                <AppButton size="sm" variant={!assignAll ? 'primary' : 'ghost'} onClick={() => setAssignAll(false)}>This showroom</AppButton>
                                <AppButton size="sm" variant={assignAll ? 'primary' : 'ghost'} onClick={() => setAssignAll(true)}>All showrooms</AppButton>
                            </div>
                        )}
                        <AppDropdown
                            label={showAllRsos ? 'RSO (employee) — all showrooms' : 'RSO (employee)'}
                            value={assignEmp}
                            onChange={setAssignEmp}
                            options={rsoDrawerOptions}
                            placeholder={(showAllRsos ? allRsos : rsoByBranch[assignRow.branch_id]) ? 'Select RSO…' : 'Loading RSOs…'}
                        />
                    </div>
                )}
            </FormDrawer>
        </div>
    );
}
