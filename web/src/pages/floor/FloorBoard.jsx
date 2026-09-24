import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useAuth } from '../../context/AuthContext.jsx';
import { api } from '../../api/client.js';
import { useRealTimeEvents } from '../../realtime/useRealTimeEvents.js';
import { linkableMobile, mobileReachabilityError } from '../../utils/mobileIdentity.js';
import { mergePresent, presentDirty, askedBusy, shownIn, staysOnFloor } from './presentEdits.js';
import { arrivingHandLine, closeLine, elapsedLabel, freeAskLine, gateWaitLine, personalAskPhrase, sendBackLine, waitBehindLine, walkingSentence, willNotWaitLine } from './walkingSentence.js';
import { Button } from '../../anvatrix/Button.jsx';
import { PageHeader, Section, Surface } from '../../anvatrix/Chrome.jsx';
import { Banner } from '../../anvatrix/Data.jsx';
import { SelectField, TextField } from '../../anvatrix/Fields.jsx';
import { useMedia, useShellPhoneAction } from '../../anvatrix/theme.js';

const CLOSERS = ['floor_manager', 'manager', 'branch_manager', 'admin', 'super_admin'];

const when = (value) => value ?
new Date(value).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) :
'';

const messageOf = (error, fallback) => error?.response?.data?.message || fallback;

const floorBranchKey = (accountId) => `sunaar.floor.showroom.${accountId || ''}`;

const storedShowroom = (accountId, rows) => {
  let id = '';
  try { id = localStorage.getItem(floorBranchKey(accountId)) || ''; } catch { id = ''; }
  return (rows || []).some((row) => String(row.id) === id) ? id : '';
};

const rememberShowroom = (accountId, id) => {
  try {
    const key = floorBranchKey(accountId);
    if (!id) localStorage.removeItem(key);
    else localStorage.setItem(key, String(id));
  } catch { /* private browsing can refuse storage */ }
};

const noteReady = (note) => Boolean(String(note?.name || '').trim() && linkableMobile(note?.mobile));

const rosterIds = (board, present) => {
  const locked = (board?.people || []).filter(staysOnFloor).map((person) => person.id);
  return [...new Set([...present, ...locked])];
};

const mobileError = (value) => String(value || '').trim() ? mobileReachabilityError(value) : '';

const openedDay = (value) => value ?
new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value)) :
'';

const formOpenSince = (person) => person?.attending?.openedAt || (
person?.away ? person.awaySince || person.openSince : null);

const tokenLine = (visit, when, boardDate, people) => {
  const parts = [`Token ${visit.token}`];
  if (visit.status === 'void') parts.push('sent back');else
  if (visit.status === 'waiting_gate') parts.push(visit.sendBackFromName ? 'sent back, waiting at the gate' : 'waiting at the gate');else
  if (visit.status === 'waiting_personal') parts.push(`waiting for ${visit.requestedName || 'the RSO they asked for'}`);else
  if (visit.kind === 'personal' && visit.consent) parts.push(`asked for ${visit.requestedName || 'someone'}, customer did not wait`);else
  if (personalAskPhrase(visit, people)) parts.push(personalAskPhrase(visit, people));else
  parts.push(visit.kind === 'personal' ? 'personal' : 'walking');
  if (visit.status === 'void') {
    if (visit.assignedName) parts.push(`was with ${visit.assignedName}`);
  } else if (visit.assignedName && visit.status !== 'waiting_gate' && visit.status !== 'waiting_personal') {
    parts.push(visit.assignedName);
  }
  if (visit.status === 'attending' && visit.kind === 'walking' && visit.empty === false) parts.push('form started');
  if (visit.sendBackFromName) parts.push(`taken from ${visit.sendBackFromName}`);
  if (visit.skippedName) parts.push(`skipped ${visit.skippedName}`);
  if (visit.closeReason) parts.push(`${visit.closedByName || 'A manager'} · ${visit.closeReason}${visit.closedAt ? ` · ${when(visit.closedAt)}` : ''}`);
  if (visit.status !== 'closed' && visit.status !== 'void' && boardDate && openedDay(visit.openedAt) && openedDay(visit.openedAt) !== boardDate) {
    parts.push(`open since ${when(visit.openedAt)}`);
  }
  return parts.join(' · ');
};

export const FloorBoard = () => {
  const { user } = useAuth();
  const accountId = user?.sub ?? user?.id;
  const canClose = CLOSERS.includes(user?.role);
  const phone = useMedia('(max-width: 904px)');
  const setPhoneAction = useShellPhoneAction();
  const [showrooms, setShowrooms] = useState([]);
  const [branchId, setBranchId] = useState('');
  const [board, setBoard] = useState(null);
  const [present, setPresent] = useState([]);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState('');
  const [note, setNote] = useState({ name: '', mobile: '' });
  const [reason, setReason] = useState('');
  const [closingId, setClosingId] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const [showroomReload, setShowroomReload] = useState(0);
  const savedPresent = useRef(null);
  const loadTicket = useRef(0);
  const runLock = useRef(false);
  const branchRef = useRef('');
  branchRef.current = branchId;

  const takeBoard = (data, keepEdits, snapshot) => {
    const serverPresent = (data.people || []).filter((person) => person.present).map((person) => person.id);
    const baseline = snapshot === undefined ? savedPresent.current : snapshot;
    savedPresent.current = serverPresent;
    setBoard(data);
    setPresent((current) => mergePresent(current, serverPresent, baseline, keepEdits));
    setStatus('ready');
  };

  useEffect(() => {
    let gone = false;
    if (showroomReload) {
      setStatus('loading');
      setError('');
    }
    api.get('/floor/showrooms').then(({ data }) => {
      if (gone) return;
      const rows = data.showrooms || [];
      setShowrooms(rows);
      if (rows.length === 1) setBranchId(String(rows[0].id));
      else {
        const remembered = storedShowroom(accountId, rows);
        if (remembered) setBranchId(remembered);
      }
      setStatus(rows.length ? 'ready' : 'empty');
    }).catch((err) => {
      if (gone) return;
      setError(messageOf(err, 'The showrooms could not be loaded.'));
      setStatus('error');
    });
    return () => {gone = true;};
  }, [showroomReload, accountId]);

  const loadBoard = useCallback(async (id, keepEdits) => {
    if (!id) return;
    const ticket = ++loadTicket.current;
    if (!keepEdits) {
      setStatus('loading');
      setError('');
    }
    try {
      const { data } = await api.get('/floor/board', { params: { branch_id: id } });
      if (ticket !== loadTicket.current) return;
      takeBoard(data, keepEdits);
    } catch (err) {
      if (ticket !== loadTicket.current) return;
      setError(messageOf(err, 'The floor could not be loaded.'));
      if (!keepEdits) setStatus('error');
    }
  }, []);

  useEffect(() => {
    savedPresent.current = null;
    setBoard(null);
    setPresent([]);
    setAsked('');
    setNote({ name: '', mobile: '' });
    setReason('');
    setClosingId('');
    if (branchId) loadBoard(branchId, false);
  }, [branchId, loadBoard]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);

  const onLive = useCallback((event) => {
    if (!branchId || Number(event?.payload?.branch_id) !== Number(branchId)) return;
    loadBoard(branchId, true);
  }, [branchId, loadBoard]);
  useRealTimeEvents('floor.board', onLive);

  const run = async (path, body) => {
    if (runLock.current) return;
    runLock.current = true;
    const snapshot = [...present];
    const forBranch = branchRef.current;
    setBusy(true);
    setError('');
    try {
      const { data } = await api.post(path, { branch_id: Number(forBranch), ...body });
      if (String(forBranch) !== String(branchRef.current)) return;
      if (data?.branchId != null && String(data.branchId) !== String(branchRef.current)) return;
      loadTicket.current += 1;
      takeBoard(data, true, snapshot);
      if (path === '/floor/exception-close') {
        setClosingId('');
        setReason('');
      }
      if (path === '/floor/note') setNote({ name: '', mobile: '' });
    } catch (err) {
      setError(messageOf(err, 'That could not be saved.'));
      if (path === '/floor/roster') setPresent([...(savedPresent.current || [])]);
    } finally {
      runLock.current = false;
      setBusy(false);
    }
  };

  const retryLoad = () => {
    if (branchId) loadBoard(branchId, false);
    else setShowroomReload((current) => current + 1);
  };

  const askedPerson = (board?.people || []).find((person) => String(person.id) === String(asked));
  const skipLine = walkingSentence(board);
  const dirty = presentDirty(board?.people, present);
  const offerGive = Boolean(board?.giveEnabled) && !dirty;
  const offerWait = Boolean(board?.waiting) && !dirty;
  const arrivingLine = board && dirty ? arrivingHandLine(board, present) : '';
  const gateLine = board && offerWait ? gateWaitLine(board) : '';

  const floorGive = board ? (
    <>
      <div className="floor-give-notes">
        <p className="floor-note">{dirty ? 'Save who is in before giving a walking.' : board.rosterMarked ? skipLine : 'Mark who is in before giving a walking.'}</p>
        {arrivingLine ? <p className="floor-note">{arrivingLine}</p> : null}
        {gateLine ? <p className="floor-note">{gateLine}</p> : null}
      </div>
      {offerGive ?
        <Button block loading={busy} onClick={() => run('/floor/give')}>Give this walking</Button>
        : null}
      {offerWait ?
        <Button block loading={busy} onClick={() => run('/floor/queue')}>Customer is waiting</Button>
        : null}
      {!offerGive && !offerWait ?
        <Button block loading={busy} disabled={!board.people.length} onClick={() => run('/floor/roster', { present_ids: rosterIds(board, present) })}>Save who is in</Button>
        : null}
    </>
  ) : null;

  useLayoutEffect(() => {
    if (!setPhoneAction) return undefined;
    if (phone && floorGive) {
      setPhoneAction(
        <div className="floor-give" aria-label="Floor action">{floorGive}</div>,
      );
    } else {
      setPhoneAction(null);
    }
    return () => setPhoneAction(null);
  }, [
    setPhoneAction,
    phone,
    board,
    dirty,
    offerGive,
    offerWait,
    busy,
    skipLine,
    arrivingLine,
    gateLine,
    present,
  ]);

  return (
    <Surface className="floor-board" themeControl={false}>
            <PageHeader
              title="Floor"
              subtitle="Who is in, and who receives this walking."
            />
            {status === 'loading' && !board && <Banner title="Floor" body="Loading the floor." />}
            {status === 'empty' && <Banner title="Floor" body="No active showroom is assigned." />}
            {status === 'error' &&
                <Banner
                    tone="danger"
                    title="Floor"
                    body={error || 'The floor could not be loaded. Try again.'}
                    action={<Button label="Try again" variant="secondary" size="sm" onClick={retryLoad} />}
                />
            }
            {status !== 'error' && error && <Banner tone="danger" title="Floor" body={error} />}
            {showrooms.length > 1 && !branchId && status === 'ready' &&
                <Banner title="Floor" body="Choose a showroom to open its floor." />
            }
            {showrooms.length > 1 &&
      <SelectField
        label="Showroom"

        value={branchId}
        options={showrooms.map((row) => ({ value: String(row.id), label: `${row.code} · ${row.name}` }))}
        onChange={(value) => {
          const id = String(value || '');
          setBranchId(id);
          rememberShowroom(accountId, id);
        }}
        placeholder="Choose a showroom" />

      }
            {board &&
      <>
                    {!phone &&
                    <section className="floor-action" aria-label="Floor action">
                        {floorGive}
                    </section>
                    }

                    <Section title="Who is in" ariaLabel="Who is in">
                        {!board.people.length && <Banner title="Who is in" body="No active RSO is assigned to this showroom." />}
                        {board.people.map((person) => {
            const locked = staysOnFloor(person);
            const on = shownIn(person, present);
            return (
              <div className="floor-row" key={person.id}>
                                    <span>{person.name} · {person.empCode} · {person.walkingCount} today{person.away ? ' · with a customer at another showroom' : ''}{person.held ? ' · asked for, customer did not wait' : ''}{!person.away && person.waitingElsewhere ? ` · customer waiting at another showroom${person.waitingElsewhereToken ? ` · token ${person.waitingElsewhereToken}` : ''}${person.waitingElsewhereSince ? ` · since ${when(person.waitingElsewhereSince)}` : ''}` : ''}{!person.away && !person.attending && person.waitingToken ? ` · customer waiting · token ${person.waitingToken}${person.waitingSince ? ` · since ${when(person.waitingSince)}` : ''}` : ''}{formOpenSince(person) ? ` · open since ${when(formOpenSince(person))}` : ''}</span>
                                    <Button
                  variant={on ? 'secondary' : 'ghost'}
                  aria-pressed={on}
                  aria-label={`${person.name} is ${on ? 'in' : 'out'}`}
                  disabled={busy || locked}
                  onClick={() => setPresent((current) => on ? current.filter((id) => id !== person.id) : [...current, person.id])}>
                  
                                        {on ? 'In' : 'Out'}
                                    </Button>
                                </div>);

          })}
                    </Section>

                    <Section title="Asked for someone" ariaLabel="Personal">
                        <SelectField
            label="RSO"
            value={asked}
            options={(board.people || []).map((person) => ({ value: String(person.id), label: person.name }))}
            onChange={(value) => setAsked(String(value || ''))}
            placeholder="Who did they ask for?" />
          
                        {(dirty || !board.rosterMarked) && <p className="floor-note">{dirty ? 'Save who is in before handing over a customer.' : 'Mark who is in before handing over a customer.'}</p>}
                        {askedPerson && !shownIn(askedPerson, present) &&
          <>
                                <div className="floor-choice">
                                    <Button variant="secondary" loading={busy} disabled={!board.rosterMarked || dirty || !board.receiver} onClick={() => run('/floor/personal', { employee_id: askedPerson.id, choice: 'absent_other' })}>They will see someone else</Button>
                                </div>
                                {board.rosterMarked && !dirty && !board.receiver && <p className="floor-note">No RSO is free to see them.</p>}
                                {board.rosterMarked && !dirty && board.receiver && <p className="floor-note">They will see {board.receiver.name}. Personal. The walking pointer stays.</p>}
                                <TextField label="Customer name" required value={note.name} onChange={(value) => setNote((current) => ({ ...current, name: value }))} />
                                <TextField label="Mobile" required inputMode="numeric" value={note.mobile} error={mobileError(note.mobile)} onChange={(value) => setNote((current) => ({ ...current, mobile: value }))} />
                                <Button variant="secondary" loading={busy} disabled={!board.rosterMarked || dirty || !noteReady(note)} onClick={() => {if (board.rosterMarked && !dirty && noteReady(note)) run('/floor/note', { requested_employee_id: askedPerson.id, customer_name: note.name, customer_mobile: note.mobile });}}>They left</Button>
                            </>
          }
                        {askedPerson && shownIn(askedPerson, present) && !askedBusy(askedPerson) &&
          <>
                                {board.rosterMarked && !dirty && freeAskLine(askedPerson) &&
              <p className="floor-note">{freeAskLine(askedPerson)}</p>
              }
                                <Button variant="secondary" loading={busy} disabled={!board.rosterMarked || dirty} onClick={() => run('/floor/personal', { employee_id: askedPerson.id, choice: 'named' })}>This customer asked for them</Button>
                            </>
          }
                        {askedPerson && shownIn(askedPerson, present) && askedBusy(askedPerson) &&
          <>
                                {board.rosterMarked && !dirty && waitBehindLine(board, askedPerson) &&
            <p className="floor-note">{waitBehindLine(board, askedPerson)}</p>
            }
                                <div className="floor-choice">
                                <Button variant="secondary" loading={busy} disabled={!board.rosterMarked || dirty} onClick={() => run('/floor/personal', { employee_id: askedPerson.id, choice: 'wait' })}>They will wait</Button>
                                {(askedPerson.attending || askedPerson.away) &&
              <Button variant="secondary" loading={busy} disabled={!board.rosterMarked || dirty || !board.receiver} onClick={() => run('/floor/personal', { employee_id: askedPerson.id, choice: 'switch' })}>They will not wait</Button>
              }
                            </div>
                            </>
          }
                        {askedPerson && shownIn(askedPerson, present) && askedBusy(askedPerson) && (askedPerson.attending || askedPerson.away) && board.rosterMarked && !dirty && !board.receiver &&
          <p className="floor-note">No RSO is free to see them.</p>
          }
                        {askedPerson && shownIn(askedPerson, present) && askedBusy(askedPerson) && (askedPerson.attending || askedPerson.away) && board.rosterMarked && !dirty && willNotWaitLine(board.receiver?.name) &&
          <p className="floor-note">{willNotWaitLine(board.receiver.name)}</p>
          }
                    </Section>

                    <Section title="Attending" ariaLabel="Attending">
                        {board.people.filter((person) => person.attending || person.away).map((person) => {
            if (person.attending) {
              return (
                <div className="floor-row" key={person.id}>
                                        <span>{person.name} · token {person.attending.token} · {elapsedLabel(person.attending.openedAt, now)} · since {when(person.attending.openedAt)}</span>
                                    </div>);

            }
            const since = person.awaySince || person.openSince;
            return (
              <div className="floor-row" key={person.id}>
                                    <span>{person.name} · with a customer at another showroom{person.awayToken ? ` · token ${person.awayToken}` : ''} · {elapsedLabel(since, now)} · since {when(since)}</span>
                                </div>);

          })}
                        {board.visits.filter((visit) => visit.status === 'attending' && !board.people.some((person) => person.attending?.id === visit.id)).map((visit) =>
          <div className="floor-row" key={visit.id}>
                                <span>{visit.assignedName || 'An RSO'} · token {visit.token} · {elapsedLabel(visit.openedAt, now)} · since {when(visit.openedAt)}</span>
                            </div>
          )}
                        {!board.people.some((person) => person.attending || person.away) && !board.visits.some((visit) => visit.status === 'attending') && <Banner title="Attending" body="Nobody is with a customer." />}
                        {board.queue.map((item, index) =>
          <p className="floor-note" key={item.id}>{index === 0 && offerGive ? 'This walking' : 'Waiting at the gate'} · token {item.token} · since {when(item.openedAt)}</p>
          )}
                    </Section>

                    <Section title="Today" ariaLabel="Today">
                        {board.visits.map((visit) =>
          <div key={visit.id}>
                                <div className="floor-row">
                                    <span>{tokenLine(visit, when, board.date, board.people)}</span>
                                    {visit.status === 'attending' && visit.kind === 'walking' && visit.empty && visit.id === board.lastVisitId &&
              <Button variant="secondary" loading={busy} disabled={dirty} aria-label={`Send back token ${visit.token}`} onClick={() => {if (!dirty) run('/floor/send-back', { visit_id: visit.id });}}>Send back</Button>
              }
                                    {canClose && visit.status === 'attending' &&
              <Button variant="ghost" loading={busy} aria-label={`Close incomplete token ${visit.token}`} onClick={() => {setReason('');setClosingId(String(visit.id));}}>Close incomplete</Button>
              }
                                </div>
                                {sendBackLine(board, visit) && <p className="floor-note">{dirty ? 'Save who is in before sending this back.' : sendBackLine(board, visit)}</p>}
                                {canClose && closeLine(board, visit) && <p className="floor-note">{closeLine(board, visit)}</p>}
                                {closingId === String(visit.id) && visit.status === 'attending' &&
            <>
                                        <TextField label={`Why token ${visit.token} is being closed`} required value={reason} onChange={(value) => setReason(value)} />
                                        <Button variant="secondary" loading={busy} disabled={!String(reason || '').trim()} onClick={() => {if (String(reason || '').trim()) run('/floor/exception-close', { visit_id: visit.id, reason });}}>Close and record why</Button>
                                    </>
            }
                            </div>
          )}
                        {!board.visits.length && <Banner title="Today" body="No tokens yet today." />}
                        {board.notes.map((item) =>
          <p className="floor-note" key={item.id}>{item.customerName} · {item.customerMobile} asked for {item.requestedName} and left. {item.recordedByName}, {when(item.recordedAt)}.</p>
          )}
                    </Section>
                </>
      }
        </Surface>);

};

export default FloorBoard;