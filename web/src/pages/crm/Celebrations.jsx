/* Celebrations — birthday & anniversary wishing register (v2, combined).
 *
 * ONE list (no birthday/anniversary toggle): each row is a customer's
 * celebration DAY. If a customer's birthday AND anniversary fall on the same
 * day they appear together → one call to wish both. CRM staff tap-to-call,
 * set the call status, correct a wrong date (override + exportable to fix the
 * source), and upload a celebration photo (PostgreSQL BYTEA).
 *
 * Access: all staff — RSO sees own customers, manager own branch, admin all
 * (enforced server-side). Reuses the .crx shared pieces. Styles: crm-pages.css.
 */

import { AppDatePicker } from '../../components/shared/AppDatePicker.jsx';
import { AppInput } from '../../components/shared/AppInput.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { celebrationsApi } from '../../api/celebrations.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { toCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';
import {
    BrandLoader, SectionCard as Section, AppPagination, AppSearchBar, AppButton,
    AppDropdown, AppFilterBar, AppTextarea,
} from '../../components/shared/index.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import {
    IconCake, IconHeart, IconPhone, IconImage, IconUpload, IconCheck, IconX,
    IconCheckCircle, IconRefresh, IconEdit, IconDownload, IconLock,
} from '../../components/ui/Icons.jsx';
import {
    CrmKpiCard, CrmErrorBanner, CrmEmptyState, CrmBreakdown, RsoCell, TONES, todayYMD, fmtN, safePct, formatDate,
} from './components/CrmShared.jsx';
import '../../styles/crm-pages.css';

const firstOfMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`; };
const lastOfMonth  = () => {
    const d = new Date(); const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
};

/* Past-month lock — call status / celebrated / photo can only be changed in the
   celebration's OWN month (IST, matches the server guard). In July a June row
   is frozen (view-only). */
const currentMonthIST = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
const isLockedMonth = (ymd) => !!ymd && String(ymd).slice(0, 7) < currentMonthIST();

const STATUS_OPTS = [
    { value: 'pending',      label: 'Pending' },
    { value: 'wished',       label: 'Wished' },
    { value: 'no_answer',    label: 'No answer' },
    { value: 'wrong_number', label: 'Wrong number' },
    { value: 'wrong_date',   label: 'Wrong DOB/DOA' },
    { value: 'skip',         label: 'Skip' },
];

const CALL_STATUS_FILTER_OPTS = [
    { value: '', label: 'All call statuses' },
    ...STATUS_OPTS,
];

const PHOTO_FILTER_OPTS = [
    { value: '',    label: 'All photo statuses' },
    { value: 'yes', label: 'Photo submitted' },
    { value: 'no',  label: 'Photo not submitted' },
];

const ageText = (o) =>
    (o.turning > 0 && o.turning < 130)
        ? (o.type === 'anniversary' ? `${o.turning} yr` : `turns ${o.turning}`)
        : (o.type === 'anniversary' ? 'Anniv' : 'B’day');

/* Auth-scoped photo → object URL; revoked on unmount. */
function CelebPhoto({ id, className, onClick, alt = 'Celebration photo' }) {
    const [url, setUrl] = useState(null);
    /* The catch was empty, so a failed photo fetch left the shimmering
       `--loading` placeholder on screen forever — an infinite spinner, which
       STATE_PATTERNS forbids. Show a static, labelled placeholder instead, with
       a retry (bumping `nonce` re-runs the effect). */
    const [failed, setFailed] = useState(false);
    const [nonce, setNonce] = useState(0);
    useEffect(() => {
        let alive = true; let made = null;
        setFailed(false);
        celebrationsApi.photoObjectUrl(id)
            .then((u) => { if (alive) { setUrl(u); made = u; } else URL.revokeObjectURL(u); })
            .catch(() => { if (alive) setFailed(true); });
        return () => { alive = false; if (made) URL.revokeObjectURL(made); };
    }, [id, nonce]);
    if (failed) {
        return (
            <button
                type="button"
                className={`celeb-thumb celeb-thumb--failed ${className || ''}`}
                title="Photo could not be loaded. Select to try again."
                aria-label="Photo could not be loaded. Try again."
                onClick={(event) => { event.stopPropagation(); setNonce((n) => n + 1); }}
            >
                <span aria-hidden>!</span>
            </button>
        );
    }
    if (!url) return <span className={`celeb-thumb celeb-thumb--loading ${className || ''}`} aria-hidden />;
    return <img src={url} alt={alt} className={`celeb-thumb ${className || ''}`} onClick={onClick} />;
}

export default function Celebrations() {
    usePageHeaderSet({
        label: 'CRM',
        title: 'Celebrations',
        tag: 'Birthdays & anniversaries — call to wish, track, and celebrate.',
    });
    const { user } = useAuth(); // staff-only via the route; data scoped server-side
    const location = useLocation();
    const navigate = useNavigate();
    const customerReturn = typeof location.state?.from === 'string' && location.state.from.startsWith('/crm/customer/')
        ? location.state.from : null;
    /* RSO ('user') may VIEW their own customers + set call status / mark celebration
       / add photo. Correcting a wrong date + the Data Issues analysis = manager+. */
    const canManage = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager'].includes(user?.role);

    const [sp, setSp] = useSearchParams();
    const [from, setFrom] = useState(sp.get('from') || todayYMD());
    const [to,   setTo]   = useState(sp.get('to')   || todayYMD());
    const [customPeriod, setCustomPeriod] = useState(false);
    const [q, setQ] = useState(sp.get('q') || '');
    const [qDeb, setQDeb] = useState(q.trim());
    const [branchId, setBranchId] = useState(sp.get('branchId') || '');
    const [custId, setCustId] = useState(sp.get('custId') || '');
    const [rso, setRso] = useState(() => {
        const value = sp.get('rso') || '';
        return value === 'unassigned' || /^[1-9]\d*$/.test(value) ? value : '';
    });
    const [callStatus, setCallStatus] = useState(() => {
        const value = sp.get('callStatus') || '';
        return STATUS_OPTS.some((item) => item.value === value) ? value : '';
    });
    const [photoSubmitted, setPhotoSubmitted] = useState(() => {
        const value = sp.get('photoSubmitted') || '';
        return PHOTO_FILTER_OPTS.some((item) => item.value === value) ? value : '';
    });
    const [page, setPage] = useState(() => Math.max(1, Math.trunc(Number(sp.get('page')) || 1)));

    useEffect(() => { const id = setTimeout(() => setQDeb(q.trim()), 300); return () => clearTimeout(id); }, [q]);
    useEffect(() => { setPage(1); }, [from, to, qDeb, branchId, custId, rso, callStatus, photoSubmitted]);

    useEffect(() => {
        const next = new URLSearchParams(sp);
        next.set('from', from); next.set('to', to);
        if (qDeb) next.set('q', qDeb); else next.delete('q');
        if (branchId) next.set('branchId', branchId); else next.delete('branchId');
        if (custId) next.set('custId', custId); else next.delete('custId');
        if (rso) next.set('rso', rso); else next.delete('rso');
        if (callStatus) next.set('callStatus', callStatus); else next.delete('callStatus');
        if (photoSubmitted) next.set('photoSubmitted', photoSubmitted); else next.delete('photoSubmitted');
        next.set('page', String(page));
        setSp(next, { replace: true, state: location.state });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [from, to, qDeb, branchId, custId, rso, callStatus, photoSubmitted, page]);

    /* Paged register — every filter that changes the response is in the key so
       each variant caches independently; the current page stays visible while
       the next loads (placeholderData). */
    const listKey = ['crm', 'celebrations', {
        from, to, branchId, custId, rso, callStatus, photoSubmitted,
        q: qDeb, page, perPage: PAGINATION_PAGE_SIZE,
    }];
    const listQ = useApiQuery(
        listKey,
        () => celebrationsApi.list({
            from, to, branchId, custId, rso, callStatus, photoSubmitted,
            q: qDeb, page, perPage: PAGINATION_PAGE_SIZE,
        }),
        { placeholderData: (prev) => prev },
    );
    const data = listQ.data;
    const busy = listQ.isFetching;
    const err  = listQ.error;
    const load = listQ.refetch;

    /* Complete, auth-scoped filter choices come from the server rather than
       whichever showrooms / RSOs happen to be present on the loaded page. */
    const filterOptionsQ = useApiQuery(
        ['crm', 'celebrations-filter-options', {}],
        () => celebrationsApi.filterOptions(),
        { retry: 0 },
    );

    /* Wrong / corrected DOB-DOA analysis (all-time) — manager+ only. */
    const issuesQ = useApiQuery(
        ['crm', 'celebrations-issues', {}],
        () => celebrationsApi.issues({ page: 1, perPage: PAGINATION_PAGE_SIZE }),
        { enabled: canManage && !custId, retry: 0 },
    );
    const issues = issuesQ.data;

    /* Celebrations-done report (showroom + RSO, windowed). */
    const repQ = useApiQuery(
        ['crm', 'celebrations-report', { from, to, branchId, custId }],
        () => celebrationsApi.report({ from, to, branchId, custId }),
        { enabled: !custId, retry: 0 },
    );
    const rep = repQ.data;

    /* Surface list load failures the way the old loader did (toast on error).
       Issues / report were best-effort (silent .catch) — keep them silent. */
    useEffect(() => { if (listQ.error) toast.error(listQ.error); }, [listQ.error]);

    const rows  = data?.rows || [];
    const total = Number(data?.total) || 0;
    const kpis  = data?.kpis || { total: 0, wished: 0, celebrated: 0, pending: 0 };
    const totalPages = total > 0
        ? Math.max(1, Math.ceil(total / PAGINATION_PAGE_SIZE))
        : 0;

    useEffect(() => {
        if (!data || listQ.isFetching) return;
        const responsePage = Math.max(1, Math.trunc(Number(data.page) || page));
        const nextPage = Math.min(responsePage, totalPages || 1);
        if (page !== nextPage) setPage(nextPage);
    }, [data, listQ.isFetching, page, totalPages]);

    const preset = customPeriod ? 'custom' : (from === todayYMD() && to === todayYMD()) ? 'today'
        : (from === firstOfMonth() && to === lastOfMonth()) ? 'month' : 'custom';

    const shopOptions = useMemo(() => ([
        { value: '', label: 'All showrooms' },
        ...(filterOptionsQ.data?.showrooms || [])
            .map((shop) => ({
                value: String(shop.branch_id),
                label: shop.showroom_code || String(shop.branch_id),
            }))
            .sort((a, b) => a.label.localeCompare(b.label)),
    ]), [filterOptionsQ.data?.showrooms]);

    const rsoOptions = useMemo(() => {
        const all = (filterOptionsQ.data?.rsos || []).map((item) => ({
            value: String(item.rso_emp_code),
            name: item.rso_name || 'Unnamed RSO',
            showroomCode: item.showroom_code || '',
            branchId: String(item.branch_id),
        }));
        const scopedRows = branchId
            ? all.filter((item) => item.branchId === String(branchId))
            : all;
        const deduped = [...new Map(scopedRows.map((item) => [item.value, item])).values()]
            .map((item) => ({
                ...item,
                label: `${item.value} — ${item.name}${branchId && item.showroomCode ? ` (${item.showroomCode})` : ''}`,
            }));
        const selected = rso && !deduped.some((item) => item.value === rso)
            ? all.find((item) => item.value === rso)
            : null;
        const selectedOption = selected ? {
            ...selected,
            label: `${selected.value} — ${selected.name}${selected.showroomCode ? ` (${selected.showroomCode})` : ''}`,
        } : null;
        const available = [...deduped, ...(selectedOption ? [selectedOption] : [])]
            .sort((a, b) => a.label.localeCompare(b.label));

        return [
            { value: '', label: 'All RSOs' },
            ...available,
            ...(filterOptionsQ.data?.hasUnassigned
                ? [{ value: 'unassigned', label: 'Unassigned' }]
                : []),
        ];
    }, [filterOptionsQ.data?.rsos, filterOptionsQ.data?.hasUnassigned, branchId, rso]);

    const changeBranch = (nextBranchId) => {
        setBranchId(nextBranchId);
        setCustId('');
        setRso('');
    };

    const resetListFilters = () => {
        setQ('');
        setQDeb('');
        setBranchId('');
        setCustId('');
        setRso('');
        setCallStatus('');
        setPhotoSubmitted('');
        setPage(1);
    };

    const activeFilters = [
        custId ? {
            key: 'customer',
            label: `Customer ID: ${custId}`,
            onRemove: () => setCustId(''),
        } : null,
        qDeb ? {
            key: 'search',
            label: `Search: ${qDeb}`,
            onRemove: () => { setQ(''); setQDeb(''); },
        } : null,
        branchId ? {
            key: 'showroom',
            label: `Showroom: ${shopOptions.find((item) => item.value === branchId)?.label || branchId}`,
            onRemove: () => changeBranch(''),
        } : null,
        rso ? {
            key: 'rso',
            label: `RSO: ${rsoOptions.find((item) => item.value === rso)?.label || rso}`,
            onRemove: () => setRso(''),
        } : null,
        callStatus ? {
            key: 'call-status',
            label: `Call: ${STATUS_OPTS.find((item) => item.value === callStatus)?.label || callStatus}`,
            onRemove: () => setCallStatus(''),
        } : null,
        photoSubmitted ? {
            key: 'photo',
            label: PHOTO_FILTER_OPTS.find((item) => item.value === photoSubmitted)?.label || photoSubmitted,
            onRemove: () => setPhotoSubmitted(''),
        } : null,
    ].filter(Boolean);

    /* ── Wrong / corrected DOB-DOA analysis (showroom + RSO) ── */
    const issueShopBars = useMemo(() => {
        const list = issues?.byShowroom || [];
        const sum = list.reduce((a, s) => a + (s.total || 0), 0);
        return list.map((s) => ({
            key: s.branch_id, label: s.showroom_code, value: fmtN(s.total),
            pct: safePct(s.total, sum), tone: TONES.rose,
            meta: `${s.flagged} flagged · ${s.corrected} fixed`,
            title: `${s.showroom_code}: ${s.total} wrong/corrected dates`,
        }));
    }, [issues]);
    const issueRsoBars = useMemo(() => {
        const list = issues?.byRso || [];
        const sum = list.reduce((a, r) => a + (r.total || 0), 0);
        return list.map((r) => ({
            key: r.rso_emp_code || 'none',
            label: r.rso_name ? `${r.rso_name}${r.rso_emp_code ? ` (${r.rso_emp_code})` : ''}` : 'Unassigned',
            value: fmtN(r.total), pct: safePct(r.total, sum), tone: TONES.amber,
            meta: `${r.flagged} flagged · ${r.corrected} fixed`,
        }));
    }, [issues]);

    /* ── Celebrations DONE report (celebrated + photo) — showroom + RSO ── */
    const repShopBars = useMemo(() => {
        const list = rep?.byShowroom || [];
        const sum = list.reduce((a, s) => a + (s.total || 0), 0);
        return list.map((s) => ({
            key: s.branch_id, label: s.showroom_code, value: fmtN(s.total),
            pct: safePct(s.total, sum), tone: TONES.violet,
            title: `${s.showroom_code}: ${s.total} celebrations`,
        }));
    }, [rep]);
    const repRsoBars = useMemo(() => {
        const list = rep?.byRso || [];
        const sum = list.reduce((a, r) => a + (r.total || 0), 0);
        return list.map((r) => ({
            key: r.rso_emp_code || 'none',
            label: r.rso_name ? `${r.rso_name}${r.rso_emp_code ? ` (${r.rso_emp_code})` : ''}` : 'Unassigned',
            value: fmtN(r.total), pct: safePct(r.total, sum), tone: TONES.emerald,
        }));
    }, [rep]);

    const exportIssues = async () => {
        const issueTotal = Number(issues?.total ?? issues?.totals?.affected) || 0;
        if (!issueTotal) return;
        const tid = toast.loading(`Preparing ${fmtN(issueTotal)} issue rows…`);
        const flat = (r) => ({
            showroom: r.showroom_code, cust_id: r.customer_id, name: r.customer_name, mobile: r.mobile,
            rso_emp: r.rso_emp_code, rso_name: r.rso_name,
            issue: [r.flagged ? 'Flagged wrong' : null, r.corrected ? 'Corrected' : null].filter(Boolean).join(' + '),
            birthday: r.birthday_corrected || r.birthday_sp || '',
            birthday_original: r.birthday_corrected ? (r.birthday_sp || '') : '',
            anniversary: r.anniversary_corrected || r.anniversary_sp || '',
            anniversary_original: r.anniversary_corrected ? (r.anniversary_sp || '') : '',
        });
        const cols = [
            { key: 'showroom', label: 'Showroom' }, { key: 'cust_id', label: 'Cust ID' },
            { key: 'name', label: 'Name' }, { key: 'mobile', label: 'Mobile' },
            { key: 'rso_emp', label: 'RSO Emp Code' }, { key: 'rso_name', label: 'RSO Name' },
            { key: 'issue', label: 'Issue' },
            { key: 'birthday', label: 'Birthday' }, { key: 'birthday_original', label: 'Birthday Original (server)' },
            { key: 'anniversary', label: 'Anniversary' }, { key: 'anniversary_original', label: 'Anniversary Original (server)' },
        ];
        try {
            const all = await fetchAllPages(
                async (args) => celebrationsApi.issues(args),
                {},
                { perPage: PAGINATION_PAGE_SIZE },
            );
            downloadCsv('celebration-date-issues.csv', toCsv(all.rows.map(flat), cols));
            toast.success(`${all.rows.length} rows downloaded.`, { id: tid });
        } catch (error) {
            toast.error(getApiErrorMessage(error, 'Could not export celebration date issues.'), { id: tid });
        }
    };

    /* ── Export the whole window (incl. RSO + dates + corrections) so the
          owner can push date fixes back to JewelDB. ── */
    const exportCsv = async () => {
        if (!total) return;
        const tid = toast.loading(`Preparing ${fmtN(total)} rows…`);
        try {
            const all = await fetchAllPages(
                async (args) => {
                    const response = await celebrationsApi.list(args);
                    return {
                        ...response,
                        pages: Number(response.pages)
                            || Math.max(1, Math.ceil((Number(response.total) || 0) / PAGINATION_PAGE_SIZE)),
                    };
                },
                { from, to, branchId, custId, rso, callStatus, photoSubmitted, q: qDeb },
                { perPage: PAGINATION_PAGE_SIZE },
            );
            const flat = (r) => ({
                showroom: r.showroom_code, cust_id: r.customer_id, name: r.customer_name, mobile: r.mobile,
                rso_emp: r.rso_emp_code, rso_name: r.rso_name,
                day: r.celebration_md,
                occasions: (r.occasions || []).map((o) => (o.type === 'anniversary' ? 'Anniversary' : 'Birthday')).join(' + '),
                birthday: r.birthday || '', anniversary: r.anniversary || '',
                bday_corr: r.birthday_corrected ? 'YES' : '', bday_orig: r.birthday_corrected ? (r.birthday_sp || '') : '',
                anniv_corr: r.anniversary_corrected ? 'YES' : '', anniv_orig: r.anniversary_corrected ? (r.anniversary_sp || '') : '',
                status: r.call_status,
                celebrated: r.celebrated ? 'YES' : 'NO',
                photo_submitted: r.has_photo ? 'YES' : 'NO',
            });
            const cols = [
                { key: 'showroom',   label: 'Showroom' },
                { key: 'cust_id',    label: 'Cust ID' },
                { key: 'name',       label: 'Name' },
                { key: 'mobile',     label: 'Mobile' },
                { key: 'rso_emp',    label: 'RSO Emp Code' },
                { key: 'rso_name',   label: 'RSO Name' },
                { key: 'day',        label: 'Celebration Day' },
                { key: 'occasions',  label: 'Occasion(s)' },
                { key: 'birthday',   label: 'Birthday' },
                { key: 'anniversary', label: 'Anniversary' },
                { key: 'bday_corr',  label: 'Birthday Corrected?' },
                { key: 'bday_orig',  label: 'Original Birthday (server)' },
                { key: 'anniv_corr', label: 'Anniversary Corrected?' },
                { key: 'anniv_orig', label: 'Original Anniversary (server)' },
                { key: 'status',     label: 'Call Status' },
                { key: 'celebrated', label: 'Celebrated?' },
                { key: 'photo_submitted', label: 'Photo Submitted?' },
            ];
            downloadCsv(`celebrations-${from}-to-${to}.csv`, toCsv((all.rows || []).map(flat), cols));
            toast.success(`${all.rows?.length || 0} rows downloaded.`, { id: tid });
        } catch (e) {
            toast.error(getApiErrorMessage(e, 'Could not prepare download.'), { id: tid });
        }
    };

    /* ── inline call-status (optimistic + KPI refresh) ── */
    /* Two quick changes on one row fire two updates whose responses can land
       out of order, leaving the row showing a status the server did not last
       receive. Each row carries a sequence number; only the newest response
       for that row is allowed to refresh or report. */
    const statusSeq = useRef(new Map());
    const setStatus = async (row, call_status) => {
        if (isLockedMonth(row.celebration_date)) return;   // previous-month rows are frozen
        const key = `${row.branch_id}-${row.customer_id}-${row.celebration_date}`;
        const seq = (statusSeq.current.get(key) || 0) + 1;
        statusSeq.current.set(key, seq);
        const isLatest = () => statusSeq.current.get(key) === seq;
        /* Optimistically patch the cached page so the dropdown updates at once. */
        queryClient.setQueryData(listKey, (d) => (d ? { ...d, rows: d.rows.map((r) =>
            (`${r.branch_id}-${r.customer_id}-${r.celebration_date}` === key ? { ...r, call_status } : r)) } : d));
        try {
            await celebrationsApi.update({
                branchId: row.branch_id, custId: row.customer_id, celebrationDate: row.celebration_date,
                call_status, celebrated: row.celebrated, notes: row.notes ?? null,
            });
            // A superseded write must not pull server truth over a newer edit.
            if (!isLatest()) return;
            queryClient.invalidateQueries({ queryKey: ['crm', 'celebrations'] });
            queryClient.invalidateQueries({ queryKey: ['crm', 'celebrations-issues'] });
            queryClient.invalidateQueries({ queryKey: ['crm', 'customer360'] });
        } catch (e) {
            if (!isLatest()) return;
            toast.error(getApiErrorMessage(e, 'Could not update status.'));
            queryClient.invalidateQueries({ queryKey: ['crm', 'celebrations'] });   // revert optimistic patch to server truth
        }
    };

    /* ── celebrate drawer ── */
    const [celebRow, setCelebRow] = useState(null);
    const [file, setFile] = useState(null);
    const [preview, setPreview] = useState(null);
    const [celChecked, setCelChecked] = useState(false);
    const [notes, setNotes] = useState('');
    const [saving, setSaving] = useState(false);
    const fileRef = useRef(null);

    const openCeleb = (row) => {
        setCelebRow(row); setFile(null);
        if (preview) URL.revokeObjectURL(preview);
        setPreview(null); setCelChecked(!!row.celebrated); setNotes(row.notes || '');
    };
    /* Closing used to throw away a typed note, a picked photo and the
       celebrated tick without a word — and the drawer closes on a scrim click
       and on Escape, not just the X. Ask before discarding actual work. */
    const celebDirty = () => Boolean(celebRow) && (
        Boolean(file) || (notes || '') !== (celebRow.notes || '') || celChecked !== Boolean(celebRow.celebrated)
    );
    /* Native window.confirm is forbidden (ANTI_PATTERNS / owner rule). The
       shared FormDrawer `isDirty` guard raises the app ConfirmDialog on all
       three dismissal paths; this runs only once the user has confirmed. */
    const closeCeleb = () => {
        if (saving) return;
        if (preview) URL.revokeObjectURL(preview);
        setCelebRow(null); setFile(null); setPreview(null);
    };
    const onPick = (f) => {
        if (!f) return;
        if (!/^image\/(jpe?g|png|webp)$/i.test(f.type) && !/\.(jpe?g|png|webp)$/i.test(f.name || '')) {
            toast.error('Only JPG / PNG / WEBP images.'); return;
        }
        if (preview) URL.revokeObjectURL(preview);
        setFile(f); setPreview(URL.createObjectURL(f)); setCelChecked(true);
    };
    const saveCeleb = async () => {
        if (!celebRow) return;
        if (isLockedMonth(celebRow.celebration_date)) {
            toast.error('This celebration is from a previous month — it can no longer be updated.');
            return;
        }
        /* Counts ONLY when BOTH are true: "Mark as celebrated" ticked AND a
           photo on file. The checkbox is the authoritative signal — a photo
           alone (box unticked) does NOT count. Ticking requires a photo. */
        if (celChecked && !file && !celebRow.has_photo) {
            toast.error('A celebration photo is required to mark as celebrated.');
            return;
        }
        setSaving(true);
        let didWrite = false;
        try {
            if (file) {
                await celebrationsApi.uploadPhoto({
                    branchId: celebRow.branch_id, custId: celebRow.customer_id,
                    celebrationDate: celebRow.celebration_date, file,
                });
                didWrite = true;
            }
            await celebrationsApi.update({
                branchId: celebRow.branch_id, custId: celebRow.customer_id, celebrationDate: celebRow.celebration_date,
                call_status: celebRow.call_status || 'pending',
                celebrated: celChecked,
                notes: notes.trim() || null,
            });
            didWrite = true;
            toast.success('Saved.');
            closeCeleb();
        } catch (e) { toast.error(getApiErrorMessage(e, 'Could not save.')); }
        finally {
            // Photo upload can succeed before the notes/status request fails.
            if (didWrite) {
                queryClient.invalidateQueries({ queryKey: ['crm', 'celebrations'] });
                queryClient.invalidateQueries({ queryKey: ['crm', 'celebrations-report'] });
                queryClient.invalidateQueries({ queryKey: ['crm', 'customer360'] });
            }
            setSaving(false);
        }
    };

    /* ── edit-dates drawer (correct a wrong birthday / anniversary) ── */
    const [editRow, setEditRow] = useState(null);
    const [editBday, setEditBday] = useState('');
    const [editAnniv, setEditAnniv] = useState('');
    const [savingEdit, setSavingEdit] = useState(false);

    const openEdit = (row) => { setEditRow(row); setEditBday(row.birthday || ''); setEditAnniv(row.anniversary || ''); };
    /* A corrected date is a deliberate edit; don't drop it on a stray click.
       The dirty test is shared with the FormDrawer guard below. */
    const editDirty = () => Boolean(editRow) && ((editBday || '') !== (editRow.birthday || '')
        || (editAnniv || '') !== (editRow.anniversary || ''));
    const closeEdit = () => {
        if (savingEdit) return;
        setEditRow(null);
    };
    const saveEdit = async () => {
        if (!editRow) return;
        const changes = [];
        if ((editBday || '') !== (editRow.birthday || '')) changes.push({ field: 'birthday', value: editBday || '' });
        if ((editAnniv || '') !== (editRow.anniversary || '')) changes.push({ field: 'anniversary', value: editAnniv || '' });
        if (!changes.length) { setEditRow(null); return; }
        setSavingEdit(true);
        let didWrite = false;
        try {
            for (const ch of changes) {
                await celebrationsApi.correctDate({ branchId: editRow.branch_id, custId: editRow.customer_id, ...ch });
                didWrite = true;
            }
            toast.success('Date(s) corrected. Export to fix the source.');
            setEditRow(null);
        } catch (e) { toast.error(getApiErrorMessage(e, 'Could not correct date.')); }
        finally {
            // Keep the open draft while exposing any correction already saved.
            if (didWrite) {
                queryClient.invalidateQueries({ queryKey: ['crm', 'celebrations'] });
                queryClient.invalidateQueries({ queryKey: ['crm', 'celebrations-issues'] });
                queryClient.invalidateQueries({ queryKey: ['crm', 'customer360'] });
            }
            setSavingEdit(false);
        }
    };

    /* Celebrate drawer lock — the open row is frozen if it's a previous month. */
    const celebLocked = celebRow ? isLockedMonth(celebRow.celebration_date) : false;

    return (
        <div className="page crx">
            {customerReturn && <AppButton variant="ghost" size="sm" onClick={() => navigate(customerReturn, {
                state: {
                    customerView: location.state?.customerView || 'overview',
                    from: typeof location.state?.customerReturnTo === 'string' && location.state.customerReturnTo.startsWith('/crm/')
                        ? location.state.customerReturnTo : undefined,
                },
            })}>Back to Customer 360</AppButton>}
            {/* ── Toolbar ── */}
            <div className="crx-toolbar">
                <AppFilterBar className="crx-filter-bar" mobileTitle="Celebration dates" applyLabel="Show results"
                    actions={(
                        <div className="crx-filter-actions">
                            <AppButton variant="secondary" size="sm" onClick={exportCsv} disabled={!total}
                                       icon={<IconDownload size={13} />}>Export CSV</AppButton>
                            <AppButton variant="ghost" size="sm" type="button" className={`sov-iconbtn ${busy ? 'is-busy' : ''}`}
                                onClick={load} disabled={busy} aria-label="Refresh" title="Refresh">
                                <IconRefresh size={15} />
                            </AppButton>
                        </div>
                    )}
                >
                    <div className="crx-filter-fields" role="group" aria-label="Celebrations filters">
                <AppDropdown label="Period" value={preset} searchable={false} allowClear={false}
                    options={[{ value: 'today', label: 'Today' }, { value: 'month', label: 'This Month' }, { value: 'custom', label: 'Custom Dates' }]}
                    onChange={(value) => {
                        setCustomPeriod(value === 'custom');
                        if (value === 'today') { setFrom(todayYMD()); setTo(todayYMD()); }
                        if (value === 'month') { setFrom(firstOfMonth()); setTo(lastOfMonth()); }
                    }} />
                <div className="sov-toolbar__dates">
                    <AppDatePicker   value={from} max={to}
                        onChange={(nextValue) => { if (nextValue) { setFrom(nextValue); setCustomPeriod(true); } }} label="From date" />
                    <span className="sov-toolbar__arrow" aria-hidden>→</span>
                    <AppDatePicker   value={to} min={from}
                        onChange={(nextValue) => { if (nextValue) { setTo(nextValue); setCustomPeriod(true); } }} label="To date" />
                </div>
                    </div>
                </AppFilterBar>
                <p className="crx-filter-summary" aria-label="Celebration date window">
                    {formatDate(from)} → {formatDate(to)}
                </p>
            </div>

            {data && !custId && (
            <>
                {/* ── KPIs ── */}
                <div className="sov-kpis">
                    <CrmKpiCard accent="indigo" icon={<IconCake size={16} />}
                        label="To Wish" value={fmtN(kpis.total)} sub="in this window" />
                    <CrmKpiCard accent="amber" icon={<IconPhone size={16} />}
                        label="To Call" value={fmtN(kpis.pending)} sub="pending wishes" />
                    <CrmKpiCard accent="emerald" icon={<IconCheck size={16} />}
                        label="Wished" value={fmtN(kpis.wished)} sub={`${safePct(kpis.wished, kpis.total)}% done`} />
                    <CrmKpiCard accent="violet" icon={<IconCheckCircle size={16} />}
                        label="Celebrated" value={fmtN(kpis.celebrated)} sub="with photo proof" />
                </div>

                {/* ── Celebrations DONE report — independent paginated aggregate registers ── */}
                <CrmBreakdown
                    id="celeb-report-showrooms"
                    title="Celebrations Done — showroom-wise"
                    sub={rep ? `${fmtN(rep.total)} celebrated with photo · ${repShopBars.length} showrooms · ${from} → ${to}` : 'Loading…'}
                    rows={repShopBars}
                    searchable
                    searchPlaceholder="Search showroom…"
                    emptyText="No celebrations with a photo in this window yet."
                    loading={repQ.isFetching}
                    error={repQ.error}
                    onRetry={repQ.refetch}
                />
                <CrmBreakdown
                    id="celeb-report-rsos"
                    title="Celebrations Done — RSO-wise"
                    sub={rep ? `${fmtN(rep.total)} celebrated with photo · ${repRsoBars.length} RSOs · ${from} → ${to}` : 'Loading…'}
                    rows={repRsoBars}
                    searchable
                    searchPlaceholder="Search RSO…"
                    emptyText="No celebrations with a photo in this window yet."
                    loading={repQ.isFetching}
                    error={repQ.error}
                    onRetry={repQ.refetch}
                />

                {/* ── Data issues — independent paginated showroom / RSO registers ── */}
                {canManage && (
                    <>
                        <CrmBreakdown
                            id="celeb-issues-showrooms"
                            title="Data Issues — showroom-wise"
                            sub={issues
                                ? `${fmtN(issues.totals.affected)} customers · ${fmtN(issues.totals.flagged)} flagged · ${fmtN(issues.totals.corrected)} corrected · all-time`
                                : 'Loading…'}
                            rows={issueShopBars}
                            searchable
                            searchPlaceholder="Search showroom…"
                            emptyText="No wrong or corrected dates by showroom yet."
                            defaultOpen={false}
                            loading={issuesQ.isFetching}
                            error={issuesQ.error}
                            onRetry={issuesQ.refetch}
                            actions={issues?.rows?.length ? (
                                <AppButton variant="secondary" size="sm" onClick={exportIssues} icon={<IconDownload size={13} />}>
                                    Export issues
                                </AppButton>
                            ) : null}
                        />
                        <CrmBreakdown
                            id="celeb-issues-rsos"
                            title="Data Issues — RSO-wise"
                            sub={issues
                                ? `${fmtN(issues.totals.affected)} customers · ${issueRsoBars.length} RSOs · all-time`
                                : 'Loading…'}
                            rows={issueRsoBars}
                            searchable
                            searchPlaceholder="Search RSO…"
                            emptyText="No wrong or corrected dates by RSO yet."
                            defaultOpen={false}
                            loading={issuesQ.isFetching}
                            error={issuesQ.error}
                            onRetry={issuesQ.refetch}
                        />
                    </>
                )}
            </>
            )}

                {/* ── Register ── */}
                <Section
                    id="celeb-list"
                    title="Celebrations"
                    sub={`${fmtN(total)} to wish${qDeb ? ` · matching “${qDeb}”` : ''}`}
                    defaultOpen
                    footer={(
                        <AppPagination
                            page={page}
                            pageCount={data ? totalPages : 0}
                            totalRecords={data ? total : 0}
                            onChange={setPage}
                            loading={busy}
                            ariaControls="celeb-list-rows"
                            ariaLabel="Celebrations pagination"
                        />
                    )}
                >
                    <AppFilterBar
                        className="celeb-list-filters"
                        activeFilters={activeFilters}
                        activeCount={activeFilters.length}
                        onReset={resetListFilters}
                        onApply={() => setPage(1)}
                        mobileTitle="Celebration filters"
                        keyboardShortcut="/"
                        shortcutFocusSelector=".celeb-list-search input"
                        actions={filterOptionsQ.error ? (
                            <AppButton
                                variant="ghost"
                                size="sm"
                                loading={filterOptionsQ.isFetching}
                                onClick={filterOptionsQ.refetch}
                            >
                                Reload filters
                            </AppButton>
                        ) : null}
                    >
                        <AppSearchBar value={q} onChange={setQ}
                            className="celeb-list-search"
                            placeholder="Search name, mobile or ID…"
                            ariaLabel="Search celebration customers" />
                        <AppDropdown
                            value={branchId}
                            onChange={changeBranch}
                            options={shopOptions}
                            placeholder={filterOptionsQ.loading ? 'Loading showrooms…' : 'All showrooms'}
                            allowClear={false}
                            loading={filterOptionsQ.loading}
                            error={filterOptionsQ.error ? 'Could not load showroom filters.' : undefined}
                            aria-label="Filter celebrations by showroom"
                        />
                        <AppDropdown
                            value={rso}
                            onChange={setRso}
                            options={rsoOptions}
                            placeholder={filterOptionsQ.loading ? 'Loading RSOs…' : 'All RSOs'}
                            allowClear={false}
                            loading={filterOptionsQ.loading}
                            error={filterOptionsQ.error ? 'Could not load RSO filters.' : undefined}
                            aria-label="Filter celebrations by RSO"
                        />
                        <AppDropdown
                            value={callStatus}
                            onChange={setCallStatus}
                            options={CALL_STATUS_FILTER_OPTS}
                            placeholder="All call statuses"
                            allowClear={false}
                            searchable={false}
                            aria-label="Filter celebrations by call status"
                        />
                        <AppDropdown
                            value={photoSubmitted}
                            onChange={setPhotoSubmitted}
                            options={PHOTO_FILTER_OPTS}
                            placeholder="All photo statuses"
                            allowClear={false}
                            searchable={false}
                            aria-label="Filter celebrations by photo submission"
                        />
                    </AppFilterBar>
                    <div id="celeb-list-rows">
                        {err && <CrmErrorBanner message={err} onRetry={load} />}
                        {!data ? (
                            !err && <BrandLoader label="Loading celebrations…" className="sov-pageloader" />
                        ) : (
                        <div className={`sov-table sov-table--celebs ${busy ? 'is-busy' : ''}`} role="table" aria-label="Celebrations">
                        <div className="sov-tr sov-tr--head" role="row">
                            <span role="columnheader" className="hide-md">Showroom</span>
                            <span role="columnheader">Customer</span>
                            <span role="columnheader" className="hide-sm">RSO</span>
                            <span role="columnheader">Occasion</span>
                            <span role="columnheader">Call status</span>
                            <span role="columnheader">Celebrate</span>
                        </div>

                        {rows.map((row) => { const locked = isLockedMonth(row.celebration_date); return (
                            <div className="sov-tr" role="row" key={`${row.branch_id}-${row.customer_id}-${row.celebration_date}`}>
                                <span className="hide-md" role="cell">
                                    <span className="sov-code">{row.showroom_code || '—'}</span>
                                </span>
                                <span className="celeb-customer-cell" role="cell">
                                    <span className="celeb-cust">
                                        <span className="sov-entity__name" title={row.customer_name || ''}>
                                            {row.customer_name || '—'}
                                        </span>
                                        <span className="celeb-cust__sub">
                                            <span className="sov-code sov-code--soft">{row.customer_id}</span>
                                            {row.mobile
                                                ? <a className="celeb-tel" href={`tel:${row.mobile}`} title={`Call ${row.mobile}`}>
                                                    <IconPhone size={11} />{row.mobile}
                                                  </a>
                                                : <span className="celeb-tel celeb-tel--none">No mobile</span>}
                                        </span>
                                    </span>
                                </span>
                                <span className="hide-sm" role="cell">
                                    <RsoCell name={row.rso_name} empCode={row.rso_emp_code} raw={row.rso_name_raw} />
                                </span>
                                <span className="celeb-occasion-cell" role="cell">
                                    <span className="celeb-occ">
                                        <span className="celeb-occ__date">{row.celebration_md}</span>
                                        <span className="celeb-occ__badges">
                                            {(row.occasions || []).map((o, i) => (
                                                <span key={i} className={`celeb-badge celeb-badge--${o.type}`}
                                                    title={`${o.type === 'anniversary' ? 'Anniversary' : 'Birthday'}: ${o.date}${o.corrected ? ' (corrected)' : ''}`}>
                                                    {o.type === 'anniversary' ? <IconHeart size={11} /> : <IconCake size={11} />}
                                                    {ageText(o)}
                                                    {o.corrected && <span className="celeb-corr" title="Date corrected">•</span>}
                                                </span>
                                            ))}
                                            {canManage && (
                                                <AppButton variant="ghost" size="sm" type="button" className="celeb-editbtn"
                                                    onClick={() => openEdit(row)}
                                                    title="Correct birthday / anniversary" aria-label="Correct date">
                                                    <IconEdit size={12} />
                                                </AppButton>
                                            )}
                                        </span>
                                    </span>
                                </span>
                                <span role="cell" data-status={row.call_status}
                                    title={locked ? 'Locked — only the celebration month can be updated' : undefined}>
                                    <AppDropdown className="celeb-status-field"
                                        value={row.call_status} onChange={(nextValue) => setStatus(row, nextValue)}
                                        options={STATUS_OPTS}
                                        disabled={locked}
                                        searchable={false} allowClear={false}
                                        aria-label="Call status" />
                                </span>
                                <span role="cell">
                                    <span className="celeb-cell">
                                        {row.celebrated && row.has_photo ? (
                                            <CelebPhoto id={row.celebration_id} onClick={() => openCeleb(row)} />
                                        ) : row.celebrated ? (
                                            <AppButton variant="ghost" size="sm" type="button" className="celeb-done" onClick={() => openCeleb(row)}
                                                title={locked ? 'Celebrated — previous month (view only)' : 'Celebrated — add a photo'}>
                                                <IconCheckCircle size={14} /> Done
                                            </AppButton>
                                        ) : locked ? (
                                            <span className="celeb-locked" title="Locked — only the celebration month can be updated">
                                                <IconLock size={12} /> Locked
                                            </span>
                                        ) : (
                                            <AppButton variant="ghost" size="sm" type="button" className="celeb-btn" onClick={() => openCeleb(row)}>
                                                <IconImage size={13} /> Celebrate
                                            </AppButton>
                                        )}
                                    </span>
                                </span>
                            </div>
                        ); })}

                        {!rows.length && <CrmEmptyState>No celebrations in this window.</CrmEmptyState>}
                        </div>
                        )}
                    </div>
                </Section>

            {/* ── Celebrate drawer ── */}
            <FormDrawer
                open={!!celebRow} title="Celebrate" sub="Mark celebrated and add a celebration photo."
                onClose={closeCeleb} width={460}
                isDirty={!!celebRow && celebDirty() && !saving}
                discardTitle="Discard this celebration note?"
                discardMessage="The note and the selected photo have not been saved. Closing now will lose them."
                footer={(
                    <div className="entity-form-foot">
                        <div className="entity-form-foot__actions">
                            <AppButton variant="ghost" size="md" onClick={closeCeleb}
                                       disabled={saving} icon={<IconX size={13} />}>Cancel</AppButton>
                            <AppButton variant="primary" size="md" onClick={saveCeleb}
                                       loading={saving} disabled={celebLocked} icon={<IconCheck size={13} />}>
                                {saving ? 'Saving…' : 'Save'}
                            </AppButton>
                        </div>
                    </div>
                )}
            >
                {celebRow && (
                    <div className="drawer-form">
                        <div className="celeb-ctx">
                            <div className="celeb-ctx__top">
                                <span className="sov-code">{celebRow.showroom_code}</span>
                                <span className="celeb-ctx__name">{celebRow.customer_name || '—'}</span>
                            </div>
                            <p className="celeb-ctx__meta">
                                <span>{celebRow.celebration_md}</span>
                                {(celebRow.occasions || []).map((o, i) => (
                                    <span key={i} className={`celeb-badge celeb-badge--${o.type}`}>
                                        {o.type === 'anniversary' ? <IconHeart size={11} /> : <IconCake size={11} />}{ageText(o)}
                                    </span>
                                ))}
                                {celebRow.mobile && (
                                    <a className="celeb-tel" href={`tel:${celebRow.mobile}`}>
                                        <IconPhone size={12} />{celebRow.mobile}
                                    </a>
                                )}
                            </p>
                        </div>

                        {celebLocked && (
                            <p className="celeb-lockbanner">
                                <IconLock size={13} /> This celebration is from a previous month — it can no longer be updated.
                                Call status, celebrated and photo can only be changed during the celebration month.
                            </p>
                        )}

                        {!celebLocked && (
                            <label className="celeb-check">
                                <input type="checkbox" checked={celChecked} onChange={(e) => setCelChecked(e.target.checked)} />
                                Mark as celebrated
                            </label>
                        )}

                        <div className="celeb-uploadwrap">
                            {preview ? (
                                <img src={preview} alt="Preview" className="celeb-thumb celeb-thumb--lg" />
                            ) : celebRow.has_photo ? (
                                <CelebPhoto id={celebRow.celebration_id} className="celeb-thumb--lg" />
                            ) : null}
                            {!celebLocked && (
                                <div className="celeb-drop" role="button" tabIndex={0}
                                     onClick={() => fileRef.current?.click()}
                                     onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') fileRef.current?.click(); }}>
                                    <IconUpload size={18} />
                                    {file ? file.name : (celebRow.has_photo ? 'Replace celebration photo' : 'Upload celebration photo (JPG / PNG)')}
                                </div>
                            )}
                            {!celebLocked && (
                                <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp"
                                       style={{ display: 'none' }}
                                       onChange={(e) => { onPick(e.target.files?.[0]); e.target.value = ''; }} />
                            )}
                        </div>

                        {!celebLocked && celChecked && !file && !celebRow.has_photo && (
                            <p className="celeb-orig">A celebration photo is <strong>required</strong> to mark as celebrated.</p>
                        )}

                        <AppTextarea className="celeb-field" label="Notes (optional)"
                            rows={3} value={notes}
                            onChange={(nextValue) => setNotes(nextValue)} disabled={celebLocked}
                            placeholder="e.g. wished on call, gift sent, visited showroom…" />
                    </div>
                )}
            </FormDrawer>

            {/* ── Edit-dates drawer ── */}
            <FormDrawer
                open={!!editRow} title="Correct dates"
                sub="Fix a wrong birthday / anniversary. Saved as an override + exportable to fix the source."
                onClose={closeEdit} width={440}
                isDirty={!!editRow && editDirty() && !savingEdit}
                discardTitle="Discard the corrected date?"
                discardMessage="This date correction has not been saved. Closing now will lose it."
                footer={(
                    <div className="entity-form-foot">
                        <div className="entity-form-foot__actions">
                            <AppButton variant="ghost" size="md" onClick={closeEdit}
                                       disabled={savingEdit} icon={<IconX size={13} />}>Cancel</AppButton>
                            <AppButton variant="primary" size="md" onClick={saveEdit}
                                       loading={savingEdit} icon={<IconCheck size={13} />}>
                                {savingEdit ? 'Saving…' : 'Save'}
                            </AppButton>
                        </div>
                    </div>
                )}
            >
                {editRow && (
                    <div className="drawer-form celeb-dateedit">
                        <div className="celeb-ctx">
                            <div className="celeb-ctx__top">
                                <span className="sov-code">{editRow.showroom_code}</span>
                                <span className="celeb-ctx__name">{editRow.customer_name || '—'}</span>
                                <span className="sov-code sov-code--soft">{editRow.customer_id}</span>
                            </div>
                        </div>
                        <label>
                            Birthday
                            <AppInput layout="inline" type="date" max={todayYMD()} value={editBday}
                                   onChange={(_value, e) => setEditBday(e.target.value)} />
                            {editRow.birthday_corrected && (
                                <span className="celeb-orig">Server has: <strong>{editRow.birthday_sp || '—'}</strong> (this is a local correction)</span>
                            )}
                        </label>
                        <label>
                            Anniversary
                            <AppInput layout="inline" type="date" max={todayYMD()} value={editAnniv}
                                   onChange={(_value, e) => setEditAnniv(e.target.value)} />
                            {editRow.anniversary_corrected && (
                                <span className="celeb-orig">Server has: <strong>{editRow.anniversary_sp || '—'}</strong> (this is a local correction)</span>
                            )}
                        </label>
                        <p className="celeb-orig">
                            The fix is saved here so the page is correct, and the original server value is kept.
                            Use <strong>Export CSV</strong> to send corrections to whoever fixes JewelDB — the
                            permanent fix. Clear a field to revert to the server value.
                        </p>
                    </div>
                )}
            </FormDrawer>
        </div>
    );
}
