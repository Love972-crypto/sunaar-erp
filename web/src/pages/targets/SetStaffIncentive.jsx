import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { targetsApi } from '../../api/targets.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { PageContainer, AppButton, AppDropdown, AppInput, SectionCard } from '../../components/shared/index.js';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { ConfirmWithReasonDialog } from '../../components/ui/ConfirmWithReasonDialog.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { prettyMonth } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import {
    LEAVE_WHILE_SAVING, STAFF_HEADS, TargetLoadFailure, TargetLoadingState, buildStaffIncentiveConfig, currentMonthKey, fieldId,
    isStaleSave, reviewDialogMessage, reviewDialogTitle, reviewStaffIncentive, savedRowNotes, seedStaffIncentive,
    reasonRefusal, staffFieldForServerError, staffFingerprint, useLeaveGuard, useReasonPrompt,
} from './targetEditorModel.js';
import { TargetMonthFilter } from './TargetMonthFilter.jsx';
import { EntityHistoryPanel } from '../org/EntityHistoryPanel.jsx';
import '../../styles/targets.css';
import '../../styles/targets-pages.css';

const ADMIN_ROLES = ['super_admin', 'admin'];

/* The three non-RSO staff classes (RSO has its own page). */
const CLASSES = [
    { v: 'store_manager', label: 'Showroom Manager' },
    { v: 'floor_manager', label: 'Floor Manager' },
    { v: 'other_staff',   label: 'Other Staff' },
];

/* Store-level heads. Threshold + rate meaning differs per head. */
const HEAD_HINTS = {
    sale:    'Threshold = store sale achievement %. Rate = flat ₹.',
    diamond: 'Threshold = diamond as % of total sale. Rate = flat ₹ OR % of diamond value.',
    antique: 'Threshold = antique as % of total sale. Rate = flat ₹ OR % of antique value.',
    kitty:   'Threshold = kitty achievement %. Rate = flat ₹ OR % of collection.',
};
const SECTION_ID = 'tgx-staff-slabs';

const blankSlab = () => ({ threshold_pct: '', rate: '', rate_type: 'flat' });

export default function SetStaffIncentive() {
    const [params, setParams] = useSearchParams();
    const month = params.get('month') || currentMonthKey();
    const [staffClass, setStaffClass] = useState('store_manager');
    usePageHeaderSet({
        label: 'Performance', title: 'Set Staff Incentive',
        tag: 'Showroom Manager / Floor Manager / Other Staff — Sale / Diamond / Antique / Kitty slabs. Edit, save, lock per month.',
    });
    /* One editor per (month, class): a confirmed switch mounts a fresh draft. */
    return <StaffIncentiveEditor key={`${month}:${staffClass}`} month={month} staffClass={staffClass}
        onMonthChange={(value) => setParams({ month: value || currentMonthKey() })} onClassChange={setStaffClass} />;
}

function StaffIncentiveEditor({ month, staffClass, onMonthChange, onClassChange }) {
    const { user } = useAuth();
    const isAdmin = ADMIN_ROLES.includes(user?.role);
    const navigate = useNavigate();

    /* Config per (month, staff class). Drives the editable slab form below. */
    const configKey = useMemo(() => ['targets', 'staff-incentive', { month, staff_class: staffClass }], [month, staffClass]);
    const cfgQ = useApiQuery(configKey, () => targetsApi.staffIncentive(month, staffClass));
    const data = cfgQ.data;
    const serverConfig = useMemo(() => (data ? seedStaffIncentive(data) : null), [data]);

    const [draft, setDraft] = useState(serverConfig);
    const [baseline, setBaseline] = useState(serverConfig);
    /* The response the draft was seeded from: its staff_class and
       config_version go back with the save (the API refuses a config without
       the class and answers 409 when the version is stale). */
    const [loadedFrom, setLoadedFrom] = useState(data);
    const [stale, setStale] = useState(false);
    const [editing, setEditing] = useState(false);
    const [operation, setOperation] = useState('');
    const [failure, setFailure] = useState('');
    const [hold, setHold] = useState('');
    const [errors, setErrors] = useState({});
    const [confirm, setConfirm] = useState(null);
    const reasonPrompt = useReasonPrompt();
    const [rowNotes, setRowNotes] = useState([]);
    const pending = useRef(false);
    const editRef = useRef(null);
    const failureRef = useRef(null);
    const focusField = useRef(null);
    const tabRefs = useRef({});

    /* Seed only while read-only: a refetch never overwrites a draft. */
    useEffect(() => {
        if (serverConfig && !editing) { setDraft(serverConfig); setBaseline(serverConfig); setLoadedFrom(data); setStale(false); }
    }, [serverConfig, editing, data]);

    const busy = Boolean(operation);
    const ro = !editing || busy;
    const loaded = Boolean(serverConfig && draft);
    const scheme = data?.scheme || null;
    const source = data ? (data.source || 'default') : null;
    const isLocked = scheme?.status === 'locked';
    const activeLabel = CLASSES.find((c) => c.v === staffClass)?.label || '';
    const dirty = Boolean(editing && draft && baseline && staffFingerprint(draft) !== staffFingerprint(baseline));
    /* A newer saved copy: other values, another config_version, or a save the API refused as stale (409). */
    const serverChanged = Boolean(editing && !busy && baseline && serverConfig && (stale
        || staffFingerprint(serverConfig) !== staffFingerprint(baseline)
        || (data?.config_version ?? null) !== (loadedFrom?.config_version ?? null)));
    const loadFailed = !data && Boolean(cfgQ.error);
    const loadMessage = loadFailed
        ? getApiErrorMessage(queryClient.getQueryState(configKey)?.error, `The ${activeLabel} incentive slabs could not be loaded.`)
        : '';
    const sourceLabel = !source || source === 'saved' ? null
        : source === 'last_month' ? 'Pre-filled from the previous month — review & Save'
            : 'Default template (owner spec) — review & Save';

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
        setEditing(false); setErrors({}); setFailure(''); setStale(false);
        if (serverConfig) { setDraft(serverConfig); setBaseline(serverConfig); setLoadedFrom(data); }
    };
    /* Nothing unsaved: navigation always goes ahead and other actions wait for
       a running operation. Unsaved changes: ask first — or, while they are
       still saving, hold the link and say why. */
    const requestLeave = (action, copy = {}) => {
        if (!dirty) { if (copy.navigation || !pending.current) action?.(); return; }
        if (pending.current) { if (copy.navigation) setHold(LEAVE_WHILE_SAVING); return; }
        setConfirm({
            title: copy.title || 'Discard unsaved incentive slab changes?',
            message: copy.message || `Your ${activeLabel} slab changes for ${prettyMonth(month)} have not been saved.`,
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
    /* Post-mutation refresh: this config + the staff payout it feeds. */
    const refresh = () => Promise.all([
        queryClient.invalidateQueries({ queryKey: configKey, exact: true }),
        queryClient.invalidateQueries({ queryKey: ['targets', 'incentive-payout'] }),
    ]);

    const upd = (change) => setDraft((current) => { const next = structuredClone(current); change(next); return next; });
    const setSlab = (head, index, patch) => upd((next) => { next.slabs[head][index] = { ...next.slabs[head][index], ...patch }; });
    const addSlab = (head) => upd((next) => { next.slabs[head].push(blankSlab()); });
    const rmSlab = (head, index) => { setErrors({}); upd((next) => { next.slabs[head].splice(index, 1); }); };
    const clearError = (id) => {
        if (!errors[id]) return;
        setErrors((current) => { const next = { ...current }; delete next[id]; return next; });
    };
    const focusOn = (id) => {
        if (!id) return;
        const toggle = document.querySelector(`[aria-controls="${SECTION_ID}"]`);
        if (toggle?.getAttribute('aria-expanded') === 'false') toggle.click();
        focusField.current = id;
    };

    const persist = async () => {
        if (!editing || !draft || !begin('save')) return;
        try {
            await queryClient.cancelQueries({ queryKey: configKey, exact: true });
            const reply = await targetsApi.saveStaffIncentive(month, staffClass, buildStaffIncentiveConfig(draft, loadedFrom));
            toast.success('Staff incentive saved');
            setRowNotes(savedRowNotes(reply));
            await refresh();
            setErrors({}); setEditing(false);
        } catch (error) {
            if (isStaleSave(error)) {
                /* Nothing was written: keep the draft, turn Save off behind the
                   changed-copy banner and fetch the latest slabs for Load latest. */
                setStale(true);
                queryClient.invalidateQueries({ queryKey: configKey, exact: true });
                return;
            }
            const message = getApiErrorMessage(error, 'Could not save staff incentive. Your draft has been kept.');
            const field = error?.response?.status === 400 ? staffFieldForServerError(error.response.data) : null;
            setFailure(message);
            if (field) { setErrors((current) => ({ ...current, [field]: message })); focusOn(field); }
        } finally { finish(); }
    };
    const onSave = () => {
        if (!editing || !draft || pending.current || serverChanged) return;
        const review = reviewStaffIncentive(draft);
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
    /* Unlock is recorded in the target change history with a required reason;
       a lock may carry one (W9-01). null: did not start; a string: the server
       refused the reason (it stays on the dialog's field); true: finished. */
    const toggleLock = async (reason) => {
        const unlocking = isLocked;
        if (!begin('lock')) return null;
        try {
            if (unlocking) await targetsApi.unlock(month, reason); else await targetsApi.lock(month, reason);
            toast.success(unlocking ? 'Unlocked' : 'Locked');
            await refresh();
            queryClient.invalidateQueries({ queryKey: ['targets', 'dashboard'] });
        } catch (error) {
            const refused = reasonRefusal(error);
            if (refused) return refused;
            setFailure(getApiErrorMessage(error, unlocking ? 'Could not unlock this month.' : 'Could not lock this month.'));
        } finally { finish(); }
        return true;
    };
    const onLock = () => {
        if (pending.current) return;
        reasonPrompt.open({
            title: `${isLocked ? 'Unlock' : 'Lock'} ${prettyMonth(month)}?`,
            message: isLocked
                ? `${prettyMonth(month)} targets and incentive configuration will be unlocked.`
                : `${prettyMonth(month)} targets and incentive configuration will be locked. Admins can still amend a locked month.`,
            label: isLocked ? 'Unlock month' : 'Lock month', cancelLabel: 'Cancel', tone: 'primary', required: isLocked, run: toggleLock,
        });
    };

    /* Tabs pattern: one tab stop for the list, arrows and Home/End move focus,
       Enter or Space activates the focused class. */
    const onTabKeyDown = (index) => (event) => {
        const last = CLASSES.length - 1;
        const target = event.key === 'ArrowRight' ? (index === last ? 0 : index + 1)
            : event.key === 'ArrowLeft' ? (index === 0 ? last : index - 1)
            : event.key === 'Home' ? 0
            : event.key === 'End' ? last
            : null;
        if (target === null) return;
        event.preventDefault();
        tabRefs.current[CLASSES[target].v]?.focus();
    };

    /* Slab rows are a dense grid: each control names itself for assistive tech
       and the head box title above carries the visible name. */
    const numberField = (id, label, value, onChange, placeholder) => (
        <AppInput id={id} aria-label={label} type="number" inputMode="decimal" step="any" placeholder={placeholder}
            value={value} disabled={ro} error={errors[id]}
            onChange={(next) => { clearError(id); onChange(next); }} />
    );

    return (
        <PageContainer className="tgx">
            <div className="tva-toolbar">
                <TargetMonthFilter month={month} max={currentMonthKey()} disabled={busy}
                    onChange={(value) => { const next = value || currentMonthKey(); if (next !== month) requestLeave(() => onMonthChange(next)); }} />
                <div className="tgx-toolbar-status">
                    {scheme && <span className={`tva-status tva-status--${scheme.status}`}>{isLocked ? 'Locked' : 'Draft'} · {prettyMonth(month)}</span>}
                    {source && source !== 'saved' && <span className="tva-status tva-status--draft">{source === 'last_month' ? 'from last month' : 'template'}</span>}
                    {dirty && <span className="tva-status tva-status--draft" role="status">Unsaved changes</span>}
                </div>
                <span className="tva-toolbar__spacer" />
                <AppButton variant="ghost" size="sm" onClick={() => leaveTo(`/targets/incentive?month=${month}`)}>RSO incentive</AppButton>
                {isAdmin && !editing && <AppButton ref={editRef} variant="primary" size="sm" disabled={!loaded || busy} onClick={() => { setErrors({}); setEditing(true); }}>Edit</AppButton>}
                {isAdmin && !editing && <AppButton variant={isLocked ? 'secondary' : 'ghost'} size="sm" disabled={!data || busy} loading={operation === 'lock'} onClick={onLock}>{isLocked ? 'Unlock' : 'Lock month'}</AppButton>}
            </div>

            {/* staff-class tabs */}
            <div className="tva-tabs" role="tablist" aria-label="Staff class">
                {CLASSES.map((c, index) => (
                    <AppButton key={c.v}
                        ref={(node) => { tabRefs.current[c.v] = node; }}
                        role="tab" id={`staff-tab-${c.v}`} aria-selected={staffClass === c.v}
                        aria-controls="staff-panel" tabIndex={staffClass === c.v ? 0 : -1} disabled={busy}
                        variant={staffClass === c.v ? 'secondary' : 'ghost'} size="sm"
                        onKeyDown={onTabKeyDown(index)}
                        onClick={() => { if (staffClass !== c.v) requestLeave(() => onClassChange(c.v)); }}>
                        {c.label}
                    </AppButton>
                ))}
            </div>

            <div className="tva-tabpanel" role="tabpanel" id="staff-panel" aria-labelledby={`staff-tab-${staffClass}`}>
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
                    <p>Saved {activeLabel} slabs changed while you were editing. Your draft is kept; Save stays off until you load the latest slabs.</p>
                    <AppButton variant="secondary" size="sm" disabled={busy}
                        onClick={() => requestLeave(discard, { title: 'Load the latest incentive slabs?', message: `Your unsaved ${activeLabel} slab changes for ${prettyMonth(month)} will be replaced by the saved slabs.`, label: 'Discard and load latest' })}>
                        Load latest
                    </AppButton>
                </div>
            )}
            {data && cfgQ.backgroundError && (
                <p className="tgx-status-note" role="status">Refresh failed. The slabs shown are the last loaded copy{editing ? ', and your draft is kept' : ''}.</p>
            )}
            {sourceLabel && <div className="tva-note tva-note--info">{sourceLabel}</div>}
            {isLocked && (
                <div className="tva-note">
                    This month is <strong>locked</strong>. {isAdmin ? 'You can still amend as an admin (Edit).' : 'Ask an admin to unlock.'}
                </div>
            )}

            <SectionCard id={SECTION_ID} title={`${activeLabel} — incentive slabs`} sub={`≥ threshold → rate · ${prettyMonth(month)}`}>
                {!loaded ? (
                    loadFailed ? (
                        <TargetLoadFailure title={`Could not load ${activeLabel} incentive slabs`} message={loadMessage}>
                            <AppButton variant="secondary" loading={cfgQ.isFetching} onClick={() => cfgQ.refetch()}>Try again</AppButton>
                        </TargetLoadFailure>
                    ) : <TargetLoadingState label={`Loading ${activeLabel} incentive slabs`} rows={6} />
                ) : (
                    <>
                        <div className="tva-store-grid">
                            {STAFF_HEADS.map((h) => (
                                <div className="tva-head-box" key={h.slug}>
                                    <div className="tva-head-box__title">
                                        {h.label}
                                        {!ro && <AppButton variant="secondary" size="sm" aria-label={`Add ${h.label} slab`} onClick={() => addSlab(h.slug)}>Add slab</AppButton>}
                                    </div>
                                    {(draft.slabs[h.slug] || []).length === 0 && <div className="tva-resolved">No slabs</div>}
                                    {(draft.slabs[h.slug] || []).map((r, i) => {
                                        const thresholdId = fieldId('staff', h.slug, i, 'threshold');
                                        const rateId = fieldId('staff', h.slug, i, 'rate');
                                        const unit = r.rate_type === 'flat' ? '₹' : '%';
                                        return (
                                            <div className="tva-tier-row" key={i}>
                                                <span className="tva-resolved">≥</span>
                                                {numberField(thresholdId, `${h.label} slab ${i + 1} threshold (%)`, r.threshold_pct, (value) => setSlab(h.slug, i, { threshold_pct: value }), '%')}
                                                <span className="tva-resolved">→</span>
                                                {numberField(rateId, `${h.label} slab ${i + 1} rate (${unit})`, r.rate, (value) => setSlab(h.slug, i, { rate: value }), unit)}
                                                <AppDropdown className="tva-tier-unit" aria-label={`${h.label} slab ${i + 1} rate type`} value={r.rate_type} disabled={ro}
                                                    searchable={false} allowClear={false} onChange={(value) => setSlab(h.slug, i, { rate_type: value })}
                                                    options={[{ value: 'flat', label: '₹' }, { value: 'pct', label: '%' }]} />
                                                {!ro && <AppButton variant="ghost" size="sm" className="tgx-btn-danger" onClick={() => rmSlab(h.slug, i)} aria-label={`Remove ${h.label} slab ${i + 1}`}>Remove</AppButton>}
                                            </div>
                                        );
                                    })}
                                    <p className="tva-card__hint">{HEAD_HINTS[h.slug]}</p>
                                </div>
                            ))}
                        </div>
                        <p className="tva-card__hint">
                            “≥ X% → Y” = at or above X%, pay Y (flat ₹, or a % of that head's value). Diamond/Antique threshold = that category as a % of total store sale; Sale/Kitty threshold = achievement % against target. Gate: store total sale &lt; 80% → Diamond &amp; Antique drop one slab. Editable here every month.
                        </p>
                    </>
                )}
            </SectionCard>
            </div>

            {isAdmin && editing && (
                <div className="tgx-savebar">
                    <span className="tgx-savebar__state" role="status">
                        {serverChanged ? 'Saved slabs changed · load the latest before saving'
                            : dirty ? `Unsaved ${activeLabel} slab changes` : 'No changes yet'}
                    </span>
                    <AppButton variant="secondary" size="sm" disabled={busy} onClick={() => requestLeave(discard)}>Cancel</AppButton>
                    <AppButton variant="primary" size="sm" disabled={busy || serverChanged} loading={operation === 'save'} onClick={onSave}>Save {activeLabel}</AppButton>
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
            <EntityHistoryPanel entityType="incentive_config" entityId={scheme?.id} recordLabel="this month’s incentive scheme" />
        </PageContainer>
    );
}
