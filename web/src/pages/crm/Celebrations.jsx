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
 *
 * Call history (W11-02, owner decision OQ-15): each call and remark is kept
 * in the customer's follow-up history (an 'occasion' task per celebration
 * day). A new remark is added to it and never replaces an earlier one; the
 * row shows the latest entries. A customer marked do not contact (OQ-06) is
 * labelled, gets no tap-to-call, and can only be marked Pending or Skip.
 *
 * Log another attempt (W11-02 follow-up, OQ-15): a call is logged with its own
 * time ("Called at · … IST", now by default, backdated up to 24 hours; the
 * server re-checks), so a second "No answer" is still its own call. A call
 * that reached the customer (Wished, Wrong DOB/DOA) may record the
 * customer's answer from the call-answer list the follow-ups filter options
 * serve (the standard list plus the admin's additions for occasion calls);
 * "Do not contact" needs a reason. Each attempt carries one request key,
 * generated when the form opens and reused on every retry of it, so a retry
 * after a lost response replays instead of logging the call twice.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { celebrationsApi } from '../../api/celebrations.js';
import { crmApi } from '../../api/crm.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { toReportCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';
import {
    SectionCard as Section, AppSearchBar, AppButton,
    AppDropdown, AppFilterBar, AppDatePicker, AppInput, AppTextarea, AppDataTable, MobileDataCard,
} from '../../components/shared/index.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { AsyncContentRegion } from '../../components/ui/AsyncContentRegion.jsx';
import {
    IconCake, IconHeart, IconPhone, IconImage, IconUpload, IconCheck, IconX,
    IconCheckCircle, IconRefresh, IconEdit, IconDownload, IconLock,
} from '../../components/ui/Icons.jsx';
import {
    CrmKpiCard, CrmBreakdown, RsoCell, TONES, todayYMD, fmtN, safePct,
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

/* The server lists at most 366 days (one leap year covers every occasion
   once) and answers a wider window with 400. The custom pickers stop at that
   limit so it is visible before any request; the presets always fit. */
const MAX_WINDOW_DAYS = 366;
const WINDOW_MESSAGE = `Choose a celebration window of up to ${MAX_WINDOW_DAYS} days.`;
const ymdTime = (ymd) => Date.parse(`${ymd}T00:00:00Z`);
const shiftYmd = (ymd, days) => {
    const time = ymdTime(ymd);
    return Number.isNaN(time) ? undefined : new Date(time + days * 86_400_000).toISOString().slice(0, 10);
};
const windowFits = (lo, hi) => Number.isNaN(ymdTime(lo)) || Number.isNaN(ymdTime(hi))
    || Math.round((ymdTime(hi) - ymdTime(lo)) / 86_400_000) + 1 <= MAX_WINDOW_DAYS;

const STATUS_OPTS = [
    { value: 'pending',      label: 'Pending' },
    { value: 'wished',       label: 'Wished' },
    { value: 'no_answer',    label: 'No answer' },
    { value: 'wrong_number', label: 'Wrong number' },
    { value: 'wrong_date',   label: 'Wrong DOB/DOA' },
    { value: 'skip',         label: 'Skip' },
];

/* Statuses that record a call. A customer who asked not to be contacted can
   only be marked Pending or Skip (the server refuses a call with 409). */
const CALL_STATUSES = new Set(['wished', 'no_answer', 'wrong_number', 'wrong_date']);
const statusLabel = (value) => STATUS_OPTS.find((item) => item.value === value)?.label || (value ? String(value).replace(/_/g, ' ') : 'Not recorded');
const EVENT_LABELS = {
    occasion_call_logged: 'Call', occasion_status_changed: 'Status changed', occasion_note: 'Remark',
    occasion_celebrated_changed: 'Celebrated mark', contact_restriction_set: 'Do not contact recorded',
    contact_restriction_cleared: 'Do not contact cleared', task_note: 'Follow-up note',
    occasion_task_closed: 'Kept as history',
};
const CONTACT_LABELS = { do_not_call: 'Do not call', do_not_contact: 'Do not contact' };
const isRestricted = (row) => row?.contact_restriction?.restricted === true;
const restrictionLabel = (row) => CONTACT_LABELS[row?.contact_restriction?.restriction] || 'Do not contact';
const IST_STAMP = new Intl.DateTimeFormat('en-IN', {
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Kolkata',
});
const istStamp = (value) => {
    const date = value ? new Date(value) : null;
    return date && !Number.isNaN(date.getTime()) ? `${IST_STAMP.format(date)} IST` : 'Time not recorded';
};
/* A call's own time, in IST: "Called at · 19 Sept, 10:15 IST". A remark or a
   status mark without a call has no call time and keeps its entry time. */
const calledAt = (event) => (event?.attempt_at ? `Called at · ${istStamp(event.attempt_at)}` : null);
const entryTime = (event) => calledAt(event) || istStamp(event?.created_at);
/* The customer's answer by its label from the call-answer list (retired
   additions included); an unknown code still reads as words. */
const dispositionLabel = (value, list = []) => (value
    ? list.find((item) => item.value === value)?.label || String(value).replace(/_/g, ' ')
    : null);
/* One history entry in words: "Call · Wished · Satisfied" or "Remark". */
const historyTitle = (event, dispositions = []) => [EVENT_LABELS[event.event_type] || String(event.event_type || '').replace(/_/g, ' '),
    event.call_status ? statusLabel(event.call_status) : null,
    dispositionLabel(event.disposition, dispositions)].filter(Boolean).join(' · ');

/* ── Log another attempt (W11-02, OQ-15) ── */
const CALL_RESULT_OPTS = STATUS_OPTS.filter((item) => CALL_STATUSES.has(item.value));
/* Calls that reached the customer may record their answer (the server's
   REACHED_STATUSES). */
const REACHED_STATUSES = new Set(['wished', 'wrong_date']);
const OCCASION_WORKFLOW = 'occasion';
const ATTEMPT_BACKDATE_HOURS = 24;
const REMARK_MAX = 2000;
const IST_OFFSET_MS = 330 * 60_000;
/* The call time field reads and writes the IST wall clock, whatever the
   device's timezone, at minute precision. */
const toIstInput = (ms) => new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 16);
const fromIstInput = (value) => {
    const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(:\d{2})?$/.exec(String(value || '').trim());
    if (!match) return null;
    const date = new Date(`${match[1]}${match[2] || ':00'}+05:30`);
    return Number.isNaN(date.getTime()) ? null : date;
};
/* The answers an occasion call may record: the standard list and the
   admin's active additions for every workflow or for occasion calls. */
const occasionDispositions = (list) => (Array.isArray(list) ? list : [])
    .filter((item) => item && item.active !== false && (!item.workflows || item.workflows.includes(OCCASION_WORKFLOW)));
/* crypto.randomUUID needs a secure context; over plain HTTP on the showroom
   LAN only getRandomValues exists. Both match ^[A-Za-z0-9_-]{16,100}$. */
const newRequestKey = () => {
    const cryptoApi = globalThis.crypto;
    if (typeof cryptoApi?.randomUUID === 'function') return cryptoApi.randomUUID();
    const bytes = new Uint8Array(16);
    cryptoApi.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
};
const ATTEMPT_TIME_ERROR = /backdated|later time|call date and time|call time|call happened/i;
/* Layout from runtime tokens only (crm-pages.css has no history classes). */
const HISTORY_LIST = { listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 'var(--space-3)' };
const HISTORY_ITEM = { display: 'grid', gap: 'var(--space-1)', minWidth: 0, paddingBottom: 'var(--space-2)', borderBottom: '1px solid var(--line)' };
const CELL_STACK = { display: 'grid', gap: 'var(--space-1)', minWidth: 0 };

const CALL_STATUS_FILTER_OPTS = [
    { value: '', label: 'All call statuses' },
    ...STATUS_OPTS,
];

const PHOTO_FILTER_OPTS = [
    { value: '',    label: 'All photo statuses' },
    { value: 'yes', label: 'Photo submitted' },
    { value: 'no',  label: 'Photo not submitted' },
];

/* A date correction needs a reason (server: 3-500 characters, 422 otherwise).
   It is stored with the before/after value in the change history (W9-01). */
const REASON_MIN = 3;
const REASON_MAX = 500;
const reasonProblem = (text) => {
    const value = String(text || '').trim();
    if (value.length < REASON_MIN) return `Give a reason for this correction (at least ${REASON_MIN} characters).`;
    if (value.length > REASON_MAX) return `Keep the reason within ${REASON_MAX} characters.`;
    return null;
};

/* A placeholder year (1900 or earlier, C360-25) keeps the day and month but
   gives no age: the server sends turning null and year_known false. */
const ageText = (o) =>
    (o.year_known !== false && o.turning > 0 && o.turning < 130)
        ? (o.type === 'anniversary' ? `${o.turning} yr` : `turns ${o.turning}`)
        : (o.type === 'anniversary' ? 'Anniv' : 'B’day');
const OCCASION_YEAR_UNKNOWN_MAX = 1900;
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const ymdYearKnown = (ymd) => (YMD.test(String(ymd || '')) ? Number(String(ymd).slice(0, 4)) > OCCASION_YEAR_UNKNOWN_MAX : null);

/* Customer 360's "Correct date" hands over one customer's dates (W4-04).
   Only a well-formed hand-off opens the drawer; anything else is ignored. */
const correctionRowFrom = (handoff) => {
    if (!handoff || typeof handoff !== 'object') return null;
    const branchId = Number(handoff.branchId);
    const customerId = typeof handoff.customerId === 'string' ? handoff.customerId.trim() : '';
    if (!Number.isSafeInteger(branchId) || branchId <= 0 || !customerId || customerId.length > 100) return null;
    const date = (value) => (YMD.test(String(value || '')) ? String(value) : '');
    return {
        branch_id: branchId,
        customer_id: customerId,
        customer_name: typeof handoff.customerName === 'string' ? handoff.customerName : '',
        showroom_code: typeof handoff.showroomCode === 'string' ? handoff.showroomCode : '',
        birthday: date(handoff.birthday),
        anniversary: date(handoff.anniversary),
        birthday_sp: date(handoff.birthdaySource) || null,
        anniversary_sp: date(handoff.anniversarySource) || null,
        birthday_corrected: handoff.birthdayCorrected === true,
        anniversary_corrected: handoff.anniversaryCorrected === true,
        birthday_year_known: ymdYearKnown(handoff.birthday),
        anniversary_year_known: ymdYearKnown(handoff.anniversary),
    };
};

/* Auth-scoped photo → object URL; revoked on unmount. */
function CelebPhoto({ id, className, alt = 'Celebration photo' }) {
    const [url, setUrl] = useState(null);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        let alive = true; let made = null;
        setUrl(null); setFailed(false);
        celebrationsApi.photoObjectUrl(id)
            .then((u) => { if (alive) { setUrl(u); made = u; } else URL.revokeObjectURL(u); })
            .catch(() => { if (alive) setFailed(true); });
        return () => { alive = false; if (made) URL.revokeObjectURL(made); };
    }, [id]);
    if (failed) return <span className="celeb-orig">Photo unavailable</span>;
    if (!url) return <span className={`celeb-thumb celeb-thumb--loading ${className || ''}`} aria-label="Loading celebration photo" />;
    return <img src={url} alt={alt} className={`celeb-thumb ${className || ''}`} />;
}

export default function Celebrations() {
    usePageHeaderSet({
        label: 'CRM',
        title: 'Celebrations',
        tag: 'Birthdays & anniversaries — call to wish, track, and celebrate.',
    });
    const { user } = useAuth(); // staff-only via the route; data scoped server-side
    /* RSO ('user') may VIEW their own customers + set call status / mark celebration
       / add photo. Correcting a wrong date + the Data Issues analysis = manager+. */
    const canManage = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager'].includes(user?.role);
    const location = useLocation();
    const navigate = useNavigate();
    /* Read once: the hand-off is cleared from history as soon as it is used. */
    const [dateHandoff] = useState(() => correctionRowFrom(location.state?.correctDatesFor));

    const [sp, setSp] = useSearchParams();
    const [from, setFrom] = useState(sp.get('from') || todayYMD());
    const [to,   setTo]   = useState(sp.get('to')   || todayYMD());
    const [q, setQ] = useState(sp.get('q') || '');
    const [qDeb, setQDeb] = useState(q.trim());
    const [branchId, setBranchId] = useState(sp.get('branchId') || '');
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
    useEffect(() => { setPage(1); }, [from, to, qDeb, branchId, rso, callStatus, photoSubmitted]);

    useEffect(() => {
        const next = new URLSearchParams(sp);
        next.set('from', from); next.set('to', to);
        if (qDeb) next.set('q', qDeb); else next.delete('q');
        if (branchId) next.set('branchId', branchId); else next.delete('branchId');
        if (rso) next.set('rso', rso); else next.delete('rso');
        if (callStatus) next.set('callStatus', callStatus); else next.delete('callStatus');
        if (photoSubmitted) next.set('photoSubmitted', photoSubmitted); else next.delete('photoSubmitted');
        next.set('page', String(page));
        setSp(next, { replace: true });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [from, to, qDeb, branchId, rso, callStatus, photoSubmitted, page]);

    /* Paged register — every filter that changes the response is in the key so
       each variant caches independently; the current page stays visible while
       the next loads (placeholderData). */
    const listKey = ['crm', 'celebrations', {
        from, to, branchId, rso, callStatus, photoSubmitted,
        q: qDeb, page, perPage: PAGINATION_PAGE_SIZE,
    }];
    const listQ = useApiQuery(
        listKey,
        () => celebrationsApi.list({
            from, to, branchId, rso, callStatus, photoSubmitted,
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
        { enabled: canManage, retry: 0 },
    );
    const issues = issuesQ.data;

    /* Celebrations-done report (showroom + RSO, windowed). */
    const repQ = useApiQuery(
        ['crm', 'celebrations-report', { from, to, branchId }],
        () => celebrationsApi.report({ from, to, branchId }),
        { retry: 0 },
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

    const preset = (from === todayYMD() && to === todayYMD()) ? 'today'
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
        setRso('');
    };

    const resetListFilters = () => {
        setQ('');
        setQDeb('');
        setBranchId('');
        setRso('');
        setCallStatus('');
        setPhotoSubmitted('');
        setPage(1);
    };

    const activeFilters = [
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
            { key: 'showroom', label: 'Showroom', text: true }, { key: 'cust_id', label: 'Cust ID', text: true },
            { key: 'name', label: 'Name' }, { key: 'mobile', label: 'Mobile', text: true },
            { key: 'rso_emp', label: 'RSO Emp Code', text: true }, { key: 'rso_name', label: 'RSO Name' },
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
            const meta = {
                report: 'Celebration date issues — wrong or corrected birthdays and anniversaries',
                scope: 'Customers within your access',
                filters: [['Period', 'All time']],
                dateBasis: 'Birthday and anniversary are calendar dates; a corrected date replaces the source date and the source date is kept beside it',
                coverage: 'Dates flagged or corrected in this app',
            };
            downloadCsv('celebration-date-issues.csv', toReportCsv(meta, all.rows.map(flat), cols));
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
        /* The applied filters, named the way the filter bar names them. */
        const optionLabel = (list, value, fallback) => (value ? list.find((item) => item.value === value)?.label || value : fallback);
        const filters = [
            ['From', from], ['To', to],
            ['Showroom', optionLabel(shopOptions, branchId, 'All showrooms')],
            ['RSO', optionLabel(rsoOptions, rso, 'All RSOs')],
            ['Call status', optionLabel(STATUS_OPTS, callStatus, 'All call statuses')],
            ['Photo', optionLabel(PHOTO_FILTER_OPTS, photoSubmitted, 'All photo statuses')],
            ['Search', qDeb || 'None'],
        ];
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
                { from, to, branchId, rso, callStatus, photoSubmitted, q: qDeb },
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
                { key: 'showroom',   label: 'Showroom', text: true },
                { key: 'cust_id',    label: 'Cust ID', text: true },
                { key: 'name',       label: 'Name' },
                { key: 'mobile',     label: 'Mobile', text: true },
                { key: 'rso_emp',    label: 'RSO Emp Code', text: true },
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
            const meta = {
                report: 'Celebrations register — birthdays and anniversaries',
                scope: 'Customers within your access',
                filters,
                dateBasis: 'Celebration day (birthday or anniversary, corrected date when set) in the chosen India calendar window, end day inclusive',
                coverage: 'Birthdays and anniversaries in the CRM customer register, with corrections made in this app',
            };
            downloadCsv(`celebrations-${from}-to-${to}.csv`, toReportCsv(meta, (all.rows || []).map(flat), cols));
            toast.success(`${all.rows?.length || 0} rows downloaded.`, { id: tid });
        } catch (e) {
            toast.error(getApiErrorMessage(e, 'Could not prepare download.'), { id: tid });
        }
    };

    /* ── inline call-status (optimistic + KPI refresh) ── */
    const pendingStatus = useRef(new Set());
    const [statusBusy, setStatusBusy] = useState(new Set());
    const rowKey = (row) => `${row.branch_id}-${row.customer_id}-${row.celebration_date}`;
    const setStatus = async (row, call_status) => {
        if (isLockedMonth(row.celebration_date)) return;   // previous-month rows are frozen
        const key = rowKey(row);
        if (pendingStatus.current.has(key)) return;
        pendingStatus.current.add(key); setStatusBusy(new Set(pendingStatus.current));
        /* Optimistically patch the cached page so the dropdown updates at once. */
        queryClient.setQueryData(listKey, (d) => (d ? { ...d, rows: d.rows.map((r) =>
            (`${r.branch_id}-${r.customer_id}-${r.celebration_date}` === key ? { ...r, call_status } : r)) } : d));
        try {
            /* A status change is its own history entry; the earlier remark is
               not sent again (it would be recorded twice). */
            await celebrationsApi.update({
                branchId: row.branch_id, custId: row.customer_id, celebrationDate: row.celebration_date,
                call_status, celebrated: row.celebrated, notes: null,
            });
            queryClient.invalidateQueries({ queryKey: ['crm', 'celebrations'] });
            queryClient.invalidateQueries({ queryKey: ['crm', 'celebrations-issues'] });
        } catch (e) {
            toast.error(getApiErrorMessage(e, 'Could not update status.'));
            queryClient.setQueryData(listKey, (d) => d ? { ...d, rows: d.rows.map((r) => rowKey(r) === key ? { ...r, call_status: row.call_status } : r) } : d);
            queryClient.invalidateQueries({ queryKey: ['crm', 'celebrations'] });   // revert optimistic patch to server truth
        } finally {
            pendingStatus.current.delete(key); setStatusBusy(new Set(pendingStatus.current));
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

    /* The remark box starts empty: a new remark is added to the history and
       never replaces an earlier one. */
    const openCeleb = (row) => {
        setCelebRow(row); setFile(null);
        if (preview) URL.revokeObjectURL(preview);
        setPreview(null); setCelChecked(!!row.celebrated); setNotes('');
    };
    const clearCeleb = () => {
        if (preview) URL.revokeObjectURL(preview);
        setCelebRow(null); setFile(null); setPreview(null); setNotes('');
    };
    const celebDirty = Boolean(celebRow) && Boolean(file || notes.trim() || celChecked !== !!celebRow.celebrated);
    useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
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
        try {
            if (file) {
                await celebrationsApi.uploadPhoto({
                    branchId: celebRow.branch_id, custId: celebRow.customer_id,
                    celebrationDate: celebRow.celebration_date, file,
                });
            }
            await celebrationsApi.update({
                branchId: celebRow.branch_id, custId: celebRow.customer_id, celebrationDate: celebRow.celebration_date,
                call_status: celebRow.call_status || 'pending',
                celebrated: celChecked,
                notes: notes.trim() || null,
            });
            toast.success(notes.trim() ? 'Saved. The remark was added to the history.' : 'Saved.');
            clearCeleb();
            queryClient.invalidateQueries({ queryKey: ['crm', 'celebrations'] });
            queryClient.invalidateQueries({ queryKey: ['crm', 'celebrations-report'] });
        } catch (e) { toast.error(getApiErrorMessage(e, 'Could not save.')); }
        finally { setSaving(false); }
    };

    /* ── Log another attempt (W11-02, OQ-15) ── */
    const [attemptRow, setAttemptRow] = useState(null);
    const [attempt, setAttempt] = useState(null);
    const [attemptErrors, setAttemptErrors] = useState({});
    const [attemptBusy, setAttemptBusy] = useState(false);
    const attemptSaving = useRef(false);
    /* The call-answer list and its labels, from the follow-ups filter options
       (shared cache with Customer Follow-ups). Read once a drawer needs it. */
    const dispositionsQ = useApiQuery(
        ['crm', 'follow-up-filter-options'],
        ({ signal }) => crmApi.followUpFilterOptions({ signal }),
        { staleTime: 60_000, retry: 0, enabled: Boolean(attemptRow || celebRow) },
    );
    const dispositionNames = dispositionsQ.data?.dispositions || [];
    const attemptAnswers = occasionDispositions(dispositionsQ.data?.dispositions);
    const backdateHours = Number(dispositionsQ.data?.attempt_backdate_hours) || ATTEMPT_BACKDATE_HOURS;

    const openAttempt = (row) => {
        const at = toIstInput(Date.now());
        const status = CALL_STATUSES.has(row.call_status) ? row.call_status : 'no_answer';
        setAttemptRow(row);
        /* One request key per attempt: every retry of this form sends it again. */
        setAttempt({ status, initialStatus: status, at, initialAt: at, disposition: '', notes: '', key: newRequestKey() });
        setAttemptErrors({});
    };
    const closeAttempt = () => {
        if (attemptSaving.current) return;
        setAttemptRow(null); setAttempt(null); setAttemptErrors({});
    };
    const attemptDirty = Boolean(attempt) && Boolean(attempt.notes.trim() || attempt.disposition
        || attempt.at !== attempt.initialAt || attempt.status !== attempt.initialStatus);
    const attemptReached = Boolean(attempt) && REACHED_STATUSES.has(attempt.status);
    const updateAttempt = (field, value) => {
        setAttempt((current) => {
            if (!current) return current;
            const next = { ...current, [field]: value };
            /* An answer belongs only to a call that reached the customer. */
            if (field === 'status' && !REACHED_STATUSES.has(value)) next.disposition = '';
            return next;
        });
        setAttemptErrors((current) => (current[field] || current.form ? { ...current, [field]: undefined, form: undefined } : current));
    };
    const attemptProblems = (draft) => {
        const problems = {};
        if (!CALL_STATUSES.has(draft.status)) problems.status = 'Choose the call result.';
        const at = fromIstInput(draft.at);
        const now = Date.now();
        if (!at) problems.at = 'Choose when the call happened.';
        else if (at.getTime() > now + 60_000) problems.at = 'A call cannot be logged for a later time.';
        else if (at.getTime() < now - backdateHours * 3_600_000) problems.at = `A call can be backdated by up to ${backdateHours} hours.`;
        if (draft.disposition === 'do_not_contact' && !draft.notes.trim()) {
            problems.notes = 'Enter why the customer asked not to be contacted.';
        }
        if (draft.notes.trim().length > REMARK_MAX) problems.notes = `Keep the remark within ${REMARK_MAX} characters.`;
        return problems;
    };
    const saveAttempt = async () => {
        if (attemptSaving.current || !attemptRow || !attempt) return;
        if (isLockedMonth(attemptRow.celebration_date)) {
            toast.error('This celebration is from a previous month — it can no longer be updated.');
            return;
        }
        const problems = attemptProblems(attempt);
        if (Object.keys(problems).length) { setAttemptErrors(problems); return; }
        const remark = attempt.notes.trim();
        attemptSaving.current = true;
        setAttemptBusy(true);
        setAttemptErrors({});
        try {
            const result = await celebrationsApi.update({
                branchId: attemptRow.branch_id, custId: attemptRow.customer_id, celebrationDate: attemptRow.celebration_date,
                call_status: attempt.status,
                celebrated: attemptRow.celebrated,
                notes: remark || null,
                attemptedAt: fromIstInput(attempt.at).toISOString(),
                disposition: REACHED_STATUSES.has(attempt.status) && attempt.disposition ? attempt.disposition : null,
                requestKey: attempt.key,
            });
            toast.success(result?.contact_restriction_changed
                ? 'Call logged · customer marked do not contact.'
                : result?.history?.replayed ? 'This call was already logged.' : 'Call logged.');
            setAttemptRow(null); setAttempt(null);
            queryClient.invalidateQueries({ queryKey: ['crm', 'celebrations'] });
            queryClient.invalidateQueries({ queryKey: ['crm', 'celebrations-issues'] });
        } catch (e) {
            const status = e?.response?.status;
            const message = getApiErrorMessage(e, 'The call was not logged. Try again.');
            if (status === 409 || status === 403) {
                /* Already logged under this key with other details, or the
                   customer can no longer be called: re-read the register. */
                toast.error(message);
                setAttemptRow(null); setAttempt(null);
                queryClient.invalidateQueries({ queryKey: ['crm', 'celebrations'] });
            } else if (status === 400 && ATTEMPT_TIME_ERROR.test(message)) {
                setAttemptErrors({ at: message });
            } else if (status === 400 && /not to be contacted/i.test(message)) {
                setAttemptErrors({ notes: message });
            } else {
                /* The same request key goes with the retry. */
                setAttemptErrors({ form: `${message} Saving again will not log the call twice.` });
            }
        } finally {
            attemptSaving.current = false;
            setAttemptBusy(false);
        }
    };
    const attemptLocked = attemptRow ? isLockedMonth(attemptRow.celebration_date) : false;
    const nowInput = toIstInput(Date.now());
    const earliestInput = toIstInput(Date.now() - backdateHours * 3_600_000);

    /* ── edit-dates drawer (correct a wrong birthday / anniversary) ── */
    const [editRow, setEditRow] = useState(null);
    const [editBday, setEditBday] = useState('');
    const [editAnniv, setEditAnniv] = useState('');
    const [editReason, setEditReason] = useState('');
    const [reasonError, setReasonError] = useState('');
    const [savingEdit, setSavingEdit] = useState(false);

    const openEdit = (row) => {
        setEditRow(row); setEditBday(row.birthday || ''); setEditAnniv(row.anniversary || '');
        setEditReason(''); setReasonError('');
    };
    /* Customer 360 → "Correct date": open this customer's drawer at once
       (managers only, as the server enforces), then replace the history entry
       without the hand-off so Back or a reload never reopens it. */
    const handoffUsed = useRef(false);
    useEffect(() => {
        if (handoffUsed.current || !location.state?.correctDatesFor) return;
        handoffUsed.current = true;
        if (dateHandoff && canManage) openEdit(dateHandoff);
        navigate(`${window.location.pathname}${window.location.search}`, { replace: true, state: null });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const editChanges = editRow ? [
        ...((editBday || '') !== (editRow.birthday || '') ? [{ field: 'birthday', value: editBday || '' }] : []),
        ...((editAnniv || '') !== (editRow.anniversary || '') ? [{ field: 'anniversary', value: editAnniv || '' }] : []),
    ] : [];
    const editDirty = Boolean(editRow) && Boolean(editChanges.length || editReason.trim());
    const closeEdit = () => setEditRow(null);
    const changeReason = (value) => {
        setEditReason(value);
        if (reasonError) setReasonError(reasonProblem(value) || '');
    };
    const saveEdit = async () => {
        if (!editRow) return;
        const changes = editChanges;
        if (!changes.length) { setEditRow(null); return; }
        /* Checked here first so the field says what is missing; the server
           checks again, and its 422 lands on the same field. */
        const problem = reasonProblem(editReason);
        if (problem) { setReasonError(problem); return; }
        const reason = editReason.trim();
        setSavingEdit(true);
        let saved = 0;
        try {
            for (const ch of changes) {
                await celebrationsApi.correctDate({ branchId: editRow.branch_id, custId: editRow.customer_id, ...ch, reason });
                saved += 1;
            }
            toast.success('Date(s) corrected. Export to fix the source.');
            setEditRow(null);
            queryClient.invalidateQueries({ queryKey: ['crm', 'celebrations'] });
            queryClient.invalidateQueries({ queryKey: ['crm', 'celebrations-issues'] });
        } catch (e) {
            const code = e?.response?.data?.code;
            if (code === 'REASON_REQUIRED' || code === 'REASON_TOO_LONG') {
                setReasonError(getApiErrorMessage(e, 'Give a reason for this correction.'));
            } else {
                toast.error(getApiErrorMessage(e, 'Could not correct date.'));
            }
            /* A birthday saved before a failed anniversary is already corrected. */
            if (saved) {
                queryClient.invalidateQueries({ queryKey: ['crm', 'celebrations'] });
                queryClient.invalidateQueries({ queryKey: ['crm', 'celebrations-issues'] });
            }
        }
        finally { setSavingEdit(false); }
    };

    /* Celebrate drawer lock — the open row is frozen if it's a previous month. */
    const celebLocked = celebRow ? isLockedMonth(celebRow.celebration_date) : false;
    const occasionCell = (row) => <span className="celeb-occ">
        <span className="celeb-occ__date">{row.celebration_md}</span>
        <span className="celeb-occ__badges">
            {(row.occasions || []).map((occasion, index) => <span key={index} className={`celeb-badge celeb-badge--${occasion.type}`}
                title={`${occasion.type === 'anniversary' ? 'Anniversary' : 'Birthday'}: ${occasion.date}${occasion.year_known === false ? ' (year not recorded)' : ''}${occasion.corrected ? ' (corrected)' : ''}`}>
                {occasion.type === 'anniversary' ? <IconHeart size={11} /> : <IconCake size={11} />}
                {ageText(occasion)}{occasion.corrected && <span className="celeb-corr" title="Date corrected">•</span>}
            </span>)}
            {canManage && <AppButton variant="ghost" size="sm" onClick={() => openEdit(row)}
                title="Correct birthday / anniversary" aria-label="Correct date" icon={<IconEdit size={12} />} />}
        </span>
    </span>;
    /* The latest history entry under the status, and the way into the rest. */
    const latestEntry = (row) => {
        if (!Array.isArray(row.call_history)) return row.notes ? `Note: ${row.notes}` : null;
        const [latest] = row.call_history;
        if (!latest) return row.notes ? `Earlier note: ${row.notes}` : 'No call recorded yet';
        return [historyTitle(latest, dispositionNames), entryTime(latest), latest.actor_name, latest.remark].filter(Boolean).join(' · ');
    };
    const statusCell = (row) => {
        const restricted = isRestricted(row);
        const options = restricted
            ? STATUS_OPTS.filter((item) => !CALL_STATUSES.has(item.value) || item.value === row.call_status)
            : STATUS_OPTS;
        const entry = latestEntry(row);
        const count = Number(row.call_history_total) || 0;
        /* Logging a call needs an editable month and a callable customer. */
        const canLog = !isLockedMonth(row.celebration_date) && !restricted;
        const logged = Number(row.call_attempts) > 0 || CALL_STATUSES.has(row.call_status);
        return <span style={CELL_STACK}>
            <AppDropdown className="celeb-status-control" options={options}
                value={row.call_status} onChange={(value) => setStatus(row, value)}
                disabled={isLockedMonth(row.celebration_date) || statusBusy.has(rowKey(row))}
                allowClear={false} searchable={false}
                hint={isLockedMonth(row.celebration_date) ? 'Previous month · view only'
                    : restricted ? `${restrictionLabel(row)} · no calls` : undefined}
                aria-label="Call status" />
            {entry && <small className="celeb-orig" title={entry}>{entry}</small>}
            {count > 1 && <AppButton variant="text" size="sm" onClick={() => openCeleb(row)}>{`History · ${count} entries`}</AppButton>}
            {canLog && <AppButton variant="text" size="sm" icon={<IconPhone size={12} />}
                disabled={statusBusy.has(rowKey(row))} onClick={() => openAttempt(row)}>
                {logged ? 'Log another attempt' : 'Log a call'}
            </AppButton>}
        </span>;
    };
    const celebrationCell = (row) => {
        const locked = isLockedMonth(row.celebration_date);
        if (row.celebrated && row.has_photo) return <AppButton variant="ghost" size="sm" disabled={statusBusy.has(rowKey(row))} onClick={() => openCeleb(row)} aria-label="View celebration photo">
            <CelebPhoto id={row.celebration_id} />
        </AppButton>;
        if (row.celebrated) return <AppButton variant="ghost" size="sm" disabled={statusBusy.has(rowKey(row))} onClick={() => openCeleb(row)} icon={<IconCheckCircle size={14} />}
            title={locked ? 'Celebrated — previous month (view only)' : 'Celebrated — add a photo'}>Done</AppButton>;
        if (locked) return <span className="celeb-locked"><IconLock size={12} /> Locked</span>;
        return <AppButton variant="secondary" size="sm" disabled={statusBusy.has(rowKey(row))} onClick={() => openCeleb(row)} icon={<IconImage size={13} />}>Celebrate</AppButton>;
    };
    /* A customer who asked not to be contacted keeps their number on screen
       but gets no tap-to-call link (OQ-06); a masked number is never dialled. */
    const callable = (row) => Boolean(row.mobile) && !isRestricted(row) && row.contact_masked !== true;
    const customerCell = (row) => <span className="celeb-cust">
        <span className="sov-entity__name" title={row.customer_name || ''}>{row.customer_name || '—'}</span>
        <span className="celeb-cust__sub"><span className="sov-code sov-code--soft">{row.customer_id}</span>
            {callable(row) ? <a className="celeb-tel" href={`tel:${row.mobile}`} title={`Call ${row.mobile}`}><IconPhone size={11} />{row.mobile}</a>
                : row.mobile ? <span className="celeb-tel celeb-tel--none">{row.mobile}</span>
                    : <span className="celeb-tel celeb-tel--none">No mobile</span>}
            {isRestricted(row) && <span className="pill pill-danger" title={row.contact_restriction?.reason || undefined}>{restrictionLabel(row)}</span>}
        </span>
    </span>;

    return (
        <div className="page crx">
            {/* ── Toolbar ── */}
            <div className="sov-toolbar crx-date-toolbar" role="group" aria-label="Celebrations filters">
                <div className="sov-toolbar__presets">
                    <AppButton size="sm" variant={preset === 'today' ? 'secondary' : 'ghost'} aria-pressed={preset === 'today'}
                        onClick={() => { setFrom(todayYMD()); setTo(todayYMD()); }}>Today</AppButton>
                    <AppButton size="sm" variant={preset === 'month' ? 'secondary' : 'ghost'} aria-pressed={preset === 'month'}
                        onClick={() => { setFrom(firstOfMonth()); setTo(lastOfMonth()); }}>This Month</AppButton>
                </div>
                <div className="sov-toolbar__dates">
                    <AppDatePicker label="From date" value={from} max={to} min={shiftYmd(to, 1 - MAX_WINDOW_DAYS)}
                        onChange={(value) => {
                            if (!value) return;
                            if (!windowFits(value, to)) { toast.error(WINDOW_MESSAGE); return; }
                            setFrom(value);
                        }} />
                    <span className="sov-toolbar__arrow" aria-hidden>→</span>
                    <AppDatePicker label="To date" value={to} min={from} max={shiftYmd(from, MAX_WINDOW_DAYS - 1)}
                        onChange={(value) => {
                            if (!value) return;
                            if (!windowFits(from, value)) { toast.error(WINDOW_MESSAGE); return; }
                            setTo(value);
                        }} />
                </div>
                <div className="sov-toolbar__end">
                    <AppButton variant="secondary" size="sm" onClick={exportCsv} disabled={!total}
                               icon={<IconDownload size={13} />}>Export CSV</AppButton>
                    <AppButton variant="secondary" size="sm" loading={busy}
                        onClick={load} icon={<IconRefresh size={15} />}>Refresh</AppButton>
                </div>
            </div>

            <AsyncContentRegion busy={busy} ready={Boolean(data) || Boolean(err)} minHeight="var(--space-24)"
                skeleton={<div className="sov-kpis">{[
                    ['To Wish', <IconCake size={16} />], ['To Call', <IconPhone size={16} />],
                    ['Wished', <IconCheck size={16} />], ['Celebrated', <IconCheckCircle size={16} />],
                ].map(([label, icon]) =>
                    <CrmKpiCard key={label} label={label} icon={icon} value={<span className="kpi__sk" aria-hidden>&nbsp;&nbsp;</span>} sub="Loading…" />
                )}</div>}>
                {/* ── KPIs ── */}
                <div className="sov-kpis">
                    <CrmKpiCard accent="indigo" icon={<IconCake size={16} />}
                        label="To Wish" value={data ? fmtN(kpis.total) : '—'} sub="in this window" />
                    <CrmKpiCard accent="amber" icon={<IconPhone size={16} />}
                        label="To Call" value={data ? fmtN(kpis.pending) : '—'} sub="pending wishes" />
                    <CrmKpiCard accent="emerald" icon={<IconCheck size={16} />}
                        label="Wished" value={data ? fmtN(kpis.wished) : '—'} sub={data ? `${safePct(kpis.wished, kpis.total)}% done` : 'Data unavailable'} />
                    <CrmKpiCard accent="violet" icon={<IconCheckCircle size={16} />}
                        label="Celebrated" value={data ? fmtN(kpis.celebrated) : '—'} sub="with photo proof" />
                </div>

            </AsyncContentRegion>

                {/* ── Register ── */}
                <Section
                    id="celeb-list"
                    title="Celebrations"
                    sub={data ? `${fmtN(total)} to wish${qDeb ? ` · matching “${qDeb}”` : ''}` : (err ? 'Data unavailable' : 'Loading celebrations…')}
                    defaultOpen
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
                    <p className="celeb-register-note">Call statuses are staff entries. Tap-to-call opens your device; connection and duration are not verified here.
                        {' '}Every call and remark is kept in the customer&apos;s history; a new remark never replaces an earlier one.
                        {' '}A customer marked do not contact is labelled and can only be marked Pending or Skip.</p>
                    {listQ.backgroundError && <p className="celeb-register-note" role="status">Refresh failed. Previously loaded celebrations remain visible.</p>}
                    <AppDataTable id="celeb-list-rows" caption="Celebrations" columns={[
                        { key: 'showroom_code', label: 'Showroom', render: (row) => <span className="sov-code">{row.showroom_code || '—'}</span> },
                        { key: 'customer_name', label: 'Customer', render: customerCell },
                        { key: 'rso_name', label: 'RSO', render: (row) => <RsoCell name={row.rso_name} empCode={row.rso_emp_code} raw={row.rso_name_raw} /> },
                        { key: 'celebration_date', label: 'Occasion', render: occasionCell },
                        { key: 'call_status', label: 'Call status', render: statusCell },
                        { key: 'celebrated', label: 'Celebrate', render: celebrationCell },
                    ]} rows={rows} getRowId={rowKey}
                        loading={listQ.loading && !err} refreshing={busy && Boolean(data)}
                        error={err ? 'Celebrations could not load. Try again.' : null} onRetry={load}
                        emptyTitle="No celebrations in this window" emptyMessage="Adjust the date range or clear filters to review another group."
                        pagination={{ page, pageCount: data ? totalPages : 0, totalRecords: data ? total : 0, onChange: setPage, loading: busy }}
                        mobileCard={(row) => <MobileDataCard title={customerCell(row)} meta={row.showroom_code || 'Showroom unavailable'} fields={[
                            { label: 'Occasion', value: occasionCell(row) },
                            { label: 'RSO', value: <RsoCell name={row.rso_name} empCode={row.rso_emp_code} raw={row.rso_name_raw} /> },
                            { label: 'Call status', value: statusCell(row) },
                            { label: 'Celebrate', value: celebrationCell(row) },
                        ]} />}
                    />
                </Section>

            {data && <>
                {/* ── Celebrations DONE report — independent paginated aggregate registers ── */}
                <CrmBreakdown
                    id="celeb-report-showrooms"
                    defaultOpen={false}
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
                    defaultOpen={false}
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
            </>}

            {/* ── Celebrate drawer ── */}
            <FormDrawer
                open={!!celebRow} title="Celebrate" sub="Mark celebrated, add a photo and add a remark to the call history."
                onClose={clearCeleb} width={460} isDirty={celebDirty} busy={saving}
                discardTitle="Discard unsaved changes?" discardMessage="Your remark, photo selection and celebrated mark have not been saved."
                discardConfirmLabel="Discard changes"
                footer={({ requestClose }) => (
                    <div className="entity-form-foot">
                        <div className="entity-form-foot__actions">
                            <AppButton variant="ghost" size="md" onClick={requestClose}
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
                                {callable(celebRow) && (
                                    <a className="celeb-tel" href={`tel:${celebRow.mobile}`}>
                                        <IconPhone size={12} />{celebRow.mobile}
                                    </a>
                                )}
                            </p>
                        </div>

                        {isRestricted(celebRow) && (
                            <p className="celeb-orig" role="status">
                                <strong>{restrictionLabel(celebRow)}.</strong> {celebRow.contact_restriction?.reason ? `${celebRow.contact_restriction.reason}. ` : ''}
                                The customer asked not to be contacted, so no call is made. You can still add a remark, a photo or mark Skip.
                            </p>
                        )}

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
                                <AppButton variant="secondary" icon={<IconUpload size={18} />}
                                     onClick={() => fileRef.current?.click()}>
                                    {file ? file.name : (celebRow.has_photo ? 'Replace celebration photo' : 'Upload celebration photo (JPG / PNG)')}
                                </AppButton>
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

                        <AppTextarea label="Notes (optional)" rows={3} value={notes} maxLength={2000}
                            onChange={setNotes} disabled={celebLocked || saving}
                            hint="Added to the call history with your name and the time. Earlier remarks stay."
                            placeholder="e.g. wished on call, gift sent, visited showroom…" />

                        <section aria-label="Call history" style={CELL_STACK}>
                            <strong>Call history</strong>
                            {!Array.isArray(celebRow.call_history) ? (
                                <p className="celeb-orig">
                                    Call history is not available on this server yet.{celebRow.notes ? ` Current note: ${celebRow.notes}` : ''}
                                </p>
                            ) : celebRow.call_history.length === 0 ? (
                                <p className="celeb-orig">
                                    No call or remark is recorded yet.{celebRow.notes ? ` Note saved before history was kept: ${celebRow.notes}` : ''}
                                </p>
                            ) : (
                                <>
                                    <ol style={HISTORY_LIST}>
                                        {celebRow.call_history.map((event) => (
                                            <li key={event.id} style={HISTORY_ITEM}>
                                                <strong>{historyTitle(event, dispositionNames)}</strong>
                                                <small className="celeb-orig">
                                                    {entryTime(event)} · {event.actor_name || 'Not recorded'}
                                                    {event.attempt_at && event.entered_at && event.attempt_at !== event.entered_at ? ` · entered ${istStamp(event.entered_at)}` : ''}
                                                </small>
                                                {event.remark && <span>{event.remark}</span>}
                                            </li>
                                        ))}
                                    </ol>
                                    {Number(celebRow.call_history_total) > celebRow.call_history.length && celebRow.occasion_task_id && (
                                        <Link className="celeb-tel" to="/crm/follow-ups" state={{ taskId: String(celebRow.occasion_task_id) }}>
                                            {`All ${celebRow.call_history_total} history entries`}
                                        </Link>
                                    )}
                                </>
                            )}
                        </section>
                    </div>
                )}
            </FormDrawer>

            {/* ── Log another attempt drawer ── */}
            <FormDrawer
                open={Boolean(attemptRow && attempt)}
                title={attemptRow && (Number(attemptRow.call_attempts) > 0 || CALL_STATUSES.has(attemptRow.call_status)) ? 'Log another attempt' : 'Log a call'}
                sub="Each call is kept in the customer’s history with its own time, even when the result is the same as before."
                onClose={closeAttempt} width={460} isDirty={attemptDirty} busy={attemptBusy}
                discardTitle="Discard this call?" discardMessage="The call has not been logged. Discard the result, time and remark you entered?"
                discardConfirmLabel="Discard call"
                footer={({ requestClose }) => (
                    <div className="entity-form-foot">
                        <div className="entity-form-foot__actions">
                            <AppButton variant="ghost" size="md" onClick={requestClose}
                                       disabled={attemptBusy} icon={<IconX size={13} />}>Cancel</AppButton>
                            <AppButton variant="primary" size="md" onClick={saveAttempt}
                                       loading={attemptBusy} disabled={attemptLocked} icon={<IconPhone size={13} />}>
                                {attemptBusy ? 'Saving…' : 'Log call'}
                            </AppButton>
                        </div>
                    </div>
                )}
            >
                {attemptRow && attempt && (
                    <form className="drawer-form" noValidate onSubmit={(event) => { event.preventDefault(); saveAttempt(); }}>
                        <div className="celeb-ctx">
                            <div className="celeb-ctx__top">
                                <span className="sov-code">{attemptRow.showroom_code}</span>
                                <span className="celeb-ctx__name">{attemptRow.customer_name || '—'}</span>
                            </div>
                            <p className="celeb-ctx__meta">
                                <span>{attemptRow.celebration_md}</span>
                                <span>{`Now: ${statusLabel(attemptRow.call_status)}`}</span>
                                {callable(attemptRow) && (
                                    <a className="celeb-tel" href={`tel:${attemptRow.mobile}`}>
                                        <IconPhone size={12} />{attemptRow.mobile}
                                    </a>
                                )}
                            </p>
                        </div>
                        <AppDropdown
                            label="Call result"
                            value={attempt.status}
                            onChange={(value) => updateAttempt('status', value || attempt.status)}
                            options={CALL_RESULT_OPTS}
                            allowClear={false}
                            searchable={false}
                            disabled={attemptBusy}
                            error={attemptErrors.status}
                            required
                        />
                        <AppInput
                            label="Called at (IST)"
                            type="datetime-local"
                            value={attempt.at}
                            onChange={(value) => updateAttempt('at', value)}
                            min={earliestInput}
                            max={nowInput}
                            hint={`When the call happened. Now by default; up to ${backdateHours} hours back.`}
                            error={attemptErrors.at}
                            disabled={attemptBusy}
                            required
                        />
                        {attemptReached && (
                            <AppDropdown
                                label="Customer’s answer"
                                value={attempt.disposition}
                                onChange={(value) => updateAttempt('disposition', value || '')}
                                options={[{ value: '', label: 'Not recorded' }, ...attemptAnswers]}
                                allowClear={false}
                                searchable={false}
                                loading={dispositionsQ.loading}
                                disabled={attemptBusy || Boolean(dispositionsQ.error)}
                                error={dispositionsQ.error ? 'The answer list could not load. The call can still be logged without an answer.' : undefined}
                                hint="Optional. Do not contact also stops future calls to this customer."
                            />
                        )}
                        <AppTextarea
                            label={attempt.disposition === 'do_not_contact' ? 'Reason for do not contact' : 'Remark (optional)'}
                            rows={3}
                            value={attempt.notes}
                            maxLength={REMARK_MAX}
                            onChange={(value) => updateAttempt('notes', value)}
                            disabled={attemptBusy}
                            required={attempt.disposition === 'do_not_contact'}
                            error={attemptErrors.notes}
                            hint="Added to the call history with your name. Earlier remarks stay."
                        />
                        {attemptLocked && (
                            <p className="celeb-lockbanner">
                                <IconLock size={13} /> This celebration is from a previous month — calls can no longer be logged on it.
                            </p>
                        )}
                        {attemptErrors.form && <p className="celeb-orig" role="alert">{attemptErrors.form}</p>}
                    </form>
                )}
            </FormDrawer>

            {/* ── Edit-dates drawer ── */}
            <FormDrawer
                open={!!editRow} title="Correct dates"
                sub="Fix a wrong birthday / anniversary. Saved as an override + exportable to fix the source."
                onClose={closeEdit} width={440} isDirty={editDirty} busy={savingEdit}
                discardTitle="Discard unsaved changes?" discardMessage="Your birthday and anniversary corrections and their reason have not been saved."
                discardConfirmLabel="Discard changes"
                footer={({ requestClose }) => (
                    <div className="entity-form-foot">
                        <div className="entity-form-foot__actions">
                            <AppButton variant="ghost" size="md" onClick={requestClose}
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
                        <div>
                            <AppDatePicker label="Birthday" max={todayYMD()} value={editBday}
                                   onChange={setEditBday} />
                            {editRow.birthday_year_known === false && editBday === editRow.birthday && (
                                <span className="celeb-orig">The source gives day and month only (stored with year {editRow.birthday.slice(0, 4)}); no age is shown. Enter the real year if the customer confirms it.</span>
                            )}
                            {editRow.birthday_corrected && (
                                <span className="celeb-orig">Server has: <strong>{editRow.birthday_sp || '—'}</strong> (this is a local correction)</span>
                            )}
                        </div>
                        <div>
                            <AppDatePicker label="Anniversary" max={todayYMD()} value={editAnniv}
                                   onChange={setEditAnniv} />
                            {editRow.anniversary_year_known === false && editAnniv === editRow.anniversary && (
                                <span className="celeb-orig">The source gives day and month only (stored with year {editRow.anniversary.slice(0, 4)}); no anniversary count is shown. Enter the real year if the customer confirms it.</span>
                            )}
                            {editRow.anniversary_corrected && (
                                <span className="celeb-orig">Server has: <strong>{editRow.anniversary_sp || '—'}</strong> (this is a local correction)</span>
                            )}
                        </div>
                        <AppTextarea
                            label="Reason for correction"
                            value={editReason}
                            onChange={changeReason}
                            rows={2}
                            maxLength={REASON_MAX}
                            required
                            disabled={savingEdit}
                            error={reasonError || undefined}
                            hint="Required to save. Kept with the old and new date in the change history."
                            placeholder="e.g. Customer confirmed the date on the call"
                        />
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
