import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import toast from 'react-hot-toast';

import { targetsApi, downloadBlob } from '../../api/targets.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { PageContainer, AppButton, AppDataTable, AppInput, AppPagination, AppSearchBar, DisclosureButton, SectionCard } from '../../components/shared/index.js';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { ConfirmWithReasonDialog } from '../../components/ui/ConfirmWithReasonDialog.jsx';
import { IconChevR, IconChevD } from '../../components/ui/Icons.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { compactRs, prettyMonth } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import {
    LEAVE_WHILE_SAVING, RSO_MULT_HEADS, TargetLoadFailure, TargetLoadingState, buildRsoPayload, currentMonthKey, fieldId, previousMonthKey,
    reasonRefusal, reviewDialogMessage, reviewDialogTitle, reviewRsoRows, rsoDraftKey, rsoFieldForServerError, rsoRowFingerprint,
    savedRowNotes, seedRsoRow, useLeaveGuard, useReasonPrompt,
} from './targetEditorModel.js';
import { TargetMonthFilter } from './TargetMonthFilter.jsx';
import { EntityHistoryPanel } from '../org/EntityHistoryPanel.jsx';
import '../../styles/targets.css';
import '../../styles/targets-pages.css';

const ADMIN_ROLES = ['super_admin', 'admin'];
const pageCountOf = (result) => (result?.total > 0 ? Number(result.pages) || Math.ceil(result.total / PAGINATION_PAGE_SIZE) : 0);
const listOf = (data) => (data && Array.isArray(data.rows) ? data : null);
const empOf = (item) => String(item.rso_key || '').replace(/^E:/, '');

export default function SetRsoTargets() {
    const [params, setParams] = useSearchParams();
    const month = params.get('month') || currentMonthKey();
    usePageHeaderSet({
        label: 'Performance', title: 'Set RSO Targets',
        tag: 'Tracked by emp code. Branch from the user record. Tap a row to set targets.',
    });
    /* The draft map is month-scoped: a (confirmed) month change mounts a fresh editor. */
    return <RsoTargetsEditor key={month} month={month}
        onMonthChange={(value) => setParams({ month: value || currentMonthKey() })} />;
}

function RsoTargetsEditor({ month, onMonthChange }) {
    const { user } = useAuth();
    const isAdmin = ADMIN_ROLES.includes(user?.role);   // only super_admin/admin may edit targets
    const navigate = useNavigate();

    const [page, setPage] = useState(1);
    const [q, setQ] = useState('');
    const [dq, setDq] = useState('');
    const [showMissing, setShowMissing] = useState(false);
    const [showUntargeted, setShowUntargeted] = useState(false);
    const [showInactive, setShowInactive] = useState(false);
    const [missingPage, setMissingPage] = useState(1);
    const [untargetedPage, setUntargetedPage] = useState(1);
    const [inactivePage, setInactivePage] = useState(1);
    const [openKeys, setOpenKeys] = useState(() => new Set());
    const [editing, setEditing] = useState(false);
    /* { [rsoDraftKey]: { row, baseline } } — edits survive server page and
       search changes until they are saved or discarded. */
    const [drafts, setDrafts] = useState({});
    const [operation, setOperation] = useState('');
    const [rowOps, setRowOps] = useState(() => new Set());
    const [failure, setFailure] = useState('');
    const [hold, setHold] = useState('');
    const [errors, setErrors] = useState({});
    const [confirm, setConfirm] = useState(null);
    const reasonPrompt = useReasonPrompt();
    const [moreOpen, setMoreOpen] = useState(false);
    const [rowNotes, setRowNotes] = useState([]);
    const pending = useRef(false);
    const rowPending = useRef(new Set());
    const fileRef = useRef(null);
    const editRef = useRef(null);
    const failureRef = useRef(null);
    const focusField = useRef(null);

    /* Grid plus the missing, active-untargeted and inactive queues. Each query
       reports its own failure: an alert that could not load is never shown as
       "nothing to fix", and the grid never falls back to onboarding copy. */
    const gridKey = useMemo(() => ['targets', 'rso', { month, page, perPage: PAGINATION_PAGE_SIZE, q: dq }], [month, page, dq]);
    const gridQ = useApiQuery(gridKey, () => targetsApi.rso(month, page, PAGINATION_PAGE_SIZE, dq), { placeholderData: (previous) => previous });
    const alertOptions = { staleTime: 10 * 60 * 1000, retry: 0, placeholderData: (previous) => previous };
    const missingQ = useApiQuery(['targets', 'rso-missing', { month, page: missingPage }], () => targetsApi.rsoMissing(month, missingPage), alertOptions);
    const untargetedQ = useApiQuery(['targets', 'rso-untargeted', { month, status: 'active', page: untargetedPage }], () => targetsApi.rsoUntargeted(month, 'active', untargetedPage), alertOptions);
    const inactiveQ = useApiQuery(['targets', 'rso-untargeted', { month, status: 'inactive', page: inactivePage }], () => targetsApi.rsoUntargeted(month, 'inactive', inactivePage), alertOptions);
    /* Kitty periods (÷K) chip — same config the incentive engine reads. */
    const incentiveQ = useApiQuery(['targets', 'incentive', { month }], () => targetsApi.incentive(month), { staleTime: 5 * 60 * 1000, retry: 0 });

    const grid = gridQ.data;
    const scheme = grid?.scheme || null;
    const isLocked = scheme?.status === 'locked';
    const total = grid?.total || 0;
    const missing = listOf(missingQ.data);
    const untargeted = listOf(untargetedQ.data);
    const inactive = listOf(inactiveQ.data);
    const kPeriods = incentiveQ.data ? Math.max(1, Math.trunc(Number(incentiveQ.data.settings?.kitty_periods_count) || 1)) : null;
    const prev = previousMonthKey(month);

    const serverRows = useMemo(() => (grid?.rows || []).map(seedRsoRow), [grid]);
    const rows = serverRows.map((row) => drafts[rsoDraftKey(row)]?.row || row);
    const dirtyRows = Object.values(drafts)
        .filter((entry) => rsoRowFingerprint(entry.row) !== rsoRowFingerprint(entry.baseline))
        .map((entry) => entry.row);
    /* The loaded copy of each edited row: the review names every target this
       save blanks and the payload sends each one as a clear, so it is really
       removed and counts as ₹0 (owner decision OQ-16). */
    const draftBaselines = Object.fromEntries(Object.entries(drafts).map(([key, entry]) => [key, entry.baseline]));
    const visibleKeys = new Set(serverRows.map(rsoDraftKey));
    const offPageDirty = dirtyRows.filter((row) => !visibleKeys.has(rsoDraftKey(row))).length;
    const busy = Boolean(operation);
    const ro = !editing || busy;
    const dirty = editing && dirtyRows.length > 0;
    const serverChanged = Boolean(editing && !busy && serverRows.some((row) => {
        const entry = drafts[rsoDraftKey(row)];
        return entry && rsoRowFingerprint(row) !== rsoRowFingerprint(entry.baseline);
    }));
    const gridFailed = !grid && Boolean(gridQ.error);
    const gridMessage = gridFailed ? getApiErrorMessage(queryClient.getQueryState(gridKey)?.error, 'RSO targets could not be loaded.') : '';

    useEffect(() => { const timer = setTimeout(() => setDq(q.trim()), 300); return () => clearTimeout(timer); }, [q]);
    useEffect(() => { setPage(1); }, [dq]);
    useEffect(() => { if (failure && !busy) failureRef.current?.focus(); }, [failure, busy]);
    useEffect(() => {
        const id = focusField.current;
        if (!id) return undefined;
        const frame = requestAnimationFrame(() => {
            const element = document.getElementById(id);
            if (element) { element.focus(); focusField.current = null; }
        });
        return () => cancelAnimationFrame(frame);
    });

    const rsoCount = (count) => `${count} RSO${count === 1 ? '' : 's'}`;
    const discard = () => { setEditing(false); setDrafts({}); setErrors({}); setFailure(''); };
    /* Nothing unsaved: navigation always goes ahead — an import keeps running
       on the server — and other actions wait for the running operation.
       Unsaved changes: ask first — or, while they are still saving, hold the
       link and say why. */
    const requestLeave = (action, copy = {}) => {
        if (!dirty) { if (copy.navigation || !pending.current) action?.(); return; }
        if (pending.current) { if (copy.navigation) setHold(LEAVE_WHILE_SAVING); return; }
        setConfirm({
            title: copy.title || 'Discard unsaved RSO target changes?',
            message: copy.message || `Your changes to ${rsoCount(dirtyRows.length)} for ${prettyMonth(month)} have not been saved.`,
            label: copy.label || 'Discard changes', cancelLabel: 'Keep editing', tone: 'danger',
            action: () => { discard(); action?.(); },
        });
    };
    const leaveTo = (to) => requestLeave(() => navigate(to), { navigation: true });
    useLeaveGuard({ active: dirty, onNavigate: leaveTo });
    const begin = (name) => {
        if (pending.current || !isAdmin) return false;
        pending.current = true; setOperation(name); setFailure(''); return true;
    };
    const finish = () => { pending.current = false; setOperation(''); setHold(''); };
    /* Post-mutation refresh: every page-variant of this month's grid, the
       alert lists and the achievement dashboard that reads these targets. */
    const refreshRso = () => Promise.all([
        queryClient.invalidateQueries({ queryKey: ['targets', 'rso'] }),
        queryClient.invalidateQueries({ queryKey: ['targets', 'rso-missing'] }),
        queryClient.invalidateQueries({ queryKey: ['targets', 'rso-untargeted'] }),
        queryClient.invalidateQueries({ queryKey: ['targets', 'dashboard'] }),
    ]);

    const setCell = (row, patch) => {
        const key = rsoDraftKey(row);
        setDrafts((current) => {
            const entry = current[key] || { row, baseline: row };
            return { ...current, [key]: { ...entry, row: { ...entry.row, ...patch } } };
        });
    };
    const clearError = (id) => {
        if (!errors[id]) return;
        setErrors((current) => { const next = { ...current }; delete next[id]; return next; });
    };
    const toggle = (key) => setOpenKeys((current) => { const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next; });

    /* Focus a field. An RSO on another server page is brought back by searching its emp code. */
    const focusOn = (id) => {
        if (!id) return;
        const row = [...rows, ...dirtyRows].find((item) => id.startsWith(`${fieldId('rso', rsoDraftKey(item))}-`));
        if (row) {
            const key = rsoDraftKey(row);
            if (!visibleKeys.has(key) && row.emp_code) { setQ(row.emp_code); setDq(row.emp_code); }
            setOpenKeys((current) => new Set(current).add(key));
        }
        focusField.current = id;
    };

    const persist = async () => {
        const changed = dirtyRows;
        if (!editing || !changed.length || !begin('save')) return;
        try {
            await queryClient.cancelQueries({ queryKey: ['targets', 'rso'] });
            const reply = await targetsApi.saveRso(month, buildRsoPayload(changed, draftBaselines));
            toast.success(`RSO targets saved (${rsoCount(changed.length)})`);
            setRowNotes(savedRowNotes(reply));
            await refreshRso();
            setDrafts({}); setErrors({}); setEditing(false);
        } catch (error) {
            const message = getApiErrorMessage(error, 'Could not save RSO targets. Your changes have been kept.');
            const field = error?.response?.status === 400 ? rsoFieldForServerError(error.response.data, changed) : null;
            setFailure(message);
            if (field) { setErrors((current) => ({ ...current, [field]: message })); focusOn(field); }
        } finally { finish(); }
    };
    const onSave = () => {
        if (!editing || pending.current || serverChanged || !dirtyRows.length) return;
        const review = reviewRsoRows(dirtyRows, draftBaselines);
        setErrors(review.errors); setFailure('');
        const first = Object.keys(review.errors)[0];
        if (first) { focusOn(first); return; }
        if (review.warnings.length) {
            setConfirm({ title: reviewDialogTitle(review.warnings), message: reviewDialogMessage(review.warnings),
                label: 'Save anyway', cancelLabel: 'Go back', tone: 'primary', action: persist,
                onCancel: () => focusOn(review.warnings[0].id) });
            return;
        }
        persist();
    };

    /* Copy, unlock and clear are recorded in the target change history with a
       required reason; a lock may carry one (W9-01). Each run returns null
       when it did not start, the refusal when the server rejected the reason
       (the dialog stays open with it on the field), else true — any other
       failure goes to the page alert. */
    const runCopy = async (reason) => {
        if (!begin('copy')) return null;
        try {
            await targetsApi.copy(prev, month, reason);
            toast.success(`Copied from ${prettyMonth(prev)}`);
            await refreshRso();
            setDrafts({}); setEditing(false);
        } catch (error) {
            const refused = reasonRefusal(error);
            if (refused) return refused;
            setFailure(getApiErrorMessage(error, `Could not copy ${prettyMonth(prev)} targets.`));
        } finally { finish(); }
        return true;
    };
    const onCopy = () => {
        if (pending.current) return;
        reasonPrompt.open({
            title: dirty ? `Discard changes and copy ${prettyMonth(prev)}?` : `Copy ${prettyMonth(prev)} targets into ${prettyMonth(month)}?`,
            message: dirty
                ? `Your unsaved changes to ${rsoCount(dirtyRows.length)} will be discarded before ${prettyMonth(prev)} targets are copied in.`
                : `${prettyMonth(prev)} showroom and RSO targets will be copied into ${prettyMonth(month)}.`,
            label: dirty ? 'Discard and copy' : 'Copy targets', cancelLabel: dirty ? 'Keep editing' : 'Cancel', tone: dirty ? 'danger' : 'primary',
            run: runCopy,
        });
    };
    const toggleLock = async (reason) => {
        const unlocking = isLocked;
        if (!begin('lock')) return null;
        try {
            if (unlocking) await targetsApi.unlock(month, reason); else await targetsApi.lock(month, reason);
            toast.success(unlocking ? 'Unlocked' : 'Locked');
            await refreshRso();
        } catch (error) {
            const refused = reasonRefusal(error);
            if (refused) return refused;
            setFailure(getApiErrorMessage(error, unlocking ? 'Could not unlock this month.' : 'Could not lock this month.'));
        } finally { finish(); }
        return true;
    };
    const onLock = () => {
        if (pending.current) return;
        const verb = isLocked ? 'unlock' : 'lock';
        const effect = isLocked
            ? `${prettyMonth(month)} targets and incentive configuration will be unlocked.`
            : `${prettyMonth(month)} targets and incentive configuration will be locked. Admins can still amend a locked month.`;
        if (dirty) {
            reasonPrompt.open({ title: `Discard changes and ${verb} ${prettyMonth(month)}?`, message: `Your unsaved changes to ${rsoCount(dirtyRows.length)} will be discarded. ${effect}`,
                label: `Discard and ${verb}`, cancelLabel: 'Keep editing', tone: 'danger', required: isLocked,
                run: (reason) => { if (pending.current) return null; discard(); return toggleLock(reason); } });
        } else {
            reasonPrompt.open({ title: `${isLocked ? 'Unlock' : 'Lock'} ${prettyMonth(month)}?`, message: effect,
                label: isLocked ? 'Unlock month' : 'Lock month', cancelLabel: 'Cancel', tone: 'primary', required: isLocked, run: toggleLock });
        }
    };
    const doClear = async (reason) => {
        if (!begin('clear')) return null;
        try {
            const result = await targetsApi.clearRso(month, reason);
            toast.success(`Cleared ${result.cleared} row(s)`);
            setRowNotes([]);
            await refreshRso();
            setDrafts({}); setEditing(false);
        } catch (error) {
            const refused = reasonRefusal(error);
            if (refused) return refused;
            setFailure(getApiErrorMessage(error, 'Could not clear RSO targets.'));
        } finally { finish(); }
        return true;
    };
    const onClear = () => {
        if (pending.current) return;
        reasonPrompt.open({ title: `Clear all RSO targets — ${prettyMonth(month)}`,
            message: `This permanently deletes every RSO salary & target for this month. This cannot be undone.${dirty ? ' Your unsaved changes will also be discarded.' : ''}`,
            label: 'Clear all', cancelLabel: 'Cancel', tone: 'danger', run: doClear });
    };
    const downloadTemplate = async () => {
        try { downloadBlob(await targetsApi.rsoTemplate(month), 'rso-targets-template.xlsx'); }
        catch (error) { toast.error(getApiErrorMessage(error)); }
    };
    const onImportClick = () => requestLeave(() => fileRef.current?.click(), {
        title: 'Discard changes and import?',
        message: `Importing updates ${prettyMonth(month)} RSO targets from the file. Your unsaved changes to ${rsoCount(dirtyRows.length)} will be discarded first.`,
        label: 'Discard and import',
    });
    const onImportFile = async (event) => {
        const file = event.target.files?.[0]; event.target.value = '';
        if (!file || !begin('import')) return;
        try {
            const result = await targetsApi.rsoImport(month, file);
            toast.success(`Imported ${result.imported} row(s)${result.kitty_periods ? ` · Kitty periods: ${result.kitty_periods}` : ''}`);
            setRowNotes(savedRowNotes(result));
            queryClient.invalidateQueries({ queryKey: ['targets', 'incentive'] });   // periods chip + config page
            await refreshRso();
            setDrafts({}); setEditing(false);
        } catch (error) { setFailure(getApiErrorMessage(error, 'Could not import the RSO target file.')); }
        finally { finish(); }
    };

    /* Alert-row actions: one request per RSO at a time. They keep the draft map. */
    const runRowOp = async (key, fallback, work) => {
        if (pending.current || rowPending.current.has(key)) return;
        rowPending.current.add(key); setRowOps(new Set(rowPending.current)); setFailure('');
        try { await work(); }
        catch (error) { setFailure(getApiErrorMessage(error, fallback)); }
        finally { rowPending.current.delete(key); setRowOps(new Set(rowPending.current)); }
    };
    /* Add an untargeted RSO to the RSO targets list (creates a salary row by
       emp code; no user/showroom yet) → it appears in RSO targets + incentive,
       and leaves this alert. Set their actual targets via the grid below. */
    const addToTargets = (u) => runRowOp(u.rso_key, `Could not add ${u.name} to RSO targets.`, async () => {
        await targetsApi.saveRso(month, [{ emp_code: empOf(u), rso_name: u.name, salary: '', heads: [] }]);
        toast.success(`${u.name} added — set their targets below`);
        await refreshRso();
    });
    /* Hide from / restore to the "no target set" alert. Both are recorded with
       who, when and why (owner decision U165), so both go through the reason
       dialog; a refused reason stays on its field. One request per RSO at a
       time, and the draft map is kept. */
    const setActive = async (u, isActive, reason) => {
        const key = u.rso_key;
        if (pending.current || rowPending.current.has(key)) return null;
        rowPending.current.add(key); setRowOps(new Set(rowPending.current)); setFailure('');
        try {
            await targetsApi.setRsoActive(key, isActive, u.name, reason);
            toast.success(isActive ? `${u.name} restored` : `${u.name} marked inactive`);
            await refreshRso();
        } catch (error) {
            const refused = reasonRefusal(error);
            if (refused) return refused;
            setFailure(getApiErrorMessage(error, `Could not update ${u.name}.`));
        } finally { rowPending.current.delete(key); setRowOps(new Set(rowPending.current)); }
        return true;
    };
    const onMarkInactive = (u) => {
        if (pending.current || rowPending.current.has(u.rso_key)) return;
        reasonPrompt.open({ title: `Mark ${u.name} (${empOf(u)}) inactive?`,
            message: `${u.name} (${empOf(u)}) will stop being tracked in the untargeted RSO alert. You can restore them from the inactive list.`,
            label: 'Mark inactive', cancelLabel: 'Cancel', tone: 'danger', run: (reason) => setActive(u, false, reason) });
    };
    const onRestore = (u) => {
        if (pending.current || rowPending.current.has(u.rso_key)) return;
        reasonPrompt.open({ title: `Restore ${u.name} (${empOf(u)}) to the alert?`,
            message: `${u.name} (${empOf(u)}) will be tracked in the untargeted RSO alert again.`,
            label: 'Restore', cancelLabel: 'Cancel', tone: 'primary', run: (reason) => setActive(u, true, reason) });
    };

    const totalPages = total > 0 ? Math.ceil(total / PAGINATION_PAGE_SIZE) : 0;
    const missingPageCount = pageCountOf(missing);
    const untargetedPageCount = pageCountOf(untargeted);
    const inactivePageCount = pageCountOf(inactive);
    const validMissingPage = Math.min(Math.max(1, missingPage), missingPageCount || 1);
    const validUntargetedPage = Math.min(Math.max(1, untargetedPage), untargetedPageCount || 1);
    const validInactivePage = Math.min(Math.max(1, inactivePage), inactivePageCount || 1);
    const anyFetching = gridQ.isFetching || missingQ.isFetching || untargetedQ.isFetching || inactiveQ.isFetching;

    useEffect(() => {
        if (anyFetching) return;
        if (grid) {
            const responsePage = Math.max(1, Number.parseInt(grid.page, 10) || 1);
            const validPage = Math.min(responsePage, totalPages || 1);
            if (page !== validPage) setPage(validPage);
        }
        if (missing && missingPage !== validMissingPage) setMissingPage(validMissingPage);
        if (untargeted && untargetedPage !== validUntargetedPage) setUntargetedPage(validUntargetedPage);
        if (inactive && inactivePage !== validInactivePage) setInactivePage(validInactivePage);
    }, [anyFetching, grid, inactive, inactivePage, missing, missingPage, page, totalPages, untargeted, untargetedPage, validInactivePage, validMissingPage, validUntargetedPage]);

    const alertFailure = (query, text) => query.error && (
        <div className="tgx-feedback" role="alert">
            <p>{text}</p>
            <AppButton variant="secondary" size="sm" loading={query.isFetching} onClick={() => query.refetch()}>Retry</AppButton>
        </div>
    );
    /* Salary and multiples sit in a labelled field grid: the label is visible,
       because this is a form, not a dense table. */
    const numberField = (row, field, label, placeholder) => {
        const id = fieldId('rso', rsoDraftKey(row), field);
        return (
            <AppInput key={field} id={id} label={label} type="number" inputMode="decimal" step="any"
                value={row[field]} disabled={ro} placeholder={placeholder} error={errors[id]}
                onChange={(value) => { clearError(id); setCell(row, { [field]: value }); }} />
        );
    };

    /* Alert queues are operational lists → AppDataTable with right-aligned
       money columns, mobile cards and the canonical fixed-15 attached footer. */
    const MISSING_COLUMNS = [
        { key: 'rsoname', header: 'RSO name (as in sales)', render: (m) => m.rsoname || '—' },
        { key: 'value', header: 'Sale this month', align: 'right', render: (m) => compactRs(m.value) },
    ];
    const queueColumns = [
        { key: 'name', header: 'RSO', render: (u) => u.name || '—' },
        { key: 'emp_code', header: 'Emp code', render: (u) => empOf(u) || '—' },
        { key: 'branch', header: 'Showroom', render: (u) => (u.branch_codes || []).join(', ') || '—' },
        { key: 'value', header: 'Sale', align: 'right', render: (u) => compactRs(u.value) },
        { key: 'kitty', header: 'Kitty', align: 'right', render: (u) => compactRs(u.kitty) },
    ];
    const queueCard = (u) => ({
        title: `${u.name || '—'} · ${empOf(u) || '—'}`,
        meta: <span className="tva-resolved">{(u.branch_codes || []).join(', ') || 'No showroom'}</span>,
        fields: [
            { key: 'value', label: 'SALE', value: compactRs(u.value) },
            { key: 'kitty', label: 'KITTY', value: compactRs(u.kitty) },
        ],
    });

    return (
        <PageContainer className="tgx">
            <div className="tva-toolbar">
                <TargetMonthFilter month={month} max={currentMonthKey()} disabled={busy}
                    onChange={(value) => { if (value && value !== month) requestLeave(() => onMonthChange(value)); }} />
                <div className="tgx-toolbar-status">
                    {scheme && <span className={`tva-status tva-status--${scheme.status}`}>{isLocked ? 'Locked' : 'Draft'} · {prettyMonth(month)}</span>}
                    {isAdmin && kPeriods > 1 && (
                        <AppButton variant="ghost" size="sm"
                            title={`Kitty target splits into ${kPeriods} windows this month (monthly ÷ ${kPeriods}). Change it in Set RSO Incentive, or via the "Kitty Periods" column in the Excel template.`}
                            onClick={() => leaveTo(`/targets/incentive?month=${month}`)}>
                            Kitty ÷ {kPeriods}
                        </AppButton>
                    )}
                    {isAdmin && !incentiveQ.data && incentiveQ.error && (
                        <span className="tva-status tva-status--draft" role="status" title="The RSO incentive configuration could not be loaded, so the Kitty period split is not shown.">Kitty periods unavailable</span>
                    )}
                    {dirty && <span className="tva-status tva-status--draft" role="status">Unsaved changes · {rsoCount(dirtyRows.length)}</span>}
                </div>
                <span className="tva-toolbar__spacer" />
                <AppButton variant="ghost" size="sm" onClick={() => leaveTo(`/sales/achievement?month=${month}`)}>Dashboard</AppButton>
                <AppButton variant="ghost" size="sm" onClick={() => leaveTo(`/targets/set/showroom?month=${month}`)}>Showroom targets</AppButton>
                {isAdmin && <AppButton variant="secondary" size="sm" disabled={!grid || busy} loading={operation === 'copy'} onClick={onCopy}>Copy {prettyMonth(prev)}</AppButton>}
                {isAdmin && <AppButton variant={isLocked ? 'secondary' : 'primary'} size="sm" disabled={!grid || busy} loading={operation === 'lock'} onClick={onLock}>{isLocked ? 'Unlock' : 'Lock month'}</AppButton>}
            </div>

            {failure && <p ref={failureRef} className="tgx-feedback" role="alert" tabIndex={-1}>{failure}</p>}
            {hold && <p className="tgx-status-note" role="status">{hold}</p>}
            {rowNotes.length > 0 && (
                <div className="tgx-status-note tgx-rows-note" role="status">
                    <div className="tgx-rows-note__head">
                        <strong>{rowNotes.length} row{rowNotes.length === 1 ? '' : 's'} were not saved exactly as sent</strong>
                        <AppButton variant="ghost" size="sm" onClick={() => setRowNotes([])}>Dismiss</AppButton>
                    </div>
                    <ul>{rowNotes.map((line, index) => <li key={index}>{line}</li>)}</ul>
                </div>
            )}
            {serverChanged && (
                <div className="tgx-feedback" role="alert">
                    <p>Saved targets changed while you were editing. Your draft is kept; Save stays off until you load the latest targets.</p>
                    <AppButton variant="secondary" size="sm" disabled={busy}
                        onClick={() => requestLeave(discard, { title: 'Load the latest RSO targets?', message: `Your unsaved changes to ${rsoCount(dirtyRows.length)} will be replaced by the saved targets.`, label: 'Discard and load latest' })}>
                        Load latest
                    </AppButton>
                </div>
            )}
            {grid && gridQ.backgroundError && (
                <p className="tgx-status-note" role="status">Refresh failed. The RSO targets shown are the last loaded copy{editing ? ', and your draft is kept' : ''}.</p>
            )}

            {alertFailure(missingQ, 'Could not check RSOs in sales without an emp code.')}
            {missing?.total > 0 && (
                <div className="tva-card tva-alert">
                    <div className="tva-card__head">
                        <h2 className="tva-card__title tva-alert__title">
                            {missing.total} RSO{missing.total === 1 ? '' : 's'} in sales without an emp code
                        </h2>
                        <AppButton variant="ghost" size="sm" onClick={() => setShowMissing((v) => !v)}>{showMissing ? 'Hide' : 'Show'}</AppButton>
                    </div>
                    {showMissing && (
                        <div className="tgx-alert-body">
                            <AppDataTable
                                caption="RSOs in sales without an emp code"
                                columns={MISSING_COLUMNS}
                                rows={missing.rows}
                                getRowId={(m, index) => `${validMissingPage}-${index}`}
                                mobileCard={(m) => ({ title: m.rsoname || '—', fields: [{ key: 'value', label: 'SALE THIS MONTH', value: compactRs(m.value) }] })}
                                minRows={3}
                                refreshing={missingQ.isFetching}
                                emptyTitle="No untracked RSO names"
                                emptyMessage="Every RSO name in sales carries an emp code this month."
                                pagination={{
                                    page: validMissingPage,
                                    pageCount: missingPageCount,
                                    totalRecords: missing.total,
                                    onChange: setMissingPage,
                                    ariaLabel: 'Missing employee code pagination',
                                }}
                            />
                            <p className="tva-card__hint">
                                Fix these at the source — the RSO name in sales/POS must carry the emp code (e.g. VIPIN-310) to be tracked.
                            </p>
                        </div>
                    )}
                </div>
            )}

            {alertFailure(untargetedQ, 'Could not check RSOs with sales or Kitty this month but no target.')}
            {alertFailure(inactiveQ, 'Could not load the inactive RSO list.')}
            {(untargeted?.total > 0 || inactive?.total > 0) && (
                <div className="tva-card tva-alert tva-alert--info">
                    <div className="tva-card__head">
                        <h2 className="tva-card__title tva-alert__title">
                            {untargeted?.total > 0
                                ? `${untargeted.total} RSO${untargeted.total === 1 ? '' : 's'} with sales/kitty this month but no target set`
                                : `${inactive.total} RSO${inactive.total === 1 ? '' : 's'} dismissed (no target)`}
                        </h2>
                        <AppButton variant="ghost" size="sm" onClick={() => setShowUntargeted((v) => !v)}>{showUntargeted ? 'Hide' : 'Show'}</AppButton>
                    </div>
                    {showUntargeted && (
                        <div className="tgx-alert-body">
                            {untargeted?.total > 0 && (
                                <AppDataTable
                                    caption="RSOs with sales or Kitty this month but no target"
                                    columns={queueColumns}
                                    rows={untargeted.rows}
                                    getRowId={(u) => u.rso_key}
                                    mobileCard={queueCard}
                                    minRows={3}
                                    refreshing={untargetedQ.isFetching}
                                    emptyTitle="No untargeted RSOs"
                                    emptyMessage="Everyone with sales or Kitty this month has a target."
                                    actions={isAdmin ? (u) => (
                                        <>
                                            <AppButton variant="ghost" size="sm" disabled={busy} loading={rowOps.has(u.rso_key)}
                                                aria-label={`Add ${u.name} (${empOf(u)}) to RSO targets`} onClick={() => addToTargets(u)}>Add</AppButton>
                                            <AppButton variant="ghost" size="sm" className="tgx-btn-danger" disabled={busy || rowOps.has(u.rso_key)}
                                                aria-label={`Mark ${u.name} (${empOf(u)}) inactive`} onClick={() => onMarkInactive(u)}>Mark inactive</AppButton>
                                        </>
                                    ) : undefined}
                                    pagination={{
                                        page: validUntargetedPage,
                                        pageCount: untargetedPageCount,
                                        totalRecords: untargeted.total,
                                        onChange: setUntargetedPage,
                                        ariaLabel: 'Untargeted RSO pagination',
                                    }}
                                />
                            )}
                            <p className="tva-card__hint">
                                Set their targets (via Excel or by creating the user) — they match by emp code.
                                {isAdmin && ' To stop tracking an RSO, use “Mark inactive” — they disappear from this list.'}
                            </p>
                            {inactive?.total > 0 && (
                                <div className="tgx-alert-body">
                                    <AppButton variant="ghost" size="sm" onClick={() => setShowInactive((v) => !v)}>
                                        {showInactive ? 'Hide' : 'Show'} {inactive.total} inactive
                                    </AppButton>
                                    {showInactive && (
                                        <AppDataTable
                                            caption="Inactive RSOs"
                                            columns={queueColumns}
                                            rows={inactive.rows}
                                            getRowId={(u) => u.rso_key}
                                            mobileCard={queueCard}
                                            minRows={3}
                                            refreshing={inactiveQ.isFetching}
                                            emptyTitle="No inactive RSOs"
                                            emptyMessage="Nobody has been dismissed from the untargeted alert."
                                            actions={isAdmin ? (u) => (
                                                <AppButton variant="ghost" size="sm" disabled={busy} loading={rowOps.has(u.rso_key)}
                                                    aria-label={`Restore ${u.name} (${empOf(u)})`} onClick={() => onRestore(u)}>Restore</AppButton>
                                            ) : undefined}
                                            pagination={{
                                                page: validInactivePage,
                                                pageCount: inactivePageCount,
                                                totalRecords: inactive.total,
                                                onChange: setInactivePage,
                                                ariaLabel: 'Inactive RSO pagination',
                                            }}
                                        />
                                    )}
                                </div>
                            )}
                        </div>
                    )}
                </div>
            )}

            {isLocked && (
                <div className="tva-note">
                    This month is <strong>locked</strong>. {isAdmin ? 'You can still amend targets as an admin.' : 'Ask an admin to unlock to edit.'}
                </div>
            )}

            <SectionCard
                id="tgx-rso-targets"
                title="RSO targets"
                sub={grid ? `${total} RSOs · ${prettyMonth(month)}` : prettyMonth(month)}
                right={
                    <div className="tgx-tools">
                        <AppSearchBar value={q} onChange={setQ} disabled={!grid && !dq}
                            placeholder="Search name or emp code" ariaLabel="Search RSO" />
                        {!editing && isAdmin && <AppButton ref={editRef} variant="primary" size="sm" disabled={!grid || busy} onClick={() => { setErrors({}); setEditing(true); }}>Edit</AppButton>}
                        <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" hidden onChange={onImportFile} />
                        <div className="tgx-more">
                            <AppButton variant="secondary" size="sm" className="tgx-more__toggle"
                                aria-expanded={moreOpen} aria-controls="tgx-rso-more-actions"
                                onClick={() => setMoreOpen((open) => !open)}>
                                More actions
                            </AppButton>
                            <div id="tgx-rso-more-actions" className={`tgx-more__group${moreOpen ? '' : ' is-collapsed'}`}>
                                <AppButton variant="ghost" size="sm" onClick={downloadTemplate}>Excel template</AppButton>
                                {editing && <AppButton variant="ghost" size="sm" disabled={busy} loading={operation === 'import'} onClick={onImportClick}>Import Excel</AppButton>}
                                {editing && <AppButton variant="ghost" size="sm" className="tgx-btn-danger" disabled={busy} loading={operation === 'clear'} onClick={onClear}>Clear all</AppButton>}
                            </div>
                        </div>
                    </div>
                }
                footer={grid ? (
                    <AppPagination
                        page={grid.page || page}
                        pageCount={totalPages}
                        totalRecords={total}
                        onChange={setPage}
                        loading={gridQ.isFetching}
                        ariaControls="tgx-rso-targets"
                        ariaLabel="RSO target pagination"
                    />
                ) : undefined}
            >
                {!grid ? (
                    gridFailed ? (
                        <TargetLoadFailure title="Could not load RSO targets" message={gridMessage}>
                            <AppButton variant="secondary" loading={gridQ.isFetching} onClick={() => gridQ.refetch()}>Try again</AppButton>
                        </TargetLoadFailure>
                    ) : <TargetLoadingState label="Loading RSO targets" rows={8} />
                ) : rows.length === 0 ? (
                    dq ? (
                        <div className="tva-empty">No RSO matches “{dq}”.</div>
                    ) : (
                        <div className="tva-empty">
                            No RSOs yet. Either <Link to="/org/users">add users (role User)</Link> with an emp code &amp; branch,
                            or download the Excel template, fill emp codes + targets (branch can stay blank) and import — they’ll
                            auto-map by emp code when you add the user later.
                        </div>
                    )
                ) : (
                    <>
                        <div className="tva-rso-list">
                            {rows.map((r) => {
                                const key = rsoDraftKey(r);
                                const open = openKeys.has(key);
                                const sal = Number(r.salary || 0);
                                const setCount = RSO_MULT_HEADS.filter((h) => r[h.slug] !== '' && r[h.slug] != null).length
                                    + (r.collection !== '' && r.collection != null ? 1 : 0);
                                return (
                                    <div className={`tva-rso-card ${open ? 'is-open' : ''}`} key={key}>
                                        <DisclosureButton className="tva-rso-head" onClick={() => toggle(key)} expanded={open}
                                            controls={open ? `tva-rso-panel-${String(key).replace(/[^a-zA-Z0-9_-]/g, '-')}` : undefined}>
                                            <span className="tva-rso-emp tgx-code tgx-code--emp">{r.emp_code}</span>
                                            <span className="tva-rso-name">
                                                <span className="tva-rso-name__text">{r.rso_name || '—'}</span>
                                                {!r.user_exists && <span className="tva-pill tva-pill--mid tva-rso-name__flag">user not added</span>}
                                            </span>
                                            <span className="tva-rso-branch">{r.branch_code || '—'}</span>
                                            <span className="tva-rso-sum">{setCount ? `${setCount} target${setCount > 1 ? 's' : ''}${sal ? ` · ₹${compactRs(sal).slice(1)} sal` : ''}` : 'no targets yet'}</span>
                                            <span className="tva-rso-chev">{open ? <IconChevD size={16} /> : <IconChevR size={16} />}</span>
                                        </DisclosureButton>
                                        <AnimatePresence initial={false}>
                                            {open && (
                                                <motion.div
                                                    key="body" id={`tva-rso-panel-${String(key).replace(/[^a-zA-Z0-9_-]/g, '-')}`} className="tva-rso-body"
                                                    initial={{ height: 0, opacity: 0 }}
                                                    animate={{ height: 'auto', opacity: 1 }}
                                                    exit={{ height: 0, opacity: 0 }}
                                                    transition={{ duration: 0.22, ease: [0.4, 0, 0.2, 1] }}
                                                >
                                                    <div className="tva-field-grid">
                                                        {numberField(r, 'salary', 'Salary (₹)')}
                                                        {RSO_MULT_HEADS.map((h) => numberField(r, h.slug, `${h.label} ×`, '× of salary'))}
                                                        {numberField(r, 'collection', 'Collection (₹)', '₹ value')}
                                                    </div>
                                                    <div className="tva-chips">
                                                        {RSO_MULT_HEADS.filter((h) => r[h.slug] !== '' && r[h.slug] != null).map((h) => (
                                                            <span className="tva-chip" key={h.slug}>{h.label}: <strong>{compactRs(sal * Number(r[h.slug]))}</strong></span>
                                                        ))}
                                                        {r.collection !== '' && r.collection != null && (
                                                            <span className="tva-chip">Collection: <strong>{compactRs(Number(r.collection))}</strong></span>
                                                        )}
                                                        {setCount === 0 && <span className="tva-resolved">Salary × multiple = target. Collection is a ₹ value.</span>}
                                                    </div>
                                                </motion.div>
                                            )}
                                        </AnimatePresence>
                                    </div>
                                );
                            })}
                        </div>

                        {editing && offPageDirty > 0 && (
                            <p className="tgx-status-note" role="status">
                                {rsoCount(offPageDirty)} changed on other pages or searches will be saved too.
                            </p>
                        )}
                        <p className="tva-card__hint">
                            Tap a row to set its targets. Branch comes from the user record; calculations run on the emp code.
                            Edits are kept when you move between pages or search, until you save or cancel.
                        </p>
                    </>
                )}
            </SectionCard>

            {editing && (
                <div className="tgx-savebar">
                    <span className="tgx-savebar__state" role="status">
                        {/* Not the toolbar chip's wording: two elements with the same
                            text would be ambiguous to a screen reader and to tests. */}
                        {serverChanged ? 'Saved targets changed · load the latest before saving'
                            : dirtyRows.length ? `${rsoCount(dirtyRows.length)} with unsaved changes` : 'No changes yet'}
                    </span>
                    <AppButton variant="secondary" size="sm" disabled={busy} onClick={() => requestLeave(discard)}>Cancel</AppButton>
                    <AppButton variant="primary" size="sm" disabled={busy || serverChanged || dirtyRows.length === 0} loading={operation === 'save'} onClick={onSave}>
                        Save changes ({rsoCount(dirtyRows.length)})
                    </AppButton>
                </div>
            )}

            <ConfirmDialog
                open={Boolean(confirm)}
                title={confirm?.title}
                message={confirm?.message}
                confirmLabel={confirm?.label}
                cancelLabel={confirm?.cancelLabel || 'Cancel'}
                tone={confirm?.tone || 'primary'}
                fallbackFocusRef={editRef}
                onCancel={() => { const current = confirm; setConfirm(null); current?.onCancel?.(); }}
                onConfirm={() => { const action = confirm?.action; setConfirm(null); action?.(); }}
            />
            {/* busy also while an alert hide/restore request runs, so its dialog shows progress. */}
            <ConfirmWithReasonDialog {...reasonPrompt.dialogProps} busy={busy || rowOps.size > 0} />
            {/* OB-28 (owner decision, thirteenth batch, ref CLEANUP-R3-G3-FU3): who
                changed this month's figures and when, from audit.entity_change_events.
                Same admin scope as this screen (TARGET_SET_ROLES); the panel checks that
                again itself and shows nothing while the month has no saved record. */}
            <EntityHistoryPanel entityType="target_scheme" entityId={scheme?.id} recordLabel="this month’s target scheme" />
        </PageContainer>
    );
}
