import { useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useNavigate, useSearchParams } from 'react-router-dom';

import { targetsApi, downloadBlob } from '../../api/targets.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { Surface, PageHeader, Section, Tools } from '../../anvatrix/Chrome.jsx';
import { Badge, Button } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, SkeletonRows } from '../../anvatrix/Data.jsx';
import { SelectField, TextField } from '../../anvatrix/Fields.jsx';
import { MISSING } from '../../anvatrix/format.js';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { ConfirmWithReasonDialog } from '../../components/ui/ConfirmWithReasonDialog.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { prettyMonth } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import {
  LEAVE_WHILE_SAVING, STORE_CAT_HEADS, TargetLoadFailure, blankStoreBranch, blankStoreTier, buildStoreRows,
  clearedStoreBranches, currentMonthKey, fieldId, previousMonthKey, reasonRefusal, reviewDialogMessage, reviewDialogTitle, reviewStoreTargets,
  savedRowNotes, seedStoreTargets, storeEntryChanged, storeFieldForServerError, storeFingerprint, storeHeadRupees, storeTierRupees, storeTotals,
  tradingState, useLeaveGuard, useReasonPrompt } from
'./targetEditorModel.js';
import {
  EditedBadge, MonthStatus, ReadValue, Reference, plainNumber, SummaryStrip, TargetCard, referenceItems, referenceNote, rupees, rupeesBoth, rupeesShort, totalCaption,
  useAchievementReference } from
'./TargetCards.jsx';
import { EntityHistoryPanel } from '../org/EntityHistoryPanel.jsx';
import { ShowroomSaleScope } from './ShowroomSaleScope.jsx';


const ADMIN_ROLES = ['super_admin', 'admin'];
const TIER_METHOD_OPTIONS = [
{ value: 'ratio_of_total_sale', label: '% of sale' },
{ value: 'absolute', label: '₹ absolute' }];

/* A reference month in which the showroom was not open reads so, not "No data". */
const NOT_OPEN = { text: 'Not open' };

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

  /* Bring a field into view: its page (clearing a search that hides its
     card), then focus. Every card is always open. */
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


  const startEditing = () => {setErrors({});setEditing(true);};
  const reference = useAchievementReference(month);
  const refNote = referenceNote(reference);
  const totals = useMemo(() => storeTotals(roster, draft), [roster, draft]);
  const totalStat = (key, label) => ({
    key, label,
    value: rupeesShort(totals[key].sum),
    missing: totals[key].sum == null ? MISSING.target : undefined,
    caption: totalCaption(totals[key])
  });
  /* A showroom that had not opened by the end of the month says so; the
     roster itself only ever lists selling showrooms (warehouses never). */
  const tradingBadge = (branchId) => {
    const known = reference.stores.prev.get(Number(branchId)) || reference.stores.year.get(Number(branchId));
    const state = tradingState(known ? known.activeSince : undefined, month);
    if (state === 'registered') return <Badge label="Not yet trading" tone="warning" />;
    if (state === 'not_open') return <Badge label={`Not trading in ${prettyMonth(month)}`} tone="warning" />;
    return null;
  };
  const refFor = (branchId, slug) => referenceItems(reference, (side) => {
    const row = reference.stores[side].get(Number(branchId));
    if (!row) return null;
    if (row.state === 'not_open' || row.state === 'registered') return NOT_OPEN;
    return row[slug];
  });
  const tierValueText = (tier) => tier.method === 'ratio_of_total_sale' ? `${plainNumber(tier.param)}% of sale` : rupees(tier.param);

  const headTable = (b, st, h) => {
    const tiers = st[h.slug] || [];
    const filled = tiers.map((tier, index) => ({ tier, index })).filter(({ tier }) => tier.param !== '' && tier.param != null);
    const rows = editing ? tiers.map((tier, index) => ({ tier, index })) : filled;
    if (!rows.length) return <p className="tgs-empty">{MISSING.target}</p>;
    return (
      <table className="tgs-tiers">
        <caption className="ax-sr">{`${b.code} ${h.label} tiers`}</caption>
        <thead>
          <tr>
            <th scope="col" className="tgs-tiers__n">Tier</th>
            <th scope="col">Method</th>
            <th scope="col">Value</th>
            <th scope="col">Target ₹</th>
            {editing ? <th scope="col" className="tgs-tiers__act"><span className="ax-sr">Remove</span></th> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ tier, index }) => {
            const tierId = fieldId('st', b.id, h.slug, index);
            const ratio = tier.method === 'ratio_of_total_sale';
            const resolved = storeTierRupees(st, tier);
            const blank = tier.param === '' || tier.param == null;
            return (
              <tr key={index}>
                <td className="tgs-tiers__n">{`Tier ${index + 1}`}</td>
                <td data-label="Method">
                  {editing ?
                  <SelectField
                    ariaLabel={`${b.code} ${h.label} tier ${index + 1} target method`}
                    value={tier.method}
                    disabled={ro}
                    options={TIER_METHOD_OPTIONS}
                    onChange={(value) => setTier(b.id, h.slug, index, { method: value })} /> :
                  ratio ? '% of sale' : '₹ absolute'}
                </td>
                <td data-label="Value">
                  {editing ?
                  <TextField
                    id={tierId}
                    aria-label={`${b.code} ${h.label} tier ${index + 1} ${ratio ? 'percent of sale' : '₹ amount'}`}
                    type="number"
                    inputMode="decimal"
                    step="any"
                    value={tier.param}
                    disabled={ro}
                    placeholder={ratio ? '%' : '₹'}
                    error={errors[tierId]}
                    onChange={(value) => {clearError(tierId);setTier(b.id, h.slug, index, { param: value });}} /> :
                  tierValueText(tier)}
                </td>
                <td data-label="Target ₹" className="tgs-tiers__fig">
                  {blank ? '—' : resolved == null ? 'Needs a sale target' : rupeesShort(resolved)}
                </td>
                {editing ?
                <td className="tgs-tiers__act">
                    {!ro && tiers.length > 1 ?
                  <Button label="Remove" aria-label={`Remove ${b.code} ${h.label} tier ${index + 1}`} variant="ghost" size="sm"
                  onClick={() => removeTier(b.id, h.slug, index)} /> :
                  null}
                  </td> :
                null}
              </tr>);

          })}
        </tbody>
      </table>);

  };

  return (
    <Surface className={`tgx tgs set-showroom-targets${editing ? '' : ' tgs-readonly'}`}>
      <PageHeader
        title="Set showroom targets"
        subtitle={`Sale, Diamond, Antique / PJWS and Kitty for each selling showroom · ${prettyMonth(month)}. Warehouses never get a sales target.`}
        primary={isAdmin && !editing ?
        <span ref={editRef}><Button label="Edit" disabled={!loaded || busy} onClick={startEditing} /></span> :
        null}
        secondary={
        <>
            <Button label="RSO targets" variant="ghost" onClick={() => leaveTo(`/targets/set/rso?month=${month}`)} />
            <Button label="Achievement" variant="ghost" onClick={() => leaveTo(`/sales/achievement?month=${month}`)} />
          </>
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
          onChange: (value) => {if (value && value !== month) requestLeave(() => onMonthChange(value));}
        }]} />

      <div className="tgs-top">
        <MonthStatus scheme={scheme} isLocked={isLocked}>
          {dirty ? <span role="status"><Badge label="Unsaved changes" tone="warning" /></span> : null}
        </MonthStatus>
        <div className="tgs-actions" data-phone-row="">
          {isAdmin ? <Button label={`Copy ${prettyMonth(prev)}`} variant="ghost" size="sm" disabled={!loaded || busy} onClick={onCopy} /> : null}
          {isAdmin ? <Button label={isLocked ? 'Unlock' : 'Lock month'} variant="secondary" size="sm" disabled={!loaded || busy} onClick={onLock} /> : null}
          <Button label="Excel template" variant="ghost" size="sm" onClick={downloadTemplate} />
          {editing ? <Button label="Import Excel" variant="ghost" size="sm" disabled={busy} onClick={onImportClick} /> : null}
          {editing ? <Button label="Clear all" variant="ghost" size="sm" disabled={busy} onClick={onClear} /> : null}
          <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" hidden onChange={onImportFile} />
        </div>
      </div>

      {loaded ?
      <SummaryStrip
        label={`Showroom target totals · ${prettyMonth(month)}`}
        items={[
        { key: 'count', label: 'Selling showrooms', value: String(roster.length) },
        totalStat('sale', 'Sale target'),
        totalStat('diamond', 'Diamond'),
        totalStat('antique', 'Antique / PJWS'),
        totalStat('kitty', 'Kitty')]
        } /> :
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

      <ShowroomSaleScope month={month} isAdmin={isAdmin} isLocked={isLocked} />

      <Section
        id="tgx-store-targets"
        title="Showroom targets"
        sub={loaded ? `${filtered.length} selling showroom${filtered.length === 1 ? '' : 's'} · ${prettyMonth(month)}` : prettyMonth(month)}
        footer={loaded && totalPages > 1 ?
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
        <>
              {refNote ? <p className="tgs-note" role="status">{refNote}</p> : null}
              <div id="tgx-store-target-list" className="tgs-grid tgs-grid--wide">
                {pageBranches.map((b) => {
              const st = draft[b.id] || blankStoreBranch();
              const saleId = fieldId('st', b.id, 'sale');
              const sale = storeHeadRupees(st, 'sale');
              const edited = editing && storeEntryChanged(draft, baseline, b.id);
              return (
                <TargetCard
                  key={b.id}
                  id={`tgs-store-${b.id}`}
                  className={edited ? 'is-edited' : ''}
                  title={`${b.code} · ${b.name || b.code}`}
                  headlineLabel="Sale target"
                  headline={rupeesShort(sale)}
                  headlineMissing={sale == null}
                  badges={edited || tradingBadge(b.id) ? <>{tradingBadge(b.id)}<EditedBadge edited={edited} /></> : null}>
                  <div className="tgs-block">
                    <div className="tgs-field-ref">
                      {editing ?
                      <TextField
                        id={saleId}
                        label="Sale target (₹)"
                        type="number"
                        inputMode="decimal"
                        step="any"
                        value={st.sale}
                        disabled={ro}
                        placeholder={MISSING.target}
                        error={errors[saleId]}
                        help={sale != null ? rupeesBoth(sale) : undefined}
                        onChange={(value) => {clearError(saleId);setSale(b.id, value);}} /> :
                      <ReadValue label="Sale target" missing={sale == null}>{rupeesBoth(sale)}</ReadValue>}
                      <Reference items={refFor(b.id, 'sale')} />
                    </div>
                  </div>
                  {STORE_CAT_HEADS.map((h) =>
                  <div className="tgs-block" key={h.slug}>
                      <div className="tgs-block__head">
                        <h4 className="tgs-block__title">{h.label}</h4>
                        <Reference items={refFor(b.id, h.slug)} />
                      </div>
                      {headTable(b, st, h)}
                      {!ro ?
                    <div>
                          <Button label="Add tier" aria-label={`Add ${b.code} ${h.label} tier`} size="sm" variant="ghost" onClick={() => addTier(b.id, h.slug, h.defMethod)} />
                        </div> :
                    null}
                    </div>
                  )}
                </TargetCard>);

            })}
              </div>
              <p className="tgs-note">
                Sale is ₹ only. Diamond, Antique / PJWS and Kitty can be ₹ or a % of the sale target, with several tiers; tier 1 is the headline.
                The “actual” figures beside each target are the showroom’s achievement in {reference.prevLabel} and {reference.yearLabel}, for reference.
              </p>
            </>
        }
      </Section>

      {editing ?
      <div className="tgx-savebar">
          <span className="tgx-savebar__state" role="status">
            {serverChanged ? 'Saved targets changed · load the latest before saving' :
          dirty ? 'Unsaved showroom target changes' : 'No changes yet'}
          </span>
          <Button label="Cancel" variant="ghost" size="sm" disabled={busy} onClick={() => requestLeave(discard)} />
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
