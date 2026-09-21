/* Customer References — the showroom referral register.
 *
 * Every walk-in reference an RSO logs (via n8n, the Excel import or the
 * in-app form): which showroom, which RSO, who gave the reference, and the
 * referred customer + mobile. Decision numbers first (KPIs), then showroom +
 * RSO breakdowns, then the full searchable/paginated register.
 *
 * Data: /customer-references/overview + /customer-references (paged),
 * branch-scoped server-side.
 *
 * States (AGENTS rules 8, 12, 28; owner decision OQ-18 — sections load
 * independently):
 *   • KPI row, showroom breakdown and RSO leaderboard render from the
 *     overview query ONLY: skeleton while pending, '—' for any unknown
 *     value. When that one request fails (owner answer U093) the page shows
 *     ONE error with ONE "Try again" above the sections, and each of the
 *     three reads "Unavailable" instead of repeating it. A loaded register
 *     never makes the KPIs read '0'.
 *   • The register renders from the list query inside AppDataTable
 *     (skeleton / error / empty in the same container, cards on phones).
 *   • Load failures are inline only — no duplicate toasts.
 *
 * Showroom filter (W5-07, W9-02 follow-up 9): the options come from the
 * overview's showroom_options — every active showroom in the viewer's scope,
 * including one with no reference in the window. Only when that roster read
 * failed (showroom_options null, status 'unavailable') does the picker fall
 * back to the window's byShowroom rows, and it then says the list may be
 * incomplete.
 *
 * Masked mobiles (W9-02, owner decision OQ-05): a viewer below manager gets
 * rows with contact_masked: true and referred_mobile '******' plus the last
 * 4 digits. The table, the phone card and the CSV label such a value as
 * masked, and the register says search needs the full 10-digit number.
 * Styles: styles/crm-pages.css (.crx).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { customerReferenceApi } from '../../api/customerReference.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { toReportCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';
import {
    SectionCard as Section, AppSearchBar, AppButton, AppInput, AppDropdown,
    AppDataTable, AppFilterBar, MobileDataCard, PageContainer,
} from '../../components/shared/index.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { useClientPager } from '../../components/shared/useClientPager.js';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { BulkUploadDialog } from '../../components/ui/BulkUploadDialog.jsx';
import {
    IconDownload, IconSend, IconStore, IconUsers, IconCard,
    IconPlus, IconCheck, IconX, IconUpload,
} from '../../components/ui/Icons.jsx';
import {
    CrmToolbar, CrmKpiCard, CrmErrorBanner, CrmBreakdown,
    RsoCell, SoftChip, TONES,
    todayYMD, fmtN, fmtMaybe, formatDate, safePct, isKnownNumber,
} from './components/CrmShared.jsx';
/* OB-23: the one reachability rule, mirrored for the browser and proved
   equal to the backend module by web/test/mobile-identity-parity.test.mjs. */
import { mobileReachabilityError, normaliseMobile } from '../../utils/mobileIdentity.js';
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

/* Add-Reference form wiring: the footer Save button sits outside the <form>
   (drawer footer), so it submits through the form attribute; invalid submit
   focuses the first field (in this order) that carries an error. */
const ADD_FORM_ID = 'cref-add-form';
const FIELD_IDS = {
    showroom:      'cref-add-showroom',
    emp_code:      'cref-add-rso',
    referrer:      'cref-add-referrer',
    referred_name: 'cref-add-referred-name',
    mobile:        'cref-add-mobile',
};
const FIELD_ORDER = ['showroom', 'emp_code', 'referrer', 'referred_name', 'mobile'];

const dateText = (value) => (value ? formatDate(String(value).slice(0, 10)) : '—');

/* The overview sections when its one request failed (U093): the page shows
   one error with "Try again" above them, so each section only says this. */
const OVERVIEW_UNAVAILABLE = 'Unavailable';
const UNAVAILABLE_TEXT = 'Unavailable because the reference totals did not load. Use Try again above.';

/* Masked mobile (OQ-05): the server masks the value and flags the row; the
   page only labels it, so '******5678' never reads as a broken number. */
const MASKED_MOBILE_NOTE = 'Mobile masked for your role';
const isMaskedRow = (row) => row?.contact_masked === true;
const ReferredMobile = ({ row, empty = '—' }) => {
    if (!row?.referred_mobile) return <span className="crx-mono">{empty}</span>;
    if (!isMaskedRow(row)) return <span className="crx-mono">{row.referred_mobile}</span>;
    return (
        <span className="sov-entity cref-masked-mobile" title={MASKED_MOBILE_NOTE}>
            <span className="crx-mono">{row.referred_mobile}</span>
            <SoftChip title={MASKED_MOBILE_NOTE}>Masked</SoftChip>
            <span className="sr-only"> for your role</span>
        </span>
    );
};

/* What the form may refuse before it asks the server.
   OB-23 (owner decision 20-Sep-2026): the "is this number reachable" half used
   to be a hand-written Indian-mobile pattern here - one of three divergent
   copies of that rule. It comes from web/src/utils/mobileIdentity.js, the browser
   mirror of backend/src/services/mobileIdentity.service.js, which a parity
   test executes against the backend module so the two cannot drift. It
   refuses a placeholder (9999999999) and a straight run (1234567890) too:
   nobody can be called on either.
   The repeated-digit rule stays here and stays SEPARATE: it is the Data Fill
   Rate rule (owner 2026-06-13, crm.valid_mobile), which the referral register
   also applies, and it must never be folded into reachability.
   IT COUNTS OVER THE NORMALISED NUMBER, exactly as the server does:
   customer_reference.ingest_referral() sets v_mobile := right(digits, 10) and
   only then calls crm.valid_mobile(v_mobile). Counting over the raw digits
   instead made the two disagree - '+91 9999911111' has six 9s across its
   twelve digits but only five across the ten the server judges, so the form
   refused a number the server accepts.
   Returns '' when valid, else the reason to show under the field. */
const mobileFormatError = (raw) => {
    const reachability = mobileReachabilityError(raw);
    if (reachability) return reachability;
    const d = normaliseMobile(raw) ?? String(raw || '').replace(/\D/g, '');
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
    const totals = overview?.totals ?? null;
    /* One failed overview request (owner answer U093, 19-Sep-2026): ONE
       page-level error with ONE "Try again" above the sections, and the
       totals, showroom breakdown and RSO leaderboard each read "Unavailable"
       instead of repeating the error. The register has its own request. */
    const overviewFailed = Boolean(overviewQ.error);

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

    const refreshAll = () => {
        listQ.refetch();
        overviewQ.refetch();
    };

    const rows = data?.rows || [];
    const total = data && isKnownNumber(data.total) ? Number(data.total) : 0;
    const totalPages = total > 0 ? Math.max(1, Math.ceil(total / PAGINATION_PAGE_SIZE)) : 0;

    useEffect(() => {
        if (!data || listQ.isFetching) return;
        const responsePage = Math.max(1, Math.trunc(Number(data.page) || page));
        const nextPage = Math.min(responsePage, totalPages || 1);
        if (page !== nextPage) setPage(nextPage);
    }, [data, listQ.isFetching, page, totalPages]);

    /* % = share of TOTAL references (bars sum to ~100% → a real distribution),
       not % of the biggest showroom. A row without a numeric count is shown
       as '—' and left out of the denominator. */
    const showroomBars = useMemo(() => {
        const list = Array.isArray(overview?.byShowroom) ? overview.byShowroom : [];
        const sum = list.reduce((a, s) => (isKnownNumber(s.references_count) ? a + Number(s.references_count) : a), 0);
        return list.map((s) => {
            const share = isKnownNumber(s.references_count) && sum > 0 ? safePct(s.references_count, sum) : null;
            return {
                key: s.branch_id,
                label: s.showroom_code,
                value: fmtMaybe(s.references_count),
                pct: share,
                tone: TONES.indigo,
                meta: `${fmtMaybe(s.rso_count)} RSO`,
                title: `${s.showroom_name || s.showroom_code}: ${fmtMaybe(s.references_count)} references · ${share == null ? '—' : `${share}%`} of total · ${fmtMaybe(s.rso_count)} RSOs`,
            };
        });
    }, [overview]);

    /* Showroom filter options — the overview's showroom_options: every active
       showroom in the viewer's scope, including one with no reference in this
       window. Only when that roster read failed (null) does the picker fall
       back to the showrooms that have references in the window, and it says
       so. */
    const rosterOptions = Array.isArray(overview?.showroom_options) ? overview.showroom_options : null;
    const showroomRosterPartial = Boolean(overview) && rosterOptions === null;
    const filterShowrooms = useMemo(
        () => (rosterOptions ?? (Array.isArray(overview?.byShowroom) ? overview.byShowroom : []))
            .map((s) => ({ id: String(s.branch_id), code: s.showroom_code, name: s.showroom_name || '' })),
        [rosterOptions, overview],
    );
    const shopFilterOptions = useMemo(
        () => [{ value: '', label: 'All showrooms' },
               ...filterShowrooms.map((s) => ({
                   value: s.id,
                   label: s.code,
                   hint: s.name && s.name !== s.code ? s.name : undefined,
               }))],
        [filterShowrooms],
    );
    /* A branchId from the URL may name a showroom closed since (it is not in
       the active roster); its historical label still comes from byShowroom. */
    const branchLabel = filterShowrooms.find((s) => s.id === branchId)?.code
        || (Array.isArray(overview?.byShowroom) ? overview.byShowroom : [])
            .find((s) => String(s.branch_id) === branchId)?.showroom_code
        || (branchId ? `#${branchId}` : '');
    const showShopFilter = overviewQ.loading || Boolean(overviewQ.error) || showroomRosterPartial
        || filterShowrooms.length > 1 || Boolean(branchId);

    /* Masked viewer (OQ-05): rows carry contact_masked. Remembered once seen,
       so a search that matches nothing still explains the full-number rule. */
    const [contactMasked, setContactMasked] = useState(false);
    useEffect(() => {
        if (!contactMasked && rows.some(isMaskedRow)) setContactMasked(true);
    }, [rows, contactMasked]);

    const activeFilters = [
        q.trim() ? { key: 'q', label: `Search: ${q.trim()}`, onRemove: () => setQ('') } : null,
        branchId ? { key: 'branch', label: `Showroom: ${branchLabel}`, onRemove: () => setBranchId('') } : null,
    ].filter(Boolean);
    const resetFilters = () => { setQ(''); setBranchId(''); };

    /* RSO leaderboard — searchable + paginated client-side (overview returns
       the full RSO array; it grows to 200+, so search + page it). */
    const rsoLeader = useClientPager(Array.isArray(overview?.byRso) ? overview.byRso : [], {
        searchKeys: ['rso_name', 'rso_emp_code', 'showroom_code'],
    });

    /* Export ALL rows in the current date range + filters in canonical
       fixed-size pages so a server-side page cap cannot truncate the CSV.
       One export sequence at a time: the ref blocks a second click that lands
       before React re-renders the button as busy. */
    const [exporting, setExporting] = useState(false);
    const exportingRef = useRef(false);
    const exportCsv = async () => {
        if (exportingRef.current || !data || !total) return;
        exportingRef.current = true;
        setExporting(true);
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
                { key: 'showroom_code',  label: 'Showroom', text: true },
                { key: 'rso_emp_code',   label: 'RSO Emp Code', text: true },
                { key: 'rso_name',       label: 'RSO Name' },
                { key: 'referrer_name',  label: 'Referred By' },
                { key: 'referred_name',  label: 'Referred Customer' },
                {
                    key: 'referred_mobile', label: 'Mobile', text: true,
                    format: (value, row) => (value && isMaskedRow(row) ? `${value} (masked)` : value),
                },
            ];
            const exportMasked = allRows.some(isMaskedRow);
            const meta = {
                report: 'Customer references register',
                scope: 'References within your access',
                filters: [
                    ['From', from], ['To', to],
                    ['Showroom', branchId ? branchLabel : 'All showrooms'],
                    ['Search', qDebounced || 'None'],
                ],
                dateBasis: 'Reference date in the chosen India calendar window, end day inclusive',
                coverage: 'References logged through the form, the Excel import and the automated intake',
                notes: [
                    ['Contacts', exportMasked
                        ? 'Mobile masked for your role (****** plus the last 4 digits)'
                        : 'Mobile in full for your role'],
                ],
            };
            downloadCsv(`customer-references-${from}-to-${to}.csv`, toReportCsv(meta, allRows, cols));
            toast.success(`${allRows.length} rows downloaded.`, { id: tid });
        } catch (e) {
            toast.error(getApiErrorMessage(e, 'Could not prepare download.'), { id: tid });
        } finally {
            exportingRef.current = false;
            setExporting(false);
        }
    };

    /* ── Add-Reference drawer (in-app form → ingest_referral) ───────── */
    const [drawerOpen, setDrawerOpen] = useState(false);
    const [opts, setOpts]   = useState(null);     // { showrooms, rsos }
    const [optsLoading, setOptsLoading] = useState(false);
    const [optsError, setOptsError] = useState('');
    const optsRequestRef = useRef(0);
    const [form, setForm]   = useState(emptyForm);
    const [saving, setSaving] = useState(false);
    const [attempted, setAttempted] = useState(false);

    const [mobileDup, setMobileDup] = useState(null);   // null | { exists, existing }
    const [mobileCheckError, setMobileCheckError] = useState(false);

    const loadFormOptions = useCallback(() => {
        const requestId = optsRequestRef.current + 1;
        optsRequestRef.current = requestId;
        setOptsLoading(true);
        setOptsError('');
        customerReferenceApi.formOptions()
            .then((result) => {
                if (optsRequestRef.current === requestId) setOpts(result);
            })
            .catch((e) => {
                if (optsRequestRef.current === requestId) {
                    setOptsError(getApiErrorMessage(e, 'Could not load the showroom and RSO lists.'));
                }
            })
            .finally(() => {
                if (optsRequestRef.current === requestId) setOptsLoading(false);
            });
    }, []);

    const openDrawer = () => {
        setForm(emptyForm());
        setAttempted(false);
        setMobileDup(null);
        setMobileCheckError(false);
        setDrawerOpen(true);
        if (!opts && !optsLoading) loadFormOptions();
    };
    const closeDrawer = () => setDrawerOpen(false);

    /* Live "already a reference?" check — debounced on the mobile field so
       the RSO sees the duplicate BEFORE filling/submitting (owner rule:
       a number that's already referred must not be submitted again). A failed
       check is surfaced as a hint; the server still verifies on save. */
    useEffect(() => {
        if (!drawerOpen) return undefined;
        const digits = (form.mobile || '').replace(/\D/g, '');
        setMobileDup(null);
        setMobileCheckError(false);
        // Only ask the server once the number is a VALID Indian mobile —
        // no point dup-checking a malformed number.
        if (mobileFormatError(digits)) return undefined;
        let alive = true;
        const id = setTimeout(() => {
            customerReferenceApi.checkMobile(digits)
                .then((r) => { if (alive) { setMobileDup(r); setMobileCheckError(false); } })
                .catch(() => { if (alive) { setMobileDup(null); setMobileCheckError(true); } });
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

    /* Unsaved-change guard: typed text, or a showroom / RSO the user picked
       (the single-option auto-selection above is not a user edit). */
    const autoShowroom = showroomOptions.length === 1 ? showroomOptions[0].value : '';
    const autoRso = form.showroom && rsoOptions.length === 1 ? rsoOptions[0].value : '';
    const isDirty = drawerOpen && Boolean(
        form.referrer.trim() || form.referred_name.trim() || form.mobile.trim()
        || (form.showroom && form.showroom !== autoShowroom)
        || (form.emp_code && form.emp_code !== autoRso),
    );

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
    const mobileHint = mobileShownError
        ? undefined
        : mobileCheckError
            ? 'Could not check for duplicates — it will be verified on save.'
            : mobileIsFresh ? 'Number is new — not referred yet.' : undefined;
    const showErr = (k) => (attempted ? formErrors[k] : '');

    const submitReferral = async (e) => {
        e?.preventDefault?.();
        if (saving) return;
        setAttempted(true);
        if (!isValid) {
            const firstInvalid = FIELD_ORDER.find((k) => formErrors[k]);
            if (firstInvalid) {
                window.requestAnimationFrame(() => {
                    document.getElementById(FIELD_IDS[firstInvalid])?.focus({ preventScroll: false });
                });
            }
            return;
        }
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

    const leaderColumns = [
        { key: 'rso_name', label: 'RSO', render: (r) => <RsoCell name={r.rso_name} empCode={r.rso_emp_code} /> },
        { key: 'showroom_code', label: 'Showroom', render: (r) => <span className="sov-code">{r.showroom_code || '—'}</span> },
        { key: 'references_count', label: 'References', align: 'right', render: (r) => <span className="crx-count">{fmtMaybe(r.references_count)}</span> },
    ];

    const registerColumns = [
        { key: 'ref_date', label: 'Date', render: (r) => <span className="crx-date">{dateText(r.ref_date)}</span> },
        { key: 'showroom_code', label: 'Showroom', render: (r) => <span className="sov-code">{r.showroom_code || '—'}</span> },
        { key: 'rso_name', label: 'RSO', render: (r) => <RsoCell name={r.rso_name} empCode={r.rso_emp_code} /> },
        { key: 'referrer_name', label: 'Referred by', render: (r) => <span className="sov-entity__name">{r.referrer_name || '—'}</span> },
        { key: 'referred_name', label: 'Referred customer', render: (r) => <span className="sov-entity__name">{r.referred_name || '—'}</span> },
        { key: 'referred_mobile', label: 'Mobile', render: (r) => <ReferredMobile row={r} /> },
    ];

    const registerEmpty = qDebounced
        ? {
            message: `Nothing matches “${qDebounced}” between ${formatDate(from)} and ${formatDate(to)}.`,
            action: <AppButton variant="secondary" size="sm" onClick={() => setQ('')}>Clear search</AppButton>,
        }
        : branchId
            ? {
                message: 'This showroom has no references in the selected dates.',
                action: <AppButton variant="secondary" size="sm" onClick={() => setBranchId('')}>Show all showrooms</AppButton>,
            }
            : { message: 'Widen the date range, or add a reference.', action: null };

    return (
        <PageContainer as="div" className="page crx cref-page">

            <CrmToolbar
                from={from} to={to} onFrom={setFrom} onTo={setTo}
                onRefresh={refreshAll} busy={busy || overviewQ.isFetching}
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
                            onClick={exportCsv}
                            loading={exporting}
                            disabled={!data || !total}
                            icon={<IconDownload size={13} />}
                        >
                            {exporting ? 'Exporting…' : 'Export CSV'}
                        </AppButton>
                    </>
                }
            />

            {/* ── The one overview error (U093): above the sections, one retry ── */}
            {overviewFailed && (
                <CrmErrorBanner
                    className="cref-overview-error"
                    title="Reference totals could not load"
                    message="The totals, showroom breakdown and RSO leaderboard are unavailable. The register below is unaffected."
                    onRetry={() => overviewQ.refetch()}
                    retrying={overviewQ.isFetching}
                />
            )}

            {/* ── KPI row — overview only: skeleton · values/'—' · Unavailable ── */}
            <section className="crx-kpi-slot" aria-label="Reference totals" aria-busy={overviewQ.loading || undefined}>
                <div className="sov-kpis">
                    <CrmKpiCard
                        loading={overviewQ.loading}
                        accent="indigo" icon={<IconSend size={16} />}
                        label="Total References"
                        value={overviewFailed ? OVERVIEW_UNAVAILABLE : fmtMaybe(totals?.total)}
                        sub={overviewFailed ? undefined : `${fmtMaybe(totals?.unique_mobiles)} unique numbers`}
                    />
                    <CrmKpiCard
                        loading={overviewQ.loading}
                        accent="violet" icon={<IconStore size={16} />}
                        label="Showrooms"
                        value={overviewFailed ? OVERVIEW_UNAVAILABLE : fmtMaybe(totals?.showrooms)}
                        sub={overviewFailed ? undefined : 'contributing references'}
                    />
                    <CrmKpiCard
                        loading={overviewQ.loading}
                        accent="sky" icon={<IconUsers size={16} />}
                        label="Active RSOs"
                        value={overviewFailed ? OVERVIEW_UNAVAILABLE : fmtMaybe(totals?.rsos)}
                        sub={overviewFailed ? undefined : 'logged at least one'}
                    />
                    <CrmKpiCard
                        loading={overviewQ.loading}
                        accent="emerald" icon={<IconCard size={16} />}
                        label="Unique Mobiles"
                        value={overviewFailed ? OVERVIEW_UNAVAILABLE : fmtMaybe(totals?.unique_mobiles)}
                        sub={overviewFailed ? undefined : 'distinct referred customers'}
                    />
                </div>
            </section>

            {/* ── Showroom breakdown — searchable + paginated (5→200 showrooms) ── */}
            <CrmBreakdown
                id="cref-showrooms"
                title="Showroom-wise"
                sub={overviewFailed ? OVERVIEW_UNAVAILABLE : overview ? `${fmtN(showroomBars.length)} showrooms` : '—'}
                rows={overviewFailed ? [] : showroomBars}
                searchable
                searchPlaceholder="Search showroom…"
                unavailable={overviewFailed}
                unavailableText={UNAVAILABLE_TEXT}
                emptyText="No references in this window."
                loading={overviewQ.loading}
            />

            {/* ── RSO leaderboard — searchable + paginated (200+ RSOs) ── */}
            <Section
                id="cref-rsos"
                title="RSO Leaderboard"
                sub={overviewFailed ? OVERVIEW_UNAVAILABLE : rsoLeader.qx
                    ? `${rsoLeader.filtered.length} of ${rsoLeader.total} matching “${rsoLeader.q}”`
                    : overview
                        ? `${fmtN(rsoLeader.total)} RSOs · most references first`
                        : '—'}
                defaultOpen
                right={!overviewFailed && rsoLeader.total > 0 ? (
                    <div className="crx-tools">
                        <AppSearchBar
                            value={rsoLeader.q} onChange={rsoLeader.setQ}
                            placeholder="Search RSO…" ariaLabel="Search RSO leaderboard"
                        />
                    </div>
                ) : undefined}
            >
                <AppDataTable
                    caption="RSO leaderboard"
                    className="cref-leaderboard"
                    columns={leaderColumns}
                    rows={overviewFailed ? [] : rsoLeader.pageRows}
                    getRowId={(r) => `${r.rso_emp_code}-${r.showroom_code}`}
                    loading={overviewQ.loading}
                    refreshing={overviewQ.isFetching && Boolean(overview)}
                    emptyTitle={overviewFailed ? OVERVIEW_UNAVAILABLE : rsoLeader.qx ? 'No matching RSO' : 'No RSO activity in this window'}
                    emptyMessage={overviewFailed ? UNAVAILABLE_TEXT : rsoLeader.qx
                        ? `No RSO matches “${rsoLeader.q}”.`
                        : 'RSOs appear here once references are logged in this date window.'}
                    emptyAction={!overviewFailed && rsoLeader.qx
                        ? <AppButton variant="secondary" size="sm" onClick={() => rsoLeader.setQ('')}>Clear search</AppButton>
                        : null}
                    pagination={{
                        page: rsoLeader.page,
                        pageCount: !overviewFailed && rsoLeader.filteredTotal ? rsoLeader.pages : 0,
                        totalRecords: overviewFailed ? 0 : rsoLeader.filteredTotal,
                        onChange: rsoLeader.setPage,
                        ariaLabel: 'RSO leaderboard pagination',
                    }}
                    mobileCard={(r) => (
                        <MobileDataCard
                            title={<RsoCell name={r.rso_name} empCode={r.rso_emp_code} />}
                            meta={r.showroom_code || 'Showroom unavailable'}
                            fields={[{ key: 'references', label: 'References', value: fmtMaybe(r.references_count) }]}
                        />
                    )}
                />
            </Section>

            {/* ── Full register ── */}
            <Section
                id="cref-list"
                title="All References"
                sub={data
                    ? `${fmtN(total)} references${qDebounced ? ` · matching “${qDebounced}”` : ''}`
                    : (err ? 'Data unavailable' : 'Loading references…')}
                defaultOpen
            >
                <AppFilterBar
                    className="crx-register-filters"
                    activeFilters={activeFilters}
                    onReset={resetFilters}
                    onApply={() => setPage(1)}
                    mobileTitle="Reference filters"
                >
                    <AppSearchBar
                        value={q} onChange={setQ}
                        className="crx-register-search"
                        placeholder={contactMasked
                            ? 'Search customer, referrer, RSO or full 10-digit mobile…'
                            : 'Search customer, referrer, mobile or RSO…'}
                        ariaLabel="Search references"
                    />
                    {showShopFilter && (
                        <AppDropdown
                            label="Showroom"
                            value={branchId}
                            onChange={setBranchId}
                            options={shopFilterOptions}
                            allowClear={false}
                            loading={overviewQ.loading}
                            disabled={Boolean(overviewQ.error) && !branchId}
                            placeholder={overviewQ.loading
                                ? 'Loading showrooms…'
                                : overviewQ.error ? 'Showroom list unavailable' : 'All showrooms'}
                        />
                    )}
                </AppFilterBar>
                {showroomRosterPartial && (
                    <p className="crx-register-note" role="status">
                        The showroom list could not load in full; the filter shows only showrooms with references in these dates and may be incomplete.
                    </p>
                )}
                {contactMasked && (
                    <p className="crx-register-note" role="note">
                        Mobile numbers are masked for your role. To find a customer by mobile, search the full 10-digit number.
                    </p>
                )}
                {listQ.backgroundError && (
                    <p className="crx-register-note" role="status">Refresh failed. Previously loaded references remain visible.</p>
                )}
                <AppDataTable
                    caption="Customer references"
                    className="cref-register"
                    columns={registerColumns}
                    rows={rows}
                    getRowId={(r, index) => r.id ?? index}
                    loading={listQ.loading}
                    refreshing={busy && Boolean(data)}
                    error={err ? 'References could not load.' : null}
                    onRetry={listQ.refetch}
                    emptyTitle="No references in this window"
                    emptyMessage={registerEmpty.message}
                    emptyAction={registerEmpty.action}
                    pagination={{
                        page,
                        pageCount: data ? totalPages : 0,
                        totalRecords: data ? total : 0,
                        onChange: setPage,
                        loading: busy,
                        ariaLabel: 'Customer references pagination',
                    }}
                    mobileCard={(r) => (
                        <MobileDataCard
                            title={r.referred_name || '—'}
                            meta={<ReferredMobile row={r} empty="No mobile" />}
                            fields={[
                                { key: 'date', label: 'Date', value: dateText(r.ref_date) },
                                { key: 'showroom', label: 'Showroom', value: r.showroom_code || '—' },
                                { key: 'rso', label: 'RSO', value: <RsoCell name={r.rso_name} empCode={r.rso_emp_code} /> },
                                { key: 'referrer', label: 'Referred by', value: r.referrer_name || '—' },
                            ]}
                        />
                    )}
                />
            </Section>

            {/* ── Add-Reference drawer ── */}
            <FormDrawer
                open={drawerOpen}
                title="Add Reference"
                sub="Log a walk-in customer reference."
                onClose={closeDrawer}
                busy={saving}
                isDirty={isDirty}
                discardTitle="Discard this reference?"
                discardMessage="The reference details you entered have not been saved. Discard them and close the form?"
                discardConfirmLabel="Discard"
                width={460}
                footer={({ requestClose }) => (
                    <div className="entity-form-foot">
                        {attempted && !isValid && (
                            <span className="entity-form-foot__hint" role="status">
                                Fix the highlighted fields to save.
                            </span>
                        )}
                        <div className="entity-form-foot__actions">
                            <AppButton variant="ghost" size="md" onClick={requestClose}
                                       disabled={saving} icon={<IconX size={13} />}>
                                Cancel
                            </AppButton>
                            <AppButton variant="primary" size="md" type="submit" form={ADD_FORM_ID}
                                       loading={saving} icon={<IconCheck size={13} />}>
                                {saving ? 'Saving…' : 'Save Reference'}
                            </AppButton>
                        </div>
                    </div>
                )}
            >
                <form id={ADD_FORM_ID} onSubmit={submitReferral} className="drawer-form" noValidate>
                    {optsError && (
                        <CrmErrorBanner
                            title="Showroom and RSO lists unavailable"
                            message={optsError}
                            onRetry={loadFormOptions}
                            retrying={optsLoading}
                        />
                    )}
                    <AppDropdown
                        id={FIELD_IDS.showroom}
                        label="Showroom" required
                        value={form.showroom}
                        onChange={setField('showroom')}
                        options={showroomOptions}
                        loading={optsLoading}
                        disabled={!opts}
                        placeholder={opts
                            ? 'Select showroom…'
                            : optsError ? 'Could not load showrooms' : 'Loading showrooms…'}
                        error={showErr('showroom')}
                    />
                    <AppDropdown
                        id={FIELD_IDS.emp_code}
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
                        id={FIELD_IDS.referrer}
                        label="Who gave the reference?" required
                        value={form.referrer}
                        onChange={setField('referrer')}
                        error={showErr('referrer')}
                        placeholder="Referrer name"
                        autoComplete="off"
                    />
                    <AppInput
                        id={FIELD_IDS.referred_name}
                        label="Referred customer name" required
                        value={form.referred_name}
                        onChange={setField('referred_name')}
                        error={showErr('referred_name')}
                        placeholder="Customer name"
                        autoComplete="off"
                    />
                    <AppInput
                        id={FIELD_IDS.mobile}
                        label="Referred customer mobile" required type="tel"
                        value={form.mobile}
                        onChange={setField('mobile')}
                        error={mobileShownError}
                        hint={mobileHint}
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
        </PageContainer>
    );
}
