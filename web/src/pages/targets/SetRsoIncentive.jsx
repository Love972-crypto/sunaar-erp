import { Section, PageHeader, Surface } from "../../anvatrix/Chrome.jsx";import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import toast from 'react-hot-toast';

import { targetsApi, downloadBlob } from '../../api/targets.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { TextField, SelectField } from '../../anvatrix/Fields.jsx';
import { MISSING } from '../../anvatrix/format.js';
import { Badge, Button } from '../../anvatrix/Button.jsx';
import { Banner, Pager, SkeletonRows } from '../../anvatrix/Data.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { prettyMonth } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { ConfirmWithReasonDialog } from '../../components/ui/ConfirmWithReasonDialog.jsx';
import { downloadCsv } from '../../utils/csv.js';
import { seedRsoIncentive, incentiveFingerprint, reviewRsoIncentive, specialTagReportCsv } from './rsoIncentiveModel.js';
import { LEAVE_WHILE_SAVING, isBlankValue, reasonRefusal, slabLaddersForSave, slabsByThreshold, reviewDialogMessage, reviewDialogTitle, useLeaveGuard, useReasonPrompt } from './targetEditorModel.js';
import { EditedBadge, MonthStatus, ReadValue, SummaryStrip, TargetCard, plainNumber, rupees } from './TargetCards.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { TargetMonthFilter } from './TargetMonthFilter.jsx';
import { EntityHistoryPanel } from '../org/EntityHistoryPanel.jsx';

const ADMIN_ROLES = ['super_admin', 'admin'];
const currentMonth = () =>
new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);

/* Heads that carry slab ladders. unit drives the default rate type (% vs ₹). */
const SLAB_HEADS = [
{ slug: 'kitty', label: 'Kitty (net value)', unit: '%' },
{ slug: 'diamond', label: 'Diamond (% of sale)', unit: '%' },
{ slug: 'antique', label: 'Antique / PJWS (% of sale)', unit: '%' },
{ slug: 'collection', label: 'Kitty Collection (flat ₹)', unit: '₹' }];

/* What a % rate is a share of, for the read-mode rate text. */
const RATE_OF = { kitty: 'of kitty net value', diamond: 'of diamond value', antique: 'of antique value', collection: 'of collection' };
const BONUS_HEADS = ['gold-plain', 'diamond', 'antique', 'others', 'kitty', 'collection'];
const GATE_HEADS = ['gold-plain', 'diamond', 'antique', 'others', 'kitty', 'collection'];
const GATE_METRICS = [
{ v: 'store_total_sale', label: 'Store total sale' },
{ v: 'store_category_sale', label: 'Store category sale' },
{ v: 'kitty_vs_store_kitty', label: 'Kitty vs store kitty target' },
{ v: 'collection', label: 'Collection target' }];

/* Friendly head labels — Antique IS PJWS (one and the same). */
const HEAD_LABEL = { 'gold-plain': 'Gold Plain', diamond: 'Diamond', antique: 'Antique / PJWS', others: 'Others', kitty: 'Kitty', collection: 'Kitty Collection' };
/* Canonical main categories. There is NO separate "antique" category — it is
   pjws. */
const MAIN_CATS = [
{ v: '', label: '(all categories)' },
{ v: 'gold-plain', label: 'Gold Plain' },
{ v: 'diamond-jewellery', label: 'Diamond' },
{ v: 'pjws', label: 'Antique / PJWS' },
{ v: 'others', label: 'Others' }];


const blankSlab = (head) => ({ threshold_pct: '', rate: '', rate_type: head === 'collection' ? 'flat' : 'pct' });
const blankBonus = () => ({ head_slug: 'diamond', main_category: '', tag_threshold: 40000, bonus_pct: '', min_tier: 2 });
const blankGate = () => ({ head_slug: 'diamond', gate_metric: 'store_total_sale', gate_category: '', threshold_pct: 80, slabs_down: 1, direction: 'down' });
/* Gate direction — Down: metric threshold se NEECHE ho to slab girti hai;
   Up: metric threshold par/upar ho to slab chadhti hai (owner 2026-07-05). */
const GATE_DIRECTIONS = [
{ v: 'down', label: 'Down — if below %' },
{ v: 'up', label: 'Up — if ≥ %' }];

/* Negative kitty WINDOW ka cut kis rate par kate (owner 2026-07-31; periods ≥ 2
   par hi lagta hai). Fixed = purana flat %; Previous = jis pichle window me
   actually paisa bana tha uska slab rate. */
const NEG_BASIS = [
{ v: 'fixed_pct', label: 'Fixed % (below)' },
{ v: 'prev_period_slab', label: "Previous period's slab %" }];


export default function SetRsoIncentive() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const candidate = params.get('month');
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(candidate || '') && candidate <= currentMonth() ? candidate : currentMonth();
  const actorKey = `${user?.account_type}:${user?.id}:${user?.role}`;
  return <RsoIncentiveEditor key={`${actorKey}:${month}`} month={month} actorKey={actorKey}
  onMonthChange={(value) => setParams({ month: value || currentMonth() })} />;
}

function RsoIncentiveEditor({ month, actorKey, onMonthChange }) {
  const { user } = useAuth();
  const isAdmin = ADMIN_ROLES.includes(user?.role);
  const navigate = useNavigate();
  const queryKey = useMemo(() => ['targets', 'incentive', { month }], [month]);
  const draftKey = useMemo(() => ['targets', 'incentive-draft', actorKey, month], [actorKey, month]);
  const restored = useRef(queryClient.getQueryData(draftKey));
  /* The unsaved draft must survive navigation for the whole session. This
     observer gives its query an Infinity gcTime (queryClient.js also defaults
     the prefix), and never re-renders the editor on its own writes. */
  useQuery({ queryKey: draftKey, queryFn: () => null, enabled: false, initialData: null,
    staleTime: Infinity, gcTime: Infinity, notifyOnChangeProps: [] });
  const [cfg, setCfg] = useState(restored.current?.cfg || null);
  const [baseline, setBaseline] = useState(restored.current?.baseline || null);
  const [editing, setEditing] = useState(Boolean(restored.current?.cfg) && isAdmin);
  const [operation, setOperation] = useState('');
  const [failure, setFailure] = useState('');
  const [errors, setErrors] = useState({});
  const [confirm, setConfirm] = useState(null);
  const reasonPrompt = useReasonPrompt();
  const [hold, setHold] = useState('');
  const [specialPage, setSpecialPage] = useState(1);
  /* Bumped to move focus to a field that has no error (a reviewed warning). */
  const [focusRequest, setFocusRequest] = useState(0);
  const pending = useRef(false);
  const fileRef = useRef(null);
  const formRef = useRef(null);
  const failureRef = useRef(null);
  const focusField = useRef(null);
  const editingRef = useRef(null);
  const cfgQ = useApiQuery(queryKey, () => targetsApi.incentive(month));
  const loading = cfgQ.loading;
  const scheme = cfgQ.data?.scheme || null;
  const source = cfgQ.data?.source || 'default';
  const isLocked = scheme?.status === 'locked';
  const dirty = Boolean(editing && cfg && incentiveFingerprint(cfg) !== incentiveFingerprint(baseline));
  const serverChanged = Boolean(editing && baseline && cfgQ.data &&
  incentiveFingerprint(seedRsoIncentive(cfgQ.data)) !== incentiveFingerprint(baseline));
  const busy = Boolean(operation);
  const ro = !editing || busy;
  useEffect(() => {if (failure && !busy) failureRef.current?.focus();}, [failure, busy]);

  useEffect(() => {
    if (cfgQ.data && !editing) {
      const value = seedRsoIncentive(cfgQ.data);setCfg(value);setBaseline(value);
    }
  }, [cfgQ.data, editing]);
  useEffect(() => {
    /* Keep the observed query and clear its data rather than removing it. */
    if (dirty) queryClient.setQueryData(draftKey, { cfg, baseline });else
    if (queryClient.getQueryData(draftKey) != null) queryClient.setQueryData(draftKey, null);
  }, [cfg, baseline, dirty, draftKey]);
  useEffect(() => {
    const id = focusField.current;
    if (!id) return undefined;
    const section = id.startsWith('inc-special-') ? 'tgx-inc-special' : id.startsWith('inc-slab-') ? 'tgx-inc-slabs' :
    id.startsWith('inc-bonus-') ? 'tgx-inc-bonus' : id.startsWith('inc-gate-') ? 'tgx-inc-gates' : 'tgx-inc-negcut';
    const toggle = formRef.current?.querySelector(`[aria-controls="${section}"]`);
    if (toggle?.getAttribute('aria-expanded') === 'false') toggle.click();
    const frame = requestAnimationFrame(() => {document.getElementById(id)?.focus();focusField.current = null;});
    return () => cancelAnimationFrame(frame);
  }, [errors, specialPage, focusRequest]);

  const discard = () => {
    setEditing(false);setErrors({});setFailure('');
    queryClient.setQueryData(draftKey, null);
    if (cfgQ.data) {const value = seedRsoIncentive(cfgQ.data);setCfg(value);setBaseline(value);}
  };
  /* Nothing unsaved: navigation always goes ahead, and other actions wait for
     the running operation. Unsaved changes: ask first, or, while they are
     still saving, hold the link and say why. */
  const requestLeave = (action, copy = {}) => {
    if (!dirty) {if (copy.navigation || !pending.current) action?.();return;}
    if (pending.current) {if (copy.navigation) setHold(LEAVE_WHILE_SAVING);return;}
    setConfirm({ title: 'Discard unsaved incentive changes?', message: `Your changes for ${prettyMonth(month)} have not been saved.`, label: 'Discard changes', action: () => {discard();action?.();} });
  };
  const leaveTo = (to) => requestLeave(() => navigate(to), { navigation: true });
  useLeaveGuard({ active: dirty, onNavigate: leaveTo });
  const begin = (name) => {
    if (pending.current || !isAdmin) return false;
    pending.current = true;setOperation(name);setFailure('');return true;
  };
  const finish = () => {pending.current = false;setOperation('');setHold('');};
  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey });
    queryClient.invalidateQueries({ queryKey: ['targets', 'incentive-payout'] });
  };
  const upd = (fn) => setCfg((current) => {const next = structuredClone(current);fn(next);return next;});
  const setSetting = (patch) => upd((next) => {next.settings = { ...next.settings, ...patch };});
  const setSlab = (head, index, patch) => upd((next) => {next.slabs[head][index] = { ...next.slabs[head][index], ...patch };});
  const addSlab = (head) => upd((next) => {next.slabs[head].push(blankSlab(head));});
  const rmSlab = (head, index) => upd((next) => {next.slabs[head].splice(index, 1);});
  const setBonus = (index, patch) => upd((next) => {next.tagBonuses[index] = { ...next.tagBonuses[index], ...patch };});
  const addBonus = () => upd((next) => {next.tagBonuses.push(blankBonus());});
  const rmBonus = (index) => upd((next) => {next.tagBonuses.splice(index, 1);});
  const setGate = (index, patch) => upd((next) => {next.gates[index] = { ...next.gates[index], ...patch };});
  const addGate = () => upd((next) => {next.gates.push(blankGate());});
  const rmGate = (index) => upd((next) => {next.gates.splice(index, 1);});
  const setSpecial = (index, patch) => upd((next) => {next.specialTags[index] = { ...next.specialTags[index], ...patch };});
  const addSpecial = () => {upd((next) => {next.specialTags.push({ main_category: '', tag_id: '', rate: '', rate_type: 'pct' });});setSpecialPage(Math.ceil(((cfg?.specialTags.length || 0) + 1) / PAGINATION_PAGE_SIZE));};
  const rmSpecial = (index) => {upd((next) => {next.specialTags.splice(index, 1);});setSpecialPage((page) => Math.min(page, Math.max(1, Math.ceil((cfg.specialTags.length - 1) / PAGINATION_PAGE_SIZE))));};
  const clearError = (id, action) => (value) => {setErrors((current) => ({ ...current, [id]: undefined }));action(value);};
  const numberField = (id, label, value, action, extra = {}) => {
    const { labelHidden = false, ...rest } = extra;
    return (
      <TextField
        id={id}
        {...labelHidden ? { 'aria-label': label, label: undefined } : { label }}
        type="number"
        step="any"
        value={value ?? ''}
        onChange={clearError(id, action)}
        error={errors[id]}
        disabled={ro}
        placeholder={MISSING.target}
        {...rest} />);


  };
  /* labelHidden: inside a slab or tag table the column header is the visible
     label, and the control carries the full name for assistive tech. */
  const selectField = (label, value, options, action, disabled = ro, labelHidden = false) =>
  <SelectField
    label={labelHidden ? undefined : label}
    ariaLabel={label}
    value={value}
    options={options}
    onChange={action}
    disabled={disabled} />;


  const categories = (value) => {
    const options = MAIN_CATS.map((item) => ({ value: item.v, label: item.label }));
    return value && !options.some((item) => item.value === value) ? [...options, { value, label: value }] : options;
  };
  const heads = BONUS_HEADS.map((value) => ({ value, label: HEAD_LABEL[value] }));
  const units = [{ value: 'pct', label: '%' }, { value: 'flat', label: '₹' }];
  const specialPageRows = (cfg?.specialTags || []).slice((specialPage - 1) * PAGINATION_PAGE_SIZE, specialPage * PAGINATION_PAGE_SIZE).
  map((row, offset) => ({ ...row, index: (specialPage - 1) * PAGINATION_PAGE_SIZE + offset }));
  const dlTemplate = async () => {
    try {downloadBlob(await targetsApi.incentiveSpecialTemplate(), 'special-tags-template.csv');}
    catch (error) {toast.error(getApiErrorMessage(error));}
  };
  /* "Download current" carries its report block (SEC-19); Upload CSV reads
     the table under it, so the file still round-trips. */
  const dlCurrent = () => {
    const tags = cfg.specialTags || [];
    downloadCsv(`special-tags-${month}.csv`, specialTagReportCsv(tags, {
      report: 'Special tag incentives',
      scope: 'RSO incentive configuration (all showrooms)',
      filters: [['Month', prettyMonth(month)]],
      dateBasis: 'Configuration month',
      asOf: editing && dirty ? 'Unsaved draft shown on screen' : `Saved configuration${isLocked ? ' (month locked)' : ''}`,
      coverage: `${tags.length} special tag${tags.length === 1 ? '' : 's'} in this configuration`,
      notes: [['Re-import', 'Upload CSV on Set RSO Incentive reads the table below this block']]
    }));
  };
  const onUploadSpecial = async (event) => {
    const file = event.target.files?.[0];event.target.value = '';
    if (!file || !editing || !begin('import')) return;
    try {
      const response = await targetsApi.incentiveSpecialImport(file);
      const rows = (response.rows || []).map((row) => ({ ...row, main_category: row.main_category || '' }));
      if (!rows.length) {setFailure('No valid special tags were found. Your current draft has been kept.');return;}
      setConfirm({ title: 'Replace special tag draft?', message: `${rows.length} parsed tags will replace ${cfg.specialTags.length} current tags. Review the rows before saving the month.`, label: 'Use imported tags', action: () => {upd((next) => {next.specialTags = rows;});setSpecialPage(1);setErrors({});} });
    } catch (error) {setFailure(getApiErrorMessage(error, 'Could not import special tags. Your draft has been kept.'));} finally
    {finish();}
  };
  /* Bring a field into view — its special-tag page and collapsed section
     are opened by the focus effect — then focus it. */
  const focusOn = (id) => {
    if (!id) return;
    focusField.current = id;
    const match = id.match(/^inc-special-(\d+)-/);if (match) setSpecialPage(Math.floor(Number(match[1]) / PAGINATION_PAGE_SIZE) + 1);
    setFocusRequest((value) => value + 1);
  };
  const persist = async (config = cfg) => {
    if (!editing || serverChanged || !begin('save')) return;
    try {
      await queryClient.cancelQueries({ queryKey, exact: true });
      const result = await targetsApi.saveIncentive(month, config);
      queryClient.setQueryData(queryKey, result);const value = seedRsoIncentive(result);
      setCfg(value);setBaseline(value);setEditing(false);queryClient.setQueryData(draftKey, null);
      toast.success('Incentive config saved');invalidate();
    } catch (error) {setFailure(getApiErrorMessage(error, 'Could not save incentive. Your draft has been kept.'));} finally
    {finish();}
  };
  /* Errors (a blank or unreadable value the API would skip or refuse) block
     and take focus. Negative values save after one review (owner decision
     OQ-16, warn-only): Save anyway sends the draft as typed, Go back keeps it
     and focuses the first value named. */
  const onSave = (event) => {
    event.preventDefault();
    if (!editing || pending.current || serverChanged) return;
    /* Owner decision (24-Sep-2026): the save stores every ladder in threshold
       order, so the draft is put in that order first — the review, the payload
       and a server error's row then name the rung the screen shows. */
    const next = { ...cfg, slabs: slabLaddersForSave(cfg.slabs) };
    if (incentiveFingerprint(next) !== incentiveFingerprint(cfg)) setCfg(next);
    const review = reviewRsoIncentive(next);setErrors(review.errors);setFailure('');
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
    if (!begin('lock')) return null;
    try {
      if (isLocked) await targetsApi.unlock(month, reason);else await targetsApi.lock(month, reason);
      toast.success(isLocked ? 'Unlocked' : 'Locked');invalidate();
      queryClient.invalidateQueries({ queryKey: ['targets', 'dashboard'] });
    } catch (error) {
      const refused = reasonRefusal(error);
      if (refused) return refused;
      setFailure(getApiErrorMessage(error));
    } finally {finish();}
    return true;
  };
  const isPrevSlabBasis = cfg?.settings?.kitty_negative_basis === 'prev_period_slab';
  const sourceLabel = source === 'saved' ? null : source === 'last_month' ?
  `Pre-filled from ${prettyMonth(month)}'s previous month — review & Save` : 'Default template (owner spec) — review & Save';

  /* Read mode shows every value as text; the inputs appear only after Edit. */
  const optionLabel = (options, value, fallback = MISSING.target) => options.find((item) => item.v === value)?.label || (value ? String(value) : fallback);
  const catLabel = (value) => value ? MAIN_CATS.find((item) => item.v === value)?.label || value : 'All categories';
  const rateText = (rate, type) => isBlankValue(rate) ? MISSING.target : type === 'flat' ? rupees(rate) : `${plainNumber(rate)}%`;
  const pctText = (value) => isBlankValue(value) ? MISSING.target : `${plainNumber(value)}%`;
  const slabCount = cfg ? SLAB_HEADS.reduce((sum, head) => sum + (cfg.slabs[head.slug] || []).length, 0) : 0;
  const bonusSentence = (row) => `${HEAD_LABEL[row.head_slug] || row.head_slug} · ${catLabel(row.main_category)}: +${pctText(row.bonus_pct)} when the tag value is below ${rupees(row.tag_threshold)}, from slab ${isBlankValue(row.min_tier) ? MISSING.target : plainNumber(row.min_tier)} up`;
  const gateSentence = (row) => {
    const metric = optionLabel(GATE_METRICS, row.gate_metric);
    const category = row.gate_metric === 'store_category_sale' ? ` (${catLabel(row.gate_category)})` : '';
    const slabs = isBlankValue(row.slabs_down) ? MISSING.target : plainNumber(row.slabs_down);
    const head = HEAD_LABEL[row.head_slug] || row.head_slug;
    return (row.direction || 'down') === 'up' ?
    `${metric}${category} ≥ ${pctText(row.threshold_pct)} → ${head} climbs ${slabs} slab${Number(row.slabs_down) === 1 ? '' : 's'}` :
    `${metric}${category} below ${pctText(row.threshold_pct)} → ${head} drops ${slabs} slab${Number(row.slabs_down) === 1 ? '' : 's'}`;
  };

  return (
    <Surface className={`tgx tgs rso-incentive-editor${editing ? '' : ' tgs-readonly'}`} themeControl={false}>
      <PageHeader
        title="Set RSO Incentive"
        subtitle="Monthly slabs per head, tag bonuses, gates and special tag rates."
        primary={isAdmin && !editing ?
        <span ref={editingRef}><Button label="Edit" onClick={() => setEditing(true)} disabled={!cfg || busy} /></span> :
        null}
        secondary={
        <>
            {/* UIA-16: the achievement dashboard directly, carrying the month
              being edited — /targets redirects without the query string. */}
            <Button label="Dashboard" variant="ghost" onClick={() => leaveTo(`/sales/achievement?month=${month}`)} />
            <Button label="RSO targets" variant="ghost" onClick={() => leaveTo(`/targets/set/rso?month=${month}`)} />
          </>
        } />
      <form ref={formRef} onSubmit={onSave} noValidate className="rso-incentive-form tgx" aria-busy={busy || undefined}>
        <TargetMonthFilter month={month} max={currentMonth()} disabled={busy}
        onChange={(value) => {if (value && value !== month) requestLeave(() => onMonthChange(value));}} />
        <div className="tgs-top">
          <MonthStatus scheme={scheme} isLocked={isLocked}>
            {sourceLabel && cfg ? <Badge label={source === 'last_month' ? 'From last month' : 'Template'} tone="warning" /> : null}
            {dirty ? <span role="status"><Badge label="Unsaved changes" tone="warning" /></span> : null}
          </MonthStatus>
          <div className="tgs-actions" data-phone-row="">
            <Button label="Refresh config" variant="ghost" size="sm" onClick={cfgQ.refetch} disabled={busy || cfgQ.isFetching} />
            {isAdmin && !editing && <Button label={
            isLocked ? 'Unlock' : 'Lock month'} variant="secondary" size="sm" onClick={() => reasonPrompt.open({ title: isLocked ? 'Unlock this month?' : 'Lock this month?', message: `${prettyMonth(month)} target configuration will be ${isLocked ? 'unlocked' : 'locked'}. Admin amendment permissions remain unchanged.`, label: isLocked ? 'Unlock' : 'Lock month', required: isLocked, run: toggleLock })} disabled={!cfg || operation === 'lock'} />}
          </div>
        </div>

        {cfg ?
        <SummaryStrip
          label={`RSO incentive summary · ${prettyMonth(month)}`}
          items={[
          { key: 'periods', label: 'Kitty periods', value: isBlankValue(cfg.settings.kitty_periods_count) ? null : plainNumber(cfg.settings.kitty_periods_count), missing: isBlankValue(cfg.settings.kitty_periods_count) ? MISSING.target : undefined, caption: Number(cfg.settings.kitty_periods_count) > 1 ? 'windows in the month' : 'whole month' },
          { key: 'cut', label: 'Negative cut', value: isBlankValue(cfg.settings.kitty_negative_deduct_pct) ? null : pctText(cfg.settings.kitty_negative_deduct_pct), missing: isBlankValue(cfg.settings.kitty_negative_deduct_pct) ? MISSING.target : undefined, caption: optionLabel(NEG_BASIS, cfg.settings.kitty_negative_basis || 'fixed_pct') },
          { key: 'slabs', label: 'Slabs', value: String(slabCount), caption: `over ${SLAB_HEADS.length} heads` },
          { key: 'bonus', label: 'Tag bonuses', value: String(cfg.tagBonuses.length) },
          { key: 'gates', label: 'Gates', value: String(cfg.gates.length) },
          { key: 'special', label: 'Special tags', value: String(cfg.specialTags.length) }]
          } /> :
        null}

        {failure && <p ref={failureRef} className="rso-incentive-feedback tgx-feedback" role="alert" tabIndex={-1}>{failure}</p>}
        {hold && <p className="tgx-status-note" role="status">{hold}</p>}
        {cfgQ.backgroundError && <p className="tgx-status-note" role="status">Refresh failed. Your visible configuration and draft are retained.</p>}
        {serverChanged && <div className="tgx-feedback" role="alert">
            <p>The saved configuration changed while you were editing. Your draft is retained. Review the latest configuration before saving.</p>
            <Button label="Load latest configuration" variant="secondary" onClick={() => requestLeave(discard)} disabled={busy} />
          </div>}
        {sourceLabel && cfg && <Banner tone="info" title={sourceLabel} />}
        {isLocked && cfg && <Banner tone="info" title="This month is locked" body={isAdmin ? 'You can still amend as an admin (Edit).' : 'Ask an admin to unlock.'} />}
        <div className={!cfg && !cfgQ.error ? 'rso-incentive-state' : 'tgs-stack'} aria-busy={loading || undefined}>
          {!cfg && !cfgQ.error ? <SkeletonRows count={8} /> : null}
          {!cfg && cfgQ.error ?
          <Banner
            tone="danger"
            title="Could not load incentive configuration"
            body="Try again to review this month's settings."
            action={<Button label="Try again" variant="secondary" onClick={cfgQ.refetch} disabled={cfgQ.isFetching} />} /> :
          null}
          {cfg ?
          <>
              {/* Kitty settings — negative-value cut + dynamic periods */}
              <Section id="tgx-inc-negcut" title="Kitty — negative cut & periods" sub={prettyMonth(month)}>
                <div className="tgs-card">
                  <div className="tgs-card__body">
                    {editing ?
                  <div className="tgs-fields">
                        {selectField('Negative cut basis', cfg.settings.kitty_negative_basis || 'fixed_pct', NEG_BASIS.map((item) => ({ value: item.v, label: item.label })), (value) => setSetting({ kitty_negative_basis: value }))}
                        {numberField('inc-negative-cut', 'Deduct % of negative', cfg.settings.kitty_negative_deduct_pct, (value) => setSetting({ kitty_negative_deduct_pct: value }), { min: 0, help: isPrevSlabBasis ? 'Fallback only, when no earlier window paid' : '% of a negative kitty value' })}
                        {numberField('inc-periods', 'Kitty periods', cfg.settings.kitty_periods_count, (value) => setSetting({ kitty_periods_count: value }), { step: 1, min: 1, max: 10, help: '1 = whole month' })}
                      </div> :
                  <div className="tgs-fields">
                        <ReadValue label="Negative cut basis">{optionLabel(NEG_BASIS, cfg.settings.kitty_negative_basis || 'fixed_pct')}</ReadValue>
                        <ReadValue label="Deduct % of negative" missing={isBlankValue(cfg.settings.kitty_negative_deduct_pct)}>
                          <span id="inc-negative-cut">{pctText(cfg.settings.kitty_negative_deduct_pct)}</span>
                        </ReadValue>
                        <ReadValue label="Kitty periods" missing={isBlankValue(cfg.settings.kitty_periods_count)}>
                          <span id="inc-periods">{isBlankValue(cfg.settings.kitty_periods_count) ? MISSING.target : `${plainNumber(cfg.settings.kitty_periods_count)}${Number(cfg.settings.kitty_periods_count) === 1 ? ' (whole month)' : ' windows'}`}</span>
                        </ReadValue>
                      </div>
                  }
                    <details className="rso-incentive-help"><summary>How negative cuts and periods work</summary><p className="tgs-note">
                      If an RSO's kitty net value (new − pre-matured) turns <strong>negative</strong>, this % of the negative amount is deducted from their incentive. (Editable every month — 10, 2, …)
                      <br />
                      <strong>Periods:</strong> 1 = one target for the whole month (default). 2/3/4… = the month splits into that many day-windows
                      (e.g. July with 3 → 1–10, 11–20, 21–31), each with target = monthly kitty target ÷ periods. Each window picks its own slab
                      from its GROSS ach% and pays out on its NET; month-end gates (collection / showroom kitty) shift every window together.
                      RSO only — SM/FM/Other stay monthly.
                      <br />
                      <strong>Negative cut basis:</strong> <em>Fixed %</em> = every negative window is cut at the % above (old behaviour).
                      <em> Previous period's slab %</em> = a negative window is cut at the rate of the nearest <strong>earlier window that
                      actually paid</strong> — e.g. 1–10 earned 8%, then 11–20 goes ₹−84,000 → cut = 8% (not the fixed %). A window that
                      paid ₹0 (no business) is skipped, and if no earlier window paid at all (e.g. 1–10 itself is negative) the fixed % above
                      is used. Same month only — no carry-over from the previous month. Needs periods ≥ 2.
                    </p></details>
                  </div>
                </div>
              </Section>

              {/* Slab ladders: one card per head, one table row per slab */}
              <Section id="tgx-inc-slabs" title="Incentive slabs" sub="≥ achievement % → rate">
                <div className="tgs-grid tgs-grid--wide">
                  {SLAB_HEADS.map((head) => {
                  const rows = cfg.slabs[head.slug] || [];
                  const edited = editing && JSON.stringify(rows) !== JSON.stringify(baseline?.slabs?.[head.slug] || []);
                  return (
                    <TargetCard
                      key={head.slug}
                      id={`tgs-inc-slab-${head.slug}`}
                      className={edited ? 'is-edited' : ''}
                      title={head.label}
                      headlineLabel="Slabs"
                      headline={rows.length ? String(rows.length) : 'None'}
                      headlineMissing={!rows.length}
                      badges={edited ? <EditedBadge edited /> : null}>
                        {rows.length === 0 ? <p className="tgs-empty">No slabs configured for this head.</p> : editing ?
                      <table className="tgs-tiers">
                            <caption className="ax-sr">{`${head.label} slabs`}</caption>
                            <thead>
                              <tr>
                                <th scope="col" className="tgs-tiers__n">Slab</th>
                                <th scope="col">≥ Achievement %</th>
                                <th scope="col">Rate</th>
                                <th scope="col">Type</th>
                                <th scope="col" className="tgs-tiers__act"><span className="ax-sr">Remove</span></th>
                              </tr>
                            </thead>
                            <tbody>
                              {rows.map((row, index) =>
                          <tr key={index}>
                                  <td className="tgs-tiers__n">{`Slab ${index + 1}`}</td>
                                  <td data-label="≥ Achievement %">
                                    {numberField(`inc-slab-${head.slug}-${index}-threshold`, `${head.label} slab ${index + 1} ≥ achievement %`, row.threshold_pct, (value) => setSlab(head.slug, index, { threshold_pct: value }), { labelHidden: true })}
                                  </td>
                                  <td data-label="Rate">
                                    {numberField(`inc-slab-${head.slug}-${index}-rate`, `${head.label} slab ${index + 1} rate`, row.rate, (value) => setSlab(head.slug, index, { rate: value }), { labelHidden: true })}
                                  </td>
                                  <td data-label="Type">
                                    {selectField(`${head.label} slab ${index + 1} rate type`, row.rate_type, units, (value) => setSlab(head.slug, index, { rate_type: value }), ro, true)}
                                  </td>
                                  <td className="tgs-tiers__act">
                                    <Button label="Remove" aria-label={`Remove ${head.slug} slab ${index + 1}`} variant="ghost" size="sm" onClick={() => rmSlab(head.slug, index)} disabled={busy} />
                                  </td>
                                </tr>
                          )}
                            </tbody>
                          </table> :
                      /* Read mode: the engine's order (ascending threshold,
                         the highest threshold met pays), rates exactly as saved. */
                      <table className="tgs-tiers tgs-tiers--read">
                            <caption className="ax-sr">{`${head.label} slabs`}</caption>
                            <thead>
                              <tr>
                                <th scope="col" className="tgs-tiers__n">Slab</th>
                                <th scope="col">≥ Achievement</th>
                                <th scope="col">Rate</th>
                              </tr>
                            </thead>
                            <tbody>
                              {slabsByThreshold(rows).map(({ row, index }, rank) =>
                          <tr key={index}>
                                  <td className="tgs-tiers__n">{`Slab ${rank + 1}`}</td>
                                  <td data-label="≥ Achievement" className="tgs-tiers__fig">{isBlankValue(row.threshold_pct) ? MISSING.target : `≥ ${plainNumber(row.threshold_pct)}%`}</td>
                                  <td data-label="Rate" className="tgs-tiers__fig">{rateText(row.rate, row.rate_type)}{row.rate_type === 'flat' || isBlankValue(row.rate) ? '' : ` ${RATE_OF[head.slug]}`}</td>
                                </tr>
                          )}
                            </tbody>
                          </table>
                      }
                        {rows.length > 1 ? <p className="tgs-note">{editing ? 'Slabs are put in threshold order when you save.' : 'Slabs apply from the highest threshold met.'}</p> : null}
                        {editing ? <div><Button label={`Add ${head.slug} slab`} variant="secondary" size="sm" onClick={() => addSlab(head.slug)} disabled={busy} /></div> : null}
                      </TargetCard>);

                })}
                </div>
                <details className="rso-incentive-help"><summary>How incentive slabs work</summary><p className="tgs-note">
                  “≥ X% → Y” = at/above X% achievement, pay Y (% of value, or flat ₹). Lowest row (≥0%) is the below-target floor.
                </p></details>
              </Section>

              {/* Tag bonuses */}
              <Section
              id="tgx-inc-bonus"
              title="Tag-value bonus"
              sub={`${cfg.tagBonuses.length} rule${cfg.tagBonuses.length === 1 ? '' : 's'}`}
              right={editing && <Button label="Add bonus" variant="secondary" size="sm" onClick={addBonus} disabled={busy} />}>
                {cfg.tagBonuses.length === 0 ? <p className="tgs-empty">No tag bonuses configured.</p> :
              <div className="tgs-grid tgs-grid--wide">{cfg.tagBonuses.map((row, index) =>
                <TargetCard key={index} id={`tgs-inc-bonus-${index}`} title={`Bonus ${index + 1}`}
                headlineLabel="Bonus" headline={pctText(row.bonus_pct)} headlineMissing={isBlankValue(row.bonus_pct)}>
                      {editing ?
                  <div className="tgs-fields">
                          {selectField(`Bonus ${index + 1} head`, row.head_slug, heads, (value) => setBonus(index, { head_slug: value }))}
                          {selectField(`Bonus ${index + 1} main category`, row.main_category || '', categories(row.main_category), (value) => setBonus(index, { main_category: value }))}
                          {numberField(`inc-bonus-${index}-threshold`, 'Tag value below ₹', row.tag_threshold, (value) => setBonus(index, { tag_threshold: value }))}
                          {numberField(`inc-bonus-${index}-rate`, 'Bonus %', row.bonus_pct, (value) => setBonus(index, { bonus_pct: value }))}
                          {numberField(`inc-bonus-${index}-tier`, 'From slab number', row.min_tier, (value) => setBonus(index, { min_tier: value }), { step: 1, min: 1 })}
                          <div className="tgs-field-end"><Button label="Remove bonus" aria-label={`Remove bonus ${index + 1}`} variant="ghost" size="sm" onClick={() => rmBonus(index)} disabled={busy} /></div>
                        </div> :
                  <p className="tgs-sentence">{bonusSentence(row)}</p>}
                    </TargetCard>
                )}</div>
              }
                <details className="rso-incentive-help"><summary>How tag bonuses work</summary><p className="tgs-note">Extra % when a line-item tag value is below the threshold (e.g. Diamond +0.50% if tag &lt; ₹40000), applied from the given slab upward.</p></details>
              </Section>

              {/* Gates */}
              <Section
              id="tgx-inc-gates"
              title="Gates (slab shifts)"
              sub={`${cfg.gates.length} rule${cfg.gates.length === 1 ? '' : 's'}`}
              right={editing && <Button label="Add gate" variant="secondary" size="sm" onClick={addGate} disabled={busy} />}>
                {cfg.gates.length === 0 ? <p className="tgs-empty">No gates configured.</p> :
              <div className="tgs-grid tgs-grid--wide">{cfg.gates.map((row, index) =>
                <TargetCard key={index} id={`tgs-inc-gate-${index}`} title={`Gate ${index + 1}`}
                headlineLabel={(row.direction || 'down') === 'up' ? 'Climbs' : 'Drops'}
                headline={isBlankValue(row.slabs_down) ? MISSING.target : `${plainNumber(row.slabs_down)} slab${Number(row.slabs_down) === 1 ? '' : 's'}`}
                headlineMissing={isBlankValue(row.slabs_down)}>
                      {editing ?
                  <div className="tgs-fields">
                          {selectField(`Gate ${index + 1} head`, row.head_slug, heads, (value) => setGate(index, { head_slug: value }))}
                          {selectField(`Gate ${index + 1} metric`, row.gate_metric, GATE_METRICS.map((item) => ({ value: item.v, label: item.label })), (value) => setGate(index, { gate_metric: value }))}
                          {selectField(`Gate ${index + 1} category`, row.gate_category || '', categories(row.gate_category), (value) => setGate(index, { gate_category: value }), ro || row.gate_metric !== 'store_category_sale')}
                          {selectField(`Gate ${index + 1} direction`, row.direction || 'down', GATE_DIRECTIONS.map((item) => ({ value: item.v, label: item.label })), (value) => setGate(index, { direction: value }))}
                          {numberField(`inc-gate-${index}-threshold`, '% threshold', row.threshold_pct, (value) => setGate(index, { threshold_pct: value }))}
                          {numberField(`inc-gate-${index}-slabs`, 'Slabs to shift', row.slabs_down, (value) => setGate(index, { slabs_down: value }), { step: 1, min: 1 })}
                          <div className="tgs-field-end"><Button label="Remove gate" aria-label={`Remove gate ${index + 1}`} variant="ghost" size="sm" onClick={() => rmGate(index)} disabled={busy} /></div>
                        </div> :
                  <p className="tgs-sentence">{gateSentence(row)}</p>}
                    </TargetCard>
                )}</div>
              }
                <details className="rso-incentive-help"><summary>How gates shift slabs</summary><p className="tgs-note">
                  Read each row — <strong>Down</strong>: “if the <strong>metric</strong> is below its <strong>%</strong>, that <strong>head</strong> drops that many slabs.”
                  <strong> Up</strong>: “if the metric is at or above the %, it climbs that many slabs” (capped at the top slab).
                  Example: store total sale &lt; 80% → Diamond &amp; Antique drop one slab; Collection ≥ 100% (Up rule) → Kitty climbs one.
                  In kitty periods mode the up/down shift applies to <strong>all periods together</strong>.
                </p></details>
              </Section>

              {/* Special tag incentives (CSV) */}
              <Section
              id="tgx-inc-special"
              title="Special tag incentives"
              sub={`${cfg.specialTags.length} tag${cfg.specialTags.length === 1 ? '' : 's'}`}
              right={
              <div className="tgs-actions" data-phone-row="">
                    <Button label="CSV template" variant="ghost" size="sm" onClick={dlTemplate} />
                    {cfg.specialTags.length > 0 && <Button label="Download current" variant="ghost" size="sm" onClick={dlCurrent} />}
                    {editing &&
                <>
                        <input ref={fileRef} type="file" accept=".csv,.xlsx,.xls" hidden onChange={onUploadSpecial} />
                        <Button label="Upload CSV" variant="ghost" size="sm" onClick={() => fileRef.current?.click()} disabled={busy || operation === 'import'} />
                        <Button label="Add tag" variant="ghost" size="sm" onClick={addSpecial} disabled={busy} />
                        {cfg.specialTags.length > 0 && <Button label="Clear all" variant="ghost" size="sm" className="tgx-btn-danger" onClick={() => setConfirm({ title: 'Clear special tag draft?', message: `${cfg.specialTags.length} tags will be removed from this draft. Save the month to apply this change.`, label: 'Clear draft tags', action: () => {upd((next) => {next.specialTags = [];});setSpecialPage(1);} })} disabled={busy} />}
                      </>
                }
                  </div>
              }>
                {!specialPageRows.length ?
              <p className="tgs-empty">Upload a file to review special tag rates, or add a row while editing.</p> :
              <>
                    <div className="tgs-card tgs-card--flat">
                      <div className="tgs-card__body">
                        <table className="tgs-tiers">
                          <caption className="ax-sr">Special tag rates</caption>
                          <thead>
                            <tr>
                              <th scope="col" className="tgs-tiers__n">#</th>
                              <th scope="col">Main category</th>
                              <th scope="col">Tag ID</th>
                              <th scope="col">Rate</th>
                              {editing ? <th scope="col">Type</th> : null}
                              {editing ? <th scope="col" className="tgs-tiers__act"><span className="ax-sr">Remove</span></th> : null}
                            </tr>
                          </thead>
                          <tbody>
                            {specialPageRows.map((row) =>
                        <tr key={row.index}>
                                <td className="tgs-tiers__n">{row.index + 1}</td>
                                <td data-label="Main category">
                                  {editing ?
                            selectField(`Tag ${row.index + 1} main category`, row.main_category || '', categories(row.main_category), (value) => setSpecial(row.index, { main_category: value }), ro, true) :
                            catLabel(row.main_category)}
                                </td>
                                <td data-label="Tag ID">
                                  {editing ?
                            <TextField
                              id={`inc-special-${row.index}-tag`}
                              aria-label={`Special tag ${row.index + 1} ID`}
                              value={row.tag_id}
                              disabled={ro}
                              error={errors[`inc-special-${row.index}-tag`]}
                              onChange={clearError(`inc-special-${row.index}-tag`, (value) => setSpecial(row.index, { tag_id: value }))} /> :
                            <span className="tgs-tiers__fig">{row.tag_id || MISSING.noData}</span>}
                                </td>
                                <td data-label="Rate">
                                  {editing ?
                            numberField(`inc-special-${row.index}-rate`, `Special tag ${row.index + 1} rate`, row.rate, (value) => setSpecial(row.index, { rate: value }), { labelHidden: true }) :
                            <span className="tgs-tiers__fig">{rateText(row.rate, row.rate_type)}</span>}
                                </td>
                                {editing ?
                          <td data-label="Type">
                                    {selectField(`Special tag ${row.index + 1} rate type`, row.rate_type, units, (value) => setSpecial(row.index, { rate_type: value }), ro, true)}
                                  </td> :
                          null}
                                {editing ?
                          <td className="tgs-tiers__act">
                                    <Button label="Remove" aria-label={`Remove special tag ${row.index + 1}`} variant="ghost" size="sm" disabled={busy} onClick={() => rmSpecial(row.index)} />
                                  </td> :
                          null}
                              </tr>
                        )}
                          </tbody>
                        </table>
                      </div>
                    </div>
                    <Pager
                  page={specialPage}
                  pages={Math.ceil(cfg.specialTags.length / PAGINATION_PAGE_SIZE)}
                  records={cfg.specialTags.length}
                  onGo={setSpecialPage} />
                  </>
              }
                <details className="rso-incentive-help"><summary>How special tag rates work</summary><p className="tgs-note">
                  These tags earn their <strong>own</strong> rate instead of the slab (their value is removed from the slab base). Example: of ₹10 lac PJWS, ₹2 lac is special tags → normal slab on ₹8 lac, special rate on ₹2 lac. If the list is unchanged it carries over from last month automatically; upload a new CSV to replace it.
                </p></details>
              </Section>
            </> :
          null}
        </div>
        {isAdmin && editing && <div className="tgx-savebar">
            <span className="tgx-savebar__state">{serverChanged ? 'Configuration changed · load latest before saving' : dirty ? 'Unsaved incentive changes' : 'Reviewing saved configuration'}</span>
            <Button label="Cancel" variant="secondary" size="sm" onClick={() => requestLeave(discard)} disabled={busy} />
            <Button label="Save incentive" type="submit" size="sm" disabled={busy || serverChanged || operation === 'save'} />
          </div>}
      </form>
      <ConfirmDialog open={Boolean(confirm)} title={confirm?.title} message={confirm?.message} confirmLabel={confirm?.label}
      cancelLabel={confirm?.cancelLabel || 'Keep editing'} tone={confirm?.tone} fallbackFocusRef={editingRef}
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
