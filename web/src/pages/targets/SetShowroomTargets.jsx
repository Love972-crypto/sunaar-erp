import { useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useNavigate, useSearchParams } from 'react-router-dom';

import { targetsApi, downloadBlob } from '../../api/targets.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { Surface, PageHeader, Section, Tools } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, SkeletonRows } from '../../anvatrix/Data.jsx';
import { FieldGrid, SelectField, TextField } from '../../anvatrix/Fields.jsx';
import { MISSING, formatMoney } from '../../anvatrix/format.js';
import { DisclosureButton } from '../../components/shared/index.js';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { ConfirmWithReasonDialog } from '../../components/ui/ConfirmWithReasonDialog.jsx';
import { IconChevR, IconChevD } from '../../components/ui/Icons.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { prettyMonth } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import {
  LEAVE_WHILE_SAVING, STORE_CAT_HEADS, TargetLoadFailure, blankStoreBranch, blankStoreTier, buildStoreRows,
  clearedStoreBranches, currentMonthKey, fieldId, previousMonthKey, reasonRefusal, reviewDialogMessage, reviewDialogTitle, reviewStoreTargets,
  savedRowNotes, seedStoreTargets, storeFieldForServerError, storeFingerprint, useLeaveGuard, useReasonPrompt } from
'./targetEditorModel.js';
import { EntityHistoryPanel } from '../org/EntityHistoryPanel.jsx';


const ADMIN_ROLES = ['super_admin', 'admin'];
const TIER_METHOD_OPTIONS = [
{ value: 'ratio_of_total_sale', label: '% of sale' },
{ value: 'absolute', label: '₹ absolute' }];


const saleCaption = (value) => {
  if (value === '' || value == null) return MISSING.target;
  return formatMoney(Number(value), { compact: true });
};

export default function SetShowroomTargets() {
  const [params, setParams] = useSearchParams();
  const month = params.get('month') || currentMonthKey();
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
  const serverState = useMemo(() => branches && store ? seedStoreTargets(branches, store) : null, [branches, store]);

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
  const [rowNotes, setRowNotes] = useState([]);
  const pending = useRef(false);
  const fileRef = useRef(null);
  const editRef = useRef(null);
  const focusField = useRef(null);
  const pendingPage = useRef(null);

  /* Seed only while read-only: a refetch never overwrites a draft. */
  useEffect(() => {
    if (serverState && !editing) {setDraft(serverState);setBaseline(serverState);}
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
  const loadMessage = loadFailed ?
  getApiErrorMessage(queryClient.getQueryState(storeQ.error ? storeKey : branchesKey)?.error, 'The showroom targets could not be loaded.') :
  '';

  useEffect(() => {const timer = setTimeout(() => setDq(q.trim().toLowerCase()), 300);return () => clearTimeout(timer);}, [q]);
  useEffect(() => {setPage(pendingPage.current ?? 1);pendingPage.current = null;}, [dq]);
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
    setEditing(false);setErrors({});setFailure('');
    if (serverState) {setDraft(serverState);setBaseline(serverState);}
  };
  /* Nothing unsaved: navigation always goes ahead — an import keeps running
     on the server — and other actions wait for the running operation.
     Unsaved changes: ask first — or, while they are still saving, hold the
     link and say why. */
  const requestLeave = (action, copy = {}) => {
    if (!dirty) {if (copy.navigation || !pending.current) action?.();return;}
    if (pending.current) {if (copy.navigation) setHold(LEAVE_WHILE_SAVING);return;}
    setConfirm({
      title: copy.title || 'Discard unsaved showroom target changes?',
      message: copy.message || `Your showroom target changes for ${prettyMonth(month)} have not been saved.`,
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
  /* Post-mutation refresh: wait for this month's targets, and mark the
     achievement dashboard that reads them stale. */
  const refreshStore = () => Promise.all([
  queryClient.invalidateQueries({ queryKey: storeKey, exact: true }),
  queryClient.invalidateQueries({ queryKey: ['targets', 'dashboard'] })]
  );

  /* Every setter works on a complete branch entry, even for a showroom that
     joined the roster after the draft was seeded. */
  const updateBranch = (bid, change) => setDraft((state) => ({ ...state, [bid]: change(state?.[bid] || blankStoreBranch()) }));
  const setSale = (bid, value) => updateBranch(bid, (entry) => ({ ...entry, sale: value }));
  const setTier = (bid, head, idx, patch) =>
  updateBranch(bid, (entry) => ({ ...entry, [head]: (entry[head] || []).map((tier, index) => index === idx ? { ...tier, ...patch } : tier) }));
  const addTier = (bid, head, defMethod) => updateBranch(bid, (entry) => ({ ...entry, [head]: [...(entry[head] || []), blankStoreTier(defMethod)] }));
  const removeTier = (bid, head, idx) => updateBranch(bid, (entry) => ({ ...entry, [head]: (entry[head] || []).filter((_, index) => index !== idx) }));
  const clearError = (id) => {
    if (!errors[id]) return;
    setErrors((current) => {const next = { ...current };delete next[id];return next;});
  };

  const roster = branches || [];
  const filtered = dq ? roster.filter((b) => `${b.name || ''} ${b.code || ''}`.toLowerCase().includes(dq)) : roster;
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGINATION_PAGE_SIZE));
  const pageBranches = filtered.slice((page - 1) * PAGINATION_PAGE_SIZE, page * PAGINATION_PAGE_SIZE);
  useEffect(() => {if (page > totalPages) setPage(totalPages);}, [page, totalPages]);

  /* Bring a field into view: its page, its expanded card, then focus. */
  const focusOn = (id) => {
    if (!id) return;
    const branch = roster.find((item) => id.startsWith(`${fieldId('st', item.id)}-`));
    if (branch) {
      const visible = filtered.findIndex((item) => item.id === branch.id);
      if (visible >= 0) setPage(Math.floor(visible / PAGINATION_PAGE_SIZE) + 1);else
      {
        pendingPage.current = Math.floor(roster.findIndex((item) => item.id === branch.id) / PAGINATION_PAGE_SIZE) + 1;
        setQ('');setDq('');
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
      setErrors({});setEditing(false);
    } catch (error) {
      const message = getApiErrorMessage(error, 'Could not save showroom targets. Your draft has been kept.');
      const field = error?.response?.status === 400 ? storeFieldForServerError(error.response.data, fields) : null;
      setFailure(message);
      if (field) {setErrors((current) => ({ ...current, [field]: message }));focusOn(field);}
    } finally {finish();}
  };
  const onSave = () => {
    if (!editing || !draft || pending.current || serverChanged) return;
    /* With the seeded copy the review also names every saved value this
       save blanks: the save deletes it, and a blank Sale target or head
       counts as ₹0 (owner decision OQ-16). */
    const review = reviewStoreTargets(roster, draft, baseline);
    setErrors(review.errors);setFailure('');
    const first = Object.keys(review.errors)[0];
    if (first) {focusOn(first);return;}
    /* A showroom whose last target was deleted is a removal, not a blank:
       say so before it is saved. */
    const warnings = [
    ...review.warnings,
    ...clearedStoreBranches(roster, draft, baseline).map((branch) => ({
      id: fieldId('st', branch.id, 'sale'),
      message: `${branch.code || branch.name || `Showroom ${branch.id}`} has no targets left, so saving removes every ${prettyMonth(month)} target for that showroom.`
    }))];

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
    } finally {finish();}
    return true;
  };
  const onCopy = () => {
    if (pending.current) return;
    reasonPrompt.open({
      title: dirty ? `Discard changes and copy ${prettyMonth(prev)}?` : `Copy ${prettyMonth(prev)} targets into ${prettyMonth(month)}?`,
      message: dirty ?
      `Your unsaved showroom target changes for ${prettyMonth(month)} will be discarded before ${prettyMonth(prev)} targets are copied in.` :
      `${prettyMonth(prev)} showroom and RSO targets will be copied into ${prettyMonth(month)}.`,
      label: dirty ? 'Discard and copy' : 'Copy targets', cancelLabel: dirty ? 'Keep editing' : 'Cancel', tone: dirty ? 'danger' : 'primary',
      run: runCopy
    });
  };
  const toggleLock = async (reason) => {
    const unlocking = isLocked;
    if (!begin('lock')) return null;
    try {
      if (unlocking) await targetsApi.unlock(month, reason);else await targetsApi.lock(month, reason);
      toast.success(unlocking ? 'Unlocked' : 'Locked');
      await refreshStore();
    } catch (error) {
      const refused = reasonRefusal(error);
      if (refused) return refused;
      setFailure(getApiErrorMessage(error, unlocking ? 'Could not unlock this month.' : 'Could not lock this month.'));
    } finally {finish();}
    return true;
  };
  const onLock = () => {
    if (pending.current) return;
    const verb = isLocked ? 'unlock' : 'lock';
    const effect = isLocked ?
    `${prettyMonth(month)} targets and incentive configuration will be unlocked.` :
    `${prettyMonth(month)} targets and incentive configuration will be locked. Admins can still amend a locked month.`;
    if (dirty) {
      reasonPrompt.open({ title: `Discard changes and ${verb} ${prettyMonth(month)}?`, message: `Your unsaved showroom target changes will be discarded. ${effect}`,
        label: `Discard and ${verb}`, cancelLabel: 'Keep editing', tone: 'danger', required: isLocked,
        run: (reason) => {if (pending.current) return null;discard();return toggleLock(reason);} });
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
    } finally {finish();}
    return true;
  };
  const onClear = () => {
    if (pending.current) return;
    reasonPrompt.open({ title: `Clear all showroom targets — ${prettyMonth(month)}`,
      message: `This permanently deletes every showroom target for this month. This cannot be undone.${dirty ? ' Your unsaved changes will also be discarded.' : ''}`,
      label: 'Clear all', cancelLabel: 'Cancel', tone: 'danger', run: doClear });
  };
  const downloadTemplate = async () => {
    try {downloadBlob(await targetsApi.storeTemplate(), 'showroom-targets-template.xlsx');}
    catch (error) {toast.error(getApiErrorMessage(error));}
  };
  const onImportClick = () => requestLeave(() => fileRef.current?.click(), {
    title: 'Discard changes and import?',
    message: `Importing updates ${prettyMonth(month)} showroom targets from the file. Your unsaved changes will be discarded first.`,
    label: 'Discard and import'
  });
  const onImportFile = async (event) => {
    const file = event.target.files?.[0];event.target.value = '';
    if (!file || !begin('import')) return;
    try {
      const result = await targetsApi.storeImport(month, file);
      toast.success(`Imported ${result.imported} row(s)`);
      setRowNotes(savedRowNotes(result));
      await refreshStore();
      setEditing(false);
    } catch (error) {setFailure(getApiErrorMessage(error, 'Could not import the showroom target file.'));} finally
    {finish();}
  };

  const branchName = (b) => b.name || b.code;
  const toggle = (id) => setOpenKeys((current) => {const next = new Set(current);if (next.has(id)) next.delete(id);else next.add(id);return next;});
  const catCount = (bid) => STORE_CAT_HEADS.
  reduce((count, head) => count + (draft?.[bid]?.[head.slug] || []).filter((tier) => tier.param !== '' && tier.param != null).length, 0);
  const tierResolved = (bid, tier) => {
    if (tier.param === '' || tier.param == null) return null;
    if (tier.method === 'ratio_of_total_sale') return Math.round(Number(draft?.[bid]?.sale || 0) * Number(tier.param) / 100);
    return Number(tier.param);
  };

  return (
    <Surface className="set-showroom-targets">
            <PageHeader
        title="Set showroom targets"
        subtitle={`Sale, Diamond, Antique / PJWS and Kitty · selling showrooms · ${prettyMonth(month)}`}
        primary={isAdmin && !editing ?
        <Button
          label="Edit"
          disabled={!loaded || busy}
          onClick={() => {setErrors({});setEditing(true);}} /> :

        null}
        secondary={
        <Button
          label="Achievement"
          variant="ghost"
          onClick={() => leaveTo(`/sales/achievement?month=${month}`)} />

        } />
      

            <Tools
                ariaLabel="Showroom target filters"
                search={q}
                onSearch={setQ}
                searchLabel="Search showroom"
                searchPlaceholder="Code or name"
                filters={[{
                    type: 'month',
                    key: 'month',
                    label: 'Month',
                    ariaLabel: `Month · ${prettyMonth(month)}`,
                    value: month,
                    max: currentMonthKey(),
                    disabled: busy,
                    onChange: (value) => { if (value && value !== month) requestLeave(() => onMonthChange(value)); },
                }]}
            />

            <div className="ax-inline-actions">
                <Button label="RSO targets" variant="ghost" onClick={() => leaveTo(`/targets/set/rso?month=${month}`)} />
                {isAdmin ? <Button label={`Copy ${prettyMonth(prev)}`} variant="ghost" disabled={!loaded || busy} onClick={onCopy} /> : null}
                {isAdmin ? <Button label={isLocked ? 'Unlock' : 'Lock month'} variant={isLocked ? 'ghost' : 'secondary'} disabled={!loaded || busy} onClick={onLock} /> : null}
                <Button label="Excel template" variant="ghost" onClick={downloadTemplate} />
                {editing ? <Button label="Import Excel" variant="ghost" disabled={busy} onClick={onImportClick} /> : null}
                {editing ? <Button label="Clear all" variant="ghost" disabled={busy} onClick={onClear} /> : null}
                <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" hidden onChange={onImportFile} />
            </div>

            {scheme ?
      <p className="ax-muted" role="status">
                    {isLocked ? 'Locked' : 'Draft'} · {prettyMonth(month)}
                    {dirty ? ' · Unsaved changes' : ''}
                </p> :
      null}

            {failure ? <Banner tone="danger" title="Could not complete that action" body={failure} /> : null}
            {hold ? <Banner tone="warning" title="Hold" body={hold} /> : null}
            {rowNotes.length > 0 ?
      <div className="tgx-rows-note">
                <Banner
          tone="warning"
          title={`${rowNotes.length} row${rowNotes.length === 1 ? '' : 's'} were not saved exactly as sent`}
          body={rowNotes.join(' · ')}
          onDismiss={() => setRowNotes([])} />
        
                </div> :
      null}
            {serverChanged ?
      <Banner
        tone="danger"
        title="Saved targets changed while you were editing"
        body="Your draft is kept; Save stays off until you load the latest targets."
        action={
        <Button
          label="Load latest"
          variant="secondary"
          disabled={busy}
          onClick={() => requestLeave(discard, {
            title: 'Load the latest showroom targets?',
            message: `Your unsaved changes for ${prettyMonth(month)} will be replaced by the saved targets.`,
            label: 'Discard and load latest'
          })} />

        } /> :

      null}
            {serverState && (branchesQ.backgroundError || storeQ.backgroundError) ?
      <Banner tone="warning" title="Refresh failed" body={`The targets shown are the last loaded copy${editing ? ', and your draft is kept' : ''}.`} /> :
      null}
            {isLocked ?
      <Banner
        tone="info"
        title="This month is locked"
        body={isAdmin ? 'You can still amend targets as an admin.' : 'Ask an admin to unlock to edit.'} /> :

      null}

            <Section
        id="tgx-store-targets"
        title="Showroom targets"
        sub={loaded ? `${filtered.length} selling showrooms · ${prettyMonth(month)}` : prettyMonth(month)}
        right={!editing && isAdmin ? <span
          ref={editRef}><Button label="Edit" variant="primary" size="sm" onClick={() => {setErrors({});setEditing(true);}} disabled={!loaded || busy} /></span> :
        null}
        footer={loaded ?
        <Pager
          page={page}
          pages={filtered.length ? totalPages : 0}
          records={filtered.length}
          recordLabel="Showrooms"
          onGo={setPage} /> :

        undefined}>
        
                {!loaded ?
        loadFailed ?
        <TargetLoadFailure title="Could not load showroom targets" message={loadMessage}>
                            <Button label="Try again" variant="secondary"
          onClick={() => {if (!branches) branchesQ.refetch();if (!store) storeQ.refetch();}} disabled={branchesQ.isFetching || storeQ.isFetching} />
                        </TargetLoadFailure> :

        <div className="tgx-state tgx-state--loading" role="status" aria-label="Loading showroom targets">
                            <SkeletonRows count={8} />
                        </div> :

        pageBranches.length === 0 ?
        <EmptyState
          title={dq ? `No showroom matches “${q}”.` : 'No selling showrooms'}
          body={dq ? 'Clear the search to restore the selling roster.' : 'No active selling showrooms are set up yet.'} /> :


        <div id="tgx-store-target-list" className="ax-list">
                        {pageBranches.map((b) => {
            const st = draft[b.id] || blankStoreBranch();
            const open = openKeys.has(b.id);
            const cc = catCount(b.id);
            const saleId = fieldId('st', b.id, 'sale');
            return (
              <div className={`ax-list-card tva-rso-card ${open ? 'is-open' : ''}`} key={b.id} data-open={open || undefined}>
                                    <DisclosureButton
                  className="ax-list-head tva-store-head"
                  onClick={() => toggle(b.id)}
                  expanded={open}
                  controls={open ? `tva-store-panel-${b.id}` : undefined}>
                  
                                        <div className="ax-list-main">
                                            <span className="ax-list-title">{branchName(b)}</span>
                                            <span className="ax-list-meta">{b.code}</span>
                                        </div>
                                        <div className="ax-list-aside">
                                            <span className="ax-list-figure">
                                                {st.sale !== '' && st.sale != null ?
                      `Sale ${saleCaption(st.sale)}` :
                      MISSING.target}
                                                {` · ${cc} cat target${cc === 1 ? '' : 's'}`}
                                            </span>
                                        </div>
                                        <span className="ax-list-caret">{open ? <IconChevD size={16} /> : <IconChevR size={16} />}</span>
                                    </DisclosureButton>
                                    <div
                    id={`tva-store-panel-${b.id}`}
                    className={`ax-expand ax-list-body tva-rso-body${open ? ' is-open' : ''}`}
                   >
                                                <div className="ax-expand-clip ax-list-body-clip">
                                                    <FieldGrid>
                                                        <TextField
                          id={saleId}
                          label="Sale (Total) — ₹"
                          type="number"
                          inputMode="decimal"
                          step="any"
                          value={st.sale}
                          disabled={ro}
                          placeholder={MISSING.target}
                          error={errors[saleId]}
                          help={!editing && (st.sale === '' || st.sale == null) ? MISSING.target : undefined}
                          onChange={(value) => {clearError(saleId);setSale(b.id, value);}} />
                        
                                                        {STORE_CAT_HEADS.map((h) =>
                        <div key={h.slug} className="ax-field" style={{ gridColumn: '1 / -1' }}>
                                                                <div className="ax-field-label" style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-2)' }}>
                                                                    <span>{h.label}</span>
                                                                    {!ro ?
                            <Button
                              label="Add tier"
                              size="sm"
                              variant="ghost"
                              onClick={() => addTier(b.id, h.slug, h.defMethod)} /> :

                            null}
                                                                </div>
                                                                {(st[h.slug] || []).length === 0 ?
                          <p className="ax-muted">{MISSING.target}</p> :
                          (st[h.slug] || []).map((t, idx) => {
                            const res = tierResolved(b.id, t);
                            const tierId = fieldId('st', b.id, h.slug, idx);
                            return (
                              <FieldGrid key={idx}>
                                                                            <SelectField
                                  label={`Tier ${idx + 1} method`}
                                  ariaLabel={`${b.code} ${h.label} tier ${idx + 1} target method`}
                                  value={t.method}
                                  disabled={ro}
                                  options={TIER_METHOD_OPTIONS}
                                  onChange={(value) => setTier(b.id, h.slug, idx, { method: value })} />
                                
                                                                            <TextField
                                  id={tierId}
                                  label={t.method === 'ratio_of_total_sale' ? 'Percent of sale' : 'Absolute ₹'}
                                  type="number"
                                  inputMode="decimal"
                                  step="any"
                                  value={t.param}
                                  disabled={ro}
                                  placeholder={t.method === 'ratio_of_total_sale' ? '%' : '₹'}
                                  error={errors[tierId]}
                                  help={t.method === 'ratio_of_total_sale' && res != null ? `= ${formatMoney(res, { compact: true })}` : undefined}
                                  onChange={(value) => {clearError(tierId);setTier(b.id, h.slug, idx, { param: value });}} />
                                
                                                                            {!ro && (st[h.slug] || []).length > 1 ?
                                <div className="ax-inline-actions" style={{ alignSelf: 'end' }}>
                                                                                    <Button
                                    label="Remove"
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => removeTier(b.id, h.slug, idx)} />
                                  
                                                                                </div> :
                                null}
                                                                        </FieldGrid>);

                          })}
                                                            </div>
                        )}
                                                    </FieldGrid>
                                                </div>
                                            </div>
                                </div>);

          })}
                        <p className="ax-muted" style={{ marginTop: 'var(--space-3)' }}>
                            Sale is ₹ only. Diamond / Antique-PJWS / Kitty can be ₹ or % of total sale, and can have multiple
                            entries. Incentive is set separately. Empty heads read “{MISSING.target}”.
                        </p>
                    </div>
        }
            </Section>

            {editing ?
      <div className="ax-inline-actions" style={{ justifyContent: 'flex-end' }}>
                    <span className="ax-muted" role="status">
                        {serverChanged ? 'Saved targets changed · load the latest before saving' :
          dirty ? 'Unsaved showroom target changes' : 'No changes yet'}
                    </span>
                    <Button label="Cancel" variant="ghost" disabled={busy} onClick={() => requestLeave(discard)} />
                    <Button label="Save showrooms" variant="primary" size="sm" onClick={onSave} disabled={busy || serverChanged || operation === 'save'} />
                </div> :
      null}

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
            <EntityHistoryPanel entityType="target_scheme" entityId={scheme?.id} recordLabel="this month’s target scheme" />
        </Surface>);

}