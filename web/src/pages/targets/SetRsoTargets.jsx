import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../../anvatrix/Button.jsx';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import toast from 'react-hot-toast';

import { targetsApi, downloadBlob } from '../../api/targets.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { Surface, PageHeader, Section, Tools } from '../../anvatrix/Chrome.jsx';
import { DisclosureButton } from '../../components/shared/index.js';
import { EmptyState, Pager, RecordList } from '../../anvatrix/Data.jsx';
import { FieldGrid, TextField } from '../../anvatrix/Fields.jsx';
import { MISSING } from '../../anvatrix/format.js';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { ConfirmWithReasonDialog } from '../../components/ui/ConfirmWithReasonDialog.jsx';
import { IconChevR, IconChevD } from '../../components/ui/Icons.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { compactRs, prettyMonth } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import {
  LEAVE_WHILE_SAVING, RSO_MULT_HEADS, TargetLoadFailure, TargetLoadingState, buildRsoPayload, currentMonthKey, fieldId, previousMonthKey,
  reasonRefusal, reviewDialogMessage, reviewDialogTitle, reviewRsoRows, rsoDraftKey, rsoFieldForServerError, rsoRowFingerprint,
  savedRowNotes, seedRsoRow, useLeaveGuard, useReasonPrompt } from
'./targetEditorModel.js';
import { EntityHistoryPanel } from '../org/EntityHistoryPanel.jsx';


const ADMIN_ROLES = ['super_admin', 'admin'];
const pageCountOf = (result) => result?.total > 0 ? Number(result.pages) || Math.ceil(result.total / PAGINATION_PAGE_SIZE) : 0;
const listOf = (data) => data && Array.isArray(data.rows) ? data : null;
const empOf = (item) => String(item.rso_key || '').replace(/^E:/, '');

export default function SetRsoTargets() {
  const [params, setParams] = useSearchParams();
  const month = params.get('month') || currentMonthKey();
  /* The draft map is month-scoped: a (confirmed) month change mounts a fresh editor. */
  return <RsoTargetsEditor key={month} month={month}
  onMonthChange={(value) => setParams({ month: value || currentMonthKey() })} />;
}

function RsoTargetsEditor({ month, onMonthChange }) {
  const { user } = useAuth();
  const isAdmin = ADMIN_ROLES.includes(user?.role); // only super_admin/admin may edit targets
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
  const dirtyRows = Object.values(drafts).
  filter((entry) => rsoRowFingerprint(entry.row) !== rsoRowFingerprint(entry.baseline)).
  map((entry) => entry.row);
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

  useEffect(() => {const timer = setTimeout(() => setDq(q.trim()), 300);return () => clearTimeout(timer);}, [q]);
  useEffect(() => {setPage(1);}, [dq]);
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

  const rsoCount = (count) => `${count} RSO${count === 1 ? '' : 's'}`;
  const discard = () => {setEditing(false);setDrafts({});setErrors({});setFailure('');};
  /* Nothing unsaved: navigation always goes ahead — an import keeps running
     on the server — and other actions wait for the running operation.
     Unsaved changes: ask first — or, while they are still saving, hold the
     link and say why. */
  const requestLeave = (action, copy = {}) => {
    if (!dirty) {if (copy.navigation || !pending.current) action?.();return;}
    if (pending.current) {if (copy.navigation) setHold(LEAVE_WHILE_SAVING);return;}
    setConfirm({
      title: copy.title || 'Discard unsaved RSO target changes?',
      message: copy.message || `Your changes to ${rsoCount(dirtyRows.length)} for ${prettyMonth(month)} have not been saved.`,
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
  /* Post-mutation refresh: every page-variant of this month's grid, the
     alert lists and the achievement dashboard that reads these targets. */
  const refreshRso = () => Promise.all([
  queryClient.invalidateQueries({ queryKey: ['targets', 'rso'] }),
  queryClient.invalidateQueries({ queryKey: ['targets', 'rso-missing'] }),
  queryClient.invalidateQueries({ queryKey: ['targets', 'rso-untargeted'] }),
  queryClient.invalidateQueries({ queryKey: ['targets', 'dashboard'] })]
  );

  const setCell = (row, patch) => {
    const key = rsoDraftKey(row);
    setDrafts((current) => {
      const entry = current[key] || { row, baseline: row };
      return { ...current, [key]: { ...entry, row: { ...entry.row, ...patch } } };
    });
  };
  const clearError = (id) => {
    if (!errors[id]) return;
    setErrors((current) => {const next = { ...current };delete next[id];return next;});
  };
  const toggle = (key) => setOpenKeys((current) => {const next = new Set(current);if (next.has(key)) next.delete(key);else next.add(key);return next;});

  /* Focus a field. An RSO on another server page is brought back by searching its emp code. */
  const focusOn = (id) => {
    if (!id) return;
    const row = [...rows, ...dirtyRows].find((item) => id.startsWith(`${fieldId('rso', rsoDraftKey(item))}-`));
    if (row) {
      const key = rsoDraftKey(row);
      if (!visibleKeys.has(key) && row.emp_code) {setQ(row.emp_code);setDq(row.emp_code);}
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
      setDrafts({});setErrors({});setEditing(false);
    } catch (error) {
      const message = getApiErrorMessage(error, 'Could not save RSO targets. Your changes have been kept.');
      const field = error?.response?.status === 400 ? rsoFieldForServerError(error.response.data, changed) : null;
      setFailure(message);
      if (field) {setErrors((current) => ({ ...current, [field]: message }));focusOn(field);}
    } finally {finish();}
  };
  const onSave = () => {
    if (!editing || pending.current || serverChanged || !dirtyRows.length) return;
    const review = reviewRsoRows(dirtyRows, draftBaselines);
    setErrors(review.errors);setFailure('');
    const first = Object.keys(review.errors)[0];
    if (first) {focusOn(first);return;}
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
      setDrafts({});setEditing(false);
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
      `Your unsaved changes to ${rsoCount(dirtyRows.length)} will be discarded before ${prettyMonth(prev)} targets are copied in.` :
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
      await refreshRso();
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
      reasonPrompt.open({ title: `Discard changes and ${verb} ${prettyMonth(month)}?`, message: `Your unsaved changes to ${rsoCount(dirtyRows.length)} will be discarded. ${effect}`,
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
      const result = await targetsApi.clearRso(month, reason);
      toast.success(`Cleared ${result.cleared} row(s)`);
      setRowNotes([]);
      await refreshRso();
      setDrafts({});setEditing(false);
    } catch (error) {
      const refused = reasonRefusal(error);
      if (refused) return refused;
      setFailure(getApiErrorMessage(error, 'Could not clear RSO targets.'));
    } finally {finish();}
    return true;
  };
  const onClear = () => {
    if (pending.current) return;
    reasonPrompt.open({ title: `Clear all RSO targets — ${prettyMonth(month)}`,
      message: `This permanently deletes every RSO salary & target for this month. This cannot be undone.${dirty ? ' Your unsaved changes will also be discarded.' : ''}`,
      label: 'Clear all', cancelLabel: 'Cancel', tone: 'danger', run: doClear });
  };
  const downloadTemplate = async () => {
    try {downloadBlob(await targetsApi.rsoTemplate(month), 'rso-targets-template.xlsx');}
    catch (error) {toast.error(getApiErrorMessage(error));}
  };
  const onImportClick = () => requestLeave(() => fileRef.current?.click(), {
    title: 'Discard changes and import?',
    message: `Importing updates ${prettyMonth(month)} RSO targets from the file. Your unsaved changes to ${rsoCount(dirtyRows.length)} will be discarded first.`,
    label: 'Discard and import'
  });
  const onImportFile = async (event) => {
    const file = event.target.files?.[0];event.target.value = '';
    if (!file || !begin('import')) return;
    try {
      const result = await targetsApi.rsoImport(month, file);
      toast.success(`Imported ${result.imported} row(s)${result.kitty_periods ? ` · Kitty periods: ${result.kitty_periods}` : ''}`);
      setRowNotes(savedRowNotes(result));
      queryClient.invalidateQueries({ queryKey: ['targets', 'incentive'] }); // periods chip + config page
      await refreshRso();
      setDrafts({});setEditing(false);
    } catch (error) {setFailure(getApiErrorMessage(error, 'Could not import the RSO target file.'));} finally
    {finish();}
  };

  /* Alert-row actions: one request per RSO at a time. They keep the draft map. */
  const runRowOp = async (key, fallback, work) => {
    if (pending.current || rowPending.current.has(key)) return;
    rowPending.current.add(key);setRowOps(new Set(rowPending.current));setFailure('');
    try {await work();}
    catch (error) {setFailure(getApiErrorMessage(error, fallback));} finally
    {rowPending.current.delete(key);setRowOps(new Set(rowPending.current));}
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
    rowPending.current.add(key);setRowOps(new Set(rowPending.current));setFailure('');
    try {
      await targetsApi.setRsoActive(key, isActive, u.name, reason);
      toast.success(isActive ? `${u.name} restored` : `${u.name} marked inactive`);
      await refreshRso();
    } catch (error) {
      const refused = reasonRefusal(error);
      if (refused) return refused;
      setFailure(getApiErrorMessage(error, `Could not update ${u.name}.`));
    } finally {rowPending.current.delete(key);setRowOps(new Set(rowPending.current));}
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

  const alertFailure = (query, text) => query.error &&
  <div className="tgx-feedback" role="alert">
            <p>{text}</p>
            <Button label="Retry" variant="secondary" size="sm" onClick={() => query.refetch()} disabled={query.isFetching} />
        </div>;

  /* Salary and multiples sit in a labelled field grid: the label is visible,
     because this is a form, not a dense table. */
  const numberField = (row, field, label, placeholder) => {
    const id = fieldId('rso', rsoDraftKey(row), field);
    const empty = row[field] === '' || row[field] == null;
    return (
      <TextField
        key={field}
        id={id}
        label={label}
        type="number"
        inputMode="decimal"
        step="any"
        value={row[field]}
        disabled={ro}
        placeholder={placeholder || MISSING.target}
        error={errors[id]}
        help={!editing && empty ? MISSING.target : undefined}
        onChange={(value) => {clearError(id);setCell(row, { [field]: value });}} />);


  };

  /* Alert queues are operational lists → RecordList + Pager. */
  const missingItems = (missing?.rows || []).map((m, index) => ({
    id: `${validMissingPage}-${index}`,
    title: m.rsoname || '—',
    figure: compactRs(m.value),
    facts: [
    { k: 'RSO name (as in sales)', v: m.rsoname || '—' },
    { k: 'Sale this month', v: compactRs(m.value) }]

  }));
  const queueItem = (u) => ({
    id: u.rso_key,
    title: u.name || '—',
    meta: `${empOf(u) || '—'} · ${(u.branch_codes || []).join(', ') || 'No showroom'}`,
    figure: compactRs(u.value),
    facts: [
    { k: 'Emp code', v: empOf(u) || '—' },
    { k: 'Showroom', v: (u.branch_codes || []).join(', ') || '—' },
    { k: 'Sale', v: compactRs(u.value) },
    { k: 'Kitty', v: compactRs(u.kitty) }]

  });

  return (
    <Surface className="tgx" themeControl={false}>
            <PageHeader
        title="Set RSO targets"
        subtitle={`Tracked by emp code · selling showrooms · ${prettyMonth(month)}`} />
            <Tools
                ariaLabel="RSO target filters"
                search={q}
                onSearch={setQ}
                searchLabel="Search RSO"
                searchPlaceholder="Search name or emp code"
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
            <div className="tva-toolbar">
                <div className="tgx-toolbar-status">
                    {scheme && (
                      <span
                        className="ax-list-meta"
                        style={{ color: isLocked ? 'var(--success)' : 'var(--warning)' }}
                      >
                        {isLocked ? 'Locked' : 'Draft'} · {prettyMonth(month)}
                      </span>
                    )}
                    {isAdmin && kPeriods > 1 && <Button label="Kitty ÷ kPeriods" variant="ghost"
            size="sm"

            onClick={() => leaveTo(`/targets/incentive?month=${month}`)} />


            }
                    {isAdmin && !incentiveQ.data && incentiveQ.error &&
            <span
              className="ax-list-meta"
              style={{ color: 'var(--warning)' }}
              role="status"
              title="The RSO incentive configuration could not be loaded, so the Kitty period split is not shown."
            >
              Kitty periods unavailable
            </span>
            }
                    {dirty && (
                      <span className="ax-list-meta" style={{ color: 'var(--warning)' }} role="status">
                        Unsaved changes · {rsoCount(dirtyRows.length)}
                      </span>
                    )}
                </div>
                <span className="tva-toolbar__spacer" />
                <Button label="Dashboard" variant="ghost" size="sm" onClick={() => leaveTo(`/sales/achievement?month=${month}`)} />
                <Button label="Showroom targets" variant="ghost" size="sm" onClick={() => leaveTo(`/targets/set/showroom?month=${month}`)} />
                {isAdmin && <Button label="Copy prettyMonth(prev)" variant="secondary" size="sm" onClick={onCopy} disabled={!grid || busy || operation === 'copy'} />}
                {isAdmin && <Button label={isLocked ? 'Unlock' : 'Lock month'} variant={isLocked ? 'secondary' : 'primary'} size="sm" onClick={onLock} disabled={!grid || busy || operation === 'lock'} />}
            </div>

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
                    <p>Saved targets changed while you were editing. Your draft is kept; Save stays off until you load the latest targets.</p>
                    <Button label="Load latest" variant="secondary" size="sm"
          onClick={() => requestLeave(discard, { title: 'Load the latest RSO targets?', message: `Your unsaved changes to ${rsoCount(dirtyRows.length)} will be replaced by the saved targets.`, label: 'Discard and load latest' })} disabled={busy} />

          
                </div>
        }
            {grid && gridQ.backgroundError &&
        <p className="tgx-status-note" role="status">Refresh failed. The RSO targets shown are the last loaded copy{editing ? ', and your draft is kept' : ''}.</p>
        }

            {alertFailure(missingQ, 'Could not check RSOs in sales without an emp code.')}
            {missing?.total > 0 &&
        <div className="tva-card tva-alert">
                    <div className="tva-card__head">
                        <h2 className="tva-card__title tva-alert__title">
                            {missing.total} RSO{missing.total === 1 ? '' : 's'} in sales without an emp code
                        </h2>
                        <Button label={showMissing ? 'Hide' : 'Show'} variant="ghost" size="sm" onClick={() => setShowMissing((v) => !v)} />
                    </div>
                    {showMissing &&
          <div className="tgx-alert-body">
                            {missingItems.length ?
            <>
                                    <RecordList items={missingItems} empty="No untracked RSO names" />
                                    <Pager
                page={validMissingPage}
                pages={missingPageCount}
                records={missing.total}
                onGo={setMissingPage} />
              
                                </> :

            <EmptyState title="No untracked RSO names" body="Every RSO name in sales carries an emp code this month." />
            }
                            <p className="tva-card__hint">
                                Fix these at the source — the RSO name in sales/POS must carry the emp code (e.g. VIPIN-310) to be tracked.
                            </p>
                        </div>
          }
                </div>
        }

            {alertFailure(untargetedQ, 'Could not check RSOs with sales or Kitty this month but no target.')}
            {alertFailure(inactiveQ, 'Could not load the inactive RSO list.')}
            {(untargeted?.total > 0 || inactive?.total > 0) &&
        <div className="tva-card tva-alert tva-alert--info">
                    <div className="tva-card__head">
                        <h2 className="tva-card__title tva-alert__title">
                            {untargeted?.total > 0 ?
              `${untargeted.total} RSO${untargeted.total === 1 ? '' : 's'} with sales/kitty this month but no target set` :
              `${inactive.total} RSO${inactive.total === 1 ? '' : 's'} dismissed (no target)`}
                        </h2>
                        <Button label={showUntargeted ? 'Hide' : 'Show'} variant="ghost" size="sm" onClick={() => setShowUntargeted((v) => !v)} />
                    </div>
                    {showUntargeted &&
          <div className="tgx-alert-body">
                            {untargeted?.total > 0 &&
            <>
                                    <RecordList
                items={(untargeted.rows || []).map((u) => ({
                  ...queueItem(u),
                  actions: isAdmin ?
                  <>
                                                    <Button label="Add" variant="ghost" size="sm"
                    onClick={() => addToTargets(u)} disabled={busy || rowOps.has(u.rso_key)} />
                                                    <Button label="Mark inactive" variant="ghost" size="sm" className="tgx-btn-danger"
                    onClick={() => onMarkInactive(u)} disabled={busy || rowOps.has(u.rso_key)} />
                                                </> :
                  undefined
                }))}
                empty="No untargeted RSOs" />
              
                                    <Pager
                page={validUntargetedPage}
                pages={untargetedPageCount}
                records={untargeted.total}
                onGo={setUntargetedPage} />
              
                                </>
            }
                            <p className="tva-card__hint">
                                Set their targets (via Excel or by creating the user) — they match by emp code.
                                {isAdmin && ' To stop tracking an RSO, use “Mark inactive” — they disappear from this list.'}
                            </p>
                            {inactive?.total > 0 &&
            <div className="tgx-alert-body">
                                    <Button label={`${showInactive ? 'Hide' : 'Show'} ${inactive.total} inactive`} variant="ghost" size="sm" onClick={() => setShowInactive((v) => !v)} />

              
                                    {showInactive &&
              <>
                                            <RecordList
                  items={(inactive.rows || []).map((u) => ({
                    ...queueItem(u),
                    actions: isAdmin ? <Button label="Restore" variant="ghost"
                    size="sm"
                    onClick={() => onRestore(u)} disabled={busy || rowOps.has(u.rso_key)} /> :
                    undefined
                  }))}
                  empty="No inactive RSOs" />
                
                                            <Pager
                  page={validInactivePage}
                  pages={inactivePageCount}
                  records={inactive.total}
                  onGo={setInactivePage} />
                
                                        </>
              }
                                </div>
            }
                        </div>
          }
                </div>
        }

            {isLocked &&
        <div className="tva-note">
                    This month is <strong>locked</strong>. {isAdmin ? 'You can still amend targets as an admin.' : 'Ask an admin to unlock to edit.'}
                </div>
        }

            <Section
          id="tgx-rso-targets"
          title="RSO targets"
          sub={grid ? `${total} RSOs · ${prettyMonth(month)}` : prettyMonth(month)}
          right={
          <div className="tgx-tools">
                        {!editing && isAdmin && <span ref={editRef}><Button label="Edit" variant="primary" size="sm" onClick={() => {setErrors({});setEditing(true);}} disabled={!grid || busy} /></span>}
                        <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" hidden onChange={onImportFile} />
                        <div className="tgx-more">
                            <Button label="More actions" variant="secondary" size="sm" className="tgx-more__toggle"

              onClick={() => setMoreOpen((open) => !open)} />

              
                            <div id="tgx-rso-more-actions" className={`tgx-more__group${moreOpen ? '' : ' is-collapsed'}`}>
                                <Button label="Excel template" variant="ghost" size="sm" onClick={downloadTemplate} />
                                {editing && <Button label="Import Excel" variant="ghost" size="sm" onClick={onImportClick} disabled={busy || operation === 'import'} />}
                                {editing && <Button label="Clear all" variant="ghost" size="sm" className="tgx-btn-danger" onClick={onClear} disabled={busy || operation === 'clear'} />}
                            </div>
                        </div>
                    </div>
          }
          footer={grid ?
          <Pager
            page={grid.page || page}
            pages={totalPages}
            records={total}
            onGo={setPage} /> :




          undefined}>
          
                {!grid ?
          gridFailed ?
          <TargetLoadFailure title="Could not load RSO targets" message={gridMessage}>
                            <Button label="Try again" variant="secondary" onClick={() => gridQ.refetch()} disabled={gridQ.isFetching} />
                        </TargetLoadFailure> :
          <TargetLoadingState label="Loading RSO targets" rows={8} /> :
          rows.length === 0 ?
          dq ?
          <div className="tva-empty">No RSO matches “{dq}”.</div> :

          <div className="tva-empty">
                            No RSOs yet. Either <Link to="/org/users">add users (role User)</Link> with an emp code &amp; branch,
                            or download the Excel template, fill emp codes + targets (branch can stay blank) and import — they’ll
                            auto-map by emp code when you add the user later.
                        </div> :


          <>
                        <div className="tva-rso-list">
                            {rows.map((r) => {
                const key = rsoDraftKey(r);
                const open = openKeys.has(key);
                const sal = Number(r.salary || 0);
                const setCount = RSO_MULT_HEADS.filter((h) => r[h.slug] !== '' && r[h.slug] != null).length + (
                r.collection !== '' && r.collection != null ? 1 : 0);
                return (
                  <div className={`tva-rso-card ${open ? 'is-open' : ''}`} key={key}>
                                        <DisclosureButton className="tva-rso-head" onClick={() => toggle(key)} expanded={open}
                    controls={open ? `tva-rso-panel-${String(key).replace(/[^a-zA-Z0-9_-]/g, '-')}` : undefined}>
                                            <span className="tva-rso-emp ax-list-meta">{r.emp_code}</span>
                                            <span className="tva-rso-name">
                                                <span className="tva-rso-name__text">{r.rso_name || '—'}</span>
                                                {!r.user_exists && <span className="ax-list-meta tva-rso-name__flag" style={{ color: 'var(--warning)' }}>user not added</span>}
                                            </span>
                                            <span className="tva-rso-branch">{r.branch_code || '—'}</span>
                                            <span className="tva-rso-sum">{setCount ? `${setCount} target${setCount > 1 ? 's' : ''}${sal ? ` · ₹${compactRs(sal).slice(1)} sal` : ''}` : 'no targets yet'}</span>
                                            <span className="tva-rso-chev">{open ? <IconChevD size={16} /> : <IconChevR size={16} />}</span>
                                        </DisclosureButton>
                                        <div id={`tva-rso-panel-${String(key).replace(/[^a-zA-Z0-9_-]/g, '-')}`} className={`ax-expand tva-rso-body${open ? ' is-open' : ''}`}>
                                                    <div className="ax-expand-clip">
                                                    <FieldGrid>
                                                        {numberField(r, 'salary', 'Salary (₹)')}
                                                        {RSO_MULT_HEADS.map((h) => numberField(r, h.slug, `${h.label} ×`, '× of salary'))}
                                                        {numberField(r, 'collection', 'Collection (₹)', '₹ value')}
                                                    </FieldGrid>
                                                    <div className="tva-chips">
                                                        {RSO_MULT_HEADS.filter((h) => r[h.slug] !== '' && r[h.slug] != null).map((h) =>
                          <span className="ax-list-meta" key={h.slug}>{h.label}: <strong>{compactRs(sal * Number(r[h.slug]))}</strong></span>
                          )}
                                                        {r.collection !== '' && r.collection != null &&
                          <span className="ax-list-meta">Collection: <strong>{compactRs(Number(r.collection))}</strong></span>
                          }
                                                        {setCount === 0 && <span className="tva-resolved">Salary × multiple = target. Collection is a ₹ value.</span>}
                                                    </div>
                                                </div>
                                        </div>
                                    </div>);

              })}
                        </div>

                        {editing && offPageDirty > 0 &&
            <p className="tgx-status-note" role="status">
                                {rsoCount(offPageDirty)} changed on other pages or searches will be saved too.
                            </p>
            }
                        <p className="tva-card__hint">
                            Tap a row to set its targets. Branch comes from the user record; calculations run on the emp code.
                            Edits are kept when you move between pages or search, until you save or cancel.
                        </p>
                    </>
          }
            </Section>

            {editing &&
        <div className="tgx-savebar">
                    <span className="tgx-savebar__state" role="status">
                        {/* Not the toolbar chip's wording: two elements with the same
              text would be ambiguous to a screen reader and to tests. */}
                        {serverChanged ? 'Saved targets changed · load the latest before saving' :
            dirtyRows.length ? `${rsoCount(dirtyRows.length)} with unsaved changes` : 'No changes yet'}
                    </span>
                    <Button label="Cancel" variant="secondary" size="sm" onClick={() => requestLeave(discard)} disabled={busy} />
                    <Button label={`Save changes (${rsoCount(dirtyRows.length)})`} variant="primary" size="sm" onClick={onSave} disabled={busy || serverChanged || dirtyRows.length === 0 || operation === 'save'} />

          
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
        
            {/* busy also while an alert hide/restore request runs, so its dialog shows progress. */}
            <ConfirmWithReasonDialog {...reasonPrompt.dialogProps} busy={busy || rowOps.size > 0} />
            {/* OB-28 (owner decision, thirteenth batch, ref CLEANUP-R3-G3-FU3): who
          changed this month's figures and when, from audit.entity_change_events.
          Same admin scope as this screen (TARGET_SET_ROLES); the panel checks that
          again itself and shows nothing while the month has no saved record. */}
            <EntityHistoryPanel entityType="target_scheme" entityId={scheme?.id} recordLabel="this month’s target scheme" />
        </Surface>);

}