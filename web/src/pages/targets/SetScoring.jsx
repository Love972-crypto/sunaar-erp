import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { targetsApi } from '../../api/targets.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { PageContainer, AppButton, AppCheckbox, AppDataTable, AppDropdown, AppInput, SectionCard } from '../../components/shared/index.js';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { ConfirmWithReasonDialog } from '../../components/ui/ConfirmWithReasonDialog.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { prettyMonth } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import {
    LEAVE_WHILE_SAVING, TargetLoadFailure, TargetLoadingState, activeWeightTotal, buildScoringConfig, currentMonthKey, fieldId,
    isStaleSave, nextCustomParamKey, reviewDialogMessage, reviewDialogTitle, reviewScoring, savedRowNotes,
    reasonRefusal, scoringFieldForServerError, scoringFingerprint, seedScoring, useLeaveGuard, useReasonPrompt,
} from './targetEditorModel.js';
import { TargetMonthFilter } from './TargetMonthFilter.jsx';
import { EntityHistoryPanel } from '../org/EntityHistoryPanel.jsx';
import '../../styles/targets.css';
import '../../styles/targets-pages.css';

const ADMIN_ROLES = ['super_admin', 'admin'];

const CLASSES = [
    { v: 'rso',            label: 'RSO' },
    { v: 'store_manager',  label: 'Showroom Manager' },
    { v: 'floor_manager',  label: 'Floor Manager' },
];

/* Target suffix per row — Sec-1 = %, Sec-2 RSO = plain, SM/FM = × Total RSO. */
const targetSuffix = (row) => {
    if (Number(row.section) === 1) return '%';
    return row.target_method === 'per_rso_multiple' ? '× RSO' : '';
};

/* A new parameter carries a real key from the moment it is added: manual
   achievements are stored under manual[param_key], so two parameters sharing a
   blank key would share one set of values, and the server's own custom_N
   numbering would then store them under a key the page never typed into. */
const blankParam = (section, config) => ({
    param_key: nextCustomParamKey(config), label: '', section,
    measure: section === 1 ? 'percent' : 'count',
    source: 'manual', source_key: null,
    target_value: '', target_method: section === 1 ? 'pct' : 'flat',
    weightage: '', is_active: true,
});

/* Which collapsible card holds a field, so focus can open it first. */
const sectionFor = (id, params) => {
    const param = /^score-p-(\d+)-/.exec(id);
    if (param) return `tgx-score-s${Number(params?.[Number(param[1])]?.section) === 2 ? 2 : 1}`;
    if (id.startsWith('score-slab-')) return 'tgx-score-slabs';
    if (id.startsWith('score-m-')) return 'tgx-score-manual';
    return null;
};

export default function SetScoring() {
    const [params, setParams] = useSearchParams();
    const month = params.get('month') || currentMonthKey();
    const [staffClass, setStaffClass] = useState('rso');
    usePageHeaderSet({
        label: 'Performance', title: 'Set Scoring',
        tag: 'RSO / Showroom Manager / Floor Manager scorecard — parameters, target, weightage, payout slabs. Edit, save, lock per month.',
    });
    /* One editor per (month, class): a confirmed switch mounts a fresh draft. */
    return <ScoringEditor key={`${month}:${staffClass}`} month={month} staffClass={staffClass}
        onMonthChange={(value) => setParams({ month: value || currentMonthKey() })} onClassChange={setStaffClass} />;
}

function ScoringEditor({ month, staffClass, onMonthChange, onClassChange }) {
    const { user } = useAuth();
    const isAdmin = ADMIN_ROLES.includes(user?.role);
    const navigate = useNavigate();

    /* Config per (month, staff class). Drives the editable scorecard form. */
    const configKey = useMemo(() => ['targets', 'scoring', { month, staff_class: staffClass }], [month, staffClass]);
    const cfgQ = useApiQuery(configKey, () => targetsApi.scoring(month, staffClass));
    const data = cfgQ.data;
    const serverConfig = useMemo(() => (data ? seedScoring(data) : null), [data]);
    const branches = useMemo(() => data?.branches || [], [data]);

    const [draft, setDraft] = useState(serverConfig);   // { params:[], slabs:[], showroom_off:[], manual:{} }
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
    const activeWeight = activeWeightTotal(draft);
    const dirty = Boolean(editing && draft && baseline && scoringFingerprint(draft) !== scoringFingerprint(baseline));
    /* A newer saved copy: other values, another config_version, or a save the API refused as stale (409). */
    const serverChanged = Boolean(editing && !busy && baseline && serverConfig && (stale
        || scoringFingerprint(serverConfig) !== scoringFingerprint(baseline)
        || (data?.config_version ?? null) !== (loadedFrom?.config_version ?? null)));
    const loadFailed = !data && Boolean(cfgQ.error);
    const loadMessage = loadFailed
        ? getApiErrorMessage(queryClient.getQueryState(configKey)?.error, `The ${activeLabel} scoring configuration could not be loaded.`)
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
            title: copy.title || 'Discard unsaved scoring changes?',
            message: copy.message || `Your ${activeLabel} scoring changes for ${prettyMonth(month)} have not been saved.`,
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
    /* Post-mutation refresh: this config + the payout whose scoring it drives. */
    const refresh = () => Promise.all([
        queryClient.invalidateQueries({ queryKey: configKey, exact: true }),
        queryClient.invalidateQueries({ queryKey: ['targets', 'incentive-payout'] }),
    ]);

    const upd = (change) => setDraft((current) => { const next = structuredClone(current); change(next); return next; });
    const setP   = (i, patch) => upd((next) => { next.params[i] = { ...next.params[i], ...patch }; });
    const addP   = (section) => upd((next) => { next.params.push(blankParam(section, next)); });
    const rmP    = (i) => { setErrors({}); upd((next) => { next.params.splice(i, 1); }); };
    const setSl  = (i, patch) => upd((next) => { next.slabs[i] = { ...next.slabs[i], ...patch }; });
    const addSl  = () => upd((next) => { next.slabs.push({ up_to_pct: '', payout_pct: '' }); });
    const rmSl   = (i) => { setErrors({}); upd((next) => { next.slabs.splice(i, 1); }); };
    const isOn   = (branchId) => !(draft?.showroom_off || []).map(Number).includes(Number(branchId));
    const toggleShowroom = (branchId) => upd((next) => {
        const off = new Set((next.showroom_off || []).map(Number));
        if (off.has(Number(branchId))) off.delete(Number(branchId)); else off.add(Number(branchId));
        next.showroom_off = [...off].sort((a, b) => a - b);
    });
    const manualVal = (pk, branchId) => draft?.manual?.[pk]?.[branchId] ?? '';
    const setManual = (pk, branchId, value) => upd((next) => {
        next.manual = next.manual || {};
        next.manual[pk] = { ...(next.manual[pk] || {}) };
        if (value === '' || value == null) delete next.manual[pk][branchId];
        else next.manual[pk][branchId] = value;
    });
    const clearError = (id) => {
        if (!errors[id]) return;
        setErrors((current) => { const next = { ...current }; delete next[id]; return next; });
    };
    const focusOn = (id) => {
        if (!id) return;
        const section = sectionFor(id, draft?.params);
        const toggle = section && document.querySelector(`[aria-controls="${section}"]`);
        if (toggle?.getAttribute('aria-expanded') === 'false') toggle.click();
        focusField.current = id;
    };

    const persist = async () => {
        if (!editing || !draft || !begin('save')) return;
        try {
            await queryClient.cancelQueries({ queryKey: configKey, exact: true });
            const reply = await targetsApi.saveScoring(month, staffClass, buildScoringConfig(draft, loadedFrom));
            toast.success('Scoring saved');
            setRowNotes(savedRowNotes(reply));
            await refresh();
            setErrors({}); setEditing(false);
        } catch (error) {
            if (isStaleSave(error)) {
                /* Nothing was written: keep the draft, turn Save off behind the
                   changed-copy banner and fetch the latest scoring for Load latest. */
                setStale(true);
                queryClient.invalidateQueries({ queryKey: configKey, exact: true });
                return;
            }
            const message = getApiErrorMessage(error, 'Could not save scoring. Your draft has been kept.');
            const field = error?.response?.status === 400 ? scoringFieldForServerError(error.response.data) : null;
            setFailure(message);
            if (field) { setErrors((current) => ({ ...current, [field]: message })); focusOn(field); }
        } finally { finish(); }
    };
    const onSave = () => {
        if (!editing || !draft || pending.current || serverChanged) return;
        const review = reviewScoring(draft, branches);
        setErrors(review.errors); setFailure('');
        const first = Object.keys(review.errors)[0];
        if (first) { focusOn(first); return; }
        if (review.warnings.length) {
            const firstWarning = review.warnings.find((warning) => warning.id)?.id;
            setConfirm({ title: reviewDialogTitle(review.warnings), message: reviewDialogMessage(review.warnings),
                label: 'Save anyway', cancelLabel: 'Go back', tone: 'primary', action: persist,
                onCancel: () => focusOn(firstWarning) });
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

    /* In-table controls take their name from aria-label: the column header
       above already shows it, so a visible label per cell would repeat it in
       every row. */
    const numberField = (id, label, value, onChange, placeholder) => (
        <AppInput id={id} aria-label={label} type="number" inputMode="decimal" step="any" placeholder={placeholder}
            value={value ?? ''} disabled={ro} error={errors[id]}
            onChange={(next) => { clearError(id); onChange(next); }} />
    );

    const renderSection = (section, title) => {
        const idxRows = (draft.params || []).map((p, i) => ({ p, i })).filter((x) => Number(x.p.section) === section);
        const columns = [
            {
                key: 'label',
                header: 'Parameter',
                render: ({ p, i }) => {
                    const labelId = fieldId('score', 'p', i, 'label');
                    return (
                        <AppInput id={labelId} aria-label={`Parameter ${i + 1} name`} value={p.label} disabled={ro}
                            placeholder="Parameter name" error={errors[labelId]}
                            onChange={(value) => { clearError(labelId); setP(i, { label: value }); }} />
                    );
                },
            },
            {
                key: 'target',
                header: 'Target',
                align: 'right',
                render: ({ p, i }) => {
                    const targetId = fieldId('score', 'p', i, 'target');
                    const name = p.label || `Parameter ${i + 1}`;
                    return (
                        <span className="tva-tier-row">
                            {numberField(targetId, `${name} target`, p.target_value, (value) => setP(i, { target_value: value }))}
                            <span className="tva-resolved">{targetSuffix(p)}</span>
                        </span>
                    );
                },
            },
            {
                key: 'weightage',
                header: 'Weightage',
                align: 'right',
                render: ({ p, i }) => {
                    const weightId = fieldId('score', 'p', i, 'weight');
                    const name = p.label || `Parameter ${i + 1}`;
                    return numberField(weightId, `${name} weightage`, p.weightage, (value) => setP(i, { weightage: value }));
                },
            },
            {
                key: 'source',
                header: 'Source',
                render: ({ p, i }) => {
                    const name = p.label || `Parameter ${i + 1}`;
                    return (
                        <AppDropdown aria-label={`Source for ${name}`} value={p.source} disabled={ro}
                            searchable={false} allowClear={false} onChange={(value) => setP(i, { source: value })}
                            options={[{ value: 'auto', label: 'Auto' }, { value: 'manual', label: 'Manual' }]} />
                    );
                },
            },
            {
                key: 'is_active',
                header: 'Active',
                render: ({ p, i }) => (
                    <AppCheckbox className="tgx-check-cell" checked={!!p.is_active} disabled={ro}
                        onChange={(checked) => setP(i, { is_active: checked })}
                        aria-label={`Active: ${p.label || `new parameter ${i + 1}`}`} />
                ),
            },
        ];
        return (
            <SectionCard
                id={`tgx-score-s${section}`}
                title={title}
                sub={`${idxRows.length} parameter${idxRows.length === 1 ? '' : 's'}`}
                right={!ro && <AppButton variant="secondary" size="sm" onClick={() => addP(section)}>Add parameter</AppButton>}
            >
                <AppDataTable
                    caption={`${title} parameters`}
                    columns={columns}
                    rows={idxRows}
                    getRowId={({ p, i }) => p.param_key || `new-${i}`}
                    minRows={3}
                    mobileCard={({ p, i }) => ({
                        title: p.label || `Parameter ${i + 1}`,
                        fields: columns.map((column) => ({ key: column.key, label: column.header, value: column.render({ p, i }) })),
                    })}
                    actions={!ro ? ({ p, i }) => (
                        <AppButton variant="ghost" size="sm" className="tgx-btn-danger"
                            onClick={() => rmP(i)} aria-label={`Remove ${p.label || `parameter ${i + 1}`}`}>Remove</AppButton>
                    ) : undefined}
                    emptyTitle="No parameters"
                    emptyMessage={`Add a parameter to score ${activeLabel} on this section.`}
                />
            </SectionCard>
        );
    };

    const slabColumns = [
        {
            key: 'up_to_pct',
            header: 'Total Score up to %',
            align: 'right',
            render: ({ s, i }) => {
                const upToId = fieldId('score', 'slab', i, 'upto');
                return numberField(upToId, `Payout tier ${i + 1} total score up to (%)`, s.up_to_pct, (value) => setSl(i, { up_to_pct: value }), '∞ (top)');
            },
        },
        {
            key: 'payout_pct',
            header: 'Payout %',
            align: 'right',
            render: ({ s, i }) => {
                const payoutId = fieldId('score', 'slab', i, 'payout');
                return numberField(payoutId, `Payout tier ${i + 1} payout (%)`, s.payout_pct, (value) => setSl(i, { payout_pct: value }));
            },
        },
    ];

    return (
        <PageContainer className="tgx">
            <div className="tva-toolbar">
                <TargetMonthFilter month={month} max={currentMonthKey()} disabled={busy}
                    onChange={(value) => { const next = value || currentMonthKey(); if (next !== month) requestLeave(() => onMonthChange(next)); }} />
                <div className="tgx-toolbar-status">
                    {scheme && <span className={`tva-status tva-status--${scheme.status}`}>{isLocked ? 'Locked' : 'Draft'} · {prettyMonth(month)}</span>}
                    {source && source !== 'saved' && <span className="tva-status tva-status--draft">{source === 'last_month' ? 'from last month' : 'template'}</span>}
                    {loaded && <span className={`tva-status ${activeWeight === 100 ? 'tva-status--locked' : 'tva-status--draft'}`}>Σ weightage {activeWeight} / 100</span>}
                    {dirty && <span className="tva-status tva-status--draft" role="status">Unsaved changes</span>}
                </div>
                <span className="tva-toolbar__spacer" />
                <AppButton variant="ghost" size="sm" onClick={() => leaveTo(`/targets/incentive?month=${month}`)}>Incentive</AppButton>
                {isAdmin && !editing && <AppButton ref={editRef} variant="primary" size="sm" disabled={!loaded || busy} onClick={() => { setErrors({}); setEditing(true); }}>Edit</AppButton>}
                {isAdmin && !editing && <AppButton variant={isLocked ? 'secondary' : 'ghost'} size="sm" disabled={!data || busy} loading={operation === 'lock'} onClick={onLock}>{isLocked ? 'Unlock' : 'Lock month'}</AppButton>}
            </div>

            {/* staff-class tabs */}
            <div className="tva-tabs" role="tablist" aria-label="Scoring class">
                {CLASSES.map((c, index) => (
                    <AppButton key={c.v}
                        ref={(node) => { tabRefs.current[c.v] = node; }}
                        role="tab" id={`scoring-tab-${c.v}`} aria-selected={staffClass === c.v}
                        aria-controls="scoring-panel" tabIndex={staffClass === c.v ? 0 : -1} disabled={busy}
                        variant={staffClass === c.v ? 'secondary' : 'ghost'} size="sm"
                        onKeyDown={onTabKeyDown(index)}
                        onClick={() => { if (staffClass !== c.v) requestLeave(() => onClassChange(c.v)); }}>
                        {c.label}
                    </AppButton>
                ))}
            </div>

            <div className="tva-tabpanel" role="tabpanel" id="scoring-panel" aria-labelledby={`scoring-tab-${staffClass}`}>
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
                    <p>Saved {activeLabel} scoring changed while you were editing. Your draft is kept; Save stays off until you load the latest scoring.</p>
                    <AppButton variant="secondary" size="sm" disabled={busy}
                        onClick={() => requestLeave(discard, { title: 'Load the latest scoring?', message: `Your unsaved ${activeLabel} scoring changes for ${prettyMonth(month)} will be replaced by the saved scoring.`, label: 'Discard and load latest' })}>
                        Load latest
                    </AppButton>
                </div>
            )}
            {data && cfgQ.backgroundError && (
                <p className="tgx-status-note" role="status">Refresh failed. The scoring shown is the last loaded copy{editing ? ', and your draft is kept' : ''}.</p>
            )}
            {sourceLabel && <div className="tva-note tva-note--info">{sourceLabel}</div>}
            {isLocked && (
                <div className="tva-note">This month is <strong>locked</strong>. {isAdmin ? 'You can still amend as an admin (Edit).' : 'Ask an admin to unlock.'}</div>
            )}

            {!loaded ? (
                <SectionCard id="tgx-score-showrooms" title={`${activeLabel} · Scoring configuration`} sub={prettyMonth(month)}>
                    {loadFailed ? (
                        <TargetLoadFailure title={`Could not load ${activeLabel} scoring configuration`} message={loadMessage}>
                            <AppButton variant="secondary" loading={cfgQ.isFetching} onClick={() => cfgQ.refetch()}>Try again</AppButton>
                        </TargetLoadFailure>
                    ) : <TargetLoadingState label={`Loading ${activeLabel} scoring configuration`} rows={8} />}
                </SectionCard>
            ) : (
                <>
                    <SectionCard
                        id="tgx-score-showrooms"
                        title={`${activeLabel} · Scoring applies to showrooms`}
                        sub={`${branches.filter((b) => isOn(b.id)).length} of ${branches.length} on`}
                    >
                        {branches.length === 0 ? <div className="tva-empty">No showrooms are set up for scoring.</div> : (
                            <div className="tva-store-grid">
                                {branches.map((b) => (
                                    <label key={b.id} className={`tva-head-box tgx-check-box${ro ? ' is-readonly' : ''}${isOn(b.id) ? '' : ' is-off'}`}>
                                        {/* Inline: the card label around it is already the clickable target. */}
                                        <AppCheckbox inline checked={isOn(b.id)} disabled={ro} onChange={() => toggleShowroom(b.id)} aria-label={`Scoring for ${b.code}`} />
                                        <span className="tva-head-box__title">{b.code}<span className="tva-resolved">{b.name || ''}</span></span>
                                        <span className={`tva-status ${isOn(b.id) ? 'tva-status--locked' : 'tva-status--draft'}`}>{isOn(b.id) ? 'On' : 'Off'}</span>
                                    </label>
                                ))}
                            </div>
                        )}
                        <p className="tva-card__hint">
                            Only “On” showrooms’ {activeLabel} enter staff scoring/payout — an “Off” showroom is excluded from scoring entirely. Each role tab has its own on/off; copy-last-month carries it forward.
                        </p>
                    </SectionCard>

                    {renderSection(1, `${activeLabel} · Section 1 — Percentage-based parameters`)}
                    {renderSection(2, `${activeLabel} · Section 2 — Value-based parameters`)}

                    {(() => {
                        const manualParams = (draft.params || []).filter((p) => p.source === 'manual' && p.is_active);
                        if (!manualParams.length) return null;
                        const onBranches = branches.filter((b) => isOn(b.id));
                        return (
                            <SectionCard id="tgx-score-manual"
                                title={`${activeLabel} · Manual achievements (showroom-wise)`}
                                sub={`${manualParams.length} manual param${manualParams.length === 1 ? '' : 's'} · ${prettyMonth(month)}`}>
                                {manualParams.map((p) => (
                                    <div className="tgx-manual-group" key={p.param_key || p.label}>
                                        <div className="tva-head-box__title tgx-manual-group__title">
                                            {p.label || 'Unnamed parameter'} <span className="tva-resolved">(target {p.target_value}{Number(p.section) === 1 ? '%' : ''})</span>
                                        </div>
                                        <div className="tva-store-grid">
                                            {onBranches.map((b) => {
                                                const id = fieldId('score', 'm', p.param_key, b.id);
                                                return (
                                                    <AppInput key={b.id} id={id} label={`${b.code} — ${p.label || 'manual value'}`}
                                                        type="number" inputMode="decimal" step="any" placeholder="—"
                                                        value={manualVal(p.param_key, b.id)} disabled={ro} error={errors[id]}
                                                        onChange={(value) => { clearError(id); setManual(p.param_key, b.id, value); }} />
                                                );
                                            })}
                                        </div>
                                    </div>
                                ))}
                                <p className="tva-card__hint">
                                    Manual number per showroom (e.g. Mystery Audit %). Only “On” showrooms are listed. The value applies to every {activeLabel} in that showroom. Update it every month.
                                </p>
                            </SectionCard>
                        );
                    })()}

                    <SectionCard
                        id="tgx-score-slabs"
                        title="Incentive slab (Total Score % → payout %)"
                        sub={`${(draft.slabs || []).length} tier${(draft.slabs || []).length === 1 ? '' : 's'}`}
                        right={!ro && <AppButton variant="secondary" size="sm" onClick={addSl}>Add tier</AppButton>}
                    >
                        <AppDataTable
                            caption="Total score to payout slabs"
                            columns={slabColumns}
                            rows={(draft.slabs || []).map((s, i) => ({ s, i }))}
                            getRowId={({ i }) => i}
                            minRows={3}
                            mobileCard={({ s, i }) => ({
                                title: `Payout tier ${i + 1}`,
                                fields: slabColumns.map((column) => ({ key: column.key, label: column.header, value: column.render({ s, i }) })),
                            })}
                            actions={!ro ? ({ i }) => (
                                <AppButton variant="ghost" size="sm" className="tgx-btn-danger"
                                    onClick={() => rmSl(i)} aria-label={`Remove payout tier ${i + 1}`}>Remove</AppButton>
                            ) : undefined}
                            emptyTitle="No slabs"
                            emptyMessage="Add a tier to turn a total score into a payout percentage."
                        />
                        <p className="tva-card__hint">
                            A Total Score % at or below a tier's “up to %” earns that payout %; leave the last “up to” blank for the top band (∞). Example: ≤90 → 90%, ≤100.99 → 100%, ≤124.99 → 110%, ∞ → 120%.
                        </p>
                    </SectionCard>

                    <div className="tva-note">
                        Weightage 0 + Active off = that parameter is off for the month. Active weightages should total <strong>100</strong> (currently {activeWeight}); Save asks you to confirm any other total. Scores flow automatically into payout: Ach% → Score → Total Score % → payout %.
                    </div>
                </>
            )}
            </div>

            {isAdmin && editing && (
                <div className="tgx-savebar">
                    <span className="tgx-savebar__state" role="status">
                        {serverChanged ? 'Saved scoring changed · load the latest before saving'
                            : dirty ? `Unsaved ${activeLabel} scoring changes` : 'No changes yet'}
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
            <EntityHistoryPanel entityType="scoring_config" entityId={scheme?.id} recordLabel="this month’s scoring scheme" />
        </PageContainer>
    );
}
