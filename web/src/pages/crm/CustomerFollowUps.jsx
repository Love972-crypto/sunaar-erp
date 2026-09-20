import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { crmApi } from '../../api/crm.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import {
    AppButton, AppDataTable, AppDatePicker, AppDropdown, AppFilterBar, AppInput, AppPagination, AppSearchBar, AppTextarea, KpiCard, MobileDataCard, PageContainer,
    ResponsiveGrid, SectionCard,
} from '../../components/shared/index.js';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { IconDownload, IconExternal, IconFunnel, IconLock, IconPhone, IconReceipt, IconRefresh } from '../../components/ui/Icons.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { downloadCsv, fetchAllPages, istTimestamp, toReportCsv } from '../../utils/csv.js';
import { customerCount, customerDate, customerMoney, customerMoneyExact, customerMoneyFull, customerStatus } from './components/customerDisplay.js';
import { useCustomerDraft } from './components/useCustomerDraft.js';
import './Customer360.css';

/* Every date and time on this page is India time. */
const BUSINESS_TIME_ZONE = 'Asia/Kolkata';
const LEASE_MINUTES = 30;
const BACKDATE_HOURS = 24;
const HOUR_MS = 3_600_000;

const STATE_LABELS = {
    active: 'Active queue', due_today: 'Due today', overdue: 'Overdue', thank_you: 'Thank-you calls', needs_review: 'Needs review', all: 'All states',
    open: 'Open', assigned: 'Assigned', in_progress: 'In progress', snoozed: 'Callback scheduled', completed: 'Completed', cancelled: 'Cancelled',
};
/* Follow-up call results, plus the celebration statuses an occasion task's
   calls carry (W11-02: celebration calls share this history). */
const OUTCOME_LABELS = {
    connected: 'Connected', interested: 'Interested', follow_up: 'Follow-up', not_interested: 'Not interested', issue_reported: 'Issue reported', resolved: 'Resolved',
    no_answer: 'No answer', busy: 'Busy', switched_off: 'Switched off', wrong_number: 'Wrong number', wished: 'Wished', wrong_date: 'Wrong DOB/DOA',
};
/* Step 1 of a call (owner decision, ninth batch, D-Calling-workspace-deskto-4
   and mobile-4): only whether the call got through (the server's
   CALL_REACH_RESULTS). Nothing is pre-selected and Save call log waits for a
   choice; step 2 (what the customer said) opens only for Connected. The older
   business codes stay in OUTCOME_LABELS for reading history. UNREACHED is the
   server's own set: those calls carry no disposition. */
const CALL_RESULTS = ['connected', 'no_answer', 'busy', 'switched_off', 'wrong_number'];
const UNREACHED = new Set(['no_answer', 'busy', 'switched_off', 'wrong_number']);
/* The server sends the configurable list with each task; this is the owner's standard list for a detail that has not loaded. */
const DEFAULT_DISPOSITIONS = [
    { value: 'satisfied', label: 'Satisfied' }, { value: 'interested_in_more', label: 'Interested in more' },
    { value: 'callback_requested', label: 'Callback requested' }, { value: 'visiting_showroom', label: 'Visiting showroom' },
    { value: 'kitty_payment_promised', label: 'Kitty payment promised' }, { value: 'issue_reported', label: 'Issue reported' },
    { value: 'not_interested', label: 'Not interested' }, { value: 'do_not_contact', label: 'Do not contact' },
];
const NEXT_ACTION_LABELS = { callback: 'Callback', showroom_visit: 'Showroom visit', share_catalogue: 'Share catalogue', no_further_action: 'No further action' };
/* Step 3 (owner decision, ninth batch): "Complete and schedule a callback"
   completes this task and creates a new linked callback task; "Hand over to
   someone else" moves the task (never the customer) to a team member of its
   showroom, with a reason. Left unchosen, the task stays open with the caller
   for another try. */
const NEXT_STATE_LABELS = { completed: 'Complete task', completed_callback: 'Complete and schedule a callback', handed_over: 'Hand over to someone else' };
const NEXT_STATES = Object.keys(NEXT_STATE_LABELS);
const DIRECTION_OPTIONS = [{ value: 'outbound', label: 'Outbound' }, { value: 'inbound', label: 'Inbound' }];
const SOURCE_LABELS = { manual: 'Manual', sale: 'Bill', kitty_account: 'Kitty account', occasion: 'Occasion', inactivity: 'Inactivity' };
const SCHEME_STATUS_LABELS = {
    pending: 'Pending', payment_promised: 'Payment promised', paid_resolved: 'Paid / resolved', follow_up: 'Follow-up',
    no_answer: 'No answer', busy: 'Busy', wrong_number: 'Wrong number', refused: 'Refused',
};
/* Names of the task-detail context parts the server may report as unavailable. */
const PART_LABELS = {
    other_active_tasks: 'Other open follow-ups', recent_customer_calls: 'Follow-up call remarks', recent_scheme_calls: 'Scheme calling remarks',
    kitty_accounts: 'Kitty accounts', billing: 'Bill figures', occasions: 'Birthday and anniversary dates',
};
const REMARK_PARTS = ['recent_customer_calls', 'recent_scheme_calls'];
/* Scheme calls record a call result and a customer outcome (W11-02); older
   rows read through the same mapping on the server. */
const SCHEME_RESULT_LABELS = { connected: 'Connected', no_answer: 'No answer', busy: 'Busy', switched_off: 'Switched off', wrong_number: 'Wrong number' };
const SCHEME_OUTCOME_LABELS = {
    payment_promised: 'Kitty payment promised', follow_up: 'Callback requested', paid_resolved: 'Paid / resolved',
    refused: 'Not interested', do_not_contact: 'Do not contact',
};
const schemeCallText = (event) => {
    const parts = [SCHEME_RESULT_LABELS[event.call_result], SCHEME_OUTCOME_LABELS[event.customer_outcome]].filter(Boolean);
    return parts.length ? parts.join(' · ') : SCHEME_STATUS_LABELS[event.call_status] || customerStatus(event.call_status);
};
const WORK_SOURCE_LABELS = { task: 'Follow-up task', scheme_callback: 'Kitty callback', occasion: 'Occasion' };
const WORK_OPEN_LABELS = { task: 'Open follow-up', scheme_callback: 'Open scheme calling', occasion: 'Open celebrations' };
const DEFAULT_FILTERS = { state: 'active', customerId: '', branchIds: [], assigneeId: '', workflow: '', lastOutcome: '', dueFrom: '', dueTo: '', contactEligibility: '', q: '' };

/* Do not contact (W9-02, owner decision OQ-06). The server sends each task's
   customer state as contact_restriction: { restriction, restricted, reason,
   source, updated_at, updated_by_name, storage }. A restricted customer keeps
   their follow-ups, but outbound calls and the dialer are blocked; an inbound
   call can still be logged. Any staff member may record it with a reason;
   only a branch manager or above clears it, for their showrooms. */
const CONTACT_LABELS = { unknown: 'Not recorded', allowed: 'Contact allowed', do_not_call: 'Do not call', do_not_contact: 'Do not contact' };
const CONTACT_SOURCE_LABELS = { call_disposition: "a call's answer", follow_up_action: 'a follow-up action', customer_profile: 'the customer record' };
/* '' leaves the choice to the server: the due-today and overdue queues skip
   do-not-contact customers (OQ-06), every other state lists them. */
const CONTACT_ELIGIBILITY_LABELS = { all: 'All customers', contactable: 'Contactable only', restricted: 'Do not contact only' };
const CONTACT_FILTER_OPTIONS = [
    { value: '', label: 'Default for the state' },
    ...Object.entries(CONTACT_ELIGIBILITY_LABELS).map(([value, label]) => ({ value, label })),
];
/* The export's Contact line states what the server applied, never only what
   was asked for (OQ-17: the file holds exactly the rows the filters give). */
const exportContactFilter = (requested, data) => {
    const applied = data?.contact_eligibility;
    if (!CONTACT_ELIGIBILITY_LABELS[applied]) return 'All customers (not filtered by contact)';
    const label = CONTACT_ELIGIBILITY_LABELS[applied];
    if (requested && requested !== applied) {
        return `${label}: the requested "${CONTACT_ELIGIBILITY_LABELS[requested] || requested}" filter was not applied by the server`;
    }
    return data.contact_eligibility_default === true && applied === 'contactable' ? `${label} (default for this state)` : label;
};
const CONTACT_ACTIONS = ['restrict_contact', 'clear_contact_restriction'];
const contactOf = (task) => task?.contact_restriction || null;
const isRestricted = (task) => contactOf(task)?.restricted === true;
const contactLabel = (contact) => (contact?.storage === 'not_configured' ? 'Not set up yet' : CONTACT_LABELS[contact?.restriction] || 'Not recorded');
/* "Do not contact · reason · by X on date IST via a call's answer". */
const contactDetail = (contact) => {
    if (!contact || contact.restriction === 'unknown' || contact.storage === 'not_configured') return '';
    const who = [contact.updated_by_name ? `by ${contact.updated_by_name}` : '', contact.updated_at ? `on ${stamp(contact.updated_at)}` : '',
        CONTACT_SOURCE_LABELS[contact.source] ? `via ${CONTACT_SOURCE_LABELS[contact.source]}` : ''].filter(Boolean).join(' ');
    return [contact.reason, who].filter(Boolean).join(' · ');
};
/* D-Calling-workspace-deskto-6: the page's own chip classes (Customer360.css
   .customer360-chip), so a neutral fact never borrows the legacy emerald
   .pill-soft and only a reached call is green. */
const CHIP = 'customer360-chip';
const CHIP_BAD = 'customer360-chip customer360-chip--bad';
const CHIP_SUCCESS = 'customer360-chip customer360-chip--success';
const CHIP_PROVENANCE = 'customer360-chip customer360-chip--provenance';
function ContactBadge({ task }) {
    const contact = contactOf(task);
    if (!contact?.restricted) return null;
    return <span className={CHIP_BAD} title={contactDetail(contact) || undefined}>{contactLabel(contact)}</span>;
}

const management = (user) => ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager'].includes(user?.role);
/* Customer 360 is role-scoped (owner decision OQ-05): the server marks each
   task whose customer the viewer may open (customer_profile_access). Admins
   reach every customer; any other role needs the server's mark, so an older
   payload without it shows no dead link. */
const FULL_BUSINESS_ROLES = ['super_admin', 'admin'];
const canOpenProfile = (user, task) => Boolean(task?.unique_customer_id)
    && (task.customer_profile_access === true || FULL_BUSINESS_ROLES.includes(user?.role));
const isClosed = (task) => ['completed', 'cancelled'].includes(task.task_state);
const labelOf = (map, value) => (value ? map[value] || customerStatus(value) : '');
const stateLabel = (value) => labelOf(STATE_LABELS, value) || 'Not recorded';
/* A segment link may ask for a queue state (Customer MIS "Overdue callbacks").
   Only a state this page already offers is accepted. */
const isStateIntent = (value) => typeof value === 'string' && Object.hasOwn(STATE_LABELS, value);
const workflowLabel = (value) => (value ? customerStatus(value).replace(/^./, (letter) => letter.toUpperCase()) : 'Not recorded');
const dispositionLabel = (value, list = DEFAULT_DISPOSITIONS) => (value ? list.find((item) => item.value === value)?.label || customerStatus(value) : '');
const dueValue = (date, time) => date && /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? `${date}T${time}:00+05:30` : '';
const businessDay = (at = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
const clockFormat = new Intl.DateTimeFormat('en-IN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: BUSINESS_TIME_ZONE });
const stamp = (value) => (value ? `${customerDate(value, true)} IST` : '—');
const clock = (value) => {
    const date = new Date(value);
    return value && !Number.isNaN(date.getTime()) ? `${clockFormat.format(date)} IST` : '—';
};
const calendarLabel = (ymd) => (ymd && /^\d{4}-\d{2}-\d{2}/.test(ymd) ? customerDate(`${ymd.slice(0, 10)}T00:00:00+05:30`) : '—');
/* Call-panel amounts are exact Indian-grouped rupees ("₹86,400", canvas;
   D-Calling-workspace-mobile-10 and deskto-13), never the compact K/L form.
   A missing amount reads "Unavailable", never ₹0; the paise are the tooltip. */
const rupees = (value) => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value))
    ? 'Unavailable' : <span title={customerMoneyFull(value)}>{customerMoneyExact(value)}</span>);
/* Thank-you calls are due 24 hours after the purchase or new Kitty account
   (owner decision OQ-02), so their due chip carries the SLA. */
const isThankYou = (workflow) => String(workflow || '').startsWith('thank_you');
const requestBody = (ref, body) => {
    const signature = JSON.stringify(body);
    if (ref.current?.signature !== signature) ref.current = { signature, key: crypto.randomUUID() };
    return { ...body, requestKey: ref.current.key };
};
const timeInput = (setter) => (value) => {
    const digits = String(value).replace(/\D/g, '').slice(0, 4);
    setter(digits.length > 2 ? `${digits.slice(0, 2)}:${digits.slice(2)}` : digits);
};

/* Who the session is, for "assigned to you" and "Task now: … · you". */
const sessionId = (user) => Number(user?.id ?? user?.sub);
const isMyEmployeeId = (user, employeeId) => user?.account_type === 'employee' && employeeId !== null && employeeId !== undefined && Number(employeeId) === sessionId(user);
const holdsClaim = (user, task) => Boolean(task.claim_active) && task.claimed_by_type === user?.account_type && Number(task.claimed_by_id) === sessionId(user);
const taskNow = (user, task) => {
    const who = task.claim_active
        ? (holdsClaim(user, task) ? 'you' : task.claimed_by_name || 'another team member')
        : (isMyEmployeeId(user, task.assigned_employee_id) ? 'you' : task.assignee_name || 'unassigned');
    return `Task now: ${stateLabel(task.task_state)} · ${who}`;
};
/* A live claim as the queue shows it (canvas): your own claim reads
   "In progress · you"; a colleague's reads "<name> is on this call · N min",
   N being how long they have held it. The lease end (claimed_at plus the
   lease) is the tooltip, never shown as if it were the time on the call. */
const claimInfo = (user, task, leaseMinutes = LEASE_MINUTES) => {
    if (!task?.claim_active) return null;
    if (holdsClaim(user, task)) return { own: true, text: `${stateLabel(task.task_state)} · you` };
    const since = Date.parse(task.claimed_at);
    const minutes = Number.isFinite(since) ? Math.max(0, Math.floor((Date.now() - since) / 60_000)) : null;
    const ends = task.claim_expires_at || (Number.isFinite(since) ? new Date(since + leaseMinutes * 60_000).toISOString() : null);
    return {
        own: false,
        text: `${task.claimed_by_name || 'A team member'} is on this call${minutes === null ? '' : ` · ${minutes} min`}`,
        title: ends ? `Claim ends ${clock(ends)}` : undefined,
    };
};
function TaskStateChip({ task, user, leaseMinutes }) {
    const claim = claimInfo(user, task, leaseMinutes);
    if (!claim) return <span className={CHIP}>{stateLabel(task.task_state)}</span>;
    if (claim.own) return <span className={CHIP}>{claim.text}</span>;
    return <span className={`${CHIP} customer360-claim`} title={claim.title}><IconLock size={11} aria-hidden /> {claim.text}
        {claim.title && <span className="sr-only"> · {claim.title}</span>}</span>;
}

/* The phone layout (Customer360.css breakpoint): a chosen task opens in a
   full-width drawer instead of the side panel. From the tablet breakpoint
   (768px) up, the queue and the call panel sit side by side. */
const PHONE_QUERY = '(max-width: 767px)';
const mediaMatches = (query) => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
function useMediaQuery(query) {
    const [matches, setMatches] = useState(() => mediaMatches(query));
    useEffect(() => {
        if (typeof window.matchMedia !== 'function') return undefined;
        const list = window.matchMedia(query);
        const update = () => setMatches(list.matches);
        update();
        list.addEventListener?.('change', update);
        return () => list.removeEventListener?.('change', update);
    }, [query]);
    return matches;
}

/* Layout from runtime tokens only. The call panel's steps, queue and save
   bar use Customer360.css classes; these remain for the smaller parts. */
const TAB_STRIP = { display: 'flex', flexWrap: 'wrap', gap: 'var(--control-gap)' };
const STACK = { display: 'grid', gap: 'var(--control-gap)', minWidth: 0 };
const ROW = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-2)', minWidth: 0 };
const BETWEEN = { ...ROW, justifyContent: 'space-between', gap: 'var(--control-gap)' };
const GROUP = { ...STACK, margin: 0, padding: 'var(--card-pad-sm)', border: '1px solid var(--line)', borderRadius: 'var(--radius-md)', background: 'var(--surface)' };
const GROUP_TITLE = { margin: 0, fontSize: 'var(--fs-body-sm)', fontWeight: 'var(--font-weight-control)', color: 'var(--text)' };
const BIG_NUMBER = { fontSize: 'var(--fs-lg)', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' };
const FLUSH = { padding: 0 };
const PLAIN = { margin: 0 };
const REMARK_LIST = { listStyle: 'none', margin: 0, padding: 'var(--card-pad-sm)', display: 'grid', gap: 'var(--space-3)' };
const REMARK_ITEM = { display: 'grid', gap: 'var(--space-1)', minWidth: 0 };

/* Arrow keys, Home and End move the single tab stop of a tab strip or a radio
   group and select the item they land on. */
const rovingIndex = (key, current, count) => {
    if (!count) return null;
    if (key === 'Home') return 0;
    if (key === 'End') return count - 1;
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[key];
    if (!step) return null;
    if (current < 0) return step > 0 ? 0 : count - 1;
    return (current + step + count) % count;
};

/** Tabs built from AppButton: one tab stop, arrows move and select, and each
 *  tab names the tabpanel it controls. Palette (OQ-18, canvas): every tab is
 *  a secondary button and the selected one is ink-filled
 *  (.customer360-filled-tab); gold stays for actions. With no tab selected
 *  (a queue state that has no tab) the first tab keeps the tab stop. */
function TabStrip({ label, tabs, value, onChange, size }) {
    const refs = useRef([]);
    const current = tabs.findIndex((tab) => tab.value === value);
    const onKeyDown = (event) => {
        const next = rovingIndex(event.key, current, tabs.length);
        if (next === null) return;
        event.preventDefault();
        onChange(tabs[next].value);
        refs.current[next]?.focus();
    };
    return <div role="tablist" aria-label={label} style={TAB_STRIP} onKeyDown={onKeyDown}>
        {tabs.map((tab, index) => {
            const selected = tab.value === value;
            return <AppButton key={tab.value} ref={(node) => { refs.current[index] = node; }} role="tab" id={tab.id} aria-controls={tab.panelId}
                aria-selected={selected} tabIndex={selected || (current < 0 && index === 0) ? 0 : -1} size={size} variant="secondary"
                className="customer360-filled-tab" onClick={() => onChange(tab.value)}>{tab.label}</AppButton>;
        })}
    </div>;
}

/** Single-choice options shown as buttons (the design's option chips): a
 *  radio group with one tab stop; arrows move and select. Palette (OQ-18,
 *  canvas .opt.on): every option is a secondary button; the checked one gets
 *  an ink border and a filled radio dot (.customer360-choice), never gold. */
function ChoiceGroup({ label, value, options, onChange, disabled, hint }) {
    const refs = useRef([]);
    const labelId = useId();
    const hintId = useId();
    const current = options.findIndex((option) => option.value === value);
    const onKeyDown = (event) => {
        if (disabled) return;
        const next = rovingIndex(event.key, current, options.length);
        if (next === null) return;
        event.preventDefault();
        onChange(options[next].value);
        refs.current[next]?.focus();
    };
    return <div style={STACK}>
        <span id={labelId} className="app-field__label">{label}</span>
        <div role="radiogroup" aria-labelledby={labelId} aria-describedby={hint ? hintId : undefined} style={ROW} onKeyDown={onKeyDown}>
            {options.map((option, index) => {
                const checked = option.value === value;
                return <AppButton key={option.value || 'none'} ref={(node) => { refs.current[index] = node; }} role="radio" aria-checked={checked}
                    tabIndex={checked || (current < 0 && index === 0) ? 0 : -1} variant="secondary" className="customer360-choice"
                    disabled={disabled} onClick={() => onChange(option.value)}>{option.label}</AppButton>;
            })}
        </div>
        {hint && <small id={hintId} className="app-field__hint">{hint}</small>}
    </div>;
}

/** One numbered step of the call panel: a labelled group with its heading
 *  and an optional status on the right (Customer360.css .customer360-step;
 *  flat, with no card border, inside the phone drawer). */
function CallStep({ number, title, aside, children }) {
    const titleId = useId();
    return <div role="group" aria-labelledby={titleId} className="customer360-step">
        <div className="customer360-step__head"><h3 id={titleId} className="customer360-step__title">{number} · {title}</h3>{aside}</div>
        {children}
    </div>;
}

function DueFields({ date, setDate, time, setTime, disabled, dateLabel = 'Due date · IST', timeLabel = 'Due time · IST', timeHint }) {
    return <div className="customer360-form-pair">
        <AppDatePicker label={dateLabel} value={date} onChange={setDate} disabled={disabled} />
        <AppInput label={timeLabel} value={time} onChange={timeInput(setTime)} placeholder="HH:mm · 24 hour" inputMode="numeric" maxLength={5} disabled={disabled} hint={timeHint} />
    </div>;
}

/* "Called at · IST · up to 24 h back" as one row: the date and the time
   together, showing now until the agent changes them (canvas step 1). Left
   untouched, the call is logged at the server's own time. */
function CalledAt({ date, time, touched, disabled, onDate, onTime, onNow }) {
    const labelId = useId();
    const today = businessDay();
    return <div role="group" aria-labelledby={labelId} style={STACK}>
        <span id={labelId} className="app-field__label">Called at · IST · up to {BACKDATE_HOURS} h back</span>
        <div className="customer360-form-pair">
            <AppDatePicker label="Call date" value={date} onChange={onDate} disabled={disabled} max={today} min={businessDay(Date.now() - BACKDATE_HOURS * HOUR_MS)} />
            <AppInput label="Call time · 24 hour" value={time} onChange={onTime} placeholder="HH:mm" inputMode="numeric" maxLength={5} disabled={disabled} />
        </div>
        <small className="app-field__hint">
            {touched
                ? <>Entered by hand; the entry time is recorded separately. <AppButton variant="text" size="sm" disabled={disabled} onClick={onNow}>Use the time now</AppButton></>
                : 'Now, unless you change it. The entry time is recorded separately.'}
        </small>
    </div>;
}

const sourceText = (source, task) => {
    const type = source?.type || task?.source_type || 'manual';
    const ref = source?.ref ?? task?.source_ref;
    if (type === 'manual') return 'Manual follow-up';
    if (type === 'sale') {
        /* The bill's RSO (OQ-02: a thank-you call belongs to the RSO on the
           bill), read within the Customer 360 bill policy. */
        if (source?.bill) {
            const rso = source.bill.rso_name ? `RSO ${source.bill.rso_name}`
                : source.bill.rso_status === 'not_recorded' ? 'RSO not recorded' : '';
            return <>Bill {source.bill.invoice_no || ref} · {calendarLabel(source.bill.bill_first_date)} · net {rupees(source.bill.net_amt)}{rso ? ` · ${rso}` : ''}</>;
        }
        if (!ref) return task?.source_ref_restricted || source?.reason === 'restricted' ? 'Bill · details follow Customer 360 access' : 'Bill';
        return `Bill ${ref}${source?.reason === 'restricted' ? ' · bill values follow Customer 360 access' : ''}`;
    }
    if (!ref) return SOURCE_LABELS[type] || customerStatus(type);
    if (type === 'kitty_account') {
        const account = source?.kitty_account;
        return account ? `Kitty A/C ${account.scheme_account_no} · group ${account.scheme_group_id}` : `Kitty account ${ref}`;
    }
    if (type === 'occasion') return `Occasion on ${calendarLabel(ref)}`;
    return `${SOURCE_LABELS[type] || customerStatus(type)} · ${ref}`;
};

/* Panel header: who, why and when (the design's name, meta and reason row).
   The customer's name is the panel's heading (h2, under the page's h1; the
   queue card's "My queue" is the other h2, so the three step titles nest as
   h3). In the phone drawer the drawer's own header names the customer and
   holds the Open Customer 360 icon button (CallDrawerHeading), so neither is
   repeated here.
   D-Calling-workspace-deskto-8: Open Customer 360 is a 44px secondary button,
   not a 16px underlined link, and the reason row reads in the canvas's order —
   the workflow chip (a receipt mark on a thank-you), then the bill or source,
   then the due chip, with the task's own reason folded in rather than dropped
   on a line of its own.
   D-Calling-workspace-deskto-6: every chip here is a neutral fact. */
function TaskSummary({ task, context, user, layout = 'panel', moreActions = null }) {
    const drawer = layout === 'drawer';
    const thankYou = isThankYou(task.workflow);
    return <div style={STACK}>
        <div style={BETWEEN}>
            <div className="customer360-cell">
                {!drawer && <h2 className="customer360-task__name">{task.customer_name || 'Customer'}</h2>}
                <small>ID {task.customer_code || '—'} · {task.branch_code || '—'} · {task.assignee_name ? `assigned to ${task.assignee_name}` : 'unassigned'}</small>
            </div>
            {(moreActions || (!drawer && canOpenProfile(user, task))) && <div style={ROW}>
                {!drawer && canOpenProfile(user, task) && <Link className="app-button app-button--secondary app-button--md customer360-task__open"
                    to={`/crm/customer/${task.unique_customer_id}`}><span className="app-button__label">Open Customer 360</span></Link>}
                {moreActions}
            </div>}
        </div>
        <div style={ROW}>
            <ContactBadge task={task} />
            <span className={CHIP}>{thankYou && <span className="customer360-chip__icon" aria-hidden><IconReceipt size={12} /></span>}{workflowLabel(task.workflow)}</span>
            <span className="customer360-remark">{sourceText(context?.source, task)}{task.reason ? ` · ${task.reason}` : ''}</span>
            {task.due_at && <span className={CHIP} title={thankYou ? 'Thank-you calls are due 24 hours after the purchase or new Kitty account.' : undefined}>
                Due {stamp(task.due_at)}{thankYou ? ' · 24 h' : ''}{task.overdue ? ' · overdue' : ''}</span>}
        </div>
    </div>;
}

/* The customer's contact preference in one sentence (OQ-06). */
const contactSentence = (contact) => {
    if (!contact) return '';
    if (contact.storage === 'not_configured') return 'Contact preferences are not set up on this server yet.';
    if (contact.restricted) {
        const detail = contactDetail(contact);
        return `${contactLabel(contact)}${detail ? `: ${detail}` : ''}. Outbound calls are blocked; a call the customer makes to you can still be logged. Only a branch manager or above can clear it.`;
    }
    if (contact.restriction === 'allowed') {
        const detail = contactDetail(contact);
        return `Contact allowed${detail ? `: ${detail}` : ''}.`;
    }
    return 'No contact restriction is recorded.';
};

/* Dial intent only: the device dialer opens and nothing is written. The
   attempt exists once the agent logs it below. Owner decision OQ-05: below
   manager the number is masked except on a task assigned to the viewer, so a
   masked number offers no dial action. Owner decision OQ-06: a customer who
   asked not to be contacted is never dialled. formReady is false only while
   the task detail is loading or has failed (the form will appear once it
   loads); callLog is false when the loaded task takes no call (a closed
   task), so the note never points at a form that will not appear. */
function DialCard({ task, user, formReady = true, callLog = true, canReopen = false }) {
    const masked = task.contact_masked === true;
    const restricted = isRestricted(task);
    const phone = masked || restricted ? '' : String(task.mobile || '').replace(/[^\d+]/g, '');
    const dial = () => { if (phone) window.location.assign(`tel:${phone}`); };
    const assignment = isMyEmployeeId(user, task.assigned_employee_id) ? 'task assigned to you'
        : task.assignee_name ? `task assigned to ${task.assignee_name}` : 'task unassigned';
    let numberNote = '';
    if (restricted) numberNote = ' Dialling is off because the customer asked not to be contacted.';
    else if (masked) numberNote = ' The number is masked because this follow-up is not assigned to you; choose Start task to take it and see the full number.';
    else if (!phone) numberNote = ' No callable number is recorded for this customer.';
    const contact = contactOf(task);
    /* D-Calling-workspace-mobile-6: the number block first, then Dial on phone
       on a line of its own as the card's 48px gold primary (full width on a
       phone). It stays disabled with no number, a masked number or a
       restricted customer, exactly as before. The do-not-contact badge stays
       on the number row; the stacking lives in Customer360.css. */
    return <div className="customer360-dial">
        <div className="customer360-dial__number">
            <div className="customer360-cell">
                <small>Customer&apos;s number · {assignment}{masked ? ' · masked' : ''}</small>
                <strong style={BIG_NUMBER}>{task.mobile || 'No number recorded'}</strong>
            </div>
            <ContactBadge task={task} />
        </div>
        <AppButton size="lg" className="customer360-dial__action app-button--full-mobile" icon={<IconPhone size={15} />}
            onClick={dial} disabled={!phone}>Dial on phone</AppButton>
        <p className="customer360-note" style={FLUSH} role={restricted ? 'status' : undefined}>
            {/* D-Calling-workspace-mobile-7: never point at a form that is not there. */}
            {!formReady ? "Opens your phone's dialer. The app cannot see whether the call connected. Log the call here once the form loads."
                : callLog ? "Opens your phone's dialer. The app cannot see whether the call connected, so log it below."
                    : `Opens your phone's dialer. This follow-up is closed, so no call is logged on it${canReopen ? '; reopen it to log one' : ''}.`}
            {numberNote} {contact ? contactSentence(contact) : 'Contact preference is not recorded.'}
        </p>
    </div>;
}

/* Owner decision OQ-14: only real sale bills are bills. Last purchase and
   Net purchase read the eligible sale bills (bill_context.eligible_*);
   linked_bills and linked_net also hold advance and booking documents, so
   they are not shown as purchases here. A failed purchase part reads
   "Unavailable right now", never zero. */
const eligibleReady = (facts) => facts?.purchase_status === 'ok';
const billsAsOfText = (facts) => (facts?.bills_as_of ? `Bill figures last refreshed ${stamp(facts.bills_as_of)}` : 'The last bill refresh is not recorded');

function CustomerContextCard({ detailQ }) {
    const context = detailQ.data?.context || null;
    const bills = context?.bill_context;
    const kitty = context?.kitty_accounts;
    const others = context?.other_active_tasks;
    const occasions = context?.occasions;
    const billFact = (render) => {
        if (bills && eligibleReady(bills)) return render(bills);
        if (context?.bill_context_reason === 'restricted') return 'Not available for your role';
        return context ? 'Unavailable right now' : '—';
    };
    const listFact = (value, empty, render) => (value === undefined ? '—' : value === null ? 'Unavailable right now' : value.length === 0 ? empty : render(value));
    const eligibleCount = (facts) => Number(facts.eligible_bills) || 0;
    /* D-Calling-workspace-deskto-9: the scope line is provenance (OQ-18), so it
       wears the ice tone every other scope and as-of label on the page does. */
    return <SectionCard title="Customer context" sub="Within your access · India time" subTone="provenance"
        loading={detailQ.loading && !detailQ.error} error={detailQ.error ? 'Customer context could not load.' : null} onRetry={() => detailQ.refetch()}>
        {bills?.stale === true && <p className="customer360-note" role="status">{billsAsOfText(bills)}. Bill figures may be out of date.</p>}
        <dl className="customer360-facts">
            <div><dt>Last purchase</dt><dd>{billFact((facts) => (facts.last_bill_date ? calendarLabel(facts.last_bill_date) : 'No eligible bill'))}</dd></div>
            <div><dt>Net purchase · eligible bills</dt><dd>{billFact((facts) => (eligibleCount(facts) === 0 ? 'No eligible bill'
                : <>{rupees(facts.eligible_net)} · {customerCount(facts.eligible_bills)} eligible {eligibleCount(facts) === 1 ? 'bill' : 'bills'}</>))}</dd></div>
            <div><dt>Kitty</dt><dd>{listFact(kitty, 'No current accounts', (rows) => rows.map((account) => `A/C ${account.scheme_account_no} · ${account.pending_installments ?? '—'} pending${account.maturity_date ? ` · matures ${calendarLabel(account.maturity_date)}` : ''}`).join(' | '))}</dd></div>
            <div><dt>Birthday · anniversary</dt><dd>{listFact(occasions, 'Not recorded', (rows) => rows.map((occasion) => `${occasion.type === 'birthday' ? 'Birthday' : 'Anniversary'} ${calendarLabel(occasion.date)}`).join(' · '))}</dd></div>
            <div><dt>Other open follow-ups</dt><dd>{listFact(others, 'None', (rows) => rows.map((other) => `Task ${other.id} · ${workflowLabel(other.workflow)} · due ${stamp(other.due_at)} · ${other.assignee_name || 'Unassigned'}${other.claim_active ? ` · ${other.claimed_by_name || 'someone'} is on it` : ''}`).join(' | '))}</dd></div>
        </dl>
    </SectionCard>;
}

/* Whether a previous call reached the customer, for its pill tone (canvas):
   green only for a call that got through, neutral for no answer, busy,
   switched off or wrong number, and neutral when the record cannot say. */
const SCHEME_REACHED_STATUSES = new Set(['payment_promised', 'paid_resolved', 'follow_up', 'refused']);
const SCHEME_UNREACHED_STATUSES = new Set(['no_answer', 'busy', 'wrong_number', 'switched_off']);
const followUpCallReached = (call) => (call.business_outcome ? !UNREACHED.has(call.business_outcome) : null);
const schemeCallReached = (event) => {
    if (event.call_result) return event.call_result === 'connected';
    if (SCHEME_REACHED_STATUSES.has(event.call_status)) return true;
    if (SCHEME_UNREACHED_STATUSES.has(event.call_status)) return false;
    return null;
};
const remarkPillClass = (reached) => (reached === true ? CHIP_SUCCESS : CHIP);

/* Remarks across this customer's follow-ups and scheme calling, newest first.
   A source that could not load is named, never shown as an empty list. */
function PreviousRemarks({ detailQ, dispositions }) {
    const context = detailQ.data?.context || null;
    const remarks = [
        ...(context?.recent_customer_calls || []).map((call) => ({
            id: `follow-up:${call.id}`, at: call.attempt_at, where: `Follow-up · task ${call.task_id}`, actor: call.actor_name,
            result: [labelOf(OUTCOME_LABELS, call.business_outcome), dispositionLabel(call.disposition, dispositions)].filter(Boolean).join(' · '),
            reached: followUpCallReached(call), remark: call.remark,
        })),
        ...(context?.recent_scheme_calls || []).map((event) => ({
            id: `scheme:${event.event_id}`, at: event.created_at, where: `Scheme calling · A/C ${event.account_number}`, actor: event.actor_name,
            result: schemeCallText(event), reached: schemeCallReached(event), remark: event.remark,
        })),
    ].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
    const missing = context ? REMARK_PARTS.filter((part) => context[part] === null || (context.unavailable || []).includes(part)) : [];
    const allMissing = missing.length === REMARK_PARTS.length;
    return <SectionCard title="Previous remarks" sub="Newest first · earlier remarks stay"
        loading={detailQ.loading && !detailQ.error} onRetry={() => detailQ.refetch()}
        error={detailQ.error || allMissing ? 'Earlier remarks could not load.' : null}
        empty={Boolean(context) && remarks.length === 0 && missing.length === 0}
        emptyTitle="No Earlier Remarks" emptyMessage="Calls from this customer's other follow-ups and scheme calling appear here.">
        {/* D-Calling-workspace-mobile-12: a coverage notice wears the provenance
            ice, so it reads as "part of this list is missing" and not as one
            more grey explanation. */}
        {missing.map((part) => <p key={part} className="customer360-note customer360-note--provenance" role="status">{PART_LABELS[part]} are unavailable right now. Other remarks are shown.</p>)}
        {remarks.length > 0
            ? <ul style={REMARK_LIST} aria-label="Previous remarks">{remarks.map((item) => <li key={item.id} style={REMARK_ITEM}>
                <div style={BETWEEN}><strong>{stamp(item.at)} · {item.actor || 'Not recorded'}</strong>{item.result && <span className={remarkPillClass(item.reached)}>{item.result}</span>}</div>
                <small className="customer360-remark">{item.where}</small>
                <p className="customer360-remark" style={PLAIN}>{item.remark || 'No remark.'}</p>
            </li>)}</ul>
            : missing.length > 0 && <p className="customer360-note customer360-note--provenance" role="status">No other remarks are recorded.</p>}
    </SectionCard>;
}

function CreateFollowUp({ initialCustomerId, billReferences, onSaved, onCancel }) {
    const { user } = useAuth();
    const formId = `follow-up-create-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const { draft, saveDraft, clearDraft } = useCustomerDraft('create', initialCustomerId);
    const [customerId, setCustomerId] = useState(draft?.customerId || initialCustomerId || '');
    const [search, setSearch] = useState('');
    const [query, setQuery] = useState('');
    const [composing, setComposing] = useState(false);
    const [reason, setReason] = useState(draft?.reason || '');
    const [assigneeId, setAssigneeId] = useState(draft?.assigneeId || '');
    const [date, setDate] = useState(draft?.date || '');
    const [time, setTime] = useState(draft?.time || '10:00');
    const [sourceType, setSourceType] = useState(draft?.sourceType === 'sale' && !billReferences ? 'manual' : draft?.sourceType || 'manual');
    const [sourceRef, setSourceRef] = useState(draft?.sourceType === 'sale' && !billReferences ? '' : draft?.sourceRef || '');
    const [overlap, setOverlap] = useState(null);
    const [error, setError] = useState('');
    const [saving, setSaving] = useState(false);
    const key = useRef(draft?.request || null);
    const dirty = Boolean(reason || date || assigneeId || time !== '10:00' || sourceType !== 'manual' || sourceRef || (customerId && customerId !== initialCustomerId));
    const current = () => ({ customerId, reason, assigneeId, date, time, sourceType, sourceRef, request: key.current });
    useEffect(() => {
        if (dirty) saveDraft(current());
        else clearDraft();
    }, [customerId, reason, assigneeId, date, time, sourceType, sourceRef]);
    useEffect(() => {
        if (composing) return undefined;
        const timer = window.setTimeout(() => setQuery(search.trim()), search ? 300 : 0);
        return () => window.clearTimeout(timer);
    }, [search, composing]);
    const customersQ = useApiQuery(['crm', 'follow-up-customer-options', query], ({ signal }) => crmApi.followUpCustomers(query, { signal }));
    const assigneesQ = useApiQuery(['crm', 'follow-up-assignees', customerId], ({ signal }) => crmApi.followUpAssignees(customerId, { signal }), { enabled: Boolean(customerId) });
    const sourcesQ = useApiQuery(['crm', 'follow-up-source-options', customerId], ({ signal }) => crmApi.followUpSourceOptions(customerId, { signal }),
        { enabled: Boolean(customerId) && sourceType !== 'manual' });
    const lookupRows = customersQ.data?.rows || [];
    const candidates = lookupRows.map((row) => ({ value: row.unique_customer_id,
        label: `${row.customer_name || 'Customer'} · ${row.customer_code} · ${row.branch_code}${isRestricted(row) ? ` · ${contactLabel(contactOf(row))}` : ''}` }));
    const chosenRestricted = isRestricted(lookupRows.find((row) => row.unique_customer_id === customerId));
    const chosen = assigneesQ.data?.customer;
    if (customerId && !candidates.some((option) => option.value === customerId)) candidates.unshift({ value: customerId, label: chosen?.name || 'Selected customer' });
    const sources = sourcesQ.data;
    /* Bill references follow Customer 360 access; other roles are not offered them. */
    const sourceChoices = ['manual', ...(billReferences ? ['sale'] : []), 'kitty_account', 'occasion'];
    const submit = async (confirmOverlap = false) => {
        const dueAt = dueValue(date, time);
        if (!customerId || !reason.trim() || !dueAt || new Date(dueAt).getTime() <= Date.now()) {
            setError('Choose a customer, enter a reason and select a future due date and time.'); return;
        }
        if (sourceType !== 'manual' && !sourceRef.trim()) { setError('Choose the bill, Kitty account or occasion this follow-up is about.'); return; }
        setSaving(true); setError('');
        try {
            const body = requestBody(key, {
                customerId, reason: reason.trim(), dueAt, assigneeId: assigneeId || null,
                sourceType, sourceRef: sourceType === 'manual' ? null : sourceRef.trim(),
                ...(confirmOverlap ? { confirmOverlap: true } : {}),
            });
            saveDraft(current());
            await crmApi.createFollowUp(body);
            clearDraft(); setOverlap(null); toast.success('Follow-up created'); await onSaved();
        } catch (problem) {
            const response = problem?.response;
            if (response?.status === 409 && response.data?.code === 'overlapping_tasks') setOverlap(response.data.overlapping || []);
            else setError(getApiErrorMessage(problem, 'Could not create the follow-up. Your entries are preserved.'));
        } finally { setSaving(false); }
    };
    const changeSource = (value) => { setSourceType(value || 'manual'); setSourceRef(''); setError(''); };
    return <FormDrawer open title="Add Customer Follow-up" sub="Internal task · due dates use India time" onClose={() => { clearDraft(); onCancel(); }}
        width="var(--drawer-w-responsive)" isDirty={dirty} busy={saving}
        discardTitle="Discard Follow-up Draft?" discardMessage="Your unsaved reason and schedule will be discarded." discardConfirmLabel="Discard draft"
        footer={({ requestClose }) => <div className="customer360-form-actions">
            <AppButton variant="secondary" disabled={saving} onClick={requestClose}>Cancel</AppButton>
            <AppButton type="submit" form={formId} loading={saving}>Create follow-up</AppButton>
        </div>}>
        <form id={formId} className="customer360-form" onSubmit={(event) => { event.preventDefault(); submit(false); }} noValidate>
            <AppInput label="Find customer" value={search} onChange={setSearch} onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
                placeholder="Name, customer ID or phone" disabled={saving}
                suffix={search ? <AppButton variant="text" aria-label="Clear customer lookup" onClick={() => { setSearch(''); setQuery(''); }}>×</AppButton> : undefined} />
            <AppDropdown label="Customer" value={customerId} options={candidates} searchable disabled={saving}
                onChange={(value) => { setCustomerId(value); setAssigneeId(''); setSourceRef(''); setOverlap(null); }} placeholder="Choose a permitted customer" />
            {customersQ.error && <p role="alert">Customer lookup could not load. <AppButton variant="text" onClick={() => customersQ.refetch()}>Retry lookup</AppButton></p>}
            <AppTextarea label="Reason for follow-up" value={reason} onChange={setReason} maxLength={500} required disabled={saving} />
            <div className="customer360-form-pair">
                <AppDropdown label="Follow-up source" value={sourceType} onChange={changeSource} searchable={false} allowClear={false} disabled={!customerId || saving}
                    options={sourceChoices.map((value) => ({ value, label: SOURCE_LABELS[value] }))} />
                {sourceType === 'sale' && billReferences && (Array.isArray(sources?.bills)
                    ? <AppDropdown label="Bill" value={sourceRef} onChange={setSourceRef} disabled={saving} loading={sourcesQ.loading} placeholder="Choose a linked bill"
                        options={sources.bills.map((bill) => ({ value: bill.unique_bill_id, label: `${bill.invoice_no} · ${calendarLabel(bill.bill_first_date)} · ${customerMoney(bill.net_amt)}` }))} />
                    : <AppInput label="Bill reference" value={sourceRef} onChange={setSourceRef} maxLength={100} disabled={saving}
                        placeholder="Financial year/showroom/invoice" hint="The bill list could not load. The server checks the bill is linked to this customer." />)}
                {sourceType === 'kitty_account' && <AppDropdown label="Kitty account" value={sourceRef} onChange={setSourceRef} disabled={saving} loading={sourcesQ.loading}
                    placeholder={sources?.kitty_accounts === null ? 'Kitty accounts are unavailable right now' : 'Choose a current Kitty account'}
                    options={(sources?.kitty_accounts || []).map((account) => ({ value: account.source_record_key, label: `A/C ${account.scheme_account_no} · group ${account.scheme_group_id}` }))} />}
                {sourceType === 'occasion' && <AppDropdown label="Occasion" value={sourceRef} onChange={setSourceRef} disabled={saving} loading={sourcesQ.loading}
                    placeholder="Choose the birthday or anniversary"
                    options={(sources?.occasions || []).map((occasion) => ({ value: occasion.date, label: `${occasion.type === 'birthday' ? 'Birthday' : 'Anniversary'} · ${calendarLabel(occasion.date)}` }))} />}
            </div>
            {sourcesQ.error && sourceType !== 'manual' && <p role="alert">Source choices could not load. <AppButton variant="text" onClick={() => sourcesQ.refetch()}>Retry sources</AppButton></p>}
            {management(user) && <AppDropdown label="Assign to" value={assigneeId} onChange={setAssigneeId} disabled={!customerId || saving}
                options={[{ value: '', label: 'Unassigned' }, ...(assigneesQ.data?.rows || []).map((row) => ({ value: String(row.id), label: `${row.full_name} · ${row.emp_code}` }))]} />}
            {assigneesQ.error && customerId && <p role="alert">Customer or assignee access could not be confirmed. <AppButton variant="text" onClick={() => assigneesQ.refetch()}>Retry access check</AppButton></p>}
            <DueFields {...{ date, setDate, time, setTime }} disabled={saving} />
            <p className="customer360-note" role={chosenRestricted ? 'status' : undefined}>
                Creating a task does not call or message the customer.
                {chosenRestricted ? ' This customer asked not to be contacted: the follow-up stays internal and outbound calls remain blocked.' : ''}
            </p>
            {overlap && <div className="customer360-note" role="alert">
                <strong>This customer already has {overlap.length === 1 ? 'an open follow-up' : `${overlap.length} open follow-ups`}.</strong> Review {overlap.length === 1 ? 'it' : 'them'} before adding another.
                <ul className="customer360-remark">{overlap.map((task) => <li key={task.id}>Task {task.id} · {workflowLabel(task.workflow)} · due {stamp(task.due_at)} · {task.assignee_name || 'Unassigned'} · {stateLabel(task.task_state)}</li>)}</ul>
                <AppButton variant="secondary" size="sm" loading={saving} onClick={() => submit(true)}>Create another follow-up</AppButton>
            </div>}
            {error && <p className="customer360-error" role="alert">{error}</p>}
        </form>
    </FormDrawer>;
}

/* A do-not-contact change records the customer's contact state, not the task. */
const isContactEvent = (item) => String(item?.event_type || '').startsWith('contact_restriction_');
const HISTORY_LABELS = {
    contact_restriction_set: 'Do not contact recorded', contact_restriction_cleared: 'Do not contact cleared',
    occasion_call_logged: 'Celebration call logged', occasion_status_changed: 'Celebration status changed',
    occasion_note: 'Celebration remark added', occasion_celebrated_changed: 'Celebrated mark changed',
    occasion_task_closed: 'Kept as celebration history',
    source_review_required: 'Source needs review', source_review_cleared: 'Source review cleared', task_generated: 'Task generated',
    /* The events customerWorkflow.service.js writes (D-Calling-workspace-mobile-13). */
    task_created: 'Task created', task_start: 'Task started', task_note: 'Note added', task_reschedule: 'Callback rescheduled',
    task_complete: 'Task completed', task_assign: 'Task reassigned', task_cancel: 'Task cancelled', task_reopen: 'Task reopened',
    manual_call_logged: 'Call logged', task_claim_takeover: 'Task taken over',
    task_hand_over: 'Task handed over', callback_task_created: 'Callback task created',
};
const CELEBRATION_STATUS_LABELS = { pending: 'Pending', wished: 'Wished', no_answer: 'No answer', wrong_number: 'Wrong number', wrong_date: 'Wrong DOB/DOA', skip: 'Skip' };
/* An unknown code still reads with a capital letter, never "task start". */
const historyLabel = (item) => HISTORY_LABELS[item.event_type] || workflowLabel(item.event_type);
/* A callback link records the new task on the completed one: its after
   state is the new task's, so this task's own state is not changed by it. */
const historyTaskState = (item) => (isContactEvent(item) || item.event_type === 'callback_task_created' ? 'Unchanged' : stateLabel(item.after_state?.task_state));
const celebrationText = (state) => (state ? `${CELEBRATION_STATUS_LABELS[state.call_status] || customerStatus(state.call_status)}${state.celebrated ? ' · celebrated' : ''}` : 'Not recorded');
const historyChange = (item) => {
    const before = item.before_state;
    const after = item.after_state;
    const assignee = (name, id) => name || (id ? `Employee ${id}` : 'Unassigned');
    if (isContactEvent(item)) return `Contact: ${CONTACT_LABELS[before?.restriction] || 'Not recorded'} → ${CONTACT_LABELS[after?.restriction] || 'Not recorded'}`;
    if (!after) return '—';
    /* A celebration change carries the register status before and after. */
    if (after.celebration) return `Celebration: ${celebrationText(before?.celebration)} → ${celebrationText(after.celebration)}`;
    if (item.event_type === 'callback_task_created') {
        return `Callback task ${after.id ?? ''} · due ${stamp(after.due_at)} · ${assignee(item.after_assignee_name, after.assigned_employee_id)}`;
    }
    if (!before) return item.event_type === 'task_created' ? `Created · due ${stamp(after.due_at)} · ${assignee(item.after_assignee_name, after.assigned_employee_id)}` : '—';
    const idOf = (value) => (value === null || value === undefined || value === '' ? null : Number(value));
    const timeOf = (value) => (value ? new Date(value).getTime() : null);
    const parts = [];
    if (timeOf(before.due_at) !== timeOf(after.due_at)) parts.push(`Due: ${stamp(before.due_at)} → ${stamp(after.due_at)}`);
    if (idOf(before.assigned_employee_id) !== idOf(after.assigned_employee_id)) {
        parts.push(`Assignee: ${assignee(item.before_assignee_name, before.assigned_employee_id)} → ${assignee(item.after_assignee_name, after.assigned_employee_id)}`);
    }
    return parts.length ? parts.join(' · ') : 'No due or assignee change';
};
const billLinkText = (item) => (item.linked_bill_id ? ` · bill ${item.linked_bill_id}` : item.linked_bill_restricted ? ' · bill linked' : '');

/* Router intent actions (U069): Customer 360's 'Log a call' and 'Reschedule'
   open a task with that action ready. */
const TASK_ACTION_INTENTS = ['call', 'reschedule'];
const taskActionIntent = (value) => (TASK_ACTION_INTENTS.includes(value) ? value : null);

/* One follow-up's call panel. layout 'panel' is the desktop side panel;
   'drawer' is the phone drawer (D-Calling-workspace-mobile-1): the save bar
   is portalled into the drawer's pinned footer (footerNode), the drawer's
   close guard reads onDirtyChange, onBusyChange blocks every close path
   while a save is in flight, and controlRef.current.discard() clears the
   draft when the drawer's guard discards it. onTask hands the loaded task
   up (the drawer title names the customer). */
function TaskDetail({ row, onSaved, initialAction = null, layout = 'panel', footerNode = null, onDirtyChange, onBusyChange, controlRef, onTask, onLeave }) {
    const { user } = useAuth();
    const drawer = layout === 'drawer';
    const formId = `follow-up-task-form-${String(row.id).replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const { draft, saveDraft, clearDraft } = useCustomerDraft('task', row.id);
    const [page, setPage] = useState(1);
    const detailQ = useApiQuery(['crm', 'follow-ups', 'detail', String(row.id), page], ({ signal }) => crmApi.followUp(row.id, page, { signal }), { staleTime: 0 });
    const task = detailQ.data?.task || row;
    const context = detailQ.data?.context || null;
    /* The codes this task's calls may record, and every label (an admin's
       retired additions included) for reading its history. */
    const dispositions = detailQ.data?.dispositions || DEFAULT_DISPOSITIONS;
    const dispositionNames = detailQ.data?.disposition_labels || dispositions;
    /* An occasion task holds a celebration day's calls (W11-02): they are
       logged on the Celebrations register; here only a note or the
       customer's contact preference can be added. */
    const occasionTask = detailQ.data?.managed_by === 'celebrations' || task.workflow === 'occasion';
    const review = detailQ.data?.source_review || null;
    /* An unsaved draft keeps its own action; otherwise a router intent picks it. */
    const [action, setAction] = useState(draft?.action || initialAction || (isClosed(row) ? 'reopen' : 'call'));
    const actionFormRef = useRef(null);
    const intentShown = useRef(false);
    /* Nothing is pre-selected (owner decision, ninth batch): a draft from an
       older build that holds a business code starts again from no choice. */
    const [outcome, setOutcome] = useState(CALL_RESULTS.includes(draft?.outcome) ? draft.outcome : '');
    const [direction, setDirection] = useState(draft?.direction || 'outbound');
    const [disposition, setDisposition] = useState(draft?.disposition || '');
    const [nextState, setNextState] = useState(NEXT_STATES.includes(draft?.nextState) ? draft.nextState : '');
    const [nextAction, setNextAction] = useState(draft?.nextAction || '');
    const [handOverTo, setHandOverTo] = useState(draft?.handOverTo || '');
    const [handOverReason, setHandOverReason] = useState(draft?.handOverReason || '');
    const [remark, setRemark] = useState(draft?.remark || '');
    const [date, setDate] = useState(draft?.date || '');
    const [time, setTime] = useState(draft?.time || '10:00');
    /* When the call happened: blank means now (the server's clock) and the
       fields show the current India date and time until the agent changes
       them (canvas "Called at · IST · up to 24 h back", defaulting to now). */
    const [attemptDate, setAttemptDate] = useState(draft?.attemptDate || '');
    const [attemptTime, setAttemptTime] = useState(draft?.attemptTime || '');
    const [linkedBillId, setLinkedBillId] = useState(draft?.linkedBillId || '');
    const [linkedKitty, setLinkedKitty] = useState(draft?.linkedKitty || '');
    const [assigneeId, setAssigneeId] = useState(draft?.assigneeId ?? String(row.assigned_employee_id || ''));
    const [claim, setClaim] = useState(draft?.claim || null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    /* The action awaiting confirmation: cancel, or a do-not-contact change. */
    const [confirming, setConfirming] = useState(null);
    const [discardConfirm, setDiscardConfirm] = useState(false);
    const key = useRef(draft?.request || null);
    const editVersion = useRef(draft?.version ?? null);
    /* The first edit marks the task dirty in the same event, so a close
       pressed at once (Escape) already meets the drawer's discard guard. */
    const edit = (setter) => (value) => {
        if (editVersion.current === null) { editVersion.current = task.version; onDirtyChange?.(true); }
        setter(value);
    };
    const fields = () => ({ action, outcome, direction, disposition, nextState, nextAction, handOverTo, handOverReason, remark, date, time, attemptDate, attemptTime, linkedBillId, linkedKitty, assigneeId, claim });
    useEffect(() => {
        if (editVersion.current !== null) saveDraft({ ...fields(), version: editVersion.current, request: key.current });
    }, [action, outcome, direction, disposition, nextState, nextAction, handOverTo, handOverReason, remark, date, time, attemptDate, attemptTime, linkedBillId, linkedKitty, assigneeId, claim]);
    const assigneesQ = useApiQuery(['crm', 'follow-up-assignees', task.unique_customer_id], ({ signal }) => crmApi.followUpAssignees(task.unique_customer_id, { signal }), { enabled: action === 'assign' && Boolean(task.unique_customer_id) });
    /* Hand-over (owner decision, ninth batch): the team member the task is
       assigned to, or a manager, may hand it to someone in its showroom. */
    const canHandOver = !occasionTask && !isClosed(task) && (management(user) || isMyEmployeeId(user, task.assigned_employee_id));
    const handOverQ = useApiQuery(['crm', 'follow-up-hand-over', String(task.id)], ({ signal }) => crmApi.followUpHandOverCandidates(task.id, { signal }),
        { enabled: action === 'call' && nextState === 'handed_over' && canHandOver });
    const stepThree = NEXT_STATES.filter((value) => value !== 'handed_over' || canHandOver);
    const chosenNext = stepThree.includes(nextState) ? nextState : '';
    const needsDate = ['reschedule', 'reopen'].includes(action) || (action === 'call' && chosenNext === 'completed_callback');
    /* Do not contact is the customer's state, so it can be recorded or
       cleared from any of their follow-ups, open or closed. The server says
       who may do which (contact_actions); nothing is offered where the
       contact columns are not set up yet. */
    const contact = contactOf(task);
    const restricted = isRestricted(task);
    const contactActions = detailQ.data?.contact_actions || {};
    const contactAction = contact?.storage !== 'configured' ? null
        : restricted ? (contactActions.can_clear ? 'clear_contact_restriction' : null)
            : (contactActions.can_set ? 'restrict_contact' : null);
    const taskActions = occasionTask ? ['note']
        : isClosed(task) ? (management(user) ? ['reopen'] : [])
            : ['call', 'note', 'start', 'reschedule', 'complete', ...(management(user) ? ['assign', 'cancel'] : [])];
    const actions = [...taskActions, ...(contactAction ? [contactAction] : [])];
    /* An outbound call to a restricted customer is refused by the server
       (409), so only an inbound call can be logged for them. */
    const callDirection = restricted ? 'inbound' : direction;
    const directionOptions = restricted ? DIRECTION_OPTIONS.filter((option) => option.value === 'inbound') : DIRECTION_OPTIONS;
    useEffect(() => {
        if (editVersion.current === null) setAction((previous) => actions.includes(previous) ? previous : actions[0] || 'note');
    }, [task.task_state, user?.role, contactAction, occasionTask]);
    /* Opened with an intent: bring the action form into view once and focus
       its first control, so the call (or reschedule) can be logged at once. */
    useEffect(() => {
        if (!initialAction || intentShown.current || !detailQ.data || !actionFormRef.current) return;
        intentShown.current = true;
        actionFormRef.current.scrollIntoView({ block: 'nearest' });
        actionFormRef.current.querySelector('input:not([disabled]), button:not([disabled])')?.focus({ preventScroll: true });
    }, [initialAction, detailQ.data]);
    const labels = { call: 'Log a call', note: 'Add note', start: 'Start task', reschedule: 'Reschedule callback', complete: 'Complete task', assign: 'Reassign task', cancel: 'Cancel task', reopen: 'Reopen task',
        restrict_contact: 'Mark do not contact', clear_contact_restriction: 'Clear do not contact' };
    const submitLabels = { ...labels, call: 'Save call log' };
    const customerName = task.customer_name || 'this customer';
    const CONFIRMS = {
        cancel: { title: 'Cancel Customer Follow-up?', message: `Cancel this task for ${customerName}? Its call and activity history will be retained.`, label: 'Cancel task' },
        restrict_contact: { title: 'Mark Do Not Contact?', label: 'Mark do not contact',
            message: `${customerName} will not be called from follow-ups or scheme calling, and is left out of today's work and thank-you calls. Only a branch manager or above can clear it.` },
        clear_contact_restriction: { title: 'Clear Do Not Contact?', label: 'Clear do not contact',
            message: `Outbound calls to ${customerName} will be allowed again. The earlier do-not-contact record stays in the history.` },
    };
    const hasEdits = Boolean(draft) || editVersion.current !== null;
    useEffect(() => { onDirtyChange?.(hasEdits); }, [hasEdits]);
    useEffect(() => { if (detailQ.data?.task) onTask?.(detailQ.data.task); }, [detailQ.data]);
    useEffect(() => {
        if (!controlRef) return undefined;
        controlRef.current = { discard: () => { editVersion.current = null; key.current = null; clearDraft(); } };
        return () => { controlRef.current = null; };
    }, [controlRef]);
    /* Step 2 is open only for a call that connected. */
    const connected = outcome === 'connected';
    const changeOutcome = edit((value) => { setOutcome(value); if (value !== 'connected') setDisposition(''); });
    const changeNextState = edit((value) => {
        setNextState(value);
        if (value === 'completed_callback' && !nextAction) setNextAction('callback');
        if (value !== 'completed_callback' && nextAction === 'callback') setNextAction('');
    });
    const changeNextAction = edit((value) => {
        setNextAction(value || '');
        if (value === 'callback') setNextState('completed_callback');
        else if (value === 'no_further_action' && nextState === 'completed_callback') setNextState('completed');
    });
    /* Editing either call-time field fixes both, starting from the time shown. */
    const nowTime = () => clockFormat.format(new Date());
    const changeAttemptDate = edit((value) => { setAttemptDate(value || ''); setAttemptTime((old) => old || nowTime()); });
    const changeAttemptTime = edit((value) => { timeInput(setAttemptTime)(value); setAttemptDate((old) => old || businessDay()); });
    const attemptTouched = Boolean(attemptDate || attemptTime);
    const resetEntries = () => {
        setRemark(''); setDate(''); setTime('10:00'); setAttemptDate(''); setAttemptTime(''); setDisposition(''); setNextAction('');
        setOutcome(''); setNextState(''); setHandOverTo(''); setHandOverReason('');
        setLinkedBillId(''); setLinkedKitty(''); setClaim(null);
    };
    const discardEdits = () => {
        editVersion.current = null; key.current = null; clearDraft(); resetEntries();
        setAction(actions[0] || 'note'); setDirection('outbound');
        setAssigneeId(String(task.assigned_employee_id || '')); setError(''); setDiscardConfirm(false);
    };
    const save = async ({ takeOver = false } = {}) => {
        const dueAt = needsDate ? dueValue(date, time) : undefined;
        if (action === 'call' && !outcome) { setError('Choose whether the call got through in step 1.'); return; }
        if ((action !== 'call' && !remark.trim()) || (needsDate && (!dueAt || new Date(dueAt).getTime() <= Date.now()))) {
            setError('Enter a reason and, when scheduling a callback, a future due date and time.'); return;
        }
        let attemptedAt;
        if (action === 'call') {
            if (disposition === 'do_not_contact' && !remark.trim()) { setError('Enter why the customer asked not to be contacted.'); return; }
            if (disposition === 'do_not_contact' && chosenNext === 'completed_callback') { setError('A customer who asked not to be contacted cannot get a callback. Choose another next step.'); return; }
            if (chosenNext === 'handed_over' && (!handOverTo || !handOverReason.trim())) { setError('Choose who takes this follow-up over and say why.'); return; }
            if (attemptDate || attemptTime) {
                attemptedAt = dueValue(attemptDate, attemptTime);
                const at = attemptedAt ? new Date(attemptedAt).getTime() : Number.NaN;
                if (!attemptedAt || at > Date.now() + 2 * 60_000 || at < Date.now() - BACKDATE_HOURS * HOUR_MS) {
                    setError(`Enter when the call happened, within the last ${BACKDATE_HOURS} hours, or leave both call time fields blank for now.`); return;
                }
            }
        }
        /* The drawer or panel learns of the save in this same event, so no
           close path (Escape, Close, Close task) slips in before it. */
        setSaving(true); setError(''); onBusyChange?.(true);
        try {
            editVersion.current ??= task.version;
            const version = editVersion.current;
            const body = requestBody(key, action === 'call'
                ? {
                    version, outcome, direction: callDirection, remark: remark.trim(), nextState: chosenNext || 'in_progress',
                    ...(dueAt ? { dueAt } : {}), ...(attemptedAt ? { attemptedAt } : {}),
                    ...(disposition && connected ? { disposition } : {}), ...(nextAction ? { nextAction } : {}),
                    ...(chosenNext === 'handed_over' ? { handOverTo: Number(handOverTo), handOverReason: handOverReason.trim() } : {}),
                    ...(linkedBillId.trim() ? { linkedBillId: linkedBillId.trim() } : {}), ...(linkedKitty ? { linkedKittyAccountKey: linkedKitty } : {}),
                    ...(takeOver ? { takeOver: true } : {}),
                }
                : { version, action, reason: remark.trim(), ...(dueAt ? { dueAt } : {}), ...(action === 'assign' ? { assigneeId: assigneeId || null } : {}), ...(takeOver ? { takeOver: true } : {}) });
            saveDraft({ ...fields(), version, request: key.current });
            const saved = action === 'call' ? await crmApi.recordCustomerCall(task.id, body) : await crmApi.updateFollowUp(task.id, body);
            const handedOver = action === 'call' && chosenNext === 'handed_over';
            const savedOptOut = action === 'call' && disposition === 'do_not_contact' && connected;
            editVersion.current = null; clearDraft(); resetEntries(); key.current = null;
            let message = { call: savedOptOut ? 'Call recorded · customer marked do not contact' : 'Manual call recorded',
                restrict_contact: 'Customer marked do not contact', clear_contact_restriction: 'Do not contact cleared' }[action] || 'Follow-up updated';
            if (action === 'call' && saved?.callbackTaskId) message = `Call recorded · task completed · callback task ${saved.callbackTaskId} created`;
            if (handedOver) message = `Call recorded · task handed over${saved?.handedOverTo?.name ? ` to ${saved.handedOverTo.name}` : ''}`;
            toast.success(message);
            /* A handed-over task may now be outside the caller's queue, so the
               panel closes and the queue refreshes instead of reloading it. */
            if (handedOver && onLeave) { await onSaved(); onLeave(); return; }
            await Promise.all([detailQ.refetch(), onSaved()]);
        } catch (problem) {
            const response = problem?.response;
            if (response?.status === 409 && response.data?.code === 'task_claimed') {
                setClaim({ name: response.data.claimed_by_name || null, at: response.data.claimed_at || null, expires: response.data.claim_expires_at || null });
            } else setError(getApiErrorMessage(problem, 'Could not save. Refresh the follow-up and retry; your entries are preserved.'));
        } finally { setSaving(false); setConfirming(null); onBusyChange?.(false); }
    };
    const resultOptions = CALL_RESULTS.map((value) => ({ value, label: labelOf(OUTCOME_LABELS, value) }));
    const stepThreeOptions = stepThree.map((value) => ({ value, label: NEXT_STATE_LABELS[value] }));
    const handOverOptions = (handOverQ.data?.rows || []).map((item) => ({ value: String(item.id), label: `${item.full_name}${item.emp_code ? ` · ${item.emp_code}` : ''}` }));
    /* Individual bills are listed only within the Customer 360 bill policy; no free-text bill entry is offered. */
    const billOptions = Array.isArray(context?.recent_bills) && context.recent_bills.length > 0 ? context.recent_bills : null;
    const kittyOptions = Array.isArray(context?.kitty_accounts) ? context.kitty_accounts : [];
    const saveNote = <p className="customer360-note" style={FLUSH}>{action === 'call'
        ? (outcome ? "Saves the call, the customer's answer and the task change together." : 'Choose the call result in step 1 to save the call log.')
        : CONTACT_ACTIONS.includes(action) ? "Changes the customer's contact preference and records who, when and why in this follow-up's history."
            : 'Saves this change and adds it to the activity history.'}</p>;
    /* The save bar: Discard draft beside a full-width submit on phones. In
       the drawer it is portalled into the drawer's pinned footer; the submit
       reaches the form through its form attribute. Save call log waits for a
       step-1 result (owner decision, ninth batch: nothing is pre-selected). */
    const saveActions = <div className="customer360-form-actions">
        <AppButton variant="ghost" disabled={saving || !hasEdits} onClick={() => setDiscardConfirm(true)}>Discard draft</AppButton>
        <AppButton type="submit" form={formId} loading={saving} className="customer360-form-submit" disabled={action === 'call' && !outcome}
            variant={['cancel', 'restrict_contact'].includes(action) ? 'danger' : 'primary'}>{submitLabels[action] || 'Save update'}</AppButton>
    </div>;
    const formReady = actions.length > 0 && Boolean(detailQ.data);
    /* D-Calling-workspace-deskto-11: the panel opens straight on the three
       call steps; every other action sits in "More actions" in the panel
       header. A task that cannot take a call (closed, or an occasion's
       history) opens on its first available action instead. */
    const callAvailable = actions.includes('call');
    const otherActions = actions.filter((value) => value !== 'call');
    const chooseAction = edit((value) => setAction(value || (callAvailable ? 'call' : otherActions[0] || 'note')));
    const moreActions = formReady && otherActions.length > 0
        ? <div style={{ minWidth: 'min(100%, 13.5rem)' }}>
            <AppDropdown label="More actions" value={action === 'call' ? '' : action} onChange={chooseAction} searchable={false} allowClear={callAvailable}
                placeholder="Note, reschedule…" disabled={saving} options={otherActions.map((value) => ({ value, label: labels[value] }))} />
        </div>
        : null;
    /* D-Calling-workspace-mobile-7: where the form goes, the detail's own
       loading or error state, so the call form never just disappears. */
    const formTitle = occasionTask ? 'Task actions' : 'Log a call';
    const formState = !detailQ.data && detailQ.error
        ? <SectionCard title={formTitle} error="The call form could not load. Nothing has been saved." onRetry={() => detailQ.refetch()} retrying={detailQ.isFetching} />
        : !detailQ.data ? <SectionCard title={formTitle} loading skeletonRows={4} /> : null;
    const contextCards = [
        <CustomerContextCard key="context" detailQ={detailQ} />,
        <PreviousRemarks key="remarks" detailQ={detailQ} dispositions={dispositionNames} />,
    ];
    return <div className={`customer360-detail customer360-task customer360-task--${drawer ? 'drawer' : 'panel'}`} style={STACK}>
        <TaskSummary task={task} context={context} user={user} layout={layout} moreActions={moreActions} />
        {task.needs_review === true && <p className="customer360-note" role="status" style={FLUSH}>
            <strong>Needs review.</strong> {review?.reason || 'The source bill or Kitty account changed after this thank-you task was created.'}
            {review?.created_at ? ` Flagged ${stamp(review.created_at)}.` : ''} The task is never cancelled automatically: check the source, then complete, reschedule or cancel it.
        </p>}
        {occasionTask && <p className="customer360-note" role="status" style={FLUSH}>
            This task holds the celebration calls for this customer&apos;s occasion and is kept as history, so it reads Completed whatever the call status. Calls are logged on the Celebrations register, which keeps the register status and this history together.
            {' '}<Link className="customer360-link" to="/crm/celebrations">Open Celebrations</Link>
        </p>}
        {!occasionTask && <DialCard task={task} user={user} formReady={Boolean(detailQ.data)} callLog={callAvailable} canReopen={actions.includes('reopen')} />}
        {draft && <p className="customer360-note" role="status" style={FLUSH}>Unsaved entries are kept while you move around this app. Save before reloading or signing out.</p>}
        {formState}
        {formReady && <form ref={actionFormRef} id={formId} aria-label={`${labels[action] || 'Task action'} form`} className="customer360-form" style={FLUSH} noValidate onSubmit={(event) => { event.preventDefault(); if (CONFIRMS[action]) setConfirming(action); else save(); }}>
            {action !== 'call' && callAvailable && <div style={ROW}>
                <AppButton variant="text" size="sm" disabled={saving} onClick={() => chooseAction('')}>Back to the call log</AppButton>
            </div>}
            {action === 'call' ? <>
                <CallStep number={1} title="Call attempt" aside={<span className={CHIP}>Logged by hand · no calling system connected</span>}>
                    <ChoiceGroup label="Call result" value={outcome} options={resultOptions} onChange={changeOutcome} disabled={saving}
                        hint={outcome ? 'No answer, busy, switched off and wrong number did not reach the customer, so step 2 records no answer.'
                            : 'Choose whether the call got through. Nothing is chosen for you.'} />
                    <ChoiceGroup label="Direction" value={callDirection} options={directionOptions} onChange={edit(setDirection)} disabled={saving}
                        hint={restricted ? 'The customer asked not to be contacted, so only a call they made to you can be logged.' : undefined} />
                    <CalledAt date={attemptDate || businessDay()} time={attemptTime || nowTime()} touched={attemptTouched} disabled={saving}
                        onDate={changeAttemptDate} onTime={changeAttemptTime} onNow={edit(() => { setAttemptDate(''); setAttemptTime(''); })} />
                    <dl className="customer360-facts" style={FLUSH}><div><dt>Duration</dt><dd>Not recorded for hand-logged calls</dd></div></dl>
                </CallStep>
                <CallStep number={2} title="What the customer said">
                    {connected
                        ? <ChoiceGroup label="Customer's answer" value={disposition} onChange={edit(setDisposition)} disabled={saving}
                            options={[...dispositions, { value: '', label: 'Not recorded' }]} />
                        : <p className="customer360-note" style={FLUSH}>{outcome
                            ? 'The call did not reach the customer, so there is no answer to record.'
                            : "Choose Connected in step 1 to record what the customer said."}</p>}
                    {disposition === 'do_not_contact' && connected && <p className="customer360-note" role="status" style={FLUSH}>
                        {restricted
                            ? 'This customer is already marked do not contact.'
                            : "Saving marks this customer do not contact: no outbound follow-up or scheme calls, and no place in today's work or thank-you calls. Only a branch manager or above can clear it. Say why in the remarks."}
                    </p>}
                    <AppTextarea label={disposition === 'do_not_contact' && connected ? 'Remarks · why the customer asked not to be contacted' : 'Remarks'}
                        value={remark} onChange={edit(setRemark)} maxLength={2000} disabled={saving} required={disposition === 'do_not_contact' && connected}
                        hint="Added to history; earlier remarks stay." />
                    {(billOptions || kittyOptions.length > 0) && <div className="customer360-form-pair">
                        {billOptions && <AppDropdown label="Linked bill" value={linkedBillId} onChange={edit(setLinkedBillId)} disabled={saving} placeholder="No bill"
                            options={billOptions.map((bill) => ({ value: bill.unique_bill_id, label: `${bill.invoice_no} · ${calendarLabel(bill.bill_first_date)}` }))} />}
                        {kittyOptions.length > 0 && <AppDropdown label="Linked Kitty account" value={linkedKitty} onChange={edit(setLinkedKitty)} disabled={saving} placeholder="No Kitty account"
                            options={kittyOptions.map((account) => ({ value: account.source_record_key, label: `A/C ${account.scheme_account_no} · group ${account.scheme_group_id}` }))} />}
                    </div>}
                </CallStep>
                <CallStep number={3} title="What happens next" aside={<small className="customer360-remark">{taskNow(user, task)}</small>}>
                    <ChoiceGroup label="Next step" value={chosenNext} options={stepThreeOptions} onChange={changeNextState} disabled={saving}
                        hint={chosenNext ? undefined : 'Leave it unchosen to keep the task open with you for another try.'} />
                    {chosenNext && <div style={ROW}>
                        <AppButton variant="text" size="sm" disabled={saving} onClick={() => changeNextState('')}>Keep the task open instead</AppButton>
                    </div>}
                    {chosenNext === 'completed_callback' && <>
                        <DueFields date={date} setDate={edit(setDate)} time={time} setTime={edit(setTime)} disabled={saving}
                            dateLabel="Callback date · IST" timeLabel="Callback time · IST" />
                        <p className="customer360-note" style={FLUSH}>
                            Completes this task and creates a new callback task for {customerName}, due then
                            {task.assignee_name ? ` and assigned to ${isMyEmployeeId(user, task.assigned_employee_id) ? 'you' : task.assignee_name}` : ' and open for the showroom'}. The history links the two.
                        </p>
                    </>}
                    {chosenNext === 'handed_over' && <>
                        <AppDropdown label="Hand over to" value={handOverTo} onChange={edit((value) => setHandOverTo(value || ''))} disabled={saving}
                            loading={handOverQ.loading && !handOverQ.error} placeholder="Choose a team member of this showroom" options={handOverOptions} />
                        {handOverQ.error && <p className="customer360-note" role="alert" style={FLUSH}>Team members could not load. <AppButton variant="text" onClick={() => handOverQ.refetch()}>Retry team members</AppButton></p>}
                        {handOverQ.data && handOverOptions.length === 0 && <p className="customer360-note" role="status" style={FLUSH}>No other active team member is assigned to this showroom.</p>}
                        <AppTextarea label="Reason for handing over · required" value={handOverReason} onChange={edit(setHandOverReason)} maxLength={500} required disabled={saving}
                            hint="Kept with your name and the time in this follow-up's history." />
                        <p className="customer360-note" style={FLUSH}>Only this task moves. The customer stays with their RSO, so customer ownership and incentives do not change.</p>
                    </>}
                    {chosenNext !== 'handed_over' && <div className="customer360-form-pair">
                        <AppDropdown label="Next action" value={nextAction} onChange={changeNextAction} disabled={saving} searchable={false} placeholder="No next action"
                            options={Object.entries(NEXT_ACTION_LABELS).map(([value, text]) => ({ value, label: text }))} />
                    </div>}
                </CallStep>
            </> : <>
                {CONTACT_ACTIONS.includes(action) && <p className="customer360-note" role="status" style={FLUSH}>
                    {action === 'restrict_contact'
                        ? "The customer will not be called from follow-ups or scheme calling and is left out of today's work and thank-you calls. Only a branch manager or above can clear it."
                        : `Clears ${contactLabel(contact).toLowerCase()} for this customer across every follow-up and scheme calling. The earlier record stays in the history.`}
                </p>}
                <AppTextarea label={CONTACT_ACTIONS.includes(action) ? 'Reason · required' : 'Reason / note'} value={remark} onChange={edit(setRemark)} maxLength={2000} required disabled={saving} />
                {action === 'assign' && <AppDropdown label="Assign to" value={assigneeId} onChange={edit(setAssigneeId)} disabled={saving} options={[
                    { value: '', label: 'Unassigned' }, ...(assigneesQ.data?.rows || []).map((item) => ({ value: String(item.id), label: `${item.full_name} · ${item.emp_code}` })),
                ]} />}
                {needsDate && <DueFields date={date} setDate={edit(setDate)} time={time} setTime={edit(setTime)} disabled={saving} />}
            </>}
            {claim && <div className="customer360-note" role="alert">
                <strong>{claim.name || 'Another team member'} is working on this follow-up{claim.at ? ` since ${clock(claim.at)}` : ''}.</strong>
                {' '}A claim lasts {LEASE_MINUTES} minutes{claim.expires ? ` and ends at ${clock(claim.expires)}` : ''}. Your entries are kept.
                {' '}{management(user)
                    ? <AppButton variant="secondary" size="sm" loading={saving} onClick={() => save({ takeOver: true })}>Take over and save</AppButton>
                    : 'Ask a manager to take it over if it cannot wait.'}
                {' '}<AppButton variant="text" onClick={() => setClaim(null)}>Dismiss</AppButton>
            </div>}
            {error && <p className="customer360-error" role="alert">{error} <AppButton variant="text" onClick={async () => { const refreshed = await detailQ.refetch(); if (refreshed.data?.task) editVersion.current = refreshed.data.task.version; }}>Review latest task</AppButton></p>}
            {/* D-Calling-workspace-mobile-2: the footer is a direct child of the
                form, so on phones it can stick to the bottom of the form. */}
            {footerNode ? saveNote : <div className="customer360-form-footer">{saveNote}{saveActions}</div>}
        </form>}
        {formReady && footerNode && createPortal(saveActions, footerNode)}
        {/* D-Calling-workspace-mobile-15: on a phone (the drawer, 767px and
            below) Previous remarks sits right under the call steps, because
            the caller needs it during the call; Customer context follows. */}
        <ResponsiveGrid mobile={1} tablet={2} desktop={2}>
            {drawer ? [...contextCards].reverse() : contextCards}
        </ResponsiveGrid>
        <AppDataTable caption="Follow-up activity history" rows={detailQ.data?.history || []} getRowId={(item) => item.id}
            loading={detailQ.loading && !detailQ.error} error={detailQ.error ? 'Activity history could not load.' : null} onRetry={() => detailQ.refetch()}
            columns={[
                { key: 'created_at', label: 'Recorded · IST', render: (item) => customerDate(item.created_at, true) },
                { key: 'event_type', label: 'Activity', render: historyLabel },
                { key: 'actor_name', label: 'By' },
                { key: 'business_outcome', label: 'Outcome', render: (item) => (item.business_outcome ? <div className="customer360-cell">
                    <span>{[labelOf(OUTCOME_LABELS, item.business_outcome), dispositionLabel(item.disposition, dispositionNames), NEXT_ACTION_LABELS[item.next_action]].filter(Boolean).join(' · ')}</span>
                    <small>{item.direction === 'inbound' ? 'Inbound' : 'Outbound'} · called {stamp(item.attempt_at)}{billLinkText(item)}{item.linked_kitty_account_key ? ' · Kitty account linked' : ''}</small>
                </div> : '—') },
                { key: 'reason', label: 'Remark / Reason', render: (item) => <span className="customer360-remark">{item.remark || item.reason || 'No remark'}</span> },
                { key: 'change', label: 'Change', render: (item) => <span className="customer360-remark">{historyChange(item)}</span> },
                { key: 'after_state', label: 'Task State', render: historyTaskState },
            ]} emptyTitle="No Activity Records" emptyMessage="New actions append an actor-attributed history record."
            mobileCard={(item) => <MobileDataCard title={historyLabel(item)} meta={`${customerDate(item.created_at, true)} · ${item.actor_name || 'Not recorded'}`} fields={[
                { label: 'Outcome', value: item.business_outcome ? [labelOf(OUTCOME_LABELS, item.business_outcome), dispositionLabel(item.disposition, dispositionNames)].filter(Boolean).join(' · ') : '—' },
                { label: 'Remark', value: item.remark || item.reason || 'No remark' }, { label: 'Change', value: historyChange(item) },
                { label: 'Task state', value: historyTaskState(item) },
            ]} />}
            pagination={{ page, pageCount: detailQ.data?.pages || 0, totalRecords: detailQ.data?.total || 0, onChange: setPage, loading: detailQ.isFetching }} />
        <ConfirmDialog open={Boolean(confirming && CONFIRMS[confirming])} title={CONFIRMS[confirming]?.title || ''} message={CONFIRMS[confirming]?.message || ''}
            confirmLabel={CONFIRMS[confirming]?.label || 'Confirm'} busy={saving} onConfirm={() => save()} onCancel={() => setConfirming(null)} />
        <ConfirmDialog open={discardConfirm} title="Discard Follow-up Changes?" message="Your unsaved note and action changes will be discarded. Saved history will remain." confirmLabel="Discard draft" onConfirm={discardEdits} onCancel={() => setDiscardConfirm(false)} />
    </div>;
}

const workDetail = (row) => {
    if (row.source === 'task') return `${workflowLabel(row.kind)} · ${row.detail || 'No reason recorded'}`;
    return row.detail || '—';
};
const workState = (row) => {
    if (row.source === 'task') return stateLabel(row.state);
    if (row.source === 'scheme_callback') return SCHEME_STATUS_LABELS[row.state] || customerStatus(row.state);
    return row.state === 'no_answer' ? 'Not wished · no answer' : 'Not wished yet';
};

const VIEW_TABS = [
    { value: 'tasks', label: 'Follow-up tasks', id: 'follow-ups-tab-tasks', panelId: 'follow-ups-panel-tasks' },
    { value: 'work', label: "Today's work", id: 'follow-ups-tab-work', panelId: 'follow-ups-panel-work' },
    { value: 'mis', label: 'Follow-up MIS', id: 'follow-ups-tab-mis', panelId: 'follow-ups-panel-mis' },
];
const WORK_PANEL_ID = 'follow-ups-work-queue-panel';
/* The queue tabs over the task-state filter (canvas "My queue"; owner
   decision, ninth batch: Due today / Overdue / Thank-you / All active, with
   live counts, and no No-purchase, Occasions or Kitty tabs). The other
   states stay in More filters. */
const QUEUE_TABS = [
    { value: 'due_today', label: 'Due today' },
    { value: 'overdue', label: 'Overdue' },
    { value: 'thank_you', label: 'Thank-you' },
    { value: 'active', label: 'All active' },
];
/* D-Calling-workspace-deskto-12: the migration sentence only when the server
   says the follow-up storage is not configured. A refusal (a 4xx other than
   a request timeout: a filter the server does not accept, or no access)
   shows the server's own reason, which says what to change, and is not
   retried; any other failure (a 5xx, a timeout, the network) reads as a
   plain retry. A cancelled request is rethrown untouched for React Query. */
const LIST_STORAGE_MISSING = 'The follow-up storage may need its approved migration. Try again.';
const LIST_LOAD_FAILED = 'Try again; if it keeps failing, tell your manager.';
const listFailure = (problem) => {
    if (problem?.code === 'ERR_CANCELED' || problem?.name === 'CanceledError') return problem;
    if (problem?.response?.data?.code === 'storage_not_configured') return new Error(LIST_STORAGE_MISSING);
    const status = Number(problem?.response?.status);
    const refused = status >= 400 && status < 500 && status !== 408;
    return Object.assign(new Error(refused ? getApiErrorMessage(problem, LIST_LOAD_FAILED) : LIST_LOAD_FAILED), { refused, status });
};
/* The app's one retry (queryClient DEFAULT_OPTIONS) for a transient failure only. */
const retryList = (failureCount, error) => !error?.refused && failureCount < 1;
const QUEUE_PANEL_ID = 'follow-ups-queue-panel';
const queueOptionId = (taskId) => `follow-ups-queue-task-${String(taskId).replace(/[^a-zA-Z0-9_-]/g, '')}`;
/* A queue row's due time, always marked IST: today's show the time only,
   any other day the date and time. */
const dueShort = (value) => {
    if (!value) return 'No due time';
    return businessDay(value) === businessDay() ? `due ${clock(value)}` : `due ${stamp(value)}`;
};

/** The queue (D-Calling-workspace-deskto-1): one selectable row per task
 *  with name, due time, workflow and state chips and a one-line reason. A
 *  listbox with one tab stop: arrows, Home and End move; Enter, Space or a
 *  click chooses the task, marked aria-selected. Choosing never moves the
 *  list, so the queue stays in view while the call panel works. */
function QueueList({ rows, selectedId, onSelect, user, leaseMinutes, metaText }) {
    const refs = useRef([]);
    const [focusIndex, setFocusIndex] = useState(-1);
    const selectedIndex = rows.findIndex((row) => String(row.id) === selectedId);
    let stop = selectedIndex >= 0 ? selectedIndex : 0;
    if (focusIndex >= 0 && focusIndex < rows.length) stop = focusIndex;
    const onKeyDown = (event, index, row) => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelect(row); return; }
        const next = rovingIndex(event.key, index, rows.length);
        if (next === null) return;
        event.preventDefault();
        setFocusIndex(next);
        refs.current[next]?.focus();
    };
    return <ul role="listbox" aria-label="Follow-up queue" className="customer360-queue">
        {rows.map((row, index) => {
            const selected = String(row.id) === selectedId;
            return <li key={row.id} ref={(node) => { refs.current[index] = node; }} role="option" id={queueOptionId(row.id)} aria-selected={selected} tabIndex={index === stop ? 0 : -1}
                className={`customer360-queue__item${selected ? ' is-selected' : ''}`} onFocus={() => setFocusIndex(index)}
                onClick={() => { setFocusIndex(index); onSelect(row); }} onKeyDown={(event) => onKeyDown(event, index, row)}>
                <span className="customer360-queue__head">
                    <strong className="customer360-queue__name">{row.customer_name || row.customer_code || 'Customer'}</strong>
                    <span className="customer360-queue__due">{dueShort(row.due_at)}</span>
                </span>
                <span className="customer360-queue__chips">
                    <span className={CHIP}>{workflowLabel(row.workflow)}</span>
                    <TaskStateChip task={row} user={user} leaseMinutes={leaseMinutes} />
                    {row.overdue && <span className={CHIP_BAD}>Overdue</span>}
                    <ContactBadge task={row} />
                    {row.needs_review === true && <span className={CHIP_BAD} title="The source bill or Kitty account changed after this task was created">Needs review</span>}
                    {row.other_active_tasks > 0 && <span className={CHIP}>{row.other_active_tasks} other open</span>}
                </span>
                <span className="customer360-queue__reason">{row.reason || 'No reason recorded'}
                    {row.source_type && row.source_type !== 'manual' ? ` · ${SOURCE_LABELS[row.source_type] || customerStatus(row.source_type)}${row.source_ref ? ` ${row.source_type === 'occasion' ? calendarLabel(row.source_ref) : row.source_ref}` : ''}` : ''}</span>
                <small className="customer360-queue__meta">{row.branch_code} · ID {row.customer_code} · {row.assignee_name ? `assigned to ${row.assignee_name}` : 'unassigned'} · {metaText(row)}</small>
            </li>;
        })}
    </ul>;
}

/* Every export carries the shared metadata preamble (utils/csv.js
   toReportCsv): report, scope, applied filters, date basis, India timezone,
   generated time, coverage and row count. Metadata and rows pass the same
   formula guard. A missing figure stays blank in a CSV, never 0. */
const misCount = (value) => (value === null || value === undefined ? '—' : customerCount(value));
/* A queue row's task figure; the occasion row carries tasks_counted false
   (celebration days are call history, not follow-up tasks), so it reads —. */
const queueTaskCount = (row, key) => (row.tasks_counted === false ? '—' : customerCount(row[key]));
/* Overdue work splits into what the overdue call list shows and customers
   who asked not to be contacted, which that list skips (OQ-06). */
const overdueSplit = (data) => {
    if (!data) return 'Active and past due, at this moment';
    if (data.active_overdue_restricted === null || data.active_overdue_restricted === undefined) return 'Active and past due · contact preferences not set up';
    const restricted = Number(data.active_overdue_restricted) || 0;
    return restricted > 0
        ? `${customerCount(data.active_overdue_contactable)} to call · ${customerCount(restricted)} do not contact, not in the overdue list`
        : 'Active and past due, all contactable';
};

/* ─── Thank-you backfill (W9-05 API; owner decisions OQ-02, OQ-15) ─────── */

const THANK_YOU_GAP_LABELS = {
    before_activation: 'Before thank-you calls were switched on',
    not_checked: 'The daily job did not run',
    not_yet_authoritative: 'Source not final when the job last looked',
};
const THANK_YOU_EXCLUSION_LABELS = {
    not_qualifying: 'Not a qualifying purchase', unlinked: 'Bill not linked to a customer', ambiguous: 'Bill carries more than one customer',
    before_go_live: 'Before go-live', not_yet_authoritative: 'Source not final yet', restricted: 'Customer asked not to be contacted',
};
const THANK_YOU_SOURCE_LABELS = { sale: 'Purchase', kitty_account: 'New Kitty account' };
const yesterdayIst = () => businessDay(Date.now() - 86_400_000);
/* The server's cap on one backfill (crmThankYou MAX_RANGE_DAYS, OQ-15). */
const MAX_BACKFILL_DAYS = 31;
const daySpan = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
/* useApiQuery reports only an error's message, so the preview fetcher turns
   a refusal (a 4xx: a range the server does not accept, for example) into an
   error carrying the server's own reason, and marks it refused so it is not
   retried. Any other failure (a 5xx, offline) reads as a load failure; a
   cancelled request is rethrown untouched for React Query. */
const PREVIEW_LOAD_FAILED = 'The preview could not load.';
const previewFailure = (problem) => {
    if (problem?.code === 'ERR_CANCELED' || problem?.name === 'CanceledError') return problem;
    const status = Number(problem?.response?.status);
    const refused = status >= 400 && status < 500;
    return Object.assign(new Error(refused ? getApiErrorMessage(problem, PREVIEW_LOAD_FAILED) : PREVIEW_LOAD_FAILED), { refused, status });
};
const retryPreview = (failureCount, error) => !error?.refused && failureCount < 1;
const excludedTotal = (excluded) => (excluded ? Object.values(excluded).reduce((sum, value) => sum + (Number(value) || 0), 0) : null);

/**
 * Admin-only backfill of thank-you tasks for past days: preview first, then
 * confirm the previewed counts in a dialog, then generate. The request sends
 * the previewed candidate count, so if the data moved in between the server
 * answers 409 and nothing is written.
 */
function ThankYouBackfill({ showroomOptions, onClose, onGenerated }) {
    const yesterday = yesterdayIst();
    const [range, setRange] = useState({ from: yesterday, to: yesterday, branchIds: [] });
    const [applied, setApplied] = useState(null);
    const [page, setPage] = useState(1);
    const [validation, setValidation] = useState('');
    const [confirming, setConfirming] = useState(false);
    const [running, setRunning] = useState(false);
    const [result, setResult] = useState(null);
    const [error, setError] = useState('');
    const key = useRef(null);
    const previewQ = useApiQuery(['crm', 'thank-you-preview', applied, page],
        ({ signal }) => crmApi.thankYouPreview({ ...applied, page }, { signal }).catch((problem) => { throw previewFailure(problem); }),
        { enabled: Boolean(applied), staleTime: 0, retry: retryPreview });
    const preview = previewQ.data;
    const ready = preview?.status === 'ready';
    const candidates = ready ? Number(preview.total) || 0 : 0;
    const stale = Boolean(applied) && JSON.stringify(range) !== JSON.stringify(applied);
    const showroomText = (ids) => (ids?.length
        ? ids.map((id) => showroomOptions.find((option) => option.value === String(id))?.label || String(id)).join(', ')
        : 'all active showrooms');
    const runPreview = (event) => {
        event?.preventDefault?.();
        if (!range.from || !range.to || range.from > range.to) { setValidation('Choose a range that ends on or after it starts.'); return; }
        if (range.to > yesterday) { setValidation('Thank-you tasks cover purchases up to yesterday.'); return; }
        if (daySpan(range.from, range.to) > MAX_BACKFILL_DAYS) { setValidation(`Choose a range of up to ${MAX_BACKFILL_DAYS} days.`); return; }
        setValidation(''); setError(''); setResult(null); setPage(1); setApplied({ ...range });
    };
    const generate = async () => {
        if (!applied || !ready) return;
        setRunning(true); setError('');
        try {
            const body = requestBody(key, { from: applied.from, to: applied.to, branchIds: applied.branchIds, expectedCandidateCount: candidates });
            const saved = await crmApi.thankYouBackfill(body);
            key.current = null;
            setResult(saved);
            setConfirming(false);
            toast.success(saved?.replayed ? 'This backfill had already run.' : `${customerCount(saved?.inserted ?? 0)} thank-you tasks created.`);
            await onGenerated();
            previewQ.refetch();
        } catch (problem) {
            const response = problem?.response;
            setConfirming(false);
            if (response?.status === 409 && response.data?.code === 'candidate_count_changed') {
                key.current = null;
                setError(`The candidates changed since the preview (${customerCount(response.data.candidate_count)} now, ${customerCount(response.data.expected_candidate_count)} previewed). Nothing was created. Review the new preview before running it.`);
                previewQ.refetch();
            } else {
                setError(getApiErrorMessage(problem, 'The backfill could not run. Nothing was created; try again.'));
            }
        } finally { setRunning(false); }
    };
    const totals = preview?.totals;
    const excluded = excludedTotal(totals?.excluded);
    const gaps = preview?.recorded_gaps || [];
    return <FormDrawer open title="Thank-you Backfill" sub={`Admin only · preview first · up to ${MAX_BACKFILL_DAYS} India days, ending yesterday`}
        onClose={onClose} width="var(--drawer-w-responsive)" busy={running} isDirty={Boolean(applied) && !result}
        discardTitle="Close Without Running?" discardMessage="The backfill has not been run. Nothing has been created." discardConfirmLabel="Close without running"
        footer={({ requestClose }) => <div className="customer360-form-actions">
            <AppButton variant="secondary" disabled={running} onClick={requestClose}>{result ? 'Close' : 'Cancel'}</AppButton>
            <AppButton variant="primary" loading={running} disabled={!ready || candidates === 0 || stale || previewQ.isFetching || Boolean(result)}
                onClick={() => setConfirming(true)}>{`Create ${customerCount(candidates)} thank-you ${candidates === 1 ? 'task' : 'tasks'}`}</AppButton>
        </div>}>
        <div style={STACK}>
            <form className="customer360-form" style={FLUSH} noValidate onSubmit={runPreview}>
                <div className="customer360-form-pair">
                    <AppDatePicker label="From · IST" value={range.from} max={range.to || yesterday} disabled={running}
                        onChange={(value) => setRange((old) => ({ ...old, from: value || '' }))} />
                    <AppDatePicker label="Through · IST" value={range.to} min={range.from || undefined} max={yesterday} disabled={running}
                        error={validation || undefined} onChange={(value) => setRange((old) => ({ ...old, to: value || '' }))} />
                </div>
                <AppDropdown multiple label="Showrooms" value={range.branchIds} placeholder="All active showrooms" options={showroomOptions} disabled={running}
                    onChange={(value) => setRange((old) => ({ ...old, branchIds: value || [] }))} />
                <div className="customer360-form-actions">
                    <AppButton type="submit" variant="secondary" loading={previewQ.isFetching} disabled={running}>Preview backfill</AppButton>
                </div>
            </form>
            <p className="customer360-note" style={FLUSH}>
                Thank-you calls follow a new purchase or a new Kitty account, due 24 hours after it and assigned to the RSO on the bill or enrolment.
                The preview writes nothing. Creating tasks never calls or messages a customer.
            </p>
            {stale && <p className="customer360-note" role="status" style={FLUSH}>The range or showrooms changed. Preview again before creating tasks.</p>}
            {applied && <SectionCard title="Preview" sub={`${calendarLabel(applied.from)} to ${calendarLabel(applied.to)} · ${showroomText(applied.branchIds)}`}
                loading={previewQ.loading && !previewQ.error} error={previewQ.error || null} onRetry={() => previewQ.refetch()}>
                {preview?.status === 'not_configured' && <p className="customer360-note" role="status">
                    Thank-you calls are not switched on yet: the go-live date has not been set, so there is nothing to backfill.
                </p>}
                {ready && <div style={STACK}>
                    <dl className="customer360-facts">
                        <div><dt>Go-live</dt><dd>{calendarLabel(preview.go_live)}</dd></div>
                        <div><dt>Switched on</dt><dd>{preview.activated_on ? calendarLabel(preview.activated_on) : 'Not recorded'}</dd></div>
                        <div><dt>Automatic from</dt><dd>{preview.automatic_from ? calendarLabel(preview.automatic_from) : 'Not set'}</dd></div>
                        <div><dt>Generated through</dt><dd>{preview.generated_through ? calendarLabel(preview.generated_through) : 'Nothing yet'}</dd></div>
                    </dl>
                    <ResponsiveGrid mobile={2} tablet={4} desktop={4}>
                        <KpiCard label="To create" value={customerCount(totals?.candidates)} sub={`${customerCount(totals?.by_source?.sale)} purchases · ${customerCount(totals?.by_source?.kitty_account)} Kitty`} />
                        <KpiCard label="Already have a task" value={customerCount(totals?.already_tasked)} sub="Left as they are" />
                        <KpiCard label="Excluded" value={excluded === null ? '—' : customerCount(excluded)} sub="By reason below" />
                        <KpiCard label="Unassigned" value={customerCount(totals?.unassigned)} sub={`${customerCount(totals?.overdue_on_creation)} already past due`} />
                    </ResponsiveGrid>
                    {excluded > 0 && <ul className="customer360-remark" aria-label="Excluded by reason">
                        {Object.entries(totals.excluded).filter(([, count]) => Number(count) > 0).map(([reason, count]) => <li key={reason}>
                            {THANK_YOU_EXCLUSION_LABELS[reason] || customerStatus(reason)}: {customerCount(count)}
                        </li>)}
                    </ul>}
                    <AppDataTable caption="Preview by showroom" rows={preview.showrooms || []} getRowId={(row) => String(row.branch_id)}
                        columns={[
                            { key: 'code', label: 'Showroom', render: (row) => <div className="customer360-cell"><span>{row.code}</span><small>{row.name}</small></div> },
                            { key: 'candidates', label: 'To create', align: 'right', render: (row) => (row.coverage ? customerCount(row.candidates) : 'No data') },
                            { key: 'already_tasked', label: 'Already tasked', align: 'right', render: (row) => (row.coverage ? customerCount(row.already_tasked) : 'No data') },
                            { key: 'excluded', label: 'Excluded', align: 'right', render: (row) => (row.coverage ? customerCount(excludedTotal(row.excluded)) : 'No data') },
                        ]}
                        emptyTitle="No Showrooms" emptyMessage="No active showroom is in this preview."
                        mobileCard={(row) => <MobileDataCard title={row.code} meta={row.name} fields={[
                            { label: 'To create', value: row.coverage ? customerCount(row.candidates) : 'No data' },
                            { label: 'Already tasked', value: row.coverage ? customerCount(row.already_tasked) : 'No data' },
                        ]} />} />
                    <p className="customer360-note" style={FLUSH}>A showroom with no purchase or Kitty account seen in the range reads No data, not zero.</p>
                    <AppDataTable caption="Tasks this backfill would create" rows={preview.rows || []} getRowId={(row) => `${row.workflow}:${row.source_event_key}`}
                        loading={previewQ.isFetching && !previewQ.loading} columns={[
                            { key: 'customer_name', label: 'Customer', render: (row) => <div className="customer360-cell"><span>{row.customer_name || row.customer_code}</span><small>{row.branch_code} · ID {row.customer_code}</small></div> },
                            { key: 'source_type', label: 'Source', render: (row) => <div className="customer360-cell"><span>{THANK_YOU_SOURCE_LABELS[row.source_type] || customerStatus(row.source_type)}</span><small>{row.source_label || row.source_ref}</small></div> },
                            { key: 'event_date', label: 'Event day', render: (row) => calendarLabel(row.event_date) },
                            { key: 'assignee_name', label: 'Assigned to', render: (row) => row.assignee_name || 'Open for the showroom' },
                            { key: 'due_at', label: 'Due · IST', render: (row) => <div className="customer360-cell"><span>{stamp(row.due_at)}</span>{row.overdue_on_creation && <small className="customer360-error">Past due on creation</small>}</div> },
                        ]}
                        emptyTitle="Nothing To Create" emptyMessage="Every purchase and new Kitty account in this range already has a task or is excluded."
                        pagination={{ page: preview.page || page, pageCount: preview.pages || 0, totalRecords: preview.total || 0, onChange: setPage, loading: previewQ.isFetching }}
                        mobileCard={(row) => <MobileDataCard title={row.customer_name || row.customer_code} meta={`${row.branch_code} · ${calendarLabel(row.event_date)}`} fields={[
                            { label: 'Source', value: THANK_YOU_SOURCE_LABELS[row.source_type] || customerStatus(row.source_type) },
                            { label: 'Assigned to', value: row.assignee_name || 'Open for the showroom' },
                        ]} />} />
                </div>}
                {preview && <div style={STACK}>
                    <h3 style={GROUP_TITLE}>Days waiting for a backfill</h3>
                    {gaps.length ? <ul style={REMARK_LIST} aria-label="Days waiting for a backfill">{gaps.map((gap) => <li key={`${gap.from}:${gap.to}`} style={REMARK_ITEM}>
                        <strong>{calendarLabel(gap.from)} to {calendarLabel(gap.to)}</strong>
                        <small className="customer360-remark">{THANK_YOU_GAP_LABELS[gap.reason] || customerStatus(gap.reason)}
                            {gap.pending_events ? ` · ${customerCount(gap.pending_events)} waiting for a final source` : ''}
                            {gap.detected_on ? ` · found ${calendarLabel(gap.detected_on)}` : ''}</small>
                    </li>)}</ul> : <p className="customer360-note" style={FLUSH}>No recorded gap: the daily job has covered every day since it was switched on.</p>}
                    <p className="customer360-note" style={FLUSH}>
                        The daily job never creates these days on its own. A gap closes only through a backfill of all showrooms that covers its whole range,
                        and only when none of its purchases or accounts is still waiting for a final source.
                    </p>
                </div>}
            </SectionCard>}
            {result && <div className="customer360-note" role="status">
                <strong>{result.replayed ? 'This backfill had already run.' : 'Backfill complete.'}</strong>
                {' '}{customerCount(result.inserted)} {result.inserted === 1 ? 'task' : 'tasks'} created of {customerCount(result.candidates)} candidates
                {' '}({customerCount(result.unassigned)} unassigned, {customerCount(result.overdue_on_creation)} already past due).
                {result.not_yet_authoritative > 0 ? ` ${customerCount(result.not_yet_authoritative)} purchases or accounts are still waiting for a final source and were left for later.` : ''}
                {(result.resolved_gaps || []).length > 0
                    ? <ul className="customer360-remark" aria-label="Gaps closed">{result.resolved_gaps.map((gap) => <li key={`${gap.from}:${gap.to}`}>Closed gap {calendarLabel(gap.from)} to {calendarLabel(gap.to)}</li>)}</ul>
                    : <span> No recorded gap was closed{applied?.branchIds?.length ? ': only a backfill of all showrooms can close one' : ''}.</span>}
            </div>}
            {error && <p className="customer360-error" role="alert">{error}</p>}
        </div>
        <ConfirmDialog open={confirming && ready} title="Create Thank-you Tasks?" busy={running} tone="primary"
            message={ready ? `Create ${customerCount(candidates)} thank-you ${candidates === 1 ? 'task' : 'tasks'} for ${calendarLabel(applied?.from)} to ${calendarLabel(applied?.to)} across ${showroomText(applied?.branchIds)}? `
                + `${customerCount(totals?.already_tasked)} already have a task and ${customerCount(excluded ?? 0)} are excluded; they are not touched. `
                + `${customerCount(totals?.unassigned)} will be open for the showroom. No customer is called or messaged.` : ''}
            confirmLabel={`Create ${customerCount(candidates)} ${candidates === 1 ? 'task' : 'tasks'}`} onConfirm={generate} onCancel={() => setConfirming(false)} />
    </FormDrawer>;
}
const csvCount =(value) => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? '' : Number(value));
const csvSource = (row) => {
    const type = row.source_type || 'manual';
    if (type === 'manual') return 'Manual follow-up';
    const label = SOURCE_LABELS[type] || customerStatus(type);
    if (!row.source_ref) return row.source_ref_restricted ? `${label} · details follow Customer 360 access` : label;
    return `${label} · ${row.source_ref}`;
};
/* Full filtered task export (CRM-25): customer code and task id stay text. */
const TASK_EXPORT_COLUMNS = [
    { key: 'id', label: 'Task ID', text: true },
    { key: 'workflow', label: 'Workflow', format: (value) => workflowLabel(value) },
    { key: 'customer_code', label: 'Customer Code', text: true },
    { key: 'customer_name', label: 'Customer' },
    { key: 'branch_code', label: 'Showroom', text: true },
    { key: 'reason', label: 'Reason' },
    { key: 'source_type', label: 'Source', format: (_, row) => csvSource(row) },
    { key: 'due_at', label: 'Due · IST', format: (value) => istTimestamp(value, { seconds: false }) },
    { key: 'overdue', label: 'Overdue', format: (value) => (value ? 'Yes' : 'No') },
    { key: 'task_state', label: 'Task State', format: (value) => stateLabel(value) },
    { key: 'assignee_name', label: 'Assigned To', format: (value) => value || 'Unassigned' },
    { key: 'last_outcome', label: 'Last Outcome', format: (value, row) => (value ? labelOf(OUTCOME_LABELS, value) : row.attempt_count === 0 ? 'Not attempted' : '') },
    { key: 'last_attempt_at', label: 'Last Attempt · IST', format: (value) => istTimestamp(value, { seconds: false }) },
    { key: 'attempt_count', label: 'Attempts', format: csvCount },
    { key: 'other_active_tasks', label: 'Other Open Follow-ups', format: csvCount },
    { key: 'contact_restriction', label: 'Contact', format: (value) => (value ? contactLabel(value) : '') },
    { key: 'needs_review', label: 'Needs Review', format: (value) => (value === true ? 'Yes' : value === false ? 'No' : '') },
];
const ACTOR_LABELS = { employee: 'Team member', admin: 'Administrator', system: 'System job' };

/**
 * CRM operations MIS (CRM-10): what the desk did in a period, in the viewer's
 * own scope. Every figure names its denominator, and a figure with no source
 * stays blank rather than becoming a zero — attempts are calls, unique
 * customers are people, and a connected-call count needs provider evidence
 * this app does not have yet.
 */
function FollowUpMis({ filters, showroomOptions, assigneeLabel }) {
    const today = businessDay();
    const [range, setRange] = useState({ from: `${today.slice(0, 7)}-01`, to: today });
    const [applied, setApplied] = useState(range);
    const [validation, setValidation] = useState('');
    const [agentPage, setAgentPage] = useState(1);
    const [exporting, setExporting] = useState(false);
    const params = {
        from: applied.from,
        to: applied.to,
        branchIds: filters.branchIds,
        assigneeId: filters.assigneeId,
        workflow: filters.workflow,
    };
    const query = useApiQuery(['crm', 'follow-ups', 'mis', params], ({ signal }) => crmApi.followUpMis(params, { signal }), { staleTime: 0 });
    const data = query.data;
    const busy = query.loading && !query.error;
    const agents = data?.agents || [];
    const queues = data?.workflows || [];
    /* Keyed on the applied inputs, never on the payload: a background refresh
       returns a new object every time, and throwing the reader back to page 1
       of the agent table while the rows are unchanged is a bug, not a reset. */
    const branchKey = Array.isArray(filters.branchIds) ? filters.branchIds.join(',') : String(filters.branchIds ?? '');
    useEffect(() => { setAgentPage(1); }, [applied.from, applied.to, branchKey, filters.assigneeId, filters.workflow]);
    const applyRange = (event) => {
        event?.preventDefault();
        if (!range.from || !range.to || range.from > range.to) { setValidation('Choose a date range that ends on or after it starts.'); return; }
        setValidation(''); setApplied(range);
    };
    const sla = data?.thank_you_sla;
    const showroomLabel = filters.branchIds.length
        ? filters.branchIds.map((id) => showroomOptions.find((row) => row.value === String(id))?.label || id).join(' | ')
        : 'All your showrooms';
    const exportAgents = () => {
        if (exporting || !agents.length) return;
        setExporting(true);
        try {
            const cols = [
                { key: 'name', label: 'Agent' },
                { key: 'actor_type', label: 'Account Type', format: (value) => ACTOR_LABELS[value] || value || '' },
                { key: 'open_active', label: 'Open Active Tasks' },
                { key: 'overdue', label: 'Overdue Now' },
                { key: 'completed', label: 'Completed In Period' },
                { key: 'attempts', label: 'Call Attempts' },
                { key: 'unique_customers', label: 'Unique Customers Contacted' },
            ];
            const meta = {
                report: 'CRM follow-up operations MIS — agents',
                scope: 'Follow-up tasks and calls within your access',
                filters: [
                    ['From', applied.from],
                    ['Through', applied.to],
                    ['Showrooms', showroomLabel],
                    ['Assignee', filters.assigneeId ? assigneeLabel || filters.assigneeId : 'Any assignee'],
                    ['Workflow', filters.workflow ? workflowLabel(filters.workflow) : 'All workflows'],
                ],
                dateBasis: 'India calendar days, end day inclusive; open and overdue counts are at the time of export',
                timezone: BUSINESS_TIME_ZONE,
                coverage: 'Tasks and calls recorded in this app',
                notes: [
                    ['Attempts basis', 'One row per logged call attempt'],
                    ['Connected calls', data?.connected_calls === null ? 'Unavailable — calls are logged by hand' : 'Provider connection evidence'],
                    ['Connected (logged by staff)', data?.connected_logged_calls === null || data?.connected_logged_calls === undefined ? 'Not reported' : String(data.connected_logged_calls)],
                ],
            };
            downloadCsv(`follow-up-mis-agents-${applied.from}-to-${applied.to}.csv`, toReportCsv(meta, agents, cols));
            toast.success(`${agents.length} agents downloaded.`);
        } catch (error) {
            toast.error(getApiErrorMessage(error, 'Could not prepare the download.'));
        } finally {
            setExporting(false);
        }
    };
    return <div style={STACK}>
        <form noValidate onSubmit={applyRange}>
            <AppFilterBar className="customer360-mis-filters" onApply={applyRange} applyLabel="Apply period"
                actions={<>
                    <AppButton type="submit">Apply period</AppButton>
                    <AppButton variant="secondary" loading={query.isFetching} onClick={() => query.refetch()}>Refresh</AppButton>
                    <AppButton variant="secondary" loading={exporting} disabled={exporting || !agents.length} onClick={exportAgents}>Export agents CSV</AppButton>
                </>}>
                <AppDatePicker label="From · IST" value={range.from} onChange={(value) => setRange((old) => ({ ...old, from: value }))} max={range.to || undefined} />
                <AppDatePicker label="Through · IST" value={range.to} onChange={(value) => setRange((old) => ({ ...old, to: value }))} min={range.from || undefined} error={validation || undefined} />
            </AppFilterBar>
        </form>
        <p className="customer360-note">
            Showroom, assignee and workflow come from the queue filters above, so both tabs describe the same work.
            Applied: {showroomLabel} · {filters.workflow ? workflowLabel(filters.workflow) : 'all workflows'}.
        </p>
        {query.backgroundError && <p role="status" className="customer360-note">Refresh failed. Previously loaded figures remain visible.</p>}
        {query.error && <p role="alert" className="customer360-error">
            Follow-up MIS could not load. <AppButton variant="text" onClick={() => query.refetch()}>Try again</AppButton>
        </p>}
        <ResponsiveGrid mobile={2} tablet={3} desktop={4}>
            <KpiCard label="Tasks created" value={misCount(data?.tasks_created)} loading={busy} sub="Created in the period" />
            <KpiCard label="Tasks assigned" value={misCount(data?.tasks_assigned)} loading={busy} sub="Given an owner in the period" />
            <KpiCard label="Tasks completed" value={misCount(data?.tasks_completed)} loading={busy} sub="Completed in the period" />
            <KpiCard label="Open now" value={misCount(data?.open_active)} loading={busy} sub="Active, at this moment" />
            <KpiCard label="Overdue now" value={misCount(data?.active_overdue_now)} loading={busy} sub={overdueSplit(data)} />
            <KpiCard label="Call attempts" value={misCount(data?.attempts)} loading={busy} sub="One per logged attempt" />
            <KpiCard label="Customers contacted" value={misCount(data?.unique_customers_contacted)} loading={busy} sub="Distinct customers, not attempts" />
            <KpiCard label="Connected calls" value={data && data.connected_calls === null ? 'Unavailable' : misCount(data?.connected_calls)}
                loading={busy} sub={data?.connected_calls_basis === 'manual_logging_only' ? 'Calls are logged by hand' : 'Provider evidence'} />
            {/* Owner decision, ninth batch: what staff logged as connected is
                its own figure, never folded into Connected calls. */}
            <KpiCard label="Connected (logged by staff)" value={misCount(data?.connected_logged_calls)} loading={busy}
                sub="Staff said the call got through; no calling system confirms it" />
        </ResponsiveGrid>
        <dl className="customer360-facts">
            <div><dt>Callbacks scheduled</dt><dd>{misCount(data?.callbacks_scheduled)}</dd></div>
            <div><dt>Completed on time</dt><dd>{data ? `${customerCount(data.callbacks_completed_on_time)} of ${customerCount(data.completed_in_period)} completed` : '—'}</dd></div>
            <div><dt>Thank-you SLA</dt><dd>{sla ? `${customerCount(sla.on_time)} of ${customerCount(sla.due)} due · ${sla.rate_pct}%` : 'No thank-you task was due in this period'}</dd></div>
            <div><dt>Scheme calling</dt><dd>{data?.scheme_calls ? `${customerCount(data.scheme_calls.events)} events on ${customerCount(data.scheme_calls.distinct_tasks)} accounts` : 'Unavailable'}</dd></div>
        </dl>
        <p className="customer360-note">
            Attempts count calls; customers contacted counts people, so three attempts on one customer are three and one.
            Connected calls need evidence from a calling system: hand-logged calls never assert that a call connected, so the figure stays unavailable rather than becoming zero.
            {' '}Connected (logged by staff) counts calls a team member marked as got through, shown apart because no calling system confirms them.
            A thank-you SLA with nothing due is blank, not 0%.
            {' '}Task figures leave out celebration days, which are worked on the Celebrations register and kept only as their call history; their call attempts still count.
        </p>
        <AppDataTable caption="Call outcomes in the period" columns={[
            { key: 'outcome', label: 'Outcome', render: (row) => labelOf(OUTCOME_LABELS, row.outcome) },
            { key: 'attempts', label: 'Attempts', align: 'right', render: (row) => customerCount(row.attempts) },
        ]} rows={Object.entries(data?.outcomes || {}).map(([outcome, attempts]) => ({ outcome, attempts }))}
            getRowId={(row) => row.outcome} loading={busy} error={query.error ? 'Outcomes could not load.' : null} onRetry={() => query.refetch()}
            emptyTitle="No Attempts In This Period" emptyMessage="No call was logged in the applied window."
            mobileCard={(row) => <MobileDataCard title={labelOf(OUTCOME_LABELS, row.outcome)} fields={[{ label: 'Attempts', value: customerCount(row.attempts) }]} />} />
        <AppDataTable caption="Agent workload in the period" columns={[
            { key: 'name', label: 'Agent', render: (row) => <div className="customer360-cell"><span>{row.name}</span><small>{ACTOR_LABELS[row.actor_type] || 'Not recorded'}</small></div> },
            { key: 'open_active', label: 'Open', align: 'right', render: (row) => customerCount(row.open_active) },
            { key: 'overdue', label: 'Overdue', align: 'right', render: (row) => customerCount(row.overdue) },
            { key: 'completed', label: 'Completed', align: 'right', render: (row) => customerCount(row.completed) },
            { key: 'attempts', label: 'Attempts', align: 'right', render: (row) => customerCount(row.attempts) },
            { key: 'unique_customers', label: 'Customers', align: 'right', render: (row) => customerCount(row.unique_customers) },
        ]} rows={agents.slice((agentPage - 1) * 15, agentPage * 15)} getRowId={(row) => row.key}
            loading={busy} error={query.error ? 'Agent workload could not load.' : null} onRetry={() => query.refetch()}
            emptyTitle="No Agents In This Period" emptyMessage="No task or attempt is recorded for the applied filters."
            pagination={{ page: agentPage, pageCount: Math.ceil(agents.length / 15), totalRecords: agents.length, onChange: setAgentPage }}
            mobileCard={(row) => <MobileDataCard title={row.name} meta={ACTOR_LABELS[row.actor_type] || 'Not recorded'} fields={[
                { label: 'Open', value: customerCount(row.open_active) }, { label: 'Overdue', value: customerCount(row.overdue) },
                { label: 'Completed', value: customerCount(row.completed) }, { label: 'Attempts', value: customerCount(row.attempts) },
            ]} />} />
        <p className="customer360-note">
            Task figures follow the person the task is assigned to; attempts follow whoever logged the call, so a manager covering a queue shows their own attempts without owning the tasks.
        </p>
        <AppDataTable caption="Queues in the period" columns={[
            { key: 'workflow', label: 'Workflow', render: (row) => <div className="customer360-cell"><span>{workflowLabel(row.workflow)}</span>
                {row.tasks_counted === false && <small>Calls only · worked on Celebrations</small>}</div> },
            { key: 'open_active', label: 'Open', align: 'right', render: (row) => queueTaskCount(row, 'open_active') },
            { key: 'overdue', label: 'Overdue', align: 'right', render: (row) => queueTaskCount(row, 'overdue') },
            { key: 'tasks_created', label: 'Created', align: 'right', render: (row) => queueTaskCount(row, 'tasks_created') },
            { key: 'tasks_completed', label: 'Completed', align: 'right', render: (row) => queueTaskCount(row, 'tasks_completed') },
            { key: 'attempts', label: 'Attempts', align: 'right', render: (row) => customerCount(row.attempts) },
        ]} rows={queues} getRowId={(row) => row.workflow}
            loading={busy} error={query.error ? 'Queues could not load.' : null} onRetry={() => query.refetch()}
            emptyTitle="No Queues In This Period" emptyMessage="No follow-up queue has work in the applied filters."
            mobileCard={(row) => <MobileDataCard title={workflowLabel(row.workflow)} meta={row.tasks_counted === false ? 'Calls only · worked on Celebrations' : undefined} fields={[
                { label: 'Open', value: queueTaskCount(row, 'open_active') }, { label: 'Overdue', value: queueTaskCount(row, 'overdue') },
                { label: 'Attempts', value: customerCount(row.attempts) },
            ]} />} />
    </div>;
}

/* ─── Call answers (owner decision OQ-15: "Admin can extend") ──────────── */

/* The server's rules (customerWorkflow.service.js cleanExtension): a new
   lowercase code, a label of 1 to 60 characters, up to 40 additions. The
   standard eight are fixed. A saved addition is never removed, because calls
   may carry its code: it is retired and keeps its label for history. */
const DISPOSITION_CODE_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;
const DISPOSITION_LABEL_LIMIT = 60;
const DISPOSITION_ADDITION_LIMIT = 40;
const DISPOSITION_PAGE = 15;
const STANDARD_DISPOSITION_CODES = new Set(DEFAULT_DISPOSITIONS.map((item) => item.value));
const DISPOSITION_STATUS_OPTIONS = [{ value: 'active', label: 'Active' }, { value: 'retired', label: 'Retired' }];
const DISPOSITION_TAB = { value: 'dispositions', label: 'Call answers', id: 'follow-ups-tab-dispositions', panelId: 'follow-ups-panel-dispositions' };
const DISPOSITION_ADMINS = ['super_admin', 'admin'];
const dispositionWorkflowsText = (flows) => (Array.isArray(flows) && flows.length ? flows.map(workflowLabel).join(', ') : 'All workflows');
const editableAdditions = (extensions) => (extensions || []).map((item) => ({
    value: item.value, label: item.label, workflows: item.workflows || [], active: item.active !== false, saved: true,
}));
const additionsBody = (rows) => rows.map((row) => ({
    value: row.value.trim(), label: row.label.trim(), active: row.active, workflows: row.workflows.length ? row.workflows : null,
}));
const additionsProblem = (rows) => {
    const codes = new Set();
    for (const [index, row] of rows.entries()) {
        const code = row.value.trim();
        const name = `Call answer ${index + 1}`;
        if (!DISPOSITION_CODE_PATTERN.test(code)) return `${name}: the code must start with a lowercase letter and use only lowercase letters, digits and _ (2 to 64 characters).`;
        if (STANDARD_DISPOSITION_CODES.has(code)) return `${name}: ${code} is a standard answer and cannot be redefined.`;
        if (codes.has(code)) return `${name}: the code ${code} is already in the list.`;
        codes.add(code);
        const label = row.label.trim();
        if (!label || label.length > DISPOSITION_LABEL_LIMIT) return `${name}: enter a label of 1 to ${DISPOSITION_LABEL_LIMIT} characters.`;
    }
    return '';
};
const DISPOSITION_SOURCE_NOTES = {
    standard: 'No answers have been added yet. Every workflow offers the standard eight.',
    invalid: 'The stored list of added answers cannot be read, so only the standard eight apply. Saving is blocked until a developer repairs it.',
};

/** Edit the added call answers in one drawer: labels, workflows and status
 *  of saved ones, new ones, and a required reason. The save sends the list
 *  version this drawer opened with; if another admin saved first (409
 *  stale_version) the latest list is loaded in place with a message. */
function DispositionEditor({ config, workflowNames, onClose, onSaved, reload }) {
    const formId = `dispositions-edit-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const [base, setBase] = useState(() => ({ version: config.version ?? 0, rows: editableAdditions(config.extensions) }));
    const [rows, setRows] = useState(base.rows);
    const [reason, setReason] = useState('');
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const [saving, setSaving] = useState(false);
    const key = useRef(null);
    const dirty = Boolean(reason.trim()) || JSON.stringify(additionsBody(rows)) !== JSON.stringify(additionsBody(base.rows));
    const workflowChoices = [...new Set([...(workflowNames || []), ...rows.flatMap((row) => row.workflows)])]
        .map((value) => ({ value, label: workflowLabel(value) }));
    const change = (index, patch) => setRows((old) => old.map((row, at) => (at === index ? { ...row, ...patch } : row)));
    const add = () => setRows((old) => [...old, { value: '', label: '', workflows: [], active: true, saved: false }]);
    const remove = (index) => setRows((old) => old.filter((_, at) => at !== index));
    const submit = async (event) => {
        event?.preventDefault?.();
        const problem = additionsProblem(rows);
        if (problem) { setError(problem); return; }
        if (!reason.trim()) { setError('Enter why the call answers are changing.'); return; }
        setSaving(true); setError(''); setNotice('');
        try {
            /* One requestKey per save: a retry of the same list reuses it, so
               the server replays instead of saving twice. */
            const body = requestBody(key, { extensions: additionsBody(rows), reason: reason.trim(), expectedVersion: base.version });
            const saved = await crmApi.saveCallDispositions(body);
            key.current = null;
            toast.success(saved?.replayed ? 'These call answers were already saved.' : 'Call answers saved.');
            await onSaved();
        } catch (problem) {
            const response = problem?.response;
            if (response?.status === 409 && response.data?.code === 'stale_version') {
                key.current = null;
                const latest = await reload();
                if (latest) {
                    const next = { version: latest.version ?? 0, rows: editableAdditions(latest.extensions) };
                    setBase(next); setRows(next.rows);
                    setNotice('Another admin changed the call answers while you were editing, so nothing was saved. The latest list is loaded below: make your change again, then save. Your reason is kept.');
                } else {
                    setError('Another admin changed the call answers, and the latest list could not load. Close this form and open it again.');
                }
            } else {
                if (response?.data?.code === 'request_key_reused') key.current = null;
                setError(getApiErrorMessage(problem, 'Could not save the call answers. Your entries are kept; try again.'));
            }
        } finally { setSaving(false); }
    };
    return <FormDrawer open title="Edit Call Answers" sub={`Admin only · list version ${base.version}`} onClose={onClose}
        width="var(--drawer-w-responsive)" isDirty={dirty} busy={saving}
        discardTitle="Discard Call Answer Changes?" discardMessage="Your unsaved call answer changes will be discarded. The saved list stays as it is." discardConfirmLabel="Discard changes"
        footer={({ requestClose }) => <div className="customer360-form-actions">
            <AppButton variant="secondary" disabled={saving} onClick={requestClose}>Cancel</AppButton>
            <AppButton type="submit" form={formId} loading={saving} disabled={!dirty}>Save call answers</AppButton>
        </div>}>
        <form id={formId} className="customer360-form" onSubmit={submit} noValidate>
            <p className="customer360-note" style={FLUSH}>
                The standard eight answers cannot change. A saved answer is never deleted, because earlier calls carry it: retire it to stop offering it. Leave Workflows empty to offer an answer on every workflow.
            </p>
            {notice && <p className="customer360-note" role="alert" style={FLUSH}>{notice}</p>}
            {rows.length === 0 && <p className="customer360-note" style={FLUSH}>No answers added yet.</p>}
            {rows.map((row, index) => <div key={row.saved ? `saved:${row.value}` : `new:${index}`} role="group" aria-label={`Call answer ${index + 1}`} style={GROUP}>
                <div style={BETWEEN}>
                    <h3 style={GROUP_TITLE}>{row.saved ? `Code ${row.value}` : `New answer ${index + 1}`}</h3>
                    {!row.saved && <AppButton variant="text" disabled={saving} onClick={() => remove(index)}>Remove new answer</AppButton>}
                </div>
                {!row.saved && <AppInput label="Code" value={row.value} onChange={(value) => change(index, { value: String(value).toLowerCase() })} maxLength={64}
                    disabled={saving} hint="Lowercase letters, digits and _. It cannot change once saved." />}
                <AppInput label="Label" value={row.label} onChange={(value) => change(index, { label: value })} maxLength={DISPOSITION_LABEL_LIMIT} disabled={saving} />
                <AppDropdown multiple label="Workflows" value={row.workflows} onChange={(value) => change(index, { workflows: value || [] })}
                    options={workflowChoices} placeholder="All workflows" disabled={saving} />
                {row.saved && <ChoiceGroup label="Status" value={row.active ? 'active' : 'retired'} options={DISPOSITION_STATUS_OPTIONS} disabled={saving}
                    onChange={(value) => change(index, { active: value === 'active' })} hint="A retired answer is no longer offered on new calls; earlier calls keep it." />}
            </div>)}
            <div className="customer360-form-actions">
                <AppButton variant="secondary" disabled={saving || rows.length >= DISPOSITION_ADDITION_LIMIT} onClick={add}>Add a call answer</AppButton>
            </div>
            {rows.length >= DISPOSITION_ADDITION_LIMIT && <p className="customer360-note" style={FLUSH}>The list holds up to {DISPOSITION_ADDITION_LIMIT} added answers.</p>}
            <AppTextarea label="Reason for the change · required" value={reason} onChange={setReason} maxLength={500} required disabled={saving}
                hint="Kept with your name and the time in the list's change history." />
            {error && <p className="customer360-error" role="alert">{error}</p>}
        </form>
    </FormDrawer>;
}

/** Admin view of the call answer list: the added ones with their workflows
 *  and status, the editor, and the standard eight read-only. */
function DispositionAdmin({ workflowNames, onSaved }) {
    const listQ = useApiQuery(['crm', 'call-dispositions'], ({ signal }) => crmApi.callDispositions({ signal }), { staleTime: 0 });
    const data = listQ.data;
    const [editing, setEditing] = useState(false);
    const [page, setPage] = useState(1);
    const standard = data?.dispositions ? data.dispositions.filter((item) => item.standard) : DEFAULT_DISPOSITIONS;
    const additions = data?.extensions || [];
    const pageCount = Math.ceil(additions.length / DISPOSITION_PAGE);
    useEffect(() => { if (page > Math.max(pageCount, 1)) setPage(Math.max(pageCount, 1)); }, [pageCount]);
    const busy = listQ.loading && !listQ.error;
    const reload = async () => (await listQ.refetch())?.data || null;
    const saved = async () => { setEditing(false); await Promise.all([listQ.refetch(), onSaved()]); };
    const changed = data?.updated_at
        ? `Version ${data.version} · changed ${stamp(data.updated_at)}${data.updated_by_name ? ` by ${data.updated_by_name}` : ''}`
        : `Version ${data?.version ?? 0}`;
    return <div style={STACK}>
        <SectionCard title="Added call answers" sub={data ? changed : 'Admin only · owner decision OQ-15'}
            loading={busy} error={listQ.error ? 'The call answer list could not load.' : null} onRetry={() => listQ.refetch()}
            right={<AppButton variant="secondary" size="sm" disabled={!data || data.source === 'invalid'} onClick={() => setEditing(true)}>Edit call answers</AppButton>}>
            <div style={STACK}>
                {data && DISPOSITION_SOURCE_NOTES[data.source] && <p className="customer360-note" role={data.source === 'invalid' ? 'alert' : undefined} style={FLUSH}>{DISPOSITION_SOURCE_NOTES[data.source]}</p>}
                <AppDataTable caption="Added call answers" rows={additions.slice((page - 1) * DISPOSITION_PAGE, page * DISPOSITION_PAGE)} getRowId={(row) => row.value}
                    loading={busy} error={listQ.error ? 'Added call answers could not load.' : null} onRetry={() => listQ.refetch()}
                    columns={[
                        { key: 'value', label: 'Code' },
                        { key: 'label', label: 'Label' },
                        { key: 'workflows', label: 'Workflows', render: (row) => dispositionWorkflowsText(row.workflows) },
                        { key: 'active', label: 'Status', render: (row) => (row.active === false ? 'Retired' : 'Active') },
                    ]}
                    emptyTitle="No Added Call Answers" emptyMessage="Every workflow offers the standard eight answers."
                    pagination={{ page, pageCount, totalRecords: additions.length, onChange: setPage }}
                    mobileCard={(row) => <MobileDataCard title={row.label} meta={`Code ${row.value}`} fields={[
                        { label: 'Workflows', value: dispositionWorkflowsText(row.workflows) },
                        { label: 'Status', value: row.active === false ? 'Retired' : 'Active' },
                    ]} />} />
            </div>
        </SectionCard>
        <AppDataTable caption="Standard call answers" rows={standard} getRowId={(row) => row.value}
            columns={[
                { key: 'value', label: 'Code' },
                { key: 'label', label: 'Label' },
                { key: 'standard', label: 'Workflows', render: () => 'All workflows · fixed' },
            ]}
            emptyTitle="No Standard Answers" emptyMessage="The standard answers could not be shown."
            mobileCard={(row) => <MobileDataCard title={row.label} meta={`Code ${row.value}`} fields={[{ label: 'Workflows', value: 'All workflows · fixed' }]} />} />
        <p className="customer360-note">The owner&apos;s standard eight answers are offered on every workflow and cannot be edited here.</p>
        {editing && data && <DispositionEditor config={data} workflowNames={workflowNames} onClose={() => setEditing(false)} onSaved={saved} reload={reload} />}
    </div>;
}

export default function CustomerFollowUps() {
    const location = useLocation();
    const navigate = useNavigate();
    const { user } = useAuth();
    const queryClient = useQueryClient();
    const incoming = location.state || {};
    const startFilters = () => ({
        ...DEFAULT_FILTERS,
        customerId: incoming.customerId || '',
        state: incoming.taskId ? 'all' : (isStateIntent(incoming.followUpState) ? incoming.followUpState : 'active'),
    });
    const [draft, setDraft] = useState(startFilters);
    const [filters, setFilters] = useState(startFilters);
    const [validation, setValidation] = useState('');
    const [page, setPage] = useState(1);
    /* D-Calling-workspace-deskto-1: the chosen task is held by id, so a list
       refetch, a page change or a filter change never closes the call panel
       or resets the form in it. */
    const [selectedTaskId, setSelectedTaskId] = useState(incoming.taskId ? String(incoming.taskId) : null);
    const [selectedSnapshot, setSelectedSnapshot] = useState(null);
    const [drawerDirty, setDrawerDirty] = useState(false);
    /* A call or task save in flight in the panel or the drawer: every close
       path waits for it (FormDrawer busy; Close task disabled). */
    const [taskBusy, setTaskBusy] = useState(false);
    const [drawerFooter, setDrawerFooter] = useState(null);
    const taskControl = useRef(null);
    const [filtersOpen, setFiltersOpen] = useState(false);
    const [policyOpen, setPolicyOpen] = useState(false);
    const [customerSearch, setCustomerSearch] = useState('');
    const phone = useMediaQuery(PHONE_QUERY);
    const [focusTaskId, setFocusTaskId] = useState(incoming.taskId ? String(incoming.taskId) : null);
    const [focusAction, setFocusAction] = useState(incoming.taskId ? taskActionIntent(incoming.action) : null);
    const [creating, setCreating] = useState(Boolean(incoming.createFollowUp));
    const [backfilling, setBackfilling] = useState(false);
    /* Owner decision OQ-02: a thank-you backfill is admin-only and previewed first. */
    const canBackfill = ['super_admin', 'admin'].includes(user?.role);
    /* Owner decision OQ-15: an admin extends the call answer list. */
    const canManageDispositions = DISPOSITION_ADMINS.includes(user?.role);
    const viewTabs = canManageDispositions ? [...VIEW_TABS, DISPOSITION_TAB] : VIEW_TABS;
    const [view, setView] = useState('tasks');
    const [workView, setWorkView] = useState('today');
    const [workPage, setWorkPage] = useState(1);
    const [exporting, setExporting] = useState(false);
    const exportingRef = useRef(false);
    usePageHeaderSet({ label: 'CRM', title: 'Customer Follow-ups', tag: "Assigned tasks, today's work, callback schedules and manual call history · India time." });

    /* Router intents from Customer 360 and the work queue: { taskId, customerId }
       opens that task, and an optional action ('call' or 'reschedule', from
       Customer 360's Log a call and Reschedule) opens it with that action
       ready; { createFollowUp } opens the drawer. The one-time intent is then
       replaced away so a refresh or Back does not reopen it; the customer
       filter stays. */
    useEffect(() => {
        const state = location.state;
        if (!state?.taskId && !state?.createFollowUp && !isStateIntent(state?.followUpState)) return;
        if (state.taskId) {
            const id = String(state.taskId);
            const next = { ...DEFAULT_FILTERS, customerId: state.customerId || '', state: 'all' };
            setDraft(next); setFilters(next); setPage(1); setSelectedTaskId(id); setSelectedSnapshot(null); setFocusTaskId(id); setView('tasks'); setValidation('');
            setCustomerSearch('');
            setFocusAction(taskActionIntent(state.action));
        } else if (isStateIntent(state.followUpState)) {
            /* A Customer MIS segment link opens the queue already filtered to
               that state, for example overdue callbacks. */
            const next = { ...DEFAULT_FILTERS, customerId: state.customerId || '', state: state.followUpState };
            setDraft(next); setFilters(next); setPage(1); setFocusTaskId(null); setView('tasks'); setValidation('');
            setCustomerSearch('');
        }
        if (state.createFollowUp) setCreating(true);
        navigate(`${location.pathname}${location.search}`, { replace: true, state: state.customerId ? { customerId: state.customerId } : null });
    }, [location.key]);

    /* counts=1: the list answer also carries the queue-tab counts. */
    const listParams = { ...filters, page, counts: 1 };
    const query = useApiQuery(['crm', 'follow-ups', listParams],
        ({ signal }) => crmApi.followUps(listParams, { signal }).catch((problem) => { throw listFailure(problem); }), { staleTime: 0, retry: retryList });
    const optionsQ = useApiQuery(['crm', 'follow-up-filter-options'], ({ signal }) => crmApi.followUpFilterOptions({ signal }), { staleTime: 60_000 });
    const workQ = useApiQuery(['crm', 'work-queue', workView, workPage], ({ signal }) => crmApi.workQueue({ view: workView, page: workPage }, { signal }),
        { staleTime: 0, enabled: view === 'work' });
    const refreshed = async () => {
        await queryClient.invalidateQueries({ queryKey: ['crm', 'follow-ups'] });
        await queryClient.invalidateQueries({ queryKey: ['crm', 'work-queue'] });
        await queryClient.invalidateQueries({ queryKey: ['crm', 'customer-records'] });
    };
    const options = optionsQ.data || {};
    const edit = (key) => (value) => setDraft((old) => ({ ...old, [key]: value ?? DEFAULT_FILTERS[key] }));
    const apply = (event) => {
        event?.preventDefault?.();
        if (draft.dueFrom && draft.dueTo && draft.dueFrom > draft.dueTo) { setValidation('Due from must be on or before due to.'); return false; }
        setValidation(''); setFilters(draft); setPage(1);
        return undefined;
    };
    const reset = () => { setDraft(DEFAULT_FILTERS); setFilters(DEFAULT_FILTERS); setPage(1); setValidation(''); setCustomerSearch(''); };
    const removeFilter = (patch) => {
        const next = { ...filters, ...patch };
        setDraft(next); setFilters(next); setPage(1);
    };
    /* A queue tab or the customer finder applies its one filter at once and
       leaves anything still being edited in More filters as it was. */
    const patchFilters = (patch) => {
        setFilters((old) => ({ ...old, ...patch }));
        setDraft((old) => ({ ...old, ...patch }));
        setPage(1);
    };
    /* Choosing a task opens it in the call panel beside the queue, or in
       the call drawer on phones; the queue itself never moves. */
    const selectTask = (row) => {
        const id = String(row.id);
        if (id !== focusTaskId) setFocusTaskId(null);
        setSelectedTaskId(id);
        setSelectedSnapshot(row);
    };
    /* Closing the panel (Close task) or the drawer returns focus to the
       task's row in the queue. */
    const [returnToTask, setReturnToTask] = useState(null);
    const closeTask = () => {
        setReturnToTask(selectedTaskId);
        setSelectedTaskId(null); setSelectedSnapshot(null); setFocusTaskId(null); setDrawerDirty(false); setTaskBusy(false);
    };
    /* The drawer's own guard has already asked; a dirty close here means
       the agent chose Discard, so the call draft is cleared too. */
    const closeDrawer = () => {
        if (drawerDirty) taskControl.current?.discard();
        closeTask();
    };
    /* Back to the queue with the task's row in view and focused, once the
       panel or drawer has unmounted (and the drawer released the page's
       scroll lock). A task that is not on this page of the queue hands
       focus to the queue's own tab stop instead. Focus that has already
       moved on (a dialog opened meanwhile) is left where it is. */
    useEffect(() => {
        if (!returnToTask || selectedTaskId) return undefined;
        const frame = requestAnimationFrame(() => {
            const target = document.getElementById(queueOptionId(returnToTask))
                || document.querySelector(`#${QUEUE_PANEL_ID} [role="option"][tabindex="0"]`);
            setReturnToTask(null);
            const active = document.activeElement;
            const focusLost = !active || active === document.body || Boolean(active.closest?.(`#${QUEUE_PANEL_ID}`));
            if (!target || !focusLost) return;
            target.scrollIntoView({ block: 'nearest' });
            target.focus({ preventScroll: true });
        });
        return () => cancelAnimationFrame(frame);
    }, [returnToTask, selectedTaskId]);
    /* D-Calling-workspace-deskto-3: the queue search ("Customer, phone or
       bill") filters the queue itself, on the server, within the viewer's
       scope: customer name or code, the last digits of a number the viewer
       may see, or a bill or invoice number. AppSearchBar reports a value only
       after an IME composition ends; typing settles for 300 ms first. */
    const filtersRef = useRef(filters);
    filtersRef.current = filters;
    useEffect(() => {
        const value = customerSearch.trim().slice(0, 100);
        const timer = window.setTimeout(() => {
            if (filtersRef.current.q !== value) patchFilters({ q: value });
        }, customerSearch ? 300 : 0);
        return () => window.clearTimeout(timer);
    }, [customerSearch]);
    const showroomOptions = (options.showrooms || []).map((row) => ({ value: String(row.branch_id), label: `${row.code}${row.name ? ` · ${row.name}` : ''}` }));
    const assigneeOptions = [{ value: '', label: 'Any assignee' }, { value: 'unassigned', label: 'Unassigned' },
        ...(options.assignees || []).map((row) => ({ value: String(row.id), label: `${row.full_name}${row.emp_code ? ` · ${row.emp_code}` : ''}` }))];
    const workflowOptions = [{ value: '', label: 'All workflows' }, ...(options.workflows || ['manual_follow_up']).map((value) => ({ value, label: workflowLabel(value) }))];
    const outcomeOptions = [{ value: '', label: 'Any last outcome' }, { value: 'none', label: 'Not attempted yet' },
        ...(options.outcomes || Object.keys(OUTCOME_LABELS)).map((value) => ({ value, label: labelOf(OUTCOME_LABELS, value) }))];
    const optionLabel = (list, value) => list.find((item) => item.value === value)?.label || value;
    const activeFilters = [
        filters.customerId && { key: 'customer', label: 'Selected customer', onRemove: () => removeFilter({ customerId: '' }) },
        filters.q && { key: 'search', label: `Search: ${filters.q}`, onRemove: () => { setCustomerSearch(''); removeFilter({ q: '' }); } },
        filters.state !== 'active' && { key: 'state', label: `State: ${stateLabel(filters.state)}`, onRemove: () => removeFilter({ state: 'active' }) },
        filters.branchIds.length > 0 && { key: 'showrooms', label: `${filters.branchIds.length} showroom${filters.branchIds.length === 1 ? '' : 's'}`, onRemove: () => removeFilter({ branchIds: [] }) },
        filters.assigneeId && { key: 'assignee', label: `Assignee: ${optionLabel(assigneeOptions, filters.assigneeId)}`, onRemove: () => removeFilter({ assigneeId: '' }) },
        filters.workflow && { key: 'workflow', label: `Workflow: ${workflowLabel(filters.workflow)}`, onRemove: () => removeFilter({ workflow: '' }) },
        filters.lastOutcome && { key: 'outcome', label: `Last outcome: ${optionLabel(outcomeOptions, filters.lastOutcome)}`, onRemove: () => removeFilter({ lastOutcome: '' }) },
        filters.contactEligibility && { key: 'contact', label: `Contact: ${optionLabel(CONTACT_FILTER_OPTIONS, filters.contactEligibility)}`, onRemove: () => removeFilter({ contactEligibility: '' }) },
        (filters.dueFrom || filters.dueTo) && { key: 'due', label: `Due ${filters.dueFrom ? calendarLabel(filters.dueFrom) : 'any day'} – ${filters.dueTo ? calendarLabel(filters.dueTo) : 'any day'}`, onRemove: () => removeFilter({ dueFrom: '', dueTo: '' }) },
    ].filter(Boolean);
    const showAssigneeFilter = options.assignee_filter !== false && management(user);
    const showroomNames = (ids) => ids.map((id) => showroomOptions.find((row) => row.value === String(id))?.label || String(id));
    const exportTotal = Number(query.data?.total) || 0;
    /* Every page of the APPLIED queue filters (not an unapplied draft), in
       the server's fixed 15-row pages. fetchAllPages fails the export if the
       total moves between pages, so a queue that changes mid-export never
       downloads as complete. One export sequence at a time. */
    const exportTasks = async () => {
        if (exportingRef.current || !exportTotal) return;
        exportingRef.current = true;
        setExporting(true);
        const applied = filters;
        const tid = toast.loading(`Preparing ${customerCount(exportTotal)} ${exportTotal === 1 ? 'follow-up' : 'follow-ups'}…`);
        try {
            /* The first page's echo says which contact filter the server
               applied; fetchAllPages keeps only the rows. */
            let echo = null;
            const all = await fetchAllPages(async ({ page: exportPage }) => {
                const data = await crmApi.followUps({ ...applied, page: exportPage });
                echo ??= data;
                return data;
            });
            const skipped = Number(echo?.contact_restricted_skipped) || 0;
            const meta = {
                report: 'Customer follow-up tasks',
                scope: 'Follow-ups within your access',
                filters: [
                    ['Task state', stateLabel(applied.state)],
                    ['Showrooms', applied.branchIds.length ? showroomNames(applied.branchIds) : 'All your showrooms'],
                    ...(showAssigneeFilter ? [['Assignee', applied.assigneeId ? optionLabel(assigneeOptions, applied.assigneeId) : 'Any assignee']] : []),
                    ['Workflow', applied.workflow ? workflowLabel(applied.workflow) : 'All workflows'],
                    ['Last call outcome', applied.lastOutcome ? optionLabel(outcomeOptions, applied.lastOutcome) : 'Any last outcome'],
                    ['Due from', applied.dueFrom || 'Any day'],
                    ['Due to', applied.dueTo || 'Any day'],
                    ['Contact', exportContactFilter(applied.contactEligibility, echo)],
                    ['Customer', applied.customerId || null],
                    ['Search', applied.q || null],
                ],
                dateBasis: 'Task due date and time; due from/to are India calendar days, end day inclusive; overdue and due today are at the time of export',
                timezone: BUSINESS_TIME_ZONE,
                coverage: 'Follow-up tasks recorded in this app',
                notes: skipped > 0 ? [['Not included', `${customerCount(skipped)} ${skipped === 1 ? 'follow-up' : 'follow-ups'} of customers marked do not contact`]] : [],
            };
            downloadCsv(`customer-follow-ups-${applied.state}-${businessDay()}.csv`, toReportCsv(meta, all.rows, TASK_EXPORT_COLUMNS));
            toast.success(`${customerCount(all.rows.length)} ${all.rows.length === 1 ? 'follow-up' : 'follow-ups'} downloaded.`, { id: tid });
        } catch (error) {
            toast.error(getApiErrorMessage(error, 'Could not prepare the download.'), { id: tid });
        } finally {
            exportingRef.current = false;
            setExporting(false);
        }
    };
    const rows = query.data?.rows || [];
    /* The server echoes the contact filter it applied; an older server
       ignores it, and the page says so rather than implying a filtered list. */
    const contactFilterIgnored = Boolean(filters.contactEligibility) && Boolean(query.data) && query.data.contact_eligibility !== filters.contactEligibility;
    /* The Contact filter is offered only once the server says a request can
       reach it (contact_filter_supported); until then it would do nothing. */
    const contactFilterSupported = query.data?.contact_filter_supported === true;
    const listSkipped = Number(query.data?.contact_restricted_skipped) || 0;
    const leaseMinutes = Number(options.claim_lease_minutes) || LEASE_MINUTES;
    /* The chosen task: its queue row when it is on this page, otherwise the
       last row or detail seen for it (a task opened from another page, or
       one that left the queue after a save), otherwise just its id. */
    const selectedRow = selectedTaskId
        ? rows.find((row) => String(row.id) === selectedTaskId) || (String(selectedSnapshot?.id) === selectedTaskId ? selectedSnapshot : { id: selectedTaskId })
        : null;
    const selectedOnPage = Boolean(selectedTaskId && rows.some((row) => String(row.id) === selectedTaskId));
    const rememberTask = (task) => {
        if (String(task?.id) === selectedTaskId) setSelectedSnapshot((previous) => ({ ...(previous || {}), ...task }));
    };
    /* "My queue · N due today" in the phone drawer: the work queue's own
       due-today count, left out until it has loaded. */
    const todayQ = useApiQuery(['crm', 'work-queue', 'today', 1], ({ signal }) => crmApi.workQueue({ view: 'today', page: 1 }, { signal }),
        { staleTime: 0, enabled: phone && Boolean(selectedTaskId) });
    const dueTodayCount = todayQ.data?.counts && Number.isFinite(Number(todayQ.data.counts.today)) ? Number(todayQ.data.counts.today) : null;
    /* The phone drawer's header (canvas call screen): the provenance label
       over the customer's name, and Open Customer 360 as a 44px icon button
       beside Close, offered only for a customer the viewer may open (OQ-05,
       read from the loaded task once it is there). Customer360.css
       .customer360-call-drawer lays the header out. */
    const headerTask = selectedRow && String(selectedSnapshot?.id) === selectedTaskId ? { ...selectedRow, ...selectedSnapshot } : selectedRow;
    const drawerProfilePath = phone && headerTask && canOpenProfile(user, headerTask) ? `/crm/customer/${headerTask.unique_customer_id}` : null;
    const drawerSub = dueTodayCount === null && !drawerProfilePath ? undefined : <>
        {dueTodayCount !== null && <span className="customer360-provenance">My queue · {customerCount(dueTodayCount)} due today</span>}
        {drawerProfilePath && <AppButton variant="secondary" className="customer360-icon-button customer360-call-drawer__open" icon={<IconExternal size={16} />}
            aria-label="Open Customer 360" title="Open Customer 360" onClick={() => navigate(drawerProfilePath)} />}
    </>;
    /* Live tab counts from the list answer (the same scope, filters, search
       and do-not-contact rules as the list). While another tab loads, the
       last counts stay; a count the server did not send is left off, never
       shown as 0. */
    const countsRef = useRef(null);
    if (query.data?.counts) countsRef.current = query.data.counts;
    const tabCounts = query.data?.counts || (query.isFetching ? countsRef.current : null);
    const tabCount = (value) => (tabCounts && Number.isFinite(Number(tabCounts[value])) ? ` · ${customerCount(tabCounts[value])}` : '');
    const queueTabs = QUEUE_TABS.map((tab) => ({ ...tab, label: `${tab.label}${tabCount(tab.value)}`, id: `follow-ups-queue-tab-${tab.value}`, panelId: QUEUE_PANEL_ID }));
    const queueTab = queueTabs.find((tab) => tab.value === filters.state) || null;
    /* With More filters closed, the applied filters are summarised in one
       line; a state the queue tabs already show, and the search the search
       box already shows, are not repeated there. */
    const summaryFilters = activeFilters.filter((filter) => !(filter.key === 'state' && queueTab) && filter.key !== 'search');
    /* The scope line (canvas "Staff Amit K. (you) · SA"): an RSO's own queue
       in their showrooms, or the showrooms a manager's queue covers. */
    const ownCodes = (options.showrooms || []).map((row) => row.code).filter(Boolean);
    const queueScope = user?.role === 'user'
        ? `Staff ${user?.full_name || user?.name || 'you'} (you)${ownCodes.length ? ` · ${ownCodes.join(', ')}` : ''}`
        : filters.branchIds.length ? showroomNames(filters.branchIds).join(' | ') : 'All your showrooms';
    const lastOutcomeText = (row) => {
        if (row.last_outcome) return `last ${labelOf(OUTCOME_LABELS, row.last_outcome).toLowerCase()} · ${stamp(row.last_attempt_at)}`;
        return row.attempt_count === 0 ? 'not attempted yet' : 'last outcome not recorded';
    };
    const workData = workQ.data;
    const workSkipped = Number(workData?.skipped?.contact_restricted) || 0;
    const workCount = (key) => (workData?.counts && Number.isFinite(Number(workData.counts[key])) ? ` · ${workData.counts[key]}` : '');
    const summaryCount = (key) => (workData?.summary && Number.isFinite(Number(workData.summary[key])) ? customerCount(workData.summary[key]) : undefined);
    const summaryLoading = workQ.loading && !workQ.error;
    const openWork = (row) => {
        const link = row.deep_link || {};
        if (link.path === '/crm/follow-ups') setView('tasks');
        navigate(link.path || '/crm/follow-ups', { state: link.state || undefined });
    };
    const workColumns = [
        { key: 'customer_name', label: 'Customer', render: (row) => <div className="customer360-cell"><span>{row.customer_name || `Customer ${row.customer_code}`}</span><small>{row.branch_code} · ID {row.customer_code}</small></div> },
        { key: 'source', label: 'Work', render: (row) => <div className="customer360-cell"><span className={row.source === 'scheme_callback' ? CHIP_PROVENANCE : CHIP}>{WORK_SOURCE_LABELS[row.source] || customerStatus(row.source)}</span><small className="customer360-remark">{workDetail(row)}</small></div> },
        { key: 'due_date', label: 'Due · IST', render: (row) => (row.due_at ? stamp(row.due_at) : calendarLabel(row.due_date)) },
        { key: 'state', label: 'State', render: workState },
        { key: 'owner_name', label: 'Owner', render: (row) => row.owner_name || 'Not set' },
        { key: 'open', label: 'Open', render: (row) => <AppButton variant="secondary" size="sm" onClick={() => openWork(row)}>{WORK_OPEN_LABELS[row.source] || 'Open'}</AppButton> },
    ];
    return <PageContainer className="customer360-page">
        <TabStrip label="Follow-up workspace views" tabs={viewTabs} value={view} onChange={setView} />
        <div role="tabpanel" id="follow-ups-panel-tasks" aria-labelledby="follow-ups-tab-tasks" hidden={view !== 'tasks'} className={view === 'tasks' ? 'customer360-page' : undefined}>
            {view === 'tasks' && <>
                {/* D-Calling-workspace-deskto-1: page actions stay in view; the
                    long queue policy sits behind an info toggle. */}
                <div className="customer360-workspace__bar">
                    <p className="customer360-note customer360-workspace__policy">
                        Choose a follow-up to call or update it. Nothing here calls or messages a customer.{' '}
                        <AppButton variant="text" size="sm" className="customer360-link" aria-expanded={policyOpen} aria-controls="follow-ups-queue-policy"
                            onClick={() => setPolicyOpen((open) => !open)}>{policyOpen ? 'Hide queue rules' : 'Queue rules'}</AppButton>
                    </p>
                    <div className="customer360-actions">
                        <AppButton variant="secondary" icon={<IconRefresh size={13} />} loading={query.isFetching} onClick={() => query.refetch()}>Refresh</AppButton>
                        <AppButton variant="secondary" icon={<IconDownload size={13} />} loading={exporting} disabled={exporting || !exportTotal} onClick={exportTasks}>Export CSV</AppButton>
                        {canBackfill && <AppButton variant="secondary" onClick={() => setBackfilling(true)}>Thank-you backfill</AppButton>}
                        <AppButton onClick={() => setCreating(true)}>Add follow-up</AppButton>
                    </div>
                </div>
                <p className="customer360-note" id="follow-ups-queue-policy" hidden={!policyOpen}>
                    Completed and cancelled tasks leave the active, due-today and overdue queues. Choose a task to log a call, add notes or update its schedule. No external call or message is sent.
                    {' '}A customer marked do not contact cannot be called. The due-today and overdue queues skip them; every other state lists their follow-ups, labelled.
                    {' '}Celebration calls are logged on the Celebrations register. Each celebration day&apos;s task is kept as its call history, marked completed, so it appears under All states or Completed, never in these queues.
                </p>
                <div className="customer360-workspace">
                    {/* D-Calling-workspace-deskto-9: the queue's scope line is
                        provenance (OQ-18), in ice rather than muted grey. */}
                    <SectionCard title="My queue" sub={queueScope} subTone="provenance"
                        footer={<AppPagination page={query.data?.page || page} pageCount={query.data?.pages || 0} totalRecords={query.data?.total || 0}
                            onChange={setPage} loading={query.isFetching} ariaLabel="Follow-up queue pagination" ariaControls={QUEUE_PANEL_ID} />}>
                        <div className="customer360-queue__tools">
                            <TabStrip label="Follow-up queue" size="sm" tabs={queueTabs} value={filters.state} onChange={(value) => patchFilters({ state: value })} />
                            <div className="customer360-queue__search">
                                <AppSearchBar value={customerSearch} onChange={setCustomerSearch} maxLength={100}
                                    placeholder="Customer, phone or bill" ariaLabel="Search follow-ups by customer, phone or bill" />
                                {!phone && <AppButton variant="secondary" className="customer360-icon-button" icon={<IconFunnel size={16} />} aria-label="More filters"
                                    aria-expanded={filtersOpen} aria-controls="follow-ups-more-filters" onClick={() => setFiltersOpen((open) => !open)} />}
                            </div>
                            {filters.q && query.data?.search_bills === 'unavailable' && <p className="customer360-note" role="status">
                                Bill numbers could not be searched right now; names, customer codes and phone numbers were.
                            </p>}
                            {/* Always rendered, so More filters' aria-controls names a
                                real element; hidden while collapsed on wider screens. */}
                            <div id="follow-ups-more-filters" className="customer360-queue__filters" hidden={!phone && !filtersOpen}>
                                <form noValidate onSubmit={apply}>
                                    <AppFilterBar className="customer360-mis-filters" onReset={reset} onApply={apply} applyLabel="Apply filters" activeFilters={activeFilters} activeCount={activeFilters.length}
                                        actions={<AppButton type="submit">Apply filters</AppButton>}>
                                        <AppDropdown label="Task state" value={draft.state} onChange={edit('state')} searchable={false} allowClear={false}
                                            options={Object.keys(STATE_LABELS).map((value) => ({ value, label: STATE_LABELS[value] }))} />
                                        <AppDropdown multiple label="Showrooms" value={draft.branchIds} onChange={edit('branchIds')} placeholder="All your showrooms" options={showroomOptions} loading={optionsQ.loading} />
                                        {showAssigneeFilter && <AppDropdown label="Assignee" value={draft.assigneeId} onChange={edit('assigneeId')} options={assigneeOptions} loading={optionsQ.loading} />}
                                        <AppDropdown label="Workflow" value={draft.workflow} onChange={edit('workflow')} options={workflowOptions} searchable={false} />
                                        <AppDropdown label="Last call outcome" value={draft.lastOutcome} onChange={edit('lastOutcome')} options={outcomeOptions} searchable={false} />
                                        {(contactFilterSupported || Boolean(draft.contactEligibility)) && <AppDropdown label="Contact" value={draft.contactEligibility} onChange={edit('contactEligibility')} options={CONTACT_FILTER_OPTIONS} searchable={false} />}
                                        <AppDatePicker label="Due from · IST" value={draft.dueFrom} onChange={edit('dueFrom')} max={draft.dueTo || undefined} />
                                        <AppDatePicker label="Due to · IST" value={draft.dueTo} onChange={edit('dueTo')} min={draft.dueFrom || undefined} error={validation || undefined} />
                                    </AppFilterBar>
                                </form>
                            </div>
                            {!phone && !filtersOpen && summaryFilters.length > 0 && <p className="customer360-note customer360-queue__applied" role="status">
                                Filtered · {summaryFilters.map((filter) => filter.label).join(' · ')}{' '}
                                <AppButton variant="text" size="sm" onClick={reset}>Clear filters</AppButton>
                            </p>}
                            {JSON.stringify(draft) !== JSON.stringify(filters) && <p className="customer360-note" role="status">Filters changed. Apply filters to update the queue.</p>}
                            {optionsQ.error && <p role="alert" className="customer360-note">Showroom and assignee filters could not load. <AppButton variant="text" onClick={() => optionsQ.refetch()}>Retry filters</AppButton></p>}
                            {contactFilterIgnored && <p className="customer360-note" role="status">The contact filter was not applied by the server, so this list is not filtered by contact. Do-not-contact customers are still labelled.</p>}
                            {listSkipped > 0 && <p className="customer360-note" role="status">
                                {customerCount(listSkipped)} {listSkipped === 1 ? 'follow-up is' : 'follow-ups are'} not listed because the customer asked not to be contacted.
                                {' '}{contactFilterSupported ? 'Choose Contact: All customers to include them.' : 'They stay listed, labelled Do not contact, in the Active queue.'}
                            </p>}
                            {query.backgroundError && <p role="status" className="customer360-note">Refresh failed. Previously loaded tasks remain visible.</p>}
                        </div>
                        <div id={QUEUE_PANEL_ID} role="tabpanel" aria-labelledby={queueTab ? queueTab.id : undefined} aria-label={queueTab ? undefined : `Follow-up queue · ${stateLabel(filters.state)}`}
                            aria-busy={query.isFetching || undefined} className="customer360-queue__panel">
                            {query.error && !query.data ? (
                                <div className="sov-card__state sov-card__state--error" role="alert">
                                    <div className="sov-card__state-copy"><strong>Follow-ups could not load</strong><span>{query.error || LIST_LOAD_FAILED}</span></div>
                                    <AppButton variant="secondary" size="sm" loading={query.isFetching} onClick={() => query.refetch()}>Try again</AppButton>
                                </div>
                            ) : !query.data ? (
                                <div className="sov-card__state sov-card__state--loading">
                                    <span className="sr-only">Loading follow-ups</span>
                                    {Array.from({ length: 4 }, (_, index) => <span className="sov-card__sk-line" key={index} aria-hidden />)}
                                </div>
                            ) : rows.length === 0 ? (
                                <div className="sov-card__state sov-card__state--empty" role="status">
                                    <div className="sov-card__state-copy"><strong>No Follow-ups In This Queue</strong><span>Choose another queue, clear a filter or add an internal follow-up.</span></div>
                                </div>
                            ) : <QueueList rows={rows} selectedId={selectedTaskId} onSelect={selectTask} user={user} leaseMinutes={leaseMinutes} metaText={lastOutcomeText} />}
                        </div>
                    </SectionCard>
                    {!phone && <div className="customer360-workspace__panel">
                        <SectionCard title="Call panel" sub={selectedTaskId ? `Task ${selectedTaskId}${selectedOnPage ? '' : ' · not on this page of the queue'} · India time` : 'India time'} subTone="provenance"
                            empty={!selectedTaskId} emptyTitle="Choose a follow-up from your queue"
                            emptyMessage="The customer, the dial card and the three call steps open here. Your queue stays in view while you call."
                            right={selectedTaskId ? <AppButton variant="text" disabled={taskBusy} onClick={closeTask}>Close task</AppButton> : undefined}>
                            {selectedRow && <TaskDetail key={selectedTaskId} row={selectedRow} onSaved={refreshed} onTask={rememberTask} onBusyChange={setTaskBusy}
                                onLeave={closeTask} initialAction={selectedTaskId === focusTaskId ? focusAction : null} />}
                        </SectionCard>
                    </div>}
                </div>
                {/* D-Calling-workspace-mobile-1: on phones the chosen task opens in
                    a full-width drawer. Its header carries "My queue · N due
                    today", the customer's name and the Open Customer 360 icon
                    button; its guard reads the call draft and waits for a save in
                    flight (busy); the save bar is pinned in the drawer footer. */}
                {phone && selectedRow && <FormDrawer open title={selectedRow.customer_name || 'Follow-up task'} onClose={closeDrawer}
                    width="var(--drawer-w-responsive)" isDirty={drawerDirty} busy={taskBusy} className="customer360-call-drawer"
                    sub={drawerSub}
                    discardTitle="Discard Call Log Draft?" discardMessage="Your unsaved call log and task changes will be discarded. Saved history stays." discardConfirmLabel="Discard draft"
                    footer={<div className="customer360-drawer-actions" ref={setDrawerFooter} />}>
                    <TaskDetail key={selectedTaskId} row={selectedRow} layout="drawer" footerNode={drawerFooter} onSaved={refreshed} onTask={rememberTask}
                        onDirtyChange={setDrawerDirty} onBusyChange={setTaskBusy} controlRef={taskControl} onLeave={closeTask}
                        initialAction={selectedTaskId === focusTaskId ? focusAction : null} />
                </FormDrawer>}
            </>}
        </div>
        <div role="tabpanel" id="follow-ups-panel-work" aria-labelledby="follow-ups-tab-work" hidden={view !== 'work'} className={view === 'work' ? 'customer360-page' : undefined}>
            {/* D-Calling-workspace-deskto-9: the business date is provenance
                (OQ-18) — which day these figures are for — so it reads in ice. */}
            {view === 'work' && <SectionCard title="Today's work" sub={`Business date ${calendarLabel(workData?.business_date || businessDay())} · India time`} subTone="provenance"
                right={<AppButton variant="secondary" size="sm" loading={workQ.isFetching} onClick={() => workQ.refetch()}>Refresh</AppButton>}>
                <div style={STACK}>
                    <TabStrip label="Work queue" size="sm" value={workView} onChange={(value) => { setWorkView(value); setWorkPage(1); }}
                        tabs={[['today', 'Due today'], ['overdue', 'Overdue']].map(([value, text]) => ({ value, label: `${text}${workCount(value)}`, id: `follow-ups-work-tab-${value}`, panelId: WORK_PANEL_ID }))} />
                    <div role="tabpanel" id={WORK_PANEL_ID} aria-labelledby={`follow-ups-work-tab-${workView}`} style={STACK}>
                        <ResponsiveGrid mobile={3} tablet={3} desktop={3}>
                            <KpiCard label="Follow-ups" value={summaryCount('tasks')} loading={summaryLoading} />
                            {/* D-Calling-workspace-deskto-9: the register window is
                                provenance, so the sub wears the ice tone. */}
                            <KpiCard label="Kitty callbacks" value={summaryCount('scheme_callbacks')} loading={summaryLoading}
                                sub="This month's register" subTone="provenance" />
                            {workView === 'today'
                                ? <KpiCard label="Occasions" value={summaryCount('occasions')} loading={summaryLoading} />
                                : <KpiCard label="Occasions" value="—" sub="Due on the day only" />}
                        </ResponsiveGrid>
                        <p className="customer360-note">
                            Follow-ups, promised Kitty callbacks and today&apos;s unwished birthdays and anniversaries within your access. This list is read-only: open an item to work it on its own page.
                            {' '}Kitty callbacks come from this month&apos;s scheme calling register. A callback promised last month for a day of this month is listed until this month&apos;s account has a call of its own.
                        </p>
                        {workSkipped > 0 && <p role="status" className="customer360-note">
                            {customerCount(workSkipped)} {workSkipped === 1 ? 'item is' : 'items are'} not listed because the customer asked not to be contacted. Their follow-ups stay in the Active queue of Follow-up tasks, labelled Do not contact.
                        </p>}
                        {workQ.backgroundError && <p role="status" className="customer360-note">Refresh failed. Previously loaded work remains visible.</p>}
                        <AppDataTable caption="Today's work queue" columns={workColumns} rows={workData?.rows || []} getRowId={(row) => `${row.source}:${row.source_id}`}
                            loading={workQ.loading && !workQ.error} error={workQ.error ? 'Work queue could not load.' : null} onRetry={() => workQ.refetch()}
                            refreshing={workQ.isFetching && Boolean(workData)}
                            emptyTitle={workView === 'today' ? 'Nothing Due Today' : 'Nothing Overdue'}
                            emptyMessage={workView === 'today' ? 'No follow-up, Kitty callback or occasion is due today in your access.' : 'No follow-up or Kitty callback is past its due day in your access.'}
                            pagination={{ page: workData?.page || workPage, pageCount: workData?.pages || 0, totalRecords: workData?.total || 0, onChange: setWorkPage, loading: workQ.isFetching }}
                            mobileCard={(row) => <MobileDataCard title={row.customer_name || `Customer ${row.customer_code}`} meta={`${WORK_SOURCE_LABELS[row.source] || row.source} · ${row.branch_code}`} fields={[
                                { label: 'Work', value: workDetail(row) }, { label: 'Due · IST', value: row.due_at ? stamp(row.due_at) : calendarLabel(row.due_date) },
                                { label: 'State', value: workState(row) }, { label: 'Owner', value: row.owner_name || 'Not set' },
                            ]} actions={<AppButton variant="secondary" size="sm" onClick={() => openWork(row)}>{WORK_OPEN_LABELS[row.source] || 'Open'}</AppButton>} />} />
                    </div>
                </div>
            </SectionCard>}
        </div>
        <div role="tabpanel" id="follow-ups-panel-mis" aria-labelledby="follow-ups-tab-mis" hidden={view !== 'mis'} className={view === 'mis' ? 'customer360-page' : undefined}>
            {view === 'mis' && <FollowUpMis filters={filters} showroomOptions={showroomOptions}
                assigneeLabel={filters.assigneeId ? optionLabel(assigneeOptions, filters.assigneeId) : ''} />}
        </div>
        {canManageDispositions && <div role="tabpanel" id={DISPOSITION_TAB.panelId} aria-labelledby={DISPOSITION_TAB.id} hidden={view !== DISPOSITION_TAB.value}
            className={view === DISPOSITION_TAB.value ? 'customer360-page' : undefined}>
            {view === DISPOSITION_TAB.value && <DispositionAdmin workflowNames={options.workflows || ['manual_follow_up']} onSaved={async () => {
                await queryClient.invalidateQueries({ queryKey: ['crm', 'follow-up-filter-options'] });
                await queryClient.invalidateQueries({ queryKey: ['crm', 'follow-ups'] });
            }} />}
        </div>}
        {backfilling && canBackfill && <ThankYouBackfill showroomOptions={showroomOptions} onClose={() => setBackfilling(false)} onGenerated={refreshed} />}
        {creating && <CreateFollowUp initialCustomerId={filters.customerId} billReferences={options.bill_references === true}
            onCancel={() => setCreating(false)} onSaved={async () => { setCreating(false); await refreshed(); }} />}
    </PageContainer>;
}
