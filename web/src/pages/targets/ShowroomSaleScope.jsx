import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { targetsApi } from '../../api/targets.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { Section } from '../../anvatrix/Chrome.jsx';
import { Badge, Button } from '../../anvatrix/Button.jsx';
import { Banner } from '../../anvatrix/Data.jsx';
import { TextField } from '../../anvatrix/Fields.jsx';
import { compactRs, fullN, fullRs, prettyMonth } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';

/* From Nov 2026 a showroom's Sale (target vs achievement, ratio targets and
   payouts) counts Gold Plain + Diamond + Antique / PJWS only, as the
   Categories master names them. Admins may add specific Others categories
   of the master for the month; none count by default. */
export const SALE_SCOPE_FROM = '2026-11';
export const saleScopeApplies = (month) => typeof month === 'string' && month.slice(0, 7) >= SALE_SCOPE_FROM;

const HEAD_LABELS = Object.freeze({
  'gold-plain': 'Gold Plain',
  'diamond-jewellery': 'Diamond',
  pjws: 'Antique / PJWS'
});

const sameList = (a, b) => a.length === b.length && a.every((value, index) => value === b[index]);

function SoldFigure({ value, lines }) {
  if (!lines) return <span className="tgs-scope-figure" data-missing="">Not sold</span>;
  return (
    <span className="tgs-scope-figure" title={`${fullRs(value)} · ${fullN(lines)} lines`}>
      <span className="tgs-scope-value">{compactRs(value)}</span>
      <span className="tgs-scope-lines">{fullN(lines)} lines</span>
    </span>);

}

function ScopeGroup({ title, note, children }) {
  return (
    <div className="tgs-scope-group" role="group" aria-label={title}>
      <div className="tgs-scope-group-head">
        <h3 className="tgs-scope-group-title">{title}</h3>
        {note ? <p className="tgs-scope-group-note">{note}</p> : null}
      </div>
      <ul className="tgs-scope-rows">{children}</ul>
    </div>);

}

export function ShowroomSaleScope({ month, isAdmin, isLocked }) {
  const applies = saleScopeApplies(month);
  const key = useMemo(() => ['targets', 'sale-scope', { month }], [month]);
  const scopeQ = useApiQuery(key, () => targetsApi.saleScope(month), { enabled: applies });
  const saved = scopeQ.data?.included || [];
  const [draft, setDraft] = useState(null);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  if (!applies) return null;

  const values = draft ?? saved;
  const dirty = draft !== null && !sameList([...draft].sort(), saved);
  const options = scopeQ.data?.options || [];
  const countedByMaster = scopeQ.data?.countedByMaster || [];
  const notInMaster = scopeQ.data?.notInMaster || [];
  const needReason = isLocked && dirty;
  const editable = isAdmin && !saving;

  const toggle = (name, on) => {
    const next = new Set(values);
    if (on) next.add(name);else next.delete(name);
    setDraft([...next].sort());
    setFailure('');
  };

  const save = async () => {
    if (saving || !dirty) return;
    if (needReason && reason.trim().length < 3) {setFailure('Give a reason of at least 3 characters to change a locked month.');return;}
    setSaving(true);setFailure('');
    try {
      const next = await targetsApi.saveSaleScope(month, [...draft].sort(), needReason ? reason.trim() : undefined);
      queryClient.setQueryData(key, next);
      await queryClient.invalidateQueries({ queryKey: ['targets', 'dashboard'] });
      setDraft(null);setReason('');
      toast.success('Sale categories saved');
    } catch (error) {
      setFailure(getApiErrorMessage(error, 'Could not save the sale categories.'));
    } finally {setSaving(false);}
  };

  const summary = saved.length ?
  `Gold Plain + Diamond + Antique / PJWS + ${saved.length} Others categor${saved.length === 1 ? 'y' : 'ies'}` :
  'Gold Plain + Diamond + Antique / PJWS, no Others';
  const categoriesLink = isAdmin ? <Link className="ax-link" to="/org/categories">Open Categories</Link> : null;

  return (
    <Section
      id="tgx-sale-scope"
      title="Sale counts"
      sub={`${prettyMonth(month)} · ${summary}`}
      loading={!scopeQ.data && !scopeQ.error}
      skeletonRows={4}
      error={scopeQ.error ? true : undefined}
      errorTitle="Could not load sale categories"
      errorMessage={typeof scopeQ.error === 'string' ? scopeQ.error : undefined}
      onRetry={() => scopeQ.refetch()}
      retrying={scopeQ.isFetching}>

      {scopeQ.data ?
      <div className="tgs-scope">
          <p className="tgs-note">
            From Nov 2026 a showroom&apos;s achieved Sale, achievement % and ratio targets count Gold Plain, Diamond and
            Antique / PJWS, as the Categories master names them. Others count only when ticked below. Oct 2026 and
            earlier are unchanged. Sold figures cover the 12 months up to {prettyMonth(month)}.
          </p>

          <ScopeGroup
          title="Others in Categories master"
          note={isAdmin ? 'Tick the Others categories that should count in Sale this month.' : 'Only an admin can change these.'}>
            {options.length ?
          options.map((option) => {
            const checked = values.includes(option.name);
            return (
              <li key={option.name} className="tgs-scope-row" data-checked={checked || undefined}>
                    <label className="ax-check tgs-scope-check" data-disabled={editable ? undefined : 'true'}>
                      <span className="ax-check-box">
                        <input
                      type="checkbox"
                      checked={checked}
                      disabled={!editable}
                      onChange={(event) => toggle(option.name, event.target.checked)} />
                        <span className="ax-check-mark" aria-hidden="true">✓</span>
                      </span>
                      <span className="ax-check-text">{option.label}</span>
                    </label>
                    <span className="tgs-scope-tags">
                      {!option.inMaster ? <Badge label="Not in master" tone="warning" /> :
                  !option.active ? <Badge label="Inactive" tone="neutral" /> : null}
                    </span>
                    <SoldFigure value={option.value} lines={option.lines} />
                  </li>);

          }) :
          <li className="tgs-scope-row tgs-scope-empty">No Others categories in the Categories master.</li>}
          </ScopeGroup>

          {countedByMaster.length ?
        <ScopeGroup
          title="Counted through Categories master"
          note="The sale data tags these as Others, but the Categories master names them under a counted head, so they count in Sale.">
              {countedByMaster.map((row) =>
          <li key={row.name} className="tgs-scope-row">
                  <span className="tgs-scope-name">{row.name}</span>
                  <span className="tgs-scope-tags"><Badge label={HEAD_LABELS[row.mainCategory] || row.mainCategory} tone="success" /></span>
                  <SoldFigure value={row.value} lines={row.lines} />
                </li>
          )}
            </ScopeGroup> :
        null}

          {notInMaster.length ?
        <>
              <Banner
            tone="warning"
            title={`${notInMaster.length} sold categor${notInMaster.length === 1 ? 'y has' : 'ies have'} no main category`}
            body="They are not in the Categories master, so they never count in Sale. Add each one on Categories under its main category."
            action={categoriesLink} />
              <ScopeGroup title="Sold, not in Categories master">
                {notInMaster.map((row) =>
            <li key={row.name ?? '(blank)'} className="tgs-scope-row">
                    <span className="tgs-scope-name" data-missing={row.name ? undefined : ''}>{row.name || 'No category name'}</span>
                    <span className="tgs-scope-tags"><Badge label="No main category" tone="warning" /></span>
                    <SoldFigure value={row.value} lines={row.lines} />
                  </li>
            )}
              </ScopeGroup>
            </> :
        null}

          {isAdmin ?
        <div className="tgs-scope-actions">
              {needReason ?
          <TextField label="Reason" value={reason} onChange={setReason} placeholder="Why this locked month changes" disabled={saving} /> :
          null}
              <div className="tgs-scope-buttons">
                {dirty ? <Button label="Cancel" variant="secondary" size="sm" disabled={saving} onClick={() => {setDraft(null);setReason('');setFailure('');}} /> : null}
                <Button label={saving ? 'Saving…' : 'Save'} variant="primary" size="sm" disabled={!dirty || saving} onClick={save} />
              </div>
            </div> :
        null}
          {failure ? <Banner tone="danger" title="Could not save" body={failure} /> : null}
        </div> :
      null}
    </Section>);

}