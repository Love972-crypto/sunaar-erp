import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useAuth } from '../../context/AuthContext.jsx';
import { api } from '../../api/client.js';
import { useRealTimeEvents } from '../../realtime/useRealTimeEvents.js';
import { linkableMobile, mobileReachabilityError } from '../../utils/mobileIdentity.js';
import {
  askedBusy, failedLoadStatus, floorMark, mergePresent, rosterDirty, savedOff, shownIn, shownOff, staysOnFloor,
} from './presentEdits.js';
import { arrivingHandLine, closeLine, elapsedLabel, freeAskLine, gateWaitLine, personalAskPhrase, sendBackLine, waitBehindLine, walkingSentence, willNotWaitLine } from './walkingSentence.js';
import { Badge, Button } from '../../anvatrix/Button.jsx';
import { PageHeader, Section, Surface } from '../../anvatrix/Chrome.jsx';
import { Banner, SkeletonRows, Stat } from '../../anvatrix/Data.jsx';
import { SelectField, TextField } from '../../anvatrix/Fields.jsx';
import { MISSING } from '../../anvatrix/format.js';
import { useMedia, useShellPhoneAction } from '../../anvatrix/theme.js';

const CLOSERS = ['floor_manager', 'manager', 'branch_manager', 'admin', 'super_admin'];

/* The three marks for today. "No walking": on the floor, skipped by the
   walking order, still handed a customer who asks for them by name. */
const MARKS = [
  { value: 'in', label: 'In' },
  { value: 'no_walking', label: 'No walking' },
  { value: 'out', label: 'Out' },
];

const when = (value) => value ?
new Date(value).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) :
'';

const clock = (value) => value ?
new Date(value).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' }) :
'';

/* Board date is the Kolkata business day, YYYY-MM-DD. Noon UTC keeps it on that day. */
const dayLabel = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return '';
  return new Date(`${value}T12:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
};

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

const TOKEN_STATE = {
  attending: { label: 'Open', tone: 'info' },
  waiting_gate: { label: 'At the gate', tone: 'warning' },
  waiting_personal: { label: 'Waiting', tone: 'warning' },
  closed: { label: 'Closed', tone: 'success' },
  void: { label: 'Sent back', tone: 'neutral' },
};

/* What the row says about an RSO right now, as chips. Every chip is a fact
   the board sent; nothing is inferred. */
const personChips = (person) => {
  const chips = [];
  if (person.attending) chips.push({ key: 'with', tone: 'info', label: `With customer · token ${person.attending.token}` });
  if (person.away) chips.push({ key: 'away', tone: 'info', label: `At another showroom${person.awayToken ? ` · token ${person.awayToken}` : ''}` });
  if (!person.away && !person.attending && person.waitingToken) chips.push({ key: 'wait', tone: 'warning', label: `Customer waiting · token ${person.waitingToken}` });
  if (!person.away && person.waitingElsewhere) chips.push({ key: 'elsewhere', tone: 'warning', label: `Customer waiting at another showroom${person.waitingElsewhereToken ? ` · token ${person.waitingElsewhereToken}` : ''}` });
  if (person.held) chips.push({ key: 'held', tone: 'neutral', label: 'Asked for, customer did not wait' });
  if (person.noWalking) chips.push({ key: 'nowalk', tone: 'warning', label: 'No walking · today' });
  if (person.walkingBand) {
    const by = person.walkingBand.setByName ? ` · by ${person.walkingBand.setByName}` : '';
    const since = person.walkingBand.setAt ? ` · since ${when(person.walkingBand.setAt)}` : '';
    chips.push({ key: 'band', tone: 'danger', label: `Walking band${by}${since}` });
  }
  return chips;
};

/* Where the asked-for RSO is, in one word for the panel. */
const askState = (person, present) => {
  if (!person) return null;
  if (!shownIn(person, present)) return { tone: 'neutral', label: 'Not in' };
  if (askedBusy(person)) return { tone: 'warning', label: person.attending || person.away ? 'With a customer' : 'Busy' };
  return { tone: 'success', label: 'Free' };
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
  const [off, setOff] = useState([]);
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
  const savedOffIds = useRef(null);
  const loadTicket = useRef(0);
  const loadError = useRef('');
  const runLock = useRef(false);
  const branchRef = useRef('');
  const boardRef = useRef(null);
  const askRef = useRef(null);
  branchRef.current = branchId;
  boardRef.current = board;

  const takeBoard = (data, keepEdits, snapshot, snapshotOff) => {
    const serverPresent = (data.people || []).filter((person) => person.present).map((person) => person.id);
    const serverOff = savedOff(data.people);
    const baseline = snapshot === undefined ? savedPresent.current : snapshot;
    const baselineOff = snapshotOff === undefined ? savedOffIds.current : snapshotOff;
    savedPresent.current = serverPresent;
    savedOffIds.current = serverOff;
    setBoard(data);
    setPresent((current) => mergePresent(current, serverPresent, baseline, keepEdits));
    setOff((current) => mergePresent(current, serverOff, baselineOff, keepEdits));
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

  /* A live refresh (keepEdits) that fails over a board already on screen
     keeps that board and says why. With no board yet, any failed load is
     the page's error with Try again: it must never stay on "Loading". */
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
      if (loadError.current) {
        const stale = loadError.current;
        loadError.current = '';
        setError((current) => current === stale ? '' : current);
      }
    } catch (err) {
      if (ticket !== loadTicket.current) return;
      const message = messageOf(err, 'The floor could not be loaded.');
      loadError.current = message;
      setError(message);
      const next = failedLoadStatus(keepEdits, Boolean(boardRef.current));
      if (next) setStatus(next);
    }
  }, []);

  useEffect(() => {
    savedPresent.current = null;
    savedOffIds.current = null;
    setBoard(null);
    boardRef.current = null;
    setPresent([]);
    setOff([]);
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
    const snapshotOff = [...off];
    const forBranch = branchRef.current;
    setBusy(true);
    setError('');
    loadError.current = '';
    try {
      const { data } = await api.post(path, { branch_id: Number(forBranch), ...body });
      if (String(forBranch) !== String(branchRef.current)) return;
      if (data?.branchId != null && String(data.branchId) !== String(branchRef.current)) return;
      loadTicket.current += 1;
      takeBoard(data, true, snapshot, snapshotOff);
      if (path === '/floor/exception-close') {
        setClosingId('');
        setReason('');
      }
      if (path === '/floor/note') setNote({ name: '', mobile: '' });
      /* The panel would otherwise flip to that RSO's next choices under the
         same finger. A busy gate taps twice. */
      if (path === '/floor/personal' || path === '/floor/note') setAsked('');
    } catch (err) {
      setError(messageOf(err, 'That could not be saved.'));
      if (path === '/floor/roster') {
        setPresent([...(savedPresent.current || [])]);
        setOff([...(savedOffIds.current || [])]);
      }
    } finally {
      runLock.current = false;
      setBusy(false);
    }
  };

  const retryLoad = () => {
    if (branchId) loadBoard(branchId, false);
    else setShowroomReload((current) => current + 1);
  };

  const setMark = (personId, mark) => {
    setPresent((current) => {
      const rest = current.filter((id) => id !== personId);
      return mark === 'out' ? rest : [...rest, personId];
    });
    setOff((current) => {
      const rest = current.filter((id) => id !== personId);
      return mark === 'no_walking' ? [...rest, personId] : rest;
    });
  };

  const pickAsked = (personId) => {
    setAsked(String(personId));
    const panel = askRef.current;
    if (panel && typeof panel.scrollIntoView === 'function') panel.scrollIntoView({ block: 'nearest' });
  };

  const people = board?.people || [];
  const askedPerson = people.find((person) => String(person.id) === String(asked));
  const skipLine = walkingSentence(board);
  const dirty = rosterDirty(board?.people, present, off);
  const offerGive = Boolean(board?.giveEnabled) && !dirty;
  const offerWait = Boolean(board?.waiting) && !dirty;
  const arrivingLine = board && dirty ? arrivingHandLine(board, present) : '';
  const gateLine = board && offerWait ? gateWaitLine(board) : '';
  const showroom = showrooms.find((row) => String(row.id) === String(branchId));
  const nextName = !board ? '' :
  dirty ? 'Save who is in first' :
  !board.rosterMarked ? 'Floor not marked' :
  board.receiver ? board.receiver.name :
  board.noTaker ? 'Nobody taking walk-ins' :
  'Nobody free';

  const floorGive = board ? (
    <>
      <div className="floor-next">
        <span className="floor-next-label">Next walking</span>
        <span className="floor-next-name">{nextName}</span>
      </div>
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
        <Button block loading={busy} disabled={!board.people.length || (board.rosterMarked && !dirty)} onClick={() => run('/floor/roster', { present_ids: rosterIds(board, present), no_walking_ids: shownOff(board.people, present, off) })}>Save who is in</Button>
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
    off,
    nextName,
  ]);

  const attendingVisits = board ? board.visits.filter((visit) => visit.status === 'attending') : [];
  const waitingCount = board ? board.visits.filter((visit) => visit.status === 'waiting_gate' || visit.status === 'waiting_personal').length : 0;
  const takingWalkIns = people.filter((person) => person.present && !person.noWalking && !person.walkingBand).length;
  const walkingsToday = people.reduce((sum, person) => sum + (Number(person.walkingCount) || 0), 0);
  const notMarked = board && !board.rosterMarked ? MISSING.noData : undefined;

  const subtitle = board ?
  [showroom ? `${showroom.code} · ${showroom.name}` : '', dayLabel(board.date)].filter(Boolean).join(' · ') :
  'Who is in, and who receives this walking.';

  return (
    <Surface className="floor-board" themeControl={false}>
            <PageHeader
              title="Floor"
              subtitle={subtitle}
              secondary={showrooms.length > 1 ?
              <div className="floor-showroom">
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
              </div> :
              null} />

            {status === 'loading' && !board &&
      <div className="floor-loading" aria-busy="true">
                <p className="floor-note">Loading the floor.</p>
                <SkeletonRows count={4} />
            </div>
      }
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
            {board &&
      <>
                    {!phone &&
                    <section className="floor-action" aria-label="Floor action">
                        {floorGive}
                    </section>
                    }

                    <div className="floor-kpis" aria-label="Floor today" data-phone-tiles="">
                        <Stat label="In today" value={people.filter((person) => person.present).length} missing={notMarked} />
                        <Stat label="Taking walk-ins" value={takingWalkIns} missing={notMarked} />
                        <Stat label="With a customer" value={attendingVisits.length} />
                        <Stat label="Waiting" value={waitingCount} />
                        <Stat label="Walkings today" value={walkingsToday} />
                    </div>

                    <div className="floor-layout">
                        <div className="floor-main">
                            <Section
                              title="Who is in"
                              ariaLabel="Who is in"
                              sub="In, In · no walking, or Out for today. No walking skips the walking order; a customer who asks for them by name still reaches them.">
                                {!people.length && <Banner title="Who is in" body="No active RSO is assigned to this showroom." />}
                                <div className="floor-people" role="list">
                                {people.map((person) => {
                const locked = staysOnFloor(person);
                const mark = floorMark(person, present, off);
                const chips = personChips(person);
                const since = formOpenSince(person);
                return (
                  <div className="floor-person" role="listitem" key={person.id}>
                                        <div className="floor-person-who">
                                            <span className="floor-person-name">{person.name}</span>
                                            <span className="floor-person-meta">{person.empCode} · {person.walkingCount} {person.walkingCount === 1 ? 'walking' : 'walkings'} today{since ? ` · open since ${when(since)}` : ''}</span>
                                            {chips.length ?
                      <span className="floor-chips">
                                                    {chips.map((chip) => <Badge key={chip.key} tone={chip.tone} label={chip.label} />)}
                                                </span> :
                      null}
                                        </div>
                                        <div className="floor-person-actions">
                                            <div className="ax-segmented floor-mark" role="radiogroup" aria-label={`${person.name} today`}>
                                                {MARKS.map((item) =>
                        <button
                          key={item.value}
                          type="button"
                          role="radio"
                          className="ax-segment"
                          aria-checked={mark === item.value}
                          disabled={busy || locked && item.value === 'out'}
                          onClick={() => setMark(person.id, item.value)}>
                                                        {item.label}
                                                    </button>
                        )}
                                            </div>
                                            <Button variant="ghost" size="sm" aria-label={`${person.name} was asked for`} onClick={() => pickAsked(person.id)}>Asked for</Button>
                                            {canClose &&
                      <Button
                        variant="ghost"
                        size="sm"
                        loading={busy}
                        aria-label={person.walkingBand ? `Remove walking band for ${person.name}` : `Walking band for ${person.name}`}
                        onClick={() => run('/floor/walking-band', { employee_id: person.id, band: !person.walkingBand })}>
                                                    {person.walkingBand ? 'Remove band' : 'Walking band'}
                                                </Button>
                      }
                                        </div>
                                    </div>);

              })}
                                </div>
                                {canClose && people.length > 0 &&
              <p className="floor-note">Walking band keeps an RSO off walkings at this showroom every day until a manager removes it. Customers who ask for them by name still reach them.</p>
              }
                            </Section>
                        </div>

                        <div className="floor-side">
                            <div ref={askRef}>
                            <Section title="Asked for someone" ariaLabel="Personal" sub="A customer who asks for an RSO by name. Personal: the walking order stays.">
                                <SelectField
                label="RSO"
                value={asked}
                options={people.map((person) => ({ value: String(person.id), label: person.name }))}
                onChange={(value) => setAsked(String(value || ''))}
                placeholder="Who did they ask for?" />

                                {askedPerson &&
              <p className="floor-ask-state">
                                        <Badge tone={askState(askedPerson, present).tone} label={askState(askedPerson, present).label} />
                                        {askedPerson.noWalking || askedPerson.walkingBand ?
                <span className="floor-note">{askedPerson.walkingBand ? 'Walking band' : 'No walking today'}: an asked-for customer still goes to them.</span> :
                null}
                                    </p>
              }
                                {(dirty || !board.rosterMarked) && <p className="floor-note">{dirty ? 'Save who is in before handing over a customer.' : 'Mark who is in before handing over a customer.'}</p>}
                                {askedPerson && !shownIn(askedPerson, present) &&
              <>
                                        <div className="floor-choice">
                                            <Button variant="secondary" loading={busy} disabled={!board.rosterMarked || dirty || !board.receiver} onClick={() => run('/floor/personal', { employee_id: askedPerson.id, choice: 'absent_other' })}>They will see someone else</Button>
                                        </div>
                                        {board.rosterMarked && !dirty && !board.receiver && <p className="floor-note">{board.noTaker ? 'No RSO in today is taking walk-ins, so nobody else can see them.' : 'No RSO is free to see them.'}</p>}
                                        {board.rosterMarked && !dirty && board.receiver && <p className="floor-note">They will see {board.receiver.name}. Personal. The walking pointer stays.</p>}
                                        <p className="floor-note">Or, if they left, write who they were:</p>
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
              <p className="floor-note">{board.noTaker ? 'No RSO in today is taking walk-ins, so nobody else can see them.' : 'No RSO is free to see them.'}</p>
              }
                                {askedPerson && shownIn(askedPerson, present) && askedBusy(askedPerson) && (askedPerson.attending || askedPerson.away) && board.rosterMarked && !dirty && willNotWaitLine(board.receiver?.name) &&
              <p className="floor-note">{willNotWaitLine(board.receiver.name)}</p>
              }
                            </Section>
                            </div>

                            <Section title="Attending" ariaLabel="Attending">
                                {people.filter((person) => person.attending || person.away).map((person) => {
                if (person.attending) {
                  return (
                    <div className="floor-row" key={person.id}>
                                                <span className="floor-person-name">{person.name}</span>
                                                <span className="floor-row-meta">Token {person.attending.token} · {elapsedLabel(person.attending.openedAt, now)} · since {when(person.attending.openedAt)}</span>
                                            </div>);

                }
                const since = person.awaySince || person.openSince;
                return (
                  <div className="floor-row" key={person.id}>
                                            <span className="floor-person-name">{person.name}</span>
                                            <span className="floor-row-meta">At another showroom{person.awayToken ? ` · token ${person.awayToken}` : ''} · {elapsedLabel(since, now)} · since {when(since)}</span>
                                        </div>);

              })}
                                {board.visits.filter((visit) => visit.status === 'attending' && !people.some((person) => person.attending?.id === visit.id)).map((visit) =>
              <div className="floor-row" key={visit.id}>
                                        <span className="floor-person-name">{visit.assignedName || 'An RSO'}</span>
                                        <span className="floor-row-meta">Token {visit.token} · {elapsedLabel(visit.openedAt, now)} · since {when(visit.openedAt)}</span>
                                    </div>
              )}
                                {!people.some((person) => person.attending || person.away) && !attendingVisits.length && <p className="floor-note">Nobody is with a customer.</p>}
                                {board.queue.map((item, index) =>
              <p className="floor-note" key={item.id}>{index === 0 && offerGive ? 'This walking' : 'Waiting at the gate'} · token {item.token} · since {when(item.openedAt)}</p>
              )}
                            </Section>
                        </div>
                    </div>

                    <Section title="Today" ariaLabel="Today">
                        {board.visits.length > 0 &&
          <table className="floor-table">
                            <thead>
                                <tr>
                                    <th scope="col">Time</th>
                                    <th scope="col">Token</th>
                                    <th scope="col">Status</th>
                                    <th scope="col"><span className="floor-sr">Actions</span></th>
                                </tr>
                            </thead>
                            <tbody>
                            {board.visits.map((visit) =>
              <tr key={visit.id}>
                                    <td className="floor-table-time">{clock(visit.openedAt)}</td>
                                    <td>
                                        <span className="floor-token-line">{tokenLine(visit, when, board.date, people)}</span>
                                        {sendBackLine(board, visit) && <p className="floor-note">{dirty ? 'Save who is in before sending this back.' : sendBackLine(board, visit)}</p>}
                                        {canClose && closeLine(board, visit) && <p className="floor-note">{closeLine(board, visit)}</p>}
                                        {closingId === String(visit.id) && visit.status === 'attending' &&
                  <div className="floor-close-form">
                                                <TextField label={`Why token ${visit.token} is being closed`} required value={reason} onChange={(value) => setReason(value)} />
                                                <Button variant="secondary" loading={busy} disabled={!String(reason || '').trim()} onClick={() => {if (String(reason || '').trim()) run('/floor/exception-close', { visit_id: visit.id, reason });}}>Close and record why</Button>
                                            </div>
                  }
                                    </td>
                                    <td>{TOKEN_STATE[visit.status] ? <Badge tone={TOKEN_STATE[visit.status].tone} label={TOKEN_STATE[visit.status].label} /> : null}</td>
                                    <td className="floor-table-actions">
                                        {visit.status === 'attending' && visit.kind === 'walking' && visit.empty && visit.id === board.lastVisitId &&
                  <Button variant="secondary" size="sm" loading={busy} disabled={dirty} aria-label={`Send back token ${visit.token}`} onClick={() => {if (!dirty) run('/floor/send-back', { visit_id: visit.id });}}>Send back</Button>
                  }
                                        {canClose && visit.status === 'attending' &&
                  <Button variant="ghost" size="sm" loading={busy} aria-label={`Close incomplete token ${visit.token}`} onClick={() => {setReason('');setClosingId(String(visit.id));}}>Close incomplete</Button>
                  }
                                    </td>
                                </tr>
              )}
                            </tbody>
                        </table>
          }
                        {!board.visits.length && <p className="floor-note">No tokens yet today.</p>}
                        {board.notes.length > 0 &&
          <div className="floor-left">
                            <h3 className="h3">Asked for someone and left</h3>
                            {board.notes.map((item) =>
            <p className="floor-note" key={item.id}>{item.customerName} · {item.customerMobile} asked for {item.requestedName} and left. {item.recordedByName}, {when(item.recordedAt)}.</p>
            )}
                        </div>
          }
                    </Section>
                </>
      }
        </Surface>);

};

export default FloorBoard;
