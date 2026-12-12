import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../../api/client.js';
import { linkableMobile, mobileReachabilityError } from '../../utils/mobileIdentity.js';
import { NOT_PURCHASED_OPTIONS, notPurchasedReady, notPurchasedText } from './walkingSentence.js';
import { carriedFromEarlierDay, consentAskerLine, myPlaceLine, offWalkingLine, openCustomerLine, rsoCloseLine, stripPlace } from './walkingSentence.js';
import { mineNotices, useFloorNotice } from './FloorNotice.jsx';
import { Badge, Button } from '../../anvatrix/Button.jsx';
import { PageHeader, Section, Surface } from '../../anvatrix/Chrome.jsx';
import { Banner, SkeletonRows, Stat } from '../../anvatrix/Data.jsx';
import { SelectField, TextField } from '../../anvatrix/Fields.jsx';
import { MISSING } from '../../anvatrix/format.js';
import { useMedia, useShellPhoneAction } from '../../anvatrix/theme.js';
import { phoneLabel } from '../../components/shared/PhoneLabel.jsx';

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
  form.source !== 'other' || String(form.source_detail || '').trim()) &&
  notPurchasedReady(form)
);

const mobileError = (value) => String(value || '').trim() ? mobileReachabilityError(value) : '';

const clock = (value) => value ?
new Date(value).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' }) :
'';

/* Today's mark, as the gate saved it. */
const todayMark = (mine) => {
  /* The floor roster, not the ERP sign-in: an RSO can be signed in while the
     greeter has not marked the floor yet. */
  if (mine?.rosterMarked === false) return { tone: 'neutral', label: 'Floor not marked yet' };
  if (!mine?.present) return { tone: 'neutral', label: 'Not on the floor today' };
  if (mine.noWalking) return { tone: 'warning', label: 'In · no walking' };
  return { tone: 'success', label: 'In today' };
};

/* How a customer on today's list ended. Only what the form or the manager
   recorded; an open form has no outcome yet. */
const outcomeOf = (visit) => {
  if (visit.status === 'attending') return [{ tone: 'info', label: 'Open' }];
  if (visit.status === 'void') return [{ tone: 'neutral', label: 'Sent back' }];
  if (visit.closeReason) return [{ tone: 'neutral', label: `Closed by ${visit.closedByName || 'a manager'}: ${visit.closeReason}` }];
  const out = [];
  if (visit.purchased === true) out.push({ tone: 'success', label: 'Purchased' });
  if (visit.purchased === false) out.push({ tone: 'neutral', label: notPurchasedText(visit) ? `Did not purchase · ${notPurchasedText(visit)}` : 'Did not purchase' });
  if (visit.kittyEnrolled === true) out.push({ tone: 'accent', label: 'Kitty' });
  return out;
};

const kindOf = (visit) => {
  if (visit.kind !== 'personal') return 'Walking';
  return visit.askedForName ? `Personal · asked for ${visit.askedForName}` : 'Personal';
};

const emptyForm = (visit) => ({
  customer_name: visit?.customerName || '',
  customer_mobile: visit?.customerMobile || '',
  purchased: visit?.purchased,
  kitty_enrolled: visit?.kittyEnrolled,
  source: visit?.source || '',
  source_detail: visit?.sourceDetail || '',
  not_purchased_reason: visit?.notPurchasedReason || '',
  not_purchased_note: visit?.notPurchasedNote || ''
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
    text(form.source_detail) === text(visit.sourceDetail) &&
    (form.not_purchased_reason || '') === (visit.notPurchasedReason || '') &&
    text(form.not_purchased_note) === text(visit.notPurchasedNote);
    if (same) return undefined;
    const mySeq = ++draftSeq.current;
    const payload = {
      visit_id: visit.id,
      customer_name: form.customer_name,
      customer_mobile: form.customer_mobile,
      purchased: yesNo(form.purchased),
      kitty_enrolled: yesNo(form.kitty_enrolled),
      source: form.source,
      source_detail: form.source_detail,
      not_purchased_reason: form.purchased === false ? form.not_purchased_reason || null : null,
      not_purchased_note: form.purchased === false ? form.not_purchased_note : ''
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

  const today = Array.isArray(mine?.today) ? mine.today : null;
  const notices = mineNotices(mine);
  const mark = todayMark(mine);
  const placeLine = myPlaceLine(mine);
  const headline = placeLine || (
  mine?.rosterMarked === false ? 'The floor has not been marked yet.' :
  offWalkingLine(mine) ? 'You are not in the walking order today.' :
  !mine?.present ? 'You are not marked in on the floor today.' :
  mine?.nextName ? `Next walking: ${mine.nextName}.` : 'Nobody is free for the next walking.');
  const figure = (rows) => today ? rows.length : undefined;

  return (
    <Surface className="floor-mine" themeControl={false}>
            <PageHeader
              title="My customer"
              subtitle="Your place on the floor, and the customer you are with." />

            <Section title="My place" ariaLabel="My place">
                {!mine?.branchId && status === 'loading' &&
        <div className="floor-loading" aria-busy="true">
                        <p className="floor-note">Loading the floor.</p>
                        <SkeletonRows count={2} />
                    </div>
        }
                {!mine?.branchId && status === 'error' &&
        <Banner
          tone="danger"
          title="My place"
          body={floorError || 'The floor could not be loaded. Try again.'}
          action={<Button label="Try again" variant="secondary" size="sm" onClick={() => reload()} />} />

        }
                {status !== 'loading' && status !== 'error' && mine && mine.branchId == null &&
        <Banner title="My place" body={openCustomerLine(mine, status)} />
        }
                {mine?.branchId &&
        <div className="floor-mine-place floor-strip" aria-live="polite">
                        <p className="floor-chips">
                            <Badge tone={mark.tone} label={mark.label} />
                            {mine.walkingBand ? <Badge tone="danger" label="Walking band" /> : null}
                            {mine.inVisit ? <Badge tone="info" label="With a customer" /> : null}
                        </p>
                        <p className="floor-next-name">{headline}</p>
                        <p className="floor-note">{stripPlace(mine)}You have received {mine.walkingCount} {mine.walkingCount === 1 ? 'walking' : 'walkings'} today.</p>
                        {notices.map((line) => <p className="floor-note" key={line}>{line}</p>)}
                        {floorError &&
          <Banner
            tone="danger"
            title="My place"
            body={floorError}
            action={<Button label="Try again" variant="secondary" size="sm" onClick={() => reload()} />} />

          }
                    </div>
        }
            </Section>

            {closePending && !visit &&
                <Banner
                    tone="danger"
                    title="My customer"
                    body="This customer is closed. The floor could not be refreshed."
                    action={<Button label="Try again" variant="secondary" size="sm" onClick={() => reload()} />}
                />
            }
            {!visit && !closePending && mine?.branchId &&
                <Banner title="My customer" body={openCustomerLine(mine, status)} />
            }
            {visit && !closePending &&
      <Section title="Customer form" ariaLabel="Customer form">
                    <p className="floor-note">Token {visit.token} · {visit.kind === 'personal' ? 'Personal' : 'Walking'}. This is set at the gate.{carriedFromEarlierDay(visit.openedAt) ? ` Open since ${new Date(visit.openedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}.` : ''}</p>
                    {rsoCloseLine(mine) && <p className="floor-note">{rsoCloseLine(mine)}</p>}
                    {consentAskerLine(mine) && <p className="floor-note">{consentAskerLine(mine)}</p>}
                    {error && <Banner tone="danger" title="My customer" body={error} />}
                    <TextField label="Customer name" required value={form.customer_name} onChange={set('customer_name')} />
                    <TextField label="Mobile" required inputMode="numeric" value={form.customer_mobile} error={mobileError(form.customer_mobile)} onChange={set('customer_mobile')} />
                    <div className="floor-choice" role="group" aria-label="Purchased" data-phone-row="">
                        <Button variant={form.purchased === true ? 'secondary' : 'ghost'} aria-pressed={form.purchased === true} onClick={() => setForm((current) => ({ ...current, purchased: true }))}>Purchased</Button>
                        <Button variant={form.purchased === false ? 'secondary' : 'ghost'} aria-pressed={form.purchased === false} onClick={() => setForm((current) => ({ ...current, purchased: false }))}>Did not purchase</Button>
                    </div>
                    {form.purchased === false &&
        <>
                        <SelectField label="Why they did not buy" value={form.not_purchased_reason} options={NOT_PURCHASED_OPTIONS} onChange={(value) => setForm((current) => ({ ...current, not_purchased_reason: value || '' }))} placeholder="Choose a reason" />
                        {form.not_purchased_reason === 'other' && <TextField label="Why, in a few words" required value={form.not_purchased_note} onChange={set('not_purchased_note')} />}
                    </>
        }
                    <div className="floor-choice" role="group" aria-label="Kitty" data-phone-row="">
                        <Button variant={form.kitty_enrolled === true ? 'secondary' : 'ghost'} aria-pressed={form.kitty_enrolled === true} onClick={() => setForm((current) => ({ ...current, kitty_enrolled: true }))}>Kitty</Button>
                        <Button variant={form.kitty_enrolled === false ? 'secondary' : 'ghost'} aria-pressed={form.kitty_enrolled === false} onClick={() => setForm((current) => ({ ...current, kitty_enrolled: false }))}>No kitty</Button>
                    </div>
                    <SelectField label="Source" value={form.source} options={SOURCES} onChange={(value) => setForm((current) => ({ ...current, source: value || '' }))} placeholder="Where they came from" />
                    {form.source === 'other' && <TextField label="Where they came from" required value={form.source_detail} onChange={set('source_detail')} />}
                    {!phone && <Button loading={busy} disabled={!formReady(form)} onClick={save}>Close this customer</Button>}
                </Section>
      }

            {mine?.branchId &&
      <div className="floor-kpis" aria-label="My day" data-phone-tiles="">
                    {/* One line in a half-width phone tile (owner decision 25-Sep-2026). */}
                    <Stat label={phoneLabel('Walkings received', phone && 'Walkings')} value={mine.walkingCount} />
                    <Stat label="Asked for me" value={figure((today || []).filter((row) => row.kind === 'personal' && row.status !== 'void'))} missing={today ? undefined : MISSING.noData} />
                    <Stat label="Purchased" value={figure((today || []).filter((row) => row.status === 'closed' && row.purchased === true))} missing={today ? undefined : MISSING.noData} />
                    <Stat label="Open" value={figure((today || []).filter((row) => row.status === 'attending'))} missing={today ? undefined : MISSING.noData} />
                </div>
      }

            {mine?.branchId && today &&
      <Section title="My customers today" ariaLabel="My customers today">
                    {!today.length && <p className="floor-note">No customers yet today.</p>}
                    {today.length > 0 &&
        <table className="floor-table">
                        <thead>
                            <tr>
                                <th scope="col">Time</th>
                                <th scope="col">Customer</th>
                                <th scope="col">Outcome</th>
                            </tr>
                        </thead>
                        <tbody>
                            {today.map((row) =>
            <tr key={row.id}>
                                    <td className="floor-table-time">{clock(row.openedAt)}</td>
                                    <td>
                                        <span className="floor-person-name">Token {row.token} · {kindOf(row)}</span>
                                        <span className="floor-person-meta floor-block">
                                            {[row.customerName, row.customerMobile].filter(Boolean).join(' · ') || 'No details yet'}
                                        </span>
                                    </td>
                                    <td>
                                        <span className="floor-chips">
                                            {outcomeOf(row).map((item) => <Badge key={item.label} tone={item.tone} label={item.label} />)}
                                        </span>
                                    </td>
                                </tr>
            )}
                        </tbody>
                    </table>
        }
                </Section>
      }
        </Surface>);

};

export default MyCustomer;