import { PageHeader, Section, Surface, Tools } from "../../anvatrix/Chrome.jsx";
import { Banner, EmptyState, Pager, RecordList, SkeletonRows, Stat } from "../../anvatrix/Data.jsx";
import { FieldGrid, SelectField, TextField } from "../../anvatrix/Fields.jsx";
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, IconButton } from '../../anvatrix/Button.jsx';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { vendorProductApi } from '../../api/vendorProduct.api.js';
import { masterApi } from '../../api/master.api.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { queryClient } from '../../api/queryClient.js';
import {
  CATEGORY_OPTIONS as ALL_CATEGORY_OPTIONS,
  buildVendorCategoryOptions, catLabel } from
'../../constants/categories.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import {
  IconPlus, IconRefresh, IconEdit, IconCheck, IconX,
  IconUpload, IconDownload, IconTrash, IconSend, IconClock, IconReports,
  IconRotate, IconChevR, IconEye, IconBox, IconShield } from
'../../components/ui/Icons.jsx';
import { PhotoLightbox } from '../../components/ui/PhotoLightbox.jsx';
import { SafeProductImg } from '../../components/vendor/SafeProductImg.jsx';
import { ProductActivityTimeline } from '../../components/vendor/ProductActivityTimeline.jsx';
import { useRealTimeEvents } from '../../realtime/useRealTimeEvents.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { compactN, fullN } from '../../utils/numberFormat.js';
import { fetchAllPages } from '../../utils/csv.js';




function AxBulkBar({ selected, totalAvailable, onClear, actions = [], children }) {
  const count = selected instanceof Set ? selected.size : (Array.isArray(selected) ? selected.length : 0);
  if (count <= 0) return null;
  const ids = selected instanceof Set ? [...selected] : (Array.isArray(selected) ? selected : []);
  return (
    <div
      className="ax-bulkbar vp-bulkbar-sticky"
      role="region"
      aria-label={`${count} selected`}>
      <span className="ax-bulkbar-count">
        <strong>{count}</strong>
        {typeof totalAvailable === 'number' ? ` of ${totalAvailable} selected` : ' selected'}
      </span>
      {onClear ? <Button label="Clear" variant="ghost" size="sm" onClick={onClear} aria-label="Clear selection" /> : null}
      {children || null}
      <div className="vp-bulkbar-actions">
        {actions.map((a) => (
          <Button
            key={a.key}
            label={a.label}
            variant={a.variant || 'secondary'}
            size="sm"
            loading={Boolean(a.loading)}
            disabled={Boolean(a.disabled)}
            onClick={() => a.onClick?.(ids)}
            title={a.title || a.label}
            icon={a.icon}
          />
        ))}
      </div>
    </div>
  );
}

/* Vendor's My Products spans the full approval pipeline now: draft →
   submitted → approved → rejected. Ordered + cancelled live elsewhere. */
const STATUS_OPTIONS = [
{ value: 'draft', label: 'Draft (hidden)' },
{ value: 'submitted', label: 'Awaiting review' },
{ value: 'approved', label: 'Available' },
{ value: 'rejected', label: 'Rejected — fix it' }];


/* Status tab order at the top of the page. "all" is a synthetic value
   that maps to "no status filter". Each tab renders as a clickable
   shared KpiCard (label · big count · hint · icon · accent) so the
   strip reads like the dashboards instead of a flat tab bar. */
const TABS = [
{ key: 'all', label: 'All Products', accent: 'indigo', Icon: IconBox, hint: 'Everything in your catalog' },
{ key: 'draft', label: 'Draft (Private)', accent: 'amber', Icon: IconReports, hint: 'Private — only you see these' },
{ key: 'submitted', label: 'Submitted', accent: 'blue', Icon: IconClock, hint: 'Awaiting staff review' },
{ key: 'approved', label: 'Approved (Live)', accent: 'emerald', Icon: IconCheck, hint: 'Visible in company catalog' },
{ key: 'rejected', label: 'Rejected', accent: 'rose', Icon: IconShield, hint: 'Returned with feedback' }];


/* Per-tab empty-state copy. Keeps the UI honest about WHY the list is
   empty (e.g. "no rejected items" should feel like good news, not a
   void). */
const EMPTY_BY_TAB = {
  all: {
    title: 'No products yet',
    hint: 'Upload your first jewellery item to get it reviewed.'
  },
  draft: {
    title: 'No drafts in progress',
    hint: 'Your drafts will appear here. Click Add Product to create one.'
  },
  submitted: {
    title: 'Nothing waiting for review',
    hint: 'Submit drafts to start the approval process — staff will review and approve, or reject with a reason.'
  },
  approved: {
    title: 'No approved products yet',
    hint: 'Approved products will appear here. Submit your first draft to get started.'
  },
  rejected: {
    title: 'Nothing rejected — great work!',
    hint: 'Items returned for fixes will show up here so you can edit and resubmit.'
  }
};

/* Map skip reasons from submitBulk → human copy. */
const SKIP_REASONS = {
  no_photo: 'no photo attached',
  invalid_status: 'not in draft/rejected',
  not_found: 'not found',
  wrong_vendor: 'belongs to another vendor'
};

/* Why the delete-drafts endpoint kept a selected product. */
const DRAFT_DELETE_SKIP_REASONS = {
  not_found: 'no longer available',
  not_draft: 'no longer a draft',
  has_history: 'has order or mapping history'
};
const DRAFT_NAME_PREVIEW_LIMIT = 20;
const draftLabel = (item) => item?.name ?
`${item.name}${item.vendor_tag_id ? ` (${item.vendor_tag_id})` : ''}` :
`#${item?.id}`;
const nameList = (items, format = draftLabel, limit = DRAFT_NAME_PREVIEW_LIMIT) => {
  const shown = items.slice(0, limit).map(format).join(', ');
  const more = items.length - limit;
  return more > 0 ? `${shown} and ${more} more` : shown;
};

/* Master-category labels + canonical option list are imported from
   the shared constants module — never duplicate them here. Phase B+D
   migrated the legacy slugs ('diamond' → 'diamond-jewellery',
   'antique' → 'pjws') to the canonical 4 used by the backend CHECK
   constraint, master-name API, and admin VendorsList form. */

const DIAMOND_COLOR_OPTIONS = ['D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M'].
map((v) => ({ value: v, label: v }));

const DIAMOND_CLARITY_OPTIONS = ['FL', 'IF', 'VVS1', 'VVS2', 'VS1', 'VS2', 'SI1', 'SI2', 'I1', 'I2', 'I3'].
map((v) => ({ value: v, label: v }));

const STATUS_DISPLAY = {
  draft: 'Draft',
  submitted: 'Awaiting review',
  approved: 'Available',
  rejected: 'Rejected',
  ordered: 'Ordered'
};

/* Locked product-status tones (vnx-pill): draft neutral · submitted
   info · approved success · rejected danger · ordered neutral (canvas neu;
   no status pill is gold, D-tokens-9). */
const STATUS_TONE = {
  draft: 'neutral',
  submitted: 'info',
  approved: 'success',
  rejected: 'danger',
  ordered: 'neutral'
};

/* ax-list-meta + Anvatrix badge tone class for semantic statuses only. */
const STATUS_META_TONE_CLASS = {
  danger: 'ax-badge-danger',
  success: 'ax-badge-success',
  warning: 'ax-badge-warning',
  info: 'ax-badge-info'
};
const statusMetaClassName = (tone, extra = '') =>
  ['ax-list-meta', STATUS_META_TONE_CLASS[tone], extra].filter(Boolean).join(' ');

export const VendorMyProducts = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  /* Honour an incoming ?tab=draft|submitted|approved|rejected so the
     dashboard CTA can deep-link straight to the relevant tab. */
  const initialTab = useMemo(() => {
    const t = searchParams.get('tab');
    return TABS.some((x) => x.key === t) ? t : 'all';
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const [q, setQ] = useState('');
  /* Tab is the single primary status filter at the top. "all" = no
     status filter; otherwise we send [tab]. The popover "Status" filter
     is left in place for power users who want to combine multiple. */
  const [tab, setTab] = useState(initialTab);
  const [statusF, setStatusF] = useState([]);
  const [catF, setCatF] = useState([]);
  const [page, setPage] = useState(1);
  const [lightbox, setLightbox] = useState(null); // { url, alt }
  const [busyId, setBusyId] = useState(null); // for submit/unpublish on a card
  const [addOpen, setAddOpen] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkPhotosOpen, setBulkPhotosOpen] = useState(false);
  const [detailRow, setDetailRow] = useState(null); // open Details/Edit drawer
  const [historyRow, setHistoryRow] = useState(null); // open Activity drawer
  const [selected, setSelected] = useState(() => new Set()); // bulk-select set of ids
  const [bulkSubmitting, setBulkSubmitting] = useState(false);
  const [confirmBulk, setConfirmBulk] = useState(null); // { ids } | null
  const [confirmCancel, setConfirmCancel] = useState(null); // row pending unpublish-from-submitted
  /* Draft removal. Single: ConfirmDialog on a draft card. Bulk: the
     selected drafts, or every draft in the tab across all pages. */
  const [confirmDeleteDraft, setConfirmDeleteDraft] = useState(null); // row
  const [deletingDraftId, setDeletingDraftId] = useState(null);
  const [confirmDeleteDrafts, setConfirmDeleteDrafts] = useState(null); // { ids, drafts, kept }
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [draftSnapshot, setDraftSnapshot] = useState(null); // { products, total, limit }
  const [resolvingDrafts, setResolvingDrafts] = useState(false);
  const draftSnapshotRef = useRef(null);
  const draftFilterKeyRef = useRef('');

  /* Vendor's allowed categories — driven by admin assignment in Phase B's
     JWT payload (user.main_categories: string[] of canonical slugs).
     Drives the Add/Edit category dropdown options + empty-state banner. */
  const vendorAllowedSlugs = useMemo(
    () => Array.isArray(user?.main_categories) ? user.main_categories : [],
    [user]
  );
  const vendorAllowedCategories = useMemo(
    () => buildVendorCategoryOptions(vendorAllowedSlugs),
    [vendorAllowedSlugs]
  );
  const hasNoCategories = vendorAllowedSlugs.length === 0;

  /* Effective status filter sent to API = tab + popover filters merged.
     "all" tab means rely solely on popover. */
  const effectiveStatusF = useMemo(() => {
    if (tab === 'all') return statusF;
    if (statusF.length) return Array.from(new Set([tab, ...statusF]));
    return [tab];
  }, [tab, statusF]);

  /* My-products read (React Query). Key carries every param that changes
     the response (effectiveStatusF folds in tab + popover status filters);
     placeholderData keeps the current page visible (never null-flashed)
     during the silent refetches the SSE handler + mutations trigger.
     refetchOnWindowFocus (global default) replaces the old useAutoRefresh
     focus-reload. */
  const listQ = useApiQuery(
    ['vendors', 'my-products', {
      q,
      status: effectiveStatusF,
      master_category: catF,
      page,
      perPage: PAGINATION_PAGE_SIZE
    }],
    () => vendorProductApi.listMine({
      q,
      status: effectiveStatusF,
      master_category: catF,
      page,
      perPage: PAGINATION_PAGE_SIZE
    }),
    { placeholderData: (prev) => prev }
  );
  const data = listQ.data ?? {
    data: [],
    pagination: { page: 1, pages: 1, total: 0, perPage: PAGINATION_PAGE_SIZE },
    counts: {}
  };
  const busy = listQ.isFetching;
  const loadError = listQ.error;
  /* SSE handler + Retry call load() to revalidate the current view. */
  const load = () => listQ.refetch();
  /* After a mutation (submit / unpublish / bulk submit / cancel / create /
     upload / edit): refresh every my-products variant so the KPI tile
     counts + other tabs update, and let the staff approval queue + catalog
     revalidate too. Replaces the old manual load() in mutation handlers. */
  const invalidateProducts = () => {
    queryClient.invalidateQueries({ queryKey: ['vendors', 'my-products'] });
    queryClient.invalidateQueries({ queryKey: ['vendors', 'approval-queue'] });
    queryClient.invalidateQueries({ queryKey: ['vendors', 'products'] });
  };

  /* A list-load failure shows only the inline alert below (UIB-35 parity
     with the approval queue): no toast repeats it. */

  /* Live updates — silent refetch + toast on events for this vendor. */
  const myVendorId = user?.account_type === 'vendor' ? user?.id : null;
  useRealTimeEvents([
  'product.approved',
  'product.rejected',
  'product.deleted_by_staff',
  'product.bulk.approved',
  'product.bulk.rejected',
  'product.bulk.deleted',
  'product.bulk.draft_deleted'],
  (event) => {
    const p = event?.payload || {};
    const byV = p.by_vendor || {};
    const matchesMine =
    p.vendor_id != null && Number(p.vendor_id) === Number(myVendorId) ||
    myVendorId != null && Object.keys(byV).map(String).includes(String(myVendorId));
    if (!myVendorId || !matchesMine) return;
    load();
    const single = {
      'product.approved': 'A product was approved.',
      'product.rejected': 'A product was rejected — check the reason.',
      'product.deleted_by_staff': 'Admin removed one of your products.'
    }[event.type];
    if (single) toast.success(single, { duration: 5000 });
  });

  const onQuickSubmit = async (row) => {
    setBusyId(row.id);
    try {
      await vendorProductApi.submit(row.id);
      toast.success(`"${row.name}" submitted for approval.`);
      invalidateProducts();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Submit failed.'));
    } finally {setBusyId(null);}
  };

  const onQuickUnpublish = async (row) => {
    setBusyId(row.id);
    try {
      await vendorProductApi.unpublish(row.id);
      toast.success(`"${row.name}" moved back to draft.`);
      invalidateProducts();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Unpublish failed.'));
    } finally {setBusyId(null);}
  };

  const rows = data.data || [];
  const counts = data.counts || {};
  const hasFilters = q.trim() || statusF.length || catF.length || tab !== 'all';
  /* loader only when nothing is cached yet (first visit); a revisit
     within the cache window renders instantly. */
  const showLoader = listQ.loading && !loadError;
  const showError = !!loadError && rows.length === 0;
  const showEmpty = !!listQ.data && !busy && !showError && rows.length === 0;

  /* Clear selection when filters change. A page change clears a
     page-sized selection only; an all-drafts selection spans every page
     of the tab and stays until the filters change or it is cleared. */
  const draftFilterKey = JSON.stringify({ tab, q: q.trim(), statusF, catF });
  draftFilterKeyRef.current = draftFilterKey;
  useEffect(() => {draftSnapshotRef.current = draftSnapshot;}, [draftSnapshot]);
  useEffect(() => {setSelected(new Set());setDraftSnapshot(null);}, [tab, q, statusF, catF]);
  useEffect(() => {if (!draftSnapshotRef.current) setSelected(new Set());}, [page]);
  useEffect(() => {
    if (selected.size === 0 && draftSnapshot) setDraftSnapshot(null);
  }, [selected.size, draftSnapshot]);

  useEffect(() => {
    if (!listQ.data || listQ.isFetching) return;
    const responsePage = Math.max(1, Number.parseInt(data.pagination?.page, 10) || 1);
    const lastPage = Math.max(1, Number.parseInt(data.pagination?.pages, 10) || 1);
    const validPage = Math.min(responsePage, lastPage);
    if (page !== validPage) setPage(validPage);
  }, [data.pagination?.page, data.pagination?.pages, listQ.data, listQ.isFetching, page]);

  /* Bulk-select helpers. */
  const toggleSelect = (id) => setSelected((cur) => {
    const next = new Set(cur);
    if (next.has(id)) next.delete(id);else next.add(id);
    return next;
  });

  const selectablePageIds = useMemo(
    () => rows.filter((r) => r.status === 'draft' || r.status === 'rejected').map((r) => r.id),
    [rows]
  );

  const selectAllOnPage = () => setSelected(new Set(selectablePageIds));

  const selectedRows = useMemo(
    () => rows.filter((r) => selected.has(r.id)),
    [rows, selected]
  );

  /* Selected products known to be drafts: rows on this page, plus ids
     that only the all-drafts selection knows about (other pages). */
  const selectedDrafts = useMemo(() => {
    const rowById = new Map(rows.map((r) => [r.id, r]));
    const snapById = new Map((draftSnapshot?.products || []).map((p) => [p.id, p]));
    const out = [];
    for (const id of selected) {
      const row = rowById.get(id);
      if (row) {
        if (row.status === 'draft') out.push({ id, name: row.name, vendor_tag_id: row.vendor_tag_id });
        continue;
      }
      const snap = snapById.get(id);
      if (snap) out.push(snap);
    }
    return out;
  }, [rows, selected, draftSnapshot]);
  const selectedNonDrafts = useMemo(
    () => selectedRows.
    filter((r) => r.status !== 'draft').
    map((r) => ({ id: r.id, name: r.name, vendor_tag_id: r.vendor_tag_id, status: r.status })),
    [selectedRows]
  );

  /* Off-page selected ids only ever come from the all-drafts selection. */
  const selectedIsValidForBulkSubmit = selected.size > 0 &&
  selectedRows.every((r) => r.status === 'draft' || r.status === 'rejected');

  const selectedAllHavePhoto = selectedRows.every((r) => r.primary_photo_url);

  /* "Select all drafts in this tab" is offered where drafts are in view. */
  const draftsInView = (tab === 'draft' || tab === 'all' && (!statusF.length || statusF.includes('draft'))) &&
  Number(counts.draft || 0) > 0;

  const submitBulkNow = async () => {
    const ids = Array.from(selected);
    if (!ids.length) return;
    setBulkSubmitting(true);
    try {
      const res = await vendorProductApi.submitBulk(ids);
      const submittedN = (res?.submitted || []).length;
      const skipped = res?.skipped || [];
      if (submittedN && !skipped.length) {
        toast.success(`Submitted ${submittedN} product${submittedN === 1 ? '' : 's'} for approval.`);
      } else if (submittedN && skipped.length) {
        const reasonGroups = skipped.reduce((acc, s) => {
          const reason = SKIP_REASONS[s.reason] || s.reason;
          acc[reason] = (acc[reason] || 0) + 1;
          return acc;
        }, {});
        const summary = Object.entries(reasonGroups).
        map(([r, n]) => `${n} ${r}`).join('; ');
        toast.success(
          `${submittedN} submitted, ${skipped.length} skipped (${summary}).`,
          { duration: 6000 }
        );
      } else if (!submittedN && skipped.length) {
        toast.error(`Nothing was submitted — ${skipped.length} skipped.`);
      }
      setSelected(new Set());
      setDraftSnapshot(null);
      setConfirmBulk(null);
      invalidateProducts();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Bulk submit failed.'));
    } finally {setBulkSubmitting(false);}
  };

  const cancelSubmissionNow = async () => {
    const row = confirmCancel;
    if (!row) return;
    setBusyId(row.id);
    try {
      await vendorProductApi.unpublish(row.id);
      toast.success(`"${row.name}" moved back to draft.`);
      setConfirmCancel(null);
      invalidateProducts();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Could not cancel submission.'));
    } finally {setBusyId(null);}
  };

  /* Single draft delete — closes only after the server confirms. */
  const deleteDraftNow = async () => {
    const row = confirmDeleteDraft;
    if (!row || deletingDraftId) return;
    setDeletingDraftId(row.id);
    try {
      await vendorProductApi.cancel(row.id);
      toast.success(`Draft "${row.name}" deleted.`);
      setConfirmDeleteDraft(null);
      setSelected((cur) => {
        if (!cur.has(row.id)) return cur;
        const next = new Set(cur);
        next.delete(row.id);
        return next;
      });
      invalidateProducts();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Could not delete this draft.'));
    } finally {setDeletingDraftId(null);}
  };

  /* Every own draft matching this tab's search and category, across all
     pages (the server caps it at its delete limit and reports the total). */
  const selectAllDraftsInTab = async () => {
    if (resolvingDrafts || bulkDeleting || bulkSubmitting) return;
    const requestedKey = draftFilterKeyRef.current;
    setResolvingDrafts(true);
    try {
      const res = await vendorProductApi.resolveDraftSelection({ q: q.trim(), master_category: catF });
      if (draftFilterKeyRef.current !== requestedKey) return;
      const products = Array.isArray(res?.products) ? res.products : [];
      if (!products.length) {toast.error('No drafts match this tab any more.');return;}
      const total = Number.isSafeInteger(Number(res?.total)) ? Number(res.total) : products.length;
      setSelected(new Set(products.map((p) => p.id)));
      setDraftSnapshot({ products, total, limit: Number(res?.limit) || products.length });
      toast.success(total > products.length ?
      `First ${fullN(products.length)} of ${fullN(total)} drafts selected.` :
      `All ${fullN(products.length)} draft${products.length === 1 ? '' : 's'} in this tab selected.`);
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Could not select the drafts. Try again.'));
    } finally {setResolvingDrafts(false);}
  };

  const openDeleteDraftsConfirm = () => {
    if (!selectedDrafts.length || bulkDeleting) return;
    setConfirmDeleteDrafts({ ids: Array.from(selected), drafts: selectedDrafts, kept: selectedNonDrafts });
  };

  /* The server rechecks every id: only this vendor's drafts without order
     or mapping history are deleted; the rest come back with a reason. */
  const deleteSelectedDraftsNow = async () => {
    const pending = confirmDeleteDrafts;
    if (!pending || bulkDeleting) return;
    setBulkDeleting(true);
    try {
      const res = await vendorProductApi.deleteDrafts(pending.ids);
      const deleted = Array.isArray(res?.deleted) ? res.deleted : [];
      const skipped = Array.isArray(res?.skipped) ? res.skipped : [];
      const known = new Map([...pending.drafts, ...pending.kept].map((p) => [p.id, p]));
      const keptText = nameList(
        skipped.map((s) => ({ ...known.get(s.id), ...s, name: s.name || known.get(s.id)?.name })),
        (s) => `${draftLabel(s)} — ${DRAFT_DELETE_SKIP_REASONS[s.reason] || 'kept'}`,
        5
      );
      const plural = deleted.length === 1 ? '' : 's';
      if (deleted.length && !skipped.length) {
        toast.success(`Deleted ${fullN(deleted.length)} draft${plural}.`);
      } else if (deleted.length) {
        toast.success(`Deleted ${fullN(deleted.length)} draft${plural}. Kept ${fullN(skipped.length)}: ${keptText}.`, { duration: 9000 });
      } else {
        toast.error(`No drafts were deleted. Kept ${fullN(skipped.length)}: ${keptText}.`, { duration: 9000 });
      }
      setConfirmDeleteDrafts(null);
      setSelected(new Set());
      setDraftSnapshot(null);
      invalidateProducts();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Could not delete the selected drafts.'));
    } finally {setBulkDeleting(false);}
  };

  /* Disabled-reason copy for the bulk submit action. */
  const bulkBlockedReason = (() => {
    if (!selected.size) return '';
    if (!selectedIsValidForBulkSubmit)
    return 'Only draft or rejected products can be submitted in bulk.';
    if (!selectedAllHavePhoto)
    return 'One or more selected products are missing a photo.';
    return '';
  })();

  return (
    <Surface className="page vnx" themeControl={false}>
            <PageHeader
              title="My Products"
              subtitle="Build your catalog — save drafts, submit for staff review, and track what is live in the showroom. Rejected items get a reason so you can fix and resubmit."
              primary={
                <Button label="Add Product" variant="primary" size="sm" onClick={() => setAddOpen(true)} disabled={hasNoCategories} />
              }
              secondary={
                <>
                  <Button label="Bulk Upload" variant="secondary" size="sm" onClick={() => setBulkOpen(true)} disabled={hasNoCategories} />
                  <Button label="Bulk Photos" variant="secondary" size="sm" onClick={() => setBulkPhotosOpen(true)} disabled={hasNoCategories} />
                </>
              }
            />
            {/* No-categories banner — vendor cannot create products until
        admin assigns at least one main category. Stays visible
        until the assignment lands (next /me refresh). */}
            {hasNoCategories ? (
                <Banner
                    tone="warning"
                    title="No product categories assigned yet."
                    body="Contact your administrator to assign categories before you can add or upload products."
                />
            ) : null}

            {/* Status filter strip — clickable Anvatrix Stat tiles. Active
        tile uses ice fill + ink bar (ax-stat-pick.is-on). Click still
        calls setTab(). */}
            <div
        className="ax-field-grid"
        role="tablist"
        aria-label="Filter by status">
        
                {TABS.map((t) => {
          const n = t.key === 'all' ?
          Number(counts.draft || 0) + Number(counts.submitted || 0) +
          Number(counts.approved || 0) + Number(counts.rejected || 0) :
          Number(counts[t.key] || 0);
          const active = tab === t.key;
          return (
            <Button
              key={t.key}
              type="button"
              variant="ghost"
              role="tab"
              className={`ax-stat-pick${active ? ' is-on' : ''}`}
              aria-selected={active}
              onClick={() => {
                setPage(1);
                setTab(t.key);
                if (searchParams.get('tab')) {
                  const next = new URLSearchParams(searchParams);
                  next.delete('tab');
                  setSearchParams(next, { replace: true });
                }
              }}>
                            <Stat
                label={t.label}
                caption={t.hint}
                value={compactN(n) == null ? null : <span title={fullN(n)}>{compactN(n)}</span>}
                missing={compactN(n) == null ? "No data" : null} />
                        </Button>);

        })}
            </div>

            <Tools
              search={q}
              onSearch={(value) => { setPage(1); setQ(value); }}
              searchPlaceholder="Search product name or design code…"
              searchLabel="Search products"
              filters={[
                {
                  type: 'multi',
                  label: 'Status',
                  values: statusF,
                  options: STATUS_OPTIONS,
                  onChange: (next) => { setPage(1); setStatusF(next); },
                  placeholder: 'All statuses',
                },
                {
                  type: 'multi',
                  label: 'Category',
                  values: catF,
                  options: ALL_CATEGORY_OPTIONS,
                  onChange: (next) => { setPage(1); setCatF(next); },
                  placeholder: 'All categories',
                },
              ]}
            />

            <Section
        id="vnx-my-products"
        title="Products"
        sub={showLoader ? 'loading…' : `${fullN(data.pagination.total)} in view`}
        footer={
        <Pager
          page={listQ.data ? data.pagination.page : page}
          pages={listQ.data ? data.pagination.pages : 0}
          records={listQ.data ? data.pagination.total : 0}
          onGo={setPage} />




        }>
        
                <div
          className="vp-list-region"
          aria-busy={busy || undefined}>
                
                {/* First load: product-card skeletons in the grid's own region (aria-busy above), never a page loader. */}
                {showLoader && <SkeletonRows count={6} />}
                {showError &&
          <div role="alert">
                        <EmptyState
              title="Could not load your products"
              body={getApiErrorMessage(loadError, 'Try again or contact support if this continues.')}
              action={<Button label="Retry" size="sm" variant="secondary" onClick={() => load()} />}
            />
            
                    </div>
          }
                {showEmpty && (() => {
            /* Filtered-empty wins over tab-empty so the vendor
               knows the message reflects their current filters. */
            const filteredCopy = {
              title: 'No products match your filters',
              hint: 'Try a shorter search term or clear one of the filters above.'
            };
            const copy = hasFilters ?
            filteredCopy :
            EMPTY_BY_TAB[tab] || EMPTY_BY_TAB.all;
            /* Add-Product CTA only when the empty state is "no items"
               (not a filtered miss) AND the vendor can create. The
               draft tab gets it inline; other tabs surface a
               Submit-related nudge through the hint. */
            const showAddCta = !hasFilters && !hasNoCategories && (
            tab === 'all' || tab === 'draft' || tab === 'approved');
            return (
              <EmptyState
                title={copy.title}
                body={copy.hint}
                action={showAddCta ? (
                  <Button label="Add Product" variant="primary" size="sm" onClick={() => setAddOpen(true)} />
                ) : null}
              />);

          })()}
                {rows.length > 0 &&
          <div
            className={`ax-card-grid${busy ? ' is-busy' : ''}`}
            role="list"
            aria-busy={busy || undefined}
            /* `tab` is part of the key so a tab switch animates as a
               fresh entry rather than a re-layout of the previous set. */
            key={`grid-${tab}`}>
            
                        
                            {rows.map((row) =>
              <ProductCard
                key={row.id}
                row={row}
                busy={busyId === row.id}
                selected={selected.has(row.id)}
                onToggleSelect={() => toggleSelect(row.id)}
                onEdit={() => setDetailRow(row)}
                onHistory={() => setHistoryRow(row)}
                onSubmit={() => onQuickSubmit(row)}
                onUnpublish={() => onQuickUnpublish(row)}
                onCancelSubmission={() => setConfirmCancel(row)}
                onDeleteDraft={() => setConfirmDeleteDraft(row)}
                onZoom={() => row.primary_photo_url && setLightbox({
                  url: row.primary_photo_url,
                  alt: row.name,
                  caption: `${row.name} · ${row.vendor_tag_id}`
                })} />

              )}
                        
                    </div>
          }
                </div>
            </Section>

            <AxBulkBar
        selected={selected}
        totalAvailable={draftSnapshot ? Math.max(draftSnapshot.products.length, selected.size) : rows.length}
        onClear={() => {setSelected(new Set());setDraftSnapshot(null);}}
        actions={[
        {
          key: 'submit',
          label: `Submit ${selected.size} for approval`,
          icon: <IconSend size={13} />,
          variant: 'primary',
          onClick: () => setConfirmBulk({ ids: Array.from(selected) }),
          disabled: !selectedIsValidForBulkSubmit || !selectedAllHavePhoto || bulkSubmitting || bulkDeleting,
          loading: bulkSubmitting,
          title: bulkBlockedReason || `Submit ${selected.size} for staff approval`
        },
        {
          key: 'delete-drafts',
          label: `Delete ${selectedDrafts.length} draft${selectedDrafts.length === 1 ? '' : 's'}`,
          icon: <IconTrash size={13} />,
          variant: 'danger',
          onClick: openDeleteDraftsConfirm,
          disabled: !selectedDrafts.length || bulkDeleting || bulkSubmitting || resolvingDrafts,
          loading: bulkDeleting,
          title: selectedDrafts.length ?
          `Permanently delete ${selectedDrafts.length} selected draft${selectedDrafts.length === 1 ? '' : 's'}` :
          'Only drafts can be deleted.'
        }]
        }>
        
                <div
          className="vp-bulkbar-select"
          aria-live="polite">
        
                    {!draftSnapshot && selectablePageIds.length > selected.size &&
          <Button
            label={`Select all submittable on this page (${selectablePageIds.length})`}
            variant="ghost"
            size="sm"
            onClick={selectAllOnPage} />

          }
                    {!draftSnapshot && draftsInView &&
          <Button
            label={
              !q.trim() && !catF.length ?
              `Select all ${fullN(Number(counts.draft || 0))} drafts in this tab` :
              'Select all drafts in this tab'
            }
            variant="ghost"
            size="sm"
            onClick={selectAllDraftsInTab}
            disabled={bulkDeleting || bulkSubmitting || resolvingDrafts} />

          }
                    {draftSnapshot &&
          <span className="ax-list-meta">
                            {draftSnapshot.total > draftSnapshot.products.length ?
            `First ${fullN(draftSnapshot.products.length)} of ${fullN(draftSnapshot.total)} drafts in this tab selected (all pages)` :
            `All ${fullN(draftSnapshot.products.length)} drafts in this tab selected (all pages)`}
                        </span>
          }
                    {bulkBlockedReason &&
          <Banner tone="danger" title={bulkBlockedReason} />
          }
                </div>
            </AxBulkBar>

            <PhotoLightbox
        open={!!lightbox}
        onClose={() => setLightbox(null)}
        src={lightbox?.url}
        alt={lightbox?.alt}
        caption={lightbox?.caption} />
      

            <AddProductDrawer
        open={addOpen}
        onClose={() => setAddOpen(false)}
        allowedCategories={vendorAllowedCategories}
        onCreated={() => {
          /* Photos uploaded inline — just close + refresh. The new
             draft card will appear ready to "Make available". */
          setAddOpen(false);
          invalidateProducts();
        }} />
      

            <BulkUploadDialog
        open={bulkOpen}
        onClose={() => setBulkOpen(false)}
        allowedCategories={vendorAllowedCategories}
        onImported={({ keepOpen = false } = {}) => {if (!keepOpen) setBulkOpen(false);invalidateProducts();}} />
      

            <BulkPhotosDialog
        open={bulkPhotosOpen}
        onClose={() => setBulkPhotosOpen(false)}
        onUploaded={() => {invalidateProducts();}} />
      

            {/* Mount the drawer only while a row is selected. Conditional
        render prevents lingering effects (body scroll-lock, stale
        state) from blanking the underlying page when the drawer
        closes. */}
            {detailRow &&
      <VendorProductDetailDrawer
        key={detailRow.id}
        row={detailRow}
        allowedCategories={vendorAllowedCategories}
        onClose={() => {setDetailRow(null);setLightbox(null);}}
        onSaved={() => invalidateProducts()}
        onOpenPhoto={(url, alt, caption) => setLightbox({ url, alt, caption })} />

      }

            {/* Activity drawer — vertical timeline for one product. */}
            <FormDrawer
        open={!!historyRow}
        onClose={() => setHistoryRow(null)}
        title={historyRow ? `Activity — ${historyRow.name}` : 'Activity'}
        sub={historyRow ? historyRow.vendor_tag_id : ''}
        width={520}>
        
                {historyRow &&
        <ProductActivityTimeline productId={historyRow.id} />
        }
            </FormDrawer>

            {/* Confirm bulk submit. */}
            <ConfirmDialog
        open={!!confirmBulk}
        title={`Submit ${confirmBulk?.ids?.length || 0} products for approval?`}
        message="They will move to the Submitted tab. Inventory staff will review and approve — or reject with a reason."
        confirmLabel="Submit all"
        cancelLabel="Cancel"
        tone="primary"
        busy={bulkSubmitting}
        onCancel={() => !bulkSubmitting && setConfirmBulk(null)}
        onConfirm={submitBulkNow} />
      

            {/* Confirm "cancel submission" — moves submitted item back to draft. */}
            <ConfirmDialog
        open={!!confirmCancel}
        title="Cancel this submission?"
        message={confirmCancel ?
        `"${confirmCancel.name}" will move back to Draft. You can resubmit any time.` :
        ''}
        confirmLabel="Move to draft"
        cancelLabel="Keep waiting"
        tone="primary"
        busy={busyId === confirmCancel?.id}
        onCancel={() => busyId !== confirmCancel?.id && setConfirmCancel(null)}
        onConfirm={cancelSubmissionNow} />
      

            {/* Confirm single draft delete (hard delete, own drafts only). */}
            <ConfirmDialog
        open={!!confirmDeleteDraft}
        title={`Delete draft "${confirmDeleteDraft?.name || ''}"?`}
        message="This permanently removes the draft and its photos. A draft with order or mapping history is kept."
        confirmLabel="Delete draft"
        cancelLabel="Keep draft"
        tone="danger"
        busy={!!confirmDeleteDraft && deletingDraftId === confirmDeleteDraft.id}
        onCancel={() => {if (!deletingDraftId) setConfirmDeleteDraft(null);}}
        onConfirm={deleteDraftNow} />
      

            {/* Confirm bulk draft delete: count, names and the selected rows
        that will be kept. The server rechecks and reports reasons. */}
            <ConfirmDialog
        open={!!confirmDeleteDrafts}
        title={`Delete ${fullN(confirmDeleteDrafts?.drafts?.length || 0)} draft${confirmDeleteDrafts?.drafts?.length === 1 ? '' : 's'}?`}
        message={confirmDeleteDrafts ?
        <>
                        Permanently deletes {nameList(confirmDeleteDrafts.drafts)}.
                        {confirmDeleteDrafts.kept.length > 0 &&
          <>
                                {' '}<strong>
                                    {fullN(confirmDeleteDrafts.kept.length)} selected product{confirmDeleteDrafts.kept.length === 1 ? '' : 's'} will be kept
                                </strong>{' '}because only drafts can be deleted:{' '}
                                {nameList(confirmDeleteDrafts.kept, (k) => `${draftLabel(k)} — ${STATUS_DISPLAY[k.status] || k.status}`)}.
                            </>
          }
                        {' '}Drafts with order or mapping history are also kept.
                    </> :
        ''}
        confirmLabel={`Delete ${fullN(confirmDeleteDrafts?.drafts?.length || 0)} draft${confirmDeleteDrafts?.drafts?.length === 1 ? '' : 's'}`}
        cancelLabel="Cancel"
        tone="danger"
        busy={bulkDeleting}
        onCancel={() => {if (!bulkDeleting) setConfirmDeleteDrafts(null);}}
        onConfirm={deleteSelectedDraftsNow} />
      
        </Surface>);

};

/* ─── ProductCard ─────────────────────────────────────────────────────
   Photo-first card used in the vendor's "My Products" grid. The whole
   card is the click target for opening the Details/Edit drawer.
   - Photo (1:1, 260px+ on wide grids) zooms on click — falls through
     to "open details" when there is no photo.
   - Status pill OVERLAYS the top-right of the photo (glass backdrop).
   - Bulk-select checkbox sits top-left of the photo.
   - Footer toolbar: ONE status-aware primary action on the right, a
     tray of icon-only ghost buttons (Activity / Details) on the left.
   - Rejection reason shows inline in danger-soft so the vendor knows
     what to fix without opening the drawer. */
const ProductCard = ({
  row, busy, selected, onToggleSelect, onEdit, onHistory,
  onSubmit, onUnpublish, onCancelSubmission, onZoom, onDeleteDraft
}) => {
  const statusLabel = STATUS_DISPLAY[row.status] || row.status;
  const tone = STATUS_TONE[row.status] || 'neutral';
  const noPhoto = !row.primary_photo_url;
  const rejectReason = row.review_reason || row.status_reason;

  /* Card-level click → open Details. Photo & footer controls stop
     propagation so they don't double-fire. Keyboard: Enter / Space
     on the card also opens details. */
  const openDetails = () => onEdit?.();
  const onCardKey = (e) => {
    if (e.target !== e.currentTarget) return; // ignore bubbled keys
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openDetails();
    }
  };

  return (
    <article
      className={`ax-enter ax-card ax-card-flush is-clickable${selected ? ' is-selected' : ''}`}
      role="listitem"
      tabIndex={0}
      onClick={openDetails}
      onKeyDown={onCardKey}
      aria-label={`Open ${row.name || 'product'} details`}>
      
            <div
        className={`vp-card__photo${row.primary_photo_url ? ' is-zoomable' : ''}`}
        onClick={(e) => {
          e.stopPropagation();
          if (row.primary_photo_url) onZoom?.();else
          openDetails();
        }}>
         
                {noPhoto ?
        <div className="vp-card__photo-empty" aria-label="No photo uploaded">
                        <span>No photo</span>
                    </div> :

        <SafeProductImg
          src={row.primary_photo_url}
          alt={row.name}
          className="vp-card__photo-img"
          placeholderText="No photo" />

        }
                {/* Bulk-select checkbox — top-left so it doesn't fight the
          status pill on the right. Stops propagation so toggling
          never opens the lightbox or the details drawer. */}
                <label
          className="ax-check ax-check-inline vp-card__check"
          onClick={(e) => e.stopPropagation()}
          title="Select for bulk action">
          
                    <span className="ax-check-box">
                        <input
            type="checkbox"
            checked={!!selected}
            onChange={onToggleSelect}
            aria-label={`Select ${row.name}`} />
                        <span className="ax-check-mark" aria-hidden="true">✓</span>
                    </span>
                </label>
                {/* Status pill — overlays top-right corner with a glass
          backdrop so it stays legible over any image. */}
                <span className={statusMetaClassName(tone, 'vp-card__status')}>{statusLabel}</span>
            </div>
            <div className="vp-card__body">
                <div className="vp-card__head">
                    <div className="vp-card__title" title={row.name}>{row.name}</div>
                    <div className="ax-list-meta">{row.vendor_tag_id}</div>
                </div>
                <div className="vp-card__meta">
                    <span className="ax-list-meta">
                        {catLabel(row.master_category)}
                    </span>
                    <span className="ax-list-meta">Net {Number(row.net_weight).toFixed(2)} g</span>
                    {row.master_category === 'diamond-jewellery' && row.diamond_carat &&
          <span className="ax-list-meta">{Number(row.diamond_carat).toFixed(2)} ct</span>
          }
                </div>
                <div className="vp-card__meta">
                    <span className="ax-list-meta">
                        {row.stock_pcs == null ? 'Availability not known' : `${row.stock_pcs} pcs available`}
                    </span>
                </div>
                {row.status === 'rejected' && rejectReason &&
        <span className="ax-list-meta ax-badge-danger" title={rejectReason}>
                        <strong>Rejected</strong> — {rejectReason}
                    </span>
        }
                <div
          className="vp-card__actions"
          onClick={(e) => e.stopPropagation()}>
          
                    {/* Icon-only tray on the left — quiet secondary actions
            (Activity / Details). Card body click also opens
            Details so these are belt-and-suspenders. */}
                    <div className="vp-card__actions-tray">
                        <Button
              variant="ghost"
              size="sm"
              className="vp-card__icon-btn"
              icon={<IconClock size={14} />}
              onClick={onHistory}
              title="View activity timeline"
              aria-label="View activity" />
            
                        <Button
              variant="ghost"
              size="sm"
              className="vp-card__icon-btn"
              icon={<IconEye size={14} />}
              onClick={onEdit}
              title="Open details"
              aria-label="Open details" />
            
                        {row.status === 'draft' && onDeleteDraft &&
            <Button
              variant="ghost"
              size="sm"
              icon={<IconTrash size={14} />}
              onClick={onDeleteDraft}
              disabled={busy}
              title="Delete draft"
              aria-label={`Delete draft ${row.name || ''}`.trim()} />

            }
                    </div>
                    <div className="vp-card__actions-primary">
                        {/* Status-aware PRIMARY action — exactly one per card. */}
                        {row.status === 'draft' && <Button label="Submit for approval" variant="primary"


            size="sm"


            onClick={onSubmit} disabled={
            noPhoto || busy} />




            }
                        {row.status === 'submitted' && <Button label="Cancel submission" variant="secondary"


            size="sm"


            onClick={onCancelSubmission} disabled={busy} />




            }
                        {row.status === 'approved' && <Button label="Make unavailable" variant="secondary"


            size="sm"


            onClick={onUnpublish} disabled={busy} />




            }
                        {row.status === 'rejected' && <Button label="Edit & resubmit" variant="primary"


            size="sm"

            onClick={onEdit} />




            }
                        {/* No primary action for `ordered` etc. — the icon
              chevron implies the drawer is still reachable. */}
                        <span className="ax-list-caret" aria-hidden="true"><IconChevR size={14} /></span>
                    </div>
                </div>
            </div>
        </article>);

};

/* ─── Vendor product Detail + Edit drawer ────────────────────────────
   Combines view + edit + photo management in one panel. Vendor lands
   in view mode; "Edit" toggles inline editing of all spec fields.
   Photos can be added or removed any time (editing or not). Footer
   carries Publish / Unpublish actions when applicable. */
const VendorProductDetailDrawer = ({ row, allowedCategories = [], onClose, onSaved, onOpenPhoto }) => {
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  /* GAP-10: the product exactly as the server sent it. Typed edits that
     differ from it are unsaved work, and Escape or a tap on the background
     must ask before throwing them away. Photos are NOT part of this: on an
     existing product they are already saved on the server, so nothing is
     lost by closing. */
  const [baseline, setBaseline] = useState(EMPTY_FORM);
  const formRef = useRef(null);
  const [touched, setTouched] = useState({});
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [actBusy, setActBusy] = useState(null); // 'publish' | 'unpublish'
  /* Server-side validation errors keyed by field (name | master_category). */
  const [serverErrors, setServerErrors] = useState({});
  /* Per-category master-name cache lives INSIDE MasterProductNameField
     (useRef) — keeping it out of parent state avoids the re-render loop
     that previously pinned the dropdown on "Loading master list…". */
  const open = !!row;

  const reload = async () => {
    if (!row?.id) return;
    setLoading(true);
    try {
      const { data } = await vendorProductApi.getMine(row.id);
      setDetail(data);
      const seed = {
        name: data.name || '',
        vendor_tag_id: data.vendor_tag_id || '',
        master_category: data.master_category || '',
        gross_weight: data.gross_weight != null ? String(data.gross_weight) : '',
        net_weight: data.net_weight != null ? String(data.net_weight) : '',
        diamond_carat: data.diamond_carat != null ? String(data.diamond_carat) : '',
        stock_pcs: data.stock_pcs != null ? String(data.stock_pcs) : '',
        diamond_color: data.diamond_color || '',
        diamond_clarity: data.diamond_clarity || '',
        diamond_pcs: data.diamond_pcs != null ? String(data.diamond_pcs) : '',
        color_stones_carat: data.color_stones_carat != null ? String(data.color_stones_carat) : '',
        stone_weight: data.stone_weight != null ? String(data.stone_weight) : ''
      };
      setForm(seed);
      setBaseline(seed);
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Could not load product.'));
    } finally {setLoading(false);}
  };

  useEffect(() => {
    if (!row) {
      setDetail(null);setEditing(false);
      setTouched({});setSubmitAttempted(false);
      return;
    }
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row?.id]);

  /* Validation uses the same rules as Add Product, but photos are
     OPTIONAL here (vendor edits existing). At least 1 photo is still
     required to publish — Publish button stays disabled otherwise. */
  const errors = useMemo(() => {
    const e = validateForm(form, ['placeholder']);
    delete e.photos;
    return e;
  }, [form]);
  const showErr = (k) => touched[k] || submitAttempted ? errors[k] : undefined;
  const isValid = Object.keys(errors).length === 0;

  const setField = (k) => (v) => setForm((s) => ({ ...s, [k]: v }));
  const touchField = (k) => () => setTouched((s) => s[k] ? s : { ...s, [k]: true });

  const onSave = async (e) => {
    e?.preventDefault?.();
    setSubmitAttempted(true);
    if (!isValid) {requestAnimationFrame(() => formRef.current?.querySelector('[aria-invalid="true"]')?.focus());return;}

    /* If product is Available (in catalog), backend rejects spec
       edits. Only stock can change. Use the dedicated stock endpoint
       so vendor doesn't have to unpublish first just to adjust qty. */
    const stockOnly = detail && !detail.is_editable;

    setSaving(true);
    try {
      if (stockOnly) {
        await vendorProductApi.updateStock(row.id, Number(form.stock_pcs));
        toast.success('Stock updated.');
      } else {
        const isDiamond = form.master_category === 'diamond-jewellery';
        const isPjws = form.master_category === 'pjws';
        const payload = {
          name: form.name.trim(),
          vendor_tag_id: form.vendor_tag_id.trim(),
          master_category: form.master_category,
          gross_weight: Number(form.gross_weight),
          net_weight: Number(form.net_weight),
          diamond_carat: isDiamond ? Number(form.diamond_carat) : null,
          stock_pcs: Number(form.stock_pcs),
          diamond_color: isDiamond && form.diamond_color ? form.diamond_color : null,
          diamond_clarity: isDiamond && form.diamond_clarity ? form.diamond_clarity : null,
          diamond_pcs: isDiamond && form.diamond_pcs ? Number(form.diamond_pcs) : null,
          color_stones_carat: isDiamond && form.color_stones_carat ? Number(form.color_stones_carat) : null,
          stone_weight: isPjws && form.stone_weight ? Number(form.stone_weight) : null
        };
        await vendorProductApi.update(row.id, payload);
        toast.success('Saved.');
      }
      setEditing(false);
      setServerErrors({});
      await reload();
      onSaved?.();
    } catch (err) {
      const msg = getApiErrorMessage(err, 'Save failed.');
      /* Phase B error shapes — surface the relevant field inline so
         the vendor can fix without reading toast copy carefully. */
      const next = {};
      if (/not in the master list/i.test(msg)) next.name = msg;else
      if (/main category .* is not allowed/i.test(msg)) next.master_category = msg;
      setServerErrors(next);
      toast.error(msg);
    } finally {setSaving(false);}
  };

  const onUploadPhotos = async (files) => {
    if (!files?.length) return;
    const { valid, dropped } = splitValidPhotos(files);
    if (!valid.length) {
      toast.error(PHOTO_TYPE_HELP);
      return;
    }
    setUploading(true);
    try {
      await vendorProductApi.uploadPhotos(row.id, valid);
      toast.success(`${valid.length} photo${valid.length > 1 ? 's' : ''} added.`);
      if (dropped > 0) toast(`${dropped} file${dropped === 1 ? '' : 's'} skipped. ${PHOTO_TYPE_HELP}`);
      await reload();
      onSaved?.();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Upload failed.'));
    } finally {setUploading(false);}
  };

  const onDeletePhoto = async (photoId) => {
    try {
      await vendorProductApi.deletePhoto(photoId);
      await reload();
      onSaved?.();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Delete failed.'));
    }
  };

  const onPublish = async () => {
    setActBusy('publish');
    try {
      await vendorProductApi.submit(row.id);
      toast.success('Submitted for approval.');
      onSaved?.();
      onClose?.();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Submit failed.'));
    } finally {setActBusy(null);}
  };

  const onUnpublish = async () => {
    setActBusy('unpublish');
    try {
      await vendorProductApi.unpublish(row.id);
      toast.success('Moved back to draft.');
      await reload();
      onSaved?.();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Unpublish failed.'));
    } finally {setActBusy(null);}
  };

  /* Only while the fields are open for typing: the view mode holds nothing
     unsaved, and the footer's own "Cancel" is an explicit choice to leave
     edit mode, so it keeps closing without a prompt. */
  const dirty = open && editing && JSON.stringify(form) !== JSON.stringify(baseline);

  const photos = detail?.photos || [];
  const canFullyEdit = detail?.is_editable !== false; // draft/rejected → all fields
  /* Photos can be added / removed on Available products too — vendor
     might want to add better shots after publishing. Backend allows
     this on any non-cancelled status. */
  const canManagePhotos = detail && !['ordered', 'cancelled'].includes(detail.status);

  return (
    <FormDrawer
      open={open}
      onClose={() => !saving && !uploading && onClose?.()}
      title={row?.name || 'Product'}
      sub={detail ? `${row.vendor_tag_id} · ${catLabel(row.master_category)}` : 'Loading…'}
      width={680}
      busy={saving || uploading}
      isDirty={dirty}
      discardTitle="Discard product changes?"
      discardMessage="Your unsaved changes to this product will be discarded. Photos already uploaded are kept."
      discardConfirmLabel="Discard changes"
      discardCancelLabel="Keep editing"
      footer={detail ?
      <div className="vp-footer-stack">
                    <div className="vp-footer-meta">
                        <span className={statusMetaClassName(STATUS_TONE[detail.status] || 'neutral')}>
                            {STATUS_DISPLAY[detail.status] || detail.status}
                        </span>
                        <span className="ax-list-meta">
                            {photos.length} photo{photos.length === 1 ? '' : 's'} · {detail.stock_pcs == null ? 'Availability not known' : `${detail.stock_pcs} pcs`}
                        </span>
                    </div>
                    <div className="vp-footer-actions">
                        {!editing && <Button label={


          canFullyEdit ? 'Edit' : 'Edit stock'} variant="secondary" onClick={() => setEditing(true)} />

          }
                        {editing &&
          <>
                                <Button label="Cancel" variant="ghost"
            onClick={() => {setEditing(false);reload();}} disabled={saving} />

            
                                <Button label="Save" variant="primary"
            onClick={onSave} disabled={saving} />

            
                            </>
          }
                        {!editing && (detail.status === 'draft' || detail.status === 'rejected') && photos.length > 0 && <Button label={


          detail.status === 'rejected' ? 'Resubmit' : 'Submit for approval'} variant="primary" onClick={onPublish} disabled={actBusy === 'publish'} />

          }
                        {!editing && detail.status === 'submitted' &&
          <span className="ax-list-meta" title="Inventory will review this soon">
                                Waiting for review
                            </span>
          }
                        {!editing && detail.status === 'approved' && <Button label="Mark unavailable" variant="secondary"


          onClick={onUnpublish}
          className="is-danger-subtle" disabled={actBusy === 'unpublish'} />


          }
                    </div>
                </div> :
      null}>
      
            {loading && !detail &&
      <div className="vp-drawer-body" aria-hidden="true">
                    <div className="ax-card ax-card-flush ax-skel vp-drawer-skel" />
                    <SkeletonRows count={2} />
                </div>
      }

            {detail &&
      <div className="vp-drawer-body">
                    {/* Photos — primary + thumbnail strip, mirrors catalog drawer */}
                    {photos.length > 0 ?
        <div>
                            <div
            className="ax-card ax-card-flush vp-photo-main"
            onClick={() => onOpenPhoto?.(photos[0].url, detail.name, detail.name)}>
                                <SafeProductImg src={photos[0].url} alt={detail.name} />
                            </div>
                            <div className="vp-thumb-strip" data-phone-scroller="">
                                {photos.map((p, i) =>
            <div key={p.id} className="vp-thumb-wrap">
                                        <Button type="button" variant="ghost"
              className={i === 0 ? 'vp-thumb-open is-primary' : 'vp-thumb-open'}
              onClick={() => onOpenPhoto?.(p.url, detail.name, detail.name)}
              aria-label={`Open photo ${i + 1} of ${detail.name}`}>
                                            <SafeProductImg src={p.url} alt="" />
                                        </Button>
                                        {i === 0 &&
              <span className="ax-list-meta vp-thumb-cover">Cover</span>
              }
                                        {canManagePhotos &&
              <Button type="button" variant="ghost" size="sm"
              className="vp-preview-remove"
              onClick={() => onDeletePhoto(p.id)}
              aria-label="Remove photo" title="Remove"
              icon={<IconTrash size={10} />} />
              }
                                    </div>
            )}
                                {canManagePhotos &&
            <label
              title={uploading ? 'Uploading…' : 'Add more photos'}
              className="ax-btn ax-btn-secondary vp-photo-add">
                                        <IconUpload size={14} />
                                        <input type="file" multiple accept={PHOTO_INPUT_ACCEPT}
              style={{ display: 'none' }}
              onChange={(e) => {onUploadPhotos(e.target.files);e.target.value = '';}}
              disabled={uploading} />
                                    </label>
            }
                            </div>
                        </div> :

        <div>
                            <div className="ax-card ax-card-flush vp-photo-empty">
                                <span className="ax-list-meta">No photos yet — add at least one to publish</span>
                                {canManagePhotos &&
            <label className="ax-btn ax-btn-secondary ax-btn-sm">
                                        <IconUpload size={12} />
                                        <span>{uploading ? 'Uploading…' : 'Choose photos'}</span>
                                        <input type="file" multiple accept={PHOTO_INPUT_ACCEPT}
              style={{ display: 'none' }}
              onChange={(e) => {onUploadPhotos(e.target.files);e.target.value = '';}}
              disabled={uploading} />
                                    </label>
            }
                            </div>
                        </div>
        }

                    {/* Status row (mirrors catalog drawer) */}
                    <div className="vp-status-row">
                        <span className={statusMetaClassName(STATUS_TONE[detail.status] || 'neutral')}>
                            {STATUS_DISPLAY[detail.status] || detail.status}
                        </span>
                        <span className="ax-list-meta">
                            {detail.stock_pcs == null ? 'Availability not known' : `${detail.stock_pcs} pcs available`}
                        </span>
                    </div>

                    {/* Rejection reason — full-width so the vendor sees
          it immediately on opening a rejected item. */}
                    {detail.status === 'rejected' && (detail.review_reason || detail.status_reason) &&
        <Banner
          tone="danger"
          title={`Rejected — ${detail.review_reason || detail.status_reason}`}
        />
        }

                    {/* Specs — view mode OR edit mode */}
                    {!editing ?
        <Section title="Specifications" headingLevel={3}>
          <FieldGrid>
            <TextField label="Product name" value={detail.name ?? '—'} readOnly />
            <TextField label="Design Code" value={detail.vendor_tag_id ?? '—'} readOnly />
            <TextField label="Category" value={catLabel(detail.master_category) ?? '—'} readOnly />
            <TextField label="Gross weight" value={`${Number(detail.gross_weight).toFixed(3)} g`} readOnly />
            <TextField label="Net weight" value={`${Number(detail.net_weight).toFixed(3)} g`} readOnly />
            {detail.master_category === 'diamond-jewellery' && detail.diamond_carat != null &&
              <TextField label="Diamond carat" value={`${Number(detail.diamond_carat).toFixed(3)} ct`} readOnly />
            }
            {detail.master_category === 'diamond-jewellery' && detail.diamond_color &&
              <TextField label="Diamond color" value={detail.diamond_color} readOnly />
            }
            {detail.master_category === 'diamond-jewellery' && detail.diamond_clarity &&
              <TextField label="Diamond clarity" value={detail.diamond_clarity} readOnly />
            }
            {detail.master_category === 'diamond-jewellery' && detail.diamond_pcs != null &&
              <TextField label="Diamond pieces" value={`${detail.diamond_pcs}`} readOnly />
            }
            {detail.master_category === 'diamond-jewellery' && detail.color_stones_carat != null &&
              <TextField label="Color stones (ct)" value={`${Number(detail.color_stones_carat).toFixed(3)} ct`} readOnly />
            }
            {detail.master_category === 'pjws' && detail.stone_weight != null &&
              <TextField label="Stone weight" value={`${Number(detail.stone_weight).toFixed(3)} g`} readOnly />
            }
            <TextField
              label="Stock pieces"
              value={detail.stock_pcs == null ? 'Not known' : `${detail.stock_pcs}`}
              readOnly />
          </FieldGrid>
        </Section> :

        <form ref={formRef} onSubmit={onSave} className="ax-focus-form" noValidate>
                            {!canFullyEdit &&
          <Banner
            tone="warning"
            title={
              <>
                This product is <strong>Available</strong> in the catalog.
                Stock pieces can be edited here. To change the
                <strong> name, category, or weights</strong>, mark it
                unavailable first — the product temporarily leaves the
                catalog while you edit, then needs re-approval.
              </>
            }
            action={
              <Button
                label="Mark unavailable to edit"
                variant="secondary"
                size="sm"
                onClick={onUnpublish}
                type="button"
                className="is-danger-subtle"
                disabled={actBusy === 'unpublish'}
              />
            }
          />
          }
                            <FieldGrid>
                            <SelectField label="Main Category" value={form.master_category}
          onChange={(v) => {
            /* Changing category clears the name — the master list
               differs per category and the old name is almost
               certainly not valid for the new one. */
            setForm((s) => ({ ...s, master_category: v, name: '' }));
            setTouched((s) => ({ ...s, master_category: true, name: false }));
            setServerErrors({});
          }}
          options={allowedCategories}

          placeholder={allowedCategories.length ? 'Choose category...' : 'No categories assigned'}
          error={serverErrors.master_category || showErr('master_category')}
          disabled={!canFullyEdit || allowedCategories.length === 0} />
                            <MasterProductNameField
            value={form.name}
            onChange={(v) => {setField('name')(v);setServerErrors((s) => ({ ...s, name: undefined }));}}
            onBlur={touchField('name')}
            categorySlug={form.master_category}
            error={serverErrors.name || showErr('name')}
            disabled={!canFullyEdit} />
          
                            <TextField label="Design Code" required value={form.vendor_tag_id}
          onChange={setField('vendor_tag_id')} onBlur={touchField('vendor_tag_id')}
          error={showErr('vendor_tag_id')} placeholder="AG-1234" autoComplete="off"
          disabled={!canFullyEdit} />
                            </FieldGrid>
                            <FieldGrid>
                                <TextField label="Gross (g)" required type="number" step="0.001" min="0"
            value={form.gross_weight} onChange={setField('gross_weight')} onBlur={touchField('gross_weight')}
            error={showErr('gross_weight')} placeholder="0.000"
            disabled={!canFullyEdit} />
                                <TextField label="Net (g)" required type="number" step="0.001" min="0"
            value={form.net_weight} onChange={setField('net_weight')} onBlur={touchField('net_weight')}
            error={showErr('net_weight')} placeholder="0.000"
            disabled={!canFullyEdit} />
                                {form.master_category === 'diamond-jewellery' &&
            <TextField label="Diamond Carat" required type="number" step="0.001" min="0"
            value={form.diamond_carat} onChange={setField('diamond_carat')} onBlur={touchField('diamond_carat')}
            error={showErr('diamond_carat')} placeholder="0.000"
            disabled={!canFullyEdit} />
            }
                                <TextField label="Stock pieces" required type="number" step="1" min="0" max="2147483647"
            value={form.stock_pcs} onChange={setField('stock_pcs')} onBlur={touchField('stock_pcs')}
            error={showErr('stock_pcs')} placeholder="Enter available pieces" help="Enter 0 when out of stock." />
                            </FieldGrid>
                            {form.master_category === 'diamond-jewellery' &&
          <FieldGrid>
                                    <SelectField label="Diamond Color" value={form.diamond_color}
            onChange={setField('diamond_color')}
            options={DIAMOND_COLOR_OPTIONS} placeholder="Optional"
            disabled={!canFullyEdit} />
                                    <SelectField label="Diamond Clarity" value={form.diamond_clarity}
            onChange={setField('diamond_clarity')}
            options={DIAMOND_CLARITY_OPTIONS} placeholder="Optional"
            disabled={!canFullyEdit} />
                                    <TextField label="Diamond Pcs" type="number" step="1" min="1"
            value={form.diamond_pcs} onChange={setField('diamond_pcs')} onBlur={touchField('diamond_pcs')}
            error={showErr('diamond_pcs')} placeholder="e.g. 12"
            disabled={!canFullyEdit} />
                                    <TextField label="Color Stones (ct)" type="number" step="0.001" min="0"
            value={form.color_stones_carat} onChange={setField('color_stones_carat')} onBlur={touchField('color_stones_carat')}
            error={showErr('color_stones_carat')} placeholder="0.000"
            disabled={!canFullyEdit} />
                                </FieldGrid>
          }
                            {form.master_category === 'pjws' &&
          <FieldGrid>
                                    <TextField label="Stone Weight (g)" type="number" step="0.001" min="0"
            value={form.stone_weight} onChange={setField('stone_weight')} onBlur={touchField('stone_weight')}
            error={showErr('stone_weight')} placeholder="0.000"
            disabled={!canFullyEdit} />
                                </FieldGrid>
          }
                        </form>
        }

                    {/* Timestamps (always visible) */}
                    {!editing &&
        <Section title="Timestamps" headingLevel={3}>
          <FieldGrid>
            <TextField label="Created" value={fmtDateTime(detail.created_at)} readOnly />
            <TextField label="Last update" value={fmtDateTime(detail.updated_at)} readOnly />
            {detail.submitted_at ?
              <TextField label="Published" value={fmtDateTime(detail.submitted_at)} readOnly />
            : null}
          </FieldGrid>
        </Section>
        }
                </div>
      }
        </FormDrawer>);

};

/* The app's date words in IST ("25-Sep-2026, 06:32 IST"), not the
   browser's own locale ("9/25/2026, 6:32:50 AM" on a US phone). */
const TIMESTAMP_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const TIMESTAMP_PARTS = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fmtDateTime = (s) => {
  if (!s) return '—';
  const date = new Date(s);
  if (!Number.isFinite(date.getTime())) return String(s);
  const p = Object.fromEntries(TIMESTAMP_PARTS.formatToParts(date).map((part) => [part.type, part.value]));
  return `${p.day}-${TIMESTAMP_MONTHS[Number(p.month) - 1]}-${p.year}, ${p.hour}:${p.minute} IST`;
};


/* ─── Master product-name field ───────────────────────────────────────
   Searchable AppDropdown sourced from the Phase A master API. Names are
   fetched per category on first use and cached LOCALLY (via useRef) so
   the vendor can flip categories without re-hitting the network.

   - `categorySlug` empty → field disabled with placeholder hint
   - first fetch → loading spinner via the AppDropdown placeholder
   - subsequent visits → instant from the ref-backed cache
   - selection is the UPPER(TRIM) canonical string, matching backend
     normalisation, so the round-trip is lossless.

   IMPORTANT — DO NOT widen the useEffect dependency array.
   The cache is held in a `useRef` (not state) on purpose so it does NOT
   re-trigger the effect when it mutates. The effect must depend ONLY on
   `categorySlug` — the single real trigger. A previous version listed
   `cache`, `loading`, and the setters in deps; that produced a re-render
   loop because every `setCache` swapped the object reference, re-firing
   the effect endlessly and pinning the dropdown on "Loading master
   list…" forever. Setters from `useState` are reference-stable so they
   never need to be deps, but we keep them out anyway for clarity. */
const MasterProductNameField = ({
  value, onChange, onBlur, categorySlug,
  error, disabled = false
}) => {
  /* slug -> string[] cache. Ref so mutations don't trigger re-render
     or re-fire the fetch effect. Survives the component's lifetime
     (typically the open lifetime of the parent drawer). */
  const cacheRef = useRef({});
  const [options, setOptions] = useState([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!categorySlug) {
      setOptions([]);
      setLoading(false);
      return undefined;
    }
    /* Cache hit → synchronous swap, no fetch. */
    const cached = cacheRef.current[categorySlug];
    if (cached) {
      setOptions(cached.map((n) => ({ value: n, label: n })));
      setLoading(false);
      return undefined;
    }
    let cancelled = false;
    setLoading(true);
    setOptions([]);
    masterApi.listProductNames(categorySlug).
    then((names) => {
      if (cancelled) return;
      const arr = Array.isArray(names) ? names : [];
      cacheRef.current[categorySlug] = arr;
      setOptions(arr.map((n) => ({ value: n, label: n })));
    }).
    catch((err) => {
      if (cancelled) return;
      /* Cache the empty result so we don't retry every reopen. */
      cacheRef.current[categorySlug] = [];
      setOptions([]);
      toast.error(getApiErrorMessage(err, 'Could not load master product names.'));
    }).
    finally(() => {if (!cancelled) setLoading(false);});
    return () => {cancelled = true;};
    // eslint-disable-next-line react-hooks/exhaustive-deps -- see header comment: deps MUST stay [categorySlug]
  }, [categorySlug]);

  const placeholder = !categorySlug ?
  'Choose a category first' :
  loading ?
  'Loading master list…' :
  options.length === 0 ?
  'No master names found for this category' :
  'Start typing to search...';

  /* If the form has a value that ISN'T in the master list (legacy product
     saved before the normalize-to-upper rule, or a mixed-case input that
     the master list stores as UPPERCASE), inject it as the FIRST option
     so the dropdown can render it instead of falling back to placeholder.
     Marked with "(current — non-standard)" so the vendor knows it should
     be replaced with a standard master-list value next time they edit. */
  const valueStr = String(value || '').trim();
  const upperValue = valueStr.toUpperCase();
  const isInList = options.some((o) => o.value === valueStr || o.value === upperValue);
  const displayOptions = (() => {
    if (!valueStr) return options;
    if (isInList && !options.some((o) => o.value === valueStr)) {
      /* Value matches case-insensitively — auto-fix by normalising
         to the canonical UPPER form so it renders against the option
         list. We can't mutate `value` here, but we CAN add the
         original cased version as an alias so it matches. */
      return [{ value: valueStr, label: valueStr }, ...options];
    }
    if (!isInList) {
      return [
      { value: valueStr, label: `${valueStr} (current — non-standard)` },
      ...options];

    }
    return options;
  })();

  return (
    <div onBlur={onBlur}>
            <SelectField
        label="Product Name"


        options={displayOptions}
        value={value || ''}
        onChange={onChange}
        placeholder={placeholder}
        help="Pick from the master list. New names must be added by admin from sales/stock data."
        disabled={disabled || !categorySlug || loading}

        error={error} />
      
        </div>);

};

/* ─── Add Product drawer ──────────────────────────────────────────────
   Minimum-info form to spin up a draft. After save we redirect to the
   Edit page so the vendor can immediately attach photos and publish.

   master_category starts empty; the Add drawer pre-fills with the
   vendor's first allowed slug on open so the name dropdown can light up
   immediately. Edit drawer reads the existing slug from the row. */
const EMPTY_FORM = {
  name: '', vendor_tag_id: '', master_category: '',
  gross_weight: '', net_weight: '', diamond_carat: '', stock_pcs: '',
  diamond_color: '', diamond_clarity: '', diamond_pcs: '',
  color_stones_carat: '', stone_weight: ''
};

const ACCEPTED_PHOTO_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
const ACCEPTED_PHOTO_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'];
const PHOTO_MAX_FILE_BYTES = 20 * 1024 * 1024;
const PHOTO_TYPE_HELP = 'Choose JPG, PNG, or WEBP images up to 20 MB each.';
const PHOTO_INPUT_ACCEPT = [...ACCEPTED_PHOTO_TYPES, ...ACCEPTED_PHOTO_EXTENSIONS].join(',');

const photoExt = (file) => {
  const name = String(file?.name || '').toLowerCase();
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot) : '';
};

const isAcceptedPhotoFile = (file) =>
ACCEPTED_PHOTO_TYPES.includes(file?.type) || ACCEPTED_PHOTO_EXTENSIONS.includes(photoExt(file));

const isAllowedPhotoSize = (file) => {
  const size = Number(file?.size) || 0;
  return size > 0 && size <= PHOTO_MAX_FILE_BYTES;
};

const splitValidPhotos = (picked) => {
  const valid = [];
  let dropped = 0;
  for (const file of Array.from(picked || [])) {
    if (!isAcceptedPhotoFile(file) || !isAllowedPhotoSize(file)) {
      dropped += 1;
      continue;
    }
    valid.push(file);
  }
  return { valid, dropped };
};

const validateForm = (form, photos) => {
  const errors = {};
  if (!form.name?.trim()) errors.name = 'Product name is required.';
  if (!form.vendor_tag_id?.trim()) errors.vendor_tag_id = 'Design Code is required.';
  if (!form.master_category) errors.master_category = 'Category is required.';
  const gw = Number(form.gross_weight);
  const nw = Number(form.net_weight);
  if (!form.gross_weight || !Number.isFinite(gw) || gw <= 0) errors.gross_weight = 'Positive number.';
  if (!form.net_weight || !Number.isFinite(nw) || nw <= 0) errors.net_weight = 'Positive number.';
  if (Number.isFinite(gw) && Number.isFinite(nw) && nw > gw) errors.net_weight = 'Cannot exceed gross.';
  if (form.master_category === 'diamond-jewellery') {
    const dc = Number(form.diamond_carat);
    if (!form.diamond_carat || !Number.isFinite(dc) || dc <= 0)
    errors.diamond_carat = 'Required for diamond.';
    if (form.diamond_pcs && (!Number.isInteger(Number(form.diamond_pcs)) || Number(form.diamond_pcs) <= 0))
    errors.diamond_pcs = 'Whole number > 0.';
    if (form.color_stones_carat) {
      const csc = Number(form.color_stones_carat);
      if (!Number.isFinite(csc) || csc <= 0) errors.color_stones_carat = 'Positive number.';
    }
  }
  if (form.master_category === 'pjws' && form.stone_weight) {
    const sw = Number(form.stone_weight);
    if (!Number.isFinite(sw) || sw <= 0) errors.stone_weight = 'Positive number.';
  }
  const sp = Number(form.stock_pcs);
  if (!/^\d+$/.test(String(form.stock_pcs).trim()) || !Number.isSafeInteger(sp) || sp < 0 || sp > 2147483647)
  errors.stock_pcs = 'Enter available whole pieces, or 0 when out of stock.';
  if (!photos?.length) errors.photos = 'At least one photo is required.';
  return errors;
};

const AddProductDrawer = ({ open, onClose, allowedCategories = [], onCreated }) => {
  const [form, setForm] = useState(EMPTY_FORM);
  /* GAP-10: the form as the drawer SEEDED it (an empty product with the
     vendor's first allowed category already chosen). FormDrawer's isDirty
     guard is opt-in and this drawer never passed it, so one Escape or one
     tap on the background threw away a filled product AND revoked every
     photo already picked — the reset effect below does exactly that on
     close. Photos are part of dirty here because they are not saved
     anywhere yet. */
  const [baseline, setBaseline] = useState(EMPTY_FORM);
  const formRef = useRef(null);
  const [touched, setTouched] = useState({});
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [photos, setPhotos] = useState([]); // [{ file, previewUrl }]
  /* Server-side validation surfaces inline below the relevant field. */
  const [serverErrors, setServerErrors] = useState({});
  /* slug -> string[] cache lives INSIDE MasterProductNameField (useRef);
     lifting it to state here caused a fetch-loop re-render bug. */

  const errors = useMemo(() => validateForm(form, photos), [form, photos]);
  const showErr = (k) => touched[k] || submitAttempted ? errors[k] : undefined;
  const isValid = Object.keys(errors).length === 0;

  /* When drawer opens, seed master_category with the vendor's first
     allowed slug — saves the click for vendors who have only one
     category assigned (the common case). */
  useEffect(() => {
    if (!open) {
      setForm(EMPTY_FORM);setTouched({});setSubmitAttempted(false);
      setServerErrors({});
      photos.forEach((p) => URL.revokeObjectURL(p.previewUrl));
      setPhotos([]);
    } else {
      const first = allowedCategories[0]?.value || '';
      const seed = { ...EMPTY_FORM, master_category: first };
      setForm(seed);
      setBaseline(seed);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const dirty = open && (JSON.stringify(form) !== JSON.stringify(baseline) || photos.length > 0);

  const setField = (k) => (v) => setForm((s) => ({ ...s, [k]: v }));
  const touchField = (k) => () => setTouched((s) => s[k] ? s : { ...s, [k]: true });

  const onPickPhotos = (e) => {
    const { valid, dropped } = splitValidPhotos(e.target.files);
    if (!valid.length) {
      toast.error(PHOTO_TYPE_HELP);
      e.target.value = '';
      return;
    }
    const next = valid.map((file) => ({ file, previewUrl: URL.createObjectURL(file) }));
    setPhotos((cur) => [...cur, ...next]);
    if (dropped > 0) toast(`${dropped} file${dropped === 1 ? '' : 's'} skipped. ${PHOTO_TYPE_HELP}`);
    // Reset input so same file can be re-picked if removed
    e.target.value = '';
  };

  const removePhoto = (idx) => setPhotos((cur) => {
    const next = [...cur];
    const [removed] = next.splice(idx, 1);
    if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl);
    return next;
  });

  const onSubmit = async (e) => {
    e?.preventDefault?.();
    setSubmitAttempted(true);
    if (!isValid) {requestAnimationFrame(() => formRef.current?.querySelector('[aria-invalid="true"]')?.focus());return;}
    const isDiamond = form.master_category === 'diamond-jewellery';
    const isPjws = form.master_category === 'pjws';
    const payload = {
      name: form.name.trim(),
      vendor_tag_id: form.vendor_tag_id.trim(),
      master_category: form.master_category,
      gross_weight: Number(form.gross_weight),
      net_weight: Number(form.net_weight),
      diamond_carat: isDiamond ? Number(form.diamond_carat) : null,
      stock_pcs: Number(form.stock_pcs),
      diamond_color: isDiamond && form.diamond_color ? form.diamond_color : null,
      diamond_clarity: isDiamond && form.diamond_clarity ? form.diamond_clarity : null,
      diamond_pcs: isDiamond && form.diamond_pcs ? Number(form.diamond_pcs) : null,
      color_stones_carat: isDiamond && form.color_stones_carat ? Number(form.color_stones_carat) : null,
      stone_weight: isPjws && form.stone_weight ? Number(form.stone_weight) : null
    };
    setSaving(true);
    setServerErrors({});
    try {
      const { data } = await vendorProductApi.create(payload);
      /* Upload photos right after create. If upload fails, we still
       * have a draft — vendor can retry from Edit page. */
      try {
        await vendorProductApi.uploadPhotos(data.id, photos.map((p) => p.file));
        toast.success('Product saved with photos — ready to publish.');
      } catch (uErr) {
        toast.error('Product saved but some photos failed to upload — try again from Edit.');
        console.warn('photo upload error:', uErr);
      }
      onCreated?.(data.id);
    } catch (err) {
      const msg = getApiErrorMessage(err, 'Save failed.');
      const next = {};
      if (/not in the master list/i.test(msg)) next.name = msg;else
      if (/main category .* is not allowed/i.test(msg)) next.master_category = msg;
      setServerErrors(next);
      toast.error(msg);
    } finally {setSaving(false);}
  };

  const isDiamond = form.master_category === 'diamond-jewellery';
  const isPjws = form.master_category === 'pjws';
  const hasConditional = isDiamond || isPjws;

  return (
    <FormDrawer
      open={open}
      onClose={() => !saving && onClose?.()}
      title="Add product"
      sub="Fill the details, attach photos, and save. Once you publish, managers can order this from the catalog."
      width={680}
      busy={saving}
      isDirty={dirty}
      discardTitle="Discard this product?"
      discardMessage="The details typed here and the photos picked for this product have not been saved. Discard them and close the form?"
      discardConfirmLabel="Discard changes"
      discardCancelLabel="Keep editing"
      footer={({ requestClose }) =>
      <div className="vp-form-footer">
                    {submitAttempted && !isValid &&
        <span className="ax-list-meta" role="status">Fix the highlighted fields to save.</span>
        }
                    <div className="vp-form-footer-actions">
                        {/* Cancel goes through the SAME guard as Escape, the
            scrim and the header close button. */}
                        <Button label="Cancel" variant="ghost" onClick={requestClose} disabled={saving} />

          
                        <Button label={
          saving ? 'Saving...' : 'Save draft'} variant="primary" onClick={onSubmit} type="submit" disabled={saving} />
          
                    </div>
                </div>
      }>
      
            <form ref={formRef} onSubmit={onSubmit} className="ax-focus-form" noValidate>
                {allowedCategories.length === 0 &&
        <Banner
          tone="warning"
          title="Your account doesn't have any product categories assigned yet. Contact your administrator before adding products."
        />
        }
                {/* Section 1 — Identity */}
                <Section title="Identity" headingLevel={3}>
                    <FieldGrid>
                        <SelectField label="Main Category" value={form.master_category}
          onChange={(v) => {
            /* Clear the name when category changes — master
               list is per-category. */
            setForm((s) => ({ ...s, master_category: v, name: '' }));
            setTouched((s) => ({ ...s, master_category: true, name: false }));
            setServerErrors({});
          }}
          options={allowedCategories}

          placeholder={allowedCategories.length ? 'Choose category...' : 'No categories assigned'}
          error={serverErrors.master_category || showErr('master_category')}
          disabled={allowedCategories.length === 0} />
                        <MasterProductNameField
            value={form.name}
            onChange={(v) => {setField('name')(v);setServerErrors((s) => ({ ...s, name: undefined }));}}
            onBlur={touchField('name')}
            categorySlug={form.master_category}
            error={serverErrors.name || showErr('name')} />
          
                        <TextField label="Design Code" required value={form.vendor_tag_id}
          onChange={setField('vendor_tag_id')} onBlur={touchField('vendor_tag_id')}
          error={showErr('vendor_tag_id')} help="Unique within your account" placeholder="e.g. AG-1234" autoComplete="off" />
                    </FieldGrid>
                </Section>

                {/* Section 2 — Weight & Quantity */}
                <Section title="Weight & Quantity" headingLevel={3}>
                    <FieldGrid>
                        <TextField label="Gross (g)" required type="number" step="0.001" min="0"
            value={form.gross_weight} onChange={setField('gross_weight')} onBlur={touchField('gross_weight')}
            error={showErr('gross_weight')} placeholder="0.000" />
                        <TextField label="Net (g)" required type="number" step="0.001" min="0"
            value={form.net_weight} onChange={setField('net_weight')} onBlur={touchField('net_weight')}
            error={showErr('net_weight')} placeholder="0.000" />
                        <TextField label="Stock pieces" required type="number" step="1" min="0" max="2147483647"
            value={form.stock_pcs} onChange={setField('stock_pcs')} onBlur={touchField('stock_pcs')}
            error={showErr('stock_pcs')} placeholder="Enter available pieces" help="Enter 0 when out of stock." />
                    </FieldGrid>
                </Section>

                {/* Section 3 — Conditional (Diamond OR PJWS specifics) */}
                {hasConditional &&
        <Section title={isDiamond ? 'Diamond details' : 'Stone details'} headingLevel={3}>
                        {isDiamond &&
          <FieldGrid>
                                    <TextField label="Diamond Carat" required type="number" step="0.001" min="0"
              value={form.diamond_carat} onChange={setField('diamond_carat')} onBlur={touchField('diamond_carat')}
              error={showErr('diamond_carat')} placeholder="0.000" />
                                    <SelectField label="Diamond Color" value={form.diamond_color}
              onChange={setField('diamond_color')}
              options={DIAMOND_COLOR_OPTIONS} placeholder="Optional" />
                                    <SelectField label="Diamond Clarity" value={form.diamond_clarity}
              onChange={setField('diamond_clarity')}
              options={DIAMOND_CLARITY_OPTIONS} placeholder="Optional" />
                                    <TextField label="Diamond Pcs" type="number" step="1" min="1"
              value={form.diamond_pcs} onChange={setField('diamond_pcs')} onBlur={touchField('diamond_pcs')}
              error={showErr('diamond_pcs')} placeholder="e.g. 12" />
                                    <TextField label="Color Stones (ct)" type="number" step="0.001" min="0"
              value={form.color_stones_carat} onChange={setField('color_stones_carat')} onBlur={touchField('color_stones_carat')}
              error={showErr('color_stones_carat')} placeholder="0.000" />
                                </FieldGrid>
          }
                        {isPjws &&
          <FieldGrid>
                                <TextField label="Stone Weight (g)" type="number" step="0.001" min="0"
            value={form.stone_weight} onChange={setField('stone_weight')} onBlur={touchField('stone_weight')}
            error={showErr('stone_weight')} placeholder="0.000" />
                            </FieldGrid>
          }
                    </Section>
        }

                {/* Section 4 — Photos */}
                <Section
                  title={<>Photos <span className="ax-field-req" aria-hidden="true">*</span></>}
                  sub="JPG / PNG / WEBP, max 20 MB each. Add as many as you like."
                  headingLevel={3}>
                    {photos.length > 0 &&
          <div className="vp-preview-grid">
                            {photos.map((p, i) =>
            <div
              key={p.previewUrl}
              className="ax-card ax-card-flush vp-thumb-wrap vp-preview-thumb">
                                    <img src={p.previewUrl} alt={`Preview ${i + 1}`} />
                                    <IconButton
              label="Remove"
              icon="close"
              size="sm"
              type="button"
              title="Remove"
              className="vp-preview-remove"
              onClick={() => removePhoto(i)} />
                                </div>
            )}
                        </div>
          }
                    <label className="ax-btn ax-btn-secondary ax-btn-sm">
                        <IconUpload size={13} />
                        <span>{photos.length ? 'Add more photos' : 'Choose photos'}</span>
                        <input type="file" multiple accept={PHOTO_INPUT_ACCEPT}
            style={{ display: 'none' }} onChange={onPickPhotos} />
                    </label>
                    {showErr('photos') &&
          <div className="ax-field-error" role="alert">
                            {errors.photos}
                        </div>
          }
                </Section>
            </form>
        </FormDrawer>);

};

/* ─── Bulk Upload modal ───────────────────────────────────────────────
   3-step inline flow inside the drawer: template download → file pick
   + preview → import. Closes on success, returns to list. */
const BulkUploadDialog = ({ open, onClose, allowedCategories = [], onImported }) => {
  const inputRef = useRef(null);
  const operationRef = useRef(false);
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [submitAfter, setSubmitAfter] = useState(false);

  useEffect(() => {
    if (!open) {setFile(null);setPreview(null);setSubmitAfter(false);}
  }, [open]);

  const onFileChange = (e) => {
    const f = e.target.files?.[0] || null;
    setFile(f);setPreview(null);
  };

  const runPreview = async () => {
    if (!file || operationRef.current) return;
    operationRef.current = true;
    setBusy(true);
    try {
      const res = await vendorProductApi.bulkUpload(file, { dryRun: true });
      setPreview(res);
      if (res.totalRows === 0) toast.error('No rows in the file.');
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Preview failed.'));
    } finally {operationRef.current = false;setBusy(false);}
  };

  const runImport = async () => {
    if (!file || operationRef.current) return;
    operationRef.current = true;
    setImporting(true);
    try {
      const res = await vendorProductApi.bulkUpload(file, { dryRun: false });
      const importedN = res.successRows || 0;
      setPreview(res);
      const finishImport = () => onImported?.({ keepOpen: res.failedRows > 0 });

      if (!submitAfter) {
        toast.success(
          `${importedN} of ${res.totalRows} rows imported as drafts.`
        );
        finishImport();
        return;
      }

      // Only the ids committed by this import belong to this action.
      const draftIds = Array.isArray(res.importedProductIds) ? res.importedProductIds : [];

      if (!draftIds.length) {
        toast.success(`${importedN} imported. Nothing to submit yet — add photos first.`);
        finishImport();
        return;
      }

      try {
        const submitRes = await vendorProductApi.submitBulk(draftIds);
        const submittedN = (submitRes?.submitted || []).length;
        const skippedN = (submitRes?.skipped || []).length;
        const skipReasonNote = skippedN ?
        ` ${skippedN} skipped; review their product status and photos.` :
        '';
        toast.success(
          `${importedN} imported, ${submittedN} submitted for approval.${skipReasonNote}`,
          { duration: 6000 }
        );
      } catch (sErr) {
        toast.error(getApiErrorMessage(sErr, 'Imported but bulk submit failed.'));
      }
      finishImport();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Import result is not confirmed. Preview the file again to check existing design codes before retrying.'));
    } finally {operationRef.current = false;setImporting(false);}
  };

  const downloadErrorReport = () => {
    if (!preview?.errors?.length) return;
    const lines = ['Row,Error', ...preview.errors.map((e) => `${e.row},"${String(e.message).replace(/"/g, '""')}"`)];
    const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;a.download = 'bulk-upload-errors.csv';
    document.body.appendChild(a);a.click();a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 100);
  };

  return (
    <FormDrawer
      open={open}
      onClose={() => !operationRef.current && onClose?.()}
      title="Bulk upload products"
      sub="Download the template, fill in your products, then upload. We'll preview row-wise errors before importing."
      width={620}
      footer={
      <div className="vp-footer-stack">
                    {preview && preview.dryRun !== false && preview.successRows > 0 &&
        <SelectField label="After import" value={submitAfter ? 'submit' : 'draft'}
        onChange={(value) => setSubmitAfter(value === 'submit')} disabled={importing || busy}
        options={[{ value: 'draft', label: 'Keep imported products as drafts' }, { value: 'submit', label: 'Submit imported products for approval' }]} />
        }
                    <div className="vp-form-footer-actions">
                        <Button
                          label={preview ? 'Close' : 'Cancel'}
                          variant="ghost"
                          onClick={onClose}
                          disabled={importing || busy} />
          
                        {preview && preview.dryRun !== false && preview.successRows > 0 &&
          <Button
            label={
              submitAfter ?
              `Import & submit ${preview.successRows}` :
              `Import ${preview.successRows} row${preview.successRows === 1 ? '' : 's'}`
            }
            variant="primary"
            onClick={runImport}
            disabled={busy || preview.dryRun === false || importing} />

          }
                    </div>
                </div>
      }>
      
            <div className="vp-drawer-body">
                <Section title="1. Download the template" headingLevel={3}>
                    <p className="ax-list-meta vp-template-copy">
                        Required: Design Code, Product Name, Main Category, Gross Weight, Net Weight and Stock Pieces. Enter 0 for out-of-stock products.
                        Diamond rows: Diamond Carat (req) + optional Color (D–M), Clarity (FL–I3), Diamond Pcs, Color Stones Carat.
                        PJWS Jewellery rows: optional Stone Weight.
                    </p>
                    <p className="ax-list-meta vp-template-copy">
                        The Excel template includes <strong>only your assigned
                        categories</strong>
                        {allowedCategories.length > 0 &&
            <> ({allowedCategories.map((c) => c.label).join(', ')})</>
            }
                        {' '}across three sheets — Products (data entry),
                        Categories, and Product Names (reference lists).
                    </p>
                    <Button label="Download Excel template" variant="secondary" size="sm"
          onClick={() => vendorProductApi.downloadTemplate()} disabled={
          allowedCategories.length === 0} />

          
                    <Banner
                      tone="info"
                      title={
                        <>
                          <strong>Tip:</strong> use the <em>Categories</em> and{' '}
                          <em>Product Names</em> sheets in the template to copy
                          exact values into the Products sheet. Names are
                          case-insensitive but must match the master list — typos
                          will be rejected.
                        </>
                      }
                    />
                </Section>

                <Section title="2. Upload your file (xlsx, xls or csv)" headingLevel={3}>
                    <div className="vp-upload-strip">
                        <Button label={

            file ? 'Choose different file' : 'Choose file'} variant="secondary" size="sm" onClick={() => inputRef.current?.click()} disabled={importing || busy} />
            
                        <input ref={inputRef} type="file" hidden aria-label="Product spreadsheet"
            accept=".xlsx,.xls,.csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
            onChange={onFileChange} disabled={importing || busy} />
                        {file &&
            <span className="ax-list-meta">
                                {file.name} <span>({Math.round(file.size / 1024)} KB)</span>
                            </span>
            }
                        {file && <Button label="Preview rows" variant="primary"
            size="sm" onClick={runPreview} disabled={importing || busy} />


            }
                    </div>
                </Section>

                {preview &&
        <Section title={preview.dryRun === false ? '3. Import result' : '3. Review'} headingLevel={3}>
                        <div className="ax-field-grid vp-upload-stats">
                            <VpUploadStat label="Total" value={preview.totalRows} />
                            <VpUploadStat label="OK" value={preview.successRows} tone={preview.successRows ? 'success' : undefined} />
                            <VpUploadStat label="Errors" value={preview.failedRows} tone={preview.failedRows ? 'danger' : undefined} />
                        </div>
                        {preview.errors?.length > 0 &&
          <div className="vp-error-stack">
                                <div className="vp-error-head">
                                    <strong className="ax-list-title">Errors ({preview.errors.length})</strong>
                                    <Button label="Download report" variant="ghost" size="sm" onClick={downloadErrorReport} />
                                </div>
                                <RecordList
                                  items={preview.errors.slice(0, 30).map((e, i) => ({
                                    id: `err-${e.row}-${i}`,
                                    title: `Row ${e.row}`,
                                    meta: e.message,
                                  }))}
                                />
                                    {preview.errors.length > 30 &&
              <p className="ax-list-meta">
                                            … {preview.errors.length - 30} more in the report.
                                        </p>
              }
                            </div>
          }
                    </Section>
        }
            </div>
        </FormDrawer>);

};

/* ─── Bulk PHOTOS upload drawer ───────────────────────────────────────
   Vendor picks many image files; backend matches each filename to a
   product's vendor_tag_id (scoped to THIS vendor — same tag across
   different vendors does NOT collide). Filename rules surfaced inline
   so vendors know how to name their files. */
const BULK_PHOTO_BATCH_MAX_BYTES = 900 * 1024;
const BULK_PHOTO_BATCH_MAX_FILES = 4;
const BULK_PHOTO_OPTIMIZE_TARGET_BYTES = 700 * 1024;
const BULK_PHOTO_OPTIMIZE_EDGES = [1600, 1400, 1200, 1000, 800];
const BULK_PHOTO_OPTIMIZE_QUALITIES = [0.82, 0.74, 0.66, 0.58, 0.5, 0.42];
const BULK_PHOTO_PREVIEW_LIMIT = 100;
const BULK_PHOTO_ATTACHED_TAG_LIMIT = 80;
const BULK_PHOTO_AUTO_RETRIES = 2;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const bulkPhotoFileKey = (file) => `${file.name}::${file.size}::${file.lastModified}`;

const formatFileSize = (bytes) => {
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = Number(bytes) || 0;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${new Intl.NumberFormat('en-IN', { maximumFractionDigits: value >= 10 ? 0 : 1 }).format(value)} ${units[unit]}`;
};

const bulkPhotoProgressPercent = (progress) => {
  if (!progress) return 0;
  if (progress.phase === 'preparing') {
    return Math.min(100, Math.round((progress.completedFiles || 0) / Math.max(progress.totalFiles || 1, 1) * 100));
  }
  return Math.min(100, Math.round(((progress.completedBytes || 0) + (progress.currentLoadedBytes || 0)) / Math.max(progress.totalBytes || 1, 1) * 100));
};

const isRetryableBulkPhotoError = (err) => {
  if (err?.name === 'CanceledError' || err?.code === 'ERR_CANCELED') return false;
  const status = Number(err?.response?.status);
  if (!status) return true;
  if ([408, 429, 500, 502, 503, 504].includes(status)) return true;
  return false;
};

const buildBulkPhotoBatches = (files) => {
  const batches = [];
  let batch = [];
  let batchBytes = 0;

  for (const file of files) {
    const fileBytes = Number(file.size) || 0;
    const hitsFileCap = batch.length >= BULK_PHOTO_BATCH_MAX_FILES;
    const hitsByteCap = batch.length > 0 && batchBytes + fileBytes > BULK_PHOTO_BATCH_MAX_BYTES;
    if (hitsFileCap || hitsByteCap) {
      batches.push(batch);
      batch = [];
      batchBytes = 0;
    }
    batch.push(file);
    batchBytes += fileBytes;
  }

  if (batch.length) batches.push(batch);
  return batches;
};

const canvasToBlob = (canvas, type, quality) =>
new Promise((resolve) => canvas.toBlob(resolve, type, quality));

const loadPhotoBitmap = async (file) => {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: (ctx, width, height) => ctx.drawImage(bitmap, 0, 0, width, height),
        close: () => bitmap.close?.()
      };
    } catch {
      const bitmap = await createImageBitmap(file);
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: (ctx, width, height) => ctx.drawImage(bitmap, 0, 0, width, height),
        close: () => bitmap.close?.()
      };
    }
  }

  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const node = new Image();
      node.onload = () => resolve(node);
      node.onerror = () => reject(new Error('Could not read image.'));
      node.src = url;
    });
    return {
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      draw: (ctx, width, height) => ctx.drawImage(img, 0, 0, width, height),
      close: () => {}
    };
  } finally {
    URL.revokeObjectURL(url);
  }
};

const optimizedPhotoFileName = (file, mimeType) => {
  const original = String(file?.name || 'photo.jpg');
  const ext = mimeType === 'image/webp' ? '.webp' : '.jpg';
  if (/\.(jpe?g|png|webp)$/i.test(original)) return original;
  return `${original}${ext}`;
};

const optimizeBulkPhotoForUpload = async (file) => {
  if ((Number(file?.size) || 0) <= BULK_PHOTO_OPTIMIZE_TARGET_BYTES) return file;

  const source = await loadPhotoBitmap(file);
  let best = null;
  try {
    for (const edge of BULK_PHOTO_OPTIMIZE_EDGES) {
      const scale = Math.min(1, edge / Math.max(source.width, source.height));
      const width = Math.max(1, Math.round(source.width * scale));
      const height = Math.max(1, Math.round(source.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) throw new Error('Could not prepare image canvas.');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      source.draw(ctx, width, height);

      for (const quality of BULK_PHOTO_OPTIMIZE_QUALITIES) {
        const blob = (await canvasToBlob(canvas, 'image/webp', quality)) || (
        await canvasToBlob(canvas, 'image/jpeg', quality));
        if (!blob) continue;
        if (!best || blob.size < best.size) best = blob;
        if (blob.size <= BULK_PHOTO_OPTIMIZE_TARGET_BYTES) {
          return new File([blob], optimizedPhotoFileName(file, blob.type), {
            type: blob.type || 'image/webp',
            lastModified: file.lastModified || Date.now()
          });
        }
      }
    }
    if (best && best.size < (Number(file?.size) || Infinity)) {
      return new File([best], optimizedPhotoFileName(file, best.type), {
        type: best.type || 'image/webp',
        lastModified: file.lastModified || Date.now()
      });
    }
    return file;
  } finally {
    source.close();
  }
};

const emptyBulkPhotoResult = (totalFiles) => ({
  totalFiles,
  attached: 0,
  alreadyAttached: 0,
  skipped: 0,
  failed: 0,
  unmatched: [],
  attachedByTag: {}
});

const mergeBulkPhotoResult = (target, next) => {
  target.attached += Number(next?.attached) || 0;
  target.alreadyAttached += Number(next?.alreadyAttached) || 0;
  target.skipped += Number(next?.skipped) || 0;
  target.unmatched.push(...(next?.unmatched || []));
  for (const [tag, count] of Object.entries(next?.attachedByTag || {})) {
    target.attachedByTag[tag] = (target.attachedByTag[tag] || 0) + count;
  }
};

const BulkPhotosDialog = ({ open, onClose, onUploaded }) => {
  const [files, setFiles] = useState([]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [progress, setProgress] = useState(null);
  const [failedFiles, setFailedFiles] = useState([]);
  const uploadAbortRef = useRef(null);

  const totalBytes = useMemo(
    () => files.reduce((sum, file) => sum + (Number(file.size) || 0), 0),
    [files]
  );
  const plannedBatches = useMemo(() => buildBulkPhotoBatches(files), [files]);
  const visibleFiles = files.slice(0, BULK_PHOTO_PREVIEW_LIMIT);
  const filePreviewUrls = useMemo(
    () => files.slice(0, BULK_PHOTO_PREVIEW_LIMIT).map((file) => URL.createObjectURL(file)),
    [files]
  );
  useEffect(() => () => {
    filePreviewUrls.forEach((url) => URL.revokeObjectURL(url));
  }, [filePreviewUrls]);

  useEffect(() => {
    if (!open) {
      setFiles([]);
      setResult(null);
      setProgress(null);
      setFailedFiles([]);
      uploadAbortRef.current?.abort();
      uploadAbortRef.current = null;
    }
  }, [open]);

  const onPick = (e) => {
    if (busy) return;
    const picked = Array.from(e.target.files || []);
    const seen = new Set(files.map(bulkPhotoFileKey));
    const valid = [];
    let dropped = 0;

    for (const file of picked) {
      if (!isAcceptedPhotoFile(file)) {
        dropped += 1;
        continue;
      }
      if (!isAllowedPhotoSize(file)) {
        dropped += 1;
        continue;
      }
      const key = bulkPhotoFileKey(file);
      if (seen.has(key)) {
        dropped += 1;
        continue;
      }
      seen.add(key);
      valid.push(file);
    }
    if (!valid.length) {
      toast.error(PHOTO_TYPE_HELP);
    } else {
      setFiles((cur) => [...cur, ...valid]);
      setResult(null);
      setFailedFiles([]);
      if (dropped > 0) {
        toast(`${dropped} file${dropped === 1 ? '' : 's'} skipped. ${PHOTO_TYPE_HELP}`);
      }
    }
    e.target.value = '';
  };

  const removeFile = (idx) => {
    if (busy) return;
    setFiles((cur) => cur.filter((_, i) => i !== idx));
  };

  const stopUpload = () => {
    uploadAbortRef.current?.abort();
  };

  const runUpload = async (uploadFiles = files) => {
    if (!uploadFiles.length || busy) return;
    const aggregate = emptyBulkPhotoResult(uploadFiles.length);
    const controller = new AbortController();
    let completedFiles = 0;
    let batchIndex = 0;

    setFiles(uploadFiles);
    setBusy(true);
    setResult(null);
    setFailedFiles([]);
    uploadAbortRef.current = controller;

    try {
      let batch = [];
      let batchBytes = 0;

      const failRemaining = (remaining, reason) => {
        aggregate.failed += remaining.length;
        aggregate.unmatched.push(...remaining.map((file) => ({
          filename: file.name,
          reason
        })));
        setFiles(remaining);
        setFailedFiles(remaining);
        setResult(aggregate);
        if (aggregate.attached > 0 || aggregate.alreadyAttached > 0) onUploaded?.();
        toast.error(controller.signal.aborted ?
        'Upload stopped. Remaining files were not sent.' :
        `${remaining.length} file${remaining.length === 1 ? '' : 's'} not uploaded. Try remaining files again.`);
      };

      const uploadBatch = async (currentBatch) => {
        if (!currentBatch.length) return { ok: true };
        batchIndex += 1;
        const batchBytes = currentBatch.reduce((sum, file) => sum + (Number(file.size) || 0), 0);
        setProgress({
          phase: 'uploading',
          batchIndex,
          completedFiles,
          completedBytes: 0,
          currentFiles: currentBatch.length,
          currentLoadedBytes: 0,
          totalFiles: uploadFiles.length,
          totalBytes: batchBytes
        });

        let batchDone = false;
        let batchError = null;
        for (let attempt = 0; attempt <= BULK_PHOTO_AUTO_RETRIES; attempt += 1) {
          setProgress((cur) => cur ? {
            ...cur,
            retryAttempt: attempt,
            currentLoadedBytes: 0
          } : cur);
          try {
            const res = await vendorProductApi.bulkPhotos(currentBatch, {
              signal: controller.signal,
              onUploadProgress: (evt) => {
                const loaded = Math.min(Number(evt.loaded) || 0, batchBytes);
                setProgress((cur) => cur ? { ...cur, currentLoadedBytes: loaded } : cur);
              }
            });
            mergeBulkPhotoResult(aggregate, res);
            completedFiles += currentBatch.length;
            batchDone = true;
            break;
          } catch (err) {
            batchError = err;
            if (
            controller.signal.aborted ||
            !isRetryableBulkPhotoError(err) ||
            attempt >= BULK_PHOTO_AUTO_RETRIES)
            {
              break;
            }
            await sleep(1200 * (attempt + 1));
          }
        }

        if (!batchDone) {
          const reason = controller.signal.aborted ?
          'Upload stopped before this file was sent.' :
          getApiErrorMessage(batchError, 'Batch upload failed. Try again.');
          return { ok: false, reason };
        }
        return { ok: true };
      };

      for (let i = 0; i < uploadFiles.length; i += 1) {
        if (controller.signal.aborted) {
          failRemaining([...batch, ...uploadFiles.slice(i)], 'Upload stopped before this file was sent.');
          return;
        }

        setProgress({
          phase: 'preparing',
          completedFiles: i,
          totalFiles: uploadFiles.length
        });

        let prepared;
        try {
          prepared = await optimizeBulkPhotoForUpload(uploadFiles[i]);
        } catch {
          aggregate.failed += 1;
          aggregate.unmatched.push({
            filename: uploadFiles[i].name,
            reason: 'Could not prepare this image. Try a clean JPG, PNG or WEBP file.'
          });
          continue;
        }

        setProgress({
          phase: 'preparing',
          completedFiles: i + 1,
          totalFiles: uploadFiles.length
        });

        if ((Number(prepared.size) || 0) > BULK_PHOTO_BATCH_MAX_BYTES) {
          aggregate.failed += 1;
          aggregate.unmatched.push({
            filename: prepared.name,
            reason: 'Image is still larger than the live upload limit after compression.'
          });
          continue;
        }

        const nextBytes = batchBytes + (Number(prepared.size) || 0);
        const shouldFlush = batch.length > 0 && (
        batch.length >= BULK_PHOTO_BATCH_MAX_FILES || nextBytes > BULK_PHOTO_BATCH_MAX_BYTES);
        if (shouldFlush) {
          const uploaded = await uploadBatch(batch);
          if (!uploaded.ok) {
            failRemaining([...batch, prepared, ...uploadFiles.slice(i + 1)], uploaded.reason);
            return;
          }
          batch = [];
          batchBytes = 0;
        }

        batch.push(prepared);
        batchBytes += Number(prepared.size) || 0;
      }

      if (batch.length) {
        const uploaded = await uploadBatch(batch);
        if (!uploaded.ok) {
          failRemaining(batch, uploaded.reason);
          return;
        }
      }

      setResult(aggregate);
      const savedCount = aggregate.attached + aggregate.alreadyAttached;
      if (savedCount > 0) {
        toast.success(`${savedCount} photo${savedCount === 1 ? '' : 's'} saved.`);
        onUploaded?.();
      }
      if (aggregate.failed > 0 && savedCount === 0 && aggregate.skipped === 0) {
        toast.error(`${aggregate.failed} file${aggregate.failed === 1 ? '' : 's'} not sent. Download the report for details.`);
      } else if (aggregate.failed > 0) {
        toast(`${aggregate.failed} file${aggregate.failed === 1 ? '' : 's'} not sent. Download the report for details.`);
      }
      if (aggregate.skipped > 0 && savedCount === 0) {
        toast.error(`${aggregate.skipped} file${aggregate.skipped === 1 ? '' : 's'} skipped. No matches found.`);
      } else if (aggregate.skipped > 0) {
        toast(`${aggregate.skipped} file${aggregate.skipped === 1 ? '' : 's'} skipped. Download the report for details.`);
      }
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Upload failed.'));
    } finally {
      setBusy(false);
      setProgress(null);
      uploadAbortRef.current = null;
    }
  };

  const downloadErrorReport = () => {
    if (!result?.unmatched?.length) return;
    const lines = ['Filename,Reason', ...result.unmatched.map((e) =>
    `"${String(e.filename).replace(/"/g, '""')}","${String(e.reason).replace(/"/g, '""')}"`)];
    const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;a.download = 'bulk-photos-skipped.csv';
    document.body.appendChild(a);a.click();a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 100);
  };

  const attachedTagEntries = Object.entries(result?.attachedByTag || {});
  const visibleAttachedTags = attachedTagEntries.slice(0, BULK_PHOTO_ATTACHED_TAG_LIMIT);

  return (
    <FormDrawer
      open={open}
      onClose={() => !busy && onClose?.()}
      title="Bulk upload photos"
      sub="Name each image file after its Design Code. We'll match them to your products automatically."
      width={620}
      footer={
      <div className="vp-form-footer">
                    <div className="vp-form-footer-actions">
                        <Button label={
          busy ? 'Stop upload' : result ? 'Close' : 'Cancel'} variant="ghost" onClick={busy ? stopUpload : onClose} />
          
                        {result && failedFiles.length > 0 && <Button label="Retry remaining" variant="secondary"

          onClick={() => runUpload(failedFiles)} disabled={busy} />


          }
                        {!result && files.length > 0 &&
          <Button
            label={
              busy ?
              `${progress?.phase === 'preparing' ? 'Preparing' : 'Uploading'} ${progress?.completedFiles || 0} / ${progress?.totalFiles || files.length}` :
              `Upload ${files.length} file${files.length === 1 ? '' : 's'}`
            }
            variant="primary"
            onClick={() => runUpload()}
            disabled={busy} />

          }
                    </div>
                </div>
      }>
      
            <div className="vp-bulk-body">
                <Section title="How Matching Works" headingLevel={3}>
                    <ul className="vp-match-rules">
                        <li>Filename without extension must equal, or start with, the product's Design Code.</li>
                        <li>Case doesn't matter: <code>ag-001.jpg</code> matches Design Code <code>AG-001</code>.</li>
                        <li>For multiple photos per product, suffix with separator + number: <code>AG-001-2.jpg</code>, <code>AG-001_alt.png</code>, or <code>AG-001 (2).webp</code>.</li>
                        <li>No cap on photos per product. Every match attaches.</li>
                        <li>Same Design Code across different vendors is fine. Matching only looks at your products.</li>
                    </ul>
                </Section>

                {!result &&
        <Section
          title="Pick Images"
          sub="JPG / PNG / WEBP, max 20 MB each. Large selections upload in safe batches."
          headingLevel={3}
          actions={
          <label className={`ax-btn ax-btn-secondary ax-btn-sm${busy ? ' is-disabled' : ''}`}>
                                <IconUpload size={13} />
                                <span>{files.length ? 'Add more' : 'Choose images'}</span>
                                <input type="file" multiple
              accept={PHOTO_INPUT_ACCEPT}
              onChange={onPick}
              disabled={busy}
              className="ax-sr" />
                            </label>
          }>
        
                        {files.length > 0 &&
          <>
                                <div className="ax-list-meta vp-files-meta" aria-live="polite">
                                    <span>{files.length} selected</span>
                                    <span>{formatFileSize(totalBytes)}</span>
                                    <span>{plannedBatches.length} batch{plannedBatches.length === 1 ? '' : 'es'}</span>
                                </div>

                                {progress &&
            <div className="ax-card vp-progress-card" role="status" aria-live="polite" aria-busy="true">
                                        <div className="ax-meter-head">
                                            <span className="ax-list-meta">
                                                {progress.phase === 'preparing' ?
                  'Preparing images' :
                  `Batch ${progress.batchIndex}${progress.batchCount ? ` / ${progress.batchCount}` : ''}`}
                                            </span>
                                            <span className="ax-meter-value">
                                                {progress.phase === 'preparing' ?
                  `${progress.completedFiles} / ${progress.totalFiles} optimized` :
                  progress.retryAttempt > 0 ?
                  `Retry ${progress.retryAttempt} / ${BULK_PHOTO_AUTO_RETRIES}` :
                  `${progress.completedFiles} / ${progress.totalFiles} files sent`}
                                            </span>
                                        </div>
                                        <div className="ax-meter-track">
                                            <span
                  className="ax-meter-fill"
                  style={{ width: `${bulkPhotoProgressPercent(progress)}%` }} />
                                        </div>
                                    </div>
            }

                                <RecordList
                                  items={visibleFiles.map((f, i) => ({
                                    id: `${f.name}-${i}`,
                                    title: (
                                      <span className="ax-avatar-person">
                                        <span className="ax-avatar ax-avatar-md" aria-hidden>
                                          <img src={filePreviewUrls[i]} alt="" />
                                        </span>
                                        <span className="ax-avatar-name" title={f.name}>{f.name}</span>
                                      </span>
                                    ),
                                    meta: formatFileSize(f.size),
                                    actions: (
                                      <Button
                                        label="Remove"
                                        variant="ghost"
                                        size="sm"
                                        onClick={() => removeFile(i)}
                                        disabled={busy}
                                      />
                                    ),
                                  }))}
                                />

                                {files.length > BULK_PHOTO_PREVIEW_LIMIT &&
            <p className="ax-list-meta">
                                        Showing first {BULK_PHOTO_PREVIEW_LIMIT}. All {files.length} selected files will upload.
                                    </p>
            }
                            </>
          }
                    </Section>
        }

                {result &&
        <Section title="Result" headingLevel={3}>
                        <div className="ax-field-grid">
                            <VpUploadStat label="Files" value={result.totalFiles} />
                            <VpUploadStat label="Attached" value={result.attached} />
                            <VpUploadStat label="Already saved" value={result.alreadyAttached || 0} />
                            <VpUploadStat label="Skipped" value={result.skipped} />
                            <VpUploadStat label="Not Sent" value={result.failed || 0} />
                        </div>

                        {attachedTagEntries.length > 0 &&
          <div className="vp-error-stack">
                                <strong className="ax-list-title">Attached By Tag</strong>
                                <div className="vp-files-meta">
                                    {visibleAttachedTags.map(([tag, n]) =>
              <span key={tag} className="ax-list-meta ax-badge-success">
                                            {tag} - {n}
                                        </span>
              )}
                                    {attachedTagEntries.length > BULK_PHOTO_ATTACHED_TAG_LIMIT &&
              <span className="ax-list-meta">
                                            +{attachedTagEntries.length - BULK_PHOTO_ATTACHED_TAG_LIMIT} more
                                        </span>
              }
                                </div>
                            </div>
          }

                        {result.unmatched?.length > 0 &&
          <div className="vp-error-stack">
                                <div className="vp-error-head">
                                    <strong className="ax-list-title">Skipped / Not Sent ({result.unmatched.length})</strong>
                                    <Button label="Download report" variant="ghost" size="sm" onClick={downloadErrorReport} />
                                </div>
                                <RecordList
                                  items={result.unmatched.slice(0, 30).map((e, i) => ({
                                    id: `${e.filename}-${i}`,
                                    title: e.filename,
                                    meta: e.reason,
                                  }))}
                                />
                                    {result.unmatched.length > 30 &&
              <p className="ax-list-meta">
                                            ... {result.unmatched.length - 30} more in the report.
                                        </p>
              }
                            </div>
          }
                    </Section>
        }
            </div>
        </FormDrawer>);

};


const VpUploadStat = ({ label, value }) =>
  <Stat
    label={label}
    value={value == null || value === '' ? null : fullN(Number(value))}
    missing={value == null || value === '' ? 'No data' : null}
  />;


export default VendorMyProducts;
