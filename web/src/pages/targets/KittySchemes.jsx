import { PageHeader, Surface } from "../../anvatrix/Chrome.jsx";import { TextField } from "../../anvatrix/Fields.jsx";import { useEffect, useMemo, useRef, useState } from 'react';
import { Badge, Button } from '../../anvatrix/Button.jsx';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { kittyApi } from '../../api/kitty.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { EmptyState } from '../../anvatrix/Data.jsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { prettyMonth } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import {
  LEAVE_WHILE_SAVING, TargetLoadFailure, TargetLoadingState, buildKittyPayload, currentMonthKey, fieldId, istDateTime,
  isBlankValue, isStaleSave, kittyFieldForServerError, kittyFingerprint, monthSpan, reviewDialogMessage, reviewDialogTitle,
  reviewKittyCutoffs, savedRowNotes, seedKittyCutoffs, useLeaveGuard, validateBackfillRange } from
'./targetEditorModel.js';
import { SummaryStrip } from './TargetCards.jsx';
import { TargetMonthFilter } from './TargetMonthFilter.jsx';
import { EntityHistoryPanel } from '../org/EntityHistoryPanel.jsx';
import { kittyCutoffEntityId } from '../org/entityHistoryModel.js';


const NOT_AVAILABLE = 'Not available';
const fmtNum = (v) => v == null || v === '' || !Number.isFinite(Number(v)) ? NOT_AVAILABLE : Number(v).toLocaleString('en-IN');
/* Every sync time is the showroom's time: Asia/Kolkata, labelled IST. */
const fmtTs = (v) => istDateTime(v) || '—';
const sameCutoffHint = (same) => {
  if (same == null || same === '') return NOT_AVAILABLE;
  const n = Number(same);
  return Number.isFinite(n) ? `${fmtNum(n)} (same)` : NOT_AVAILABLE;
};
const SYNC_STATUS_LABEL = { success: 'Success', failed: 'Failed', error: 'Failed', running: 'Running', partial: 'Partial' };
const statusLabel = (status) => SYNC_STATUS_LABEL[String(status || '').toLowerCase()] || (
status ? `${String(status).charAt(0).toUpperCase()}${String(status).slice(1)}` : 'Unknown');
/* Only the first 20 runs are rendered: a bounded top-N, not a paged list. */
const HISTORY_LIMIT = 20;

export default function KittySchemes() {
  const [params, setParams] = useSearchParams();
  const month = params.get('month') || currentMonthKey();
  return <KittyEditor key={month} month={month} onMonthChange={(value) => setParams({ month: value || currentMonthKey() })} />;
}

function KittyEditor({ month, onMonthChange }) {
  const navigate = useNavigate();

  /* Cut-offs (per month) seed the editable draft; sync status loads on its
     own so a failure in one never hides the other. */
  const configKey = useMemo(() => ['kitty', 'config', { month }], [month]);
  const statusKey = useMemo(() => ['kitty', 'status'], []);
  const cfgQ = useApiQuery(configKey, () => kittyApi.config(month));
  const statusQ = useApiQuery(statusKey, () => kittyApi.status(), { staleTime: 10 * 60 * 1000, retry: 0 });
  const cfg = cfgQ.data;
  const status = statusQ.data;
  const serverDraft = useMemo(() => cfg ? seedKittyCutoffs(cfg) : null, [cfg]);

  const [draft, setDraft] = useState(serverDraft);
  const [baseline, setBaseline] = useState(serverDraft);
  /* The response the draft was seeded from: its fingerprint goes back with
     the save (missing → 422, stale → 409, and nothing is replaced). */
  const [loadedFrom, setLoadedFrom] = useState(cfg);
  const [stale, setStale] = useState(false);
  const [editing, setEditing] = useState(false);
  const [operation, setOperation] = useState('');
  const [failure, setFailure] = useState('');
  const [hold, setHold] = useState('');
  const [errors, setErrors] = useState({});
  const [confirm, setConfirm] = useState(null);
  /* The backfill range starts on this month, so the month inputs never show
     an empty browser placeholder; the range is still validated on Run. */
  const [bfFrom, setBfFrom] = useState(currentMonthKey);
  const [bfTo, setBfTo] = useState(currentMonthKey);
  const [bfErrors, setBfErrors] = useState({});
  const [backfillNote, setBackfillNote] = useState('');
  const [rowNotes, setRowNotes] = useState([]);
  const pending = useRef(false);
  const editRef = useRef(null);
  const failureRef = useRef(null);
  const focusField = useRef(null);

  /* Seed only while read-only: a save/sync refetch never overwrites a draft. */
  useEffect(() => {
    if (serverDraft && !editing) {setDraft(serverDraft);setBaseline(serverDraft);setLoadedFrom(cfg);setStale(false);}
  }, [serverDraft, editing, cfg]);

  const busy = Boolean(operation);
  const ro = !editing || busy;
  const loaded = Boolean(serverDraft && draft);
  const schemes = cfg?.schemes || [];
  const dirty = Boolean(editing && draft && baseline && kittyFingerprint(draft) !== kittyFingerprint(baseline));
  /* A newer saved copy: other values, another fingerprint, or a save the API refused as stale (409). */
  const serverChanged = Boolean(editing && !busy && baseline && serverDraft && (stale ||
  kittyFingerprint(serverDraft) !== kittyFingerprint(baseline) ||
  (cfg?.fingerprint ?? null) !== (loadedFrom?.fingerprint ?? null)));
  const loadFailed = !cfg && Boolean(cfgQ.error);
  const loadMessage = loadFailed ? getApiErrorMessage(queryClient.getQueryState(configKey)?.error, 'The Kitty cut-offs could not be loaded.') : '';
  const statusFailed = !status && Boolean(statusQ.error);
  const statusMessage = statusFailed ? getApiErrorMessage(queryClient.getQueryState(statusKey)?.error, 'The sync history could not be loaded.') : '';
  const lastSync = status?.syncLog?.find((r) => r.month_key === month && r.status === 'success');
  const runs = status?.syncLog?.length || 0;
  const historyRows = useMemo(() => (status?.syncLog || []).slice(0, HISTORY_LIMIT), [status]);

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
    if (serverDraft) {setDraft(serverDraft);setBaseline(serverDraft);setLoadedFrom(cfg);}
  };
  /* Nothing unsaved: navigation always goes ahead — a sync or backfill keeps
     running on the server — and other actions wait for the running
     operation. Unsaved changes: ask first — or, while they are still
     saving, hold the link and say why. */
  const requestLeave = (action, copy = {}) => {
    if (!dirty) {if (copy.navigation || !pending.current) action?.();return;}
    if (pending.current) {if (copy.navigation) setHold(LEAVE_WHILE_SAVING);return;}
    setConfirm({
      title: copy.title || 'Discard unsaved cut-off changes?',
      message: copy.message || `Your Kitty cut-off changes for ${prettyMonth(month)} have not been saved.`,
      label: copy.label || 'Discard changes', cancelLabel: 'Keep editing', tone: 'danger',
      action: () => {discard();action?.();}
    });
  };
  const leaveTo = (to) => requestLeave(() => navigate(to), { navigation: true });
  useLeaveGuard({ active: dirty, onNavigate: leaveTo });
  const begin = (name) => {
    if (pending.current) return false;
    pending.current = true;setOperation(name);setFailure('');return true;
  };
  const finish = () => {pending.current = false;setOperation('');setHold('');};
  /* Re-pull config + status after a save or sync. */
  const refresh = () => Promise.all([
  queryClient.invalidateQueries({ queryKey: configKey, exact: true }),
  queryClient.invalidateQueries({ queryKey: statusKey, exact: true })]
  );
  const clearError = (id) => {
    if (!errors[id]) return;
    setErrors((current) => {const next = { ...current };delete next[id];return next;});
  };

  const persist = async () => {
    if (!editing || !draft || !begin('save')) return;
    const payload = buildKittyPayload(draft, loadedFrom?.fingerprint);
    try {
      await queryClient.cancelQueries({ queryKey: configKey, exact: true });
      const reply = await kittyApi.saveConfig(month, payload.same, payload.perScheme, payload.expected_fingerprint);
      toast.success('Cutoffs saved — next sync will use them.');
      /* The API clamps an unusual cut-off and reports what it stored; that
         list stays on screen rather than vanishing with the toast. */
      setRowNotes(savedRowNotes(reply));
      await refresh();
      setErrors({});setEditing(false);
    } catch (error) {
      if (isStaleSave(error)) {
        /* Nothing was replaced: keep the draft, turn Save off behind the
           changed-copy banner and fetch the latest cut-offs for Load latest. */
        setStale(true);
        queryClient.invalidateQueries({ queryKey: configKey, exact: true });
        return;
      }
      const message = getApiErrorMessage(error, 'Could not save cutoffs. Your draft has been kept.');
      const field = error?.response?.status === 400 ? kittyFieldForServerError(error.response.data, payload.perScheme) : null;
      setFailure(message);
      if (field) {setErrors((current) => ({ ...current, [field]: message }));focusField.current = field;}
    } finally {finish();}
  };
  const onSave = () => {
    if (!editing || !draft || pending.current || serverChanged) return;
    /* Owner decision (14-Sep-2026): a blank, zero, negative or fractional
       cut-off WARNS and names the value that will actually be saved — it
       never blocks the save. Only text that is not a number at all is an
       error, because the API refuses that with a 400. */
    const review = reviewKittyCutoffs(draft);
    setErrors(review.errors);setFailure('');
    const first = Object.keys(review.errors)[0];
    if (first) {focusField.current = first;return;}
    if (review.warnings.length) {
      setConfirm({ title: reviewDialogTitle(review.warnings), message: reviewDialogMessage(review.warnings),
        label: 'Save anyway', cancelLabel: 'Go back', tone: 'primary', action: persist,
        onCancel: () => {focusField.current = review.warnings[0].id;} });
      return;
    }
    persist();
  };

  const SYNCS = {
    current: { label: 'Sync current month', run: () => kittyApi.syncCurrent() },
    month: { label: `Sync ${prettyMonth(month)}`, run: () => kittyApi.syncMonth(month) }
  };
  const runSync = async (kind) => {
    const sync = SYNCS[kind];
    if (!begin(`sync-${kind}`)) return;
    try {
      const result = await sync.run();
      toast.success(result?.inserted != null ? `${sync.label} done — ${fmtNum(result.inserted)} rows synced.` : `${sync.label} done.`);
      await refresh();
    } catch (error) {setFailure(getApiErrorMessage(error, `${sync.label} failed.`));} finally
    {finish();}
  };
  const onSync = (kind) => requestLeave(() => runSync(kind), {
    title: 'Discard unsaved cut-offs and sync?',
    message: `Sync uses the saved cut-offs. Your unsaved cut-off changes for ${prettyMonth(month)} will be discarded.`,
    label: 'Discard and sync'
  });

  const runBackfill = async (from, to) => {
    if (!begin('backfill')) return;
    setBackfillNote('');
    try {
      const result = await kittyApi.backfill(from, to, false);
      setBackfillNote(result?.message || `Kitty backfill started for ${from} → ${to}.`);
      await queryClient.invalidateQueries({ queryKey: statusKey, exact: true });
    } catch (error) {setFailure(getApiErrorMessage(error, 'Backfill failed to start.'));} finally
    {finish();}
  };
  const onBackfill = () => {
    if (pending.current) return;
    const next = validateBackfillRange({ from: bfFrom, to: bfTo, current: currentMonthKey() });
    setBfErrors(next);
    const first = Object.keys(next)[0];
    if (first) {focusField.current = first;return;}
    const from = bfFrom;
    const to = bfTo;
    const count = monthSpan(from, to);
    const range = `${prettyMonth(from)} → ${prettyMonth(to)}`;
    setConfirm({
      title: `Run Kitty backfill ${range}?`,
      message: `This starts a background source sync for ${count} month${count === 1 ? '' : 's'} (${range}). It keeps running after you leave this page; follow it in Sync history.${dirty ? ' Your unsaved cut-off changes will be discarded first.' : ''}`,
      label: 'Run backfill', cancelLabel: dirty ? 'Keep editing' : 'Cancel', tone: 'primary',
      action: () => {if (dirty) discard();runBackfill(from, to);}
    });
  };

  /* The cut-off table names each input for assistive tech; its row header
     carries the visible name. */
  const cutoffInput = (id, label, value, onChange, placeholder) =>
  <TextField id={id} aria-label={label} type="number" inputMode="numeric" min={1} step={1}
  value={value} disabled={ro} placeholder={placeholder} error={errors[id]}
  onChange={(next) => {clearError(id);onChange(next);}} />;

  const backfillInput = (id, label, value, setValue) =>
  <TextField id={id} label={label} type="month" value={value} max={currentMonthKey()} disabled={busy}
  error={bfErrors[id]}
  onChange={(next) => {setBfErrors((current) => ({ ...current, [id]: undefined }));setValue(next);}} />;

  const startEditing = () => {setErrors({});setEditing(true);};
  const sameText = draft ? fmtNum(draft.same) : NOT_AVAILABLE;
  const ownCount = draft ? schemes.filter((s) => !isBlankValue(draft.overrides[s])).length : 0;
  const cutoffChanged = (id, now, was) => editing && String(now ?? '').trim() !== String(was ?? '').trim();

  return (
    <Surface className={`tgx tgs${editing ? '' : ' tgs-readonly'}`} themeControl={false}>
      <PageHeader
        title="Kitty Schemes"
        subtitle="Pre-matured instalment no. per scheme, and the sync that feeds Kitty achievement."
        primary={!editing ?
        <span ref={editRef}><Button label="Edit" onClick={startEditing} disabled={!loaded || busy} /></span> :
        null}
        secondary={<Button label="Dashboard" variant="ghost" onClick={() => leaveTo(`/sales/achievement?month=${month}`)} />} />
      <TargetMonthFilter month={month} max={currentMonthKey()} disabled={busy}
      onChange={(value) => {const next = value || currentMonthKey();if (next !== month) requestLeave(() => onMonthChange(next));}} />

      <div className="tgs-top">
        <div className="tgs-status">
          {/* A failed status load is never shown as "never synced". */}
          {statusFailed ?
          <span role="status"><Badge label="Sync status unavailable" tone="warning" /></span> :
          lastSync ? <Badge label={`Synced · ${fmtTs(lastSync.started_at)}`} tone="success" /> : null}
          {dirty ? <span role="status"><Badge label="Unsaved changes" tone="warning" /></span> : null}
        </div>
        <div className="tgs-actions" data-phone-row="">
          <Button label="Sync current" variant="ghost" size="sm" onClick={() => onSync('current')} disabled={busy || operation === 'sync-current'} />
          <Button label="Sync this month" variant="secondary" size="sm" onClick={() => onSync('month')} disabled={busy || operation === 'sync-month'} />
        </div>
      </div>

      {loaded ?
      <SummaryStrip
        label={`Kitty cut-offs · ${prettyMonth(month)}`}
        items={[
        { key: 'schemes', label: 'Schemes', value: String(schemes.length), caption: prettyMonth(month) },
        { key: 'same', label: 'Same for all', value: sameText, caption: 'Pre-matured instalment no.' },
        { key: 'own', label: 'Own cut-off', value: String(ownCount), caption: `of ${schemes.length} scheme${schemes.length === 1 ? '' : 's'}` },
        { key: 'sync', label: 'Last sync this month', short: 'Last sync', value: lastSync ? fmtTs(lastSync.started_at).split(', ')[0] : null, caption: lastSync ? fmtTs(lastSync.started_at).split(', ')[1] : undefined,
          missing: lastSync ? undefined : statusFailed ? NOT_AVAILABLE : status ? 'Not synced yet' : 'Loading' }]
        } /> :
      null}

      {operation.startsWith('sync-') &&
      <p className="tgx-status-note" role="status">Syncing from the source report. This can take several minutes.</p>
      }
      {failure && <p ref={failureRef} className="tgx-feedback" role="alert" tabIndex={-1}>{failure}</p>}
      {hold && <p className="tgx-status-note" role="status">{hold}</p>}
      {rowNotes.length > 0 &&
      <div className="tgx-status-note tgx-rows-note" role="status">
          <div className="tgx-rows-note__head">
            <strong>{rowNotes.length} cut-off{rowNotes.length === 1 ? '' : 's'} were saved differently from what you entered</strong>
            <Button label="Dismiss" variant="ghost" size="sm" onClick={() => setRowNotes([])} />
          </div>
          <ul>{rowNotes.map((line, index) => <li key={index}>{line}</li>)}</ul>
        </div>
      }
      {serverChanged &&
      <div className="tgx-feedback" role="alert">
          <p>Saved cut-offs or schemes changed while you were editing. Your draft is kept; Save stays off until you load the latest cut-offs.</p>
          <Button label="Load latest" variant="secondary" size="sm"
        onClick={() => requestLeave(discard, { title: 'Load the latest cut-offs?', message: `Your unsaved cut-off changes for ${prettyMonth(month)} will be replaced by the saved cut-offs.`, label: 'Discard and load latest' })} disabled={busy} />
        </div>
      }
      {cfg && cfgQ.backgroundError &&
      <p className="tgx-status-note" role="status">Refresh failed. The cut-offs shown are the last loaded copy{editing ? ', and your draft is kept' : ''}.</p>
      }

      <div className="tgs-grid tgs-grid--wide">
        {/* ── Pre-matured cut-offs: one table, "Same for all" on top ── */}
        <section className="tgs-card" id="tgs-kitty-cutoffs-card" aria-labelledby="tgs-kitty-cutoffs-title">
          <header className="tgs-card__head">
            <div className="tgs-card__name">
              <h2 className="tgs-card__title" id="tgs-kitty-cutoffs-title">Pre-matured instalment no.</h2>
              <p className="tgs-card__meta">{loaded ? `${schemes.length} scheme${schemes.length === 1 ? '' : 's'} · ${prettyMonth(month)}` : prettyMonth(month)}</p>
            </div>
          </header>
          <div className="tgs-card__body" id="tgx-kitty-cutoffs">
            {!loaded ?
            loadFailed ?
            <TargetLoadFailure title="Could not load Kitty cut-offs" message={loadMessage}>
                  <Button label="Try again" variant="secondary" onClick={() => cfgQ.refetch()} disabled={cfgQ.isFetching} />
                </TargetLoadFailure> :
            <TargetLoadingState label="Loading Kitty cut-offs" rows={4} /> :
            <>
                  <table className="tgs-tiers tgs-tiers--keep">
                    <caption className="ax-sr">Pre-matured instalment no. per scheme</caption>
                    <thead>
                      <tr>
                        <th scope="col">Scheme</th>
                        <th scope="col">Cut-off instalment</th>
                        <th scope="col">Applies</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr className={cutoffChanged('kitty-same', draft.same, baseline?.same) ? 'is-edited' : undefined}>
                        <th scope="row" className="tgs-tiers__head">Same for all</th>
                        <td>
                          {editing ?
                      cutoffInput('kitty-same', 'Same for all schemes', draft.same, (value) => setDraft((current) => ({ ...current, same: value }))) :
                      <span className="tgs-tiers__fig">{sameText}</span>}
                        </td>
                        <td className="tgs-note">Every scheme without its own cut-off</td>
                      </tr>
                      {schemes.map((s) => {
                    const id = fieldId('kitty', s);
                    const own = draft.overrides[s] ?? '';
                    const hasOwn = !isBlankValue(own);
                    return (
                      <tr key={s} className={cutoffChanged(id, own, baseline?.overrides?.[s]) ? 'is-edited' : undefined}>
                            <th scope="row" className="tgs-tiers__head">{s}</th>
                            <td>
                              {editing ?
                          cutoffInput(id, `${s} pre-matured instalment no`, own,
                          (value) => setDraft((current) => ({ ...current, overrides: { ...current.overrides, [s]: value } })),
                          sameCutoffHint(draft.same)) :
                          <span className="tgs-tiers__fig">{hasOwn ? fmtNum(own) : sameText}</span>}
                            </td>
                            <td className="tgs-note">{hasOwn ? 'Own cut-off' : 'Same for all'}</td>
                          </tr>);

                  })}
                    </tbody>
                  </table>
                  {schemes.length === 0 &&
              <p className="tgs-note">
                      No schemes for {prettyMonth(month)} yet — run <strong>Sync this month</strong>. Schemes are
                      read automatically from the report columns.
                    </p>
              }
                  <p className="tgs-note">
                    “Same for all” applies everywhere; fill a scheme only where it differs (e.g. BDN 8, YGS 12 → 7,
                    YGS 8 → 6). Default 6. Achievement uses gross New value, so cut-offs only affect pre-matured figures.
                  </p>
                </>
            }
          </div>
        </section>

        {/* ── Sync history + backfill ── */}
        <section className="tgs-card" id="tgs-kitty-sync-card" aria-labelledby="tgs-kitty-sync-title">
          <header className="tgs-card__head">
            <div className="tgs-card__name">
              <h2 className="tgs-card__title" id="tgs-kitty-sync-title">Sync history</h2>
              <p className="tgs-card__meta">{status ? `Latest ${Math.min(HISTORY_LIMIT, runs)} of ${runs} runs` : 'Source sync runs'}</p>
            </div>
          </header>
          <div className="tgs-card__body" id="tgx-kitty-sync">
            <div className="tgs-backfill">
              {backfillInput('kitty-bf-from', 'Backfill from', bfFrom, setBfFrom)}
              {backfillInput('kitty-bf-to', 'Backfill to', bfTo, setBfTo)}
              <Button label="Run backfill" variant="secondary" size="sm" onClick={onBackfill} disabled={busy || operation === 'backfill'} />
            </div>
            {backfillNote && <p className="tgx-status-note" role="status">{backfillNote}</p>}
            {!status ?
            statusFailed ?
            <div className="tgx-feedback" role="alert">
                  <p>Sync status could not load. {statusMessage}</p>
                  <Button label="Retry" variant="secondary" size="sm" onClick={() => statusQ.refetch()} disabled={statusQ.isFetching} />
                </div> :
            <TargetLoadingState label="Loading sync history" rows={4} /> :
            historyRows.length ?
            <table className="tgs-tiers">
                  <caption className="ax-sr">Kitty sync history</caption>
                  <thead>
                    <tr>
                      <th scope="col">Run</th>
                      <th scope="col">Source</th>
                      <th scope="col">Status</th>
                      <th scope="col">Started (IST)</th>
                      <th scope="col">Inserted</th>
                    </tr>
                  </thead>
                  <tbody>
                    {historyRows.map((r, index) => {
                  const ok = String(r.status).toLowerCase() === 'success';
                  return (
                    <tr key={r.id ?? `${r.month_key}-${index}`}>
                          <th scope="row" className="tgs-tiers__head">{r.month_key || 'Month not recorded'}</th>
                          <td data-label="Source">{r.source || 'Source not recorded'}</td>
                          <td data-label="Status"><Badge label={statusLabel(r.status)} tone={ok ? 'success' : String(r.status).toLowerCase() === 'running' ? 'neutral' : 'danger'} /></td>
                          <td data-label="Started (IST)" className="tgs-tiers__fig">{fmtTs(r.started_at)}</td>
                          <td data-label="Inserted" className="tgs-tiers__fig" title={`SP calls: ${fmtNum(r.sp_calls)}`}>{fmtNum(r.inserted)}</td>
                        </tr>);

                })}
                  </tbody>
                </table> :
            <EmptyState title="No syncs yet" body="Run a sync above to pull this month from the source report." />
            }
            <p className="tgs-note">
              The cron syncs the active month automatically every 10 minutes — manual sync is only for an
              instant refresh or to apply changed cut-offs.
            </p>
          </div>
        </section>
      </div>

      {editing &&
      <div className="tgx-savebar">
          <span className="tgx-savebar__state" role="status">
            {serverChanged ? 'Saved cut-offs changed · load the latest before saving' :
          dirty ? 'Unsaved cut-off changes' : 'No changes yet'}
          </span>
          <Button label="Cancel" variant="secondary" size="sm" onClick={() => requestLeave(discard)} disabled={busy} />
          <Button label="Save cutoffs" variant="primary" size="sm" onClick={onSave} disabled={busy || serverChanged || operation === 'save'} />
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

      {/* OB-28 (owner decision, thirteenth batch, ref CLEANUP-R3-G3-FU3): who
        changed this month's figures and when, from audit.entity_change_events.
        Same admin scope as this screen (TARGET_SET_ROLES); the panel checks that
        again itself and shows nothing while the month has no saved record. */}
      {/* kitty_cutoff events are stored against year*100+month, not a scheme id
        (backend/src/services/kittyStorage.service.js), so the month is the record. */}
      <EntityHistoryPanel entityType="kitty_cutoff" entityId={kittyCutoffEntityId(month)} recordLabel="this month’s Kitty cut-offs" />
    </Surface>);

}
