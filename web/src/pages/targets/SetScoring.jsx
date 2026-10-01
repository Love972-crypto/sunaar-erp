import { Section, PageHeader, Surface } from "../../anvatrix/Chrome.jsx";import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { targetsApi } from '../../api/targets.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { TextField, SelectField } from '../../anvatrix/Fields.jsx';
import { MISSING } from '../../anvatrix/format.js';
import { Badge, Button } from '../../anvatrix/Button.jsx';
import { Banner } from '../../anvatrix/Data.jsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { ConfirmWithReasonDialog } from '../../components/ui/ConfirmWithReasonDialog.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { prettyMonth } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import {
  LEAVE_WHILE_SAVING, TargetLoadFailure, TargetLoadingState, activeWeightTotal, buildScoringConfig, currentMonthKey, fieldId,
  isBlankValue, isStaleSave, nextCustomParamKey, payoutTiersForSave, payoutTiersInOrder, reviewDialogMessage, reviewDialogTitle, reviewScoring, savedRowNotes,
  reasonRefusal, scoringFieldForServerError, scoringFingerprint, seedScoring, useLeaveGuard, useReasonPrompt } from
'./targetEditorModel.js';
import { EditedBadge, MonthStatus, ReadValue, SummaryStrip, TargetCard, plainNumber } from './TargetCards.jsx';
import { TargetMonthFilter } from './TargetMonthFilter.jsx';
import { EntityHistoryPanel } from '../org/EntityHistoryPanel.jsx';
import ManualScores from './ManualScores.jsx';


const ADMIN_ROLES = ['super_admin', 'admin'];

const CLASSES = [
{ v: 'rso', label: 'RSO' },
{ v: 'store_manager', label: 'Showroom Manager' },
{ v: 'floor_manager', label: 'Floor Manager' }];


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
  weightage: '', is_active: true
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
  const serverConfig = useMemo(() => data ? seedScoring(data) : null, [data]);
  const branches = useMemo(() => data?.branches || [], [data]);

  const [draft, setDraft] = useState(serverConfig); // { params:[], slabs:[], showroom_off:[], manual:{} }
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
    if (serverConfig && !editing) {setDraft(serverConfig);setBaseline(serverConfig);setLoadedFrom(data);setStale(false);}
  }, [serverConfig, editing, data]);

  const busy = Boolean(operation);
  const ro = !editing || busy;
  const loaded = Boolean(serverConfig && draft);
  const scheme = data?.scheme || null;
  const source = data ? data.source || 'default' : null;
  const isLocked = scheme?.status === 'locked';
  const activeLabel = CLASSES.find((c) => c.v === staffClass)?.label || '';
  const activeWeight = activeWeightTotal(draft);
  const dirty = Boolean(editing && draft && baseline && scoringFingerprint(draft) !== scoringFingerprint(baseline));
  /* A newer saved copy: other values, another config_version, or a save the API refused as stale (409). */
  const serverChanged = Boolean(editing && !busy && baseline && serverConfig && (stale ||
  scoringFingerprint(serverConfig) !== scoringFingerprint(baseline) ||
  (data?.config_version ?? null) !== (loadedFrom?.config_version ?? null)));
  const loadFailed = !data && Boolean(cfgQ.error);
  const loadMessage = loadFailed ?
  getApiErrorMessage(queryClient.getQueryState(configKey)?.error, `The ${activeLabel} scoring configuration could not be loaded.`) :
  '';
  const sourceLabel = !source || source === 'saved' ? null :
  source === 'last_month' ? 'Pre-filled from the previous month — review & Save' :
  'Default template (owner spec) — review & Save';

  useEffect(() => {if (failure && !busy) failureRef.current?.focus();}, [failure, busy]);
  useEffect(() => {
    const id = focusField.current;
    if (!id) return undefined;
    const frame = requestAnimationFrame(() => {
      const element = document.getElementById(id);
      if (element) {element.focus();focusField.current = null;}
    });
    return () => cancelAnimationFrame(frame);
  });

  const discard = () => {
    setEditing(false);setErrors({});setFailure('');setStale(false);
    if (serverConfig) {setDraft(serverConfig);setBaseline(serverConfig);setLoadedFrom(data);}
  };
  /* Nothing unsaved: navigation always goes ahead and other actions wait for
     a running operation. Unsaved changes: ask first — or, while they are
     still saving, hold the link and say why. */
  const requestLeave = (action, copy = {}) => {
    if (!dirty) {if (copy.navigation || !pending.current) action?.();return;}
    if (pending.current) {if (copy.navigation) setHold(LEAVE_WHILE_SAVING);return;}
    setConfirm({
      title: copy.title || 'Discard unsaved scoring changes?',
      message: copy.message || `Your ${activeLabel} scoring changes for ${prettyMonth(month)} have not been saved.`,
      label: copy.label || 'Discard changes', cancelLabel: 'Keep editing', tone: 'danger',
      action: () => {discard();action?.();}
    });
  };
  const leaveTo = (to) => requestLeave(() => navigate(to), { navigation: true });
  useLeaveGuard({ active: dirty, onNavigate: leaveTo });
  const begin = (name) => {
    if (pending.current || !isAdmin) return false;
    pending.current = true;setOperation(name);setFailure('');return true;
  };
  const finish = () => {pending.current = false;setOperation('');setHold('');};
  /* Post-mutation refresh: this config + the payout whose scoring it drives. */
  const refresh = () => Promise.all([
  queryClient.invalidateQueries({ queryKey: configKey, exact: true }),
  queryClient.invalidateQueries({ queryKey: ['targets', 'incentive-payout'] })]
  );

  const upd = (change) => setDraft((current) => {const next = structuredClone(current);change(next);return next;});
  const setP = (i, patch) => upd((next) => {next.params[i] = { ...next.params[i], ...patch };});
  const addP = (section) => upd((next) => {next.params.push(blankParam(section, next));});
  const rmP = (i) => {setErrors({});upd((next) => {next.params.splice(i, 1);});};
  const setSl = (i, patch) => upd((next) => {next.slabs[i] = { ...next.slabs[i], ...patch };});
  const addSl = () => upd((next) => {next.slabs.push({ up_to_pct: '', payout_pct: '' });});
  const rmSl = (i) => {setErrors({});upd((next) => {next.slabs.splice(i, 1);});};
  const isOn = (branchId) => !(draft?.showroom_off || []).map(Number).includes(Number(branchId));
  const toggleShowroom = (branchId) => upd((next) => {
    const off = new Set((next.showroom_off || []).map(Number));
    if (off.has(Number(branchId))) off.delete(Number(branchId));else off.add(Number(branchId));
    next.showroom_off = [...off].sort((a, b) => a - b);
  });
  const manualVal = (pk, branchId) => draft?.manual?.[pk]?.[branchId] ?? '';
  const setManual = (pk, branchId, value) => upd((next) => {
    next.manual = next.manual || {};
    next.manual[pk] = { ...(next.manual[pk] || {}) };
    if (value === '' || value == null) delete next.manual[pk][branchId];else
    next.manual[pk][branchId] = value;
  });
  const clearError = (id) => {
    if (!errors[id]) return;
    setErrors((current) => {const next = { ...current };delete next[id];return next;});
  };
  const focusOn = (id) => {
    if (!id) return;
    const section = sectionFor(id, draft?.params);
    const toggle = section && document.querySelector(`[aria-controls="${section}"]`);
    if (toggle?.getAttribute('aria-expanded') === 'false') toggle.click();
    focusField.current = id;
  };

  const persist = async (config = draft) => {
    if (!editing || !config || !begin('save')) return;
    try {
      await queryClient.cancelQueries({ queryKey: configKey, exact: true });
      const reply = await targetsApi.saveScoring(month, staffClass, buildScoringConfig(config, loadedFrom));
      toast.success('Scoring saved');
      setRowNotes(savedRowNotes(reply));
      await refresh();
      setErrors({});setEditing(false);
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
      if (field) {setErrors((current) => ({ ...current, [field]: message }));focusOn(field);}
    } finally {finish();}
  };
  const onSave = () => {
    if (!editing || !draft || pending.current || serverChanged) return;
    /* Owner decision (24-Sep-2026): the save stores every ladder in threshold
       order, so the draft is put in that order first — the review, the payload
       and a server error's row then name the rung the screen shows. */
    const next = { ...draft, slabs: payoutTiersForSave(draft.slabs) };
    if (scoringFingerprint(next) !== scoringFingerprint(draft)) setDraft(next);
    const review = reviewScoring(next, branches);
    setErrors(review.errors);setFailure('');
    const first = Object.keys(review.errors)[0];
    if (first) {focusOn(first);return;}
    if (review.warnings.length) {
      const firstWarning = review.warnings.find((warning) => warning.id)?.id;
      setConfirm({ title: reviewDialogTitle(review.warnings), message: reviewDialogMessage(review.warnings),
        label: 'Save anyway', cancelLabel: 'Go back', tone: 'primary', action: () => persist(next),
        onCancel: () => focusOn(firstWarning) });
      return;
    }
    persist(next);
  };
  /* Unlock is recorded in the target change history with a required reason;
     a lock may carry one (W9-01). null: did not start; a string: the server
     refused the reason (it stays on the dialog's field); true: finished. */
  const toggleLock = async (reason) => {
    const unlocking = isLocked;
    if (!begin('lock')) return null;
    try {
      if (unlocking) await targetsApi.unlock(month, reason);else await targetsApi.lock(month, reason);
      toast.success(unlocking ? 'Unlocked' : 'Locked');
      await refresh();
      queryClient.invalidateQueries({ queryKey: ['targets', 'dashboard'] });
    } catch (error) {
      const refused = reasonRefusal(error);
      if (refused) return refused;
      setFailure(getApiErrorMessage(error, unlocking ? 'Could not unlock this month.' : 'Could not lock this month.'));
    } finally {finish();}
    return true;
  };
  const onLock = () => {
    if (pending.current) return;
    reasonPrompt.open({
      title: `${isLocked ? 'Unlock' : 'Lock'} ${prettyMonth(month)}?`,
      message: isLocked ?
      `${prettyMonth(month)} targets and incentive configuration will be unlocked.` :
      `${prettyMonth(month)} targets and incentive configuration will be locked. Admins can still amend a locked month.`,
      label: isLocked ? 'Unlock month' : 'Lock month', cancelLabel: 'Cancel', tone: 'primary', required: isLocked, run: toggleLock
    });
  };

  /* Tabs pattern: one tab stop for the list, arrows and Home/End move focus,
     Enter or Space activates the focused class. */
  const onTabKeyDown = (index) => (event) => {
    const last = CLASSES.length - 1;
    const target = event.key === 'ArrowRight' ? index === last ? 0 : index + 1 :
    event.key === 'ArrowLeft' ? index === 0 ? last : index - 1 :
    event.key === 'Home' ? 0 :
    event.key === 'End' ? last :
    null;
    if (target === null) return;
    event.preventDefault();
    tabRefs.current[CLASSES[target].v]?.focus();
  };

  const numberField = (id, label, value, onChange, placeholder) =>
  <TextField
    id={id}
    aria-label={label}
    type="number"
    inputMode="decimal"
    step="any"
    placeholder={placeholder || MISSING.target}
    value={value ?? ''}
    disabled={ro}
    error={errors[id]}
    onChange={(next) => {clearError(id);onChange(next);}} />;

  const startEditing = () => {setErrors({});setEditing(true);};
  const baselineParam = (key) => (baseline?.params || []).find((item) => item.param_key === key) || null;
  const paramChanged = (p) => {
    if (!editing) return false;
    const was = baselineParam(p.param_key);
    return !was || scoringFingerprint({ params: [p] }) !== scoringFingerprint({ params: [was] });
  };
  const targetText = (p) => {
    if (isBlankValue(p.target_value)) return MISSING.target;
    const suffix = targetSuffix(p);
    return suffix === '%' ? `${plainNumber(p.target_value)}%` : suffix ? `${plainNumber(p.target_value)} ${suffix}` : plainNumber(p.target_value);
  };
  const activeParams = (draft?.params || []).filter((p) => p.is_active);
  const onCount = branches.filter((b) => isOn(b.id)).length;

  /* One parameter: name, target, weightage, source and whether it counts. */
  const paramCard = ({ p, i }) => {
    const labelId = fieldId('score', 'p', i, 'label');
    const targetId = fieldId('score', 'p', i, 'target');
    const weightId = fieldId('score', 'p', i, 'weight');
    const name = p.label || `Parameter ${i + 1}`;
    const edited = paramChanged(p);
    const suffix = targetSuffix(p);
    return (
      <TargetCard
        key={p.param_key || `new-${i}`}
        id={`tgs-score-p-${fieldId(p.param_key || `new-${i}`)}`}
        className={`${edited ? 'is-edited' : ''}${p.is_active ? '' : ' is-off'}`}
        title={name}
        meta={p.source === 'manual' ? 'Manual value per showroom' : `Auto${p.source_key ? ` · ${p.source_key}` : ''}`}
        headlineLabel="Weightage"
        headline={isBlankValue(p.weightage) ? 'Not set' : plainNumber(p.weightage)}
        headlineMissing={isBlankValue(p.weightage)}
        badges={
        <>
            <Badge label={p.is_active ? 'Active' : 'Off'} tone={p.is_active ? 'success' : 'neutral'} />
            <EditedBadge edited={edited} />
          </>
        }>
        {editing ?
        <>
            <div className="tgs-fields">
              <TextField
              id={labelId}
              label="Parameter"
              value={p.label}
              disabled={ro}
              placeholder="Parameter name"
              error={errors[labelId]}
              onChange={(value) => {clearError(labelId);setP(i, { label: value });}} />
              <TextField
              id={targetId}
              label={`Target${suffix ? ` (${suffix.trim()})` : ''}`}
              type="number"
              inputMode="decimal"
              step="any"
              value={p.target_value}
              disabled={ro}
              placeholder={MISSING.target}
              error={errors[targetId]}
              onChange={(value) => {clearError(targetId);setP(i, { target_value: value });}} />
              <TextField
              id={weightId}
              label="Weightage"
              aria-label={`${name} weightage`}
              type="number"
              inputMode="decimal"
              step="any"
              value={p.weightage ?? ''}
              disabled={ro}
              placeholder={MISSING.target}
              error={errors[weightId]}
              onChange={(value) => {clearError(weightId);setP(i, { weightage: value });}} />
              <SelectField
              label={`Source for ${name}`}
              value={p.source}
              disabled={ro}
              options={[{ value: 'auto', label: 'Auto' }, { value: 'manual', label: 'Manual' }]}
              onChange={(value) => setP(i, { source: value })} />
            </div>
            <div className="tgs-block__head">
              <label className="ax-check tgs-active" data-disabled={ro || undefined}>
                <span className="ax-check-box">
                  <input
                  type="checkbox"
                  checked={!!p.is_active}
                  disabled={ro}
                  aria-label={`Active: ${name}`}
                  onChange={(event) => setP(i, { is_active: event.target.checked })} />
                  <span className="ax-check-mark" aria-hidden="true">✓</span>
                </span>
                <span className="ax-check-text">Active this month</span>
              </label>
              {!ro ? <Button label={`Remove ${name}`} variant="ghost" size="sm" onClick={() => rmP(i)} /> : null}
            </div>
          </> :
        <div className="tgs-fields">
            <ReadValue label="Target" missing={isBlankValue(p.target_value)}>{targetText(p)}</ReadValue>
            <ReadValue label="Source">{p.source === 'manual' ? 'Manual' : 'Auto'}</ReadValue>
          </div>
        }
      </TargetCard>);

  };

  const renderSection = (section, title) => {
    const idxRows = (draft.params || []).map((p, i) => ({ p, i })).filter((x) => Number(x.p.section) === section);
    return (
      <Section
        id={`tgx-score-s${section}`}
        title={title}
        sub={`${idxRows.length} parameter${idxRows.length === 1 ? '' : 's'}`}
        right={!ro && <Button label="Add parameter" variant="secondary" size="sm" onClick={() => addP(section)} />}>
        {!idxRows.length ?
        <p className="tgs-empty">Add a parameter to score {activeLabel} on this section.</p> :
        <div className="tgs-grid">{idxRows.map(paramCard)}</div>}
      </Section>);

  };

  const manualParams = loaded ? (draft.params || []).filter((p) => p.source === 'manual' && p.is_active) : [];
  const onBranches = branches.filter((b) => isOn(b.id));
  const slabs = loaded ? draft.slabs || [] : [];

  return (
    <Surface className={`tgx tgs${editing ? '' : ' tgs-readonly'}`} themeControl={false}>
      <PageHeader
        title="Set Scoring"
        subtitle="RSO, Showroom Manager and Floor Manager scorecard — parameters, targets, weightage and payout tiers for the month."
        primary={isAdmin && !editing ?
        <span ref={editRef}><Button label="Edit" onClick={startEditing} disabled={!loaded || busy} /></span> :
        null}
        secondary={<Button label="Incentive" variant="ghost" onClick={() => leaveTo(`/targets/incentive?month=${month}`)} />} />
      <TargetMonthFilter month={month} max={currentMonthKey()} disabled={busy}
      onChange={(value) => {const next = value || currentMonthKey();if (next !== month) requestLeave(() => onMonthChange(next));}} />

      <div className="tgs-top">
        <MonthStatus scheme={scheme} isLocked={isLocked}>
          {source && source !== 'saved' ? <Badge label={source === 'last_month' ? 'From last month' : 'Template'} tone="warning" /> : null}
          {dirty ? <span role="status"><Badge label="Unsaved changes" tone="warning" /></span> : null}
        </MonthStatus>
        {isAdmin && !editing ?
        <div className="tgs-actions" data-phone-row="">
            <Button label={isLocked ? 'Unlock' : 'Lock month'} variant="secondary" size="sm" onClick={onLock} disabled={!data || busy || operation === 'lock'} />
          </div> :
        null}
      </div>

      {/* staff-class tabs */}
      <div className="tva-tabs" role="tablist" aria-label="Scoring class" data-phone-row="">
        {CLASSES.map((c, index) =>
        <Button
          key={c.v}
          ref={(node) => {tabRefs.current[c.v] = node;}}
          label={c.label}
          role="tab"
          id={`scoring-tab-${c.v}`}
          aria-selected={staffClass === c.v}
          aria-controls="scoring-panel"
          tabIndex={staffClass === c.v ? 0 : -1}
          variant={staffClass === c.v ? 'secondary' : 'ghost'}
          size="sm"
          onKeyDown={onTabKeyDown(index)}
          onClick={() => {if (staffClass !== c.v) requestLeave(() => onClassChange(c.v));}}
          disabled={busy} />
        )}
      </div>

      <div className="tva-tabpanel" role="tabpanel" id="scoring-panel" aria-labelledby={`scoring-tab-${staffClass}`}>
        {loaded ?
        <SummaryStrip
          label={`${activeLabel} scoring summary · ${prettyMonth(month)}`}
          items={[
          { key: 'weight', label: 'Σ active weightage', short: 'Σ weightage', value: `${activeWeight} / 100`, caption: activeWeight === 100 ? 'Totals 100' : 'Should total 100' },
          { key: 'params', label: 'Active parameters', short: 'Active params', value: String(activeParams.length), caption: `of ${(draft.params || []).length}` },
          { key: 'showrooms', label: 'Showrooms scored', short: 'Showrooms on', value: String(onCount), caption: `of ${branches.length}` },
          { key: 'tiers', label: 'Payout tiers', value: String(slabs.length), missing: slabs.length ? undefined : 'None' }]
          } /> :
        null}
        {failure && <p ref={failureRef} className="tgx-feedback" role="alert" tabIndex={-1}>{failure}</p>}
        {hold && <p className="tgx-status-note" role="status">{hold}</p>}
        {rowNotes.length > 0 &&
        <div className="tgx-status-note tgx-rows-note" role="status">
            <div className="tgx-rows-note__head">
              <strong>{rowNotes.length} row{rowNotes.length === 1 ? '' : 's'} were not saved exactly as sent</strong>
              <Button label="Dismiss" variant="ghost" size="sm" onClick={() => setRowNotes([])} />
            </div>
            <ul>{rowNotes.map((line, index) => <li key={index}>{line}</li>)}</ul>
          </div>
        }
        {serverChanged &&
        <div className="tgx-feedback" role="alert">
            <p>Saved {activeLabel} scoring changed while you were editing. Your draft is kept; Save stays off until you load the latest scoring.</p>
            <Button label="Load latest" variant="secondary" size="sm"
          onClick={() => requestLeave(discard, { title: 'Load the latest scoring?', message: `Your unsaved ${activeLabel} scoring changes for ${prettyMonth(month)} will be replaced by the saved scoring.`, label: 'Discard and load latest' })} disabled={busy} />
          </div>
        }
        {data && cfgQ.backgroundError &&
        <p className="tgx-status-note" role="status">Refresh failed. The scoring shown is the last loaded copy{editing ? ', and your draft is kept' : ''}.</p>
        }
        {sourceLabel && <Banner tone="info" title={sourceLabel} />}
        {isLocked && <Banner tone="info" title="This month is locked" body={isAdmin ? 'You can still amend as an admin (Edit).' : 'Ask an admin to unlock.'} />}

        {!loaded ?
        <Section id="tgx-score-showrooms" title={`${activeLabel} · Scoring configuration`} sub={prettyMonth(month)}>
            {loadFailed ?
          <TargetLoadFailure title={`Could not load ${activeLabel} scoring configuration`} message={loadMessage}>
                <Button label="Try again" variant="secondary" onClick={() => cfgQ.refetch()} disabled={cfgQ.isFetching} />
              </TargetLoadFailure> :
          <TargetLoadingState label={`Loading ${activeLabel} scoring configuration`} rows={8} />}
          </Section> :
        <>
            <Section
            id="tgx-score-showrooms"
            title={`${activeLabel} · Scoring applies to showrooms`}
            sub={`${onCount} of ${branches.length} on`}>
              {branches.length === 0 ? <p className="tgs-empty">No showrooms are set up for scoring.</p> :
            <div className="tgs-onoff">
                  {branches.map((b) => editing ?
              <label key={b.id} className={`tgs-onoff__item${ro ? ' is-readonly' : ''}${isOn(b.id) ? '' : ' is-off'}`}>
                      {/* Inline: the chip label around it is already the clickable target. */}
                      <span className="ax-check ax-check-inline" data-disabled={ro || undefined}>
                        <span className="ax-check-box">
                          <input
                        type="checkbox"
                        checked={isOn(b.id)}
                        disabled={ro}
                        aria-label={`Scoring for ${b.code}`}
                        onChange={() => toggleShowroom(b.id)} />
                          <span className="ax-check-mark" aria-hidden="true">✓</span>
                        </span>
                      </span>
                      <span className="tgs-onoff__name">{b.code}<small>{b.name || ''}</small></span>
                      <Badge label={isOn(b.id) ? 'On' : 'Off'} tone={isOn(b.id) ? 'success' : 'neutral'} />
                    </label> :
              <div key={b.id} className={`tgs-onoff__item is-readonly${isOn(b.id) ? '' : ' is-off'}`}>
                      <span className="tgs-onoff__name">{b.code}<small>{b.name || ''}</small></span>
                      <Badge label={isOn(b.id) ? 'On' : 'Off'} tone={isOn(b.id) ? 'success' : 'neutral'} />
                    </div>
              )}
                </div>
            }
              <p className="tgs-note">
                Only “On” showrooms’ {activeLabel} enter staff scoring/payout — an “Off” showroom is excluded from scoring entirely. Each role tab has its own on/off; copy-last-month carries it forward.
              </p>
            </Section>

            {renderSection(1, `${activeLabel} · Section 1 — Percentage-based parameters`)}
            {renderSection(2, `${activeLabel} · Section 2 — Value-based parameters`)}

            {manualParams.length ?
          <Section id="tgx-score-manual"
          title={`${activeLabel} · Manual achievements (showroom-wise)`}
          sub={`${manualParams.length} manual param${manualParams.length === 1 ? '' : 's'} · ${prettyMonth(month)}`}>
                <div className="tgs-grid">
                  {manualParams.map((p) =>
              <TargetCard
                key={p.param_key || p.label}
                id={`tgs-score-m-${fieldId(p.param_key || p.label)}`}

                title={p.label || 'Unnamed parameter'}
                headlineLabel="Target"
                headline={targetText(p)}
                headlineMissing={isBlankValue(p.target_value)}>
                      {onBranches.length === 0 ? <p className="tgs-empty">No showroom is on for scoring.</p> :
                <table className="tgs-tiers tgs-tiers--keep">
                          <caption className="ax-sr">{`${p.label || 'Manual value'} by showroom`}</caption>
                          <thead><tr><th scope="col">Showroom</th><th scope="col">Value</th></tr></thead>
                          <tbody>
                            {onBranches.map((b) => {
                      const id = fieldId('score', 'm', p.param_key, b.id);
                      const value = manualVal(p.param_key, b.id);
                      return (
                        <tr key={b.id}>
                                  <th scope="row" className="tgs-tiers__head">{b.code}</th>
                                  <td>
                                    {editing ?
                            <TextField id={id} aria-label={`${b.code} — ${p.label || 'manual value'}`}
                            type="number" inputMode="decimal" step="any" placeholder="—"
                            value={value} disabled={ro} error={errors[id]}
                            onChange={(next) => {clearError(id);setManual(p.param_key, b.id, next);}} /> :
                            isBlankValue(value) ? <span className="tgs-empty">{MISSING.noData}</span> : <span className="tgs-tiers__fig">{plainNumber(value)}</span>}
                                  </td>
                                </tr>);

                    })}
                          </tbody>
                        </table>
                }
                    </TargetCard>
              )}
                </div>
                <p className="tgs-note">
                  Manual number per showroom (e.g. Mystery Audit %). Only “On” showrooms are listed. The value applies to every {activeLabel} in that showroom. Update it every month.
                </p>
              </Section> :
          null}

            {/* Manual numbers (owner 1-Oct-2026): admins only, saved on their own. */}
            {isAdmin ? <ManualScores month={month} staffClass={staffClass} classLabel={activeLabel} /> : null}

            <Section
            id="tgx-score-slabs"
            title="Incentive slab (Total Score % → payout %)"
            sub={`${slabs.length} tier${slabs.length === 1 ? '' : 's'}`}
            right={!ro && <Button label="Add tier" variant="secondary" size="sm" onClick={addSl} />}>
              {!slabs.length ?
            <p className="tgs-empty">Add a tier to turn a total score into a payout percentage.</p> :
            <div className="tgs-grid tgs-grid--wide"><div className="tgs-card tgs-card--flat">
                  <div className="tgs-card__body">
                    {/* Editing, a narrow card stacks each tier (its two inputs as
                        labelled halves): as a table at 360 the "Total score up
                        to %" header ran over "Payout %" and the inputs cut 120
                        to "12". Read mode stays a table. */}
                    <table className={editing ? 'tgs-tiers' : 'tgs-tiers tgs-tiers--keep'}>
                      <caption className="ax-sr">Payout tiers</caption>
                      <thead>
                        <tr>
                          <th scope="col" className="tgs-tiers__n">Tier</th>
                          <th scope="col">Total score up to %</th>
                          <th scope="col">Payout %</th>
                          {editing ? <th scope="col" className="tgs-tiers__act"><span className="ax-sr">Remove</span></th> : null}
                        </tr>
                      </thead>
                      <tbody>
                        {(editing ? slabs.map((row, index) => ({ row, index })) : payoutTiersInOrder(slabs)).map(({ row: s, index: i }, rank) => {
                      const upToId = fieldId('score', 'slab', i, 'upto');
                      const payoutId = fieldId('score', 'slab', i, 'payout');
                      return (
                        <tr key={i}>
                              <td className="tgs-tiers__n">{`Tier ${(editing ? i : rank) + 1}`}</td>
                              <td data-label="Total score up to %">
                                {editing ?
                            numberField(upToId, `Payout tier ${i + 1} total score up to (%)`, s.up_to_pct, (value) => setSl(i, { up_to_pct: value }), '∞ (top)') :
                            <span className="tgs-tiers__fig">{isBlankValue(s.up_to_pct) ? '∞ (top band)' : `≤ ${plainNumber(s.up_to_pct)}%`}</span>}
                              </td>
                              <td data-label="Payout %">
                                {editing ?
                            numberField(payoutId, `Payout tier ${i + 1} payout (%)`, s.payout_pct, (value) => setSl(i, { payout_pct: value })) :
                            <span className="tgs-tiers__fig">{isBlankValue(s.payout_pct) ? MISSING.target : `${plainNumber(s.payout_pct)}%`}</span>}
                              </td>
                              {editing ?
                          <td className="tgs-tiers__act">
                                  {!ro ? <Button label="Remove" aria-label={`Remove payout tier ${i + 1}`} variant="ghost" size="sm" onClick={() => rmSl(i)} /> : null}
                                </td> :
                          null}
                            </tr>);

                    })}
                      </tbody>
                    </table>
                  </div>
                </div></div>
            }
              <p className="tgs-note">
                Tiers are read lowest “up to %” first{editing ? ', and are put in that order when you save' : ''}. A Total Score % at or below a tier's “up to %” earns that payout %; leave the last “up to” blank for the top band (∞). Example: ≤90 → 90%, ≤100.99 → 100%, ≤124.99 → 110%, ∞ → 120%.
              </p>
            </Section>

            <p className="tgs-note">
              Weightage 0 + Active off = that parameter is off for the month. Active weightages should total <strong>100</strong> (currently {activeWeight}); Save asks you to confirm any other total. Scores flow automatically into payout: Ach% → Score → Total Score % → payout %.
            </p>
          </>
        }
      </div>

      {isAdmin && editing &&
      <div className="tgx-savebar">
          <span className="tgx-savebar__state" role="status">
            {serverChanged ? 'Saved scoring changed · load the latest before saving' :
          dirty ? `Unsaved ${activeLabel} scoring changes` : 'No changes yet'}
          </span>
          <Button label="Cancel" variant="secondary" size="sm" onClick={() => requestLeave(discard)} disabled={busy} />
          <Button label={`Save ${activeLabel}`} variant="primary" size="sm" onClick={onSave} disabled={busy || serverChanged || operation === 'save'} />
        </div>
      }

      <ConfirmDialog
        open={Boolean(confirm)}
        title={confirm?.title}
        message={confirm?.message}
        confirmLabel={confirm?.label}
        cancelLabel={confirm?.cancelLabel || 'Cancel'}
        tone={confirm?.tone || 'primary'}
        fallbackFocusRef={editRef}
        onCancel={() => {const current = confirm;setConfirm(null);current?.onCancel?.();}}
        onConfirm={() => {const action = confirm?.action;setConfirm(null);action?.();}} />

      <ConfirmWithReasonDialog {...reasonPrompt.dialogProps} busy={busy} />
      {/* OB-28 (owner decision, thirteenth batch, ref CLEANUP-R3-G3-FU3): who
        changed this month's figures and when, from audit.entity_change_events.
        Same admin scope as this screen (TARGET_SET_ROLES); the panel checks that
        again itself and shows nothing while the month has no saved record. */}
      <EntityHistoryPanel entityType="scoring_config" entityId={scheme?.id} recordLabel="this month’s scoring scheme" />
    </Surface>);

}
