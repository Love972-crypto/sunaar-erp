import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import toast from 'react-hot-toast';

import { targetsApi, downloadBlob } from '../../api/targets.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { PageContainer, AppButton, AppDropdown, AppInput, AppPagination, AppSearchBar, DisclosureButton, SectionCard } from '../../components/shared/index.js';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { ConfirmWithReasonDialog } from '../../components/ui/ConfirmWithReasonDialog.jsx';
import { IconChevR, IconChevD } from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { compactRs, prettyMonth } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import {
    LEAVE_WHILE_SAVING, STORE_CAT_HEADS, TargetLoadFailure, TargetLoadingState, blankStoreBranch, blankStoreTier, buildStoreRows,
    clearedStoreBranches, currentMonthKey, fieldId, previousMonthKey, reasonRefusal, reviewDialogMessage, reviewDialogTitle, reviewStoreTargets,
    savedRowNotes, seedStoreTargets, storeFieldForServerError, storeFingerprint, useLeaveGuard, useReasonPrompt,
} from './targetEditorModel.js';
import { TargetMonthFilter } from './TargetMonthFilter.jsx';
import { EntityHistoryPanel } from '../org/EntityHistoryPanel.jsx';
import '../../styles/targets.css';
import '../../styles/targets-pages.css';

const ADMIN_ROLES = ['super_admin', 'admin'];

export default function SetShowroomTargets() {
    const [params, setParams] = useSearchParams();
    const month = params.get('month') || currentMonthKey();
    usePageHeaderSet({
        label: 'Performance', title: 'Set Showroom Targets',
        tag: 'Sale (₹) + Diamond / Antique-PJWS / Kitty (₹ or % of total sale).',
    });
    /* One editor per month: a month change (already confirmed when dirty)
       mounts a fresh draft instead of carrying state across months. */
    return <ShowroomTargetsEditor key={month} month={month}
        onMonthChange={(value) => setParams({ month: value || currentMonthKey() })} />;
}

function ShowroomTargetsEditor({ month, onMonthChange }) {
    const { user } = useAuth();
    const isAdmin = ADMIN_ROLES.includes(user?.role);
    const navigate = useNavigate();

    /* Branches (reference — rarely changes, cache 10 min) + this month's store
       targets. Both must load before a draft exists, so Edit and Save can never
       run against a partial or failed load. */
    const branchesKey = useMemo(() => ['targets', 'branches'], []);
    const storeKey = useMemo(() => ['targets', 'store', { month }], [month]);
    const branchesQ = useApiQuery(branchesKey, () => targetsApi.branches(), { staleTime: 10 * 60 * 1000 });
    const storeQ = useApiQuery(storeKey, () => targetsApi.store(month));
    const branches = branchesQ.data;
    const store = storeQ.data;
    const serverState = useMemo(() => (branches && store ? seedStoreTargets(branches, store) : null), [branches, store]);

    const [draft, setDraft] = useState(serverState);
    const [baseline, setBaseline] = useState(serverState);
    const [editing, setEditing] = useState(false);
    const [operation, setOperation] = useState('');
    const [failure, setFailure] = useState('');
    const [hold, setHold] = useState('');
    const [errors, setErrors] = useState({});
    const [confirm, setConfirm] = useState(null);
    const reasonPrompt = useReasonPrompt();
    const [page, setPage] = useState(1);
    const [openKeys, setOpenKeys] = useState(() => new Set());
    const [q, setQ] = useState('');
    const [dq, setDq] = useState('');
    const [moreOpen, setMoreOpen] = useState(false);
    /* Rows the API could not store, or stored differently: kept on screen until
       the next save, because a toast disappears before anyone can act on it. */
    const [rowNotes, setRowNotes] = useState([]);
    const pending = useRef(false);
    const fileRef = useRef(null);
    const editRef = useRef(null);
    const failureRef = useRef(null);
    const focusField = useRef(null);
    const pendingPage = useRef(null);

    /* Seed only while read-only: a refetch never overwrites a draft. */
    useEffect(() => {
        if (serverState && !editing) { setDraft(serverState); setBaseline(serverState); }
    }, [serverState, editing]);

    const busy = Boolean(operation);
    const ro = !editing || busy;
    const loaded = Boolean(serverState && draft);
    const scheme = store?.scheme || null;
    const isLocked = scheme?.status === 'locked';
    const prev = previousMonthKey(month);
    const dirty = Boolean(editing && draft && baseline && storeFingerprint(draft) !== storeFingerprint(baseline));
    const serverChanged = Boolean(editing && !busy && baseline && serverState && storeFingerprint(serverState) !== storeFingerprint(baseline));
    const loadFailed = !serverState && Boolean(branchesQ.error || storeQ.error);
    const loadMessage = loadFailed
        ? getApiErrorMessage(queryClient.getQueryState(storeQ.error ? storeKey : branchesKey)?.error, 'The showroom targets could not be loaded.')
        : '';

    useEffect(() => { const timer = setTimeout(() => setDq(q.trim().toLowerCase()), 300); return () => clearTimeout(timer); }, [q]);
    useEffect(() => { setPage(pendingPage.current ?? 1); pendingPage.current = null; }, [dq]);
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

    const discard = () => {
        setEditing(false); setErrors({}); setFailure('');
        if (serverState) { setDraft(serverState); setBaseline(serverState); }
    };
    /* Nothing unsaved: navigation always goes ahead — an import keeps running
       on the server — and other actions wait for the running operation.
       Unsaved changes: ask first — or, while they are still saving, hold the
       link and say why. */
    const requestLeave = (action, copy = {}) => {
        if (!dirty) { if (copy.navigation || !pending.current) action?.(); return; }
        if (pending.current) { if (copy.navigation) setHold(LEAVE_WHILE_SAVING); return; }
        setConfirm({
            title: copy.title || 'Discard unsaved showroom target changes?',
            message: copy.message || `Your showroom target changes for ${prettyMonth(month)} have not been saved.`,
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
    /* Post-mutation refresh: wait for this month's targets, and mark the
       achievement dashboard that reads them stale. */
    const refreshStore = () => Promise.all([
        queryClient.invalidateQueries({ queryKey: storeKey, exact: true }),
        queryClient.invalidateQueries({ queryKey: ['targets', 'dashboard'] }),
    ]);

    /* Every setter works on a complete branch entry, even for a showroom that
       joined the roster after the draft was seeded. */
    const updateBranch = (bid, change) => setDraft((state) => ({ ...state, [bid]: change(state?.[bid] || blankStoreBranch()) }));
    const setSale = (bid, value) => updateBranch(bid, (entry) => ({ ...entry, sale: value }));
    const setTier = (bid, head, idx, patch) =>
        updateBranch(bid, (entry) => ({ ...entry, [head]: (entry[head] || []).map((tier, index) => (index === idx ? { ...tier, ...patch } : tier)) }));
    const addTier = (bid, head, defMethod) => updateBranch(bid, (entry) => ({ ...entry, [head]: [...(entry[head] || []), blankStoreTier(defMethod)] }));
    const removeTier = (bid, head, idx) => updateBranch(bid, (entry) => ({ ...entry, [head]: (entry[head] || []).filter((_, index) => index !== idx) }));
    const clearError = (id) => {
        if (!errors[id]) return;
        setErrors((current) => { const next = { ...current }; delete next[id]; return next; });
    };

    const roster = branches || [];
    const filtered = dq ? roster.filter((b) => `${b.name || ''} ${b.code || ''}`.toLowerCase().includes(dq)) : roster;
    const totalPages = Math.max(1, Math.ceil(filtered.length / PAGINATION_PAGE_SIZE));
    const pageBranches = filtered.slice((page - 1) * PAGINATION_PAGE_SIZE, page * PAGINATION_PAGE_SIZE);
    useEffect(() => { if (page > totalPages) setPage(totalPages); }, [page, totalPages]);

    /* Bring a field into view: its page, its expanded card, then focus. */
    const focusOn = (id) => {
        if (!id) return;
        const branch = roster.find((item) => id.startsWith(`${fieldId('st', item.id)}-`));
        if (branch) {
            const visible = filtered.findIndex((item) => item.id === branch.id);
            if (visible >= 0) setPage(Math.floor(visible / PAGINATION_PAGE_SIZE) + 1);
            else {
                pendingPage.current = Math.floor(roster.findIndex((item) => item.id === branch.id) / PAGINATION_PAGE_SIZE) + 1;
                setQ(''); setDq('');
            }
            setOpenKeys((current) => new Set(current).add(branch.id));
        }
        focusField.current = id;
    };

    const persist = async () => {
        if (!editing || !draft || !begin('save')) return;
        /* baseline is the seeded server copy: a showroom emptied since then is
           sent as an explicit clear, otherwise the save would leave its old
           targets behind (the API full-replaces only the showrooms it is given). */
        const { rows, fields } = buildStoreRows(roster, draft, baseline);
        try {
            await queryClient.cancelQueries({ queryKey: storeKey, exact: true });
            const reply = await targetsApi.saveStore(month, rows);
            toast.success('Showroom targets saved');
            setRowNotes(savedRowNotes(reply));
            await refreshStore();
            setErrors({}); setEditing(false);
        } catch (error) {
            const message = getApiErrorMessage(error, 'Could not save showroom targets. Your draft has been kept.');
            const field = error?.response?.status === 400 ? storeFieldForServerError(error.response.data, fields) : null;
            setFailure(message);
            if (field) { setErrors((current) => ({ ...current, [field]: message })); focusOn(field); }
        } finally { finish(); }
    };
    const onSave = () => {
        if (!editing || !draft || pending.current || serverChanged) return;
        /* With the seeded copy the review also names every saved value this
           save blanks: the save deletes it, and a blank Sale target or head
           counts as ₹0 (owner decision OQ-16). */
        const review = reviewStoreTargets(roster, draft, baseline);
        setErrors(review.errors); setFailure('');
        const first = Object.keys(review.errors)[0];
        if (first) { focusOn(first); return; }
        /* A showroom whose last target was deleted is a removal, not a blank:
           say so before it is saved. */
        const warnings = [
            ...review.warnings,
            ...clearedStoreBranches(roster, draft, baseline).map((branch) => ({
                id: fieldId('st', branch.id, 'sale'),
                message: `${branch.code || branch.name || `Showroom ${branch.id}`} has no targets left, so saving removes every ${prettyMonth(month)} target for that showroom.`,
            })),
        ];
        if (warnings.length) {
            setConfirm({ title: reviewDialogTitle(warnings), message: reviewDialogMessage(warnings),
                label: 'Save anyway', cancelLabel: 'Go back', tone: 'primary', action: persist,
                onCancel: () => focusOn(warnings[0].id) });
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
            await refreshStore();
            setEditing(false);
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
                ? `Your unsaved showroom target changes for ${prettyMonth(month)} will be discarded before ${prettyMonth(prev)} targets are copied in.`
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
            await refreshStore();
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
            reasonPrompt.open({ title: `Discard changes and ${verb} ${prettyMonth(month)}?`, message: `Your unsaved showroom target changes will be discarded. ${effect}`,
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
            const result = await targetsApi.clearStore(month, reason);
            toast.success(`Cleared ${result.cleared} row(s)`);
            setRowNotes([]);
            await refreshStore();
            setEditing(false);
        } catch (error) {
            const refused = reasonRefusal(error);
            if (refused) return refused;
            setFailure(getApiErrorMessage(error, 'Could not clear showroom targets.'));
        } finally { finish(); }
        return true;
    };
    const onClear = () => {
        if (pending.current) return;
        reasonPrompt.open({ title: `Clear all showroom targets — ${prettyMonth(month)}`,
            message: `This permanently deletes every showroom target for this month. This cannot be undone.${dirty ? ' Your unsaved changes will also be discarded.' : ''}`,
            label: 'Clear all', cancelLabel: 'Cancel', tone: 'danger', run: doClear });
    };
    const downloadTemplate = async () => {
        try { downloadBlob(await targetsApi.storeTemplate(), 'showroom-targets-template.xlsx'); }
        catch (error) { toast.error(getApiErrorMessage(error)); }
    };
    const onImportClick = () => requestLeave(() => fileRef.current?.click(), {
        title: 'Discard changes and import?',
        message: `Importing updates ${prettyMonth(month)} showroom targets from the file. Your unsaved changes will be discarded first.`,
        label: 'Discard and import',
    });
    const onImportFile = async (event) => {
        const file = event.target.files?.[0]; event.target.value = '';
        if (!file || !begin('import')) return;
        try {
            const result = await targetsApi.storeImport(month, file);
            toast.success(`Imported ${result.imported} row(s)`);
            setRowNotes(savedRowNotes(result));
            await refreshStore();
            setEditing(false);
        } catch (error) { setFailure(getApiErrorMessage(error, 'Could not import the showroom target file.')); }
        finally { finish(); }
    };

    const branchName = (b) => b.name || b.code;
    const toggle = (id) => setOpenKeys((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
    const catCount = (bid) => STORE_CAT_HEADS
        .reduce((count, head) => count + (draft?.[bid]?.[head.slug] || []).filter((tier) => tier.param !== '' && tier.param != null).length, 0);
    const tierResolved = (bid, tier) => {
        if (tier.param === '' || tier.param == null) return null;
        if (tier.method === 'ratio_of_total_sale') return Math.round(Number(draft?.[bid]?.sale || 0) * Number(tier.param) / 100);
        return Number(tier.param);
    };
    /* A dense tier grid cannot carry a visible label per box without doubling
       its height, so each numeric field names itself for assistive tech and the
       box title above it carries the visible name. */
    const numberField = (id, label, value, onChange, { placeholder, labelHidden = false } = {}) => (
        <AppInput id={id} {...(labelHidden ? { 'aria-label': label } : { label })} type="number" inputMode="decimal" step="any"
            value={value} disabled={ro} placeholder={placeholder} error={errors[id]}
            onChange={(next) => { clearError(id); onChange(next); }} />
    );

    return (
        <PageContainer className="tgx">
            <div className="tva-toolbar">
                <TargetMonthFilter month={month} max={currentMonthKey()} disabled={busy}
                    onChange={(value) => { if (value && value !== month) requestLeave(() => onMonthChange(value)); }} />
                <div className="tgx-toolbar-status">
                    {scheme && <span className={`tva-status tva-status--${scheme.status}`}>{isLocked ? 'Locked' : 'Draft'} · {prettyMonth(month)}</span>}
                    {dirty && <span className="tva-status tva-status--draft" role="status">Unsaved changes</span>}
                </div>
                <span className="tva-toolbar__spacer" />
                <AppButton variant="ghost" size="sm" onClick={() => leaveTo(`/sales/achievement?month=${month}`)}>Dashboard</AppButton>
                <AppButton variant="ghost" size="sm" onClick={() => leaveTo(`/targets/set/rso?month=${month}`)}>RSO targets</AppButton>
                {isAdmin && <AppButton variant="secondary" size="sm" disabled={!loaded || busy} loading={operation === 'copy'} onClick={onCopy}>Copy {prettyMonth(prev)}</AppButton>}
                {isAdmin && <AppButton variant={isLocked ? 'secondary' : 'primary'} size="sm" disabled={!loaded || busy} loading={operation === 'lock'} onClick={onLock}>{isLocked ? 'Unlock' : 'Lock month'}</AppButton>}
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
                        onClick={() => requestLeave(discard, { title: 'Load the latest showroom targets?', message: `Your unsaved changes for ${prettyMonth(month)} will be replaced by the saved targets.`, label: 'Discard and load latest' })}>
                        Load latest
                    </AppButton>
                </div>
            )}
            {serverState && (branchesQ.backgroundError || storeQ.backgroundError) && (
                <p className="tgx-status-note" role="status">Refresh failed. The targets shown are the last loaded copy{editing ? ', and your draft is kept' : ''}.</p>
            )}
            {isLocked && (
                <div className="tva-note">
                    This month is <strong>locked</strong>. {isAdmin ? 'You can still amend targets as an admin.' : 'Ask an admin to unlock to edit.'}
                </div>
            )}

            <SectionCard
                id="tgx-store-targets"
                title="Showroom targets"
                sub={loaded ? `${filtered.length} showrooms · ${prettyMonth(month)}` : prettyMonth(month)}
                right={
                    <div className="tgx-tools">
                        <AppSearchBar value={q} onChange={setQ} disabled={!loaded}
                            placeholder="Search showroom" ariaLabel="Search showroom" />
                        {!editing && isAdmin && <AppButton ref={editRef} variant="primary" size="sm" disabled={!loaded || busy} onClick={() => { setErrors({}); setEditing(true); }}>Edit</AppButton>}
                        <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" hidden onChange={onImportFile} />
                        <div className="tgx-more">
                            <AppButton variant="secondary" size="sm" className="tgx-more__toggle"
                                aria-expanded={moreOpen} aria-controls="tgx-store-more-actions"
                                onClick={() => setMoreOpen((open) => !open)}>
                                More actions
                            </AppButton>
                            <div id="tgx-store-more-actions" className={`tgx-more__group${moreOpen ? '' : ' is-collapsed'}`}>
                                <AppButton variant="ghost" size="sm" onClick={downloadTemplate}>Excel template</AppButton>
                                {editing && <AppButton variant="ghost" size="sm" disabled={busy} loading={operation === 'import'} onClick={onImportClick}>Import Excel</AppButton>}
                                {editing && <AppButton variant="ghost" size="sm" className="tgx-btn-danger" disabled={busy} loading={operation === 'clear'} onClick={onClear}>Clear all</AppButton>}
                            </div>
                        </div>
                    </div>
                }
                footer={loaded ? (
                    <AppPagination
                        page={page}
                        pageCount={filtered.length ? totalPages : 0}
                        totalRecords={filtered.length}
                        onChange={setPage}
                        ariaControls="tgx-store-target-list"
                        ariaLabel="Showroom target pagination"
                    />
                ) : undefined}
            >
                {!loaded ? (
                    loadFailed ? (
                        <TargetLoadFailure title="Could not load showroom targets" message={loadMessage}>
                            <AppButton variant="secondary" loading={branchesQ.isFetching || storeQ.isFetching}
                                onClick={() => { if (!branches) branchesQ.refetch(); if (!store) storeQ.refetch(); }}>Try again</AppButton>
                        </TargetLoadFailure>
                    ) : <TargetLoadingState label="Loading showroom targets" rows={8} />
                ) : (
                    <>
                        <div id="tgx-store-target-list" className="tva-rso-list">
                            {pageBranches.length === 0 ? (
                                <div className="tva-empty">{dq ? `No showroom matches “${q}”.` : 'No active showrooms are set up yet.'}</div>
                            ) : pageBranches.map((b) => {
                                const st = draft[b.id] || blankStoreBranch();
                                const open = openKeys.has(b.id);
                                const cc = catCount(b.id);
                                const saleId = fieldId('st', b.id, 'sale');
                                return (
                                    <div className={`tva-rso-card ${open ? 'is-open' : ''}`} key={b.id}>
                                        <DisclosureButton className="tva-store-head" onClick={() => toggle(b.id)} expanded={open}
                                            controls={open ? `tva-store-panel-${b.id}` : undefined}>
                                            <span className="tva-rso-emp tgx-code">{b.code}</span>
                                            <span className="tva-rso-name"><span className="tva-rso-name__text">{branchName(b)}</span></span>
                                            <span className="tva-rso-sum">
                                                {st.sale !== '' && st.sale != null ? `Sale ${compactRs(Number(st.sale))}` : 'Sale —'} · {cc} cat target{cc === 1 ? '' : 's'}
                                            </span>
                                            <span className="tva-rso-chev">{open ? <IconChevD size={16} /> : <IconChevR size={16} />}</span>
                                        </DisclosureButton>
                                        <AnimatePresence initial={false}>
                                            {open && (
                                                <motion.div key="body" id={`tva-store-panel-${b.id}`} className="tva-rso-body"
                                                    initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}
                                                    transition={{ duration: 0.22, ease: [0.4, 0, 0.2, 1] }}>
                                                    <div className="tva-store-grid">
                                                        <div className="tva-head-box">
                                                            <div className="tva-head-box__title">Sale (Total) — ₹</div>
                                                            {numberField(saleId, `${b.code} sale target (₹)`, st.sale, (value) => setSale(b.id, value), { placeholder: '₹ target', labelHidden: true })}
                                                        </div>
                                                        {STORE_CAT_HEADS.map((h) => (
                                                            <div className="tva-head-box" key={h.slug}>
                                                                <div className="tva-head-box__title">
                                                                    {h.label}
                                                                    {!ro && <AppButton variant="secondary" size="sm" aria-label={`Add ${b.code} ${h.label} tier`} onClick={() => addTier(b.id, h.slug, h.defMethod)}>Add tier</AppButton>}
                                                                </div>
                                                                {(st[h.slug] || []).map((t, idx) => {
                                                                    const res = tierResolved(b.id, t);
                                                                    const tierId = fieldId('st', b.id, h.slug, idx);
                                                                    return (
                                                                        <div className="tva-tier-row" key={idx}>
                                                                            <AppDropdown className="tva-tier-unit" aria-label={`${b.code} ${h.label} tier ${idx + 1} target method`} value={t.method} disabled={ro}
                                                                                searchable={false} allowClear={false} onChange={(value) => setTier(b.id, h.slug, idx, { method: value })}
                                                                                options={[{ value: 'ratio_of_total_sale', label: '%' }, { value: 'absolute', label: '₹' }]} />
                                                                            {numberField(tierId, `${b.code} ${h.label} tier ${idx + 1} (${t.method === 'ratio_of_total_sale' ? '%' : '₹'})`, t.param,
                                                                                (value) => setTier(b.id, h.slug, idx, { param: value }),
                                                                                { placeholder: t.method === 'ratio_of_total_sale' ? '%' : '₹', labelHidden: true })}
                                                                            <span className="tva-resolved tgx-tier-resolved">
                                                                                {t.method === 'ratio_of_total_sale' && res != null ? `= ${compactRs(res)}` : ''}
                                                                            </span>
                                                                            {!ro && (st[h.slug] || []).length > 1 && (
                                                                                <AppButton variant="ghost" size="sm" className="tgx-btn-danger" onClick={() => removeTier(b.id, h.slug, idx)} aria-label={`Remove ${b.code} ${h.label} tier ${idx + 1}`}>Remove</AppButton>
                                                                            )}
                                                                        </div>
                                                                    );
                                                                })}
                                                            </div>
                                                        ))}
                                                    </div>
                                                </motion.div>
                                            )}
                                        </AnimatePresence>
                                    </div>
                                );
                            })}
                        </div>

                        <p className="tva-card__hint">
                            Sale is ₹ only. Diamond / Antique-PJWS / Kitty can be ₹ or % of total sale, and can have multiple
                            entries (e.g. Diamond 9% / 10% / 12.5%). Incentive is set separately, later.
                        </p>
                    </>
                )}
            </SectionCard>

            {editing && (
                <div className="tgx-savebar">
                    <span className="tgx-savebar__state" role="status">
                        {serverChanged ? 'Saved targets changed · load the latest before saving'
                            : dirty ? 'Unsaved showroom target changes' : 'No changes yet'}
                    </span>
                    <AppButton variant="secondary" size="sm" disabled={busy} onClick={() => requestLeave(discard)}>Cancel</AppButton>
                    <AppButton variant="primary" size="sm" disabled={busy || serverChanged} loading={operation === 'save'} onClick={onSave}>Save showrooms</AppButton>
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
            <ConfirmWithReasonDialog {...reasonPrompt.dialogProps} busy={busy} />
            {/* OB-28 (owner decision, thirteenth batch, ref CLEANUP-R3-G3-FU3): who
                changed this month's figures and when, from audit.entity_change_events.
                Same admin scope as this screen (TARGET_SET_ROLES); the panel checks that
                again itself and shows nothing while the month has no saved record. */}
            <EntityHistoryPanel entityType="target_scheme" entityId={scheme?.id} recordLabel="this month’s target scheme" />
        </PageContainer>
    );
}
