import { Section, PageHeader, Surface } from "../../anvatrix/Chrome.jsx";import { SelectField, TextField } from "../../anvatrix/Fields.jsx";import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { targetsApi } from '../../api/targets.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { ConfirmWithReasonDialog } from '../../components/ui/ConfirmWithReasonDialog.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { prettyMonth } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import {
  LEAVE_WHILE_SAVING, STAFF_HEADS, isBlankValue, slabLaddersForSave, slabsByThreshold, TargetLoadFailure, TargetLoadingState, buildStaffIncentiveConfig, currentMonthKey, fieldId,
  isStaleSave, reviewDialogMessage, reviewDialogTitle, reviewStaffIncentive, savedRowNotes, seedStaffIncentive,
  reasonRefusal, staffFieldForServerError, staffFingerprint, useLeaveGuard, useReasonPrompt } from
'./targetEditorModel.js';
import { EditedBadge, MonthStatus, SummaryStrip, TargetCard, plainNumber, rupees } from './TargetCards.jsx';
import { TargetMonthFilter } from './TargetMonthFilter.jsx';
import { EntityHistoryPanel } from '../org/EntityHistoryPanel.jsx';
import { IncentiveGateSection } from './IncentiveGateSection.jsx';
import { blankIncentiveGate } from './incentiveGateModel.js';

import { Badge, Button } from '../../anvatrix/Button.jsx';
import { Banner } from '../../anvatrix/Data.jsx';
import { MISSING } from '../../anvatrix/format.js';


const ADMIN_ROLES = ['super_admin', 'admin'];

/* The three non-RSO staff classes (RSO has its own page). */
const CLASSES = [
{ v: 'store_manager', label: 'Showroom Manager' },
{ v: 'floor_manager', label: 'Floor Manager' },
{ v: 'other_staff', label: 'Other Staff' }];


/* Store-level heads. Threshold + rate meaning differs per head. */
const HEAD_HINTS = {
  sale: 'Threshold = store sale achievement %. Rate = flat ₹.',
  diamond: 'Threshold = diamond as % of total sale. Rate = flat ₹ OR % of diamond value.',
  antique: 'Threshold = antique as % of total sale. Rate = flat ₹ OR % of antique value.',
  kitty: 'Threshold = kitty achievement %. Rate = flat ₹ OR % of collection.'
};
const SECTION_ID = 'tgx-staff-slabs';

const blankSlab = () => ({ threshold_pct: '', rate: '', rate_type: 'flat' });

/* Read mode states each slab as a sentence, in the words of HEAD_HINTS. */
const THRESHOLD_PHRASE = {
  sale: (pct) => `Store sale achievement ≥ ${pct}%`,
  diamond: (pct) => `Diamond ≥ ${pct}% of total sale`,
  antique: (pct) => `Antique ≥ ${pct}% of total sale`,
  kitty: (pct) => `Kitty achievement ≥ ${pct}%`
};
const RATE_BASIS = { sale: 'sale value', diamond: 'diamond value', antique: 'antique value', kitty: 'collection' };
const staffRateText = (slug, row) => {
  if (isBlankValue(row?.rate)) return MISSING.target;
  return row.rate_type === 'flat' ? `${rupees(row.rate)} flat` : `${plainNumber(row.rate)}% of ${RATE_BASIS[slug]}`;
};
/* The rate alone, for the Rate column: the sentence beside it names the base. */
const staffRateShort = (row) => {
  if (isBlankValue(row?.rate)) return MISSING.target;
  return row.rate_type === 'flat' ? `${rupees(row.rate)} flat` : `${plainNumber(row.rate)}%`;
};
const staffSentence = (slug, row) => {
  if (!row || isBlankValue(row.threshold_pct) || isBlankValue(row.rate)) return 'Incomplete — this slab is not saved';
  return `${THRESHOLD_PHRASE[slug](plainNumber(row.threshold_pct))} → ${staffRateText(slug, row)}`;
};
/* One head's slabs, compared for the card's edited marker. */
const staffFingerprintOf = (config, slug) => staffFingerprint({ slabs: { [slug]: config?.slabs?.[slug] || [] } });

export default function SetStaffIncentive() {
  const [params, setParams] = useSearchParams();
  const month = params.get('month') || currentMonthKey();
  const [staffClass, setStaffClass] = useState('store_manager');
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
  const serverConfig = useMemo(() => data ? seedStaffIncentive(data) : null, [data]);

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
    if (serverConfig && !editing) {setDraft(serverConfig);setBaseline(serverConfig);setLoadedFrom(data);setStale(false);}
  }, [serverConfig, editing, data]);

  const busy = Boolean(operation);
  const ro = !editing || busy;
  const loaded = Boolean(serverConfig && draft);
  const scheme = data?.scheme || null;
  const source = data ? data.source || 'default' : null;
  const isLocked = scheme?.status === 'locked';
  const activeLabel = CLASSES.find((c) => c.v === staffClass)?.label || '';
  const dirty = Boolean(editing && draft && baseline && staffFingerprint(draft) !== staffFingerprint(baseline));
  /* A newer saved copy: other values, another config_version, or a save the API refused as stale (409). */
  const serverChanged = Boolean(editing && !busy && baseline && serverConfig && (stale ||
  staffFingerprint(serverConfig) !== staffFingerprint(baseline) ||
  (data?.config_version ?? null) !== (loadedFrom?.config_version ?? null)));
  const loadFailed = !data && Boolean(cfgQ.error);
  const loadMessage = loadFailed ?
  getApiErrorMessage(queryClient.getQueryState(configKey)?.error, `The ${activeLabel} incentive slabs could not be loaded.`) :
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
      title: copy.title || 'Discard unsaved incentive changes?',
      message: copy.message || `Your ${activeLabel} slab and gate changes for ${prettyMonth(month)} have not been saved.`,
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
  /* Post-mutation refresh: this config + the staff payout it feeds. */
  const refresh = () => Promise.all([
  queryClient.invalidateQueries({ queryKey: configKey, exact: true }),
  queryClient.invalidateQueries({ queryKey: ['targets', 'incentive-payout'] })]
  );

  const upd = (change) => setDraft((current) => {const next = structuredClone(current);change(next);return next;});
  const setSlab = (head, index, patch) => upd((next) => {next.slabs[head][index] = { ...next.slabs[head][index], ...patch };});
  const addSlab = (head) => upd((next) => {next.slabs[head].push(blankSlab());});
  const rmSlab = (head, index) => {setErrors({});upd((next) => {next.slabs[head].splice(index, 1);});};
  const setGate = (index, patch) => upd((next) => {next.gates[index] = { ...next.gates[index], ...patch };});
  const addGate = () => upd((next) => {next.gates.push(blankIncentiveGate());});
  const rmGate = (index) => {setErrors({});upd((next) => {next.gates.splice(index, 1);});};
  const clearError = (id) => {
    if (!errors[id]) return;
    setErrors((current) => {const next = { ...current };delete next[id];return next;});
  };
  const focusOn = (id) => {
    if (!id) return;
    const section = id.startsWith('staff-gate-') ? 'tgx-staff-gates' : SECTION_ID;
    const toggle = document.querySelector(`[aria-controls="${section}"]`);
    if (toggle?.getAttribute('aria-expanded') === 'false') toggle.click();
    focusField.current = id;
  };

  const persist = async (config = draft) => {
    if (!editing || !config || !begin('save')) return;
    try {
      await queryClient.cancelQueries({ queryKey: configKey, exact: true });
      const reply = await targetsApi.saveStaffIncentive(month, staffClass, buildStaffIncentiveConfig(config, loadedFrom));
      toast.success('Staff incentive saved');
      setRowNotes(savedRowNotes(reply));
      await refresh();
      setErrors({});setEditing(false);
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
      if (field) {setErrors((current) => ({ ...current, [field]: message }));focusOn(field);}
    } finally {finish();}
  };
  const onSave = () => {
    if (!editing || !draft || pending.current || serverChanged) return;
    /* Owner decision (24-Sep-2026): the save stores every ladder in threshold
       order, so the draft is put in that order first — the review, the payload
       and a server error's row then name the rung the screen shows. */
    const next = { ...draft, slabs: slabLaddersForSave(draft.slabs) };
    if (staffFingerprint(next) !== staffFingerprint(draft)) setDraft(next);
    const review = reviewStaffIncentive(next);
    setErrors(review.errors);setFailure('');
    const first = Object.keys(review.errors)[0];
    if (first) {focusOn(first);return;}
    if (review.warnings.length) {
      setConfirm({ title: reviewDialogTitle(review.warnings), message: reviewDialogMessage(review.warnings),
        label: 'Save anyway', cancelLabel: 'Go back', tone: 'primary', action: () => persist(next),
        onCancel: () => focusOn(review.warnings[0].id) });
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

  /* Slab tables: the column header carries the visible name, and each
     control names itself for assistive tech. */
  const numberField = (id, label, value, onChange, placeholder) =>
  <TextField id={id} aria-label={label} type="number" inputMode="decimal" step="any" placeholder={placeholder}
  value={value} disabled={ro} error={errors[id]}
  onChange={(next) => {clearError(id);onChange(next);}} />;

  const startEditing = () => {setErrors({});setEditing(true);};
  const slabsOf = (slug) => draft?.slabs?.[slug] || [];
  const headChanged = (slug) => editing && staffFingerprintOf(draft, slug) !== staffFingerprintOf(baseline, slug);

  const slabCard = (h) => {
    const slabs = slabsOf(h.slug);
    const edited = headChanged(h.slug);
    return (
      <TargetCard
        key={h.slug}
        id={`tgs-staff-${h.slug}`}
        className={edited ? 'is-edited' : ''}
        title={h.label}
        meta={HEAD_HINTS[h.slug]}
        headlineLabel="Slabs"
        headline={slabs.length ? String(slabs.length) : 'No slabs'}
        headlineMissing={!slabs.length}
        badges={edited ? <EditedBadge edited /> : null}>
        {slabs.length === 0 ? <p className="tgs-empty">No slabs</p> : editing ?
        <table className="tgs-tiers">
            <caption className="ax-sr">{`${activeLabel} ${h.label} incentive slabs`}</caption>
            <thead>
              <tr>
                <th scope="col" className="tgs-tiers__n">Slab</th>
                <th scope="col">≥ Threshold %</th>
                <th scope="col">→ Rate</th>
                <th scope="col">Type</th>
                <th scope="col" className="tgs-tiers__act"><span className="ax-sr">Remove</span></th>
              </tr>
            </thead>
            <tbody>
              {slabs.map((r, i) => {
              const thresholdId = fieldId('staff', h.slug, i, 'threshold');
              const rateId = fieldId('staff', h.slug, i, 'rate');
              const unit = r.rate_type === 'flat' ? '₹' : '%';
              return (
                <tr key={i}>
                    <td className="tgs-tiers__n">{`Slab ${i + 1}`}</td>
                    <td data-label="≥ Threshold %">
                      {numberField(thresholdId, `${h.label} slab ${i + 1} threshold (%)`, r.threshold_pct, (value) => setSlab(h.slug, i, { threshold_pct: value }), '%')}
                    </td>
                    <td data-label="→ Rate">
                      {numberField(rateId, `${h.label} slab ${i + 1} rate (${unit})`, r.rate, (value) => setSlab(h.slug, i, { rate: value }), unit)}
                    </td>
                    <td data-label="Type">
                      <SelectField ariaLabel={`${h.label} slab ${i + 1} rate type`} value={r.rate_type} disabled={ro}
                    onChange={(value) => setSlab(h.slug, i, { rate_type: value })}
                    options={[{ value: 'flat', label: '₹' }, { value: 'pct', label: '%' }]} />
                    </td>
                    <td className="tgs-tiers__act">
                      {!ro ? <Button variant="ghost" size="sm" className="tgx-btn-danger" onClick={() => rmSlab(h.slug, i)} aria-label={`Remove ${h.label} slab ${i + 1}`}>Remove</Button> : null}
                    </td>
                  </tr>);

            })}
            </tbody>
          </table> :
        /* Read mode: the order the payout engine applies them (ascending
           threshold, the highest threshold met pays), each rate exactly as
           saved, and the slab as one sentence. */
        <table className="tgs-tiers tgs-tiers--read">
            <caption className="ax-sr">{`${activeLabel} ${h.label} incentive slabs`}</caption>
            <thead>
              <tr>
                <th scope="col" className="tgs-tiers__n">Slab</th>
                <th scope="col">≥ Threshold</th>
                <th scope="col">→ Rate</th>
                <th scope="col" className="tgs-tiers__wide">Reads as</th>
              </tr>
            </thead>
            <tbody>
              {slabsByThreshold(slabs).map(({ row: r, index }, rank) =>
            <tr key={index}>
                  <td className="tgs-tiers__n">{`Slab ${rank + 1}`}</td>
                  <td data-label="≥ Threshold" className="tgs-tiers__fig">{isBlankValue(r.threshold_pct) ? MISSING.target : `≥ ${plainNumber(r.threshold_pct)}%`}</td>
                  <td data-label="→ Rate" className="tgs-tiers__fig">{staffRateShort(r)}</td>
                  <td data-label="Reads as" className="tgs-tiers__wide tgs-note">{staffSentence(h.slug, r)}</td>
                </tr>
            )}
            </tbody>
          </table>
        }
        {slabs.length > 1 ? <p className="tgs-note">{editing ? 'Slabs are put in threshold order when you save.' : 'Slabs apply from the highest threshold met.'}</p> : null}
        {!ro ?
        <div>
            <Button variant="secondary" size="sm" aria-label={`Add ${h.label} slab`} onClick={() => addSlab(h.slug)}>Add slab</Button>
          </div> :
        null}
      </TargetCard>);

  };

  return (
    <Surface className={`tgx tgs${editing ? '' : ' tgs-readonly'}`} themeControl={false}>
      <PageHeader
        title="Set Staff Incentive"
        subtitle="Showroom Manager, Floor Manager and Other Staff — monthly incentive slabs and gate rules."
        primary={isAdmin && !editing ?
        <Button ref={editRef} variant="primary" disabled={!loaded || busy} onClick={startEditing}>Edit</Button> :
        null}
        secondary={<Button variant="ghost" onClick={() => leaveTo(`/targets/incentive?month=${month}`)}>RSO incentive</Button>} />
      <TargetMonthFilter month={month} max={currentMonthKey()} disabled={busy}
      onChange={(value) => {const next = value || currentMonthKey();if (next !== month) requestLeave(() => onMonthChange(next));}} />

      <div className="tgs-top">
        <MonthStatus scheme={scheme} isLocked={isLocked}>
          {source && source !== 'saved' ? <Badge label={source === 'last_month' ? 'From last month' : 'Template'} tone="warning" /> : null}
          {dirty ? <span role="status"><Badge label="Unsaved changes" tone="warning" /></span> : null}
        </MonthStatus>
        {isAdmin && !editing ?
        <div className="tgs-actions" data-phone-row="">
            <Button variant="secondary" size="sm" disabled={!data || busy} loading={operation === 'lock'} onClick={onLock}>{isLocked ? 'Unlock' : 'Lock month'}</Button>
          </div> :
        null}
      </div>

      {/* staff-class tabs */}
      <div className="tva-tabs" role="tablist" aria-label="Staff class" data-phone-row="">
        {CLASSES.map((c, index) =>
        <Button key={c.v}
        ref={(node) => {tabRefs.current[c.v] = node;}}
        role="tab" id={`staff-tab-${c.v}`} aria-selected={staffClass === c.v}
        aria-controls="staff-panel" tabIndex={staffClass === c.v ? 0 : -1} disabled={busy}
        variant={staffClass === c.v ? 'secondary' : 'ghost'} size="sm"
        onKeyDown={onTabKeyDown(index)}
        onClick={() => {if (staffClass !== c.v) requestLeave(() => onClassChange(c.v));}}>
            {c.label}
          </Button>
        )}
      </div>

      <div className="tva-tabpanel" role="tabpanel" id="staff-panel" aria-labelledby={`staff-tab-${staffClass}`}>
        {loaded ?
        <SummaryStrip
          label={`${activeLabel} slab summary · ${prettyMonth(month)}`}
          items={STAFF_HEADS.map((h) => {
            const slabs = slabsOf(h.slug);
            const top = slabsByThreshold(slabs).filter(({ row }) => !isBlankValue(row.threshold_pct)).at(-1)?.row;
            /* "Antique / PJWS slabs" took two lines in a half-width phone tile. */
            return { key: h.slug, label: `${h.label} slabs`, short: h.slug === 'antique' ? 'PJWS slabs' : undefined, value: String(slabs.length), missing: slabs.length ? undefined : 'No slabs',
              caption: top ? `Top: ≥ ${plainNumber(top.threshold_pct)}% → ${staffRateShort(top)}` : undefined };
          })} /> :
        null}
        {failure && <p ref={failureRef} className="tgx-feedback" role="alert" tabIndex={-1}>{failure}</p>}
        {hold && <p className="tgx-status-note" role="status">{hold}</p>}
        {rowNotes.length > 0 &&
        <div className="tgx-status-note tgx-rows-note" role="status">
            <div className="tgx-rows-note__head">
              <strong>{rowNotes.length} row{rowNotes.length === 1 ? '' : 's'} were not saved exactly as sent</strong>
              <Button variant="ghost" size="sm" onClick={() => setRowNotes([])}>Dismiss</Button>
            </div>
            <ul>{rowNotes.map((line, index) => <li key={index}>{line}</li>)}</ul>
          </div>
        }
        {serverChanged &&
        <div className="tgx-feedback" role="alert">
            <p>Saved {activeLabel} incentive rules changed while you were editing. Your draft is kept; Save stays off until you load the latest rules.</p>
            <Button variant="secondary" size="sm" disabled={busy}
          onClick={() => requestLeave(discard, { title: 'Load the latest incentive rules?', message: `Your unsaved ${activeLabel} slab and gate changes for ${prettyMonth(month)} will be replaced by the saved rules.`, label: 'Discard and load latest' })}>
              Load latest
            </Button>
          </div>
        }
        {data && cfgQ.backgroundError &&
        <p className="tgx-status-note" role="status">Refresh failed. The incentive rules shown are the last loaded copy{editing ? ', and your draft is kept' : ''}.</p>
        }
        {sourceLabel && <Banner tone="info" title={sourceLabel} />}
        {isLocked && <Banner tone="info" title="This month is locked" body={isAdmin ? 'You can still amend as an admin (Edit).' : 'Ask an admin to unlock.'} />}

        <Section id={SECTION_ID} title={`${activeLabel} — incentive slabs`} sub={`≥ threshold → rate · ${prettyMonth(month)}`}>
          {!loaded ?
          loadFailed ?
          <TargetLoadFailure title={`Could not load ${activeLabel} incentive slabs`} message={loadMessage}>
                <Button variant="secondary" loading={cfgQ.isFetching} onClick={() => cfgQ.refetch()}>Try again</Button>
              </TargetLoadFailure> :
          <TargetLoadingState label={`Loading ${activeLabel} incentive slabs`} rows={6} /> :
          <>
                <div className="tgs-grid tgs-grid--wide">{STAFF_HEADS.map(slabCard)}</div>
                <p className="tgs-note">
                  “≥ X% → Y” = at or above X%, pay Y (flat ₹, or a % of that head's value). Diamond / Antique threshold = that category as a % of total store sale; Sale / Kitty threshold = achievement % against target. The gate rules below shift the selected slab.
                </p>
              </>
          }
        </Section>
        {loaded && <IncentiveGateSection id="tgx-staff-gates" fieldPrefix="staff-gate" cardPrefix="tgs-staff-gate"
          gates={draft.gates} heads={STAFF_HEADS.map((head) => ({ value: head.slug, label: head.label }))}
          staff editing={editing} busy={busy} errors={errors} onClearError={clearError}
          onAdd={addGate} onChange={setGate} onRemove={rmGate} />}
      </div>

      {isAdmin && editing &&
      <div className="tgx-savebar">
          <span className="tgx-savebar__state" role="status">
            {serverChanged ? 'Saved rules changed · load the latest before saving' :
          dirty ? `Unsaved ${activeLabel} incentive changes` : 'No changes yet'}
          </span>
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => requestLeave(discard)}>Cancel</Button>
          <Button variant="primary" size="sm" disabled={busy || serverChanged} loading={operation === 'save'} onClick={onSave}>Save {activeLabel}</Button>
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
      <EntityHistoryPanel entityType="incentive_config" entityId={scheme?.id} recordLabel="this month’s incentive scheme" />
    </Surface>);

}
