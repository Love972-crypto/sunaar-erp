import { useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';

import { targetsApi } from '../../api/targets.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { Section } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { SelectField, TextField } from '../../anvatrix/Fields.jsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { prettyMonth } from '../../utils/numberFormat.js';
import { isBlankValue, istDateTime, manualScoreProblem } from './targetEditorModel.js';
import { TargetCard, plainNumber } from './TargetCards.jsx';

/* Manual scoring numbers (owner, 1-Oct-2026): an admin types a parameter's
   number — its score, out of its weightage — for one RSO or for everyone; on
   the Showroom / Floor Manager scorecards, which are per showroom, for one
   showroom or every showroom. Used when a parameter is stopped mid-month but
   stays on the scorecard so the weightages still total 100. Saved on its own,
   apart from the scorecard draft on this page: Save number writes at once and
   the payout uses it on its next computation. Rendered for admins only; the
   API refuses everyone else as well.
   Layout (owner, 2-Oct-2026): both cards take the full width of the section,
   one under the other. The form's four fields share one line on a desktop;
   the list is a six-column table whose long names wrap inside their own
   column, and "Set by" is the name over a date-time that never breaks. A
   narrow card turns each row into labelled pairs (set-targets-bridge.css). */
export default function ManualScores({ month, staffClass, classLabel }) {
  const queryKey = useMemo(() => ['targets', 'score-overrides', { month, staff_class: staffClass }], [month, staffClass]);
  const overridesQ = useApiQuery(queryKey, () => targetsApi.scoreOverrides(month, staffClass));
  const data = overridesQ.data;
  const params = data?.params || [];
  const subjects = data?.subjects || [];
  const overrides = data?.overrides || [];
  const perShowroom = staffClass !== 'rso';

  const [paramKey, setParamKey] = useState('');
  const [subject, setSubject] = useState('*');
  const [score, setScore] = useState('');
  const [note, setNote] = useState('');
  const [numberError, setNumberError] = useState('');
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(null);
  const pending = useRef(false);

  const param = params.find((p) => p.param_key === paramKey) || null;
  const weightOf = (key) => params.find((p) => p.param_key === key)?.weightage ?? null;
  const everyone = perShowroom ? 'every showroom' : 'everyone';

  /* This list and the payout these numbers feed. */
  const refresh = () => Promise.all([
    queryClient.invalidateQueries({ queryKey, exact: true }),
    queryClient.invalidateQueries({ queryKey: ['targets', 'incentive-payout'] })]);

  const run = async (work, success, fallback) => {
    if (pending.current) return;
    pending.current = true;setBusy(true);setFailure('');
    try {
      await work();
      toast.success(success);
      await refresh();
    } catch (error) {
      setFailure(getApiErrorMessage(error, fallback));
    } finally {pending.current = false;setBusy(false);}
  };

  const save = () => {
    if (!param) return;
    const problem = manualScoreProblem(score, param.weightage);
    if (problem) {setNumberError(problem);return;}
    run(async () => {
      await targetsApi.saveScoreOverride(month, staffClass, {
        param_key: param.param_key, subject, score: String(score).trim(), note: note.trim() || null });
      setScore('');setNote('');setNumberError('');
    }, 'Number saved', 'Could not save the number.');
  };

  const remove = (row) => run(
    () => targetsApi.clearScoreOverride(month, staffClass, { param_key: row.param_key, subject: row.subject }),
    'Number removed', 'Could not remove the number.');

  return (
    <Section
      id="tgx-score-overrides"
      title={`${classLabel} · Manual numbers`}
      sub={`${overrides.length} set · ${prettyMonth(month)}`}>
      {failure && <p className="tgx-feedback" role="alert">{failure}</p>}
      {!data ?
      overridesQ.error ?
      <div className="tgx-feedback" role="alert">
            <p>{overridesQ.error}</p>
            <Button label="Try again" variant="secondary" size="sm" onClick={() => overridesQ.refetch()} disabled={overridesQ.isFetching} />
          </div> :
      <p className="tgs-empty">Loading manual numbers…</p> :

      <div className="tgs-grid tgs-grid--wide">
          <TargetCard
          id="tgs-score-override-new"
          className="tgs-card--full"
          title="Set a number"
          meta={perShowroom ? 'For one showroom, or every showroom at once' : 'For one RSO, or everyone at once'}>
            {params.length === 0 ?
          <p className="tgs-empty">This month's scorecard has no active parameter.</p> :
          <>
                <div className="tgs-fields tgs-fields--four">
                  <SelectField
                label="Parameter"
                value={paramKey}
                options={params.map((p) => ({ value: p.param_key, label: `${p.label} · out of ${plainNumber(p.weightage)}` }))}
                disabled={busy}
                onChange={(value) => {setParamKey(value);setNumberError('');}} />
                  <SelectField
                label={perShowroom ? 'Showroom' : 'For'}
                value={subject}
                options={subjects.map((s) => ({ value: s.subject, label: s.label }))}
                disabled={busy}
                onChange={setSubject} />
                  <TextField
                id="score-override-number"
                label="Number"
                type="number"
                inputMode="decimal"
                step="any"
                value={score}
                disabled={busy || !param}
                placeholder={param ? `0 – ${plainNumber(param.weightage)}` : '—'}
                error={numberError}
                help={param ? `Out of ${plainNumber(param.weightage)}, its weightage` : 'Choose a parameter first'}
                onChange={(value) => {setScore(value);setNumberError('');}} />
                  <TextField
                id="score-override-note"
                label="Note (optional)"
                value={note}
                disabled={busy}
                placeholder="e.g. Stopped from 15 Sep"
                onChange={setNote} />
                </div>
                <div className="tgs-actions tgs-actions--end" data-phone-row="">
                  <Button label="Save number" variant="primary" size="sm" onClick={save} disabled={busy || !param || isBlankValue(score)} />
                </div>
              </>}
          </TargetCard>

          <TargetCard
          id="tgs-score-override-list"
          className="tgs-card--full"
          title="Numbers set this month"
          meta={`${overrides.length} manual number${overrides.length === 1 ? '' : 's'}`}>
            {overrides.length === 0 ?
          <p className="tgs-empty">None. Every parameter uses its calculated number.</p> :
          <table className="tgs-tiers tgs-tiers--manual">
                <caption className="ax-sr">{`${classLabel} manual numbers, ${prettyMonth(month)}`}</caption>
                <thead>
                  <tr>
                    <th scope="col">Parameter</th>
                    <th scope="col">{perShowroom ? 'Showroom' : 'For'}</th>
                    <th scope="col" className="tgs-tiers__num">Number</th>
                    <th scope="col">Note</th>
                    <th scope="col" className="tgs-tiers__by">Set by</th>
                    <th scope="col" className="tgs-tiers__act"><span className="ax-sr">Remove</span></th>
                  </tr>
                </thead>
                <tbody>
                  {overrides.map((row) => {
                const weight = weightOf(row.param_key);
                const setAt = istDateTime(row.updated_at);
                return (
                  <tr key={`${row.param_key}|${row.subject}`}>
                        <th scope="row" className="tgs-tiers__head">
                          {row.param_label}{row.param_active ? '' : ' (not active: counts for nothing)'}
                        </th>
                        <td data-label={perShowroom ? 'Showroom' : 'For'}>{row.subject_label}</td>
                        <td data-label="Number">
                          <span className="tgs-tiers__fig">{plainNumber(row.score)}{weight != null ? ` of ${plainNumber(weight)}` : ''}</span>
                        </td>
                        <td data-label="Note" className="tgs-tiers__wide">{row.note || '—'}</td>
                        <td data-label="Set by" className="tgs-tiers__by">
                          {row.updated_by ? <span className="tgs-tiers__who">{row.updated_by}</span> : null}
                          {setAt ? <span className="tgs-tiers__when">{setAt}</span> : null}
                          {row.updated_by || setAt ? null : '—'}
                        </td>
                        <td className="tgs-tiers__act">
                          <Button label="Remove" aria-label={`Remove the ${row.param_label} number for ${row.subject_label}`}
                      variant="ghost" size="sm" onClick={() => setRemoving(row)} disabled={busy} />
                        </td>
                      </tr>);
              })}
                </tbody>
              </table>}
          </TargetCard>
        </div>
      }
      <p className="tgs-note">
        A number set here replaces the calculated number of that parameter. One {perShowroom ? 'showroom' : 'person'}'s own number
        beats the {everyone} number; Remove brings the calculated number back. The payout uses these on its next computation;
        a finalized month changes only when it is re-finalized. Admins only, and every change is kept in this month's change history.
      </p>

      <ConfirmDialog
        open={Boolean(removing)}
        tone="danger"
        title="Remove this number?"
        message={removing ? `${removing.param_label} for ${removing.subject_label} goes back to ${removing.subject === '*' ? 'its calculated number' : `the ${everyone} number if one is set, else its calculated number`}.` : ''}
        confirmLabel="Remove number"
        cancelLabel="Keep it"
        busy={busy}
        onCancel={() => {if (!pending.current) setRemoving(null);}}
        onConfirm={() => {const row = removing;setRemoving(null);if (row) remove(row);}} />
    </Section>);
}
