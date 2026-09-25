import { DateField } from "../../anvatrix/Fields.jsx";import { useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { crmApi } from '../../api/crm.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useClientPager } from '../../components/shared/useClientPager.js';
import { IconArrowL, IconCake, IconChevR, IconGift, IconHeart, IconLock, IconPhone, IconPlus, IconRefresh } from '../../components/ui/Icons.jsx';
/* The audited unlink takes a mandatory reason, in the app's one reason dialog.
   A native browser confirm is forbidden here (AGENTS.md). */
import { ConfirmWithReasonDialog } from '../../components/ui/ConfirmWithReasonDialog.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { PageHeader, Surface, Section } from '../../anvatrix/Chrome.jsx';
import { Button, IconButton } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows, Stat } from '../../anvatrix/Data.jsx';
import { MISSING } from '../../anvatrix/format.js';
import {
  customerCalendarDate, customerCount, customerDate, customerDayMonth, customerMoney, customerMoneyExact, customerMoneyFull, customerOverdueDays,
  customerShortStamp, customerStatus } from
'./components/customerDisplay.js';

/* Map a related-section column config onto Anvatrix RecordList items. With
   `config.openKey` (a list whose row expands), only the open row renders its
   expansion: a collapsed card's body stays in the document, so rendering
   every row's bill detail read one detail per bill on the page before any
   was opened. */
function relatedRecordItems(rows, config) {
  const { openKey } = config;
  const cols = config.columns || [];
  return rows.map((row, index) => {
    const id = String(config.getId?.(row, index) ?? index);
    const head = cols[0];
    /* The card's headline figure: the named column, else the last one. */
    const tail = (config.figureKey && cols.find((col) => col.key === config.figureKey))
      || (cols.length > 1 ? cols[cols.length - 1] : null);
    const cell = (col) => typeof col?.render === 'function' ? col.render(row) : row[col?.key] ?? '—';
    /* The card head is the row's disclosure button, so a link cannot sit in
       it (it could not be focused or tapped on its own, web-12): a column
       whose cell is a link gives the head its plain text, and the link stays
       among the card's facts. */
    return {
      id,
      title: head ? (typeof head.title === 'function' ? head.title(row) : cell(head)) : id,
      figure: tail && tail !== head ? cell(tail) : undefined,
      facts: cols.map((col) => ({
        k: col.label || col.key,
        v: cell(col)
      })),
      actions: config.expand?.render && (openKey === undefined || openKey === id) ? config.expand.render(row) : undefined
    };
  });
}

/* Customer 360 (W4-04, rebuilt to the owner-approved canvas in U069). The
   profile summary loads first: an identity card (initials, name, IDs, segment
   chips, 'Log a call' / 'Add follow-up' / Refresh, ten identity facts and a
   provenance footer; not collapsible), an "All available history" card, a
   "Current" card and the collapsed "Selected period" card. Below them one
   tablist (Overview, Bills, Payments, Kitty, Calls & follow-ups, Timeline):
   each tab mounts on its first selection and every related section loads on
   its own and owns its error and retry. Overview reads the first page of the
   timeline, Kitty and bills once the profile has loaded (DESIGN-R1-G3: the
   latest six events as a rail, two Kitty accounts, three recent bills that
   open in Bills). Missing data is shown as "—" or an explicit state, never as
   zero. Amounts arrive as NUMERIC strings and are converted with Number()
   only for display. */

const PAYMENT_MODES = ['cash', 'cc', 'cheque', 'cn', 'neft', 'upi', 'app', 'adv', 'bok', 'coa', 'gep', 'grn', 'ibt', 'sep', 'sls', 'credit'];
/* The Celebrations correct-date route allows exactly these roles (allowCelebManage). */
const DATE_CORRECTION_ROLES = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager'];
const ACCESS_SCOPE_LABELS = {
  full_business: 'All customers',
  authorized_showrooms: 'Customers of your showrooms',
  own_and_assigned_customers: 'Your customers and assigned follow-ups'
};
/* Owner decision OQ-05: below full business the figures are labelled as the
   viewer's access, never as all available bill records. */
const WITHIN_ACCESS = 'Within your access';
const ALL_BILL_RECORDS = 'All available bill records';
/* OQ-05: phone and email are masked below manager, except on the RSO's own
   assigned tasks. */
const MASKED_CONTACT_NOTE = 'Masked for your role · full value on your assigned calls';
/* OB-23 (owner decision 20-Sep-2026, batch 12): a customer's showroom IDs are
   linked across showrooms AUTOMATICALLY on the mobile number alone. The profile
   must SAY so, because a shared family number can put two people into one
   profile, and it must offer an administrator the unlink. Only super_admin and
   admin may record one (LINK_OVERRIDE_ROLES); the server checks again, and
   linked_identity.can_unlink is the server's own answer. */
const IDENTITY_LINK_ENTITY = 'customer_identity';
const AUTO_LINK_NOTICE = 'These showroom customer IDs were linked automatically from the mobile number, not by a person.';
const IDENTITY_LINK_LABELS = {
  self: 'This showroom',
  mobile: 'Linked automatically from the mobile number',
  manual: 'Linked by an administrator'
};
/* Why a customer can never auto-link, in the owner's own terms. */
const NOT_LINKABLE_REASONS = {
  blank: 'No mobile number is recorded, so this ID never links to another showroom.',
  shorter_than_10_digits: 'The mobile number has fewer than 10 digits, so this ID never links to another showroom.',
  does_not_start_6_to_9: 'The mobile number is not an Indian mobile number, so this ID never links to another showroom.',
  all_same_digit: 'The mobile number is a placeholder (every digit the same), so this ID never links to another showroom.',
  straight_run: 'The mobile number is a straight run of digits, so this ID never links to another showroom.'
};
/* OB-18 (3): the relationship owner moves with the most recent contact. */
const RELATIONSHIP_SOURCE_LABELS = { sale_bill: 'most recent sale bill', kitty_enrolment: 'most recent Kitty enrolment' };
const RELATIONSHIP_NOTE = 'The RSO of the most recent contact, not permanent ownership.';
/* crypto.randomUUID needs a secure context (HTTPS or localhost); over plain
   HTTP on the showroom LAN only getRandomValues exists. Both forms match the
   server's request-key pattern, as in the Customer Directory. */
const newRequestKey = () => {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === 'function') return cryptoApi.randomUUID();
  const bytes = new Uint8Array(16);
  cryptoApi.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
};

/* Owner decision OQ-14 (U209): only real sale bills count as bills. */
const SALE_BILLS_ONLY = 'Sale bills only · advance and booking payments are under Payments';
const TIMELINE_ERROR = 'These customer records could not load. Try again.';
/* Do not contact (W9-02, owner decision OQ-06): captured in the app from a
   follow-up, by any staff member with a reason; cleared only by a branch
   manager or above. The profile shows the state, its reason and where it was
   recorded (contact_preference). */
const CONTACT_PREFERENCE_LABELS = { unknown: 'No restriction recorded', allowed: 'Contact allowed', do_not_call: 'Do not call', do_not_contact: 'Do not contact' };
/* WhatsApp consent (OB-19, owner decision 20-Sep-2026): consent is ASSUMED
   YES for every customer. Nothing was ever asked and nothing was ever
   recorded, so the assumed state must READ as an assumption and never as a
   recorded consent — "Assumed yes", with the assumption spelled out beside
   it. The only state that IS recorded is the exception: a customer who said
   no. Do-not-contact is a separate rule and still blocks contact regardless. */
const WHATSAPP_ASSUMED_LABEL = 'Assumed yes';
const WHATSAPP_NO_LABEL = 'No';
const WHATSAPP_ASSUMED_NOTE = 'Assumed, not recorded · no consent was ever collected for this customer';
const WHATSAPP_BLOCKED_NOTE = 'Do not contact applies regardless · no WhatsApp may be sent';
const CONTACT_SOURCE_LABELS = { call_disposition: "a follow-up call's answer", follow_up_action: 'a follow-up action', customer_profile: 'the customer record' };
const INACTIVITY_LABELS = {
  within_3: 'Purchased within 3 months',
  months_3_6: 'No purchase in 3–6 months',
  months_6_12: 'No purchase in 6–12 months',
  months_12_plus: 'No purchase in 12+ months',
  never_purchased: 'Never purchased in complete history',
  history_unknown: 'Purchase history unknown'
};
const INACTIVITY_REASONS = {
  last_qualifying_purchase: 'Based on the last observed qualifying purchase',
  purchase_after_as_of: 'The last purchase is dated after the as-of date',
  history_start_unknown: 'The sales history start for this showroom is not confirmed',
  customer_created_date_unknown: 'The customer created date is not recorded',
  created_before_history_start: 'The customer was created before the confirmed sales history start',
  coverage_incomplete: 'Sales history for this showroom has unhealed gaps',
  coverage_unknown: 'Sales history coverage for this showroom is unknown',
  no_qualifying_purchase_in_complete_history: 'No qualifying purchase in complete sales history'
};
const STALE_REASONS = {
  older_than_26h: 'the last refresh is older than 26 hours',
  refresh_failed: 'the latest refresh failed',
  never_recorded: 'no refresh has been recorded',
  unavailable: 'freshness could not be read'
};
const BILL_STATUS_TONES = {
  qualifying: 'is-good',
  partially_returned: 'is-warn',
  fully_returned: 'is-bad',
  return_only: 'is-bad',
  invalid_lines: 'is-bad',
  payment_document_only: ''
};
const TIMELINE_TYPE_LABELS = {
  purchase: 'Purchase',
  return: 'Return',
  payment_document: 'Payment document',
  payment_reversal: 'Payment reversal',
  kitty_opened: 'Kitty opened',
  kitty_closed: 'Kitty closed',
  kitty_last_payment_source_reported: 'Last Kitty payment (source-reported)',
  scheme_call: 'Scheme call',
  manual_call: 'Manual call attempt',
  celebration_call: 'Celebration call',
  rso_change_detected_at_sync: 'RSO change detected at sync',
  customer_created_source: 'Customer created (source)',
  imported_into_erp: 'Imported into ERP',
  /* U204: manual link corrections (crm.customer_link_overrides). */
  link: 'Manual link correction',
  unlink: 'Manual unlink',
  /* DESIGN-R2-G3-FU3: the two ninth-batch calling events reach this timeline
     through crm.customer_activity_events, named exactly as Customer
     Follow-ups names them. Without these the generic fallback rendered
     'task_hand_over' as "Task hand over". The workflow itself needs no entry:
     customerStatus('callback') already reads "Callback". */
  callback_task_created: 'Callback task created',
  task_hand_over: 'Task handed over'
};
const SOURCE_LABELS = {
  sales: 'Sales',
  payments: 'Payments',
  kitty: 'Kitty',
  scheme_calling: 'Scheme calling',
  follow_up: 'Follow-ups',
  celebration: 'Celebrations',
  crm_sync: 'CRM sync',
  customer_master: 'Customer master',
  customer_links: 'Link corrections'
};
const ARM_LABELS = {
  follow_up_activity: 'follow-up activity',
  follow_up_calls: 'follow-up call attempts',
  follow_up: 'follow-up call attempts',
  link_overrides: 'manual link corrections'
};
/* Overview (U069, canvas): the latest six events, two Kitty accounts and
   three recent bills; each list links to its full tab. */
const RECENT_ACTIVITY_LIMIT = 6;
const OVERVIEW_KITTY_LIMIT = 2;
const OVERVIEW_BILL_LIMIT = 3;
/* A timeline event's own status as a chip: success for a reached or
   qualifying outcome, warning for a partial return, danger for a failed or
   overdue one; anything else stays neutral. */
const EVENT_STATUS_TONES = {
  qualifying: 'is-good', connected: 'is-good', interested: 'is-good', resolved: 'is-good', wished: 'is-good', completed: 'is-good', paid_resolved: 'is-good',
  partially_returned: 'is-warn', callback_requested: 'is-warn', payment_promised: 'is-warn',
  fully_returned: 'is-bad', return_only: 'is-bad', invalid_lines: 'is-bad', overdue: 'is-bad', wrong_number: 'is-bad', unlink: 'is-bad'
};
/* The rail dot: purchase and return use their category tokens, an overdue
   event the danger tone, everything else the neutral ring. */
const activityDot = (row) => {
  if (row.status === 'overdue' || row.overdue === true) return 'overdue';
  if (row.event_type === 'purchase') return 'purchase';
  if (row.event_type === 'return') return 'return';
  return 'event';
};
/* Kitty state from the source snapshot only: a close date means Closed; an
   actionable account is Active; anything else is named as it is. */
const kittyState = (row) => {
  if (row.account_close_date) return { label: 'Closed', tone: '' };
  if (row.is_actionable) return { label: 'Active', tone: 'is-good' };
  return { label: 'Not actionable', tone: '' };
};
const SOURCE_SYSTEM_LABELS = { jeweldb_customer_master: 'JewelDB customer master' };
const OCCASION_LABELS = { birthday: 'Birthday', anniversary: 'Anniversary', birthday_and_anniversary: 'Birthday and anniversary' };
const FIELD_LABELS = {
  customer_name: 'name',
  customer_id: 'customer code',
  mobile: 'mobile',
  email: 'email',
  showroom: 'showroom',
  rso_name: 'source RSO',
  created_date: 'created date',
  birthday: 'birthday',
  anniversary: 'anniversary',
  follow_up_assignee: 'follow-up assignee',
  contact_preference: 'contact preference (do not contact)',
  whatsapp_consent: 'WhatsApp consent (opt-out only)',
  bills: 'bills',
  payments: 'payments',
  kitty_accounts: 'Kitty accounts'
};
const ELIGIBLE_DEFINITION = 'Eligible sale bills (owner decision OQ-14, MIS definition): a positive sale line, no invalid lines and net above zero, linked only to this customer. Advance and booking payments are payments, never bills.';
/* Kitty amount fields keep their JewelDB source names until the owner
   confirms what they mean (OQ-14, still open). */
const JEWELDB_SOURCE = 'as recorded in JewelDB';
/* Occasion dates in or before this year keep a real day and month but no
   real year (C360-25, crmInsights.occasionYearKnown). */
const OCCASION_YEAR_UNKNOWN_MAX = 1900;

const present = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
/* D-Customer-360-profile-web-7: amounts in KPI values and table cells are
   full Indian-grouped rupees ("₹3,24,300", "−₹18,500"); the exact figure,
   with paise, is the tooltip. Missing is bare "No data", never ₹0 and never
   an em dash. Compact values (customerMoney) remain only in secondary lines
   such as mode summaries. */
const figureMoney = (value) => present(value) ? customerMoneyExact(value) : MISSING.noData;
const figureCount = (value) => present(value) ? customerCount(value) : MISSING.noData;
const money = (value) => present(value)
  ? <span title={customerMoneyFull(value)}>{customerMoneyExact(value)}</span>
  : MISSING.noData;
/* A return is shown as a negative amount; a zero return stays 0, never -0
   (Intl prints "-₹0" for negative zero). Missing stays null ("No data"). */
const negativeOf = (value) => present(value) ? Number(value) === 0 ? 0 : -Math.abs(Number(value)) : null;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}/;
/* A DATE is a calendar day, never an instant: DD-Mon-YYYY through the shared
   prettyDate (customerCalendarDate), without a time-zone shift. */
const calendarDate = customerCalendarDate;
/* An occasion with a placeholder year shows day and month only, never "1900". */
const occasionYearKnown = (value, serverFlag) => {
  if (typeof serverFlag === 'boolean') return serverFlag;
  return typeof value === 'string' && ISO_DAY.test(value) ? Number(value.slice(0, 4)) > OCCASION_YEAR_UNKNOWN_MAX : null;
};
/* `short` (the identity facts) leaves the year note to the fact's own sub. */
const occasionDate = (value, serverFlag, { short = false } = {}) => {
  if (typeof value !== 'string' || !ISO_DAY.test(value)) return '—';
  if (occasionYearKnown(value, serverFlag) !== false) return calendarDate(value);
  const dayMonth = customerDayMonth(value);
  return short ? dayMonth : `${dayMonth} (year not recorded)`;
};
/* An instant in India time, "14-Sep-2026 · 11:30 IST": the same shared
   customerDate stamp every CRM page uses (DD-Mon-YYYY, 24-hour). */
const istStamp = (value) => {
  const stamp = value ? customerDate(value, true) : '—';
  return stamp === '—' ? stamp : `${stamp} IST`;
};
const todayIst = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const dayNumber = (value) => Date.parse(`${String(value).slice(0, 10)}T00:00:00Z`) / 86400000;
const fyLabel = (fy) => present(fy) ? `FY ${fy}-${String(Number(fy) + 1).slice(2)}` : 'FY not set';
const billParts = (uniqueBillId) => {
  const match = /^(\d{4})\/(\d+)\/(.+)$/.exec(String(uniqueBillId || ''));
  return match ? { fy: Number(match[1]), branchId: Number(match[2]), invoice: match[3] } : null;
};
const plural = (count, one, many = `${one}s`) => `${customerCount(count)} ${Number(count) === 1 ? one : many}`;
const measureFormat = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 });
const modeSummary = (row) => {
  const modes = PAYMENT_MODES.filter((key) => present(row?.[key]) && Number(row[key]) !== 0);
  return modes.length ? modes.map((key) => `${key.toUpperCase()} ${customerMoney(row[key])}`).join(' · ') : 'No mode amounts recorded';
};
const daysUntilText = (days) => {
  if (!present(days)) return '';
  const n = Number(days);
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  return `in ${customerCount(n)} days`;
};

/* D-Customer-360-profile-web-8: the Category Mix and bill-item categories by
   their owner names (CustomerMis CATEGORY_LABELS; U067: the short label stays
   PJWS with "Antique / PJWS" beside it). Rendered as ax-list-meta (chart
   swatches were not danger/success/warning/info).
   The sales slugs are gold-plain, diamond-jewellery, pjws and others; the
   short forms are accepted too. */
const CATEGORY_LABELS = {
  'gold-plain': { label: 'Gold plain', tone: 'gold' },
  gold: { label: 'Gold', tone: 'gold' },
  'diamond-jewellery': { label: 'Diamond', tone: 'diamond' },
  diamond: { label: 'Diamond', tone: 'diamond' },
  pjws: { label: 'PJWS', sub: 'Antique / PJWS', tone: 'pjws' },
  antique: { label: 'PJWS', sub: 'Antique / PJWS', tone: 'pjws' },
  others: { label: 'Others', tone: 'others' }
};
const categoryOf = (value) => CATEGORY_LABELS[String(value || '').trim().toLowerCase()] || null;
const categoryText = (value) => {
  const category = categoryOf(value);
  return category ? category.label : customerStatus(value);
};
const CategoryLabel = ({ value }) => {
  const category = categoryOf(value);
  if (!category) return <span>{customerStatus(value)}</span>;
  return (
    <span className="ax-list-meta">
                <span>{category.label}</span>
                {category.sub && <small>{category.sub}</small>}
            </span>);

};

/* Customer 360 segment / status words use ax-list-meta (Anvatrix). Token
   color only for warn → warning, bad → danger, success → success. Neutral
   facts and provenance (Kitty, as-of stamps) stay default meta — no brand
   invent. Kind ("Segment", "Kitty" …) stays screen-reader only. */
const CHIP_TONE_STYLE = {
  warn: { color: 'var(--warning)' },
  bad: { color: 'var(--danger)' },
  success: { color: 'var(--success)' },
};
const Chip = ({ kind, tone = 'neutral', icon, title, children }) =>
<span className="ax-list-meta" style={CHIP_TONE_STYLE[tone]} title={title}>
        {icon && <span className="customer360-chip__icon" aria-hidden>{icon}</span>}
        {kind && <><span className="sr-only">{kind}</span><span className="sr-only">: </span></>}
        <span>{children}</span>
    </span>;

const ProvenanceChip = (props) => <Chip tone="provenance" {...props} />;
const INACTIVITY_RISK = new Set(['months_3_6', 'months_6_12', 'months_12_plus']);
const OCCASION_ICONS = { birthday: IconCake, anniversary: IconHeart };
const STATUS_TONE_STYLE = {
  'is-good': { color: 'var(--success)' },
  'is-warn': { color: 'var(--warning)' },
  'is-bad': { color: 'var(--danger)' },
  'is-info': { color: 'var(--info)' },
};
const StatusChip = ({ tone, title, children }) =>
<span className="ax-list-meta" style={STATUS_TONE_STYLE[tone]} title={title}>{children}</span>;

/* U202: a bill or Kitty account counted here by a current manual link. The
   tooltip, and the mobile field, say who linked it, when and why. */
const manualLinkDetail = ({ linkedBy, reason, at }) => [
`Manually linked by ${linkedBy || 'an administrator'}${at ? ` on ${istStamp(at)}` : ''}`,
reason ? `Reason: ${reason}` : ''].
filter(Boolean).join(' · ');
const isManualLink = (row) => row?.link_method === 'manual';
const ManualLinkBadge = ({ row }) => isManualLink(row) ?
<StatusChip tone="is-info" title={manualLinkDetail({ linkedBy: row.linked_by_name, reason: row.link_reason, at: row.linked_at })}>Manual link</StatusChip> :
null;
const manualLinkField = (row) => isManualLink(row) ?
[{ label: 'Link', value: `Manual link · ${manualLinkDetail({ linkedBy: row.linked_by_name, reason: row.link_reason, at: row.linked_at })}` }] :
[];

/* The as-of line of a related list: an ice provenance chip, then the Stale
   warning and its reason when the data is stale (D-Customer-360-profile-web-10). */
const FreshnessNote = ({ asOf, stale, staleReason, label = 'Linked bills' }) =>
<p className="customer360-note customer360-note--asof" role={stale ? 'status' : undefined}>
        <ProvenanceChip>{label} as of {asOf ? istStamp(asOf) : 'an unknown time'}</ProvenanceChip>
        {stale && <><StatusChip tone="is-warn">Stale</StatusChip> <span>{STALE_REASONS[staleReason] || customerStatus(staleReason)}</span></>}
    </p>;


/* D-Customer-360-profile-web-14: a list that has no record shows no pager.
   "Total pages: 0 | Records: 0 · Page 0" reads as a real figure of nothing and
   every control in it is already inert. A bill's own lists are in memory
   before they render, so nothing else can change the count. */
const pagerTable = (pager, ariaLabel) => pager.filteredTotal ? {
  page: pager.page,
  pageCount: pager.pages,
  totalRecords: pager.filteredTotal,
  onChange: pager.setPage,
  ariaLabel
} : undefined;

/* ─── Bill detail: sale lines, return lines and payment documents of one
   linked bill inside its financial year ─────────────────────────────────── */
function BillDetail({ customerId, billId, recorded }) {
  const query = useApiQuery(['crm', 'customer-bill', { customerId, billId }],
  ({ signal }) => crmApi.customerBill(customerId, billId, { signal }), { staleTime: 0 });
  const detail = query.data;
  const itemsPager = useClientPager(detail?.items);
  const returnsPager = useClientPager(detail?.return_lines);
  const documentsPager = useClientPager(detail?.documents);

  if (query.error && !detail) {
    return (
      <div className="customer360-detail">
                <Banner
                    tone="danger"
                    title="Bill detail could not load"
                    body="Check your access or try again. The bill list is unchanged."
                    action={<Button label="Try again" variant="secondary" size="sm" onClick={() => query.refetch()} disabled={query.isFetching} />}
                />
            </div>);

  }
  if (!detail) {
    return (
      <div className="customer360-detail" aria-busy="true">
                <span className="sr-only">Loading bill detail</span>
                <SkeletonRows count={3} />
            </div>);

  }

  const bill = detail.bill || {};
  const status = detail.status;
  const reconciliation = detail.reconciliation;
  const parts = detail.sections || {};
  const invoice = bill.invoice_no || billParts(billId)?.invoice || billId;
  const lineColumns = [
  { key: 'tagid', label: 'Tag', render: (row) => <div className="customer360-cell"><span>{row.tagid || 'Not recorded'}</span><small>{row.tagno ? `Tag no ${row.tagno}` : calendarDate(row.sale_date)}</small></div> },
  { key: 'item', label: 'Item', render: (row) => <div className="customer360-cell"><CategoryLabel value={row.main_category || row.productcat} /><small>{[row.productcat, row.design].filter(Boolean).join(' · ') || 'Description not recorded'}</small></div> },
  { key: 'qty', label: 'Qty', align: 'right', render: (row) => figureCount(row.qty) },
  { key: 'weight', label: 'Weight', render: (row) => <div className="customer360-cell"><span>{present(row.nw) ? `NW ${measureFormat.format(Number(row.nw))} g` : MISSING.noData}</span><small>{present(row.gw) ? `GW ${measureFormat.format(Number(row.gw))} g` : MISSING.noData} · {present(row.dmdwt) ? `diamond ${measureFormat.format(Number(row.dmdwt))} ct` : MISSING.noData}</small></div> },
  { key: 'totaldiscount', label: 'Discount', align: 'right', render: (row) => money(row.totaldiscount) },
  { key: 'taxamount', label: 'Tax', align: 'right', render: (row) => money(row.taxamount) },
  { key: 'finalsalepricewithtax', label: 'Line Value', align: 'right', render: (row) => money(row.finalsalepricewithtax) },
  { key: 'sale_date', label: 'Date', render: (row) => calendarDate(row.sale_date) }];

  const lineId = (row, index) => `${row.sale_date}|${row.source_code}|${row.tagid}|${row.qty}|${index}`;
  const documentColumns = [
  { key: 'invoice_date', label: 'Date', render: (row) => calendarDate(row.invoice_date) },
  { key: 'doc_id', label: 'Document', render: (row) => <div className="customer360-cell"><span>{row.doc_id}</span><small>{row.source_code || 'Source not set'}</small></div> },
  { key: 'invoice_amt', label: 'Amount', align: 'right', render: (row) => money(row.invoice_amt) },
  { key: 'modes', label: 'Recorded Modes', render: (row) => <span className="customer360-remark">{modeSummary(row)}</span> },
  { key: 'rso_name', label: 'RSO', render: (row) => row.rso_name || 'Not set' }];

  const linesFailed = parts.lines === 'failed' ? 'Sale lines could not load. Try again.' : null;
  /* Status, sale-line totals and reconciliation come from one part: when it
     fails they show Unavailable and this part offers its own retry. */
  const statusFailed = parts.status === 'failed';
  const failedFact = <span className="customer360-cell"><span>Unavailable</span><small>Could not load</small></span>;

  return (
    <div className="customer360-detail">
            {query.backgroundError && <p className="customer360-note" role="status">Refresh failed. Previously loaded bill detail remains visible.</p>}
            {statusFailed &&
      <p className="customer360-note" role="alert">
                    Bill status, sale-line totals and reconciliation could not load.{' '}
                    <Button label="Retry status" variant="ghost" size="sm" onClick={() => query.refetch()} disabled={query.isFetching} />
                </p>
      }
            <dl className="customer360-facts">
                {detail.link?.method === 'manual' && <div><dt>Link</dt><dd><span className="customer360-cell">
                    <StatusChip tone="is-info">Manual link</StatusChip>
                    <small>{manualLinkDetail({ linkedBy: detail.link.linked_by_name, reason: detail.link.reason, at: detail.link.linked_at })}</small>
                </span></dd></div>}
                <div><dt>Status</dt><dd>{status ?
            <StatusChip tone={BILL_STATUS_TONES[status.status]}>{status.status_label || customerStatus(status.status)}</StatusChip> :
            statusFailed ? failedFact : 'Not available'}</dd></div>
                <div><dt>Financial year</dt><dd>{fyLabel(bill.fy_year ?? billParts(billId)?.fy)} · {calendarDate(detail.fy_bounds?.from)} – {calendarDate(detail.fy_bounds?.to)}</dd></div>
                <div><dt>Showroom</dt><dd>{[bill.branch_code, bill.branch_name].filter(Boolean).join(' · ') || 'Not set'}</dd></div>
                <div><dt>Purchase date</dt><dd>{calendarDate(status?.purchase_date || bill.bill_first_date)}</dd></div>
                <div><dt>Salesperson</dt><dd>{bill.rso_name || 'Not set'}</dd></div>
                <div><dt>Sale lines</dt><dd>{status ?
            `Gross ${figureMoney(status.line_gross)} · returns ${figureMoney(negativeOf(status.line_returns))} · net ${figureMoney(status.line_net)}` :
            statusFailed ? failedFact : 'Not available'}</dd></div>
                <div><dt>Bill row</dt><dd>{`Gross ${figureMoney(bill.gross_amt)} · returns ${figureMoney(negativeOf(bill.return_amt))} · ${present(bill.doc_count) ? plural(bill.doc_count, 'document') : 'documents not counted'}`}</dd></div>
                <div><dt>Reconciliation</dt><dd>{reconciliation ?
            reconciliation.difference_flagged ?
            <span className="customer360-cell"><StatusChip tone="is-warn">Differs by ₹1 or more</StatusChip><small>Gross difference {figureMoney(reconciliation.gross_difference)} · returns difference {figureMoney(reconciliation.returns_difference)}</small></span> :
            'Sale lines match the bill row' :
            statusFailed ? failedFact : 'Not available'}</dd></div>
                {/* Owner decision OQ-14: no authoritative invoice-to-advance-order or
          old-gold exchange link exists, so none is guessed. */}
                <div><dt>Linked order</dt><dd>Not linked in source · none is guessed</dd></div>
                <div><dt>Linked exchange</dt><dd>Not linked in source · none is guessed</dd></div>
            </dl>
            <FreshnessNote asOf={detail.bills_as_of} stale={detail.stale} staleReason={detail.stale_reason} label="Bill row" />
            <p className="customer360-note">Descriptions from invoice line snapshot. Weights in g, diamond weight in ct, amounts in INR.</p>
            <p className="customer360-note"><strong>Items</strong></p>
            {linesFailed ?
      <Banner tone="danger" title="Sale lines could not load" action={<Button label="Retry" variant="ghost" onClick={() => query.refetch()} />} /> :

      <>
                    <RecordList
          items={relatedRecordItems(itemsPager.pageRows, { getId: lineId, columns: lineColumns })}
          empty={<EmptyState title="No sale lines" body="No positive sale line is recorded for this bill in its financial year." />} />
        
                    {itemsPager.filteredTotal ?
        <Pager page={itemsPager.page} pages={itemsPager.pages} records={itemsPager.filteredTotal} onGo={itemsPager.setPage} /> :
        null}
                </>
      }
            <p className="customer360-note"><strong>Return lines</strong></p>
            {linesFailed ? null :
      <>
                    <RecordList
          items={relatedRecordItems(returnsPager.pageRows, { getId: lineId, columns: lineColumns })}
          empty={<EmptyState title="No return lines" body="No return line is recorded against this bill in its financial year." />} />
        
                    {returnsPager.filteredTotal ?
        <Pager page={returnsPager.page} pages={returnsPager.pages} records={returnsPager.filteredTotal} onGo={returnsPager.setPage} /> :
        null}
                </>
      }
            <p className="customer360-note"><strong>Payment documents</strong> · recorded documents, not an allocation ledger; negative values are reversals or returns.</p>
            {recorded && <p className="customer360-note">Bill totals by mode: {modeSummary(recorded)}</p>}
            {parts.documents === 'failed' ?
      <Banner tone="danger" title="Payment documents could not load" body="Try again." action={<Button label="Retry" variant="ghost" onClick={() => query.refetch()} />} /> :

      <>
                    <RecordList
          items={relatedRecordItems(documentsPager.pageRows, {
            getId: (row, index) => `${row.invoice_date}|${row.source_code}|${row.doc_id}|${index}`,
            columns: documentColumns
          })}
          empty={<EmptyState title="No payment documents" body="No payment document is recorded for this invoice in its financial year." />} />
        
                    {documentsPager.filteredTotal ?
        <Pager page={documentsPager.page} pages={documentsPager.pages} records={documentsPager.filteredTotal} onGo={documentsPager.setPage} /> :
        null}
                </>
      }
        </div>);

}

/* ─── One paginated related section (fixed 15 per page) ───────────────────
   `config` may be a function of the detail controls: a section whose rows
   only sometimes have detail (the timeline) opens it from a cell instead of
   giving every row an expansion button. The detail shows below the table,
   takes focus when opened and hands it back to its opener when closed. */
function RelatedRecords({ customerId, section, config: configFor, onResult, openRequest }) {
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState(() => new Set());
  const [detail, setDetail] = useState(null);
  const detailPanelId = `${useId()}-detail`;
  const detailHeadingRef = useRef(null);
  const detailOpenerRef = useRef(null);
  const containerRef = useRef(null);
  const pendingOpenRef = useRef(null);
  useEffect(() => {if (detail) detailHeadingRef.current?.focus();}, [detail]);
  /* U069: the Overview's Recent bills open one bill's detail here. The row
     is on the list's first page (the same query the Overview read), so the
     request returns to page 1, expands that row, then brings its detail
     into view and focuses its Hide control once the row has rendered. */
  useEffect(() => {
    if (!openRequest?.key) return;
    pendingOpenRef.current = openRequest.key;
    setPage(1);
    setExpanded(new Set([openRequest.key]));
    setDetail(null);
  }, [openRequest]);
  const closeDetail = () => {
    setDetail(null);
    if (detailOpenerRef.current?.isConnected) detailOpenerRef.current.focus();
  };
  const sectionConfig = typeof configFor === 'function' ? configFor({
    panelId: detailPanelId,
    isOpen: (key) => detail?.key === key,
    toggle: (key, row, event) => {
      if (detail?.key === key) {setDetail(null);return;}
      detailOpenerRef.current = event?.currentTarget || null;
      setDetail({ key, row });
    }
  }) : configFor;
  /* A list whose rows expand renders only the open row's expansion. */
  const config = sectionConfig.expand ? { ...sectionConfig, openKey: [...expanded][0] ?? null } : sectionConfig;
  const query = useApiQuery(['crm', 'customer-records', { customerId, section, page }],
  ({ signal }) => crmApi.customerRecords(customerId, section, page, { signal }), { staleTime: 0, refetchOnMount: 'always' });
  const result = query.data;
  /* The tab strip shows a list's count once it is known. */
  useEffect(() => {if (result && onResult) onResult(result);}, [result]);
  const rows = result?.rows || [];
  useEffect(() => {
    const key = pendingOpenRef.current;
    if (!key || !result || (result.page || page) !== 1) return undefined;
    const frame = requestAnimationFrame(() => {
      const root = containerRef.current;
      const toggle = root?.querySelector('.ax-list-card[data-open="true"] .ax-list-head');
      if (!toggle) return;
      pendingOpenRef.current = null;
      (root.querySelector('.ax-list-card[data-open="true"] .ax-list-body') || toggle).scrollIntoView({ block: 'nearest' });
      toggle.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [result, expanded, page]);
  const storageMissing = result?.status === 'storage_not_configured' && !result?.sources;
  /* D-Customer-360-profile-web-14: no pager under a list that loaded with no
     record, and none under a failed one: "Records: 0 · Page 0" states a
     figure the list does not have, and the retry is the only live control.
     The footer stays while a page loads (it reads "—" there), so paging
     never removes the control being used. */
  const noRecords = Boolean(query.error) || Boolean(result) && rows.length === 0 && !(Number(result.total) > 0);
  const missingSources = Object.entries(result?.sources || {}).
  filter(([, source]) => source?.status === 'storage_not_configured').
  map(([key]) => ARM_LABELS[key] || customerStatus(key));
  return <div className="customer360-related" ref={containerRef}>
        {result && Object.hasOwn(result, 'bills_as_of') && <FreshnessNote asOf={result.bills_as_of} stale={result.stale} staleReason={result.stale_reason} />}
        {missingSources.length > 0 && <p className="customer360-note" role="status">Not shown until follow-up storage is set up: {[...new Set(missingSources)].join(', ')}.</p>}
        {query.backgroundError && <p className="customer360-note" role="status">Refresh failed. Previously loaded records remain visible.</p>}
        {query.loading && !query.error && !result ? <SkeletonRows count={config.shortList ? 2 : 5} /> : null}
        {query.error && !result ?
    <Banner
      tone="danger"
      title="These customer records could not load"
      body="Try again."
      action={<Button label="Retry" variant="ghost" onClick={() => query.refetch()} />} /> :

    null}
        {result && !rows.length ?
    <EmptyState
      title={storageMissing ? 'Follow-up storage not set up' : config.emptyTitle}
      body={storageMissing ?
      'The approved follow-up tables are not set up on this server yet. Scheme calling activity still appears under calls.' :
      config.emptyMessage} /> :

    null}
        {rows.length > 0 ?
    <>
                {/* The open row is this section's own state, so the Overview's
                    Recent bills can open a bill here. */}
                <RecordList
        items={relatedRecordItems(rows, config)}
        openId={config.expand ? [...expanded][0] ?? null : undefined}
        onOpenChange={config.expand ? (next) => setExpanded(next ? new Set([next]) : new Set()) : undefined} />
                {!noRecords ?
      <Pager
        page={result?.page || page}
        pages={result?.pages || 0}
        records={result?.total || 0}
        onGo={(value) => {setPage(value);setExpanded(new Set());setDetail(null);}} /> :

      null}
            </> :
    null}
        {detail && config.detail &&
    <div className="customer360-detail-panel" id={detailPanelId} role="region" aria-label={config.detail.title(detail.row)}>
                <div className="customer360-toolbar">
                    <p className="customer360-note" ref={detailHeadingRef} tabIndex={-1}><strong>{config.detail.title(detail.row)}</strong></p>
                    <Button label={config.detail.closeLabel || 'Close detail'} variant="secondary" size="sm" onClick={closeDetail} />
                </div>
                {config.detail.render(detail.row)}
            </div>
    }
    </div>;
}

/* ─── Record tabs (U069): one tab stop; Left/Right/Home/End move and select.
   A counted tab shows its count once known and "No data" until then, never a
   placeholder 0. Overview and Timeline carry no count. ──────────────── */
const RECORD_TABS = [
{ key: 'overview', label: 'Overview' },
{ key: 'bills', label: 'Bills', counted: true },
{ key: 'payments', label: 'Payments', counted: true },
{ key: 'kitty', label: 'Kitty', counted: true },
{ key: 'calls', label: 'Calls & follow-ups', counted: true, countTitle: 'Open follow-ups' },
{ key: 'timeline', label: 'Timeline' }];

const tabDomId = (key) => `customer360-tab-${key}`;
const panelDomId = (key) => `customer360-panel-${key}`;
const TAB_NO_SHRINK = { flex: '0 0 auto' };
const initialsOf = (name) => String(name || '').trim().split(/\s+/).filter(Boolean).slice(0, 2).
map((part) => part[0]).join('').toUpperCase();

function RecordTabs({ tabs, value, onChange, tabRefs }) {
  const current = tabs.findIndex((tab) => tab.key === value);
  const onKeyDown = (event) => {
    let next = null;
    if (event.key === 'Home') next = 0;else
    if (event.key === 'End') next = tabs.length - 1;else
    if (event.key === 'ArrowRight') next = (current + 1) % tabs.length;else
    if (event.key === 'ArrowLeft') next = (current - 1 + tabs.length) % tabs.length;
    if (next === null) return;
    event.preventDefault();
    onChange(tabs[next].key);
    tabRefs.current[tabs[next].key]?.focus();
  };
  /* A tab keeps its own width, so on a phone the strip scrolls sideways
     (.customer360-tabs) instead of squeezing the labels over each other. */
  return (
    <div className="customer360-tabs" role="tablist" aria-label="Customer records" onKeyDown={onKeyDown}>
            {tabs.map((tab) => {
        const selected = tab.key === value;
        return (
          <Button key={tab.key} ref={(node) => {tabRefs.current[tab.key] = node;}} role="tab" id={tabDomId(tab.key)}
          aria-controls={panelDomId(tab.key)} aria-selected={selected} tabIndex={selected ? 0 : -1}
          variant="ghost" size="sm" className="customer360-tab" style={TAB_NO_SHRINK} onClick={() => onChange(tab.key)}>
                        {tab.label}
                        {tab.counted && <>{' '}<span className="customer360-tab__count"
              title={present(tab.count) ? tab.countTitle : 'Count not known yet'}>{present(tab.count) ? customerCount(tab.count) : MISSING.noData}</span></>}
                      </Button>);






      })}
        </div>);

}

/* The first page of one related section, shared (same query key) with the
   tab that lists it. */
const useFirstRecordsPage = (customerId, section, enabled) => useApiQuery(['crm', 'customer-records', { customerId, section, page: 1 }],
({ signal }) => crmApi.customerRecords(customerId, section, 1, { signal }), { staleTime: 0, enabled });

/* A small Overview card that owns its loading, error and empty state. */
function SideCard({ title, query, emptyText, children, footer }) {
  const headingId = useId();
  let body;
  if (query.error && !query.data) {
    body =
    <div className="customer360-side__state" role="alert">
                <span>{title} could not load.</span>
                <Button label="Try again" variant="secondary" size="sm" onClick={() => query.refetch()} disabled={query.isFetching} />
            </div>;

  } else if (!query.data) {
    body = <div className="customer360-side__state" aria-busy="true"><span className="sr-only">Loading {title}</span><SkeletonRows count={2} /></div>;
  } else if (!(query.data.rows || []).length) {
    body = <p className="customer360-side__state" role="status">{emptyText}</p>;
  } else body = children(query.data.rows);
  return (
    <section className="customer360-side" aria-labelledby={headingId}>
            <h3 className="customer360-side__title" id={headingId}>{title}</h3>
            {body}
            {footer}
        </section>);

}

function Customer360Profile({ uniqueCustomerId }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const profile = useApiQuery(['crm', 'customer', { id: uniqueCustomerId }],
  ({ signal }) => crmApi.customer(uniqueCustomerId, { signal }), { staleTime: 0 });
  const [periodDraft, setPeriodDraft] = useState({ from: '', to: '' });
  const [period, setPeriod] = useState(null);
  const [periodError, setPeriodError] = useState('');
  const periodQ = useApiQuery(['crm', 'customer-period', { id: uniqueCustomerId, from: period?.from || null, to: period?.to || null }],
  ({ signal }) => crmApi.customer(uniqueCustomerId, { from: period.from, to: period.to, signal }), { staleTime: 0, enabled: Boolean(period) });
  const [tab, setTab] = useState('overview');
  const [visited, setVisited] = useState(() => new Set(['overview']));
  const [loadedTotals, setLoadedTotals] = useState({});
  const tabRefs = useRef({});
  /* U210: the header's related-records link opens this section, which
     sits in the Bills tab below the bill list. */
  const [sharedMobileOpen, setSharedMobileOpen] = useState(false);
  const sharedMobileToggle = useRef(null);
  /* The Overview's Recent bills open one bill's detail in the Bills tab. */
  const [billOpenRequest, setBillOpenRequest] = useState(null);
  /* OB-23: the administrator's unlink of this showroom ID from the profile
     the mobile number built. */
  const [unlinkOpen, setUnlinkOpen] = useState(false);
  const [unlinking, setUnlinking] = useState(false);
  const [unlinkError, setUnlinkError] = useState('');
  /* OB-19: recording that a customer does not want WhatsApp, or putting it
     back to the assumption. Both take a mandatory reason in the app's one
     reason dialog; `whatsappNext` is which of the two is being asked. */
  const [whatsappNext, setWhatsappNext] = useState(null);
  const [whatsappBusy, setWhatsappBusy] = useState(false);
  const [whatsappError, setWhatsappError] = useState('');

  const data = profile.data;
  const identity = data?.identity || {};
  const summary = data?.summary || {};
  const sections = data?.sections || {};
  const history = data?.purchase_history || null;
  const lifetime = data?.lifetime || null;
  const purchase = summary.purchase || {};
  const kitty = summary.kitty || {};
  const billsSummary = summary.bills || {};
  const paymentsSummary = summary.payments || {};
  const followUp = summary.follow_up || {};
  const segments = summary.segments || {};
  const identifiers = summary.identifiers || {};
  /* OB-23: the showroom IDs that make up this person and how each got here.
     A failed part is an explicit state, never a silent "one showroom". */
  const linkedIdentity = data?.linked_identity || null;
  const identityFailed = sections.linked_identity === 'failed';
  const linkedRecords = Array.isArray(linkedIdentity?.records) ? linkedIdentity.records : [];
  const otherRecords = linkedRecords.filter((record) => !record.is_self);
  const customerSince = linkedIdentity?.customer_since || null;
  /* OB-23 (owner decision 20-Sep-2026, OWNER_DECISIONS batch 12): WHAT the
     money figures on this profile cover. The server decides and says so;
     this only reads it. `records_outside_scope` is how many linked showroom
     IDs this viewer cannot open: their figures are NOT in the totals, and
     the reader is told so rather than handed a part as the whole. */
  const rollup = summary.rollup || null;
  const rollupIsLinked = rollup?.basis === 'linked_showroom_customer_ids_in_viewer_scope';
  const rollupRecords = Number(rollup?.records);
  const rollupHidden = Number(rollup?.records_outside_scope);
  const rollupCovers = rollup && rollupIsLinked && Number.isFinite(rollupRecords) && rollupRecords > 1 ?
  `Totals below cover ${rollupRecords} linked showroom customer IDs, counted once each.` :
  'Totals below cover this showroom customer ID.';
  /* The WHOLE clause agrees, not just its first verb: this is the one
     sentence the OB-23 scope promise rests on, and "1 more linked showroom
     ID is outside your access and are NOT included" would undermine it. */
  const rollupOutOfScope = Number.isFinite(rollupHidden) && rollupHidden > 0 ?
  rollupHidden === 1 ?
  '1 more linked showroom ID is outside your access and is NOT included in these figures.' :
  `${rollupHidden} more linked showroom IDs are outside your access and are NOT included in these figures.` :
  null;
  /* OB-18 (3): the RSO of the most recent sale or Kitty enrolment. */
  const relationshipOwner = summary.relationship_owner || {};
  const occasions = summary.occasions || {};
  const dates = summary.dates || {};
  const firstLoad = profile.loading && !profile.error;
  const failedProfile = Boolean(profile.error && !data);
  const withinAccess = Boolean(data?.access_scope) && data.access_scope !== 'full_business';
  const recordBasis = withinAccess ? WITHIN_ACCESS : ALL_BILL_RECORDS;
  const contactMasked = data?.contact_masked === true;
  const contactPreference = data?.contact_preference || null;
  const contactRestricted = contactPreference?.restricted === true;
  /* OB-19: the WhatsApp consent block. `recorded` is true only for a stored
     "No"; the assumed yes is never a recorded consent. */
  const whatsappConsent = data?.whatsapp_consent || null;
  const whatsappOptedOut = whatsappConsent?.opted_out === true;
  const whatsappConfigured = whatsappConsent?.storage === 'configured';
  const canSetWhatsappNo = whatsappConfigured && !whatsappOptedOut;
  /* Clearing it back to the assumption is a branch_manager-and-above act,
     exactly as for do-not-contact (OQ-06). The server checks this again and
     a branch manager may clear only their own showrooms. */
  const canClearWhatsappNo = whatsappConfigured && whatsappOptedOut &&
  ['super_admin', 'admin', 'branch_manager'].includes(user?.role);
    /* The Overview reads the first page of the timeline, Kitty and bills,
     only once the profile itself has loaded (an out-of-scope profile reads
     nothing else). The tabs share these cached pages. */
  const recentActivity = useFirstRecordsPage(uniqueCustomerId, 'timeline', Boolean(data));
  const recentKitty = useFirstRecordsPage(uniqueCustomerId, 'kitty', Boolean(data));
  const recentBills = useFirstRecordsPage(uniqueCustomerId, 'bills', Boolean(data));
  const logCallReasonId = `${useId()}-log-call-reason`;

  /* OB-23: one appended, audited unlink. The reason is mandatory, as for
     every other link override, and the request key makes a retry a replay. */
  const submitUnlink = async (reason) => {
    setUnlinking(true);
    setUnlinkError('');
    try {
      await crmApi.changeCustomerLink({
        entityType: IDENTITY_LINK_ENTITY,
        entityKey: uniqueCustomerId,
        action: 'unlink',
        reason,
        requestKey: newRequestKey()
      });
      setUnlinkOpen(false);
      toast.success('This showroom ID no longer shares a profile with the other showrooms.');
      profile.refetch();
    } catch (error) {
      setUnlinkError(getApiErrorMessage(error, 'The unlink could not be recorded.'));
    } finally {
      setUnlinking(false);
    }
  };

  /* OB-19: one audited WhatsApp consent change. The reason is mandatory, as
     for do-not-contact, and the change is audited in the same transaction
     under the entity type customer_whatsapp_consent. */
  const submitWhatsapp = async (reason) => {
    setWhatsappBusy(true);
    setWhatsappError('');
    try {
      await crmApi.changeCustomerWhatsappConsent({ customerId: uniqueCustomerId, next: whatsappNext, reason });
      setWhatsappNext(null);
      toast.success(whatsappNext === 'no' ?
      'Recorded: this customer does not want WhatsApp.' :
      'WhatsApp is back to the assumed yes for this customer.');
      profile.refetch();
    } catch (error) {
      setWhatsappError(getApiErrorMessage(error, 'The WhatsApp consent change could not be recorded.'));
    } finally {
      setWhatsappBusy(false);
    }
  };

  const selectTab = (key) => {
    setTab(key);
    setVisited((previous) => previous.has(key) ? previous : new Set([...previous, key]));
  };
  const openTab = (key) => {
    selectTab(key);
    requestAnimationFrame(() => tabRefs.current[key]?.focus());
  };
  /* A recent bill opens the Bills tab with that bill's detail expanded;
     the list then focuses the bill's Hide control (RelatedRecords). */
  const openBill = (uniqueBillId) => {
    selectTab('bills');
    setBillOpenRequest({ key: uniqueBillId, at: Date.now() });
  };
  const recordResult = (section) => (result) => setLoadedTotals((previous) => previous[section] === result ? previous : { ...previous, [section]: result });
  /* Possible related records (U210): the profile counts the other records
     the viewer may open whose mobile has the same last 10 digits (the
     section's own total). The header names a positive count and opens the
     section; 0, a mobile with fewer than 10 digits (null) and a failed count
     (null) show nothing there, and the section still lists what it finds. */
  const sharedMobileCount = present(summary.shared_mobile_records) ? Number(summary.shared_mobile_records) : null;
  const openSharedMobile = () => {
    selectTab('bills');
    setSharedMobileOpen(true);
    requestAnimationFrame(() => {
      const toggle = sharedMobileToggle.current;
      if (!toggle) return;
      toggle.scrollIntoView({ block: 'center' });
      toggle.focus({ preventScroll: true });
    });
  };

  /* History-aware back, never pushing a list entry (Back would then loop to
     this profile):
     - The directory and the Customer MIS each write their applied criteria
       into their own history entry, so when that entry is in history the
       back control walks back one entry and restores them (U215).
     - Opened with list state but no history entry to return to (a new tab
       or a restored session), the back link opens the list with the state
       it was handed; from the MIS it replaces this entry, so browser Back
       cannot loop to this profile.
     - A deep link with no list state gets a plain directory link. */
  const misState = location.state?.customerMis;
  const directoryState = misState ? null : location.state?.customerDirectory;
  const listState = misState ? { customerMis: misState } : directoryState ? { customerDirectory: directoryState } : null;
  const backLabel = misState ? 'Customer purchase MIS' : 'Customer directory';
  const backPath = misState ? '/crm/customer-mis' : '/crm/customers';
  const historyIndex = Number(window.history.state?.idx);
  const listInHistory = Boolean(listState) && Number.isInteger(historyIndex) && historyIndex > 0;
  const misFilters = misState?.filters;
  const misNarrowed = Boolean(misFilters) && ((misFilters.branchIds?.length || 0) > 0 ||
  misFilters.cohort && misFilters.cohort !== 'all' || misFilters.recency && misFilters.recency !== 'all' || Boolean(misFilters.q));
  const returningTo = misState ?
  `Returning to the Customer purchase MIS: ${[
  misFilters?.from && misFilters?.to ? `purchases ${calendarDate(misFilters.from)} – ${calendarDate(misFilters.to)}` : 'default report dates',
  misNarrowed ? 'report filters applied' : 'no other filters',
  `page ${Number(misState.page) || 1}`].
  join(' · ')}` :
  directoryState ?
  `Returning to the directory: ${[
  directoryState.q ? `search "${directoryState.q}"` : 'no search',
  directoryState.branchId || directoryState.branchIds?.length ? 'showroom filter applied' : 'all showrooms',
  `page ${Number(directoryState.page) || 1}`].
  join(' · ')}` :
  null;

  const today = todayIst();
  const applyPeriod = (event) => {
    event.preventDefault();
    const { from, to } = periodDraft;
    if (!from || !to) {setPeriodError('Choose both period dates.');return;}
    if (from > to) {setPeriodError('The start date must be on or before the end date.');return;}
    if (to > today) {setPeriodError('The period cannot extend past today (IST).');return;}
    setPeriodError('');
    setPeriod({ from, to });
  };
  const clearPeriod = () => {setPeriod(null);setPeriodDraft({ from: '', to: '' });setPeriodError('');};

  const canCorrectDates = DATE_CORRECTION_ROLES.includes(user?.role);
  const followUpState = { customerId: uniqueCustomerId };
  /* A task link opens that task in Follow-ups (W5-01 accepts { taskId, customerId }). */
  const taskState = (taskId) => taskId ? { taskId: String(taskId), customerId: uniqueCustomerId } : followUpState;
  const schemeFocus = { customerFocus: { customerId: identity.customer_id, branchId: identity.branch_id } };

  /* ─── Next action (U069): the earliest-due open task, overdue first,
     that Follow-ups opens for this viewer (the server picks it inside the
     viewer's follow-up scope and never a celebration call).
     'Log a call' opens it in Follow-ups with the call action ready;
     'Reschedule' opens its reschedule action. ───────────────────────── */
  const tasksState = followUp.tasks_status;
  const actionTask = followUp.action_task || null;
  const callableTask = actionTask && actionTask.workflow !== 'occasion' ? actionTask : null;
  const openTaskAction = (action) => navigate('/crm/follow-ups', { state: { taskId: String(callableTask.id), customerId: uniqueCustomerId, action } });
  const addFollowUp = () => navigate('/crm/follow-ups', { state: { customerId: uniqueCustomerId, createFollowUp: true } });
  /* Open tasks this viewer cannot open in Follow-ups: for an RSO, another
     employee's task, or an unassigned one on a customer they do not own. */
  const tasksElsewhere = Number(followUp.open_tasks_outside_scope) || 0;
  const noActionText = tasksElsewhere > 0 ?
  `${tasksElsewhere === 1 ? '1 open follow-up for this customer is' : `${customerCount(tasksElsewhere)} open follow-ups for this customer are`} not on your follow-up list` :
  '';
  /* D-Customer-360-profile-web-3: 'Log a call' is the primary action when
     there is an open task to log against. It shows disabled while the
     profile loads, and disabled with its reason when follow-ups failed or
     their storage is not set up. With follow-ups loaded and no open task
     this viewer can call, it is not rendered and 'Add follow-up' becomes
     the primary action (the Next action card says why). */
  const followUpsUnavailable = Boolean(data) && (tasksState === 'failed' || !tasksState && (sections.follow_up === 'failed' || followUp.status === 'failed'));
  let logCallMode = 'hidden';
  if (callableTask) logCallMode = 'enabled';else
  if (!data || followUpsUnavailable || tasksState === 'storage_not_configured') logCallMode = 'disabled';
  let logCallReason = '';
  if (followUpsUnavailable) logCallReason = 'Follow-ups could not load, so no task can be opened. Use Refresh.';else
  if (data && tasksState === 'storage_not_configured') logCallReason = 'Follow-up storage is not set up on this server yet.';
  /* The next action's own overdue age against the profile's as-of time. */
  const asOfAt = summary.as_of?.at || null;
  const actionOverdueDays = actionTask?.overdue ? customerOverdueDays(actionTask.due_at, asOfAt || new Date()) : null;
  let actionOverdueLabel = 'Overdue';
  if (actionOverdueDays === 1) actionOverdueLabel = 'Overdue 1 day';else
  if (actionOverdueDays > 1) actionOverdueLabel = `Overdue ${customerCount(actionOverdueDays)} days`;

  /* ─── Header facts ─────────────────────────────────────────────────── */
  const eligibleCount = history?.eligible_bill_count ?? purchase.eligible_bill_count;
  const thresholds = segments.inactivity_thresholds;
  const inactivityDetail = segments.inactivity_bucket ? [
  `As of ${calendarDate(segments.inactivity_as_of)}`,
  thresholds ? `3 months before ${calendarDate(thresholds.months_3)}, 6 months before ${calendarDate(thresholds.months_6)}, 12 months before ${calendarDate(thresholds.months_12)}` : null,
  INACTIVITY_REASONS[segments.inactivity_reason] || null,
  segments.history_start ? `Sales history from ${calendarDate(segments.history_start)}` : null].
  filter(Boolean).join('. ') : '';
  /* The occasion chip's mark: a cake for a birthday, a heart for an
     anniversary, and — since DESIGN-R2-G4-FU6 put IconGift in Icons.jsx —
     the canvas's gift for anything else, including both on the same day. */
  const OccasionIcon = OCCASION_ICONS[occasions.next_occasion_type] || IconGift;

  const occasionValue = (kind) => {
    const part = dates[kind] || {};
    const effective = part.effective ?? identity[`${kind}_effective`] ?? identity[kind];
    const source = part.source ?? identity[`${kind}_source`];
    const corrected = part.corrected ?? identity[`${kind}_corrected`];
    const next = occasions[`next_${kind}`];
    const yearKnown = occasionYearKnown(effective, dates[`${kind}_year_known`]);
    return (
      <span className="customer360-cell">
                <span>{effective ? occasionDate(effective, dates[`${kind}_year_known`], { short: true }) : 'Not recorded'}</span>
                {corrected && <small>Corrected by {dates.corrected_by_name || identity.dates_corrected_by_name || 'name not recorded'} · {istStamp(dates.corrected_at || identity.dates_corrected_at)} · source {source ? occasionDate(source) : 'not recorded'}</small>}
                {yearKnown === false && <small title={`The source gives day and month only, so no ${kind === 'birthday' ? 'age' : 'anniversary year'} is shown`}>Year not recorded</small>}
                {occasions.status === 'failed' && effective && <small>Next occurrence could not load</small>}
                {next && <small>Next {calendarDate(next)}</small>}
            </span>);

  };
  /* Hands the Celebrations date-correction drawer this customer's dates
     (W4-04): the register opens the drawer straight away and then clears
     the hand-off from history. */
  const correctDatesFor = {
    branchId: identity.branch_id ?? null,
    customerId: identity.customer_id ?? null,
    customerName: identity.customer_name ?? null,
    showroomCode: identity.branch_code ?? null,
    birthday: dates.birthday?.effective ?? identity.birthday_effective ?? identity.birthday ?? null,
    anniversary: dates.anniversary?.effective ?? identity.anniversary_effective ?? identity.anniversary ?? null,
    birthdaySource: dates.birthday?.source ?? identity.birthday_source ?? null,
    anniversarySource: dates.anniversary?.source ?? identity.anniversary_source ?? null,
    birthdayCorrected: Boolean(dates.birthday?.corrected ?? identity.birthday_corrected),
    anniversaryCorrected: Boolean(dates.anniversary?.corrected ?? identity.anniversary_corrected)
  };
  const ownership = data?.field_ownership;
  const crmOwned = ownership ? Object.entries(ownership).filter(([, owner]) => owner !== 'source').
  map(([field, owner]) => `${FIELD_LABELS[field] || customerStatus(field)}${owner === 'crm_override' ? ' (corrected)' : ''}`) : [];
  const sourceOwned = ownership ? Object.entries(ownership).filter(([, owner]) => owner === 'source').
  map(([field]) => FIELD_LABELS[field] || customerStatus(field)) : [];
  /* Contact preference: the state, then its reason and where, when and by
     whom it was recorded. Missing storage is said plainly, never shown as
     "allowed". */
  let contactPreferenceValue = data ? 'Not recorded' : '—';
  if (contactPreference?.storage === 'not_configured') contactPreferenceValue = 'Not set up yet on this server';else
  if (contactPreference && contactPreference.restriction !== 'unknown') {
    const recorded = [contactPreference.updated_by_name ? `by ${contactPreference.updated_by_name}` : '',
    contactPreference.updated_at ? `on ${istStamp(contactPreference.updated_at)}` : '',
    CONTACT_SOURCE_LABELS[contactPreference.source] ? `via ${CONTACT_SOURCE_LABELS[contactPreference.source]}` : ''].filter(Boolean).join(' ');
    contactPreferenceValue =
    <span className="customer360-cell">
                <span>{contactRestricted ?
        <StatusChip tone="is-bad">{CONTACT_PREFERENCE_LABELS[contactPreference.restriction]}</StatusChip> :
        CONTACT_PREFERENCE_LABELS[contactPreference.restriction] || customerStatus(contactPreference.restriction)}</span>
                {contactPreference.reason && <small>{contactPreference.reason}</small>}
                {recorded && <small>Recorded {recorded}</small>}
            </span>;

  } else if (contactPreference) contactPreferenceValue = CONTACT_PREFERENCE_LABELS.unknown;
  /* OB-19: WhatsApp consent. The assumed yes says that it is an assumption;
     a recorded "No" carries its reason and who recorded it and when. A
     do-not-contact customer is told plainly that the restriction applies
     regardless, so nothing here can read as permission to message. */
  let whatsappConsentValue = data ? '—' : '—';
  if (whatsappConsent?.storage === 'not_configured') whatsappConsentValue = 'Not set up yet on this server';else
  if (whatsappConsent) {
    const recorded = [whatsappConsent.by_name ? `by ${whatsappConsent.by_name}` : '',
    whatsappConsent.at ? `on ${istStamp(whatsappConsent.at)}` : ''].filter(Boolean).join(' ');
    whatsappConsentValue =
    <span className="customer360-cell" data-whatsapp-consent={whatsappConsent.consent}>
                <span>{whatsappOptedOut ?
        <StatusChip tone="is-bad">{WHATSAPP_NO_LABEL}</StatusChip> :
        WHATSAPP_ASSUMED_LABEL}</span>
                {whatsappOptedOut ?
      <>
                        {whatsappConsent.reason && <small>{whatsappConsent.reason}</small>}
                        {recorded && <small>Recorded {recorded}</small>}
                    </> :
      <small>{WHATSAPP_ASSUMED_NOTE}</small>}
                {contactRestricted && <small>{WHATSAPP_BLOCKED_NOTE}</small>}
            </span>;

  }
  /* OQ-05: below manager the server sends masked values only. */
  const contactValue = (value, { restrictedNote = false } = {}) => {
    if (!value) return 'Not set';
    if (!contactMasked && !(restrictedNote && contactRestricted)) return value;
    return (
      <span className="customer360-cell"><span>{value}</span>
                {contactMasked && <small>{MASKED_CONTACT_NOTE}</small>}
                {restrictedNote && contactRestricted && <small>Do not call · the customer asked not to be contacted</small>}
            </span>);

  };

  /* ─── KPI parts ────────────────────────────────────────────────────── */
  const failedKpi = { value: MISSING.noData, sub: 'Could not load · use Retry' };
  const axStat = (label, loading, props = {}) => {
    if (loading) return <Stat key={label} label={label} value="…" />;
    const value = props.value;
    const isMissingWord = value === '—' || value === 'Unavailable' || value === MISSING.noData || value === 'Not available' || props.missing;
    const missingWord = typeof props.missing === 'string' ? props.missing
      : value === 'Unavailable' ? 'Unavailable'
      : value === 'Not available' ? 'Not available'
      : MISSING.noData;
    return (
      <Stat
        key={label}
        label={label}
        value={value}
        caption={props.sub}
        missing={isMissingWord ? missingWord : undefined} />);


  };
  const historyFailed = sections.purchase_history === 'failed';
  const lifetimeFailed = sections.lifetime === 'failed';
  const noEligible = present(eligibleCount) && Number(eligibleCount) === 0;
  const lastPurchase = history?.last_qualifying_purchase;
  const asOfDate = summary.as_of?.date;
  const lastBill = purchase.last_bill || (history?.last_qualifying_bill_id ? {
    unique_bill_id: history.last_qualifying_bill_id, invoice_no: history.last_qualifying_invoice_no, purchase_date: history.last_qualifying_purchase, net: history.last_qualifying_net
  } : null);
  const daysSinceLastBill = lastBill?.purchase_date && asOfDate ? dayNumber(asOfDate) - dayNumber(lastBill.purchase_date) : null;
  const ambiguousBills = Number(history?.ambiguous_bill_count) || 0;
  const excludedBills = Number(history?.excluded_bill_count) || 0;
  /* One row per owner category of the linked sale lines (Bills tab). */
  const categoryMix = data?.category_mix || [];
  /* U202: the summary's link basis (crmLinkOverrides.profileSummaryLinkBasis).
     With link storage the figures include current manual corrections, named
     with their counts; without it the note says the summary counts source
     links only. */
  const linkBasis = data?.summary_link_basis || null;
  const corrections = linkBasis?.corrections || null;
  const correctionParts = corrections ? [
  [corrections.bills_added, 'bill', 'added'], [corrections.bills_removed, 'bill', 'moved away or unlinked'],
  [corrections.kitty_accounts_added, 'Kitty account', 'added'], [corrections.kitty_accounts_removed, 'Kitty account', 'moved away or unlinked']].
  filter(([count]) => Number(count) > 0).map(([count, noun, verb]) => `${plural(count, noun)} ${verb}`) : [];
  let linkBasisNote = '';
  if (linkBasis?.basis === 'source_links_only') linkBasisNote = linkBasis.note;else
  if (correctionParts.length) linkBasisNote = `${linkBasis.note} Included here: ${correctionParts.join(' · ')}.`;
  const kittyFailed = sections.kitty === 'failed' || kitty.status === 'failed';
  const followUpFailed = sections.follow_up === 'failed' || followUp.status === 'failed';
  const retryButton = (label) => <Button label={
  label} variant="ghost" size="sm" onClick={() => profile.refetch()} disabled={profile.isFetching} />;

  /* No eligible bill: history_unknown is never read as "never purchased". */
  const bucket = segments.inactivity_bucket;
  let noBillText = 'No eligible bills';
  if (bucket === 'never_purchased') noBillText = INACTIVITY_LABELS.never_purchased;else
  if (bucket === 'history_unknown') noBillText = 'None observed · purchase history unknown';
  /* D-Customer-360-profile-web-4: the history coverage is an ice chip in
     the card header, prefixed with the viewer's access below full business
     (OQ-05). */
  const historySince = `${withinAccess ? `${WITHIN_ACCESS} · ` : ''}${segments.history_start ?
  `Since ${calendarDate(segments.history_start)} · older history may be missing` :
  'History start not confirmed · older history may be missing'}`;

  const periodData = periodQ.data?.summary?.period;
  const periodFailed = (periodQ.data?.sections?.period ?? periodData?.status) === 'failed';

  /* Current callbacks: a follow-up task keeps its IST time, shown short
     (canvas "16-Sep 11:30", the year only when it is not the as-of year);
     a scheme callback is a date only and is named in the Next action and
     Kitty lines. */
  const schemeCallback = followUp.next_scheme_follow_up_date || null;
  let nextCallbackKpi;
  if (tasksState === 'failed') nextCallbackKpi = failedKpi;else
  if (followUp.next_task_due_at) {
    nextCallbackKpi = { value: customerShortStamp(followUp.next_task_due_at, asOfAt || new Date()),
      /* The next task's own assignee, never another task's. */
      sub: `IST · ${followUp.next_task_assignee_name || 'Unassigned'}`,
      title: `${istStamp(followUp.next_task_due_at)} · ${followUp.next_task_reason || 'Follow-up task'}` };
  } else if (schemeCallback) nextCallbackKpi = { value: calendarDate(schemeCallback), sub: 'Scheme calling · date only' };else
  if (tasksState === 'storage_not_configured') nextCallbackKpi = { value: 'Not set up', sub: 'Follow-up storage is not configured' };else
  if (tasksState === 'ok') nextCallbackKpi = { value: 'None', sub: 'No open follow-up due' };else
  nextCallbackKpi = { value: MISSING.noData, sub: 'Not loaded' };
  let overdueKpi;
  const overdueCount = present(followUp.overdue_tasks) ? Number(followUp.overdue_tasks) : null;
  if (tasksState === 'failed') overdueKpi = failedKpi;else
  if (tasksState === 'storage_not_configured') overdueKpi = { value: 'Not set up', sub: 'Follow-up storage is not configured' };else
  if (overdueCount !== null) {
    overdueKpi = { value: customerCount(overdueCount),
      /* Overdue work reads in the danger colour with its reason. The
         reason is the action task's when it is overdue (the earliest-due
         open task): next_task_* is the earliest task still due in the
         future (crmInsights taskSummarySql), so it never names overdue
         work. An overdue task outside this viewer's scope has no reason
         to show. */
      className: overdueCount > 0 ? 'kpi--compact kpi--value-danger' : 'kpi--compact',
      sub: overdueCount > 0 ?
      actionTask?.overdue ? actionTask.reason || 'Follow-up task' : 'Open and past due' :
      present(followUp.open_tasks) ? plural(followUp.open_tasks, 'open task') : MISSING.noData };
  } else overdueKpi = { value: MISSING.noData, sub: 'Open and past due' };

  /* ─── Tab counts: the list's own total once loaded, else the profile's
     count on the same basis; unknown stays blank. ───────────────────── */
  const okTotal = (result) => result && result.status === 'ok' && present(result.total) ? Number(result.total) : null;
  const summaryTotal = (part, field) => part.status === 'ok' && present(part[field]) ? Number(part[field]) : null;
  const billsCount = okTotal(loadedTotals.bills) ?? okTotal(recentBills.data) ?? summaryTotal(billsSummary, 'sale_bills_total');
  const paymentsCount = okTotal(loadedTotals.payments) ?? summaryTotal(paymentsSummary, 'documents_total');
  const kittyCount = okTotal(loadedTotals.kitty) ?? okTotal(recentKitty.data) ?? summaryTotal(kitty, 'accounts_total');
  /* Calls & follow-ups counts the customer's open follow-ups (the canvas
     figure, and the tab's own sub-heading), known from the profile. */
  const callsCount = tasksState === 'ok' && present(followUp.open_tasks) ? Number(followUp.open_tasks) : null;
  const tabs = RECORD_TABS.map((item) => ({
    ...item,
    count: { bills: billsCount, payments: paymentsCount, kitty: kittyCount, calls: callsCount }[item.key] ?? null
  }));

  /* ─── Related section configurations ───────────────────────────────── */
  const eventLabel = (row) => TIMELINE_TYPE_LABELS[row.event_type] || customerStatus(row.event_type);
  const eventWhen = (row) => row.precision === 'timestamp' ? istStamp(row.event_at) : calendarDate(row.event_date);
  const billDetailLabel = (invoiceNo, uniqueBillId) => `Bill detail for bill ${invoiceNo} ${fyLabel(billParts(uniqueBillId)?.fy)}`;
  const timelineReference = (row, detail) => {
    const link = row.link || {};
    if (link.type === 'bill') {
      const text = `Bill ${link.invoice_no} · ${fyLabel(billParts(link.unique_bill_id)?.fy)}`;
      if (!detail || !link.unique_bill_id) return text;
      const open = detail.isOpen(row.event_id);
      return <Button variant="ghost"
      size="sm" className="customer360-link" aria-expanded={open} aria-controls={open ? detail.panelId : undefined}
      onClick={(event) => detail.toggle(row.event_id, row, event)}>
                {text}<span className="sr-only"> · bill detail</span>
            </Button>;



    }
    if (link.type === 'task') return <Link className="customer360-link" to="/crm/follow-ups" state={taskState(link.task_id)}>{row.reference || 'Follow-up task'}</Link>;
    if (link.type === 'scheme_task') return <Link className="customer360-link" to="/crm/scheme-calling" state={schemeFocus}>{row.reference || 'Scheme account'}</Link>;
    if (link.type === 'celebration') return <Link className="customer360-link" to="/crm/celebrations">Occasion {calendarDate(link.celebration_date)}</Link>;
    return row.reference || '—';
  };
  const eventDetail = (row) => [row.detail, row.status ? customerStatus(row.status) : null].filter(Boolean).join(' · ') || 'No detail recorded';
  const configs = {
    /* Only bill events have detail, so the bill reference opens it; other
       rows get no dead expansion control. */
    timeline: (detail) => ({
      caption: 'Customer activity timeline', emptyTitle: 'No recorded activity',
      emptyMessage: 'No purchase, payment, Kitty, call or sync event is recorded for this customer.',
      getId: (row) => row.event_id,
      columns: [
      { key: 'sort_key', label: 'When · IST', render: (row) => eventWhen(row) },
      { key: 'event_type', label: 'Event', render: (row) => <div className="customer360-cell"><span>{eventLabel(row)}</span><small>{eventDetail(row)}</small></div> },
      { key: 'source', label: 'Source', render: (row) => SOURCE_LABELS[row.source] || customerStatus(row.source) },
      { key: 'reference', label: 'Reference', render: (row) => timelineReference(row, detail) },
      { key: 'actor', label: 'Actor', render: (row) => row.actor || '—' },
      { key: 'amount', label: 'Amount', align: 'right', render: (row) => present(row.amount) ? money(row.amount) : MISSING.noData }],
      detail: {
        title: (row) => billDetailLabel(row.link.invoice_no, row.link.unique_bill_id),
        closeLabel: 'Close bill detail',
        render: (row) => <BillDetail customerId={uniqueCustomerId} billId={row.link.unique_bill_id} />
      }
    }),
    /* Owner decision OQ-14 (U209): real sale bills only. */
    bills: {
      caption: SALE_BILLS_ONLY, emptyTitle: 'No sale bills',
      emptyMessage: `No sale bill is linked to this customer in the available records. ${SALE_BILLS_ONLY}. This does not establish that the customer has never purchased.`,
      getId: (row) => row.unique_bill_id,
      columns: [
      { key: 'invoice_no', label: 'Bill', render: (row) => <div className="customer360-cell"><span>{row.invoice_no}</span><small>{fyLabel(billParts(row.unique_bill_id)?.fy)} · {row.branch_code || 'Showroom not set'}</small><ManualLinkBadge row={row} /></div> },
      { key: 'bill_first_date', label: 'Date', render: (row) => calendarDate(row.bill_first_date) },
      { key: 'rso_name', label: 'Salesperson', render: (row) => row.rso_name || 'Not set' },
      { key: 'gross_amt', label: 'Gross', align: 'right', render: (row) => money(row.gross_amt) },
      { key: 'return_amt', label: 'Returns', align: 'right', render: (row) => money(negativeOf(row.return_amt)) },
      { key: 'net_amt', label: 'Net', align: 'right', render: (row) => money(row.net_amt) }],
      expand: {
        label: (row) => billDetailLabel(row.invoice_no, row.unique_bill_id),
        render: (row) => <BillDetail customerId={uniqueCustomerId} billId={row.unique_bill_id} recorded={row} />
      }
    },
    payments: {
      caption: 'Recorded payment documents', emptyTitle: 'No payment documents',
      emptyMessage: 'No payment document carries this customer code at this showroom in the available records.',
      getId: (row) => `${row.invoice_date}|${row.source_branch_code}|${row.doc_id}`,
      columns: [
      { key: 'invoice_date', label: 'Date', render: (row) => calendarDate(row.invoice_date) },
      { key: 'invoice_no', label: 'Bill', render: (row) => <div className="customer360-cell">
                    <span>{row.invoice_no || 'No invoice'}</span>
                    <small>{row.invoice_no ? `${fyLabel(row.bill_fy_year)} · ${identity.branch_code || 'Showroom not set'}` : 'Document without an invoice'}</small>
                    {row.ambiguous && <StatusChip tone="is-warn" title="This bill also carries another customer ID and is excluded until reviewed.">Ambiguous link</StatusChip>}
                </div> },
      { key: 'doc_id', label: 'Document', render: (row) => <div className="customer360-cell"><span>{row.doc_id}</span><small>{row.source_branch_code || 'Source not set'}</small></div> },
      { key: 'invoice_amt', label: 'Amount', align: 'right', render: (row) => money(row.invoice_amt) },
      { key: 'modes', label: 'Recorded Modes', render: (row) => <span className="customer360-remark">{modeSummary(row)}</span> },
      { key: 'rso_name', label: 'RSO', render: (row) => row.rso_name || 'Not set' }]
    },
    kitty: {
      caption: 'Linked Kitty account snapshots', emptyTitle: 'No linked Kitty accounts',
      emptyMessage: 'No account snapshot is linked to this customer. Collection, redemption and installment-allocation ledgers are not available here.',
      getId: (row) => row.source_record_key,
      columns: [
      { key: 'scheme_account_no', label: 'Account', render: (row) => <div className="customer360-cell"><span>{row.scheme_account_no}</span><small>{row.scheme_type || row.scheme_group_id || 'Plan not set'} · RSO {row.rso_name || 'not set'}</small><ManualLinkBadge row={row} /></div> },
      { key: 'group_status', label: 'Source State', render: (row) => <div className="customer360-cell">
                    <span>{row.group_status ? customerStatus(row.group_status) : 'Not set'} · {row.maturity_type ? customerStatus(row.maturity_type) : 'Not set'}</span>
                    <small>Calling register</small>
                    <StatusChip tone={row.is_actionable ? 'is-good' : ''}>{row.is_actionable ? 'Active' : 'Not actionable'}</StatusChip>
                </div> },
      { key: 'enrollment_date', label: 'Opened / Closed', render: (row) => <div className="customer360-cell"><span>Opened {calendarDate(row.enrollment_date)}</span><small>{row.account_close_date ? `Closed ${calendarDate(row.account_close_date)}` : 'Open'}</small></div> },
      { key: 'installment_amount', label: 'Installments', render: (row) => <div className="customer360-cell"><span>{money(row.installment_amount)}</span><small>{present(row.paid_installments) && present(row.total_installments) ? `${customerCount(row.paid_installments)} / ${customerCount(row.total_installments)} paid${present(row.pending_installments) ? ` · ${customerCount(row.pending_installments)} pending` : ''}` : MISSING.noData}</small></div> },
      { key: 'last_payment_date', label: 'Source Dates', render: (row) => <div className="customer360-cell"><span>Last payment (source) {calendarDate(row.last_payment_date)}</span><small>Draw {calendarDate(row.draw_date)} · maturity {calendarDate(row.maturity_date)}</small></div> },
      /* Owner decision: Kitty amount fields keep their JewelDB source
         names until their meaning is confirmed (U209). */
      { key: 'scheme_amount', label: 'Scheme / Maturity Amount · JewelDB', align: 'right',
        render: (row) => <span className="customer360-cell">
                        <span>{money(row.scheme_amount)}</span><small>scheme_amount, {JEWELDB_SOURCE}</small>
                        <span>{money(row.maturity_amount)}</span><small>maturity_amount, {JEWELDB_SOURCE}</small>
                    </span> },
      { key: 'last_seen_at', label: 'Snapshot', render: (row) => <div className="customer360-cell"><span>{row.seen_now ? 'Latest source snapshot' : 'Retained history'}</span><small>{istStamp(row.last_seen_at)}</small></div> }]
    },
    tasks: {
      caption: 'General follow-up tasks', emptyTitle: 'No follow-up tasks',
      emptyMessage: 'No general follow-up task is recorded for this customer. Use Add follow-up to create one.',
      getId: (row) => String(row.id),
      columns: [
      { key: 'reason', label: 'Follow-up', render: (row) => <div className="customer360-cell"><Link className="customer360-link" to="/crm/follow-ups" state={taskState(row.id)}>{row.reason || 'Follow-up task'}</Link><small>Task {row.id} · {customerStatus(row.workflow)}</small></div>,
        title: (row) => <div className="customer360-cell"><span>{row.reason || 'Follow-up task'}</span><small>Task {row.id} · {customerStatus(row.workflow)}</small></div> },
      { key: 'task_state', label: 'State', render: (row) => <div className="customer360-cell"><span>{customerStatus(row.task_state)}</span>{row.overdue && <StatusChip tone="is-bad">Overdue</StatusChip>}</div> },
      { key: 'due_at', label: 'Due · IST', render: (row) => istStamp(row.due_at) },
      { key: 'assignee_name', label: 'Assignee', render: (row) => row.assignee_name || 'Unassigned' },
      { key: 'completed_at', label: 'Completed · IST', render: (row) => row.completed_at ? istStamp(row.completed_at) : 'Not completed' }]
    },
    calls: {
      caption: 'Recorded call attempts', emptyTitle: 'No recorded calls',
      emptyMessage: 'Calls saved in Scheme Calling, Follow-ups and Celebrations will appear here. Live connection, duration and recording evidence are not available.',
      getId: (row) => row.event_id,
      columns: [
      { key: 'event_at', label: 'When · IST', render: (row) => <div className="customer360-cell"><span>{istStamp(row.event_at)}</span>{row.recorded_at && row.recorded_at !== row.event_at && <small>Recorded {istStamp(row.recorded_at)}</small>}</div> },
      { key: 'source', label: 'Source', render: (row) => SOURCE_LABELS[row.source] || customerStatus(row.source) },
      { key: 'actor', label: 'Recorded By', render: (row) => row.actor || 'Not recorded' },
      { key: 'outcome', label: 'Recorded Outcome', render: (row) => <div className="customer360-cell"><span>{customerStatus(row.outcome)}</span>{row.direction && <small>{customerStatus(row.direction)}</small>}</div> },
      { key: 'callback', label: 'Callback Date', render: (row) => calendarDate(row.callback) },
      { key: 'reference', label: 'Reference', render: (row) => {
          if (row.source === 'follow_up' && row.task_id) return <Link className="customer360-link" to="/crm/follow-ups" state={taskState(row.task_id)}>{row.reference || `Task ${row.task_id}`}</Link>;
          if (row.source === 'celebration') return `Occasion ${calendarDate(row.reference)}`;
          return row.reference || '—';
        } },
      { key: 'remark', label: 'Remark', render: (row) => <span className="customer360-remark">{row.remark || 'No remark recorded'}</span> }]
    },
    /* Possible related records (C360-06): other customer records the viewer
       may open whose mobile has the same last 10 digits. Listed, never merged. */
    shared_mobile: {
      /* A handful of rows at most: the compact frame, never the
         operational seven-row minimum (D-Customer-360-profile-web-14). */
      shortList: true,
      caption: 'Possible related records — not merged', emptyTitle: 'No other record shares this mobile',
      emptyMessage: 'No other customer record you can open has the same last 10 mobile digits.',
      getId: (row) => row.unique_customer_id,
      columns: [
      { key: 'customer_name', label: 'Customer', render: (row) => <div className="customer360-cell"><Link className="customer360-link" to={`/crm/customer/${row.unique_customer_id}`}>{row.customer_name || row.customer_id || row.unique_customer_id}</Link><small>Customer key {row.unique_customer_id}</small></div>,
        title: (row) => <div className="customer360-cell"><span>{row.customer_name || row.customer_id || row.unique_customer_id}</span><small>Customer key {row.unique_customer_id}</small></div> },
      { key: 'branch_code', label: 'Showroom', render: (row) => row.branch_code || 'Not set' },
      { key: 'rso_name', label: 'Source RSO', render: (row) => row.rso_name || 'Not assigned' },
      { key: 'created_date', label: 'Customer Created', render: (row) => calendarDate(row.created_date) }]
    }
  };
  const related = (section) => <RelatedRecords key={`${uniqueCustomerId}-${section}`} customerId={uniqueCustomerId} section={section}
  config={configs[section]} onResult={recordResult(section)} openRequest={section === 'bills' ? billOpenRequest : undefined} />;
  const panelHead = (title, sub, right) =>
  <div className="customer360-panel-head">
            <div className="customer360-panel-head__copy">
                <h3 className="customer360-panel-head__title">{title}</h3>
                {sub && <p className="customer360-panel-head__sub">{sub}</p>}
            </div>
            {right}
        </div>;


  /* ─── Overview (U069): the latest six events as a rail beside the next
     action, Kitty accounts and recent bills. ─────────────────────────── */
  const timelineTotal = present(recentActivity.data?.total) ? Number(recentActivity.data.total) : null;
  const recentRows = (recentActivity.data?.rows || []).slice(0, RECENT_ACTIVITY_LIMIT);
  const overviewPanel = () =>
  <>
            <div className="customer360-overview">
                <section className="customer360-activity" aria-labelledby="customer360-recent-activity">
                    <div className="customer360-panel-head">
                        <div className="customer360-panel-head__copy">
                            <h3 className="customer360-panel-head__title" id="customer360-recent-activity">Recent activity</h3>
                            <p className="customer360-panel-head__sub">Shows when each event happened, not when it was imported</p>
                        </div>
                    </div>
                    {recentActivity.error && !recentActivity.data ?
        <Banner
                            tone="danger"
                            title="Recent activity could not load"
                            body={TIMELINE_ERROR}
                            action={<Button label="Try again" variant="secondary" size="sm" onClick={() => recentActivity.refetch()} disabled={recentActivity.isFetching} />}
                        /> :
        !recentActivity.data ?
        <>
                            <span className="sr-only">Loading recent activity</span>
                            <SkeletonRows count={3} />
                        </> :
        recentRows.length === 0 ?
        <EmptyState title="No recorded activity" body="No purchase, payment, Kitty, call or sync event is recorded for this customer." /> :

        <ol className="customer360-activity__list" aria-label={`Latest ${plural(recentRows.length, 'event')}`}>
                            {recentRows.map((row) =>
          <li key={row.event_id} className={`customer360-activity__item customer360-activity__item--${activityDot(row)}`}>
                                    <span className="customer360-activity__when">{eventWhen(row)}</span>
                                    <span className="customer360-activity__dot" aria-hidden />
                                    <span className="customer360-activity__body">
                                        <span className="customer360-activity__title">
                                            <span>{eventLabel(row)}{present(row.amount) ? ` · ${customerMoneyExact(row.amount)}` : ''}</span>
                                            {row.status && <StatusChip tone={EVENT_STATUS_TONES[row.status]}>{customerStatus(row.status)}</StatusChip>}
                                        </span>
                                        <small>{[row.detail || 'No detail recorded', row.actor, SOURCE_LABELS[row.source] || customerStatus(row.source)].filter(Boolean).join(' · ')}</small>
                                    </span>
                                </li>
          )}
                        </ol>
        }
                    {recentActivity.backgroundError && <p className="customer360-note" role="status">Refresh failed. Previously loaded activity remains visible.</p>}
                    {present(timelineTotal) && timelineTotal > 0 && <Button label={`Open full timeline · ${plural(timelineTotal, 'event')}`} variant="ghost"
        className="customer360-link customer360-activity__more" onClick={() => openTab('timeline')} />


        }
                </section>
                <div className="customer360-side-stack">
                    <section className="customer360-side" aria-labelledby="customer360-next-action">
                        <div className="customer360-side__head">
                            <h3 className="customer360-side__title" id="customer360-next-action">Next action</h3>
                            {tasksState === 'ok' && actionTask?.overdue && <StatusChip tone="is-bad">{actionOverdueLabel}</StatusChip>}
                        </div>
                        {/* D-Customer-360-profile-web-3: each state says what it is and
            offers the one action that helps. */}
                        {followUpsUnavailable &&
          <div className="customer360-side__state" role="alert">
                                <span><strong>Could not load</strong> · follow-ups did not answer.</span>
                                <span>{retryButton('Try again')}</span>
                            </div>
          }
                        {tasksState === 'storage_not_configured' && <p className="customer360-side__state" role="status">Follow-up storage is not set up on this server yet.</p>}
                        {!data && !tasksState && <p className="customer360-side__state" aria-busy="true">Loading</p>}
                        {tasksState === 'ok' && !actionTask &&
          <div className="customer360-side__state" role="status">
                                <span>{noActionText ?
              <><strong>No open follow-up for you</strong> · {noActionText}.</> :
              <><strong>No open follow-up</strong> for this customer.</>}</span>
                                {schemeCallback && <span>Scheme callback {calendarDate(schemeCallback)} · Scheme calling</span>}
                                <span><Button label="Add follow-up" size="sm" variant="secondary" onClick={addFollowUp} /></span>
                            </div>
          }
                        {tasksState === 'ok' && actionTask && <>
                            <p className="customer360-side__lead">{actionTask.reason || 'Follow-up task'}</p>
                            <dl className="customer360-side__facts">
                                <div><dt>Due</dt><dd>{istStamp(actionTask.due_at)}</dd></div>
                                <div><dt>Assigned to</dt><dd>{actionTask.assignee_name || 'Unassigned'}</dd></div>
                                <div><dt>Task</dt><dd>Task {actionTask.id} · {customerStatus(actionTask.workflow)}</dd></div>
                                {schemeCallback && <div><dt>Scheme callback</dt><dd>{calendarDate(schemeCallback)}</dd></div>}
                            </dl>
                            {callableTask ?
            <div className="customer360-side__actions">
                                    <Button label="Log a call" size="sm" onClick={() => openTaskAction('call')} />
                                    <Button label="Reschedule" size="sm" variant="secondary" onClick={() => openTaskAction('reschedule')} />
                                </div> :
            <p className="customer360-side__state">Celebration calls are logged on the Celebrations register.</p>}
                        </>}
                    </section>
                    {/* Owner decision (D-Customer-360-profile-web-5, 19-Sep) held back
          every Kitty amount "until the owner confirms what the Kitty amount
          fields mean". OB-18 (1), 20-Sep-2026, is that confirmation for ONE
          of them: "Kitty paid to date" = installment amount x paid
          installments, shown with the sub-line "calculated from
          installments" so it is never read as a source figure. Amount due,
          overdue installments and redeemed-into-bill stay held back. */}
                    <SideCard title="Kitty accounts" query={recentKitty} emptyText="No Kitty account snapshot is linked to this customer."
        footer={present(kittyCount) && kittyCount > 0 && <Button label={`All Kitty accounts · ${customerCount(kittyCount)}`} variant="ghost"
        className="customer360-link" onClick={() => openTab('kitty')} />
        }>
                        {(rows) => <>
                            <dl className="customer360-side__facts">
                                <div><dt>Kitty paid to date</dt><dd><span className="customer360-cell">
                                    <span>{kitty.status === 'ok' && kitty.paid_to_date !== null && kitty.paid_to_date !== undefined ?
                      money(kitty.paid_to_date) : 'Not available'}</span>
                                    <small>{kitty.status !== 'ok' ?
                      'Kitty figures could not load.' :
                      kitty.paid_to_date === null || kitty.paid_to_date === undefined ?
                      'No account records both an installment amount and paid installments.' :
                      `Calculated from installments${present(kitty.paid_to_date_accounts) && present(kitty.accounts_total) &&
                      kitty.paid_to_date_accounts < kitty.accounts_total ?
                      ` · ${customerCount(kitty.paid_to_date_accounts)} of ${customerCount(kitty.accounts_total)} accounts` : ''}`}</small>
                                </span></dd></div>
                            </dl>
                            <ul className="customer360-side__list">
                                {rows.slice(0, OVERVIEW_KITTY_LIMIT).map((row) => {
                const state = kittyState(row);
                return (
                  <li key={row.source_record_key}>
                                            <span className="customer360-side__row">
                                                <strong>{row.scheme_account_no}</strong>
                                                <StatusChip tone={state.tone}>{state.label}</StatusChip>
                                            </span>
                                            <small>{row.scheme_type || row.scheme_group_id || 'Plan not set'}</small>
                                            <small>{`${present(row.paid_installments) && present(row.total_installments) ? `${customerCount(row.paid_installments)} of ${customerCount(row.total_installments)} installments paid (source)` : MISSING.noData} · maturity ${calendarDate(row.maturity_date)}`}</small>
                                            {row.account_close_date && <small>Closed {calendarDate(row.account_close_date)}</small>}
                                        </li>);

              })}
                            </ul>
                        </>}
                    </SideCard>
                    <SideCard title="Recent bills" query={recentBills} emptyText={`No sale bill is linked. ${SALE_BILLS_ONLY}.`}
        footer={present(billsCount) && billsCount > 0 && <Button label={`All sale bills · ${customerCount(billsCount)}`} variant="ghost"
        className="customer360-link" onClick={() => openTab('bills')} />
        }>
                        {(rows) =>
          <ul className="customer360-side__list">
                                {rows.slice(0, OVERVIEW_BILL_LIMIT).map((row) =>
            <li key={row.unique_bill_id}>
                                                                                <Button variant="ghost" className="customer360-side__bill" onClick={() => openBill(row.unique_bill_id)}>
                                            <span className="customer360-cell"><strong>Bill {row.invoice_no}</strong><small>{calendarDate(row.bill_first_date)} · {fyLabel(billParts(row.unique_bill_id)?.fy)}</small></span>
                                            <span className="customer360-side__amount">{money(row.net_amt)}</span>
                                            <span className="sr-only"> · open bill detail</span>
                                        </Button>



              
                                    </li>
            )}
                            </ul>
          }
                    </SideCard>
                </div>
            </div>
        </>;


  const billsPanel = () =>
  <>
            {panelHead('Bills', `${present(billsCount) ? plural(billsCount, 'sale bill') : 'Sale bills'} · open a bill for items, returns and payment documents`)}
            {ambiguousBills > 0 && <p className="customer360-note" role="note">{ambiguousBills === 1 ? '1 bill also carries' : `${customerCount(ambiguousBills)} bills also carry`} another customer ID and {ambiguousBills === 1 ? 'is' : 'are'} excluded until reviewed.</p>}
            <p className="customer360-note">{SALE_BILLS_ONLY}. No invoice-to-advance-order or old-gold exchange link exists in the source, so none is shown.</p>
            {related('bills')}
            {/* Payment-document linked records (payments.v_bill_net): they
      include advance or booking documents, so they are not bills. */}
            <div className="ax-field-grid">
                {axStat('Linked invoice records', firstLoad, lifetimeFailed ? failedKpi : {
        value: figureCount(lifetime?.total_bills),
        sub: `${recordBasis} · latest ${calendarDate(lifetime?.last_purchase)}`
      })}
                {axStat('Linked records net', firstLoad, lifetimeFailed ? failedKpi : {
        value: figureMoney(lifetime?.lifetime_net),
        sub: `Gross ${figureMoney(lifetime?.lifetime_gross)} · returns ${figureMoney(negativeOf(lifetime?.lifetime_return))}`
      })}
            </div>
            {(historyFailed || lifetimeFailed) && <p className="customer360-note" role="status">Some linked-record figures could not load. {retryButton('Retry history')}</p>}
            {excludedBills > 0 && <p className="customer360-note">Excluded linked records are zero value, fully returned, return only, have invalid lines, or are payment documents with no sale line (advance or booking payments count under Payments, never as bills).</p>}
            {/* Link coverage (C360-06): how this customer's records connect, so a
      low bill count is never mistaken for low spending. It waits for
      the profile: a list of "No data" values while the first load runs
      reads as recorded facts (D-Customer-360-profile-web-14). */}
            {!firstLoad && <dl className="customer360-facts" aria-label="Link coverage">
                <div><dt>Link coverage</dt><dd>Showroom customer ID {identifiers.canonical_key || identity.unique_customer_id || '—'} · not merged with other showrooms</dd></div>
                <div><dt>Payment documents with this code</dt><dd>{historyFailed ? 'Could not load' : figureCount(history?.payment_document_count)}</dd></div>
                <div><dt>Linked invoice records</dt><dd>{lifetimeFailed ? 'Could not load' : figureCount(lifetime?.total_bills)}</dd></div>
                <div><dt>Eligible sale bills</dt><dd>{historyFailed ? 'Could not load' : figureCount(eligibleCount)}</dd></div>
                <div><dt>Excluded linked records</dt><dd>{historyFailed ? 'Could not load' : figureCount(history?.excluded_bill_count)}</dd></div>
                <div><dt>Shared with another customer ID</dt><dd>{historyFailed ? 'Could not load' : figureCount(history?.ambiguous_bill_count)}</dd></div>
            </dl>}
            <Section key={`${uniqueCustomerId}-categories`} id="customer360-categories" title="Category Mix" sub="Sale lines of linked bills" defaultOpen={false}
    right={sections.category_mix === 'failed' ? retryButton('Retry categories') : undefined}>
                {firstLoad ? <SkeletonRows count={2} /> : null}
                {sections.category_mix === 'failed' ?
      <Banner
        tone="danger"
        title="Category mix could not load"
        body="Try again."
        action={<Button label="Retry" variant="ghost" onClick={() => profile.refetch()} />} /> :

      null}
                {!firstLoad && sections.category_mix !== 'failed' ?
      <RecordList
        items={relatedRecordItems(categoryMix, {
          getId: (row) => row.cat,
          /* Gross is the category's headline; Returns stays a fact. */
          figureKey: 'gross_value',
          columns: [
          { key: 'cat', label: 'Category', render: (row) => <CategoryLabel value={row.cat} /> },
          { key: 'pieces', label: 'Pieces', render: (row) => figureCount(row.pieces) },
          { key: 'gross_value', label: 'Gross', render: (row) => money(row.gross_value) },
          { key: 'return_value', label: 'Returns', render: (row) => money(negativeOf(row.return_value)) }]

        })}
        empty={<EmptyState title="No linked category records" body="Linked sales lines will appear after source records become available." />} /> :

      null}
            </Section>
            <Section key={`${uniqueCustomerId}-shared-mobile`} id="customer360-shared-mobile" title="Possible Related Records"
    open={sharedMobileOpen} onOpenChange={setSharedMobileOpen} toggleRef={sharedMobileToggle}
    sub="Same last 10 mobile digits · listed only, never merged">
                <p className="customer360-note">Family members and shops often share one number. Each row is a separate showroom customer ID; no figure on this page includes it, and nothing is merged.</p>
                {related('shared_mobile')}
            </Section>
        </>;


  /* The selected period is its own collapsed card under the summary
     strips; it never replaces the all-history figures. */
  const periodCard = () =>
  <Section id="customer360-period" ariaLabel="Selected period" defaultOpen={false}
  title={period ? `Selected period · ${calendarDate(period.from)} – ${calendarDate(period.to)}` : 'Selected period'}
  sub={period ? 'Observed qualifying purchases' : 'Choose dates to review a period'}
  right={period && (periodFailed || periodQ.error) ? <Button label="Retry period" variant="ghost" size="sm" onClick={() => periodQ.refetch()} disabled={periodQ.isFetching} /> : undefined}>
            <form className="customer360-form" onSubmit={applyPeriod} noValidate>
                <div className="customer360-form-pair">
                    <DateField label="Purchase from · IST" value={periodDraft.from} max={periodDraft.to || today}
        onChange={(value) => setPeriodDraft((draft) => ({ ...draft, from: value }))} />
                    <DateField label="Purchase through · IST" value={periodDraft.to} min={periodDraft.from || undefined} max={today}
        onChange={(value) => setPeriodDraft((draft) => ({ ...draft, to: value }))} />
                </div>
                {periodError && <p className="customer360-error" role="alert">{periodError}</p>}
                <div className="customer360-toolbar">
                    <Button label="Apply period" type="submit" />
                    <Button label="Clear period" variant="secondary" onClick={clearPeriod} disabled={!period && !periodDraft.from && !periodDraft.to} />
                </div>
            </form>
            {period && (periodQ.error && !periodQ.data ?
    <Banner
                    tone="danger"
                    title="Selected period could not load"
                    body="The figures above are unchanged. Try again."
                    action={<Button label="Try again" variant="secondary" size="sm" onClick={() => periodQ.refetch()} disabled={periodQ.isFetching} />}
                /> :

    <div className="ax-field-grid">
                    {axStat('Eligible bills in period', periodQ.loading, periodFailed ? failedKpi : { value: figureCount(periodData?.eligible_bill_count), sub: `Purchase date ${calendarDate(period.from)} – ${calendarDate(period.to)}` })}
                    {axStat('Eligible net in period', periodQ.loading, periodFailed ? failedKpi : { value: figureMoney(periodData?.eligible_net), sub: 'Gross less returns' })}
                    {axStat('Gross in period', periodQ.loading, periodFailed ? failedKpi : { value: figureMoney(periodData?.eligible_gross), sub: 'Qualifying bills only' })}
                    {axStat('Returns in period', periodQ.loading, periodFailed ? failedKpi : { value: figureMoney(negativeOf(periodData?.eligible_returns)), sub: 'Against qualifying bills' })}
                </div>)
    }
        </Section>;


  /* U220: the Payments and Kitty counts share their list's basis; a
     missing or failed count keeps the plain text, never a 0. */
  const paymentsPanel = () =>
  <>
            {panelHead('Payments & Balances', present(paymentsCount) ?
    `${plural(paymentsCount, 'payment document')} · recorded, not an allocation ledger` :
    'Recorded payment documents')}
            <dl className="customer360-facts">
                <div><dt>Receivable / outstanding</dt><dd>Ledger unavailable</dd></div>
                <div><dt>Unallocated advances</dt><dd>Allocation source unavailable</dd></div>
                <div><dt>Kitty collection balance</dt><dd>Collection ledger unavailable</dd></div>
            </dl>
            <p className="customer360-note">Recorded payment documents; not an allocation ledger. Negative values are reversals or returns. Advance and booking payments are listed here, never as bills.</p>
            {related('payments')}
        </>;

  const kittyPanel = () =>
  <>
            {panelHead('Kitty Accounts', present(kittyCount) ? `${plural(kittyCount, 'account')} · source account snapshots` : 'Source account snapshots')}
            <p className="customer360-note">Installment counts and amounts come from the source account schedule under their source names. Kitty amount fields are shown {JEWELDB_SOURCE}: what the scheme and maturity amounts represent is not yet confirmed, so no maturity or benefit value is derived from them. Collections, partial-payment allocations and redemption ledgers are unavailable; no balances are inferred.</p>
            {related('kitty')}
        </>;

  const callsPanel = () =>
  <>
            {panelHead('Calls & follow-ups',
    tasksState === 'ok' && present(followUp.open_tasks) ? `${plural(followUp.open_tasks, 'open task')} · tasks and recorded calls` : 'Tasks and recorded calls',
    <div className="customer360-panel-head__actions">
                    <Button label="Open follow-ups" variant="secondary" size="sm" onClick={() => navigate('/crm/follow-ups', { state: followUpState })} disabled={!data} />
                    <Button label="Open calling workspace" variant="secondary" size="sm" onClick={() => navigate('/crm/scheme-calling', { state: schemeFocus })} disabled={!data} />
                </div>)}
            <p className="customer360-note"><strong>Tasks</strong> · open tasks first, then by due time (IST)</p>
            {related('tasks')}
            <p className="customer360-note"><strong>Calls</strong> · each row is a recorded update. Callback dates do not include a time. A device dial action does not confirm a connected call.</p>
            {related('calls')}
        </>;

  const timelinePanel = () =>
  <>
            {panelHead('Activity Timeline', 'When each event happened, not when it was imported')}
            <p className="customer360-note">Date-only events show a date and sort at 00:00 IST. Import and sync rows are labelled as such and are not customer events. Manual link corrections show when they were recorded.</p>
            {related('timeline')}
        </>;

  const panels = { overview: overviewPanel, bills: billsPanel, payments: paymentsPanel, kitty: kittyPanel, calls: callsPanel, timeline: timelinePanel };

  const name = identity.customer_name || (data ? 'Name not set' : 'Customer');
  const sourceSystem = identifiers.source || identity.last_source || null;
  const sourceName = sourceSystem ? SOURCE_SYSTEM_LABELS[sourceSystem] || customerStatus(sourceSystem) : 'source not recorded';
  /* The canvas IDs line: customer key, source code, source system. */
  const ids = [
  `Customer key ${identifiers.canonical_key || identity.unique_customer_id || '—'}`,
  `Source code ${identifiers.source_customer_code || identity.customer_id || '—'}`,
  sourceSystem ? sourceName : null].
  filter(Boolean).join(' · ');
  /* One eligible bill is both the first and the last qualifying bill; the
     profile returns only the last bill's number. */
  /* The first eligible bill carries its own reference (CLEANUP-R1-G6-FU5), so
     "First qualifying purchase" names its bill even with several eligible
     bills. With exactly one, the first and the last are the same bill, which
     is still the fallback for a server that does not send the reference. */
  const firstBill = history?.first_qualifying_bill_id ?
  { unique_bill_id: history.first_qualifying_bill_id, invoice_no: history.first_qualifying_invoice_no, purchase_date: history.first_qualifying_purchase } :
  Number(eligibleCount) === 1 && lastBill ? lastBill : null;
  const billFreshness = data ? STALE_REASONS[data.stale_reason] || customerStatus(data.stale_reason) : '';

  return (
    <Surface className="customer360-page">
            <PageHeader
              title="Customer 360"
              subtitle="Customer history, current follow-ups and source records."
            />

            <div className="customer360-toolbar customer360-toolbar--back">
                {listInHistory ? <Button label={
        backLabel} variant="ghost" className="customer360-back" onClick={() => navigate(-1)} /> :
        <Link className="customer360-back" to={backPath} state={listState || undefined} replace={Boolean(misState)}><IconArrowL size={14} aria-hidden />{backLabel}</Link>}
                {returningTo && <p className="customer360-returning">{returningTo}</p>}
            </div>

            {failedProfile ?
      <Section id="customer360-identity" title="Customer Identity" errorTitle="Customer profile could not load"
      error="The customer may be outside your access, or the service is unavailable. Try again."
      onRetry={() => profile.refetch()} retrying={profile.isFetching} /> :
      <>
                {/* Identity header (U069, canvas): initials, the customer's name as
          the page's own heading, IDs, chips and the actions; ten facts;
          and a footer with provenance and field ownership. Not
          collapsible: it is the page's subject. */}
                <Section id="customer360-identity" title="Customer Identity" ariaLabel="Customer Identity" className="customer360-header">
                    {profile.backgroundError && <p role="status" className="customer360-note">Refresh failed. Previously loaded profile remains visible.</p>}
                    <div className="customer360-id">
                        <span className="customer360-avatar" aria-hidden>{initialsOf(identity.customer_name) || '—'}</span>
                        <div className="customer360-id__copy">
                            <h1 className="customer360-id__name">{name}</h1>
                            {data && <p className="customer360-id__ids">{ids}</p>}
                            <div className="customer360-chips customer360-id__chips" role="group" aria-label="Customer segments and access">
                                {segments.repeat_buyer === true && <Chip kind="Segment">Repeat buyer · {present(eligibleCount) ? plural(eligibleCount, 'eligible bill') : MISSING.noData}</Chip>}
                                {segments.repeat_buyer === false && <Chip kind="Segment">{Number(eligibleCount) === 1 ? 'One eligible bill' : 'No eligible bills'}</Chip>}
                                {segments.inactivity_bucket && <Chip kind="Activity" tone={INACTIVITY_RISK.has(segments.inactivity_bucket) ? 'warn' : 'neutral'} title={inactivityDetail}>
                                    {INACTIVITY_LABELS[segments.inactivity_bucket] || customerStatus(segments.inactivity_bucket)}
                                    <span className="sr-only">. {inactivityDetail}</span>
                                </Chip>}
                                {segments.kitty_member === true && <Chip kind="Kitty" tone="provenance">{present(kitty.accounts_total) ? plural(kitty.accounts_total, 'Kitty account') : MISSING.noData}{present(kitty.accounts_active) ? ` · ${customerCount(kitty.accounts_active)} active` : ''}</Chip>}
                                {segments.kitty_member === false && <Chip kind="Kitty" tone="provenance">No Kitty account</Chip>}
                                {occasions.next_occasion_date && <Chip kind="Occasion" icon={<OccasionIcon size={12} />} title={calendarDate(occasions.next_occasion_date)}>
                                    {[`${OCCASION_LABELS[occasions.next_occasion_type] || 'Occasion'} ${customerDayMonth(occasions.next_occasion_date)}`, daysUntilText(occasions.days_until)].filter(Boolean).join(' · ')}
                                </Chip>}
                                {segments.status === 'failed' && <Chip tone="warn">Segments incomplete</Chip>}
                                {contactRestricted && <Chip kind="Contact preference" tone="bad" title={contactPreference.reason || undefined}>{CONTACT_PREFERENCE_LABELS[contactPreference.restriction] || 'Do not contact'}</Chip>}
                                {data?.access_scope && <Chip kind="Access">{ACCESS_SCOPE_LABELS[data.access_scope] || customerStatus(data.access_scope)}</Chip>}
                            </div>
                            {sharedMobileCount > 0 &&
              <p className="customer360-id__reason">
                                    <Button label={`${plural(sharedMobileCount, 'possible related record')} · same mobile, not merged`} variant="ghost" size="sm" className="customer360-link" onClick={openSharedMobile} />

                
                                </p>
              }
                            {logCallReason && <p className="customer360-id__reason" id={logCallReasonId}>{logCallReason}</p>}
                        </div>
                        <div className="customer360-id__actions">
                            <div className={`customer360-actions${logCallMode === 'hidden' ? ' customer360-actions--no-call' : ''}`}>
                                {logCallMode !== 'hidden' && <Button label="Log a call"
                aria-describedby={logCallReason ? logCallReasonId : undefined}
                onClick={() => openTaskAction('call')} disabled={logCallMode !== 'enabled'} />
                }
                                <Button label="Add follow-up" variant={logCallMode === 'hidden' ? 'primary' : 'secondary'} onClick={addFollowUp} disabled={!data} />
                                <IconButton
                  label="Refresh profile"
                  icon="rotate"
                  variant="outline"
                  size="lg"
                  className="customer360-icon-button"
                  disabled={profile.isFetching}
                  onClick={() => profile.refetch()} />
                
                            </div>
                            <Button label="Open follow-ups" variant="ghost" size="sm" className="customer360-link"
              onClick={() => navigate('/crm/follow-ups', { state: followUpState })} disabled={!data} />
                        </div>
                    </div>
                    {firstLoad ?
          <>
                            <span className="sr-only">Loading customer profile</span>
                            <SkeletonRows count={4} />
                        </> :
          <>
                        {segments.status === 'failed' && <p className="customer360-note" role="status">Some segments could not load. {retryButton('Retry segments')}</p>}
                        <dl className="customer360-facts customer360-facts--identity">
                            <div><dt>Mobile</dt><dd>{contactValue(identity.mobile, { restrictedNote: true })}</dd></div>
                            <div><dt>Email</dt><dd>{contactValue(identity.email)}</dd></div>
                            <div><dt>Showroom</dt><dd><span className="customer360-cell"><span>{[identity.branch_code, identity.branch_name].filter(Boolean).join(' · ') || 'Not set'}</span><small>Customer ID namespace · not merged with other showrooms</small></span></dd></div>
{/* OB-18 (3), owner decision 20-Sep-2026: the relationship owner is the
                                                                             RSO of the MOST RECENT sale bill or Kitty enrolment, shown as
                                                                             "<name> · since <that date>". The RSO can change from bill to
                                                                             bill, so the sub-line says it is the latest contact and never
                                                                             permanent ownership. A customer with no dated sale or
                                                                             enrolment has none: "Not recorded", never the master's RSO and
                                                                             never a blank passed off as an owner. */}
                            <div><dt>Relationship owner</dt><dd><span className="customer360-cell">
                                <span>{relationshipOwner.rso_name ?
                      `${relationshipOwner.rso_name}${relationshipOwner.rso_emp_code ? ` · RSO ${relationshipOwner.rso_emp_code}` : ''} · since ${calendarDate(relationshipOwner.since)}` :
                      relationshipOwner.status === 'ok' ? 'Not recorded' : 'Could not load'}</span>
                                <small>{relationshipOwner.rso_name ?
                      `${RELATIONSHIP_NOTE} From the ${RELATIONSHIP_SOURCE_LABELS[relationshipOwner.source] || 'most recent contact'}.` :
                      relationshipOwner.status === 'ok' ? 'No sale bill or Kitty enrolment carries an RSO and a date.' : 'Retry the profile to load it.'}</small>
                                <small>Follow-up assignee {followUp.current_assignee_name || (tasksState === 'ok' ? 'none' : 'not loaded')}</small>
                            </span></dd></div>
                            <div><dt>Contact preference</dt><dd>{contactPreferenceValue}</dd></div>
                            {/* OB-19 (owner decision 20-Sep-2026): WhatsApp consent is
                ASSUMED YES and is never shown as a recorded consent; staff
                can record the exception when a customer objects. */}
                            <div><dt>WhatsApp consent</dt><dd>{whatsappConsentValue}</dd></div>
{/* OB-18 (2), owner decision 20-Sep-2026: "Customer since" is the date
                                                                             that showroom's customer ID was created — the customer's first
                                                                             visit to that showroom. IDs are per showroom, so when several
                                                                             are linked the OLDEST date leads here and every showroom's own
                                                                             ID and date is listed in the identity block below. */}
                            <div><dt>Customer since</dt><dd><span className="customer360-cell">
                                <span>{calendarDate(customerSince?.date ?? (identityFailed ? null : identity.created_date))}</span>
                                <small>{customerSince && customerSince.unique_customer_id !== identity.unique_customer_id ?
                      `Oldest linked showroom ID · ${customerSince.branch_code || 'showroom not set'} ${customerSince.unique_customer_id.split('/')[1]}` :
                      'Customer ID creation date · not a purchase date'}</small>
                                {identityFailed && <small>Linked showroom IDs could not load, so this is this showroom only.</small>}
                            </span></dd></div>
                            <div><dt>First qualifying purchase</dt><dd><span className="customer360-cell"><span>{historyFailed ? '—' : calendarDate(history?.first_qualifying_purchase)}</span><small>{historyFailed ? 'Could not load' : firstBill ? `Bill ${firstBill.invoice_no} · ${fyLabel(billParts(firstBill.unique_bill_id)?.fy)}` : 'Within available history'}</small></span></dd></div>
                            <div><dt>Last qualifying purchase</dt><dd><span className="customer360-cell"><span>{historyFailed ? '—' : calendarDate(lastPurchase)}</span><small>{historyFailed ? 'Could not load' : lastBill ? `Bill ${lastBill.invoice_no} · ${fyLabel(billParts(lastBill.unique_bill_id)?.fy)}` : noBillText}</small></span></dd></div>
                            <div><dt>Birthday</dt><dd>{occasionValue('birthday')}</dd></div>
                            <div><dt>Anniversary</dt><dd>{occasionValue('anniversary')}</dd></div>
                        </dl>
                        {/* OB-23 (4), owner decision 20-Sep-2026: the profile SAYS that the
              showroom IDs were linked automatically from the mobile number,
              lists every linked showroom with its own ID and date, and offers
              an administrator the unlink — a shared family number can put two
              people into one profile. Every listed record is already inside
              this viewer's Customer 360 scope. */}
                        <section className="customer360-identity" aria-label="Linked showroom customer IDs">
                            {/* OB-23 (owner decision, batch 12): the totals say which
                identity they cover, and name what they leave out. A figure
                that silently covered a showroom the reader cannot open would
                break the C360 role scope; one that silently dropped a linked
                ID would present a part as the whole. */}
                            <p className="customer360-identity__only" data-rollup-basis={rollup?.basis || 'unknown'}>
                                {rollupCovers}
                                {rollupOutOfScope ? ` ${rollupOutOfScope}` : ''}
                            </p>
                            {identityFailed ?
              <p className="customer360-note" role="status">
                                    Linked showroom customer IDs could not load, so this profile shows this showroom only. {retryButton('Retry linked IDs')}
                                </p> :
              <>
                                {linkedIdentity?.auto_linked &&
                <p className="customer360-note" role="status">{AUTO_LINK_NOTICE}</p>
                }
                                {!otherRecords.length && linkedIdentity &&
                <p className="customer360-identity__only">
                                        {/* A scope-limited viewer is NOT told "none": the identity
                    read lists only records inside their own Customer 360
                    scope, so a branch manager of one showroom can see a
                    single ID for a customer who really has three linked.
                    Saying "none" there would be missing-because-out-of-scope
                    presented as an answer. */}
                                        {linkedIdentity.mobile_linkable === false ?
                  NOT_LINKABLE_REASONS[linkedIdentity.not_linkable_reason] ||
                  'This mobile number cannot link this ID to another showroom.' :
                  withinAccess ?
                  'No other showroom customer ID is linked to this profile that you can open.' :
                  'No other showroom customer ID is linked to this profile.'}
                                    </p>
                }
                                {otherRecords.length > 0 &&
                <ul className="customer360-identity__list">
                                        {linkedRecords.map((record) =>
                  <li key={record.unique_customer_id}>
                                                <span className="customer360-cell">
                                                    <span>{[record.branch_code, record.branch_name].filter(Boolean).join(' · ') || 'Showroom not set'} · ID {record.customer_id}</span>
                                                    <small>{`Customer since ${calendarDate(record.created_date)} · ${IDENTITY_LINK_LABELS[record.link_method] || 'Linked'}`}</small>
                                                </span>
                                            </li>
                  )}
                                    </ul>
                }
                                {linkedIdentity?.override &&
                <p className="customer360-identity__only">
                                        {linkedIdentity.override.action === 'unlink' ?
                  'An administrator unlinked this showroom ID from the other showrooms.' :
                  'An administrator linked this showroom ID to another showroom record.'}
                                        {linkedIdentity.override.actor_name ? ` ${linkedIdentity.override.actor_name}:` : ''}
                                        {linkedIdentity.override.reason ? ` ${linkedIdentity.override.reason}` : ''}
                                    </p>
                }
                                {linkedIdentity?.can_unlink && otherRecords.length > 0 && !linkedIdentity.override &&
                <div className="customer360-identity__actions">
                                        <Button label="Unlink this showroom ID" variant="secondary" size="sm" onClick={() => {setUnlinkError('');setUnlinkOpen(true);}} />

                  
                                    </div>
                }
                                {linkedIdentity?.status === 'storage_not_configured' &&
                <p className="customer360-identity__only">
                                        Link corrections are not set up on this server, so only the automatic mobile link applies.
                                    </p>
                }
                            </>}
                        </section>
                        <div className="customer360-ownership">
                            {/* D-Customer-360-profile-web-10: sync and as-of stamps are ice
                provenance chips; a stale feed keeps its warning chip beside them. */}
                            <p className="customer360-ownership__line">
                                <ProvenanceChip kind="Source record" title="Source record · read-only in this app">
                                    {identity.last_synced_at ? `Synced ${istStamp(identity.last_synced_at)} from ${sourceName}` : `Sync time not recorded · ${sourceName}`}
                                </ProvenanceChip>
                                {data && <ProvenanceChip>Linked bills as of {data.bills_as_of ? istStamp(data.bills_as_of) : 'an unknown time'}</ProvenanceChip>}
                                {data?.stale && <StatusChip tone="is-warn" title={billFreshness}>Stale · {billFreshness}</StatusChip>}
                            </p>
                            {ownership && <>
                                <p className="customer360-ownership__line"><ProvenanceChip>Editable in CRM</ProvenanceChip> {crmOwned.join(', ') || 'none'}</p>
                                <p className="customer360-ownership__line"><Chip icon={<IconLock size={11} />}>Source-owned</Chip> {sourceOwned.join(', ')} · not editable here</p>
                            </>}
                            {/* D-Customer-360-profile-web-12: each record action is its own
                link in a wrapping row (44px tall on phones), not a link
                inside a sentence. */}
                            <div className="customer360-ownership__actions" role="group" aria-label="Customer record actions">
                                {canCorrectDates && <Link className="customer360-link" to="/crm/celebrations"
                state={identity.branch_id && identity.customer_id ? { correctDatesFor } : undefined}>Correct date</Link>}
                                <Link className="customer360-link" to="/crm/follow-ups" state={{ customerId: uniqueCustomerId, createFollowUp: true }}>Add follow-up</Link>
                                {contactPreference?.storage === 'configured' && <Link className="customer360-link" to="/crm/follow-ups" state={followUpState}>Open follow-ups</Link>}
                                {/* OB-19: any staff member with customer access may record
                  a "No"; only branch_manager and above may put it back to
                  the assumption (the server checks both again). */}
                                {canSetWhatsappNo && <Button label="Record WhatsApp opt-out" variant="ghost"
                size="sm" data-whatsapp-action="no"
                onClick={() => {setWhatsappError('');setWhatsappNext('no');}} />


                }
                                {canClearWhatsappNo && <Button label="Clear WhatsApp opt-out" variant="ghost"
                size="sm" data-whatsapp-action="assumed_yes"
                onClick={() => {setWhatsappError('');setWhatsappNext('assumed_yes');}} />


                }
                            </div>
                            {contactPreference?.storage === 'configured' &&
              <p className="customer360-ownership__line">Do not contact is recorded or cleared from one of this customer&apos;s follow-ups; clearing needs a branch manager or above.</p>
              }
                            {whatsappConfigured &&
              <p className="customer360-ownership__line">
                                    WhatsApp consent is assumed for every customer and is never recorded as a yes. Only an
                                    objection is stored; clearing it again needs a branch manager or above, and do not contact
                                    blocks contact either way.
                                </p>
              }
                        </div>
                    </>}
                </Section>

                {/* D-Customer-360-profile-web-4: four compact KPIs, the coverage as an
          ice chip in the header (history start, or "not confirmed"). */}
                <Section id="customer360-history" title="All available history" ariaLabel="All available history"
        right={<>
                        <ProvenanceChip>{historySince}</ProvenanceChip>
                        {historyFailed && retryButton('Retry history')}
                    </>}>
                    <div className="ax-field-grid">
                        {axStat('Eligible bills', firstLoad, historyFailed ? failedKpi : {
              value: figureCount(eligibleCount),
              sub: noEligible ? noBillText : 'Returns are not bills'
            })}
                        {axStat('Net purchase', firstLoad, historyFailed ? failedKpi : {
              value: noEligible ? MISSING.noData : figureMoney(history?.eligible_net),
              sub: noEligible ? noBillText : `Gross ${figureMoney(history?.eligible_gross)} · returns ${figureMoney(negativeOf(history?.eligible_returns))}`
            })}
                        {axStat('Average bill', firstLoad, historyFailed ? failedKpi : {
              value: noEligible ? MISSING.noData : figureMoney(purchase.average_bill_value ?? history?.average_bill_value),
              sub: noEligible ? noBillText : 'Net ÷ eligible bills'
            })}
                        {axStat('Last bill', firstLoad, historyFailed ? failedKpi : {
              value: lastBill && present(lastBill.net) ? figureMoney(lastBill.net) : MISSING.noData,
              sub: lastBill ?
              `${calendarDate(lastBill.purchase_date)}${present(daysSinceLastBill) ? ` · ${plural(daysSinceLastBill, 'day')} ago` : ''}` :
              noBillText
            })}
                    </div>
                    {linkBasisNote && <p className="customer360-note" role="note">{linkBasisNote}</p>}
                    {ambiguousBills > 0 && <p className="customer360-note" role="note">{ambiguousBills === 1 ? '1 bill also carries' : `${customerCount(ambiguousBills)} bills also carry`} another customer ID and {ambiguousBills === 1 ? 'is' : 'are'} excluded until reviewed.</p>}
                    {excludedBills > 0 && <p className="customer360-note">{plural(excludedBills, 'linked record')} excluded: returns, zero-value and payment-only documents are not bills. See Bills for linked invoice records.</p>}
                </Section>

                {/* D-Customer-360-profile-web-10: the title is plain "Current"; its
          as-of time is an ice provenance chip in the header.
          D-Customer-360-profile-web-14: while the first load runs the
          header carries no chip — "As-of time not recorded" would
          state a missing stamp that has not been read yet. */}
                <Section id="customer360-current" ariaLabel="Current" title="Current"
        sub="Live CRM state · Kitty is not sales"
        right={firstLoad ? undefined : <>
                        <ProvenanceChip>{asOfAt ? `As of ${istStamp(asOfAt)}` : 'As-of time not recorded'}</ProvenanceChip>
                        {(kittyFailed || followUpFailed) && retryButton('Retry current')}
                    </>}>
                    <div className="ax-field-grid">
                        {axStat('Outstanding receivable', firstLoad, { value: 'Unavailable', missing: 'Unavailable', sub: 'No receivable ledger source' })}
                        {axStat('Kitty accounts', firstLoad, kittyFailed ? failedKpi : {
              value: figureCount(kitty.accounts_total),
              sub: [present(kitty.accounts_active) ? `${customerCount(kitty.accounts_active)} active · not sales` : 'Not sales',
              schemeCallback ? `scheme callback ${calendarDate(schemeCallback)}` : null].filter(Boolean).join(' · ')
            })}
                        {axStat('Next callback', firstLoad, nextCallbackKpi)}
                        {axStat('Overdue tasks', firstLoad, overdueKpi)}
                    </div>
                </Section>

                {periodCard()}

                <Section id="customer360-records" title="Customer records" ariaLabel="Customer records" className="customer360-records">
                    <RecordTabs tabs={tabs} value={tab} onChange={selectTab} tabRefs={tabRefs} />
                    {RECORD_TABS.map(({ key }) =>
          <div key={key} role="tabpanel" id={panelDomId(key)} aria-labelledby={tabDomId(key)} hidden={tab !== key}
          tabIndex={0} className="customer360-panel">
                            {visited.has(key) && panels[key]()}
                        </div>
          )}
                </Section>
            </>}

            {/* OB-23: the administrator's unlink. A mandatory reason, one
        appended audited row, and the app's one reason dialog — a native
        browser confirm is forbidden here (AGENTS.md). */}
            {/* OB-19: recording or clearing the WhatsApp opt-out. The app's one
        reason dialog again - the reason is mandatory and the change is
        audited; a native browser confirm is forbidden here. */}
            <ConfirmWithReasonDialog
        open={whatsappNext !== null}
        title={whatsappNext === 'no' ? 'Record that this customer does not want WhatsApp?' : 'Clear the WhatsApp opt-out?'}
        message={whatsappNext === 'no' ?
        'WhatsApp consent is assumed for every customer, never recorded. This records the exception: this customer asked not to receive WhatsApp. Do not contact still applies separately, and the change is audited.' :
        'This customer goes back to the assumed yes. Nothing is recorded as a consent - only the objection is removed. The change is audited.'}
        reasonLabel="Why (required)"
        placeholder={whatsappNext === 'no' ? 'For example: the customer asked on a call not to be messaged.' : 'For example: the customer asked to receive offers again.'}
        maxLength={1000}
        error={whatsappError || undefined}
        confirmLabel={whatsappNext === 'no' ? 'Record opt-out' : 'Clear opt-out'}
        cancelLabel="Cancel"
        tone={whatsappNext === 'no' ? 'danger' : 'primary'}
        busy={whatsappBusy}
        onConfirm={submitWhatsapp}
        onCancel={() => {setWhatsappNext(null);setWhatsappError('');}} />
      

            <ConfirmWithReasonDialog
        open={unlinkOpen}
        title="Unlink this showroom customer ID?"
        message={`${identity.branch_code || 'This showroom'} ID ${identity.customer_id || ''} will stop sharing a profile with the other showroom IDs the mobile number linked. ` +
        'Customer records are never merged or deleted, and the change is audited and reversible.'}
        reasonLabel="Why (required)"
        placeholder="For example: mother and daughter share one number."
        maxLength={1000}
        error={unlinkError || undefined}
        confirmLabel="Unlink"
        cancelLabel="Keep linked"
        tone="danger"
        busy={unlinking}
        onConfirm={submitUnlink}
        onCancel={() => {setUnlinkOpen(false);setUnlinkError('');}} />
      
        </Surface>);

}

export default function Customer360() {
  const uniqueCustomerId = useParams()['*'] || '';
  /* Keyed by customer so every section, period, tab and page state starts clean. */
  return <Customer360Profile key={uniqueCustomerId} uniqueCustomerId={uniqueCustomerId} />;
}