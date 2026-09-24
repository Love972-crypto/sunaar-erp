import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../../api/client.js';
import { linkableMobile, mobileReachabilityError } from '../../utils/mobileIdentity.js';
import { carriedFromEarlierDay, consentAskerLine, openCustomerLine, rsoCloseLine } from './walkingSentence.js';
import { useFloorNotice } from './FloorNotice.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { PageHeader, Section, Surface } from '../../anvatrix/Chrome.jsx';
import { Banner } from '../../anvatrix/Data.jsx';
import { SelectField, TextField } from '../../anvatrix/Fields.jsx';
import { useMedia, useShellPhoneAction } from '../../anvatrix/theme.js';

const SOURCES = [
{ value: 'gate', label: 'Gate' },
{ value: 'lead', label: 'Lead' },
{ value: 'reference', label: 'Reference' },
{ value: 'social', label: 'Instagram or Facebook' },
{ value: 'google', label: 'Google' },
{ value: 'old_customer', label: 'Old customer' },
{ value: 'wedding', label: 'Wedding or campaign' },
{ value: 'other', label: 'Other' }];


const formReady = (form) => Boolean(
  String(form.customer_name || '').trim() &&
  linkableMobile(form.customer_mobile) &&
  form.purchased != null &&
  form.kitty_enrolled != null &&
  form.source && (
  form.source !== 'other' || String(form.source_detail || '').trim())
);

const mobileError = (value) => String(value || '').trim() ? mobileReachabilityError(value) : '';

const emptyForm = (visit) => ({
  customer_name: visit?.customerName || '',
  customer_mobile: visit?.customerMobile || '',
  purchased: visit?.purchased,
  kitty_enrolled: visit?.kittyEnrolled,
  source: visit?.source || '',
  source_detail: visit?.sourceDetail || ''
});

export const MyCustomer = () => {
  const { mine, status, error: floorError, reload, dropClosedVisit } = useFloorNotice();
  const phone = useMedia('(max-width: 904px)');
  const setPhoneAction = useShellPhoneAction();
  const visit = mine?.openVisit || null;
  const [form, setForm] = useState(() => emptyForm(visit));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [closePending, setClosePending] = useState(false);
  const [seen, setSeen] = useState(visit?.id || null);
  const closedId = useRef(null);
  const saveLock = useRef(false);
  const draftSeq = useRef(0);
  const draftChain = useRef(Promise.resolve());
  if (visit?.id && visit.id !== seen) {
    setSeen(visit.id);
    setForm(emptyForm(visit));
  }

  const set = (key) => (value) => setForm((current) => ({ ...current, [key]: value }));
  const yesNo = (value) => value === true ? true : value === false ? false : null;
  const text = (value) => String(value || '').trim();
  useEffect(() => {
    if (!visit || busy || closedId.current === visit.id) return undefined;
    const same = text(form.customer_name) === text(visit.customerName) &&
    text(form.customer_mobile) === text(visit.customerMobile) &&
    yesNo(form.purchased) === yesNo(visit.purchased) &&
    yesNo(form.kitty_enrolled) === yesNo(visit.kittyEnrolled) &&
    (form.source || '') === (visit.source || '') &&
    text(form.source_detail) === text(visit.sourceDetail);
    if (same) return undefined;
    const mySeq = ++draftSeq.current;
    const payload = {
      visit_id: visit.id,
      customer_name: form.customer_name,
      customer_mobile: form.customer_mobile,
      purchased: yesNo(form.purchased),
      kitty_enrolled: yesNo(form.kitty_enrolled),
      source: form.source,
      source_detail: form.source_detail
    };
    let gone = false;
    const handle = setTimeout(() => {
      if (gone || mySeq !== draftSeq.current) return;
      draftChain.current = draftChain.current.then(async () => {
        if (gone || mySeq !== draftSeq.current || closedId.current === visit.id || saveLock.current) return;
        try {
          await api.post('/floor/draft', payload);
        } catch (err) {
          if (!gone && mySeq === draftSeq.current && closedId.current !== visit.id && !saveLock.current) {
            setError(err?.response?.data?.message || 'The form could not be saved.');
          }
        }
      });
    }, 500);
    return () => {
      gone = true;
      clearTimeout(handle);
    };
  }, [busy, form, visit]);
  const save = async () => {
    if (!visit || !formReady(form) || saveLock.current || closedId.current === visit.id) return;
    saveLock.current = true;
    setBusy(true);
    setError('');
    let closed = false;
    try {
      await api.post('/floor/close', {
        visit_id: visit.id,
        ...form,
        purchased: form.purchased === true,
        kitty_enrolled: form.kitty_enrolled === true
      });
      closedId.current = visit.id;
      closed = true;
    } catch (err) {
      setError(err?.response?.data?.message || 'The form could not be closed.');
    } finally {
      setBusy(false);
    }
    try {
      if (!closed) return;
      const refreshed = await reload();
      if (refreshed === false) {
        dropClosedVisit(visit.id);
        setClosePending(true);
      }
    } finally {
      saveLock.current = false;
    }
  };

  const sawFloorError = useRef(false);
  useEffect(() => {
    if (floorError) sawFloorError.current = true;
  }, [floorError]);
  useEffect(() => {
    if (closePending && sawFloorError.current && !floorError) {
      sawFloorError.current = false;
      setClosePending(false);
    }
  }, [closePending, floorError]);
  useEffect(() => {
    if (!visit || closedId.current !== visit.id || !floorError || closePending) return;
    dropClosedVisit(visit.id);
    setClosePending(true);
  }, [visit, floorError, closePending, dropClosedVisit]);

  const showClose = Boolean(visit && !closePending);
  useLayoutEffect(() => {
    if (!setPhoneAction) return undefined;
    if (phone && showClose) {
      setPhoneAction(
        <div className="floor-close">
          <Button block loading={busy} disabled={!formReady(form)} onClick={save}>Close this customer</Button>
        </div>,
      );
    } else {
      setPhoneAction(null);
    }
    return () => setPhoneAction(null);
  }, [setPhoneAction, phone, showClose, busy, form]);

  return (
    <Surface className="floor-mine" themeControl={false}>
            <PageHeader
              title="My customer"
              subtitle="The customer you are with."
            />
            {closePending && !visit &&
                <Banner
                    tone="danger"
                    title="My customer"
                    body="This customer is closed. The floor could not be refreshed."
                    action={<Button label="Try again" variant="secondary" size="sm" onClick={() => reload()} />}
                />
            }
            {!visit && !closePending &&
                <Banner
                    tone={status === 'error' ? 'danger' : 'info'}
                    title="My customer"
                    body={openCustomerLine(mine, status)}
                />
            }
            {visit && !closePending &&
      <Section title="Customer form" ariaLabel="Customer form">
                    <p className="floor-note">Token {visit.token} · {visit.kind === 'personal' ? 'Personal' : 'Walking'}. This is set at the gate.{carriedFromEarlierDay(visit.openedAt) ? ` Open since ${new Date(visit.openedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}.` : ''}</p>
                    {rsoCloseLine(mine) && <p className="floor-note">{rsoCloseLine(mine)}</p>}
                    {consentAskerLine(mine) && <p className="floor-note">{consentAskerLine(mine)}</p>}
                    {error && <Banner tone="danger" title="My customer" body={error} />}
                    <TextField label="Customer name" required value={form.customer_name} onChange={set('customer_name')} />
                    <TextField label="Mobile" required inputMode="numeric" value={form.customer_mobile} error={mobileError(form.customer_mobile)} onChange={set('customer_mobile')} />
                    <div className="floor-choice" role="group" aria-label="Purchased">
                        <Button variant={form.purchased === true ? 'secondary' : 'ghost'} aria-pressed={form.purchased === true} onClick={() => setForm((current) => ({ ...current, purchased: true }))}>Purchased</Button>
                        <Button variant={form.purchased === false ? 'secondary' : 'ghost'} aria-pressed={form.purchased === false} onClick={() => setForm((current) => ({ ...current, purchased: false }))}>Did not purchase</Button>
                    </div>
                    <div className="floor-choice" role="group" aria-label="Kitty">
                        <Button variant={form.kitty_enrolled === true ? 'secondary' : 'ghost'} aria-pressed={form.kitty_enrolled === true} onClick={() => setForm((current) => ({ ...current, kitty_enrolled: true }))}>Kitty</Button>
                        <Button variant={form.kitty_enrolled === false ? 'secondary' : 'ghost'} aria-pressed={form.kitty_enrolled === false} onClick={() => setForm((current) => ({ ...current, kitty_enrolled: false }))}>No kitty</Button>
                    </div>
                    <SelectField label="Source" value={form.source} options={SOURCES} onChange={(value) => setForm((current) => ({ ...current, source: value || '' }))} placeholder="Where they came from" />
                    {form.source === 'other' && <TextField label="Where they came from" required value={form.source_detail} onChange={set('source_detail')} />}
                    {!phone && <Button loading={busy} disabled={!formReady(form)} onClick={save}>Close this customer</Button>}
                </Section>
      }
        </Surface>);

};

export default MyCustomer;