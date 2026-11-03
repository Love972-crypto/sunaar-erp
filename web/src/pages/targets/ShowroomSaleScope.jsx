import { useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { targetsApi } from '../../api/targets.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { Section } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, SkeletonRows } from '../../anvatrix/Data.jsx';
import { MultiSelect, TextField } from '../../anvatrix/Fields.jsx';
import { prettyMonth } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';

/* From Nov 2026 a showroom's Sale (target vs achievement, ratio targets and
   payouts) counts Gold Plain + Diamond + Antique / PJWS only. Admins may add
   specific Others master categories for the month; none count by default. */
export const SALE_SCOPE_FROM = '2026-11';
export const saleScopeApplies = (month) => typeof month === 'string' && month.slice(0, 7) >= SALE_SCOPE_FROM;

const sameList = (a, b) => a.length === b.length && a.every((value, index) => value === b[index]);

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
  const options = (scopeQ.data?.options || []).map((name) => ({ value: name, label: name }));
  const needReason = isLocked && dirty;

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
  'Gold Plain + Diamond + Antique / PJWS (no Others)';

  return (
    <Section id="tgx-sale-scope" title="Sale counts" sub={`${prettyMonth(month)} · ${summary}`}>
      <p className="tgs-note">
        From Nov 2026 a showroom&apos;s achieved Sale, achievement % and ratio targets count Gold Plain, Diamond and
        Antique / PJWS only. Others count only when chosen below. Oct 2026 and earlier are unchanged.
      </p>
      {scopeQ.error ?
      <Banner tone="danger" title="Could not load sale categories" body={scopeQ.error}
        action={<Button label="Try again" variant="secondary" size="sm" disabled={scopeQ.isFetching} onClick={() => scopeQ.refetch()} />} /> :
      !scopeQ.data ?
      <div role="status" aria-label="Loading sale categories"><SkeletonRows count={1} /></div> :
      <div className="tgs-sale-scope" data-phone-row="">
            <MultiSelect
          label="Others that count in Sale"
          ariaLabel="Others categories that count in showroom sale"
          values={values}
          options={options}
          onChange={(next) => {setDraft(next);setFailure('');}}
          placeholder="None"
          disabled={!isAdmin || saving}
          help={options.length ? undefined : 'No Others categories sold in the last 12 months.'} />
            {needReason ?
        <TextField label="Reason" value={reason} onChange={setReason} placeholder="Why this locked month changes" disabled={saving} /> :
        null}
            {isAdmin ?
        <Button label={saving ? 'Saving…' : 'Save'} variant="primary" size="sm" disabled={!dirty || saving} onClick={save} /> :
        null}
          </div>
      }
      {failure ? <Banner tone="danger" title="Could not save" body={failure} /> : null}
    </Section>);

}
