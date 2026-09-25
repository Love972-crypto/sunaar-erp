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
 * server-side. The showroom filter lists the viewer's ACTIVE ROSTER from
 * /google-reviews/showroom-options (core.v_active_branches, is_active = TRUE;
 * W5-07, AGENTS rule 26), so a showroom with no review in the window is still
 * selectable. Until that route is registered on a server (it answers 404),
 * the filter falls back to the overview's showrooms, as before.
 *
 * Change history (W9-01, SEC-09): changing or clearing an EXISTING RSO
 * mapping needs a reason (3-500 characters). The server refuses it without
 * one (422) and records the mapping before and after with the reason.
 *
 * States (AGENTS rules 8, 12, 28; owner decision OQ-18):
 *   • KPI row, RSO performance, rating distribution and showroom breakdown
 *     render from the overview query ONLY — skeleton, "No data" for unknown
 *     figures and zero denominators (never '0%'). When that one request fails
 *     (owner answer U093) the page shows ONE error with ONE "Try again" above
 *     the sections, and each of them reads "Unavailable" instead of repeating it.
 *   • The register renders through AppDataTable (cards on phones, Details
 *     panel with the full comment, reply and AI guess).
 *   • Load failures are inline only — no duplicate toasts.
 * Styles: crm-pages.css.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { googleReviewsApi } from '../../api/googleReviews.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { toReportCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';
import { Drawer, Surface, PageHeader, Tools, Section } from '../../anvatrix/Chrome.jsx';
import { Button, IconButton } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows, Stat } from '../../anvatrix/Data.jsx';
import { DateField, FieldGrid, SearchField, SelectField, TextField} from '../../anvatrix/Fields.jsx';
import { MISSING } from '../../anvatrix/format.js';
import { useClientPager } from '../../components/shared/useClientPager.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import {
  IconDownload, IconStar, IconAward, IconUsers,
  IconEdit, IconLock, IconCheck, IconX } from
'../../components/ui/Icons.jsx';
import {
  CrmToolbar, CrmErrorBanner, CrmBars, CrmBreakdown, RsoCell,
  TONES, firstOfMonthYMD, todayYMD, fmtN, fmtMaybe, pctMaybe, formatDate, safePct, isKnownNumber } from
'./components/CrmShared.jsx';

const RATING_OPTIONS = [
{ value: '', label: 'All ratings' },
{ value: '5', label: '5 stars' },
{ value: '4', label: '4 stars' },
{ value: '3', label: '3 stars' },
{ value: '2', label: '2 stars' },
{ value: '1', label: '1 star' }];


/* Rating tones are semantic tokens; the score is always printed beside the
   star, so tone is never the only signal. */
const RATING_TONES = { 5: TONES.emerald, 4: TONES.sky, 3: TONES.amber, 2: TONES.rose, 1: TONES.rose };

const ASSIGN_SCOPES = [
{ all: false, label: 'This showroom' },
{ all: true, label: 'All showrooms' }];


const dateText = (value) => value ? formatDate(String(value).slice(0, 10)) : '—';

/* The overview sections when its one request failed (U093): the page shows
   one error with "Try again" above them, so each section only says this. */
const OVERVIEW_UNAVAILABLE = 'Unavailable';
const UNAVAILABLE_TEXT = 'Unavailable because the review totals did not load. Use Try again above.';

/* Reassigning (changing or clearing an existing mapping) needs a reason; the
   server enforces the same bounds (422 REASON_REQUIRED / REASON_TOO_LONG). */
const REASON_MIN = 3;
const REASON_MAX = 500;
const REASON_CODES = new Set(['REASON_REQUIRED', 'REASON_TOO_LONG', 'REASON_INVALID']);

/* Roster showrooms for the filter. `showrooms: null` means the server has no
   showroom-options route yet (404) or answered without a list: the page then
   uses the overview's showrooms, exactly as it did before. */
const fetchShowroomOptions = () => googleReviewsApi.showroomOptions().
then((data) => ({ showrooms: Array.isArray(data?.showrooms) ? data.showrooms : null })).
catch((error) => {
  if (error?.response?.status === 404) return { showrooms: null };
  throw error;
});

/* Compact star + score. Token color only for 5→success, 3→warning, 1–2→danger.
   4 (brand) and unknown stay default meta. */
const GrRating = ({ value, raw }) => {
  const known = isKnownNumber(value);
  const n = known ? Math.round(Number(value)) : 0;
  const color = n >= 5 ? 'var(--success)' : n === 3 ? 'var(--warning)' : n === 1 || n === 2 ? 'var(--danger)' : undefined;
  return (
    <span className="ax-list-meta" style={color ? { color } : undefined} title={raw || (known ? `${value} / 5` : 'No rating')}>
            <IconStar size={13} aria-hidden />
            {known ? value : MISSING.noData}
            <span className="sr-only">{known ? ' out of 5' : ' no rating'}</span>
        </span>);

};

export default function GoogleReviews() {
    const { user } = useAuth();
  const isAdmin = ['super_admin', 'admin'].includes(user?.role);
  /* Plain 'user' (RSO) is VIEW-ONLY — they see their own reviews but cannot
     assign/edit. Managers can map until the review is locked once; admins
     always (server is the source of truth — this just gates the UI). */
  const canManage = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager'].includes(user?.role);
  const canEdit = (row) => canManage && (isAdmin || !row.rso_manager_locked);

  const [searchParams, setSearchParams] = useSearchParams();
  const [from, setFrom] = useState(searchParams.get('from') || firstOfMonthYMD());
  const [to, setTo] = useState(searchParams.get('to') || todayYMD());
  const [q, setQ] = useState(searchParams.get('q') || '');
  const [qDebounced, setQDebounced] = useState(q.trim());
  const [rating, setRating] = useState(searchParams.get('rating') || '');
  const [branchId, setBranchId] = useState(searchParams.get('branchId') || '');
  const [page, setPage] = useState(() => Math.max(1, Math.trunc(Number(searchParams.get('page')) || 1)));
  const [onlyUnassigned, setOnlyUnassigned] = useState(() => searchParams.get('unassigned') === '1');
  /* Only managers can see the unassigned backlog; an RSO opening a shared
     link with ?unassigned=1 gets the normal register. */
  const unassignedActive = canManage && onlyUnassigned;

  /* Assign-RSO drawer state. */
  const [assignRow, setAssignRow] = useState(null);
  const [rsoByBranch, setRsoByBranch] = useState({}); // branch_id -> [{emp_code, rso_name}]
  const [rsoLoad, setRsoLoad] = useState({}); // branch_id -> { loading, error }
  const [assignEmp, setAssignEmp] = useState('');
  const [savingAssign, setSavingAssign] = useState(false);
  const [assignAll, setAssignAll] = useState(false); // admin: dropdown shows ALL showrooms' RSOs (RSOs transfer)
  const [confirmAssignOpen, setConfirmAssignOpen] = useState(false);
  const [assignReason, setAssignReason] = useState('');
  const [assignReasonError, setAssignReasonError] = useState('');
  /* CLEANUP-R2-G8-FU2 (STATE_PATTERNS, API error): a save that fails for any
     reason other than a refused reason keeps the drawer open and states why
     in a focused inline role="alert" block next to the Save button. No error
     toast — toasts here are for success only. */
  const [assignFailure, setAssignFailure] = useState('');
  const assignFailureRef = useRef(null);
  const scopeRefs = useRef([]);

  useEffect(() => {
    const id = setTimeout(() => setQDebounced(q.trim()), 300);
    return () => clearTimeout(id);
  }, [q]);

  useEffect(() => {setPage(1);}, [from, to, qDebounced, rating, branchId, unassignedActive]);

  useEffect(() => {
    const sp = new URLSearchParams(searchParams);
    sp.set('from', from);
    sp.set('to', to);
    if (qDebounced) sp.set('q', qDebounced);else sp.delete('q');
    if (rating) sp.set('rating', rating);else sp.delete('rating');
    if (branchId) sp.set('branchId', branchId);else sp.delete('branchId');
    if (unassignedActive) sp.set('unassigned', '1');else sp.delete('unassigned');
    sp.set('page', String(page));
    setSearchParams(sp, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, to, qDebounced, rating, branchId, unassignedActive, page]);

  /* Overview reloads only when the date window changes (not on paging). */
  const overviewQ = useApiQuery(
    ['crm', 'google-reviews-overview', { from, to }],
    () => googleReviewsApi.overview({ from, to })
  );
  const overview = overviewQ.data;
  const totals = overview?.totals ?? null;
  /* One failed overview request (owner answer U093, 19-Sep-2026): ONE
     page-level error with ONE "Try again" above the sections, and the
     totals, RSO performance, rating distribution and showroom breakdown each
     read "Unavailable" instead of repeating the error. */
  const overviewFailed = Boolean(overviewQ.error);

  /* Paged register — every filter that changes the response is in the key so
     each variant caches independently; the current page stays visible while
     the next loads (placeholderData). */
  const listQ = useApiQuery(
    ['crm', 'google-reviews', { from, to, page, perPage: PAGINATION_PAGE_SIZE, q: qDebounced, rating, branchId, unassigned: unassignedActive }],
    () => googleReviewsApi.list({ from, to, page, perPage: PAGINATION_PAGE_SIZE, q: qDebounced, rating, branchId, unassigned: unassignedActive }),
    { placeholderData: (prev) => prev }
  );
  const data = listQ.data;
  const busy = listQ.isFetching;
  const err = listQ.error;

  /* Pending RSO mapping (AI-named, not assigned) — manager+ only. */
  const unassignedQ = useApiQuery(
    ['crm', 'google-reviews-unassigned', { from, to }],
    () => googleReviewsApi.unassigned({ from, to }),
    { enabled: canManage }
  );
  const unassignedData = unassignedQ.data;
  const pendingShowrooms = useClientPager(unassignedData?.byShowroom || [], {
    searchKeys: ['showroom_code']
  });
  const pendingAiNames = useClientPager(unassignedData?.byAiName || [], {
    searchKeys: ['ai_rso_name', 'showroom_code']
  });

  /* Admin "All showrooms" RSO list (RSOs transfer between showrooms) —
     fetched lazily, only once the admin switches the drawer to "All". */
  const allRsosQ = useApiQuery(
    ['crm', 'google-reviews-rso-options', { all: true }],
    () => googleReviewsApi.rsoOptions({}),
    { enabled: assignAll && isAdmin }
  );
  const allRsos = allRsosQ.data;

  const refreshAll = () => {
    listQ.refetch();
    overviewQ.refetch();
    showroomOptionsQ.refetch();
    if (canManage) unassignedQ.refetch();
  };

  const rows = data?.rows || [];
  const total = data && isKnownNumber(data.total) ? Number(data.total) : 0;
  const totalPages = total > 0 ? Math.max(1, Math.ceil(total / PAGINATION_PAGE_SIZE)) : 0;

  /* Filters and RSO mapping can shrink the result set. Ignore placeholder
     data while fetching, then redirect a stale URL page to the last valid page. */
  useEffect(() => {
    if (!data || listQ.isFetching) return;
    const responsePage = Math.max(1, Math.trunc(Number(data.page) || page));
    const nextPage = Math.min(responsePage, totalPages || 1);
    if (page !== nextPage) setPage(nextPage);
  }, [data, listQ.isFetching, page, totalPages]);

  /* Rating bars exist only when the overview carried a distribution with at
     least one rated review. A rating absent from a delivered distribution
     genuinely has zero reviews (the server groups every rated review). */
  const ratingBars = useMemo(() => {
    if (!Array.isArray(overview?.ratingDist)) return null;
    const map = {};
    overview.ratingDist.forEach((d) => {
      if (isKnownNumber(d.cnt)) map[Number(d.rating)] = Number(d.cnt);
    });
    const order = [5, 4, 3, 2, 1];
    const sum = order.reduce((a, r) => a + (map[r] ?? 0), 0);
    if (sum === 0) return null;
    return order.map((r) => {
      const count = map[r] ?? 0;
      return {
        key: r, label: `${r} ★`, value: fmtN(count),
        pct: safePct(count, sum), tone: RATING_TONES[r],
        title: `${r} star: ${fmtN(count)} reviews`
      };
    });
  }, [overview]);

  /* % = share of TOTAL (so the bars sum to ~100% and read as a real
     distribution), not % of the biggest showroom. */
  const showroomBars = useMemo(() => {
    const list = Array.isArray(overview?.byShowroom) ? overview.byShowroom : [];
    const sum = list.reduce((a, s) => isKnownNumber(s.reviews_count) ? a + Number(s.reviews_count) : a, 0);
    return list.map((s) => {
      const share = isKnownNumber(s.reviews_count) && sum > 0 ? safePct(s.reviews_count, sum) : null;
      return {
        key: s.branch_id, label: s.showroom_code, value: fmtMaybe(s.reviews_count),
        pct: share, tone: TONES.indigo,
        meta: isKnownNumber(s.avg_rating) ? `${s.avg_rating}★` : MISSING.noData,
        title: `${s.showroom_name || s.showroom_code}: ${fmtMaybe(s.reviews_count)} reviews · ${share == null ? MISSING.noData : `${share}%`} of total · avg ${isKnownNumber(s.avg_rating) ? `${s.avg_rating}★` : MISSING.noData} · ${fmtMaybe(s.replied)} replied`
      };
    });
  }, [overview]);

  const rsoBars = useMemo(() => {
    const list = Array.isArray(overview?.byRso) ? overview.byRso : [];
    const sum = list.reduce((a, r) => isKnownNumber(r.reviews_count) ? a + Number(r.reviews_count) : a, 0);
    return list.map((r) => {
      const share = isKnownNumber(r.reviews_count) && sum > 0 ? safePct(r.reviews_count, sum) : null;
      return {
        key: r.rso_emp_code, label: r.rso_name || `#${r.rso_emp_code}`, value: fmtMaybe(r.reviews_count),
        pct: share, tone: TONES.violet,
        meta: isKnownNumber(r.avg_rating) ? `${r.avg_rating}★` : MISSING.noData,
        title: `${r.rso_name || 'RSO'} (${r.rso_emp_code}): ${fmtMaybe(r.reviews_count)} reviews · ${share == null ? MISSING.noData : `${share}%`} of mapped · avg ${isKnownNumber(r.avg_rating) ? `${r.avg_rating}★` : MISSING.noData} · ${fmtMaybe(r.five_star)} five-star`
      };
    });
  }, [overview]);

  /* Showroom filter options — the viewer's active roster (every showroom in
     scope, with or without reviews in this window). Falls back to the
     overview's showrooms only while the server has no roster route. */
  const showroomOptionsQ = useApiQuery(
    ['crm', 'google-reviews-showroom-options', {}],
    fetchShowroomOptions,
    { retry: 0 }
  );
  const rosterShowrooms = Array.isArray(showroomOptionsQ.data?.showrooms) ? showroomOptionsQ.data.showrooms : null;
  const rosterUnavailable = Boolean(showroomOptionsQ.data) && rosterShowrooms === null;
  const shopSource = rosterUnavailable ?
  { loading: overviewQ.loading, error: overviewQ.error } :
  { loading: showroomOptionsQ.loading, error: showroomOptionsQ.error };
  const filterShowrooms = useMemo(
    () => (rosterShowrooms ?? (rosterUnavailable && Array.isArray(overview?.byShowroom) ? overview.byShowroom : [])).
    map((s) => ({ id: String(s.branch_id), code: s.showroom_code })),
    [rosterShowrooms, rosterUnavailable, overview]
  );
  const shopFilterOptions = useMemo(
    () => [{ value: '', label: 'All showrooms' },
    ...filterShowrooms.map((s) => ({ value: s.id, label: s.code }))],
    [filterShowrooms]
  );
  const branchLabel = filterShowrooms.find((s) => s.id === branchId)?.code || (branchId ? `#${branchId}` : '');
  const showShopFilter = shopSource.loading || Boolean(shopSource.error) || filterShowrooms.length > 1 || Boolean(branchId);
  const ratingLabel = RATING_OPTIONS.find((o) => o.value === rating)?.label || rating;

  const activeFilters = [
  q.trim() ? { key: 'q', label: `Search: ${q.trim()}`, onRemove: () => setQ('') } : null,
  branchId ? { key: 'branch', label: `Showroom: ${branchLabel}`, onRemove: () => setBranchId('') } : null,
  rating ? { key: 'rating', label: `Rating: ${ratingLabel}`, onRemove: () => setRating('') } : null,
  unassignedActive ? { key: 'unassigned', label: 'Unassigned only', onRemove: () => setOnlyUnassigned(false) } : null].
  filter(Boolean);
  const resetFilters = () => {
    setQ('');
    setBranchId('');
    setRating('');
    setOnlyUnassigned(false);
  };

  /* Export every fixed-size response page with EXACTLY the on-screen
     filters (including "Unassigned only") so backend enforcement can never
     truncate the CSV and the file always matches the register. One export
     sequence at a time. */
  const [exporting, setExporting] = useState(false);
  const exportingRef = useRef(false);
  const exportCsv = async () => {
    if (exportingRef.current || !data || !total) return;
    exportingRef.current = true;
    setExporting(true);
    const tid = toast.loading(`Preparing ${fmtN(total)} rows…`);
    const filters = { from, to, q: qDebounced, rating, branchId, unassigned: unassignedActive };
    try {
      const all = await fetchAllPages(
        async (args) => {
          const response = await googleReviewsApi.list({ ...filters, ...args });
          return {
            ...response,
            pages: response.pages ??
            Math.max(1, Math.ceil((response.total || 0) / PAGINATION_PAGE_SIZE))
          };
        },
        {},
        { perPage: PAGINATION_PAGE_SIZE }
      );
      const allRows = all.rows;
      const cols = [
      { key: 'review_ts', label: 'Date', format: formatDate },
      { key: 'showroom_code', label: 'Showroom', text: true },
      { key: 'customer_name', label: 'Customer' },
      { key: 'rating', label: 'Rating' },
      { key: 'comment', label: 'Comment' },
      { key: 'reply', label: 'Reply' },
      { key: 'rso_emp_code', label: 'RSO Emp Code', text: true },
      { key: 'assigned_rso_name', label: 'RSO Name' },
      { key: 'ai_rso_name', label: 'AI Guess' }];

      const meta = {
        report: unassignedActive ? 'Google reviews — unassigned backlog' : 'Google reviews register',
        scope: 'Reviews within your access',
        filters: [
        ['Period', unassignedActive ? 'All time (the unassigned backlog ignores dates)' : `${from} to ${to}`],
        ['Showroom', branchId ? branchLabel : 'All showrooms'],
        ['Rating', rating ? ratingLabel : 'All ratings'],
        ['Unassigned only', unassignedActive ? 'Yes' : 'No'],
        ['Search', qDebounced || 'None']],

        dateBasis: unassignedActive ?
        'Every review still waiting for an RSO, whatever its date' :
        'Review date in the chosen India calendar window, end day inclusive',
        coverage: 'Reviews received from the Google Business review feed'
      };
      const name = unassignedActive ?
      `google-reviews-unassigned-${todayYMD()}.csv` :
      `google-reviews-${from}-to-${to}.csv`;
      downloadCsv(name, toReportCsv(meta, allRows, cols));
      toast.success(`${allRows.length} rows downloaded.`, { id: tid });
    } catch (e) {
      toast.error(getApiErrorMessage(e, 'Could not prepare download.'), { id: tid });
    } finally {
      exportingRef.current = false;
      setExporting(false);
    }
  };

  /* ── Assign-RSO drawer ─────────────────────────────────────────── */

  const loadBranchRsos = (branchKey) => {
    setRsoLoad((m) => ({ ...m, [branchKey]: { loading: true, error: '' } }));
    googleReviewsApi.rsoOptions({ branchId: branchKey }).
    then((list) => {
      setRsoByBranch((m) => ({ ...m, [branchKey]: Array.isArray(list) ? list : [] }));
      setRsoLoad((m) => ({ ...m, [branchKey]: { loading: false, error: '' } }));
    }).
    catch((e) => {
      setRsoLoad((m) => ({
        ...m,
        [branchKey]: { loading: false, error: getApiErrorMessage(e, 'Could not load the RSO list.') }
      }));
    });
  };

  const openAssign = (row) => {
    setAssignRow(row);
    setAssignEmp(row.rso_emp_code != null ? String(row.rso_emp_code) : '');
    setAssignAll(false);
    setConfirmAssignOpen(false);
    setAssignReason('');
    setAssignReasonError('');
    setAssignFailure('');
    if (!rsoByBranch[row.branch_id] && !rsoLoad[row.branch_id]?.loading) loadBranchRsos(row.branch_id);
  };
  const closeAssign = () => {
    setAssignRow(null);
    setConfirmAssignOpen(false);
    setAssignReason('');
    setAssignReasonError('');
    setAssignFailure('');
  };
  const changeAssignReason = (value) => {
    setAssignReason(value);
    if (assignReasonError) setAssignReasonError('');
    if (assignFailure) setAssignFailure('');
  };
  /* The block is focused once, when it appears, so a screen reader and a
     keyboard user both land on the reason rather than on the Save button. */
  useEffect(() => {if (assignFailure) assignFailureRef.current?.focus();}, [assignFailure]);

  const branchCodeById = useMemo(
    () => Object.fromEntries([
    ...(Array.isArray(overview?.byShowroom) ? overview.byShowroom : []),
    ...(rosterShowrooms || [])].
    map((s) => [s.branch_id, s.showroom_code])),
    [overview, rosterShowrooms]
  );
  const showAllRsos = assignAll && isAdmin;
  const scopedList = assignRow ?
  showAllRsos ? allRsos : rsoByBranch[assignRow.branch_id] :
  null;
  const scopedLoading = assignRow ?
  showAllRsos ? allRsosQ.loading && !allRsosQ.error : Boolean(rsoLoad[assignRow.branch_id]?.loading) :
  false;
  const scopedError = assignRow ?
  showAllRsos ? allRsosQ.error : rsoLoad[assignRow.branch_id]?.error :
  '';
  const retryScopedRsos = () => {
    if (!assignRow) return;
    if (showAllRsos) allRsosQ.refetch();else
    loadBranchRsos(assignRow.branch_id);
  };

  const rsoDrawerOptions = useMemo(() => {
    if (!assignRow) return [];
    const list = Array.isArray(scopedList) ? scopedList : [];
    const opts = list.map((r) => ({
      value: String(r.emp_code),
      label: showAllRsos ?
      `${r.emp_code} — ${r.rso_name}${branchCodeById[r.branch_id] ? ` (${branchCodeById[r.branch_id]})` : ''}` :
      `${r.emp_code} — ${r.rso_name}`
    }));
    return isAdmin ? [{ value: '', label: '— Unassign —' }, ...opts] : opts;
  }, [assignRow, scopedList, isAdmin, showAllRsos, branchCodeById]);

  const currentEmp = assignRow?.rso_emp_code != null ? String(assignRow.rso_emp_code) : '';
  const assignUnchanged = assignEmp === currentEmp;
  /* Changing or clearing an existing mapping is a reassignment: it needs a
     reason, kept with the before/after mapping in the change history. */
  const reasonRequired = Boolean(assignRow) && assignRow.rso_emp_code != null;
  const reasonText = assignReason.trim();
  const reasonMissing = reasonRequired && reasonText.length < REASON_MIN;
  /* Save needs a real change; a non-admin must pick an employee (only admins
     may clear a mapping); a reassignment needs its reason. */
  const saveAssignDisabled = !assignRow || assignUnchanged || !isAdmin && !assignEmp || reasonMissing;
  const selectedRsoName = (Array.isArray(scopedList) ? scopedList : []).
  find((r) => String(r.emp_code) === assignEmp)?.rso_name || (assignEmp ? `RSO ${assignEmp}` : '');

  const saveAssign = async () => {
    if (!assignRow || savingAssign) return;
    setAssignFailure('');
    setSavingAssign(true);
    try {
      const r = await googleReviewsApi.assignRso(assignRow.id, assignEmp, reasonText || null);
      toast.success(r.rso_emp_code ? `Mapped to ${r.rso_name}.` : 'RSO cleared.');
      setConfirmAssignOpen(false);
      closeAssign();
      queryClient.invalidateQueries({ queryKey: ['crm', 'google-reviews'] });
      queryClient.invalidateQueries({ queryKey: ['crm', 'google-reviews-overview'] });
      queryClient.invalidateQueries({ queryKey: ['crm', 'google-reviews-unassigned'] });
    } catch (e) {
      setConfirmAssignOpen(false);
      /* A refused reason stays on its field, with the drawer open. */
      if (REASON_CODES.has(e?.response?.data?.code)) {
        setAssignReasonError(getApiErrorMessage(e, 'Give a reason for changing this RSO.'));
      } else {
        setAssignFailure(getApiErrorMessage(e, 'Could not update RSO. The mapping was not changed.'));
      }
    } finally {
      setSavingAssign(false);
    }
  };

  /* A manager's mapping is one-time (server lock), so it is confirmed first;
     admins can change it again and save directly. */
  const requestSaveAssign = () => {
    if (saveAssignDisabled || savingAssign) return;
    if (!isAdmin) {
      setConfirmAssignOpen(true);
      return;
    }
    saveAssign();
  };

  /* Scope radiogroup — roving tabindex, arrows / Home / End move selection. */
  const onScopeKeyDown = (event) => {
    const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const current = assignAll ? 1 : 0;
    const next = event.key === 'Home' ? 0 :
    event.key === 'End' ? ASSIGN_SCOPES.length - 1 :
    (current + 1) % ASSIGN_SCOPES.length;
    setAssignAll(ASSIGN_SCOPES[next].all);
    scopeRefs.current[next]?.focus();
  };

  /* ── Register cells ─────────────────────────────────────────────── */

  const commentCell = (row) => row.comment ?
  <span className="gr-clip">{row.comment}</span> :
  <span className="gr-clip gr-clip--empty">No comment</span>;

  const rsoCell = (row) =>
  <span className="gr-rso">
            {row.rso_emp_code ?
    <RsoCell name={row.assigned_rso_name || row.ai_rso_name} empCode={row.rso_emp_code} /> :

    <span className="gr-rso__hint">
                    {row.ai_rso_name ? `AI: ${row.ai_rso_name}` : '—'}
                </span>
    }
            {/* Only offer mapping when there's an RSO to work with — an
      AI guess to confirm, or an existing assignment to change.
      Reviews with no RSO detected just show "—". */}
            {(row.rso_emp_code || row.ai_rso_name) && (
    canEdit(row) ? <IconButton
      label={`${row.rso_emp_code ? 'Change' : 'Assign'} RSO for ${row.customer_name || 'Anonymous'} review`}
      title={row.rso_emp_code ? 'Change RSO' : 'Assign RSO'}
      icon="edit"
      size="sm"
      className="gr-rso__action"
      onClick={() => openAssign(row)} /> :




    row.rso_manager_locked ?
    <span className="gr-rso__lock" title="Already updated once — ask an admin">
                        <IconLock size={12} aria-hidden />
                        <span className="sr-only">Mapping locked — already updated once; ask an admin</span>
                    </span> :
    null)
    }
        </span>;


  const registerColumns = [
  { key: 'review_ts', label: 'Date', render: (r) => <span className="crx-date">{dateText(r.review_ts)}</span> },
  { key: 'showroom_code', label: 'Showroom', render: (r) => <span className="ax-list-meta">{r.showroom_code || '—'}</span> },
  { key: 'customer_name', label: 'Customer', render: (r) => <span className="ax-list-title">{r.customer_name || 'Anonymous'}</span> },
  { key: 'rating', label: 'Rating', render: (r) => <GrRating value={r.rating} raw={r.rating_raw} /> },
  { key: 'comment', label: 'Comment', render: commentCell },
  { key: 'rso', label: 'RSO', render: rsoCell }];


  const renderReviewDetail = (row) =>
  <dl className="gr-detail">
            <div className="gr-detail__wide">
                <dt>Comment</dt>
                <dd className={row.comment ? '' : 'gr-detail__empty'}>{row.comment || 'No comment'}</dd>
            </div>
            <div className="gr-detail__wide">
                <dt>Reply</dt>
                <dd className={row.reply ? '' : 'gr-detail__empty'}>{row.reply || 'No reply yet'}</dd>
            </div>
            <div>
                <dt>AI-guessed RSO</dt>
                <dd className={row.ai_rso_name ? '' : 'gr-detail__empty'}>{row.ai_rso_name || 'No RSO detected'}</dd>
            </div>
            <div>
                <dt>Mapped RSO</dt>
                <dd>{row.rso_emp_code ?
        <RsoCell name={row.assigned_rso_name || row.ai_rso_name} empCode={row.rso_emp_code} /> :
        <span className="gr-detail__empty">Not mapped yet</span>}</dd>
            </div>
            <div>
                <dt>Rating</dt>
                <dd><GrRating value={row.rating} raw={row.rating_raw} /></dd>
            </div>
        </dl>;


  const anyListFilter = Boolean(qDebounced || branchId || rating || unassignedActive);
  const registerEmpty = unassignedActive ?
  {
    title: 'No unassigned reviews',
    message: 'Every AI-named review in your scope is mapped to an RSO.'
  } :
  {
    title: 'No reviews in this window',
    message: anyListFilter ?
    'No review matches these filters. Clear them or widen the dates.' :
    'Reviews appear here as they arrive from Google.'
  };

  const renderAssignScope = () =>
  <div className="gr-assign-scope" role="radiogroup" aria-label="RSO list scope" onKeyDown={onScopeKeyDown}>
            {ASSIGN_SCOPES.map((scope, index) => {
      const checked = assignAll === scope.all;
      /* The ref is the radio itself, so the arrow keys can move focus to it. */
      return <Button key={scope.label} ref={(node) => {scopeRefs.current[index] = node;}}
        label={scope.label} size="sm" variant={checked ? 'primary' : 'secondary'} role="radio" aria-checked={checked} tabIndex={checked ? 0 : -1} onClick={() => setAssignAll(scope.all)} />;


    })}
        </div>;


  return (
    <Surface className="page crx cref-page">
            <PageHeader
              title="Google Reviews"
              subtitle="Google reviews — ratings, replies and RSO performance."
            />


            <CrmToolbar
        from={from} to={to} onFrom={setFrom} onTo={setTo}
        onRefresh={refreshAll} busy={busy || overviewQ.isFetching}
        ariaLabel="Review date window"
        end={<Button label={







        exporting ? 'Exporting…' : 'Export CSV'} variant="secondary" size="sm" onClick={exportCsv} disabled={!data || !total || exporting} aria-busy={exporting || undefined} />

        } />
      

            {/* ── The one overview error (U093): above the sections, one retry ── */}
            {overviewFailed &&
      <CrmErrorBanner
        className="gr-overview-error"
        title="Review totals could not load"
        message="Totals, ratings and the showroom and RSO breakdowns are unavailable. The register below is unaffected."
        onRetry={() => overviewQ.refetch()}
        retrying={overviewQ.isFetching} />

      }

            {/* ── KPI row — overview only: skeleton · values/'—' · Unavailable ── */}
            <div className="ax-field-grid" aria-label="Review totals" aria-busy={overviewQ.loading || undefined}>
                {overviewQ.loading ? <SkeletonRows count={4} /> :
        <>
                        <Stat
            label="Total Reviews"
            value={overviewFailed ? OVERVIEW_UNAVAILABLE : fmtMaybe(totals?.total)}
            missing={overviewFailed || !isKnownNumber(totals?.total) ? overviewFailed ? OVERVIEW_UNAVAILABLE : MISSING.noData : undefined}
            caption={overviewFailed ? undefined : `${fmtMaybe(totals?.replied)} replied`} />
          
                        <Stat
            label="Average Rating"
            value={overviewFailed ? OVERVIEW_UNAVAILABLE : isKnownNumber(totals?.avg_rating) ? String(totals.avg_rating) : MISSING.noData}
            missing={overviewFailed || !isKnownNumber(totals?.avg_rating) ? overviewFailed ? OVERVIEW_UNAVAILABLE : MISSING.noData : undefined}
            caption={overviewFailed ? undefined : 'out of 5'} />
          
                        <Stat
            label="5-Star Reviews"
            value={overviewFailed ? OVERVIEW_UNAVAILABLE : fmtMaybe(totals?.five_star)}
            missing={overviewFailed || !isKnownNumber(totals?.five_star) ? overviewFailed ? OVERVIEW_UNAVAILABLE : MISSING.noData : undefined}
            caption={overviewFailed ? undefined : `${pctMaybe(totals?.five_star, totals?.total)} of total`} />
          
                        <Stat
            label="Mapped to RSO"
            value={overviewFailed ? OVERVIEW_UNAVAILABLE : fmtMaybe(totals?.assigned)}
            missing={overviewFailed || !isKnownNumber(totals?.assigned) ? overviewFailed ? OVERVIEW_UNAVAILABLE : MISSING.noData : undefined}
            caption={overviewFailed ? undefined : `${pctMaybe(totals?.assigned, totals?.total)} tagged · ${pctMaybe(totals?.replied, totals?.total)} replied`} />
          
                    </>
        }
            </div>

            {/* ── RSO performance — searchable + paginated (200+ RSOs) ── */}
            <CrmBreakdown
        id="gr-rso"
        title="RSO Performance"
        sub={overviewFailed ? OVERVIEW_UNAVAILABLE : totals ?
        `${fmtMaybe(totals.assigned)} of ${fmtMaybe(totals.total)} reviews mapped · ${fmtN(rsoBars.length)} RSOs` :
        '—'}
        defaultOpen
        rows={overviewFailed ? [] : rsoBars}
        searchable
        searchPlaceholder="Search RSO…"
        unavailable={overviewFailed}
        unavailableText={UNAVAILABLE_TEXT}
        emptyText="No reviews mapped to an RSO yet — use Assign RSO in the register below."
        loading={overviewQ.loading} />
      

            {/* ── Rating distribution ── */}
            <Section
        id="gr-ratings"
        title="Rating Distribution"
        sub={overviewFailed ? OVERVIEW_UNAVAILABLE : totals ? `${fmtMaybe(totals.total)} reviews · avg ${isKnownNumber(totals.avg_rating) ? `${totals.avg_rating}★` : MISSING.noData}` : '—'}
        defaultOpen={false}
        loading={overviewQ.loading}
        skeletonRows={5}
        empty={overviewFailed || Boolean(overview) && !ratingBars}
        emptyTitle={overviewFailed ? OVERVIEW_UNAVAILABLE : 'No rated reviews in this window'}
        emptyMessage={overviewFailed ? UNAVAILABLE_TEXT : 'Star ratings appear here once rated reviews arrive.'}>
        
                {ratingBars &&
        <RecordList
          items={ratingBars.map((row) => ({
            id: String(row.key || row.label),
            title: row.label,
            figure: row.value,
            facts: [
            { k: 'Share', v: isKnownNumber(row.pct) ? `${Number(row.pct).toFixed(1)}%` : MISSING.noData }]

          }))} />

        }
            </Section>

            {/* ── Showroom breakdown — searchable + paginated (5→200 showrooms) ── */}
            <CrmBreakdown
        id="gr-showrooms"
        title="Showroom-wise"
        sub={overviewFailed ? OVERVIEW_UNAVAILABLE : overview ? `${fmtN(showroomBars.length)} showrooms` : '—'}
        rows={overviewFailed ? [] : showroomBars}
        searchable
        searchPlaceholder="Search showroom…"
        unavailable={overviewFailed}
        unavailableText={UNAVAILABLE_TEXT}
        emptyText="No reviews in this window."
        loading={overviewQ.loading} />
      

            {/* ── Pending RSO mapping (AI-named, not assigned) — manager+ ── */}
            {canManage &&
      <>
                    <Section
          id="gr-unassigned-showrooms"
          title="Pending RSO mapping — showroom-wise"
          sub={pendingShowrooms.qx ?
          `${pendingShowrooms.filteredTotal} of ${pendingShowrooms.total} matching “${pendingShowrooms.q}”` :
          unassignedData ?
          `${fmtMaybe(unassignedData.total)} AI-named reviews · ${pendingShowrooms.total} showrooms` :
          '—'}
          defaultOpen
          loading={unassignedQ.loading}
          error={unassignedQ.error ? 'Pending RSO mappings could not load.' : null}
          onRetry={unassignedQ.refetch}
          retrying={unassignedQ.isFetching}
          empty={Boolean(unassignedData) && !pendingShowrooms.filteredTotal}
          emptyTitle={pendingShowrooms.qx ? 'No matching showroom' : 'Nothing pending'}
          emptyMessage={pendingShowrooms.qx ?
          `No showroom matches “${pendingShowrooms.q}”.` :
          'No pending RSO mappings by showroom.'}
          right={pendingShowrooms.total > 0 ?
          <SearchField
            value={pendingShowrooms.q}
            onChange={pendingShowrooms.setQ}
            placeholder="Search showroom…"
            label="Search pending mapping showrooms" /> :

          undefined}
          footer={
          <Pager
            page={pendingShowrooms.page}
            pages={pendingShowrooms.filteredTotal ? pendingShowrooms.pages : 0}
            records={pendingShowrooms.filteredTotal}
            onGo={pendingShowrooms.setPage} />




          }>
          
                        <div id="gr-unassigned-showroom-rows">
                            <SelectField
              label="Filter register by showroom"
              ariaLabel="Pending unassigned showrooms"
              value={unassignedActive && branchId ? branchId : ''}
              options={[
              { value: '', label: 'Choose showroom…' },
              ...pendingShowrooms.pageRows.map((s) => ({
                value: String(s.branch_id),
                label: `${s.showroom_code} · ${fmtMaybe(s.cnt)} unassigned`
              }))]
              }
              onChange={(value) => {
                if (!value) return;
                setBranchId(value);
                setQ('');
                setOnlyUnassigned(true);
              }} />
            
                        </div>
                    </Section>

                    <Section
          id="gr-unassigned-ai"
          title="Pending RSO mapping — AI-guessed RSO"
          sub={pendingAiNames.qx ?
          `${pendingAiNames.filteredTotal} of ${pendingAiNames.total} matching “${pendingAiNames.q}”` :
          unassignedData ?
          `${fmtMaybe(unassignedData.total)} AI-named reviews · ${pendingAiNames.total} RSO/showroom groups` :
          '—'}
          defaultOpen
          loading={unassignedQ.loading}
          error={unassignedQ.error ? 'Pending RSO mappings could not load.' : null}
          onRetry={unassignedQ.refetch}
          retrying={unassignedQ.isFetching}
          empty={Boolean(unassignedData) && !pendingAiNames.filteredTotal}
          emptyTitle={pendingAiNames.qx ? 'No matching AI guess' : 'Nothing pending'}
          emptyMessage={pendingAiNames.qx ?
          `No AI guess matches “${pendingAiNames.q}”.` :
          'No AI-guessed RSO mappings are pending.'}
          right={pendingAiNames.total > 0 ?
          <SearchField
            value={pendingAiNames.q}
            onChange={pendingAiNames.setQ}
            placeholder="Search AI guess or showroom…"
            label="Search AI-guessed RSO mappings" /> :

          undefined}
          footer={
          <Pager
            page={pendingAiNames.page}
            pages={pendingAiNames.filteredTotal ? pendingAiNames.pages : 0}
            records={pendingAiNames.filteredTotal}
            onGo={pendingAiNames.setPage} />




          }>
          
                        <div id="gr-unassigned-ai-rows">
                            <SelectField
              label="Filter register by AI-guessed RSO"
              ariaLabel="Pending AI-guessed RSO mappings"
              value={(() => {
                if (!unassignedActive || !branchId || !q) return '';
                const match = pendingAiNames.pageRows.find(
                  (r) => String(r.branch_id) === branchId && r.ai_rso_name === q
                );
                return match ? `${match.branch_id}\t${match.ai_rso_name}` : '';
              })()}
              options={[
              { value: '', label: 'Choose AI guess…' },
              ...pendingAiNames.pageRows.map((r) => ({
                value: `${r.branch_id}\t${r.ai_rso_name}`,
                label: `${r.ai_rso_name} · ${r.showroom_code} · ${fmtMaybe(r.cnt)}`
              }))]
              }
              onChange={(value) => {
                if (!value) return;
                const sep = value.indexOf('\t');
                setBranchId(value.slice(0, sep));
                setQ(value.slice(sep + 1));
                setOnlyUnassigned(true);
              }} />
            
                            <p className="gr-uhint">Select a person to filter the register below to them (unassigned only), then use Assign RSO. Once assigned, the review leaves this list.</p>
                        </div>
                    </Section>
                </>
      }

            {/* ── Full register ── */}
            <Section
        id="gr-list"
        title="All Reviews"
        sub={data ?
        `${fmtN(total)} reviews${unassignedActive ? ' · unassigned only, all dates' : ''}${qDebounced ? ` · matching “${qDebounced}”` : ''}` :
        err ? 'Data unavailable' : 'Loading reviews…'}
        defaultOpen>
        
                <Tools
          search={q}
          onSearch={setQ}
          searchPlaceholder="Search customer, comment, reply or RSO…"
          searchLabel="Search reviews"
          filters={[
          ...(showShopFilter ? [{
            type: 'select',
            key: 'showroom',
            label: 'Showroom',
            value: branchId,
            options: shopFilterOptions,
            disabled: Boolean(shopSource.error) && !branchId,
            placeholder: shopSource.loading ?
            'Loading showrooms…' :
            shopSource.error ? 'Showroom list unavailable' : 'All showrooms',
            onChange: setBranchId
          }] : []),
          {
            type: 'select',
            key: 'rating',
            label: 'Rating',
            value: rating,
            options: RATING_OPTIONS,
            placeholder: 'All ratings',
            onChange: setRating
          },
          ...(canManage ? [{
            type: 'select',
            key: 'unassigned',
            label: 'Assignment',
            value: unassignedActive ? '1' : '',
            options: [
            { value: '', label: 'All reviews' },
            { value: '1', label: 'Unassigned only' }],

            onChange: (value) => setOnlyUnassigned(value === '1')
          }] : [])]
          } />
        
                {listQ.backgroundError &&
        <p className="crx-register-note" role="status">Refresh failed. Previously loaded reviews remain visible.</p>
        }
                {listQ.loading && !data ? <SkeletonRows count={6} /> : null}
                {err && !data ?
        <Banner
          tone="danger"
          title="Reviews could not load"
          action={<Button label="Retry" variant="ghost" onClick={listQ.refetch} />} /> :

        null}
                {!listQ.loading && data && !rows.length ?
        <EmptyState
          title={registerEmpty.title}
          body={registerEmpty.message}
          action={anyListFilter ?
          <Button label="Clear filters" variant="outline" size="sm" onClick={resetFilters} /> :
          undefined} /> :

        null}
                {rows.length > 0 ?
        <>
                        <RecordList
            items={rows.map((row, index) => ({
              id: String(row.id ?? index),
              title: row.customer_name || 'Anonymous',
              meta: `${dateText(row.review_ts)} · ${row.showroom_code || '—'}`,
              figure: isKnownNumber(row.rating) ? `${row.rating}★` : row.rating_raw || MISSING.noData,
              facts: [
              { k: 'Date', v: dateText(row.review_ts) },
              { k: 'Showroom', v: row.showroom_code || '—' },
              { k: 'Rating', v: <GrRating value={row.rating} raw={row.rating_raw} /> },
              { k: 'Comment', v: row.comment || 'No comment' },
              { k: 'Reply', v: row.reply || 'No reply yet' },
              { k: 'AI-guessed RSO', v: row.ai_rso_name || 'No RSO detected' },
              { k: 'Mapped RSO', v: row.rso_emp_code ?
                `${row.assigned_rso_name || row.ai_rso_name || '—'} (${row.rso_emp_code})` :
                'Not mapped yet' }],

              actions:
              <>
                                        {renderReviewDetail(row)}
                                        {canManage ?
                <Button
                  label={row.rso_emp_code ? 'Change RSO' : 'Assign RSO'}
                  variant="outline"
                  size="sm"
                  onClick={() => openAssign(row)} /> :

                null}
                                    </>

            }))} />
          
                        <Pager
            page={page}
            pages={data ? totalPages : 0}
            records={data ? total : 0}
            onGo={setPage} />
          
                    </> :
        null}

            </Section>

            {/* ── Assign-RSO drawer ── */}
            <Drawer
        open={!!assignRow}
        title="Assign RSO"
        sub="Map this Google review to a real employee."
        onClose={closeAssign}
        busy={savingAssign}
        isDirty={Boolean(assignRow) && (!assignUnchanged || Boolean(reasonText))}
        discardTitle="Discard this RSO change?"
        discardMessage="The RSO you picked has not been saved. Discard the change and close?"
        width={460}
        footer={({ requestClose }) =>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-3)', width: '100%' }}>
                        {!isAdmin &&
          <span style={{ color: 'var(--ink-muted)', fontSize: 'var(--fs-sm)' }} role="status">
                                You can set this once — an admin can change it later.
                            </span>
          }
                        <div style={{ display: 'flex', gap: 'var(--space-2)', marginLeft: 'auto', flexWrap: 'wrap' }}>
                            <Button label="Cancel" variant="ghost" onClick={requestClose} disabled={
            savingAssign} />

            
                            <Button label={


            savingAssign ? 'Saving…' : 'Save'} variant="primary" onClick={requestSaveAssign} disabled={saveAssignDisabled || savingAssign} />
            
                        </div>
                    </div>
        }>
        
                {assignRow &&
        <div className="ax-focus-form">
                        <div className="gr-assign-review">
                            <div className="gr-assign-review__top">
                                <span className="ax-list-meta">{assignRow.showroom_code}</span>
                                <GrRating value={assignRow.rating} raw={assignRow.rating_raw} />
                                <span className="gr-assign-review__cust">{assignRow.customer_name || 'Anonymous'}</span>
                            </div>
                            {assignRow.comment && <p className="gr-assign-review__comment">{assignRow.comment}</p>}
                            {assignRow.ai_rso_name &&
            <p className="gr-assign-review__ai">
                                    AI guessed: <strong>{assignRow.ai_rso_name}</strong>
                                </p>
            }
                        </div>
                        {isAdmin && renderAssignScope()}
                        {scopedError &&
          <CrmErrorBanner
            title="RSO list unavailable"
            message={scopedError}
            onRetry={retryScopedRsos}
            retrying={scopedLoading} />

          }
                        <SelectField

            label={showAllRsos ? 'RSO (employee) — all showrooms' : 'RSO (employee)'}
            value={assignEmp}
            onChange={setAssignEmp}
            options={rsoDrawerOptions}

            disabled={!Array.isArray(scopedList)}
            placeholder={Array.isArray(scopedList) ?
            'Select RSO…' :
            scopedError ? 'Could not load RSOs' : 'Loading RSOs…'} />
          
                        {reasonRequired &&
          <TextField multiline
            id="gr-assign-reason"
            label="Reason for change"
            value={assignReason}
            onChange={changeAssignReason}
            rows={2}
            maxLength={REASON_MAX}
            required
            disabled={savingAssign}
            error={assignReasonError || undefined}
            help={`Required to change or clear an existing RSO (at least ${REASON_MIN} characters). Kept with the old and new RSO in the change history.`}
            placeholder="e.g. Customer named a different RSO" />

          }
                        {assignFailure &&
          <p className="gr-assign-failure" ref={assignFailureRef} tabIndex={-1} role="alert">
                                {assignFailure}
                            </p>
          }
                    </div>
        }
            </Drawer>

            <ConfirmDialog
        open={confirmAssignOpen && Boolean(assignRow)}
        title={`Map this review to ${selectedRsoName}?`}
        message="You can set this only once; an admin can change it later."
        confirmLabel="Map RSO"
        cancelLabel="Go back"
        tone="primary"
        busy={savingAssign}
        onConfirm={saveAssign}
        onCancel={() => setConfirmAssignOpen(false)} />
      
        </Surface>);

}