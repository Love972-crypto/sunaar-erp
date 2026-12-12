import { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { celebrationsApi } from '../../../api/celebrations.js';
import { queryClient } from '../../../api/queryClient.js';
import { useApiQuery } from '../../../hooks/useApiQuery.js';
import { Button } from '../../../anvatrix/Button.jsx';
import { Drawer, Section } from '../../../anvatrix/Chrome.jsx';
import { Banner, Pager, RecordList } from '../../../anvatrix/Data.jsx';
import { DateField, MultiSelect, SearchField, SelectField, TextField } from '../../../anvatrix/Fields.jsx';
import { getApiErrorMessage } from '../../../utils/errorText.js';
import { businessDay as businessDate } from '../../../utils/dailySession.js';

const types = [{ value: 'showroom_event', label: 'Showroom event' }, { value: 'festival', label: 'Festival' }];
const typeLabel = (value) => types.find((item) => item.value === value)?.label || 'Event';

function EventForm({ showrooms, initialBranch, newRequestKey, onClose, onSaved }) {
  const [branchId, setBranchId] = useState(initialBranch);
  const [type, setType] = useState('showroom_event');
  const [title, setTitle] = useState('');
  const [eventDate, setEventDate] = useState(businessDate);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState([]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const submission = useRef({});
  const pending = useRef(false);
  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);
  const searching = Boolean(branchId && search.length >= 2 && search === query.trim());
  const matches = useApiQuery(['crm', 'event-guests', branchId, search],
    ({ signal }) => celebrationsApi.eventGuests({ branchId, q: search }, { signal }), { enabled: searching, retry: 0 });
  const choices = new Map(selected.map((option) => [option.value, option]));
  if (searching) {
    for (const guest of matches.data?.rows || []) {
      choices.set(guest.id, { value: guest.id, label: [guest.name, guest.customerCode, guest.rsoName].filter(Boolean).join(' · ') });
    }
  }
  const changeBranch = (value) => {
    setBranchId(value); setSelected([]); setQuery(''); setSearch(''); setError('');
  };
  const ready = Boolean(branchId && title.trim() && eventDate >= businessDate() && selected.length && selected.length <= 1000);
  const save = async () => {
    if (!ready || pending.current) return;
    pending.current = true;
    setSaving(true); setError('');
    try {
      const body = { branchId: Number(branchId), type, title: title.trim(), eventDate, guestIds: selected.map((guest) => guest.value).sort() };
      const signature = JSON.stringify(body);
      if (submission.current.signature !== signature) submission.current = { signature, key: newRequestKey() };
      await celebrationsApi.createEvent({ ...body, requestKey: submission.current.key });
      onSaved();
    } catch (cause) {
      setError(getApiErrorMessage(cause, 'Could not save the event. Try again.'));
    } finally {
      pending.current = false; setSaving(false);
    }
  };
  return <Drawer open title="New celebration event" onClose={onClose} busy={saving}
    isDirty={Boolean(title || selected.length || type !== 'showroom_event' || eventDate !== businessDate() || branchId !== initialBranch)}
    discardTitle="Discard this event?" discardMessage="The event and its guest list have not been saved."
    footer={({ requestClose }) => <>
      <Button variant="ghost" label="Cancel" disabled={saving} onClick={requestClose} />
      <Button label="Create event" loading={saving} disabled={!ready || saving} onClick={save} />
    </>}>
    <div className="ax-focus-form">
      <SelectField label="Showroom" value={branchId} options={showrooms} onChange={changeBranch} disabled={saving} />
      <SelectField label="Event type" value={type} options={types} onChange={setType} disabled={saving} />
      <TextField label="Event name" value={title} onChange={setTitle} maxLength={120} required disabled={saving} />
      <DateField label="Event date" value={eventDate} min={businessDate()} onChange={setEventDate} disabled={saving} />
      <SearchField label="Search ERP customers" placeholder="Customer name or code" value={query} onChange={setQuery} maxLength={100} disabled={!branchId || saving} />
      <MultiSelect label="Invited customers" placeholder="Choose guests" values={selected.map((guest) => guest.value)}
        options={[...choices.values()]} onChange={(ids) => setSelected(ids.map((id) => choices.get(id)))}
        disabled={!choices.size || saving}
        error={selected.length > 1000 ? 'Choose up to 1,000 guests.' : undefined}
        help={selected.length ? `${selected.length} selected` : 'Search with at least two characters to choose guests.'} />
      {searching && matches.loading && <p role="status" className="ax-list-meta">Finding customers…</p>}
      {searching && matches.error && <Banner tone="danger" title="Customer search could not load" action={<Button label="Retry" onClick={matches.refetch} />} />}
      {searching && matches.data && !matches.data.rows?.length && <p role="status" className="ax-list-meta">No eligible customers found in this showroom.</p>}
      {error && <Banner tone="danger" title={error} />}
    </div>
  </Drawer>;
}

function InvitedGuests({ event, onClose }) {
  const [page, setPage] = useState(1);
  const guests = useApiQuery(['crm', 'invited-guests', event.id, page],
    ({ signal }) => celebrationsApi.invitedGuests(event.id, page, { signal }));
  const data = guests.data;
  return <Drawer open title={event.title} sub={[event.branchCode, event.eventDate].join(' · ')} onClose={onClose}>
    <Section title="Invited customers" loading={guests.loading} error={guests.error} onRetry={guests.refetch}
      empty={Boolean(data && !data.rows?.length)} emptyTitle="No invited customers">
      {data?.rows?.length > 0 && <>
        <RecordList items={data.rows.map((guest) => ({
          id: guest.id, title: guest.name || guest.customerCode, meta: guest.customerCode,
          facts: [{ k: 'Assigned RSO', v: guest.rsoName || 'No current assignment' }]
        }))} />
        <Pager page={data.page} pages={data.pages} records={data.total} onGo={setPage} />
      </>}
    </Section>
  </Drawer>;
}

export function ShowroomEvents({ showrooms, currentBranch, newRequestKey }) {
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [guestList, setGuestList] = useState(null);
  const [page, setPage] = useState(1);
  useEffect(() => {setPage(1);}, [currentBranch]);
  const events = useApiQuery(['crm', 'celebration-events', currentBranch, page],
    ({ signal }) => celebrationsApi.events({ branchId: currentBranch, page }, { signal }), { enabled: open, retry: 0 });
  const data = events.data;
  const onSaved = () => {
    setCreating(false); setOpen(true); setPage(1);
    for (const key of ['celebration-events', 'celebrations', 'work-queue']) queryClient.invalidateQueries({ queryKey: ['crm', key] });
    toast.success('Event and guest list saved.');
  };
  return <>
    <Section id="showroom-events" title="Showroom events" open={open} onOpenChange={setOpen}
      actions={<Button label="New event" size="sm" onClick={() => setCreating(true)} />}
      loading={open && events.loading} error={events.error} errorTitle="Events could not load" onRetry={events.refetch}
      empty={Boolean(data && !data.rows?.length)} emptyTitle="No showroom events" emptyMessage="Create an event to assign guest calls to their RSOs.">
      {data?.rows?.length > 0 && <>
        <RecordList items={data.rows.map((event) => ({
          id: String(event.id), title: event.title, meta: [typeLabel(event.type), event.branchCode].filter(Boolean).join(' · '),
          figure: event.eventDate, facts: [{ k: 'Invited customers', v: String(event.guestCount) }],
          actions: <Button label="View guest list" variant="secondary" size="sm" onClick={() => setGuestList(event)} />
        }))} />
        <Pager page={data.page} pages={data.pages} records={data.total} onGo={setPage} />
      </>}
    </Section>
    {creating && <EventForm showrooms={showrooms} initialBranch={currentBranch || (showrooms.length === 1 ? showrooms[0].value : '')}
      newRequestKey={newRequestKey} onSaved={onSaved} onClose={() => setCreating(false)} />}
    {guestList && <InvitedGuests event={guestList} onClose={() => setGuestList(null)} />}
  </>;
}
